// SiDANDI Attendance — Gate 3.2B Unit & Mock-DB Recorder Tests
// Tests server/routes/fieldAttendance.mjs with ZERO live database connection.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FIELD_FUTURE_TIMESTAMP_SKEW_MS, FIELD_OPEN_CHECKIN_MAX_HOURS } from '../server/fieldLogic.mjs'
import { createFieldAttendanceRoutes, resolveAttendanceTenantScope } from '../server/routes/fieldAttendance.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIELD_ATTENDANCE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../server/routes/fieldAttendance.mjs'),
  'utf8'
)

const NOW_MS = Date.parse('2026-12-08T08:00:00.000Z')
const UUID_EV_1 = '11111111-1111-4111-8111-111111111111'
const UUID_EV_2 = '22222222-2222-4222-8222-222222222222'
const UUID_EV_3 = '33333333-3333-4333-8333-333333333333'
const UUID_ASN_NKP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UUID_ASN_NKP_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UUID_ASN_NKP_P2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const UUID_ASN_PHL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const UUID_CI_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const UUID_CO_1 = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const UUID_MISSING = '99999999-9999-4999-8999-999999999999'

function createMockDbPool(seed = {}) {
  const state = {
    assignments: [...(seed.assignments || [])],
    attendances: [...(seed.attendances || [])],
    approvals: [...(seed.approvals || [])],
    syncLogs: [...(seed.syncLogs || [])],
    accountCompanies: [...(seed.accountCompanies || [])],
    roleElevations: [...(seed.roleElevations || [])],
    media: [...(seed.media || [])],
  }
  const queries = []
  let injectError = seed.injectError || null
  let failScopeQuery = Boolean(seed.failScopeQuery)
  let onPostLockAlreadyPaired = seed.onPostLockAlreadyPaired || null

  function runQuery(sql, params = [], txPending = null) {
    queries.push({ sql, params })
    const s = sql.replace(/\s+/g, ' ').trim().toLowerCase()

    if (s === 'begin' || s === 'commit' || s === 'rollback') {
      return { rows: [], rowCount: 0 }
    }

    if (s.includes('from account_companies ac')) {
      if (failScopeQuery) throw new Error('DB_SCOPE_READ_ERROR')
      const username = String(params[0] || '').toLowerCase()
      const rows = state.accountCompanies.filter(
        (r) =>
          String(r.username || '').toLowerCase() === username &&
          (r.role === 'admin' || r.role === 'user') &&
          r.is_active !== false
      )
      return { rows, rowCount: rows.length }
    }

    if (s.includes('from role_elevation_requests')) {
      if (failScopeQuery) throw new Error('DB_ELEV_READ_ERROR')
      const username = String(params[0] || '').toLowerCase()
      const rows = state.roleElevations.filter(
        (r) =>
          String(r.username || '').toLowerCase() === username &&
          r.status === 'approved' &&
          new Date(r.elevated_until).getTime() > NOW_MS
      )
      return { rows, rowCount: rows.length }
    }

    if (s.includes('from sync_logs where client_event_id = $1')) {
      const hit = state.syncLogs.find((r) => r.client_event_id === params[0])
      return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 }
    }

    if (s.includes('select * from attendances where id = $1')) {
      const hit = state.attendances.find((r) => r.id === params[0])
      return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 }
    }

    if (s.includes('from project_assignments pa')) {
      const hit = state.assignments.find(
        (a) => a.id === params[0] && Number(a.employee_id) === Number(params[1])
      )
      return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 }
    }

    if (s.includes('from field_media where id = $1')) {
      const hit = state.media.find((m) => m.id === params[0])
      return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 }
    }

    // Explicit pairing lock query (6 predicates before FOR UPDATE OF ci)
    if (s.includes('from attendances ci') && s.includes('where ci.id = $1')) {
      const [ciId, compId, empId, asnId, projId] = params
      const rows = state.attendances.filter((ci) => {
        if (ci.id !== ciId) return false
        if (ci.company_id !== compId) return false
        if (Number(ci.employee_id) !== Number(empId)) return false
        if (ci.assignment_id !== asnId) return false
        if (ci.attendance_type !== 'check_in') return false
        const pa = state.assignments.find((a) => a.id === ci.assignment_id)
        return Boolean(pa && Number(pa.project_id) === Number(projId))
      })
      return { rows, rowCount: rows.length }
    }

    // Auto pairing lock query
    if (s.includes('from attendances ci') && s.includes('where ci.company_id = $1')) {
      const [compId, empId, asnId, projId, cutoffIso, clientTsIso] = params
      const cutMs = Date.parse(cutoffIso)
      const outMs = Date.parse(clientTsIso)
      const rows = state.attendances
        .filter((ci) => {
          if (ci.company_id !== compId) return false
          if (Number(ci.employee_id) !== Number(empId)) return false
          if (ci.assignment_id !== asnId) return false
          if (ci.attendance_type !== 'check_in') return false
          const pa = state.assignments.find((a) => a.id === ci.assignment_id)
          if (!pa || Number(pa.project_id) !== Number(projId)) return false
          const ts = Date.parse(ci.client_timestamp)
          if (ts < cutMs || ts >= outMs) return false
          return !state.attendances.some((co) => co.paired_check_in_id === ci.id)
        })
        .sort((a, b) => Date.parse(b.client_timestamp) - Date.parse(a.client_timestamp))
        .slice(0, 1)
      return { rows, rowCount: rows.length }
    }

    // Separate post-lock already-paired check
    if (s.startsWith('select 1 from attendances co where co.paired_check_in_id = $1')) {
      if (onPostLockAlreadyPaired) {
        const res = onPostLockAlreadyPaired(params[0], state)
        if (res) return { rows: [{ '?column?': 1 }], rowCount: 1 }
      }
      const paired = state.attendances.some((co) => co.paired_check_in_id === params[0])
      return { rows: paired ? [{ '?column?': 1 }] : [], rowCount: paired ? 1 : 0 }
    }

    if (s.startsWith('insert into attendances')) {
      if (injectError) {
        const err = typeof injectError === 'function' ? injectError(params, state) : injectError
        if (err) throw err
      }
      const isTraditional = params.length === 18
      const row = isTraditional
        ? {
            id: params[0],
            client_event_id: params[1],
            company_id: params[2],
            employee_id: params[3],
            assignment_id: params[4],
            work_date: params[5],
            attendance_type: params[6],
            paired_check_in_id: params[7],
            client_timestamp: params[8],
            timezone: params[9],
            lat: null,
            lng: null,
            accuracy_m: null,
            gps_status: 'unavailable',
            distance_from_site_m: null,
            media_id: null,
            photo_r2_key: null,
            photo_bypass_reason: '',
            verification_flags: [],
            attendance_method: params[10],
            attendance_source: params[11],
            verification_level: params[12],
            review_status: params[13],
            revision_no: params[14],
            recorded_by: params[15],
            reviewed_by: null,
            reviewed_at: null,
            review_reason: null,
            source_reference: params[16],
            device_id: params[17],
          }
        : {
            id: params[0],
            client_event_id: params[1],
            company_id: params[2],
            employee_id: params[3],
            assignment_id: params[4],
            work_date: params[5],
            attendance_type: params[6],
            paired_check_in_id: params[7],
            client_timestamp: params[8],
            timezone: params[9],
            lat: params[10],
            lng: params[11],
            accuracy_m: params[12],
            gps_status: params[13],
            distance_from_site_m: params[14],
            media_id: params[15],
            photo_r2_key: params[16],
            photo_bypass_reason: params[17],
            verification_flags: JSON.parse(params[18]),
            attendance_method: params[19],
            attendance_source: params[20],
            verification_level: params[21],
            review_status: params[22],
            revision_no: params[23],
            recorded_by: params[24],
            reviewed_by: null,
            reviewed_at: null,
            review_reason: null,
            source_reference: params[25],
            device_id: params[26],
          }
      if (txPending) txPending.attendances.push(row)
      else state.attendances.push(row)
      return { rows: [row], rowCount: 1 }
    }

    if (s.startsWith('insert into approvals')) {
      const row = {
        id: params[0],
        company_id: params[1],
        entity_type: 'attendance',
        entity_id: params[2],
        revision_no: params[3],
        action: 'submitted',
        actor_username: params[4],
        remarks: '',
        change_payload: null,
      }
      if (txPending) txPending.approvals.push(row)
      else state.approvals.push(row)
      return { rows: [row], rowCount: 1 }
    }

    if (s.startsWith('insert into sync_logs')) {
      const row = {
        client_event_id: params[0],
        username: params[1],
        device_id: params[2],
        entity_type: 'attendance',
        payload_hash: params[3],
        target_entity_id: params[4],
        status: 'applied',
        client_timestamp: params[5],
        detail: '',
      }
      if (txPending) txPending.syncLogs.push(row)
      else state.syncLogs.push(row)
      return { rows: [row], rowCount: 1 }
    }

    return { rows: [], rowCount: 0 }
  }

  return {
    state,
    queries,
    setInjectError(err) {
      injectError = err
    },
    setFailScopeQuery(v) {
      failScopeQuery = v
    },
    async query(sql, params) {
      return runQuery(sql, params, null)
    },
    async connect() {
      let pending = null
      return {
        async query(sql, params) {
          const norm = sql.replace(/\s+/g, ' ').trim().toLowerCase()
          if (norm === 'begin') {
            pending = { attendances: [], approvals: [], syncLogs: [] }
            queries.push({ sql, params })
            return { rows: [], rowCount: 0 }
          }
          if (norm === 'commit') {
            if (pending) {
              state.attendances.push(...pending.attendances)
              state.approvals.push(...pending.approvals)
              state.syncLogs.push(...pending.syncLogs)
              pending = null
            }
            queries.push({ sql, params })
            return { rows: [], rowCount: 0 }
          }
          if (norm === 'rollback') {
            pending = null
            queries.push({ sql, params })
            return { rows: [], rowCount: 0 }
          }
          return runQuery(sql, params, pending)
        },
        release() {},
      }
    },
  }
}

function makeDefaultSeed() {
  return {
    assignments: [
      {
        id: UUID_ASN_NKP,
        company_id: 'nkp',
        project_id: 10,
        employee_id: 20,
        status: 'active',
        supervisor_username: 'sup_nkp',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        timezone: 'Asia/Jakarta',
        site_lat: null,
        site_lng: null,
        geofence_radius_m: 250,
      },
      {
        id: UUID_ASN_NKP_2,
        company_id: 'nkp',
        project_id: 10,
        employee_id: 20,
        status: 'active',
        supervisor_username: 'sup_nkp',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        timezone: 'Asia/Jakarta',
      },
      {
        id: UUID_ASN_NKP_P2,
        company_id: 'nkp',
        project_id: 11,
        employee_id: 20,
        status: 'active',
        supervisor_username: 'sup_nkp',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        timezone: 'Asia/Jakarta',
      },
      {
        id: UUID_ASN_PHL,
        company_id: 'phl',
        project_id: 99,
        employee_id: 20,
        status: 'active',
        supervisor_username: 'sup_phl',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        timezone: 'Asia/Jakarta',
      },
    ],
  }
}

function createRoutesForTest() {
  return createFieldAttendanceRoutes({
    parseJsonBody: async () => ({}),
    sendJson: () => {},
    processTimesheetUpsert: async () => ({ ok: true, status: 200 }),
  })
}

// ===========================================================================
// 1. Static Guards A6 & B18
// ===========================================================================
describe('Gate 3.2B — Static Guards (A6 & B18)', () => {
  it('A6: fieldAttendance.mjs never references tainted dev/companyCtx tenant sources', () => {
    const forbidden = [
      'isDev',
      'isOfficeAdmin',
      'adminCompanyIds',
      'accessibleCompanyIds',
      'effectiveRole',
      'listActiveCompanies',
      'resolveEffectiveMembershipRows',
    ]
    for (const sym of forbidden) {
      assert.equal(
        new RegExp(`\\b${sym}\\b`).test(FIELD_ATTENDANCE_SRC),
        false,
        `Forbidden tainted symbol '${sym}' found in fieldAttendance.mjs`
      )
    }
  })

  it('B18: fieldAttendance.mjs contains zero implicit NODE_ENV/SIDANDI_ENV fallback', () => {
    assert.equal(/NODE_ENV\s*\|\|/.test(FIELD_ATTENDANCE_SRC), false)
    assert.equal(/SIDANDI_ENV\s*\|\|/.test(FIELD_ATTENDANCE_SRC), false)
    assert.equal(/\|\|\s*['"]development['"]/.test(FIELD_ATTENDANCE_SRC), false)
    assert.equal(/SKIP\s+LOCKED/i.test(FIELD_ATTENDANCE_SRC), false)
  })
})

// ===========================================================================
// 2. Server-Side Pairing & Lock Boundary (C1–C11 & C16)
// ===========================================================================
describe('Gate 3.2B — Server-Side Pairing & Lock Boundary (C1–C11, C16)', () => {
  const empCtx = { username: 'emp_20', employeeId: 20 }

  it('C1–C6 & C8: rejects cross-tenant, cross-employee, cross-assignment, cross-project, check_out target, & missing UUID with identical 422 INVALID_PAIRED_CHECK_IN', async () => {
    const routes = createRoutesForTest()
    const seed = makeDefaultSeed()
    seed.attendances = [
      // Valid own check-in in ASN_NKP_2 (same employee, same project, diff assignment)
      {
        id: UUID_CI_1,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_2,
        attendance_type: 'check_in',
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        review_status: 'recorded_direct',
      },
      // Cross-tenant PHL check-in
      {
        id: '10101010-1010-4010-8010-101010101010',
        company_id: 'phl',
        employee_id: 20,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        review_status: 'recorded_direct',
      },
      // Cross-employee check-in on same company/project
      {
        id: '20202020-2020-4020-8020-202020202020',
        company_id: 'nkp',
        employee_id: 99,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        review_status: 'recorded_direct',
      },
      // Same employee, different project P2
      {
        id: '30303030-3030-4030-8030-303030303030',
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P2,
        attendance_type: 'check_in',
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        review_status: 'recorded_direct',
      },
      // Record that is check_out instead of check_in
      {
        id: UUID_CO_1,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_out',
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T02:00:00.000Z',
        review_status: 'recorded_direct',
      },
    ]

    const testCases = [
      ['C1 cross-tenant', '10101010-1010-4010-8010-101010101010'],
      ['C2 cross-employee', '20202020-2020-4020-8020-202020202020'],
      ['C3 cross-assignment', UUID_CI_1],
      ['C4 cross-project', '30303030-3030-4030-8030-303030303030'],
      ['C5 non-check-in target', UUID_CO_1],
      ['C6 missing UUID', UUID_MISSING],
    ]

    const responses = []
    for (const [label, pairedId] of testCases) {
      const pool = createMockDbPool(seed)
      const res = await routes.processAttendanceEvent(
        pool,
        empCtx,
        {
          clientEventId: UUID_EV_1,
          assignmentId: UUID_ASN_NKP,
          attendanceType: 'check_out',
          clientTimestamp: '2026-12-08T07:55:00.000Z',
          pairedCheckInId: pairedId,
        },
        'dev-1',
        { nowMs: NOW_MS }
      )
      assert.equal(res.ok, false, label)
      assert.equal(res.status, 422, label)
      assert.equal(res.code, 'INVALID_PAIRED_CHECK_IN', label)
      assert.equal(pool.queries.some((q) => q.sql.trim() === 'ROLLBACK'), true, `${label} must ROLLBACK`)
      assert.equal(pool.state.attendances.length, 5, `${label} must insert 0 rows`)
      responses.push({ status: res.status, code: res.code, error: res.error })
    }

    // C8 Anti-enumeration: identical response across C1–C6
    for (const r of responses) {
      assert.deepEqual(r, responses[0])
    }
  })

  it('C7 & C9: rejects invalid UUID pairedCheckInId before BEGIN; rejects >18h (422) and reverse timestamp (400)', async () => {
    const routes = createRoutesForTest()
    const pool = createMockDbPool(makeDefaultSeed())
    const badUuid = await routes.processAttendanceEvent(
      pool,
      empCtx,
      {
        clientEventId: UUID_EV_1,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: '2026-12-08T07:55:00.000Z',
        pairedCheckInId: 'not-a-uuid',
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(badUuid.status, 400)
    assert.equal(badUuid.code, 'VALIDATION_ERROR')
    assert.equal(pool.queries.length, 0, 'C7 must fail before opening a DB transaction')

    const seed = makeDefaultSeed()
    seed.attendances = [
      {
        id: UUID_CI_1,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        work_date: '2026-12-07',
        client_timestamp: '2026-12-07T01:00:00.000Z',
        review_status: 'recorded_direct',
      },
    ]
    const poolOver = createMockDbPool(seed)
    const over18 = await routes.processAttendanceEvent(
      poolOver,
      empCtx,
      {
        clientEventId: UUID_EV_2,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: new Date(
          Date.parse('2026-12-07T01:00:00.000Z') + (FIELD_OPEN_CHECKIN_MAX_HOURS + 1) * 3600 * 1000
        ).toISOString(),
        pairedCheckInId: UUID_CI_1,
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(over18.status, 422)
    assert.equal(over18.code, 'INVALID_PAIRED_CHECK_IN')

    const reverse = await routes.processAttendanceEvent(
      poolOver,
      empCtx,
      {
        clientEventId: UUID_EV_3,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: '2026-12-07T00:30:00.000Z',
        pairedCheckInId: UUID_CI_1,
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(reverse.status, 400)
    assert.equal(reverse.code, 'VALIDATION_ERROR')
  })

  it('C10, C11 & C16: allows pending/rejected check-in, inherits ci.work_date, enforces 6-predicate FOR UPDATE OF ci + separate post-lock already-paired check + 409 DUPLICATE_ATTENDANCE', async () => {
    const routes = createRoutesForTest()
    const seed = makeDefaultSeed()
    seed.attendances = [
      {
        id: UUID_CI_1,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        work_date: '2026-12-07',
        client_timestamp: '2026-12-07T15:00:00.000Z', // 22:00 WIB overnight
        review_status: 'rejected',
      },
    ]

    const pool = createMockDbPool(seed)
    const okOut = await routes.processAttendanceEvent(
      pool,
      empCtx,
      {
        clientEventId: UUID_EV_1,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: '2026-12-07T23:00:00.000Z', // 06:00 WIB H+1
        pairedCheckInId: UUID_CI_1,
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(okOut.ok, true)
    assert.equal(okOut.status, 201)
    assert.equal(okOut.record.work_date, '2026-12-07') // Overnight inheritance

    // C16 Query Shape & Order Recorder Verification
    const sqlList = pool.queries.map((q) => q.sql.replace(/\s+/g, ' ').trim().toLowerCase())
    const beginIdx = sqlList.indexOf('begin')
    const syncReadIdx = sqlList.findIndex((s) => s.includes('from sync_logs'))
    const asnIdx = sqlList.findIndex((s) => s.includes('from project_assignments pa'))
    const lockIdx = sqlList.findIndex((s) => s.includes('from attendances ci') && s.includes('for update of ci'))
    const pairedCheckIdx = sqlList.findIndex((s) => s.startsWith('select 1 from attendances co where co.paired_check_in_id'))
    const insertAttIdx = sqlList.findIndex((s) => s.startsWith('insert into attendances'))
    const insertSyncIdx = sqlList.findIndex((s) => s.startsWith('insert into sync_logs'))
    const commitIdx = sqlList.indexOf('commit')

    assert.ok(beginIdx >= 0 && syncReadIdx > beginIdx && asnIdx > syncReadIdx && lockIdx > asnIdx)
    assert.ok(pairedCheckIdx > lockIdx && insertAttIdx > pairedCheckIdx && insertSyncIdx > insertAttIdx && commitIdx > insertSyncIdx)

    const lockSql = sqlList[lockIdx]
    assert.equal(lockSql.includes('ci.id = $1'), true)
    assert.equal(lockSql.includes('ci.company_id = $2'), true)
    assert.equal(lockSql.includes('ci.employee_id = $3'), true)
    assert.equal(lockSql.includes('ci.assignment_id = $4'), true)
    assert.equal(lockSql.includes('pa.project_id = $5'), true)
    assert.equal(lockSql.includes("ci.attendance_type = 'check_in'"), true)
    assert.equal(lockSql.includes('exists'), false, 'Explicit lock query must NOT contain EXISTS')
    assert.equal(lockSql.includes('skip locked'), false)

    // Post-lock already-paired rejection -> 409 DUPLICATE_ATTENDANCE
    const dupPool = createMockDbPool({
      ...seed,
      onPostLockAlreadyPaired: () => true,
    })
    const dupRes = await routes.processAttendanceEvent(
      dupPool,
      empCtx,
      {
        clientEventId: UUID_EV_2,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: '2026-12-07T23:05:00.000Z',
        pairedCheckInId: UUID_CI_1,
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(dupRes.ok, false)
    assert.equal(dupRes.status, 409)
    assert.equal(dupRes.code, 'DUPLICATE_ATTENDANCE')

    // 23505 backstop on attendances_paired_check_in_uidx -> 409 DUPLICATE_ATTENDANCE
    const racePool = createMockDbPool({
      ...makeDefaultSeed(),
      attendances: [
        {
          id: UUID_CI_1,
          company_id: 'nkp',
          employee_id: 20,
          assignment_id: UUID_ASN_NKP,
          attendance_type: 'check_in',
          work_date: '2026-12-08',
          client_timestamp: '2026-12-08T01:00:00.000Z',
          review_status: 'recorded_direct',
        },
      ],
      injectError: Object.assign(new Error('dup'), {
        code: '23505',
        constraint: 'attendances_paired_check_in_uidx',
      }),
    })
    const raceRes = await routes.processAttendanceEvent(
      racePool,
      empCtx,
      {
        clientEventId: UUID_EV_3,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_out',
        clientTimestamp: '2026-12-08T07:00:00.000Z',
        pairedCheckInId: UUID_CI_1,
      },
      'dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(raceRes.status, 409)
    assert.equal(raceRes.code, 'DUPLICATE_ATTENDANCE')
  })
})

// ===========================================================================
// 3. Online Recording (T-01, T-02a/b/c) & Traditional (T-03, T-04, T-39, T-40, T-42)
// ===========================================================================
describe('Gate 3.2B — Online & Traditional Recording', () => {
  it('T-01 & T-02a/b/c: online check-in works without photo (11 Migration 012 cols, 0 approvals) & enforces payload rules', async () => {
    const routes = createRoutesForTest()
    const pool = createMockDbPool(makeDefaultSeed())
    const empCtx = { username: 'emp_20', employeeId: 20 }

    const okOnline = await routes.processAttendanceEvent(
      pool,
      empCtx,
      {
        clientEventId: UUID_EV_1,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        recorded_by: 'spoof',
        revision_no: 99,
      },
      'pwa-device-1',
      { nowMs: NOW_MS }
    )
    assert.equal(okOnline.ok, true)
    assert.equal(okOnline.status, 201)
    assert.equal(okOnline.record.attendance_method, 'digital_non_biometric')
    assert.equal(okOnline.record.attendance_source, 'field_pwa_online')
    assert.equal(okOnline.record.verification_level, 'authenticated_session')
    assert.equal(okOnline.record.review_status, 'recorded_direct')
    assert.equal(okOnline.record.recorded_by, 'emp_20')
    assert.equal(okOnline.record.revision_no, 1)
    assert.equal(pool.state.approvals.length, 0)

    // T-02c spoof valid enum rejected
    const spoofRes = await routes.processAttendanceEvent(
      pool,
      empCtx,
      {
        clientEventId: UUID_EV_2,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:05:00.000Z',
        review_status: 'approved',
      },
      'pwa-device-1',
      { nowMs: NOW_MS }
    )
    assert.equal(spoofRes.ok, false)
    assert.equal(spoofRes.status, 400)
    assert.equal(spoofRes.code, 'VALIDATION_ERROR')
  })

  it('T-03, T-04, T-39, T-40 & T-42: traditional authority, operator proposal, dual-role precedence, self-ban, idempotent retry, & skew', async () => {
    const routes = createRoutesForTest()

    // T-03 + T-39: Dual-role Supervisor + Admin/HR -> supervisor_entry (0 approvals)
    const pool = createMockDbPool({
      ...makeDefaultSeed(),
      accountCompanies: [
        { username: 'sup_nkp', company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit' },
        { username: 'adm_nkp', company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit' },
      ],
    })
    const supDualCtx = { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] }

    const resSup = await routes.processTraditionalAttendance(
      pool,
      supDualCtx,
      {
        clientEventId: UUID_EV_1,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'LOG-001',
      },
      'web-1',
      { nowMs: NOW_MS }
    )
    assert.equal(resSup.ok, true)
    assert.equal(resSup.status, 201)
    assert.equal(resSup.record.attendance_source, 'supervisor_entry')
    assert.equal(resSup.record.verification_level, 'manual_recorded')
    assert.equal(resSup.record.review_status, 'recorded_by_authority')
    assert.equal(pool.state.approvals.length, 0)

    // T-42: Network retry on /traditional returns 200 duplicate via sync_logs (no 23505)
    const retryTrad = await routes.processTraditionalAttendance(
      pool,
      supDualCtx,
      {
        clientEventId: UUID_EV_1,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'LOG-001',
      },
      'web-1',
      { nowMs: NOW_MS }
    )
    assert.equal(retryTrad.ok, true)
    assert.equal(retryTrad.status, 200)
    assert.equal(retryTrad.statusText, 'duplicate')
    assert.equal(retryTrad.targetEntityId, resSup.targetEntityId)

    // T-03 Admin/HR direct -> admin_reconciliation
    const resAdm = await routes.processTraditionalAttendance(
      pool,
      { username: 'adm_nkp', employeeId: 99, callerActiveAssignments: [] },
      {
        clientEventId: UUID_EV_2,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'REC-002',
      },
      'web-2',
      { nowMs: NOW_MS }
    )
    assert.equal(resAdm.ok, true)
    assert.equal(resAdm.record.attendance_source, 'admin_reconciliation')
    assert.equal(resAdm.record.review_status, 'recorded_by_authority')

    // T-04 Operator proposal -> pending + 1 approvals.submitted
    const opCtx = {
      username: 'op_1',
      employeeId: 40,
      callerActiveAssignments: [
        { projectId: 10, companyId: 'nkp', employeeId: 40, fieldRole: 'operator_komputer', status: 'active' },
      ],
    }
    const resOp = await routes.processTraditionalAttendance(
      pool,
      opCtx,
      {
        clientEventId: UUID_EV_3,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'OP-003',
      },
      'web-3',
      { nowMs: NOW_MS }
    )
    assert.equal(resOp.ok, true)
    assert.equal(resOp.record.attendance_source, 'operator_proposal')
    assert.equal(resOp.record.review_status, 'pending')
    assert.equal(pool.state.approvals.length, 1)
    assert.equal(pool.state.approvals[0].action, 'submitted')
    assert.equal(pool.state.approvals[0].change_payload, null)

    // T-40 Self-authority ban
    const selfRes = await routes.processTraditionalAttendance(
      pool,
      { username: 'sup_nkp', employeeId: 20, callerActiveAssignments: [] },
      {
        clientEventId: UUID_MISSING,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'SELF-001',
      },
      'web-1',
      { nowMs: NOW_MS }
    )
    assert.equal(selfRes.ok, false)
    assert.equal(selfRes.status, 403)
    assert.equal(selfRes.code, 'SELF_APPROVAL_FORBIDDEN')

    // T-42 Future timestamp skew (> 5 minutes)
    const futureRes = await routes.processTraditionalAttendance(
      pool,
      supDualCtx,
      {
        clientEventId: UUID_MISSING,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: new Date(NOW_MS + FIELD_FUTURE_TIMESTAMP_SKEW_MS + 60_000).toISOString(),
        sourceReference: 'FUT-001',
      },
      'web-1',
      { nowMs: NOW_MS }
    )
    assert.equal(futureRes.ok, false)
    assert.equal(futureRes.status, 422)
    assert.equal(futureRes.code, 'FUTURE_TIMESTAMP_NOT_ALLOWED')
  })
})

// ===========================================================================
// 4. Offline Sync Batch (T-30) & Tenant Provenance / Scope Failures (T-31)
// ===========================================================================
describe('Gate 3.2B — Offline Sync Batch (T-30) & Provenance/Fail-Closed (T-31)', () => {
  it('T-30: sorts check_out before check_in chronologically, forces offline_fallback/pending, handles retry, conflict, & transient 40P01 retryable=true', async () => {
    const routes = createRoutesForTest()
    const pool = createMockDbPool(makeDefaultSeed())
    const empCtx = { username: 'emp_20', employeeId: 20 }

    // Check-Out sent BEFORE Check-In in array
    const batch1 = await routes.processSyncBatch(
      pool,
      empCtx,
      [
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_2,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_out',
            clientTimestamp: '2026-12-08T07:00:00.000Z',
          },
        },
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_1,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_in',
            clientTimestamp: '2026-12-08T01:00:00.000Z',
          },
        },
      ],
      'offline-dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(batch1[0].ok, true)
    assert.equal(batch1[0].status, 'applied')
    assert.equal(batch1[1].ok, true)
    assert.equal(batch1[1].status, 'applied')
    assert.equal(pool.state.attendances.length, 2)
    assert.equal(pool.state.approvals.length, 2)
    assert.equal(pool.state.attendances[0].attendance_method, 'offline_fallback')
    assert.equal(pool.state.attendances[0].attendance_source, 'field_pwa_offline_sync')
    assert.equal(pool.state.attendances[0].review_status, 'pending')

    // Retry idempotent + payload mismatch
    const batchRetry = await routes.processSyncBatch(
      pool,
      empCtx,
      [
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_1,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_in',
            clientTimestamp: '2026-12-08T01:00:00.000Z',
          },
        },
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_2,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_out',
            clientTimestamp: '2026-12-08T07:30:00.000Z', // changed payload!
          },
        },
      ],
      'offline-dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(batchRetry[0].ok, true)
    assert.equal(batchRetry[0].status, 'duplicate')
    assert.equal(batchRetry[0].retryable, false)
    assert.equal(batchRetry[1].ok, false)
    assert.equal(batchRetry[1].code, 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH')
    assert.equal(batchRetry[1].retryable, false)

    // Cross-user key reuse -> IDEMPOTENCY_CONFLICT without leaking
    const crossUser = await routes.processSyncBatch(
      pool,
      { username: 'other_emp', employeeId: 20 },
      [
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_1,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_in',
            clientTimestamp: '2026-12-08T01:00:00.000Z',
          },
        },
      ],
      'offline-dev-2',
      { nowMs: NOW_MS }
    )
    assert.equal(crossUser[0].ok, false)
    assert.equal(crossUser[0].code, 'IDEMPOTENCY_CONFLICT')

    // Partial success with transient 40P01 -> retryable: true on failing item only
    let failFirst = true
    const partialPool = createMockDbPool({
      ...makeDefaultSeed(),
      injectError: () => {
        if (failFirst) {
          failFirst = false
          return Object.assign(new Error('deadlock detected'), { code: '40P01' })
        }
        return null
      },
    })
    const partialRes = await routes.processSyncBatch(
      partialPool,
      empCtx,
      [
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_1,
            assignmentId: UUID_ASN_NKP,
            attendanceType: 'check_in',
            clientTimestamp: '2026-12-08T01:00:00.000Z',
          },
        },
        {
          kind: 'attendance',
          payload: {
            clientEventId: UUID_EV_3,
            assignmentId: UUID_ASN_NKP_2,
            attendanceType: 'check_in',
            clientTimestamp: '2026-12-08T01:05:00.000Z',
          },
        },
      ],
      'offline-dev-1',
      { nowMs: NOW_MS }
    )
    assert.equal(partialRes[0].ok, false)
    assert.equal(partialRes[0].retryable, true)
    assert.equal(partialRes[1].ok, true)
    assert.equal(partialRes[1].status, 'applied')
  })

  it('T-31 (A3, A4, A7): fails closed on unverified historical membership (no provenance col), returns 503 on DB failure, ignores X-Company-Id spoofing', async () => {
    // A3: schema row without provenanceStatus defaults to 'unverified_historical' -> denied
    const unverifiedPool = createMockDbPool({
      ...makeDefaultSeed(),
      accountCompanies: [
        // Real DB row (db/001..012 has no provenance column)
        { username: 'adm_hist', company_id: 'nkp', role: 'admin', is_active: true },
        { username: 'dev_user', company_id: 'nkp', role: 'dev', is_active: true },
      ],
    })
    const scopeUnverified = await resolveAttendanceTenantScope(unverifiedPool, 'adm_hist', { nowMs: NOW_MS })
    assert.equal(scopeUnverified.ok, true)
    assert.deepEqual(scopeUnverified.attendanceAdminCompanyIds, [])

    const routes = createRoutesForTest()
    const deniedHist = await routes.processTraditionalAttendance(
      unverifiedPool,
      { username: 'adm_hist', employeeId: 99, callerActiveAssignments: [] },
      {
        clientEventId: UUID_EV_1,
        targetEmployeeId: 20,
        assignmentId: UUID_ASN_NKP,
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
        sourceReference: 'HIST-001',
      },
      'web-1',
      { nowMs: NOW_MS }
    )
    assert.equal(deniedHist.ok, false)
    assert.equal(deniedHist.status, 403)
    assert.equal(deniedHist.code, 'TENANT_ACCESS_DENIED')

    // A4: null dbPool & query error -> 503 SERVICE_UNAVAILABLE
    const nullScope = await resolveAttendanceTenantScope(null, 'adm_hist', { nowMs: NOW_MS })
    assert.equal(nullScope.ok, false)
    assert.equal(nullScope.status, 503)
    assert.equal(nullScope.code, 'SERVICE_UNAVAILABLE')

    const errPool = createMockDbPool({ failScopeQuery: true })
    const errScope = await resolveAttendanceTenantScope(errPool, 'adm_hist', { nowMs: NOW_MS })
    assert.equal(errScope.ok, false)
    assert.equal(errScope.status, 503)
    assert.equal(errScope.code, 'SERVICE_UNAVAILABLE')

    // A7: X-Company-Id spoofing / passing companyId for another tenant on self-recording is rejected & never trusts client companyId
    const spoofCo = await routes.processAttendanceEvent(
      unverifiedPool,
      { username: 'emp_20', employeeId: 20 },
      {
        clientEventId: UUID_EV_2,
        assignmentId: UUID_ASN_NKP,
        companyId: 'phl',
        attendanceType: 'check_in',
        clientTimestamp: '2026-12-08T01:00:00.000Z',
      },
      'pwa-1',
      { nowMs: NOW_MS }
    )
    assert.equal(spoofCo.ok, false)
    assert.equal(spoofCo.status, 400)
    assert.equal(spoofCo.code, 'VALIDATION_ERROR')
  })

  it('H-17 (Gate 4.1B): resolveAttendanceTenantScope selects ac.provenance_status, admits verified_explicit, and fails closed on unverified_historical / auto_expanded', async () => {
    const pool = createMockDbPool({
      ...makeDefaultSeed(),
      accountCompanies: [
        { username: 'adm_prov_test', company_id: 'nkp', role: 'admin', provenance_status: 'verified_explicit', is_active: true },
        { username: 'adm_prov_test', company_id: 'phl', role: 'admin', provenance_status: 'unverified_historical', is_active: true },
        { username: 'adm_prov_test', company_id: 'kso', role: 'admin', provenance_status: 'auto_expanded', is_active: true },
      ],
    })

    const scope = await resolveAttendanceTenantScope(pool, 'adm_prov_test', { nowMs: NOW_MS })
    assert.equal(scope.ok, true)
    assert.deepEqual(scope.attendanceAdminCompanyIds, ['nkp'])

    const acQuery = pool.queries.find((q) => q.sql.toLowerCase().includes('from account_companies ac'))
    assert.ok(acQuery, 'resolveAttendanceTenantScope harus melakukan query ke account_companies ac')
    assert.match(acQuery.sql.toLowerCase(), /\bac\.provenance_status\b/)
  })
})
