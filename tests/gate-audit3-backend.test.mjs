import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createAiRoutes } from '../server/routes/ai.mjs'
import { createEmployeeDocsRoutes } from '../server/routes/employeeDocs.mjs'
import { createEmployeesRoutes } from '../server/routes/employees.mjs'
import { createArchiveRoutes } from '../server/routes/archive.mjs'
import { createOperationsModule } from '../server/dev/operations.mjs'
import { buildEnvInspector } from '../server/dev/infrastructure.mjs'
import { runUniversalAiCompletion } from '../server/dev/aiLab.mjs'
import { resolveDatabasePoolConfig } from '../db/connect.mjs'
import { canMutateCompanyProject, hasMultiCompanyAdminAccess } from '../server/security.mjs'

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k] = v
    },
    writeHead(code, h = {}) {
      this.statusCode = code
      Object.assign(this.headers, h)
    },
    end(payload) {
      this.body = payload
    },
  }
  const sendJson = (target, status, payload) => {
    target.statusCode = status
    target.body = payload
  }
  return { res, sendJson }
}

describe('Gate AUDIT-3 — Backend Security, Atomisitas R2/DB, PG Pool & SRE', () => {
  it('[HIGH-BE-01] /api/ai/usage & /api/ai/chat menolak tenant invalid (403) dan mengisolasi metrik per companyId', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-aud3-ai-'))
    const usageFile = path.join(tmpDir, 'ai-usage.json')
    try {
      let currentCtx = {
        activeCompanyId: null,
        effectiveRole: 'admin',
        invalidRequestedCompany: true,
        accessibleCompanyIds: [],
      }
      const { sendJson } = makeMockRes()
      const ai = createAiRoutes({
        aiUsageFile: usageFile,
        ensureDataDir: async () => {},
        withFileLock: async (_f, fn) => fn(),
        writeJsonAtomic: async (file, data) => fsp.writeFile(file, JSON.stringify(data)),
        normalizeRole: (r) => (['dev', 'admin', 'user'].includes(String(r).toLowerCase()) ? String(r).toLowerCase() : 'user'),
        normalizeUsername: (u) => String(u || '').trim().toLowerCase(),
        getAllowedPagesForRole: () => ['pegawai', 'proyek'],
        getCurrentTemplateTree: async () => ({}),
        requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
        resolveRequestCompanyContext: async () => currentCtx,
        listActiveCompanies: async () => ['nkp', 'phl'],
        hasSystemDevAccess: () => false,
        readRawBody: async () => Buffer.from(JSON.stringify({ messages: [{ sender: 'user', text: 'buka proyek' }] })),
        sendJson,
      })

      // 1) Invalid tenant on GET /api/ai/usage -> 403 TENANT_ACCESS_DENIED
      const rUsageDeny = makeMockRes()
      await ai.handle({ method: 'GET', headers: {} }, rUsageDeny.res, '/api/ai/usage', new URL('http://localhost/api/ai/usage'))
      assert.equal(rUsageDeny.res.statusCode, 403)
      assert.equal(rUsageDeny.res.body?.code, 'TENANT_ACCESS_DENIED')

      // 2) Invalid tenant on POST /api/ai/chat -> 403 TENANT_ACCESS_DENIED
      const rChatDeny = makeMockRes()
      await ai.handle({ method: 'POST', headers: {} }, rChatDeny.res, '/api/ai/chat', new URL('http://localhost/api/ai/chat'))
      assert.equal(rChatDeny.res.statusCode, 403)
      assert.equal(rChatDeny.res.body?.code, 'TENANT_ACCESS_DENIED')

      // 3) Record usage under NKP, then verify PHL admin sees 0 requests (isolated!)
      currentCtx = {
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['nkp'],
      }
      const rChatNkp = makeMockRes()
      await ai.handle({ method: 'POST', headers: {} }, rChatNkp.res, '/api/ai/chat', new URL('http://localhost/api/ai/chat'))
      assert.equal(rChatNkp.res.statusCode, 200)
      assert.equal(rChatNkp.res.body?.roleUsage?.requests, 1)

      currentCtx = {
        activeCompanyId: 'phl',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl'],
      }
      const rUsagePhl = makeMockRes()
      await ai.handle({ method: 'GET', headers: {} }, rUsagePhl.res, '/api/ai/usage', new URL('http://localhost/api/ai/usage?role=admin'))
      assert.equal(rUsagePhl.res.statusCode, 200)
      assert.equal(rUsagePhl.res.body?.companyId, 'phl')
      assert.equal(rUsagePhl.res.body?.roleUsage?.requests, 0)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('[HIGH-BE-03] OOD-SHARED-ENTITY-GOV: proyek shared hanya boleh dimutasi oleh admin multi-company', () => {
    const singleCoCtx = { memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }] }
    const multiCoCtx = {
      memberships: [
        { companyId: 'nkp', effectiveRole: 'admin' },
        { companyId: 'phl', effectiveRole: 'admin' },
      ],
    }
    assert.equal(hasMultiCompanyAdminAccess(singleCoCtx), false)
    assert.equal(hasMultiCompanyAdminAccess(multiCoCtx), true)
    assert.equal(
      canMutateCompanyProject({
        effectiveRole: 'admin',
        projectCompanyId: 'shared',
        activeCompanyId: 'nkp',
        canManageShared: hasMultiCompanyAdminAccess(singleCoCtx),
      }),
      false
    )
    assert.equal(
      canMutateCompanyProject({
        effectiveRole: 'admin',
        projectCompanyId: 'shared',
        activeCompanyId: 'nkp',
        canManageShared: hasMultiCompanyAdminAccess(multiCoCtx),
      }),
      true
    )
  })

  it('[HIGH-BE-04] resolveDatabasePoolConfig memakai default max=10 & statement_timeout=15000ms', () => {
    const cfg = resolveDatabasePoolConfig({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/sidandi',
      DATABASE_SSL: 'disable',
    })
    assert.equal(cfg.max, 10)
    assert.equal(cfg.statement_timeout, 15_000)
  })

  it('[HIGH-BE-06] Archive DELETE menghapus DB terlebih dahulu sebelum R2 & PUT memakai key R2 berversi immutabel', async () => {
    const opsOrder = []
    const uploadedKeys = []
    const deletedKeys = []
    const { sendJson } = makeMockRes()

    const mockDoc = {
      id: 'doc-1',
      title: 'Laporan',
      doc_type: 'CV',
      file_name: 'Laporan.pdf',
      r2_key: 'Archive/nkp/tester/Laporan.pdf',
      file_size: 20,
      company_id: 'nkp',
      author_username: 'tester',
      author_name: 'Tester',
    }
    const mockDb = {
      async query(sql) {
        if (/select \* from archive_documents where id = \$1/i.test(sql)) {
          return { rows: [mockDoc] }
        }
        if (/update archive_documents/i.test(sql)) {
          opsOrder.push('db:update')
          return { rows: [{ ...mockDoc, r2_key: uploadedKeys[0] }] }
        }
        if (/delete from archive_documents/i.test(sql)) {
          opsOrder.push('db:delete')
          return { rows: [] }
        }
        return { rows: [] }
      },
    }
    const mockR2 = {
      async send(cmd) {
        if (cmd._type === 'put') {
          opsOrder.push('r2:put')
          uploadedKeys.push(cmd.Key)
        } else if (cmd._type === 'delete') {
          opsOrder.push('r2:delete')
          deletedKeys.push(cmd.Key)
        }
        return {}
      },
    }
    const mockS3 = {
      PutObjectCommand: class {
        constructor(args) {
          this._type = 'put'
          Object.assign(this, args)
        }
      },
      DeleteObjectCommand: class {
        constructor(args) {
          this._type = 'delete'
          Object.assign(this, args)
        }
      },
    }

    const routes = createArchiveRoutes({
      getDbPool: () => mockDb,
      getR2Client: () => mockR2,
      getS3: () => mockS3,
      getR2ObjectBuffer: async () => null,
      getPdfEngine: () => null,
      convertDocxBufferToPdfBuffer: async () => Buffer.alloc(0),
      r2BucketName: 'bucket',
      archivePrefix: 'Archive/',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'tester', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['nkp'],
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from('%PDF-1.7 updated content'),
      sendJson,
    })

    // PUT dengan file baru -> key baru HARUS berbeda dari key lama (immutabel), dan key lama dihapus setelah DB update
    const rPut = makeMockRes()
    await routes.handle(
      {
        method: 'PUT',
        headers: {
          'content-type': 'application/pdf',
          'x-archive-title': 'Laporan',
          'x-archive-file-name': 'Laporan.pdf',
        },
      },
      rPut.res,
      '/api/archive/doc-1',
      new URL('http://localhost/api/archive/doc-1')
    )
    assert.equal(rPut.res.statusCode, 200)
    assert.equal(uploadedKeys.length, 1)
    assert.notEqual(uploadedKeys[0], mockDoc.r2_key)
    assert.deepEqual(opsOrder, ['r2:put', 'db:update', 'r2:delete'])
    assert.equal(deletedKeys[0], mockDoc.r2_key)

    // DELETE -> db:delete HARUS dieksekusi sebelum r2:delete
    opsOrder.length = 0
    const rDel = makeMockRes()
    await routes.handle(
      { method: 'DELETE', headers: {} },
      rDel.res,
      '/api/archive/doc-1',
      new URL('http://localhost/api/archive/doc-1')
    )
    assert.equal(rDel.res.statusCode, 200)
    assert.deepEqual(opsOrder, ['db:delete', 'r2:delete'])
  })

  it('[HIGH-BE-07] operations.scanTempStorage mengecualikan direktori sidandi-lo-profile', async () => {
    const profileDir = path.join(os.tmpdir(), 'sidandi-lo-profile')
    const dummyTmp = path.join(os.tmpdir(), `sidandi-aud3-test-${Date.now()}`)
    const oldTime = new Date(Date.now() - 3 * 60 * 60 * 1000)
    let createdProfile = false
    try {
      try {
        await fsp.mkdir(profileDir)
        createdProfile = true
      } catch {
        // already exists
      }
      await fsp.utimes(profileDir, oldTime, oldTime).catch(() => {})
      await fsp.writeFile(dummyTmp, 'temp')
      await fsp.utimes(dummyTmp, oldTime, oldTime)

      const ops = createOperationsModule({ getDbPool: () => null, getR2Info: () => null }, { record: async () => {} })
      const snap = await ops.buildSnapshot()
      const names = (snap.storageCleanup?.candidates || []).map((c) => c.name)
      assert.equal(names.includes('sidandi-lo-profile'), false)
      assert.equal(names.includes(path.basename(dummyTmp)), true)
    } finally {
      await fsp.rm(dummyTmp, { force: true }).catch(() => {})
      if (createdProfile) await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('[MED-BE-02 & MED-MON-07] employeeDocs mencatat audit PII & GET /api/employees menyensor WA untuk role user non-pemilik', async () => {
    const auditEvents = []
    const { sendJson } = makeMockRes()
    const empDocs = createEmployeeDocsRoutes({
      getDbPool: () => null,
      getR2Client: () => null,
      getS3: () => null,
      getR2ObjectBuffer: async () => null,
      r2BucketName: '',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'op1', role: 'user', employeeId: 7 }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.alloc(0),
      sendJson,
      recordDataPlaneAudit: async (_req, entry) => auditEvents.push(entry),
    })

    const rDeny = makeMockRes()
    await empDocs.handle(
      { method: 'GET', headers: {} },
      rDeny.res,
      '/api/employee-docs',
      new URL('http://localhost/api/employee-docs?employeeId=99')
    )
    assert.equal(rDeny.res.statusCode, 403)
    assert.equal(rDeny.res.body?.code, 'PII_ACCESS_FORBIDDEN')
    assert.equal(auditEvents.length, 1)
    assert.equal(auditEvents[0].outcome, 'deny')

    // GET /api/employees strips WA PII for non-owner user
    const empRoutes = createEmployeesRoutes({
      getDbPool: () => ({
        async query(sql) {
          if (/from employees/i.test(sql)) {
            return {
              rows: [
                { id: 7, kode_unik: 'TA-7', nama: 'Self User', nip: '1', jabatan: 'TA', unit: 'U', status: 'Aktif', home_company_id: 'nkp', placeholders: { no_wa: '0811111', pendidikan: 'S1' } },
                { id: 8, kode_unik: 'TA-8', nama: 'Other User', nip: '2', jabatan: 'TA', unit: 'U', status: 'Aktif', home_company_id: 'nkp', placeholders: { no_wa: '0822222', no_hp: '0822222', pendidikan: 'S2' } },
              ],
            }
          }
          if (/from account_employees/i.test(sql)) return { rows: [{ employee_id: 7 }] }
          return { rows: [] }
        },
      }),
      requireIdentity: async () => ({ username: 'op1', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['nkp'],
      }),
      readRawBody: async () => Buffer.alloc(0),
      sendJson,
    })

    const rEmp = makeMockRes()
    await empRoutes.handle({ method: 'GET', headers: {} }, rEmp.res, '/api/employees', new URL('http://localhost/api/employees'))
    assert.equal(rEmp.res.statusCode, 200)
    const selfRow = rEmp.res.body.employees.find((e) => e.id === 7)
    const otherRow = rEmp.res.body.employees.find((e) => e.id === 8)
    assert.equal(selfRow.placeholders.no_wa, '0811111')
    assert.equal(otherRow.placeholders.no_wa, undefined)
    assert.equal(otherRow.placeholders.no_hp, undefined)
    assert.equal(otherRow.placeholders.pendidikan, 'S2')
  })

  it('[MED-BE-06 & MED-BE-07] Gemini mengirim API key via header x-goog-api-key (bukan query) & env inspector pakai SIDANDI_ALLOWED_ORIGINS', async () => {
    let capturedUrl = ''
    let capturedHeaders = null
    const res = await runUniversalAiCompletion({
      messages: [{ role: 'user', content: 'halo' }],
      env: { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'secret-test-key', GEMINI_MODEL: 'gemini-2.5-flash' },
      retryDelays: [],
      fetchImpl: async (url, init) => {
        capturedUrl = String(url)
        capturedHeaders = init?.headers || {}
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [{ content: { parts: [{ text: 'Halo balik' }] } }],
              usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
            }
          },
        }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(capturedUrl.includes('?key='), false)
    assert.equal(capturedHeaders['x-goog-api-key'], 'secret-test-key')

    const envInfo = buildEnvInspector({ SIDANDI_ALLOWED_ORIGINS: 'https://sidandi.example' })
    const allowedFlag = envInfo.secretFlags.find((f) => f.key === 'SIDANDI_ALLOWED_ORIGINS')
    assert.ok(allowedFlag)
    assert.equal(allowedFlag.configured, true)
  })
})
