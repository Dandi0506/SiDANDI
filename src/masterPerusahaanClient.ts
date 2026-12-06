import { getStoredCompanyId } from './companyContext'

export interface MasterPerusahaanItem {
  id: number
  companyId: string
  nama: string
}

function buildHeaders(apiBaseUrl: string, authToken?: string, withJson = false): Record<string, string> {
  const companyId = getStoredCompanyId()
  return {
    ...(withJson ? { 'Content-Type': 'application/json' } : {}),
    ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...(companyId ? { 'X-Company-Id': companyId } : {}),
  }
}

export async function fetchMasterPerusahaan(
  apiBaseUrl: string,
  authToken?: string,
  signal?: AbortSignal
): Promise<MasterPerusahaanItem[]> {
  if (!apiBaseUrl) return []
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-perusahaan`, {
    signal,
    headers: buildHeaders(apiBaseUrl, authToken),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err?.error || `HTTP ${res.status}`)
  }
  const data = await res.json().catch(() => ({}))
  return Array.isArray(data?.items) ? data.items : []
}

export async function createMasterPerusahaan(
  apiBaseUrl: string,
  authToken: string | undefined,
  nama: string
): Promise<MasterPerusahaanItem> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-perusahaan`, {
    method: 'POST',
    headers: buildHeaders(apiBaseUrl, authToken, true),
    body: JSON.stringify({ nama }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data.item as MasterPerusahaanItem
}

export async function updateMasterPerusahaan(
  apiBaseUrl: string,
  authToken: string | undefined,
  id: number,
  nama: string
): Promise<MasterPerusahaanItem> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-perusahaan/${id}`, {
    method: 'PUT',
    headers: buildHeaders(apiBaseUrl, authToken, true),
    body: JSON.stringify({ nama }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data.item as MasterPerusahaanItem
}

export async function deleteMasterPerusahaan(
  apiBaseUrl: string,
  authToken: string | undefined,
  id: number
): Promise<void> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-perusahaan/${id}`, {
    method: 'DELETE',
    headers: buildHeaders(apiBaseUrl, authToken),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
}
