// Phase 3 Gate 1 — Isolated DB-Free Tests for /field/* Static Hosting, SPA Fallback,
// Cache Policies, Path Traversal Protection, Strict CSP, and CORS Idempotency-Key Alignment.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const PORT_OK = 3441
const PORT_MISSING = 3442
const BASE_OK = `http://127.0.0.1:${PORT_OK}`
const BASE_MISSING = `http://127.0.0.1:${PORT_MISSING}`

function rawHttpGet(port, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: rawPath, headers },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

async function startIsolatedServer(port, tmpDir, fieldDistDir) {
  const dataDir = path.join(tmpDir, 'data')
  const templatesDir = path.join(tmpDir, 'templates')
  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(templatesDir, { recursive: true })

  const proc = spawn(process.execPath, ['preview-server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: '',
      SIDANDI_DATA_DIR: dataDir,
      SIDANDI_TEMPLATES_DIR: templatesDir,
      SIDANDI_FIELD_DIST_DIR: fieldDistDir,
      SIDANDI_SKIP_PDF_DETECT: '1',
      R2_ENDPOINT: '',
      R2_ACCESS_KEY_ID: '',
      R2_SECRET_ACCESS_KEY: '',
      R2_BUCKET_NAME: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (r.status === 200) return proc
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  proc.kill()
  throw new Error(`Isolated server on port ${port} failed to start`)
}

describe('Phase 3 Gate 1 — /field/* Static Hosting, SPA Fallback, Cache Policies, CSP & CORS', () => {
  let tmpRoot = ''
  let fieldDistDir = ''
  let serverOk = null
  let serverMissing = null

  before(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-p3-g1-'))
    fieldDistDir = path.join(tmpRoot, 'field-dist')
    await fsp.mkdir(path.join(fieldDistDir, 'assets'), { recursive: true })
    await fsp.mkdir(path.join(fieldDistDir, 'icons'), { recursive: true })

    // Place a secret sentinel file outside fieldDistDir to verify traversal protection
    await fsp.writeFile(path.join(tmpRoot, 'secret-outside.txt'), 'TOP_SECRET_OUTSIDE', 'utf8')

    // Populate Field dist fixture
    await fsp.writeFile(
      path.join(fieldDistDir, 'index.html'),
      '<!doctype html><html><head><title>FIELD_PWA_FIXTURE</title></head><body><div id="field-root"></div></body></html>',
      'utf8'
    )
    await fsp.writeFile(
      path.join(fieldDistDir, 'assets', 'app-abc123.js'),
      'console.log("field-bundle-ok");',
      'utf8'
    )
    await fsp.writeFile(
      path.join(fieldDistDir, 'sw.js'),
      '/* SiDANDI Field SW Fixture */ self.addEventListener("install", () => {});',
      'utf8'
    )
    await fsp.writeFile(
      path.join(fieldDistDir, 'manifest.webmanifest'),
      JSON.stringify({ name: 'SiDANDI Field', start_url: '/field/', scope: '/field/' }),
      'utf8'
    )
    await fsp.writeFile(
      path.join(fieldDistDir, 'icons', 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>',
      'utf8'
    )

    const missingDir = path.join(tmpRoot, 'nonexistent-field-dist')
    serverOk = await startIsolatedServer(PORT_OK, path.join(tmpRoot, 'srv-ok'), fieldDistDir)
    serverMissing = await startIsolatedServer(PORT_MISSING, path.join(tmpRoot, 'srv-miss'), missingDir)
  })

  after(async () => {
    try {
      if (serverOk && !serverOk.killed) serverOk.kill()
      if (serverMissing && !serverMissing.killed) serverMissing.kill()
      await new Promise((r) => setTimeout(r, 250))
    } finally {
      if (tmpRoot) {
        await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
      }
    }
  })

  it('1 & 2. GET /field redirects 302 to /field/ and preserves query string', async () => {
    const r1 = await fetch(`${BASE_OK}/field`, { redirect: 'manual' })
    assert.equal(r1.status, 302)
    assert.equal(r1.headers.get('location'), '/field/')

    const r2 = await fetch(`${BASE_OK}/field?next=projects&tab=active`, { redirect: 'manual' })
    assert.equal(r2.status, 302)
    assert.equal(r2.headers.get('location'), '/field/?next=projects&tab=active')
  })

  it('3, 4, 5, 6, 10. GET /field/ and deep links serve Field index.html (never Web Admin) with Cache-Control: no-cache', async () => {
    for (const p of ['/field/', '/field/login', '/field/projects', '/field/profile']) {
      const r = await fetch(`${BASE_OK}${p}`, { redirect: 'manual' })
      assert.equal(r.status, 200, `${p} expected 200, got ${r.status}`)
      assert.match(r.headers.get('content-type') || '', /text\/html/)
      assert.equal(r.headers.get('cache-control'), 'no-cache')
      const body = await r.text()
      assert.match(body, /FIELD_PWA_FIXTURE/, `${p} must serve Field index.html`)
      assert.doesNotMatch(body, /SiDANDI — Sistem/i, `${p} must never serve Web Admin index.html`)
    }
  })

  it('7, 8, 9, 11, 12. Field static assets, sw.js, manifest.webmanifest, cache policies & 404 for missing assets', async () => {
    // Hashed asset -> immutable
    const assetRes = await fetch(`${BASE_OK}/field/assets/app-abc123.js`)
    assert.equal(assetRes.status, 200)
    assert.match(assetRes.headers.get('content-type') || '', /text\/javascript/)
    assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    assert.match(await assetRes.text(), /field-bundle-ok/)

    // Missing asset -> 404 text/plain, NEVER HTML 200
    const missRes = await fetch(`${BASE_OK}/field/assets/missing.js`)
    assert.equal(missRes.status, 404)
    assert.doesNotMatch(missRes.headers.get('content-type') || '', /text\/html/)
    assert.doesNotMatch(await missRes.text(), /FIELD_PWA_FIXTURE/)

    // Service Worker -> text/javascript + no-cache
    const swRes = await fetch(`${BASE_OK}/field/sw.js`)
    assert.equal(swRes.status, 200)
    assert.match(swRes.headers.get('content-type') || '', /text\/javascript/)
    assert.equal(swRes.headers.get('cache-control'), 'no-cache')
    assert.match(await swRes.text(), /SiDANDI Field SW Fixture/)

    // Manifest -> application/manifest+json + no-cache
    const manRes = await fetch(`${BASE_OK}/field/manifest.webmanifest`)
    assert.equal(manRes.status, 200)
    assert.equal(manRes.headers.get('content-type'), 'application/manifest+json')
    assert.equal(manRes.headers.get('cache-control'), 'no-cache')
    const manJson = await manRes.json()
    assert.equal(manJson.scope, '/field/')

    // Non-hashed icon -> image/svg+xml + no-cache
    const iconRes = await fetch(`${BASE_OK}/field/icons/favicon.svg`)
    assert.equal(iconRes.status, 200)
    assert.equal(iconRes.headers.get('content-type'), 'image/svg+xml')
    assert.equal(iconRes.headers.get('cache-control'), 'no-cache')
  })

  it('13. Missing Field dist/index.html returns controlled HTTP 503 (never falls back to Web Admin)', async () => {
    for (const p of ['/field/', '/field/login']) {
      const r = await fetch(`${BASE_MISSING}${p}`)
      assert.equal(r.status, 503, `${p} expected 503 when Field dist missing, got ${r.status}`)
      assert.doesNotMatch(r.headers.get('content-type') || '', /text\/html/)
      const body = await r.text()
      assert.match(body, /SiDANDI Field belum tersedia/i)
    }

    // Missing sw.js on missing dist still returns 404 (not HTML)
    const swMiss = await fetch(`${BASE_MISSING}/field/sw.js`)
    assert.equal(swMiss.status, 404)
  })

  it('14, 15, 16. /api/*, non-GET /field/*, and Web Admin root remain unchanged', async () => {
    const apiHealth = await fetch(`${BASE_OK}/api/health`)
    assert.equal(apiHealth.status, 200)

    const apiMissing = await fetch(`${BASE_OK}/api/does-not-exist`)
    assert.equal(apiMissing.status, 404)
    assert.match(apiMissing.headers.get('content-type') || '', /application\/json/)

    const postField = await fetch(`${BASE_OK}/field/login`, { method: 'POST' })
    assert.equal(postField.status, 404)
    assert.match(postField.headers.get('content-type') || '', /application\/json/)

    const webRoot = await fetch(`${BASE_OK}/`)
    assert.equal(webRoot.status, 200)
    assert.match(webRoot.headers.get('content-type') || '', /text\/html/)
    const webHtml = await webRoot.text()
    assert.doesNotMatch(webHtml, /FIELD_PWA_FIXTURE/)
  })

  it('17. Path traversal attempts under /field/* cannot escape Field dist', async () => {
    const payloads = [
      '/field/../secret-outside.txt',
      '/field/%2e%2e/secret-outside.txt',
      '/field/assets/../../secret-outside.txt',
      '/field/%2e%2e%5csecret-outside.txt',
    ]
    for (const p of payloads) {
      const res = await rawHttpGet(PORT_OK, p)
      assert.equal(res.status, 404, `Traversal ${p} expected 404, got ${res.status}`)
      assert.doesNotMatch(res.body, /TOP_SECRET_OUTSIDE/)
      assert.doesNotMatch(res.body, /FIELD_PWA_FIXTURE/)
    }
  })

  it('18 & 19. CORS allows Idempotency-Key + preserves existing headers/origin rules, and /field/* CSP stays strict', async () => {
    const preflight = await fetch(`${BASE_OK}/api/v1/field/me`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173' },
    })
    assert.equal(preflight.status, 204)
    const allowHeaders = preflight.headers.get('access-control-allow-headers') || ''
    for (const h of [
      'Content-Type',
      'Authorization',
      'X-Company-Id',
      'X-Requested-With',
      'X-Client-Type',
      'X-Device-Id',
      'Idempotency-Key',
    ]) {
      assert.ok(allowHeaders.includes(h), `Missing CORS header: ${h}`)
    }
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true')

    // Disallowed origin must NOT receive Access-Control-Allow-Origin
    const evilOrigin = await fetch(`${BASE_OK}/api/v1/field/me`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    })
    assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null)

    // Strict CSP on /field/* without unsafe-inline in script-src or style-src
    const fieldPage = await fetch(`${BASE_OK}/field/login`)
    const csp = fieldPage.headers.get('content-security-policy') || ''
    assert.match(csp, /script-src 'self'/)
    assert.match(csp, /style-src 'self'/)
    assert.doesNotMatch(csp, /unsafe-inline/)
  })
})
