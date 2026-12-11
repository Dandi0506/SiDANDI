import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSpmkExtraction } from '../server/dev/aiLab.mjs'
import {
  computeContractScheduleProgress,
  formatIndonesianPeriod,
  parseIndonesianDateToYmd,
  parseSpmkTextToProject,
} from '../src/features/proyek/spmkParser.ts'

describe('Proyek SPMK Parser & Jadwal Kontrak Otomatis', () => {
  it('parseIndonesianDateToYmd dan formatIndonesianPeriod mengonversi tanggal Indonesia dengan akurat', () => {
    assert.equal(parseIndonesianDateToYmd('25 September 2024'), '2024-09-25')
    assert.equal(parseIndonesianDateToYmd('23 November 2024.'), '2024-11-23')
    assert.equal(
      formatIndonesianPeriod('2024-09-25', '2024-11-23'),
      '25 September 2024 – 23 November 2024'
    )
  })

  it('parseSpmkTextToProject mengekstrak seluruh metadata inti dan 4 deliverables dari SPMK Barito Utara', () => {
    const sampleSpmk = `
      PEMERINTAH KABUPATEN BARITO UTARA
      DINAS PEKERJAAN UMUM DAN PENATAAN RUANG
      ALAMAT : JALAN PENDREH KM.1 MUARA TEWEH KALIMANTAN TENGAH
      SURAT PERINTAH MULAI KERJA (SPMK)
      Nomor : 392/IX/DPUPR-BM/2024
      Paket Pekerjaan Jasa Konsultansi Konstruksi
      PERENCANAAN PEMBANGUNAN JEMBATAN SIKAN TUMPUNG LAUNG (LANJUTAN)
      Yang bertanda tangan di bawah ini:
      Nama : SUBIYANTORO, S.T., M.T
      Jabatan : Kepala Bidang Bina Marga Dinas Pekerjaan Umum dan Penataan Ruang Kab. Barito Utara.
      Alamat : Kantor Dinas Pekerjaan Umum dan Penataan Ruang Kabupaten Barito Utara Jl. Pendreh KM 1 Muara Teweh
      Selanjutnya disebut sebagai Pejabat Penandatangan Kontrak;
      Berdasarkan Surat Perjanjian Pekerjaan PERENCANAAN PEMBANGUNAN JEMBATAN SIKAN TUMPUNG LAUNG (LANJUTAN) nomor 391/IX/DPUPR-BM/2024 tanggal 25 September 2024,
      bersama ini memerintahkan:
      Nama : ENDI RAMDANI SURYA
      Jabatan : Direktur PT. NUSA KARYA PEMBANGUNAN
      Alamat : Rukan Puri Dago Jln. Terusan Jakarta No. 392 Lt. 2 Kel. Sukamiskin, Kec. Arcamanik, Kota Bandung 40293
      selanjutnya disebut sebagai Penyedia Jasa Konsultansi;
      1. Macam pekerjaan : PERENCANAAN PEMBANGUNAN JEMBATAN SIKAN TUMPUNG LAUNG (LANJUTAN)
      2. Tanggal mulai kerja : 25 September 2024;
      3. Syarat-syarat pekerjaan : Sesuai dengan persyaratan dan ketentuan Kontrak;
      4. Waktu penyelesaian : Selama 60 (Enam Puluh) Hari Kalender dan pekerjaan harus sudah selesai pada 23 November 2024.
      5. Hasil Pekerjaan : Dokumen Perencanaan yang akan menjadi pedoman dalam pelaksanaan fisik akan terdiri:
      a) Laporan Perencanaan (5 eksemplar)
      b) Gambar Rencana dan Detail Konstruksi (masing-masing 7 Ek)
      c) Rencana Anggaran Biaya (RAB) (masing-masing 1 Eks)
      d) Dokumen Tender berupa Spesifikasi Teknis, Rencana Kerja dan KAK.
      6. Sanksi : Untuk pekerjaan ini besar denda keterlambatan...
      NIP. 197407172008011020
    `
    const parsed = parseSpmkTextToProject(sampleSpmk)
    assert.equal(parsed.nomorSpmk, '392/IX/DPUPR-BM/2024')
    assert.equal(parsed.nomorKontrak, '391/IX/DPUPR-BM/2024')
    assert.equal(parsed.tanggalKontrak, '2024-09-25')
    assert.equal(parsed.nama, 'PERENCANAAN PEMBANGUNAN JEMBATAN SIKAN TUMPUNG LAUNG (LANJUTAN)')
    assert.equal(parsed.startDate, '2024-09-25')
    assert.equal(parsed.endDate, '2024-11-23')
    assert.equal(parsed.durasiHari, 60)
    assert.equal(parsed.ppkNama, 'SUBIYANTORO, S.T., M.T')
    assert.equal(parsed.ppkNip, '197407172008011020')
    assert.equal(parsed.direkturPenyedia, 'ENDI RAMDANI SURYA')
    assert.equal(parsed.penyediaJasa, 'PT. NUSA KARYA PEMBANGUNAN')
    assert.ok(parsed.penggunaJasa?.includes('DINAS PEKERJAAN UMUM'))
    assert.ok(parsed.lokasi?.includes('KABUPATEN BARITO UTARA'))
    assert.equal(parsed.deliverables?.length, 4)
    assert.ok(parsed.deliverables?.[0].label.includes('Laporan Perencanaan'))
  })

  it('computeContractScheduleProgress menghitung fase persiapan, berjalan, lewat tenggat, dan selesai', () => {
    const prep = computeContractScheduleProgress('2026-05-01', '2026-06-30', 'Berjalan', '2026-04-20')
    assert.equal(prep.phase, 'persiapan')
    assert.equal(prep.percent, 0)

    const running = computeContractScheduleProgress('2026-05-01', '2026-05-10', 'Berjalan', '2026-05-05')
    assert.equal(running.phase, 'berjalan')
    assert.equal(running.elapsedDays, 5)
    assert.equal(running.totalDays, 10)
    assert.equal(running.percent, 50)

    const overdue = computeContractScheduleProgress('2026-05-01', '2026-05-10', 'Berjalan', '2026-05-15')
    assert.equal(overdue.phase, 'lewat')
    assert.equal(overdue.percent, 100)

    const done = computeContractScheduleProgress('2026-05-01', '2026-05-10', 'Selesai', '2026-05-05')
    assert.equal(done.phase, 'selesai')
    assert.equal(done.percent, 100)
  })

  it('normalizeSpmkExtraction menormalisasi JSON Gemini Vision dan menyaring field kosong', () => {
    const norm = normalizeSpmkExtraction({
      nama: '  Perencanaan Jembatan Sikan  ',
      nomorSpmk: '392/IX/DPUPR-BM/2024',
      startDate: '2024-09-25',
      endDate: '2024-11-23',
      durasiHari: '60',
      nilaiKontrak: '-',
      deliverables: ['Laporan Perencanaan', 'RAB'],
    })
    assert.equal(norm.nama, 'Perencanaan Jembatan Sikan')
    assert.equal(norm.durasiHari, 60)
    assert.equal('nilaiKontrak' in norm, false)
    assert.equal(norm.deliverables?.length, 2)
    assert.equal(norm.deliverables?.[0].done, false)
  })
})
