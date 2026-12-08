// SiDANDI Attendance — Gate 3.2A Pure Business Rules Engine
// Authoritative Blueprint: docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md (Final Reconciliation D)
// 100% pure module: ZERO database I/O, ZERO HTTP/network I/O, ZERO filesystem I/O.

import {
  FIELD_OPEN_CHECKIN_MAX_HOURS,
  FIELD_FUTURE_TIMESTAMP_SKEW_MS,
  isValidUuid,
  getLocalDateInTimezone,
  normalizeProjectTimezone,
  formatPgDateYmd,
  isWorkDateWithinAssignmentRange,
  isFieldOperatorRole,
} from './fieldLogic.mjs'

// ---------------------------------------------------------------------------
// 1. Authoritative Migration 012 Enums & Constants
// ---------------------------------------------------------------------------

export const ATTENDANCE_METHODS = Object.freeze([
  'legacy_unknown',
  'biometric',
  'digital_non_biometric',
  'offline_fallback',
  'traditional',
])

export const ATTENDANCE_SOURCES = Object.freeze([
  'legacy_unknown',
  'field_pwa_online',
  'field_pwa_offline_sync',
  'supervisor_entry',
  'admin_reconciliation',
  'operator_proposal',
  'paper_sheet_import',
])

// Owner Locked Decision D1: 'supervisor_verified' is strictly excluded.
export const VERIFICATION_LEVELS = Object.freeze([
  'legacy_unknown',
  'authenticated_session',
  'manual_recorded',
  'biometric_verified',
])

export const REVIEW_STATUSES = Object.freeze([
  'legacy_recorded',
  'recorded_direct',
  'auto_verified',
  'pending',
  'approved',
  'rejected',
  'recorded_by_authority',
])

// Owner Locked Decision D3: 'legacy_recorded' is strictly excluded from recognized metrics.
export const RECOGNIZED_REVIEW_STATUSES = Object.freeze([
  'recorded_direct',
  'recorded_by_authority',
  'approved',
  'auto_verified',
])

export const PROVENANCE_STATUSES = Object.freeze([
  'verified_explicit',
  'unverified_historical',
  'auto_expanded',
])

export const CORRECTION_ALLOWED_FIELDS = Object.freeze(['clientTimestamp', 'sourceReference'])

export const CORRECTION_IMMUTABLE_FIELDS = Object.freeze([
  'employeeId',
  'employee_id',
  'assignmentId',
  'assignment_id',
  'projectId',
  'project_id',
  'companyId',
  'company_id',
  'attendanceType',
  'attendance_type',
  'pairedCheckInId',
  'paired_check_in_id',
  'attendanceMethod',
  'attendance_method',
  'attendanceSource',
  'attendance_source',
  'verificationLevel',
  'verification_level',
  'reviewStatus',
  'review_status',
  'recordedBy',
  'recorded_by',
  'clientEventId',
  'client_event_id',
  'id',
  'revisionNo',
  'revision_no',
])

export const SERVER_AUTHORITATIVE_CLASSIFICATION_FIELDS = Object.freeze([
  'attendanceMethod',
  'attendance_method',
  'attendanceSource',
  'attendance_source',
  'verificationLevel',
  'verification_level',
  'reviewStatus',
  'review_status',
])

export const IGNORED_SERVER_DERIVED_METADATA_FIELDS = Object.freeze([
  'server_received_at',
  'serverReceivedAt',
  'created_at',
  'createdAt',
  'recorded_by',
  'recordedBy',
  'reviewed_by',
  'reviewedBy',
  'reviewed_at',
  'reviewedAt',
  'revision_no',
  'revisionNo',
])

const CANONICAL_ENV_VALUES = new Set(['development', 'production'])
const IMMUTABLE_FIELD_SET = new Set(CORRECTION_IMMUTABLE_FIELDS)
const RECOGNIZED_STATUS_SET = new Set(RECOGNIZED_REVIEW_STATUSES)

function normLower(val) {
  return typeof val === 'string' ? val.trim().toLowerCase() : ''
}

function hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
}

// ---------------------------------------------------------------------------
// 2. Environment Resolver (Section 5.4 — Truth Table E1–E11, Fail-Closed)
// ---------------------------------------------------------------------------

function classifyRuntimeEnvToken(raw) {
  if (typeof raw !== 'string') return 'missing'
  const normalized = raw.trim().toLowerCase()
  if (normalized === '') return 'missing'
  if (CANONICAL_ENV_VALUES.has(normalized)) return normalized
  return 'unrecognized'
}

/**
 * Authoritative two-key runtime environment resolver (E1–E11).
 * - Only canonical 'development' and 'production' are recognized (no aliases, no fallback).
 * - Never throws; any missing, unrecognized, or conflicting combination fails closed.
 * - Strictly decoupled from tenant authorization and RBAC.
 */
export function resolveVerifiedRuntimeEnvironment(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : {}
  const sidandiEnv = classifyRuntimeEnvToken(safeEnv.SIDANDI_ENV)
  const nodeEnv = classifyRuntimeEnvToken(safeEnv.NODE_ENV)

  if (sidandiEnv === 'unrecognized' || nodeEnv === 'unrecognized') {
    return {
      status: 'unknown',
      reason: 'unrecognized',
      isVerifiedDevelopment: false,
      isProduction: false,
      failClosed: true,
    }
  }

  if (sidandiEnv === 'missing' || nodeEnv === 'missing') {
    return {
      status: 'unknown',
      reason: 'missing',
      isVerifiedDevelopment: false,
      isProduction: false,
      failClosed: true,
    }
  }

  if (sidandiEnv !== nodeEnv) {
    return {
      status: 'unknown',
      reason: 'conflict',
      isVerifiedDevelopment: false,
      isProduction: false,
      failClosed: true,
    }
  }

  if (sidandiEnv === 'development') {
    return {
      status: 'verified_development',
      reason: 'match',
      isVerifiedDevelopment: true,
      isProduction: false,
      failClosed: false,
    }
  }

  return {
    status: 'production',
    reason: 'match',
    isVerifiedDevelopment: false,
    isProduction: true,
    failClosed: false,
  }
}

// ---------------------------------------------------------------------------
// 3. Attendance Tenant Scope Derivation (Section 5.3.3 — Provenance Fail-Closed)
// ---------------------------------------------------------------------------

/**
 * Pure attendance tenant scope derivation.
 * Security invariants:
 * - Signature intentionally omits globalRole, isDev, environment, and system company lists.
 * - Only rows with provenanceStatus === 'verified_explicit' and role in ('admin', 'user') qualify.
 * - Zero implicit promotion for 'unverified_historical', 'auto_expanded', or 'dev' rows.
 * - Active JIT elevation NEVER repairs or upgrades an unverified base membership.
 */
export function deriveAttendanceTenantScope({
  membershipRows,
  activeElevations,
  nowMs = Date.now(),
} = {}) {
  const rows = Array.isArray(membershipRows) ? membershipRows : []
  const elevationMap = new Map()

  if (activeElevations instanceof Map) {
    for (const [k, v] of activeElevations.entries()) {
      const cid = normLower(k)
      const untilMs = v ? new Date(v).getTime() : NaN
      if (cid && Number.isFinite(untilMs) && untilMs > nowMs) {
        elevationMap.set(cid, untilMs)
      }
    }
  } else if (Array.isArray(activeElevations)) {
    for (const el of activeElevations) {
      if (!el || typeof el !== 'object') continue
      if (el.status !== undefined && normLower(el.status) !== 'approved') continue
      const cid = normLower(el.companyId ?? el.company_id)
      const rawUntil = el.elevatedUntil ?? el.elevated_until
      const untilMs = rawUntil ? new Date(rawUntil).getTime() : NaN
      if (cid && Number.isFinite(untilMs) && untilMs > nowMs) {
        const prev = elevationMap.get(cid) ?? 0
        if (untilMs > prev) elevationMap.set(cid, untilMs)
      }
    }
  }

  const memberSet = new Set()
  const adminSet = new Set()

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    if (row.is_active === false || row.isActive === false) continue

    const provenance = normLower(row.provenanceStatus ?? row.provenance_status)
    if (provenance !== 'verified_explicit') continue

    const role = normLower(row.role)
    if (role !== 'admin' && role !== 'user') continue

    const cid = normLower(row.companyId ?? row.company_id)
    if (!cid) continue

    memberSet.add(cid)
    if (role === 'admin') {
      adminSet.add(cid)
    } else if (role === 'user' && elevationMap.has(cid)) {
      adminSet.add(cid)
    }
  }

  return {
    attendanceMemberCompanyIds: [...memberSet],
    attendanceAdminCompanyIds: [...adminSet],
  }
}

// ---------------------------------------------------------------------------
// 4. Project Assignment Scope Helpers (OOD-3 BOTH & Dashboard Scope LOCKED)
// ---------------------------------------------------------------------------

/**
 * Supervisor scope (OOD-3 = BOTH, LOCKED):
 * - assignment.supervisor_username === callerUsername (active, same project_id & company_id), OR
 * - caller has active project_assignments row with field_role = 'supervisor_engineer'
 *   on the same (project_id, company_id).
 * Requires ZERO additional account_companies membership.
 */
export function isSupervisorForScope({
  callerUsername,
  callerEmployeeId,
  targetAssignment,
  callerActiveAssignments,
} = {}) {
  if (!targetAssignment || typeof targetAssignment !== 'object') return false
  const targetCompanyId = normLower(targetAssignment.companyId ?? targetAssignment.company_id)
  const targetProjectId = Number(targetAssignment.projectId ?? targetAssignment.project_id)
  if (!targetCompanyId || !Number.isFinite(targetProjectId)) return false

  const cleanCaller = normLower(callerUsername)
  const asnStatus = normLower(targetAssignment.status ?? 'active')
  const supUser = normLower(targetAssignment.supervisorUsername ?? targetAssignment.supervisor_username)
  if (asnStatus === 'active' && cleanCaller && supUser && supUser === cleanCaller) {
    return true
  }

  const empId = callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
  const list = Array.isArray(callerActiveAssignments) ? callerActiveAssignments : []
  for (const a of list) {
    if (!a || typeof a !== 'object') continue
    if (normLower(a.status ?? 'active') !== 'active') continue
    const aCompany = normLower(a.companyId ?? a.company_id)
    const aProject = Number(a.projectId ?? a.project_id)
    if (aCompany !== targetCompanyId || aProject !== targetProjectId) continue

    const aSupUser = normLower(a.supervisorUsername ?? a.supervisor_username)
    if (cleanCaller && aSupUser && aSupUser === cleanCaller) {
      return true
    }

    const aEmp = a.employeeId ?? a.employee_id
    const aRole = normLower(a.fieldRole ?? a.field_role)
    if (Number.isFinite(empId) && Number(aEmp) === empId && aRole === 'supervisor_engineer') {
      return true
    }
  }

  return false
}

/**
 * Operator Komputer scope (LOCKED):
 * Active project_assignments row with field_role = 'operator_komputer' on the same (project_id, company_id).
 * Requires ZERO additional account_companies membership.
 */
export function isOperatorForScope({
  callerEmployeeId,
  targetAssignment,
  callerActiveAssignments,
} = {}) {
  if (!targetAssignment || typeof targetAssignment !== 'object') return false
  const empId = callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
  if (!Number.isFinite(empId)) return false

  const targetCompanyId = normLower(targetAssignment.companyId ?? targetAssignment.company_id)
  const targetProjectId = Number(targetAssignment.projectId ?? targetAssignment.project_id)
  if (!targetCompanyId || !Number.isFinite(targetProjectId)) return false

  const list = Array.isArray(callerActiveAssignments) ? callerActiveAssignments : []
  return list.some((a) => {
    if (!a || typeof a !== 'object') return false
    if (normLower(a.status ?? 'active') !== 'active') return false
    const aCompany = normLower(a.companyId ?? a.company_id)
    const aProject = Number(a.projectId ?? a.project_id)
    const aEmp = Number(a.employeeId ?? a.employee_id)
    return (
      aCompany === targetCompanyId &&
      aProject === targetProjectId &&
      aEmp === empId &&
      isFieldOperatorRole(a.fieldRole ?? a.field_role)
    )
  })
}

/**
 * Dashboard & Attendance read scope evaluation (LOCKED):
 * - Admin/HR: verified_explicit attendanceAdminCompanyIds contains targetCompanyId.
 * - Supervisor (OOD-3 BOTH) / Operator: active project_assignments bound to (targetProjectId, targetCompanyId)
 *   without requiring extra account_companies rows.
 * - Employee: callerEmployeeId === targetEmployeeId AND company binding on targetCompanyId.
 */
export function evaluateDashboardAttendanceScope({
  attendanceAdminCompanyIds,
  callerUsername,
  callerEmployeeId,
  callerActiveAssignments,
  targetProjectId,
  targetCompanyId,
  targetEmployeeId,
} = {}) {
  const companyId = normLower(targetCompanyId)
  const projectId = Number(targetProjectId)
  if (!companyId) return { allowed: false, via: null }

  const adminList = Array.isArray(attendanceAdminCompanyIds)
    ? attendanceAdminCompanyIds.map(normLower)
    : []
  if (adminList.includes(companyId)) {
    return { allowed: true, via: 'tenant_admin' }
  }

  const targetScope = { projectId, companyId, status: 'active' }
  if (
    Number.isFinite(projectId) &&
    isSupervisorForScope({
      callerUsername,
      callerEmployeeId,
      targetAssignment: targetScope,
      callerActiveAssignments,
    })
  ) {
    return { allowed: true, via: 'supervisor_assignment' }
  }

  if (
    Number.isFinite(projectId) &&
    isOperatorForScope({
      callerEmployeeId,
      targetAssignment: targetScope,
      callerActiveAssignments,
    })
  ) {
    return { allowed: true, via: 'operator_assignment' }
  }

  const empId = callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
  const targetEmp = targetEmployeeId !== null && targetEmployeeId !== undefined ? Number(targetEmployeeId) : NaN
  if (Number.isFinite(empId) && Number.isFinite(targetEmp) && empId === targetEmp) {
    const list = Array.isArray(callerActiveAssignments) ? callerActiveAssignments : []
    const hasCompanyBoundAssignment = list.some((a) => {
      if (!a || typeof a !== 'object') return false
      return (
        normLower(a.companyId ?? a.company_id) === companyId &&
        Number(a.employeeId ?? a.employee_id) === empId
      )
    })
    if (hasCompanyBoundAssignment) {
      return { allowed: true, via: 'employee_self' }
    }
  }

  return { allowed: false, via: null }
}

// ---------------------------------------------------------------------------
// 5. Recording & Payload Contract Validator (Section 4.0–4.3)
// ---------------------------------------------------------------------------

export function validateTimestampWithinGuards({
  clientTimestamp,
  nowMs = Date.now(),
  projectTimezone = 'Asia/Jakarta',
  workDateOverride = null,
  assignmentStartDate = null,
  assignmentEndDate = null,
} = {}) {
  const tsMs = Date.parse(String(clientTimestamp || '').trim())
  if (!Number.isFinite(tsMs)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'clientTimestamp wajib berformat ISO-8601 valid.',
    }
  }
  if (tsMs > nowMs + FIELD_FUTURE_TIMESTAMP_SKEW_MS) {
    return {
      ok: false,
      status: 422,
      code: 'FUTURE_TIMESTAMP_NOT_ALLOWED',
      error: 'clientTimestamp tidak boleh melampaui waktu server (> 5 menit).',
    }
  }
  const tz = normalizeProjectTimezone(projectTimezone)
  const workDate = workDateOverride
    ? formatPgDateYmd(workDateOverride)
    : getLocalDateInTimezone(new Date(tsMs), tz)

  if (assignmentStartDate && assignmentEndDate) {
    if (!isWorkDateWithinAssignmentRange(workDate, assignmentStartDate, assignmentEndDate)) {
      return {
        ok: false,
        status: 422,
        code: 'ASSIGNMENT_DATE_OUT_OF_RANGE',
        error: 'Tanggal kerja berada di luar rentang aktif penugasan proyek.',
      }
    }
  }

  return { ok: true, clientTsMs: tsMs, clientTsIso: new Date(tsMs).toISOString(), workDate }
}

/**
 * Validates recording payload against endpoint-specific rules (Section 4.1–4.3).
 * @param {'online' | 'offline_sync' | 'traditional'} endpointKind
 */
export function validateRecordingPayload({
  endpointKind,
  payload,
  callerUsername,
  callerEmployeeId = null,
  nowMs = Date.now(),
  projectTimezone = 'Asia/Jakarta',
  assignmentStartDate = null,
  assignmentEndDate = null,
} = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Payload harus berupa objek JSON.' }
  }

  // 1) Explicit rejection of forbidden values (D1 & deferred paper_sheet_import)
  const rawVerLevel = payload.verification_level ?? payload.verificationLevel
  if (rawVerLevel !== undefined && normLower(rawVerLevel) === 'supervisor_verified') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: "verification_level 'supervisor_verified' dilarang berdasarkan kebijakan D1.",
    }
  }

  const rawSource = payload.attendance_source ?? payload.attendanceSource
  if (rawSource !== undefined && normLower(rawSource) === 'paper_sheet_import') {
    return {
      ok: false,
      status: 400,
      code: 'UNSUPPORTED_ATTENDANCE_SOURCE',
      error: "attendance_source 'paper_sheet_import' belum didukung pada Gate 3.2.",
    }
  }

  // 2) Explicit rejection of ANY client attempt to supply server-authoritative classification fields
  for (const field of SERVER_AUTHORITATIVE_CLASSIFICATION_FIELDS) {
    if (hasOwn(payload, field) && payload[field] !== undefined) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: `Field otoritatif server '${field}' tidak boleh ditentukan oleh client.`,
      }
    }
  }

  // 3) Reject company_id spoofing on self-recording endpoints
  if (endpointKind === 'online' || endpointKind === 'offline_sync') {
    if (
      (hasOwn(payload, 'company_id') && payload.company_id !== undefined) ||
      (hasOwn(payload, 'companyId') && payload.companyId !== undefined)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'company_id ditetapkan oleh server dan tidak boleh ditentukan oleh client.',
      }
    }
    const rawEmp = payload.employee_id ?? payload.employeeId
    if (
      rawEmp !== undefined &&
      callerEmployeeId !== null &&
      callerEmployeeId !== undefined &&
      Number(rawEmp) !== Number(callerEmployeeId)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'employee_id tidak boleh dimanipulasi pada endpoint self-recording.',
      }
    }
  }

  // 4) Traditional endpoint requires non-empty sourceReference
  if (endpointKind === 'traditional') {
    const srcRef = typeof payload.sourceReference === 'string' ? payload.sourceReference.trim() : ''
    if (!srcRef) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'sourceReference wajib diisi pada pencatatan tradisional.',
      }
    }
  }

  // 5) Future timestamp & assignment range guard
  const tsCheck = validateTimestampWithinGuards({
    clientTimestamp: payload.clientTimestamp,
    nowMs,
    projectTimezone,
    assignmentStartDate,
    assignmentEndDate,
  })
  if (!tsCheck.ok) return tsCheck

  // 6) Normalize contract & explicitly ignore/overwrite echoed server-derived metadata
  const ignoredMetadataFields = []
  if (endpointKind === 'online' || endpointKind === 'offline_sync') {
    for (const metaField of IGNORED_SERVER_DERIVED_METADATA_FIELDS) {
      if (hasOwn(payload, metaField) && payload[metaField] !== undefined) {
        ignoredMetadataFields.push(metaField)
      }
    }
  }

  let contract = null
  if (endpointKind === 'online') {
    contract = {
      attendanceMethod: 'digital_non_biometric',
      attendanceSource: 'field_pwa_online',
      verificationLevel: 'authenticated_session',
      reviewStatus: 'recorded_direct',
      recordedBy: String(callerUsername || '').trim(),
      revisionNo: 1,
      createSubmittedApproval: false,
    }
  } else if (endpointKind === 'offline_sync') {
    contract = {
      attendanceMethod: 'offline_fallback',
      attendanceSource: 'field_pwa_offline_sync',
      verificationLevel: 'authenticated_session',
      reviewStatus: 'pending',
      recordedBy: String(callerUsername || '').trim(),
      revisionNo: 1,
      createSubmittedApproval: true,
    }
  }

  return {
    ok: true,
    clientTsMs: tsCheck.clientTsMs,
    clientTsIso: tsCheck.clientTsIso,
    workDate: tsCheck.workDate,
    contract,
    ignoredMetadataFields,
  }
}

// ---------------------------------------------------------------------------
// 6. Traditional Recording Authorization (Section 4.2, 5.1, 5.2, Recon C & D)
// ---------------------------------------------------------------------------

/**
 * Evaluates authorization & deterministic precedence for POST /api/v1/field/attendances/traditional.
 * - Strictly forbids self-authority recording (targetEmployeeId === callerEmployeeId -> 403 SELF_APPROVAL_FORBIDDEN).
 * - Deterministic precedence for dual-role callers: supervisor_entry > admin_reconciliation > operator_proposal.
 */
export function evaluateTraditionalRecordAuth({
  callerUsername,
  callerEmployeeId,
  targetEmployeeId,
  targetAssignment,
  callerActiveAssignments,
  attendanceAdminCompanyIds,
} = {}) {
  const callerEmp = callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
  const targetEmp = targetEmployeeId !== null && targetEmployeeId !== undefined ? Number(targetEmployeeId) : NaN

  // Reconciliation D #1: Forbid self-authority recording across all traditional roles
  if (Number.isFinite(callerEmp) && Number.isFinite(targetEmp) && callerEmp === targetEmp) {
    return {
      allowed: false,
      status: 403,
      code: 'SELF_APPROVAL_FORBIDDEN',
      error: 'Pencatatan tradisional untuk diri sendiri dilarang; gunakan jalur online atau offline sync.',
    }
  }

  if (!targetAssignment || typeof targetAssignment !== 'object') {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Penugasan target tidak valid atau berada di luar cakupan Anda.',
    }
  }

  const targetCompanyId = normLower(targetAssignment.companyId ?? targetAssignment.company_id)
  const adminCompanies = Array.isArray(attendanceAdminCompanyIds)
    ? attendanceAdminCompanyIds.map(normLower)
    : []

  const isSup = isSupervisorForScope({
    callerUsername,
    callerEmployeeId,
    targetAssignment,
    callerActiveAssignments,
  })
  const isAdmin = Boolean(targetCompanyId && adminCompanies.includes(targetCompanyId))
  const isOp = isOperatorForScope({
    callerEmployeeId,
    targetAssignment,
    callerActiveAssignments,
  })

  const recordedBy = String(callerUsername || '').trim()

  // Reconciliation C #3: Deterministic precedence supervisor_entry > admin_reconciliation > operator_proposal
  if (isSup) {
    return {
      allowed: true,
      attendanceMethod: 'traditional',
      attendanceSource: 'supervisor_entry',
      verificationLevel: 'manual_recorded',
      reviewStatus: 'recorded_by_authority',
      recordedBy,
      revisionNo: 1,
      createSubmittedApproval: false,
    }
  }

  if (isAdmin) {
    return {
      allowed: true,
      attendanceMethod: 'traditional',
      attendanceSource: 'admin_reconciliation',
      verificationLevel: 'manual_recorded',
      reviewStatus: 'recorded_by_authority',
      recordedBy,
      revisionNo: 1,
      createSubmittedApproval: false,
    }
  }

  if (isOp) {
    return {
      allowed: true,
      attendanceMethod: 'traditional',
      attendanceSource: 'operator_proposal',
      verificationLevel: 'manual_recorded',
      reviewStatus: 'pending',
      recordedBy,
      revisionNo: 1,
      createSubmittedApproval: true,
    }
  }

  return {
    allowed: false,
    status: 403,
    code: 'TENANT_ACCESS_DENIED',
    error: 'Anda tidak memiliki otoritas pencatatan tradisional untuk proyek/tenant ini.',
  }
}

const REVIEW_ALLOWED_FIELD_SET = new Set(['attendanceId', 'decision', 'reason'])
const REOPEN_ALLOWED_FIELD_SET = new Set(['attendanceId', 'reason'])

function findDisallowedPayloadField(payload, allowedSet) {
  for (const key of Object.keys(payload)) {
    if (!allowedSet.has(key) && payload[key] !== undefined) {
      return key
    }
  }
  return null
}

/**
 * Validates POST /api/v1/field/attendances/review payload (strict single-item allowlist).
 * Rejects batch shapes and attendance data/classification mutation fields with 400 VALIDATION_ERROR.
 */
export function validateReviewPayload(payload) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    hasOwn(payload, 'items') ||
    hasOwn(payload, 'attendanceIds') ||
    hasOwn(payload, 'reviews')
  ) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Endpoint review Gate 3.2 hanya mendukung payload single-item { attendanceId, decision, reason? }.',
    }
  }

  const disallowedField = findDisallowedPayloadField(payload, REVIEW_ALLOWED_FIELD_SET)
  if (disallowedField) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: `Field '${disallowedField}' tidak diizinkan pada payload review.`,
    }
  }

  const attendanceId = typeof payload.attendanceId === 'string' ? payload.attendanceId.trim() : ''
  if (!isValidUuid(attendanceId)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'attendanceId wajib berupa UUID valid.' }
  }

  const cleanDecision = normLower(payload.decision)
  if (cleanDecision !== 'approved' && cleanDecision !== 'rejected') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: "decision harus bernilai 'approved' atau 'rejected'.",
    }
  }

  if (payload.reason !== undefined && payload.reason !== null && typeof payload.reason !== 'string') {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'reason harus berupa string.' }
  }

  const cleanReason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (cleanDecision === 'rejected' && !cleanReason) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Alasan penolakan (reason) wajib diisi saat menolak absensi.',
    }
  }

  return {
    ok: true,
    attendanceId,
    decision: cleanDecision,
    reason: cleanReason,
  }
}

/**
 * Validates POST /api/v1/field/attendances/reopen payload (strict single-item allowlist).
 * Rejects attendance data/classification mutation fields with 400 VALIDATION_ERROR.
 */
export function validateReopenPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Body JSON tidak valid.' }
  }

  const disallowedField = findDisallowedPayloadField(payload, REOPEN_ALLOWED_FIELD_SET)
  if (disallowedField) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: `Field '${disallowedField}' tidak diizinkan pada payload reopen.`,
    }
  }

  const attendanceId = typeof payload.attendanceId === 'string' ? payload.attendanceId.trim() : ''
  if (!isValidUuid(attendanceId)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'attendanceId wajib berupa UUID valid.' }
  }

  if (payload.reason !== undefined && payload.reason !== null && typeof payload.reason !== 'string') {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'reason harus berupa string.' }
  }

  const cleanReason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!cleanReason) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Alasan (reason) wajib diisi untuk review_reopen.',
    }
  }

  return {
    ok: true,
    attendanceId,
    reason: cleanReason,
  }
}

// ---------------------------------------------------------------------------
// 7. Review Authorization (Section 5.2, 6.2, 6.3, Revisi A & Recon D)
// ---------------------------------------------------------------------------

/**
 * Evaluates POST /api/v1/field/attendances/review (single-item in Gate 3.2).
 * - Anti-enumeration: not-found or out-of-scope returns uniform 403 TENANT_ACCESS_DENIED.
 * - Offline attendance ('field_pwa_offline_sync'): Supervisor project ONLY (Admin/HR -> 403 OFFLINE_REVIEW_SUPERVISOR_ONLY).
 * - Operator proposal ('operator_proposal'): default fail-closed against Admin/HR (OOD-3.2-1).
 * - Extended Dual Self-Approval Guard: checks employee_id, recorded_by, proposalOwnerUsername,
 *   AND actors who performed data_correction in the active review_reopen cycle.
 */
export function evaluateAttendanceReviewAuth({
  callerUsername,
  callerEmployeeId,
  attendance,
  targetAssignment,
  callerActiveAssignments,
  attendanceAdminCompanyIds,
  decision,
  reason = '',
  proposalOwnerUsername = null,
  activeReopenCorrectionActors = [],
  allowAdminProposalReview = false,
} = {}) {
  if (!attendance || typeof attendance !== 'object') {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
    }
  }

  const companyId = normLower(attendance.companyId ?? attendance.company_id)
  const adminCompanies = Array.isArray(attendanceAdminCompanyIds)
    ? attendanceAdminCompanyIds.map(normLower)
    : []

  const isSup = isSupervisorForScope({
    callerUsername,
    callerEmployeeId,
    targetAssignment: targetAssignment || {
      projectId: attendance.projectId ?? attendance.project_id,
      companyId,
      supervisorUsername: attendance.supervisorUsername ?? attendance.supervisor_username,
      status: 'active',
    },
    callerActiveAssignments,
  })
  const isAdmin = Boolean(companyId && adminCompanies.includes(companyId))

  if (!isSup && !isAdmin) {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
    }
  }

  const currentStatus = normLower(attendance.reviewStatus ?? attendance.review_status)
  if (currentStatus !== 'pending') {
    return {
      allowed: false,
      status: 409,
      code: 'INVALID_REVIEW_STATE',
      error: `Absensi dengan status '${currentStatus}' tidak dapat direview.`,
    }
  }

  const source = normLower(attendance.attendanceSource ?? attendance.attendance_source)
  if (source === 'field_pwa_offline_sync') {
    // Revisi A: Offline review is strictly Supervisor project ONLY (zero Admin/HR fallback)
    if (!isSup) {
      return {
        allowed: false,
        status: 403,
        code: 'OFFLINE_REVIEW_SUPERVISOR_ONLY',
        error: 'Review absensi offline hanya boleh dilakukan oleh Supervisor proyek terkait.',
      }
    }
  } else if (source === 'operator_proposal') {
    // OOD-3.2-1: default fail-closed against Admin/HR until Owner decides
    if (!isSup && !(isAdmin && allowAdminProposalReview === true)) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Anda tidak memiliki otoritas untuk mereview proposal operator ini.',
      }
    }
  } else {
    return {
      allowed: false,
      status: 409,
      code: 'INVALID_REVIEW_STATE',
      error: `Sumber absensi '${source}' tidak termasuk jalur review.`,
    }
  }

  // Extended Dual Self-Approval Guard (Reconciliation D #2)
  const cleanCaller = normLower(callerUsername)
  const callerEmp = callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
  const attEmp = Number(attendance.employeeId ?? attendance.employee_id)
  const recordedBy = normLower(attendance.recordedBy ?? attendance.recorded_by)
  const proposalOwner = normLower(proposalOwnerUsername)
  const correctionActors = new Set(
    (Array.isArray(activeReopenCorrectionActors) ? activeReopenCorrectionActors : [])
      .map(normLower)
      .filter(Boolean)
  )

  if (
    (Number.isFinite(callerEmp) && Number.isFinite(attEmp) && callerEmp === attEmp) ||
    (cleanCaller && recordedBy && cleanCaller === recordedBy) ||
    (cleanCaller && proposalOwner && cleanCaller === proposalOwner) ||
    (cleanCaller && correctionActors.has(cleanCaller))
  ) {
    return {
      allowed: false,
      status: 403,
      code: 'SELF_APPROVAL_FORBIDDEN',
      error: 'Self-approval dilarang: Anda tidak dapat mereview absensi milik sendiri, yang Anda catat, atau yang Anda koreksi pada siklus reopen aktif.',
    }
  }

  const cleanDecision = normLower(decision)
  if (cleanDecision !== 'approved' && cleanDecision !== 'rejected') {
    return {
      allowed: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: "decision harus bernilai 'approved' atau 'rejected'.",
    }
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : ''
  if (cleanDecision === 'rejected' && !cleanReason) {
    return {
      allowed: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Alasan penolakan (reason) wajib diisi saat menolak absensi.',
    }
  }

  return {
    allowed: true,
    nextReviewStatus: cleanDecision,
    approvalAction: cleanDecision,
    reason: cleanReason || null,
    changePayload: null,
  }
}

// ---------------------------------------------------------------------------
// 8. Reopen Authorization (Section 5.2, 6.3 — Separated from Self-Approval)
// ---------------------------------------------------------------------------

export function evaluateAttendanceReopenAuth({
  callerUsername,
  callerEmployeeId,
  attendance,
  targetAssignment,
  callerActiveAssignments,
  attendanceMemberCompanyIds,
  attendanceAdminCompanyIds,
  reason = '',
} = {}) {
  if (!attendance || typeof attendance !== 'object') {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
    }
  }

  const companyId = normLower(attendance.companyId ?? attendance.company_id)
  const adminCompanies = Array.isArray(attendanceAdminCompanyIds)
    ? attendanceAdminCompanyIds.map(normLower)
    : []

  if (!companyId || !adminCompanies.includes(companyId)) {
    const memberCompanies = Array.isArray(attendanceMemberCompanyIds)
      ? attendanceMemberCompanyIds.map(normLower)
      : []
    const effectiveTargetAsn = targetAssignment || {
      projectId: attendance.projectId ?? attendance.project_id,
      companyId,
      supervisorUsername: attendance.supervisorUsername ?? attendance.supervisor_username,
      status: 'active',
    }
    const isMember = Boolean(companyId && memberCompanies.includes(companyId))
    const isSup = isSupervisorForScope({
      callerUsername,
      callerEmployeeId,
      targetAssignment: effectiveTargetAsn,
      callerActiveAssignments,
    })
    const isOp = isOperatorForScope({
      callerEmployeeId,
      targetAssignment: effectiveTargetAsn,
      callerActiveAssignments,
    })
    const callerEmp =
      callerEmployeeId !== null && callerEmployeeId !== undefined ? Number(callerEmployeeId) : NaN
    const attEmp = Number(attendance.employeeId ?? attendance.employee_id)
    const activeAsnList = Array.isArray(callerActiveAssignments) ? callerActiveAssignments : []
    const hasCompanyBoundAssignment = Boolean(
      companyId &&
        activeAsnList.some(
          (a) =>
            a &&
            normLower(a.status ?? 'active') === 'active' &&
            normLower(a.companyId ?? a.company_id) === companyId
        )
    )
    const isOwnInScope =
      Number.isFinite(callerEmp) &&
      Number.isFinite(attEmp) &&
      callerEmp === attEmp &&
      hasCompanyBoundAssignment

    if (!isMember && !isSup && !isOp && !isOwnInScope) {
      return {
        allowed: false,
        status: 403,
        code: 'TENANT_ACCESS_DENIED',
        error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
      }
    }

    return {
      allowed: false,
      status: 403,
      code: 'REOPEN_ADMIN_ONLY',
      error: 'Hanya Admin/HR tenant terverifikasi yang berwenang melakukan review_reopen.',
    }
  }

  const currentStatus = normLower(attendance.reviewStatus ?? attendance.review_status)
  if (currentStatus !== 'approved' && currentStatus !== 'rejected') {
    return {
      allowed: false,
      status: 409,
      code: 'INVALID_REOPEN_STATE',
      error: `Status '${currentStatus}' tidak dapat di-reopen (hanya 'approved' atau 'rejected').`,
    }
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : ''
  if (!cleanReason) {
    return {
      allowed: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Alasan (reason) wajib diisi untuk review_reopen.',
    }
  }

  const currentRevision = Number(attendance.revisionNo ?? attendance.revision_no ?? 1)
  return {
    allowed: true,
    nextReviewStatus: 'pending',
    nextRevisionNo: currentRevision + 1,
    approvalAction: 'revised',
    reason: cleanReason,
    changePayload: {
      operation: 'review_reopen',
      previousStatus: currentStatus,
      newStatus: 'pending',
      reason: cleanReason,
    },
  }
}

// ---------------------------------------------------------------------------
// 9. Correction & Resubmission (Section 10.1–10.6, OOD-3.2-2 LOCKED, Recon C & D)
// ---------------------------------------------------------------------------

export function evaluateAttendanceCorrectionAuth({
  mode,
  callerUsername,
  callerEmployeeId,
  attendance,
  targetAssignment,
  callerActiveAssignments,
  attendanceAdminCompanyIds,
  hasActiveReopenCycle = false,
} = {}) {
  if (!attendance || typeof attendance !== 'object') {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
    }
  }

  const companyId = normLower(attendance.companyId ?? attendance.company_id)
  const adminCompanies = Array.isArray(attendanceAdminCompanyIds)
    ? attendanceAdminCompanyIds.map(normLower)
    : []
  const effectiveTargetAsn = targetAssignment || {
    projectId: attendance.projectId ?? attendance.project_id,
    companyId,
    supervisorUsername: attendance.supervisorUsername ?? attendance.supervisor_username,
    status: 'active',
  }

  const isSup = isSupervisorForScope({
    callerUsername,
    callerEmployeeId,
    targetAssignment: effectiveTargetAsn,
    callerActiveAssignments,
  })
  const isAdmin = Boolean(companyId && adminCompanies.includes(companyId))
  const isOp = isOperatorForScope({
    callerEmployeeId,
    targetAssignment: effectiveTargetAsn,
    callerActiveAssignments,
  })

  // Anti-enumeration gate MUST precede state checks (recorded_direct / legacy_recorded)
  if (!isSup && !isAdmin && !isOp) {
    return {
      allowed: false,
      status: 403,
      code: 'TENANT_ACCESS_DENIED',
      error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
    }
  }

  const currentStatus = normLower(attendance.reviewStatus ?? attendance.review_status)
  if (currentStatus === 'recorded_direct' || currentStatus === 'legacy_recorded') {
    return {
      allowed: false,
      status: 409,
      code: 'UNSUPPORTED_CORRECTION_STATE',
      error: `Status '${currentStatus}' berada di luar cakupan koreksi Gate 3.2.`,
    }
  }

  const cleanMode = normLower(mode)
  const currentRevision = Number(attendance.revisionNo ?? attendance.revision_no ?? 1)

  if (cleanMode === 'operator_resubmit') {
    const source = normLower(attendance.attendanceSource ?? attendance.attendance_source)
    if (source !== 'operator_proposal' || currentStatus !== 'rejected') {
      return {
        allowed: false,
        status: 409,
        code: 'UNSUPPORTED_CORRECTION_STATE',
        error: "Resubmission hanya diizinkan untuk 'operator_proposal' berstatus 'rejected'.",
      }
    }
    const cleanCaller = normLower(callerUsername)
    const recordedBy = normLower(attendance.recordedBy ?? attendance.recorded_by)
    if (!isOp || !cleanCaller || cleanCaller !== recordedBy) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Hanya Operator Komputer pemilik proposal yang boleh melakukan resubmit.',
      }
    }
    return {
      allowed: true,
      actorScope: 'operator_proposal_owner',
      operation: 'operator_resubmit',
      nextReviewStatus: 'pending',
      nextRevisionNo: currentRevision + 1,
      approvalAction: 'revised',
    }
  }

  if (cleanMode === 'data_correction') {
    if (currentStatus === 'recorded_by_authority') {
      if (isSup) {
        return {
          allowed: true,
          actorScope: 'supervisor_project',
          operation: 'data_correction',
          nextReviewStatus: 'recorded_by_authority',
          nextRevisionNo: currentRevision + 1,
          approvalAction: 'revised',
        }
      }
      if (isAdmin) {
        return {
          allowed: false,
          status: 403,
          code: 'ADMIN_CORRECTION_REQUIRES_REOPEN',
          error: 'Admin/HR dilarang langsung mengoreksi recorded_by_authority tanpa siklus review_reopen yang sah.',
        }
      }
      return {
        allowed: false,
        status: 403,
        code: 'TENANT_ACCESS_DENIED',
        error: 'Anda tidak memiliki otoritas koreksi untuk data absensi ini.',
      }
    }

    if (currentStatus === 'pending') {
      if (isAdmin) {
        if (hasActiveReopenCycle !== true) {
          return {
            allowed: false,
            status: 403,
            code: 'ADMIN_CORRECTION_REQUIRES_REOPEN',
            error: 'Admin/HR hanya boleh melakukan data_correction di dalam siklus review_reopen yang aktif.',
          }
        }
        return {
          allowed: true,
          actorScope: 'admin_reopen_cycle',
          operation: 'data_correction',
          nextReviewStatus: 'pending',
          nextRevisionNo: currentRevision + 1,
          approvalAction: 'revised',
        }
      }
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Hanya Admin/HR tenant pada siklus review_reopen aktif yang boleh mengoreksi record pending.',
      }
    }

    return {
      allowed: false,
      status: 409,
      code: 'UNSUPPORTED_CORRECTION_STATE',
      error: `Status '${currentStatus}' tidak mengizinkan data_correction.`,
    }
  }

  return {
    allowed: false,
    status: 400,
    code: 'VALIDATION_ERROR',
    error: "mode koreksi harus 'data_correction' atau 'operator_resubmit'.",
  }
}

/**
 * Validates correction/resubmit payload (OOD-3.2-2 LOCKED Option A, Recon C overnight rule, Recon D expectedRevisionNo & skew).
 */
export function validateCorrectionPayload({
  payload,
  existingAttendance,
  pairedAttendance = null,
  projectTimezone = 'Asia/Jakarta',
  assignmentStartDate = null,
  assignmentEndDate = null,
  nowMs = Date.now(),
} = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Payload koreksi tidak valid.' }
  }

  // 1) Strictly reject immutable identity/integrity fields
  for (const key of Object.keys(payload)) {
    if (IMMUTABLE_FIELD_SET.has(key) && payload[key] !== undefined) {
      return {
        ok: false,
        status: 400,
        code: 'IMMUTABLE_FIELD_FORBIDDEN',
        error: `Field '${key}' bersifat immutable dan dilarang diubah melalui koreksi.`,
      }
    }
  }

  const cleanReason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!cleanReason) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Alasan koreksi (reason) wajib diisi.',
    }
  }

  // 2) Optimistic concurrency check (expectedRevisionNo, Recon D #3)
  const existingRev = Number(existingAttendance.revisionNo ?? existingAttendance.revision_no ?? 1)
  if (hasOwn(payload, 'expectedRevisionNo') && payload.expectedRevisionNo !== undefined) {
    const exp = Number(payload.expectedRevisionNo)
    if (!Number.isInteger(exp) || exp < 1) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'expectedRevisionNo harus berupa integer >= 1.',
      }
    }
    if (exp !== existingRev) {
      return {
        ok: false,
        status: 409,
        code: 'STALE_REVISION_CONFLICT',
        error: `Konflik revisi: expectedRevisionNo (${exp}) tidak cocok dengan revisi terbaru (${existingRev}).`,
      }
    }
  }

  const hasNewTs = hasOwn(payload, 'clientTimestamp') && payload.clientTimestamp !== undefined
  const hasNewRef = hasOwn(payload, 'sourceReference') && payload.sourceReference !== undefined

  const oldTsIso = new Date(existingAttendance.clientTimestamp ?? existingAttendance.client_timestamp).toISOString()
  const oldRef = existingAttendance.sourceReference ?? existingAttendance.source_reference ?? null

  let nextTsIso = oldTsIso
  let nextRef = oldRef
  const changedFields = []

  if (hasNewRef) {
    const trimmedRef = typeof payload.sourceReference === 'string' ? payload.sourceReference.trim() : ''
    if (!trimmedRef) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'sourceReference tidak boleh kosong.',
      }
    }
    if (trimmedRef !== oldRef) {
      nextRef = trimmedRef
      changedFields.push('sourceReference')
    }
  }

  if (hasNewTs) {
    const tz = normalizeProjectTimezone(projectTimezone)
    const tsCheck = validateTimestampWithinGuards({
      clientTimestamp: payload.clientTimestamp,
      nowMs,
      projectTimezone: tz,
    })
    if (!tsCheck.ok) return tsCheck

    const newTsMs = tsCheck.clientTsMs
    const attType = normLower(existingAttendance.attendanceType ?? existingAttendance.attendance_type)
    const existingWorkDate = formatPgDateYmd(existingAttendance.workDate ?? existingAttendance.work_date)

    // Reconciliation C #1: Overnight-safe date boundary validation per attendance_type
    if (attType === 'check_in') {
      const newWorkDate = getLocalDateInTimezone(new Date(newTsMs), tz)
      if (newWorkDate !== existingWorkDate) {
        return {
          ok: false,
          status: 422,
          code: 'WORK_DATE_CHANGE_NOT_ALLOWED',
          error: 'Koreksi clientTimestamp check_in tidak boleh mengubah work_date.',
        }
      }
      if (pairedAttendance) {
        const pairedOutMs = Date.parse(
          String(pairedAttendance.clientTimestamp ?? pairedAttendance.client_timestamp)
        )
        if (pairedOutMs <= newTsMs) {
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_ERROR',
            error: 'Waktu check_in tidak boleh sama dengan atau melampaui waktu check_out pasangan.',
          }
        }
        if (pairedOutMs - newTsMs > FIELD_OPEN_CHECKIN_MAX_HOURS * 3600 * 1000) {
          return {
            ok: false,
            status: 422,
            code: 'INVALID_PAIRED_CHECK_IN',
            error: `Selisih waktu check_in dan check_out tidak boleh melebihi ${FIELD_OPEN_CHECKIN_MAX_HOURS} jam.`,
          }
        }
      }
    } else if (attType === 'check_out') {
      // work_date continues inheriting ci.work_date; check_out local date must not shift
      const existingLocalOutDate = getLocalDateInTimezone(new Date(oldTsIso), tz)
      const newLocalOutDate = getLocalDateInTimezone(new Date(newTsMs), tz)
      if (newLocalOutDate !== existingLocalOutDate) {
        return {
          ok: false,
          status: 422,
          code: 'WORK_DATE_CHANGE_NOT_ALLOWED',
          error: 'Koreksi clientTimestamp check_out tidak boleh menggeser tanggal lokal check_out.',
        }
      }
      if (pairedAttendance) {
        const pairedInMs = Date.parse(
          String(pairedAttendance.clientTimestamp ?? pairedAttendance.client_timestamp)
        )
        if (newTsMs <= pairedInMs) {
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_ERROR',
            error: 'Waktu check_out harus lebih besar dari waktu check_in pasangan.',
          }
        }
        if (newTsMs - pairedInMs > FIELD_OPEN_CHECKIN_MAX_HOURS * 3600 * 1000) {
          return {
            ok: false,
            status: 422,
            code: 'INVALID_PAIRED_CHECK_IN',
            error: `Selisih waktu check_in dan check_out tidak boleh melebihi ${FIELD_OPEN_CHECKIN_MAX_HOURS} jam.`,
          }
        }
      }
    }

    if (assignmentStartDate && assignmentEndDate) {
      if (!isWorkDateWithinAssignmentRange(existingWorkDate, assignmentStartDate, assignmentEndDate)) {
        return {
          ok: false,
          status: 422,
          code: 'ASSIGNMENT_DATE_OUT_OF_RANGE',
          error: 'Tanggal kerja berada di luar rentang aktif penugasan proyek.',
        }
      }
    }

    if (tsCheck.clientTsIso !== oldTsIso) {
      nextTsIso = tsCheck.clientTsIso
      changedFields.push('clientTimestamp')
    }
  }

  if (changedFields.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'NO_EFFECTIVE_CHANGE',
      error: 'Tidak ada perubahan efektif pada clientTimestamp maupun sourceReference.',
    }
  }

  return {
    ok: true,
    reason: cleanReason,
    changedFields,
    before: { clientTimestamp: oldTsIso, sourceReference: oldRef },
    after: { clientTimestamp: nextTsIso, sourceReference: nextRef },
  }
}

// ---------------------------------------------------------------------------
// 10. Pairing Pure Validator & Derived Warnings (Section 8.3 & 8.5)
// ---------------------------------------------------------------------------

export function validatePairingCandidate({
  pairedCheckInId = null,
  isExplicit = false,
  checkInRow = null,
  checkOutClientTimestamp,
  maxHours = FIELD_OPEN_CHECKIN_MAX_HOURS,
} = {}) {
  if (isExplicit) {
    if (!isValidUuid(String(pairedCheckInId || '').trim())) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'pairedCheckInId harus berupa UUID valid.',
      }
    }
  }

  if (!checkInRow || typeof checkInRow !== 'object') {
    return {
      ok: false,
      status: 422,
      code: isExplicit ? 'INVALID_PAIRED_CHECK_IN' : 'NO_OPEN_CHECK_IN',
      error: isExplicit
        ? 'Referensi check-in pasangan tidak valid.'
        : 'Tidak ditemukan check-in terbuka yang valid untuk dipasangkan dengan check-out ini.',
    }
  }

  const checkInMs = Date.parse(String(checkInRow.clientTimestamp ?? checkInRow.client_timestamp))
  const checkOutMs = Date.parse(String(checkOutClientTimestamp || ''))
  if (!Number.isFinite(checkInMs) || !Number.isFinite(checkOutMs)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Format timestamp pasangan tidak valid.',
    }
  }

  if (checkOutMs <= checkInMs) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Waktu check-out harus lebih besar dari waktu check-in pasangan.',
    }
  }

  if (checkOutMs - checkInMs > maxHours * 3600 * 1000) {
    return {
      ok: false,
      status: 422,
      code: 'INVALID_PAIRED_CHECK_IN',
      error: `Jendela pairing maksimal ${maxHours} jam terlampaui.`,
    }
  }

  // Owner Locked Decision: pending and rejected check-in rows ARE allowed for pairing
  const ciStatus = normLower(checkInRow.reviewStatus ?? checkInRow.review_status)
  const inheritedWorkDate = formatPgDateYmd(checkInRow.workDate ?? checkInRow.work_date)
  const { pairedCheckInRejected, derivedWarnings } = evaluateAttendanceDerivedWarnings({
    attendanceType: 'check_out',
    pairedCheckInReviewStatus: ciStatus,
  })

  return {
    ok: true,
    inheritedWorkDate,
    pairedCheckInRejected,
    derivedWarnings,
  }
}

export function evaluateAttendanceDerivedWarnings({
  attendanceType,
  pairedCheckInReviewStatus = null,
} = {}) {
  const isCheckOut = normLower(attendanceType) === 'check_out'
  const pairedCheckInRejected = isCheckOut && normLower(pairedCheckInReviewStatus) === 'rejected'
  return {
    pairedCheckInRejected,
    derivedWarnings: pairedCheckInRejected ? ['PAIRED_CHECK_IN_REJECTED'] : [],
  }
}

// ---------------------------------------------------------------------------
// 11. Dashboard Summary Breakdown Mapper (Section 11.1–11.2, Revisi G)
// ---------------------------------------------------------------------------

/**
 * Maps raw attendance rows or SQL GROUP BY (attendance_type, review_status, count) rows
 * into backward-compatible legacy counts (checkIns/checkOuts) + structured attendanceBreakdown.
 * Owner Locked Decision D3: legacy_recorded is strictly separated from recognized metrics.
 */
export function buildAttendanceSummaryBreakdown(rows = []) {
  let checkIns = 0
  let checkOuts = 0

  const recognized = { total: 0, checkIns: 0, checkOuts: 0 }
  const pending = { total: 0, checkIns: 0, checkOuts: 0 }
  const rejected = { total: 0, checkIns: 0, checkOuts: 0 }
  const legacy = { total: 0, checkIns: 0, checkOuts: 0 }

  const byReviewStatus = {
    recorded_direct: 0,
    recorded_by_authority: 0,
    auto_verified: 0,
    approved: 0,
    pending: 0,
    rejected: 0,
    legacy_recorded: 0,
  }

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    const type = normLower(row.attendanceType ?? row.attendance_type)
    const status = normLower(row.reviewStatus ?? row.review_status)
    const n = row.count !== undefined ? Number(row.count) : 1
    if (!Number.isFinite(n) || n <= 0) continue

    const isIn = type === 'check_in'
    const isOut = type === 'check_out'
    if (isIn) checkIns += n
    if (isOut) checkOuts += n

    if (hasOwn(byReviewStatus, status)) {
      byReviewStatus[status] += n
    }

    let bucket = null
    if (RECOGNIZED_STATUS_SET.has(status)) {
      bucket = recognized
    } else if (status === 'pending') {
      bucket = pending
    } else if (status === 'rejected') {
      bucket = rejected
    } else if (status === 'legacy_recorded') {
      bucket = legacy
    }

    if (bucket) {
      bucket.total += n
      if (isIn) bucket.checkIns += n
      if (isOut) bucket.checkOuts += n
    }
  }

  return {
    checkIns,
    checkOuts,
    attendanceBreakdown: {
      recognized,
      pending,
      rejected,
      legacy,
      byReviewStatus,
    },
  }
}
