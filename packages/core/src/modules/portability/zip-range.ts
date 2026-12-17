import { createInflateRaw, crc32 as zlibCrc32 } from 'node:zlib'
import { AppError } from '../../lib/errors'
import type { StorageAdapter } from '../storage/types'

export const MAX_ZIP_ENTRIES = 10_000
export const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024 // 16 MB
export const MAX_DATA_JSON_BYTES = 50 * 1024 * 1024 // 50 MB
export const MAX_MANIFEST_JSON_BYTES = 10 * 1024 * 1024 // 10 MB
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024 // 2 GB
export const MAX_SINGLE_BLOB_BYTES = 512 * 1024 * 1024 // 512 MB
export const MAX_COMPRESSION_RATIO = 100

const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_CENTRAL_DIR = 0x02014b50
const SIG_LOCAL_HEADER = 0x04034b50

const WINDOWS_RESERVED_SEGMENTS = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CONIN$',
  'CONOUT$',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

export interface ZipCentralDirEntry {
  name: string
  compressionMethod: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  generalPurposeBitFlag: number
}

export interface ZipDirectoryIndex {
  totalArchiveBytes: number
  entryCount: number
  totalDeclaredUncompressedBytes: number
  isZip64: boolean
  entries: Map<string, ZipCentralDirEntry>
}

export function assertSafeZipEntryPath(entryPath: string): void {
  if (
    !entryPath ||
    entryPath.length > 320 ||
    entryPath.startsWith('/') ||
    entryPath.startsWith('\\') ||
    entryPath.includes('..') ||
    entryPath.includes('\\') ||
    entryPath.includes(':') ||
    /[\u0000-\u001f\u007f]/.test(entryPath)
  ) {
    throw new AppError(400, 'UNSAFE_ARCHIVE_PATH', `Rejected unsafe archive path: ${entryPath}`)
  }
  const segments = entryPath.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new AppError(400, 'UNSAFE_ARCHIVE_PATH', `Rejected unsafe archive path: ${entryPath}`)
    }
    const baseName = (seg.split('.')[0] ?? '').trim().toUpperCase()
    if (
      WINDOWS_RESERVED_SEGMENTS.has(seg.trim().toUpperCase()) ||
      WINDOWS_RESERVED_SEGMENTS.has(baseName)
    ) {
      throw new AppError(400, 'UNSAFE_ARCHIVE_PATH', `Rejected reserved archive path: ${entryPath}`)
    }
  }
}

function readUInt64LEAsSafeNumber(buf: Buffer, offset: number, label: string): number {
  const val = buf.readBigUInt64LE(offset)
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AppError(400, 'ARCHIVE_TOO_LARGE', `ZIP64 ${label} exceeds safe integer range`)
  }
  return Number(val)
}

function findEocdOffset(tailBuf: Buffer): number {
  // Minimum EOCD size is 22 bytes; comment length at offset +20 must match remaining bytes
  for (let i = tailBuf.byteLength - 22; i >= 0; i -= 1) {
    if (tailBuf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = tailBuf.readUInt16LE(i + 20)
      if (i + 22 + commentLen === tailBuf.byteLength) {
        return i
      }
    }
  }
  return -1
}

function parseZip64ExtraField(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean,
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } {
  let cursor = 0
  while (cursor + 4 <= extra.byteLength) {
    const headerId = extra.readUInt16LE(cursor)
    const dataSize = extra.readUInt16LE(cursor + 2)
    const dataStart = cursor + 4
    const dataEnd = dataStart + dataSize
    if (dataEnd > extra.byteLength) {
      break
    }
    if (headerId === 0x0001) {
      let fieldCursor = dataStart
      const result: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {}
      if (needUncompressed) {
        if (fieldCursor + 8 > dataEnd) {
          throw new AppError(400, 'INVALID_ARCHIVE', 'Truncated ZIP64 extra field (uncompressedSize)')
        }
        result.uncompressedSize = readUInt64LEAsSafeNumber(extra, fieldCursor, 'uncompressedSize')
        fieldCursor += 8
      }
      if (needCompressed) {
        if (fieldCursor + 8 > dataEnd) {
          throw new AppError(400, 'INVALID_ARCHIVE', 'Truncated ZIP64 extra field (compressedSize)')
        }
        result.compressedSize = readUInt64LEAsSafeNumber(extra, fieldCursor, 'compressedSize')
        fieldCursor += 8
      }
      if (needOffset) {
        if (fieldCursor + 8 > dataEnd) {
          throw new AppError(400, 'INVALID_ARCHIVE', 'Truncated ZIP64 extra field (localHeaderOffset)')
        }
        result.localHeaderOffset = readUInt64LEAsSafeNumber(extra, fieldCursor, 'localHeaderOffset')
      }
      return result
    }
    cursor = dataEnd
  }
  throw new AppError(400, 'INVALID_ARCHIVE', 'Missing required ZIP64 extra field in Central Directory')
}

export async function inspectZipViaRange(
  storage: StorageAdapter,
  storageKey: string,
): Promise<ZipDirectoryIndex> {
  const head = await storage.headObject(storageKey)
  if (!head.exists || typeof head.size !== 'number') {
    throw new AppError(404, 'IMPORT_ARCHIVE_MISSING', 'Staged .daydock.zip archive was not found in storage')
  }
  const totalSize = head.size
  if (totalSize < 22) {
    throw new AppError(400, 'INVALID_ARCHIVE', 'Archive is too small to be a valid ZIP file')
  }
  if (totalSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new AppError(400, 'ARCHIVE_TOO_LARGE', 'Archive exceeds maximum 2 GB safety limit')
  }

  // Read trailing EOCD window (max 65,535 comment + 22 EOCD + 20 ZIP64 locator = 65,577 bytes)
  const tailLen = Math.min(totalSize, 65_577)
  const tailStart = totalSize - tailLen
  const tailRange = await storage.getRange(storageKey, tailStart, totalSize - 1)
  const tailBuf = Buffer.from(tailRange.body)

  const eocdRelOffset = findEocdOffset(tailBuf)
  if (eocdRelOffset < 0) {
    throw new AppError(400, 'INVALID_ARCHIVE', 'ZIP End of Central Directory signature not found')
  }

  let entryCount = tailBuf.readUInt16LE(eocdRelOffset + 10)
  let cdSize = tailBuf.readUInt32LE(eocdRelOffset + 12)
  let cdOffset = tailBuf.readUInt32LE(eocdRelOffset + 16)
  let isZip64 = false

  // Check for ZIP64 EOCD Locator immediately preceding EOCD
  const needsZip64 =
    entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff
  if (eocdRelOffset >= 20 && tailBuf.readUInt32LE(eocdRelOffset - 20) === SIG_ZIP64_EOCD_LOCATOR) {
    isZip64 = true
    const zip64EocdOffset = readUInt64LEAsSafeNumber(tailBuf, eocdRelOffset - 12, 'zip64EocdOffset')
    if (zip64EocdOffset + 56 > totalSize) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'ZIP64 EOCD offset is outside archive bounds')
    }
    const z64Range = await storage.getRange(storageKey, zip64EocdOffset, zip64EocdOffset + 55)
    const z64Buf = Buffer.from(z64Range.body)
    if (z64Buf.byteLength < 56 || z64Buf.readUInt32LE(0) !== SIG_ZIP64_EOCD) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Invalid ZIP64 EOCD record signature')
    }
    entryCount = readUInt64LEAsSafeNumber(z64Buf, 32, 'zip64EntryCount')
    cdSize = readUInt64LEAsSafeNumber(z64Buf, 40, 'zip64CdSize')
    cdOffset = readUInt64LEAsSafeNumber(z64Buf, 48, 'zip64CdOffset')
  } else if (needsZip64) {
    throw new AppError(400, 'INVALID_ARCHIVE', 'ZIP64 sentinel values set without ZIP64 EOCD locator')
  }

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new AppError(400, 'ARCHIVE_TOO_MANY_ENTRIES', 'Archive exceeds maximum entry count')
  }
  if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) {
    throw new AppError(400, 'ARCHIVE_TOO_LARGE', 'Archive Central Directory exceeds 16 MB safety limit')
  }
  if (cdSize === 0 || cdOffset + cdSize > totalSize) {
    throw new AppError(400, 'INVALID_ARCHIVE', 'Central Directory bounds exceed archive size')
  }

  const cdRange = await storage.getRange(storageKey, cdOffset, cdOffset + cdSize - 1)
  const cdBuf = Buffer.from(cdRange.body)
  if (cdBuf.byteLength !== cdSize) {
    throw new AppError(400, 'INVALID_ARCHIVE', 'Truncated Central Directory read')
  }

  const entries = new Map<string, ZipCentralDirEntry>()
  let cursor = 0
  let totalDeclaredUncompressedBytes = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdBuf.byteLength) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Truncated Central Directory entry header')
    }
    if (cdBuf.readUInt32LE(cursor) !== SIG_CENTRAL_DIR) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Invalid Central Directory entry signature')
    }

    const generalPurposeBitFlag = cdBuf.readUInt16LE(cursor + 8)
    const compressionMethod = cdBuf.readUInt16LE(cursor + 10)
    const crc32 = cdBuf.readUInt32LE(cursor + 16)
    let compressedSize = cdBuf.readUInt32LE(cursor + 20)
    let uncompressedSize = cdBuf.readUInt32LE(cursor + 24)
    const nameLen = cdBuf.readUInt16LE(cursor + 28)
    const extraLen = cdBuf.readUInt16LE(cursor + 30)
    const commentLen = cdBuf.readUInt16LE(cursor + 32)
    let localHeaderOffset = cdBuf.readUInt32LE(cursor + 42)

    const nameStart = cursor + 46
    const extraStart = nameStart + nameLen
    const commentStart = extraStart + extraLen
    const nextCursor = commentStart + commentLen
    if (nextCursor > cdBuf.byteLength) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Central Directory entry extends beyond directory bounds')
    }

    // Encrypted ZIP entries are never produced by DayDock and are rejected
    if ((generalPurposeBitFlag & 0x01) !== 0) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Encrypted ZIP entries are not supported')
    }

    const fileName = cdBuf.subarray(nameStart, extraStart).toString('utf8')

    // Reject directory-only entries or unsafe paths
    if (fileName.endsWith('/')) {
      cursor = nextCursor
      continue
    }
    assertSafeZipEntryPath(fileName)

    if (entries.has(fileName)) {
      throw new AppError(400, 'DUPLICATE_ARCHIVE_ENTRY', `Duplicate archive entry rejected: ${fileName}`)
    }

    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new AppError(
        400,
        'UNSUPPORTED_COMPRESSION',
        `Unsupported ZIP compression method (${compressionMethod}) for ${fileName}`,
      )
    }

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      isZip64 = true
      const extraBuf = cdBuf.subarray(extraStart, commentStart)
      const z64 = parseZip64ExtraField(
        extraBuf,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      )
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset
    }

    if (compressionMethod === 0 && compressedSize !== uncompressedSize) {
      throw new AppError(
        400,
        'INVALID_ARCHIVE',
        `STORE entry ${fileName} has mismatched compressed/uncompressed sizes`,
      )
    }

    if (localHeaderOffset >= totalSize || localHeaderOffset + 30 + compressedSize > totalSize) {
      throw new AppError(400, 'INVALID_ARCHIVE', `Entry ${fileName} points outside archive bounds`)
    }

    totalDeclaredUncompressedBytes += uncompressedSize
    if (totalDeclaredUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new AppError(400, 'ARCHIVE_TOO_LARGE', 'Archive exceeds maximum 2 GB uncompressed size')
    }

    if (fileName === 'manifest.json' && uncompressedSize > MAX_MANIFEST_JSON_BYTES) {
      throw new AppError(400, 'MANIFEST_TOO_LARGE', 'manifest.json exceeds 10 MB safety limit')
    }
    if (fileName === 'data.json' && uncompressedSize > MAX_DATA_JSON_BYTES) {
      throw new AppError(400, 'DATA_JSON_TOO_LARGE', 'data.json exceeds 50 MB safety limit')
    }
    if (uncompressedSize > MAX_SINGLE_BLOB_BYTES) {
      throw new AppError(400, 'ARCHIVE_ENTRY_TOO_LARGE', `Archive entry exceeds 512 MB limit: ${fileName}`)
    }

    // Cap compressedSize against declared uncompressedSize + DEFLATE framing overhead
    // so a crafted header (e.g. uncompressedSize=100, compressedSize=900MB) cannot OOM before inflation.
    const maxAllowedCompressed = Math.ceil(uncompressedSize * 1.01) + 4096
    if (compressedSize > maxAllowedCompressed) {
      throw new AppError(
        400,
        'INVALID_ARCHIVE',
        `Compressed size for ${fileName} exceeds safe bound for its declared uncompressed size`,
      )
    }
    if (fileName === 'manifest.json' && compressedSize > MAX_MANIFEST_JSON_BYTES + 4096) {
      throw new AppError(400, 'MANIFEST_TOO_LARGE', 'manifest.json compressed payload exceeds limit')
    }
    if (fileName === 'data.json' && compressedSize > MAX_DATA_JSON_BYTES + 4096) {
      throw new AppError(400, 'DATA_JSON_TOO_LARGE', 'data.json compressed payload exceeds limit')
    }

    const safeCompressed = Math.max(compressedSize, 1)
    if (uncompressedSize > 1_048_576 && uncompressedSize / safeCompressed > MAX_COMPRESSION_RATIO) {
      throw new AppError(
        400,
        'ARCHIVE_SUSPICIOUS_RATIO',
        `Rejected archive entry with excessive compression ratio: ${fileName}`,
      )
    }

    entries.set(fileName, {
      name: fileName,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      generalPurposeBitFlag,
    })

    cursor = nextCursor
  }

  return {
    totalArchiveBytes: totalSize,
    entryCount: entries.size,
    totalDeclaredUncompressedBytes,
    isZip64,
    entries,
  }
}

async function boundedInflateRaw(
  compressed: Uint8Array,
  maxOutputBytes: number,
  entryName: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const inflater = createInflateRaw()
    const chunks: Buffer[] = []
    let total = 0
    let settled = false

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      inflater.destroy()
      reject(err)
    }

    inflater.on('data', (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxOutputBytes) {
        fail(
          new AppError(
            400,
            'ARCHIVE_TOO_LARGE',
            `Decompressed size for ${entryName} exceeded safety limit (${maxOutputBytes} bytes)`,
          ),
        )
        return
      }
      chunks.push(chunk)
    })

    inflater.on('error', () => {
      fail(new AppError(400, 'INVALID_ARCHIVE', `Failed to decompress entry: ${entryName}`))
    })

    inflater.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, total))
    })

    inflater.end(compressed)
  })
}

export async function readZipEntryViaRange(
  storage: StorageAdapter,
  storageKey: string,
  entry: ZipCentralDirEntry,
  maxOutputBytes: number,
): Promise<Buffer> {
  const effectiveLimit = Math.min(maxOutputBytes, entry.uncompressedSize)
  if (entry.uncompressedSize > maxOutputBytes) {
    throw new AppError(
      400,
      'ARCHIVE_ENTRY_TOO_LARGE',
      `Entry ${entry.name} (${entry.uncompressedSize} bytes) exceeds limit (${maxOutputBytes} bytes)`,
    )
  }

  const maxAllowedCompressed = Math.ceil(effectiveLimit * 1.01) + 4096
  if (entry.compressedSize > maxAllowedCompressed) {
    throw new AppError(
      400,
      'INVALID_ARCHIVE',
      `Entry ${entry.name} compressed payload (${entry.compressedSize} bytes) exceeds safety bound`,
    )
  }
  if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
    throw new AppError(
      400,
      'INVALID_ARCHIVE',
      `STORE entry ${entry.name} has mismatched compressed/uncompressed sizes`,
    )
  }

  // Read 30-byte Local File Header to locate exact payload start
  const lfhRange = await storage.getRange(
    storageKey,
    entry.localHeaderOffset,
    entry.localHeaderOffset + 29,
  )
  const lfh = Buffer.from(lfhRange.body)
  if (lfh.byteLength < 30 || lfh.readUInt32LE(0) !== SIG_LOCAL_HEADER) {
    throw new AppError(400, 'INVALID_ARCHIVE', `Invalid Local File Header for ${entry.name}`)
  }

  const lfhNameLen = lfh.readUInt16LE(26)
  const lfhExtraLen = lfh.readUInt16LE(28)
  const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen

  if (dataStart > lfhRange.totalSize || dataStart + entry.compressedSize > lfhRange.totalSize) {
    throw new AppError(
      400,
      'INVALID_ARCHIVE',
      `Local File Header payload for ${entry.name} extends beyond archive size`,
    )
  }

  let rawData: Uint8Array
  if (entry.compressedSize === 0) {
    rawData = new Uint8Array(0)
  } else {
    const dataRange = await storage.getRange(
      storageKey,
      dataStart,
      dataStart + entry.compressedSize - 1,
    )
    if (dataRange.body.byteLength !== entry.compressedSize) {
      throw new AppError(400, 'INVALID_ARCHIVE', `Truncated data payload for ${entry.name}`)
    }
    rawData = dataRange.body
  }

  let output: Buffer
  if (entry.compressionMethod === 0) {
    if (rawData.byteLength !== entry.uncompressedSize) {
      throw new AppError(400, 'INVALID_ARCHIVE', `STORE size mismatch for ${entry.name}`)
    }
    output = Buffer.from(rawData)
  } else if (entry.compressionMethod === 8) {
    output = await boundedInflateRaw(rawData, effectiveLimit, entry.name)
    if (output.byteLength !== entry.uncompressedSize) {
      throw new AppError(
        400,
        'INVALID_ARCHIVE',
        `Decompressed byte count mismatch for ${entry.name}`,
      )
    }
  } else {
    throw new AppError(400, 'UNSUPPORTED_COMPRESSION', `Unsupported compression for ${entry.name}`)
  }

  const computedCrc = zlibCrc32(output) >>> 0
  if (computedCrc !== (entry.crc32 >>> 0)) {
    throw new AppError(400, 'ARCHIVE_CRC_MISMATCH', `CRC-32 verification failed for ${entry.name}`)
  }

  return output
}
