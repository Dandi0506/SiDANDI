# SiDANDI Attendance System — Face Recognition & Multi-Path Architecture Blueprint (v2.0 Reconciled)

> **Status:** `DRAFT — RECONCILED WITH OWNER BUSINESS PRINCIPLES`  
> **Phase:** Phase 0 — Architecture Discovery, Requirement Reconciliation & Controlled Design Refinement  
> **Scope:** SiDANDI Main (`D:\DANDI2\SiDANDI`) + SiDANDI-Field (`D:\DANDI2\SiDANDI-Field`, served under `/field/*`)  
> **Gate 1 PoC & Implementation:** **BELUM DIIZINKAN** (menunggu penyelesaian Open Decisions #3 & #4 serta otorisasi eksplisit Owner).  
> **Last Updated:** `2026-12-08`

---

## 1. North Star & Core Design Principles (`OWNER CONFIRMED`)

**Prinsip Utama:** **Digital-first, not digital-only.**  
*Perusahaan menjadi lebih maju, administrasi semakin sederhana, operasional semakin efektif, dan tidak ada pihak yang dirugikan demi mencapai efisiensi tersebut.*

1. Gunakan metode digital ketika kondisi perangkat, jaringan, dan lingkungan memungkinkan serta benar-benar membantu.
2. Gunakan metode tradisional ketika kondisi lapangan tidak mendukung proses digital.
3. Keterbatasan perangkat, jaringan, kamera, atau lingkungan **bukan** kesalahan karyawan dan **tidak boleh** memicu penalti otomatis.
4. Seluruh metode absensi (biometrik, digital non-biometrik, offline, tradisional) wajib dapat direkonsiliasi ke administrasi SiDANDI dengan jejak audit yang jelas.
5. Sistem **tidak boleh** mengklaim status `biometric_verified` apabila verifikasi wajah server-side tidak benar-benar dijalankan dan berhasil.
6. Arsitektur tetap mempertahankan **existing same-origin monolith** (`/field/*` di dalam deployment Docker Render SiDANDI) tanpa origin terpisah maupun microservice baru.

---

## 2. Reconciled Owner Decisions Matrix

| # | Area | Status | Ketetapan / Opsi | Klasifikasi |
|---|---|---|---|---|
| **1** | **Enrollment Approval** | **LOCKED** | **Admin/HR tenant only** (`employee.home_company_id`). Model OR maupun AND **tidak digunakan**. Supervisor proyek hanya dapat mengajukan **rekomendasi** (`recommended_by`, `recommendation_note`). Enrollment bersifat **employee-level (`employee_id`)**, dengan hak suspend/revoke/delete pada Admin/HR. | `OWNER CONFIRMED` |
| **2** | **Digital Non-Biometric Online** | **LOCKED** | **Direct recording tanpa approval rutin** (`review_status = 'recorded_direct'`). Review hanya berbasis **anomali** atau **sengketa (*dispute*)**. Foto lingkungan **tidak wajib**; GPS bersifat **advisory**. Tidak dimasukkan secara massal ke `pending_supervisor_review`. | `OWNER CONFIRMED` |
| **3** | **New Device (`NEW_DEVICE_DETECTED`)** | **OPEN** | Login password saja **tidak cukup**. Menunggu pilihan Owner: **Opsi A (Tiered: 2FA → Biometric 1:1 → One-Time Approval)**, **Opsi B (Mandatory 2FA `new_device`)**, atau **Opsi C (Soft Quarantine absensi pertama)**. | `OWNER DECISION REQUIRED` |
| **4** | **Traditional Attendance** | **PENDING** | Rekomendasi: Supervisor/Admin berwenang → direct record (`recorded_by_authority` + audit trail); Operator Komputer (`field_role = 'operator_komputer'`) → `pending_supervisor_review`. Menunggu konfirmasi final Owner. | `OWNER DECISION REQUIRED` |
| **5** | **Offline Attendance** | **LOCKED** | Semua submission offline wajib Supervisor approval (`pending_sync` lokal → `pending_supervisor_review` server → `approved`/`rejected`). **Tidak ada** offline biometric verification; 0 template & 0 foto wajah di IndexedDB. | `OWNER CONFIRMED` |
| **6** | **Biometric Proof & Photos** | **LOCKED** | Menggunakan **single-use `biometricVerificationId`** terbitan server yang dikonsumsi atomik. **Tidak menyimpan foto bukti absensi biometrik secara permanen.** | `OWNER CONFIRMED` |
| **7** | **Failure & Fallback Policy** | **LOCKED** | Tidak ada kewajiban gagal 3x untuk mengakses fallback; karyawan dapat langsung memilih jalur alternatif yang sesuai kondisi lapangan. | `OWNER CONFIRMED` |
| **8** | **Face Engine Candidates** | **GATED (PoC)** | Hybrid: `@mediapipe/tasks-vision` FaceLandmarker (Apache 2.0, client UX/liveness) + `onnxruntime-node` (MIT) + OpenCV `YuNet` (MIT) + `SFace` (Apache 2.0) di server Node.js. InsightFace pretrained weights ditolak (non-commercial). Wajib uji Gate 1 PoC sebelum komitmen implementasi. | `DOCUMENTATION VERIFIED` / `RECOMMENDATION` |
| **9** | **Biometric Encryption** | **RECOMMENDED** | AES-256-GCM dengan kunci terpisah **`SIDANDI_BIOMETRIC_ENCRYPTION_KEY`** + `key_version` + AAD binding (`employee_id:company_id:template_id`). | `RECOMMENDATION` |
| **10** | **GPS / Geofence** | **LOCKED** | Sinyal pendukung (`OUT_OF_GEOFENCE` flag), bukan hard-block. | `OWNER CONFIRMED` / `DIRECTLY VERIFIED` |

---

## 3. Three-Path Attendance Model & Lifecycle

```mermaid
flowchart TD
    Start["Karyawan Siap Absen"] --> Q1{"Metode digital memungkinkan?\n(HP, kamera/browser, kondisi lapangan)"}
    Q1 -->|Tidak| Trad["Jalur C: Traditional Attendance\n(Daftar hadir manual / catatan Supervisor)"]
    Trad --> TradRec["Rekonsiliasi ke SiDANDI\nSupervisor/Admin -> recorded_by_authority\nOperator Komputer -> pending_supervisor_review"]

    Q1 -->|Ya| Q2{"Koneksi internet tersedia\nuntuk verifikasi server?"}
    Q2 -->|Tidak| QOff{"Offline digital memungkinkan di HP?"}
    QOff -->|Tidak| Trad
    QOff -->|Ya| Off["Offline Fallback Queue (IndexedDB)\nmethod=offline_fallback, lokal=pending_sync"]
    Off -->|"Sync saat online"| OffRev["Server: pending_supervisor_review\n(Supervisor Approve / Reject)"]

    Q2 -->|Ya| Q3{"Biometrik dipilih, aktif,\ndan kondisi kamera/cahaya mendukung?"}
    Q3 -->|Ya| Bio["Jalur A: Biometric Digital Attendance\nChallenge -> MediaPipe UX -> Server YuNet+SFace 1:1"]
    Bio --> QBio{"Server Verify PASS?"}
    QBio -->|Ya| BioOK["Atomik Consume verificationId\nmethod=biometric, review_status=auto_verified"]
    QBio -->|"Gagal / Kendala Teknis"| NonBio

    Q3 -->|"Tidak (Opt-out / Belum Enroll / Kendala)"| NonBio["Jalur B: Digital Non-Biometric Online\nmethod=digital_non_biometric\nreview_status=recorded_direct\n(Review hanya untuk anomali / dispute)"]
```

### Klasifikasi Status Orthogonal (`RECOMMENDATION`)

| `attendance_method` | `attendance_source` | `review_status` Awal di Server | Review Rutin? |
|---|---|---|---|
| `biometric` | `field_pwa_online` | `auto_verified` | Tidak (kecuali anomaly flag / dispute) |
| `digital_non_biometric` | `field_pwa_online` | `recorded_direct` | **Tidak** (hanya anomali / dispute) |
| `offline_fallback` | `field_pwa_offline_sync` | `pending_supervisor_review` | **Ya (wajib Supervisor)** |
| `traditional` | `supervisor_entry` / `admin_reconciliation` / `paper_sheet_import` | `recorded_by_authority` (Supervisor/Admin) atau `pending_supervisor_review` (Operator Komputer) | Sesuai peran pencatat |

---

## 4. Verified Technical Conflicts with Existing Codebase (`DIRECTLY VERIFIED`)

Inspeksi read-only terhadap `D:\DANDI2\SiDANDI` (`681dab7`) mengidentifikasi 6 penyesuaian wajib pada Gate 3 (seluruhnya aditif & backward-compatible):

1. **`server/routes/field.mjs` (L253–259, L346–348):** Saat ini mewajibkan `mediaId` ATAU `photoBypassReason` dan otomatis menandai `PHOTO_BYPASSED`. Harus diperluas agar `attendance_method = 'biometric'` (dengan `biometricVerificationId` valid) dan `digital_non_biometric` tidak gagal `400` dan tidak distigma `PHOTO_BYPASSED`.
2. **`server/routes/field.mjs` (L218–220, L312, L451):** Saat ini menolak caller dengan `employee_id = null` (`403`) dan mengikat `attendances.employee_id = userCtx.employeeId`. Diperlukan endpoint terpisah `POST /api/v1/field/attendances/traditional` agar Admin/Supervisor dapat mencatat atas nama pegawai lain (termasuk pegawai tanpa HP/akun login).
3. **`db/009_field_core.sql` (L109–154):** Tabel `attendances` belum memiliki kolom `attendance_method`, `attendance_source`, `fallback_category`, `biometric_verification_id`, `recorded_by`, `review_status`, `reviewed_by`, `reviewed_at`, `review_reason`, `source_reference`, `device_id`.
4. **`db/009_field_core.sql` (L136–140) & `server/fieldLogic.mjs` (L8):** `attendances_pairing_chk` mewajibkan `paired_check_in_id` pada `check_out` dan auto-pairing terbatas 18 jam. Rekonsiliasi tradisional harus mendukung input pasangan `check_in` + `check_out` atomik dalam batas `FIELD_MAX_BACKDATE_DAYS` (30 hari).
5. **`db/009_field_core.sql` (L227–238):** `sync_logs.username` FK ke `accounts(username)`. Pada rekonsiliasi tradisional, `sync_logs.username` diisi `recorded_by` (Supervisor/Admin).
6. **`server/routes/field.mjs` (L1966):** Belum ada endpoint `POST /api/v1/field/attendances/review` dan `POST /api/v1/field/attendances/:id/dispute` (tabel `approvals` di `009_field_core.sql:214` sudah mendukung `entity_type = 'attendance'`).

---

## 5. Proposed Schema & API Summary (Conceptual — Not Applied)

### Tabel Biometrik Baru (RLS Enabled, No Public Policy, `REVOKE ALL` anon/authenticated)
- `biometric_consents`: rekam persetujuan eksplisit UU PDP & pencabutan.
- `employee_biometric_enrollments`: siklus hidup `pending_approval` → `active` → `superseded` / `revoked` / `deleted`; partial unique index `UNIQUE (employee_id) WHERE status = 'active'`; kolom `recommended_by`, `recommendation_note`, `approved_by` (Admin/HR tenant only).
- `employee_biometric_templates`: `encrypted_embedding` (AES-256-GCM + `key_version`), dipisah agar dapat di-*hard delete* bersih.
- `biometric_challenges`: single-use nonce + 2 aksi liveness acak (TTL 60–90s).
- `biometric_verifications`: single-use `verificationId` (TTL 120s, `consumed_at`), skor cosine, `model_version`, `pad_status`.
- `biometric_audit_events`: log immutable enrollment, rekomendasi, approval, suspend/revoke, hard deletion, dan `NEW_DEVICE_DETECTED`.

### Endpoint Konseptual Utama
- Field Biometric: `GET /api/v1/field/biometric/status`, `POST .../consent`, `.../enrollments/start`, `.../enrollments/complete`, `.../enrollments/reenroll`, `.../enrollments/revoke`, `.../challenges`, `.../verify`.
- Supervisor Recommendation: `POST /api/v1/field/biometric/enrollments/:id/recommend` (Supervisor proyek aktif pegawai).
- Admin/HR Enrollment Approval: `POST /api/v1/admin/biometric/enrollments/:id/review` (Admin/HR tenant `employee.home_company_id` only).
- Multi-Path Attendance: `POST /api/v1/field/attendances` (biometric / digital_non_biometric / offline_fallback via `/sync/batch`), `POST /api/v1/field/attendances/traditional`, `POST /api/v1/field/attendances/review`, `POST /api/v1/field/attendances/:id/dispute`.

---

## 6. Workspace Inspection & Gate 1 PoC Readiness (`DIRECTLY VERIFIED` — 2026-12-08)

| Aspek Pemeriksaan | Hasil Aktual | Status |
|---|---|---|
| **Secret & Credential Hygiene (`D:\DANDI2`)** | `0` file `.env` (selain `.env.example`), `0` `.dump`, `0` `.pem`/`.key`/`.crt`/`.p12`/`.pfx` | **`PASS`** |
| **Git Cleanliness (Pra-Write)** | `SiDANDI` (`681dab7`) & `SiDANDI-Field` (`5c1976b`) 100% clean | **`PASS`** |
| **Database / Docker / Production Access** | `pg_restore`, `psql`, `postgres`, `docker` = `NOT INSTALLED`; 0 koneksi Production | **`PASS`** (terisolasi) |
| **Kapasitas Hardware Device Publik** | `TotalRAM = 3.7 GB`, **`FreeRAM = 0.27 GB`** (~270 MB bebas) | **`WARN / CONSTRAINED`** |

> **Catatan Kritis Gate 1 PoC:** Secara **isolasi keamanan**, workspace ini bersih (0 kredensial, 0 dump, 0 akses Production). Namun secara **kapasitas memori**, sisa RAM bebas hanya **~0.27 GB dari 3.7 GB**, sehingga menjalankan `onnxruntime-node` + browser WASM `MediaPipe` di device publik ini berisiko tinggi mengalami swap/OOM dan **tidak merepresentasikan profil RAM container Render `plan: standard` (2 GB dedicated)**. Disarankan menutup aplikasi berat jika PoC dijalankan di sini (CLI-only isolated benchmark) atau menjalankan Gate 1 PoC di **PC pribadi**.

---

## 7. Implementation Roadmap (Gate 0–9) & Open Decisions

Urutan gate: **Gate 0 (Architecture Review)** → **Gate 1 (Technical Feasibility PoC)** → **Gate 2 (Business, Privacy & Security Approval)** → **Gate 3 (DB & API Foundation)** → **Gate 4 (Enrollment)** → **Gate 5 (Biometric Verification)** → **Gate 6 (Attendance Integration)** → **Gate 7 (Offline & Traditional Reconciliation)** → **Gate 8 (Security & UAT — 12 Business Success Criteria)** → **Gate 9 (Production Readiness)**.

### Menunggu Keputusan Owner Sebelum Gate 1 PoC
1. **#3 New Device (`NEW_DEVICE_DETECTED`):** Pilihan antara **Opsi A (Tiered)**, **Opsi B (Mandatory 2FA `new_device`)**, atau **Opsi C (Soft Quarantine absensi pertama)**.
2. **#4 Traditional Attendance:** Konfirmasi akhir bahwa Supervisor/Admin → `recorded_by_authority` dan Operator Komputer → `pending_supervisor_review`.
3. **#5 Otorisasi Gate 1 PoC:** Keputusan apakah Gate 1 PoC dijalankan di device publik ini (dengan batasan RAM 3.7 GB / 0.27 GB free) atau di PC pribadi.
