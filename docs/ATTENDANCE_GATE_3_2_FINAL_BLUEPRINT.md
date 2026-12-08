# SiDANDI Attendance — Gate 3.2 Final Architecture & Execution Blueprint
## Backend Attendance Contract, Workflow & RBAC

---

## 1. Document Control & Authorization Status

| Field | Value |
|---|---|
| **Document Path** | `docs/ATTENDANCE_GATE_3_2_FINAL_BLUEPRINT.md` |
| **Phase / Gate** | Phase 3+ / Gate 3.2 — Backend Attendance Contract, Workflow & RBAC |
| **Mode** | `STRICT READ-ONLY DISCOVERY, DESIGN REFINEMENT & BLUEPRINT AUTHORING` |
| **Implementation Authorization** | **NOT AUTHORIZED** (menunggu independent review & persetujuan eksplisit Owner) |
| **Active Render Environment** | **DEVELOPMENT** (`https://sidandi-z8dm.onrender.com`) — *bukan Production* |
| **Active Supabase Environment** | **DEVELOPMENT** (Migration `012_attendance_contract_v2.sql` diterapkan `2026-12-08T08:00:53.703Z`) |
| **Production Status** | **BELUM AKTIF** (target sekitar pertengahan Januari 2027) |
| **Authoring Timestamp** | `2026-12-08 15:25 +07:00` |
| **Classification Legend** | `VERIFIED FACT` · `OWNER LOCKED DECISION` · `TECHNICAL RECOMMENDATION` · `OPEN TECHNICAL QUESTION` · `NOT VERIFIED` |

---

## 2. Executive Summary

Gate 3.2 mengubah backend absensi SiDANDI dari endpoint perekaman fase awal menjadi **enforcement engine aturan bisnis, RBAC, siklus review, sinkronisasi offline, audit trail, dan ringkasan dasbor** yang berdiri di atas Migration 012 (`VERIFIED FACT`).

- **Filosofi Utama (`OWNER LOCKED DECISION`):** **Digital-first, not digital-only.** Digitalisasi mempermudah administrasi tanpa memindahkan beban proporsional berlebih ke karyawan lapangan. Seluruh jalur sah — *digital non-biometric online*, *offline sync*, *traditional direct authority*, dan *operator proposal* — ditegakkan otoritatif di backend dengan pembuktian jujur tanpa klaim biometrik palsu.
- **Arsitektur Modul (`TECHNICAL RECOMMENDATION`):** Pisahkan seluruh logika murni kontrak & kebijakan ke modul baru **`server/attendanceContract.mjs`** (0 side effects, 100% unit-testable) dan ekstrak orkestrasi endpoint attendance ke sub-router kohesif **`server/routes/fieldAttendance.mjs`** yang dipasang oleh **`server/routes/field.mjs`** (menjaga `field.mjs` yang sudah 2,245 baris tidak semakin membengkak dan menjaga 0 regresi pada timesheet/media/auth).
- **Kesiapan Desain:** Seluruh 4 *Open Owner Decisions* (OOD-1 s/d OOD-4) dan pemisahan aturan self-approval antara `review` dan `review_reopen` telah dikunci Owner. Tidak diperlukan Migration 013 (`VERIFIED FACT`).
- **Status Akhir:** **`READY FOR INDEPENDENT DESIGN REVIEW`**.

---

## 3. Owner Locked Decisions (`OWNER LOCKED DECISION`)

Seluruh keputusan berikut final dan **tidak dibuka ulang**:

1. **Digital non-biometric online:** `attendance_method = 'digital_non_biometric'`, `attendance_source = 'field_pwa_online'`, `verification_level = 'authenticated_session'`, `review_status = 'recorded_direct'`, tanpa approval rutin, tanpa foto wajib, GPS/geofence bersifat advisory.
2. **Offline attendance:** `attendance_method = 'offline_fallback'`, `attendance_source = 'field_pwa_offline_sync'`, `verification_level = 'authenticated_session'`, `review_status = 'pending'`, wajib review Supervisor (tidak pernah otomatis `recorded_direct` atau `approved`).
3. **Traditional — Supervisor:** `attendance_method = 'traditional'`, `attendance_source = 'supervisor_entry'`, `verification_level = 'manual_recorded'`, `review_status = 'recorded_by_authority'`.
4. **Traditional — Admin/HR:** `attendance_method = 'traditional'`, `attendance_source = 'admin_reconciliation'`, `verification_level = 'manual_recorded'`, `review_status = 'recorded_by_authority'`.
5. **Traditional — Operator Komputer:** `attendance_method = 'traditional'`, `attendance_source = 'operator_proposal'`, `verification_level = 'manual_recorded'`, `review_status = 'pending'`. Operator hanya dapat mengajukan proposal & memperbaiki/resubmit proposal miliknya yang `rejected`; tidak boleh approve/reject/reopen.
6. **`paper_sheet_import`:** Disiapkan pada schema Migration 012 untuk jalur impor fase berikutnya; pencatatan biasa dilarang mengklaim `paper_sheet_import` tanpa proses impor resmi.
7. **Legacy payload `POST /attendances`:** Tetap kompatibel; request lama tanpa dimensi baru dinormalisasi server menjadi digital non-biometric online (`recorded_direct`, `authenticated_session`), tanpa klaim biometrik.
8. **Review Self-Approval Guard:** Supervisor & Admin/HR dilarang approve/reject absensi miliknya sendiri (`reviewer.employeeId === attendance.employee_id`), yang ia catat (`reviewer.username === attendance.recorded_by`), atau milik akun proposal yang sama → **`403 SELF_APPROVAL_FORBIDDEN`**.
9. **Pemisahan Reopen vs Self-Approval:** Self-approval guard untuk approve/reject **tidak otomatis berlaku** untuk `review_reopen`. `review_reopen` menegakkan otorisasi **Admin/HR tenant**, status final (`approved`/`rejected`), alasan wajib, dan audit trail (Supervisor & Operator dilarang reopen).
10. **Admin/HR `data_correction` (Opsi A Strict):** Admin/HR hanya boleh `data_correction` setelah **active `review_reopen` cycle** yang sah. Admin/HR **tidak boleh** langsung mengoreksi `recorded_by_authority`, **termasuk catatan yang dibuat oleh Admin/HR itu sendiri**.
11. **Supervisor `data_correction`:** Supervisor boleh mengoreksi `recorded_by_authority` dalam cakupan proyeknya.
12. **Supervisor Project Scope (OOD-3 = BOTH):** `assignment.supervisor_username === caller.username` **ATAU** caller memiliki active assignment pada `project_id` yang sama dengan `field_role = 'supervisor_engineer'`, tetap terikat tenant (`company_id`), proyek, assignment aktif, dan keanggotaan valid.
13. **Out-of-Scope Gate 3.2:** `recorded_direct` dan `legacy_recorded` berada di luar mekanisme correction/reopen Gate 3.2 (memerlukan dispute workflow khusus pada fase berikutnya).
14. **Offline Pairing & Derived Warning:** Check-In & Check-Out punya `review_status` independen; Check-Out boleh berpasangan dengan Check-In `pending`; Check-In `rejected` tidak otomatis menolak Check-Out; Check-Out menerima derived warning **`PAIRED_CHECK_IN_REJECTED`** saat read-time; overnight shift ≤ 18 jam.
15. **Pairing Conflict Error Code (OOD-4):** Konflik unique `attendances_paired_check_in_uidx` tetap menggunakan **`409 DUPLICATE_ATTENDANCE`** (bukan `CHECK_IN_ALREADY_PAIRED`).
16. **Database & Metrik:** Tidak ada Migration 013; `supervisor_verified` dikecualikan (D1); `legacy_recorded` terpisah dari recognized (D3); `approvals.change_payload` hanya diisi pada `action = 'revised'`; direct authority recording tidak dipalsukan menjadi `submitted → approved`.

---

## 4. Verified Repository Baseline (`VERIFIED FACT`)

| Repository | Path | Branch | Active `HEAD` SHA | Working Tree |
|---|---|---|---|---|
| **SiDANDI (Main)** | `D:\DANDI2\SiDANDI` | `main` | `681dab7fe84a14237332a2e2c62a45bd69155d38` | `M tests/field-schema.test.mjs`, `?? db/012_attendance_contract_v2.sql`, `?? docs/FACE_RECOGNITION_ATTENDANCE_BLUEPRINT.md` |
| **SiDANDI-Field** | `D:\DANDI2\SiDANDI-Field` | `main` | `bac40a059531d593ac8ef1399e5c137b0c7cefdb` | Clean |

- Regression terakhir yang tercatat pada Gate 3.1 (`VERIFIED FACT`): Main `71/71` tests PASS (8 files, 10 suites), Main build PASS, ESLint `field-schema.test.mjs` 0 error; Field `39/39` tests PASS (13 suites), typecheck 0 error, lint 0 error, build PASS.

---

## 5. Actual Database Schema (Post-Migration 012 — Supabase DEVELOPMENT) (`VERIFIED FACT`)

Diverifikasi langsung pada live Supabase DEVELOPMENT (`2026-12-08T08:00:53.703Z`, `current_database() = postgres`, `current_schema() = public`, `search_path = "$user", public, extensions`, `DATABASE_SSL = verify-full`):

- **`schema_migrations`:** `12` baris (`001_phase1.sql` s/d `012_attendance_contract_v2.sql` tepat satu kali).
- **`attendances` (`32` kolom, `18` constraints, `9` indexes, `0` rows):**
  - 21 kolom lama (`009_field_core.sql`): `id`, `client_event_id` (unique `attendances_client_event_id_key`), `company_id`, `employee_id`, `assignment_id`, `work_date`, `attendance_type`, `paired_check_in_id`, `client_timestamp`, `server_received_at`, `timezone`, `lat`, `lng`, `accuracy_m`, `gps_status`, `distance_from_site_m`, `media_id`, `photo_r2_key`, `photo_bypass_reason`, `verification_flags`, `created_at`.
  - 11 kolom baru (`012_attendance_contract_v2.sql`): `attendance_method` (`NOT NULL DEFAULT 'legacy_unknown'`), `attendance_source` (`NOT NULL DEFAULT 'legacy_unknown'`), `verification_level` (`NOT NULL DEFAULT 'legacy_unknown'`), `review_status` (`NOT NULL DEFAULT 'legacy_recorded'`), `revision_no` (`integer NOT NULL DEFAULT 1 CHECK >= 1`), `recorded_by` (`FK accounts(username) ON DELETE RESTRICT`), `reviewed_by` (`FK accounts(username) ON DELETE RESTRICT`), `reviewed_at` (`timestamptz`), `review_reason` (`text CHECK null or trim>0`), `source_reference` (`text CHECK null or trim>0`), `device_id` (`varchar(80) CHECK null or trim>0`).
  - Unique & Index kunci: `attendances_pkey`, `attendances_client_event_id_key`, `attendances_daily_type_uidx` (`employee_id, assignment_id, work_date, attendance_type`), `attendances_paired_check_in_uidx` (`paired_check_in_id WHERE NOT NULL`), `attendances_open_checkin_idx`, `attendances_review_queue_idx` (`company_id, work_date DESC WHERE review_status='pending'`), `attendances_assignment_review_idx` (`assignment_id, review_status, work_date DESC`).
- **`approvals` (`10` kolom, `6` constraints, `2` indexes, `0` rows):** `id`, `company_id`, `entity_type IN ('timesheet','attendance')`, `entity_id`, `revision_no >= 1`, `action IN ('submitted','approved','rejected','revised')`, `actor_username FK ON DELETE RESTRICT`, `remarks`, `created_at`, **`change_payload jsonb NULL`**. Index: `approvals_pkey`, `approvals_entity_idx (entity_type, entity_id, created_at DESC)`.
- **`sync_logs` (`10` kolom, `3` constraints, `2` indexes):** PK `sync_logs_pkey (client_event_id)`, `username`, `device_id`, `entity_type`, `payload_hash`, `target_entity_id`, `status IN ('applied','duplicate','conflict','rejected')`, `client_timestamp`, `server_synced_at`, `detail`.
- **`project_assignments` (`15` kolom) & `accounts` (`8` kolom):** `project_assignments.field_role IN ('supervisor_engineer','operator_komputer','tenaga_ahli')`, `supervisor_username`, `project_assignments_id_company_emp_uk (id, company_id, employee_id)`, `accounts.employee_id`.

---

## 6. Existing Backend Architecture (`VERIFIED FACT`)

```mermaid
flowchart TD
    Client["SiDANDI Field PWA (/field/*) & Web Admin"] --> Server["preview-server.mjs (Node HTTP Monolith)"]
    Server --> FieldRouter["server/routes/field.mjs (2,245 lines)"]
    FieldRouter --> Auth["requireIdentity + loadUserFieldContext()"]
    FieldRouter --> Logic["server/fieldLogic.mjs (Pure helpers)"]
    FieldRouter --> Sec["server/security.mjs & server/tenantIsolation.mjs"]
    FieldRouter --> NewContract["[Gate 3.2A] server/attendanceContract.mjs (Pure Engine)"]
    FieldRouter --> NewSubRouter["[Gate 3.2B-E] server/routes/fieldAttendance.mjs"]
    NewSubRouter --> NewContract
    NewSubRouter --> PG["Supabase DEVELOPMENT PostgreSQL (TLS verify-full)"]
    FieldRouter --> R2["Cloudflare R2 (Field/<company>/...)"]
```

- **Kondisi Aktual (`VERIFIED FACT`):**
  - `preview-server.mjs:2143` menyuntikkan dependency (`getDbPool`, `requireIdentity`, `resolveRequestCompanyContext`, `sendJson`, `readRawBody`, dll.) ke `createFieldRoutes()`.
  - `loadUserFieldContext()` (`field.mjs:103-179`) memuat `employeeId`, `companyRoles`, `adminCompanyIds`, `supervisedProjectIds` (saat ini hanya dari `supervisor_username`), `operatorProjectIds` (`field_role = 'operator_komputer'`), dan `activeFieldRoles`. **Gap OOD-3:** `loadUserFieldContext()` perlu turut mengembalikan `supervisorEngineerProjectIds` (`select distinct project_id, company_id from project_assignments where employee_id = $1 and status = 'active' and field_role = 'supervisor_engineer'`) agar kedua jalur OOD-3 terverifikasi dari DB secara fail-closed!
  - `approvals` hanya ditulis via `INSERT` pada `field.mjs:1936, 1942, 2054, 2070` — **0 jalur `UPDATE`/`DELETE` pada `approvals`** di seluruh kode aplikasi (`VERIFIED FACT`).

---

## 7. Attendance Data Flow

```mermaid
flowchart LR
    subgraph Online["Jalur Online"]
        Emp["Employee (Field PWA)"] -->|"POST /attendances"| P1["recorded_direct\n(authenticated_session)"]
    end
    subgraph Offline["Jalur Offline"]
        EmpOff["Employee (IndexedDB)"] -->|"POST /sync/batch\n(group + chrono sort)"| P2["pending\n(offline_fallback) + approvals.submitted"]
    end
    subgraph Trad["Jalur Traditional"]
        SupAdm["Supervisor / Admin-HR"] -->|"POST /attendances/traditional"| P3["recorded_by_authority\n(manual_recorded)"]
        Op["Operator Komputer"] -->|"POST /attendances/traditional"| P4["pending\n(operator_proposal) + approvals.submitted"]
    end
    P2 --> Rev["POST /attendances/review\n(Dual Self-Approval Guard)"]
    P4 --> Rev
    Rev -->|"approve / reject"| Fin["approved / rejected"]
    Fin -->|"Admin/HR POST /:id/reopen"| Reop["pending (Active Reopen Cycle, rev+1)"]
    Reop -->|"Admin/HR POST /:id/correct"| Reop
    Reop --> Rev
    P3 -->|"Supervisor POST /:id/correct"| P3
    Fin -->|"Operator POST /:id/resubmit (rejected only)"| P4
```

---

## 8. API Contracts (`TECHNICAL RECOMMENDATION`)

### 8.1 `POST /api/v1/field/attendances` (Digital Non-Biometric Online & Legacy Compatible)
- **Actor:** Authenticated Employee (`userCtx.employeeId != null`).
- **Client Body:** `{ clientEventId (UUID), assignmentId (UUID), attendanceType ('check_in'|'check_out'), clientTimestamp (ISO), lat?, lng?, accuracyM?, gpsStatus?, mediaId?, photoBypassReason?, pairedCheckInId?, attendanceMethod? ('digital_non_biometric') }`.
- **Server-Assigned (Client Input Ignored):** `employee_id = userCtx.employeeId`, `company_id = assignment.company_id`, `attendance_method = 'digital_non_biometric'`, `attendance_source = 'field_pwa_online'`, `verification_level = 'authenticated_session'`, `review_status = 'recorded_direct'`, `revision_no = 1`, `recorded_by = userCtx.username`, `device_id = reqDeviceId || null`.
- **Validation:** Tidak lagi mewajibkan `mediaId` atau `photoBypassReason` untuk `digital_non_biometric`; bila `mediaId` disertakan tetap divalidasi `field_media FOR UPDATE` dan dilampirkan (kompatibel payload lama).
- **Audit:** 0 baris di `approvals`; 1 baris di `sync_logs (status='applied')`.
- **Responses:** `201 { ok: true, status: 'applied', targetEntityId, record }`; `200 { ok: true, status: 'duplicate', ... }`; `400/403/409/422`.

### 8.2 `POST /api/v1/field/attendances/traditional` (Supervisor Direct, Admin/HR Direct, Operator Proposal)
- **Actor:** Supervisor (OOD-3 BOTH pada proyek assignment), Admin/HR (`assignment.company_id ∈ adminCompanyIds`), atau Operator Komputer (`assignment.project_id ∈ operatorProjectIds` & `assignment.company_id` cocok). Employee biasa → `403 FORBIDDEN`.
- **Client Body:** `{ clientEventId (UUID), assignmentId (UUID), targetEmployeeId (int), attendanceType ('check_in'|'check_out'), clientTimestamp (ISO), sourceReference? (string), reason (string, wajib), pairedCheckInId? (UUID) }`.
- **Strict Target Validation:** `project_assignments` dicari dengan `WHERE id = $assignmentId AND employee_id = $targetEmployeeId AND status = 'active'` — menolak `403`/`422` bila `targetEmployeeId` tidak cocok dengan assignment atau di luar tenant/proyek actor. **`userCtx.employeeId` TIDAK dipakai sebagai target!**
- **Server-Assigned:**
  - **Supervisor (proyek):** `attendance_method='traditional'`, `attendance_source='supervisor_entry'`, `verification_level='manual_recorded'`, `review_status='recorded_by_authority'`, `recorded_by=userCtx.username`, `device_id=null`. *(Audit `approvals`: tidak ada — direct authority tidak dipalsukan menjadi `submitted → approved`.)*
  - **Admin/HR (tenant):** `attendance_method='traditional'`, `attendance_source='admin_reconciliation'`, `verification_level='manual_recorded'`, `review_status='recorded_by_authority'`, `recorded_by=userCtx.username`, `device_id=null`. *(Dilarang menerima `paper_sheet_import` dari endpoint ini.)*
  - **Operator Komputer (proyek):** `attendance_method='traditional'`, `attendance_source='operator_proposal'`, `verification_level='manual_recorded'`, `review_status='pending'`, `recorded_by=userCtx.username`, `device_id=null` + **atomic `INSERT approvals (action='submitted', revision_no=1, actor_username=userCtx.username, remarks=reason)`**.
- **Role Priority bila Actor Punya Multi-Role pada Proyek/Tenant Sama (`TECHNICAL RECOMMENDATION`):** Prioritas deterministik untuk `POST /traditional`: **Admin/HR tenant (`admin_reconciliation`)** > **Supervisor proyek (`supervisor_entry`)** > **Operator Komputer (`operator_proposal`)** — atau izinkan hint eksplisit `entryRole` yang hanya boleh **menurunkan** (mis. Supervisor yang juga Operator), tidak pernah **menaikkan** privilege!

### 8.3 `POST /api/v1/field/attendances/review` (Approve / Reject)
- **Actor:** Supervisor proyek (OOD-3 BOTH) atau Admin/HR tenant (`company_id ∈ adminCompanyIds`). Operator/Employee → `403`.
- **Body:** `{ attendanceId (UUID), action ('approve'|'reject'), reason? (wajib non-empty saat 'reject') }`.
- **Guards (dalam `FOR UPDATE`):** status harus `'pending'` (`409 ALREADY_REVIEWED` / `409 INVALID_STATE_TRANSITION`), lolos **Dual Self-Approval Guard** (`403 SELF_APPROVAL_FORBIDDEN`).
- **Mutation:** `review_status = 'approved'|'rejected'`, `reviewed_by = userCtx.username`, `reviewed_at = now()`, `review_reason = cleanReason || null` (**`verification_level` TIDAK berubah**, **`revision_no` TIDAK berubah**), `INSERT approvals (action='approved'|'rejected', revision_no=current, remarks=cleanReason||'', change_payload=NULL)`.

### 8.4 `POST /api/v1/field/attendances/:id/reopen` (`review_reopen`)
- **Actor:** **Admin/HR tenant ONLY** (`company_id ∈ adminCompanyIds`, atau `dev`). Supervisor & Operator → `403 FORBIDDEN`.
- **Body:** `{ reason (wajib non-empty) }`.
- **Guards (`FOR UPDATE`):** `review_status IN ('approved','rejected')` (ditolak `409 INVALID_STATE_TRANSITION` untuk `pending`, `recorded_direct`, `legacy_recorded`, `recorded_by_authority`). **TIDAK** menerapkan self-approval guard review (sesuai Keputusan 2.3!).
- **Mutation:** Ambil `prevApproval = latest approvals row for entity_id`; `review_status = 'pending'`, `reviewed_by = NULL`, `reviewed_at = NULL`, `review_reason = NULL`, `revision_no = revision_no + 1`; `INSERT approvals (action='revised', revision_no=newRev, remarks=reason, change_payload={ correction_type:'review_reopen', previous_approval_id: prevApproval?.id ?? null, before:{ review_status, reviewed_by, reviewed_at, review_reason }, after:{ review_status:'pending' } })`.

### 8.5 `POST /api/v1/field/attendances/:id/correct` (`data_correction`)
- **Actor & Precondition (`FOR UPDATE`):**
  - **Admin/HR tenant:** Hanya jika record dalam **Active `review_reopen` Cycle** (`review_status === 'pending'` AND `last_reopen_rev > COALESCE(last_final_rev, 0)`). Pada `approved`/`rejected` → `409 REOPEN_REQUIRED`; pada `recorded_by_authority` (termasuk buatannya sendiri!) → `403 FORBIDDEN`; pada `pending` biasa → `403 FORBIDDEN`.
  - **Supervisor proyek (OOD-3 BOTH):** Hanya jika `review_status === 'recorded_by_authority'` dalam cakupan proyeknya.
  - Pada `recorded_direct` atau `legacy_recorded` (semua role) → `409 INVALID_STATE_TRANSITION` (di luar scope Gate 3.2).
- **Body:** `{ reason (wajib), changes: { clientTimestamp?, sourceReference? } }` (minimal 1 field berubah).
- **Mutation:** Update field yang berubah + validasi `work_date` & pairing window bila `clientTimestamp` berubah; **`review_status` TETAP** (`pending` untuk Admin/HR, `recorded_by_authority` untuk Supervisor); `revision_no = revision_no + 1`; `INSERT approvals (action='revised', revision_no=newRev, remarks=reason, change_payload={ correction_type:'data_correction', previous_approval_id, before, after })`.

### 8.6 `POST /api/v1/field/attendances/:id/resubmit` (`resubmission`)
- **Actor:** **Operator Komputer ONLY** pada proyeknya (`operatorProjectIds`) di mana `attendance_source === 'operator_proposal'` DAN `lower(recorded_by) === lower(userCtx.username)`.
- **Body:** `{ reason (wajib), changes?: { clientTimestamp?, sourceReference? } }`.
- **Guard (`FOR UPDATE`):** `review_status === 'rejected'` (bukan `approved`, `pending`, dll. → `409 INVALID_STATE_TRANSITION`).
- **Mutation (1 Kenaikan `revision_no` Saja!):** `revision_no = revision_no + 1`, `review_status = 'pending'`, `reviewed_by = NULL`, `reviewed_at = NULL`, `review_reason = NULL`; jika `changes` mengubah field faktual → `INSERT approvals (action='revised', revision_no=newRev, change_payload={ correction_type:'resubmission', previous_approval_id, before, after })`; lalu `INSERT approvals (action='submitted', revision_no=newRev, remarks=reason, change_payload=NULL)`.

---

## 9. Recording Dimension Matrix (`OWNER LOCKED DECISION`)

| Jalur | `attendance_method` | `attendance_source` | `verification_level` | `review_status` | `recorded_by` | `device_id` |
|---|---|---|---|---|---|---|
| Digital Non-Biometric Online (baru & legacy payload) | `digital_non_biometric` | `field_pwa_online` | `authenticated_session` | `recorded_direct` | `caller.username` | `X-Device-Id` / `NULL` |
| Offline Sync (`POST /sync/batch`) | `offline_fallback` | `field_pwa_offline_sync` | `authenticated_session` | `pending` | `caller.username` | `X-Device-Id` / `NULL` |
| Traditional — Supervisor | `traditional` | `supervisor_entry` | `manual_recorded` | `recorded_by_authority` | `caller.username` | `NULL` |
| Traditional — Admin/HR | `traditional` | `admin_reconciliation` | `manual_recorded` | `recorded_by_authority` | `caller.username` | `NULL` |
| Traditional — Operator Proposal | `traditional` | `operator_proposal` | `manual_recorded` | `pending` | `caller.username` | `NULL` |
| Legacy Data (Pra-012) | `legacy_unknown` | `legacy_unknown` | `legacy_unknown` | `legacy_recorded` | `NULL` | `NULL` |
| Future Biometric *(Bukan Gate 3.2)* | `biometric` | `field_pwa_online` | `biometric_verified` | `auto_verified` | `caller.username` | `X-Device-Id` |

---

## 10. RBAC & Tenant Isolation Matrix (`OWNER LOCKED DECISION` + `TECHNICAL RECOMMENDATION`)

### Urutan Fail-Closed Enforcement (7 Lapisan)
1. **Authenticated Identity (`401`):** Bearer session valid.
2. **Tenant Context (`403`):** `account_companies` fail-closed (`[]`) — tidak pernah lintas NKP ↔ PHL.
3. **Actor Role (`403`):** Cek role otoritatif server (bukan payload, bukan `employees.jabatan`).
4. **Target Employee (`403`/`422`):** Validasi `targetEmployeeId` terhadap `project_assignments` aktif.
5. **Project / Assignment Scope (`403`):** OOD-3 BOTH untuk Supervisor; `adminCompanyIds` untuk Admin/HR; `operatorProjectIds` untuk Operator.
6. **Resource State (`409`):** Cek transisi valid di bawah `FOR UPDATE`.
7. **Dual Self-Approval Guard (`403 SELF_APPROVAL_FORBIDDEN`):** **Hanya pada aksi `review` (approve/reject)** — berlaku untuk seluruh role termasuk `dev`.

| Actor | Online Digital | Traditional Direct | Operator Proposal | Review (Approve/Reject) | Reopen | Data Correction | Resubmit |
|---|---|---|---|---|---|---|---|
| **Employee biasa** | **Allow** (self active assignment) | Deny (`403`) | Deny (`403`) | Deny (`403`) | Deny (`403`) | Deny (`403`) | Deny (`403`) |
| **Operator Komputer** | **Allow** (self) | Deny (`403`) | **Allow** (`operatorProjectIds`, `pending`) | Deny (`403`) | Deny (`403`) | Deny langsung (`403`) | **Conditional** (hanya proposal `rejected` miliknya) |
| **Supervisor (`supervisor_username`)** | **Allow** (self) | **Allow** (proyeknya, `supervisor_entry`) | Deny (naik ke direct) | **Conditional** (proyeknya, bukan self → `403 SELF_APPROVAL_FORBIDDEN`) | Deny (`403`) | **Conditional** (hanya `recorded_by_authority` di proyeknya) | Deny (`403`) |
| **Supervisor (`field_role = supervisor_engineer`)** | **Allow** (self) | **Allow** (proyek & tenant sama, `supervisor_entry`) | Deny | **Conditional** (proyek & tenant sama, bukan self) | Deny (`403`) | **Conditional** (hanya `recorded_by_authority` di proyek & tenant sama) | Deny (`403`) |
| **Admin / HR Tenant** | **Allow** (bila punya `employee_id`) | **Allow** (`adminCompanyIds`, `admin_reconciliation`) | Deny | **Conditional** (`adminCompanyIds`, bukan self) | **Allow** (`adminCompanyIds`, status `approved`/`rejected`, tanpa self-approval block) | **Conditional** (HANYA dalam active `review_reopen` cycle; **DENY** pada `recorded_by_authority` termasuk buatannya sendiri!) | Deny (`403`) |
| **Global `dev`** | **Allow** (bila punya `employee_id`) | **Allow** (`admin_reconciliation`) | Deny | **Conditional** (bukan self — tetap kena `403 SELF_APPROVAL_FORBIDDEN`) | **Allow** (status final) | **Conditional** (sama seperti Admin/HR: hanya dalam active `review_reopen` cycle) | Deny (`403`) |

---

## 11. State Machine (`OWNER LOCKED DECISION`)

```mermaid
stateDiagram-v2
    [*] --> recorded_direct : Online Digital (POST /attendances)
    [*] --> recorded_by_authority : Traditional Supervisor / Admin-HR
    [*] --> pending : Offline Sync (/sync/batch) OR Operator Proposal
    [*] --> legacy_recorded : Historical Rows (Pre-012)

    recorded_by_authority --> recorded_by_authority : Supervisor data_correction (rev+1, revised)
    pending --> approved : Review Approve (Dual Self-Approval Guard)
    pending --> rejected : Review Reject (Dual Self-Approval Guard, reason wajib)
    rejected --> pending : Operator Resubmit (rev+1, revised+submitted)
    approved --> pending : Admin/HR review_reopen (rev+1, Active Cycle)
    rejected --> pending : Admin/HR review_reopen (rev+1, Active Cycle)
    pending --> pending : Admin/HR data_correction (Active Reopen Cycle only, rev+1)
```

| Current State | Actor | Action | Next State | Revision Change | Approval Record |
|---|---|---|---|---|---|
| `pending` | Supervisor / Admin-HR (non-self) | `approve` | `approved` | `+0` | `approved` (`change_payload=NULL`) |
| `pending` | Supervisor / Admin-HR (non-self) | `reject` | `rejected` | `+0` | `rejected` (`change_payload=NULL`) |
| `approved` / `rejected` | Admin/HR Tenant | `review_reopen` | `pending` | **`+1`** | `revised` (`correction_type='review_reopen'`) |
| `pending` *(active reopen cycle)* | Admin/HR Tenant | `data_correction` | `pending` | **`+1`** | `revised` (`correction_type='data_correction'`) |
| `recorded_by_authority` | Supervisor (project scope) | `data_correction` | `recorded_by_authority` | **`+1`** | `revised` (`correction_type='data_correction'`) |
| `rejected` *(own `operator_proposal`)* | Operator Komputer | `resubmit` (+ optional fix) | `pending` | **`+1`** *(tepat 1x)* | `revised` *(bila ada ubah data)* + `submitted` |
| `recorded_direct` / `legacy_recorded` | Semua Actor | `reopen` / `correct` / `review` | **DITOLAK** (`409 INVALID_STATE_TRANSITION`) | — | Tidak ada |

---

## 12. Review, Reopen, & Active Cycle Lifecycle (Concrete Row Walkthroughs)

```mermaid
sequenceDiagram
    participant Adm as "Admin/HR Tenant"
    participant API as "fieldAttendance.mjs"
    participant DB as "PostgreSQL (attendances + approvals)"

    Adm->>API: POST /:id/reopen { reason }
    API->>DB: BEGIN + SELECT ... FROM attendances WHERE id=$1 FOR UPDATE
    API->>DB: Verify review_status IN (approved, rejected)
    API->>DB: UPDATE attendances SET review_status='pending', reviewed_*=NULL, revision_no=rev+1
    API->>DB: INSERT approvals (action='revised', rev=newRev, change_payload.correction_type='review_reopen')
    API->>DB: COMMIT

    Adm->>API: POST /:id/correct { changes, reason } (Correction #1 & #2)
    API->>DB: BEGIN + SELECT ... FROM attendances WHERE id=$1 FOR UPDATE
    API->>DB: Verify review_status='pending' AND last_reopen_rev > COALESCE(last_final_rev, 0)
    API->>DB: UPDATE attendances SET fields, revision_no=rev+1
    API->>DB: INSERT approvals (action='revised', rev=newRev, change_payload.correction_type='data_correction')
    API->>DB: COMMIT
```

### Formal Active Reopen Cycle Check (Deterministic — 0 Extra Columns)
Di bawah `FOR UPDATE` pada `attendances`:
- `last_reopen_rev = MAX(revision_no)` pada `approvals` (`entity_type='attendance'`, `entity_id=id`, `action='revised'`, `change_payload->>'correction_type' = 'review_reopen'`).
- `last_final_rev = MAX(revision_no)` pada `approvals` (`entity_type='attendance'`, `entity_id=id`, `action IN ('approved','rejected')`).
- **Active Reopen Cycle = TRUE** jika dan hanya jika `attendances.review_status === 'pending' && last_reopen_rev !== null && last_reopen_rev > (last_final_rev ?? 0)`.
- `previous_approval_id` = `id` baris terbaru di `approvals` untuk `(entity_type='attendance', entity_id=id)` (urut `created_at DESC, revision_no DESC`).

### Contoh Kronologis Baris DB (7 Skenario Wajib)
1. **Pending → Approved:** `attendances(status='pending', rev=1)` → `approve` → `attendances(status='approved', rev=1, reviewed_by='sup1')` + `approvals(id=A2, action='approved', rev=1, change_payload=NULL)`.
2. **Pending → Rejected:** `attendances(status='pending', rev=1)` → `reject` → `attendances(status='rejected', rev=1, reviewed_by='sup1', review_reason='...')` + `approvals(id=A2, action='rejected', rev=1, change_payload=NULL)`.
3. **Rejected → Reopen → Correction → Approved:**
   - Awal: `att(rejected, rev=1)`, `approvals[A1:submitted(1), A2:rejected(1)]`.
   - Reopen: `att(pending, rev=2, reviewed_*=NULL)`, `+A3:revised(rev=2, review_reopen, prev=A2)`.
   - Correction: `att(pending, rev=3)`, `+A4:revised(rev=3, data_correction, prev=A3)`.
   - Approve: `att(approved, rev=3, reviewed_by='sup1')`, `+A5:approved(rev=3)` → siklus tertutup (`last_final_rev=3 >= last_reopen_rev=2`).
4. **Approved → Reopen → Correction 1 → Correction 2 → Rejected:**
   - Reopen (`rev=2`, `A2`, `last_reopen_rev=2 > last_final_rev=1`) → Correction #1 (`rev=3`, `A3`, `prev=A2`) → Correction #2 (`rev=4`, `A4`, `prev=A3`, tetap lolos karena `2 > 1`!) → Reject (`rev=4`, `A5`, `last_final_rev=4` → siklus #1 tertutup!). Reopen #2 kelak menghasilkan `rev=5`, `A6` (`5 > 4` → siklus #2 baru!).
5. **Rejected → Operator Correction + Resubmit → Pending → Approved:**
   - Awal: `att(rejected, rev=1, source='operator_proposal', recorded_by='op1')`, `approvals[A1:submitted(1), A2:rejected(1)]`.
   - Operator `POST /:id/resubmit` (1 transaksi atomik): `att(pending, rev=2, reviewed_*=NULL)`, `+A3:revised(rev=2, resubmission, prev=A2)` + `+A4:submitted(rev=2)` (tepat 1x naik revisi!).
   - Approve: `att(approved, rev=2)`, `+A5:approved(rev=2)`.
6. **Supervisor Correction atas `recorded_by_authority`:**
   - Awal: `att(recorded_by_authority, rev=1, reviewed_*=NULL)`, `approvals[]`.
   - Correct: `att(recorded_by_authority, rev=2, reviewed_*=NULL)`, `+A1:revised(rev=2, data_correction, prev=NULL)`.
7. **Penolakan pada `recorded_direct` & `legacy_recorded`:** Semua `reopen`/`correct`/`review` mengembalikan `409 INVALID_STATE_TRANSITION`, 0 perubahan `attendances` & `approvals`.

---

## 13. Offline Synchronization (`TECHNICAL RECOMMENDATION`)

```mermaid
flowchart TD
    In["POST /api/v1/field/sync/batch (1..50 events)"] --> Split["Pisahkan attendance vs timesheet"]
    Split --> Group["Group attendance per (employeeId, assignmentId)"]
    Group --> Sort["Sort dalam group: clientTimestamp ASC, tie-break check_in < check_out, origIdx"]
    Sort --> Loop["For each event (PER-EVENT TRANSACTION)"]
    Loop --> Tx["BEGIN -> Idempotency -> Pair <=18h -> INSERT attendances + approvals(submitted) + sync_logs -> COMMIT"]
    Tx -->|"NO_OPEN_CHECK_IN"| Retry["ROLLBACK -> 422 NO_OPEN_CHECK_IN (retryable: true, 0 sync_logs)"]
    Tx -->|"23505"| Recon["ROLLBACK -> Constraint-Specific 23505 Classifier"]
    Tx -->|"Success"| Ok["201 applied / 200 duplicate (retryable: false)"]
    Retry --> Next["Lanjut event / proyek lain (isolasi kegagalan)"]
    Recon --> Next
    Ok --> Next
```

### Pseudocode Implementasi Batch Sync (`server/attendanceContract.mjs` + `fieldAttendance.mjs`)
```js
export function orderOfflineAttendanceBatch(indexedEvents) {
  // indexedEvents: [{ origIndex, assignmentId, attendanceType, clientTimestampMs, raw }]
  const groups = new Map();
  for (const item of indexedEvents) {
    const key = String(item.assignmentId || '').toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const ordered = [];
  for (const list of groups.values()) {
    list.sort((a, b) => {
      const ta = Number.isFinite(a.clientTimestampMs) ? a.clientTimestampMs : Number.MAX_SAFE_INTEGER;
      const tb = Number.isFinite(b.clientTimestampMs) ? b.clientTimestampMs : Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      if (a.attendanceType !== b.attendanceType) {
        return a.attendanceType === 'check_in' ? -1 : 1;
      }
      return a.origIndex - b.origIndex;
    });
    ordered.push(...list);
  }
  return ordered;
}
```
- **Mapping Response:** Hasil dikembalikan per `clientEventId` (urutan sesuai `events` input client agar mudah direkonsiliasi).

### Tabel Klasifikasi Response Offline Sync

| Condition | HTTP | Code | `retryable` | `sync_logs` |
|---|---:|---|---|---|
| Event baru berhasil di-commit | `201` | `applied` | `false` | 1 baris `applied` |
| Retry identik setelah commit (`clientEventId` + `payload_hash` + `username` cocok) | `200` | `duplicate` | `false` | Sudah ada (read-only) |
| Check-Out tanpa open Check-In valid (`<= 18 jam`) | `422` | `NO_OPEN_CHECK_IN` | **`true`** | **Tidak ditulis (`ROLLBACK`)** |
| Concurrent `23505` idempotency, re-query belum melihat commit (Tx1 rollback/transient) | `503` | `IDEMPOTENCY_RETRY_REQUIRED` | **`true`** | **Tidak ditulis (`ROLLBACK`)** |
| Same `clientEventId`, payload berbeda | `409` | `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` | `false` | Tetap baris lama |
| Same `clientEventId`, actor berbeda | `409` | `IDEMPOTENCY_CONFLICT` | `false` | Tetap baris lama |
| `attendances_daily_type_uidx` atau `attendances_paired_check_in_uidx` (OOD-4) | `409` | `DUPLICATE_ATTENDANCE` | `false` | Tidak ditulis (`ROLLBACK`) |
| Validasi / assignment / future timestamp / backdate / unauthorized | `400`/`403`/`422` | `VALIDATION_ERROR` / `FORBIDDEN` / `ASSIGNMENT_*` / `FUTURE_TIMESTAMP_NOT_ALLOWED` | `false` | Tidak ditulis (`ROLLBACK`) |
| Constraint unik tak dikenal | `409` | `CONFLICT` (pesan generik tanpa nama constraint) | `false` | Tidak ditulis (`ROLLBACK`) |

---

## 14. Idempotency & Transaction Model (10 Skenario Analisis)

`processAttendanceEvent()` (`field.mjs:273-517`, `VERIFIED FACT`) membungkus `checkGlobalIdempotency`, validasi, `INSERT attendances`, `INSERT approvals` (offline/proposal), `UPDATE field_media`, dan `INSERT sync_logs (status='applied')` dalam **1 transaksi atomik**.

1. **Request pertama sukses:** `COMMIT` menulis `attendances` + `sync_logs (applied)` bersamaan → `201 applied`.
2. **Client timeout setelah commit:** Data sudah final di DB; tidak ada status parsial.
3. **Request ulang payload sama:** `checkGlobalIdempotency()` menemukan `sync_logs` (`username` & `payload_hash` cocok) → `200 duplicate` + `targetEntityId` & `record`.
4. **Request ulang payload berbeda:** `payload_hash` beda → `409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`, 0 mutasi.
5. **Request dari user berbeda dengan `clientEventId` sama:** `username` beda → `409 IDEMPOTENCY_CONFLICT` tanpa membocorkan data user lain.
6. **Concurrent request dengan `clientEventId` sama:** Tx2 diblokir PostgreSQL saat `INSERT`, lalu menerima `23505` pada `attendances_client_event_id_key` atau `sync_logs_pkey` → Tx2 **wajib `ROLLBACK` lebih dulu** (keluar dari aborted transaction state!) → lalu jalankan **read-only re-query pada koneksi baru / pool**!
7. **Unique violation di `attendances`:** Jika `attendances_client_event_id_key` → re-query `sync_logs` pasca-rollback; jika `attendances_daily_type_uidx` atau `attendances_paired_check_in_uidx` → langsung `409 DUPLICATE_ATTENDANCE` (`retryable: false`, OOD-4).
8. **Unique violation di `sync_logs` (`sync_logs_pkey`):** Sama dengan #7 idempotency → `ROLLBACK` → re-query `sync_logs` read-only.
9. **Anomali: `attendances` sudah ada tetapi `sync_logs` tidak ditemukan + pemulihan `503 IDEMPOTENCY_RETRY_REQUIRED`:**
   - Pada kasus transient normal (Tx1 rollback tepat setelah memblokir Tx2), re-query `sync_logs` & `attendances` sama-sama kosong → kembalikan **`503 IDEMPOTENCY_RETRY_REQUIRED` (`retryable: true`)**. Saat client retry berikutnya dengan `clientEventId` sama, Tx1 sudah selesai sehingga retry langsung sukses `201 applied` (atau `200 duplicate` bila Tx1 sempat commit) — **tidak pernah terjebak loop `503`**.
   - Jika suatu anomali DB meninggalkan baris `attendances` committed dengan `client_event_id` yang sama sementara `sync_logs` tidak ada: re-query fallback read-only `SELECT id, employee_id FROM attendances WHERE client_event_id = $1` (pasca-`ROLLBACK`) mendeteksinya dan mengembalikan **`409 IDEMPOTENCY_CONFLICT`** + log alert internal (mencegah loop retry `503` tak terbatas!).
10. **Transaksi gagal & rollback:** 0 baris `attendances`, 0 baris `approvals`, 0 baris `sync_logs`.

---

## 15. Audit, Concurrency, & Transaction Matrix (`TECHNICAL RECOMMENDATION`)

| Operasi | BEGIN & Lock | Auth & State Check | Data Mutation | Audit (`approvals`) | `sync_logs` | Race Condition Control |
|---|---|---|---|---|---|---|
| **Direct Online (`POST /attendances`)** | `BEGIN`; lock `field_media FOR UPDATE` (bila ada) | `employeeId`, assignment aktif, idempotency | `INSERT attendances (recorded_direct, rev=1)` | — | `applied` | `23505` constraint-specific |
| **Traditional Direct (Sup/Admin)** | `BEGIN` | OOD-3 / `adminCompanyIds`, `targetEmployeeId` | `INSERT attendances (recorded_by_authority, rev=1)` | — | `applied` | `23505` constraint-specific |
| **Operator Proposal** | `BEGIN` | `operatorProjectIds`, `targetEmployeeId` | `INSERT attendances (pending, rev=1)` | `submitted (rev=1)` | `applied` | `23505` constraint-specific |
| **Offline Sync (per event)** | `BEGIN` per event | `employeeId`, assignment, pairing `<=18h` | `INSERT attendances (pending, rev=1)` | `submitted (rev=1)` | `applied` | Per-event tx + `23505` re-query |
| **Review (`approve`/`reject`)** | `BEGIN` + `SELECT ... FOR UPDATE` on `attendances` | Sup/Admin scope + **Dual Self-Approval Guard** + `status='pending'` | `UPDATE review_status, reviewed_*` | `approved`/`rejected` (`change_payload=NULL`) | — | Reviewer ke-2 → `409 ALREADY_REVIEWED` |
| **Reopen (`review_reopen`)** | `BEGIN` + `SELECT ... FOR UPDATE` | **Admin/HR tenant ONLY** (tanpa self-approval block) + `status IN (approved,rejected)` | `review_status='pending'`, clear `reviewed_*`, `rev+1` | `revised` (`change_payload`) | — | Reopen ke-2 serentak → `409 INVALID_STATE_TRANSITION` |
| **Correction (`data_correction`)** | `BEGIN` + `SELECT ... FOR UPDATE` | Admin/HR (active reopen cycle) OR Sup (`recorded_by_authority`) | Update fields, `rev+1` | `revised` (`change_payload`) | — | Serialized via `FOR UPDATE`, `rev` monotonik |
| **Resubmit (Operator)** | `BEGIN` + `SELECT ... FOR UPDATE` | Operator pemilik proposal + `status='rejected'` | Update fields, `pending`, clear `reviewed_*`, `rev+1` | `revised`*(opt)* + `submitted` | — | Resubmit ke-2 serentak → `409 INVALID_STATE_TRANSITION` |

- **Verifikasi Append-Only `approvals` (`VERIFIED FACT`):** Pencarian di `server/**/*.mjs` memastikan **0 statement `UPDATE approvals` atau `DELETE FROM approvals`** di kode aplikasi (`DELETE` hanya pada teardown script test lokal).

---

## 16. GET Attendance & Dashboard Summary (`TECHNICAL RECOMMENDATION`)

- **`GET /api/v1/field/attendances`:**
  - Tambah `LEFT JOIN attendances ci ON ci.id = a.paired_check_in_id` untuk menghasilkan `paired_check_in_review_status` dan `paired_check_in_rejected` (boolean read-time: `a.attendance_type = 'check_out' AND a.paired_check_in_id IS NOT NULL AND ci.review_status = 'rejected'`).
  - Saat `paired_check_in_rejected === true`, tambahkan `'PAIRED_CHECK_IN_REJECTED'` pada array `derived_warnings` (dan/atau gabungkan secara read-only pada output tanpa mengubah DB).
  - Tambah filter query opsional tervalidasi: `reviewStatus`, `attendanceMethod` (memanfaatkan `attendances_review_queue_idx` & `attendances_assignment_review_idx`). Tenant isolation & limit 500 tetap utuh.
- **`GET /api/v1/field/summary`:**
  - Pertahankan 100% makna v1 untuk `summary.checkIns`, `summary.checkOuts`, `timesheets*`, `totalMinutes`.
  - Tambahkan `summary.attendanceBreakdown`:
    ```json
    {
      "recognized": { "checkIns": 0, "checkOuts": 0 },
      "pending":    { "checkIns": 0, "checkOuts": 0 },
      "rejected":   { "checkIns": 0, "checkOuts": 0 },
      "legacy":     { "checkIns": 0, "checkOuts": 0 },
      "byReviewStatus": {
        "recorded_direct":       { "checkIns": 0, "checkOuts": 0 },
        "recorded_by_authority": { "checkIns": 0, "checkOuts": 0 },
        "approved":              { "checkIns": 0, "checkOuts": 0 },
        "auto_verified":         { "checkIns": 0, "checkOuts": 0 },
        "pending":               { "checkIns": 0, "checkOuts": 0 },
        "rejected":              { "checkIns": 0, "checkOuts": 0 },
        "legacy_recorded":       { "checkIns": 0, "checkOuts": 0 }
      }
    }
    ```
  - Seluruh 7 key `byReviewStatus` selalu hadir (default `0`). `recognized` = `recorded_direct + recorded_by_authority + approved + auto_verified`. `pending`, `rejected`, dan `legacy_recorded` **tidak pernah** masuk `recognized` (D3).

---

## 17. Backward Compatibility (`VERIFIED FACT` + `TECHNICAL RECOMMENDATION`)

- **Contoh Payload Lama `POST /api/v1/field/attendances` (`SiDANDI-Field` `bac40a0`):**
  `{ clientEventId, assignmentId, attendanceType, clientTimestamp, lat, lng, accuracyM, gpsStatus, mediaId | photoBypassReason }` → Tetap diterima penuh dan dinormalisasi server ke `digital_non_biometric` / `field_pwa_online` / `authenticated_session` / `recorded_direct`.
- **Contoh Response `GET /attendances` Lama vs Baru:** Response baru hanya **menambah** key aditif (`attendance_method`, `attendance_source`, `verification_level`, `review_status`, `revision_no`, `recorded_by`, `reviewed_by`, `reviewed_at`, `review_reason`, `source_reference`, `device_id`, `paired_check_in_review_status`, `paired_check_in_rejected`, `derived_warnings`). `parseAttendanceRecord()` di `SiDANDI-Field` `bac40a0` (`VERIFIED FACT`) hanya mengekstrak field dikenal dan mengabaikan key tambahan.
- **`syncAttendanceBatch()` (`bac40a0`):** Menambah properti opsional `retryable: boolean` per item hasil 100% additive; `bac40a0` tidak crash, dan Gate 3.3 akan memanfaatkannya untuk menjaga item retryable di `pending_sync`.
- **`evaluateTimesheetReviewAuth()` (`fieldLogic.mjs:185-223`):** **TIDAK DISENTUH** — 0 risiko regresi pada alur timesheet.
- **Potensi Breaking & Mitigasi:** Tidak ada breaking change pada v1. Jika kelak dibutuhkan `checkIns` utama hanya menghitung `recognized`, buat `/api/v2/field/summary`.

---

## 18. Module & File Architecture (`TECHNICAL RECOMMENDATION`)

- **Rekomendasi Struktur:** Pisahkan menjadi **2 file baru + 1 modifikasi minimal** (mengurangi beban `field.mjs` yang sudah 2,245 baris):
  1. **Baru — `server/attendanceContract.mjs` (Pure Functions ONLY — 0 DB, 0 HTTP, 0 side effects):**
     - `resolveAttendanceDimensions({ channel, actorAuthority })` → `{ attendance_method, attendance_source, verification_level, review_status }`
     - `hasSupervisorProjectScope({ username, supervisedProjectIds, supervisorEngineerProjectScopes, assignment })` → `boolean` (OOD-3 BOTH + tenant check)
     - `evaluateTraditionalRecordAuth({ userCtx, assignment })` → `{ allowed, authorityKind: 'admin_hr'|'supervisor'|'operator', code?, message? }`
     - `evaluateAttendanceReviewAuth({ userCtx, attendance, targetOwnerUsername })` → `{ allowed, via?, code?: 'SELF_APPROVAL_FORBIDDEN'|'FORBIDDEN' }` *(dual self-approval guard)*
     - `evaluateAttendanceReopenAuth({ userCtx, attendance })` → `{ allowed, code?: 'FORBIDDEN'|'INVALID_STATE_TRANSITION' }` *(Admin/HR tenant only, TANPA self-approval block!)*
     - `isActiveReopenCycle({ reviewStatus, approvalRows })` → `{ active, lastReopenRev, lastFinalRev, latestApprovalId }`
     - `evaluateAttendanceCorrectionAuth({ userCtx, attendance, approvalRows })` → `{ allowed, correctionActorKind?, code?: 'REOPEN_REQUIRED'|'FORBIDDEN'|'INVALID_STATE_TRANSITION' }`
     - `evaluateAttendanceResubmitAuth({ userCtx, attendance })` → `{ allowed, code? }`
     - `orderOfflineAttendanceBatch(indexedEvents)` → deterministically sorted list
     - `classifyPg23505Constraint(constraintName)` → `'idempotency' | 'business_daily' | 'business_pairing' | 'unknown'`
     - `buildEmptyAttendanceBreakdown()` → complete 7-status zeroed structure
  2. **Baru — `server/routes/fieldAttendance.mjs`:** Mengorkestrasi `processAttendanceEvent`, `GET/POST /attendances`, `POST /attendances/traditional`, `POST /attendances/review`, `POST /attendances/:id/reopen`, `POST /attendances/:id/correct`, `POST /attendances/:id/resubmit`, dan helper batch attendance untuk `/sync/batch`.
  3. **Modifikasi Minimal — `server/routes/field.mjs`:** Tambah `supervisorEngineerProjectScopes` di `loadUserFieldContext()`, delegasikan rute attendance & `attendance` item pada `/sync/batch` ke `fieldAttendance.mjs`, dan tambahkan `attendanceBreakdown` pada `GET /summary`.
  4. **File Tidak Boleh Disentuh:** `server/fieldLogic.mjs` (`evaluateTimesheetReviewAuth` utuh), `db/001`–`012`, `Dockerfile`, `render.yaml`, dan seluruh repo `SiDANDI-Field`.

---

## 19. Security & Privacy Review (`TECHNICAL RECOMMENDATION`)

- Tidak pernah mempercayai `role`, `companyId`, `employeeId`, `review_status`, `verification_level`, atau `attendance_method` dari client tanpa otorisasi server.
- Error `23505` unknown constraint tidak pernah membocorkan nama constraint/tabel PostgreSQL ke response client (`409 CONFLICT` generik + log internal).
- `IDEMPOTENCY_CONFLICT` lintas user tidak pernah membocorkan data pegawai/record milik user lain.
- Audit timestamps (`reviewed_at`, `approvals.created_at`, `server_received_at`) 100% menggunakan waktu server (`now()`).
- Tidak ada foto wajib pada digital non-biometric online; **0 implementasi Face Recognition / PAD / biometrik** pada Gate 3.2.

---

## 20. Six Sub-Gate Execution Plan (`TECHNICAL RECOMMENDATION`)

| Sub-Gate | Objective & Scope | Dependencies | Files Impacted | Security & DB Interaction | Acceptance Criteria & Evidence | Rollback & Excluded |
|---|---|---|---|---|---|---|
| **3.2A — Pure Contract & RBAC Engine** | Pure functions di `server/attendanceContract.mjs` + comprehensive unit tests | Gate 3.1 PASS | Baru: `server/attendanceContract.mjs`, `tests/attendance-contract.test.mjs` | 0 DB; fail-closed pure guards | 100% unit tests lulus untuk semua matriks 4D, RBAC, OOD-3, self-approval vs reopen, active cycle, sorter, `23505` classifier | Rollback: hapus 2 file baru. Excluded: route/DB. |
| **3.2B — Recording, Traditional & Derived Warning** | Ekstrak `fieldAttendance.mjs`; online `recorded_direct` (tanpa foto wajib + legacy compat); `POST /traditional` (Sup/Admin/Op); `GET /attendances` `LEFT JOIN` derived `PAIRED_CHECK_IN_REJECTED` | 3.2A | Baru: `server/routes/fieldAttendance.mjs`; Edit: `server/routes/field.mjs` (`loadUserFieldContext` + delegate) | Validasi `targetEmployeeId` vs assignment & tenant; `recorded_by` dari sesi; tx per-insert | Online tanpa foto & legacy payload PASS; Traditional Sup/Admin=`recorded_by_authority`, Op=`pending`+`submitted`; `GET` menghitung `PAIRED_CHECK_IN_REJECTED` | Rollback: revert delegasi di `field.mjs`. Excluded: review/reopen/batch sort. |
| **3.2C — Review, Reopen, Correction & Resubmit** | Tambah `/review`, `/:id/reopen`, `/:id/correct`, `/:id/resubmit` dengan `FOR UPDATE` & `approvals.change_payload` | 3.2B | Edit: `server/routes/fieldAttendance.mjs` | Dual self-approval `403` (review only); Admin/HR reopen tanpa self-approval block; Opsi A active reopen cycle; 0 double rev increment | Seluruh 7 skenario transisi + penolakan `recorded_direct`/`legacy_recorded` + concurrent review `409 ALREADY_REVIEWED` PASS | Rollback: nonaktifkan 4 route baru. Excluded: batch sync & summary. |
| **3.2D — Offline Batch Sync & Idempotency** | Grouping `(employee, assignment)` + chronological sort + per-event tx + `retryable: true` + constraint-specific `23505` re-query pasca-rollback | 3.2A, 3.2B | Edit: `server/routes/fieldAttendance.mjs`, `server/routes/field.mjs` (`/sync/batch`) | `offline_fallback`+`pending`+`submitted`; `409 DUPLICATE_ATTENDANCE` untuk pairing (OOD-4); 0 leak constraint DB | Out-of-order, overnight 18h, multi-project failure isolation, retry `NO_OPEN_CHECK_IN` dengan `clientEventId` sama, concurrent `23505` PASS | Rollback: kembalikan handler `/sync/batch`. Excluded: UI Field offline (Gate 3.3). |
| **3.2E — Summary v1 Compatible Extension** | Tambah `attendanceBreakdown` (7 status + `recognized`/`pending`/`rejected`/`legacy`) di `GET /summary` tanpa ubah `checkIns`/`checkOuts` lama | 3.2B | Edit: `server/routes/field.mjs` (`GET /summary`) | Tenant/project scope identik existing; `legacy_recorded` terpisah dari `recognized` (D3) | Legacy `checkIns`/`checkOuts` utuh; 7 status selalu ada; `pending`/`rejected`/`legacy` ∉ `recognized` | Rollback: hapus `attendanceBreakdown`. Excluded: `/api/v2/summary`. |
| **3.2F — Regression & Isolated Dev Integration** | Full automated integration suite dengan fixture sintetis terisolasi (clean teardown) + full Main & Field regression + ESLint + build | 3.2C, 3.2D, 3.2E | Baru: `tests/attendance-gate32.integration.test.mjs` | Zero data operasional disentuh; seluruh fixture sintetis dibersihkan tuntas | 100% test suite Main & Field PASS (laporkan jumlah aktual), ESLint 0 error pada file baru/diubah, build PASS, 0 sisa row uji | Rollback: cleanup fixture. Excluded: Gate 3.3 Field UI & Face Recognition. |

---

## 21. Dependency Graph

```mermaid
flowchart TD
    G31["Gate 3.1: Migration 012 (DONE in DEV)"] --> G32A["3.2A: server/attendanceContract.mjs + Unit Tests"]
    G32A --> G32B["3.2B: Recording, Traditional & GET Derived Warning"]
    G32A --> G32D["3.2D: Offline Batch Sync & Constraint-Specific 23505"]
    G32B --> G32C["3.2C: Review, Reopen, Correction & Resubmit"]
    G32B --> G32E["3.2E: Summary v1 Compatible Breakdown"]
    G32C --> G32F["3.2F: Regression & Isolated Dev Integration Suite"]
    G32D --> G32F
    G32E --> G32F
    G32F --> G33["Gate 3.3: SiDANDI-Field UI Integration (NEXT PHASE)"]
```

---

## 22. Mandatory Test Matrix

| Kategori | Kasus Uji | Expected Actor | Setup & Action | Expected HTTP / Code | Expected DB & Audit State | Retryable |
|---|---|---|---|---|---|---|
| **Recording** | Online digital tanpa foto | Employee NKP | `POST /attendances` tanpa `mediaId`/`photoBypassReason` | `201 applied` | `digital_non_biometric`, `recorded_direct`, `rev=1`, 0 `approvals` | `false` |
| **Recording** | Online digital foto legacy | Employee NKP | `POST /attendances` dengan staged `mediaId`, tanpa `attendanceMethod` | `201 applied` | `digital_non_biometric`, `recorded_direct`, `media_id` attached | `false` |
| **Recording** | Traditional Supervisor / Admin-HR | Supervisor / Admin NKP | `POST /traditional` untuk `targetEmployeeId` sah | `201 applied` | `supervisor_entry`/`admin_reconciliation`, `recorded_by_authority`, 0 `approvals` | `false` |
| **Recording** | Operator proposal | Operator NKP | `POST /traditional` pada `operatorProjectIds` | `201 applied` | `operator_proposal`, `pending`, +1 `approvals (submitted, rev=1)` | `false` |
| **Recording** | Target di luar assignment / tenant | Sup/Admin/Op | `POST /traditional` dengan `targetEmployeeId` salah / PHL | `403` / `422` | 0 insert | `false` |
| **Recording** | Client memalsukan 4 dimensi | Employee | Kirim `review_status='approved'`, `verification_level='biometric_verified'` | `201` (nilai client diabaikan) | Tersimpan `recorded_direct` & `authenticated_session` | `false` |
| **Auth** | Supervisor via `supervisor_username` & via `field_role='supervisor_engineer'` | Supervisor NKP | Review / traditional pada proyek & tenant sama | `200`/`201` | Sesuai role | `false` |
| **Auth** | Supervisor luar proyek / Admin NKP akses PHL | Sup / Admin NKP | Aksi pada proyek lain / tenant PHL | `403 FORBIDDEN` | 0 mutasi | `false` |
| **Auth** | Operator review / reopen / edit proposal orang lain | Operator NKP | `POST /review`, `/reopen`, `/resubmit` proposal lain | `403 FORBIDDEN` | 0 mutasi | `false` |
| **Self-Approval** | `employeeId` match / `recorded_by` match / proposal owner / case-insensitive / cross-role | Sup / Admin / Dev | `POST /review` pada absensi/proposal sendiri | **`403 SELF_APPROVAL_FORBIDDEN`** | Tetap `pending`, 0 `approvals` | `false` |
| **Reopen** | Admin/HR reopen keputusan final (termasuk yg pernah ia catat/review) | Admin/HR Tenant | `POST /:id/reopen` pada `approved`/`rejected` | `200 OK` | `pending`, `reviewed_*=NULL`, `rev+1`, `approvals (revised, review_reopen)` | `false` |
| **Lifecycle** | Approve / Reject / Duplicate review | Sup/Admin | `POST /review` 2x | `200`, lalu `409 ALREADY_REVIEWED` | 1 baris keputusan di `approvals` | `false` |
| **Lifecycle** | Correction 1 → Correction 2 → Review → Reopen #2 | Admin/HR | 2x `POST /:id/correct` dalam active cycle, lalu review, lalu reopen lagi | `200` semua | `rev: 1→2→3→4→5`, rantai `previous_approval_id` utuh | `false` |
| **Lifecycle** | Correction tanpa reopen / pada `recorded_by_authority` (termasuk buatan Admin sendiri) / `recorded_direct` / `legacy_recorded` | Admin/HR | `POST /:id/correct` | `409 REOPEN_REQUIRED` / `403` / `409 INVALID_STATE_TRANSITION` | 0 mutasi | `false` |
| **Lifecycle** | Supervisor correct `recorded_by_authority` & Operator resubmit `rejected` | Sup / Op | `POST /:id/correct` / `POST /:id/resubmit` | `200 OK` | `rev+1` (1x saja!), `approvals` atomik | `false` |
| **Offline** | Out-of-order `[CO, CI]`, overnight 18h, multi-shift, multi-project isolation (A gagal, B sukses) | Employee | `POST /sync/batch` | A-CO `422 NO_OPEN_CHECK_IN` (`retryable:true`), B-CI `201 applied` | 0 orphan CO; B committed (`pending`+`submitted`) | A-CO `true`, B `false` |
| **Offline** | Pending CI + CO & Rejected CI + CO | Employee + Sup | Sync CO saat CI `pending`/`rejected`, lalu `GET /attendances` | `201` + `GET 200` | CO independen; saat CI `rejected` → `paired_check_in_rejected=true` | `false` |
| **Offline** | Retry `NO_OPEN_CHECK_IN` sama ID, replay sama ID+payload, sama ID beda payload, pairing collision | Employee | `POST /sync/batch` | `201`, `200 duplicate`, `409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`, `409 DUPLICATE_ATTENDANCE` | 0 duplikasi | `false` |
| **Concurrency** | Concurrent approve/reject, reopen, correct, resubmit, same-ID retry, CI+CO | Parallel callers | `Promise.all` | 1 sukses, 1 `409`/`200 duplicate` | 0 corrupt state / double audit | `false` |
| **Summary** | `GET /summary` dengan campuran 7 status | Admin/Sup | `GET /api/v1/field/summary` | `200 OK` | `checkIns`/`checkOuts` lama utuh; `recognized` exclude `pending`/`rejected`/`legacy`; 7 key `byReviewStatus` lengkap | `false` |

---

## 23. Risk Register

| Risiko | Tingkat | Mitigasi |
|---|---|---|
| Perbedaan prioritas bila 1 user punya role Admin + Supervisor + Operator di proyek sama | Medium | Tetapkan urutan deterministik di `attendanceContract.mjs` (Admin > Supervisor > Operator) & uji di 3.2A |
| `payloadHash` tidak konsisten antara payload lama & baru | Medium | Normalisasi `attendanceMethod` ke `'digital_non_biometric'` bila tidak dikirim pada online POST |
| Race condition `SELECT` sebelum `INSERT` saat concurrent retry `23505` | Medium | `ROLLBACK` penuh dulu baru re-query read-only pada koneksi pool + fallback `attendances` check + `503 IDEMPOTENCY_RETRY_REQUIRED` |
| Sisa data uji sintetis di Supabase DEVELOPMENT persisten | Low | Semua integration test 3.2F memakai prefiks sintetis unik & `finally` teardown bersih |

---

## 24. Open Technical Questions (`OPEN TECHNICAL QUESTION`)

Tidak ada pertanyaan kebijakan bisnis yang tersisa. Hanya **1 detail implementasi teknis kecil** (non-blocking untuk independent review):
- **OTQ-1 (`GET /attendances` warning representation):** Apakah derived warning `PAIRED_CHECK_IN_REJECTED` cukup dikembalikan sebagai field terpisah (`paired_check_in_review_status`, `paired_check_in_rejected: boolean`, `derived_warnings: string[]`) tanpa memutasi kolom `verification_flags`, atau juga digabungkan ke array `verification_flags` pada output JSON? *(Rekomendasi teknis: kembalikan field eksplisit `paired_check_in_review_status`, `paired_check_in_rejected`, dan `derived_warnings` agar `verification_flags` tetap murni mencerminkan isi kolom DB.)*

---

## 25. Owner Decision Register

Seluruh keputusan Owner tercatat dan dikunci (lihat Bagian 3): **D1** (no `supervisor_verified`), **D2 & Opsi A Strict** (Admin/HR reopen only; Admin/HR `data_correction` hanya pasca-reopen, dilarang pada `recorded_by_authority` termasuk buatannya sendiri; Supervisor koreksi `recorded_by_authority` proyek; Operator resubmit proposal `rejected`), **D3** (`legacy_recorded` terpisah), **Pemisahan Reopen vs Self-Approval** (Sec 2.3), **OOD-3 BOTH** (Supervisor scope `supervisor_username` OR `field_role='supervisor_engineer'`), **OOD-4** (`409 DUPLICATE_ATTENDANCE`), **Q1/Q2/Q3** (offline pairing, derived `PAIRED_CHECK_IN_REJECTED`, dual self-approval `403 SELF_APPROVAL_FORBIDDEN`).

---

## 26. Acceptance Criteria & Final Self-Check (18/18 Verified)

1. Setiap jalur punya 4 dimensi ditentukan server? **YA** (Sec 8 & 9).
2. Target employee dibedakan dari pencatat (`recorded_by`)? **YA** (Sec 8.2).
3. Target employee divalidasi terhadap assignment & tenant? **YA** (Sec 8.2 & 10).
4. Supervisor memiliki kedua jalur kewenangan (OOD-3 BOTH)? **YA** (Sec 6, 10, 18).
5. Review & reopen memiliki otorisasi terpisah (`evaluateAttendanceReviewAuth` vs `evaluateAttendanceReopenAuth`)? **YA** (Sec 2.3, 10, 18).
6. Self-approval guard hanya diterapkan pada review approve/reject (bukan reopen)? **YA** (Sec 2.3, 8.3, 8.4).
7. `recorded_direct` & `legacy_recorded` di luar correction/reopen Gate 3.2? **YA** (Sec 11 & 12).
8. Active reopen cycle terbukti deterministik tanpa kolom baru? **YA** (Sec 12).
9. `revision_no` tidak mengalami double increment pada siklus koreksi+resubmit? **YA** (Sec 8.6 & 12).
10. `approvals` append-only diverifikasi di seluruh kode? **YA** (`VERIFIED FACT`, Sec 6 & 15).
11. Offline event dapat retry lintas batch dengan `clientEventId` sama? **YA** (Sec 13 & 14).
12. Idempotency benar pada concurrent request (`ROLLBACK` lalu re-query)? **YA** (Sec 14).
13. Check-Out independen dari status Check-In (`pending`/`rejected`)? **YA** (Sec 13 & 22).
14. `409 DUPLICATE_ATTENDANCE` dipertahankan untuk pairing conflict (OOD-4)? **YA** (Sec 13 & 14).
15. Dashboard summary backward-compatible + 7 key `byReviewStatus`? **YA** (Sec 16).
16. Test integrasi terisolasi dari data Development persisten? **YA** (Sec 20 & 23).
17. Zero scope Face Recognition masuk ke Gate 3.2? **YA** (Sec 19).
18. Setiap sub-gate punya acceptance criteria objektif? **YA** (Sec 20).

---

## 27. Final Readiness Verdict

### Verdict: **`READY FOR INDEPENDENT DESIGN REVIEW`**

Seluruh 27 bagian blueprint, 6 diagram Mermaid, seluruh keputusan Owner yang telah dikunci (termasuk pemisahan reopen vs self-approval, Opsi A strict, OOD-3 BOTH, OOD-4 `DUPLICATE_ATTENDANCE`), 6 sub-gate eksekusi, dan matriks test lengkap telah disusun tanpa celah desain. **Implementasi Gate 3.2 belum dimulai dan menunggu independent review serta persetujuan eksplisit Owner.**
