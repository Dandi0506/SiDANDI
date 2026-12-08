// Konteks Multi-Perusahaan (NKP & PHL) dan helper durasi menit untuk Admin Sementara (JIT).
import { getApiBase } from './apiBase'
import type { UserRole } from './components/LoginPage'
export { JIT_PRESET_MINUTES, formatMinutesId } from './jitDuration'

export const ACTIVE_COMPANY_KEY = 'sidandi_active_company_id'

export interface CompanyMembership {
  companyId: string
  code: string
  name: string
  baseRole: UserRole
  effectiveRole: UserRole
  elevatedUntil: string | null
}

export interface CompanyContextResponse {
  activeCompanyId: string | null
  activeCompanyCode: string | null
  activeCompanyName: string | null
  baseRole: UserRole | 'none'
  effectiveRole: UserRole | 'none'
  elevatedUntil: string | null
  memberships: CompanyMembership[]
}

export function getStoredCompanyId(): string {
  try {
    const raw = localStorage.getItem(ACTIVE_COMPANY_KEY)?.trim().toLowerCase()
    return raw || ''
  } catch {
    return ''
  }
}

export function setStoredCompanyId(companyId: string | null): void {
  try {
    const clean = typeof companyId === 'string' ? companyId.trim().toLowerCase() : ''
    if (!clean) {
      localStorage.removeItem(ACTIVE_COMPANY_KEY)
      return
    }
    localStorage.setItem(ACTIVE_COMPANY_KEY, clean)
  } catch {
    // Abaikan
  }
}

export async function fetchCompanyContext(
  authToken: string,
  apiBaseUrl?: string,
  preferredCompanyId?: string
): Promise<CompanyContextResponse | null> {
  if (!authToken) return null
  const base = (apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const explicitPreferred = String(preferredCompanyId || '').trim().toLowerCase()
  const targetCompany = explicitPreferred || getStoredCompanyId()
  const requestHeaders = (companyId: string): Record<string, string> => ({
    Authorization: `Bearer ${authToken}`,
    ...(companyId ? { 'X-Company-Id': companyId } : {}),
  })

  let res = await fetch(`${base}/api/companies/context`, {
    headers: requestHeaders(targetCompany),
  })
  // P0 fix: jika X-Company-Id tersimpan (mis. 'nkp') ditolak 403 untuk user khusus PT lain (mis. 'phl'),
  // bersihkan penyimpanan lokal dan muat ulang konteks tanpa header agar BE memilih memberships[0].
  if (!explicitPreferred && targetCompany && res.status === 403) {
    setStoredCompanyId(null)
    res = await fetch(`${base}/api/companies/context`, {
      headers: requestHeaders(''),
    })
  }
  if (!res.ok) return null
  const data = await res.json().catch(() => null)
  if (!data?.ok) return null
  return data as CompanyContextResponse
}
