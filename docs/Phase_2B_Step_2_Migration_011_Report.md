# Phase 2B — Step 2: Migration 011 (`project_assignments.field_role`) Report

- **Repository:** `D:\SiDANDI`
- **Branch:** `main`
- **Baseline Phase 2A Commit:** `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`)
- **Database Target:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`) — Production tidak disentuh
- **Tanggal:** 6 Desember 2026
- **Scope:** Phase 2B Step 2 Only (Migration 011 + Static Schema Guard + Verification; No Step 3 API/UI, No Commit/Push)

---

## 1. Executive Summary

Migration 011 (`db/011_field_assignment_role.sql`) telah dibuat sesuai **DEP-P2B-01 Opsi B**, melewati **CHECKPOINT 1 — Pre-Migration Data Audit** (`0` assignment existing, `0` ambiguitas), disetujui eksplisit oleh Owner, diterapkan pada **Supabase Development**, teruji **double-run idempotency**, dan lulus seluruh **97 / 97 automated tests**, `npm run build`, serta `git diff --check`.

---

## 2. Git Baseline & Step 1 Preservation

- **Branch & HEAD:** `main` pada `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`).
- **Seluruh file Step 1 dipertahankan utuh:** `preview-server.mjs`, `server/tenantIsolation.mjs`, `tests/tenant-isolation.test.mjs`, `docs/Phase_2B_Step_1_Tenant_Isolation_Report.md`.
- **File terlindungi utuh:** `docs/Laporan_Development_SiDANDI_Lengkap.pdf`, `docs/Phase_2A_Consolidated_Report.md`.
- **Migration `009` & `010`:** `0` perubahan (`git diff db/009_field_core.sql db/010_field_privilege_hardening.sql` kosong).
- **File Step 2 (Belum Di-commit / Push):**
  - New (`2`): `db/011_field_assignment_role.sql`, `docs/Phase_2B_Step_2_Migration_011_Report.md`
  - Modified (`1`): `tests/field-schema.test.mjs`

---

## 3. Pre-Migration Data Audit (CHECKPOINT 1)

Hasil audit read-only pada `project_assignments` di Supabase Development sebelum eksekusi DDL:
- **Total assignment:** `0`
- **Berdasarkan status (`active` / `ended` / `cancelled`):** `0 / 0 / 0`
- **Berdasarkan `assignment_role` (`primary` / `replacement`):** `0 / 0`
- **Distribusi `employees.jabatan`, `supervisor_username`, company, project:** `0` baris
- **Relasi tidak valid:** `0`

---

## 4. Proposed Role Mapping & Ambiguities

| Assignment | Employee | `employees.jabatan` | Current supervisor | Proposed `field_role` | Confidence |
| --- | --- | --- | --- | --- | --- |
| *(Tidak ada baris existing — 0 baris)* | — | — | — | — | N/A |

- **Assignment Ambigu:** `0`.
- **Keamanan Default `'tenaga_ahli'`:** Aman 100% karena tidak ada baris existing yang tertimpa.

---

## 5. Migration 011 SQL Design (`db/011_field_assignment_role.sql`)

Mengikuti konvensi `db/migrate.mjs` (setiap file `.sql` dibungkus transaksi atomik `BEGIN ... COMMIT` oleh runner):
- `alter table if exists project_assignments add column if not exists field_role varchar(32) not null default 'tenaga_ahli';`
- `DO $$` idempotent `CHECK` constraint `project_assignments_field_role_chk`:
  `check (field_role in ('supervisor_engineer', 'operator_komputer', 'tenaga_ahli'))`
- Partial index:
  `create index if not exists project_assignments_proj_field_role_idx on project_assignments (project_id, field_role) where status = 'active';`
- Non-destruktif, tanpa `CHECK` kaku antara `field_role` dan `supervisor_username`, tanpa menyentuh `employees.jabatan`, `assignment_role`, atau Migration `009`/`010`.

---

## 6. Backfill Decision & Evidence

- **Keputusan:** **No-Op Backfill (`0` baris terdampak)** — karena tabel `project_assignments` di Supabase Development kosong (`0` baris), tidak ada `UPDATE` backfill yang diperlukan maupun dijalankan.

---

## 7. Supabase Development Execution Evidence

- **Target Verified:** `aws-1-ap-northeast-1.pooler.supabase.com` (`NODE_ENV` non-production).
- **Run 1 (`npm run db:migrate`):**
  - `001_phase1.sql` s/d `010_field_privilege_hardening.sql`: sudah diterapkan, dilewati.
  - `011_field_assignment_role.sql`: **diterapkan** (`Selesai.`).

---

## 8. Double-Run Idempotency

- **Run 2 (`npm run db:migrate`):** `011_field_assignment_role.sql`: **sudah diterapkan, dilewati** (`0` error).
- **Direct SQL Replay (`BEGIN; <011_field_assignment_role.sql>; ROLLBACK;`):** **`SQL_DIRECT_REPLAY_IDEMPOTENCY: PASS`** (`0` error).

---

## 9. Schema Verification (Post-Migration Live PostgreSQL)

- **`schema_migrations`:** `11` migrasi lengkap (`001_phase1.sql` s/d `011_field_assignment_role.sql`).
- **`information_schema.columns`:**
  - `column_name`: `field_role`
  - `data_type`: `character varying`, `character_maximum_length`: `32`
  - `is_nullable`: `NO`
  - `column_default`: `'tenaga_ahli'::character varying`
- **`pg_constraint`:** `project_assignments_field_role_chk` — `CHECK (((field_role)::text = ANY ((ARRAY['supervisor_engineer'::character varying, 'operator_komputer'::character varying, 'tenaga_ahli'::character varying])::text[])))`
- **`pg_indexes`:** `project_assignments_proj_field_role_idx` — `CREATE INDEX project_assignments_proj_field_role_idx ON public.project_assignments USING btree (project_id, field_role) WHERE ((status)::text = 'active'::text)`

---

## 10. Regression Test Results (`npm test` — Baseline 96 → 97 / 97 PASS)

| Kategori Test | Baseline Step 1 | Sesudah Step 2 | Status |
| --- | :---: | :---: | :---: |
| Static Schema Guard (`tests/field-schema.test.mjs`, `009`–`011`) | 8 / 8 | **9 / 9** | **PASS** |
| Phase 2B Step 1 Tenant Isolation (`tests/tenant-isolation.test.mjs`) | 3 / 3 | **3 / 3** | **PASS** |
| Existing Multi-Tenant Negative (`tests/multitenant.negative.test.mjs`) | 7 / 7 | **7 / 7** | **PASS** |
| Existing SiDANDI Web Regression (18 suite lainnya) | 64 / 64 | **64 / 64** | **PASS** |
| Field API Unit & HTTP Security (`tests/field-api.test.mjs`) | 8 / 8 | **8 / 8** | **PASS** |
| Live PostgreSQL Field Integration (`tests/field-live-pg.test.mjs`) | 6 / 6 | **6 / 6** | **PASS** |
| **Total `npm test` (26 suite)** | **96 / 96** | **97 / 97** | **PASS** |

---

## 11. Build, Lint & Git Diff

- **`npm run build` (`tsc -b && vite build`):** **PASS** (exit code `0`).
- **`git diff --check`:** **PASS** (exit code `0`).
- **`npm run lint` (`eslint .`):** **0 error/warning baru** (baseline tetap `59 problems: 2 errors, 57 warnings` pada file Web existing `37409f0`).

---

## 12. Database Integrity & Cleanup (Post-Test Supabase Development)

- **`project_assignments` & 6 tabel Field lainnya:** Seluruhnya **`0`** baris.
- **`accounts` & `account_companies`:** Utuh (`5` akun, `10` membership — `dev`, `admin`, `user`, `mobile`, `penguji` tidak berubah).
- **`employees: 3`, `projects: 5`, `companies: 2`:** Utuh.
- **Privilege & RLS:** `ANON_AUTH_GRANTS_COUNT: 0`, `RLS_ALL_TRUE: true`, `ROLE_ACCESS_DENIED: 14/14 PASS_42501`.

---

## 13. Remaining Risks

1. **API & `loadUserFieldContext` belum membaca `field_role`:** Sesuai batas Step 2, `server/routes/field.mjs` belum diubah (masih memakai default DB `'tenaga_ahli'` saat INSERT dan `employees.jabatan` untuk `operatorProjectIds`). Akan diselaraskan penuh pada **Step 3**.
2. **Production Migration:** Saat nanti naik ke Production (jika suatu hari sudah ada baris `project_assignments` di Production), wajib menjalankan Pre-Migration Data Audit yang sama sebelum menerapkan `011`.

---

## 14. Final Verdict

**`PHASE 2B STEP 2 COMPLETE — WAITING FOR OWNER REVIEW.`**

Migration 011 telah terpasang, terverifikasi idempotent, dan lulus seluruh 97 test tanpa regresi. Belum ada perubahan API/UI (Step 3) dan belum ada commit/push.
