# PDF Server Architecture, Environment Variables & Failure Playbook

## 1. Engine Resolution Priority (`server/pdfEngine.mjs`)

1. Jika `PDF_ENGINE` bernilai `local`, `libreoffice`, atau `word`, adapter cloud dilewati.
2. Jika tidak dipaksa lokal:
   - **Prioritas 1 — External Worker (`external`):** Aktif saat `PDF_CONVERTER_URL` diisi (mendukung Gotenberg multipart `/forms/libreoffice/convert` atau endpoint HTTP raw DOCX → PDF).
   - **Prioritas 2 — Google Drive Export (`google-drive`):** Aktif saat `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` atau pasangan `GOOGLE_DRIVE_CLIENT_EMAIL` + `GOOGLE_DRIVE_PRIVATE_KEY` diisi.
   - **Fallback Otomatis:** `detect()` juga memeriksa ketersediaan mesin lokal (`word` COM di Windows atau `soffice` LibreOffice di Linux/Docker). Jika konversi cloud gagal bukan karena `AbortError` dan mesin lokal tersedia, request otomatis jatuh ke antrean lokal.
3. **Konkurensi:**
   - Cloud offload berjalan paralel hingga `PDF_CLOUD_CONCURRENCY` (default `4`) melalui semaphor ringan, dan melewati `warmup()` LibreOffice saat boot.
   - Word COM / LibreOffice berjalan berurutan (`1` proses dalam `pdfQueue`) untuk mencegah korupsi profil/COM race.

## 2. Daftar Environment Variables PDF

| Variabel | Default | Fungsi | Catatan Keamanan / Render Free |
| :--- | :--- | :--- | :--- |
| `PDF_CONVERTER_URL` | `(kosong)` | URL endpoint worker eksternal / Gotenberg | Sangat disarankan di Render Free agar beban CPU/RAM lepas dari kontainer Web. |
| `PDF_CONVERTER_API_KEY` | `(kosong)` | Token Bearer & header `X-API-Key` ke worker eksternal | Rahasia; jangan pernah dilog. |
| `PDF_CONVERTER_MODE` | Auto-detect | `gotenberg` (multipart field `files`) atau `raw` (body biner DOCX) | Auto-detect memilih `gotenberg` bila URL mengandung `gotenberg` atau `/forms/libreoffice/convert`. |
| `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` | `(kosong)` | JSON lengkap service account Google Drive | Alternatif gratis bila tidak punya VPS Gotenberg; cukup scope `drive.file`. |
| `GOOGLE_DRIVE_CLIENT_EMAIL` | `(kosong)` | Email service account Google (alternatif selain JSON penuh) | Wajib berpasangan dengan `GOOGLE_DRIVE_PRIVATE_KEY`. |
| `GOOGLE_DRIVE_PRIVATE_KEY` | `(kosong)` | Private key PEM RSA-2048+ (boleh escape `\n`) | Rahasia; dinormalisasi `\n` secara otomatis. |
| `GOOGLE_DRIVE_FOLDER_ID` | `(kosong)` | ID folder Drive opsional untuk upload sementara | File selalu dihapus di blok `finally` seusai export. |
| `PDF_ENGINE` | Auto-detect | Paksa `libreoffice`, `local`, atau `word` | Gunakan `libreoffice` hanya bila worker memadai atau untuk uji lokal. |
| `PDF_TIMEOUT_SECONDS` | `60` | Batas waktu konversi (`10..300` detik) | Naikkan jika dokumen multi-halaman lambat di CPU kecil; dibatalkan dengan `SIGKILL` di Linux. |
| `PDF_MAX_QUEUE` | `6` | Maksimal antrean in-flight (`1..50`) sebelum membalas `503` | Mencegah OOM akibat penumpukan antrean request. |
| `PDF_CLOUD_CONCURRENCY` | `4` | Batas request paralel ke cloud adapter (`1..16`) | Jaga antara `2..6` untuk menghindari rate limit worker / Drive API. |
| `PDF_CACHE_MB` | `64` | Batas cache LRU server-side PDF (`0..512` MB) | `0` menonaktifkan cache; di Render Free `32..64` MB menjaga RAM aman. |
| `SIDANDI_SKIP_PDF_WARMUP` | `0` | Set `1` untuk melewati warmup LibreOffice saat boot | Otomatis tidak jalan bila `pdfEngine` memakai cloud offload. |

## 3. Matriks Masalah & Penyelesaian

| Gejala | Akar Masalah Umum | Solusi Target |
| :--- | :--- | :--- |
| Preview tiap ketikan lemot di Render Free | FE terus menembak `/api/preview-pdf` atau pengguna mengaktifkan `Mode: PDF Presisi` saat mengetik draf | Pastikan `getStoredPreviewMode()` default `'instant'` (`docx-preview`) dan siapkan `PDF_CONVERTER_URL` / Google Drive API di env Render. |
| `HTTP 503: Server sedang memproses banyak PDF` | `pdfQueueLength >= PDF_MAX_QUEUE` akibat antrean LibreOffice macet atau spam request | Cek `res.on('close')` di route, pastikan `fetchServerPdfPreviewBlob` abort request lama, pertimbangkan offload cloud agar paralel. |
| `HTTP 504` / Proses `soffice` hang berulang | Dokumen kompleks, aset eksternal di XML, atau `sidandi-lo-profile` korup | Verifikasi `LO_PROFILE_DIR` dihapus di blok `catch` `convertDocxWithLibreOffice`, uji `PDF_TIMEOUT_SECONDS`. |
| Memory spike / restart kontainer di Render (`512 MB`) | Warmup + multi-worker + cache kebesaran | Pakai cloud offload, jaga `PDF_CACHE_MB=32` atau `64`, pastikan tidak menjalankan `soffice` paralel. |
| `502 External PDF worker / Google Drive error` | URL worker down, key salah, atau respons bukan `%PDF` | Cek output merahasiakan key via `diagnose-pdf-server.mjs`, periksa clock server (JWT `iat`), pastikan fallback lokal bekerja bila tersedia. |
| Font bergeser atau tabel terpotong di Linux/HP | Font Office tidak ada di device/Linux atau tinggi baris Word `w:hRule="exact"` | Perbarui mapping di `src/docxFontFallback.ts`, `src/features/dokumen/docxPreviewPrep.ts`, `docker/fonts-local.conf`, `Dockerfile`, dan `index.html`. |
| Preview PDF kosong / memaksa download di HP (iOS/Android) | Menggunakan `<iframe src="blob:...">` langsung tanpa `<canvas>` | Gunakan `<PdfCanvasPreview />` (`pdfjs-dist`) yang sudah mendukung `ResizeObserver` & batas halaman awal. |

## 4. Pemetaan Font Metrik Lintas Platform

| Font Asli Office (DOCX) | Padanan Linux (`Dockerfile` / `fonts-local.conf`) | Padanan Web (`index.html` / `docxPreviewPrep.ts`) | Padanan Universal (`Font Aman`) |
| :--- | :--- | :--- | :--- |
| Calibri / Aptos / Segoe UI | Carlito / Liberation Sans | `'Carlito', 'Arimo', sans-serif` | Arial |
| Cambria / Georgia | Caladea / Liberation Serif | `'Caladea', 'Tinos', serif` | Times New Roman |
| Times New Roman / Garamond | Liberation Serif / TeX Gyre Termes / EB Garamond | `'Tinos', 'Caladea', serif` | Times New Roman |
| Arial / Helvetica / Century Gothic | Liberation Sans / TeX Gyre Heros | `'Arimo', 'Carlito', sans-serif` | Arial |
| Consolas / Courier New | Liberation Mono | `'Cousine', monospace` | Courier New |
