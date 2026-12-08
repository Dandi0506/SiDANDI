// Modul keamanan terpusat: enkripsi AES-256-GCM untuk totp_secret at-rest,
// serta guard otorisasi Multi-Tenant, JIT Elevation, KSO, dan validasi R2 key.
import crypto from 'node:crypto'
import { resolveVerifiedRuntimeEnvironment } from './attendanceContract.mjs'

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
 * Mengenkripsi rahasia (mis. totp_secret Base32) dengan AES-256-GCM.
 * Fail-closed: jika encryption key kosong pada runtime non-verified-development
 * (production / unknown / E8), wajib melempar Error('ENCRYPTION_KEY_REQUIRED').
 * Format: enc:v1:<ivHex(24)>:<authTagHex(32)>:<cipherHex>
 */
export function encryptSecretAtRest(
  plaintext,
  rawKey = process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY,
  env = process.env
) {
  const plain = String(plaintext || '')
  if (!plain) return ''
  const key = deriveAesKey(rawKey)
  if (!key) {
    const runtimeEnv = resolveVerifiedRuntimeEnvironment(env)
    if (!runtimeEnv.isVerifiedDevelopment) {
      throw new Error('ENCRYPTION_KEY_REQUIRED')
    }
    return plain
  }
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

/**
 * Menghitung role efektif pada satu perusahaan dengan validasi masa berlaku JIT (elevatedUntil).
 * OOD-4.1-1 (LOCKED): Tidak ada bypass override untuk globalRole === 'dev'.
 */
export function computeEffectiveCompanyRole({ baseRole, elevatedUntil, nowMs = Date.now() }) {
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

/**
 * Memilih perusahaan aktif secara ketat (OOD-4.1-3 Opsi A LOCKED).
 * Menolak eksplisit jika requestedCompanyId non-kosong tidak cocok dengan memberships.
 */
export function resolveActiveCompanySelection(memberships, requestedCompanyId) {
  const list = Array.isArray(memberships) ? memberships : []
  const reqId = String(requestedCompanyId || '').trim().toLowerCase()
  if (!reqId) {
    return { membership: list[0] || null, rejected: false, requestedCompanyId: '' }
  }
  const matched = list.find((m) => String(m?.companyId || '').trim().toLowerCase() === reqId)
  if (matched) {
    return { membership: matched, rejected: false, requestedCompanyId: reqId }
  }
  return { membership: null, rejected: true, requestedCompanyId: reqId }
}

/**
 * @deprecated Migrated to resolveActiveCompanySelection in Gate 4.1C.
 * Kept temporarily in Gate 4.1A–4.1B for existing preview-server.mjs callers.
 */
export function selectActiveCompanyMembership(memberships, requestedCompanyId) {
  const list = Array.isArray(memberships) ? memberships : []
  const reqId = String(requestedCompanyId || '').trim().toLowerCase()
  const matched = list.find((m) => String(m?.companyId || '').toLowerCase() === reqId)
  return matched || list[0] || null
}

/** Guard hak sistem/infrastruktur khusus global 'dev' tanpa menyentuh data bisnis tenant (OOD-4.1-1 LOCKED). */
export function hasSystemDevAccess(identity) {
  return String(identity?.role || '').trim().toLowerCase() === 'dev'
}

/** Guard role efektif yang selalu terikat perusahaan aktif sah tanpa bypass global 'dev' (OOD-4.1-1 LOCKED). */
export function hasTenantRoleAccess(companyCtx, allowedRoles) {
  if (!companyCtx || companyCtx.invalidRequestedCompany) return false
  const activeCo = String(companyCtx.activeCompanyId || '').trim().toLowerCase()
  if (!activeCo) return false
  const allowed = Array.isArray(allowedRoles)
    ? allowedRoles.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean)
    : []
  const eff = String(companyCtx.effectiveRole || '').trim().toLowerCase()
  return allowed.includes(eff)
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

/** Guard isolasi multi-tenant untuk mutasi (PUT/DELETE) data proyek (OOD-4.1-1 LOCKED: no global dev bypass). */
export function canMutateCompanyProject({ effectiveRole, projectCompanyId, activeCompanyId }) {
  if (!['dev', 'admin'].includes(String(effectiveRole || '').toLowerCase())) return false
  const activeCo = String(activeCompanyId || '').trim().toLowerCase()
  if (!activeCo) return false
  const projCo = String(projectCompanyId || 'shared').trim().toLowerCase()
  return projCo === 'shared' || projCo === activeCo
}

/** Guard isolasi multi-tenant untuk mutasi (PUT/DELETE) data pegawai / tenaga ahli (OOD-4.1-1 LOCKED: no dev bypass). */
export function canMutateCompanyEmployee({ effectiveRole, employeeHomeCompanyId, activeCompanyId }) {
  if (!['dev', 'admin'].includes(String(effectiveRole || '').toLowerCase())) return false
  const activeCo = String(activeCompanyId || '').trim().toLowerCase()
  if (!activeCo) return false
  if (employeeHomeCompanyId === null || employeeHomeCompanyId === undefined || employeeHomeCompanyId === '') {
    return true // Tenaga ahli Independen
  }
  return String(employeeHomeCompanyId).trim().toLowerCase() === activeCo
}

/**
 * Guard otorisasi persetujuan / penolakan / pengembalian pinjaman KSO (OOD-4.1-1 & H-11 self-approval guard).
 */
export function canResolveKsoLoanAction({
  action,
  ownerEffectiveRole,
  borrowerEffectiveRole,
  requestedBy,
  actorUsername,
}) {
  const reqBy = String(requestedBy || '').trim().toLowerCase()
  const actor = String(actorUsername || '').trim().toLowerCase()
  if ((action === 'approve' || action === 'reject') && reqBy && actor && reqBy === actor) {
    return false
  }
  const isOwnerAdmin = ['dev', 'admin'].includes(String(ownerEffectiveRole || '').toLowerCase())
  const isBorrowerAdmin = ['dev', 'admin'].includes(String(borrowerEffectiveRole || '').toLowerCase())
  if (action === 'approve' || action === 'reject') return isOwnerAdmin
  if (action === 'return') return isOwnerAdmin || isBorrowerAdmin
  return false
}

/**
 * Guard keamanan R2 object key agar tidak bisa lintas prefix / tenant (MA-03b / H-08).
 * Menutup fallthrough pada Archive/ dan Field/ tanpa hardcode daftar company IDs.
 */
export function isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds = null) {
  const raw = String(key || '').trim()
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')) return false
  if (!raw.startsWith(requiredPrefix)) return false
  if ((requiredPrefix === 'Archive/' || requiredPrefix === 'Field/') && allowedCompanyIds !== null && allowedCompanyIds !== undefined) {
    if (!Array.isArray(allowedCompanyIds)) return false
    const rest = raw.slice(requiredPrefix.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx <= 0) return false
    const firstSeg = rest.slice(0, slashIdx).trim().toLowerCase()
    const normalizedAllowed = allowedCompanyIds
      .map((c) => String(c || '').trim().toLowerCase())
      .filter(Boolean)
    return normalizedAllowed.includes(firstSeg)
  }
  return true
}
