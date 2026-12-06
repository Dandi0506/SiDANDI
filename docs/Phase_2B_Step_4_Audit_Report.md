# Phase 2B — Step 4 Gate 0: Pre-Implementation Read-Only Audit Report

- **Repository:** `D:\SiDANDI`
- **Branch:** `main`
- **Baseline:** `2075a8a` + uncommitted Phase 2B Steps 1, 2, 3
- **Tanggal:** 6 Desember 2026
- **Mode:** READ-ONLY AUDIT (Before Step 4 Implementation)

---

## 1. Endpoint-to-UI Mapping Table

| Feature | Existing API | Existing UI | Missing Work |
| --- | --- | --- | --- |
| **Account–Employee Mapping** | **TERSEDIA (Step 3):** `GET /api/accounts/employee-mappings`, `PATCH /api/accounts/:username/employee`, `DELETE /api/accounts/:username/employee` (global `dev` only, transactional lock, `409` conflict), `GET /api/employees` | `src/pages/buatAkunPage.tsx` hanya menampilkan Form Akun Baru + daftar akun (`username`, `role`, `createdAt`). Belum ada kolom status mapping maupun kontrol map/unmap. | Tambahkan panel/tabel **Mapping Akun ↔ Pegawai** di dalam `buatAkunPage.tsx` (khusus `session?.role === 'dev'`), memuat `/api/accounts/employee-mappings` + `/api/employees`, mendukung map/unmap dengan konfirmasi, loading/empty/error state, serta penanganan `409`/`403`. **Tidak perlu endpoint baru.** |
| **Project Assignment CRUD** | **TERSEDIA (Step 3):** `GET /api/v1/field/assignments`, `POST /api/v1/field/assignments`, `PATCH /api/v1/field/assignments/:id` (lengkap dengan `field_role`, `assignment_role`, replacement validation, supervisor rules, overlap `409`, tenant isolation). | **BELUM ADA** pada `src/pages/ProyekPage.tsx`. | Tambahkan sub-panel/tab **Penugasan Lapangan** (`src/components/ProjectAssignmentsPanel.tsx`) di dalam `ProyekPage.tsx` dengan daftar penugasan (active/ended/cancelled + filter), form tambah/ubah (`field_role`, `assignment_role`, `supervisor_username`, `start_date`, `end_date`, `replacedEmployeeId` + `replacementReason`), dan aksi akhiri/batalkan (dengan `ConfirmDialog`, tanpa hard delete). **Tidak perlu endpoint baru.** |
| **Project Field Configuration** | **BELUM LENGKAP:** `server/routes/projects.mjs` (`mapRowToProject`, `POST /api/projects`, `PUT /api/projects/:id`) belum membaca/memvalidasi/menyimpan 6 kolom Field dari `db/009_field_core.sql` (`timezone`, `site_lat`, `site_lng`, `geofence_radius_m`, `start_date`, `end_date`). | `src/pages/ProyekPage.tsx` & `src/types.ts` belum memiliki 6 field konfigurasi Field. | Perluas `server/routes/projects.mjs` secara non-breaking dengan validasi ketat (valid IANA timezone, `lat` -90..90, `lng` -180..180, `geofenceRadiusM` 25..10000, `endDate >= startDate`, `formatPgDateYmd` anti UTC day-shift), lalu tambahkan seksi konfigurasi lapangan pada modal tambah/edit & kolom ringkas di `ProyekPage.tsx`. |

---

## 2. Database Readiness (Verified — No New Migration Required)

- `projects`: sudah memiliki `timezone varchar(40) not null default 'Asia/Jakarta'`, `site_lat double precision`, `site_lng double precision`, `geofence_radius_m integer not null default 250`, `start_date date`, `end_date date`, beserta 4 CHECK constraints (`projects_site_lat_chk`, `projects_site_lng_chk`, `projects_geofence_radius_chk`, `projects_date_range_chk`) sejak Migration `009`.
- `accounts.employee_id` + `accounts_employee_id_uidx`: tersedia sejak Migration `009`.
- `project_assignments.field_role` + `project_assignments_field_role_chk` + `project_assignments_proj_field_role_idx`: tersedia sejak Migration `011`.
- **Kesimpulan:** **0 migration baru dibutuhkan.**

---

## 3. Permission Boundaries & Security Notes

- **Account–Employee Mapping:** Hanya global `dev` (`session?.role === 'dev'` di UI, `identity.role === 'dev'` di backend).
- **Project Assignment & Project Field Configuration:** Global `dev` dan `admin` pada perusahaan aktif (`canCrud = session?.role === 'admin' || session?.role === 'dev'`, ditegakkan backend via `resolveRequestCompanyContext` & `adminCompanyIds`).
- **Auth Fetch:** `src/authFetch.ts` otomatis melampirkan `Authorization: Bearer <token>` dan `X-Company-Id` untuk seluruh request `/api/*`.
- **Date Serialization:** `server/routes/projects.mjs` wajib menggunakan `formatPgDateYmd()` untuk `start_date` dan `end_date` agar tidak terkena bug UTC day-shift `node-postgres`.
- **Replacement & Supervisor Rules:** Frontend hanya menyediakan UX yang jelas (memisahkan `field_role` vs `assignment_role`, membersihkan `supervisor_username` jika `field_role === 'supervisor_engineer'`, mewajibkan `replacedEmployeeId` + `replacementReason` saat `replacement`), sementara validasi backend tetap otoritatif.
