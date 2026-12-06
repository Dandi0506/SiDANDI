# Phase 2B — Step 1: Tenant Isolation Hardening Report

- **Repository:** `D:\SiDANDI`
- **Branch:** `main`
- **Baseline Commit:** `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`)
- **Database Target:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`)
- **Tanggal:** 6 Desember 2026
- **Scope:** Phase 2B Step 1 Only (No Migration 011, No Account–Employee Mapping, No Project Assignment API/UI changes, No Commit/Push)

---

## 1. Baseline Git

- **Branch & HEAD:** `main` pada `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`).
- **File Untracked yang Dilindungi (Tidak Tersentuh):**
  - `docs/Laporan_Development_SiDANDI_Lengkap.pdf`
  - `docs/Phase_2A_Consolidated_Report.md`
- **Perubahan Lokal Step 1 (Belum Di-commit / Push):**
  - Modified (`1`): `preview-server.mjs`
  - New (`3`): `server/tenantIsolation.mjs`, `tests/tenant-isolation.test.mjs`, `docs/Phase_2B_Step_1_Tenant_Isolation_Report.md`

---

## 2. Root Cause

1. **Boot-Time `CROSS JOIN accounts × companies` (`preview-server.mjs:129-133` sebelum perubahan):** Setiap kali server restart, `ensureMultiCompanyTables()` menyisipkan pasangan `(username, company_id, role)` untuk seluruh akun terhadap seluruh perusahaan aktif (`nkp` + `phl`), sehingga akun single-company (`admin`/`user`) secara diam-diam mendapatkan akses perusahaan lain setelah restart.
2. **Fail-Open Membership Fallback (`preview-server.mjs:236-242` & `296-304` sebelum perubahan):**
   - `getUserCompanyMemberships()` memberi akses ke seluruh perusahaan aktif bila `account_companies` kosong.
   - `resolveRequestCompanyContext()` tetap melakukan fallback ke `{ companyId: 'nkp', effectiveRole: identity.role }` apabila daftar membership kosong.

---

## 3. Source Changes

- **`server/tenantIsolation.mjs` (New):**
  - `runEnsureMultiCompanyTables(dbPool)`: menghapus `CROSS JOIN` untuk akun `admin`/`user`; hanya memastikan akun global `dev` (`where lower(a.role) = 'dev' and c.is_active = true`) memiliki entri `account_companies` (`on conflict (username, company_id) do nothing`). Seluruh membership existing dipertahankan utuh tanpa penghapusan maupun perluasan otomatis.
  - `resolveEffectiveMembershipRows({ dbRows, companies, globalRole, nodeEnv, allowDevFallback })`:
    - Role global `dev` selalu mendapat akses ke seluruh perusahaan aktif.
    - Non-`dev` dengan membership eksplisit hanya mendapat membership tersebut.
    - Non-`dev` tanpa membership mengembalikan `[]` (**fail-closed**) pada production (`NODE_ENV === 'production'`) dan secara default; fallback dev hanya bisa aktif jika `NODE_ENV !== 'production'` **dan** `SIDANDI_ALLOW_EMPTY_MEMBERSHIP_FALLBACK === '1'`.
  - `buildFailClosedCompanyContext()`: mengembalikan `{ activeCompanyId: null, effectiveRole: 'none', accessibleCompanyIds: [], memberships: [] }`.
- **`preview-server.mjs` (Modified):**
  - Mendelegasikan `ensureMultiCompanyTables()` ke `runEnsureMultiCompanyTables(dbPool)`.
  - Menggunakan `resolveEffectiveMembershipRows()` di `getUserCompanyMemberships()` dan `buildFailClosedCompanyContext()` di `resolveRequestCompanyContext()`.

---

## 4. Membership Reconciliation Findings (Supabase Development — Read-Only)

Data existing di tabel `account_companies` (`5` akun, `10` baris membership) **tidak diubah maupun dihapus**:

| Username | Global Role | Created By | `employee_id` | Membership Saat Ini | Evaluasi & Status |
| --- | :---: | :---: | :---: | --- | --- |
| `dev` | `dev` | `system` | `null` | `nkp:dev`, `phl:dev` | **SESUAI** (global `dev` by design). |
| `admin` | `admin` | `system` | `null` | `nkp:admin`, `phl:admin` | **NEEDS OWNER REVIEW** (seed default; konfirmasi apakah memang lintas NKP+PHL). |
| `user` | `user` | `system` | `null` | `nkp:user`, `phl:user` | **NEEDS OWNER REVIEW** (seed default). |
| `mobile` | `user` | `dev` | `null` | `nkp:user`, `phl:user` | **NEEDS OWNER REVIEW** (dibuat sebelum Step 1; perlu konfirmasi apakah sengaja lintas perusahaan). |
| `penguji` | `user` | `dev` | `null` | `nkp:user`, `phl:user` | **NEEDS OWNER REVIEW** (dibuat sebelum Step 1; perlu konfirmasi apakah sengaja lintas perusahaan). |

---

## 5. Test Evidence (`tests/tenant-isolation.test.mjs` & `npm test`)

Seluruh 7 skenario wajib Step 1 terverifikasi lulus pada `tests/tenant-isolation.test.mjs` (Unit + Live PostgreSQL Supabase Development) bersama seluruh regresi:

| Kategori Test | PASS | FAIL | SKIP | Keterangan |
| --- | :---: | :---: | :---: | --- |
| **Phase 2B Step 1 Tenant Isolation (`tests/tenant-isolation.test.mjs`)** | **3** | 0 | 0 | Mencakup 7 skenario wajib: PHL-only, NKP-only, multi-company eksplisit, fail-closed production/default, explicit provisioning, repeated boot 2× idempotency, global `dev`. |
| Existing Multi-Tenant Negative Suite (`tests/multitenant.negative.test.mjs`) | **7** | 0 | 0 | Seluruh isolasi NKP vs PHL & JIT lulus. |
| Existing SiDANDI Web Regression (lainnya, 18 suite) | **64** | 0 | 0 | 0 regresi Web/Mobile. |
| Static Schema Guard (`tests/field-schema.test.mjs`, `009` & `010`) | **8** | 0 | 0 | PASS. |
| Field API Unit & HTTP Security (`tests/field-api.test.mjs`) | **8** | 0 | 0 | PASS. |
| Live PostgreSQL Field Integration (`tests/field-live-pg.test.mjs`) | **6** | 0 | 0 | PASS. |
| **Total `npm test` (26 suite)** | **96** | **0** | **0** | **96 / 96 PASS** |

---

## 6. Database Verification (Pre- vs Post-Test Supabase Development)

- **Target:** `aws-1-ap-northeast-1.pooler.supabase.com` (Supabase Development — Production tidak disentuh).
- **Pre-Test vs Post-Test `accounts` & `account_companies`:** Identik (`ACCOUNTS_COUNT: 5`, `ACCOUNT_COMPANIES_COUNT: 10`, ke-5 user & ke-10 baris membership tidak berubah; seluruh akun uji `p2b_s1_*` dibersihkan 100%).
- **7 Tabel Field:** Seluruhnya kembali `0` baris; `ANON_AUTH_GRANTS_COUNT: 0`, `RLS_ALL_TRUE: true`, `ROLE_ACCESS_DENIED: 14/14 PASS_42501`.

---

## 7. Build & Lint Results

- **`npm run build` (`tsc -b && vite build`):** **PASS** (exit code `0`).
- **`git diff --check`:** **PASS** (exit code `0`).
- **`npm run lint` (`eslint .`):**
  - **Baseline sebelum Step 1:** `59 problems (2 errors, 57 warnings)` pada file Web existing (`37409f0`).
  - **Sesudah Step 1:** `59 problems (2 errors, 57 warnings)` — **0 error/warning baru** pada file Step 1.

---

## 8. Remaining Risks

1. **4 Akun Existing (`admin`, `user`, `mobile`, `penguji`)** masih memiliki membership `[nkp, phl]` di Supabase Dev — sengaja tidak diubah otomatis dan ditandai **NEEDS OWNER REVIEW** untuk rekonsiliasi manual jika diperlukan.
2. **Mode JSON File Lokal (`!dbPool`):** Saat `DATABASE_URL` tidak diatur (mode pengujian lokal tanpa PostgreSQL), `getUserCompanyMemberships()` tetap mengembalikan seluruh perusahaan default untuk menjaga kompatibilitas test isolasi lokal non-DB.

---

## 9. Final Verdict

**`PHASE 2B STEP 1 COMPLETE — WAITING FOR OWNER REVIEW.`**

Seluruh acceptance criteria Step 1 terpenuhi. Belum ada commit/push, belum ada Migration 011, dan belum masuk ke Step 2.
