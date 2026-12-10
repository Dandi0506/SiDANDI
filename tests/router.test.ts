// Unit tests untuk Path-Based Routing, Legacy Hash Migration, RBAC Guard, dan Post-Login Deep Linking.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  PAGES,
  canRoleAccessPage,
  getDefaultPage,
  isUnderDevelopmentPage,
  parsePageFromLegacyHash,
  parsePageFromPathname,
  resolvePostLoginPage,
} from '../src/router.ts'

describe('Path-Based Router — Parsing, Normalisasi & Legacy Hash Compatibility', () => {
  it('mempertahankan seluruh 18 route existing dan menormalisasi slash/casing', () => {
    assert.equal(PAGES.length, 18)
    for (const p of PAGES) {
      assert.equal(parsePageFromPathname(`/${p}`), p)
      assert.equal(parsePageFromPathname(`/${p}/`), p)
      assert.equal(parsePageFromPathname(`/${p.toUpperCase()}`), p)
    }
    assert.equal(parsePageFromPathname('/bundle-tender'), 'bundle-tender')
    assert.equal(isUnderDevelopmentPage('bundle-tender'), false)
  })

  it('menolak path tidak valid, nested path asing, root, dan payload berbahaya', () => {
    assert.equal(parsePageFromPathname('/'), null)
    assert.equal(parsePageFromPathname(''), null)
    assert.equal(parsePageFromPathname('/halaman-tidak-ada'), null)
    assert.equal(parsePageFromPathname('/dokumen-cv/extra'), null)
    assert.equal(parsePageFromPathname('/api/health'), null)
    assert.equal(parsePageFromPathname('https://evil.example/dokumen-cv'), null)
    assert.equal(parsePageFromPathname('javascript:alert(1)'), null)
  })

  it('mendukung migrasi legacy hash URL (/#dokumen-cv & #/dev-console/) secara aman', () => {
    assert.equal(parsePageFromLegacyHash('#dokumen-cv'), 'dokumen-cv')
    assert.equal(parsePageFromLegacyHash('#/dokumen-cv/'), 'dokumen-cv')
    assert.equal(parsePageFromLegacyHash('#DEV-CONSOLE'), 'dev-console')
    assert.equal(parsePageFromLegacyHash('#'), null)
    assert.equal(parsePageFromLegacyHash('#tidak-ada'), null)
    assert.equal(parsePageFromLegacyHash('#dokumen-cv/nested'), null)
  })
})

describe('Path-Based Router — RBAC Route Guard & Post-Login Deep Linking', () => {
  it('memblokir route sensitif sesuai RBAC (user vs admin vs JIT vs dev)', () => {
    // USER biasa
    assert.equal(canRoleAccessPage('dashboard', { baseRole: 'user', effectiveRole: 'user' }), true)
    assert.equal(canRoleAccessPage('dokumen-cv', { baseRole: 'user', effectiveRole: 'user' }), true)
    assert.equal(canRoleAccessPage('online-users', { baseRole: 'user', effectiveRole: 'user' }), false)
    assert.equal(canRoleAccessPage('buat-akun', { baseRole: 'user', effectiveRole: 'user' }), false)
    assert.equal(canRoleAccessPage('keamanan-auth', { baseRole: 'user', effectiveRole: 'user' }), false)
    assert.equal(canRoleAccessPage('dev-console', { baseRole: 'user', effectiveRole: 'user' }), false)

    // ADMIN perusahaan
    assert.equal(canRoleAccessPage('online-users', { baseRole: 'admin', effectiveRole: 'admin' }), true)
    assert.equal(canRoleAccessPage('dev-console', { baseRole: 'admin', effectiveRole: 'admin' }), false)
    assert.equal(canRoleAccessPage('buat-akun', { baseRole: 'admin', effectiveRole: 'admin' }), false)

    // USER dengan JIT Admin Sementara
    assert.equal(canRoleAccessPage('online-users', { baseRole: 'user', effectiveRole: 'admin' }), true)
    assert.equal(canRoleAccessPage('dev-console', { baseRole: 'user', effectiveRole: 'admin' }), false)

    // DEV penuh
    for (const p of PAGES) {
      assert.equal(canRoleAccessPage(p, { baseRole: 'dev', effectiveRole: 'dev' }), true)
    }
  })

  it('mempertahankan deep link valid pasca-login hanya jika diizinkan role, selain itu fallback ke default', () => {
    // Desktop default = dashboard, Mobile default = arsip
    assert.equal(getDefaultPage(false), 'dashboard')
    assert.equal(getDefaultPage(true), 'arsip')

    // Valid & diizinkan -> dipertahankan
    assert.equal(
      resolvePostLoginPage('dokumen-cv', { baseRole: 'user', effectiveRole: 'user' }, false),
      'dokumen-cv'
    )
    assert.equal(
      resolvePostLoginPage('dev-console', { baseRole: 'dev', effectiveRole: 'dev' }, false),
      'dev-console'
    )

    // Valid tetapi dilarang RBAC -> fallback ke default (desktop & mobile)
    assert.equal(
      resolvePostLoginPage('dev-console', { baseRole: 'user', effectiveRole: 'user' }, false),
      'dashboard'
    )
    assert.equal(
      resolvePostLoginPage('dev-console', { baseRole: 'admin', effectiveRole: 'admin' }, true),
      'arsip'
    )
    assert.equal(
      resolvePostLoginPage('online-users', { baseRole: 'user', effectiveRole: 'user' }, false),
      'dashboard'
    )

    // Root / null -> default
    assert.equal(
      resolvePostLoginPage(null, { baseRole: 'user', effectiveRole: 'user' }, false),
      'dashboard'
    )
    assert.equal(
      resolvePostLoginPage(null, { baseRole: 'user', effectiveRole: 'user' }, true),
      'arsip'
    )

    // Halaman dalam pengembangan (PQ, Invoice, Timesheet) -> diarahkan ke default untuk non-DEV, diizinkan untuk DEV
    for (const wipPage of ['dokumen-pq', 'dokumen-invoice', 'timesheet'] as const) {
      assert.equal(isUnderDevelopmentPage(wipPage), true)
      assert.equal(
        resolvePostLoginPage(wipPage, { baseRole: 'user', effectiveRole: 'user' }, false),
        'dashboard'
      )
      assert.equal(
        resolvePostLoginPage(wipPage, { baseRole: 'admin', effectiveRole: 'admin' }, false),
        'dashboard'
      )
      assert.equal(
        resolvePostLoginPage(wipPage, { baseRole: 'dev', effectiveRole: 'dev' }, false),
        wipPage
      )
    }
    assert.equal(isUnderDevelopmentPage('proyek'), false)
    assert.equal(
      resolvePostLoginPage('proyek', { baseRole: 'admin', effectiveRole: 'admin' }, false),
      'proyek'
    )
    assert.equal(isUnderDevelopmentPage('dashboard'), false)
    assert.equal(isUnderDevelopmentPage('dokumen-cv'), false)
  })
})
