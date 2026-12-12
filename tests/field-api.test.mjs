import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isValidScopedR2Key } from '../server/security.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'
import {
  buildFieldMediaKey,
  computeCanonicalPayloadHash,
  computeDistanceMeters,
  detectImageMimeFromBytes,
  evaluateTimesheetReviewAuth,
  hasTimeOverlap,
  validateBackdateWindow,
  validateTimesheetEntryWindow,
} from '../server/fieldLogic.mjs'

describe('SiDANDI Field Phase 2A — Unit Logic (R2 Guard, UD-02, UD-03, AUD-02, AUD-05)', () => {
  it('R2 Guard: isValidScopedR2Key memvalidasi prefix Field/ & menolak lintas tenant atau traversal', () => {
    const keyNkp = buildFieldMediaKey('nkp', 'emp-1', '11111111-1111-4111-8111-111111111111', 'jpg')
    assert.equal(isValidScopedR2Key(keyNkp, 'Field/', ['nkp']), true)
    assert.equal(isValidScopedR2Key(keyNkp, 'Field/', ['phl']), false)
    assert.equal(isValidScopedR2Key('Field/../secret.jpg', 'Field/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Field/unknown/emp/a.jpg', 'Field/', ['nkp', 'phl']), false)
    assert.equal(isValidScopedR2Key('Archive/nkp/doc.pdf', 'Field/', ['nkp']), false)
  })

  it('UD-03: batas backdate 30 hari kalender menerima <=30 hari dan menolak >30 hari / masa depan', () => {
    const now = new Date('2026-12-06T03:00:00Z') // 2026-12-06 10:00 WIB
    assert.equal(validateBackdateWindow('2026-12-06', 'Asia/Jakarta', now).ok, true)
    assert.equal(validateBackdateWindow('2026-11-06', 'Asia/Jakarta', now).ok, true) // exact 30 days
    const tooOld = validateBackdateWindow('2026-11-05', 'Asia/Jakarta', now) // 31 days
    assert.equal(tooOld.ok, false)
    assert.equal(tooOld.code, 'BACKDATE_LIMIT_EXCEEDED')

    const future = validateBackdateWindow('2026-12-07', 'Asia/Jakarta', now)
    assert.equal(future.ok, false)
    assert.equal(future.code, 'FUTURE_TIMESTAMP_NOT_ALLOWED')
  })

  it('AUD-02: validasi timesheet timestamptz mendukung shift malam (overnight) & deteksi overlap', () => {
    const overnight = validateTimesheetEntryWindow(
      '2026-12-06',
      '2026-12-06T22:00:00+08:00',
      '2026-12-07T02:00:00+08:00',
      'Asia/Makassar'
    )
    assert.equal(overnight.ok, true)
    assert.equal(overnight.durationMinutes, 240)

    const inverted = validateTimesheetEntryWindow(
      '2026-12-06',
      '2026-12-06T10:00:00+07:00',
      '2026-12-06T09:00:00+07:00',
      'Asia/Jakarta'
    )
    assert.equal(inverted.ok, false)

    assert.equal(
      hasTimeOverlap([
        { startMs: 1000, endMs: 5000 },
        { startMs: 4999, endMs: 8000 },
      ]),
      true
    )
    assert.equal(
      hasTimeOverlap([
        { startMs: 1000, endMs: 5000 },
        { startMs: 5000, endMs: 8000 },
      ]),
      false
    )
  })

  it('UD-02 & D-4: matriks otorisasi review melarang self-approval, melarang Operator Komputer, mengizinkan SE & PIC Kantor', () => {
    // 1. Self-approval ALWAYS forbidden (SE, Admin, DEV)
    for (const role of ['user', 'admin', 'dev']) {
      const selfRes = evaluateTimesheetReviewAuth({
        reviewerUsername: 'se_budi',
        reviewerGlobalRole: role,
        reviewerCompanyRoles: { nkp: role },
        assignmentCompanyId: 'nkp',
        assignmentSupervisorUsername: 'se_budi',
        targetOwnerUsername: 'se_budi',
      })
      assert.equal(selfRes.allowed, false)
      assert.equal(selfRes.code, 'SELF_APPROVAL_NOT_ALLOWED')
    }

    // 2. SE approves staff / operator komputer under them
    const seApprove = evaluateTimesheetReviewAuth({
      reviewerUsername: 'se_budi',
      reviewerGlobalRole: 'user',
      reviewerCompanyRoles: { nkp: 'user' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: 'se_budi',
      targetOwnerUsername: 'op_andi',
    })
    assert.equal(seApprove.allowed, true)
    assert.equal(seApprove.via, 'supervisor')

    // 3. Operator Komputer CANNOT approve anyone
    const opApprove = evaluateTimesheetReviewAuth({
      reviewerUsername: 'op_andi',
      reviewerGlobalRole: 'user',
      reviewerCompanyRoles: { nkp: 'user' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: 'se_budi',
      targetOwnerUsername: 'ta_citra',
    })
    assert.equal(opApprove.allowed, false)
    assert.equal(opApprove.code, 'FORBIDDEN')

    // 4. PIC Kantor (company admin NKP) approves SE's own timesheet
    const adminApproveSe = evaluateTimesheetReviewAuth({
      reviewerUsername: 'admin_nkp',
      reviewerGlobalRole: 'admin',
      reviewerCompanyRoles: { nkp: 'admin' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: null,
      targetOwnerUsername: 'se_budi',
    })
    assert.equal(adminApproveSe.allowed, true)
    assert.equal(adminApproveSe.via, 'company_admin')

    // 5. Admin PHL CANNOT approve NKP timesheet
    const crossCoAdmin = evaluateTimesheetReviewAuth({
      reviewerUsername: 'admin_phl',
      reviewerGlobalRole: 'admin',
      reviewerCompanyRoles: { phl: 'admin', nkp: 'user' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: 'se_budi',
      targetOwnerUsername: 'ta_citra',
    })
    assert.equal(crossCoAdmin.allowed, false)

    // 6. P1 Hardening: Global DEV MUST NOT bypass timesheet review without explicit tenant admin role
    const devWithoutAdmin = evaluateTimesheetReviewAuth({
      reviewerUsername: 'dev',
      reviewerGlobalRole: 'dev',
      reviewerCompanyRoles: { nkp: 'user', phl: 'dev' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: 'se_budi',
      targetOwnerUsername: 'ta_citra',
    })
    assert.equal(devWithoutAdmin.allowed, false)
    assert.equal(devWithoutAdmin.code, 'FORBIDDEN')

    const devWithAdmin = evaluateTimesheetReviewAuth({
      reviewerUsername: 'dev',
      reviewerGlobalRole: 'dev',
      reviewerCompanyRoles: { nkp: 'admin' },
      assignmentCompanyId: 'nkp',
      assignmentSupervisorUsername: 'se_budi',
      targetOwnerUsername: 'ta_citra',
    })
    assert.equal(devWithAdmin.allowed, true)
    assert.equal(devWithAdmin.via, 'company_admin')
  })

  it('AUD-05, Geofence & Magic Bytes: payload hash stabil, jarak Haversine akurat, dan validasi gambar ketat', () => {
    const h1 = computeCanonicalPayloadHash({ b: 2, a: 1 })
    const h2 = computeCanonicalPayloadHash({ a: 1, b: 2 })
    assert.equal(h1, h2)
    assert.equal(h1.length, 64)

    assert.equal(computeDistanceMeters(-6.2, 106.8, -6.2, 106.8), 0)
    assert.ok(computeDistanceMeters(-6.2, 106.8, -6.201, 106.8) > 100)

    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
    assert.equal(detectImageMimeFromBytes(jpegHeader)?.mime, 'image/jpeg')
    assert.equal(detectImageMimeFromBytes(Buffer.from('not an image file')), null)
  })
})

describe('SiDANDI Field Phase 2A — HTTP Auth, Refresh Cookie, Strict CSP & CSRF Guard', () => {
  const PORT = 3421
  const BASE = `http://127.0.0.1:${PORT}`
  const TEST_DEV_PASS = 'FieldDevPass#2026'
  let serverProc = null
  let tmpDataDir = ''

  before(async () => {
    tmpDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-field-p2a-'))
    const dataDir = path.join(tmpDataDir, 'data')
    const templatesDir = path.join(tmpDataDir, 'templates')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(templatesDir, { recursive: true })
    serverProc = spawn(process.execPath, ['preview-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        DATABASE_URL: '',
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        SIDANDI_DEV_PASSWORD: TEST_DEV_PASS,
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:3421',
        R2_ENDPOINT: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET_NAME: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const start = Date.now()
    while (Date.now() - start < 15000) {
      try {
        const res = await fetch(`${BASE}/api/health`)
        if (res.status === 200) break
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 150))
    }
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
      await new Promise((r) => setTimeout(r, 200))
    }
    if (tmpDataDir) {
      await fsp.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('D-1 Strict CSP: /field/* tidak mengandung unsafe-inline dan CORS mengizinkan header Field', async () => {
    const fieldRes = await fetch(`${BASE}/field/`, {
      headers: { Origin: 'http://localhost:5173' },
    })
    const fieldCsp = fieldRes.headers.get('content-security-policy') || ''
    assert.ok(fieldCsp.includes("script-src 'self'"))
    assert.equal(fieldCsp.includes('unsafe-inline'), false)
    assert.equal(fieldRes.headers.get('access-control-allow-credentials'), 'true')
    const allowHeaders = fieldRes.headers.get('access-control-allow-headers') || ''
    assert.ok(allowHeaders.includes('X-Requested-With'))
    assert.ok(allowHeaders.includes('X-Client-Type'))

    // Main SiDANDI Web CSP stays intact
    const webRes = await fetch(`${BASE}/api/health`)
    const webCsp = webRes.headers.get('content-security-policy') || ''
    assert.ok(webCsp.includes("default-src 'self'"))
  })

  it('D-1 Auth Flow: login clientType=field mengeluarkan HttpOnly Refresh Cookie, rotasi token, CSRF guard, dan logout', async () => {
    // 1. Login as clientType='field'
    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'dev',
        password: TEST_DEV_PASS,
        clientType: 'field',
        deviceId: 'test-device-01',
      }),
    })
    assert.equal(loginRes.status, 200)
    const loginData = await loginRes.json()
    assert.equal(loginData.ok, true)
    assert.equal(loginData.clientType, 'field')
    assert.ok(loginData.token)
    assert.ok(loginData.accessExpiresAt)

    const setCookie = loginRes.headers.get('set-cookie') || ''
    assert.ok(setCookie.includes('sidandi_field_rt='))
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Lax'))
    assert.ok(setCookie.includes('Path=/api/v1/field/auth'))

    const cookiePair = setCookie.split(';')[0]

    // 2. Refresh WITHOUT CSRF header must be blocked (403)
    const noCsrfRes = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    })
    assert.equal(noCsrfRes.status, 403)

    // 3. Refresh WITH mismatched X-Device-Id MUST fail (401, SEC-P2A-04)
    const wrongDevRes = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'other-device-99',
        Origin: 'http://localhost:5173',
      },
    })
    assert.equal(wrongDevRes.status, 401)

    // 4. Refresh WITH matching X-Device-Id + CSRF header + cookie succeeds & rotates cookie
    const refreshRes = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'test-device-01',
        Origin: 'http://localhost:5173',
      },
    })
    assert.equal(refreshRes.status, 200)
    const refreshData = await refreshRes.json()
    assert.equal(refreshData.ok, true)
    assert.notEqual(refreshData.token, loginData.token)
    const rotatedCookie = (refreshRes.headers.get('set-cookie') || '').split(';')[0]
    assert.notEqual(rotatedCookie, cookiePair)

    // 5. Replaying old refresh cookie MUST fail (401)
    const replayRes = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'test-device-01',
      },
    })
    assert.equal(replayRes.status, 401)

    // 6. SEC-P2A-03 & SEC-M8: Logout rejects missing CSRF header (403), then revokes session with X-Requested-With
    const logoutNoCsrfRes = await fetch(`${BASE}/api/v1/field/auth/logout`, {
      method: 'POST',
      headers: { Cookie: rotatedCookie },
    })
    assert.equal(logoutNoCsrfRes.status, 403)

    const logoutRes = await fetch(`${BASE}/api/v1/field/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: rotatedCookie,
        'X-Requested-With': 'SiDANDI-Field',
      },
    })
    assert.equal(logoutRes.status, 200)
    const clearCookie = logoutRes.headers.get('set-cookie') || ''
    assert.ok(clearCookie.includes('Max-Age=0'))

    // 7. Refresh after cookie-only logout MUST fail (401)
    const afterLogoutRes = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: rotatedCookie,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'test-device-01',
      },
    })
    assert.equal(afterLogoutRes.status, 401)
  })

  it('Negative Security: seluruh endpoint /api/v1/field/* terproteksi menolak akses tanpa token (401)', async () => {
    const cases = [
      ['GET', '/api/v1/field/me'],
      ['GET', '/api/v1/field/assignments'],
      ['POST', '/api/v1/field/attendances'],
      ['PUT', '/api/v1/field/timesheets'],
      ['POST', '/api/v1/field/timesheets/submit-batch'],
      ['POST', '/api/v1/field/timesheets/review-batch'],
      ['POST', '/api/v1/field/sync/batch'],
      ['GET', '/api/v1/field/summary'],
    ]
    for (const [method, url] of cases) {
      const res = await fetch(`${BASE}${url}`, { method })
      assert.equal(res.status, 401, `Expected 401 for ${method} ${url}`)
    }
  })
})

describe('P1 Hardening — Field Provenance, invalidRequestedCompany (403) & Zero isDev Bypass', () => {
  function makeMockPool({ accountCompanies = [], role = 'dev', employeeId = null } = {}) {
    return {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        if (s.includes('from accounts a')) {
          return {
            rows: [
              {
                username: params[0],
                role,
                nama_lengkap: 'User Uji',
                employee_id: employeeId,
                employee_name: employeeId ? 'Pegawai Uji' : null,
                employee_position: null,
                home_company_id: 'nkp',
              },
            ],
          }
        }
        if (s.includes('from account_companies ac')) {
          return { rows: accountCompanies }
        }
        if (s.includes('from role_elevation_requests')) {
          return { rows: [] }
        }
        return { rows: [] }
      },
    }
  }

  function invokeRouter({
    pool,
    identity,
    companyCtx = { memberships: [], invalidRequestedCompany: false },
    method = 'GET',
    pathname,
    body = {},
  }) {
    let status = 0
    let payload = null
    const router = createFieldRoutes({
      getDbPool: () => pool,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => null,
      localFieldMediaDir: '',
      allowedOrigins: ['http://localhost'],
      requireIdentity: async () => identity,
      resolveIdentity: async () => identity,
      resolveRequestCompanyContext: async () => companyCtx,
      readRawBody: async () => Buffer.from(JSON.stringify(body)),
      sendJson: (_res, s, d) => {
        status = s
        payload = d
      },
      rotateFieldRefreshSession: async () => null,
      destroyFieldSessionByRefreshToken: async () => {},
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
    })
    return router
      .handle({ method, url: pathname, headers: { host: 'localhost' } }, {}, pathname, new URL(`http://localhost${pathname}`))
      .then(() => ({ status, payload }))
  }

  it('menolak X-Company-Id tidak sah dengan 403 TENANT_ACCESS_DENIED di /me & /assignments', async () => {
    const pool = makeMockPool({
      accountCompanies: [{ company_id: 'nkp', role: 'admin', provenance_status: 'verified_explicit' }],
    })
    for (const ep of ['/api/v1/field/me', '/api/v1/field/assignments']) {
      const r = await invokeRouter({
        pool,
        identity: { username: 'admin_nkp', role: 'admin' },
        companyCtx: { memberships: [], invalidRequestedCompany: true },
        pathname: ep,
      })
      assert.equal(r.status, 403)
      assert.equal(r.payload.code, 'TENANT_ACCESS_DENIED')
    }
  })

  it('menghapus bypass isDev & membatasi isOfficeAdmin khusus verified_explicit', async () => {
    const devPool = makeMockPool({
      role: 'dev',
      accountCompanies: [
        { company_id: 'nkp', role: 'dev', provenance_status: 'auto_expanded' },
        { company_id: 'phl', role: 'admin', provenance_status: 'unverified_historical' },
      ],
    })
    const identity = { username: 'dev', role: 'dev' }
    const companyCtx = {
      invalidRequestedCompany: false,
      memberships: [
        { companyId: 'nkp', code: 'NKP', name: 'NKP', baseRole: 'dev', effectiveRole: 'dev' },
        { companyId: 'phl', code: 'PHL', name: 'PHL', baseRole: 'admin', effectiveRole: 'admin' },
      ],
    }

    const meRes = await invokeRouter({ pool: devPool, identity, companyCtx, pathname: '/api/v1/field/me' })
    assert.equal(meRes.status, 200)
    assert.equal(meRes.payload.user.isOfficeAdmin, false)
    assert.deepEqual(
      meRes.payload.user.memberships.map((m) => m.effectiveRole),
      ['user', 'user']
    )

    const listRes = await invokeRouter({ pool: devPool, identity, companyCtx, pathname: '/api/v1/field/assignments' })
    assert.equal(listRes.status, 200)
    assert.deepEqual(listRes.payload.items, [])

    const postAsnRes = await invokeRouter({
      pool: devPool,
      identity,
      companyCtx,
      method: 'POST',
      pathname: '/api/v1/field/assignments',
      body: { companyId: 'nkp', projectId: 1, employeeId: 2 },
    })
    assert.equal(postAsnRes.status, 403)
    assert.equal(postAsnRes.payload.code, 'FORBIDDEN')

    const postMediaRes = await invokeRouter({
      pool: devPool,
      identity,
      companyCtx,
      method: 'POST',
      pathname: '/api/v1/field/media',
      body: { companyId: 'nkp', dataBase64: 'AA==' },
    })
    assert.equal(postMediaRes.status, 403)
    assert.equal(postMediaRes.payload.code, 'FORBIDDEN')

    const verifiedPool = makeMockPool({
      role: 'admin',
      accountCompanies: [{ company_id: 'nkp', role: 'admin', provenance_status: 'verified_explicit' }],
    })
    const meVerified = await invokeRouter({
      pool: verifiedPool,
      identity: { username: 'admin_nkp', role: 'admin' },
      companyCtx: {
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', code: 'NKP', name: 'NKP', baseRole: 'admin', effectiveRole: 'admin' }],
      },
      pathname: '/api/v1/field/me',
    })
    assert.equal(meVerified.status, 200)
    assert.equal(meVerified.payload.user.isOfficeAdmin, true)
  })
})
