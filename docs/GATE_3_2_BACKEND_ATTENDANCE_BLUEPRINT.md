# SiDANDI Attendance — Gate 3.2 Backend Attendance Blueprint (Revised)
## Backend Attendance Contract, Workflow, Tenant Isolation & RBAC

---

## Document Control & Classification Legend

| Field | Value |
|---|---|
| **Document Path** | `docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md` |
| **Supersedes** | `docs/ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md` (Pra-revisi independent review) |
| **Phase / Gate** | Phase 3+ / Gate 3.2 — Backend Attendance Contract, Workflow & RBAC |
| **Authoring Mode** | `STRICT READ-ONLY — Blueprint Revision Only` |
| **Implementation Authorization** | **BELUM DIOTORISASI** (Menunggu independent review ulang & persetujuan eksplisit Owner) |
| **Active Render Environment** | **DEVELOPMENT** (`https://sidandi-z8dm.onrender.com`) — *bukan Production* (`VERIFIED`) |
| **Active Supabase Environment** | **DEVELOPMENT** (Migration `012_attendance_contract_v2.sql` diterapkan `2026-12-08T08:00:53.703Z`) (`VERIFIED`) |
| **Production Status** | **BELUM AKTIF** (Target rencana pertengahan Januari 2027) (`VERIFIED`) |
| **Revision Timestamp** | `2026-12-08 15:45 +07:00` (Revisi A–G) · `2026-12-08 16:45 +07:00` (Revisi Final A–D) · `2026-12-08 17:45 +07:00` (Final Reconciliation A) · `2026-12-08 18:00 +07:00` (Final Reconciliation B) · `2026-12-08 18:05 +07:00` (Final Reconciliation C) · `2026-12-08 18:10 +07:00` (**Final Reconciliation D — Hardening Anti-Celah Fatal**) |

### Status Tag Legend (Wajib pada setiap klaim teknis)

- **`VERIFIED`** — Dibuktikan melalui source code, migration, schema, konfigurasi, atau test yang benar-benar diperiksa.
- **`RECOMMENDED`** — Rancangan teknis yang disarankan untuk Gate 3.2, belum diimplementasikan (bukan fakta implementasi).
- **`NOT VERIFIED`** — Belum tersedia bukti yang memadai pada repository/lingkungan saat ini.
- **`BLOCKED`** — Tidak dapat dilanjutkan sampai prasyarat teknis atau otorisasi terpenuhi.
- **`LOCKED`** — Keputusan Owner sudah final untuk scope yang ditentukan.
- **`OPEN`** (`OPEN OWNER DECISION`) — Hanya untuk keputusan Owner yang memang belum diputuskan.

---

## 1. Executive Summary

Dokumen ini adalah **revisi menyeluruh** Blueprint Arsitektur dan Eksekusi **Gate 3.2 (Backend Attendance Contract, Workflow & RBAC)** untuk SiDANDI berdasarkan hasil *independent review* atas `docs/ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md` (`VERIFIED`).

Gate 3.2 bertujuan menegakkan seluruh kontrak bisnis absensi, pemisahan kewenangan (RBAC), siklus review & reopen, validasi pairing server-side, idempotensi offline sync, audit trail, isolasi tenant, dan metrik dasbor di atas skema **Migration 012** (`db/012_attendance_contract_v2.sql`) tanpa memerlukan Migration 013 (`VERIFIED`).

### Ringkasan Prinsip & Hasil Revisi A–G

1. **Filosofi Terkunci Owner:** *Digital-first, not digital-only*. Jalur online digital non-biometric (`recorded_direct`), offline sync (`offline_fallback` → `pending`), traditional direct authority Supervisor/Admin-HR (`recorded_by_authority`), dan traditional Operator Komputer (`operator_proposal` → `pending`) seluruhnya ditegakkan otoritatif di server tanpa klaim biometrik palsu (`VERIFIED`).
2. **Revisi A (Offline Review = Supervisor Only):** Seluruh absensi offline sync **hanya** boleh direview oleh **Supervisor** pada project/assignment terkait. Admin/HR **dilarang** menyetujui/menolak atau mengambil alih review offline attendance — tanpa jalur fallback (`RECOMMENDED` mengikuti keputusan terkunci Owner). Kewenangan review untuk **`operator_proposal`** tidak diasumsikan otomatis dan ditandai **`OPEN OWNER DECISION`** (`OOD-3.2-1`).
3. **Revisi B + Temuan A & B (Global `dev`, Membership Provenance & Environment):** Global `dev` **dilarang** menjadi mekanisme bypass isolasi tenant dan **tidak boleh menciptakan, menyimpulkan, atau memperluas membership tenant**. Inspeksi membuktikan ada tiga sumber ekspansi tenant untuk `dev` (`tenantIsolation.mjs:38-44`, `tenantIsolation.mjs:121-130`, `security.mjs:65-66`) serta cross-join historis `005_multi_company.sql:27-32` pada tabel `account_companies` yang tidak memiliki kolom provenance (`VERIFIED`). Oleh karena itu, setiap baris `account_companies` yang provenance-nya belum dapat dibuktikan wajib dianggap **`unverified_historical`** tanpa *implicit promotion* (`role = 'admin'`/`'user'` bukan bukti). **Konsekuensi operasional fail-closed:** Admin/HR yang hanya memiliki membership tidak terverifikasi **tidak memperoleh tenant authority** (dan active JIT elevation tidak dapat memperbaiki membership dasar yang tidak terverifikasi), sehingga fungsi Admin/HR yang memerlukan tenant authority belum dapat digunakan melalui membership tersebut hingga **`OOD-3.2-4`** selesai. Supervisor/Operator tetap bekerja melalui active `project_assignments` tanpa bergantung pada `account_companies` (`LOCKED`). Blueprint ini mendefinisikan *target contract* saja (`NOT VERIFIED` pada runtime saat ini). Environment ditetapkan lewat **truth table dua-kunci** (`SIDANDI_ENV` + `NODE_ENV`) tanpa fallback; environment **tidak pernah** menjadi input otorisasi tenant (`RECOMMENDED`).
4. **Revisi C + Temuan C (Server-side Pairing Validation):** Referensi `pairedCheckInId` dari client tidak pernah dipercaya langsung. Seluruh scope (`ci.id`, `company_id`, `employee_id`, `assignment_id`, `pa.project_id`, `attendance_type = 'check_in'`) menjadi **predicate query sebelum row lock** `FOR UPDATE OF ci`; pemeriksaan *already-paired* dijalankan sebagai statement terpisah **setelah** lock diperoleh dan dilindungi unique index `attendances_paired_check_in_uidx` (`RECOMMENDED`, nama kolom/index `VERIFIED` di `db/009_field_core.sql`).
5. **Revisi D + Temuan D (Isolasi E2E Testing):** Rekomendasi utama adalah **dedicated PostgreSQL test database** via `TEST_DATABASE_URL` tanpa fallback ke `DATABASE_URL`. **Ephemeral schema dinyatakan tidak kompatibel/tidak terverifikasi** karena migration 009/011/012 mengandung referensi `public.` hard-coded dan lookup `pg_constraint` tanpa schema (`VERIFIED`). Ditemukan pula `tests/field-live-pg.test.mjs` yang sudah menulis ke Supabase DEVELOPMENT dan ikut glob `npm test` (`VERIFIED`). Status **`E2E LIVE-DB = BLOCKED`**.
6. **Revisi E (Append-only `approvals`):** Memisahkan secara eksplisit antara *application-level append-only* (`VERIFIED` di `server/**`), ketiadaan *DB-enforced immutability trigger* pada `approvals` (`VERIFIED` berbeda dari `dev_audit_logs`), privilege DB role (`NOT VERIFIED` detail role runtime), dan rekomendasi trigger DB untuk fase berikutnya (`RECOMMENDED` / `OPEN OWNER DECISION`).
7. **Revisi F + OOD-3.2-2 (`LOCKED` Option A) & Correction Concurrency (`LOCKED REQUIREMENT`):** Koreksi/resubmit Gate 3.2 dibatasi ketat pada **`clientTimestamp`** dan **`sourceReference`** saja; perubahan `clientTimestamp` yang mengubah `work_date` wajib ditolak **`422 WORK_DATE_CHANGE_NOT_ALLOWED`**; koreksi identitas & lintas tanggal di luar scope Gate 3.2 (void + recreate ditunda ke fase mendatang). Koreksi timestamp wajib mengunci target attendance **dan paired attendance terkait** dalam satu transaksi dengan deterministic lock order (`check_in` → `check_out`) serta post-lock revalidation (`LOCKED`).
8. **Revisi G + Dashboard Supervisor/Operator Scope (`LOCKED`):** Field lama `checkIns` & `checkOuts` dipertahankan sebagai total mentah v1 tanpa mengubah maknanya secara diam-diam dan tanpa melabeli data lama sebagai `recognized`; metrik baru `attendanceBreakdown` memisahkan secara eksplisit `recognized`, `pending`, `rejected`, `legacy` (`legacy_recorded`), dan 7 kunci `byReviewStatus`. Otorisasi Supervisor/Operator untuk dashboard & attendance ditentukan oleh active `project_assignments` yang terikat pada `project_id`, `company_id`, dan `field_role`/`supervisor_username` — tanpa mensyaratkan tambahan `account_companies` membership (`LOCKED`).
9. **Revisi Final & Final Reconciliation:** Empat temuan independent review terakhir beserta rekonsiliasi keputusan Owner (`OOD-3.2-2` `LOCKED`, Dashboard Supervisor/Operator Scope `LOCKED`, Correction Concurrency `LOCKED`, dan fail-closed Membership Provenance) ditangani secara menyeluruh dengan cross-section consistency review (Lampiran A) dan self-assessment jujur (Lampiran B). Implementation Authorization tetap **`NOT AUTHORIZED`**.

### Keputusan Owner yang Tetap Terkunci (`LOCKED`)

- Online digital non-biometric: `attendance_method = 'digital_non_biometric'`, `attendance_source = 'field_pwa_online'`, `verification_level = 'authenticated_session'`, `review_status = 'recorded_direct'` (tanpa review rutin, tanpa foto wajib, GPS advisory).
- Offline sync: `attendance_method = 'offline_fallback'`, `attendance_source = 'field_pwa_offline_sync'`, `verification_level = 'authenticated_session'`, `review_status = 'pending'`, **wajib review Supervisor proyek saja**.
- Traditional Supervisor: `attendance_method = 'traditional'`, `attendance_source = 'supervisor_entry'`, `verification_level = 'manual_recorded'`, `review_status = 'recorded_by_authority'`.
- Traditional Admin/HR: `attendance_method = 'traditional'`, `attendance_source = 'admin_reconciliation'`, `verification_level = 'manual_recorded'`, `review_status = 'recorded_by_authority'`.
- Traditional Operator Komputer: `attendance_method = 'traditional'`, `attendance_source = 'operator_proposal'`, `verification_level = 'manual_recorded'`, `review_status = 'pending'`; hanya mengajukan proposal dan memperbaiki/resubmit proposal miliknya yang `rejected`.
- Dual self-approval guard (`403 SELF_APPROVAL_FORBIDDEN`) berlaku pada **review approve/reject saja**; tidak memblokir `review_reopen`.
- `review_reopen` hanya untuk **Admin/HR tenant** pada status final (`approved`/`rejected`) → `pending` dengan alasan wajib.
- Admin/HR `data_correction` hanya boleh di dalam **active `review_reopen` cycle** (dilarang langsung mengoreksi `recorded_by_authority`, termasuk miliknya sendiri).
- Supervisor `data_correction` boleh pada `recorded_by_authority` dalam project scope (**OOD-3 = BOTH**: `supervisor_username` ATAU active `field_role = 'supervisor_engineer'` pada `project_id` dan `company_id` yang sama).
- **`OOD-3.2-2` (`LOCKED` — Option A):** Gate 3.2 hanya mengizinkan koreksi `clientTimestamp` dan `sourceReference`. Perubahan `clientTimestamp` yang menggeser `work_date` wajib ditolak **`422 WORK_DATE_CHANGE_NOT_ALLOWED`**. Identity correction dan cross-date correction berada di luar scope Gate 3.2; mekanisme *void + recreate* dapat dirancang terpisah pada fase mendatang.
- **Dashboard Supervisor/Operator Scope (`LOCKED`):** Otorisasi Supervisor dan Operator untuk dashboard serta attendance berasal dari active `project_assignments` yang terikat pada `project_id`, `company_id` attendance, dan `field_role`/`supervisor_username` yang sesuai — tanpa memerlukan tambahan `account_companies` membership. Admin/HR tetap menggunakan tenant authority berbasis verified explicit membership dan active JIT elevation.
- **Correction Concurrency Protection (`LOCKED REQUIREMENT`):** Koreksi timestamp wajib mengunci target attendance dan paired attendance terkait dalam satu transaksi dengan deterministic lock order (`check_in` → `check_out`), melakukan re-read & revalidation pasca-lock (urutan timestamp, batas ≤ 18 jam, `work_date` tidak berubah), dan melakukan atomic rollback bila gagal. Mock test tidak membuktikan concurrency safety; bukti race condition membutuhkan isolated database E2E.
- `recorded_direct` dan `legacy_recorded` di luar cakupan correction/reopen Gate 3.2.
- `supervisor_verified` dikecualikan (D1); `legacy_recorded` terpisah dari metrik recognized (D3); konflik unique pairing tetap `409 DUPLICATE_ATTENDANCE` (OOD-4); `approvals.change_payload` hanya diisi pada `action = 'revised'`.

---

## 2. Repository Baseline

Hasil inspeksi langsung pada kedua repository (`VERIFIED`):

| Repository | Path Lokal | Branch | Active `HEAD` Commit SHA | Working Tree Aktual |
|---|---|---|---|---|
| **SiDANDI (Main)** | `D:\DANDI2\SiDANDI` | `main` | `681dab7fe84a14237332a2e2c62a45bd69155d38` | `M tests/field-schema.test.mjs`, `?? db/012_attendance_contract_v2.sql`, `?? docs/FACE_RECOGNITION_ATTENDANCE_BLUEPRINT.md`, `?? docs/ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md`, `?? docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md` |
| **SiDANDI-Field (PWA)** | `D:\DANDI2\SiDANDI-Field` | `main` | `bac40a059531d593ac8ef1399e5c137b0c7cefdb` | Clean (tidak diubah selama revisi blueprint) |

### Baseline Schema Database DEVELOPMENT (`VERIFIED`)

Diverifikasi pada Supabase DEVELOPMENT (`current_database() = postgres`, `current_schema() = public`, `search_path = "$user", public, extensions`, `DATABASE_SSL = verify-full`):
- `schema_migrations`: `12` baris (`001_phase1.sql` s/d `012_attendance_contract_v2.sql`, diterapkan `2026-12-08T08:00:53.703Z`).
- `attendances`: `32` kolom, `18` constraints, `9` indexes, `0` baris.
- `approvals`: `10` kolom (termasuk `change_payload jsonb NULL`), `6` constraints, `2` indexes, `0` baris.
- `sync_logs`: `10` kolom, `3` constraints, `2` indexes (`client_event_id` PK).
- `project_assignments`: `15` kolom (`field_role IN ('supervisor_engineer','operator_komputer','tenaga_ahli')`, `supervisor_username`, unique `(id, company_id, employee_id)`).
- `accounts`: `8` kolom (`username` PK, `role`, `employee_id`).

### Baseline Regression Gate 3.1 (`VERIFIED`)

- **SiDANDI (Main):** `71/71` tests PASS pada eksekusi **8 file test terpilih** (10 suites) di Gate 3.1 — **bukan** seluruh glob `npm test` (`package.json:10` mencakup 22 file, termasuk `tests/field-live-pg.test.mjs` yang menulis ke Supabase DEVELOPMENT, lihat Bagian 13.1); `npm run build` PASS; ESLint `tests/field-schema.test.mjs` 0 error (`VERIFIED` dari catatan Gate 3.1).
- **SiDANDI-Field (PWA):** `39/39` unit tests PASS, `typecheck` 0 error, `lint` 0 error, `build` PASS.

---

## 3. Verified Current Architecture

### 3.1 Peta Komponen & File Aktual (`VERIFIED`)

```mermaid
flowchart TD
    PWA["SiDANDI-Field PWA (/field/*)"] --> Server["preview-server.mjs:2143,2244"]
    Web["SiDANDI Web Admin"] --> Server
    Server --> Field["server/routes/field.mjs (2,245 baris)"]
    Field --> Logic["server/fieldLogic.mjs (292 baris)"]
    Field --> Tenant["server/tenantIsolation.mjs (162 baris)"]
    Field --> Sec["server/security.mjs"]
    Field --> PG["Supabase DEVELOPMENT PostgreSQL (db/connect.mjs)"]
    Field --> R2["Cloudflare R2 (Field/<company>/...)"]
```

### 3.2 Temuan Audit Kode Aktual yang Menjadi Dasar Revisi (`VERIFIED`)

| Area | File & Baris Aktual | Kondisi Aktual (`VERIFIED`) | Dampak Terhadap Gate 3.2 |
|---|---|---|---|
| **Routing & Wiring** | `preview-server.mjs:2143, 2244`, `server/routes/field.mjs:1-2245` | `createFieldRoutes()` menyuntikkan `getDbPool`, `requireIdentity`, `resolveRequestCompanyContext`, `sendJson`, `readRawBody`. | Ekstraksi sub-router `server/routes/fieldAttendance.mjs` + pure engine `server/attendanceContract.mjs` (`RECOMMENDED`) agar `field.mjs` tidak membengkak. |
| **Role & Context Loader** | `server/routes/field.mjs:103-179` (`loadUserFieldContext`) | Memuat `supervisedProjectIds` hanya dari `supervisor_username`; memuat `activeFieldRoles` dari `employee_id`; men-set `isDev = identity.role === 'dev'` dan `isOfficeAdmin = isDev \|\| adminCompanyIds.length > 0`. | Gap 1: Belum memuat pasangan `(project_id, company_id)` untuk `supervisor_engineer` (OOD-3). Gap 2: `isDev` menyebabkan bypass tenant (`L1710`, `L2166`). |
| **Tenant Bypass oleh `dev`** | `server/routes/field.mjs:1710, 2166` & `server/tenantIsolation.mjs:113, 121-130` | `GET /attendances` (`L1710`) dan `GET /summary` (`L2166`) melompati filter tenant dengan `if (!userCtx.isDev)`. `tenantIsolation.mjs:113` memakai default `process.env.NODE_ENV \|\| 'development'` (**fail-open**). `render.yaml:11-31` tidak mendeklarasikan `NODE_ENV` atau `SIDANDI_ENV`. | **Kritis (Revisi B):** Gate 3.2 wajib menghapus bypass `isDev` di seluruh jalur attendance & summary. |
| **Membership Provenance (Temuan A)** | `server/tenantIsolation.mjs:38-44, 121-130`, `preview-server.mjs:117-223`, `server/security.mjs:63-78`, `server/routes/field.mjs:124-133` | Tiga sumber ekspansi tenant untuk global `dev`: (1) boot INSERT persisten `account_companies(..., 'dev')` × semua company aktif; (2) baris sintetis in-memory `resolveEffectiveMembershipRows()`; (3) `computeEffectiveCompanyRole()` memaksa `effectiveRole='dev'`. Hasilnya `accessibleCompanyIds` (`preview-server.mjs:220`) dan `adminCompanyIds` (`field.mjs:130` menghitung `admin` **atau `dev`**) memuat seluruh tenant. | Menghapus `if (!userCtx.isDev)` saja **tidak cukup**; attendance & dashboard wajib memakai `resolveAttendanceTenantScope()` (Bagian 5.3). |
| **Migration 005 Cross-Join (Temuan A)** | `db/005_multi_company.sql:27-32` | Saat diterapkan (`2026-12-06 10:04:58 UTC`), seluruh akun eksisting di-*cross join* ke seluruh company dengan role globalnya (`dev`/`admin`/`user`). Tabel `account_companies` tidak memiliki kolom provenance (`db/005_multi_company.sql:18-24`). | Baris `admin`/`user` hasil 005 **tidak dapat dibedakan** dari grant eksplisit → provenance `NOT VERIFIED`; perlu rekonsiliasi membership pra-Production (`OOD-3.2-4`). |
| **Runtime `NODE_ENV` (Temuan B)** | `Dockerfile:93`, `db/connect.mjs:252` | Container men-set `ENV NODE_ENV=production`, sehingga Render **DEVELOPMENT** berjalan dengan `NODE_ENV=production`. `connect.mjs:252` memakai `NODE_ENV` untuk mewajibkan TLS `verify-full`. | `NODE_ENV` saja **bukan** penanda environment yang andal → resolver dua-kunci (Bagian 5.4). Mengubah `NODE_ENV` di Render berisiko melemahkan TLS (R-08). |
| **Project Scope & Tenant Binding** | `server/routes/field.mjs:1716-1720, 2175-2181` | `pa.project_id = any($n)` pada `GET /attendances` dan `GET /summary` tidak mengikat eksplisit `a.company_id = pa.company_id` dan tidak mencakup jalur `field_role = 'supervisor_engineer'`. | Wajib diikat eksplisit pada pasangan `(pa.project_id, a.company_id)` dari `project_assignments` aktif (`status = 'active'`) milik Supervisor (OOD-3 BOTH) / Operator tanpa mensyaratkan tambahan `account_companies` membership (`LOCKED`). |
| **Attendance Event Processing** | `server/routes/field.mjs:202-518` (`processAttendanceEvent`) | Hanya menyisipkan 19 kolom lama, masih mewajibkan `mediaId` atau `photoBypassReason` (`L253-259`), belum mengisi 11 kolom Migration 012. | Wajib diperbarui di Gate 3.2B agar foto opsional pada jalur online non-biometric dan seluruh 11 kolom Migration 012 terisi konsisten (`RECOMMENDED`). |
| **Explicit Pairing Validation** | `server/routes/field.mjs:376-424` | Cabang `explicitPairedCheckInId` hanya mengecek `id, employee_id, assignment_id, attendance_type='check_in'` dan `clientTsMs > checkInTs`. **Tidak** mengecek eksplisit `company_id`, `pa.project_id`, batas `<= 18 jam`, atau `FOR UPDATE` lock. | **Kritis (Revisi C):** Wajib divalidasi penuh secara atomik di server. |
| **Offline Batch Sync** | `server/routes/field.mjs:2094-2144` (`POST /sync/batch`) | Mengiterasi array `events` apa adanya tanpa pengelompokan/pengurutan kronologis dan tanpa flag `isOfflineSync = true`. | Wajib dikelompokkan per `(employeeId, assignmentId)` & diurutkan kronologis, dengan `isOfflineSync = true` dipaksa server (`RECOMMENDED`). |
| **Approvals Write Paths** | `server/routes/field.mjs:1936, 1942, 2054, 2070` | Hanya ada `INSERT INTO approvals`. 0 `UPDATE`/`DELETE` di `server/**`. | Application-level append-only `VERIFIED`, tetapi DB trigger belum ada (`VERIFIED` di `db/009_field_core.sql:211-224` vs `db/006_dev_console.sql:20-38`). |
| **Timesheet Review Logic** | `server/fieldLogic.mjs:185-223` (`evaluateTimesheetReviewAuth`) | Mengandung `if (reviewerGlobalRole === 'dev') return { allowed: true, via: 'dev' }` (`L203-205`). | Tidak diubah dalam Gate 3.2 agar 0 regresi timesheet; dicatat sebagai risiko residual di luar scope Gate 3.2 (Bagian 16). |
| **Test Harness** | `package.json:10` (`node --test tests/*.test.ts tests/*.test.mjs`), `tests/field-live-pg.test.mjs:1-3, 81-83, 97-118, 194-218` | Glob `npm test` **mencakup** `tests/field-live-pg.test.mjs` yang menulis ke Supabase DEVELOPMENT via `DATABASE_URL`, memakai tenant operasional `nkp`/`phl`, guard hanya `NODE_ENV !== 'production'`, dan cleanup menelan error (`.catch(() => {})`). Belum ada `TEST_DATABASE_URL`, dedicated test DB, atau schema test. | **Koreksi atas revisi sebelumnya** (yang menyebut `npm test` = 0 live write). E2E live-DB berstatus **`BLOCKED`** (Bagian 13). |

### 3.3 Arsitektur Target Gate 3.2 (`RECOMMENDED`)

| Modul | Status | Tanggung Jawab Utama |
|---|---|---|
| `server/attendanceContract.mjs` *(baru)* | `RECOMMENDED` | Pure business rules engine (0 DB I/O): environment resolver dua-kunci tanpa fallback (`resolveVerifiedRuntimeEnvironment`, Bagian 5.4), derivasi tenant scope tanpa input `dev`/environment (`deriveAttendanceTenantScope`, Bagian 5.3), normalisasi recording contract, RBAC matrix evaluasi (`evaluateAttendanceReviewAuth`, `evaluateAttendanceReopenAuth`, `evaluateAttendanceCorrectionAuth`, `evaluateTraditionalRecordAuth`), state machine transition validator, pairing rule validator, correction field whitelist validator, derived warning evaluator, summary breakdown mapper. |
| `server/routes/fieldAttendance.mjs` *(baru)* | `RECOMMENDED` | Sub-router HTTP & transaksi DB untuk seluruh endpoint attendance: `POST/GET /attendances`, `POST /attendances/traditional`, `POST /attendances/review`, `POST /attendances/reopen`, `POST /attendances/correct`, `POST /sync/batch`, dan helper agregasi attendance untuk `GET /summary`. |
| `server/routes/field.mjs` *(dimodifikasi minimal)* | `RECOMMENDED` | Memperluas `loadUserFieldContext()` dengan `supervisorEngineerScopes` (`{projectId, companyId}`), menghilangkan unconditional `isDev` bypass pada jalur attendance & summary, memastikan jalur attendance & summary **tidak** membaca `isDev`/`isOfficeAdmin`/`adminCompanyIds`/`accessibleCompanyIds` sebagai sumber otorisasi tenant (diganti `resolveAttendanceTenantScope()`), dan mendelegasikan route attendance ke `fieldAttendance.mjs`. Modul non-attendance tidak diubah (`OOD-3.2-4`). |

---

## 4. Attendance Recording & Payload Contract **[REVISI B — TARGET CONTRACT]**

> **Batas Klaim:** Bagian ini mendefinisikan **target contract** untuk Gate 3.2 (`RECOMMENDED` di atas skema Migration 012 yang `VERIFIED`). Implementasi aktual saat ini (`server/routes/field.mjs:202-518`) **belum** menegakkan seluruh perilaku di bawah.

### 4.0 Pemisahan Dimensi Klasifikasi (`VERIFIED` di `db/012_attendance_contract_v2.sql:39-96`)

Setiap dimensi klasifikasi memiliki kolom dan domain enum tersendiri pada skema Migration 012 dan **tidak boleh dicampuradukkan**:

| Kolom DB (`VERIFIED`) | Domain Enum Aktual (`db/012_attendance_contract_v2.sql`) | Sifat & Kewenangan |
|---|---|---|
| `attendance_method` | `'legacy_unknown'`, `'biometric'`, `'digital_non_biometric'`, `'offline_fallback'`, `'traditional'` | **100% Server-Authoritative** (diturunkan dari endpoint & konteks sync). |
| `attendance_source` | `'legacy_unknown'`, `'field_pwa_online'`, `'field_pwa_offline_sync'`, `'supervisor_entry'`, `'admin_reconciliation'`, `'operator_proposal'`, `'paper_sheet_import'` | **100% Server-Authoritative** (diturunkan dari endpoint, peran sah, & konteks sync; `'paper_sheet_import'` ditolak di Gate 3.2). |
| `verification_level` | `'legacy_unknown'`, `'authenticated_session'`, `'manual_recorded'`, `'biometric_verified'` *(D1: `'supervisor_verified'` dikecualikan)* | **100% Server-Authoritative** (client dilarang mengirim nilai apa pun). |
| `review_status` | `'legacy_recorded'`, `'recorded_direct'`, `'auto_verified'`, `'pending'`, `'approved'`, `'rejected'`, `'recorded_by_authority'` | **100% Server-Authoritative.** Catatan semantik: dalam Migration 012, `'recorded_direct'` dan `'recorded_by_authority'` adalah **disposisi pencatatan tanpa antrean review** yang disimpan pada kolom `review_status`, bukan keputusan review hasil approve/reject (`'pending'`/`'approved'`/`'rejected'`). Keduanya tidak pernah boleh dikirim client. |
| `recorded_by`, `reviewed_by`, `reviewed_at`, `server_received_at`, `revision_no`, `work_date` | Metadata audit & sistem | **100% Server-Authoritative** (diturunkan dari sesi auth, jam server, dan timezone assignment). |

### 4.1 Klasifikasi Perilaku Server terhadap Input Client (`RECOMMENDED`)

1. **A. Explicitly Rejected (`400 VALIDATION_ERROR` / `400 UNSUPPORTED_ATTENDANCE_SOURCE` / `400 IMMUTABLE_FIELD_FORBIDDEN`):**
   - **Nilai terlarang di luar kontrak / fase Gate 3.2:** `verification_level = 'supervisor_verified'` (D1, `400 VALIDATION_ERROR`), `attendance_source = 'paper_sheet_import'` (`400 UNSUPPORTED_ATTENDANCE_SOURCE`), atau nilai enum tidak valid.
   - **Spoofing field klasifikasi & otoritas pada endpoint perekaman (termasuk nilai enum yang valid di DB tetapi bukan wewenang client):** jika client mengirim `attendance_method`, `attendance_source`, `verification_level`, atau `review_status` (misalnya `review_status = 'approved'`, `'recorded_direct'`, `'recorded_by_authority'`, `'auto_verified'`, `verification_level = 'biometric_verified'`/`'manual_recorded'`, atau `attendance_source = 'supervisor_entry'`/`'admin_reconciliation'` pada `POST /api/v1/field/attendances` atau `POST /api/v1/field/sync/batch`) → **WAJIB DITOLAK (`400 VALIDATION_ERROR`)**. Nilai yang valid secara enum **tidak pernah** berarti boleh ditentukan oleh client.
   - **Mutasi field identitas pada correction/resubmit:** pengiriman `employeeId`, `assignmentId`, `companyId`, `attendanceType`, `pairedCheckInId`, `attendanceMethod`, `attendanceSource`, `verificationLevel`, `reviewStatus`, `recordedBy`, `clientEventId`, `id`, atau `revisionNo` pada `POST /api/v1/field/attendances/correct` → **WAJIB DITOLAK (`400 IMMUTABLE_FIELD_FORBIDDEN`)**.
2. **B. Server-Authoritative Fields (Tidak Pernah Dipercaya dari Client):**
   - `attendance_method`, `attendance_source`, `verification_level`, `review_status`, `recorded_by`, `server_received_at`, `revision_no`, `work_date`, `company_id`, `project_id`.
   - `employee_id`: pada self-recording (`POST /api/v1/field/attendances`, `POST /api/v1/field/sync/batch`) selalu diambil dari `userCtx.employeeId`; pada `/traditional` (`targetEmployeeId`) wajib cocok dengan `assignment_id` dan scope otoritas caller.
   - `assignment_id`: selalu diverifikasi eksistensi, status aktif, tenant, dan kecocokan employee di DB.
   - `paired_check_in_id`: bila dikirim client hanya diperlakukan sebagai kandidat referensi dan wajib lulus validasi atomik server-side (Bagian 8.3).
3. **C. Ignored / Overwritten Legacy & Server-Derived Metadata Fields:**
   - **Payload legacy tanpa dimensi v2** pada `POST /api/v1/field/attendances` tetap diterima dan dinormalisasi server menjadi `attendance_method = 'digital_non_biometric'`, `attendance_source = 'field_pwa_online'`, `verification_level = 'authenticated_session'`, `review_status = 'recorded_direct'` (`VERIFIED` kebutuhan kompatibilitas `SiDANDI-Field` `bac40a0`).
   - **Echo metadata server-derived** (`server_received_at`, `created_at`, `recorded_by`, `reviewed_by`, `reviewed_at`, `revision_no`) apabila ikut terkirim pada payload retry/legacy `POST /api/v1/field/attendances` atau `POST /api/v1/field/sync/batch`: **diabaikan dan ditimpa sepenuhnya oleh server** (tidak pernah mengubah hasil otoritatif server). Sebaliknya, pada `POST /api/v1/field/attendances/correct`, pengiriman `recordedBy`/`revisionNo` **ditolak (`400 IMMUTABLE_FIELD_FORBIDDEN`)** sesuai kontrak ketat koreksi.

### 4.2 Matriks Kontrak Jalur Perekaman (`VERIFIED` sesuai Keputusan Owner + `RECOMMENDED` pemetaan endpoint)

| Jalur Perekaman | Endpoint Kanonis (`VERIFIED` prefix `/api/v1/field/*`) | Aktor Sah | `attendance_method` | `attendance_source` | `verification_level` | `review_status` Awal | `recorded_by` | Baris `approvals` Awal | Foto / GPS |
|---|---|---|---|---|---|---|---|---|---|
| **Online Digital Non-Biometric** | `POST /api/v1/field/attendances` | Employee (assignment aktif miliknya) | `digital_non_biometric` | `field_pwa_online` | `authenticated_session` | `recorded_direct` | `caller.username` | **Tidak ada** | Foto opsional; GPS advisory |
| **Offline Sync** | `POST /api/v1/field/sync/batch` | Employee (assignment aktif miliknya) | `offline_fallback` | `field_pwa_offline_sync` | `authenticated_session` | `pending` | `caller.username` | `action = 'submitted'`, `revision_no = 1`, `change_payload = NULL` | Foto opsional; GPS advisory |
| **Traditional — Supervisor Direct** | `POST /api/v1/field/attendances/traditional` | Supervisor proyek (OOD-3 BOTH, `(project_id, company_id)` sama) | `traditional` | `supervisor_entry` | `manual_recorded` | `recorded_by_authority` | `caller.username` | **Tidak ada** *(jangan dipalsukan menjadi `submitted → approved`)* | Tidak wajib |
| **Traditional — Admin/HR Direct** | `POST /api/v1/field/attendances/traditional` | Admin/HR tenant (`verified_explicit` membership pada `company_id` sama) | `traditional` | `admin_reconciliation` | `manual_recorded` | `recorded_by_authority` | `caller.username` | **Tidak ada** *(jangan dipalsukan menjadi `submitted → approved`)* | Tidak wajib |
| **Traditional — Operator Proposal** | `POST /api/v1/field/attendances/traditional` | Operator Komputer (`field_role = 'operator_komputer'` pada `(project_id, company_id)` sama) | `traditional` | `operator_proposal` | `manual_recorded` | `pending` | `caller.username` | `action = 'submitted'`, `revision_no = 1`, `change_payload = NULL` | Tidak wajib |
| **Paper Sheet Import** *(ditunda)* | Belum tersedia di Gate 3.2 | Tidak diizinkan di jalur biasa | `traditional` | `paper_sheet_import` | `manual_recorded` | `pending` / sesuai fase impor | — | — | Ditolak `400 UNSUPPORTED_ATTENDANCE_SOURCE` di endpoint Gate 3.2 |
| **Legacy Records** *(read-only)* | Eksisting pra-Migration 012 | Sistem historis | `legacy_unknown` | `legacy_unknown` | `legacy_unknown` | `legacy_recorded` | `NULL` | — | Di luar scope mutasi Gate 3.2 |

> **Presedensi Peran Ganda & Larangan Self-Authority Recording pada `POST /api/v1/field/attendances/traditional` (`RECOMMENDED`):**
> - **Larangan Self-Authority Recording:** Supervisor (`supervisor_entry`), Admin/HR (`admin_reconciliation`), dan Operator Komputer (`operator_proposal`) **dilarang keras** mencatat absensi tradisional untuk dirinya sendiri (`targetEmployeeId === caller.employeeId`) → wajib ditolak eksplisit dengan **`403 SELF_APPROVAL_FORBIDDEN`**. Absensi untuk diri sendiri wajib melalui `POST /api/v1/field/attendances` (online) atau `POST /api/v1/field/sync/batch` (offline).
> - **Presedensi Peran Ganda:** Karena client dilarang mengirim `attendance_source`, apabila satu caller memiliki lebih dari satu peran sah pada `(project_id, company_id)` target (untuk `targetEmployeeId !== caller.employeeId`), `evaluateTraditionalRecordAuth()` menetapkan urutan presedensi deterministik: **`supervisor_entry` > `admin_reconciliation` > `operator_proposal`**.
> - **Batas Future Timestamp & Rentang Assignment (`VERIFIED` konstanta eksisting + `RECOMMENDED` perluasan):** Seluruh jalur perekaman (`/attendances`, `/sync/batch`, `/traditional`) dan koreksi (`/correct`) wajib menegakkan batas clock skew masa depan menggunakan konstanta **`FIELD_FUTURE_TIMESTAMP_SKEW_MS = 5 * 60 * 1000`** (5 menit, `VERIFIED` di `server/fieldLogic.mjs:9`, `server/routes/field.mjs:234-240` → **`422 FUTURE_TIMESTAMP_NOT_ALLOWED`**) serta validasi rentang tanggal aktif assignment (`isWorkDateWithinAssignmentRange(workDate, assignment.start_date, assignment.end_date)`, `VERIFIED` di `server/routes/field.mjs:427`).

### 4.3 Kontrak Payload per Endpoint (`RECOMMENDED`)

*(Catatan: path kanonis aktual di `server/routes/field.mjs:1664` adalah `/api/v1/field/attendances`; tidak ada endpoint `/attendances` di luar prefix `/api/v1/field/` — `VERIFIED`.)*

| Endpoint | Input Client yang Diizinkan | Ditentukan Otoritatif oleh Server | Ditolak Eksplisit (`400`) | Diabaikan / Ditimpa Server |
|---|---|---|---|---|
| **`POST /api/v1/field/attendances`** | `clientEventId`, `assignmentId`, `attendanceType`, `clientTimestamp`, `lat?`, `lng?`, `accuracyM?`, `gpsStatus?`, `mediaId?`, `photoBypassReason?`, `pairedCheckInId?` (kandidat), `deviceId?` | `attendance_method = 'digital_non_biometric'`, `attendance_source = 'field_pwa_online'`, `verification_level = 'authenticated_session'`, `review_status = 'recorded_direct'`, `employee_id`, `company_id`, `project_id`, `work_date`, `recorded_by`, `revision_no = 1`, `server_received_at` | Segala upaya mengirim `attendance_method`, `attendance_source`, `verification_level`, `review_status`, `company_id`, `employee_id` berbeda, `'supervisor_verified'`, `'paper_sheet_import'` | Payload legacy tanpa dimensi v2 dinormalisasi; echo metadata `server_received_at`, `created_at`, `recorded_by`, `reviewed_by`, `reviewed_at`, `revision_no` diabaikan & ditimpa |
| **`POST /api/v1/field/sync/batch`** | `events[1..50]` berisi item dengan field sama seperti `POST /api/v1/field/attendances` | Memaksa `isOfflineSync = true` → `attendance_method = 'offline_fallback'`, `attendance_source = 'field_pwa_offline_sync'`, `verification_level = 'authenticated_session'`, `review_status = 'pending'`, + `approvals.submitted` | Sama seperti `POST /api/v1/field/attendances` (termasuk spoofing `attendance_method = 'digital_non_biometric'` atau `review_status = 'recorded_direct'`) | Sama seperti `POST /api/v1/field/attendances` |
| **`POST /api/v1/field/attendances/traditional`** | `clientEventId`, `targetEmployeeId` *(wajib `!== caller.employeeId`)*, `assignmentId`, `attendanceType`, `clientTimestamp` *(≤ `server_now + FIELD_FUTURE_TIMESTAMP_SKEW_MS`, dalam rentang assignment)*, `sourceReference` *(wajib non-kosong)*, `pairedCheckInId?` (kandidat) | `traditional`, `manual_recorded`, `attendance_source` & `review_status` diturunkan dari peran sah caller dengan presedensi deterministik **`supervisor_entry` > `admin_reconciliation` > `operator_proposal`** (`supervisor_entry`/`admin_reconciliation` → `recorded_by_authority`; `operator_proposal` → `pending`), `company_id`, `project_id`, `work_date`, `recorded_by`, `revision_no = 1`; **wajib melewati idempotensi `sync_logs`** (`clientEventId`, `username`, `payloadHash`) sehingga retry jaringan mengembalikan `200 duplicate` tanpa memicu `23505` | Segala upaya client menentukan `attendance_method`/`attendance_source`/`verification_level`/`review_status`, `'paper_sheet_import'`, `'supervisor_verified'`, `sourceReference` kosong (`400`); `targetEmployeeId === caller.employeeId` → **`403 SELF_APPROVAL_FORBIDDEN`**; timestamp > `server_now + 5 menit` → **`422 FUTURE_TIMESTAMP_NOT_ALLOWED`** | Tidak ada fallback legacy (endpoint baru Gate 3.2; field tidak dikenal yang bukan metadata benign ditolak) |
| **`POST /api/v1/field/attendances/review`** *(single-item di Gate 3.2)* | `{ attendanceId, decision, reason? }` (`decision`: `'approved'` \| `'rejected'`, `reason` wajib jika `'rejected'`; **single-item saja di Gate 3.2**) | `review_status = decision`, `reviewed_by`, `reviewed_at`, `approvals` (`change_payload = NULL`) | Nilai `decision` selain `'approved'`/`'rejected'`, `reason` kosong saat `'rejected'`, payload batch, atau upaya menyisipkan `verification_level`/`clientTimestamp`/`sourceReference` | — |
| **`POST /api/v1/field/attendances/reopen`** | `attendanceId`, `reason` *(wajib non-kosong)* | `review_status = 'pending'`, `revision_no + 1`, reset `reviewed_* = NULL`, `approvals.revised` (`operation = 'review_reopen'`) | `reason` kosong, atau upaya mengubah field data attendance | — |
| **`POST /api/v1/field/attendances/correct`** *(mencakup `data_correction` & `operator_resubmit`)* | `attendanceId`, `mode` (`'data_correction'` \| `'operator_resubmit'`), `reason` *(wajib non-kosong)*, `expectedRevisionNo?` *(opsional; optimistic concurrency guard)*, dan minimal salah satu dari **`clientTimestamp`** *(≤ `server_now + FIELD_FUTURE_TIMESTAMP_SKEW_MS`, dalam rentang assignment)* / **`sourceReference`** | `revision_no + 1`, `approvals.revised` (`before`/`after`), dan untuk `operator_resubmit`: `review_status = 'pending'` + reset `reviewed_* = NULL` | Field identitas/integritas → `400 IMMUTABLE_FIELD_FORBIDDEN`; tanpa perubahan efektif → `400 NO_EFFECTIVE_CHANGE`; `expectedRevisionNo !== a.revision_no` pasca-lock → **`409 STALE_REVISION_CONFLICT`**; timestamp > `server_now + 5 menit` → **`422 FUTURE_TIMESTAMP_NOT_ALLOWED`**; perubahan tanggal → `422 WORK_DATE_CHANGE_NOT_ALLOWED` | Tidak ada (seluruh field di luar whitelist ditolak eksplisit) |

---

## 5. RBAC dan Authorization Matrix

### 5.1 Definisi Peran & Cakupan Otoritatif (`VERIFIED` sumber DB + `RECOMMENDED` penyempurnaan Gate 3.2)

Sumber peran otoritatif selalu berasal dari database (`accounts`, `account_companies`, `project_assignments`), **tidak pernah** dari `employees.jabatan` (`VERIFIED` di `server/routes/field.mjs:135-136`):

1. **Employee (Diri Sendiri):** `caller.employeeId === target.employee_id` **dan** terikat pada `project_assignments` milik employee tersebut serta `company_id` yang sama (`a.company_id = pa.company_id`; tidak mengandalkan `employee_id` sendirian sebagai pembatas tenant karena satu pegawai pada shared pool dapat ditugaskan lintas perusahaan via `employee_loans`).
2. **Supervisor Proyek (OOD-3 = BOTH — `LOCKED`):** Caller memenuhi **salah satu** kondisi berikut pada `project_assignments` aktif (`status = 'active'`) yang terikat pada `project_id` dan `company_id` yang sama dengan attendance:
   - `lower(pa.supervisor_username) === lower(caller.username)` pada `project_assignments` dengan `status = 'active'`, `pa.project_id = targetAssignment.project_id`, dan `pa.company_id = target.company_id`, **ATAU**
   - Caller memiliki baris `project_assignments` aktif (`status = 'active'`) dengan `pa.employee_id = caller.employeeId`, `pa.project_id = targetAssignment.project_id`, `pa.company_id = target.company_id`, dan `pa.field_role = 'supervisor_engineer'`.
   - *Tenant binding tanpa extra membership (`LOCKED`):* Otoritas Supervisor untuk attendance & dashboard berasal langsung dari `project_assignments` aktif yang terikat pada `(project_id, company_id)` — **tidak memerlukan** tambahan baris `account_companies`. Project assignment tidak pernah boleh melewati batas tenant (`company_id` wajib cocok). Status global `dev` tidak menambah scope apa pun.
3. **Operator Komputer Proyek (`LOCKED`):** Caller memiliki `project_assignments` aktif (`status = 'active'`) dengan `pa.employee_id = caller.employeeId`, `pa.project_id = targetAssignment.project_id`, `pa.company_id = target.company_id`, dan `pa.field_role = 'operator_komputer'`. Sama seperti Supervisor, otoritas Operator untuk attendance & dashboard **tidak memerlukan** tambahan `account_companies` membership, namun tetap terikat ketat pada `(project_id, company_id)` assignment.
4. **Admin/HR Tenant:** Caller memiliki **verified-provenance explicit membership** (`provenanceStatus = 'verified_explicit'`) pada `account_companies` untuk `target.company_id` (company aktif) dengan **raw** `role = 'admin'`, atau verified-provenance explicit membership `role = 'user'` yang memiliki JIT elevation sah (`role_elevation_requests.status = 'approved'`, `elevated_until > now()`) pada company yang sama. Evaluasi memakai raw role, **bukan** `effectiveRole`, karena `computeEffectiveCompanyRole()` memaksa `effectiveRole = 'dev'` untuk global dev (`server/security.mjs:65-66`, `VERIFIED`). Baris `role = 'dev'` dan setiap baris dengan provenance **`unverified_historical`** / **`NOT VERIFIED`** **tidak boleh** memberikan tenant authority; **active JIT elevation tidak dapat memperbaiki membership dasar yang provenance-nya tidak terverifikasi** (Bagian 5.3.3).
5. **Global `dev` Role (Revisi B + Temuan A — Diperketat):** Lihat Subbagian 5.3 & 5.4. Global `dev` **BUKAN** jalur bypass isolasi tenant dan **tidak dapat menciptakan, menyimpulkan, atau memperluas** membership maupun otoritas tenant. Akun `dev` hanya memperoleh akses sejauh ia memiliki grant eksplisit terverifikasi yang sama dengan akun non-`dev` (verified-provenance `account_companies` `admin`/`user` atau `project_assignments` aktif).
6. **Presedensi Peran Ganda pada `POST /api/v1/field/attendances/traditional` (`RECOMMENDED`):** Apabila satu caller memegang lebih dari satu peran sah pada `(project_id, company_id)` target (misalnya Supervisor proyek sekaligus Admin/HR tenant, atau Supervisor proyek sekaligus Operator Komputer), `evaluateTraditionalRecordAuth()` menetapkan `attendance_source` secara deterministik dengan urutan **`supervisor_entry` > `admin_reconciliation` > `operator_proposal`**.

### 5.2 Matriks Otorisasi Lengkap (`RECOMMENDED` selaras Revisi A, B, F & Keputusan Owner)

| Operasi / Endpoint | Employee (Self) | Operator Komputer (Project Scope) | Supervisor (OOD-3 BOTH, Project + Tenant Scope) | Admin/HR (Tenant Scope) | Global `dev` (Lihat 5.3) |
|---|---|---|---|---|---|
| **Online Self Check-In/Out** (`POST /attendances`) | **ALLOW** (assignment aktif milik sendiri) | **ALLOW** (hanya untuk diri sendiri) | **ALLOW** (hanya untuk diri sendiri) | **ALLOW** (hanya jika punya employee & assignment aktif sendiri) | Sama seperti role tenant/employee eksplisitnya; **NO cross-tenant bypass** |
| **Offline Sync** (`POST /sync/batch`) | **ALLOW** (assignment aktif milik sendiri → `pending`) | **ALLOW** (hanya untuk diri sendiri → `pending`) | **ALLOW** (hanya untuk diri sendiri → `pending`) | **ALLOW** (hanya untuk diri sendiri → `pending`) | Sama seperti role eksplisitnya; **NO cross-tenant bypass** |
| **Traditional Direct Record** (`POST /attendances/traditional`) | **DENY** (`403`) | **DENY** untuk direct authority (hanya `operator_proposal`, **NON-SELF**) | **ALLOW** (`supervisor_entry` → `recorded_by_authority`, project + tenant scope, **NON-SELF**: jika `targetEmployeeId === caller.employeeId` → **`403 SELF_APPROVAL_FORBIDDEN`**) | **ALLOW** (`admin_reconciliation` → `recorded_by_authority`, tenant scope, **NON-SELF**: jika self → **`403 SELF_APPROVAL_FORBIDDEN`**) | **DENY** kecuali memiliki role Supervisor/Admin eksplisit di tenant target (**NON-SELF**); **NO bypass** |
| **Traditional Operator Proposal** (`POST /attendances/traditional`) | **DENY** (`403`) | **ALLOW** (`operator_proposal` → `pending`, project + tenant scope, **NON-SELF**: jika `targetEmployeeId === caller.employeeId` → **`403 SELF_APPROVAL_FORBIDDEN`**) | Gunakan jalur `supervisor_entry` (**NON-SELF**) | Gunakan jalur `admin_reconciliation` (**NON-SELF**) | **DENY** kecuali memiliki assignment Operator eksplisit (**NON-SELF**) |
| **Review Offline Sync** (`POST /attendances/review`, `source = 'field_pwa_offline_sync'`) **[REVISI A]** | **DENY** (`403`) | **DENY** (`403`) | **ALLOW** (project + tenant scope, **NON-SELF**; jika self → `403 SELF_APPROVAL_FORBIDDEN`) | **DENY (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY`)** — *tanpa fallback/override* | **DENY (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY`)** — *NO bypass* |
| **Review Operator Proposal** (`POST /attendances/review`, `source = 'operator_proposal'`) **[REVISI A]** | **DENY** (`403`) | **DENY** (`403`) | **ALLOW** (project + tenant scope, **NON-SELF**) | **`OPEN OWNER DECISION` (`OOD-3.2-1`)** *(Default fail-closed: DENY sampai Owner memutuskan)* | **DENY** — *NO bypass* |
| **Review Reopen** (`POST /attendances/reopen`, status final `approved`/`rejected` → `pending`) | **DENY** (`403`) | **DENY** (`403`) | **DENY** (`403 REOPEN_ADMIN_ONLY`) | **ALLOW** (tenant scope, alasan wajib; self-approval guard review **tidak** memblokir reopen) | **DENY** lintas tenant; hanya boleh jika Admin eksplisit pada tenant target |
| **Data Correction — Direct `recorded_by_authority`** (`POST /attendances/correct`) **[REVISI F]** | **DENY** (`403`) | **DENY** (`403`) | **ALLOW** (project + tenant scope, field terbatas `clientTimestamp` & `sourceReference`) | **DENY (`403 ADMIN_CORRECTION_REQUIRES_REOPEN`)** *(termasuk atas catatan Admin/HR sendiri)* | **DENY** — *NO bypass* |
| **Data Correction — Active Reopen Cycle** (`POST /attendances/correct`, `review_status = 'pending'` + latest audit = `review_reopen`) **[REVISI F]** | **DENY** (`403`) | **DENY** (`403`) | **DENY** (`403`) *(Supervisor tidak melakukan koreksi siklus reopen Admin)* | **ALLOW** (tenant scope, field terbatas `clientTimestamp` & `sourceReference`, status tetap `pending`) | **DENY** lintas tenant; hanya jika Admin eksplisit pada tenant target |
| **Operator Resubmit Rejected Proposal** (`POST /attendances/correct` / resubmit mode) **[REVISI F]** | **DENY** (`403`) | **ALLOW** (hanya `operator_proposal` milik `recorded_by === caller.username` yang `rejected`, field terbatas `clientTimestamp` & `sourceReference`) | **DENY** (`403`) | **DENY** (`403`) | **DENY** — *NO bypass* |
| **Correction/Reopen atas `recorded_direct` / `legacy_recorded`** | **DENY** (`409/422`) | **DENY** (`409/422`) | **DENY** (`409/422`) | **DENY** (`409/422`) | **DENY** (`409/422`) |
| **Read Attendances & Dashboard Summary** (`GET /attendances`, `GET /summary`) **[REVISI B & G + Temuan A & B]** | **ALLOW** (record milik sendiri terikat `a.employee_id = caller.employeeId` + `a.company_id = pa.company_id` pada assignment miliknya) | **ALLOW** (active `project_assignments` `field_role='operator_komputer'` terikat `(project_id, company_id)`; **tanpa** syarat tambahan `account_companies`) | **ALLOW** (active `project_assignments` OOD-3 BOTH `supervisor_username` atau `field_role='supervisor_engineer'` terikat `(project_id, company_id)`; **tanpa** syarat tambahan `account_companies`) | **ALLOW** (seluruh record dalam `attendanceAdminCompanyIds` ber-provenance terverifikasi hasil `resolveAttendanceTenantScope()`; **bukan** `adminCompanyIds` lama) | **NO bypass**: diperlakukan identik dengan akun non-`dev` berdasarkan grant eksplisit terverifikasi; tenant hasil auto-expansion atau provenance `NOT VERIFIED` tidak dihitung |

### 5.3 Global `dev`, Membership Provenance & Tenant Isolation **[REVISI B + TEMUAN A FINAL]**

#### 5.3.1 Alur Aktual Pembentukan Membership & Tenant Scope (`VERIFIED`)

| # | Tahap | File & Baris | Perilaku Aktual | Dampak |
|---|---|---|---|---|
| 1 | Boot server | `preview-server.mjs:103-110` → `server/tenantIsolation.mjs:38-44` | `runEnsureMultiCompanyTables()` meng-INSERT **persisten** `account_companies (username, company_id, 'dev')` untuk setiap `accounts.role = 'dev'` × setiap company aktif (`ON CONFLICT DO NOTHING`). | Baris hasil auto-expansion tersimpan di tabel yang sama dengan membership eksplisit. |
| 2 | Migration 005 (sekali jalan) | `db/005_multi_company.sql:27-32` | Seluruh akun yang ada saat migration diterapkan di-*cross join* ke seluruh company dengan role globalnya (`dev`/`admin`/`user`). | Baris `admin`/`user` historis bisa merupakan hasil ekspansi, bukan grant eksplisit. |
| 3 | Tidak ada provenance | `db/005_multi_company.sql:18-24`, `server/tenantIsolation.mjs:28-34` | `account_companies` hanya memiliki `username`, `company_id`, `role`, `created_at`. | Asal baris (eksplisit vs ekspansi) **tidak dapat dibuktikan** dari skema. |
| 4 | Load membership per request | `preview-server.mjs:129-163` | File mode (`!dbPool`) → semua company dengan `globalRole` (L132-141). DB mode → SELECT `account_companies` (L145-152); error query → `rows = []` (L154-156); lalu `resolveEffectiveMembershipRows()`. | — |
| 5 | Ekspansi in-memory | `server/tenantIsolation.mjs:121-130` | Global `dev` ditambah baris sintetis `role: 'dev'` untuk setiap company aktif dari `listActiveCompanies()` (yang fallback ke `DEFAULT_COMPANIES` nkp/phl saat error/kosong, `preview-server.mjs:117-127`). | `dev` memperoleh tenant hanya karena tenant ada di daftar sistem. |
| 6 | Role efektif | `server/security.mjs:63-67` | Global `dev` → `effectiveRole = 'dev'` di setiap company, mengabaikan `baseRole`. | Raw role eksplisit tertutup oleh override. |
| 7 | Company context | `preview-server.mjs:202-223` | `accessibleCompanyIds = memberships.map(m => m.companyId)` (L220); `selectActiveCompanyMembership()` fallback ke `list[0]` bila header tidak cocok (`server/security.mjs`). | `accessibleCompanyIds` tercemar ekspansi. |
| 8 | Field context | `server/routes/field.mjs:124-133` | `adminCompanyIds` mencakup company dengan `effectiveRole` `admin` **atau `dev`** (L130); `isDev` (L132); `isOfficeAdmin = isDev \|\| adminCompanyIds.length > 0` (L133). | Global `dev` menjadi "admin" di semua tenant. |
| 9 | Test eksisting | `tests/tenant-isolation.test.mjs:61` | Mengunci perilaku "global DEV memperoleh akses ke seluruh perusahaan aktif sesuai desain" untuk modul umum. | Modul non-attendance tidak diubah di Gate 3.2 agar test ini tidak regresi; hardening di `OOD-3.2-4`. |

**Kesimpulan (`VERIFIED`):** untuk akun global `dev`, `accessibleCompanyIds` dan `adminCompanyIds` berisi seluruh tenant aktif melalui tiga sumber independen (baris persisten, baris sintetis, override `effectiveRole`). Menghapus `if (!userCtx.isDev)` di endpoint saja **tidak cukup** karena sumber data otorisasinya tetap tercemar.

#### 5.3.2 Empat Konsep yang Wajib Dipisahkan

| Konsep | Sumber Otoritatif | Memberi Akses Tenant pada Attendance/Dashboard? | Status |
|---|---|---|---|
| **Global development privilege** | `accounts.role = 'dev'` | **Tidak pernah.** Tidak menciptakan, menyimpulkan, atau memperluas membership. | `RECOMMENDED` |
| **Verified-provenance explicit membership** | Baris `account_companies` dengan `role IN ('admin','user')` pada company `is_active = true` **yang provenance grant eksplisitnya dapat diverifikasi** | Ya — prasyarat tenant scope jalur Admin/HR. | `RECOMMENDED` (mekanisme verifikasi runtime atas skema saat ini **`NOT VERIFIED`**, lihat 5.3.3) |
| **Unverified-provenance historical membership** | Baris `account_companies` (termasuk `role IN ('admin','user','dev')`) yang berasal dari cross-join Migration 005 (`005:27-32`) atau boot auto-expansion (`tenantIsolation.mjs:38-44`) dan tidak dapat dibuktikan sebagai grant eksplisit | **TIDAK BOLEH otomatis dijadikan dasar otorisasi** (fail-closed). | `VERIFIED` (celah skema) / `NOT VERIFIED` (isi data) |
| **Role/authority dalam tenant** | Raw `account_companies.role = 'admin'` (ber-provenance terverifikasi), atau `role = 'user'` (ber-provenance terverifikasi) + JIT elevation sah di `role_elevation_requests` untuk company yang sama | Otoritas Admin/HR **hanya** pada company tersebut. | `RECOMMENDED` |
| **Project/assignment scope (`LOCKED`)** | `project_assignments` aktif (`status = 'active'`, `supervisor_username` atau `field_role IN ('supervisor_engineer','operator_komputer')` atau `employee_id`) beserta `company_id`-nya | Scope Employee/Supervisor/Operator untuk attendance & dashboard, terikat `(project_id, company_id)` assignment; **tidak memerlukan** tambahan `account_companies` membership; composite FK `(assignment_id, company_id, employee_id)` → `project_assignments (id, company_id, employee_id)` (`db/009_field_core.sql:133-134`, `VERIFIED`). | `LOCKED` / `VERIFIED` (FK) |

#### 5.3.3 Rancangan Resolver Tenant Khusus Attendance & Strategi Fail-Closed Provenance (`RECOMMENDED` / `NOT VERIFIED`)

**Fakta Skema & Batasan Penting (`VERIFIED`):**
- Tabel `account_companies` (`db/005_multi_company.sql:18-24`) **tidak memiliki kolom provenance** (hanya `username`, `company_id`, `role`, `created_at`).
- Oleh karena itu, **sekadar memfilter `ac.role IN ('admin', 'user')` atau mengabaikan `role = 'dev'` TIDAK cukup untuk membuktikan explicit authorization**, karena baris `admin`/`user` hasil cross-join Migration 005 (`005:27-32`) memiliki struktur identik dengan baris grant eksplisit.
- Gate 3.2 **dilarang** melakukan mutasi, cleanup, atau penambahan kolom/Migration 013 pada `account_companies`.

**Strategi Teknis & Fail-Closed Contract:**
1. **Query sumber (di `server/routes/fieldAttendance.mjs`):** membaca langsung tabel, tidak melalui `companyCtx`:
   ```sql
   SELECT ac.company_id, ac.role, ac.created_at
     FROM account_companies ac
     JOIN companies c ON c.id = ac.company_id AND c.is_active = true
    WHERE lower(ac.username) = lower($1)
      AND ac.role IN ('admin', 'user');

   SELECT company_id, max(elevated_until) AS elevated_until
     FROM role_elevation_requests
    WHERE lower(username) = lower($1)
      AND status = 'approved'
      AND elevated_until > now()
    GROUP BY company_id;
   ```
2. **Derivasi murni `deriveAttendanceTenantScope({ membershipRows, activeElevations })`** (di `server/attendanceContract.mjs`):
   - Signature **sengaja tidak menerima** `globalRole`, `isDev`, environment, maupun daftar company sistem, sehingga secara struktural tidak mungkin memperluas tenant.
   - Setiap elemen `membershipRows` wajib membawa atribut eksplisit **`provenanceStatus: 'verified_explicit' | 'unverified_historical' | 'auto_expanded'`**.
   - **Aturan Fail-Closed & Larangan Implicit Promotion:**
     - Setiap baris `account_companies` yang provenance-nya belum dapat dibuktikan secara deterministik dari skema saat ini **wajib dianggap `unverified_historical`**.
     - **Tidak boleh melakukan *implicit promotion*** menjadi `verified_explicit` hanya berdasarkan `role = 'admin'`, `role = 'user'`, keberadaan baris membership, atau fakta bahwa `role !== 'dev'`.
     - Hanya baris dengan `provenanceStatus === 'verified_explicit'` dan `role IN ('admin', 'user')` yang diikutkan ke `attendanceMemberCompanyIds` / `attendanceAdminCompanyIds`.
     - **Aturan JIT Elevation:** Active JIT elevation (`role_elevation_requests`) **TIDAK dapat memperbaiki atau menaikkan** membership dasar yang berstatus `unverified_historical` / `auto_expanded`. JIT elevation hanya berlaku apabila baris membership dasar pada company yang sama berstatus **`verified_explicit`**.
3. **Konsekuensi Operasional & Status Runtime (`NOT VERIFIED` — Target Contract Saja):**
   - Dari source code dan skema `db/001..012` saat ini, **belum ada mekanisme runtime deterministik** untuk menentukan `provenanceStatus = 'verified_explicit'` secara otomatis. Blueprint ini **tidak mengarang** mekanisme baru dan hanya mendefinisikan **target contract**, bukan menyatakan implementasi siap dipakai untuk otorisasi Admin/HR.
   - **Konsekuensi Operasional Fail-Closed (eksplisit):** Admin/HR yang hanya memiliki membership tidak terverifikasi (`unverified_historical`) **tidak memperoleh tenant authority** melalui membership tersebut. Artinya, seluruh fungsi Admin/HR yang memerlukan tenant authority (`POST /attendances/traditional` jalur `admin_reconciliation`, `POST /attendances/reopen`, Admin `POST /attendances/correct`, serta akses tenant-wide Admin pada `GET /attendances` dan `GET /summary`) **belum dapat digunakan melalui membership yang tidak terverifikasi** sampai rekonsiliasi historical membership dan mekanisme provenance diselesaikan di **`OOD-3.2-4`** sebelum Production.
   - **Dampak terhadap Supervisor & Operator (tidak terhambat):** Supervisor (OOD-3 BOTH) dan Operator Komputer **tetap dapat** memperoleh kewenangan attendance dan dashboard melalui `project_assignments` aktif yang valid tanpa bergantung pada `account_companies` (`LOCKED`).
   - **Dampak terhadap E2E Live-DB (Gate 3.2F):** Karena skema `db/001..012` tidak memiliki kolom provenance dan Migration 013 dilarang di Gate 3.2, query runtime pada database nyata tidak dapat menghasilkan `provenanceStatus = 'verified_explicit'`; oleh karena itu, **E2E jalur Admin/HR di Gate 3.2F terblokir oleh `OOD-3.2-5` DAN `OOD-3.2-4`** (lihat Bagian 15.2 & Lampiran C).
4. **Larangan sumber tercemar:** handler attendance & dashboard **dilarang** memakai `userCtx.isDev`, `userCtx.isOfficeAdmin`, `userCtx.adminCompanyIds`, `companyCtx.memberships`, `companyCtx.accessibleCompanyIds`, `companyCtx.effectiveRole`, `listActiveCompanies()`, atau `resolveEffectiveMembershipRows()` sebagai sumber otorisasi. Ditegakkan dengan static test guard (A6).
5. **Tidak ada mutasi/cleanup `account_companies` dalam Gate 3.2:** Gate 3.2 tidak mengubah, menghapus, atau menambah baris `account_companies`.
6. **Target company selalu diturunkan server:** untuk mutasi/review/reopen/correction, `company_id` target diambil dari record/assignment di database (di bawah `FOR UPDATE`), bukan dari header `X-Company-Id`. Fallback `selectActiveCompanyMembership()` ke `list[0]` tidak pernah dipakai sebagai bukti otoritas attendance.
7. **Auto-expansion tetap untuk modul lain:** mekanisme `runEnsureMultiCompanyTables()`/`resolveEffectiveMembershipRows()` tidak diubah di Gate 3.2 (dibutuhkan modul umum & dikunci `tests/tenant-isolation.test.mjs:61`), tetapi **terisolasi** dari otorisasi attendance & dashboard.
8. **Jalur Employee/Supervisor/Operator (`LOCKED`):** otoritas berasal langsung dari `project_assignments` aktif yang terikat `(project_id, company_id)` — **tidak memerlukan** tambahan `account_companies` membership. Status `dev` tidak menambah scope apa pun.

#### 5.3.4 Perilaku Fail-Closed (`RECOMMENDED`, memakai error contract yang sudah ada)

| Kondisi | Mutasi (record/review/reopen/correct/sync) | Read (`GET /attendances`) | Summary (`GET /summary`) |
|---|---|---|---|
| Tidak ada baris `verified_explicit` `admin`/`user` untuk company target dan tidak ada active assignment scope | `403 TENANT_ACCESS_DENIED` | `items: []` (pola eksisting `field.mjs:1725-1727`) | Seluruh counter `0` |
| Hanya ada baris `role = 'dev'` (persisten atau sintetis) | `403 TENANT_ACCESS_DENIED` | `items: []` | `0` |
| Hanya ada baris historis dengan `provenanceStatus = 'unverified_historical'` / provenance tidak dapat diverifikasi | `403 TENANT_ACCESS_DENIED` (fail-closed) | `items: []` (kecuali ada active assignment scope sah) | `0` (kecuali ada active assignment scope sah) |
| Company tidak aktif | Diperlakukan sebagai tidak ada membership | `items: []` | `0` |
| JIT elevation kedaluwarsa/dicabut | Tidak dihitung sebagai Admin/HR → `403` untuk operasi khusus Admin/HR | Sesuai scope non-admin | Sesuai scope non-admin |
| Query membership gagal/timeout | Request dihentikan `503 SERVICE_UNAVAILABLE` (kode eksisting `field.mjs:1005`), **tanpa** fallback ekspansi dan tanpa data | `503 SERVICE_UNAVAILABLE` | `503 SERVICE_UNAVAILABLE` |
| PostgreSQL tidak aktif (file mode) | `503 SERVICE_UNAVAILABLE` (perilaku eksisting `field.mjs:1005`, `VERIFIED`) | sama | sama |

#### 5.3.5 Acceptance Criteria — Temuan A

- **AC-A1:** Global `dev` tanpa membership eksplisit tidak memperoleh akses attendance maupun dashboard ke tenant tersebut.
- **AC-A2:** Global `dev` tidak memperoleh akses hanya karena tenant ada di daftar tenant sistem (`companies`/`DEFAULT_COMPANIES`).
- **AC-A3:** Membership eksplisit tenant A tidak memberikan akses ke tenant B.
- **AC-A4:** Status `dev` tidak dapat meningkatkan `attendanceMemberCompanyIds`/`attendanceAdminCompanyIds` (secara struktural: fungsi derivasi tidak menerima input `dev`).
- **AC-A5:** Tidak ada jalur alternatif (header `X-Company-Id`, `isOfficeAdmin`, `adminCompanyIds`, `accessibleCompanyIds`, fallback query error) yang melewati pemeriksaan membership.
- **AC-A6:** Baris `account_companies` historis dengan `provenanceStatus !== 'verified_explicit'` (termasuk `role IN ('admin', 'user')` yang asal-usulnya tidak terverifikasi) diperlakukan fail-closed dan tidak otomatis menjadi dasar otorisasi Admin/HR.
- **AC-A7:** Gate 3.2 tidak melakukan mutasi atau cleanup terhadap tabel `account_companies`; rekonsiliasi historis ditempatkan pada `OOD-3.2-4`.

#### 5.3.6 Negative Test Matrix — Temuan A

| Test | Kondisi | Hasil Wajib | Tipe |
|---|---|---|---|
| **A1** | Global `dev` tanpa baris eksplisit `admin`/`user` untuk tenant X mencoba mutasi, review, reopen, correction, read, dan summary tenant X | Mutasi `403 TENANT_ACCESS_DENIED`; read `items: []`; summary `0` | Unit (derivasi) + Mock handler; E2E (`BLOCKED`) |
| **A2** | Global `dev` memiliki baris eksplisit `admin` di tenant A, mencoba tenant B | Tenant B ditolak seperti A1; akses tenant A tetap sesuai role eksplisit | Unit + Mock; E2E (`BLOCKED`) |
| **A3** | Membership hanya berasal dari auto-expansion (baris persisten `role='dev'` hasil boot dan/atau baris sintetis `resolveEffectiveMembershipRows`) | Ditolak seperti A1 | Unit + Mock; E2E (`BLOCKED`) |
| **A4** | Query `account_companies`/`role_elevation_requests` melempar error, timeout, atau `dbPool` tidak ada | `503 SERVICE_UNAVAILABLE`, tanpa data, tanpa fallback ekspansi | Mock |
| **A5** | Admin/HR memiliki baris eksplisit `admin` tenant A yang valid | Akses hanya tenant A; tenant B `403`/`[]`/`0`; review offline tetap `403 OFFLINE_REVIEW_SUPERVISOR_ONLY` (Revisi A) | Unit + Mock; E2E (`BLOCKED`) |
| **A6** | Static guard: `server/routes/fieldAttendance.mjs` & helper summary attendance tidak mereferensikan `isDev`, `isOfficeAdmin`, `adminCompanyIds`, `accessibleCompanyIds`, `effectiveRole`, `listActiveCompanies`, `resolveEffectiveMembershipRows`; `deriveAttendanceTenantScope` tidak memiliki parameter `globalRole`/`env` | PASS | Static unit |
| **A7** | Admin/HR tenant A mengirim header `X-Company-Id: B` untuk record tenant B | `403 TENANT_ACCESS_DENIED` (target company diturunkan dari record, bukan header) | Mock; E2E (`BLOCKED`) |
| **A8** | Akun `user` dengan JIT elevation kedaluwarsa di tenant A mencoba `review_reopen` | `403 REOPEN_ADMIN_ONLY` | Unit + Mock |
| **A9** | Baris `account_companies` `role = 'admin'`/`'user'` dengan `provenanceStatus = 'unverified_historical'` (termasuk ketika pengguna memiliki active JIT elevation pada company yang sama) | Fail-closed: tidak ada *implicit promotion*; JIT tidak memperbaiki membership dasar yang tidak terverifikasi; ditolak sebagai otoritas Admin/HR (`403 TENANT_ACCESS_DENIED` / `[]` / `0`) | Unit (derivasi) + Mock |
| **A10** | Supervisor (`supervisor_username` maupun active `field_role='supervisor_engineer'`) atau Operator (`field_role='operator_komputer'`) memiliki active `project_assignments` **hanya** pada `(project_id=P1, company_id=A)` tanpa baris `account_companies`, serta sub-kasus multi-assignment sah pada `(P1, A)` dan `(P2, B)` | Akses `(P1, A)` diizinkan tanpa `account_companies`; akses `(P2, B)` atau `(P3, A)` ditolak **bila tidak ada active assignment yang sesuai**; bila caller memiliki active assignment sah pada `(P2, B)` juga, akses `(P2, B)` dinilai dan diizinkan berdasarkan assignment B tersebut (`LOCKED`) | Unit + Mock; E2E **`BLOCKED`** (Gate 3.2F) |

### 5.4 Environment Resolver Truth Table **[REVISI B + TEMUAN B FINAL]**

#### 5.4.1 Fakta Aktual (`VERIFIED`)

- `render.yaml:11-31` tidak mendeklarasikan `NODE_ENV` maupun `SIDANDI_ENV`.
- `Dockerfile:93` men-set `ENV NODE_ENV=production` → container Render **DEVELOPMENT** saat ini berjalan dengan `NODE_ENV=production` dan tanpa `SIDANDI_ENV`.
- `server/tenantIsolation.mjs:113` memakai fallback implisit `process.env.NODE_ENV || 'development'`.
- `db/connect.mjs:252` memakai `NODE_ENV === 'production'` untuk mewajibkan TLS `verify-full`.

Karena itu `NODE_ENV` sendirian **tidak** dapat membedakan Development dan Production pada deployment ini. Revisi sebelumnya yang mengizinkan `SIDANDI_ENV=development` dengan `NODE_ENV` kosong, serta variabel `SIDANDI_PRODUCTION_LOCK`, **dihapus** dari rancangan.

#### 5.4.2 Normalisasi Input (`RECOMMENDED`)

```text
normalize(v) = (typeof v === 'string') ? v.trim().toLowerCase() : ''
classify(n)  = n === ''                         → 'missing'
               n ∈ {'development','production'} → n (canonical)
               lainnya                          → 'unrecognized'
```

- Hanya dua nilai kanonis yang dikenali: `development` dan `production`.
- Variasi huruf/whitespace (`' Development '`, `'PRODUCTION'`) dinormalisasi ke nilai kanonis.
- Alias **tidak** dikenali: `dev`, `prod`, `develop`, `staging`, `test`, `local`, `production1`, dll. → `unrecognized`.
- `undefined`, `null`, non-string, string kosong, atau whitespace saja → `missing`.
- Resolver hanya membaca `SIDANDI_ENV` dan `NODE_ENV`, tidak memiliki nilai default, tidak pernah melempar error, dan menerima objek `env` sebagai parameter (default `process.env`) agar dapat diuji.

#### 5.4.3 Truth Table Otoritatif `resolveVerifiedRuntimeEnvironment()` (`RECOMMENDED`)

Urutan evaluasi `reason`: `unrecognized` → `missing` → `conflict` → `match`.

| # | `SIDANDI_ENV` (setelah normalisasi) | `NODE_ENV` (setelah normalisasi) | `status` | `reason` | `isVerifiedDevelopment` | `isProduction` | `failClosed` |
|---|---|---|---|---|---|---|---|
| E1 | `development` | `development` | `verified_development` | `match` | `true` | `false` | `false` |
| E2 | `development` | kosong/undefined | `unknown` | `missing` | `false` | `false` | `true` |
| E3 | `development` | `production` | `unknown` | `conflict` | `false` | `false` | `true` |
| E4 | `production` | `production` | `production` | `match` | `false` | `true` | `false` |
| E5 | `production` | `development` | `unknown` | `conflict` | `false` | `false` | `true` |
| E6 | `production` | kosong/undefined | `unknown` | `missing` | `false` | `false` | `true` |
| E7 | kosong/undefined | `development` | `unknown` | `missing` | `false` | `false` | `true` |
| E8 | kosong/undefined | `production` | `unknown` | `missing` | `false` | `false` | `true` |
| E9 | kosong/undefined | kosong/undefined | `unknown` | `missing` | `false` | `false` | `true` |
| E10 | nilai tidak dikenal | nilai apa pun | `unknown` | `unrecognized` | `false` | `false` | `true` |
| E11 | nilai apa pun | nilai tidak dikenal | `unknown` | `unrecognized` | `false` | `false` | `true` |

Catatan: kondisi runtime Render DEVELOPMENT saat ini (`SIDANDI_ENV` tidak ada, `NODE_ENV=production`) = **E8 → `unknown`** (`VERIFIED` dari `render.yaml` + `Dockerfile`). Ini aman karena tidak ada perilaku attendance yang bergantung pada Verified Development.

#### 5.4.4 Ketentuan Perilaku

1. Hanya E1 menghasilkan `isVerifiedDevelopment = true`; hanya E4 menghasilkan `isProduction = true`.
2. `unknown` (konflik, kosong, tidak dikenal) **tidak pernah** diperlakukan sebagai Development. Setiap perilaku yang bergantung environment wajib memakai kebijakan paling ketat (setara Production) saat `failClosed = true`.
3. Tidak ada fallback implisit (`NODE_ENV || 'development'` atau sejenisnya) di `server/attendanceContract.mjs` maupun `server/routes/fieldAttendance.mjs`; ditegakkan static guard (B18).
4. Jika variabel environment tidak tersedia pada runtime, resolver mengembalikan `missing` → `unknown` → fail-closed; tidak menunda, tidak melempar error, tidak membaca file konfigurasi lain.
5. **Pemisahan dari otorisasi tenant:** fungsi otorisasi attendance (`evaluateAttendance*Auth`, `evaluateTraditionalRecordAuth`, `deriveAttendanceTenantScope`) **tidak menerima** input environment. Hasil otorisasi identik pada `verified_development`, `production`, dan `unknown` (B17). Environment Development **tidak pernah** menjadi izin melewati membership tenant atau RBAC.
6. Konsumen resolver di Gate 3.2 hanya: guard E2E (Bagian 13.4) dan diagnostik/logging. Gate 3.2 tidak menambahkan privilege khusus development di jalur attendance.
7. **Kebutuhan konfigurasi terpisah (tidak dikerjakan):** untuk menghasilkan E1/E4 secara eksplisit, deployment memerlukan `SIDANDI_ENV` dan penyesuaian `NODE_ENV`. Mengubah `NODE_ENV` dari `production` pada Render berpotensi menonaktifkan kewajiban TLS `verify-full` di `db/connect.mjs:252` (R-08). Dicatat di `OOD-3.2-4`; `render.yaml`/`Dockerfile` tidak diubah.

#### 5.4.5 Acceptance Criteria — Temuan B

- **AC-B1:** Tidak ada kombinasi ambigu (kosong, konflik, alias, tidak dikenal) yang menghasilkan Verified Development.
- **AC-B2:** Tidak ada fallback ke Development dalam bentuk apa pun.
- **AC-B3:** Environment Development tidak pernah menjadi bypass otorisasi tenant atau RBAC.
- **AC-B4:** Test matrix mencakup seluruh kombinasi E1–E11 serta normalisasi.

#### 5.4.6 Unit Test Matrix — Temuan B (`Unit`, tanpa DB)

| Test | Input `SIDANDI_ENV` / `NODE_ENV` | Hasil Wajib |
|---|---|---|
| **B1–B11** | Setiap baris E1–E11 di atas (E10/E11 diuji dengan `staging`, `dev`, `prod`, `test`, `production1`) | `status`/`reason`/flag persis sesuai tabel |
| **B12** | `' Development '` / `'DEVELOPMENT'` | E1 `verified_development` |
| **B13** | `'Production'` / `' production '` | E4 `production` |
| **B14** | `'   '` / `'development'` | E7 `unknown` (`missing`) |
| **B15** | `undefined` / `null`, dan nilai non-string (`1`, `true`, `{}`) | `unknown` (`missing`) |
| **B16** | `'staging'` / `''` | `unknown` dengan `reason = 'unrecognized'` (urutan prioritas) |
| **B17** | Fixture otorisasi attendance yang sama dijalankan pada E1, E4, dan E8 | Keputusan otorisasi identik (environment tidak memengaruhi tenant/RBAC) |
| **B18** | Static guard pada `server/attendanceContract.mjs` & `server/routes/fieldAttendance.mjs` | Tidak ada pola `NODE_ENV \|\|`, `SIDANDI_ENV \|\|`, atau default `'development'` |

---

## 6. Review Workflow dan State Transition

### 6.1 Diagram State Machine (`RECOMMENDED` — Konsisten Revisi A & F)

```mermaid
stateDiagram-v2
    [*] --> recorded_direct : POST /attendances (Online Digital Non-Biometric)
    [*] --> recorded_by_authority : POST /attendances/traditional (Supervisor / Admin-HR)
    [*] --> pending : POST /sync/batch (Offline Sync)\nOR POST /attendances/traditional (Operator Proposal)

    recorded_by_authority --> recorded_by_authority : Supervisor data_correction\n(revision_no + 1, approvals.revised)

    pending --> approved : POST /attendances/review (approve)\n[Offline: Supervisor ONLY;\nProposal: OOD-3.2-1; Non-Self]
    pending --> rejected : POST /attendances/review (reject, reason wajib)\n[Offline: Supervisor ONLY;\nProposal: OOD-3.2-1; Non-Self]

    approved --> pending : POST /attendances/reopen\n(Admin/HR tenant ONLY, reason wajib, revision_no + 1)
    rejected --> pending : POST /attendances/reopen\n(Admin/HR tenant ONLY, reason wajib, revision_no + 1)

    pending --> pending : Admin/HR data_correction\n(ONLY during active review_reopen cycle,\nrevision_no + 1, tetap pending!)

    rejected --> pending : Operator resubmit\n(ONLY own operator_proposal, revision_no + 1)

    recorded_direct --> [*] : Immutable in Gate 3.2 (Out of scope)
    legacy_recorded --> [*] : Read-only historical (Out of scope)
```

### 6.2 Tabel Transisi Status Terverifikasi (`RECOMMENDED`)

| State Awal | Aksi / Endpoint | Syarat `attendance_source` | Aktor Sah | Guard Tambahan | State Akhir | `revision_no` | Audit `approvals` |
|---|---|---|---|---|---|---|---|
| `pending` | `POST /attendances/review` (`decision='approved'`) | `field_pwa_offline_sync` | **Supervisor proyek ONLY (Revisi A)** | Non-self (`employee_id`, `recorded_by`, proposal owner); tenant & project scope | `approved` | Tetap | `action='approved'`, `change_payload=NULL` |
| `pending` | `POST /attendances/review` (`decision='rejected'`) | `field_pwa_offline_sync` | **Supervisor proyek ONLY (Revisi A)** | Non-self; `reason` wajib non-kosong; tenant & project scope | `rejected` | Tetap | `action='rejected'`, `change_payload=NULL` |
| `pending` | `POST /attendances/review` (`approved`/`rejected`) | `operator_proposal` | Supervisor proyek (`OOD-3.2-1`: apakah Admin/HR juga boleh?) | Non-self; `reason` wajib jika `rejected`; tenant & project scope | `approved` / `rejected` | Tetap | `action='approved'/'rejected'`, `change_payload=NULL` |
| `approved` / `rejected` | `POST /attendances/reopen` | Semua record yang pernah masuk siklus review (`offline_fallback` / `operator_proposal`) | **Admin/HR tenant ONLY** | `reason` wajib non-kosong; tenant scope; self-approval review guard **tidak** memblokir reopen | `pending` | `+ 1` | `action='revised'`, `change_payload={operation:'review_reopen',...}` |
| `recorded_by_authority` | `POST /attendances/correct` (`mode='data_correction'`) | `supervisor_entry` / `admin_reconciliation` | **Supervisor proyek ONLY** | Project scope OOD-3 BOTH + tenant scope; `reason` wajib; hanya `clientTimestamp`/`sourceReference` | `recorded_by_authority` | `+ 1` | `action='revised'`, `change_payload={operation:'data_correction',...}` |
| `pending` *(active reopen cycle)* | `POST /attendances/correct` (`mode='data_correction'`) | Record dengan latest `approvals` = `revised` (`operation='review_reopen'`) | **Admin/HR tenant ONLY** | Tenant scope; `reason` wajib; hanya `clientTimestamp`/`sourceReference`; status **tetap `pending`** | `pending` | `+ 1` | `action='revised'`, `change_payload={operation:'data_correction',...}` |
| `rejected` | `POST /attendances/correct` (`mode='operator_resubmit'`) | `operator_proposal` | **Operator Komputer pemilik proposal (`recorded_by`)** | `recorded_by === caller.username`; project + tenant scope; `reason` wajib; hanya `clientTimestamp`/`sourceReference` | `pending` | `+ 1` | `action='revised'`, `change_payload={operation:'operator_resubmit',...}` |

### 6.3 Kontrak Endpoint & Error Response Konsisten (`RECOMMENDED`)

1. **`POST /api/v1/field/attendances/review`** *(single-item di Gate 3.2, selaras Bagian 4.3)*
   - Request: `{ attendanceId, decision: 'approved' | 'rejected', reason?: string }` (hanya **single-item** pada Gate 3.2; batch review tidak termasuk scope Gate 3.2).
   - Urutan cek otorisasi (dalam transaksi `SELECT ... FROM attendances a JOIN project_assignments pa ON pa.id = a.assignment_id WHERE a.id = $1 FOR UPDATE OF a`):
     1. Existence & Tenant/Scope (anti-enumeration konsisten dengan Bagian 5.3.4 & R-04) → jika record tidak ditemukan **atau** berada di luar tenant/scope caller: kembalikan respons seragam **`403 TENANT_ACCESS_DENIED`** (tidak membedakan `403` vs `404` agar tidak membocorkan eksistensi UUID lintas tenant).
     2. Status harus `pending` → jika bukan `pending`: `409 INVALID_REVIEW_STATE`.
     3. **Revisi A Check:** Jika `a.attendance_source === 'field_pwa_offline_sync'`, wajib Supervisor proyek OOD-3 BOTH. Jika caller adalah Admin/HR (bukan Supervisor proyek tersebut) atau role lain → **`403 OFFLINE_REVIEW_SUPERVISOR_ONLY`**.
     4. Jika `a.attendance_source === 'operator_proposal'`, cek otorisasi sesuai keputusan `OOD-3.2-1` (fail-closed hingga diputuskan).
     5. **Extended Dual Self-Approval Guard:** Tolak dengan **`403 SELF_APPROVAL_FORBIDDEN`** apabila `caller` memenuhi **salah satu** dari:
        - `caller.employeeId === a.employee_id`, **ATAU**
        - `lower(caller.username) === lower(a.recorded_by)`, **ATAU**
        - `lower(caller.username) === lower(proposalOwnerUsername)`, **ATAU**
        - `lower(caller.username)` tercatat sebagai `actor_username` pada event `approvals` dengan `action = 'revised'` dan `change_payload->>'operation' = 'data_correction'` di dalam **siklus `review_reopen` aktif terakhir** (yaitu seluruh event `data_correction` sejak event `review_reopen` terbaru pada `approvals` untuk `entity_id = a.id`, diurutkan secara deterministik `ORDER BY revision_no DESC, created_at DESC, id DESC`). Dengan demikian, aktor yang mengoreksi data pada siklus reopen tidak pernah dapat menyetujui/menolak hasil koreksinya sendiri.
     6. Jika `decision === 'rejected'` dan `!reason?.trim()` → `400 VALIDATION_ERROR`.
   - Update (hanya mengunci baris target `FOR UPDATE OF a`; **dilarang** mengunci baris pasangan, lihat invarian lock Bagian 10.6): set `review_status`, `reviewed_by = caller.username`, `reviewed_at = now()`, `review_reason = reason || null`; `INSERT INTO approvals (..., action = decision, revision_no = a.revision_no, change_payload = NULL)`.

2. **`POST /api/v1/field/attendances/reopen`** *(dan `POST /api/v1/field/attendances/correct`)*
   - Request reopen: `{ attendanceId, reason }` (`reason` wajib non-kosong).
   - Anti-enumeration konsisten: pada `POST /attendances/reopen` dan `POST /attendances/correct`, jika `attendanceId` tidak ditemukan **atau** berada di luar tenant/scope caller, server selalu mengembalikan respons seragam **`403 TENANT_ACCESS_DENIED`** (selaras Bagian 5.3.4 & R-04).
   - Guard reopen: Admin/HR tenant (`company_id` match & `verified_explicit`) → bukan Admin/HR: `403 REOPEN_ADMIN_ONLY`; bukan `approved`/`rejected` (misal `recorded_direct`, `recorded_by_authority`, `legacy_recorded`, `pending`) → `409 INVALID_REOPEN_STATE`.
   - Update atomik (`FOR UPDATE`): `review_status = 'pending'`, `revision_no = revision_no + 1`, `reviewed_by = NULL`, `reviewed_at = NULL`, `review_reason = NULL` + `INSERT INTO approvals` (`action = 'revised'`, `revision_no = new_rev`, `change_payload = { operation: 'review_reopen', previousStatus, newStatus: 'pending', reason }`).

3. **Pemisahan `review` vs `review_reopen` (`VERIFIED` Keputusan Owner):**
   - Self-approval guard (`403 SELF_APPROVAL_FORBIDDEN`) **hanya** dijalankan pada `POST /attendances/review`.
   - `POST /attendances/reopen` tidak diblokir oleh self-approval guard, tetapi **selalu** diaudit pada `approvals` dan mengembalikan status ke `pending` (tidak pernah langsung menjadi `approved` — keputusan final tetap memerlukan review ulang oleh reviewer yang memenuhi self-approval guard!).

---

## 7. Offline Synchronization dan Idempotency

### 7.1 Arsitektur Batch Sync (`POST /api/v1/field/sync/batch`) (`RECOMMENDED`)

1. **Paksa Konteks Offline di Server:** Setiap event yang masuk melalui `POST /api/v1/field/sync/batch` diproses dengan parameter internal `isOfflineSync = true`. Server selalu menetapkan `attendance_method = 'offline_fallback'`, `attendance_source = 'field_pwa_offline_sync'`, `verification_level = 'authenticated_session'`, `review_status = 'pending'`, dan menyisipkan audit awal `approvals (action = 'submitted', revision_no = 1, change_payload = NULL)`.
2. **Pengelompokan & Pengurutan Kronologis:** Sebelum eksekusi loop, server mengelompokkan event dalam batch (`1..50` item, sesuai batas `server/routes/field.mjs:2102` `VERIFIED`) berdasarkan `(employeeId, assignmentId)` lalu mengurutkan secara kronologis berdasarkan `clientTimestamp ASC`, dengan tie-breaker `check_in` sebelum `check_out` — sehingga pasangan Check-In + Check-Out dalam satu batch offline yang acak tetap terproses berurutan (`RECOMMENDED`).
3. **Transaksi Per-Event (Partial Success):** Setiap event berjalan dalam transaksi PostgreSQL independen (`BEGIN ... COMMIT/ROLLBACK`), sehingga kegagalan 1 event tidak membatalkan event valid lain dalam batch. Response per item menyertakan `{ clientEventId, status, entityId?, code?, error?, retryable }` (`RECOMMENDED`).
4. **Idempotency Global (`sync_logs` — Berlaku untuk `/attendances`, `/sync/batch`, dan `/attendances/traditional`):** Mengacu pada `checkGlobalIdempotency()` (`server/routes/field.mjs:182-200` `VERIFIED`), seluruh jalur pencatatan termasuk `POST /api/v1/field/attendances/traditional` wajib melewati `sync_logs` (`clientEventId`, `username`, `payloadHash`) di dalam transaksi yang sama:
   - Same `clientEventId` + same `username` + same `payloadHash` → return `duplicate` (200 idempotent, `retryable: false`, kembalikan `target_entity_id` asli).
   - Same `clientEventId` + same `username` + different `payloadHash` → `409 IDEMPOTENCY_CONFLICT` (`retryable: false`).
   - Same `clientEventId` + different `username` → `409 IDEMPOTENCY_CONFLICT` tanpa membocorkan payload/user lain (`retryable: false`).
5. **Penanganan Error Unik PostgreSQL `23505` (Constraint-Specific):**
   - `attendances_client_event_id_key` / `sync_logs_pkey` → re-evaluate idempotency (duplicate vs conflict).
   - `attendances_daily_type_uidx` (`employee_id, assignment_id, work_date, attendance_type`) → `409 DUPLICATE_ATTENDANCE` (`retryable: false`).
   - `attendances_paired_check_in_uidx` (`paired_check_in_id`) → **`409 DUPLICATE_ATTENDANCE`** (Keputusan OOD-4 terkunci Owner, `retryable: false`).

### 7.2 Matriks 10 Skenario Offline Sync (`RECOMMENDED`)

| # | Skenario | Hasil Server | HTTP / Item Status | `retryable` |
|---|---|---|---|---|
| 1 | Event offline Check-In baru valid | Insert `pending` + `approvals.submitted` + `sync_logs.applied` | `applied` (200) | `false` |
| 2 | Event offline Check-In + Check-Out terbalik urutan dalam 1 batch | Server sort `check_in` dulu lalu `check_out`; keduanya sukses & terpasang | `applied` (200) | `false` |
| 3 | Retry event sama (jaringan putus setelah commit) | `sync_logs` match `payload_hash` → idempotent replay | `duplicate` (200) | `false` |
| 4 | Reuse `clientEventId` dengan payload berbeda | Tolak conflict | `conflict` / `409 IDEMPOTENCY_CONFLICT` | `false` |
| 5 | Reuse `clientEventId` milik akun lain | Tolak conflict tanpa kebocoran data lintas user | `conflict` / `409 IDEMPOTENCY_CONFLICT` | `false` |
| 6 | Check-Out offline dipasangkan ke Check-In yang masih `pending` | Diizinkan (Keputusan Owner); Check-Out masuk `pending` | `applied` (200) | `false` |
| 7 | Check-Out offline dipasangkan ke Check-In yang sudah `rejected` | Diizinkan (Keputusan Owner); Check-Out masuk `pending` & saat read memunculkan derived warning `PAIRED_CHECK_IN_REJECTED` | `applied` (200) | `false` |
| 8 | Check-Out offline mencoba memasangkan ke Check-In yang sudah terpasang | Unique index `attendances_paired_check_in_uidx` / lock → tolak | `rejected` / `409 DUPLICATE_ATTENDANCE` | `false` |
| 9 | Check-Out offline tanpa Check-In valid atau > 18 jam | Tolak validasi pairing server-side (Bagian 8.3) | `rejected` / `422 NO_OPEN_CHECK_IN` (auto-pairing) atau `422 INVALID_PAIRED_CHECK_IN` (explicit `pairedCheckInId`, termasuk > 18 jam) | `false` |
| 10 | Transient DB error / lock timeout / deadlock (`55P03` / `40001` / `40P01` / `503`) | Rollback transaksi event tersebut saja | `error` (503/500) | `true` |

---

## 8. Server-side Pairing Validation **[REVISI C + TEMUAN C FINAL]**

### 8.1 Keputusan Arsitektur Pairing (`RECOMMENDED`)

Server mendukung dua mode input untuk `check_out`, dengan **otoritas validasi 100% di server**, atomik di dalam transaksi database yang sama dengan `INSERT` Check-Out:

1. **Mode Auto-Pairing (`pairedCheckInId` tidak dikirim):** server mencari Check-In terbuka terbaru dalam scope dan jendela waktu.
2. **Mode Explicit Reference (`pairedCheckInId` dikirim):** referensi client hanya dipakai sebagai **kandidat**, bukan bukti validitas. Seluruh scope diturunkan dari assignment yang divalidasi server.

### 8.2 Fakta Skema & Gap Kode Aktual (`VERIFIED`)

| Atribut Scope | Ketersediaan di Skema | Bukti |
|---|---|---|
| `ci.id` | Ada (PK `attendances`) | `db/009_field_core.sql:109-110` |
| `ci.company_id` | Ada | `db/009_field_core.sql:112` |
| `ci.employee_id` | Ada | `db/009_field_core.sql:113` |
| `ci.assignment_id` | Ada | `db/009_field_core.sql:114` |
| `project_id` | **Tidak ada di `attendances`** → diturunkan via `JOIN project_assignments pa ON pa.id = ci.assignment_id` (`pa.project_id`) | `db/009_field_core.sql:56-59` |
| Konsistensi company/employee/assignment | Composite FK `(assignment_id, company_id, employee_id)` → `project_assignments (id, company_id, employee_id)` | `db/009_field_core.sql:133-134` |
| `attendance_type` & aturan pairing | CHECK: `check_in` wajib `paired_check_in_id IS NULL`, `check_out` wajib `NOT NULL` | `db/009_field_core.sql:137-140` |
| Unique pairing | `attendances_paired_check_in_uidx ON attendances (paired_check_in_id) WHERE paired_check_in_id IS NOT NULL` | `db/009_field_core.sql:145-146` |
| Unique harian | `attendances_daily_type_uidx (employee_id, assignment_id, work_date, attendance_type)` | `db/009_field_core.sql:143-144` |
| Jendela maksimum | `FIELD_OPEN_CHECKIN_MAX_HOURS = 18` | `server/fieldLogic.mjs:8` |

Tidak ada predicate yang tidak didukung skema; satu-satunya penyesuaian adalah `project_id` yang wajib diperoleh melalui join (`VERIFIED`).

Gap pada kode aktual `server/routes/field.mjs:376-424` (`VERIFIED`):
1. Query eksplisit (`L377-383`) hanya memfilter `id`, `employee_id`, `assignment_id`, `attendance_type` — tanpa `company_id` eksplisit dan tanpa `project_id`.
2. Tidak ada `FOR UPDATE` pada Check-In kandidat (baik mode explicit maupun auto).
3. Mode explicit tidak menerapkan batas 18 jam (hanya `clientTsMs <= checkInTs` di `L413`).
4. Mode auto memakai `NOT EXISTS` di dalam query seleksi (`L395-397`) tanpa pemeriksaan ulang setelah lock.
5. Kegagalan referensi explicit saat ini dikembalikan sebagai `422 NO_OPEN_CHECK_IN` (`L405-411`).

### 8.3 Kontrak Query & Urutan Proses (`RECOMMENDED`)

| Langkah | Aksi | Hasil Gagal |
|---|---|---|
| **1** | Validasi format input di luar transaksi: `pairedCheckInId` (bila ada) UUID valid (`isValidUuid`, pola eksisting `field.mjs:250-252`), `clientTimestamp` ISO valid | `400 VALIDATION_ERROR` |
| **2** | `BEGIN` (transaksi eksisting `field.mjs:275`), cek idempotency `sync_logs`, lalu muat assignment target server-side (`pa.id = $assignmentId AND pa.employee_id = $employeeId`, aktif, dalam rentang tanggal). Nilai `company_id`, `employee_id`, `assignment_id`, `project_id` untuk langkah 3 **hanya** berasal dari baris assignment ini | Sesuai kontrak eksisting |
| **3** | Ambil kandidat Check-In dengan **seluruh predicate scope** lalu kunci baris (query di bawah) | — |
| **4** | 0 baris → `ROLLBACK` | **`422 INVALID_PAIRED_CHECK_IN`** (generik: tidak membedakan not-found, tenant lain, employee lain, assignment/project lain, atau record `check_out`) |
| **5** | Validasi waktu: `checkOutTs > checkInTs` | `400 VALIDATION_ERROR` (pola eksisting `field.mjs:413-419`) |
|  | `checkOutTs - checkInTs <= 18 jam` (`FIELD_OPEN_CHECKIN_MAX_HOURS`) | `422 INVALID_PAIRED_CHECK_IN` |
|  | Aturan status review: **tidak ada** filter status (konsisten dengan kode eksisting yang tidak memfilter status); Check-In `pending` dan `rejected` **diizinkan** | — |
| **6** | **Setelah** lock diperoleh, jalankan statement terpisah: `SELECT 1 FROM attendances co WHERE co.paired_check_in_id = $ciId LIMIT 1` | Ada baris → `ROLLBACK`, **`409 DUPLICATE_ATTENDANCE`** (OOD-4) |
| **7** | `INSERT` Check-Out (`paired_check_in_id = ci.id`, `work_date` mewarisi `ci.work_date` sesuai `field.mjs:422-423`, validasi rentang assignment), beserta `sync_logs`/`approvals` sesuai jalur, dalam transaksi yang sama | — |
| **8** | Tangani `23505` berdasarkan nama constraint: `attendances_paired_check_in_uidx` → `409 DUPLICATE_ATTENDANCE`; `attendances_daily_type_uidx` → `409 DUPLICATE_ATTENDANCE`; `attendances_client_event_id_key`/`sync_logs_pkey` → evaluasi ulang idempotency (pola eksisting `field.mjs:500-513`). `40P01`/`55P03`/`40001` → `ROLLBACK`, `retryable: true` pada batch | Sesuai kode |
| **9** | `COMMIT`; jalur error apa pun → `ROLLBACK` di `catch`, `client.release()` di `finally` | — |

**Query penguncian — Mode Explicit:**

```sql
SELECT ci.id, ci.work_date, ci.client_timestamp, ci.review_status
  FROM attendances ci
  JOIN project_assignments pa
    ON pa.id          = ci.assignment_id
   AND pa.company_id  = ci.company_id
   AND pa.employee_id = ci.employee_id
 WHERE ci.id              = $1   -- pairedCheckInId (format tervalidasi, tetap tidak dipercaya)
   AND ci.company_id      = $2   -- dari assignment server-side
   AND ci.employee_id     = $3   -- dari assignment server-side
   AND ci.assignment_id   = $4   -- dari assignment server-side
   AND pa.project_id      = $5   -- dari assignment server-side
   AND ci.attendance_type = 'check_in'
   FOR UPDATE OF ci;
```

**Query penguncian — Mode Auto-Pairing:**

```sql
SELECT ci.id, ci.work_date, ci.client_timestamp, ci.review_status
  FROM attendances ci
  JOIN project_assignments pa
    ON pa.id          = ci.assignment_id
   AND pa.company_id  = ci.company_id
   AND pa.employee_id = ci.employee_id
 WHERE ci.company_id       = $1
   AND ci.employee_id      = $2
   AND ci.assignment_id    = $3
   AND pa.project_id       = $4
   AND ci.attendance_type  = 'check_in'
   AND ci.client_timestamp >= $5  -- checkOutTs - 18 jam
   AND ci.client_timestamp <  $6  -- checkOutTs
   AND NOT EXISTS (SELECT 1 FROM attendances co WHERE co.paired_check_in_id = ci.id)
 ORDER BY ci.client_timestamp DESC
 LIMIT 1
   FOR UPDATE OF ci;
```

Mode auto: 0 baris → `422 NO_OPEN_CHECK_IN` (kode eksisting dipertahankan); langkah 6 tetap wajib dijalankan setelah lock. Klausa `SKIP LOCKED` yang disebut pada revisi sebelumnya **dihapus** karena dapat diam-diam memilih Check-In lain yang lebih lama.

### 8.4 Alasan Teknis Keamanan Konkurensi (`RECOMMENDED`)

1. **Predicate sebelum lock:** karena seluruh scope berada di `WHERE`, baris di luar scope caller tidak pernah cocok dan **tidak pernah dikunci**. Ini juga menutup *timing oracle*: query berbasis ID saja dapat menunggu lock pada baris tenant lain sehingga keberadaan UUID dapat disimpulkan dari waktu respons.
2. **Mengapa pemeriksaan already-paired harus statement terpisah:** pada `READ COMMITTED` (default PostgreSQL), transaksi kedua yang menunggu `FOR UPDATE OF ci` akan melanjutkan setelah transaksi pertama commit, dan PostgreSQL hanya mengevaluasi ulang baris yang dikunci (*EvalPlanQual*), bukan subquery `NOT EXISTS` terhadap tabel yang sama. Karena itu subquery di dalam query penguncian dapat memakai snapshot lama. Statement terpisah pada langkah 6 memperoleh snapshot baru dan melihat Check-Out yang sudah di-commit. Query explicit pada revisi sebelumnya yang menaruh `EXISTS(...) AS already_paired` di dalam `SELECT ... FOR UPDATE` **dikoreksi**.
3. **Backstop database:** jika ada jalur yang melewati langkah 6 (misalnya bug), unique index `attendances_paired_check_in_uidx` menjamin paling banyak satu Check-Out per Check-In; pelanggaran dipetakan ke `409 DUPLICATE_ATTENDANCE`.
4. **Unified Locking Protocol (`check_in` → `check_out`, konsisten dengan Bagian 10.6):** Seluruh 4 jalur yang menyentuh relasi pasangan dalam scope Gate 3.2 — (1) auto-pairing Check-Out, (2) explicit pairing Check-Out, (3) correction Check-In, dan (4) correction Check-Out — **wajib selalu mengunci baris parent `check_in` terlebih dahulu (`FOR UPDATE`)** sebelum membaca/mengunci/menyisipkan baris `check_out`. Unique index `attendances_paired_check_in_uidx` berfungsi sebagai **backstop**, bukan pengganti locking protocol. Tidak ada jalur lain di Gate 3.2 yang membuat atau memodifikasi `paired_check_in_id`. Deadlock `40P01` dan lock timeout `55P03` (bila dikonfigurasi) selalu memicu atomic `ROLLBACK`; `retryable: true` hanya pada batch sync idempotent (`POST /api/v1/field/sync/batch`).

### 8.5 Aturan Status Review (Keputusan Owner — tidak berubah)

- Check-Out offline boleh dipasangkan dengan Check-In yang masih `pending`.
- Check-In `rejected` tidak memblokir pairing dan **tidak** otomatis menolak Check-Out.
- Check-Out memiliki siklus `review_status` independen; pairing tidak mengubah keputusan review mana pun.
- `PAIRED_CHECK_IN_REJECTED` adalah derived warning saat read (`LEFT JOIN attendances ci ON ci.id = a.paired_check_in_id`, `paired_check_in_rejected = (ci.review_status = 'rejected')`), tidak disimpan permanen, dan bukan alasan otomatis untuk menolak Check-Out.
- Overnight inheritance `work_date` dipertahankan (`server/routes/field.mjs:422-423`, `VERIFIED`): `check_out.work_date` selalu mewarisi `ci.work_date` (termasuk saat koreksi jam `check_out` shift malam, lihat Bagian 10.2 & 10.6).

### 8.6 Acceptance Criteria — Temuan C

- **AC-C1:** Check-In tenant berbeda tidak dapat dipasangkan.
- **AC-C2:** Check-In employee berbeda tidak dapat dipasangkan.
- **AC-C3:** Check-In assignment atau project berbeda tidak dapat dipasangkan.
- **AC-C4:** Record `check_out` tidak dapat dipakai sebagai Check-In.
- **AC-C5:** Referensi tidak ditemukan tidak membocorkan keberadaan record (respons identik dengan AC-C1–C4).
- **AC-C6:** Dua Check-Out bersamaan tidak dapat sama-sama berhasil memasangkan satu Check-In.
- **AC-C7:** Aturan `pending`/`rejected` dan warning `PAIRED_CHECK_IN_REJECTED` sesuai keputusan Owner.
- **AC-C8:** Check-Out tetap independen dalam review; pairing tidak mengubah keputusan review secara otomatis.

### 8.7 Negative & Concurrency Test Matrix — Temuan C

| Test | Skenario | Hasil Wajib | Dapat Dibuktikan Dengan |
|---|---|---|---|
| **C1** | `pairedCheckInId` milik tenant lain | `422 INVALID_PAIRED_CHECK_IN`, 0 baris tertulis | Mock (parameter query & mapping 0-row); bukti data nyata: isolated E2E |
| **C2** | `pairedCheckInId` milik employee lain | `422 INVALID_PAIRED_CHECK_IN` | Mock; isolated E2E |
| **C3** | Check-In employee sama, assignment lain pada proyek sama | `422 INVALID_PAIRED_CHECK_IN` | Mock; isolated E2E |
| **C4** | Check-In employee sama, proyek lain | `422 INVALID_PAIRED_CHECK_IN` | Mock; isolated E2E |
| **C5** | Referensi menunjuk record `check_out` | `422 INVALID_PAIRED_CHECK_IN` | Mock; isolated E2E |
| **C6** | UUID acak tidak ada | `422 INVALID_PAIRED_CHECK_IN` | Mock; isolated E2E |
| **C7** | `pairedCheckInId` bukan UUID | `400 VALIDATION_ERROR` sebelum transaksi dibuka | Unit/Mock |
| **C8** | Bandingkan respons C1–C6 | Status & body identik (anti-enumeration) | Mock |
| **C9** | Explicit > 18 jam; `checkOutTs <= checkInTs` | `422 INVALID_PAIRED_CHECK_IN`; `400 VALIDATION_ERROR` | Unit/Mock |
| **C10** | Check-In `pending` dan `rejected` sebagai pasangan Check-Out offline | Sukses; Check-Out `pending`; Check-In `rejected` memunculkan `PAIRED_CHECK_IN_REJECTED` saat read | Unit/Mock; isolated E2E |
| **C11** | Check-In di-`reject` setelah Check-Out terpasang | `review_status` Check-Out tidak berubah; warning muncul saat read | Mock; isolated E2E |
| **C12** | Dua transaksi Check-Out paralel dengan `pairedCheckInId` sama | Tepat satu `COMMIT`; lainnya `409 DUPLICATE_ATTENDANCE` | **Isolated E2E saja** (`BLOCKED`) |
| **C13** | T2 menunggu lock T1; setelah T1 commit, langkah 6 T2 melihat Check-Out T1 | T2 `409 DUPLICATE_ATTENDANCE` tanpa `23505` | **Isolated E2E saja** (`BLOCKED`) |
| **C14** | T1 `ROLLBACK` saat T2 menunggu | T2 berhasil memasangkan | **Isolated E2E saja** (`BLOCKED`) |
| **C15** | Backstop: dua INSERT langsung `paired_check_in_id` sama di DB terisolasi | Kedua gagal `23505` pada `attendances_paired_check_in_uidx` → dipetakan `409 DUPLICATE_ATTENDANCE` | **Isolated E2E saja** (`BLOCKED`) |
| **C16** | Static/mock: query penguncian memuat keenam predicate + `FOR UPDATE OF ci`; urutan statement `BEGIN → lock → already-paired → INSERT → COMMIT`; tidak ada `EXISTS` di dalam query explicit yang mengunci; tidak ada `SKIP LOCKED` | PASS | Static unit + Mock client recorder |
| **C17** | Auto-pairing paralel pada Check-In terbuka yang sama | Tepat satu sukses; lainnya `409 DUPLICATE_ATTENDANCE` | **Isolated E2E saja** (`BLOCKED`) |

**Batas pembuktian:** unit/mock dapat membuktikan bentuk query, urutan statement, mapping error, dan keseragaman respons; **perilaku lock nyata, EvalPlanQual, unique index backstop, dan race condition hanya dapat dibuktikan pada isolated database E2E** yang saat ini `BLOCKED` (Bagian 13).

---

## 9. Audit Trail dan Data Integrity **[REVISI E]**

### 9.1 Klasifikasi Eksplisit Status Append-Only Tabel `approvals`

Sesuai temuan independent review, blueprint ini **TIDAK** mengklaim `approvals` bersifat *immutable secara absolut di level database*. Empat lapisan integritas dibedakan secara eksplisit:

| Lapisan Integritas | Status Klasifikasi | Bukti Aktual & Analisis |
|---|---|---|
| **1. Application-level append-only** | **`VERIFIED`** | Inspeksi menyeluruh `server/**` menunjukkan hanya terdapat `INSERT INTO approvals` (`server/routes/field.mjs:1936, 1942, 2054, 2070`). Terdapat **0** statement `UPDATE approvals` maupun `DELETE FROM approvals` di seluruh source code aplikasi. Gate 3.2 mewajibkan invariant ini dipertahankan (serta diawasi oleh static test guard pada `tests/`). |
| **2. Database-enforced immutability** | **`VERIFIED` (TIDAK ADA / NOT ENFORCED)** | Inspeksi `db/009_field_core.sql:211-224` dan `db/012_attendance_contract_v2.sql` membuktikan bahwa tabel `approvals` **tidak memiliki** trigger `BEFORE UPDATE` / `BEFORE DELETE` maupun `RULE` penolakan mutasi. Ini berbeda dengan `dev_audit_logs` pada `db/006_dev_console.sql:20-38` yang memiliki `prevent_dev_audit_logs_mutation()`, `trg_dev_audit_logs_no_update`, dan `trg_dev_audit_logs_no_delete`. |
| **3. Privilege database yang dapat `UPDATE`/`DELETE`** | **`NOT VERIFIED` (detail role runtime penuh) / RISIKO TINGGI** | Koneksi aplikasi (`db/connect.mjs`) memakai `DATABASE_URL` ke database `postgres` Supabase DEVELOPMENT (`VERIFIED`). Detail `GRANT`/`pg_roles` role koneksi runtime belum diaudit menyeluruh pada sesi read-only ini (`NOT VERIFIED`), namun secara default role pemilik tabel (`postgres`) di Supabase memiliki privilege penuh `UPDATE`/`DELETE` dan kemampuan bypass RLS. Oleh karena itu, koneksi DB langsung atau SQL injection/admin console masih mampu mengubah/menghapus baris `approvals`. |
| **4. Trigger / Mekanisme Proteksi Database** | **`RECOMMENDED` (Fase/Migration Terpisah) / `OPEN OWNER DECISION` (`OOD-3.2-3`)** | Untuk mencapai *database-enforced immutability*, direkomendasikan pada migration terpisah pasca-Gate 3.2 (misalnya Migration 013 khusus hardening audit) untuk menambahkan trigger `trg_approvals_no_update` dan `trg_approvals_no_delete` (mengikuti pola `db/006_dev_console.sql:21-38`) serta memisahkan DB role aplikasi dengan privilege minimal (`SELECT, INSERT` pada `approvals`, tanpa `UPDATE`/`DELETE`). **Tidak dibuat migration baru dalam tugas revisi ini.** |

### 9.2 Aturan Penulisan `approvals` & `change_payload` (`VERIFIED` + `RECOMMENDED`)

1. **Atomisitas Transaksi:** Setiap transisi yang mengubah status review atau melakukan reopen/correction/resubmit wajib mengeksekusi `UPDATE attendances` dan `INSERT INTO approvals` dalam **satu transaksi DB yang sama** (`BEGIN ... COMMIT`).
2. **Kontrak `approvals.change_payload` (`VERIFIED` Keputusan Owner):**
   - `action IN ('submitted', 'approved', 'rejected')` → `change_payload` **WAJIB `NULL`**.
   - `action = 'revised'` → `change_payload` **WAJIB berisi objek JSON terstruktur** (`NOT NULL`):
     - Untuk `review_reopen`:
       ```json
       {
         "operation": "review_reopen",
         "previousStatus": "approved",
         "newStatus": "pending",
         "reason": "Salah verifikasi jam pulang"
       }
       ```
     - Untuk `data_correction`:
       ```json
       {
         "operation": "data_correction",
         "actorScope": "supervisor_project" | "admin_reopen_cycle",
         "changedFields": ["clientTimestamp", "sourceReference"],
         "before": { "clientTimestamp": "2026-12-08T01:00:00.000Z", "sourceReference": "LOG-01" },
         "after": { "clientTimestamp": "2026-12-08T01:15:00.000Z", "sourceReference": "LOG-01-REV" },
         "reason": "Koreksi jam sesuai daftar hadir fisik"
       }
       ```
     - Untuk `operator_resubmit`:
       ```json
       {
         "operation": "operator_resubmit",
         "previousStatus": "rejected",
         "newStatus": "pending",
         "changedFields": ["clientTimestamp", "sourceReference"],
         "before": { "clientTimestamp": "...", "sourceReference": "..." },
         "after": { "clientTimestamp": "...", "sourceReference": "..." },
         "reason": "Perbaikan nomor referensi sesuai catatan supervisor"
       }
       ```
3. **Direct Authority Recording:** Pencatatan langsung `recorded_by_authority` (`supervisor_entry` / `admin_reconciliation`) **tidak** menulis pasangan palsu `submitted → approved` di `approvals`. Rekam jejak otoritas langsung tersimpan pada `attendances.recorded_by`, `attendance_source`, `verification_level = 'manual_recorded'`, `review_status = 'recorded_by_authority'`, dan `source_reference`.

---

## 10. Correction dan Revision Semantics **[REVISI F + OOD-3.2-2 `LOCKED` + CONCURRENCY `LOCKED`]**

### 10.1 Batas Ketat Field yang Boleh Dikoreksi di Gate 3.2 (`LOCKED` — OOD-3.2-2 Option A)

Operasi correction dan resubmission pada Gate 3.2 **DIBATASI KETAT** hanya pada dua field berikut (`LOCKED` — OOD-3.2-2 Option A):
1. **`clientTimestamp`** (ISO-8601 timestamp valid)
2. **`sourceReference`** (string non-kosong setelah trim)

Minimal salah satu dari dua field tersebut harus berubah dari nilai sebelumnya (jika tidak ada perubahan aktual → `400 NO_EFFECTIVE_CHANGE`). Identity correction dan cross-date correction **tidak termasuk Gate 3.2**; mekanisme *void + recreate* dapat dirancang terpisah pada fase mendatang (`LOCKED`).

### 10.2 Field Identitas & Integritas yang DILARANG Diubah (`LOCKED` — OOD-3.2-2 Option A)

Jika payload correction/resubmit menyertakan atau mencoba mengubah salah satu field berikut, server **WAJIB MENOLAK (`400 IMMUTABLE_FIELD_FORBIDDEN`)**:
- `employeeId` / `employee_id`
- `assignmentId` / `assignment_id` / `projectId`
- `companyId` / `company_id`
- `attendanceType` / `attendance_type`
- `pairedCheckInId` / `paired_check_in_id`
- `attendanceMethod`, `attendanceSource`, `verificationLevel`, `reviewStatus` (diubah hanya oleh state transition sah), `recordedBy`, `clientEventId`, `id`, `revisionNo`

#### Validasi Integritas Lanjutan saat `clientTimestamp` Dikoreksi (`LOCKED` & `RECOMMENDED`)
- **Batas Future Timestamp / Clock Skew (`VERIFIED` konstanta eksisting + `RECOMMENDED` penerapan di `/correct`):** `newClientTimestamp` wajib memenuhi `newClientTsMs <= Date.now() + FIELD_FUTURE_TIMESTAMP_SKEW_MS` (5 menit, `VERIFIED` di `server/fieldLogic.mjs:9`; bila melampaui → **`422 FUTURE_TIMESTAMP_NOT_ALLOWED`**) serta `work_date` wajib berada dalam rentang aktif assignment (`isWorkDateWithinAssignmentRange(workDate, assignment.start_date, assignment.end_date)`, `VERIFIED` di `server/routes/field.mjs:427`).
- Jika record bertipe `check_out`: `newClientTimestamp` wajib tetap `> pairedCheckIn.client_timestamp` dan `<= pairedCheckIn.client_timestamp + 18 jam` (`FIELD_OPEN_CHECKIN_MAX_HOURS`).
- Jika record bertipe `check_in` dan **sudah memiliki `check_out` terpasang**: `newClientTimestamp` wajib tetap `< pairedCheckOut.client_timestamp` dan `(pairedCheckOut.client_timestamp - newClientTimestamp) <= 18 jam`.
- **Batas lintas hari (`work_date`) (`LOCKED` — OOD-3.2-2 Option A, dibedakan per `attendance_type` agar kompatibel dengan overnight inheritance Bagian 8.5):**
  - **`check_in`:** `toWorkDate(newClientTimestamp, assignment.timezone)` wajib tetap sama dengan `existing.work_date` (bila berubah → **`422 WORK_DATE_CHANGE_NOT_ALLOWED`** + atomic rollback).
  - **`check_out`:** `work_date` tetap mewarisi `ci.work_date` (tidak dihitung ulang ke tanggal Check-Out); wajib memenuhi `newClientTimestamp > ci.client_timestamp`, `(newClientTimestamp - ci.client_timestamp) <= 18 jam`, **dan** tanggal lokal Check-Out `toWorkDate(newClientTimestamp, assignment.timezone)` tidak boleh bergeser dari `toWorkDate(existing.client_timestamp, assignment.timezone)` (bila bergeser → **`422 WORK_DATE_CHANGE_NOT_ALLOWED`** + atomic rollback).
  - Identity correction serta cross-date correction berada di luar scope Gate 3.2 (mekanisme *void + recreate* ditunda ke fase mendatang).
- Seluruh validasi hubungan Check-In/Check-Out di atas wajib dieksekusi **pasca-lock** sesuai kontrak konkurensi pada Bagian 10.6 (`LOCKED REQUIREMENT`).

### 10.3 Siapa yang Boleh Melakukan Correction, Kondisi Status, & Hubungan dengan `review_reopen`

1. **Supervisor (`data_correction` atas `recorded_by_authority`):**
   - **Aktor:** Supervisor proyek (OOD-3 BOTH: `supervisor_username` ATAU active `field_role = 'supervisor_engineer'` pada `project_id` dan `company_id` yang sama, `status = 'active'`).
   - **Syarat status:** `review_status === 'recorded_by_authority'` (`attendance_method === 'traditional'`).
   - **Hubungan dengan `review_reopen`:** Tidak memerlukan `review_reopen` (karena `recorded_by_authority` bukan hasil siklus review `approved`/`rejected`).
   - **Efek:** `review_status` tetap `recorded_by_authority`; `revision_no` bertambah `+1`; menulis `approvals` (`action = 'revised'`, `change_payload.operation = 'data_correction'`).

2. **Admin/HR Tenant (`data_correction` setelah `review_reopen`):**
   - **Aktor:** Admin/HR pada `company_id` yang sama (verified-provenance explicit membership / active JIT elevation, Bagian 5.3).
   - **Syarat status & Deterministic Audit Query (`RECOMMENDED`):** `review_status === 'pending'` **DAN** baris audit terbaru pada `approvals` untuk `(entity_type = 'attendance', entity_id = a.id)` diambil dengan pengurutan deterministik yang tidak hanya bergantung pada `created_at` (karena timestamp dapat identik):
     ```sql
     SELECT id, revision_no, action, change_payload, created_at
       FROM approvals
      WHERE entity_type = 'attendance'
        AND entity_id   = $1
      ORDER BY revision_no DESC, created_at DESC, id DESC
      LIMIT 1;
     ```
     *(Seluruh kolom `revision_no`, `created_at`, `id` `VERIFIED` pada `db/009_field_core.sql:211-221`.)* Baris terbaru tersebut wajib memiliki `action = 'revised'` dengan `change_payload->>'operation' IN ('review_reopen', 'data_correction')` di dalam siklus reopen aktif sejak `review_reopen` terakhir sebelum adanya `approved`/`rejected` baru.
   - **Larangan Eksplisit (Owner Locked Decision Opsi A Strict):** Admin/HR **DILARANG** melakukan `data_correction` secara langsung pada `recorded_by_authority` — **termasuk catatan `admin_reconciliation` yang dibuat oleh Admin/HR itu sendiri** → `403 ADMIN_CORRECTION_REQUIRES_REOPEN`.
   - **Hubungan dengan `review_reopen`:** Siklus reopen dimulai saat Admin/HR menjalankan `POST /attendances/reopen` pada record final (`approved`/`rejected` → `pending`). Selama record masih `pending` di siklus reopen tersebut, Admin/HR boleh melakukan `data_correction` (status **tetap `pending`**, tidak otomatis menjadi `approved`). **Aktor yang melakukan `data_correction` pada siklus reopen aktif tersebut diblokir dari `POST /attendances/review` (`403 SELF_APPROVAL_FORBIDDEN`, Bagian 6.3)** agar tidak dapat menyetujui hasil koreksinya sendiri. Begitu reviewer sah lain mengeksekusi `approved`/`rejected`, siklus reopen tertutup dan Admin/HR tidak dapat melakukan koreksi lagi tanpa `review_reopen` baru.

3. **Operator Komputer (`operator_resubmit`):**
   - **Aktor:** Operator Komputer yang tercatat sebagai `recorded_by` pada proposal tersebut (`lower(a.recorded_by) === lower(caller.username)`) dalam project & tenant scope aktif.
   - **Syarat status:** `attendance_source === 'operator_proposal'` **DAN** `review_status === 'rejected'`.
   - **Hubungan dengan `review_reopen`:** Tidak menggunakan `review_reopen` (Operator dilarang memanggil `review_reopen`).
   - **Efek:** `review_status` berubah dari `rejected` → `pending`; `reviewed_by/reviewed_at/review_reason` direset `NULL`; `revision_no` bertambah `+1`; menulis `approvals` (`action = 'revised'`, `change_payload.operation = 'operator_resubmit'`).

4. **Record di Luar Scope Gate 3.2:**
   - `recorded_direct` dan `legacy_recorded` **ditolak** untuk semua operasi `data_correction`, `review_reopen`, maupun `operator_resubmit` (`409 UNSUPPORTED_CORRECTION_STATE`).

### 10.4 Mekanisme `revision_no` & Penyimpanan Histori (`RECOMMENDED`)

- **Single Source of Truth:** `attendances.revision_no` (integer mulai dari `1`, dibatasi `CHECK (revision_no >= 1)` di Migration 012 `VERIFIED`).
- **Kenaikan Atomik:** Hanya operasi mutasi revisi (`review_reopen`, `data_correction`, `operator_resubmit`) yang menaikkan `attendances.revision_no = attendances.revision_no + 1` di bawah kunci `SELECT ... FOR UPDATE OF a`. Nilai baru tersebut langsung disalin ke `approvals.revision_no`.
- **Review Normal:** `approved` dan `rejected` **tidak** menaikkan `revision_no`; keduanya merekam keputusan atas `revision_no` yang sedang direview.
- **Histori Lengkap:** Setiap perubahan tersimpan sebagai baris baru pada `approvals` (append-only di level aplikasi) lengkap dengan `before`/`after` JSON pada `change_payload`, `actor_username`, `remarks`, dan `created_at`.

### 10.5 Perbedaan `data_correction` vs `operator_resubmit`

| Dimensi | `data_correction` (Supervisor) | `data_correction` (Admin/HR Reopen Cycle) | `operator_resubmit` (Operator Komputer) |
|---|---|---|---|
| **Aktor Sah** | Supervisor proyek (OOD-3 BOTH + tenant) | Admin/HR tenant | Operator pemilik proposal (`recorded_by`) |
| **Status Awal** | `recorded_by_authority` | `pending` (wajib dalam active `review_reopen` cycle) | `rejected` (`operator_proposal` saja) |
| **Status Akhir** | `recorded_by_authority` | `pending` (menunggu review ulang) | `pending` (masuk antrean review ulang) |
| **Perlu `review_reopen`?** | Tidak | **Wajib** (active cycle) | Tidak |
| **Field Boleh Diubah** | `clientTimestamp`, `sourceReference` | `clientTimestamp`, `sourceReference` | `clientTimestamp`, `sourceReference` |
| **`revision_no`** | `+ 1` | `+ 1` | `+ 1` |
| **`approvals.action`** | `'revised'` | `'revised'` | `'revised'` |
| **`change_payload.operation`** | `'data_correction'` | `'data_correction'` | `'operator_resubmit'` |

### 10.6 Unified Transaction & Concurrency Contract untuk Pairing & Koreksi Timestamp (`LOCKED REQUIREMENT`)

Seluruh operasi yang membentuk atau memvalidasi relasi pasangan Check-In/Check-Out dalam scope Gate 3.2 — **(1) Auto-pairing Check-Out**, **(2) Explicit pairing Check-Out**, **(3) Correction Check-In**, dan **(4) Correction Check-Out** — wajib mengikuti **satu protokol locking yang konsisten** (`check_in` terlebih dahulu, lalu `check_out`). Tidak ada jalur lain di Gate 3.2 yang diizinkan membuat atau mengubah `paired_check_in_id`.

1. **Satu Transaksi Atomik (`BEGIN ... COMMIT/ROLLBACK`):** Penguncian target attendance, penguncian paired attendance terkait, post-lock re-read & revalidation, `UPDATE attendances`, dan `INSERT INTO approvals` wajib dijalankan dalam **satu transaksi database**.
2. **Deterministic Lock Order (`check_in` → `check_out`):**
   - **Auto-pairing & Explicit pairing Check-Out (Bagian 8.3):** Mengunci baris parent `check_in` (`FOR UPDATE OF ci`) terlebih dahulu → memeriksa *already-paired* pasca-lock → menyisipkan `check_out`.
   - **Correction Check-In (`target = check_in`):**
     1. Kunci baris parent `check_in` terlebih dahulu: `SELECT ... FROM attendances a JOIN project_assignments pa ON pa.id = a.assignment_id WHERE a.id = $targetId AND a.attendance_type = 'check_in' FOR UPDATE OF a`.
     2. Kunci baris `check_out` pasangan (jika sudah ada) pada snapshot pasca-lock: `SELECT ... FROM attendances co WHERE co.paired_check_in_id = $targetId FOR UPDATE OF co`.
   - **Correction Check-Out (`target = check_out`):**
     1. Identifikasi `paired_check_in_id` milik target.
     2. Kunci baris parent `check_in` **terlebih dahulu**: `SELECT ... FROM attendances ci WHERE ci.id = $pairedCheckInId AND ci.attendance_type = 'check_in' FOR UPDATE OF ci`.
     3. Kunci baris target `check_out` **kedua**: `SELECT ... FROM attendances co JOIN project_assignments pa ON pa.id = co.assignment_id WHERE co.id = $targetId AND co.paired_check_in_id = $pairedCheckInId FOR UPDATE OF co`.
3. **Serialisasi Kondisi "Belum Ada Check-Out" saat Correction Check-In:**
   - Mengapa mengunci baris parent `check_in` menyerialisasi pairing Check-Out yang datang bersamaan? Karena **seluruh** jalur pairing Check-Out (baik auto-pairing maupun explicit pairing, Bagian 8.3) **diwajibkan memperoleh `FOR UPDATE OF ci` pada baris parent `check_in` yang sama sebelum melakukan check & `INSERT` Check-Out**.
   - Konsekuensi serialisasi pada PostgreSQL:
     - **Kasus 1 (Correction Check-In memperoleh lock lebih dulu):** Transaksi pairing Check-Out yang datang bersamaan akan **memblokir/menunggu pada lock baris parent `check_in`** hingga Correction Check-In `COMMIT`/`ROLLBACK` — sehingga tidak ada Check-Out baru yang dapat disisipkan secara paralel terhadap timestamp Check-In lama. Setelah Correction Check-In `COMMIT`, pairing Check-Out melanjutkan dan membaca `client_timestamp` Check-In terbaru.
     - **Kasus 2 (Pairing Check-Out memperoleh lock lebih dulu):** Transaksi Correction Check-In akan **memblokir/menunggu pada lock baris parent `check_in`** hingga Pairing Check-Out `COMMIT`. Setelah memperoleh lock, query langkah 2 (`SELECT ... FROM attendances co WHERE co.paired_check_in_id = $targetId FOR UPDATE OF co`) berjalan pada snapshot baru pasca-lock sehingga **pasti melihat dan mengunci Check-Out yang baru di-commit**.
   - Protokol ini **tidak** mengandalkan `NOT EXISTS` atau snapshot query sebelum lock. Unique index `attendances_paired_check_in_uidx` dan CHECK constraints berfungsi sebagai **backstop**, bukan pengganti protokol lock.
   - **Invarian implementasi wajib:** Jika terdapat jalur mana pun yang menyisipkan `check_out` tanpa lebih dulu mengunci parent `check_in` dengan `FOR UPDATE`, jaminan serialisasi ini runtuh — wajib diawasi oleh static/mock verification (`C16`, `T-36`).
4. **Post-Lock Re-read & Revalidation Wajib:** Setelah seluruh lock diperoleh, server wajib membaca ulang dari baris terkunci:
   - `client_timestamp` kedua record (bila pasangan ada), `work_date`, `revision_no`, `review_status`, serta `assignment.timezone`.
   - **Optimistic Concurrency Guard (`expectedRevisionNo`, `RECOMMENDED`):** Apabila payload menyertakan field opsional `expectedRevisionNo` (integer >= 1) dan nilai `expectedRevisionNo !== a.revision_no` pada baris yang sudah dikunci `FOR UPDATE`, server wajib melakukan atomic `ROLLBACK` dan menolak dengan **`409 STALE_REVISION_CONFLICT`** untuk mencegah *lost update* antar koreksi yang berdekatan.
   - Verifikasi status review & otorisasi aktor masih berlaku pasca-lock (termasuk active reopen cycle untuk Admin/HR via query deterministik Bagian 10.3).
   - Verifikasi future timestamp (`newClientTsMs <= Date.now() + FIELD_FUTURE_TIMESTAMP_SKEW_MS`, `VERIFIED` di `server/fieldLogic.mjs:9` → `422 FUTURE_TIMESTAMP_NOT_ALLOWED`) dan rentang tanggal aktif assignment (`isWorkDateWithinAssignmentRange`).
   - Verifikasi `effectiveCheckOutTs > effectiveCheckInTs` (`400 VALIDATION_ERROR`).
   - Verifikasi `(effectiveCheckOutTs - effectiveCheckInTs) <= 18 jam` (`FIELD_OPEN_CHECKIN_MAX_HOURS`; bila gagal → `422 INVALID_PAIRED_CHECK_IN`).
   - Verifikasi batas lintas hari (`LOCKED` OOD-3.2-2 Option A, selaras overnight inheritance Bagian 8.5):
     - Untuk **`check_in`**: `toWorkDate(newClientTimestamp, assignment.timezone) === existing.work_date` (bila berubah → **`422 WORK_DATE_CHANGE_NOT_ALLOWED`**).
     - Untuk **`check_out`**: `work_date` tetap mewarisi `ci.work_date` (tidak dihitung ulang ke tanggal Check-Out), dan `toWorkDate(newClientTimestamp, assignment.timezone) === toWorkDate(existing.client_timestamp, assignment.timezone)` (bila bergeser → **`422 WORK_DATE_CHANGE_NOT_ALLOWED`**).
   - `UPDATE attendances` (`client_timestamp`, `source_reference`, `revision_no + 1`) dan `INSERT INTO approvals` (`action = 'revised'`, `change_payload`) dijalankan dalam transaksi yang sama.
5. **Invarian Lock `review` & `reopen` (Bebas Siklus Deadlock):**
   - `POST /api/v1/field/attendances/review` dan `POST /api/v1/field/attendances/reopen` **hanya mengunci satu baris target** (`SELECT ... FROM attendances a ... FOR UPDATE OF a`) dan **DILARANG mengunci baris pasangan** (Check-In/Check-Out terkait).
   - Karena kedua endpoint tersebut tidak pernah mengambil lock kedua, secara matematis tidak mungkin terbentuk siklus *circular wait* (deadlock) terhadap protokol dual-lock `check_in` → `check_out`.
6. **Deadlock, Lock Timeout, Rollback, & Retry:**
   - Deterministic lock order `check_in` → `check_out` meminimalkan deadlock.
   - Jika tetap terjadi deadlock (`40P01`), lock timeout (`55P03`, apabila `lock_timeout` dikonfigurasi), atau kegagalan validasi apa pun → **atomic `ROLLBACK` penuh** (0 perubahan pada `attendances` dan `approvals`).
   - **Tidak ada auto-retry yang dikarang** pada `POST /api/v1/field/attendances/correct` (mengembalikan error transien agar pemanggil menentukan aksi). `retryable: true` hanya berlaku pada item `POST /api/v1/field/sync/batch` yang sudah idempotent via `sync_logs`.
7. **Batas Klaim (`NOT VERIFIED` hingga Isolated E2E):** Unit/mock/static test hanya membuktikan bentuk SQL, urutan lock yang dirancang, dan mapping error. **Bukti bebas race condition nyata hanya dapat dinyatakan setelah isolated PostgreSQL E2E (Gate 3.2F, saat ini `BLOCKED`).** Perilaku konkurensi PostgreSQL runtime saat ini berstatus **`NOT VERIFIED`**.

---

## 11. Dashboard Metrics **[REVISI G]**

### 11.1 Kontrak Response `GET /api/v1/field/summary` (`RECOMMENDED`)

Endpoint eksisting `GET /api/v1/field/summary` (`server/routes/field.mjs:2147-2238` `VERIFIED`) mengembalikan objek `summary`. Untuk menjaga **100% backward compatibility** sekaligus menegakkan pemisahan metrik (Keputusan D3 & Revisi G):

```json
{
  "ok": true,
  "summary": {
    "checkIns": 42,
    "checkOuts": 39,
    "timesheetsDraft": 3,
    "timesheetsSubmitted": 5,
    "timesheetsApproved": 18,
    "timesheetsRejected": 1,
    "totalMinutes": 9600,
    "attendanceBreakdown": {
      "recognized": { "total": 60, "checkIns": 31, "checkOuts": 29 },
      "pending":    { "total": 10, "checkIns": 5,  "checkOuts": 5 },
      "rejected":   { "total": 3,  "checkIns": 2,  "checkOuts": 1 },
      "legacy":     { "total": 8,  "checkIns": 4,  "checkOuts": 4 },
      "byReviewStatus": {
        "recorded_direct": 36,
        "recorded_by_authority": 14,
        "auto_verified": 0,
        "approved": 10,
        "pending": 10,
        "rejected": 3,
        "legacy_recorded": 8
      }
    }
  }
}
```

### 11.2 Definisi Tegas Setiap Metrik & State yang Masuk (`RECOMMENDED`)

| Field | Definisi & Makna | `review_status` yang Termasuk | Catatan Kompatibilitas & Kebijakan |
|---|---|---|---|
| `summary.checkIns` *(legacy v1)* | Total mentah seluruh baris `attendances` dengan `attendance_type = 'check_in'` dalam tenant/scope pemanggil | **Semua 7 status** (raw count, termasuk `pending`, `rejected`, `legacy_recorded`) | Dipertahankan apa adanya agar konsumen v1 tidak rusak. **TIDAK BOLEH** dilabeli sebagai recognized, verified, atau valid secara otomatis. |
| `summary.checkOuts` *(legacy v1)* | Total mentah seluruh baris `attendances` dengan `attendance_type = 'check_out'` dalam tenant/scope pemanggil | **Semua 7 status** (raw count, termasuk `pending`, `rejected`, `legacy_recorded`) | Sama seperti `checkIns` — makna field lama tidak diubah diam-diam. |
| `attendanceBreakdown.recognized` | Absensi yang **diakui secara sah** oleh kontrak bisnis SiDANDI | `recorded_direct`, `recorded_by_authority`, `approved`, `auto_verified` | Memenuhi Keputusan D3: **TIDAK** memasukkan `legacy_recorded`, `pending`, maupun `rejected`. `auto_verified` dicadangkan untuk jalur terverifikasi otomatis masa depan (bernilai 0 pada Gate 3.2). |
| `attendanceBreakdown.pending` | Absensi yang masih menunggu keputusan review | `pending` | Mencakup offline sync pending, operator proposal pending, dan record hasil `review_reopen` yang belum direview ulang. |
| `attendanceBreakdown.rejected` | Absensi yang ditolak reviewer | `rejected` | Terpisah tegas dari `recognized` dan `pending`. |
| `attendanceBreakdown.legacy` | Absensi historis pra-Migration 012 | `legacy_recorded` | Tetap terbaca dan transparan, tetapi **terpisah total dari `recognized`**. |
| `attendanceBreakdown.byReviewStatus` | Rincian eksak per state untuk analitik & UI | 7 kunci eksplisit: `recorded_direct`, `recorded_by_authority`, `auto_verified`, `approved`, `pending`, `rejected`, `legacy_recorded` | Invariant matematis: `sum(byReviewStatus) === checkIns + checkOuts`, dan `recognized.total === recorded_direct + recorded_by_authority + auto_verified + approved`. |

### 11.3 Isolasi Tenant & Otorisasi pada Dashboard Summary **[REVISI B & G + SCOPE `LOCKED`]**

- Klausa `if (!userCtx.isDev)` pada `server/routes/field.mjs:2166` (`VERIFIED`) **DIHAPUS**.
- Query agregasi `attendances` dan `timesheets` **selalu** menerapkan filter tenant & scope pemanggil secara konsisten:
  - **Admin/HR tenant:** `a.company_id = ANY($attendanceAdminCompanyIds::text[])` — berasal dari `resolveAttendanceTenantScope()` (**hanya** `provenanceStatus === 'verified_explicit'`; active JIT elevation tidak memperbaiki membership dasar `unverified_historical`; tanpa *implicit promotion*, Bagian 5.3), **bukan** `userCtx.adminCompanyIds`. Admin/HR tanpa membership terverifikasi menerima hasil kosong (`0`) untuk jalur tenant-wide sampai `OOD-3.2-4` selesai.
  - **Supervisor (OOD-3 BOTH) & Operator Proyek (`LOCKED`):** ditentukan langsung oleh `project_assignments` aktif (`status = 'active'`) yang terikat pada `project_id`, `company_id` yang sama dengan attendance (`a.company_id = pa.company_id`), dan kewenangan pengguna (`lower(pa.supervisor_username) = lower($username)` ATAU active assignment pengguna pada `(pa.project_id, pa.company_id)` dengan `field_role IN ('supervisor_engineer', 'operator_komputer')`). **Tidak diperlukan** tambahan `account_companies` membership bagi Supervisor/Operator; project assignment tetap tidak pernah boleh melewati batas `company_id`.
  - **Employee biasa:** tidak mengandalkan `a.employee_id = $employeeId` sendirian sebagai pembatas tenant; query wajib mengikat identitas employee dengan assignment & company binding (`a.employee_id = $employeeId AND pa.employee_id = $employeeId AND a.company_id = pa.company_id`), serta konsisten dengan composite FK `(assignment_id, company_id, employee_id)` → `project_assignments (id, company_id, employee_id)` (`db/009_field_core.sql:133-134`, `VERIFIED`).
- Jika pemanggil tidak memiliki satupun scope valid (fail-closed) → kembalikan seluruh counter `0` dengan `attendanceBreakdown` terstruktur bernilai `0` (bukan data lintas tenant!).

---

## 12. Backward Compatibility

Verifikasi kompatibilitas tiga lapis (`VERIFIED` + `RECOMMENDED`):

| Lapisan | Bukti / Rancangan | Status |
|---|---|---|
| **1. Schema Database** | Seluruh 11 kolom baru Migration 012 bersifat aditif dengan default aman (`legacy_unknown`/`legacy_recorded`/`revision_no = 1`) atau nullable; 21 kolom lama `attendances` dan 9 kolom lama `approvals` tidak diubah tipe maupun namanya (`db/012_attendance_contract_v2.sql`). | `VERIFIED` |
| **2. API & Klien `SiDANDI-Field` (`bac40a0`)** | Inspeksi `D:\DANDI2\SiDANDI-Field\src\services\attendanceService.ts` menunjukkan `parseAttendanceRecord()` dan `syncAttendanceBatch()` memetik properti secara eksplisit dan aman mengabaikan properti tambahan (`review_status`, `paired_check_in_rejected`, `derived_warnings`, `retryable`, `attendanceBreakdown`). Request legacy `POST /attendances` tanpa dimensi baru otomatis dinormalisasi menjadi online digital non-biometric (`recorded_direct`). | `VERIFIED` |
| **3. Business Logic Eksisting (Timesheets, Media, Auth)** | `evaluateTimesheetReviewAuth` (`server/fieldLogic.mjs:185-223`), route timesheets (`server/routes/field.mjs:1743-2091`), media upload R2, dan auth session tidak diubah perilakunya dalam Gate 3.2. Field lama `summary.checkIns` & `summary.checkOuts` tetap mempertahankan semantik raw count v1. | `VERIFIED` / `RECOMMENDED` |

---

## 13. E2E Isolation Strategy **[REVISI D + TEMUAN D FINAL]**

### 13.1 Verifikasi Kondisi Aktual

| # | Fakta | Status |
|---|---|---|
| 1 | Supabase aktif adalah **database DEVELOPMENT persisten bersama** yang juga melayani Render DEVELOPMENT. | `VERIFIED` |
| 2 | `db/connect.mjs` `resolveDatabasePoolConfig(env)` hanya membaca `env.DATABASE_URL` (`L246-249`); `createPool(env = process.env)` menerima objek env (`L304`). Belum ada dukungan `TEST_DATABASE_URL`. | `VERIFIED` |
| 3 | Repository belum memiliki dedicated test database, `TEST_DATABASE_URL`, schema test, marker target test, atau harness `tests/e2e/`. Keberadaan infrastruktur di luar repository belum dibuktikan. | `VERIFIED` (repo) / `NOT VERIFIED` (di luar repo) |
| 4 | **Koreksi:** `tests/field-live-pg.test.mjs` sudah ada dan menulis ke Supabase DEVELOPMENT via `DATABASE_URL` (`L1-3`, `createPool()` `L81`), membuat employee/project dengan tenant operasional `nkp`/`phl` (`L97-118`), guard hanya `DATABASE_URL` ada + `NODE_ENV !== 'production'` (`L82-83`), cleanup di `after()` menelan error dengan `.catch(() => {})` (`L194-218`), dan termasuk glob `npm test` (`package.json:10`). | `VERIFIED` |
| 5 | Migration 001–012 **tidak** membuat `employees` dan `projects` (dibuat oleh boot `preview-server.mjs:754, 779` dan `db/bootstrap-core-tables.mjs:17, 39`), padahal 009 mereferensikannya (`009:8`, `009:59`). Database baru memerlukan `node db/bootstrap-core-tables.mjs` sebelum `npm run db:migrate` (header `bootstrap-core-tables.mjs:1-10`, yang hanya menyebut 001..009). Eksekusi penuh 001–012 pada database baru belum pernah dibuktikan. | `VERIFIED` (urutan) / `NOT VERIFIED` (eksekusi penuh) |
| 6 | Migration 005 (`005:12-16`) dan boot `runEnsureMultiCompanyTables()` (`tenantIsolation.mjs:22-26`) menanam baris company `nkp`/`phl`. Pada database test, ID ini muncul sebagai seed, sehingga fixture wajib memakai ID company test tersendiri. | `VERIFIED` |

### 13.2 Audit Kompatibilitas Ephemeral Schema

| # | Pemeriksaan | Temuan | Status |
|---|---|---|---|
| 1 | Referensi schema-qualified ke `public` | `009:23 to_regclass('public.projects')`, `011:17 to_regclass('public.project_assignments')`, `012:31 to_regclass('public.attendances')`, dan `012:34, 50, 68, 83, 101, 111, 121, 131, 141, 151 'public.attendances'::regclass`. Pada schema test, guard ini memeriksa tabel `public`: jika `public.attendances` tidak ada, blok constraint 012 **dilewati diam-diam** (test schema tanpa CHECK/FK → hasil test palsu-hijau); jika ada (DB yang sama dengan Development), pemeriksaan `pg_constraint` mengarah ke tabel `public`. | `VERIFIED` — **tidak kompatibel** |
| 2 | Lookup `pg_constraint` tanpa filter schema | `009:24, 29, 34, 39` memeriksa `conname` saja; pada DB yang sudah memiliki objek `public` dengan nama sama, penambahan constraint ke schema test dilewati. | `VERIFIED` — **tidak kompatibel pada DB bersama** |
| 3 | `schema_migrations` | Dibuat tanpa kualifikasi schema di `db/migrate.mjs:18-20`, sehingga mengikuti `search_path`. | `VERIFIED` (kode) / `NOT VERIFIED` (runtime) |
| 4 | Runner memaksa schema | `db/migrate.mjs` dan `db/connect.mjs` tidak men-set `search_path`; penyetelan via parameter `options` pada URL belum diuji terhadap sanitizer `connect.mjs:225-235`. | `NOT VERIFIED` |
| 5 | Function, trigger, sequence, extension, FK | `006:21-38` membuat function & trigger tanpa kualifikasi; identity/serial di `001:25`, `006:7, 64`, `007:3`, `008:3, 20`; tidak ada `create extension`/`gen_random_uuid` di migration; `010` memakai guard `pg_roles` untuk `anon`/`authenticated`. FK ke tabel yang tidak ada di schema test dapat terikat ke `public` bila `public` berada di `search_path`. | `NOT VERIFIED` |
| 6 | Dependency yang menulis ke `public` & cleanup | Boot `runEnsureMultiCompanyTables()` dan `ensure*Table()` tidak berkualifikasi schema; `DROP SCHEMA ... CASCADE` tidak membersihkan objek yang bocor ke `public`. | `NOT VERIFIED` |

**Kesimpulan:** ephemeral schema **tidak kompatibel** dengan migration 001–012 tanpa perubahan migration (di luar scope; Migration 013 tidak diizinkan) dan **tidak direkomendasikan**. Pada **dedicated test database**, referensi `public.` tidak bermasalah karena seluruh tabel memang berada di `public` database tersebut.

### 13.3 Keputusan Pendekatan Isolasi (`RECOMMENDED`; provisioning tetap `OPEN OWNER DECISION` `OOD-3.2-5`)

| Prioritas | Pendekatan | Status | Catatan |
|---|---|---|---|
| **1 (Rekomendasi utama)** | **Dedicated PostgreSQL test database** (instance/database terpisah dari Supabase DEVELOPMENT & Production), diakses hanya via `TEST_DATABASE_URL`, diinisialisasi `bootstrap-core-tables.mjs` → `db:migrate` | `RECOMMENDED`, **belum tersedia** | Kompatibilitas penuh 001–012 wajib dibuktikan pada provisioning pertama (`NOT VERIFIED`). |
| 2 | Ephemeral schema | **Tidak kompatibel / `NOT VERIFIED`** | Lihat 13.2; tidak boleh disebut siap. |
| 3 (Opsi terakhir) | Dedicated test tenant di database DEVELOPMENT | Hanya dengan **persetujuan eksplisit Owner** | Masih berbagi database persisten; tidak boleh menjadi default hanya karena Prioritas 1 belum tersedia. |

### 13.4 Guard Minimum Pre-Write (`RECOMMENDED`)

Seluruh guard dievaluasi **sebelum write pertama**; satu kegagalan → proses berhenti dengan exit code non-zero tanpa menulis apa pun.

| Guard | Ketentuan |
|---|---|
| **G1 — Sumber target** | `TEST_DATABASE_URL` wajib ada dan non-kosong. Harness **tidak pernah** membaca `DATABASE_URL` sebagai fallback; pool dibuat dengan `createPool({ ...envTanpaDatabaseUrl, DATABASE_URL: TEST_DATABASE_URL })`. Tolak jika `TEST_DATABASE_URL` sama dengan `DATABASE_URL` atau memiliki fingerprint host+port+database yang sama. |
| **G2 — Allowlist eksplisit** | Host, port, dan nama database target wajib cocok dengan allowlist test eksplisit (mis. `SIDANDI_E2E_DB_ALLOWLIST`). Nama database `postgres` **tidak** dianggap Production maupun Development — tidak berarti apa pun tanpa indikator lain. |
| **G3 — Identitas via koneksi aktual** | Query read-only sebelum write: `current_database()`, `inet_server_addr()`, `inet_server_port()`, serta keberadaan tabel marker target test (mis. `sidandi_test_target_marker`) berisi `target_id` yang sama dengan `SIDANDI_E2E_TARGET_ID`. Marker dibuat saat provisioning (`OOD-3.2-5`), bukan oleh harness. Marker hilang/berbeda → abort. |
| **G4 — Environment** | Resolver (Bagian 5.4) **tidak boleh** berstatus `production`; variabel `RENDER` terdefinisi → abort; wajib opt-in eksplisit `SIDANDI_E2E_ALLOW_LIVE_WRITE=1`. Environment hanya salah satu indikator, tidak pernah cukup sendirian. |
| **G5 — Tidak ada data operasional** | Setelah crash-recovery sweep, abort jika ada baris `attendances`, `approvals`, `project_assignments`, `timesheets` yang tidak terhubung ke fixture run test. |
| **G6 — Identitas fixture** | Company `e2e_<runId>_a`/`e2e_<runId>_b`, username `__e2e_<runId>_*`, kode employee/project ber-prefix sama. Dilarang memakai `nkp`, `phl`, atau akun riil; assertion memastikan setiap baris fixture memakai prefix test. |
| **G7 — Eksklusivitas** | `pg_try_advisory_lock(<konstanta E2E>)`; gagal memperoleh lock → abort (mencegah run paralel). |
| **G8 — Cleanup terverifikasi** | Hapus dalam urutan FK terbalik **tanpa menelan error**; diikuti query verifikasi `count = 0` per tabel untuk prefix run. Kegagalan cleanup → exit non-zero dan laporan sisa data. |
| **G9 — Crash recovery** | Handler `SIGINT`/`SIGTERM`/`uncaughtException` memicu cleanup; sweeper pre-run membersihkan sisa fixture ber-prefix test dari run yang terhenti. Pada dedicated test database, pemulihan akhir adalah drop & recreate database yang ada di allowlist. |
| **G10 — Pemisahan mock vs live** | Unit/mock/static tidak membuka koneksi tulis ke database live. Test live dipisah ke `tests/e2e/` dan script terpisah (mis. `test:e2e`). `tests/field-live-pg.test.mjs` direkomendasikan dikeluarkan dari glob default atau dilindungi guard yang sama pada Gate 3.2E (perubahan file test memerlukan otorisasi). |
| **G11 — Bukti anti-Production** | Unit test guard (D1–D12) membuktikan abort pada seluruh kondisi terlarang tanpa koneksi database. |

### 13.5 Status

> **`E2E LIVE-DB STATUS = BLOCKED`**
> E2E live-DB **tidak boleh dijalankan** sampai dedicated test database tersedia dan guard G1–G11 lulus. Unit/mock tests tetap dapat berjalan tanpa write ke database live. **Peringatan (`VERIFIED`):** selama `tests/field-live-pg.test.mjs` masih termasuk glob `npm test`, menjalankan `npm test` dengan `DATABASE_URL` DEVELOPMENT terpasang akan menulis ke Supabase DEVELOPMENT. Sampai dipisahkan, unit/mock dijalankan dengan daftar file eksplisit atau tanpa `DATABASE_URL`.

### 13.6 Acceptance Criteria — Temuan D

- **AC-D1:** E2E tidak pernah fallback ke database DEVELOPMENT atau Production.
- **AC-D2:** Target database diverifikasi melalui koneksi aktual (multi-indikator) sebelum test berjalan.
- **AC-D3:** Test gagal sebelum write pertama jika target tidak cocok.
- **AC-D4:** Crash recovery dan cleanup diverifikasi dengan query `count = 0`.
- **AC-D5:** Tidak ada data tenant operasional (`nkp`/`phl`) atau akun riil yang dipakai sebagai fixture.
- **AC-D6:** Ephemeral schema tidak dinyatakan kompatibel tanpa bukti.
- **AC-D7:** Dedicated test database menjadi rekomendasi utama.

### 13.7 Unit Test Matrix Guard — Temuan D (`Unit`, tanpa koneksi DB kecuali D9–D12 yang memakai mock client)

| Test | Kondisi | Hasil Wajib |
|---|---|---|
| **D1** | `TEST_DATABASE_URL` kosong/tidak ada, `DATABASE_URL` terisi | Abort; tidak ada pembuatan pool |
| **D2** | `TEST_DATABASE_URL === DATABASE_URL` | Abort |
| **D3** | Fingerprint host+port+db `TEST_DATABASE_URL` sama dengan `DATABASE_URL` meski string berbeda | Abort |
| **D4** | Target di luar allowlist | Abort |
| **D5** | Resolver `production` (E4) | Abort |
| **D6** | Variabel `RENDER` terdefinisi | Abort |
| **D7** | `SIDANDI_E2E_ALLOW_LIVE_WRITE` tidak bernilai `1` | Abort |
| **D8** | Fixture builder diminta memakai `nkp`/`phl` atau username tanpa prefix test | Error sebelum query |
| **D9** | Mock koneksi: marker tidak ada / `target_id` berbeda | Abort sebelum write pertama (recorder memastikan 0 statement tulis) |
| **D10** | Mock koneksi: data operasional terdeteksi (G5) | Abort sebelum write |
| **D11** | Mock cleanup: satu `DELETE` gagal | Exit non-zero; error tidak ditelan |
| **D12** | Mock `pg_try_advisory_lock` mengembalikan `false` | Abort |

---

## 14. Test Matrix

Seluruh test di bawah diklasifikasikan tegas antara **Unit/Mock (tanpa write ke database live; dijalankan dengan daftar file eksplisit sampai `tests/field-live-pg.test.mjs` dipisahkan dari glob `npm test`, Bagian 13.1)** vs **Isolated E2E (`npm run test:e2e` — `BLOCKED` sampai Bagian 13 terpenuhi)** (`RECOMMENDED`). Detail test Revisi Final berada di Bagian 5.3.6 (A1–A8), 5.4.6 (B1–B18), 8.7 (C1–C17), dan 13.7 (D1–D12).

| Kategori | ID | Skenario Uji | Tipe | Hasil Wajib | Referensi Revisi |
|---|---|---|---|---|---|
| **Contract & Recording** | T-01 | Online `POST /attendances` (legacy & v2 payload) tanpa foto | Unit/Mock + E2E | `recorded_direct`, `authenticated_session`, 0 baris `approvals` | Owner Locked |
| **Contract & Recording** | T-02a | Payload mengirim nilai terlarang di luar kontrak (`verification_level='supervisor_verified'`, `attendance_source='paper_sheet_import'`, atau nilai enum tidak valid) | Unit/Mock | **Ditolak eksplisit** (`400 VALIDATION_ERROR` / `400 UNSUPPORTED_ATTENDANCE_SOURCE`) | Owner D1 + Temuan B |
| **Contract & Recording** | T-02b | Payload legacy tanpa dimensi v2 pada `POST /api/v1/field/attendances` atau payload retry yang ikut mengirim metadata server-derived (`recorded_by`, `server_received_at`, `created_at`, `revision_no`) | Unit/Mock | **Diabaikan / ditimpa server** (dinormalisasi ke `digital_non_biometric` / `field_pwa_online` / `authenticated_session` / `recorded_direct` dan nilai sesi/jam server; tidak mengubah hasil otoritatif) | Temuan B |
| **Contract & Recording** | T-02c | Payload mengirim **nilai enum yang valid di DB tetapi bukan kewenangan client/endpoint** (mis. `review_status='approved'`/`'recorded_direct'`/`'recorded_by_authority'`, `verification_level='biometric_verified'`, `attendance_source='supervisor_entry'`/`'admin_reconciliation'` pada `POST /api/v1/field/attendances` atau `attendance_method='digital_non_biometric'` pada `POST /api/v1/field/sync/batch`) | Unit/Mock | **Ditolak eksplisit** (`400 VALIDATION_ERROR`) — nilai enum valid tidak boleh ditetapkan client *(target contract; belum diimplementasikan)* | Temuan B |
| **Contract & Recording** | T-03 | Traditional by Supervisor (`supervisor_entry`) & Admin/HR (`admin_reconciliation`) | Unit/Mock + E2E | `recorded_by_authority`, `manual_recorded`, 0 baris `approvals` | Owner Locked |
| **Contract & Recording** | T-04 | Traditional by Operator Komputer (`operator_proposal`) | Unit/Mock + E2E | `pending`, `manual_recorded`, 1 baris `approvals.submitted` | Owner Locked |
| **Revisi A — Offline Review** | T-05 | **Admin/HR mencoba approve/reject offline attendance** | Unit/Mock + E2E | **`403 OFFLINE_REVIEW_SUPERVISOR_ONLY`** (tidak ada fallback!) | **Revisi A** |
| **Revisi A — Offline Review** | T-06 | Supervisor proyek lain / tenant lain mencoba approve offline attendance | Unit/Mock + E2E | `403 FORBIDDEN` / `403 TENANT_ACCESS_DENIED` | **Revisi A** |
| **Revisi A — Offline Review** | T-07 | Supervisor proyek (via `supervisor_username` DAN via `field_role='supervisor_engineer'`) mereview offline attendance non-self | Unit/Mock + E2E | `200`, `approved`/`rejected` + `approvals` (`change_payload=NULL`) | **Revisi A** + OOD-3 |
| **Revisi A — Offline Review** | T-08 | Supervisor mencoba approve/reject offline attendance miliknya sendiri (`employee_id` atau `recorded_by`) | Unit/Mock + E2E | `403 SELF_APPROVAL_FORBIDDEN` | Owner Locked |
| **Revisi A — Proposal Review** | T-09 | Review `operator_proposal` oleh Operator pemilik / Supervisor / Admin-HR | Unit/Mock + E2E | Operator → `403`; Supervisor non-self → `200`; Admin/HR → mengikuti keputusan **`OOD-3.2-1`** (fail-closed sampai diputuskan) | **Revisi A** (`OOD-3.2-1`) |
| **Revisi B — Dev & Tenant** | T-10 | Global `dev` pada `NODE_ENV=production` mencoba baca/tulis/review/reopen/correct/summary tenant tanpa membership eksplisit | Unit/Mock + E2E | **Ditolak (`403 TENANT_ACCESS_DENIED`) / `items: []` / summary `0`** (detail A1–A8, Bagian 5.3.6) | **Revisi B** + Temuan A |
| **Revisi B — Dev & Tenant** | T-11 | Resolver environment pada seluruh kombinasi `SIDANDI_ENV`/`NODE_ENV` (kosong, konflik, alias, tidak dikenal, variasi huruf/whitespace) | Unit | Sesuai truth table E1–E11 (B1–B18, Bagian 5.4.6); hanya E1 `verified_development`; otorisasi tenant identik di semua status | **Revisi B** + Temuan B |
| **Revisi B — Dev & Tenant** | T-12 | Global `dev` di verified Development mencoba approve offline attendance atau bypass self-approval atau baca lintas tenant | Unit/Mock + E2E | **Ditolak** (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY` / `403 TENANT_ACCESS_DENIED`) | **Revisi B** |
| **Revisi C — Pairing** | T-13 | Pairing lintas employee (explicit `pairedCheckInId`) | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` | **Revisi C** |
| **Revisi C — Pairing** | T-14 | Pairing lintas assignment / project | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` | **Revisi C** |
| **Revisi C — Pairing** | T-15 | Pairing lintas tenant (`company_id` berbeda) | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` (tanpa bocor UUID) | **Revisi C** |
| **Revisi C — Pairing** | T-16 | Referensi record bukan Check-In (`attendance_type='check_out'`) | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` | **Revisi C** |
| **Revisi C — Pairing** | T-17 | Referensi Check-In tidak ditemukan / invalid UUID | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` / `400 VALIDATION_ERROR` | **Revisi C** |
| **Revisi C — Pairing** | T-18 | Pairing dengan Check-In `pending` & Check-In `rejected` + cek `PAIRED_CHECK_IN_REJECTED` derived warning & review independen Check-Out | Unit/Mock + E2E | Pairing sukses; Check-Out tidak auto-rejected; read-time `paired_check_in_rejected=true` + `derived_warnings:['PAIRED_CHECK_IN_REJECTED']` | **Revisi C** |
| **Revisi C — Pairing** | T-19 | Explicit `pairedCheckInId` > 18 jam / waktu mundur / concurrent double Check-Out | Unit/Mock + E2E | `422 INVALID_PAIRED_CHECK_IN` / `400 VALIDATION_ERROR` / `409 DUPLICATE_ATTENDANCE` (OOD-4); concurrency hanya terbukti di isolated E2E (C12–C15, C17) | **Revisi C** + Temuan C |
| **Reopen & Revisi F — Correction** | T-20 | Admin/HR `review_reopen` atas `approved`/`rejected` (termasuk record terkait dirinya) | Unit/Mock + E2E | `200`, `pending`, `revision_no + 1`, `approvals.revised` (`operation='review_reopen'`) | Owner Locked |
| **Revisi F — Correction** | T-21 | Admin/HR mencoba `data_correction` langsung atas `recorded_by_authority` (termasuk milik Admin/HR sendiri) tanpa reopen | Unit/Mock + E2E | **`403 ADMIN_CORRECTION_REQUIRES_REOPEN`** | **Revisi F** + Owner A |
| **Revisi F — Correction** | T-22 | Admin/HR `data_correction` (`clientTimestamp`, `sourceReference`) di dalam active `review_reopen` cycle | Unit/Mock + E2E | `200`, status **tetap `pending`**, `revision_no + 1`, `approvals.revised` (`change_payload` before/after) | **Revisi F** |
| **Revisi F — Correction** | T-23 | Supervisor `data_correction` atas `recorded_by_authority` dalam project scope | Unit/Mock + E2E | `200`, tetap `recorded_by_authority`, `revision_no + 1`, `approvals.revised` | **Revisi F** |
| **Revisi F — Correction** | T-24 | Operator resubmit `operator_proposal` miliknya yang `rejected` | Unit/Mock + E2E | `200`, `pending`, `revision_no + 1`, `approvals.revised` (`operation='operator_resubmit'`) | **Revisi F** |
| **Revisi F — Correction** | T-25 | Correction/resubmit mencoba mengubah `employeeId`, `assignmentId`, `companyId`, `attendanceType`, atau `pairedCheckInId` | Unit/Mock | **`400 IMMUTABLE_FIELD_FORBIDDEN`** | **Revisi F** |
| **Revisi F — Correction** | T-26 | Correction/reopen pada `recorded_direct` atau `legacy_recorded` | Unit/Mock | `409 UNSUPPORTED_CORRECTION_STATE` | Owner Locked |
| **Revisi E — Audit** | T-27 | Static code guard memverifikasi 0 query `UPDATE approvals` / `DELETE FROM approvals` di seluruh `server/**` | Static Unit | PASS (application-level append-only terverifikasi) | **Revisi E** |
| **Revisi G — Dashboard** | T-28 | `GET /summary` memverifikasi legacy `checkIns`/`checkOuts` raw count tidak berubah, `legacy_recorded` keluar dari `recognized`, seluruh 7 kunci `byReviewStatus` akurat, dan isolasi tenant berlaku untuk semua role termasuk `dev` | Unit/Mock + E2E | PASS (invariant matematis & tenant isolation terpenuhi) | **Revisi G** + **Revisi B** |
| **Revisi D — E2E Guard** | T-29 | Guard pre-write E2E: tanpa `TEST_DATABASE_URL`, fallback/fingerprint sama dengan `DATABASE_URL`, di luar allowlist, marker hilang, resolver `production`, `RENDER` terdefinisi, tanpa opt-in, fixture `nkp`/`phl`, cleanup gagal, advisory lock gagal | Unit | Abort sebelum write pertama (D1–D12, Bagian 13.7) | **Revisi D** + Temuan D |
| **Offline Sync** | T-30 | Batch sync terbalik urutan Check-Out sebelum Check-In, retry idempotent, payload hash mismatch, cross-user key reuse | Unit/Mock + E2E | Sesuai tabel Bagian 7.2 | Owner Locked |
| **Temuan A — Provenance** | T-31 | Membership hanya dari auto-expansion (baris `dev` persisten/sintetis), header `X-Company-Id` spoof, query membership gagal | Unit/Mock + E2E | `403 TENANT_ACCESS_DENIED` / `[]` / `0` / `503 SERVICE_UNAVAILABLE` (A3, A4, A7) | Temuan A |
| **Temuan A — Static** | T-32 | Static guard sumber otorisasi tenant attendance | Static Unit | PASS (A6) | Temuan A |
| **Temuan C — Lock Boundary** | T-33 | Bentuk query penguncian & urutan statement | Static Unit + Mock | PASS (C16) | Temuan C |
| **Temuan D — Separation** | T-34 | Eksekusi unit/mock default tidak membuka koneksi tulis ke database live | Static/Unit | **`BLOCKED / PENDING AUTHORIZATION`** — tidak boleh diklaim PASS sebelum `tests/field-live-pg.test.mjs` benar-benar dipisahkan dari default test suite atau dilindungi guard memadai di Gate 3.2E | Temuan D + Cleanup |
| **OOD-3.2-2 (`LOCKED`)** | T-35 | Koreksi `clientTimestamp` yang menggeser tanggal (`check_in`: `toWorkDate(newTs, tz) !== existing.work_date`; `check_out`: `toWorkDate(newTs, tz) !== toWorkDate(existing.client_timestamp, tz)`) **DAN** koreksi jam valid pada **`check_out` overnight** (mis. Check-In 22:00 H, Check-Out 06:00 H+1 dikoreksi menjadi 06:15 H+1 dengan `work_date` tetap mewarisi H) | **Unit/Mock** (dapat diuji di Gate 3.2C) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | Unit/Mock: pergeseran tanggal ditolak **`422 WORK_DATE_CHANGE_NOT_ALLOWED`** + atomic `ROLLBACK`; koreksi jam valid pada Check-Out overnight **lolos (`200`)** tanpa salah tolak dengan `work_date` tetap mewarisi `ci.work_date`. **Keseluruhan T-35 tidak boleh dinyatakan PASS penuh** selama bagian Isolated E2E masih **`BLOCKED`** | OOD-3.2-2 (`LOCKED`) + Temuan E + Recon C |
| **Correction Concurrency (`LOCKED`)** | T-36 | Koreksi timestamp serentak pada Check-In dan Check-Out pasangan, serta Correction Check-In bersamaan dengan Pairing Check-Out (kondisi belum ada Check-Out): verifikasi unified lock order `check_in` → `check_out`, post-lock re-read/revalidation (`check_out > check_in`, ≤ 18 jam, `work_date` tetap), `40P01`/`55P03` atomic rollback | **Static/Mock** (bentuk SQL, urutan lock, error mapping — Gate 3.2C) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | Mock hanya memverifikasi bentuk SQL & urutan lock; **bukti bebas race condition nyata & serialisasi PostgreSQL hanya dapat dibuktikan di Isolated E2E (`BLOCKED`)** | Temuan C + Temuan E |
| **Temuan A — Provenance** | T-37 | Baris `account_companies` historis (`role='admin'`/`'user'`) dengan `provenanceStatus = 'unverified_historical'`, termasuk dengan active JIT elevation pada company yang sama, mencoba akses Admin/HR | **Unit/Mock** (Gate 3.2A/3.2D) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | Fail-closed: tidak ada *implicit promotion*; JIT tidak memperbaiki membership dasar tidak terverifikasi; ditolak (`403 TENANT_ACCESS_DENIED` / `[]` / `0`) (A9) | Temuan A |
| **Dashboard Scope (`LOCKED`)** | T-38 | Skenario scope aktual (diuji terpisah untuk: (1) Supervisor `supervisor_username`, (2) Supervisor active `field_role='supervisor_engineer'`, (3) Operator active `field_role='operator_komputer'`, (4) Employee company binding): caller hanya memiliki active assignment pada `(P1, company A)` tanpa `account_companies` dan tidak punya assignment pada `(P2, company B)` / `(P3, company A)`; serta sub-kasus caller yang juga memiliki active assignment sah pada `(P2, company B)` | **Unit/Mock** (dapat diuji di Gate 3.2D) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | Unit/Mock: akses `(P1, A)` diizinkan tanpa `account_companies`; `(P2, B)` & `(P3, A)` ditolak **bila tidak ada active assignment yang sesuai**; bila caller memiliki active assignment sah pada `(P2, B)`, akses `(P2, B)` dinilai dan diizinkan berdasarkan assignment B tersebut (A10). **Keseluruhan T-38 tidak boleh dinyatakan PASS penuh** selama bagian Isolated E2E masih **`BLOCKED`** | Temuan D + Temuan E |
| **Traditional Dual-Role** | T-39 | `POST /api/v1/field/attendances/traditional` oleh caller yang memiliki peran ganda pada `(project_id, company_id)` target: (a) Supervisor proyek sekaligus Admin/HR (`verified_explicit`), (b) Supervisor proyek sekaligus Operator Komputer, (c) Admin/HR (`verified_explicit`) sekaligus Operator Komputer | **Unit/Mock** (Gate 3.2A / 3.2B) | Deterministik sesuai presedensi `evaluateTraditionalRecordAuth()`: (a) `supervisor_entry` (`recorded_by_authority`), (b) `supervisor_entry` (`recorded_by_authority`), (c) `admin_reconciliation` (`recorded_by_authority`) | Recon C |
| **Self-Authority Ban** | T-40 | Supervisor (`supervisor_entry`), Admin/HR (`admin_reconciliation`), atau Operator (`operator_proposal`) mencoba mencatat absensi tradisional untuk dirinya sendiri (`targetEmployeeId === caller.employeeId`) melalui `POST /api/v1/field/attendances/traditional` | **Unit/Mock** (Gate 3.2A / 3.2B) | Ditolak eksplisit **`403 SELF_APPROVAL_FORBIDDEN`** (absensi diri sendiri wajib via `/attendances` atau `/sync/batch`) | Recon D |
| **Extended Self-Approval** | T-41 | Aktor yang melakukan `data_correction` pada siklus `review_reopen` aktif terakhir mencoba mengeksekusi `POST /api/v1/field/attendances/review` (`approved`/`rejected`) atas record yang sama | **Unit/Mock** (Gate 3.2C) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | Ditolak eksplisit **`403 SELF_APPROVAL_FORBIDDEN`** | Recon D |
| **Concurrency, Idempotency & Skew** | T-42 | (a) `POST /attendances/correct` mengirim `expectedRevisionNo` lama (`!== a.revision_no` pasca-lock); (b) retry jaringan `POST /attendances/traditional` dengan `clientEventId` & `payloadHash` identik; (c) `clientTimestamp > server_now + FIELD_FUTURE_TIMESTAMP_SKEW_MS` (5 menit) atau di luar rentang tanggal assignment pada `/traditional` & `/correct` | **Unit/Mock** (Gate 3.2B / 3.2C) · **Isolated E2E: `BLOCKED`** (Gate 3.2F) | (a) Atomic rollback + **`409 STALE_REVISION_CONFLICT`**; (b) `200 duplicate` idempotent via `sync_logs` tanpa `23505`; (c) **`422 FUTURE_TIMESTAMP_NOT_ALLOWED`** / `422` out-of-range assignment | Recon D |

---

## 15. Dependency Graph dan Subgate Plan

### 15.1 Diagram Ketergantungan Sub-Gate (`RECOMMENDED`)

```mermaid
flowchart LR
    G31["Gate 3.1\nMigration 012\n(SELESAI - VERIFIED)"] --> G32A["Gate 3.2A\nPure Contract, Env Fail-Closed,\nRBAC & Pairing Engine\n(server/attendanceContract.mjs)"]
    G32A --> G32B["Gate 3.2B\nRecording, Server-Side Pairing\n& Offline Sync Batch\n(fieldAttendance.mjs)"]
    G32A --> OOD1["Keputusan Owner\nOOD-3.2-1 (Proposal Review)"]
    G32B --> G32C["Gate 3.2C\nReview (Supervisor Only Offline),\nReopen & Scoped Correction"]
    OOD1 --> G32C
    G32C --> G32D["Gate 3.2D\nRead Derived Warnings,\nDashboard Breakdown & Tenant Hardening"]
    G32D --> G32E["Gate 3.2E\nUnit/Mock Regression\n& Static Audit Guard"]
    G32E --> OOD5["Provisioning Isolasi E2E\n(OOD-3.2-5 / Revisi D)"]
    OOD5 --> G32F["Gate 3.2F\nIsolated Live-DB E2E\n(BLOCKED sampai isolasi siap)"]
```

### 15.2 Rincian Sub-Gate & Acceptance Criteria Objektif (`RECOMMENDED`)

| Sub-Gate | Scope File | Prasyarat | Kriteria Selesai (Objective Exit Criteria) |
|---|---|---|---|
| **Gate 3.2A** | `server/attendanceContract.mjs`, `tests/attendance-contract.test.mjs` | Persetujuan Owner atas blueprint revisi ini | 100% pure unit tests lulus: resolver environment truth table B1–B18 (Temuan B), `deriveAttendanceTenantScope` (A1–A5 level unit, Temuan A), normalisasi kontrak, RBAC offline Supervisor-only (Revisi A), validasi pairing (C7, C9, C10 level unit), whitelist koreksi `clientTimestamp`/`sourceReference` (Revisi F), summary breakdown mapper (Revisi G). 0 perubahan DB. |
| **Gate 3.2B** | `server/routes/fieldAttendance.mjs`, `server/routes/field.mjs` (`loadUserFieldContext` + wiring) | Gate 3.2A PASS | `POST /attendances`, `POST /attendances/traditional`, dan `POST /sync/batch` (grouping + chronological sort + pairing dengan scope predicate sebelum `FOR UPDATE OF ci` dan post-lock already-paired check, Bagian 8.3 + `isOfflineSync=true`) lulus unit/mock C1–C11 & C16 serta 0 regresi baseline. |
| **Gate 3.2C** | `server/routes/fieldAttendance.mjs` | Gate 3.2B PASS + **Keputusan Owner `OOD-3.2-1`** *(tidak lagi menunggu `OOD-3.2-2` karena sudah **`LOCKED` Option A**)* | `POST /attendances/review` (Supervisor-only untuk offline; dual self-approval guard), `POST /attendances/reopen` (Admin/HR tenant only), dan `POST /attendances/correct` (hanya `clientTimestamp`/`sourceReference`; `work_date` change → `422 WORK_DATE_CHANGE_NOT_ALLOWED`; active reopen query deterministik `ORDER BY revision_no DESC, created_at DESC, id DESC`; unified lock protocol `check_in` → `check_out` + serialisasi Check-In tanpa Check-Out + post-lock revalidation Bagian 10.6; project scope Supervisor OOD-3 BOTH; rejected own proposal Operator) lulus Unit/Mock T-05 s/d T-09, T-20 s/d T-26, T-35 (Unit/Mock saja; E2E `BLOCKED`), dan T-36 (SQL/lock order saja; concurrency nyata `BLOCKED`). |
| **Gate 3.2D** | `server/routes/fieldAttendance.mjs`, `server/routes/field.mjs` (`GET /attendances`, `GET /summary`) | Gate 3.2C PASS | `GET /attendances` mengembalikan `paired_check_in_rejected` & `derived_warnings`; `GET /summary` mengembalikan field legacy + `attendanceBreakdown` (Revisi G); seluruh bypass `if (!userCtx.isDev)` dihapus; Admin/HR memakai `resolveAttendanceTenantScope()` (fail-closed untuk `unverified_historical`, JIT tidak memperbaiki base tidak terverifikasi), Supervisor/Operator memakai active `project_assignments` terikat `(project_id, company_id)` tanpa extra `account_companies` (`LOCKED`), dan Employee terikat company binding — lulus Unit/Mock A1–A10, T-37, T-38 (Unit/Mock saja; E2E `BLOCKED`). |
| **Gate 3.2E** | `tests/attendance-*.test.mjs`, `tests/e2e-guard.test.mjs` | Gate 3.2D PASS + **Otorisasi eksplisit Owner untuk pemisahan/guard `tests/field-live-pg.test.mjs`** | Seluruh unit/mock/static tests (termasuk T-02a/b/c, static guard 0 `UPDATE/DELETE` pada `approvals` Revisi E, guard pre-write D1–D12 Temuan D) PASS 100%; pemisahan/guard `tests/field-live-pg.test.mjs` dari default test harness **memerlukan otorisasi eksplisit Owner dan belum boleh dilakukan dalam tugas read-only ini** (T-34 tetap `BLOCKED / PENDING AUTHORIZATION` hingga dieksekusi); Unit/Mock PASS **tidak** menyatakan bagian E2E pada T-35/T-36/T-38 PASS; `npm run build` PASS, lint 0 error, kompatibilitas `SiDANDI-Field` terverifikasi. |
| **Gate 3.2F — Jalur Non-Admin (Employee, Supervisor, Operator)** | `tests/e2e/*` *(baru)* | Gate 3.2E PASS + **`OOD-3.2-5`** (dedicated PostgreSQL test database + guard G1–G11) | **Tetap `BLOCKED`** oleh `OOD-3.2-5` sampai dedicated test database (Prioritas 1; bukan Supabase Development operasional), kompatibilitas 001–012 pada database tersebut, dan seluruh isolation guard G1–G11 terverifikasi. Ephemeral schema tidak kompatibel (Bagian 13.2). Mencakup bukti E2E jalur Employee/Supervisor/Operator: T-35, T-38 (A10), pairing concurrency (C12–C15, C17), dan correction concurrency (T-36). |
| **Gate 3.2F — Jalur Admin/HR** | `tests/e2e/*` *(baru)* | Gate 3.2E PASS + **`OOD-3.2-5` DAN `OOD-3.2-4`** (mekanisme provenance `account_companies`) | **Tetap `BLOCKED`** oleh **`OOD-3.2-5` DAN `OOD-3.2-4`**. Karena skema `db/001..012` tidak memiliki kolom provenance dan Migration 013 dilarang di Gate 3.2, query runtime pada database nyata tidak dapat menghasilkan `provenanceStatus = 'verified_explicit'`. Mencakup E2E jalur Admin/HR: A2, A5, T-03 Admin, T-20, T-22, dan T-28 Admin. |

---

## 16. Security dan Operational Risks

| ID Risiko | Deskripsi Risiko | Status Bukti | Mitigasi dalam Gate 3.2 | Risiko Residual / Tindak Lanjut |
|---|---|---|---|---|
| **R-01** | **Tidak ada DB trigger append-only pada `approvals` & privilege DB role `postgres` masih bisa `UPDATE/DELETE`** | `VERIFIED` (trigger tidak ada); `NOT VERIFIED` (detail role runtime) | Penegakan append-only di seluruh kode aplikasi + static test guard T-27 (Revisi E). | Mutasi langsung melalui koneksi DB / SQL editor masih dimungkinkan sampai trigger DB (`OOD-3.2-3`) & least-privilege DB role diterapkan di fase berikutnya. |
| **R-02** | **Sumber otorisasi tenant tercemar auto-expansion global `dev` & environment tidak andal** (`tenantIsolation.mjs:38-44, 113, 121-130`, `security.mjs:65-66`, `field.mjs:130-133`, `Dockerfile:93` `NODE_ENV=production` pada Render DEVELOPMENT, `render.yaml` tanpa `SIDANDI_ENV`) | `VERIFIED` | Attendance & dashboard memakai `resolveAttendanceTenantScope()` yang hanya membaca membership eksplisit `admin`/`user` (Temuan A) dan resolver environment dua-kunci tanpa fallback yang tidak memengaruhi otorisasi (Temuan B). | Modul non-attendance (`tenantIsolation.mjs`, `evaluateTimesheetReviewAuth` di `fieldLogic.mjs:203-205`, route non-attendance) masih memakai pola `dev` lama → hardening lintas-modul pra-Production (`OOD-3.2-4`). |
| **R-03** | **Polusi data Supabase DEVELOPMENT oleh test live** | `VERIFIED` (`tests/field-live-pg.test.mjs` sudah menulis ke DEVELOPMENT, memakai `nkp`/`phl`, termasuk glob `npm test`; belum ada dedicated test DB) | E2E live-DB **`BLOCKED`**; guard G1–G11; rekomendasi pemisahan test live dari glob default (Temuan D). | Selama belum dipisahkan, `npm test` dengan `DATABASE_URL` terpasang tetap menulis ke DEVELOPMENT; provisioning dedicated test DB menunggu `OOD-3.2-5`. |
| **R-04** | **Cross-tenant UUID enumeration (respons maupun timing lock)** pada `pairedCheckInId` atau `attendanceId` | `RECOMMENDED` mitigasi | Pairing: seluruh scope menjadi predicate sebelum `FOR UPDATE OF ci` dengan respons seragam `422 INVALID_PAIRED_CHECK_IN` (Temuan C). Review/Reopen/Correct (Bagian 6.3): respons seragam **`403 TENANT_ACCESS_DENIED`** untuk kasus *not found* maupun *cross-tenant* (selaras Bagian 5.3.4). | Memerlukan verifikasi konsistensi implementasi pada seluruh handler mutasi di Gate 3.2B–3.2C agar tidak membedakan `403` vs `404`. |
| **R-05** | **Concurrency race condition pada pairing Check-Out & koreksi timestamp pasangan Check-In/Check-Out (termasuk kondisi belum ada Check-Out)** | `RECOMMENDED` mitigasi; bukti runtime **`NOT VERIFIED`** (`BLOCKED` di Gate 3.2F) | Unified locking protocol (`check_in` → `check_out`) pada 4 jalur (Bagian 8.3 & 10.6): seluruh jalur pairing & koreksi mengunci parent `check_in` terlebih dahulu sehingga Correction Check-In dan Pairing Check-Out terserialisasi pada lock yang sama; post-lock re-read/revalidation; `attendances_paired_check_in_uidx` sebagai backstop; `40P01`/`55P03` atomic rollback tanpa auto-retry yang dikarang di `/correct`. | Mock test tidak membuktikan concurrency safety; verifikasi race condition wajib dilakukan pada isolated PostgreSQL E2E (Gate 3.2F). |
| **R-06** | **Ketiadaan mekanisme koreksi identitas atau perubahan lintas tanggal (`work_date`)** | **`LOCKED`** (`OOD-3.2-2` Option A) | Gate 3.2 secara final mengunci koreksi hanya pada `clientTimestamp` (tanpa mengubah `work_date`; pelanggaran → `422 WORK_DATE_CHANGE_NOT_ALLOWED`) dan `sourceReference`. | Koreksi kesalahan identitas/lintas tanggal di luar scope Gate 3.2; mekanisme *void + recreate* dapat dirancang terpisah pada fase mendatang. |
| **R-07** | **Provenance membership tidak dapat dibuktikan pada skema saat ini & konsekuensi operasional Admin/HR** (`account_companies` tanpa kolom provenance; cross-join Migration 005 `005:27-32` & baris boot `dev`) | `VERIFIED` (celah skema) / **`NOT VERIFIED`** (mekanisme runtime & isi data historis) | Setiap baris tanpa provenance terverifikasi dianggap `unverified_historical` tanpa *implicit promotion* (termasuk dengan active JIT elevation); tidak memutasi `account_companies` di Gate 3.2; Supervisor/Operator tetap bekerja via active `project_assignments` (Bagian 5.3.3). | **Konsekuensi operasional:** fungsi Admin/HR yang memerlukan tenant authority belum dapat digunakan melalui membership yang tidak terverifikasi sampai rekonsiliasi & mekanisme provenance selesai di **`OOD-3.2-4`** (pra-Production). |
| **R-08** | **Perubahan `NODE_ENV` pada deployment dapat melemahkan TLS** (`db/connect.mjs:252` memakai `NODE_ENV=production` untuk mewajibkan `verify-full`) | `VERIFIED` | Gate 3.2 tidak mengubah `render.yaml`/`Dockerfile`; attendance tidak bergantung pada Verified Development (Bagian 5.4.4). | Penyesuaian environment deployment wajib menjaga `DATABASE_SSL=verify-full` secara eksplisit (`OOD-3.2-4`). |

---

## 17. OPEN OWNER DECISION

Berikut adalah daftar seluruh keputusan yang **belum dikunci Owner** dan **tidak diasumsikan** oleh blueprint ini. Implementasi sub-gate terkait wajib menunggu keputusan eksplisit Owner:

| ID | Topik | Konteks & Pilihan Keputusan | Sub-Gate yang Terdampak |
|---|---|---|---|
| **`OOD-3.2-1`** | **Kewenangan Review `operator_proposal`** *(Revisi A — **`OPEN`**)* | Owner telah mengunci bahwa **offline attendance (`field_pwa_offline_sync`) hanya boleh direview oleh Supervisor proyek** (Admin/HR dilarang). Keputusan tersebut tidak otomatis menentukan reviewer untuk `operator_proposal`. Pilihan:<br>• **Opsi A:** Supervisor proyek saja (konsisten satu pintu review lapangan).<br>• **Opsi B:** Supervisor proyek **ATAU** Admin/HR tenant (keduanya tetap tunduk pada dual self-approval guard). | **Gate 3.2C** *(default fail-closed: Admin/HR ditolak sampai Owner memutuskan)* |
| **`OOD-3.2-3`** | **Penambahan DB-Level Append-Only Trigger & Least-Privilege Role pada `approvals`** *(Revisi E — **`OPEN`**)* | Saat ini `approvals` hanya append-only di level aplikasi, belum memiliki DB trigger seperti `dev_audit_logs`. Apakah Owner menyetujui penjadwalan Migration 013 (terpisah, pasca-Gate 3.2 / pra-Production Jan 2027) untuk menambahkan trigger `BEFORE UPDATE OR DELETE` pada `approvals` dan membatasi privilege role DB aplikasi? | **Pasca-Gate 3.2 / Pra-Production** *(tidak mengizinkan Migration 013 di Gate 3.2)* |
| **`OOD-3.2-4`** | **Hardening Lintas-Modul Pra-Production: Global `dev`, Rekonsiliasi & Mekanisme Membership Provenance, dan Konfigurasi Environment** *(Revisi B + Temuan A & B — **`OPEN`**)* | Gate 3.2 mengisolasi attendance & dashboard dari auto-expansion dan dari environment serta menerapkan fail-closed terhadap provenance yang `NOT VERIFIED` tanpa memutasi `account_companies`. Di luar Gate 3.2 masih terbuka: (a) penghapusan bypass `dev` di modul non-attendance (`tenantIsolation.mjs:38-44, 113, 121-130`, `evaluateTimesheetReviewAuth` `fieldLogic.mjs:203-205`) yang saat ini dikunci `tests/tenant-isolation.test.mjs:61`; (b) rekonsiliasi historical membership (`account_companies` hasil cross-join Migration 005 & baris boot `dev`) serta mekanisme verifikasi provenance eksplisit sebelum otorisasi Admin/HR di Production; (c) konfigurasi `SIDANDI_ENV` + `NODE_ENV` pada deployment tanpa melemahkan TLS (`connect.mjs:252`, R-08). Apakah Owner menyetujui paket hardening ini sebelum Production? | **Pra-Production / Dependency Otorisasi Admin/HR Production** |
| **`OOD-3.2-5`** | **Provisioning Isolasi E2E Live-DB & Pemisahan Test Live** *(Revisi D + Temuan D — **`OPEN`**)* | E2E live-DB **`BLOCKED`**. Rekomendasi teknis: **Prioritas 1 — dedicated PostgreSQL test database** via `TEST_DATABASE_URL` + allowlist + marker target test + guard G1–G11. Ephemeral schema **tidak kompatibel** dengan migration 001–012 (Bagian 13.2). Dedicated test tenant di database DEVELOPMENT hanya opsi terakhir dengan persetujuan eksplisit. Keputusan Owner yang dibutuhkan: penyediaan & lokasi dedicated test database, pembuatan marker target, serta otorisasi pemisahan/guard `tests/field-live-pg.test.mjs` dari glob default. **Belum disetujui dan belum diprovision.** | **Gate 3.2E** (otorisasi pemisahan test live) & **Gate 3.2F** (`BLOCKED`) |

> **Catatan Keputusan yang Sudah Ditutup (`LOCKED`):** **`OOD-3.2-2`** telah dikunci Owner (**Option A — `LOCKED`**): Gate 3.2 hanya mengizinkan koreksi `clientTimestamp` dan `sourceReference`, perubahan `work_date` ditolak **`422 WORK_DATE_CHANGE_NOT_ALLOWED`**, dan koreksi identitas/lintas tanggal (serta *void + recreate*) berada di luar scope Gate 3.2. `OOD-3.2-2` tidak lagi menjadi keputusan terbuka maupun prasyarat Gate 3.2C.

---

## 18. Change Log dari Blueprint Sebelumnya

Perbandingan langsung antara `docs/ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md` (pra-revisi) dengan dokumen revisi ini (`docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md`):

| Area Revisi | Sebelumnya (`ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md`) | Sesudah Revisi (`GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md`) | Bagian Terdampak |
|---|---|---|---|
| **Revisi A — Offline Review** | Mengizinkan/tidak menutup tegas jalur review oleh Admin/HR untuk offline attendance serta tidak memisahkan secara eksplisit status keputusan reviewer `operator_proposal`. | Menegaskan **Supervisor proyek ONLY** untuk seluruh `field_pwa_offline_sync`, melarang keras Admin/HR (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY`) tanpa fallback, dan menandai reviewer `operator_proposal` sebagai **`OPEN OWNER DECISION` (`OOD-3.2-1`)**. | Sec 1, 5, 6, 14, 15, 17 |
| **Revisi B — Global `dev` & Tenant Isolation** | Masih mewarisi konteks `isDev` tanpa mengaudit fail-open `NODE_ENV \|\| 'development'` di `tenantIsolation.mjs:113` dan ketiadaan `NODE_ENV`/`SIDANDI_ENV` di `render.yaml`. | Menghapus bypass `isDev` di seluruh jalur attendance & summary, merancang `resolveVerifiedRuntimeEnvironment()` **fail-closed**, memisahkan ketat Development vs Production, menambah test negatif bypass tenant (T-10 s/d T-12), dan mencatat risiko residual lintas-modul (`OOD-3.2-4`). | Sec 1, 3, 5, 11, 14, 16, 17 |
| **Revisi C — Server-side Pairing** | Belum merinci validasi eksplisit atomik penuh atas `pairedCheckInId` dari client dan belum mengungkap celah aktual `field.mjs:376-424` (tanpa cek eksplisit `company_id`, `project_id`, batas 18 jam pada explicit ID, dan `FOR UPDATE`). | Menetapkan validasi atomik server-side menyeluruh (`SELECT ... FOR UPDATE OF ci`) pada seluruh 8 dimensi termasuk isolasi tenant, jendela ≤ 18 jam, anti-enumeration `422 INVALID_PAIRED_CHECK_IN`, pemeliharaan aturan Owner (`pending`/`rejected`, derived warning `PAIRED_CHECK_IN_REJECTED`), serta 8 skenario negatif (P1–P8 / T-13 s/d T-19). | Sec 1, 3, 8, 14, 16 |
| **Revisi D — Isolasi E2E Testing** | Mengandalkan synthetic fixtures + teardown di Supabase DEVELOPMENT sebagai pendekatan E2E. | Memverifikasi belum adanya test DB/schema khusus, menetapkan E2E live-DB sebagai **`BLOCKED`**, memisahkan tegas `npm test` (mock/unit) vs `npm run test:e2e`, merinci 7 syarat guard wajib (anti-Production, crash-recovery sweeper, verifiable cleanup), dan membuka `OOD-3.2-5`. | Sec 1, 3, 13, 14, 15, 16, 17 |
| **Revisi E — Audit Trail `approvals`** | Menyebut `approvals` append-only berdasarkan 0 `UPDATE`/`DELETE` di kode aplikasi tanpa membedakan lapisan database enforcement. | Memisahkan eksplisit 4 lapisan: (1) app-level append-only (`VERIFIED`), (2) DB-enforced immutability (`VERIFIED` tidak ada, kontras dengan `dev_audit_logs` di `006_dev_console.sql`), (3) DB role privileges (`NOT VERIFIED` detail runtime), dan (4) rekomendasi trigger DB pasca-Gate 3.2 (`OOD-3.2-3`). | Sec 1, 3, 9, 14, 16, 17 |
| **Revisi F — Correction Scope** | Perlu penegasan eksplisit daftar field terlarang, validasi integritas `work_date`/pairing saat `clientTimestamp` berubah, dan pemisahan rinci `data_correction` vs `operator_resubmit`. | Mengunci ketat hanya `clientTimestamp` & `sourceReference`, melarang field identitas (`400 IMMUTABLE_FIELD_FORBIDDEN`), memetakan detail aktor/status/active reopen cycle/`revision_no`/histori, membedakan `data_correction` vs `operator_resubmit`, dan menandai koreksi lintas hari/identitas sebagai `OOD-3.2-2`. | Sec 1, 5, 6, 10, 14, 16, 17 |
| **Revisi G — Dashboard Metrics** | Perlu jaminan tegas bahwa `checkIns`/`checkOuts` lama tidak berubah makna diam-diam atau dilabeli sebagai recognized/verified secara otomatis. | Mempertahankan `checkIns` & `checkOuts` sebagai raw count v1, menambahkan `attendanceBreakdown` dengan definisi matematis eksplisit untuk `recognized`, `pending`, `rejected`, `legacy` (`legacy_recorded` terpisah dari `recognized`), 7 kunci `byReviewStatus`, dan isolasi tenant penuh tanpa bypass `dev`. | Sec 1, 11, 12, 14 |
| **Struktur & Status Tagging** | Menggunakan 5 label campuran dan struktur 18 bagian berbeda. | Seluruh klaim teknis distandarkan menggunakan 4 tag wajib (`VERIFIED`, `RECOMMENDED`, `NOT VERIFIED`, `OPEN OWNER DECISION`), disusun tepat dalam 18 bagian wajib beserta file & function mapping dan cross-check konsistensi penuh. | Seluruh Dokumen |

### 18.2 Revisi Final — Temuan A–D Independent Review Terakhir (`2026-12-08 16:45 +07:00`)

| Temuan | Sebelumnya | Sesudah Revisi Final | Bagian Terdampak |
|---|---|---|---|
| **A — Global Dev Membership Provenance** | Hanya menghapus `if (!userCtx.isDev)` dan mensyaratkan membership eksplisit tanpa memeriksa sumber `adminCompanyIds`/`accessibleCompanyIds`. | Memetakan tiga sumber ekspansi `dev` + cross-join Migration 005; memisahkan 4 konsep otoritas; merancang `resolveAttendanceTenantScope()`/`deriveAttendanceTenantScope()` tanpa input `dev`; baris `role='dev'` tidak dihitung; perilaku fail-closed memakai error contract eksisting; AC-A1–A5; test A1–A8. | Sec 1, 3, 5, 11, 14, 15, 16, 17, Lampiran |
| **B — Environment Resolver Truth Table** | Kontradiksi: `SIDANDI_ENV=development` dengan `NODE_ENV` kosong dianggap terverifikasi; variabel `SIDANDI_PRODUCTION_LOCK` tanpa dasar. | Truth table otoritatif E1–E11, normalisasi eksplisit, tanpa fallback, environment terpisah dari otorisasi tenant; temuan `Dockerfile:93` `NODE_ENV=production` pada Render DEVELOPMENT; AC-B1–B4; test B1–B18. | Sec 1, 3, 5, 14, 16, 17 |
| **C — Pairing Query Lock Boundary** | Query mengunci berdasarkan ID lalu memeriksa scope; `EXISTS` already-paired di dalam query penguncian; `SKIP LOCKED` pada auto-pairing; kode `422 PAIRING_WINDOW_EXCEEDED`. | Enam predicate scope sebelum `FOR UPDATE OF ci` (project via join karena `attendances` tidak memiliki `project_id`); urutan 9 langkah; already-paired sebagai statement terpisah pasca-lock; `SKIP LOCKED` dihapus; jendela 18 jam memakai `422 INVALID_PAIRED_CHECK_IN` (tanpa kode baru); AC-C1–C8; test C1–C17 dengan batas pembuktian unit/mock vs isolated E2E. | Sec 1, 7, 8, 14, 15, 16 |
| **D — E2E Database Isolation Compatibility** | Ephemeral schema disebut setara Opsi 1 tanpa bukti; klaim `npm test` = 0 live write. | Dedicated test DB = Prioritas 1; audit membuktikan ephemeral schema tidak kompatibel (`public.` hard-coded, `pg_constraint` tanpa schema); koreksi temuan `tests/field-live-pg.test.mjs`; guard G1–G11; AC-D1–D7; test D1–D12; status `BLOCKED` dipertahankan. | Sec 1, 2, 3, 13, 14, 15, 16, 17 |

### 18.3 Final Reconciliation — Owner Locked Decisions & Independent Review (`2026-12-08 17:45 +07:00`)

| Area | Sebelumnya | Sesudah Final Reconciliation | Bagian Terdampak |
|---|---|---|---|
| **A — Membership Provenance** | Mengizinkan baris `role IN ('admin','user')` langsung lolos filter sambil hanya mencatat 005 sebagai catatan sampingan. | Membedakan eksplisit *verified-provenance explicit membership* vs *unverified-provenance historical membership*; baris ber-provenance `NOT VERIFIED` diperlakukan fail-closed (`provenanceStatus === 'verified_explicit'`); tidak memutasi `account_companies` di Gate 3.2; mekanisme runtime provenance atas skema saat ini ditandai `NOT VERIFIED` & menjadi dependency `OOD-3.2-4`; AC-A6–A7 & A9/T-37 ditambahkan. | Sec 1, 5.1–5.3, 14, 16, 17, Lampiran B–C |
| **B — Dashboard Supervisor/Operator Scope (`LOCKED`)** | Bagian 3.2 & 11.3 masih memuat kalimat "+ keanggotaan tenant caller" untuk Supervisor/Operator, dan Employee hanya menulis `a.employee_id = $employeeId`. | Menghapus kontradiksi extra `account_companies` bagi Supervisor/Operator (otoritas dari active `project_assignments` terikat `(project_id, company_id)` & `supervisor_username`/`field_role`); menambahkan company binding eksplisit pada Employee (`a.company_id = pa.company_id`); A10 & T-38 ditambahkan. | Sec 1, 3.2, 5.1–5.3, 11.3, 14, 15 |
| **C — `OOD-3.2-2` (`LOCKED` Option A)** | Masih berstatus `OPEN OWNER DECISION` di Bagian 10.2, 16, 17, dan Lampiran C. | Dipindahkan ke **Owner Locked Decisions (`LOCKED` Option A)**: `422 WORK_DATE_CHANGE_NOT_ALLOWED`, identity & cross-date correction di luar Gate 3.2, void + recreate untuk fase mendatang; dihapus dari daftar `OPEN`; Gate 3.2C hanya menunggu `OOD-3.2-1`; T-35 ditambahkan. | Sec 1, 10.1–10.2, 14, 15, 16, 17, Lampiran C |
| **D — Correction Concurrency (`LOCKED`)** | Bagian 10 hanya menyebut `FOR UPDATE OF a` pada target tanpa kontrak lock paired record. | Menambahkan Bagian 10.6: lock target + paired attendance dalam 1 transaksi, deterministic lock order `check_in` → `check_out`, post-lock re-read & revalidation (`check_out > check_in`, ≤ 18 jam, `work_date` tetap), atomic rollback, batas pembuktian jujur (mock ≠ concurrency safety); T-36 & R-05 diperbarui. | Sec 1, 10.2, 10.6, 14, 15, 16, Lampiran B–C |
| **Additional Cleanup (6 item)** | Audit query active reopen tidak mendefinisikan tie-breaker; T-02 mencampur reject vs overwrite; T-34 menyebut PASS; Gate 3.2E belum menegaskan syarat otorisasi pemisahan harness live DB. | Query reopen memakai `ORDER BY revision_no DESC, created_at DESC, id DESC LIMIT 1`; T-02 dipisah menjadi T-02a (reject) & T-02b (ignore/overwrite); T-34 diubah menjadi `BLOCKED / PENDING AUTHORIZATION`; Gate 3.2E menegaskan syarat otorisasi Owner; Gate 3.2F tetap `BLOCKED`; kedua sumber Supervisor scope (`supervisor_username` & `field_role='supervisor_engineer'`) dikonfirmasi konsisten. | Sec 4, 5.1–5.2, 10.3, 11.3, 14, 15 |

### 18.4 Final Reconciliation B — 5 Temuan Sisa Independent Review (`2026-12-08 18:00 +07:00`)

| Temuan | Sebelumnya | Sesudah Final Reconciliation B | Bagian Terdampak |
|---|---|---|---|
| **A — Provenance Operational Consequence** | Belum menegaskan bahwa baris tanpa provenance wajib `unverified_historical`, larangan *implicit promotion*, aturan JIT tidak memperbaiki base membership tidak terverifikasi, dan konsekuensi operasional terhadap fungsi Admin/HR. | Menegaskan: tanpa *implicit promotion*, active JIT elevation tidak memperbaiki membership dasar `unverified_historical`, fungsi Admin/HR yang butuh tenant authority belum dapat dipakai lewat membership tidak terverifikasi hingga `OOD-3.2-4`, Supervisor/Operator tetap jalan via `project_assignments`, blueprint = target contract (`NOT VERIFIED` runtime). | Sec 1, 5.1, 5.3.3, 5.3.6 (A9), 11.3, 14 (T-37), 15.2, 16 (R-07), Lampiran A–C |
| **B — Attendance Payload Contract** | Section 4 masih mencampur dimensi enum dalam 1 paragraf dan belum memetakan kontrak payload per endpoint (`explicitly rejected` vs `server-authoritative` vs `ignored/overwritten`). | Menyusun ulang Section 4 (`4.0`–`4.3`) dengan tabel enum `VERIFIED` dari `012_attendance_contract_v2.sql`, klarifikasi semantik `recorded_direct`/`recorded_by_authority`, pemisahan 3 kategori perilaku input client, kontrak per endpoint, dan penambahan `T-02c` (valid enum spoofing). | Sec 4, 14 (T-02a/b/c), 15.2, Lampiran A |
| **C — Unified Pairing & Correction Concurrency** | Bagian 8.3 & 10.6 belum menyatukan protokol lock untuk keempat jalur dan belum menjelaskan mekanisme serialisasi kondisi "belum ada Check-Out" saat Correction Check-In. | Menyatukan protokol `check_in` → `check_out` pada 4 jalur (Bagian 8.4 #4 & 10.6), menjelaskan serialisasi kasus 1 & 2 pada lock parent `check_in` saat belum ada Check-Out, revalidation pasca-lock lengkap, `40P01`/`55P03` rollback tanpa auto-retry yang dikarang di `/correct`, dan batas bukti `NOT VERIFIED` hingga isolated E2E. | Sec 8.4, 10.6, 14 (T-36), 15.2, 16 (R-05), Lampiran A–C |
| **D — T-38 Multi-Assignment Scope** | T-38 & A10 terlalu luas menyatakan company B ditolak begitu saja tanpa memperhitungkan kemungkinan multi-assignment sah di >1 company/project. | Merevisi A10 & T-38: menolak `(P2, B)`/`(P3, A)` hanya bila tidak ada active assignment yang sesuai, mengizinkan `(P2, B)` bila caller juga punya active assignment sah di sana, dan membedakan 3 jalur peran (Supervisor `supervisor_username`, Supervisor `supervisor_engineer`, Operator `operator_komputer`) + Employee company binding. | Sec 5.3.6 (A10), 14 (T-38), Lampiran A |
| **E — Unit/Mock vs E2E `BLOCKED` Split** | T-35 & T-38 mencantumkan `Unit/Mock + E2E` tanpa memisahkan status keduanya sementara Gate 3.2F masih `BLOCKED`. | Memisahkan eksplisit kolom Tipe & Hasil untuk T-35, T-36, T-37, T-38: Unit/Mock dapat diuji di subgate berwenang (3.2C/3.2D), sedangkan Isolated E2E tetap **`BLOCKED`** di Gate 3.2F; keseluruhan T-35/T-38 tidak boleh dinyatakan PASS penuh selama E2E `BLOCKED`. | Sec 14 (T-35–T-38), 15.2, Lampiran A–C |

### 18.5 Final Reconciliation C — 4 Temuan Sisa Independent Review (`2026-12-08 18:05 +07:00`)

| # | Temuan | Sebelumnya | Sesudah Final Reconciliation C | Bagian Terdampak |
|---|---|---|---|---|
| **1** | **Overnight Check-Out `work_date` Edge Case** | Bagian 10.2 & 10.6 mewajibkan `toWorkDate(newClientTimestamp, tz) === existing.work_date` untuk semua tipe, yang akan salah menolak koreksi jam valid pada Check-Out overnight (karena `check_out.work_date` mewarisi `ci.work_date`). | Membedakan `check_in` (`toWorkDate(newTs, tz) === existing.work_date`) vs `check_out` (`work_date` tetap mewarisi `ci.work_date`, dan `toWorkDate(newTs, tz) === toWorkDate(existing.client_timestamp, tz)`); memperbarui T-35 untuk menguji koreksi jam valid pada Check-Out overnight & pergeseran tanggal. | Sec 8.5, 10.2, 10.6, 14 (T-35) |
| **2** | **Blocker `OOD-3.2-4` pada E2E Admin/HR (Gate 3.2F)** | Gate 3.2F hanya mencantumkan `OOD-3.2-5` sebagai blocker tanpa memisahkan jalur Admin/HR yang tidak dapat menghasilkan `verified_explicit` pada skema `db/001..012`. | Memisahkan eksplisit di Bagian 5.3.3, 15.2, dan Lampiran C: **Gate 3.2F Non-Admin** terblokir `OOD-3.2-5`; **Gate 3.2F Admin/HR** (A2, A5, T-03 Admin, T-20, T-22, T-28 Admin) terblokir **`OOD-3.2-5` DAN `OOD-3.2-4`**. | Sec 5.3.3, 15.2, Lampiran C |
| **3** | **Presedensi Peran Ganda pada `/traditional`** | Belum ada aturan presedensi deterministik saat caller memegang lebih dari satu peran sah pada `(project_id, company_id)` target. | Menetapkan presedensi deterministik pada `evaluateTraditionalRecordAuth()`: **`supervisor_entry` > `admin_reconciliation` > `operator_proposal`**, serta menambahkan test unit/mock `T-39`. | Sec 4.2, 4.3, 5.1, 14 (T-39) |
| **4** | **Sinkronisasi Review, Anti-Enumeration, & Lampiran A** | Bagian 6.3 masih memuat frasa batch review dan opsi campuran `403 atau 404`; Lampiran A belum mencerminkan Final Reconciliation B. | Mengunci `POST /attendances/review` sebagai single-item di Gate 3.2, menyatukan anti-enumeration *not found* & *cross-tenant* ke **`403 TENANT_ACCESS_DENIED`** di Bagian 6.3 & R-04, serta menyinkronkan Lampiran A dan Change Log `18.5`. | Document Control, Sec 4.3, 6.3, 16 (R-04), 18.5, Lampiran A |

### 18.6 Final Reconciliation D — Hardening Anti-Celah Fatal (`2026-12-08 18:10 +07:00`)

| # | Celah yang Ditutup | Sebelumnya | Sesudah Final Reconciliation D | Bagian Terdampak |
|---|---|---|---|---|
| **1** | **Self-Authority Recording pada `/traditional`** | Belum ada larangan eksplisit `targetEmployeeId === caller.employeeId` pada `POST /api/v1/field/attendances/traditional`. | Melarang keras Supervisor, Admin/HR, & Operator mencatat absensi tradisional untuk diri sendiri → **`403 SELF_APPROVAL_FORBIDDEN`**; menambah `T-40`. | Sec 4.2, 4.3, 5.2, 14 (T-40) |
| **2** | **Self-Approval oleh Aktor Koreksi di Siklus Reopen** | Dual Self-Approval Guard pada `POST /attendances/review` hanya mengecek `employee_id`, `recorded_by`, & proposal owner. | Memperluas guard agar juga memblokir `caller.username` yang tercatat sebagai aktor `data_correction` pada siklus `review_reopen` aktif terakhir → **`403 SELF_APPROVAL_FORBIDDEN`**; menambah `T-41`. | Sec 6.3, 10.3, 14 (T-41) |
| **3** | **Lost Update, Idempotensi `/traditional`, Future Clock Skew, & Lock Invariant** | `/correct` belum memiliki optimistic concurrency guard; `/traditional` belum ditegaskan memakai `sync_logs`; future clock skew & rentang assignment belum ditegaskan di `/traditional` & `/correct`; invarian lock `review`/`reopen` belum ditegaskan. | Menambah `expectedRevisionNo` opsional di `/correct` → **`409 STALE_REVISION_CONFLICT`**; menegaskan idempotensi `sync_logs` di `/traditional`; memakai konstanta **`FIELD_FUTURE_TIMESTAMP_SKEW_MS = 5 * 60 * 1000`** (`VERIFIED` di `server/fieldLogic.mjs:9` → `422 FUTURE_TIMESTAMP_NOT_ALLOWED`) + `isWorkDateWithinAssignmentRange`; menegaskan `review`/`reopen` hanya mengunci baris target `FOR UPDATE OF a` (tanpa pasangan); menambah `T-42`. | Sec 4.2, 4.3, 6.3, 7.1, 10.2, 10.6, 14 (T-42) |
| **4** | **Sinkronisasi Document Control, Change Log & Lampiran A** | Timestamp & Lampiran A berhenti di Reconciliation C. | Memperbarui Document Control, menambah `18.6`, dan menyinkronkan Lampiran A. | Document Control, Sec 18.6, Lampiran A |

---

## Lampiran A — Cross-Section Consistency Review (Final Reconciliation B, C & D)

| Bagian | Diperiksa Terhadap | Hasil | Tindakan |
|---|---|---|---|
| Document Control & Legend | Aturan status (`VERIFIED`, `RECOMMENDED`, `NOT VERIFIED`, `BLOCKED`, `LOCKED`, `OPEN`), timestamp Recon D, `BELUM DIOTORISASI` | Konsisten | Diperbarui |
| Executive Summary (1) | A–D + Recon B (konsekuensi operasional fail-closed, JIT) + OOD-3.2-2 `LOCKED` + Dashboard Scope `LOCKED` + Concurrency `LOCKED` | Konsisten | Diperbarui di Recon A & B |
| Repository Baseline (2) | D | Konsisten | Tidak berubah |
| Verified Current Architecture (3) | B (hapus syarat extra membership Supervisor/Operator di L115) | Konsisten | Diperbarui di Recon A |
| Attendance Recording & Payload Contract (4) | Recon B (`4.0`–`4.3`), Recon C (presedensi dual-role, single-item review), Recon D (larangan self-authority `/traditional`, idempotensi `sync_logs`, `expectedRevisionNo`, `FIELD_FUTURE_TIMESTAMP_SKEW_MS` `VERIFIED` di `fieldLogic.mjs:9`) | Konsisten | Diperbarui di Recon B, C & D |
| RBAC & Tenant Isolation (5.1–5.4) | Recon B (fail-closed `unverified_historical`, JIT, A9/A10), Recon C (presedensi dual-role, dampak E2E Admin/HR), Recon D (`5.2` NON-SELF pada `/traditional`) | Konsisten | Diperbarui di Recon B, C & D |
| Review Workflow (6) | Recon C (single-item review, anti-enumeration seragam `403 TENANT_ACCESS_DENIED`) + Recon D (extended self-approval guard untuk aktor `data_correction` siklus reopen aktif + single-row lock) | Konsisten | Diperbarui di Recon C & D |
| Offline Sync (7) | Recon D (`7.1 #4` idempotensi `sync_logs` mencakup `/traditional`) | Konsisten | Diperbarui di Recon D |
| Pairing Validation (8) | Recon B (`8.4 #4` unified lock protocol `check_in` → `check_out`) + Recon C (`8.5` overnight `check_out` inheritance selaras `10.2`/`10.6`) | Konsisten | Diperbarui di Recon B & C |
| Audit Trail (9) | E (`OOD-3.2-3` tetap tanpa Migration 013) | Konsisten | Tidak berubah |
| Correction & Revision (10) | Recon B (`10.6`), Recon C (overnight `check_out` `work_date`), Recon D (`expectedRevisionNo` `409 STALE_REVISION_CONFLICT`, future clock skew + assignment range, invarian lock single-row `review`/`reopen`) | Konsisten | Diperbarui di Recon B, C & D |
| Dashboard Metrics (11) | Recon B (`11.3` konsekuensi Admin/HR fail-closed + Supervisor/Operator active assignment tanpa extra membership + Employee company binding) | Konsisten | Diperbarui di Recon A & B |
| Backward Compatibility (12) | A–E | Konsisten | Tidak berubah |
| E2E Isolation (13) | D (`E2E LIVE-DB STATUS = BLOCKED`) | Konsisten | Tidak berubah |
| Test Matrix (14) | Recon B (`T-02a/b/c`, `T-35`–`T-38`), Recon C (`T-35` overnight, `T-39`), Recon D (`T-40`, `T-41`, `T-42`) | Konsisten | Diperbarui di Recon B, C & D |
| Dependency & Subgate Plan (15) | Recon B (Unit/Mock vs E2E `BLOCKED`, otorisasi Gate 3.2E) + Recon C (pemisahan Gate 3.2F Non-Admin vs Admin/HR) | Konsisten | Diperbarui di Recon B & C |
| Risk Register (16) | Recon B (`R-05`, `R-07`) + Recon C (`R-04` seragam `403 TENANT_ACCESS_DENIED`) | Konsisten | Diperbarui di Recon B & C |
| Open Owner Decisions (17) | `OOD-3.2-2` `LOCKED`; `OOD-3.2-1`, `-3`, `-4`, `-5` tetap `OPEN` | Konsisten | Tidak berubah |
| Change Log (18) | Tambah `18.4` (Recon B), `18.5` (Recon C), dan `18.6` (Recon D) | Konsisten | Diperbarui di Recon B, C & D |

## Lampiran B — Final Self-Assessment

| Temuan / Area | Pertanyaan Penutup | Status | Dasar Penilaian |
|---|---|---|---|
| **A — Membership Provenance & Operational Consequence** | Apakah konsekuensi operasional fail-closed, larangan *implicit promotion*, dan aturan JIT telah dijelaskan tanpa mengklaim provenance selesai? | **`PARTIALLY CLOSED`** *(target contract selesai; runtime provenance **`NOT VERIFIED`**)* | Seluruh baris tanpa bukti provenance dianggap `unverified_historical`; JIT tidak memperbaiki membership dasar tidak terverifikasi; fungsi Admin/HR tenant-wide belum dapat dipakai via membership tidak terverifikasi sampai `OOD-3.2-4`; Supervisor/Operator tetap jalan via active `project_assignments`. |
| **B — Attendance Payload Contract** | Apakah seluruh dimensi enum (`012_attendance_contract_v2.sql`), perilaku reject/server-authoritative/ignore, dan kontrak per endpoint telah dipisahkan tegas? | **`CLOSED`** *(level target contract)* | Section 4.0–4.3 & T-02a/b/c memisahkan tegas keempat dimensi Migration 012, melarang spoofing enum valid oleh client, dan memetakan seluruh endpoint tanpa mengklaim sudah terimplementasi. |
| **C — Unified Pairing & Correction Concurrency** | Apakah keempat jalur (auto-pairing, explicit pairing, correction Check-In, correction Check-Out) memakai protokol lock `check_in` → `check_out` yang konsisten termasuk kondisi belum ada Check-Out? | **`PARTIALLY CLOSED`** *(desain **`LOCKED`**; bukti runtime **`NOT VERIFIED`** / **`BLOCKED`**)* | Bagian 8.4 & 10.6 menjelaskan serialisasi lock parent `check_in`, post-lock revalidation, `40P01`/`55P03` atomic rollback tanpa auto-retry yang dikarang di `/correct`. Bukti race condition nyata menunggu isolated E2E (Gate 3.2F, **`BLOCKED`**). |
| **D & E — T-38 Scope & Unit/Mock vs E2E `BLOCKED` Split** | Apakah T-38 menguji assignment aktual (termasuk multi-assignment sah) dan T-35/T-38 memisahkan Unit/Mock dari E2E `BLOCKED`? | **`CLOSED`** *(level spesifikasi test; eksekusi E2E tetap **`BLOCKED`**)* | A10 & T-38 membedakan 3 jalur peran dan multi-assignment sah; T-35, T-36, T-37, T-38 memisahkan tegas cakupan Unit/Mock dari E2E **`BLOCKED`** (Gate 3.2F). |

## Lampiran C — Ringkasan `NOT VERIFIED`, `BLOCKED`, & `OPEN OWNER DECISION`

**`NOT VERIFIED`:**
1. Mekanisme runtime & provenance baris `account_companies` historis (`admin`/`user`) hasil cross-join Migration 005 vs grant eksplisit *(memengaruhi kesiapan otorisasi Admin/HR di Production; diperlakukan fail-closed & menjadi dependency `OOD-3.2-4`)*.
2. Detail `GRANT`/`pg_roles`/`BYPASSRLS` role koneksi runtime terhadap `approvals` (Bagian 9).
3. Eksekusi penuh `db/bootstrap-core-tables.mjs` + migration `001..012` pada database PostgreSQL baru.
4. Perilaku runtime `search_path`, FK, function, dan cleanup pada ephemeral schema (dinyatakan tidak kompatibel secara statis).
5. Ketersediaan infrastruktur dedicated test database di luar repository.
6. Perilaku lock & race condition pairing (C12–C15, C17) dan koreksi timestamp (T-36) pada database nyata.

**`BLOCKED`:**
1. **Gate 3.2E (bagian pemisahan/guard `tests/field-live-pg.test.mjs` / T-34):** Memerlukan otorisasi eksplisit Owner sebelum mengubah test harness.
2. **Gate 3.2F — Jalur Non-Admin (Employee, Supervisor, Operator):** **`BLOCKED`** oleh **`OOD-3.2-5`** sampai dedicated PostgreSQL test database dan seluruh isolation guard G1–G11 terverifikasi.
3. **Gate 3.2F — Jalur Admin/HR (A2, A5, T-03 Admin, T-20, T-22, T-28 Admin):** **`BLOCKED`** oleh **`OOD-3.2-5` DAN `OOD-3.2-4`** (mekanisme provenance membership, karena skema `db/001..012` tidak memiliki kolom provenance dan Migration 013 dilarang di Gate 3.2).

**`OPEN OWNER DECISION` (`OPEN`):**
- **`OOD-3.2-1`:** Kewenangan review `operator_proposal` (blocker Gate 3.2C).
- **`OOD-3.2-3`:** Penjadwalan Migration 013 terpisah pasca-Gate 3.2 untuk DB trigger append-only `approvals` & least-privilege DB role.
- **`OOD-3.2-4`:** Hardening lintas-modul pra-Production (penghapusan bypass `dev` non-attendance, rekonsiliasi & mekanisme provenance historical membership `account_companies`, konfigurasi `SIDANDI_ENV`/`NODE_ENV` tanpa melemahkan TLS).
- **`OOD-3.2-5`:** Provisioning dedicated PostgreSQL test database (`TEST_DATABASE_URL` + marker target) & otorisasi pemisahan `tests/field-live-pg.test.mjs`.

*(Catatan: `OOD-3.2-2` sudah **`LOCKED` Option A** dan tidak lagi berstatus `OPEN`.)*
