const STORAGE_API_KEY = 'sidandi_custom_api_base'
const DEFAULT_LOCAL_API = 'http://localhost:3001'

export function resolvePreviewServerBase(): string {
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }
  if (typeof window !== 'undefined') {
    const isLocal =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    return isLocal ? DEFAULT_LOCAL_API : ''
  }
  return ''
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