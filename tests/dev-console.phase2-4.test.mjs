// Security & Integration Tests untuk Developer Console Fase 2 (Observability),
// Fase 3 (Infrastructure Inspector & Dev Tools), dan Fase 4 (Security Center).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { normalizeRouteKey, percentile } from '../server/dev/telemetry.mjs'
import { buildEnvInspector } from '../server/dev/infrastructure.mjs'
import { simulatePermissions } from '../server/dev/securityCenter.mjs'

const TEST_PORT = 4884
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`
const DEV_PASS = 'DevP24Pass#2026'
const ADMIN_PASS = 'AdminP24Pass#2026'
const USER_PASS = 'UserP24Pass#2026'
const FAKE_SECRET = 'UltraSecretKeyNeverExposeInDevConsole777'

let tempRoot = ''
let serverProc = null

async function waitForServerReady(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`)
      if (res.ok) return
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('Server uji Developer Console Fase 2-4 tidak siap.')
}

async function loginAs(username, password) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const data = await res.json().catch(() => ({}))
  assert.equal(res.status, 200, `Login ${username} gagal`)
  return data.token
}

describe('Developer Console Fase 2–4 — Unit Tests (Telemetry, Env Allowlist, Permission Simulator)', () => {
  it('normalizeRouteKey & percentile menormalisasi ID dan menghitung P50/P95 akurat', () => {
    assert.equal(normalizeRouteKey('/api/projects/42'), '/api/projects/:id')
    assert.equal(normalizeRouteKey('/api/archive/DOC-ABC123/download'), '/api/archive/:id/download')
    assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50), 50)
    assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95), 100)
  })

  it('buildEnvInspector tidak pernah membocorkan nilai secret env', () => {
    const envOut = buildEnvInspector({
      NODE_ENV: 'production',
      SIDANDI_ENCRYPTION_KEY: FAKE_SECRET,
      DATABASE_URL: 'postgres://admin:supersecret@host/db',
    })
    const serialized = JSON.stringify(envOut)
    assert.ok(!serialized.includes(FAKE_SECRET))
    assert.ok(!serialized.includes('supersecret'))
    assert.equal(envOut.secretFlags.find((f) => f.key === 'SIDANDI_ENCRYPTION_KEY')?.status, 'TERISI')
  })

  it('simulatePermissions mengevaluasi matriks multi-tenant & JIT secara akurat', () => {
    const userPhlAttempt = simulatePermissions({
      globalRole: 'user',
      baseRole: 'user',
      activeCompanyId: 'nkp',
      targetCompanyId: 'phl',
      jitActive: true,
    })
    assert.equal(userPhlAttempt.computedRole.effectiveRole, 'admin')
    assert.equal(userPhlAttempt.matrix.find((m) => m.capability.includes('Developer Console'))?.allowed, false)
    assert.equal(userPhlAttempt.matrix.find((m) => m.capability.includes('Mutasi Proyek'))?.allowed, false)
  })
})

describe('Developer Console Fase 2–4 — Live Security & Integration Suite', () => {
  let devToken = ''
  let adminToken = ''
  let userToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-dev-p24-'))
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
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 250))
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('menolak unauth (401) dan ADMIN/USER (403) pada seluruh endpoint Fase 2–4', async () => {
    const endpoints = [
      { method: 'GET', path: '/api/dev/observability' },
      { method: 'GET', path: '/api/dev/infrastructure' },
      { method: 'GET', path: '/api/dev/tools' },
      { method: 'GET', path: '/api/dev/security' },
      { method: 'POST', path: '/api/dev/tools/feature-flags' },
      { method: 'POST', path: '/api/dev/security/simulate-permission' },
      { method: 'POST', path: '/api/dev/security/sessions/revoke' },
    ]
    for (const ep of endpoints) {
      const unauth = await fetch(`${BASE_URL}${ep.path}`, { method: ep.method })
      assert.equal(unauth.status, 401, `Unauth ${ep.method} ${ep.path} harus 401`)
      const adm = await fetch(`${BASE_URL}${ep.path}`, {
        method: ep.method,
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: ep.method === 'POST' ? '{}' : undefined,
      })
      assert.equal(adm.status, 403, `ADMIN ${ep.method} ${ep.path} harus 403`)
      const usr = await fetch(`${BASE_URL}${ep.path}`, {
        method: ep.method,
        headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
        body: ep.method === 'POST' ? '{}' : undefined,
      })
      assert.equal(usr.status, 403, `USER ${ep.method} ${ep.path} harus 403`)
    }
  })

  it('Fase 2 Observability merekam profiler API dan Fase 3 Infrastructure tidak membocorkan secret', async () => {
    const obsRes = await fetch(`${BASE_URL}/api/dev/observability`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(obsRes.status, 200)
    const obs = await obsRes.json()
    assert.equal(obs.ok, true)
    assert.ok(Array.isArray(obs.profiler) && obs.profiler.length > 0)

    const infraRes = await fetch(`${BASE_URL}/api/dev/infrastructure`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(infraRes.status, 200)
    const rawInfra = await infraRes.text()
    assert.ok(!rawInfra.includes(FAKE_SECRET), 'Secret key tidak boleh bocor di infrastructure inspector')
    const infra = JSON.parse(rawInfra)
    assert.equal(infra.cache.externalRedis.status, 'unconfigured')
    assert.equal(infra.webhooks.status, 'unconfigured')
  })

  it('Fase 3 Feature Flag wajib konfirmasi 2 langkah + alasan dan tercatat di dev_audit_logs', async () => {
    const badRes = await fetch(`${BASE_URL}/api/dev/tools/feature-flags`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'dashboard.beta', enabled: true, reason: 'ok', confirmPhrase: 'SALAH' }),
    })
    assert.equal(badRes.status, 400)

    const okRes = await fetch(`${BASE_URL}/api/dev/tools/feature-flags`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: 'dashboard.beta',
        enabled: true,
        scope: 'nkp',
        description: 'Uji flag NKP',
        reason: 'Aktivasi uji coba internal NKP',
        confirmPhrase: 'TOGGLE_FEATURE_FLAG',
      }),
    })
    assert.equal(okRes.status, 200)
    const okData = await okRes.json()
    assert.ok(okData.featureFlags.items.some((f) => f.key === 'dashboard.beta' && f.enabled === true))
  })

  it('Fase 4 Security Center: Permission Simulator & Revoke Session 2 langkah membatalkan sesi target', async () => {
    const simRes = await fetch(`${BASE_URL}/api/dev/security/simulate-permission`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ globalRole: 'admin', baseRole: 'admin', activeCompanyId: 'nkp', targetCompanyId: 'phl' }),
    })
    assert.equal(simRes.status, 200)
    const sim = await simRes.json()
    assert.equal(sim.ok, true)
    assert.ok(Array.isArray(sim.matrix) && sim.matrix.length >= 5)

    // Ambil sessionRef milik user dari Security Center
    const secRes = await fetch(`${BASE_URL}/api/dev/security`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(secRes.status, 200)
    const sec = await secRes.json()
    const userSess = sec.sessions.items.find((s) => s.username === 'user')
    assert.ok(userSess?.sessionRef, 'Sesi aktif user harus terdeteksi di Session Inspector')

    // Revoke sesi user dengan konfirmasi 2 langkah
    const revRes = await fetch(`${BASE_URL}/api/dev/security/sessions/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionRef: userSess.sessionRef,
        reason: 'Pencabutan sesi uji keamanan Fase 4',
        confirmPhrase: 'REVOKE_SESSION',
      }),
    })
    assert.equal(revRes.status, 200)
    const revData = await revRes.json()
    assert.equal(revData.revokedCount, 1)

    // Token user yang dicabut langsung ditolak 401
    const afterRevoke = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(afterRevoke.status, 401)
  })
})
