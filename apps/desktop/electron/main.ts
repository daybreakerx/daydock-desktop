import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
  type BrowserWindowConstructorOptions,
  type MenuItemConstructorOptions,
  type WebPreferences,
} from 'electron'
import { fork, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'

type AppWithSessionEnd = Electron.App & {
  on(event: 'session-end', listener: () => void): Electron.App
}

const HEALTH_POLL_INTERVAL_MS = 150
const BACKEND_START_TIMEOUT_MS = 30_000
const BACKEND_SHUTDOWN_TIMEOUT_MS = 8_000
const SMOKE_EXIT_AFTER_LOAD = process.env.DAYDOCK_SMOKE_EXIT_AFTER_LOAD === '1'

function resolveDefaultDataDir(): string {
  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'DayDock')
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'DayDock')
  }

  const xdgDataHome =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
  return path.join(xdgDataHome, 'daydock')
}

const configuredDataDir = process.env.DAYDOCK_DATA_DIR?.trim()
const dataDir = configuredDataDir ? path.resolve(configuredDataDir) : resolveDefaultDataDir()
const desktopLogPath = path.join(dataDir, 'desktop.log')

let baseUrl = ''
let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let serverChild: ChildProcess | null = null
let serverChildError: Error | null = null
let backendReady = false
let isCreatingMainWindow = false
let isQuitting = false
let allowQuit = false

function appendDesktopLog(message: string): void {
  try {
    fs.appendFileSync(desktopLogPath, `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch {
    // Logging must never block application startup or shutdown.
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message
  }
  return String(error)
}

function failStartup(title: string, detail: string): void {
  appendDesktopLog(`${title}: ${detail}`)

  if (SMOKE_EXIT_AFTER_LOAD) {
    console.error(`[DayDock][Smoke] ${title}: ${detail}`)
    app.exit(1)
    return
  }

  dialog.showErrorBox(title, detail)
  app.quit()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function getAssetPath(fileName: string): string | null {
  const baseDirectory = app.isPackaged ? process.resourcesPath : app.getAppPath()
  const candidates = [
    path.join(baseDirectory, 'electron', 'assets', fileName),
    path.join(app.getAppPath(), 'electron', 'assets', fileName),
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  return null
}

function buildSecureWebPreferences(options?: { includePreload?: boolean }): WebPreferences {
  const preferences: WebPreferences = {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  }

  if (options?.includePreload !== false) {
    preferences.preload = path.join(__dirname, 'preload.cjs')
  }

  return preferences
}

function buildBrowserWindowOptions(): BrowserWindowConstructorOptions {
  const icon = getAssetPath('icon.png')

  return {
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'DayDock',
    backgroundColor: '#f8fafc',
    show: false,
    ...(icon ? { icon } : {}),
    webPreferences: buildSecureWebPreferences(),
  }
}

function buildChildWindowOptions(): BrowserWindowConstructorOptions {
  const icon = getAssetPath('icon.png')

  return {
    ...buildBrowserWindowOptions(),
    // Electron-created child windows cannot use the main window's
    // ready-to-show hook, so they must be visible immediately. Printing and
    // static HTML previews need no IPC bridge, so the preload stays absent.
    show: true,
    webPreferences: buildSecureWebPreferences({ includePreload: false }),
    ...(icon ? { icon } : {}),
  }
}

function isSameOriginUrl(rawUrl: string): boolean {
  if (!baseUrl) return false

  try {
    return new URL(rawUrl).origin === new URL(baseUrl).origin
  } catch {
    return false
  }
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function openExternalUrl(url: string): void {
  void shell.openExternal(url).catch((error: unknown) => {
    appendDesktopLog(`打开外部链接失败: ${url} | ${errorMessage(error)}`)
  })
}

function guardNavigation(event: Electron.Event, url: string): void {
  if (isSameOriginUrl(url)) {
    return
  }

  event.preventDefault()
  if (isHttpUrl(url)) {
    openExternalUrl(url)
  }
}

function installWebContentsSecurity(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isSameOriginUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: buildChildWindowOptions(),
        }
      }

      if (isHttpUrl(url)) {
        openExternalUrl(url)
      }

      return { action: 'deny' }
    })

    contents.on('will-navigate', guardNavigation)
    contents.on('will-redirect', guardNavigation)
  })
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()

    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('无法分配本地服务端口'))
        return
      }

      const { port } = address
      server.close((closeError) => {
        if (closeError) {
          reject(closeError)
          return
        }
        resolve(port)
      })
    })
  })
}

async function waitForBackendHealth(child: ChildProcess | null): Promise<void> {
  const deadline = Date.now() + BACKEND_START_TIMEOUT_MS
  let lastFailure = '尚未收到健康检查响应'

  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(
        `本地服务子进程提前退出（code=${String(child.exitCode)}, signal=${String(child.signalCode)}）`,
      )
    }

    if (child && serverChildError) {
      throw new Error(`本地服务子进程启动失败：${serverChildError.message}`)
    }

    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2_000),
      })

      if (response.status === 200) {
        return
      }

      lastFailure = `健康检查返回 HTTP ${response.status}`
      await response.body?.cancel().catch(() => {})
    } catch (error) {
      lastFailure = errorMessage(error)
    }

    await sleep(HEALTH_POLL_INTERVAL_MS)
  }

  throw new Error(
    `等待本地服务健康检查超时（${BACKEND_START_TIMEOUT_MS}ms）：${lastFailure}`,
  )
}

function forwardChildOutput(stream: Readable | null, channel: 'stdout' | 'stderr'): void {
  if (!stream) return

  let pending = ''
  stream.setEncoding('utf8')

  const flushCompleteLines = (text: string): void => {
    pending += text
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) {
        appendDesktopLog(`[server:${channel}] ${line}`)
      }
    }
  }

  stream.on('data', (chunk: string | Buffer) => {
    flushCompleteLines(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
  })

  stream.on('end', () => {
    if (pending.trim()) {
      appendDesktopLog(`[server:${channel}] ${pending}`)
    }
    pending = ''
  })
}

function attachServerChildListeners(child: ChildProcess): void {
  forwardChildOutput(child.stdout, 'stdout')
  forwardChildOutput(child.stderr, 'stderr')

  child.on('error', (error) => {
    serverChildError = error
    appendDesktopLog(`本地服务子进程错误: ${errorMessage(error)}`)
  })

  child.on('exit', (code, signal) => {
    appendDesktopLog(`本地服务子进程退出 | code=${String(code)} signal=${String(signal)}`)

    if (isQuitting || !backendReady) {
      return
    }

    const detail = `本地数据服务意外退出（退出码：${code ?? '未知'}），详细日志见：${desktopLogPath}。请重新启动 DayDock。`

    if (SMOKE_EXIT_AFTER_LOAD) {
      console.error(`[DayDock][Smoke] ${detail}`)
      app.exit(1)
      return
    }

    appendDesktopLog(detail)
    dialog.showErrorBox('DayDock 本地服务已停止', detail)
    app.exit(1)
  })

  child.on('disconnect', () => {
    appendDesktopLog('本地服务子进程 IPC 通道已断开')
  })
}

async function startBackend(): Promise<boolean> {
  const devUrl = process.env.DAYDOCK_DEV_URL?.trim()

  if (devUrl) {
    baseUrl = devUrl.replace(/\/+$/, '')
    new URL(baseUrl)
    appendDesktopLog(`启动模式: 开发服务器 | ${baseUrl}`)
    await waitForBackendHealth(null)
    appendDesktopLog(`本地服务健康检查通过 | ${baseUrl}`)
    return true
  }

  const standaloneDir = app.isPackaged
    ? path.join(process.resourcesPath, 'standalone')
    : path.join(app.getAppPath(), '.next', 'standalone')
  const entryPath = path.join(standaloneDir, 'standalone-entry.cjs')
  const serverPath = fs.existsSync(path.join(standaloneDir, 'server.js'))
    ? path.join(standaloneDir, 'server.js')
    : path.join(standaloneDir, 'apps', 'desktop', 'server.js')

  if (!fs.existsSync(entryPath) || !fs.existsSync(serverPath)) {
    failStartup(
      'DayDock 启动失败',
      `未找到本地服务运行文件，请重新安装或先运行 pnpm desktop:prepare。\n\nentry: ${entryPath}\nserver: ${serverPath}`,
    )
    return false
  }

  const port = await findFreePort()
  baseUrl = `http://127.0.0.1:${port}`
  appendDesktopLog(`启动模式: standalone | 监听地址: ${baseUrl} | 目录: ${standaloneDir}`)

  const child = fork(entryPath, [], {
    cwd: standaloneDir,
    execPath: process.execPath,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      APP_URL: baseUrl,
      DAYDOCK_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })

  serverChild = child
  attachServerChildListeners(child)
  appendDesktopLog(`本地服务子进程已启动 | pid=${String(child.pid)} | ${baseUrl}`)

  await waitForBackendHealth(child)
  appendDesktopLog(`本地服务健康检查通过 | ${baseUrl}`)
  return true
}

function showMainWindow(): void {
  if (isCreatingMainWindow) {
    return
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()
    return
  }

  if (!backendReady || !baseUrl) {
    return
  }

  void createMainWindow().catch((error: unknown) => {
    appendDesktopLog(`重新创建主窗口失败: ${errorMessage(error)}`)
  })
}

async function createMainWindow(): Promise<void> {
  isCreatingMainWindow = true

  try {
    const window = new BrowserWindow(buildBrowserWindowOptions())
    mainWindow = window

    window.once('ready-to-show', () => {
      if (!SMOKE_EXIT_AFTER_LOAD) {
        window.show()
      }
    })

    window.on('close', (event) => {
      if (!isQuitting && tray) {
        event.preventDefault()
        window.hide()
      }
    })

    window.on('closed', () => {
      if (mainWindow === window) {
        mainWindow = null
      }
    })

    // On Windows Electron emits session-end on the BrowserWindow, not on app.
    window.on('session-end', handleSessionEnd)

    window.webContents.on('did-finish-load', () => {
      appendDesktopLog(`主窗口加载完成 | ${baseUrl}`)

      if (SMOKE_EXIT_AFTER_LOAD) {
        setTimeout(() => {
          console.log(`[DayDock][Smoke] READY ${baseUrl}`)
          app.quit()
        }, 800)
      }
    })

    window.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedUrl) => {
        appendDesktopLog(
          `主窗口加载失败 | code=${errorCode} | ${errorDescription} | ${validatedUrl}`,
        )
      },
    )

    await window.loadURL(baseUrl)
  } finally {
    isCreatingMainWindow = false
  }
}

async function openDataDir(): Promise<{ ok: boolean }> {
  try {
    const error = await shell.openPath(dataDir)
    if (error) {
      appendDesktopLog(`打开本地数据目录失败: ${error}`)
      return { ok: false }
    }
    return { ok: true }
  } catch (error) {
    appendDesktopLog(`打开本地数据目录异常: ${errorMessage(error)}`)
    return { ok: false }
  }
}

function createTray(): void {
  const iconPath = getAssetPath('icon.png')
  if (!iconPath) {
    appendDesktopLog('未找到托盘图标，跳过系统托盘初始化')
    return
  }

  try {
    const image = nativeImage.createFromPath(iconPath)
    if (image.isEmpty()) {
      appendDesktopLog(`托盘图标加载失败: ${iconPath}`)
      return
    }

    const trayImage =
      process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image

    tray = new Tray(trayImage)
    tray.setToolTip('DayDock — 面试归档与备考工作台')

    const template: MenuItemConstructorOptions[] = [
      {
        label: '打开 DayDock',
        click: () => showMainWindow(),
      },
      {
        label: '打开本地数据目录',
        click: () => {
          void openDataDir()
        },
      },
      { type: 'separator' },
      {
        label: '退出 DayDock',
        click: () => app.quit(),
      },
    ]

    tray.setContextMenu(Menu.buildFromTemplate(template))

    if (process.platform === 'win32') {
      tray.on('click', () => showMainWindow())
    }
  } catch (error) {
    appendDesktopLog(`系统托盘初始化失败: ${errorMessage(error)}`)
    tray = null
  }
}

function buildMcpServerConfig(): {
  command: string
  args: string[]
  cwd?: string
  env: Record<string, string>
} {
  if (app.isPackaged) {
    return {
      command: process.execPath,
      args: [path.join(process.resourcesPath, 'standalone', 'mcp-stdio.cjs')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DAYDOCK_DATA_DIR: dataDir,
      },
    }
  }

  const devMcpEntry = path.join(app.getAppPath(), '.next', 'standalone', 'mcp-stdio.cjs')
  if (fs.existsSync(devMcpEntry)) {
    return {
      command: process.execPath,
      args: [devMcpEntry],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DAYDOCK_DATA_DIR: dataDir,
      },
    }
  }

  return {
    command: 'pnpm',
    args: ['mcp:stdio'],
    cwd: app.getAppPath(),
    env: {
      DAYDOCK_DATA_DIR: dataDir,
    },
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('daydock:get-runtime-info', () => ({
    isDesktop: true,
    appVersion: app.getVersion(),
    platform: process.platform,
    dataDir,
    isPackaged: app.isPackaged,
    mcpServerConfig: buildMcpServerConfig(),
  }))

  ipcMain.handle('daydock:open-data-dir', async () => openDataDir())
}

async function stopServerChild(): Promise<void> {
  const child = serverChild
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  appendDesktopLog('正在通知本地服务子进程优雅退出...')

  await new Promise<void>((resolve) => {
    let settled = false

    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(forceKillTimer)
      resolve()
    }

    const forceKillTimer = setTimeout(() => {
      if (settled) return
      appendDesktopLog(
        `本地服务子进程未在 ${BACKEND_SHUTDOWN_TIMEOUT_MS}ms 内退出，强制终止`,
      )
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill()
        } catch (error) {
          appendDesktopLog(`强制终止本地服务子进程失败: ${errorMessage(error)}`)
        }
      }
      finish()
    }, BACKEND_SHUTDOWN_TIMEOUT_MS)

    child.once('exit', (code, signal) => {
      appendDesktopLog(
        `本地服务子进程已完成退出 | code=${String(code)} signal=${String(signal)}`,
      )
      finish()
    })

    if (child.connected) {
      try {
        child.send({ type: 'daydock:shutdown' }, (error) => {
          if (error) {
            appendDesktopLog(`发送优雅退出消息失败: ${errorMessage(error)}`)
            if (child.exitCode === null && child.signalCode === null) {
              child.kill()
            }
          }
        })
      } catch (error) {
        appendDesktopLog(`发送优雅退出消息异常: ${errorMessage(error)}`)
        if (child.exitCode === null && child.signalCode === null) {
          child.kill()
        }
      }
    } else {
      appendDesktopLog('本地服务子进程 IPC 已断开，直接终止')
      try {
        child.kill()
      } catch (error) {
        appendDesktopLog(`终止本地服务子进程失败: ${errorMessage(error)}`)
        finish()
      }
    }
  })
}

async function bootstrap(): Promise<void> {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (error) {
    failStartup(
      'DayDock 启动失败',
      `无法创建本地数据目录：${path.join(dataDir)}\n\n${errorMessage(error)}`,
    )
    return
  }

  appendDesktopLog(
    `DayDock ${app.getVersion()} 启动 | 数据目录: ${dataDir} | packaged=${app.isPackaged}`,
  )

  registerIpcHandlers()
  installWebContentsSecurity()

  try {
    const started = await startBackend()
    if (!started) {
      return
    }

    backendReady = true
    await createMainWindow()
    createTray()
  } catch (error) {
    const message = errorMessage(error)
    failStartup(
      'DayDock 启动失败',
      `本地服务启动失败，请查看日志后重试。\n\n日志：${desktopLogPath}\n\n${message}`,
    )
  }
}

function handleSessionEnd(): void {
  if (isQuitting) {
    return
  }

  isQuitting = true
  appendDesktopLog('检测到系统关机/注销，正在停止本地服务')
  void stopServerChild()
}

function handleBeforeQuit(event: Electron.Event): void {
  if (allowQuit) {
    return
  }

  event.preventDefault()
  if (isQuitting) {
    return
  }

  isQuitting = true
  appendDesktopLog('收到退出请求，开始优雅停机')
  void stopServerChild().finally(() => {
    appendDesktopLog('优雅停机完成，允许退出')
    allowQuit = true
    app.quit()
  })
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('before-quit', handleBeforeQuit)

  ;(app as AppWithSessionEnd).on('session-end', handleSessionEnd)

  app.on('window-all-closed', () => {
    if (!tray && process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('activate', () => {
    showMainWindow()
  })

  void app
    .whenReady()
    .then(() => {
      session.defaultSession.setPermissionRequestHandler(
        (_webContents, permission, callback) => {
          callback(permission === 'clipboard-sanitized-write')
        },
      )
      return bootstrap()
    })
    .catch((error: unknown) => {
      failStartup('DayDock 启动失败', errorMessage(error))
    })
}
