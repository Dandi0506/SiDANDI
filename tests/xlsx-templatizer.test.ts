import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import * as XLSX from 'xlsx'
import {
  autoTemplatizeInvoiceXlsx,
  extractXlsxPlaceholders,
  renderXlsxTemplate,
} from '../src/features/invoice/xlsxAutoTemplatize.ts'

interface CellInput {
  ref: string
  style?: number
  text?: string
  formula?: string
  num?: number
}

function buildSynthetic7SheetXlsx(): Uint8Array {
  const sharedStrings: string[] = []
  const ssIndex = new Map<string, number>()
  const intern = (s: string): number => {
    const existing = ssIndex.get(s)
    if (existing !== undefined) return existing
    const idx = sharedStrings.length
    sharedStrings.push(s)
    ssIndex.set(s, idx)
    return idx
  }

  const makeSheetXml = (cells: CellInput[]): string => {
    const rowsMap = new Map<number, CellInput[]>()
    for (const c of cells) {
      const m = c.ref.match(/(\d+)$/)
      const r = m ? Number(m[1]) : 1
      if (!rowsMap.has(r)) rowsMap.set(r, [])
      rowsMap.get(r)!.push(c)
    }
    const rowXml = Array.from(rowsMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([rowNum, rowCells]) => {
        const cXml = rowCells
          .map((c) => {
            const sAttr = c.style ? ` s="${c.style}"` : ''
            if (c.formula !== undefined) {
              const escapedF = c.formula.replace(/&/g, '&amp;').replace(/</g, '&lt;')
              if (c.num !== undefined) {
                return `<c r="${c.ref}"${sAttr}><f>${escapedF}</f><v>${c.num}</v></c>`
              }
              return `<c r="${c.ref}"${sAttr} t="str"><f>${escapedF}</f><v>cached</v></c>`
            }
            if (c.num !== undefined) {
              return `<c r="${c.ref}"${sAttr}><v>${c.num}</v></c>`
            }
            const idx = intern(c.text ?? '')
            return `<c r="${c.ref}"${sAttr} t="s"><v>${idx}</v></c>`
          })
          .join('')
        return `<row r="${rowNum}">${cXml}</row>`
      })
      .join('')
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<sheetData>${rowXml}</sheetData>` +
      '</worksheet>'
    )
  }

  const sheets: Array<{ name: string; cells: CellInput[] }> = [
    {
      name: 'MASTER PEGAWAI',
      cells: [
        { ref: 'A1', text: 'ID Karyawan' },
        { ref: 'B1', text: 'Nama' },
        { ref: 'A2', text: 'ADM001' },
        { ref: 'B2', text: 'Dandi Darmawan' },
      ],
    },
    {
      name: 'Kwitansi',
      cells: [
        { ref: 'G10', text: 'Telah diterima dari  :' },
        { ref: 'I10', text: 'PT. Putra Hegar Lugina', style: 3 },
        { ref: 'I12', formula: '"#" & " " & PROPER(terbilang(G23)) & " " & "#"' },
        { ref: 'R21', formula: '"Bandung, "&TEXT(TODAY(),"dd mmmm yyyy")' },
        { ref: 'G23', num: 3500000 },
        { ref: 'R24', text: 'DANDI', style: 4 },
      ],
    },
    {
      name: 'Slip Gaji',
      cells: [
        { ref: 'E1', text: 'SLIP GAJI' },
        { ref: 'E2', text: 'PT. Putra Hegar Lugina' },
        { ref: 'E3', text: 'Jln. Taman Kopo Indah Blok O No. 156' },
        { ref: 'D7', text: 'ID Karyawan :' },
        { ref: 'E7', formula: 'IFERROR(_xlfn.XLOOKUP(E8,\'MASTER PEGAWAI\'!B:B,\'MASTER PEGAWAI\'!A:A),"")' },
        { ref: 'D8', text: 'Nama :' },
        { ref: 'E8', text: 'Dandi Darmawan' },
        { ref: 'E21', formula: 'E14+E15+E16+E13+E17+E18+E19+E20' },
        { ref: 'F27', formula: '"Bandung, "&TEXT(TODAY(),"dd mmmm yyyy")' },
        { ref: 'F28', text: 'PT. Putra Hegar Lugina' },
        { ref: 'A34', formula: 'E8' },
        { ref: 'F34', text: 'Endi Ramdani Surya' },
        { ref: 'F36', text: 'Direktur Utama' },
      ],
    },
    {
      name: 'Input Gaji',
      cells: [
        { ref: 'A1', text: 'Awal' },
        { ref: 'B2', formula: 'IF(A2="","",TEXT(A2,"d mmmm"))' },
        { ref: 'C2', text: 'ADM001' },
      ],
    },
    {
      name: 'MC',
      cells: [
        { ref: 'A1', text: 'PEMERINTAH DAERAH KABUPATEN SUMEDANG' },
        { ref: 'A2', text: 'DINAS PEKERJAAN UMUM DAN TATA RUANG' },
        { ref: 'A3', text: 'Sub Kegiatan Penyelenggaraan Jalan Kabupaten / Kota' },
        { ref: 'A7', text: 'Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy' },
        { ref: 'A8', text: '27 Juli 2026 s/d 24 September 2026' },
        { ref: 'C27', formula: 'PROPER(terbilang(G21))' },
        { ref: 'F30', formula: '"Bandung, "&TEXT(TODAY(),"dd mmmm yyyy")' },
        { ref: 'A33', text: 'Pejabat Pembuat Komitmen' },
        { ref: 'F33', text: 'PT. PUTRA HEGAR LUGINA' },
        { ref: 'A34', text: 'Sub Kegiatan Penyelenggaraan Jalan Kabupaten/Kota' },
        { ref: 'A44', text: 'DENI SYAFARAT SUGANDHI, ST., MM., MT' },
        { ref: 'F44', text: 'ENDI RAMDANI SURYA' },
        { ref: 'A45', text: 'NIP. 197504022010011011' },
        { ref: 'F45', text: 'Direktur' },
      ],
    },
    {
      name: 'REKAP',
      cells: [
        { ref: 'A4', text: 'Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy' },
        { ref: 'A5', text: '27 Juli 2026 s/d 24 September 2026' },
        { ref: 'D19', formula: 'PROPER(terbilang(H17))' },
        { ref: 'A27', text: 'Pejabat Pembuat Komitmen' },
        { ref: 'H27', text: 'PT. PUTRA HEGAR LUGINA' },
        { ref: 'A35', text: 'DENI SYAFARAT SUGANDHI, ST., MM., MT' },
        { ref: 'H35', text: 'ENDI RAMDANI SURYA' },
        { ref: 'H36', text: 'Direktur' },
      ],
    },
    {
      name: 'Sheet3',
      cells: [
        { ref: 'A3', text: 'Konsultan Pengawas Rekonstruksi Ruas Jalan Cibala - Cipeundeuy' },
        { ref: 'A4', text: '27 Juli 2026 s/d 24 September 2026' },
        { ref: 'I11', formula: 'SUM(H11*G11)', num: 46200000 },
      ],
    },
  ]

  const zip = new PizZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      sheets
        .map(
          (_s, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      '</Types>'
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
  )
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      sheets
        .map(
          (s, i) =>
            `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
        )
        .join('') +
      '</sheets></workbook>'
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_s, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      '</Relationships>'
  )

  sheets.forEach((s, i) => {
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, makeSheetXml(s.cells))
  })

  zip.file(
    'xl/sharedStrings.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
      sharedStrings
        .map(
          (s) =>
            `<si><t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</t></si>`
        )
        .join('') +
      '</sst>'
  )

  return zip.generate({ type: 'uint8array' })
}

describe('Excel (.xlsx) Auto-Templatizer & Renderer', () => {
  it('menemplatizer 7 sheet Invoice sambil menjaga rumus Excel & isolasi MASTER PEGAWAI', () => {
    const raw = buildSynthetic7SheetXlsx()
    const res = autoTemplatizeInvoiceXlsx(raw)

    assert.equal(res.converted, true)
    assert.equal(res.sheetNames.length, 7)
    assert.ok(res.protectedFormulaCount >= 10)

    const wb = XLSX.read(res.xlsxBytes, { type: 'array' })
    // MASTER PEGAWAI tidak ikut tertemplatizer walaupun shared string sama dengan Slip Gaji!E8
    assert.equal(wb.Sheets['MASTER PEGAWAI']!['B2']?.v, 'Dandi Darmawan')
    // Kwitansi
    assert.equal(wb.Sheets['Kwitansi']!['I10']?.v, '{nama_perusahaan}')
    assert.equal(wb.Sheets['Kwitansi']!['R24']?.v, '{nama_penerima}')
    assert.ok(wb.Sheets['Kwitansi']!['I12']?.f?.includes('terbilang(G23)'))
    // Slip Gaji
    assert.equal(wb.Sheets['Slip Gaji']!['E2']?.v, '{nama_perusahaan}')
    assert.equal(wb.Sheets['Slip Gaji']!['E3']?.v, '{alamat_perusahaan}')
    assert.equal(wb.Sheets['Slip Gaji']!['E8']?.v, '{nama}')
    assert.equal(wb.Sheets['Slip Gaji']!['F34']?.v, '{direktur}')
    assert.equal(wb.Sheets['Slip Gaji']!['F36']?.v, '{jabatan_penandatangan}')
    assert.equal(wb.Sheets['Slip Gaji']!['A34']?.f, 'E8')
    // MC
    assert.equal(wb.Sheets['MC']!['A1']?.v, '{lokasi_proyek_kapital}')
    assert.equal(wb.Sheets['MC']!['A2']?.v, '{pengguna_jasa_kapital}')
    assert.equal(wb.Sheets['MC']!['A7']?.v, '{nama_proyek}')
    assert.equal(wb.Sheets['MC']!['A8']?.v, '{periode}')
    assert.equal(wb.Sheets['MC']!['A33']?.v, '{ppk_jabatan}')
    assert.equal(wb.Sheets['MC']!['F33']?.v, '{nama_perusahaan_kapital}')
    assert.equal(wb.Sheets['MC']!['A44']?.v, '{ppk_nama}')
    assert.equal(wb.Sheets['MC']!['A45']?.v, 'NIP. {ppk_nip}')
    assert.equal(wb.Sheets['MC']!['F44']?.v, '{nama_penandatangan_kapital}')
    assert.equal(wb.Sheets['MC']!['F45']?.v, '{jabatan_penandatangan}')
    assert.ok(wb.Sheets['MC']!['C27']?.f?.includes('terbilang'))
    // REKAP & Sheet3
    assert.equal(wb.Sheets['REKAP']!['A4']?.v, '{nama_proyek}')
    assert.equal(wb.Sheets['Sheet3']!['A3']?.v, '{nama_proyek}')
    assert.equal(wb.Sheets['Sheet3']!['I11']?.f, 'SUM(H11*G11)')

    // Ekstrak & render ulang dengan data proyek baru
    const keys = extractXlsxPlaceholders(res.xlsxBytes)
    assert.ok(keys.includes('nama_proyek'))
    assert.ok(keys.includes('ppk_nip'))

    const rendered = renderXlsxTemplate(res.xlsxBytes, {
      nama_perusahaan: 'PT. Akita Consultant Engineering',
      nama_perusahaan_kapital: 'PT. AKITA CONSULTANT ENGINEERING',
      alamat_perusahaan: 'Jl. Melati Blok U-2 No. 26 Bandung',
      nama_proyek: 'Pengawasan Jembatan Baru',
      periode: '1 Oktober 2026 s/d 30 November 2026',
      lokasi_proyek_kapital: 'KABUPATEN GARUT',
      pengguna_jasa_kapital: 'DINAS PUPR KABUPATEN GARUT',
      ppk_jabatan: 'Pejabat Pembuat Komitmen',
      ppk_nama: 'BUDI SANTOSO, ST',
      ppk_nip: '198001012010011001',
      nama_penandatangan_kapital: 'RIKA NURAINI, SE',
      jabatan_penandatangan: 'Direktur',
      direktur: 'Rika Nuraini, SE',
      nama: 'Dandi Darmawan',
      nama_penerima: 'Dandi',
    })
    const wbOut = XLSX.read(rendered, { type: 'array' })
    assert.equal(wbOut.Sheets['MC']!['A7']?.v, 'Pengawasan Jembatan Baru')
    assert.equal(wbOut.Sheets['MC']!['A45']?.v, 'NIP. 198001012010011001')
    assert.equal(wbOut.Sheets['Kwitansi']!['I10']?.v, 'PT. Akita Consultant Engineering')
    assert.equal(wbOut.Sheets['Sheet3']!['I11']?.f, 'SUM(H11*G11)')
  })
})
