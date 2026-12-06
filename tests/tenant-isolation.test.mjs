// Phase 2B Step 1 — Tenant Isolation Hardening Regression Tests
// Covers all 7 mandatory scenarios:
// 1. Single-company PHL retains PHL only after repeated boot
// 2. Single-company NKP retains NKP only after repeated boot
// 3. Explicit multi-company account retains exact memberships
// 4. Unmapped account fails closed in production (and by default)
// 5. Explicit account provisioning preserves exact companyRoles across boot
// 6. Repeated ensureMultiCompanyTables() adds zero duplicates / zero expansion
// 7. Global 'dev' retains cross-company access
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createPool } from '../db/connect.mjs'
import {
  runEnsureMultiCompanyTables,
  resolveEffectiveMembershipRows,
  buildFailClosedCompanyContext,
} from '../server/tenantIsolation.mjs'

const ACTIVE_COMPANIES = [
  { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
  { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
]

describe('Phase 2B Step 1 — Unit: Fail-Closed Membership Resolver & Global DEV', () => {
  it('4. Akun tanpa membership gagal-tertutup (fail-closed []) di production dan default, bahkan jika flag dev-fallback menyala di production', () => {
    const prodDefault = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: ACTIVE_COMPANIES,
      globalRole: 'admin',
      nodeEnv: 'production',
      allowDevFallback: false,
    })
    assert.deepEqual(prodDefault, [])

    const prodEvenWithFlag = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: ACTIVE_COMPANIES,
      globalRole: 'user',
      nodeEnv: 'production',
      allowDevFallback: true,
    })
    assert.deepEqual(prodEvenWithFlag, [])

    const devDefault = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: ACTIVE_COMPANIES,
      globalRole: 'admin',
      nodeEnv: 'development',
      allowDevFallback: false,
    })
    assert.deepEqual(devDefault, [])

    const ctx = buildFailClosedCompanyContext()
    assert.equal(ctx.activeCompanyId, null)
    assert.equal(ctx.effectiveRole, 'none')
    assert.deepEqual(ctx.accessibleCompanyIds, [])
    assert.deepEqual(ctx.memberships, [])
  })

  it('7. Role global DEV tetap memperoleh akses ke seluruh perusahaan aktif sesuai desain', () => {
    const devEmpty = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: ACTIVE_COMPANIES,
      globalRole: 'dev',
      nodeEnv: 'production',
      allowDevFallback: false,
    })
    assert.deepEqual(
      devEmpty.map((r) => `${r.company_id}:${r.role}`).sort(),
      ['nkp:dev', 'phl:dev']
    )

    const devPartial = resolveEffectiveMembershipRows({
      dbRows: [{ company_id: 'nkp', role: 'dev', code: 'NKP', name: 'PT Nusa Karya Pembangunan' }],
      companies: ACTIVE_COMPANIES,
      globalRole: 'dev',
      nodeEnv: 'production',
      allowDevFallback: false,
    })
    assert.deepEqual(
      devPartial.map((r) => `${r.company_id}:${r.role}`).sort(),
      ['nkp:dev', 'phl:dev']
    )
  })
})

describe('Phase 2B Step 1 — Live PostgreSQL: ensureMultiCompanyTables Isolation (Supabase Dev)', () => {
  const RUN_TAG = `p2b_s1_${Date.now().toString(36)}`
  const users = {
    phlOnly: `${RUN_TAG}_phl`,
    nkpOnly: `${RUN_TAG}_nkp`,
    multi: `${RUN_TAG}_multi`,
    unmapped: `${RUN_TAG}_none`,
    devUser: `${RUN_TAG}_dev`,
  }
  let pool = null

  async function seedAccount(username, role, memberships) {
    const salt = crypto.randomBytes(16)
    const hash = crypto.scryptSync('Step1Test#2026', salt, 64)
    await pool.query(
      `insert into accounts (username, role, nama_lengkap, salt, hash, created_by)
       values ($1, $2, $3, $4, $5, 'test_step1')`,
      [username, role, `Test ${username}`, salt.toString('hex'), hash.toString('hex')]
    )
    for (const [cid, r] of Object.entries(memberships)) {
      await pool.query(
        `insert into account_companies (username, company_id, role) values ($1, $2, $3)`,
        [username, cid, r]
      )
    }
  }

  async function getMemberships(username) {
    const { rows } = await pool.query(
      `select company_id, role from account_companies where username = $1 order by company_id asc`,
      [username]
    )
    return rows.map((r) => `${r.company_id}:${r.role}`)
  }

  before(async () => {
    pool = await createPool()
    assert.ok(process.env.DATABASE_URL, 'DATABASE_URL wajib tersedia untuk test live DB.')
    assert.notEqual(process.env.NODE_ENV, 'production', 'Dilarang menjalankan test mutatif di production.')

    await seedAccount(users.phlOnly, 'admin', { phl: 'admin' })
    await seedAccount(users.nkpOnly, 'user', { nkp: 'user' })
    await seedAccount(users.multi, 'admin', { nkp: 'admin', phl: 'user' })
    await seedAccount(users.unmapped, 'user', {})
    await seedAccount(users.devUser, 'dev', {})
  })

  after(async () => {
    if (pool) {
      const list = Object.values(users)
      await pool.query('delete from account_companies where username = any($1::text[])', [list]).catch(() => {})
      await pool.query('delete from accounts where username = any($1::text[])', [list]).catch(() => {})
      await pool.end()
    }
  })

  it('1, 2, 3, 5, 6, 7. Pemanggilan ulang ensureMultiCompanyTables (2x) menjaga isolasi PHL-only, NKP-only, multi-company, unmapped, dan tetap mengisi global DEV', async () => {
    // Run boot bootstrap twice consecutively to verify idempotency & zero expansion
    await runEnsureMultiCompanyTables(pool)
    await runEnsureMultiCompanyTables(pool)

    // 1. Single-company PHL tetap PHL saja
    assert.deepEqual(await getMemberships(users.phlOnly), ['phl:admin'])

    // 2. Single-company NKP tetap NKP saja
    assert.deepEqual(await getMemberships(users.nkpOnly), ['nkp:user'])

    // 3. Multi-company eksplisit mempertahankan role eksak
    assert.deepEqual(await getMemberships(users.multi), ['nkp:admin', 'phl:user'])

    // 4 & 5. Akun tanpa membership tidak diberi akses otomatis oleh boot script
    assert.deepEqual(await getMemberships(users.unmapped), [])

    // 7. Global DEV memperoleh akses ke seluruh perusahaan aktif
    assert.deepEqual(await getMemberships(users.devUser), ['nkp:dev', 'phl:dev'])
  })
})
