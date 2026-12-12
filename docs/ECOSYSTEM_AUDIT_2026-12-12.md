# Laporan Audit Enterprise Menyeluruh — Ekosistem SiDANDI

> **Audit Read-Only (Nol Perubahan Kode):** Seluruh temuan diverifikasi langsung dari *source code* aktual pada **12 Desember 2026** mengacu pada standar `.agents/skills/sidandi-enterprise-spec/SKILL.md` (`sidandi-enterprise-spec`).
>
> **Cakupan Repositori (`d:\Project_SiDANDi`):**
> 1. **`SiDANDI`** (Backend + Web Admin — `HEAD 5a4ebf0`, pasca Gate AUD-1/3/4A/5A)
> 2. **`SiDANDI-Field`** (Field PWA — `HEAD c067275`, pasca Gate AUD-2/4B/5B)
> 3. **`SiDANDI-Mobile` (`SiDANDI Monitor`)** — repositori Expo/React Native yang telah di-*rebrand* menjadi **SiDANDI Monitor** (commit `fe568b3`, `app.json`: `"name": "SiDANDI Monitor"`, namun folder repo & `package.json` masih bernama `SiDANDI-Mobile`; tidak ada folder terpisah `SiDANDI-Monitor`).

---

## 1. Ringkasan Eksekutif & Skor Kesehatan Repo (1–10)

Meskipun rangkaian **Gate AUD-1..AUD-5B** telah menutup banyak celah keamanan fundamental dan reliabilitas Render Standard, inspeksi kontrak lintas-repo mengungkap **11 temuan Critical** dan **29 temuan High** yang berdampak langsung di produksi—terutama akibat *cross-repo contract drift* pasca-AUD-3/4A/5A antara backend `SiDANDI` dengan ketiga kliennya (`Web Admin`, `SiDANDI-Field`, dan `SiDANDI Monitor`).

| # | Dimensi Audit (`sidandi-enterprise-spec`) | `SiDANDI` (BE + Web) | `SiDANDI-Field` (PWA) | `SiDANDI-Mobile` (`Monitor`) | Rata-Rata |
| :---: | :--- | :---: | :---: | :---: | :---: |
| **1** | Peta Arsitektur & Keteraturan Codebase | **6.0** *(BE 6.5 / FE 5.5)* | **6.5** | **5.5** | **6.0** |
| **2** | Frontend, Flow & Pengalaman Pengguna | **5.0** | **6.0** | **5.0** | **5.3** |
| **3** | Backend, API Contract & Integritas Data | **6.5** | **4.0** | **3.5** | **4.7** |
| **4** | Security & Isolasi Tenant | **7.2** | **7.0** | **4.0** | **6.1** |
| **5** | Reliability, Performa & Batasan Infrastruktur | **6.2** | **5.0** | **4.5** | **5.2** |
| **6** | Cakupan Test & Keberlanjutan Development | **5.7** *(BE 6.8 / FE 4.5)* | **5.5** | **4.0** | **5.1** |
| — | **Skor Keseluruhan Repo** | **6.1 / 10** | **5.7 / 10** | **4.4 / 10** | **5.4 / 10** |

### Ringkasan Temuan & Status Kesiapan Produksi

| Repositori | Critical | High | Medium | Low | Status Kesiapan Produksi |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`SiDANDI` (Backend + Web Admin)** | **3** | **13** | **14** | **6** | Perlu *fix* P0 migrasi *fresh-DB*, 2FA gate Web Admin, & OCR CSP |
| **`SiDANDI-Field` (PWA)** | **3** | **8** | **8** | **4** | Perlu *fix* P0 kontrak `/summary`, `X-Company-Id` PHL/KSO, & *cookie refresh* pasca-2FA |
| **`SiDANDI-Mobile` (`Monitor`)** | **5** | **8** | **8** | **3** | Belum siap rilis terhadap backend saat ini (*user* PHL terkunci 403, 2FA gate absen, *download* PDF korup; `npm.cmd run typecheck` gagal karena `node_modules` absen; `npm.cmd test` 10/10 pass) |
| **Total Ekosistem** | **11** | **29** | **30** | **13** | **83 temuan terverifikasi** — dieksekusi via `Gate AUDIT-1..6` |

---

## 2. Peta Arsitektur & Keteraturan Codebase (Dimensi 1)

```mermaid
flowchart TB
    subgraph Clients["Lapisan Klien"]
        WEB["SiDANDI Web Admin<br/>React 19 + Vite 8 · 121 file (53.089 LOC)<br/>18 halaman lazy · CSP OOD-ADMIN-CSP"]
        FIELD["SiDANDI-Field PWA (/field/*)<br/>React 19 + Vite 8 + SW + IndexedDB v2<br/>@vladmandic/face-api · Strict CSP"]
        MON["SiDANDI Monitor (SiDANDI-Mobile)<br/>Expo 58 + RN 0.88 · 6 screen + SDK<br/>expo-secure-store + Paths.cache"]
    end

    subgraph Server["SiDANDI Backend (Render Standard — Node 22 + LibreOffice)"]
        HTTP["preview-server.mjs (3.137 LOC)<br/>CORS · CSP · RateLimit · Session"]
        ROUTES["Data-Plane (server/routes/*)<br/>auth · archive · employees · employeeDocs<br/>projects · masterData · templates · ai · field*"]
        DEV["Control-Plane (server/dev/*)<br/>health · telemetry · infrastructure · securityCenter<br/>aiLab · devTools · operations"]
        ENG["Pure Engines & Guards<br/>attendanceContract · fieldLogic · biometricFace<br/>pdfEngine (L1 RAM + Queue) · ooxmlGuard · security"]
    end

    subgraph Infra["Infrastruktur"]
        PG[(PostgreSQL / Supabase Pooler<br/>db/001..019.sql · Pool max=5)]
        R2[(Cloudflare R2 — sidandi-templates<br/>templates/ · TTD/ · Archive/ · Field/ · pdf-cache/)]
        AI["AI Providers<br/>Ollama / OpenAI-Compat / Gemini Vision"]
        CDN["cdn.jsdelivr.net<br/>(Tesseract traineddata — BLOKIR CSP)"]
    end

    WEB -- "Bearer + X-Company-Id (inkonsisten)" --> HTTP
    WEB -. "OCR PDF (BLOKIR CSP)" .-> CDN
    FIELD -- "Bearer + Cookie rt + X-Company-Id (403 PHL/KSO)" --> HTTP
    MON -- "Bearer + X-Company-Id default 'nkp' (403 PHL)" --> HTTP
    HTTP --> ROUTES --> ENG --> R2
    HTTP --> DEV --> PG
    ROUTES --> PG
    ROUTES --> R2
    ROUTES --> AI
    DEV --> R2
```

- **`SiDANDI` (BE + Web Admin):**
  - *Backend:* `preview-server.mjs` (`3.137` LOC) mendelegasikan ke 10 modul rute (`server/routes/*`), 9 modul Control Plane (`server/dev/*`), dan 13 engine/guard (`server/*.mjs`). Masih terdapat *coupling* Control-Plane -> Data-Plane (`server/dev/aiLab.mjs` diimpor oleh `ai.mjs`, `employees.mjs`, `projects.mjs`), dead imports di `preview-server.mjs:5-21`, *deprecated* `ensureTables()` di `archive.mjs`/`masterData.mjs`, dan *orphan* `tools/apply-storage-migration.mjs` + `README-MIGRASI-STORAGE.md`.
  - *Web Admin FE:* `121` file (`53.089` LOC), *bundle* `2.88 MB` JS (51 chunk) + `93.6 KB` CSS (`src/style.css` `4.162` LOC). 10 halaman melampaui `1.000` LOC (`InvoicePage.tsx` `3.259`, `DokumenPage.tsx` `3.009`, `cvPage.tsx` `2.416`, `ReferensiPage.tsx` `2.291`, dst.). Masih ada `534` LOC file mati (`StoreGate.tsx`, `store.ts`, `src/pages/dev/*`) dan 30+ file membypass `src/services/httpClient.ts` (41 duplikasi header ngrok).
- **`SiDANDI-Field` (PWA):** Struktur modular bersih dengan Strict CSP; sisa *hygiene* mencakup direktori kosong `src/features/`, file mati `src/domain/environment.ts`, duplikasi helper parser & kamera, 2 kelas CSS tak terdefinisi (`.kv-row__key`, `.card__meta`), serta *drift* `README.md` dan sebagian `docs/FE_ATTENDANCE_BLUEPRINT.md`.
- **`SiDANDI-Mobile` (`Monitor`):** `36` file tertrack (custom state tab switcher di `App.tsx`, SDK di `src/api/` + `src/services/`). Sisa *hygiene*: 5 *method* SDK tak terpakai, 213 KB SVG yatim (`assets/logo-*.svg`), salinan dokumen Web `docs/DEVELOPER_CONSOLE_BLUEPRINT.md`, serta *drift* nama Mobile vs Monitor.

---

## 3. Daftar Temuan Terurut Berdasarkan Keparahan

### A. CRITICAL (11 Temuan — Blocker Produksi)

1. **`[CRIT-01]` (`SiDANDI` BE) — Fresh-DB `npm run db:migrate` Crash & Inkonsistensi Skema `019`**
   - **Lokasi:** `SiDANDI/db/005_multi_company.sql:35-70`, `SiDANDI/db/019_ddl_parity_and_deprecation.sql:8-71`, `SiDANDI/db/migrate.mjs:21-35`
   - **Dampak:** Pada database kosong, `005` mereferensi `employees(id)` sebelum `019` membuatnya -> `npm run db:migrate` langsung gagal (`relation "employees" does not exist`). Selain itu `019` melewatkan kolom *multi-company* (`home_company_id`, `pool_scope`, `mobilization_status`, `company_id`), bentrok default `geofence_radius_m` (`150` vs `250` di `009`), dan menambah 3 indeks duplikat (`idx_sessions_expires_at`, `sessions_refresh_hash_idx`, `idx_activity_logs_created_at`).
   - **Solusi:** Jalankan `bootstrapCoreTables()` idempoten otomatis di `db/migrate.mjs` sebelum `001..019.sql`, lalu buat `db/020_schema_reconciliation.sql` untuk melengkapi kolom *multi-company*, menyamakan default `250`, menghapus 3 indeks duplikat, dan menambah indeks tenant.

2. **`[CRIT-02]` (`SiDANDI` Web FE) — Web Admin Rusak Total pada `scope=2fa_setup_only` (`403 TWO_FA_SETUP_REQUIRED`)**
   - **Lokasi:** `SiDANDI/src/components/LoginPage.tsx:188-269`, `SiDANDI/src/App.tsx:224-350, 1189-1226`, `SiDANDI/src/pages/ProfilPage.tsx:335-374`
   - **Dampak:** Login *user* wajib-2FA mengabaikan `data.scope`, masuk ke Dashboard rusak sementara `PostLoginTransition` hang `2200ms`, 3 poller menembak `403`, banner 2FA bisa di-dismiss (`×`), dan setelah verify `companyContext` & `profile` tidak di-refresh.
   - **Solusi:** Implementasikan blocking `TwoFaSetupGate` di `App.tsx` (setara `SiDANDI-Field`), hentikan semua fetch/poller saat `scope === '2fa_setup_only'`, tangkap `403 TWO_FA_SETUP_REQUIRED` di `authFetch.ts`, dan hidrasi penuh `companyContext` + redirect pasca-verify.

3. **`[CRIT-03]` (`SiDANDI` Web FE) — OCR PDF Tesseract.js Diblokir `OOD-ADMIN-CSP` (`cdn.jsdelivr.net`)**
   - **Lokasi:** `SiDANDI/src/features/pegawai/pegawaiParsers.ts:835-840`, `SiDANDI/vite.config.ts:10-78`, `SiDANDI/server/csp.mjs:12-18`
   - **Dampak:** `createWorker` tidak menyetel `langPath` sehingga default ke `https://cdn.jsdelivr.net/npm/@tesseract.js-data/...`, yang diblokir `connect-src` ketat `OOD-ADMIN-CSP = Option A` -> impor OCR PDF KTP/NPWP/SKK gagal 100% di produksi.
   - **Solusi:** Self-host `ind.traineddata.gz` & `eng.traineddata.gz` di `/tesseract/lang/`, setel `langPath: `${base}tesseract/lang`` di `pegawaiParsers.ts:835`, dan tambah uji statis `langPath` same-origin.

4. **`[CRIT-04]` (`SiDANDI-Field`) — Kontrak `GET /api/v1/field/summary` `attendanceBreakdown` Mismatch (Semua KPI Tampil `0`)**
   - **Lokasi:** `SiDANDI-Field/src/services/fieldWorkflowService.ts:511-529`, `SiDANDI-Field/src/pages/AdminHrPage.tsx:437-464`, `SiDANDI-Field/tests/gate-aud4b-field.test.ts:403` vs `SiDANDI/server/attendanceContract.mjs:1620-1678`
   - **Dampak:** Backend mengirim `attendanceBreakdown.{recognized, pending, rejected, legacy}` sebagai objek `{ total, checkIns, checkOuts }`, sementara FE mem-parse integer datar (`typeof value === 'number'`) -> seluruh kartu KPI Admin/HR tampil `0`.
   - **Solusi:** Parse objek `{ total, checkIns, checkOuts }` pada `fetchFieldSummary`, tampilkan `bucket.total` (+ sub-rincian masuk/pulang) di `AdminHrPage.tsx`, dan perbaiki fixture test agar identik dengan `buildAttendanceSummaryBreakdown`.

5. **`[CRIT-05]` (`SiDANDI-Field` + `SiDANDI`) — `X-Company-Id` Memblokir Pekerja PHL Independen & Pinjaman KSO (`403 TENANT_ACCESS_DENIED`)**
   - **Lokasi:** `SiDANDI-Field/src/services/fieldContextStore.ts:313-321`, `SiDANDI-Field/src/api/httpClient.ts:65-80`, `SiDANDI-Field/src/services/attendanceService.ts:327` vs `SiDANDI/server/routes/field.mjs:146-158`
   - **Dampak:** `loadUserFieldContext` menolak `X-Company-Id` yang tidak ada di `account_companies` meski pegawai punya `project_assignments` aktif di perusahaan tersebut; FE otomatis menyuntik `selectedAssignment.company_id` sehingga `/attendances`, `/media`, `/biometric/*`, `/sync/batch` gagal `403`.
   - **Solusi:** Perluas validasi `X-Company-Id` di `loadUserFieldContext` ke gabungan `memberships ∪ activeAssignmentCompanies` (`OOD-FIELD-TENANT-HEADER-SCOPE`).

6. **`[CRIT-06]` (`SiDANDI-Field` + `SiDANDI`) — Promosi `2fa_setup_only` -> `full` Tanpa Refresh Cookie (`sidandi_field_rt`)**
   - **Lokasi:** `SiDANDI-Field/src/services/authService.ts:228-246`, `SiDANDI-Field/src/auth/tokenStore.ts:106-116` vs `SiDANDI/server/routes/auth.mjs:385-426`
   - **Dampak:** Pasca `POST /api/profile/2fa/verify`, backend menaikkan `scope='full'` tanpa menerbitkan `sidandi_field_rt`; FE memakai `fallbackExp` fiktif 15 mnt -> reload atau mutasi menit ke-14 gagal `401` & memaksa logout.
   - **Solusi:** Terbitkan sesi Field penuh + cookie `sidandi_field_rt` + `{ token, accessExpiresAt }` pada `POST /api/profile/2fa/verify` bila `clientType === 'field'` (`OOD-AUTH-2FA-CLIENT-GATE`).

7. **`[CRIT-07]` (`SiDANDI-Mobile` / `Monitor`) — Deadlock Total User PHL-Only & Cross-Tenant (`403 TENANT_ACCESS_DENIED`)**
   - **Lokasi:** `SiDANDI-Mobile/src/context/AppContext.tsx:49-103`, `SiDANDI-Mobile/src/storage/secureStorage.ts:75-76`
   - **Dampak:** Default `activeCompanyId = 'nkp'` dan `companyId` tidak dihapus saat logout/401. Backend menolak `X-Company-Id: nkp` untuk user PHL dengan `403`, yang ditelan diam-diam sehingga user terkunci permanen.
   - **Solusi:** Ubah default ke `null` (omit `X-Company-Id` saat kosong), tambah `clearCompanyId()` saat logout/401, dan retry `GET /api/companies/context` tanpa header saat `403 TENANT_ACCESS_DENIED`.

8. **`[CRIT-08]` (`SiDANDI-Mobile` / `Monitor`) — Nol Penanganan `scope=2fa_setup_only` & `403 TWO_FA_SETUP_REQUIRED`**
   - **Lokasi:** `SiDANDI-Mobile/src/screens/LoginScreen.tsx:99-111`, `SiDANDI-Mobile/App.tsx:46-66`, `SiDANDI-Mobile/src/screens/ProfilScreen.tsx:235-254`
   - **Dampak:** User wajib-2FA masuk ke Beranda dengan semua API gagal `403`, dan pasca-verify `refreshCompanyContext()` tidak pernah dipanggil.
   - **Solusi:** Simpan `scope` di `StoredSession`, blokir tab lain dengan `Setup2faScreen` khusus, tangkap `403 TWO_FA_SETUP_REQUIRED`, dan panggil `refreshCompanyContext()` pasca-verify.

9. **`[CRIT-09]` (`SiDANDI-Mobile` / `Monitor`) — Kebocoran Cache Dokumen Rahasia Pasca-Logout & Korupsi Unduh Arsip `.pdf`**
   - **Lokasi:** `SiDANDI-Mobile/src/utils/fileActions.ts:9-47`, `SiDANDI-Mobile/src/screens/ArsipScreen.tsx:111-154`, `SiDANDI-Mobile/src/context/AppContext.tsx:224-237`
   - **Dampak:** File di `Paths.cache` tidak ber-namespace tenant dan bertahan pasca-logout/ganti user; unduh arsip `.pdf` dipaksa menjadi `*.pdf.docx` dengan MIME Word sehingga korup.
   - **Solusi:** Simpan cache di `Paths.cache/sidandi-docs/<companyId>/`, hapus rekursif saat logout/401/ganti server, dan tentukan ekstensi + MIME dari `res.contentType` + `doc.fileName`.

10. **`[CRIT-10]` (`SiDANDI-Mobile` / `Monitor`) — Preview Arsip Multi-Company Gagal `403` & Kontaminasi Data Lintas-Tenant**
    - **Lokasi:** `SiDANDI-Mobile/src/screens/ArsipScreen.tsx:64-136`, `SiDANDI-Mobile/src/screens/BerandaScreen.tsx:32-99`, `SiDANDI-Mobile/src/screens/DirektoriScreen.tsx:91-122`
    - **Dampak:** `GET /api/archive` mengembalikan semua perusahaan sementara `/preview` mensyaratkan `doc.company_id === activeCompanyId` (`403`); ganti perusahaan tidak mengosongkan daftar lama jika refetch gagal.
    - **Solusi:** Kosongkan state list segera saat `activeCompanyId` berubah dan selaraskan scoping `/api/archive` vs `/preview` (`OOD-SHARED-ENTITY-GOV`).

11. **`[CRIT-11]` (`SiDANDI-Mobile` / `Monitor`) — `ApiError` Membuang `code` Server & Header `Retry-After` (`429`)**
    - **Lokasi:** `SiDANDI-Mobile/src/api/client.ts:6-18, 122-149`
    - **Dampak:** `err.code` selalu `undefined` sehingga aplikasi gagal membedakan `TWO_FA_SETUP_REQUIRED`, `TENANT_ACCESS_DENIED`, atau `RATE_LIMIT_EXCEEDED`, tanpa cooldown `429`.
    - **Solusi:** Ekstrak `data?.code` dan `Retry-After` / `data?.retryAfterSec` ke `ApiError`, serta tampilkan pesan countdown & disable submit saat `429`.

---

### B. HIGH (29 Temuan)

#### `SiDANDI` — Backend & SRE (8 High)
- **`[HIGH-BE-01]`** **Kebocoran Lintas-Tenant `GET /api/ai/usage` & `POST /api/ai/chat` Tanpa Tolak Tenant Invalid** (`server/routes/ai.mjs:121-183, 410-489`): Admin 1 perusahaan melihat username & pemakaian token semua tenant + `dev`; `/api/ai/chat` tetap mengeksekusi LLM saat `invalidRequestedCompany`. *Solusi:* Tolak `403 TENANT_ACCESS_DENIED` & partisi metrik AI per `companyId` di PG.
- **`[HIGH-BE-02]`** **Kebangkitan Access Token Field Kedaluwarsa Pasca-Restart** (`preview-server.mjs:1015-1043, 1367-1443`): `sessions` hanya menyimpan `expires_at` (14 hari refresh), bukan `access_expires_at` (30 mnt), sehingga token akses lama hidup kembali setelah restart. *Solusi:* Tambah `sessions.access_expires_at` di migrasi `020` dan enforce di `loadSessionsFromDb`/`resolveIdentity`.
- **`[HIGH-BE-03]`** **Admin 1 Perusahaan Bisa Membuat & Memutasi/Menghapus Proyek `'shared'`** (`server/routes/projects.mjs:282, 390-401`, `server/security.mjs:138-144`): *Solusi:* Batasi pengelolaan `'shared'` khusus admin multi-company (`OOD-SHARED-ENTITY-GOV`).
- **`[HIGH-BE-04]`** **Bottleneck PG Pool (`max=5`), Tanpa `statement_timeout`, & Query Auth/Scope Redundan** (`db/connect.mjs:293-301`, `server/dashboard.mjs:153-312`, `server/routes/field.mjs:135-212`, `server/routes/fieldAttendance.mjs:66-126`): `dashboard/summary` menembak 13 query paralel pada pool `max=5`; `resolveIdentity` dijalankan 2–3×/request; `resolveAttendanceTenantScope` mengulang 2 query di handler Field. *Solusi:* Cache `req._resolvedIdentity`, teruskan `tenantScope`, naikkan `max=10` + `statement_timeout=15000ms`, konsolidasi query KPI.
- **`[HIGH-BE-05]`** **`crypto.scryptSync` Memblokir Event Loop + Tanpa Per-IP Rate Limit di `POST /api/auth/login`** (`preview-server.mjs:124-134, 2435-2509`, `server/routes/auth.mjs:1034-1069`): *Solusi:* Ganti ke async `crypto.scrypt` + rate-limit token-bucket per-IP + `Retry-After`.
- **`[HIGH-BE-06]`** **Bug Atomisitas & Silent Overwrite R2/DB pada `archive.mjs` & `templates.mjs`** (`server/routes/archive.mjs:939-991`, `server/routes/templates.mjs:581-713`): `PUT /api/archive/:id` menimpa R2 in-place sebelum DB & tanpa cek kolisi; `DELETE` hapus R2 sebelum DB; `rename-file` R2 menimpa diam-diam & merusak `.xlsx` menjadi `.xlsx.docx`. *Solusi:* Key R2 immutabel berversi (`OOD-R2-LIFECYCLE`), hapus DB lebih dulu, cek eksistensi sebelum rename, pertahankan `.xlsx`.
- **`[HIGH-BE-07]`** **Storage Cleanup Menghapus Profil LibreOffice Aktif (`sidandi-lo-profile`)** (`server/dev/operations.mjs:10-169`, `server/pdfEngine.mjs:29`): *Solusi:* Kecualikan `sidandi-lo-profile` dari `scanTempStorage`.
- **`[HIGH-BE-08]`** **4 `decodeURIComponent` Tanpa `try/catch` Memicu HTTP 500** (`server/routes/auth.mjs:1325`, `server/routes/employees.mjs:334`, `server/routes/field.mjs:1354, 1625`): *Solusi:* Pakai `safeDecodeUriComponent` -> `400 VALIDATION_ERROR`.

#### `SiDANDI` — Web Admin FE (5 High)
- **`[HIGH-FE-01]`** **PII CV, Transkrip AI, & Rekening Bank di `localStorage` Tidak Dibersihkan Saat Logout** (`src/features/shell/sessionStorage.ts:12-37`, `src/features/cv/cvBatchStorage.ts:24-50`, `src/pages/AiAssistantPage.tsx:188-192`, `src/pages/InvoicePage.tsx:129-158`): *Solusi:* Sapu seluruh prefix sensitif pada `clearFormDraftsStorage()`.
- **`[HIGH-FE-02]`** **Target Sentuh Mobile `< 44x44px` di Web Admin** (`src/style.css:280-325, 3307-3326`, `PaginationBar.tsx:45-57`, `OverflowMenuButton.tsx:53-54`, `DevConsolePage.tsx:170`): `.btn` (`36px`), `.btn.icon` (`34px`), `#arsip .btn` (`38px`), pagination (`24px`), tombol close (`28px`). *Solusi:* Enforce `>= 44x44px` pada `@media (max-width: 820px)` & hapus override inline.
- **`[HIGH-FE-03]`** **5 UI States Tidak Lengkap (`DashboardPage`, `PegawaiPage`, `ProyekPage`, `ProfilPage`)** (`DashboardPage.tsx:247-679`, `PegawaiPage.tsx:336-399`, `ProyekPage.tsx:296-338`): Layar kosong tanpa tombol `Muat Ulang` saat initial fetch gagal, pesan kosong muncul bersamaan dengan error, dan nol pemetaan UX `409`/`503`. *Solusi:* Tambah error-recovery card + propagasi kode error via `fetchJson`.
- **`[HIGH-FE-04]`** **Monolit 10 Halaman (>1.000 LOC) + Bypass `httpClient.ts` & Inkonsistensi `X-Company-Id`** (`src/services/httpClient.ts:11-36`, `DokumenPage.tsx:99-105`, `archiveClient.ts:46-72`): 30+ file pakai raw `fetch()` (41 duplikasi ngrok), `X-Company-Id` tidak eksplisit, 6 halaman dokumen menduplikasi pipeline preview/template/arsip. *Solusi:* Sentralisasi via `httpClient.ts` & ekstrak hook bersama (`OOD-ADMIN-MONOLITH-STATE`).
- **`[HIGH-FE-05]`** **0% Cakupan Test UI Komponen, Auth/2FA, Tenant Switch, & CSP Web Admin** (`tests/*.test.ts`): *Solusi:* Tambah unit test `authFetch`, `companyContext`, `sessionStorage`, static CSP guard (`langPath`, `dist/index.html`), dan component test alur kritis.

#### `SiDANDI-Field` — PWA (8 High)
- **`[HIGH-FLD-01]`** **`FE-4` Belum Menyertakan `data_correction` Siklus Reopen (`OOD-FE-2`)** (`AdminHrPage.tsx:1-659`): *Solusi:* Lacak record yang dibuka ulang dan tampilkan kartu `submitDataCorrection` dengan `expectedRevisionNo`.
- **`[HIGH-FLD-02]`** **Dropdown Perusahaan `AdminHrPage` Menyesatkan** (`AdminHrPage.tsx:84-91, 355-420` vs `server/routes/fieldAttendance.mjs:1683-1895`): Backend mengabaikan `X-Company-Id` pada `/summary` & `/attendances` dan dropdown memuat perusahaan non-admin. *Solusi:* Tambah filter `companyId` terverifikasi di backend + filter dropdown khusus `effectiveRole === 'admin'`.
- **`[HIGH-FLD-03]`** **Kebocoran & Hapus Lintas-User Antrean IndexedDB di Perangkat Bersama** (`indexedDb.ts:114-135`, `OfflineQueueFallbackPanel.tsx:51-63`): Saat `/me` `503`, User B melihat & dapat menghapus antrean offline User A. *Solusi:* IndexedDB v3 dengan `username` wajib (`OOD-FIELD-OFFLINE-STATE-MACHINE`).
- **`[HIGH-FLD-04]`** **Offline `check_in -> check_out` Terblokir** (`attendanceState.ts:167-230, 355-371`): *Solusi:* Akui `pending_sync check_in` (`<= 18` jam) di `deriveTodayAttendanceSummary`.
- **`[HIGH-FLD-05]`** **`CheckInPage` `overflow: hidden` Memotong Tombol Saat Queue/Banner Muncul** (`field-shell.css:1412-1504`): *Solusi:* Izinkan `overflow-y: auto` pada `.field-shell--fixed .card--primary` saat konten melampaui viewport.
- **`[HIGH-FLD-06]`** **Service Worker Mem-Precache `face-api.esm-*.js` (1.3 MB) Secara Eager** (`vite.config.ts:114-121`): *Solusi:* Kecualikan chunk `face-api` dari `PRECACHE_URLS` (cache on-demand saat scan pertama).
- **`[HIGH-FLD-07]`** **`biometricFaceEngine.ts` Menjalankan ResNet 6.3 MB Setiap 220ms Selama Liveness** (`biometricFaceEngine.ts:104-153`): *Solusi:* Jalankan detector+landmark ringan di loop liveness; ekstrak descriptor **sekali** setelah liveness lulus.
- **`[HIGH-FLD-08]`** **`tests/` Dikecualikan dari `tsc` & `eslint` + Mock Palsu Menutupi Bug Produksi** (`tsconfig.app.json:32`, `eslint.config.js:11`): *Solusi:* Tambah `tsconfig.test.json`, masukkan `tests/` ke ESLint, tambah uji `indexedDb.ts`, liveness, & interaksi `AdminHrPage`/`TwoFactorSetupGate`.

#### `SiDANDI-Mobile` (`Monitor` — 8 High)
- **`[HIGH-MON-01]`** **Default Cleartext `http://192.168.1.10:3001`, EAS Tanpa `env`, & Override `http://` di Produksi** (`src/config/env.ts:4-6`, `eas.json:10-21`, `LoginScreen.tsx:125-135`): *Solusi:* Pin HTTPS di `env.ts`/`eas.json`, blokir `http://` & kunci editor server khusus `__DEV__` (`OOD-MON-ENDPOINT-SECURITY`).
- **`[HIGH-MON-02]`** **Zombie Session Pasca Ganti Password / Nonaktif 2FA** (`ProfilScreen.tsx:195-274`): *Solusi:* Bersihkan sesi lokal segera dengan pesan informatif tanpa memicu banner palsu "perangkat lain".
- **`[HIGH-MON-03]`** **Drift Otorisasi KSO, Hapus Kontak WA, & Merge Global `/api/accounts` di `ProfilScreen`** (`ApprovalScreen.tsx:105-112`, `DirektoriScreen.tsx:243-279`, `ProfilScreen.tsx:71-78`): *Solusi:* Selaraskan guard KSO/self-approval, hapus `no_hp`/`telepon` saat hapus WA, dan hapus panggilan `/api/accounts` global dari `ProfilScreen`.
- **`[HIGH-MON-04]`** **Offline & `503` Maintenance Rusak + Error Ditelan Diam-Diam** (`AppContext.tsx:95-100`, `ProfilScreen.tsx:71-82`): *Solusi:* Interceptor global `onNetworkError`/`onServiceUnavailable` di `SiDandiApiClient` + UI error & CTA `Coba Lagi`.
- **`[HIGH-MON-05]`** **Buffering Biner 2× RAM (~50 MB), Tanpa Pembatalan, & Tanpa `ETag`/`304`** (`client.ts:135-149`, `fileActions.ts:29-47`, `ArsipScreen.tsx:111-154`): *Solusi:* Streaming `File.downloadFileAsync` + `ETag`/`If-None-Match` + `AbortController` (`OOD-R2-LIFECYCLE`).
- **`[HIGH-MON-06]`** **List Tanpa Virtualisasi (`ScrollView` + `.map()`) & Unmount/Refetch Tiap Pindah Tab** (`ArsipScreen.tsx:208-265`, `DirektoriScreen.tsx:320-451`, `App.tsx:48-54`): *Solusi:* Migrasi ke `FlatList` + cache ringan per tenant.
- **`[HIGH-MON-07]`** **Target Sentuh `< 44dp` & Kontras WCAG AA Gagal (1.92:1)** (`TopBar.tsx:160-190`, `SortBar.tsx:113-122`, `ApprovalScreen.tsx:257-276`, `colors.ts:31-75`): *Solusi:* Standarkan `minHeight: 44` / `hitSlop` & gelapkan background tombol semantik (`>= 4.5:1`).
- **`[HIGH-MON-08]`** **`typecheck` Gagal (`node_modules` Absen) & Test Minim (10 Test Mock SDK)** (`package.json:12-13`, `tests/mvp-backend-sdk.test.ts`): *Solusi:* Jalankan `npm ci` & tambah suite test kontrak AUD-1..5A, tenant switch, logout cache wipe, & PDF download.

---

### C. MEDIUM (30 Temuan)

- **`SiDANDI` BE (8):** `MED-BE-01` inkonsistensi `'shared'` di `archive.mjs:426,703-727`; `MED-BE-02` PII `employeeDocs` tanpa RBAC baca & tanpa audit `data_plane_audit_logs` (`employeeDocs.mjs:348-369`); `MED-BE-03` map tak terbatas (`fileLocks`/`SESSIONS`/`TOTP_LAST_USED_STEP`), L2 thundering herd, tanpa TTL R2 `pdf-cache/` & `staged` `field_media`, buffering 25 MB `employeeDocs`; `MED-BE-04` state-machine `elevations`/`loans`, race `cv-values`, `FOR UPDATE` tanpa `ORDER BY` di `timesheets/*-batch`, `bulk-import` tanpa cap; `MED-BE-05` indeks komposit tenant hilang & tanpa paginasi `employees`/`projects`; `MED-BE-06` Gemini `?key=` di query string & `res.json()` di luar `withTimeout` (`aiLab.mjs:88-262`); `MED-BE-07` inkonsistensi role `tenant-dev` & bug case `'Templates/'` / `'ALLOWED_ORIGINS'` di Dev Console (`infrastructure.mjs:28,133`); `MED-BE-08` pre-auth `readRawBody` `/api/templates/folder`, timestamp bebas di `/api/activity-logs`, masking error R2 sebagai `404`.
- **`SiDANDI` Web FE (6):** `MED-FE-01` dead-end CTA `Timesheet` untuk non-DEV (`DashboardPage.tsx:325-335`); `MED-FE-02` sisa hardcode `nkp`/`phl` (`ArsipPage.tsx:223-259`, `KeamananAuthPage.tsx:104-107`, `EmployeeFormDialog.tsx:165-180`); `MED-FE-03` 534 LOC file mati (`StoreGate.tsx`, `store.ts`, `pages/dev/*`) & phantom event listeners; `MED-FE-04` leak `URL.createObjectURL` di `ArsipPage.tsx:360` & 18 halaman permanen di DOM (`visitedPages`); `MED-FE-05` 1.225 inline `style={{}}` & `innerHTML`/`window.open` tanpa `noopener`; `MED-FE-06` drift `AGENTS.md` & toggle tema Sidebar vs Profil tidak sinkron.
- **`SiDANDI-Field` (8):** `MED-FLD-01` `/sync/batch` potong `>50` tanpa chunk loop; `MED-FLD-02` lease 15 dtk tanpa heartbeat; `MED-FLD-03` `retrySnapshot` terbuang pada `503`/`UNSAFE_RETRY_SKIPPED`; `MED-FLD-04` 7-tab bottom nav sempit di `360px` (`50.85px`/`10px`); `MED-FLD-05` kontras outdoor mode terang gagal WCAG AA (`tokens.css:17-45`); `MED-FLD-06` flash empty state offline->online & `/me` `503` dikira akses ditolak di `TeamEntryPage`/`SupervisorReviewPage` + timezone `localDatetime`; `MED-FLD-07` kelas CSS `.kv-row__key`/`.card__meta` tak terdefinisi & konflik `.card + .card`; `MED-FLD-08` `clearTrustedDeviceToken` belum terhubung di UI Profil.
- **`SiDANDI-Mobile` (8):** `MED-MON-01` 5 method SDK mati & upload Base64 lama; `MED-MON-02` `deviceToken` global tidak per-username; `MED-MON-03` modal 2FA abaikan `otpauthUri` & tidak bersihkan secret saat dismiss; `MED-MON-04` teardown heartbeat tiap pindah tab & skeleton flash `refreshing={false}`; `MED-MON-05` leak timer health fetch & bug dark mode kartu server login; `MED-MON-06` dead-end dokumen terbaru Beranda & query Direktori; `MED-MON-07` gating PII WA hanya di client; `MED-MON-08` drift dokumen, aset SVG 213 KB, & penamaan `Mobile` vs `Monitor`.

### D. LOW (13 Temuan)

- **`SiDANDI` (6):** Envelope error legacy `{ error }` vs `{ ok, code, error }`; orphan `tools/apply-storage-migration.mjs`, `README-MIGRASI-STORAGE.md`, stale `.env.example`/`render.yaml`, `package.json` `test:e2e` kosong, `reset-password.mjs` case-sensitive; `masterData.mjs` tanpa test & batas panjang; `OnlineUsersPage` tanpa prop `activeCompanyId`; 5 duplikat date formatter; Google Fonts eksternal di `index.html`.
- **`SiDANDI-Field` (4):** Direktori kosong `src/features/` & dead `src/domain/environment.ts`; duplikasi parser/kamera/`getInitials`; drift `README.md` & `FE_ATTENDANCE_BLUEPRINT.md`; koneksi IDB per-operasi & belum ada QR SVG di `TwoFactorSetupGate`.
- **`SiDANDI-Mobile` (3):** Script `npm run web` gagal diam-diam di `SecureStore`; batas 400 arsip tanpa indikator; `PostLoginTransition` menunda tampilnya error boot hingga `2400ms`.

---

## 4. Keputusan `OOD-*` Baru (Status & Rekomendasi)

| ID `OOD-*` | Repo | Percabangan Arsitektur | Status / Rekomendasi | Pemicu Review |
| :--- | :--- | :--- | :--- | :--- |
| **`OOD-PII-RBAC-AUDIT`** | `SiDANDI` + `Monitor` | **A:** Batasi baca `employeeDocs` & WA `placeholders` khusus `admin`/`dev` atau pemilik `employee_id` + wajib audit `data_plane_audit_logs`.<br>**B:** Izinkan `user` baca `employeeDocs` (Tender Bundle) + audit wajib. | **`LOCKED — Option A`** *(Dikonfirmasi Owner 2026-12-12)* | Audit UU PDP / peran baru `hr`/`tender_staff`. |
| **`OOD-DB-FRESH-PROVISION`** | `SiDANDI` | **A:** Integrasi `bootstrapCoreTables()` di `db/migrate.mjs` + `db/020_schema_reconciliation.sql` + PG pool `max=10`, `statement_timeout=15s`.<br>**B:** Squash `001..019` ke 1 *baseline* SQL. | **Option A** *(100% aman bagi DB Supabase eksisting)* | Konkurensi `> 100` user / migrasi PgBouncer transaction mode. |
| **`OOD-FIELD-TENANT-HEADER-SCOPE`** | `SiDANDI` + `Field` | **A:** Backend `loadUserFieldContext` izinkan `X-Company-Id` di `memberships ∪ activeAssignmentCompanies` + filter `companyId` terverifikasi di `/summary` & `/attendances`.<br>**B:** FE hilangkan `X-Company-Id` bila non-membership & hapus dropdown di `AdminHrPage`. | **Option A** *(menutup blokir PHL/KSO sekaligus memperbaiki `/summary`)* | Onboarding perusahaan ke-3. |
| **`OOD-AUTH-2FA-CLIENT-GATE`** | Semua 3 Repo | **A:** Blocking `TwoFaSetupGate` di Web Admin & Monitor + `POST /api/profile/2fa/verify` terbitkan `sidandi_field_rt` & `{ token, accessExpiresAt }` saat `clientType === 'field'`.<br>**B:** Paksa logout & re-login TOTP pasca aktivasi 2FA. | **Option A** *(UX konsisten di 3 klien & menutup logout paksa 14 mnt)* | Adopsi Passkeys/SSO IdP. |
| **`OOD-ADMIN-TESSERACT-LANG`** | `SiDANDI` | **A:** Self-host `ind`/`eng.traineddata.gz` di `/tesseract/lang/` + `langPath` same-origin.<br>**B:** Tambah `https://cdn.jsdelivr.net` ke `connect-src`. | **Option A** *(jaga `OOD-ADMIN-CSP` zero-CDN)* | OCR pindah ke server / bahasa baru. |
| **`OOD-SHARED-ENTITY-GOV`** | `SiDANDI` + `Monitor` | **A:** Proyek `'shared'` khusus admin multi-company; `archive_documents` strict 1 `company_id` + `?scope=active` pada `GET /api/archive`.<br>**B:** Tabel relasi `project_companies`. | **Option A** *(tepat untuk 2 PT NKP+PHL)* | Penambahan perusahaan ke-3. |
| **`OOD-R2-LIFECYCLE`** | `SiDANDI` + `Monitor` | **A:** Key R2 arsip immutabel berversi + Lifecycle Rule 30 hari `pdf-cache/` + sweep 24 jam `staged` `field_media` + streaming `File.downloadFileAsync` & `ETag` di Monitor.<br>**B:** Presigned direct-to-R2 upload. | **Option A** *(menutup overwrite & RAM spike tanpa rombak UX)* | Upload `>10 MB` konkuren `>5` atau RSS Render `>1.2 GB`. |
| **`OOD-FIELD-OFFLINE-STATE-MACHINE`** | `SiDANDI-Field` | **A:** IndexedDB v3 ber-scope `username` + dukung offline `check_in -> check_out` (`<=18` jam).<br>**B:** Wipe IDB saat logout & tetap blokir offline `check_out`. | **Option A** *(aman untuk HP bersama & nol data hilang)* | Penambahan offline timesheet. |
| **`OOD-MON-ENDPOINT-SECURITY`** | `SiDANDI-Mobile` | **A:** Pin HTTPS di `eas.json` & `env.ts`; blokir `http://` & kunci editor server khusus `__DEV__`.<br>**B:** Allowlist origin HTTPS tertandatangani. | **Option A** *(anti-MITM & build EAS siap pakai)* | Deployment on-premise multi-tenant. |
| **`OOD-FIELD-NAV-OVERFLOW`** | `SiDANDI-Field` | **A:** Mobile bottom nav `<768px` maks 5 tab (hub `Kelola` untuk Catat/Review/Admin); sidebar desktop tetap 7 tautan.<br>**B:** Pertahankan 7 tab dengan scroll horizontal. | **Option A** *(keterbacaan outdoor optimal di `360px`)* | Penambahan modul lapangan baru. |
| **`OOD-ADMIN-MONOLITH-STATE`** | `SiDANDI` | **A:** Konsolidasi `httpClient.ts` + ekstrak hook dokumen bersama + LRU `visitedPages` (`<=3`) + split bertahap 4 monolit & `style.css` disertai Vitest/Testing Library.<br>**B:** Patch taktis tanpa dekomposisi. | **Option A** *(keberlanjutan jangka panjang & kurangi beban RAM)* | Penambahan modul dokumen baru / migrasi Strict `style-src`. |

---

## 5. Rencana Aksi Perbaikan Inkremental (`Gate AUDIT-1` s/d `Gate AUDIT-6`)

> **Standar Kelulusan Tiap Sub-Gate:** Wajib lulus 100% *automated tests* (`test`, `typecheck`, `lint`, `build`) + `/preview-fe` (untuk gate UI) + **Audit Pasca-Implementasi independen (`qa-reviewer = VERDICT: PASS`)** sebelum *commit* & *push*.

1. **`Gate AUDIT-1` — P0 Cross-Repo Blocker (`SiDANDI` + `SiDANDI-Field`)**
   - *Prasyarat OOD:* `OOD-DB-FRESH-PROVISION`, `OOD-FIELD-TENANT-HEADER-SCOPE`, `OOD-AUTH-2FA-CLIENT-GATE`, `OOD-ADMIN-TESSERACT-LANG`.
   - *Lingkup:* Fix fresh-DB `db/migrate.mjs` + `db/020_schema_reconciliation.sql` (`CRIT-01`), persist `sessions.access_expires_at` (`HIGH-BE-02`), perluas `X-Company-Id` Field + filter `/summary` & `/attendances` (`CRIT-05`, `HIGH-FLD-02`), terbitkan refresh cookie pasca-verify 2FA (`CRIT-06`), blocking `TwoFaSetupGate` Web Admin (`CRIT-02`), self-host Tesseract `langPath` (`CRIT-03`), fix parsing objek `attendanceBreakdown` & tambah `data_correction` siklus reopen di `AdminHrPage` (`CRIT-04`, `HIGH-FLD-01`).
2. **`Gate AUDIT-2` — P0 `SiDANDI Monitor` (`SiDANDI-Mobile`) Resuscitation & Contract Parity**
   - *Prasyarat OOD:* `OOD-MON-ENDPOINT-SECURITY`, `OOD-AUTH-2FA-CLIENT-GATE`, `OOD-R2-LIFECYCLE`, `OOD-SHARED-ENTITY-GOV`.
   - *Lingkup:* Tutup `CRIT-07..11` (hapus default `'nkp'` & retry `403`, `Setup2faScreen`, namespace+wipe cache & fix `.pdf` download, isolasi switch tenant arsip, `ApiError.code` + `429 Retry-After`) & `HIGH-MON-01..05, 08` (HTTPS EAS, zombie session, KSO/WA/hapus `/api/accounts` merge, banner offline/503, streaming `File.downloadFileAsync` + `ETag` + `AbortController`, `npm ci` + suite test kontrak).
3. **`Gate AUDIT-3` — Backend Security, Atomisitas R2/DB, PG Pool & SRE (`SiDANDI`)**
   - *Prasyarat OOD:* `OOD-SHARED-ENTITY-GOV`, `OOD-R2-LIFECYCLE`, `OOD-PII-RBAC-AUDIT = Option A (LOCKED)`.
   - *Lingkup:* Isolasi `/api/ai/usage` & `/api/ai/chat` (`HIGH-BE-01`), kunci mutasi proyek `'shared'` (`HIGH-BE-03`), batasi baca `employeeDocs` + WA `placeholders` khusus `admin`/`dev`/pemilik `employee_id` & wajib audit PII/biometrik ke `data_plane_audit_logs` (`MED-BE-02`, `MED-MON-07`), fix 4 `decodeURIComponent` (`HIGH-BE-08`), async `scrypt` + rate-limit per-IP login (`HIGH-BE-05`), PG pool `max=10` + `statement_timeout` + dedup `resolveIdentity`/dashboard (`HIGH-BE-04`), kecualikan `sidandi-lo-profile` dari cleanup (`HIGH-BE-07`), immutable key R2 `archive.mjs`/`templates.mjs` (`HIGH-BE-06`), perbaikan `aiLab.mjs` & Dev Console (`MED-BE-06..08`).
4. **`Gate AUDIT-4` — `SiDANDI-Field` Offline Resilience, Performa Biometrik & UX Outdoor**
   - *Prasyarat OOD:* `OOD-FIELD-OFFLINE-STATE-MACHINE`, `OOD-FIELD-NAV-OVERFLOW`.
   - *Lingkup:* IDB v3 ber-scope `username` + offline `check_in -> check_out` (`HIGH-FLD-03..04`), chunking `>50` `/sync/batch` + lease heartbeat 45s + preserve `retrySnapshot` `503` (`MED-FLD-01..03`), exclude `face-api` dari SW precache (`HIGH-FLD-06`), pisahkan detector vs ResNet di `biometricFaceEngine.ts` (`HIGH-FLD-07`), fix scroll `CheckInPage` (`HIGH-FLD-05`), 5-tab mobile + hub `Kelola` (`MED-FLD-04`), kontras outdoor WCAG AA & CSS fix (`MED-FLD-05..08`), serta `tsconfig.test.json` + test IDB/UI (`HIGH-FLD-08`).
5. **`Gate AUDIT-5` — Web Admin UX States, Shared-PC Hygiene & Monitor Visual Polish (`SiDANDI` + `SiDANDI-Mobile`)**
   - *Lingkup:* Sapu PII/rekening `localStorage` saat logout (`HIGH-FE-01`), target sentuh `>= 44px` (`HIGH-FE-02`), 5 UI states lengkap + retry (`HIGH-FE-03`), fix `Timesheet` CTA, hardcode `nkp`/`phl`, 534 LOC kode mati, leak blob URL & LRU `visitedPages`, toggle tema sinkron, + test auth/context/CSP (`HIGH-FE-05`, `MED-FE-01..06`); di Monitor: `FlatList`, target sentuh `>= 44dp`, kontras WCAG AA, `deviceToken` per-user, `otpauthUri`, `RefreshControl`, & fix dark mode server login (`HIGH-MON-06..07`, `MED-MON-02..06`).
6. **`Gate AUDIT-6` — Sustainability, Modularisasi Monolit, State-Machine & Sync Dokumentasi (3 Repo)**
   - *Prasyarat OOD:* `OOD-ADMIN-MONOLITH-STATE`.
   - *Lingkup:* Konsolidasi `httpClient.ts` & dekomposisi bertahap 4 monolit dokumen Web Admin (`HIGH-FE-04`), state-machine `elevations`/`loans`/`cv-values`/`timesheets` batch (`MED-BE-04`), paginasi list & `sendApiError()` (`MED-BE-05`, `LOW-BE-01`), unit test `masterData.mjs`, hapus orphan files lintas-repo, dan sinkronisasi penuh dokumen (`AGENTS.md`, `README.md`, `ACTIVE_GATE.md`, `FE_ATTENDANCE_BLUEPRINT.md`, `MOBILE_UI_ARCHITECTURE.md`).
