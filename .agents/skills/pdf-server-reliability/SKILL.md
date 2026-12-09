---
name: pdf-server-reliability
description: >-
  Diagnose, harden, and optimize SiDANDI's PDF preview and DOCX-to-PDF conversion pipeline across
  Render Free Plan, cloud offload workers (Gotenberg / Google Drive API), LibreOffice/Word local engines,
  cross-device font compatibility, and mobile/desktop canvas rendering. Use when troubleshooting slow PDF
  previews, 503/504 timeouts, OOM/SIGKILL in LibreOffice, cloud PDF offload setup, font/layout shifts,
  or mobile PDF viewer bugs.
---

# PDF Server Reliability & Cross-Device Preview Runbook

Panduan operasional dan teknis untuk menjaga **konversi DOCX → PDF** dan **pratinjau dokumen lintas perangkat** di SiDANDI tetap cepat, stabil di Render Free Plan (`512 MB` RAM / `0.1 vCPU`), bebas kebocoran memori/profil rusak, dan konsisten di Windows, macOS, Linux, Android, dan iOS.

## Alur Eksekusi Wajib

### 1. Triage & Baseline Diagnostics
Jalankan skrip diagnostik sebelum menyentuh kode untuk memeriksa konfigurasi engine aktif, status font kontainer, env var (tanpa membocorkan secret), dan unit test PDF/font:

```powershell
node .agents/skills/pdf-server-reliability/scripts/diagnose-pdf-server.mjs --test
```

Untuk memeriksa server yang sedang berjalan (lokal maupun Render):

```powershell
node .agents/skills/pdf-server-reliability/scripts/diagnose-pdf-server.mjs --url https://host-anda
```

Klasifikasikan masalah ke salah satu kategori:
1. **Latency / Render Free Bottleneck:** Cold start LibreOffice lambat atau antrean menumpuk di `0.1 vCPU`.
2. **Queue Saturation / Timeout / OOM (`503` / `504` / `SIGKILL`):** Profil `sidandi-lo-profile` korup, antrean melebihi `PDF_MAX_QUEUE`, atau permintaan usang tidak di-abort sebelum eksekusi.
3. **Cloud Offload Failure (`502` / Auth):** Konfigurasi `PDF_CONVERTER_URL` (Gotenberg/worker) atau Google Drive Service Account bermasalah, atau file sementara tidak terhapus.
4. **Font / Layout Drift Lintas Perangkat:** Tabel terpotong (`w:hRule="exact"`), font Office (`Calibri`/`Aptos`/`Cambria`/`Times New Roman`) bergeser di Linux/HP.
5. **Mobile / Browser Preview Bug:** `<iframe>` PDF blank di iOS/Android atau UI menembak `/api/preview-pdf` saat pengetikan di `Mode: Cepat`.

### 2. Inspeksi Titik Sentuh Kode SiDANDI
Baca hanya file terkait masalah yang sedang ditangani (lihat rincian variabel env & matriks kegagalan di [references/architecture-and-env.md](./references/architecture-and-env.md)):

- **Backend PDF Engine & Offload:**
  - `server/pdfEngine.mjs` — antrean FIFO LibreOffice/Word, semaphor paralel cloud (`PDF_CLOUD_CONCURRENCY`), fallback otomatis cloud → lokal, cache LRU SHA-1, alias cache arsip, deduplikasi request in-flight, pre-spawn `AbortSignal`.
  - `server/pdfCloudAdapters.mjs` — `createExternalWorkerAdapter` (Gotenberg multipart / raw HTTP), `createGoogleDriveAdapter` (OAuth JWT cache + upload + export PDF + hapus file sementara di `finally`), `resolveCloudPdfAdapterFromEnv`, validasi `%PDF` magic bytes (`isPdfBuffer`).
  - `server/routes/templates.mjs` (`POST /api/preview-pdf`) & `server/routes/archive.mjs` — handler HTTP, pembatalan `res.on('close')`, `cacheAlias` dokumen arsip.
- **Frontend Hybrid Preview & Cross-Device Canvas:**
  - `src/components/previewModeHook.ts` & `src/components/PreviewLoadingState.tsx` — toggle `Mode: Cepat` (`'instant'` default) vs `Mode: PDF Presisi` (`'pdf'`).
  - `src/previewPdfServer.ts` — client cache LRU, deduplikasi job, cek kapabilitas `/api/health` (`pdf !== 'none'`).
  - `src/components/PdfCanvasPreview.tsx` — viewer `pdfjs-dist` `<canvas>` HiDPI dengan `ResizeObserver` dan limit halaman awal (`maxInitialPages = 6`) agar ramah RAM HP.
  - `src/features/dokumen/docxPreviewPrep.ts`, `src/docxFontFallback.ts`, `index.html` — Google Web Fonts metrik (`Arimo`, `Caladea`, `Carlito`, `Cousine`, `Tinos`) + `appendMetricWebFontFallbacks` + relaksasi tinggi baris Word dinamis.
- **Container & Font Linux:**
  - `Dockerfile` & `docker/fonts-local.conf` — instalasi paket font metrik (`fonts-crosextra-carlito`, `fonts-crosextra-caladea`, `fonts-croscore`, `fonts-urw-base35`, `fonts-texgyre`, `fonts-ebgaramond`) dan `fc-cache -f`.

### 3. Aturan Hardening (Jangan Dilanggar Saat Mengubah Kode)
1. **Jaga Client Mode Cepat Sebagai Default Live Edit:** Halaman editor (`DokumenPage`, `cvPage`, `InvoicePage`, `PqPage`, `ReferensiPage`) hanya boleh memanggil `fetchServerPdfPreviewBlob` saat `previewEngineMode === 'pdf'`. Pengetikan langsung memakai `docx-preview` + Web Font metrik agar 0 beban ke Render Free.
2. **Jangan Matikan Deduplikasi, Pre-Spawn Abort, & LRU:** Pastikan request identik (SHA-1 DOCX / FNV-1a di FE) berbagi 1 eksekusi konverter dan waiter yang membatalkan sebelum giliran (`waiters <= 0`) melempar `AbortError` tanpa menjalankan LibreOffice.
3. **Jaga Kebersihan Cloud Offload & Fallback:**
   - Setiap respons worker/cloud wajib lolos `isPdfBuffer()` (`%PDF`).
   - `createGoogleDriveAdapter` wajib menghapus file sementara di blok `finally` walau export gagal atau request di-abort.
   - Bila cloud offload aktif, `warmup()` tidak boleh menyalakan LibreOffice di latar belakang (hemat RAM Render Free), namun fallback lokal tetap siap bila adapter cloud gagal non-abort.
4. **Profil LibreOffice Terisolasi & Self-Healing:** Selalu pakai `-env:UserInstallation=.../sidandi-lo-profile` dengan `killSignal: 'SIGKILL'` saat timeout dan hapus `LO_PROFILE_DIR` di blok `catch` agar error konversi berikutnya tidak tersangkut lock profil rusak.
5. **Cross-Device PDF Viewer Wajib Pakai `PdfCanvasPreview`:** Jangan mengganti viewer utama Arsip/CV/Invoice/PQ/Referensi ke `<iframe>` polos tanpa `PdfCanvasPreview` (`pdfjs-dist`), karena browser mobile (iOS/Android) kerap gagal merender blob PDF di dalam `<iframe>`.
6. **Keamanan Rahasia:** Jangan pernah mencetak isi `PDF_CONVERTER_API_KEY`, `GOOGLE_DRIVE_PRIVATE_KEY`, atau `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` ke log server, respons HTTP, maupun skrip diagnostik.

### 4. Gerbang Verifikasi Wajib
Setelah melakukan perubahan apa pun pada jalur PDF/preview/font:

```powershell
node .agents/skills/pdf-server-reliability/scripts/diagnose-pdf-server.mjs --test
npm.cmd run lint
npm.cmd run build
```

Untuk perubahan yang menyentuh server/engine/routing/CSP, lanjutkan dengan test suite penuh:

```powershell
npm.cmd test
```
