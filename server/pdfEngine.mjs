import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const execFileAsync = promisify(execFile)

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function createPdfEngine() {
  // Windows: Microsoft Word (COM). Linux/Docker/Render: LibreOffice headless (soffice).
  // LibreOffice tidak bisa dijalankan paralel dengan profil yang sama, jadi konversi diantrekan satu per satu.
  const PDF_TIMEOUT_MS = envInt('PDF_TIMEOUT_SECONDS', 60, 10, 300) * 1000
  const PDF_MAX_QUEUE = envInt('PDF_MAX_QUEUE', 6, 1, 50)
  const PDF_CACHE_MAX_BYTES = envInt('PDF_CACHE_MB', 40, 0, 512) * 1024 * 1024
  const LO_PROFILE_DIR = path.join(os.tmpdir(), 'sidandi-lo-profile')

  let pdfEngine = null // 'word' | 'libreoffice' | null
  let pdfEngineVersion = ''
  let sofficeBin = 'soffice'
  let pdfQueue = Promise.resolve()
  let pdfQueueLength = 0
  const pdfCache = new Map() // sha1(docx) -> Buffer; urutan Map = LRU
  let pdfCacheBytes = 0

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
  $doc = $word.Documents.Open('${docxPath.replace(/'/g, "''")}', $false, $true)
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
    if (process.platform === 'win32' && String(process.env.PDF_ENGINE || '').toLowerCase() !== 'libreoffice') {
      pdfEngine = 'word'
      pdfEngineVersion = 'Microsoft Word (COM)'
      return
    }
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
        pdfEngine = 'libreoffice'
        pdfEngineVersion = String(stdout).trim().split('\n')[0]
        return
      } catch {
        // coba kandidat berikutnya
      }
    }
    pdfEngine = null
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

  async function convertDocxBufferToPdfBuffer(docxBuffer) {
    if (!pdfEngine) {
      throw Object.assign(new Error('Server tidak memiliki mesin konversi PDF (Microsoft Word atau LibreOffice).'), {
        statusCode: 501,
      })
    }
    const key = crypto.createHash('sha1').update(docxBuffer).digest('hex')
    const hit = pdfCache.get(key)
    if (hit) {
      pdfCache.delete(key)
      pdfCache.set(key, hit)
      return hit
    }
    if (pdfQueueLength >= PDF_MAX_QUEUE) {
      throw Object.assign(new Error('Server sedang memproses banyak PDF. Coba lagi sebentar lagi.'), { statusCode: 503 })
    }
    pdfQueueLength += 1
    const job = pdfQueue.then(() =>
      pdfEngine === 'word' ? convertDocxWithWord(docxBuffer) : convertDocxWithLibreOffice(docxBuffer)
    )
    pdfQueue = job.catch(() => {})
    try {
      const pdf = await job
      if (pdf.length <= PDF_CACHE_MAX_BYTES / 2) {
        pdfCache.set(key, pdf)
        pdfCacheBytes += pdf.length
        for (const [k, v] of pdfCache) {
          if (pdfCacheBytes <= PDF_CACHE_MAX_BYTES) break
          pdfCache.delete(k)
          pdfCacheBytes -= v.length
        }
      }
      return pdf
    } catch (err) {
      if (err && err.killed) {
        throw Object.assign(new Error('Konversi PDF melebihi batas waktu.'), { statusCode: 504 })
      }
      throw err
    } finally {
      pdfQueueLength -= 1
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
    convertDocxBufferToPdfBuffer,
    getStatus,
    getEngine: () => pdfEngine,
    getVersion: () => pdfEngineVersion,
    getQueueLength: () => pdfQueueLength,
    getMaxQueue: () => PDF_MAX_QUEUE,
  }
}
