import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export function sha256Hex(input: string | Buffer | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function safeEqualStrings(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8')
  const rightBuf = Buffer.from(right, 'utf8')
  if (leftBuf.byteLength !== rightBuf.byteLength) {
    return false
  }
  return timingSafeEqual(leftBuf, rightBuf)
}

export function generateRandomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url')
}

export function signHmacSha256(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('base64url')
}

export function verifyHmacSha256(secret: string, payload: string, signature: string): boolean {
  const expected = signHmacSha256(secret, payload)
  return safeEqualStrings(expected, signature)
}
