// Helper untuk komunikasi dengan server pratinjau PDF (/api/preview-pdf).
import { getApiBase } from './apiBase'

export function resolvePreviewServerBase(): string {
  return getApiBase()
}

// Server memberi tahu mesin PDF-nya lewat /api/health ("pdf": "word" | "libreoffice" | "none").
// Bila "none", jangan mengunggah DOCX sia-sia: langsung pakai pratinjau DOCX di browser.
// Server lama tanpa field "pdf", atau health yang gagal dibaca, dianggap mampu (dicoba seperti biasa).
const pdfCapabilityCache = new Map<string, Promise<boolean>>()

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
  if (!(await serverSupportsPdf(cleanBase))) return null

  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  }
  if (cleanBase.includes('ngrok')) {
    headers['ngrok-skip-browser-warning'] = 'true'
  }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }

  const res = await fetch(`${cleanBase}/api/preview-pdf`, {
    method: 'POST',
    headers,
    body: docxBlob,
    signal,
  })

  if (!res.ok) return null
  return await res.blob()
}