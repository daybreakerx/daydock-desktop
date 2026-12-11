#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOKS_DIR = path.join(PROJECT_ROOT, '.githooks')
const HOOK_FILES = ['pre-commit', 'pre-push', 'post-commit']

function isGitWorktree() {
  return fs.existsSync(path.join(PROJECT_ROOT, '.git'))
}

function main() {
  if (process.env.CI === 'true' || process.env.CI === '1') {
    return
  }

  if (!isGitWorktree() || !fs.existsSync(HOOKS_DIR)) {
    return
  }

  try {
    execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
      cwd: PROJECT_ROOT,
      stdio: 'ignore',
    })
  } catch (error) {
    console.warn(
      `[DayDock] Warning: unable to set git core.hooksPath: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return
  }

  for (const hookName of HOOK_FILES) {
    const hookPath = path.join(HOOKS_DIR, hookName)
    if (!fs.existsSync(hookPath)) continue
    try {
      fs.chmodSync(hookPath, 0o755)
    } catch {
      // Best-effort on platforms that ignore POSIX file modes.
    }
  }

  console.log('[DayDock] Git hooks enabled (core.hooksPath=.githooks).')
}

main()
