// SiDANDI Field API Router (/api/v1/field/*) — Phase 2A (Schema-Aligned & Hardened)
// Authoritative Schema: db/009_field_core.sql & db/bootstrap-core-tables.mjs
// Authoritative Spec: Technical Specification v2.1 + AUD-02, AUD-03, AUD-05, AUD-07, AUD-08, AUD-09 + UD-02 + UD-03
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isValidScopedR2Key } from '../security.mjs'
import {
  buildFieldMediaKey,
  computeCanonicalPayloadHash,
  computeDistanceMeters,
  detectImageMimeFromBytes,
  evaluateTimesheetReviewAuth,
  FIELD_FUTURE_TIMESTAMP_SKEW_MS,
  FIELD_MAX_DAILY_MINUTES,
  FIELD_MAX_MEDIA_BYTES,
  FIELD_OPEN_CHECKIN_MAX_HOURS,
  formatPgDateYmd,
  getLocalDateInTimezone,
  hasTimeOverlap,
  isFieldOperatorRole,
  isValidBatchPeriod,
  isValidDateYmd,
  isValidFieldRole,
  isValidUuid,
  isWorkDateWithinAssignmentRange,
  normalizeProjectTimezone,
  parseCookies,
  validateBackdateWindow,
  validateTimesheetEntryWindow,
} from '../fieldLogic.mjs'

const FIELD_REFRESH_COOKIE_NAME = 'sidandi_field_rt'
const VALID_GPS_STATUSES = ['ok', 'denied', 'unavailable', 'low_accuracy']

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

function isSameOriginOrAllowed(req, allowedOrigins) {
  const origin = String(req.headers.origin || '').trim().replace(/\/+$/, '')
  const host = String(req.headers.host || '').trim()
  if (origin) {
    if (allowedOrigins.includes(origin)) return true
    if (host && (origin === `http://${host}` || origin === `https://${host}`)) return true
    return false
  }
  const referer = String(req.headers.referer || '').trim()
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin
      if (allowedOrigins.includes(refOrigin)) return true
      if (host && (refOrigin === `http://${host}` || refOrigin === `https://${host}`)) return true
      return false
    } catch {
      return false
    }
  }
  return true
}

function hasFieldCsrfHeader(req) {
  return String(req.headers['x-requested-with'] || '').trim() === 'SiDANDI-Field'
}

export function createFieldRoutes({
  getDbPool,
  getR2Client,
  r2BucketName,
  getS3Commands,
  localFieldMediaDir,
  allowedOrigins,
  requireIdentity,
  resolveIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  rotateFieldRefreshSession,
  destroyFieldSessionByRefreshToken,
  setFieldRefreshCookie,
  clearFieldRefreshCookie,
  destroySession,
}) {
  async function parseJsonBody(req, res, maxBytes = 256 * 1024) {
    const raw = await readRawBody(req, maxBytes)
    try {
      return JSON.parse(raw.toString('utf8') || '{}')
    } catch {
      sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Body JSON tidak valid.')
      return null
    }
  }

  async function loadUserFieldContext(dbPool, req, identity) {
    const [accRes, companyCtx] = await Promise.all([
      dbPool.query(
        `select a.username, a.role, a.nama_lengkap, a.employee_id,
                e.nama as employee_name, e.jabatan as employee_position, e.home_company_id
           from accounts a
           left join employees e on e.id = a.employee_id
          where lower(a.username) = lower($1)
          limit 1`,
        [identity.username]
      ),
      resolveRequestCompanyContext(req, identity),
    ])

    const acc = accRes.rows[0] || {
      username: identity.username,
      role: identity.role,
      nama_lengkap: identity.namaLengkap || '',
      employee_id: null,
    }

    const companyRoles = {}
    const adminCompanyIds = []
    for (const m of companyCtx.memberships || []) {
      const cid = String(m.companyId || '').toLowerCase()
      const eff = String(m.effectiveRole || m.baseRole || 'user').toLowerCase()
      companyRoles[cid] = eff
      if (eff === 'admin' || eff === 'dev') adminCompanyIds.push(cid)
    }
    const isDev = String(identity.role || '').toLowerCase() === 'dev'
    const isOfficeAdmin = isDev || adminCompanyIds.length > 0

    // Gate 2 (DEP-P2B-01): Authoritative Field role resolution from project_assignments.field_role
    // NEVER uses employees.jabatan as an authorization source.
    const [supRes, ownAsnRes] = await Promise.all([
      dbPool.query(
        `select distinct project_id
           from project_assignments
          where lower(supervisor_username) = lower($1) and status = 'active'`,
        [identity.username]
      ),
      acc.employee_id
        ? dbPool.query(
            `select distinct project_id, field_role
               from project_assignments
              where employee_id = $1 and status = 'active'`,
            [acc.employee_id]
          )
        : Promise.resolve({ rows: [] }),
    ])

    const supervisedProjectIds = supRes.rows.map((r) => Number(r.project_id))
    const operatorProjectIds = ownAsnRes.rows
      .filter((r) => isFieldOperatorRole(r.field_role))
      .map((r) => Number(r.project_id))
    const activeFieldRoles = [...new Set(ownAsnRes.rows.map((r) => r.field_role))]

    return {
      username: acc.username,
      globalRole: String(acc.role || identity.role || 'user').toLowerCase(),
      namaLengkap: acc.nama_lengkap || '',
      employeeId: acc.employee_id !== null && acc.employee_id !== undefined ? Number(acc.employee_id) : null,
      employeeName: acc.employee_name || null,
      employeePosition: acc.employee_position || null,
      homeCompanyId: acc.home_company_id || null,
      memberships: companyCtx.memberships || [],
      companyRoles,
      adminCompanyIds,
      isDev,
      isOfficeAdmin,
      supervisedProjectIds,
      operatorProjectIds,
      activeFieldRoles,
      isSupervisor: supervisedProjectIds.length > 0 || activeFieldRoles.includes('supervisor_engineer'),
      isFieldOperator: operatorProjectIds.length > 0,
    }
  }

  /** AUD-05: Global idempotency lookup without cross-user disclosure. */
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
      return { state: 'payload_mismatch' }
    }
    return { state: 'duplicate', existing }
  }

  /** Transactional attendance handler (POST /attendances & POST /sync/batch). */
  async function processAttendanceEvent(dbPool, userCtx, body, deviceId = '') {
    const clientEventId = String(body.clientEventId || '').trim()
    const assignmentId = String(body.assignmentId || '').trim()
    const attendanceType = String(body.attendanceType || body.type || '').trim().toLowerCase()
    const clientTimestampRaw = String(body.clientTimestamp || '').trim()
    const lat = body.lat !== undefined && body.lat !== null ? Number(body.lat) : null
    const lng = body.lng !== undefined && body.lng !== null ? Number(body.lng) : null
    const accuracyM = body.accuracyM !== undefined && body.accuracyM !== null ? Number(body.accuracyM) : null
    const rawGpsStatus = String(body.gpsStatus || (lat !== null && lng !== null ? 'ok' : 'unavailable'))
      .trim()
      .toLowerCase()
    const gpsStatus = VALID_GPS_STATUSES.includes(rawGpsStatus) ? rawGpsStatus : 'unavailable'
    const mediaId = body.mediaId || body.photoMediaId ? String(body.mediaId || body.photoMediaId).trim() : null
    const photoBypassReason = body.photoBypassReason ? String(body.photoBypassReason).trim().slice(0, 300) : ''
    const explicitPairedCheckInId = body.pairedCheckInId ? String(body.pairedCheckInId).trim() : null

    if (!userCtx.employeeId) {
      return { status: 403, code: 'FORBIDDEN', error: 'Akun Anda belum dipetakan ke data pegawai lapangan (employee_id).' }
    }
    if (!isValidUuid(clientEventId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'clientEventId wajib berupa UUID valid.' }
    }
    if (!isValidUuid(assignmentId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'assignmentId wajib berupa UUID valid.' }
    }
    if (attendanceType !== 'check_in' && attendanceType !== 'check_out') {
      return { status: 400, code: 'VALIDATION_ERROR', error: "attendanceType harus 'check_in' atau 'check_out'." }
    }
    const clientTsMs = Date.parse(clientTimestampRaw)
    if (!Number.isFinite(clientTsMs)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'clientTimestamp wajib berformat ISO-8601 valid.' }
    }
    if (clientTsMs > Date.now() + FIELD_FUTURE_TIMESTAMP_SKEW_MS) {
      return {
        status: 422,
        code: 'FUTURE_TIMESTAMP_NOT_ALLOWED',
        error: 'clientTimestamp tidak boleh melampaui waktu server (> 5 menit).',
      }
    }
    if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'Koordinat lat tidak valid (-90..90).' }
    }
    if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'Koordinat lng tidak valid (-180..180).' }
    }
    if (mediaId && !isValidUuid(mediaId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'mediaId harus berupa UUID valid.' }
    }
    if (explicitPairedCheckInId && !isValidUuid(explicitPairedCheckInId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'pairedCheckInId harus berupa UUID valid.' }
    }
    if (!mediaId && !photoBypassReason) {
      return {
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'Foto selfie (mediaId) wajib dilampirkan atau isi alasan bypass (photoBypassReason).',
      }
    }

    const clientTsIso = new Date(clientTsMs).toISOString()
    const payloadHash = computeCanonicalPayloadHash({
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
        return { status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'Konflik clientEventId.' }
      }
      if (idem.state === 'payload_mismatch') {
        await client.query('ROLLBACK')
        return {
          status: 409,
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          error: 'clientEventId sudah digunakan dengan payload berbeda.',
        }
      }
      if (idem.state === 'duplicate') {
        const { rows: existingAtt } = await client.query(
          'select * from attendances where id = $1 limit 1',
          [idem.existing.target_entity_id]
        )
        await client.query('COMMIT')
        return {
          status: 200,
          ok: true,
          statusText: 'duplicate',
          targetEntityId: idem.existing.target_entity_id,
          record: existingAtt[0] ? normalizeRowDates(existingAtt[0]) : null,
        }
      }

      // Verify active project assignment owned by caller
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
      if (!assignment || assignment.status !== 'active') {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_INACTIVE',
          error: 'Penugasan proyek tidak ditemukan atau sudah tidak aktif.',
        }
      }

      // Verify staged field_media ownership & anti-replay
      const verificationFlags = []
      let photoR2Key = null
      if (mediaId) {
        const { rows: mediaRows } = await client.query(
          `select id, r2_key, status
             from field_media
            where id = $1 and employee_id = $2 and company_id = $3 and status = 'staged'
            for update`,
          [mediaId, userCtx.employeeId, assignment.company_id]
        )
        if (mediaRows.length === 0) {
          await client.query('ROLLBACK')
          return {
            status: 400,
            code: 'VALIDATION_ERROR',
            error: 'mediaId tidak valid, bukan milik Anda, atau sudah digunakan pada entitas lain.',
          }
        }
        photoR2Key = mediaRows[0].r2_key
      } else {
        verificationFlags.push('PHOTO_BYPASSED')
      }

      // Compute geofence distance
      let distanceFromSiteM = null
      if (
        lat !== null &&
        lng !== null &&
        assignment.site_lat !== null &&
        assignment.site_lng !== null
      ) {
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
      let workDate = getLocalDateInTimezone(new Date(clientTsMs), projectTz)
      let pairedCheckInId = null

      if (attendanceType === 'check_out') {
        let checkInRow = null
        if (explicitPairedCheckInId) {
          const { rows: ciRows } = await client.query(
            `select id, work_date, client_timestamp
               from attendances
              where id = $1 and employee_id = $2 and assignment_id = $3 and attendance_type = 'check_in'
              limit 1`,
            [explicitPairedCheckInId, userCtx.employeeId, assignment.id]
          )
          checkInRow = ciRows[0] || null
        } else {
          const cutoffIso = new Date(clientTsMs - FIELD_OPEN_CHECKIN_MAX_HOURS * 3600 * 1000).toISOString()
          const { rows: ciRows } = await client.query(
            `select ci.id, ci.work_date, ci.client_timestamp
               from attendances ci
              where ci.employee_id = $1
                and ci.assignment_id = $2
                and ci.attendance_type = 'check_in'
                and ci.client_timestamp >= $3
                and ci.client_timestamp < $4
                and not exists (
                  select 1 from attendances co where co.paired_check_in_id = ci.id
                )
              order by ci.client_timestamp desc
              limit 1`,
            [userCtx.employeeId, assignment.id, cutoffIso, clientTsIso]
          )
          checkInRow = ciRows[0] || null
        }

        if (!checkInRow) {
          await client.query('ROLLBACK')
          return {
            status: 422,
            code: 'NO_OPEN_CHECK_IN',
            error: 'Tidak ditemukan check-in terbuka yang valid untuk dipasangkan dengan check-out ini.',
          }
        }
        if (clientTsMs <= new Date(checkInRow.client_timestamp).getTime()) {
          await client.query('ROLLBACK')
          return {
            status: 400,
            code: 'VALIDATION_ERROR',
            error: 'Waktu check-out harus lebih besar dari waktu check-in pasangan.',
          }
        }
        pairedCheckInId = checkInRow.id
        // Overnight inheritance (AUD-03): check_out ALWAYS inherits work_date from paired check_in
        workDate = formatPgDateYmd(checkInRow.work_date)
      }

      // SEC-P2A-05: Validate work_date falls within assignment start_date..end_date
      if (!isWorkDateWithinAssignmentRange(workDate, assignment.start_date, assignment.end_date)) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_OUT_OF_RANGE',
          error: `Tanggal kerja (${workDate}) berada di luar periode penugasan proyek.`,
        }
      }

      const attendanceId = crypto.randomUUID()
      const { rows: inserted } = await client.query(
        `insert into attendances (
           id, client_event_id, company_id, employee_id, assignment_id,
           work_date, attendance_type, paired_check_in_id,
           client_timestamp, server_received_at, timezone,
           lat, lng, accuracy_m, gps_status, distance_from_site_m,
           media_id, photo_r2_key, photo_bypass_reason, verification_flags
         )
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb)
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
        ]
      )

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
        [clientEventId, userCtx.username, String(deviceId || '').slice(0, 80), payloadHash, attendanceId, clientTsIso]
      )

      await client.query('COMMIT')
      return {
        status: 201,
        ok: true,
        statusText: 'applied',
        targetEntityId: attendanceId,
        record: normalizeRowDates(inserted[0]),
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      if (err?.code === '23505') {
        const constraint = String(err?.constraint || '')
        if (
          constraint.includes('attendances_daily_type_uidx') ||
          constraint.includes('attendances_paired_check_in_uidx')
        ) {
          return {
            status: 409,
            code: 'DUPLICATE_ATTENDANCE',
            error: 'Sesi absensi untuk tanggal kerja dan penugasan ini sudah tercatat (maksimal 1 sesi/hari).',
          }
        }
        return { status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'Data absensi duplikat.' }
      }
      throw err
    } finally {
      client.release()
    }
  }

  /** Transactional declarative upsert for PUT /timesheets & POST /sync/batch. */
  async function processTimesheetUpsert(dbPool, userCtx, body, deviceId = '') {
    const clientEventId = String(body.clientEventId || '').trim()
    const clientTimesheetId = body.clientTimesheetId ? String(body.clientTimesheetId).trim() : null
    const assignmentId = String(body.assignmentId || '').trim()
    const workDate = String(body.workDate || '').trim()
    const entries = Array.isArray(body.entries) ? body.entries : null
    const clientTsIso =
      body.clientTimestamp && Number.isFinite(Date.parse(String(body.clientTimestamp)))
        ? new Date(Date.parse(String(body.clientTimestamp))).toISOString()
        : new Date().toISOString()

    if (!userCtx.employeeId) {
      return { status: 403, code: 'FORBIDDEN', error: 'Akun Anda belum dipetakan ke data pegawai lapangan (employee_id).' }
    }
    if (!isValidUuid(clientEventId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'clientEventId wajib berupa UUID valid.' }
    }
    if (clientTimesheetId && !isValidUuid(clientTimesheetId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'clientTimesheetId harus berupa UUID valid.' }
    }
    if (!isValidUuid(assignmentId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'assignmentId wajib berupa UUID valid.' }
    }
    if (!isValidDateYmd(workDate)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'workDate wajib berformat YYYY-MM-DD.' }
    }
    if (!entries || entries.length === 0) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'entries wajib berisi minimal 1 aktivitas.' }
    }

    const payloadHash = computeCanonicalPayloadHash({
      assignmentId,
      workDate,
      entries: entries.map((e) => ({
        clientEventId: String(e?.clientEventId || '').trim(),
        startAt: String(e?.startAt || '').trim(),
        endAt: String(e?.endAt || '').trim(),
        category: String(e?.category || '').trim(),
        description: String(e?.description || '').trim(),
        mediaId: e?.mediaId ? String(e.mediaId).trim() : null,
      })),
    })

    const client = await dbPool.connect()
    try {
      await client.query('BEGIN')

      const idem = await checkGlobalIdempotency(client, clientEventId, userCtx.username, payloadHash)
      if (idem.state === 'cross_user_conflict') {
        await client.query('ROLLBACK')
        return { status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'Konflik clientEventId.' }
      }
      if (idem.state === 'payload_mismatch') {
        await client.query('ROLLBACK')
        return {
          status: 409,
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          error: 'clientEventId sudah digunakan dengan payload berbeda.',
        }
      }
      if (idem.state === 'duplicate') {
        const { rows: tsRows } = await client.query('select * from timesheets where id = $1 limit 1', [
          idem.existing.target_entity_id,
        ])
        const { rows: entRows } = await client.query(
          'select * from timesheet_entries where timesheet_id = $1 order by start_at asc',
          [idem.existing.target_entity_id]
        )
        await client.query('COMMIT')
        return {
          status: 200,
          ok: true,
          statusText: 'duplicate',
          targetEntityId: idem.existing.target_entity_id,
          record: tsRows[0] ? { ...normalizeRowDates(tsRows[0]), entries: entRows } : null,
        }
      }

      // AUD-07: Advisory lock per (employee_id, work_date)
      await client.query('select pg_advisory_xact_lock(hashtext($1))', [
        `${userCtx.employeeId}:${workDate}`,
      ])

      const { rows: assignRows } = await client.query(
        `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.status,
                pa.start_date, pa.end_date, p.timezone
           from project_assignments pa
           join projects p on p.id = pa.project_id
          where pa.id = $1 and pa.employee_id = $2
          limit 1`,
        [assignmentId, userCtx.employeeId]
      )
      const assignment = assignRows[0]
      if (!assignment || assignment.status !== 'active') {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_INACTIVE',
          error: 'Penugasan proyek tidak ditemukan atau sudah tidak aktif.',
        }
      }

      // SEC-P2A-05: Validate work_date within assignment start_date..end_date
      if (!isWorkDateWithinAssignmentRange(workDate, assignment.start_date, assignment.end_date)) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_OUT_OF_RANGE',
          error: `Tanggal kerja (${workDate}) berada di luar periode penugasan proyek.`,
        }
      }

      // UD-03: 30-day backdate limit in project timezone
      const projectTz = normalizeProjectTimezone(assignment.timezone)
      const backdateCheck = validateBackdateWindow(workDate, projectTz)
      if (!backdateCheck.ok) {
        await client.query('ROLLBACK')
        return { status: 422, code: backdateCheck.code, error: backdateCheck.message }
      }

      // Validate all entries
      const normalizedEntries = []
      const seenEntryEventIds = new Set()
      let totalMinutes = 0
      for (const e of entries) {
        const entryEventId = String(e?.clientEventId || '').trim()
        const category = String(e?.category || 'Pengawasan Lapangan').trim().slice(0, 80)
        const description = String(e?.description || '').trim()
        const mediaId = e?.mediaId ? String(e.mediaId).trim() : null
        if (!isValidUuid(entryEventId)) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'Setiap entry wajib memiliki clientEventId UUID valid.' }
        }
        if (seenEntryEventIds.has(entryEventId)) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'Duplikat clientEventId di dalam array entries.' }
        }
        seenEntryEventIds.add(entryEventId)
        if (!category || !description) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'category dan description wajib diisi pada setiap entry.' }
        }
        if (mediaId && !isValidUuid(mediaId)) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'mediaId entry harus berupa UUID valid.' }
        }
        const win = validateTimesheetEntryWindow(workDate, e?.startAt, e?.endAt, projectTz)
        if (!win.ok) {
          await client.query('ROLLBACK')
          return { status: 422, code: win.code, error: win.message }
        }
        totalMinutes += win.durationMinutes
        normalizedEntries.push({
          clientEventId: entryEventId,
          startAt: new Date(win.startMs).toISOString(),
          endAt: new Date(win.endMs).toISOString(),
          startMs: win.startMs,
          endMs: win.endMs,
          durationMinutes: win.durationMinutes,
          category,
          description,
          mediaId,
          photoR2Key: null,
        })
      }

      if (totalMinutes > FIELD_MAX_DAILY_MINUTES) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'TOTAL_EXCEEDS_24H',
          error: `Total durasi harian (${totalMinutes} menit) melebihi batas 1440 menit (24 jam).`,
        }
      }
      if (hasTimeOverlap(normalizedEntries)) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'TIME_OVERLAP',
          error: 'Terdapat rentang waktu aktivitas yang saling tumpang tindih.',
        }
      }

      // Check existing timesheet for (employee_id, assignment_id, work_date)
      const { rows: existingTsRows } = await client.query(
        `select * from timesheets
          where employee_id = $1 and assignment_id = $2 and work_date = $3
          for update`,
        [userCtx.employeeId, assignment.id, workDate]
      )
      let timesheet = existingTsRows[0] || null
      if (timesheet && timesheet.status !== 'draft' && timesheet.status !== 'rejected') {
        await client.query('ROLLBACK')
        return {
          status: 409,
          code: 'TIMESHEET_LOCKED',
          error: `Timesheet berstatus '${timesheet.status}' dan tidak dapat diubah.`,
        }
      }

      // SEC-P2A-02: Validate every entry mediaId belongs to caller's employee_id & company_id and is staged (or already attached to this timesheet)
      const existingEntryIds = new Set()
      if (timesheet) {
        const { rows: curEntries } = await client.query(
          'select id from timesheet_entries where timesheet_id = $1',
          [timesheet.id]
        )
        for (const r of curEntries) existingEntryIds.add(r.id)
      }

      const mediaToAttach = []
      const seenMediaIds = new Set()
      for (const e of normalizedEntries) {
        if (!e.mediaId) continue
        if (seenMediaIds.has(e.mediaId)) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'Satu mediaId tidak dapat dipakai berulang pada beberapa entry.' }
        }
        seenMediaIds.add(e.mediaId)

        const { rows: mRows } = await client.query(
          `select id, r2_key, employee_id, company_id, status, attached_entity_type, attached_entity_id
             from field_media
            where id = $1
            for update`,
          [e.mediaId]
        )
        const media = mRows[0]
        if (!media) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'mediaId tidak ditemukan.' }
        }
        if (
          Number(media.employee_id) !== userCtx.employeeId ||
          String(media.company_id).toLowerCase() !== String(assignment.company_id).toLowerCase()
        ) {
          await client.query('ROLLBACK')
          return { status: 403, code: 'FORBIDDEN', error: 'mediaId tidak sesuai dengan pegawai atau perusahaan penugasan.' }
        }
        const alreadyOnThisTs =
          media.status === 'attached' &&
          media.attached_entity_type === 'timesheet_entry' &&
          existingEntryIds.has(media.attached_entity_id)
        if (media.status !== 'staged' && !alreadyOnThisTs) {
          await client.query('ROLLBACK')
          return { status: 400, code: 'VALIDATION_ERROR', error: 'mediaId tidak berstatus staged atau sudah terpasang pada entitas lain.' }
        }
        e.photoR2Key = media.r2_key
        if (media.status === 'staged') {
          mediaToAttach.push({ mediaId: media.id, entryClientEventId: e.clientEventId })
        }
      }

      // Cross-project overlap check for the same employee
      const minStartIso = new Date(Math.min(...normalizedEntries.map((e) => e.startMs))).toISOString()
      const maxEndIso = new Date(Math.max(...normalizedEntries.map((e) => e.endMs))).toISOString()
      const { rows: otherEntries } = await client.query(
        `select te.start_at, te.end_at
           from timesheet_entries te
           join timesheets t on t.id = te.timesheet_id
          where t.employee_id = $1
            and ($2::uuid is null or t.id <> $2::uuid)
            and te.start_at < $4::timestamptz
            and te.end_at > $3::timestamptz`,
        [userCtx.employeeId, timesheet?.id || null, minStartIso, maxEndIso]
      )
      const allIntervals = [
        ...normalizedEntries.map((e) => ({ startMs: e.startMs, endMs: e.endMs })),
        ...otherEntries.map((r) => ({
          startMs: new Date(r.start_at).getTime(),
          endMs: new Date(r.end_at).getTime(),
        })),
      ]
      if (hasTimeOverlap(allIntervals)) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'TIME_OVERLAP',
          error: 'Rentang waktu aktivitas tumpang tindih dengan timesheet proyek lain milik Anda.',
        }
      }

      // Create timesheet if new (batch_period is YYYY-MM NOT NULL per 009_field_core.sql)
      const derivedBatchPeriod = workDate.slice(0, 7)
      if (!timesheet) {
        const tsId = clientTimesheetId || crypto.randomUUID()
        const { rows: createdTs } = await client.query(
          `insert into timesheets (
             id, company_id, employee_id, assignment_id, work_date,
             batch_period, total_minutes, status, revision_no, rejection_remarks
           )
           values ($1,$2,$3,$4,$5,$6,$7,'draft',1,'')
           returning *`,
          [tsId, assignment.company_id, userCtx.employeeId, assignment.id, workDate, derivedBatchPeriod, totalMinutes]
        )
        timesheet = createdTs[0]
      }

      // AUD-07: Check none of the entry clientEventIds belong to another timesheet
      const entryEventIds = normalizedEntries.map((e) => e.clientEventId)
      const { rows: foreignEntries } = await client.query(
        `select client_event_id from timesheet_entries
          where client_event_id = any($1::uuid[]) and timesheet_id <> $2`,
        [entryEventIds, timesheet.id]
      )
      if (foreignEntries.length > 0) {
        await client.query('ROLLBACK')
        return {
          status: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          error: 'clientEventId entry sudah digunakan pada timesheet lain.',
        }
      }

      // Delete removed entries of this timesheet
      await client.query(
        `delete from timesheet_entries
          where timesheet_id = $1 and not (client_event_id = any($2::uuid[]))`,
        [timesheet.id, entryEventIds]
      )

      // Upsert entries & track saved entry IDs for media attachment
      const entryIdByClientEvent = new Map()
      for (const e of normalizedEntries) {
        const { rows: upserted } = await client.query(
          `insert into timesheet_entries (
             id, client_event_id, timesheet_id, start_at, end_at,
             duration_minutes, category, description, media_id, photo_r2_key
           )
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           on conflict (client_event_id) do update set
             start_at = excluded.start_at,
             end_at = excluded.end_at,
             duration_minutes = excluded.duration_minutes,
             category = excluded.category,
             description = excluded.description,
             media_id = excluded.media_id,
             photo_r2_key = excluded.photo_r2_key,
             updated_at = now()
           where timesheet_entries.timesheet_id = excluded.timesheet_id
           returning id`,
          [
            crypto.randomUUID(),
            e.clientEventId,
            timesheet.id,
            e.startAt,
            e.endAt,
            e.durationMinutes,
            e.category,
            e.description,
            e.mediaId,
            e.photoR2Key,
          ]
        )
        if (upserted[0]) entryIdByClientEvent.set(e.clientEventId, upserted[0].id)
      }

      // Transition staged media -> attached
      for (const m of mediaToAttach) {
        const savedEntryId = entryIdByClientEvent.get(m.entryClientEventId)
        if (savedEntryId) {
          await client.query(
            `update field_media
                set status = 'attached',
                    attached_entity_type = 'timesheet_entry',
                    attached_entity_id = $1
              where id = $2 and status = 'staged'`,
            [savedEntryId, m.mediaId]
          )
        }
      }

      // Update timesheet totals (AUD-08: rejected stays rejected until submit-batch)
      const { rows: updatedTs } = await client.query(
        `update timesheets
            set total_minutes = $1, updated_at = now()
          where id = $2
          returning *`,
        [totalMinutes, timesheet.id]
      )
      const { rows: savedEntries } = await client.query(
        'select * from timesheet_entries where timesheet_id = $1 order by start_at asc',
        [timesheet.id]
      )

      await client.query(
        `insert into sync_logs (
           client_event_id, username, device_id, entity_type, payload_hash,
           target_entity_id, status, client_timestamp, detail
         )
         values ($1,$2,$3,'timesheet',$4,$5,'applied',$6,'')`,
        [clientEventId, userCtx.username, String(deviceId || '').slice(0, 80), payloadHash, timesheet.id, clientTsIso]
      )

      await client.query('COMMIT')
      return {
        status: 200,
        ok: true,
        statusText: 'applied',
        targetEntityId: timesheet.id,
        record: { ...normalizeRowDates(updatedTs[0]), entries: savedEntries },
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      if (err?.code === '23505') {
        return { status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'Konflik duplikat timesheet/entry.' }
      }
      throw err
    } finally {
      client.release()
    }
  }

  async function handle(req, res, pathname, parsedUrl) {
    if (!pathname.startsWith('/api/v1/field/')) return false

    // 1. Auth Refresh & Logout (D-1 + SEC-P2A-03 + SEC-P2A-04)
    if (pathname === '/api/v1/field/auth/refresh') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Hanya POST yang diizinkan.')
        return true
      }
      if (!isSameOriginOrAllowed(req, allowedOrigins) || !hasFieldCsrfHeader(req)) {
        sendFieldError(
          sendJson,
          res,
          403,
          'FORBIDDEN',
          'Origin tidak diizinkan atau header X-Requested-With: SiDANDI-Field tidak ditemukan.'
        )
        return true
      }
      const cookies = parseCookies(req.headers.cookie)
      const rt = cookies[FIELD_REFRESH_COOKIE_NAME]
      if (!rt) {
        sendFieldError(sendJson, res, 401, 'UNAUTHORIZED', 'Refresh cookie tidak ditemukan.')
        return true
      }
      const incomingDeviceId = String(req.headers['x-device-id'] || '').trim() || null
      const rotated = await rotateFieldRefreshSession(rt, incomingDeviceId)
      if (!rotated) {
        clearFieldRefreshCookie(req, res)
        sendFieldError(sendJson, res, 401, 'UNAUTHORIZED', 'Sesi refresh tidak valid atau telah berakhir.')
        return true
      }
      setFieldRefreshCookie(req, res, rotated.refreshToken, rotated.refreshMaxAgeSec)
      sendJson(res, 200, {
        ok: true,
        token: rotated.token,
        accessExpiresAt: new Date(rotated.accessExpiresAt).toISOString(),
        clientType: 'field',
        username: rotated.username,
        role: rotated.role,
        namaLengkap: rotated.namaLengkap,
      })
      return true
    }

    if (pathname === '/api/v1/field/auth/logout') {
      if (req.method !== 'POST') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Hanya POST yang diizinkan.')
        return true
      }
      const identity = await resolveIdentity(req)
      if (identity) {
        await destroySession(identity.token)
      }
      // SEC-P2A-03: Also revoke refresh session by cookie even when access token is expired/absent
      const cookies = parseCookies(req.headers.cookie)
      const rt = cookies[FIELD_REFRESH_COOKIE_NAME]
      if (rt && typeof destroyFieldSessionByRefreshToken === 'function') {
        await destroyFieldSessionByRefreshToken(rt)
      }
      clearFieldRefreshCookie(req, res)
      sendJson(res, 200, { ok: true })
      return true
    }

    // All remaining /api/v1/field/* endpoints require Bearer identity & PostgreSQL
    const identity = await requireIdentity(req, res)
    if (!identity) return true

    const dbPool = getDbPool()
    if (!dbPool) {
      sendFieldError(sendJson, res, 503, 'SERVICE_UNAVAILABLE', 'PostgreSQL belum aktif (DATABASE_URL belum diatur).')
      return true
    }

    const userCtx = await loadUserFieldContext(dbPool, req, identity)
    const reqDeviceId = String(req.headers['x-device-id'] || '').trim().slice(0, 80)

    // 2. GET /api/v1/field/me (D-7: All active assignments across companies)
    if (pathname === '/api/v1/field/me') {
      if (req.method !== 'GET') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Hanya GET yang diizinkan.')
        return true
      }
      let activeAssignments = []
      if (userCtx.employeeId) {
        const { rows } = await dbPool.query(
          `select pa.id, pa.company_id, pa.project_id, pa.employee_id,
                  pa.assignment_role, pa.field_role, pa.replaced_employee_id, pa.replacement_reason,
                  pa.supervisor_username, pa.start_date, pa.end_date, pa.status,
                  p.kode as project_code, p.nama as project_name, p.timezone as project_timezone,
                  p.site_lat, p.site_lng, p.geofence_radius_m,
                  c.code as company_code, c.name as company_name
             from project_assignments pa
             join projects p on p.id = pa.project_id
             join companies c on c.id = pa.company_id
            where pa.employee_id = $1 and pa.status = 'active'
            order by pa.start_date desc, pa.created_at desc`,
          [userCtx.employeeId]
        )
        activeAssignments = rows.map(normalizeRowDates)
      }
      sendJson(res, 200, {
        ok: true,
        user: {
          username: userCtx.username,
          role: userCtx.globalRole,
          namaLengkap: userCtx.namaLengkap,
          employeeId: userCtx.employeeId,
          employeeName: userCtx.employeeName,
          employeePosition: userCtx.employeePosition,
          isSupervisor: userCtx.isSupervisor,
          isFieldOperator: userCtx.isFieldOperator,
          isOfficeAdmin: userCtx.isOfficeAdmin,
          memberships: userCtx.memberships,
        },
        assignments: activeAssignments,
      })
      return true
    }

    // 3. /api/v1/field/assignments & /api/v1/field/assignments/:id
    if (pathname === '/api/v1/field/assignments') {
      if (req.method === 'GET') {
        const includeInactive = parsedUrl.searchParams.get('includeInactive') === 'true'
        const companyFilter = String(parsedUrl.searchParams.get('companyId') || '').trim().toLowerCase()
        const projectFilterRaw = parsedUrl.searchParams.get('projectId')
        const projectFilter = projectFilterRaw ? Number(projectFilterRaw) : null

        let query = `
          select pa.*, p.kode as project_code, p.nama as project_name, p.timezone as project_timezone,
                 p.site_lat, p.site_lng, p.geofence_radius_m,
                 e.nama as employee_name, e.jabatan as employee_position,
                 a.username as employee_username,
                 c.code as company_code, c.name as company_name
            from project_assignments pa
            join projects p on p.id = pa.project_id
            join employees e on e.id = pa.employee_id
            left join accounts a on a.employee_id = pa.employee_id
            join companies c on c.id = pa.company_id
           where 1=1`
        const params = []

        if (!includeInactive) query += " and pa.status = 'active'"
        if (companyFilter) {
          params.push(companyFilter)
          query += ` and pa.company_id = $${params.length}`
        }
        if (projectFilter && Number.isInteger(projectFilter) && projectFilter > 0) {
          params.push(projectFilter)
          query += ` and pa.project_id = $${params.length}`
        }

        if (!userCtx.isDev) {
          const scopeClauses = []
          if (userCtx.adminCompanyIds.length > 0) {
            params.push(userCtx.adminCompanyIds)
            scopeClauses.push(`pa.company_id = any($${params.length}::text[])`)
          }
          const visibleProjectIds = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
          if (visibleProjectIds.length > 0) {
            params.push(visibleProjectIds)
            scopeClauses.push(`pa.project_id = any($${params.length}::integer[])`)
          }
          if (userCtx.employeeId) {
            params.push(userCtx.employeeId)
            scopeClauses.push(`pa.employee_id = $${params.length}`)
          }
          if (scopeClauses.length === 0) {
            sendJson(res, 200, { ok: true, items: [] })
            return true
          }
          query += ` and (${scopeClauses.join(' or ')})`
        }

        query += " order by (pa.status = 'active') desc, pa.start_date desc, pa.created_at desc limit 500"
        const { rows } = await dbPool.query(query, params)
        sendJson(res, 200, { ok: true, items: rows.map(normalizeRowDates) })
        return true
      }

      if (req.method === 'POST') {
        const body = await parseJsonBody(req, res, 64 * 1024)
        if (!body) return true

        const companyId = String(body.companyId || '').trim().toLowerCase()
        const projectId = Number(body.projectId)
        const employeeId = Number(body.employeeId)
        const assignmentRole = String(body.assignmentRole || 'primary').trim().toLowerCase()
        const fieldRole = String(body.fieldRole || 'tenaga_ahli').trim().toLowerCase()
        const rawReplacedId =
          body.replacedEmployeeId !== undefined && body.replacedEmployeeId !== null && body.replacedEmployeeId !== ''
            ? Number(body.replacedEmployeeId)
            : null
        const rawReplacementReason = String(body.replacementReason || '').trim().slice(0, 500)
        const loanId = body.loanId ? String(body.loanId).trim() : null
        const supervisorUsername = body.supervisorUsername ? String(body.supervisorUsername).trim().toLowerCase() : null
        const startDate = String(body.startDate || getLocalDateInTimezone(new Date(), 'Asia/Jakarta')).trim()
        const endDate = String(body.endDate || '').trim()

        if (!['nkp', 'phl'].includes(companyId)) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "companyId harus 'nkp' atau 'phl'.")
          return true
        }
        if (!userCtx.isDev && !userCtx.adminCompanyIds.includes(companyId)) {
          sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Hanya Admin perusahaan terkait atau DEV yang dapat membuat penugasan proyek.')
          return true
        }
        if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(employeeId) || employeeId <= 0) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'projectId dan employeeId wajib berupa integer positif.')
          return true
        }
        if (!['primary', 'replacement'].includes(assignmentRole)) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "assignmentRole harus 'primary' atau 'replacement'.")
          return true
        }
        if (!isValidFieldRole(fieldRole)) {
          sendFieldError(
            sendJson,
            res,
            400,
            'VALIDATION_ERROR',
            "fieldRole harus 'supervisor_engineer', 'operator_komputer', atau 'tenaga_ahli'."
          )
          return true
        }
        if (!isValidDateYmd(startDate) || !isValidDateYmd(endDate)) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'startDate dan endDate wajib berformat YYYY-MM-DD.')
          return true
        }
        if (endDate < startDate) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'endDate tidak boleh sebelum startDate.')
          return true
        }

        // Gate 3 Rule D: supervisor_engineer uses supervisor_username = NULL (approved by PIC Kantor)
        if (fieldRole === 'supervisor_engineer' && supervisorUsername !== null) {
          sendFieldError(
            sendJson,
            res,
            400,
            'VALIDATION_ERROR',
            'Penugasan supervisor_engineer harus menggunakan supervisorUsername = null (disetujui PIC Kantor).'
          )
          return true
        }

        // Gate 3 Rule E: Replacement metadata rules
        let replacedEmployeeId = null
        let replacementReason = ''
        if (assignmentRole === 'replacement') {
          if (!Number.isInteger(rawReplacedId) || rawReplacedId <= 0) {
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'replacedEmployeeId wajib diisi untuk penugasan replacement.')
            return true
          }
          if (rawReplacedId === employeeId) {
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'replacedEmployeeId tidak boleh sama dengan employeeId.')
            return true
          }
          if (!rawReplacementReason) {
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'replacementReason wajib diisi untuk penugasan replacement.')
            return true
          }
          replacedEmployeeId = rawReplacedId
          replacementReason = rawReplacementReason
        }

        // Gate 3 Rule A: Project exists & project-company consistency (SEC-P2A-01)
        const { rows: projRows } = await dbPool.query(
          'select id, company_id from projects where id = $1 limit 1',
          [projectId]
        )
        const proj = projRows[0]
        if (!proj) {
          sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Proyek tidak ditemukan.')
          return true
        }
        const projCo = String(proj.company_id || 'shared').trim().toLowerCase()
        if (projCo !== 'shared' && projCo !== companyId) {
          sendFieldError(
            sendJson,
            res,
            403,
            'PROJECT_COMPANY_MISMATCH',
            `Proyek milik perusahaan '${projCo}' tidak dapat ditugaskan di bawah perusahaan '${companyId}'.`
          )
          return true
        }

        // Gate 3 Rule B: Employee exists & employee-company eligibility
        const { rows: empRows } = await dbPool.query(
          'select id, home_company_id, pool_scope from employees where id = $1 limit 1',
          [employeeId]
        )
        const emp = empRows[0]
        if (!emp) {
          sendFieldError(sendJson, res, 404, 'EMPLOYEE_NOT_FOUND', 'Pegawai tidak ditemukan.')
          return true
        }
        const empHomeCo = emp.home_company_id ? String(emp.home_company_id).trim().toLowerCase() : null
        const empPool = String(emp.pool_scope || 'shared').trim().toLowerCase()
        let empEligible = empPool === 'shared' || empHomeCo === null || empHomeCo === companyId
        if (!empEligible) {
          const { rows: loanRows } = await dbPool.query(
            `select 1 from employee_loans
              where employee_id = $1 and borrower_company_id = $2 and status = 'approved'
              limit 1`,
            [employeeId, companyId]
          )
          empEligible = loanRows.length > 0
        }
        if (!empEligible) {
          sendFieldError(
            sendJson,
            res,
            403,
            'EMPLOYEE_COMPANY_MISMATCH',
            `Pegawai milik perusahaan '${empHomeCo}' (private) tidak dapat ditugaskan pada perusahaan '${companyId}' tanpa KSO disetujui.`
          )
          return true
        }

        // Gate 3 Rule D: Validate supervisor account exists & forbid self-supervisor
        if (supervisorUsername) {
          const { rows: supAccRows } = await dbPool.query(
            'select username, employee_id from accounts where lower(username) = lower($1) limit 1',
            [supervisorUsername]
          )
          const supAcc = supAccRows[0]
          if (!supAcc) {
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Akun supervisorUsername tidak ditemukan.')
            return true
          }
          if (supAcc.employee_id !== null && Number(supAcc.employee_id) === employeeId) {
            sendFieldError(
              sendJson,
              res,
              400,
              'SELF_SUPERVISOR_NOT_ALLOWED',
              'Pegawai tidak dapat ditetapkan sebagai supervisor bagi dirinya sendiri.'
            )
            return true
          }
        }

        // Gate 3 Rule E: Validate replacedEmployeeId exists in the same project & company
        if (assignmentRole === 'replacement') {
          const { rows: repRows } = await dbPool.query(
            `select 1 from project_assignments
              where project_id = $1 and company_id = $2 and employee_id = $3
              limit 1`,
            [projectId, companyId, replacedEmployeeId]
          )
          if (repRows.length === 0) {
            sendFieldError(
              sendJson,
              res,
              400,
              'REPLACED_EMPLOYEE_NOT_IN_PROJECT',
              'replacedEmployeeId tidak memiliki penugasan pada proyek dan perusahaan yang sama.'
            )
            return true
          }
        }

        // Gate 3 Rule F: Prevent overlapping active assignment for same (project_id, employee_id)
        const { rows: overlapRows } = await dbPool.query(
          `select id from project_assignments
            where project_id = $1 and employee_id = $2 and status = 'active'
              and start_date <= $4::date and end_date >= $3::date
            limit 1`,
          [projectId, employeeId, startDate, endDate]
        )
        if (overlapRows.length > 0) {
          sendFieldError(
            sendJson,
            res,
            409,
            'DUPLICATE_ACTIVE_ASSIGNMENT',
            'Pegawai sudah memiliki penugasan aktif yang tumpang tindih pada proyek ini.'
          )
          return true
        }

        try {
          const id = crypto.randomUUID()
          const { rows } = await dbPool.query(
            `insert into project_assignments (
               id, company_id, project_id, employee_id, assignment_role, field_role,
               replaced_employee_id, replacement_reason, loan_id,
               supervisor_username, start_date, end_date, status, created_by
             )
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13)
             returning *`,
            [
              id,
              companyId,
              projectId,
              employeeId,
              assignmentRole,
              fieldRole,
              replacedEmployeeId,
              replacementReason,
              loanId,
              supervisorUsername,
              startDate,
              endDate,
              userCtx.username,
            ]
          )
          sendJson(res, 201, { ok: true, item: normalizeRowDates(rows[0]) })
        } catch (err) {
          if (err?.code === '23505') {
            sendFieldError(sendJson, res, 409, 'CONFLICT', 'Penugasan proyek duplikat.')
            return true
          }
          if (err?.code === '23503') {
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Referensi projectId, employeeId, atau supervisorUsername tidak ditemukan.')
            return true
          }
          throw err
        }
        return true
      }

      sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
      return true
    }

    const assignPatchMatch = pathname.match(/^\/api\/v1\/field\/assignments\/([^/]+)$/)
    if (assignPatchMatch && req.method === 'PATCH') {
      const assignId = decodeURIComponent(assignPatchMatch[1])
      if (!isValidUuid(assignId)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'ID assignment tidak valid.')
        return true
      }
      const { rows: found } = await dbPool.query('select * from project_assignments where id = $1 limit 1', [assignId])
      if (found.length === 0) {
        sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Penugasan proyek tidak ditemukan.')
        return true
      }
      const existing = found[0]
      if (!userCtx.isDev && !userCtx.adminCompanyIds.includes(String(existing.company_id || '').toLowerCase())) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Anda tidak memiliki izin mengubah penugasan perusahaan ini.')
        return true
      }

      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true

      const nextRole =
        body.assignmentRole !== undefined
          ? String(body.assignmentRole).trim().toLowerCase()
          : existing.assignment_role
      const nextFieldRole =
        body.fieldRole !== undefined
          ? String(body.fieldRole).trim().toLowerCase()
          : existing.field_role
      const nextSup =
        body.supervisorUsername !== undefined
          ? body.supervisorUsername
            ? String(body.supervisorUsername).trim().toLowerCase()
            : null
          : existing.supervisor_username
      const rawNextReplaced =
        body.replacedEmployeeId !== undefined
          ? body.replacedEmployeeId !== null && body.replacedEmployeeId !== ''
            ? Number(body.replacedEmployeeId)
            : null
          : existing.replaced_employee_id
      const rawNextReason =
        body.replacementReason !== undefined
          ? String(body.replacementReason || '').trim().slice(0, 500)
          : existing.replacement_reason
      const existingStart = formatPgDateYmd(existing.start_date)
      const nextEnd =
        body.endDate !== undefined
          ? String(body.endDate || '').trim()
          : formatPgDateYmd(existing.end_date)
      const nextStatus =
        body.status !== undefined ? String(body.status).trim().toLowerCase() : existing.status

      if (!['primary', 'replacement'].includes(nextRole)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "assignmentRole harus 'primary' atau 'replacement'.")
        return true
      }
      if (!isValidFieldRole(nextFieldRole)) {
        sendFieldError(
          sendJson,
          res,
          400,
          'VALIDATION_ERROR',
          "fieldRole harus 'supervisor_engineer', 'operator_komputer', atau 'tenaga_ahli'."
        )
        return true
      }
      if (!['active', 'ended', 'cancelled'].includes(nextStatus)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "status harus 'active', 'ended', atau 'cancelled'.")
        return true
      }
      if (!isValidDateYmd(nextEnd) || (existingStart && nextEnd < existingStart)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'endDate harus berformat YYYY-MM-DD dan tidak boleh sebelum startDate.')
        return true
      }
      if (nextFieldRole === 'supervisor_engineer' && nextSup !== null) {
        sendFieldError(
          sendJson,
          res,
          400,
          'VALIDATION_ERROR',
          'Penugasan supervisor_engineer harus menggunakan supervisorUsername = null.'
        )
        return true
      }
      if (nextSup) {
        const { rows: supAccRows } = await dbPool.query(
          'select username, employee_id from accounts where lower(username) = lower($1) limit 1',
          [nextSup]
        )
        const supAcc = supAccRows[0]
        if (!supAcc) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Akun supervisorUsername tidak ditemukan.')
          return true
        }
        if (supAcc.employee_id !== null && Number(supAcc.employee_id) === Number(existing.employee_id)) {
          sendFieldError(
            sendJson,
            res,
            400,
            'SELF_SUPERVISOR_NOT_ALLOWED',
            'Pegawai tidak dapat ditetapkan sebagai supervisor bagi dirinya sendiri.'
          )
          return true
        }
      }

      let nextReplacedId = null
      let nextReason = ''
      if (nextRole === 'replacement') {
        if (!Number.isInteger(rawNextReplaced) || rawNextReplaced <= 0 || rawNextReplaced === Number(existing.employee_id)) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'replacedEmployeeId wajib valid dan berbeda dari employeeId.')
          return true
        }
        if (!rawNextReason) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'replacementReason wajib diisi untuk penugasan replacement.')
          return true
        }
        nextReplacedId = rawNextReplaced
        nextReason = rawNextReason
      }

      const { rows: updated } = await dbPool.query(
        `update project_assignments
            set assignment_role = $1,
                field_role = $2,
                supervisor_username = $3,
                replaced_employee_id = $4,
                replacement_reason = $5,
                end_date = $6,
                status = $7,
                updated_at = now()
          where id = $8
          returning *`,
        [nextRole, nextFieldRole, nextSup, nextReplacedId, nextReason, nextEnd, nextStatus, assignId]
      )
      sendJson(res, 200, { ok: true, item: normalizeRowDates(updated[0]) })
      return true
    }

    // 4. POST /api/v1/field/media & GET /api/v1/field/media/:id (AUD-09 Reserve-First, <=1MB JPEG/WebP)
    if (pathname === '/api/v1/field/media' && req.method === 'POST') {
      if (!userCtx.employeeId) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Akun Anda belum terhubung dengan data pegawai (employee_id).')
        return true
      }
      const body = await parseJsonBody(req, res, 2 * 1024 * 1024)
      if (!body) return true

      const companyId = String(body.companyId || '').trim().toLowerCase()
      const dataBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim()

      if (!['nkp', 'phl'].includes(companyId)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "companyId harus 'nkp' atau 'phl'.")
        return true
      }
      if (!dataBase64) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'dataBase64 wajib diisi.')
        return true
      }

      // Ensure employee has an active assignment in this company
      const { rows: coCheck } = await dbPool.query(
        "select 1 from project_assignments where employee_id = $1 and company_id = $2 and status = 'active' limit 1",
        [userCtx.employeeId, companyId]
      )
      if (coCheck.length === 0 && !userCtx.isDev) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Anda tidak memiliki penugasan aktif pada perusahaan ini.')
        return true
      }

      const buf = Buffer.from(dataBase64, 'base64')
      if (buf.length === 0 || buf.length > FIELD_MAX_MEDIA_BYTES) {
        sendFieldError(sendJson, res, 413, 'PAYLOAD_TOO_LARGE', 'Ukuran media maksimal 1 MB (1.048.576 bytes).')
        return true
      }
      const detected = detectImageMimeFromBytes(buf)
      if (!detected) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Format gambar tidak didukung (hanya JPEG atau WebP valid).')
        return true
      }

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
      const mediaId = crypto.randomUUID()
      const r2Key = buildFieldMediaKey(companyId, userCtx.employeeId, mediaId, detected.ext)
      if (!isValidScopedR2Key(r2Key, 'Field/', [companyId])) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'R2 object key tidak valid.')
        return true
      }

      // Reserve-first: insert status='staged'
      const { rows: stagedRows } = await dbPool.query(
        `insert into field_media (id, company_id, employee_id, r2_key, mime_type, size_bytes, sha256, status)
         values ($1,$2,$3,$4,$5,$6,$7,'staged')
         returning id, company_id, employee_id, r2_key, mime_type, size_bytes, sha256, status, created_at`,
        [mediaId, companyId, userCtx.employeeId, r2Key, detected.mime, buf.length, sha256]
      )

      try {
        const r2Client = getR2Client()
        const s3 = typeof getS3Commands === 'function' ? getS3Commands() : null
        if (r2Client && r2BucketName && s3?.PutObjectCommand) {
          await r2Client.send(
            new s3.PutObjectCommand({
              Bucket: r2BucketName,
              Key: r2Key,
              Body: buf,
              ContentType: detected.mime,
            })
          )
        } else if (localFieldMediaDir) {
          const fullLocal = path.join(localFieldMediaDir, r2Key)
          await fsp.mkdir(path.dirname(fullLocal), { recursive: true })
          await fsp.writeFile(fullLocal, buf)
        } else {
          throw new Error('No R2 or local media storage configured')
        }
      } catch {
        await dbPool.query("update field_media set status = 'deleted' where id = $1", [mediaId]).catch(() => {})
        sendFieldError(sendJson, res, 503, 'MEDIA_STORAGE_UNAVAILABLE', 'Penyimpanan media sementara tidak tersedia.')
        return true
      }

      sendJson(res, 201, { ok: true, media: stagedRows[0] })
      return true
    }

    const mediaGetMatch = pathname.match(/^\/api\/v1\/field\/media\/([^/]+)$/)
    if (mediaGetMatch && req.method === 'GET') {
      const mediaId = decodeURIComponent(mediaGetMatch[1])
      if (!isValidUuid(mediaId)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Media ID tidak valid.')
        return true
      }
      const { rows } = await dbPool.query(
        "select * from field_media where id = $1 and status in ('staged', 'attached') limit 1",
        [mediaId]
      )
      const media = rows[0]
      if (!media) {
        sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Media tidak ditemukan.')
        return true
      }

      const isOwner = userCtx.employeeId && Number(media.employee_id) === userCtx.employeeId
      const isCompanyAdmin = userCtx.adminCompanyIds.includes(String(media.company_id || '').toLowerCase())
      let isProjectTeamReviewer = false
      if (!userCtx.isDev && !isOwner && !isCompanyAdmin) {
        const visibleProjects = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
        if (visibleProjects.length > 0) {
          const { rows: teamCheck } = await dbPool.query(
            `select 1 from project_assignments
              where employee_id = $1 and project_id = any($2::integer[])
              limit 1`,
            [media.employee_id, visibleProjects]
          )
          isProjectTeamReviewer = teamCheck.length > 0
        }
      }

      if (!userCtx.isDev && !isOwner && !isCompanyAdmin && !isProjectTeamReviewer) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Anda tidak memiliki izin mengakses media ini.')
        return true
      }

      if (!isValidScopedR2Key(media.r2_key, 'Field/', [media.company_id])) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'R2 key media tidak lolos validasi keamanan.')
        return true
      }

      try {
        const r2Client = getR2Client()
        const s3 = typeof getS3Commands === 'function' ? getS3Commands() : null
        let buf = null
        if (r2Client && r2BucketName && s3?.GetObjectCommand) {
          const resp = await r2Client.send(
            new s3.GetObjectCommand({ Bucket: r2BucketName, Key: media.r2_key })
          )
          const chunks = []
          for await (const chunk of resp.Body) chunks.push(chunk)
          buf = Buffer.concat(chunks)
        } else if (localFieldMediaDir) {
          buf = await fsp.readFile(path.join(localFieldMediaDir, media.r2_key))
        }
        if (!buf) {
          sendFieldError(sendJson, res, 503, 'MEDIA_STORAGE_UNAVAILABLE', 'Media tidak dapat dibaca.')
          return true
        }
        res.writeHead(200, {
          'Content-Type': media.mime_type,
          'Content-Length': String(buf.length),
          'Cache-Control': 'private, no-store',
        })
        res.end(buf)
      } catch {
        sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'File media tidak ditemukan di penyimpanan.')
      }
      return true
    }

    // 5. POST / GET /api/v1/field/attendances
    if (pathname === '/api/v1/field/attendances') {
      if (req.method === 'POST') {
        const body = await parseJsonBody(req, res, 64 * 1024)
        if (!body) return true
        const result = await processAttendanceEvent(dbPool, userCtx, body, reqDeviceId)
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

      if (req.method === 'GET') {
        const assignmentId = String(parsedUrl.searchParams.get('assignmentId') || '').trim()
        const fromDate = String(parsedUrl.searchParams.get('from') || '').trim()
        const toDate = String(parsedUrl.searchParams.get('to') || '').trim()

        let query = `
          select a.*, pa.project_id, pa.assignment_role, p.kode as project_code, p.nama as project_name,
                 e.nama as employee_name, e.jabatan as employee_position
            from attendances a
            join project_assignments pa on pa.id = a.assignment_id
            join projects p on p.id = pa.project_id
            join employees e on e.id = a.employee_id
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

        if (!userCtx.isDev) {
          const scopeClauses = []
          if (userCtx.adminCompanyIds.length > 0) {
            params.push(userCtx.adminCompanyIds)
            scopeClauses.push(`a.company_id = any($${params.length}::text[])`)
          }
          const visibleProjects = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
          if (visibleProjects.length > 0) {
            params.push(visibleProjects)
            scopeClauses.push(`pa.project_id = any($${params.length}::integer[])`)
          }
          if (userCtx.employeeId) {
            params.push(userCtx.employeeId)
            scopeClauses.push(`a.employee_id = $${params.length}`)
          }
          if (scopeClauses.length === 0) {
            sendJson(res, 200, { ok: true, items: [] })
            return true
          }
          query += ` and (${scopeClauses.join(' or ')})`
        }

        query += ' order by a.work_date desc, a.client_timestamp desc limit 500'
        const { rows } = await dbPool.query(query, params)
        sendJson(res, 200, { ok: true, items: rows.map(normalizeRowDates) })
        return true
      }

      sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
      return true
    }

    // 6. PUT / GET /api/v1/field/timesheets
    if (pathname === '/api/v1/field/timesheets') {
      if (req.method === 'PUT') {
        const body = await parseJsonBody(req, res, 256 * 1024)
        if (!body) return true
        const result = await processTimesheetUpsert(dbPool, userCtx, body, reqDeviceId)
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

      if (req.method === 'GET') {
        const assignmentId = String(parsedUrl.searchParams.get('assignmentId') || '').trim()
        const statusFilter = String(parsedUrl.searchParams.get('status') || '').trim().toLowerCase()
        const fromDate = String(parsedUrl.searchParams.get('from') || '').trim()
        const toDate = String(parsedUrl.searchParams.get('to') || '').trim()

        let query = `
          select t.*, pa.project_id, pa.assignment_role, pa.supervisor_username,
                 p.kode as project_code, p.nama as project_name, p.timezone as project_timezone,
                 e.nama as employee_name, e.jabatan as employee_position
            from timesheets t
            join project_assignments pa on pa.id = t.assignment_id
            join projects p on p.id = pa.project_id
            join employees e on e.id = t.employee_id
           where 1=1`
        const params = []

        if (assignmentId && isValidUuid(assignmentId)) {
          params.push(assignmentId)
          query += ` and t.assignment_id = $${params.length}`
        }
        if (['draft', 'submitted', 'approved', 'rejected'].includes(statusFilter)) {
          params.push(statusFilter)
          query += ` and t.status = $${params.length}`
        }
        if (fromDate && isValidDateYmd(fromDate)) {
          params.push(fromDate)
          query += ` and t.work_date >= $${params.length}`
        }
        if (toDate && isValidDateYmd(toDate)) {
          params.push(toDate)
          query += ` and t.work_date <= $${params.length}`
        }

        if (!userCtx.isDev) {
          const scopeClauses = []
          if (userCtx.adminCompanyIds.length > 0) {
            params.push(userCtx.adminCompanyIds)
            scopeClauses.push(`t.company_id = any($${params.length}::text[])`)
          }
          const visibleProjects = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
          if (visibleProjects.length > 0) {
            params.push(visibleProjects)
            scopeClauses.push(`pa.project_id = any($${params.length}::integer[])`)
          }
          if (userCtx.employeeId) {
            params.push(userCtx.employeeId)
            scopeClauses.push(`t.employee_id = $${params.length}`)
          }
          if (scopeClauses.length === 0) {
            sendJson(res, 200, { ok: true, items: [] })
            return true
          }
          query += ` and (${scopeClauses.join(' or ')})`
        }

        query += ' order by t.work_date desc, t.created_at desc limit 300'
        const { rows: tsRows } = await dbPool.query(query, params)
        if (tsRows.length === 0) {
          sendJson(res, 200, { ok: true, items: [] })
          return true
        }

        const tsIds = tsRows.map((r) => r.id)
        const { rows: entryRows } = await dbPool.query(
          'select * from timesheet_entries where timesheet_id = any($1::uuid[]) order by start_at asc',
          [tsIds]
        )
        const byTs = new Map()
        for (const e of entryRows) {
          if (!byTs.has(e.timesheet_id)) byTs.set(e.timesheet_id, [])
          byTs.get(e.timesheet_id).push(e)
        }
        sendJson(res, 200, {
          ok: true,
          items: tsRows.map((r) => ({ ...normalizeRowDates(r), entries: byTs.get(r.id) || [] })),
        })
        return true
      }

      sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
      return true
    }

    // 7. POST /api/v1/field/timesheets/submit-batch (AUD-08, YYYY-MM batch_period)
    if (pathname === '/api/v1/field/timesheets/submit-batch' && req.method === 'POST') {
      if (!userCtx.employeeId) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Akun Anda belum terhubung dengan data pegawai (employee_id).')
        return true
      }
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true

      const batchPeriod = String(body.batchPeriod || '').trim()
      const timesheetIds = Array.isArray(body.timesheetIds)
        ? [...new Set(body.timesheetIds.map((id) => String(id || '').trim()))]
        : []
      const remarks = String(body.remarks || '').trim().slice(0, 500)

      if (!isValidBatchPeriod(batchPeriod)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'batchPeriod wajib berformat YYYY-MM.')
        return true
      }
      if (timesheetIds.length === 0 || timesheetIds.some((id) => !isValidUuid(id))) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'timesheetIds wajib berisi minimal 1 UUID valid.')
        return true
      }

      const client = await dbPool.connect()
      try {
        await client.query('BEGIN')
        const { rows: tsRows } = await client.query(
          `select t.*, p.timezone as project_timezone,
                  (select count(*)::int from timesheet_entries te where te.timesheet_id = t.id) as entry_count
             from timesheets t
             join project_assignments pa on pa.id = t.assignment_id
             join projects p on p.id = pa.project_id
            where t.id = any($1::uuid[])
            for update of t`,
          [timesheetIds]
        )

        if (tsRows.length !== timesheetIds.length) {
          await client.query('ROLLBACK')
          sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Sebagian timesheet tidak ditemukan.')
          return true
        }

        const submissionBatchId = crypto.randomUUID()
        const updatedItems = []

        for (const ts of tsRows) {
          if (Number(ts.employee_id) !== userCtx.employeeId) {
            await client.query('ROLLBACK')
            sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Anda hanya dapat mengajukan timesheet milik Anda sendiri.')
            return true
          }
          if (ts.status !== 'draft' && ts.status !== 'rejected') {
            await client.query('ROLLBACK')
            sendFieldError(sendJson, res, 409, 'TIMESHEET_LOCKED', `Timesheet ${ts.id} berstatus '${ts.status}' dan tidak dapat diajukan ulang.`)
            return true
          }
          if (Number(ts.entry_count || 0) < 1) {
            await client.query('ROLLBACK')
            sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', `Timesheet ${ts.id} belum memiliki aktivitas.`)
            return true
          }
          const wdStr = formatPgDateYmd(ts.work_date)
          const backdateCheck = validateBackdateWindow(wdStr, normalizeProjectTimezone(ts.project_timezone))
          if (!backdateCheck.ok) {
            await client.query('ROLLBACK')
            sendFieldError(sendJson, res, 422, backdateCheck.code, backdateCheck.message)
            return true
          }

          const isRevision = ts.status === 'rejected'
          const nextRev = isRevision ? Number(ts.revision_no || 1) + 1 : Number(ts.revision_no || 1)

          const { rows: upd } = await client.query(
            `update timesheets
                set status = 'submitted',
                    batch_period = $1,
                    submission_batch_id = $2,
                    revision_no = $3,
                    rejection_remarks = '',
                    submitted_at = now(),
                    updated_at = now()
              where id = $4
              returning *`,
            [batchPeriod, submissionBatchId, nextRev, ts.id]
          )
          updatedItems.push(normalizeRowDates(upd[0]))

          if (isRevision) {
            await client.query(
              `insert into approvals (id, company_id, entity_type, entity_id, revision_no, action, actor_username, remarks)
               values ($1,$2,'timesheet',$3,$4,'revised',$5,$6)`,
              [crypto.randomUUID(), ts.company_id, ts.id, nextRev, userCtx.username, remarks]
            )
          }
          await client.query(
            `insert into approvals (id, company_id, entity_type, entity_id, revision_no, action, actor_username, remarks)
             values ($1,$2,'timesheet',$3,$4,'submitted',$5,$6)`,
            [crypto.randomUUID(), ts.company_id, ts.id, nextRev, userCtx.username, remarks]
          )
        }

        await client.query('COMMIT')
        sendJson(res, 200, {
          ok: true,
          submissionBatchId,
          batchPeriod,
          count: updatedItems.length,
          items: updatedItems,
        })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
      return true
    }

    // 8. POST /api/v1/field/timesheets/review-batch (D-4 + UD-02 + AUD-08)
    if (pathname === '/api/v1/field/timesheets/review-batch' && req.method === 'POST') {
      const body = await parseJsonBody(req, res, 64 * 1024)
      if (!body) return true

      const action = String(body.action || '').trim().toLowerCase()
      const timesheetIds = Array.isArray(body.timesheetIds)
        ? [...new Set(body.timesheetIds.map((id) => String(id || '').trim()))]
        : []
      const remarks = String(body.remarks || '').trim().slice(0, 500)

      if (action !== 'approve' && action !== 'reject') {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "action harus 'approve' atau 'reject'.")
        return true
      }
      if (action === 'reject' && !remarks) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'remarks wajib diisi saat menolak timesheet.')
        return true
      }
      if (timesheetIds.length === 0 || timesheetIds.some((id) => !isValidUuid(id))) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'timesheetIds wajib berisi minimal 1 UUID valid.')
        return true
      }

      const client = await dbPool.connect()
      try {
        await client.query('BEGIN')
        const { rows: tsRows } = await client.query(
          `select t.*, pa.supervisor_username, pa.company_id as assignment_company_id,
                  owner_acc.username as owner_username
             from timesheets t
             join project_assignments pa on pa.id = t.assignment_id
             left join accounts owner_acc on owner_acc.employee_id = t.employee_id
            where t.id = any($1::uuid[])
            for update of t`,
          [timesheetIds]
        )

        if (tsRows.length !== timesheetIds.length) {
          await client.query('ROLLBACK')
          sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Sebagian timesheet tidak ditemukan.')
          return true
        }

        // Atomic per-record authorization & state validation
        for (const ts of tsRows) {
          if (ts.status !== 'submitted') {
            await client.query('ROLLBACK')
            sendFieldError(
              sendJson,
              res,
              409,
              'TIMESHEET_LOCKED',
              `Timesheet ${ts.id} berstatus '${ts.status}' dan tidak dapat direview (hanya 'submitted').`
            )
            return true
          }

          const auth = evaluateTimesheetReviewAuth({
            reviewerUsername: userCtx.username,
            reviewerGlobalRole: userCtx.globalRole,
            reviewerCompanyRoles: userCtx.companyRoles,
            assignmentCompanyId: ts.assignment_company_id,
            assignmentSupervisorUsername: ts.supervisor_username,
            targetOwnerUsername: ts.owner_username,
          })
          if (!auth.allowed) {
            await client.query('ROLLBACK')
            sendFieldError(sendJson, res, 403, auth.code, auth.message)
            return true
          }
        }

        const updatedItems = []
        for (const ts of tsRows) {
          if (action === 'approve') {
            const { rows: upd } = await client.query(
              `update timesheets
                  set status = 'approved',
                      approved_by = $1,
                      approved_at = now(),
                      rejection_remarks = '',
                      updated_at = now()
                where id = $2
                returning *`,
              [userCtx.username, ts.id]
            )
            updatedItems.push(normalizeRowDates(upd[0]))
            await client.query(
              `insert into approvals (id, company_id, entity_type, entity_id, revision_no, action, actor_username, remarks)
               values ($1,$2,'timesheet',$3,$4,'approved',$5,$6)`,
              [crypto.randomUUID(), ts.company_id, ts.id, Number(ts.revision_no || 1), userCtx.username, remarks]
            )
          } else {
            const { rows: upd } = await client.query(
              `update timesheets
                  set status = 'rejected',
                      rejection_remarks = $1,
                      updated_at = now()
                where id = $2
                returning *`,
              [remarks, ts.id]
            )
            updatedItems.push(normalizeRowDates(upd[0]))
            await client.query(
              `insert into approvals (id, company_id, entity_type, entity_id, revision_no, action, actor_username, remarks)
               values ($1,$2,'timesheet',$3,$4,'rejected',$5,$6)`,
              [crypto.randomUUID(), ts.company_id, ts.id, Number(ts.revision_no || 1), userCtx.username, remarks]
            )
          }
        }

        await client.query('COMMIT')
        sendJson(res, 200, {
          ok: true,
          action,
          count: updatedItems.length,
          items: updatedItems,
        })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
      return true
    }

    // 9. POST /api/v1/field/sync/batch
    if (pathname === '/api/v1/field/sync/batch' && req.method === 'POST') {
      const body = await parseJsonBody(req, res, 1024 * 1024)
      if (!body) return true
      const events = Array.isArray(body.events) ? body.events : null
      if (!events || events.length === 0 || events.length > 50) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'events wajib berupa array berisi 1..50 item.')
        return true
      }

      const results = []
      for (const ev of events) {
        const kind = String(ev?.kind || '').trim().toLowerCase()
        const payload = ev?.payload && typeof ev.payload === 'object' ? ev.payload : {}
        const clientEventId = String(payload.clientEventId || ev?.clientEventId || '').trim()
        if (kind === 'attendance') {
          const r = await processAttendanceEvent(dbPool, userCtx, { ...payload, clientEventId }, reqDeviceId)
          results.push({
            clientEventId,
            kind,
            ok: Boolean(r.ok),
            status: r.status,
            code: r.code || r.statusText,
            targetEntityId: r.targetEntityId || null,
            ...(r.error ? { error: r.error } : {}),
          })
        } else if (kind === 'timesheet' || kind === 'timesheet_upsert') {
          const r = await processTimesheetUpsert(dbPool, userCtx, { ...payload, clientEventId }, reqDeviceId)
          results.push({
            clientEventId,
            kind,
            ok: Boolean(r.ok),
            status: r.status,
            code: r.code || r.statusText,
            targetEntityId: r.targetEntityId || null,
            ...(r.error ? { error: r.error } : {}),
          })
        } else {
          results.push({
            clientEventId,
            kind,
            ok: false,
            status: 400,
            code: 'VALIDATION_ERROR',
            error: "kind tidak dikenali (gunakan 'attendance' atau 'timesheet').",
          })
        }
      }

      sendJson(res, 200, { ok: true, results })
      return true
    }

    // 10. GET /api/v1/field/summary
    if (pathname === '/api/v1/field/summary' && req.method === 'GET') {
      const fromDate = String(parsedUrl.searchParams.get('from') || '').trim()
      const toDate = String(parsedUrl.searchParams.get('to') || '').trim()

      const params = []
      let attWhere = 'where 1=1'
      let tsWhere = 'where 1=1'

      if (fromDate && isValidDateYmd(fromDate)) {
        params.push(fromDate)
        attWhere += ` and a.work_date >= $${params.length}`
        tsWhere += ` and t.work_date >= $${params.length}`
      }
      if (toDate && isValidDateYmd(toDate)) {
        params.push(toDate)
        attWhere += ` and a.work_date <= $${params.length}`
        tsWhere += ` and t.work_date <= $${params.length}`
      }

      if (!userCtx.isDev) {
        const attClauses = []
        const tsClauses = []
        if (userCtx.adminCompanyIds.length > 0) {
          params.push(userCtx.adminCompanyIds)
          const idx = params.length
          attClauses.push(`a.company_id = any($${idx}::text[])`)
          tsClauses.push(`t.company_id = any($${idx}::text[])`)
        }
        const visibleProjects = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
        if (visibleProjects.length > 0) {
          params.push(visibleProjects)
          const idx = params.length
          attClauses.push(`pa.project_id = any($${idx}::integer[])`)
          tsClauses.push(`pa.project_id = any($${idx}::integer[])`)
        }
        if (userCtx.employeeId) {
          params.push(userCtx.employeeId)
          const idx = params.length
          attClauses.push(`a.employee_id = $${idx}`)
          tsClauses.push(`t.employee_id = $${idx}`)
        }
        if (attClauses.length === 0) {
          sendJson(res, 200, {
            ok: true,
            summary: { checkIns: 0, checkOuts: 0, timesheetsDraft: 0, timesheetsSubmitted: 0, timesheetsApproved: 0, timesheetsRejected: 0, totalMinutes: 0 },
          })
          return true
        }
        attWhere += ` and (${attClauses.join(' or ')})`
        tsWhere += ` and (${tsClauses.join(' or ')})`
      }

      const [attAgg, tsAgg] = await Promise.all([
        dbPool.query(
          `select
             count(*) filter (where a.attendance_type = 'check_in')::int as check_ins,
             count(*) filter (where a.attendance_type = 'check_out')::int as check_outs
             from attendances a
             join project_assignments pa on pa.id = a.assignment_id
            ${attWhere}`,
          params
        ),
        dbPool.query(
          `select
             count(*) filter (where t.status = 'draft')::int as draft_count,
             count(*) filter (where t.status = 'submitted')::int as submitted_count,
             count(*) filter (where t.status = 'approved')::int as approved_count,
             count(*) filter (where t.status = 'rejected')::int as rejected_count,
             coalesce(sum(t.total_minutes), 0)::int as total_minutes
             from timesheets t
             join project_assignments pa on pa.id = t.assignment_id
            ${tsWhere}`,
          params
        ),
      ])

      const a = attAgg.rows[0] || {}
      const t = tsAgg.rows[0] || {}
      sendJson(res, 200, {
        ok: true,
        summary: {
          checkIns: Number(a.check_ins || 0),
          checkOuts: Number(a.check_outs || 0),
          timesheetsDraft: Number(t.draft_count || 0),
          timesheetsSubmitted: Number(t.submitted_count || 0),
          timesheetsApproved: Number(t.approved_count || 0),
          timesheetsRejected: Number(t.rejected_count || 0),
          totalMinutes: Number(t.total_minutes || 0),
        },
      })
      return true
    }

    sendFieldError(sendJson, res, 404, 'NOT_FOUND', `Endpoint Field tidak ditemukan: ${pathname}`)
    return true
  }

  return { handle }
}
