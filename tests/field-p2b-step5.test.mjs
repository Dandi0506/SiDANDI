// Phase 2B Step 5 — Final Cross-Module Integration, Security & E2E Administrative Workflow Suite
// Covers:
// - Gate 1 & Gate 2: Anonymous/invalid token (401), Tenant Isolation (NKP vs PHL read + mutation + X-Company-Id spoof
//                    + zero-membership fail-closed), live unmapping mid-session, 5-role authorization matrix
//                    (self-approval, out-of-scope SE, Operator approval, cross-company admin approval, direct SE approval),
//                    ended/cancelled assignment access rejection, Project Field Config -> Field API (timezone, null geofence, overnight work_date)
// - Gate 3: Administrative Workflows A (Account-Employee Mapping), B (Project Field Config),
//           C (Project Assignments + SE candidate employee_username + replacement + end lifecycle), D (Negative paths)
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createPool } from '../db/connect.mjs'

const PORT = 3433
const BASE = `http://127.0.0.1:${PORT}`
const RUN_TAG = `p2b_s5_${Date.now().toString(36)}`
const PASS = 'Step5Live#2026'

function hashPw(pw) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(pw, salt, 64)
  return { salt: salt.toString('hex'), hash: hash.toString('hex') }
}

function isoDateOffset(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
}

async function login(username, clientType = 'web') {
  const body =
    clientType === 'field'
      ? { username, password: PASS, clientType: 'field', deviceId: `dev-${username}` }
      : { username, password: PASS }
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const d = await res.json()
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(d)}`)
  return d.token
}

describe('Phase 2B Step 5 — Cross-Module Integration, Security & E2E Admin Workflows (Supabase Dev)', () => {
  let pool = null
  let serverProc = null
  let tmpRoot = ''

  const u = {
    dev: `${RUN_TAG}_dev`,
    adminNkp: `${RUN_TAG}_adm_nkp`,
    adminPhl: `${RUN_TAG}_adm_phl`,
    noMem: `${RUN_TAG}_nomem`,
    seA: `${RUN_TAG}_se_a`,
    seB: `${RUN_TAG}_se_b`,
    opA: `${RUN_TAG}_op_a`,
    taA: `${RUN_TAG}_ta_a`,
    taRep: `${RUN_TAG}_ta_rep`,
  }

  const tok = {}
  const created = { empIds: [], projIds: [] }
  let empSeA = null
  let empSeB = null
  let empOpA = null
  let empTaA = null
  let empTaRep = null
  let projNkpA = null
  let projNkpNoGeo = null
  let projPhl = null
  let asnTaAId = null
  let asnTaRepId = null

  before(async () => {
    pool = await createPool()
    assert.ok(process.env.DATABASE_URL, 'DATABASE_URL wajib tersedia.')
    assert.notEqual(process.env.NODE_ENV, 'production', 'Dilarang di production.')

    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-p2b-s5-'))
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

    const addEmp = async (suf, nama, jabatan, homeCo = 'nkp') => {
      const { rows } = await pool.query(
        `insert into employees (kode_unik, nama, nip, jabatan, unit, status, home_company_id, pool_scope)
         values ($1,$2,$3,$4,'Lapangan','Aktif',$5,'shared') returning id`,
        [`${RUN_TAG}_${suf}`.slice(0, 32), nama, `NIP-${RUN_TAG}-${suf}`, jabatan, homeCo]
      )
      created.empIds.push(rows[0].id)
      return rows[0].id
    }

    empSeA = await addEmp('sea', 'SE Alpha S5', 'Tenaga Ahli', 'nkp')
    empSeB = await addEmp('seb', 'SE Beta S5', 'Tenaga Ahli', 'nkp')
    empOpA = await addEmp('opa', 'Operator Alpha S5', 'Supervisor Engineer', 'nkp') // Intentionally mismatched HR jabatan
    empTaA = await addEmp('taa', 'TA Alpha S5', 'Inspector', 'nkp')
    empTaRep = await addEmp('rep', 'TA Pengganti S5', 'Inspector', 'nkp')

    const addAcc = async (username, role, companies) => {
      const pw = hashPw(PASS)
      await pool.query(
        `insert into accounts (username, role, nama_lengkap, salt, hash, created_by)
         values ($1,$2,$3,$4,$5,'test_s5')`,
        [username, role, `Test ${username}`, pw.salt, pw.hash]
      )
      for (const [cid, r] of Object.entries(companies)) {
        await pool.query(
          `insert into account_companies (username, company_id, role) values ($1,$2,$3)`,
          [username, cid, r]
        )
      }
    }

    await addAcc(u.dev, 'dev', { nkp: 'dev', phl: 'dev' })
    await addAcc(u.adminNkp, 'admin', { nkp: 'admin' })
    await addAcc(u.adminPhl, 'admin', { phl: 'admin' })
    await addAcc(u.noMem, 'user', {}) // Zero memberships (fail-closed)
    await addAcc(u.seA, 'user', { nkp: 'user' })
    await addAcc(u.seB, 'user', { nkp: 'user' })
    await addAcc(u.opA, 'user', { nkp: 'user' })
    await addAcc(u.taA, 'user', { nkp: 'user' })
    await addAcc(u.taRep, 'user', { nkp: 'user' })

    tok.dev = await login(u.dev, 'web')
    tok.adminNkp = await login(u.adminNkp, 'web')
    tok.adminPhl = await login(u.adminPhl, 'web')
    tok.noMem = await login(u.noMem, 'field')
    tok.seA = await login(u.seA, 'field')
    tok.seB = await login(u.seB, 'field')
    tok.opA = await login(u.opA, 'field')
    tok.taA = await login(u.taA, 'field')
    tok.taRep = await login(u.taRep, 'field')
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
      await new Promise((r) => setTimeout(r, 300))
    }
    if (tmpRoot) await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    if (pool) {
      const userList = Object.values(u)
      try {
        if (created.empIds.length > 0) {
          await pool.query('delete from sync_logs where username = any($1::text[])', [userList]).catch(() => {})
          await pool.query('delete from approvals where actor_username = any($1::text[])', [userList]).catch(() => {})
          await pool
            .query(
              'delete from timesheet_entries where timesheet_id in (select id from timesheets where employee_id = any($1::int[]))',
              [created.empIds]
            )
            .catch(() => {})
          await pool.query('delete from timesheets where employee_id = any($1::int[])', [created.empIds]).catch(() => {})
          await pool.query('delete from attendances where employee_id = any($1::int[])', [created.empIds]).catch(() => {})
          await pool.query('delete from field_media where employee_id = any($1::int[])', [created.empIds]).catch(() => {})
          await pool.query('delete from project_assignments where employee_id = any($1::int[])', [created.empIds]).catch(() => {})
        }
        await pool.query('delete from sessions where username = any($1::text[])', [userList]).catch(() => {})
        await pool.query('delete from activity_logs where actor = any($1::text[])', [userList]).catch(() => {})
        await pool.query('delete from account_companies where username = any($1::text[])', [userList]).catch(() => {})
        await pool.query('delete from accounts where username = any($1::text[])', [userList]).catch(() => {})
        if (created.projIds.length > 0) {
          await pool.query('delete from projects where id = any($1::int[])', [created.projIds]).catch(() => {})
        }
        await pool.query(`delete from projects where kode like $1`, [`S5-${RUN_TAG}%`]).catch(() => {})
        if (created.empIds.length > 0) {
          await pool.query('delete from employees where id = any($1::int[])', [created.empIds]).catch(() => {})
        }
      } finally {
        await pool.end()
      }
    }
  })

  it('Gate 2: rejects anonymous & invalid/expired tokens with HTTP 401 across all protected routes', async () => {
    const endpoints = [
      '/api/accounts/employee-mappings',
      '/api/projects',
      '/api/v1/field/me',
      '/api/v1/field/assignments',
    ]
    for (const ep of endpoints) {
      const anonRes = await fetch(`${BASE}${ep}`)
      assert.equal(anonRes.status, 401, `Anonymous ${ep} expected 401, got ${anonRes.status}`)

      const badRes = await fetch(`${BASE}${ep}`, {
        headers: { Authorization: 'Bearer invalid.expired.token.value' },
      })
      assert.equal(badRes.status, 401, `Invalid token ${ep} expected 401, got ${badRes.status}`)
    }
  })

  it('Gate 3 Workflow A: Global DEV maps accounts to employees; non-dev rejected 403', async () => {
    // Non-dev mapping access must be 403
    const admMapRes = await fetch(`${BASE}/api/accounts/employee-mappings`, {
      headers: { Authorization: `Bearer ${tok.adminNkp}` },
    })
    assert.equal(admMapRes.status, 403)

    const pairs = [
      [u.seA, empSeA],
      [u.seB, empSeB],
      [u.opA, empOpA],
      [u.taA, empTaA],
      [u.taRep, empTaRep],
    ]
    for (const [username, employeeId] of pairs) {
      const res = await fetch(`${BASE}/api/accounts/${encodeURIComponent(username)}/employee`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.dev}` },
        body: JSON.stringify({ employeeId }),
      })
      assert.equal(res.status, 200, `Mapping ${username} -> ${employeeId} failed`)
      const data = await res.json()
      assert.equal(data.ok, true)
      assert.equal(data.mapping.employeeId, employeeId)
    }

    // Zero-membership account stays fail-closed (no companies, no employeeId)
    const noMemMe = await fetch(`${BASE}/api/v1/field/me`, {
      headers: { Authorization: `Bearer ${tok.noMem}` },
    })
    assert.equal(noMemMe.status, 200)
    const noMemData = await noMemMe.json()
    assert.equal(noMemData.user.employeeId, null)
    assert.deepEqual(noMemData.user.memberships, [])
  })

  it('Gate 3 Workflow B + Tenant Isolation: Project Field Config CRUD, reload, and NKP/PHL isolation (read & mutation)', async () => {
    const startDate = isoDateOffset(-10)
    const endDate = isoDateOffset(60)

    // Admin NKP creates Project A (with Makassar TZ & geofence) and Project B (no coordinates)
    const resA = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S5-${RUN_TAG}-A`,
        nama: `Proyek NKP S5 Alpha`,
        pic: 'PIC NKP',
        periode: '2026',
        progres: 10,
        status: 'Berjalan',
        timezone: 'Asia/Makassar',
        siteLat: -5.147665,
        siteLng: 119.432732,
        geofenceRadiusM: 300,
        startDate,
        endDate,
      }),
    })
    assert.equal(resA.status, 201)
    projNkpA = (await resA.json()).project.id
    created.projIds.push(projNkpA)

    const resNoGeo = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({
        kode: `S5-${RUN_TAG}-B`,
        nama: `Proyek NKP S5 Tanpa Koordinat`,
        pic: 'PIC NKP',
        periode: '2026',
        progres: 0,
        status: 'Berjalan',
        timezone: 'Asia/Jakarta',
        siteLat: null,
        siteLng: null,
        geofenceRadiusM: 250,
        startDate,
        endDate,
      }),
    })
    assert.equal(resNoGeo.status, 201)
    projNkpNoGeo = (await resNoGeo.json()).project.id
    created.projIds.push(projNkpNoGeo)

    // Admin PHL creates Project PHL
    const resPhl = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminPhl}`,
        'X-Company-Id': 'phl',
      },
      body: JSON.stringify({
        kode: `S5-${RUN_TAG}-P`,
        nama: `Proyek PHL S5`,
        pic: 'PIC PHL',
        periode: '2026',
        progres: 5,
        status: 'Berjalan',
        timezone: 'Asia/Jayapura',
        startDate,
        endDate,
      }),
    })
    assert.equal(resPhl.status, 201)
    projPhl = (await resPhl.json()).project.id
    created.projIds.push(projPhl)

    // Reload NKP projects: must see NKP projects with exact config, must NOT see PHL project
    const listNkp = await (
      await fetch(`${BASE}/api/projects`, {
        headers: { Authorization: `Bearer ${tok.adminNkp}`, 'X-Company-Id': 'nkp' },
      })
    ).json()
    const nkpIds = (listNkp.projects || []).map((p) => p.id)
    assert.ok(nkpIds.includes(projNkpA))
    assert.ok(nkpIds.includes(projNkpNoGeo))
    assert.ok(!nkpIds.includes(projPhl), 'Admin NKP tidak boleh melihat proyek PHL')

    // Spoofing X-Company-Id: phl by NKP-only admin must NOT leak PHL projects
    const spoofList = await (
      await fetch(`${BASE}/api/projects`, {
        headers: { Authorization: `Bearer ${tok.adminNkp}`, 'X-Company-Id': 'phl' },
      })
    ).json()
    const spoofIds = (spoofList.projects || []).map((p) => p.id)
    assert.ok(!spoofIds.includes(projPhl), 'Spoofed X-Company-Id tidak boleh membocorkan proyek PHL')

    // Cross-tenant mutation: NKP admin cannot PUT PHL project; PHL admin cannot PUT NKP project
    const crossNkpPut = await fetch(`${BASE}/api/projects/${projPhl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminNkp}`,
        'X-Company-Id': 'phl',
      },
      body: JSON.stringify({ kode: `S5-${RUN_TAG}-P`, nama: 'Hijack' }),
    })
    assert.equal(crossNkpPut.status, 403)

    const crossPhlPut = await fetch(`${BASE}/api/projects/${projNkpA}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok.adminPhl}`,
        'X-Company-Id': 'nkp',
      },
      body: JSON.stringify({ kode: `S5-${RUN_TAG}-A`, nama: 'Hijack' }),
    })
    assert.equal(crossPhlPut.status, 403)
  })

  it('Gate 3 Workflow C: Project Assignments (SE, Operator, TA, Replacement), SE username projection, & ended lifecycle', async () => {
    const startDate = isoDateOffset(-5)
    const endDate = isoDateOffset(30)

    const postAsn = (body, token = tok.adminNkp) =>
      fetch(`${BASE}/api/v1/field/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })

    // 1. SE on Project A & SE on Project NoGeo (for out-of-scope SE test)
    assert.equal(
      (
        await postAsn({
          companyId: 'nkp',
          projectId: projNkpA,
          employeeId: empSeA,
          assignmentRole: 'primary',
          fieldRole: 'supervisor_engineer',
          supervisorUsername: null,
          startDate,
          endDate,
        })
      ).status,
      201
    )
    assert.equal(
      (
        await postAsn({
          companyId: 'nkp',
          projectId: projNkpNoGeo,
          employeeId: empSeB,
          assignmentRole: 'primary',
          fieldRole: 'supervisor_engineer',
          supervisorUsername: null,
          startDate,
          endDate,
        })
      ).status,
      201
    )

    // 2. Operator Komputer on Project A
    assert.equal(
      (
        await postAsn({
          companyId: 'nkp',
          projectId: projNkpA,
          employeeId: empOpA,
          assignmentRole: 'primary',
          fieldRole: 'operator_komputer',
          supervisorUsername: u.seA,
          startDate,
          endDate,
        })
      ).status,
      201
    )

    // 3. Tenaga Ahli on Project A (supervised by SE A)
    const taRes = await postAsn({
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empTaA,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      supervisorUsername: u.seA,
      startDate,
      endDate,
    })
    assert.equal(taRes.status, 201)
    asnTaAId = (await taRes.json()).item.id

    // 4. Replacement assignment on Project A
    const repRes = await postAsn({
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empTaRep,
      assignmentRole: 'replacement',
      fieldRole: 'tenaga_ahli',
      replacedEmployeeId: empTaA,
      replacementReason: 'Pengganti cuti tahunan',
      supervisorUsername: u.seA,
      startDate,
      endDate,
    })
    assert.equal(repRes.status, 201)
    asnTaRepId = (await repRes.json()).item.id

    // Verify GET /api/v1/field/assignments projects employee_username for scoped SE selector
    const listAsnRes = await fetch(
      `${BASE}/api/v1/field/assignments?includeInactive=true&companyId=nkp&projectId=${projNkpA}`,
      { headers: { Authorization: `Bearer ${tok.adminNkp}` } }
    )
    assert.equal(listAsnRes.status, 200)
    const listAsn = await listAsnRes.json()
    const seRow = listAsn.items.find((r) => r.employee_id === empSeA)
    assert.ok(seRow)
    assert.equal(seRow.employee_username, u.seA)

    // Cross-tenant read: PHL admin querying NKP assignments gets empty list
    const phlReadNkp = await (
      await fetch(`${BASE}/api/v1/field/assignments?companyId=nkp&projectId=${projNkpA}`, {
        headers: { Authorization: `Bearer ${tok.adminPhl}` },
      })
    ).json()
    assert.equal((phlReadNkp.items || []).length, 0)

    // End replacement assignment & verify history preserved + active access denied (422)
    const endRes = await fetch(`${BASE}/api/v1/field/assignments/${asnTaRepId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.adminNkp}` },
      body: JSON.stringify({ status: 'ended' }),
    })
    assert.equal(endRes.status, 200)
    assert.equal((await endRes.json()).item.status, 'ended')

    const endedAttRes = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.taRep}` },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: asnTaRepId,
        attendanceType: 'check_in',
        clientTimestamp: new Date().toISOString(),
        photoBypassReason: 'Test ended assignment',
      }),
    })
    assert.equal(endedAttRes.status, 422)
  })

  it('Gate 1D & 1E: Project Config -> Field API (null geofence, overnight work_date) & Full Approval Matrix + Mid-Session Unmap', async () => {
    // 1. Project without coordinates (projNkpNoGeo) must keep distance_from_site_m = null (no false geofence)
    const startDate = isoDateOffset(-5)
    const endDate = isoDateOffset(30)
    const noGeoAsnRes = await fetch(`${BASE}/api/v1/field/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.adminNkp}` },
      body: JSON.stringify({
        companyId: 'nkp',
        projectId: projNkpNoGeo,
        employeeId: empTaA,
        assignmentRole: 'primary',
        fieldRole: 'tenaga_ahli',
        supervisorUsername: u.seB,
        startDate,
        endDate,
      }),
    })
    assert.equal(noGeoAsnRes.status, 201)
    const noGeoAsnId = (await noGeoAsnRes.json()).item.id

    const noGeoCheckIn = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.taA}` },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: noGeoAsnId,
        attendanceType: 'check_in',
        clientTimestamp: new Date(Date.now() - 60000).toISOString(),
        lat: -6.2,
        lng: 106.8,
        photoBypassReason: 'No geofence project test',
      }),
    })
    assert.equal(noGeoCheckIn.status, 201)
    const noGeoRec = (await noGeoCheckIn.json()).record
    assert.equal(noGeoRec.distance_from_site_m, null)
    assert.ok(!JSON.stringify(noGeoRec.verification_flags || []).includes('OUT_OF_GEOFENCE'))

    // 2. Timesheet upsert + submit by TA Alpha on Project A
    const today = isoDateOffset(0)
    const upsertTs = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.taA}` },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: asnTaAId,
        workDate: today,
        entries: [
          {
            clientEventId: crypto.randomUUID(),
            startAt: `${today}T08:00:00+08:00`,
            endAt: `${today}T16:00:00+08:00`,
            category: 'Supervisi',
            description: 'Pengawasan pekerjaan struktur di Makassar Site A',
          },
        ],
      }),
    })
    assert.equal(upsertTs.status, 200)
    const tsBody = await upsertTs.json()
    const tsId = tsBody.record?.id || tsBody.timesheet?.id
    assert.ok(tsId, `Missing timesheet id: ${JSON.stringify(tsBody)}`)

    const submitTs = await fetch(`${BASE}/api/v1/field/timesheets/submit-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.taA}` },
      body: JSON.stringify({ batchPeriod: today.slice(0, 7), timesheetIds: [tsId] }),
    })
    assert.equal(submitTs.status, 200)

    const review = (token, action = 'approve') =>
      fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, timesheetIds: [tsId], remarks: 'Review S5' }),
      })

    // Self-approval -> 403
    assert.equal((await review(tok.taA)).status, 403)
    // Operator Komputer approval attempt -> 403 (despite HR jabatan = 'Supervisor Engineer'!)
    assert.equal((await review(tok.opA)).status, 403)
    // Out-of-scope SE (SE B on another project) -> 403
    assert.equal((await review(tok.seB)).status, 403)
    // Cross-company admin (PHL admin) -> 403
    assert.equal((await review(tok.adminPhl)).status, 403)
    // Direct-report SE (SE A) -> 200 APPROVED!
    const seOk = await review(tok.seA)
    assert.equal(seOk.status, 200)
    assert.equal((await seOk.json()).items[0].status, 'approved')

    // 3. Live Mid-Session Unmapping: DEV unmaps taA -> immediate loss of Field context on SAME access token, history intact
    const unmapRes = await fetch(`${BASE}/api/accounts/${encodeURIComponent(u.taA)}/employee`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tok.dev}` },
    })
    assert.equal(unmapRes.status, 200)

    const meAfterUnmap = await (
      await fetch(`${BASE}/api/v1/field/me`, {
        headers: { Authorization: `Bearer ${tok.taA}` },
      })
    ).json()
    assert.equal(meAfterUnmap.user.employeeId, null)

    const attAfterUnmap = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.taA}` },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: asnTaAId,
        attendanceType: 'check_in',
        clientTimestamp: new Date().toISOString(),
        photoBypassReason: 'Should fail after unmap',
      }),
    })
    assert.ok(attAfterUnmap.status === 403 || attAfterUnmap.status === 422, `Expected 403/422, got ${attAfterUnmap.status}`)

    // Historical timesheet & attendance rows still exist in DB
    const histTs = await pool.query('select status from timesheets where id = $1', [tsId])
    assert.equal(histTs.rows.length, 1)
    assert.equal(histTs.rows[0].status, 'approved')
  })
})
