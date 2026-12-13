// Layer layanan HTTP terpusat: header autentikasi, tenant aktif, dan parsing error JSON terstruktur.

export class ApiHttpError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfterSec?: number

  constructor(message: string, status: number, code = 'HTTP_ERROR', retryAfterSec?: number) {
    super(message)
    this.name = 'ApiHttpError'
    this.status = status
    this.code = code
    this.retryAfterSec = retryAfterSec
  }
}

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
    | (T & { ok?: boolean; code?: string; error?: string; detail?: string; retryAfterSec?: number })
    | null

  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After')
    const parsedHeader = retryHeader ? Number.parseInt(retryHeader, 10) : NaN
    const retryAfterSec =
      typeof payload?.retryAfterSec === 'number' && Number.isFinite(payload.retryAfterSec)
        ? payload.retryAfterSec
        : Number.isFinite(parsedHeader) && parsedHeader > 0
          ? parsedHeader
          : undefined
    const msg = payload?.error || payload?.detail || `${fallbackError} (HTTP ${res.status})`
    throw new ApiHttpError(msg, res.status, String(payload?.code || `HTTP_${res.status}`), retryAfterSec)
  }
  return (payload ?? {}) as T
}
