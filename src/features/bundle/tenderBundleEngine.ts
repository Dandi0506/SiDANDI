// Engine Client-Side Smart Tender Bundle Builder (Gate BDL-2)
// Pola acuan: <No>. <Jabatan> (<Keahlian>) - <Nama Tenaga Ahli>
// Mendukung konversi bertahap (max 2 paralel via L2 R2 cache), Merge PDF + Outlines/Bookmarks,
// 00_Daftar_Isi.pdf, ZIP deterministik, dan Pre-Flight Check ukuran & kelengkapan.
import PizZip from 'pizzip'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  StandardFonts,
  rgb,
} from 'pdf-lib'
import { normalizeZipTimestamps } from '../../docx.ts'

export interface BundleReferenceDoc {
  id: string
  title: string
  fileName: string
  year?: number
  docxBytes?: Uint8Array | null
  pdfBytes?: Uint8Array | null
  jpegPages?: Array<{ jpegBytes: Uint8Array; widthPt: number; heightPt: number }>
  estimatedBytes?: number
}

export interface ExpertBundleItem {
  id: string
  orderNo: number
  jabatan: string
  keahlian: string
  employeeId: string
  employeeName: string
  drhDocxBytes?: Uint8Array | null
  drhPdfBytes?: Uint8Array | null
  drhEstimatedBytes?: number
  dataDiriPdfName?: string
  dataDiriPdfBytes?: Uint8Array | null
  dataDiriEstimatedBytes?: number
  ttdPngName?: string
  ttdPngBytes?: Uint8Array | null
  references: BundleReferenceDoc[]
}

export interface PreFlightIssue {
  expertId: string
  expertLabel: string
  severity: 'error' | 'warning'
  message: string
}

export interface BundlePreFlightResult {
  canExport: boolean
  missingRequired: PreFlightIssue[]
  warnings: PreFlightIssue[]
  readyPdfCount: number
  needsConversionCount: number
  estimatedConvertSec: number
  estimatedTotalBytes: number
  estimatedTotalMb: number
  sizeLimitMb: number
  exceedsSizeLimit: boolean
}

export interface MergePdfSection {
  title: string
  fileName: string
  pdfBytes: Uint8Array
  children?: Array<{
    title: string
    fileName: string
    pdfBytes: Uint8Array
  }>
}

export interface MergePdfResult {
  pdfBytes: Uint8Array
  totalPages: number
  bookmarkCount: number
  warnings: string[]
  skippedFiles: string[]
}

export interface ConversionProgress {
  completed: number
  total: number
  currentLabel: string
}

function sanitizeSegment(raw: string, fallback = 'Tanpa Nama'): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|\0]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

/**
 * Pola penamaan folder & file utama acuan:
 * "01. Ketua Tim (Ahli Geoteknik) - Kharan Parisyi Subagja"
 */
export function formatExpertBundleFolderName(params: {
  orderNo: number
  jabatan: string
  keahlian?: string
  employeeName: string
}): string {
  const num = String(Math.max(1, Math.round(params.orderNo || 1))).padStart(2, '0')
  const jab = sanitizeSegment(params.jabatan, 'Tenaga Ahli')
  const skill = sanitizeSegment(params.keahlian || '', '')
  const emp = sanitizeSegment(params.employeeName, 'Tanpa Nama')
  return skill ? `${num}. ${jab} (${skill}) - ${emp}` : `${num}. ${jab} - ${emp}`
}

export function formatRefBundleFileName(employeeName: string, shortRole = 'TL'): string {
  const cleanRole = sanitizeSegment(shortRole, 'TL')
  return `Ref ${cleanRole} ${sanitizeSegment(employeeName, 'Tenaga Ahli')}.pdf`
}

export function extractReferenceYear(text: string): number {
  const matches = String(text || '').match(/\b(199\d|20[0-9]\d)\b/g)
  if (!matches || matches.length === 0) return 0
  return Math.max(...matches.map((m) => Number.parseInt(m, 10) || 0))
}

/**
 * Mengurutkan surat CV / referensi dari tahun muda ke tua (mis. 2025 -> 2024 -> ... -> 2017).
 */
export function sortReferencesNewestFirst<T extends { title?: string; fileName?: string; year?: number }>(
  refs: T[]
): T[] {
  return [...refs].sort((a, b) => {
    const yearA = a.year && a.year > 1900 ? a.year : extractReferenceYear(`${a.fileName || ''} ${a.title || ''}`)
    const yearB = b.year && b.year > 1900 ? b.year : extractReferenceYear(`${b.fileName || ''} ${b.title || ''}`)
    if (yearB !== yearA) return yearB - yearA
    return String(a.fileName || a.title || '').localeCompare(String(b.fileName || b.title || ''), 'id')
  })
}

/**
 * Meraster halaman PDF CV di browser menjadi JPEG kualitas rendah + efek kertas scan agak menguning
 * (meniru output Adobe Acrobat Export JPEG CMYK kualitas terendah tanpa membebani server).
 */
export async function rasterizePdfToScanJpegs(
  pdfBytes: Uint8Array,
  options?: { dpi?: number; quality?: number; warmTintAlpha?: number }
): Promise<Array<{ jpegBytes: Uint8Array; widthPt: number; heightPt: number }>> {
  if (typeof document === 'undefined') {
    throw new Error('Rasterisasi JPEG hanya dapat dijalankan di browser.')
  }
  const pdfjsLib = await import('pdfjs-dist')
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`
  }
  const dpi = Math.max(72, Math.min(200, options?.dpi ?? 115))
  const quality = Math.max(0.2, Math.min(0.85, options?.quality ?? 0.42))
  const warmTintAlpha = Math.max(0, Math.min(0.45, options?.warmTintAlpha ?? 0.16))
  const scale = dpi / 72

  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() })
  try {
    const pdfDoc = await loadingTask.promise
    const pagesOut: Array<{ jpegBytes: Uint8Array; widthPt: number; heightPt: number }> = []
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum)
      const baseVp = page.getViewport({ scale: 1 })
      const renderVp = page.getViewport({ scale })

      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(renderVp.width))
      canvas.height = Math.max(1, Math.round(renderVp.height))
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) continue

      // Latar kertas putih bersih sebelum render PDF
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)

      await page.render({ canvas, canvasContext: ctx, viewport: renderVp }).promise

      // Efek scan kertas hangat agak menguning (mirip hasil scan / CMYK Acrobat)
      if (warmTintAlpha > 0) {
        ctx.save()
        ctx.globalCompositeOperation = 'multiply'
        ctx.fillStyle = `rgba(248, 240, 222, ${warmTintAlpha})`
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.restore()
      }

      const jpegBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality)
      )
      if (!jpegBlob) continue
      pagesOut.push({
        jpegBytes: new Uint8Array(await jpegBlob.arrayBuffer()),
        widthPt: baseVp.width,
        heightPt: baseVp.height,
      })
    }
    return pagesOut
  } finally {
    await loadingTask.destroy().catch(() => {})
  }
}

/**
 * Menyusun PDF datar (flattened) dari kumpulan halaman JPEG hasil rasterisasi scan.
 */
export async function buildPdfFromScanJpegs(
  pages: Array<{ jpegBytes: Uint8Array; widthPt: number; heightPt: number }>
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (const p of pages) {
    const img = await doc.embedJpg(p.jpegBytes)
    const width = p.widthPt > 0 ? p.widthPt : 595.28
    const height = p.heightPt > 0 ? p.heightPt : 841.89
    const page = doc.addPage([width, height])
    page.drawImage(img, { x: 0, y: 0, width, height })
  }
  return await doc.save()
}

export function formatDataDiriFileName(employeeName: string): string {
  return `Data ${sanitizeSegment(employeeName, 'Tenaga Ahli')}.pdf`
}

export function formatTtdFileName(employeeName: string): string {
  return `Ttd ${sanitizeSegment(employeeName, 'Tenaga Ahli')}.png`
}

/**
 * Menjalankan konversi .docx -> .pdf secara bertahap (default max 2 paralel)
 * agar memanfaatkan L1/L2 R2 Cache tanpa memicu 503 antrean LibreOffice.
 */
export async function convertDocxBatchThrottled<T extends { label: string; docxBytes: Uint8Array }>(
  jobs: T[],
  converter: (docxBytes: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array | null>,
  options?: {
    concurrency?: number
    signal?: AbortSignal
    onProgress?: (progress: ConversionProgress) => void
  }
): Promise<Array<{ job: T; pdfBytes: Uint8Array | null; error?: string }>> {
  const concurrency = Math.max(1, Math.min(3, options?.concurrency ?? 2))
  const total = jobs.length
  const results: Array<{ job: T; pdfBytes: Uint8Array | null; error?: string }> = new Array(total)
  let nextIdx = 0
  let completed = 0

  async function worker() {
    while (nextIdx < total) {
      if (options?.signal?.aborted) {
        throw new DOMException('Proses konversi dibatalkan.', 'AbortError')
      }
      const idx = nextIdx++
      const job = jobs[idx]!
      options?.onProgress?.({ completed, total, currentLabel: job.label })
      try {
        const pdfBytes = await converter(job.docxBytes, options?.signal)
        results[idx] = { job, pdfBytes }
      } catch (err) {
        if (options?.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err
        }
        results[idx] = {
          job,
          pdfBytes: null,
          error: err instanceof Error ? err.message : 'Gagal mengonversi DOCX ke PDF',
        }
      } finally {
        completed += 1
        options?.onProgress?.({ completed, total, currentLabel: job.label })
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker())
  await Promise.all(workers)
  return results
}

function sanitizeAsciiForWinAnsi(raw: string): string {
  // StandardFonts.Helvetica memakai WinAnsi; ganti karakter di luar Latin-1 agar tidak melempar error
  return String(raw || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
}

/**
 * Membuat halaman 00_Daftar_Isi.pdf menggunakan pdf-lib.
 */
export async function generateTableOfContentsPdf(params: {
  bundleTitle: string
  projectName?: string
  entries: Array<{ label: string; startPage: number; level?: 0 | 1 }>
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold)
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica)

  const pageWidth = 595.28 // A4
  const pageHeight = 841.89
  const marginX = 48
  let page = doc.addPage([pageWidth, pageHeight])
  let y = pageHeight - 56

  page.drawText('DAFTAR ISI PAKET DOKUMEN TENDER', {
    x: marginX,
    y,
    size: 15,
    font: fontBold,
    color: rgb(0.08, 0.14, 0.28),
  })
  y -= 22

  page.drawText(sanitizeAsciiForWinAnsi(params.bundleTitle).slice(0, 90), {
    x: marginX,
    y,
    size: 11,
    font: fontBold,
    color: rgb(0.2, 0.25, 0.35),
  })
  y -= 16

  if (params.projectName) {
    page.drawText(sanitizeAsciiForWinAnsi(`Proyek: ${params.projectName}`).slice(0, 95), {
      x: marginX,
      y,
      size: 9.5,
      font: fontRegular,
      color: rgb(0.35, 0.4, 0.48),
    })
    y -= 16
  }

  page.drawLine({
    start: { x: marginX, y },
    end: { x: pageWidth - marginX, y },
    thickness: 1,
    color: rgb(0.75, 0.78, 0.84),
  })
  y -= 22

  for (const entry of params.entries) {
    if (y < 56) {
      page = doc.addPage([pageWidth, pageHeight])
      y = pageHeight - 56
    }
    const isSub = entry.level === 1
    const indent = isSub ? 18 : 0
    const font = isSub ? fontRegular : fontBold
    const size = isSub ? 9.5 : 10.5
    const labelText = sanitizeAsciiForWinAnsi(entry.label).slice(0, isSub ? 78 : 72)
    const pageText = `Hal. ${entry.startPage}`

    page.drawText(labelText, {
      x: marginX + indent,
      y,
      size,
      font,
      color: isSub ? rgb(0.25, 0.28, 0.34) : rgb(0.08, 0.12, 0.2),
    })
    const pageTextWidth = fontRegular.widthOfTextAtSize(pageText, 9.5)
    page.drawText(pageText, {
      x: pageWidth - marginX - pageTextWidth,
      y,
      size: 9.5,
      font: fontRegular,
      color: rgb(0.3, 0.35, 0.42),
    })
    y -= isSub ? 15 : 19
  }

  return await doc.save()
}

interface BookmarkNode {
  title: string
  pageIndex: number
  children: BookmarkNode[]
}

function attachPdfOutlines(doc: PDFDocument, nodes: BookmarkNode[]): number {
  if (nodes.length === 0) return 0
  const context = doc.context
  const pages = doc.getPages()
  if (pages.length === 0) return 0

  const outlinesRef = context.nextRef()
  let totalCount = 0

  function createItemRefs(list: BookmarkNode[], parentRef: PDFRef): PDFRef[] {
    const refs = list.map(() => context.nextRef())
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!
      const ref = refs[i]!
      totalCount += 1

      const targetIdx = Math.max(0, Math.min(pages.length - 1, node.pageIndex))
      const pageRef = pages[targetIdx]!.ref
      const dest = PDFArray.withContext(context)
      dest.push(pageRef)
      dest.push(PDFName.of('Fit'))

      const dict = PDFDict.withContext(context)
      dict.set(PDFName.of('Title'), PDFHexString.fromText(node.title))
      dict.set(PDFName.of('Parent'), parentRef)
      dict.set(PDFName.of('Dest'), dest)
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]!)
      if (i < refs.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]!)

      if (node.children.length > 0) {
        const childRefs = createItemRefs(node.children, ref)
        dict.set(PDFName.of('First'), childRefs[0]!)
        dict.set(PDFName.of('Last'), childRefs[childRefs.length - 1]!)
        dict.set(PDFName.of('Count'), PDFNumber.of(childRefs.length))
      }

      context.assign(ref, dict)
    }
    return refs
  }

  const topRefs = createItemRefs(nodes, outlinesRef)
  const outlinesDict = PDFDict.withContext(context)
  outlinesDict.set(PDFName.of('Type'), PDFName.of('Outlines'))
  outlinesDict.set(PDFName.of('First'), topRefs[0]!)
  outlinesDict.set(PDFName.of('Last'), topRefs[topRefs.length - 1]!)
  outlinesDict.set(PDFName.of('Count'), PDFNumber.of(totalCount))
  context.assign(outlinesRef, outlinesDict)

  doc.catalog.set(PDFName.of('Outlines'), outlinesRef)
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'))
  return totalCount
}

/**
 * Menggabungkan kumpulan PDF menjadi 1 file Merged PDF + PDF Bookmarks (Outlines).
 * Menggunakan { ignoreEncryption: true } pada PDFDocument.load(); jika tetap gagal
 * (mis. PDF ber-password keras/corrupt), file dilewati dengan warning spesifik tanpa crash.
 */
export async function mergePdfsWithBookmarks(
  sections: MergePdfSection[],
  options?: {
    includeToc?: boolean
    bundleTitle?: string
    projectName?: string
  }
): Promise<MergePdfResult> {
  const warnings: string[] = []
  const skippedFiles: string[] = []

  // Tahap 1: Muat semua PDF input & hitung offset halaman secara akurat (untuk Daftar Isi + Bookmarks)
  const loadedSections: Array<{
    title: string
    fileName: string
    doc: PDFDocument | null
    pageCount: number
    children: Array<{ title: string; fileName: string; doc: PDFDocument; pageCount: number }>
  }> = []

  async function safeLoadPdf(fileName: string, bytes: Uint8Array): Promise<PDFDocument | null> {
    try {
      const loaded = await PDFDocument.load(bytes, { ignoreEncryption: true })
      if (loaded.getPageCount() === 0) {
        warnings.push(`Berkas "${fileName}" tidak memiliki halaman dan dilewati.`)
        skippedFiles.push(fileName)
        return null
      }
      return loaded
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'PDF terenkripsi / rusak'
      warnings.push(`Gagal memuat "${fileName}" (${reason}). Berkas dilewati agar bundle tetap selesai.`)
      skippedFiles.push(fileName)
      return null
    }
  }

  for (const sec of sections) {
    const mainDoc = sec.pdfBytes.byteLength > 0 ? await safeLoadPdf(sec.fileName, sec.pdfBytes) : null
    const loadedChildren: Array<{ title: string; fileName: string; doc: PDFDocument; pageCount: number }> = []
    for (const child of sec.children ?? []) {
      const childDoc = await safeLoadPdf(child.fileName, child.pdfBytes)
      if (childDoc) {
        loadedChildren.push({
          title: child.title,
          fileName: child.fileName,
          doc: childDoc,
          pageCount: childDoc.getPageCount(),
        })
      }
    }
    if (mainDoc || loadedChildren.length > 0) {
      loadedSections.push({
        title: sec.title,
        fileName: sec.fileName,
        doc: mainDoc,
        pageCount: mainDoc ? mainDoc.getPageCount() : 0,
        children: loadedChildren,
      })
    }
  }

  const merged = await PDFDocument.create()
  const tocEntries: Array<{ label: string; startPage: number; level?: 0 | 1 }> = []
  const bookmarkNodes: BookmarkNode[] = []

  // Hitung estimasi halaman Daftar Isi (1 halaman per ~32 baris)
  let rawEntryCount = 0
  for (const sec of loadedSections) {
    rawEntryCount += 1 + sec.children.length
  }
  const tocPageCount = options?.includeToc ? Math.max(1, Math.ceil(rawEntryCount / 32)) : 0
  let cursorPage = tocPageCount

  for (const sec of loadedSections) {
    const secStart = cursorPage
    tocEntries.push({ label: sec.title, startPage: secStart + 1, level: 0 })
    const node: BookmarkNode = { title: sec.title, pageIndex: secStart, children: [] }
    cursorPage += sec.pageCount

    for (const child of sec.children) {
      const childStart = cursorPage
      tocEntries.push({ label: child.title, startPage: childStart + 1, level: 1 })
      node.children.push({ title: child.title, pageIndex: childStart, children: [] })
      cursorPage += child.pageCount
    }
    bookmarkNodes.push(node)
  }

  if (options?.includeToc && tocEntries.length > 0) {
    const tocBytes = await generateTableOfContentsPdf({
      bundleTitle: options.bundleTitle || 'Bundle Dokumen Tender',
      projectName: options.projectName,
      entries: tocEntries,
    })
    const tocDoc = await PDFDocument.load(tocBytes, { ignoreEncryption: true })
    const tocCopied = await merged.copyPages(tocDoc, tocDoc.getPageIndices())
    for (const p of tocCopied) merged.addPage(p)
    bookmarkNodes.unshift({ title: '00. Daftar Isi', pageIndex: 0, children: [] })
  }

  for (const sec of loadedSections) {
    if (sec.doc) {
      const copied = await merged.copyPages(sec.doc, sec.doc.getPageIndices())
      for (const p of copied) merged.addPage(p)
    }
    for (const child of sec.children) {
      const copied = await merged.copyPages(child.doc, child.doc.getPageIndices())
      for (const p of copied) merged.addPage(p)
    }
  }

  const bookmarkCount = attachPdfOutlines(merged, bookmarkNodes)
  const pdfBytes = await merged.save()
  return {
    pdfBytes,
    totalPages: merged.getPageCount(),
    bookmarkCount,
    warnings,
    skippedFiles,
  }
}

/**
 * Membangun arsip ZIP terstruktur sesuai hirarki folder acuan dengan timestamp deterministik.
 */
export async function buildStructuredTenderZip(params: {
  experts: ExpertBundleItem[]
  projectName?: string
  refShortRole?: string
  includeToc?: boolean
  includeMergedPdfPerExpert?: boolean
  includeDataDiriInMergedPdf?: boolean
}): Promise<{ zipBytes: Uint8Array; entryPaths: string[]; warnings: string[] }> {
  const zip = new PizZip()
  const warnings: string[] = []
  const tocEntries: Array<{ label: string; startPage: number; level?: 0 | 1 }> = []
  let tocLineIdx = 1

  for (const exp of params.experts) {
    const folderName = formatExpertBundleFolderName({
      orderNo: exp.orderNo,
      jabatan: exp.jabatan,
      keahlian: exp.keahlian,
      employeeName: exp.employeeName,
    })
    tocEntries.push({ label: folderName, startPage: tocLineIdx++, level: 0 })

    // 1. CV / DRH / Referensi Utama (.docx)
    if (exp.drhDocxBytes && exp.drhDocxBytes.byteLength > 0) {
      zip.file(`${folderName}/${folderName}.docx`, exp.drhDocxBytes)
    }

    // 2. Data Identitas & Kualifikasi Statis (Data <Nama>.pdf)
    const dataDiriName = exp.dataDiriPdfName?.trim() || formatDataDiriFileName(exp.employeeName)
    if (exp.dataDiriPdfBytes && exp.dataDiriPdfBytes.byteLength > 0) {
      zip.file(`${folderName}/${dataDiriName}`, exp.dataDiriPdfBytes)
      tocEntries.push({ label: dataDiriName, startPage: tocLineIdx++, level: 1 })
    }

    // 3. Tanda Tangan (.png)
    if (exp.ttdPngBytes && exp.ttdPngBytes.byteLength > 0) {
      const ttdName = exp.ttdPngName?.trim() || formatTtdFileName(exp.employeeName)
      zip.file(`${folderName}/${ttdName}`, exp.ttdPngBytes)
    }

    // 4. Sub-folder Ref/ (.docx, .pdf, .jpg per proyek — urut tahun muda -> tua) + Ref TL <Nama>.pdf
    const sortedRefs = sortReferencesNewestFirst(exp.references)
    const refPdfChildren: Array<{ title: string; fileName: string; pdfBytes: Uint8Array }> = []
    for (const refDoc of sortedRefs) {
      const baseName = sanitizeSegment(refDoc.fileName.replace(/\.(docx|pdf)$/i, ''), refDoc.title || 'Referensi')
      if (refDoc.docxBytes && refDoc.docxBytes.byteLength > 0) {
        zip.file(`${folderName}/Ref/${baseName}.docx`, refDoc.docxBytes)
      }
      if (refDoc.pdfBytes && refDoc.pdfBytes.byteLength > 0) {
        zip.file(`${folderName}/Ref/${baseName}.pdf`, refDoc.pdfBytes)
      }
      if (refDoc.jpegPages && refDoc.jpegPages.length > 0) {
        if (refDoc.jpegPages.length === 1) {
          zip.file(`${folderName}/Ref/${baseName}.jpg`, refDoc.jpegPages[0]!.jpegBytes)
        } else {
          refDoc.jpegPages.forEach((pg, pgIdx) => {
            zip.file(`${folderName}/Ref/${baseName}_hal${pgIdx + 1}.jpg`, pg.jpegBytes)
          })
        }
        const scanPdf = await buildPdfFromScanJpegs(refDoc.jpegPages)
        refPdfChildren.push({
          title: refDoc.title || baseName,
          fileName: `${baseName}.pdf`,
          pdfBytes: scanPdf,
        })
      } else if (refDoc.pdfBytes && refDoc.pdfBytes.byteLength > 0) {
        refPdfChildren.push({
          title: refDoc.title || baseName,
          fileName: `${baseName}.pdf`,
          pdfBytes: refDoc.pdfBytes,
        })
      }
    }

    const refTlName = formatRefBundleFileName(exp.employeeName, params.refShortRole || 'TL')
    if (refPdfChildren.length > 0) {
      const refMerge = await mergePdfsWithBookmarks(
        refPdfChildren.map((c) => ({ title: c.title, fileName: c.fileName, pdfBytes: c.pdfBytes }))
      )
      warnings.push(...refMerge.warnings)
      if (refMerge.totalPages > 0) {
        zip.file(`${folderName}/${refTlName}`, refMerge.pdfBytes)
        tocEntries.push({ label: `${refTlName} (${refPdfChildren.length} surat)`, startPage: tocLineIdx++, level: 1 })
      }
    }

    // 5. Merged PDF Final per tenaga ahli: [Referensi (tajam)] -> [Ref TL (scan JPEG, tahun muda->tua)] -> [Data Diri (opsional di akhir)]
    if (params.includeMergedPdfPerExpert !== false) {
      const mergeSections: MergePdfSection[] = []
      if (exp.drhPdfBytes && exp.drhPdfBytes.byteLength > 0) {
        mergeSections.push({
          title: `Referensi / DRH — ${exp.employeeName}`,
          fileName: `${folderName}.pdf`,
          pdfBytes: exp.drhPdfBytes,
        })
      }
      if (refPdfChildren.length > 0) {
        mergeSections.push({
          title: `Surat Referensi Kerja (${refPdfChildren.length} proyek)`,
          fileName: refTlName,
          pdfBytes: new Uint8Array(0),
          children: refPdfChildren,
        })
      }
      if (params.includeDataDiriInMergedPdf !== false && exp.dataDiriPdfBytes && exp.dataDiriPdfBytes.byteLength > 0) {
        mergeSections.push({
          title: `Data Identitas & Kualifikasi — ${exp.employeeName}`,
          fileName: dataDiriName,
          pdfBytes: exp.dataDiriPdfBytes,
        })
      }
      if (mergeSections.length > 0) {
        const finalMerged = await mergePdfsWithBookmarks(mergeSections)
        warnings.push(...finalMerged.warnings)
        if (finalMerged.totalPages > 0) {
          zip.file(`${folderName}/${folderName}.pdf`, finalMerged.pdfBytes)
        }
      }
    }
  }

  if (params.includeToc && tocEntries.length > 0) {
    const tocBytes = await generateTableOfContentsPdf({
      bundleTitle: 'Struktur Paket Dokumen Tenaga Ahli',
      projectName: params.projectName,
      entries: tocEntries,
    })
    zip.file('00_Daftar_Isi.pdf', tocBytes)
  }

  normalizeZipTimestamps(zip)
  const zipBytes = zip.generate({ type: 'uint8array' })
  return {
    zipBytes,
    entryPaths: Object.keys(zip.files).sort(),
    warnings,
  }
}

/**
 * Pre-Flight Check Fase 1 (OOD-BUNDLE-4 Opsi A & OOD-BUNDLE-5 Opsi B):
 * Cek kelengkapan slot wajib, jumlah file perlu konversi, dan estimasi ukuran vs batas 10 MB / 25 MB.
 */
export function runBundlePreFlightCheck(
  experts: ExpertBundleItem[],
  options?: { sizeLimitMb?: number }
): BundlePreFlightResult {
  const sizeLimitMb = options?.sizeLimitMb && options.sizeLimitMb > 0 ? options.sizeLimitMb : 10
  const missingRequired: PreFlightIssue[] = []
  const warnings: PreFlightIssue[] = []
  let readyPdfCount = 0
  let needsConversionCount = 0
  let estimatedTotalBytes = 0

  if (experts.length === 0) {
    missingRequired.push({
      expertId: '_global',
      expertLabel: 'Paket Bundle',
      severity: 'error',
      message: 'Belum ada tenaga ahli yang ditambahkan ke dalam paket bundle.',
    })
  }

  for (const exp of experts) {
    const label = formatExpertBundleFolderName({
      orderNo: exp.orderNo,
      jabatan: exp.jabatan,
      keahlian: exp.keahlian,
      employeeName: exp.employeeName,
    })

    // Cek CV/DRH utama
    const hasDrhPdf = Boolean(exp.drhPdfBytes && exp.drhPdfBytes.byteLength > 0)
    const hasDrhDocx = Boolean(exp.drhDocxBytes && exp.drhDocxBytes.byteLength > 0)
    if (!hasDrhPdf && !hasDrhDocx) {
      missingRequired.push({
        expertId: exp.id,
        expertLabel: label,
        severity: 'error',
        message: 'Dokumen CV / DRH utama belum dipilih.',
      })
    } else if (hasDrhPdf) {
      readyPdfCount += 1
      estimatedTotalBytes += exp.drhPdfBytes!.byteLength
    } else {
      needsConversionCount += 1
      estimatedTotalBytes += exp.drhEstimatedBytes || exp.drhDocxBytes!.byteLength * 1.4
    }

    // Cek Data Identitas Statis (Data <Nama>.pdf)
    const hasDataDiri = Boolean(exp.dataDiriPdfBytes && exp.dataDiriPdfBytes.byteLength > 0)
    if (!hasDataDiri && !exp.dataDiriEstimatedBytes) {
      warnings.push({
        expertId: exp.id,
        expertLabel: label,
        severity: 'warning',
        message: `Dokumen statis "${formatDataDiriFileName(exp.employeeName)}" (KTP/NPWP/Ijazah/SKK) belum dilampirkan.`,
      })
    } else {
      readyPdfCount += 1
      estimatedTotalBytes += exp.dataDiriPdfBytes?.byteLength || exp.dataDiriEstimatedBytes || 0
    }

    // Cek Sub-folder Referensi
    if (exp.references.length === 0) {
      warnings.push({
        expertId: exp.id,
        expertLabel: label,
        severity: 'warning',
        message: 'Belum ada dokumen surat referensi kerja di sub-folder Ref/.',
      })
    } else {
      for (const ref of exp.references) {
        if (ref.pdfBytes && ref.pdfBytes.byteLength > 0) {
          readyPdfCount += 1
          estimatedTotalBytes += ref.pdfBytes.byteLength
        } else if (ref.docxBytes && ref.docxBytes.byteLength > 0) {
          needsConversionCount += 1
          estimatedTotalBytes += ref.estimatedBytes || ref.docxBytes.byteLength * 1.3
        } else if (ref.estimatedBytes) {
          needsConversionCount += 1
          estimatedTotalBytes += ref.estimatedBytes
        }
      }
    }
  }

  const estimatedTotalMb = Number((estimatedTotalBytes / (1024 * 1024)).toFixed(2))
  const exceedsSizeLimit = estimatedTotalMb > sizeLimitMb
  if (exceedsSizeLimit) {
    warnings.push({
      expertId: '_global',
      expertLabel: 'Ukuran Paket',
      severity: 'warning',
      message: `Estimasi ukuran paket (${estimatedTotalMb} MB) melebihi batas portal tender (${sizeLimitMb} MB). Pertimbangkan memisahkan file atau menaikkan batas upload.`,
    })
  }

  return {
    canExport: missingRequired.length === 0 && experts.length > 0,
    missingRequired,
    warnings,
    readyPdfCount,
    needsConversionCount,
    estimatedConvertSec: needsConversionCount * 2,
    estimatedTotalBytes: Math.round(estimatedTotalBytes),
    estimatedTotalMb,
    sizeLimitMb,
    exceedsSizeLimit,
  }
}
