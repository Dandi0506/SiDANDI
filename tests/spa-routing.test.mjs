// Integration Tests untuk Path-Based Routing SPA Fallback pada preview-server.mjs (Render Production Behavior)
// Menguji: direct access & refresh pada seluruh 17 route SPA, serta memastikan /api, /api/*,
// /templates, /templates/*, dan aset statis tidak valid TIDAK tertimpa index.html.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const TEST_PORT = 4883
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`

const SPA_ROUTES = [
  '/dashboard',
  '/pegawai',
  '/proyek',
  '/dokumen',
  '/dokumen-cv',
  '/dokumen-templatizer-cv',
  '/dokumen-rasterizer',
  '/dokumen-referensi',
  '/dokumen-pq',
  '/dokumen-invoice',
  '/arsip',
  '/timesheet',
  '/ai-assistant',
  '/online-users',
  '/log-aktivitas',
  '/buat-akun',
  '/keamanan-auth',
  '/dev-console',
  '/profil',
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
  throw new Error('Server uji SPA routing tidak siap dalam batas waktu.')
}

describe('Render Production SPA Fallback — Path-Based Routing Integration', () => {
  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-spa-test-'))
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
        SIDANDI_SKIP_PDF_DETECT: '1',
      },
      stdio: 'ignore',
    })

    await waitForServerReady()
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

  it('melayani index.html (HTTP 200 text/html) pada direct access & refresh seluruh 17 route SPA', async () => {
    for (const route of SPA_ROUTES) {
      const res = await fetch(`${BASE_URL}${route}`)
      assert.equal(res.status, 200, `Direct GET ${route} seharusnya HTTP 200`)
      const ct = res.headers.get('content-type') || ''
      assert.ok(ct.includes('text/html'), `Content-Type ${route} harus text/html, bukan ${ct}`)
      const html = await res.text()
      assert.ok(html.includes('<div id="root">'), `Body ${route} harus berisi SPA index.html`)
    }
  })

  it('TIDAK menimpa /api, /api/*, /templates, /templates/*, maupun file berekstensi yang tidak ada dengan index.html', async () => {
    const nonSpaPaths = [
      '/api',
      '/api/endpoint-tidak-ada',
      '/templates',
      '/templates/tidak-ada',
      '/assets/tidak-ada.js',
    ]

    for (const p of nonSpaPaths) {
      const res = await fetch(`${BASE_URL}${p}`)
      assert.equal(res.status, 404, `GET ${p} seharusnya 404, bukan SPA fallback`)
      const ct = res.headers.get('content-type') || ''
      assert.ok(!ct.includes('text/html'), `GET ${p} tidak boleh mengembalikan text/html`)
    }

    // Endpoint terproteksi tetap 401 JSON
    const devRes = await fetch(`${BASE_URL}/api/dev/overview`)
    assert.equal(devRes.status, 401)
    assert.ok((devRes.headers.get('content-type') || '').includes('application/json'))
  })
})
