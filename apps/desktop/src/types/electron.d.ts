export interface DayDockDesktopMcpServerConfig {
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
}

export interface DayDockDesktopRuntimeInfo {
  isDesktop: true
  appVersion: string
  platform: string
  dataDir: string
  isPackaged: boolean
  mcpServerConfig: DayDockDesktopMcpServerConfig
}

export interface DayDockDesktopBridge {
  getRuntimeInfo: () => Promise<DayDockDesktopRuntimeInfo>
  openDataDir: () => Promise<{ ok: boolean }>
}

declare global {
  interface Window {
    daydockDesktop?: DayDockDesktopBridge
  }
}

export {}
