// Unit Tests untuk Editor Nomor Surat CV (.docx) tanpa Placeholder & Non-Destruktif
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import {
  extractCvNomorSurat,
  patchCvNomorSuratInDocxBytes,
} from '../src/features/cv/cvNomorSurat.ts'

function buildDocxFromXml(bodyXml: string, headerXml?: string): Uint8Array {
  const zip = new PizZip()
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
  )
  if (headerXml) {
    zip.file(
      'word/header1.xml',
      `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${headerXml}</w:hdr>`
    )
  }
  return zip.generate({ type: 'uint8array' })
}

function readXmlText(docxBytes: Uint8Array, path = 'word/document.xml'): string {
  const zip = new PizZip(docxBytes)
  return zip.file(path)?.asText() ?? ''
}

describe('CV Nomor Surat Direct Editor (Tanpa Placeholder & Non-Destruktif)', () => {
  it('1. mendeteksi & mengubah paragraf "Nomor : ..." di kop surat sambil menjaga rPr & tidak menyentuh Nomor Kontrak di isi', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t>SURAT REFERENSI KERJA</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>Nomor : 050/123/DPUPR/2024</w:t></w:r></w:p>
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini menerangkan bahwa :</w:t></w:r></w:p>
      <w:p><w:r><w:t>Berdasarkan Surat Perjanjian Nomor Kontrak : 999/KTR/2024</w:t></w:r></w:p>
    `)

    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, true)
    assert.equal(info.nomorSurat, '050/123/DPUPR/2024')
    assert.equal(info.hasPlaceholder, false)

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '800/456/DPUPR/2026')
    assert.equal(result.changed, true)
    assert.equal(result.oldNomorSurat, '050/123/DPUPR/2024')
    assert.equal(result.newNomorSurat, '800/456/DPUPR/2026')

    const outXml = readXmlText(docxBytes)
    assert.ok(outXml.includes('Nomor : 800/456/DPUPR/2026'))
    assert.ok(outXml.includes('<w:sz w:val="22"/>'))
    assert.ok(!outXml.includes('050/123/DPUPR/2024'))
    assert.ok(outXml.includes('999/KTR/2024'))
  })

  it('2. mempertahankan split run & <w:tab/> pada pola "No. <tab/> : ..."', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>No.</w:t></w:r><w:r><w:tab/><w:t>: 602.1/45/PPK-BM/2023</w:t></w:r></w:p>
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
    `)

    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, true)
    assert.equal(info.nomorSurat, '602.1/45/PPK-BM/2023')

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '602.1/99/PPK-BM/2026')
    assert.equal(result.changed, true)
    const outXml = readXmlText(docxBytes)
    assert.ok(outXml.includes('<w:tab/>'))
    assert.ok(outXml.includes(': 602.1/99/PPK-BM/2026'))
    assert.ok(!outXml.includes('602.1/45/PPK-BM/2023'))
  })

  it('3. mendukung paragraf tanpa titik dua seperti "Nomor 800/042/DISPUTR/2024"', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>SURAT KETERANGAN</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nomor 800/042/DISPUTR/2024</w:t></w:r></w:p>
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini :</w:t></w:r></w:p>
    `)

    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, true)
    assert.equal(info.nomorSurat, '800/042/DISPUTR/2024')

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '800/777/DISPUTR/2026')
    assert.equal(result.changed, true)
    const outXml = readXmlText(docxBytes)
    assert.ok(outXml.includes('Nomor 800/777/DISPUTR/2026'))
    assert.ok(!outXml.includes('800/042/DISPUTR/2024'))
  })

  it('4. mendukung tabel kop 3 kolom (Nomor | : | Nilai) & mengabaikan tabel No. | Nama | Jabatan di isi', () => {
    const sample = buildDocxFromXml(`
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nomor</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>01/SRK/2024</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>No.</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Jabatan</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)

    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, true)
    assert.equal(info.nomorSurat, '01/SRK/2024')

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '05/SRK/2026')
    assert.equal(result.changed, true)
    const outXml = readXmlText(docxBytes)
    assert.ok(outXml.includes('<w:b/>'))
    assert.ok(outXml.includes('05/SRK/2026'))
    assert.ok(!outXml.includes('01/SRK/2024'))
  })

  it('5. non-destruktif: input kosong/spasi atau identik tidak mengubah atau menghapus nomor surat asli', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Nomor : 050/123/DPUPR/2024</w:t></w:r></w:p>
    `)

    const emptyRes = patchCvNomorSuratInDocxBytes(sample, '   ')
    assert.equal(emptyRes.result.changed, false)
    assert.ok(readXmlText(emptyRes.docxBytes).includes('050/123/DPUPR/2024'))

    const sameRes = patchCvNomorSuratInDocxBytes(sample, '050/123/DPUPR/2024')
    assert.equal(sameRes.result.changed, false)
    assert.ok(readXmlText(sameRes.docxBytes).includes('050/123/DPUPR/2024'))
  })

  it('6. meng-escape karakter khusus XML (& < >) agar DOCX tetap valid', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Nomor : 01/DPUPR/2024</w:t></w:r></w:p>
    `)
    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '05/A&B/2026')
    assert.equal(result.changed, true)
    const outXml = readXmlText(docxBytes)
    assert.ok(outXml.includes('05/A&amp;B/2026'))
    assert.equal(extractCvNomorSurat(docxBytes).nomorSurat, '05/A&B/2026')
  })

  it('7. fallback ke word/header1.xml bila Nomor Surat berada di header dokumen', () => {
    const sample = buildDocxFromXml(
      `<w:p><w:r><w:t>Yang bertanda tangan di bawah ini :</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t>No. Surat : 12/HDR/2024</w:t></w:r></w:p>`
    )

    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, true)
    assert.equal(info.xmlPath, 'word/header1.xml')
    assert.equal(info.nomorSurat, '12/HDR/2024')

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, '88/HDR/2026')
    assert.equal(result.changed, true)
    assert.equal(result.xmlPath, 'word/header1.xml')
    assert.ok(readXmlText(docxBytes, 'word/header1.xml').includes('88/HDR/2026'))
  })

  it('8. dokumen tanpa nomor surat di kop (hanya Nomor Kontrak/NIP di isi) mengembalikan found: false tanpa mutasi', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>SURAT KETERANGAN KERJA</w:t></w:r></w:p>
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini :</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nomor Kontrak : 101/KTR/2024</w:t></w:r></w:p>
    `)
    const info = extractCvNomorSurat(sample)
    assert.equal(info.found, false)

    const { docxBytes, result } = patchCvNomorSuratInDocxBytes(sample, 'NEW/999/2026')
    assert.equal(result.changed, false)
    assert.ok(!readXmlText(docxBytes).includes('NEW/999/2026'))
    assert.ok(readXmlText(docxBytes).includes('101/KTR/2024'))
  })
})
