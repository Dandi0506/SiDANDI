import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  BIOMETRIC_DESCRIPTOR_LENGTH,
  BIOMETRIC_MATCH_THRESHOLD,
  computeEuclideanDistance,
  matchFaceDescriptor,
  validateFaceDescriptor,
} from '../server/biometricFace.mjs'
import { createFieldRoutes } from '../server/routes/field.mjs'
import { createFieldAttendanceRoutes } from '../server/routes/fieldAttendance.mjs'

function makeUnitVec(base = 0.088) {
  return Array.from({ length: BIOMETRIC_DESCRIPTOR_LENGTH }, () => base)
}

function makeMockRes() {
  const res = { statusCode: 200, headers: {}, body: null }
  return {
    res,
    sendJson(target, status, payload) {
      target.statusCode = status
      target.body = payload
    },
  }
}

describe('Biometric Face Verification — Unit Helper & Routes', () => {
  it('validates 128-d descriptors and matches within threshold (0.50)', () => {
    const valid = makeUnitVec(0.088)
    const checked = validateFaceDescriptor(valid)
    assert.equal(checked.ok, true)

    assert.equal(validateFaceDescriptor([]).ok, false)
    assert.equal(validateFaceDescriptor(new Array(128).fill(0)).ok, false)
    assert.equal(validateFaceDescriptor(new Array(128).fill(Number.NaN)).ok, false)

    const close = valid.map((v, i) => (i === 0 ? v + 0.05 : v))
    const far = valid.map((v, i) => (i < 30 ? v + 0.25 : v))

    const sameMatch = matchFaceDescriptor(checked.vector, close)
    assert.equal(sameMatch.matched, true)
    assert.ok(sameMatch.distance <= BIOMETRIC_MATCH_THRESHOLD)

    const diffMatch = matchFaceDescriptor(checked.vector, far)
    assert.equal(diffMatch.matched, false)
    assert.ok(computeEuclideanDistance(checked.vector, far) > BIOMETRIC_MATCH_THRESHOLD)
  })

  it('handles GET /status, POST /enroll, and DELETE /reset under /api/v1/field/biometric/*', async () => {
    const templates = new Map()
    const mockDb = {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
        if (s.includes('from accounts a')) {
          return {
            rows: [
              {
                username: 'sim.budi',
                role: 'user',
                nama_lengkap: 'Budi',
                employee_id: 42,
                employee_name: 'Budi Lapangan',
                employee_position: 'TA',
                home_company_id: 'nkp',
              },
            ],
          }
        }
        if (s.includes('from employee_face_templates') && s.startsWith('select')) {
          const hit = templates.get(params[0])
          return { rows: hit ? [hit] : [] }
        }
        if (s.startsWith('insert into employee_face_templates')) {
          const row = {
            employee_id: params[0],
            descriptor: JSON.parse(params[1]),
            model_version: params[2],
            enrolled_by: params[3],
            enrolled_at: new Date(),
            updated_at: new Date(),
            revoked_at: null,
          }
          templates.set(params[0], row)
          return { rows: [row] }
        }
        if (s.startsWith('update employee_face_templates')) {
          const hit = templates.get(params[0])
          if (hit) hit.revoked_at = new Date()
          return { rows: [] }
        }
        return { rows: [] }
      },
    }

    let bodyJson = {}
    const routes = createFieldRoutes({
      getDbPool: () => mockDb,
      getR2Client: () => null,
      r2BucketName: '',
      getS3Commands: () => ({}),
      localFieldMediaDir: '.',
      allowedOrigins: ['http://127.0.0.1:5173'],
      requireIdentity: async () => ({ username: 'sim.budi', role: 'user' }),
      resolveIdentity: async () => ({ username: 'sim.budi', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        memberships: [{ companyId: 'nkp', effectiveRole: 'user', provenanceStatus: 'verified_explicit' }],
      }),
      readRawBody: async () => Buffer.from(JSON.stringify(bodyJson)),
      sendJson: (r, s, p) => {
        r.statusCode = s
        r.body = p
      },
      rotateFieldRefreshSession: async () => null,
      destroyFieldSessionByRefreshToken: async () => {},
      setFieldRefreshCookie: () => {},
      clearFieldRefreshCookie: () => {},
      destroySession: async () => {},
    })

    // 1. Not enrolled yet
    const s1 = makeMockRes()
    await routes.handle({ method: 'GET', headers: {} }, s1.res, '/api/v1/field/biometric/status', new URL('http://localhost/'))
    assert.equal(s1.res.statusCode, 200)
    assert.equal(s1.res.body.enrolled, false)

    // 2. Enroll requires consent & liveness
    bodyJson = { descriptor: makeUnitVec(), livenessPassed: false, consentAccepted: true }
    const eFail = makeMockRes()
    await routes.handle({ method: 'POST', headers: {} }, eFail.res, '/api/v1/field/biometric/enroll', new URL('http://localhost/'))
    assert.equal(eFail.res.statusCode, 400)

    // 3. Valid enroll succeeds & updates status
    bodyJson = { descriptor: makeUnitVec(), livenessPassed: true, consentAccepted: true }
    const eOk = makeMockRes()
    await routes.handle({ method: 'POST', headers: {} }, eOk.res, '/api/v1/field/biometric/enroll', new URL('http://localhost/'))
    assert.equal(eOk.res.statusCode, 200)
    assert.equal(eOk.res.body.enrolled, true)

    const s2 = makeMockRes()
    await routes.handle({ method: 'GET', headers: {} }, s2.res, '/api/v1/field/biometric/status', new URL('http://localhost/'))
    assert.equal(s2.res.body.enrolled, true)

    // 4. Reset revokes template
    const rOk = makeMockRes()
    await routes.handle({ method: 'DELETE', headers: {} }, rOk.res, '/api/v1/field/biometric/reset', new URL('http://localhost/'))
    assert.equal(rOk.res.statusCode, 200)
    assert.equal(rOk.res.body.revoked, true)

    const s3 = makeMockRes()
    await routes.handle({ method: 'GET', headers: {} }, s3.res, '/api/v1/field/biometric/status', new URL('http://localhost/'))
    assert.equal(s3.res.body.enrolled, false)
  })

  it('upgrades online attendance to biometric_verified on match & rejects mismatch / not-enrolled / client spoof', async () => {
    const enrolledVec = makeUnitVec(0.088)
    let storedTemplate = { descriptor: enrolledVec, model_version: 'face-api-128d-v1' }
    let insertedRow = null
    const mockDb = {
      async connect() {
        return {
          async query(sql, params = []) {
            const s = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
            if (s === 'begin' || s === 'commit' || s === 'rollback') return { rows: [] }
            if (s.includes('from sync_logs')) return { rows: [] }
            if (s.includes('from project_assignments pa')) {
              return {
                rows: [
                  {
                    id: params[0],
                    company_id: 'nkp',
                    project_id: 1,
                    employee_id: params[1],
                    status: 'active',
                    start_date: '2026-12-01',
                    end_date: '2026-12-31',
                    timezone: 'Asia/Jakarta',
                    site_lat: null,
                    site_lng: null,
                    geofence_radius_m: 150,
                  },
                ],
              }
            }
            if (s.includes('from employee_face_templates')) {
              return { rows: storedTemplate ? [storedTemplate] : [] }
            }
            if (s.startsWith('insert into attendances')) {
              insertedRow = {
                id: params[0],
                attendance_method: params[19],
                attendance_source: params[20],
                verification_level: params[21],
                review_status: params[22],
              }
              return { rows: [insertedRow] }
            }
            if (s.startsWith('insert into sync_logs')) return { rows: [] }
            return { rows: [] }
          },
          release() {},
        }
      },
    }

    const fa = createFieldAttendanceRoutes({
      parseJsonBody: async () => ({}),
      sendJson: () => {},
      processTimesheetUpsert: async () => {},
    })
    const userCtx = { username: 'sim.budi', employeeId: 42, role: 'user' }
    const baseEvent = {
      clientEventId: crypto.randomUUID(),
      assignmentId: crypto.randomUUID(),
      attendanceType: 'check_in',
      clientTimestamp: new Date().toISOString(),
    }

    // 1. Spoofing server classification fields MUST still fail 400 (T-02c preserved)
    const spoofOut = await fa.processAttendanceEvent(
      mockDb,
      userCtx,
      { ...baseEvent, attendance_method: 'biometric', faceDescriptor: enrolledVec, livenessPassed: true },
      'dev-1'
    )
    assert.equal(spoofOut.status, 400)

    // 2. Mismatched descriptor -> 403 BIOMETRIC_MISMATCH
    const mismatchOut = await fa.processAttendanceEvent(
      mockDb,
      userCtx,
      { ...baseEvent, faceDescriptor: makeUnitVec(-0.088), livenessPassed: true },
      'dev-1'
    )
    assert.equal(mismatchOut.status, 403)
    assert.equal(mismatchOut.code, 'BIOMETRIC_MISMATCH')

    // 3. Matching descriptor + liveness -> 201 biometric + biometric_verified + auto_verified
    const okOut = await fa.processAttendanceEvent(
      mockDb,
      userCtx,
      { ...baseEvent, faceDescriptor: enrolledVec, livenessPassed: true },
      'dev-1'
    )
    assert.equal(okOut.status, 201)
    assert.equal(insertedRow.attendance_method, 'biometric')
    assert.equal(insertedRow.verification_level, 'biometric_verified')
    assert.equal(insertedRow.review_status, 'auto_verified')

    // 4. Not enrolled -> 409 BIOMETRIC_NOT_ENROLLED
    storedTemplate = null
    const notEnrolledOut = await fa.processAttendanceEvent(
      mockDb,
      userCtx,
      { ...baseEvent, clientEventId: crypto.randomUUID(), faceDescriptor: enrolledVec, livenessPassed: true },
      'dev-1'
    )
    assert.equal(notEnrolledOut.status, 409)
    assert.equal(notEnrolledOut.code, 'BIOMETRIC_NOT_ENROLLED')
  })
})
