# Phase 2A Corrective Pass Report â€” SiDANDI Field

**Repository:** `D:\SiDANDI`
**Branch:** `main`
**Baseline Commit:** `6d2826704077f303efa5243dad198c8e5fffbd94` (`6d28267`)
**Target Database:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`)
**Date:** 2026-12-06
**Scope:** Phase 2A Corrective Pass Only (No Phase 2B Implementation, No Migration 011, No Commit/Push)

---

## 1. Baseline & Git State

- **Branch & Commit:** `main` at `6d28267` (`origin https://github.com/Dandi0506/SiDANDI.git`).
- **Database Target Verified:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`), 10 migrations (`001_phase1.sql` s/d `010_field_privilege_hardening.sql`), `0` grants untuk `anon`/`authenticated`, `14/14 PASS_42501`, RLS aktif pada 7 tabel Field.
- **Boundary Compliance:** `db/009_field_core.sql`, `db/010_field_privilege_hardening.sql`, `db/001..008`, dan `docs/Laporan_Development_SiDANDI_Lengkap.pdf` **tidak disentuh**. Tidak ada commit atau push dilakukan.

---

## 2. Daftar File Berubah

| File | Jenis | Ringkasan Perubahan |
| --- | :---: | --- |
| `preview-server.mjs` | Modified | Default `FIELD_ACCESS_TTL_MINUTES` diselaraskan dari `60` â†’ **`30` menit** (`D-1`); `device_id` dibatasi `<= 80` char (`varchar(80)`); validasi `X-Device-Id` pada `rotateFieldRefreshSession` (`SEC-P2A-04`); penambahan `destroyFieldSessionByRefreshToken` (`SEC-P2A-03`). |
| `server/fieldLogic.mjs` | Modified | `FIELD_MAX_MEDIA_BYTES` diselaraskan ke `1048576` (1 MB); `detectImageMimeFromBytes` dibatasi khusus `image/jpeg` & `image/webp`; `BATCH_PERIOD_RE` diselaraskan ke `YYYY-MM`; penambahan `formatPgDateYmd` (anti UTC day-shift pada node-postgres `DATE`) dan `isWorkDateWithinAssignmentRange` (`SEC-P2A-05`). |
| `server/routes/field.mjs` | Modified | Penyelarasan 100% seluruh SQL query & kolom terhadap `db/009_field_core.sql` & `db/bootstrap-core-tables.mjs` (`BLK-P2A-01..04`); penambahan `SEC-P2A-01..05`; normalisasi respons tanggal `YYYY-MM-DD`. |
| `tests/field-api.test.mjs` | Modified | Penambahan regression test `SEC-P2A-03` (cookie-only logout revokes session) dan `SEC-P2A-04` (`X-Device-Id` mismatch ditolak `401`). |
| `tests/field-live-pg.test.mjs` | New | Live PostgreSQL integration suite (6 skenario menyeluruh) yang menjalankan HTTP request nyata terhadap `preview-server.mjs` + Supabase Development dengan namespace terisolasi (`p2a_*`) dan cleanup terjamin di `after()`. |
| `docs/Phase_2A_Corrective_Pass_Report.md` | New | Laporan Corrective Pass ini. |

---

## 3. Schema-to-Query Mapping (`server/routes/field.mjs` â†” `db/009_field_core.sql`)

| Tabel Aktual | Kolom & Tipe Otoritatif (`009_field_core.sql` / `bootstrap`) | Endpoint & Query di `server/routes/field.mjs` |
| --- | --- | --- |
| `projects` | `id (integer)`, `kode`, `nama`, `company_id`, `timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date` *(tanpa `lokasi`)* | `GET /me`, `GET/POST /assignments`, `POST/GET /attendances`, `PUT/GET /timesheets`, `POST /submit-batch` |
| `project_assignments` | `id (uuid)`, `company_id`, `project_id (integer)`, `employee_id (integer)`, `assignment_role ('primary'\|'replacement')`, `replaced_employee_id`, `replacement_reason (text not null default '')`, `loan_id`, `supervisor_username`, `start_date (date)`, `end_date (date)`, `status ('active'\|'ended'\|'cancelled')`, `created_by` | `GET /me`, `GET/POST/PATCH /assignments`, scope & FK check di seluruh endpoint Field (`project_id = any($n::integer[])`) |
| `field_media` | `id (uuid)`, `company_id`, `employee_id`, `r2_key (unique)`, `mime_type ('image/jpeg'\|'image/webp')`, `size_bytes (1..1048576)`, `sha256`, `status ('staged'\|'attached'\|'deleted')`, `attached_entity_type ('attendance'\|'timesheet_entry')`, `attached_entity_id (uuid)` | `POST /media` (`staged`, hapus ke `deleted` jika storage gagal), `GET /media/:id`, attach atomik (`staged` â†’ `attached`) pada `POST /attendances` & `PUT /timesheets` |
| `attendances` | `id`, `client_event_id`, `company_id`, `employee_id`, `assignment_id`, `work_date`, `attendance_type`, `paired_check_in_id`, `client_timestamp`, `server_received_at`, `timezone`, `lat`, `lng`, `accuracy_m`, `gps_status`, `distance_from_site_m`, `media_id`, `photo_r2_key`, `photo_bypass_reason (not null '')`, `verification_flags (jsonb)` | `POST /attendances`, `GET /attendances`, `POST /sync/batch`, `GET /summary` |
| `timesheets` | `id`, `company_id`, `employee_id`, `assignment_id`, `work_date`, `batch_period (varchar(7) not null YYYY-MM)`, `submission_batch_id`, `attendance_in_id`, `total_minutes (0..1440)`, `status`, `revision_no`, `submitted_at`, `approved_at`, `approved_by`, `rejection_remarks (not null '')` | `PUT/GET /timesheets`, `POST /submit-batch`, `POST /review-batch`, `POST /sync/batch`, `GET /summary` |
| `timesheet_entries` | `id`, `client_event_id`, `timesheet_id`, `start_at (timestamptz)`, `end_at (timestamptz)`, `duration_minutes (1..1440)`, `category`, `description`, `media_id`, `photo_r2_key` | `PUT/GET /timesheets`, `POST /submit-batch`, `POST /sync/batch` |
| `approvals` | `id`, `company_id`, `entity_type ('timesheet'\|'attendance')`, `entity_id (uuid)`, `revision_no`, `action ('submitted'\|'approved'\|'rejected'\|'revised')`, `actor_username`, `remarks (not null '')` | `POST /submit-batch`, `POST /review-batch` |
| `sync_logs` | `client_event_id (pk)`, `username`, `device_id (varchar 80 '')`, `entity_type`, `payload_hash (64)`, `target_entity_id`, `status`, `client_timestamp (timestamptz not null)`, `server_synced_at`, `detail (not null '')` | `POST /attendances`, `PUT /timesheets`, `POST /sync/batch` |

---

## 4. Setiap Blocker & Perbaikannya (`P0`)

| ID | Masalah Awal | Perbaikan | Status |
| --- | --- | --- | :---: |
| **`BLK-P2A-01`** | `field.mjs` memakai kolom tidak ada (`role_in_project`, `is_active`, `assigned_from`, `assigned_until`, `p.lokasi`) & `project_id::text[]`. | Diselaraskan penuh ke `assignment_role`, `status`, `start_date`, `end_date`, `p.kode`, `project_id::integer[]`. | **RESOLVED** |
| **`BLK-P2A-02`** | `field_media` memakai `purpose`, status `'pending'/'uploaded'`, 5 MB, & `image/png`. | Diselaraskan ke status `'staged'` â†’ `'attached'` (`'deleted'` saat gagal), `<= 1 MB`, `image/jpeg` & `image/webp`, tanpa kolom `purpose`. | **RESOLVED** |
| **`BLK-P2A-03`** | `attendances` memakai `type`, `server_timestamp`, `geofence_distance_m`, `photo_media_id`, `flags`, `null` pada `photo_bypass_reason`. | Diselaraskan ke `attendance_type`, `server_received_at`, `timezone`, `gps_status`, `distance_from_site_m`, `media_id`, `photo_r2_key`, `photo_bypass_reason=''`, `verification_flags::jsonb`. | **RESOLVED** |
| **`BLK-P2A-04`** | `timesheets` insert `client_event_id`, tanpa `batch_period`, `rejection_remarks=null`; `approvals` pakai `timesheet_id`; `sync_logs` tanpa `client_timestamp`. | `batch_period` otomatis `YYYY-MM`, `rejection_remarks=''`, `approvals` pakai `entity_type='timesheet' & entity_id`, `sync_logs` selalu mengisi `client_timestamp` & `device_id`. | **RESOLVED** |
| **`BLK-P2A-05`** | Tidak ada live PostgreSQL integration test. | Dibuat `tests/field-live-pg.test.mjs` yang menjalankan seluruh endpoint nyata melawan Supabase Development + menemukan & memperbaiki bug UTC day-shift pada node-postgres `DATE` (`formatPgDateYmd`). | **RESOLVED** |

---

## 5. Security Corrective Actions (`P1`) & Security Consistency Checks

| ID | Perbaikan | Terverifikasi Live? |
| --- | --- | :---: |
| **`SEC-P2A-01`** | `POST /api/v1/field/assignments` memverifikasi `projects.company_id` terhadap `body.companyId`; menolak mismatch lintas tenant dengan `403 PROJECT_COMPANY_MISMATCH`. | **PASS (Live PG Test #2)** |
| **`SEC-P2A-02`** | `PUT /api/v1/field/timesheets` mengunci & memverifikasi kepemilikan `employee_id`, `company_id`, dan status `staged` (atau sudah terpasang pada timesheet yang sama) untuk setiap `entries[].mediaId`, lalu mentransisikan ke `attached`. | **PASS (Live PG Test #5)** |
| **`SEC-P2A-03`** | `POST /api/v1/field/auth/logout` mencabut sesi berdasarkan Bearer token **dan** berdasarkan `refresh_hash` dari cookie `sidandi_field_rt` (`destroyFieldSessionByRefreshToken`), sehingga logout saat access token kedaluwarsa tetap membatalkan sesi di DB. | **PASS (Unit HTTP + Live PG Test #1)** |
| **`SEC-P2A-04`** | `rotateFieldRefreshSession` memvalidasi `X-Device-Id` terhadap `sessions.device_id`; ketidakcocokan atau header hilang saat sesi terikat device ditolak `401 UNAUTHORIZED` generik tanpa membocorkan info sesi. | **PASS (Unit HTTP + Live PG Test #1)** |
| **`SEC-P2A-05`** | `processAttendanceEvent` (termasuk setelah overnight `work_date` inheritance) dan `processTimesheetUpsert` memvalidasi `work_date` dalam `project_assignments.start_date .. end_date` (`422 ASSIGNMENT_OUT_OF_RANGE`). | **PASS (Live PG Test #4)** |
| **Access Token TTL (`D-1`)** | Default `FIELD_ACCESS_TTL_MINUTES` diselaraskan dari `60` menit â†’ **`30` menit** sesuai target spesifikasi `D-1` (short-lived in-memory access token; dapat dikonfigurasi via env `FIELD_ACCESS_TTL_MINUTES`). | **PASS** |

---

## 6. Live PostgreSQL Test Evidence (`tests/field-live-pg.test.mjs`)

Seluruh **6/6 skenario Live PostgreSQL** terhadap `preview-server.mjs` + Supabase Development **PASS**:
1. **Auth Refresh + Device Binding (`SEC-P2A-04`) + Cookie-only Logout (`SEC-P2A-03`)** â€” PASS.
2. **POST `/assignments` + `SEC-P2A-01` (403 `PROJECT_COMPANY_MISMATCH`) + GET `/me` + GET `/assignments` (isolasi tenant PHL vs NKP)** â€” PASS.
3. **Media Reserve-First (`staged`), Penolakan MIME non-JPEG/WebP, Retrieval Owner (`200`) & Cross-Tenant Denied (`403`)** â€” PASS.
4. **Attendance Check-in + Media Attach (`staged` â†’ `attached`), Duplicate Check-in (`409 DUPLICATE_ATTENDANCE`), Overnight Check-out (mewarisi `work_date` check-in WITA), & Out-of-Range (`422 ASSIGNMENT_OUT_OF_RANGE`)** â€” PASS.
5. **Timesheet Upsert + Media Hijack Denied (`403`, `SEC-P2A-02`) + Backdate >30 hari Denied (`422 BACKDATE_LIMIT_EXCEEDED`, `UD-03`) + Submit Batch + Review Batch (`UD-02`: Operator Komputer `403`, Self-Approval `403`, SE approve TA `200`, PIC Kantor approve SE `200`)** â€” PASS.
6. **Sync Batch Idempotency (`applied` â†’ `duplicate` â†’ cross-user `409 IDEMPOTENCY_CONFLICT` tanpa leak `targetEntityId`) + GET `/summary`** â€” PASS.

---

## 7. Cleanup Verification (Post-Test Supabase Development)

Pemeriksaan pasca-eksekusi seluruh test suite (via read-only audit script) membuktikan:
- **Seluruh 7 tabel Field:** `project_assignments: 0`, `field_media: 0`, `attendances: 0`, `timesheets: 0`, `timesheet_entries: 0`, `approvals: 0`, `sync_logs: 0`.
- **Data existing 100% utuh:** `employees: 3`, `projects: 5`, `accounts: 5`, `companies: 2`.
- **Privilege & RLS:** `0` grants untuk `anon`/`authenticated`, `14/14 PASS_42501`, `RLS_ALL_TRUE: true`.

---

## 8. Regression Test, Build & Lint Results

| Kategori | PASS | FAIL | SKIP | BLOCKED | Keterangan |
| --- | :---: | :---: | :---: | :---: | --- |
| Live PostgreSQL Integration Suite (`tests/field-live-pg.test.mjs`) | **6** | 0 | 0 | 0 | Real HTTP + Supabase Development + cleanup terverifikasi. |
| Field API Unit & HTTP Security Suite (`tests/field-api.test.mjs`) | **8** | 0 | 0 | 0 | Termasuk regresi `SEC-P2A-03` & `SEC-P2A-04`. |
| Static Schema Guard (`tests/field-schema.test.mjs`, `009` & `010`) | **8** | 0 | 0 | 0 | Terpisah dari Web regression. |
| Existing SiDANDI Web Regression Suites (19 suite) | **71** | 0 | 0 | 0 | 0 regresi pada SiDANDI Web. |
| **Total `npm test`** | **93** | **0** | **0** | **0** | **93 / 93 PASS (24 suite)** |
| Production Build (`npm run build`: `tsc -b && vite build`) | **1** | 0 | 0 | 0 | PASS dalam `511 ms`. |
| ESLint (`npm run lint`) | â€” | â€” | â€” | â€” | **0 error/warning baru** pada file Phase 2A. Technical debt baseline existing (di luar cakupan Phase 2A): 2 error (`src/components/FloatingMenu.tsx:10`, `src/components/PostLoginTransition.tsx:25`) + 57 warning `react-hooks/set-state-in-effect` (sama persis dengan baseline `37409f0`). |

---

## 9. Remaining Risks

1. **Legacy Boot Auto-Cross-Join di `preview-server.mjs:124-128`:** Saat `preview-server.mjs` boot, `ensureMultiCompanyTables()` menjalankan `INSERT INTO account_companies SELECT a.username, c.id, a.role FROM accounts CROSS JOIN companies ON CONFLICT DO NOTHING`. Untuk akun single-company baru di produksi (mis. Admin khusus PHL), query boot legacy tersebut dapat secara otomatis menambahkan akses ke NKP saat server restart. Disarankan untuk ditangani secara eksplisit pada **Phase 2B** (atau hardening terpisah) dengan persetujuan Owner.
2. **Keputusan `DEP-P2B-01`:** Belum ada kolom khusus peran operasional lapangan pada `project_assignments` (dibahas di Â§10).
3. **Keputusan `UD-01`:** Partial approval vs all-or-nothing batch tetap terbuka untuk **Phase 7**.

---

## 10. Role Representation Design Options (`DEP-P2B-01` â€” Analysis Only)

Perbandingan dua opsi untuk merepresentasikan peran operasional lapangan (**Supervisor Engineer**, **Operator Komputer**, **Tenaga Ahli**):

| Aspek | Opsi A: Gunakan `employees.jabatan` (Tanpa Migration Baru) | Opsi B: Tambah kolom `field_role` pada `project_assignments` (Migration 011) |
| --- | --- | --- |
| **Multi-Project Assignment** | Kurang fleksibel: 1 pegawai hanya punya 1 `jabatan` global, sehingga tidak bisa menjadi `Operator Komputer` di Proyek A sekaligus `Tenaga Ahli` di Proyek B. | Sangat fleksibel: peran lapangan melekat per penugasan proyek (`project_assignments`), mendukung multi-proyek dengan peran berbeda. |
| **Supervisor Engineer (SE)** | Ditentukan oleh relasi `project_assignments.supervisor_username` (sudah akurat per proyek). | Tetap ditentukan oleh `supervisor_username` + label eksplisit `field_role = 'supervisor_engineer'` untuk kejelasan UI & pelaporan. |
| **Operator Komputer** | Bergantung pada pencocokan string `employees.jabatan` (rawan typo seperti `"Op. Komputer"` vs `"Operator Komputer"`). | Terkontrol lewat CHECK constraint enum (`'supervisor_engineer'`, `'field_operator'`, `'field_engineer'`), kebal typo. |
| **Tenaga Ahli** | Default jika bukan SE dan bukan Operator Komputer. | Eksplisit `'field_engineer'` (default). |
| **Authorization & Approval `UD-02`** | Final approval tetap aman karena mengandalkan `supervisor_username` & `account_companies` (`admin`), bukan teks jabatan. Namun hak baca tim oleh Operator Komputer bergantung pada konsistensi teks `jabatan`. | Baik hak baca tim Operator Komputer maupun tampilan UI approval 100% deterministik berbasis enum + relasi DB. |
| **Data Existing & Migrasi** | 0 migrasi, 0 perubahan schema. | Memerlukan 1 migrasi non-destruktif kecil (`011`: `ADD COLUMN field_role VARCHAR(32) NOT NULL DEFAULT 'field_engineer' CHECK (...)`), aman karena `project_assignments` masih `0` baris. |

**Rekomendasi Teknis (Menunggu Keputusan Owner):** **Opsi B** (`field_role` enum pada `project_assignments` via Migration 011) paling aman dan tahan typo sebelum data `project_assignments` mulai terisi di Phase 2B. **Tidak ada implementasi maupun Migration 011 yang dibuat pada tahap ini.**

---

## 11. Final Readiness Decision

### **`READY FOR PHASE 2B REVIEW`**

Seluruh temuan **P0 (`BLK-P2A-01..05`)** dan **P1 (`SEC-P2A-01..05`)** telah diselesaikan, seluruh endpoint `/api/v1/field/*` telah lolos **Live PostgreSQL Integration Tests** terhadap Supabase Development, **93/93 automated tests** (termasuk 71 regresi SiDANDI Web) lulus, `npm run build` lulus, dan data pengujian telah dibersihkan 100% dengan data existing utuh.

Berhenti di sini dan menunggu evaluasi Owner (termasuk keputusan `DEP-P2B-01` dan persetujuan commit/push Phase 2A Corrective Pass) sebelum memulai Phase 2B.
