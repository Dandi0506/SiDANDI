import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  buildInvoicePlaceholdersFromProjectAndCompany,
  extractInvoiceWorkbookPlaceholders,
  formatTanggalTerbilangIndonesia,
} from '../src/invoiceSpreadsheetParser.ts'
import type { Project } from '../src/types.ts'

describe('Invoice Mapping (SPMK + Perusahaan + Excel MC/Rincian)', () => {
  it('formatTanggalTerbilangIndonesia menghasilkan format legal surat sewa yang persis', () => {
    assert.equal(
      formatTanggalTerbilangIndonesia('2026-07-27'),
      'Senin tanggal Dua Puluh Tujuh bulan Juli tahun Dua Ribu Dua Puluh Enam'
    )
    assert.equal(formatTanggalTerbilangIndonesia(''), '')
  })

  it('buildInvoicePlaceholdersFromProjectAndCompany memetakan metadata SPMK & profil PHL/NKP', () => {
    const sampleProject: Project = {
      id: 1,
      kode: 'PRJ-001',
      nama: 'Konsultan Pengawas Rehabilitasi Ruas Jalan Cibala - Cipeundeuy',
      pic: 'Endi Ramdani Surya',
      periode: '27 Juli 2026 – 24 September 2026',
      progres: 100,
      status: 'Selesai',
      startDate: '2026-07-27',
      endDate: '2026-09-24',
      spmkMetadata: {
        nomorSpmk: '11/01.0059/SPMK/PPK-BM/DPUTR/VII/2026',
        nomorKontrak: '11/01.0059/SPK/PPK-BM/DPUTR/VII/2026',
        tanggalKontrak: '2026-07-23',
        penggunaJasa: 'Dinas Pekerjaan Umum dan Tata Ruang Kab. Sumedang',
        lokasi: 'Kabupaten Sumedang',
        alamatInstansi: 'Jl. R.A. Kartini No. 13, Sumedang',
        durasiHari: 60,
        nilaiKontrak: 'Rp 63.136.800',
      },
    }

    const mapped = buildInvoicePlaceholdersFromProjectAndCompany(
      sampleProject,
      'phl',
      '24 September 2026'
    )

    assert.equal(mapped.nama_perusahaan, 'PT. Putra Hegar Lugina')
    assert.equal(mapped.direktur, 'Endi Ramdani Surya')
    assert.equal(mapped.nama_proyek, sampleProject.nama)
    assert.equal(mapped.nomor_spmk, '11/01.0059/SPMK/PPK-BM/DPUTR/VII/2026')
    assert.equal(mapped.tanggal_kontrak, '23 Juli 2026')
    assert.equal(mapped.tanggal_spmk, '27 Juli 2026')
    assert.equal(
      mapped.tanggal_sewa_terbilang,
      'Senin tanggal Dua Puluh Tujuh bulan Juli tahun Dua Ribu Dua Puluh Enam'
    )
    assert.equal(mapped.durasi_bulan, '2 bulan')
    assert.equal(
      mapped.terbilang_total,
      'Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah'
    )
  })

  it('extractInvoiceWorkbookPlaceholders membaca MC, PPN 11%, Terbilang, & biaya Sewa dari Excel', () => {
    const wb = XLSX.utils.book_new()
    const mcSheet = XLSX.utils.aoa_to_sheet([
      ['PEMERINTAH DAERAH KABUPATEN SUMEDANG'],
      ['DINAS PEKERJAAN UMUM DAN TATA RUANG'],
      ['Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy'],
      ['27 Juli 2026 s/d 24 September 2026'],
      ['I.', 'BIAYA LANGSUNG PERSONIL', 46200000],
      ['II.', 'BIAYA LANGSUNG NON PERSONIL', 10680000],
      ['A', 'JUMLAH (TANPA PPN)', 56880000],
      ['B', 'PAJAK PERTAMBAHAN NILAI ( PPN ) 11 %', 6256800],
      ['C', 'JUMLAH TOTAL PEKERJAAN (TERMASUK PPN)', 63136800],
      ['E', 'PRESTASI PEKERJAAN (%)', 100],
    ])
    const rincianSheet = XLSX.utils.aoa_to_sheet([
      ['1', 'Supervision Engineer', 1, 2, 2, 23100000, 46200000],
      ['1', 'Sewa Kendaraan Roda Dua', 1, 2, 2, 1750000, 3500000],
      ['1', 'Sewa Kantor', 6, 2, 12, 145000, 1740000],
      ['1', 'Sewa Laptop', 1, 2, 2, 700000, 1400000],
    ])
    XLSX.utils.book_append_sheet(wb, mcSheet, 'MC')
    XLSX.utils.book_append_sheet(wb, rincianSheet, 'Rincian 1')

    const ext = extractInvoiceWorkbookPlaceholders(wb)
    assert.equal(ext.persen_termin, '100%')
    assert.equal(ext.durasi_bulan, '2 bulan')
    assert.equal(
      ext.terbilang_total,
      'Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah'
    )
    assert.equal(ext.terbilang_sewa_motor, 'Tiga Juta Lima Ratus Ribu Rupiah')
    assert.equal(ext.terbilang_sewa_kantor, 'Satu Juta Tujuh Ratus Empat Puluh Ribu Rupiah')
    assert.equal(ext.terbilang_sewa_laptop, 'Satu Juta Empat Ratus Ribu Rupiah')
  })
})
