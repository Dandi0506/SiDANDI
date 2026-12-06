// Modul keamanan terpusat: enkripsi AES-256-GCM untuk totp_secret at-rest,
// serta guard otorisasi Multi-Tenant, JIT Elevation, KSO, dan validasi R2 key.
import crypto from 'node:crypto'

const ENC_PREFIX = 'enc:v1:'

function deriveAesKey(rawSecret) {
  const clean = String(rawSecret || '').trim()
  if (!clean) return null
  return crypto.createHash('sha256').update(clean, 'utf8').digest()
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX)
}

/**
 * Mengenkripsi rahasia (mis. totp_secret Base32) dengan AES-256-GCM bila key env tersedia.
 * Format: enc:v1:<ivHex(24)>:<authTagHex(32)>:<cipherHex>
 */
export function encryptSecretAtRest(plaintext, rawKey = process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY) {
  const plain = String(plaintext || '')
  if (!plain) return ''
  const key = deriveAesKey(rawKey)
  if (!key) return plain
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${ENC_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`
}

/**
 * Mendekripsi nilai enc:v1:... dengan autentikasi GCM.
 * Nilai plaintext lama (non-prefix) tetap didukung untuk kompatibilitas migrasi bertahap.
 * Mengembalikan null bila ciphertext rusak / dimodifikasi (tampered) atau key salah.
 */
export function decryptSecretAtRest(storedValue, rawKey = process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY) {
  const raw = String(storedValue || '')
  if (!raw) return null
  if (!raw.startsWith(ENC_PREFIX)) {
    return raw
  }
  const key = deriveAesKey(rawKey)
  if (!key) return null
  const parts = raw.slice(ENC_PREFIX.length).split(':')
  if (parts.length !== 3) return null
  try {
    const iv = Buffer.from(parts[0], 'hex')
    const authTag = Buffer.from(parts[1], 'hex')
    const ciphertext = Buffer.from(parts[2], 'hex')
    if (iv.length !== 12 || authTag.length !== 16) return null
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return decrypted.toString('utf8')
  } catch {
    return null
  }
}

/** Menghitung role efektif pada satu perusahaan dengan validasi masa berlaku JIT (elevatedUntil). */
export function computeEffectiveCompanyRole({ globalRole, baseRole, elevatedUntil, nowMs = Date.now() }) {
  const cleanGlobal = String(globalRole || 'user').toLowerCase()
  if (cleanGlobal === 'dev') {
    return { baseRole: 'dev', effectiveRole: 'dev', isElevated: false }
  }
  const cleanBase = ['dev', 'admin', 'user'].includes(String(baseRole || '').toLowerCase())
    ? String(baseRole).toLowerCase()
    : 'user'
  const untilMs = elevatedUntil ? new Date(elevatedUntil).getTime() : 0
  const isElevated = cleanBase === 'user' && Number.isFinite(untilMs) && untilMs > nowMs
  return {
    baseRole: cleanBase,
    effectiveRole: isElevated ? 'admin' : cleanBase,
    isElevated,
  }
}

/** Memilih perusahaan aktif secara aman dari daftar keanggotaan sah user (mencegah spoofing X-Company-Id). */
export function selectActiveCompanyMembership(memberships, requestedCompanyId) {
  const list = Array.isArray(memberships) ? memberships : []
  const reqId = String(requestedCompanyId || '').trim().toLowerCase()
  const matched = list.find((m) => String(m.companyId || '').toLowerCase() === reqId)
  return matched || list[0] || null
}

/** Guard isolasi multi-tenant untuk arsip dokumen (preview, download, request, edit, delete). */
export function canAccessArchiveDocument({ isAuthor, docCompanyId, accessibleCompanyIds }) {
  if (isAuthor) return true
  const cid = String(docCompanyId || 'nkp').trim().toLowerCase()
  if (cid === 'shared') return true
  const allowed = Array.isArray(accessibleCompanyIds)
    ? accessibleCompanyIds.map((x) => String(x || '').trim().toLowerCase())
    : []
  return allowed.includes(cid)
}

/** Guard isolasi multi-tenant untuk mutasi (PUT/DELETE) data proyek. */
export function canMutateCompanyProject({ globalRole, effectiveRole, projectCompanyId, activeCompanyId }) {
  if (String(globalRole || '').toLowerCase() === 'dev') return true
  if (!['dev', 'admin'].includes(String(effectiveRole || '').toLowerCase())) return false
  const projCo = String(projectCompanyId || 'shared').trim().toLowerCase()
  const activeCo = String(activeCompanyId || '').trim().toLowerCase()
  return projCo === 'shared' || projCo === activeCo
}

/** Guard isolasi multi-tenant untuk mutasi (PUT/DELETE) data pegawai / tenaga ahli. */
export function canMutateCompanyEmployee({ globalRole, effectiveRole, employeeHomeCompanyId, activeCompanyId }) {
  if (String(globalRole || '').toLowerCase() === 'dev') return true
  if (!['dev', 'admin'].includes(String(effectiveRole || '').toLowerCase())) return false
  if (employeeHomeCompanyId === null || employeeHomeCompanyId === undefined || employeeHomeCompanyId === '') {
    return true // Tenaga ahli Independen
  }
  return String(employeeHomeCompanyId).trim().toLowerCase() === String(activeCompanyId || '').trim().toLowerCase()
}

/** Guard otorisasi persetujuan / penolakan / pengembalian pinjaman KSO. */
export function canResolveKsoLoanAction({ globalRole, action, ownerEffectiveRole, borrowerEffectiveRole }) {
  if (String(globalRole || '').toLowerCase() === 'dev') return true
  const isOwnerAdmin = ['dev', 'admin'].includes(String(ownerEffectiveRole || '').toLowerCase())
  const isBorrowerAdmin = ['dev', 'admin'].includes(String(borrowerEffectiveRole || '').toLowerCase())
  if (action === 'approve' || action === 'reject') return isOwnerAdmin
  if (action === 'return') return isOwnerAdmin || isBorrowerAdmin
  return false
}

/** Guard keamanan R2 object key agar tidak bisa lintas prefix (mis. Archive/phl/... atau Field/phl/...). */
export function isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds = null) {
  const raw = String(key || '').trim()
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')) return false
  if (!raw.startsWith(requiredPrefix)) return false
  if (Array.isArray(allowedCompanyIds) && (requiredPrefix === 'Archive/' || requiredPrefix === 'Field/')) {
    const rest = raw.slice(requiredPrefix.length)
    const firstSeg = rest.split('/')[0]?.toLowerCase() || ''
    if (requiredPrefix === 'Field/') {
      if (!firstSeg || (firstSeg !== 'nkp' && firstSeg !== 'phl')) return false
      const normalizedAllowed = allowedCompanyIds.map((c) => String(c || '').toLowerCase())
      return normalizedAllowed.includes(firstSeg)
    }
    if (firstSeg === 'nkp' || firstSeg === 'phl') {
      const normalizedAllowed = allowedCompanyIds.map((c) => String(c || '').toLowerCase())
      return normalizedAllowed.includes(firstSeg)
    }
  }
  return true
}
