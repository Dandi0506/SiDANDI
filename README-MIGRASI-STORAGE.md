# Pemindahan storage: localStorage -> server (Supabase/Postgres)

Dipisah dari update redesain dan perbaikan Render. Bisa dipasang sebelum atau sesudahnya.

## Isi
| Berkas | Fungsi |
|---|---|
| `db/002_phase2.sql` | Tabel `kv_shared` (data bersama) dan `kv_user` (data pribadi per user), RLS aktif tanpa policy |
| `server-store.mjs` | Endpoint `GET /api/store`, `POST /api/store/item`, `GET /api/activity-logs`, `POST /api/activity-logs/clear` |
| `src/store.ts` | Pengganti `localStorage` bercache: sinkron untuk pembaca, tulis ke server dengan jeda, deteksi bentrok data bersama, impor data lama |
| `src/components/StoreGate.tsx` | Memuat data dari server sebelum aplikasi tampil, layar impor data lama, banner konflik/gagal sinkron |
| `src/apiBase.ts` | Sama dengan yang ada di update redesain (aman ditimpa) |
| `tools/apply-storage-migration.mjs` | Memasang 3 baris kait di server, mengganti `localStorage.*` menjadi `store.*`, dan membungkus `App` dengan `StoreGate` |

## Data yang dipindahkan
- **Pribadi per user:** isian form CV/Referensi/PQ/Invoice/Dokumen, draf per dokumen, ringkasan SKK, snapshot dokumen, riwayat CV, percakapan AI, timesheet.
- **Bersama:** daftar jabatan dan daftar perusahaan (Referensi). Memakai nomor versi; jika dua orang mengubah bersamaan, yang kedua diberi tahu dan data terbaru dimuat.
- **Tidak dipindah** (sudah memakai API server, `localStorage` hanya cache): pegawai, proyek, data pegawai-docx, log lokal.

## Langkah
1. Salin isi zip ke folder proyek.
2. `node tools/apply-storage-migration.mjs --dry-run` (lihat rencana), lalu `node tools/apply-storage-migration.mjs`.
3. Buat tabel: `node db/migrate.mjs` (membaca `DATABASE_URL`; migrasi `001` yang sudah jalan dilewati).
4. `npm run build`, jalankan server, login.
5. Di komputer yang menyimpan data lama, setiap user yang login akan melihat layar **"Data lama ditemukan di browser ini"**:
   **Impor ke server** (data yang sudah ada di server dilewati kecuali kotak "Timpa" dicentang), **Lewati sekarang**, atau **Jangan tanya lagi**.
   Salinan di browser tidak dihapus. Percakapan AI dan timesheet hanya diimpor oleh pemiliknya, jadi tiap user perlu login sekali di komputer itu.

## Jalan mundur
Kembalikan file dari commit sebelumnya (`git checkout -- src preview-server.mjs`). Data lama di browser tetap utuh.
