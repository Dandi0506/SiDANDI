# Blueprint Arsitektur Preview PDF — SiDANDI (Phase 4.2 / Gate PDF)

> **Status Dokumen:** **APPROVED BY OWNER** (Revisi 1 — QA Verdict `READY FOR OWNER SIGN-OFF` + Owner Sign-Off)  
> **Implementation Status:** **`Gate PDF-1` DONE (`QA PASS`)** · **`Gate PDF-3` `SATISFIED BY BASELINE`** · `Gate PDF-2` & `Gate PDF-4` `DEFERRED`  
> **Tanggal:** 2026-12-10  
> **Kepatuhan Kontrak Terkunci:** Mematuhi seluruh keputusan `LOCKED` pada `docs/ACTIVE_GATE.md` (`OOD-4.1-1..5`, `OOD-3.2-5`) serta guardrail `.agents/skills/pdf-server-reliability/SKILL.md`.  
> **Taksonomi Status:** `VERIFIED` (terbukti di codebase aktual) · `RECOMMENDED` (rancangan target) · `NOT VERIFIED` (estimasi/target yang belum diuji di environment target) · `BLOCKED` (terblokir `OOD` / infrastruktur) · `LOCKED` (keputusan Owner terkunci) · `OPEN` (menunggu keputusan Owner).

---

## 1. Baseline Audit Codebase Aktual (`VERIFIED`)

Hasil inspeksi *read-only* terhadap repository `SiDANDI` dan `diagnose-pdf-server.mjs`:

| Komponen | Lokasi | Status Aktual (`VERIFIED`) |
| :--- | :--- | :--- |
| **Client Preview Fetch & L0 Cache** | `src/previewPdfServer.ts` | LRU cache browser `24` entri / `24 MB`, hash SHA-256 (fallback FNV-1a), deduplikasi in-flight, cek kapabilitas `/api/health` (`pdf !== 'none'`). **Gap terverifikasi:** memakai `fetch()` mentah tanpa header `X-Company-Id`, dan kunci L0 cache (`${cleanBase}:${blobHash}`) belum menyertakan `companyId` (berisiko misatribusi tenant untuk user multi-tenant). |
| **Client Default Preview Mode** | `src/components/previewModeHook.ts` | Default saat ini `'pdf'` (`getStoredPreviewMode()` mengembalikan `'pdf'` kecuali `'instant'` tersimpan di `localStorage`). **Catatan:** Berbeda dengan `.agents/skills/pdf-server-reliability/SKILL.md` §3.1 yang menyarankan `'instant'` untuk Render Free (`512 MB / 0.1 vCPU`) — dicatat sebagai **`OOD-PDF-1` (`OPEN`)**. |
| **Client PDF Canvas Viewer** | `src/components/PdfCanvasPreview.tsx` | Dipakai oleh seluruh 6 halaman (`DokumenPage`, `cvPage`, `ReferensiPage`, `PqPage`, `InvoicePage`, `ArsipPage`) + `CvResultsSubpage.tsx`. Render `pdfjs-dist` HiDPI (`1.5..2.25`), zoom `60%–200%`, per-page scaling Portrait/Landscape, `maxInitialPages = 6`, cleanup `loadingTask.destroy()`. |
| **Client DOCX HTML Fallback** | `src/features/dokumen/docxPreviewPrep.ts` | `renderDocxHtmlFallback` memakai per-page `.docx-scaled-page-wrap` + `transform: scale(...)` + `ResizeObserver` + font metrik (`Carlito`, `Caladea`, `Arimo`, `Tinos`, `Cousine`). |
| **HTTP Endpoint Preview (Templates)** | `server/routes/templates.mjs` | `POST /api/preview-pdf` dilindungi `requireTenantMember`, validasi magic bytes ZIP `PK` (`0x50 0x4B`), `res.on('close')` abort signal. **Gap terverifikasi:** `requireTenantMember` hanya mengembalikan `identity` (membuang `companyCtx.activeCompanyId`) dan melewati pengecekan tenant bila `resolveRequestCompanyContext` tidak disuntikkan; `POST /api/preview-pdf` belum meneruskan `companyId` ke `pdfService.convertDocxBufferToPdfBuffer`. |
| **HTTP Endpoint Preview (Archive)** | `server/routes/archive.mjs` | `GET /api/archive/:id/preview` memanggil `pdfService.getCachedPdfByAlias(cacheAlias)` dan `pdfService.convertDocxBufferToPdfBuffer(docxBuf, { signal, cacheAlias })`. **Gap terverifikasi:** belum meneruskan `companyId` ke `pdfService`. |
| **Server PDF Engine** | `server/pdfEngine.mjs` | Antrean FIFO serial untuk LibreOffice/Word (`PDF_MAX_QUEUE=6`, `PDF_TIMEOUT_SECONDS=60`), semaphor paralel untuk cloud (`PDF_CLOUD_CONCURRENCY=4`), L1 RAM LRU cache (`PDF_CACHE_MB=64`), alias cache (`500` entri), deduplikasi in-flight, pre-spawn abort (`499`), profil LibreOffice terisolasi `sidandi-lo-profile` + self-healing `SIGKILL`, mengembalikan `Promise<Buffer>`. **Gap terverifikasi:** `pdfCache` (L1), `inFlightJobs`, dan `aliasToHash` masih memakai `sha1(docx)` global tanpa `companyId`; output engine lokal belum divalidasi lewat `isPdfBuffer()`. |
| **Cloud Offload Adapters** | `server/pdfCloudAdapters.mjs` | `createExternalWorkerAdapter` (Gotenberg multipart / raw HTTP), `createGoogleDriveAdapter` (OAuth JWT + cleanup `finally`), validasi output `%PDF` (`isPdfBuffer`). Belum memiliki *circuit breaker* untuk kegagalan beruntun. |
| **R2 Key Security Guard** | `server/security.mjs` | `isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds = null)` saat ini hanya memvalidasi segmen tenant (`firstSeg` ada di `allowedCompanyIds`) untuk prefix `'Archive/'` dan `'Field/'` — **belum** untuk prefix `'pdf-cache/'`. |
| **Health & Telemetry** | `preview-server.mjs`, `server/dev/health.mjs` | Endpoint `GET /api/health` dan penyedia metrik `getPdfInfo()` berada di `preview-server.mjs`, dikonsumsi oleh `server/dev/health.mjs`. |
| **Deployment & Font Parity** | `Dockerfile`, `docker/fonts-local.conf`, `render.yaml` | `render.yaml` memakai `plan: standard` (Docker + LibreOffice + font metrik). Belum ada L2 Persistent Cache di R2 (`pdf-cache/`), belum ada worker Gotenberg terpisah. |

---

## 2. Arsitektur Target (`RECOMMENDED`)

```mermaid
flowchart TD
    subgraph Client["Frontend (6 Halaman Dokumen + CvResultsSubpage)"]
        UI["Dokumen / CV / Referensi / PQ / Invoice / Arsip"]
        L0["L0 Browser Cache (LRU 24 item / 24 MB · key: base:companyId:sha256)"]
        CANVAS["PdfCanvasPreview (pdf.js HiDPI Canvas)"]
        DOCXFB["Fallback DOCX HTML (per-page transform:scale)"]
    end

    subgraph API["Backend API (preview-server.mjs)"]
        EP["POST /api/preview-pdf & GET /api/archive/:id/preview<br/>(Fail-Closed Tenant Context + PK validation + AbortSignal)"]
        L1["L1 Server RAM Cache (LRU 64 MB · key: companyId:sha256 + In-Flight Dedup)"]
        L2["L2 Persistent R2 Cache<br/>(pdf-cache/<companyId>/<sha256>.pdf · TTL 14 hari [NOT VERIFIED])"]
        CB["PDF Engine Router + Circuit Breaker"]
    end

    subgraph Workers["Lapisan Konversi DOCX → PDF"]
        GOT["Primary: Dedicated Gotenberg Worker (Paralel 4-8 [NOT VERIFIED])"]
        GDRIVE["Alternatif: Google Drive Export API"]
        LOCAL["Fallback Lokal: LibreOffice / MS Word COM"]
    end

    UI --> L0
    L0 -- "HIT-L0 (target < 20ms [NOT VERIFIED])" --> CANVAS
    L0 -- "MISS (X-Company-Id)" --> EP --> L1
    L1 -- "HIT-L1 (target < 80ms [NOT VERIFIED])" --> CANVAS
    L1 -- "MISS" --> L2
    L2 -- "HIT-L2 (target < 350ms [NOT VERIFIED])" --> L1
    L2 -- "MISS" --> CB
    CB --> GOT
    CB -. "Circuit Open / Error" .-> LOCAL
    CB -. "Jika dikonfigurasi" .-> GDRIVE
    GOT --> L2
    LOCAL --> L2
    L0 -. "Offline / Mode Cepat" .-> DOCXFB
```

---

## 3. Kontrak Keamanan, Tenant Isolation & Audit (`RECOMMENDED`)

Selaras dengan keputusan terkunci `OOD-4.1-1..5` (`docs/ACTIVE_GATE.md`):

1. **Tenant Isolation Ketat pada Seluruh Tier Cache (L0, L1, In-Flight, & L2):**
   - **L0 Client (`src/previewPdfServer.ts`):** `fetchServerPdfPreviewBlob` **wajib** menyertakan header `X-Company-Id` dari active company context (`getStoredCompanyId()`) dan men-scope kunci L0 cache menjadi `${cleanBase}:${companyId}:${blobHash}`.
   - **L1 Server RAM & In-Flight Dedup (`server/pdfEngine.mjs`):** Kunci `pdfCache` (L1), `inFlightJobs`, dan `aliasToHash` **wajib** dimigrasi dari `sha1(docx)` global menjadi `${companyId}:${sha256}` (dengan input hash berversi `sha256(PDF_CACHE_VERSION + ':' + docxBuffer)`, default `PDF_CACHE_VERSION='v1'`, serta `${companyId}:${alias}` untuk alias cache) sehingga mustahil terjadi *cross-tenant cache sharing* di memori server dan cache mudah di-invalidate saat font/engine berubah.
   - **L2 Persistent R2 (`sidandi-templates`):** Kunci objek **wajib** di-scope per tenant: `pdf-cache/<companyId>/<sha256>.pdf` (di mana `<sha256>` sudah memasukkan `PDF_CACHE_VERSION`).
   - **R2 Key Guard (`server/security.mjs`):** Perluas `isValidScopedR2Key(key, requiredPrefix, allowedCompanyIds)` agar prefix `'pdf-cache/'` memvalidasi segmen pertama (`firstSeg` wajib ada di `allowedCompanyIds`), setara dengan `'Archive/'` dan `'Field/'`, dan panggil selalu dengan `isValidScopedR2Key(key, 'pdf-cache/', [companyId])`.
2. **RBAC & Fail-Closed Tenant Provenance:**
   - Di `server/routes/templates.mjs`, `requireTenantMember(req, res)` **wajib** mengembalikan `{ identity, companyCtx }` secara *fail-closed* (`403 TENANT_ACCESS_DENIED` bila `typeof resolveRequestCompanyContext !== 'function'`, `companyCtx.invalidRequestedCompany`, atau `!companyCtx.activeCompanyId`, tanpa bypass `isDev`), lalu meneruskan `companyId: companyCtx.activeCompanyId` ke `pdfService.convertDocxBufferToPdfBuffer`.
   - Di `server/routes/archive.mjs`, `GET /api/archive/:id/preview` **wajib** memverifikasi secara *fail-closed* bahwa `doc.company_id` dan `companyCtx.activeCompanyId` sama-sama non-kosong serta cocok (`doc.company_id === companyCtx.activeCompanyId`, menolak `403 TENANT_ACCESS_DENIED` jika mismatch/kosong — tanpa fallback `doc.company_id || companyCtx.activeCompanyId`) sebelum meneruskan `companyId` ke `getCachedPdfByAlias` dan `convertDocxBufferToPdfBuffer`. Jika `companyId` kosong/tidak valid di `pdfEngine.mjs`, L2 R2 cache tetap dilewati secara *fail-closed* (tidak boleh menulis atau membaca key global tanpa tenant).
   - Dilarang mengubah `server/tenantIsolation.mjs`.
3. **Secret Hygiene:**
   - Dilarang mencetak `PDF_CONVERTER_API_KEY`, `GOOGLE_DRIVE_PRIVATE_KEY`, atau `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` ke log, respons HTTP, maupun header diagnostik.
4. **Validasi Payload & Output (`%PDF`):**
   - Input `.docx` wajib lolos cek ukuran maksimal + magic bytes `PK` (`0x50 0x4B`) (`VERIFIED` di `server/routes/templates.mjs`).
   - `server/pdfEngine.mjs` **wajib** mengimpor `isPdfBuffer()` dari `server/pdfCloudAdapters.mjs` dan memvalidasi hasil baca L2 R2 cache maupun output engine lokal (`libreoffice`/`word`) sebelum mengirim ke klien atau menyimpan ke L1/L2.
5. **Kontrak Return Value & Header Diagnostik Aman (Backward-Compatible):**
   - `convertDocxBufferToPdfBuffer(docxBuffer, opts)` tetap mengembalikan `Promise<Buffer>` agar 100% *backward-compatible* dengan seluruh caller dan unit test yang ada.
   - Metadata diagnostik disalurkan melalui callback opsional `opts.onMeta?.({ cacheStatus: 'HIT-L1' | 'HIT-L2' | 'MISS', engine })` (nilai `engine`: `'ram-cache'` saat `HIT-L1`, `'r2-cache'` saat `HIT-L2`, atau `'external' | 'google-drive' | 'libreoffice' | 'word'` saat `MISS`).
   - Respons `POST /api/preview-pdf` dan `GET /api/archive/:id/preview` menambahkan header non-sensitif `X-Pdf-Cache` dan `X-Pdf-Engine` (tanpa membocorkan URL internal atau kredensial).

---

## 4. Kontrak Konkurensi, Circuit Breaker & Backward Compatibility (`RECOMMENDED`)

1. **3-Tier Lookup Order (`RECOMMENDED`):** `L0 (Browser)` → `L1 (RAM Server, companyId:sha256)` → `L2 (Cloudflare R2, pdf-cache/<companyId>/<sha256>.pdf)` → `In-Flight Dedup (companyId:sha256)` → `Worker / Engine`.
2. **In-Flight Deduplication & Pre-Spawn Abort:**
   - Mekanisme deduplikasi in-flight + pre-spawn abort (`waiters <= 0` → `AbortError` `499`) berstatus **`VERIFIED`** di `server/pdfEngine.mjs` dan wajib dipertahankan.
   - Migrasi kunci dedup & L1 cache dari `sha1(docx)` global ke `${companyId}:${sha256}` berstatus **`RECOMMENDED`** (diimplementasikan di **Gate PDF-1**).
3. **Circuit Breaker Cloud Worker (`RECOMMENDED`):**
   - Threshold: `3` kegagalan berturut-turut non-abort (5xx / timeout / network error) dalam jendela `60` detik → state `OPEN` selama `30` detik (`cooldown`).
   - Saat `OPEN`, request langsung diarahkan ke fallback lokal (`libreoffice` / `word`) bila tersedia, tanpa menunggu timeout worker; setelah cooldown berakhir, 1 request probe (`HALF-OPEN`) menguji pemulihan worker.
4. **Backward Compatibility:**
   - Jika R2 tidak dikonfigurasi (mode lokal tanpa env R2), L2 R2 cache dilewati secara transparan (*no-op*) dan sistem tetap bekerja penuh dengan L0 + L1 + engine lokal.
   - Kontrak respons biner `application/pdf` pada `POST /api/preview-pdf` dan `GET /api/archive/:id/preview` tetap identik bagi seluruh klien Web maupun Mobile.

---

## 5. Sub-Gate Execution Plan (Untuk `executor` Setelah Owner Sign-Off)

> **Peringatan:** Tidak satu pun sub-gate di bawah ini boleh dieksekusi sebelum Blueprint berstatus `APPROVED BY OWNER` dan seluruh blocker `OOD` terkait dikunci.

| Sub-Gate | Fokus & Deliverable | Scope File Diizinkan | File Dilarang Disentuh | Blocker `OOD` |
| :--- | :--- | :--- | :--- | :--- |
| **Gate PDF-1** | **Per-Tenant L0/L1/L2 PDF Cache + R2 Key Guard + Fail-Closed Tenant Propagation + `isPdfBuffer` + `X-Pdf-Cache`** (`companyId:sha256` di L0/L1/L2, `isValidScopedR2Key` untuk `'pdf-cache/'`, `requireTenantMember` mengembalikan `{ identity, companyCtx }`, `archive.mjs` & `previewPdfServer.ts` meneruskan `companyId`, callback `opts.onMeta`) | `server/pdfEngine.mjs`, `server/security.mjs`, `server/routes/templates.mjs`, `server/routes/archive.mjs`, `preview-server.mjs`, `src/previewPdfServer.ts`, `tests/pdf-font-optimization.test.mjs`, `tests/security-hardening-unit.test.mjs` | `db/**`, `server/tenantIsolation.mjs`, `Dockerfile`, `render.yaml`, `tests/field-live-pg.test.mjs`, `SiDANDI-Field` | `OOD-PDF-2` |
| **Gate PDF-2** | **Cloud Worker Circuit Breaker & Observability** (state `CLOSED`/`OPEN`/`HALF-OPEN` di `pdfEngine.mjs`, status circuit di `GET /api/health` & `getPdfInfo()` pada `preview-server.mjs` dan `server/dev/health.mjs`) | `server/pdfEngine.mjs`, `server/pdfCloudAdapters.mjs`, `preview-server.mjs`, `server/dev/health.mjs`, `tests/pdf-font-optimization.test.mjs` | `db/**`, `server/tenantIsolation.mjs`, `Dockerfile`, `render.yaml`, `tests/field-live-pg.test.mjs` | `OOD-PDF-3` |
| **Gate PDF-3** | **Client Preview Mode Policy & Progressive UX** (penyelarasan default `previewModeHook.ts` sesuai keputusan `OOD-PDF-1`, label UI & debounce) | `src/components/previewModeHook.ts`, `src/components/PreviewLoadingState.tsx`, `tests/docx-font-fallback.test.ts` | `db/**`, `server/**`, `render.yaml`, `Dockerfile` | `OOD-PDF-1` |
| **Gate PDF-4** | **Dedicated Gotenberg Deployment & Archive Background Pre-Render** (custom Gotenberg Dockerfile + font metrik, warm-cache Arsip asinkron ke L2 per-tenant) | `docker/Dockerfile.gotenberg`, `render.yaml`, `server/routes/archive.mjs`, `tests/pdf-font-optimization.test.mjs` | `db/**`, `server/tenantIsolation.mjs`, `tests/field-live-pg.test.mjs`, `SiDANDI-Field` | `OOD-PDF-3`, `OOD-PDF-4` |

---

## 6. Test Matrix & Gerbang Verifikasi Wajib (`RECOMMENDED`)

Setiap sub-gate wajib lulus verifikasi non-live oleh `executor` dan diulang independen oleh `qa-reviewer` (tanpa live DB & tanpa wildcard glob):

1. **Unit & Mock Tests (Non-Live):**
   - `node --test tests/pdf-font-optimization.test.mjs tests/docx-font-fallback.test.ts tests/security-hardening-unit.test.mjs`
   - Kasus wajib baru:
     - `PDF-L1-01`: Tenant isolation L1 RAM cache & in-flight dedup — buffer DOCX identik dari `companyA` dan `companyB` tidak saling berbagi cache L1 (`companyA:sha256` ≠ `companyB:sha256`).
     - `PDF-L2-01`: L2 R2 cache HIT mengembalikan `%PDF` valid (`isPdfBuffer`), mengisi L1, dan memancarkan `onMeta({ cacheStatus: 'HIT-L2', engine: 'r2-cache' })` tanpa memanggil converter.
     - `PDF-L2-02`: Tenant isolation L2 & guard `isValidScopedR2Key(key, 'pdf-cache/', ['nkp'])` menolak key milik tenant lain (`pdf-cache/phl/...`) maupun key tanpa tenant (`pdf-cache/abc.pdf`).
     - `PDF-L2-03`: Graceful degradation saat R2 tidak aktif atau R2 error (tetap fallback ke converter tanpa 500) & validasi `isPdfBuffer()` menolak output lokal non-PDF.
     - `PDF-CB-01`: Circuit breaker membuka setelah 3 kegagalan beruntun cloud worker, langsung fallback ke engine lokal selama cooldown, dan menutup kembali saat probe `HALF-OPEN` berhasil.
2. **Diagnostic Script:** `node .agents/skills/pdf-server-reliability/scripts/diagnose-pdf-server.mjs --test`
3. **Static & Build Gate:** `npx eslint <file scope>` (0 error) dan `npm.cmd run build` (PASS).

---

## 7. Target Metrik Keberhasilan (`NOT VERIFIED` — Estimasi Target Produksi)

> Seluruh target latensi dan kapasitas di bawah berstatus **`NOT VERIFIED`** hingga dilakukan benchmark pada environment Render + Cloudflare R2 target.

| Metrik | Target (`NOT VERIFIED`) |
| :--- | :--- |
| Latensi pratinjau **L0 (Browser Hit)** | `< 20 ms` |
| Latensi pratinjau **L1 (RAM Server Hit)** | `< 80 ms` |
| Latensi pratinjau **L2 (R2 Persistent Cache Hit)** | `< 350 ms` |
| Latensi konversi **Cold Render (Gotenberg, 1–5 hal)** | `< 2.5 detik` (p95) |
| Konkurensi paralel worker Gotenberg | `4–8 job` bersamaan |
| Retensi R2 Lifecycle Rule (`pdf-cache/`) | `14 hari` *(perlu provisioning manual di Cloudflare Dashboard)* |

---

## 8. Register of `OPEN OWNER DECISION` (`OOD-PDF`)

Seluruh keputusan berikut telah dikunci oleh Owner pada `2026-12-10`:

| ID | Status | Memblokir | Keputusan Terkunci (`LOCKED`) | Catatan |
| :--- | :--- | :--- | :--- | :--- |
| **`OOD-PDF-1`** | **`LOCKED` (Opsi A)** | `Gate PDF-3` | Default **`Mode: PDF Presisi`** (`pdf`) di semua halaman. | `Gate PDF-3` ditandai **`SATISFIED BY BASELINE`** (default `'pdf'`, debounce adaptif, & progressive overlay sudah terverifikasi). |
| **`OOD-PDF-2`** | **`LOCKED` (Opsi A)** | `Gate PDF-1` | Aktifkan L2 cache per-tenant di R2 `pdf-cache/<companyId>/<sha256>.pdf` (dengan `PDF_CACHE_VERSION` default `'v1'` di dalam hash SHA-256) + Lifecycle auto-hapus **14 hari**. | **`Gate PDF-1` DONE (`QA PASS`)**. |
| **`OOD-PDF-3`** | **`LOCKED` (Opsi B)** | `Gate PDF-2`, `Gate PDF-4` | Pertahankan **LibreOffice lokal** di Render Standard untuk skala 3–5 user; offload Gotenberg ditunda. | `Gate PDF-2` & `Gate PDF-4` **`DEFERRED`**. |
| **`OOD-PDF-4`** | **`LOCKED` (Opsi B)** | `Gate PDF-4` | ***On-demand* caching** saat pratinjau dibuka (tanpa background pre-render agar tidak berebut antrean serial LibreOffice). | `Gate PDF-4` **`DEFERRED`**. |
