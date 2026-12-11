import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as XLSX from 'xlsx'

import {
  applyAiInvoiceSheetMappings,
  extractCompactSheetSnapshots,
  formatRupiah,
  parseInvoiceExcelBuffer,
} from '../src/invoiceSpreadsheetParser.ts'
import { buildInvoiceTargetFieldCatalog } from '../src/features/invoice/aiSheetMapperClient.ts'
// @ts-expect-error ESM route helper written in plain .mjs
import { createAiRoutes } from '../server/routes/ai.mjs'

interface MockResponse {
  statusCode: number
  headers: Record<string, string | number>
  body: string
  writeHead: (status: number, headers?: Record<string, string | number>) => void
  end: (chunk?: Buffer | string) => void
}

function createMockResponse(): MockResponse {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.statusCode = status
      this.headers = headers
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
    },
  }
}

test('extractCompactSheetSnapshots menghasilkan ringkasan baris berformat R<n> untuk dikirim ke AI', () => {
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([
    ['Rekapitulasi Tagihan'],
    ['Grand Total Termasuk Pajak', 88500000],
    ['Kendaraan Operasional R2', 3500000],
  ])
  XLSX.utils.book_append_sheet(wb, ws, 'Rekap Custom')
  const xlsxBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer

  const parsed = parseInvoiceExcelBuffer(xlsxBuf, 'Custom_Sheet.xlsx')
  assert.ok(parsed.sheetSnapshots && parsed.sheetSnapshots.length === 1)
  assert.equal(parsed.sheetSnapshots[0]?.name, 'Rekap Custom')
  assert.match(parsed.sheetSnapshots[0]?.rows.join('\n') || '', /R2: Grand Total Termasuk Pajak \| 88500000/)

  const snapshotsDirect = extractCompactSheetSnapshots(wb)
  assert.equal(snapshotsDirect.length, 1)
})

test('applyAiInvoiceSheetMappings memvalidasi key target, memformat Rupiah, & menghitung Terbilang secara deterministik', () => {
  const catalog = buildInvoiceTargetFieldCatalog(['nominal_pembayaran', 'ppk_nama', '%foto_sewa', 'custom_catatan'])
  assert.equal(catalog.some((f) => f.key === '%foto_sewa'), false)
  assert.equal(catalog.some((f) => f.key === 'custom_catatan'), true)

  const { nextValues, appliedItems } = applyAiInvoiceSheetMappings({
    allowedKeys: catalog.map((f) => f.key),
    currentValues: {
      nominal_pembayaran: 'Rp1.000.000,00',
      nama_proyek: 'Proyek Lama',
    },
    mappings: {
      nominal_pembayaran: {
        value: '63136800',
        numericValue: 63136800,
        source: 'MC!R14',
        confidence: 'high',
        reason: 'Total tagihan termasuk PPN 11%',
      },
      persen_termin: {
        value: '100',
        numericValue: 100,
        source: 'MC!R16',
        confidence: 'high',
      },
      harga_sewa_motor: {
        value: 'Rp 3.500.000',
        numericValue: 3500000,
        source: 'Rincian!R8',
        confidence: 'medium',
      },
      '%foto_sewa': {
        value: 'HARUS_DITOLAK',
      },
      key_halusinasi: {
        value: 'HARUS_DITOLAK',
      },
    },
  })

  assert.equal(nextValues.nominal_pembayaran, 'Rp. 63.136.800,00')
  assert.equal(
    nextValues.terbilang_total,
    'Enam Puluh Tiga Juta Seratus Tiga Puluh Enam Ribu Delapan Ratus Rupiah',
  )
  assert.equal(nextValues.persen_termin, '100%')
  assert.equal(nextValues.harga_sewa_motor, formatRupiah(3500000))
  assert.equal(nextValues.terbilang_sewa_motor, 'Tiga Juta Lima Ratus Ribu Rupiah')
  assert.equal(nextValues['%foto_sewa'], undefined)
  assert.equal(nextValues.key_halusinasi, undefined)
  assert.equal(appliedItems.length, 3)
  assert.equal(appliedItems[0]?.previousValue, 'Rp1.000.000,00')
})

test('POST /api/ai/map-invoice-sheet memetakan JSON AI secara aman (auth, tenant check, filter key halusinasi)', async () => {
  const originalFetch = globalThis.fetch
  const prevProvider = process.env.AI_PROVIDER
  const prevGemini = process.env.GEMINI_API_KEY
  let reqSeq = 0

  const router = createAiRoutes({
    aiUsageFile: path.join(os.tmpdir(), `sidandi-ai-usage-test-${Date.now()}.json`),
    ensureDataDir: async () => {},
    withFileLock: async (_file: string, fn: () => Promise<unknown>) => fn(),
    writeJsonAtomic: async () => {},
    normalizeRole: (r: string) => String(r || 'user').toLowerCase(),
    normalizeUsername: (u: string) => String(u || 'user').toLowerCase(),
    getAllowedPagesForRole: () => ['invoice', 'proyek'],
    getCurrentTemplateTree: async () => ({}),
    requireIdentity: async (req: { headers?: Record<string, string> }, res: MockResponse) => {
      if (req.headers?.['x-auth'] === 'none') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return null
      }
      reqSeq += 1
      return { username: `tester_${reqSeq}`, role: 'admin' }
    },
    resolveRequestCompanyContext: async (req: { headers?: Record<string, string> }) => ({
      activeCompanyId: 'nkp',
      invalidRequestedCompany: req.headers?.['x-bad-company'] === '1',
      effectiveRole: 'admin',
    }),
    hasSystemDevAccess: () => false,
    readRawBody: async (req: { rawBody: Buffer }) => req.rawBody,
    sendJson: (res: MockResponse, status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    },
  })

  try {
    const res401 = createMockResponse()
    await router.handle(
      { method: 'POST', headers: { 'x-auth': 'none' }, rawBody: Buffer.from('{}') },
      res401,
      '/api/ai/map-invoice-sheet',
      new URL('http://localhost/api/ai/map-invoice-sheet'),
    )
    assert.equal(res401.statusCode, 401)

    const res403 = createMockResponse()
    await router.handle(
      { method: 'POST', headers: { 'x-bad-company': '1' }, rawBody: Buffer.from('{}') },
      res403,
      '/api/ai/map-invoice-sheet',
      new URL('http://localhost/api/ai/map-invoice-sheet'),
    )
    assert.equal(res403.statusCode, 403)

    process.env.AI_PROVIDER = 'gemini'
    process.env.GEMINI_API_KEY = 'fake-gemini-key'

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      mappings: {
                        nilai_total_ppn: {
                          value: 'Rp 88.500.000',
                          numericValue: 88500000,
                          source: 'Rekap!R2',
                          confidence: 'high',
                          reason: 'Grand total termasuk pajak',
                        },
                        field_palsu: {
                          value: 'harus dibuang server',
                          numericValue: null,
                          source: 'Rekap!R99',
                          confidence: 'low',
                        },
                      },
                      warnings: ['Nominal diambil dari baris Grand Total.'],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 45 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch

    const res200 = createMockResponse()
    await router.handle(
      {
        method: 'POST',
        headers: {},
        rawBody: Buffer.from(
          JSON.stringify({
            sheets: [{ name: 'Rekap', rows: ['R2: Grand Total | 88500000'] }],
            targetFields: [
              { key: 'nilai_total_ppn', label: 'Total PPN', hint: 'Grand total termasuk pajak' },
            ],
            heuristicValues: {},
          }),
        ),
      },
      res200,
      '/api/ai/map-invoice-sheet',
      new URL('http://localhost/api/ai/map-invoice-sheet'),
    )
    assert.equal(res200.statusCode, 200)
    const json = JSON.parse(res200.body) as {
      ok: boolean
      provider: string
      mappings: Record<string, { numericValue: number | null; source: string }>
      warnings: string[]
    }
    assert.equal(json.ok, true)
    assert.equal(json.provider, 'gemini')
    assert.equal(json.mappings.nilai_total_ppn?.numericValue, 88500000)
    assert.equal(json.mappings.nilai_total_ppn?.source, 'Rekap!R2')
    assert.equal(json.mappings.field_palsu, undefined)
    assert.equal(json.warnings.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (prevProvider === undefined) delete process.env.AI_PROVIDER
    else process.env.AI_PROVIDER = prevProvider
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = prevGemini
  }
})
