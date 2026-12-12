# AGENTS.md — Panduan, Rules & Memori Proyek SiDANDI

File ini berisi aturan kerja, standar desain, prinsip arsitektur, dan status progres proyek **SiDANDI** (Web & Mobile) agar setiap sesi pengembangan di perangkat mana pun tetap konsisten.

---

## 1. Komunikasi & Alur Kerja
- **Bahasa:** Selalu berkomunikasi dengan pengguna dalam **Bahasa Indonesia** yang ringkas, jelas, dan langsung ke inti.
- **Anti-Dummy Data:** Jangan pernah menampilkan data simulasi/dummy sebagai data produksi. Jika suatu subsistem belum terkonfigurasi, tampilkan status jujur (`Belum Aktif` / `Unconfigured`).
- **Verifikasi Wajib Sebelum Push:**
  - **SiDANDI Web (`Dandi0506/SiDANDI`):** Wajib lulus `npm run build` (`tsc -b && vite build`, `noUnusedLocals: true` — hindari error `TS6133` saat Docker build di Render), `npm run lint` (`0` error & `0` warning), dan `npm test`.
  - **SiDANDI Field PWA (`SiDANDI-Field`):** Wajib lulus `npm run typecheck`, `npm run lint`, `npm test`, dan `npm run build`.
  - **SiDANDI Mobile (`Dandi0506/SiDANDI-Mobile`):** Wajib lulus `npm run typecheck` (`tsc --noEmit`) dan `npm test`.

---

## 2. Identitas Brand & Standar UI/UX (Web & Mobile)
- **Palet Warna Resmi 60-30-10 (Wajib Dipertahankan):**
  - **Tema Gelap:** 60% Charcoal Slate (`#2B2D31`) · 30% Sandstone (`#D2C6B4`) · 10% Electric Cyan (`#00E2F2`).
  - **Tema Terang:** Latar *warm off-white* (`#F4EFE7`), *card* putih hangat (`#FAF7F2`), teks Charcoal (`#2B2D31`), aksen Teal (`#0097A7` / `#15828F`).
- **Logo & Identitas:**
  - Gunakan **simbol SD murni (`logo-mark`) tanpa teks "SiDANDI" ganda** saat dipasangkan dengan wordmark `SiDANDI` di Sidebar (`44×44`), TopBar Mobile (`38×38`), Login, Post-Login, dan Favicon.
- **Filosofi Desain (Clean Enterprise Open-Canvas):**
  - Visual bersih, profesional, **bebas dekorasi berlebihan / AI slop** (tanpa gradient glossy, tanpa neon glow shadow, tanpa cincin orbital/grid latar).
  - Hierarki informasi jelas; tombol, tabel, form, dan modal konsisten serta mudah diprediksi.
  - **De-boxified:** Hindari kotak bersarang (*card* di dalam *card*). Di Web, gunakan pemisah *hairline*, strip aksen kiri `3px`, dan disclosure `<details>` untuk blok sekunder. Di Mobile, jaga konsistensi *card* membulat (`borderRadius: 12`) antar Beranda, Profil, Arsip, dan Direktori.
  - **Input Form Hybrid (Web):** *Underline Minimalis* (tanpa border 4-sisi) untuk form input/select/textarea; *Soft-Filled* tanpa border kotak untuk kolom pencarian (`type="search"`) & filter.
  - **Efisiensi Kontrol & Responsivitas:**
    - Responsif penuh mulai dari laptop **14 inci** (`1280px`/`1440px`) hingga layar lebar (`1680px+`) menggunakan tipografi fluid `clamp()`.
    - Baris tabel dengan **>2 tombol aksi** wajib memakai menu *collapse* (`⋮`).
    - Tombol tambah cukup ikon **`+`** dengan tooltip; label impor ringkas **`Impor`**.
    - Kolom `Kode Unik`, `Unit`, dan `SKK` disembunyikan dari tampilan tabel utama.
    - Panel **Tanda Tangan Digital** (`TtdSelectorPanel.tsx`) minimalis dengan kontrol tambah & ukuran on-demand.
    - **Toggle Tema Terang/Gelap** berada di halaman **Profil** (bukan di Sidebar).
    - **Loading State:** Gunakan **Skeleton** (bukan spinner teks polos / `ActivityIndicator`) di Web (`PageSkeleton.tsx`) & Mobile (`Skeleton.tsx`).
    - **Transisi Post-Login (Web & Mobile):** Header identitas `SiDANDI WEB/MOBILE` + role & perusahaan aktif (`300ms` fade-in + slide-up), spinner teal minimalis, skeleton preview, footer lembut, durasi min `750ms`, fade-out `260ms`.
    - **Logout & Route Reset (Web):** Logout wajib memanggil `resetRouteHash()`, dan login selalu mengarah ke halaman awal default (`pegawai` di desktop, `arsip` di mobile viewport `≤ 820px`).

---

## 3. Arsitektur, Keamanan & Multi-Tenancy
- **Infrastruktur Produksi:** Render Docker (`node:22-bookworm-slim`), PostgreSQL (Supabase Session Pooler, RLS aktif tanpa policy publik), Cloudflare R2 (`@aws-sdk/client-s3`), LibreOffice Writer (`pdfQueue`), Ollama (opsional).
- **Multi-Tenancy & RBAC:** Isolasi ketat **NKP** (`PT Nusa Karya Pembangunan`) dan **PHL** (`PT Putra Hegar Lugina`), role `dev`/`admin`/`user`, **JIT Privilege Elevation**, **KSO Employee Loans**, 2FA TOTP (AES-256-GCM via `SIDANDI_ENCRYPTION_KEY`), dan slot sesi **web vs mobile terpisah** (`sessions.client_type`).
- **Audit Integrity:** `POST /api/activity-logs/clear` diblokir dengan HTTP `403` untuk semua role (termasuk `DEV`) hingga mekanisme retensi resmi disetujui.
- **Enterprise Developer Console (Control Plane vs Data Plane):**
  - Seluruh backend Control Plane dimodularisasi di `server/dev/*` (mount 1 baris di `preview-server.mjs`), khusus role `dev` (`401` unauth, `403` `ADMIN`/`USER`, `405` non-GET pada endpoint read-only).
  - **Zero Operational Content Leakage:** Tidak pernah membaca isi dokumen `Archive/*`, isi `kv_user`, password hash, `totp_secret`, atau nilai secret env.
  - **`dev_audit_logs` Append-Only:** Ditegakkan di level PostgreSQL melalui trigger `trg_dev_audit_logs_no_update` dan `trg_dev_audit_logs_no_delete` (`prevent_dev_audit_logs_mutation()`).
  - **Batas Telemetry Eksplisit:** Ping timeout `2500ms`, health cache TTL `3000ms`, deployments limit `1..50`, audit limit `1..100`, meta allowlist ketat, fail-safe status (`healthy`/`degraded`/`down`/`unconfigured`).

---

## 4. Status Progres Terakhir (12 Desember 2026 — Enterprise Audit Gate AUD-1..AUD-5A)
- **SiDANDI Web & Backend (`Dandi0506/SiDANDI`):**
  - **Gate AUD-1 (`PASS`):** Render TLS fail-closed (`DATABASE_SSL=verify-full` + CA env), tuple tenant guard `(project_id, company_id)`, guard upload `employee-docs` & `employees.homeCompanyId`, tutup bypass RBAC `.docx`, anti brute-force TOTP & `revokeAllUserSessions`, perbaikan test non-live & lint.
  - **Gate AUD-3 (`PASS`):** Streaming/binary upload-download `/api/archive` (`OOD-ARCHIVE-STREAM`), validasi struktur OOXML & anti-ZIP bomb `.docx`/`.xlsx`, `AbortController` + backoff AI, timeout/compensating-delete R2, queue `.doc -> .docx` pada `PDF_MAX_QUEUE`, rate limiter in-memory (`OOD-RATE-LIMIT`), timeout HTTP & graceful shutdown.
  - **Gate AUD-4A (`PASS`):** Token `scope=2fa_setup_only` (`OOD-AUTH-2FA-SETUP`), isolasi prefix R2 Hybrid `templates/<companyId>/` & `TTD/<companyId>/` (`OOD-TENANT-STORAGE`), Data-Plane audit trail `data_plane_audit_logs` + `correlationId`, penghapusan fallback/hardcode tenant, CSRF `/api/v1/field/auth/logout`.
  - **Gate AUD-5A:** Penghapusan `server-store.mjs`, modularisasi CSP (`server/csp.mjs`) & TOTP (`server/totp.mjs`), **0 error / 0 warning** `eslint .`, **`OOD-DB-DDL-DEPRECATION = Option A`** (100% DDL di `db/001..019.sql` / `npm run db:migrate`, zero runtime `ensure*Table()` saat boot), **`OOD-ADMIN-CSP = Option A`** (tanpa `'unsafe-inline'` pada `script-src` Web Admin & allowlist `connect-src` eksplisit), serta hardening `Dockerfile`/`.dockerignore` (`REL-M2`: image runtime tanpa `src/`, `tests/`, `docs/`, `.agents/`).
- **SiDANDI Field PWA (`SiDANDI-Field`):**
  - **Gate AUD-2 (`PASS`):** Scroll model `Option A` (`field-shell__main` + `100dvh` khusus check-in), target sentuh `>= 44x44px`, `OfflineQueueFallbackPanel` & recovery 503, retensi cache model biometrik `sw.js`, isolasi logout & idempotency retry key.
  - **Gate AUD-4B (`PASS`):** Cross-tab offline sync lock (`navigator.locks` + lease fallback + `BroadcastChannel`, `OOD-FIELD-OFFLINE-SYNC = Option B`), pre-flight token refresh mutasi non-idempoten, validasi MIME/magic-bytes JPEG/WebP, konsistensi `X-Company-Id` (`OOD-FIELD-TENANT-HEADER`), gate aktivasi 2FA `2fa_setup_only`, Strict CSP check diperluas, & UI Admin/HR `FE-4` (`/field/admin`, `/reopen`, `/summary`).
- **SiDANDI Mobile (`Dandi0506/SiDANDI-Mobile`):**
  - Expo SDK 58 (`58.1.0`), React 19.3, React Native 0.88.1, TypeScript ~6.0.3, 10/10 unit tests PASS.
- Lihat status gate aktif & daftar OOD terkunci di [docs/ACTIVE_GATE.md](docs/ACTIVE_GATE.md).
