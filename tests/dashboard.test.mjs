// Unit, Integration & Negative Security Tests untuk Dashboard Operasional MVP (/api/dashboard/summary)
// Menguji: 401 Unauthenticated, 405 Method Not Allowed, isolasi tenant (NKP/PHL),
// RBAC (dev vs admin vs user), zero secret leakage, dan anti-dummy data.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {
  isDateWithinDays,
  sanitizeDashboardActivity,
  canUserApproveKsoLoan,
} from '../server/dashboard.mjs'

const TEST_PORT = 4882
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`
const DEV_PASS = 'DashDevPass#2026'
const ADMIN_PASS = 'DashAdminPass#2026'
const USER_PASS = 'DashUserPass#2026'
const FAKE_SECRET = 'SuperSecretDashKeyShouldNeverLeak888'

let tempRoot = ''
let serverProc = null

async function waitForServerReady(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`)
      if (res.ok) return
    } catch {
      // Server masih booting
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('Server uji Dashboard tidak siap dalam batas waktu.')
}

async function loginAs(username, password) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const data = await res.json().catch(() => ({}))
  assert.equal(res.status, 200, `Login ${username} gagal: ${JSON.stringify(data)}`)
  return data.token
}

describe('Dashboard Operasional — Unit Logic (Tenant Isolation, RBAC & KSO Window)', () => {
  it('isDateWithinDays mendeteksi tenggat KSO dalam rentang 14 hari dan menolak format tidak valid', () => {
    const fixedNow = Date.parse('2026-12-03T12:00:00Z')
    assert.equal(isDateWithinDays('2026-12-10', 14, fixedNow), true)
    assert.equal(isDateWithinDays('2026-12-03', 14, fixedNow), true)
    assert.equal(isDateWithinDays('2027-01-20', 14, fixedNow), false)
    assert.equal(isDateWithinDays('2026-11-01', 14, fixedNow), false)
    assert.equal(isDateWithinDays('', 14, fixedNow), false)
    assert.equal(isDateWithinDays('03-12-2026', 14, fixedNow), false)
  })

  it('sanitizeDashboardActivity mengisolasi tenant (NKP vs PHL) dan membatasi user hanya melihat log miliknya', () => {
    const rows = [
      { id: '1', company_id: 'nkp', actor: 'user_nkp', role: 'user', category: 'arsip', action: 'Unggah', detail: 'Dok A' },
      { id: '2', company_id: 'nkp', actor: 'admin_nkp', role: 'admin', category: 'proyek', action: 'Tambah', detail: 'Proyek NKP' },
      { id: '3', company_id: 'phl', actor: 'user_nkp', role: 'user', category: 'arsip', action: 'Buka', detail: 'Dok PHL' },
    ]

    const userView = sanitizeDashboardActivity(rows, {
      activeCompanyId: 'nkp',
      username: 'user_nkp',
      canManage: false,
    })
    assert.equal(userView.length, 1)
    assert.equal(userView[0].id, '1')

    const adminView = sanitizeDashboardActivity(rows, {
      activeCompanyId: 'nkp',
      username: 'admin_nkp',
      canManage: true,
    })
    assert.equal(adminView.length, 2)
    assert.deepEqual(adminView.map((r) => r.id), ['1', '2'])

    // MA-09: row tanpa company_id / company_id='system' tidak pernah bocor ke 'nkp', dan activeCompanyId kosong mengembalikan []
    const withSystemRows = [
      ...rows,
      { id: '4', actor: 'dev', role: 'dev', category: 'sistem', action: 'System Boot', detail: 'Internal' },
      { id: '5', company_id: 'system', actor: 'admin', role: 'admin', category: 'sistem', action: 'Clear Blocked', detail: 'Sys' },
    ]
    const nkpClean = sanitizeDashboardActivity(withSystemRows, {
      activeCompanyId: 'nkp',
      username: 'admin_nkp',
      canManage: true,
    })
    assert.deepEqual(nkpClean.map((r) => r.id), ['1', '2'])
    assert.deepEqual(
      sanitizeDashboardActivity(withSystemRows, {
        activeCompanyId: '',
        username: 'admin_nkp',
        canManage: true,
      }),
      []
    )
  })

  it('canUserApproveKsoLoan hanya mengizinkan Admin perusahaan pemilik tanpa bypass global DEV', () => {
    const pendingNkpLoan = { status: 'pending', owner_company_id: 'nkp', borrower_company_id: 'phl' }
    assert.equal(
      canUserApproveKsoLoan(pendingNkpLoan, {
        memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
      }),
      true
    )
    assert.equal(
      canUserApproveKsoLoan(pendingNkpLoan, {
        isDev: true,
        memberships: [],
      }),
      false
    )
    assert.equal(
      canUserApproveKsoLoan(pendingNkpLoan, {
        memberships: [{ companyId: 'phl', effectiveRole: 'admin' }],
      }),
      false
    )
    assert.equal(
      canUserApproveKsoLoan(pendingNkpLoan, {
        memberships: [{ companyId: 'nkp', effectiveRole: 'user' }],
      }),
      false
    )
    assert.equal(
      canUserApproveKsoLoan(
        { status: 'approved', owner_company_id: 'nkp', borrower_company_id: 'phl' },
        { isDev: true, memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }] }
      ),
      false
    )
  })
})

describe('Dashboard Operasional — HTTP Integration, RBAC & Negative Security', () => {
  let devToken = ''
  let adminToken = ''
  let userToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-dash-test-'))
    const dataDir = path.join(tempRoot, 'data')
    const templatesDir = path.join(tempRoot, 'templates')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(templatesDir, { recursive: true })

    serverProc = spawn(process.execPath, ['preview-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        DATABASE_URL: '',
        R2_ENDPOINT: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET_NAME: '',
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        NODE_ENV: 'development',
        SIDANDI_ENV: 'development',
        SIDANDI_DEV_PASSWORD: DEV_PASS,
        SIDANDI_ADMIN_PASSWORD: ADMIN_PASS,
        SIDANDI_USER_PASSWORD: USER_PASS,
        SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: JSON.stringify({
          dev: { nkp: 'admin', phl: 'admin' },
          admin: { nkp: 'admin', phl: 'admin' },
          user: { nkp: 'user', phl: 'user' },
        }),
        SIDANDI_ENCRYPTION_KEY: FAKE_SECRET,
        SIDANDI_SKIP_PDF_DETECT: '1',
      },
      stdio: 'ignore',
    })

    await waitForServerReady()
    devToken = await loginAs('dev', DEV_PASS)
    for (const [username, password, role] of [
      ['admin', ADMIN_PASS, 'admin'],
      ['user', USER_PASS, 'user'],
    ]) {
      const createRes = await fetch(`${BASE_URL}/api/accounts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${devToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username, password, role }),
      })
      assert.equal(createRes.status, 200, `Fixture akun ${username} gagal dibuat`)
    }
    adminToken = await loginAs('admin', ADMIN_PASS)
    userToken = await loginAs('user', USER_PASS)

    // Catat 2 log aktivitas berbeda actor di NKP untuk menguji isolasi RBAC
    await fetch(`${BASE_URL}/api/activity-logs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        id: 'LOG-DASH-ADMIN-1',
        category: 'proyek',
        action: 'Update Proyek NKP',
        detail: 'Hanya terlihat oleh admin/dev',
      }),
    })

    await fetch(`${BASE_URL}/api/activity-logs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userToken}`,
        'Content-Type': 'application/json',
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        id: 'LOG-DASH-USER-1',
        category: 'arsip',
        action: 'Buka Arsip Sendiri',
        detail: 'Terlihat oleh user sendiri',
      }),
    })
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('menolak akses tanpa autentikasi dengan HTTP 401', async () => {
    const res = await fetch(`${BASE_URL}/api/dashboard/summary`)
    assert.equal(res.status, 401)
  })

  it('menolak method selain GET dengan HTTP 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await fetch(`${BASE_URL}/api/dashboard/summary`, {
        method,
        headers: { Authorization: `Bearer ${devToken}` },
      })
      assert.equal(res.status, 405, `Method ${method} seharusnya 405`)
    }
  })

  it('role USER hanya menerima aktivitas miliknya, tidak menerima devSystemStrip, dan tidak ada data dummy', async () => {
    const res = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: {
        Authorization: `Bearer ${userToken}`,
        'X-Company-Id': 'nkp',
      },
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.storageMode, 'file')
    assert.equal(body.actor.canManage, false)
    assert.equal(body.actor.isDev, false)
    assert.equal(body.devSystemStrip, null)
    assert.equal(body.kpi.employees.total, 0)
    assert.equal(body.kpi.projects.total, 0)
    assert.equal(body.kpi.archive.total, 0)
    assert.ok(body.recentActivity.every((a) => a.actor === 'user'))
    assert.ok(!body.recentActivity.some((a) => a.actor === 'admin'))
  })

  it('role ADMIN menerima canManage=true, aktivitas perusahaan aktif, namun devSystemStrip tetap null', async () => {
    const res = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'X-Company-Id': 'nkp',
      },
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.actor.canManage, true)
    assert.equal(body.actor.isDev, false)
    assert.equal(body.devSystemStrip, null)
    const actors = new Set(body.recentActivity.map((a) => a.actor))
    assert.ok(actors.has('admin'))
    assert.ok(actors.has('user'))
  })

  it('role DEV menerima devSystemStrip ke dev-console dan tidak membocorkan secret apapun', async () => {
    const res = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: {
        Authorization: `Bearer ${devToken}`,
        'X-Company-Id': 'nkp',
      },
    })
    assert.equal(res.status, 200)
    const raw = await res.text()
    assert.ok(!raw.includes(FAKE_SECRET), 'Encryption key tidak boleh bocor')
    assert.ok(!raw.includes('r2Key'), 'r2Key tidak boleh diekspos di dashboard summary')
    const body = JSON.parse(raw)
    assert.equal(body.actor.isDev, true)
    assert.equal(body.devSystemStrip?.targetPage, 'dev-console')
  })

  it('header X-Company-Id tidak valid ditolak eksplisit dengan HTTP 403 TENANT_ACCESS_DENIED (OOD-4.1-3)', async () => {
    const res = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: {
        Authorization: `Bearer ${userToken}`,
        'X-Company-Id': 'perusahaan-tidak-sah',
      },
    })
    assert.equal(res.status, 403)
    const body = await res.json()
    assert.equal(body.code, 'TENANT_ACCESS_DENIED')
  })
})
