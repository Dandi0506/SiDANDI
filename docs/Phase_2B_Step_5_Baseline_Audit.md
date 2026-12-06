# Phase 2B — Step 5: Consolidated Baseline Audit (Gate 0)

**Repository:** `D:\SiDANDI`
**Branch:** `main`
**HEAD Commit:** `2075a8ab09885d9369602062f949284d41cc5244` (`2075a8a`)
**Database Target:** Supabase Development (`aws-1-ap-northeast-1.pooler.supabase.com`) — Read-Only Verification
**Tanggal:** 6 Desember 2026

---

## 1. Repository Baseline Audit

| Item | Status | Bukti Aktual |
|---|---|---|
| Branch | PASS | `main` |
| HEAD Commit | PASS | `2075a8ab09885d9369602062f949284d41cc5244` |
| Protected File: `docs/Laporan_Development_SiDANDI_Lengkap.pdf` | PASS | Ada dan tidak diubah |
| Protected File: `docs/Phase_2A_Consolidated_Report.md` | PASS | Ada dan tidak diubah |
| Migration `009` & `010` | PASS | `git diff --stat` kosong (0 perubahan) |
| Migration `011` (`db/011_field_assignment_role.sql`) | PASS | Ada dan terpasang sejak Step 2 |

### Tracked Modified Files (Steps 1–4)
1. `preview-server.mjs` (Step 1, Step 3)
2. `server/fieldLogic.mjs` (Step 3)
3. `server/routes/auth.mjs` (Step 3)
4. `server/routes/field.mjs` (Step 3, Step 4)
5. `server/routes/projects.mjs` (Step 4)
6. `src/pages/ProyekPage.tsx` (Step 4)
7. `src/pages/buatAkunPage.tsx` (Step 4)
8. `src/types.ts` (Step 4)
9. `tests/field-live-pg.test.mjs` (Step 3)
10. `tests/field-schema.test.mjs` (Step 2)

### Untracked Files (Steps 1–4 + Protected Docs)
1. `db/011_field_assignment_role.sql` (Step 2)
2. `server/tenantIsolation.mjs` (Step 1)
3. `src/components/AccountEmployeeMappingPanel.tsx` (Step 4)
4. `src/components/ProjectAssignmentsPanel.tsx` (Step 4)
5. `tests/tenant-isolation.test.mjs` (Step 1)
6. `tests/field-p2b-step3.test.mjs` (Step 3)
7. `tests/field-p2b-step4.test.mjs` (Step 4)
8. `docs/Phase_2B_Step_1_Tenant_Isolation_Report.md`
9. `docs/Phase_2B_Step_2_Migration_011_Report.md`
10. `docs/Phase_2B_Step_3_Backend_Authorization_Report.md`
11. `docs/Phase_2B_Step_4_Audit_Report.md`
12. `docs/Phase_2B_Step_4_Web_Admin_Report.md`
13. `docs/Laporan_Development_SiDANDI_Lengkap.pdf` *(protected)*
14. `docs/Phase_2A_Consolidated_Report.md` *(protected)*

---

## 2. Database Verification (Supabase Development — Live Read-Only)

| Objek Database | Hasil Verifikasi Aktual |
|---|---|
| Host Target | `aws-1-ap-northeast-1.pooler.supabase.com` (Supabase Dev ONLY) |
| Migrations Tercatat | `11` (`001_phase1.sql` s/d `011_field_assignment_role.sql`) |
| `accounts.employee_id` + `accounts_employee_id_uidx` | `ACCOUNTS_EMP_UIDX_EXISTS: true` |
| `project_assignments.field_role` | `varchar(32) NOT NULL DEFAULT 'tenaga_ahli'` |
| `project_assignments_field_role_chk` | `CHECK (field_role IN ('supervisor_engineer', 'operator_komputer', 'tenaga_ahli'))` |
| `project_assignments_proj_field_role_idx` | `btree (project_id, field_role) WHERE (status = 'active')` |
| 7 Tabel Field (`project_assignments`, `field_media`, `attendances`, `timesheets`, `timesheet_entries`, `approvals`, `sync_logs`) | Seluruhnya ada, masing-masing `0` baris (bersih tanpa sisa data uji) |
| Row-Level Security (RLS) | `RLS_ALL_TRUE: true` pada seluruh 7 tabel Field |
| Grants `anon` & `authenticated` | `ANON_AUTH_GRANTS_COUNT: 0`, `ROLE_ACCESS_DENIED: 14/14 PASS_42501` |
| Core Row Counts | `companies: 2`, `accounts: 5`, `account_companies: 10`, `employees: 3`, `projects: 5` |
| Akun Development | `dev`, `admin`, `user`, `mobile`, `penguji` (seluruhnya `employeeId=null`, membership NKP+PHL utuh) |

---

## 3. Gate 0 Verdict

**PASS — Baseline konsisten, tidak ada ketidaksesuaian mendasar, siap melanjutkan ke Gate 1.**
