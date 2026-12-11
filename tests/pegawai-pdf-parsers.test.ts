import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  formatNpwpDigits,
  formatPdfParseError,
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

  it('summarizePdfExtraction memisahkan kolom terbaca dan belum terbaca dengan akurat', () => {
    const summary = summarizePdfExtraction({
      nama: 'Ir. Hendra Wijaya',
      nik: '3273012405880001',
      alamat: 'Jl. Diponegoro No. 12',
      skk_okupasi_1: 'Ahli Geoteknik',
    })
    assert.equal(summary.totalKeyFields, 10)
    assert.ok(summary.filledLabels.includes('Nama Lengkap'))
    assert.ok(summary.filledLabels.includes('NIK'))
    assert.ok(summary.filledLabels.includes('Alamat Lengkap'))
    assert.ok(summary.filledLabels.includes('Jabatan / Okupasi SKK'))
    assert.ok(summary.missingLabels.includes('NPWP'))
    assert.ok(summary.missingLabels.includes('Nomor Sertifikat SKK'))
  })

  it('formatPdfParseError mengekstrak pesan dari Error, string, dan ErrorEvent-like object', () => {
    assert.equal(formatPdfParseError(new Error('PDF rusak')), 'PDF rusak')
    assert.equal(formatPdfParseError('Worker gagal'), 'Worker gagal')
    assert.equal(formatPdfParseError({ message: 'Script error.' }), 'Script error.')
    assert.match(formatPdfParseError(null), /Gagal membaca file PDF/)
  })
})
