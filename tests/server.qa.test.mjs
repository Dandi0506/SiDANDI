// Live Isolated Backend QC/QA Suite:
// Menguji Health, Security Headers, CORS, Auth, Single Active Session, Brute-Force Lockout,
// RBAC, Profile/Password, Multi-Company Context, Path Traversal, File Magic Bytes & Integrity,
// Concurrency, serta Load/Latency Benchmark di direktori temp terisolasi (tanpa menyentuh DB/R2 produksi).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import PizZip from 'pizzip'

const TEST_PORT = 4879
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`
const DEV_PASS = 'QaDevPass#2026'
const ADMIN_PASS = 'QaAdminPass#2026'
const USER_PASS = 'QaUserPass#2026'

// 1x1 PNG valid (magic bytes 89 50 4E 47 0D 0A 1A 0A)
const VALID_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)
// Minimal valid OOXML DOCX buffer
const VALID_DOCX_BUF = (() => {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file('word/document.xml', '<w:document/>')
  return zip.generate({ type: 'nodebuffer' })
})()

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
  throw new Error('Server uji tidak siap dalam batas waktu.')
}

async function loginAs(username, password) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

describe('SiDANDI Live Isolated Backend QA Suite', () => {
  let freshBootAdminStatus = 0
  let freshBootUserStatus = 0

  before(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sidandi-qa-'))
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
        R2_ACCOUNT_ID: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET_NAME: '',
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        SIDANDI_SKIP_PDF_DETECT: '1',
        NODE_ENV: 'development',
        SIDANDI_ENV: 'development',
        SIDANDI_DEV_PASSWORD: DEV_PASS,
        SIDANDI_ADMIN_PASSWORD: ADMIN_PASS,
        SIDANDI_USER_PASSWORD: USER_PASS,
        SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: JSON.stringify({
          dev: { nkp: 'admin', phl: 'admin' },
          admin: { nkp: 'admin', phl: 'admin' },
          user: { nkp: 'user', phl: 'user' },
          'qa.staff': { nkp: 'user', phl: 'user' },
        }),
      },
      stdio: 'pipe',
    })

    await waitForServerReady()
    // Verifikasi OOD-4.1-2: cold boot hanya seed akun dev, tidak auto-seed admin/user
    freshBootAdminStatus = (await loginAs('admin', ADMIN_PASS)).status
    freshBootUserStatus = (await loginAs('user', USER_PASS)).status
    const devBoot = await loginAs('dev', DEV_PASS)
    assert.equal(devBoot.status, 200, `Boot dev login gagal: ${JSON.stringify(devBoot.data)}`)
    for (const [username, password, role] of [
      ['admin', ADMIN_PASS, 'admin'],
      ['user', USER_PASS, 'user'],
    ]) {
      const createRes = await fetch(`${BASE_URL}/api/accounts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${devBoot.data.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username, password, role }),
      })
      assert.equal(createRes.status, 200, `Fixture akun ${username} gagal dibuat`)
    }
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 300))
      if (!serverProc.killed) serverProc.kill('SIGKILL')
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('1. Health check, Security Headers (CSP, X-Frame-Options, nosniff) & CORS origin whitelist', async () => {
    const resAllowed = await fetch(`${BASE_URL}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    })
    assert.equal(resAllowed.status, 200)
    const body = await resAllowed.json()
    assert.equal(body.ok, true)
    assert.equal(resAllowed.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(resAllowed.headers.get('x-frame-options'), 'DENY')
    assert.equal(resAllowed.headers.get('referrer-policy'), 'same-origin')
    assert.equal(resAllowed.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    const csp = resAllowed.headers.get('content-security-policy') || ''
    assert.match(csp, /object-src 'none'/)
    assert.match(csp, /frame-ancestors 'none'/)

    const resEvil = await fetch(`${BASE_URL}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example.com' },
    })
    assert.equal(resEvil.headers.get('access-control-allow-origin'), null)
  })

  it('2. Unauthenticated requests ditolak 401 di seluruh endpoint terproteksi', async () => {
    const protectedRoutes = [
      '/api/accounts',
      '/api/profile',
      '/api/companies/context',
      '/api/templates',
      '/api/users/online',
      '/api/diag',
      '/api/auth/policies',
      '/api/auth/company-access',
      '/api/auth/elevations',
    ]
    for (const route of protectedRoutes) {
      const res = await fetch(`${BASE_URL}${route}`)
      assert.equal(res.status, 401, `Harusnya 401 untuk ${route}, dapat ${res.status}`)
    }
  })

  it('2b. Cold boot tidak auto-seed akun admin/user (OOD-4.1-2)', () => {
    assert.equal(freshBootAdminStatus, 401)
    assert.equal(freshBootUserStatus, 401)
  })

  it('3. Single Active Session & Logout invalidation bekerja ketat', async () => {
    const first = await loginAs('user', USER_PASS)
    assert.equal(first.status, 200)
    assert.ok(first.data.token)

    // Login kedua untuk akun sama -> sesi pertama harus otomatis mati (401)
    const second = await loginAs('user', USER_PASS)
    assert.equal(second.status, 200)
    assert.notEqual(second.data.token, first.data.token)

    const oldCheck = await fetch(`${BASE_URL}/api/profile`, {
      headers: { Authorization: `Bearer ${first.data.token}` },
    })
    assert.equal(oldCheck.status, 401)

    const newCheck = await fetch(`${BASE_URL}/api/profile`, {
      headers: { Authorization: `Bearer ${second.data.token}` },
    })
    assert.equal(newCheck.status, 200)

    // Logout -> token aktif harus langsung tidak berlaku (401)
    const logoutRes = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${second.data.token}` },
    })
    assert.equal(logoutRes.status, 200)

    const afterLogout = await fetch(`${BASE_URL}/api/profile`, {
      headers: { Authorization: `Bearer ${second.data.token}` },
    })
    assert.equal(afterLogout.status, 401)
  })

  it('4. Brute-Force Protection & Account Lockout (429 setelah 5 gagal)', async () => {
    const target = 'lockout_probe_user'
    for (let i = 0; i < 5; i++) {
      const res = await loginAs(target, 'WrongPass#999')
      assert.equal(res.status, 401)
    }
    const locked = await loginAs(target, 'WrongPass#999')
    assert.equal(locked.status, 429)
  })

  it('5. RBAC & Account Validation (user vs admin vs dev)', async () => {
    const userLogin = await loginAs('user', USER_PASS)
    const adminLogin = await loginAs('admin', ADMIN_PASS)
    const devLogin = await loginAs('dev', DEV_PASS)

    // USER ditolak 403 di rute Admin & DEV
    for (const [method, route] of [
      ['GET', '/api/accounts'],
      ['GET', '/api/users/online'],
      ['GET', '/api/diag'],
      ['GET', '/api/auth/policies'],
      ['GET', '/api/auth/company-access'],
      ['POST', '/api/templates/folder'],
    ]) {
      const res = await fetch(`${BASE_URL}${route}`, {
        method,
        headers: {
          Authorization: `Bearer ${userLogin.data.token}`,
          'Content-Type': 'application/json',
        },
        body: method === 'POST' ? JSON.stringify({ jenis: 'CV', folder: 'Test' }) : undefined,
      })
      assert.equal(res.status, 403, `USER harus 403 di ${method} ${route}`)
    }

    // ADMIN boleh /api/users/online (200), namun ditolak 403 di /api/diag (OOD-4.1-4) & rute khusus DEV
    const adminOnline = await fetch(`${BASE_URL}/api/users/online`, {
      headers: { Authorization: `Bearer ${adminLogin.data.token}` },
    })
    assert.equal(adminOnline.status, 200)

    const adminDiag = await fetch(`${BASE_URL}/api/diag`, {
      headers: { Authorization: `Bearer ${adminLogin.data.token}` },
    })
    assert.equal(adminDiag.status, 403)

    const adminAccounts = await fetch(`${BASE_URL}/api/accounts`, {
      headers: { Authorization: `Bearer ${adminLogin.data.token}` },
    })
    assert.equal(adminAccounts.status, 403)

    // DEV validasi pembuatan akun: tolak 'guest', password lemah (<8), buat akun valid, tolak duplikat (409)
    const devHeaders = {
      Authorization: `Bearer ${devLogin.data.token}`,
      'Content-Type': 'application/json',
    }
    const guestRes = await fetch(`${BASE_URL}/api/accounts`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ username: 'guest', password: 'Password123', role: 'user' }),
    })
    assert.equal(guestRes.status, 400)

    const weakRes = await fetch(`${BASE_URL}/api/accounts`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ username: 'qa.staff', password: '123', role: 'user' }),
    })
    assert.equal(weakRes.status, 400)

    const createOk = await fetch(`${BASE_URL}/api/accounts`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        username: 'qa.staff',
        password: 'StaffPassword#1',
        role: 'user',
        namaLengkap: 'QA Staff Uji',
      }),
    })
    assert.equal(createOk.status, 200)

    const createDup = await fetch(`${BASE_URL}/api/accounts`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        username: 'qa.staff',
        password: 'StaffPassword#1',
        role: 'user',
      }),
    })
    assert.equal(createDup.status, 409)
  })

  it('6. Profile, Ganti Password, & Multi-Company Context Header Enforcement', async () => {
    const login = await loginAs('qa.staff', 'StaffPassword#1')
    assert.equal(login.status, 200)
    const headers = {
      Authorization: `Bearer ${login.data.token}`,
      'Content-Type': 'application/json',
    }

    // Tolak password baru < 8 karakter
    const shortPass = await fetch(`${BASE_URL}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        namaLengkap: 'QA Staff Updated',
        currentPassword: 'StaffPassword#1',
        newPassword: 'short',
      }),
    })
    assert.equal(shortPass.status, 400)

    // Tolak password saat ini salah
    const wrongCur = await fetch(`${BASE_URL}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        namaLengkap: 'QA Staff Updated',
        currentPassword: 'WrongCurrent#1',
        newPassword: 'NewStaffPass#2',
      }),
    })
    assert.equal(wrongCur.status, 400)

    // Berhasil ubah nama & password
    const okPut = await fetch(`${BASE_URL}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        namaLengkap: 'QA Staff Updated',
        currentPassword: 'StaffPassword#1',
        newPassword: 'NewStaffPass#2',
      }),
    })
    assert.equal(okPut.status, 200)

    // Password lama gagal, password baru berhasil
    assert.equal((await loginAs('qa.staff', 'StaffPassword#1')).status, 401)
    const relogin = await loginAs('qa.staff', 'NewStaffPass#2')
    assert.equal(relogin.status, 200)

    // Multi-company context: NKP, PHL, dan penolakan eksplisit 403 untuk X-Company-Id tidak valid (OOD-4.1-3)
    const ctxPhl = await fetch(`${BASE_URL}/api/companies/context`, {
      headers: { Authorization: `Bearer ${relogin.data.token}`, 'X-Company-Id': 'phl' },
    }).then((r) => r.json())
    assert.equal(ctxPhl.activeCompanyId, 'phl')
    assert.equal(ctxPhl.activeCompanyCode, 'PHL')

    const ctxEvilRes = await fetch(`${BASE_URL}/api/companies/context`, {
      headers: { Authorization: `Bearer ${relogin.data.token}`, 'X-Company-Id': 'evil_tenant' },
    })
    assert.equal(ctxEvilRes.status, 403)
    const ctxEvilBody = await ctxEvilRes.json()
    assert.equal(ctxEvilBody.code, 'TENANT_ACCESS_DENIED')
  })

  it('7. Input Validation, Malformed JSON (400), Payload Limit (413), Path Traversal & File Magic Bytes', async () => {
    const devLogin = await loginAs('dev', DEV_PASS)
    const auth = { Authorization: `Bearer ${devLogin.data.token}` }

    // Malformed JSON -> 400 (bukan 500)
    const badJson = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    })
    assert.equal(badJson.status, 400)

    // Payload melebihi batas 16 KB pada /api/auth/login -> 413
    const hugeBody = JSON.stringify({ username: 'dev', password: 'x'.repeat(20 * 1024) })
    const tooBig = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    })
    assert.equal(tooBig.status, 413)

    // Path Traversal ditolak
    const travId = Buffer.from('../../package.json').toString('base64url')
    const travTpl = await fetch(`${BASE_URL}/api/templates/file?id=${travId}`, { headers: auth })
    assert.ok([400, 404].includes(travTpl.status))

    const travTtd = await fetch(`${BASE_URL}/api/ttd/file?key=${encodeURIComponent('TTD/../../package.json')}`, {
      headers: auth,
    })
    assert.ok([400, 404].includes(travTtd.status))

    // Upload fake DOCX (<script> tanpa magic bytes PK) -> ditolak 400
    const fakeDocx = await fetch(`${BASE_URL}/api/templates/upload`, {
      method: 'POST',
      headers: {
        ...auth,
        'X-Jenis': 'CV',
        'X-Folder': 'QA',
        'X-Filename': 'xss.docx',
      },
      body: Buffer.from('<script>alert(1)</script>'),
    })
    assert.equal(fakeDocx.status, 400)

    // Upload valid DOCX (PK header) -> 200 & integritas SHA-256 download cocok 100%
    const okDocx = await fetch(`${BASE_URL}/api/templates/upload`, {
      method: 'POST',
      headers: {
        ...auth,
        'X-Jenis': 'CV',
        'X-Folder': 'QA',
        'X-Filename': 'qa_valid.docx',
      },
      body: VALID_DOCX_BUF,
    })
    assert.equal(okDocx.status, 200)
    const okDocxJson = await okDocx.json()
    assert.ok(okDocxJson.url)

    const downloaded = await fetch(`${BASE_URL}${okDocxJson.url}`, { headers: auth })
    assert.equal(downloaded.status, 200)
    const downBuf = Buffer.from(await downloaded.arrayBuffer())
    assert.equal(
      crypto.createHash('sha256').update(downBuf).digest('hex'),
      crypto.createHash('sha256').update(VALID_DOCX_BUF).digest('hex')
    )

    // Upload fake PNG -> ditolak 400; valid PNG -> 200 & round-trip identik
    const fakePng = await fetch(`${BASE_URL}/api/ttd/upload?name=${encodeURIComponent('QA Palsu')}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'image/png' },
      body: Buffer.from('not-a-png'),
    })
    assert.equal(fakePng.status, 400)

    const okPng = await fetch(`${BASE_URL}/api/ttd/upload?name=${encodeURIComponent('QA Valid')}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'image/png' },
      body: VALID_PNG_BUF,
    })
    assert.equal(okPng.status, 200)
    const okPngJson = await okPng.json()
    assert.ok(okPngJson.url)
    const gotPng = await fetch(`${BASE_URL}${okPngJson.url}`, { headers: auth })
    assert.equal(gotPng.status, 200)
    const gotPngBuf = Buffer.from(await gotPng.arrayBuffer())
    assert.equal(Buffer.compare(gotPngBuf, VALID_PNG_BUF), 0)
  })

  it('8. Concurrency, Race Condition & Load Benchmark (100 request paralel tanpa 500 & tanpa korupsi file)', async () => {
    const devLogin = await loginAs('dev', DEV_PASS)
    const token = devLogin.data.token
    const auth = { Authorization: `Bearer ${token}` }

    const total = 100
    const latencies = []
    const t0 = performance.now()

    const tasks = Array.from({ length: total }, (_, idx) => async () => {
      const start = performance.now()
      let res
      if (idx % 5 === 0) {
        // 20 penulisan paralel ke activity-logs.json untuk uji race condition & file lock
        res = await fetch(`${BASE_URL}/api/activity-logs`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json', 'X-Company-Id': idx % 2 === 0 ? 'nkp' : 'phl' },
          body: JSON.stringify({
            id: `QA-CONC-${idx}`,
            category: 'sistem',
            action: 'Load Test Write',
            detail: `Request paralel #${idx}`,
          }),
        })
      } else if (idx % 5 === 1) {
        res = await fetch(`${BASE_URL}/api/companies/context`, {
          headers: { ...auth, 'X-Company-Id': idx % 2 === 0 ? 'nkp' : 'phl' },
        })
      } else if (idx % 5 === 2) {
        res = await fetch(`${BASE_URL}/api/profile`, { headers: auth })
      } else if (idx % 5 === 3) {
        res = await fetch(`${BASE_URL}/api/templates`, { headers: auth })
      } else {
        res = await fetch(`${BASE_URL}/api/health`)
      }
      latencies.push(performance.now() - start)
      return res.status
    })

    const statuses = await Promise.all(tasks.map((fn) => fn()))
    const elapsedMs = performance.now() - t0
    const failed = statuses.filter((s) => s !== 200)
    assert.equal(failed.length, 0, `Ada ${failed.length} request gagal: ${failed.slice(0, 5)}`)

    // Verifikasi file activity-logs.json tetap JSON valid dan mencatat seluruh 20 write paralel
    const logsRaw = await fs.readFile(path.join(tempRoot, 'data', 'activity-logs.json'), 'utf8')
    const logsParsed = JSON.parse(logsRaw)
    assert.equal(logsParsed.length, 20)

    latencies.sort((a, b) => a - b)
    const p50 = latencies[Math.floor(latencies.length * 0.5)]
    const p95 = latencies[Math.floor(latencies.length * 0.95)]
    const p99 = latencies[Math.floor(latencies.length * 0.99)]
    const rps = (total / (elapsedMs / 1000)).toFixed(1)

    const diag = await fetch(`${BASE_URL}/api/diag`, { headers: auth }).then((r) => r.json())
    console.log(
      `[QA LOAD BENCHMARK] ${total} concurrent reqs in ${elapsedMs.toFixed(1)}ms (${rps} req/s) | p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms p99=${p99.toFixed(1)}ms | RSS=${diag.memoryMb?.rss}MB Heap=${diag.memoryMb?.heapUsed}MB`
    )
    assert.ok(p95 < 2000, `p95 terlalu tinggi: ${p95}ms`)
  })

  it('9. Negative Testing — Hidden/Non-UI Backend Endpoints & Cross-Prefix R2 Key Escape', async () => {
    const userLogin = await loginAs('user', USER_PASS)
    const adminLogin = await loginAs('admin', ADMIN_PASS)
    const userAuth = { Authorization: `Bearer ${userLogin.data.token}` }
    const adminAuth = { Authorization: `Bearer ${adminLogin.data.token}` }

    // 1. USER memanggil endpoint non-UI / admin-only secara langsung -> 403
    const userUploadArchive = await fetch(`${BASE_URL}/api/templates/upload-archive`, {
      method: 'POST',
      headers: userAuth,
      body: Buffer.from('fake'),
    })
    assert.equal(userUploadArchive.status, 403)

    const userUploadTpl = await fetch(`${BASE_URL}/api/templates/upload`, {
      method: 'POST',
      headers: { ...userAuth, 'X-Jenis': 'CV', 'X-Folder': 'Hack', 'X-Filename': 'h.docx' },
      body: VALID_DOCX_BUF,
    })
    assert.equal(userUploadTpl.status, 403)

    const userUploadTtd = await fetch(`${BASE_URL}/api/ttd/upload?name=Hack`, {
      method: 'POST',
      headers: { ...userAuth, 'Content-Type': 'image/png' },
      body: VALID_PNG_BUF,
    })
    assert.equal(userUploadTtd.status, 403)

    // 2. USER mencoba mengintip kuota AI role 'dev' via query param -> server paksa ke 'user'
    const aiUsageProbe = await fetch(`${BASE_URL}/api/ai/usage?role=dev`, { headers: userAuth })
    assert.equal(aiUsageProbe.status, 200)
    const aiUsageBody = await aiUsageProbe.json()
    assert.equal(aiUsageBody.role, 'user')

    // 3. ADMIN mencoba memanggil endpoint khusus DEV yang disembunyikan di UI -> 403
    for (const [method, route, payload] of [
      ['POST', '/api/auth/users/dev/reset-2fa', {}],
      ['PUT', '/api/auth/policies', { role: 'dev', totpPolicy: 'off', trustDays: 30 }],
      ['PUT', '/api/auth/company-access', { username: 'user', companyRoles: { nkp: 'dev' } }],
    ]) {
      const res = await fetch(`${BASE_URL}${route}`, {
        method,
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      assert.equal(res.status, 403, `ADMIN harus ditolak 403 di ${method} ${route}`)
    }

    // 4. Upaya mengakses R2 object key perusahaan lain (Archive/phl/...) via endpoint template & TTD -> 400
    const r2ArchiveEscapeId = Buffer.from('r2:Archive/phl/Siti/Dokumen_Rahasia.docx').toString('base64url')
    const tplR2Escape = await fetch(`${BASE_URL}/api/templates/file?id=${r2ArchiveEscapeId}`, {
      headers: userAuth,
    })
    assert.equal(tplR2Escape.status, 400)

    const r2TraversalId = Buffer.from('r2:templates/../Archive/phl/Dokumen_Rahasia.docx').toString('base64url')
    const tplR2Trav = await fetch(`${BASE_URL}/api/templates/file?id=${r2TraversalId}`, {
      headers: userAuth,
    })
    assert.equal(tplR2Trav.status, 400)

    const ttdArchiveEscape = await fetch(
      `${BASE_URL}/api/ttd/file?key=${encodeURIComponent('Archive/phl/Siti/Dokumen_Rahasia.docx')}`,
      { headers: userAuth }
    )
    assert.equal(ttdArchiveEscape.status, 400)
  })
})
