// Unit Tests untuk Auto-Templatize Master CV (.docx -> {nama} & {jabatan})
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import { autoTemplatizeCvDocx, isAllCapsIndonesianName } from '../src/features/cv/cvAutoTemplatize.ts'

function buildDocxFromXml(bodyXml: string, stylesXml?: string): Uint8Array {
  const zip = new PizZip()
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
  )
  if (stylesXml) {
    zip.file('word/styles.xml', stylesXml)
  }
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
          <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>DINA CAHYADI, ST</w:t></w:r></w:p></w:tc>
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
    // Pejabat Bold + KAPSLOK -> {nama} mendapatkan <w:b/> & <w:caps/>
    assert.equal(res.pejabatFormat?.bold, true)
    assert.equal(res.pejabatFormat?.allCaps, true)
    assert.equal(res.syncedNamaFormat, true)
    assert.ok(outXml.includes('<w:b/>'))
    assert.ok(outXml.includes('<w:caps/>'))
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

  it('6. helper isAllCapsIndonesianName mengenali nama kapslok dengan gelar depan/belakang', () => {
    assert.equal(isAllCapsIndonesianName('DINA CAHYADI, S.T., M.T.'), true)
    assert.equal(isAllCapsIndonesianName('Ir. H. SUBIYANTORO, M.Si'), true)
    assert.equal(isAllCapsIndonesianName('Ir. Budi Santoso, M.T.'), false)
    assert.equal(isAllCapsIndonesianName('Kharan Parisyi Subagja, ST'), false)
  })

  it('7. Pejabat KAPSLOK + tidak bold -> {nama} mendapat <w:caps/> dan menghapus <w:b/> walau tenaga ahli sebelumnya bold', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>ANDI WIJAYA, S.T.</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Budi Santoso, ST</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Jabatan</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Ahli Jalan</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.pejabatFormat?.bold, false)
    assert.equal(res.pejabatFormat?.allCaps, true)
    const outXml = readXmlText(res.docxBytes)
    const namaRowMatch = outXml.match(/<w:tc>[\s\S]*?\{nama\}[\s\S]*?<\/w:tc>/)
    assert.ok(namaRowMatch)
    assert.ok(namaRowMatch[0].includes('<w:caps/>'))
    assert.ok(!namaRowMatch[0].includes('<w:b/>'))
  })

  it('8. Pejabat Title Case + Bold -> {nama} mendapat <w:b/> dan menghapus <w:caps/> sebelumnya', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Yang bertanda tangan di bawah ini :</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nama : </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Ir. Budi Santoso, M.T.</w:t></w:r></w:p>
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:rPr><w:caps/></w:rPr><w:t>KHARAN</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Jabatan</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>:</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Team Leader</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    assert.equal(res.pejabatFormat?.bold, true)
    assert.equal(res.pejabatFormat?.allCaps, false)
    const outXml = readXmlText(res.docxBytes)
    const namaCell = outXml.match(/<w:tc>[\s\S]*?\{nama\}[\s\S]*?<\/w:tc>/)?.[0] ?? ''
    assert.ok(namaCell.includes('<w:b/>'))
    assert.ok(!namaCell.includes('<w:caps/>'))
  })

  it('9. pola paragraf "Nama : ..." memisahkan run agar bold & kapslok HANYA menempel di {nama}, tidak di label Nama :', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Nama Pejabat : </w:t></w:r><w:r><w:rPr><w:b/><w:caps/></w:rPr><w:t>H. DEDI KURNIAWAN</w:t></w:r></w:p>
      <w:p><w:r><w:t>Menerangkan dengan sebenarnya bahwa:</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nama : Kharan Parisyi, ST</w:t></w:r></w:p>
      <w:p><w:r><w:t>Posisi Penugasan : Ahli Geoteknik</w:t></w:r></w:p>
    `)
    const res = autoTemplatizeCvDocx(sample)
    assert.equal(res.converted, true)
    const outXml = readXmlText(res.docxBytes)
    const namaPara =
      [...outXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].find((m) =>
        m[0].includes('{nama}')
      )?.[0] ?? ''
    const runs = [...namaPara.matchAll(/<w:r>[\s\S]*?<\/w:r>/g)].map((m) => m[0])
    assert.equal(runs.length, 2)
    assert.ok(runs[0]!.includes('Nama :'))
    assert.ok(!runs[0]!.includes('<w:b/>'))
    assert.ok(!runs[0]!.includes('<w:caps/>'))
    assert.ok(runs[1]!.includes('{nama}'))
    assert.ok(runs[1]!.includes('<w:b/>'))
    assert.ok(runs[1]!.includes('<w:caps/>'))
  })

  it('10. fallback blok tanda tangan (nama di atas NIP) & re-sync dokumen yang sudah punya {nama}/{jabatan}', () => {
    const sample = buildDocxFromXml(`
      <w:p><w:r><w:t>Menerangkan bahwa :</w:t></w:r></w:p>
      <w:p><w:r><w:t>Nama : </w:t></w:r><w:r><w:t>{nama}</w:t></w:r></w:p>
      <w:p><w:r><w:t>Jabatan : {jabatan}</w:t></w:r></w:p>
      <w:p><w:r><w:t>Demikian surat keterangan ini dibuat.</w:t></w:r></w:p>
      <w:p><w:r><w:t>Pejabat Pembuat Komitmen</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>DRS. SLAMET RIYADI, M.SI</w:t></w:r></w:p>
      <w:p><w:r><w:t>NIP. 19750512 200312 1 004</w:t></w:r></w:p>
    `)
    // Run 1: harus menyelaraskan format {nama} mengikuti pejabat di blok tanda tangan
    const res1 = autoTemplatizeCvDocx(sample)
    assert.equal(res1.converted, true)
    assert.equal(res1.syncedNamaFormat, true)
    assert.equal(res1.pejabatFormat?.source, 'signature')
    assert.equal(res1.pejabatFormat?.bold, true)
    assert.equal(res1.pejabatFormat?.allCaps, true)
    const outXml = readXmlText(res1.docxBytes)
    const syncedNamaRun = outXml.match(/<w:r>[\s\S]*?\{nama\}[\s\S]*?<\/w:r>/)?.[0] ?? ''
    assert.ok(syncedNamaRun.includes('<w:b/>'))
    assert.ok(syncedNamaRun.includes('<w:caps/>'))

    // Run 2: format sudah selaras -> masuk alreadyHasPlaceholders
    const res2 = autoTemplatizeCvDocx(res1.docxBytes)
    assert.equal(res2.converted, false)
    assert.equal(res2.alreadyHasPlaceholders, true)
  })
})
