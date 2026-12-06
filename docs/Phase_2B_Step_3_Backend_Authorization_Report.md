# Phase 2B — Step 3: Backend Authorization & Account–Employee Mapping Report

- **Repository:** `D:\SiDANDI`
- **Branch:** `main`
- **Baseline:** Phase 2A `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`) + Phase 2B Step 1 & Step 2
- **Database Target:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`) — Production tidak disentuh
- **Tanggal:** 6 Desember 2026
- **Scope:** Phase 2B Step 3 (Gates 0–4) — No Frontend UI, No Commit/Push, No Changes to Migrations 009–011

---

## 1. Executive Summary

Seluruh 5 gate pada **Phase 2B Step 3** telah selesai dan lulus verifikasi penuh:
- **Gate 0 (Read-Only Audit):** Mengonfirmasi skema existing (`accounts.employee_id` + `accounts_employee_id_uidx` + `project_assignments.field_role`) mencukupi tanpa migration tambahan.
- **Gate 1 (Account–Employee Mapping API):** Endpoint `GET /api/accounts/employee-mappings`, `PATCH /api/accounts/:username/employee`, dan `DELETE /api/accounts/:username/employee` (khusus global `dev` via `identity.role === 'dev'`), transactional `FOR UPDATE` locking + anti-concurrency `23505`, dan perluasan `listAccounts()`.
- **Gate 2 (Field Context & Authorization):** `loadUserFieldContext` kini menyelesaikan peran Field 100% dari `project_assignments.field_role` (tidak lagi membaca `employees.jabatan`), mendukung multi-proyek peran berbeda, isolasi tenant, dan `UD-02`.
- **Gate 3 (Project Assignment API):** `POST` & `PATCH /api/v1/field/assignments` menerapkan `field_role`, validasi replacement wajib (`replacedEmployeeId` + `replacementReason` pada proyek & company sama), validasi `employee` company/KSO eligibility, larangan self-supervisor, aturan `supervisor_engineer` (`supervisorUsername = null`), anti overlap aktif (`409`), serta preservasi histori assignment (`ended`/`cancelled`).
- **Gate 4 (Final Verification):** **100 / 100 `npm test` PASS** di 27 suite, `npm run build` **PASS** (`531 ms`), `0` lint issue baru, `git diff --check` **PASS**, dan Supabase Dev 100% bersih (`0` data uji tertinggal).

---

## 2. Git Baseline & Preservation

- **HEAD:** `main` di `2075a8a` + perubahan lokal Step 1 & Step 2 utuh.
- **Migration `009`, `010`, `011`:** `0` perubahan pada Step 3.
- **File Terlindungi Utuh:** `docs/Laporan_Development_SiDANDI_Lengkap.pdf`, `docs/Phase_2A_Consolidated_Report.md`.
- **File yang Diubah / Ditambah pada Step 3 (Belum Di-commit / Push):**
  - Modified: `preview-server.mjs` (`listAccounts()`), `server/routes/auth.mjs`, `server/fieldLogic.mjs`, `server/routes/field.mjs`, `tests/field-live-pg.test.mjs`
  - New: `tests/field-p2b-step3.test.mjs`, `docs/Phase_2B_Step_3_Backend_Authorization_Report.md`

---

## 3. Authorization Audit (Gate 0)

- Global `dev` dibedakan dari company-scoped `admin` melalui `identity.role === 'dev'` (`accounts.role`) sebelum evaluasi `account_companies`.
- `accounts.employee_id` (skalar per akun) + partial unique index `accounts_employee_id_uidx` (`WHERE employee_id IS NOT NULL`) menjamin relasi 1-ke-1 opsional (`NULL` diizinkan untuk PIC Kantor) tanpa tabel tambahan.
- Celah yang ditemukan di Gate 0 dan diselesaikan pada Gates 1–3:
  1. Belum ada endpoint mapping/unmapping `accounts.employee_id`.
  2. `loadUserFieldContext` sebelumnya membaca `employees.jabatan` untuk `operatorProjectIds`.
  3. `POST`/`PATCH /api/v1/field/assignments` belum menyimpan `field_role`, belum memvalidasi eligibility company/KSO employee, belum mewajibkan `replacedEmployeeId`+`replacementReason`, belum memblokir self-supervisor, belum cek overlap aktif, dan `PATCH` belum cek `nextEnd >= start_date`.

---

## 4. Endpoint Inventory (Created / Updated in Step 3)

| Endpoint | Method | Role yang Diizinkan | Tenant Scope | Test Coverage |
| --- | :---: | --- | --- | --- |
| `/api/accounts` | `GET` | Global `dev` only | All companies | Existing QA + Step 3 |
| `/api/accounts/employee-mappings` | `GET` | Global `dev` only (`403` admin/user/mobile/penguji, `401` anon) | All companies | `field-p2b-step3.test.mjs` (Gate 1) |
| `/api/accounts/:username/employee` | `PATCH` / `DELETE` | Global `dev` only (`403` non-`dev`, `401` anon) | All companies (1-to-1 atomic lock) | `field-p2b-step3.test.mjs` (Gate 1: map, unmap, 404, 409 concurrency) |
| `/api/v1/field/me` | `GET` | Authenticated (`dev`, `admin`, `user`) | Own active assignments lintas company (`field_role` included) | `field-live-pg.test.mjs` + `field-p2b-step3.test.mjs` (Gate 2) |
| `/api/v1/field/assignments` | `GET` | Authenticated (`dev`, `admin` company, SE, Operator Komputer, owner) | Strict company / supervised / operator (`field_role`) / own scope | `field-live-pg.test.mjs` + `field-p2b-step3.test.mjs` (Gate 2) |
| `/api/v1/field/assignments` | `POST` | Global `dev` atau `admin` pada `companyId` target | `companyId` + `projects.company_id` + `employees` company/KSO | `field-live-pg.test.mjs` + `field-p2b-step3.test.mjs` (Gate 3) |
| `/api/v1/field/assignments/:id` | `PATCH` | Global `dev` atau `admin` pada `existing.company_id` | Assignment `company_id` | `field-p2b-step3.test.mjs` (Gate 3) |

---

## 5. Account–Employee Mapping API (Gate 1)

- Memakai kolom existing `accounts.employee_id` + `accounts_employee_id_uidx` (0 perubahan schema).
- Otorisasi strictly `String(identity.role || '').toLowerCase() === 'dev'` (company-scoped `admin`, `user`, `mobile`, `penguji` selalu ditolak `403`, anonymous `401`).
- Menggunakan `BEGIN ... SELECT ... FOR UPDATE` pada `accounts` & `employees` serta penanganan PostgreSQL `23505` (`409 EMPLOYEE_ALREADY_MAPPED`) untuk keamanan concurrency.
- Unmapping (`employeeId: null` atau `DELETE`) hanya mengatur `accounts.employee_id = NULL` tanpa menghapus akun, pegawai, `account_companies`, maupun `project_assignments`.

---

## 6. Field Context Resolution (Gate 2)

- `loadUserFieldContext` (`server/routes/field.mjs`) membaca `select distinct project_id, field_role from project_assignments where employee_id = $1 and status = 'active'`.
- `operatorProjectIds` dibentuk **hanya** dari proyek dengan `pa.field_role === 'operator_komputer'` (tidak lagi membaca `employees.jabatan`).
- `isSupervisor` menggabungkan `supervisedProjectIds` (`supervisor_username`) dan `activeFieldRoles.includes('supervisor_engineer')`, sementara hak approval tetap ditegakkan secara ketat oleh relasi `target_assignment.supervisor_username === actor.username` (`evaluateTimesheetReviewAuth`).

---

## 7. Field Role Authorization Matrix (`UD-02` + `DEP-P2B-01`)

- **Global `dev`:** Akses lintas company, tidak wajib `employee_id`/absensi, tidak boleh self-approval (`403`).
- **Company `admin` (PIC Kantor):** Scope sesuai `account_companies` + JIT aktif, tidak wajib absensi, approve tim & SE di company-nya, tidak boleh self-approval (`403`).
- **Supervisor Engineer (`field_role='supervisor_engineer'`):** Wajib `employee_id` + assignment aktif + absensi/timesheet; hanya approve bawahan langsung (`supervisor_username`); `supervisor_username` miliknya `NULL`; tidak boleh self-approval (`403`).
- **Operator Komputer (`field_role='operator_komputer'`):** Wajib `employee_id` + assignment aktif + absensi/timesheet; read-only pada proyek tempat ia berstatus `operator_komputer`; tidak dapat approve (`403`).
- **Tenaga Ahli (`field_role='tenaga_ahli'`):** Wajib `employee_id` + assignment aktif + absensi/timesheet; hanya akses data miliknya; tidak dapat approve (`403`).

---

## 8. Project Assignment API & 9. Replacement Business Validation (Gate 3)

- **Project & Employee Tenant Eligibility:** Cek `projects.company_id` (`403 PROJECT_COMPANY_MISMATCH`) dan `employees` (`pool_scope='shared'`, `home_company_id IS NULL`, `home_company_id = companyId`, atau KSO `employee_loans.status='approved'`; selain itu `403 EMPLOYEE_COMPANY_MISMATCH`).
- **Field Role:** Validasi 3 nilai (`supervisor_engineer`, `operator_komputer`, `tenaga_ahli`), independen dari `assignment_role` (`primary`/`replacement`) dan `employees.jabatan`.
- **Supervisor Rules:** `supervisor_engineer` wajib `supervisorUsername = null` (`400` jika diisi); `operator_komputer`/`tenaga_ahli` memvalidasi akun supervisor ada & menolak self-supervisor (`400 SELF_SUPERVISOR_NOT_ALLOWED`), serta tetap mengizinkan `null` untuk fallback PIC Kantor pada proyek kecil.
- **Replacement Rules:** Jika `assignment_role = 'replacement'`, wajib `replacedEmployeeId` valid (berbeda dari `employeeId` dan ada di `project_assignments` pada proyek & company yang sama → `400 REPLACED_EMPLOYEE_NOT_IN_PROJECT`) dan `replacementReason` tidak kosong; mendukung semua `field_role` termasuk penggantian SE. Jika `primary`, metadata replacement dibersihkan (`null` / `''`).
- **Lifecycle:** Cek `endDate >= startDate` (`400`), cegah overlap assignment aktif (`409 DUPLICATE_ACTIVE_ASSIGNMENT`), dan `PATCH status='ended'/'cancelled'` mempertahankan histori (tanpa DELETE).

---

## 10. Security Test Matrix (`tests/field-p2b-step3.test.mjs`)

Seluruh skenario keamanan Gate 1, Gate 2, dan Gate 3 lulus live terhadap Supabase Development:
- Mapping/unmapping non-`dev` (`403`), anon (`401`), `404` account/employee, concurrency `Promise.all` (`[200, 409]`), unmap preservasi data.
- HR `jabatan` tidak cocok dengan `field_role` (pegawai jabatan `'Tenaga Ahli Sipil'` dengan `field_role='operator_komputer'` di Proyek A dapat baca tim Proyek A, tidak bisa baca tim Proyek B tempat ia `'tenaga_ahli'`).
- Unmapped account (`403`), supervisor proyek lain (`403`), self-approval (`403 SELF_APPROVAL_NOT_ALLOWED`), direct supervisor approve (`200`).
- Invalid `fieldRole` (`400`), private PHL employee ke NKP (`403`), PHL admin ke NKP (`403`), SE dengan supervisor (`400`), self-supervisor (`400`), overlap aktif (`409`), replacement invalid (4 kasus `400`), replacement SE valid (`201`), `PATCH endDate < startDate` (`400`), `PATCH status='ended'` histori utuh (`200`).

---

## 11. Database Integrity & 12. Regression Test Results

| Kategori Test | Step 2 Baseline | Step 3 Final | Status |
| --- | :---: | :---: | :---: |
| Existing SiDANDI Web Regression (19 suite) | 71 / 71 | **71 / 71** | **PASS** |
| Static Schema Guard (`009`–`011`) | 9 / 9 | **9 / 9** | **PASS** |
| Phase 2B Step 1 Tenant Isolation | 3 / 3 | **3 / 3** | **PASS** |
| Field API Unit & HTTP Security (`tests/field-api.test.mjs`) | 8 / 8 | **8 / 8** | **PASS** |
| Live PostgreSQL Field Integration (`tests/field-live-pg.test.mjs`) | 6 / 6 | **6 / 6** | **PASS** |
| **Phase 2B Step 3 Gates 1–3 Live PG (`tests/field-p2b-step3.test.mjs`)** | — | **3 / 3** | **PASS** |
| **Total `npm test` (27 suite)** | **97 / 97** | **100 / 100** | **PASS** |

- **Post-Test Supabase Development Integrity:** `MIGRATIONS_COUNT: 11` (`001`–`011`), `ANON_AUTH_GRANTS_COUNT: 0`, `RLS_ALL_TRUE: true`, `14/14 PASS_42501`, 7 tabel Field = **`0`** baris, `accounts: 5`, `account_companies: 10` (utuh), `employees: 3`, `projects: 5`, `companies: 2`.

---

## 13. Build, Lint & Git Diff

- **`npm run build` (`tsc -b && vite build`):** **PASS** (`531 ms`).
- **`git diff --check`:** **PASS** (`0`).
- **`npm run lint` (`eslint .`):** **0 error/warning baru** (baseline tetap `59 problems: 2 errors, 57 warnings` pada file Web existing `37409f0`).

---

## 14. Remaining Risks

1. **Konfigurasi Field Proyek (`/api/projects` & `ProyekPage.tsx`):** 6 kolom Field (`timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date`) serta UI Web Admin untuk Mapping Akun–Pegawai dan Sub-panel CRUD Assignment akan dibangun pada **Step 4**.
2. **Belum Di-commit / Push:** Seluruh perubahan Step 1, Step 2, dan Step 3 masih lokal menunggu evaluasi Owner.

---

## 15. Final Verdict

**`PHASE 2B STEP 3 COMPLETE — WAITING FOR OWNER REVIEW.`**
