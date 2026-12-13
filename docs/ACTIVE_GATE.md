# SiDANDI Active Gate & Blueprint Pointer

> **Single Source of Truth untuk sesi multi-agent dinamis.**
> Setiap sesi wajib membaca file ini terlebih dahulu sebelum menyusun rencana, menulis kode, atau mereview perubahan.

```yaml
active_phase: "Enterprise Audit Remediation Complete / Gate AUDIT-1..6"
active_blueprint: "docs/MAIN_SECURITY_HARDENING_BLUEPRINT.md"
blueprint_status: "APPROVED BY OWNER (OOD-4.1-1..5, OOD-AUD-* & OOD-AUDIT-* LOCKED)"
implementation_authorization: "Gate AUD-1..5B & Gate AUDIT-1..6 PASS non-live; Gate 4.1D Live-DB E2E & Gate 3.2F tetap BLOCKED oleh OOD-3.2-5 Sub-Keputusan 2"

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
  - "Gate AUD-1 (PASS — render.yaml, DEPLOY-RENDER.md, server/routes/{field,employeeDocs,employees,templates,auth,archive}.mjs, server/security.mjs, package.json, tests/gate-aud1-security.test.mjs)"
  - "Gate AUD-2 (PASS — SiDANDI-Field UX scroll, >=44px touch targets, OfflineQueueFallbackPanel, sw.js model cache, logout isolation, idempotency retry)"
  - "Gate AUD-3 (PASS — streaming /api/archive, OOXML/ZIP-bomb guard, AbortController AI timeouts, R2 retry & compensating delete, .doc queue, rate limiter, keepAliveTimeout, tests/gate-aud3-infra.test.mjs)"
  - "Gate AUD-4A (PASS — scope=2fa_setup_only, Hybrid OOD-TENANT-STORAGE R2 prefix, db/018_gate_aud4a_security_audit.sql, correlationId & data_plane_audit_logs, CSRF /field/auth/logout, tests/gate-aud4a-security.test.mjs)"
  - "Gate AUD-4B (PASS — SiDANDI-Field cross-tab offline lock, pre-flight token refresh, MIME/magic-bytes JPEG/WebP, X-Company-Id, 2FA setup gate, Strict CSP, FE-4 Admin/HR UI)"
  - "Gate AUD-5A (SiDANDI — hapus server-store.mjs, server/csp.mjs, server/totp.mjs, 0 ESLint warnings, db/019_ddl_parity_and_deprecation.sql, OOD-DB-DDL-DEPRECATION, OOD-ADMIN-CSP, Dockerfile/.dockerignore REL-M2, blueprint sync, tests/gate-aud5a.test.mjs)"
  - "Gate AUDIT-1 (PASS — fresh-DB bootstrapCoreTables + db/020_schema_reconciliation.sql, sessions.access_expires_at, OOD-FIELD-TENANT-HEADER-SCOPE, refresh cookie pasca-2FA, Web Admin TwoFaSetupGate, self-hosted Tesseract langPath, Field AdminHrPage attendanceBreakdown & data_correction)"
  - "Gate AUDIT-2 (PASS — SiDANDI Monitor contract parity: default activeCompanyId=null, Setup2faScreen, per-tenant cache wipe & .pdf MIME fix, ApiError.code + 429 Retry-After, HTTPS pinning, streaming File.downloadFileAsync + ETag)"
  - "Gate AUDIT-3 (PASS — isolasi /api/ai/usage & /api/ai/chat, OOD-SHARED-ENTITY-GOV proyek shared, OOD-PII-RBAC-AUDIT employeeDocs & WA masking, async scrypt + per-IP login rate-limit, PG pool max=10 + statement_timeout, immutable R2 keys & sidandi-lo-profile protection, tests/gate-audit3-backend.test.mjs)"
  - "Gate AUDIT-4 (PASS — SiDANDI-Field IndexedDB v3 per-username fail-closed, offline check_in->check_out, batch chunking >50 + lease heartbeat, exclude face-api from SW precache, lightweight liveness detector, 5-tab mobile nav + hub Kelola, WCAG AA outdoor contrast, tsconfig.test.json, tests/gate-audit4-field.test.ts)"
  - "Gate AUDIT-5 (PASS — Web Admin shared-PC localStorage hygiene, mobile >=44px touch targets, Dashboard retry CTA & DEV-only Timesheet, blob URL revoke & LRU visitedPages, theme sync, Monitor FlatList + WCAG AA + per-username deviceToken + 2FA modal cleanup, tests/gate-audit5-web.test.ts)"
  - "Gate AUDIT-6 (PASS — backend state-machine guards loans/elevations/bulk-import/timesheets ORDER BY FOR UPDATE, server/apiResponse.mjs, optional pagination employees/projects, masterData validation & unit tests, ApiHttpError di httpClient.ts, hapus orphan files 3 repo, blueprint & doc sync, tests/gate-audit6-sustainability.test.mjs)"

next_subgate: "Gate 4.1D Live-DB E2E (BLOCKED — menunggu dedicated PostgreSQL test DB / OOD-3.2-5 Sub-Keputusan 2)"
```

## Keputusan Owner Audit Gate AUD-1..AUD-5A (`LOCKED`)

- **`OOD-ARCHIVE-STREAM = Option A` (`LOCKED`):** Streaming/binary upload & download R2 pada `/api/archive` dengan metadata header.
- **`OOD-RATE-LIMIT = Option A` (`LOCKED`):** Token-bucket rate limiter in-memory bounded per-route + header `Retry-After` (`server/rateLimiter.mjs`).
- **`OOD-AUTH-2FA-SETUP = Option A` (`LOCKED`):** Token terbatas `scope=2fa_setup_only` hanya diizinkan mengakses `/api/profile/2fa/setup`, `/api/profile/2fa/verify`, dan logout; rute lain ditolak `403 TWO_FA_SETUP_REQUIRED`.
- **`OOD-TENANT-STORAGE = Hybrid Option A` (`LOCKED`):** Prefix R2 `templates/<companyId>/...` dan `TTD/<companyId>/...`; user 1 perusahaan dibatasi pada prefix perusahaannya, sedangkan anggota resmi multi-perusahaan dapat mengakses keduanya.
- **`OOD-DB-DDL-DEPRECATION = Option A` (`LOCKED`):** Seluruh DDL dikelola via `db/001..019.sql` (`npm run db:migrate`); `preview-server.mjs` menonaktifkan `ensure*Table()` saat boot (`RUNTIME_DDL_BOOT_ENABLED = false`).
- **`OOD-ADMIN-CSP = Option A` (`LOCKED`):** Web Admin menghapus `'unsafe-inline'` dari `script-src` dan membatasi `connect-src` ke allowlist eksplisit (`server/csp.mjs`), mendukung `SIDANDI_CSP_CONNECT_EXTRA`.
- **`OOD-FIELD-SCROLL-MODEL = Option A` (`LOCKED`):** Halaman multi-card scroll vertikal standar; layout `100dvh` khusus `CheckInPage`.
- **`OOD-FIELD-OFFLINE-SYNC = Option B` (`LOCKED`):** Sync manual saja dengan koordinasi `navigator.locks` + `BroadcastChannel` lintas-tab.
- **`OOD-FIELD-TENANT-HEADER = LOCKED`:** Header `X-Company-Id` dikirim konsisten untuk rute Field tenant-scoped termasuk `FE-4`.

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
