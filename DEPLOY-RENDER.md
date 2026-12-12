# Deploy SiDANDI ke Render

## 0. Lakukan dulu: amankan rahasia yang sudah masuk repo
Di zip repo (`SiDANDI-main`) ada **`sidandi.env.bat` berisi `DATABASE_URL` Supabase** (password database ikut di dalamnya),
`data/activity-logs.json`, dan `SiDANDI.zip` (35 MB). Anggap password database sudah bocor.
1. Supabase > Project Settings > Database > **Reset database password**. Perbarui `DATABASE_URL` di Render dan di `.env` lokal.
2. Keluarkan file dari repo:
   `git rm --cached sidandi.env.bat SiDANDI.zip data/activity-logs.json`
   lalu tambahkan isi `.gitignore.tambahan` ke `.gitignore`, commit, dan push.
3. File itu masih ada di riwayat commit. Jika repo publik, bersihkan riwayatnya (git filter-repo atau BFG),
   atau jadikan repo **private**. Password yang sudah direset membuat isi lama tak berguna.
4. Folder `public/` berisi dokumen klien. Pastikan repo **private**.

## 1. Pasang file & Arsitektur Runtime Docker
Repository memakai build **Docker** (`Dockerfile`, `.dockerignore`, `render.yaml`) dengan dependensi deterministik (`npm ci` dari `package-lock.json`). Pada Gate AUD-5A (`REL-M2`), `.dockerignore` mengecualikan `tests/`, `docs/`, `.agents/`, serta `Dockerfile` membersihkan `src/`, `tests/`, `docs/`, `.agents/`, dan `scripts/` dari image runtime akhir setelah `npm run build && npm prune --omit=dev`.

> **Migrasi Database Wajib (`OOD-DB-DDL-DEPRECATION = Option A`):**
> Runtime boot `preview-server.mjs` **tidak lagi mengeksekusi DDL `ensure*Table()`**. Sebelum deploy/start layanan di PostgreSQL baru atau setelah pembaruan skema, jalankan terlebih dahulu:
> ```bash
> npm run db:migrate
> ```
> untuk menerapkan `db/001..019.sql`.

## 2. Buat layanan di Render
Cara cepat: **New > Blueprint** lalu pilih repo (memakai `render.yaml`). Cara manual: **New > Web Service**,
**Runtime: Docker**, Health Check Path `/api/health`. Isi environment variable:

| Variabel | Isi |
|---|---|
| `DATABASE_URL` | Connection string Supabase (Session pooler) |
| `DATABASE_SSL` | `verify-full` (wajib fail-closed di production) |
| `DATABASE_CA_FILE` / `DATABASE_CA_CERT` | Path file CA atau isi PEM CA sertifikat Supabase (salah satu wajib saat `DATABASE_SSL=verify-full`) |
| `SIDANDI_ENCRYPTION_KEY` | Kunci enkripsi 32-byte (hex/base64) untuk enkripsi AES-256-GCM `totp_secret` di PostgreSQL (**wajib di production**) |
| `SIDANDI_DEV_PASSWORD`, `SIDANDI_ADMIN_PASSWORD`, `SIDANDI_USER_PASSWORD` | Hanya dipakai saat akun awal dibuat |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | Cloudflare R2 (prefix terisolasi `templates/<companyId>/`, `TTD/<companyId>/`, `Archive/<companyId>/`, `Field/<companyId>/`) |
| `SIDANDI_CSP_CONNECT_EXTRA` | Opsional (`OOD-ADMIN-CSP`), daftar origin `https://` dipisah koma bila backend/endpoint eksternal tambahan perlu diizinkan di `connect-src` Web Admin |
| `TRUST_PROXY` | `1` (Render berada di belakang proxy) |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Opsional, hanya jika punya server Ollama yang bisa dijangkau |

## 3. Verifikasi: buka `https://<layanan>.onrender.com/api/health`
Hasil yang diharapkan:
```json
{"ok":true,"service":"sidandi-preview-server","storage":"postgres","templates":"r2","ttd":"r2","pdf":"libreoffice"}
```
Login sebagai `dev`, lalu buka `/api/diag` (perlu login) untuk melihat status R2, database, mesin PDF, dan memori.

| Gejala di health/diag | Arti dan perbaikan |
|---|---|
| `"pdf":"none"` | Layanan tidak berjalan dari Dockerfile ini (LibreOffice tidak ada). Pastikan Runtime = Docker |
| `"storage":"file"` | `DATABASE_URL` kosong/salah. Akun, sesi, dan log hilang tiap redeploy |
| `"templates":"local"` / `"ttd":"local"` | Variabel R2 belum lengkap. Template yang diunggah dan gambar TTD hilang saat redeploy |
| `r2.ok:false` | Kunci R2, endpoint, atau nama bucket salah; lihat pesan `error` |
| `db.ok:false` | `DATABASE_URL` salah, memakai koneksi langsung (IPv6) bukan Session pooler, atau `DATABASE_SSL=verify-full` / `DATABASE_CA_FILE` / `DATABASE_CA_CERT` belum valid |
| Layanan restart saat membuat PDF | Memori habis (LibreOffice). Naikkan paket Render |

## 4. Batasan
- **Asisten AI** membutuhkan server Ollama. Tanpa `OLLAMA_BASE_URL` yang valid, fitur ini tidak aktif di Render.
- Disk Render sementara: apa pun yang ditulis ke `data/` atau `public/templates` hilang saat redeploy (itulah alasan R2 dan database dipakai).
- Paket gratis Render tertidur saat tidak dipakai, sehingga permintaan pertama lambat.

## 5. Jika deploy gagal ("Application exited early" / "no open ports detected")
Server sekarang **membuka port lebih dulu**, baru menyiapkan database, R2, dan tabel. Jika penyiapan gagal, layanan tetap hidup
dan menampilkan penyebabnya, jadi tidak perlu mencari di log:

- Buka `https://<layanan>.onrender.com/api/health`.
  - `{"ok":true,...}` = siap.
  - `{"ok":false,"boot":"starting"}` (HTTP 503) = sedang menyiapkan. Saat pertama kali dengan R2 kosong, template di `public/templates`
    diunggah ke R2 dan itu bisa memakan beberapa menit.
  - `{"ok":false,"boot":"failed","error":"..."}` = gagal; isi `error` adalah penyebabnya.
- Halaman utama (`/`) juga menampilkan pesan yang sama sebagai teks.
- Untuk menyembunyikan pesan dari publik (setelah semuanya stabil), isi `HIDE_BOOT_ERROR=1`; penyebab tetap ada di tab **Logs**.

| Isi `error` | Perbaikan |
|---|---|
| `password authentication failed` | Isi ulang `DATABASE_URL` dengan password terbaru |
| `Tenant or user not found` | Username pooler harus `postgres.<project-ref>` |
| `ENOTFOUND` / `ENETUNREACH` / `ETIMEDOUT` ke host database | Pakai string Session pooler, bukan `db.<ref>.supabase.co` |
| `Access Denied` / `InvalidAccessKeyId` / `NoSuchBucket` / `ENOTFOUND` ke alamat R2 | Periksa empat variabel `R2_*` |

Setelah memperbaiki variabel di Render, layanan otomatis deploy ulang. Berkas log yang diunduh dari halaman **Deploys** hanya berisi build;
pesan aplikasi ada di tab **Logs** (baris `[BOOT]`, `[DB]`, `[R2]`, `[PDF]`).

Isolasi cepat: kosongkan `R2_*` lalu deploy ulang; bila masih gagal, kosongkan juga `DATABASE_URL` (server berjalan dalam mode file).
