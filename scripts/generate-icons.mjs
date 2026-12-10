#!/usr/bin/env node
// Generates DayDock's app icons without native image libraries. The raster
// painter mirrors electron/assets/icon.svg and emits a 512px PNG plus a
// multi-size, PNG-compressed Windows ICO using only Node's built-in modules.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = join(SCRIPT_DIR, '..')
const ASSETS_DIR = join(PROJECT_ROOT, 'electron', 'assets')
const SVG_PATH = join(ASSETS_DIR, 'icon.svg')
const PNG_PATH = join(ASSETS_DIR, 'icon.png')
const ICO_PATH = join(ASSETS_DIR, 'icon.ico')

const DESIGN_SIZE = 256
const PNG_SIZE = 512
const SUPERSAMPLE = 4
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

const CRC_TABLE = new Uint32Array(256)
for (let index = 0; index < 256; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  CRC_TABLE[index] = value >>> 0
}

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)

  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)

  return Buffer.concat([length, typeBuffer, data, checksum])
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  header[10] = 0
  header[11] = 0
  header[12] = 0

  const stride = size * 4
  const scanlines = Buffer.alloc((stride + 1) * size)
  for (let row = 0; row < size; row += 1) {
    const targetOffset = row * (stride + 1)
    scanlines[targetOffset] = 0
    rgba.copy(scanlines, targetOffset + 1, row * stride, (row + 1) * stride)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function mixColor(from, to, amount) {
  return [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
  ]
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false

  const nearestX = clamp(x, left + radius, right - radius)
  const nearestY = clamp(y, top + radius, bottom - radius)
  const deltaX = x - nearestX
  const deltaY = y - nearestY
  return deltaX * deltaX + deltaY * deltaY <= radius * radius
}

function insideDOuter(x, y) {
  if (x >= 68 && x <= 120 && y >= 58 && y <= 198) {
    if (x < 88 && y < 78) {
      return (x - 88) ** 2 + (y - 78) ** 2 <= 20 ** 2
    }
    if (x < 88 && y > 178) {
      return (x - 88) ** 2 + (y - 178) ** 2 <= 20 ** 2
    }
    return true
  }

  if (x < 120) return false
  return ((x - 120) / 68) ** 2 + ((y - 128) / 70) ** 2 <= 1
}

function insideDCounter(x, y) {
  if (x >= 114 && x <= 122 && y >= 86 && y <= 170) {
    return true
  }

  if (x < 122) return false
  return ((x - 122) / 45) ** 2 + ((y - 128) / 42) ** 2 <= 1
}

function backgroundAt(x, y) {
  const gradientX = 232 - 24
  const gradientY = 240 - 16
  const projection = clamp(
    ((x - 24) * gradientX + (y - 16) * gradientY) /
      (gradientX * gradientX + gradientY * gradientY),
    0,
    1,
  )

  if (projection < 0.56) {
    return mixColor([30, 41, 59], [29, 78, 216], projection / 0.56)
  }

  return mixColor([29, 78, 216], [37, 99, 235], (projection - 0.56) / 0.44)
}

function sampleDesign(x, y) {
  if (!insideRoundedRect(x, y, 8, 8, 248, 248, 56)) {
    return [0, 0, 0, 0]
  }

  let [red, green, blue] = backgroundAt(x, y)

  const glowDistance = Math.hypot(x - 188, y - 56)
  const glowAmount = Math.max(0, 1 - glowDistance / 116) * 0.34
  red = red * (1 - glowAmount) + 147 * glowAmount
  green = green * (1 - glowAmount) + 197 * glowAmount
  blue = blue * (1 - glowAmount) + 253 * glowAmount

  if (!insideRoundedRect(x, y, 10.5, 10.5, 245.5, 245.5, 54.5)) {
    red = red * 0.9 + 255 * 0.1
    green = green * 0.9 + 255 * 0.1
    blue = blue * 0.9 + 255 * 0.1
  }

  if (insideDOuter(x, y) && !insideDCounter(x, y)) {
    const glyphX = 176 - 96
    const glyphY = 198 - 58
    const glyphProjection = clamp(
      ((x - 96) * glyphX + (y - 58) * glyphY) /
        (glyphX * glyphX + glyphY * glyphY),
      0,
      1,
    )
    const glyphColor = mixColor([255, 255, 255], [224, 242, 254], glyphProjection)
    red = glyphColor[0]
    green = glyphColor[1]
    blue = glyphColor[2]
  }

  return [red, green, blue, 1]
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4)
  const scale = DESIGN_SIZE / size
  const samplesPerPixel = SUPERSAMPLE * SUPERSAMPLE

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0

      for (let sampleY = 0; sampleY < SUPERSAMPLE; sampleY += 1) {
        for (let sampleX = 0; sampleX < SUPERSAMPLE; sampleX += 1) {
          const designX = (x + (sampleX + 0.5) / SUPERSAMPLE) * scale
          const designY = (y + (sampleY + 0.5) / SUPERSAMPLE) * scale
          const [sampleRed, sampleGreen, sampleBlue, sampleAlpha] = sampleDesign(
            designX,
            designY,
          )

          red += sampleRed * sampleAlpha
          green += sampleGreen * sampleAlpha
          blue += sampleBlue * sampleAlpha
          alpha += sampleAlpha
        }
      }

      const offset = (y * size + x) * 4
      if (alpha > 0) {
        rgba[offset] = Math.round(red / alpha)
        rgba[offset + 1] = Math.round(green / alpha)
        rgba[offset + 2] = Math.round(blue / alpha)
      }
      rgba[offset + 3] = Math.round((alpha / samplesPerPixel) * 255)
    }
  }

  return rgba
}

function encodeIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)

  const directory = Buffer.alloc(entries.length * 16)
  let imageOffset = header.length + directory.length

  entries.forEach((entry, index) => {
    const offset = index * 16
    directory[offset] = entry.size >= 256 ? 0 : entry.size
    directory[offset + 1] = entry.size >= 256 ? 0 : entry.size
    directory[offset + 2] = 0
    directory[offset + 3] = 0
    directory.writeUInt16LE(1, offset + 4)
    directory.writeUInt16LE(32, offset + 6)
    directory.writeUInt32LE(entry.png.length, offset + 8)
    directory.writeUInt32LE(imageOffset, offset + 12)
    imageOffset += entry.png.length
  })

  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)])
}

if (!existsSync(SVG_PATH)) {
  throw new Error(`Missing icon source: ${SVG_PATH}`)
}

mkdirSync(ASSETS_DIR, { recursive: true })

const iconPng = encodePng(PNG_SIZE, renderIcon(PNG_SIZE))
const icoEntries = ICO_SIZES.map((size) => ({
  size,
  png: encodePng(size, renderIcon(size)),
}))
const iconIco = encodeIco(icoEntries)

writeFileSync(PNG_PATH, iconPng)
writeFileSync(ICO_PATH, iconIco)

console.log(`[DayDock] Generated ${PNG_PATH} (${PNG_SIZE}x${PNG_SIZE} RGBA, ${iconPng.length} bytes)`)
console.log(
  `[DayDock] Generated ${ICO_PATH} (${ICO_SIZES.join(', ')} px PNG entries, ${iconIco.length} bytes)`,
)
