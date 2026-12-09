// Unit & Business Logic Testing: Multi-Company JIT duration, DOCX generation integrity, dan RFC 6238 TOTP.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import { formatMinutesId, JIT_PRESET_MINUTES } from '../src/jitDuration.ts'
import { buildData } from '../src/docx.ts'
import { makeUniqueZipEntryName, parseNumeric } from '../src/invoiceSpreadsheetParser.ts'
import { buildApiHeaders } from '../src/services/httpClient.ts'
import { fmtBytes, formatUptime } from '../src/features/dev-console/formatters.ts'

describe('Multi-Company JIT Admin Duration (formatMinutesId & presets)', () => {
  it('menyediakan preset kelipatan 1, 2, 6, 12, dan 24 jam secara tepat', () => {
    assert.deepEqual(
      JIT_PRESET_MINUTES.map((p) => p.minutes),
      [60, 120, 360, 720, 1440]
    )
  })

  it('memformat durasi menit & jam termasuk batas bawah (1m) dan batas atas (1440m)', () => {
    assert.equal(formatMinutesId(1), '1 menit')
    assert.equal(formatMinutesId(45), '45 menit')
    assert.equal(formatMinutesId(60), '1 jam')
    assert.equal(formatMinutesId(90), '1 jam 30 menit')
    assert.equal(formatMinutesId(120), '2 jam')
    assert.equal(formatMinutesId(1440), '24 jam')
    assert.equal(formatMinutesId(0), '1 menit')
  })
})

describe('Document Generation & Placeholder Integrity (DOCX)', () => {
  it('membangun payload placeholder bersih dan merender berkas .docx valid tanpa kebocoran undefined', () => {
    // Bangun arsip OOXML .docx minimal di memori
    const zip = new PizZip()
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    )
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>'
    )
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        '<w:p><w:r><w:t>Nama: {nama} | Jabatan: {jabatan} | Proyek: {nama_proyek} | Nomor: {nomor}</w:t></w:r></w:p>' +
        '</w:body></w:document>'
    )

    const data = buildData({
      proyek: {
        id: 1,
        kode: 'PRJ-QA-01',
        nama: 'Pengawasan Jembatan KSO',
        pic: 'Ir. Bagas',
        periode: 'Jan - Des 2026',
        progres: 50,
        status: 'Berjalan',
      },
      tanggal: '2 Desember 2026',
      nomor: '001/NKP/XII/2026',
      customValues: {
        nama: 'Ir. Bagas Pratama, MT',
        jabatan: 'Ahli Madya Geoteknik',
      },
    })

    const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true })
    doc.render(data)
    const outBuf = doc.getZip().generate({ type: 'nodebuffer' })

    // Validasi magic bytes ZIP/DOCX ('PK')
    assert.equal(outBuf[0], 0x50)
    assert.equal(outBuf[1], 0x4b)

    const renderedXml = new PizZip(outBuf).file('word/document.xml')?.asText() || ''
    assert.match(renderedXml, /Ir\. Bagas Pratama, MT/)
    assert.match(renderedXml, /Ahli Madya Geoteknik/)
    assert.match(renderedXml, /Pengawasan Jembatan KSO/)
    assert.match(renderedXml, /001\/NKP\/XII\/2026/)
    assert.doesNotMatch(renderedXml, /undefined|NaN/)
  })

  it('mengisolasi token TTD per dokumen sehingga TTD yang dikosongkan tidak pernah mewarisi byte sebelumnya', () => {
    const first = buildData({
      proyek: undefined,
      tanggal: '2 Desember 2026',
      nomor: 'TTD-01',
      customValues: {
        nama: 'Personil Satu',
        '%ttd': new Uint8Array([1, 2, 3, 4]),
      },
    })
    assert.match(String(first['%ttd']), /^__SIDANDI_TTD_\d+__$/)
    assert.equal(first['ttd'], first['%ttd'])

    const cleared = buildData({
      proyek: undefined,
      tanggal: '2 Desember 2026',
      nomor: 'TTD-02',
      customValues: {
        nama: 'Personil Tanpa TTD',
        '%ttd': '',
        ttd: '',
      },
    })
    assert.equal(cleared['%ttd'], '')
    assert.equal(cleared['ttd'], '')

    const second = buildData({
      proyek: undefined,
      tanggal: '2 Desember 2026',
      nomor: 'TTD-03',
      customValues: {
        nama: 'Personil Dua',
        '%ttd': new Uint8Array([5, 6, 7, 8]),
      },
    })
    assert.match(String(second['%ttd']), /^__SIDANDI_TTD_\d+__$/)
    assert.notEqual(second['%ttd'], first['%ttd'])
  })
})

describe('Parser Spreadsheet & ZIP Entry Deduplication', () => {
  it('parseNumeric menangani format desimal titik, koma Indonesia, dan pemisah ribuan dengan benar', () => {
    assert.equal(parseNumeric(1500.5), 1500.5)
    assert.equal(parseNumeric('1500.50'), 1500.5)
    assert.equal(parseNumeric('1.500,50'), 1500.5)
    assert.equal(parseNumeric('1.500.000'), 1500000)
    assert.equal(parseNumeric('1,500.50'), 1500.5)
    assert.equal(parseNumeric('Rp 2.750.000,75'), 2750000.75)
    assert.equal(parseNumeric(''), 0)
    assert.equal(parseNumeric(null), 0)
  })

  it('makeUniqueZipEntryName mencegah nama entri ZIP bentrok secara case-insensitive', () => {
    const used = new Set<string>()
    assert.equal(makeUniqueZipEntryName('Surat.pdf', used), 'Surat.pdf')
    assert.equal(makeUniqueZipEntryName('surat.pdf', used), 'surat_2.pdf')
    assert.equal(makeUniqueZipEntryName('SURAT.pdf', used), 'SURAT_3.pdf')
    assert.equal(makeUniqueZipEntryName('Lampiran', used), 'Lampiran')
    assert.equal(makeUniqueZipEntryName('lampiran', used), 'lampiran_2')
  })
})

describe('Keamanan Kriptografi — RFC 4226 / RFC 6238 HOTP/TOTP Vector', () => {
  const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  function base32Decode(str: string): Buffer {
    const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '')
    let bits = 0
    let value = 0
    const bytes: number[] = []
    for (const ch of clean) {
      const idx = BASE32.indexOf(ch)
      if (idx === -1) continue
      value = (value << 5) | idx
      bits += 5
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 255)
        bits -= 8
      }
    }
    return Buffer.from(bytes)
  }

  function hotp(secretBase32: string, counter: number): string {
    const key = base32Decode(secretBase32)
    const msg = Buffer.alloc(8)
    msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0)
    msg.writeUInt32BE(counter >>> 0, 4)
    const hmac = crypto.createHmac('sha1', key).update(msg).digest()
    const offset = hmac[hmac.length - 1] & 0x0f
    const bin =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)
    return String(bin % 1_000_000).padStart(6, '0')
  }

  it('menghasilkan kode 6 digit yang cocok 100% dengan test vector resmi RFC 4226', () => {
    // Base32 dari ASCII "12345678901234567890"
    const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    assert.equal(hotp(rfcSecret, 0), '755224')
    assert.equal(hotp(rfcSecret, 1), '287082')
    assert.equal(hotp(rfcSecret, 2), '359152')
    assert.equal(hotp(rfcSecret, 3), '969429')
  })
})

describe('Shared HTTP Client & Dev Console Formatters', () => {
  it('membangun header API untuk auth, tenant perusahaan, JSON, ngrok, dan header tambahan', () => {
    assert.deepEqual(buildApiHeaders(), {})
    assert.deepEqual(
      buildApiHeaders({
        token: 'tok-123',
        companyId: 'nkp',
        baseUrl: 'https://demo.ngrok-free.app',
        json: true,
        extra: { 'X-Trace-Id': 'abc' },
      }),
      {
        'X-Trace-Id': 'abc',
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
        Authorization: 'Bearer tok-123',
        'X-Company-Id': 'nkp',
      }
    )
  })

  it('memformat ukuran byte (fmtBytes) dan durasi uptime (formatUptime) secara konsisten', () => {
    assert.equal(fmtBytes(0), '0 B')
    assert.equal(fmtBytes(-10), '0 B')
    assert.equal(fmtBytes(512), '512 B')
    assert.equal(fmtBytes(1536), '1.5 KB')
    assert.equal(fmtBytes(2 * 1024 * 1024), '2.00 MB')

    assert.equal(formatUptime(42), '42dtk')
    assert.equal(formatUptime(125), '2m 5dtk')
    assert.equal(formatUptime(3665), '1j 1m 5dtk')
    assert.equal(formatUptime(90060), '1h 1j 1m')
  })
})
