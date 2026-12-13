import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { sendApiError, parsePaginationParams } from '../server/apiResponse.mjs'
import { createMasterDataRoutes } from '../server/routes/masterData.mjs'
import { createEmployeesRoutes } from '../server/routes/employees.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function makeMockRes() {
  return { status: 0, payload: null }
}

function mockSendJson(res, status, payload) {
  res.status = status
  res.payload = payload
}

describe('Gate AUDIT-6 — Sustainability, State-Machine, Pagination & MasterData Unit Tests', () => {
  it('[LOW-BE-01 & MED-BE-05] sendApiError & parsePaginationParams bekerja deterministik', () => {
    const res = makeMockRes()
    sendApiError(mockSendJson, res, 409, 'INVALID_STATE_TRANSITION', 'Status tidak valid', { field: 'status' })
    assert.equal(res.status, 409)
    assert.deepEqual(res.payload, {
      ok: false,
      code: 'INVALID_STATE_TRANSITION',
      error: 'Status tidak valid',
      field: 'status',
    })

    const off = parsePaginationParams(new URLSearchParams())
    assert.equal(off.enabled, false)

    const on = parsePaginationParams(new URLSearchParams('page=3&limit=9999'), { maxLimit: 500 })
    assert.equal(on.enabled, true)
    assert.equal(on.page, 3)
    assert.equal(on.limit, 500)
    assert.equal(on.offset, 1000)

    const clampedFallback = parsePaginationParams(new URLSearchParams('page=-1&limit=abc'), { maxLimit: 20 })
    assert.equal(clampedFallback.enabled, true)
    assert.equal(clampedFallback.page, 1)
    assert.equal(clampedFallback.limit, 20)
    assert.equal(clampedFallback.offset, 0)
  })

  it('[MED-BE-04] PATCH /api/employees/loans/:id menolak transisi status ilegal dengan 409 INVALID_STATE_TRANSITION', async () => {
    const dbPool = {
      async query(sql) {
        if (sql.includes('select * from employee_loans where id = $1')) {
          return {
            rows: [
              {
                id: 'loan-1',
                owner_company_id: 'nkp',
                borrower_company_id: 'phl',
                requested_by: 'admin_phl',
                status: 'approved',
              },
            ],
          }
        }
        return { rows: [] }
      },
    }

    const routes = createEmployeesRoutes({
      getDbPool: () => dbPool,
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from(JSON.stringify({ action: 'approve' })),
      sendJson: mockSendJson,
      logActivityToDb: async () => {},
    })

    const res = makeMockRes()
    await routes.handle(
      { method: 'PATCH', url: '/api/employees/loans/loan-1' },
      res,
      '/api/employees/loans/loan-1',
      new URL('http://localhost/api/employees/loans/loan-1')
    )
    assert.equal(res.status, 409)
    assert.equal(res.payload.code, 'INVALID_STATE_TRANSITION')
  })

  it('[MED-BE-04] POST /api/employees/bulk-import menolak >500 item dengan 400 VALIDATION_ERROR', async () => {
    const routes = createEmployeesRoutes({
      getDbPool: () => ({ async connect() { throw new Error('should not connect') } }),
      requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'admin',
        invalidRequestedCompany: false,
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      readRawBody: async () => Buffer.from(JSON.stringify({ employees: Array.from({ length: 501 }, () => ({})) })),
      sendJson: mockSendJson,
      logActivityToDb: async () => {},
    })

    const res = makeMockRes()
    await routes.handle(
      { method: 'POST', url: '/api/employees/bulk-import' },
      res,
      '/api/employees/bulk-import',
      new URL('http://localhost/api/employees/bulk-import')
    )
    assert.equal(res.status, 400)
    assert.equal(res.payload.code, 'VALIDATION_ERROR')
  })

  it('[MED-BE-04] field.mjs timesheets batch menggunakan deterministic ORDER BY t.id ASC sebelum FOR UPDATE OF t', () => {
    const src = readFileSync(path.join(ROOT, 'server/routes/field.mjs'), 'utf8')
    const matches = src.match(/order by t\.id asc\s+for update of t/gi) || []
    assert.equal(matches.length, 2)
  })

  it('[LOW-BE-03] masterData.mjs menegakkan RBAC, batas panjang nama, dan tenant scoping', async () => {
    const calls = []
    const dbPool = {
      async query(sql, params) {
        calls.push({ sql, params })
        if (sql.includes('insert into master_jabatan')) {
          return {
            rows: [
              {
                id: 7,
                company_id: params[0],
                nama: params[1],
                uraian_tugas_template: params[2],
                created_by: params[3],
                created_at: '2026-12-13T00:00:00Z',
                updated_at: '2026-12-13T00:00:00Z',
              },
            ],
          }
        }
        return { rows: [] }
      },
    }

    let role = 'user'
    let bodyObj = { nama: 'Team Leader', uraianTugasTemplate: 'Memimpin tim.' }
    const routes = createMasterDataRoutes({
      getDbPool: () => dbPool,
      requireIdentity: async () => ({ username: 'budi', role }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: role,
        invalidRequestedCompany: false,
      }),
      readRawBody: async () => Buffer.from(JSON.stringify(bodyObj)),
      sendJson: mockSendJson,
    })

    // Non-admin ditolak 403 saat POST
    const resForbidden = makeMockRes()
    await routes.handleMasterJabatan({ method: 'POST' }, resForbidden, '/api/master-jabatan')
    assert.equal(resForbidden.status, 403)

    // Admin dengan nama >150 karakter ditolak 400
    role = 'admin'
    bodyObj = { nama: 'A'.repeat(151), uraianTugasTemplate: '' }
    const resTooLong = makeMockRes()
    await routes.handleMasterJabatan({ method: 'POST' }, resTooLong, '/api/master-jabatan')
    assert.equal(resTooLong.status, 400)
    assert.equal(resTooLong.payload.code, 'VALIDATION_ERROR')

    // Admin dengan payload valid berhasil 201
    bodyObj = { nama: 'Team Leader', uraianTugasTemplate: 'Koordinasi proyek.' }
    const resOk = makeMockRes()
    await routes.handleMasterJabatan({ method: 'POST' }, resOk, '/api/master-jabatan')
    assert.equal(resOk.status, 201)
    assert.equal(resOk.payload.item.nama, 'Team Leader')
    assert.equal(resOk.payload.item.companyId, 'nkp')
  })
})
