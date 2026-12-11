import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeGeminiEmployeeExtraction } from '../server/dev/aiLab.mjs'
import {
  detectPageDocTypes,
  extractFromIjazahBlock,
  extractFromSkkBlock,
  formatNpwpDigits,
  formatPdfParseError,
  getCompanyFullName,
  isLowQualityPdfText,
  normalizeOcrDigits,
  summarizePdfExtraction,
} from '../src/features/pegawai/pegawaiParsers.ts'

describe('Pegawai PDF OCR Helpers', () => {
  it('normalizeOcrDigits memperbaiki huruf yang tertukar angka pada NIK/NPWP', () => {
    assert.equal(normalizeOcrDigits('3273O1240588OOOl'), '3273012405880001')
    assert.equal(normalizeOcrDigits('08.l23.4S6.7-89O.000'), '081234567890000')
    assert.equal(normalizeOcrDigits('B2-G5-Z1'), '826521')
  })

  it('formatNpwpDigits memformat 15 digit NPWP standar dan mempertahankan 16 digit', () => {
    assert.equal(formatNpwpDigits('081234567890000'), '08.123.456.7-890.000')
    assert.equal(formatNpwpDigits('3273012405880001'), '3273012405880001')
    assert.equal(formatNpwpDigits('12345'), '')
  })

  it('summarizePdfExtraction memisahkan 10 kolom utama template referensi dengan akurat', () => {
    const summary = summarizePdfExtraction({
      nama: 'Ir. Hendra Wijaya',
      nama_perusahaan: getCompanyFullName('nkp'),
      tempat_tanggal_lahir: 'Bandung, 10 Mei 1979',
      pendidikan_jenjang_1: 'S1',
      pendidikan_jurusan_1: 'Teknik Sipil',
      pendidikan_institusi_1: 'Institut Teknologi Nasional',
      no_ijazah_1: 'BKS-1437/ITENAS-07706/04/2003',
      skk_okupasi_1: 'Ahli Geoteknik',
    })
    assert.equal(summary.totalKeyFields, 10)
    assert.ok(summary.filledLabels.includes('Nama Personil'))
    assert.ok(summary.filledLabels.includes('Nama Perusahaan'))
    assert.ok(summary.filledLabels.includes('Tempat / Tanggal Lahir'))
    assert.ok(summary.filledLabels.includes('No. Ijazah'))
    assert.ok(summary.filledLabels.includes('Posisi Yang Diusulkan'))
    assert.ok(summary.filledLabels.includes('Pendidikan Non Formal / Okupasi SKK'))
    assert.deepEqual(summary.missingLabels, ['No. Reg / Sertifikat SKK'])
  })

  it('formatPdfParseError mengekstrak pesan dari Error, string, dan ErrorEvent-like object', () => {
    assert.equal(formatPdfParseError(new Error('PDF rusak')), 'PDF rusak')
    assert.equal(formatPdfParseError('Worker gagal'), 'Worker gagal')
    assert.equal(formatPdfParseError({ message: 'Script error.' }), 'Script error.')
    assert.match(formatPdfParseError(null), /Gagal membaca file PDF/)
  })

  it('isLowQualityPdfText mendeteksi lapisan teks OCR rusak (CJK/simbol) agar dipaksa OCR ulang', () => {
    const corruptedItenas =
      'Nomα S寄r吊io雪のh: 8購-事43 7/I惟NAS-0770/04/2003 漢NS丁営丁UT T要KNOしOG書NAS看ONAL program s書udi T駄NIK SiPIL'
    assert.equal(isLowQualityPdfText(corruptedItenas), true)
    assert.equal(isLowQualityPdfText('teks pendek'), true)

    const cleanIjazah =
      'Nomor seri ijazah: BKS-1437/ITENAS-07706/04/2003 INSTITUT TEKNOLOGI NASIONAL Memberikan ijazah kepada RUBI WAHYU PRANATA program studi TEKNIK SIPIL dinyatakan lulus pada 17 April 2003.'
    assert.equal(isLowQualityPdfText(cleanIjazah), false)
  })

  it('detectPageDocTypes mengenali halaman gabungan KTP + NPWP sekaligus tanpa menjatuhkan KTP', () => {
    const combinedKtpNpwp = `
      PROVINSI JAWA BARAT KOTA BANDUNG
      NIK : 3273012405880001
      Nama : RUBI WAHYU PRANATA
      Tempat/Tgl Lahir : BANDUNG, 24-05-1988
      Kel/Desa : SUKALUYU
      Kecamatan : CIBEUNYING KALER
      Status Perkawinan : KAWIN
      Kewarganegaraan : WNI
      DIREKTORAT JENDERAL PAJAK
      NPWP : 08.123.456.7-423.000
      KPP PRATAMA BANDUNG CIBEUNYING
    `
    const types = detectPageDocTypes(combinedKtpNpwp)
    assert.ok(types.includes('npwp'))
    assert.ok(types.includes('ktp'))

    const npwpOnly = 'DIREKTORAT JENDERAL PAJAK NIK/NPWP 08.123.456.7-423.000 KPP PRATAMA BANDUNG'
    assert.deepEqual(detectPageDocTypes(npwpOnly), ['npwp'])
  })

  it('extractFromIjazahBlock mengekstrak format ijazah ITENAS dengan Nomor seri ijazah & lulus tanpa kata tanggal', () => {
    const itenasText = `
      Nomor seri ijazah: BKS-1437/ITENAS-07706/04/2003
      INSTITUT TEKNOLOGI NASIONAL
      Memberikan ijazah kepada RUBI WAHYU PRANATA
      lahir di Bandung pada tanggal 10 Mei 1979
      program pendidikan SARJANA STRATA SATU
      program studi TEKNIK SIPIL status BERAKREDITASI
      dinyatakan lulus pada 17 April 2003.
      Oleh karena itu kepadanya diberikan gelar SARJANA TEKNIK (S.T.)
    `
    const out: Record<string, string> = {}
    extractFromIjazahBlock(itenasText, out)

    assert.equal(out.pendidikan_no_ijazah_1, 'BKS-1437/ITENAS-07706/04/2003')
    assert.equal(out.no_ijazah_1, 'BKS-1437/ITENAS-07706/04/2003')
    assert.equal(out.pendidikan_institusi_1, 'INSTITUT TEKNOLOGI NASIONAL')
    assert.equal(out.pendidikan_jenjang_1, 'S1')
    assert.equal(out.pendidikan_jurusan_1, 'TEKNIK SIPIL')
    assert.equal(out.pendidikan_tanggal_lulus_1, '17 April 2003')
    assert.equal(out.tempat_tanggal_lahir, 'Bandung, 10 Mei 1979')
    assert.equal(out.nama, 'RUBI WAHYU PRANATA')
  })

  it('extractFromSkkBlock mengekstrak No. Reg, Jabatan Kerja/Okupasi, dan fallback nama', () => {
    const skkText = `
      SERTIFIKAT KOMPETENSI KERJA
      No. Reg : 74321 2141 7 00001234 2023
      Dengan ini menyatakan bahwa : RUBI WAHYU PRANATA
      Telah kompeten pada bidang:
      Klasifikasi : Sipil
      Subklasifikasi : Jalan
      Jabatan Kerja : Ahli Madya Teknik Jalan
      Jenjang : 8 (Delapan)
    `
    const out: Record<string, string> = {}
    extractFromSkkBlock(skkText, out)

    assert.equal(out.skk_nomor_1, '74321 2141 7 00001234 2023')
    assert.equal(out.skk_okupasi_1, 'Ahli Madya Teknik Jalan')
    assert.equal(out.jabatan, 'Ahli Madya Teknik Jalan')
    assert.equal(out.nama, 'RUBI WAHYU PRANATA')
  })

  it('extractFromIjazahBlock mengenali jenjang Magister (S2) dan Diploma III (D3)', () => {
    const s2Out: Record<string, string> = {}
    extractFromIjazahBlock(
      'UNIVERSITAS INDONESIA Program Magister Program Studi Manajemen Konstruksi',
      s2Out
    )
    assert.equal(s2Out.pendidikan_jenjang_1, 'S2')

    const d3Out: Record<string, string> = {}
    extractFromIjazahBlock(
      'POLITEKNIK NEGERI BANDUNG Program Diploma III Program Studi Teknik Sipil',
      d3Out
    )
    assert.equal(d3Out.pendidikan_jenjang_1, 'D3')
  })

  it('normalizeGeminiEmployeeExtraction menyaring key tidak dikenal, membuang placeholder kosong, dan menyinkronkan no_ijazah_1 & jabatan', () => {
    const normalized = normalizeGeminiEmployeeExtraction({
      nama: '  Rubi Wahyu Pranata, S.T.  ',
      tempat_lahir: 'Bandung',
      tanggal_lahir: '10 Mei 1979',
      pendidikan_jenjang_1: 'S1',
      pendidikan_jurusan_1: 'Teknik Sipil',
      pendidikan_institusi_1: 'Institut Teknologi Nasional',
      pendidikan_no_ijazah_1: 'BKS-1437/ITENAS-07706/04/2003',
      skk_okupasi_1: 'Ahli Madya Teknik Jalan',
      skk_nomor_1: '74321 2141 7 00001234 2023',
      npwp: '-',
      nik: 'N/A',
      unknown_evil_key: 'should-be-dropped',
    })

    assert.equal(normalized.nama, 'Rubi Wahyu Pranata, S.T.')
    assert.equal(normalized.tempat_tanggal_lahir, 'Bandung, 10 Mei 1979')
    assert.equal(normalized.no_ijazah_1, 'BKS-1437/ITENAS-07706/04/2003')
    assert.equal(normalized.pendidikan_no_ijazah_1, 'BKS-1437/ITENAS-07706/04/2003')
    assert.equal(normalized.jabatan, 'Ahli Madya Teknik Jalan')
    assert.equal('npwp' in normalized, false)
    assert.equal('nik' in normalized, false)
    assert.equal('unknown_evil_key' in normalized, false)
  })
})
