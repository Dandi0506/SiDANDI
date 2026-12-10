// Helper untuk komunikasi dengan server pratinjau PDF (/api/preview-pdf) dengan cache LRU + deduplikasi request.
import { getApiBase } from './apiBase'
import { getStoredCompanyId } from './companyContext'

export function resolvePreviewServerBase(): string {
  return getApiBase()
}

// Server memberi tahu mesin PDF-nya lewat /api/health ("pdf": "word" | "libreoffice" | "none").
// Bila "none", jangan mengunggah DOCX sia-sia: langsung pakai pratinjau DOCX di browser.
// Server lama tanpa field "pdf", atau health yang gagal dibaca, dianggap mampu (dicoba seperti biasa).
const pdfCapabilityCache = new Map<string, Promise<boolean>>()

const MAX_CLIENT_PDF_CACHE_ENTRIES = 24
const MAX_CLIENT_PDF_CACHE_BYTES = 24 * 1024 * 1024
const clientPdfCache = new Map<string, { blob: Blob; size: number }>()
let clientPdfCacheBytes = 0

interface InFlightPreviewJob {
  promise: Promise<Blob | null>
  waiters: number
  abortController: AbortController
}
const inFlightPreviewJobs = new Map<string, InFlightPreviewJob>()

export function clearClientPdfPreviewCache(): void {
  clientPdfCache.clear()
  clientPdfCacheBytes = 0
}

function hashBytesFnv1a(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i]
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= bytes[bytes.length - 1 - i]
    h2 = Math.imul(h2, 0x01000193)
  }
  return `${bytes.length}:${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`
}

async function computeBlobKey(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', buf)
      const view = new Uint8Array(digest)
      let hex = ''
      for (let i = 0; i < view.length; i++) {
        hex += view[i].toString(16).padStart(2, '0')
      }
      return `${buf.byteLength}:${hex}`
    } catch {
      // Fallback ke FNV-1a saat non-HTTPS dev
    }
  }
  return hashBytesFnv1a(new Uint8Array(buf))
}

function recordClientCache(cacheKey: string, blob: Blob): void {
  if (!blob || blob.size <= 0 || blob.size > MAX_CLIENT_PDF_CACHE_BYTES / 2) return
  const existing = clientPdfCache.get(cacheKey)
  if (existing) {
    clientPdfCacheBytes -= existing.size
    clientPdfCache.delete(cacheKey)
  }
  clientPdfCache.set(cacheKey, { blob, size: blob.size })
  clientPdfCacheBytes += blob.size
  while (clientPdfCache.size > MAX_CLIENT_PDF_CACHE_ENTRIES || clientPdfCacheBytes > MAX_CLIENT_PDF_CACHE_BYTES) {
    const oldestKey = clientPdfCache.keys().next().value
    if (oldestKey === undefined) break
    const oldestVal = clientPdfCache.get(oldestKey)
    clientPdfCache.delete(oldestKey)
    if (oldestVal) clientPdfCacheBytes -= oldestVal.size
  }
}

async function serverSupportsPdf(base: string): Promise<boolean> {
  let pending = pdfCapabilityCache.get(base)
  if (!pending) {
    pending = fetch(`${base}/api/health`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { pdf?: string } | null) => !data || data.pdf !== 'none')
      .catch(() => true)
    pdfCapabilityCache.set(base, pending)
  }
  return pending
}

export async function fetchServerPdfPreviewBlob(
  apiBaseUrl: string,
  docxBlob: Blob,
  authToken?: string,
  signal?: AbortSignal
): Promise<Blob | null> {
  const cleanBase = apiBaseUrl.trim().replace(/\/+$/, '')
  if (!cleanBase) return null
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (!(await serverSupportsPdf(cleanBase))) return null
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  const blobHash = await computeBlobKey(docxBlob)
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const companyId = getStoredCompanyId().trim().toLowerCase()
  const cacheKey = `${cleanBase}:${companyId || '_default'}:${blobHash}`

  const cached = clientPdfCache.get(cacheKey)
  if (cached) {
    clientPdfCache.delete(cacheKey)
    clientPdfCache.set(cacheKey, cached)
    return cached.blob
  }

  let job = inFlightPreviewJobs.get(cacheKey)
  if (!job) {
    const sharedAbort = new AbortController()
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    }
    if (cleanBase.includes('ngrok')) {
      headers['ngrok-skip-browser-warning'] = 'true'
    }
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`
    }
    if (companyId) {
      headers['X-Company-Id'] = companyId
    }

    const promise = fetch(`${cleanBase}/api/preview-pdf`, {
      method: 'POST',
      headers,
      body: docxBlob,
      signal: sharedAbort.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null
        const pdfBlob = await res.blob()
        recordClientCache(cacheKey, pdfBlob)
        return pdfBlob
      })
      .finally(() => {
        if (inFlightPreviewJobs.get(cacheKey)?.promise === promise) {
          inFlightPreviewJobs.delete(cacheKey)
        }
      })

    job = { promise, waiters: 0, abortController: sharedAbort }
    inFlightPreviewJobs.set(cacheKey, job)
  }

  const activeJob = job
  activeJob.waiters += 1

  return await new Promise<Blob | null>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      activeJob.waiters = Math.max(0, activeJob.waiters - 1)
      if (activeJob.waiters === 0) {
        activeJob.abortController.abort()
      }
      reject(new DOMException('Aborted', 'AbortError'))
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    activeJob.promise.then(
      (resBlob) => {
        if (settled) return
        settled = true
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve(resBlob)
      },
      (err) => {
        if (settled) return
        settled = true
        if (signal) signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}