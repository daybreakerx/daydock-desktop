import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

async function waitForHealth(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function callStdioTool(
  dataDir: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/mcp-stdio.ts'],
    env: {
      ...process.env,
      IHUB_DATA_DIR: dataDir,
      RUNTIME_MODE: 'local',
      AUTH_MODE: 'local-none',
      DB_DRIVER: 'pglite',
      STORAGE_DRIVER: 'local',
    } as Record<string, string>,
  })

  const client = new Client({ name: 'phase0-verifier', version: '0.1.0' })
  await client.connect(transport)
  try {
    const result = await client.callTool({ name: toolName, arguments: args })
    const content = result.content as Array<{ type: string; text?: string }>
    const text = content[0]?.text ?? '{}'
    if (result.isError) {
      throw new Error(`MCP tool ${toolName} returned error: ${text}`)
    }
    return JSON.parse(text) as Record<string, unknown>
  } finally {
    await client.close()
  }
}

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-bridge-spike-'))
  const port = 3457
  let webProc: ChildProcess | null = null

  try {
    console.info('[spike] 1. Running standalone Local stdio MCP (Web NOT running)...')
    const createdBeforeWeb = await callStdioTool(dataDir, 'upsert_company', {
      name: 'Pre-Web Corp',
      city: 'Shenzhen',
      idempotencyKey: 'spike-pre-web',
    })
    console.info('[spike]    Created company before Web started:', createdBeforeWeb)

    console.info('[spike] 2. Starting production Next.js server (`next start`) on port', port)
    webProc = spawn(
      process.execPath,
      [path.resolve('node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', '127.0.0.1'],
      {
        env: {
          ...process.env,
          PORT: String(port),
          APP_URL: `http://127.0.0.1:${port}`,
          IHUB_DATA_DIR: dataDir,
          RUNTIME_MODE: 'local',
          AUTH_MODE: 'local-none',
          DB_DRIVER: 'pglite',
          STORAGE_DRIVER: 'local',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    await waitForHealth(`http://127.0.0.1:${port}/api/health`)
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
    console.info('[spike]    /api/health:', health)

    const wellKnown = await (
      await fetch(`http://127.0.0.1:${port}/.well-known/oauth-protected-resource`)
    ).json()
    console.info('[spike]    /.well-known/oauth-protected-resource:', wellKnown)

    const dashboardHtml = await (await fetch(`http://127.0.0.1:${port}/dashboard`)).text()
    if (!dashboardHtml.includes('InterviewHub')) {
      throw new Error('Dashboard SSR response missing InterviewHub shell')
    }
    console.info('[spike]    /dashboard SSR verified (200 OK)')

    console.info('[spike] 3. Running TWO concurrent Local stdio MCP calls WHILE Web holds PGlite lock (via .runtime-bridge.json)...')
    const [statusA, statusB] = await Promise.all([
      callStdioTool(dataDir, 'get_workspace_status', {}),
      callStdioTool(dataDir, 'list_companies', {}),
    ])
    console.info('[spike]    Concurrent bridge call A (status):', statusA)
    console.info('[spike]    Concurrent bridge call B (companies):', statusB)

    const companiesList = (statusB.items as Array<{ name: string }>) ?? []
    if (!companiesList.some((c) => c.name === 'Pre-Web Corp')) {
      throw new Error('Company created before Web started was not visible through Web bridge!')
    }

    console.info('[spike] ALL PHASE 0 RUNTIME & BRIDGE SPIKES PASSED!')
  } finally {
    if (webProc) {
      webProc.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 800))
      if (webProc.exitCode === null) webProc.kill('SIGKILL')
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('[spike] FAILED:', err)
  process.exit(1)
})
