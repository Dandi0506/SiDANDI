// Gate AUD-3 Reliability, Streaming I/O, Bounded Rate-Limiting & Anti-ZIP-Bomb Regression Tests
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import PizZip from 'pizzip'
import { validateOoxmlZipBuffer, safeDecodeUriComponent } from '../server/ooxmlGuard.mjs'
import { createTokenBucketLimiter, sendRateLimitExceeded } from '../server/rateLimiter.mjs'
import { withTimeout } from '../server/dev/guards.mjs'
import {
  DEFAULT_GEMINI_COST_ALLOWLIST,
  sanitizeModelOverride,
  runUniversalAiCompletion,
} from '../server/dev/aiLab.mjs'
import { createAiRoutes } from '../server/routes/ai.mjs'
import { createArchiveRoutes } from '../server/routes/archive.mjs'
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
import { createPdfEngine } from '../server/pdfEngine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function buildOoxmlBuffer(kind = 'docx', extraFiles = {}) {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', '<Types/>')
  if (kind === 'xlsx') {
    zip.file('xl/workbook.xml', '<workbook/>')
  } else {
    zip.file('word/document.xml', '<w:document/>')
  }
  for (const [k, v] of Object.entries(extraFiles)) {
    zip.file(k, v)
  }
  return zip.generate({ type: 'nodebuffer' })
}

/**
 * Membangun buffer ZIP sintetis yang melaporkan uncompressedSize/compressedSize di Central Directory
 * tanpa perlu mengalokasikan payload dekompresi besar di RAM (untuk menguji proteksi anti-ZIP bomb).
 */
function buildSyntheticZipBuffer({
  fileName = '[Content_Types].xml',
  compressedSize = 1024,
  uncompressedSize = 2048,
} = {}) {
  const nameBuf = Buffer.from(fileName, 'utf8')
  const cdEntry = Buffer.alloc(46 + nameBuf.length)
  cdEntry.writeUInt32LE(0x02014b50, 0) // Central directory file header signature
  cdEntry.writeUInt16LE(20, 4) // version made by
  cdEntry.writeUInt16LE(20, 6) // version needed
  cdEntry.writeUInt16LE(8, 10) // deflate
  cdEntry.writeUInt32LE(compressedSize >>> 0, 20)
  cdEntry.writeUInt32LE(uncompressedSize >>> 0, 24)
  cdEntry.writeUInt16LE(nameBuf.length, 28)
  nameBuf.copy(cdEntry, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // EOCD signature
  eocd.writeUInt16LE(1, 8) // entries on disk
  eocd.writeUInt16LE(1, 10) // total entries
  eocd.writeUInt32LE(cdEntry.length, 12) // CD size
  eocd.writeUInt32LE(4, 16) // CD offset (after PK\x03\x04 local prefix)

  const localHeaderPrefix = Buffer.from([0x50, 0x4b, 0x03, 0x04])
  return Buffer.concat([localHeaderPrefix, cdEntry, eocd])
}

function makeMockRes() {
  const emitter = new EventEmitter()
  const chunks = []
  const res = Object.assign(emitter, {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    destroyed: false,
    writableEnded: false,
    setHeader(name, val) {
      res.headers[String(name).toLowerCase()] = val
    },
    writeHead(status, headers = {}) {
      res.statusCode = status
      for (const [k, v] of Object.entries(headers)) {
        res.headers[String(k).toLowerCase()] = v
      }
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    },
    end(payload) {
      if (payload !== undefined && payload !== null) {
        chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)))
      }
      res.rawBody = Buffer.concat(chunks)
      try {
        res.body = JSON.parse(res.rawBody.toString('utf8'))
      } catch {
        res.body = null
      }
      res.writableEnded = true
      res.emit('finish')
    },
    destroy() {
      res.destroyed = true
      res.writableEnded = true
      res.emit('close')
    },
  })
  const sendJson = (r, status, payload) => {
    r.writeHead(status, { 'Content-Type': 'application/json' })
    r.end(JSON.stringify(payload))
  }
  return { res, sendJson }
}

describe('Gate AUD-3 — Streaming, Bounded Rate-Limit, Anti-ZIP-Bomb & Reliability', () => {
  it('[SEC-H10] validateOoxmlZipBuffer verifies real OOXML structure and blocks ZIP bombs & entry traversal', () => {
    const validDocx = buildOoxmlBuffer('docx')
    const validXlsx = buildOoxmlBuffer('xlsx')
    assert.equal(validateOoxmlZipBuffer(validDocx, 'docx').ok, true)
    assert.equal(validateOoxmlZipBuffer(validXlsx, 'xlsx').ok, true)

    // Mismatch docx vs xlsx structure
    assert.equal(validateOoxmlZipBuffer(validXlsx, 'docx').code, 'INVALID_OOXML')
    assert.equal(validateOoxmlZipBuffer(validDocx, 'xlsx').code, 'INVALID_OOXML')

    // Plain PK stub must be rejected
    assert.equal(validateOoxmlZipBuffer(Buffer.from('PK\x03\x04fake_header_padding_here'), 'docx').ok, false)

    // Zip Slip entry traversal (`../evil.xml`) must be rejected
    const slipBuf = buildSyntheticZipBuffer({ fileName: '../evil.xml', compressedSize: 10, uncompressedSize: 20 })
    const slipRes = validateOoxmlZipBuffer(slipBuf, 'docx')
    assert.equal(slipRes.ok, false)
    assert.equal(slipRes.code, 'INVALID_ZIP_ENTRY')

    // Uncompressed size > 100 MB (ZERO inflation in RAM) must trigger ZIP_BOMB_REJECTED
    const hugeBuf = buildSyntheticZipBuffer({
      fileName: '[Content_Types].xml',
      compressedSize: 150 * 1024,
      uncompressedSize: 150 * 1024 * 1024,
    })
    const hugeRes = validateOoxmlZipBuffer(hugeBuf, 'docx')
    assert.equal(hugeRes.ok, false)
    assert.equal(hugeRes.code, 'ZIP_BOMB_REJECTED')

    // Compression ratio > 100x over minRatioCheckBytes (2 MB uncompressed vs 512 bytes compressed)
    const ratioBuf = buildSyntheticZipBuffer({
      fileName: '[Content_Types].xml',
      compressedSize: 512,
      uncompressedSize: 2 * 1024 * 1024,
    })
    const ratioRes = validateOoxmlZipBuffer(ratioBuf, 'docx')
    assert.equal(ratioRes.ok, false)
    assert.equal(ratioRes.code, 'ZIP_BOMB_REJECTED')

    // Safe URI decode helper handles malformed percent sequences without throwing
    assert.deepEqual(safeDecodeUriComponent('Halo%20Dunia'), { ok: true, value: 'Halo Dunia' })
    assert.deepEqual(safeDecodeUriComponent('%E0%A4%A'), { ok: false, value: '' })
  })

  it('[OOD-RATE-LIMIT / SEC-H8] createTokenBucketLimiter enforces burst, Retry-After, refill, and LRU maxEntries', () => {
    let clockMs = 1_000_000
    const limiter = createTokenBucketLimiter({
      capacity: 2,
      refillPerSec: 1,
      maxEntries: 10,
      now: () => clockMs,
    })

    assert.equal(limiter.consume('ip-1').allowed, true)
    assert.equal(limiter.consume('ip-1').allowed, true)
    const blocked = limiter.consume('ip-1')
    assert.equal(blocked.allowed, false)
    assert.ok(blocked.retryAfterSec >= 1)

    const { res, sendJson } = makeMockRes()
    sendRateLimitExceeded(sendJson, res, blocked.retryAfterSec)
    assert.equal(res.statusCode, 429)
    assert.equal(res.headers['retry-after'], String(blocked.retryAfterSec))
    assert.equal(res.body?.code, 'RATE_LIMIT_EXCEEDED')

    // Refill 1 token after 1 second
    clockMs += 1000
    assert.equal(limiter.consume('ip-1').allowed, true)

    // LRU bounded eviction at maxEntries=10
    for (let i = 0; i < 25; i += 1) {
      limiter.consume(`client-${i}`)
    }
    assert.equal(limiter.size(), 10)
  })

  it('[REL-H1 & SEC-M9] withTimeout aborts signal, AI completion retries transient 503s, and model allowlist blocks expensive overrides', async () => {
    // 1. withTimeout triggers AbortController signal on expiration
    let capturedSignal = null
    await assert.rejects(
      withTimeout(
        (signal) => {
          capturedSignal = signal
          return new Promise(() => {})
        },
        25,
        'UnitTimeout'
      ),
      /timeout/i
    )
    assert.equal(capturedSignal?.aborted, true)

    // 2. Cost allowlist blocks expensive models unless explicitly configured
    assert.ok(DEFAULT_GEMINI_COST_ALLOWLIST.includes('gemini-2.5-flash'))
    assert.equal(
      sanitizeModelOverride('gemini-2.5-pro', 'gemini-2.5-flash', {
        cfg: { provider: 'gemini', model: 'gemini-2.5-flash' },
        env: {},
      }),
      'gemini-2.5-flash'
    )
    assert.equal(
      sanitizeModelOverride('gemini-2.5-flash', 'gemini-2.0-flash', {
        cfg: { provider: 'gemini', model: 'gemini-2.0-flash' },
        env: {},
      }),
      'gemini-2.5-flash'
    )
    assert.equal(
      sanitizeModelOverride('gemini-2.5-pro', 'gemini-2.5-flash', {
        cfg: { provider: 'gemini', model: 'gemini-2.5-flash' },
        env: { AI_ALLOWED_MODELS: 'gemini-2.5-pro' },
      }),
      'gemini-2.5-pro'
    )

    // 3. openai_compat retries transient 503 with AbortSignal and succeeds on 2nd attempt
    const prevEnv = {
      AI_PROVIDER: process.env.AI_PROVIDER,
      AI_API_KEY: process.env.AI_API_KEY,
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_MODEL: process.env.AI_MODEL,
    }
    try {
      process.env.AI_PROVIDER = 'openai_compat'
      process.env.AI_API_KEY = 'test-key'
      process.env.AI_BASE_URL = 'https://mock-openai.local/v1'
      process.env.AI_MODEL = 'gpt-4o-mini'

      let attempts = 0
      const outOpenAi = await runUniversalAiCompletion({
        messages: [{ role: 'user', content: 'halo' }],
        retryDelays: [1],
        timeoutMs: 1000,
        fetchImpl: async (_url, init) => {
          attempts += 1
          assert.ok(init.signal instanceof AbortSignal)
          if (attempts === 1) {
            return new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 })
          }
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'siap' } }],
              usage: { prompt_tokens: 3, completion_tokens: 2 },
            }),
            { status: 200 }
          )
        },
      })
      assert.equal(outOpenAi.ok, true)
      assert.equal(outOpenAi.reply, 'siap')
      assert.equal(attempts, 2)

      // 4. ollama retries transient 503 and returns reply cleanly
      process.env.AI_PROVIDER = 'ollama'
      process.env.AI_MODEL = 'qwen2.5:7b-instruct'
      let ollamaAttempts = 0
      const outOllama = await runUniversalAiCompletion({
        messages: [{ role: 'user', content: 'tes ollama' }],
        retryDelays: [1],
        timeoutMs: 1000,
        fetchImpl: async (_url, init) => {
          ollamaAttempts += 1
          assert.ok(init.signal instanceof AbortSignal)
          if (ollamaAttempts === 1) {
            return new Response(JSON.stringify({ error: 'loading model' }), { status: 503 })
          }
          return new Response(
            JSON.stringify({
              message: { content: 'ok ollama' },
              prompt_eval_count: 5,
              eval_count: 3,
            }),
            { status: 200 }
          )
        },
      })
      assert.equal(outOllama.ok, true)
      assert.equal(outOllama.reply, 'ok ollama')
      assert.equal(ollamaAttempts, 2)
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }

    // 5. createAiRoutes does NOT leak raw upstream secrets/stack traces to clients
    const aiRouter = createAiRoutes({
      aiUsageFile: path.join(os.tmpdir(), `sidandi-aud3-ai-${Date.now()}.json`),
      ensureDataDir: async () => {},
      withFileLock: async (_f, fn) => fn(),
      writeJsonAtomic: async () => {},
      normalizeRole: (r) => String(r || 'user').toLowerCase(),
      normalizeUsername: (u) => String(u || '').toLowerCase(),
      getAllowedPagesForRole: () => ['proyek'],
      getCurrentTemplateTree: async () => [],
      requireIdentity: async () => ({ username: 'tester', role: 'admin' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        invalidRequestedCompany: false,
        effectiveRole: 'admin',
      }),
      hasSystemDevAccess: () => false,
      readRawBody: async () =>
        Buffer.from(JSON.stringify({ messages: [{ role: 'user', text: 'tolong rangkum data proyek ini' }] })),
      sendJson: (res, status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      },
    })
    const origFetch = globalThis.fetch
    const prevAiProv = process.env.AI_PROVIDER
    try {
      process.env.AI_PROVIDER = 'ollama'
      globalThis.fetch = async () =>
        new Response('postgres://secret:pw@internal/db connect ECONNREFUSED 127.0.0.1:11434', { status: 502 })
      const { res } = makeMockRes()
      await aiRouter.handle({ method: 'POST', headers: {} }, res, '/api/ai/chat', new URL('http://localhost/api/ai/chat'))
      assert.equal(res.statusCode, 503)
      const bodyStr = JSON.stringify(res.body)
      assert.ok(!bodyStr.includes('secret:pw'))
      assert.ok(!bodyStr.includes('127.0.0.1:11434'))
    } finally {
      globalThis.fetch = origFetch
      if (prevAiProv === undefined) delete process.env.AI_PROVIDER
      else process.env.AI_PROVIDER = prevAiProv
    }
  })

  it('[REL-C2 & REL-H2 & SEC-M6/M7/M9] archive supports binary stream upload/download, compensating R2 delete, +path.sep guard, and 400 bad URI', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-aud3-arch-'))
    const siblingDir = `${tmpDir}-sibling`
    await fsp.mkdir(siblingDir, { recursive: true })
    await fsp.writeFile(path.join(siblingDir, 'secret.pdf'), Buffer.from('%PDF-1.4 SECRET'))

    const r2Commands = []
    let failInsertNext = false
    const mockR2 = {
      async send(cmd) {
        r2Commands.push({ name: cmd.constructor.name, input: cmd.input })
        if (cmd.constructor.name === 'GetObjectCommand') {
          return {
            ContentLength: 14,
            Body: Readable.from([Buffer.from('%PDF-1.4 '), Buffer.from('CHUNK')]),
          }
        }
        return {}
      },
    }

    const pdfBytes = Buffer.from('%PDF-1.4 Hello Archive Binary')
    const { sendJson } = makeMockRes()
    let nextRawBody = pdfBytes

    try {
      const archiveRoutes = createArchiveRoutes({
        getDbPool: () => ({
          async query(sql, params) {
            const norm = String(sql).toLowerCase()
            if (norm.includes('insert into archive_documents')) {
              if (failInsertNext) {
                throw new Error('DB insert constraint failed')
              }
              return {
                rows: [
                  {
                    id: params[0],
                    file_name: params[1],
                    file_type: params[2],
                    category: params[3],
                    module_source: params[4],
                    author_username: params[5],
                    r2_key: params[6],
                    size_bytes: params[7],
                    company_id: params[8],
                    created_at: new Date().toISOString(),
                  },
                ],
              }
            }
            if (norm.includes('from archive_documents where id = $1')) {
              if (params[0] === 'doc-r2') {
                return {
                  rows: [
                    {
                      id: 'doc-r2',
                      file_name: 'Kontrak.pdf',
                      file_type: 'pdf',
                      author_username: 'alice',
                      company_id: 'nkp',
                      r2_key: 'Archive/nkp/doc-r2.pdf',
                    },
                  ],
                }
              }
              if (params[0] === 'doc-sibling') {
                return {
                  rows: [
                    {
                      id: 'doc-sibling',
                      file_name: 'secret.pdf',
                      file_type: 'pdf',
                      author_username: 'alice',
                      company_id: 'nkp',
                      r2_key: '',
                      local_path: path.join(siblingDir, 'secret.pdf'),
                    },
                  ],
                }
              }
            }
            return { rows: [] }
          },
        }),
        getR2Client: () => mockR2,
        getS3: () => ({
          PutObjectCommand: class PutObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          GetObjectCommand: class GetObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          DeleteObjectCommand: class DeleteObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
        }),
        getR2ObjectBuffer: async () => null,
        getPdfEngine: () => null,
        convertDocxBufferToPdfBuffer: async () => null,
        getCachedPdfByAlias: async () => null,
        invalidateCacheAlias: () => {},
        r2BucketName: 'sidandi-test',
        dataDir: tmpDir,
        requireIdentity: async () => ({ username: 'alice', role: 'admin' }),
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          accessibleCompanyIds: ['nkp'],
          memberships: [{ companyId: 'nkp', effectiveRole: 'admin' }],
          invalidRequestedCompany: false,
        }),
        readRawBody: async () => nextRawBody,
        sendJson,
      })

      // 1. Raw binary upload with URI-encoded X-Archive-* headers
      const rBin = makeMockRes()
      await archiveRoutes.handle(
        {
          method: 'POST',
          headers: {
            'content-type': 'application/pdf',
            'x-archive-title': encodeURIComponent('Kontrak Sewa'),
            'x-archive-file-name': encodeURIComponent('Kontrak Sewa.pdf'),
            'x-archive-doc-type': 'pdf',
            'x-archive-category': 'Surat Perjanjian',
            'x-archive-module': 'surat-perjanjian',
          },
        },
        rBin.res,
        '/api/archive',
        new URL('http://localhost/api/archive')
      )
      assert.equal(rBin.res.statusCode, 201, JSON.stringify(rBin.res.body))
      assert.equal(rBin.res.body?.ok, true)
      assert.ok(r2Commands.some((c) => c.name === 'PutObjectCommand' && Buffer.isBuffer(c.input.Body)))

      // 2. Legacy Base64 JSON upload > 10 MB decoded limit rejected cleanly with 413
      const bigBase64 = Buffer.alloc(10 * 1024 * 1024 + 50, 0x41).toString('base64')
      nextRawBody = Buffer.from(
        JSON.stringify({ title: 'Huge', docType: 'pdf', fileName: 'Huge.pdf', contentBase64: bigBase64 })
      )
      const rBigJson = makeMockRes()
      await archiveRoutes.handle(
        { method: 'POST', headers: { 'content-type': 'application/json' } },
        rBigJson.res,
        '/api/archive',
        new URL('http://localhost/api/archive')
      )
      assert.equal(rBigJson.res.statusCode, 413)

      // 3. Compensating DeleteObjectCommand if DB INSERT fails after R2 PutObject
      r2Commands.length = 0
      failInsertNext = true
      nextRawBody = pdfBytes
      const rComp = makeMockRes()
      await assert.rejects(
        () =>
          archiveRoutes.handle(
            {
              method: 'POST',
              headers: {
                'content-type': 'application/pdf',
                'x-archive-title': encodeURIComponent('Rollback Doc'),
                'x-archive-file-name': 'Rollback.pdf',
                'x-archive-doc-type': 'pdf',
              },
            },
            rComp.res,
            '/api/archive',
            new URL('http://localhost/api/archive')
          ),
        /DB insert constraint failed/
      )
      failInsertNext = false
      assert.ok(r2Commands.some((c) => c.name === 'PutObjectCommand'))
      assert.ok(r2Commands.some((c) => c.name === 'DeleteObjectCommand'))

      // 4. Streaming R2 download writes chunks incrementally without corrupting binary
      const rDown = makeMockRes()
      await archiveRoutes.handle(
        { method: 'GET', headers: {} },
        rDown.res,
        '/api/archive/doc-r2/download',
        new URL('http://localhost/api/archive/doc-r2/download')
      )
      assert.equal(rDown.res.statusCode, 200)
      assert.equal(rDown.res.rawBody?.toString('utf8'), '%PDF-1.4 CHUNK')

      // 5. Malformed percent-encoded param returns 400 (never 500)
      const rBadUri = makeMockRes()
      await archiveRoutes.handle(
        { method: 'GET', headers: {} },
        rBadUri.res,
        '/api/archive/%E0%A4%A',
        new URL('http://localhost/api/archive/%E0%A4%A')
      )
      assert.equal(rBadUri.res.statusCode, 400)

      // 6. Sibling directory path traversal blocked by + path.sep guard
      const rSibling = makeMockRes()
      await archiveRoutes.handle(
        { method: 'GET', headers: {} },
        rSibling.res,
        '/api/archive/doc-sibling/download',
        new URL('http://localhost/api/archive/doc-sibling/download')
      )
      assert.equal(rSibling.res.statusCode, 403)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
      await fsp.rm(siblingDir, { recursive: true, force: true })
    }
  })

  it('[REL-H2 & REL-C2 & SEC-M7/M9] templates route bounds r2KeyExists checks, enforces 20MB export stream cap, returns 400 on bad URI, and sanitizes R2 errors', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-aud3-tpl-'))
    const validDocx = buildOoxmlBuffer('docx')
    let headChecks = 0

    try {
      const { sendJson } = makeMockRes()
      const routes = createTemplatesRoutes({
        getR2Client: () => ({
          async send(cmd) {
            if (cmd.constructor.name === 'CopyObjectCommand') {
              throw new Error('SignatureDoesNotMatch secret-r2-token')
            }
            return {}
          },
        }),
        getS3: () => ({
          PutObjectCommand: class PutObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          CopyObjectCommand: class CopyObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          DeleteObjectCommand: class DeleteObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
        }),
        r2BucketName: 'sidandi-test',
        templatesDir: tmpDir,
        distDir: tmpDir,
        requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
        requireRole: async () => ({ username: 'admin_nkp', role: 'admin' }),
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          accessibleCompanyIds: ['nkp'],
          effectiveRole: 'admin',
          invalidRequestedCompany: false,
        }),
        readRawBody: async () => validDocx,
        sendJson,
        sanitizeSegment: (v, fb = 'Default') => String(v || '').trim() || fb,
        resolveInsideDir: (base, ...segs) => path.resolve(base, ...segs),
        encodeBase64Url: (s) => Buffer.from(s).toString('base64url'),
        decodeBase64Url: (s) => Buffer.from(s, 'base64url').toString('utf8'),
        buildR2Key: (...p) => p.join('/'),
        r2KeyExists: async () => {
          headChecks += 1
          return true
        },
        getR2ObjectBuffer: async () => null,
        scanTemplateTree: async () => [],
        scanTemplateTreeFromR2: async () => [],
        getCurrentTemplateTree: async () => [],
        getTemplateFileCached: async () => null,
        invalidateTemplateCaches: () => {},
        streamFileToResponse: () => {},
        pdfService: {},
      })

      // 1. Malformed x-filename header returns 400 (not 500)
      const rBadHeader = makeMockRes()
      await routes.handle(
        {
          method: 'POST',
          headers: {
            'x-jenis': 'Invoice',
            'x-folder': 'Umum',
            'x-filename': '%E0%A4%A.docx',
          },
        },
        rBadHeader.res,
        '/api/templates/upload',
        new URL('http://localhost/api/templates/upload')
      )
      assert.equal(rBadHeader.res.statusCode, 400)

      // 2. Bounded R2 collision loop stops at 50 checks and falls back to timestamp suffix instead of looping forever
      headChecks = 0
      const rCollision = makeMockRes()
      await routes.handle(
        {
          method: 'POST',
          headers: {
            'x-jenis': 'Invoice',
            'x-folder': 'Umum',
            'x-filename': 'Penuh.docx',
          },
        },
        rCollision.res,
        '/api/templates/upload',
        new URL('http://localhost/api/templates/upload')
      )
      assert.equal(rCollision.res.statusCode, 200)
      assert.equal(headChecks, 50)
      assert.match(String(rCollision.res.body?.fileName || ''), /^Penuh \([a-z0-9]+\)\.docx$/i)

      // 3. Google sheet export aborts cleanly with 413 when streamed export exceeds 20 MB
      const origFetch = globalThis.fetch
      try {
        const bigChunk = new Uint8Array(6 * 1024 * 1024)
        globalThis.fetch = async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                for (let i = 0; i < 4; i += 1) controller.enqueue(bigChunk)
                controller.close()
              },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              },
            }
          )

        // Provide readRawBody with valid Google Sheet URL via a custom router instance
        const routesExport = createTemplatesRoutes({
          getR2Client: () => null,
          getS3: () => null,
          r2BucketName: '',
          templatesDir: tmpDir,
          distDir: tmpDir,
          requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
          requireRole: async () => ({ username: 'admin_nkp', role: 'admin' }),
          resolveRequestCompanyContext: async () => ({
            activeCompanyId: 'nkp',
            accessibleCompanyIds: ['nkp'],
            effectiveRole: 'admin',
            invalidRequestedCompany: false,
          }),
          readRawBody: async () =>
            Buffer.from(JSON.stringify({ url: 'https://docs.google.com/spreadsheets/d/1AbCDefGhIJkLMnOpQRStUvWxyZ123456/edit' })),
          sendJson,
          sanitizeSegment: (v, fb = 'Default') => String(v || '').trim() || fb,
          resolveInsideDir: (base, ...segs) => path.resolve(base, ...segs),
          encodeBase64Url: (s) => Buffer.from(s).toString('base64url'),
          decodeBase64Url: (s) => Buffer.from(s, 'base64url').toString('utf8'),
          buildR2Key: (...p) => p.join('/'),
          r2KeyExists: async () => false,
          getR2ObjectBuffer: async () => null,
          scanTemplateTree: async () => [],
          scanTemplateTreeFromR2: async () => [],
          getCurrentTemplateTree: async () => [],
          getTemplateFileCached: async () => null,
          invalidateTemplateCaches: () => {},
          streamFileToResponse: () => {},
          pdfService: {},
        })
        const rExp = makeMockRes()
        await routesExport.handle(
          { method: 'POST', headers: {} },
          rExp.res,
          '/api/invoice/google-sheet-export',
          new URL('http://localhost/api/invoice/google-sheet-export')
        )
        assert.equal(rExp.res.statusCode, 413)
      } finally {
        globalThis.fetch = origFetch
      }

      // 4. R2 rename error is sanitized (never leaks secret-r2-token)
      const rRename = makeMockRes()
      const routesRename = createTemplatesRoutes({
        getR2Client: () => ({
          async send() {
            throw new Error('SignatureDoesNotMatch secret-r2-token')
          },
        }),
        getS3: () => ({
          PutObjectCommand: class PutObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          CopyObjectCommand: class CopyObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
          DeleteObjectCommand: class DeleteObjectCommand {
            constructor(input) {
              this.input = input
            }
          },
        }),
        r2BucketName: 'sidandi-test',
        templatesDir: tmpDir,
        distDir: tmpDir,
        requireIdentity: async () => ({ username: 'admin_nkp', role: 'admin' }),
        requireRole: async () => ({ username: 'admin_nkp', role: 'admin' }),
        resolveRequestCompanyContext: async () => ({
          activeCompanyId: 'nkp',
          accessibleCompanyIds: ['nkp'],
          effectiveRole: 'admin',
          invalidRequestedCompany: false,
        }),
        readRawBody: async () =>
          Buffer.from(
            JSON.stringify({
              jenis: 'Invoice',
              folder: 'Umum',
              oldFileName: 'A.docx',
              newFileName: 'B.docx',
            })
          ),
        sendJson,
        sanitizeSegment: (v, fb = 'Default') => String(v || '').trim() || fb,
        resolveInsideDir: (base, ...segs) => path.resolve(base, ...segs),
        encodeBase64Url: (s) => Buffer.from(s).toString('base64url'),
        decodeBase64Url: (s) => Buffer.from(s, 'base64url').toString('utf8'),
        buildR2Key: (...p) => p.join('/'),
        r2KeyExists: async (k) => k.endsWith('A.docx'),
        getR2ObjectBuffer: async () => null,
        scanTemplateTree: async () => [],
        scanTemplateTreeFromR2: async () => [],
        getCurrentTemplateTree: async () => [],
        getTemplateFileCached: async () => null,
        invalidateTemplateCaches: () => {},
        streamFileToResponse: () => {},
        pdfService: {},
      })
      await routesRename.handle(
        { method: 'POST', headers: {} },
        rRename.res,
        '/api/templates/rename-file',
        new URL('http://localhost/api/templates/rename-file')
      )
      assert.equal(rRename.res.statusCode, 404)
      assert.ok(!JSON.stringify(rRename.res.body).includes('secret-r2-token'))
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('[REL-H3 & REL-H4] pdfEngine queues .doc->.docx conversion under PDF_MAX_QUEUE and preview-server sets HTTP keep-alive & uncaught shutdown', async () => {
    // 1. .doc->.docx queue saturation (PDF_MAX_QUEUE=1) rejects 3rd waiter with 503
    const prevMaxQueue = process.env.PDF_MAX_QUEUE
    process.env.PDF_MAX_QUEUE = '1'
    let releaseFirst
    const gate = new Promise((r) => {
      releaseFirst = r
    })
    try {
      const engine = createPdfEngine({
        docToDocxConverter: async (buf) => {
          if (buf.toString('utf8') === 'DOC_1') await gate
          return buildOoxmlBuffer('docx')
        },
      })
      const p1 = engine.convertDocBufferToDocxBuffer(Buffer.from('DOC_1'))
      await assert.rejects(
        engine.convertDocBufferToDocxBuffer(Buffer.from('DOC_2')),
        (err) => err?.statusCode === 503
      )
      releaseFirst()
      await p1
      const pAfter = await engine.convertDocBufferToDocxBuffer(Buffer.from('DOC_AFTER'))
      assert.ok(Buffer.isBuffer(pAfter) && pAfter.length > 0)
    } finally {
      releaseFirst?.()
      if (prevMaxQueue === undefined) delete process.env.PDF_MAX_QUEUE
      else process.env.PDF_MAX_QUEUE = prevMaxQueue
    }

    // 2. Structural hardening in preview-server.mjs
    const srvCode = fs.readFileSync(path.join(ROOT_DIR, 'preview-server.mjs'), 'utf8')
    assert.match(srvCode, /keepAliveTimeout\s*=\s*65_000/)
    assert.match(srvCode, /headersTimeout\s*=\s*66_000/)
    assert.match(srvCode, /uncaughtException[\s\S]{0,180}shutdown\('UNCAUGHT_EXCEPTION',\s*1\)/)
    assert.match(srvCode, /pathname\s*!==\s*'\/api\/templates\/convert-doc'/)
    assert.match(srvCode, /maxAttempts:\s*3/)
    assert.match(srvCode, /NodeHttpHandler/)
    assert.match(srvCode, /EXPOSE_BOOT_ERROR/)
    assert.match(srvCode, /enforceEndpointRateLimit/)
  })
})
