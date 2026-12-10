import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_LEN = 64
const HEX_SALT_RE = /^[0-9a-f]{32,64}$/i
const HEX_HASH_RE = /^[0-9a-f]{128}$/i

function scryptDerive(
  password: string,
  salt: string,
  keyLen: number,
  options: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLen, options, (err, derivedKey) => {
      if (err) reject(err)
      else resolve(derivedKey)
    })
  })
}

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

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex')
  const derived = await scryptDerive(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false
  }
  const nVal = Number(parts[1])
  const rVal = Number(parts[2])
  const pVal = Number(parts[3])
  const salt = parts[4]
  const expectedHex = parts[5]

  if (
    !Number.isInteger(nVal) ||
    nVal < 1024 ||
    nVal > 65_536 ||
    (nVal & (nVal - 1)) !== 0 ||
    !Number.isInteger(rVal) ||
    rVal < 1 ||
    rVal > 16 ||
    !Number.isInteger(pVal) ||
    pVal < 1 ||
    pVal > 4 ||
    !salt ||
    !HEX_SALT_RE.test(salt) ||
    !expectedHex ||
    !HEX_HASH_RE.test(expectedHex)
  ) {
    return false
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex')
  if (expectedBuf.byteLength !== SCRYPT_KEY_LEN) {
    return false
  }

  const derived = await scryptDerive(password, salt, SCRYPT_KEY_LEN, {
    N: nVal,
    r: rVal,
    p: pVal,
  })
  if (derived.byteLength !== expectedBuf.byteLength) {
    return false
  }
  return timingSafeEqual(derived, expectedBuf)
}
