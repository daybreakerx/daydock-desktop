#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKSPACE_ROOT = path.resolve(PROJECT_ROOT, '..', '..')
const DIST_DIR = path.join(PROJECT_ROOT, 'dist-electron')
const STANDALONE_DIR = path.join(PROJECT_ROOT, '.next', 'standalone')
const MCP_EXTERNALS = ['@electric-sql/pglite', 'archiver', 'unpdf', 'css-tree']
const PGLITE_PACKAGE = '@electric-sql/pglite'
const PGLITE_ASSETS = ['pglite.wasm', 'pglite.data']
const REQUIRED_RUNTIME_PACKAGES = ['archiver', 'unpdf', 'css-tree', PGLITE_PACKAGE]

function log(message) {
  console.log(`[DayDock] ${message}`)
}

function fail(message) {
  throw new Error(message)
}

function removePath(target) {
  try {
    const stat = fs.lstatSync(target)
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(target)
      return
    }
  } catch {
    return
  }

  fs.rmSync(target, { recursive: true, force: true })
}

function copyDirectory(source, target) {
  removePath(target)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(source, target, {
    recursive: true,
    force: true,
    dereference: true,
  })
}

function copyFile(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
}

function resolveWithExtensions(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    `${basePath}.json`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.js'),
    path.join(basePath, 'index.mjs'),
    path.join(basePath, 'index.cjs'),
    path.join(basePath, 'index.json'),
  ]

  if (basePath.endsWith('.js')) {
    const withoutJs = basePath.slice(0, -3)
    candidates.push(`${withoutJs}.ts`, `${withoutJs}.tsx`)
  }

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // Try the next extension candidate.
    }
  }

  return null
}

function resolvePathAlias(importPath) {
  const withoutAlias = importPath.slice(2)
  const basePath = path.join(PROJECT_ROOT, 'src', ...withoutAlias.split('/'))
  return resolveWithExtensions(basePath)
}

function resolveWorkspacePackage(importPath) {
  const match = /^@daydock\/(core|ui)\/(.+)$/.exec(importPath)
  if (!match) return null
  const [, pkgName, subpath] = match
  const basePath = path.join(WORKSPACE_ROOT, 'packages', pkgName, 'src', ...subpath.split('/'))
  return resolveWithExtensions(basePath)
}

const aliasPlugin = {
  name: 'daydock-tsconfig-paths',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^@\// }, (args) => {
      const resolved = resolvePathAlias(args.path)
      if (!resolved) {
        return {
          errors: [{ text: `Unable to resolve TypeScript path alias: ${args.path}` }],
        }
      }
      return { path: resolved }
    })

    buildApi.onResolve({ filter: /^@daydock\/(core|ui)\// }, (args) => {
      const resolved = resolveWorkspacePackage(args.path)
      if (!resolved) {
        return {
          errors: [{ text: `Unable to resolve workspace package import: ${args.path}` }],
        }
      }
      return { path: resolved }
    })
  },
}

async function compileElectronSources() {
  fs.mkdirSync(DIST_DIR, { recursive: true })

  const sharedOptions = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'warning',
  }

  await build({
    ...sharedOptions,
    entryPoints: [path.join(PROJECT_ROOT, 'electron', 'main.ts')],
    outfile: path.join(DIST_DIR, 'main.cjs'),
  })

  await build({
    ...sharedOptions,
    entryPoints: [path.join(PROJECT_ROOT, 'electron', 'preload.ts')],
    outfile: path.join(DIST_DIR, 'preload.cjs'),
  })
}

async function compileMcpServer() {
  await build({
    entryPoints: [path.join(PROJECT_ROOT, 'scripts', 'mcp-stdio.ts')],
    outfile: path.join(DIST_DIR, 'mcp-stdio.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: MCP_EXTERNALS,
    plugins: [aliasPlugin],
    sourcemap: false,
    logLevel: 'warning',
  })
}

function readPackageJson(packageDir) {
  const packageJsonPath = path.join(packageDir, 'package.json')
  if (!fs.existsSync(packageJsonPath)) {
    fail(`Package manifest is missing: ${packageJsonPath}`)
  }
  return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
}

function resolveInstalledPackage(fromDirectory, packageName) {
  let current = fromDirectory

  while (true) {
    const candidate = path.join(current, 'node_modules', ...packageName.split('/'))
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate)
    }

    const parent = path.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

function collectRuntimePackageClosure(rootPackages) {
  const packages = new Map()
  const queue = rootPackages.map((name) => ({
    name,
    fromDirectory: PROJECT_ROOT,
    optional: false,
  }))

  while (queue.length > 0) {
    const entry = queue.shift()
    if (!entry) break

    const packageDir = resolveInstalledPackage(entry.fromDirectory, entry.name)
    if (!packageDir) {
      if (entry.optional) continue
      fail(`Runtime package is not installed: ${entry.name}`)
    }

    const packageJson = readPackageJson(packageDir)
    const existing = packages.get(entry.name)
    if (existing) {
      if (existing.version !== packageJson.version) {
        console.warn(
          `[DayDock] Warning: ${entry.name} has multiple versions in the runtime closure; using ${existing.version}, skipping ${packageJson.version}`,
        )
      }
      continue
    }

    packages.set(entry.name, {
      name: entry.name,
      version: packageJson.version,
      directory: packageDir,
    })

    for (const dependencyName of Object.keys(packageJson.dependencies ?? {})) {
      queue.push({
        name: dependencyName,
        fromDirectory: packageDir,
        optional: false,
      })
    }

    for (const dependencyName of Object.keys(packageJson.optionalDependencies ?? {})) {
      queue.push({
        name: dependencyName,
        fromDirectory: packageDir,
        optional: true,
      })
    }
  }

  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name))
}

function materializeRuntimePackages(packageNames) {
  const closure = collectRuntimePackageClosure(packageNames)
  const standaloneNodeModules = path.join(STANDALONE_DIR, 'node_modules')

  for (const runtimePackage of closure) {
    const target = path.join(
      standaloneNodeModules,
      ...runtimePackage.name.split('/'),
    )
    copyDirectory(runtimePackage.directory, target)
  }

  return closure
}

function isUsableRuntimePackage(packageName) {
  const target = path.join(
    STANDALONE_DIR,
    'node_modules',
    ...packageName.split('/'),
  )

  try {
    const stat = fs.lstatSync(target)
    if (stat.isSymbolicLink()) {
      if (!fs.statSync(target).isDirectory()) {
        return false
      }
    } else if (!stat.isDirectory()) {
      return false
    }
    return fs.existsSync(path.join(target, 'package.json'))
  } catch {
    return false
  }
}

function verifyRuntimePackages(packageNames) {
  const standaloneNodeModules = path.join(STANDALONE_DIR, 'node_modules')

  for (const packageName of packageNames) {
    const packageDir = path.join(standaloneNodeModules, ...packageName.split('/'))
    let stat

    try {
      stat = fs.statSync(packageDir)
    } catch {
      fail(`Runtime package is missing or has a broken symlink: ${packageDir}`)
    }

    if (!stat.isDirectory() || !fs.existsSync(path.join(packageDir, 'package.json'))) {
      fail(`Runtime package is unusable: ${packageDir}`)
    }
  }
}

function verifyPgliteAssets() {
  const pgliteDist = path.join(
    STANDALONE_DIR,
    'node_modules',
    '@electric-sql',
    'pglite',
    'dist',
  )

  for (const asset of PGLITE_ASSETS) {
    const assetPath = path.join(pgliteDist, asset)
    if (!fs.existsSync(assetPath) || fs.statSync(assetPath).size === 0) {
      fail(`PGlite runtime asset is missing or empty: ${assetPath}`)
    }
  }

  return pgliteDist
}

async function main() {
  if (!fs.existsSync(path.join(PROJECT_ROOT, 'node_modules'))) {
    fail('node_modules is missing. Install dependencies before building the desktop app.')
  }

  log('Compiling Electron main process and preload...')
  await compileElectronSources()

  log('Compiling local stdio MCP server...')
  await compileMcpServer()

  const rootServerPath = path.join(STANDALONE_DIR, 'server.js')
  const monorepoServerPath = path.join(STANDALONE_DIR, 'apps', 'desktop', 'server.js')
  const serverPath = fs.existsSync(rootServerPath) ? rootServerPath : monorepoServerPath
  if (!fs.existsSync(serverPath)) {
    fail('Next.js standalone server is missing. Run `pnpm build` first.')
  }
  const serverAppDir = path.dirname(serverPath)

  const staticDir = path.join(PROJECT_ROOT, '.next', 'static')
  if (!fs.existsSync(staticDir)) {
    fail('Next.js static assets are missing. Run `pnpm build` first.')
  }

  const drizzleDir = path.join(PROJECT_ROOT, 'drizzle')
  if (!fs.existsSync(drizzleDir)) {
    fail('Drizzle migrations are missing. Run `pnpm db:generate` first.')
  }

  copyDirectory(staticDir, path.join(serverAppDir, '.next', 'static'))

  const publicDir = path.join(PROJECT_ROOT, 'public')
  const standalonePublicDir = path.join(serverAppDir, 'public')
  if (fs.existsSync(publicDir)) {
    copyDirectory(publicDir, standalonePublicDir)
  } else {
    removePath(standalonePublicDir)
  }

  copyDirectory(drizzleDir, path.join(STANDALONE_DIR, 'drizzle'))
  if (serverAppDir !== STANDALONE_DIR) {
    copyDirectory(drizzleDir, path.join(serverAppDir, 'drizzle'))
  }

  copyFile(
    path.join(PROJECT_ROOT, 'electron', 'standalone-entry.cjs'),
    path.join(STANDALONE_DIR, 'standalone-entry.cjs'),
  )
  copyFile(
    path.join(DIST_DIR, 'mcp-stdio.cjs'),
    path.join(STANDALONE_DIR, 'mcp-stdio.cjs'),
  )

  const pgliteDist = path.join(
    STANDALONE_DIR,
    'node_modules',
    '@electric-sql',
    'pglite',
    'dist',
  )
  const pgliteAssetsComplete = PGLITE_ASSETS.every((asset) => {
    const assetPath = path.join(pgliteDist, asset)
    return fs.existsSync(assetPath) && fs.statSync(assetPath).size > 0
  })

  const runtimePackagesToRepair = REQUIRED_RUNTIME_PACKAGES.filter((packageName) => {
    if (!isUsableRuntimePackage(packageName)) {
      return true
    }
    return packageName === PGLITE_PACKAGE && !pgliteAssetsComplete
  })

  let materializedPackages = []
  if (runtimePackagesToRepair.length > 0) {
    log(`Repairing external runtime packages: ${runtimePackagesToRepair.join(', ')}`)
    materializedPackages = materializeRuntimePackages(runtimePackagesToRepair)
  } else {
    log('External runtime packages already present in the standalone output')
  }

  verifyRuntimePackages(REQUIRED_RUNTIME_PACKAGES)
  verifyPgliteAssets()

  const mcpBundlePath = path.join(STANDALONE_DIR, 'mcp-stdio.cjs')
  const standaloneEntryPath = path.join(STANDALONE_DIR, 'standalone-entry.cjs')

  log('Standalone build completed successfully:')
  console.log(`  Electron main:      ${path.join(DIST_DIR, 'main.cjs')}`)
  console.log(`  Electron preload:   ${path.join(DIST_DIR, 'preload.cjs')}`)
  console.log(`  Next standalone:    ${serverPath}`)
  console.log(`  Shutdown wrapper:   ${standaloneEntryPath}`)
  console.log(`  Local MCP bundle:   ${mcpBundlePath}`)
  console.log(`  Drizzle migrations: ${path.join(STANDALONE_DIR, 'drizzle')}`)
  console.log(
    `  External packages:  OK (${REQUIRED_RUNTIME_PACKAGES.join(', ')}; ${materializedPackages.length} package dirs materialized)`,
  )
  console.log(
    `  PGlite WASM:        OK (${PGLITE_ASSETS.map((asset) => path.join(pgliteDist, asset)).join(', ')})`,
  )
}

try {
  await main()
} catch (error) {
  console.error('\n[DayDock] Electron build failed.')
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
}
