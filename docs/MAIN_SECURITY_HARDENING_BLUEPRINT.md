# SiDANDI Main — Security & Tenant Isolation Hardening Blueprint (Gate 4.1 Draft)
## Penutupan Temuan `/main-audit` & Penyelesaian Blocker `OOD-3.2-4`

---

## Document Control & Classification Legend

| Field | Value |
|---|---|
| **Document Path** | `docs/MAIN_SECURITY_HARDENING_BLUEPRINT.md` |
| **Phase / Gate** | Phase 4 / Gate 4.1 — Main Backend Security & Tenant Isolation Hardening |
| **Authoring Mode** | `APPROVED BY OWNER — Decision-Locked Blueprint` |
| **Implementation Authorization** | **`BELUM DIOTORISASI untuk Gate 4.1A–4.1D`** *(Blueprint & `OOD-4.1-1..5` sudah `LOCKED`; jalankan `/gate-cycle Gate 4.1A` untuk mengotorisasi sub-gate pertama)* |
| **Baseline Locked Contracts** | `docs/ACTIVE_GATE.md` (Gate 3.2A–3.2E `PASS`), `docs/GATE_3_2_BACKEND_ATTENDANCE_BLUEPRINT.md` (Final Reconciliation D) |
| **Audit Scope Inspected (`VERIFIED`)** | `preview-server.mjs` (2.632 baris), `server/tenantIsolation.mjs` (162 baris), `server/security.mjs` (147 baris), `db/005_multi_company.sql`, `server/routes/auth.mjs:295-420`, `server/routes/archive.mjs:430-455`, `server/dev/securityCenter.mjs:1-35`, `server/dashboard.mjs:25-45`, `tests/multitenant.negative.test.mjs`, `tests/server.qa.test.mjs`, `tests/dashboard.test.mjs` |
| **Remaining Caller & Runtime Scope** | Modul route lain di `server/routes/*`, `server/dev/*`, dan policy/role PostgreSQL live (`NOT VERIFIED`) |
| **Revision Timestamp** | `2026-12-08 20:30 +07:00` (Initial Draft) · `2026-12-08 20:40 +07:00` (Reconciliation 1 — QA `READY FOR OWNER SIGN-OFF`) · `2026-12-08 20:45 +07:00` (**Owner Sign-Off — `OOD-4.1-1..5` `LOCKED`**) |

### Status Tag Legend

- **`VERIFIED`** — Terbukti langsung dari baris source code, schema, atau test yang diinspeksi pada repository.
- **`RECOMMENDED`** — Rancangan teknis usulan untuk Gate 4.1, **belum diimplementasikan**.
- **`NOT VERIFIED`** — Berada di luar file/baris yang diaudit (mis. route modul lain atau role/policy live DB) sehingga belum dapat diklaim.
- **`BLOCKED`** — Tidak dapat dilanjutkan atau dijalankan sampai prasyarat teknis (mis. isolated test DB / `OOD-3.2-3` / `OOD-3.2-5`) atau otorisasi Owner terpenuhi.
- **`LOCKED`** — Keputusan arsitektur Owner dari Gate 3.2 yang wajib dipertahankan (`OOD-3.2-1` Opsi A, `OOD-3.2-2` Opsi A, `OOD-3.2-5` Sub-Keputusan 1, fail-closed two-key env & provenance).
- **`OPEN`** (`OPEN OWNER DECISION`) — Keputusan desain/operasional yang wajib dikunci Owner sebelum implementasi sub-gate terkait diotorisasi.

---

## 1. Executive Summary & Kontrak Terkunci (`LOCKED`)

Blueprint ini merupakan rancangan perbaikan atas hasil `/main-audit` terhadap [preview-server.mjs](file:///D:/DANDI2/SiDANDI/preview-server.mjs), [server/tenantIsolation.mjs](file:///D:/DANDI2/SiDANDI/server/tenantIsolation.mjs), dan [server/security.mjs](file:///D:/DANDI2/SiDANDI/server/security.mjs), sekaligus menutup blocker **`OOD-3.2-4`** pada [docs/ACTIVE_GATE.md](file:///D:/DANDI2/SiDANDI/docs/ACTIVE_GATE.md).

### Invarian Terkunci yang Wajib Dipertahankan (`LOCKED`)

1. **Two-Key Strict Environment Contract (`resolveVerifiedRuntimeEnvironment`, `server/attendanceContract.mjs:158-210`):**
   - Hanya kombinasi konsisten `SIDANDI_ENV` + `NODE_ENV` bernilai `'development'` (`isVerifiedDevelopment: true`) atau `'production'` (`isProduction: true`) yang diakui; selain itu berstatus `'unknown'` dengan **`failClosed: true`**.
   - **Aturan Wajib:** Segala penegakan keamanan di runtime (enkripsi at-rest, larangan fallback keanggotaan, proteksi header proxy) wajib berjalan ketat whenever `env.isProduction || env.failClosed` (yakni **`!env.isVerifiedDevelopment`**), sehingga deployment seperti Render yang tidak menyetel `SIDANDI_ENV` tidak pernah mengalami *fail-open* ke mode development (`LOCKED`).
2. **Provenance-Verified Membership (`deriveAttendanceTenantScope`):** Baris `account_companies` historis tanpa provenance eksplisit (`unverified_historical` / `auto_expanded`) tidak memberikan otoritas admin/tenant sampai direkonsiliasi ke `verified_explicit`, dan JIT elevation tidak memperbaiki base membership tak terverifikasi (`LOCKED`).
3. **Zero Implicit Global `dev` Expansion on Business Data:** Akun `dev` tidak boleh memperoleh `CROSS JOIN` otomatis atau *silent tenant mutation bypass* (`LOCKED`).
4. **Non-Live Test Harness Isolation (`package.json:10-12`, Gate 3.2E):** `npm test` hanya menjalankan daftar eksplisit 22 suite non-live (`T-34`), tanpa live-DB test (`LOCKED`).

---

## 2. Peta Temuan `/main-audit` (`VERIFIED` & `NOT VERIFIED`)

| ID | Risk | Temuan | Bukti Lokasi (`VERIFIED` / `NOT VERIFIED`) |
|---|---|---|---|
| **MA-01** | `CRITICAL` | Global `dev` `CROSS JOIN` saat boot, ekspansi dinamis di `resolveEffectiveMembershipRows`, bypass `requireRole` (`preview-server.mjs:1354`), serta unconditional `return true` di `computeEffectiveCompanyRole`, `canMutateCompanyProject`, `canMutateCompanyEmployee`, `canResolveKsoLoanAction`. *(Catatan caller `VERIFIED`: `server/routes/auth.mjs:299, 373, 406` memakai `requireRole(req, res, ['dev'])` untuk rute sistem non-tenant.)* | `VERIFIED`: `server/tenantIsolation.mjs:38-44, 117-130`; `preview-server.mjs:1354`; `server/security.mjs:65-67, 101, 110, 120`; `server/routes/auth.mjs:299, 373, 406` |
| **MA-02** | `CRITICAL` | `GET /api/users/online` memanggil `listAccounts()` (query global `accounts` tanpa filter `account_companies`/`company_id`) dan `ONLINE_USERS` global bagi sembarang `admin` perusahaan atau JIT Admin. | `VERIFIED`: `preview-server.mjs:898-931, 2413-2471` |
| **MA-03** | `CRITICAL` | (a) File mode (`!dbPool`) melewati `resolveEffectiveMembershipRows` dan memberi semua user akses penuh `DEFAULT_COMPANIES`. (b) `isValidScopedR2Key` pada prefix `Archive/` hanya memeriksa `allowedCompanyIds` bila segmen pertama `'nkp'`/`'phl'`, lalu `return true` untuk segmen lain; caller `server/routes/archive.mjs:441-445` juga mengirim `null` untuk `isAuthor`. | `VERIFIED`: `preview-server.mjs:132-141`; `server/security.mjs:133-147`; `server/routes/archive.mjs:441-445` |
| **MA-04** | `HIGH` | (a) `resolveEffectiveMembershipRows` memakai `process.env.NODE_ENV \|\| 'development'` + `SIDANDI_ALLOW_EMPTY_MEMBERSHIP_FALLBACK`. (b) `encryptSecretAtRest` mengembalikan `plaintext` diam-diam saat key enkripsi kosong; boot hanya mencetak `console.warn`. | `VERIFIED`: `server/tenantIsolation.mjs:113-114, 137-145`; `server/security.mjs:21-25`; `preview-server.mjs:2584-2591` |
| **MA-05** | `HIGH` | `rotateFieldRefreshSession` melakukan read → delete → `createFieldSession` tanpa transaksi / `FOR UPDATE` (TOCTOU race); `resolveIdentity` meloloskan sesi cache memori ketika revalidasi DB error. `verifyTotpCode` tidak mencatat step terpakai (no replay guard; kolom DB belum ada). | `VERIFIED`: `preview-server.mjs:337-347, 1157-1223, 1312-1315` |
| **MA-06** | `HIGH` | `canResolveKsoLoanAction` tidak memeriksa self-approval (`requestedBy !== actorUsername`). | `VERIFIED`: `server/security.mjs:119-126`; caller `server/routes/employees.mjs` = `NOT VERIFIED` |
| **MA-07** | `HIGH` | `selectActiveCompanyMembership` diam-diam mengganti `X-Company-Id` tidak sah ke `list[0]` alih-alih menolak `403`; DB error pada `account_companies` ditelan menjadi `rows = []`. | `VERIFIED`: `server/security.mjs:81-86`; `preview-server.mjs:144-156, 202-223` |
| **MA-08** | `MEDIUM` | `revokeSessionByPrefix` menjalankan `LIKE $1` (`${cleanPrefix}%`) tanpa validasi panjang minimum atau karakter wildcard `%`/`_`, sedangkan caller `server/dev/securityCenter.mjs:15` memakai `SESSION_REF_RE = /^[a-f0-9]{8,16}$/i` dan preview memotong 12 karakter. | `VERIFIED`: `preview-server.mjs:1968-1994`; `server/dev/securityCenter.mjs:15` |
| **MA-09** | `MEDIUM` | `POST /api/activity-logs` melakukan spread `...body` sebelum override field server, dan `appendServerActivityLog` memaksa `companyId` kosong/null menjadi `'nkp'`. Skema `activity_logs.company_id` terkonfirmasi `text not null default 'nkp'` pada `db/005_multi_company.sql:46-47` & `server/tenantIsolation.mjs:57-58`, dan `server/dashboard.mjs:31,35` men-default-kan `null` ke `'nkp'`. | `VERIFIED`: `preview-server.mjs:1485-1509, 2334-2366`; `db/005_multi_company.sql:46-47`; `server/tenantIsolation.mjs:57-58`; `server/dashboard.mjs:31,35` |
| **MA-10** | `MEDIUM` | `GET /api/diag` mengembalikan raw `e?.message` DB/R2 kepada non-dev `admin`; `isSecureRequest` mempercayai header `x-forwarded-proto` meski `TRUST_PROXY !== '1'`. | `VERIFIED`: `preview-server.mjs:998-1003, 2287-2316` |
| **MA-11** | `HIGH` *(Surface)* | Tabel-tabel mengaktifkan `ENABLE ROW LEVEL SECURITY`, tetapi definisi policy dan role koneksi DB aktual berada di luar file target. | `NOT VERIFIED` (`server/tenantIsolation.mjs:95-98` vs live DB roles/policies) |

---

## 3. Target Hardening Architecture (`RECOMMENDED`)

### 3.1 Provenance `account_companies`, DDL Compatibility & Penghapusan Ekspansi `dev` (`OOD-3.2-4` / MA-01, MA-09)

1. **Migration Non-Destruktif (`db/014_main_provenance_hardening.sql`):**
   - **Independensi dari Migration `013` (`OOD-3.2-3`):** Karena `db/migrate.mjs:21-27` (`VERIFIED`) mengurutkan file `*.sql` secara leksikografis, Migration `014` **dilarang bergantung secara DDL pada Migration `013`** (yang mencadangkan trigger append-only `approvals` & role DB pada `OOD-3.2-3`), agar aman dieksekusi baik sebelum maupun sesudah `013` tanpa konflik urutan.
   - **Kolom Provenance pada `account_companies`:** Tambahkan `provenance_status text not null default 'unverified_historical' check (provenance_status in ('verified_explicit', 'unverified_historical', 'auto_expanded'))`, `provenance_verified_by text`, dan `provenance_verified_at timestamptz` secara idempotent. Backfill baris existing `'dev'` hasil cross-join atau historis sesuai `OOD-4.1-2` **tanpa `DELETE` destruktif**. Index: `account_companies_prov_idx (username, provenance_status)`.
   - **DDL `activity_logs.company_id` (mencegah crash `23502` pada `MA-09`):** Pada Migration `014` dan `server/tenantIsolation.mjs:57-58` (boot DDL), hilangkan ketergantungan paksa ke `'nkp'`: ubah `activity_logs.company_id` untuk mengizinkan nilai `'system'` sebagai tenant audit sistem (tetap `NOT NULL DEFAULT 'system'` atau `DROP NOT NULL` dengan penyesuaian `sanitizeDashboardActivity` di `server/dashboard.mjs:31,35` & `server/dev/securityCenter.mjs` agar log sistem tidak masuk tenant `'nkp'`). Memakai `'system'` (atau `NULL` dengan `DROP NOT NULL` + pembersihan boot DDL `:57-58`) mencegah PostgreSQL error `23502` (`NOT NULL` violation) pada `POST /api/activity-logs/clear` maupun user fail-closed.
   - **DDL `user_2fa.last_used_totp_step`:** Tambahkan `alter table if exists user_2fa add column if not exists last_used_totp_step bigint` secara non-destruktif agar proteksi TOTP anti-replay memiliki dukungan kolom sebelum kode server menggunakannya.
2. **Penghapusan Boot-Time `CROSS JOIN` & Ekspansi Dinamis (`server/tenantIsolation.mjs`):**
   - Hapus blok `insert into account_companies ... cross join companies ... where lower(a.role) = 'dev'` (`:38-44`).
   - Pada `resolveEffectiveMembershipRows`:
     - Hapus blok `if (isDev)` (`:121-130`) yang melakukan auto-expansion ke seluruh `activeCompanies`.
     - Gantikan `process.env.NODE_ENV || 'development'` (`:113`) dan `!isProduction && allowDevFallback` (`:137-145`) dengan `resolveVerifiedRuntimeEnvironment(env)` (`server/attendanceContract.mjs:158`): fallback hanya diizinkan **apabila** `env.isVerifiedDevelopment === true && allowDevFallback === true` (selain itu—termasuk `'production'` dan `'unknown'` / `failClosed: true`—selalu `[]`).
3. **Menghubungkan `resolveAttendanceTenantScope` ke Provenance (`OOD-3.2-4` Closure):**
   - Setelah Migration 014 diterapkan, `resolveAttendanceTenantScope` (`server/routes/fieldAttendance.mjs`) memilih `ac.provenance_status` langsung dari `account_companies`, sehingga Admin/HR `verified_explicit` aktif otomatis sedangkan row `unverified_historical`/`auto_expanded` tetap fail-closed.
4. **Pemisahan `requireRole` Tenant vs Sistem (Anti Lockout Rute `dev` — `MA-01`):**
   - Untuk mencegah *lockout* rute sistem yang memanggil `requireRole(req, res, ['dev'])` (`server/routes/auth.mjs:299, 373, 406`: `/api/auth/policies`, `/api/auth/users/:username/reset-2fa`, `/api/auth/company-access`) ketika bypass `'dev'` dihapus dari `computeEffectiveCompanyRole`:
     - Pisahkan menjadi `requireSystemDevRole(req, res, message)` (memeriksa `identity.role === 'dev'` murni untuk rute infrastruktur/sistem tanpa tenant) dan `requireTenantRole(req, res, roles, message)` (selalu mengeksekusi `resolveRequestCompanyContext` tanpa shortcut `identity.role === 'dev'`).
   - Hapus shortcut `if (String(globalRole).toLowerCase() === 'dev') return true` pada `computeEffectiveCompanyRole`, `canMutateCompanyProject`, `canMutateCompanyEmployee`, dan `canResolveKsoLoanAction` (`server/security.mjs:65-67, 101, 110, 120`), kecuali bila Owner menyetujui model *break-glass* di `OOD-4.1-1`.
5. **Fail-Closed File Mode (`!dbPool`, MA-03a):**
   - Pada `getUserCompanyMemberships` (`preview-server.mjs:132-141`), hapus pemberian seluruh `DEFAULT_COMPANIES` ketika `!dbPool`; gunakan `resolveEffectiveMembershipRows` dengan `dbRows: []` (kecuali test fixture eksplisit di Gate 4.1C sesuai `OOD-4.1-5`).

### 3.2 Isolasi Tenant (`X-Company-Id`, R2 Keys, Presence, & DB Error — MA-02, MA-03b, MA-07)

1. **Penolakan Eksplisit `X-Company-Id` Tidak Sah (`MA-07`):**
   - `selectActiveCompanyMembership(memberships, requestedCompanyId)` (`server/security.mjs:81-86`):
     - Jika `requestedCompanyId` kosong → kembalikan `{ membership: list[0] || null, rejected: false }`.
     - Jika `requestedCompanyId` non-kosong namun tidak cocok dengan `memberships` → kembalikan `{ membership: null, rejected: true, requestedCompanyId }`.
   - `resolveRequestCompanyContext` (`preview-server.mjs:202-223`) mengembalikan `{ ...buildFailClosedCompanyContext(), invalidRequestedCompany: true }` sehingga endpoint API merespons **`403 TENANT_ACCESS_DENIED`** (*perlu pembaruan suite `npm test` terkait per Bagian 4 dan `OOD-4.1-3`*).
   - Query `account_companies` yang gagal (`preview-server.mjs:144-156`) tidak lagi ditelan sebagai `rows = []`, melainkan mengembalikan status error DB (`503 SERVICE_UNAVAILABLE`).
2. **Isolasi `GET /api/users/online` (`MA-02`):**
   - Wajibkan `ctx = await resolveRequestCompanyContext(req, identity)` (`403 TENANT_ACCESS_DENIED` bila `!ctx.activeCompanyId`).
   - Filter `accounts` berdasarkan membership `company_id = $1` (`provenance_status = 'verified_explicit'`) dan filter `ONLINE_USERS` agar hanya menampilkan akun milik `ctx.activeCompanyId`.
3. **Penutupan Celah `isValidScopedR2Key` (`MA-03b`):**
   - Pertahankan validasi struktural bebas-segmen untuk prefix **`templates/`** dan **`TTD/`** (`VERIFIED` diuji di `tests/multitenant.negative.test.mjs:154-156`).
   - Untuk prefix **`Archive/`** maupun **`Field/`**, apabila `allowedCompanyIds` disediakan, segmen pertama (`firstSeg`) **wajib** ada di dalam `allowedCompanyIds` (tanpa daftar hardcode `'nkp'`/`'phl'`, tanpa fallthrough `return true`).
   - Selaraskan caller `server/routes/archive.mjs:441-445` (yang saat ini mengirim `null` untuk `isAuthor`) agar tetap memanggil `isValidScopedR2Key(doc.r2_key, archivePrefix, ...)` dengan `allowedCompanyIds` yang valid atau jalur author tervalidasi pada Gate 4.1C.

### 3.3 Hardening Environment, Kriptografi TOTP, Proxy Header, & Diagnostics (MA-04, MA-10)

1. **Crypto Fail-Closed (`MA-04b`):**
   - Gunakan `const runtimeEnv = resolveVerifiedRuntimeEnvironment(env)`: whenever `runtimeEnv.isProduction || runtimeEnv.failClosed` (yakni `!runtimeEnv.isVerifiedDevelopment`):
     - `encryptSecretAtRest` (`server/security.mjs:21-31`) **dilarang** mengembalikan plaintext saat key kosong; wajib melempar `Error('ENCRYPTION_KEY_REQUIRED')`.
     - Server boot (`preview-server.mjs:2584-2591`) wajib fail-closed (menolak status `'ready'`) apabila `dbPool` aktif tanpa `SIDANDI_ENCRYPTION_KEY` / `SIDANDI_TOTP_ENCRYPTION_KEY` ketika `!runtimeEnv.isVerifiedDevelopment`.
2. **Trusted Proxy & `GET /api/diag` (`MA-10`):**
   - `isSecureRequest(req)` (`preview-server.mjs:998-1003`): hanya membaca `req.headers['x-forwarded-proto'] === 'https'` **apabila `process.env.TRUST_PROXY === '1'`** (selain `req.socket?.encrypted === true`).
   - `GET /api/diag` (`preview-server.mjs:2287-2316`): sanitasi output error menjadi error code terstruktur tanpa raw `e.message`, dan batasi peran akses sesuai `OOD-4.1-4`.

### 3.4 Integritas Sesi, Self-Approval KSO, & Audit Log (MA-05, MA-06, MA-08, MA-09)

1. **Rotasi Refresh Token Atomik & Revalidasi Sesi (`MA-05`):**
   - Refactor helper `createFieldSession`, `revokeAllUserSessions`, dan `persistSession` (`preview-server.mjs:1021-1155`) agar menerima parameter `dbClient = dbPool`.
   - Bungkus `rotateFieldRefreshSession` (`:1157-1223`) dalam satu transaksi tunggal (`BEGIN` → `SELECT ... FOR UPDATE OF s` → cek `device_id`/`expires_at` → `DELETE` refresh lama → `createFieldSession(..., client)` → `COMMIT`; `ROLLBACK` pada error), dan mutasi `SESSIONS` Map hanya setelah `COMMIT`.
   - `resolveIdentity` (`:1275-1339`): bila DB revalidation gagal melewati `maxStaleGraceMs`, bedakan error layanan DB (`IdentityServiceUnavailableError` → `requireIdentity` merespons **`503 SERVICE_UNAVAILABLE`**, bukan diam-diam meloloskan cache memori selamanya dan bukan salah melabeli `401` sebagai token kadaluarsa).
   - `verifyTotpCode`: setelah Migration 014 menambahkan `user_2fa.last_used_totp_step`, lakukan update atomik bersyarat (`where last_used_totp_step is distinct from $step`) agar kode 6-digit tidak dapat dipakai ulang pada slot 30-detik yang sama.
2. **Self-Approval Guard pada `canResolveKsoLoanAction` (`MA-06`):**
   - Tambahkan `requestedBy` & `actorUsername` pada `canResolveKsoLoanAction` (`server/security.mjs:119-126`): wajib mengembalikan `false` jika `requestedBy` dan `actorUsername` cocok (case-insensitive) untuk `approve`/`reject`. *(Pemanggil di `server/routes/employees.mjs` tetap berstatus `NOT VERIFIED` hingga diaudit sebelum Gate 4.1C.)*
3. **Konsistensi Prefix Sesi `revokeSessionByPrefix` (`MA-08`):**
   - Selaraskan **`revokeSessionByPrefix` (`preview-server.mjs:1968-1994`)** dan **`SESSION_REF_RE` (`server/dev/securityCenter.mjs:15`)** ke regex identik **`/^[a-f0-9]{12,64}$/i`** (selaras dengan `preview-server.mjs:1940, 1957` yang memotong 12 karakter hex = 48-bit entropy), menolak input kosong, pendek, atau mengandung `%`/`_`.
4. **Sanitasi `POST /api/activity-logs` (`MA-09`):**
   - Hapus `...body` spread (`preview-server.mjs:2359`), whitelist eksplisit `id`, `category`, `action`, `detail`, `timestamp`, dan petakan log tanpa company aktif ke `'system'` (atau `null` bila kolom di-drop `NOT NULL`) per Bagian 3.1.

---

## 4. Backward Compatibility & Test Reconciliation Plan (`VERIFIED`)

Perubahan keras pada `MA-01`, `MA-03a`, `MA-04b`, `MA-07` **secara langsung mematahkan** 3 suite non-live di `npm test` (`package.json:10`) serta 1 suite legacy live jika tidak direkonsiliasi bersamaan:

| Suite & Lokasi (`VERIFIED`) | Asersi Lama yang Terganggu | Sub-Gate & Rencana Rekonsiliasi (`RECOMMENDED`) |
|---|---|---|
| `tests/multitenant.negative.test.mjs:111-120` | Mengharapkan `selectActiveCompanyMembership(nkpOnly, 'phl')` dan `'../phl'` tetap mengembalikan `'nkp'` | **Gate 4.1A:** Perbarui test untuk memverifikasi `{ membership: null, rejected: true }` (saat `OOD-4.1-3` Opsi A dipilih) bersamaan dengan perubahan `server/security.mjs`. |
| `tests/server.qa.test.mjs:204-208, 307-318` | Menjalankan server dalam file mode (`DATABASE_URL: ''`); mengharapkan `admin` dapat mengakses `/api/users/online` dan `X-Company-Id: 'evil_tenant'` fallback ke `'nkp'` | **Gate 4.1C:** Gunakan mekanisme test fixture file-mode eksplisit (`OOD-4.1-5`) untuk akun test dan perbarui asersi `X-Company-Id: 'evil_tenant'` menjadi `403 TENANT_ACCESS_DENIED`. |
| `tests/dashboard.test.mjs:157-187, 234-278` | Menjalankan server dalam file mode (`DATABASE_URL: ''`); mengharapkan `admin` `canManage: true`, `dev` bypass, dan invalid `X-Company-Id` fallback `'nkp'`/`'phl'` | **Gate 4.1C:** Gunakan mekanisme test fixture file-mode eksplisit (`OOD-4.1-5`) dan perbarui asersi `X-Company-Id: 'perusahaan-tidak-sah'` menjadi `403`. |
| `tests/tenant-isolation.test.mjs:61-85, 144-163` | Suite live legacy (`npm run test:live:legacy`) menguji ekspansi `dev` lintas tenant | Tetap terpisah di `test:live:legacy` dan disesuaikan saat `OOD-3.2-5` / `OOD-4.1-1` dieksekusi di Gate 4.1D. |

---

## 5. Rencana Sub-Gate Implementasi (`Gate 4.1A–4.1D`, `RECOMMENDED`)

*Seluruh sub-gate di bawah berstatus **`BELUM DIOTORISASI`** dan wajib mengikuti `/gate-cycle` secara berurutan.*

| Sub-Gate | Fokus Perubahan | File Scope Eksak | Blocker OOD |
|---|---|---|---|
| **Gate 4.1A** | Pure security & env/tenant guards (`resolveEffectiveMembershipRows` two-key fail-closed, `isValidScopedR2Key` strict `Archive/`/`Field/` + jaga `templates/`/`TTD/`, `selectActiveCompanyMembership` explicit reject, `canResolveKsoLoanAction` self-approval, `encryptSecretAtRest` `!isVerifiedDevelopment` fail-closed, hapus shortcut `'dev'` di `security.mjs`) | `server/tenantIsolation.mjs`, `server/security.mjs`, `tests/multitenant.negative.test.mjs` *(update kompatibilitas)*, `tests/security-hardening-unit.test.mjs` *(baru)* | `OOD-4.1-1`, `OOD-4.1-3` |
| **Gate 4.1B** | Migration `014` independen (`account_companies.provenance_status`, rekonsiliasi akun per `OOD-4.1-2` `LOCKED`: hapus akun system `admin`/`user` & hentikan auto-seeding di `ensureDefaultAccounts` (`preview-server.mjs:961-977`), pertahankan `dev` sebagai `auto_expanded`, promosikan `penguji` `(nkp/phl, user)` ke `verified_explicit`, sisanya `unverified_historical`; `activity_logs.company_id` `'system'`/nullable; `user_2fa.last_used_totp_step`), hapus boot `CROSS JOIN` `dev`, & sambungkan `provenance_status` di `resolveAttendanceTenantScope` | `db/014_main_provenance_hardening.sql` *(baru)*, `server/tenantIsolation.mjs`, `server/routes/fieldAttendance.mjs`, `preview-server.mjs` (`ensureDefaultAccounts` saja), `tests/field-schema.test.mjs`, `tests/attendance-recording.test.mjs` | `OOD-3.2-4` *(terjawab oleh `OOD-4.1-2` `LOCKED`)* |
| **Gate 4.1C** | Runtime hardening `preview-server.mjs` (`requireSystemDevRole` vs `requireTenantRole`, `!dbPool` fail-closed per `OOD-4.1-5`, `X-Company-Id` `403`/`503`, `GET /api/users/online`, `rotateFieldRefreshSession` TX + `persistSession(client)`, `resolveIdentity` `503` stale bound, `verifyTotpCode` replay check, `revokeSessionByPrefix` + `securityCenter.mjs` `{12,64}`, `/api/activity-logs` allowlist & `dashboard.mjs` `'system'` safety, `isSecureRequest`, `GET /api/diag`) & update caller (`auth.mjs`, `archive.mjs`, `employees.mjs` pasca audit `/main-audit` atas file caller tersebut) | `preview-server.mjs`, `server/dev/securityCenter.mjs`, `server/dashboard.mjs`, `server/routes/auth.mjs`, `server/routes/archive.mjs`, `server/routes/employees.mjs`, `tests/server.qa.test.mjs`, `tests/dashboard.test.mjs`, `tests/main-hardening.test.mjs` *(baru)* | `OOD-4.1-1`, `OOD-4.1-3`, `OOD-4.1-4`, `OOD-4.1-5` |
| **Gate 4.1D (Non-Live)** | Migration `013` (`OOD-3.2-3` Opsi B: trigger `approvals` append-only `BEFORE UPDATE OR DELETE`) + static RLS guard seluruh `db/*.sql` (`MA-11`) *(pemisahan least-privilege DB role dijadwalkan pada setup Production Jan 2027)* | `db/013_approvals_append_only.sql` *(baru)*, `tests/field-schema.test.mjs` | `OOD-3.2-3` *(LOCKED Opsi B)* |
| **Gate 4.1D (Live-DB E2E)** | Verifikasi runtime RLS policies (`MA-11`), penyesuaian `tests/tenant-isolation.test.mjs`, & isolated DB E2E (**`BLOCKED`** oleh `OOD-3.2-5` Sub-Keputusan 2 = Opsi 3) | `tests/e2e/*`, `tests/tenant-isolation.test.mjs` | `OOD-3.2-5` *(Sub-Keputusan 2 = Opsi 3)* |

---

## 6. Non-Live Test Matrix (`RECOMMENDED`, Gate 4.1A–4.1C)

*(Dijalankan eksklusif secara non-live tanpa koneksi ke Supabase DEVELOPMENT.)*

| Test ID | Skenario Uji | Ekspektasi |
|---|---|---|
| **H-01** | `runEnsureMultiCompanyTables` DDL check | 0 `CROSS JOIN` ekspansi `'dev'` atau non-dev; boot DDL `activity_logs` cocok dengan Migration `014` |
| **H-02** | `resolveEffectiveMembershipRows` dengan `globalRole = 'dev'` & `dbRows = []` | Mengembalikan `[]` (0 auto-expansion) |
| **H-03** | `resolveEffectiveMembershipRows` pada `E8` (`NODE_ENV=production`, `SIDANDI_ENV` kosong) / missing env & `allowDevFallback = true` | Fails closed (`[]`) sesuai `!env.isVerifiedDevelopment` |
| **H-04** | `!dbPool` (file mode) pada `getUserCompanyMemberships` tanpa test opt-in | Mengembalikan `[]` (fail-closed) |
| **H-05** | `selectActiveCompanyMembership(nkpOnly, 'phl')` & `X-Company-Id: ../phl` | Mengembalikan `{ membership: null, rejected: true }`; API membalas `403 TENANT_ACCESS_DENIED` |
| **H-06** | Kegagalan query `account_companies` | Mengembalikan `503 SERVICE_UNAVAILABLE` |
| **H-07** | `GET /api/users/online` oleh Admin NKP | Hanya mengembalikan akun & sesi online `verified_explicit` NKP (0 data PHL) |
| **H-08** | `isValidScopedR2Key` untuk `Archive/acme/secret.pdf` vs `templates/cv.docx` vs `TTD/a.png` | `Archive/acme/...` -> `false` (menolak fallthrough); `templates/` & `TTD/` valid -> `true` |
| **H-09** | `encryptSecretAtRest` tanpa key saat `isProduction \|\| failClosed` (mis. `E4` & `E8`) | Melempar `ENCRYPTION_KEY_REQUIRED` (tidak pernah mengembalikan plaintext) |
| **H-10** | `rotateFieldRefreshSession` dengan 2 request refresh serentak | Eksekusi atomik dengan `BEGIN`/`FOR UPDATE`/`DELETE`/`INSERT`/`COMMIT`; request kedua gagal `401` |
| **H-11** | `canResolveKsoLoanAction` dengan `requestedBy === actorUsername` | Mengembalikan `false` untuk semua role |
| **H-12** | `revokeSessionByPrefix` dengan `""`, `"abcd1234"`, atau `"%"` | Ditolak validasi `/^[a-f0-9]{12,64}$/i`, selaras dengan `securityCenter.mjs` |
| **H-13** | `POST /api/activity-logs` payload spoofed `{ actor: 'admin', companyId: 'phl', isAdmin: true }` oleh user tanpa company | Field spoofed diabaikan; log tersimpan di bawah `'system'`/`null`, bukan `'nkp'` atau `'phl'` |
| **H-14** | `isSecureRequest` dengan `x-forwarded-proto: https` ketika `TRUST_PROXY !== '1'` | Mengembalikan `false` |
| **H-15** | `GET /api/diag` oleh Admin non-dev & saat DB/R2 error | Ditolak (Opsi A) atau status tanpa `e.message` mentah |
| **H-16** | `requireSystemDevRole` vs `requireTenantRole` pada `/api/auth/policies` dan endpoint tenant | Akun `dev` tidak ter-lockout pada rute sistem, tetapi wajib tervalidasi tenant pada rute data |
| **H-17** | `resolveAttendanceTenantScope` & `account_companies.provenance_status` pasca Migration `014` | `verified_explicit` lolos, `unverified_historical` / `auto_expanded` tetap fail-closed (`T-37`) |

---

## 7. Register of Owner Decisions (`OOD-4.1-1..5` — `LOCKED`)

Seluruh keputusan Owner di bawah resmi dikunci (`2026-12-08 20:45 +07:00`) dan menjadi acuan wajib Gate 4.1A–4.1C:

| OOD ID | Status | Berlaku Untuk | Keputusan Terkunci (`LOCKED`) |
|---|---|---|---|
| **OOD-4.1-1** | `LOCKED` **(Opsi A)** | Gate 4.1A & 4.1C | **Kebijakan Akun Global `dev`:** Hapus seluruh bypass data bisnis `dev`, pisahkan `requireSystemDevRole` (untuk `/api/dev/*`, `/api/auth/policies`, `/api/auth/users/:username/reset-2fa`, `/api/auth/company-access`, maintenance) vs `requireTenantRole`. |
| **OOD-4.1-2** | `LOCKED` | Gate 4.1B (`OOD-3.2-4`) | **Rekonsiliasi Akun & `account_companies` Historis:** (1) Pertahankan akun `dev` (baris `account_companies` miliknya ditandai `'auto_expanded'`, tanpa bypass tenant data); (2) Hapus akun bawaan sistem `admin` & `user` (`created_by = 'system'`) dan hentikan auto-seeding akun `admin`/`user` pada `ensureDefaultAccounts` agar tidak dibuat ulang saat boot; (3) Promosikan `penguji` untuk `(nkp, user)` dan `(phl, user)` menjadi **`verified_explicit`**; (4) Biarkan `mobile` & `user1` tetap **`unverified_historical`** hingga disahkan terpisah. |
| **OOD-4.1-3** | `LOCKED` **(Opsi A)** | Gate 4.1A & 4.1C | **Perilaku `X-Company-Id` Tidak Sah:** Tolak eksplisit dengan `403 TENANT_ACCESS_DENIED` bila header `X-Company-Id` non-kosong tidak ada di `memberships` (termasuk pembaruan `tests/multitenant.negative.test.mjs`, `tests/server.qa.test.mjs`, `tests/dashboard.test.mjs`). |
| **OOD-4.1-4** | `LOCKED` **(Opsi A)** | Gate 4.1C | **Akses `GET /api/diag`:** Khusus `requireSystemDevRole` + sanitasi seluruh error menjadi error code terstruktur tanpa `e.message` mentah. |
| **OOD-4.1-5** | `LOCKED` **(Opsi A)** | Gate 4.1C | **Strategi File Mode (`!dbPool`) pada Non-Live Test Suite:** `!dbPool` produksi selalu fail-closed (`[]`), sementara suite integrasi non-DB (`tests/server.qa.test.mjs`, `tests/dashboard.test.mjs`) menyuntikkan fixture membership eksplisit melalui env/DI khusus test yang hanya aktif saat `isVerifiedDevelopment === true`. |
| **OOD-3.2-3** | `LOCKED` **(Opsi B)** | Gate 4.1D (Non-Live) & Pra-Production | **Append-Only `approvals` (`Migration 013`) & Least-Privilege DB Role:** Pasang DB trigger `BEFORE UPDATE OR DELETE` (`db/013_approvals_append_only.sql`) pada Gate 4.1D Non-Live sekarang; pemisahan least-privilege DB role aplikasi dijadwalkan saat provisioning Production (Jan 2027). |
| **OOD-3.2-5 (Sub-2)** | `OPEN` **(Opsi 3)** | Gate 4.1D Live-DB E2E & Gate 3.2F | **Isolated PostgreSQL Test DB:** Kerjakan scope non-live Gate 4.1D terlebih dahulu; eksekusi E2E live-DB tetap **`BLOCKED`** hingga dedicated PostgreSQL test DB (`TEST_DATABASE_URL` + allowlist + `sidandi_test_target_marker`) tersedia. |

---

**STOP — Gate 4.1A–4.1C selesai (`PASS`). Gate 4.1D (Non-Live) memfinalkan `db/013_approvals_append_only.sql` + static RLS guard (`MA-11`), sedangkan Gate 4.1D (Live-DB E2E) & Gate 3.2F tetap `BLOCKED` menunggu provisioning test DB (`OOD-3.2-5`).**
