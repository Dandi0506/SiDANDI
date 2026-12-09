// Service API terpusat untuk seluruh operasi Control Plane Developer Console (/api/dev/*).
import { getApiBase } from '../apiBase'
import { buildApiHeaders, fetchJson } from './httpClient'
import type {
  AiLabData,
  DeploymentItem,
  DevAuditItem,
  DevToolsData,
  DiagnosticsResponse,
  InfraData,
  ObservabilityData,
  OpsData,
  OverviewResponse,
  PlaygroundResult,
  RegressionResult,
  SecurityData,
  SimResult,
} from '../features/dev-console/types'

function devEndpoint(path: string): { baseUrl: string; url: string } {
  const baseUrl = getApiBase()
  return { baseUrl, url: `${baseUrl}${path}` }
}

async function getDevJson<T extends { ok?: boolean }>(
  path: string,
  fallbackError: string,
  signal?: AbortSignal
): Promise<T> {
  const { baseUrl, url } = devEndpoint(path)
  const data = await fetchJson<T>(url, {
    headers: buildApiHeaders({ baseUrl }),
    signal,
    fallbackError,
  })
  if (data.ok === false) {
    throw new Error(fallbackError)
  }
  return data
}

async function postDevJson<T extends { ok?: boolean }>(
  path: string,
  body: unknown | undefined,
  fallbackError: string
): Promise<T> {
  const { baseUrl, url } = devEndpoint(path)
  const hasBody = body !== undefined
  const data = await fetchJson<T>(url, {
    method: 'POST',
    headers: buildApiHeaders({ baseUrl, json: hasBody }),
    body: hasBody ? JSON.stringify(body) : undefined,
    fallbackError,
  })
  if (data.ok === false) {
    throw new Error(fallbackError)
  }
  return data
}

export function fetchDevOverview(forceRefresh = false, signal?: AbortSignal) {
  return getDevJson<OverviewResponse>(
    `/api/dev/overview${forceRefresh ? '?refresh=1' : ''}`,
    'Gagal memuat status kesehatan sistem.',
    signal
  )
}

export function fetchDevDiagnostics(signal?: AbortSignal) {
  return getDevJson<DiagnosticsResponse>(
    '/api/dev/diagnostics',
    'Pemeriksaan diagnostics gagal.',
    signal
  )
}

export function fetchDevDeployments(limit = 20, signal?: AbortSignal) {
  return getDevJson<{ ok: boolean; source?: string; items?: DeploymentItem[] }>(
    `/api/dev/deployments?limit=${limit}`,
    'Gagal memuat riwayat deployment.',
    signal
  )
}

export function fetchDevAuditLogs(limit = 30, signal?: AbortSignal) {
  return getDevJson<{ ok: boolean; source?: string; items?: DevAuditItem[] }>(
    `/api/dev/audit-logs?limit=${limit}`,
    'Gagal memuat log audit Control Plane.',
    signal
  )
}

export function fetchObservability(limit = 60, signal?: AbortSignal) {
  return getDevJson<ObservabilityData & { ok?: boolean }>(
    `/api/dev/observability?limit=${limit}`,
    'Gagal memuat telemetry.',
    signal
  )
}

export function fetchInfrastructure(signal?: AbortSignal) {
  return getDevJson<InfraData & { ok?: boolean }>(
    '/api/dev/infrastructure',
    'Gagal memuat metadata infrastruktur.',
    signal
  )
}

export function fetchDevTools(signal?: AbortSignal) {
  return getDevJson<DevToolsData & { ok?: boolean }>(
    '/api/dev/tools',
    'Gagal memuat Dev Tools.',
    signal
  )
}

export function saveFeatureFlag(payload: {
  key: string
  enabled: boolean
  scope: string
  description: string
  reason: string
  confirmPhrase: string
}) {
  return postDevJson<{ ok: boolean }>(
    '/api/dev/tools/feature-flags',
    payload,
    'Gagal menyimpan feature flag.'
  )
}

export function fetchSecurityCenter(limit = 30, signal?: AbortSignal) {
  return getDevJson<SecurityData & { ok?: boolean }>(
    `/api/dev/security?limit=${limit}`,
    'Gagal memuat Security Center.',
    signal
  )
}

export function simulatePermission(payload: {
  globalRole: string
  baseRole: string
  activeCompanyId: string
  targetCompanyId: string
  jitActive: boolean
}) {
  return postDevJson<SimResult & { ok?: boolean }>(
    '/api/dev/security/simulate-permission',
    payload,
    'Simulasi hak akses gagal.'
  )
}

export function revokeDevSession(payload: {
  sessionRef: string
  reason: string
  confirmPhrase: string
}) {
  return postDevJson<{ ok: boolean; sessionRef: string; targetUsername: string }>(
    '/api/dev/security/sessions/revoke',
    payload,
    'Gagal mencabut sesi.'
  )
}

export function fetchAiLab(limit = 40, signal?: AbortSignal) {
  return getDevJson<AiLabData & { ok?: boolean }>(
    `/api/dev/ai-lab?limit=${limit}`,
    'Gagal memuat AI Laboratory.',
    signal
  )
}

export function runAiPlayground(payload: {
  systemPrompt: string
  prompt: string
  mode: string
}) {
  return postDevJson<PlaygroundResult & { ok?: boolean }>(
    '/api/dev/ai-lab/playground',
    payload,
    'Playground gagal dijalankan.'
  )
}

export function runAiRegression() {
  return postDevJson<RegressionResult & { ok?: boolean }>(
    '/api/dev/ai-lab/regression',
    undefined,
    'Regression test gagal.'
  )
}

export function fetchSystemOperations(signal?: AbortSignal) {
  return getDevJson<OpsData & { ok?: boolean }>(
    '/api/dev/operations',
    'Gagal memuat System Operations.',
    signal
  )
}

export function toggleMaintenanceMode(payload: {
  enabled: boolean
  message: string
  reason: string
  confirmPhrase: string
}) {
  return postDevJson<{ ok: boolean }>(
    '/api/dev/operations/maintenance',
    payload,
    'Gagal mengubah Maintenance Mode.'
  )
}

export function runStorageCleanup(payload: {
  execute: boolean
  reason: string
  confirmPhrase: string
}) {
  return postDevJson<{ ok: boolean; deletedCount?: number; candidateCount?: number; totalBytes?: number }>(
    '/api/dev/operations/storage-cleanup',
    payload,
    'Pembersihan penyimpanan gagal.'
  )
}
