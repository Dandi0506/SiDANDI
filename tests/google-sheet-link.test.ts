import assert from 'node:assert/strict'
import test from 'node:test'
import * as XLSX from 'xlsx'

import { PDFDocument } from 'pdf-lib'
import { parseGoogleSpreadsheetUrl } from '../src/features/invoice/googleSheetLink.ts'
import {
  buildPageBreakRanges,
  mergePdfBuffersWithPdfLib,
  parsePrintAreaBounds,
  resolveMarginsInches,
} from '../src/features/invoice/sheetPrintSetup.ts'
import { parseInvoiceExcelBuffer } from '../src/invoiceSpreadsheetParser.ts'
// @ts-expect-error ESM route helper written in plain .mjs
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
// @ts-expect-error ESM route helper written in plain .mjs
import { createArchiveRoutes, sanitizeArchiveFileName } from '../server/routes/archive.mjs'

test('parseGoogleSpreadsheetUrl menerima URL Google Sheets valid dan menormalisasi URL embed/export', () => {
  const res = parseGoogleSpreadsheetUrl(
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/edit?usp=sharing#gid=98765',
  )
  assert.equal(res.valid, true)
  if (!res.valid) return

  assert.equal(res.info.sheetId, '1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789')
  assert.equal(res.info.gid, '98765')
  assert.equal(
    res.info.embedUrl,
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/edit?gid=98765#gid=98765',
  )
  assert.equal(
    res.info.minimalEmbedUrl,
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/edit?rm=minimal&gid=98765#gid=98765',
  )
  assert.equal(
    res.info.exportUrl,
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/export?format=xlsx&gid=98765',
  )
})

test('parseGoogleSpreadsheetUrl mendukung URL docs.google.com tanpa skema https://', () => {
  const res = parseGoogleSpreadsheetUrl('docs.google.com/spreadsheets/d/1234567890ABCDEF/view?gid=42')
  assert.equal(res.valid, true)
  if (!res.valid) return

  assert.equal(res.info.sheetId, '1234567890ABCDEF')
  assert.equal(res.info.gid, '42')
})

test('parseGoogleSpreadsheetUrl menolak tautan kosong, HTTP biasa, host asing, atau non-spreadsheets', () => {
  assert.equal(parseGoogleSpreadsheetUrl('').valid, false)
  assert.equal(
    parseGoogleSpreadsheetUrl('http://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit').valid,
    false,
  )
  assert.equal(
    parseGoogleSpreadsheetUrl('https://evil.example.com/spreadsheets/d/1234567890ABCDEF/edit').valid,
    false,
  )
  assert.equal(
    parseGoogleSpreadsheetUrl('https://docs.google.com/document/d/1234567890ABCDEF/edit').valid,
    false,
  )
})

test('parseInvoiceExcelBuffer membaca workbook in-memory (simulasi hasil ekspor Google Sheets)', () => {
  const wb = XLSX.utils.book_new()
  const wsMc = XLSX.utils.aoa_to_sheet([
    ['PEMERINTAH DAERAH KABUPATEN SUMEDANG'],
    ['I.', 'BIAYA LANGSUNG PERSONIL', 46200000],
    ['II.', 'BIAYA LANGSUNG NON PERSONIL', 10680000],
    ['A', 'JUMLAH (TANPA PPN)', 56880000],
    ['B', 'PAJAK PERTAMBAHAN NILAI ( PPN ) 11 %', 6256800],
    ['C', 'JUMLAH TOTAL PEKERJAAN (TERMASUK PPN)', 63136800],
    ['E', 'PRESTASI PEKERJAAN (%)', 100],
  ])
  const wsRincian = XLSX.utils.aoa_to_sheet([
    ['1', 'Supervision Engineer', 1, 2, 2, 23100000, 46200000],
    ['1', 'Sewa Kendaraan Roda Dua', 1, 2, 2, 1750000, 3500000],
  ])
  XLSX.utils.book_append_sheet(wb, wsMc, 'MC')
  XLSX.utils.book_append_sheet(wb, wsRincian, 'Rincian 1')

  const xlsxArray = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  const parsed = parseInvoiceExcelBuffer(xlsxArray, 'Google Sheets (Live)')

  assert.equal(parsed.fileName, 'Google Sheets (Live)')
  assert.deepEqual(parsed.sheetNames, ['MC', 'Rincian 1'])
  assert.equal(parsed.workbookSummary.persen_termin, '100%')
  assert.equal(
    parsed.workbookSummary.terbilang_total,
    'Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah',
  )
  assert.equal(parsed.workbookSummary.terbilang_sewa_motor, 'Tiga Juta Lima Ratus Ribu Rupiah')
})

interface MockResponse {
  statusCode: number
  headers: Record<string, string | number>
  body: Buffer
  writableEnded: boolean
  writeHead: (status: number, headers?: Record<string, string | number>) => void
  end: (chunk?: Buffer | string) => void
  on: () => void
  off: () => void
}

function createMockResponse(): MockResponse {
  return {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    writableEnded: false,
    writeHead(status, headers = {}) {
      this.statusCode = status
      this.headers = headers
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      }
      this.writableEnded = true
    },
    on() {},
    off() {},
  }
}

function buildTemplatesRouter(authenticated: boolean) {
  return createTemplatesRoutes({
    getR2Client: () => null,
    getS3: () => null,
    r2BucketName: '',
    templatesDir: '',
    distDir: '',
    requireIdentity: async (_req: unknown, res: MockResponse) => {
      if (!authenticated) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return null
      }
      return { email: 'user@example.com' }
    },
    resolveRequestCompanyContext: async () => ({
      activeCompanyId: 'company-1',
      invalidRequestedCompany: false,
    }),
    readRawBody: async (req: { rawBody: Buffer }) => req.rawBody,
    sendJson: (res: MockResponse, status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    },
  })
}

test('POST /api/invoice/google-sheet-export menolak request tanpa login dan URL non-Google', async () => {
  const unauthRouter = buildTemplatesRouter(false)
  const res401 = createMockResponse()
  await unauthRouter.handle(
    {
      method: 'POST',
      headers: {},
      rawBody: Buffer.from(
        JSON.stringify({ url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit' }),
      ),
    },
    res401,
    '/api/invoice/google-sheet-export',
    new URL('http://localhost/api/invoice/google-sheet-export'),
  )
  assert.equal(res401.statusCode, 401)

  const authRouter = buildTemplatesRouter(true)
  const res400 = createMockResponse()
  await authRouter.handle(
    {
      method: 'POST',
      headers: {},
      rawBody: Buffer.from(JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' })),
    },
    res400,
    '/api/invoice/google-sheet-export',
    new URL('http://localhost/api/invoice/google-sheet-export'),
  )
  assert.equal(res400.statusCode, 400)
})

test('POST /api/invoice/google-sheet-export memproksi .xlsx in-memory dengan Cache-Control no-store dan menolak sheet privat', async () => {
  const authRouter = buildTemplatesRouter(true)
  const originalFetch = globalThis.fetch

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Nominal', 1000000]]), 'Sheet1')
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

  try {
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(xlsxBuf), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      })) as typeof fetch

    const resOk = createMockResponse()
    await authRouter.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({ url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit' }),
        ),
      },
      resOk,
      '/api/invoice/google-sheet-export',
      new URL('http://localhost/api/invoice/google-sheet-export'),
    )
    assert.equal(resOk.statusCode, 200)
    assert.equal(resOk.headers['Cache-Control'], 'no-store, private')
    assert.equal(resOk.body[0], 0x50)
    assert.equal(resOk.body[1], 0x4b)

    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://accounts.google.com/ServiceLogin' },
      })) as typeof fetch

    const resPrivate = createMockResponse()
    await authRouter.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({ url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit' }),
        ),
      },
      resPrivate,
      '/api/invoice/google-sheet-export',
      new URL('http://localhost/api/invoice/google-sheet-export'),
    )
    assert.equal(resPrivate.statusCode, 422)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /api/invoice/google-sheet-export mendukung format pdf dengan opsi scope/orientation dan validasi %PDF', async () => {
  const authRouter = buildTemplatesRouter(true)
  const originalFetch = globalThis.fetch
  const requestedUrls: string[] = []
  const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF')

  try {
    globalThis.fetch = (async (url: string | URL) => {
      requestedUrls.push(String(url))
      return new Response(new Uint8Array(fakePdf), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    }) as typeof fetch

    const resPdf = createMockResponse()
    await authRouter.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({
            url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit#gid=55',
            format: 'pdf',
            scope: 'active',
            orientation: 'landscape',
            fitWidth: true,
            gridlines: false,
          }),
        ),
      },
      resPdf,
      '/api/invoice/google-sheet-export',
      new URL('http://localhost/api/invoice/google-sheet-export'),
    )
    assert.equal(resPdf.statusCode, 200)
    assert.equal(resPdf.headers['Content-Type'], 'application/pdf')
    assert.equal(resPdf.headers['Cache-Control'], 'no-store, private')
    assert.equal(resPdf.body.subarray(0, 4).toString('utf8'), '%PDF')
    assert.match(requestedUrls[0] || '', /format=pdf/)
    assert.match(requestedUrls[0] || '', /portrait=false/)
    assert.match(requestedUrls[0] || '', /gridlines=false/)
    assert.match(requestedUrls[0] || '', /gid=55/)

    const resPageSetup = createMockResponse()
    await authRouter.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({
            url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit',
            format: 'pdf',
            size: 'folio',
            scale: 4,
            margins: { top: 0.5, bottom: 0.5, left: 0.4, right: 0.4 },
            range: 'A1:H35',
            pageNumbers: 'CENTER',
            hAlign: 'CENTER',
          }),
        ),
      },
      resPageSetup,
      '/api/invoice/google-sheet-export',
      new URL('http://localhost/api/invoice/google-sheet-export'),
    )
    assert.equal(resPageSetup.statusCode, 200)
    assert.match(requestedUrls[1] || '', /size=folio/)
    assert.match(requestedUrls[1] || '', /scale=4/)
    assert.match(requestedUrls[1] || '', /top_margin=0\.50/)
    assert.match(requestedUrls[1] || '', /right_margin=0\.40/)
    assert.match(requestedUrls[1] || '', /range=A1%3AH35/)
    assert.match(requestedUrls[1] || '', /pagenum=CENTER/)
    assert.match(requestedUrls[1] || '', /horizontal_alignment=CENTER/)

    globalThis.fetch = (async () =>
      new Response('<html>Login</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch

    const resHtml = createMockResponse()
    await authRouter.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({
            url: 'https://docs.google.com/spreadsheets/d/1234567890ABCDEF/edit',
            format: 'pdf',
          }),
        ),
      },
      resHtml,
      '/api/invoice/google-sheet-export',
      new URL('http://localhost/api/invoice/google-sheet-export'),
    )
    assert.equal(resHtml.statusCode, 422)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Archive R2 mendukung penyimpanan & pratinjau langsung berkas .pdf untuk hasil Print Sheet Invoice', async () => {
  assert.equal(sanitizeArchiveFileName('Rekap Sheet.pdf', 'Fallback'), 'Rekap Sheet.pdf')
  assert.equal(sanitizeArchiveFileName('Surat Sewa.docx', 'Fallback'), 'Surat Sewa.docx')

  const storedObjects = new Map<string, { body: Buffer; contentType: string }>()
  const dbDocs: Array<Record<string, unknown>> = []
  const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n%%EOF')

  const fakeS3 = {
    PutObjectCommand: class {
      input: { Key: string; Body: Buffer; ContentType: string }
      constructor(input: { Key: string; Body: Buffer; ContentType: string }) {
        this.input = input
      }
    },
  }
  const fakeR2Client = {
    send: async (cmd: { input?: { Key: string; Body: Buffer; ContentType: string } }) => {
      if (cmd?.input?.Key) {
        storedObjects.set(cmd.input.Key, {
          body: cmd.input.Body,
          contentType: cmd.input.ContentType,
        })
      }
    },
  }
  const fakeDbPool = {
    query: async (sql: string, params: unknown[] = []) => {
      const normalized = sql.toLowerCase()
      if (normalized.includes('select nama_lengkap from accounts')) {
        return { rows: [{ nama_lengkap: 'Dan Tester' }] }
      }
      if (normalized.includes('select id from archive_documents where r2_key')) {
        const match = dbDocs.find((d) => d.r2_key === params[0])
        return { rows: match ? [{ id: match.id }] : [] }
      }
      if (normalized.includes('insert into archive_documents')) {
        const doc = {
          id: params[0],
          title: params[1],
          doc_type: params[2],
          file_name: params[3],
          r2_key: params[4],
          company_id: params[5],
          author_username: params[6],
          author_name: params[7],
          author_role: params[8],
          file_size: params[9],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }
        dbDocs.push(doc)
        return { rows: [doc] }
      }
      if (normalized.includes('select * from archive_documents where id = $1')) {
        const doc = dbDocs.find((d) => d.id === params[0])
        return { rows: doc ? [doc] : [] }
      }
      return { rows: [] }
    },
  }

  const archiveRouter = createArchiveRoutes({
    getDbPool: () => fakeDbPool,
    getR2Client: () => fakeR2Client,
    getS3: () => fakeS3,
    getR2ObjectBuffer: async (key: string) => storedObjects.get(key)?.body ?? null,
    getPdfEngine: () => null,
    r2BucketName: 'sidandi-bucket',
    dataDir: 'd:\\Project_SiDANDi\\SiDANDI',
    requireIdentity: async () => ({ username: 'dan', role: 'admin' }),
    resolveRequestCompanyContext: async () => ({
      activeCompanyId: 'nkp',
      invalidRequestedCompany: false,
      accessibleCompanyIds: ['nkp'],
      memberships: [{ companyId: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' }],
      effectiveRole: 'admin',
    }),
    readRawBody: async (req: { rawBody: Buffer }) => req.rawBody,
    sendJson: (res: MockResponse, status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    },
  })

  const resFake = createMockResponse()
  await archiveRouter.handle(
    {
      method: 'POST',
      headers: {},
      rawBody: Buffer.from(
        JSON.stringify({
          title: 'Rekap MC Sheet',
          docType: 'Invoice',
          fileName: 'Rekap MC Sheet.pdf',
          contentBase64: Buffer.from('not-a-pdf').toString('base64'),
        }),
      ),
    },
    resFake,
    '/api/archive',
    new URL('http://localhost/api/archive'),
  )
  assert.equal(resFake.statusCode, 400)

  const resSave = createMockResponse()
  await archiveRouter.handle(
    {
      method: 'POST',
      headers: {},
      rawBody: Buffer.from(
        JSON.stringify({
          title: 'Rekap MC Sheet',
          docType: 'Invoice',
          fileName: 'Rekap MC Sheet.pdf',
          contentBase64: fakePdf.toString('base64'),
        }),
      ),
    },
    resSave,
    '/api/archive',
    new URL('http://localhost/api/archive'),
  )
  assert.equal(resSave.statusCode, 201)
  const savedPayload = JSON.parse(resSave.body.toString('utf8')) as {
    item: { id: string; r2Key: string; fileName: string; docType: string }
  }
  assert.equal(savedPayload.item.fileName, 'Rekap MC Sheet.pdf')
  assert.equal(savedPayload.item.docType, 'Invoice')
  assert.equal(storedObjects.get(savedPayload.item.r2Key)?.contentType, 'application/pdf')

  const resPreview = createMockResponse()
  await archiveRouter.handle(
    {
      method: 'GET',
      headers: {},
    },
    resPreview,
    `/api/archive/${savedPayload.item.id}/preview`,
    new URL(`http://localhost/api/archive/${savedPayload.item.id}/preview`),
  )
  assert.equal(resPreview.statusCode, 200)
  assert.equal(resPreview.headers['Content-Type'], 'application/pdf')
  assert.equal(resPreview.headers['X-Pdf-Engine'], 'direct-pdf')
  assert.equal(resPreview.body.subarray(0, 4).toString('utf8'), '%PDF')
})

test('sheetPrintSetup menghitung rentang batas halaman Excel, mengonversi margin cm->in, dan menggabungkan PDF', async () => {
  const bounds = parsePrintAreaBounds('b2:h80')
  assert.deepEqual(bounds, { startCol: 'B', startRow: 2, endCol: 'H', endRow: 80 })
  assert.equal(parsePrintAreaBounds('invalid'), null)

  const ranges = buildPageBreakRanges({
    printArea: 'B2:H80',
    breakAfterRows: [30, 55, 80, 1],
  })
  assert.deepEqual(ranges, ['B2:H30', 'B31:H55', 'B56:H80'])

  const rangesFromMax = buildPageBreakRanges({
    maxColLetter: 'J',
    maxRow: 45,
    breakAfterRows: [20],
  })
  assert.deepEqual(rangesFromMax, ['A1:J20', 'A21:J45'])

  const narrowIn = resolveMarginsInches('narrow', { top: 0, bottom: 0, left: 0, right: 0 })
  assert.equal(narrowIn.top, 0.24)
  assert.equal(narrowIn.left, 0.24)

  const doc1 = await PDFDocument.create()
  doc1.addPage()
  const doc2 = await PDFDocument.create()
  doc2.addPage()
  doc2.addPage()
  const b1 = (await doc1.save()).slice().buffer
  const b2 = (await doc2.save()).slice().buffer
  const mergedBlob = await mergePdfBuffersWithPdfLib([b1, b2])
  const mergedDoc = await PDFDocument.load(await mergedBlob.arrayBuffer())
  assert.equal(mergedDoc.getPageCount(), 3)
})
