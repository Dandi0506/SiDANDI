/**
 * Pure RFC 6238 TOTP, Base32, role policy defaults, and device-label helpers
 * extracted from `preview-server.mjs` (Gate AUD-5A modularization).
 */
import crypto from 'node:crypto'

export const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const DEFAULT_ROLE_POLICIES = {
  dev: { role: 'dev', totpPolicy: 'new_device', trustDays: 30 },
  admin: { role: 'admin', totpPolicy: 'new_device', trustDays: 30 },
  user: { role: 'user', totpPolicy: 'off', trustDays: 30 },
}

export function base32Encode(buffer) {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const bytes = []
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx === -1) continue
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20))
}

export function generateTotpCodeForCounter(secretBase32, counter) {
  const key = base32Decode(secretBase32)
  const msg = Buffer.alloc(8)
  const hi = Math.floor(counter / 0x100000000)
  const lo = counter >>> 0
  msg.writeUInt32BE(hi, 0)
  msg.writeUInt32BE(lo, 4)
  const hmac = crypto.createHmac('sha1', key).update(msg).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  return String(binCode % 1_000_000).padStart(6, '0')
}

export function matchTotpCodeStep(secretBase32, inputCode, windowSteps = 1, nowMs = Date.now()) {
  const cleanCode = String(inputCode || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(cleanCode) || !secretBase32) return null
  const step = Math.floor(nowMs / 30000)
  const inputBuf = Buffer.from(cleanCode)
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = Buffer.from(generateTotpCodeForCounter(secretBase32, step + delta))
    if (crypto.timingSafeEqual(inputBuf, expected)) return step + delta
  }
  return null
}

export function verifyTotpCode(secretBase32, inputCode, windowSteps = 1) {
  return matchTotpCodeStep(secretBase32, inputCode, windowSteps) !== null
}

export function buildOtpAuthUri(username, secret) {
  const label = encodeURIComponent(`SiDANDI:${username}`)
  return `otpauth://totp/${label}?secret=${secret}&issuer=SiDANDI&algorithm=SHA1&digits=6&period=30`
}

export function parseDeviceLabel(req) {
  const ua = String(req.headers['user-agent'] || '')
  const os = /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
      ? 'Android'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Perangkat'
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser'
  return `${browser} · ${os}`
}
