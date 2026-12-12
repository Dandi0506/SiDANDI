// SiDANDI Main Security Hardening — Gate 4.1C Suite (H-04..H-07, H-10..H-16, MA-03b, MA-04b, MA-05)
// Runs 100% non-live (in-process unit/mock-TX + isolated file-mode HTTP processes, ZERO live PostgreSQL).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import {
  SESSION_REF_RE,
  ServiceUnavailableError,
  consumeTotpStep,
  getUserCompanyMemberships,
  isSecureRequest,
  matchTotpCodeStep,
  resolveFileModeMemberships,
  resolveIdentity,
  rotateFieldRefreshSession,
  sanitizeActivityLogPayload,
  shouldFailBootWithoutEncryptionKey,
} from '../preview-server.mjs'
import { createSecurityCenterModule } from '../server/dev/securityCenter.mjs'
import { createEmployeesRoutes } from '../server/routes/employees.mjs'
import { createProjectsRoutes } from '../server/routes/projects.mjs'
import { createArchiveRoutes } from '../server/routes/archive.mjs'
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
import { createAiRoutes } from '../server/routes/ai.mjs'
import { createAuthRoutes } from '../server/routes/auth.mjs'
import { createDevToolsModule } from '../server/dev/devTools.mjs'
import { createFieldAttendanceRoutes } from '../server/routes/fieldAttendance.mjs'

const COMPANIES = [
  { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
  { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
]

function makeMockRes() {
  const res = { statusCode: 200, headers: {}, body: null }
  return {
    res,
    sendJson(_res, status, payload) {
      res.statusCode = status
      res.body = payload
    },
  }
}

describe('Gate 4.1C — Unit & Mock-Route Runtime Hardening Guards', () => {
  it('H-04: resolveFileModeMemberships fails closed without fixture or outside verified development', () => {
    const fixture = JSON.stringify({ admin_1: { nkp: 'admin' }, '*': { phl: 'user' } })

    // Missing fixture in verified dev -> []
    assert.deepEqual(
      resolveFileModeMemberships('admin_1', 'admin', { NODE_ENV: 'development', SIDANDI_ENV: 'development' }, COMPANIES),
      []
    )

    // Non-verified envs MUST ignore fixture (E4, E8, E2, E3, E9)
    for (const env of [
      { NODE_ENV: 'production', SIDANDI_ENV: 'production', SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
      { NODE_ENV: 'production', SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
      { SIDANDI_ENV: 'development', SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
      { NODE_ENV: 'production', SIDANDI_ENV: 'development', SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
      { SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
    ]) {
      assert.deepEqual(resolveFileModeMemberships('admin_1', 'dev', env, COMPANIES), [])
    }

    // Only E1 (both === 'development') + explicit valid JSON fixture grants configured memberships
    const ok = resolveFileModeMemberships(
      'admin_1',
      'admin',
      { NODE_ENV: 'development', SIDANDI_ENV: 'development', SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: fixture },
      COMPANIES
    )
    assert.equal(ok.length, 1)
    assert.equal(ok[0].companyId, 'nkp')
    assert.equal(ok[0].effectiveRole, 'admin')
  })

  it('H-06: getUserCompanyMemberships throws 503 ServiceUnavailableError on DB outage instead of swallowing error', async () => {
    const failingPool = {
      async query(sql) {
        if (String(sql).toLowerCase().includes('from account_companies')) {
          throw new Error('ECONNREFUSED simulated')
        }
        return { rows: [] }
      },
    }
    await assert.rejects(
      () => getUserCompanyMemberships('admin_nkp', 'admin', { db: failingPool }),
      (err) => err instanceof ServiceUnavailableError && err.statusCode === 503 && err.code === 'SERVICE_UNAVAILABLE'
    )
  })

  it('H-10: rotateFieldRefreshSession executes inside serializable TX (FOR UPDATE OF s) so parallel replay yields single winner', async () => {
    const tokenHash1 = crypto.createHash('sha256').update('sd_access_1').digest('hex')
    const refreshToken1 = 'sdr_initial_token_1'
    const refreshHash1 = crypto.createHash('sha256').update(refreshToken1).digest('hex')

    const dbSessions = new Map([
      [
        tokenHash1,
        {
          token_hash: tokenHash1,
          username: 'field_user',
          role: 'user',
          client_type: 'field',
          device_id: 'dev-android-1',
          refresh_hash: refreshHash1,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          nama_lengkap: 'Petugas Lapangan',
        },
      ],
    ])

    let txLock = Promise.resolve()
    const sqlHistory = []
    const txPool = {
      async connect() {
        let releaseLock = null
        let snapshot = null
        return {
          async query(sql, params = []) {
            const norm = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
            sqlHistory.push(norm)
            if (norm === 'begin') {
              const prev = txLock
              let nextResolve
              txLock = new Promise((r) => {
                nextResolve = r
              })
              await prev
              releaseLock = nextResolve
              snapshot = new Map(dbSessions)
              return { rows: [], rowCount: 0 }
            }
            if (norm === 'commit') {
              snapshot = null
              releaseLock?.()
              releaseLock = null
              return { rows: [], rowCount: 0 }
            }
            if (norm === 'rollback') {
              if (snapshot) {
                dbSessions.clear()
                for (const [k, v] of snapshot.entries()) dbSessions.set(k, v)
              }
              snapshot = null
              releaseLock?.()
              releaseLock = null
              return { rows: [], rowCount: 0 }
            }
            if (norm.includes('for update of s')) {
              const hit = [...dbSessions.values()].find((r) => r.refresh_hash === params[0] && r.client_type === 'field')
              return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 }
            }
            if (norm.startsWith('delete from sessions where token_hash')) {
              const existed = dbSessions.delete(params[0])
              return { rows: [], rowCount: existed ? 1 : 0 }
            }
            if (norm.startsWith('delete from sessions where lower(username)')) {
              let cnt = 0
              for (const [k, v] of dbSessions.entries()) {
                if (v.username.toLowerCase() === String(params[0]).toLowerCase() && v.client_type === params[1]) {
                  dbSessions.delete(k)
                  cnt++
                }
              }
              return { rows: [], rowCount: cnt }
            }
            if (norm.startsWith('insert into sessions')) {
              dbSessions.set(params[0], {
                token_hash: params[0],
                username: params[1],
                role: params[2],
                client_type: params[3],
                device_id: params[4],
                refresh_hash: params[5],
                expires_at: params[6],
                nama_lengkap: 'Petugas Lapangan',
              })
              return { rows: [], rowCount: 1 }
            }
            return { rows: [], rowCount: 0 }
          },
          release() {
            releaseLock?.()
            releaseLock = null
          },
        }
      },
    }

    const memSessions = new Map([[tokenHash1, { username: 'field_user', clientType: 'field', refreshHash: refreshHash1 }]])
    const getAccountFn = async () => ({ role: 'user', namaLengkap: 'Petugas Lapangan' })

    const [r1, r2] = await Promise.all([
      rotateFieldRefreshSession(refreshToken1, 'dev-android-1', { db: txPool, sessions: memSessions, getAccountFn }),
      rotateFieldRefreshSession(refreshToken1, 'dev-android-1', { db: txPool, sessions: memSessions, getAccountFn }),
    ])

    const winners = [r1, r2].filter(Boolean)
    assert.equal(winners.length, 1, 'Exactly one parallel refresh attempt may succeed')
    assert.ok(sqlHistory.some((s) => s.includes('for update of s')))
    assert.equal(dbSessions.has(tokenHash1), false)
    assert.equal(dbSessions.size, 1)
  })

  it('H-11: employees.mjs blocks KSO self-approval & removes dev bypass; projects.mjs removes dev bypass', async () => {
    const loans = new Map([
      [
        'LOAN-1',
        {
          id: 'LOAN-1',
          employee_id: 10,
          owner_company_id: 'nkp',
          borrower_company_id: 'phl',
          requested_by: 'admin_nkp',
          status: 'pending',
        },
      ],
    ])
    const mockDb = {
      async query(sql, params = []) {
        const s = String(sql).toLowerCase()
        if (s.includes('from employee_loans where id')) return { rows: loans.has(params[0]) ? [loans.get(params[0])] : [] }
        if (s.includes('from employees where id')) return { rows: [{ id: 10, home_company_id: 'phl' }] }
        if (s.includes('from projects where id')) return { rows: [{ id: 20, company_id: 'phl' }] }
        return { rows: [] }
      },
    }

    const { res: resLoan, sendJson: sendLoan } = makeMockRes()
    const empRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from(JSON.stringify({ action: 'approve' })),
      sendJson: sendLoan,
    })
    await empRoutes.handle({ method: 'PATCH' }, resLoan, '/api/employees/loans/LOAN-1', new URL('http://localhost/'))
    assert.equal(resLoan.statusCode, 403)

    // Global 'dev' whose effectiveRole in NKP is 'user' MUST NOT bypass employee/project mutation guard
    const { res: resEmpDev, sendJson: sendEmpDev } = makeMockRes()
    const empDevRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'dev', role: 'dev' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', effectiveRole: 'user' }],
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson: sendEmpDev,
    })
    await empDevRoutes.handle({ method: 'PUT' }, resEmpDev, '/api/employees/10', new URL('http://localhost/'))
    assert.equal(resEmpDev.statusCode, 403)

    const { res: resProjDev, sendJson: sendProjDev } = makeMockRes()
    const projDevRoutes = createProjectsRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'dev', role: 'dev' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson: sendProjDev,
    })
    await projDevRoutes.handle({ method: 'PUT' }, resProjDev, '/api/projects/20', new URL('http://localhost/'))
    assert.equal(resProjDev.statusCode, 403)
  })

  it('H-12: SESSION_REF_RE & securityCenter.revokeSession reject short/wildcard refs and accept 12..64 hex', async () => {
    for (const bad of ['', 'abcd1234', 'abcd1234567', '%', 'abc_12345678', 'abcdef123456%']) {
      assert.equal(SESSION_REF_RE.test(bad), false, `Expected reject for ${bad}`)
    }
    assert.equal(SESSION_REF_RE.test('abcdef123456'), true)
    assert.equal(SESSION_REF_RE.test('a'.repeat(64)), true)

    let revokeCalled = false
    const secCenter = createSecurityCenterModule(
      {
        getDbPool: () => null,
        getClientIp: () => '127.0.0.1',
        revokeSessionByPrefix: async () => {
          revokeCalled = true
          return { revokedCount: 1, targetUsername: 'u' }
        },
      },
      { record: async () => {}, list: async () => [] },
      { recordSecurityEvent: () => {}, getSecurityEvents: () => [] }
    )

    const badShort = await secCenter.revokeSession({}, { username: 'dev', role: 'dev' }, {
      sessionRef: 'abcd1234',
      confirmPhrase: 'REVOKE_SESSION',
      reason: 'Alasan sah minimal 5 char',
    })
    assert.equal(badShort.status, 400)
    assert.equal(revokeCalled, false)

    const ok12 = await secCenter.revokeSession({}, { username: 'dev', role: 'dev' }, {
      sessionRef: 'abcdef123456',
      confirmPhrase: 'REVOKE_SESSION',
      reason: 'Alasan sah minimal 5 char',
    })
    assert.equal(ok12.status, 200)
    assert.equal(revokeCalled, true)
  })

  it('H-13 & H-14 & MA-04b: activity payload whitelist, TRUST_PROXY gate, and non-dev DB encryption requirement', () => {
    const clean = sanitizeActivityLogPayload({
      id: 'L1',
      actor: 'spoofed_admin',
      role: 'dev',
      companyId: 'phl',
      isAdmin: true,
      category: 'sistem',
      action: 'Test',
      detail: 'D',
    })
    assert.deepEqual(clean, { id: 'L1', category: 'sistem', action: 'Test', detail: 'D' })
    assert.equal('actor' in clean, false)
    assert.equal('companyId' in clean, false)

    // H-14: x-forwarded-proto alone without TRUST_PROXY='1' is NOT secure
    assert.equal(isSecureRequest({ headers: { 'x-forwarded-proto': 'https' } }, {}), false)
    assert.equal(isSecureRequest({ headers: { 'x-forwarded-proto': 'https' } }, { TRUST_PROXY: '0' }), false)
    assert.equal(isSecureRequest({ headers: { 'x-forwarded-proto': 'https' } }, { TRUST_PROXY: '1' }), true)
    assert.equal(isSecureRequest({ socket: { encrypted: true }, headers: {} }, {}), true)

    // MA-04b: Boot fail-closed when DB active & no encryption key outside verified development
    assert.equal(shouldFailBootWithoutEncryptionKey(true, { NODE_ENV: 'development', SIDANDI_ENV: 'development' }), false)
    assert.equal(shouldFailBootWithoutEncryptionKey(true, { NODE_ENV: 'production' }), true)
    assert.equal(shouldFailBootWithoutEncryptionKey(true, { SIDANDI_ENV: 'development' }), true)
    assert.equal(
      shouldFailBootWithoutEncryptionKey(true, { NODE_ENV: 'production', SIDANDI_ENCRYPTION_KEY: 'key123' }),
      false
    )
  })

  it('MA-03b: archive.mjs rejects document author when doc.r2_key belongs to foreign tenant prefix', async () => {
    const mockDb = {
      async query(sql) {
        if (String(sql).toLowerCase().includes('from archive_documents where id')) {
          return {
            rows: [
              {
                id: 'DOC-FOREIGN-KEY',
                author_username: 'author_nkp',
                company_id: 'nkp',
                r2_key: 'Archive/acme/secret.pdf',
              },
            ],
          }
        }
        return { rows: [] }
      },
    }
    const { res, sendJson } = makeMockRes()
    const routes = createArchiveRoutes({
      getDbPool: () => mockDb,
      getR2Client: () => null,
      getS3: () => ({}),
      getR2ObjectBuffer: async () => null,
      getPdfEngine: () => null,
      convertDocxBufferToPdfBuffer: async () => Buffer.alloc(0),
      r2BucketName: '',
      archivePrefix: 'Archive/',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'author_nkp', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['nkp'],
        memberships: [{ companyId: 'nkp', effectiveRole: 'user' }],
      }),
      readRawBody: async () => Buffer.alloc(0),
      sendJson,
    })

    await routes.handle({ method: 'GET' }, res, '/api/archive/DOC-FOREIGN-KEY/download', new URL('http://localhost/'))
    assert.equal(res.statusCode, 403)
  })

  it('MA-05: TOTP anti-replay rejects reusing same 30s step & resolveIdentity fails closed (503) after stale grace', async () => {
    // 1) TOTP step consumption atomic mock DB + memory
    let storedStep = null
    const totpDb = {
      async query(_sql, params) {
        const step = params[1]
        if (storedStep === null || storedStep < step) {
          storedStep = step
          return { rowCount: 1, rows: [{ username: params[0] }] }
        }
        return { rowCount: 0, rows: [] }
      },
    }
    assert.equal(await consumeTotpStep('alice', 59123456, { db: totpDb }), true)
    assert.equal(await consumeTotpStep('alice', 59123456, { db: totpDb }), false)
    assert.equal(await consumeTotpStep('alice', 59123455, { db: totpDb }), false)
    assert.equal(await consumeTotpStep('alice', 59123457, { db: totpDb }), true)

    // Sanity check matchTotpCodeStep determinism
    assert.equal(matchTotpCodeStep('', '123456'), null)

    // 2) resolveIdentity bounded stale revalidation
    const token = 'sd_stale_check_token_1'
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    const now = Date.now()
    const failingDb = {
      async query() {
        throw new Error('DB connection lost')
      },
    }
    const sessionsWithinGrace = new Map([
      [
        tokenHash,
        {
          username: 'alice',
          role: 'user',
          clientType: 'web',
          expiresAt: now + 3_600_000,
          persistedAt: now,
          verifiedAt: now - 30_000, // stale vs 15s/60s? wait -> let's explicitly make > SESSION_REVALIDATE_MS (60s): use custom nowMs!
        },
      ],
    ])
    // Set verifiedAt 70s ago, test with SESSION_MAX_STALE_GRACE_MS (60s) vs within grace -> needsDbCheck requires > SESSION_REVALIDATE_MS (60s)
    // With verifiedAt = now - 65_000, DB fails, now - verifiedAt = 65_000 > 60_000 grace -> throws 503 ServiceUnavailableError!
    sessionsWithinGrace.get(tokenHash).verifiedAt = now - 65_000
    await assert.rejects(
      () =>
        resolveIdentity(
          { headers: { authorization: `Bearer ${token}` } },
          { db: failingDb, sessions: sessionsWithinGrace, nowMs: now }
        ),
      (err) => err instanceof ServiceUnavailableError && err.statusCode === 503
    )
  })
})

async function waitForServer(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`)
      if (r.ok) return
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Server ${baseUrl} did not become ready in time`)
}

async function login(baseUrl, username, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

describe('Gate 4.1C HTTP Integration — Fail-Closed File Mode (No Fixture / OOD-4.1-5) & Activity Logs (H-13)', () => {
  const PORT = 4891
  const BASE_URL = `http://127.0.0.1:${PORT}`
  const DEV_PASS = 'HardeningDev#41C'
  const ADMIN_PASS = 'HardeningAdmin#41C'
  const USER_PASS = 'HardeningUser#41C'
  let tempRoot = ''
  let dataDir = ''
  let serverProc = null
  let devToken = ''
  let adminToken = ''
  let userToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-41c-nofix-'))
    dataDir = path.join(tempRoot, 'data')
    const templatesDir = path.join(tempRoot, 'templates')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(templatesDir, { recursive: true })

    serverProc = spawn(process.execPath, ['preview-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        DATABASE_URL: '',
        NODE_ENV: 'production',
        SIDANDI_ENV: '',
        SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: '',
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_DEV_PASSWORD: DEV_PASS,
      },
      stdio: 'ignore',
    })
    await waitForServer(BASE_URL)
    devToken = (await login(BASE_URL, 'dev', DEV_PASS)).data.token
    assert.ok(devToken)

    for (const [username, password, role] of [
      ['admin', ADMIN_PASS, 'admin'],
      ['user', USER_PASS, 'user'],
    ]) {
      const r = await fetch(`${BASE_URL}/api/accounts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, role }),
      })
      assert.equal(r.status, 200)
    }
    adminToken = (await login(BASE_URL, 'admin', ADMIN_PASS)).data.token
    userToken = (await login(BASE_URL, 'user', USER_PASS)).data.token
  })

  after(async () => {
    if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM')
    if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  it('H-04 / H-15 / H-16: !dbPool without fixture denies tenant endpoints (403) while DEV keeps /api/accounts & /api/diag (Admin 403)', async () => {
    const devDash = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(devDash.status, 403)
    assert.equal((await devDash.json()).code, 'TENANT_ACCESS_DENIED')

    const devOnline = await fetch(`${BASE_URL}/api/users/online`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(devOnline.status, 403)
    assert.equal((await devOnline.json()).code, 'TENANT_ACCESS_DENIED')

    const devActLogs = await fetch(`${BASE_URL}/api/activity-logs`, {
      headers: { Authorization: `Bearer ${devToken}`, 'X-Company-Id': 'nkp' },
    })
    assert.equal(devActLogs.status, 403)
    assert.equal((await devActLogs.json()).code, 'TENANT_ACCESS_DENIED')

    const devDiag = await fetch(`${BASE_URL}/api/diag`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(devDiag.status, 200)

    const adminDiag = await fetch(`${BASE_URL}/api/diag`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(adminDiag.status, 403)
  })

  it('H-13 / SEC-M3: POST & GET /api/activity-logs without activeCompanyId fail closed (403 TENANT_ACCESS_DENIED, no system fallback)', async () => {
    const resPost = await fetch(`${BASE_URL}/api/activity-logs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'LOG-SPOOF-41C',
        actor: 'admin',
        role: 'dev',
        companyId: 'phl',
        isAdmin: true,
        category: 'sistem',
        action: 'Test Spoof',
        detail: 'Detail',
      }),
    })
    assert.equal(resPost.status, 403)
    assert.equal((await resPost.json()).code, 'TENANT_ACCESS_DENIED')

    const resGet = await fetch(`${BASE_URL}/api/activity-logs`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(resGet.status, 403)
    assert.equal((await resGet.json()).code, 'TENANT_ACCESS_DENIED')
  })
})

describe('Gate 4.1C HTTP Integration — Tenant Isolation, X-Company-Id 403 & Users Online (H-05, H-07, H-16)', () => {
  const PORT = 4892
  const BASE_URL = `http://127.0.0.1:${PORT}`
  const DEV_PASS = 'HardeningDev#41C2'
  const EMP_PASS = 'HardeningEmp#41C2'
  let tempRoot = ''
  let serverProc = null
  let devToken = ''
  let nkpAdminToken = ''
  let phlUserToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-41c-tenant-'))
    const dataDir = path.join(tempRoot, 'data')
    const templatesDir = path.join(tempRoot, 'templates')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(templatesDir, { recursive: true })

    serverProc = spawn(process.execPath, ['preview-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        DATABASE_URL: '',
        NODE_ENV: 'development',
        SIDANDI_ENV: 'development',
        SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: JSON.stringify({
          admin_nkp: { nkp: 'admin' },
          user_phl: { phl: 'user' },
          dev: {},
        }),
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_DEV_PASSWORD: DEV_PASS,
      },
      stdio: 'ignore',
    })
    await waitForServer(BASE_URL)
    devToken = (await login(BASE_URL, 'dev', DEV_PASS)).data.token

    for (const [username, role] of [
      ['admin_nkp', 'admin'],
      ['user_phl', 'user'],
    ]) {
      const r = await fetch(`${BASE_URL}/api/accounts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: EMP_PASS, role }),
      })
      assert.equal(r.status, 200)
    }

    nkpAdminToken = (await login(BASE_URL, 'admin_nkp', EMP_PASS)).data.token
    phlUserToken = (await login(BASE_URL, 'user_phl', EMP_PASS)).data.token
  })

  after(async () => {
    if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM')
    if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  it('H-05: mismatched or traversal X-Company-Id returns 403 TENANT_ACCESS_DENIED across tenant endpoints', async () => {
    for (const badCo of ['phl', '../phl', 'unknown_tenant']) {
      for (const ep of ['/api/companies/context', '/api/dashboard/summary', '/api/users/online', '/api/activity-logs']) {
        const res = await fetch(`${BASE_URL}${ep}`, {
          headers: { Authorization: `Bearer ${nkpAdminToken}`, 'X-Company-Id': badCo },
        })
        assert.equal(res.status, 403, `Expected 403 for ${ep} with X-Company-Id=${badCo}, got ${res.status}`)
        assert.equal((await res.json()).code, 'TENANT_ACCESS_DENIED')
      }
      const logRes = await fetch(`${BASE_URL}/api/activity-logs`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nkpAdminToken}`,
          'Content-Type': 'application/json',
          'X-Company-Id': badCo,
        },
        body: JSON.stringify({ action: 'Forbidden tenant log' }),
      })
      assert.equal(logRes.status, 403)
      assert.equal((await logRes.json()).code, 'TENANT_ACCESS_DENIED')
    }
  })

  it('H-07: GET /api/users/online isolates presence & account directory strictly to active companyId', async () => {
    const hb = await fetch(`${BASE_URL}/api/users/heartbeat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${phlUserToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 'dokumen' }),
    })
    assert.equal(hb.status, 200)

    const res = await fetch(`${BASE_URL}/api/users/online`, {
      headers: { Authorization: `Bearer ${nkpAdminToken}`, 'X-Company-Id': 'nkp' },
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.companyId, 'nkp')
    const names = body.users.map((u) => u.username)
    assert.deepEqual(names, ['admin_nkp'])
    assert.equal(names.includes('user_phl'), false)
    assert.equal(names.includes('dev'), false)
  })

  it('GET /api/activity-logs isolates returned logs strictly to requester activeCompanyId', async () => {
    const postNkp = await fetch(`${BASE_URL}/api/activity-logs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${nkpAdminToken}`,
        'Content-Type': 'application/json',
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        id: 'LOG-SPOOF-NKP',
        actor: 'dev_spoof',
        role: 'dev',
        companyId: 'phl',
        isAdmin: true,
        category: 'proyek',
        action: 'NKP Only Log',
        detail: 'Secret NKP',
      }),
    })
    assert.equal(postNkp.status, 200)

    const postPhl = await fetch(`${BASE_URL}/api/activity-logs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${phlUserToken}`,
        'Content-Type': 'application/json',
        'X-Company-Id': 'phl',
      },
      body: JSON.stringify({ category: 'dokumen', action: 'PHL Only Log', detail: 'Secret PHL' }),
    })
    assert.equal(postPhl.status, 200)

    const getNkp = await fetch(`${BASE_URL}/api/activity-logs?limit=50`, {
      headers: { Authorization: `Bearer ${nkpAdminToken}`, 'X-Company-Id': 'nkp' },
    })
    assert.equal(getNkp.status, 200)
    const nkpBody = await getNkp.json()
    assert.equal(nkpBody.activeCompanyId, 'nkp')
    assert.ok(nkpBody.items.some((l) => l.action === 'NKP Only Log'))
    const nkpSpoof = nkpBody.items.find((l) => l.id === 'LOG-SPOOF-NKP')
    assert.ok(nkpSpoof)
    assert.equal(nkpSpoof.actor, 'admin_nkp')
    assert.equal(nkpSpoof.role, 'admin')
    assert.equal(nkpSpoof.companyId, 'nkp')
    assert.equal('isAdmin' in nkpSpoof, false)
    assert.equal(nkpBody.items.some((l) => l.action === 'PHL Only Log' || l.companyId === 'phl'), false)

    const getPhl = await fetch(`${BASE_URL}/api/activity-logs?limit=50`, {
      headers: { Authorization: `Bearer ${phlUserToken}`, 'X-Company-Id': 'phl' },
    })
    assert.equal(getPhl.status, 200)
    const phlBody = await getPhl.json()
    assert.equal(phlBody.activeCompanyId, 'phl')
    assert.ok(phlBody.items.some((l) => l.action === 'PHL Only Log'))
    assert.equal(phlBody.items.some((l) => l.action === 'NKP Only Log' || l.companyId === 'nkp'), false)
  })
})

describe('SiDANDI Main P1 & P2 Hardening Regressions', () => {
  const VALID_PNG_BUF = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

  it('P1-1 & P1-3: KSO direct loans require owner admin & pool_scope=shared, and GET filters borrowable employees', async () => {
    const queries = []
    const mockDb = {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        queries.push({ sql: s, params })
        if (s.includes('from employee_loans l')) return { rows: [] }
        if (s.includes('from employees e')) return { rows: [] }
        if (s.includes('from employees where id')) {
          if (params[0] === 11) {
            return { rows: [{ id: 11, nama: 'Privat NKP', home_company_id: 'nkp', pool_scope: 'private' }] }
          }
          return { rows: [{ id: 10, nama: 'Ahli NKP', home_company_id: 'nkp', pool_scope: 'shared' }] }
        }
        if (s.includes('from employee_loans')) return { rows: [] }
        if (s.startsWith('insert into employee_loans')) {
          return { rows: [{ id: params[0], status: params[9], approval_mode: params[7] }] }
        }
        return { rows: [] }
      },
    }

    // P1-3: non-admin user gets borrowableEmployees: [] and does NOT execute borrowable SQL query
    const { res: resUserGet, sendJson: sendUserGet } = makeMockRes()
    const userRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'user_phl', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'phl',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl'],
        memberships: [{ companyId: 'phl', effectiveRole: 'user' }],
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson: sendUserGet,
    })
    await userRoutes.handle({ method: 'GET' }, resUserGet, '/api/employees/loans', new URL('http://localhost/'))
    assert.equal(resUserGet.statusCode, 200)
    assert.deepEqual(resUserGet.body.borrowableEmployees, [])
    assert.equal(queries.some((q) => q.sql.includes('from employees e')), false)

    // P1-3: admin GET runs pool_scope = 'shared' filtered query
    queries.length = 0
    const resAdminGet = { statusCode: 200, headers: {}, body: null }
    const borrowerOnlyAdminRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'admin_phl', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'phl',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl'],
        memberships: [{ companyId: 'phl', effectiveRole: 'admin' }],
      }),
      readRawBody: async () =>
        Buffer.from(
          JSON.stringify({
            employeeId: 10,
            projectName: 'Proyek PHL',
            approvalMode: 'direct',
            directNote: 'Klaim langsung tanpa izin owner',
          })
        ),
      sendJson: (targetRes, status, payload) => {
        targetRes.statusCode = status
        targetRes.body = payload
      },
    })
    await borrowerOnlyAdminRoutes.handle({ method: 'GET' }, resAdminGet, '/api/employees/loans', new URL('http://localhost/'))
    assert.equal(resAdminGet.statusCode, 200)
    const borrowSql = queries.find((q) => q.sql.includes('from employees e'))?.sql || ''
    assert.match(borrowSql, /lower\(e\.pool_scope\)\s*=\s*'shared'/)

    // P1-1: borrower admin WITHOUT admin membership on owner company ('nkp') MUST get 403 for direct loan
    const resDirectBypass = { statusCode: 200, headers: {}, body: null }
    await borrowerOnlyAdminRoutes.handle(
      { method: 'POST' },
      resDirectBypass,
      '/api/employees/loans',
      new URL('http://localhost/')
    )
    assert.equal(resDirectBypass.statusCode, 403)
    assert.equal(resDirectBypass.body.code, 'FORBIDDEN')

    // P1-1: pool_scope = 'private' employee cannot be borrowed -> 403
    const { res: resPrivate, sendJson: sendPrivate } = makeMockRes()
    const dualAdminPrivateRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'admin_dual', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'phl',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl', 'nkp'],
        memberships: [
          { companyId: 'phl', effectiveRole: 'admin' },
          { companyId: 'nkp', effectiveRole: 'admin' },
        ],
      }),
      readRawBody: async () =>
        Buffer.from(
          JSON.stringify({
            employeeId: 11,
            projectName: 'Proyek PHL',
            approvalMode: 'request',
          })
        ),
      sendJson: sendPrivate,
    })
    await dualAdminPrivateRoutes.handle({ method: 'POST' }, resPrivate, '/api/employees/loans', new URL('http://localhost/'))
    assert.equal(resPrivate.statusCode, 403)
    assert.equal(resPrivate.body.code, 'FORBIDDEN')

    // P1-1: admin on BOTH borrower ('phl') and owner ('nkp') succeeds with direct mode -> 201 approved
    const { res: resDirectOk, sendJson: sendDirectOk } = makeMockRes()
    const dualAdminOkRoutes = createEmployeesRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'admin_dual', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'phl',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl', 'nkp'],
        memberships: [
          { companyId: 'phl', effectiveRole: 'admin' },
          { companyId: 'nkp', effectiveRole: 'admin' },
        ],
      }),
      readRawBody: async () =>
        Buffer.from(
          JSON.stringify({
            employeeId: 10,
            projectName: 'Proyek PHL',
            approvalMode: 'direct',
            directNote: 'Disetujui admin pemilik NKP',
          })
        ),
      sendJson: sendDirectOk,
    })
    await dualAdminOkRoutes.handle({ method: 'POST' }, resDirectOk, '/api/employees/loans', new URL('http://localhost/'))
    assert.equal(resDirectOk.statusCode, 201)
    assert.equal(resDirectOk.body.loan.status, 'approved')
  })

  it('P1-2: templates/ttd reject invalid upload keys, enforce tenant gate on reads, and sanitize preview-pdf errors', async () => {
    let ctxState = {
      activeCompanyId: 'nkp',
      effectiveRole: 'admin',
      accessibleCompanyIds: ['nkp'],
      memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      invalidRequestedCompany: false,
    }
    let saveCalled = false
    let currentBody = VALID_PNG_BUF
    const mockSendJson = (res, status, payload) => {
      res.statusCode = status
      res.body = payload
    }
    const tplRoutes = createTemplatesRoutes({
      getR2Client: () => null,
      getS3: () => ({}),
      r2BucketName: '',
      r2Prefix: 'templates/',
      ttdPrefix: 'TTD/',
      templatesDir: os.tmpdir(),
      distDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'tester', role: 'admin' }),
      requireRole: async () => ({ username: 'tester', role: 'admin' }),
      resolveRequestCompanyContext: async () => ctxState,
      readRawBody: async () => currentBody,
      sendJson: mockSendJson,
      sanitizeTtdNameServer: (s) => String(s || '').trim(),
      buildTtdKey: (n, cid = '') => (cid ? `TTD/${cid}/${n}/${n}.png` : `TTD/${n}/${n}.png`),
      listTtdItems: async () => [],
      saveTtdBuffer: async () => {
        saveCalled = true
      },
      getTtdBufferByKey: async () => VALID_PNG_BUF,
      sanitizeSegment: (s) => s,
      resolveInsideDir: () => null,
      encodeBase64Url: (s) => Buffer.from(s).toString('base64url'),
      decodeBase64Url: (s) => Buffer.from(s, 'base64url').toString('utf8'),
      buildR2Key: (a, b, c, cid = '') => (cid ? `templates/${cid}/${a}/${b}/${c}` : `templates/${a}/${b}/${c}`),
      r2KeyExists: async () => false,
      getR2ObjectBuffer: async () => null,
      scanTemplateTree: async () => ({}),
      scanTemplateTreeFromR2: async () => ({}),
      getCurrentTemplateTree: async () => ({ CV: {} }),
      getTemplateFileCached: async () => null,
      streamFileToResponse: () => {},
      pdfService: {
        getEngine: () => 'libreoffice',
        convertDocxBufferToPdfBuffer: async () => {
          const err = new Error('SECRET_INTERNAL_PATH /srv/private/soffice')
          err.statusCode = 400
          throw err
        },
      },
    })

    // Invalid TTD upload keys must be rejected with 400 Key TTD tidak valid (even with valid PNG body)
    currentBody = VALID_PNG_BUF
    for (const badKey of ['TTD/../secret.png', 'TTD\\evil.png', 'Archive/phl/x.png', 'TTD/shell.exe']) {
      const { res } = makeMockRes()
      await tplRoutes.handle(
        { method: 'PUT' },
        res,
        '/api/ttd/upload',
        new URL(`http://localhost/api/ttd/upload?name=Direktur&key=${encodeURIComponent(badKey)}`)
      )
      assert.equal(res.statusCode, 400, `Expected 400 for key=${badKey}`)
      assert.equal(res.body.error, 'Key TTD tidak valid.', `Expected key validation error for key=${badKey}`)
    }
    assert.equal(saveCalled, false)

    // Valid scoped PNG key succeeds with 200
    const { res: resValidTtd } = makeMockRes()
    await tplRoutes.handle(
      { method: 'PUT' },
      resValidTtd,
      '/api/ttd/upload',
      new URL(`http://localhost/api/ttd/upload?name=Direktur&key=${encodeURIComponent('TTD/nkp/Direktur/Direktur.png')}`)
    )
    assert.equal(resValidTtd.statusCode, 200)
    assert.equal(saveCalled, true)

    // Tenant gate blocks unverified/invalid company context across all template/TTD/preview-pdf read & upload endpoints
    ctxState = { activeCompanyId: null, invalidRequestedCompany: true }
    currentBody = Buffer.from([0x50, 0x4b, 0x03, 0x04])
    for (const [method, p] of [
      ['GET', '/api/ttd/list'],
      ['GET', '/api/ttd/file'],
      ['GET', '/api/templates'],
      ['GET', '/api/templates/file'],
      ['POST', '/api/preview-pdf'],
      ['GET', '/templates/CV/Folder/sample.docx'],
      ['GET', '/assets/sample.docx'],
    ]) {
      const { res } = makeMockRes()
      await tplRoutes.handle({ method }, res, p, new URL(`http://localhost${p}?key=TTD/a.png`))
      assert.equal(res.statusCode, 403, `Expected 403 TENANT_ACCESS_DENIED for ${method} ${p}`)
      assert.equal(res.body.code, 'TENANT_ACCESS_DENIED')
    }

    // Valid tenant context: preview-pdf must not leak raw internal error message
    ctxState = { activeCompanyId: 'nkp', invalidRequestedCompany: false }
    const { res: resPdfErr } = makeMockRes()
    await tplRoutes.handle({ method: 'POST' }, resPdfErr, '/api/preview-pdf', new URL('http://localhost/api/preview-pdf'))
    assert.equal(resPdfErr.statusCode, 400)
    assert.equal(String(resPdfErr.body.error).includes('SECRET_INTERNAL_PATH'), false)
  })

  it('P2-1: GET /api/ai/usage enforces tenant effectiveRole over stale global admin role', async () => {
    const { res, sendJson } = makeMockRes()
    const aiRoutes = createAiRoutes({
      aiUsageFile: path.join(os.tmpdir(), `sidandi-nonexistent-usage-${Date.now()}.json`),
      ensureDataDir: async () => {},
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      normalizeRole: (r) => (['dev', 'admin', 'user'].includes(String(r || '').toLowerCase()) ? String(r).toLowerCase() : 'user'),
      normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
      getAllowedPagesForRole: () => ['dokumen'],
      getCurrentTemplateTree: async () => ({}),
      requireIdentity: async () => ({ username: 'global_admin_tenant_user', role: 'admin', isSystemDev: false }),
      hasSystemDevAccess: (id) => Boolean(id?.isSystemDev),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson,
      getDevConsole: () => null,
    })

    await aiRoutes.handle(
      { method: 'GET' },
      res,
      '/api/ai/usage',
      new URL('http://localhost/api/ai/usage?role=dev')
    )
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.role, 'user')
  })

  it('FE-BE Alignment: provenance verified_explicit, global mapping employees, and AI chat tenant effectiveRole', async () => {
    const sqlCalls = []
    const mockDb = {
      async query(sql, params = []) {
        const norm = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        sqlCalls.push({ sql: norm, params })
        if (norm.includes('from accounts a')) {
          return {
            rows: [
              {
                username: 'staff_phl',
                role: 'user',
                nama_lengkap: 'Staff PHL',
                employee_id: 5,
                employee_name: 'Siti',
                employee_jabatan: 'Engineer',
                employee_home_company_id: 'phl',
                employee_pool_scope: 'private',
              },
            ],
          }
        }
        if (norm.includes('from employees')) {
          return {
            rows: [
              { id: 5, nama: 'Siti', jabatan: 'Engineer', home_company_id: 'phl', pool_scope: 'private' },
              { id: 6, nama: 'Budi', jabatan: 'PM', home_company_id: 'nkp', pool_scope: 'shared' },
            ],
          }
        }
        return { rows: [] }
      },
    }

    let rawBodyPayload = JSON.stringify({ username: 'staff_phl', companyRoles: { phl: 'admin' } })
    const authRoutes = createAuthRoutes({
      getDbPool: () => mockDb,
      requireIdentity: async () => ({ username: 'dev', role: 'dev', isSystemDev: true }),
      requireRole: async () => ({ username: 'dev', role: 'dev', isSystemDev: true }),
      requireSystemDevRole: async () => ({ username: 'dev', role: 'dev', isSystemDev: true }),
      resolveIdentity: async () => ({ username: 'dev', role: 'dev', isSystemDev: true }),
      resolveRequestCompanyContext: async () => ({ activeCompanyId: 'nkp', effectiveRole: 'dev' }),
      readRawBody: async () => Buffer.from(rawBodyPayload),
      sendJson: (r, s, p) => {
        r.statusCode = s
        r.body = p
      },
      getClientIp: () => '127.0.0.1',
      getBearerToken: () => 'tok',
      hashToken: (t) => t,
      sessions: new Map(),
      onlineUsers: new Map(),
      loginFails: new Map(),
      loginMaxFails: 5,
      loginLockMs: 60000,
      maxLoginFailEntries: 100,
      accountsFile: path.join(os.tmpdir(), 'unused-acc.json'),
      validRoles: ['dev', 'admin', 'user'],
      minPasswordLength: 8,
      dummyAccount: {},
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      loadAccountsFile: async () => ({ accounts: { staff_phl: { role: 'user' } } }),
      getAccount: async () => ({ role: 'user' }),
      listAccounts: async () => [],
      createAccount: async () => true,
      hashPassword: (p) => ({ hash: p, salt: 's' }),
      verifyPassword: () => true,
      normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
      createSession: async () => ({ token: 'tok' }),
      createFieldSession: async () => ({ token: 'tok' }),
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
      getRoleAuthPolicy: async () => ({}),
      getUser2faRecord: async () => null,
      generateTotpSecret: () => 'S',
      buildOtpAuthUri: () => 'otpauth://',
      verifyTotpCode: () => true,
      verifyAndConsumeTotpCode: async () => true,
      isTrustedDeviceForUser: async () => false,
      registerTrustedDevice: async () => {},
      parseDeviceLabel: () => 'dev',
      listActiveCompanies: async () => [],
    })

    // 1. PUT /api/auth/company-access writes provenance_status = 'verified_explicit'
    const { res: resAccess } = makeMockRes()
    await authRoutes.handle({ method: 'PUT' }, resAccess, '/api/auth/company-access')
    assert.equal(resAccess.statusCode, 200)
    const accessInsert = sqlCalls.find((c) => c.sql.includes('insert into account_companies'))
    assert.ok(accessInsert)
    assert.match(accessInsert.sql, /'verified_explicit'/)
    assert.equal(accessInsert.params[3], 'dev')

    // 2. POST /api/accounts writes provenance_status = 'verified_explicit'
    sqlCalls.length = 0
    rawBodyPayload = JSON.stringify({
      username: 'new_phl_user',
      password: 'Password#2026',
      role: 'user',
      namaLengkap: 'New PHL User',
      companyRoles: { phl: 'user' },
    })
    const { res: resCreate } = makeMockRes()
    await authRoutes.handle({ method: 'POST' }, resCreate, '/api/accounts')
    assert.equal(resCreate.statusCode, 200)
    const createInsert = sqlCalls.find((c) => c.sql.includes('insert into account_companies'))
    assert.ok(createInsert)
    assert.match(createInsert.sql, /'verified_explicit'/)
    assert.equal(createInsert.params[3], 'dev')

    // 3. GET /api/accounts/employee-mappings includes global employees array (even private across companies)
    const { res: resMap } = makeMockRes()
    await authRoutes.handle({ method: 'GET' }, resMap, '/api/accounts/employee-mappings')
    assert.equal(resMap.statusCode, 200)
    assert.equal(Array.isArray(resMap.body.employees), true)
    assert.equal(resMap.body.employees.length, 2)
    assert.equal(resMap.body.employees[0].poolScope, 'private')

    // 4. POST /api/ai/chat resolves tenant effectiveRole ('user' despite global role 'admin') and supports 'dashboard'
    const chatUsagePath = path.join(os.tmpdir(), `sidandi-chat-usage-${Date.now()}.json`)
    try {
      const chatRes = { statusCode: 200, headers: {}, body: null }
      const aiChatRoutes = createAiRoutes({
        aiUsageFile: chatUsagePath,
        ensureDataDir: async () => {},
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async () => {},
        normalizeRole: (r) =>
          ['dev', 'admin', 'user'].includes(String(r || '').toLowerCase()) ? String(r).toLowerCase() : 'user',
        normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
        getAllowedPagesForRole: (r) =>
          r === 'admin' ? ['dashboard', 'online-users'] : ['dashboard', 'dokumen'],
        getCurrentTemplateTree: async () => ({}),
        requireIdentity: async () => ({ username: 'global_admin', role: 'admin', isSystemDev: false }),
        hasSystemDevAccess: (id) => Boolean(id?.isSystemDev),
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          effectiveRole: 'user',
          invalidRequestedCompany: false,
        }),
        readRawBody: async () =>
          Buffer.from(
            JSON.stringify({
              messages: [{ sender: 'user', text: 'buka halaman online user aktif' }],
            })
          ),
        sendJson: (r, s, p) => {
          r.statusCode = s
          r.body = p
        },
        getDevConsole: () => null,
      })
      await aiChatRoutes.handle({ method: 'POST' }, chatRes, '/api/ai/chat', new URL('http://localhost/api/ai/chat'))
      assert.equal(chatRes.statusCode, 200)
      assert.equal(chatRes.body.role, 'user')
      assert.equal(chatRes.body.action?.type, 'NONE')
    } finally {
      await fs.rm(chatUsagePath, { force: true }).catch(() => {})
    }
  })

  it('Fullstack-DB Alignment: 015_schema_sync.sql, schema_migrations.name, 23503/23505 handling, 2FA step reset, & accuracyM validation', async () => {
    // 1. db/015_schema_sync.sql contains sessions (client_type, created_at) and cv_drafts + RLS
    const sql015 = await fs.readFile(path.join(process.cwd(), 'db', '015_schema_sync.sql'), 'utf8')
    assert.match(sql015, /alter table if exists sessions/i)
    assert.match(sql015, /client_type/i)
    assert.match(sql015, /created_at/i)
    assert.match(sql015, /create table if not exists cv_drafts/i)
    assert.match(sql015, /alter table cv_drafts enable row level security/i)

    // 2. devTools queries schema_migrations.name (not version)
    const queriedSql = []
    const devTools = createDevToolsModule(
      {
        rootDir: process.cwd(),
        getDbPool: () => ({
          async query(sql) {
            const norm = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
            queriedSql.push(norm)
            if (norm.includes('from schema_migrations')) {
              return { rows: [{ name: '015_schema_sync.sql', applied_at: new Date().toISOString() }] }
            }
            return { rows: [] }
          },
        }),
        getRuntimeInfo: () => ({}),
        getStorageModes: () => ({}),
        getPdfInfo: () => ({ engine: 'none', version: '' }),
      },
      { record: async () => {}, list: async () => [] },
      { getMetrics: () => ({}), getBackgroundTasks: () => [] }
    )
    const devSnap = await devTools.buildSnapshot({ method: 'GET' })
    assert.equal(devSnap.migrations.status, 'healthy')
    const migSql = queriedSql.find((s) => s.includes('schema_migrations')) || ''
    assert.match(migSql, /select name, applied_at from schema_migrations/)
    assert.equal(migSql.includes('version'), false)
    assert.equal(devSnap.migrations.items.find((i) => i.file === '015_schema_sync.sql')?.applied, true)

    // 3. projects.mjs & employees.mjs map 23503 -> 409 FOREIGN_KEY_CONFLICT on DELETE and 23505 -> 409 on PUT
    const pgConstraintDb = (mode) => ({
      async query(sql) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        if (s.startsWith('select ') && s.includes('from projects where id')) {
          return { rows: [{ id: 1, company_id: 'nkp', timezone: 'Asia/Jakarta' }] }
        }
        if (s.startsWith('select ') && s.includes('from employees where id')) {
          return { rows: [{ id: 1, home_company_id: 'nkp', placeholders: {} }] }
        }
        if (mode === '23503' && s.startsWith('delete from ')) {
          const err = new Error('violates foreign key constraint')
          err.code = '23503'
          throw err
        }
        if (mode === '23505' && s.startsWith('update ')) {
          const err = new Error('duplicate key value')
          err.code = '23505'
          throw err
        }
        return { rows: [] }
      },
    })

    const projDelRes = { statusCode: 200, headers: {}, body: null }
    await createProjectsRoutes({
      getDbPool: () => pgConstraintDb('23503'),
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson: (r, s, p) => {
        r.statusCode = s
        r.body = p
      },
    }).handle({ method: 'DELETE' }, projDelRes, '/api/projects/1', new URL('http://localhost/'))
    assert.equal(projDelRes.statusCode, 409)
    assert.equal(projDelRes.body.code, 'FOREIGN_KEY_CONFLICT')

    const empPutRes = { statusCode: 200, headers: {}, body: null }
    await createEmployeesRoutes({
      getDbPool: () => pgConstraintDb('23505'),
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from(JSON.stringify({ kodeUnik: 'DUP-1', nama: 'Nama' })),
      sendJson: (r, s, p) => {
        r.statusCode = s
        r.body = p
      },
    }).handle({ method: 'PUT' }, empPutRes, '/api/employees/1', new URL('http://localhost/'))
    assert.equal(empPutRes.statusCode, 409)

    // 4. POST /api/profile/2fa/setup resets last_used_totp_step = null
    const twoFaSql = []
    const twoFaRes = { statusCode: 200, headers: {}, body: null }
    const prevEncryptionKey = process.env.SIDANDI_ENCRYPTION_KEY
    process.env.SIDANDI_ENCRYPTION_KEY =
      prevEncryptionKey || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    try {
      await createAuthRoutes({
        getDbPool: () => ({
          async query(sql) {
            twoFaSql.push(String(sql).replace(/\s+/g, ' ').trim().toLowerCase())
            return { rows: [] }
          },
        }),
        requireIdentity: async () => ({ username: 'user_nkp', role: 'user' }),
        requireRole: async () => ({ username: 'user_nkp', role: 'user' }),
        resolveIdentity: async () => ({ username: 'user_nkp', role: 'user' }),
        resolveRequestCompanyContext: async () => ({ activeCompanyId: 'nkp', effectiveRole: 'user' }),
        readRawBody: async () => Buffer.from('{}'),
        sendJson: (r, s, p) => {
          r.statusCode = s
          r.body = p
        },
        getClientIp: () => '127.0.0.1',
        getBearerToken: () => 'tok',
        hashToken: (t) => t,
        sessions: new Map(),
        onlineUsers: new Map(),
        loginFails: new Map(),
        loginMaxFails: 5,
        loginLockMs: 60000,
        maxLoginFailEntries: 100,
        accountsFile: path.join(os.tmpdir(), 'unused-acc.json'),
        validRoles: ['dev', 'admin', 'user'],
        minPasswordLength: 8,
        dummyAccount: {},
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async () => {},
        loadAccountsFile: async () => ({ accounts: {} }),
        getAccount: async () => null,
        listAccounts: async () => [],
        createAccount: async () => true,
        hashPassword: (p) => ({ hash: p, salt: 's' }),
        verifyPassword: () => true,
        normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
        createSession: async () => ({ token: 'tok' }),
        createFieldSession: async () => ({ token: 'tok' }),
        setFieldRefreshCookie: () => {},
        clearFieldRefreshCookie: () => {},
        destroySession: async () => {},
        getRoleAuthPolicy: async () => ({}),
        getUser2faRecord: async () => ({ enabled: false }),
        generateTotpSecret: () => 'JBSWY3DPEHPK3PXP',
        buildOtpAuthUri: () => 'otpauth://totp/SiDANDI:user_nkp',
        verifyTotpCode: () => true,
        verifyAndConsumeTotpCode: async () => true,
        isTrustedDeviceForUser: async () => false,
        registerTrustedDevice: async () => {},
        parseDeviceLabel: () => 'dev',
        listActiveCompanies: async () => [],
      }).handle({ method: 'POST' }, twoFaRes, '/api/profile/2fa/setup')
    } finally {
      if (prevEncryptionKey === undefined) delete process.env.SIDANDI_ENCRYPTION_KEY
      else process.env.SIDANDI_ENCRYPTION_KEY = prevEncryptionKey
    }
    assert.equal(twoFaRes.statusCode, 200)
    assert.match(twoFaSql[0] || '', /last_used_totp_step\s*=\s*null/)

    // 5. fieldAttendance rejects negative & NaN accuracyM
    const faRoutes = createFieldAttendanceRoutes({
      parseJsonBody: async () => ({}),
      sendJson: () => {},
      processTimesheetUpsert: async () => {},
    })
    for (const badAccuracy of [-5, 'not-a-number', 999999]) {
      const out = await faRoutes.processAttendanceEvent(
        { query: async () => ({ rows: [] }) },
        { username: 'field1', employeeId: 10, role: 'user' },
        {
          clientEventId: crypto.randomUUID(),
          assignmentId: crypto.randomUUID(),
          attendanceType: 'check_in',
          accuracyM: badAccuracy,
        },
        'dev-1'
      )
      assert.equal(out.ok, false)
      assert.equal(out.status, 400)
      assert.equal(out.code, 'VALIDATION_ERROR')
    }

    // 6. GET/PUT /api/cv-values isolates values_json.__byCompany across tenants and fails closed 403
    let storedCvJson = {
      __byCompany: {
        phl: { folder: 'CV_PHL', fileName: 'phl.docx', employeeId: '22', values: { nama: 'Siti PHL' } },
      },
    }
    let currentCompanyId = 'nkp'
    let invalidCompanyFlag = false
    let nextCvPutBody = { folder: 'CV_NKP', fileName: 'nkp.docx', employeeId: '11', values: { nama: 'Budi NKP' } }
    const cvAuthRoutes = createAuthRoutes({
      getDbPool: () => ({
        async query(sql, params) {
          const low = String(sql).toLowerCase()
          if (low.startsWith('select')) {
            return { rows: [{ folder: 'CV_PHL', file_name: 'phl.docx', employee_id: '22', values_json: storedCvJson }] }
          }
          if (low.startsWith('insert into cv_drafts')) {
            storedCvJson = JSON.parse(params[4])
            return { rows: [] }
          }
          return { rows: [] }
        },
      }),
      requireIdentity: async () => ({ username: 'multi_user', role: 'user' }),
      requireRole: async () => ({ username: 'multi_user', role: 'user' }),
      resolveIdentity: async () => ({ username: 'multi_user', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: currentCompanyId,
        effectiveRole: 'user',
        invalidRequestedCompany: invalidCompanyFlag,
      }),
      readRawBody: async () => Buffer.from(JSON.stringify(nextCvPutBody)),
      sendJson: (r, s, p) => {
        r.statusCode = s
        r.body = p
      },
      getClientIp: () => '127.0.0.1',
      getBearerToken: () => 'tok',
      hashToken: (t) => t,
      sessions: new Map(),
      onlineUsers: new Map(),
      loginFails: new Map(),
      loginMaxFails: 5,
      loginLockMs: 60000,
      maxLoginFailEntries: 100,
      accountsFile: path.join(os.tmpdir(), 'unused-acc.json'),
      validRoles: ['dev', 'admin', 'user'],
      minPasswordLength: 8,
      dummyAccount: {},
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      loadAccountsFile: async () => ({ accounts: {} }),
      getAccount: async () => null,
      listAccounts: async () => [],
      createAccount: async () => true,
      hashPassword: (p) => ({ hash: p, salt: 's' }),
      verifyPassword: () => true,
      normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
      createSession: async () => ({ token: 'tok' }),
      createFieldSession: async () => ({ token: 'tok' }),
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
      getRoleAuthPolicy: async () => ({}),
      getUser2faRecord: async () => ({ enabled: false }),
      generateTotpSecret: () => 'JBSWY3DPEHPK3PXP',
      buildOtpAuthUri: () => 'otpauth://totp/SiDANDI:multi_user',
      verifyTotpCode: () => true,
      verifyAndConsumeTotpCode: async () => true,
      isTrustedDeviceForUser: async () => false,
      registerTrustedDevice: async () => {},
      parseDeviceLabel: () => 'dev',
      listActiveCompanies: async () => [],
    })

    // Save NKP draft -> must preserve PHL entry
    const cvPutRes = { statusCode: 200, headers: {}, body: null }
    await cvAuthRoutes.handle({ method: 'PUT' }, cvPutRes, '/api/cv-values')
    assert.equal(cvPutRes.statusCode, 200)
    assert.equal(storedCvJson.__byCompany.phl.values.nama, 'Siti PHL')
    assert.equal(storedCvJson.__byCompany.nkp.values.nama, 'Budi NKP')

    // Read NKP returns only NKP
    const cvGetNkp = { statusCode: 200, headers: {}, body: null }
    await cvAuthRoutes.handle({ method: 'GET' }, cvGetNkp, '/api/cv-values')
    assert.equal(cvGetNkp.statusCode, 200)
    assert.equal(cvGetNkp.body.values.nama, 'Budi NKP')

    // Switch company -> read PHL returns only PHL
    currentCompanyId = 'phl'
    const cvGetPhl = { statusCode: 200, headers: {}, body: null }
    await cvAuthRoutes.handle({ method: 'GET' }, cvGetPhl, '/api/cv-values')
    assert.equal(cvGetPhl.statusCode, 200)
    assert.equal(cvGetPhl.body.values.nama, 'Siti PHL')

    // Invalid requested company fails closed 403
    invalidCompanyFlag = true
    const cvGetForbidden = { statusCode: 200, headers: {}, body: null }
    await cvAuthRoutes.handle({ method: 'GET' }, cvGetForbidden, '/api/cv-values')
    assert.equal(cvGetForbidden.statusCode, 403)
    assert.equal(cvGetForbidden.body.code, 'TENANT_ACCESS_DENIED')
  })
})
