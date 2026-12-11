import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import { autoTemplatizeInvoiceDocx } from '../src/features/invoice/invoiceAutoTemplatize.ts'

function buildSyntheticDocx(bodyXml: string): Uint8Array {
  const zip = new PizZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  )
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${bodyXml}</w:body>` +
      '</w:document>'
  )
  return zip.generate({ type: 'uint8array' })
}

function readDocPlainText(docxBytes: Uint8Array): string {
  const zip = new PizZip(docxBytes)
  const xml = zip.file('word/document.xml')!.asText()
  return xml.replace(/<w:p[^>]*>/g, '\n').replace(/<[^>]+>/g, '')
}

function p(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return `<w:p><w:r><w:t xml:space="preserve">${escaped}</w:t></w:r></w:p>`
}

describe('Invoice Auto-Templatizer (Pembayaran, PHO, & Perjanjian Sewa)', () => {
  it('mengonversi Surat Permohonan Pembayaran beserta nomor, tanggal sebaris, SPK/SPMK, nilai, dan rekening', () => {
    const buf = buildSyntheticDocx(
      [
        '<w:p><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>',
        '<w:p><w:r><w:t xml:space="preserve">Nomor : 004/SPP/BPK/KAB.SMD/2026</w:t><w:tab/><w:t xml:space="preserve">Bandung, September 2026</w:t></w:r></w:p>',
        p('Kepada Yth.'),
        p('Kuasa Pengguna Anggaran'),
        p('Dinas Pekerjaan Umum dan Tata Ruang Kab. Sumedang'),
        p('di'),
        p('JL. R.A. Kartini No. 13 Regol Wetan'),
        p('Sumedang Selatan, Kab. Sumedang'),
        p('Perihal: Permohonan Pembayaran 100% Konsultan Pengawas Rehabilitasi Ruas Jalan Cibala - Cipeundeuy'),
        p(
          'Dengan hormat, Sesuai dengan Surat Perjanjian Kerja Nomor 11/01.0059/SPK/PPK-BM/DPUTR/VII/2026 tanggal 22 Juli 2026, Surat Perintah Mulai Kerja Nomor 11/01.0059/SPMK/PPK-BM/DPUTR/VII/2026 dengan Nilai Rp. 63.136.800,00 untuk Paket Pekerjaan Konsultan Pengawas Rehabilitasi Ruas Jalan Cibala - Cipeundeuy, maka dengan ini kami mengajukan permohonan pembayaran sebesar :'
        ),
        p('Pembayaran 100% : Rp. 63.136.800,00'),
        p('Terbilang : Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah'),
        p('Nama Bank : BJB Cabang Buah Batu'),
        p('Atas Nama : AKITA CONSULTANT ENGINEERING PT'),
        p('No. Rekening : 0081214721472'),
        p('Demikian Surat Permohonan ini kami ajukan, atas perhatian dan bantuannya kami ucapkan terima kasih.'),
        p('PT. AKITA CONSULTANT ENGINEERING'),
        p('RIKA NURAINI, SE'),
        p('Direktur'),
      ].join('')
    )

    const res = autoTemplatizeInvoiceDocx(buf, { replaceHeaderImage: true })
    assert.equal(res.converted, true)
    assert.equal(res.detectedType, 'pembayaran')
    assert.equal(res.suggestedFolder, 'Permohonan-Pembayaran')

    const outText = readDocPlainText(res.docxBytes)
    for (const token of [
      '{%header}',
      '{nomor_surat}',
      '{tanggal_surat}',
      '{jabatan_tujuan}',
      '{pengguna_jasa}',
      '{alamat_instansi}',
      '{persen_termin}',
      '{nama_proyek}',
      '{nomor_spk}',
      '{tanggal_spk}',
      '{nomor_spmk}',
      '{nilai_kontrak}',
      '{nilai_pembayaran}',
      '{terbilang_total}',
      '{nama_bank}',
      '{atas_nama_rekening}',
      '{no_rekening}',
      '{nama_perusahaan_kapital}',
      '{nama_penandatangan_kapital}',
      '{jabatan_penandatangan}',
    ]) {
      assert.ok(outText.includes(token), `Harus memuat placeholder ${token}`)
    }
    assert.ok(!outText.includes('Sumedang Selatan, Kab. Sumedang'))
  })

  it('mengonversi Surat Permohonan PHO beserta Lampiran, Perihal, PPK, dan Persen Realisasi', () => {
    const buf = buildSyntheticDocx(
      [
        p('Nomor : 003/ADM.BPK/KAB.SMD/2026'),
        p('Lampiran : 1 (Satu) Berkas'),
        p('Perihal : Surat Permohonan PHO'),
        p('Kepada Yth,'),
        p('Pejabat Pembuat Komitmen'),
        p('Dinas Pekerjaan Umum dan Tata Ruang Kab. Sumedang'),
        p('di'),
        p('JL. R.A. Kartini No. 13 Regol Wetan'),
        p(
          'Sesuai dengan Surat Perjanjian Kerja Nomor 11/01.0059/SPK/PPK-BM/DPUTR/VII/2026 tanggal 23 Juli 2026, Surat Perintah Mulai Kerja Nomor 11/01.0059/SPMK/PPK-BM/DPUTR/VII/2026, maka dengan ini kami laporkan bahwa saat ini kemajuan Pelaksanaan Fisik untuk Pekerjaan Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy, telah selesai dilaksanakan (100%).'
        ),
        p('Demikian Surat ini kami sampaikan, atas perhatian dan kerjasamanya kami ucapkan terimakasih.'),
        p('Bandung, 30 September 2026'),
        p('Hormat Kami,'),
        p('PT. AKITA CONSULTANT ENGINEERING'),
        p('RIKA NURAINI, SE'),
        p('Direktur'),
      ].join('')
    )

    const res = autoTemplatizeInvoiceDocx(buf)
    assert.equal(res.converted, true)
    assert.equal(res.detectedType, 'pho')
    assert.equal(res.suggestedFolder, 'Permohonan-PHO')

    const outText = readDocPlainText(res.docxBytes)
    for (const token of [
      '{nomor_surat}',
      '{lampiran}',
      '{perihal}',
      '{ppk_jabatan}',
      '{pengguna_jasa}',
      '{alamat_instansi}',
      '{nomor_spk}',
      '{tanggal_spk}',
      '{nomor_spmk}',
      '{nama_proyek}',
      '{persen_realisasi}',
      '{tanggal_surat}',
      '{nama_perusahaan_kapital}',
      '{nama_penandatangan_kapital}',
      '{jabatan_penandatangan}',
    ]) {
      assert.ok(outText.includes(token), `Harus memuat placeholder ${token}`)
    }
  })

  it('mengonversi Surat Perjanjian Sewa (tabel & paragraf) termasuk split XML runs', () => {
    const splitSpkPara =
      '<w:p>' +
      '<w:r><w:t xml:space="preserve">Nomor : </w:t></w:r>' +
      '<w:r><w:t>001/SP/</w:t></w:r>' +
      '<w:r><w:t>AKT/2026</w:t></w:r>' +
      '</w:p>'

    const partyTable =
      '<w:tbl>' +
      '<w:tr><w:tc><w:p><w:r><w:t>1.</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>RIKA NURAINI, SE.</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Jabatan</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Direktur PT. AKITA CONSULTANT ENGINEERING</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Alamat</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>KOMPLEK MARGAASIH PERMAI JL. MELATI BLOK U-2 NO. 26</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>2.</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Nama</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>MUHTAR</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Alamat</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Dusun Ciloa RT. 002 RW. 004 Desa Sukajaya</w:t></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl>'

    const buf = buildSyntheticDocx(
      [
        p('PERJANJIAN SEWA KANTOR'),
        splitSpkPara,
        p(
          'Pada hari ini Senin tanggal Dua Puluh Tujuh bulan Juli tahun Dua Ribu Dua Puluh Enam, yang bertanda tangan dibawah ini :'
        ),
        partyTable,
        p('Selanjutnya disebut sebagai PIHAK KEDUA / PEMILIK'),
        p(
          'PIHAK KEDUA adalah Pemilik Rumah di Dusun Ciloa RT. 002 RW. 004 Desa Sukajaya. Kedua belah pihak sepakat untuk Pekerjaan Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy. terhitung sejak tanggal 27 Juli 2026 dengan ketentuan:'
        ),
        p(
          'Uang harga kontrak / sewa menyewa tersebut ditetapkan sebesar Rp. 1.740.000,- (Satu Juta Tujuh Ratus Empat Puluh Ribu Rupiah) selama 2 bulan dan pembayarannya akan dilaksanakan setiap bulan.'
        ),
        p('RIKA NURAINI, SE.'),
        p('MUHTAR'),
        p('FOTO KANTOR'),
      ].join('')
    )

    const res = autoTemplatizeInvoiceDocx(buf)
    assert.equal(res.converted, true)
    assert.equal(res.detectedType, 'perjanjian')
    assert.equal(res.suggestedFolder, 'Perjanjian-Sewa')

    const outText = readDocPlainText(res.docxBytes)
    for (const token of [
      '{judul_surat}',
      '{nomor_surat}',
      '{hari}',
      '{tanggal_terbilang}',
      '{bulan}',
      '{tahun_terbilang}',
      '{nama_pihak_pertama_kapital}',
      '{jabatan_pihak_pertama} {nama_perusahaan_kapital}',
      '{alamat_pihak_pertama}',
      '{nama_pihak_kedua_kapital}',
      '{alamat_pihak_kedua}',
      '{nama_proyek}',
      '{dd_bulan_yyyy}',
      '{harga_sewa}',
      '{harga_sewa_terbilang}',
      '{bulan_durasi_sewa}',
      '{judul_foto}',
    ]) {
      assert.ok(outText.includes(token), `Harus memuat placeholder ${token}`)
    }
    assert.ok(!outText.includes('001/SP/AKT/2026'))
  })

  it('menandai dokumen yang sudah bertemplate agar tidak ditimpa ulang', () => {
    const buf = buildSyntheticDocx(
      [
        p('Nomor : {nomor_surat}'),
        p('Perihal : {perihal}'),
        p('Nama Proyek : {nama_proyek}'),
      ].join('')
    )
    const res = autoTemplatizeInvoiceDocx(buf)
    assert.equal(res.converted, false)
    assert.equal(res.alreadyHasPlaceholders, true)
  })

  it('tetap memetakan termin, nominal, terbilang, dan rekening walau pakai <w:br/> atau ada kata PHO', () => {
    const rekeningSoftBreak =
      '<w:p>' +
      '<w:r><w:t xml:space="preserve">Nama Bank\t:\tBJB Cabang Buah Batu</w:t><w:br/>' +
      '<w:t xml:space="preserve">Atas Nama\t:\tAKITA CONSULTANT ENGINEERING PT</w:t><w:br/>' +
      '<w:t xml:space="preserve">  No. Rekening\t:\t0081214721472</w:t></w:r>' +
      '</w:p>'

    const terbilangWrap =
      '<w:p>' +
      '<w:r><w:t xml:space="preserve">Terbilang : Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan</w:t><w:br/>' +
      '<w:t xml:space="preserve">Ratus Rupiah</w:t></w:r>' +
      '</w:p>'

    const buf = buildSyntheticDocx(
      [
        p('Nomor : 004/SPP/BPK/KAB.SMD/2026   Bandung, September 2026'),
        p('Kepada Yth.'),
        p('Kuasa Pengguna Anggaran'),
        p('Dinas Pekerjaan Umum dan Tata Ruang Kab. Sumedang'),
        p('di'),
        p('JL. R.A. Kartini No. 13 Regol Wetan'),
        p('Perihal: Permohonan Pembayaran 100% Konsultan Pengawas Rehabilitasi Ruas Jalan Cibala - Cipeundeuy'),
        p('Sesuai Surat Perjanjian Kerja Nomor 11/01.0059/SPK/PPK-BM/DPUTR/VII/2026 tanggal 22 Juli 2026, Surat Perintah Mulai Kerja Nomor 11/01.0059/SPMK/PPK-BM/DPUTR/VII/2026 dengan Nilai Rp. 63.136.800,00 untuk Paket Pekerjaan Konsultan Pengawas, termasuk lampiran PHO:'),
        '<w:p><w:r><w:t xml:space="preserve">❖ Pembayaran 100%</w:t><w:tab/><w:t xml:space="preserve">: Rp. 63.136.800,00</w:t></w:r></w:p>',
        terbilangWrap,
        rekeningSoftBreak,
      ].join('')
    )

    // Sekalipun deteksi otomatis atau user sempat memilih 'pho', field Pembayaran tetap tertemplatizer
    const autoRes = autoTemplatizeInvoiceDocx(buf)
    assert.equal(autoRes.detectedType, 'pembayaran')

    const forcedPhoRes = autoTemplatizeInvoiceDocx(buf, { docType: 'pho' })
    const outText = readDocPlainText(forcedPhoRes.docxBytes)
    for (const token of [
      '{jabatan_tujuan}',
      '{persen_termin}',
      '{nilai_pembayaran}',
      '{terbilang_total}',
      '{nama_bank}',
      '{atas_nama_rekening}',
      '{no_rekening}',
    ]) {
      assert.ok(outText.includes(token), `Harus memuat ${token}`)
    }
  })

  it('memetakan Pembayaran X%, Terbilang, dan Rekening yang disusun dalam tabel Word (<w:tbl>)', () => {
    const tbl =
      '<w:tbl>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Pembayaran 100%</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>: Rp. 63.136.800,00</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Terbilang</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>: Enam Puluh Tiga Juta Rupiah</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Nama Bank</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>: BJB Cabang Buah Batu</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Atas Nama</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>: AKITA CONSULTANT ENGINEERING PT</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>No. Rekening</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>: 0081214721472</w:t></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl>'

    const buf = buildSyntheticDocx(
      [
        p('Perihal: Permohonan Pembayaran 100% Konsultan Pengawas Jalan'),
        tbl,
      ].join('')
    )
    const res = autoTemplatizeInvoiceDocx(buf)
    assert.equal(res.detectedType, 'pembayaran')
    const outText = readDocPlainText(res.docxBytes)
    for (const token of [
      '{persen_termin}',
      '{nilai_pembayaran}',
      '{terbilang_total}',
      '{nama_bank}',
      '{atas_nama_rekening}',
      '{no_rekening}',
    ]) {
      assert.ok(outText.includes(token), `Tabel harus memuat ${token}`)
    }
  })
})
