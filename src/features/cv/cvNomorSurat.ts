// Engine murni OOXML untuk membaca dan mengubah Nomor Surat CV (.docx) tanpa placeholder
// dan tanpa menghapus nomor surat yang sudah ada bila input dikosongkan.
// Hanya memindai bagian kop/header surat sebelum penanda isi ("yang bertanda tangan", "menerangkan bahwa", "berdasarkan").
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
  /(?:yang\s+bertanda\s+tangan|menerangk?an(?:\s+dengan)?(?:\s+(?:sebenarnya|sesungguhnya|ini))*\s+bahwa|bahwa\s+yang\s+bersangkutan|berdasarkan\s+(?:surat|kontrak|spmk|spk|perjanjian)|nama\s+pekerjaan|nama\s+paket|demikian\s+surat)/i

const NOMOR_ROW_LABEL_RE = /^(?:nomor|no\.?)(?:\s+surat)?$/i
const HORIZONTAL_HEADER_COL_RE = /^(?:nama|jabatan|posisi|uraian|nik)$/i
const PARA_COLON_NOMOR_RE = /^(?:nomor|no\.?)(?:\s+surat)?\s*[:：]\s*(.*)$/i
const PARA_NO_COLON_NOMOR_RE = /^((?:nomor|no\.?)(?:\s+surat)?\s+)([0-9A-Za-z].*)$/i
const EXCLUDED_NO_COLON_START_RE =
  /^(?:kontrak|spmk|spk|perjanjian|ktp|nik|skk|hp|telp|telepon|rekening|npwp|urut|paket|halaman)\b/i
const HAS_NOMOR_TOKEN_CHAR_RE = /[\d/.]/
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
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim()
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

function resolveTableRowNomorCell(rowXml: string): {
  valueCellXml: string
  startsWithColon: boolean
  value: string
} | null {
  const cellMatches = [...rowXml.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)]
  if (cellMatches.length < 2) return null

  const cellTexts = cellMatches.map((m) => stripXmlTags(m[0]).replace(/[:：]+$/, '').trim())
  // Abaikan baris header tabel horizontal seperti "No. | Nama | Jabatan"
  if (cellTexts.some((t) => HORIZONTAL_HEADER_COL_RE.test(t))) return null

  let labelIdx = 0
  if (cellTexts[0] === '' && cellMatches.length >= 3) {
    labelIdx = 1
  }
  const labelText = cellTexts[labelIdx] || ''
  if (!NOMOR_ROW_LABEL_RE.test(labelText)) return null

  const colonCellIdx = cellTexts.findIndex((t, idx) => {
    if (idx <= labelIdx || t !== '') return false
    const raw = stripXmlTags(cellMatches[idx]![0])
    return raw === ':' || raw === '：'
  })
  const valueCellIdx =
    colonCellIdx >= 0 && colonCellIdx + 1 < cellMatches.length
      ? colonCellIdx + 1
      : cellMatches.length - 1
  if (valueCellIdx <= labelIdx) return null

  const valueCellXml = cellMatches[valueCellIdx]![0]
  const rawCellText = stripXmlTags(valueCellXml)
  const startsWithColon =
    valueCellIdx === labelIdx + 1 && /^[:：]/.test(rawCellText.trim())
  const value = startsWithColon
    ? rawCellText.replace(/^[\s:：]+/, '').trim()
    : rawCellText.trim()

  return { valueCellXml, startsWithColon, value }
}

interface NomorMatchLocation {
  xmlPath: string
  blockXml: string
  kind: 'cell' | 'para_colon' | 'para_no_colon'
  oldValue: string
  valueCellXml?: string
  startsWithColon?: boolean
  noColonPrefixLen?: number
}

function findNomorInXml(xml: string, xmlPath: string): NomorMatchLocation | null {
  const blockRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  const isMainDoc = xmlPath === 'word/document.xml'
  let seenBlocks = 0

  let match: RegExpExecArray | null
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[0]
    const plain = stripXmlTags(block)
    if (!plain) continue
    seenBlocks += 1

    if (isMainDoc) {
      if (BODY_STOP_RE.test(plain) || seenBlocks > 45) break
    }

    if (block.startsWith('<w:tr')) {
      const rowInfo = resolveTableRowNomorCell(block)
      if (rowInfo && rowInfo.value) {
        return {
          xmlPath,
          blockXml: block,
          kind: 'cell',
          oldValue: rowInfo.value,
          valueCellXml: rowInfo.valueCellXml,
          startsWithColon: rowInfo.startsWithColon,
        }
      }
      continue
    }

    const colonMatch = plain.match(PARA_COLON_NOMOR_RE)
    if (colonMatch) {
      const value = (colonMatch[1] || '').trim()
      if (value) {
        return {
          xmlPath,
          blockXml: block,
          kind: 'para_colon',
          oldValue: value,
        }
      }
      continue
    }

    const noColonMatch = plain.match(PARA_NO_COLON_NOMOR_RE)
    if (noColonMatch) {
      const prefix = noColonMatch[1] || ''
      const value = (noColonMatch[2] || '').trim()
      if (
        value &&
        !EXCLUDED_NO_COLON_START_RE.test(value) &&
        HAS_NOMOR_TOKEN_CHAR_RE.test(value)
      ) {
        return {
          xmlPath,
          blockXml: block,
          kind: 'para_no_colon',
          oldValue: value,
          noColonPrefixLen: prefix.length,
        }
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
    const loc = findNomorInXml(file.asText(), xmlPath)
    if (loc) return loc
  }
  return null
}

function replaceTextRunsKeepingStyle(containerXml: string, escapedValue: string): string {
  let replaced = false
  const out = containerXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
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
  return out
}

function replaceValueAfterColonInRuns(containerXml: string, escapedValue: string): string {
  const runMatches = [...containerXml.matchAll(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g)]
  let colonRunIdx = -1
  let colonLocalOffset = -1
  let foundColon = false

  for (let ri = 0; ri < runMatches.length; ri++) {
    const runXml = runMatches[ri]![0]
    const runPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((m) => decodeXmlEntities(m[1] || ''))
      .join('')
    const cIdx = runPlain.search(/[:：]/)
    if (cIdx >= 0) {
      foundColon = true
      colonRunIdx = ri
      colonLocalOffset = cIdx
      break
    }
  }
  if (!foundColon || colonRunIdx < 0) return containerXml

  let firstSubsequentTextRunIdx = -1
  for (let ri = colonRunIdx + 1; ri < runMatches.length; ri++) {
    const runXml = runMatches[ri]![0]
    const hasNonEmptyT = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].some(
      (m) => decodeXmlEntities(m[1] || '').trim().length > 0
    )
    if (hasNonEmptyT) {
      firstSubsequentTextRunIdx = ri
      break
    }
  }

  let runCounter = -1
  let placed = false

  return containerXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
    runCounter++
    if (runCounter < colonRunIdx) return runXml

    if (runCounter === colonRunIdx) {
      const runPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
        .map((m) => decodeXmlEntities(m[1] || ''))
        .join('')
      const beforeAndColon = escapeXmlText(runPlain.slice(0, colonLocalOffset + 1))
      const afterColonRaw = runPlain.slice(colonLocalOffset + 1)
      const leadingSpace =
        afterColonRaw.startsWith(' ') || afterColonRaw.length === 0 ? ' ' : ''

      if (firstSubsequentTextRunIdx >= 0 && afterColonRaw.trim().length === 0) {
        let updatedFirst = false
        return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
          if (!updatedFirst) {
            updatedFirst = true
            return `<w:t xml:space="preserve">${beforeAndColon}${leadingSpace}</w:t>`
          }
          return '<w:t></w:t>'
        })
      }

      placed = true
      let updatedFirst = false
      return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
        if (!updatedFirst) {
          updatedFirst = true
          return `<w:t xml:space="preserve">${beforeAndColon}${leadingSpace}${escapedValue}</w:t>`
        }
        return '<w:t></w:t>'
      })
    }

    if (!/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(runXml)) return runXml
    if (!placed && runCounter === firstSubsequentTextRunIdx) {
      placed = true
      let updatedFirst = false
      return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
        if (!updatedFirst) {
          updatedFirst = true
          return `<w:t xml:space="preserve">${escapedValue}</w:t>`
        }
        return '<w:t></w:t>'
      })
    }
    return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '<w:t></w:t>')
  })
}

function replaceValueAfterPrefixLength(
  paraXml: string,
  prefixLen: number,
  escapedValue: string
): string {
  // Hitung offset karakter polos pada setiap run; pertahankan label awal ("Nomor ") & ganti nilainya
  const runMatches = [...paraXml.matchAll(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g)]
  let cursor = 0
  let boundaryRunIdx = -1
  let localCut = 0
  let firstSubsequentTextRunIdx = -1

  for (let ri = 0; ri < runMatches.length; ri++) {
    const runXml = runMatches[ri]![0]
    const runPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((m) => decodeXmlEntities(m[1] || ''))
      .join('')
    const trimmedAdvance = runPlain.replace(/^\s+/, (ws) => (cursor === 0 ? '' : ws))
    const nextCursor = cursor + trimmedAdvance.length

    if (boundaryRunIdx < 0 && nextCursor >= prefixLen) {
      boundaryRunIdx = ri
      localCut = Math.max(0, runPlain.length - (nextCursor - prefixLen))
    } else if (boundaryRunIdx >= 0 && firstSubsequentTextRunIdx < 0 && runPlain.trim().length > 0) {
      firstSubsequentTextRunIdx = ri
    }
    cursor = nextCursor
  }

  if (boundaryRunIdx < 0) return paraXml

  let runCounter = -1
  let placed = false

  return paraXml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (runXml) => {
    runCounter++
    if (runCounter < boundaryRunIdx) return runXml

    if (runCounter === boundaryRunIdx) {
      const runPlain = [...runXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
        .map((m) => decodeXmlEntities(m[1] || ''))
        .join('')
      const keptRaw = runPlain.slice(0, localCut)
      const keptEscaped = escapeXmlText(keptRaw)
      const remainder = runPlain.slice(localCut)

      if (firstSubsequentTextRunIdx >= 0 && remainder.trim().length === 0) {
        let updated = false
        return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
          if (!updated) {
            updated = true
            return `<w:t xml:space="preserve">${keptEscaped}</w:t>`
          }
          return '<w:t></w:t>'
        })
      }

      placed = true
      const spacer = keptRaw.length > 0 && !/\s$/.test(keptRaw) ? ' ' : ''
      let updated = false
      return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
        if (!updated) {
          updated = true
          return `<w:t xml:space="preserve">${keptEscaped}${spacer}${escapedValue}</w:t>`
        }
        return '<w:t></w:t>'
      })
    }

    if (!/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(runXml)) return runXml
    if (!placed && runCounter === firstSubsequentTextRunIdx) {
      placed = true
      let updated = false
      return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
        if (!updated) {
          updated = true
          return `<w:t xml:space="preserve">${escapedValue}</w:t>`
        }
        return '<w:t></w:t>'
      })
    }
    return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '<w:t></w:t>')
  })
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
      ? replaceValueAfterColonInRuns(loc.valueCellXml, escapedNext)
      : replaceTextRunsKeepingStyle(loc.valueCellXml, escapedNext)
    nextBlock = loc.blockXml.replace(loc.valueCellXml, nextCell)
  } else if (loc.kind === 'para_colon') {
    nextBlock = replaceValueAfterColonInRuns(loc.blockXml, escapedNext)
  } else if (loc.kind === 'para_no_colon' && typeof loc.noColonPrefixLen === 'number') {
    nextBlock = replaceValueAfterPrefixLength(loc.blockXml, loc.noColonPrefixLen, escapedNext)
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

  const xml = file.asText()
  const updatedXml = xml.replace(loc.blockXml, nextBlock)
  if (updatedXml === xml) {
    return {
      changed: false,
      found: true,
      oldNomorSurat: loc.oldValue,
      newNomorSurat: cleanNext,
      xmlPath: loc.xmlPath,
    }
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
