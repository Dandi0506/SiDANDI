import { PDFDocument } from 'pdf-lib'

export type SheetPaperSize = 'a4' | 'folio' | 'legal' | 'letter' | 'a3'
export type SheetScaleMode = 'fit_width' | 'fit_page' | 'fit_height' | 'normal'
export type SheetMarginPreset = 'normal' | 'narrow' | 'wide' | 'none' | 'custom'
export type SheetPageNumMode = 'UNDEFINED' | 'CENTER' | 'RIGHT' | 'LEFT'
export type SheetAlignMode = 'LEFT' | 'CENTER'

export interface MarginsCm {
  top: number
  bottom: number
  left: number
  right: number
}

export interface MarginsInches {
  top: number
  bottom: number
  left: number
  right: number
}

export const PAPER_SIZE_OPTIONS: Array<{ id: SheetPaperSize; label: string }> = [
  { id: 'a4', label: 'A4 (21 × 29,7 cm)' },
  { id: 'folio', label: 'F4 / Folio (21,5 × 33 cm)' },
  { id: 'legal', label: 'Legal (21,6 × 35,6 cm)' },
  { id: 'letter', label: 'Letter (21,6 × 27,9 cm)' },
  { id: 'a3', label: 'A3 (29,7 × 42 cm)' },
]

export const SCALE_MODE_TO_GOOGLE_CODE: Record<SheetScaleMode, 1 | 2 | 3 | 4> = {
  normal: 1,
  fit_width: 2,
  fit_height: 3,
  fit_page: 4,
}

export const MARGIN_PRESET_CM: Record<Exclude<SheetMarginPreset, 'custom'>, MarginsCm> = {
  normal: { top: 1.5, bottom: 1.5, left: 1.2, right: 1.2 },
  narrow: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
  wide: { top: 2.5, bottom: 2.5, left: 2.5, right: 2.5 },
  none: { top: 0, bottom: 0, left: 0, right: 0 },
}

export function cmToInches(cm: number): number {
  const num = Number.isFinite(cm) ? cm : 0
  const clampedCm = Math.min(7.5, Math.max(0, num))
  return Math.round((clampedCm / 2.54) * 100) / 100
}

export function resolveMarginsInches(
  preset: SheetMarginPreset,
  customCm: MarginsCm,
): MarginsInches {
  const src = preset === 'custom' ? customCm : MARGIN_PRESET_CM[preset]
  return {
    top: cmToInches(src.top),
    bottom: cmToInches(src.bottom),
    left: cmToInches(src.left),
    right: cmToInches(src.right),
  }
}

export interface A1RangeBounds {
  startCol: string
  startRow: number
  endCol: string
  endRow: number
}

const A1_RANGE_RE = /^([A-Za-z]{1,3})(\d{1,5})\s*:\s*([A-Za-z]{1,3})(\d{1,5})$/

export function parsePrintAreaBounds(rawRange: string): A1RangeBounds | null {
  const clean = String(rawRange || '').trim()
  if (!clean) return null
  const m = A1_RANGE_RE.exec(clean)
  if (!m) return null
  const startRow = Number.parseInt(m[2]!, 10)
  const endRow = Number.parseInt(m[4]!, 10)
  if (!Number.isFinite(startRow) || !Number.isFinite(endRow) || startRow < 1 || endRow < startRow) {
    return null
  }
  return {
    startCol: m[1]!.toUpperCase(),
    startRow,
    endCol: m[3]!.toUpperCase(),
    endRow,
  }
}

/** Membagi sheet atau Print Area menjadi daftar rentang A1:Z30 berdasarkan batas baris manual ala Excel Page Break Preview. */
export function buildPageBreakRanges(params: {
  printArea?: string
  maxColLetter?: string
  maxRow?: number
  breakAfterRows: number[]
}): string[] {
  const customBounds = parsePrintAreaBounds(params.printArea || '')
  const startCol = customBounds?.startCol || 'A'
  const endCol = customBounds?.endCol || (params.maxColLetter || 'Z').toUpperCase()
  const startRow = customBounds?.startRow || 1
  const endRow = Math.max(startRow, customBounds?.endRow || params.maxRow || 1)

  const sortedBreaks = Array.from(
    new Set(
      (params.breakAfterRows || [])
        .map((n) => Math.trunc(n))
        .filter((n) => Number.isFinite(n) && n >= startRow && n < endRow),
    ),
  ).sort((a, b) => a - b)

  if (sortedBreaks.length === 0) {
    return customBounds ? [`${startCol}${startRow}:${endCol}${endRow}`] : []
  }

  const ranges: string[] = []
  let cursorStart = startRow
  for (const breakAfter of sortedBreaks) {
    if (breakAfter >= cursorStart && breakAfter < endRow) {
      ranges.push(`${startCol}${cursorStart}:${endCol}${breakAfter}`)
      cursorStart = breakAfter + 1
    }
  }
  if (cursorStart <= endRow) {
    ranges.push(`${startCol}${cursorStart}:${endCol}${endRow}`)
  }
  return ranges.slice(0, 15)
}

/** Menggabungkan beberapa chunk PDF Google Sheets (hasil page break) menjadi satu berkas PDF utuh. */
export async function mergePdfBuffersWithPdfLib(buffers: ArrayBuffer[]): Promise<Blob> {
  if (buffers.length === 0) {
    throw new Error('Tidak ada halaman PDF untuk digabungkan.')
  }
  if (buffers.length === 1) {
    return new Blob([buffers[0]!], { type: 'application/pdf' })
  }
  const merged = await PDFDocument.create()
  for (const buf of buffers) {
    const srcDoc = await PDFDocument.load(buf)
    const indices = srcDoc.getPageIndices()
    const copied = await merged.copyPages(srcDoc, indices)
    for (const page of copied) {
      merged.addPage(page)
    }
  }
  const outBytes = await merged.save()
  return new Blob([outBytes.slice().buffer], { type: 'application/pdf' })
}
