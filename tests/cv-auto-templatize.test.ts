// Unit Tests untuk Auto-Templatize Master CV (.docx -> {nama} & {jabatan})
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import { autoTemplatizeCvDocx } from '../src/features/cv/cvAutoTemplatize.ts'

function buildDocxFromXml(bodyXml: string): Uint8Array {
  const zip = new PizZip()
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
  )
  return zip.generate({ type: 'uint8array' })
}

function readXmlText(docxBytes: Uint8Array): string {
  const zip = new PizZip(docxBytes)
  return zip.file('word/document.xml')?.asText() ?? ''
}

describe('CV Auto-Templatize Engine (Pola Tabel & Paragraf, PPK Aman)', () => {
  it('1. mengganti Nama & Posisii/Jabatan pada tabel 3 kolom di bawah Menerangkan bahwa tanpa menyentuh PPK di atas', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Yang bertanda tangan dibawah ini :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>DINA CAHYADI, ST</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Jabatan</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Kepala Bidang Pembangunan Jalan</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
      <w:p><w:r><w:t>Menerangan bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>KHARAN PARISYI SUBAGJA, ST</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Posisii/Jabatan</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Team Leader</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)

    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.replacedNama, true)
    assert.equal(res.replacedJabatan, true)
    assert.equal(res.detectedOldNama, 'KHARAN PARISYI SUBAGJA, ST')
    assert.equal(res.detectedOldJabatan, 'Team Leader')

    const outXml = readXmlText(res.docxBytes)
    // PPK di atas wajib tetap utuh
    assert.ok(outXml.includes('DINA CAHYADI, ST'))
    assert.ok(outXml.includes('Kepala Bidang Pembangunan Jalan'))
    // Tenaga ahli di bawah sudah berubah menjadi {nama} & {jabatan} dengan <w:b/> tetap utuh
    assert.ok(outXml.includes('<w:b/>'))
    assert.ok(outXml.includes('{nama}'))
    assert.ok(outXml.includes('{jabatan}'))
    assert.ok(!outXml.includes('KHARAN PARISYI SUBAGJA'))
    assert.ok(!outXml.includes('Team Leader'))
  })

  it('2. mengganti pola paragraf "Nama : ..." & "Posisi Penugasan : ..." di bawah kalimat jangkar', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini, PPK Perencanaan dengan ini menerangkan sebenarnya bahwa:</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nama</w:t></w:r><w:r><w:tab/><w:t>: Kharan Parisyi Subagja, ST</w:t></w:r></w:p>
      <w:p><w:r><w:t>Posisi Penugasan</w:t></w:r><w:r><w:tab/><w:t>: Ahli Geoteknik</w:t></w:r></w:p>
    `)

    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.detectedOldNama, 'Kharan Parisyi Subagja, ST')
    assert.equal(res.detectedOldJabatan, 'Ahli Geoteknik')
    const outXml = readXmlText(res.docxBytes)
    assert.ok(outXml.includes('{nama}'))
    assert.ok(outXml.includes('{jabatan}'))
  })

  it('3. melewatkan file yang sudah memiliki placeholder {nama}/{jabatan}', () => {
    const already = buildDocxFromXml(`
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nama : {nama}</w:t></w:r></w:p>
      <w:p><w:r><w:t>Jabatan : {jabatan}</w:t></w:r></w:p>
    `)
    const res = autoTemplatizeCvDocx(already)
    assert.equal(res.converted, false)
    assert.equal(res.alreadyHasPlaceholders, true)
  })

  it('4. mendukung master CV dengan sel nilai kosong & kolom nomor (pola ERTIGA)', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Menerangkan dengan sesungguhnya bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>2.</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Posisi Penugasan</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.replacedNama, true)
    assert.equal(res.replacedJabatan, true)
    const outXml = readXmlText(res.docxBytes)
    assert.ok(outXml.includes('{nama}'))
    assert.ok(outXml.includes('{jabatan}'))
  })

  it('5. mendukung tabel horizontal (No. | Nama | NIK | Posisi / Jabatan) di bawah kami sampaikan bahwa', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>maka dengan ini kami sampaikan bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>No.</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>NIK</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Posisi / Jabatan</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>1.</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Dionysius Putra, ST</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>3273020910720007</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Ketua Tim/Team Leader</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.replacedNama, true)
    assert.equal(res.replacedJabatan, true)
    const outXml = readXmlText(res.docxBytes)
    assert.ok(outXml.includes('{nama}'))
    assert.ok(outXml.includes('{jabatan}'))
    assert.ok(outXml.includes('3273020910720007'))
  })
})
