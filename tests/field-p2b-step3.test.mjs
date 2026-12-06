// Phase 2B Step 3 — Live PostgreSQL Integration & Security Suite (Gates 1, 2, 3)
// Tests:
// - Gate 1: Account <-> Employee Mapping API (global dev only, concurrency, unmap preservation)
// - Gate 2: Field Context & Authorization from project_assignments.field_role (ignoring employees.jabatan)
// - Gate 3: Project Assignment CRUD + Replacement, Supervisor, Employee-Company, Overlap & Lifecycle validations
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createPool } from '../db/connect.mjs'

const PORT = 3431
const BASE = `http://127.0.0.1:${PORT}`
const RUN_TAG = `p2b_s3_${Date.now().toString(36)}`
const PASS = 'Step3Live#2026'

function hashPw(pw) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(pw, salt, 64)
  return { salt: salt.toString('hex'), hash: hash.toString('hex') }
}

function isoDateOffset(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
}

async function login(username, password = PASS) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, clientType: 'field', deviceId: `dev-${username}` }),
  })
  const d = await res.json()
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(d)}`)
  return d.token
}

describe('Phase 2B Step 3 — Gates 1, 2, 3 Live PostgreSQL Integration & Security (Supabase Dev)', () => {
  let pool = null
  let serverProc = null
  let tmpRoot = ''

  const u = {
    dev: `${RUN_TAG}_dev`,
    adminNkp: `${RUN_TAG}_adm_nkp`,
    adminPhl: `${RUN_TAG}_adm_phl`,
    userA: `${RUN_TAG}_u_a`,
    userB: `${RUN_TAG}_u_b`,
    userUnmapped: `${RUN_TAG}_unmap`,
    seA: `${RUN_TAG}_se_a`,
    seB: `${RUN_TAG}_se_b`,
  }

  const created = { empIds: [], projIds: [] }
  const tok = {}
  let empShared = null
  let empPrivatePhl = null
  let empSeA = null
  let empSeB = null
  let empReplace = null
  let projNkpA = null
  let projNkpB = null
  let projPhl = null

  before(async () => {
    pool = await createPool()
    assert.ok(process.env.DATABASE_URL, 'DATABASE_URL wajib tersedia.')
    assert.notEqual(process.env.NODE_ENV, 'production', 'Dilarang di production.')

    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-p2b-s3-'))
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
        // booting
      }
      await new Promise((r) => setTimeout(r, 200))
    }

    const addEmp = async (suf, nama, jabatan, homeCo, poolScope) => {
      const { rows } = await pool.query(
        `insert into employees (kode_unik, nama, nip, jabatan, unit, status, home_company_id, pool_scope)
         values ($1,$2,$3,$4,'Lapangan','Aktif',$5,$6) returning id`,
        [`${RUN_TAG}_${suf}`.slice(0, 32), nama, `NIP-${RUN_TAG}-${suf}`, jabatan, homeCo, poolScope]
      )
      created.empIds.push(rows[0].id)
      return rows[0].id
    }

    // Intentionally mismatched HR jabatan vs field_role to prove employees.jabatan is NOT used for auth!
    empShared = await addEmp('sh', 'Emp Shared', 'Tenaga Ahli Sipil', 'nkp', 'shared')
    empPrivatePhl = await addEmp('pphl', 'Emp Private PHL', 'Operator Komputer', 'phl', 'private')
    empSeA = await addEmp('sea', 'SE Alpha', 'Ahli Utama', 'nkp', 'shared')
    empSeB = await addEmp('seb', 'SE Beta', 'Ahli Madya', 'nkp', 'shared')
    empReplace = await addEmp('rep', 'Emp Pengganti', 'Inspector', 'nkp', 'shared')

    const addProj = async (suf, nama, companyId) => {
      const { rows } = await pool.query(
        `insert into projects (kode, nama, pic, periode, progres, status, company_id, timezone, start_date, end_date)
         values ($1,$2,'PIC','2026',0,'Berjalan',$3,'Asia/Jakarta',$4,$5) returning id`,
        [`${RUN_TAG}_${suf}`.slice(0, 50), nama, companyId, isoDateOffset(-30), isoDateOffset(60)]
      )
      created.projIds.push(rows[0].id)
      return rows[0].id
    }

    projNkpA = await addProj('PA', 'Proyek NKP Alpha', 'nkp')
    projNkpB = await addProj('PB', 'Proyek NKP Beta', 'nkp')
    projPhl = await addProj('PP', 'Proyek PHL Gamma', 'phl')

    const addAcc = async (username, role, empId, companies) => {
      const c = hashPw(PASS)
      await pool.query(
        `insert into accounts (username, role, nama_lengkap, salt, hash, created_by, employee_id)
         values ($1,$2,$3,$4,$5,'test_s3',$6)`,
        [username, role, `Test ${username}`, c.salt, c.hash, empId]
      )
      for (const [cid, r] of Object.entries(companies)) {
        await pool.query(`insert into account_companies (username, company_id, role) values ($1,$2,$3)`, [
          username,
          cid,
          r,
        ])
      }
    }

    await addAcc(u.dev, 'dev', null, { nkp: 'dev', phl: 'dev' })
    await addAcc(u.adminNkp, 'admin', null, { nkp: 'admin' })
    await addAcc(u.adminPhl, 'admin', null, { phl: 'admin' })
    await addAcc(u.userA, 'user', null, { nkp: 'user' })
    await addAcc(u.userB, 'user', null, { nkp: 'user' })
    await addAcc(u.userUnmapped, 'user', null, { nkp: 'user' })
    await addAcc(u.seA, 'user', empSeA, { nkp: 'user' })
    await addAcc(u.seB, 'user', empSeB, { nkp: 'user' })

    for (const k of Object.keys(u)) {
      tok[k] = await login(u[k])
    }
  })

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
      await new Promise((r) => setTimeout(r, 250))
    }
    if (tmpRoot) await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    if (pool) {
      const userList = Object.values(u)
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
      await pool.query('delete from account_companies where username = any($1::text[])', [userList]).catch(() => {})
      await pool.query('delete from accounts where username = any($1::text[])', [userList]).catch(() => {})
      if (created.projIds.length > 0) {
        await pool.query('delete from projects where id = any($1::int[])', [created.projIds]).catch(() => {})
      }
      if (created.empIds.length > 0) {
        await pool.query('delete from employees where id = any($1::int[])', [created.empIds]).catch(() => {})
      }
      await pool.end()
    }
  })

  it('Gate 1: Account <-> Employee Mapping API (global dev only, 403 non-dev, 404, 409 concurrency, unmap preservation)', async () => {
    // Anonymous rejected 401
    const anon = await fetch(`${BASE}/api/accounts/employee-mappings`)
    assert.equal(anon.status, 401)

    // Admin & User rejected 403 on read & mutate
    for (const badTok of [tok.adminNkp, tok.userA]) {
      const rRead = await fetch(`${BASE}/api/accounts/employee-mappings`, {
        headers: { Authorization: `Bearer ${badTok}` },
      })
      assert.equal(rRead.status, 403)
      const rPatch = await fetch(`${BASE}/api/accounts/${u.userA}/employee`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${badTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: empShared }),
      })
      assert.equal(rPatch.status, 403)
    }

    // 404 account & 404 employee
    const badAcc = await fetch(`${BASE}/api/accounts/nonexistent_user_xyz/employee`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empShared }),
    })
    assert.equal(badAcc.status, 404)

    const badEmp = await fetch(`${BASE}/api/accounts/${u.userA}/employee`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: 9999999 }),
    })
    assert.equal(badEmp.status, 404)

    // Concurrency test: map same empShared simultaneously to userA and userB -> 1x 200, 1x 409
    const [c1, c2] = await Promise.all([
      fetch(`${BASE}/api/accounts/${u.userA}/employee`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: empShared }),
      }),
      fetch(`${BASE}/api/accounts/${u.userB}/employee`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: empShared }),
      }),
    ])
    const statuses = [c1.status, c2.status].sort()
    assert.deepEqual(statuses, [200, 409])

    // Unmap whichever succeeded, then deterministically map userA -> empShared
    const winnerUser = c1.status === 200 ? u.userA : u.userB
    const unmapRes = await fetch(`${BASE}/api/accounts/${winnerUser}/employee`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: null }),
    })
    assert.equal(unmapRes.status, 200)
    assert.equal((await unmapRes.json()).mapping.mapped, false)

    // Verify employee & account_companies untouched after unmap
    const { rows: empCheck } = await pool.query('select id from employees where id = $1', [empShared])
    assert.equal(empCheck.length, 1)
    const { rows: acCheck } = await pool.query('select company_id from account_companies where username = $1', [winnerUser])
    assert.equal(acCheck.length, 1)

    // Map userA -> empShared & userB -> empReplace cleanly for Gates 2 & 3
    const mA = await fetch(`${BASE}/api/accounts/${u.userA}/employee`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empShared }),
    })
    assert.equal(mA.status, 200)

    const mB = await fetch(`${BASE}/api/accounts/${u.userB}/employee`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.dev}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empReplace }),
    })
    assert.equal(mB.status, 200)

    // Global dev reads mappings list
    const listRes = await fetch(`${BASE}/api/accounts/employee-mappings`, {
      headers: { Authorization: `Bearer ${tok.dev}` },
    })
    assert.equal(listRes.status, 200)
    const listData = await listRes.json()
    const itemA = listData.items.find((x) => x.username === u.userA)
    assert.equal(itemA.mapped, true)
    assert.equal(itemA.employeeId, empShared)
  })

  it('Gate 3: Project Assignment API validations (field_role, replacement, supervisor, employee-company, overlap, PATCH lifecycle)', async () => {
    const postAsn = (token, body) =>
      fetch(`${BASE}/api/v1/field/assignments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

    // 1. Invalid fieldRole -> 400
    const badRole = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'boss_lapangan',
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(badRole.status, 400)

    // 2. Private PHL employee assigned to NKP project -> 403 EMPLOYEE_COMPANY_MISMATCH
    const badEmpCo = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empPrivatePhl,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(badEmpCo.status, 403)
    assert.equal((await badEmpCo.json()).code, 'EMPLOYEE_COMPANY_MISMATCH')

    // 3. Unauthorized PHL admin creating NKP assignment -> 403
    const badAdm = await postAsn(tok.adminPhl, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(badAdm.status, 403)

    // 4. supervisor_engineer with non-null supervisorUsername -> 400
    const seWithSup = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empSeA,
      assignmentRole: 'primary',
      fieldRole: 'supervisor_engineer',
      supervisorUsername: u.seB,
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(seWithSup.status, 400)

    // 5. Self-supervisor -> 400 SELF_SUPERVISOR_NOT_ALLOWED
    const selfSup = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      supervisorUsername: u.userA,
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(selfSup.status, 400)
    assert.equal((await selfSup.json()).code, 'SELF_SUPERVISOR_NOT_ALLOWED')

    // 6. Create valid primary assignments:
    //    - empSeA as supervisor_engineer on projNkpA (supervisorUsername=null)
    //    - empShared as operator_komputer on projNkpA (even though HR jabatan='Tenaga Ahli Sipil'!)
    //    - empShared as tenaga_ahli on projNkpB (multi-project different field_role!)
    const rSeA = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empSeA,
      assignmentRole: 'primary',
      fieldRole: 'supervisor_engineer',
      supervisorUsername: null,
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(rSeA.status, 201)

    const rOpA = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'operator_komputer',
      supervisorUsername: u.seA,
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(rOpA.status, 201)
    const opAId = (await rOpA.json()).item.id

    const rTaB = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpB,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      supervisorUsername: u.seB,
      startDate: isoDateOffset(-5),
      endDate: isoDateOffset(15),
    })
    assert.equal(rTaB.status, 201)

    // 7. Duplicate overlapping active assignment -> 409 DUPLICATE_ACTIVE_ASSIGNMENT
    const dupAsn = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empShared,
      assignmentRole: 'primary',
      fieldRole: 'tenaga_ahli',
      startDate: isoDateOffset(-2),
      endDate: isoDateOffset(10),
    })
    assert.equal(dupAsn.status, 409)
    assert.equal((await dupAsn.json()).code, 'DUPLICATE_ACTIVE_ASSIGNMENT')

    // 8. Replacement validations: missing replacedEmployeeId (400), missing reason (400), self-replace (400), wrong project (400)
    const repNoId = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empReplace,
      assignmentRole: 'replacement',
      fieldRole: 'supervisor_engineer',
      replacementReason: 'Cuti',
      startDate: isoDateOffset(-1),
      endDate: isoDateOffset(10),
    })
    assert.equal(repNoId.status, 400)

    const repNoReason = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empReplace,
      assignmentRole: 'replacement',
      fieldRole: 'supervisor_engineer',
      replacedEmployeeId: empSeA,
      startDate: isoDateOffset(-1),
      endDate: isoDateOffset(10),
    })
    assert.equal(repNoReason.status, 400)

    const repSelf = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empReplace,
      assignmentRole: 'replacement',
      fieldRole: 'tenaga_ahli',
      replacedEmployeeId: empReplace,
      replacementReason: 'Self',
      startDate: isoDateOffset(-1),
      endDate: isoDateOffset(10),
    })
    assert.equal(repSelf.status, 400)

    const repWrongProj = await postAsn(tok.adminNkp, {
      companyId: 'nkp',
      projectId: projNkpB,
      employeeId: empReplace,
      assignmentRole: 'replacement',
      fieldRole: 'tenaga_ahli',
      replacedEmployeeId: empSeA, // empSeA is only on projNkpA, NOT projNkpB!
      replacementReason: 'Salah proyek',
      startDate: isoDateOffset(-1),
      endDate: isoDateOffset(10),
    })
    assert.equal(repWrongProj.status, 400)
    assert.equal((await repWrongProj.json()).code, 'REPLACED_EMPLOYEE_NOT_IN_PROJECT')

    // 9. Valid replacement of SE (proves replacement is NOT restricted to tenaga_ahli!)
    const repValid = await postAsn(tok.dev, {
      companyId: 'nkp',
      projectId: projNkpA,
      employeeId: empReplace,
      assignmentRole: 'replacement',
      fieldRole: 'supervisor_engineer',
      replacedEmployeeId: empSeA,
      replacementReason: 'SE utama sedang cuti dinas',
      supervisorUsername: null,
      startDate: isoDateOffset(-1),
      endDate: isoDateOffset(10),
    })
    assert.equal(repValid.status, 201)
    const repId = (await repValid.json()).item.id

    // 10. PATCH endDate < startDate -> 400; PATCH status='ended' preserves history
    const badPatchEnd = await fetch(`${BASE}/api/v1/field/assignments/${repId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.adminNkp}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ endDate: isoDateOffset(-20) }),
    })
    assert.equal(badPatchEnd.status, 400)

    const endPatch = await fetch(`${BASE}/api/v1/field/assignments/${repId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok.adminNkp}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'ended' }),
    })
    assert.equal(endPatch.status, 200)
    assert.equal((await endPatch.json()).item.status, 'ended')

    // Verify historical assignment preserved in DB (not deleted)
    const { rows: histCheck } = await pool.query('select status from project_assignments where id = $1', [repId])
    assert.equal(histCheck[0].status, 'ended')

    // Keep opAId referenced for sanity
    assert.ok(opAId)
  })

  it('Gate 2: Field Context & Authorization based strictly on project_assignments.field_role (NOT employees.jabatan)', async () => {
    // 1. userA has HR jabatan='Tenaga Ahli Sipil', but field_role='operator_komputer' on projNkpA & 'tenaga_ahli' on projNkpB
    const meA = await fetch(`${BASE}/api/v1/field/me`, {
      headers: { Authorization: `Bearer ${tok.userA}` },
    })
    assert.equal(meA.status, 200)
    const meAData = await meA.json()
    assert.equal(meAData.user.isFieldOperator, true)
    assert.equal(meAData.assignments.length, 2)

    // userA CAN see team assignments on projNkpA (where field_role='operator_komputer') -> sees both empSeA & empShared (2 active)
    const teamA = await fetch(`${BASE}/api/v1/field/assignments?projectId=${projNkpA}`, {
      headers: { Authorization: `Bearer ${tok.userA}` },
    })
    const teamAData = await teamA.json()
    assert.equal(teamAData.items.length, 2)

    // userA CANNOT see other people on projNkpB (where userA is only tenaga_ahli) -> only sees own (1)
    const teamB = await fetch(`${BASE}/api/v1/field/assignments?projectId=${projNkpB}`, {
      headers: { Authorization: `Bearer ${tok.userA}` },
    })
    const teamBData = await teamB.json()
    assert.equal(teamBData.items.length, 1)
    assert.equal(teamBData.items[0].employee_id, empShared)

    // 2. Unmapped user (employee_id = null) rejected 403 on attendance
    const unmapAtt = await fetch(`${BASE}/api/v1/field/attendances`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.userUnmapped}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: crypto.randomUUID(),
        attendanceType: 'check_in',
        clientTimestamp: new Date().toISOString(),
        photoBypassReason: 'Test unmapped',
      }),
    })
    assert.equal(unmapAtt.status, 403)

    // 3. Supervisor boundary: create & submit timesheet for userA on projNkpA (supervised by seA, NOT seB)
    const asnOpA = meAData.assignments.find((a) => a.project_id === projNkpA)
    const today = isoDateOffset(-1)
    const tsPut = await fetch(`${BASE}/api/v1/field/timesheets`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${tok.userA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientEventId: crypto.randomUUID(),
        assignmentId: asnOpA.id,
        workDate: today,
        entries: [
          {
            clientEventId: crypto.randomUUID(),
            startAt: `${today}T08:00:00+07:00`,
            endAt: `${today}T12:00:00+07:00`,
            category: 'Dokumen Lapangan',
            description: 'Rekap laporan harian proyek A',
          },
        ],
      }),
    })
    assert.equal(tsPut.status, 200)
    const tsId = (await tsPut.json()).record.id

    const sub = await fetch(`${BASE}/api/v1/field/timesheets/submit-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.userA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchPeriod: today.slice(0, 7), timesheetIds: [tsId] }),
    })
    assert.equal(sub.status, 200)

    // seB (NOT supervisor of projNkpA) CANNOT approve -> 403
    const revSeB = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.seB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [tsId] }),
    })
    assert.equal(revSeB.status, 403)

    // userA (self) CANNOT self-approve -> 403 SELF_APPROVAL_NOT_ALLOWED
    const revSelf = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.userA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [tsId] }),
    })
    assert.equal(revSelf.status, 403)
    assert.equal((await revSelf.json()).code, 'SELF_APPROVAL_NOT_ALLOWED')

    // seA (direct supervisor_username) CAN approve -> 200
    const revSeA = await fetch(`${BASE}/api/v1/field/timesheets/review-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.seA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', timesheetIds: [tsId], remarks: 'OK' }),
    })
    assert.equal(revSeA.status, 200)
  })
})
