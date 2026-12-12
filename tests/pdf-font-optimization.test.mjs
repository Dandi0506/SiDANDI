import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createPdfEngine } from '../server/pdfEngine.mjs'
import {
  createExternalWorkerAdapter,
  createGoogleDriveAdapter,
  resolveCloudPdfAdapterFromEnv,
} from '../server/pdfCloudAdapters.mjs'
import { isValidScopedR2Key } from '../server/security.mjs'
import { createTemplatesRoutes } from '../server/routes/templates.mjs'
import { createArchiveRoutes } from '../server/routes/archive.mjs'
import os from 'node:os'
import PizZip from 'pizzip'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

describe('Server PDF Engine — Dedup, Pre-Spawn Abort, & Alias Cache', () => {
  it('1. mendeduplikasi request konversi konkuren untuk buffer DOCX yang identik', async () => {
    let calls = 0
    const engine = createPdfEngine({
      converter: async (buf) => {
        calls += 1
        await new Promise((r) => setTimeout(r, 35))
        return Buffer.from(`%PDF-1.4 ${buf.toString('utf8')}`)
      },
    })

    const sample = Buffer.from('PK_SAME_DOCX_CONTENT')
    const [a, b, c] = await Promise.all([
      engine.convertDocxBufferToPdfBuffer(sample),
      engine.convertDocxBufferToPdfBuffer(sample),
      engine.convertDocxBufferToPdfBuffer(sample),
    ])

    assert.equal(calls, 1)
    assert.equal(a.toString('utf8'), '%PDF-1.4 PK_SAME_DOCX_CONTENT')
    assert.equal(b.toString('utf8'), '%PDF-1.4 PK_SAME_DOCX_CONTENT')
    assert.equal(c.toString('utf8'), '%PDF-1.4 PK_SAME_DOCX_CONTENT')
  })

  it('2. membatalkan antrean job yang di-abort sebelum eksekusi konverter dimulai', async () => {
    const executed = []
    let releaseFirst
    const firstGate = new Promise((r) => {
      releaseFirst = r
    })

    const engine = createPdfEngine({
      converter: async (buf) => {
        const tag = buf.toString('utf8')
        executed.push(tag)
        if (tag === 'JOB_1') {
          await firstGate
        }
        return Buffer.from(`%PDF-1.4 ${tag}`)
      },
    })

    const ctrl2 = new AbortController()
    const p1 = engine.convertDocxBufferToPdfBuffer(Buffer.from('JOB_1'))
    const p2 = engine.convertDocxBufferToPdfBuffer(Buffer.from('JOB_2'), { signal: ctrl2.signal })
    const p3 = engine.convertDocxBufferToPdfBuffer(Buffer.from('JOB_3'))

    // Batalkan JOB_2 saat masih menunggu di belakang JOB_1
    ctrl2.abort()
    await assert.rejects(p2, (err) => err && err.name === 'AbortError')

    releaseFirst()
    const [r1, r3] = await Promise.all([p1, p3])
    assert.equal(r1.toString('utf8'), '%PDF-1.4 JOB_1')
    assert.equal(r3.toString('utf8'), '%PDF-1.4 JOB_3')
    assert.deepEqual(executed, ['JOB_1', 'JOB_3'])
  })

  it('3. mendukung alias cache versi dokumen dan invalidasi berbasis prefix', async () => {
    let calls = 0
    const engine = createPdfEngine({
      converter: async () => {
        calls += 1
        return Buffer.from(`%PDF-1.4 mock-${calls}`)
      },
    })

    const alias = 'archive:doc-42:Archive/nkp/User/surat.docx:1700000000000'
    assert.equal(engine.getCachedPdfByAlias(alias), null)

    const out = await engine.convertDocxBufferToPdfBuffer(Buffer.from('PK_ARCHIVE_1'), {
      cacheAlias: alias,
    })
    assert.equal(calls, 1)
    assert.equal(engine.getCachedPdfByAlias(alias)?.toString('utf8'), out.toString('utf8'))

    engine.invalidateCacheAlias('archive:doc-42:')
    assert.equal(engine.getCachedPdfByAlias(alias), null)
  })
})

describe('Docker Fontconfig & LibreOffice Metric-Compatible Fonts', () => {
  const fontsConfPath = path.join(ROOT_DIR, 'docker', 'fonts-local.conf')
  const dockerfilePath = path.join(ROOT_DIR, 'Dockerfile')

  it('1. docker/fonts-local.conf memetakan font Office populer ke padanan metrik Linux', () => {
    const conf = fs.readFileSync(fontsConfPath, 'utf8')
    assert.match(conf, /<fontconfig>[\s\S]*<\/fontconfig>/)
    for (const family of [
      'Aptos',
      'Calibri',
      'Cambria',
      'Times New Roman',
      'Arial Narrow',
      'Bookman Old Style',
      'Century Gothic',
      'Georgia',
      'Segoe UI',
    ]) {
      assert.ok(conf.includes(`<family>${family}</family>`), `Missing alias for ${family}`)
    }
  })

  it('2. Dockerfile memasang paket font metrik tambahan, menyalin fonts-local.conf, dan menjalankan fc-cache', () => {
    const dockerfile = fs.readFileSync(dockerfilePath, 'utf8')
    for (const pkg of ['fonts-croscore', 'fonts-urw-base35', 'fonts-texgyre', 'fonts-ebgaramond']) {
      assert.ok(dockerfile.includes(pkg), `Missing font package ${pkg} in Dockerfile`)
    }
    assert.match(dockerfile, /COPY docker\/fonts-local\.conf \/etc\/fonts\/local\.conf/)
    assert.match(dockerfile, /RUN fc-cache -f/)
  })
})

describe('Cloud PDF Offload Adapters & Fallback Engine', () => {
  it('1. createExternalWorkerAdapter mendukung mode Gotenberg multipart dan validasi %PDF', async () => {
    const calls = []
    const adapter = createExternalWorkerAdapter({
      url: 'https://gotenberg.example.com/forms/libreoffice/convert',
      apiKey: 'secret-key-1',
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => Uint8Array.from(Buffer.from('%PDF-1.7 worker-ok')).buffer,
        }
      },
    })

    const out = await adapter.convert(Buffer.from('PK_SAMPLE_DOCX'))
    assert.equal(out.toString('utf8'), '%PDF-1.7 worker-ok')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].init.headers.Authorization, 'Bearer secret-key-1')
    assert.equal(calls[0].init.headers['X-API-Key'], 'secret-key-1')
    assert.ok(calls[0].init.body instanceof FormData)

    const badAdapter = createExternalWorkerAdapter({
      url: 'https://worker.example.com/convert',
      mode: 'raw',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => Uint8Array.from(Buffer.from('NOT_A_PDF')).buffer,
      }),
    })
    await assert.rejects(badAdapter.convert(Buffer.from('PK_RAW')), /bukan berkas PDF/i)
  })

  it('2. createGoogleDriveAdapter melakukan OAuth token caching, upload, export PDF, dan selalu hapus file sementara', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })

    const requestLog = []
    let failExport = false
    const adapter = createGoogleDriveAdapter({
      clientEmail: 'sidandi-bot@example.iam.gserviceaccount.com',
      privateKey,
      fetchImpl: async (url, init) => {
        const u = String(url)
        requestLog.push(`${init.method} ${u}`)
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ access_token: 'tok-xyz', expires_in: 3600 }),
          }
        }
        if (u.includes('/upload/drive/v3/files')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 'tmp-drive-file-1' }),
          }
        }
        if (u.includes('/export?mimeType=application/pdf')) {
          if (failExport) {
            return { ok: false, status: 500, text: async () => 'export boom' }
          }
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => Uint8Array.from(Buffer.from('%PDF-1.4 gdrive-ok')).buffer,
          }
        }
        if (init.method === 'DELETE' && u.includes('/drive/v3/files/tmp-drive-file-1')) {
          return { ok: true, status: 204, text: async () => '' }
        }
        throw new Error(`Unexpected URL ${u}`)
      },
    })

    const firstPdf = await adapter.convert(Buffer.from('PK_DRIVE_1'))
    assert.equal(firstPdf.toString('utf8'), '%PDF-1.4 gdrive-ok')

    // Panggilan kedua memakai cached token (tidak memanggil oauth2 token lagi) dan tetap hapus file meski export gagal
    failExport = true
    await assert.rejects(adapter.convert(Buffer.from('PK_DRIVE_2')), /export gagal/i)

    const tokenCalls = requestLog.filter((line) => line.includes('oauth2.googleapis.com/token'))
    const deleteCalls = requestLog.filter((line) => line.startsWith('DELETE '))
    assert.equal(tokenCalls.length, 1)
    assert.equal(deleteCalls.length, 2)
  })

  it('3. createPdfEngine memakai cloudAdapter lalu fallback ke converter lokal bila cloud gagal, serta menghormati PDF_ENGINE=libreoffice', async () => {
    assert.equal(
      resolveCloudPdfAdapterFromEnv({
        PDF_ENGINE: 'libreoffice',
        PDF_CONVERTER_URL: 'https://worker.example.com/convert',
      }),
      null
    )

    let cloudCalls = 0
    let localCalls = 0
    const engine = createPdfEngine({
      cloudAdapter: {
        engine: 'external',
        version: 'Mock Cloud',
        async convert() {
          cloudCalls += 1
          throw new Error('Cloud worker unavailable')
        },
      },
      converter: async () => {
        localCalls += 1
        return Buffer.from('%PDF-1.4 local-fallback')
      },
    })

    assert.equal(engine.getEngine(), 'external')
    const result = await engine.convertDocxBufferToPdfBuffer(Buffer.from('PK_FALLBACK_DOCX'))
    assert.equal(result.toString('utf8'), '%PDF-1.4 local-fallback')
    assert.equal(cloudCalls, 1)
    assert.equal(localCalls, 1)
  })
})

describe('Gate PDF-1 — Per-Tenant L1/L2 Cache, Versioning, & Fail-Closed Guards', () => {
  it('PDF-L1-01: mengisolasi L1 RAM cache & in-flight dedup antar tenant untuk buffer DOCX identik', async () => {
    let calls = 0
    const engine = createPdfEngine({
      engine: 'libreoffice',
      converter: async (_buf, opts) => {
        calls += 1
        await new Promise((r) => setTimeout(r, 20))
        return Buffer.from(`%PDF-1.4 tenant=${opts?.companyId || 'none'} call=${calls}`)
      },
    })

    const sameDocx = Buffer.from('PK_IDENTICAL_DOCX_ACROSS_TENANTS')
    const metaA1 = []
    const metaB1 = []
    const metaA2 = []

    const [resA, resB] = await Promise.all([
      engine.convertDocxBufferToPdfBuffer(sameDocx, { companyId: 'nkp', onMeta: (m) => metaA1.push(m) }),
      engine.convertDocxBufferToPdfBuffer(sameDocx, { companyId: 'phl', onMeta: (m) => metaB1.push(m) }),
    ])

    // Harus 2 kali konversi terpisah (tidak saling berbagi in-flight atau L1)
    assert.equal(calls, 2)
    assert.match(resA.toString('utf8'), /tenant=nkp/)
    assert.match(resB.toString('utf8'), /tenant=phl/)
    assert.deepEqual(metaA1[0], { cacheStatus: 'MISS', engine: 'libreoffice' })
    assert.deepEqual(metaB1[0], { cacheStatus: 'MISS', engine: 'libreoffice' })

    // Panggilan ulang tenant nkp mengenai HIT-L1
    const resA2 = await engine.convertDocxBufferToPdfBuffer(sameDocx, {
      companyId: 'nkp',
      onMeta: (m) => metaA2.push(m),
    })
    assert.equal(calls, 2)
    assert.equal(resA2.toString('utf8'), resA.toString('utf8'))
    assert.deepEqual(metaA2[0], { cacheStatus: 'HIT-L1', engine: 'ram-cache' })
  })

  it('PDF-L2-01: L2 R2 cache HIT mengembalikan %PDF valid, mengisi L1, dan memancarkan HIT-L2 tanpa memanggil converter (dengan PDF_CACHE_VERSION)', async () => {
    const sampleDocx = Buffer.from('PK_L2_CACHE_HIT_DOCX')
    const expectedHash = crypto.createHash('sha256').update('v2:').update(sampleDocx).digest('hex')
    const expectedKey = `pdf-cache/nkp/${expectedHash}.pdf`
    const store = new Map([[expectedKey, Buffer.from('%PDF-1.7 cached-in-r2')]])
    const getLog = []
    let converterCalls = 0

    const engine = createPdfEngine({
      cacheVersion: 'v2',
      l2Cache: {
        async get(key) {
          getLog.push(key)
          return store.get(key) || null
        },
        async put(key, buf) {
          store.set(key, buf)
        },
      },
      converter: async () => {
        converterCalls += 1
        return Buffer.from('%PDF-1.4 should-not-run')
      },
    })

    const meta1 = []
    const out1 = await engine.convertDocxBufferToPdfBuffer(sampleDocx, {
      companyId: 'nkp',
      onMeta: (m) => meta1.push(m),
    })
    assert.equal(converterCalls, 0)
    assert.equal(out1.toString('utf8'), '%PDF-1.7 cached-in-r2')
    assert.deepEqual(getLog, [expectedKey])
    assert.deepEqual(meta1[0], { cacheStatus: 'HIT-L2', engine: 'r2-cache' })

    // Panggilan kedua harus mengenai L1 tanpa menyentuh R2 lagi
    const meta2 = []
    const out2 = await engine.convertDocxBufferToPdfBuffer(sampleDocx, {
      companyId: 'nkp',
      onMeta: (m) => meta2.push(m),
    })
    assert.equal(getLog.length, 1)
    assert.equal(out2.toString('utf8'), '%PDF-1.7 cached-in-r2')
    assert.deepEqual(meta2[0], { cacheStatus: 'HIT-L1', engine: 'ram-cache' })
  })

  it('PDF-L2-02: isValidScopedR2Key menolak key lintas tenant & tanpa tenant, serta L2 dilewati fail-closed jika companyId kosong', async () => {
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/abcdef.pdf', 'pdf-cache/', ['nkp']), true)
    assert.equal(isValidScopedR2Key('pdf-cache/phl/abcdef.pdf', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/abcdef.pdf', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/../phl/abcdef.pdf', 'pdf-cache/', ['nkp']), false)
    assert.equal(isValidScopedR2Key('pdf-cache/nkp/', 'pdf-cache/', ['nkp']), false)

    let l2Touched = false
    const engine = createPdfEngine({
      l2Cache: {
        async get() {
          l2Touched = true
          return null
        },
        async put() {
          l2Touched = true
        },
      },
      converter: async () => Buffer.from('%PDF-1.4 unscoped-ok'),
    })

    const out = await engine.convertDocxBufferToPdfBuffer(Buffer.from('PK_NO_TENANT'))
    assert.equal(out.toString('utf8'), '%PDF-1.4 unscoped-ok')
    assert.equal(l2Touched, false)
  })

  it('PDF-L2-03: graceful degradation saat R2 error dan isPdfBuffer menolak output converter lokal non-PDF', async () => {
    let converterCalls = 0
    const resilientEngine = createPdfEngine({
      engine: 'libreoffice',
      l2Cache: {
        async get() {
          throw new Error('R2 temporary outage')
        },
        async put() {
          throw new Error('R2 write failed')
        },
      },
      converter: async () => {
        converterCalls += 1
        return Buffer.from('%PDF-1.4 fallback-after-r2-error')
      },
    })

    const out = await resilientEngine.convertDocxBufferToPdfBuffer(Buffer.from('PK_R2_DOWN'), {
      companyId: 'nkp',
    })
    assert.equal(converterCalls, 1)
    assert.equal(out.toString('utf8'), '%PDF-1.4 fallback-after-r2-error')

    // Output converter non-PDF wajib ditolak dengan statusCode 502
    const brokenEngine = createPdfEngine({
      engine: 'libreoffice',
      converter: async () => Buffer.from('<html>not a pdf</html>'),
    })
    await assert.rejects(
      brokenEngine.convertDocxBufferToPdfBuffer(Buffer.from('PK_BROKEN_LOCAL'), { companyId: 'nkp' }),
      (err) => err && err.statusCode === 502 && /PDF/i.test(err.message)
    )
  })

  it('PDF-ROUTE-01: templates.mjs meneruskan activeCompanyId & header X-Pdf-Cache, dan archive.mjs menolak fail-closed jika doc.company_id mismatch', async () => {
    const receivedOpts = []
    const makeRes = () => {
      const headers = {}
      return {
        statusCode: 0,
        headers,
        body: null,
        writableEnded: false,
        writeHead(code, h) {
          this.statusCode = code
          Object.assign(this.headers, h || {})
        },
        end(buf) {
          this.body = buf
          this.writableEnded = true
        },
      }
    }

    const tplRoutes = createTemplatesRoutes({
      getR2Client: () => null,
      getS3: () => ({}),
      r2BucketName: '',
      templatesDir: os.tmpdir(),
      distDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'tester', role: 'user' }),
      requireRole: async () => null,
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'phl',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['phl'],
        memberships: [{ companyId: 'phl', effectiveRole: 'user' }],
      }),
      readRawBody: async () => {
        const zip = new PizZip()
        zip.file('[Content_Types].xml', '<Types/>')
        zip.file('word/document.xml', '<w:document/>')
        return zip.generate({ type: 'nodebuffer' })
      },
      sendJson: (res, status, payload) => {
        res.statusCode = status
        res.body = payload
      },
      pdfService: {
        getEngine: () => 'libreoffice',
        convertDocxBufferToPdfBuffer: async (_buf, opts) => {
          receivedOpts.push(opts)
          opts?.onMeta?.({ cacheStatus: 'HIT-L2', engine: 'r2-cache' })
          return Buffer.from('%PDF-1.4 ok')
        },
      },
    })

    const tplRes = makeRes()
    await tplRoutes.handle({ method: 'POST', headers: {} }, tplRes, '/api/preview-pdf', new URL('http://localhost/api/preview-pdf'))
    assert.equal(tplRes.statusCode, 200)
    assert.equal(receivedOpts[0]?.companyId, 'phl')
    assert.equal(tplRes.headers['X-Pdf-Cache'], 'HIT-L2')
    assert.equal(tplRes.headers['X-Pdf-Engine'], 'r2-cache')

    // Archive preview fail-closed bila doc.company_id !== activeCompanyId (meski user adalah author & punya akses)
    let archiveConverterCalled = false
    const archiveRoutes = createArchiveRoutes({
      getDbPool: () => ({
        async query() {
          return {
            rows: [
              {
                id: 'doc-mismatch',
                company_id: 'phl',
                author_username: 'tester',
                r2_key: 'Archive/phl/tester/file.docx',
                updated_at: new Date().toISOString(),
                file_size: 123,
              },
            ],
          }
        },
      }),
      getR2Client: () => null,
      getS3: () => ({}),
      getR2ObjectBuffer: async () => Buffer.from('PK\x03\x04'),
      getPdfEngine: () => 'libreoffice',
      convertDocxBufferToPdfBuffer: async () => {
        archiveConverterCalled = true
        return Buffer.from('%PDF-1.4')
      },
      getCachedPdfByAlias: () => null,
      invalidateCacheAlias: () => {},
      r2BucketName: '',
      archivePrefix: 'Archive/',
      dataDir: os.tmpdir(),
      requireIdentity: async () => ({ username: 'tester', role: 'user' }),
      resolveRequestCompanyContext: async () => ({
        activeCompanyId: 'nkp',
        effectiveRole: 'user',
        invalidRequestedCompany: false,
        accessibleCompanyIds: ['nkp', 'phl'],
        memberships: [
          { companyId: 'nkp', effectiveRole: 'user' },
          { companyId: 'phl', effectiveRole: 'user' },
        ],
      }),
      readRawBody: async () => Buffer.alloc(0),
      sendJson: (res, status, payload) => {
        res.statusCode = status
        res.body = payload
      },
    })

    const archRes = makeRes()
    await archiveRoutes.handle(
      { method: 'GET', headers: {} },
      archRes,
      '/api/archive/doc-mismatch/preview',
      new URL('http://localhost/api/archive/doc-mismatch/preview')
    )
    assert.equal(archRes.statusCode, 403)
    assert.equal(archRes.body?.code, 'TENANT_ACCESS_DENIED')
    assert.equal(archiveConverterCalled, false)
  })
})
