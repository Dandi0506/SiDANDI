---
name: blueprint-cycle
description: >-
  Orchestrate a new phase blueprint authoring or revision cycle (planner Mode Blueprint -> adversarial qa-reviewer Mode Blueprint Review -> max 3 reconciliation loops -> STOP for Owner sign-off). Use when the user invokes /blueprint-cycle with a new phase or topic.
---

# Blueprint Cycle Orchestration (`/blueprint-cycle`)

Menyusun atau merevisi dokumen blueprint untuk fase/topik baru (contoh: `/blueprint-cycle Phase 4 - Payroll Integration`) dalam mode **STRICT READ-ONLY terhadap source code, test code, dan database**.

## Alur Eksekusi Wajib

1. **Konteks Awal:**
   - Baca `docs/ACTIVE_GATE.md` dan seluruh dokumen yang tercantum pada `completed_blueprints` (serta `active_blueprint` bila masih relevan) sebagai kontrak terkunci yang tidak boleh dilanggar.

2. **Fase 1 — `planner` (Mode Blueprint):**
   - Delegasikan ke subagent menggunakan instruksi `.agents/agents/planner.md` (**Mode Blueprint**).
   - Audit codebase aktual secara read-only agar fakta arsitektur berstatus `VERIFIED`.
   - Hasilkan draft dokumen blueprint pada `docs/<BLUEPRINT_NAME>.md` dengan status header **`Implementation Authorization: BELUM DIOTORISASI`**.

3. **Fase 2 — `qa-reviewer` (Mode Blueprint Review, Sesi Terisolasi):**
   - Delegasikan ke subagent terpisah menggunakan instruksi `.agents/agents/qa-reviewer.md` (**Mode Blueprint Review**).
   - Audit draft blueprint terhadap codebase aktual dan kontrak terkunci pada `completed_blueprints` untuk mencari celah keamanan, konkurensi, kontradiksi antar-bagian, serta klaim `VERIFIED` yang belum terbukti.

4. **Loop Rekonsiliasi (Maksimal 3 Kali):**
   - Selama `qa-reviewer` mengeluarkan verdict `REVISE`, kembalikan temuan ke `planner` untuk direkonsiliasi lalu review ulang oleh `qa-reviewer` (maksimal 3 iterasi hingga verdict **`READY FOR OWNER SIGN-OFF`**).
   - Jika setelah 3 iterasi masih ada blocker `REVISE`, **STOP** dan laporkan temuan tersisa kepada Owner.

5. **STOP — Menunggu Persetujuan Owner:**
   - Setelah verdict **`READY FOR OWNER SIGN-OFF`**, tampilkan ringkasan blueprint dan daftar `OPEN OWNER DECISION`.
   - **STOP** menunggu persetujuan eksplisit Owner sebelum mengunci blueprint dan memperbarui `docs/ACTIVE_GATE.md` (`active_phase`, `active_blueprint`, `next_subgate`). Dilarang langsung memulai implementasi.
