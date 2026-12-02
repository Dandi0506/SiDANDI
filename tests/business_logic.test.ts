// Unit & Business Logic Testing: Multi-Company JIT duration, DOCX generation integrity, dan RFC 6238 TOTP.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import { formatMinutesId, JIT_PRESET_MINUTES } from '../src/jitDuration.ts'
import { buildData } from '../src/docx.ts'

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
