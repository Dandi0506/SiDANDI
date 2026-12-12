// Pembungkus fetch: otomatis menambahkan header Authorization (token sesi dari server)
// ke setiap permintaan /api/* menuju server SiDANDI, dan mengeluarkan user bila sesi
// sudah tidak valid (HTTP 401). Token TIDAK dikirim ke host lain.

import { getApiBase } from './apiBase'
import { getStoredCompanyId } from './companyContext'

const SESSION_KEY = 'sidandi_auth_session'

let installed = false
let lastExpiredToken = ''

function readToken(): string {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return typeof parsed?.token === 'string' ? parsed.token : ''
  } catch {
    return ''
  }
}

function apiOrigin(): string | null {
  try {
    return new URL(getApiBase()).origin
  } catch {
    return null
  }
}

function isServerApiUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl, window.location.href)
  } catch {
    return false
  }
  // /api/* (API), /templates/* dan /assets/*.docx (daftar template bawaan bundel; dilayani server hanya untuk user login)
  const isBundledDocx =
    url.pathname.startsWith('/templates/') ||
    (url.pathname.startsWith('/assets/') && /\.docx$/i.test(url.pathname))
  if (!url.pathname.startsWith('/api/') && !isBundledDocx) return false
  if (url.origin === window.location.origin) return true
  return url.origin === apiOrigin()
}

export type SessionExpiredReason = 'replaced' | 'expired'

export function installAuthFetch(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  const originalFetch = window.fetch.bind(window)

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

    if (!isServerApiUrl(rawUrl)) return originalFetch(input, init)

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    const token = readToken()
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
    const companyId = getStoredCompanyId()
    if (companyId && !headers.has('X-Company-Id')) headers.set('X-Company-Id', companyId)

    const res = await originalFetch(input, { ...init, headers })

    const isLogin = rawUrl.includes('/api/auth/login')
    const isLogout = rawUrl.includes('/api/auth/logout')
    const isTwoFaSetupApi = rawUrl.includes('/api/profile/2fa/')

    if (res.status === 403 && !isLogin && !isLogout && !isTwoFaSetupApi && token) {
      try {
        const body = (await res.clone().json()) as { code?: string } | null
        if (String(body?.code || '').toUpperCase() === 'TWO_FA_SETUP_REQUIRED') {
          window.dispatchEvent(new CustomEvent('sidandi:2fa-setup-required'))
        }
      } catch {
        // Abaikan respons non-JSON
      }
      return res
    }

    if (res.status === 401 && !isLogin && !isLogout && token) {
      // Abaikan 401 basi jika user sudah logout atau sudah login ulang dengan token baru
      const activeTokenNow = readToken()
      if (!activeTokenNow || activeTokenNow !== token || lastExpiredToken === token) {
        return res
      }
      lastExpiredToken = token

      let reason: SessionExpiredReason = 'expired'
      try {
        const body = (await res.clone().json()) as { code?: string; error?: string } | null
        const code = String(body?.code || '').toUpperCase()
        const msg = String(body?.error || '').toLowerCase()
        if (code === 'SESSION_REPLACED' || msg.includes('perangkat lain')) {
          reason = 'replaced'
        }
      } catch {
        // Gunakan alasan default 'expired'
      }

      const handled = !window.dispatchEvent(
        new CustomEvent<{ reason: SessionExpiredReason }>('sidandi:session-expired', {
          cancelable: true,
          detail: { reason },
        })
      )
      if (!handled && readToken() === token) {
        try {
          sessionStorage.removeItem(SESSION_KEY)
        } catch {
          // abaikan
        }
        window.location.reload()
      }
    }
    return res
  }
}
