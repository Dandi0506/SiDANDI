// Pure domain & security helpers for SiDANDI Field (Phase 2A)
// Aligned with Technical Specification v2.1 (AUD-02, AUD-03, AUD-05, AUD-08, AUD-09, D-4..D-7, UD-02, UD-03)
import crypto from 'node:crypto'

export const SUPPORTED_FIELD_TIMEZONES = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']
export const VALID_FIELD_ROLES = ['supervisor_engineer', 'operator_komputer', 'tenaga_ahli']
export const FIELD_MAX_BACKDATE_DAYS = 30 // UD-03 confirmed by Owner
export const FIELD_OPEN_CHECKIN_MAX_HOURS = 18 // AUD-03 / AUD-11
export const FIELD_FUTURE_TIMESTAMP_SKEW_MS = 5 * 60 * 1000
export const FIELD_MAX_DAILY_MINUTES = 1440
export const FIELD_MAX_MEDIA_BYTES = 1048576 // 1 MB — matches field_media.size_bytes <= 1048576

const TIMEZONE_OFFSET_MINUTES = {
  'Asia/Jakarta': 420,
  'Asia/Makassar': 480,
  'Asia/Jayapura': 540,
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const BATCH_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/ // YYYY-MM — matches timesheets.batch_period CHECK

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

export function isValidDateYmd(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function isValidBatchPeriod(value) {
  return typeof value === 'string' && BATCH_PERIOD_RE.test(value.trim())
}

export function normalizeProjectTimezone(tz) {
  const clean = String(tz || '').trim()
  return SUPPORTED_FIELD_TIMEZONES.includes(clean) ? clean : 'Asia/Jakarta'
}

export function getTimezoneOffsetMinutes(tz) {
  return TIMEZONE_OFFSET_MINUTES[normalizeProjectTimezone(tz)] ?? 420
}

/** Format a Date or ISO timestamp into YYYY-MM-DD in the given Indonesian timezone. */
export function getLocalDateInTimezone(dateOrIso, timeZone = 'Asia/Jakarta') {
  const dt = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso)
  if (Number.isNaN(dt.getTime())) return null
  const offsetMs = getTimezoneOffsetMinutes(timeZone) * 60 * 1000
  const shifted = new Date(dt.getTime() + offsetMs)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Convert YYYY-MM-DD 00:00:00 in project timezone to UTC epoch ms. */
export function localMidnightToUtcMs(workDate, timeZone = 'Asia/Jakarta') {
  if (!isValidDateYmd(workDate)) return NaN
  const [y, m, d] = workDate.split('-').map(Number)
  const offsetMs = getTimezoneOffsetMinutes(timeZone) * 60 * 1000
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) - offsetMs
}

/**
 * UD-03: Validate workDate is not in the future and not older than maxBackdateDays (30 days)
 * relative to the current date in the project's timezone.
 */
export function validateBackdateWindow(
  workDate,
  projectTimezone = 'Asia/Jakarta',
  now = new Date(),
  maxBackdateDays = FIELD_MAX_BACKDATE_DAYS
) {
  if (!isValidDateYmd(workDate)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'Format workDate harus YYYY-MM-DD.' }
  }
  const todayLocal = getLocalDateInTimezone(now, projectTimezone)
  const workMs = Date.parse(`${workDate}T00:00:00Z`)
  const todayMs = Date.parse(`${todayLocal}T00:00:00Z`)
  const diffDays = Math.round((todayMs - workMs) / 86400000)

  if (diffDays < 0) {
    return {
      ok: false,
      code: 'FUTURE_TIMESTAMP_NOT_ALLOWED',
      message: `Tanggal kerja (${workDate}) tidak boleh melebihi tanggal hari ini (${todayLocal}).`,
    }
  }
  if (diffDays > maxBackdateDays) {
    return {
      ok: false,
      code: 'BACKDATE_LIMIT_EXCEEDED',
      message: `Batas backdate timesheet maksimal ${maxBackdateDays} hari kalender (selisih: ${diffDays} hari).`,
    }
  }
  return { ok: true, diffDays, todayLocal }
}

/**
 * AUD-02: Validate a single timesheet entry's startAt/endAt against workDate in projectTimezone.
 * Window: start_at in [work_date 00:00:00 TZ, work_date + 1 day 12:00:00 TZ), end_at > start_at, duration 1..1440 min.
 */
export function validateTimesheetEntryWindow(workDate, startAtIso, endAtIso, projectTimezone = 'Asia/Jakarta') {
  const startMs = Date.parse(String(startAtIso || ''))
  const endMs = Date.parse(String(endAtIso || ''))
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'startAt dan endAt harus berformat ISO-8601 timestamptz valid.' }
  }
  if (endMs <= startMs) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'endAt harus lebih besar dari startAt.' }
  }
  const durationMinutes = Math.round((endMs - startMs) / 60000)
  if (durationMinutes < 1 || durationMinutes > FIELD_MAX_DAILY_MINUTES) {
    return {
      ok: false,
      code: 'TOTAL_EXCEEDS_24H',
      message: 'Durasi satu entri harus antara 1 hingga 1440 menit.',
    }
  }
  const windowStartMs = localMidnightToUtcMs(workDate, projectTimezone)
  const windowEndMs = windowStartMs + 36 * 60 * 60 * 1000 // work_date + 1 day 12:00:00 TZ
  if (!Number.isFinite(windowStartMs) || startMs < windowStartMs || startMs >= windowEndMs) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `startAt berada di luar jendela work_date ${workDate} (${normalizeProjectTimezone(projectTimezone)}).`,
    }
  }
  return { ok: true, startMs, endMs, durationMinutes }
}

/** Detect any time overlap among intervals [{ startMs, endMs }]. */
export function hasTimeOverlap(intervals) {
  if (!Array.isArray(intervals) || intervals.length < 2) return false
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].endMs > sorted[i].startMs) return true
  }
  return false
}

/** Haversine distance in integer meters. */
export function computeDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)))
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}

/** AUD-05: Deterministic SHA-256 payload hash for global idempotency validation. */
export function computeCanonicalPayloadHash(payload) {
  return crypto.createHash('sha256').update(stableStringify(payload), 'utf8').digest('hex')
}

export function isValidFieldRole(value) {
  return typeof value === 'string' && VALID_FIELD_ROLES.includes(value.trim().toLowerCase())
}

export function isFieldOperatorRole(fieldRole) {
  return String(fieldRole || '').trim().toLowerCase() === 'operator_komputer'
}

/**
 * D-4 + UD-02: Per-record timesheet review authorization matrix.
 * - Self-approval is ALWAYS forbidden (403) for every role (SE, admin, dev).
 * - Global DEV can approve any non-self timesheet.
 * - PIC Kantor (company admin or active JIT admin on assignment.company_id) can approve field staff & SE.
 * - Supervisor Engineer (assignment.supervisor_username) can approve personnel assigned under them.
 * - Operator Komputer is an SE document assistant, NEVER a final approver.
 */
export function evaluateTimesheetReviewAuth({
  reviewerUsername,
  reviewerCompanyRoles,
  assignmentCompanyId,
  assignmentSupervisorUsername,
  targetOwnerUsername,
}) {
  const revUser = String(reviewerUsername || '').trim().toLowerCase()
  const ownerUser = String(targetOwnerUsername || '').trim().toLowerCase()
  if (revUser && ownerUser && revUser === ownerUser) {
    return {
      allowed: false,
      code: 'SELF_APPROVAL_NOT_ALLOWED',
      message: 'Self-approval dilarang: Anda tidak dapat menyetujui atau menolak timesheet milik Anda sendiri.',
    }
  }

  const coId = String(assignmentCompanyId || '').trim().toLowerCase()
  const effCoRole = String(reviewerCompanyRoles?.[coId] || '').toLowerCase()
  if (effCoRole === 'admin') {
    return { allowed: true, via: 'company_admin' }
  }

  const supUser = String(assignmentSupervisorUsername || '').trim().toLowerCase()
  if (supUser && revUser && supUser === revUser) {
    return { allowed: true, via: 'supervisor' }
  }

  return {
    allowed: false,
    code: 'FORBIDDEN',
    message: 'Anda tidak memiliki otoritas persetujuan untuk timesheet proyek ini.',
  }
}

export function buildFieldMediaKey(companyId, employeeId, mediaId, ext) {
  const safeCo = String(companyId || '').trim().toLowerCase()
  const safeEmp = String(employeeId || '').replace(/[^a-zA-Z0-9_-]/g, '')
  const safeId = String(mediaId || '').replace(/[^a-zA-Z0-9-]/g, '')
  const safeExt = String(ext || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase()
  return `Field/${safeCo}/${safeEmp}/${safeId}.${safeExt}`
}

/** Format a node-postgres DATE (local midnight Date) or YYYY-MM-DD string safely without UTC day-shift. */
export function formatPgDateYmd(val) {
  if (!val) return null
  if (typeof val === 'string') {
    const m = val.match(/^(\d{4}-\d{2}-\d{2})/)
    return m ? m[1] : null
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear()
    const m = String(val.getMonth() + 1).padStart(2, '0')
    const d = String(val.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  return null
}

/** SEC-P2A-05: Validate workDate falls within assignment start_date..end_date (inclusive). */
export function isWorkDateWithinAssignmentRange(workDate, startDate, endDate) {
  const wd = formatPgDateYmd(workDate)
  const sd = formatPgDateYmd(startDate)
  const ed = formatPgDateYmd(endDate)
  if (!isValidDateYmd(wd) || !isValidDateYmd(sd) || !isValidDateYmd(ed)) return false
  return wd >= sd && wd <= ed
}

/** Verify image magic bytes strictly for JPEG or WebP (matches field_media.mime_type CHECK). */
export function detectImageMimeFromBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' }
  }
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' }
  }
  return null
}

/** Parse Cookie header into a plain key-value map. */
export function parseCookies(cookieHeader) {
  const out = {}
  const raw = String(cookieHeader || '')
  if (!raw) return out
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) {
      try {
        out[key] = decodeURIComponent(val)
      } catch {
        out[key] = val
      }
    }
  }
  return out
}

/**
 * Collect unique active `(projectId, companyId)` pairs visible to the caller as supervisor or operator.
 * Prevents cross-product leakage across tenants when a caller holds assignments in multiple companies.
 */
export function collectVisibleProjectCompanyPairs(userCtx) {
  const pairMap = new Map()
  const cleanUser = String(userCtx?.username || '').trim().toLowerCase()
  const callerEmp =
    userCtx?.employeeId !== null && userCtx?.employeeId !== undefined ? Number(userCtx.employeeId) : NaN

  function addPair(rawProjectId, rawCompanyId) {
    const projectId = Number(rawProjectId)
    const companyId = String(rawCompanyId || '').trim().toLowerCase()
    if (!Number.isInteger(projectId) || projectId <= 0 || !companyId) return
    const key = `${projectId}::${companyId}`
    if (!pairMap.has(key)) pairMap.set(key, { projectId, companyId })
  }

  const activeAssignments = Array.isArray(userCtx?.callerActiveAssignments) ? userCtx.callerActiveAssignments : []
  for (const a of activeAssignments) {
    if (!a || typeof a !== 'object') continue
    const status = String(a.status ?? 'active').trim().toLowerCase()
    if (status !== 'active') continue

    const supUser = String(a.supervisorUsername ?? a.supervisor_username ?? '').trim().toLowerCase()
    const isSupByUsername = Boolean(cleanUser && supUser && supUser === cleanUser)

    const aEmp = Number(a.employeeId ?? a.employee_id)
    const fieldRole = String(a.fieldRole ?? a.field_role ?? '').trim().toLowerCase()
    const isEmpMatch = Number.isFinite(callerEmp) && aEmp === callerEmp
    const isSupByRole = isEmpMatch && fieldRole === 'supervisor_engineer'
    const isOpByRole = isEmpMatch && isFieldOperatorRole(fieldRole)

    if (isSupByUsername || isSupByRole || isOpByRole) {
      addPair(a.projectId ?? a.project_id, a.companyId ?? a.company_id)
    }
  }

  for (const sc of Array.isArray(userCtx?.supervisorEngineerScopes) ? userCtx.supervisorEngineerScopes : []) {
    if (sc && typeof sc === 'object') addPair(sc.projectId ?? sc.project_id, sc.companyId ?? sc.company_id)
  }
  for (const sc of Array.isArray(userCtx?.operatorScopes) ? userCtx.operatorScopes : []) {
    if (sc && typeof sc === 'object') addPair(sc.projectId ?? sc.project_id, sc.companyId ?? sc.company_id)
  }

  return [...pairMap.values()]
}

/**
 * Build a parameterized `(pa.company_id = <alias>.company_id and ((pa.project_id = $i and <alias>.company_id = $j) ...))` clause.
 */
export function buildPairedProjectCompanyClause(pairs, params, tableAlias = 'pa') {
  if (!Array.isArray(pairs) || pairs.length === 0) return null
  const safeAlias = /^[a-z_][a-z0-9_]*$/i.test(String(tableAlias || '')) ? String(tableAlias) : 'pa'
  const pairExprs = []
  for (const pair of pairs) {
    params.push(pair.projectId)
    const pIdx = params.length
    params.push(pair.companyId)
    const cIdx = params.length
    pairExprs.push(`(pa.project_id = $${pIdx} and ${safeAlias}.company_id = $${cIdx})`)
  }
  const pairedOr = pairExprs.join(' or ')
  return safeAlias === 'pa'
    ? `(${pairedOr})`
    : `(pa.company_id = ${safeAlias}.company_id and (${pairedOr}))`
}
