// Gate AUD-4A Security, Session Scope, Hybrid Tenant Storage & Audit Trail Regression Tests
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import PizZip from 'pizzip'
import {
  normalizeSessionScope,
  isEndpointAllowedForSessionScope,
  parseScopedStorageKey,
  canAccessTenantStorageKey,
} from '../server/security.mjs'
import {
  resolveRequestCorrelationId,
  sanitizeDataPlaneAuditMeta,
  createDataPlaneAuditStore,
} from '../server/dataPlaneAudit.mjs'
import { createAuthRoutes } from '../server/routes/auth.mjs'
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'
import { createEmployeesRoutes } from '../server/routes/employees.mjs'
import { createAiRoutes } from '../server/routes/ai.mjs'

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

function buildValidDocxBuffer() {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file('word/document.xml', '<w:document/>')
  return zip.generate({ type: 'nodebuffer' })
}

const VALID_PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])

describe('Gate AUD-4A — Session Scope, Hybrid Tenant Storage, Audit Trail & Hygiene', () => {
  it('[SEC-H5 / OOD-AUTH-2FA-SETUP] requires2faSetup issues scope=2fa_setup_only, blocks other routes with 403, and upgrades to full after 2FA verify', async () => {
    assert.equal(normalizeSessionScope('2fa_setup_only'), '2fa_setup_only')
    assert.equal(normalizeSessionScope('anything-else'), 'full')
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'POST', '/api/profile/2fa/setup'), true)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'POST', '/api/profile/2fa/verify'), true)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'POST', '/api/auth/logout'), true)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'POST', '/api/v1/field/auth/logout'), true)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'GET', '/api/profile'), false)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'GET', '/api/employees'), false)
    assert.equal(isEndpointAllowedForSessionScope('2fa_setup_only', 'POST', '/api/profile/2fa/disable'), false)

    const sessions = new Map()
    const prevEncKey = process.env.SIDANDI_ENCRYPTION_KEY
    process.env.SIDANDI_ENCRYPTION_KEY = 'test-enc-key-aud4a'
    try {
    const loginFails = new Map()
    const onlineUsers = new Map()
    const auditEvents = []
    let totpEnabled = false
    let totpSecret = ''
    let fieldSessionCalled = false
    let refreshCleared = false
    let nextBody = {}

    const { sendJson } = makeMockRes()
    const makeToken = () => `tok_${Math.random().toString(36).slice(2)}`
    const hashTok = (t) => `h:${t}`

    const requireIdentity = async (req, res) => {
      const auth = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim()
      const sess = auth ? sessions.get(hashTok(auth)) : null
      if (!sess) {
        sendJson(res, 401, { error: 'Unauthorized' })
        return null
      }
      const reqPath = new URL(req.url || '/', 'http://localhost').pathname
      if (
        sess.scope === '2fa_setup_only' &&
        !isEndpointAllowedForSessionScope(sess.scope, req.method, reqPath)
      ) {
        sendJson(res, 403, { ok: false, code: 'TWO_FA_SETUP_REQUIRED', error: 'Setup 2FA wajib.' })
        return null
      }
      return { username: sess.username, role: sess.role, scope: sess.scope, token: auth }
    }

    const dbQueries = []
    const authRouter = createAuthRoutes({
      getDbPool: () => ({
        async query(sql, params = []) {
          dbQueries.push({ sql: String(sql), params })
          const s = String(sql).toLowerCase()
          if (s.includes('insert into user_2fa')) {
            totpSecret = params[1]
            totpEnabled = false
            return { rows: [] }
          }
          if (s.includes('update user_2fa set enabled = true')) {
            totpEnabled = true
            return { rows: [] }
          }
          if (s.includes('select username, role, nama_lengkap')) {
            return { rows: [{ username: 'alice', role: 'admin', nama_lengkap: 'Alice', created_at: null }] }
          }
          return { rows: [] }
        },
      }),
      requireIdentity,
      requireRole: requireIdentity,
      resolveIdentity: async () => null,
      resolveRequestCompanyContext: async () => ({ activeCompanyId: 'nkp', invalidRequestedCompany: false }),
      readRawBody: async () => Buffer.from(JSON.stringify(nextBody)),
      sendJson,
      getClientIp: () => '10.0.0.5',
      getBearerToken: (req) => String(req.headers?.authorization || '').replace(/^Bearer\s+/i, ''),
      hashToken: hashTok,
      sessions,
      onlineUsers,
      loginFails,
      loginMaxFails: 5,
      loginLockMs: 60000,
      maxLoginFailEntries: 100,
      accountsFile: path.join(os.tmpdir(), 'unused.json'),
      validRoles: ['dev', 'admin', 'user'],
      minPasswordLength: 8,
      dummyAccount: { salt: 's', hash: 'h' },
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      loadAccountsFile: async () => ({}),
      getAccount: async (u) => (u === 'alice' ? { username: 'alice', role: 'admin', namaLengkap: 'Alice' } : null),
      listAccounts: async () => [],
      createAccount: async () => false,
      hashPassword: () => ({ salt: 's', hash: 'h' }),
      verifyPassword: (pw) => pw === 'correctpw',
      normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
      createSession: async (username, account, clientType, { scope = 'full' } = {}) => {
        const tok = makeToken()
        sessions.set(hashTok(tok), { username, role: account.role, clientType, scope })
        return tok
      },
      upgradeSessionScopeToFull: async (token) => {
        const sess = sessions.get(hashTok(token))
        if (sess) sess.scope = 'full'
      },
      createFieldSession: async () => {
        fieldSessionCalled = true
        return { token: 'field_full', refreshToken: 'rf', accessExpiresAt: Date.now() + 60000, refreshMaxAgeSec: 60 }
      },
      clearFieldRefreshCookie: () => {
        refreshCleared = true
      },
      destroySession: async () => {},
      getRoleAuthPolicy: async () => ({ totpPolicy: 'always', trustDays: 30 }),
      getUser2faRecord: async () => (totpSecret ? { username: 'alice', totp_secret: totpSecret, enabled: totpEnabled } : null),
      generateTotpSecret: () => 'JBSWY3DPEHPK3PXP',
      buildOtpAuthUri: (u, s) => `otpauth://totp/${u}?secret=${s}`,
      verifyTotpCode: () => false,
      verifyAndConsumeTotpCode: async (_u, _s, code) => {
        if (code === '123456') {
          totpEnabled = true
          return true
        }
        return false
      },
      isTrustedDeviceForUser: async () => false,
      parseDeviceLabel: () => 'Chrome',
      recordDataPlaneAudit: async (req, entry) => {
        auditEvents.push({ req, entry })
      },
    })

    // 1. Field login while 2FA not yet enrolled -> limited token, NO refresh cookie/createFieldSession
    nextBody = { username: 'alice', password: 'correctpw', clientType: 'field' }
    const rFieldSetup = makeMockRes()
    await authRouter.handle({ method: 'POST', headers: {} }, rFieldSetup.res, '/api/auth/login')
    assert.equal(rFieldSetup.res.statusCode, 200)
    assert.equal(rFieldSetup.res.body.requires2faSetup, true)
    assert.equal(rFieldSetup.res.body.scope, '2fa_setup_only')
    assert.equal(fieldSessionCalled, false)
    assert.equal(refreshCleared, true)

    const setupTok = rFieldSetup.res.body.token
    assert.ok(setupTok)

    // 2. Non-2FA route (/api/profile GET) blocked with 403 TWO_FA_SETUP_REQUIRED
    const rBlockedProfile = makeMockRes()
    await authRouter.handle(
      { method: 'GET', url: '/api/profile', headers: { authorization: `Bearer ${setupTok}` } },
      rBlockedProfile.res,
      '/api/profile'
    )
    assert.equal(rBlockedProfile.res.statusCode, 403)
    assert.equal(rBlockedProfile.res.body.code, 'TWO_FA_SETUP_REQUIRED')

    // 3. Allowed: POST /api/profile/2fa/setup
    nextBody = {}
    const r2faStart = makeMockRes()
    await authRouter.handle(
      { method: 'POST', url: '/api/profile/2fa/setup', headers: { authorization: `Bearer ${setupTok}` } },
      r2faStart.res,
      '/api/profile/2fa/setup'
    )
    assert.equal(r2faStart.res.statusCode, 200)
    assert.equal(r2faStart.res.body.secret, 'JBSWY3DPEHPK3PXP')

    // 4. Allowed: POST /api/profile/2fa/verify upgrades token scope to 'full'
    nextBody = { code: '123456' }
    const r2faVerify = makeMockRes()
    await authRouter.handle(
      { method: 'POST', url: '/api/profile/2fa/verify', headers: { authorization: `Bearer ${setupTok}` } },
      r2faVerify.res,
      '/api/profile/2fa/verify'
    )
    assert.equal(r2faVerify.res.statusCode, 200)
    assert.equal(r2faVerify.res.body.scope, 'full')

    // 5. Same token can now access GET /api/profile (200)
    const rUnlockedProfile = makeMockRes()
    await authRouter.handle(
      { method: 'GET', url: '/api/profile', headers: { authorization: `Bearer ${setupTok}` } },
      rUnlockedProfile.res,
      '/api/profile'
    )
    assert.equal(rUnlockedProfile.res.statusCode, 200)
    assert.ok(auditEvents.some((e) => e.entry.action === 'auth.login.success' && e.entry.meta?.scope === '2fa_setup_only'))
    assert.ok(auditEvents.some((e) => e.entry.action === 'auth.2fa.enabled' && e.entry.meta?.scopeUpgradedTo === 'full'))
    } finally {
      if (prevEncKey === undefined) delete process.env.SIDANDI_ENCRYPTION_KEY
      else process.env.SIDANDI_ENCRYPTION_KEY = prevEncKey
    }
  })

  it('[SEC-H4 / OOD-TENANT-STORAGE Hybrid Option A] enforces tenant-scoped Templates & TTD for 1-company vs multi-company accounts', async () => {
    // Pure guard assertions
    const parsedNkp = parseScopedStorageKey('templates/nkp/CV/Doc.docx', 'templates/', ['nkp', 'phl'])
    assert.deepEqual(parsedNkp, {
      ok: true,
      isLegacy: false,
      companyId: 'nkp',
      restAfterCompany: 'CV/Doc.docx',
      parts: ['nkp', 'CV', 'Doc.docx'],
    })
    const parsedLegacy = parseScopedStorageKey('templates/CV/Legacy.docx', 'templates/', ['nkp', 'phl'])
    assert.equal(parsedLegacy.isLegacy, true)
    assert.equal(parsedLegacy.companyId, null)

    assert.equal(
      canAccessTenantStorageKey({
        key: 'templates/phl/CV/Doc.docx',
        rootPrefix: 'templates/',
        accessibleCompanyIds: ['nkp'],
        knownCompanyIds: ['nkp', 'phl'],
      }).allowed,
      false
    )
    assert.equal(
      canAccessTenantStorageKey({
        key: 'templates/CV/Legacy.docx',
        rootPrefix: 'templates/',
        accessibleCompanyIds: ['nkp'],
        knownCompanyIds: ['nkp', 'phl'],
      }).allowed,
      false
    )
    assert.equal(
      canAccessTenantStorageKey({
        key: 'templates/CV/Legacy.docx',
        rootPrefix: 'templates/',
        accessibleCompanyIds: ['nkp', 'phl'],
        knownCompanyIds: ['nkp', 'phl'],
      }).allowed,
      true
    )

    // Route-level HTTP checks (local templates & TTD directories)
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-aud4a-tpl-'))
    const templatesDir = path.join(tmpRoot, 'templates')
    const ttdDir = path.join(tmpRoot, 'ttd')
    const validDocx = buildValidDocxBuffer()

    try {
      await fsp.mkdir(path.join(templatesDir, 'nkp', 'Surat', 'Umum'), { recursive: true })
      await fsp.mkdir(path.join(templatesDir, 'phl', 'Surat', 'Umum'), { recursive: true })
      await fsp.mkdir(path.join(templatesDir, 'Surat', 'LegacyFolder'), { recursive: true })
      await fsp.writeFile(path.join(templatesDir, 'nkp', 'Surat', 'Umum', 'NKP_Only.docx'), validDocx)
      await fsp.writeFile(path.join(templatesDir, 'phl', 'Surat', 'Umum', 'PHL_Only.docx'), validDocx)
      await fsp.writeFile(path.join(templatesDir, 'Surat', 'LegacyFolder', 'Shared_Legacy.docx'), validDocx)

      await fsp.mkdir(path.join(ttdDir, 'nkp', 'Andi'), { recursive: true })
      await fsp.mkdir(path.join(ttdDir, 'phl', 'Budi'), { recursive: true })
      await fsp.mkdir(path.join(ttdDir, 'LegacyTTD'), { recursive: true })
      await fsp.writeFile(path.join(ttdDir, 'nkp', 'Andi', 'Andi.png'), VALID_PNG_BUF)
      await fsp.writeFile(path.join(ttdDir, 'phl', 'Budi', 'Budi.png'), VALID_PNG_BUF)
      await fsp.writeFile(path.join(ttdDir, 'LegacyTTD', 'LegacyTTD.png'), VALID_PNG_BUF)

      let activeMode = 'nkp_only'
      const getCtx = () =>
        activeMode === 'nkp_only'
          ? {
              activeCompanyId: 'nkp',
              accessibleCompanyIds: ['nkp'],
              effectiveRole: 'admin',
              memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
              invalidRequestedCompany: false,
            }
          : {
              activeCompanyId: 'nkp',
              accessibleCompanyIds: ['nkp', 'phl'],
              effectiveRole: 'admin',
              memberships: [
                { companyId: 'nkp', effectiveRole: 'admin' },
                { companyId: 'phl', effectiveRole: 'admin' },
              ],
              invalidRequestedCompany: false,
            }

      const { sendJson } = makeMockRes()
      const encodeB64 = (s) => Buffer.from(s, 'utf8').toString('base64url')
      const decodeB64 = (s) => Buffer.from(String(s || ''), 'base64url').toString('utf8')
      const resolveInside = (base, ...segs) => {
        const rb = path.resolve(base)
        const tgt = path.resolve(rb, ...segs)
        return tgt.startsWith(rb + path.sep) ? tgt : null
      }

      const routes = createTemplatesRoutes({
        getR2Client: () => null,
        getS3: () => null,
        r2BucketName: '',
        templatesDir,
        distDir: tmpRoot,
        requireIdentity: async () => ({ username: activeMode, role: 'admin' }),
        requireRole: async () => ({ username: activeMode, role: 'admin' }),
        resolveRequestCompanyContext: async () => getCtx(),
        listActiveCompanies: async () => [{ id: 'nkp' }, { id: 'phl' }],
        readRawBody: async () => VALID_PNG_BUF,
        sendJson,
        sanitizeTtdNameServer: (raw) => String(raw || '').trim(),
        buildTtdKey: (name, cid = '') => (cid ? `TTD/${cid}/${name}/${name}.png` : `TTD/${name}/${name}.png`),
        listTtdItems: async ({ accessibleCompanyIds, knownCompanyIds, allowLegacy }) => {
          const out = []
          for (const key of ['TTD/nkp/Andi/Andi.png', 'TTD/phl/Budi/Budi.png', 'TTD/LegacyTTD/LegacyTTD.png']) {
            const access = canAccessTenantStorageKey({
              key,
              rootPrefix: 'TTD/',
              accessibleCompanyIds,
              knownCompanyIds,
              allowLegacyForMultiCompany: allowLegacy,
            })
            if (access.allowed) out.push({ name: key, key })
          }
          return out
        },
        saveTtdBuffer: async () => {},
        getTtdBufferByKey: async (key) => {
          const p = resolveInside(ttdDir, ...key.slice(4).split('/'))
          return p && fs.existsSync(p) ? await fsp.readFile(p) : null
        },
        sanitizeSegment: (v, fb = 'Default') => String(v || '').trim() || fb,
        resolveInsideDir: resolveInside,
        encodeBase64Url: encodeB64,
        decodeBase64Url: decodeB64,
        buildR2Key: (j, f, fn, cid = '') => (cid ? `templates/${cid}/${j}/${f}/${fn}` : `templates/${j}/${f}/${fn}`),
        r2KeyExists: async () => false,
        getR2ObjectBuffer: async () => null,
        scanTemplateTree: async () => ({}),
        scanTemplateTreeFromR2: async () => ({}),
        getCurrentTemplateTree: async ({ accessibleCompanyIds }) => ({ scopedTo: accessibleCompanyIds }),
        getTemplateFileCached: async () => null,
        invalidateTemplateCaches: () => {},
        streamFileToResponse: (filePath, res) => res.end(fs.readFileSync(filePath)),
        pdfService: {},
      })

      // 1. Single-company (nkp_only): allowed nkp, denied phl, denied legacy
      activeMode = 'nkp_only'
      const rTtdListSingle = makeMockRes()
      await routes.handle({ method: 'GET', headers: {} }, rTtdListSingle.res, '/api/ttd/list', new URL('http://localhost/api/ttd/list'))
      assert.deepEqual(
        rTtdListSingle.res.body.items.map((x) => x.key),
        ['TTD/nkp/Andi/Andi.png']
      )

      for (const blockedId of ['phl/Surat/Umum/PHL_Only.docx', 'Surat/LegacyFolder/Shared_Legacy.docx']) {
        const rFile = makeMockRes()
        await routes.handle(
          { method: 'GET', headers: {} },
          rFile.res,
          '/api/templates/file',
          new URL(`http://localhost/api/templates/file?id=${encodeB64(blockedId)}`)
        )
        assert.equal(rFile.res.statusCode, 403)
        assert.equal(rFile.res.body?.code, 'TENANT_ACCESS_DENIED')
      }

      const rTtdForeign = makeMockRes()
      await routes.handle(
        { method: 'GET', headers: {} },
        rTtdForeign.res,
        '/api/ttd/file',
        new URL(`http://localhost/api/ttd/file?key=${encodeURIComponent('TTD/phl/Budi/Budi.png')}`)
      )
      assert.equal(rTtdForeign.res.statusCode, 403)

      // TTD upload rejects targeting another company key (?key=TTD/phl/...) for NKP-only admin
      const rTtdForeignUpload = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rTtdForeignUpload.res,
        '/api/ttd/upload',
        new URL(`http://localhost/api/ttd/upload?name=Budi&key=${encodeURIComponent('TTD/phl/Budi/Budi.png')}`)
      )
      assert.equal(rTtdForeignUpload.res.statusCode, 403)

      // 1b. Direct GET/HEAD /templates/*.docx route enforces identical Hybrid tenant & legacy rules
      for (const blockedTplPath of ['/templates/phl/Surat/Umum/PHL_Only.docx', '/templates/Surat/LegacyFolder/Shared_Legacy.docx']) {
        const rDirectBlock = makeMockRes()
        await routes.handle(
          { method: 'GET', headers: {} },
          rDirectBlock.res,
          blockedTplPath,
          new URL(`http://localhost${blockedTplPath}`)
        )
        assert.equal(rDirectBlock.res.statusCode, 403)
        assert.equal(rDirectBlock.res.body?.code, 'TENANT_ACCESS_DENIED')
      }
      const rDirectOwn = makeMockRes()
      await routes.handle(
        { method: 'GET', headers: {} },
        rDirectOwn.res,
        '/templates/nkp/Surat/Umum/NKP_Only.docx',
        new URL('http://localhost/templates/nkp/Surat/Umum/NKP_Only.docx')
      )
      assert.equal(rDirectOwn.res.statusCode, 200)

      // 2. Dual-company (nkp + phl): allowed across nkp, phl, AND legacy keys (both /api/templates/file and /templates/*.docx)
      activeMode = 'dual_nkp_phl'
      const rTtdListDual = makeMockRes()
      await routes.handle({ method: 'GET', headers: {} }, rTtdListDual.res, '/api/ttd/list', new URL('http://localhost/api/ttd/list'))
      assert.equal(rTtdListDual.res.body.items.length, 3)

      for (const allowedId of [
        'nkp/Surat/Umum/NKP_Only.docx',
        'phl/Surat/Umum/PHL_Only.docx',
        'Surat/LegacyFolder/Shared_Legacy.docx',
      ]) {
        const rFile = makeMockRes()
        await routes.handle(
          { method: 'GET', headers: {} },
          rFile.res,
          '/api/templates/file',
          new URL(`http://localhost/api/templates/file?id=${encodeB64(allowedId)}`)
        )
        assert.equal(rFile.res.statusCode, 200)

        const rDirect = makeMockRes()
        await routes.handle(
          { method: 'HEAD', headers: {} },
          rDirect.res,
          `/templates/${allowedId}`,
          new URL(`http://localhost/templates/${allowedId}`)
        )
        assert.equal(rDirect.res.statusCode, 200)
      }
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('[SEC-M1] resolveRequestCorrelationId & createDataPlaneAuditStore persist non-PII audit events in JSONL / DB', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-aud4a-audit-'))
    try {
      const corrValid = resolveRequestCorrelationId({ headers: { 'x-correlation-id': 'corr-trace-123456' } })
      assert.equal(corrValid, 'corr-trace-123456')

      const corrInvalid = resolveRequestCorrelationId({ headers: { 'x-correlation-id': '<script>bad' } })
      assert.match(corrInvalid, /^[0-9a-f-]{36}$/i)

      const cleanMeta = sanitizeDataPlaneAuditMeta({
        targetRole: 'admin',
        password: 'SecretPassword!',
        totpCode: '123456',
        nik: '3201010101010001',
        companies: ['nkp:admin', 'kso3:user'],
      })
      assert.deepEqual(cleanMeta, {
        targetRole: 'admin',
        companies: ['nkp:admin', 'kso3:user'],
      })

      const store = createDataPlaneAuditStore({
        dataDir: tmpDir,
        getClientIp: () => '192.168.10.22',
      })
      const req = { correlationId: corrValid, headers: {} }
      const rec = await store.record(req, {
        actor: 'dev_user',
        actorRole: 'dev',
        action: 'auth.company_access.updated',
        target: 'budi',
        companyId: 'kso3',
        outcome: 'success',
        meta: { companies: ['kso3:admin'], password: 'leaked' },
      })
      assert.equal(rec.ok, true)
      assert.equal(rec.correlationId, corrValid)

      const rows = await store.list({ companyId: 'kso3', correlationId: corrValid })
      assert.equal(rows.length, 1)
      assert.equal(rows[0].actor, 'dev_user')
      assert.equal(rows[0].meta.password, undefined)
      assert.ok(rows[0].ipHash.length > 0)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('[SEC-M2, SEC-M3, SEC-M4, SEC-M8] removes dev biometric bypass, removes default/system fallbacks, validates dynamic companies, and enforces CSRF on field logout', async () => {
    // 1. [SEC-M2 & SEC-M4 & SEC-M8] Field routes: biometric reset without dev bypass, dynamic 3rd company 'kso3', logout CSRF/Fetch-Site
    let userCtxState = {
      username: 'dev_global',
      globalRole: 'dev',
      employeeId: 99,
      adminCompanyIds: [],
      accessibleCompanyIds: [],
      companyRoles: {},
    }
    const mockDb = {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        if (s.includes('from accounts a')) {
          return {
            rows: [
              {
                username: userCtxState.username,
                role: userCtxState.globalRole,
                nama_lengkap: userCtxState.username,
                employee_id: userCtxState.employeeId,
              },
            ],
          }
        }
        if (s.includes('from account_companies')) {
          return {
            rows: Object.entries(userCtxState.companyRoles).map(([cid, role]) => ({
              company_id: cid,
              role,
              provenance_status: 'verified_explicit',
              code: cid.toUpperCase(),
              name: cid,
            })),
          }
        }
        if (s.includes('select id, home_company_id from employees where id = $1')) {
          return {
            rows: [{ id: Number(params[0]), home_company_id: Number(params[0]) === 55 ? null : 'phl' }],
          }
        }
        if (s.includes('from project_assignments') && s.includes('status = \'active\'')) {
          return { rows: [] }
        }
        return { rows: [] }
      },
    }

    const { sendJson } = makeMockRes()
    let rawFieldBody = Buffer.from('{}')
    let destroyedRt = ''
    const fieldAuditEvents = []
    const fieldRoutes = createFieldRoutes({
      getDbPool: () => mockDb,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => ({}),
      localFieldMediaDir: os.tmpdir(),
      allowedOrigins: ['https://app.sidandi.id'],
      requireIdentity: async () => ({ username: userCtxState.username, role: userCtxState.globalRole }),
      resolveIdentity: async () => null,
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: userCtxState.accessibleCompanyIds[0] || '',
        accessibleCompanyIds: userCtxState.accessibleCompanyIds,
        memberships: Object.entries(userCtxState.companyRoles).map(([companyId, role]) => ({
          companyId,
          baseRole: role,
          effectiveRole: role,
        })),
        invalidRequestedCompany: false,
      }),
      listActiveCompanies: async () => [{ id: 'nkp' }, { id: 'phl' }, { id: 'kso3' }],
      recordDataPlaneAudit: async (_req, entry) => {
        fieldAuditEvents.push(entry)
      },
      readRawBody: async () => rawFieldBody,
      sendJson,
      rotateFieldRefreshSession: async () => null,
      destroyFieldSessionByRefreshToken: async (rt) => {
        destroyedRt = rt
      },
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
    })

    // SEC-M8: Field logout rejects missing CSRF header & disallowed Sec-Fetch-Site / Origin
    for (const badHeaders of [
      { cookie: 'sidandi_field_rt=rf_1' },
      { cookie: 'sidandi_field_rt=rf_1', 'x-requested-with': 'SiDANDI-Field', 'sec-fetch-site': 'cross-site' },
      {
        cookie: 'sidandi_field_rt=rf_1',
        'x-requested-with': 'SiDANDI-Field',
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      },
    ]) {
      const rBadLogout = makeMockRes()
      await fieldRoutes.handle(
        { method: 'POST', headers: badHeaders },
        rBadLogout.res,
        '/api/v1/field/auth/logout',
        new URL('http://localhost/api/v1/field/auth/logout')
      )
      assert.equal(rBadLogout.res.statusCode, 403)
      assert.equal(destroyedRt, '')
    }

    const rOkLogout = makeMockRes()
    await fieldRoutes.handle(
      {
        method: 'POST',
        headers: {
          cookie: 'sidandi_field_rt=rf_1',
          'x-requested-with': 'SiDANDI-Field',
          origin: 'https://app.sidandi.id',
          'sec-fetch-site': 'same-origin',
        },
      },
      rOkLogout.res,
      '/api/v1/field/auth/logout',
      new URL('http://localhost/api/v1/field/auth/logout')
    )
    assert.equal(rOkLogout.res.statusCode, 200)
    assert.equal(destroyedRt, 'rf_1')
    assert.ok(fieldAuditEvents.some((e) => e.action === 'auth.field.logout' && e.outcome === 'success'))

    // Verify AI chat forwards tenant scopeOpts into getCurrentTemplateTree
    const aiTreeCalls = []
    const origAiFetch = globalThis.fetch
    const prevAiProv = process.env.AI_PROVIDER
    try {
      process.env.AI_PROVIDER = 'ollama'
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ message: { content: JSON.stringify({ reply: 'ok', action: { type: 'NONE' } }) } }), { status: 200 })
      const aiScopedRouter = createAiRoutes({
        aiUsageFile: path.join(os.tmpdir(), `sidandi-aud4a-ai-scope-${Date.now()}.json`),
        ensureDataDir: async () => {},
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async () => {},
        normalizeRole: (r) => String(r || 'user').toLowerCase(),
        normalizeUsername: (u) => String(u || 'user').toLowerCase(),
        getAllowedPagesForRole: () => ['dokumen'],
        getCurrentTemplateTree: async (opts) => {
          aiTreeCalls.push(opts)
          return {}
        },
        requireIdentity: async () => ({ username: 'nkp_staff', role: 'user' }),
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          accessibleCompanyIds: ['nkp'],
          effectiveRole: 'user',
          invalidRequestedCompany: false,
        }),
        listActiveCompanies: async () => [{ id: 'nkp' }, { id: 'phl' }],
        hasSystemDevAccess: () => false,
        readRawBody: async () => Buffer.from(JSON.stringify({ messages: [{ role: 'user', text: 'buat dokumen surat' }] })),
        sendJson,
      })
      const rAi = makeMockRes()
      await aiScopedRouter.handle({ method: 'POST', headers: {} }, rAi.res, '/api/ai/chat', new URL('http://localhost/api/ai/chat'))
      assert.equal(rAi.res.statusCode, 200)
      assert.deepEqual(aiTreeCalls[0], {
        accessibleCompanyIds: ['nkp'],
        activeCompanyId: 'nkp',
        knownCompanyIds: ['nkp', 'phl'],
        allowLegacy: false,
      })
    } finally {
      globalThis.fetch = origAiFetch
      if (prevAiProv === undefined) delete process.env.AI_PROVIDER
      else process.env.AI_PROVIDER = prevAiProv
    }

    // SEC-M2: Global DEV without admin tenant membership cannot reset another employee's biometrics
    const rDevBioReset = makeMockRes()
    await fieldRoutes.handle(
      { method: 'DELETE', headers: {} },
      rDevBioReset.res,
      '/api/v1/field/biometric/reset',
      new URL('http://localhost/api/v1/field/biometric/reset?employeeId=12')
    )
    assert.equal(rDevBioReset.res.statusCode, 403)

    // SEC-M2: NKP admin cannot reset independent employee (#55) who has zero active assignment in NKP
    userCtxState = {
      username: 'admin_nkp',
      globalRole: 'admin',
      employeeId: 10,
      adminCompanyIds: ['nkp'],
      accessibleCompanyIds: ['nkp'],
      companyRoles: { nkp: 'admin' },
    }
    const rIndBioReset = makeMockRes()
    await fieldRoutes.handle(
      { method: 'DELETE', headers: {} },
      rIndBioReset.res,
      '/api/v1/field/biometric/reset',
      new URL('http://localhost/api/v1/field/biometric/reset?employeeId=55')
    )
    assert.equal(rIndBioReset.res.statusCode, 403)

    // SEC-M4: Field assignment validates dynamically against listActiveCompanies (accepts 'kso3' -> passes company check to admin check / project check)
    userCtxState = {
      username: 'admin_kso3',
      globalRole: 'admin',
      employeeId: 11,
      adminCompanyIds: ['kso3'],
      accessibleCompanyIds: ['kso3'],
      companyRoles: { kso3: 'admin' },
    }
    rawFieldBody = Buffer.from(JSON.stringify({ companyId: 'invalid_co', projectId: 1, employeeId: 2, endDate: '2026-12-31' }))
    const rUnknownCoAssign = makeMockRes()
    await fieldRoutes.handle(
      { method: 'POST', headers: {} },
      rUnknownCoAssign.res,
      '/api/v1/field/assignments',
      new URL('http://localhost/api/v1/field/assignments')
    )
    assert.equal(rUnknownCoAssign.res.statusCode, 400)

    rawFieldBody = Buffer.from(JSON.stringify({ companyId: 'kso3', projectId: 1, employeeId: 2, endDate: '2026-12-31' }))
    const rKso3Assign = makeMockRes()
    await fieldRoutes.handle(
      { method: 'POST', headers: {} },
      rKso3Assign.res,
      '/api/v1/field/assignments',
      new URL('http://localhost/api/v1/field/assignments')
    )
    // Passes companyId validation & adminCompanyIds check, stops at project lookup (404 PROJECT_NOT_FOUND)
    assert.equal(rKso3Assign.res.statusCode, 404)

    // 2. [SEC-M4] POST /api/employees/loans rejects independent employees (home_company_id = null) with 400
    const empRoutes = createEmployeesRoutes({
      getDbPool: () => ({
        async query(sql) {
          const s = String(sql).toLowerCase()
          if (s.includes('select id, nama, home_company_id, pool_scope from employees')) {
            return { rows: [{ id: 77, nama: 'Ahli Independen', home_company_id: null, pool_scope: 'shared' }] }
          }
          return { rows: [] }
        },
      }),
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      requireRole: async () => ({
        username: 'admin_nkp',
        role: 'admin',
        companyId: 'nkp',
        companyCtx: { activeCompanyId: 'nkp', effectiveRole: 'admin', memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }] },
      }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        accessibleCompanyIds: ['nkp'],
        effectiveRole: 'admin',
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
        invalidRequestedCompany: false,
      }),
      extractEmployeeFieldsFromPdfWithGemini: async () => ({ ok: false }),
      readRawBody: async () => Buffer.from(JSON.stringify({ employeeId: 77, projectName: 'KSO Test' })),
      sendJson,
    })
    const rLoanInd = makeMockRes()
    await empRoutes.handle({ method: 'POST', headers: {} }, rLoanInd.res, '/api/employees/loans')
    assert.equal(rLoanInd.res.statusCode, 400)

    // 3. [SEC-M3 & SEC-M4] Auth: /api/cv-values denies empty activeCompanyId (no 'default'), POST /api/accounts does NOT auto-provision nkp+phl, dynamic companyRoles allows kso3
    const insertedCompanyRows = []
    let nextAuthBody = {}
    const authRoutes = createAuthRoutes({
      getDbPool: () => ({
        async query(sql, params = []) {
          const s = String(sql).toLowerCase()
          if (s.includes('insert into account_companies')) {
            insertedCompanyRows.push(params)
          }
          return { rows: [] }
        },
      }),
      requireIdentity: async () => ({ username: 'dev_actor', role: 'dev', scope: 'full' }),
      requireRole: async () => ({ username: 'dev_actor', role: 'dev', scope: 'full' }),
      requireSystemDevRole: async () => ({ username: 'dev_actor', role: 'dev', scope: 'full' }),
      resolveIdentity: async () => null,
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: '',
        accessibleCompanyIds: [],
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from(JSON.stringify(nextAuthBody)),
      sendJson,
      getClientIp: () => '127.0.0.1',
      getBearerToken: () => '',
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
      dummyAccount: { salt: 's', hash: 'h' },
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      loadAccountsFile: async () => ({}),
      getAccount: async () => null,
      listAccounts: async () => [],
      createAccount: async () => true,
      hashPassword: () => ({ salt: 's', hash: 'h' }),
      verifyPassword: () => false,
      normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
      createSession: async () => 't',
      destroySession: async () => {},
      listActiveCompanies: async () => [{ id: 'nkp' }, { id: 'phl' }, { id: 'kso3' }],
    })

    const rCvNoCo = makeMockRes()
    await authRoutes.handle({ method: 'GET', headers: {} }, rCvNoCo.res, '/api/cv-values')
    assert.equal(rCvNoCo.res.statusCode, 403)
    assert.equal(rCvNoCo.res.body?.code, 'TENANT_ACCESS_DENIED')

    // Omitting companyRoles creates account with 0 auto-provisioned rows (never NKP+PHL auto-grant)
    nextAuthBody = { username: 'solo_new', password: 'Password#2026', role: 'user' }
    const rAccNoRoles = makeMockRes()
    await authRoutes.handle({ method: 'POST', headers: {} }, rAccNoRoles.res, '/api/accounts')
    assert.equal(rAccNoRoles.res.statusCode, 200)
    assert.equal(insertedCompanyRows.length, 0)

    // PUT /api/auth/company-access accepts dynamic 3rd company 'kso3' and rejects 'bogus_co'
    nextAuthBody = { username: 'solo_new', companyRoles: { kso3: 'admin' } }
    const rKso3Access = makeMockRes()
    await authRoutes.handle({ method: 'PUT', headers: {} }, rKso3Access.res, '/api/auth/company-access')
    assert.equal(rKso3Access.res.statusCode, 200)
    assert.equal(insertedCompanyRows[0][1], 'kso3')

    nextAuthBody = { username: 'solo_new', companyRoles: { bogus_co: 'admin' } }
    const rBogusAccess = makeMockRes()
    await authRoutes.handle({ method: 'PUT', headers: {} }, rBogusAccess.res, '/api/auth/company-access')
    assert.equal(rBogusAccess.res.statusCode, 400)
  })
})
