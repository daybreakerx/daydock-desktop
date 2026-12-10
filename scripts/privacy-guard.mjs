#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ZERO_SHA = '0000000000000000000000000000000000000000'
const MAX_CONTENT_SCAN_BYTES = 1024 * 1024 * 2 // 2 MiB per file
const INLINE_ALLOW_MARKER = 'privacy-guard:allow'

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.icns',
  '.bmp',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.7z',
  '.wasm',
  '.data',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.webm',
  '.mp4',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.node',
])

const SYNTHETIC_PATH_SEGMENTS = new Set([
  'alice',
  'bob',
  'charlie',
  'user',
  'username',
  'yourname',
  'your-name',
  'your_name',
  'your-user',
  'your_user',
  'example',
  'demo',
  'test',
  'runner',
  'runneradmin',
  'administrator',
  'ubuntu',
  'vscode',
  'node',
  'me',
  'name',
  'owner',
  '<user>',
  '<username>',
  '...',
])

const SAFE_DB_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  'host.docker.internal',
  'postgres',
  'db',
  'host',
  'example.com',
  'example.org',
  'example.net',
  'example.test',
  'db.example.test',
  'db.example.com',
  'placeholder',
  'your-host',
  'your_host',
])

const SAFE_PLACEHOLDER_VALUES = [
  'example',
  'placeholder',
  'changeme',
  'replace_me',
  'replace-me',
  'your_',
  'your-',
  'dummy',
  'fake',
  'sample',
  'test',
  'password',
  'secret',
  'token',
  'xxxx',
  '****',
]

/**
 * Built-in blocked file path rules.
 * Strictly generic: never embed real usernames, emails, domains, or personal identifiers here.
 */
const BUILTIN_BLOCKED_PATH_RULES = [
  {
    id: 'path:env-file',
    label: 'Environment file (.env) must not be tracked',
    test(normalizedPath) {
      const base = path.posix.basename(normalizedPath).toLowerCase()
      if (base === '.env') return true
      if (base.startsWith('.env.')) {
        return !['.env.example', '.env.sample', '.env.template'].includes(base)
      }
      return false
    },
  },
  {
    id: 'path:private-key-file',
    label: 'Private key or certificate bundle must not be tracked',
    test(normalizedPath) {
      const base = path.posix.basename(normalizedPath).toLowerCase()
      return (
        /\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$/i.test(base) ||
        /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..+)?$/i.test(base)
      )
    },
  },
  {
    id: 'path:private-local-dir',
    label: 'Private local/cloud CLI directory must not be tracked',
    test(normalizedPath) {
      return /(?:^|\/)(?:\.local|\.vercel|\.cloudflare|\.daydock-data)\//i.test(normalizedPath)
    },
  },
  {
    id: 'path:runtime-archive-or-db',
    label: 'Runtime backup archive or local database file must not be tracked',
    test(normalizedPath) {
      const base = path.posix.basename(normalizedPath).toLowerCase()
      return (
        base.endsWith('.daydock.zip') ||
        /^daydock-archive-.*\.zip$/i.test(base) ||
        /\.(?:sqlite|sqlite3|db)$/i.test(base)
      )
    },
  },
  {
    id: 'path:credential-file',
    label: 'Credential file must not be tracked',
    test(normalizedPath) {
      const base = path.posix.basename(normalizedPath).toLowerCase()
      return (
        base === '.netrc' ||
        base === 'credentials.json' ||
        /^service-account.*\.json$/i.test(base)
      )
    },
  },
]

/**
 * Built-in generic secret & privacy content patterns.
 * Strictly structural: zero personal literals.
 */
const BUILTIN_CONTENT_RULES = [
  {
    id: 'secret:private-key-block',
    label: 'PEM private key header',
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    id: 'secret:github-token',
    label: 'GitHub personal/OAuth/fine-grained token',
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  {
    id: 'secret:aws-access-key',
    label: 'AWS / S3-compatible Access Key ID',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: 'secret:google-api-key',
    label: 'Google API key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: 'secret:openai-or-anthropic-key',
    label: 'AI provider API key (sk-*)',
    regex: /\bsk-(?:proj-|ant-api\d+-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    id: 'secret:stripe-live-key',
    label: 'Stripe live API key',
    regex: /\b(?:sk_live|rk_live|pk_live)_[A-Za-z0-9]{16,}\b/g,
  },
  {
    id: 'secret:slack-token',
    label: 'Slack token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    id: 'secret:daydock-cloud-token',
    label: 'DayDock cloud bearer token',
    regex: /\bdaydock_(?:ak|oat)_[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    id: 'secret:jwt-token',
    label: 'Hard-coded JWT token',
    regex: /\beyJ[A-Za-z0-9_-]{16,}\.eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    id: 'secret:database-url-credentials',
    label: 'Database connection URL with embedded credentials',
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/([^:\s'"`<>]+):([^@\s'"`<>]+)@([^\s'"`/:<>?]+)/gi,
    validate(match) {
      const password = (match[2] ?? '').toLowerCase()
      const host = (match[3] ?? '').toLowerCase()
      if (SAFE_DB_HOSTS.has(host) || host.endsWith('.example.test') || host.endsWith('.example.com')) {
        return false
      }
      if (host.includes('${') || password.includes('${')) {
        return false
      }
      if (SAFE_PLACEHOLDER_VALUES.some((token) => password.includes(token))) {
        return false
      }
      return true
    },
  },
  {
    id: 'secret:bearer-header',
    label: 'Hard-coded Authorization Bearer token',
    regex: /Authorization\s*[:=]\s*['"]?Bearer\s+([A-Za-z0-9._~+/-]{24,}=*)['"]?/gi,
    validate(match) {
      const token = (match[1] ?? '').toLowerCase()
      return !SAFE_PLACEHOLDER_VALUES.some((placeholder) => token.includes(placeholder))
    },
  },
  {
    id: 'privacy:windows-user-path',
    label: 'Local Windows user home directory path',
    regex: /(?:^|[\s'"`(,;=/\\])([A-Za-z]:\\+Users\\+([^\\\s'"`),;<>]+))/g,
    validate(match) {
      const userSegment = (match[2] ?? '').trim().toLowerCase()
      if (!userSegment || userSegment.startsWith('$') || userSegment.startsWith('<') || userSegment.startsWith('{')) {
        return false
      }
      if (userSegment.includes('*') || userSegment.includes('?')) {
        return false
      }
      return !SYNTHETIC_PATH_SEGMENTS.has(userSegment)
    },
  },
  {
    id: 'privacy:unix-user-path',
    label: 'Local macOS/Linux user home directory path',
    regex: /(?:^|[\s'"`(,;])(\/(?:Users|home)\/([^/\s'"`),;<>]+))/g,
    validate(match) {
      const userSegment = (match[2] ?? '').trim().toLowerCase()
      if (!userSegment || userSegment.startsWith('$') || userSegment.startsWith('<') || userSegment.startsWith('{')) {
        return false
      }
      if (userSegment.includes('*') || userSegment.includes('?')) {
        return false
      }
      return !SYNTHETIC_PATH_SEGMENTS.has(userSegment)
    },
  },
]

function normalizeRepoPath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '')
}

export function redactValue(raw) {
  const value = String(raw ?? '').trim()
  if (value.length <= 8) {
    return `<redacted len=${value.length}>`
  }
  return `${value.slice(0, 3)}…${value.slice(-3)} (len=${value.length})`
}

function escapeRegexLiteral(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isLikelyBinary(filePath, contentBuffer) {
  const ext = path.extname(filePath).toLowerCase()
  if (BINARY_EXTENSIONS.has(ext)) {
    return true
  }
  if (!contentBuffer) {
    return false
  }
  const sampleLen = Math.min(contentBuffer.length, 4096)
  for (let i = 0; i < sampleLen; i += 1) {
    if (contentBuffer[i] === 0) {
      return true
    }
  }
  return false
}

function resolveRepoRoot(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return SCRIPT_ROOT
  }
}

export function resolvePrivateRulePaths(options = {}) {
  const projectRoot = options.projectRoot ?? resolveRepoRoot()
  const envPaths = (options.envRulePaths ?? process.env.DAYDOCK_PRIVACY_RULES ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)

  const candidates = [
    ...envPaths,
    ...(options.skipDefaultLocations
      ? []
      : [
          path.join(os.homedir(), '.config', 'daydock', 'privacy-denylist.json'),
          path.join(projectRoot, '.local', 'privacy-denylist.json'),
        ]),
  ]

  const seen = new Set()
  const existing = []
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      existing.push(resolved)
    }
  }
  return existing
}

export function loadPrivateConfig(ruleFilePaths) {
  const merged = {
    contentRules: [],
    blockedPathRules: [],
    allowedAuthorEmails: null,
    ignorePaths: [],
    loadedFiles: [],
  }

  for (const filePath of ruleFilePaths) {
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    } catch (error) {
      throw new Error(
        `Failed to parse external privacy rules file (${path.basename(filePath)}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    if (!parsed || typeof parsed !== 'object') {
      continue
    }

    merged.loadedFiles.push(filePath)

    if (Array.isArray(parsed.literals)) {
      for (const [index, entry] of parsed.literals.entries()) {
        if (typeof entry === 'string' && entry.trim().length > 0) {
          merged.contentRules.push({
            id: `private:literal-${index + 1}`,
            label: 'Matched external private literal rule',
            regex: new RegExp(escapeRegexLiteral(entry), 'gi'),
            allowInlineIgnore: false,
            isPrivate: true,
          })
        } else if (entry && typeof entry === 'object' && typeof entry.value === 'string' && entry.value.trim().length > 0) {
          const flags = entry.caseSensitive ? 'g' : 'gi'
          merged.contentRules.push({
            id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `private:literal-${index + 1}`,
            label:
              typeof entry.label === 'string' && entry.label.trim()
                ? entry.label.trim()
                : 'Matched external private literal rule',
            regex: new RegExp(escapeRegexLiteral(entry.value), flags),
            allowInlineIgnore: entry.allowInlineIgnore === true,
            isPrivate: true,
          })
        }
      }
    }

    if (Array.isArray(parsed.patterns)) {
      for (const [index, entry] of parsed.patterns.entries()) {
        if (!entry || typeof entry !== 'object' || typeof entry.regex !== 'string' || !entry.regex.trim()) {
          continue
        }
        const rawFlags = typeof entry.flags === 'string' ? entry.flags : 'gi'
        const flags = rawFlags.includes('g') ? rawFlags : `${rawFlags}g`
        merged.contentRules.push({
          id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `private:pattern-${index + 1}`,
          label:
            typeof entry.label === 'string' && entry.label.trim()
              ? entry.label.trim()
              : 'Matched external private pattern rule',
          regex: new RegExp(entry.regex, flags),
          allowInlineIgnore: entry.allowInlineIgnore === true,
          isPrivate: true,
        })
      }
    }

    if (Array.isArray(parsed.blockedPaths)) {
      for (const [index, pattern] of parsed.blockedPaths.entries()) {
        if (typeof pattern !== 'string' || !pattern.trim()) continue
        const re = new RegExp(pattern, 'i')
        merged.blockedPathRules.push({
          id: `private:path-${index + 1}`,
          label: 'Matched external private blocked-path rule',
          test(normalizedPath) {
            return re.test(normalizedPath)
          },
        })
      }
    }

    if (Array.isArray(parsed.allowedAuthorEmails) && parsed.allowedAuthorEmails.length > 0) {
      if (!merged.allowedAuthorEmails) {
        merged.allowedAuthorEmails = new Set()
      }
      for (const email of parsed.allowedAuthorEmails) {
        if (typeof email === 'string' && email.trim()) {
          merged.allowedAuthorEmails.add(email.trim().toLowerCase())
        }
      }
    }

    if (Array.isArray(parsed.ignorePaths)) {
      for (const pattern of parsed.ignorePaths) {
        if (typeof pattern === 'string' && pattern.trim()) {
          merged.ignorePaths.push(new RegExp(pattern, 'i'))
        }
      }
    }
  }

  return merged
}

export function scanPath(filePath, privateConfig) {
  const normalizedPath = normalizeRepoPath(filePath)
  const findings = []

  const allPathRules = [...BUILTIN_BLOCKED_PATH_RULES, ...(privateConfig?.blockedPathRules ?? [])]
  for (const rule of allPathRules) {
    if (rule.test(normalizedPath)) {
      findings.push({
        ruleId: rule.id,
        label: rule.label,
        file: normalizedPath,
        line: null,
        preview: normalizedPath,
      })
    }
  }

  return findings
}

export function scanTextLines(lines, context, privateConfig) {
  const findings = []
  const normalizedPath = context.file ? normalizeRepoPath(context.file) : null
  const ignorePaths = privateConfig?.ignorePaths ?? []

  if (normalizedPath && ignorePaths.some((re) => re.test(normalizedPath))) {
    return findings
  }

  const allRules = [...BUILTIN_CONTENT_RULES, ...(privateConfig?.contentRules ?? [])]

  for (const { lineNumber, text } of lines) {
    if (!text) continue
    const hasInlineAllow = text.includes(INLINE_ALLOW_MARKER)

    for (const rule of allRules) {
      if (hasInlineAllow && rule.allowInlineIgnore !== false) {
        continue
      }

      const re = new RegExp(rule.regex.source, rule.regex.flags)
      let match
      while ((match = re.exec(text)) !== null) {
        if (typeof rule.validate === 'function' && !rule.validate(match)) {
          continue
        }
        const matchedText = match[1] ?? match[0]
        findings.push({
          ruleId: rule.id,
          label: rule.label,
          file: normalizedPath ?? context.label ?? '<metadata>',
          commit: context.commit ?? null,
          line: lineNumber,
          preview: redactValue(matchedText),
        })
        if (match[0].length === 0) {
          re.lastIndex += 1
        }
      }
    }
  }

  return findings
}

export function parseAddedDiffLines(diffOutput) {
  const files = new Map()
  let currentFile = null
  let currentLineNumber = 0

  const lines = diffOutput.split(/\r?\n/)
  for (const line of lines) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim()
      if (target === '/dev/null') {
        currentFile = null
      } else {
        currentFile = target.startsWith('b/') ? target.slice(2) : target
        if (!files.has(currentFile)) {
          files.set(currentFile, [])
        }
      }
      continue
    }

    if (line.startsWith('@@ ')) {
      const hunkMatch = /\+(\d+)(?:,\d+)?/.exec(line)
      if (hunkMatch) {
        currentLineNumber = Number.parseInt(hunkMatch[1], 10)
      }
      continue
    }

    if (!currentFile) continue

    if (line.startsWith('+') && !line.startsWith('+++')) {
      files.get(currentFile).push({
        lineNumber: currentLineNumber,
        text: line.slice(1),
      })
      currentLineNumber += 1
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      currentLineNumber += 1
    }
  }

  return files
}

function runGit(args, options = {}) {
  return execFileSync('git', args, {
    cwd: options.cwd ?? resolveRepoRoot(),
    encoding: options.encoding ?? 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function scanStaged(privateConfig, repoRoot) {
  const findings = []
  const rawNames = runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
    cwd: repoRoot,
  })
  const stagedFiles = rawNames.split('\0').filter(Boolean)

  for (const filePath of stagedFiles) {
    findings.push(...scanPath(filePath, privateConfig))
  }

  const diffOutput = runGit(
    ['diff', '--cached', '--unified=0', '--no-color', '--diff-filter=ACMR'],
    { cwd: repoRoot },
  )
  const addedByFile = parseAddedDiffLines(diffOutput)

  for (const [filePath, addedLines] of addedByFile.entries()) {
    if (isLikelyBinary(filePath, null)) continue
    findings.push(...scanTextLines(addedLines, { file: filePath }, privateConfig))
  }

  return {
    findings,
    scannedFiles: stagedFiles.length,
    scannedCommits: 0,
  }
}

function scanAllTracked(privateConfig, repoRoot) {
  const findings = []
  const rawNames = runGit(['ls-files', '-z'], { cwd: repoRoot })
  const trackedFiles = rawNames.split('\0').filter(Boolean)

  for (const filePath of trackedFiles) {
    findings.push(...scanPath(filePath, privateConfig))

    const absolutePath = path.join(repoRoot, filePath)
    if (!fs.existsSync(absolutePath)) continue
    const stat = fs.statSync(absolutePath)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CONTENT_SCAN_BYTES) {
      continue
    }

    const buffer = fs.readFileSync(absolutePath)
    if (isLikelyBinary(filePath, buffer)) continue

    const textLines = buffer
      .toString('utf8')
      .split(/\r?\n/)
      .map((text, index) => ({ lineNumber: index + 1, text }))
    findings.push(...scanTextLines(textLines, { file: filePath }, privateConfig))
  }

  return {
    findings,
    scannedFiles: trackedFiles.length,
    scannedCommits: 0,
  }
}

function collectCommitsForPush(stdinText, repoRoot) {
  const commitSet = new Set()
  const refUpdates = stdinText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (refUpdates.length === 0) {
    const fallbackRange = runGit(['rev-list', 'HEAD', '--not', '--remotes'], {
      cwd: repoRoot,
    }).trim()
    if (fallbackRange) {
      for (const sha of fallbackRange.split(/\r?\n/).filter(Boolean)) {
        commitSet.add(sha)
      }
    }
    return [...commitSet]
  }

  for (const line of refUpdates) {
    const parts = line.split(/\s+/)
    if (parts.length < 4) continue
    const [, localSha, , remoteSha] = parts
    if (!localSha || localSha === ZERO_SHA) {
      continue
    }

    let revListArgs
    if (!remoteSha || remoteSha === ZERO_SHA) {
      revListArgs = ['rev-list', localSha, '--not', '--remotes']
    } else {
      revListArgs = ['rev-list', `${remoteSha}..${localSha}`]
    }

    const output = runGit(revListArgs, { cwd: repoRoot }).trim()
    if (output) {
      for (const sha of output.split(/\r?\n/).filter(Boolean)) {
        commitSet.add(sha)
      }
    }
  }

  return [...commitSet]
}

export function checkCommitMetadata(metadata, privateConfig) {
  const findings = []
  const shortSha = metadata.sha.slice(0, 8)

  if (privateConfig?.allowedAuthorEmails) {
    for (const [role, email] of [
      ['author', metadata.authorEmail],
      ['committer', metadata.committerEmail],
    ]) {
      const normalized = (email ?? '').trim().toLowerCase()
      if (normalized && !privateConfig.allowedAuthorEmails.has(normalized)) {
        findings.push({
          ruleId: 'private:author-email-not-allowed',
          label: `Commit ${role} email is not in allowedAuthorEmails`,
          file: `<commit:${shortSha} ${role}-email>`,
          commit: shortSha,
          line: null,
          preview: redactValue(normalized),
        })
      }
    }
  }

  const metadataLines = [
    { lineNumber: 1, text: metadata.authorName ?? '' },
    { lineNumber: 2, text: metadata.authorEmail ?? '' },
    { lineNumber: 3, text: metadata.committerName ?? '' },
    { lineNumber: 4, text: metadata.committerEmail ?? '' },
    ...String(metadata.message ?? '')
      .split(/\r?\n/)
      .map((text, index) => ({ lineNumber: index + 5, text })),
  ]

  findings.push(
    ...scanTextLines(
      metadataLines,
      { label: `<commit:${shortSha} metadata>`, commit: shortSha },
      privateConfig,
    ),
  )

  return findings
}

function scanPrePush(privateConfig, stdinText, repoRoot) {
  const commits = collectCommitsForPush(stdinText, repoRoot)
  const findings = []
  let scannedFileTouches = 0

  for (const sha of commits) {
    const shortSha = sha.slice(0, 8)
    const metaRaw = runGit(['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', sha], {
      cwd: repoRoot,
    })
    const [authorName = '', authorEmail = '', committerName = '', committerEmail = '', message = ''] =
      metaRaw.split('\0')

    findings.push(
      ...checkCommitMetadata(
        { sha, authorName, authorEmail, committerName, committerEmail, message },
        privateConfig,
      ),
    )

    const touchedRaw = runGit(
      [
        'diff-tree',
        '--no-commit-id',
        '--name-only',
        '-r',
        '--root',
        '--diff-filter=ACMR',
        '-z',
        sha,
      ],
      { cwd: repoRoot },
    )
    const touchedFiles = touchedRaw.split('\0').filter(Boolean)
    scannedFileTouches += touchedFiles.length

    for (const filePath of touchedFiles) {
      for (const finding of scanPath(filePath, privateConfig)) {
        findings.push({ ...finding, commit: shortSha })
      }
    }

    const patchOutput = runGit(
      ['show', '--format=', '--unified=0', '--no-color', '--root', '--diff-filter=ACMR', sha],
      { cwd: repoRoot },
    )
    const addedByFile = parseAddedDiffLines(patchOutput)

    for (const [filePath, addedLines] of addedByFile.entries()) {
      if (isLikelyBinary(filePath, null)) continue
      findings.push(
        ...scanTextLines(addedLines, { file: filePath, commit: shortSha }, privateConfig),
      )
    }
  }

  return {
    findings,
    scannedFiles: scannedFileTouches,
    scannedCommits: commits.length,
  }
}

function readStdinIfPiped() {
  if (process.stdin.isTTY) {
    return ''
  }
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

function printFindings(mode, result, privateConfig) {
  const { findings, scannedFiles, scannedCommits } = result
  const privateRuleCount =
    privateConfig.contentRules.length +
    privateConfig.blockedPathRules.length +
    (privateConfig.allowedAuthorEmails ? 1 : 0)

  if (findings.length === 0) {
    const scopeSummary =
      mode === 'pre-push'
        ? `${scannedCommits} commit(s), ${scannedFileTouchesLabel(scannedFiles)}`
        : `${scannedFiles} file(s)`
    const privateNote =
      privateConfig.loadedFiles.length > 0
        ? ` (+${privateRuleCount} external rule(s))`
        : ''
    console.log(`[privacy-guard] PASS (${mode}): scanned ${scopeSummary}${privateNote}.`)
    return
  }

  console.error(
    `\n[privacy-guard] BLOCKED (${mode}): found ${findings.length} potential secret/privacy issue(s):\n`,
  )

  for (const finding of findings) {
    const commitPrefix = finding.commit ? `[${finding.commit}] ` : ''
    const location = finding.line ? `${finding.file}:${finding.line}` : finding.file
    console.error(`  - ${commitPrefix}${location}`)
    console.error(`    rule:    ${finding.ruleId} — ${finding.label}`)
    console.error(`    match:   ${finding.preview}`)
  }

  console.error(
    '\n[privacy-guard] Action required: remove the sensitive data (or replace it with synthetic placeholders such as example.test).',
  )
  console.error(
    `[privacy-guard] If a built-in rule hit a verified synthetic false positive, append "${INLINE_ALLOW_MARKER}" on that line.\n`,
  )
}

function scannedFileTouchesLabel(count) {
  return `${count} file change(s)`
}

function main() {
  const args = new Set(process.argv.slice(2))
  let mode = 'all'
  if (args.has('--staged')) {
    mode = 'staged'
  } else if (args.has('--pre-push')) {
    mode = 'pre-push'
  }

  const repoRoot = resolveRepoRoot()
  const ruleFiles = resolvePrivateRulePaths({
    projectRoot: repoRoot,
    skipDefaultLocations: process.env.DAYDOCK_PRIVACY_IGNORE_DEFAULT_RULES === '1',
  })
  if (process.env.DAYDOCK_PRIVACY_REQUIRE_LOCAL_RULES === '1' && ruleFiles.length === 0) {
    console.error(
      '[privacy-guard] ERROR: DAYDOCK_PRIVACY_REQUIRE_LOCAL_RULES=1 is set, but no external private rule file was found.',
    )
    process.exitCode = 1
    return
  }

  const privateConfig = loadPrivateConfig(ruleFiles)

  let result
  if (mode === 'staged') {
    result = scanStaged(privateConfig, repoRoot)
  } else if (mode === 'pre-push') {
    const stdinText = readStdinIfPiped()
    result = scanPrePush(privateConfig, stdinText, repoRoot)
  } else {
    result = scanAllTracked(privateConfig, repoRoot)
  }

  printFindings(mode, result, privateConfig)
  if (result.findings.length > 0) {
    process.exitCode = 1
  }
}

const isEntryPoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isEntryPoint) {
  try {
    main()
  } catch (error) {
    console.error(
      `[privacy-guard] ERROR: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exitCode = 1
  }
}
