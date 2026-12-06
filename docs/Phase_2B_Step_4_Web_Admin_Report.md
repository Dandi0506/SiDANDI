# Phase 2B — Step 4: Web Admin & Project Configuration Report

**Repository:** `D:\SiDANDI`
**Branch:** `main`
**Baseline:** Commit `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`) + Phase 2B Steps 1, 2, dan 3 (working tree)
**Database Target:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`) — Production tidak disentuh
**Specification:** SiDANDI Field Technical Specification v2.1 (DEP-P2B-01 Opsi B)
**Tanggal:** 6 Desember 2026
**Scope:** Phase 2B Step 4 (Gates 0–4) — Web Admin Control Plane Only (No Field PWA Redesign, No Commit/Push, No Migration Changes)

---

## 1. Executive Summary

Seluruh 5 gate pada Phase 2B Step 4 telah selesai diimplementasikan dan lulus verifikasi penuh:

- **Gate 0 (Read-Only Audit):** Mengonfirmasi seluruh prasyarat backend Step 3, struktur routing, komponen UI, dan gap `projects.mjs` untuk konfigurasi Field (`docs/Phase_2B_Step_4_Audit_Report.md`).
- **Gate 1 (Account–Employee Mapping UI):** Menambahkan `src/components/AccountEmployeeMappingPanel.tsx` yang terpasang di `src/pages/buatAkunPage.tsx` dan dibatasi secara ketat hanya untuk global `dev`. Panel menggunakan kembali seluruh endpoint Step 3 (`GET /api/accounts/employee-mappings`, `PATCH /api/accounts/:username/employee`, `DELETE /api/accounts/:username/employee`) dengan konfirmasi unmap, peringatan dampak, dan pencegahan konflik 1:1.
- **Gate 2 (Project Assignment Management UI):** Menambahkan `src/components/ProjectAssignmentsPanel.tsx` dan memasangnya sebagai sub-panel/tab **"Penugasan Lapangan"** di dalam `src/pages/ProyekPage.tsx` (beserta pintasan per-proyek di menu aksi baris). UI memisahkan secara eksplisit **Jabatan HR (`employees.jabatan`)**, **Peran Lapangan (`field_role`)**, dan **Jenis Penugasan (`assignment_role`)**, mewajibkan `replacedEmployeeId` + `replacementReason` pada penugasan replacement, menonaktifkan pemilihan supervisor untuk `supervisor_engineer`, serta hanya mengubah status menjadi `ended` / `cancelled` melalui `ConfirmDialog` tanpa hard-delete.
- **Gate 3 (Project Field Configuration):** Memperluas `server/routes/projects.mjs`, `src/types.ts`, dan `src/pages/ProyekPage.tsx` untuk mengelola `timezone`, `siteLat`, `siteLng`, `geofenceRadiusM` (25–10000 m, default 250 m), `startDate`, dan `endDate` dengan validasi IANA timezone, pasangan koordinat, serialisasi `DATE` via `formatPgDateYmd()` (bebas UTC day-shift), pembedaan jelas antara nilai kosong (`Belum diatur` / `null`) vs default, dan pelestarian nilai eksisting saat partial `PUT`.
- **Gate 4 (Integration, Security & Regression Verification):** Menambahkan `tests/field-p2b-step4.test.mjs` (6 unit tests + 4 live PostgreSQL HTTP integration tests). Seluruh **110/110** pengujian lulus, `npm run build` lulus (0 error TypeScript, 522 ms Vite build), `npm run lint` bersih (0 error/warning baru terhadap baseline 59), `git diff --check` bersih, dan Supabase Development bersih tanpa sisa data uji.

---

## 2. Repository & Baseline Verification

| Item | Nilai Terverifikasi |
|---|---|
| Repository | `D:\SiDANDI` |
| Branch | `main` |
| HEAD Commit | `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`) |
| Step 1–3 Uncommitted Files | Seluruhnya utuh dan dipertahankan |
| Protected Untracked Docs | `docs/Laporan_Development_SiDANDI_Lengkap.pdf` & `docs/Phase_2A_Consolidated_Report.md` utuh |
| Migrations `009`, `010`, `011` | Tidak diubah; tidak ada migration baru dibuat |
| Commit / Push | Tidak dilakukan (menunggu persetujuan Owner) |

---

## 3. Gate-by-Gate Implementation Summary

### Gate 0 — Read-Only Audit

- Dokumentasi lengkap tersedia di `docs/Phase_2B_Step_4_Audit_Report.md`.
- Memastikan seluruh endpoint Account–Employee Mapping dan Project Assignment dari Step 3 sudah siap dikonsumsi UI Web Admin.
- Mengidentifikasi bahwa `server/routes/projects.mjs` dan `src/pages/ProyekPage.tsx` belum mengekspos 6 kolom konfigurasi Field (`timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date`) yang sudah tersedia di tabel `projects` sejak Migration 009.

### Gate 1 — Account–Employee Mapping UI

- **File baru:** `src/components/AccountEmployeeMappingPanel.tsx`
- **File dimodifikasi:** `src/pages/buatAkunPage.tsx`
- **Kontrol Akses:** Panel hanya dirender bila `session?.role === 'dev'` (`isDev`). Non-dev (`admin`/`user`) tidak pernah melihat kontrol map/unmap, dan backend Step 3 tetap menegakkan `403 Forbidden`.
- **Fitur:**
  - Daftar seluruh akun beserta global role, company memberships, dan status relasi pegawai (`Terhubung` vs `Belum Terhubung`, termasuk nama, NIP, dan `jabatan` HR deskriptif).
  - Filter pencarian username/pegawai dan filter status (`Semua`, `Terhubung`, `Belum Terhubung`).
  - Form pemetaan akun ke pegawai dengan daftar pegawai belum terpetakan (mencegah konflik 1:1 di UI sekaligus menampilkan pesan error HTTP `409` bila terjadi race condition).
  - Unmap menggunakan `ConfirmDialog` dengan peringatan bahwa sesi Field aktif akan kehilangan konteks pegawai, namun data historis absensi/timesheet tetap utuh.

### Gate 2 — Project Assignment Management UI

- **File baru:** `src/components/ProjectAssignmentsPanel.tsx`
- **File dimodifikasi:** `src/pages/ProyekPage.tsx`, `server/routes/field.mjs` (menambahkan proyeksi `a.username as employee_username` pada `GET /api/v1/field/assignments` untuk daftar kandidat SE terikat proyek & perusahaan)
- **Penempatan:** Terpasang sebagai sub-panel/tab **"Penugasan Lapangan"** di dalam `ProyekPage.tsx` (sesuai keputusan Owner), dengan pintasan menu **"Penugasan Lapangan"** di setiap baris proyek yang langsung memfilter daftar penugasan ke proyek tersebut.
- **Pemisahan Tiga Konsep Data (DEP-P2B-01 Opsi B):**
  1. `employees.jabatan` ditampilkan hanya sebagai label informasi HR deskriptif.
  2. `project_assignments.field_role` (`supervisor_engineer`, `operator_komputer`, `tenaga_ahli`) dipilih dan ditampilkan secara eksplisit sebagai peran otorisasi Field.
  3. `project_assignments.assignment_role` (`primary`, `replacement`) dipilih dan ditampilkan terpisah sebagai jenis penugasan.
- **Validasi & Siklus Hidup UI:**
  - Saat `assignment_role = 'replacement'`, input `replacedEmployeeId` (hanya dari pegawai lain yang valid pada proyek & perusahaan yang sama) dan `replacementReason` wajib diisi; saat `primary`, keduanya dikosongkan dan disembunyikan.
  - Saat `field_role = 'supervisor_engineer'`, pemilihan `supervisorUsername` otomatis dikosongkan dan dinonaktifkan (self-supervision & SE-under-SE dilarang).
  - Untuk `operator_komputer` / `tenaga_ahli`, pemilihan `supervisorUsername` menggunakan dropdown `<select>` ter-scope ketat ke kandidat SE aktif (`field_role = 'supervisor_engineer'`, memiliki akun terpetakan) pada proyek dan perusahaan yang sama, dengan opsi kosong (`Fallback PIC Kantor`).
  - Tidak ada tombol hard-delete; perubahan siklus hidup hanya melalui status `Selesai (ended)` atau `Dibatalkan (cancelled)` dengan `ConfirmDialog`.
  - Pengguna read-only (`user`) hanya melihat daftar penugasan tanpa tombol mutasi.

### Gate 3 — Project Field Configuration

- **File dimodifikasi:** `server/routes/projects.mjs`, `src/types.ts`, `src/pages/ProyekPage.tsx`
- **Backend (`server/routes/projects.mjs`):**
  - Export helper `isValidIanaTimezone(tz)` dan `validateProjectFieldConfig(body, existing)`.
  - `mapRowToProject()` mengembalikan `timezone`, `siteLat`, `siteLng`, `geofenceRadiusM`, `startDate`, `endDate` dengan `formatPgDateYmd()` agar bebas dari UTC day-shift pada server UTC+7/+8/+9.
  - `POST /api/projects` dan `PUT /api/projects/:id` memvalidasi:
    - `timezone`: IANA valid (<= 40 karakter, default `Asia/Jakarta`).
    - `siteLat` / `siteLng`: harus berpasangan (`null` keduanya atau keduanya terisi dalam rentang `-90..90` dan `-180..180`).
    - `geofenceRadiusM`: bilangan bulat `25..10000` (default `250`).
    - `startDate` / `endDate`: format `YYYY-MM-DD` valid atau `null`, dengan `endDate >= startDate`.
  - Partial `PUT` yang tidak mengirim field konfigurasi Field akan mempertahankan nilai eksisting di database.
- **Frontend (`src/pages/ProyekPage.tsx` & `src/types.ts`):**
  - Modal Tambah/Edit Proyek dilengkapi bagian **"Konfigurasi Lapangan (SiDANDI Field)"** dengan datalist preset IANA (`Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura`, tetap menerima zona IANA valid lainnya), `geofenceRadiusM` (25–10000, default 250), `siteLat`, `siteLng`, `startDate`, dan `endDate`.
  - Tabel Daftar Proyek menampilkan ringkasan konfigurasi Field di setiap baris secara ringkas, membedakan jelas `Lokasi Field: Belum diatur` dari proyek yang sudah memiliki koordinat dan radius geofence.

### Gate 4 — Integration, Security & Regression Verification

- **File uji baru:** `tests/field-p2b-step4.test.mjs` (10 test cases: 6 unit + 4 live PostgreSQL HTTP integration).
- Skenario terverifikasi:
  1. Validasi IANA timezone, default unset (`null`), pasangan & batas lat/lng, batas integer `geofenceRadiusM` (`25..10000`), validasi `YYYY-MM-DD` & `endDate >= startDate`, serta pelestarian partial `PUT`.
  2. Live PostgreSQL `POST /api/projects` & `PUT /api/projects/:id` & `GET /api/projects` pada Supabase Development: persistensi nilai, clearing koordinat ke `null`, dan serialisasi `DATE` tepat tanpa pergeseran hari UTC.
  3. Penolakan HTTP `400` untuk payload Field config tidak valid.
  4. Penegakan RBAC (`403` untuk role `user`) dan isolasi lintas tenant (`403`/`404` untuk admin PHL yang mencoba mengubah proyek NKP baik dengan header `phl` maupun spoofed `nkp`).

---

## 4. File Inventory (Step 4 Changes Only)

### Files Created
1. `docs/Phase_2B_Step_4_Audit_Report.md`
2. `src/components/AccountEmployeeMappingPanel.tsx`
3. `src/components/ProjectAssignmentsPanel.tsx`
4. `tests/field-p2b-step4.test.mjs`
5. `docs/Phase_2B_Step_4_Web_Admin_Report.md`

### Files Modified
1. `server/routes/projects.mjs`
2. `server/routes/field.mjs` *(menambahkan proyeksi `employee_username` pada `GET /api/v1/field/assignments`)*
3. `src/types.ts`
4. `src/pages/buatAkunPage.tsx`
5. `src/pages/ProyekPage.tsx`

*(Seluruh file dari Phase 2B Step 1, Step 2, dan Step 3 tetap utuh di working tree.)*

---

## 5. Verification Results

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| Step 4 Unit & Live PG Suite | `node --test tests/field-p2b-step4.test.mjs` | **10/10 PASS** (`0 fail`, `12.17s`) |
| Full Regression Test Suite | `npm.cmd test` | **110/110 PASS** (`29 suites`, `0 fail`, `0 skipped`, `37.09s`) |
| Production Build (TS + Vite) | `npm.cmd run build` | **PASS** (`tsc -b && vite build`, `522ms`, 0 errors) |
| ESLint Check | `npm.cmd run lint` | **0 new errors/warnings** (tetap di baseline `59 problems: 2 errors, 57 warnings`) |
| Whitespace / Diff Integrity | `git diff --check` | **PASS** (exit code `0`) |
| Supabase Dev DB Cleanliness | `audit_m010_readonly.mjs` & `audit_account_companies.mjs` | **PASS** (`11 migrations`, `0 anon grants`, `14/14 PASS_42501`, `projects: 5`, `accounts: 5`, `employees: 3`, `account_companies: 10`, semua 7 tabel Field = `0` rows) |

---

## 6. Security & Compliance Checklist

- [x] Account–Employee mapping UI dan API eksklusif untuk global `dev`.
- [x] Pemisahan tegas `employees.jabatan` (HR) vs `project_assignments.field_role` (otorisasi Field) vs `project_assignments.assignment_role` (`primary`/`replacement`).
- [x] Replacement assignment wajib `replacedEmployeeId` + `replacementReason` pada UI dan backend.
- [x] Tidak ada hard-delete pada `project_assignments`; hanya transisi status `ended` / `cancelled` dengan konfirmasi.
- [x] Isolasi lintas tenant (`NKP` vs `PHL`) dan RBAC read-only terverifikasi pada mutasi konfigurasi proyek.
- [x] Serialisasi `DATE` bebas dari pergeseran hari UTC melalui `formatPgDateYmd()`.
- [x] Tidak ada perubahan pada migrations `009`, `010`, `011` dan tidak ada migration baru.
- [x] Production database tidak tersentuh; seluruh live test dijalankan pada Supabase Development dengan pembersihan total.
- [x] Tidak ada redesign Field PWA dan tidak ada commit/push.

---

## 7. Next Step Readiness

Phase 2B Step 4 telah selesai sepenuhnya. Repository siap direview oleh Owner untuk persetujuan melanjutkan ke **Phase 2B Step 5** (atau commit konsolidasi Phase 2B sesuai arahan Owner).

---

## 8. Final Verdict

**`PHASE 2B STEP 4 COMPLETE — READY FOR OWNER REVIEW`**
