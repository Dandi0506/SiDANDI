// Phase 2B Step 4 — Project Field Configuration Unit & Live PostgreSQL Integration Suite
// Tests:
// - Unit: isValidIanaTimezone & validateProjectFieldConfig (timezone, lat/lng pairing & bounds,
//         geofenceRadiusM 25..10000, startDate/endDate validation, unset null vs defaults, partial PUT preservation)
// - Live PG: POST/PUT/GET /api/projects on Supabase Dev with DATE serialization (no UTC day-shift),
//            validation 400s, read-only user 403, and cross-tenant isolation
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createPool } from '../db/connect.mjs'
import { isValidIanaTimezone, validateProjectFieldConfig } from '../server/routes/projects.mjs'

const PORT = 3432
const BASE = `http://127.0.0.1:${PORT}`
const RUN_TAG = `p2b_s4_${Date.now().toString(36)}`
const PASS = 'Step4Live#2026'

function hashPw(pw) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(pw, salt, 64)
  return { salt: salt.toString('hex'), hash: hash.toString('hex') }
}

async function loginWeb(username, password = PASS) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const d = await res.json()
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(d)}`)
  return d.token
}

describe('Phase 2B Step 4 — Project Field Configuration Unit Tests', () => {
  it('validates IANA timezones accurately', () => {
    assert.equal(isValidIanaTimezone('Asia/Jakarta'), true)
    assert.equal(isValidIanaTimezone('Asia/Makassar'), true)
    assert.equal(isValidIanaTimezone('Asia/Jayapura'), true)
    assert.equal(isValidIanaTimezone('UTC'), true)
    assert.equal(isValidIanaTimezone(''), false)
    assert.equal(isValidIanaTimezone('Mars/Olympus'), false)
    assert.equal(isValidIanaTimezone('A'.repeat(41)), false)
  })

  it('applies defaults and keeps unset coordinates/dates as null', () => {
    const res = validateProjectFieldConfig({})
    assert.equal(res.ok, true)
    assert.deepEqual(res.config, {
      timezone: 'Asia/Jakarta',
      siteLat: null,
      siteLng: null,
      geofenceRadiusM: 250,
      startDate: null,
      endDate: null,
    })
  })

  it('enforces paired coordinates and valid lat/lng ranges', () => {
    assert.equal(validateProjectFieldConfig({ siteLat: -6.2 }).ok, false)
    assert.equal(validateProjectFieldConfig({ siteLng: 106.8 }).ok, false)
    assert.equal(validateProjectFieldConfig({ siteLat: -90.1, siteLng: 106.8 }).ok, false)
    assert.equal(validateProjectFieldConfig({ siteLat: 90.1, siteLng: 106.8 }).ok, false)
    assert.equal(validateProjectFieldConfig({ siteLat: -6.2, siteLng: -180.1 }).ok, false)
    assert.equal(validateProjectFieldConfig({ siteLat: -6.2, siteLng: 180.1 }).ok, false)

    const okRes = validateProjectFieldConfig({ siteLat: -6.2, siteLng: 106.816666 })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.config.siteLat, -6.2)
    assert.equal(okRes.config.siteLng, 106.816666)
  })

  it('enforces geofenceRadiusM integer bounds 25..10000', () => {
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: 24 }).ok, false)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: 10001 }).ok, false)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: 150.5 }).ok, false)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: '' }).ok, false)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: null }).ok, false)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: 25 }).ok, true)
    assert.equal(validateProjectFieldConfig({ geofenceRadiusM: 10000 }).ok, true)
  })

  it('enforces YYYY-MM-DD date format and endDate >= startDate', () => {
    assert.equal(validateProjectFieldConfig({ startDate: '2026-02-30' }).ok, false)
    assert.equal(validateProjectFieldConfig({ startDate: '2026-06-10', endDate: '2026-06-09' }).ok, false)
    const sameDay = validateProjectFieldConfig({ startDate: '2026-06-10', endDate: '2026-06-10' })
    assert.equal(sameDay.ok, true)
    assert.equal(sameDay.config.startDate, '2026-06-10')
    assert.equal(sameDay.config.endDate, '2026-06-10')
  })

  it('preserves existing values on partial PUT when fields are omitted', () => {
    const existing = {
      timezone: 'Asia/Makassar',
      site_lat: '-5.147665',
      site_lng: '119.432732',
      geofence_radius_m: 400,
      start_date: new Date(2026, 2, 1), // local midnight 2026-03-01 (as node-postgres returns)
      end_date: new Date(2026, 11, 31), // local midnight 2026-12-31
    }
    const res = validateProjectFieldConfig({}, existing)
    assert.equal(res.ok, true)
    assert.deepEqual(res.config, {
      timezone: 'Asia/Makassar',
      siteLat: -5.147665,
      siteLng: 119.432732,
      geofenceRadiusM: 400,
      startDate: '2026-03-01',
      endDate: '2026-12-31',
    })
  })
})

describe('Phase 2B Step 4 — Project Field Configuration Live PostgreSQL Integration (Supabase Dev)', () => {
  let pool = null
  let serverProc = null
  let tmpRoot = ''

  const u = {
    adminNkp: `${RUN_TAG}_adm_nkp`,
    adminPhl: `${RUN_TAG}_adm_phl`,
    userNkp: `${RUN_TAG}_usr_nkp`,
  }
  const tok = {}
  const createdProjIds = []

  before(async () => {
    pool = await createPool()
    assert.ok(process.env.DATABASE_URL, 'DATABASE_URL wajib tersedia.')
    assert.notEqual(process.env.NODE_ENV, 'production', 'Dilarang di production.')

    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-p2b-s4-'))
    const dataDir = path.join(tmpRoot, 'data')
    const templatesDir = path.join(tmpRoot, 'templates')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(templatesDir, { recursive: true })

    serverProc = spawn(process.execPath, ['preview-server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        SIDANDI_DATA_DIR: dataDir,
        SIDANDI_TEMPLATES_DIR: templatesDir,
        SIDANDI_SKIP_PDF_DETECT: '1',
        R2_ENDPOINT: '',
        R2_ACCESS_KEY_ID: '',
        R2_SECRET_ACCESS_KEY: '',
        R2_BUCKET_NAME: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${BASE}/api/health`)
        if (r.status === 200) break
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 200))
    }

    const pw = hashPw(PASS)
    const users = [
      { username: u.adminNkp, role: 'admin', company: 'nkp' },
      { username: u.adminPhl, role: 'admin', company: 'phl' },
      { username: u.userNkp, role: 'user', company: 'nkp' },
    ]
    for (const acc of users) {
      await pool.query(
        `INSERT INTO accounts (username, role, nama_lengkap, salt, hash, created_by)
         VALUES ($1, $2, $3, $4, $5, 'test_s4')`,
        [acc.username, acc.role, `Test ${acc.username}`, pw.salt, pw.hash]
      )
      await pool.query(
        `INSERT INTO account_companies (username, company_id, role)
         VALUES ($1, $2, $3)`,
        [acc.username, acc.company, acc.role]
      )
    }

    tok.adminNkp = await loginWeb(u.adminNkp)
    tok.adminPhl = await loginWeb(u.adminPhl)
    tok.userNkp = await loginWeb(u.userNkp)
  })

  after(async () => {
    if (serverProc) {
      serverProc.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 400))
    }
    if (pool) {
      const usernames = Object.values(u)
      try {
        await pool.query(`DELETE FROM sessions WHERE username = ANY($1::text[]) OR username LIKE 'p2b_s4_%'`, [usernames]).catch(() => {})
        await pool.query(`DELETE FROM activity_logs WHERE actor = ANY($1::text[]) OR actor LIKE 'p2b_s4_%'`, [usernames]).catch(() => {})
        if (createdProjIds.length > 0) {
          await pool.query(`DELETE FROM projects WHERE id = ANY($1::int[])`, [createdProjIds])
        }
        await pool.query(`DELETE FROM projects WHERE kode LIKE 'S4-p2b_s4_%'`)
        await pool.query(`DELETE FROM account_companies WHERE username = ANY($1::text[]) OR username LIKE 'p2b_s4_%'`, [usernames])
        await pool.query(`DELETE FROM accounts WHERE username = ANY($1::text[]) OR username LIKE 'p2b_s4_%'`, [usernames])
      } finally {
        await pool.end()
      }
    }
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('POST /api/projects saves Field config & serializes DATE without UTC day-shift', async () => {
    const res = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: `Proyek Field Config ${RUN_TAG}`,
        pic: 'PIC Test',
        periode: 'Mar - Des 2026',
        progres: 15,
        status: 'Berjalan',
        timezone: 'Asia/Makassar',
        siteLat: -5.147665,
        siteLng: 119.432732,
        geofenceRadiusM: 350,
        startDate: '2026-03-01',
        endDate: '2026-12-31',
      }),
    })
    assert.equal(res.status, 201)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.ok(data.project?.id > 0)
    createdProjIds.push(data.project.id)

    assert.equal(data.project.timezone, 'Asia/Makassar')
    assert.equal(data.project.siteLat, -5.147665)
    assert.equal(data.project.siteLng, 119.432732)
    assert.equal(data.project.geofenceRadiusM, 350)
    assert.equal(data.project.startDate, '2026-03-01')
    assert.equal(data.project.endDate, '2026-12-31')
  })

  it('PUT /api/projects/:id preserves Field config on partial update and allows updating/clearing', async () => {
    const projectId = createdProjIds[0]
    assert.ok(projectId)

    // Partial PUT without Field config keys must preserve existing values
    const partialRes = await fetch(`${BASE}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: `Proyek Field Config ${RUN_TAG} Updated`,
        pic: 'PIC Test',
        periode: 'Mar - Des 2026',
        progres: 40,
        status: 'Berjalan',
      }),
    })
    assert.equal(partialRes.status, 200)
    const partialData = await partialRes.json()
    assert.equal(partialData.project.timezone, 'Asia/Makassar')
    assert.equal(partialData.project.siteLat, -5.147665)
    assert.equal(partialData.project.siteLng, 119.432732)
    assert.equal(partialData.project.geofenceRadiusM, 350)
    assert.equal(partialData.project.startDate, '2026-03-01')
    assert.equal(partialData.project.endDate, '2026-12-31')

    // Explicit PUT changing timezone, clearing coordinates, updating radius & dates
    const updateRes = await fetch(`${BASE}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: `Proyek Field Config ${RUN_TAG} Updated`,
        pic: 'PIC Test',
        periode: 'Apr - Nov 2026',
        progres: 50,
        status: 'Berjalan',
        timezone: 'Asia/Jayapura',
        siteLat: null,
        siteLng: null,
        geofenceRadiusM: 500,
        startDate: '2026-04-15',
        endDate: '2026-11-30',
      }),
    })
    assert.equal(updateRes.status, 200)
    const updateData = await updateRes.json()
    assert.equal(updateData.project.timezone, 'Asia/Jayapura')
    assert.equal(updateData.project.siteLat, null)
    assert.equal(updateData.project.siteLng, null)
    assert.equal(updateData.project.geofenceRadiusM, 500)
    assert.equal(updateData.project.startDate, '2026-04-15')
    assert.equal(updateData.project.endDate, '2026-11-30')

    // Verify GET /api/projects returns exact serialized dates & null coordinates
    const listRes = await fetch(`${BASE}/api/projects`, {
      headers: {
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
    })
    assert.equal(listRes.status, 200)
    const listData = await listRes.json()
    const found = (listData.projects || []).find((p) => p.id === projectId)
    assert.ok(found)
    assert.equal(found.timezone, 'Asia/Jayapura')
    assert.equal(found.siteLat, null)
    assert.equal(found.siteLng, null)
    assert.equal(found.geofenceRadiusM, 500)
    assert.equal(found.startDate, '2026-04-15')
    assert.equal(found.endDate, '2026-11-30')
  })

  it('rejects invalid Field config payloads with HTTP 400', async () => {
    const badPayloads = [
      { timezone: 'Invalid/Zone' },
      { siteLat: -6.2, siteLng: null },
      { geofenceRadiusM: 10 },
      { geofenceRadiusM: 20000 },
      { startDate: '2026-08-10', endDate: '2026-08-01' },
    ]
    for (const extra of badPayloads) {
      const res = await fetch(`${BASE}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tok.adminNkp}`,
          'X-Company-Id': 'nkp',
        },
        body: JSON.stringify({
          kode: `S4-${RUN_TAG}-BAD`,
          nama: 'Proyek Invalid Config',
          ...extra,
        }),
      })
      assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(extra)}, got ${res.status}`)
    }
  })

  it('enforces role and cross-tenant isolation on Project Field Configuration', async () => {
    const projectId = createdProjIds[0]
    assert.ok(projectId)

    // Read-only user cannot mutate project config
    const userRes = await fetch(`${BASE}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.userNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: 'Attempt By User',
        timezone: 'Asia/Jakarta',
      }),
    })
    assert.equal(userRes.status, 403)

    // PHL admin cannot mutate NKP project (neither with X-Company-Id: phl nor spoofed nkp)
    const phlScopedRes = await fetch(`${BASE}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminPhl}`,
        'X-Company-Id': 'phl',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: 'Cross Tenant Attempt',
        timezone: 'Asia/Jakarta',
      }),
    })
    assert.ok(phlScopedRes.status === 403 || phlScopedRes.status === 404, `Expected 403/404, got ${phlScopedRes.status}`)

    const phlSpoofRes = await fetch(`${BASE}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminPhl}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S4-${RUN_TAG}-1`,
        nama: 'Spoofed Tenant Attempt',
        timezone: 'Asia/Jakarta',
      }),
    })
    assert.equal(phlSpoofRes.status, 403)
  })
})
