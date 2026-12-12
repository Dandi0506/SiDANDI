// Gate AUD-1 Security, Isolation & Reliability Regression Tests
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import PizZip from 'pizzip'
import { canAccessArchiveDocument } from '../server/security.mjs'
import {
  buildPairedProjectCompanyClause,
  collectVisibleProjectCompanyPairs,
} from '../server/fieldLogic.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'
import { createEmployeeDocsRoutes } from '../server/routes/employeeDocs.mjs'
import { createEmployeesRoutes } from '../server/routes/employees.mjs'
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
import { createAuthRoutes } from '../server/routes/auth.mjs'
import { createArchiveRoutes } from '../server/routes/archive.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    writeHead(status, headers = {}) {
      res.statusCode = status
      res.headers = headers
    },
    end(buf) {
      res.rawBody = buf || null
    },
  }
  const sendJson = (_res, status, payload) => {
    _res.statusCode = status
    _res.body = payload
  }
  return { res, sendJson }
}

describe('Gate AUD-1 — Security, Tenant Isolation & Production TLS Hardening', () => {
  it('[REL-C1] render.yaml and DEPLOY-RENDER.md enforce DATABASE_SSL=verify-full and CA config', () => {
    const renderYaml = fs.readFileSync(path.join(ROOT_DIR, 'render.yaml'), 'utf8')
    assert.match(renderYaml, /key:\s*DATABASE_SSL[\s\S]*value:\s*verify-full/)
    assert.match(renderYaml, /key:\s*DATABASE_CA_FILE/)
    assert.match(renderYaml, /key:\s*DATABASE_CA_CERT/)

    const deployDoc = fs.readFileSync(path.join(ROOT_DIR, 'DEPLOY-RENDER.md'), 'utf8')
    assert.ok(deployDoc.includes('DATABASE_SSL'))
    assert.ok(deployDoc.includes('verify-full'))
    assert.ok(deployDoc.includes('DATABASE_CA_FILE'))
    assert.ok(deployDoc.includes('DATABASE_CA_CERT'))
  })

  it('[SEC-H1] field routes enforce paired (project_id, company_id) tuples and active assignment status', async () => {
    const pairs = collectVisibleProjectCompanyPairs({
      username: 'sup_nkp',
      employeeId: 10,
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', supervisor_username: 'sup_nkp', status: 'active' },
        { project_id: 20, company_id: 'phl', supervisor_username: 'sup_nkp', status: 'ended' },
      ],
      supervisorEngineerScopes: [{ projectId: 10, companyId: 'nkp' }],
      operatorScopes: [],
    })
    assert.deepEqual(pairs, [{ projectId: 10, companyId: 'nkp' }])

    const params = []
    const clause = buildPairedProjectCompanyClause(pairs, params, 't')
    assert.equal(clause, '(pa.company_id = t.company_id and ((pa.project_id = $1 and t.company_id = $2)))')
    assert.deepEqual(params, [10, 'nkp'])

    const executedSql = []
    const foreignMediaId = '11111111-1111-4111-8111-111111111111'
    const ownCompanyMediaId = '22222222-2222-4222-8222-222222222222'
    const fakePool = {
      async query(sql, qParams = []) {
        const norm = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        executedSql.push({ norm, qParams })

        if (norm.includes('from company_memberships')) {
          return { rows: [{ company_id: 'nkp', role: 'user', is_active: true }] }
        }
        if (norm.includes('from accounts a left join employees e')) {
          return {
            rows: [{ username: 'sup_nkp', role: 'user', nama_lengkap: 'Sup NKP', employee_id: 10 }],
          }
        }
        if (norm.includes('where lower(supervisor_username) = lower($1)')) {
          return { rows: [{ project_id: 10, company_id: 'nkp' }] }
        }
        if (norm.includes('where employee_id = $1 and status')) {
          return { rows: [] }
        }
        if (norm.includes('from field_media where id = $1')) {
          const id = qParams[0]
          if (id === foreignMediaId) {
            return {
              rows: [
                {
                  id: foreignMediaId,
                  company_id: 'phl',
                  employee_id: 99,
                  r2_key: 'Field/phl/99/photo.jpg',
                  mime_type: 'image/jpeg',
                },
              ],
            }
          }
          return {
            rows: [
              {
                id: ownCompanyMediaId,
                company_id: 'nkp',
                employee_id: 55,
                r2_key: 'Field/nkp/55/photo.jpg',
                mime_type: 'image/jpeg',
              },
            ],
          }
        }
        if (norm.includes('from project_assignments where employee_id = $1 and company_id = $2')) {
          return { rows: [] }
        }
        return { rows: [] }
      },
    }

    const fieldRoutes = createFieldRoutes({
      getDbPool: () => fakePool,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => null,
      localFieldMediaDir: path.join(os.tmpdir(), 'unused-field-media'),
      allowedOrigins: [],
      requireIdentity: async () => ({ username: 'sup_nkp', role: 'user' }),
      resolveIdentity: async () => ({ username: 'sup_nkp', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        accessibleCompanyIds: ['nkp'],
        memberships: [{ companyId: 'nkp', baseRole: 'user', effectiveRole: 'user' }],
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from('{}'),
      sendJson: (_res, status, body) => {
        _res.statusCode = status
        _res.body = body
      },
      validateFieldCsrf: true,
      hashToken: (t) => t,
      hashRefreshToken: (t) => t,
      getBearerToken: () => 'tok',
      sessions: new Map(),
      issueFieldSessionRecord: async () => ({}),
      createAccount: async () => false,
      getAccount: async () => null,
      invalidateCompanyCtxCache: () => {},
    })

    // 1. Cross-company media on same numeric projectId=10 MUST be denied (403) without cross-company team query
    const mForeign = makeMockRes()
    await fieldRoutes.handle(
      { method: 'GET', headers: { host: 'localhost' } },
      mForeign.res,
      `/api/v1/field/media/${foreignMediaId}`,
      new URL(`http://localhost/api/v1/field/media/${foreignMediaId}`)
    )
    assert.equal(mForeign.res.statusCode, 403)
    assert.equal(mForeign.res.body?.code, 'FORBIDDEN')

    // 2. Same-company media team check enforces company_id = $2 and status = 'active'
    const mOwn = makeMockRes()
    await fieldRoutes.handle(
      { method: 'GET', headers: { host: 'localhost' } },
      mOwn.res,
      `/api/v1/field/media/${ownCompanyMediaId}`,
      new URL(`http://localhost/api/v1/field/media/${ownCompanyMediaId}`)
    )
    assert.equal(mOwn.res.statusCode, 403)
    const teamCheckSql = executedSql.find((q) =>
      q.norm.includes('from project_assignments where employee_id = $1 and company_id = $2')
    )
    assert.ok(teamCheckSql, 'Expected paired company_id + status=active project_assignments query')
    assert.match(teamCheckSql.norm, /status\s*=\s*'active'/)
    assert.equal(teamCheckSql.qParams[1], 'nkp')

    // 3. GET /assignments & GET /timesheets emit paired tuple predicates
    const rAsn = makeMockRes()
    await fieldRoutes.handle(
      { method: 'GET', headers: { host: 'localhost' } },
      rAsn.res,
      '/api/v1/field/assignments',
      new URL('http://localhost/api/v1/field/assignments')
    )
    assert.equal(rAsn.res.statusCode, 200)
    const asnSql = executedSql.find((q) => q.norm.includes('from project_assignments pa'))
    assert.ok(asnSql)
    assert.match(asnSql.norm, /\(pa\.project_id\s*=\s*\$\d+\s+and\s+pa\.company_id\s*=\s*\$\d+\)/)

    const rTs = makeMockRes()
    await fieldRoutes.handle(
      { method: 'GET', headers: { host: 'localhost' } },
      rTs.res,
      '/api/v1/field/timesheets',
      new URL('http://localhost/api/v1/field/timesheets')
    )
    assert.equal(rTs.res.statusCode, 200)
    const tsSql = executedSql.find((q) => q.norm.includes('from timesheets t'))
    assert.ok(tsSql)
    assert.match(tsSql.norm, /pa\.company_id\s*=\s*t\.company_id/)
    assert.match(tsSql.norm, /\(pa\.project_id\s*=\s*\$\d+\s+and\s+t\.company_id\s*=\s*\$\d+\)/)
  })

  it('[SEC-H2] employee-docs upload requires admin/dev tenant role and verifies DB employee ownership', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-sec-h2-'))
    try {
      let currentCtx = { activeCompanyId: 'nkp', effectiveRole: 'user', invalidRequestedCompany: false }
      let mockEmpRows = [{ id: 10, home_company_id: 'nkp' }]

      const { sendJson } = makeMockRes()
      const routes = createEmployeeDocsRoutes({
        getDbPool: () => ({
          async query() {
            return { rows: mockEmpRows }
          },
        }),
        getR2Client: () => null,
        getS3: () => null,
        getR2ObjectBuffer: async () => null,
        r2BucketName: '',
        dataDir: tmpDir,
        requireIdentity: async () => ({ username: 'tester', role: 'admin' }),
        resolveRequestCompanyContext: async () => currentCtx,
        readRawBody: async () => Buffer.from('%PDF-1.7 valid-pdf'),
        sendJson,
      })

      // 1. User role -> 403
      const rUser = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rUser.res,
        '/api/employee-docs/10/upload',
        new URL('http://localhost/api/employee-docs/10/upload?fileName=Data.pdf')
      )
      assert.equal(rUser.res.statusCode, 403)
      assert.equal(rUser.res.body?.code, 'TENANT_ACCESS_DENIED')

      // 2. Admin role + missing employee -> 404
      currentCtx = { activeCompanyId: 'nkp', effectiveRole: 'admin', invalidRequestedCompany: false }
      mockEmpRows = []
      const rMissing = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rMissing.res,
        '/api/employee-docs/999/upload',
        new URL('http://localhost/api/employee-docs/999/upload?fileName=Data.pdf')
      )
      assert.equal(rMissing.res.statusCode, 404)

      // 3. Admin role in NKP uploading to PHL employee -> 403 TENANT_ACCESS_DENIED
      mockEmpRows = [{ id: 20, home_company_id: 'phl' }]
      const rForeign = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rForeign.res,
        '/api/employee-docs/20/upload',
        new URL('http://localhost/api/employee-docs/20/upload?fileName=Data.pdf')
      )
      assert.equal(rForeign.res.statusCode, 403)
      assert.equal(rForeign.res.body?.code, 'TENANT_ACCESS_DENIED')

      // 4. Admin role in NKP uploading to NKP employee or independent (null) -> 200
      for (const owner of ['nkp', null]) {
        mockEmpRows = [{ id: 10, home_company_id: owner }]
        const rOk = makeMockRes()
        await routes.handle(
          { method: 'PUT', headers: {} },
          rOk.res,
          '/api/employee-docs/10/upload',
          new URL('http://localhost/api/employee-docs/10/upload?fileName=Data.pdf')
        )
        assert.equal(rOk.res.statusCode, 200)
      }
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('[SEC-H3] POST & PUT /api/employees validate admin membership on requested body.homeCompanyId', async () => {
    const adminNkpCtx = {
      activeCompanyId: 'nkp',
      effectiveRole: 'admin',
      invalidRequestedCompany: false,
      memberships: [
        { companyId: 'nkp', effectiveRole: 'admin' },
        { companyId: 'phl', effectiveRole: 'user' },
      ],
    }

    let nextBody = {}
    const insertedRows = []
    const { sendJson } = makeMockRes()
    const routes = createEmployeesRoutes({
      getDbPool: () => ({
        async query(sql, params) {
          const norm = String(sql).toLowerCase()
          if (norm.includes('select id, home_company_id from employees where id = $1')) {
            return { rows: [{ id: 1, home_company_id: 'nkp' }] }
          }
          if (norm.includes('insert into employees')) {
            insertedRows.push(params)
            return { rows: [{ id: 101, kode_unik: params[0], nama: params[1], home_company_id: params[8], pool_scope: params[9], placeholders: {} }] }
          }
          return { rows: [] }
        },
      }),
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => adminNkpCtx,
      readRawBody: async () => Buffer.from(JSON.stringify(nextBody)),
      sendJson,
    })

    // 1. POST with unauthorized homeCompanyId='phl' -> 403 TENANT_ACCESS_DENIED
    nextBody = { nama: 'Ahli PHL Palsu', homeCompanyId: 'phl' }
    const rPostDenied = makeMockRes()
    await routes.handle({ method: 'POST', headers: {} }, rPostDenied.res, '/api/employees', new URL('http://localhost/api/employees'))
    assert.equal(rPostDenied.res.statusCode, 403)
    assert.equal(rPostDenied.res.body?.code, 'TENANT_ACCESS_DENIED')

    // 2. PUT with unauthorized homeCompanyId='phl' -> 403 TENANT_ACCESS_DENIED
    nextBody = { nama: 'Mutasi Paksa', homeCompanyId: 'phl' }
    const rPutDenied = makeMockRes()
    await routes.handle({ method: 'PUT', headers: {} }, rPutDenied.res, '/api/employees/1', new URL('http://localhost/api/employees/1'))
    assert.equal(rPutDenied.res.statusCode, 403)
    assert.equal(rPutDenied.res.body?.code, 'TENANT_ACCESS_DENIED')

    // 3. POST without homeCompanyId defaults to activeCompanyId ('nkp') -> 201
    nextBody = { nama: 'Ahli Sah NKP' }
    const rPostOk = makeMockRes()
    await routes.handle({ method: 'POST', headers: {} }, rPostOk.res, '/api/employees', new URL('http://localhost/api/employees'))
    assert.equal(rPostOk.res.statusCode, 201)
    assert.equal(insertedRows[0][8], 'nkp')
  })

  it('[SEC-H4] templates upload blocks X-Overwrite=true from non-admin X-Cv-Result=1 callers', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-sec-h4-'))
    try {
      const targetDir = path.join(tmpDir, 'nkp', 'CV', 'Budi', 'Umum')
      await fsp.mkdir(targetDir, { recursive: true })
      const originalBytes = Buffer.from('PK_ORIGINAL_TEMPLATE')
      const newZip = new PizZip()
      newZip.file('[Content_Types].xml', '<Types/>')
      newZip.file('word/document.xml', '<w:document/>')
      const validNewDocxBytes = newZip.generate({ type: 'nodebuffer' })
      await fsp.writeFile(path.join(targetDir, 'Doc.docx'), originalBytes)

      let currentRole = 'user'
      const { sendJson } = makeMockRes()
      const routes = createTemplatesRoutes({
        getR2Client: () => null,
        getS3: () => null,
        r2BucketName: '',
        templatesDir: tmpDir,
        distDir: tmpDir,
        requireIdentity: async () => ({ username: 'user_nkp', role: currentRole }),
        requireRole: async (_req, res) => {
          if (!['dev', 'admin'].includes(currentRole)) {
            sendJson(res, 403, { error: 'Forbidden' })
            return null
          }
          return { username: 'admin_nkp', role: currentRole }
        },
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          effectiveRole: currentRole,
          invalidRequestedCompany: false,
        }),
        readRawBody: async () => validNewDocxBytes,
        sendJson,
        sanitizeSegment: (v, fb = 'Default') => String(v || '').trim() || fb,
        resolveInsideDir: (base, ...segs) => path.resolve(base, ...segs),
        encodeBase64Url: (s) => Buffer.from(s).toString('base64url'),
        decodeBase64Url: (s) => Buffer.from(s, 'base64url').toString('utf8'),
        buildR2Key: (...p) => p.join('/'),
        r2KeyExists: async () => false,
        getR2ObjectBuffer: async () => null,
        scanTemplateTree: async () => [],
        scanTemplateTreeFromR2: async () => [],
        getCurrentTemplateTree: async () => [],
        getTemplateFileCached: async () => null,
        invalidateTemplateCaches: () => {},
        streamFileToResponse: () => {},
        pdfService: {},
      })

      // 1. Non-admin with X-Cv-Result=1 + X-Overwrite=true -> 403 TENANT_ACCESS_DENIED & original intact
      const rBypass = makeMockRes()
      await routes.handle(
        {
          method: 'POST',
          headers: {
            'x-jenis': 'CV',
            'x-folder': 'Budi/Umum',
            'x-cv-result': '1',
            'x-overwrite': 'true',
            'x-filename': 'Doc.docx',
          },
        },
        rBypass.res,
        '/api/templates/upload',
        new URL('http://localhost/api/templates/upload')
      )
      assert.equal(rBypass.res.statusCode, 403)
      assert.equal(rBypass.res.body?.code, 'TENANT_ACCESS_DENIED')
      assert.deepEqual(await fsp.readFile(path.join(targetDir, 'Doc.docx')), originalBytes)

      // 2. Non-admin without X-Overwrite -> 200 with auto-suffix Doc (2).docx
      const rNoOverwrite = makeMockRes()
      await routes.handle(
        {
          method: 'POST',
          headers: {
            'x-jenis': 'CV',
            'x-folder': 'Budi/Umum',
            'x-cv-result': '1',
            'x-filename': 'Doc.docx',
          },
        },
        rNoOverwrite.res,
        '/api/templates/upload',
        new URL('http://localhost/api/templates/upload')
      )
      assert.equal(rNoOverwrite.res.statusCode, 200)
      assert.equal(rNoOverwrite.res.body?.fileName, 'Doc (2).docx')
      assert.deepEqual(await fsp.readFile(path.join(targetDir, 'Doc.docx')), originalBytes)

      // 3. Admin with X-Cv-Result=1 + X-Overwrite=true -> 200 overwrite allowed
      currentRole = 'admin'
      const rAdmin = makeMockRes()
      await routes.handle(
        {
          method: 'POST',
          headers: {
            'x-jenis': 'CV',
            'x-folder': 'Budi/Umum',
            'x-cv-result': '1',
            'x-overwrite': 'true',
            'x-filename': 'Doc.docx',
          },
        },
        rAdmin.res,
        '/api/templates/upload',
        new URL('http://localhost/api/templates/upload')
      )
      assert.equal(rAdmin.res.statusCode, 200)
      assert.deepEqual(await fsp.readFile(path.join(targetDir, 'Doc.docx')), validNewDocxBytes)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('[SEC-H5 & SEC-H6] auth prevents TOTP rate-limit reset bypass and revokes all user sessions on password/2FA mutations', async () => {
    const loginFails = new Map()
    const sessions = new Map([
      ['tok_1', { username: 'alice', role: 'admin', clientType: 'web', namaLengkap: 'Alice' }],
      ['tok_2', { username: 'alice', role: 'admin', clientType: 'field', namaLengkap: 'Alice' }],
      ['other', { username: 'bob', role: 'user', clientType: 'web', namaLengkap: 'Bob' }],
    ])
    const revokedUsers = []
    let nextBody = {}
    let nextAccount = { username: 'alice', role: 'admin', namaLengkap: 'Alice', salt: 's', hash: 'h' }
    let totpAccepted = false
    const dbQueries = []

    const buildAuthRouter = ({ useRevokeFn = true } = {}) => {
      const { sendJson } = makeMockRes()
      return createAuthRoutes({
        getDbPool: () => ({
          async query(sql) {
            dbQueries.push(String(sql).replace(/\s+/g, ' ').trim().toLowerCase())
            return { rows: [nextAccount] }
          },
        }),
        requireIdentity: async () => ({ username: 'alice', role: 'admin' }),
        requireRole: async () => ({ username: 'alice', role: 'admin' }),
        requireSystemDevRole: async () => ({ username: 'dev_root', role: 'dev' }),
        resolveIdentity: async () => ({ username: 'alice', role: 'admin' }),
        resolveRequestCompanyContext: async () => ({ activeCompanyId: 'nkp', effectiveRole: 'admin' }),
        readRawBody: async () => Buffer.from(JSON.stringify(nextBody)),
        sendJson,
        getClientIp: () => '10.0.0.1',
        getBearerToken: () => 'tok_1',
        hashToken: (t) => t,
        sessions,
        onlineUsers: new Map(),
        loginFails,
        loginMaxFails: 3,
        loginLockMs: 60000,
        maxLoginFailEntries: 100,
        accountsFile: path.join(os.tmpdir(), 'unused-auth-acc.json'),
        validRoles: ['dev', 'admin', 'user'],
        minPasswordLength: 8,
        dummyAccount: {},
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async () => {},
        loadAccountsFile: async () => ({ accounts: { alice: nextAccount } }),
        getAccount: async () => nextAccount,
        listAccounts: async () => [],
        createAccount: async () => true,
        hashPassword: (p) => ({ hash: p, salt: 's2' }),
        verifyPassword: () => true,
        normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
        createSession: async () => 'new_sess',
        createFieldSession: async () => ({ token: 'new_field' }),
        setFieldRefreshCookie: () => {},
        clearFieldRefreshCookie: () => {},
        destroySession: async () => {},
        ...(useRevokeFn ? { revokeAllUserSessions: async (u) => revokedUsers.push(u) } : {}),
        getRoleAuthPolicy: async () => ({ totpPolicy: 'always', trustDays: 0 }),
        getUser2faRecord: async () => ({ enabled: true, totp_secret: 'SECRET' }),
        generateTotpSecret: () => 'SECRET',
        buildOtpAuthUri: () => 'otpauth://totp/alice',
        verifyTotpCode: () => totpAccepted,
        verifyAndConsumeTotpCode: async () => totpAccepted,
        isTrustedDeviceForUser: async () => false,
        registerTrustedDevice: async () => {},
        parseDeviceLabel: () => 'dev',
        listActiveCompanies: async () => [],
      })
    }

    const authRouter = buildAuthRouter({ useRevokeFn: true })

    // [SEC-H5] 1) Invalid TOTP increments fail count; empty totpCode MUST NOT clear it
    nextBody = { username: 'alice', password: 'pw', totpCode: '000000' }
    const rBadTotp1 = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rBadTotp1.res, '/api/auth/login')
    assert.equal(rBadTotp1.res.statusCode, 401)
    assert.equal(loginFails.get('10.0.0.1|alice')?.count, 1)

    nextBody = { username: 'alice', password: 'pw' }
    const rEmptyTotp = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rEmptyTotp.res, '/api/auth/login')
    assert.equal(rEmptyTotp.res.statusCode, 200)
    assert.equal(rEmptyTotp.res.body?.require2fa, true)
    assert.equal(loginFails.get('10.0.0.1|alice')?.count, 1)

    // 2) Exhaust loginMaxFails=3 with bad TOTP -> 4th attempt returns 429
    nextBody = { username: 'alice', password: 'pw', totpCode: '000001' }
    await authRouter.handle({ method: 'POST', headers: {} }, makeMockRes().res, '/api/auth/login')
    await authRouter.handle({ method: 'POST', headers: {} }, makeMockRes().res, '/api/auth/login')
    const rLocked = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rLocked.res, '/api/auth/login')
    assert.equal(rLocked.res.statusCode, 429)

    // 3) Valid TOTP resets fail counter
    loginFails.clear()
    loginFails.set('10.0.0.1|alice', { count: 2, until: 0 })
    totpAccepted = true
    nextBody = { username: 'alice', password: 'pw', totpCode: '123456' }
    const rLoginOk = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rLoginOk.res, '/api/auth/login')
    assert.equal(rLoginOk.res.statusCode, 200)
    assert.equal(rLoginOk.res.body?.ok, true)
    assert.equal(loginFails.has('10.0.0.1|alice'), false)

    // [SEC-H6] 4) Password change, 2FA disable, and admin reset-2fa all invoke revokeAllUserSessions
    nextBody = { namaLengkap: 'Alice', currentPassword: 'pw', newPassword: 'newpassword123' }
    const rPwChange = makeMockRes()
    await authRouter.handle({ method: 'PUT', headers: {} }, rPwChange.res, '/api/profile')
    assert.equal(rPwChange.res.statusCode, 200)

    nextBody = { currentPassword: 'newpassword123' }
    const rDisable2fa = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rDisable2fa.res, '/api/profile/2fa/disable')
    assert.equal(rDisable2fa.res.statusCode, 200)

    nextBody = {}
    const rReset2fa = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rReset2fa.res, '/api/auth/users/alice/reset-2fa')
    assert.equal(rReset2fa.res.statusCode, 200)
    assert.deepEqual(revokedUsers, ['alice', 'alice', 'alice'])

    // [SEC-H6 fallback] Omitting revokeAllUserSessions safely deletes alice's sessions in memory + DB
    const fallbackRouter = buildAuthRouter({ useRevokeFn: false })
    nextBody = { currentPassword: 'newpassword123' }
    const rFallback = makeMockRes()
    await fallbackRouter.handle({ method: 'POST', headers: {} }, rFallback.res, '/api/profile/2fa/disable')
    assert.equal(rFallback.res.statusCode, 200)
    assert.equal(sessions.has('tok_1'), false)
    assert.equal(sessions.has('tok_2'), false)
    assert.equal(sessions.has('other'), true)
    assert.ok(dbQueries.some((q) => q.includes('delete from sessions where lower(username) = lower($1)')))
  })

  it('[SEC-H7] archive enforces active tenant membership even for document authors with no nkp fallback', async () => {
    // 1. Unit guard denies author whose active memberships exclude docCompanyId, and denies empty docCompanyId
    assert.equal(
      canAccessArchiveDocument({
        isAuthor: true,
        docCompanyId: 'phl',
        accessibleCompanyIds: ['nkp'],
      }),
      false
    )
    assert.equal(
      canAccessArchiveDocument({
        isAuthor: true,
        docCompanyId: '',
        accessibleCompanyIds: ['nkp'],
      }),
      false
    )
    assert.equal(
      canAccessArchiveDocument({
        isAuthor: false,
        docCompanyId: 'nkp',
        accessibleCompanyIds: ['nkp'],
      }),
      true
    )

    // 2. HTTP route denies author losing PHL membership on GET /api/archive/:id and PATCH /api/archive/requests/:reqId
    let nextBody = { status: 'approved' }
    const { sendJson } = makeMockRes()
    const routes = createArchiveRoutes({
      getDbPool: () => ({
        async query(sql) {
          const norm = String(sql).toLowerCase()
          if (norm.includes('from archive_documents where id = $1')) {
            return {
              rows: [
                {
                  id: 'doc-1',
                  author_username: 'former_phl_author',
                  company_id: 'phl',
                  r2_key: 'Archive/phl/Former/Contract.pdf',
                  file_name: 'Contract.pdf',
                },
              ],
            }
          }
          if (norm.includes('from archive_requests r')) {
            return {
              rows: [{ id: 'req-1', document_id: 'doc-1', author_username: 'former_phl_author', company_id: 'phl' }],
            }
          }
          return { rows: [] }
        },
      }),
      getR2Client: () => null,
      getS3: () => null,
      getR2ObjectBuffer: async () => null,
      getPdfEngine: () => null,
      convertDocxBufferToPdfBuffer: async () => null,
      getCachedPdfByAlias: async () => null,
      invalidateCacheAlias: () => {},
      r2BucketName: '',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'former_phl_author', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        accessibleCompanyIds: ['nkp'],
        memberships: [{ companyId: 'nkp', effectiveRole: 'user' }],
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from(JSON.stringify(nextBody)),
      sendJson,
    })

    const rGetDoc = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rGetDoc.res,
      '/api/archive/doc-1',
      new URL('http://localhost/api/archive/doc-1')
    )
    assert.equal(rGetDoc.res.statusCode, 403)
    assert.equal(rGetDoc.res.body?.code, 'TENANT_ACCESS_DENIED')

    const rPatchReq = makeMockRes()
    await routes.handle(
      { method: 'PATCH', headers: {} },
      rPatchReq.res,
      '/api/archive/requests/req-1',
      new URL('http://localhost/api/archive/requests/req-1')
    )
    assert.equal(rPatchReq.res.statusCode, 403)
    assert.equal(rPatchReq.res.body?.code, 'TENANT_ACCESS_DENIED')
  })
})
