---
description: "Core guardrails for SiDANDI multi-agent workflows: dynamic active gate discovery, live DB prohibition, status tag discipline, and environment distinction."
trigger: always_on
---

# SiDANDI Engineering & Security Guardrails

1. **Dynamic Gate & Blueprint Discovery (Mandatory First Read):**
   - Selalu baca `docs/ACTIVE_GATE.md` di awal setiap sesi untuk menentukan `active_phase`, `active_blueprint`, `completed_subgates`, `next_subgate`, `completed_blueprints`, dan `open_owner_decisions`.
   - Jangan pernah men-hardcode nama blueprint atau asumsi fase; seluruh otorisasi kontrak dan scope file wajib merujuk ke `active_blueprint` yang tercatat di `docs/ACTIVE_GATE.md`.

2. **Environment Truth (Do Not Mislabel):**
   - Render online (`https://sidandi-z8dm.onrender.com`) dan Supabase yang aktif saat ini adalah **DEVELOPMENT**, bukan Production.
   - Production **BELUM AKTIF** (target rencana pertengahan Januari 2027). Jangan menyebut deployment Render atau DB saat ini sebagai Production.

3. **Strict Prohibition on Live DB Writes & Unsafe Test Globs:**
   - **DILARANG** menjalankan `npm test`, `npm.cmd test`, `npm run test` (glob default masih mencakup `tests/field-live-pg.test.mjs`), `tests/field-live-pg.test.mjs`, maupun `tests/tenant-isolation.test.mjs` selama `.env` atau `DATABASE_URL` DEVELOPMENT aktif.
   - Jalankan **hanya** daftar file unit/mock test non-live secara eksplisit, misalnya:
     `node --test tests/attendance-contract.test.mjs tests/attendance-recording.test.mjs tests/field-schema.test.mjs tests/field-api.test.mjs tests/multitenant.negative.test.mjs` (+ file unit/mock baru yang memang masuk scope sub-gate aktif).
   - **DILARANG** menjalankan `npm run db:migrate`, menulis data ke Supabase DEVELOPMENT, mengubah `db/**`, atau membuat Migration 013 tanpa otorisasi eksplisit Owner.

4. **Strict Status Tag Discipline & Honest Claims:**
   - Wajib menggunakan tag status secara konsisten: `VERIFIED`, `RECOMMENDED`, `NOT VERIFIED`, `BLOCKED`, `LOCKED`, `OPEN`.
   - **DILARANG** mengklaim concurrency safety PostgreSQL runtime sudah `VERIFIED` hanya dari mock/unit test; bukti concurrency nyata hanya sah setelah isolated PostgreSQL E2E (Gate 3.2F, saat ini `BLOCKED`).
   - **DILARANG** mengklaim `approvals` database-enforced immutable sebelum DB trigger & least-privilege DB role diverifikasi (`OOD-3.2-3`).
   - **DILARANG** mengklaim provenance `account_companies` historis sudah terverifikasi sebelum rekonsiliasi `OOD-3.2-4`.

5. **Implicit Authorization Is Forbidden:**
   - Tidak ada agent yang boleh memulai implementasi sub-gate atau fase baru sebelum ada **persetujuan eksplisit Owner** dan seluruh blocker `OOD` untuk sub-gate tersebut terjawab.
