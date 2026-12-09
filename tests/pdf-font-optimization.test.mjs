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

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

describe('Server PDF Engine — Dedup, Pre-Spawn Abort, & Alias Cache', () => {
  it('1. mendeduplikasi request konversi konkuren untuk buffer DOCX yang identik', async () => {
    let calls = 0
    const engine = createPdfEngine({
      converter: async (buf) => {
        calls += 1
        await new Promise((r) => setTimeout(r, 35))
        return Buffer.from(`PDF:${buf.toString('utf8')}`)
      },
    })

    const sample = Buffer.from('PK_SAME_DOCX_CONTENT')
    const [a, b, c] = await Promise.all([
      engine.convertDocxBufferToPdfBuffer(sample),
      engine.convertDocxBufferToPdfBuffer(sample),
      engine.convertDocxBufferToPdfBuffer(sample),
    ])

    assert.equal(calls, 1)
    assert.equal(a.toString('utf8'), 'PDF:PK_SAME_DOCX_CONTENT')
    assert.equal(b.toString('utf8'), 'PDF:PK_SAME_DOCX_CONTENT')
    assert.equal(c.toString('utf8'), 'PDF:PK_SAME_DOCX_CONTENT')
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
        return Buffer.from(`PDF:${tag}`)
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
    assert.equal(r1.toString('utf8'), 'PDF:JOB_1')
    assert.equal(r3.toString('utf8'), 'PDF:JOB_3')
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
