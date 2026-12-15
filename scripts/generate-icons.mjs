#!/usr/bin/env node
// Verifies DayDock's pre-exported brand icon assets (sourced from Daybreaker Icon Studio).
// Keeping icon.svg, icon.png (512x512), and multi-size icon.ico in electron/assets/
// avoids overwriting curated vector/raster brand artwork with a procedural fallback.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = join(SCRIPT_DIR, '..')
const ASSETS_DIR = join(PROJECT_ROOT, 'electron', 'assets')

const REQUIRED_ASSETS = [
  { file: 'icon.svg', minBytes: 256, check: (buf) => buf.toString('utf8').includes('<svg') },
  {
    file: 'icon.png',
    minBytes: 1024,
    check: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47,
  },
  {
    file: 'icon.ico',
    minBytes: 1024,
    check: (buf) =>
      buf.length >= 6 &&
      buf.readUInt16LE(0) === 0 &&
      buf.readUInt16LE(2) === 1 &&
      buf.readUInt16LE(4) >= 4,
  },
]

for (const asset of REQUIRED_ASSETS) {
  const fullPath = join(ASSETS_DIR, asset.file)
  if (!existsSync(fullPath)) {
    throw new Error(`Missing required icon asset: ${fullPath}`)
  }
  const size = statSync(fullPath).size
  if (size < asset.minBytes) {
    throw new Error(`Icon asset ${asset.file} is unexpectedly small (${size} bytes)`)
  }
  const buf = readFileSync(fullPath)
  if (!asset.check(buf)) {
    throw new Error(`Icon asset ${asset.file} failed format validation`)
  }
  console.log(`[DayDock] Verified ${fullPath} (${size} bytes)`)
}
