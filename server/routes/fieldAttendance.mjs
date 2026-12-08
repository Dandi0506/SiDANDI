// SiDANDI Attendance — Gate 3.2B Sub-Router (Recording, Server-Side Pairing & Offline Sync Batch)
// Authoritative Blueprint: docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md (Final Reconciliation D)
// All business rules, RBAC, and validation delegate to server/attendanceContract.mjs.
import crypto from 'node:crypto'
import {
  computeCanonicalPayloadHash,
  computeDistanceMeters,
  FIELD_OPEN_CHECKIN_MAX_HOURS,
  formatPgDateYmd,
  isFieldOperatorRole,
  isValidDateYmd,
  isValidUuid,
  normalizeProjectTimezone,
} from '../fieldLogic.mjs'
import {
  matchFaceDescriptor,
  validateFaceDescriptor,
} from '../biometricFace.mjs'
import {
  ATTENDANCE_METHODS,
  ATTENDANCE_SOURCES,
  buildAttendanceSummaryBreakdown,
  deriveAttendanceTenantScope,
  evaluateAttendanceCorrectionAuth,
  evaluateAttendanceDerivedWarnings,
  evaluateAttendanceReopenAuth,
  evaluateAttendanceReviewAuth,
  evaluateTraditionalRecordAuth,
  REVIEW_STATUSES,
  validateCorrectionPayload,
  validatePairingCandidate,
  validateRecordingPayload,
  validateReopenPayload,
  validateReviewPayload,
  validateTimestampWithinGuards,
} from '../attendanceContract.mjs'

const VALID_GPS_STATUSES = ['ok', 'denied', 'unavailable', 'low_accuracy']
const TRANSIENT_PG_CODES = new Set(['40P01', '55P03', '40001'])

function normalizeRowDates(row) {
  if (!row || typeof row !== 'object') return row
  const out = { ...row }
  if ('work_date' in out && out.work_date) out.work_date = formatPgDateYmd(out.work_date)
  if ('start_date' in out && out.start_date) out.start_date = formatPgDateYmd(out.start_date)
  if ('end_date' in out && out.end_date) out.end_date = formatPgDateYmd(out.end_date)
  return out
}

function sendFieldError(sendJson, res, status, code, message, extra = {}) {
  sendJson(res, status, { ok: false, code, error: message, ...extra })
}

function hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
}

/**
 * Direct tenant membership & JIT elevation loader for attendance endpoints (Section 5.3.3).
 * - Queries account_companies and role_elevation_requests directly.
 * - Fails closed ('unverified_historical') when schema has no provenance column.
 * - Returns 503 SERVICE_UNAVAILABLE when dbPool is inactive or query fails.
 */
export async function resolveAttendanceTenantScope(dbPool, username, { nowMs = Date.now() } = {}) {
  if (!dbPool) {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).',
    }
  }

  try {
    const [memRes, elevRes] = await Promise.all([
      dbPool.query(
        `select ac.company_id, ac.role, ac.created_at, ac.provenance_status
           from account_companies ac
           join companies c on c.id = ac.company_id and c.is_active = true
          where lower(ac.username) = lower($1)
            and ac.role in ('admin', 'user')`,
        [username]
      ),
      dbPool.query(
        `select company_id, max(elevated_until) as elevated_until
           from role_elevation_requests
          where lower(username) = lower($1)
            and status = 'approved'
            and elevated_until > now()
          group by company_id`,
        [username]
      ),
    ])

    const membershipRows = (memRes?.rows || []).map((r) => ({
      company_id: r.company_id,
      role: r.role,
      created_at: r.created_at,
      // Fail-closed: db/001..012 has no provenance column; unverified rows default to 'unverified_historical'
      provenanceStatus: r.provenanceStatus ?? r.provenance_status ?? 'unverified_historical',
    }))

    const activeElevations = (elevRes?.rows || []).map((r) => ({
      company_id: r.company_id,
      elevated_until: r.elevated_until,
      status: 'approved',
    }))

    const scope = deriveAttendanceTenantScope({
      membershipRows,
      activeElevations,
      nowMs,
    })

    return { ok: true, ...scope }
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Gagal memverifikasi keanggotaan tenant dari database.',
    }
  }
}

/** Global idempotency check via sync_logs without cross-user disclosure (Section 7.1). */
async function checkGlobalIdempotency(client, clientEventId, username, payloadHash) {
  const { rows } = await client.query(
    `select client_event_id, username, entity_type, target_entity_id, payload_hash, status
       from sync_logs
      where client_event_id = $1
      limit 1`,
    [clientEventId]
  )
  if (rows.length === 0) return { state: 'new' }
  const existing = rows[0]
  if (String(existing.username || '').toLowerCase() !== String(username || '').toLowerCase()) {
    return { state: 'cross_user_conflict' }
  }
  if (existing.payload_hash !== payloadHash) {
    return { state: 'payload_mismatch', existing }
  }
  return { state: 'duplicate', existing }
}

/**
 * Atomic server-side pairing resolution inside an open transaction (Section 8.3–8.5).
 * - All 6 scope predicates are applied BEFORE FOR UPDATE OF ci.
 * - Already-paired check runs as a SEPARATE statement AFTER lock acquisition.
 */
async function resolveAndLockPairedCheckIn(client, {
  explicitPairedCheckInId,
  assignment,
  targetEmployeeId,
  clientTsMs,
  clientTsIso,
}) {
  const isExplicit = Boolean(explicitPairedCheckInId)
  let checkInRow = null

  if (isExplicit) {
    const { rows: ciRows } = await client.query(
      `select ci.id, ci.work_date, ci.client_timestamp, ci.review_status
         from attendances ci
         join project_assignments pa
           on pa.id = ci.assignment_id
          and pa.company_id = ci.company_id
          and pa.employee_id = ci.employee_id
        where ci.id = $1
          and ci.company_id = $2
          and ci.employee_id = $3
          and ci.assignment_id = $4
          and pa.project_id = $5
          and ci.attendance_type = 'check_in'
          for update of ci`,
      [
        explicitPairedCheckInId,
        assignment.company_id,
        targetEmployeeId,
        assignment.id,
        assignment.project_id,
      ]
    )
    checkInRow = ciRows[0] || null
  } else {
    const cutoffIso = new Date(
      clientTsMs - FIELD_OPEN_CHECKIN_MAX_HOURS * 3600 * 1000
    ).toISOString()
    const { rows: ciRows } = await client.query(
      `select ci.id, ci.work_date, ci.client_timestamp, ci.review_status
         from attendances ci
         join project_assignments pa
           on pa.id = ci.assignment_id
          and pa.company_id = ci.company_id
          and pa.employee_id = ci.employee_id
        where ci.company_id = $1
          and ci.employee_id = $2
          and ci.assignment_id = $3
          and pa.project_id = $4
          and ci.attendance_type = 'check_in'
          and ci.client_timestamp >= $5
          and ci.client_timestamp < $6
          and not exists (select 1 from attendances co where co.paired_check_in_id = ci.id)
        order by ci.client_timestamp desc
        limit 1
          for update of ci`,
      [
        assignment.company_id,
        targetEmployeeId,
        assignment.id,
        assignment.project_id,
        cutoffIso,
        clientTsIso,
      ]
    )
    checkInRow = ciRows[0] || null
  }

  // Pure pairing candidate validation (0-row anti-enumeration, timestamp order, 18h window, pending/rejected allowed)
  const pairCheck = validatePairingCandidate({
    pairedCheckInId: explicitPairedCheckInId,
    isExplicit,
    checkInRow,
    checkOutClientTimestamp: clientTsIso,
  })
  if (!pairCheck.ok) {
    return pairCheck
  }

  // Separate post-lock statement for already-paired verification (READ COMMITTED EvalPlanQual safety)
  const { rows: pairedRows } = await client.query(
    `select 1
       from attendances co
      where co.paired_check_in_id = $1
      limit 1`,
    [checkInRow.id]
  )
  if (pairedRows.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_ATTENDANCE',
      error: 'Check-in ini sudah memiliki pasangan check-out.',
    }
  }

  return {
    ok: true,
    pairedCheckInId: checkInRow.id,
    inheritedWorkDate: pairCheck.inheritedWorkDate,
  }
}

/**
 * Handles constraint-specific PostgreSQL 23505 and transient concurrency errors (Section 7.1).
 */
async function mapRecordingDbError(dbPool, err, { clientEventId, username, payloadHash }) {
  if (TRANSIENT_PG_CODES.has(String(err?.code || ''))) {
    return {
      ok: false,
      status: 503,
      statusText: 'error',
      code: 'TRANSIENT_DB_ERROR',
      error: 'Konflik konkurensi sementara pada database; silakan coba ulang.',
      retryable: true,
    }
  }

  if (err?.code === '23505') {
    const constraint = String(err?.constraint || '')
    if (
      constraint.includes('attendances_daily_type_uidx') ||
      constraint.includes('attendances_paired_check_in_uidx')
    ) {
      return {
        ok: false,
        status: 409,
        statusText: 'rejected',
        code: 'DUPLICATE_ATTENDANCE',
        error: 'Sesi absensi untuk tanggal kerja atau pasangan check-in ini sudah tercatat.',
        retryable: false,
      }
    }

    if (
      constraint.includes('attendances_client_event_id_key') ||
      constraint.includes('sync_logs_pkey')
    ) {
      const recheckClient = await dbPool.connect()
      try {
        const idem = await checkGlobalIdempotency(recheckClient, clientEventId, username, payloadHash)
        if (idem.state === 'duplicate') {
          const { rows: existingAtt } = await recheckClient.query(
            'select * from attendances where id = $1 limit 1',
            [idem.existing.target_entity_id]
          )
          return {
            ok: true,
            status: 200,
            statusText: 'duplicate',
            targetEntityId: idem.existing.target_entity_id,
            record: existingAtt[0] ? normalizeRowDates(existingAtt[0]) : null,
            retryable: false,
          }
        }
        if (idem.state === 'payload_mismatch') {
          return {
            ok: false,
            status: 409,
            statusText: 'conflict',
            code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
            error: 'clientEventId sudah digunakan dengan payload berbeda.',
            retryable: false,
          }
        }
      } finally {
        recheckClient.release()
      }
    }

    return {
      ok: false,
      status: 409,
      statusText: 'conflict',
      code: 'IDEMPOTENCY_CONFLICT',
      error: 'Data absensi duplikat.',
      retryable: false,
    }
  }

  throw err
}

/**
 * Sorts offline sync attendance events grouped by (employeeId, assignmentId)
 * in chronological order (clientTimestamp ASC, tie-breaker check_in before check_out).
 */
export function sortOfflineAttendanceEvents(indexedEvents, defaultEmployeeId) {
  return [...indexedEvents].sort((a, b) => {
    const empA = String(a.payload?.employeeId ?? defaultEmployeeId ?? '')
    const empB = String(b.payload?.employeeId ?? defaultEmployeeId ?? '')
    if (empA !== empB) return empA.localeCompare(empB)

    const asnA = String(a.payload?.assignmentId || '')
    const asnB = String(b.payload?.assignmentId || '')
    if (asnA !== asnB) return asnA.localeCompare(asnB)

    const tsA = Date.parse(String(a.payload?.clientTimestamp || ''))
    const tsB = Date.parse(String(b.payload?.clientTimestamp || ''))
    const safeA = Number.isFinite(tsA) ? tsA : Number.MAX_SAFE_INTEGER
    const safeB = Number.isFinite(tsB) ? tsB : Number.MAX_SAFE_INTEGER
    if (safeA !== safeB) return safeA - safeB

    const typeRank = (p) => {
      const t = String(p?.attendanceType || p?.type || '').trim().toLowerCase()
      if (t === 'check_in') return 0
      if (t === 'check_out') return 1
      return 2
    }
    const rA = typeRank(a.payload)
    const rB = typeRank(b.payload)
    if (rA !== rB) return rA - rB

    return a.originalIndex - b.originalIndex
  })
}

/**
 * Extracts actor_username values for data_correction events inside the latest active review_reopen cycle.
 * Input rows MUST already be sorted by (revision_no DESC, created_at DESC, id DESC).
 */
function extractActiveReopenCorrectionActors(approvalRows = []) {
  const actors = []
  let foundReopen = false
  for (const row of approvalRows) {
    const action = String(row?.action || '').trim().toLowerCase()
    const op = String(row?.change_payload?.operation || '').trim().toLowerCase()
    if (action === 'revised' && op === 'data_correction') {
      if (row.actor_username) actors.push(row.actor_username)
      continue
    }
    if (action === 'revised' && op === 'review_reopen') {
      foundReopen = true
      break
    }
    // Encountered approved / rejected / submitted before finding review_reopen -> no active reopen cycle
    break
  }
  return foundReopen ? actors : []
}

/** Handles transient concurrency errors for non-idempotent workflow endpoints (no auto-retry). */
function mapWorkflowTransientError(err) {
  if (TRANSIENT_PG_CODES.has(String(err?.code || ''))) {
    return {
      ok: false,
      status: 503,
      code: 'TRANSIENT_DB_ERROR',
      error: 'Konflik konkurensi sementara pada database; silakan coba ulang.',
    }
  }
  throw err
}

export function createFieldAttendanceRoutes({
  parseJsonBody,
  sendJson,
  processTimesheetUpsert,
}) {
  /**
   * Transactional attendance event processor for:
   * - POST /api/v1/field/attendances (isOfflineSync = false)
   * - POST /api/v1/field/sync/batch  (isOfflineSync = true)
   */
  async function processAttendanceEvent(
    dbPool,
    userCtx,
    body,
    deviceId = '',
    { isOfflineSync = false, nowMs = Date.now() } = {}
  ) {
    if (!userCtx?.employeeId) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Akun Anda belum dipetakan ke data pegawai lapangan (employee_id).',
        retryable: false,
      }
    }

    const clientEventId = String(body?.clientEventId || '').trim()
    const assignmentId = String(body?.assignmentId || '').trim()
    const attendanceType = String(body?.attendanceType || body?.type || '').trim().toLowerCase()
    const lat = body?.lat !== undefined && body?.lat !== null ? Number(body.lat) : null
    const lng = body?.lng !== undefined && body?.lng !== null ? Number(body.lng) : null
    const accuracyM = body?.accuracyM !== undefined && body?.accuracyM !== null ? Number(body.accuracyM) : null
    const rawGpsStatus = String(body?.gpsStatus || (lat !== null && lng !== null ? 'ok' : 'unavailable'))
      .trim()
      .toLowerCase()
    const gpsStatus = VALID_GPS_STATUSES.includes(rawGpsStatus) ? rawGpsStatus : 'unavailable'
    const mediaId = body?.mediaId || body?.photoMediaId ? String(body.mediaId || body.photoMediaId).trim() : null
    const photoBypassReason = body?.photoBypassReason ? String(body.photoBypassReason).trim().slice(0, 300) : ''
    const explicitPairedCheckInId = body?.pairedCheckInId ? String(body.pairedCheckInId).trim() : null
    const cleanDeviceId = String(body?.deviceId || deviceId || '').trim().slice(0, 80)

    if (!isValidUuid(clientEventId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'clientEventId wajib berupa UUID valid.', retryable: false }
    }
    if (!isValidUuid(assignmentId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'assignmentId wajib berupa UUID valid.', retryable: false }
    }
    if (attendanceType !== 'check_in' && attendanceType !== 'check_out') {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: "attendanceType harus 'check_in' atau 'check_out'.", retryable: false }
    }
    if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Koordinat lat tidak valid (-90..90).', retryable: false }
    }
    if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Koordinat lng tidak valid (-180..180).', retryable: false }
    }
    if (accuracyM !== null && (!Number.isFinite(accuracyM) || accuracyM < 0 || accuracyM > 100000)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Nilai accuracyM tidak valid (harus >= 0).', retryable: false }
    }
    if (mediaId && !isValidUuid(mediaId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'mediaId harus berupa UUID valid.', retryable: false }
    }
    if (explicitPairedCheckInId && !isValidUuid(explicitPairedCheckInId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'pairedCheckInId harus berupa UUID valid.', retryable: false }
    }

    // Pure contract & payload validation (photo is optional for online digital non-biometric & offline sync)
    const endpointKind = isOfflineSync ? 'offline_sync' : 'online'
    const hasLiveFace = !isOfflineSync && body?.faceDescriptor !== undefined && body?.faceDescriptor !== null
    let liveFaceDescriptor = null
    if (hasLiveFace) {
      if (body.livenessPassed !== true) {
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_ERROR',
          error: 'Pemeriksaan keaktifan wajah (liveness) belum lulus.',
          retryable: false,
        }
      }
      const descCheck = validateFaceDescriptor(body.faceDescriptor)
      if (!descCheck.ok) {
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_ERROR',
          error: descCheck.error,
          retryable: false,
        }
      }
      liveFaceDescriptor = descCheck.vector
    }
    const payloadCheck = validateRecordingPayload({
      endpointKind,
      payload: body,
      callerUsername: userCtx.username,
      callerEmployeeId: userCtx.employeeId,
      nowMs,
    })
    if (!payloadCheck.ok) {
      return { ...payloadCheck, retryable: false }
    }

    const { clientTsMs, clientTsIso, contract } = payloadCheck
    const payloadHash = computeCanonicalPayloadHash({
      endpointKind,
      assignmentId,
      attendanceType,
      clientTimestamp: clientTsIso,
      lat,
      lng,
      mediaId,
      photoBypassReason,
      pairedCheckInId: explicitPairedCheckInId,
    })

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      const idem = await checkGlobalIdempotency(client, clientEventId, userCtx.username, payloadHash)
      if (idem.state === 'cross_user_conflict') {
        await client.query('ROLLBACK')
        return { ok: false, status: 409, statusText: 'conflict', code: 'IDEMPOTENCY_CONFLICT', error: 'Konflik clientEventId.', retryable: false }
      }
      if (idem.state === 'payload_mismatch') {
        await client.query('ROLLBACK')
        return {
          ok: false,
          status: 409,
          statusText: 'conflict',
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          error: 'clientEventId sudah digunakan dengan payload berbeda.',
          retryable: false,
        }
      }
      if (idem.state === 'duplicate') {
        const { rows: existingAtt } = await client.query(
          'select * from attendances where id = $1 limit 1',
          [idem.existing.target_entity_id]
        )
        await client.query('COMMIT')
        return {
          ok: true,
          status: 200,
          statusText: 'duplicate',
          targetEntityId: idem.existing.target_entity_id,
          record: existingAtt[0] ? normalizeRowDates(existingAtt[0]) : null,
          retryable: false,
        }
      }

      const { rows: assignRows } = await client.query(
        `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.status,
                pa.start_date, pa.end_date,
                p.timezone, p.site_lat, p.site_lng, p.geofence_radius_m
           from project_assignments pa
           join projects p on p.id = pa.project_id
          where pa.id = $1 and pa.employee_id = $2
          limit 1`,
        [assignmentId, userCtx.employeeId]
      )
      const assignment = assignRows[0]
      if (!assignment) {
        await client.query('ROLLBACK')
        return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Penugasan tidak ditemukan atau bukan milik Anda.', retryable: false }
      }
      if (assignment.status !== 'active') {
        await client.query('ROLLBACK')
        return { ok: false, status: 422, code: 'ASSIGNMENT_INACTIVE', error: 'Penugasan proyek sudah tidak aktif.', retryable: false }
      }

      let photoR2Key = null
      const verificationFlags = []
      if (mediaId) {
        const { rows: mediaRows } = await client.query(
          `select id, r2_key, status, employee_id, company_id
             from field_media
            where id = $1
            limit 1`,
          [mediaId]
        )
        const media = mediaRows[0]
        if (!media || Number(media.employee_id) !== userCtx.employeeId || media.company_id !== assignment.company_id) {
          await client.query('ROLLBACK')
          return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Media foto tidak valid atau bukan milik Anda.', retryable: false }
        }
        if (media.status !== 'staged') {
          await client.query('ROLLBACK')
          return { ok: false, status: 409, code: 'MEDIA_ALREADY_USED', error: 'Media foto sudah digunakan pada catatan lain.', retryable: false }
        }
        photoR2Key = media.r2_key
      } else if (photoBypassReason) {
        verificationFlags.push('PHOTO_BYPASSED')
      }

      if (hasLiveFace && liveFaceDescriptor) {
        const { rows: bioRows } = await client.query(
          `select descriptor, model_version
             from employee_face_templates
            where employee_id = $1
              and revoked_at is null
            limit 1`,
          [userCtx.employeeId]
        )
        const storedTemplate = bioRows[0]
        if (!storedTemplate) {
          await client.query('ROLLBACK')
          return {
            ok: false,
            status: 409,
            code: 'BIOMETRIC_NOT_ENROLLED',
            error: 'Wajah Anda belum terdaftar untuk verifikasi biometrik. Daftar di Profil atau gunakan Foto Bukti Digital.',
            retryable: false,
          }
        }
        const storedCheck = validateFaceDescriptor(storedTemplate.descriptor)
        if (!storedCheck.ok) {
          await client.query('ROLLBACK')
          return {
            ok: false,
            status: 409,
            code: 'BIOMETRIC_NOT_ENROLLED',
            error: 'Data template wajah tidak valid. Silakan daftar ulang wajah di Profil.',
            retryable: false,
          }
        }
        const matchRes = matchFaceDescriptor(liveFaceDescriptor, storedCheck.vector)
        if (!matchRes.matched) {
          await client.query('ROLLBACK')
          return {
            ok: false,
            status: 403,
            code: 'BIOMETRIC_MISMATCH',
            error: `Verifikasi wajah tidak cocok dengan data terdaftar (jarak ${matchRes.distance ?? '-'} > batas ${matchRes.threshold}). Pastikan pencahayaan cukup dan coba ulang, atau gunakan Foto Bukti Digital.`,
            retryable: false,
          }
        }
        contract.attendanceMethod = 'biometric'
        contract.verificationLevel = 'biometric_verified'
        contract.reviewStatus = 'auto_verified'
        verificationFlags.push('BIOMETRIC_FACE_VERIFIED')
      }

      let distanceFromSiteM = null
      if (gpsStatus !== 'ok' || lat === null || lng === null) {
        verificationFlags.push('GPS_UNAVAILABLE')
      } else if (assignment.site_lat !== null && assignment.site_lng !== null) {
        distanceFromSiteM = computeDistanceMeters(
          lat,
          lng,
          Number(assignment.site_lat),
          Number(assignment.site_lng)
        )
        const radius = Number(assignment.geofence_radius_m || 250)
        if (distanceFromSiteM > radius) {
          verificationFlags.push('OUT_OF_GEOFENCE')
        }
      }

      const projectTz = normalizeProjectTimezone(assignment.timezone)
      let workDate = null
      let pairedCheckInId = null

      if (attendanceType === 'check_out') {
        const pairRes = await resolveAndLockPairedCheckIn(client, {
          explicitPairedCheckInId,
          assignment,
          targetEmployeeId: userCtx.employeeId,
          clientTsMs,
          clientTsIso,
        })
        if (!pairRes.ok) {
          await client.query('ROLLBACK')
          return { ...pairRes, retryable: false }
        }
        pairedCheckInId = pairRes.pairedCheckInId
        workDate = pairRes.inheritedWorkDate
      }

      const rangeCheck = validateTimestampWithinGuards({
        clientTimestamp: clientTsIso,
        nowMs,
        projectTimezone: projectTz,
        workDateOverride: workDate,
        assignmentStartDate: assignment.start_date,
        assignmentEndDate: assignment.end_date,
      })
      if (!rangeCheck.ok) {
        await client.query('ROLLBACK')
        return { ...rangeCheck, retryable: false }
      }
      workDate = rangeCheck.workDate

      const attendanceId = crypto.randomUUID()
      const { rows: inserted } = await client.query(
        `insert into attendances (
           id, client_event_id, company_id, employee_id, assignment_id,
           work_date, attendance_type, paired_check_in_id,
           client_timestamp, server_received_at, timezone,
           lat, lng, accuracy_m, gps_status, distance_from_site_m,
           media_id, photo_r2_key, photo_bypass_reason, verification_flags,
           attendance_method, attendance_source, verification_level, review_status,
           revision_no, recorded_by, reviewed_by, reviewed_at, review_reason,
           source_reference, device_id
         )
         values (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,
           $11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,
           $20,$21,$22,$23,$24,$25,null,null,null,$26,$27
         )
         returning *`,
        [
          attendanceId,
          clientEventId,
          assignment.company_id,
          userCtx.employeeId,
          assignment.id,
          workDate,
          attendanceType,
          pairedCheckInId,
          clientTsIso,
          projectTz,
          lat,
          lng,
          accuracyM,
          gpsStatus,
          distanceFromSiteM,
          mediaId,
          photoR2Key,
          photoBypassReason,
          JSON.stringify(verificationFlags),
          contract.attendanceMethod,
          contract.attendanceSource,
          contract.verificationLevel,
          contract.reviewStatus,
          contract.revisionNo,
          contract.recordedBy,
          null,
          cleanDeviceId || null,
        ]
      )

      if (contract.createSubmittedApproval) {
        await client.query(
          `insert into approvals (
             id, company_id, entity_type, entity_id, revision_no,
             action, actor_username, remarks, change_payload
           )
           values ($1,$2,'attendance',$3,$4,'submitted',$5,'',null)`,
          [crypto.randomUUID(), assignment.company_id, attendanceId, contract.revisionNo, contract.recordedBy]
        )
      }

      if (mediaId) {
        await client.query(
          `update field_media
              set status = 'attached',
                  attached_entity_type = 'attendance',
                  attached_entity_id = $1
            where id = $2`,
          [attendanceId, mediaId]
        )
      }

      await client.query(
        `insert into sync_logs (
           client_event_id, username, device_id, entity_type, payload_hash,
           target_entity_id, status, client_timestamp, detail
         )
         values ($1,$2,$3,'attendance',$4,$5,'applied',$6,'')`,
        [clientEventId, userCtx.username, cleanDeviceId, payloadHash, attendanceId, clientTsIso]
      )

      await client.query('COMMIT')
      return {
        ok: true,
        status: 201,
        statusText: 'applied',
        targetEntityId: attendanceId,
        record: inserted[0] ? normalizeRowDates(inserted[0]) : null,
        retryable: false,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return mapRecordingDbError(dbPool, err, { clientEventId, username: userCtx.username, payloadHash })
    } finally {
      client.release()
    }
  }

  /**
   * Transactional traditional attendance processor for POST /api/v1/field/attendances/traditional.
   */
  async function processTraditionalAttendance(
    dbPool,
    userCtx,
    body,
    deviceId = '',
    { nowMs = Date.now() } = {}
  ) {
    const clientEventId = String(body?.clientEventId || '').trim()
    const assignmentId = String(body?.assignmentId || '').trim()
    const targetEmployeeId = Number(body?.targetEmployeeId)
    const attendanceType = String(body?.attendanceType || body?.type || '').trim().toLowerCase()
    const sourceReference = typeof body?.sourceReference === 'string' ? body.sourceReference.trim() : ''
    const explicitPairedCheckInId = body?.pairedCheckInId ? String(body.pairedCheckInId).trim() : null
    const cleanDeviceId = String(body?.deviceId || deviceId || '').trim().slice(0, 80)

    if (!isValidUuid(clientEventId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'clientEventId wajib berupa UUID valid.' }
    }
    if (!isValidUuid(assignmentId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'assignmentId wajib berupa UUID valid.' }
    }
    if (!Number.isInteger(targetEmployeeId) || targetEmployeeId <= 0) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'targetEmployeeId wajib berupa integer positif.' }
    }
    if (attendanceType !== 'check_in' && attendanceType !== 'check_out') {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: "attendanceType harus 'check_in' atau 'check_out'." }
    }
    if (explicitPairedCheckInId && !isValidUuid(explicitPairedCheckInId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'pairedCheckInId harus berupa UUID valid.' }
    }

    const payloadCheck = validateRecordingPayload({
      endpointKind: 'traditional',
      payload: body,
      callerUsername: userCtx?.username,
      callerEmployeeId: userCtx?.employeeId,
      nowMs,
    })
    if (!payloadCheck.ok) {
      return payloadCheck
    }

    // Resolve tenant scope directly (without legacy session context)
    const tenantScopeRes = await resolveAttendanceTenantScope(dbPool, userCtx?.username, { nowMs })
    if (!tenantScopeRes.ok) {
      return tenantScopeRes
    }

    const { clientTsMs, clientTsIso } = payloadCheck
    const payloadHash = computeCanonicalPayloadHash({
      endpointKind: 'traditional',
      targetEmployeeId,
      assignmentId,
      attendanceType,
      clientTimestamp: clientTsIso,
      sourceReference,
      pairedCheckInId: explicitPairedCheckInId,
    })

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      // Mandatory sync_logs idempotency (Reconciliation D #3)
      const idem = await checkGlobalIdempotency(client, clientEventId, userCtx.username, payloadHash)
      if (idem.state === 'cross_user_conflict') {
        await client.query('ROLLBACK')
        return { ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'Konflik clientEventId.' }
      }
      if (idem.state === 'payload_mismatch') {
        await client.query('ROLLBACK')
        return { ok: false, status: 409, code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', error: 'clientEventId sudah digunakan dengan payload berbeda.' }
      }
      if (idem.state === 'duplicate') {
        const { rows: existingAtt } = await client.query(
          'select * from attendances where id = $1 limit 1',
          [idem.existing.target_entity_id]
        )
        await client.query('COMMIT')
        return {
          ok: true,
          status: 200,
          statusText: 'duplicate',
          targetEntityId: idem.existing.target_entity_id,
          record: existingAtt[0] ? normalizeRowDates(existingAtt[0]) : null,
        }
      }

      const { rows: assignRows } = await client.query(
        `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.status,
                pa.supervisor_username, pa.start_date, pa.end_date,
                p.timezone
           from project_assignments pa
           join projects p on p.id = pa.project_id
          where pa.id = $1 and pa.employee_id = $2
          limit 1`,
        [assignmentId, targetEmployeeId]
      )
      const assignment = assignRows[0]
      if (!assignment) {
        await client.query('ROLLBACK')
        return { ok: false, status: 403, code: 'TENANT_ACCESS_DENIED', error: 'Penugasan target tidak valid atau berada di luar cakupan Anda.' }
      }
      if (assignment.status !== 'active') {
        await client.query('ROLLBACK')
        return { ok: false, status: 422, code: 'ASSIGNMENT_INACTIVE', error: 'Penugasan proyek target sudah tidak aktif.' }
      }

      // Authorize & determine deterministic source via pure contract engine
      const auth = evaluateTraditionalRecordAuth({
        callerUsername: userCtx.username,
        callerEmployeeId: userCtx.employeeId,
        targetEmployeeId,
        targetAssignment: assignment,
        callerActiveAssignments: userCtx.callerActiveAssignments || [],
        attendanceAdminCompanyIds: tenantScopeRes.attendanceAdminCompanyIds,
      })
      if (!auth.allowed) {
        await client.query('ROLLBACK')
        return { ok: false, status: auth.status, code: auth.code, error: auth.error }
      }

      const projectTz = normalizeProjectTimezone(assignment.timezone)
      let workDate = null
      let pairedCheckInId = null

      if (attendanceType === 'check_out') {
        const pairRes = await resolveAndLockPairedCheckIn(client, {
          explicitPairedCheckInId,
          assignment,
          targetEmployeeId,
          clientTsMs,
          clientTsIso,
        })
        if (!pairRes.ok) {
          await client.query('ROLLBACK')
          return pairRes
        }
        pairedCheckInId = pairRes.pairedCheckInId
        workDate = pairRes.inheritedWorkDate
      }

      const rangeCheck = validateTimestampWithinGuards({
        clientTimestamp: clientTsIso,
        nowMs,
        projectTimezone: projectTz,
        workDateOverride: workDate,
        assignmentStartDate: assignment.start_date,
        assignmentEndDate: assignment.end_date,
      })
      if (!rangeCheck.ok) {
        await client.query('ROLLBACK')
        return rangeCheck
      }
      workDate = rangeCheck.workDate

      const attendanceId = crypto.randomUUID()
      const { rows: inserted } = await client.query(
        `insert into attendances (
           id, client_event_id, company_id, employee_id, assignment_id,
           work_date, attendance_type, paired_check_in_id,
           client_timestamp, server_received_at, timezone,
           lat, lng, accuracy_m, gps_status, distance_from_site_m,
           media_id, photo_r2_key, photo_bypass_reason, verification_flags,
           attendance_method, attendance_source, verification_level, review_status,
           revision_no, recorded_by, reviewed_by, reviewed_at, review_reason,
           source_reference, device_id
         )
         values (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,
           null,null,null,'unavailable',null,null,null,'','[]'::jsonb,
           $11,$12,$13,$14,$15,$16,null,null,null,$17,$18
         )
         returning *`,
        [
          attendanceId,
          clientEventId,
          assignment.company_id,
          targetEmployeeId,
          assignment.id,
          workDate,
          attendanceType,
          pairedCheckInId,
          clientTsIso,
          projectTz,
          auth.attendanceMethod,
          auth.attendanceSource,
          auth.verificationLevel,
          auth.reviewStatus,
          auth.revisionNo,
          auth.recordedBy,
          sourceReference,
          cleanDeviceId || null,
        ]
      )

      if (auth.createSubmittedApproval) {
        await client.query(
          `insert into approvals (
             id, company_id, entity_type, entity_id, revision_no,
             action, actor_username, remarks, change_payload
           )
           values ($1,$2,'attendance',$3,$4,'submitted',$5,'',null)`,
          [crypto.randomUUID(), assignment.company_id, attendanceId, auth.revisionNo, auth.recordedBy]
        )
      }

      await client.query(
        `insert into sync_logs (
           client_event_id, username, device_id, entity_type, payload_hash,
           target_entity_id, status, client_timestamp, detail
         )
         values ($1,$2,$3,'attendance',$4,$5,'applied',$6,'')`,
        [clientEventId, userCtx.username, cleanDeviceId, payloadHash, attendanceId, clientTsIso]
      )

      await client.query('COMMIT')
      return {
        ok: true,
        status: 201,
        statusText: 'applied',
        targetEntityId: attendanceId,
        record: inserted[0] ? normalizeRowDates(inserted[0]) : null,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return mapRecordingDbError(dbPool, err, { clientEventId, username: userCtx.username, payloadHash })
    } finally {
      client.release()
    }
  }

  /**
   * Batch processor for POST /api/v1/field/sync/batch (Section 7.1–7.2).
   * - Groups & sorts attendance events chronologically (check_in before check_out).
   * - Forces isOfflineSync = true on every attendance event.
   * - Runs per-event independent transactions (partial success).
   */
  async function processSyncBatch(dbPool, userCtx, events, deviceId = '', { nowMs = Date.now() } = {}) {
    const attendanceItems = []
    const otherItems = []

    events.forEach((ev, originalIndex) => {
      const kind = String(ev?.kind || '').trim().toLowerCase()
      const payload = ev?.payload && typeof ev.payload === 'object' ? ev.payload : {}
      const clientEventId = String(payload.clientEventId || ev?.clientEventId || '').trim()
      if (kind === 'attendance') {
        attendanceItems.push({ originalIndex, kind, clientEventId, payload: { ...payload, clientEventId } })
      } else {
        otherItems.push({ originalIndex, kind, clientEventId, payload: { ...payload, clientEventId } })
      }
    })

    const sortedAttendance = sortOfflineAttendanceEvents(attendanceItems, userCtx?.employeeId)
    const resultsByIndex = new Array(events.length)

    for (const item of sortedAttendance) {
      const r = await processAttendanceEvent(dbPool, userCtx, item.payload, deviceId, {
        isOfflineSync: true,
        nowMs,
      })
      resultsByIndex[item.originalIndex] = {
        clientEventId: item.clientEventId,
        kind: 'attendance',
        ok: Boolean(r.ok),
        status: r.statusText || (r.ok ? 'applied' : r.status === 409 ? 'conflict' : 'rejected'),
        httpStatus: r.status,
        entityId: r.targetEntityId || null,
        targetEntityId: r.targetEntityId || null,
        code: r.code || r.statusText,
        retryable: Boolean(r.retryable),
        ...(r.error ? { error: r.error } : {}),
      }
    }

    for (const item of otherItems) {
      if ((item.kind === 'timesheet' || item.kind === 'timesheet_upsert') && typeof processTimesheetUpsert === 'function') {
        const r = await processTimesheetUpsert(dbPool, userCtx, item.payload, deviceId)
        resultsByIndex[item.originalIndex] = {
          clientEventId: item.clientEventId,
          kind: item.kind,
          ok: Boolean(r.ok),
          status: r.status,
          code: r.code || r.statusText,
          targetEntityId: r.targetEntityId || null,
          retryable: false,
          ...(r.error ? { error: r.error } : {}),
        }
      } else {
        resultsByIndex[item.originalIndex] = {
          clientEventId: item.clientEventId,
          kind: item.kind,
          ok: false,
          status: 'rejected',
          httpStatus: 400,
          code: 'VALIDATION_ERROR',
          retryable: false,
          error: "kind tidak dikenali (gunakan 'attendance' atau 'timesheet').",
        }
      }
    }

    return resultsByIndex
  }

  /**
   * Single-item attendance review processor for POST /api/v1/field/attendances/review (Gate 3.2C).
   * - Single-row lock ONLY (FOR UPDATE OF a; never locks paired record).
   * - OOD-3.2-1 Opsi A LOCKED: allowAdminProposalReview = false (Supervisor project ONLY).
   * - Enforces Extended Dual Self-Approval Guard (including active reopen correction actors).
   */
  async function processAttendanceReview(dbPool, userCtx, body, { nowMs = Date.now() } = {}) {
    const valCheck = validateReviewPayload(body)
    if (!valCheck.ok) {
      return valCheck
    }
    const { attendanceId, decision, reason } = valCheck

    const tenantScopeRes = await resolveAttendanceTenantScope(dbPool, userCtx?.username, { nowMs })
    if (!tenantScopeRes.ok) {
      return tenantScopeRes
    }

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      // Single-row lock ONLY (FOR UPDATE OF a, no paired record lock -> deadlock-free)
      const { rows } = await client.query(
        `select a.*, pa.project_id, pa.supervisor_username, pa.status as assignment_status
           from attendances a
           join project_assignments pa on pa.id = a.assignment_id
          where a.id = $1
            for update of a`,
        [attendanceId]
      )
      const attendance = rows[0] || null
      if (!attendance) {
        await client.query('ROLLBACK')
        return {
          ok: false,
          status: 403,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
        }
      }

      // Deterministic audit query for Extended Dual Self-Approval Guard (T-41)
      const { rows: approvalRows } = await client.query(
        `select id, revision_no, action, actor_username, change_payload, created_at
           from approvals
          where entity_type = 'attendance'
            and entity_id = $1
          order by revision_no desc, created_at desc, id desc`,
        [attendanceId]
      )
      const activeReopenCorrectionActors = extractActiveReopenCorrectionActors(approvalRows)

      // OOD-3.2-1 Option A LOCKED: allowAdminProposalReview = false
      const auth = evaluateAttendanceReviewAuth({
        callerUsername: userCtx.username,
        callerEmployeeId: userCtx.employeeId,
        attendance,
        targetAssignment: {
          project_id: attendance.project_id,
          company_id: attendance.company_id,
          supervisor_username: attendance.supervisor_username,
          status: attendance.assignment_status,
        },
        callerActiveAssignments: userCtx.callerActiveAssignments || [],
        attendanceAdminCompanyIds: tenantScopeRes.attendanceAdminCompanyIds,
        decision,
        reason,
        proposalOwnerUsername: attendance.recorded_by,
        activeReopenCorrectionActors,
        allowAdminProposalReview: false,
      })
      if (!auth.allowed) {
        await client.query('ROLLBACK')
        return { ok: false, status: auth.status, code: auth.code, error: auth.error }
      }

      const { rows: updated } = await client.query(
        `update attendances
            set review_status = $1,
                reviewed_by = $2,
                reviewed_at = now(),
                review_reason = $3
          where id = $4
          returning *`,
        [auth.nextReviewStatus, userCtx.username, auth.reason, attendanceId]
      )

      await client.query(
        `insert into approvals (
           id, company_id, entity_type, entity_id, revision_no,
           action, actor_username, remarks, change_payload
         )
         values ($1,$2,'attendance',$3,$4,$5,$6,$7,null)`,
        [
          crypto.randomUUID(),
          attendance.company_id,
          attendanceId,
          attendance.revision_no,
          auth.approvalAction,
          userCtx.username,
          auth.reason || '',
        ]
      )

      await client.query('COMMIT')
      return {
        ok: true,
        status: 200,
        record: updated[0] ? normalizeRowDates(updated[0]) : null,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return mapWorkflowTransientError(err)
    } finally {
      client.release()
    }
  }

  /**
   * Attendance reopen processor for POST /api/v1/field/attendances/reopen (Gate 3.2C).
   * - Single-row lock ONLY (FOR UPDATE OF a; never locks paired record).
   * - Admin/HR tenant verified_explicit ONLY; never blocked by self-approval guard.
   */
  async function processAttendanceReopen(dbPool, userCtx, body, { nowMs = Date.now() } = {}) {
    const valCheck = validateReopenPayload(body)
    if (!valCheck.ok) {
      return valCheck
    }
    const { attendanceId, reason: cleanReason } = valCheck

    const tenantScopeRes = await resolveAttendanceTenantScope(dbPool, userCtx?.username, { nowMs })
    if (!tenantScopeRes.ok) {
      return tenantScopeRes
    }

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      // Single-row lock ONLY (FOR UPDATE OF a, no paired record lock)
      const { rows } = await client.query(
        `select a.*, pa.project_id, pa.supervisor_username, pa.status as assignment_status
           from attendances a
           join project_assignments pa on pa.id = a.assignment_id
          where a.id = $1
            for update of a`,
        [attendanceId]
      )
      const attendance = rows[0] || null
      if (!attendance) {
        await client.query('ROLLBACK')
        return {
          ok: false,
          status: 403,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
        }
      }

      const auth = evaluateAttendanceReopenAuth({
        callerUsername: userCtx.username,
        callerEmployeeId: userCtx.employeeId,
        attendance,
        targetAssignment: {
          project_id: attendance.project_id,
          company_id: attendance.company_id,
          supervisor_username: attendance.supervisor_username,
          status: attendance.assignment_status,
        },
        callerActiveAssignments: userCtx.callerActiveAssignments || [],
        attendanceMemberCompanyIds: tenantScopeRes.attendanceMemberCompanyIds,
        attendanceAdminCompanyIds: tenantScopeRes.attendanceAdminCompanyIds,
        reason: cleanReason,
      })
      if (!auth.allowed) {
        await client.query('ROLLBACK')
        return { ok: false, status: auth.status, code: auth.code, error: auth.error }
      }

      const { rows: updated } = await client.query(
        `update attendances
            set review_status = 'pending',
                revision_no = $1,
                reviewed_by = null,
                reviewed_at = null,
                review_reason = null
          where id = $2
          returning *`,
        [auth.nextRevisionNo, attendanceId]
      )

      await client.query(
        `insert into approvals (
           id, company_id, entity_type, entity_id, revision_no,
           action, actor_username, remarks, change_payload
         )
         values ($1,$2,'attendance',$3,$4,'revised',$5,$6,$7::jsonb)`,
        [
          crypto.randomUUID(),
          attendance.company_id,
          attendanceId,
          auth.nextRevisionNo,
          userCtx.username,
          auth.reason,
          JSON.stringify(auth.changePayload),
        ]
      )

      await client.query('COMMIT')
      return {
        ok: true,
        status: 200,
        record: updated[0] ? normalizeRowDates(updated[0]) : null,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return mapWorkflowTransientError(err)
    } finally {
      client.release()
    }
  }

  /**
   * Attendance data_correction & operator_resubmit processor for POST /api/v1/field/attendances/correct (Gate 3.2C).
   * - Unified deterministic lock order: ALWAYS lock parent check_in BEFORE paired check_out.
   * - Post-lock re-read & revalidation including expectedRevisionNo, overnight work_date rules,
   *   18h pairing window, future clock skew, and assignment date range.
   */
  async function processAttendanceCorrection(dbPool, userCtx, body, { nowMs = Date.now() } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'Body JSON tidak valid.' }
    }

    const attendanceId = String(body.attendanceId || '').trim()
    if (!isValidUuid(attendanceId)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', error: 'attendanceId wajib berupa UUID valid.' }
    }

    const tenantScopeRes = await resolveAttendanceTenantScope(dbPool, userCtx?.username, { nowMs })
    if (!tenantScopeRes.ok) {
      return tenantScopeRes
    }

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      // Step 1: Identify target attendance_type and paired_check_in_id without lock
      const { rows: metaRows } = await client.query(
        `select id, attendance_type, paired_check_in_id
           from attendances
          where id = $1
          limit 1`,
        [attendanceId]
      )
      const targetMeta = metaRows[0] || null
      if (!targetMeta) {
        await client.query('ROLLBACK')
        return {
          ok: false,
          status: 403,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
        }
      }

      // Step 2: Deterministic Lock Order (ALWAYS check_in -> check_out)
      let targetRow = null
      let pairedRow = null

      if (targetMeta.attendance_type === 'check_in') {
        // 2a-1: Lock target check_in FIRST
        const { rows: inRows } = await client.query(
          `select a.*, pa.project_id, pa.supervisor_username, pa.status as assignment_status,
                  pa.start_date, pa.end_date, p.timezone
             from attendances a
             join project_assignments pa on pa.id = a.assignment_id
             join projects p on p.id = pa.project_id
            where a.id = $1
              and a.attendance_type = 'check_in'
              for update of a`,
          [attendanceId]
        )
        targetRow = inRows[0] || null
        if (targetRow) {
          // 2a-2: Lock paired check_out SECOND (post-lock snapshot)
          const { rows: outRows } = await client.query(
            `select co.id, co.attendance_type, co.work_date, co.client_timestamp, co.review_status, co.revision_no
               from attendances co
              where co.paired_check_in_id = $1
                for update of co`,
            [attendanceId]
          )
          pairedRow = outRows[0] || null
        }
      } else {
        // 2b-1: Lock parent check_in FIRST
        if (targetMeta.paired_check_in_id) {
          const { rows: inRows } = await client.query(
            `select ci.id, ci.attendance_type, ci.work_date, ci.client_timestamp, ci.review_status, ci.revision_no
               from attendances ci
              where ci.id = $1
                and ci.attendance_type = 'check_in'
                for update of ci`,
            [targetMeta.paired_check_in_id]
          )
          pairedRow = inRows[0] || null
        }
        // 2b-2: Lock target check_out SECOND
        const { rows: outRows } = await client.query(
          `select co.*, pa.project_id, pa.supervisor_username, pa.status as assignment_status,
                  pa.start_date, pa.end_date, p.timezone
             from attendances co
             join project_assignments pa on pa.id = co.assignment_id
             join projects p on p.id = pa.project_id
            where co.id = $1
              and co.paired_check_in_id = $2
              for update of co`,
          [attendanceId, targetMeta.paired_check_in_id]
        )
        targetRow = outRows[0] || null
      }

      if (!targetRow) {
        await client.query('ROLLBACK')
        return {
          ok: false,
          status: 403,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Data absensi tidak ditemukan atau berada di luar cakupan Anda.',
        }
      }

      // Post-lock deterministic active reopen cycle check
      const { rows: latestApprovals } = await client.query(
        `select id, revision_no, action, change_payload, created_at
           from approvals
          where entity_type = 'attendance'
            and entity_id = $1
          order by revision_no desc, created_at desc, id desc
          limit 1`,
        [attendanceId]
      )
      const latestApproval = latestApprovals[0] || null
      const latestOp = String(latestApproval?.change_payload?.operation || '').trim().toLowerCase()
      const hasActiveReopenCycle = Boolean(
        latestApproval &&
          String(latestApproval.action || '').trim().toLowerCase() === 'revised' &&
          (latestOp === 'review_reopen' || latestOp === 'data_correction')
      )

      const auth = evaluateAttendanceCorrectionAuth({
        mode: body.mode,
        callerUsername: userCtx.username,
        callerEmployeeId: userCtx.employeeId,
        attendance: targetRow,
        targetAssignment: {
          project_id: targetRow.project_id,
          company_id: targetRow.company_id,
          supervisor_username: targetRow.supervisor_username,
          status: targetRow.assignment_status,
        },
        callerActiveAssignments: userCtx.callerActiveAssignments || [],
        attendanceAdminCompanyIds: tenantScopeRes.attendanceAdminCompanyIds,
        hasActiveReopenCycle,
      })
      if (!auth.allowed) {
        await client.query('ROLLBACK')
        return { ok: false, status: auth.status, code: auth.code, error: auth.error }
      }

      const valCheck = validateCorrectionPayload({
        payload: body,
        existingAttendance: targetRow,
        pairedAttendance: pairedRow,
        projectTimezone: targetRow.timezone,
        assignmentStartDate: targetRow.start_date,
        assignmentEndDate: targetRow.end_date,
        nowMs,
      })
      if (!valCheck.ok) {
        await client.query('ROLLBACK')
        return { ok: false, status: valCheck.status, code: valCheck.code, error: valCheck.error }
      }

      const isResubmit = auth.operation === 'operator_resubmit'
      const { rows: updated } = isResubmit
        ? await client.query(
            `update attendances
                set client_timestamp = $1,
                    source_reference = $2,
                    revision_no = $3,
                    review_status = 'pending',
                    reviewed_by = null,
                    reviewed_at = null,
                    review_reason = null
              where id = $4
              returning *`,
            [valCheck.after.clientTimestamp, valCheck.after.sourceReference, auth.nextRevisionNo, attendanceId]
          )
        : await client.query(
            `update attendances
                set client_timestamp = $1,
                    source_reference = $2,
                    revision_no = $3
              where id = $4
              returning *`,
            [valCheck.after.clientTimestamp, valCheck.after.sourceReference, auth.nextRevisionNo, attendanceId]
          )

      const changePayload = {
        operation: auth.operation,
        ...(isResubmit ? { previousStatus: 'rejected', newStatus: 'pending' } : { actorScope: auth.actorScope }),
        changedFields: valCheck.changedFields,
        before: valCheck.before,
        after: valCheck.after,
        reason: valCheck.reason,
      }

      await client.query(
        `insert into approvals (
           id, company_id, entity_type, entity_id, revision_no,
           action, actor_username, remarks, change_payload
         )
         values ($1,$2,'attendance',$3,$4,'revised',$5,$6,$7::jsonb)`,
        [
          crypto.randomUUID(),
          targetRow.company_id,
          attendanceId,
          auth.nextRevisionNo,
          userCtx.username,
          valCheck.reason,
          JSON.stringify(changePayload),
        ]
      )

      await client.query('COMMIT')
      return {
        ok: true,
        status: 200,
        record: updated[0] ? normalizeRowDates(updated[0]) : null,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return mapWorkflowTransientError(err)
    } finally {
      client.release()
    }
  }

  /**
   * HTTP route handler for Gate 3.2B & Gate 3.2C endpoints:
   * - POST /api/v1/field/attendances
   * - POST /api/v1/field/attendances/traditional
   * - POST /api/v1/field/attendances/review
   * - POST /api/v1/field/attendances/reopen
   * - POST /api/v1/field/attendances/correct
   * - POST /api/v1/field/sync/batch
   */
  async function handle(req, res, pathname, { dbPool, userCtx, reqDeviceId, parsedUrl = null }) {
    if (pathname === '/api/v1/field/attendances' && req.method === 'POST') {
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true
      const result = await processAttendanceEvent(dbPool, userCtx, body, reqDeviceId, { isOfflineSync: false })
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, result.status, {
        ok: true,
        status: result.statusText,
        targetEntityId: result.targetEntityId,
        record: result.record,
      })
      return true
    }

    if (pathname === '/api/v1/field/attendances/traditional') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
        return true
      }
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true
      const result = await processTraditionalAttendance(dbPool, userCtx, body, reqDeviceId)
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, result.status, {
        ok: true,
        status: result.statusText,
        targetEntityId: result.targetEntityId,
        record: result.record,
      })
      return true
    }

    if (pathname === '/api/v1/field/attendances/review') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
        return true
      }
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true
      const result = await processAttendanceReview(dbPool, userCtx, body)
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, result.status, { ok: true, record: result.record })
      return true
    }

    if (pathname === '/api/v1/field/attendances/reopen') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
        return true
      }
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true
      const result = await processAttendanceReopen(dbPool, userCtx, body)
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, result.status, { ok: true, record: result.record })
      return true
    }

    if (pathname === '/api/v1/field/attendances/correct') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
        return true
      }
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true
      const result = await processAttendanceCorrection(dbPool, userCtx, body)
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, result.status, { ok: true, record: result.record })
      return true
    }

    if (pathname === '/api/v1/field/attendances' && req.method === 'GET') {
      const result = await listAttendances(dbPool, userCtx, parsedUrl)
      if (!result.ok) {
        sendFieldError(sendJson, res, result.status, result.code, result.error)
        return true
      }
      sendJson(res, 200, { ok: true, items: result.items })
      return true
    }

    if (pathname === '/api/v1/field/sync/batch' && req.method === 'POST') {
      const body = await parseJsonBody(req, res, 1024 * 1024)
      if (!body) return true
      const events = Array.isArray(body.events) ? body.events : null
      if (!events || events.length === 0 || events.length > 50) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'events wajib berupa array berisi 1..50 item.')
        return true
      }
      const results = await processSyncBatch(dbPool, userCtx, events, reqDeviceId)
      sendJson(res, 200, { ok: true, results })
      return true
    }

    return false
  }

  /**
   * Collects unique active (projectId, companyId) tuples for Supervisor (OOD-3 BOTH) and Operator.
   * Prevents cross-product leakage across tenants when caller holds assignments in multiple companies.
   */
  function collectVisibleProjectCompanyPairs(userCtx) {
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
   * Resolves verified dashboard read scope for attendances & summary without legacy bypasses.
   */
  async function resolveDashboardReadScope(dbPool, userCtx, { nowMs = Date.now() } = {}) {
    const tenantScopeRes = await resolveAttendanceTenantScope(dbPool, userCtx?.username, { nowMs })
    if (!tenantScopeRes.ok) {
      return tenantScopeRes
    }

    const attendanceAdminCompanyIds = Array.isArray(tenantScopeRes.attendanceAdminCompanyIds)
      ? tenantScopeRes.attendanceAdminCompanyIds
      : []
    const projectCompanyPairs = collectVisibleProjectCompanyPairs(userCtx)
    const rawEmp =
      userCtx?.employeeId !== null && userCtx?.employeeId !== undefined ? Number(userCtx.employeeId) : NaN
    const employeeId = Number.isInteger(rawEmp) && rawEmp > 0 ? rawEmp : null

    const scope = {
      attendanceAdminCompanyIds,
      projectCompanyPairs,
      employeeId,
    }
    const hasAnyScope =
      attendanceAdminCompanyIds.length > 0 || projectCompanyPairs.length > 0 || Boolean(employeeId)

    return { ok: true, scope, hasAnyScope }
  }

  /**
   * Builds parameterized SQL scope predicate bound cleanly to the target table alias ('a' or 't').
   */
  function appendScopedWhereClause(scope, params, tableAlias = 'a') {
    const alias = tableAlias === 't' ? 't' : 'a'
    const clauses = []

    if (scope.attendanceAdminCompanyIds.length > 0) {
      params.push(scope.attendanceAdminCompanyIds)
      clauses.push(`${alias}.company_id = any($${params.length}::text[])`)
    }

    if (scope.projectCompanyPairs.length > 0) {
      const pairExprs = []
      for (const pair of scope.projectCompanyPairs) {
        params.push(pair.projectId)
        const pIdx = params.length
        params.push(pair.companyId)
        const cIdx = params.length
        pairExprs.push(`(pa.project_id = $${pIdx} and ${alias}.company_id = $${cIdx})`)
      }
      clauses.push(`(pa.company_id = ${alias}.company_id and (${pairExprs.join(' or ')}))`)
    }

    if (scope.employeeId) {
      params.push(scope.employeeId)
      const empIdx = params.length
      clauses.push(`(${alias}.employee_id = $${empIdx} and pa.employee_id = $${empIdx} and ${alias}.company_id = pa.company_id)`)
    }

    return clauses.length > 0 ? `(${clauses.join(' or ')})` : null
  }

  /**
   * Scoped attendance listing with derived check-out warnings (Gate 3.2D, T-18, T-31, T-37, T-38).
   */
  async function listAttendances(dbPool, userCtx, parsedUrl, { nowMs = Date.now() } = {}) {
    const scopeRes = await resolveDashboardReadScope(dbPool, userCtx, { nowMs })
    if (!scopeRes.ok) {
      return scopeRes
    }
    if (!scopeRes.hasAnyScope) {
      return { ok: true, status: 200, items: [] }
    }

    const sp = parsedUrl?.searchParams || new URLSearchParams()
    const assignmentId = String(sp.get('assignmentId') || '').trim()
    const fromDate = String(sp.get('from') || '').trim()
    const toDate = String(sp.get('to') || '').trim()
    const reviewStatus = String(sp.get('reviewStatus') || '').trim().toLowerCase()
    const attendanceSource = String(sp.get('attendanceSource') || '').trim().toLowerCase()
    const attendanceMethod = String(sp.get('attendanceMethod') || '').trim().toLowerCase()
    const projectId = Number(sp.get('projectId'))
    const employeeIdFilter = Number(sp.get('employeeId'))

    let query = `
      select a.*,
             pa.project_id, pa.assignment_role,
             p.kode as project_code, p.nama as project_name,
             e.nama as employee_name, e.jabatan as employee_position,
             ci.review_status as paired_check_in_review_status
        from attendances a
        join project_assignments pa
          on pa.id = a.assignment_id
         and pa.company_id = a.company_id
        join projects p on p.id = pa.project_id
        join employees e on e.id = a.employee_id
        left join attendances ci
          on ci.id = a.paired_check_in_id
         and ci.company_id = a.company_id
       where 1=1`
    const params = []

    if (assignmentId && isValidUuid(assignmentId)) {
      params.push(assignmentId)
      query += ` and a.assignment_id = $${params.length}`
    }
    if (fromDate && isValidDateYmd(fromDate)) {
      params.push(fromDate)
      query += ` and a.work_date >= $${params.length}`
    }
    if (toDate && isValidDateYmd(toDate)) {
      params.push(toDate)
      query += ` and a.work_date <= $${params.length}`
    }
    if (reviewStatus && REVIEW_STATUSES.includes(reviewStatus)) {
      params.push(reviewStatus)
      query += ` and a.review_status = $${params.length}`
    }
    if (attendanceSource && ATTENDANCE_SOURCES.includes(attendanceSource)) {
      params.push(attendanceSource)
      query += ` and a.attendance_source = $${params.length}`
    }
    if (attendanceMethod && ATTENDANCE_METHODS.includes(attendanceMethod)) {
      params.push(attendanceMethod)
      query += ` and a.attendance_method = $${params.length}`
    }
    if (Number.isInteger(projectId) && projectId > 0) {
      params.push(projectId)
      query += ` and pa.project_id = $${params.length}`
    }
    if (Number.isInteger(employeeIdFilter) && employeeIdFilter > 0) {
      params.push(employeeIdFilter)
      query += ` and a.employee_id = $${params.length}`
    }

    const scopeSql = appendScopedWhereClause(scopeRes.scope, params, 'a')
    if (scopeSql) {
      query += ` and ${scopeSql}`
    }
    query += ' order by a.work_date desc, a.client_timestamp desc limit 500'

    try {
      const { rows } = await dbPool.query(query, params)
      const items = (rows || []).map((rawRow) => {
        const normalized = normalizeRowDates(rawRow)
        const pairedStatus = normalized.paired_check_in_review_status ?? null
        delete normalized.paired_check_in_review_status
        const warn = evaluateAttendanceDerivedWarnings({
          attendanceType: normalized.attendance_type,
          pairedCheckInReviewStatus: pairedStatus,
        })
        return {
          ...normalized,
          paired_check_in_rejected: warn.pairedCheckInRejected,
          derived_warnings: warn.derivedWarnings,
        }
      })
      return { ok: true, status: 200, items }
    } catch {
      return {
        ok: false,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Gagal memuat daftar absensi dari database.',
      }
    }
  }

  /**
   * Scoped attendance summary breakdown (Gate 3.2D, T-28, D3 strict legacy separation).
   */
  async function getAttendanceSummary(dbPool, userCtx, { fromDate = '', toDate = '', nowMs = Date.now() } = {}) {
    const scopeRes = await resolveDashboardReadScope(dbPool, userCtx, { nowMs })
    if (!scopeRes.ok) {
      return scopeRes
    }
    if (!scopeRes.hasAnyScope) {
      return {
        ok: true,
        status: 200,
        scope: scopeRes.scope,
        hasAnyScope: false,
        ...buildAttendanceSummaryBreakdown([]),
      }
    }

    const params = []
    let attWhere = 'where 1=1'
    const cleanFrom = String(fromDate || '').trim()
    const cleanTo = String(toDate || '').trim()
    if (cleanFrom && isValidDateYmd(cleanFrom)) {
      params.push(cleanFrom)
      attWhere += ` and a.work_date >= $${params.length}`
    }
    if (cleanTo && isValidDateYmd(cleanTo)) {
      params.push(cleanTo)
      attWhere += ` and a.work_date <= $${params.length}`
    }

    const scopeSql = appendScopedWhereClause(scopeRes.scope, params, 'a')
    if (scopeSql) {
      attWhere += ` and ${scopeSql}`
    }

    try {
      const { rows } = await dbPool.query(
        `select a.attendance_type,
                a.review_status,
                count(*)::int as count
           from attendances a
           join project_assignments pa
             on pa.id = a.assignment_id
            and pa.company_id = a.company_id
          ${attWhere}
          group by a.attendance_type, a.review_status`,
        params
      )
      const breakdown = buildAttendanceSummaryBreakdown(rows)
      return {
        ok: true,
        status: 200,
        scope: scopeRes.scope,
        hasAnyScope: true,
        ...breakdown,
      }
    } catch {
      return {
        ok: false,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        error: 'Gagal menghitung ringkasan absensi dari database.',
      }
    }
  }

  return {
    handle,
    appendScopedWhereClause,
    listAttendances,
    getAttendanceSummary,
    processAttendanceEvent,
    processTraditionalAttendance,
    processSyncBatch,
    processAttendanceReview,
    processAttendanceReopen,
    processAttendanceCorrection,
  }
}
