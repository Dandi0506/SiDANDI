import assert from 'node:assert/strict'
import test from 'node:test'
import * as XLSX from 'xlsx'

import { parseGoogleSpreadsheetUrl } from '../src/features/invoice/googleSheetLink.ts'
import { parseInvoiceExcelBuffer } from '../src/invoiceSpreadsheetParser.ts'
// @ts-expect-error ESM route helper written in plain .mjs
import { createTemplatesRoutes } from '../server/routes/templates.mjs'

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
