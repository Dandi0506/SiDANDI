// Engine Auto-Templatize Dokumen Invoice (.docx) -> menyisipkan placeholder {..} otomatis
// langsung ke XML Word dengan mempertahankan font, ukuran, bold, underline, dan tata letak asli.
import PizZip from 'pizzip'
import { normalizeZipTimestamps } from '../../docx.ts'

export type InvoiceTemplateDocType = 'auto' | 'perjanjian' | 'pembayaran' | 'pho'
export type DetectedInvoiceDocType = 'perjanjian' | 'pembayaran' | 'pho' | 'umum'

export interface InvoiceReplacementDetail {
  placeholder: string
  label: string
  oldValue: string
}

export interface InvoiceAutoTemplatizeOptions {
  docType?: InvoiceTemplateDocType
  replaceHeaderImage?: boolean
}

export interface InvoiceAutoTemplatizeResult {
  docxBytes: Uint8Array
  detectedType: DetectedInvoiceDocType
  suggestedFolder: string
  converted: boolean
  alreadyHasPlaceholders: boolean
  replacements: InvoiceReplacementDetail[]
  detectedPlaceholders: string[]
  reason?: string
}

const MONTH_NAME_RE =
  '(?:Januari|Februari|Pebruari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Nopember|Desember)'

interface PlainSegment {
  kind: 'text' | 'tab' | 'br'
  xmlStart: number
  xmlEnd: number
  textStart: number
  textEnd: number
  decoded: string
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function stripXmlTags(xml: string): string {
  return unescapeXml(
    xml
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function getParagraphPlainTextWithOffsets(paraXml: string): {
  plain: string
  segments: PlainSegment[]
} {
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:br(?:\s[^>]*)?\/>/g
  const segments: PlainSegment[] = []
  let plain = ''
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(paraXml)) !== null) {
    const raw = match[0]
    const xmlStart = match.index
    const xmlEnd = xmlStart + raw.length
    if (raw.startsWith('<w:tab')) {
      const textStart = plain.length
      plain += '\t'
      segments.push({
        kind: 'tab',
        xmlStart,
        xmlEnd,
        textStart,
        textEnd: plain.length,
        decoded: '\t',
      })
    } else if (raw.startsWith('<w:br')) {
      const textStart = plain.length
      plain += '\n'
      segments.push({
        kind: 'br',
        xmlStart,
        xmlEnd,
        textStart,
        textEnd: plain.length,
        decoded: '\n',
      })
    } else {
      const decoded = unescapeXml(match[1] ?? '')
      const textStart = plain.length
      plain += decoded
      segments.push({
        kind: 'text',
        xmlStart,
        xmlEnd,
        textStart,
        textEnd: plain.length,
        decoded,
      })
    }
  }

  return { plain, segments }
}

function replaceCharSpanInParagraph(
  paraXml: string,
  start: number,
  end: number,
  replacement: string
): string {
  if (end <= start) return paraXml
  const { segments } = getParagraphPlainTextWithOffsets(paraXml)
  const textSegs = segments.filter((s) => s.kind === 'text' && s.textEnd > start && s.textStart < end)
  if (textSegs.length === 0) return paraXml

  const first = textSegs[0]!
  const last = textSegs[textSegs.length - 1]!

  // Susun ulang XML dari kiri ke kanan sambil mengganti hanya node <w:t> yang bertumpang tindih
  let out = ''
  let cursor = 0
  for (const seg of textSegs) {
    out += paraXml.slice(cursor, seg.xmlStart)
    if (seg === first && seg === last) {
      const prefix = seg.decoded.slice(0, Math.max(0, start - seg.textStart))
      const suffix = seg.decoded.slice(Math.max(0, end - seg.textStart))
      out += `<w:t xml:space="preserve">${escapeXml(prefix + replacement + suffix)}</w:t>`
    } else if (seg === first) {
      const prefix = seg.decoded.slice(0, Math.max(0, start - seg.textStart))
      out += `<w:t xml:space="preserve">${escapeXml(prefix + replacement)}</w:t>`
    } else if (seg === last) {
      const suffix = seg.decoded.slice(Math.max(0, end - seg.textStart))
      out += suffix
        ? `<w:t xml:space="preserve">${escapeXml(suffix)}</w:t>`
        : '<w:t></w:t>'
    } else {
      out += '<w:t></w:t>'
    }
    cursor = seg.xmlEnd
  }
  out += paraXml.slice(cursor)
  return out
}

function getCaptureSpan(
  match: RegExpExecArray,
  groupIndex: number
): { value: string; start: number; end: number } | null {
  const full = match[0]
  const captured = match[groupIndex]
  if (!captured) return null
  const relIdx = full.indexOf(captured)
  if (relIdx < 0) return null
  const start = match.index + relIdx
  return {
    value: captured,
    start,
    end: start + captured.length,
  }
}

function replaceParagraphMatch(
  paraXml: string,
  regex: RegExp,
  groupIndex: number,
  placeholder: string,
  label: string,
  replacements: InvoiceReplacementDetail[]
): { xml: string; changed: boolean; oldValue: string } {
  const { plain } = getParagraphPlainTextWithOffsets(paraXml)
  const re = new RegExp(regex.source, regex.flags.replace(/g/g, ''))
  const m = re.exec(plain)
  if (!m) return { xml: paraXml, changed: false, oldValue: '' }
  const span = getCaptureSpan(m, groupIndex)
  if (!span) return { xml: paraXml, changed: false, oldValue: '' }
  const trimmed = span.value.trim()
  if (!trimmed || /[{}]/.test(trimmed)) {
    return { xml: paraXml, changed: false, oldValue: '' }
  }
  // Trim spasi pinggir agar tidak memakan spasi pemisah
  const leadingTrim = span.value.length - span.value.trimStart().length
  const trailingTrim = span.value.length - span.value.trimEnd().length
  const cleanStart = span.start + leadingTrim
  const cleanEnd = span.end - trailingTrim
  const nextXml = replaceCharSpanInParagraph(paraXml, cleanStart, cleanEnd, placeholder)
  if (nextXml === paraXml) return { xml: paraXml, changed: false, oldValue: '' }

  replacements.push({ placeholder, label, oldValue: trimmed })
  return { xml: nextXml, changed: true, oldValue: trimmed }
}

function replaceWholeParagraphText(
  paraXml: string,
  placeholder: string
): { xml: string; changed: boolean; oldValue: string } {
  const { plain } = getParagraphPlainTextWithOffsets(paraXml)
  const trimmed = plain.trim()
  if (!trimmed || /[{}]/.test(trimmed)) {
    return { xml: paraXml, changed: false, oldValue: '' }
  }
  const lead = plain.length - plain.trimStart().length
  const trail = plain.length - plain.trimEnd().length
  const nextXml = replaceCharSpanInParagraph(paraXml, lead, plain.length - trail, placeholder)
  return { xml: nextXml, changed: nextXml !== paraXml, oldValue: trimmed }
}

function replaceCellValue(
  tcXml: string,
  placeholder: string
): { xml: string; oldValue: string; changed: boolean } {
  const fullVal = stripXmlTags(tcXml).trim()
  const rawVal = fullVal.replace(/^[:：\s]+/, '').trim()
  if (rawVal && /[{}]/.test(rawVal)) {
    return { xml: tcXml, oldValue: '', changed: false }
  }
  const colonPrefix = /^[:：]/.test(fullVal) ? ': ' : ''
  const targetText = `${colonPrefix}${placeholder}`
  let replaced = false
  const out = tcXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
    if (!replaced) {
      replaced = true
      return `<w:t xml:space="preserve">${escapeXml(targetText)}</w:t>`
    }
    return '<w:t></w:t>'
  })
  if (replaced) {
    return { xml: out, oldValue: rawVal || '(kosong)', changed: true }
  }
  if (/<\/w:p>/.test(tcXml)) {
    const inserted = tcXml.replace(
      /<\/w:p>/,
      `<w:r><w:t xml:space="preserve">${escapeXml(targetText)}</w:t></w:r></w:p>`
    )
    return { xml: inserted, oldValue: '(kosong)', changed: true }
  }
  return { xml: tcXml, oldValue: '', changed: false }
}

function replaceFirstHeaderDrawing(
  xml: string,
  replacements: InvoiceReplacementDetail[]
): string {
  if (/\{\s*%header\s*\}/i.test(xml)) return xml
  const pRe = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  let count = 0
  let replaced = false
  let out = ''
  let cursor = 0
  let m: RegExpExecArray | null

  while ((m = pRe.exec(xml)) !== null) {
    count += 1
    if (count > 8 || replaced) break
    const pXml = m[0]
    const drawingRe = /<w:drawing>[\s\S]*?<\/w:drawing>|<w:pict>[\s\S]*?<\/w:pict>/
    if (drawingRe.test(pXml)) {
      const nextP = pXml.replace(drawingRe, '<w:t>{%header}</w:t>')
      out += xml.slice(cursor, m.index) + nextP
      cursor = m.index + pXml.length
      replaced = true
      replacements.push({
        placeholder: '{%header}',
        label: 'Kop Surat (Gambar)',
        oldValue: '(Gambar Kop Surat)',
      })
      break
    }
  }
  if (!replaced) return xml
  return out + xml.slice(cursor)
}

export function detectInvoiceDocType(plainFull: string): DetectedInvoiceDocType {
  if (/PERJANJIAN\s+SEWA|PIHAK\s+PERTAMA[\s\S]{0,800}PIHAK\s+KEDUA/i.test(plainFull)) {
    return 'perjanjian'
  }
  if (
    /PERMOHONAN\s+PEMBAYARAN|DITRANSFER\s+KE\s+NOMOR\s+REKENING|(?:NAMA\s+BANK[\s\S]{0,300}NO\.?\s*REKENING)/i.test(
      plainFull
    )
  ) {
    return 'pembayaran'
  }
  if (/PERMOHONAN\s+PHO|SERA[HT]\s+TERIMA\s+PERTAMA|\bPHO\b/i.test(plainFull)) {
    return 'pho'
  }
  return 'umum'
}

export function getSuggestedInvoiceFolder(type: DetectedInvoiceDocType): string {
  switch (type) {
    case 'perjanjian':
      return 'Perjanjian-Sewa'
    case 'pembayaran':
      return 'Permohonan-Pembayaran'
    case 'pho':
      return 'Permohonan-PHO'
    default:
      return 'Umum'
  }
}

function extractPlaceholdersFromXml(xml: string): string[] {
  const plain = xml.replace(/<[^>]+>/g, '')
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of plain.matchAll(/\{([^{}]+)\}/g)) {
    const key = m[1]!.trim()
    if (!key || /^[#/^]/.test(key)) continue
    const token = `{${key}}`
    if (!seen.has(token)) {
      seen.add(token)
      out.push(token)
    }
  }
  return out
}

/**
 * Mengonversi dokumen Invoice (.docx) berisi teks statis menjadi template reusable dengan {placeholder}
 * untuk Surat Perjanjian Sewa, Surat Permohonan Pembayaran, maupun Surat Permohonan PHO.
 */
export function autoTemplatizeInvoiceDocx(
  docxBuffer: ArrayBuffer | Uint8Array,
  options: InvoiceAutoTemplatizeOptions = {}
): InvoiceAutoTemplatizeResult {
  const inputBytes = docxBuffer instanceof Uint8Array ? docxBuffer : new Uint8Array(docxBuffer)
  const zip = new PizZip(inputBytes)
  const docFile = zip.file('word/document.xml')
  if (!docFile) {
    return {
      docxBytes: inputBytes,
      detectedType: 'umum',
      suggestedFolder: 'Umum',
      converted: false,
      alreadyHasPlaceholders: false,
      replacements: [],
      detectedPlaceholders: [],
      reason: 'Berkas DOCX tidak memiliki word/document.xml.',
    }
  }

  let xml = docFile.asText()
  const plainFull = stripXmlTags(xml)
  const detectedType: DetectedInvoiceDocType =
    options.docType && options.docType !== 'auto'
      ? options.docType
      : detectInvoiceDocType(plainFull)
  const suggestedFolder = getSuggestedInvoiceFolder(detectedType)

  const replacements: InvoiceReplacementDetail[] = []
  if (options.replaceHeaderImage) {
    xml = replaceFirstHeaderDrawing(xml, replacements)
  }

  const blockRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  const blocks: Array<{ start: number; end: number; xml: string }> = []
  let bm: RegExpExecArray | null
  while ((bm = blockRe.exec(xml)) !== null) {
    blocks.push({ start: bm.index, end: bm.index + bm[0].length, xml: bm[0] })
  }

  let inKepadaBlock = false
  let kepadaAfterDi = false
  let kepadaJabatanDone = false
  let kepadaInstansiDone = false
  let kepadaAlamatCount = 0

  let inSignatureBlock = false
  let lastNonEmptyParaIdx = -1

  let perjanjianParty: '' | 'pertama' | 'kedua' = ''
  let oldNamaPihakPertama = ''
  let oldNamaPihakKedua = ''
  let oldAlamatPihakKedua = ''

  const applyParaMatch = (
    idx: number,
    regex: RegExp,
    groupIndex: number,
    placeholder: string,
    label: string
  ): string => {
    const res = replaceParagraphMatch(blocks[idx]!.xml, regex, groupIndex, placeholder, label, replacements)
    blocks[idx]!.xml = res.xml
    return res.oldValue
  }

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i]!
    const plain = stripXmlTags(blk.xml)
    if (!plain) continue

    // ---------- 1. Baris Tabel (<w:tr>) ----------
    if (blk.xml.startsWith('<w:tr')) {
      const cellMatches = [...blk.xml.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)]
      if (cellMatches.length >= 2) {
        const cellTexts = cellMatches.map((m) => stripXmlTags(m[0]).replace(/[:：\s]+$/, '').trim())

        if (detectedType === 'perjanjian') {
          if (cellTexts.some((t) => /^1\.?$/.test(t))) perjanjianParty = 'pertama'
          if (cellTexts.some((t) => /^2\.?$/.test(t))) perjanjianParty = 'kedua'

          const labelIdx = cellTexts.findIndex((t) => /^(?:Nama|Jabatan|Alamat)$/i.test(t))
          if (labelIdx >= 0) {
            const lbl = cellTexts[labelIdx]!.toLowerCase()
            const valIdx = cellMatches.length - 1
            const valCellXml = cellMatches[valIdx]![0]
            if (valIdx > labelIdx) {
              let ph = ''
              let phLabel = ''
              if (perjanjianParty === 'pertama') {
                if (lbl === 'nama') {
                  ph = '{nama_pihak_pertama_kapital}'
                  phLabel = 'Nama Pihak Pertama'
                } else if (lbl === 'jabatan') {
                  ph = '{jabatan_pihak_pertama} {nama_perusahaan_kapital}'
                  phLabel = 'Jabatan & Perusahaan Pihak Pertama'
                } else if (lbl === 'alamat') {
                  ph = '{alamat_pihak_pertama}'
                  phLabel = 'Alamat Pihak Pertama'
                }
              } else if (perjanjianParty === 'kedua') {
                if (lbl === 'nama') {
                  ph = '{nama_pihak_kedua_kapital}'
                  phLabel = 'Nama Pihak Kedua'
                } else if (lbl === 'alamat') {
                  ph = '{alamat_pihak_kedua}'
                  phLabel = 'Alamat Pihak Kedua'
                }
              }
              if (ph) {
                const res = replaceCellValue(valCellXml, ph)
                if (res.changed) {
                  blk.xml = blk.xml.replace(valCellXml, res.xml)
                  replacements.push({ placeholder: ph, label: phLabel, oldValue: res.oldValue })
                  if (ph === '{nama_pihak_pertama_kapital}') oldNamaPihakPertama = res.oldValue
                  if (ph === '{nama_pihak_kedua_kapital}') oldNamaPihakKedua = res.oldValue
                  if (ph === '{alamat_pihak_kedua}') oldAlamatPihakKedua = res.oldValue
                }
              }
            }
          }
        } else {
          // Baris tabel Surat Pembayaran / PHO (Nomor, Lampiran, Pembayaran X%, Terbilang, Rekening)
          const pembayaranCellIdx = cellTexts.findIndex((t) =>
            /Pembayaran\s+\d+(?:[.,]\d+)?%/i.test(t)
          )
          const valIdx = cellMatches.length - 1
          if (pembayaranCellIdx >= 0 && valIdx > pembayaranCellIdx) {
            const lblCell = cellMatches[pembayaranCellIdx]![0]
            const updatedLbl = replaceParagraphMatch(
              lblCell,
              /Pembayaran\s+(\d+(?:[.,]\d+)?%)/i,
              1,
              '{persen_termin}',
              'Persen Termin (Tabel)',
              replacements
            )
            if (updatedLbl.changed) {
              blk.xml = blk.xml.replace(lblCell, updatedLbl.xml)
            }
            const valCell = cellMatches[valIdx]![0]
            const updatedVal = replaceCellValue(valCell, '{nilai_pembayaran}')
            if (updatedVal.changed) {
              blk.xml = blk.xml.replace(valCell, updatedVal.xml)
              replacements.push({
                placeholder: '{nilai_pembayaran}',
                label: 'Nilai Pembayaran',
                oldValue: updatedVal.oldValue,
              })
            }
          } else {
            const tablePairs: Array<{ re: RegExp; ph: string; label: string }> = [
              { re: /^Nama\s+Bank$/i, ph: '{nama_bank}', label: 'Nama Bank' },
              {
                re: /^Atas\s+Nama(?:\s+Rekening)?$/i,
                ph: '{atas_nama_rekening}',
                label: 'Atas Nama Rekening',
              },
              { re: /^No\.?\s*Rekening$/i, ph: '{no_rekening}', label: 'Nomor Rekening' },
              { re: /^Terbilang$/i, ph: '{terbilang_total}', label: 'Terbilang' },
              { re: /^Nomor$/i, ph: '{nomor_surat}', label: 'Nomor Surat' },
              { re: /^Lampiran$/i, ph: '{lampiran}', label: 'Lampiran' },
            ]
            for (const pair of tablePairs) {
              const lIdx = cellTexts.findIndex((t) => pair.re.test(t))
              if (lIdx >= 0 && valIdx > lIdx) {
                const valCell = cellMatches[valIdx]![0]
                const res = replaceCellValue(valCell, pair.ph)
                if (res.changed) {
                  blk.xml = blk.xml.replace(valCell, res.xml)
                  replacements.push({
                    placeholder: pair.ph,
                    label: pair.label,
                    oldValue: res.oldValue,
                  })
                }
                break
              }
            }
          }
        }
      }
      continue
    }

    // ---------- 2. Paragraf (<w:p>) ----------
    // Tanggal Surat (mis. "Bandung, September 2026" atau "Bandung, 30 September 2026")
    if (
      !/Pada\s+hari\s+ini/i.test(plain) &&
      !/(?:SPK|SPMK|terhitung\s+sejak)\b/i.test(plain)
    ) {
      applyParaMatch(
        i,
        new RegExp(
          `\\b([A-Z][a-zA-Z.]+\\s*,\\s*(?:\\d{1,2}\\s+)?${MONTH_NAME_RE}\\s+\\d{4})\\b`,
          'i'
        ),
        1,
        '{tanggal_surat}',
        'Tanggal Surat'
      )
    }

    // Nomor Surat (berhenti sebelum tab / 3+ spasi / {tanggal_surat} jika sebaris dengan tanggal)
    applyParaMatch(
      i,
      /^\s*Nomor\s*:\s*([^\t{]+?)(?=\t|\s{3,}|\{tanggal_surat\}|$)/i,
      1,
      '{nomor_surat}',
      'Nomor Surat'
    )

    // Blok Surat Perjanjian Sewa
    if (detectedType === 'perjanjian') {
      applyParaMatch(
        i,
        /^\s*(PERJANJIAN\s+SEWA\s+[A-Z0-9\s/-]+)\s*$/,
        1,
        '{judul_surat}',
        'Judul Perjanjian'
      )

      if (/^Pada\s+hari\s+ini\b/i.test(plain)) {
        applyParaMatch(
          i,
          /Pada\s+hari\s+ini\s+\S+\s+tanggal\s+.+?\s+bulan\s+\S+\s+tahun\s+([^,\n{]+)/i,
          1,
          '{tahun_terbilang}',
          'Tahun Terbilang'
        )
        applyParaMatch(
          i,
          /Pada\s+hari\s+ini\s+\S+\s+tanggal\s+.+?\s+bulan\s+(\S+)\s+tahun\b/i,
          1,
          '{bulan}',
          'Bulan'
        )
        applyParaMatch(
          i,
          /Pada\s+hari\s+ini\s+\S+\s+tanggal\s+(.+?)\s+bulan\b/i,
          1,
          '{tanggal_terbilang}',
          'Tanggal Terbilang'
        )
        applyParaMatch(
          i,
          /Pada\s+hari\s+ini\s+(\S+)\s+tanggal\b/i,
          1,
          '{hari}',
          'Hari'
        )
      }

      if (/^\s*1\.\s*(?:Nama|$)/i.test(plain) || /PIHAK\s+PERTAMA/i.test(plain)) {
        if (/^\s*1\./.test(plain)) perjanjianParty = 'pertama'
      }
      if (/^\s*2\.\s*(?:Nama|$)/i.test(plain)) {
        perjanjianParty = 'kedua'
      }
      if (/PIHAK\s+PERTAMA/i.test(plain) && /selanjutnya\s+disebut/i.test(plain)) {
        perjanjianParty = 'kedua'
      }

      if (perjanjianParty === 'pertama') {
        const nama1 = applyParaMatch(
          i,
          /^\s*(?:1\.\s*)?Nama\s*:\s*(.+)$/i,
          1,
          '{nama_pihak_pertama_kapital}',
          'Nama Pihak Pertama'
        )
        if (nama1) oldNamaPihakPertama = nama1
        applyParaMatch(
          i,
          /^\s*Jabatan\s*:\s*(.+)$/i,
          1,
          '{jabatan_pihak_pertama} {nama_perusahaan_kapital}',
          'Jabatan & Perusahaan Pihak Pertama'
        )
        applyParaMatch(
          i,
          /^\s*Alamat\s*:\s*(.+)$/i,
          1,
          '{alamat_pihak_pertama}',
          'Alamat Pihak Pertama'
        )
      } else if (perjanjianParty === 'kedua') {
        const nama2 = applyParaMatch(
          i,
          /^\s*(?:2\.\s*)?Nama\s*:\s*(.+)$/i,
          1,
          '{nama_pihak_kedua_kapital}',
          'Nama Pihak Kedua'
        )
        if (nama2) oldNamaPihakKedua = nama2
        const alamat2 = applyParaMatch(
          i,
          /^\s*Alamat\s*:\s*(.+)$/i,
          1,
          '{alamat_pihak_kedua}',
          'Alamat Pihak Kedua'
        )
        if (alamat2) oldAlamatPihakKedua = alamat2
      }

      if (oldAlamatPihakKedua && plain.includes(oldAlamatPihakKedua)) {
        const esc = oldAlamatPihakKedua.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        applyParaMatch(
          i,
          new RegExp(`(${esc})`),
          1,
          '{alamat_pihak_kedua}',
          'Alamat Pihak Kedua (Uraian)'
        )
      }

      applyParaMatch(
        i,
        new RegExp(`terhitung\\s+sejak\\s+tanggal\\s+(\\d{1,2}\\s+${MONTH_NAME_RE}\\s+\\d{4})`, 'i'),
        1,
        '{dd_bulan_yyyy}',
        'Tanggal Mulai Sewa'
      )

      applyParaMatch(
        i,
        /(?:untuk\s+(?:Paket\s+)?Pekerjaan|Pekerjaan)\s+([^\n{]+?)(?=\s*(?:\.\s*terhitung|\.\s*Selama|$))/i,
        1,
        '{nama_proyek}',
        'Nama Proyek'
      )

      // Pasal 2: Rp. 1.740.000,- (Satu Juta ...) selama 2 bulan (kanan ke kiri)
      if (/sebesar\s+Rp\.?/i.test(plain) && /selama\s+\d+\s*bulan/i.test(plain)) {
        applyParaMatch(
          i,
          /selama\s+(\d+)\s*bulan/i,
          1,
          '{bulan_durasi_sewa}',
          'Durasi Sewa (Bulan)'
        )
        applyParaMatch(
          i,
          /\(([^(){}]+)\)\s*selama\b/i,
          1,
          '{harga_sewa_terbilang}',
          'Terbilang Harga Sewa'
        )
        applyParaMatch(
          i,
          /sebesar\s+Rp\.?\s*([\d.,]+)\s*(?:,-)?/i,
          1,
          '{harga_sewa}',
          'Harga Sewa'
        )
      }

      if (
        /^\s*FOTO\s+[A-Z0-9\s/-]+\s*$/.test(plain) &&
        !/^FOTO\s+(?:KTP|STNK|NPWP|SIM)\b/i.test(plain)
      ) {
        applyParaMatch(
          i,
          /^\s*(FOTO\s+[A-Z0-9\s/-]+)\s*$/,
          1,
          '{judul_foto}',
          'Judul Lampiran Foto'
        )
      }

      if (oldNamaPihakPertama && plain.trim() === oldNamaPihakPertama) {
        const res = replaceWholeParagraphText(blocks[i]!.xml, '{nama_pihak_pertama_kapital}')
        if (res.changed) {
          blocks[i]!.xml = res.xml
          replacements.push({
            placeholder: '{nama_pihak_pertama_kapital}',
            label: 'Tanda Tangan Pihak Pertama',
            oldValue: res.oldValue,
          })
        }
      } else if (oldNamaPihakKedua && plain.trim() === oldNamaPihakKedua) {
        const res = replaceWholeParagraphText(blocks[i]!.xml, '{nama_pihak_kedua_kapital}')
        if (res.changed) {
          blocks[i]!.xml = res.xml
          replacements.push({
            placeholder: '{nama_pihak_kedua_kapital}',
            label: 'Tanda Tangan Pihak Kedua',
            oldValue: res.oldValue,
          })
        }
      }

      lastNonEmptyParaIdx = i
      continue
    }

    // ---------- 3. Surat Permohonan Pembayaran / PHO / Umum ----------
    // Blok Kepada Yth.
    if (/^Kepada\s+Yth/i.test(plain)) {
      inKepadaBlock = true
      kepadaAfterDi = false
      lastNonEmptyParaIdx = i
      continue
    }
    if (inKepadaBlock) {
      if (
        /^(?:Perihal|Dengan\s+[Hh]ormat|Sesuai\b|Berdasarkan\b|Menindaklanjuti\b|Sehubungan\b|Demikian\b)/i.test(
          plain
        )
      ) {
        inKepadaBlock = false
      } else if (/^di$/i.test(plain)) {
        kepadaAfterDi = true
        lastNonEmptyParaIdx = i
        continue
      } else if (!kepadaAfterDi) {
        if (
          !kepadaJabatanDone &&
          /(?:Kuasa\s+Pengguna\s+Anggaran|Pejabat\s+Pembuat\s+Komitmen|Kepala\s+Dinas|PPK|KPA)/i.test(
            plain
          )
        ) {
          const ph = /Pejabat\s+Pembuat\s+Komitmen|\bPPK\b/i.test(plain)
            ? '{ppk_jabatan}'
            : /Kuasa\s+Pengguna\s+Anggaran|\bKPA\b/i.test(plain)
              ? '{jabatan_tujuan}'
              : detectedType === 'pho'
                ? '{ppk_jabatan}'
                : '{jabatan_tujuan}'
          const res = replaceWholeParagraphText(blocks[i]!.xml, ph)
          if (res.changed) {
            blocks[i]!.xml = res.xml
            replacements.push({ placeholder: ph, label: 'Jabatan Tujuan', oldValue: res.oldValue })
          }
          kepadaJabatanDone = true
          lastNonEmptyParaIdx = i
          continue
        }
        if (!kepadaInstansiDone) {
          const res = replaceWholeParagraphText(blocks[i]!.xml, '{pengguna_jasa}')
          if (res.changed) {
            blocks[i]!.xml = res.xml
            replacements.push({
              placeholder: '{pengguna_jasa}',
              label: 'Pengguna Jasa / Instansi',
              oldValue: res.oldValue,
            })
          }
          kepadaInstansiDone = true
          lastNonEmptyParaIdx = i
          continue
        }
      } else {
        if (kepadaAlamatCount === 0) {
          const res = replaceWholeParagraphText(blocks[i]!.xml, '{alamat_instansi}')
          if (res.changed) {
            blocks[i]!.xml = res.xml
            replacements.push({
              placeholder: '{alamat_instansi}',
              label: 'Alamat Instansi',
              oldValue: res.oldValue,
            })
          }
          kepadaAlamatCount += 1
          lastNonEmptyParaIdx = i
          continue
        }
        if (
          kepadaAlamatCount === 1 &&
          plain.length < 90 &&
          !/(?:Surat\s+Perjanjian|SPK|SPMK|Nomor\s+)/i.test(plain)
        ) {
          // Gabungkan lanjutan alamat baris ke-2 ke entri {alamat_instansi} agar tidak mengganda
          const cleared = replaceWholeParagraphText(blocks[i]!.xml, '')
          if (cleared.changed) {
            blocks[i]!.xml = cleared.xml
            const prevAddr = [...replacements]
              .reverse()
              .find((r) => r.placeholder === '{alamat_instansi}')
            if (prevAddr) {
              prevAddr.oldValue = `${prevAddr.oldValue} ${cleared.oldValue}`.trim()
            }
          }
          kepadaAlamatCount += 1
          continue
        }
        inKepadaBlock = false
      }
    }

    // Lampiran & Perihal
    if (/^\s*Perihal\s*:\s*Permohonan\s+Pembayaran\s+\d+(?:[.,]\d+)?%/i.test(plain)) {
      applyParaMatch(
        i,
        /^\s*Perihal\s*:\s*Permohonan\s+Pembayaran\s+\d+(?:[.,]\d+)?%\s+(.+)$/i,
        1,
        '{nama_proyek}',
        'Nama Proyek (Perihal)'
      )
      applyParaMatch(
        i,
        /^\s*Perihal\s*:\s*Permohonan\s+Pembayaran\s+(\d+(?:[.,]\d+)?%)\b/i,
        1,
        '{persen_termin}',
        'Persen Termin (Perihal)'
      )
    } else if (detectedType === 'pho') {
      applyParaMatch(i, /^\s*Lampiran\s*:\s*(.+)$/i, 1, '{lampiran}', 'Lampiran')
      applyParaMatch(i, /^\s*Perihal\s*:\s*(.+)$/i, 1, '{perihal}', 'Perihal')
    } else {
      applyParaMatch(i, /^\s*Lampiran\s*:\s*(.+)$/i, 1, '{lampiran}', 'Lampiran')
    }

    // Paragraf isi SPK, SPMK, Nilai Kontrak, Nama Proyek, Persen Realisasi
    if (/(?:Surat\s+Perjanjian\s+Kerja|SPK|SPMK)/i.test(plain)) {
      applyParaMatch(
        i,
        /(?:tersebut\s+)?untuk\s+(?:Paket\s+)?Pekerjaan\s+([^,\n{]+?)(?=\s*(?:,\s*maka|,\s*telah|\s+telah\s+selesai|$))/i,
        1,
        '{nama_proyek}',
        'Nama Proyek'
      )
      applyParaMatch(
        i,
        /(?:dengan\s+Nilai|Nilai\s+Kontrak)\s+(Rp\.?\s*[\d.,]+(?:\s*,-)?)/i,
        1,
        '{nilai_kontrak}',
        'Nilai Kontrak'
      )
      applyParaMatch(
        i,
        /(?:Surat\s+Perintah\s+Mulai\s+Kerja|SPMK)\s+(?:Nomor|No\.?)\s+([A-Z0-9./_-]{5,})/i,
        1,
        '{nomor_spmk}',
        'Nomor SPMK'
      )
      applyParaMatch(
        i,
        new RegExp(
          `(?:Surat\\s+Perjanjian\\s+Kerja|SPK)[\\s\\S]{0,120}?\\btanggal\\s+(\\d{1,2}\\s+${MONTH_NAME_RE}\\s+\\d{4})`,
          'i'
        ),
        1,
        '{tanggal_spk}',
        'Tanggal SPK'
      )
      applyParaMatch(
        i,
        /(?:Surat\s+Perjanjian\s+Kerja|SPK)\s+(?:Nomor|No\.?)\s+([A-Z0-9./_-]{5,})/i,
        1,
        '{nomor_spk}',
        'Nomor SPK'
      )
      if (detectedType === 'pho') {
        applyParaMatch(
          i,
          /(?:telah\s+selesai\s+dilaksanakan\s*\(|realisasi(?:\s+fisik)?\s*(?:sebesar\s*)?)(\d+(?:[.,]\d+)?%)/i,
          1,
          '{persen_realisasi}',
          'Persen Realisasi'
        )
      }
    }

    // Rincian Pembayaran, Terbilang, Rekening (berlaku untuk semua surat non-perjanjian termasuk jika mengandung <w:br/>)
    applyParaMatch(
      i,
      /Pembayaran\s+\d+(?:[.,]\d+)?%\s*:\s*(Rp\.?\s*[\d.,]+(?:\s*,-)?)/i,
      1,
      '{nilai_pembayaran}',
      'Nilai Pembayaran'
    )
    applyParaMatch(
      i,
      /Pembayaran\s+(\d+(?:[.,]\d+)?%)\s*:/i,
      1,
      '{persen_termin}',
      'Persen Termin (Rincian)'
    )
    applyParaMatch(
      i,
      /^\s*Terbilang\s*:\s*([^\n{}]+(?:\n(?!\s*(?:Nama\s+Bank|Atas\s+Nama|No\.?\s*Rekening|Bersama\s+ini|Demikian))[^\n{}]+)*)/im,
      1,
      '{terbilang_total}',
      'Terbilang'
    )
    applyParaMatch(i, /^\s*Nama\s+Bank\s*:\s*([^\n{}]+)$/im, 1, '{nama_bank}', 'Nama Bank')
    applyParaMatch(
      i,
      /^\s*Atas\s+Nama(?:\s+Rekening)?\s*:\s*([^\n{}]+)$/im,
      1,
      '{atas_nama_rekening}',
      'Atas Nama Rekening'
    )
    applyParaMatch(
      i,
      /^\s*No\.?\s*Rekening\s*:\s*([^\n{}]+)$/im,
      1,
      '{no_rekening}',
      'Nomor Rekening'
    )

    // Blok Penutup & Tanda Tangan
    if (/^Demikian\b/i.test(plain)) {
      inSignatureBlock = true
      lastNonEmptyParaIdx = i
      continue
    }
    if (inSignatureBlock) {
      if (/^(?:PT|CV)\.?\s+[A-Z0-9 .,&-]{3,}$/.test(plain)) {
        const res = replaceWholeParagraphText(blocks[i]!.xml, '{nama_perusahaan_kapital}')
        if (res.changed) {
          blocks[i]!.xml = res.xml
          replacements.push({
            placeholder: '{nama_perusahaan_kapital}',
            label: 'Nama Perusahaan',
            oldValue: res.oldValue,
          })
        }
        lastNonEmptyParaIdx = i
        continue
      }
      if (/^(?:Direktur(?:\s+Utama)?|Kuasa\s+Direktur)$/i.test(plain)) {
        const resJab = replaceWholeParagraphText(blocks[i]!.xml, '{jabatan_penandatangan}')
        if (resJab.changed) {
          blocks[i]!.xml = resJab.xml
          replacements.push({
            placeholder: '{jabatan_penandatangan}',
            label: 'Jabatan Penandatangan',
            oldValue: resJab.oldValue,
          })
        }
        if (lastNonEmptyParaIdx >= 0) {
          const prevPlain = stripXmlTags(blocks[lastNonEmptyParaIdx]!.xml)
          if (
            prevPlain &&
            !/^Hormat\s+Kami\b/i.test(prevPlain) &&
            !/^\{/.test(prevPlain)
          ) {
            const resNama = replaceWholeParagraphText(
              blocks[lastNonEmptyParaIdx]!.xml,
              '{nama_penandatangan_kapital}'
            )
            if (resNama.changed) {
              blocks[lastNonEmptyParaIdx]!.xml = resNama.xml
              replacements.push({
                placeholder: '{nama_penandatangan_kapital}',
                label: 'Nama Penandatangan',
                oldValue: resNama.oldValue,
              })
            }
          }
        }
        lastNonEmptyParaIdx = i
        continue
      }
    }

    lastNonEmptyParaIdx = i
  }

  // Susun kembali word/document.xml dari seluruh blok yang diperbarui
  let updatedXml = ''
  let pos = 0
  for (const blk of blocks) {
    updatedXml += xml.slice(pos, blk.start) + blk.xml
    pos = blk.end
  }
  updatedXml += xml.slice(pos)

  const detectedPlaceholders = extractPlaceholdersFromXml(updatedXml)
  const converted = replacements.length > 0
  const alreadyHasPlaceholders = !converted && detectedPlaceholders.length >= 2

  if (!converted) {
    return {
      docxBytes: inputBytes,
      detectedType,
      suggestedFolder,
      converted: false,
      alreadyHasPlaceholders,
      replacements: [],
      detectedPlaceholders,
      reason: alreadyHasPlaceholders
        ? `Dokumen sudah memiliki ${detectedPlaceholders.length} placeholder.`
        : 'Pola kolom/teks Invoice belum terdeteksi otomatis — perlu cek manual.',
    }
  }

  zip.file('word/document.xml', updatedXml)
  normalizeZipTimestamps(zip)
  const outBytes = zip.generate({ type: 'uint8array' })

  return {
    docxBytes: outBytes,
    detectedType,
    suggestedFolder,
    converted: true,
    alreadyHasPlaceholders: false,
    replacements,
    detectedPlaceholders,
  }
}
