import os from 'node:os'
import path from 'node:path'
import { defineConfig } from '@playwright/test'

const e2ePort = Number(process.env.E2E_PORT ?? 3105)
const baseURL = `http://127.0.0.1:${e2ePort}`
const e2eDataDir = path.join(os.tmpdir(), `daydock-e2e-${process.pid}`)

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  },
  webServer: {
    command: `pnpm start -H 127.0.0.1 -p ${e2ePort}`,
    url: `${baseURL}/dashboard`,
    timeout: 90_000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      APP_URL: baseURL,
      RUNTIME_MODE: 'local',
      AUTH_MODE: 'local-none',
      DB_DRIVER: 'pglite',
      STORAGE_DRIVER: 'local',
      DAYDOCK_DATA_DIR: e2eDataDir,
    },
  },
})
