import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', '..', '..', 'scripts', 'privacy-guard.mjs')
const ZERO_SHA = '0000000000000000000000000000000000000000'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function initTempRepo(email = 'owner@example.test', name = 'Synthetic Owner'): string {
  const repoDir = makeTempDir('daydock-privacy-repo-')
  git(repoDir, ['init'])
  git(repoDir, ['config', 'user.email', email])
  git(repoDir, ['config', 'user.name', name])
  return repoDir
}

function runGuard(
  repoDir: string,
  args: string[],
  options: { stdin?: string; extraEnv?: Record<string, string> } = {},
) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: repoDir,
    encoding: 'utf8',
    input: options.stdin ?? '',
    env: {
      ...process.env,
      DAYDOCK_PRIVACY_IGNORE_DEFAULT_RULES: '1',
      DAYDOCK_PRIVACY_RULES: '',
      DAYDOCK_PRIVACY_REQUIRE_LOCAL_RULES: '',
      ...(options.extraEnv ?? {}),
    },
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('privacy-guard.mjs', () => {
  it('passes clean staged files and synthetic placeholders', () => {
    const repoDir = initTempRepo()
    fs.writeFileSync(
      path.join(repoDir, 'sample.ts'),
      [
        'export const contact = "owner@example.com"',
        'export const db = "postgresql://postgres:password@localhost:5432/daydock"',
        'export const winExample = "C:\\\\Users\\\\Alice\\\\Documents"',
        'export const unixExample = "/Users/alice/projects"',
      ].join('\n'),
      'utf8',
    )
    fs.writeFileSync(path.join(repoDir, '.env.example'), 'DAYDOCK_DATA_DIR=./data\n', 'utf8')
    git(repoDir, ['add', 'sample.ts', '.env.example'])

    const result = runGuard(repoDir, ['--staged'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('PASS (staged)')
  })

  it('blocks staged secrets, local home paths, and forbidden files with redacted output', () => {
    const repoDir = initTempRepo()
    const syntheticGhToken = ['ghp', '_'.concat('A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6')].join('')
    const syntheticDbUrl = [
      'postgresql://',
      'produser',
      ':',
      'UltraRealCred9988',
      '@',
      'ep-cool-cloud.neon.tech/neondb',
    ].join('')
    const syntheticWinPath = ['C:', 'Users', 'NotSyntheticPerson', 'secret-notes.md'].join('\\')

    fs.writeFileSync(
      path.join(repoDir, 'leak.ts'),
      [
        `const token = "${syntheticGhToken}"`,
        `const dbUrl = "${syntheticDbUrl}"`,
        `const localPath = "${syntheticWinPath.replace(/\\/g, '\\\\')}"`,
      ].join('\n'),
      'utf8',
    )
    fs.writeFileSync(path.join(repoDir, '.env.local'), 'FOO=bar\n', 'utf8')
    git(repoDir, ['add', 'leak.ts', '.env.local'])

    const result = runGuard(repoDir, ['--staged'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('path:env-file')
    expect(result.stderr).toContain('secret:github-token')
    expect(result.stderr).toContain('secret:database-url-credentials')
    expect(result.stderr).toContain('privacy:windows-user-path')
    // Raw leaked values must be redacted in diagnostics
    expect(result.stderr).not.toContain(syntheticGhToken)
    expect(result.stderr).not.toContain('UltraRealCred9988')
  })

  it('honors inline privacy-guard:allow for built-in rules but not private rules by default', () => {
    const repoDir = initTempRepo()
    const rulesDir = makeTempDir('daydock-privacy-rules-')
    const rulesPath = path.join(rulesDir, 'denylist.json')
    const customMarker = ['acme', '-internal-secret-handle'].join('')
    fs.writeFileSync(
      rulesPath,
      JSON.stringify({
        literals: [{ id: 'private:internal-handle', value: customMarker }],
      }),
      'utf8',
    )

    const syntheticWinPath = ['C:', 'Users', 'CustomPerson', 'demo.txt'].join('\\')
    fs.writeFileSync(
      path.join(repoDir, 'notes.ts'),
      [
        `const allowedBuiltin = "${syntheticWinPath.replace(/\\/g, '\\\\')}" // privacy-guard:allow`,
        `const deniedPrivate = "${customMarker}" // privacy-guard:allow`,
      ].join('\n'),
      'utf8',
    )
    git(repoDir, ['add', 'notes.ts'])

    const result = runGuard(repoDir, ['--staged'], {
      extraEnv: { DAYDOCK_PRIVACY_RULES: rulesPath },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).not.toContain('privacy:windows-user-path')
    expect(result.stderr).toContain('private:internal-handle')
    expect(result.stderr).not.toContain(customMarker)
  })

  it('scans historical commits, commit messages, and author emails on pre-push', () => {
    const repoDir = initTempRepo('wrong-personal@example.org', 'Test User')
    const rulesDir = makeTempDir('daydock-privacy-rules-')
    const rulesPath = path.join(rulesDir, 'denylist.json')
    const forbiddenKeyword = ['private', '-cloud-host.invalid'].join('')
    fs.writeFileSync(
      rulesPath,
      JSON.stringify({
        literals: [{ id: 'private:cloud-domain', value: forbiddenKeyword }],
        allowedAuthorEmails: ['noreply@example.test'],
      }),
      'utf8',
    )

    // Commit 1 introduces a secret that is later deleted in commit 2.
    const syntheticKey = ['AKIA', '1234567890ABCDEF'].join('')
    fs.writeFileSync(path.join(repoDir, 'app.ts'), `export const k = "${syntheticKey}"\n`, 'utf8')
    git(repoDir, ['add', 'app.ts'])
    git(repoDir, ['commit', '-m', `feat: touch ${forbiddenKeyword}`])

    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const k = "clean"\n', 'utf8')
    git(repoDir, ['add', 'app.ts'])
    git(repoDir, ['commit', '-m', 'fix: remove key'])

    const headSha = git(repoDir, ['rev-parse', 'HEAD'])
    const stdinPayload = `refs/heads/main ${headSha} refs/heads/main ${ZERO_SHA}\n`

    const result = runGuard(repoDir, ['--pre-push'], {
      stdin: stdinPayload,
      extraEnv: { DAYDOCK_PRIVACY_RULES: rulesPath },
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('secret:aws-access-key')
    expect(result.stderr).toContain('private:cloud-domain')
    expect(result.stderr).toContain('private:author-email-not-allowed')
    expect(result.stderr).not.toContain(syntheticKey)
    expect(result.stderr).not.toContain(forbiddenKeyword)
  })
})
