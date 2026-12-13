// Gate BDL-1 — Pure Unit & Mock-Route Tests untuk EmployeeDocs (BDL-SEC-01..04)
// 100% Non-Live: ZERO DB I/O, ZERO network/R2 I/O.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isValidScopedR2Key } from '../server/security.mjs'
import {
  createEmployeeDocsRoutes,
  EMPLOYEE_DOCS_MAX_BYTES,
  isMatchingEmployeeDocKey,
  sanitizeEmployeeIdParam,
} from '../server/routes/employeeDocs.mjs'

function makeMockRes() {
  const headers = {}
  const res = {
    statusCode: 0,
    headers,
    body: null,
    writableEnded: false,
    writeHead(code, h) {
      this.statusCode = code
      Object.assign(this.headers, h || {})
    },
    end(payload) {
      this.body = payload
      this.writableEnded = true
    },
  }
  const sendJson = (r, status, data) => {
    r.statusCode = status
    r.body = data
    r.writableEnded = true
  }
  return { res, sendJson }
}

describe('Gate BDL-1 — EmployeeDocs Security, Tenant Isolation & %PDF Validation', () => {
  it('BDL-SEC-01: isValidScopedR2Key & isMatchingEmployeeDocKey menolak lintas tenant, traversal, & mismatch employeeId', () => {
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), true)
    assert.equal(isValidScopedR2Key('EmployeeDocs/phl/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/../phl/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/', 'EmployeeDocs/', ['nkp']), false)

    // Sanitasi employeeId
    assert.equal(sanitizeEmployeeIdParam('emp-42_ok'), 'emp-42_ok')
    assert.equal(sanitizeEmployeeIdParam('../phl'), '')
    assert.equal(sanitizeEmployeeIdParam('emp/42'), '')
    assert.equal(sanitizeEmployeeIdParam('emp\\42'), '')

    // Kecocokan segmen kedua (employeeId) + ekstensi .pdf
    assert.equal(isMatchingEmployeeDocKey('EmployeeDocs/nkp/emp-1/Data.pdf', 'nkp', 'emp-1'), true)
    assert.equal(isMatchingEmployeeDocKey('EmployeeDocs/nkp/emp-2/Data.pdf', 'nkp', 'emp-1'), false)
    assert.equal(isMatchingEmployeeDocKey('EmployeeDocs/phl/emp-1/Data.pdf', 'nkp', 'emp-1'), false)
    assert.equal(isMatchingEmployeeDocKey('EmployeeDocs/nkp/emp-1/sub/Data.pdf', 'nkp', 'emp-1'), false)
    assert.equal(isMatchingEmployeeDocKey('EmployeeDocs/nkp/emp-1/Data.docx', 'nkp', 'emp-1'), false)
  })

  it('BDL-SEC-02: POST /api/employee-docs/:id/upload menolak non-PDF (400), >25MB (413), employeeId traversal (400), & tenant invalid (403)', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-empdocs-'))
    try {
      let currentCtx = {
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
      }
      let nextBody = Buffer.from('NOT_A_PDF')
      let throw413 = false

      const { sendJson } = makeMockRes()
      const routes = createEmployeeDocsRoutes({
        getR2Client: () => null,
        getS3: () => null,
        getR2ObjectBuffer: async () => null,
        r2BucketName: '',
        dataDir: tmpDir,
        requireIdentity: async () => ({ username: 'tester', role: 'admin' }),
        resolveRequestCompanyContext: async () => currentCtx,
        readRawBody: async () => {
          if (throw413) {
            throw Object.assign(new Error('Payload terlalu besar'), { statusCode: 413 })
          }
          return nextBody
        },
        sendJson,
      })

      // 1) Non-PDF -> 400
      const rNonPdf = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rNonPdf.res,
        '/api/employee-docs/emp-1/upload',
        new URL('http://localhost/api/employee-docs/emp-1/upload?fileName=Data.pdf')
      )
      assert.equal(rNonPdf.res.statusCode, 400)

      // 2) > 25MB -> 413
      throw413 = true
      const rBig = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rBig.res,
        '/api/employee-docs/emp-1/upload',
        new URL('http://localhost/api/employee-docs/emp-1/upload?fileName=Data.pdf')
      )
      assert.equal(rBig.res.statusCode, 413)
      throw413 = false
      assert.equal(EMPLOYEE_DOCS_MAX_BYTES, 25 * 1024 * 1024)

      // 3) employeeId traversal -> 400
      nextBody = Buffer.from('%PDF-1.7 valid-content')
      const rTrav = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rTrav.res,
        '/api/employee-docs/..%2Fphl/upload',
        new URL('http://localhost/api/employee-docs/..%2Fphl/upload?fileName=Data.pdf')
      )
      assert.equal(rTrav.res.statusCode, 400)

      // 4) Tenant invalid -> 403 TENANT_ACCESS_DENIED
      currentCtx = { activeCompanyId: null, effectiveRole: 'admin', invalidRequestedCompany: true }
      const rTenant = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rTenant.res,
        '/api/employee-docs/emp-1/upload',
        new URL('http://localhost/api/employee-docs/emp-1/upload?fileName=Data.pdf')
      )
      assert.equal(rTenant.res.statusCode, 403)
      assert.equal(rTenant.res.body?.code, 'TENANT_ACCESS_DENIED')

      // 5) Role 'user' ditolak -> 403 TENANT_ACCESS_DENIED, sedangkan 'admin' -> 200 & terlist di GET
      currentCtx = { activeCompanyId: 'nkp', effectiveRole: 'user', invalidRequestedCompany: false }
      const rUserDenied = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rUserDenied.res,
        '/api/employee-docs/emp-1/upload',
        new URL('http://localhost/api/employee-docs/emp-1/upload?fileName=Data%20Kharan.pdf')
      )
      assert.equal(rUserDenied.res.statusCode, 403)
      assert.equal(rUserDenied.res.body?.code, 'TENANT_ACCESS_DENIED')

      currentCtx = { activeCompanyId: 'nkp', effectiveRole: 'admin', invalidRequestedCompany: false }
      const rOk = makeMockRes()
      await routes.handle(
        { method: 'POST', headers: {} },
        rOk.res,
        '/api/employee-docs/emp-1/upload',
        new URL('http://localhost/api/employee-docs/emp-1/upload?fileName=Data%20Kharan.pdf')
      )
      assert.equal(rOk.res.statusCode, 200)
      assert.equal(rOk.res.body?.item?.key, 'EmployeeDocs/nkp/emp-1/Data Kharan.pdf')

      const rList = makeMockRes()
      await routes.handle(
        { method: 'GET', headers: {} },
        rList.res,
        '/api/employee-docs',
        new URL('http://localhost/api/employee-docs?employeeId=emp-1')
      )
      assert.equal(rList.res.statusCode, 200)
      assert.equal(rList.res.body?.items?.length, 1)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('BDL-SEC-03 & BDL-SEC-04: GET menolak key lintas tenant/employeeId (403) & payload non-PDF (502); DELETE hanya izinkan admin/dev tenant aktif', async () => {
    const mockStore = new Map([
      ['EmployeeDocs/nkp/emp-1/Data.pdf', Buffer.from('%PDF-1.7 valid')],
      ['EmployeeDocs/nkp/emp-1/Corrupt.pdf', Buffer.from('<html>corrupt</html>')],
      ['EmployeeDocs/nkp/emp-2/Other.pdf', Buffer.from('%PDF-1.7 emp2')],
      ['EmployeeDocs/phl/emp-1/Foreign.pdf', Buffer.from('%PDF-1.7 phl')],
    ])
    let activeRole = 'user'
    const deletedKeys = []

    const { sendJson } = makeMockRes()
    const routes = createEmployeeDocsRoutes({
      getR2Client: () => ({
        async send(cmd) {
          if (cmd._type === 'delete') deletedKeys.push(cmd.Key)
          return {}
        },
      }),
      getS3: () => ({
        DeleteObjectCommand: class {
          constructor(args) {
            this._type = 'delete'
            Object.assign(this, args)
          }
        },
      }),
      getR2ObjectBuffer: async (key) => mockStore.get(key) || null,
      r2BucketName: 'sidandi-templates',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'tester', role: 'dev' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: activeRole,
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.alloc(0),
      sendJson,
    })

    // GET lintas tenant (phl) -> 403
    const rCrossTenant = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rCrossTenant.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/phl/emp-1/Foreign.pdf')
    )
    assert.equal(rCrossTenant.res.statusCode, 403)

    // GET mismatch employeeId (key milik emp-2 diminta lewat /emp-1/file) -> 403
    const rCrossEmp = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rCrossEmp.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-2/Other.pdf')
    )
    assert.equal(rCrossEmp.res.statusCode, 403)

    // GET oleh user non-pemilik -> 403 PII_ACCESS_FORBIDDEN (OOD-PII-RBAC-AUDIT)
    activeRole = 'user'
    const rUserDenied = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rUserDenied.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-1/Data.pdf')
    )
    assert.equal(rUserDenied.res.statusCode, 403)
    assert.equal(rUserDenied.res.body?.code, 'PII_ACCESS_FORBIDDEN')

    // GET corrupt non-PDF (oleh admin) -> 502
    activeRole = 'admin'
    const rCorrupt = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rCorrupt.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-1/Corrupt.pdf')
    )
    assert.equal(rCorrupt.res.statusCode, 502)

    // GET valid (oleh admin) -> 200 application/pdf
    const rValid = makeMockRes()
    await routes.handle(
      { method: 'GET', headers: {} },
      rValid.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-1/Data.pdf')
    )
    assert.equal(rValid.res.statusCode, 200)
    assert.equal(rValid.res.headers['Content-Type'], 'application/pdf')
    assert.equal(rValid.res.body.toString('utf8'), '%PDF-1.7 valid')

    // DELETE oleh user (meski global role 'dev', tenant effectiveRole 'user') -> 403
    activeRole = 'user'
    const rDelUser = makeMockRes()
    await routes.handle(
      { method: 'DELETE', headers: {} },
      rDelUser.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-1/Data.pdf')
    )
    assert.equal(rDelUser.res.statusCode, 403)
    assert.equal(deletedKeys.length, 0)

    // DELETE oleh admin tenant aktif dengan mismatch employeeId -> 403
    activeRole = 'admin'
    const rDelMismatch = makeMockRes()
    await routes.handle(
      { method: 'DELETE', headers: {} },
      rDelMismatch.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-2/Other.pdf')
    )
    assert.equal(rDelMismatch.res.statusCode, 403)
    assert.equal(deletedKeys.length, 0)

    // DELETE oleh admin tenant aktif dengan key sah -> 200
    const rDelOk = makeMockRes()
    await routes.handle(
      { method: 'DELETE', headers: {} },
      rDelOk.res,
      '/api/employee-docs/emp-1/file',
      new URL('http://localhost/api/employee-docs/emp-1/file?key=EmployeeDocs/nkp/emp-1/Data.pdf')
    )
    assert.equal(rDelOk.res.statusCode, 200)
    assert.deepEqual(deletedKeys, ['EmployeeDocs/nkp/emp-1/Data.pdf'])
  })
})
