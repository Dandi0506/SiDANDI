# Phase 2A Final Review & DEP-P2B-01 Design Report

**Repository:** `D:\SiDANDI`
**Branch:** `main`
**Baseline Commit:** `6d2826704077f303efa5243dad198c8e5fffbd94` (`6d28267`)
**Review Date:** 2026-12-06
**Mode:** READ-ONLY FINAL REVIEW & DESIGN ANALYSIS (No Code Edits, No Migration, No Commit/Push, No Phase 2B Implementation)

---

## 1. Executive Summary

| Gate / Aspek | Status | Ringkasan |
| --- | :---: | --- |
| **Phase 2A Final Review (Security & Schema P0/P1)** | **PASS** *(dengan 1 temuan minor non-sekuriti `MINOR-P2A-01`)* | Seluruh 5 blocker P0 (`BLK-P2A-01..05`) dan 5 temuan keamanan P1 (`SEC-P2A-01..05`) terverifikasi selesai dan lulus Live PostgreSQL Integration Test (`6/6 PASS`) serta total `93/93 PASS`. Ditemukan 1 inkonsistensi minor pemakaian `toISOString().slice(0, 10)` di `PATCH /assignments/:id` (`field.mjs:1257-1259`) dan belum diterapkannya `normalizeRowDates` pada respons JSON `GET` list endpoints. |
| **Test Evidence Verification** | **PASS** | Seluruh 6 live PG test diverifikasi menggunakan HTTP `fetch` nyata ke `preview-server.mjs` + Supabase Development (bukan mock), dengan cleanup terverifikasi 100% (`0` baris tersisa pada 7 tabel Field, data existing utuh). |
| **DEP-P2B-01 Design Analysis (Opsi B: `field_role` via Migration 011)** | **RECOMMENDATION (READY FOR OWNER APPROVAL)** | Desain **Opsi B** (menambah kolom `field_role` pada `project_assignments`) matang secara arsitektur, memisahkan 3 konsep secara tegas, mendukung 100% aturan `UD-02`, dan aman diimplementasikan sebelum data `project_assignments` terisi di Phase 2B. |

---

## 2. Repository dan Git State

- **Branch:** `main` (tracking `origin/main` di `6d28267`).
- **Perubahan Lokal (Belum Di-commit / Push):**
  - Modified (`4` file, `+494 / -221` baris):
    - `preview-server.mjs`
    - `server/fieldLogic.mjs`
    - `server/routes/field.mjs`
    - `tests/field-api.test.mjs`
  - Untracked (`4` file baru + 1 file dokumen existing):
    - `tests/field-live-pg.test.mjs`
    - `docs/Phase_2A_Completion_Audit_Report.md`
    - `docs/Phase_2A_Corrective_Pass_Report.md`
    - `docs/Phase_2A_Final_Review_DEP-P2B-01_Design_Report.md` *(laporan ini)*
    - `docs/Laporan_Development_SiDANDI_Lengkap.pdf` *(tidak tersentuh)*
- **Integritas Migration Phase 1:** `git diff db/009_field_core.sql db/010_field_privilege_hardening.sql` kosong (**0 perubahan**).

**Status:** **PASS**

---

## 3. Phase 2A Corrective Pass Final Review (10 Checkpoint)

| # | Checkpoint Review | Status | Bukti Verifikasi Independen |
| :-: | --- | :---: | --- |
| 1 | Seluruh query 7 tabel Field sesuai `db/009_field_core.sql` | **PASS** | Seluruh kolom, tipe (`project_id integer`), CHECK (`staged`/`attached`/`deleted`, `<=1MB`, `jpeg`/`webp`, `YYYY-MM`, `primary`/`replacement`, `active`/`ended`/`cancelled`), dan NOT NULL (`photo_bypass_reason=''`, `rejection_remarks=''`, `remarks=''`, `sync_logs.client_timestamp`) selaras dan lolos eksekusi nyata di PostgreSQL. |
| 2 | Konsisten dengan `db/bootstrap-core-tables.mjs` | **PASS** | Referensi non-eksis `projects.lokasi` sudah dihapus dan diganti `p.kode`, `p.nama`; seluruh kolom `employees` & `projects` sesuai definisi aktual. |
| 3 | Tidak ada perubahan tidak disengaja pada Migration `009` & `010` | **PASS** | `git diff` pada `009` & `010` = kosong. |
| 4 | Konsistensi `formatPgDateYmd` (anti UTC day-shift) | **FAIL (Minor)** (`MINOR-P2A-01`) | Sudah digunakan pada `isWorkDateWithinAssignmentRange`, `check_out` overnight inheritance, `submit-batch`, `POST /attendances`, dan `PUT /timesheets`. **Namun masih tertinggal 1 lokasi:** `PATCH /api/v1/field/assignments/:id` (`server/routes/field.mjs:1257-1259`) masih memakai `existing.end_date.toISOString().slice(0, 10)` saat `endDate` tidak dikirim di body; selain itu `GET` list endpoints & `submit/review-batch` belum membungkus output dengan `normalizeRowDates()`. |
| 5 | Validasi tenant, company, assignment, dan media ownership di backend | **PASS** | `SEC-P2A-01` (`403 PROJECT_COMPANY_MISMATCH`), `SEC-P2A-02` (`403` lintas employee/company media di `PUT /timesheets`), scoping `company_id` & `project_id::integer[]` di seluruh `GET`, dan `isValidScopedR2Key(..., 'Field/', [companyId])` terverifikasi live. |
| 6 | Logout mencabut sesi saat access token kedaluwarsa | **PASS** | `POST /api/v1/field/auth/logout` memanggil `destroySession(identity.token)` (jika ada) **dan** `destroyFieldSessionByRefreshToken(rt)` via cookie `sidandi_field_rt`, lalu mengirim `Max-Age=0`. Teruji di unit HTTP & Live PG Test #1. |
| 7 | Validasi `X-Device-Id` saat refresh | **PASS** | `rotateFieldRefreshSession(rt, incomingDeviceId)` menolak device tidak cocok atau kosong saat sesi terikat `device_id` dengan `401 UNAUTHORIZED` generik (tanpa leak detail sesi). Teruji di unit HTTP & Live PG Test #1. |
| 8 | Access token TTL 30 menit berlaku pada konfigurasi aktual | **PASS** | `preview-server.mjs:1072` menetapkan `FIELD_ACCESS_TTL_MS = envInt('FIELD_ACCESS_TTL_MINUTES', 30, 5, 1440) * 60 * 1000`, dan `resolveIdentity` menegakkan `sess.accessExpiresAt <= now`. |
| 9 | Validasi `work_date` terhadap periode assignment | **PASS** | `isWorkDateWithinAssignmentRange(workDate, assignment.start_date, assignment.end_date)` dijalankan di `processAttendanceEvent` (setelah overnight `work_date` inheritance) dan `processTimesheetUpsert` (`422 ASSIGNMENT_OUT_OF_RANGE`). Teruji di Live PG Test #4. |
| 10 | Transisi media `staged` â†’ `attached` atomik & aman terhadap rollback | **PASS** | Baris `field_media` dikunci dengan `FOR UPDATE` di dalam `BEGIN ... COMMIT` transaksi attendance/timesheet dan di-update ke `attached` dalam transaksi yang sama; jika transaksi gagal, PostgreSQL otomatis mengembalikan status ke `staged`. |

---

## 4. SQL Schema Consistency

- **Status:** **PASS**
- Seluruh 7 tabel Field (`project_assignments`, `field_media`, `attendances`, `timesheets`, `timesheet_entries`, `approvals`, `sync_logs`) plus `projects`, `employees`, `accounts`, `sessions` telah diverifikasi konsisten baik secara inspeksi kode maupun eksekusi query nyata pada PostgreSQL 17.12 (Supabase Development).

---

## 5. Security Review

| Kontrol Keamanan | Status | Catatan |
| --- | :---: | --- |
| Strict CSP `/field/*` tanpa `'unsafe-inline'` | **PASS** | Terpisah dari CSP Web utama; terverifikasi via HTTP. |
| HttpOnly `SameSite=Lax` Refresh Cookie + `Path=/api/v1/field/auth` + `Secure` saat HTTPS | **PASS** | Diterbitkan saat login `clientType='field'`, dirotasi sekali pakai, dibersihkan saat logout/error. |
| Anti-CSRF `X-Requested-With: SiDANDI-Field` + Origin/Referer check | **PASS** | Ditegakkan pada `POST /api/v1/field/auth/refresh`. *(Catatan minor: `POST /auth/logout` tidak mewajibkan `X-Requested-With` agar logout tetap mudah dipanggil, risiko rendah.)* |
| Device binding (`SEC-P2A-04`) & Cookie-only logout (`SEC-P2A-03`) | **PASS** | Keduanya diverifikasi live terhadap DB `sessions`. |
| Tenant isolation & Project-Company consistency (`SEC-P2A-01`) | **PASS** | Lintas company pada `POST /assignments` ditolak `403 PROJECT_COMPANY_MISMATCH`; PHL admin tidak melihat assignment maupun media NKP. |
| Anti media hijacking (`SEC-P2A-02`) & R2 `Field/` prefix guard | **PASS** | SE yang mencoba menempelkan `mediaId` milik TA pada timesheet SE ditolak `403`. |
| Self-approval guard & UD-02 hierarchy | **PASS** | Self-approval SE ditolak `403 SELF_APPROVAL_NOT_ALLOWED`; Operator Komputer ditolak `403`; SE menyetujui TA (`200`); PIC Kantor menyetujui SE (`200`). |
| Anti cross-user idempotency disclosure (`AUD-05`) | **PASS** | Reuse `clientEventId` lintas user mengembalikan `409 IDEMPOTENCY_CONFLICT` dengan `targetEntityId: null`. |

**Status:** **PASS**

---

## 6. Test Evidence Verification

Audit sumber test (`tests/field-live-pg.test.mjs`, `tests/field-api.test.mjs`, `tests/field-schema.test.mjs`) dan hasil eksekusi:

- **Live PostgreSQL Integration (`tests/field-live-pg.test.mjs` â€” 6/6 PASS):**
  - Diverifikasi benar-benar mem-boot `preview-server.mjs` (port `3429`) dengan `DATABASE_URL` Supabase Development, mengirim HTTP `fetch()` nyata ke semua endpoint Field (bukan mock/unit test), dan memeriksa efek langsung pada tabel `field_media` di PostgreSQL.
  - Cleanup `after()` menghapus hanya data ber-namespace `p2a_*` dalam urutan reverse-FK (`sync_logs` â†’ `approvals` â†’ `timesheet_entries` â†’ `timesheets` â†’ `attendances` â†’ `field_media` â†’ `project_assignments` â†’ `sessions` â†’ `account_companies` â†’ `accounts` â†’ `projects` â†’ `employees`).
  - Bukti audit pasca-test: 7 tabel Field = `0` baris, data existing utuh (`employees: 3`, `projects: 5`, `accounts: 5`, `companies: 2`).
- **Field API & HTTP Security (`tests/field-api.test.mjs` â€” 8/8 PASS):** Memverifikasi unit logic `fieldLogic.mjs`, R2 guard, Strict CSP, CORS, CSRF, refresh rotation, device binding, cookie-only logout, dan `401` unauth.
- **Static Schema Guard (`tests/field-schema.test.mjs` â€” 8/8 PASS):** Memverifikasi `009` & `010`.
- **Existing Web Regression (19 suite â€” 71/71 PASS):** Tidak tercampur dengan schema guard; 0 regresi.
- **Build & ESLint:** `npm run build` PASS (`511 ms`); `npm run lint` menunjukkan **0 error/warning baru** pada seluruh file Phase 2A (2 error & 57 warning berasal dari baseline `37409f0` di luar cakupan Phase 2A).

**Status:** **PASS**

---

## 7. Regression Risk

- **Autentikasi SiDANDI Web (`client_type='web'`) & Mobile (`client_type='mobile'`):** **Rendah / Terkendali (PASS).** `createSession` mempertahankan perilaku dan TTL existing (`SESSION_TTL_HOURS=8`), slot sesi `'field'` terpisah dari `'web'`/`'mobile'`, CSP non-`/field/*` tidak berubah, dan 71/71 regression test SiDANDI Web (termasuk QA Suite, Dashboard, Dev Console, Multi-Tenant) lulus.
- **Catatan Legacy Boot (`preview-server.mjs:124-128`):** `ensureMultiCompanyTables()` tetap memiliki `INSERT ... CROSS JOIN companies` saat server boot (perilaku existing sebelum Phase 2A); dicatat di Â§13 untuk ditangani pada Phase 2B.

---

## 8. DEP-P2B-01: Opsi A (`employees.jabatan`) vs Opsi B (`project_assignments.field_role`)

| Dimensi Evaluasi | Opsi A (`employees.jabatan`) | Opsi B (`project_assignments.field_role` via Migration 011) |
| --- | --- | --- |
| **Pemisahan Konsep** | Mencampuradukkan jabatan kepegawaian umum dengan peran operasional di suatu proyek. | Memisahkan tegas jabatan pegawai (`employees.jabatan`), status penugasan (`assignment_role`), dan peran operasional proyek (`field_role`). |
| **Multi-Project Assignment** | Gagal jika 1 pegawai menjadi `Operator Komputer` di Proyek A dan `Tenaga Ahli` di Proyek B. | Mendukung peran berbeda per proyek secara natural. |
| **Ketahanan Data (Anti-Typo)** | Rawan typo teks bebas (`"Op. Komputer"`, `"Operator Komp"`, dll.). | Terjamin via `CHECK` constraint enum di PostgreSQL. |
| **Otorisasi `UD-02`** | Hak baca tim oleh Operator Komputer bergantung pada string matching `jabatan`. | Hak baca tim Operator Komputer 100% deterministik via enum + relasi DB. |
| **Biaya Migrasi** | 0 migrasi. | 1 migrasi non-destruktif kecil (`011`), sangat murah karena `project_assignments` masih `0` baris. |

**Kesimpulan:** **Opsi B jauh lebih tepat secara teknis dan operasional.** Tidak ada alasan teknis kuat untuk memilih Opsi A.

---

## 9. Rekomendasi Struktur `field_role` (Opsi B)

### A. Pemisahan 3 Konsep Tanpa Tumpang Tindih
1. **`employees.jabatan`** â€” Jabatan administratif/profesi umum pegawai di perusahaan (mis. *Ahli Madya Teknik Jalan*, *Staf Administrasi*, *Inspector*). Bersifat deskriptif/SDM, **bukan** penentu hak akses Field.
2. **`project_assignments.assignment_role`** (`'primary' | 'replacement'`) â€” Status kepegawaian pada penugasan proyek (tenaga utama vs tenaga pengganti, berpasangan dengan `replaced_employee_id` & `replacement_reason`).
3. **`project_assignments.field_role`** (`'supervisor_engineer' | 'operator_komputer' | 'tenaga_ahli'`) â€” Peran operasional harian di lokasi proyek dalam ekosistem SiDANDI Field.

### B. Evaluasi Nilai Enum `field_role`
Nilai awal **`supervisor_engineer`**, **`operator_komputer`**, dan **`tenaga_ahli`** **SUDAH CUKUP** untuk seluruh kebutuhan operasional & otorisasi Field saat ini (termasuk `UD-02`):
- `supervisor_engineer`: Pimpinan tertinggi lapangan pada proyek tersebut.
- `operator_komputer`: Asisten administrasi/dokumen di bawah SE (dapat melihat/membantu rekap dokumen tim proyeknya sebelum forwarding ke admin kantor, **bukan** final approver).
- `tenaga_ahli`: Personel lapangan standar (default untuk personel lapangan lain seperti inspector/surveyor/tenaga ahli).

*(Tidak disarankan menambah nilai enum tambahan di luar 3 nilai ini sebelum ada kebutuhan bisnis nyata yang membedakan perilaku otorisasi.)*

---

## 10. Authorization Matrix (`UD-02` + `field_role` + `supervisor_username`)

Backend **wajib** selalu memverifikasi relasi DB (`actor`, `project_assignments`, `supervisor_username`, `account_companies`, dan pemilik timesheet) â€” **tidak pernah** mengandalkan label UI atau teks `employees.jabatan`.

| Aktor / Kondisi Relasi DB | Absensi & Timesheet Sendiri | Lihat Data Tim Proyek | Approve / Reject Timesheet Tim | Approve / Reject Timesheet SE | Self-Approval |
| --- | :---: | :---: | :---: | :---: | :---: |
| **PIC Kantor (`admin` pada `company_id`)** | Tidak wajib | Ya (1 perusahaan) | Ya (fallback/override) | **Ya** | **DITOLAK `403`** |
| **Global `dev`** | Tidak wajib | Ya (semua) | Ya | **Ya** | **DITOLAK `403`** |
| **Supervisor Engineer** (`field_role = 'supervisor_engineer'` & tercatat sebagai `supervisor_username` pada assignment target) | **Wajib** | Ya (proyek yang disupervisi) | **Ya** (hanya bawahan yang `supervisor_username = SE`) | Tidak (milik sendiri) | **DITOLAK `403`** |
| **Operator Komputer** (`field_role = 'operator_komputer'` pada proyek aktif) | **Wajib** | Ya (read-only dokumen/rekap tim proyeknya) | **DITOLAK `403`** (bukan final approver) | **DITOLAK `403`** | **DITOLAK `403`** |
| **Tenaga Ahli** (`field_role = 'tenaga_ahli'`) | **Wajib** | Tidak (hanya milik sendiri) | **DITOLAK `403`** | **DITOLAK `403`** | **DITOLAK `403`** |

**Hubungan `field_role` dengan `supervisor_username`:**
- `field_role = 'supervisor_engineer'` menandai peran operasional SE pada proyek, **sedangkan** hak approval SE terhadap anggota tim tetap ditegakkan secara eksplisit oleh relasi **`target_assignment.supervisor_username === actor.username`** (sehingga jika sebuah proyek besar memiliki >1 SE atau penggantian SE, batas tanggung jawab approval tetap presisi per assignment).
- Untuk assignment milik SE sendiri, `supervisor_username` diset `NULL` (karena atasan persetujuannya adalah PIC Kantor `admin` / `dev`).
- Untuk assignment `operator_komputer` dan `tenaga_ahli`, Web Admin disarankan (atau divalidasi di level API) mengisi `supervisor_username` menunjuk ke SE proyek yang bersangkutan.

---

## 11. Dampak Migration 011 (Rancangan â€” Belum Dibuat)

| Aspek Skema | Rekomendasi Desain | Alasan |
| --- | --- | --- |
| **Kolom & Nullability** | `field_role varchar(32) not null default 'tenaga_ahli'` | `NOT NULL` dengan default `'tenaga_ahli'` menjamin zero ambiguity dan aman untuk baris lama bila ada. |
| **CHECK Constraint** | `check (field_role in ('supervisor_engineer', 'operator_komputer', 'tenaga_ahli'))` | Mencegah typo dan nilai liar pada level PostgreSQL. |
| **Index** | `create index if not exists project_assignments_proj_field_role_idx on project_assignments (project_id, field_role) where status = 'active'` | Ringan dan mempercepat query pencarian SE / Operator Komputer aktif per proyek. |
| **Assignment Replacement** | `assignment_role = 'replacement'` tetap independen dari `field_role` | Memungkinkan penggantian SE (`replacement` + `supervisor_engineer`) maupun penggantian Operator Komputer (`replacement` + `operator_komputer`) tanpa konflik. |
| **Ganti Peran Antarproyek** | Otomatis didukung | `field_role` menempel pada baris `project_assignments` (per proyek), bukan pada `employees`. |
| **Data Assignment Lama** | Saat ini `0` baris di Supabase Dev; `DEFAULT 'tenaga_ahli'` aman jika dijalankan pada DB yang sudah punya data. | 100% non-destruktif & idempotent. |
| **Constraint dengan `supervisor_username`** | **Jangan** memaksa `CHECK` SQL yang terlalu kaku antara `field_role` dan `supervisor_username` di level DB (mis. proyek kecil tanpa SE bisa langsung ke PIC Kantor `admin`). Tegakkan validasi bisnisnya di layer API Phase 2B. | Menghindari rigidity yang menghambat skenario proyek kecil atau masa transisi penggantian SE. |

---

## 12. Dampak Phase 2B (Backend & Web Admin)

1. **Backend (`server/routes/field.mjs` & `server/routes/auth.mjs`):**
   - `loadUserFieldContext`: ganti deteksi Operator Komputer dari `employees.jabatan` menjadi `pa.field_role = 'operator_komputer'` pada assignment aktif.
   - `POST /api/v1/field/assignments` & `PATCH /api/v1/field/assignments/:id`: terima, validasi, dan simpan `fieldRole` (`'supervisor_engineer' | 'operator_komputer' | 'tenaga_ahli'`), terpisah dari `assignmentRole` (`'primary' | 'replacement'`).
   - `GET /api/v1/field/me` & `GET /api/v1/field/assignments`: sertakan `field_role` pada payload.
   - Endpoint baru Account â†” Employee Mapping (mis. `PATCH /api/accounts/:username/employee`) dengan penanganan `23505` (`accounts_employee_id_uidx`) dan unmapping aman (`null`).
2. **Web Admin UI (`D:\SiDANDI/src/`):**
   - Form mapping Akun â†” Pegawai pada manajemen akun (hanya `dev` / `admin` sesuai kebijakan akses).
   - Halaman/panel CRUD `project_assignments` dengan pemilih terpisah untuk:
     - **Status Penugasan (`assignment_role`):** Utama (`primary`) / Pengganti (`replacement` + alasan & pegawai diganti).
     - **Peran Lapangan (`field_role`):** Supervisor Engineer / Operator Komputer / Tenaga Ahli.
     - **Supervisor (`supervisor_username`):** Dropdown akun SE (otomatis kosong/opsional jika `field_role = 'supervisor_engineer'`).
     - **Pengaturan Proyek:** `timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date`.
3. **Static Schema Guard (`tests/field-schema.test.mjs`) & Live PG Tests:**
   - Tambah guard untuk Migration 011 & uji live `field_role = 'operator_komputer'` (hak baca tim + penolakan `403` pada `review-batch`).

---

## 13. Remaining Risks

1. **`MINOR-P2A-01` (Date Serialization Consistency):** `server/routes/field.mjs:1257-1259` masih memakai `existing.end_date.toISOString().slice(0, 10)` saat `PATCH /assignments/:id` tanpa `endDate`, dan endpoint `GET` list belum memetakan `normalizeRowDates`. Risiko: pergeseran tampilan tanggal -1 hari pada timezone UTC+7/+8/+9. Perbaikan hanya ~10 baris.
2. **Legacy Boot Auto-Cross-Join (`preview-server.mjs:124-128`):** Saat server restart, `ensureMultiCompanyTables()` menyisipkan seluruh `accounts Ã— companies` ke `account_companies`. Perlu diperbaiki pada Phase 2B agar akun single-company (mis. Admin khusus PHL) tidak memperoleh akses NKP otomatis saat restart.
3. **`UD-01` (Phase 7):** Partial approval vs all-or-nothing batch tetap terbuka hingga menjelang Phase 7.

---

## 14. Owner Decision Required

1. **Keputusan Commit Phase 2A:**
   - **Opsi 1 (Direkomendasikan):** Izinkan perbaikan kecil `MINOR-P2A-01` (~10 baris `formatPgDateYmd` / `normalizeRowDates` di `server/routes/field.mjs` + re-run `npm test`), lalu **commit & push** Phase 2A Corrective Pass.
   - **Opsi 2:** Langsung commit & push perubahan lokal saat ini, dan catat `MINOR-P2A-01` untuk diperbaiki bersama Phase 2B.
2. **Keputusan Desain `DEP-P2B-01`:** Konfirmasi resmi penggunaan **Opsi B (`field_role` enum: `supervisor_engineer`, `operator_komputer`, `tenaga_ahli` via Migration 011)** sebagai dasar implementasi Phase 2B.
3. **Izin Mulai Phase 2B (terpisah):** Instruksi eksplisit apabila Owner ingin mulai pembuatan Migration 011 + implementasi Phase 2B setelah Phase 2A di-commit.

---

## 15. Final Readiness Assessment

### A. Phase 2A Commit Readiness
**PASS (Layak Commit & Push â€” dengan Rekomendasi Perbaikan Minor `MINOR-P2A-01` Terlebih Dahulu)**
Seluruh P0, P1, live PostgreSQL tests (`6/6`), dan regression tests (`93/93`) telah terverifikasi **PASS** tanpa blocker keamanan maupun skema. Perbaikan 10 baris `MINOR-P2A-01` direkomendasikan sebelum commit agar konsistensi `formatPgDateYmd` 100% bersih di seluruh endpoint.

### B. Phase 2B Design Readiness
**READY AS DESIGN BASELINE (Bukan Izin Implementasi)**
Desain **Opsi B** (`project_assignments.field_role` via Migration 011) telah matang secara konsep, keamanan (`UD-02`), skema DB, dan dampak UI/API untuk menjadi acuan Phase 2B begitu Owner memberikan persetujuan eksplisit.
