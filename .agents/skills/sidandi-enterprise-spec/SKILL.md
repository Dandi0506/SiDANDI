---
name: sidandi-enterprise-spec
description: Create enterprise-grade technical specifications and architecture blueprints for the SiDANDI ecosystem (SiDANDI, SiDANDI-Field, SiDANDI-Monitor) covering Frontend, Backend, Security, Reliability, Compliance, Cost, and QA Gates. Use when the user asks to design, draft, review, or audit a feature spec, RFC, PRD, or blueprint for SiDANDI.
---
# sidandi-enterprise-spec

Menghasilkan spesifikasi teknis dan blueprint arsitektur setara aplikasi enterprise untuk ekosistem SiDANDI (`SiDANDI` Web Admin & Backend, `SiDANDI-Field` PWA, dan `SiDANDI-Monitor` Android) sebelum implementasi kode dimulai.

## When to Use

Gunakan skill ini saat pengguna meminta:

- Membuat spesifikasi fitur, modul, RFC, PRD, atau blueprint arsitektur untuk `SiDANDI`, `SiDANDI-Field`, atau `SiDANDI-Monitor`.
- Mengaudit atau meningkatkan rancangan fitur agar memenuhi standar enterprise (FE, BE, Security, SRE, Cost, Compliance).
- Memecah ide fitur menjadi keputusan terkunci (`OOD-*`) dan sub-gate implementasi (`Gate *`).

## Architecture Baseline

Selaraskan setiap spesifikasi dengan realitas infrastruktur SiDANDI agar desain tidak mengawang-awang:

- **Repositori**: `SiDANDI` (Backend + Web Admin), `SiDANDI-Field` (mobile-first Vite/React/TypeScript PWA dengan Strict CSP), dan `SiDANDI-Monitor` (aplikasi Android).
- **Infrastruktur**: Render (`plan: standard` via `render.yaml`) dan Cloudflare R2 (`sidandi-templates`) dengan isolasi tenant berbasis `companyId`.
- **Siklus Kerja**: Blueprint-and-Gate (`planner` -> audit blueprint `qa-reviewer` -> persetujuan Owner -> eksekusi per sub-gate -> test pass 100% -> **audit pasca-implementasi untuk keberlanjutan development**).

## Workflow

Ikuti langkah berikut secara berurutan saat menyusun spesifikasi:

### 1. Prioritaskan Keputusan Terkunci (OOD) untuk Hal Krusial & Bercabang

Petakan target repo, aktor pengguna (Admin, HR, Supervisor, Pekerja Lapangan), serta batasan bisnis. Fokuskan `OOD-<DOMAIN>-<N>` **hanya pada keputusan yang krusial dan memiliki percabangan arsitektur** (memengaruhi skema data, batas keamanan, biaya/infrastruktur, atau kontrak UX lintas-repo) agar dokumen tidak penuh noise keputusan sepele.

Untuk setiap `OOD` krusial, wajib cantumkan:

- Opsi yang tersedia (Option A, B, dst.) beserta trade-off singkat.
- Opsi rekomendasi yang dikunci dan alasannya.
- Kondisi pemicu peninjauan ulang (misalnya ambang batas pengguna aktif, konkurensi, atau ukuran file).

### 2. Susun Spesifikasi 7 Pilar Enterprise

Pastikan setiap dokumen spesifikasi memuat seluruh pilar di bawah ini secara eksplisit. Jika suatu sub-poin tidak relevan untuk fitur tertentu, tulis alasan singkatnya alih-alih menghapus bagian tersebut agar tidak ada celah terlewat.

#### A. Produk & Kontrak Bisnis

- **Problem Statement & Business Value**: Masalah operasional yang diselesaikan dan metrik keberhasilan.
- **User Stories & Acceptance Criteria**: Format `Given / When / Then` untuk skenario sukses, batas wajar (edge case), dan kegagalan.
- **Scope Boundary**: Daftar eksplisit fitur yang masuk (`In-Scope`) dan ditunda ke fase berikutnya (`Out-of-Scope`).

#### B. Frontend (FE) & UX Standards

- **5 UI States Wajib**: Definisikan perilaku untuk `loading` (skeleton/progress), `empty`, `populated`, `offline/503` (queue fallback), dan `error/conflict` (kode error spesifik dan aksi pemulihan).
- **Mobile-First & Aksesibilitas**: Target sentuh minimal `44x44px`, layout aman mulai lebar `360px`, kontras tinggi untuk penggunaan luar ruangan, serta copywriting operasional bahasa Indonesia yang ringkas.
- **Strict CSP Compliance**: Nol inline script/style, nol `eval`, serta aturan asset/blob/worker yang aman terhadap Content Security Policy ketat.
- **State, Concurrency & Offline Sync**: Strategi sinkronisasi antrean lokal, pencegahan race condition lintas-tab (misalnya `navigator.locks` dan `BroadcastChannel`), serta validasi sebelum upload media.

#### C. Backend (BE) & Data Contracts

- **API Contract**: Endpoint, metode HTTP, header wajib (seperti `X-Company-Id`), skema payload request/response, aturan paginasi, idempotency key untuk mutasi kritis, dan daftar kode error terstruktur.
- **Data Model & Storage**: Perubahan skema database, migrasi aman (backward-compatible), struktur prefix Cloudflare R2 (`<prefix>/<companyId>/...`), kebijakan TTL/lifecycle, dan determinisme hash/cache (`L1 RAM + L2 R2`) jika relevan.
- **Concurrency & Resource Throttling**: Batasan payload, antrean pemrosesan berat (agar tidak menumbangkan Render Standard), timeout, dan retry policy dengan exponential backoff.

#### D. Security & Threat Modeling

- **AuthN & AuthZ**: Matriks hak akses (RBAC) per peran dan validasi kepemilikan tenant (`companyId` scoping) di setiap endpoint untuk mencegah IDOR.
- **Input & File Validation**: Validasi skema ketat di sisi server, sanitasi input, verifikasi magic-byte untuk file upload (misalnya `%PDF`), dan batas ukuran file.
- **Session & Transport Security**: Perlindungan token, 2FA/trusted device jika menyentuh aksi sensitif, rate limiting per IP/user/tenant, dan pencegahan kebocoran stack trace atau data lintas-tenant di pesan error.
- **Audit Trail**: Pencatatan aksi sensitif (`who`, `what`, `when`, `companyId`, `correlationId`, `before/after` atau metadata penolakan).

#### E. Reliability, Observability & SRE

- **SLO & Latency Budget**: Target waktu respons p95/p99 dan ketersediaan layanan.
- **Graceful Degradation**: Perilaku sistem saat dependency eksternal (R2, database, atau worker) lambat atau mengembalikan `503`.
- **Logging & Diagnostics**: Structured JSON logging dengan `correlationId`, `companyId`, dan header diagnostik (misalnya status cache `HIT/MISS`) tanpa mencatat rahasia/PII sensitif.

#### F. Cost, Scalability & Rollout

- **Cost & Infra Guardrails**: Dampak terhadap memori/CPU Render Standard dan kuota egress/storage R2, serta ambang batas skala (misalnya kapan harus memisahkan worker atau upgrade plan).
- **Backward Compatibility & Rollback**: Strategi feature flag, migrasi tanpa downtime, dan langkah rollback cepat jika rilis bermasalah.

#### G. Verification, QA Gates & Post-Test Sustainability Audit

- **Pecah Menjadi Sub-Gate**: Bagi implementasi menjadi gate inkremental (`Gate <DOMAIN>-1`, `-2`, dst.) dengan dependensi yang jelas.
- **Test Matrix**: Cakupan unit test, integration/contract test, Strict CSP check, `typecheck`, `lint`, `build`, serta verifikasi visual mobile (`360x800`) dan desktop (`1280x800`).
- **Wajib Audit Pasca-Implementasi (Meski Test Pass 100%)**: Kelulusan 100% automated test (`test`, `typecheck`, `lint`, `build`) **belum cukup** untuk menutup Gate. Spesifikasi wajib menetapkan gerbang audit lanjutan (`qa-reviewer`) setelah test hijau 100% guna menjamin keberlanjutan development:
  - **Maintainability & Zero Silent Workaround**: Pastikan tidak ada kode tambal sulam, duplikasi logika lintas-modul, atau coupling rapuh yang menyulitkan sub-gate berikutnya.
  - **Kesiapan Ekstensi Fase Berikutnya**: Verifikasi bahwa kontrak API, skema DB, dan struktur komponen tetap bersih dan selaras dengan keputusan `OOD-*` untuk pengembangan lanjutan.
  - **Kebersihan Operasional & Dokumentasi**: Pastikan tidak ada regresi isolasi tenant (`companyId`), kebocoran memori/CPU Render Standard, atau selisih antara implementasi dan dokumen blueprint sebelum commit/push.

### 3. Audit Mandiri Sebelum Diserahkan

Periksa draf spesifikasi terhadap daftar cek ini sebelum menyajikannya ke pengguna:

- Apakah `OOD-*` hanya memprioritaskan keputusan krusial dan bercabang, bukan detail trivial?
- Apakah setiap endpoint sudah mengunci isolasi tenant (`companyId`) dan otorisasi peran?
- Apakah seluruh 5 UI states dan skenario offline/503 sudah dijelaskan untuk FE?
- Apakah beban memori/CPU di Render Standard dan potensi biaya R2 sudah diperhitungkan?
- Apakah setiap Gate mewajibkan audit keberlanjutan development setelah test pass 100%?

## Gotchas

- **Jangan menulis spesifikasi generik tanpa konteks SiDANDI**: Selalu kaitkan dengan `companyId` tenant scoping, Strict CSP di PWA, dan batasan resource Render Standard.
- **Jangan membuang OOD untuk detail sepele**: Simpan `OOD-*` khusus untuk keputusan arsitektur krusial yang punya percabangan nyata.
- **Jangan menganggap test pass 100% sebagai garis finis**: Selalu kunci aturan bahwa pasca-implementasi dan test hijau 100%, Gate tetap wajib diaudit ulang demi kebersihan arsitektur dan keberlanjutan development.
- **Jangan mencampur spesifikasi dengan implementasi kode penuh**: Fokus pada kontrak, skema, alur state, dan kriteria verifikasi agar blueprint tetap ringkas dan mudah diaudit `qa-reviewer`.
- **Jangan melompati skenario gagal dan offline**: Di aplikasi enterprise dan lapangan, skenario `503`, token kedaluwarsa lintas-tab, dan file korup sama pentingnya dengan happy path.
- **Gunakan bahasa Indonesia teknis yang konsisten**: Pertahankan istilah teknis baku (seperti Strict CSP, RBAC, IDOR, p95, idempotency) dan hindari placeholder seperti `[TBD]`.
