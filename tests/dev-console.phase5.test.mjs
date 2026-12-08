// Security & Integration Tests untuk Developer Console Fase 5:
// AI Laboratory (Universal Provider Adapter Gemini/OpenAI-Compat/Ollama, Zero Key Leakage)
// dan System Operations (Maintenance Mode 503 + DEV Bypass, Storage Cleanup Dry-Run + 2-Step Confirm).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { resolveAiProviderConfig } from '../server/dev/aiLab.mjs'

const TEST_PORT = 4885
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`
const DEV_PASS = 'DevP5Pass#2026'
const ADMIN_PASS = 'AdminP5Pass#2026'
const USER_PASS = 'UserP5Pass#2026'
const FAKE_GEMINI_KEY = 'AIzaSyFakeSecretGeminiKeyNeverLeak99999'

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
  throw new Error('Server uji Developer Console Fase 5 tidak siap.')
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

describe('Developer Console Fase 5 — Unit Tests (Universal AI Provider Resolver)', () => {
  it('memilih provider gemini otomatis bila GEMINI_API_KEY terisi', () => {
    const cfg = resolveAiProviderConfig({ GEMINI_API_KEY: FAKE_GEMINI_KEY })
    assert.equal(cfg.provider, 'gemini')
    assert.equal(cfg.model, 'gemini-3.5-flash-lite')
    assert.equal(cfg.configured, true)
  })

  it('memilih provider openai_compat bila AI_API_KEY + AI_BASE_URL terisi', () => {
    const cfg = resolveAiProviderConfig({
      AI_API_KEY: 'ghp_test',
      AI_BASE_URL: 'https://models.github.ai/inference',
      AI_MODEL: 'gpt-4.1-mini',
    })
    assert.equal(cfg.provider, 'openai_compat')
    assert.equal(cfg.model, 'gpt-4.1-mini')
    assert.equal(cfg.configured, true)
  })

  it('fallback ke ollama bila tidak ada cloud API key', () => {
    const cfg = resolveAiProviderConfig({})
    assert.equal(cfg.provider, 'ollama')
  })
})

describe('Developer Console Fase 5 — Live Security & Integration Suite', () => {
  let devToken = ''
  let adminToken = ''
  let userToken = ''

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-dev-p5-'))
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
          user: { nkp: 'user', phl: 'user' },
        }),
        AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: FAKE_GEMINI_KEY,
        GEMINI_MODEL: 'gemini-3.5-flash-lite',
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

  it('menolak unauth (401) dan ADMIN/USER (403) pada seluruh endpoint Fase 5', async () => {
    const endpoints = [
      { method: 'GET', path: '/api/dev/ai-lab' },
      { method: 'POST', path: '/api/dev/ai-lab/playground' },
      { method: 'POST', path: '/api/dev/ai-lab/regression' },
      { method: 'GET', path: '/api/dev/operations' },
      { method: 'POST', path: '/api/dev/operations/maintenance' },
      { method: 'POST', path: '/api/dev/operations/storage-cleanup' },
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

  it('AI Laboratory mendeteksi Gemini aktif, melaporkan RAG unconfigured, dan TIDAK membocorkan GEMINI_API_KEY', async () => {
    const res = await fetch(`${BASE_URL}/api/dev/ai-lab`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(res.status, 200)
    const raw = await res.text()
    assert.ok(!raw.includes(FAKE_GEMINI_KEY), 'GEMINI_API_KEY tidak boleh bocor')
    const data = JSON.parse(raw)
    assert.equal(data.registry.activeProvider, 'gemini')
    assert.equal(data.registry.activeModel, 'gemini-3.5-flash-lite')
    assert.equal(data.registry.configured, true)
    assert.equal(data.ragInspector.status, 'unconfigured')

    // /api/ai/status juga langsung mendeteksi Gemini aktif
    const stRes = await fetch(`${BASE_URL}/api/ai/status`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(stRes.status, 200)
    const st = await stRes.json()
    assert.equal(st.online, true)
    assert.equal(st.provider, 'gemini')
  })

  it('Maintenance Mode wajib konfirmasi 2 langkah, mengembalikan 503 untuk non-DEV, dan tetap bypass DEV', async () => {
    // Konfirmasi salah -> 400
    const bad = await fetch(`${BASE_URL}/api/dev/operations/maintenance`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reason: 'uji coba', confirmPhrase: 'SALAH' }),
    })
    assert.equal(bad.status, 400)

    // Aktifkan Maintenance Mode
    const enableRes = await fetch(`${BASE_URL}/api/dev/operations/maintenance`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        message: 'Pemeliharaan database sementara',
        reason: 'Uji integrasi maintenance mode Fase 5',
        confirmPhrase: 'TOGGLE_MAINTENANCE_MODE',
      }),
    })
    assert.equal(enableRes.status, 200)

    // USER & ADMIN mendapat 503 maintenance
    const userBlocked = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(userBlocked.status, 503)
    const blockedJson = await userBlocked.json()
    assert.equal(blockedJson.maintenance, true)

    // /api/health & DEV tetap bypass (200)
    const healthRes = await fetch(`${BASE_URL}/api/health`)
    assert.equal(healthRes.status, 200)
    const devBypass = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${devToken}` },
    })
    assert.equal(devBypass.status, 200)

    // Nonaktifkan kembali Maintenance Mode
    const disableRes = await fetch(`${BASE_URL}/api/dev/operations/maintenance`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        reason: 'Pemeliharaan uji selesai',
        confirmPhrase: 'TOGGLE_MAINTENANCE_MODE',
      }),
    })
    assert.equal(disableRes.status, 200)

    // USER kembali normal (200)
    const userRestored = await fetch(`${BASE_URL}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(userRestored.status, 200)
  })

  it('Storage Cleanup mendukung dry-run dan mewajibkan konfirmasi 2 langkah untuk eksekusi', async () => {
    const dryRes = await fetch(`${BASE_URL}/api/dev/operations/storage-cleanup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ execute: false }),
    })
    assert.equal(dryRes.status, 200)
    const dry = await dryRes.json()
    assert.equal(dry.mode, 'dry-run')

    const badExec = await fetch(`${BASE_URL}/api/dev/operations/storage-cleanup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ execute: true, reason: 'clean', confirmPhrase: 'SALAH' }),
    })
    assert.equal(badExec.status, 400)
  })
})
