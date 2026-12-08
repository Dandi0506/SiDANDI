// SiDANDI Attendance — Gate 3.2E Unit/Mock E2E Guard & Static Harness Tests
// Tests D1–D12 (T-29), full server/** append-only audit (T-27), and non-live package.json harness separation (T-34).
// ZERO live DB connections, ZERO db/connect.mjs imports.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  E2eGuardError,
  acquireIsolatedE2eConnection,
  assertPreConnectionGuards,
  parseDbUrlFingerprint,
  runStrictE2eCleanup,
  validateE2eFixtureIdentity,
} from './helpers/e2eDbGuard.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const GUARD_HELPER_SRC = fs.readFileSync(path.resolve(__dirname, 'helpers/e2eDbGuard.mjs'), 'utf8')
const GUARD_TEST_SRC = fs.readFileSync(path.resolve(__dirname, 'e2e-guard.test.mjs'), 'utf8')

const DEV_PRIMARY_URL = 'postgresql://devuser:devpass@db.supabase.example.co:5432/postgres?sslmode=verify-full'
const ISOLATED_TEST_URL = 'postgresql://testuser:testpass@127.0.0.1:5433/sidandi_e2e_test'

function makeSafeE2eEnv(overrides = {}) {
  return {
    SIDANDI_ENV: 'development',
    NODE_ENV: 'development',
    DATABASE_URL: DEV_PRIMARY_URL,
    TEST_DATABASE_URL: ISOLATED_TEST_URL,
    SIDANDI_E2E_DB_ALLOWLIST: '127.0.0.1:5433/sidandi_e2e_test',
    SIDANDI_E2E_ALLOW_LIVE_WRITE: '1',
    SIDANDI_E2E_TARGET_ID: 'sidandi_isolated_test_v1',
    ...overrides,
  }
}

function createMockE2ePoolFactory({
  currentDatabase = 'sidandi_e2e_test',
  markerRows = [{ target_id: 'sidandi_isolated_test_v1' }],
  markerThrows = false,
  lockGranted = true,
  operationalCounts = {},
  deleteErrorTable = null,
  postCleanupCounts = {},
} = {}) {
  const executed = []
  let createPoolCalls = 0
  let released = false
  let ended = false

  function isWriteSql(sql) {
    return /^\s*(insert|update|delete|truncate|create|drop|alter|grant|revoke)\b/i.test(sql)
  }

  async function createPoolFn() {
    createPoolCalls += 1
    return {
      async connect() {
        return {
          async query(sql, params = []) {
            const norm = sql.replace(/\s+/g, ' ').trim().toLowerCase()
            executed.push({ sql, norm, params, isWrite: isWriteSql(norm) })

            if (norm.startsWith('select current_database()')) {
              return { rows: [{ db: currentDatabase, addr: '127.0.0.1', port: 5433 }], rowCount: 1 }
            }
            if (norm.includes('from sidandi_test_target_marker')) {
              if (markerThrows) throw new Error('relation "sidandi_test_target_marker" does not exist')
              return { rows: markerRows, rowCount: markerRows.length }
            }
            if (norm.startsWith('select pg_try_advisory_lock')) {
              return { rows: [{ locked: lockGranted }], rowCount: 1 }
            }
            if (norm.startsWith('select pg_advisory_unlock')) {
              return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 }
            }
            for (const tbl of ['attendances', 'approvals', 'project_assignments', 'timesheets']) {
              if (norm.includes(`from ${tbl} `) && norm.includes('lower(company_id) in')) {
                return { rows: [{ cnt: Number(operationalCounts[tbl] || 0) }], rowCount: 1 }
              }
              if (norm.includes(`delete from ${tbl}`) && deleteErrorTable === tbl) {
                throw new Error(`DELETE failed on ${tbl}`)
              }
              if (norm.startsWith(`select count`) && norm.includes(`from ${tbl}`)) {
                return { rows: [{ cnt: Number(postCleanupCounts[tbl] || 0) }], rowCount: 1 }
              }
            }
            return { rows: [], rowCount: 0 }
          },
          release() {
            released = true
          },
        }
      },
      async end() {
        ended = true
      },
    }
  }

  return {
    createPoolFn,
    getStats: () => ({
      createPoolCalls,
      executed,
      writeCount: executed.filter((q) => q.isWrite).length,
      released,
      ended,
    }),
  }
}

function collectJsFilesRecursive(dirPath) {
  const results = []
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectJsFilesRecursive(full))
    } else if (entry.isFile() && /\.(mjs|js)$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results
}

// ===========================================================================
// 1. Pre-Write E2E Database Guards D1–D12 (T-29)
// ===========================================================================
describe('Gate 3.2E — Pre-Write E2E Isolation Guards D1–D12 (T-29)', () => {
  it('D1–D4: rejects missing TEST_DATABASE_URL, identical URL, normalized fingerprint match, and non-allowlisted target before opening any pool', async () => {
    // D1: Missing TEST_DATABASE_URL while DATABASE_URL is set -> 0 createPoolFn calls
    const m1 = createMockE2ePoolFactory()
    await assert.rejects(
      () => acquireIsolatedE2eConnection({ env: makeSafeE2eEnv({ TEST_DATABASE_URL: '' }), createPoolFn: m1.createPoolFn }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_MISSING_TEST_URL'
    )
    assert.equal(m1.getStats().createPoolCalls, 0)

    // D2: Exact same string as DATABASE_URL -> 0 calls
    const m2 = createMockE2ePoolFactory()
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({
            TEST_DATABASE_URL: DEV_PRIMARY_URL,
            SIDANDI_E2E_DB_ALLOWLIST: 'db.supabase.example.co:5432/postgres',
          }),
          createPoolFn: m2.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_SAME_AS_PRIMARY_URL'
    )
    assert.equal(m2.getStats().createPoolCalls, 0)

    // D3: Different string syntax (postgres: vs postgresql:, uppercase host, omitted :5432, different credentials/query)
    //     but identical normalized host:port/database fingerprint -> 0 calls
    const m3 = createMockE2ePoolFactory()
    const disguisedPrimaryUrl = 'postgres://otheruser:otherpass@DB.SUPABASE.EXAMPLE.CO/postgres'
    assert.equal(parseDbUrlFingerprint(disguisedPrimaryUrl).hostPortDb, parseDbUrlFingerprint(DEV_PRIMARY_URL).hostPortDb)
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({
            TEST_DATABASE_URL: disguisedPrimaryUrl,
            SIDANDI_E2E_DB_ALLOWLIST: 'db.supabase.example.co:5432/postgres',
          }),
          createPoolFn: m3.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_FINGERPRINT_MATCH'
    )
    assert.equal(m3.getStats().createPoolCalls, 0)

    // D4: Target not in SIDANDI_E2E_DB_ALLOWLIST (or empty allowlist) -> 0 calls
    const m4 = createMockE2ePoolFactory()
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({ SIDANDI_E2E_DB_ALLOWLIST: '127.0.0.1:5433/some_other_db' }),
          createPoolFn: m4.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_NOT_ALLOWLISTED'
    )
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({ SIDANDI_E2E_DB_ALLOWLIST: '' }),
          createPoolFn: m4.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_NOT_ALLOWLISTED'
    )
    assert.equal(m4.getStats().createPoolCalls, 0)
  })

  it('D5–D8: rejects production env, Render runtime, missing opt-in flag, and operational/non-prefixed fixture identities', async () => {
    const mock = createMockE2ePoolFactory()

    // D5: Production runtime rejected (0 pool calls)
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({ SIDANDI_ENV: 'production', NODE_ENV: 'production' }),
          createPoolFn: mock.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_PRODUCTION_ENV'
    )

    // D6: Render env rejected (0 pool calls)
    await assert.rejects(
      () =>
        acquireIsolatedE2eConnection({
          env: makeSafeE2eEnv({ RENDER: 'true' }),
          createPoolFn: mock.createPoolFn,
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_RENDER_ENV'
    )

    // D7: Explicit write opt-in required (0 pool calls)
    for (const badFlag of ['', '0', 'true', undefined]) {
      await assert.rejects(
        () =>
          acquireIsolatedE2eConnection({
            env: makeSafeE2eEnv({ SIDANDI_E2E_ALLOW_LIVE_WRITE: badFlag }),
            createPoolFn: mock.createPoolFn,
          }),
        (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_OPT_IN_REQUIRED'
      )
    }
    assert.equal(mock.getStats().createPoolCalls, 0)

    // D8: Fixture identity guard blocks operational tenants ('nkp'/'phl') & non-prefixed identifiers
    for (const badCo of ['nkp', 'PHL', 'shared', 'random_company']) {
      assert.throws(
        () => validateE2eFixtureIdentity({ runId: 'run1', companyId: badCo }),
        (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_INVALID_FIXTURE_IDENTITY'
      )
    }
    assert.throws(
      () => validateE2eFixtureIdentity({ runId: 'run1', companyId: '__e2e_run1_co', username: 'sup_nkp' }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_INVALID_FIXTURE_IDENTITY'
    )
    assert.equal(
      validateE2eFixtureIdentity({
        runId: 'run1',
        companyId: '__e2e_run1_co',
        username: '__e2e_run1_sup',
        code: '__e2e_run1_prj',
      }).ok,
      true
    )
  })

  it('D9, D10, D12: aborts with 0 writes when target marker mismatches/missing, operational data exists, or advisory lock busy', async () => {
    // D9a: Marker table missing -> throws before any write
    const mMarkerMissing = createMockE2ePoolFactory({ markerThrows: true })
    await assert.rejects(
      () => acquireIsolatedE2eConnection({ env: makeSafeE2eEnv(), createPoolFn: mMarkerMissing.createPoolFn }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_TARGET_MARKER_MISMATCH'
    )
    assert.equal(mMarkerMissing.getStats().writeCount, 0)
    assert.equal(mMarkerMissing.getStats().released, true)
    assert.equal(mMarkerMissing.getStats().ended, true)

    // D9b: Marker ID mismatch -> throws before any write
    const mMarkerWrong = createMockE2ePoolFactory({ markerRows: [{ target_id: 'different_db_marker' }] })
    await assert.rejects(
      () => acquireIsolatedE2eConnection({ env: makeSafeE2eEnv(), createPoolFn: mMarkerWrong.createPoolFn }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_TARGET_MARKER_MISMATCH'
    )
    assert.equal(mMarkerWrong.getStats().writeCount, 0)

    // D12: Advisory lock unavailable -> throws before any write
    const mBusy = createMockE2ePoolFactory({ lockGranted: false })
    await assert.rejects(
      () => acquireIsolatedE2eConnection({ env: makeSafeE2eEnv(), createPoolFn: mBusy.createPoolFn }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_LOCK_UNAVAILABLE'
    )
    assert.equal(mBusy.getStats().writeCount, 0)

    // D10: Operational data found on attendances -> throws & releases lock with 0 writes
    const mOpData = createMockE2ePoolFactory({ operationalCounts: { attendances: 3 } })
    await assert.rejects(
      () => acquireIsolatedE2eConnection({ env: makeSafeE2eEnv(), createPoolFn: mOpData.createPoolFn }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_OPERATIONAL_DATA_DETECTED'
    )
    assert.equal(mOpData.getStats().writeCount, 0)
    assert.equal(mOpData.getStats().executed.some((q) => q.norm.startsWith('select pg_advisory_unlock')), true)
  })

  it('D11 & Happy Path: strict cleanup never swallows DELETE errors, rejects remaining residue, and succeeds when zero residue remains', async () => {
    const mCleanOk = createMockE2ePoolFactory()
    const handle = await acquireIsolatedE2eConnection({
      env: makeSafeE2eEnv(),
      createPoolFn: mCleanOk.createPoolFn,
    })
    assert.equal(handle.targetId, 'sidandi_isolated_test_v1')

    const cleanRes = await runStrictE2eCleanup({
      client: handle.client,
      runId: 'run1',
      deleteSteps: [
        { label: 'approvals', sql: "delete from approvals where company_id = '__e2e_run1_co'", params: [] },
        { label: 'attendances', sql: "delete from attendances where company_id = '__e2e_run1_co'", params: [] },
      ],
      verifyZeroQueries: [
        { label: 'attendances', sql: "select count(*)::int as cnt from attendances where company_id = '__e2e_run1_co'", params: [] },
      ],
    })
    assert.equal(cleanRes.ok, true)
    await handle.release()

    // D11a: DELETE failure is NEVER swallowed
    const mDelFail = createMockE2ePoolFactory({ deleteErrorTable: 'approvals' })
    const hFail = await acquireIsolatedE2eConnection({
      env: makeSafeE2eEnv(),
      createPoolFn: mDelFail.createPoolFn,
    })
    await assert.rejects(
      () =>
        runStrictE2eCleanup({
          client: hFail.client,
          runId: 'run1',
          deleteSteps: [
            { label: 'approvals', sql: "delete from approvals where company_id = '__e2e_run1_co'", params: [] },
          ],
          verifyZeroQueries: [],
        }),
      (err) => err instanceof E2eGuardError && err.code === 'E2E_GUARD_CLEANUP_FAILED' && err.details.deleteErrors.length === 1
    )
    await hFail.release()

    // D11b: Remaining post-delete residue > 0 throws E2E_GUARD_CLEANUP_FAILED
    const mResidue = createMockE2ePoolFactory({ postCleanupCounts: { attendances: 2 } })
    const hResidue = await acquireIsolatedE2eConnection({
      env: makeSafeE2eEnv(),
      createPoolFn: mResidue.createPoolFn,
    })
    await assert.rejects(
      () =>
        runStrictE2eCleanup({
          client: hResidue.client,
          runId: 'run1',
          deleteSteps: [
            { label: 'attendances', sql: "delete from attendances where company_id = '__e2e_run1_co'", params: [] },
          ],
          verifyZeroQueries: [
            { label: 'attendances', sql: "select count(*)::int as cnt from attendances where company_id = '__e2e_run1_co'", params: [] },
          ],
        }),
      (err) =>
        err instanceof E2eGuardError &&
        err.code === 'E2E_GUARD_CLEANUP_FAILED' &&
        err.details.residues.length === 1 &&
        err.details.residues[0].remaining === 2
    )
    await hResidue.release()
  })

  it('assertPreConnectionGuards validates well-formed TEST_DATABASE_URL without touching process.env', () => {
    const ok = assertPreConnectionGuards(makeSafeE2eEnv())
    assert.equal(ok.fingerprint.hostPortDb, '127.0.0.1:5433/sidandi_e2e_test')
    assert.equal(ok.targetId, 'sidandi_isolated_test_v1')
  })
})

// ===========================================================================
// 2. Full server/** Append-Only Approvals Audit (T-27) & Harness Isolation (T-34)
// ===========================================================================
describe('Gate 3.2E — Static Audits T-27 (server/**) & T-34 (package.json Harness)', () => {
  it('T-27: zero UPDATE approvals or DELETE FROM approvals anywhere in server/**', () => {
    const serverFiles = collectJsFilesRecursive(path.join(ROOT_DIR, 'server'))
    assert.ok(serverFiles.length > 0)
    for (const filePath of serverFiles) {
      const content = fs.readFileSync(filePath, 'utf8')
      const rel = path.relative(ROOT_DIR, filePath)
      assert.equal(
        /\b(update\s+approvals|delete\s+from\s+approvals)\b/i.test(content),
        false,
        `Forbidden approval mutation SQL found in ${rel}`
      )
    }
  })

  it('T-34: package.json default test excludes wildcards & all 5 live-DB test files; guard files never import db/connect.mjs', () => {
    // 1. Guard helper & tests never import db/connect.mjs (no accidental .env load)
    const dbConnectImportRegex = /(?:from|import\s*\(?)\s*['"][^'"]*db\/connect\.mjs['"]/
    assert.equal(dbConnectImportRegex.test(GUARD_HELPER_SRC), false)
    assert.equal(dbConnectImportRegex.test(GUARD_TEST_SRC), false)

    // 2. Parse package.json scripts
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'))
    const defaultTestScript = String(pkg?.scripts?.test || '')
    assert.equal(defaultTestScript.includes('*'), false, 'scripts.test must NOT contain wildcard globs')

    const liveDbFiles = [
      'tests/field-live-pg.test.mjs',
      'tests/tenant-isolation.test.mjs',
      'tests/field-p2b-step3.test.mjs',
      'tests/field-p2b-step4.test.mjs',
      'tests/field-p2b-step5.test.mjs',
    ]
    for (const liveFile of liveDbFiles) {
      assert.equal(defaultTestScript.includes(liveFile), false, `Live DB test leaked into scripts.test: ${liveFile}`)
    }

    // 3. Every file listed in scripts.test must exist & must not import db/connect.mjs with bare executable createPool()
    const tokens = defaultTestScript.split(/\s+/).filter((t) => t.startsWith('tests/'))
    assert.ok(tokens.length >= 20, 'Expected explicit non-live test list in scripts.test')
    for (const relTestPath of tokens) {
      const absPath = path.join(ROOT_DIR, relTestPath)
      assert.equal(fs.existsSync(absPath), true, `Missing test file in scripts.test: ${relTestPath}`)
      const src = fs.readFileSync(absPath, 'utf8')
      const strippedCode = src
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ')
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""')
      const usesLiveConnectPool = dbConnectImportRegex.test(src) && /\bcreatePool\s*\(\s*\)/.test(strippedCode)
      assert.equal(
        usesLiveConnectPool,
        false,
        `Forbidden bare no-arg createPool from db/connect found in non-live test: ${relTestPath}`
      )
    }

    // 4. Separate test:e2e & test:live:legacy scripts exist
    assert.ok(String(pkg?.scripts?.['test:e2e'] || '').includes('tests/e2e/'))
    assert.ok(String(pkg?.scripts?.['test:live:legacy'] || '').includes('tests/field-live-pg.test.mjs'))
  })
})
