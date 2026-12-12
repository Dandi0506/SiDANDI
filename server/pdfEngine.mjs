import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { resolveCloudPdfAdapterFromEnv, isPdfBuffer } from './pdfCloudAdapters.mjs'
import { isValidScopedR2Key } from './security.mjs'

const execFileAsync = promisify(execFile)

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function createPdfEngine(overrides = {}) {
  // Windows: Microsoft Word (COM). Linux/Docker/Render: LibreOffice headless (soffice).
  // LibreOffice tidak bisa dijalankan paralel dengan profil yang sama, jadi konversi diantrekan satu per satu.
  const PDF_TIMEOUT_MS = envInt('PDF_TIMEOUT_SECONDS', 90, 10, 300) * 1000
  const PDF_MAX_QUEUE = envInt('PDF_MAX_QUEUE', 6, 1, 50)
  const PDF_CLOUD_CONCURRENCY = envInt('PDF_CLOUD_CONCURRENCY', 4, 1, 16)
  const PDF_CACHE_MAX_BYTES = envInt('PDF_CACHE_MB', 64, 0, 512) * 1024 * 1024
  const PDF_CACHE_VERSION = String(overrides?.cacheVersion ?? process.env.PDF_CACHE_VERSION ?? 'v1').trim() || 'v1'
  const PDF_CACHE_PREFIX = 'pdf-cache/'
  const MAX_ALIAS_CACHE_ENTRIES = 500
  const LO_PROFILE_DIR = path.join(os.tmpdir(), 'sidandi-lo-profile')
  const injectedConverter = typeof overrides?.converter === 'function' ? overrides.converter : null
  const l2Cache =
    overrides?.l2Cache &&
    typeof overrides.l2Cache.get === 'function' &&
    typeof overrides.l2Cache.put === 'function'
      ? overrides.l2Cache
      : null
  let cloudAdapter =
    overrides?.cloudAdapter && typeof overrides.cloudAdapter.convert === 'function'
      ? overrides.cloudAdapter
      : null

  let pdfEngine = cloudAdapter
    ? cloudAdapter.engine || 'external'
    : injectedConverter
      ? overrides.engine || 'mock'
      : null // 'external' | 'google-drive' | 'word' | 'libreoffice' | null
  let pdfEngineVersion = cloudAdapter
    ? cloudAdapter.version || 'External PDF Worker'
    : injectedConverter
      ? overrides.version || 'Mock Converter'
      : ''
  let fallbackLocalEngine = injectedConverter ? overrides.engine || 'mock' : null
  let sofficeBin = 'soffice'
  let pdfQueue = Promise.resolve()
  let pdfQueueLength = 0
  let cloudActiveCount = 0
  const cloudSlotWaiters = []
  const pdfCache = new Map() // ${tenantScope}:${sha256} -> Buffer; urutan Map = LRU
  let pdfCacheBytes = 0
  const inFlightJobs = new Map() // ${tenantScope}:${sha256} -> { promise, waiters, abortController, resolvedEngine }
  const aliasToHash = new Map() // ${tenantScope}:${alias} -> ${tenantScope}:${sha256}
  let warmupPromise = null

  function normalizeCompanyId(raw) {
    const clean = String(raw || '').trim().toLowerCase()
    if (!clean || !/^[a-z0-9_-]{1,64}$/.test(clean)) return ''
    return clean
  }

  function computeDocxHash(docxBuffer) {
    return crypto
      .createHash('sha256')
      .update(`${PDF_CACHE_VERSION}:`)
      .update(docxBuffer)
      .digest('hex')
  }

  function scopeAlias(alias, companyId) {
    const cleanAlias = typeof alias === 'string' ? alias.trim() : ''
    if (!cleanAlias) return ''
    const scope = normalizeCompanyId(companyId) || '_unscoped'
    return `${scope}:${cleanAlias}`
  }

  function buildL2CacheKey(companyId, sha256) {
    const cleanCo = normalizeCompanyId(companyId)
    if (!cleanCo || !sha256) return ''
    const key = `${PDF_CACHE_PREFIX}${cleanCo}/${sha256}.pdf`
    return isValidScopedR2Key(key, PDF_CACHE_PREFIX, [cleanCo]) ? key : ''
  }

  function createAbortError(message = 'Permintaan pratinjau PDF dibatalkan klien.') {
    const err = new Error(message)
    err.name = 'AbortError'
    err.statusCode = 499
    return err
  }

  function recordCacheEntry(key, pdfBuffer, cacheAlias) {
    if (PDF_CACHE_MAX_BYTES > 0 && pdfBuffer && pdfBuffer.length <= PDF_CACHE_MAX_BYTES / 2) {
      if (pdfCache.has(key)) {
        const old = pdfCache.get(key)
        pdfCacheBytes -= old.length
        pdfCache.delete(key)
      }
      pdfCache.set(key, pdfBuffer)
      pdfCacheBytes += pdfBuffer.length
      for (const [k, v] of pdfCache) {
        if (pdfCacheBytes <= PDF_CACHE_MAX_BYTES) break
        pdfCache.delete(k)
        pdfCacheBytes -= v.length
      }
    }
    if (cacheAlias) {
      if (aliasToHash.has(cacheAlias)) {
        aliasToHash.delete(cacheAlias)
      }
      aliasToHash.set(cacheAlias, key)
      while (aliasToHash.size > MAX_ALIAS_CACHE_ENTRIES) {
        const oldestAlias = aliasToHash.keys().next().value
        if (oldestAlias === undefined) break
        aliasToHash.delete(oldestAlias)
      }
    }
  }

  function getCachedPdfByAlias(alias, opts = {}) {
    const scopedAlias = scopeAlias(alias, opts?.companyId)
    if (!scopedAlias) return null
    const hash = aliasToHash.get(scopedAlias)
    if (!hash) return null
    const hit = pdfCache.get(hash)
    if (!hit) {
      aliasToHash.delete(scopedAlias)
      return null
    }
    pdfCache.delete(hash)
    pdfCache.set(hash, hit)
    return hit
  }

  function invalidateCacheAlias(prefix, opts = {}) {
    if (!prefix) return
    const explicitCo = normalizeCompanyId(opts?.companyId)
    for (const scopedAlias of Array.from(aliasToHash.keys())) {
      if (explicitCo) {
        if (scopedAlias.startsWith(`${explicitCo}:${prefix}`)) {
          aliasToHash.delete(scopedAlias)
        }
      } else {
        const sepIdx = scopedAlias.indexOf(':')
        const rawAlias = sepIdx >= 0 ? scopedAlias.slice(sepIdx + 1) : scopedAlias
        if (rawAlias.startsWith(prefix)) {
          aliasToHash.delete(scopedAlias)
        }
      }
    }
  }

  async function convertDocxWithWord(docxBuffer) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-pdf-'))
    const docxPath = path.join(tempDir, 'input.docx')
    const pdfPath = path.join(tempDir, 'output.pdf')
    const psPath = path.join(tempDir, 'convert.ps1')

    try {
      await fsp.writeFile(docxPath, docxBuffer)

      const psScript = `
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  try {
    $word.Options.CheckSpellingAsYouType = $false
    $word.Options.CheckGrammarAsYouType = $false
  } catch {}
  $doc = $word.Documents.Open('${docxPath.replace(/'/g, "''")}', $false, $true, $false)
  # 17 = wdExportFormatPDF
  $doc.ExportAsFixedFormat('${pdfPath.replace(/'/g, "''")}', 17)
} finally {
  if ($doc -ne $null) {
    try { $doc.Close($false) } catch {}
  }
  if ($word -ne $null) {
    try { $word.Quit() } catch {}
  }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
      await fsp.writeFile(psPath, psScript, 'utf8')

      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
        { timeout: PDF_TIMEOUT_MS }
      )

      return await fsp.readFile(pdfPath)
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function detect() {
    if (injectedConverter || overrides?.cloudAdapter) {
      return
    }
    cloudAdapter = resolveCloudPdfAdapterFromEnv(process.env, { timeoutMs: PDF_TIMEOUT_MS })
    fallbackLocalEngine = null
    let localVersion = ''

    if (process.platform === 'win32' && String(process.env.PDF_ENGINE || '').toLowerCase() !== 'libreoffice') {
      fallbackLocalEngine = 'word'
      localVersion = 'Microsoft Word (COM)'
    } else {
      const candidates = [
        process.env.SOFFICE_PATH,
        'soffice',
        'libreoffice',
        '/usr/bin/soffice',
        '/opt/libreoffice/program/soffice',
        'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      ].filter(Boolean)
      for (const bin of candidates) {
        try {
          const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 30000 })
          sofficeBin = bin
          fallbackLocalEngine = 'libreoffice'
          localVersion = String(stdout).trim().split('\n')[0]
          break
        } catch {
          // coba kandidat berikutnya
        }
      }
    }

    if (cloudAdapter) {
      pdfEngine = cloudAdapter.engine
      pdfEngineVersion = cloudAdapter.version
      return
    }

    pdfEngine = fallbackLocalEngine
    pdfEngineVersion = localVersion
  }

  async function convertDocxWithLibreOffice(docxBuffer) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-pdf-'))
    const inPath = path.join(tempDir, 'input.docx')
    try {
      await fsp.writeFile(inPath, docxBuffer)
      await execFileAsync(
        sofficeBin,
        [
          `-env:UserInstallation=${pathToFileURL(LO_PROFILE_DIR).href}`,
          '--headless',
          '--norestore',
          '--nolockcheck',
          '--nodefault',
          '--nologo',
          '--nofirststartwizard',
          '--convert-to',
          'pdf:writer_pdf_Export',
          '--outdir',
          tempDir,
          inPath,
        ],
        { timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL', env: { ...process.env, HOME: process.env.HOME || os.tmpdir() } }
      )
      return await fsp.readFile(path.join(tempDir, 'input.pdf'))
    } catch (err) {
      // Profil bisa rusak bila proses dimatikan paksa: hapus agar dibuat ulang pada konversi berikutnya.
      await fsp.rm(LO_PROFILE_DIR, { recursive: true, force: true }).catch(() => {})
      throw err
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function runWarmupTask() {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-pdf-warmup-'))
    const inPath = path.join(tempDir, 'warmup.txt')
    try {
      await fsp.writeFile(inPath, 'SiDANDI PDF warmup\n', 'utf8')
      await execFileAsync(
        sofficeBin,
        [
          `-env:UserInstallation=${pathToFileURL(LO_PROFILE_DIR).href}`,
          '--headless',
          '--norestore',
          '--nolockcheck',
          '--nodefault',
          '--nologo',
          '--nofirststartwizard',
          '--convert-to',
          'pdf:writer_pdf_Export',
          '--outdir',
          tempDir,
          inPath,
        ],
        { timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL', env: { ...process.env, HOME: process.env.HOME || os.tmpdir() } }
      )
    } catch {
      // Abaikan kegagalan warmup agar tidak memengaruhi startup server
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  function warmup() {
    if (injectedConverter) return Promise.resolve()
    if (pdfEngine !== 'libreoffice') return Promise.resolve()
    if (process.env.SIDANDI_SKIP_PDF_WARMUP === '1') return Promise.resolve()
    if (warmupPromise) return warmupPromise
    const job = pdfQueue.then(() => runWarmupTask())
    pdfQueue = job.catch(() => {})
    warmupPromise = job.catch(() => {})
    return warmupPromise
  }

  function acquireCloudSlot() {
    if (cloudActiveCount < PDF_CLOUD_CONCURRENCY) {
      cloudActiveCount += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      cloudSlotWaiters.push(() => {
        cloudActiveCount += 1
        resolve()
      })
    })
  }

  function releaseCloudSlot() {
    cloudActiveCount = Math.max(0, cloudActiveCount - 1)
    const next = cloudSlotWaiters.shift()
    if (next) next()
  }

  function enqueueLocalJob(createdEntry, docxBuffer, opts) {
    const job = pdfQueue.then(async () => {
      if (createdEntry.waiters <= 0) {
        throw createAbortError()
      }
      if (injectedConverter) {
        return await injectedConverter(docxBuffer, opts)
      }
      return fallbackLocalEngine === 'word'
        ? await convertDocxWithWord(docxBuffer)
        : await convertDocxWithLibreOffice(docxBuffer)
    })
    pdfQueue = job.catch(() => {})
    return job
  }

  async function convertDocxBufferToPdfBuffer(docxBuffer, opts = {}) {
    if (!pdfEngine && !injectedConverter && !cloudAdapter) {
      throw Object.assign(new Error('Server tidak memiliki mesin konversi PDF (Microsoft Word atau LibreOffice).'), {
        statusCode: 501,
      })
    }
    const signal = opts?.signal
    const cacheAlias = typeof opts?.cacheAlias === 'string' ? opts.cacheAlias : ''
    const companyId = normalizeCompanyId(opts?.companyId)
    const onMeta = typeof opts?.onMeta === 'function' ? opts.onMeta : null
    if (signal?.aborted) {
      throw createAbortError()
    }

    const sha256 = computeDocxHash(docxBuffer)
    const tenantScope = companyId || '_unscoped'
    const key = `${tenantScope}:${sha256}`
    const scopedAlias = scopeAlias(cacheAlias, companyId)

    const hit = pdfCache.get(key)
    if (hit) {
      pdfCache.delete(key)
      pdfCache.set(key, hit)
      if (scopedAlias) {
        recordCacheEntry(key, hit, scopedAlias)
      }
      onMeta?.({ cacheStatus: 'HIT-L1', engine: 'ram-cache' })
      return hit
    }

    const r2Key = l2Cache && companyId ? buildL2CacheKey(companyId, sha256) : ''
    if (r2Key && !inFlightJobs.has(key)) {
      let l2Buf = null
      try {
        l2Buf = await l2Cache.get(r2Key)
      } catch (err) {
        console.warn('[PDF] Gagal membaca L2 R2 cache, lanjut ke konverter:', err?.message || err)
        l2Buf = null
      }
      if (signal?.aborted) {
        throw createAbortError()
      }
      if (l2Buf !== null && l2Buf !== undefined) {
        if (isPdfBuffer(l2Buf)) {
          recordCacheEntry(key, l2Buf, scopedAlias)
          onMeta?.({ cacheStatus: 'HIT-L2', engine: 'r2-cache' })
          return l2Buf
        }
        console.warn('[PDF] Payload L2 R2 cache bukan PDF valid (%PDF), fallback ke konverter.')
      }
      const postL2Hit = pdfCache.get(key)
      if (postL2Hit) {
        pdfCache.delete(key)
        pdfCache.set(key, postL2Hit)
        if (scopedAlias) {
          recordCacheEntry(key, postL2Hit, scopedAlias)
        }
        onMeta?.({ cacheStatus: 'HIT-L1', engine: 'ram-cache' })
        return postL2Hit
      }
    }

    let entry = inFlightJobs.get(key)
    if (!entry) {
      if (pdfQueueLength >= PDF_MAX_QUEUE) {
        throw Object.assign(new Error('Server sedang memproses banyak PDF. Coba lagi sebentar lagi.'), { statusCode: 503 })
      }
      const jobAbortController = new AbortController()
      const defaultLocalEngine = injectedConverter
        ? overrides.engine || 'mock'
        : fallbackLocalEngine || pdfEngine || 'libreoffice'
      const createdEntry = {
        waiters: 0,
        promise: null,
        abortController: jobAbortController,
        resolvedEngine: cloudAdapter ? cloudAdapter.engine || 'external' : defaultLocalEngine,
      }
      pdfQueueLength += 1
      let job
      if (cloudAdapter) {
        job = (async () => {
          await acquireCloudSlot()
          try {
            if (createdEntry.waiters <= 0) {
              throw createAbortError()
            }
            try {
              createdEntry.resolvedEngine = cloudAdapter.engine || 'external'
              return await cloudAdapter.convert(docxBuffer, {
                ...opts,
                signal: jobAbortController.signal,
              })
            } catch (cloudErr) {
              if (
                createdEntry.waiters <= 0 ||
                cloudErr?.name === 'AbortError' ||
                (!fallbackLocalEngine && !injectedConverter)
              ) {
                throw cloudErr
              }
              console.warn('[PDF] Cloud offload gagal, fallback ke engine lokal:', cloudErr?.message || cloudErr)
              createdEntry.resolvedEngine = defaultLocalEngine
              return await enqueueLocalJob(createdEntry, docxBuffer, opts)
            }
          } finally {
            releaseCloudSlot()
          }
        })()
      } else {
        createdEntry.resolvedEngine = defaultLocalEngine
        job = enqueueLocalJob(createdEntry, docxBuffer, opts)
      }

      createdEntry.promise = job
        .then((pdf) => {
          if (!isPdfBuffer(pdf)) {
            throw Object.assign(new Error('Output konversi bukan berkas PDF yang valid (%PDF).'), {
              statusCode: 502,
            })
          }
          recordCacheEntry(key, pdf, '')
          if (r2Key && l2Cache) {
            Promise.resolve(l2Cache.put(r2Key, pdf)).catch((err) => {
              console.warn('[PDF] Gagal menyimpan L2 R2 cache:', err?.message || err)
            })
          }
          return pdf
        })
        .catch((err) => {
          if (err && err.killed) {
            throw Object.assign(new Error('Konversi PDF melebihi batas waktu.'), { statusCode: 504 })
          }
          throw err
        })
        .finally(() => {
          pdfQueueLength -= 1
          if (inFlightJobs.get(key) === createdEntry) {
            inFlightJobs.delete(key)
          }
        })
      inFlightJobs.set(key, createdEntry)
      entry = createdEntry
    }

    entry.waiters += 1
    let settled = false
    let abortHandler = null
    try {
      const pdf = await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          entry.waiters = Math.max(0, entry.waiters - 1)
          if (entry.waiters === 0) entry.abortController?.abort()
          reject(createAbortError())
          return
        }
        if (signal && typeof signal.addEventListener === 'function') {
          abortHandler = () => {
            if (settled) return
            settled = true
            entry.waiters = Math.max(0, entry.waiters - 1)
            if (entry.waiters === 0) entry.abortController?.abort()
            reject(createAbortError())
          }
          signal.addEventListener('abort', abortHandler, { once: true })
        }
        entry.promise.then(
          (buf) => {
            if (settled) return
            settled = true
            resolve(buf)
          },
          (err) => {
            if (settled) return
            settled = true
            reject(err)
          }
        )
      })
      if (scopedAlias) {
        recordCacheEntry(key, pdf, scopedAlias)
      }
      onMeta?.({ cacheStatus: 'MISS', engine: entry.resolvedEngine || pdfEngine || 'unknown' })
      return pdf
    } finally {
      if (abortHandler && signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', abortHandler)
      }
    }
  }

  async function convertDocWithLibreOfficeToDocx(docBuffer) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-doc2docx-'))
    const inPath = path.join(tempDir, 'input.doc')
    try {
      await fsp.writeFile(inPath, docBuffer)
      await execFileAsync(
        sofficeBin,
        [
          `-env:UserInstallation=${pathToFileURL(LO_PROFILE_DIR).href}`,
          '--headless',
          '--norestore',
          '--nolockcheck',
          '--nodefault',
          '--nologo',
          '--nofirststartwizard',
          '--convert-to',
          'docx',
          '--outdir',
          tempDir,
          inPath,
        ],
        { timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL', env: { ...process.env, HOME: process.env.HOME || os.tmpdir() } }
      )
      return await fsp.readFile(path.join(tempDir, 'input.docx'))
    } catch (err) {
      await fsp.rm(LO_PROFILE_DIR, { recursive: true, force: true }).catch(() => {})
      throw err
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function convertDocWithWordToDocx(docBuffer) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-doc2docx-'))
    const docPath = path.join(tempDir, 'input.doc')
    const docxPath = path.join(tempDir, 'output.docx')
    const psPath = path.join(tempDir, 'convert-docx.ps1')
    try {
      await fsp.writeFile(docPath, docBuffer)
      const psScript = `
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open('${docPath.replace(/'/g, "''")}', $false, $true, $false)
  # 16 = wdFormatDocumentDefault (.docx)
  $doc.SaveAs2('${docxPath.replace(/'/g, "''")}', 16)
} finally {
  if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
  if ($word -ne $null) { try { $word.Quit() } catch {} }
}
`
      await fsp.writeFile(psPath, psScript, 'utf8')
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
        { timeout: PDF_TIMEOUT_MS }
      )
      return await fsp.readFile(docxPath)
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  const injectedDocConverter =
    typeof overrides?.docToDocxConverter === 'function' ? overrides.docToDocxConverter : null

  async function convertDocBufferToDocxBuffer(docBuffer) {
    if (!injectedDocConverter && !fallbackLocalEngine && !pdfEngine) {
      throw Object.assign(new Error('Server tidak memiliki mesin konversi .doc ke .docx.'), { statusCode: 501 })
    }
    if (pdfQueueLength >= PDF_MAX_QUEUE) {
      throw Object.assign(new Error('Server sedang memproses banyak konversi dokumen. Coba lagi sebentar lagi.'), {
        statusCode: 503,
      })
    }
    pdfQueueLength += 1
    const job = pdfQueue
      .then(async () => {
        if (injectedDocConverter) {
          return await injectedDocConverter(docBuffer)
        }
        if (fallbackLocalEngine === 'word' || pdfEngine === 'word') {
          return await convertDocWithWordToDocx(docBuffer)
        }
        return await convertDocWithLibreOfficeToDocx(docBuffer)
      })
      .finally(() => {
        pdfQueueLength -= 1
      })
    pdfQueue = job.catch(() => {})
    return await job
  }

  function getStatus() {
    return {
      engine: pdfEngine,
      version: pdfEngineVersion,
      queue: pdfQueueLength,
    }
  }

  return {
    detect,
    warmup,
    convertDocxBufferToPdfBuffer,
    convertDocBufferToDocxBuffer,
    getCachedPdfByAlias,
    invalidateCacheAlias,
    getStatus,
    getEngine: () => pdfEngine,
    getVersion: () => pdfEngineVersion,
    getQueueLength: () => pdfQueueLength,
    getMaxQueue: () => PDF_MAX_QUEUE,
  }
}
