// Layer layanan HTTP terpusat: header autentikasi, tenant aktif, dan parsing error JSON yang seragam.

export interface ApiHeaderOptions {
  token?: string
  companyId?: string
  baseUrl?: string
  json?: boolean
  extra?: Record<string, string>
}

export function buildApiHeaders(options: ApiHeaderOptions = {}): Record<string, string> {
  const { token = '', companyId = '', baseUrl = '', json = false, extra } = options
  const headers: Record<string, string> = { ...(extra ?? {}) }
  if (json) headers['Content-Type'] = 'application/json'
  if (baseUrl.includes('ngrok')) headers['ngrok-skip-browser-warning'] = 'true'
  if (token) headers.Authorization = `Bearer ${token}`
  if (companyId) headers['X-Company-Id'] = companyId
  return headers
}

export interface FetchJsonOptions extends RequestInit {
  fallbackError?: string
}

export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  const { fallbackError = 'Permintaan ke server gagal.', ...init } = options
  const res = await fetch(url, init)
  const payload = (await res.json().catch(() => null)) as
    | (T & { ok?: boolean; error?: string; detail?: string })
    | null

  if (!res.ok) {
    throw new Error(payload?.error || payload?.detail || `${fallbackError} (HTTP ${res.status})`)
  }
  return (payload ?? {}) as T
}
