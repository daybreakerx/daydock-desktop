import os from 'node:os'
import path from 'node:path'
import { readAppEnv } from './env'

export interface LocalDataPaths {
  rootDir: string
  pgliteDir: string
  storageDir: string
  ownerLockDir: string
  bridgeFilePath: string
}

export function resolveDataDir(overrideDir?: string): string {
  const configured = overrideDir ?? readAppEnv().IHUB_DATA_DIR?.trim()
  if (configured) {
    return path.resolve(configured)
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'InterviewHub')
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'InterviewHub')
  }

  const xdgDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
  return path.join(xdgDataHome, 'interviewhub')
}

export function getLocalDataPaths(overrideDir?: string): LocalDataPaths {
  const rootDir = resolveDataDir(overrideDir)
  return {
    rootDir,
    pgliteDir: path.join(rootDir, 'pglite'),
    storageDir: path.join(rootDir, 'storage'),
    ownerLockDir: path.join(rootDir, '.pglite.owner.lock'),
    bridgeFilePath: path.join(rootDir, '.runtime-bridge.json'),
  }
}
