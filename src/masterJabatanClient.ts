import { getStoredCompanyId } from './companyContext'

export interface MasterJabatanItem {
  id: number
  companyId: string
  nama: string
  uraianTugasTemplate: string
}

const LEGACY_LOCAL_DATA_KEYS = [
  'sidandi_ref_jabatan_list_v1',
  'sidandi_ref_perusahaan_list_v1',
  'sidandi_ref_selected_ttd_v1',
  'sidandi_referensi_values_v1',
  'sidandi_cv_values_v1',
  'sidandi_pq_values_v1',
  'sidandi_inv_values_v1',
  'sidandi_employees_v1',
  'sidandi_projects_v1',
  'sidandi_projects_v1_nkp',
  'sidandi_projects_v1_phl',
  'sidandi_dokumen_values_v1',
  'sidandi_dokumen_scoped_drafts_v1',
  'sidandi_dokumen_skk_summary_v1',
  'sidandi_dokumen_snapshots_v1',
  'sidandi_pegawai_docx_v1',
] as const

export function purgeLegacyLocalDataStorage(): void {
  if (typeof window === 'undefined') return
  try {
    for (const key of LEGACY_LOCAL_DATA_KEYS) {
      localStorage.removeItem(key)
    }
  } catch {
    // ignore storage errors
  }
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

export async function fetchMasterJabatan(
  apiBaseUrl: string,
  authToken?: string,
  signal?: AbortSignal
): Promise<MasterJabatanItem[]> {
  if (!apiBaseUrl) return []
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-jabatan`, {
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

export async function createMasterJabatan(
  apiBaseUrl: string,
  authToken: string | undefined,
  payload: { nama: string; uraianTugasTemplate?: string }
): Promise<MasterJabatanItem> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-jabatan`, {
    method: 'POST',
    headers: buildHeaders(apiBaseUrl, authToken, true),
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data.item as MasterJabatanItem
}

export async function updateMasterJabatan(
  apiBaseUrl: string,
  authToken: string | undefined,
  id: number,
  payload: { nama: string; uraianTugasTemplate?: string }
): Promise<MasterJabatanItem> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-jabatan/${id}`, {
    method: 'PUT',
    headers: buildHeaders(apiBaseUrl, authToken, true),
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data.item as MasterJabatanItem
}

export async function deleteMasterJabatan(
  apiBaseUrl: string,
  authToken: string | undefined,
  id: number
): Promise<void> {
  const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/master-jabatan/${id}`, {
    method: 'DELETE',
    headers: buildHeaders(apiBaseUrl, authToken),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
}
