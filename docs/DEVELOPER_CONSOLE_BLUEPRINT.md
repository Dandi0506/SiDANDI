# Blueprint Arsitektur & Rencana Implementasi: SiDANDI Enterprise Developer Console

> [!NOTE]
> Status Implementasi: Seluruh modul Control Plane Fase 0–5 (`server/dev/*`, `src/pages/DevConsolePage.tsx`) telah diimplementasikan dan diperkeras melalui Gate AUD-1..5A. Dokumen ini disinkronkan agar mencerminkan struktur modul backend, migrasi SQL `db/001..019.sql`, serta penghapusan `server-store.mjs` dan runtime boot DDL.

---

## 1. Hasil Audit & Arsitektur Aktual (`VERIFIED` Gate AUD-5A)

### 1.1 Stack & Infrastruktur Nyata (Produksi)
| Lapisan | Implementasi Saat Ini | Lokasi Sumber |
|---|---|---|
| **Runtime & Server** | Node.js HTTP native termodularisasi (`preview-server.mjs` + `server/routes/*` + `server/dev/*` + `server/{csp,totp,security,tenantIsolation,rateLimiter,dataPlaneAudit}.mjs`) | `preview-server.mjs`, `server/*` |
| **Deployment** | Render Web Service (Docker `node:22-bookworm-slim`, plan `standard`, image runtime bebas `src/`, `tests/`, `docs/`, `.agents/`) | `Dockerfile`, `.dockerignore`, `render.yaml` |
| **Database** | PostgreSQL (Supabase Session Pooler via `pg`, `DATABASE_SSL=verify-full`), RLS aktif tanpa policy publik, migrasi `db/001..019.sql` wajib sebelum boot (`OOD-DB-DDL-DEPRECATION`) | `db/001..019.sql`, `db/migrate.mjs`, `db/connect.mjs` |
| **Object Storage** | Cloudflare R2 (`@aws-sdk/client-s3`) dengan prefix terisolasi tenant (`templates/<companyId>/`, `TTD/<companyId>/`, `Archive/<companyId>/`, `Field/<companyId>/`) | `preview-server.mjs`, `server/routes/{templates,archive}.mjs` |
| **PDF Engine & Queue** | LibreOffice Writer (`soffice`) dengan antrean serial in-memory `pdfQueue` (`PDF_MAX_QUEUE=6`, konversi `.doc` ikut antrean) + validasi OOXML/anti-ZIP bomb | `server/pdfEngine.mjs`, `preview-server.mjs` |
| **AI Engine** | Ollama / OpenAI-compat dengan `AbortController` + retry/backoff + allowlist `modelOverride` di `ai.mjs` | `server/routes/ai.mjs`, `server/dev/aiLab.mjs` |
| **Security & Multi-Tenancy** | AES-256-GCM (`SIDANDI_ENCRYPTION_KEY`), token `scope=2fa_setup_only`, rate limiter bounded (`OOD-RATE-LIMIT`), `data_plane_audit_logs` + `correlationId`, Strict CSP Web Admin tanpa `'unsafe-inline'` `script-src` | `server/{security,csp,totp,dataPlaneAudit,rateLimiter}.mjs` |
| **Automated Tests** | Suite non-live eksplisit di `package.json` `scripts.test` (`OOD-3.2-5`) | `tests/*`, `package.json` |

### 1.2 Temuan Kritis Keamanan & Gap Control Plane vs Data Plane
1. **Over-privilege role `dev` di Data Plane:** Saat ini di `server/security.mjs` (`canMutateCompanyProject`, `canMutateCompanyEmployee`, `canResolveKsoLoanAction`) dan `preview-server.mjs` (`getUserCompanyMemberships`), role `dev` otomatis mendapat akses penuh ke NKP & PHL. Untuk menjaga prinsip *Control Plane ≠ Data Plane*, **Developer Console wajib memblokir akses pembacaan isi dokumen arsip (`Archive/*`), isi `kv_user`, password hash, dan `totp_secret`**—hanya mengekspos metadata agregat dan metrik teknis.
2. **Audit Log Immutable (`dev_audit_logs` & `data_plane_audit_logs`):** File legacy `server-store.mjs` telah dihapus permanen, `POST /api/activity-logs/clear` diblokir `403`, dan audit Control Plane (`dev_audit_logs`, `db/006`) serta Data Plane (`data_plane_audit_logs`, `db/018`) bersifat *append-only* via trigger PostgreSQL.
3. **Kejujuran Infrastruktur (Anti-Dummy Data):** Beberapa komponen enterprise seperti **External Cache (Redis)**, **Webhook Broker**, **RAG Vector Store**, dan **Background Worker Queue (BullMQ)** belum digunakan di SiDANDI saat ini. Sesuai prinsip *"jangan menampilkan data dummy sebagai data produksi"*, setiap inspektor harus:
   - Menampilkan **data produksi nyata** untuk komponen yang benar-benar berjalan (PostgreSQL, R2, in-memory session/rate-limit cache, `pdfQueue`, `setInterval` scheduler, Ollama).
   - Menampilkan status eksplisit **`Tidak Terkonfigurasi / Tidak Aktif`** (disertai panduan aktivasi bila relevan) untuk subsistem opsional yang memang belum dipasang.
4. **Ukuran `preview-server.mjs` (5.199 baris):** Menambah puluhan endpoint Developer Console langsung di dalam `preview-server.mjs` berisiko tinggi menimbulkan regresi. Seluruh backend Developer Console **wajib dimodularisasi ke folder `server/dev/`** dan dipasang lewat 1 titik delegasi (`if (pathname.startsWith('/api/dev/')) ...`).

---

## 2. Arsitektur Control Plane vs Data Plane

```mermaid
flowchart LR
    subgraph Client["Frontend (React + Vite)"]
        AppUI["Data Plane UI\n(Pegawai, Proyek, Dokumen, Arsip)"]
        DevUI["Control Plane UI\n(Developer Console / Workbench)\nKhusus role DEV"]
    end

    subgraph Guard["Security Boundary"]
        AuthN["requireDevControlPlane()\n+ Strict Role DEV\n+ Optional 2FA Freshness\n+ Rate Limit"]
        Audit["Immutable dev_audit_logs\n(Append-Only, No Delete)"]
        Confirm["Two-Step Confirmation\n(Ketik Frasa + Alasan Wajib\nuntuk Aksi Berisiko Tinggi)"]
    end

    subgraph Backend["Backend Modular"]
        DataAPI["Existing Data Plane APIs\n(/api/employees, /api/archive, ...)"]
        DevAPI["Isolated Control Plane APIs\nserver/dev/* (/api/dev/*)"]
    end

    subgraph Infra["Infrastruktur Eksisting"]
        PG[(PostgreSQL / Supabase\nMetadata & pg_stat ONLY)]
        R2[(Cloudflare R2\nPrefix & Size Stats ONLY)]
        Mem["In-Memory Telemetry Ring\n(Logs, Errors, Latency, pdfQueue)"]
        AI["Ollama Runtime"]
    end

    AppUI --> DataAPI
    DevUI --> AuthN
    AuthN --> Confirm
    Confirm --> DevAPI
    DevAPI --> Audit
    DevAPI -. "Metadata / Read-Only / Safe Ops" .-> PG
    DevAPI -. "List Keys & Prefix Stats\n(No Archive Content Read)" .-> R2
    DevAPI --> Mem
    DevAPI --> AI
```

### Aturan Keras Privasi & Keamanan Control Plane (`/api/dev/*`)
- **Zero Operational Content Leakage:** Endpoint `/api/dev/db/*` hanya membaca katalog sistem (`pg_stat_user_tables`, `pg_stat_activity`, `pg_database_size`, `schema_migrations`, informasi kolom/index) — **tidak pernah** menyediakan SQL arbitrary query ke tabel operasional (`employees`, `projects`, `archive_documents`, `kv_user`, `user_2fa`).
- **Zero R2 Secret/Document Leakage:** Endpoint `/api/dev/r2/*` hanya menampilkan ringkasan per prefix (`Templates/`, `TTD/`, `Archive/nkp/`, `Archive/phl/`), jumlah objek, total byte, dan deteksi *orphan objects* — **tidak menyediakan** endpoint unduh/pratinjau isi dokumen `Archive/*`.
- **Zero Secret Exposure:** Environment Inspector hanya menampilkan **nama key** dan status **`TERISI` / `KOSONG`** (atau nilai non-sensitif seperti `NODE_ENV`, `PORT`, `TRUST_PROXY`, `SESSION_TTL_HOURS`, `OLLAMA_MODEL`) berdasarkan **allowlist eksplisit**, bukan denylist.
- **Konfirmasi Berlapis untuk Operasi Berisiko Tinggi:** Aksi seperti *Maintenance Mode*, *Revoke Session*, *Storage Orphan Cleanup*, dan *Feature Flag Override* wajib memakai modal konfirmasi 2 langkah (ketik frasa konfirmasi + isi alasan wajib) dan langsung tercatat di `dev_audit_logs`.

---

## 3. Pemetaan Anti-Duplikasi (Existing vs Modul Developer Console)

| # | Modul Developer Console | Sudah Ada di SiDANDI | Celah / Yang Perlu Dibangun di Control Plane |
|---|---|---|---|
| **1** | **Overview & System Health** | `GET /api/health`, `GET /api/diag` (RSS, heap, uptime, pdf engine, DB ping, R2 ping, template count) | Agregasi status Frontend build, Backend, PostgreSQL pool stats, R2 latency, Ollama status, Event Loop lag, dan ringkasan error 1 jam terakhir di 1 dashboard. |
| **2** | **Observability** | `console.error` / `dbWarn`, `pdfQueue` (`pdfQueueLength`), `setInterval` session cleanup | Ring buffer in-memory (maks 500 entri, zero-disk overhead) untuk **Application Logs**, **Error Tracker** (dedup by fingerprint + stack trace), **Performance Profiler** (ringkasan latency P50/P95 per route), **PDF Job Queue Monitor** (active/queued/completed/failed), dan **Background Task Monitor** (status timer cleanup & last run). |
| **3** | **Infrastructure Inspector** | `pg` Pool, `r2Client`, `SESSIONS`/`LOGIN_FAILS`/`ONLINE_USERS` maps, `schema_migrations`, env vars | **PG Inspector** (ukuran DB, tabel, row estimate, koneksi aktif, index usage), **R2 Inspector** (distribusi objek & ukuran per prefix + cek orphan), **API Explorer** (katalog seluruh route `/api/*` + tester aman untuk GET/read-only), **Cache Inspector** (statistik map in-memory `SESSIONS`, `ONLINE_USERS`, `LOGIN_FAILS`, `AI_LAST_REQUEST_AT`), **Env Config Inspector** (allowlist non-secret), **Webhook Inspector** (status *Belum Terkonfigurasi* + registrasi log jika nanti ditambahkan). |
| **4** | **Security Center** | `KeamananAuthPage` (2FA policies, JIT elevation, company access), `OnlineUsersPage`, `buatAkunPage`, `activity_logs` | **Jangan duplikasi halaman existing**—tautkan langsung ke `KeamananAuthPage` & `buatAkunPage`. Tambahkan yang belum ada: **Security Event Viewer** (login gagal, 401/403, rate-limit hit, session replaced), **Session Inspector** (daftar sesi aktif web/mobile per user + tombol *Revoke* berkonfirmasi), **Permission Simulator** (uji matriks `server/security.mjs` secara dry-run untuk kombinasi `role × company × JIT × resource`), **JIT Privilege Monitor** (ringkasan elevasi aktif & riwayat), **Audit Trail Viewer** (pembaca `activity_logs` + `dev_audit_logs` dari server, bukan `localStorage`). |
| **5** | **AI Laboratory** | `/api/ai/status`, `/api/ai/usage`, `/api/ai/chat`, `buildSidandiSystemPrompt` | **Model Registry** (daftar model Ollama + parameter aktif `num_ctx`/`num_predict`), **Prompt Playground** (uji system prompt + mode tanpa menyentuh data produksi), **Token & Latency Monitor** (rekam `prompt_eval_count`, `eval_count`, durasi ms ke tabel/ring buffer), **Agent Execution Trace & Tool Call Inspector** (rekam navigasi/aksi JSON yang dihasilkan AI), **AI Evaluation & Regression Testing** (jalankan test suite prompt terukur secara manual), **RAG Inspector** (tampilkan status jujur *Prompt Context Injection via Template Catalog — Vector RAG belum aktif*). |
| **6** | **Development Tools** | `db/migrate.mjs` (`schema_migrations`), `package.json`, `setInterval` | **Feature Flags** (tabel `dev_feature_flags` untuk toggle fitur non-kritis per environment/global), **Version & Dependency Manager** (baca `package.json` + versi Node/Vite/PG/LibreOffice aktual), **Migration Monitor** (baca tabel `schema_migrations` vs daftar file `db/*.sql`), **Scheduler Monitor** (jadwal & eksekusi terakhir task periodik), **Release Notes** (metadata build/commit atau changelog terstruktur). |
| **7** | **System Operations** | `GET /api/diag`, `tools/apply-storage-migration.mjs` | **Maintenance Mode** (flag global di DB/memory yang mengembalikan `503` rapi ke non-DEV sementara DEV tetap bisa masuk Console, wajib konfirmasi berlapis), **Storage Cleanup** (dry-run deteksi file sementara PDF / orphan R2 sebelum eksekusi berkonfirmasi), **System Diagnostics** (one-click self-check DB + R2 + LibreOffice + Encryption Key + CORS + RLS), **Deployment History** (catat setiap boot server di tabel `dev_deployments` dengan commit/version/timestamp), **Backup & Recovery Center** (tampilkan panduan & verifikasi konektivitas Supabase/R2 snapshot + status *Managed by Supabase/Render* tanpa klaim palsu). |

---

## 4. Rencana Struktur File & Skema Database

### 4.1 Struktur Modular Backend (`server/dev/`)
```text
server/
├── security.mjs                  # (Existing) Tambah helper requireDevControlPlane + simulator export
└── dev/
    ├── index.mjs                 # Router utama /api/dev/* + guard DEV + audit wrapper
    ├── telemetry.mjs             # Ring buffer in-memory: HTTP profiler, error tracker, app logs, task monitor
    ├── health.mjs                # Modul 1: System Health & Self-Diagnostics
    ├── infrastructure.mjs        # Modul 3: PG Inspector, R2 Inspector, Cache, Env Allowlist, Route Catalog
    ├── securityCenter.mjs        # Modul 4: Security Events, Session Inspector/Revoke, Permission Simulator, Audit Viewer
    ├── aiLab.mjs                 # Modul 5: Model Registry, Playground, Token/Latency Trace, Regression Runner
    ├── devTools.mjs              # Modul 6: Feature Flags, Migration Monitor, Dependencies, Scheduler, Release Notes
    └── operations.mjs            # Modul 7: Maintenance Mode, Deployment History, Storage Cleanup (Dry-Run + Confirm)
```

### 4.2 Struktur Frontend (`src/pages/dev/`)
- Satu entry menu baru di bawah section **Developer** pada `Sidebar.tsx`: **`Developer Console`** (`page === 'dev-console'`, lazy-loaded khusus `isDev`).
- Menggunakan layout **Open-Canvas Enterprise** yang konsisten dengan SiDANDI (sub-tab 7 modul di bagian atas/samping kiri dalam halaman, gaya input Hybrid, tabel bersih, modal konfirmasi berlapis yang seragam, skeleton loading per tab).
- Tautan pintas (*quick links*) dari tab Security Center ke `KeamananAuthPage` dan `buatAkunPage` agar tidak terjadi duplikasi UI.

### 4.3 Migrasi Database Baru (`db/006_dev_console.sql`)
Hanya menambahkan tabel Control Plane (semua mengaktifkan **RLS tanpa policy publik**):
1. `dev_audit_logs` (*append-only*: `id`, `created_at`, `actor`, `action`, `target`, `reason`, `risk_level`, `meta_json`, `ip_hash`).
2. `dev_feature_flags` (`key` PK, `enabled`, `description`, `scope`, `updated_at`, `updated_by`).
3. `dev_deployments` (`id`, `started_at`, `app_version`, `node_version`, `git_commit`, `environment`, `status`).
4. `dev_ai_traces` (opsional/terbatas retensi 500 baris terbaru: `id`, `created_at`, `mode`, `model`, `prompt_tokens`, `completion_tokens`, `latency_ms`, `has_action`, `status` — **tanpa menyimpan isi percakapan rahasia user**).

---

## 5. Roadmap Implementasi Bertahap (Prioritas & Risiko)

> [!TIP]
> Setiap fase berdiri sendiri, teruji oleh `npm run build` + `npm test` + negative security test (memastikan role `admin`/`user` selalu mendapat `403` pada semua `/api/dev/*`), sehingga aman di-deploy bertahap tanpa risiko regresi.

| Fase | Lingkup Modul | Nilai Bisnis / Teknis | Tingkat Risiko | Dependensi |
|---|---|---|---|---|
| **Fase 0 — Fondasi & Guard** | Migrasi `db/006_dev_console.sql`, `server/dev/index.mjs`, `requireDevControlPlane`, `dev_audit_logs` immutable, shell UI `DevConsolePage.tsx` (7 tab) + route `dev-console`, negative RBAC tests (`user`/`admin` → `403`). | Pondasi isolasi Control Plane yang aman & modular. | **Rendah** | Tidak ada |
| **Fase 1 — Overview, Health & Diagnostics** | **Modul 1** (System Health Monitor: Frontend, Backend, PG Pool, R2, LibreOffice, Ollama, Memory, Uptime, Event Loop) + **System Diagnostics** (self-check RLS, Encryption Key, CORS, R2, PDF) + **Deployment History** (auto-record saat boot). | Visibilitas kesehatan sistem instan untuk troubleshooting produksi. | **Rendah** (Read-only) | Fase 0 |
| **Fase 2 — Observability** | **Modul 2** (`server/dev/telemetry.mjs` hook ringan di request/error/pdfQueue/timers): Application Logs, Error Tracker (grouped by fingerprint), Performance Profiler (P50/P95 per route), PDF Job Queue & Background Task Monitor. | Deteksi bottleneck & bug produksi secara real-time tanpa tool eksternal. | **Rendah–Sedang** (Pastikan ring buffer bounded agar tidak bocor memori) | Fase 0 |
| **Fase 3 — Infrastructure Inspector & Dev Tools** | **Modul 3** (PG Metadata Inspector, R2 Prefix Stats, In-Memory Cache Inspector, Env Allowlist Inspector, API Route Catalog & Read-Only Explorer, Webhook status) + **Modul 6** (Migration Monitor, Version & Dependency Manager, Feature Flags, Scheduler Monitor, Release Notes). | Audit infrastruktur & konfigurasi cepat tanpa SSH/CLI manual. | **Sedang** (Wajib ketat allowlist env & zero content leakage R2/DB) | Fase 0, Fase 2 |
| **Fase 4 — Security Center** | **Modul 4**: Security Event Viewer (login fail, 401/403, rate-limit), Session Inspector + Revoke Session (konfirmasi 2 langkah), Permission Simulator (dry-run `server/security.mjs`), JIT Privilege Monitor, Server-backed Audit Trail Viewer (`activity_logs` + `dev_audit_logs`), serta tautan cepat ke `KeamananAuthPage`. | Pengawasan keamanan & simulasi RBAC multi-tenant NKP/PHL secara presisi. | **Sedang–Tinggi** (Aksi revoke sesi & audit sensitif) | Fase 0, Fase 2 |
| **Fase 5 — AI Laboratory & System Operations** | **Modul 5** (Model Registry, Prompt Playground terisolasi, Token & Latency Monitor, Agent/Action Trace, AI Regression Test Suite, RAG status transparan) + **Modul 7** (Maintenance Mode dengan bypass DEV + konfirmasi 2 langkah, Storage Orphan Cleanup dry-run → eksekusi berkonfirmasi, Backup/Recovery status). | Eksperimen AI terkendali & operasi pemeliharaan produksi yang aman. | **Tinggi** (Maintenance Mode & Storage Cleanup berdampak langsung ke pengguna) | Fase 0–4 |

---

## 6. Keputusan Desain yang Perlu Konfirmasi Anda Sebelum Mulai Coding

Sebelum masuk ke **Fase 0**, mohon konfirmasi 3 keputusan penting berikut:
1. **Batasan Akses DEV pada Data Operasional Existing:** Apakah untuk saat ini perubahan pembatasan privasi hanya diterapkan pada **endpoint baru `/api/dev/*`** (agar alur existing DEV di halaman lain tidak tiba-tiba berubah), atau Anda juga ingin sekaligus memperketat `POST /api/activity-logs/clear` agar audit log existing tidak bisa dihapus?
2. **Akses Mobile untuk Developer Console:** Apakah Developer Console ini **khusus SiDANDI Web (desktop)**, atau nanti juga ingin ringkasan *System Health* singkat di **SiDANDI Mobile** khusus role DEV?
3. **Urutan Eksekusi:** Apakah kita mulai dari **Fase 0 + Fase 1** dulu (fondasi keamanan + Overview, System Health & Diagnostics), lalu kita review hasilnya bersama sebelum lanjut ke Fase 2–5?
