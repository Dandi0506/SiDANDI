// Phase 3 Gate 7E-B-D — Healthcheck & Startup Lifecycle Regression Tests
// Runs isolated child processes of preview-server.mjs on dynamic ports without touching Production.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = path.resolve(__dirname, '..', 'preview-server.mjs')
const SECRET_PASS = 'Gate7eBD_SecretPass99!'

async function getFreePort() {
  const srv = net.createServer()
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address()
  await new Promise((resolve) => srv.close(resolve))
  return port
}

function waitForExit(child, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Child process did not exit within ${timeoutMs}ms`))
    }, timeoutMs)
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })
}

async function pollHealth(port, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`)
      const body = await res.json()
      if (predicate(res.status, body)) {
        return { status: res.status, body }
      }
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Healthcheck predicate not satisfied within ${timeoutMs}ms (lastErr=${lastErr?.message || 'none'})`)
}

describe('Phase 3 Gate 7E-B-D — Healthcheck & Startup Lifecycle', () => {
  let tmpDataDir = ''

  before(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidandi-lifecycle-test-'))
  })

  after(() => {
    if (tmpDataDir) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true })
    }
  })

  it('1. static guard: /api/health returns 503 for both starting and failed states and shutdown is idempotent', () => {
    const src = fs.readFileSync(SERVER_PATH, 'utf8')
    assert.doesNotMatch(
      src,
      /bootState\s*===\s*'failed'\s*\?\s*200\s*:\s*503/,
      '/api/health must NEVER return HTTP 200 when bootState === failed'
    )
    assert.match(src, /if\s*\(pathname\s*===\s*'\/api\/health'\)\s*\{\s*sendJson\(res,\s*503,/)
    assert.match(src, /let shutdownPromise = null/)
    assert.match(src, /if\s*\(shutdownPromise\)\s*return shutdownPromise/)
    assert.match(src, /await shutdown\('BOOT_FAILED',\s*1\)/)
  })

  it('2. Production DB/TLS failure exits non-zero (1), emits secret-safe diagnostics, and does not stay healthy', async () => {
    const port = await getFreePort()
    const child = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_PASS)}@127.0.0.1:5432/postgres`,
        DATABASE_SSL: 'verify-full',
        DATABASE_CA_FILE: '',
        DATABASE_CA_CERT: '',
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_DATA_DIR: tmpDataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8')
    })
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8')
    })

    const { code } = await waitForExit(child, 15_000)
    assert.equal(code, 1, `Expected non-zero exit code 1 on boot failure (stdout=${stdout}, stderr=${stderr})`)
    assert.match(stderr, /\[BOOT\] Server gagal start:/)
    assert.match(stdout, /\[BOOT_FAILED\] Menghentikan server/)
    assert.ok(!stderr.includes(SECRET_PASS), 'stderr must never leak DATABASE_URL password')
    assert.ok(!stdout.includes(SECRET_PASS), 'stdout must never leak DATABASE_URL password')
  })

  it('3. /api/health returns 503 during starting state when DB init is pending, then exits non-zero on DB failure', async () => {
    // Slow-failing TCP stub: holds connection open for 600ms so /api/health can be probed in 'starting' state,
    // then destroys socket so initDatabase() fails cleanly.
    const slowDbStub = net.createServer((socket) => {
      setTimeout(() => socket.destroy(), 600)
    })
    await new Promise((resolve) => slowDbStub.listen(0, '127.0.0.1', resolve))
    const stubPort = slowDbStub.address().port
    const port = await getFreePort()

    const child = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(port),
        DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_PASS)}@127.0.0.1:${stubPort}/postgres`,
        DATABASE_SSL: 'disable',
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_DATA_DIR: tmpDataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stderr = ''
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8')
    })

    try {
      const startingHealth = await pollHealth(port, (status, body) => status === 503 && body.ok === false, 5_000)
      assert.equal(startingHealth.status, 503)
      assert.equal(startingHealth.body.ok, false)
      assert.ok(
        startingHealth.body.boot === 'starting' || startingHealth.body.boot === 'failed',
        `Unexpected boot state: ${startingHealth.body.boot}`
      )
      assert.ok(!JSON.stringify(startingHealth.body).includes(SECRET_PASS), 'Health response must be secret-safe')

      const { code } = await waitForExit(child, 15_000)
      assert.equal(code, 1, `Expected exit code 1 after DB boot failure (stderr=${stderr})`)
      assert.ok(!stderr.includes(SECRET_PASS), 'stderr must never leak DATABASE_URL password')
    } finally {
      await new Promise((resolve) => slowDbStub.close(resolve))
    }
  })

  it('4. normal startup transitions /api/health to 200 (ok: true) and handles shutdown cleanly', async () => {
    const port = await getFreePort()
    const child = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(port),
        DATABASE_URL: '',
        SIDANDI_SKIP_PDF_DETECT: '1',
        SIDANDI_DATA_DIR: tmpDataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    try {
      const ready = await pollHealth(port, (status, body) => status === 200 && body.ok === true, 10_000)
      assert.equal(ready.status, 200)
      assert.equal(ready.body.ok, true)
    } finally {
      child.kill('SIGTERM')
      await waitForExit(child, 10_000)
    }
  })
})
