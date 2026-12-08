# SiDANDI Active Gate & Blueprint Pointer

> **Single Source of Truth untuk sesi multi-agent dinamis.**
> Setiap sesi wajib membaca file ini terlebih dahulu sebelum menyusun rencana, menulis kode, atau mereview perubahan.

```yaml
active_phase: "Phase 4 / Gate 4.1"
active_blueprint: "docs/MAIN_SECURITY_HARDENING_BLUEPRINT.md"
blueprint_status: "APPROVED BY OWNER (OOD-4.1-1..5 LOCKED)"
implementation_authorization: "BELUM DIOTORISASI untuk Gate 4.1D Live-DB E2E & Gate 3.2F (keduanya BLOCKED oleh OOD-3.2-5 Sub-Keputusan 2)"

completed_subgates:
  - "Gate 3.2A (PASS — server/attendanceContract.mjs, tests/attendance-contract.test.mjs)"
  - "Gate 3.2B (PASS — server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-recording.test.mjs)"
  - "Gate 3.2C (PASS — server/attendanceContract.mjs, server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-contract.test.mjs, tests/attendance-workflow.test.mjs)"
  - "Gate 3.2D (PASS — server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-dashboard.test.mjs)"
  - "Gate 3.2E (PASS — tests/helpers/e2eDbGuard.mjs, tests/e2e-guard.test.mjs, package.json)"
  - "Gate 4.1A (PASS — server/tenantIsolation.mjs, server/security.mjs, tests/multitenant.negative.test.mjs, tests/security-hardening-unit.test.mjs)"
  - "Gate 4.1B (PASS — db/014_main_provenance_hardening.sql, server/tenantIsolation.mjs, server/routes/fieldAttendance.mjs, preview-server.mjs, tests/*)"
  - "Gate 4.1C (PASS — preview-server.mjs, server/security.mjs, server/dashboard.mjs, server/dev/securityCenter.mjs, server/routes/{auth,archive,employees,projects,masterData}.mjs, tests/main-hardening.test.mjs)"
  - "Gate 4.1D Non-Live (PASS — db/013_approvals_append_only.sql, tests/field-schema.test.mjs MA-11, docs/MAIN_SECURITY_HARDENING_BLUEPRINT.md)"
  - "P1 Field Hardening (PASS — server/fieldLogic.mjs, server/routes/field.mjs, tests/field-api.test.mjs)"

next_subgate: "Gate 4.1D Live-DB E2E & Gate 3.2F (BLOCKED — menunggu dedicated PostgreSQL test DB / OOD-3.2-5 Sub-Keputusan 2)"

completed_blueprints:
  - "docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md (Gate 3.2A–3.2E PASS; Gate 3.2F BLOCKED by OOD-3.2-5)"

open_owner_decisions:
  - id: "OOD-3.2-3"
    status: "LOCKED — Opsi B (Trigger DB 013 terverifikasi aktif di Supabase DEVELOPMENT 2026-12-08; pemisahan least-privilege DB role dijadwalkan saat setup Production Jan 2027)"
    blocker_for: "Setup Production Jan 2027 (least-privilege role)"
    topic: "Migration 013 trigger DB append-only pada approvals & least-privilege DB role"
  - id: "OOD-3.2-4"
    status: "APPLIED & VERIFIED ON DEVELOPMENT (2026-12-08 — Migration 014 diterapkan & terverifikasi read-only: penguji=verified_explicit, dev=auto_expanded, mobile/user1=unverified_historical, system admin/user dihapus)"
    blocker_for: "RESOLVED untuk DEVELOPMENT (menunggu OOD-3.2-5 Sub-2 untuk E2E terisolasi)"
    topic: "Provenance account_companies, hapus akun system admin/user, pertahankan dev, promosikan penguji ke verified_explicit"
  - id: "OOD-3.2-5"
    status: "OPEN — Sub-Keputusan 1 LOCKED (Gate 3.2E); Sub-Keputusan 2 = Opsi 3 (E2E live-DB ditunda sampai dedicated test DB disiapkan)"
    blocker_for: "Gate 3.2F & Gate 4.1D Live-DB E2E (BLOCKED)"
    topic: "Provisioning dedicated isolated PostgreSQL test database (TEST_DATABASE_URL, allowlist, marker table); pemisahan non-live harness di package.json selesai pada Gate 3.2E"

locked_owner_decisions_ref: "docs/MAIN_SECURITY_HARDENING_BLUEPRINT.md#7-register-of-owner-decisions-ood-41-15--locked"
```

## Ringkasan Keputusan Owner Terkunci (`LOCKED`) pada Gate 3.2

1. **`OOD-3.2-2` Option A (`LOCKED`):** Koreksi hanya pada `clientTimestamp` dan `sourceReference`; pergeseran tanggal (`check_in` `work_date` atau tanggal lokal `check_out`) ditolak `422 WORK_DATE_CHANGE_NOT_ALLOWED`; identity & cross-date correction di luar scope Gate 3.2.
2. **Offline Attendance Review (`LOCKED`):** Supervisor proyek OOD-3 BOTH saja (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY` untuk Admin/HR).
3. **Dashboard Supervisor/Operator Scope (`LOCKED`):** Otoritas berasal dari active `project_assignments` terikat `(project_id, company_id)` tanpa syarat tambahan `account_companies`.
4. **Correction Concurrency (`LOCKED`):** Lock target + paired record dalam 1 transaksi dengan urutan deterministik `check_in` -> `check_out`, post-lock re-read/revalidation, dan atomic rollback.
5. **Dual Self-Approval Guard (`LOCKED`):** Berlaku pada `review` (termasuk aktor `data_correction` siklus `review_reopen` aktif), tidak memblokir `review_reopen`, dan berlaku pada `/traditional` (`targetEmployeeId === caller.employeeId`).
6. **`OOD-3.2-1` Option A (`LOCKED`):** Review `operator_proposal` (`pending`) hanya boleh dilakukan oleh Supervisor proyek terkait (`OOD-3 BOTH`); Admin/HR tanpa assignment Supervisor ditolak `403 FORBIDDEN`.
7. **`OOD-3.2-5` Sub-Keputusan 1 (`LOCKED`):** `package.json` `scripts.test` menggunakan daftar eksplisit 22 file non-live saja (tanpa wildcard glob dan mengeluarkan 5 file live-DB), sedangkan `test:e2e` dan `test:live:legacy` dipisahkan ke script tersendiri.

## Ringkasan Keputusan Owner Terkunci (`LOCKED`) pada Gate 4.1 (`MAIN_SECURITY_HARDENING_BLUEPRINT.md`)

1. **`OOD-4.1-1` Opsi A (`LOCKED`):** Hapus seluruh bypass data bisnis global `dev`, pisahkan `requireSystemDevRole` vs `requireTenantRole`.
2. **`OOD-4.1-2` (`LOCKED` — Rencana Eksekusi Gate 4.1B):** Pertahankan akun `dev` (`auto_expanded`), hapus akun bawaan sistem `admin` & `user` (`created_by = 'system'`) dan hentikan auto-seeding `admin`/`user`, promosikan `penguji` (`nkp`, `phl`, `user`) ke `verified_explicit`, dan biarkan `mobile` & `user1` sebagai `unverified_historical`.
3. **`OOD-4.1-3` Opsi A (`LOCKED`):** `X-Company-Id` tidak sah ditolak eksplisit `403 TENANT_ACCESS_DENIED`.
4. **`OOD-4.1-4` Opsi A (`LOCKED`):** `GET /api/diag` dibatasi ke `requireSystemDevRole` + sanitasi error code.
5. **`OOD-4.1-5` Opsi A (`LOCKED`):** `!dbPool` produksi always fail-closed (`[]`); suite integrasi non-DB memakai fixture membership eksplisit khusus `isVerifiedDevelopment === true`.

## Batasan Testing Non-Live (`MANDATORY`)

- **DILARANG** menjalankan `npm run test:e2e`, `npm run test:live:legacy`, `tests/field-live-pg.test.mjs`, `tests/tenant-isolation.test.mjs`, atau `tests/field-p2b-step3/4/5.test.mjs` selama `.env` / `DATABASE_URL` DEVELOPMENT aktif.
- Daftar file test non-live resmi yang boleh dijalankan langsung:
  `node --test tests/attendance-contract.test.mjs tests/attendance-recording.test.mjs tests/attendance-workflow.test.mjs tests/attendance-dashboard.test.mjs tests/e2e-guard.test.mjs tests/security-hardening-unit.test.mjs tests/main-hardening.test.mjs tests/field-schema.test.mjs tests/field-api.test.mjs tests/multitenant.negative.test.mjs` *(ditambah file unit/mock baru yang diotorisasi pada sub-gate berikutnya)*.
