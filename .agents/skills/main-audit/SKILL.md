---
name: main-audit
description: >-
  Audit one legacy module or route file in SiDANDI Main strictly read-only (mapping endpoints, SQL, RBAC, and tenant isolation via planner and isolated qa-reviewer) before hardening or refactoring. Use when the user invokes /main-audit with a target module or route path.
---

# SiDANDI Main Read-Only Security & Architecture Audit (`/main-audit`)

Mengaudit satu modul atau daftar rute lama pada `SiDANDI` Main (mis. timesheets, payroll, proyek, auth, atau rute di `preview-server.mjs` & `server/routes/*`) secara **STRICT READ-ONLY** sebelum dilakukan hardening, blueprint baru, atau refactor.

## Mode & Larangan Keras (`STRICT READ-ONLY`)

- **Dilarang keras** mengubah source code aplikasi (`server/**`, `src/**`, `preview-server.mjs`), test code (`tests/**`), migration (`db/**`), atau konfigurasi selama menjalankan `/main-audit`.
- **Dilarang keras** menjalankan write ke database, migration, `npm test` (live glob), maupun membuat perubahan file di repository tanpa otorisasi terpisah dari Owner.

## Alur Eksekusi Wajib

1. **Identifikasi Target Modul/File:**
   - Terima argumen nama modul atau path target dari Owner (contoh: `/main-audit server/routes/timesheets`, `/main-audit preview-server.mjs`, atau `/main-audit auth`).
   - Jika target belum disebutkan atau ambigu, tanyakan secara singkat file/modul mana yang ingin diaudit sebelum memulai.
   - Baca `docs/ACTIVE_GATE.md` dan `completed_blueprints` sebagai referensi baseline kontrak keamanan yang sudah dikunci.

2. **Fase 1 — Pemetaan Arsitektur oleh `planner` (`STRICT READ-ONLY`):**
   - Delegasikan ke subagent terpisah menggunakan instruksi `.agents/agents/planner.md` dalam mode inspeksi read-only.
   - Petakan seluruh artefak pada modul/file target:
     - Daftar endpoint (method, path, middleware auth/session).
     - Query SQL utama, transaksi (`BEGIN`/`COMMIT`/`ROLLBACK`), dan pola locking (`FOR UPDATE`).
     - Penggunaan pola/identitas otorisasi berisiko (`isDev`, `isOfficeAdmin`, `accessibleCompanyIds`, `adminCompanyIds`, `effectiveRole`, `resolveRequestCompanyContext`, fallback `process.env.NODE_ENV` / `SIDANDI_ENV`).
     - Seluruh titik masuk RBAC, batas tenant (`company_id`), dan asumsi schema DB.

3. **Fase 2 — Perburuan Celah Fatal oleh `qa-reviewer` (Sesi Terisolasi `STRICT READ-ONLY`):**
   - Delegasikan ke subagent baru yang terisolasi menggunakan instruksi `.agents/agents/qa-reviewer.md` dalam mode audit read-only berdasarkan peta dari `planner` dan bacaan langsung source code target.
   - Wajib memburu celah fatal berikut:
     1. **Bypass Isolasi Tenant:** kebocoran lintas `company_id`, header spoofing (`X-Company-Id`), atau bypass `isDev` / `adminCompanyIds` tanpa provenance eksplisit.
     2. **Self-Approval / Self-Authority:** pengguna dapat menyetujui, memverifikasi, atau merekonsiliasi pengajuan/dokumennya sendiri.
     3. **Missing Transaction / Lock / Concurrency:** mutasi multi-tabel tanpa transaksi atomik, *lost update* tanpa optimistic concurrency (`revision_no`) atau `FOR UPDATE`, dan potensi deadlock.
     4. **IDOR / UUID Enumeration:** respons HTTP/error code yang membocorkan keberadaan record lintas tenant (`404`/`409` alih-alih `403 TENANT_ACCESS_DENIED` seragam) atau filter kepemilikan hilang pada lookup ID.
     5. **Fallback Environment Tidak Aman:** fallback implisit ke `'development'` saat env var kosong/konflik, atau eksposur kredensial/stack error.
     6. **Kebocoran Data Lintas Perusahaan:** query agregasi/listing/join tanpa ikatan `company_id` konsisten atau cross-product multi-assignment.

4. **Fase 3 — Pelaporan Terurut Risiko & Tawaran Tindak Lanjut (`STOP`):**
   - Susun laporan temuan terurut tingkat risiko: **`CRITICAL`**, **`HIGH`**, lalu **`MEDIUM`** dengan sitasi eksak `file:baris` dan tag status:
     - `VERIFIED`: dibuktikan langsung dari baris source code/schema yang dibaca.
     - `NOT VERIFIED`: area terkait yang belum dapat dipastikan tanpa bukti tambahan (mis. perilaku runtime live DB/konfigurasi luar repo).
   - **STOP** tanpa mengubah kode. Tawarkan kepada Owner apakah ingin meneruskan temuan ini menjadi draft blueprint perbaikan resmi melalui **`/blueprint-cycle`**.
