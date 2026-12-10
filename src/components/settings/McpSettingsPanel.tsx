'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Copy, FolderOpen, FolderTree, Terminal } from 'lucide-react'
import type { DayDockDesktopRuntimeInfo } from '@/types/electron'

export function McpSettingsPanel(props: {
  dataDir: string
  bridgeActive: boolean
  localIngestDirs: string[]
}) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [openDataDirFailed, setOpenDataDirFailed] = useState(false)
  const [desktopRuntime, setDesktopRuntime] = useState<DayDockDesktopRuntimeInfo | null>(null)
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const desktop = window.daydockDesktop
    let active = true

    if (desktop) {
      void desktop
        .getRuntimeInfo()
        .then((runtimeInfo) => {
          if (active) {
            setDesktopRuntime(runtimeInfo)
          }
        })
        .catch(() => {
          // Browser-only mode remains fully functional if the bridge is unavailable.
        })
    }

    return () => {
      active = false
      if (copyResetTimer.current) {
        clearTimeout(copyResetTimer.current)
        copyResetTimer.current = null
      }
    }
  }, [])

  const activeDataDir = desktopRuntime?.dataDir ?? props.dataDir
  const activeMcpServerConfig = desktopRuntime?.mcpServerConfig ?? {
    command: 'pnpm',
    args: ['mcp:stdio'],
    env: {
      DAYDOCK_DATA_DIR: props.dataDir,
    },
  }
  const startupCommand = desktopRuntime?.isPackaged
    ? `${activeMcpServerConfig.command} ${activeMcpServerConfig.args.join(' ')}`
    : 'pnpm mcp:stdio'

  const clientConfig = JSON.stringify(
    {
      mcpServers: {
        daydock: activeMcpServerConfig,
      },
    },
    null,
    2,
  )

  async function copyConfig() {
    if (copyResetTimer.current) {
      clearTimeout(copyResetTimer.current)
      copyResetTimer.current = null
    }

    try {
      await navigator.clipboard.writeText(clientConfig)
      setCopied(true)
      setCopyFailed(false)
      copyResetTimer.current = setTimeout(() => {
        setCopied(false)
        copyResetTimer.current = null
      }, 1800)
    } catch {
      setCopied(false)
      setCopyFailed(true)
    }
  }

  async function openDesktopDataDir() {
    const desktop = window.daydockDesktop
    if (!desktop) {
      return
    }

    try {
      const result = await desktop.openDataDir()
      setOpenDataDirFailed(!result?.ok)
    } catch {
      setOpenDataDirFailed(true)
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">本地 stdio MCP 接入</h2>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
          在 Cursor、Claude Code、Antigravity、Windsurf 等桌面端 AI
          客户端中配置下方命令，即可直接读写你的本地面试档案与简历上下文。
        </p>

        <div className="mt-4 grid gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">本地数据目录</span>
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
              <code className="min-w-0 break-all font-mono text-[var(--text-primary)]">
                {activeDataDir}
              </code>
              {desktopRuntime ? (
                <button
                  type="button"
                  onClick={openDesktopDataDir}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  打开目录
                </button>
              ) : null}
            </div>
            {openDataDirFailed ? (
              <p role="alert" className="w-full text-right text-[11px] text-[var(--danger)]">
                打开目录失败，请手动访问上方路径。
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">运行桥接状态</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  props.bridgeActive ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                }`}
                aria-hidden="true"
              />
              {props.bridgeActive
                ? '已就绪（与当前桌面实例自动协同）'
                : '待命（首次数据库读写后自动启用）'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">启动命令</span>
            <code className="min-w-0 break-all font-mono text-[var(--text-primary)]">
              {startupCommand}
            </code>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold">MCP 客户端配置示例（mcpServers）</h3>
            <button
              type="button"
              onClick={copyConfig}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[var(--success)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? '已复制' : '复制配置'}
            </button>
          </div>
          {copyFailed ? (
            <p role="alert" className="mt-2 text-xs text-[var(--danger)]">
              复制失败，请手动选中复制。
            </p>
          ) : null}
          <pre
            tabIndex={0}
            aria-label="MCP 客户端配置示例"
            className="mt-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          >
            {clientConfig}
          </pre>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <FolderTree className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">本地文件白名单导入（ingest_local_file）</h2>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
          默认关闭。仅当你在环境变量中显式配置 LOCAL_INGEST_ALLOWED_DIRS
          白名单目录后，本地 AI 助手才可将指定目录内的录音或 PDF 简历安全导入 DayDock。
        </p>

        <div className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          {props.localIngestDirs.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              当前未开启白名单导入目录（安全默认状态）。
            </p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {props.localIngestDirs.map((dir) => (
                <li
                  key={dir}
                  className="break-all rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)]"
                >
                  {dir}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
