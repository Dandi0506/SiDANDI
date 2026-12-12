// Engine Auto-Templatize Master CV (.docx) -> menyisipkan {nama} & {jabatan} otomatis
// khusus di bawah jangkar "menerangkan bahwa" tanpa menyentuh blok PPK, kop surat, tanggal, atau stempel,
// serta menyelaraskan format huruf kapital (KAPSLOK/<w:caps/>) dan tebal (<w:b/>) pada {nama}
// mengikuti format Nama Pejabat di dokumen tersebut.
import PizZip from 'pizzip'
import { normalizeZipTimestamps } from '../../docx.ts'

export interface PejabatNameFormat {
  detectedName: string
  bold: boolean
  allCaps: boolean
  source: 'header' | 'signature'
}

export interface AutoTemplatizeResult {
  docxBytes: Uint8Array
  converted: boolean
  alreadyHasPlaceholders: boolean
  replacedNama: boolean
  replacedJabatan: boolean
  syncedNamaFormat?: boolean
  pejabatFormat?: PejabatNameFormat | null
  detectedOldNama: string
  detectedOldJabatan: string
  reason?: string
}

interface StyleProps {
  bold?: boolean
  allCaps?: boolean
  basedOn?: string
}

const ANCHOR_RE =
  /menerangk?an(?:\s+dengan)?(?:\s+(?:sebenarnya|sesungguhnya|ini))*\s+bahwa|bahwa\s+yang\s+bersangkutan|menyatakan(?:\s+dengan\s+sesungguhnya)?\s+bahwa|kami\s+sampaikan\s+bahwa|bertindak\s+untuk\s+dan\s+atas\s+nama/i
const STOP_BLOCK_RE =
  /(?:berdasarkan\s+surat|nama\s+pekerjaan|nama\s+paket|demikian\s+surat|pejabat\s+pembuat\s+komitmen|dikeluarkan\s+di|ditetapkan\s+di)/i
const NAMA_LABEL_RE = /^(?:\d+\.\s*)?nama(?:\s+(?:tenaga\s+ahli|personil|lengkap))?$/i
const PEJABAT_NAMA_LABEL_RE =
  /^(?:\d+\.\s*)?nama(?:\s+(?:pejabat|lengkap|pemberi\s+tugas|penandatangan))?$/i
const JABATAN_LABEL_RE =
  /^(?:\d+\.\s*)?(?:jabatan|posisi+)(?:\s*\/\s*(?:jabatan|posisi+))?(?:\s+(?:penugasan|yang\s+diusulkan|diusulkan|tenaga\s+ahli|personil|dalam\s+proyek))?$/i
const SIGNATURE_NON_NAME_RE =
  /^(?:pejabat|kepala|direktur|ketua|pimpinan|dinas|balai|kementerian|pemerintah|kabupaten|kota|provinsi|mengetahui|yang\s+membuat|dikeluarkan|ditetapkan|tanggal|ttd|stempel|materai|nip)\b/i

function stripXmlTags(xml: string): string {
  return xml
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function parseBoolOoxmlTag(rPrXml: string, tagName: 'b' | 'caps'): boolean | undefined {
  const selfClosingOrOpenRe = new RegExp(`<w:${tagName}(?:\\s+([^>]*?))?\\/?>`, 'i')
  const match = rPrXml.match(selfClosingOrOpenRe)
  if (!match) return undefined
  const attrs = match[1] || ''
  const valMatch = attrs.match(/\bw:val\s*=\s*["']([^"']+)["']/i)
  if (!valMatch) return true
  const raw = (valMatch[1] || '').trim().toLowerCase()
  if (raw === '0' || raw === 'false' || raw === 'off') return false
  return true
}

function parseRPrBoldAndCaps(rPrXml: string): { bold?: boolean; allCaps?: boolean } {
  if (!rPrXml) return {}
  return {
    bold: parseBoolOoxmlTag(rPrXml, 'b'),
    allCaps: parseBoolOoxmlTag(rPrXml, 'caps'),
  }
}

function parseStylesBoldAndCaps(stylesXml: string): Map<string, StyleProps> {
  const raw = new Map<string, StyleProps>()
  if (!stylesXml) return raw
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g
  let m: RegExpExecArray | null
  while ((m = styleRe.exec(stylesXml)) !== null) {
    const attrs = m[1] || ''
    const inner = m[2] || ''
    const idMatch = attrs.match(/\bw:styleId\s*=\s*["']([^"']+)["']/i)
    if (!idMatch) continue
    const styleId = idMatch[1]!
    const basedOnMatch = inner.match(/<w:basedOn\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i)
    const rPrMatch = inner.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i)
    const props = rPrMatch ? parseRPrBoldAndCaps(rPrMatch[0]) : {}
    raw.set(styleId, {
      ...props,
      basedOn: basedOnMatch?.[1],
    })
  }

  const resolved = new Map<string, StyleProps>()
  for (const id of raw.keys()) {
    let bold: boolean | undefined
    let allCaps: boolean | undefined
    let curId: string | undefined = id
    for (let depth = 0; depth < 6 && curId; depth++) {
      const s = raw.get(curId)
      if (!s) break
      if (bold === undefined && s.bold !== undefined) bold = s.bold
      if (allCaps === undefined && s.allCaps !== undefined) allCaps = s.allCaps
      curId = s.basedOn
    }
    resolved.set(id, { bold, allCaps })
  }
  return resolved
}

/**
 * Menentukan apakah sebuah nama orang Indonesia ditulis KAPSLOK (ALL CAPS),
 * mengabaikan gelar depan umum (Ir., Dr., H.) serta gelar belakang setelah koma (M.Si, S.T., dll).
 */
export function isAllCapsIndonesianName(rawName: string): boolean {
  const clean = String(rawName || '').trim()
  if (!clean) return false
  const beforeComma = (clean.split(',')[0] || clean).trim()
  const withoutPrefix = beforeComma.replace(
    /^(?:(?:Prof|Drs|Dra|Dr|Ir|Hj|H|KH|R)\.\s*)+/i,
    ''
  ).trim()

  const mainLetters = withoutPrefix.match(/\p{L}/gu) ?? []
  const targetStr = mainLetters.length >= 2 ? withoutPrefix : clean

  const uppers = (targetStr.match(/\p{Lu}/gu) || []).length
  const lowers = (targetStr.match(/\p{Ll}/gu) || []).length
  return uppers >= 2 && lowers === 0
}

function getParagraphInheritedProps(
  paraXml: string,
  stylesMap: Map<string, StyleProps>
): { bold: boolean; allCaps: boolean; baseRPrXml: string } {
  const pPrMatch = paraXml.match(/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i)
  const pPrInner = pPrMatch ? pPrMatch[1] || '' : ''
  const pStyleMatch = pPrInner.match(/<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i)
  const pStyleProps = pStyleMatch ? stylesMap.get(pStyleMatch[1]!) : undefined
  const pRPrMatch = pPrInner.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i)
  const pRPrProps = pRPrMatch ? parseRPrBoldAndCaps(pRPrMatch[0]) : {}

  return {
    bold: pRPrProps.bold ?? pStyleProps?.bold ?? false,
    allCaps: pRPrProps.allCaps ?? pStyleProps?.allCaps ?? false,
    baseRPrXml: pRPrMatch ? pRPrMatch[0] : '',
  }
}

function getRunEffectiveProps(
  runXml: string,
  paraProps: { bold: boolean; allCaps: boolean },
  stylesMap: Map<string, StyleProps>
): { bold: boolean; capsProp: boolean; rPrXml: string | null } {
  const rPrMatch = runXml.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i)
  const rPrXml = rPrMatch ? rPrMatch[0] : null
  const rStyleMatch = rPrXml?.match(/<w:rStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i)
  const rStyleProps = rStyleMatch ? stylesMap.get(rStyleMatch[1]!) : undefined
  const directProps = rPrXml ? parseRPrBoldAndCaps(rPrXml) : {}

  return {
    bold: directProps.bold ?? rStyleProps?.bold ?? paraProps.bold,
    capsProp: directProps.allCaps ?? rStyleProps?.allCaps ?? paraProps.allCaps,
    rPrXml,
  }
}

function inspectValueRunsFormat(
  containerXml: string,
  stylesMap: Map<string, StyleProps>,
  afterColonOnly: boolean
): { text: string; bold: boolean; capsProp: boolean; allCaps: boolean } {
  const paras = [...containerXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0])
  const paraList = paras.length > 0 ? paras : [containerXml]

  let totalAlpha = 0
  let boldAlpha = 0
  let capsPropAlpha = 0
  const textParts: string[] = []
  let foundColon = !afterColonOnly

  for (const paraXml of paraList) {
    const paraProps = getParagraphInheritedProps(paraXml, stylesMap)
    const runRe = /<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g
    let rm: RegExpExecArray | null
    while ((rm = runRe.exec(paraXml)) !== null) {
      const runXml = rm[0]
      const { bold, capsProp } = getRunEffectiveProps(runXml, paraProps, stylesMap)
      const tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(runXml)) !== null) {
        const rawInner = tm[1] || ''
        let segment = rawInner
        if (!foundColon) {
          const cIdx = rawInner.indexOf(':')
          if (cIdx < 0) continue
          foundColon = true
          segment = rawInner.slice(cIdx + 1)
        }
        const decoded = segment
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
        if (!decoded) continue
        textParts.push(decoded)
        const alphaCount = (decoded.match(/\p{L}/gu) || []).length
        if (alphaCount > 0) {
          totalAlpha += alphaCount
          if (bold) boldAlpha += alphaCount
          if (capsProp) capsPropAlpha += alphaCount
        }
      }
    }
  }

  const text = textParts.join('').replace(/\s+/g, ' ').trim()
  const bold = totalAlpha > 0 ? boldAlpha > totalAlpha / 2 : false
  const capsProp = totalAlpha > 0 ? capsPropAlpha > totalAlpha / 2 : false
  const allCaps = capsProp || isAllCapsIndonesianName(text)

  return { text, bold, capsProp, allCaps }
}

function getRowLabelAndValueCell(block: string): {
  labelText: string
  valueCellXml: string
  startsWithColon: boolean
} | null {
  const cellMatches = [...block.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)]
  if (cellMatches.length < 2) return null
  const cellTexts = cellMatches.map((m) => stripXmlTags(m[0]).replace(/[:：]+$/, '').trim())

  let labelIdx = 0
  if ((cellTexts[0] === '' || /^\d+\.?$/.test(cellTexts[0] || '')) && cellMatches.length >= 3) {
    labelIdx = 1
  }
  const labelText = cellTexts[labelIdx] || ''
  const colonCellIdx = cellTexts.findIndex(
    (t, idx) => idx > labelIdx && t === '' && stripXmlTags(cellMatches[idx]![0]) === ':'
  )
  const valueCellIdx =
    colonCellIdx >= 0 && colonCellIdx + 1 < cellMatches.length
      ? colonCellIdx + 1
      : cellMatches.length - 1
  const valueCellXml = cellMatches[valueCellIdx]![0]
  const rawCellText = stripXmlTags(valueCellXml)
  const startsWithColon =
    valueCellIdx === labelIdx + 1 && rawCellText.trim().startsWith(':')

  return { labelText, valueCellXml, startsWithColon }
}

function isValidCandidateSignatureName(text: string): boolean {
  if (!text || text.includes('{')) return false
  if (SIGNATURE_NON_NAME_RE.test(text)) return false
  if (/pejabat\s+pembuat\s+komitmen/i.test(text)) return false
  const letters = (text.match(/\p{L}/gu) || []).length
  return letters >= 3
}

function detectPejabatNameFormat(
  originalXml: string,
  stylesMap: Map<string, StyleProps>
): PejabatNameFormat | null {
  const blockRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  const allBlocks = [...originalXml.matchAll(blockRe)].map((m) => m[0])

  let anchorIdx = -1
  for (let i = 0; i < allBlocks.length; i++) {
    const plain = stripXmlTags(allBlocks[i]!)
    if (!plain) continue
    if (ANCHOR_RE.test(plain)) {
      anchorIdx = i
      break
    }

    const block = allBlocks[i]!
    if (block.startsWith('<w:tr')) {
      const rowInfo = getRowLabelAndValueCell(block)
      if (!rowInfo) continue
      if (PEJABAT_NAMA_LABEL_RE.test(rowInfo.labelText)) {
        const inspected = inspectValueRunsFormat(
          rowInfo.valueCellXml,
          stylesMap,
          rowInfo.startsWithColon
        )
        if (inspected.text && !inspected.text.includes('{')) {
          return {
            detectedName: inspected.text,
            bold: inspected.bold,
            allCaps: inspected.allCaps,
            source: 'header',
          }
        }
      }
      continue
    }

    const colonIdx = plain.indexOf(':')
    if (colonIdx > 0) {
      const labelText = plain.slice(0, colonIdx).trim()
      if (PEJABAT_NAMA_LABEL_RE.test(labelText)) {
        const inspected = inspectValueRunsFormat(block, stylesMap, true)
        if (inspected.text && !inspected.text.includes('{')) {
          return {
            detectedName: inspected.text,
            bold: inspected.bold,
            allCaps: inspected.allCaps,
            source: 'header',
          }
        }
      }
    }
  }

  // Fallback: cek blok tanda tangan di bagian bawah (baris non-kosong persis di atas NIP Pejabat)
  let stopPassed = anchorIdx < 0
  const paraHistory: string[] = []
  for (let i = Math.max(0, anchorIdx + 1); i < allBlocks.length; i++) {
    const block = allBlocks[i]!
    const plain = stripXmlTags(block)
    if (!plain) continue

    if (!stopPassed) {
      if (STOP_BLOCK_RE.test(plain)) {
        stopPassed = true
      }
      continue
    }

    if (block.startsWith('<w:tr')) {
      const cellMatches = [...block.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)].map(
        (m) => m[0]
      )
      for (const cellXml of cellMatches) {
        const cellParas = [...cellXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(
          (m) => m[0]
        )
        const nonEmptyParas = cellParas.filter((p) => stripXmlTags(p).length > 0)
        for (let pi = 0; pi < nonEmptyParas.length; pi++) {
          const pText = stripXmlTags(nonEmptyParas[pi]!)
          if (/\bNIP\.?\s*[:.]?\s*\d/i.test(pText) && pi > 0) {
            const candidatePara = nonEmptyParas[pi - 1]!
            const candidateText = stripXmlTags(candidatePara)
            if (isValidCandidateSignatureName(candidateText)) {
              const inspected = inspectValueRunsFormat(candidatePara, stylesMap, false)
              return {
                detectedName: inspected.text || candidateText,
                bold: inspected.bold,
                allCaps: inspected.allCaps,
                source: 'signature',
              }
            }
          }
        }
      }
      continue
    }

    if (/\bNIP\.?\s*[:.]?\s*\d/i.test(plain) && paraHistory.length > 0) {
      const candidatePara = paraHistory[paraHistory.length - 1]!
      const candidateText = stripXmlTags(candidatePara)
      if (isValidCandidateSignatureName(candidateText)) {
        const inspected = inspectValueRunsFormat(candidatePara, stylesMap, false)
        return {
          detectedName: inspected.text || candidateText,
          bold: inspected.bold,
          allCaps: inspected.allCaps,
          source: 'signature',
        }
      }
    }
    paraHistory.push(block)
  }

  return null
}

function stripBoldAndCapsFromRPrInner(inner: string): string {
  return inner
    .replace(/<w:b\b[^>]*\/>|<w:b\b[^>]*>[\s\S]*?<\/w:b>/gi, '')
    .replace(/<w:bCs\b[^>]*\/>|<w:bCs\b[^>]*>[\s\S]*?<\/w:bCs>/gi, '')
    .replace(/<w:caps\b[^>]*\/>|<w:caps\b[^>]*>[\s\S]*?<\/w:caps>/gi, '')
}

function insertTagsIntoRPrInner(inner: string, tags: string): string {
  if (!tags) return inner
  // Urutan anak OOXML <w:rPr>: rStyle -> rFonts -> b -> bCs -> ... -> caps -> ...
  // Memasukkan tepat setelah rFonts / rStyle menjaga urutan XML valid di Word & LibreOffice
  const anchorTagsRe =
    /(?:<w:rStyle\b[^>]*\/>|<w:rFonts\b[^>]*\/>|<w:rFonts\b[^>]*>[\s\S]*?<\/w:rFonts>)/gi
  let lastEnd = 0
  let m: RegExpExecArray | null
  while ((m = anchorTagsRe.exec(inner)) !== null) {
    lastEnd = m.index + m[0].length
  }
  return `${inner.slice(0, lastEnd)}${tags}${inner.slice(lastEnd)}`
}

function applyBoldAndCapsToRPr(
  existingRPrXml: string | null,
  format: { bold: boolean; allCaps: boolean },
  inherited: { bold: boolean; allCaps: boolean }
): string {
  const boldTags = format.bold
    ? '<w:b/><w:bCs/>'
    : inherited.bold
      ? '<w:b w:val="0"/><w:bCs w:val="0"/>'
      : ''
  const capsTags = format.allCaps
    ? '<w:caps/>'
    : inherited.allCaps
      ? '<w:caps w:val="0"/>'
      : ''
  const tagsToInsert = `${boldTags}${capsTags}`

  let inner = ''
  if (existingRPrXml) {
    const innerMatch = existingRPrXml.match(/^<w:rPr\b[^>]*>([\s\S]*)<\/w:rPr>$/i)
    inner = stripBoldAndCapsFromRPrInner(innerMatch ? innerMatch[1] || '' : '')
  }

  const nextInner = insertTagsIntoRPrInner(inner, tagsToInsert)
  return nextInner ? `<w:rPr>${nextInner}</w:rPr>` : ''
}

function applyFormatToRunXml(
  runXml: string,
  format: { bold: boolean; allCaps: boolean },
  inherited: { bold: boolean; allCaps: boolean }
): string {
  const rPrMatch = runXml.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i)
  const nextRPr = applyBoldAndCapsToRPr(rPrMatch ? rPrMatch[0] : null, format, inherited)

  if (rPrMatch) {
    return runXml.replace(rPrMatch[0], nextRPr)
  }
  if (!nextRPr) return runXml
  return runXml.replace(/^(<w:r(?:\s[^>]*)?>)/, `$1${nextRPr}`)
}

function replaceTextRunsInContainer(
  containerXml: string,
  newText: string,
  formatOverride?: PejabatNameFormat | null,
  stylesMap?: Map<string, StyleProps>
): string {
  const sMap = stylesMap ?? new Map<string, StyleProps>()
  const paras = [...containerXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)]
  const firstPara = paras[0]?.[0] ?? containerXml
  const paraInherited = getParagraphInheritedProps(firstPara, sMap)

  let inserted = false
  const out = containerXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
    if (!/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(runXml)) {
      return runXml
    }
    let nextRun = runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
      if (!inserted) {
        inserted = true
        return `<w:t xml:space="preserve">${newText}</w:t>`
      }
      return '<w:t></w:t>'
    })
    if (formatOverride && nextRun.includes(newText)) {
      nextRun = applyFormatToRunXml(nextRun, formatOverride, paraInherited)
    }
    return nextRun
  })
  if (inserted) return out

  // Sel kosong tanpa <w:t> (master CV dengan kolom Nama/Jabatan yang sudah dikosongkan):
  // sisipkan <w:r><w:rPr>...</w:rPr><w:t> di dalam <w:p> pertama agar tetap mengikuti style/Pejabat
  if (/<\/w:p>/.test(containerXml)) {
    let baseRPr = ''
    if (formatOverride) {
      baseRPr = applyBoldAndCapsToRPr(
        paraInherited.baseRPrXml || null,
        formatOverride,
        paraInherited
      )
    }
    return containerXml.replace(
      /<\/w:p>/,
      `<w:r>${baseRPr}<w:t xml:space="preserve">${newText}</w:t></w:r></w:p>`
    )
  }
  return containerXml
}

function replaceValueAfterColonInParagraph(
  paraXml: string,
  newText: string,
  formatOverride?: PejabatNameFormat | null,
  stylesMap?: Map<string, StyleProps>
): { xml: string; oldValue: string; changed: boolean } {
  const sMap = stylesMap ?? new Map<string, StyleProps>()
  const paraInherited = getParagraphInheritedProps(paraXml, sMap)

  const runMatches = [...paraXml.matchAll(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g)]
  let colonRunIdx = -1
  let colonLocalOffset = -1
  let totalCharCursor = 0
  const oldValueParts: string[] = []

  // Temukan run yang mengandung ":" pertama & kumpulkan teks nilai lama setelah ":"
  let scanFoundColon = false
  for (let ri = 0; ri < runMatches.length; ri++) {
    const runXml = runMatches[ri]![0]
    const runPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((m) => m[1] || '')
      .join('')

    if (!scanFoundColon) {
      const idx = runPlain.indexOf(':')
      if (idx >= 0) {
        scanFoundColon = true
        colonRunIdx = ri
        colonLocalOffset = idx
        const afterColon = runPlain.slice(idx + 1)
        if (afterColon.trim()) oldValueParts.push(afterColon.trim())
      }
    } else if (runPlain.trim()) {
      oldValueParts.push(runPlain.trim())
    }
    totalCharCursor += runPlain.length
  }

  if (!scanFoundColon || colonRunIdx < 0 || totalCharCursor === 0) {
    return { xml: paraXml, oldValue: '', changed: false }
  }

  // Cari apakah ada run non-kosong setelah colonRun (untuk mempertahankan font/ukuran value run bila terpisah)
  let firstSubsequentTextRunIdx = -1
  for (let ri = colonRunIdx + 1; ri < runMatches.length; ri++) {
    const runXml = runMatches[ri]![0]
    const hasNonEmptyT = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].some(
      (m) => (m[1] || '').trim().length > 0
    )
    if (hasNonEmptyT) {
      firstSubsequentTextRunIdx = ri
      break
    }
  }

  let runCounter = -1
  let placedNewValue = false

  const nextXml = paraXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
    runCounter++
    if (runCounter < colonRunIdx) return runXml

    if (runCounter === colonRunIdx) {
      const colonRunPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
        .map((m) => m[1] || '')
        .join('')
      const beforeAndColon = colonRunPlain.slice(0, colonLocalOffset + 1)
      const afterColonInSameRun = colonRunPlain.slice(colonLocalOffset + 1)
      const leadingSpace =
        afterColonInSameRun.startsWith(' ') || afterColonInSameRun.length === 0 ? ' ' : ''

      // Bila tanpa formatOverride atau colon run langsung menampung nilai tanpa run lanjutan
      const openRunTag = (runXml.match(/^<w:r(?:\s[^>]*)?>/) || ['<w:r>'])[0]
      const rPrMatch = runXml.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i)
      const origRPr = rPrMatch ? rPrMatch[0] : ''
      const nonTextPrefix = runXml
        .replace(/^<w:r(?:\s[^>]*)?>/, '')
        .replace(/<\/w:r>$/, '')
        .replace(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/i, '')
        .replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '')

      // Pisahkan run label+titik-dua dengan run nilai {nama} agar format label "Nama :" tidak berubah
      if (formatOverride) {
        const labelRun = `${openRunTag}${origRPr}${nonTextPrefix}<w:t xml:space="preserve">${beforeAndColon}${leadingSpace}</w:t></w:r>`
        if (firstSubsequentTextRunIdx >= 0 && afterColonInSameRun.trim().length === 0) {
          // Nilai ada di run berikutnya -> biarkan run berikutnya menampung {nama} beserta font-nya
          return labelRun
        }
        placedNewValue = true
        const valRPr = applyBoldAndCapsToRPr(origRPr || null, formatOverride, paraInherited)
        const valueRun = `<w:r>${valRPr}<w:t xml:space="preserve">${newText}</w:t></w:r>`
        return `${labelRun}${valueRun}`
      }

      placedNewValue = true
      return `${openRunTag}${origRPr}${nonTextPrefix}<w:t xml:space="preserve">${beforeAndColon}${leadingSpace}${newText}</w:t></w:r>`
    }

    // Run setelah colonRun
    if (!/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(runXml)) {
      return runXml
    }

    if (!placedNewValue && runCounter === firstSubsequentTextRunIdx) {
      placedNewValue = true
      let replacedInRun = false
      let nextRun = runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
        if (!replacedInRun) {
          replacedInRun = true
          return `<w:t xml:space="preserve">${newText}</w:t>`
        }
        return '<w:t></w:t>'
      })
      if (formatOverride) {
        nextRun = applyFormatToRunXml(nextRun, formatOverride, paraInherited)
      }
      return nextRun
    }

    return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '<w:t></w:t>')
  })

  return {
    xml: nextXml,
    oldValue: oldValueParts.join(' ').trim(),
    changed: placedNewValue,
  }
}

function syncExistingNamaPlaceholderInBlock(
  block: string,
  pejabatFormat: PejabatNameFormat,
  stylesMap: Map<string, StyleProps>
): { xml: string; foundNama: boolean; changed: boolean } {
  const plainBlock = stripXmlTags(block)
  if (!/\{\s*(?:nama|nama_tenaga_ahli|nama_personil)\s*\}/i.test(plainBlock)) {
    return { xml: block, foundNama: false, changed: false }
  }

  let changed = false
  const nextBlock = block.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g, (paraXml) => {
    const paraPlain = stripXmlTags(paraXml)
    if (!/\{\s*(?:nama|nama_tenaga_ahli|nama_personil)\s*\}/i.test(paraPlain)) {
      return paraXml
    }
    const paraInherited = getParagraphInheritedProps(paraXml, stylesMap)
    return paraXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
      const runPlain = stripXmlTags(runXml)
      if (!/\{\s*(?:nama|nama_tenaga_ahli|nama_personil)\s*\}/i.test(runPlain)) {
        return runXml
      }
      const eff = getRunEffectiveProps(runXml, paraInherited, stylesMap)
      if (eff.bold !== pejabatFormat.bold || eff.capsProp !== pejabatFormat.allCaps) {
        changed = true
        return applyFormatToRunXml(runXml, pejabatFormat, paraInherited)
      }
      return runXml
    })
  })

  return { xml: nextBlock, foundNama: true, changed }
}

/**
 * Mengonversi master CV (.docx) lama yang berisi nama/jabatan statis menjadi template reusable
 * dengan placeholder {nama} & {jabatan} khusus di blok Tenaga Ahli (setelah "menerangkan bahwa"),
 * serta menyelaraskan format KAPSLOK (<w:caps/>) & Bold (<w:b/>) {nama} mengikuti Nama Pejabat.
 */
export function autoTemplatizeCvDocx(docxBuffer: ArrayBuffer | Uint8Array): AutoTemplatizeResult {
  const inputBytes = docxBuffer instanceof Uint8Array ? docxBuffer : new Uint8Array(docxBuffer)
  const zip = new PizZip(inputBytes)
  const docFile = zip.file('word/document.xml')
  if (!docFile) {
    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: false,
      replacedNama: false,
      replacedJabatan: false,
      syncedNamaFormat: false,
      pejabatFormat: null,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: 'Berkas DOCX tidak memiliki word/document.xml.',
    }
  }

  const stylesXml = zip.file('word/styles.xml')?.asText() ?? ''
  const stylesMap = parseStylesBoldAndCaps(stylesXml)
  const originalXml = docFile.asText()
  const pejabatFormat = detectPejabatNameFormat(originalXml, stylesMap)

  const plainFull = stripXmlTags(originalXml)
  const hasNamaPh = /\{\s*(?:nama|nama_tenaga_ahli|nama_personil)\s*\}/i.test(plainFull)
  const hasJabatanPh = /\{\s*(?:jabatan|posisi|posisi_yang_diusulkan)\s*\}/i.test(plainFull)

  const blockRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g

  if (hasNamaPh && hasJabatanPh) {
    if (pejabatFormat) {
      let anchorPassedSync = false
      let rowsSync = 0
      let syncedAny = false
      const syncedXml = originalXml.replace(blockRe, (block) => {
        const plain = stripXmlTags(block)
        if (!plain) return block
        if (!anchorPassedSync) {
          if (ANCHOR_RE.test(plain)) anchorPassedSync = true
          return block
        }
        if (syncedAny || rowsSync > 12 || STOP_BLOCK_RE.test(plain)) return block
        rowsSync += 1
        const res = syncExistingNamaPlaceholderInBlock(block, pejabatFormat, stylesMap)
        if (res.foundNama && res.changed) {
          syncedAny = true
          return res.xml
        }
        return block
      })

      if (syncedAny) {
        zip.file('word/document.xml', syncedXml)
        normalizeZipTimestamps(zip)
        return {
          docxBytes: zip.generate({ type: 'uint8array' }),
          converted: true,
          alreadyHasPlaceholders: false,
          replacedNama: false,
          replacedJabatan: false,
          syncedNamaFormat: true,
          pejabatFormat,
          detectedOldNama: '',
          detectedOldJabatan: '',
        }
      }
    }

    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: true,
      replacedNama: false,
      replacedJabatan: false,
      syncedNamaFormat: false,
      pejabatFormat,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: 'Dokumen sudah memiliki placeholder {nama} & {jabatan}.',
    }
  }

  let anchorPassed = false
  let replacedNama = hasNamaPh
  let replacedJabatan = hasJabatanPh
  let syncedNamaFormat = false
  let detectedOldNama = ''
  let detectedOldJabatan = ''
  let rowsAfterAnchor = 0
  let horizNamaColIdx = -1
  let horizJabatanColIdx = -1

  const updatedXml = originalXml.replace(blockRe, (block) => {
    const plain = stripXmlTags(block)
    if (!plain) return block

    if (!anchorPassed) {
      if (ANCHOR_RE.test(plain)) {
        anchorPassed = true
      }
      return block
    }

    if (replacedNama && replacedJabatan && (!hasNamaPh || syncedNamaFormat)) return block
    if (rowsAfterAnchor > 10 || STOP_BLOCK_RE.test(plain)) return block
    rowsAfterAnchor += 1

    if (hasNamaPh && !syncedNamaFormat && pejabatFormat) {
      const syncRes = syncExistingNamaPlaceholderInBlock(block, pejabatFormat, stylesMap)
      if (syncRes.foundNama && syncRes.changed) {
        syncedNamaFormat = true
        block = syncRes.xml
      }
    }

    // Pola A: Baris Tabel <w:tr> dengan >= 2 sel <w:tc>
    if (block.startsWith('<w:tr')) {
      const cellMatches = [...block.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)]
      if (cellMatches.length >= 2) {
        const cellTexts = cellMatches.map((m) => stripXmlTags(m[0]).replace(/[:：]+$/, '').trim())

        // Pola A1: Baris data dari tabel header horizontal (No. | Nama | ... | Posisi/Jabatan)
        if (horizNamaColIdx >= 0 || horizJabatanColIdx >= 0) {
          let nextRow = block
          if (!replacedNama && horizNamaColIdx >= 0 && horizNamaColIdx < cellMatches.length) {
            const cellXml = cellMatches[horizNamaColIdx]![0]
            const rawVal = stripXmlTags(cellXml).trim()
            replacedNama = true
            detectedOldNama = rawVal || '(kosong)'
            nextRow = nextRow.replace(
              cellXml,
              replaceTextRunsInContainer(cellXml, '{nama}', pejabatFormat, stylesMap)
            )
          }
          if (!replacedJabatan && horizJabatanColIdx >= 0 && horizJabatanColIdx < cellMatches.length) {
            const cellXml = cellMatches[horizJabatanColIdx]![0]
            const rawVal = stripXmlTags(cellXml).trim()
            replacedJabatan = true
            detectedOldJabatan = rawVal || '(kosong)'
            nextRow = nextRow.replace(cellXml, replaceTextRunsInContainer(cellXml, '{jabatan}'))
          }
          horizNamaColIdx = -1
          horizJabatanColIdx = -1
          return nextRow
        }

        // Deteksi baris header tabel horizontal (misal: No. | Nama | NIK | Posisi / Jabatan)
        if (cellMatches.length >= 3) {
          const foundNamaIdx = cellTexts.findIndex((t) => NAMA_LABEL_RE.test(t))
          const foundJabIdx = cellTexts.findIndex((t) => JABATAN_LABEL_RE.test(t))
          if (foundNamaIdx >= 0 && foundJabIdx >= 0 && foundNamaIdx !== foundJabIdx) {
            horizNamaColIdx = foundNamaIdx
            horizJabatanColIdx = foundJabIdx
            return block
          }
        }

        // Pola A2: Baris vertikal (Label | : | Nilai) atau (No./kosong | Label | : | Nilai)
        const rowInfo = getRowLabelAndValueCell(block)
        if (rowInfo) {
          const rawVal = stripXmlTags(rowInfo.valueCellXml).replace(/^[:：\s]+/, '').trim()

          if (!replacedNama && NAMA_LABEL_RE.test(rowInfo.labelText)) {
            replacedNama = true
            detectedOldNama = rawVal || '(kosong)'
            const newCell = rowInfo.startsWithColon
              ? replaceValueAfterColonInParagraph(
                  rowInfo.valueCellXml,
                  '{nama}',
                  pejabatFormat,
                  stylesMap
                ).xml
              : replaceTextRunsInContainer(
                  rowInfo.valueCellXml,
                  '{nama}',
                  pejabatFormat,
                  stylesMap
                )
            return block.replace(rowInfo.valueCellXml, newCell)
          }

          if (!replacedJabatan && JABATAN_LABEL_RE.test(rowInfo.labelText)) {
            replacedJabatan = true
            detectedOldJabatan = rawVal || '(kosong)'
            const newCell = rowInfo.startsWithColon
              ? replaceValueAfterColonInParagraph(rowInfo.valueCellXml, '{jabatan}').xml
              : replaceTextRunsInContainer(rowInfo.valueCellXml, '{jabatan}')
            return block.replace(rowInfo.valueCellXml, newCell)
          }
        }
      }
      return block
    }

    // Pola B: Paragraf <w:p> "Label : Nilai" (termasuk jika Nilai masih kosong)
    const colonIdx = plain.indexOf(':')
    if (colonIdx > 0) {
      const labelText = plain.slice(0, colonIdx).trim()
      const valText = plain.slice(colonIdx + 1).trim()
      if (!replacedNama && NAMA_LABEL_RE.test(labelText)) {
        const res = replaceValueAfterColonInParagraph(block, '{nama}', pejabatFormat, stylesMap)
        if (res.changed) {
          replacedNama = true
          detectedOldNama = res.oldValue || valText || '(kosong)'
          return res.xml
        }
      }
      if (!replacedJabatan && JABATAN_LABEL_RE.test(labelText)) {
        const res = replaceValueAfterColonInParagraph(block, '{jabatan}')
        if (res.changed) {
          replacedJabatan = true
          detectedOldJabatan = res.oldValue || valText || '(kosong)'
          return res.xml
        }
      }
    }

    return block
  })

  const actuallyReplacedNama = replacedNama && !hasNamaPh
  const actuallyReplacedJabatan = replacedJabatan && !hasJabatanPh
  if (!actuallyReplacedNama && !actuallyReplacedJabatan && !syncedNamaFormat) {
    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: false,
      replacedNama: false,
      replacedJabatan: false,
      syncedNamaFormat: false,
      pejabatFormat,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: anchorPassed
        ? 'Tidak ditemukan baris Nama/Jabatan Tenaga Ahli setelah jangkar "menerangkan bahwa".'
        : 'Tidak ditemukan frasa jangkar "menerangkan bahwa" — perlu cek manual.',
    }
  }

  zip.file('word/document.xml', updatedXml)
  normalizeZipTimestamps(zip)
  const outBytes = zip.generate({ type: 'uint8array' })

  return {
    docxBytes: outBytes,
    converted: true,
    alreadyHasPlaceholders: false,
    replacedNama: actuallyReplacedNama,
    replacedJabatan: actuallyReplacedJabatan,
    syncedNamaFormat: Boolean(pejabatFormat && (actuallyReplacedNama || syncedNamaFormat)),
    pejabatFormat,
    detectedOldNama,
    detectedOldJabatan,
  }
}
