// Negative Testing Suite: Multi-Tenant Authorization (NKP vs PHL), Expired JIT,
// Cross-Company R2 Object Key Escape, KSO Approval Abuse, & AES-256-GCM totp_secret At-Rest.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  encryptSecretAtRest,
  decryptSecretAtRest,
  isEncryptedSecret,
  computeEffectiveCompanyRole,
  resolveActiveCompanySelection,
  canAccessArchiveDocument,
  canMutateCompanyProject,
  canMutateCompanyEmployee,
  canResolveKsoLoanAction,
  isValidScopedR2Key,
} from '../server/security.mjs'

describe('Negative Testing — Multi-Tenant Authorization (NKP vs PHL)', () => {
  it('User NKP ditolak membaca/mengakses dokumen arsip PHL (403)', () => {
    const allowed = canAccessArchiveDocument({
      isAuthor: false,
      docCompanyId: 'phl',
      accessibleCompanyIds: ['nkp'],
    })
    assert.equal(allowed, false)

    // R2 key milik PHL juga ditolak untuk user yang hanya memiliki akses NKP
    assert.equal(isValidScopedR2Key('Archive/phl/Siti/CV_Rahasia.docx', 'Archive/', ['nkp']), false)
    // Sedangkan dokumen NKP miliknya tetap diizinkan
    assert.equal(isValidScopedR2Key('Archive/nkp/Budi/CV_Budi.docx', 'Archive/', ['nkp']), true)
  })

  it('Admin NKP ditolak mengubah atau menghapus proyek milik PHL', () => {
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'admin',
        effectiveRole: 'admin',
        projectCompanyId: 'phl',
        activeCompanyId: 'nkp',
      }),
      false
    )

    // User biasa juga ditolak mengubah proyek NKP miliknya sendiri
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'user',
        effectiveRole: 'user',
        projectCompanyId: 'nkp',
        activeCompanyId: 'nkp',
      }),
      false
    )

    // Proyek milik NKP diizinkan untuk Admin NKP; proyek shared hanya untuk Admin multi-company (OOD-SHARED-ENTITY-GOV)
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'admin',
        effectiveRole: 'admin',
        projectCompanyId: 'nkp',
        activeCompanyId: 'nkp',
      }),
      true
    )
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'admin',
        effectiveRole: 'admin',
        projectCompanyId: 'shared',
        activeCompanyId: 'nkp',
        canManageShared: false,
      }),
      false
    )
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'admin',
        effectiveRole: 'admin',
        projectCompanyId: 'shared',
        activeCompanyId: 'nkp',
        canManageShared: true,
      }),
      true
    )
  })

  it('User & Admin PHL ditolak mengubah atau menghapus pegawai privat milik NKP', () => {
    // User PHL ditolak
    assert.equal(
      canMutateCompanyEmployee({
        globalRole: 'user',
        effectiveRole: 'user',
        employeeHomeCompanyId: 'nkp',
        activeCompanyId: 'phl',
      }),
      false
    )

    // Admin PHL (meski meminjam via KSO) tetap ditolak mengubah/menghapus pegawai asal NKP
    assert.equal(
      canMutateCompanyEmployee({
        globalRole: 'admin',
        effectiveRole: 'admin',
        employeeHomeCompanyId: 'nkp',
        activeCompanyId: 'phl',
      }),
      false
    )

    // Tenaga ahli Independen (homeCompanyId: null) tetap bisa dikelola Admin aktif
    assert.equal(
      canMutateCompanyEmployee({
        globalRole: 'admin',
        effectiveRole: 'admin',
        employeeHomeCompanyId: null,
        activeCompanyId: 'phl',
      }),
      true
    )
  })

  it('Spoofing header X-Company-Id ke perusahaan yang tidak dimiliki ditolak eksplisit oleh resolveActiveCompanySelection', () => {
    const nkpOnlyMemberships = [
      { companyId: 'nkp', code: 'NKP', baseRole: 'user', effectiveRole: 'user' },
    ]
    // Gate 4.1A/4.1C OOD-4.1-3 Opsi A strict contract
    const strictPhl = resolveActiveCompanySelection(nkpOnlyMemberships, 'phl')
    assert.equal(strictPhl.rejected, true)
    assert.equal(strictPhl.membership, null)

    const strictTraversal = resolveActiveCompanySelection(nkpOnlyMemberships, '../phl')
    assert.equal(strictTraversal.rejected, true)
    assert.equal(strictTraversal.membership, null)

    const strictEmpty = resolveActiveCompanySelection(nkpOnlyMemberships, '')
    assert.equal(strictEmpty.rejected, false)
    assert.equal(strictEmpty.membership?.companyId, 'nkp')
  })

  it('JIT Admin yang sudah kedaluwarsa atau dicabut langsung kehilangan hak admin', () => {
    const now = Date.parse('2026-12-02T11:00:00Z')
    const expired = computeEffectiveCompanyRole({
      globalRole: 'user',
      baseRole: 'user',
      elevatedUntil: '2026-12-02T10:59:59Z',
      nowMs: now,
    })
    assert.equal(expired.effectiveRole, 'user')
    assert.equal(expired.isElevated, false)

    const revoked = computeEffectiveCompanyRole({
      globalRole: 'user',
      baseRole: 'user',
      elevatedUntil: null,
      nowMs: now,
    })
    assert.equal(revoked.effectiveRole, 'user')
    assert.equal(revoked.isElevated, false)

    // Masih aktif (1 detik lagi habis) -> tetap admin
    const active = computeEffectiveCompanyRole({
      globalRole: 'user',
      baseRole: 'user',
      elevatedUntil: '2026-12-02T11:00:01Z',
      nowMs: now,
    })
    assert.equal(active.effectiveRole, 'admin')
    assert.equal(active.isElevated, true)
  })

  it('Akses R2 object key lintas perusahaan / lintas prefix / traversal selalu ditolak', () => {
    assert.equal(isValidScopedR2Key('Archive/phl/Budi/secret.docx', 'templates/'), false)
    assert.equal(isValidScopedR2Key('templates/../Archive/phl/secret.docx', 'templates/'), false)
    assert.equal(isValidScopedR2Key('TTD/..\\Archive/phl/secret.docx', 'TTD/'), false)
    assert.equal(isValidScopedR2Key('Archive/nkp/Budi/file.docx\0.png', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Archive/phl/Budi/file.docx', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('Archive/acme/secret.pdf', 'Archive/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('templates/CV_Std.docx', 'templates/'), true)
    assert.equal(isValidScopedR2Key('TTD/ttd_direktur.png', 'TTD/'), true)
  })

  it('Otorisasi KSO: perusahaan peminjam tidak boleh menyetujui/menolak permintaannya sendiri', () => {
    assert.equal(
      canResolveKsoLoanAction({
        globalRole: 'admin',
        action: 'approve',
        ownerEffectiveRole: 'user', // bukan admin di perusahaan pemilik
        borrowerEffectiveRole: 'admin',
      }),
      false
    )
    assert.equal(
      canResolveKsoLoanAction({
        globalRole: 'admin',
        action: 'reject',
        ownerEffectiveRole: undefined, // tidak punya akses ke perusahaan pemilik
        borrowerEffectiveRole: 'admin',
      }),
      false
    )
    // User biasa ditolak mengembalikan pinjaman KSO
    assert.equal(
      canResolveKsoLoanAction({
        globalRole: 'user',
        action: 'return',
        ownerEffectiveRole: 'user',
        borrowerEffectiveRole: 'user',
      }),
      false
    )
    // Self-approval KSO selalu ditolak meski actor adalah Admin/Dev perusahaan pemilik
    assert.equal(
      canResolveKsoLoanAction({
        action: 'approve',
        ownerEffectiveRole: 'admin',
        borrowerEffectiveRole: 'admin',
        requestedBy: 'Admin_NKP',
        actorUsername: 'admin_nkp',
      }),
      false
    )

    // Global dev tanpa role efektif tenant yang sah tidak lagi memiliki bypass otomatis
    assert.equal(
      canMutateCompanyProject({
        globalRole: 'dev',
        effectiveRole: 'user',
        projectCompanyId: 'nkp',
        activeCompanyId: 'nkp',
      }),
      false
    )
  })
})

describe('Keamanan Kriptografi — Enkripsi AES-256-GCM totp_secret At-Rest', () => {
  const TEST_KEY = 'sidandi-test-master-encryption-key-2026'
  const WRONG_KEY = 'wrong-master-key-attacker'
  const SAMPLE_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'

  it('mengenkripsi totp_secret menjadi enc:v1 dengan IV acak unik & mendekripsi identik', () => {
    const enc1 = encryptSecretAtRest(SAMPLE_SECRET, TEST_KEY)
    const enc2 = encryptSecretAtRest(SAMPLE_SECRET, TEST_KEY)
    assert.equal(isEncryptedSecret(enc1), true)
    assert.notEqual(enc1, enc2) // IV unik per enkripsi
    assert.equal(enc1.includes(SAMPLE_SECRET), false)
    assert.equal(decryptSecretAtRest(enc1, TEST_KEY), SAMPLE_SECRET)
    assert.equal(decryptSecretAtRest(enc2, TEST_KEY), SAMPLE_SECRET)
  })

  it('menolak dekripsi jika key salah atau ciphertext/authTag dimodifikasi (tampered)', () => {
    const enc = encryptSecretAtRest(SAMPLE_SECRET, TEST_KEY)
    assert.equal(decryptSecretAtRest(enc, WRONG_KEY), null)

    // Ubah 1 karakter hex di bagian akhir ciphertext -> GCM auth tag harus gagal
    const lastChar = enc.slice(-1)
    const tampered = enc.slice(0, -1) + (lastChar === 'a' ? 'b' : 'a')
    assert.equal(decryptSecretAtRest(tampered, TEST_KEY), null)
  })

  it('tetap kompatibel mundur untuk nilai Base32 plaintext lama sebelum migrasi', () => {
    assert.equal(isEncryptedSecret(SAMPLE_SECRET), false)
    assert.equal(decryptSecretAtRest(SAMPLE_SECRET, TEST_KEY), SAMPLE_SECRET)
  })
})
