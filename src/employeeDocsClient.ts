// Client API untuk Dokumen Statis Pegawai (EmployeeDocs/<companyId>/<employeeId>/Data-*.pdf)
import { getApiBase } from './apiBase'
import { getStoredCompanyId } from './companyContext'

export interface EmployeeDocItem {
  key: string
  fileName: string
  size: number
  updatedAt: string
  url: string
}

function buildEmployeeDocHeaders(authToken?: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  const companyId = getStoredCompanyId().trim().toLowerCase()
  if (companyId) headers['X-Company-Id'] = companyId
  const base = getApiBase()
  if (base.includes('ngrok')) headers['ngrok-skip-browser-warning'] = 'true'
  return headers
}

export async function listEmployeeDocs(params: {
  employeeId: string
  authToken?: string
  apiBaseUrl?: string
  signal?: AbortSignal
}): Promise<EmployeeDocItem[]> {
  const cleanId = params.employeeId.trim()
  if (!cleanId) return []
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(
    `${base}/api/employee-docs?employeeId=${encodeURIComponent(cleanId)}`,
    {
      headers: buildEmployeeDocHeaders(params.authToken),
      signal: params.signal,
    }
  )
  if (!res.ok) return []
  const data = (await res.json().catch(() => ({}))) as { items?: EmployeeDocItem[] }
  return Array.isArray(data.items) ? data.items : []
}

export async function uploadEmployeeDocPdf(params: {
  employeeId: string
  fileName: string
  file: Blob | ArrayBuffer | Uint8Array
  authToken?: string
  apiBaseUrl?: string
  signal?: AbortSignal
}): Promise<EmployeeDocItem> {
  const cleanId = params.employeeId.trim()
  if (!cleanId) throw new Error('ID pegawai tidak valid.')
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const body =
    params.file instanceof Blob
      ? params.file
      : params.file instanceof Uint8Array
        ? new Blob([params.file.slice().buffer], { type: 'application/pdf' })
        : new Blob([params.file], { type: 'application/pdf' })

  const res = await fetch(
    `${base}/api/employee-docs/${encodeURIComponent(cleanId)}/upload?fileName=${encodeURIComponent(params.fileName)}`,
    {
      method: 'POST',
      headers: buildEmployeeDocHeaders(params.authToken, {
        'Content-Type': 'application/pdf',
        'X-Filename': encodeURIComponent(params.fileName),
      }),
      body,
      signal: params.signal,
    }
  )
  const data = (await res.json().catch(() => ({}))) as { item?: EmployeeDocItem; error?: string }
  if (!res.ok || !data.item) {
    throw new Error(data.error || `Gagal mengunggah dokumen PDF pegawai (HTTP ${res.status}).`)
  }
  return data.item
}

export async function fetchEmployeeDocPdfBytes(params: {
  employeeId: string
  key: string
  authToken?: string
  apiBaseUrl?: string
  signal?: AbortSignal
}): Promise<Uint8Array> {
  const cleanId = params.employeeId.trim()
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(
    `${base}/api/employee-docs/${encodeURIComponent(cleanId)}/file?key=${encodeURIComponent(params.key)}`,
    {
      headers: buildEmployeeDocHeaders(params.authToken),
      signal: params.signal,
    }
  )
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(err.error || `Gagal mengunduh dokumen PDF pegawai (HTTP ${res.status}).`)
  }
  return new Uint8Array(await res.arrayBuffer())
}

export async function deleteEmployeeDocPdf(params: {
  employeeId: string
  key: string
  authToken?: string
  apiBaseUrl?: string
}): Promise<boolean> {
  const cleanId = params.employeeId.trim()
  const base = (params.apiBaseUrl || getApiBase()).replace(/\/+$/, '')
  const res = await fetch(
    `${base}/api/employee-docs/${encodeURIComponent(cleanId)}/file?key=${encodeURIComponent(params.key)}`,
    {
      method: 'DELETE',
      headers: buildEmployeeDocHeaders(params.authToken),
    }
  )
  return res.ok
}
