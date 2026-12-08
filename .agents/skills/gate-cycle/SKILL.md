---
name: gate-cycle
description: >-
  Orchestrate one authorized implementation sub-gate cycle (planner -> Owner sign-off pause -> executor -> adversarial qa-reviewer -> ACTIVE_GATE.md update) reading docs/ACTIVE_GATE.md dynamically. Use when the user invokes /gate-cycle or asks to run the next sub-gate cycle.
---

# Gate Cycle Orchestration (`/gate-cycle`)

Menjalankan tepat **satu siklus sub-gate** berdasarkan `docs/ACTIVE_GATE.md` (atau argumen sub-gate seperti `/gate-cycle Gate 3.2C`).

## Alur Eksekusi Wajib

1. **Discovery:**
   - Baca `docs/ACTIVE_GATE.md` dan `active_blueprint`.
   - Tentukan sub-gate target (`next_subgate` atau argumen eksplisit dari user) serta periksa seluruh blocker `open_owner_decisions` untuk sub-gate tersebut.

2. **Fase 1 — `planner` (Mode Sub-Gate, STRICT READ-ONLY):**
   - Delegasikan ke subagent terpisah menggunakan instruksi `.agents/agents/planner.md` (**Mode Sub-Gate**).
   - Keluarkan daftar file scope eksak, kontrak endpoint/query/locking, daftar target test non-live, serta `OPEN` OOD yang masih memblokir.

3. **Gate Pause — Persetujuan Eksplisit Owner (`MANDATORY STOP`):**
   - Tampilkan rencana `planner` ke Owner.
   - **WAJIB BERHENTI** menunggu:
     - Persetujuan eksplisit Owner untuk sub-gate target; **DAN**
     - Jawaban/penguncian Owner atas seluruh `OPEN OWNER DECISION` yang menjadi blocker sub-gate tersebut (mis. `OOD-3.2-1` untuk `Gate 3.2C`, atau otorisasi pemisahan harness + `OOD-3.2-5` untuk `Gate 3.2E`/`3.2F`).
   - Jika Owner belum mengotorisasi atau blocker `OOD` belum dijawab, jangan lanjut ke `executor`.

4. **Fase 2 — `executor` (Hanya Setelah Otorisasi Eksplisit Owner):**
   - Delegasikan ke subagent terpisah menggunakan instruksi `.agents/agents/executor.md`.
   - Pastikan hanya file di dalam scope sub-gate yang diubah, seluruh aturan bisnis memanggil pure engine (`server/attendanceContract.mjs`), dan verifikasi mandiri non-live (`node --test <daftar file eksplisit>` + ESLint + `npm.cmd run build`) lulus.

5. **Fase 3 — `qa-reviewer` (Mode Code Review, Sesi Terisolasi & Read-Only):**
   - Delegasikan ke subagent baru yang terisolasi menggunakan instruksi `.agents/agents/qa-reviewer.md` (**Mode Code Review**).
   - **Loop Perbaikan Maksimal 2 Kali:**
     - Jika verdict = `FAIL`, kembalikan daftar temuan ke `executor` untuk diperbaiki, lalu jalankan ulang `qa-reviewer` (maksimal 2 iterasi).
     - Jika setelah 2 iterasi masih `FAIL`, **STOP** dan laporkan ke Owner.

6. **Fase 4 — Pembaruan Pointer (`docs/ACTIVE_GATE.md`) & STOP Sub-Gate:**
   - Hanya setelah `qa-reviewer` mengeluarkan verdict `PASS`:
     - Perbarui `docs/ACTIVE_GATE.md` (tambahkan sub-gate ke `completed_subgates`, perbarui `next_subgate`, dan tandai `OOD` yang telah diputuskan Owner).
     - Jika seluruh sub-gate non-blocked pada `active_blueprint` selesai, catat status blueprint sebagai `COMPLETED` pada `docs/ACTIVE_GATE.md`, tambahkan ke `completed_blueprints`, dan tawarkan `/blueprint-cycle` untuk fase berikutnya.

7. **Fase 5 (Opsional) — Checklist Git Commit & Push (Hanya Setelah `PASS` & Pembaruan `docs/ACTIVE_GATE.md`):**
   - Jalankan `git status --short` dan pastikan tidak ada file rahasia (`.env`, credentials, private key, atau secret lokal lainnya) yang masuk dalam perubahan atau ikut ter-stage.
   - Siapkan ringkasan/draft pesan `git commit` sesuai nama sub-gate yang baru lulus.
   - Tanyakan secara eksplisit kepada Owner apakah ingin langsung menjalankan `git add`, `git commit`, dan `git push origin main`.
   - **Dilarang** menjalankan `git push` secara otomatis tanpa konfirmasi eksplisit dari Owner.
   - **STOP** sebelum memulai sub-gate berikutnya. Tidak ada otorisasi implisit antar sub-gate.
