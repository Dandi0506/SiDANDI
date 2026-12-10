// Gate BDL-2 — Unit Tests untuk Smart Tender Bundle Engine (BDL-ENG-01..04)
// Pure non-live: ZERO DB I/O, ZERO network I/O.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { PDFDocument, PDFName } from 'pdf-lib'
import {
  buildStructuredTenderZip,
  convertDocxBatchThrottled,
  extractReferenceYear,
  formatDataDiriFileName,
  formatExpertBundleFolderName,
  formatRefBundleFileName,
  mergePdfsWithBookmarks,
  runBundlePreFlightCheck,
  sortReferencesNewestFirst,
  type ExpertBundleItem,
} from '../src/features/bundle/tenderBundleEngine.ts'

async function makeSamplePdfBytes(pageCount = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842])
  }
  return await doc.save()
}

describe('Gate BDL-2 — Smart Tender Bundle Engine (BDL-ENG-01..04)', () => {
  it('BDL-ENG-01: format penamaan folder & berkas mengikuti pola acuan perusahaan', () => {
    assert.equal(
      formatExpertBundleFolderName({
        orderNo: 1,
        jabatan: 'Ketua Tim',
        keahlian: 'Ahli Geoteknik',
        employeeName: 'Kharan Parisyi Subagja',
      }),
      '01. Ketua Tim (Ahli Geoteknik) - Kharan Parisyi Subagja'
    )
    assert.equal(
      formatExpertBundleFolderName({
        orderNo: 12,
        jabatan: 'Ahli K3',
        employeeName: 'Budi Santoso',
      }),
      '12. Ahli K3 - Budi Santoso'
    )
    assert.equal(formatRefBundleFileName('Kharan Parisyi Subagja'), 'Ref TL Kharan Parisyi Subagja.pdf')
    assert.equal(formatDataDiriFileName('Kharan Parisyi Subagja'), 'Data Kharan Parisyi Subagja.pdf')
  })

  it('BDL-ENG-02: mergePdfsWithBookmarks menghasilkan %PDF valid, Outlines/Bookmarks, 00_Daftar_Isi, dan melewati PDF rusak/ber-password tanpa crash', async () => {
    const drhPdf = await makeSamplePdfBytes(2)
    const dataPdf = await makeSamplePdfBytes(3)
    const ref1Pdf = await makeSamplePdfBytes(1)
    const corruptPdf = new Uint8Array(Buffer.from('NOT_A_VALID_PDF_PASSWORD_LOCKED'))

    const result = await mergePdfsWithBookmarks(
      [
        { title: '01. DRH / CV — Kharan', fileName: '01. DRH.pdf', pdfBytes: drhPdf },
        { title: 'Data Identitas & SKK', fileName: 'Data Kharan.pdf', pdfBytes: dataPdf },
        {
          title: 'Surat Referensi Kerja',
          fileName: 'Ref TL Kharan.pdf',
          pdfBytes: new Uint8Array(0),
          children: [
            { title: '2024 DED Jalan', fileName: '2024 DED Jalan.pdf', pdfBytes: ref1Pdf },
            { title: '2023 Berkas Terkunci', fileName: '2023_Locked.pdf', pdfBytes: corruptPdf },
          ],
        },
      ],
      {
        includeToc: true,
        bundleTitle: 'Paket Tenaga Ahli Geoteknik',
        projectName: 'Pengawasan Jalan Paket 2',
      }
    )

    // Harus diawali %PDF
    assert.equal(Buffer.from(result.pdfBytes.slice(0, 4)).toString('ascii'), '%PDF')
    // Total halaman = 1 (Daftar Isi) + 2 (DRH) + 3 (Data) + 1 (Ref1) = 7 halaman
    assert.equal(result.totalPages, 7)
    // Outlines/Bookmarks terpasang di catalog PDF
    assert.ok(result.bookmarkCount >= 5)
    const reloaded = await PDFDocument.load(result.pdfBytes, { ignoreEncryption: true })
    assert.ok(reloaded.catalog.get(PDFName.of('Outlines')))
    // Berkas rusak/terkunci dilewati dengan warning spesifik nama file tanpa crash
    assert.deepEqual(result.skippedFiles, ['2023_Locked.pdf'])
    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0]!, /2023_Locked\.pdf/)
  })

  it('BDL-ENG-03: buildStructuredTenderZip menghasilkan hirarki folder acuan & timestamp deterministik', async () => {
    const drhPdf = await makeSamplePdfBytes(1)
    const dataPdf = await makeSamplePdfBytes(2)
    const refPdf = await makeSamplePdfBytes(1)
    const dummyDocx = new Uint8Array(Buffer.from('PK\x03\x04_DOCX_SAMPLE'))
    const dummyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    const expert: ExpertBundleItem = {
      id: 'exp-1',
      orderNo: 1,
      jabatan: 'Ketua Tim',
      keahlian: 'Ahli Geoteknik',
      employeeId: 'emp-1',
      employeeName: 'Kharan Parisyi Subagja',
      drhDocxBytes: dummyDocx,
      drhPdfBytes: drhPdf,
      dataDiriPdfBytes: dataPdf,
      ttdPngBytes: dummyPng,
      references: [
        {
          id: 'ref-1',
          title: '2024 DED Jalan Purwakarta',
          fileName: '2024 DED Jalan Purwakarta.docx',
          docxBytes: dummyDocx,
          pdfBytes: refPdf,
        },
      ],
    }

    const zip1 = await buildStructuredTenderZip({
      experts: [expert],
      projectName: 'Paket Pengawasan 2026',
      includeToc: true,
      includeMergedPdfPerExpert: true,
    })
    const zip2 = await buildStructuredTenderZip({
      experts: [expert],
      projectName: 'Paket Pengawasan 2026',
      includeToc: true,
      includeMergedPdfPerExpert: true,
    })

    const baseFolder = '01. Ketua Tim (Ahli Geoteknik) - Kharan Parisyi Subagja'
    assert.ok(zip1.entryPaths.includes('00_Daftar_Isi.pdf'))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/${baseFolder}.docx`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/${baseFolder}.pdf`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/Data Kharan Parisyi Subagja.pdf`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/Ref TL Kharan Parisyi Subagja.pdf`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/Ttd Kharan Parisyi Subagja.png`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/Ref/2024 DED Jalan Purwakarta.docx`))
    assert.ok(zip1.entryPaths.includes(`${baseFolder}/Ref/2024 DED Jalan Purwakarta.pdf`))

    // Deterministik byte-for-byte
    const h1 = crypto.createHash('sha256').update(zip1.zipBytes).digest('hex')
    const h2 = crypto.createHash('sha256').update(zip2.zipBytes).digest('hex')
    assert.equal(h1, h2)
  })

  it('BDL-ENG-04: runBundlePreFlightCheck & convertDocxBatchThrottled memverifikasi slot wajib, batas 10MB/25MB, & concurrency max 2', async () => {
    const pre1 = runBundlePreFlightCheck(
      [
        {
          id: 'exp-1',
          orderNo: 1,
          jabatan: 'Ketua Tim',
          keahlian: 'Geoteknik',
          employeeId: 'emp-1',
          employeeName: 'Kharan',
          dataDiriEstimatedBytes: 11 * 1024 * 1024, // 11 MB
          references: [],
        },
      ],
      { sizeLimitMb: 10 }
    )

    assert.equal(pre1.canExport, false) // DRH utama kosong
    assert.equal(pre1.missingRequired.length, 1)
    assert.equal(pre1.exceedsSizeLimit, true) // 11 MB > 10 MB
    assert.ok(pre1.warnings.some((w) => w.message.includes('10 MB')))

    // Cek batas 25 MB tidak melampaui limit
    const pre2 = runBundlePreFlightCheck(
      [
        {
          id: 'exp-1',
          orderNo: 1,
          jabatan: 'Ketua Tim',
          keahlian: 'Geoteknik',
          employeeId: 'emp-1',
          employeeName: 'Kharan',
          drhPdfBytes: new Uint8Array(1024),
          dataDiriEstimatedBytes: 11 * 1024 * 1024,
          references: [{ id: 'r1', title: 'Ref 1', fileName: 'Ref 1.docx', docxBytes: new Uint8Array(2048) }],
        },
      ],
      { sizeLimitMb: 25 }
    )
    assert.equal(pre2.canExport, true)
    assert.equal(pre2.exceedsSizeLimit, false)
    assert.equal(pre2.readyPdfCount, 2)
    assert.equal(pre2.needsConversionCount, 1)

    // Cek throttled batch conversion max 2 concurrent
    let active = 0
    let maxActive = 0
    const jobs = Array.from({ length: 5 }, (_, i) => ({
      label: `Doc ${i + 1}`,
      docxBytes: new Uint8Array([0x50, 0x4b, i]),
    }))
    const batchOut = await convertDocxBatchThrottled(
      jobs,
      async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((r) => setTimeout(r, 15))
        active -= 1
        return new Uint8Array(Buffer.from('%PDF-1.4 ok'))
      },
      { concurrency: 2 }
    )
    assert.equal(batchOut.length, 5)
    assert.ok(maxActive <= 2, `Expected max concurrency <= 2, got ${maxActive}`)
  })

  it('BDL-ENG-05: sortReferencesNewestFirst mengurutkan 2025 -> 2017 & buildStructuredTenderZip menyertakan Ref/*.jpg', async () => {
    assert.equal(extractReferenceYear('2024 DED Jalan Purwakarta.docx'), 2024)
    assert.equal(extractReferenceYear('Proyek Pengawasan 2017 Paket 1.docx'), 2017)
    assert.equal(extractReferenceYear('Tanpa Tahun.docx'), 0)

    const unsorted = [
      { id: 'a', title: '2017 Proyek Lama', fileName: '2017 Proyek Lama.docx' },
      { id: 'b', title: '2025 Proyek Terbaru', fileName: '2025 Proyek Terbaru.docx' },
      { id: 'c', title: '2021 Proyek Tengah', fileName: '2021 Proyek Tengah.docx' },
    ]
    const sorted = sortReferencesNewestFirst(unsorted)
    assert.deepEqual(
      sorted.map((item) => item.id),
      ['b', 'c', 'a']
    )

    const drhPdf = await makeSamplePdfBytes(1)
    const refPdf = await makeSamplePdfBytes(1)
    const dummyDocx = new Uint8Array(Buffer.from('PK\x03\x04_DOCX_SAMPLE'))
    // Minimal valid 1x1 JFIF JPEG
    const validJpgBytes = new Uint8Array(
      Buffer.from(
        '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        'base64'
      )
    )
    const sampleScanPage = { jpegBytes: validJpgBytes, widthPt: 595, heightPt: 842 }

    const zip = await buildStructuredTenderZip({
      experts: [
        {
          id: 'exp-1',
          orderNo: 1,
          jabatan: 'Ketua Tim',
          keahlian: 'Ahli Geoteknik',
          employeeId: 'emp-1',
          employeeName: 'Kharan Parisyi Subagja',
          drhDocxBytes: dummyDocx,
          drhPdfBytes: drhPdf,
          references: [
            {
              id: 'ref-old',
              title: '2019 Jembatan A',
              fileName: '2019 Jembatan A.docx',
              docxBytes: dummyDocx,
              pdfBytes: refPdf,
              jpegPages: [sampleScanPage],
            },
            {
              id: 'ref-new',
              title: '2025 Jalan B',
              fileName: '2025 Jalan B.docx',
              docxBytes: dummyDocx,
              pdfBytes: refPdf,
              jpegPages: [sampleScanPage, sampleScanPage],
            },
          ],
        },
      ],
      projectName: 'Paket Pengawasan 2026',
      includeToc: false,
      includeMergedPdfPerExpert: true,
    })

    const baseFolder = '01. Ketua Tim (Ahli Geoteknik) - Kharan Parisyi Subagja'
    assert.ok(zip.entryPaths.includes(`${baseFolder}/Ref/2019 Jembatan A.jpg`))
    assert.ok(zip.entryPaths.includes(`${baseFolder}/Ref/2025 Jalan B_hal1.jpg`))
    assert.ok(zip.entryPaths.includes(`${baseFolder}/Ref/2025 Jalan B_hal2.jpg`))
  })
})
