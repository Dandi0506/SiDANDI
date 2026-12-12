// Engine murni OOXML untuk membaca dan mengubah Nomor Surat CV (.docx) tanpa placeholder
// dan tanpa menghapus nomor surat yang sudah ada bila input dikosongkan.
// Mendukung kop tabel bersarang, kolom tanggal di kanan, soft line break (<w:br/>),
// pemisah <w:tab/>, dan TextBox (<w:txbxContent>), khusus sebelum penanda isi surat.
import PizZip from 'pizzip'

export interface CvNomorSuratInfo {
  found: boolean
  nomorSurat: string
  xmlPath: string
  hasPlaceholder: boolean
}

export interface CvNomorSuratPatchResult {
  changed: boolean
  found: boolean
  oldNomorSurat: string
  newNomorSurat: string
  xmlPath: string
}

const BODY_STOP_RE =
  /(?:yang\s+bertanda\s+tangan|menerangk?an(?:\s+dengan)?(?:\s+(?:sebenarnya|sesungguhnya|ini))*\s+bahwa|bahwa\s+yang\s+bersangkutan|berdasarkan\s+(?:surat|kontrak|spmk|spk|perjanjian)|demikian\s+surat)/i

const NOMOR_ROW_LABEL_RE =
  /^(?:(?:nomor|no)\s*\.?(?:\s+(?:surat|ref(?:erensi)?|reg(?:ister)?))?|ref\.?\s*no\.?)$/i
const HORIZONTAL_HEADER_COL_RE = /^(?:nama|jabatan|posisi|uraian|nik)$/i

const COLON_LABEL_INLINE_RE =
  /(?:^|\s)((?:(?:nomor|no)\s*\.?(?:\s+(?:surat|ref(?:erensi)?|reg(?:ister)?))?|ref\.?\s*no\.?)\s*[:：])/i
const PRECEDED_NON_NOMOR_RE =
  /\b(?:kontrak|spmk|spk|perjanjian|ktp|nik|skk|hp|telp|telepon|rekening|npwp|identitas|pekerjaan|paket)\s*$/i

const NO_COLON_LINE_RE =
  /^((?:(?:nomor|no)\s*\.?(?:\s+(?:surat|ref(?:erensi)?|reg(?:ister)?))?)\s+)([^\t\r\n]+?)(?:\t.*)?$/i
const EXCLUDED_NO_COLON_START_RE =
  /^(?:kontrak|spmk|spk|perjanjian|ktp|nik|skk|hp|telp|telepon|rekening|npwp|urut|paket|halaman)\b/i
const HAS_NOMOR_TOKEN_CHAR_RE = /[\d/.-]/
const NOMOR_PLACEHOLDER_RE = /\{\s*(?:nomor|nomor_surat|no_surat)\s*\}/i

function escapeXmlText(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function stripXmlTags(xml: string): string {
  return decodeXmlEntities(
    xml
      .replace(/<w:tab[^>]*\/>/g, ' ')
      .replace(/<w:br[^>]*\/>/g, ' ')
      .replace(/<w:cr[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function stripDrawingWrappers(xml: string): string {
  return xml
    .replace(/<w:drawing\b[\s\S]*?<\/w:drawing>/g, '')
    .replace(/<w:pict\b[\s\S]*?<\/w:pict>/g, '')
}

function getTargetXmlPaths(zip: PizZip): string[] {
  const allNames = Object.keys(zip.files)
  const out: string[] = []
  if (allNames.includes('word/document.xml')) {
    out.push('word/document.xml')
  }
  const headers = allNames
    .filter((n) => /^word\/header\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = Number.parseInt(a.replace(/\D+/g, ''), 10) || 0
      const nb = Number.parseInt(b.replace(/\D+/g, ''), 10) || 0
      return na - nb
    })
  out.push(...headers)
  return out
}

interface XmlSpan {
  tag: 'w:tr' | 'w:p' | 'w:tc'
  start: number
  end: number
  xml: string
}

/**
 * Mengekstrak elemen <w:tr> / <w:p> terluar secara berurutan dengan penghitungan kedalaman tag
 * sehingga paragraf bersarang (di dalam tabel atau textbox) tidak mematahkan batas blok.
 */
function extractTopLevelBlocks(xml: string): XmlSpan[] {
  const spans: XmlSpan[] = []
  let pos = 0

  while (pos < xml.length) {
    const nextTr = xml.indexOf('<w:tr', pos)
    const nextP = xml.indexOf('<w:p', pos)

    const candidates: Array<{ tag: 'w:tr' | 'w:p'; idx: number }> = []
    if (nextTr >= 0) candidates.push({ tag: 'w:tr', idx: nextTr })
    if (nextP >= 0) candidates.push({ tag: 'w:p', idx: nextP })
    if (candidates.length === 0) break

    candidates.sort((a, b) => a.idx - b.idx)
    const picked = candidates[0]!
    const openEndOffset = picked.idx + 1 + picked.tag.length
    const afterChar = xml[openEndOffset]
    if (afterChar !== '>' && afterChar !== '/' && !/\s/.test(afterChar || '')) {
      pos = openEndOffset
      continue
    }

    const openEnd = xml.indexOf('>', picked.idx)
    if (openEnd < 0) break
    if (xml[openEnd - 1] === '/') {
      spans.push({
        tag: picked.tag,
        start: picked.idx,
        end: openEnd + 1,
        xml: xml.slice(picked.idx, openEnd + 1),
      })
      pos = openEnd + 1
      continue
    }

    const closeTag = `</${picked.tag}>`
    const openPrefix = `<${picked.tag}`
    let depth = 1
    let scan = openEnd + 1

    while (depth > 0 && scan < xml.length) {
      const no = xml.indexOf(openPrefix, scan)
      const nc = xml.indexOf(closeTag, scan)
      if (nc < 0) {
        scan = xml.length
        break
      }
      if (no >= 0 && no < nc) {
        const ch = xml[no + openPrefix.length]
        if (ch === '>' || ch === '/' || /\s/.test(ch || '')) {
          const innerOpenEnd = xml.indexOf('>', no)
          if (innerOpenEnd >= 0) {
            if (xml[innerOpenEnd - 1] !== '/') {
              depth += 1
            }
            scan = innerOpenEnd + 1
            continue
          }
        }
        scan = no + openPrefix.length
        continue
      }
      depth -= 1
      scan = nc + closeTag.length
    }

    spans.push({
      tag: picked.tag,
      start: picked.idx,
      end: scan,
      xml: xml.slice(picked.idx, scan),
    })
    pos = scan
  }

  return spans
}

function extractOutermostTag(xml: string, tag: 'w:tc'): XmlSpan[] {
  const spans: XmlSpan[] = []
  const openPrefix = `<${tag}`
  const closeTag = `</${tag}>`
  let pos = 0

  while (pos < xml.length) {
    const idx = xml.indexOf(openPrefix, pos)
    if (idx < 0) break
    const afterChar = xml[idx + openPrefix.length]
    if (afterChar !== '>' && afterChar !== '/' && !/\s/.test(afterChar || '')) {
      pos = idx + openPrefix.length
      continue
    }
    const openEnd = xml.indexOf('>', idx)
    if (openEnd < 0) break
    if (xml[openEnd - 1] === '/') {
      pos = openEnd + 1
      continue
    }
    let depth = 1
    let scan = openEnd + 1
    while (depth > 0 && scan < xml.length) {
      const no = xml.indexOf(openPrefix, scan)
      const nc = xml.indexOf(closeTag, scan)
      if (nc < 0) {
        scan = xml.length
        break
      }
      if (no >= 0 && no < nc) {
        const ch = xml[no + openPrefix.length]
        if (ch === '>' || ch === '/' || /\s/.test(ch || '')) {
          depth += 1
        }
        scan = no + openPrefix.length
        continue
      }
      depth -= 1
      scan = nc + closeTag.length
    }
    spans.push({ tag, start: idx, end: scan, xml: xml.slice(idx, scan) })
    pos = scan
  }
  return spans
}

interface LeafParaToken {
  kind: 't' | 'tab' | 'br'
  start: number
  end: number
  text: string
  fullTag: string
}

interface LeafParaMatch {
  oldValue: string
  valStartInLine: number
  valEndInLine: number
  lineTokens: LeafParaToken[]
}

function collectLeafParaTokens(leafParaXml: string): LeafParaToken[] {
  // Mask out <w:drawing> dan <w:pict> agar textbox/shape di dalam paragraf tidak bercampur
  const excludedRanges: Array<{ start: number; end: number }> = []
  for (const wrapperRe of [
    /<w:drawing\b[\s\S]*?<\/w:drawing>/g,
    /<w:pict\b[\s\S]*?<\/w:pict>/g,
  ]) {
    let m: RegExpExecArray | null
    while ((m = wrapperRe.exec(leafParaXml)) !== null) {
      excludedRanges.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  const inExcluded = (pos: number) =>
    excludedRanges.some((r) => pos >= r.start && pos < r.end)

  const tokens: LeafParaToken[] = []
  const tokenRe =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g
  let tm: RegExpExecArray | null
  while ((tm = tokenRe.exec(leafParaXml)) !== null) {
    if (inExcluded(tm.index)) continue
    const full = tm[0]
    if (full.startsWith('<w:t') && !full.startsWith('<w:tab')) {
      tokens.push({
        kind: 't',
        start: tm.index,
        end: tm.index + full.length,
        text: decodeXmlEntities(tm[1] || ''),
        fullTag: full,
      })
    } else if (full.startsWith('<w:tab')) {
      tokens.push({
        kind: 'tab',
        start: tm.index,
        end: tm.index + full.length,
        text: '\t',
        fullTag: full,
      })
    } else {
      tokens.push({
        kind: 'br',
        start: tm.index,
        end: tm.index + full.length,
        text: '\n',
        fullTag: full,
      })
    }
  }
  return tokens
}

function matchNomorInLeafParagraph(leafParaXml: string): LeafParaMatch | null {
  const tokens = collectLeafParaTokens(leafParaXml)
  if (tokens.length === 0) return null

  const lines: LeafParaToken[][] = [[]]
  for (const tok of tokens) {
    if (tok.kind === 'br') {
      lines.push([])
    } else {
      lines[lines.length - 1]!.push(tok)
    }
  }

  for (const lineTokens of lines) {
    if (lineTokens.length === 0) continue
    const lineStr = lineTokens.map((t) => t.text).join('')
    if (!lineStr.trim()) continue

    // Cek pola dengan titik dua (termasuk setelah judul di baris yang sama atau setelah tab)
    const colonMatch = lineStr.match(COLON_LABEL_INLINE_RE)
    if (colonMatch && typeof colonMatch.index === 'number') {
      const prefixOffset = colonMatch[0].length - colonMatch[1]!.length
      const labelStart = colonMatch.index + prefixOffset
      const beforeLabel = lineStr.slice(0, labelStart)
      if (!PRECEDED_NON_NOMOR_RE.test(beforeLabel)) {
        const afterColonIdx = labelStart + colonMatch[1]!.length
        let valStart = afterColonIdx
        while (valStart < lineStr.length && (lineStr[valStart] === ' ' || lineStr[valStart] === '\t')) {
          valStart += 1
        }
        const nextTabIdx = lineStr.indexOf('\t', valStart)
        let valEnd = nextTabIdx >= 0 ? nextTabIdx : lineStr.length
        while (valEnd > valStart && lineStr[valEnd - 1] === ' ') {
          valEnd -= 1
        }
        const value = lineStr.slice(valStart, valEnd).trim()
        if (value) {
          return {
            oldValue: value,
            valStartInLine: valStart,
            valEndInLine: valEnd,
            lineTokens,
          }
        }
      }
    }

    // Cek pola tanpa titik dua di awal baris, misal "Nomor 800/042/DISPUTR/2024"
    let leadingWs = 0
    while (
      leadingWs < lineStr.length &&
      (lineStr[leadingWs] === ' ' || lineStr[leadingWs] === '\t')
    ) {
      leadingWs += 1
    }
    const trimmedLine = lineStr.slice(leadingWs)
    const noColonMatch = trimmedLine.match(NO_COLON_LINE_RE)
    if (noColonMatch) {
      const valStart = leadingWs + (noColonMatch[1]?.length || 0)
      const nextTabIdx = lineStr.indexOf('\t', valStart)
      let valEnd = nextTabIdx >= 0 ? nextTabIdx : lineStr.length
      while (valEnd > valStart && lineStr[valEnd - 1] === ' ') {
        valEnd -= 1
      }
      const value = lineStr.slice(valStart, valEnd).trim()
      if (
        value &&
        !EXCLUDED_NO_COLON_START_RE.test(value) &&
        HAS_NOMOR_TOKEN_CHAR_RE.test(value)
      ) {
        return {
          oldValue: value,
          valStartInLine: valStart,
          valEndInLine: valEnd,
          lineTokens,
        }
      }
    }
  }

  return null
}

function patchLeafParagraphWithMatch(
  leafParaXml: string,
  match: LeafParaMatch,
  escapedValue: string
): string {
  // Hitung batas karakter setiap token pada baris terkait, lalu ganti HANYA irisan [valStartInLine, valEndInLine)
  const replacements: Array<{ start: number; end: number; nextTag: string }> = []
  let cursor = 0
  let insertedNewValue = false

  for (const tok of match.lineTokens) {
    const tokStart = cursor
    const tokEnd = cursor + tok.text.length
    cursor = tokEnd

    if (tok.kind !== 't') continue
    if (tokEnd <= match.valStartInLine || tokStart >= match.valEndInLine) {
      continue
    }

    const keepPrefixLen = Math.max(0, match.valStartInLine - tokStart)
    const keepSuffixFrom = Math.max(keepPrefixLen, Math.min(tok.text.length, match.valEndInLine - tokStart))
    const prefixRaw = tok.text.slice(0, keepPrefixLen)
    const suffixRaw = tok.text.slice(keepSuffixFrom)

    const openTagMatch = tok.fullTag.match(/^<w:t(?:\s[^>]*)?>/)
    const openTag = openTagMatch ? openTagMatch[0] : '<w:t>'

    if (!insertedNewValue) {
      insertedNewValue = true
      const nextText = `${escapeXmlText(prefixRaw)}${escapedValue}${escapeXmlText(suffixRaw)}`
      replacements.push({
        start: tok.start,
        end: tok.end,
        nextTag: `<w:t xml:space="preserve">${nextText}</w:t>`,
      })
    } else {
      const nextText = `${escapeXmlText(prefixRaw)}${escapeXmlText(suffixRaw)}`
      replacements.push({
        start: tok.start,
        end: tok.end,
        nextTag: nextText ? `${openTag}${nextText}</w:t>` : '<w:t></w:t>',
      })
    }
  }

  if (!insertedNewValue || replacements.length === 0) return leafParaXml

  let out = leafParaXml
  for (let i = replacements.length - 1; i >= 0; i--) {
    const rep = replacements[i]!
    out = `${out.slice(0, rep.start)}${rep.nextTag}${out.slice(rep.end)}`
  }
  return out
}

function resolveTableRowNomorCell(rowXml: string): {
  valueCellXml: string
  startsWithColon: boolean
  value: string
} | null {
  const cellSpans = extractOutermostTag(rowXml, 'w:tc')
  if (cellSpans.length < 2) return null

  const cellTexts = cellSpans.map((c) => stripXmlTags(stripDrawingWrappers(c.xml)).replace(/[:：]+$/, '').trim())
  if (cellTexts.some((t) => HORIZONTAL_HEADER_COL_RE.test(t))) return null

  let labelIdx = 0
  if (cellTexts[0] === '' && cellSpans.length >= 3) {
    labelIdx = 1
  }
  const labelText = cellTexts[labelIdx] || ''
  if (!NOMOR_ROW_LABEL_RE.test(labelText)) return null

  const colonCellIdx = cellTexts.findIndex((t, idx) => {
    if (idx <= labelIdx || t !== '') return false
    const raw = stripXmlTags(stripDrawingWrappers(cellSpans[idx]!.xml))
    return raw === ':' || raw === '：'
  })
  // Pilih sel tepat setelah ":" atau tepat di kanan labelIdx (bukan sel tanggal di pojok kanan)
  const valueCellIdx =
    colonCellIdx >= 0 && colonCellIdx + 1 < cellSpans.length
      ? colonCellIdx + 1
      : labelIdx + 1
  if (valueCellIdx <= labelIdx || valueCellIdx >= cellSpans.length) return null

  const valueCellXml = cellSpans[valueCellIdx]!.xml
  const rawCellText = stripXmlTags(stripDrawingWrappers(valueCellXml))
  const startsWithColon =
    colonCellIdx < 0 && /^[:：]/.test(rawCellText.trim())
  const value = startsWithColon
    ? rawCellText.replace(/^[\s:：]+/, '').trim()
    : rawCellText.trim()

  return { valueCellXml, startsWithColon, value }
}

interface NomorMatchLocation {
  xmlPath: string
  blockXml: string
  kind: 'cell' | 'leaf_para'
  oldValue: string
  inTextBox: boolean
  valueCellXml?: string
  startsWithColon?: boolean
  leafMatch?: LeafParaMatch
}

interface ScanState {
  seenBlocks: number
  stopped: boolean
  isMainDoc: boolean
}

function scanContainerBlocks(
  containerXml: string,
  xmlPath: string,
  state: ScanState,
  inTextBox: boolean
): NomorMatchLocation | null {
  const blocks = extractTopLevelBlocks(containerXml)

  for (const span of blocks) {
    if (state.stopped) break
    const block = span.xml
    const plainVisible = stripXmlTags(stripDrawingWrappers(block))
    if (plainVisible) {
      state.seenBlocks += 1
      if (state.isMainDoc && !inTextBox) {
        if (BODY_STOP_RE.test(plainVisible) || state.seenBlocks > 55) {
          state.stopped = true
          break
        }
      }
    }

    if (span.tag === 'w:tr') {
      const rowInfo = resolveTableRowNomorCell(block)
      if (rowInfo && rowInfo.value) {
        return {
          xmlPath,
          blockXml: block,
          kind: 'cell',
          oldValue: rowInfo.value,
          inTextBox,
          valueCellXml: rowInfo.valueCellXml,
          startsWithColon: rowInfo.startsWithColon,
        }
      }

      // Rekursi ke paragraf di dalam sel tabel kop / layout
      const cells = extractOutermostTag(block, 'w:tc')
      for (const cell of cells) {
        const innerStart = cell.xml.indexOf('>') + 1
        const innerEnd = cell.xml.lastIndexOf('</w:tc>')
        if (innerEnd <= innerStart) continue
        const foundInCell = scanContainerBlocks(
          cell.xml.slice(innerStart, innerEnd),
          xmlPath,
          state,
          inTextBox
        )
        if (foundInCell) return foundInCell
        if (state.stopped) break
      }
      continue
    }

    // Cek TextBox (<w:txbxContent>) yang tertanam di dalam <w:p> (mis. kop mengambang)
    const txbxRe = /<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g
    let tm: RegExpExecArray | null
    while ((tm = txbxRe.exec(block)) !== null) {
      const foundInBox = scanContainerBlocks(
        tm[1] || '',
        xmlPath,
        { seenBlocks: 0, stopped: false, isMainDoc: false },
        true
      )
      if (foundInBox) return foundInBox
    }

    // Cek paragraf daun itu sendiri
    const leafMatch = matchNomorInLeafParagraph(block)
    if (leafMatch) {
      return {
        xmlPath,
        blockXml: block,
        kind: 'leaf_para',
        oldValue: leafMatch.oldValue,
        inTextBox,
        leafMatch,
      }
    }
  }

  return null
}

function findNomorInZip(zip: PizZip): NomorMatchLocation | null {
  const paths = getTargetXmlPaths(zip)
  for (const xmlPath of paths) {
    const file = zip.file(xmlPath)
    if (!file) continue
    const loc = scanContainerBlocks(
      file.asText(),
      xmlPath,
      { seenBlocks: 0, stopped: false, isMainDoc: xmlPath === 'word/document.xml' },
      false
    )
    if (loc) return loc
  }
  return null
}

function replaceTextRunsKeepingStyle(containerXml: string, escapedValue: string): string {
  let replaced = false
  return containerXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
    const hasT = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(runXml)
    if (!hasT) return runXml
    const plain = stripXmlTags(runXml)
    return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
      if (!replaced && plain.length > 0) {
        replaced = true
        return `<w:t xml:space="preserve">${escapedValue}</w:t>`
      }
      if (!replaced) {
        replaced = true
        return `<w:t xml:space="preserve">${escapedValue}</w:t>`
      }
      return '<w:t></w:t>'
    })
  })
}

function replaceValueAfterColonInCell(cellXml: string, escapedValue: string): string {
  const paras = extractTopLevelBlocks(cellXml).filter((s) => s.tag === 'w:p')
  for (const p of paras) {
    const tokens = collectLeafParaTokens(p.xml)
    const lineStr = tokens.map((t) => t.text).join('')
    const cIdx = lineStr.search(/[:：]/)
    if (cIdx >= 0) {
      let valStart = cIdx + 1
      while (valStart < lineStr.length && (lineStr[valStart] === ' ' || lineStr[valStart] === '\t')) {
        valStart += 1
      }
      let valEnd = lineStr.length
      while (valEnd > valStart && lineStr[valEnd - 1] === ' ') {
        valEnd -= 1
      }
      const nextPara = patchLeafParagraphWithMatch(
        p.xml,
        {
          oldValue: lineStr.slice(valStart, valEnd).trim(),
          valStartInLine: valStart,
          valEndInLine: valEnd,
          lineTokens: tokens,
        },
        escapedValue
      )
      return cellXml.replace(p.xml, nextPara)
    }
  }
  return replaceTextRunsKeepingStyle(cellXml, escapedValue)
}

export function extractCvNomorSuratFromZip(zip: PizZip): CvNomorSuratInfo {
  const loc = findNomorInZip(zip)
  if (!loc) {
    return {
      found: false,
      nomorSurat: '',
      xmlPath: '',
      hasPlaceholder: false,
    }
  }
  return {
    found: true,
    nomorSurat: loc.oldValue,
    xmlPath: loc.xmlPath,
    hasPlaceholder: NOMOR_PLACEHOLDER_RE.test(loc.oldValue),
  }
}

export function extractCvNomorSurat(docxBytes: ArrayBuffer | Uint8Array): CvNomorSuratInfo {
  try {
    const bytes = docxBytes instanceof Uint8Array ? docxBytes : new Uint8Array(docxBytes)
    const zip = new PizZip(bytes)
    return extractCvNomorSuratFromZip(zip)
  } catch {
    return {
      found: false,
      nomorSurat: '',
      xmlPath: '',
      hasPlaceholder: false,
    }
  }
}

/**
 * Mengubah Nomor Surat CV langsung di dalam objek PizZip secara aman & non-destruktif:
 * jika `newNomorSurat` kosong/hanya spasi, dokumen TIDAK diubah sama sekali.
 */
export function patchCvNomorSuratInZip(zip: PizZip, newNomorSurat: string): CvNomorSuratPatchResult {
  const cleanNext = String(newNomorSurat || '').trim()
  if (!cleanNext) {
    return {
      changed: false,
      found: false,
      oldNomorSurat: '',
      newNomorSurat: '',
      xmlPath: '',
    }
  }

  const loc = findNomorInZip(zip)
  if (!loc) {
    return {
      changed: false,
      found: false,
      oldNomorSurat: '',
      newNomorSurat: cleanNext,
      xmlPath: '',
    }
  }

  if (NOMOR_PLACEHOLDER_RE.test(loc.oldValue) || loc.oldValue === cleanNext) {
    return {
      changed: false,
      found: true,
      oldNomorSurat: loc.oldValue,
      newNomorSurat: cleanNext,
      xmlPath: loc.xmlPath,
    }
  }

  const file = zip.file(loc.xmlPath)
  if (!file) {
    return {
      changed: false,
      found: false,
      oldNomorSurat: loc.oldValue,
      newNomorSurat: cleanNext,
      xmlPath: loc.xmlPath,
    }
  }

  const escapedNext = escapeXmlText(cleanNext)
  let nextBlock = loc.blockXml

  if (loc.kind === 'cell' && loc.valueCellXml) {
    const nextCell = loc.startsWithColon
      ? replaceValueAfterColonInCell(loc.valueCellXml, escapedNext)
      : replaceTextRunsKeepingStyle(loc.valueCellXml, escapedNext)
    nextBlock = loc.blockXml.replace(loc.valueCellXml, nextCell)
  } else if (loc.kind === 'leaf_para' && loc.leafMatch) {
    nextBlock = patchLeafParagraphWithMatch(loc.blockXml, loc.leafMatch, escapedNext)
  }

  if (nextBlock === loc.blockXml) {
    return {
      changed: false,
      found: true,
      oldNomorSurat: loc.oldValue,
      newNomorSurat: cleanNext,
      xmlPath: loc.xmlPath,
    }
  }

  let updatedXml = file.asText().split(loc.blockXml).join(nextBlock)

  // Jika temuan berasal dari TextBox (<mc:AlternateContent> Choice/Fallback), sinkronkan seluruh salinan textbox bernilai sama
  if (loc.inTextBox) {
    updatedXml = updatedXml.replace(/<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g, (boxXml, inner: string) => {
      const altLoc = scanContainerBlocks(
        inner,
        loc.xmlPath,
        { seenBlocks: 0, stopped: false, isMainDoc: false },
        true
      )
      if (!altLoc || altLoc.oldValue !== loc.oldValue) return boxXml
      if (altLoc.kind === 'leaf_para' && altLoc.leafMatch) {
        const patchedP = patchLeafParagraphWithMatch(altLoc.blockXml, altLoc.leafMatch, escapedNext)
        return boxXml.split(altLoc.blockXml).join(patchedP)
      }
      if (altLoc.kind === 'cell' && altLoc.valueCellXml) {
        const patchedCell = altLoc.startsWithColon
          ? replaceValueAfterColonInCell(altLoc.valueCellXml, escapedNext)
          : replaceTextRunsKeepingStyle(altLoc.valueCellXml, escapedNext)
        const patchedRow = altLoc.blockXml.split(altLoc.valueCellXml).join(patchedCell)
        return boxXml.split(altLoc.blockXml).join(patchedRow)
      }
      return boxXml
    })
  }

  zip.file(loc.xmlPath, updatedXml)
  return {
    changed: true,
    found: true,
    oldNomorSurat: loc.oldValue,
    newNomorSurat: cleanNext,
    xmlPath: loc.xmlPath,
  }
}

export function patchCvNomorSuratInDocxBytes(
  docxBytes: ArrayBuffer | Uint8Array,
  newNomorSurat: string
): { docxBytes: Uint8Array; result: CvNomorSuratPatchResult } {
  const input = docxBytes instanceof Uint8Array ? docxBytes : new Uint8Array(docxBytes)
  const zip = new PizZip(input)
  const result = patchCvNomorSuratInZip(zip, newNomorSurat)
  if (!result.changed) {
    return { docxBytes: input, result }
  }
  const fixedDate = new Date(2020, 0, 1, 0, 0, 0, 0)
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name] as PizZip.ZipObject & {
      date?: Date
      options?: { date?: Date }
    }
    if (!entry) continue
    entry.date = fixedDate
    if (entry.options && typeof entry.options === 'object') {
      entry.options.date = fixedDate
    }
  }
  return { docxBytes: zip.generate({ type: 'uint8array' }), result }
}
