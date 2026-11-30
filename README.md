# SiDANDI

## Menjalankan (pengembangan)
```
npm install          # perbarui package-lock.json (xlsx dipindah ke build SheetJS resmi)
npm run server       # backend di http://127.0.0.1:3001
npm run dev          # frontend di http://localhost:5173
```
Saat pertama kali server jalan, akun `dev`, `admin`, `user` dibuat otomatis.
Password diambil dari variabel `SIDANDI_<ROLE>_PASSWORD` (lihat `.env.example`);
jika tidak diisi, password acak dicetak SEKALI di konsol server. Catat segera.
Akun disimpan (di-hash) di `data/accounts.json` — jangan di-commit.

## Catatan penting
- Aplikasi butuh backend Node; **tidak cocok untuk GitHub Pages / hosting statis**.
- Folder `public/` berisi dokumen klien. Jangan dipublikasikan ke repo/hosting publik.
- Sesi disimpan di memori server: restart server = semua user harus login ulang.
- Preview PDF di server hanya jalan di Windows + Microsoft Word.
