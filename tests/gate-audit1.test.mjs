// Gate AUDIT-1 — P0 Cross-Repo Blocker Regression Tests (SiDANDI Backend & Web Admin Contracts)
// Covers: CRIT-01, HIGH-BE-02, CRIT-05, HIGH-FLD-02, CRIT-06, CRIT-03, CRIT-02 (ZERO live DB).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveIdentity } from '../preview-server.mjs'
import { createAuthRoutes } from '../server/routes/auth.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'
import { buildAttendanceSummaryBreakdown } from '../server/attendanceContract.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function makeMockRes() {
  const emitter = new EventEmitter()
  const chunks = []
  const res = Object.assign(emitter, {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    setHeader(name, val) {
      res.headers[String(name).toLowerCase()] = val
    },
    writeHead(status, headers = {}) {
      res.statusCode = status
      for (const [k, v] of Object.entries(headers)) {
        res.headers[String(k).toLowerCase()] = v
      }
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    },
    end(payload) {
      if (payload !== undefined && payload !== null) {
        chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)))
      }
      res.rawBody = Buffer.concat(chunks)
      try {
        res.body = JSON.parse(res.rawBody.toString('utf8'))
      } catch {
        res.body = null
      }
    },
  })
  const sendJson = (r, status, payload) => {
    r.writeHead(status, { 'Content-Type': 'application/json' })
    r.end(JSON.stringify(payload))
  }
  return { res, sendJson }
}

describe('Gate AUDIT-1 — Cross-Repo P0 Security, Session & Migration Contracts', () => {
  it('[CRIT-01] db/migrate.mjs runs bootstrapCoreTables() before SQL files & 020 reconciles schema cleanly', () => {
    const migrateSrc = fs.readFileSync(path.join(ROOT_DIR, 'db/migrate.mjs'), 'utf8')
    const bootstrapIdx = migrateSrc.indexOf('await bootstrapCoreTables(pool)')
    const filesLoopIdx = migrateSrc.indexOf('const files = fs.readdirSync')
    assert.ok(bootstrapIdx > 0, 'migrate.mjs wajib memanggil bootstrapCoreTables(pool)')
    assert.ok(bootstrapIdx < filesLoopIdx, 'bootstrapCoreTables(pool) wajib berjalan sebelum loop SQL 001..N')

    const sql020 = fs.readFileSync(path.join(ROOT_DIR, 'db/020_schema_reconciliation.sql'), 'utf8')
    assert.match(sql020, /add column if not exists home_company_id text/i)
    assert.match(sql020, /add column if not exists pool_scope text not null default 'shared'/i)
    assert.match(sql020, /add column if not exists mobilization_status text not null default 'tersedia'/i)
    assert.match(sql020, /add column if not exists company_id text not null default 'shared'/i)
    assert.doesNotMatch(sql020, /employees_pool_scope_chk|employees_mobilization_status_chk/i)
    assert.match(sql020, /alter column geofence_radius_m set default 250/i)
    assert.match(sql020, /add column if not exists access_expires_at timestamptz/i)
    assert.match(sql020, /drop index if exists idx_sessions_expires_at/i)
    assert.match(sql020, /drop index if exists sessions_refresh_hash_idx/i)
    assert.match(sql020, /drop index if exists idx_activity_logs_created_at/i)
    assert.match(sql020, /idx_archive_documents_company_created/i)
    assert.match(sql020, /idx_archive_documents_r2_key/i)
    assert.match(sql020, /idx_activity_logs_company_created/i)
    assert.match(sql020, /idx_projects_company_id/i)
    assert.match(sql020, /idx_employees_home_company_pool/i)
    assert.match(sql020, /idx_employee_loans_owner_status/i)
    assert.match(sql020, /idx_sessions_username_lower/i)
  })

  it('[HIGH-BE-02] resolveIdentity enforces persisted access_expires_at across cold memory cache', async () => {
    const nowMs = Date.parse('2026-12-12T10:00:00.000Z')
    const futureRefresh = new Date(nowMs + 7 * 24 * 3600 * 1000).toISOString()

    // 1. Expired Field access_expires_at with valid 7d expires_at -> MUST return null even on cold Map
    let capturedSql = ''
    const expiredDb = {
      async query(sql) {
        capturedSql = String(sql)
        return {
          rows: [
            {
              username: 'field_worker',
              role: 'user',
              client_type: 'field',
              scope: 'full',
              device_id: 'dev-001',
              refresh_hash: 'rf_hash',
              expires_at: futureRefresh,
              access_expires_at: new Date(nowMs - 60_000).toISOString(),
              created_at: new Date(nowMs - 31 * 60_000).toISOString(),
              nama_lengkap: 'Petugas Satu',
            },
          ],
        }
      },
    }
    const coldSessionsExpired = new Map()
    const expiredRes = await resolveIdentity(
      { headers: { authorization: 'Bearer sd_expired_access_token' } },
      { db: expiredDb, sessions: coldSessionsExpired, nowMs }
    )
    assert.match(capturedSql.toLowerCase(), /s\.access_expires_at/)
    assert.equal(expiredRes, null, 'Expired Field access token MUST NOT be accepted after server restart')

    // 2. Legacy pre-020 row without access_expires_at whose created_at was 2h ago -> expires at created_at+30m
    const legacyExpiredDb = {
      async query() {
        return {
          rows: [
            {
              username: 'field_worker',
              role: 'user',
              client_type: 'field',
              scope: 'full',
              device_id: 'dev-001',
              refresh_hash: 'rf_hash',
              expires_at: futureRefresh,
              access_expires_at: null,
              created_at: new Date(nowMs - 2 * 3600 * 1000).toISOString(),
              nama_lengkap: 'Petugas Lama',
            },
          ],
        }
      },
    }
    const legacyRes = await resolveIdentity(
      { headers: { authorization: 'Bearer sd_legacy_expired' } },
      { db: legacyExpiredDb, sessions: new Map(), nowMs }
    )
    assert.equal(legacyRes, null)

    // 3. Active access_expires_at -> succeeds and preserves deviceId
    const activeDb = {
      async query() {
        return {
          rows: [
            {
              username: 'field_worker',
              role: 'user',
              client_type: 'field',
              scope: 'full',
              device_id: 'dev-android-77',
              refresh_hash: 'rf_hash',
              expires_at: futureRefresh,
              access_expires_at: new Date(nowMs + 10 * 60_000).toISOString(),
              created_at: new Date(nowMs - 5 * 60_000).toISOString(),
              nama_lengkap: 'Petugas Aktif',
            },
          ],
        }
      },
    }
    const activeRes = await resolveIdentity(
      { headers: { authorization: 'Bearer sd_active_access' } },
      { db: activeDb, sessions: new Map(), nowMs }
    )
    assert.ok(activeRes)
    assert.equal(activeRes.username, 'field_worker')
    assert.equal(activeRes.clientType, 'field')
    assert.equal(activeRes.deviceId, 'dev-android-77')
  })

  it('[CRIT-05 & HIGH-FLD-02] allows X-Company-Id for active assignment company without privilege escalation and filters summary/attendances by verified companyId', async () => {
    const dbState = {
      accounts: [
        { username: 'loaned_worker', role: 'user', nama_lengkap: 'Budi Pinjaman', employee_id: 10 },
        { username: 'hr_multi', role: 'admin', nama_lengkap: 'Siti Multi', employee_id: null },
      ],
      employees: [{ id: 10, nama: 'Budi Pinjaman', jabatan: 'Staff', home_company_id: 'nkp' }],
      projects: [
        { id: 101, kode: 'NKP-01', nama: 'Proyek NKP', company_id: 'nkp' },
        { id: 202, kode: 'PHL-02', nama: 'Proyek PHL', company_id: 'phl' },
      ],
      assignments: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          company_id: 'phl',
          project_id: 202,
          employee_id: 10,
          assignment_role: 'primary',
          field_role: 'tenaga_ahli',
          supervisor_username: 'se_phl',
          start_date: '2026-12-01',
          end_date: '2026-12-31',
          status: 'active',
        },
      ],
      accountCompanies: [
        { username: 'loaned_worker', company_id: 'nkp', role: 'user', is_active: true, provenance_status: 'verified_explicit' },
        { username: 'hr_multi', company_id: 'nkp', role: 'admin', is_active: true, provenance_status: 'verified_explicit' },
        { username: 'hr_multi', company_id: 'phl', role: 'admin', is_active: true, provenance_status: 'verified_explicit' },
      ],
      attendances: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          client_event_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
          company_id: 'nkp',
          employee_id: 10,
          assignment_id: '22222222-2222-4222-8222-222222222222',
          work_date: '2026-12-10',
          attendance_type: 'check_in',
          paired_check_in_id: null,
          client_timestamp: '2026-12-10T01:00:00.000Z',
          server_received_at: '2026-12-10T01:00:02.000Z',
          timezone: 'Asia/Jakarta',
          gps_status: 'ok',
          attendance_method: 'digital_non_biometric',
          attendance_source: 'field_pwa_online',
          review_status: 'approved',
        },
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
          client_event_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
          company_id: 'phl',
          employee_id: 10,
          assignment_id: '11111111-1111-4111-8111-111111111111',
          work_date: '2026-12-10',
          attendance_type: 'check_in',
          paired_check_in_id: null,
          client_timestamp: '2026-12-10T01:30:00.000Z',
          server_received_at: '2026-12-10T01:30:02.000Z',
          timezone: 'Asia/Jakarta',
          gps_status: 'ok',
          attendance_method: 'biometric',
          attendance_source: 'field_pwa_online',
          review_status: 'pending',
          has_active_reopen_cycle: true,
        },
      ],
      timesheets: [
        { company_id: 'nkp', assignment_id: '22222222-2222-4222-8222-222222222222', work_date: '2026-12-10', status: 'approved', total_minutes: 480 },
        { company_id: 'phl', assignment_id: '11111111-1111-4111-8111-111111111111', work_date: '2026-12-10', status: 'submitted', total_minutes: 300 },
      ],
    }

    const mockPool = {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        if (s.includes('from accounts a left join employees e')) {
          const uname = String(params[0] || '').toLowerCase()
          const acc = dbState.accounts.find((x) => x.username.toLowerCase() === uname)
          if (!acc) return { rows: [] }
          const emp = dbState.employees.find((e) => e.id === acc.employee_id) || {}
          return {
            rows: [
              {
                ...acc,
                employee_name: emp.nama || null,
                employee_position: emp.jabatan || null,
                home_company_id: emp.home_company_id || null,
              },
            ],
          }
        }
        if (s.includes('from account_companies ac')) {
          const uname = String(params[0] || '').toLowerCase()
          return {
            rows: dbState.accountCompanies.filter((r) => r.username.toLowerCase() === uname),
          }
        }
        if (s.includes('from role_elevation_requests')) {
          return { rows: [] }
        }
        if (s.includes('from project_assignments where lower(supervisor_username)')) {
          return { rows: [] }
        }
        if (s.includes("from project_assignments where employee_id = $1 and status = 'active'")) {
          const empId = Number(params[0])
          return {
            rows: dbState.assignments.filter((a) => a.employee_id === empId && a.status === 'active'),
          }
        }
        if (s.includes('from project_assignments pa') && !s.includes('from attendances') && !s.includes('from timesheets')) {
          const empId = Number(params[0])
          return {
            rows: dbState.assignments
              .filter((a) => a.employee_id === empId)
              .map((a) => ({
                ...a,
                project_code: 'PHL-02',
                project_name: 'Proyek PHL',
                project_timezone: 'Asia/Jakarta',
                site_lat: null,
                site_lng: null,
                geofence_radius_m: 250,
                company_code: 'PHL',
                company_name: 'PT PHL',
              })),
          }
        }
        if (s.includes('from attendances a join project_assignments pa')) {
          const eqCidMatch = s.match(/and a\.company_id = \$(\d+)/)
          const cidFilter = eqCidMatch ? String(params[Number(eqCidMatch[1]) - 1]).toLowerCase() : null
          const adminMatch = s.match(/a\.company_id = any\(\$(\d+)::text\[\]\)/)
          const adminCids = adminMatch ? params[Number(adminMatch[1]) - 1] : null
          const rows = dbState.attendances.filter((a) => {
            if (adminCids && !adminCids.includes(a.company_id)) return false
            if (cidFilter && a.company_id !== cidFilter) return false
            return true
          })
          if (s.includes('group by a.attendance_type, a.review_status')) {
            return {
              rows: rows.map((r) => ({
                attendance_type: r.attendance_type,
                review_status: r.review_status,
                count: 1,
              })),
            }
          }
          return { rows }
        }
        if (s.includes('from timesheets t join project_assignments pa')) {
          const eqCidMatch = s.match(/and t\.company_id = \$(\d+)/)
          const cidFilter = eqCidMatch ? String(params[Number(eqCidMatch[1]) - 1]).toLowerCase() : null
          const adminMatch = s.match(/t\.company_id = any\(\$(\d+)::text\[\]\)/)
          const adminCids = adminMatch ? params[Number(adminMatch[1]) - 1] : null
          const rows = dbState.timesheets.filter((t) => {
            if (adminCids && !adminCids.includes(t.company_id)) return false
            if (cidFilter && t.company_id !== cidFilter) return false
            return true
          })
          return {
            rows: [
              {
                draft_count: 0,
                submitted_count: rows.filter((r) => r.status === 'submitted').length,
                approved_count: rows.filter((r) => r.status === 'approved').length,
                rejected_count: 0,
                total_minutes: rows.reduce((sum, r) => sum + r.total_minutes, 0),
              },
            ],
          }
        }
        return { rows: [] }
      },
    }

    const resolveRequestCompanyContext = async (req, identity) => {
      const memberships = dbState.accountCompanies
        .filter((r) => r.username === identity.username)
        .map((r) => ({
          companyId: r.company_id,
          code: r.company_id.toUpperCase(),
          name: `PT ${r.company_id.toUpperCase()}`,
          baseRole: r.role,
          effectiveRole: r.role,
          elevatedUntil: null,
        }))
      const reqCid = String(req?.headers?.['x-company-id'] || '').trim().toLowerCase()
      if (reqCid && !memberships.some((m) => m.companyId === reqCid)) {
        return { activeCompanyId: null, memberships: [], invalidRequestedCompany: true, requestedCompanyId: reqCid }
      }
      return {
        activeCompanyId: reqCid || memberships[0]?.companyId || null,
        memberships,
        invalidRequestedCompany: false,
      }
    }

    const { sendJson } = makeMockRes()
    const fieldRouter = createFieldRoutes({
      getDbPool: () => mockPool,
      requireIdentity: async (req) => {
        const u = req.headers['x-test-user'] || 'loaned_worker'
        return { username: u, role: u === 'hr_multi' ? 'admin' : 'user', clientType: 'field', token: 'tok' }
      },
      resolveIdentity: async () => null,
      resolveRequestCompanyContext,
      readRawBody: async () => Buffer.from('{}'),
      sendJson,
      destroySession: async () => {},
    })

    // 1. Loaned NKP employee with active PHL assignment sends X-Company-Id: phl -> 200 & NEVER elevated to admin
    const resMePhl = makeMockRes()
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/me', headers: { 'x-test-user': 'loaned_worker', 'x-company-id': 'phl' } },
      resMePhl.res,
      '/api/v1/field/me',
      new URL('http://localhost/api/v1/field/me')
    )
    assert.equal(resMePhl.res.statusCode, 200)
    assert.equal(resMePhl.res.body.user.isOfficeAdmin, false)

    const resAsnPhl = makeMockRes()
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/assignments', headers: { 'x-test-user': 'loaned_worker', 'x-company-id': 'phl' } },
      resAsnPhl.res,
      '/api/v1/field/assignments',
      new URL('http://localhost/api/v1/field/assignments')
    )
    assert.equal(resAsnPhl.res.statusCode, 200)
    assert.equal(resAsnPhl.res.body.items.length, 1)

    // 2. Unauthorized X-Company-Id without membership or assignment -> still 403 TENANT_ACCESS_DENIED
    const resDenied = makeMockRes()
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/me', headers: { 'x-test-user': 'loaned_worker', 'x-company-id': 'kso_other' } },
      resDenied.res,
      '/api/v1/field/me',
      new URL('http://localhost/api/v1/field/me')
    )
    assert.equal(resDenied.res.statusCode, 403)
    assert.equal(resDenied.res.body.code, 'TENANT_ACCESS_DENIED')

    // 3. Multi-company admin requesting /summary?companyId=phl gets ONLY PHL counts (and real bucket contract)
    const resSummaryPhl = makeMockRes()
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/summary?companyId=phl', headers: { 'x-test-user': 'hr_multi', 'x-company-id': 'phl' } },
      resSummaryPhl.res,
      '/api/v1/field/summary',
      new URL('http://localhost/api/v1/field/summary?companyId=phl')
    )
    assert.equal(resSummaryPhl.res.statusCode, 200)
    assert.equal(resSummaryPhl.res.body.summary.attendanceBreakdown.recognized.total, 0)
    assert.equal(resSummaryPhl.res.body.summary.attendanceBreakdown.pending.total, 1)
    assert.equal(resSummaryPhl.res.body.summary.timesheetsSubmitted, 1)
    assert.equal(resSummaryPhl.res.body.summary.timesheetsApproved, 0)
    assert.equal(resSummaryPhl.res.body.summary.totalMinutes, 300)

    // 4. Multi-company admin requesting /attendances?companyId=phl gets ONLY PHL record + has_active_reopen_cycle
    const resAttPhl = makeMockRes()
    await fieldRouter.handle(
      { method: 'GET', url: '/api/v1/field/attendances?companyId=phl', headers: { 'x-test-user': 'hr_multi', 'x-company-id': 'phl' } },
      resAttPhl.res,
      '/api/v1/field/attendances',
      new URL('http://localhost/api/v1/field/attendances?companyId=phl')
    )
    assert.equal(resAttPhl.res.statusCode, 200)
    assert.equal(resAttPhl.res.body.items.length, 1)
    assert.equal(resAttPhl.res.body.items[0].company_id, 'phl')
    assert.equal(resAttPhl.res.body.items[0].has_active_reopen_cycle, true)

    // Contract sanity check with real buildAttendanceSummaryBreakdown
    const directContract = buildAttendanceSummaryBreakdown([{ attendance_type: 'check_in', review_status: 'pending', count: 1 }])
    assert.deepEqual(directContract.attendanceBreakdown.pending, { total: 1, checkIns: 1, checkOuts: 0 })
  })

  it('[CRIT-06] POST /api/profile/2fa/verify mints full Field session + refresh cookie when clientType=field', async () => {
    const { sendJson } = makeMockRes()
    let mintedField = null
    let setCookieArgs = null
    let webUpgradedToken = null
    const mockReqBody = JSON.stringify({ code: '123456' })
    const sessions = new Map()
    const fieldAccessExp = Date.parse('2026-12-12T10:30:00.000Z')

    function makeAuthRouter(currentClientType) {
      return createAuthRoutes({
        getDbPool: () => ({ async query() { return { rows: [] } } }),
        requireIdentity: async () => ({
          username: 'worker1',
          role: 'user',
          clientType: currentClientType,
          deviceId: 'dev-field-99',
          scope: '2fa_setup_only',
          token: 'setup_tok_1',
        }),
        requireRole: async () => null,
        resolveIdentity: async () => null,
        resolveRequestCompanyContext: async () => ({ activeCompanyId: 'nkp', invalidRequestedCompany: false }),
        readRawBody: async () => Buffer.from(mockReqBody),
        sendJson,
        getClientIp: () => '127.0.0.1',
        getBearerToken: () => 'setup_tok_1',
        hashToken: (t) => `h:${t}`,
        sessions,
        onlineUsers: new Map(),
        loginFails: new Map(),
        loginMaxFails: 5,
        loginLockMs: 60_000,
        maxLoginFailEntries: 50,
        accountsFile: path.join(ROOT_DIR, 'unused.json'),
        validRoles: ['dev', 'admin', 'user'],
        minPasswordLength: 8,
        dummyAccount: { salt: 's', hash: 'h' },
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async () => {},
        loadAccountsFile: async () => ({}),
        getAccount: async () => ({ username: 'worker1', role: 'user', namaLengkap: 'Worker Satu' }),
        listAccounts: async () => [],
        createAccount: async () => false,
        hashPassword: () => ({ salt: 's', hash: 'h' }),
        verifyPassword: () => false,
        normalizeUsername: (u) => String(u || '').toLowerCase(),
        createSession: async () => 'tok',
        upgradeSessionScopeToFull: async (tok) => {
          webUpgradedToken = tok
          return true
        },
        createFieldSession: async (username, _acc, opts) => {
          mintedField = { username, opts }
          return {
            token: 'sd_full_field_token',
            refreshToken: 'sdr_refresh_tok',
            accessExpiresAt: fieldAccessExp,
            refreshMaxAgeSec: 604800,
          }
        },
        setFieldRefreshCookie: (_req, res, rf, maxAge) => {
          setCookieArgs = { rf, maxAge }
          res.setHeader('Set-Cookie', `sidandi_field_rt=${rf}; HttpOnly; SameSite=Lax; Path=/api/v1/field/auth; Max-Age=${maxAge}`)
        },
        clearFieldRefreshCookie: () => {},
        destroySession: async () => {},
        getRoleAuthPolicy: async () => ({ totpPolicy: 'always', trustDays: 30 }),
        getUser2faRecord: async () => ({ username: 'worker1', totp_secret: 'JBSWY3DPEHPK3PXP', enabled: false }),
        generateTotpSecret: () => 'JBSWY3DPEHPK3PXP',
        buildOtpAuthUri: () => '',
        verifyTotpCode: () => false,
        verifyAndConsumeTotpCode: async () => true,
        isTrustedDeviceForUser: async () => false,
        parseDeviceLabel: () => 'Chrome',
        recordDataPlaneAudit: async () => {},
      })
    }

    const rField = makeMockRes()
    await makeAuthRouter('field').handle({ method: 'POST', headers: {} }, rField.res, '/api/profile/2fa/verify')
    assert.equal(rField.res.statusCode, 200)
    assert.equal(rField.res.body.scope, 'full')
    assert.equal(rField.res.body.token, 'sd_full_field_token')
    assert.equal(rField.res.body.accessExpiresAt, '2026-12-12T10:30:00.000Z')
    assert.deepEqual(mintedField, { username: 'worker1', opts: { deviceId: 'dev-field-99', scope: 'full' } })
    assert.deepEqual(setCookieArgs, { rf: 'sdr_refresh_tok', maxAge: 604800 })
    assert.match(String(rField.res.headers['set-cookie'] || ''), /sidandi_field_rt=sdr_refresh_tok/)

    const rWeb = makeMockRes()
    await makeAuthRouter('web').handle({ method: 'POST', headers: {} }, rWeb.res, '/api/profile/2fa/verify')
    assert.equal(rWeb.res.statusCode, 200)
    assert.equal(rWeb.res.body.scope, 'full')
    assert.equal(rWeb.res.body.token, undefined)
    assert.equal(webUpgradedToken, 'setup_tok_1')
  })

  it('[CRIT-02 & CRIT-03] Web Admin TwoFaSetupGate + same-origin Tesseract traineddata configuration are wired', () => {
    const parserSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/features/pegawai/pegawaiParsers.ts'), 'utf8')
    assert.match(parserSrc, /langPath:\s*`\$\{base\}tesseract\/lang`/)
    assert.doesNotMatch(parserSrc, /cdn\.jsdelivr\.net/i)

    const viteSrc = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.ts'), 'utf8')
    assert.match(viteSrc, /ind\.traineddata\.gz/)
    assert.match(viteSrc, /eng\.traineddata\.gz/)
    assert.match(viteSrc, /application\/octet-stream/)

    const srvSrc = fs.readFileSync(path.join(ROOT_DIR, 'preview-server.mjs'), 'utf8')
    assert.match(srvSrc, /'\.gz':\s*'application\/octet-stream'/)

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8')
    assert.match(appSrc, /isTwoFaSetupLocked/)
    assert.match(appSrc, /<TwoFaSetupGate/)
    assert.match(appSrc, /sidandi:2fa-setup-required/)

    const fetchSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/authFetch.ts'), 'utf8')
    assert.match(fetchSrc, /TWO_FA_SETUP_REQUIRED/)
    assert.match(fetchSrc, /sidandi:2fa-setup-required/)

    const gateSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/TwoFaSetupGate.tsx'), 'utf8')
    assert.match(gateSrc, /\/api\/profile\/2fa\/setup/)
    assert.match(gateSrc, /\/api\/profile\/2fa\/verify/)
  })
})
