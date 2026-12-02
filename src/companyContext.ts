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
  activeCompanyId: string
  activeCompanyCode: string
  activeCompanyName: string
  baseRole: UserRole
  effectiveRole: UserRole
  elevatedUntil: string | null
  memberships: CompanyMembership[]
}

export function getStoredCompanyId(): string {
  try {
    const raw = localStorage.getItem(ACTIVE_COMPANY_KEY)?.trim().toLowerCase()
    return raw || 'nkp'
  } catch {
    return 'nkp'
  }
}

export function setStoredCompanyId(companyId: string): void {
  try {
    localStorage.setItem(ACTIVE_COMPANY_KEY, companyId.trim().toLowerCase())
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
  const targetCompany = preferredCompanyId || getStoredCompanyId()
  const res = await fetch(`${base}/api/companies/context`, {
    headers: {
      Authorization: `Bearer ${authToken}`,
      'X-Company-Id': targetCompany,
    },
  })
  if (!res.ok) return null
  const data = await res.json().catch(() => null)
  if (!data?.ok) return null
  return data as CompanyContextResponse
}
