import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  applySmartInvoiceFieldChange,
  buildInvoicePlaceholdersFromProjectAndCompany,
  buildPaymentTerminPlaceholders,
  buildPhoPlaceholders,
  buildSewaAgreementMeta,
  buildSplitIndonesianDatePlaceholders,
  extractInvoiceWorkbookPlaceholders,
  formatAngkaComma,
  formatInvoiceFieldLabel,
  formatRupiahComma,
  formatTanggalTerbilangIndonesia,
  getDynamicSewaFieldHint,
  isDynamicAssetPhotoKey,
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

  it('formatInvoiceFieldLabel menghilangkan {} dan _ menjadi label ramah pengguna', () => {
    assert.equal(formatInvoiceFieldLabel('nomor_surat_spmk'), 'Nomor Surat SPMK')
    assert.equal(formatInvoiceFieldLabel('{nilai_total_ppn}'), 'Nilai Total PPN')
    assert.equal(formatInvoiceFieldLabel('%header'), 'Header (Gambar)')
    assert.equal(formatInvoiceFieldLabel('%foto_ktp'), 'Foto KTP (Gambar)')
  })

  it('buildSplitIndonesianDatePlaceholders & applySmartInvoiceFieldChange mengisi tanggal terpecah dari 27/07/2027, _kapital, dan _terbilang otomatis', () => {
    const split = buildSplitIndonesianDatePlaceholders('27/07/2027')
    assert.equal(split.hari, 'Selasa')
    assert.equal(split.tanggal, '27')
    assert.equal(split.tanggal_terbilang, 'Dua Puluh Tujuh')
    assert.equal(split.bulan, 'Juli')
    assert.equal(split.bulan_romawi, 'VII')
    assert.equal(split.tahun, '2027')
    assert.equal(split.tahun_terbilang, 'Dua Ribu Dua Puluh Tujuh')
    assert.equal(split.dd_bulan_yyyy, '27 Juli 2027')
    assert.equal(split.dd_mm_yyyy, '27/07/2027')
    assert.equal(split.tanggal_surat, 'Bandung, 27 Juli 2027')

    const next1 = applySmartInvoiceFieldChange(
      {},
      'nama_pihak_kedua_kapital',
      'Muhtar',
      ['nama_pihak_kedua_kapital']
    )
    assert.equal(next1.nama_pihak_kedua_kapital, 'MUHTAR')

    const next2 = applySmartInvoiceFieldChange(
      {},
      'harga_sewa_kantor',
      '1.740.000',
      ['harga_sewa_kantor', 'harga_sewa_kantor_terbilang']
    )
    assert.equal(next2.harga_sewa_kantor_terbilang, 'Satu Juta Tujuh Ratus Empat Puluh Ribu Rupiah')
  })

  it('buildSewaAgreementMeta memetakan preset Kantor/Motor/Laptop dan Custom ke judul serta placeholder foto', () => {
    const kantor = buildSewaAgreementMeta('kantor')
    assert.equal(kantor.judulSurat, 'PERJANJIAN SEWA KANTOR')
    assert.equal(kantor.judulFoto, 'FOTO KANTOR')
    assert.equal(kantor.fotoPlaceholderKey, '%foto_kantor')
    assert.equal(kantor.placeholders.judul_surat, 'PERJANJIAN SEWA KANTOR')
    assert.equal(kantor.placeholders.judul_perjanjian, 'PERJANJIAN SEWA KANTOR')
    assert.equal(kantor.placeholders.judul_foto, 'FOTO KANTOR')
    assert.equal(kantor.placeholders.jenis_sewa, 'Kantor')
    assert.equal(kantor.placeholders.jenis_sewa_kapital, 'KANTOR')

    const motor = buildSewaAgreementMeta('motor')
    assert.equal(motor.judulSurat, 'PERJANJIAN SEWA MOTOR')
    assert.equal(motor.judulFoto, 'FOTO MOTOR')
    assert.equal(motor.fotoPlaceholderKey, '%foto_motor')

    const laptop = buildSewaAgreementMeta('laptop')
    assert.equal(laptop.judulSurat, 'PERJANJIAN SEWA LAPTOP')
    assert.equal(laptop.judulFoto, 'FOTO LAPTOP')
    assert.equal(laptop.fotoPlaceholderKey, '%foto_laptop')

    const customLower = buildSewaAgreementMeta('custom', 'alat ukur')
    assert.equal(customLower.label, 'Alat Ukur')
    assert.equal(customLower.slug, 'alat_ukur')
    assert.equal(customLower.judulSurat, 'PERJANJIAN SEWA ALAT UKUR')
    assert.equal(customLower.judulFoto, 'FOTO ALAT UKUR')
    assert.equal(customLower.fotoPlaceholderKey, '%foto_alat_ukur')

    const customMixed = buildSewaAgreementMeta('custom', 'AC Portable')
    assert.equal(customMixed.label, 'AC Portable')
    assert.equal(customMixed.judulSurat, 'PERJANJIAN SEWA AC PORTABLE')
    assert.equal(customMixed.fotoPlaceholderKey, '%foto_ac_portable')

    const customEmpty = buildSewaAgreementMeta('custom', '   ')
    assert.equal(customEmpty.label, '')
    assert.equal(customEmpty.judulSurat, '')
    assert.equal(customEmpty.judulFoto, '')
    assert.equal(customEmpty.fotoPlaceholderKey, '%foto_sewa')
  })

  it('isDynamicAssetPhotoKey membedakan foto objek sewa dari header, TTD, KTP, dan STNK', () => {
    assert.equal(isDynamicAssetPhotoKey('%foto_kantor'), true)
    assert.equal(isDynamicAssetPhotoKey('%foto_motor'), true)
    assert.equal(isDynamicAssetPhotoKey('%foto_laptop'), true)
    assert.equal(isDynamicAssetPhotoKey('%foto_sewa'), true)
    assert.equal(isDynamicAssetPhotoKey('%foto'), true)
    assert.equal(isDynamicAssetPhotoKey('%foto_alat_ukur'), true)

    assert.equal(isDynamicAssetPhotoKey('%header'), false)
    assert.equal(isDynamicAssetPhotoKey('%foto_ktp'), false)
    assert.equal(isDynamicAssetPhotoKey('%foto_stnk'), false)
    assert.equal(isDynamicAssetPhotoKey('%ttd'), false)
    assert.equal(isDynamicAssetPhotoKey('foto_kantor'), false)
  })

  it('getDynamicSewaFieldHint menyesuaikan label foto, placeholder judul, dan jenis sewa', () => {
    const motor = buildSewaAgreementMeta('motor')
    assert.deepEqual(getDynamicSewaFieldHint('%foto_kantor', motor), {
      label: 'Foto Motor (Gambar)',
      placeholder: '%foto_motor',
    })
    assert.deepEqual(getDynamicSewaFieldHint('judul_perjanjian', motor), {
      placeholder: 'PERJANJIAN SEWA MOTOR',
    })
    assert.deepEqual(getDynamicSewaFieldHint('judul_foto', motor), {
      placeholder: 'FOTO MOTOR',
    })
    assert.deepEqual(getDynamicSewaFieldHint('jenis_sewa', motor), {
      placeholder: 'Motor',
    })
    assert.deepEqual(getDynamicSewaFieldHint('jenis_sewa_kapital', motor), {
      placeholder: 'MOTOR',
    })

    const custom = buildSewaAgreementMeta('custom', 'alat ukur')
    assert.deepEqual(getDynamicSewaFieldHint('%foto_kantor', custom), {
      label: 'Foto Alat Ukur (Gambar)',
      placeholder: '%foto_alat_ukur',
    })
  })

  it('formatRupiahComma, buildPaymentTerminPlaceholders, dan profil Akita memetakan Surat Permohonan Pembayaran', () => {
    assert.equal(formatAngkaComma(63136800), '63.136.800,00')
    assert.equal(formatRupiahComma(63136800), 'Rp. 63.136.800,00')

    const termin100 = buildPaymentTerminPlaceholders(63136800, '100')
    assert.equal(termin100.persenTermin, '100%')
    assert.equal(termin100.placeholders.nilai_kontrak, 'Rp. 63.136.800,00')
    assert.equal(termin100.placeholders.nilai_pembayaran, 'Rp. 63.136.800,00')
    assert.equal(
      termin100.placeholders.terbilang_total,
      'Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah'
    )

    const termin50 = buildPaymentTerminPlaceholders(63136800, '50')
    assert.equal(termin50.persenTermin, '50%')
    assert.equal(termin50.placeholders.nilai_pembayaran, 'Rp. 31.568.400,00')
    assert.equal(
      termin50.placeholders.terbilang_pembayaran,
      'Tiga Puluh Satu Juta Lima Ratus Enam Puluh Delapan Ribu Empat Ratus Rupiah'
    )

    const terminCustom = buildPaymentTerminPlaceholders(63136800, 'custom', '25%')
    assert.equal(terminCustom.persenTermin, '25%')
    assert.equal(terminCustom.paymentAmount, 15784200)
    assert.equal(terminCustom.placeholders.nilai_pembayaran, 'Rp. 15.784.200,00')

    const akita = buildInvoicePlaceholdersFromProjectAndCompany(
      undefined,
      'akita',
      '24 September 2026'
    )
    assert.equal(akita.nama_perusahaan, 'PT. Akita Consultant Engineering')
    assert.equal(akita.nama_perusahaan_kapital, 'PT. AKITA CONSULTANT ENGINEERING')
    assert.equal(akita.direktur_kapital, 'RIKA NURAINI, SE')
    assert.equal(akita.jabatan_tujuan, 'Kuasa Pengguna Anggaran')
    assert.equal(akita.nama_bank, 'BJB Cabang Buah Batu')
    assert.equal(akita.atas_nama_rekening, 'AKITA CONSULTANT ENGINEERING PT')
    assert.equal(akita.no_rekening, '0081214721472')

    const updatedPay = applySmartInvoiceFieldChange(
      {},
      'nilai_pembayaran',
      'Rp. 31.568.400,00',
      ['nilai_pembayaran', 'terbilang_total']
    )
    assert.equal(
      updatedPay.terbilang_total,
      'Tiga Puluh Satu Juta Lima Ratus Enam Puluh Delapan Ribu Empat Ratus Rupiah'
    )
    assert.equal(
      updatedPay.terbilang_pembayaran,
      'Tiga Puluh Satu Juta Lima Ratus Enam Puluh Delapan Ribu Empat Ratus Rupiah'
    )
  })

  it('buildPhoPlaceholders, tanggal_surat_pho, dan endDate Proyek memetakan Surat Permohonan PHO', () => {
    const pho1 = buildPhoPlaceholders('1_berkas')
    assert.equal(pho1.lampiran, '1 (Satu) Berkas')
    assert.equal(pho1.lampiran_pho, '1 (Satu) Berkas')
    assert.equal(pho1.perihal, 'Surat Permohonan PHO')
    assert.equal(pho1.perihal_pho, 'Surat Permohonan PHO')
    assert.equal(pho1.persen_realisasi, '100%')

    const pho2 = buildPhoPlaceholders('2_berkas')
    assert.equal(pho2.lampiran, '2 (Dua) Berkas')

    const phoCustom = buildPhoPlaceholders('custom', '3 (Tiga) Berkas', '95')
    assert.equal(phoCustom.lampiran, '3 (Tiga) Berkas')
    assert.equal(phoCustom.persen_realisasi, '95%')

    const splitPho = buildSplitIndonesianDatePlaceholders('30/09/2026')
    assert.equal(splitPho.tanggal_surat_pho, 'Bandung, 30 September 2026')

    const mapped = buildInvoicePlaceholdersFromProjectAndCompany(
      {
        id: 2,
        kode: 'PRJ-002',
        nama: 'Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy',
        pic: 'Rika Nuraini, SE',
        periode: '27 Juli 2026 – 24 September 2026',
        progres: 100,
        status: 'Selesai',
        startDate: '2026-07-27',
        endDate: '2026-09-24',
      },
      'akita',
      '30 September 2026'
    )
    assert.equal(mapped.ppk_jabatan, 'Pejabat Pembuat Komitmen')
    assert.equal(mapped.jabatan_tujuan_pho, 'Pejabat Pembuat Komitmen')
    assert.equal(mapped.lampiran, '1 (Satu) Berkas')
    assert.equal(mapped.persen_realisasi, '100%')
    assert.equal(mapped.tanggal_selesai_pekerjaan, '24 September 2026')
    assert.equal(mapped.tanggal_surat_pho, 'Bandung, 24 September 2026')
  })
})
