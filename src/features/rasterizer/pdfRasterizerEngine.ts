// Engine Bersama Rasterisasi PDF -> JPEG / PDF Scan (gaya Save As JPEG Adobe Acrobat)
// Mendukung eksekusi 100% di browser (tanpa beban server), kontrol DPI/Colorspace/Quality/Color Management,
// passthrough halaman JPEG tunggal tanpa kompresi ulang, dan pembersihan memori canvas per halaman.
import PizZip from 'pizzip'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
} from 'pdf-lib'
import { normalizeZipTimestamps } from '../../docx.ts'

export type JpegQualityPreset = 'minimum' | 'low' | 'medium' | 'high' | 'maximum'
export type JpegFormatMode = 'baseline_standard' | 'baseline_optimized' | 'progressive'
export type ColorProfilePolicy = 'embed' | 'off'
export type RasterColorspace = 'auto' | 'rgb' | 'cmyk' | 'grayscale'
export type RasterResolutionDpi = 72 | 96 | 115 | 150 | 200 | 300 | 600

export interface RasterizerSettings {
  grayscaleQuality: JpegQualityPreset
  colorQuality: JpegQualityPreset
  format: JpegFormatMode
  colorManagement: {
    rgb: ColorProfilePolicy
    cmyk: ColorProfilePolicy
    grayscale: ColorProfilePolicy
  }
  colorspace: RasterColorspace
  resolutionDpi: RasterResolutionDpi
  leaveSingleJpegUnchanged: boolean
}

export interface RasterizedPageResult {
  pageNumber: number
  jpegBytes: Uint8Array
  widthPt: number
  heightPt: number
  pixelWidth: number
  pixelHeight: number
  effectiveColorspace: 'rgb' | 'cmyk' | 'grayscale'
  unchangedSingleJpeg: boolean
}

export const RASTERIZER_SETTINGS_STORAGE_KEY = 'sidandi_rasterizer_settings_v1'

export const DEFAULT_RASTERIZER_SETTINGS: RasterizerSettings = {
  grayscaleQuality: 'minimum',
  colorQuality: 'minimum',
  format: 'baseline_standard',
  colorManagement: {
    rgb: 'embed',
    cmyk: 'off',
    grayscale: 'off',
  },
  colorspace: 'cmyk',
  resolutionDpi: 300,
  leaveSingleJpegUnchanged: true,
}

export const JPEG_QUALITY_OPTIONS: ReadonlyArray<{ value: JpegQualityPreset; label: string }> = [
  { value: 'minimum', label: 'JPEG (Quality : Minimum)' },
  { value: 'low', label: 'JPEG (Quality : Low)' },
  { value: 'medium', label: 'JPEG (Quality : Medium)' },
  { value: 'high', label: 'JPEG (Quality : High)' },
  { value: 'maximum', label: 'JPEG (Quality : Maximum)' },
]

export const JPEG_FORMAT_OPTIONS: ReadonlyArray<{ value: JpegFormatMode; label: string }> = [
  { value: 'baseline_standard', label: 'Baseline (Standard)' },
  { value: 'baseline_optimized', label: 'Baseline Optimized' },
  { value: 'progressive', label: 'Progressive' },
]

export const COLOR_PROFILE_POLICY_OPTIONS: ReadonlyArray<{ value: ColorProfilePolicy; label: string }> = [
  { value: 'embed', label: 'Embed profile' },
  { value: 'off', label: 'Off' },
]

export const RASTER_COLORSPACE_OPTIONS: ReadonlyArray<{ value: RasterColorspace; label: string }> = [
  { value: 'auto', label: 'Determine Automatically' },
  { value: 'rgb', label: 'Color: RGB' },
  { value: 'cmyk', label: 'Color: CMYK' },
  { value: 'grayscale', label: 'Grayscale' },
]

export const RASTER_RESOLUTION_OPTIONS: ReadonlyArray<{ value: RasterResolutionDpi; label: string }> = [
  { value: 72, label: '72 pixels/inch' },
  { value: 96, label: '96 pixels/inch' },
  { value: 115, label: '115 pixels/inch (Ringkas)' },
  { value: 150, label: '150 pixels/inch' },
  { value: 200, label: '200 pixels/inch' },
  { value: 300, label: '300 pixels/inch' },
  { value: 600, label: '600 pixels/inch' },
]

const VALID_QUALITY_PRESETS = new Set<JpegQualityPreset>([
  'minimum',
  'low',
  'medium',
  'high',
  'maximum',
])
const VALID_FORMAT_MODES = new Set<JpegFormatMode>([
  'baseline_standard',
  'baseline_optimized',
  'progressive',
])
const VALID_PROFILE_POLICIES = new Set<ColorProfilePolicy>(['embed', 'off'])
const VALID_COLORSPACES = new Set<RasterColorspace>(['auto', 'rgb', 'cmyk', 'grayscale'])
const VALID_DPIS = new Set<RasterResolutionDpi>([72, 96, 115, 150, 200, 300, 600])

const MAX_CANVAS_SIDE_PX = 5200

export function resolveJpegQualityNumber(
  preset: JpegQualityPreset,
  format: JpegFormatMode = 'baseline_standard'
): number {
  const baseMap: Record<JpegQualityPreset, number> = {
    minimum: 0.22,
    low: 0.4,
    medium: 0.62,
    high: 0.8,
    maximum: 0.94,
  }
  const base = baseMap[preset] ?? 0.22
  if (format === 'baseline_optimized') {
    return Math.max(0.15, Number((base - 0.03).toFixed(2)))
  }
  return base
}

export function normalizeRasterizerSettings(raw: unknown): RasterizerSettings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cm =
    src.colorManagement && typeof src.colorManagement === 'object'
      ? (src.colorManagement as Record<string, unknown>)
      : {}

  const grayscaleQuality = VALID_QUALITY_PRESETS.has(src.grayscaleQuality as JpegQualityPreset)
    ? (src.grayscaleQuality as JpegQualityPreset)
    : DEFAULT_RASTERIZER_SETTINGS.grayscaleQuality
  const colorQuality = VALID_QUALITY_PRESETS.has(src.colorQuality as JpegQualityPreset)
    ? (src.colorQuality as JpegQualityPreset)
    : DEFAULT_RASTERIZER_SETTINGS.colorQuality
  const format = VALID_FORMAT_MODES.has(src.format as JpegFormatMode)
    ? (src.format as JpegFormatMode)
    : DEFAULT_RASTERIZER_SETTINGS.format
  const colorspace = VALID_COLORSPACES.has(src.colorspace as RasterColorspace)
    ? (src.colorspace as RasterColorspace)
    : DEFAULT_RASTERIZER_SETTINGS.colorspace
  const parsedDpi = Number(src.resolutionDpi) as RasterResolutionDpi
  const resolutionDpi = VALID_DPIS.has(parsedDpi)
    ? parsedDpi
    : DEFAULT_RASTERIZER_SETTINGS.resolutionDpi

  return {
    grayscaleQuality,
    colorQuality,
    format,
    colorManagement: {
      rgb: VALID_PROFILE_POLICIES.has(cm.rgb as ColorProfilePolicy)
        ? (cm.rgb as ColorProfilePolicy)
        : DEFAULT_RASTERIZER_SETTINGS.colorManagement.rgb,
      cmyk: VALID_PROFILE_POLICIES.has(cm.cmyk as ColorProfilePolicy)
        ? (cm.cmyk as ColorProfilePolicy)
        : DEFAULT_RASTERIZER_SETTINGS.colorManagement.cmyk,
      grayscale: VALID_PROFILE_POLICIES.has(cm.grayscale as ColorProfilePolicy)
        ? (cm.grayscale as ColorProfilePolicy)
        : DEFAULT_RASTERIZER_SETTINGS.colorManagement.grayscale,
    },
    colorspace,
    resolutionDpi,
    leaveSingleJpegUnchanged:
      typeof src.leaveSingleJpegUnchanged === 'boolean'
        ? src.leaveSingleJpegUnchanged
        : DEFAULT_RASTERIZER_SETTINGS.leaveSingleJpegUnchanged,
  }
}

export function loadStoredRasterizerSettings(): RasterizerSettings {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_RASTERIZER_SETTINGS
    const raw = localStorage.getItem(RASTERIZER_SETTINGS_STORAGE_KEY)
    if (!raw) return DEFAULT_RASTERIZER_SETTINGS
    return normalizeRasterizerSettings(JSON.parse(raw))
  } catch {
    return DEFAULT_RASTERIZER_SETTINGS
  }
}

export function saveStoredRasterizerSettings(settings: RasterizerSettings): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      RASTERIZER_SETTINGS_STORAGE_KEY,
      JSON.stringify(normalizeRasterizerSettings(settings))
    )
  } catch {
    // Abaikan jika storage diblokir browser
  }
}

export function formatRasterizerSummary(settings: RasterizerSettings): string {
  const csLabel =
    settings.colorspace === 'cmyk'
      ? 'CMYK'
      : settings.colorspace === 'rgb'
        ? 'RGB'
        : settings.colorspace === 'grayscale'
          ? 'Grayscale'
          : 'Auto'
  const qTarget = settings.colorspace === 'grayscale' ? settings.grayscaleQuality : settings.colorQuality
  const qLabel = qTarget.charAt(0).toUpperCase() + qTarget.slice(1)
  return `${csLabel} · ${settings.resolutionDpi} DPI · Quality: ${qLabel}`
}

/**
 * Menyuntikkan atau memperbarui segmen JFIF APP0 DPI (units=1 pixels/inch, Xdensity, Ydensity)
 * pada buffer JPEG agar metadata resolusi sesuai dengan pengaturan DPI yang dipilih.
 */
export function patchJpegDpiHeader(jpegBytes: Uint8Array, dpi: number): Uint8Array {
  if (jpegBytes.byteLength < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes
  }
  const clampedDpi = Math.max(36, Math.min(1200, Math.round(dpi || 300)))
  const hi = (clampedDpi >> 8) & 0xff
  const lo = clampedDpi & 0xff

  // Cek apakah APP0 JFIF ("FF E0 len_hi len_lo 'J' 'F' 'I' 'F' 00 ...") ada di offset 2
  const hasJfifApp0 =
    jpegBytes.byteLength >= 20 &&
    jpegBytes[2] === 0xff &&
    jpegBytes[3] === 0xe0 &&
    jpegBytes[6] === 0x4a && // J
    jpegBytes[7] === 0x46 && // F
    jpegBytes[8] === 0x49 && // I
    jpegBytes[9] === 0x46 && // F
    jpegBytes[10] === 0x00

  if (hasJfifApp0) {
    const out = jpegBytes.slice()
    out[13] = 1 // units = dots/inch
    out[14] = hi
    out[15] = lo
    out[16] = hi
    out[17] = lo
    return out
  }

  // Sisipkan segmen JFIF APP0 standar 18 byte (0xFF 0xE0 + length 16 + payload 14) tepat setelah SOI
  const app0 = new Uint8Array([
    0xff,
    0xe0,
    0x00,
    0x10,
    0x4a,
    0x46,
    0x49,
    0x46,
    0x00,
    0x01,
    0x01,
    0x01,
    hi,
    lo,
    hi,
    lo,
    0x00,
    0x00,
  ])
  const out = new Uint8Array(2 + app0.byteLength + (jpegBytes.byteLength - 2))
  out.set(jpegBytes.subarray(0, 2), 0)
  out.set(app0, 2)
  out.set(jpegBytes.subarray(2), 2 + app0.byteLength)
  return out
}

/**
 * Mendeteksi cepat apakah kanvas RGBA hanya berisi warna abu-abu/monokrom (dipakai saat Colorspace = Determine Automatically).
 */
export function detectImageIsGrayscale(rgba: Uint8ClampedArray): boolean {
  const pixelCount = Math.floor(rgba.length / 4)
  if (pixelCount === 0) return true
  const stride = Math.max(1, Math.floor(pixelCount / 15000)) * 4
  for (let i = 0; i + 2 < rgba.length; i += stride) {
    const r = rgba[i]!
    const g = rgba[i + 1]!
    const b = rgba[i + 2]!
    if (
      Math.abs(r - g) > 6 ||
      Math.abs(g - b) > 6 ||
      Math.abs(r - b) > 6
    ) {
      return false
    }
  }
  return true
}

/**
 * Menerapkan simulasi transformasi Colorspace ke buffer RGBA 8-bit in-place.
 * - grayscale: konversi luminance ITU-R BT.601
 * - cmyk: simulasi ink separation CMYK gamut cetak (biru/cyan neon agak meredup + nada kertas scan tipis bila CMYK profile Off)
 * - rgb: tidak diubah
 */
export function applyColorspaceTransformToRgba(
  rgba: Uint8ClampedArray,
  mode: 'rgb' | 'cmyk' | 'grayscale',
  cmykEmbedProfile: boolean
): void {
  if (mode === 'rgb') return

  if (mode === 'grayscale') {
    for (let i = 0; i + 2 < rgba.length; i += 4) {
      const y = Math.round(0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!)
      rgba[i] = y
      rgba[i + 1] = y
      rgba[i + 2] = y
    }
    return
  }

  // CMYK print ink simulation (menjaga teks hitam tetap tajam, meredam gamut RGB neon ke CMYK)
  const warmR = 250
  const warmG = 246
  const warmB = 236

  for (let i = 0; i + 2 < rgba.length; i += 4) {
    const r = rgba[i]!
    const g = rgba[i + 1]!
    const b = rgba[i + 2]!

    const rn = r / 255
    const gn = g / 255
    const bn = b / 255
    const maxCh = Math.max(rn, gn, bn)

    if (maxCh <= 0.04) {
      // Hitam pekat tetap terjaga kontrasnya
      continue
    }

    const k = 1 - maxCh
    const invK = maxCh
    const c = (1 - rn - k) / invK
    const m = (1 - gn - k) / invK
    const y = (1 - bn - k) / invK

    // CMYK ink absorption: cyan menyerap red sebagian, magenta meredam green, yellow sedikit lebih hangat
    const outR = (1 - Math.min(1, c * 0.94 + m * 0.06)) * (1 - k * 0.98)
    const outG = (1 - Math.min(1, m * 0.91 + c * 0.08 + y * 0.03)) * (1 - k * 0.98)
    const outB = (1 - Math.min(1, y * 0.92 + m * 0.08 + c * 0.04)) * (1 - k * 0.98)

    let nr = Math.round(Math.max(0, Math.min(255, outR * 255)))
    let ng = Math.round(Math.max(0, Math.min(255, outG * 255)))
    let nb = Math.round(Math.max(0, Math.min(255, outB * 255)))

    if (!cmykEmbedProfile) {
      // Saat Color Management CMYK = Off, area kertas putih terpengaruh warm tone tipis ala hasil cetak/scan
      const paperWeight = Math.max(0, 1 - k * 2.2) * 0.42
      if (paperWeight > 0.01) {
        nr = Math.round(nr * (1 - paperWeight) + (nr * warmR) / 255 * paperWeight)
        ng = Math.round(ng * (1 - paperWeight) + (ng * warmG) / 255 * paperWeight)
        nb = Math.round(nb * (1 - paperWeight) + (nb * warmB) / 255 * paperWeight)
      }
    }

    rgba[i] = nr
    rgba[i + 1] = ng
    rgba[i + 2] = nb
  }
}

/**
 * Mendeteksi halaman PDF yang hanya berisi tepat satu gambar JPEG (/DCTDecode) tanpa font teks.
 * Mengembalikan map 1-based pageNumber -> raw JPEG bytes + ukuran halaman (pt).
 */
export async function extractSingleFullPageJpegPages(
  pdfBytes: Uint8Array
): Promise<Map<number, { jpegBytes: Uint8Array; widthPt: number; heightPt: number }>> {
  const result = new Map<number, { jpegBytes: Uint8Array; widthPt: number; heightPt: number }>()
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true })
    const pages = doc.getPages()

    for (let idx = 0; idx < pages.length; idx++) {
      const page = pages[idx]!
      const resources = page.node.Resources()
      if (!(resources instanceof PDFDict)) continue

      // Jika halaman memiliki resource /Font, berarti ada teks vektor -> bukan gambar JPEG tunggal murni
      const fontRes = resources.lookupMaybe(PDFName.of('Font'), PDFDict)
      if (fontRes && fontRes.keys().length > 0) continue

      const xObjDict = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
      if (!xObjDict) continue
      const xObjKeys = xObjDict.keys()
      if (xObjKeys.length !== 1) continue

      const rawXObj = doc.context.lookup(xObjDict.get(xObjKeys[0]!))
      if (!(rawXObj instanceof PDFRawStream)) continue

      const subtype = rawXObj.dict.lookup(PDFName.of('Subtype'))
      if (subtype !== PDFName.of('Image')) continue

      const filter = rawXObj.dict.lookup(PDFName.of('Filter'))
      let isDct = filter === PDFName.of('DCTDecode')
      if (!isDct && filter instanceof PDFArray && filter.size() === 1) {
        isDct = filter.get(0) === PDFName.of('DCTDecode')
      }
      if (!isDct) continue

      const jpegBytes = rawXObj.contents
      if (
        !jpegBytes ||
        jpegBytes.byteLength < 100 ||
        jpegBytes[0] !== 0xff ||
        jpegBytes[1] !== 0xd8
      ) {
        continue
      }

      const size = page.getSize()
      result.set(idx + 1, {
        jpegBytes: new Uint8Array(jpegBytes),
        widthPt: size.width,
        heightPt: size.height,
      })
    }
  } catch {
    // Jika inspeksi PDF gagal, fall back ke rasterisasi canvas normal per halaman
  }
  return result
}

/**
 * Meraster seluruh halaman PDF menjadi JPEG per halaman di browser menggunakan Save As JPEG Settings.
 */
export async function rasterizePdfWithSettings(
  pdfBytes: Uint8Array,
  settingsInput?: Partial<RasterizerSettings>,
  callbacks?: {
    signal?: AbortSignal
    onPageProgress?: (completedPages: number, totalPages: number) => void
  }
): Promise<RasterizedPageResult[]> {
  if (typeof document === 'undefined') {
    throw new Error('Rasterisasi PDF hanya dapat dijalankan di browser.')
  }
  if (callbacks?.signal?.aborted) {
    throw new DOMException('Proses rasterisasi dibatalkan.', 'AbortError')
  }

  const settings = normalizeRasterizerSettings({
    ...DEFAULT_RASTERIZER_SETTINGS,
    ...settingsInput,
    colorManagement: {
      ...DEFAULT_RASTERIZER_SETTINGS.colorManagement,
      ...settingsInput?.colorManagement,
    },
  })

  const singleJpegMap = settings.leaveSingleJpegUnchanged
    ? await extractSingleFullPageJpegPages(pdfBytes)
    : new Map<number, { jpegBytes: Uint8Array; widthPt: number; heightPt: number }>()

  const pdfjsLib = await import('pdfjs-dist')
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`
  }

  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() })
  try {
    const pdfDoc = await loadingTask.promise
    const totalPages = pdfDoc.numPages
    const results: RasterizedPageResult[] = []

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (callbacks?.signal?.aborted) {
        throw new DOMException('Proses rasterisasi dibatalkan.', 'AbortError')
      }

      const passthrough = singleJpegMap.get(pageNum)
      if (passthrough) {
        results.push({
          pageNumber: pageNum,
          jpegBytes: passthrough.jpegBytes,
          widthPt: passthrough.widthPt,
          heightPt: passthrough.heightPt,
          pixelWidth: Math.round((passthrough.widthPt / 72) * settings.resolutionDpi),
          pixelHeight: Math.round((passthrough.heightPt / 72) * settings.resolutionDpi),
          effectiveColorspace: settings.colorspace === 'auto' ? 'rgb' : settings.colorspace,
          unchangedSingleJpeg: true,
        })
        callbacks?.onPageProgress?.(pageNum, totalPages)
        continue
      }

      const page = await pdfDoc.getPage(pageNum)
      const canvas = document.createElement('canvas')
      try {
        const baseVp = page.getViewport({ scale: 1 })
        const targetScale = settings.resolutionDpi / 72
        const rawW = baseVp.width * targetScale
        const rawH = baseVp.height * targetScale
        const longestSide = Math.max(rawW, rawH)
        const clampRatio = longestSide > MAX_CANVAS_SIDE_PX ? MAX_CANVAS_SIDE_PX / longestSide : 1
        const safeScale = targetScale * clampRatio
        const renderVp = page.getViewport({ scale: safeScale })

        canvas.width = Math.max(1, Math.round(renderVp.width))
        canvas.height = Math.max(1, Math.round(renderVp.height))
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
        if (!ctx) {
          throw new Error(`Canvas 2D tidak tersedia saat meraster halaman ${pageNum}.`)
        }

        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)

        await page.render({ canvas, canvasContext: ctx, viewport: renderVp }).promise
        if (callbacks?.signal?.aborted) {
          throw new DOMException('Proses rasterisasi dibatalkan.', 'AbortError')
        }

        let effectiveColorspace: 'rgb' | 'cmyk' | 'grayscale' =
          settings.colorspace === 'auto' ? 'rgb' : settings.colorspace

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        if (settings.colorspace === 'auto') {
          effectiveColorspace = detectImageIsGrayscale(imgData.data) ? 'grayscale' : 'rgb'
        }

        if (effectiveColorspace !== 'rgb') {
          applyColorspaceTransformToRgba(
            imgData.data,
            effectiveColorspace,
            settings.colorManagement.cmyk === 'embed'
          )
          ctx.putImageData(imgData, 0, 0)
        }

        const chosenPreset =
          effectiveColorspace === 'grayscale' ? settings.grayscaleQuality : settings.colorQuality
        const jpegQuality = resolveJpegQualityNumber(chosenPreset, settings.format)

        const jpegBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', jpegQuality)
        )
        if (!jpegBlob) {
          throw new Error(`Gagal mengodekan halaman ${pageNum} ke JPEG.`)
        }
        const rawJpeg = new Uint8Array(await jpegBlob.arrayBuffer())
        const effectiveDpi = Math.round(settings.resolutionDpi * clampRatio)
        const patchedJpeg = patchJpegDpiHeader(rawJpeg, effectiveDpi)

        results.push({
          pageNumber: pageNum,
          jpegBytes: patchedJpeg,
          widthPt: baseVp.width,
          heightPt: baseVp.height,
          pixelWidth: canvas.width,
          pixelHeight: canvas.height,
          effectiveColorspace,
          unchangedSingleJpeg: false,
        })
        callbacks?.onPageProgress?.(pageNum, totalPages)
      } finally {
        try {
          page.cleanup()
        } catch {
          // Abaikan
        }
        canvas.width = 0
        canvas.height = 0
      }

      // Beri kesempatan event loop / GC antar halaman
      await new Promise((r) => setTimeout(r, 0))
    }

    return results
  } finally {
    await loadingTask.destroy().catch(() => {})
  }
}

/**
 * Menyusun PDF datar (flattened) dari kumpulan halaman JPEG hasil rasterisasi.
 */
export async function buildPdfFromRasterPages(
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

function sanitizeZipPathSegment(raw: string, fallback = 'dokumen'): string {
  const clean = String(raw || '')
    .replace(/[\\/:*?"<>|\0]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clean || fallback
}

/**
 * Mengemas halaman-halaman JPEG hasil rasterisasi ke arsip ZIP deterministik.
 */
export function buildRasterJpegZip(
  files: Array<{ baseName: string; pages: Array<{ pageNumber: number; jpegBytes: Uint8Array }> }>
): Uint8Array {
  const zip = new PizZip()
  const multiFile = files.length > 1
  for (const file of files) {
    const cleanBase = sanitizeZipPathSegment(file.baseName, 'dokumen')
    const padWidth = Math.max(2, String(file.pages.length).length)
    for (const pg of file.pages) {
      const pageLabel = String(pg.pageNumber).padStart(padWidth, '0')
      const entryPath = multiFile
        ? `${cleanBase}/${cleanBase}_p${pageLabel}.jpg`
        : `${cleanBase}_p${pageLabel}.jpg`
      zip.file(entryPath, pg.jpegBytes)
    }
  }
  normalizeZipTimestamps(zip)
  return zip.generate({ type: 'uint8array' })
}
