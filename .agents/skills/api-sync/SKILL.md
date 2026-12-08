---
name: api-sync
description: >-
  Verify API contract alignment (endpoints, methods, request payloads, response shapes, and error codes) strictly read-only between SiDANDI Main backend and SiDANDI-Field / SiDANDI-Monitor clients. Use when the user invokes /api-sync.
---

# SiDANDI Backend-Client API Contract Sync Check (`/api-sync`)

Memverifikasi keselarasan kontrak API (endpoint, HTTP method, *request payload*, *response shape*, dan *error code*) secara **STRICT READ-ONLY** antara backend `SiDANDI` Main dengan client `D:\DANDI2\SiDANDI-Field` dan/atau `D:\DANDI2\SiDANDI-Monitor` (bila path tersedia).

## Mode & Larangan Keras (`STRICT READ-ONLY`)

- **Dilarang keras** mengubah file backend (`D:\DANDI2\SiDANDI/**`) maupun file client (`D:\DANDI2\SiDANDI-Field/**`, `D:\DANDI2\SiDANDI-Monitor/**`) selama menjalankan `/api-sync` tanpa persetujuan eksplisit Owner.
- **Dilarang** menjalankan `npm test` glob live DB atau melakukan write ke database mana pun.

## Alur Eksekusi Wajib

1. **Inspeksi Kontrak Backend Aktual (`SiDANDI` Main — Read-Only):**
   - Baca pointer & status sub-gate aktual dari `docs/ACTIVE_GATE.md`.
   - Baca kontrak bisnis & validasi payload dari `server/attendanceContract.mjs`, serta handler rute & error mapping dari `server/routes/fieldAttendance.mjs` (ditambah file rute target pada `server/routes/*` bila Owner menyebut area/argumen spesifik, dan `server/routes/field.mjs` untuk delegasi endpoint seperti `/summary` atau `/timesheets`).
   - Ekstrak kontrak aktual (hanya yang berstatus **`VERIFIED`** pada file):
     - Endpoint + HTTP method.
     - Field request yang diizinkan vs ditolak/diabaikan (terutama larangan mengirim field otoritatif server seperti `attendance_method`, `attendance_source`, `verification_level`, `review_status`, `recorded_by`).
     - Bentuk JSON response (termasuk field turunan & breakdown terbaru).
     - HTTP status & `code` error kontrak.

2. **Inspeksi Kontrak Client Target (Read-Only):**
   - Periksa ketersediaan path client target:
     - `D:\DANDI2\SiDANDI-Field\src\services\**` (serta tipe/DTO/store offline sync terkait di `SiDANDI-Field\src\**` bila direferensikan oleh service).
     - `D:\DANDI2\SiDANDI-Monitor` (bila direktori tersedia; bila tidak ada, catat `NOT PRESENT / SKIPPED` secara jujur tanpa menebak isi repo).
   - Catat tiap pemanggilan API client: URL endpoint, method, body/query params yang dikirim, parsing field response, serta penanganan `status`/`code` error.

3. **Susun Matriks Perbandingan Kontrak (`MATCH`, `MISMATCH`, `MISSING_HANDLING`):**
   - Klasifikasikan setiap butir kontrak dengan sitasi `file:baris` di backend dan client:
     - **`MATCH`**: Endpoint, payload, parsing response, atau handling error client sesuai 100% dengan backend.
     - **`MISMATCH`**: Perbedaan path/method, nama field (camelCase vs snake_case), pengiriman field otoritatif server / immutable yang akan ditolak `400 VALIDATION_ERROR` atau `400 IMMUTABLE_FIELD_FORBIDDEN`, atau asumsi status yang bertentangan.
     - **`MISSING_HANDLING`**: Field response baru atau *error code* baru backend yang belum ditangani/dikonsumsi client.
   - Wajib memeriksa secara eksplisit item-item kunci Gate 3.2 berikut:
     - **Response field baru:** `attendanceBreakdown`, `derived_warnings`, `paired_check_in_rejected`.
     - **Error code baru:** `403 OFFLINE_REVIEW_SUPERVISOR_ONLY`, `409 STALE_REVISION_CONFLICT`, `422 WORK_DATE_CHANGE_NOT_ALLOWED`, `422 FUTURE_TIMESTAMP_NOT_ALLOWED` (serta `403 SELF_APPROVAL_FORBIDDEN`, `403 ADMIN_CORRECTION_REQUIRES_REOPEN`, `400 IMMUTABLE_FIELD_FORBIDDEN`).
     - **Aturan payload:** larangan mengirim field klasifikasi/otoritatif server pada recording, payload single-item & allowlist ketat pada `/review` & `/reopen`, serta parameter koreksi `expectedRevisionNo` & `clientTimestamp`/`sourceReference` (`OOD-3.2-2` Option A).

4. **STOP & Laporkan Ketidaksesuaian (`NO AUTO-EDIT`):**
   - Tampilkan ringkasan matriks (`MATCH`, `MISMATCH`, `MISSING_HANDLING`) beserta dampak UI/offline sync dan rekomendasi perbaikan prioritas.
   - **STOP** dan tunggu instruksi/persetujuan eksplisit Owner sebelum mengubah file client maupun backend mana pun.
