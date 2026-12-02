// Konteks Multi-Perusahaan (NKP & PHL) dan helper durasi menit untuk Admin Sementara (JIT).
import { getApiBase } from './apiBase'
import type { UserRole } from './components/LoginPage'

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

export const JIT_PRESET_MINUTES = [
  { label: '1 jam', minutes: 60 },
  { label: '2 jam', minutes: 120 },
  { label: '6 jam', minutes: 360 },
  { label: '12 jam', minutes: 720 },
  { label: '24 jam', minutes: 1440 },
] as const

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

export function formatMinutesId(totalMinutes: number): string {
  const m = Math.max(1, Math.round(totalMinutes || 0))
  const hours = Math.floor(m / 60)
  const mins = m % 60
  if (hours === 0) return `${mins} menit`
  if (mins === 0) return `${hours} jam`
  return `${hours} jam ${mins} menit`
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
