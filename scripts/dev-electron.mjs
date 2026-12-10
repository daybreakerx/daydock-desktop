#!/usr/bin/env node

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST_DIR = path.join(PROJECT_ROOT, 'dist-electron')
const require = createRequire(import.meta.url)

let nextChild = null
let electronChild = null
let nextSpawnError = null
let shuttingDown = false

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function errorMessage(error) {
  return error instanceof Error ? error.stack ?? error.message : String(error)
}

async function compileElectronSources() {
  fs.mkdirSync(DIST_DIR, { recursive: true })

  const options = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'warning',
  }

  await build({
    ...options,
    entryPoints: [path.join(PROJECT_ROOT, 'electron', 'main.ts')],
    outfile: path.join(DIST_DIR, 'main.cjs'),
  })

  await build({
    ...options,
    entryPoints: [path.join(PROJECT_ROOT, 'electron', 'preload.ts')],
    outfile: path.join(DIST_DIR, 'preload.cjs'),
  })
}

async function canListenOnPort(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true))
    })
  })
}

async function allocatePort() {
  if (await canListenOnPort(3000)) {
    return 3000
  }

  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('无法为 next dev 分配本地端口'))
        return
      }

      const { port } = address
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve(port)
      })
    })
  })
}

function getElectronExecutable() {
  try {
    const executable = require('electron')
    if (typeof executable !== 'string' || !fs.existsSync(executable)) {
      throw new Error('Electron executable is missing')
    }
    return executable
  } catch (error) {
    throw new Error(
      `Electron 二进制尚未就绪，请等待依赖安装完成后再运行 pnpm desktop:dev。\n${errorMessage(error)}`,
    )
  }
}

function resolveDevDataDir() {
  const configured = process.env.DAYDOCK_DATA_DIR?.trim()
  return configured ? path.resolve(configured) : path.join(PROJECT_ROOT, 'data')
}

function withoutElectronRunAsNode() {
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  return environment
}

function startNextDev(port, dataDir) {
  const devUrl = `http://127.0.0.1:${port}`
  const args = ['exec', 'next', 'dev', '-H', '127.0.0.1', '-p', String(port)]
  const childEnvironment = {
    ...withoutElectronRunAsNode(),
    NODE_ENV: 'development',
    APP_URL: devUrl,
    DAYDOCK_DATA_DIR: dataDir,
  }

  const child =
    process.platform === 'win32'
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `pnpm ${args.join(' ')}`], {
          cwd: PROJECT_ROOT,
          env: childEnvironment,
          stdio: 'inherit',
        })
      : spawn('pnpm', args, {
          cwd: PROJECT_ROOT,
          env: childEnvironment,
          stdio: 'inherit',
          detached: true,
        })

  child.on('error', (error) => {
    nextSpawnError = error
  })

  child.once('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `[DayDock] next dev exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
      )
      void shutdown(code === 0 ? 1 : code ?? 1)
    }
  })

  nextChild = child
  return { child, devUrl }
}

async function waitForNextReady(child, devUrl) {
  const deadline = Date.now() + 60_000
  let lastFailure = '尚未收到响应'

  while (Date.now() < deadline) {
    if (nextSpawnError) {
      throw new Error(`next dev 启动失败：${nextSpawnError.message}`)
    }

    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `next dev 提前退出（code=${String(child.exitCode)}, signal=${String(child.signalCode)}）`,
      )
    }

    try {
      const response = await fetch(`${devUrl}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2_000),
      })

      if (response.status === 200) {
        return
      }

      lastFailure = `HTTP ${response.status}`
      await response.body?.cancel().catch(() => {})
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error)
    }

    await sleep(200)
  }

  throw new Error(`等待 next dev 健康检查超时（60s）：${lastFailure}`)
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true)
  }

  return new Promise((resolve) => {
    let settled = false

    const finish = (exited) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(exited)
    }

    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', () => finish(true))
  })
}

async function taskkillTree(pid) {
  await new Promise((resolve) => {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.once('error', resolve)
    killer.once('exit', resolve)
  })
}

function signalProcessGroup(child, signal) {
  if (!child?.pid) return

  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      // The process may already have exited.
    }
  }
}

async function terminateNextDev() {
  const child = nextChild
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  if (!child.pid) {
    try {
      child.kill()
    } catch {
      // The child never finished spawning.
    }
    nextChild = null
    return
  }

  console.log('[DayDock] Stopping next dev...')
  if (process.platform === 'win32') {
    await taskkillTree(child.pid)
    await waitForExit(child, 1_500)
  } else {
    signalProcessGroup(child, 'SIGTERM')
    const exited = await waitForExit(child, 2_000)
    if (!exited) {
      signalProcessGroup(child, 'SIGKILL')
      await waitForExit(child, 1_000)
    }
  }
  nextChild = null
}

async function terminateElectron() {
  if (!electronChild || electronChild.exitCode !== null || electronChild.signalCode !== null) {
    return
  }

  electronChild.kill()
  await waitForExit(electronChild, 1_500)
}

async function shutdown(exitCode) {
  if (shuttingDown) {
    return
  }

  shuttingDown = true
  await terminateElectron()
  await terminateNextDev()
  process.exit(exitCode)
}

function handleSignal(signal) {
  console.log(`\n[DayDock] Received ${signal}, shutting down desktop development...`)
  void shutdown(0)
}

process.on('SIGINT', () => handleSignal('SIGINT'))
process.on('SIGTERM', () => handleSignal('SIGTERM'))

async function main() {
  await compileElectronSources()

  const electronExecutable = getElectronExecutable()
  const port = await allocatePort()
  const dataDir = resolveDevDataDir()
  fs.mkdirSync(dataDir, { recursive: true })

  console.log(`[DayDock] Starting next dev on http://127.0.0.1:${port}`)
  console.log(`[DayDock] Development data directory: ${dataDir}`)

  const { child: startedNextDev, devUrl } = startNextDev(port, dataDir)
  await waitForNextReady(startedNextDev, devUrl)
  console.log(`[DayDock] Next.js is healthy; launching Electron (${devUrl})`)

  const child = spawn(electronExecutable, ['.'], {
    cwd: PROJECT_ROOT,
    env: {
      ...withoutElectronRunAsNode(),
      DAYDOCK_DEV_URL: devUrl,
      DAYDOCK_DATA_DIR: dataDir,
    },
    stdio: 'inherit',
  })
  electronChild = child

  child.once('error', (error) => {
    console.error(`[DayDock] Electron failed to start: ${errorMessage(error)}`)
    void shutdown(1)
  })

  child.once('exit', (code, signal) => {
    console.log(
      `[DayDock] Electron exited (code=${String(code)}, signal=${String(signal)}); cleaning up...`,
    )
    void shutdown(code ?? (signal ? 1 : 0))
  })
}

void main().catch((error) => {
  console.error('[DayDock] Desktop development startup failed.')
  console.error(errorMessage(error))
  void shutdown(1)
})
