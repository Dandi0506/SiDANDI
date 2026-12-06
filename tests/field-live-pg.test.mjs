// Live PostgreSQL Integration Test Suite for SiDANDI Field Phase 2A (/api/v1/field/*)
// Executes real HTTP requests against preview-server.mjs connected to Supabase Development.
// Uses isolated namespace (__p2a_live_*) and guaranteed cleanup in after() without touching existing data.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createPool } from '../db/connect.mjs'

const PORT = 3429
const BASE = `http://127.0.0.1:${PORT}`
const RUN_TAG = `p2a_${Date.now().toString(36)}`
const TEST_PASS = 'LivePgPass#2026'

// Minimal valid 1x1 JPEG bytes (magic FF D8 FF E0)
const VALID_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]).toString('base64')

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, 64)
  return { salt: salt.toString('hex'), hash: hash.toString('hex') }
}

function isoDateOffset(daysOffset) {
  const d = new Date(Date.now() + daysOffset * 86400000)
  return d.toISOString().slice(0, 10)
}

async function loginField(username, password, deviceId = 'live-dev-01') {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, clientType: 'field', deviceId }),
  })
  const data = await res.json()
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(data)}`)
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0]
  return { token: data.token, cookie, data }
}

describe('SiDANDI Field Phase 2A — Live PostgreSQL Integration Suite (Supabase Dev)', () => {
  let pool = null
  let serverProc = null
  let tmpRoot = ''

  const usernames = {
    adminNkp: `${RUN_TAG}_admin_nkp`,
    adminPhl: `${RUN_TAG}_admin_phl`,
    se: `${RUN_TAG}_se`,
    op: `${RUN_TAG}_op`,
    ta: `${RUN_TAG}_ta`,
  }

  const created = {
    employeeIds: [],
    projectIds: [],
    assignmentIds: [],
  }

  const tokens = {}
  let nkpProjId = null
  let phlProjId = null
  let taEmpId = null
  let seEmpId = null
  let opEmpId = null
  let taAssignmentId = null
  let seAssignmentId = null
  let opAssignmentId = null
  let stagedMediaId = null
  let tsMediaId = null
  let createdTimesheetId = null
  let seTimesheetId = null

  before(async () => {
    pool = await createPool()
    assert.ok(process.env.DATABASE_URL, 'DATABASE_URL wajib tersedia untuk Live PG test.')
    assert.notEqual(process.env.NODE_ENV, 'production', 'Live PG test dilarang berjalan pada production.')

    // Seed isolated test employees
    const insertEmp = async (suffix, nama, jabatan, homeCompany) => {
      const { rows } = await pool.query(
        `insert into employees (kode_unik, nama, nip, jabatan, unit, status, home_company_id)
         values ($1, $2, $3, $4, 'Lapangan', 'Aktif', $5)
         returning id`,
        [`${RUN_TAG}_${suffix}`.slice(0, 32), nama, `NIP-${RUN_TAG}-${suffix}`, jabatan, homeCompany]
      )
      created.employeeIds.push(rows[0].id)
      return rows[0].id
    }

    seEmpId = await insertEmp('se', 'Test SE Budi', 'Supervisor Engineer', 'nkp')
    opEmpId = await insertEmp('op', 'Test Op Andi', 'Operator Komputer', 'nkp')
    taEmpId = await insertEmp('ta', 'Test TA Citra', 'Tenaga Ahli Sipil', 'nkp')

    // Seed isolated test projects (NKP in WITA Asia/Makassar + PHL in WIB Asia/Jakarta)
    const { rows: pNkp } = await pool.query(
      `insert into projects (kode, nama, pic, periode, progres, status, company_id, timezone, site_lat, site_lng, geofence_radius_m, start_date, end_date)
       values ($1, 'Proyek Uji Field NKP', 'Budi', '2026', 10, 'Berjalan', 'nkp', 'Asia/Makassar', -6.2000, 106.8000, 250, $2, $3)
       returning id`,
      [`${RUN_TAG}_PNKP`.slice(0, 50), isoDateOffset(-40), isoDateOffset(40)]
    )
    nkpProjId = pNkp[0].id
    created.projectIds.push(nkpProjId)

    const { rows: pPhl } = await pool.query(
      `insert into projects (kode, nama, pic, periode, progres, status, company_id, timezone, start_date, end_date)
       values ($1, 'Proyek Uji Field PHL', 'Dedi', '2026', 10, 'Berjalan', 'phl', 'Asia/Jakarta', $2, $3)
       returning id`,
      [`${RUN_TAG}_PPHL`.slice(0, 50), isoDateOffset(-40), isoDateOffset(40)]
    )
    phlProjId = pPhl[0].id
    created.projectIds.push(phlProjId)

    // Boot isolated preview-server.mjs FIRST so ensureMultiCompanyTables does not cross-join our test accounts
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-live-pg-'))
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
        SIDANDI_ALLOWED_ORIGINS: `http://localhost:5173,${BASE}`,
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
        // booting
      }
      await new Promise((r) => setTimeout(r, 200))
    }

    // Seed isolated test accounts + strict single-tenant account_companies AFTER server boot
    const insertAcc = async (username, role, namaLengkap, empId, companyRoles) => {
      const cred = hashPasswordScrypt(TEST_PASS)
      await pool.query(
        `insert into accounts (username, role, nama_lengkap, salt, hash, created_by, employee_id)
         values ($1,$2,$3,$4,$5,'test_runner',$6)`,
        [username, role, namaLengkap, cred.salt, cred.hash, empId]
      )
      for (const [cid, r] of Object.entries(companyRoles)) {
        await pool.query(
          `insert into account_companies (username, company_id, role) values ($1,$2,$3)`,
          [username, cid, r]
        )
      }
    }

    await insertAcc(usernames.adminNkp, 'admin', 'Admin NKP Test', null, { nkp: 'admin' })
    await insertAcc(usernames.adminPhl, 'admin', 'Admin PHL Test', null, { phl: 'admin' })
    await insertAcc(usernames.se, 'user', 'SE Budi Test', seEmpId, { nkp: 'user' })
    await insertAcc(usernames.op, 'user', 'Op Andi Test', opEmpId, { nkp: 'user' })
    await insertAcc(usernames.ta, 'user', 'TA Citra Test', taEmpId, { nkp: 'user' })

    tokens.adminNkp = await loginField(usernames.adminNkp, TEST_PASS, 'dev-admin-nkp')
    tokens.adminPhl = await loginField(usernames.adminPhl, TEST_PASS, 'dev-admin-phl')
    tokens.se = await loginField(usernames.se, TEST_PASS, 'dev-se')
    tokens.op = await loginField(usernames.op, TEST_PASS, 'dev-op')
    tokens.ta = await loginField(usernames.ta, TEST_PASS, 'dev-ta')
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
      await new Promise((r) => setTimeout(r, 250))
    }
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    }
    if (pool) {
      const userList = Object.values(usernames)
      // Guaranteed reverse-FK cleanup of ONLY isolated test records
      if (created.employeeIds.length > 0) {
        await pool.query('delete from sync_logs where username = any($1::text[])', [userList]).catch(() => {})
        await pool.query('delete from approvals where actor_username = any($1::text[])', [userList]).catch(() => {})
        await pool
          .query(
            'delete from timesheet_entries where timesheet_id in (select id from timesheets where employee_id = any($1::int[]))',
            [created.employeeIds]
          )
          .catch(() => {})
        await pool.query('delete from timesheets where employee_id = any($1::int[])', [created.employeeIds]).catch(() => {})
        await pool.query('delete from attendances where employee_id = any($1::int[])', [created.employeeIds]).catch(() => {})
        await pool.query('delete from field_media where employee_id = any($1::int[])', [created.employeeIds]).catch(() => {})
        await pool
          .query('delete from project_assignments where employee_id = any($1::int[])', [created.employeeIds])
          .catch(() => {})
      }
      await pool.query('delete from sessions where username = any($1::text[])', [userList]).catch(() => {})
      await pool.query('delete from account_companies where username = any($1::text[])', [userList]).catch(() => {})
      await pool.query('delete from accounts where username = any($1::text[])', [userList]).catch(() => {})
      if (created.projectIds.length > 0) {
        await pool.query('delete from projects where id = any($1::int[])', [created.projectIds]).catch(() => {})
      }
      if (created.employeeIds.length > 0) {
        await pool.query('delete from employees where id = any($1::int[])', [created.employeeIds]).catch(() => {})
      }
      await pool.end()
    }
  })

  it('1. Auth Refresh + Device Binding (SEC-P2A-04) + Cookie-only Logout (SEC-P2A-03) against PostgreSQL', async () => {
    const tempLogin = await loginField(usernames.ta, TEST_PASS, 'dev-ta-temp')

    // Wrong device rejected
    const badDev = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: tempLogin.cookie,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'wrong-device',
        Origin: BASE,
      },
    })
    assert.equal(badDev.status, 401)

    // Correct device rotates cleanly
    const okRef = await fetch(`${BASE}/api/v1/field/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: tempLogin.cookie,
        'X-Requested-With': 'SiDANDI-Field',
        'X-Device-Id': 'dev-ta-temp',
        Origin: BASE,
      },
    })
    assert.equal(okRef.status, 200)
    const rotatedCookie = (okRef.headers.get('set-cookie') || '').split(';')[0]

    // Cookie-only logout revokes DB session row
    const logoutRes = await fetch(`${BASE}/api/v1/field/auth/logout`, {
      method: 'POST',
      headers: { Cookie: rotatedCookie },
    })
    assert.equal(logoutRes.status, 200)

    // Re-login TA for subsequent tests
    tokens.ta = await loginField(usernames.ta, TEST_PASS, 'dev-ta')
  })

  it('2. POST /assignments + SEC-P2A-01 (tolak lintas company) + GET /me & GET /assignments', async () => {
    // SEC-P2A-01: Admin NKP tries to assign PHL project under companyId='nkp' -> MUST fail 403
    const crossCoRes = await fetch(`${BASE}/api/v1/field/assignments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.adminNkp.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        companyId: 'nkp',
        projectId: phlProjId,
        employeeId: taEmpId,
        assignmentRole: 'primary',
        supervisorUsername: usernames.se,
        startDate: isoDateOffset(-10),
        endDate: isoDateOffset(20),
      }),
    })
    assert.equal(crossCoRes.status, 403)
    const crossCoBody = await crossCoRes.json()
    assert.equal(crossCoBody.code, 'PROJECT_COMPANY_MISMATCH')

    // Valid assignments for TA, SE, and Operator Komputer on NKP project
    const createAsn = async (employeeId, supervisorUsername, startOffset = -10, fieldRole = 'tenaga_ahli') => {
      const r = await fetch(`${BASE}/api/v1/field/assignments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokens.adminNkp.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          companyId: 'nkp',
          projectId: nkpProjId,
          employeeId,
          assignmentRole: 'primary',
          fieldRole,
          supervisorUsername,
          startDate: isoDateOffset(startOffset),
          endDate: isoDateOffset(20),
        }),
      })
      const d = await r.json()
      assert.equal(r.status, 201, JSON.stringify(d))
      created.assignmentIds.push(d.item.id)
      return d.item.id
    }

    taAssignmentId = await createAsn(taEmpId, usernames.se, -10, 'tenaga_ahli')
    opAssignmentId = await createAsn(opEmpId, usernames.se, -40, 'operator_komputer')
    seAssignmentId = await createAsn(seEmpId, null, -10, 'supervisor_engineer')

    // GET /me for TA returns active assignment
    const meRes = await fetch(`${BASE}/api/v1/field/me`, {
      headers: { Authorization: `Bearer ${tokens.ta.token}` },
    })
    assert.equal(meRes.status, 200)
    const meData = await meRes.json()
    assert.equal(meData.user.employeeId, taEmpId)
    assert.equal(meData.assignments.length, 1)
    assert.equal(meData.assignments[0].id, taAssignmentId)

    // GET /assignments for Operator Komputer sees project team; PHL admin sees 0 NKP assignments
    const opAsnRes = await fetch(`${BASE}/api/v1/field/assignments?projectId=${nkpProjId}`, {
      headers: { Authorization: `Bearer ${tokens.op.token}` },
    })
    const opAsnData = await opAsnRes.json()
    assert.equal(opAsnRes.status, 200)
    assert.equal(opAsnData.items.length, 3)

    const phlAsnRes = await fetch(`${BASE}/api/v1/field/assignments?projectId=${nkpProjId}`, {
      headers: { Authorization: `Bearer ${tokens.adminPhl.token}` },
    })
    const phlAsnData = await phlAsnRes.json()
    assert.equal(phlAsnRes.status, 200)
    assert.equal(phlAsnData.items.length, 0)
  })

  it('3. Media Reserve-First (staged -> attached), Retrieval & Size/MIME Validation', async () => {
    // Reject non-JPEG/WebP (e.g. PNG)
    const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64')
    const badMime = await fetch(`${BASE}/api/v1/field/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId: 'nkp', dataBase64: pngB64 }),
    })
    assert.equal(badMime.status, 400)

    // Upload valid JPEG for attendance selfie -> status 'staged'
    const upRes = await fetch(`${BASE}/api/v1/field/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId: 'nkp', dataBase64: VALID_JPEG_B64 }),
    })
    const upData = await upRes.json()
    assert.equal(upRes.status, 201, JSON.stringify(upData))
    assert.equal(upData.media.status, 'staged')
    stagedMediaId = upData.media.id

    // Upload second JPEG for timesheet evidence
    const upTsRes = await fetch(`${BASE}/api/v1/field/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId: 'nkp', dataBase64: VALID_JPEG_B64 }),
    })
    const upTsData = await upTsRes.json()
    assert.equal(upTsRes.status, 201)
    tsMediaId = upTsData.media.id

    // Owner retrieves binary JPEG (200); PHL admin denied (403)
    const getOwn = await fetch(`${BASE}/api/v1/field/media/${stagedMediaId}`, {
      headers: { Authorization: `Bearer ${tokens.ta.token}` },
    })
    assert.equal(getOwn.status, 200)
    assert.equal(getOwn.headers.get('content-type'), 'image/jpeg')

    const getPhl = await fetch(`${BASE}/api/v1/field/media/${stagedMediaId}`, {
      headers: { Authorization: `Bearer ${tokens.adminPhl.token}` },
    })
    assert.equal(getPhl.status, 403)
  })

  it('4. Attendance: Check-in + Media Attach, Duplicate Rejection (AUD-03), Overnight Check-out, & Out-of-Range (SEC-P2A-05)', async () => {
    // Overnight check-in: 2 days ago 22:30 WITA (+08:00)
    const d2 = isoDateOffset(-2)
    const d1 = isoDateOffset(-1)
    const ciEventId = crypto.randomUUID()

    const ciRes = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: ciEventId,
        assignmentId: taAssignmentId,
        attendanceType: 'check_in',
        clientTimestamp: `${d2}T22:30:00+08:00`,
        lat: -6.2000,
        lng: 106.8000,
        accuracyM: 12,
        mediaId: stagedMediaId,
      }),
    })
    const ciData = await ciRes.json()
    assert.equal(ciRes.status, 201, JSON.stringify(ciData))
    assert.equal(ciData.record.work_date.slice(0, 10), d2)
    assert.equal(ciData.record.media_id, stagedMediaId)

    // Verify field_media transitioned staged -> attached
    const { rows: mCheck } = await pool.query('select status, attached_entity_type from field_media where id = $1', [
      stagedMediaId,
    ])
    assert.equal(mCheck[0].status, 'attached')
    assert.equal(mCheck[0].attached_entity_type, 'attendance')

    // Duplicate check-in same day with new clientEventId -> 409 DUPLICATE_ATTENDANCE
    const dupCi = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: taAssignmentId,
        attendanceType: 'check_in',
        clientTimestamp: `${d2}T23:00:00+08:00`,
        photoBypassReason: 'Kamera rusak',
      }),
    })
    assert.equal(dupCi.status, 409)
    assert.equal((await dupCi.json()).code, 'DUPLICATE_ATTENDANCE')

    // Overnight check-out: next day 02:15 WITA (+08:00) -> auto-pairs & inherits work_date = d2!
    const coRes = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: taAssignmentId,
        attendanceType: 'check_out',
        clientTimestamp: `${d1}T02:15:00+08:00`,
        photoBypassReason: 'Kondisi gelap di lokasi',
      }),
    })
    const coData = await coRes.json()
    assert.equal(coRes.status, 201, JSON.stringify(coData))
    assert.equal(coData.record.paired_check_in_id, ciData.record.id)
    assert.equal(coData.record.work_date.slice(0, 10), d2)

    // SEC-P2A-05: Attendance outside assignment start_date..end_date (25 days ago, start is -10) -> 422
    const outRange = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: taAssignmentId,
        attendanceType: 'check_in',
        clientTimestamp: `${isoDateOffset(-25)}T08:00:00+08:00`,
        photoBypassReason: 'Uji luar rentang',
      }),
    })
    assert.equal(outRange.status, 422)
    assert.equal((await outRange.json()).code, 'ASSIGNMENT_OUT_OF_RANGE')
  })

  it('5. Timesheets: Upsert + Media Ownership (SEC-P2A-02) + Backdate 30d (UD-03) + Submit & Review Batch (UD-02)', async () => {
    const d2 = isoDateOffset(-2)
    const d1 = isoDateOffset(-1)
    const batchPeriod = d2.slice(0, 7)

    // SEC-P2A-02: SE tries to attach TA's tsMediaId on SE's timesheet -> MUST fail 403
    const hijackMedia = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokens.se.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: seAssignmentId,
        workDate: d2,
        entries: [
          {
            clientEventId: crypto.randomUUID(),
            startAt: `${d2}T08:00:00+08:00`,
            endAt: `${d2}T10:00:00+08:00`,
            category: 'Supervisi',
            description: 'Coba pakai media orang lain',
            mediaId: tsMediaId,
          },
        ],
      }),
    })
    assert.equal(hijackMedia.status, 403)

    // UD-03: Backdate >30 days rejected live (opAssignmentId starts -40d, so -32d is inside assignment but >30d backdate)
    const oldDate = isoDateOffset(-32)
    const backdateRes = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokens.op.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: opAssignmentId,
        workDate: oldDate,
        entries: [
          {
            clientEventId: crypto.randomUUID(),
            startAt: `${oldDate}T08:00:00+08:00`,
            endAt: `${oldDate}T10:00:00+08:00`,
            category: 'Administrasi',
            description: 'Uji backdate melebihi 30 hari',
          },
        ],
      }),
    })
    assert.equal(backdateRes.status, 422)
    assert.equal((await backdateRes.json()).code, 'BACKDATE_LIMIT_EXCEEDED')

    // Valid TA overnight timesheet with tsMediaId (transitions staged -> attached)
    const tsEventId = crypto.randomUUID()
    const entryEv1 = crypto.randomUUID()
    const tsRes = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: tsEventId,
        assignmentId: taAssignmentId,
        workDate: d2,
        entries: [
          {
            clientEventId: entryEv1,
            startAt: `${d2}T22:00:00+08:00`,
            endAt: `${d1}T02:00:00+08:00`,
            category: 'Pengawasan Pengecoran',
            description: 'Pengecoran pier P-12 shift malam',
            mediaId: tsMediaId,
          },
        ],
      }),
    })
    const tsData = await tsRes.json()
    assert.equal(tsRes.status, 200, JSON.stringify(tsData))
    assert.equal(tsData.record.total_minutes, 240)
    assert.equal(tsData.record.batch_period, batchPeriod)
    createdTimesheetId = tsData.record.id

    // Verify tsMediaId transitioned to attached
    const { rows: mTsCheck } = await pool.query('select status, attached_entity_type from field_media where id = $1', [
      tsMediaId,
    ])
    assert.equal(mTsCheck[0].status, 'attached')
    assert.equal(mTsCheck[0].attached_entity_type, 'timesheet_entry')

    // Valid SE timesheet (to test self-approval rejection & PIC Kantor approval)
    const seTsRes = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tokens.se.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: seAssignmentId,
        workDate: d2,
        entries: [
          {
            clientEventId: crypto.randomUUID(),
            startAt: `${d2}T08:00:00+08:00`,
            endAt: `${d2}T12:00:00+08:00`,
            category: 'Koordinasi Lapangan',
            description: 'Briefing & evaluasi harian tim lapangan',
          },
        ],
      }),
    })
    const seTsData = await seTsRes.json()
    assert.equal(seTsRes.status, 200)
    seTimesheetId = seTsData.record.id

    // Submit both timesheets
    const subTa = await fetch(`${BASE}/api/v1/field/timesheets/submit-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchPeriod, timesheetIds: [createdTimesheetId] }),
    })
    assert.equal(subTa.status, 200)

    const subSe = await fetch(`${BASE}/api/v1/field/timesheets/submit-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.se.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchPeriod, timesheetIds: [seTimesheetId] }),
    })
    assert.equal(subSe.status, 200)

    // UD-02: Operator Komputer CANNOT approve TA's timesheet -> 403
    const opReview = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.op.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [createdTimesheetId] }),
    })
    assert.equal(opReview.status, 403)

    // UD-02: SE CANNOT self-approve SE's own timesheet -> 403 SELF_APPROVAL_NOT_ALLOWED
    const seSelf = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.se.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [seTimesheetId] }),
    })
    assert.equal(seSelf.status, 403)
    assert.equal((await seSelf.json()).code, 'SELF_APPROVAL_NOT_ALLOWED')

    // UD-02: SE approves TA's timesheet -> 200
    const seApproveTa = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.se.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [createdTimesheetId], remarks: 'Sesuai laporan' }),
    })
    assert.equal(seApproveTa.status, 200)

    // UD-02: PIC Kantor (Admin NKP) approves SE's timesheet -> 200
    const adminApproveSe = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.adminNkp.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [seTimesheetId], remarks: 'Disetujui kantor' }),
    })
    assert.equal(adminApproveSe.status, 200)
  })

  it('6. Sync Batch Idempotency (applied + duplicate + cross-user conflict) & GET /summary', async () => {
    const syncEvId = crypto.randomUUID()
    const d1 = isoDateOffset(-1)
    const payload = {
      clientEventId: syncEvId,
      assignmentId: opAssignmentId,
      attendanceType: 'check_in',
      clientTimestamp: `${d1}T08:00:00+08:00`,
      photoBypassReason: 'Sync batch uji',
    }

    // First sync -> applied (201)
    const s1 = await fetch(`${BASE}/api/v1/field/sync/batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.op.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [{ kind: 'attendance', payload }] }),
    })
    const d1Res = await s1.json()
    assert.equal(s1.status, 200)
    assert.equal(d1Res.results[0].ok, true)
    assert.equal(d1Res.results[0].code, 'applied')

    // Replay same event -> duplicate (200)
    const s2 = await fetch(`${BASE}/api/v1/field/sync/batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.op.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [{ kind: 'attendance', payload }] }),
    })
    const d2Res = await s2.json()
    assert.equal(s2.status, 200)
    assert.equal(d2Res.results[0].ok, true)
    assert.equal(d2Res.results[0].code, 'duplicate')

    // Cross-user reuse of same clientEventId -> 409 IDEMPOTENCY_CONFLICT without targetEntityId leak
    const sCross = await fetch(`${BASE}/api/v1/field/sync/batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.ta.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [{ kind: 'attendance', payload: { ...payload, assignmentId: taAssignmentId } }],
      }),
    })
    const dCross = await sCross.json()
    assert.equal(sCross.status, 200)
    assert.equal(dCross.results[0].ok, false)
    assert.equal(dCross.results[0].status, 409)
    assert.equal(dCross.results[0].code, 'IDEMPOTENCY_CONFLICT')
    assert.equal(dCross.results[0].targetEntityId, null)

    // GET /summary for Admin NKP shows approved timesheets & check-ins
    const sumRes = await fetch(`${BASE}/api/v1/field/summary`, {
      headers: { Authorization: `Bearer ${tokens.adminNkp.token}` },
    })
    const sumData = await sumRes.json()
    assert.equal(sumRes.status, 200)
    assert.ok(sumData.summary.checkIns >= 2)
    assert.ok(sumData.summary.checkOuts >= 1)
    assert.ok(sumData.summary.timesheetsApproved >= 2)
    assert.ok(sumData.summary.totalMinutes >= 480)
  })
})
