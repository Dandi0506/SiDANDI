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

    const devDiag = await fetch(`${BASE_URL}/api/diag`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(devDiag.status, 200)

    const adminDiag = await fetch(`${BASE_URL}/api/diag`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(adminDiag.status, 403)
  })

  it('H-13: POST /api/activity-logs strips spoofed actor/role/companyId/isAdmin and defaults to system', async () => {
    const res = await fetch(`${BASE_URL}/api/activity-logs`, {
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
    assert.equal(res.status, 200)

    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'activity-logs.json'), 'utf8'))
    const hit = saved.find((e) => e.id === 'LOG-SPOOF-41C')
    assert.ok(hit)
    assert.equal(hit.actor, 'user')
    assert.equal(hit.role, 'user')
    assert.equal(hit.companyId, 'system')
    assert.equal('isAdmin' in hit, false)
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
      for (const ep of ['/api/companies/context', '/api/dashboard/summary', '/api/users/online']) {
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
})
