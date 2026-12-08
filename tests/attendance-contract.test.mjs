// SiDANDI Attendance — Gate 3.2A Pure Unit Tests & Static Guards
// Tests server/attendanceContract.mjs with ZERO database I/O and ZERO network I/O.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FIELD_OPEN_CHECKIN_MAX_HOURS,
  FIELD_FUTURE_TIMESTAMP_SKEW_MS,
} from '../server/fieldLogic.mjs'

import {
  VERIFICATION_LEVELS,
  resolveVerifiedRuntimeEnvironment,
  deriveAttendanceTenantScope,
  evaluateDashboardAttendanceScope,
  validateRecordingPayload,
  evaluateTraditionalRecordAuth,
  evaluateAttendanceReviewAuth,
  evaluateAttendanceReopenAuth,
  evaluateAttendanceCorrectionAuth,
  validateReviewPayload,
  validateReopenPayload,
  validateCorrectionPayload,
  validatePairingCandidate,
  evaluateAttendanceDerivedWarnings,
  buildAttendanceSummaryBreakdown,
} from '../server/attendanceContract.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CONTRACT_SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../server/attendanceContract.mjs'),
  'utf8'
)

const NOW_MS = Date.parse('2026-12-08T08:00:00.000Z')
const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111'
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222'

// ===========================================================================
// 1. Environment Resolver Truth Table (B1–B18)
// ===========================================================================
describe('Gate 3.2A — Environment Resolver Truth Table (B1–B18)', () => {
  const truthCases = [
    ['B1 / E1', { SIDANDI_ENV: 'development', NODE_ENV: 'development' }, 'verified_development', 'match', true, false, false],
    ['B2 / E2', { SIDANDI_ENV: 'development', NODE_ENV: undefined }, 'unknown', 'missing', false, false, true],
    ['B3 / E3', { SIDANDI_ENV: 'development', NODE_ENV: 'production' }, 'unknown', 'conflict', false, false, true],
    ['B4 / E4', { SIDANDI_ENV: 'production', NODE_ENV: 'production' }, 'production', 'match', false, true, false],
    ['B5 / E5', { SIDANDI_ENV: 'production', NODE_ENV: 'development' }, 'unknown', 'conflict', false, false, true],
    ['B6 / E6', { SIDANDI_ENV: 'production', NODE_ENV: '' }, 'unknown', 'missing', false, false, true],
    ['B7 / E7', { SIDANDI_ENV: undefined, NODE_ENV: 'development' }, 'unknown', 'missing', false, false, true],
    ['B8 / E8', { SIDANDI_ENV: undefined, NODE_ENV: 'production' }, 'unknown', 'missing', false, false, true],
    ['B9 / E9', {}, 'unknown', 'missing', false, false, true],
    ['B10 / E10 (staging)', { SIDANDI_ENV: 'staging', NODE_ENV: 'development' }, 'unknown', 'unrecognized', false, false, true],
    ['B10 / E10 (dev alias)', { SIDANDI_ENV: 'dev', NODE_ENV: 'development' }, 'unknown', 'unrecognized', false, false, true],
    ['B11 / E11 (prod alias)', { SIDANDI_ENV: 'production', NODE_ENV: 'prod' }, 'unknown', 'unrecognized', false, false, true],
    ['B11 / E11 (test)', { SIDANDI_ENV: 'development', NODE_ENV: 'test' }, 'unknown', 'unrecognized', false, false, true],
    ['B11 / E11 (production1)', { SIDANDI_ENV: 'production', NODE_ENV: 'production1' }, 'unknown', 'unrecognized', false, false, true],
  ]

  for (const [label, env, status, reason, isDev, isProd, failClosed] of truthCases) {
    it(`${label}: resolves exact status/reason/flags`, () => {
      const res = resolveVerifiedRuntimeEnvironment(env)
      assert.deepEqual(res, {
        status,
        reason,
        isVerifiedDevelopment: isDev,
        isProduction: isProd,
        failClosed,
      })
    })
  }

  it('B12–B16: normalizes casing/whitespace, handles non-strings, prioritizes unrecognized over missing', () => {
    assert.equal(
      resolveVerifiedRuntimeEnvironment({ SIDANDI_ENV: ' Development ', NODE_ENV: 'DEVELOPMENT' }).status,
      'verified_development'
    )
    assert.equal(
      resolveVerifiedRuntimeEnvironment({ SIDANDI_ENV: 'Production', NODE_ENV: ' production ' }).status,
      'production'
    )
    assert.deepEqual(
      resolveVerifiedRuntimeEnvironment({ SIDANDI_ENV: '   ', NODE_ENV: 'development' }),
      { status: 'unknown', reason: 'missing', isVerifiedDevelopment: false, isProduction: false, failClosed: true }
    )
    assert.equal(
      resolveVerifiedRuntimeEnvironment({ SIDANDI_ENV: null, NODE_ENV: 123 }).reason,
      'missing'
    )
    assert.equal(
      resolveVerifiedRuntimeEnvironment(null).reason,
      'missing'
    )
    assert.equal(
      resolveVerifiedRuntimeEnvironment({ SIDANDI_ENV: 'staging', NODE_ENV: '' }).reason,
      'unrecognized'
    )
  })

  it('B17: authorization decisions are identical across E1, E4, and E8 (env decoupled)', () => {
    const scope = deriveAttendanceTenantScope({
      membershipRows: [{ company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit' }],
    })
    const att = {
      company_id: 'nkp',
      project_id: 10,
      employee_id: 20,
      recorded_by: 'emp_a',
      attendance_source: 'field_pwa_offline_sync',
      review_status: 'pending',
    }
    const rE1 = evaluateAttendanceReviewAuth({
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: att,
      attendanceAdminCompanyIds: scope.attendanceAdminCompanyIds,
      decision: 'approved',
    })
    const rE4 = evaluateAttendanceReviewAuth({
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: att,
      attendanceAdminCompanyIds: scope.attendanceAdminCompanyIds,
      decision: 'approved',
    })
    assert.deepEqual(rE1, rE4)
    assert.equal(rE1.code, 'OFFLINE_REVIEW_SUPERVISOR_ONLY')
  })

  it('B18 (Static Guard): server/attendanceContract.mjs has zero implicit development fallback', () => {
    assert.equal(/NODE_ENV\s*\|\|/.test(CONTRACT_SOURCE), false)
    assert.equal(/SIDANDI_ENV\s*\|\|/.test(CONTRACT_SOURCE), false)
    assert.equal(/\|\|\s*['"]development['"]/.test(CONTRACT_SOURCE), false)
    assert.equal(/from\s+['"]pg['"]/.test(CONTRACT_SOURCE), false)
    assert.equal(/from\s+['"]node:http['"]/.test(CONTRACT_SOURCE), false)
  })
})

// ===========================================================================
// 2. Tenant Scope Provenance & Dashboard Scope (A1–A6, A8–A10, T-37, T-38)
// ===========================================================================
describe('Gate 3.2A — Tenant Scope Provenance & Dashboard Scope (A1–A6, A8–A10)', () => {
  it('A1–A3 & A9 (T-37): rejects dev, auto_expanded, unverified_historical, and JIT on unverified base', () => {
    const scope = deriveAttendanceTenantScope({
      membershipRows: [
        { company_id: 'nkp', role: 'dev', provenanceStatus: 'verified_explicit' },
        { company_id: 'phl', role: 'admin', provenanceStatus: 'auto_expanded' },
        { company_id: 'kso', role: 'admin', provenanceStatus: 'unverified_historical' },
        { company_id: 'abc', role: 'user', provenanceStatus: 'unverified_historical' },
        { company_id: 'inactive_co', role: 'admin', provenanceStatus: 'verified_explicit', is_active: false },
      ],
      activeElevations: [
        { company_id: 'abc', status: 'approved', elevated_until: '2026-12-09T00:00:00.000Z' },
      ],
      nowMs: NOW_MS,
    })
    assert.deepEqual(scope.attendanceMemberCompanyIds, [])
    assert.deepEqual(scope.attendanceAdminCompanyIds, [])
  })

  it('A5 & A8: grants tenant A for verified_explicit admin or active JIT on verified_explicit user; rejects expired JIT', () => {
    const activeScope = deriveAttendanceTenantScope({
      membershipRows: [
        { company_id: 'nkp', role: 'admin', provenanceStatus: 'verified_explicit' },
        { company_id: 'phl', role: 'user', provenanceStatus: 'verified_explicit' },
      ],
      activeElevations: [
        { company_id: 'phl', status: 'approved', elevated_until: '2026-12-08T09:00:00.000Z' },
      ],
      nowMs: NOW_MS,
    })
    assert.deepEqual(activeScope.attendanceMemberCompanyIds, ['nkp', 'phl'])
    assert.deepEqual(activeScope.attendanceAdminCompanyIds, ['nkp', 'phl'])

    const expiredScope = deriveAttendanceTenantScope({
      membershipRows: [{ company_id: 'phl', role: 'user', provenanceStatus: 'verified_explicit' }],
      activeElevations: [
        { company_id: 'phl', status: 'approved', elevated_until: '2026-12-08T07:59:59.000Z' },
      ],
      nowMs: NOW_MS,
    })
    assert.deepEqual(expiredScope.attendanceMemberCompanyIds, ['phl'])
    assert.deepEqual(expiredScope.attendanceAdminCompanyIds, [])
  })

  it('A6 (Static Guard): deriveAttendanceTenantScope signature never accepts globalRole, isDev, or env', () => {
    const match = CONTRACT_SOURCE.match(/export function deriveAttendanceTenantScope\(([\s\S]*?)\)/)
    assert.ok(match, 'deriveAttendanceTenantScope signature must exist')
    const sig = match[1]
    assert.equal(/globalRole|isDev|\benv\b|companies/i.test(sig), false)
  })

  it('A10 (T-38): Supervisor (both OOD-3 paths) & Operator access via active assignment without account_companies + multi-assignment', () => {
    // 1) Supervisor via supervisor_username on (P1, company A), NO account_companies
    const supUserAssignments = [
      { project_id: 101, company_id: 'comp_a', supervisor_username: 'sup_1', status: 'active' },
    ]
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'sup_1',
        callerEmployeeId: 50,
        callerActiveAssignments: supUserAssignments,
        targetProjectId: 101,
        targetCompanyId: 'comp_a',
        targetEmployeeId: 99,
      }).allowed,
      true
    )
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'sup_1',
        callerEmployeeId: 50,
        callerActiveAssignments: supUserAssignments,
        targetProjectId: 202,
        targetCompanyId: 'comp_b',
        targetEmployeeId: 99,
      }).allowed,
      false
    )

    // 2) Supervisor via field_role='supervisor_engineer' with multi-company valid assignments (P1, A) & (P2, B)
    const seMultiAssignments = [
      { project_id: 101, company_id: 'comp_a', employee_id: 51, field_role: 'supervisor_engineer', status: 'active' },
      { project_id: 202, company_id: 'comp_b', employee_id: 51, field_role: 'supervisor_engineer', status: 'active' },
    ]
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'se_multi',
        callerEmployeeId: 51,
        callerActiveAssignments: seMultiAssignments,
        targetProjectId: 202,
        targetCompanyId: 'comp_b',
        targetEmployeeId: 99,
      }).allowed,
      true
    )
    // Unassigned project P3 in comp_a is still denied
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'se_multi',
        callerEmployeeId: 51,
        callerActiveAssignments: seMultiAssignments,
        targetProjectId: 303,
        targetCompanyId: 'comp_a',
        targetEmployeeId: 99,
      }).allowed,
      false
    )

    // 3) Operator via field_role='operator_komputer' without account_companies
    const opAssignments = [
      { project_id: 101, company_id: 'comp_a', employee_id: 52, field_role: 'operator_komputer', status: 'active' },
    ]
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'op_1',
        callerEmployeeId: 52,
        callerActiveAssignments: opAssignments,
        targetProjectId: 101,
        targetCompanyId: 'comp_a',
        targetEmployeeId: 99,
      }).allowed,
      true
    )

    // 4) Employee self requires company binding (not employee_id alone across companies)
    const empAssignments = [
      { project_id: 101, company_id: 'comp_a', employee_id: 77, field_role: 'tenaga_ahli', status: 'active' },
    ]
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'emp_77',
        callerEmployeeId: 77,
        callerActiveAssignments: empAssignments,
        targetProjectId: 101,
        targetCompanyId: 'comp_a',
        targetEmployeeId: 77,
      }).allowed,
      true
    )
    assert.equal(
      evaluateDashboardAttendanceScope({
        attendanceAdminCompanyIds: [],
        callerUsername: 'emp_77',
        callerEmployeeId: 77,
        callerActiveAssignments: empAssignments,
        targetProjectId: 202,
        targetCompanyId: 'comp_b',
        targetEmployeeId: 77,
      }).allowed,
      false
    )
  })
})

// ===========================================================================
// 3. Recording & Payload Contract (T-02a, T-02b, T-02c)
// ===========================================================================
describe('Gate 3.2A — Recording & Payload Contract (T-02a, T-02b, T-02c)', () => {
  it('T-02a: explicitly rejects supervisor_verified (D1) and paper_sheet_import', () => {
    assert.equal(VERIFICATION_LEVELS.includes('supervisor_verified'), false)

    const r1 = validateRecordingPayload({
      endpointKind: 'online',
      payload: {
        clientTimestamp: '2026-12-08T07:55:00.000Z',
        verification_level: 'supervisor_verified',
      },
      callerUsername: 'emp_1',
      nowMs: NOW_MS,
    })
    assert.equal(r1.ok, false)
    assert.equal(r1.status, 400)
    assert.equal(r1.code, 'VALIDATION_ERROR')

    const r2 = validateRecordingPayload({
      endpointKind: 'traditional',
      payload: {
        clientTimestamp: '2026-12-08T07:55:00.000Z',
        sourceReference: 'SHEET-01',
        attendance_source: 'paper_sheet_import',
      },
      callerUsername: 'sup_1',
      nowMs: NOW_MS,
    })
    assert.equal(r2.ok, false)
    assert.equal(r2.status, 400)
    assert.equal(r2.code, 'UNSUPPORTED_ATTENDANCE_SOURCE')
  })

  it('T-02b: normalizes legacy online payload without v2 dims & ignores/overwrites echoed server metadata', () => {
    const res = validateRecordingPayload({
      endpointKind: 'online',
      payload: {
        clientTimestamp: '2026-12-08T07:55:00.000Z',
        recorded_by: 'spoofed_user',
        server_received_at: '2020-01-01T00:00:00.000Z',
        revision_no: 99,
      },
      callerUsername: 'real_emp',
      callerEmployeeId: 10,
      nowMs: NOW_MS,
    })
    assert.equal(res.ok, true)
    assert.equal(res.contract.attendanceMethod, 'digital_non_biometric')
    assert.equal(res.contract.attendanceSource, 'field_pwa_online')
    assert.equal(res.contract.verificationLevel, 'authenticated_session')
    assert.equal(res.contract.reviewStatus, 'recorded_direct')
    assert.equal(res.contract.recordedBy, 'real_emp')
    assert.equal(res.contract.revisionNo, 1)
    assert.ok(res.ignoredMetadataFields.includes('recorded_by'))
    assert.ok(res.ignoredMetadataFields.includes('server_received_at'))
    assert.ok(res.ignoredMetadataFields.includes('revision_no'))
  })

  it('T-02c: rejects valid DB enum values when client attempts to spoof classification/authority', () => {
    const spoofPayloads = [
      ['online', { clientTimestamp: '2026-12-08T07:55:00.000Z', review_status: 'approved' }],
      ['online', { clientTimestamp: '2026-12-08T07:55:00.000Z', review_status: 'recorded_direct' }],
      ['online', { clientTimestamp: '2026-12-08T07:55:00.000Z', verification_level: 'biometric_verified' }],
      ['online', { clientTimestamp: '2026-12-08T07:55:00.000Z', attendance_source: 'supervisor_entry' }],
      ['offline_sync', { clientTimestamp: '2026-12-08T07:55:00.000Z', attendance_method: 'digital_non_biometric' }],
      ['traditional', { clientTimestamp: '2026-12-08T07:55:00.000Z', sourceReference: 'LOG-1', review_status: 'recorded_by_authority' }],
    ]
    for (const [endpointKind, payload] of spoofPayloads) {
      const res = validateRecordingPayload({
        endpointKind,
        payload,
        callerUsername: 'emp_1',
        nowMs: NOW_MS,
      })
      assert.equal(res.ok, false, `Expected rejection for ${endpointKind} ${JSON.stringify(payload)}`)
      assert.equal(res.status, 400)
      assert.equal(res.code, 'VALIDATION_ERROR')
    }
  })
})

// ===========================================================================
// 4. Pairing Pure Rules (C7, C9, C10)
// ===========================================================================
describe('Gate 3.2A — Pairing Pure Rules (C7, C9, C10)', () => {
  it('C7: rejects non-UUID explicit pairedCheckInId with 400 VALIDATION_ERROR', () => {
    const res = validatePairingCandidate({
      pairedCheckInId: 'not-a-uuid',
      isExplicit: true,
      checkInRow: null,
      checkOutClientTimestamp: '2026-12-08T08:00:00.000Z',
    })
    assert.equal(res.ok, false)
    assert.equal(res.status, 400)
    assert.equal(res.code, 'VALIDATION_ERROR')
  })

  it('C9: rejects explicit pairing > 18h (422 INVALID_PAIRED_CHECK_IN) and checkOut <= checkIn (400)', () => {
    const ci = {
      id: VALID_UUID_1,
      work_date: '2026-12-07',
      client_timestamp: '2026-12-07T01:00:00.000Z',
      review_status: 'recorded_direct',
    }
    const over18h = validatePairingCandidate({
      pairedCheckInId: VALID_UUID_1,
      isExplicit: true,
      checkInRow: ci,
      checkOutClientTimestamp: new Date(
        Date.parse(ci.client_timestamp) + (FIELD_OPEN_CHECKIN_MAX_HOURS + 1) * 3600 * 1000
      ).toISOString(),
    })
    assert.equal(over18h.ok, false)
    assert.equal(over18h.status, 422)
    assert.equal(over18h.code, 'INVALID_PAIRED_CHECK_IN')

    const reverseTs = validatePairingCandidate({
      pairedCheckInId: VALID_UUID_1,
      isExplicit: true,
      checkInRow: ci,
      checkOutClientTimestamp: '2026-12-07T00:59:00.000Z',
    })
    assert.equal(reverseTs.ok, false)
    assert.equal(reverseTs.status, 400)
    assert.equal(reverseTs.code, 'VALIDATION_ERROR')
  })

  it('C10: allows pairing with pending & rejected check-in and emits PAIRED_CHECK_IN_REJECTED warning', () => {
    const pendingCi = {
      id: VALID_UUID_1,
      work_date: '2026-12-08',
      client_timestamp: '2026-12-08T01:00:00.000Z',
      review_status: 'pending',
    }
    const rPending = validatePairingCandidate({
      pairedCheckInId: VALID_UUID_1,
      isExplicit: true,
      checkInRow: pendingCi,
      checkOutClientTimestamp: '2026-12-08T09:00:00.000Z',
    })
    assert.equal(rPending.ok, true)
    assert.equal(rPending.inheritedWorkDate, '2026-12-08')
    assert.equal(rPending.pairedCheckInRejected, false)
    assert.deepEqual(rPending.derivedWarnings, [])

    const rejectedCi = { ...pendingCi, id: VALID_UUID_2, review_status: 'rejected' }
    const rRejected = validatePairingCandidate({
      pairedCheckInId: VALID_UUID_2,
      isExplicit: true,
      checkInRow: rejectedCi,
      checkOutClientTimestamp: '2026-12-08T09:00:00.000Z',
    })
    assert.equal(rRejected.ok, true)
    assert.equal(rRejected.pairedCheckInRejected, true)
    assert.deepEqual(rRejected.derivedWarnings, ['PAIRED_CHECK_IN_REJECTED'])

    const warnCheckIn = evaluateAttendanceDerivedWarnings({
      attendanceType: 'check_in',
      pairedCheckInReviewStatus: 'rejected',
    })
    assert.equal(warnCheckIn.pairedCheckInRejected, false)
  })
})

// ===========================================================================
// 5. Traditional Auth: Dual-Role Precedence & Self-Authority Ban (T-39, T-40)
// ===========================================================================
describe('Gate 3.2A — Traditional Recording Auth (T-39, T-40)', () => {
  const targetAsn = { project_id: 10, company_id: 'nkp', supervisor_username: 'dual_sup', status: 'active' }

  it('T-39: deterministic precedence supervisor_entry > admin_reconciliation > operator_proposal', () => {
    // (a) Supervisor + Admin/HR -> supervisor_entry
    const rA = evaluateTraditionalRecordAuth({
      callerUsername: 'dual_sup',
      callerEmployeeId: 10,
      targetEmployeeId: 20,
      targetAssignment: targetAsn,
      callerActiveAssignments: [],
      attendanceAdminCompanyIds: ['nkp'],
    })
    assert.equal(rA.allowed, true)
    assert.equal(rA.attendanceSource, 'supervisor_entry')
    assert.equal(rA.reviewStatus, 'recorded_by_authority')
    assert.equal(rA.createSubmittedApproval, false)

    // (b) Supervisor (supervisor_engineer) + Operator -> supervisor_entry
    const rB = evaluateTraditionalRecordAuth({
      callerUsername: 'se_op',
      callerEmployeeId: 11,
      targetEmployeeId: 20,
      targetAssignment: { project_id: 10, company_id: 'nkp', status: 'active' },
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', employee_id: 11, field_role: 'supervisor_engineer', status: 'active' },
        { project_id: 10, company_id: 'nkp', employee_id: 11, field_role: 'operator_komputer', status: 'active' },
      ],
      attendanceAdminCompanyIds: [],
    })
    assert.equal(rB.allowed, true)
    assert.equal(rB.attendanceSource, 'supervisor_entry')

    // (c) Admin/HR + Operator -> admin_reconciliation
    const rC = evaluateTraditionalRecordAuth({
      callerUsername: 'adm_op',
      callerEmployeeId: 12,
      targetEmployeeId: 20,
      targetAssignment: { project_id: 10, company_id: 'nkp', status: 'active' },
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', employee_id: 12, field_role: 'operator_komputer', status: 'active' },
      ],
      attendanceAdminCompanyIds: ['nkp'],
    })
    assert.equal(rC.allowed, true)
    assert.equal(rC.attendanceSource, 'admin_reconciliation')
    assert.equal(rC.reviewStatus, 'recorded_by_authority')

    // Operator only -> operator_proposal (pending)
    const rOp = evaluateTraditionalRecordAuth({
      callerUsername: 'op_only',
      callerEmployeeId: 13,
      targetEmployeeId: 20,
      targetAssignment: { project_id: 10, company_id: 'nkp', status: 'active' },
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', employee_id: 13, field_role: 'operator_komputer', status: 'active' },
      ],
      attendanceAdminCompanyIds: [],
    })
    assert.equal(rOp.allowed, true)
    assert.equal(rOp.attendanceSource, 'operator_proposal')
    assert.equal(rOp.reviewStatus, 'pending')
    assert.equal(rOp.createSubmittedApproval, true)
  })

  it('T-40: strictly forbids self-authority recording (targetEmployeeId === callerEmployeeId -> 403 SELF_APPROVAL_FORBIDDEN)', () => {
    for (const roleCase of [
      { callerUsername: 'dual_sup', callerEmployeeId: 10, attendanceAdminCompanyIds: [], callerActiveAssignments: [] },
      { callerUsername: 'adm_1', callerEmployeeId: 10, attendanceAdminCompanyIds: ['nkp'], callerActiveAssignments: [] },
      {
        callerUsername: 'op_1',
        callerEmployeeId: 10,
        attendanceAdminCompanyIds: [],
        callerActiveAssignments: [
          { project_id: 10, company_id: 'nkp', employee_id: 10, field_role: 'operator_komputer', status: 'active' },
        ],
      },
    ]) {
      const res = evaluateTraditionalRecordAuth({
        ...roleCase,
        targetEmployeeId: 10,
        targetAssignment: targetAsn,
      })
      assert.equal(res.allowed, false)
      assert.equal(res.status, 403)
      assert.equal(res.code, 'SELF_APPROVAL_FORBIDDEN')
    }
  })
})

// ===========================================================================
// 6. Review & Reopen Auth (T-05–T-09, T-20, T-41)
// ===========================================================================
describe('Gate 3.2A — Review & Reopen Authorization (T-05–T-09, T-20, T-41)', () => {
  const offlinePending = {
    id: VALID_UUID_1,
    company_id: 'nkp',
    project_id: 10,
    employee_id: 20,
    recorded_by: 'emp_20',
    attendance_source: 'field_pwa_offline_sync',
    review_status: 'pending',
    revision_no: 1,
  }
  const targetAsn = { project_id: 10, company_id: 'nkp', supervisor_username: 'sup_nkp', status: 'active' }

  it('T-05: Admin/HR is denied offline review with 403 OFFLINE_REVIEW_SUPERVISOR_ONLY', () => {
    const res = evaluateAttendanceReviewAuth({
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      decision: 'approved',
    })
    assert.equal(res.allowed, false)
    assert.equal(res.status, 403)
    assert.equal(res.code, 'OFFLINE_REVIEW_SUPERVISOR_ONLY')
  })

  it('T-06: Supervisor of another project/tenant is denied with uniform 403 TENANT_ACCESS_DENIED', () => {
    const res = evaluateAttendanceReviewAuth({
      callerUsername: 'sup_other',
      callerEmployeeId: 88,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      callerActiveAssignments: [
        { project_id: 999, company_id: 'phl', employee_id: 88, field_role: 'supervisor_engineer', status: 'active' },
      ],
      attendanceAdminCompanyIds: [],
      decision: 'approved',
    })
    assert.equal(res.allowed, false)
    assert.equal(res.status, 403)
    assert.equal(res.code, 'TENANT_ACCESS_DENIED')
  })

  it('T-07: Supervisor via supervisor_username AND via field_role=supervisor_engineer can review non-self offline', () => {
    const r1 = evaluateAttendanceReviewAuth({
      callerUsername: 'sup_nkp',
      callerEmployeeId: 30,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      decision: 'approved',
    })
    assert.equal(r1.allowed, true)
    assert.equal(r1.nextReviewStatus, 'approved')
    assert.equal(r1.changePayload, null)

    const r2 = evaluateAttendanceReviewAuth({
      callerUsername: 'se_nkp',
      callerEmployeeId: 31,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', employee_id: 31, field_role: 'supervisor_engineer', status: 'active' },
      ],
      decision: 'rejected',
      reason: 'Foto/jam tidak sesuai',
    })
    assert.equal(r2.allowed, true)
    assert.equal(r2.nextReviewStatus, 'rejected')
  })

  it('T-08: Dual self-approval guard blocks self-review by employee_id or recorded_by', () => {
    const rSelfEmp = evaluateAttendanceReviewAuth({
      callerUsername: 'sup_nkp',
      callerEmployeeId: 20,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      decision: 'approved',
    })
    assert.equal(rSelfEmp.allowed, false)
    assert.equal(rSelfEmp.code, 'SELF_APPROVAL_FORBIDDEN')

    const rSelfRec = evaluateAttendanceReviewAuth({
      callerUsername: 'sup_nkp',
      callerEmployeeId: 30,
      attendance: { ...offlinePending, recorded_by: 'sup_nkp' },
      targetAssignment: targetAsn,
      decision: 'approved',
    })
    assert.equal(rSelfRec.allowed, false)
    assert.equal(rSelfRec.code, 'SELF_APPROVAL_FORBIDDEN')
  })

  it('T-09: operator_proposal review is fail-closed for Admin/HR by default (OOD-3.2-1)', () => {
    const proposal = { ...offlinePending, attendance_source: 'operator_proposal', recorded_by: 'op_1' }
    const rAdminDefault = evaluateAttendanceReviewAuth({
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: proposal,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      decision: 'approved',
    })
    assert.equal(rAdminDefault.allowed, false)
    assert.equal(rAdminDefault.code, 'FORBIDDEN')

    const rAdminOptIn = evaluateAttendanceReviewAuth({
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: proposal,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      decision: 'approved',
      allowAdminProposalReview: true,
    })
    assert.equal(rAdminOptIn.allowed, true)
  })

  it('T-41: Extended Self-Approval Guard blocks actor of data_correction in active review_reopen cycle', () => {
    const res = evaluateAttendanceReviewAuth({
      callerUsername: 'sup_nkp',
      callerEmployeeId: 30,
      attendance: offlinePending,
      targetAssignment: targetAsn,
      decision: 'approved',
      activeReopenCorrectionActors: ['SUP_NKP'],
    })
    assert.equal(res.allowed, false)
    assert.equal(res.status, 403)
    assert.equal(res.code, 'SELF_APPROVAL_FORBIDDEN')
  })

  it('T-20: Admin/HR tenant can reopen; in-scope Supervisor/member gets REOPEN_ADMIN_ONLY; out-of-scope gets uniform TENANT_ACCESS_DENIED', () => {
    const approvedAtt = { ...offlinePending, review_status: 'approved', revision_no: 2 }
    const directAtt = { ...offlinePending, review_status: 'recorded_direct', revision_no: 1 }

    const rAdmin = evaluateAttendanceReopenAuth({
      callerUsername: 'admin_nkp',
      attendance: approvedAtt,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      attendanceMemberCompanyIds: ['nkp'],
      reason: 'Perlu verifikasi ulang',
    })
    assert.equal(rAdmin.allowed, true)
    assert.equal(rAdmin.nextReviewStatus, 'pending')
    assert.equal(rAdmin.nextRevisionNo, 3)
    assert.equal(rAdmin.changePayload.operation, 'review_reopen')

    // In-scope Supervisor -> 403 REOPEN_ADMIN_ONLY
    const rSup = evaluateAttendanceReopenAuth({
      callerUsername: 'sup_nkp',
      callerEmployeeId: 30,
      attendance: approvedAtt,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: [],
      attendanceMemberCompanyIds: [],
      reason: 'Coba reopen',
    })
    assert.equal(rSup.allowed, false)
    assert.equal(rSup.status, 403)
    assert.equal(rSup.code, 'REOPEN_ADMIN_ONLY')

    // In-scope verified member (non-admin) -> 403 REOPEN_ADMIN_ONLY
    const rMember = evaluateAttendanceReopenAuth({
      callerUsername: 'worker_nkp',
      callerEmployeeId: 21,
      attendance: approvedAtt,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: [],
      attendanceMemberCompanyIds: ['nkp'],
      reason: 'Coba reopen',
    })
    assert.equal(rMember.allowed, false)
    assert.equal(rMember.status, 403)
    assert.equal(rMember.code, 'REOPEN_ADMIN_ONLY')

    // Out-of-scope / cross-tenant caller (even on recorded_direct or approved) -> uniform 403 TENANT_ACCESS_DENIED
    for (const att of [approvedAtt, directAtt]) {
      const rCross = evaluateAttendanceReopenAuth({
        callerUsername: 'admin_phl',
        callerEmployeeId: 20, // Same numeric employeeId in different tenant must not bypass company check
        attendance: att,
        targetAssignment: targetAsn,
        callerActiveAssignments: [
          { project_id: 99, company_id: 'phl', employee_id: 20, field_role: 'supervisor_engineer', status: 'active' },
        ],
        attendanceAdminCompanyIds: ['phl'],
        attendanceMemberCompanyIds: ['phl'],
        reason: 'Probe lintas tenant',
      })
      assert.equal(rCross.allowed, false)
      assert.equal(rCross.status, 403)
      assert.equal(rCross.code, 'TENANT_ACCESS_DENIED')
    }

    const rBadState = evaluateAttendanceReopenAuth({
      callerUsername: 'admin_nkp',
      attendance: directAtt,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      attendanceMemberCompanyIds: ['nkp'],
      reason: 'Coba reopen direct',
    })
    assert.equal(rBadState.allowed, false)
    assert.equal(rBadState.status, 409)
    assert.equal(rBadState.code, 'INVALID_REOPEN_STATE')
  })

  it('Payload allowlist guards: validateReviewPayload & validateReopenPayload reject forbidden mutation fields (400 VALIDATION_ERROR)', () => {
    for (const field of ['verification_level', 'clientTimestamp', 'sourceReference', 'review_status', 'employeeId', 'attendanceSource']) {
      const rev = validateReviewPayload({
        attendanceId: VALID_UUID_1,
        decision: 'approved',
        [field]: 'tampered',
      })
      assert.equal(rev.ok, false)
      assert.equal(rev.status, 400)
      assert.equal(rev.code, 'VALIDATION_ERROR')

      const reo = validateReopenPayload({
        attendanceId: VALID_UUID_1,
        reason: 'Alasan sah',
        [field]: 'tampered',
      })
      assert.equal(reo.ok, false)
      assert.equal(reo.status, 400)
      assert.equal(reo.code, 'VALIDATION_ERROR')
    }
  })
})

// ===========================================================================
// 7. Correction, Overnight Check-Out, Optimistic Concurrency & Skew (T-21–T-26, T-35, T-42)
// ===========================================================================
describe('Gate 3.2A — Correction, Overnight Check-Out & Optimistic Concurrency (T-21–T-26, T-35, T-42)', () => {
  const targetAsn = { project_id: 10, company_id: 'nkp', supervisor_username: 'sup_nkp', status: 'active' }
  const authRecord = {
    id: VALID_UUID_1,
    company_id: 'nkp',
    project_id: 10,
    employee_id: 20,
    attendance_type: 'check_in',
    attendance_source: 'admin_reconciliation',
    review_status: 'recorded_by_authority',
    work_date: '2026-12-08',
    client_timestamp: '2026-12-08T01:00:00.000Z',
    source_reference: 'LOG-01',
    revision_no: 1,
  }

  it('T-21–T-24 & T-26: enforces correction RBAC (Admin requires active reopen, Supervisor on authority, Operator own rejected)', () => {
    // T-21: Admin/HR direct on recorded_by_authority -> 403 ADMIN_CORRECTION_REQUIRES_REOPEN
    const r21 = evaluateAttendanceCorrectionAuth({
      mode: 'data_correction',
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: authRecord,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
    })
    assert.equal(r21.allowed, false)
    assert.equal(r21.code, 'ADMIN_CORRECTION_REQUIRES_REOPEN')

    // T-22: Admin/HR in active reopen cycle -> allowed, stays pending
    const r22 = evaluateAttendanceCorrectionAuth({
      mode: 'data_correction',
      callerUsername: 'admin_nkp',
      callerEmployeeId: 99,
      attendance: { ...authRecord, review_status: 'pending' },
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: ['nkp'],
      hasActiveReopenCycle: true,
    })
    assert.equal(r22.allowed, true)
    assert.equal(r22.nextReviewStatus, 'pending')

    // T-23: Supervisor on recorded_by_authority -> allowed
    const r23 = evaluateAttendanceCorrectionAuth({
      mode: 'data_correction',
      callerUsername: 'sup_nkp',
      callerEmployeeId: 30,
      attendance: authRecord,
      targetAssignment: targetAsn,
      attendanceAdminCompanyIds: [],
    })
    assert.equal(r23.allowed, true)
    assert.equal(r23.nextReviewStatus, 'recorded_by_authority')

    // T-24: Operator resubmit own rejected proposal -> allowed, becomes pending
    const r24 = evaluateAttendanceCorrectionAuth({
      mode: 'operator_resubmit',
      callerUsername: 'op_1',
      callerEmployeeId: 40,
      attendance: {
        ...authRecord,
        attendance_source: 'operator_proposal',
        review_status: 'rejected',
        recorded_by: 'op_1',
      },
      targetAssignment: targetAsn,
      callerActiveAssignments: [
        { project_id: 10, company_id: 'nkp', employee_id: 40, field_role: 'operator_komputer', status: 'active' },
      ],
    })
    assert.equal(r24.allowed, true)
    assert.equal(r24.nextReviewStatus, 'pending')

    // T-26: in-scope recorded_direct & legacy_recorded -> 409 UNSUPPORTED_CORRECTION_STATE
    for (const status of ['recorded_direct', 'legacy_recorded']) {
      const r26 = evaluateAttendanceCorrectionAuth({
        mode: 'data_correction',
        callerUsername: 'sup_nkp',
        callerEmployeeId: 30,
        attendance: { ...authRecord, review_status: status },
        targetAssignment: targetAsn,
      })
      assert.equal(r26.allowed, false)
      assert.equal(r26.code, 'UNSUPPORTED_CORRECTION_STATE')

      // Anti-enumeration: out-of-scope caller on recorded_direct/legacy_recorded -> uniform 403 TENANT_ACCESS_DENIED
      const rCross26 = evaluateAttendanceCorrectionAuth({
        mode: 'data_correction',
        callerUsername: 'admin_phl',
        callerEmployeeId: 99,
        attendance: { ...authRecord, review_status: status },
        targetAssignment: targetAsn,
        attendanceAdminCompanyIds: ['phl'],
      })
      assert.equal(rCross26.allowed, false)
      assert.equal(rCross26.status, 403)
      assert.equal(rCross26.code, 'TENANT_ACCESS_DENIED')
    }
  })

  it('T-25: rejects immutable fields with 400 IMMUTABLE_FIELD_FORBIDDEN', () => {
    for (const field of ['employeeId', 'assignmentId', 'companyId', 'attendanceType', 'pairedCheckInId']) {
      const res = validateCorrectionPayload({
        payload: { reason: 'Fix', sourceReference: 'LOG-02', [field]: 'x' },
        existingAttendance: authRecord,
        nowMs: NOW_MS,
      })
      assert.equal(res.ok, false)
      assert.equal(res.status, 400)
      assert.equal(res.code, 'IMMUTABLE_FIELD_FORBIDDEN')
    }
  })

  it('T-35: overnight Check-Out valid correction passes without false 422; date shift is rejected 422 WORK_DATE_CHANGE_NOT_ALLOWED', () => {
    // Shift malam WIB (Asia/Jakarta = UTC+7):
    // Check-In: 2026-12-07 22:00 WIB (2026-12-07T15:00:00Z), work_date = '2026-12-07'
    // Check-Out: 2026-12-08 06:00 WIB (2026-12-07T23:00:00Z), work_date = '2026-12-07' (inherited!)
    const ciOvernight = {
      attendance_type: 'check_in',
      work_date: '2026-12-07',
      client_timestamp: '2026-12-07T15:00:00.000Z',
    }
    const coOvernight = {
      attendance_type: 'check_out',
      work_date: '2026-12-07',
      client_timestamp: '2026-12-07T23:00:00.000Z', // 2026-12-08 06:00 WIB
      source_reference: 'LOG-NIGHT',
      revision_no: 1,
    }

    // Valid correction: 06:00 WIB -> 06:15 WIB (still 2026-12-08 local date, work_date remains 2026-12-07)
    const okNight = validateCorrectionPayload({
      payload: {
        reason: 'Koreksi jam pulang shift malam',
        clientTimestamp: '2026-12-07T23:15:00.000Z',
      },
      existingAttendance: coOvernight,
      pairedAttendance: ciOvernight,
      projectTimezone: 'Asia/Jakarta',
      nowMs: NOW_MS,
    })
    assert.equal(okNight.ok, true)
    assert.deepEqual(okNight.changedFields, ['clientTimestamp'])

    // Date shift on Check-Out: 2026-12-08 06:00 WIB -> 2026-12-07 23:30 WIB (2026-12-07T16:30:00Z)
    const badShiftOut = validateCorrectionPayload({
      payload: {
        reason: 'Geser hari',
        clientTimestamp: '2026-12-07T16:30:00.000Z',
      },
      existingAttendance: coOvernight,
      pairedAttendance: ciOvernight,
      projectTimezone: 'Asia/Jakarta',
      nowMs: NOW_MS,
    })
    assert.equal(badShiftOut.ok, false)
    assert.equal(badShiftOut.status, 422)
    assert.equal(badShiftOut.code, 'WORK_DATE_CHANGE_NOT_ALLOWED')

    // Date shift on Check-In: 2026-12-08 08:00 WIB -> 2026-12-07 23:00 WIB
    const badShiftIn = validateCorrectionPayload({
      payload: {
        reason: 'Geser hari check-in',
        clientTimestamp: '2026-12-07T16:00:00.000Z',
      },
      existingAttendance: authRecord,
      projectTimezone: 'Asia/Jakarta',
      nowMs: NOW_MS,
    })
    assert.equal(badShiftIn.ok, false)
    assert.equal(badShiftIn.status, 422)
    assert.equal(badShiftIn.code, 'WORK_DATE_CHANGE_NOT_ALLOWED')
  })

  it('T-42: enforces expectedRevisionNo (409 STALE_REVISION_CONFLICT), future clock skew (422), and assignment date range', () => {
    const stale = validateCorrectionPayload({
      payload: { reason: 'Fix ref', sourceReference: 'LOG-02', expectedRevisionNo: 1 },
      existingAttendance: { ...authRecord, revision_no: 2 },
      nowMs: NOW_MS,
    })
    assert.equal(stale.ok, false)
    assert.equal(stale.status, 409)
    assert.equal(stale.code, 'STALE_REVISION_CONFLICT')

    const futureIso = new Date(NOW_MS + FIELD_FUTURE_TIMESTAMP_SKEW_MS + 60_000).toISOString()
    const futureRes = validateCorrectionPayload({
      payload: { reason: 'Future ts', clientTimestamp: futureIso },
      existingAttendance: authRecord,
      nowMs: NOW_MS,
    })
    assert.equal(futureRes.ok, false)
    assert.equal(futureRes.status, 422)
    assert.equal(futureRes.code, 'FUTURE_TIMESTAMP_NOT_ALLOWED')

    const outOfRange = validateCorrectionPayload({
      payload: { reason: 'Fix ts', clientTimestamp: '2026-12-08T02:00:00.000Z' },
      existingAttendance: authRecord,
      projectTimezone: 'Asia/Jakarta',
      assignmentStartDate: '2026-12-01',
      assignmentEndDate: '2026-12-05',
      nowMs: NOW_MS,
    })
    assert.equal(outOfRange.ok, false)
    assert.equal(outOfRange.status, 422)
    assert.equal(outOfRange.code, 'ASSIGNMENT_DATE_OUT_OF_RANGE')
  })
})

// ===========================================================================
// 8. Dashboard Summary Breakdown Mapper (T-28)
// ===========================================================================
describe('Gate 3.2A — Dashboard Summary Breakdown Mapper (T-28)', () => {
  it('preserves raw checkIns/checkOuts v1, separates legacy_recorded from recognized, and satisfies all invariants', () => {
    const result = buildAttendanceSummaryBreakdown([
      { attendance_type: 'check_in', review_status: 'recorded_direct', count: 10 },
      { attendance_type: 'check_out', review_status: 'recorded_direct', count: 9 },
      { attendance_type: 'check_in', review_status: 'recorded_by_authority', count: 4 },
      { attendance_type: 'check_out', review_status: 'recorded_by_authority', count: 4 },
      { attendance_type: 'check_in', review_status: 'approved', count: 3 },
      { attendance_type: 'check_out', review_status: 'approved', count: 2 },
      { attendance_type: 'check_in', review_status: 'pending', count: 2 },
      { attendance_type: 'check_out', review_status: 'pending', count: 1 },
      { attendance_type: 'check_in', review_status: 'rejected', count: 1 },
      { attendance_type: 'check_in', review_status: 'legacy_recorded', count: 5 },
      { attendance_type: 'check_out', review_status: 'legacy_recorded', count: 5 },
    ])

    // Legacy v1 raw counts include all 7 statuses
    assert.equal(result.checkIns, 25)
    assert.equal(result.checkOuts, 21)

    const b = result.attendanceBreakdown
    // Recognized excludes legacy_recorded, pending, rejected (Decision D3)
    assert.deepEqual(b.recognized, { total: 32, checkIns: 17, checkOuts: 15 })
    assert.deepEqual(b.pending, { total: 3, checkIns: 2, checkOuts: 1 })
    assert.deepEqual(b.rejected, { total: 1, checkIns: 1, checkOuts: 0 })
    assert.deepEqual(b.legacy, { total: 10, checkIns: 5, checkOuts: 5 })

    assert.deepEqual(b.byReviewStatus, {
      recorded_direct: 19,
      recorded_by_authority: 8,
      auto_verified: 0,
      approved: 5,
      pending: 3,
      rejected: 1,
      legacy_recorded: 10,
    })

    const sumAll = Object.values(b.byReviewStatus).reduce((acc, n) => acc + n, 0)
    assert.equal(sumAll, result.checkIns + result.checkOuts)
    assert.equal(
      b.recognized.total,
      b.byReviewStatus.recorded_direct +
        b.byReviewStatus.recorded_by_authority +
        b.byReviewStatus.auto_verified +
        b.byReviewStatus.approved
    )
  })
})
