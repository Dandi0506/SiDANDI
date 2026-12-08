// SiDANDI Gate 3.2E — Pre-Write Isolated E2E Database Guard (Guards G1–G8 / Tests D1–D12)
// Pure / dependency-injected module: NEVER imports db/connect.mjs (prevents auto-loading .env).
import { resolveVerifiedRuntimeEnvironment } from '../../server/attendanceContract.mjs'

const OPERATIONAL_COMPANY_IDS = new Set(['nkp', 'phl', 'shared'])
const DEFAULT_OPERATIONAL_CHECK_TABLES = Object.freeze([
  'attendances',
  'approvals',
  'project_assignments',
  'timesheets',
])

export class E2eGuardError extends Error {
  constructor(code, message, details = null) {
    super(`[${code}] ${message}`)
    this.name = 'E2eGuardError'
    this.code = code
    this.details = details
  }
}

/**
 * Normalizes a PostgreSQL URL into a credential/query-agnostic host:port/database fingerprint.
 * Handles postgres: vs postgresql:, uppercase hostnames, and omitted default port 5432.
 */
export function parseDbUrlFingerprint(rawUrl) {
  const input = String(rawUrl || '').trim()
  if (!input) {
    throw new E2eGuardError('E2E_GUARD_INVALID_URL', 'Database URL kosong atau tidak terdefinisi.')
  }

  let parsed
  try {
    parsed = new URL(input)
  } catch {
    throw new E2eGuardError('E2E_GUARD_INVALID_URL', 'Format database URL tidak valid.')
  }

  const protocol = String(parsed.protocol || '').toLowerCase()
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new E2eGuardError('E2E_GUARD_INVALID_URL', `Protokol '${protocol}' bukan URL PostgreSQL yang sah.`)
  }

  const host = String(parsed.hostname || '').trim().toLowerCase()
  const port = String(parsed.port || '5432').trim()
  const database = String(parsed.pathname || '').replace(/^\/+/, '').trim().toLowerCase()

  if (!host || !database) {
    throw new E2eGuardError('E2E_GUARD_INVALID_URL', 'Host atau nama database tidak ditemukan pada URL.')
  }

  return {
    host,
    port,
    database,
    hostPortDb: `${host}:${port}/${database}`,
  }
}

function normalizeAllowlistEntry(rawEntry) {
  const entry = String(rawEntry || '').trim()
  if (!entry) return ''
  if (/^postgres(ql)?:\/\//i.test(entry)) {
    return parseDbUrlFingerprint(entry).hostPortDb
  }
  const slashIdx = entry.indexOf('/')
  if (slashIdx <= 0 || slashIdx === entry.length - 1) {
    throw new E2eGuardError(
      'E2E_GUARD_NOT_ALLOWLISTED',
      `Entri SIDANDI_E2E_DB_ALLOWLIST tidak valid: '${entry}' (gunakan host:port/database).`
    )
  }
  const hostPort = entry.slice(0, slashIdx).trim().toLowerCase()
  const dbName = entry.slice(slashIdx + 1).replace(/^\/+/, '').trim().toLowerCase()
  if (!dbName) {
    throw new E2eGuardError('E2E_GUARD_NOT_ALLOWLISTED', `Nama database kosong pada allowlist: '${entry}'.`)
  }
  const normalizedHostPort = hostPort.includes(':') ? hostPort : `${hostPort}:5432`
  return `${normalizedHostPort}/${dbName}`
}

/**
 * Evaluates all pre-connection E2E isolation guards (D1–D7) before any pool is instantiated.
 */
export function assertPreConnectionGuards(env = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {}
  const testUrl = String(safeEnv.TEST_DATABASE_URL || '').trim()
  const primaryUrl = String(safeEnv.DATABASE_URL || '').trim()

  // D1 (G1): Dedicated TEST_DATABASE_URL required; zero fallback to DATABASE_URL
  if (!testUrl) {
    throw new E2eGuardError(
      'E2E_GUARD_MISSING_TEST_URL',
      'TEST_DATABASE_URL wajib diisi; fallback ke DATABASE_URL dilarang keras.'
    )
  }

  // D5 (G4): Reject production environment tokens strictly
  const verifiedEnv = resolveVerifiedRuntimeEnvironment(safeEnv)
  const rawNodeEnv = String(safeEnv.NODE_ENV || '').trim().toLowerCase()
  const rawSidandiEnv = String(safeEnv.SIDANDI_ENV || '').trim().toLowerCase()
  if (verifiedEnv.status === 'production' || rawNodeEnv === 'production' || rawSidandiEnv === 'production') {
    throw new E2eGuardError(
      'E2E_GUARD_PRODUCTION_ENV',
      'Eksekusi E2E tulis dilarang keras pada environment production.'
    )
  }

  // D6 (G4): Reject Render runtime
  if (String(safeEnv.RENDER || '').trim() !== '') {
    throw new E2eGuardError('E2E_GUARD_RENDER_ENV', 'Eksekusi E2E tulis dilarang keras pada environment Render (RENDER terdeteksi).')
  }

  // D7 (G4): Require explicit opt-in flag
  if (String(safeEnv.SIDANDI_E2E_ALLOW_LIVE_WRITE || '').trim() !== '1') {
    throw new E2eGuardError(
      'E2E_GUARD_OPT_IN_REQUIRED',
      "Opt-in eksplisit SIDANDI_E2E_ALLOW_LIVE_WRITE='1' wajib diset sebelum menulis ke DB test."
    )
  }

  const testFp = parseDbUrlFingerprint(testUrl)

  // D2 (G1): Exact URL equality match against primary DATABASE_URL
  if (primaryUrl && testUrl === primaryUrl) {
    throw new E2eGuardError(
      'E2E_GUARD_SAME_AS_PRIMARY_URL',
      'TEST_DATABASE_URL identik dengan DATABASE_URL; koneksi dibatalkan untuk melindungi database utama.'
    )
  }

  // D3 (G1): Normalized host:port/database fingerprint match against primary DATABASE_URL
  if (primaryUrl) {
    let primaryFp = null
    try {
      primaryFp = parseDbUrlFingerprint(primaryUrl)
    } catch {
      primaryFp = null
    }
    if (primaryFp && testFp.hostPortDb === primaryFp.hostPortDb) {
      throw new E2eGuardError(
        'E2E_GUARD_FINGERPRINT_MATCH',
        `TEST_DATABASE_URL menunjuk ke host:port/database yang sama dengan DATABASE_URL (${testFp.hostPortDb}).`,
        { hostPortDb: testFp.hostPortDb }
      )
    }
  }

  // D4 (G2): Target MUST appear explicitly in SIDANDI_E2E_DB_ALLOWLIST
  const rawAllowlist = String(safeEnv.SIDANDI_E2E_DB_ALLOWLIST || '').trim()
  const allowlist = rawAllowlist
    ? rawAllowlist.split(',').map((s) => normalizeAllowlistEntry(s)).filter(Boolean)
    : []

  if (allowlist.length === 0 || !allowlist.includes(testFp.hostPortDb)) {
    throw new E2eGuardError(
      'E2E_GUARD_NOT_ALLOWLISTED',
      `Target '${testFp.hostPortDb}' tidak terdaftar pada SIDANDI_E2E_DB_ALLOWLIST.`,
      { hostPortDb: testFp.hostPortDb }
    )
  }

  return {
    testUrl,
    fingerprint: testFp,
    targetId: String(safeEnv.SIDANDI_E2E_TARGET_ID || '').trim(),
  }
}

/**
 * Validates that E2E fixture identities never touch operational tenants/records (D8 / G6).
 */
export function validateE2eFixtureIdentity({ runId, companyId, username, code } = {}) {
  const cleanRunId = String(runId || '').trim()
  if (!/^[a-z0-9_-]{3,40}$/i.test(cleanRunId)) {
    throw new E2eGuardError('E2E_GUARD_INVALID_FIXTURE_IDENTITY', 'runId fixture E2E tidak valid.')
  }

  const expectedPrefixes = [`__e2e_${cleanRunId.toLowerCase()}_`, `e2e_${cleanRunId.toLowerCase()}_`]
  const hasPrefix = (val) => {
    const low = String(val || '').trim().toLowerCase()
    return expectedPrefixes.some((p) => low.startsWith(p))
  }

  if (companyId !== undefined) {
    const cleanCo = String(companyId || '').trim().toLowerCase()
    if (!cleanCo || OPERATIONAL_COMPANY_IDS.has(cleanCo) || !hasPrefix(cleanCo)) {
      throw new E2eGuardError(
        'E2E_GUARD_INVALID_FIXTURE_IDENTITY',
        `companyId fixture '${companyId}' ditolak (dilarang menggunakan tenant operasional atau tanpa prefix __e2e_${cleanRunId}_).`
      )
    }
  }

  if (username !== undefined && !hasPrefix(username)) {
    throw new E2eGuardError(
      'E2E_GUARD_INVALID_FIXTURE_IDENTITY',
      `username fixture '${username}' wajib memakai prefix __e2e_${cleanRunId}_ atau e2e_${cleanRunId}_.`
    )
  }

  if (code !== undefined && !hasPrefix(code)) {
    throw new E2eGuardError(
      'E2E_GUARD_INVALID_FIXTURE_IDENTITY',
      `kode fixture '${code}' wajib memakai prefix __e2e_${cleanRunId}_ atau e2e_${cleanRunId}_.`
    )
  }

  return {
    ok: true,
    runId: cleanRunId,
    prefix: `__e2e_${cleanRunId}_`,
  }
}

/**
 * Opens an isolated E2E pool/client and executes read-only verification guards (D9, D12, D10)
 * before permitting any write queries.
 */
export async function acquireIsolatedE2eConnection({
  env = {},
  createPoolFn,
  advisoryLockKey = 3202026,
  operationalTables = DEFAULT_OPERATIONAL_CHECK_TABLES,
} = {}) {
  if (typeof createPoolFn !== 'function') {
    throw new E2eGuardError('E2E_GUARD_MISSING_POOL_FACTORY', 'createPoolFn wajib disediakan melalui dependency injection.')
  }

  // Must run BEFORE createPoolFn is ever called (enforces 0 connections on D1–D7)
  const pre = assertPreConnectionGuards(env)

  const pool = await createPoolFn({ connectionString: pre.testUrl })
  let client = null
  let lockAcquired = false

  async function releaseResources() {
    if (client) {
      if (lockAcquired) {
        await client.query('select pg_advisory_unlock($1)', [advisoryLockKey]).catch(() => {})
      }
      if (typeof client.release === 'function') client.release()
    }
    if (pool && typeof pool.end === 'function') {
      await pool.end().catch(() => {})
    }
  }

  try {
    client = await pool.connect()

    // D9 (G3): Read-only server identity + target marker table check
    const identityRes = await client.query(
      'select current_database() as db, inet_server_addr()::text as addr, inet_server_port() as port'
    )
    const serverDb = String(identityRes?.rows?.[0]?.db || '').trim().toLowerCase()
    if (!serverDb || serverDb !== pre.fingerprint.database) {
      await releaseResources()
      throw new E2eGuardError(
        'E2E_GUARD_TARGET_MARKER_MISMATCH',
        `current_database() '${serverDb}' tidak cocok dengan target '${pre.fingerprint.database}'.`
      )
    }

    if (!pre.targetId) {
      await releaseResources()
      throw new E2eGuardError(
        'E2E_GUARD_TARGET_MARKER_MISMATCH',
        'SIDANDI_E2E_TARGET_ID wajib diset dan cocok dengan sidandi_test_target_marker.'
      )
    }

    let markerRes
    try {
      markerRes = await client.query(
        'select target_id from sidandi_test_target_marker where target_id = $1 limit 1',
        [pre.targetId]
      )
    } catch (markerErr) {
      await releaseResources()
      throw new E2eGuardError(
        'E2E_GUARD_TARGET_MARKER_MISMATCH',
        `Tabel marker sidandi_test_target_marker tidak ditemukan atau gagal dibaca: ${markerErr?.message || markerErr}`
      )
    }

    if (!markerRes?.rows?.length || markerRes.rows[0].target_id !== pre.targetId) {
      await releaseResources()
      throw new E2eGuardError(
        'E2E_GUARD_TARGET_MARKER_MISMATCH',
        `Marker target_id '${pre.targetId}' tidak ditemukan pada sidandi_test_target_marker.`
      )
    }

    // D12 (G7): Acquire PostgreSQL advisory lock so concurrent E2E runs fail closed
    const lockRes = await client.query('select pg_try_advisory_lock($1) as locked', [advisoryLockKey])
    if (lockRes?.rows?.[0]?.locked !== true) {
      await releaseResources()
      throw new E2eGuardError(
        'E2E_GUARD_LOCK_UNAVAILABLE',
        `Advisory lock E2E (${advisoryLockKey}) sedang digunakan oleh eksekusi lain.`
      )
    }
    lockAcquired = true

    // D10 (G5): Ensure target DB contains zero operational / non-fixture records
    for (const table of operationalTables) {
      if (!DEFAULT_OPERATIONAL_CHECK_TABLES.includes(table)) {
        await releaseResources()
        throw new E2eGuardError('E2E_GUARD_INVALID_TABLE', `Tabel inspeksi '${table}' tidak diizinkan.`)
      }
      const opCheck = await client.query(
        `select count(*)::int as cnt
           from ${table}
          where lower(company_id) in ('nkp', 'phl')
             or (lower(company_id) not like '__e2e_%' and lower(company_id) not like 'e2e_%')`
      )
      const cnt = Number(opCheck?.rows?.[0]?.cnt || 0)
      if (cnt > 0) {
        await releaseResources()
        throw new E2eGuardError(
          'E2E_GUARD_OPERATIONAL_DATA_DETECTED',
          `Data operasional/non-fixture terdeteksi pada tabel '${table}' (${cnt} baris); seluruh write dibatalkan.`,
          { table, count: cnt }
        )
      }
    }

    return {
      pool,
      client,
      fingerprint: pre.fingerprint,
      targetId: pre.targetId,
      advisoryLockKey,
      async release() {
        await releaseResources()
      },
    }
  } catch (err) {
    if (err instanceof E2eGuardError) throw err
    await releaseResources()
    throw err
  }
}

/**
 * Executes strict E2E cleanup without swallowing DELETE failures and verifies 0 residue remains (D11 / G8).
 */
export async function runStrictE2eCleanup({
  client,
  runId,
  deleteSteps = [],
  verifyZeroQueries = [],
} = {}) {
  if (!client || typeof client.query !== 'function') {
    throw new E2eGuardError('E2E_GUARD_CLEANUP_FAILED', 'Database client cleanup tidak valid.')
  }
  if (runId !== undefined) {
    validateE2eFixtureIdentity({ runId })
  }

  const deleteErrors = []
  for (const step of deleteSteps) {
    try {
      await client.query(step.sql, step.params || [])
    } catch (err) {
      deleteErrors.push({
        label: step.label || step.sql,
        message: err?.message || String(err),
      })
    }
  }

  const residues = []
  for (const check of verifyZeroQueries) {
    try {
      const res = await client.query(check.sql, check.params || [])
      const cnt = Number(res?.rows?.[0]?.cnt ?? res?.rows?.[0]?.count ?? 0)
      if (cnt > 0) {
        residues.push({ label: check.label || check.sql, remaining: cnt })
      }
    } catch (err) {
      deleteErrors.push({
        label: `verify:${check.label || check.sql}`,
        message: err?.message || String(err),
      })
    }
  }

  if (deleteErrors.length > 0 || residues.length > 0) {
    throw new E2eGuardError(
      'E2E_GUARD_CLEANUP_FAILED',
      'Cleanup E2E gagal atau meninggalkan sisa data fixture.',
      { deleteErrors, residues }
    )
  }

  return { ok: true, cleaned: true, residues: [] }
}
