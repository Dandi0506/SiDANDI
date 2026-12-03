# AGENTS.md — Panduan, Rules & Memori Proyek SiDANDI

File ini berisi aturan kerja, standar desain, prinsip arsitektur, dan status progres proyek **SiDANDI** (Web & Mobile) agar setiap sesi pengembangan di perangkat mana pun tetap konsisten.

---

## 1. Komunikasi & Alur Kerja
- **Bahasa:** Selalu berkomunikasi dengan pengguna dalam **Bahasa Indonesia** yang ringkas, jelas, dan langsung ke inti.
- **Anti-Dummy Data:** Jangan pernah menampilkan data simulasi/dummy sebagai data produksi. Jika suatu subsistem belum terkonfigurasi, tampilkan status jujur (`Belum Aktif` / `Unconfigured`).
- **Verifikasi Wajib Sebelum Push:**
  - **SiDANDI Web (`Dandi0506/SiDANDI`):** Wajib lulus `npm run build` (`tsc -b && vite build`, `noUnusedLocals: true` — hindari error `TS6133` saat Docker build di Render) dan `npm test`.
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

## 4. Status Progres Terakhir (3 Desember 2026)
- **SiDANDI Web (`Dandi0506/SiDANDI`):**
  - UI/UX, De-boxify, Input Hybrid, Logo-Mark resmi, Toggle Tema di Profil, Panel TTD minimalis, Fix Logout Hash, Skeleton & Post-Login: **Selesai**.
  - **Developer Console Fase 0 (Fondasi, Guard, Migrasi `db/006_dev_console.sql`, Append-Only Trigger)** & **Fase 1 (Overview, System Health, 8-Point Self-Diagnostics, Deployment History, Audit Viewer, 41/41 tests PASS)**: **Selesai — menunggu review pengguna sebelum melanjutkan ke Fase 2 (Observability)**.
  - Referensi lengkap: lihat `docs/DEVELOPER_CONSOLE_BLUEPRINT.md`.
- **SiDANDI Mobile (`Dandi0506/SiDANDI-Mobile`):**
  - Expo SDK 58 (`58.1.0`), React 19.3, React Native 0.88.1, TypeScript ~6.0.3, 10/10 unit tests PASS.
  - Redesign Open-Canvas, Sinkronisasi 2FA Profil, `SortBar` bottom sheet, *card* Arsip & Direktori, *empty state* Persetujuan, Post-Login Mobile, dan Logo-Mark resmi: **Selesai**.
