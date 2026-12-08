# SiDANDI Active Gate & Blueprint Pointer

> **Single Source of Truth untuk sesi multi-agent dinamis.**
> Setiap sesi wajib membaca file ini terlebih dahulu sebelum menyusun rencana, menulis kode, atau mereview perubahan.

```yaml
active_phase: "Phase 3+ / Gate 3.2"
active_blueprint: "docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md"
blueprint_status: "ACTIVE (Final Reconciliation D — Hardening Anti-Celah Fatal)"
implementation_authorization: "BELUM DIOTORISASI untuk Gate 3.2F (BLOCKED — menunggu dedicated isolated PostgreSQL test DB)"

completed_subgates:
  - "Gate 3.2A (PASS — server/attendanceContract.mjs, tests/attendance-contract.test.mjs)"
  - "Gate 3.2B (PASS — server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-recording.test.mjs)"
  - "Gate 3.2C (PASS — server/attendanceContract.mjs, server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-contract.test.mjs, tests/attendance-workflow.test.mjs)"
  - "Gate 3.2D (PASS — server/routes/fieldAttendance.mjs, server/routes/field.mjs, tests/attendance-dashboard.test.mjs)"
  - "Gate 3.2E (PASS — tests/helpers/e2eDbGuard.mjs, tests/e2e-guard.test.mjs, package.json)"

next_subgate: "Gate 3.2F"

completed_blueprints: []
# Diisi otomatis saat seluruh sub-gate Gate 3.2 selesai sebagai referensi kontrak terkunci fase berikutnya.

open_owner_decisions:
  - id: "OOD-3.2-3"
    status: "OPEN"
    blocker_for: "Pasca-Gate 3.2 / Pra-Production"
    topic: "Migration 013 trigger DB append-only pada approvals & least-privilege DB role"
  - id: "OOD-3.2-4"
    status: "OPEN"
    blocker_for: "Pra-Production & Gate 3.2F Admin/HR"
    topic: "Provenance account_companies, rekonsiliasi historical membership, & hardening dev bypass lintas modul"
  - id: "OOD-3.2-5"
    status: "OPEN (Sub-Keputusan 1 LOCKED / selesai di Gate 3.2E; Sub-Keputusan 2 OPEN)"
    blocker_for: "Gate 3.2F (E2E Live-DB BLOCKED)"
    topic: "Provisioning dedicated isolated PostgreSQL test database (TEST_DATABASE_URL, allowlist, marker table); pemisahan non-live harness di package.json selesai pada Gate 3.2E"

locked_owner_decisions_ref: "docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md#keputusan-owner-yang-tetap-terkunci-locked"
```

## Ringkasan Keputusan Owner Terkunci (`LOCKED`) pada Gate 3.2

1. **`OOD-3.2-2` Option A (`LOCKED`):** Koreksi hanya pada `clientTimestamp` dan `sourceReference`; pergeseran tanggal (`check_in` `work_date` atau tanggal lokal `check_out`) ditolak `422 WORK_DATE_CHANGE_NOT_ALLOWED`; identity & cross-date correction di luar scope Gate 3.2.
2. **Offline Attendance Review (`LOCKED`):** Supervisor proyek OOD-3 BOTH saja (`403 OFFLINE_REVIEW_SUPERVISOR_ONLY` untuk Admin/HR).
3. **Dashboard Supervisor/Operator Scope (`LOCKED`):** Otoritas berasal dari active `project_assignments` terikat `(project_id, company_id)` tanpa syarat tambahan `account_companies`.
4. **Correction Concurrency (`LOCKED`):** Lock target + paired record dalam 1 transaksi dengan urutan deterministik `check_in` -> `check_out`, post-lock re-read/revalidation, dan atomic rollback.
5. **Dual Self-Approval Guard (`LOCKED`):** Berlaku pada `review` (termasuk aktor `data_correction` siklus `review_reopen` aktif), tidak memblokir `review_reopen`, dan berlaku pada `/traditional` (`targetEmployeeId === caller.employeeId`).
6. **`OOD-3.2-1` Option A (`LOCKED`):** Review `operator_proposal` (`pending`) hanya boleh dilakukan oleh Supervisor proyek terkait (`OOD-3 BOTH`); Admin/HR tanpa assignment Supervisor ditolak `403 FORBIDDEN`.
7. **`OOD-3.2-5` Sub-Keputusan 1 (`LOCKED`):** `package.json` `scripts.test` menggunakan daftar eksplisit 22 file non-live saja (tanpa wildcard glob dan mengeluarkan 5 file live-DB), sedangkan `test:e2e` dan `test:live:legacy` dipisahkan ke script tersendiri.

## Batasan Testing Non-Live (`MANDATORY`)

- **DILARANG** menjalankan `npm run test:e2e`, `npm run test:live:legacy`, `tests/field-live-pg.test.mjs`, `tests/tenant-isolation.test.mjs`, atau `tests/field-p2b-step3/4/5.test.mjs` selama `.env` / `DATABASE_URL` DEVELOPMENT aktif.
- Daftar file test non-live resmi yang boleh dijalankan langsung:
  `node --test tests/attendance-contract.test.mjs tests/attendance-recording.test.mjs tests/attendance-workflow.test.mjs tests/attendance-dashboard.test.mjs tests/e2e-guard.test.mjs tests/field-schema.test.mjs tests/field-api.test.mjs tests/multitenant.negative.test.mjs` *(ditambah file unit/mock baru yang diotorisasi pada sub-gate berikutnya)*.
