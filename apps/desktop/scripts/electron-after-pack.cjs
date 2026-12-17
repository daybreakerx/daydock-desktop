/* eslint-disable @typescript-eslint/no-require-imports */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const REQUIRED_FILES = [
  'standalone-entry.cjs',
  'mcp-stdio.cjs',
  'node_modules/@electric-sql/pglite/dist/pglite.wasm',
  'node_modules/@electric-sql/pglite/dist/pglite.data',
]

const REQUIRED_DIRECTORIES = ['drizzle']

function log(message) {
  console.log(`[DayDock][afterPack] ${message}`)
}

function removeExisting(target) {
  let stat
  try {
    stat = fs.lstatSync(target)
  } catch {
    return
  }

  if (stat.isSymbolicLink()) {
    fs.unlinkSync(target)
    return
  }

  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 })
}

/**
 * Detects whether a dereferenced package directory lives inside a pnpm store
 * layout (`.../.pnpm/<storeKey>/node_modules/<pkg>` or `@scope/<pkg>`) and
 * returns the sibling `node_modules` directory that holds its direct/peer
 * dependencies.
 */
function findPnpmSiblingNodeModulesDir(realTargetDir) {
  const parent = path.dirname(realTargetDir)
  const parentName = path.basename(parent)

  if (parentName === 'node_modules') {
    const storeEntryDir = path.dirname(parent)
    if (path.basename(path.dirname(storeEntryDir)) === '.pnpm') {
      return parent
    }
    return null
  }

  if (parentName.startsWith('@')) {
    const grandParent = path.dirname(parent)
    if (path.basename(grandParent) === 'node_modules') {
      const storeEntryDir = path.dirname(grandParent)
      if (path.basename(path.dirname(storeEntryDir)) === '.pnpm') {
        return grandParent
      }
    }
  }

  return null
}

/**
 * Copies pnpm sibling dependencies from `.pnpm/<storeKey>/node_modules` into
 * `<targetPackageDir>/node_modules` so Node.js resolves transitive dependencies
 * without needing symlinks back into `.pnpm`.
 */
function materializePnpmSiblings(realPkgDir, targetPkgDir, visitedRealDirs, stats) {
  const siblingNodeModulesDir = findPnpmSiblingNodeModulesDir(realPkgDir)
  if (!siblingNodeModulesDir) {
    return
  }

  const destNodeModulesDir = path.join(targetPkgDir, 'node_modules')
  const entries = fs.readdirSync(siblingNodeModulesDir, { withFileTypes: true })

  for (const entry of entries) {
    if (entry.name === '.bin' || entry.name === '.pnpm') {
      continue
    }

    const sourceEntry = path.join(siblingNodeModulesDir, entry.name)

    if (entry.name.startsWith('@')) {
      const scopeEntries = fs.readdirSync(sourceEntry, { withFileTypes: true })
      for (const scoped of scopeEntries) {
        const scopedSource = path.join(sourceEntry, scoped.name)
        const scopedTarget = path.join(destNodeModulesDir, entry.name, scoped.name)
        materializePackageLinkOrDir(scopedSource, scopedTarget, realPkgDir, visitedRealDirs, stats)
      }
      continue
    }

    const targetEntry = path.join(destNodeModulesDir, entry.name)
    materializePackageLinkOrDir(sourceEntry, targetEntry, realPkgDir, visitedRealDirs, stats)
  }
}

function materializePackageLinkOrDir(sourceEntry, targetEntry, ownerRealPkgDir, visitedRealDirs, stats) {
  let linkStat
  try {
    linkStat = fs.lstatSync(sourceEntry)
  } catch {
    return
  }

  let realTarget
  try {
    realTarget = fs.realpathSync(sourceEntry)
  } catch {
    return
  }

  if (realTarget === ownerRealPkgDir) {
    return
  }

  if (fs.existsSync(targetEntry)) {
    return
  }

  const targetStat = fs.statSync(realTarget)
  if (!targetStat.isDirectory()) {
    return
  }

  if (visitedRealDirs.has(realTarget)) {
    stats.skippedCycles += 1
    return
  }

  if (linkStat.isSymbolicLink()) {
    stats.symlinksDereferenced += 1
  }

  copyDereferenced(realTarget, targetEntry, visitedRealDirs, stats, { materializeSiblings: true })
}

/**
 * Recursively copies srcDir into destDir while materializing every symlink or
 * Windows Junction as a real file/directory. When a symlink points into a pnpm
 * store package, its sibling dependencies are materialized under
 * `<dest>/node_modules` and raw `.pnpm` store directories are omitted so the
 * packaged app is 100% self-contained with zero symlinks.
 */
function copyDereferenced(srcDir, destDir, visitedRealDirs, stats, options = {}) {
  const realSourceDir = fs.realpathSync(srcDir)

  if (visitedRealDirs.has(realSourceDir)) {
    stats.skippedCycles += 1
    log(`Skipping cyclic directory reference: ${srcDir} -> ${realSourceDir}`)
    return
  }

  visitedRealDirs.add(realSourceDir)
  fs.mkdirSync(destDir, { recursive: true })
  stats.directories += 1

  try {
    const entries = fs.readdirSync(realSourceDir, { withFileTypes: true })

    for (const entry of entries) {
      // Omit raw .pnpm store directories; every referenced package and its
      // transitive sibling deps are materialized into standard nested node_modules.
      if (entry.name === '.pnpm' && path.basename(realSourceDir) === 'node_modules') {
        continue
      }

      const sourceEntry = path.join(realSourceDir, entry.name)
      const targetEntry = path.join(destDir, entry.name)
      let linkStat

      try {
        linkStat = fs.lstatSync(sourceEntry)
      } catch (error) {
        throw new Error(
          `Unable to inspect standalone entry ${sourceEntry}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }

      if (linkStat.isSymbolicLink()) {
        stats.symlinksDereferenced += 1
        let realTarget
        try {
          realTarget = fs.realpathSync(sourceEntry)
        } catch (error) {
          throw new Error(
            `Unable to resolve symbolic link ${sourceEntry}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }

        const targetStat = fs.statSync(realTarget)
        if (targetStat.isDirectory()) {
          if (visitedRealDirs.has(realTarget)) {
            stats.skippedCycles += 1
            log(`Skipping cyclic symbolic link: ${sourceEntry} -> ${realTarget}`)
            continue
          }
          copyDereferenced(realTarget, targetEntry, visitedRealDirs, stats, {
            materializeSiblings: true,
          })
          continue
        }

        if (targetStat.isFile()) {
          fs.mkdirSync(path.dirname(targetEntry), { recursive: true })
          fs.copyFileSync(realTarget, targetEntry)
          stats.files += 1
          stats.bytes += targetStat.size
          continue
        }

        throw new Error(`Unsupported symbolic link target type: ${sourceEntry} -> ${realTarget}`)
      }

      if (linkStat.isDirectory()) {
        copyDereferenced(sourceEntry, targetEntry, visitedRealDirs, stats)
        continue
      }

      if (linkStat.isFile()) {
        fs.mkdirSync(path.dirname(targetEntry), { recursive: true })
        fs.copyFileSync(sourceEntry, targetEntry)
        stats.files += 1
        stats.bytes += linkStat.size
        continue
      }

      throw new Error(`Unsupported standalone entry type: ${sourceEntry}`)
    }

    if (options.materializeSiblings) {
      materializePnpmSiblings(realSourceDir, destDir, visitedRealDirs, stats)
    }
  } finally {
    visitedRealDirs.delete(realSourceDir)
  }
}

function listSymbolicLinks(rootDir) {
  const found = []
  const pending = [rootDir]

  while (pending.length > 0) {
    const current = pending.pop()
    const stat = fs.lstatSync(current)

    if (stat.isSymbolicLink()) {
      found.push(current)
      continue
    }

    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) {
        pending.push(path.join(current, entry))
      }
    }
  }

  return found
}

function verifyStandalone(destDir) {
  for (const relativePath of REQUIRED_FILES) {
    const target = path.join(destDir, relativePath)
    if (!fs.existsSync(target)) {
      throw new Error(`Packaged standalone is missing required file: ${target}`)
    }
  }

  for (const relativePath of REQUIRED_DIRECTORIES) {
    const target = path.join(destDir, relativePath)
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new Error(`Packaged standalone is missing required directory: ${target}`)
    }
  }

  const hasServerJs =
    fs.existsSync(path.join(destDir, 'server.js')) ||
    fs.existsSync(path.join(destDir, 'apps', 'desktop', 'server.js'))
  if (!hasServerJs) {
    throw new Error(`Packaged standalone is missing required Next.js server.js in ${destDir}`)
  }

  const hasNextPkg =
    fs.existsSync(path.join(destDir, 'node_modules', 'next', 'package.json')) ||
    fs.existsSync(path.join(destDir, 'apps', 'desktop', 'node_modules', 'next', 'package.json'))
  if (!hasNextPkg) {
    throw new Error(`Packaged standalone is missing required next/package.json in ${destDir}`)
  }

  const hasStaticDir =
    fs.existsSync(path.join(destDir, '.next', 'static')) ||
    fs.existsSync(path.join(destDir, 'apps', 'desktop', '.next', 'static'))
  if (!hasStaticDir) {
    throw new Error(`Packaged standalone is missing required .next/static directory in ${destDir}`)
  }

  const symbolicLinks = listSymbolicLinks(destDir)
  if (symbolicLinks.length > 0) {
    const preview = symbolicLinks.slice(0, 8).join('\n  ')
    throw new Error(
      `Packaged standalone still contains ${symbolicLinks.length} symbolic link(s)/Junction(s); ` +
        `the app would be brittle on Windows:\n  ${preview}`,
    )
  }
}

module.exports = async function afterPack(context) {
  const projectDir = context.packager.projectDir
  const sourceDir = path.join(projectDir, '.next', 'standalone')

  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error(
      `Standalone directory does not exist: ${sourceDir}. Run "pnpm desktop:prepare" before packaging.`,
    )
  }

  const platform = context.electronPlatformName || process.platform
  const destDir =
    platform === 'darwin'
      ? path.join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
          'standalone',
        )
      : path.join(context.appOutDir, 'resources', 'standalone')

  log(`Copying dereferenced standalone runtime`)
  log(`  from: ${sourceDir}`)
  log(`  to:   ${destDir}`)

  removeExisting(destDir)

  const stats = {
    files: 0,
    directories: 0,
    symlinksDereferenced: 0,
    skippedCycles: 0,
    bytes: 0,
  }

  const startedAt = Date.now()
  copyDereferenced(sourceDir, destDir, new Set(), stats)

  log(
    `Copied ${stats.files} files, ${stats.directories} directories, ` +
      `${(stats.bytes / (1024 * 1024)).toFixed(1)} MiB in ${Date.now() - startedAt}ms`,
  )
  log(
    `Materialized ${stats.symlinksDereferenced} symbolic link(s)/Junction(s); ` +
      `skipped ${stats.skippedCycles} cyclic reference(s)`,
  )

  verifyStandalone(destDir)

  const unchecked = ['server.js', 'standalone-entry.cjs', 'mcp-stdio.cjs']
  log(`Verified ${unchecked.join(', ')}, drizzle/, .next/static/ and the PGlite runtime assets`)
  log('Verified zero symbolic links/Junctions in the packaged standalone runtime')
}
