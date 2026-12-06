# Phase 2A Completion Audit & Phase 2B Readiness Gate Report

**Repository:** `D:\SiDANDI`
**Branch:** `main`
**Audited Commit:** `6d2826704077f303efa5243dad198c8e5fffbd94` (`6d28267`)
**Target Gate:** Phase 2B â€” Web Admin Prerequisite
**Audit Date:** 2026-12-06
**Mode:** VERIFICATION ONLY (Read-Only Source & DB Audit â€” No Phase 2B Implementation)

---

## 1. Executive Summary

| Audit Domain | Status | Ringkasan |
| --- | :---: | --- |
| Git & Repository Preflight | **PASS** | Clean working tree pada `main` (`6d28267`), remote `origin` valid, `docs/Laporan_Development_SiDANDI_Lengkap.pdf` utuh. |
| Authentication (`D-1`) | **FAIL** *(Partial)* | `client_type='field'`, HttpOnly `SameSite=Lax` Refresh Cookie, token rotation, dan CSRF header `X-Requested-With` bekerja, tetapi ditemukan 2 celah: logout tidak mencabut sesi via refresh cookie jika access token sudah kedaluwarsa (`SEC-P2A-03`), dan `device_id` belum divalidasi saat rotasi refresh (`SEC-P2A-04`). |
| Authorization & Tenant Isolation (`D-4`, `UD-02`) | **FAIL** | Logika unit `evaluateTimesheetReviewAuth` lulus 100% (self-approval 403, Operator Komputer 403, SE & PIC Kantor sesuai `UD-02`), tetapi `POST /assignments` tidak memvalidasi kesesuaian `projects.company_id` (`SEC-P2A-01`) dan `PUT /timesheets` tidak memverifikasi kepemilikan `entries[].mediaId` (`SEC-P2A-02`). |
| Attendance & Timesheet Rules (`AUD-02`, `AUD-03`, `UD-03`) | **BLOCKED** | Validator pure logic di `server/fieldLogic.mjs` lulus, tetapi **seluruh query SQL di `server/routes/field.mjs` tidak cocok dengan skema aktual `db/009_field_core.sql`** (`BLK-P2A-01` s/d `BLK-P2A-04`) dan belum pernah diuji live terhadap PostgreSQL (`BLK-P2A-05`). |
| CSP & CORS (`D-1`) | **PASS** | Strict CSP `/field/*` tanpa `'unsafe-inline'`, CSP Web utama utuh, CORS allowlist + credentials + header Field terverifikasi live via HTTP. |
| R2 Field Guard (`AUD-09`) | **FAIL** | `isValidScopedR2Key` untuk `Field/` & magic bytes check lulus, tetapi handler `POST /api/v1/field/media` menyimpang dari skema `field_media` (`BLK-P2A-02`: kolom `purpose` tidak ada, `status` memakai `'pending'/'uploaded'` bukan `'staged'/'attached'`, batas 5 MB & `image/png` melanggar CHECK `<= 1 MB` & `jpeg/webp`). |
| Migration 010 & DB Privileges | **PASS** | `001`â€“`010` terpasang di Supabase Dev, `0` grant untuk `anon`/`authenticated`, `14/14` uji akses langsung ditolak `42501`, RLS aktif pada 7 tabel, data existing utuh. |
| Automated Tests & Build | **PASS** *(Scope Terbatas)* | `npm run build` PASS (`495 ms`), `npm test` **87/87 PASS**, namun 0 live PostgreSQL integration test untuk `/api/v1/field/*`. |
| **Final Readiness Decision** | **NOT READY FOR PHASE 2B** | Ditemukan **5 BLOCKER kritis** (`BLK-P2A-01`..`BLK-P2A-05`) dan **5 temuan keamanan/validasi** (`SEC-P2A-01`..`SEC-P2A-05`) pada `server/routes/field.mjs` yang wajib diselesaikan sebelum masuk Phase 2B. |

---

## 2. Git & Repository State

- **Branch:** `main` (synced with `origin/main`)
- **HEAD Commit:** `6d2826704077f303efa5243dad198c8e5fffbd94`
- **Remote Origin:** `https://github.com/Dandi0506/SiDANDI.git`
- **Uncommitted Changes:** Tidak ada (working tree bersih pada seluruh file terlacak).
- **Untracked Files:** `docs/Laporan_Development_SiDANDI_Lengkap.pdf` (tetap tidak tersentuh; satu-satunya file baru yang dibuat audit ini adalah laporan ini sendiri).
- **Perubahan pada Commit `6d28267`:**
  - `preview-server.mjs` (+261 / -...)
  - `server/fieldLogic.mjs` (+275)
  - `server/routes/auth.mjs` (+33 / -...)
  - `server/routes/field.mjs` (+1834)
  - `server/security.mjs` (+9 / -...)
  - `tests/field-api.test.mjs` (+312)

**Status:** **PASS**

---

## 3. Authentication Verification (`D-1`)

| Item Verifikasi | Status | Bukti & Catatan |
| --- | :---: | --- |
| `client_type='field'` pada session & login | **PASS** | `preview-server.mjs` (`normalizeClientType`, `createFieldSession`, `persistSession`) & `server/routes/auth.mjs` mendukung slot sesi `'field'` terpisah dari `'web'` & `'mobile'`. |
| Access token in-memory only (tanpa localStorage/IndexedDB) | **PASS** | Backend mengembalikan short-lived `token` (`FIELD_ACCESS_TTL_MINUTES`, default 60m) tanpa menulis storage browser; `D:\SiDANDI-Field/src/auth/tokenStore.ts` menyimpan in-memory saja. |
| Refresh cookie `HttpOnly; SameSite=Lax; Path=/api/v1/field/auth` (+ `Secure` saat HTTPS/proxy) | **PASS** | Terverifikasi pada `setFieldRefreshCookie` di `preview-server.mjs` dan uji HTTP di `tests/field-api.test.mjs`. |
| Endpoint `/api/v1/field/auth/refresh` + rotasi + invalidasi token lama | **PASS** | `rotateFieldRefreshSession` menghapus `token_hash` lama dan menerbitkan `token` + `refreshToken` baru; replay cookie lama ditolak `401`. |
| Anti-CSRF pada refresh endpoint | **PASS** *(Catatan)* | Header `X-Requested-With: SiDANDI-Field` wajib (`403` jika tidak ada); `Origin`/`Referer` divalidasi jika hadir. |
| Logout & refresh failure handling | **FAIL** (`SEC-P2A-03`) | Pada `POST /api/v1/field/auth/logout` (`server/routes/field.mjs:841-854`), pencabutan sesi hanya memanggil `resolveIdentity(req)` (Bearer token). Jika access token sudah kedaluwarsa saat user logout, cookie dibersihkan tetapi baris `sessions` dengan `refresh_hash` di DB **tidak dihapus**. |
| Session / `device_id` binding | **FAIL** (`SEC-P2A-04`) | `device_id` disimpan saat login dan disalin saat refresh, tetapi `rotateFieldRefreshSession` belum memverifikasi kecocokan `X-Device-Id` (jika dikirim) terhadap `sessions.device_id`. |

**Status:** **FAIL**

---

## 4. Authorization & Tenant Isolation (`D-4`, `D-7`, `UD-02`)

| Item Verifikasi | Status | Bukti & Catatan |
| --- | :---: | --- |
| Self-approval guard HTTP `403` untuk semua role | **PASS** | `evaluateTimesheetReviewAuth` (`server/fieldLogic.mjs:184-192`) menolak self-approval dengan `SELF_APPROVAL_NOT_ALLOWED` (`403`) bahkan untuk `admin` dan `dev`. |
| Operator Komputer tidak memiliki hak final approval | **PASS** | `evaluateTimesheetReviewAuth` hanya memberi hak review kepada `dev`, `admin` perusahaan target, atau `supervisor_username` â€” Operator Komputer ditolak `403`. |
| Hierarki SE & PIC Kantor (`UD-02`) | **PASS** | SE dapat menyetujui tim di bawahnya; timesheet SE disetujui oleh PIC Kantor (`admin` perusahaan / `dev`); PIC Kantor tidak diwajibkan absensi. |
| Validasi project-company consistency pada `POST /assignments` | **FAIL** (`SEC-P2A-01`) | `server/routes/field.mjs` (`POST /api/v1/field/assignments`) tidak memeriksa apakah `projects.company_id` cocok dengan `body.companyId` (atau `'shared'`). Admin NKP secara teori bisa membuat assignment ke proyek milik PHL. |
| Validasi kepemilikan `entries[].mediaId` pada `PUT /timesheets` | **FAIL** (`SEC-P2A-02`) | `processTimesheetUpsert` hanya mengecek `isValidUuid(mediaId)` tanpa memverifikasi di tabel `field_media` bahwa `media_id` milik `employee_id` & `company_id` pemanggil dan berstatus sah (`staged`/`attached`). |
| Scope query backend terhadap skema DB aktual | **BLOCKED** | Query scoping di `server/routes/field.mjs` gagal dieksekusi di PostgreSQL karena ketidakcocokan nama kolom (`BLK-P2A-01`). |

**Status:** **FAIL**

---

## 5. Attendance & Timesheet Business Rules (`AUD-02`, `AUD-03`, `UD-03`)

### Temuan Kritis Schema Mismatch (BLOCKER)

Audit baris-demi-baris membandingkan `server/routes/field.mjs` terhadap skema otoritatif `db/009_field_core.sql` dan `db/bootstrap-core-tables.mjs` menemukan ketidakcocokan kolom dan tipe data pada **seluruh 7 tabel Field**:

1. **`BLK-P2A-01` â€” `project_assignments` & `projects`:**
   - **Skema aktual (`db/009_field_core.sql:56-76`, `bootstrap-core-tables.mjs:39-50`):** `project_assignments` memiliki kolom `assignment_role ('primary'|'replacement')`, `replaced_employee_id`, `replacement_reason`, `loan_id`, `supervisor_username`, `start_date`, `end_date`, `status ('active'|'ended'|'cancelled')`, dan `project_id integer`. Tabel `projects` **tidak memiliki kolom `lokasi`**.
   - **Kode `server/routes/field.mjs`:** Mengacu ke kolom yang **tidak ada** (`role_in_project`, `is_active`, `assigned_from`, `assigned_until`, `p.lokasi`) serta casting `project_id = any($n::text[])` alih-alih `integer[]`.
2. **`BLK-P2A-02` â€” `field_media`:**
   - **Skema aktual (`db/009_field_core.sql:88-103`):** `mime_type in ('image/jpeg', 'image/webp')`, `size_bytes <= 1048576` (1 MB), `status in ('staged', 'attached', 'deleted')`, `attached_entity_type`, `attached_entity_id` (tanpa kolom `purpose`).
   - **Kode `server/routes/field.mjs`:** Meng-insert kolom `purpose` (tidak ada), memakai `status = 'pending'`/`'uploaded'` (melanggar CHECK), serta mengizinkan `image/png` dan ukuran 5 MB (melanggar CHECK).
3. **`BLK-P2A-03` â€” `attendances`:**
   - **Skema aktual (`db/009_field_core.sql:109-141`):** `attendance_type`, `server_received_at`, `timezone`, `gps_status`, `distance_from_site_m`, `media_id`, `photo_r2_key`, `photo_bypass_reason text not null default ''`, `verification_flags jsonb`.
   - **Kode `server/routes/field.mjs`:** Meng-insert/query kolom yang tidak ada (`type`, `server_timestamp`, `geofence_distance_m`, `photo_media_id`, `flags`) dan mengirim `null` ke kolom `NOT NULL` `photo_bypass_reason`.
4. **`BLK-P2A-04` â€” `timesheets`, `approvals`, `sync_logs`:**
   - **`timesheets` (`009:156-179`):** Tidak ada kolom `client_event_id`; `batch_period varchar(7) not null check (batch_period ~ '^\d{4}-\d{2}$')` (`YYYY-MM`, wajib saat INSERT); `rejection_remarks text not null default ''`. `field.mjs` meng-insert `client_event_id` (tidak ada), mengosongkan `batch_period` saat INSERT draft, mengizinkan format `YYYY-Www`, dan mengisi `rejection_remarks = null`.
   - **`approvals` (`009:211-221`):** Memakai `entity_type ('timesheet'|'attendance')` + `entity_id`, `remarks text not null default ''`. `field.mjs` meng-insert kolom `timesheet_id` (tidak ada) dan `null` ke `remarks`.
   - **`sync_logs` (`009:227-238`):** Mempunyai `client_timestamp timestamptz not null`. `field.mjs` tidak menyertakan `client_timestamp` pada INSERT.
5. **`BLK-P2A-05` â€” Tidak Ada Live PostgreSQL Integration Test untuk `/api/v1/field/*`:**
   - `tests/field-api.test.mjs` hanya menjalankan HTTP test dengan `DATABASE_URL: ''`, sehingga tidak satu pun SQL query pada `server/routes/field.mjs` pernah teruji melawan PostgreSQL.
6. **`SEC-P2A-05` â€” Validasi Rentang Tanggal Assignment:**
   - `processAttendanceEvent` dan `processTimesheetUpsert` belum memvalidasi bahwa `work_date` berada dalam rentang `project_assignments.start_date .. end_date`.

### Bagian yang Sudah Lulus (Pure Logic)
- `work_date` untuk `check_in` dihitung server dari `clientTimestamp` dalam `projects.timezone`; `check_out` selalu mewarisi `work_date` dari `paired_check_in` (client tidak dapat memanipulasi `work_date`).
- `validateBackdateWindow` (30 hari kalender `UD-03`), `validateTimesheetEntryWindow` (`AUD-02` overnight `timestamptz`), `hasTimeOverlap`, dan `computeCanonicalPayloadHash` (`AUD-05`) telah teruji dan lulus.

**Status:** **BLOCKED**

---

## 6. CSP & CORS (`D-1`)

| Item Verifikasi | Status | Bukti |
| --- | :---: | --- |
| Strict CSP pada `/field/*` tanpa `'unsafe-inline'` pada `script-src` & `style-src` | **PASS** | `preview-server.mjs:1473-1480` + terverifikasi live via `GET /field/` di `tests/field-api.test.mjs`. |
| CSP aplikasi Web utama tidak dilemahkan | **PASS** | Jalur non-`/field/*` tetap memakai CSP existing; seluruh QA suite existing lulus. |
| CORS origin allowlist & `Access-Control-Allow-Credentials: true` | **PASS** | Hanya origin dalam `ALLOWED_ORIGINS` yang mendapat `Access-Control-Allow-Origin` + `Access-Control-Allow-Credentials: true`. |
| Header Field (`X-Requested-With`, `X-Client-Type`, `X-Device-Id`) | **PASS** | Terdaftar di `Access-Control-Allow-Headers` dan diverifikasi live. |

**Status:** **PASS**

---

## 7. R2 Field Guard (`AUD-09`)

| Item Verifikasi | Status | Bukti & Catatan |
| --- | :---: | --- |
| Pembatasan namespace `Field/` & anti path traversal | **PASS** | `isValidScopedR2Key` (`server/security.mjs:129-149`) menolak `..`, `\`, `\0`, prefix di luar `Field/`, dan lintas tenant (`nkp` vs `phl`). |
| Validasi magic bytes gambar | **PASS** | `detectImageMimeFromBytes` memvalidasi header biner (perlu dibatasi hanya `image/jpeg` dan `image/webp` agar selaras dengan CHECK constraint `field_media`). |
| Reserve-first lifecycle & batas 1 MB | **FAIL** (`BLK-P2A-02`) | `POST /api/v1/field/media` harus disesuaikan ke status `'staged'` â†’ `'attached'`, batas maksimal `1048576` bytes (1 MB), tanpa kolom `purpose`, serta melakukan attach (`status='attached'`, `attached_entity_type`, `attached_entity_id`) saat dipakai di attendance/timesheet. |
| Tidak ada akses langsung melewati backend auth | **PASS** | `GET /api/v1/field/media/:id` mewajibkan Bearer identity dan pengecekan kepemilikan/otorisasi sebelum streaming. |

**Status:** **FAIL**

---

## 8. Migration 010 & Database Privileges (Supabase Development)

Diverifikasi secara read-only langsung terhadap Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`):

| Pemeriksaan | Hasil Aktual | Status |
| --- | --- | :---: |
| Keberadaan file `db/010_field_privilege_hardening.sql` | Ada & ter-commit (`59eb7c3`) | **PASS** |
| Migration history (`schema_migrations`) | 10 migrasi lengkap: `001_phase1.sql` s/d `010_field_privilege_hardening.sql` | **PASS** |
| Table grants untuk `anon`, `authenticated`, `PUBLIC` pada 7 tabel Field | `0` grant | **PASS** |
| Uji akses langsung `SET LOCAL ROLE anon` & `authenticated` (7 tabel Ã— 2 role) | `14/14 PASS_42501` (`permission denied`) | **PASS** |
| Row Level Security (`relrowsecurity`) pada 7 tabel Field | `true` pada ketujuh tabel | **PASS** |
| Akses backend (`postgres` owner) & integritas data | Normal; 7 tabel Field `0` baris; data existing utuh (`employees: 3`, `projects: 5`, `accounts: 5`, `companies: 2`) | **PASS** |

**Status:** **PASS**

---

## 9. Automated Test Results

Dijalankan pada commit `6d28267` di `D:\SiDANDI` tanpa mengubah kode sumber:

| Suite / Perintah | PASS | FAIL | SKIP | BLOCKED | Keterangan |
| --- | :---: | :---: | :---: | :---: | --- |
| `npm run build` (`tsc -b && vite build`) | 1 | 0 | 0 | 0 | Selesai dalam `495 ms`, 0 error. |
| `tests/field-schema.test.mjs` (Static Schema Guard `009` & `010`) | 8 | 0 | 0 | 0 | Seluruh 8 assertion lolos. |
| `tests/field-api.test.mjs` (Unit Logic + HTTP Auth/CSP/CORS/CSRF) | 8 | 0 | 0 | 0 | Lulus, tetapi **tidak mencakup SQL live PostgreSQL**. |
| Existing SiDANDI Web Regression Suites (19 suite) | 71 | 0 | 0 | 0 | 0 regresi pada SiDANDI Web. |
| Live PostgreSQL Integration Suite untuk `/api/v1/field/*` | 0 | 0 | 0 | 1 | **BLOCKED (`BLK-P2A-05`)** â€” belum ada; akan gagal pada `BLK-P2A-01..04`. |
| **Total Automated (`npm test`)** | **87** | **0** | **0** | **1** | **87 PASS / 0 FAIL / 0 SKIP / 1 BLOCKED** |

---

## 10. Phase 2B Dependency Assessment (Audit Only)

### A. Account â†” Employee Mapping
- **Kesiapan DB:** **PASS** â€” Kolom `accounts.employee_id integer references employees(id) on delete set null` dan partial unique index `accounts_employee_id_uidx` (`where employee_id is not null`) sudah terpasang dan terverifikasi aktif di Supabase Dev.
- **Kebutuhan Phase 2B:** Endpoint admin (mis. `PATCH /api/accounts/:username/employee` khusus `dev` / `admin` sesuai kebijakan akses akun) yang menangani mapping, perubahan mapping, unmapping (`null`), serta menangani error `23505` bila `employee_id` sudah terhubung ke akun lain.

### B. Project Assignments CRUD
- **Kesiapan DB:** **PASS (dengan catatan `DEP-P2B-01`)** â€” Tabel `project_assignments` (`id`, `company_id`, `project_id`, `employee_id`, `assignment_role`, `replaced_employee_id`, `replacement_reason`, `loan_id`, `supervisor_username`, `start_date`, `end_date`, `status`) serta kolom `projects` (`timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date`) sudah tersedia di DB.
- **Catatan Arsitektur (`DEP-P2B-01` â€” Perlu Konfirmasi Sebelum Phase 2B):**
  - `project_assignments.assignment_role` saat ini memiliki CHECK `in ('primary', 'replacement')` (status penugasan utama vs pengganti), **bukan** peran operasional lapangan (`Supervisor Engineer` vs `Operator Komputer` vs `Tenaga Ahli`).
  - Sebelum Phase 2B dimulai, Owner perlu memutuskan apakah peran operasional lapangan (`Supervisor Engineer` / `Operator Komputer`) diambil dari kombinasi `employees.jabatan` + `project_assignments.supervisor_username`, atau menambah kolom non-destruktif baru (mis. `field_role` via Migration 011).

---

## 11. Remaining Risks

1. **Risiko Runtime Crash Total pada Seluruh Endpoint DB `/api/v1/field/*`** akibat `BLK-P2A-01` s/d `BLK-P2A-04` (SQL `42703 undefined_column` & `23502`/`23514` constraint violation).
2. **Risiko Kebocoran / Salah Scope Tenant** akibat `SEC-P2A-01` (assignment proyek lintas company) dan `SEC-P2A-02` (referensi `media_id` milik user lain pada `timesheet_entries`).
3. **Risiko Stale Refresh Session** akibat `SEC-P2A-03` (logout pasca-expired access token tidak menghapus `sessions` berdasarkan `refresh_hash`) dan `SEC-P2A-04` (`device_id` tidak divalidasi saat refresh).
4. **Ketidakjelasan Representasi Role `Operator Komputer` di Skema DB (`DEP-P2B-01`)** jika tidak disepakati sebelum UI CRUD Phase 2B dibuat.

---

## 12. Final Readiness Decision

### **NOT READY FOR PHASE 2B**

Meskipun **Migration 010**, **Strict CSP/CORS**, **R2 prefix guard**, dan **regresi 79 test SiDANDI Web** seluruhnya **PASS**, Phase 2A belum dapat dinyatakan selesai karena terdapat **5 BLOCKER kritis** (`BLK-P2A-01` s/d `BLK-P2A-05`) yang menyebabkan seluruh endpoint `/api/v1/field/*` berbasis PostgreSQL tidak kompatibel dengan skema aktual `db/009_field_core.sql`.

### Prioritized Corrective Action Plan (Belum Dieksekusi â€” Menunggu Persetujuan Owner)

| Prioritas | ID | Tindakan Perbaikan |
| :---: | --- | --- |
| **P0 (Blocker)** | `BLK-P2A-01..04` | Selaraskan 100% query SQL di `server/routes/field.mjs` dengan nama kolom, tipe data, dan CHECK constraints aktual di `db/009_field_core.sql` dan `db/bootstrap-core-tables.mjs` (`project_assignments`, `field_media`, `attendances`, `timesheets`, `timesheet_entries`, `approvals`, `sync_logs`, `projects`). |
| **P0 (Blocker)** | `BLK-P2A-05` | Tambahkan live PostgreSQL integration test suite (menggunakan transaksi/cleanup aman di Supabase Dev) yang mengeksekusi end-to-end seluruh endpoint `/api/v1/field/*` (`me`, `assignments`, `media`, `attendances` single-session + overnight, `timesheets` upsert + backdate 30 hari, `submit-batch`, `review-batch` `UD-02`, `sync/batch`, `summary`). |
| **P1 (Security)** | `SEC-P2A-01`, `SEC-P2A-02` | Tambahkan validasi kesesuaian `projects.company_id` pada `POST /assignments`, serta validasi kepemilikan/company/status `field_media` pada `PUT /timesheets` (`entries[].mediaId`) dan transisi status `field_media` `'staged'` â†’ `'attached'`. |
| **P1 (Security)** | `SEC-P2A-03`, `SEC-P2A-04`, `SEC-P2A-05` | Revoke session berdasarkan `refresh_hash` cookie saat `POST /auth/logout`, validasi kecocokan `X-Device-Id` pada `rotateFieldRefreshSession`, dan validasi `work_date` berada dalam `project_assignments.start_date .. end_date`. |
| **P2 (Phase 2B Prep)** | `DEP-P2B-01` | Konfirmasi keputusan Owner untuk representasi peran `Operator Komputer` (pakai `employees.jabatan` atau tambah kolom non-destruktif pada `project_assignments`). |

Menunggu persetujuan Owner untuk mengeksekusi **Phase 2A Corrective Pass** terlebih dahulu sebelum memasuki Phase 2B.
