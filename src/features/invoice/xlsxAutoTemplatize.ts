// Engine Auto-Templatize & Pengisi Template Excel (.xlsx) langsung di level OOXML
// agar seluruh border, merge cell, format angka, gambar, serta rumus (<f>) tetap 100% utuh.
import PizZip from 'pizzip'
import { normalizeZipTimestamps } from '../../docx.ts'

export interface XlsxReplacementDetail {
  sheetName: string
  cellRef: string
  placeholder: string
  label: string
  oldValue: string
}

export interface XlsxAutoTemplatizeResult {
  xlsxBytes: Uint8Array
  converted: boolean
  alreadyHasPlaceholders: boolean
  sheetNames: string[]
  protectedFormulaCount: number
  replacements: XlsxReplacementDetail[]
  detectedPlaceholders: string[]
  reason?: string
}

interface ParsedCell {
  xmlStart: number
  xmlEnd: number
  rawXml: string
  ref: string
  col: string
  colIndex: number
  row: number
  styleAttr: string
  typeAttr: string
  hasFormula: boolean
  formulaText: string
  text: string
  replacementXml?: string
}

const MONTH_NAME_RE =
  '(?:Januari|Februari|Pebruari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Nopember|Desember)'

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

function colLettersToIndex(letters: string): number {
  let idx = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i++) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64)
  }
  return idx
}

function splitCellRef(ref: string): { col: string; colIndex: number; row: number } {
  const m = ref.match(/^([A-Z]+)(\d+)$/i)
  if (!m) return { col: '', colIndex: 0, row: 0 }
  const col = m[1]!.toUpperCase()
  return { col, colIndex: colLettersToIndex(col), row: Number(m[2]) }
}

function getAttr(attrStr: string, name: string): string {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrStr)
  return m ? m[1]! : ''
}

function parseSharedStrings(zip: PizZip): string[] {
  const sstFile = zip.file('xl/sharedStrings.xml')
  if (!sstFile) return []
  const xml = sstFile.asText()
  const out: string[] = []
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1]!
    const parts: string[] = []
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(inner)) !== null) {
      parts.push(unescapeXml(tm[1] ?? ''))
    }
    out.push(parts.join(''))
  }
  return out
}

function resolveWorkbookSheets(zip: PizZip): Array<{ name: string; path: string }> {
  const wbFile = zip.file('xl/workbook.xml')
  if (!wbFile) return []
  const wbXml = wbFile.asText()

  const relMap = new Map<string, string>()
  const relsFile = zip.file('xl/_rels/workbook.xml.rels')
  if (relsFile) {
    const relsXml = relsFile.asText()
    const relRe = /<Relationship\b([^>]+?)\/?>(?:<\/Relationship>)?/g
    let rm: RegExpExecArray | null
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = rm[1]!
      const id = getAttr(attrs, 'Id')
      const target = getAttr(attrs, 'Target')
      if (!id || !target) continue
      const normalized = target.startsWith('/')
        ? target.slice(1)
        : target.startsWith('xl/')
          ? target
          : `xl/${target}`
      relMap.set(id, normalized)
    }
  }

  const sheets: Array<{ name: string; path: string }> = []
  const sheetRe = /<sheet\b([^>]+?)\/?>(?:<\/sheet>)?/g
  let sm: RegExpExecArray | null
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const attrs = sm[1]!
    const name = unescapeXml(getAttr(attrs, 'name'))
    const rId = getAttr(attrs, 'r:id') || getAttr(attrs, 'id')
    const sheetId = getAttr(attrs, 'sheetId')
    const targetPath =
      (rId ? relMap.get(rId) : undefined) ||
      (sheetId ? `xl/worksheets/sheet${sheetId}.xml` : '')
    if (name && targetPath && zip.file(targetPath)) {
      sheets.push({ name, path: targetPath })
    }
  }

  return sheets
}

function parseWorksheetCells(xml: string, sharedStrings: string[]): ParsedCell[] {
  const cells: ParsedCell[] = []
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
  let cm: RegExpExecArray | null

  while ((cm = cellRe.exec(xml)) !== null) {
    const rawXml = cm[0]
    const attrs = cm[1] ?? ''
    const inner = cm[2] ?? ''
    const ref = getAttr(attrs, 'r')
    if (!ref) continue
    const { col, colIndex, row } = splitCellRef(ref)
    const styleAttr = getAttr(attrs, 's')
    const typeAttr = getAttr(attrs, 't')

    const fMatch = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner)
    const hasFormula = Boolean(fMatch) || /<f(?:\s|\/|>)/.test(inner)
    const formulaText = fMatch ? unescapeXml(fMatch[1] ?? '') : ''

    let text = ''
    if (typeAttr === 's') {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
      if (vMatch) {
        const idx = Number(vMatch[1])
        if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
          text = sharedStrings[idx] ?? ''
        }
      }
    } else if (typeAttr === 'inlineStr') {
      const tParts: string[] = []
      const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(inner)) !== null) {
        tParts.push(unescapeXml(tm[1] ?? ''))
      }
      text = tParts.join('')
    } else if (typeAttr === 'str') {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
      if (vMatch) text = unescapeXml(vMatch[1] ?? '')
    }

    cells.push({
      xmlStart: cm.index,
      xmlEnd: cm.index + rawXml.length,
      rawXml,
      ref,
      col,
      colIndex,
      row,
      styleAttr,
      typeAttr,
      hasFormula,
      formulaText,
      text,
    })
  }

  return cells
}

function buildInlineStrCellXml(ref: string, styleAttr: string, newText: string): string {
  const sPart = styleAttr ? ` s="${styleAttr}"` : ''
  return `<c r="${ref}"${sPart} t="inlineStr"><is><t xml:space="preserve">${escapeXml(newText)}</t></is></c>`
}

function applyCellReplacements(xml: string, cells: ParsedCell[]): string {
  const modified = cells
    .filter((c) => typeof c.replacementXml === 'string' && c.replacementXml !== c.rawXml)
    .sort((a, b) => a.xmlStart - b.xmlStart)
  if (modified.length === 0) return xml
  let out = ''
  let cursor = 0
  for (const c of modified) {
    out += xml.slice(cursor, c.xmlStart) + c.replacementXml!
    cursor = c.xmlEnd
  }
  out += xml.slice(cursor)
  return out
}

function markCellReplacement(
  cell: ParsedCell,
  sheetName: string,
  placeholder: string,
  label: string,
  replacements: XlsxReplacementDetail[]
): boolean {
  if (cell.hasFormula) return false
  const trimmed = cell.text.trim()
  if (!trimmed || /[{}]/.test(trimmed)) return false
  if (cell.replacementXml) return false
  cell.replacementXml = buildInlineStrCellXml(cell.ref, cell.styleAttr, placeholder)
  replacements.push({
    sheetName,
    cellRef: cell.ref,
    placeholder,
    label,
    oldValue: trimmed,
  })
  return true
}

function findNearestAboveTextCell(
  cells: ParsedCell[],
  target: ParsedCell,
  maxRowOffset: number,
  excludeRe?: RegExp
): ParsedCell | undefined {
  for (let delta = 1; delta <= maxRowOffset; delta++) {
    const candidate = cells.find(
      (c) =>
        c.col === target.col &&
        c.row === target.row - delta &&
        !c.hasFormula &&
        c.text.trim().length > 0 &&
        !/[{}]/.test(c.text) &&
        (!excludeRe || !excludeRe.test(c.text.trim()))
    )
    if (candidate) return candidate
  }
  return undefined
}

function collectPlaceholdersFromCells(cells: ParsedCell[], out: Set<string>): void {
  for (const c of cells) {
    if (c.hasFormula) continue
    const effective =
      typeof c.replacementXml === 'string'
        ? (() => {
            const m = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(c.replacementXml)
            return m ? unescapeXml(m[1] ?? '') : c.text
          })()
        : c.text
    for (const m of effective.matchAll(/\{([^{}]+)\}/g)) {
      const key = m[1]!.trim()
      if (key && !/^[#/^]/.test(key)) {
        out.add(key)
      }
    }
  }
}

/**
 * Mengonversi workbook Excel Invoice (.xlsx) berisi data statis menjadi template ber-placeholder
 * sambil menjaga 100% rumus (<f>), format sel, merge cell, dan sheet data pegawai tetap utuh.
 */
export function autoTemplatizeInvoiceXlsx(
  xlsxBuffer: ArrayBuffer | Uint8Array
): XlsxAutoTemplatizeResult {
  const inputBytes = xlsxBuffer instanceof Uint8Array ? xlsxBuffer : new Uint8Array(xlsxBuffer)
  const zip = new PizZip(inputBytes)
  const sheets = resolveWorkbookSheets(zip)
  if (sheets.length === 0) {
    return {
      xlsxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: false,
      sheetNames: [],
      protectedFormulaCount: 0,
      replacements: [],
      detectedPlaceholders: [],
      reason: 'Berkas .xlsx tidak memiliki worksheet yang valid.',
    }
  }

  const sharedStrings = parseSharedStrings(zip)
  const replacements: XlsxReplacementDetail[] = []
  const placeholderKeys = new Set<string>()
  let protectedFormulaCount = 0

  for (const sheet of sheets) {
    const file = zip.file(sheet.path)
    if (!file) continue
    const xml = file.asText()
    const cells = parseWorksheetCells(xml, sharedStrings)
    protectedFormulaCount += cells.filter((c) => c.hasFormula).length

    // Lewati sheet master data input agar baris pegawai/gaji tidak tertimpa placeholder
    if (/^master\s*pegawai$|^input\s*gaji$/i.test(sheet.name.trim())) {
      collectPlaceholdersFromCells(cells, placeholderKeys)
      continue
    }

    if (/kwitansi/i.test(sheet.name)) {
      for (const c of cells) {
        if (c.hasFormula) continue
        const txt = c.text.trim()
        if (/^Telah\s+diterima\s+dari\s*:?$/i.test(txt)) {
          const rightCell = cells.find(
            (r) =>
              r.row === c.row &&
              r.colIndex > c.colIndex &&
              !r.hasFormula &&
              r.text.trim().length > 0
          )
          if (rightCell) {
            markCellReplacement(
              rightCell,
              sheet.name,
              '{nama_perusahaan}',
              'Perusahaan (Kwitansi)',
              replacements
            )
          }
        }
      }

      for (const c of cells) {
        const isDateAnchor =
          (c.hasFormula && /Bandung,/i.test(c.formulaText)) ||
          (!c.hasFormula && /^Bandung,\s+/i.test(c.text.trim()))
        if (!isDateAnchor) continue

        for (let delta = 1; delta <= 6; delta++) {
          const signer = cells.find(
            (cand) =>
              cand.col === c.col &&
              cand.row === c.row + delta &&
              !cand.hasFormula &&
              cand.text.trim().length > 0 &&
              !/^Rp/i.test(cand.text.trim()) &&
              !/^[\d.,\s-]+$/.test(cand.text.trim())
          )
          if (signer) {
            markCellReplacement(
              signer,
              sheet.name,
              '{nama_penerima}',
              'Nama Penerima (Kwitansi)',
              replacements
            )
            break
          }
        }
      }
    } else if (/slip\s*gaji/i.test(sheet.name)) {
      for (const c of cells) {
        if (c.hasFormula) continue
        const txt = c.text.trim()
        if (!txt) continue

        if (/^(?:PT|CV)\.?\s+.{3,}$/i.test(txt)) {
          markCellReplacement(c, sheet.name, '{nama_perusahaan}', 'Nama Perusahaan', replacements)
          continue
        }
        if (/^(?:Jl\.?|Jln\.?|Komplek|Rukan)\b/i.test(txt)) {
          markCellReplacement(
            c,
            sheet.name,
            '{alamat_perusahaan}',
            'Alamat Perusahaan',
            replacements
          )
          continue
        }
        if (/^Nama\s*:?$/i.test(txt)) {
          const rightCell = cells.find(
            (r) =>
              r.row === c.row &&
              r.colIndex > c.colIndex &&
              !r.hasFormula &&
              r.text.trim().length > 0
          )
          if (rightCell) {
            markCellReplacement(rightCell, sheet.name, '{nama}', 'Nama Karyawan', replacements)
          }
          continue
        }
        if (/^(?:Direktur(?:\s+Utama)?|Kuasa\s+Direktur)$/i.test(txt)) {
          markCellReplacement(
            c,
            sheet.name,
            '{jabatan_penandatangan}',
            'Jabatan Penandatangan',
            replacements
          )
          const dirCell = findNearestAboveTextCell(
            cells,
            c,
            6,
            /^(?:PT|CV)\.?\s+|^Bandung,/i
          )
          if (dirCell) {
            markCellReplacement(dirCell, sheet.name, '{direktur}', 'Nama Direktur', replacements)
          }
        }
      }
    } else {
      // MC, REKAP, Sheet3 / Rincian, dan sheet laporan lainnya
      const periodeRe = new RegExp(
        `\\d{1,2}\\s+${MONTH_NAME_RE}\\s+\\d{4}\\s*(?:s\\/d|–|-|sampai)\\s*\\d{1,2}\\s+${MONTH_NAME_RE}\\s+\\d{4}`,
        'i'
      )

      for (const c of cells) {
        if (c.hasFormula) continue
        const txt = c.text.trim()
        if (!txt) continue

        if (c.row <= 12) {
          if (/^PEMERINTAH\s+/i.test(txt)) {
            markCellReplacement(
              c,
              sheet.name,
              '{lokasi_proyek_kapital}',
              'Pemerintah Daerah / Lokasi',
              replacements
            )
            continue
          }
          if (/^DINAS\s+/i.test(txt)) {
            markCellReplacement(
              c,
              sheet.name,
              '{pengguna_jasa_kapital}',
              'Pengguna Jasa / Dinas',
              replacements
            )
            continue
          }
          if (/^Sub\s+Kegiatan\s+/i.test(txt)) {
            markCellReplacement(c, sheet.name, '{sub_kegiatan}', 'Sub Kegiatan', replacements)
            continue
          }
          if (
            /^(?:Konsultan|Perencanaan|Pengawasan|Rekonstruksi|Rehabilitasi|Pembangunan|Peningkatan)\b/i.test(
              txt
            )
          ) {
            markCellReplacement(c, sheet.name, '{nama_proyek}', 'Nama Proyek', replacements)
            continue
          }
          if (periodeRe.test(txt)) {
            markCellReplacement(c, sheet.name, '{periode}', 'Periode Pelaksanaan', replacements)
            continue
          }
        }

        if (c.row >= 15) {
          if (/^Pejabat\s+Pembuat\s+Komitmen$/i.test(txt)) {
            markCellReplacement(c, sheet.name, '{ppk_jabatan}', 'Jabatan PPK', replacements)
            continue
          }
          if (/^Sub\s+Kegiatan\s+/i.test(txt)) {
            markCellReplacement(c, sheet.name, '{sub_kegiatan}', 'Sub Kegiatan', replacements)
            continue
          }
          if (/^(?:PT|CV)\.?\s+[A-Z0-9 .,&-]{3,}$/.test(txt)) {
            markCellReplacement(
              c,
              sheet.name,
              '{nama_perusahaan_kapital}',
              'Nama Perusahaan',
              replacements
            )
            continue
          }
          if (/^NIP\.?\s*[\d\s]{8,}$/i.test(txt)) {
            markCellReplacement(c, sheet.name, 'NIP. {ppk_nip}', 'NIP PPK', replacements)
            const ppkNameCell = findNearestAboveTextCell(
              cells,
              c,
              3,
              /^(?:Pejabat|Sub\s+Kegiatan|Mengetahui)/i
            )
            if (ppkNameCell) {
              markCellReplacement(ppkNameCell, sheet.name, '{ppk_nama}', 'Nama PPK', replacements)
            }
            continue
          }
          if (/^(?:Direktur(?:\s+Utama)?|Kuasa\s+Direktur)$/i.test(txt)) {
            markCellReplacement(
              c,
              sheet.name,
              '{jabatan_penandatangan}',
              'Jabatan Penandatangan',
              replacements
            )
            const dirNameCell = findNearestAboveTextCell(
              cells,
              c,
              3,
              /^(?:PT|CV)\.?\s+|^Diajukan/i
            )
            if (dirNameCell) {
              markCellReplacement(
                dirNameCell,
                sheet.name,
                '{nama_penandatangan_kapital}',
                'Nama Penandatangan',
                replacements
              )
            }
          }
        }
      }
    }

    collectPlaceholdersFromCells(cells, placeholderKeys)
    const updatedSheetXml = applyCellReplacements(xml, cells)
    if (updatedSheetXml !== xml) {
      zip.file(sheet.path, updatedSheetXml)
    }
  }

  const detectedPlaceholders = Array.from(placeholderKeys).map((k) => `{${k}}`)
  const converted = replacements.length > 0
  const alreadyHasPlaceholders = !converted && detectedPlaceholders.length >= 2

  if (!converted) {
    return {
      xlsxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders,
      sheetNames: sheets.map((s) => s.name),
      protectedFormulaCount,
      replacements: [],
      detectedPlaceholders,
      reason: alreadyHasPlaceholders
        ? `Workbook sudah memiliki ${detectedPlaceholders.length} placeholder.`
        : 'Tidak ditemukan sel header/penandatangan statis yang perlu ditemplatizer.',
    }
  }

  normalizeZipTimestamps(zip)
  const outBytes = zip.generate({ type: 'uint8array' })

  return {
    xlsxBytes: outBytes,
    converted: true,
    alreadyHasPlaceholders: false,
    sheetNames: sheets.map((s) => s.name),
    protectedFormulaCount,
    replacements,
    detectedPlaceholders,
  }
}

/** Mengekstrak daftar kunci placeholder (tanpa kurung kurawal) dari workbook template .xlsx. */
export function extractXlsxPlaceholders(xlsxBuffer: ArrayBuffer | Uint8Array): string[] {
  const inputBytes = xlsxBuffer instanceof Uint8Array ? xlsxBuffer : new Uint8Array(xlsxBuffer)
  const zip = new PizZip(inputBytes)
  const sheets = resolveWorkbookSheets(zip)
  const sharedStrings = parseSharedStrings(zip)
  const found: string[] = []
  const seen = new Set<string>()

  for (const sheet of sheets) {
    const file = zip.file(sheet.path)
    if (!file) continue
    const cells = parseWorksheetCells(file.asText(), sharedStrings)
    for (const c of cells) {
      if (c.hasFormula || !c.text) continue
      for (const m of c.text.matchAll(/\{([^{}]+)\}/g)) {
        const key = m[1]!.trim()
        if (!key || /^[#/^]/.test(key)) continue
        if (!seen.has(key)) {
          seen.add(key)
          found.push(key)
        }
      }
    }
  }

  return found
}

/** Mengisi placeholder {..} di workbook template .xlsx sambil mempertahankan semua rumus, style, dan merge cell. */
export function renderXlsxTemplate(
  xlsxBuffer: ArrayBuffer | Uint8Array,
  values: Record<string, string>
): Uint8Array {
  const inputBytes = xlsxBuffer instanceof Uint8Array ? xlsxBuffer : new Uint8Array(xlsxBuffer)
  const zip = new PizZip(inputBytes)
  const sheets = resolveWorkbookSheets(zip)
  const sharedStrings = parseSharedStrings(zip)

  for (const sheet of sheets) {
    const file = zip.file(sheet.path)
    if (!file) continue
    const xml = file.asText()
    const cells = parseWorksheetCells(xml, sharedStrings)

    for (const c of cells) {
      if (c.hasFormula || !c.text || !c.text.includes('{')) continue
      let changed = false
      const rendered = c.text.replace(/\{([^{}]+)\}/g, (full, rawKey: string) => {
        const key = rawKey.trim()
        if (!key || /^[#/^]/.test(key)) return full
        if (Object.prototype.hasOwnProperty.call(values, key)) {
          changed = true
          return values[key] ?? ''
        }
        return full
      })
      if (changed) {
        c.replacementXml = buildInlineStrCellXml(c.ref, c.styleAttr, rendered)
      }
    }

    const updatedXml = applyCellReplacements(xml, cells)
    if (updatedXml !== xml) {
      zip.file(sheet.path, updatedXml)
    }
  }

  normalizeZipTimestamps(zip)
  return zip.generate({ type: 'uint8array' })
}
