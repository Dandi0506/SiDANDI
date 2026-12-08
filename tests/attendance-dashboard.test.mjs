// SiDANDI Attendance — Gate 3.2D Unit & Mock-DB Dashboard/Summary Tests
// Tests GET /api/v1/field/attendances & GET /api/v1/field/summary with ZERO live database connection.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFieldAttendanceRoutes } from '../server/routes/fieldAttendance.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIELD_ATTENDANCE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../server/routes/fieldAttendance.mjs'),
  'utf8'
)
const FIELD_ROUTER_SRC = fs.readFileSync(
  path.resolve(__dirname, '../server/routes/field.mjs'),
  'utf8'
)

const NOW_MS = Date.parse('2026-12-08T08:00:00.000Z')
const UUID_ASN_NKP_P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UUID_ASN_PHL_P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UUID_ASN_NKP_P3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const UUID_ASN_PHL_P1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const UUID_ASN_NKP_P2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

const UUID_CI_REJ = '11111111-1111-4111-8111-111111111111'
const UUID_CO_REJ = '11111111-1111-4111-8111-111111111112'
const UUID_CI_PEND = '22222222-2222-4222-8222-222222222221'
const UUID_CO_PEND = '22222222-2222-4222-8222-222222222222'
const UUID_CI_DIRECT = '33333333-3333-4333-8333-333333333331'
const UUID_CI_AUTH = '44444444-4444-4444-8444-444444444441'
const UUID_CI_AUTO = '55555555-5555-4555-8555-555555555551'
const UUID_CI_APPR = '66666666-6666-4666-8666-666666666661'
const UUID_CI_LEGACY = '77777777-7777-4777-8777-777777777771'
const UUID_ATT_PHL_P2 = '88888888-8888-4888-8888-888888888881'
const UUID_ATT_NKP_P3 = '88888888-8888-4888-8888-888888888882'
const UUID_ATT_PHL_P1 = '88888888-8888-4888-8888-888888888883'
const UUID_ATT_NKP_P2 = '88888888-8888-4888-8888-888888888884'

function createDashboardMockPool(seed = {}) {
  const state = {
    accounts: [...(seed.accounts || [])],
    projects: [...(seed.projects || [])],
    employees: [...(seed.employees || [])],
    assignments: [...(seed.assignments || [])],
    attendances: [...(seed.attendances || [])],
    timesheets: [...(seed.timesheets || [])],
    accountCompanies: [...(seed.accountCompanies || [])],
    roleElevations: [...(seed.roleElevations || [])],
  }
  const queries = []
  let failScopeQuery = Boolean(seed.failScopeQuery)
  let failDataQuery = Boolean(seed.failDataQuery)

  function matchesScopeSql(s, params, alias, row, pa) {
    const adminMatch = s.match(new RegExp(`${alias}\\.company_id = any\\(\\$(\\d+)::text\\[\\]\\)`))
    const adminCompanies = adminMatch ? params[Number(adminMatch[1]) - 1] || [] : []

    const pairRegex = new RegExp(`pa\\.project_id = \\$(\\d+) and ${alias}\\.company_id = \\$(\\d+)`, 'g')
    const pairs = []
    let m
    while ((m = pairRegex.exec(s)) !== null) {
      pairs.push({
        projectId: Number(params[Number(m[1]) - 1]),
        companyId: String(params[Number(m[2]) - 1] || '').toLowerCase(),
      })
    }

    const empMatch = s.match(
      new RegExp(`${alias}\\.employee_id = \\$(\\d+) and pa\\.employee_id = \\$\\1 and ${alias}\\.company_id = pa\\.company_id`)
    )
    const empId = empMatch ? Number(params[Number(empMatch[1]) - 1]) : null

    if (adminCompanies.length === 0 && pairs.length === 0 && !empId) {
      return true
    }

    const hitAdmin = adminCompanies.includes(String(row.company_id || '').toLowerCase())
    const hitPair =
      String(pa.company_id || '').toLowerCase() === String(row.company_id || '').toLowerCase() &&
      pairs.some(
        (p) => Number(pa.project_id) === p.projectId && String(row.company_id || '').toLowerCase() === p.companyId
      )
    const hitEmp =
      empId !== null &&
      Number(row.employee_id) === empId &&
      Number(pa.employee_id) === empId &&
      String(row.company_id || '').toLowerCase() === String(pa.company_id || '').toLowerCase()

    return hitAdmin || hitPair || hitEmp
  }

  async function query(sql, params = []) {
    queries.push({ sql, params })
    const s = sql.replace(/\s+/g, ' ').trim().toLowerCase()

    // Account lookup for loadUserFieldContext in createFieldRoutes tests
    if (s.includes('from accounts a left join employees e')) {
      const uname = String(params[0] || '').toLowerCase()
      const acc = state.accounts.find((x) => String(x.username || '').toLowerCase() === uname)
      if (!acc) return { rows: [], rowCount: 0 }
      const emp = state.employees.find((e) => Number(e.id) === Number(acc.employee_id)) || {}
      return {
        rows: [
          {
            username: acc.username,
            role: acc.role,
            nama_lengkap: acc.nama_lengkap || '',
            employee_id: acc.employee_id ?? null,
            employee_name: emp.nama || null,
            employee_position: emp.jabatan || null,
            home_company_id: emp.home_company_id || null,
          },
        ],
        rowCount: 1,
      }
    }

    if (s.includes('from project_assignments where lower(supervisor_username)')) {
      const uname = String(params[0] || '').toLowerCase()
      const rows = state.assignments.filter(
        (pa) => pa.status === 'active' && String(pa.supervisor_username || '').toLowerCase() === uname
      )
      return { rows: rows.map((r) => ({ project_id: r.project_id, company_id: r.company_id })), rowCount: rows.length }
    }

    if (s.includes('from project_assignments where employee_id = $1 and status = \'active\'')) {
      const empId = Number(params[0])
      const rows = state.assignments.filter((pa) => pa.status === 'active' && Number(pa.employee_id) === empId)
      return {
        rows: rows.map((r) => ({ project_id: r.project_id, company_id: r.company_id, field_role: r.field_role })),
        rowCount: rows.length,
      }
    }

    if (s.includes('from account_companies ac')) {
      if (failScopeQuery) throw new Error('DB_SCOPE_READ_FAILED')
      const uname = String(params[0] || '').toLowerCase()
      const rows = state.accountCompanies.filter(
        (r) =>
          String(r.username || '').toLowerCase() === uname &&
          (r.role === 'admin' || r.role === 'user') &&
          r.is_active !== false
      )
      return { rows, rowCount: rows.length }
    }

    if (s.includes('from role_elevation_requests')) {
      if (failScopeQuery) throw new Error('DB_ELEV_READ_FAILED')
      const uname = String(params[0] || '').toLowerCase()
      const rows = state.roleElevations.filter(
        (r) =>
          String(r.username || '').toLowerCase() === uname &&
          r.status === 'approved' &&
          new Date(r.elevated_until).getTime() > NOW_MS
      )
      return { rows, rowCount: rows.length }
    }

    if (s.includes('from attendances a join project_assignments pa')) {
      if (failDataQuery) throw new Error('DB_DATA_READ_FAILED')

      const asgMatch = s.match(/a\.assignment_id = \$(\d+)/)
      const fromMatch = s.match(/a\.work_date >= \$(\d+)/)
      const toMatch = s.match(/a\.work_date <= \$(\d+)/)
      const rsMatch = s.match(/a\.review_status = \$(\d+)/)
      const srcMatch = s.match(/a\.attendance_source = \$(\d+)/)
      const methMatch = s.match(/a\.attendance_method = \$(\d+)/)
      const projMatch = s.match(/and pa\.project_id = \$(\d+)/)
      const empFilterMatch = s.match(/and a\.employee_id = \$(\d+)/)

      const filtered = state.attendances.filter((a) => {
        const pa = state.assignments.find(
          (x) => x.id === a.assignment_id && String(x.company_id).toLowerCase() === String(a.company_id).toLowerCase()
        )
        if (!pa) return false
        if (asgMatch && a.assignment_id !== params[Number(asgMatch[1]) - 1]) return false
        if (fromMatch && a.work_date < params[Number(fromMatch[1]) - 1]) return false
        if (toMatch && a.work_date > params[Number(toMatch[1]) - 1]) return false
        if (rsMatch && a.review_status !== params[Number(rsMatch[1]) - 1]) return false
        if (srcMatch && a.attendance_source !== params[Number(srcMatch[1]) - 1]) return false
        if (methMatch && a.attendance_method !== params[Number(methMatch[1]) - 1]) return false
        if (projMatch && Number(pa.project_id) !== Number(params[Number(projMatch[1]) - 1])) return false
        if (empFilterMatch && Number(a.employee_id) !== Number(params[Number(empFilterMatch[1]) - 1])) return false
        return matchesScopeSql(s, params, 'a', a, pa)
      })

      if (s.includes('group by a.attendance_type, a.review_status')) {
        const buckets = new Map()
        for (const row of filtered) {
          const k = `${row.attendance_type}::${row.review_status}`
          buckets.set(k, (buckets.get(k) || 0) + 1)
        }
        const rows = [...buckets.entries()].map(([k, count]) => {
          const [attendance_type, review_status] = k.split('::')
          return { attendance_type, review_status, count }
        })
        return { rows, rowCount: rows.length }
      }

      const rows = filtered
        .map((a) => {
          const pa = state.assignments.find((x) => x.id === a.assignment_id) || {}
          const proj = state.projects.find((p) => Number(p.id) === Number(pa.project_id)) || {}
          const emp = state.employees.find((e) => Number(e.id) === Number(a.employee_id)) || {}
          const ci = a.paired_check_in_id
            ? state.attendances.find(
                (x) =>
                  x.id === a.paired_check_in_id &&
                  String(x.company_id).toLowerCase() === String(a.company_id).toLowerCase()
              )
            : null
          return {
            ...a,
            project_id: pa.project_id,
            assignment_role: pa.assignment_role || 'primary',
            project_code: proj.kode || `PRJ-${pa.project_id}`,
            project_name: proj.nama || `Project ${pa.project_id}`,
            employee_name: emp.nama || `Emp ${a.employee_id}`,
            employee_position: emp.jabatan || 'Staff',
            paired_check_in_review_status: ci ? ci.review_status : null,
          }
        })
        .sort((x, y) => {
          if (x.work_date !== y.work_date) return y.work_date.localeCompare(x.work_date)
          return String(y.client_timestamp || '').localeCompare(String(x.client_timestamp || ''))
        })

      return { rows, rowCount: rows.length }
    }

    if (s.includes('from timesheets t join project_assignments pa')) {
      if (failDataQuery) throw new Error('DB_TIMESHEET_READ_FAILED')
      // Guard Owner requirement: timesheet aggregation MUST NEVER leak 'a.' alias
      assert.equal(/\ba\./i.test(s), false, `Timesheet query leaked 'a.' alias: ${sql}`)
      assert.equal(s.includes('pa.company_id = t.company_id'), true)

      const fromMatch = s.match(/t\.work_date >= \$(\d+)/)
      const toMatch = s.match(/t\.work_date <= \$(\d+)/)

      const filtered = state.timesheets.filter((t) => {
        const pa = state.assignments.find(
          (x) => x.id === t.assignment_id && String(x.company_id).toLowerCase() === String(t.company_id).toLowerCase()
        )
        if (!pa) return false
        if (fromMatch && t.work_date < params[Number(fromMatch[1]) - 1]) return false
        if (toMatch && t.work_date > params[Number(toMatch[1]) - 1]) return false
        return matchesScopeSql(s, params, 't', t, pa)
      })

      const agg = {
        draft_count: filtered.filter((t) => t.status === 'draft').length,
        submitted_count: filtered.filter((t) => t.status === 'submitted').length,
        approved_count: filtered.filter((t) => t.status === 'approved').length,
        rejected_count: filtered.filter((t) => t.status === 'rejected').length,
        total_minutes: filtered.reduce((acc, t) => acc + Number(t.total_minutes || 0), 0),
      }
      return { rows: [agg], rowCount: 1 }
    }

    return { rows: [], rowCount: 0 }
  }

  return {
    state,
    queries,
    setFailScopeQuery(v) {
      failScopeQuery = Boolean(v)
    },
    setFailDataQuery(v) {
      failDataQuery = Boolean(v)
    },
    query,
  }
}

function makeDefaultDashboardSeed() {
  return {
    projects: [
      { id: 10, kode: 'NKP-10', nama: 'Jembatan NKP' },
      { id: 20, kode: 'PHL-20', nama: 'Gedung PHL' },
      { id: 30, kode: 'NKP-30', nama: 'Jalan NKP' },
    ],
    employees: [
      { id: 20, nama: 'Budi', jabatan: 'Inspector', home_company_id: 'nkp' },
      { id: 21, nama: 'Sari', jabatan: 'Engineer', home_company_id: 'nkp' },
      { id: 30, nama: 'Sup NKP', jabatan: 'SE', home_company_id: 'nkp' },
      { id: 40, nama: 'Op NKP', jabatan: 'Operator', home_company_id: 'nkp' },
      { id: 200, nama: 'Andi PHL', jabatan: 'Inspector', home_company_id: 'phl' },
    ],
    accounts: [
      { username: 'dev', role: 'dev', nama_lengkap: 'Developer', employee_id: null },
      { username: 'admin_nkp', role: 'admin', nama_lengkap: 'Admin NKP', employee_id: 99 },
      { username: 'sup_nkp', role: 'user', nama_lengkap: 'Sup NKP', employee_id: 30 },
      { username: 'emp_20', role: 'user', nama_lengkap: 'Budi', employee_id: 20 },
    ],
    assignments: [
      {
        id: UUID_ASN_NKP_P1,
        company_id: 'nkp',
        project_id: 10,
        employee_id: 20,
        field_role: 'tenaga_ahli',
        supervisor_username: 'sup_nkp',
        status: 'active',
      },
      {
        id: UUID_ASN_NKP_P3,
        company_id: 'nkp',
        project_id: 30,
        employee_id: 21,
        field_role: 'tenaga_ahli',
        supervisor_username: 'sup_other_nkp',
        status: 'active',
      },
      {
        id: UUID_ASN_PHL_P2,
        company_id: 'phl',
        project_id: 20,
        employee_id: 200,
        field_role: 'tenaga_ahli',
        supervisor_username: 'sup_phl',
        status: 'active',
      },
      // Cross-product matrix assignments: (P1=10, 'phl') and (P2=20, 'nkp')
      {
        id: UUID_ASN_PHL_P1,
        company_id: 'phl',
        project_id: 10,
        employee_id: 200,
        field_role: 'tenaga_ahli',
        supervisor_username: 'sup_other',
        status: 'active',
      },
      {
        id: UUID_ASN_NKP_P2,
        company_id: 'nkp',
        project_id: 20,
        employee_id: 21,
        field_role: 'tenaga_ahli',
        supervisor_username: 'sup_other_nkp',
        status: 'active',
      },
    ],
    accountCompanies: [
      { username: 'admin_nkp', company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit', is_active: true },
      // Legacy/unverified historical admin row -> MUST fail closed
      { username: 'hist_admin', company_id: 'nkp', role: 'admin', is_active: true },
      // Unverified base user with active JIT elevation -> MUST fail closed
      { username: 'hist_jit_user', company_id: 'nkp', role: 'user', provenanceStatus: 'unverified_historical', is_active: true },
      // Verified explicit user with active JIT elevation -> MUST pass
      { username: 'jit_verified', company_id: 'nkp', role: 'user', provenanceStatus: 'verified_explicit', is_active: true },
    ],
    roleElevations: [
      { username: 'hist_jit_user', company_id: 'nkp', status: 'approved', elevated_until: '2026-12-09T00:00:00.000Z' },
      { username: 'jit_verified', company_id: 'nkp', status: 'approved', elevated_until: '2026-12-09T00:00:00.000Z' },
    ],
    attendances: [
      // NKP P1 (emp 20): all 7 review_status variants represented across rows
      {
        id: UUID_CI_REJ,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'rejected',
      },
      {
        id: UUID_CO_REJ,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_out',
        paired_check_in_id: UUID_CI_REJ,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T09:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'pending',
      },
      {
        id: UUID_CI_PEND,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-07',
        client_timestamp: '2026-12-07T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'operator_proposal',
        verification_level: 'manual_recorded',
        review_status: 'pending',
      },
      {
        id: UUID_CO_PEND,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_out',
        paired_check_in_id: UUID_CI_PEND,
        work_date: '2026-12-07',
        client_timestamp: '2026-12-07T09:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'operator_proposal',
        verification_level: 'manual_recorded',
        review_status: 'approved',
      },
      {
        id: UUID_CI_DIRECT,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-06',
        client_timestamp: '2026-12-06T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
      },
      {
        id: UUID_CI_AUTH,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-05',
        client_timestamp: '2026-12-05T01:00:00.000Z',
        attendance_method: 'traditional',
        attendance_source: 'supervisor_entry',
        verification_level: 'manual_recorded',
        review_status: 'recorded_by_authority',
      },
      {
        id: UUID_CI_AUTO,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-04',
        client_timestamp: '2026-12-04T01:00:00.000Z',
        attendance_method: 'biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'biometric_verified',
        review_status: 'auto_verified',
      },
      {
        id: UUID_CI_APPR,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-03',
        client_timestamp: '2026-12-03T01:00:00.000Z',
        attendance_method: 'offline_fallback',
        attendance_source: 'field_pwa_offline_sync',
        verification_level: 'authenticated_session',
        review_status: 'approved',
      },
      {
        id: UUID_CI_LEGACY,
        company_id: 'nkp',
        employee_id: 20,
        assignment_id: UUID_ASN_NKP_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-02',
        client_timestamp: '2026-12-02T01:00:00.000Z',
        attendance_method: 'legacy_unknown',
        attendance_source: 'legacy_unknown',
        verification_level: 'legacy_unknown',
        review_status: 'legacy_recorded',
      },
      // NKP P3 (emp 21 — different project inside NKP)
      {
        id: UUID_ATT_NKP_P3,
        company_id: 'nkp',
        employee_id: 21,
        assignment_id: UUID_ASN_NKP_P3,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
      },
      // PHL P2 (emp 200)
      {
        id: UUID_ATT_PHL_P2,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL_P2,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
      },
      // Cross-product pair traps: (P1=10, 'phl') & (P2=20, 'nkp')
      {
        id: UUID_ATT_PHL_P1,
        company_id: 'phl',
        employee_id: 200,
        assignment_id: UUID_ASN_PHL_P1,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
      },
      {
        id: UUID_ATT_NKP_P2,
        company_id: 'nkp',
        employee_id: 21,
        assignment_id: UUID_ASN_NKP_P2,
        attendance_type: 'check_in',
        paired_check_in_id: null,
        work_date: '2026-12-08',
        client_timestamp: '2026-12-08T01:00:00.000Z',
        attendance_method: 'digital_non_biometric',
        attendance_source: 'field_pwa_online',
        verification_level: 'authenticated_session',
        review_status: 'recorded_direct',
      },
    ],
    timesheets: [
      { company_id: 'nkp', assignment_id: UUID_ASN_NKP_P1, employee_id: 20, work_date: '2026-12-08', status: 'draft', total_minutes: 120 },
      { company_id: 'nkp', assignment_id: UUID_ASN_NKP_P1, employee_id: 20, work_date: '2026-12-08', status: 'approved', total_minutes: 480 },
      { company_id: 'phl', assignment_id: UUID_ASN_PHL_P2, employee_id: 200, work_date: '2026-12-08', status: 'submitted', total_minutes: 240 },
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
// 1. Static Guards (T-32 / A6 & B18)
// ===========================================================================
describe('Gate 3.2D — Static Guards (T-32 / A6 & B18)', () => {
  it('fieldAttendance.mjs contains zero forbidden legacy/env-fallback identifiers', () => {
    for (const sym of [
      'isDev',
      'isOfficeAdmin',
      'adminCompanyIds',
      'accessibleCompanyIds',
      'effectiveRole',
      'listActiveCompanies',
      'resolveEffectiveMembershipRows',
    ]) {
      assert.equal(new RegExp(`\\b${sym}\\b`).test(FIELD_ATTENDANCE_SRC), false, `Forbidden symbol: ${sym}`)
    }
    assert.equal(/NODE_ENV\s*\|\||SIDANDI_ENV\s*\|\||\|\|\s*['"]development['"]/.test(FIELD_ATTENDANCE_SRC), false)
  })

  it('field.mjs GET /attendances and GET /summary blocks contain zero isDev bypass or adminCompanyIds', () => {
    const attStart = FIELD_ROUTER_SRC.indexOf("if (pathname === '/api/v1/field/attendances')")
    const attEnd = FIELD_ROUTER_SRC.indexOf('// 6. PUT / GET /api/v1/field/timesheets')
    const attBlock = FIELD_ROUTER_SRC.slice(attStart, attEnd)
    assert.ok(attStart > 0 && attEnd > attStart)
    assert.equal(/userCtx\.isDev|adminCompanyIds/.test(attBlock), false)

    const sumStart = FIELD_ROUTER_SRC.indexOf("if (pathname === '/api/v1/field/summary'")
    const sumEnd = FIELD_ROUTER_SRC.indexOf("sendFieldError(sendJson, res, 404, 'NOT_FOUND'", sumStart)
    const sumBlock = FIELD_ROUTER_SRC.slice(sumStart, sumEnd)
    assert.ok(sumStart > 0 && sumEnd > sumStart)
    assert.equal(/userCtx\.isDev|adminCompanyIds/.test(sumBlock), false)
    assert.equal(sumBlock.includes('pa.company_id = t.company_id'), true)
  })
})

// ===========================================================================
// 2. Derived Warnings & Query Filters on GET /attendances (T-18)
// ===========================================================================
describe('Gate 3.2D — GET /attendances Derived Warnings & Filters (T-18)', () => {
  it('T-18: emits PAIRED_CHECK_IN_REJECTED on check_out paired with rejected check_in, omits internal helper col, and supports filters', async () => {
    const routes = createRoutesForTest()
    const pool = createDashboardMockPool(makeDefaultDashboardSeed())
    const supCtx = {
      username: 'sup_nkp',
      employeeId: 30,
      callerActiveAssignments: [
        { projectId: 10, companyId: 'nkp', supervisorUsername: 'sup_nkp', status: 'active' },
      ],
    }

    const res = await routes.listAttendances(
      pool,
      supCtx,
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(res.ok, true)
    assert.equal(res.status, 200)
    assert.equal(res.items.length, 9) // Only NKP P1 rows

    const coRej = res.items.find((r) => r.id === UUID_CO_REJ)
    assert.equal(coRej.paired_check_in_rejected, true)
    assert.deepEqual(coRej.derived_warnings, ['PAIRED_CHECK_IN_REJECTED'])
    assert.equal('paired_check_in_review_status' in coRej, false)

    const coPend = res.items.find((r) => r.id === UUID_CO_PEND)
    assert.equal(coPend.paired_check_in_rejected, false)
    assert.deepEqual(coPend.derived_warnings, [])

    const ciRej = res.items.find((r) => r.id === UUID_CI_REJ)
    assert.equal(ciRej.paired_check_in_rejected, false)
    assert.deepEqual(ciRej.derived_warnings, [])

    // Filter by reviewStatus, attendanceSource, attendanceMethod, projectId, employeeId, assignmentId, from/to
    const filtered = await routes.listAttendances(
      pool,
      supCtx,
      new URL(
        `http://localhost/api/v1/field/attendances?assignmentId=${UUID_ASN_NKP_P1}&from=2026-12-08&to=2026-12-08&reviewStatus=pending&attendanceSource=field_pwa_offline_sync&attendanceMethod=offline_fallback&projectId=10&employeeId=20`
      ),
      { nowMs: NOW_MS }
    )
    assert.equal(filtered.ok, true)
    assert.equal(filtered.items.length, 1)
    assert.equal(filtered.items[0].id, UUID_CO_REJ)
  })
})

// ===========================================================================
// 3. Dashboard Breakdown & Backward Compatibility (T-28)
// ===========================================================================
describe('Gate 3.2D — GET /summary Breakdown & Tenant Isolation (T-28)', () => {
  it('T-28: preserves v1 raw checkIns/checkOuts, separates legacy_recorded from recognized (D3), & scopes timesheets with alias t.', async () => {
    const seed = makeDefaultDashboardSeed()
    const pool = createDashboardMockPool(seed)
    let sentStatus = null
    let sentPayload = null

    const fieldRouter = createFieldRoutes({
      getDbPool: () => pool,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => null,
      localFieldMediaDir: '',
      allowedOrigins: ['http://localhost'],
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin', namaLengkap: 'Admin NKP' }),
      resolveIdentity: async () => null,
      // Even if legacy companyCtx claims broader access, Gate 3.2D ignores it
      resolveRequestCompanyContext: async () => ({
        memberships: [{ companyId: 'phl', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from(''),
      sendJson: (_res, status, data) => {
        sentStatus = status
        sentPayload = data
      },
      rotateFieldRefreshSession: async () => null,
      destroyFieldSessionByRefreshToken: async () => {},
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
    })

    const req = {
      method: 'GET',
      url: '/api/v1/field/summary',
      headers: { host: 'localhost', 'x-company-id': 'phl' },
    }
    const handled = await fieldRouter.handle(req, {}, '/api/v1/field/summary', new URL('http://localhost/api/v1/field/summary'))
    assert.equal(handled, true)
    assert.equal(sentStatus, 200)
    assert.equal(sentPayload.ok, true)

    const s = sentPayload.summary
    // Admin NKP sees all NKP attendances (9 on P1 + 1 on P3 + 1 on P2 = 11), ZERO PHL attendances
    assert.equal(s.checkIns, 9)
    assert.equal(s.checkOuts, 2)
    assert.equal(s.attendanceBreakdown.recognized.total, 7) // 3 recorded_direct + 1 recorded_by_authority + 1 auto_verified + 2 approved
    assert.equal(s.attendanceBreakdown.pending.total, 2)
    assert.equal(s.attendanceBreakdown.rejected.total, 1)
    assert.equal(s.attendanceBreakdown.legacy.total, 1)

    const byStatusSum = Object.values(s.attendanceBreakdown.byReviewStatus).reduce((acc, n) => acc + n, 0)
    assert.equal(byStatusSum, s.checkIns + s.checkOuts)

    // Backward-compatible timesheet fields (scoped to NKP only, PHL 240m excluded)
    assert.equal(s.timesheetsDraft, 1)
    assert.equal(s.timesheetsSubmitted, 0)
    assert.equal(s.timesheetsApproved, 1)
    assert.equal(s.timesheetsRejected, 0)
    assert.equal(s.totalMinutes, 600)
  })
})

// ===========================================================================
// 4. Tenant Hardening, Provenance & Dashboard Scope Matrix (T-31, T-37, T-38)
// ===========================================================================
describe('Gate 3.2D — Tenant Hardening & Scope Matrix (T-31, T-37, T-38)', () => {
  it('T-31 (A1–A5, A7): blocks global dev without explicit membership, blocks X-Company-Id spoof, and returns 503 on DB error', async () => {
    const routes = createRoutesForTest()
    const pool = createDashboardMockPool(makeDefaultDashboardSeed())

    // Global dev with zero verified_explicit memberships -> empty list / zero counters
    const devCtx = { username: 'dev', employeeId: null, isDev: true, adminCompanyIds: ['nkp', 'phl'], callerActiveAssignments: [] }
    const devList = await routes.listAttendances(pool, devCtx, new URL('http://localhost/api/v1/field/attendances'), { nowMs: NOW_MS })
    assert.equal(devList.ok, true)
    assert.deepEqual(devList.items, [])

    const devSum = await routes.getAttendanceSummary(pool, devCtx, { nowMs: NOW_MS })
    assert.equal(devSum.ok, true)
    assert.equal(devSum.checkIns, 0)
    assert.equal(devSum.checkOuts, 0)
    assert.equal(devSum.attendanceBreakdown.recognized.total, 0)

    // Global dev granted verified_explicit admin on NKP only -> sees ONLY NKP, not PHL (even with X-Company-Id: phl spoof)
    pool.state.accountCompanies.push({
      username: 'dev',
      company_id: 'nkp',
      role: 'admin',
      provenanceStatus: 'verified_explicit',
      is_active: true,
    })
    const devNkpList = await routes.listAttendances(pool, devCtx, new URL('http://localhost/api/v1/field/attendances'), { nowMs: NOW_MS })
    assert.equal(devNkpList.ok, true)
    assert.equal(devNkpList.items.every((r) => r.company_id === 'nkp'), true)
    assert.equal(devNkpList.items.some((r) => r.company_id === 'phl'), false)

    // Fail-closed 503 on DB error and null pool
    pool.setFailScopeQuery(true)
    const errList = await routes.listAttendances(pool, devCtx, new URL('http://localhost/api/v1/field/attendances'), { nowMs: NOW_MS })
    assert.equal(errList.ok, false)
    assert.equal(errList.status, 503)
    assert.equal(errList.code, 'SERVICE_UNAVAILABLE')

    const nullPoolSum = await routes.getAttendanceSummary(null, devCtx, { nowMs: NOW_MS })
    assert.equal(nullPoolSum.ok, false)
    assert.equal(nullPoolSum.status, 503)
    assert.equal(nullPoolSum.code, 'SERVICE_UNAVAILABLE')
  })

  it('T-37 (A9): unverified_historical & JIT elevation on unverified base fail closed; verified_explicit + active JIT passes', async () => {
    const routes = createRoutesForTest()
    const pool = createDashboardMockPool(makeDefaultDashboardSeed())

    for (const username of ['hist_admin', 'hist_jit_user']) {
      const ctx = { username, employeeId: null, callerActiveAssignments: [] }
      const listRes = await routes.listAttendances(pool, ctx, new URL('http://localhost/api/v1/field/attendances'), { nowMs: NOW_MS })
      assert.equal(listRes.ok, true)
      assert.deepEqual(listRes.items, [])

      const sumRes = await routes.getAttendanceSummary(pool, ctx, { nowMs: NOW_MS })
      assert.equal(sumRes.ok, true)
      assert.equal(sumRes.checkIns, 0)
    }

    const jitValid = await routes.listAttendances(
      pool,
      { username: 'jit_verified', employeeId: null, callerActiveAssignments: [] },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(jitValid.ok, true)
    assert.equal(jitValid.items.length, 11)
    assert.equal(jitValid.items.every((r) => r.company_id === 'nkp'), true)
  })

  it('T-38 (A10): allows 4 scope paths without account_companies & blocks multi-assignment (P1,A)+(P2,B) cross-products', async () => {
    const routes = createRoutesForTest()
    const pool = createDashboardMockPool(makeDefaultDashboardSeed())

    // 1) Supervisor via supervisor_username without account_companies
    const supUserRes = await routes.listAttendances(
      pool,
      {
        username: 'sup_nkp',
        employeeId: 30,
        callerActiveAssignments: [{ projectId: 10, companyId: 'nkp', supervisorUsername: 'sup_nkp', status: 'active' }],
      },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(supUserRes.items.length, 9)
    assert.equal(supUserRes.items.some((r) => r.id === UUID_ATT_NKP_P3 || r.id === UUID_ATT_PHL_P1), false)

    // 2) Supervisor via active field_role = supervisor_engineer without account_companies
    const seRoleRes = await routes.listAttendances(
      pool,
      {
        username: 'se_nkp',
        employeeId: 31,
        callerActiveAssignments: [
          { projectId: 10, companyId: 'nkp', employeeId: 31, fieldRole: 'supervisor_engineer', status: 'active' },
        ],
      },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(seRoleRes.items.length, 9)

    // 3) Operator via active field_role = operator_komputer without account_companies
    const opRes = await routes.listAttendances(
      pool,
      {
        username: 'op_nkp',
        employeeId: 40,
        callerActiveAssignments: [
          { projectId: 10, companyId: 'nkp', employeeId: 40, fieldRole: 'operator_komputer', status: 'active' },
        ],
      },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(opRes.items.length, 9)

    // 4) Regular employee (tenaga_ahli) sees ONLY own records in bound company (not colleague emp 21, not PHL)
    const empRes = await routes.listAttendances(
      pool,
      {
        username: 'emp_20',
        employeeId: 20,
        callerActiveAssignments: [
          { projectId: 10, companyId: 'nkp', employeeId: 20, fieldRole: 'tenaga_ahli', status: 'active' },
        ],
      },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(empRes.items.length, 9)
    assert.equal(empRes.items.every((r) => Number(r.employee_id) === 20 && r.company_id === 'nkp'), true)

    // 5) Multi-assignment anti cross-product: valid (P1=10, 'nkp') + (P2=20, 'phl')
    // MUST see (10, nkp) [9 rows] and (20, phl) [1 row] = 10 rows total,
    // and MUST NOT see (10, phl) [UUID_ATT_PHL_P1] nor (20, nkp) [UUID_ATT_NKP_P2]
    const dualRes = await routes.listAttendances(
      pool,
      {
        username: 'dual_se',
        employeeId: 50,
        callerActiveAssignments: [
          { projectId: 10, companyId: 'nkp', employeeId: 50, fieldRole: 'supervisor_engineer', status: 'active' },
          { projectId: 20, companyId: 'phl', employeeId: 50, fieldRole: 'operator_komputer', status: 'active' },
        ],
      },
      new URL('http://localhost/api/v1/field/attendances'),
      { nowMs: NOW_MS }
    )
    assert.equal(dualRes.items.length, 10)
    assert.equal(dualRes.items.some((r) => r.id === UUID_ATT_PHL_P1), false)
    assert.equal(dualRes.items.some((r) => r.id === UUID_ATT_NKP_P2), false)
    assert.equal(dualRes.items.some((r) => r.id === UUID_ATT_PHL_P2), true)
  })

  it('HTTP GET /api/v1/field/attendances delegation rejects non-GET/POST with 405 & propagates 503 on scope error', async () => {
    const pool = createDashboardMockPool(makeDefaultDashboardSeed())
    let lastStatus = null
    let lastBody = null

    const fieldRouter = createFieldRoutes({
      getDbPool: () => pool,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => null,
      localFieldMediaDir: '',
      allowedOrigins: ['http://localhost'],
      requireIdentity: async () => ({ username: 'sup_nkp', role: 'user', namaLengkap: 'Sup NKP' }),
      resolveIdentity: async () => null,
      resolveRequestCompanyContext: async () => ({ memberships: [] }),
      readRawBody: async () => Buffer.from(''),
      sendJson: (_res, status, data) => {
        lastStatus = status
        lastBody = data
      },
      rotateFieldRefreshSession: async () => null,
      destroyFieldSessionByRefreshToken: async () => {},
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
    })

    // GET /attendances delegated cleanly
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/attendances', headers: { host: 'localhost' } },
      {},
      '/api/v1/field/attendances',
      new URL('http://localhost/api/v1/field/attendances')
    )
    assert.equal(lastStatus, 200)
    assert.equal(lastBody.ok, true)
    assert.equal(lastBody.items.length, 9)

    // PUT /attendances -> 405 METHOD_NOT_ALLOWED
    await fieldRouter.handle(
      { method: 'PUT', url: '/api/v1/field/attendances', headers: { host: 'localhost' } },
      {},
      '/api/v1/field/attendances',
      new URL('http://localhost/api/v1/field/attendances')
    )
    assert.equal(lastStatus, 405)
    assert.equal(lastBody.code, 'METHOD_NOT_ALLOWED')

    // Scope failure -> 503 SERVICE_UNAVAILABLE on GET /attendances and GET /summary
    pool.setFailScopeQuery(true)
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/attendances', headers: { host: 'localhost' } },
      {},
      '/api/v1/field/attendances',
      new URL('http://localhost/api/v1/field/attendances')
    )
    assert.equal(lastStatus, 503)
    assert.equal(lastBody.code, 'SERVICE_UNAVAILABLE')

    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/summary', headers: { host: 'localhost' } },
      {},
      '/api/v1/field/summary',
      new URL('http://localhost/api/v1/field/summary')
    )
    assert.equal(lastStatus, 503)
    assert.equal(lastBody.code, 'SERVICE_UNAVAILABLE')
  })
})
