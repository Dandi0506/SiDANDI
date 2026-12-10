export type DemoSectionId =
  | 'dashboard'
  | 'pegawai'
  | 'proyek'
  | 'cv'
  | 'referensi'
  | 'arsip'

export interface DemoTourStep {
  id: DemoSectionId
  stepLabel: string
  title: string
  description: string
  tryHint: string
}

export interface DemoEmployee {
  id: string
  nama: string
  nik: string
  jabatan: string
  keahlian: string
  pendidikan: string
  skkStatus: 'Aktif' | 'Segera Habis'
  skkExp: string
  pengalamanTahun: number
}

export interface DemoProject {
  id: string
  kode: string
  nama: string
  penggunaJasa: string
  lokasi: string
  periode: string
  nilai: string
  status: 'Aktif' | 'Selesai'
}

export interface DemoSkkRow {
  id: string
  proyek: string
  penggunaJasa: string
  lokasi: string
  periode: string
  hariEfektif: number
  jabatan: string
}

export interface DemoArchiveDoc {
  id: string
  nomor: string
  judul: string
  kategori: 'CV' | 'Referensi' | 'PQ' | 'Invoice'
  pembuat: string
  tanggal: string
  halaman: number
  status: 'Disetujui' | 'Menunggu' | 'Draft'
}

export const DEMO_COMPANY_NAME = 'PT Konsultan Teknik Nusantara'

export const DEMO_TOUR_STEPS: DemoTourStep[] = [
  {
    id: 'dashboard',
    stepLabel: '1 / 6 · Ringkasan',
    title: 'Pantau kesiapan tender dari satu layar',
    description:
      'Dashboard merangkum jumlah tenaga ahli aktif, proyek berjalan, total arsip dokumen, serta peringatan dini sertifikat SKK yang mendekati masa habis.',
    tryHint: 'Klik kartu atau menu di kiri untuk berpindah modul kapan saja.',
  },
  {
    id: 'pegawai',
    stepLabel: '2 / 6 · Tenaga Ahli',
    title: 'Input data tenaga ahli otomatis dari PDF',
    description:
      'Alih-alih mengetik manual, tim admin cukup unggah berkas PDF biodata/SKK. SiDANDI membaca nama, NIK, pendidikan, dan keahlian secara otomatis.',
    tryHint: 'Coba klik tombol "Simulasi Auto-Fill PDF" di kanan atas tabel.',
  },
  {
    id: 'proyek',
    stepLabel: '3 / 6 · Data Proyek',
    title: 'Database pengalaman proyek terstruktur',
    description:
      'Seluruh data kontrak, pengguna jasa, lokasi, dan periode proyek tersimpan rapi dan otomatis terhubung saat menyusun dokumen referensi maupun invoice.',
    tryHint: 'Gunakan filter status atau kolom pencarian untuk menyaring proyek.',
  },
  {
    id: 'cv',
    stepLabel: '4 / 6 · Templatizer & CV',
    title: 'Ubah master CV jadi template & generate massal',
    description:
      'Templatizer mendeteksi otomatis kolom data pada master Word lama menjadi {placeholder}, lalu mengisi puluhan file CV sekaligus untuk tenaga ahli terpilih.',
    tryHint: 'Pilih tenaga ahli berbeda di panel kiri untuk melihat pratinjau CV berubah instan.',
  },
  {
    id: 'referensi',
    stepLabel: '5 / 6 · Referensi & Bundle Final',
    title: 'Hitung kumulatif SKK & susun paket tender 1-klik',
    description:
      'SiDANDI mengekstrak seluruh pengalaman kerja dari folder CV, menghitung hari efektif (anti tumpang tindih), hingga mengemas Bundle Final (ZIP + Merged PDF).',
    tryHint: 'Ubah jabatan proyek atau klik "Simulasi Susun Bundle Final".',
  },
  {
    id: 'arsip',
    stepLabel: '6 / 6 · Arsip & Persetujuan',
    title: 'Arsip terpusat dengan persetujuan & pratinjau PDF',
    description:
      'Setiap dokumen yang dibuat langsung tersimpan per perusahaan, siap ditinjau dalam format PDF presisi, dan melewati alur persetujuan admin.',
    tryHint: 'Klik "Setujui" pada dokumen berstatus Menunggu untuk mencoba alur persetujuan.',
  },
]

export const INITIAL_DEMO_EMPLOYEES: DemoEmployee[] = [
  {
    id: 'EMP-01',
    nama: 'Ir. Hendra Wijaya, M.T.',
    nik: '3273120405780004',
    jabatan: 'Ketua Tim',
    keahlian: 'Ahli Madya Geoteknik',
    pendidikan: 'S2 Teknik Sipil · ITB (2006)',
    skkStatus: 'Aktif',
    skkExp: '14 Nov 2028',
    pengalamanTahun: 14.2,
  },
  {
    id: 'EMP-02',
    nama: 'Rina Kusumawardhani, S.T.',
    nik: '3271045208860002',
    jabatan: 'Ahli Jalan Raya',
    keahlian: 'Ahli Madya Teknik Jalan',
    pendidikan: 'S1 Teknik Sipil · Undip (2009)',
    skkStatus: 'Aktif',
    skkExp: '28 Agu 2027',
    pengalamanTahun: 11.5,
  },
  {
    id: 'EMP-03',
    nama: 'Bambang Prasetyo, S.T., M.Eng.',
    nik: '3174091903820007',
    jabatan: 'Ahli Jembatan',
    keahlian: 'Ahli Madya Teknik Jembatan',
    pendidikan: 'S2 Struktur · UGM (2011)',
    skkStatus: 'Segera Habis',
    skkExp: '18 Feb 2027',
    pengalamanTahun: 12.8,
  },
  {
    id: 'EMP-04',
    nama: 'Dedi Setiawan, S.T.',
    nik: '3204281109900001',
    jabatan: 'Ahli K3 Konstruksi',
    keahlian: 'Ahli Muda K3 Konstruksi',
    pendidikan: 'S1 Teknik Sipil · Unpar (2013)',
    skkStatus: 'Aktif',
    skkExp: '03 Okt 2029',
    pengalamanTahun: 8.4,
  },
  {
    id: 'EMP-05',
    nama: 'Nadia Putri Larasati, S.T.',
    nik: '3273066504920003',
    jabatan: 'Ahli Hidrologi',
    keahlian: 'Ahli Muda Sumber Daya Air',
    pendidikan: 'S1 Teknik Pengairan · UB (2015)',
    skkStatus: 'Aktif',
    skkExp: '22 Mei 2028',
    pengalamanTahun: 7.1,
  },
]

export const AUTOFILL_SAMPLE_EMPLOYEE: DemoEmployee = {
  id: 'EMP-06',
  nama: 'Arif Rahman Hakim, S.T., M.T.',
  nik: '3273201507850009',
  jabatan: 'Ahli Struktur',
  keahlian: 'Ahli Madya Teknik Bangunan Gedung',
  pendidikan: 'S2 Rekayasa Struktur · ITB (2012)',
  skkStatus: 'Aktif',
  skkExp: '30 Sep 2029',
  pengalamanTahun: 10.6,
}

export const DEMO_PROJECTS: DemoProject[] = [
  {
    id: 'PRJ-01',
    kode: 'KTN-2026-014',
    nama: 'Pengawasan Teknis Preservasi Jalan & Jembatan Koridor Selatan',
    penggunaJasa: 'Dinas Bina Marga Provinsi Jawa Barat',
    lokasi: 'Kab. Garut & Tasikmalaya',
    periode: 'Feb 2026 – Des 2026',
    nilai: 'Rp 1.840.000.000',
    status: 'Aktif',
  },
  {
    id: 'PRJ-02',
    kode: 'KTN-2026-009',
    nama: 'DED Penguatan Database Kondisi Jalan dan Jembatan Paket 2',
    penggunaJasa: 'Dinas PUPR Kota Bogor',
    lokasi: 'Kota Bogor',
    periode: 'Jan 2026 – Agu 2026',
    nilai: 'Rp 965.500.000',
    status: 'Aktif',
  },
  {
    id: 'PRJ-03',
    kode: 'KTN-2025-031',
    nama: 'Supervisi Rehabilitasi Jaringan Irigasi Daerah Cimanuk',
    penggunaJasa: 'BBWS Cimanuk Cisanggarung',
    lokasi: 'Kab. Indramayu',
    periode: 'Mar 2025 – Nov 2025',
    nilai: 'Rp 1.420.000.000',
    status: 'Selesai',
  },
  {
    id: 'PRJ-04',
    kode: 'KTN-2025-018',
    nama: 'Perencanaan Teknis Pembangunan Gedung Layanan Terpadu RSUD',
    penggunaJasa: 'Dinas Kesehatan Kab. Bandung',
    lokasi: 'Kab. Bandung',
    periode: 'Apr 2025 – Okt 2025',
    nilai: 'Rp 1.190.000.000',
    status: 'Selesai',
  },
  {
    id: 'PRJ-05',
    kode: 'KTN-2024-042',
    nama: 'Kajian Geoteknik & Penanganan Longsor Ruas Jalan Nasional',
    penggunaJasa: 'BPJN DKI Jakarta – Jawa Barat',
    lokasi: 'Kab. Cianjur',
    periode: 'Mei 2024 – Des 2024',
    nilai: 'Rp 1.650.000.000',
    status: 'Selesai',
  },
]

export const DEMO_SKK_ROWS: DemoSkkRow[] = [
  {
    id: 'SKK-1',
    proyek: 'Pengawasan Teknis Preservasi Jalan & Jembatan Koridor Selatan',
    penggunaJasa: 'Dinas Bina Marga Provinsi Jawa Barat',
    lokasi: 'Kab. Garut',
    periode: '10 Feb 2025 s/d 15 Nov 2025',
    hariEfektif: 279,
    jabatan: 'Ketua Tim',
  },
  {
    id: 'SKK-2',
    proyek: 'Kajian Geoteknik & Penanganan Longsor Ruas Jalan Nasional',
    penggunaJasa: 'BPJN DKI Jakarta – Jawa Barat',
    lokasi: 'Kab. Cianjur',
    periode: '02 Mei 2024 s/d 20 Des 2024',
    hariEfektif: 233,
    jabatan: 'Ahli Geoteknik',
  },
  {
    id: 'SKK-3',
    proyek: 'Perencanaan Teknis Penggantian Jembatan Rangka Baja',
    penggunaJasa: 'Dinas PUPR Kabupaten Sukabumi',
    lokasi: 'Kab. Sukabumi',
    periode: '14 Mar 2023 s/d 30 Okt 2023',
    hariEfektif: 231,
    jabatan: 'Ketua Tim',
  },
  {
    id: 'SKK-4',
    proyek: 'DED Penguatan Database Kondisi Jalan dan Jembatan Paket 2',
    penggunaJasa: 'Dinas PUPR Kota Bogor',
    lokasi: 'Kota Bogor',
    periode: '18 Apr 2022 s/d 12 Nov 2022',
    hariEfektif: 209,
    jabatan: 'Ahli Geoteknik',
  },
  {
    id: 'SKK-5',
    proyek: 'Supervisi Peningkatan Struktur Jalan Kabupaten Paket IV',
    penggunaJasa: 'Dinas PUPR Kabupaten Sumedang',
    lokasi: 'Kab. Sumedang',
    periode: '05 Feb 2021 s/d 28 Sep 2021',
    hariEfektif: 236,
    jabatan: 'Ahli Geoteknik',
  },
  {
    id: 'SKK-6',
    proyek: 'Studi Kelayakan & Penyelidikan Tanah Jalur Lingkar Timur',
    penggunaJasa: 'Dinas Bina Marga Provinsi Jawa Barat',
    lokasi: 'Kab. Kuningan',
    periode: '12 Jan 2020 s/d 20 Nov 2020',
    hariEfektif: 314,
    jabatan: 'Ahli Geoteknik',
  },
]

export const INITIAL_DEMO_ARCHIVES: DemoArchiveDoc[] = [
  {
    id: 'ARC-101',
    nomor: '01/REF-KTN/XII/2026',
    judul: 'Referensi Pengalaman — Ir. Hendra Wijaya (Ketua Tim)',
    kategori: 'Referensi',
    pembuat: 'Rizky Pratama',
    tanggal: '10 Des 2026',
    halaman: 18,
    status: 'Menunggu',
  },
  {
    id: 'ARC-102',
    nomor: '08/CV-KTN/XII/2026',
    judul: 'Daftar Riwayat Hidup — Rina Kusumawardhani (Ahli Jalan)',
    kategori: 'CV',
    pembuat: 'Siti Nurhaliza',
    tanggal: '09 Des 2026',
    halaman: 4,
    status: 'Disetujui',
  },
  {
    id: 'ARC-103',
    nomor: '03/PQ-KTN/XII/2026',
    judul: 'Dokumen Prakualifikasi — Preservasi Jalan Koridor Selatan',
    kategori: 'PQ',
    pembuat: 'Rizky Pratama',
    tanggal: '08 Des 2026',
    halaman: 26,
    status: 'Disetujui',
  },
  {
    id: 'ARC-104',
    nomor: '014/INV-KTN/XII/2026',
    judul: 'Invoice Termin II — DED Database Jalan & Jembatan Kota Bogor',
    kategori: 'Invoice',
    pembuat: 'Dewi Anggraini',
    tanggal: '06 Des 2026',
    halaman: 2,
    status: 'Menunggu',
  },
  {
    id: 'ARC-105',
    nomor: '05/CV-KTN/XI/2026',
    judul: 'Daftar Riwayat Hidup — Bambang Prasetyo (Ahli Jembatan)',
    kategori: 'CV',
    pembuat: 'Siti Nurhaliza',
    tanggal: '29 Nov 2026',
    halaman: 5,
    status: 'Draft',
  },
]

export const DEMO_MONTHLY_CHART = [
  { bulan: 'Jul', jumlah: 18 },
  { bulan: 'Agu', jumlah: 24 },
  { bulan: 'Sep', jumlah: 21 },
  { bulan: 'Okt', jumlah: 32 },
  { bulan: 'Nov', jumlah: 29 },
  { bulan: 'Des', jumlah: 38 },
]
