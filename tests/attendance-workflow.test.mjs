// SiDANDI Attendance — Gate 3.2C Unit & Mock-DB Workflow Tests
// Tests review, reopen, and scoped correction with ZERO live database connection.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FIELD_FUTURE_TIMESTAMP_SKEW_MS } from '../server/fieldLogic.mjs'
import { createFieldAttendanceRoutes } from '../server/routes/fieldAttendance.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIELD_ATTENDANCE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../server/routes/fieldAttendance.mjs'),
  'utf8'
)

const NOW_MS = Date.parse('2026-12-08T08:00:00.000Z')
const UUID_CI_OFF = '11111111-1111-4111-8111-111111111111'
const UUID_CI_PROP = '22222222-2222-4222-8222-222222222222'
const UUID_CI_AUTH = '33333333-3333-4333-8333-333333333333'
const UUID_CI_NIGHT = '44444444-4444-4444-8444-444444444444'
const UUID_CO_NIGHT = '55555555-5555-4555-8555-555555555555'
const UUID_DIRECT = '66666666-6666-4666-8666-666666666666'
const UUID_LEGACY = '77777777-7777-4777-8777-777777777777'
const UUID_MISSING = '99999999-9999-4999-8999-999999999999'
const UUID_ASN_NKP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UUID_ASN_PHL = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UUID_PHL_DIRECT = 'c1111111-1111-4111-8111-111111111111'
const UUID_PHL_PENDING = 'c2222222-2222-4222-8222-222222222222'
const UUID_PHL_APPROVED = 'c3333333-3333-4333-8333-333333333333'
const UUID_PHL_REJECTED = 'c4444444-4444-4444-8444-444444444444'
const UUID_PHL_AUTH = 'c5555555-5555-4555-8555-555555555555'

function createWorkflowMockPool(seed = {}) {
  const state = {
    assignments: [...(seed.assignments || [])],
    attendances: [...(seed.attendances || [])],
    approvals: [...(seed.approvals || [])],
    accountCompanies: [...(seed.accountCompanies || [])],
    roleElevations: [...(seed.roleElevations || [])],
  }
  const queries = []
  let injectError = seed.injectError || null

  function joinAttendanceWithAssignment(a) {
    const pa = state.assignments.find((x) => x.id === a.assignment_id) || {}
    return {
      ...a,
      project_id: pa.project_id ?? a.project_id ?? 10,
      supervisor_username: pa.supervisor_username ?? 'sup_nkp',
      assignment_status: pa.status ?? 'active',
      start_date: pa.start_date ?? '2026-12-01',
      end_date: pa.end_date ?? '2026-12-31',
      timezone: pa.timezone ?? 'Asia/Jakarta',
    }
  }

  function runQuery(sql, params = [], txPending = null) {
    queries.push({ sql, params })
    const s = sql.replace(/\s+/g, ' ').trim().toLowerCase()

    if (s === 'begin' || s === 'commit' || s === 'rollback') {
      return { rows: [], rowCount: 0 }
    }

    if (s.includes('from account_companies ac')) {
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
      const username = String(params[0] || '').toLowerCase()
      const rows = state.roleElevations.filter(
        (r) =>
          String(r.username || '').toLowerCase() === username &&
          r.status === 'approved' &&
          new Date(r.elevated_until).getTime() > NOW_MS
      )
      return { rows, rowCount: rows.length }
    }

    // Metadata lookup for correction
    if (s.startsWith('select id, attendance_type, paired_check_in_id from attendances where id = $1')) {
      const hit = state.attendances.find((a) => a.id === params[0])
      return {
        rows: hit
          ? [{ id: hit.id, attendance_type: hit.attendance_type, paired_check_in_id: hit.paired_check_in_id ?? null }]
          : [],
        rowCount: hit ? 1 : 0,
      }
    }

    // Single-row lock in review (join pa)
    if (s.includes('from attendances a join project_assignments pa on pa.id = a.assignment_id') && s.includes('for update of a')) {
      const hit = state.attendances.find((a) => a.id === params[0])
      if (!hit) return { rows: [], rowCount: 0 }
      if (s.includes("and a.attendance_type = 'check_in'") && hit.attendance_type !== 'check_in') {
        return { rows: [], rowCount: 0 }
      }
      return { rows: [joinAttendanceWithAssignment(hit)], rowCount: 1 }
    }

    // Single-row lock in reopen
    if (s.startsWith('select a.* from attendances a where a.id = $1 for update of a')) {
      const hit = state.attendances.find((a) => a.id === params[0])
      return { rows: hit ? [{ ...hit }] : [], rowCount: hit ? 1 : 0 }
    }

    // Correction check_in target -> lock paired check_out SECOND
    if (s.includes('from attendances co where co.paired_check_in_id = $1 for update of co')) {
      const hit = state.attendances.find((co) => co.paired_check_in_id === params[0])
      return { rows: hit ? [{ ...hit }] : [], rowCount: hit ? 1 : 0 }
    }

    // Correction check_out target -> lock parent check_in FIRST
    if (s.includes("from attendances ci where ci.id = $1 and ci.attendance_type = 'check_in' for update of ci")) {
      const hit = state.attendances.find((ci) => ci.id === params[0] && ci.attendance_type === 'check_in')
      return { rows: hit ? [{ ...hit }] : [], rowCount: hit ? 1 : 0 }
    }

    // Correction check_out target -> lock target check_out SECOND
    if (s.includes('from attendances co join project_assignments pa') && s.includes('where co.id = $1 and co.paired_check_in_id = $2 for update of co')) {
      const hit = state.attendances.find((co) => co.id === params[0] && co.paired_check_in_id === params[1])
      return { rows: hit ? [joinAttendanceWithAssignment(hit)] : [], rowCount: hit ? 1 : 0 }
    }

    // Approvals history query (ordered deterministically)
    if (s.includes('from approvals where entity_type = \'attendance\' and entity_id = $1')) {
      let rows = state.approvals
        .filter((r) => r.entity_id === params[0])
        .sort((a, b) => {
          if (b.revision_no !== a.revision_no) return b.revision_no - a.revision_no
          const ta = Date.parse(a.created_at || '2026-12-08T00:00:00Z')
          const tb = Date.parse(b.created_at || '2026-12-08T00:00:00Z')
          if (tb !== ta) return tb - ta
          return String(b.id).localeCompare(String(a.id))
        })
      if (s.includes('limit 1')) rows = rows.slice(0, 1)
      return { rows, rowCount: rows.length }
    }

    // Update attendances (review / reopen / correct / resubmit)
    if (s.startsWith('update attendances set')) {
      if (injectError) {
        const err = typeof injectError === 'function' ? injectError(s, params) : injectError
        if (err) throw err
      }
      const id = params[params.length - 1]
      const target = state.attendances.find((a) => a.id === id)
      if (!target) return { rows: [], rowCount: 0 }
      const next = { ...target }

      if (s.includes('set review_status = $1, reviewed_by = $2')) {
        next.review_status = params[0]
        next.reviewed_by = params[1]
        next.review_reason = params[2]
      } else if (s.includes("set review_status = 'pending', revision_no = $1, reviewed_by = null")) {
        next.review_status = 'pending'
        next.revision_no = params[0]
        next.reviewed_by = null
        next.reviewed_at = null
        next.review_reason = null
      } else if (s.includes('set client_timestamp = $1, source_reference = $2, revision_no = $3, review_status = \'pending\'')) {
        next.client_timestamp = params[0]
        next.source_reference = params[1]
        next.revision_no = params[2]
        next.review_status = 'pending'
        next.reviewed_by = null
        next.reviewed_at = null
        next.review_reason = null
      } else if (s.includes('set client_timestamp = $1, source_reference = $2, revision_no = $3')) {
        next.client_timestamp = params[0]
        next.source_reference = params[1]
        next.revision_no = params[2]
      }

      if (txPending) txPending.updatedAttendance = next
      else Object.assign(target, next)
      return { rows: [joinAttendanceWithAssignment(next)], rowCount: 1 }
    }

    if (s.startsWith('insert into approvals')) {
      let row
      if (s.includes("'submitted'") || s.includes("'revised'")) {
        row = {
          id: params[0],
          company_id: params[1],
          entity_type: 'attendance',
          entity_id: params[2],
          revision_no: params[3],
          action: 'revised',
          actor_username: params[4],
          remarks: params[5] || '',
          change_payload: params[6] ? JSON.parse(params[6]) : null,
          created_at: new Date(NOW_MS).toISOString(),
        }
      } else {
        row = {
          id: params[0],
          company_id: params[1],
          entity_type: 'attendance',
          entity_id: params[2],
          revision_no: params[3],
          action: params[4],
          actor_username: params[5],
          remarks: params[6] || '',
          change_payload: null,
          created_at: new Date(NOW_MS).toISOString(),
        }
      }
      if (txPending) txPending.approvals.push(row)
      else state.approvals.push(row)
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
    async query(sql, params) {
      return runQuery(sql, params, null)
    },
    async connect() {
      let pending = null
      return {
        async query(sql, params) {
          const norm = sql.replace(/\s+/g, ' ').trim().toLowerCase()
          if (norm === 'begin') {
            pending = { updatedAttendance: null, approvals: [] }
            queries.push({ sql, params })
            return { rows: [], rowCount: 0 }
          }
          if (norm === 'commit') {
            if (pending) {
              if (pending.updatedAttendance) {
                const idx = state.attendances.findIndex((a) => a.id === pending.updatedAttendance.id)
                if (idx >= 0) state.attendances[idx] = pending.updatedAttendance
              }
              state.approvals.push(...pending.approvals)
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

function makeDefaultWorkflowSeed() {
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
      },
      {
        id: UUID_ASN_PHL,
        company_id: 'phl',
        project_id: 20,
        employee_id: 200,
        status: 'active',
        supervisor_username: 'sup_phl',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        timezone: 'Asia/Jakarta',
      },
    ],
    accountCompanies: [
      { username: 'admin_nkp', company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit', is_active: true },
      { username: 'admin_nkp_2', company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit', is_active: true },
    ],
    attendances: [
      {
        id: UUID_CI_OFF,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'pending',
        revision_no: 1,
        recorded_by: 'emp_20',
        source_reference: null,
      },
      {
        id: UUID_CI_PROP,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'operator_proposal',
        verification_level: 'manual_recorded',
        review_status: 'rejected',
        revision_no: 1,
        recorded_by: 'op_1',
        source_reference: 'OP-01',
      },
      {
        id: UUID_CI_AUTH,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'admin_reconciliation',
        verification_level: 'manual_recorded',
        review_status: 'recorded_by_authority',
        revision_no: 1,
        recorded_by: 'admin_nkp',
        source_reference: 'LOG-01',
      },
      {
        id: UUID_CI_NIGHT,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-07',
        client_timestamp: '2026-12-07T15:00:00.000Z', // 22:00 WIB
        attendance_method: 'traditional',
        attendance_source: 'supervisor_entry',
        verification_level: 'manual_recorded',
        review_status: 'recorded_by_authority',
        revision_no: 1,
        recorded_by: 'sup_nkp',
        source_reference: 'NIGHT-01',
      },
      {
        id: UUID_CO_NIGHT,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_out',
        paired_check_in_id: UUID_CI_NIGHT,
        work_date: '2026-12-07', // Overnight inherited!
        client_timestamp: '2026-12-07T23:00:00.000Z', // 06:00 WIB H+1
        attendance_method: 'traditional',
        attendance_source: 'supervisor_entry',
        verification_level: 'manual_recorded',
        review_status: 'recorded_by_authority',
        revision_no: 1,
        recorded_by: 'sup_nkp',
        source_reference: 'NIGHT-01',
      },
      {
        id: UUID_DIRECT,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
        revision_no: 1,
        recorded_by: 'emp_20',
        source_reference: null,
      },
      {
        id: UUID_LEGACY,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'legacy_unknown',
        attendance_source: 'legacy_unknown',
        verification_level: 'legacy_unknown',
        review_status: 'legacy_recorded',
        revision_no: 1,
        recorded_by: null,
        source_reference: null,
      },
      {
        id: UUID_PHL_DIRECT,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
        revision_no: 1,
        recorded_by: 'emp_200',
        source_reference: null,
      },
      {
        id: UUID_PHL_PENDING,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'pending',
        revision_no: 1,
        recorded_by: 'emp_200',
        source_reference: null,
      },
      {
        id: UUID_PHL_APPROVED,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'approved',
        revision_no: 1,
        recorded_by: 'emp_200',
        source_reference: null,
      },
      {
        id: UUID_PHL_REJECTED,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'operator_proposal',
        verification_level: 'manual_recorded',
        review_status: 'rejected',
        revision_no: 1,
        recorded_by: 'op_phl',
        source_reference: 'PHL-OP-01',
      },
      {
        id: UUID_PHL_AUTH,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'supervisor_entry',
        verification_level: 'manual_recorded',
        review_status: 'recorded_by_authority',
        revision_no: 1,
        recorded_by: 'sup_phl',
        source_reference: 'PHL-SUP-01',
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
// 1. Static Guards (A6, B18, T-27)
// ===========================================================================
describe('Gate 3.2C — Static Guards (A6, B18, T-27)', () => {
  it('maintains A6, B18, and T-27 (zero UPDATE/DELETE on approvals in fieldAttendance.mjs)', () => {
    for (const sym of [
      'isDev',
      'isOfficeAdmin',
      'adminCompanyIds',
      'accessibleCompanyIds',
      'effectiveRole',
      'listActiveCompanies',
      'resolveEffectiveMembershipRows',
    ]) {
      assert.equal(new RegExp(`\\b${sym}\\b`).test(FIELD_ATTENDANCE_SRC), false, sym)
    }
    assert.equal(/NODE_ENV\s*\|\||SIDANDI_ENV\s*\|\||\|\|\s*['"]development['"]/.test(FIELD_ATTENDANCE_SRC), false)
    assert.equal(/\b(update\s+approvals|delete\s+from\s+approvals)\b/i.test(FIELD_ATTENDANCE_SRC), false)
  })
})

// ===========================================================================
// 2. Review & Reopen (T-05–T-09, T-20, T-41, single-item, anti-enumeration)
// ===========================================================================
describe('Gate 3.2C — Review & Reopen Workflows (T-05–T-09, T-20, T-41)', () => {
  it('T-05–T-09: enforces single-item review, offline Supervisor-only, OOD-3.2-1 Opsi A for proposal, & self-approval guard', async () => {
    const routes = createRoutesForTest()
    const seed = makeDefaultWorkflowSeed()
    seed.attendances[1].review_status = 'pending' // operator_proposal pending

    const pool = createWorkflowMockPool(seed)

    // Reject batch array payloads on single-item review
    const batchReject = await routes.processAttendanceReview(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      { items: [{ attendanceId: UUID_CI_OFF, decision: 'approved' }] },
      { nowMs: NOW_MS }
    )
    assert.equal(batchReject.ok, false)
    assert.equal(batchReject.status, 400)

    // T-05: Admin/HR denied offline review -> 403 OFFLINE_REVIEW_SUPERVISOR_ONLY
    const r05 = await routes.processAttendanceReview(
      pool,
      { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_OFF, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.equal(r05.status, 403)
    assert.equal(r05.code, 'OFFLINE_REVIEW_SUPERVISOR_ONLY')

    // T-09 (OOD-3.2-1 Opsi A): Admin/HR denied operator_proposal review -> 403 FORBIDDEN
    const r09Adm = await routes.processAttendanceReview(
      pool,
      { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_PROP, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.equal(r09Adm.status, 403)
    assert.equal(r09Adm.code, 'FORBIDDEN')

    // T-06: Out-of-scope supervisor gets uniform 403 TENANT_ACCESS_DENIED (same as missing UUID)
    const r06 = await routes.processAttendanceReview(
      pool,
      {
        username: 'sup_other',
        employeeId: 88,
        callerActiveAssignments: [{ projectId: 999, companyId: 'phl', employeeId: 88, fieldRole: 'supervisor_engineer', status: 'active' }],
      },
      { attendanceId: UUID_CI_OFF, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    const rMissing = await routes.processAttendanceReview(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      { attendanceId: UUID_MISSING, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.deepEqual(
      { status: r06.status, code: r06.code, error: r06.error },
      { status: rMissing.status, code: rMissing.code, error: rMissing.error }
    )
    assert.equal(r06.code, 'TENANT_ACCESS_DENIED')

    // T-08: Self-approval forbidden
    const r08 = await routes.processAttendanceReview(
      pool,
      { username: 'sup_nkp', employeeId: 20, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_OFF, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.equal(r08.status, 403)
    assert.equal(r08.code, 'SELF_APPROVAL_FORBIDDEN')

    // T-07: supervisor_engineer path approves offline pending -> change_payload = null
    const r07 = await routes.processAttendanceReview(
      pool,
      {
        username: 'se_nkp',
        employeeId: 31,
        callerActiveAssignments: [{ projectId: 10, companyId: 'nkp', employeeId: 31, fieldRole: 'supervisor_engineer', status: 'active' }],
      },
      { attendanceId: UUID_CI_OFF, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.equal(r07.ok, true)
    assert.equal(r07.record.review_status, 'approved')
    assert.equal(pool.state.approvals[pool.state.approvals.length - 1].action, 'approved')
    assert.equal(pool.state.approvals[pool.state.approvals.length - 1].change_payload, null)

    // Verify single-row lock ONLY on review (never locks paired check_out)
    const reviewLocks = pool.queries
      .map((q) => q.sql.toLowerCase())
      .filter((s) => s.includes('for update'))
    assert.equal(reviewLocks.every((s) => s.includes('for update of a') && !s.includes('for update of co')), true)
  })

  it('T-20 & T-41: Admin/HR reopens final record (even own); Extended Self-Approval Guard blocks reopen correction actor on review', async () => {
    const routes = createRoutesForTest()
    const seed = makeDefaultWorkflowSeed()
    seed.attendances[0].review_status = 'approved'
    seed.attendances[0].revision_no = 1

    const pool = createWorkflowMockPool(seed)

    // Supervisor denied reopen -> 403 REOPEN_ADMIN_ONLY
    const rSupReopen = await routes.processAttendanceReopen(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_OFF, reason: 'Coba reopen' },
      { nowMs: NOW_MS }
    )
    assert.equal(rSupReopen.status, 403)
    assert.equal(rSupReopen.code, 'REOPEN_ADMIN_ONLY')

    // T-20: Admin/HR reopens -> pending, revision_no = 2, approvals.revised
    const rAdmReopen = await routes.processAttendanceReopen(
      pool,
      { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_OFF, reason: 'Periksa ulang jam masuk' },
      { nowMs: NOW_MS }
    )
    assert.equal(rAdmReopen.ok, true)
    assert.equal(rAdmReopen.record.review_status, 'pending')
    assert.equal(rAdmReopen.record.revision_no, 2)
    assert.equal(pool.state.approvals[0].action, 'revised')
    assert.equal(pool.state.approvals[0].change_payload.operation, 'review_reopen')

    // Supervisor who also holds active assignment is simulated as the data_correction actor in active reopen cycle:
    // First Admin performs data_correction in active reopen cycle, or Supervisor with same username as correction actor:
    const rCorr = await routes.processAttendanceCorrection(
      pool,
      { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] },
      {
        attendanceId: UUID_CI_OFF,
        mode: 'data_correction',
        reason: 'Koreksi referensi',
        sourceReference: 'REOPEN-REF-01',
        expectedRevisionNo: 2,
      },
      { nowMs: NOW_MS }
    )
    assert.equal(rCorr.ok, true)
    assert.equal(rCorr.record.revision_no, 3)
    assert.equal(rCorr.record.review_status, 'pending')

    // T-41: If the active reopen correction actor (say 'sup_nkp') attempts to approve in review -> 403 SELF_APPROVAL_FORBIDDEN
    // Inject a data_correction row by sup_nkp at revision 4 inside the active reopen cycle
    pool.state.approvals.push({
      id: '88888888-8888-4888-8888-888888888888',
      company_id: 'nkp',
      entity_type: 'attendance',
      entity_id: UUID_CI_OFF,
      revision_no: 4,
      action: 'revised',
      actor_username: 'sup_nkp',
      remarks: 'Koreksi sup',
      change_payload: { operation: 'data_correction' },
      created_at: new Date(NOW_MS).toISOString(),
    })

    const r41 = await routes.processAttendanceReview(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      { attendanceId: UUID_CI_OFF, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    assert.equal(r41.ok, false)
    assert.equal(r41.status, 403)
    assert.equal(r41.code, 'SELF_APPROVAL_FORBIDDEN')

    // Verify deterministic audit query ordering includes revision_no desc, created_at desc, id desc
    assert.equal(
      pool.queries.some((q) =>
        q.sql.toLowerCase().includes('order by revision_no desc, created_at desc, id desc')
      ),
      true
    )
  })
})

// ===========================================================================
// 3. Scoped Correction, Unified Lock Order & Optimistic Concurrency (T-21–T-26, T-35, T-36, T-42)
// ===========================================================================
describe('Gate 3.2C — Correction, Overnight Check-Out, Lock Protocol & Stale Revision', () => {
  it('T-21, T-23–T-26: enforces Admin reopen requirement, Supervisor authority, Operator resubmit, immutable fields, & out-of-scope states', async () => {
    const routes = createRoutesForTest()
    const pool = createWorkflowMockPool(makeDefaultWorkflowSeed())

    // T-21: Admin/HR direct on recorded_by_authority -> 403 ADMIN_CORRECTION_REQUIRES_REOPEN
    const r21 = await routes.processAttendanceCorrection(
      pool,
      { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] },
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Coba koreksi langsung',
        sourceReference: 'LOG-02',
      },
      { nowMs: NOW_MS }
    )
    assert.equal(r21.status, 403)
    assert.equal(r21.code, 'ADMIN_CORRECTION_REQUIRES_REOPEN')

    // T-23: Supervisor corrects recorded_by_authority -> stays recorded_by_authority, rev = 2
    const r23 = await routes.processAttendanceCorrection(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Perbaiki referensi',
        sourceReference: 'LOG-02',
      },
      { nowMs: NOW_MS }
    )
    assert.equal(r23.ok, true)
    assert.equal(r23.record.review_status, 'recorded_by_authority')
    assert.equal(r23.record.revision_no, 2)

    // T-24: Operator resubmits own rejected proposal -> pending, rev = 2
    const opCtx = {
      username: 'op_1',
      employeeId: 40,
      callerActiveAssignments: [{ projectId: 10, companyId: 'nkp', employeeId: 40, fieldRole: 'operator_komputer', status: 'active' }],
    }
    const r24 = await routes.processAttendanceCorrection(
      pool,
      opCtx,
      {
        attendanceId: UUID_CI_PROP,
        mode: 'operator_resubmit',
        reason: 'Ajukan ulang sesuai revisi',
        sourceReference: 'OP-02',
      },
      { nowMs: NOW_MS }
    )
    assert.equal(r24.ok, true)
    assert.equal(r24.record.review_status, 'pending')
    assert.equal(r24.record.revision_no, 2)
    assert.equal(
      pool.state.approvals[pool.state.approvals.length - 1].change_payload.operation,
      'operator_resubmit'
    )

    // T-25: Immutable field forbidden -> 400 IMMUTABLE_FIELD_FORBIDDEN
    const r25 = await routes.processAttendanceCorrection(
      pool,
      { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Coba ubah employee',
        sourceReference: 'LOG-03',
        employeeId: 999,
      },
      { nowMs: NOW_MS }
    )
    assert.equal(r25.status, 400)
    assert.equal(r25.code, 'IMMUTABLE_FIELD_FORBIDDEN')

    // T-26: recorded_direct & legacy_recorded -> 409 UNSUPPORTED_CORRECTION_STATE
    for (const id of [UUID_DIRECT, UUID_LEGACY]) {
      const r26 = await routes.processAttendanceCorrection(
        pool,
        { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] },
        {
          attendanceId: id,
          mode: 'data_correction',
          reason: 'Out of scope',
          sourceReference: 'X',
        },
        { nowMs: NOW_MS }
      )
      assert.equal(r26.status, 409)
      assert.equal(r26.code, 'UNSUPPORTED_CORRECTION_STATE')
    }
  })

  it('T-35 & T-36 (Unit/Mock Recorder): overnight Check-Out valid correction passes; date shift 422; unified lock order check_in -> check_out; 40P01 rollback', async () => {
    const routes = createRoutesForTest()
    const supCtx = { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] }

    // 1) Target = check_out (overnight): MUST lock parent check_in FIRST, then check_out SECOND
    const poolOut = createWorkflowMockPool(makeDefaultWorkflowSeed())
    const okNightOut = await routes.processAttendanceCorrection(
      poolOut,
      supCtx,
      {
        attendanceId: UUID_CO_NIGHT,
        mode: 'data_correction',
        reason: 'Koreksi jam pulang shift malam',
        clientTimestamp: '2026-12-07T23:15:00.000Z', // 06:15 WIB H+1 (valid!)
      },
      { nowMs: NOW_MS }
    )
    assert.equal(okNightOut.ok, true)
    assert.equal(okNightOut.record.work_date, '2026-12-07') // Remains inherited from check_in

    const outLocks = poolOut.queries
      .map((q) => q.sql.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((s) => s.includes('for update'))
    assert.equal(outLocks.length, 2)
    assert.equal(outLocks[0].includes('from attendances ci') && outLocks[0].includes('for update of ci'), true)
    assert.equal(outLocks[1].includes('from attendances co') && outLocks[1].includes('for update of co'), true)

    // 2) Target = check_in: MUST lock target check_in FIRST (of a), then paired check_out SECOND (of co)
    const poolIn = createWorkflowMockPool(makeDefaultWorkflowSeed())
    const okNightIn = await routes.processAttendanceCorrection(
      poolIn,
      supCtx,
      {
        attendanceId: UUID_CI_NIGHT,
        mode: 'data_correction',
        reason: 'Koreksi jam masuk shift malam',
        clientTimestamp: '2026-12-07T15:10:00.000Z', // 22:10 WIB (still 2026-12-07)
      },
      { nowMs: NOW_MS }
    )
    assert.equal(okNightIn.ok, true)

    const inLocks = poolIn.queries
      .map((q) => q.sql.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((s) => s.includes('for update'))
    assert.equal(inLocks.length, 2)
    assert.equal(inLocks[0].includes('for update of a'), true)
    assert.equal(inLocks[1].includes('from attendances co') && inLocks[1].includes('for update of co'), true)

    // 3) Date shift on overnight Check-Out -> 422 WORK_DATE_CHANGE_NOT_ALLOWED + ROLLBACK
    const badDateOut = await routes.processAttendanceCorrection(
      poolOut,
      supCtx,
      {
        attendanceId: UUID_CO_NIGHT,
        mode: 'data_correction',
        reason: 'Geser hari',
        clientTimestamp: '2026-12-07T16:30:00.000Z', // 23:30 WIB on Dec 7 instead of Dec 8
      },
      { nowMs: NOW_MS }
    )
    assert.equal(badDateOut.ok, false)
    assert.equal(badDateOut.status, 422)
    assert.equal(badDateOut.code, 'WORK_DATE_CHANGE_NOT_ALLOWED')
    assert.equal(poolOut.queries[poolOut.queries.length - 1].sql.trim(), 'ROLLBACK')

    // 4) Deadlock 40P01 -> atomic ROLLBACK + 503 TRANSIENT_DB_ERROR (no auto-retry)
    const errPool = createWorkflowMockPool({
      ...makeDefaultWorkflowSeed(),
      injectError: () => Object.assign(new Error('deadlock detected'), { code: '40P01' }),
    })
    const dlRes = await routes.processAttendanceCorrection(
      errPool,
      supCtx,
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Test deadlock rollback',
        sourceReference: 'LOG-DL',
      },
      { nowMs: NOW_MS }
    )
    assert.equal(dlRes.ok, false)
    assert.equal(dlRes.status, 503)
    assert.equal(dlRes.code, 'TRANSIENT_DB_ERROR')
    assert.equal(errPool.queries.some((q) => q.sql.trim() === 'ROLLBACK'), true)
  })

  it('T-42: enforces expectedRevisionNo (409 STALE_REVISION_CONFLICT) & future clock skew (422) with atomic ROLLBACK', async () => {
    const routes = createRoutesForTest()
    const pool = createWorkflowMockPool(makeDefaultWorkflowSeed())
    const supCtx = { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] }

    const stale = await routes.processAttendanceCorrection(
      pool,
      supCtx,
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Koreksi dengan revisi usang',
        sourceReference: 'LOG-STALE',
        expectedRevisionNo: 99,
      },
      { nowMs: NOW_MS }
    )
    assert.equal(stale.ok, false)
    assert.equal(stale.status, 409)
    assert.equal(stale.code, 'STALE_REVISION_CONFLICT')
    assert.equal(pool.queries[pool.queries.length - 1].sql.trim(), 'ROLLBACK')

    const futureRes = await routes.processAttendanceCorrection(
      pool,
      supCtx,
      {
        attendanceId: UUID_CI_AUTH,
        mode: 'data_correction',
        reason: 'Future timestamp',
        clientTimestamp: new Date(NOW_MS + FIELD_FUTURE_TIMESTAMP_SKEW_MS + 60_000).toISOString(),
      },
      { nowMs: NOW_MS }
    )
    assert.equal(futureRes.ok, false)
    assert.equal(futureRes.status, 422)
    assert.equal(futureRes.code, 'FUTURE_TIMESTAMP_NOT_ALLOWED')
  })

  it('Anti-enumeration & payload allowlist: cross-tenant UUIDs across all statuses match missing UUID (403 TENANT_ACCESS_DENIED), and forbidden fields reject with 400 VALIDATION_ERROR', async () => {
    const routes = createRoutesForTest()
    const pool = createWorkflowMockPool(makeDefaultWorkflowSeed())
    const admNkp = { username: 'admin_nkp', employeeId: 99, callerActiveAssignments: [] }
    const supNkp = { username: 'sup_nkp', employeeId: 30, callerActiveAssignments: [] }
    const opNkp = {
      username: 'op_1',
      employeeId: 40,
      callerActiveAssignments: [
        { projectId: 10, companyId: 'nkp', employeeId: 40, fieldRole: 'operator_komputer', status: 'active' },
      ],
    }

    const rMissingRev = await routes.processAttendanceReview(
      pool,
      admNkp,
      { attendanceId: UUID_MISSING, decision: 'approved' },
      { nowMs: NOW_MS }
    )
    const rMissingReopen = await routes.processAttendanceReopen(
      pool,
      admNkp,
      { attendanceId: UUID_MISSING, reason: 'Alasan' },
      { nowMs: NOW_MS }
    )
    const rMissingCorr = await routes.processAttendanceCorrection(
      pool,
      admNkp,
      { attendanceId: UUID_MISSING, mode: 'data_correction', reason: 'Alasan', sourceReference: 'REF' },
      { nowMs: NOW_MS }
    )

    for (const r of [rMissingRev, rMissingReopen, rMissingCorr]) {
      assert.equal(r.ok, false)
      assert.equal(r.status, 403)
      assert.equal(r.code, 'TENANT_ACCESS_DENIED')
    }

    const crossTenantIds = [
      UUID_PHL_DIRECT,
      UUID_PHL_PENDING,
      UUID_PHL_APPROVED,
      UUID_PHL_REJECTED,
      UUID_PHL_AUTH,
    ]
    for (const targetId of crossTenantIds) {
      for (const caller of [admNkp, supNkp, opNkp]) {
        const crossReopen = await routes.processAttendanceReopen(
          pool,
          caller,
          { attendanceId: targetId, reason: 'Probe cross-tenant reopen' },
          { nowMs: NOW_MS }
        )
        assert.deepEqual(
          { status: crossReopen.status, code: crossReopen.code, error: crossReopen.error },
          { status: rMissingReopen.status, code: rMissingReopen.code, error: rMissingReopen.error }
        )

        const crossCorr = await routes.processAttendanceCorrection(
          pool,
          caller,
          { attendanceId: targetId, mode: 'data_correction', reason: 'Probe cross-tenant correct', sourceReference: 'REF' },
          { nowMs: NOW_MS }
        )
        assert.deepEqual(
          { status: crossCorr.status, code: crossCorr.code, error: crossCorr.error },
          { status: rMissingCorr.status, code: rMissingCorr.code, error: rMissingCorr.error }
        )

        const crossResub = await routes.processAttendanceCorrection(
          pool,
          caller,
          { attendanceId: targetId, mode: 'operator_resubmit', reason: 'Probe cross-tenant resubmit', sourceReference: 'REF' },
          { nowMs: NOW_MS }
        )
        assert.deepEqual(
          { status: crossResub.status, code: crossResub.code, error: crossResub.error },
          { status: rMissingCorr.status, code: rMissingCorr.code, error: rMissingCorr.error }
        )
      }
    }

    // Reject attendance data/classification mutation fields on review & reopen with 400 VALIDATION_ERROR
    for (const forbiddenField of ['verification_level', 'clientTimestamp', 'sourceReference', 'review_status', 'employeeId']) {
      const badRev = await routes.processAttendanceReview(
        pool,
        supNkp,
        { attendanceId: UUID_CI_OFF, decision: 'approved', [forbiddenField]: 'tampered' },
        { nowMs: NOW_MS }
      )
      assert.equal(badRev.ok, false)
      assert.equal(badRev.status, 400)
      assert.equal(badRev.code, 'VALIDATION_ERROR')

      const badReopen = await routes.processAttendanceReopen(
        pool,
        admNkp,
        { attendanceId: UUID_CI_OFF, reason: 'Alasan sah', [forbiddenField]: 'tampered' },
        { nowMs: NOW_MS }
      )
      assert.equal(badReopen.ok, false)
      assert.equal(badReopen.status, 400)
      assert.equal(badReopen.code, 'VALIDATION_ERROR')
    }
  })
})
