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
export function canAccessArchiveDocument({ docCompanyId, accessibleCompanyIds }) {
  const cid = String(docCompanyId || '').trim().toLowerCase()
  if (!cid) return false
  const allowed = Array.isArray(accessibleCompanyIds)
    ? accessibleCompanyIds.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    : []
  if (cid === 'shared') return allowed.length > 0
  return allowed.includes(cid)
}

/**
 * Cek apakah pemanggil adalah administrator multi-perusahaan (memiliki role admin/dev aktif di >= 2 perusahaan).
 * Digunakan oleh OOD-SHARED-ENTITY-GOV Option A untuk membatasi pengelolaan proyek 'shared'.
 */
export function hasMultiCompanyAdminAccess(companyCtx) {
  const memberships = Array.isArray(companyCtx?.memberships) ? companyCtx.memberships : []
  const adminCos = new Set()
  for (const m of memberships) {
    const co = String(m?.companyId || m?.company_id || '').trim().toLowerCase()
    const role = String(m?.effectiveRole || m?.role || '').trim().toLowerCase()
    if (co && ['dev', 'admin'].includes(role)) {
      adminCos.add(co)
    }
  }
  return adminCos.size >= 2
}

/** Guard isolasi multi-tenant untuk mutasi (PUT/DELETE) data proyek (OOD-4.1-1 & OOD-SHARED-ENTITY-GOV LOCKED). */
export function canMutateCompanyProject({ effectiveRole, projectCompanyId, activeCompanyId, canManageShared = false }) {
  if (!['dev', 'admin'].includes(String(effectiveRole || '').toLowerCase())) return false
  const activeCo = String(activeCompanyId || '').trim().toLowerCase()
  if (!activeCo) return false
  const projCo = String(projectCompanyId || 'shared').trim().toLowerCase()
  if (projCo === 'shared') return Boolean(canManageShared)
  return projCo === activeCo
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
 * Guard keamanan R2 object key agar tidak bisa lintas prefix / tenant (MA-03b / H-08 / Gate PDF-1 / Gate BDL-1).
 * Menutup fallthrough pada Archive/, Field/, pdf-cache/, dan EmployeeDocs/ tanpa hardcode daftar company IDs.
 */
export function isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds = null) {
  const raw = String(key || '').trim()
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')) return false
  if (!raw.startsWith(requiredPrefix)) return false
  if (
    (requiredPrefix === 'Archive/' ||
      requiredPrefix === 'Field/' ||
      requiredPrefix === 'pdf-cache/' ||
      requiredPrefix === 'EmployeeDocs/') &&
    allowedCompanyIds !== null &&
    allowedCompanyIds !== undefined
  ) {
    if (!Array.isArray(allowedCompanyIds)) return false
    const rest = raw.slice(requiredPrefix.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx <= 0 || slashIdx >= rest.length - 1) return false
    const firstSeg = rest.slice(0, slashIdx).trim().toLowerCase()
    const normalizedAllowed = allowedCompanyIds
      .map((c) => String(c || '').trim().toLowerCase())
      .filter(Boolean)
    return normalizedAllowed.includes(firstSeg)
  }
  return true
}

/**
 * Menormalisasi scope sesi (OOD-AUTH-2FA-SETUP = Option A).
 * Nilai yang diizinkan: 'full' | '2fa_setup_only'.
 */
export function normalizeSessionScope(raw) {
  return String(raw || '').trim().toLowerCase() === '2fa_setup_only' ? '2fa_setup_only' : 'full'
}

/**
 * Membatasi endpoint untuk sesi dengan scope='2fa_setup_only'.
 * Hanya mengizinkan setup & verifikasi 2FA serta logout; seluruh endpoint lain ditolak (403).
 */
export function isEndpointAllowedForSessionScope(scope, method, pathname) {
  if (normalizeSessionScope(scope) !== '2fa_setup_only') {
    return true
  }
  const m = String(method || '').trim().toUpperCase()
  const p = String(pathname || '').trim()
  if (m !== 'POST') return false
  return (
    p === '/api/profile/2fa/setup' ||
    p === '/api/profile/2fa/verify' ||
    p === '/api/auth/logout' ||
    p === '/api/v1/field/auth/logout'
  )
}

/**
 * Mengurai object key / relative path storage yang mendukung Hybrid Option A:
 * - Scoped baru: `<rootPrefix><companyId>/...` (saat `<companyId>` termasuk dalam `knownCompanyIds`)
 * - Legacy lama: `<rootPrefix><legacyFirstSeg>/...` (tanpa prefix perusahaan)
 */
export function parseScopedStorageKey(key, rootPrefix, knownCompanyIds = []) {
  const raw = String(key || '').trim()
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')) {
    return { ok: false, isLegacy: false, companyId: null, restAfterCompany: '', parts: [] }
  }
  if (!raw.startsWith(rootPrefix)) {
    return { ok: false, isLegacy: false, companyId: null, restAfterCompany: '', parts: [] }
  }
  const rest = raw.slice(rootPrefix.length)
  if (!rest || rest.startsWith('/') || rest.endsWith('/') || rest.includes('//')) {
    return { ok: false, isLegacy: false, companyId: null, restAfterCompany: '', parts: [] }
  }
  const parts = rest.split('/').filter(Boolean)
  if (parts.length < 2) {
    return { ok: false, isLegacy: false, companyId: null, restAfterCompany: '', parts: [] }
  }
  const knownSet = new Set(
    (Array.isArray(knownCompanyIds) ? knownCompanyIds : [])
      .map((c) => String(c || '').trim().toLowerCase())
      .filter(Boolean)
  )
  const firstLower = parts[0].toLowerCase()
  if (parts.length >= 3 && knownSet.has(firstLower)) {
    return {
      ok: true,
      isLegacy: false,
      companyId: firstLower,
      restAfterCompany: parts.slice(1).join('/'),
      parts,
    }
  }
  return {
    ok: true,
    isLegacy: true,
    companyId: null,
    restAfterCompany: parts.join('/'),
    parts,
  }
}

/**
 * Menegakkan kebijakan OOD-TENANT-STORAGE (Hybrid Option A):
 * - User 1 perusahaan: hanya bisa mengakses prefix perusahaannya (`<rootPrefix><companyId>/...`),
 *   terblokir dari prefix perusahaan lain DAN key legacy tanpa companyId (jika deployment multi-tenant).
 * - User multi-perusahaan (mis. nkp + phl): diizinkan mengakses prefix kedua perusahaan miliknya
 *   serta fallback aman untuk key legacy yang tersisa.
 */
export function canAccessTenantStorageKey({
  key,
  rootPrefix,
  accessibleCompanyIds = [],
  knownCompanyIds = [],
  allowLegacyForMultiCompany = true,
}) {
  const parsed = parseScopedStorageKey(key, rootPrefix, knownCompanyIds)
  if (!parsed.ok) {
    return { allowed: false, reason: 'INVALID_KEY', isLegacy: false, companyId: null, parsed: null }
  }
  const accessibleSet = new Set(
    (Array.isArray(accessibleCompanyIds) ? accessibleCompanyIds : [])
      .map((c) => String(c || '').trim().toLowerCase())
      .filter(Boolean)
  )
  if (accessibleSet.size === 0) {
    return { allowed: false, reason: 'NO_COMPANY_ACCESS', isLegacy: parsed.isLegacy, companyId: parsed.companyId, parsed }
  }
  if (!parsed.isLegacy) {
    return accessibleSet.has(parsed.companyId)
      ? { allowed: true, reason: 'SCOPED_MATCH', isLegacy: false, companyId: parsed.companyId, parsed }
      : { allowed: false, reason: 'CROSS_TENANT_DENIED', isLegacy: false, companyId: parsed.companyId, parsed }
  }
  const isMultiCompanyMember = accessibleSet.size >= 2
  if (allowLegacyForMultiCompany && isMultiCompanyMember) {
    return { allowed: true, reason: 'HYBRID_LEGACY_ALLOWED', isLegacy: true, companyId: null, parsed }
  }
  return {
    allowed: false,
    reason: 'LEGACY_CROSS_TENANT_BLOCKED',
    isLegacy: true,
    companyId: null,
    parsed,
  }
}
