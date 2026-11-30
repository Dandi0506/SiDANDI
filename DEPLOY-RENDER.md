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

## 1. Pasang file
Salin `Dockerfile`, `.dockerignore`, `render.yaml`, `preview-server.mjs`, `src/authFetch.ts`, `src/previewPdfServer.ts`
ke proyek, commit, push. (`package-lock.json` ada di `.gitignore`, jadi build memakai `npm install`.)

## 2. Buat layanan di Render
Cara cepat: **New > Blueprint** lalu pilih repo (memakai `render.yaml`). Cara manual: **New > Web Service**,
**Runtime: Docker**, Health Check Path `/api/health`. Isi environment variable:

| Variabel | Isi |
|---|---|
| `DATABASE_URL` | Connection string Supabase (Session pooler) |
| `SIDANDI_DEV_PASSWORD`, `SIDANDI_ADMIN_PASSWORD`, `SIDANDI_USER_PASSWORD` | Hanya dipakai saat akun awal dibuat |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | Cloudflare R2 (template dan TTD) |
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
| `db.ok:false` | `DATABASE_URL` salah, atau memakai koneksi langsung (IPv6) bukan Session pooler |
| Layanan restart saat membuat PDF | Memori habis (LibreOffice). Naikkan paket Render |

## 4. Batasan
- **Asisten AI** membutuhkan server Ollama. Tanpa `OLLAMA_BASE_URL` yang valid, fitur ini tidak aktif di Render.
- Disk Render sementara: apa pun yang ditulis ke `data/` atau `public/templates` hilang saat redeploy (itulah alasan R2 dan database dipakai).
- Paket gratis Render tertidur saat tidak dipakai, sehingga permintaan pertama lambat.
