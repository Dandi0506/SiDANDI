// SiDANDI Field API Router (/api/v1/field/*) — Phase 2A
// Authoritative Specification: Technical Specification v2.1 + UD-02 + UD-03 + AUD-03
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
  getLocalDateInTimezone,
  hasTimeOverlap,
  isFieldOperatorRole,
  isValidBatchPeriod,
  isValidDateYmd,
  isValidUuid,
  normalizeProjectTimezone,
  parseCookies,
  validateBackdateWindow,
  validateTimesheetEntryWindow,
} from '../fieldLogic.mjs'

const FIELD_REFRESH_COOKIE_NAME = 'sidandi_field_rt'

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

    // Projects where user is supervisor or operator komputer
    const [supRes, opRes] = await Promise.all([
      dbPool.query(
        `select distinct project_id, company_id
           from project_assignments
          where lower(supervisor_username) = lower($1) and is_active = true`,
        [identity.username]
      ),
      acc.employee_id
        ? dbPool.query(
            `select distinct project_id, company_id, role_in_project
               from project_assignments
              where employee_id = $1 and is_active = true`,
            [acc.employee_id]
          )
        : Promise.resolve({ rows: [] }),
    ])

    const supervisedProjectIds = supRes.rows.map((r) => r.project_id)
    const operatorProjectIds = opRes.rows
      .filter((r) => isFieldOperatorRole(r.role_in_project))
      .map((r) => r.project_id)

    return {
      username: acc.username,
      globalRole: String(acc.role || identity.role || 'user').toLowerCase(),
      namaLengkap: acc.nama_lengkap || '',
      employeeId: acc.employee_id || null,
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
      isSupervisor: supervisedProjectIds.length > 0,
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

  /** Transactional attendance handler (used by POST /attendances and POST /sync/batch). */
  async function processAttendanceEvent(dbPool, userCtx, body) {
    const clientEventId = String(body.clientEventId || '').trim()
    const assignmentId = String(body.assignmentId || '').trim()
    const type = String(body.type || '').trim().toLowerCase()
    const clientTimestampRaw = String(body.clientTimestamp || '').trim()
    const lat = body.lat !== undefined && body.lat !== null ? Number(body.lat) : null
    const lng = body.lng !== undefined && body.lng !== null ? Number(body.lng) : null
    const accuracyM = body.accuracyM !== undefined && body.accuracyM !== null ? Math.round(Number(body.accuracyM)) : null
    const photoMediaId = body.photoMediaId ? String(body.photoMediaId).trim() : null
    const photoBypassReason = body.photoBypassReason ? String(body.photoBypassReason).trim().slice(0, 300) : null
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
    if (type !== 'check_in' && type !== 'check_out') {
      return { status: 400, code: 'VALIDATION_ERROR', error: "type harus 'check_in' atau 'check_out'." }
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
    if (photoMediaId && !isValidUuid(photoMediaId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'photoMediaId harus berupa UUID valid.' }
    }
    if (explicitPairedCheckInId && !isValidUuid(explicitPairedCheckInId)) {
      return { status: 400, code: 'VALIDATION_ERROR', error: 'pairedCheckInId harus berupa UUID valid.' }
    }
    if (!photoMediaId && !photoBypassReason) {
      return {
        status: 400,
        code: 'VALIDATION_ERROR',
        error: 'Foto selfie (photoMediaId) wajib dilampirkan atau isi alasan bypass (photoBypassReason).',
      }
    }

    const payloadHash = computeCanonicalPayloadHash({
      assignmentId,
      type,
      clientTimestamp: new Date(clientTsMs).toISOString(),
      lat,
      lng,
      photoMediaId,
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
          record: existingAtt[0] || null,
        }
      }

      // Verify active project assignment owned by caller
      const { rows: assignRows } = await client.query(
        `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.is_active,
                pa.assigned_from, pa.assigned_until,
                p.timezone, p.site_lat, p.site_lng, p.geofence_radius_m
           from project_assignments pa
           join projects p on p.id = pa.project_id
          where pa.id = $1 and pa.employee_id = $2
          limit 1`,
        [assignmentId, userCtx.employeeId]
      )
      const assignment = assignRows[0]
      if (!assignment || !assignment.is_active) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_INACTIVE',
          error: 'Penugasan proyek tidak ditemukan atau sudah tidak aktif.',
        }
      }

      // Verify uploaded photo_media_id if supplied
      const flags = []
      if (photoMediaId) {
        const { rows: mediaRows } = await client.query(
          `select id, status, employee_id, company_id
             from field_media
            where id = $1 and employee_id = $2 and company_id = $3 and status = 'uploaded'
            limit 1`,
          [photoMediaId, userCtx.employeeId, assignment.company_id]
        )
        if (mediaRows.length === 0) {
          await client.query('ROLLBACK')
          return {
            status: 400,
            code: 'VALIDATION_ERROR',
            error: 'photoMediaId tidak valid atau belum selesai diunggah.',
          }
        }
      } else {
        flags.push('PHOTO_BYPASSED')
      }

      // Compute geofence distance
      let geofenceDistanceM = null
      if (
        lat !== null &&
        lng !== null &&
        assignment.site_lat !== null &&
        assignment.site_lng !== null
      ) {
        geofenceDistanceM = computeDistanceMeters(
          lat,
          lng,
          Number(assignment.site_lat),
          Number(assignment.site_lng)
        )
        const radius = Number(assignment.geofence_radius_m || 200)
        if (geofenceDistanceM > radius) {
          flags.push('OUT_OF_GEOFENCE')
        }
      }

      const projectTz = normalizeProjectTimezone(assignment.timezone)
      let workDate = getLocalDateInTimezone(new Date(clientTsMs), projectTz)
      let pairedCheckInId = null

      if (type === 'check_out') {
        // AUD-03: Must pair with an open check_in of the SAME employee & assignment
        let checkInRow = null
        if (explicitPairedCheckInId) {
          const { rows: ciRows } = await client.query(
            `select id, work_date, client_timestamp
               from attendances
              where id = $1 and employee_id = $2 and assignment_id = $3 and type = 'check_in'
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
                and ci.type = 'check_in'
                and ci.client_timestamp >= $3
                and ci.client_timestamp < $4
                and not exists (
                  select 1 from attendances co where co.paired_check_in_id = ci.id
                )
              order by ci.client_timestamp desc
              limit 1`,
            [userCtx.employeeId, assignment.id, cutoffIso, new Date(clientTsMs).toISOString()]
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
        // Overnight inheritance: check_out ALWAYS inherits work_date from paired check_in
        workDate =
          checkInRow.work_date instanceof Date
            ? checkInRow.work_date.toISOString().slice(0, 10)
            : String(checkInRow.work_date).slice(0, 10)
      }

      const attendanceId = crypto.randomUUID()
      const { rows: inserted } = await client.query(
        `insert into attendances (
           id, client_event_id, company_id, assignment_id, employee_id,
           type, work_date, paired_check_in_id,
           client_timestamp, server_timestamp,
           lat, lng, accuracy_m, geofence_distance_m,
           photo_media_id, photo_bypass_reason, flags
         )
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10,$11,$12,$13,$14,$15,$16)
         returning *`,
        [
          attendanceId,
          clientEventId,
          assignment.company_id,
          assignment.id,
          userCtx.employeeId,
          type,
          workDate,
          pairedCheckInId,
          new Date(clientTsMs).toISOString(),
          lat,
          lng,
          accuracyM,
          geofenceDistanceM,
          photoMediaId,
          photoBypassReason,
          flags,
        ]
      )

      await client.query(
        `insert into sync_logs (client_event_id, username, entity_type, target_entity_id, payload_hash, status)
         values ($1, $2, 'attendance', $3, $4, 'applied')`,
        [clientEventId, userCtx.username, attendanceId, payloadHash]
      )

      await client.query('COMMIT')
      return {
        status: 201,
        ok: true,
        statusText: 'applied',
        targetEntityId: attendanceId,
        record: inserted[0],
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
  async function processTimesheetUpsert(dbPool, userCtx, body) {
    const clientEventId = String(body.clientEventId || '').trim()
    const clientTimesheetId = body.clientTimesheetId ? String(body.clientTimesheetId).trim() : null
    const assignmentId = String(body.assignmentId || '').trim()
    const workDate = String(body.workDate || '').trim()
    const entries = Array.isArray(body.entries) ? body.entries : null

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
          record: tsRows[0] ? { ...tsRows[0], entries: entRows } : null,
        }
      }

      // AUD-07: Advisory lock per (employee_id, work_date)
      await client.query('select pg_advisory_xact_lock(hashtext($1))', [
        `${userCtx.employeeId}:${workDate}`,
      ])

      const { rows: assignRows } = await client.query(
        `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.is_active, p.timezone
           from project_assignments pa
           join projects p on p.id = pa.project_id
          where pa.id = $1 and pa.employee_id = $2
          limit 1`,
        [assignmentId, userCtx.employeeId]
      )
      const assignment = assignRows[0]
      if (!assignment || !assignment.is_active) {
        await client.query('ROLLBACK')
        return {
          status: 422,
          code: 'ASSIGNMENT_INACTIVE',
          error: 'Penugasan proyek tidak ditemukan atau sudah tidak aktif.',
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
        const category = String(e?.category || '').trim().slice(0, 60)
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

      // Check cross-project overlap for the same employee in the overlapping timestamp range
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

      // Create timesheet if new
      if (!timesheet) {
        const tsId = clientTimesheetId || crypto.randomUUID()
        const { rows: createdTs } = await client.query(
          `insert into timesheets (
             id, client_event_id, company_id, assignment_id, employee_id,
             work_date, total_minutes, status, revision_no
           )
           values ($1,$2,$3,$4,$5,$6,$7,'draft',1)
           returning *`,
          [tsId, clientEventId, assignment.company_id, assignment.id, userCtx.employeeId, workDate, totalMinutes]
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

      // Upsert entries
      for (const e of normalizedEntries) {
        await client.query(
          `insert into timesheet_entries (
             id, client_event_id, timesheet_id, start_at, end_at,
             duration_minutes, category, description, media_id
           )
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           on conflict (client_event_id) do update set
             start_at = excluded.start_at,
             end_at = excluded.end_at,
             duration_minutes = excluded.duration_minutes,
             category = excluded.category,
             description = excluded.description,
             media_id = excluded.media_id,
             updated_at = now()
           where timesheet_entries.timesheet_id = excluded.timesheet_id`,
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
          ]
        )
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
        `insert into sync_logs (client_event_id, username, entity_type, target_entity_id, payload_hash, status)
         values ($1, $2, 'timesheet', $3, $4, 'applied')`,
        [clientEventId, userCtx.username, timesheet.id, payloadHash]
      )

      await client.query('COMMIT')
      return {
        status: 200,
        ok: true,
        statusText: 'applied',
        targetEntityId: timesheet.id,
        record: { ...updatedTs[0], entries: savedEntries },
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

    // 1. Auth Refresh & Logout (D-1: Refresh Cookie + CSRF Guard)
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
      const rotated = await rotateFieldRefreshSession(rt)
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

    // 2. GET /api/v1/field/me (D-7: All active assignments across companies)
    if (pathname === '/api/v1/field/me') {
      if (req.method !== 'GET') {
        sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Hanya GET yang diizinkan.')
        return true
      }
      let activeAssignments = []
      if (userCtx.employeeId) {
        const { rows } = await dbPool.query(
          `select pa.id, pa.company_id, pa.project_id, pa.employee_id, pa.role_in_project,
                  pa.supervisor_username, pa.assigned_from, pa.assigned_until, pa.is_active,
                  p.nama as project_name, p.lokasi as project_location, p.timezone as project_timezone,
                  p.site_lat, p.site_lng, p.geofence_radius_m,
                  c.code as company_code, c.name as company_name
             from project_assignments pa
             join projects p on p.id = pa.project_id
             join companies c on c.id = pa.company_id
            where pa.employee_id = $1 and pa.is_active = true
            order by pa.assigned_from desc, pa.created_at desc`,
          [userCtx.employeeId]
        )
        activeAssignments = rows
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
        const projectFilter = String(parsedUrl.searchParams.get('projectId') || '').trim()

        let query = `
          select pa.*, p.nama as project_name, p.lokasi as project_location, p.timezone as project_timezone,
                 p.site_lat, p.site_lng, p.geofence_radius_m,
                 e.nama as employee_name, e.jabatan as employee_position,
                 c.code as company_code, c.name as company_name
            from project_assignments pa
            join projects p on p.id = pa.project_id
            join employees e on e.id = pa.employee_id
            join companies c on c.id = pa.company_id
           where 1=1`
        const params = []

        if (!includeInactive) query += ' and pa.is_active = true'
        if (companyFilter) {
          params.push(companyFilter)
          query += ` and pa.company_id = $${params.length}`
        }
        if (projectFilter) {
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
            scopeClauses.push(`pa.project_id = any($${params.length}::text[])`)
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

        query += ' order by pa.is_active desc, pa.assigned_from desc, pa.created_at desc limit 500'
        const { rows } = await dbPool.query(query, params)
        sendJson(res, 200, { ok: true, items: rows })
        return true
      }

      if (req.method === 'POST') {
        const body = await parseJsonBody(req, res, 64 * 1024)
        if (!body) return true

        const companyId = String(body.companyId || '').trim().toLowerCase()
        const projectId = String(body.projectId || '').trim()
        const employeeId = String(body.employeeId || '').trim()
        const roleInProject = String(body.roleInProject || '').trim().slice(0, 80)
        const supervisorUsername = body.supervisorUsername ? String(body.supervisorUsername).trim().toLowerCase() : null
        const assignedFrom = String(body.assignedFrom || getLocalDateInTimezone(new Date(), 'Asia/Jakarta')).trim()
        const assignedUntil = body.assignedUntil ? String(body.assignedUntil).trim() : null

        if (!['nkp', 'phl'].includes(companyId)) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "companyId harus 'nkp' atau 'phl'.")
          return true
        }
        if (!userCtx.isDev && !userCtx.adminCompanyIds.includes(companyId)) {
          sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Hanya Admin perusahaan terkait atau DEV yang dapat membuat penugasan proyek.')
          return true
        }
        if (!projectId || !employeeId || !roleInProject) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'projectId, employeeId, dan roleInProject wajib diisi.')
          return true
        }
        if (!isValidDateYmd(assignedFrom) || (assignedUntil && !isValidDateYmd(assignedUntil))) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'assignedFrom / assignedUntil harus berformat YYYY-MM-DD.')
          return true
        }
        if (assignedUntil && assignedUntil < assignedFrom) {
          sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'assignedUntil tidak boleh sebelum assignedFrom.')
          return true
        }

        try {
          const id = crypto.randomUUID()
          const { rows } = await dbPool.query(
            `insert into project_assignments (
               id, company_id, project_id, employee_id, role_in_project,
               supervisor_username, assigned_from, assigned_until, is_active, created_by
             )
             values ($1,$2,$3,$4,$5,$6,$7,$8,true,$9)
             returning *`,
            [id, companyId, projectId, employeeId, roleInProject, supervisorUsername, assignedFrom, assignedUntil, userCtx.username]
          )
          sendJson(res, 201, { ok: true, item: rows[0] })
        } catch (err) {
          if (err?.code === '23505') {
            sendFieldError(sendJson, res, 409, 'CONFLICT', 'Pegawai sudah memiliki penugasan aktif pada proyek ini.')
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

      const nextRole = body.roleInProject !== undefined ? String(body.roleInProject).trim().slice(0, 80) : existing.role_in_project
      const nextSup =
        body.supervisorUsername !== undefined
          ? body.supervisorUsername
            ? String(body.supervisorUsername).trim().toLowerCase()
            : null
          : existing.supervisor_username
      const nextUntil =
        body.assignedUntil !== undefined
          ? body.assignedUntil
            ? String(body.assignedUntil).trim()
            : null
          : existing.assigned_until
      const nextActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.is_active

      if (!nextRole) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'roleInProject tidak boleh kosong.')
        return true
      }
      if (nextUntil && typeof nextUntil === 'string' && !isValidDateYmd(nextUntil)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'assignedUntil harus berformat YYYY-MM-DD.')
        return true
      }

      const { rows: updated } = await dbPool.query(
        `update project_assignments
            set role_in_project = $1,
                supervisor_username = $2,
                assigned_until = $3,
                is_active = $4,
                updated_at = now()
          where id = $5
          returning *`,
        [nextRole, nextSup, nextUntil, nextActive, assignId]
      )
      sendJson(res, 200, { ok: true, item: updated[0] })
      return true
    }

    // 4. POST /api/v1/field/media & GET /api/v1/field/media/:id (AUD-09 Reserve-First)
    if (pathname === '/api/v1/field/media' && req.method === 'POST') {
      if (!userCtx.employeeId) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Akun Anda belum terhubung dengan data pegawai (employee_id).')
        return true
      }
      const body = await parseJsonBody(req, res, 8 * 1024 * 1024)
      if (!body) return true

      const companyId = String(body.companyId || '').trim().toLowerCase()
      const purpose = String(body.purpose || '').trim().toLowerCase()
      const dataBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim()

      if (!['nkp', 'phl'].includes(companyId)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "companyId harus 'nkp' atau 'phl'.")
        return true
      }
      if (!['attendance_selfie', 'timesheet_evidence'].includes(purpose)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', "purpose harus 'attendance_selfie' atau 'timesheet_evidence'.")
        return true
      }
      if (!dataBase64) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'dataBase64 wajib diisi.')
        return true
      }

      // Ensure employee has at least one active assignment in this company
      const { rows: coCheck } = await dbPool.query(
        'select 1 from project_assignments where employee_id = $1 and company_id = $2 and is_active = true limit 1',
        [userCtx.employeeId, companyId]
      )
      if (coCheck.length === 0 && !userCtx.isDev) {
        sendFieldError(sendJson, res, 403, 'FORBIDDEN', 'Anda tidak memiliki penugasan aktif pada perusahaan ini.')
        return true
      }

      const buf = Buffer.from(dataBase64, 'base64')
      if (buf.length === 0 || buf.length > FIELD_MAX_MEDIA_BYTES) {
        sendFieldError(sendJson, res, 413, 'PAYLOAD_TOO_LARGE', 'Ukuran media maksimal 5 MB.')
        return true
      }
      const detected = detectImageMimeFromBytes(buf)
      if (!detected) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'Format gambar tidak didukung (hanya JPEG, PNG, atau WebP valid).')
        return true
      }

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
      const mediaId = crypto.randomUUID()
      const r2Key = buildFieldMediaKey(companyId, userCtx.employeeId, mediaId, detected.ext)
      if (!isValidScopedR2Key(r2Key, 'Field/', [companyId])) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'R2 object key tidak valid.')
        return true
      }

      // Reserve-first: insert status='pending'
      await dbPool.query(
        `insert into field_media (id, company_id, employee_id, r2_key, mime_type, size_bytes, sha256, purpose, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'pending')`,
        [mediaId, companyId, userCtx.employeeId, r2Key, detected.mime, buf.length, sha256, purpose]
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
        await dbPool.query("update field_media set status = 'failed' where id = $1", [mediaId]).catch(() => {})
        sendFieldError(sendJson, res, 503, 'MEDIA_STORAGE_UNAVAILABLE', 'Penyimpanan media sementara tidak tersedia.')
        return true
      }

      const { rows: doneRows } = await dbPool.query(
        "update field_media set status = 'uploaded' where id = $1 returning id, company_id, employee_id, mime_type, size_bytes, sha256, purpose, status, created_at",
        [mediaId]
      )
      sendJson(res, 201, { ok: true, media: doneRows[0] })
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
        "select * from field_media where id = $1 and status = 'uploaded' limit 1",
        [mediaId]
      )
      const media = rows[0]
      if (!media) {
        sendFieldError(sendJson, res, 404, 'NOT_FOUND', 'Media tidak ditemukan.')
        return true
      }

      const isOwner = userCtx.employeeId && media.employee_id === userCtx.employeeId
      const isCompanyAdmin = userCtx.adminCompanyIds.includes(String(media.company_id || '').toLowerCase())
      let isProjectTeamReviewer = false
      if (!userCtx.isDev && !isOwner && !isCompanyAdmin) {
        const visibleProjects = [...new Set([...userCtx.supervisedProjectIds, ...userCtx.operatorProjectIds])]
        if (visibleProjects.length > 0) {
          const { rows: teamCheck } = await dbPool.query(
            `select 1 from project_assignments
              where employee_id = $1 and project_id = any($2::text[])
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
        const result = await processAttendanceEvent(dbPool, userCtx, body)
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
          select a.*, pa.project_id, pa.role_in_project, p.nama as project_name, e.nama as employee_name
            from attendances a
            join project_assignments pa on pa.id = a.assignment_id
            join projects p on p.id = pa.project_id
            join employees e on e.id = a.employee_id
           where 1=1`
        const params = []

        if (assignmentId) {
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
            scopeClauses.push(`pa.project_id = any($${params.length}::text[])`)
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
        sendJson(res, 200, { ok: true, items: rows })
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
        const result = await processTimesheetUpsert(dbPool, userCtx, body)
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
          select t.*, pa.project_id, pa.role_in_project, pa.supervisor_username,
                 p.nama as project_name, p.timezone as project_timezone,
                 e.nama as employee_name
            from timesheets t
            join project_assignments pa on pa.id = t.assignment_id
            join projects p on p.id = pa.project_id
            join employees e on e.id = t.employee_id
           where 1=1`
        const params = []

        if (assignmentId) {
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
            scopeClauses.push(`pa.project_id = any($${params.length}::text[])`)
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
          items: tsRows.map((r) => ({ ...r, entries: byTs.get(r.id) || [] })),
        })
        return true
      }

      sendFieldError(sendJson, res, 405, 'METHOD_NOT_ALLOWED', 'Method tidak diizinkan.')
      return true
    }

    // 7. POST /api/v1/field/timesheets/submit-batch (AUD-08)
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
      const remarks = body.remarks ? String(body.remarks).trim().slice(0, 500) : null

      if (!isValidBatchPeriod(batchPeriod)) {
        sendFieldError(sendJson, res, 400, 'VALIDATION_ERROR', 'batchPeriod wajib berformat YYYY-Www atau YYYY-MM.')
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
          if (ts.employee_id !== userCtx.employeeId) {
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
          const wdStr = ts.work_date instanceof Date ? ts.work_date.toISOString().slice(0, 10) : String(ts.work_date).slice(0, 10)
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
                    rejection_remarks = null,
                    submitted_at = now(),
                    updated_at = now()
              where id = $4
              returning *`,
            [batchPeriod, submissionBatchId, nextRev, ts.id]
          )
          updatedItems.push(upd[0])

          if (isRevision) {
            await client.query(
              `insert into approvals (id, timesheet_id, company_id, action, revision_no, actor_username, remarks)
               values ($1,$2,$3,'revised',$4,$5,$6)`,
              [crypto.randomUUID(), ts.id, ts.company_id, nextRev, userCtx.username, remarks]
            )
          }
          await client.query(
            `insert into approvals (id, timesheet_id, company_id, action, revision_no, actor_username, remarks)
             values ($1,$2,$3,'submitted',$4,$5,$6)`,
            [crypto.randomUUID(), ts.id, ts.company_id, nextRev, userCtx.username, remarks]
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
      const remarks = body.remarks ? String(body.remarks).trim().slice(0, 500) : ''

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
                      rejection_remarks = null,
                      updated_at = now()
                where id = $2
                returning *`,
              [userCtx.username, ts.id]
            )
            updatedItems.push(upd[0])
            await client.query(
              `insert into approvals (id, timesheet_id, company_id, action, revision_no, actor_username, remarks)
               values ($1,$2,$3,'approved',$4,$5,$6)`,
              [crypto.randomUUID(), ts.id, ts.company_id, Number(ts.revision_no || 1), userCtx.username, remarks || null]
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
            updatedItems.push(upd[0])
            await client.query(
              `insert into approvals (id, timesheet_id, company_id, action, revision_no, actor_username, remarks)
               values ($1,$2,$3,'rejected',$4,$5,$6)`,
              [crypto.randomUUID(), ts.id, ts.company_id, Number(ts.revision_no || 1), userCtx.username, remarks]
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
          const r = await processAttendanceEvent(dbPool, userCtx, { ...payload, clientEventId })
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
          const r = await processTimesheetUpsert(dbPool, userCtx, { ...payload, clientEventId })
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
          attClauses.push(`pa.project_id = any($${idx}::text[])`)
          tsClauses.push(`pa.project_id = any($${idx}::text[])`)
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
             count(*) filter (where a.type = 'check_in')::int as check_ins,
             count(*) filter (where a.type = 'check_out')::int as check_outs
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
