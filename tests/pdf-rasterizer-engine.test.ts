// Unit Tests untuk Engine Rasterizer PDF -> JPEG ("Save As JPEG Settings" ala Adobe Acrobat)
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import PizZip from 'pizzip'
import {
  applyColorspaceTransformToRgba,
  buildPdfFromRasterPages,
  buildRasterJpegZip,
  DEFAULT_RASTERIZER_SETTINGS,
  detectImageIsGrayscale,
  extractSingleFullPageJpegPages,
  normalizeRasterizerSettings,
  patchJpegDpiHeader,
  resolveJpegQualityNumber,
} from '../src/features/rasterizer/pdfRasterizerEngine.ts'

// JPEG baseline 1x1 pixel putih valid untuk uji embedJpg / extractSingleFullPageJpegPages
const TINY_VALID_1X1_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x03, 0x02, 0x02, 0x03, 0x02, 0x02, 0x03,
  0x03, 0x03, 0x03, 0x04, 0x03, 0x03, 0x04, 0x05, 0x08, 0x05, 0x05, 0x04, 0x04, 0x05, 0x0a, 0x07,
  0x07, 0x06, 0x08, 0x0c, 0x0a, 0x0c, 0x0c, 0x0b, 0x0a, 0x0b, 0x0b, 0x0d, 0x0e, 0x12, 0x10, 0x0d,
  0x0e, 0x11, 0x0e, 0x0b, 0x0b, 0x10, 0x16, 0x10, 0x11, 0x13, 0x14, 0x15, 0x15, 0x15, 0x0c, 0x0f,
  0x17, 0x18, 0x16, 0x14, 0x18, 0x12, 0x14, 0x15, 0x14, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
  0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
  0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
  0x00, 0x7f, 0x00, 0xff, 0xd9,
])

describe('PDF Rasterizer Engine (Save As JPEG Settings)', () => {
  it('1. DEFAULT_RASTERIZER_SETTINGS sesuai preset Acrobat Save As JPEG Settings', () => {
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.grayscaleQuality, 'minimum')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.colorQuality, 'minimum')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.format, 'baseline_standard')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.colorManagement.rgb, 'embed')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.colorManagement.cmyk, 'off')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.colorManagement.grayscale, 'off')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.colorspace, 'cmyk')
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.resolutionDpi, 300)
    assert.equal(DEFAULT_RASTERIZER_SETTINGS.leaveSingleJpegUnchanged, true)
    assert.ok(resolveJpegQualityNumber('minimum') < resolveJpegQualityNumber('maximum'))
  })

  it('2. normalizeRasterizerSettings menangani payload invalid dengan fallback aman', () => {
    const normalized = normalizeRasterizerSettings({
      grayscaleQuality: 'invalid',
      colorQuality: 'high',
      resolutionDpi: 999,
      colorspace: 'rgb',
      colorManagement: { rgb: 'off', cmyk: 'bogus', grayscale: 'embed' },
      leaveSingleJpegUnchanged: false,
    })
    assert.equal(normalized.grayscaleQuality, 'minimum')
    assert.equal(normalized.colorQuality, 'high')
    assert.equal(normalized.resolutionDpi, 300)
    assert.equal(normalized.colorspace, 'rgb')
    assert.equal(normalized.colorManagement.rgb, 'off')
    assert.equal(normalized.colorManagement.cmyk, 'off')
    assert.equal(normalized.colorManagement.grayscale, 'embed')
    assert.equal(normalized.leaveSingleJpegUnchanged, false)
  })

  it('3. patchJpegDpiHeader menyuntikkan / memperbarui DPI JFIF APP0 (300 DPI = 0x01 0x2C)', () => {
    // Patch buffer yang sudah memiliki JFIF APP0
    const patched = patchJpegDpiHeader(TINY_VALID_1X1_JPEG, 300)
    assert.equal(patched[13], 1) // dots per inch
    assert.equal((patched[14]! << 8) | patched[15]!, 300)
    assert.equal((patched[16]! << 8) | patched[17]!, 300)

    // Patch buffer tanpa JFIF APP0 (langsung SOI + DQT)
    const noApp0 = new Uint8Array(2 + (TINY_VALID_1X1_JPEG.length - 20))
    noApp0.set([0xff, 0xd8], 0)
    noApp0.set(TINY_VALID_1X1_JPEG.subarray(20), 2)
    const inserted = patchJpegDpiHeader(noApp0, 150)
    assert.equal(inserted[2], 0xff)
    assert.equal(inserted[3], 0xe0)
    assert.equal((inserted[14]! << 8) | inserted[15]!, 150)
    assert.equal((inserted[16]! << 8) | inserted[17]!, 150)
  })

  it('4. detectImageIsGrayscale & applyColorspaceTransformToRgba bekerja sesuai Colorspace', () => {
    const grayRgba = new Uint8ClampedArray([120, 120, 120, 255, 240, 241, 239, 255])
    const colorRgba = new Uint8ClampedArray([255, 255, 255, 255, 30, 120, 240, 255])
    assert.equal(detectImageIsGrayscale(grayRgba), true)
    assert.equal(detectImageIsGrayscale(colorRgba), false)

    // RGB mode -> no-op
    const rgbCopy = colorRgba.slice()
    applyColorspaceTransformToRgba(rgbCopy, 'rgb', true)
    assert.deepEqual(rgbCopy, colorRgba)

    // Grayscale mode -> R === G === B
    const gsCopy = colorRgba.slice()
    applyColorspaceTransformToRgba(gsCopy, 'grayscale', false)
    assert.equal(gsCopy[4], gsCopy[5])
    assert.equal(gsCopy[5], gsCopy[6])

    // CMYK mode dengan CMYK Profile Off -> white paper sedikit warm & warna biru agak termute
    const cmykCopy = colorRgba.slice()
    applyColorspaceTransformToRgba(cmykCopy, 'cmyk', false)
    assert.ok(cmykCopy[0]! >= cmykCopy[2]!)
    assert.notDeepEqual(cmykCopy, colorRgba)
  })

  it('5. extractSingleFullPageJpegPages mendeteksi halaman JPEG tunggal tanpa teks & mem-bypass halaman ber-font', async () => {
    const doc = await PDFDocument.create()
    // Page 1: single full-page JPEG image (no fonts)
    const p1 = doc.addPage([595, 842])
    const img = await doc.embedJpg(TINY_VALID_1X1_JPEG)
    p1.drawImage(img, { x: 0, y: 0, width: 595, height: 842 })

    // Page 2: text + image (has /Font resource) -> harus diraster ulang
    const p2 = doc.addPage([595, 842])
    p2.drawText('Dokumen CV Tenaga Ahli', { x: 40, y: 760, size: 12 })
    p2.drawImage(img, { x: 40, y: 600, width: 100, height: 100 })

    const pdfBytes = await doc.save()
    const map = await extractSingleFullPageJpegPages(pdfBytes)
    assert.equal(map.has(1), true)
    assert.equal(map.has(2), false)
    assert.equal(map.get(1)!.jpegBytes[0], 0xff)
    assert.equal(map.get(1)!.jpegBytes[1], 0xd8)
  })

  it('6. buildPdfFromRasterPages & buildRasterJpegZip menghasilkan PDF valid dan arsip ZIP deterministik', async () => {
    const outPdf = await buildPdfFromRasterPages([
      { jpegBytes: TINY_VALID_1X1_JPEG, widthPt: 595.28, heightPt: 841.89 },
      { jpegBytes: TINY_VALID_1X1_JPEG, widthPt: 595.28, heightPt: 841.89 },
    ])
    assert.equal(Buffer.from(outPdf.slice(0, 4)).toString('ascii'), '%PDF')
    const reloaded = await PDFDocument.load(outPdf)
    assert.equal(reloaded.getPageCount(), 2)

    const zipBytes = buildRasterJpegZip([
      {
        baseName: 'CV Contoh',
        pages: [
          { pageNumber: 1, jpegBytes: TINY_VALID_1X1_JPEG },
          { pageNumber: 2, jpegBytes: TINY_VALID_1X1_JPEG },
        ],
      },
    ])
    const zip = new PizZip(zipBytes)
    assert.ok(zip.file('CV Contoh_p01.jpg'))
    assert.ok(zip.file('CV Contoh_p02.jpg'))
  })
})
