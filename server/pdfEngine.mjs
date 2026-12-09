import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { resolveCloudPdfAdapterFromEnv } from './pdfCloudAdapters.mjs'

const execFileAsync = promisify(execFile)

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function createPdfEngine(overrides = {}) {
  // Windows: Microsoft Word (COM). Linux/Docker/Render: LibreOffice headless (soffice).
  // LibreOffice tidak bisa dijalankan paralel dengan profil yang sama, jadi konversi diantrekan satu per satu.
  const PDF_TIMEOUT_MS = envInt('PDF_TIMEOUT_SECONDS', 60, 10, 300) * 1000
  const PDF_MAX_QUEUE = envInt('PDF_MAX_QUEUE', 6, 1, 50)
  const PDF_CLOUD_CONCURRENCY = envInt('PDF_CLOUD_CONCURRENCY', 4, 1, 16)
  const PDF_CACHE_MAX_BYTES = envInt('PDF_CACHE_MB', 64, 0, 512) * 1024 * 1024
  const MAX_ALIAS_CACHE_ENTRIES = 500
  const LO_PROFILE_DIR = path.join(os.tmpdir(), 'sidandi-lo-profile')
  const injectedConverter = typeof overrides?.converter === 'function' ? overrides.converter : null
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
  const pdfCache = new Map() // sha1(docx) -> Buffer; urutan Map = LRU
  let pdfCacheBytes = 0
  const inFlightJobs = new Map() // sha1(docx) -> { promise, waiters }
  const aliasToHash = new Map() // alias -> sha1(docx)
  let warmupPromise = null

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

  function getCachedPdfByAlias(alias) {
    if (!alias) return null
    const hash = aliasToHash.get(alias)
    if (!hash) return null
    const hit = pdfCache.get(hash)
    if (!hit) {
      aliasToHash.delete(alias)
      return null
    }
    pdfCache.delete(hash)
    pdfCache.set(hash, hit)
    return hit
  }

  function invalidateCacheAlias(prefix) {
    if (!prefix) return
    for (const alias of Array.from(aliasToHash.keys())) {
      if (alias.startsWith(prefix)) {
        aliasToHash.delete(alias)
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
        { timeout: 60000 }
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
    if (signal?.aborted) {
      throw createAbortError()
    }

    const key = crypto.createHash('sha1').update(docxBuffer).digest('hex')
    const hit = pdfCache.get(key)
    if (hit) {
      pdfCache.delete(key)
      pdfCache.set(key, hit)
      if (cacheAlias) {
        recordCacheEntry(key, hit, cacheAlias)
      }
      return hit
    }

    let entry = inFlightJobs.get(key)
    if (!entry) {
      if (pdfQueueLength >= PDF_MAX_QUEUE) {
        throw Object.assign(new Error('Server sedang memproses banyak PDF. Coba lagi sebentar lagi.'), { statusCode: 503 })
      }
      const jobAbortController = new AbortController()
      const createdEntry = {
        waiters: 0,
        promise: null,
        abortController: jobAbortController,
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
              return await enqueueLocalJob(createdEntry, docxBuffer, opts)
            }
          } finally {
            releaseCloudSlot()
          }
        })()
      } else {
        job = enqueueLocalJob(createdEntry, docxBuffer, opts)
      }

      createdEntry.promise = job
        .then((pdf) => {
          recordCacheEntry(key, pdf, '')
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
      if (cacheAlias) {
        recordCacheEntry(key, pdf, cacheAlias)
      }
      return pdf
    } finally {
      if (abortHandler && signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', abortHandler)
      }
    }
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
    getCachedPdfByAlias,
    invalidateCacheAlias,
    getStatus,
    getEngine: () => pdfEngine,
    getVersion: () => pdfEngineVersion,
    getQueueLength: () => pdfQueueLength,
    getMaxQueue: () => PDF_MAX_QUEUE,
  }
}
