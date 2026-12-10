// SiDANDI Main Security Hardening — Gate 4.1A Pure Unit Tests (H-02, H-03, H-05, H-08, H-09, H-11, H-16)
// Pure non-live suite: ZERO DB I/O, ZERO HTTP I/O.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resolveEffectiveMembershipRows, runEnsureMultiCompanyTables } from '../server/tenantIsolation.mjs'
import {
  canMutateCompanyEmployee,
  canMutateCompanyProject,
  canResolveKsoLoanAction,
  computeEffectiveCompanyRole,
  decryptSecretAtRest,
  encryptSecretAtRest,
  hasSystemDevAccess,
  hasTenantRoleAccess,
  isValidScopedR2Key,
  resolveActiveCompanySelection,
} from '../server/security.mjs'

describe('Gate 4.1A — Pure Security, Two-Key Env & Tenant Hardening Guards', () => {
  const COMPANIES = [
    { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
    { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
  ]

  it('H-02: resolveEffectiveMembershipRows eliminates global dev auto-expansion', () => {
    const devRows = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: COMPANIES,
      globalRole: 'dev',
      env: { SIDANDI_ENV: 'development', NODE_ENV: 'development' },
      allowDevFallback: false,
    })
    assert.deepEqual(devRows, [])

    const explicitDev = [{ company_id: 'nkp', role: 'dev', code: 'NKP', name: 'PT NKP' }]
    const devWithExplicit = resolveEffectiveMembershipRows({
      dbRows: explicitDev,
      companies: COMPANIES,
      globalRole: 'dev',
      env: { SIDANDI_ENV: 'development', NODE_ENV: 'development' },
      allowDevFallback: false,
    })
    assert.equal(devWithExplicit.length, 1)
    assert.equal(devWithExplicit[0].company_id, 'nkp')
  })

  it('H-03: resolveEffectiveMembershipRows enforces strict two-key env (E1 vs E2/E3/E4/E8)', () => {
    // E8 (Render style: NODE_ENV=production, SIDANDI_ENV missing), E4 (production), E2/E3 (missing/conflict)
    for (const env of [
      { NODE_ENV: 'production' },
      { SIDANDI_ENV: 'production', NODE_ENV: 'production' },
      { SIDANDI_ENV: 'development', NODE_ENV: undefined },
      { SIDANDI_ENV: 'development', NODE_ENV: 'production' },
      {},
    ]) {
      const rows = resolveEffectiveMembershipRows({
        dbRows: [],
        companies: COMPANIES,
        globalRole: 'admin',
        env,
        allowDevFallback: true,
      })
      assert.deepEqual(rows, [])
    }

    // Only E1 (both === 'development') + explicit opt-in allows fallback
    const devFallback = resolveEffectiveMembershipRows({
      dbRows: [],
      companies: COMPANIES,
      globalRole: 'user',
      env: { SIDANDI_ENV: 'development', NODE_ENV: 'development' },
      allowDevFallback: true,
    })
    assert.equal(devFallback.length, 2)
    assert.deepEqual(
      devFallback.map((r) => r.company_id),
      ['nkp', 'phl']
    )
  })

  it('H-05: resolveActiveCompanySelection rejects mismatched X-Company-Id explicitly (OOD-4.1-3 Opsi A)', () => {
    const memberships = [
      { companyId: 'nkp', code: 'NKP', baseRole: 'admin', effectiveRole: 'admin' },
    ]

    const empty = resolveActiveCompanySelection(memberships, '')
    assert.equal(empty.rejected, false)
    assert.equal(empty.membership?.companyId, 'nkp')

    const valid = resolveActiveCompanySelection(memberships, ' NKP ')
    assert.equal(valid.rejected, false)
    assert.equal(valid.membership?.companyId, 'nkp')

    for (const bad of ['phl', '../phl', 'unknown_co']) {
      const res = resolveActiveCompanySelection(memberships, bad)
      assert.equal(res.rejected, true)
      assert.equal(res.membership, null)
    }
  })

  it('H-08: isValidScopedR2Key closes Archive/ and Field/ fallthrough while preserving templates/ and TTD/', () => {
    // Blocks unknown tenant segments (no fallthrough to true)
    assert.equal(isValidScopedR2Key('Archive/acme/secret.pdf', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Archive/phl/file.pdf', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Field/acme/photo.jpg', 'Field/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Archive/nkp', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Archive/nkp/doc.pdf', 'Archive/', []), false)
    assert.equal(isValidScopedR2Key('Archive/nkp/doc.pdf', 'Archive/', 'invalid-not-array'), false)

    // Works dynamically for non-hardcoded tenant IDs when in allowedCompanyIds
    assert.equal(isValidScopedR2Key('Archive/acme/doc.pdf', 'Archive/', ['acme']), true)
    assert.equal(isValidScopedR2Key('Field/acme/emp-1/selfie.webp', 'Field/', ['acme']), true)

    // Preserves templates/ and TTD/ structural behavior
    assert.equal(isValidScopedR2Key('templates/CV_Master.docx', 'templates/'), true)
    assert.equal(isValidScopedR2Key('TTD/sign_1.png', 'TTD/'), true)
    assert.equal(isValidScopedR2Key('templates/../Archive/nkp/a.docx', 'templates/'), false)
  })

  it('H-09: encryptSecretAtRest fails closed without encryption key on non-verified-development envs', () => {
    const SECRET = 'JBSWY3DPEHPK3PXP'

    for (const env of [
      { SIDANDI_ENV: 'production', NODE_ENV: 'production' }, // E4
      { NODE_ENV: 'production' }, // E8 (Render)
      { SIDANDI_ENV: 'development', NODE_ENV: undefined }, // E2
      { SIDANDI_ENV: 'development', NODE_ENV: 'production' }, // E3
      {}, // E9
    ]) {
      assert.throws(() => encryptSecretAtRest(SECRET, '', env), /ENCRYPTION_KEY_REQUIRED/)
    }

    // Verified development allows plaintext compatibility if key empty
    assert.equal(
      encryptSecretAtRest(SECRET, '', { SIDANDI_ENV: 'development', NODE_ENV: 'development' }),
      SECRET
    )

    // With explicit key, encrypts even in E4 production
    const cipher = encryptSecretAtRest(SECRET, 'strong-master-key-2026', {
      SIDANDI_ENV: 'production',
      NODE_ENV: 'production',
    })
    assert.equal(cipher.startsWith('enc:v1:'), true)
    assert.equal(decryptSecretAtRest(cipher, 'strong-master-key-2026'), SECRET)
  })

  it('H-11: canResolveKsoLoanAction blocks self-approval & global dev shortcut across all roles', () => {
    for (const action of ['approve', 'reject']) {
      assert.equal(
        canResolveKsoLoanAction({
          globalRole: 'dev',
          action,
          ownerEffectiveRole: 'admin',
          borrowerEffectiveRole: 'admin',
          requestedBy: 'Dev_User',
          actorUsername: 'dev_user',
        }),
        false
      )
      assert.equal(
        canResolveKsoLoanAction({
          globalRole: 'dev',
          action,
          ownerEffectiveRole: 'user', // dev global bypass removed
          borrowerEffectiveRole: 'admin',
          requestedBy: 'requester_1',
          actorUsername: 'dev_user',
        }),
        false
      )
      assert.equal(
        canResolveKsoLoanAction({
          action,
          ownerEffectiveRole: 'admin',
          borrowerEffectiveRole: 'user',
          requestedBy: 'requester_1',
          actorUsername: 'owner_admin',
        }),
        true
      )
    }
  })

  it('H-16: removes global dev shortcut from tenant guards and separates system vs tenant role helpers', () => {
    // computeEffectiveCompanyRole no longer elevates global dev to 'dev' over 'user' baseRole
    const res = computeEffectiveCompanyRole({
      globalRole: 'dev',
      baseRole: 'user',
      elevatedUntil: null,
    })
    assert.equal(res.baseRole, 'user')
    assert.equal(res.effectiveRole, 'user')

    // System vs tenant helper separation
    assert.equal(hasSystemDevAccess({ role: 'dev' }), true)
    assert.equal(hasSystemDevAccess({ role: 'admin' }), false)

    assert.equal(
      hasTenantRoleAccess(
        { activeCompanyId: 'nkp', effectiveRole: 'user', invalidRequestedCompany: false },
        ['admin']
      ),
      false
    )
    assert.equal(
      hasTenantRoleAccess(
        { activeCompanyId: null, effectiveRole: 'admin', invalidRequestedCompany: false },
        ['admin']
      ),
      false
    )
    assert.equal(
      hasTenantRoleAccess(
        { activeCompanyId: 'nkp', effectiveRole: 'admin', invalidRequestedCompany: true },
        ['admin']
      ),
      false
    )
    assert.equal(
      hasTenantRoleAccess(
        { activeCompanyId: 'nkp', effectiveRole: 'admin', invalidRequestedCompany: false },
        ['admin']
      ),
      true
    )

    // Tenant mutation guards reject missing activeCompanyId or globalRole='dev' with effectiveRole='user'
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'dev',
        effectiveRole: 'user',
        projectCompanyId: 'nkp',
        activeCompanyId: 'nkp',
      }),
      false
    )
    assert.equal(
      canMutateCompanyProject({
        effectiveRole: 'admin',
        projectCompanyId: 'shared',
        activeCompanyId: '',
      }),
      false
    )
    assert.equal(
      canMutateCompanyEmployee({
        globalRole: 'dev',
        effectiveRole: 'user',
        employeeHomeCompanyId: 'nkp',
        activeCompanyId: 'nkp',
      }),
      false
    )
    assert.equal(
      canMutateCompanyEmployee({
        effectiveRole: 'admin',
        employeeHomeCompanyId: null,
        activeCompanyId: '',
      }),
      false
    )
  })

  it('H-01 (Gate 4.1B): runEnsureMultiCompanyTables eliminates CROSS JOIN, adds provenance DDL, and defaults activity_logs.company_id to system', async () => {
    const queries = []
    const mockPool = {
      async query(sql, params = []) {
        queries.push({ sql: String(sql), params })
        return { rows: [], rowCount: 0 }
      },
    }

    await runEnsureMultiCompanyTables(mockPool)
    assert.ok(queries.length >= 1)
    const combinedSql = queries.map((q) => q.sql.toLowerCase()).join('\n')

    assert.doesNotMatch(combinedSql, /\bcross\s+join\b/)
    assert.doesNotMatch(combinedSql, /\binsert\s+into\s+account_companies\b/)
    assert.match(combinedSql, /add\s+column\s+if\s+not\s+exists\s+provenance_status\s+text\s+not\s+null\s+default\s+'unverified_historical'/)
    assert.match(combinedSql, /add\s+column\s+if\s+not\s+exists\s+provenance_verified_by\s+text/)
    assert.match(combinedSql, /add\s+column\s+if\s+not\s+exists\s+provenance_verified_at\s+timestamptz/)
    assert.match(combinedSql, /create\s+index\s+if\s+not\s+exists\s+account_companies_prov_idx\s+on\s+account_companies\s*\(\s*username\s*,\s*provenance_status\s*\)/)
    assert.match(combinedSql, /alter\s+table\s+if\s+exists\s+activity_logs[\s\S]*add\s+column\s+if\s+not\s+exists\s+company_id\s+text\s+not\s+null\s+default\s+'system'/)
    assert.doesNotMatch(combinedSql, /activity_logs[\s\S]*default\s+'nkp'/)
  })

  it('Gate PDF-1: isValidScopedR2Key enforces tenant prefix on pdf-cache/', () => {
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/deadbeef.pdf', 'pdf-cache/', ['nkp']), true)
    assert.equal(isValidScopedR2Key('pdf-cache/phl/deadbeef.pdf', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/deadbeef.pdf', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/../phl/deadbeef.pdf', 'pdf-cache/', ['nkp']), false)
  })

  it('Gate BDL-1: isValidScopedR2Key enforces tenant prefix on EmployeeDocs/', () => {
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), true)
    assert.equal(isValidScopedR2Key('EmployeeDocs/phl/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/', 'EmployeeDocs/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('EmployeeDocs/nkp/../phl/emp-1/Data.pdf', 'EmployeeDocs/', ['nkp']), false)
  })
})
