// Helper untuk komunikasi dengan server pratinjau PDF (/api/preview-pdf).
import { getApiBase } from './apiBase'

export function resolvePreviewServerBase(): string {
  return getApiBase()
}

export async function fetchServerPdfPreviewBlob(
  apiBaseUrl: string,
  docxBlob: Blob,
  authToken?: string,
  signal?: AbortSignal
): Promise<Blob | null> {
  const cleanBase = apiBaseUrl.trim().replace(/\/+$/, '')
  if (!cleanBase) return null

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