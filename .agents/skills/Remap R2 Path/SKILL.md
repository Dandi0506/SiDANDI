---
name: Remap R2 Path
description: Panduan dan prosedur standar untuk memetakan ulang (remap) struktur path Cloudflare R2 serta membersihkan sisa dokumen development SiDANDI secara aman sebelum go-live production.
---

# Remap R2 Path & Pembersihan Pra-Production SiDANDI

Gunakan skill ini setiap kali merencanakan atau mengeksekusi **perubahan struktur path/prefix Cloudflare R2 (`sidandi-templates`)** maupun **pembersihan dokumen sisa development** sebelum rilis production.

---

## 1. Peta Path R2 Aktif (Baseline)

| Prefix R2 | Struktur Path Saat Ini | Isolasi Tenant (`isValidScopedR2Key`) | Terikat Database? | Aturan Pembersihan |
| :--- | :--- | :---: | :---: | :--- |
| **`templates/`** | `templates/<Jenis>/<Folder>/<file>.docx`<br>CV Master (1 level): `templates/CV/<Folder>/<file>.docx`<br>CV Hasil/SKK (2 level): `templates/CV/<Nama TA>/<Folder>/<file>.docx` | Global | Tidak (scan langsung R2) | Aman di-remap & dibersihkan (folder uji coba, duplikat `(2).docx`). |
| **`TTD/`** | `TTD/<nama_ttd>.png` | Global | Tidak (scan langsung R2) | Hapus berkas TTD dummy/testing. |
| **`Archive/`** | `Archive/<companyId>/<Author>/<file>.docx` | **Ketat per `companyId`** | **Ya** (`archive_documents.r2_key`) | Wajib sinkron dengan tabel `archive_documents` (jangan hapus manual di R2 tanpa update/delete baris DB). |
| **`EmployeeDocs/`** | `EmployeeDocs/<companyId>/<employeeId>/Data <Nama>.pdf` | **Ketat per `companyId` + `employeeId`** | Tidak (list by prefix) | Pastikan `employeeId` cocok dengan ID pegawai final di DB production. |
| **`pdf-cache/`** | `pdf-cache/<companyId>/<sha256>.pdf` | **Ketat per `companyId`** | Tidak (TTL 14 hari) | **100% aman dikosongkan** kapan saja; otomatis terisi ulang saat pratinjau dibuka. |
| **`Field/`** | `Field/<companyId>/...` | **Ketat per `companyId`** | **Ya** (`field_media.r2_key`) | Wajib sinkron dengan tabel `field_media` (SiDANDI-Field). |

---

## 2. Daftar Titik Kode yang Wajib Diperbarui Saat Remap Prefix

Setiap perubahan nama prefix atau kedalaman folder **WAJIB** diperbarui serentak di seluruh titik berikut agar tidak terkena blokir `403 TENANT_ACCESS_DENIED` atau broken link:

1. **Guard Keamanan (Fail-Closed):**
   - `server/security.mjs` → `isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds)`
   - `tests/security-hardening-unit.test.mjs` & `tests/employee-docs-unit.test.mjs`
2. **Konfigurasi Server & Route Backend:**
   - `preview-server.mjs` (konstanta prefix & `invalidateTemplateCaches`)
   - `server/routes/templates.mjs` (`r2Prefix`, `ttdPrefix`, `sanitizeFolderPath`, `scanTemplateTreeFromR2`)
   - `server/routes/archive.mjs` (`archivePrefix`)
   - `server/routes/employeeDocs.mjs` (`EMPLOYEE_DOCS_PREFIX`, `isMatchingEmployeeDocKey`)
   - `server/routes/field.mjs` (`Field/` prefix)
   - `server/pdfEngine.mjs` (`pdf-cache/<companyId>/<sha256>.pdf`)
3. **Frontend (Khusus Remap `templates/CV/`):**
   - `src/pages/cvPage.tsx` (filter 1-level folder Master CV vs 2-level Hasil CV)
   - `src/pages/TemplatizerCvPage.tsx` (upload target `jenis: 'CV'`)
   - `src/features/cv/CvResultsSubpage.tsx` (simpan hasil CV ke `<Nama TA>/<Folder>`)
   - `src/pages/ReferensiPage.tsx` (pemanggilan sumber SKK 2-level `<Nama TA>/<Folder>`)

---

## 3. Prosedur Standar Remap & Cleanup (Wajib Urut & Aman)

### Tahap 1 — Dry-Run Inventory (Read-Only)
- List seluruh object key di bucket R2 dan kelompokkan berdasarkan prefix (`templates/`, `TTD/`, `Archive/`, `EmployeeDocs/`, `pdf-cache/`, `Field/`).
- Identifikasi:
  - Folder/file sisa development & duplikat `(2).docx`.
  - Baris `archive_documents` & `field_media` di PostgreSQL yang masih menunjuk ke key lama/dummy.
- **Jangan hapus apa pun** sebelum daftar *dry-run* disetujui Owner.

### Tahap 2 — Kunci Keputusan Struktur Target
Konfirmasi kepada Owner sebelum menulis kode/script migrasi:
1. Apakah `templates/` & `TTD/` tetap global atau dipisah per `<companyId>`?
2. Apakah `CV Master` dan `CV Hasil (SKK)` tetap di bawah `templates/CV/` (1-level vs 2-level) atau dipisah prefix (mis. `templates/CV-Master/` vs `templates/CV-Hasil/`)?
3. Apakah data dummy di PostgreSQL (`archive_documents`, `activity_logs`, `employees`, `projects`) ikut dibersihkan bersamaan?

### Tahap 3 — Copy-First Migration (Zero Downtime / Zero Data Loss)
- Salin (`CopyObject`) seluruh berkas valid dari prefix lama ke prefix baru terlebih dahulu — **jangan hapus objek lama sebelum verifikasi lulus**.
- Jika menyentuh `Archive/` atau `Field/`, jalankan transaksi SQL `UPDATE` pada kolom `r2_key` sesuai peta old→new.

### Tahap 4 — Update Kode, Security Guards, & Verifikasi
- Perbarui seluruh titik kode pada Bagian 2.
- Jalankan seluruh verifikasi wajib sebelum deploy:
  - `node --test tests/security-hardening-unit.test.mjs tests/employee-docs-unit.test.mjs tests/pdf-font-optimization.test.mjs tests/cv-auto-templatize.test.ts tests/tender-bundle-engine.test.ts tests/router.test.ts`
  - `npx.cmd eslint --quiet` pada seluruh file tersentuh
  - `npm.cmd run build`

### Tahap 5 — Verifikasi Live & Purge Sisa Development
- Setelah deploy dan uji live berhasil (buka Template CV, Templatizer CV, Referensi + SKK, Bundle Final, Arsip, dan Data Pegawai):
  1. Kosongkan `pdf-cache/` agar seluruh pratinjau memakai cache baru.
  2. Hapus folder uji coba, berkas duplikat `(2).docx`, dan objek pada prefix lama yang sudah termigrasi.
  3. Pastikan tidak ada folder bahan lokal (seperti `BAHAN` atau `MASTER REF CV`) yang masuk ke Git.

---

## 4. Aturan Pengaman Wajib
- **Fail-Closed:** Jangan pernah melonggarkan `isValidScopedR2Key` untuk prefix multi-tenant (`Archive/`, `Field/`, `pdf-cache/`, `EmployeeDocs/`).
- **No Orphan DB Keys:** Setiap penghapusan/pemindahan di `Archive/` atau `Field/` wajib sinkron dengan tabel PostgreSQL terkait.
- **Dry-Run Wajib:** Selalu tampilkan ringkasan jumlah file & ukuran yang akan dipindah/dihapus sebelum eksekusi permanen.

---

## 5. Checklist Pembersihan Copywriting & Istilah Fase Development (Wajib Sebelum End-User)

Sebelum aplikasi dibuka ke end-user production, audit seluruh teks UI di `src/pages/`, `src/components/`, dan `src/features/` (kecuali halaman khusus `DevConsolePage`) agar **bebas dari istilah teknis/development**:

| Istilah Teknis / Dev (Harus Dihapus dari UI End-User) | Pengganti Ramah End-User | Lokasi Terdeteksi Saat Audit |
| :--- | :--- | :--- |
| `ke R2` / `di R2` / `server (R2)` / `penyimpanan R2` | `ke server` / `di server` / `penyimpanan awan` | `TemplatizerCvPage.tsx`, `cvPage.tsx`, `ReferensiPage.tsx`, `DokumenPage.tsx`, `PqPage.tsx`, `InvoicePage.tsx`, `ArsipPage.tsx`, `PegawaiPage.tsx`, `Sidebar.tsx`, `ReferensiBundleModal.tsx` |
| Path mentah `templates/CV/<Nama>/<Folder>` di toast/label | `folder <Nama>/<Folder>` | `CvResultsSubpage.tsx`, `TemplatizerCvPage.tsx` |
| `L2 Cache` / `LibreOffice` / `rasterisasi` / `auto-templatize` | `pratinjau cepat` / `pemrosesan dokumen` / `format scan` / `pasang placeholder otomatis` | `ReferensiBundleModal.tsx`, `PreviewLoadingState.tsx`, `TemplatizerCvPage.tsx` |
| `Admin / Dev` pada pesan untuk user biasa | `Administrator` | `TemplatizerCvPage.tsx`, `PegawaiPage.tsx`, dll. |
| Status `UNDER_DEVELOPMENT_PAGES` (`PQ`, `Invoice`, `Timesheet`) | Pastikan fitur yang belum siap tetap tersembunyi rapi dari menu user non-dev, atau hapus tanda `UNDER_DEVELOPMENT` jika sudah siap rilis | `src/router.ts`, `src/components/Sidebar.tsx`, `src/App.tsx` |

---

## 6. Bucket List Penyederhanaan UX Pra-Launch (Simpel & Tidak Membingungkan User)
1. **Sembunyikan toggle teknis pratinjau** (`Mode: PDF Presisi / Cepat` & `Font Aman`) ke dalam menu `⋮` agar header pratinjau hanya menampilkan tombol utama **`Pratinjau PDF`**.
2. **Hapus tombol ganda di Halaman Referensi** (rapikan tombol `Render Pratinjau` & `Buat Referensi (.docx)` di kotak SKK agar 1 aksi = 1 tombol saja).
3. **Ringkas teks petunjuk & istilah teknis** (potong paragraf penjelasan panjang menjadi 1 baris singkat/tooltip; ganti *Placeholder*, *Snapshot*, *Mode Batch* menjadi bahasa kantor sehari-hari).
4. **Fokuskan menu Buat Dokumen** ke alur harian utama (**CV**, **Referensi**, **Templatizer CV**) tanpa menampilkan menu yang belum dipakai end-user.


