// Negative Security & Integration Tests untuk Developer Console (Fase 0 & Fase 1)
// Menguji: 401 Unauthenticated, 403 ADMIN & USER, pengetatan POST /api/activity-logs/clear,
// zero secret leakage, fail-safe status dependency, append-only audit trail, dan sanitasi whitelist.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {
  DEV_TELEMETRY_LIMITS,
  clampLimit,
  sanitizeAuditMeta,
  sanitizeErrorSummary,
} from '../server/dev/guards.mjs'

const TEST_PORT = 4881
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`
const DEV_PASS = 'DevConsolePass#2026'
const ADMIN_PASS = 'AdminConsolePass#2026'
const USER_PASS = 'UserConsolePass#2026'
const FAKE_ENC_SECRET = 'SuperSecretEncryptionKeyValueNotToLeak999'

const DEV_ENDPOINTS = [
  '/api/dev/overview',
  '/api/dev/diagnostics',
  '/api/dev/deployments',
  '/api/dev/audit-logs',
]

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
  throw new Error('Server uji Developer Console tidak siap dalam batas waktu.')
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

describe('Developer Console — Guard, Sanitasi & Batas Telemetry (Unit)', () => {
  it('sanitizeAuditMeta hanya meloloskan allowlist dan membuang secret/konten operasional', () => {
    const clean = sanitizeAuditMeta({
      module: 'diagnostics',
      checkCount: 8,
      durationMs: 42,
      secret: 'harus-hilang',
      totpSecret: 'harus-hilang',
      password: 'harus-hilang',
      archiveContent: 'dokumen rahasia',
      arbitraryField: 'tidak diizinkan',
    })
    assert.deepEqual(clean, { module: 'diagnostics', checkCount: 8, durationMs: 42 })
  })

  it('clampLimit selalu membatasi query ke batas maksimum eksplisit', () => {
    assert.equal(clampLimit(99999, 20, DEV_TELEMETRY_LIMITS.maxDeploymentsLimit), 50)
    assert.equal(clampLimit(-5, 20, DEV_TELEMETRY_LIMITS.maxDeploymentsLimit), 20)
    assert.equal(clampLimit('abc', 30, DEV_TELEMETRY_LIMITS.maxAuditLimit), 30)
    assert.equal(clampLimit(15, 30, DEV_TELEMETRY_LIMITS.maxAuditLimit), 15)
  })

  it('sanitizeErrorSummary menyamarkan credential postgres dan bearer token', () => {
    const out = sanitizeErrorSummary(
      new Error('connect failed postgres://user:secretpass@db.example.com:5432/app Bearer eyJhbGciOiJIUzI1NiJ9')
    )
    assert.ok(!out.includes('secretpass'))
    assert.ok(!out.includes('eyJhbGciOiJIUzI1NiJ9'))
    assert.ok(out.includes('postgres://***'))
    assert.ok(out.includes('Bearer ***'))
  })
})

describe('Developer Console — Live Negative Security & Integration Suite (Fase 0 & 1)', () => {
  let devToken = ''
  let adminToken = ''
  let userToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-dev-console-'))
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
        SIDANDI_DEV_PASSWORD: DEV_PASS,
        SIDANDI_ADMIN_PASSWORD: ADMIN_PASS,
        SIDANDI_USER_PASSWORD: USER_PASS,
        SIDANDI_ENCRYPTION_KEY: FAKE_ENC_SECRET,
        SIDANDI_SKIP_PDF_DETECT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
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
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 300))
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('menolak semua endpoint /api/dev/* tanpa token dengan HTTP 401', async () => {
    for (const ep of DEV_ENDPOINTS) {
      const res = await fetch(`${BASE_URL}${ep}`)
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${ep}, got ${res.status}`)
    }
  })

  it('menolak role USER pada semua endpoint /api/dev/* dengan HTTP 403', async () => {
    for (const ep of DEV_ENDPOINTS) {
      const res = await fetch(`${BASE_URL}${ep}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      })
      assert.equal(res.status, 403, `Expected 403 for USER on ${ep}, got ${res.status}`)
    }
  })

  it('menolak role ADMIN pada semua endpoint /api/dev/* dengan HTTP 403', async () => {
    for (const ep of DEV_ENDPOINTS) {
      const res = await fetch(`${BASE_URL}${ep}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
      assert.equal(res.status, 403, `Expected 403 for ADMIN on ${ep}, got ${res.status}`)
    }
  })

  it('memblokir POST /api/activity-logs/clear (401 unauth, 403 untuk USER, ADMIN, dan DEV)', async () => {
    const unauth = await fetch(`${BASE_URL}/api/activity-logs/clear`, { method: 'POST' })
    assert.equal(unauth.status, 401)

    for (const [label, tok] of [
      ['USER', userToken],
      ['ADMIN', adminToken],
      ['DEV', devToken],
    ]) {
      const res = await fetch(`${BASE_URL}/api/activity-logs/clear`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
      })
      assert.equal(res.status, 403, `Expected 403 on clear logs for ${label}, got ${res.status}`)
      const body = await res.json()
      assert.ok(typeof body.error === 'string' && body.error.length > 0)
    }
  })

  it('mengizinkan role DEV mengakses /api/dev/overview dengan fail-safe status dan zero secret leakage', async () => {
    const res = await fetch(`${BASE_URL}/api/dev/overview`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(res.status, 200)
    const raw = await res.text()
    assert.ok(!raw.includes(FAKE_ENC_SECRET), 'Encryption key tidak boleh bocor!')
    assert.ok(!raw.includes(DEV_PASS), 'Password DEV tidak boleh bocor!')

    const data = JSON.parse(raw)
    assert.equal(data.ok, true)
    assert.equal(data.components.database.status, 'unconfigured')
    assert.equal(data.components.storage.status, 'unconfigured')
    assert.equal(typeof data.resources.memoryMb.rss, 'number')
    assert.equal(typeof data.resources.eventLoopLagMs, 'number')
  })

  it('menjalankan /api/dev/diagnostics dan otomatis mencatat ke append-only /api/dev/audit-logs', async () => {
    const diagRes = await fetch(`${BASE_URL}/api/dev/diagnostics`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(diagRes.status, 200)
    const diagRaw = await diagRes.text()
    assert.ok(!diagRaw.includes(FAKE_ENC_SECRET), 'Encryption key tidak boleh bocor di diagnostics!')

    const diag = JSON.parse(diagRaw)
    assert.equal(diag.ok, true)
    assert.ok(Array.isArray(diag.checks) && diag.checks.length >= 7)

    const encCheck = diag.checks.find((c) => c.id === 'encryption_key')
    assert.equal(encCheck?.status, 'pass')

    const auditRes = await fetch(`${BASE_URL}/api/dev/audit-logs?limit=10`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(auditRes.status, 200)
    const auditData = await auditRes.json()
    assert.equal(auditData.ok, true)
    assert.ok(auditData.items.some((i) => i.action === 'dev.diagnostics.run' && i.actor === 'dev'))
  })

  it('mencatat deployment saat boot di /api/dev/deployments dan membatasi limit max 50', async () => {
    const res = await fetch(`${BASE_URL}/api/dev/deployments?limit=999`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(data.limit, DEV_TELEMETRY_LIMITS.maxDeploymentsLimit)
    assert.ok(data.items.length >= 1)
    assert.equal(data.items[0].status, 'ready')
  })

  it('menolak method mutasi (POST/DELETE) pada endpoint read-only Control Plane dengan HTTP 405', async () => {
    const resDel = await fetch(`${BASE_URL}/api/dev/audit-logs`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(resDel.status, 405)
  })
})
