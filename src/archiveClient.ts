// Client API untuk Sistem Pengarsipan Dokumen (R2: sidandi-templates/Archive/<Author>/<dokumen.docx>).
import { getApiBase } from './apiBase'
import { getStoredCompanyId } from './companyContext'

export interface ArchiveIncomingRequest {
  id: string
  requesterUsername: string
  requesterName: string
  requesterRole: string
  note: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  resolvedAt?: string | null
}

export interface ArchiveMyRequest {
  id: string
  status: 'pending' | 'approved' | 'rejected'
  note: string
  createdAt: string
  resolvedAt?: string | null
}

export interface ArchiveDocumentItem {
  id: string
  title: string
  docType: string
  fileName: string
  r2Key: string
  r2Path: string
  companyId?: string
  companyCode?: string
  companyName?: string
  authorUsername: string
  authorName: string
  authorRole: string
  fileSize: number
  createdAt: string
  updatedAt: string
  isAuthor: boolean
  canDownload: boolean
  myRequest: ArchiveMyRequest | null
  incomingRequests: ArchiveIncomingRequest[]
}

function buildHeaders(authToken?: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {}
  if (json) headers['Content-Type'] = 'application/json'
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function buildBinaryArchiveHeaders(
  authToken: string | undefined,
  meta: { title: string; docType: string; fileName: string; companyId?: string }
): Record<string, string> {
  const isPdf = /\.pdf$/i.test(meta.fileName)
  const headers: Record<string, string> = {
    'Content-Type': isPdf
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'X-Archive-Upload': 'binary',
    'X-Archive-Title': encodeURIComponent(meta.title),
    'X-Archive-Doc-Type': encodeURIComponent(meta.docType),
    'X-Archive-File-Name': encodeURIComponent(meta.fileName),
  }
  if (meta.companyId) {
    headers['X-Archive-Company-Id'] = encodeURIComponent(meta.companyId)
  }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

interface ArchiveUploadParams {
  title: string
  docType: string
  fileName: string
  blob: Blob
  companyId?: string
  authToken?: string
  apiBaseUrl?: string
}

async function archiveGeneratedFile(params: ArchiveUploadParams): Promise<ArchiveDocumentItem | null> {
  if (!params.authToken) return null
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  if (!base) return null

  const res = await fetch(`${base}/api/archive`, {
    method: 'POST',
    headers: buildBinaryArchiveHeaders(params.authToken, {
      title: params.title,
      docType: params.docType,
      fileName: params.fileName,
      companyId: params.companyId,
    }),
    body: params.blob,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data?.error || `Gagal mengarsipkan dokumen (HTTP ${res.status}).`)
  }
  const data = await res.json()
  return (data?.item as ArchiveDocumentItem) ?? null
}

export async function archiveGeneratedDocx(params: ArchiveUploadParams): Promise<ArchiveDocumentItem | null> {
  const fileName = /\.docx$/i.test(params.fileName) ? params.fileName : `${params.fileName}.docx`
  return archiveGeneratedFile({ ...params, fileName })
}

export async function archiveGeneratedPdf(params: ArchiveUploadParams): Promise<ArchiveDocumentItem | null> {
  const fileName = /\.pdf$/i.test(params.fileName) ? params.fileName : `${params.fileName}.pdf`
  return archiveGeneratedFile({ ...params, fileName })
}

export async function fetchArchiveList(params: {
  authToken?: string
  apiBaseUrl?: string
  q?: string
  docType?: string
  mineOnly?: boolean
  signal?: AbortSignal
}): Promise<ArchiveDocumentItem[]> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const qs = new URLSearchParams()
  if (params.q?.trim()) qs.set('q', params.q.trim())
  if (params.docType && params.docType !== 'Semua') qs.set('docType', params.docType)
  if (params.mineOnly) qs.set('mine', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''

  const res = await fetch(`${base}/api/archive${suffix}`, {
    signal: params.signal,
    headers: buildHeaders(params.authToken),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Gagal memuat daftar arsip (HTTP ${res.status}).`)
  }
  return Array.isArray(data?.items) ? (data.items as ArchiveDocumentItem[]) : []
}

const MAX_ARCHIVE_PDF_CACHE_ENTRIES = 16
const archivePdfCache = new Map<string, Blob>()
const archivePdfInFlight = new Map<string, { promise: Promise<Blob>; waiters: number; abortController: AbortController }>()

function invalidateArchivePdfCache(docId: string): void {
  const prefix = `${docId}:`
  for (const key of Array.from(archivePdfCache.keys())) {
    if (key.startsWith(prefix)) {
      archivePdfCache.delete(key)
    }
  }
}

export async function fetchArchivePreviewPdf(params: {
  id: string
  cacheKey?: string
  authToken?: string
  apiBaseUrl?: string
  signal?: AbortSignal
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const companyId = getStoredCompanyId().trim().toLowerCase() || '_default'
  const key = `${companyId}:${params.id}:${params.cacheKey || ''}`
  const cached = archivePdfCache.get(key)
  if (cached) {
    archivePdfCache.delete(key)
    archivePdfCache.set(key, cached)
    return cached
  }

  let job = archivePdfInFlight.get(key)
  if (!job) {
    const sharedAbort = new AbortController()
    const promise = fetch(`${base}/api/archive/${encodeURIComponent(params.id)}/preview`, {
      headers: buildHeaders(params.authToken),
      signal: sharedAbort.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data?.error || `Gagal merender pratinjau dokumen (HTTP ${res.status}).`)
        }
        const blob = await res.blob()
        if (blob.size > 0) {
          if (archivePdfCache.has(key)) archivePdfCache.delete(key)
          archivePdfCache.set(key, blob)
          while (archivePdfCache.size > MAX_ARCHIVE_PDF_CACHE_ENTRIES) {
            const oldest = archivePdfCache.keys().next().value
            if (oldest === undefined) break
            archivePdfCache.delete(oldest)
          }
        }
        return blob
      })
      .finally(() => {
        if (archivePdfInFlight.get(key)?.promise === promise) {
          archivePdfInFlight.delete(key)
        }
      })
    job = { promise, waiters: 0, abortController: sharedAbort }
    archivePdfInFlight.set(key, job)
  }

  const activeJob = job
  activeJob.waiters += 1
  return await new Promise<Blob>((resolve, reject) => {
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
    if (params.signal) {
      params.signal.addEventListener('abort', onAbort, { once: true })
    }
    activeJob.promise.then(
      (blob) => {
        if (settled) return
        settled = true
        if (params.signal) params.signal.removeEventListener('abort', onAbort)
        resolve(blob)
      },
      (err) => {
        if (settled) return
        settled = true
        if (params.signal) params.signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

export async function downloadArchiveDocx(params: {
  id: string
  fileName: string
  authToken?: string
  apiBaseUrl?: string
}): Promise<void> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(`${base}/api/archive/${encodeURIComponent(params.id)}/download`, {
    headers: buildHeaders(params.authToken),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data?.error || `Gagal mengunduh dokumen (HTTP ${res.status}).`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = params.fileName.endsWith('.docx') ? params.fileName : `${params.fileName}.docx`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function updateArchiveDoc(params: {
  id: string
  title: string
  docType: string
  file?: File | null
  authToken?: string
  apiBaseUrl?: string
}): Promise<void> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = params.file
    ? await fetch(`${base}/api/archive/${encodeURIComponent(params.id)}`, {
        method: 'PUT',
        headers: buildBinaryArchiveHeaders(params.authToken, {
          title: params.title,
          docType: params.docType,
          fileName: params.file.name,
        }),
        body: params.file,
      })
    : await fetch(`${base}/api/archive/${encodeURIComponent(params.id)}`, {
        method: 'PUT',
        headers: buildHeaders(params.authToken, true),
        body: JSON.stringify({
          title: params.title,
          docType: params.docType,
        }),
      })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Gagal memperbarui dokumen (HTTP ${res.status}).`)
  }
  invalidateArchivePdfCache(params.id)
}

export async function deleteArchiveDoc(params: {
  id: string
  authToken?: string
  apiBaseUrl?: string
}): Promise<void> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(`${base}/api/archive/${encodeURIComponent(params.id)}`, {
    method: 'DELETE',
    headers: buildHeaders(params.authToken),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Gagal menghapus dokumen (HTTP ${res.status}).`)
  }
  invalidateArchivePdfCache(params.id)
}

export async function requestArchiveDoc(params: {
  id: string
  note?: string
  authToken?: string
  apiBaseUrl?: string
}): Promise<void> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(`${base}/api/archive/${encodeURIComponent(params.id)}/request`, {
    method: 'POST',
    headers: buildHeaders(params.authToken, true),
    body: JSON.stringify({ note: params.note || '' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Gagal mengirim permintaan dokumen (HTTP ${res.status}).`)
  }
}

export async function resolveArchiveRequest(params: {
  requestId: string
  status: 'approved' | 'rejected'
  authToken?: string
  apiBaseUrl?: string
}): Promise<void> {
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(
    `${base}/api/archive/requests/${encodeURIComponent(params.requestId)}`,
    {
      method: 'PATCH',
      headers: buildHeaders(params.authToken, true),
      body: JSON.stringify({ status: params.status }),
    }
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Gagal memproses permintaan (HTTP ${res.status}).`)
  }
}
