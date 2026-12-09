// Konstanta konfigurasi dan utilitas persistensi lokal fitur DokumenPage.
import { getApiBase } from '../../apiBase'
import type { SkkCumulativeResult } from '../../skkCumulativeMapper'
import type { DocumentSnapshotItem, TemplateTree } from './types'

export const STORAGE_API_KEY = 'sidandi_custom_api_base'
export const STORAGE_FORM_VALUES_KEY = 'sidandi_dokumen_custom_values'
export const STORAGE_SCOPED_DRAFTS_KEY = 'sidandi_dokumen_scoped_drafts_v2'
export const STORAGE_SKK_SUMMARY_KEY = 'sidandi_dokumen_skk_summary_v2'
export const STORAGE_DOC_SNAPSHOTS_KEY = 'sidandi_dokumen_snapshots_v1'
export const MAX_DOC_SNAPSHOTS = 40
export const PREVIEW_DEBOUNCE_MS = 600
export const SCROLL_PAGE_THRESHOLD = 2
export const MAX_INITIAL_PREVIEW_PAGES = 6

export function getInitialApiBase(): string {
  if (import.meta.env.DEV) {
    try {
      const urlParams = new URLSearchParams(window.location.search)
      const paramApi = urlParams.get('api')?.trim()
      if (paramApi && /^https?:\/\//i.test(paramApi)) {
        const cleaned = paramApi.replace(/\/+$/, '')
        localStorage.setItem(STORAGE_API_KEY, cleaned)
        return cleaned
      }
    } catch {
      // Abaikan jika localStorage diblokir
    }
  }

  return getApiBase()
}

export function getInitialCustomValues(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_FORM_VALUES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function getInitialScopedDrafts(): Record<string, Record<string, string>> {
  try {
    const raw = localStorage.getItem(STORAGE_SCOPED_DRAFTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function getInitialSkkSummary(): SkkCumulativeResult | null {
  try {
    const raw = localStorage.getItem(STORAGE_SKK_SUMMARY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
      ? (parsed as SkkCumulativeResult)
      : null
  } catch {
    return null
  }
}

export function getInitialDocSnapshots(): DocumentSnapshotItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_DOC_SNAPSHOTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as DocumentSnapshotItem[]) : []
  } catch {
    return []
  }
}

export function persistSnapshotsSafely(list: DocumentSnapshotItem[]): number {
  let count = Math.min(list.length, MAX_DOC_SNAPSHOTS)
  while (count > 0) {
    try {
      localStorage.setItem(STORAGE_DOC_SNAPSHOTS_KEY, JSON.stringify(list.slice(0, count)))
      return count
    } catch {
      count = Math.floor(count / 2)
    }
  }
  try {
    localStorage.removeItem(STORAGE_DOC_SNAPSHOTS_KEY)
  } catch {
    // Abaikan
  }
  return 0
}

export function generateSnapshotId(): string {
  let rand: string
  try {
    rand = crypto.randomUUID().replace(/-/g, '').slice(0, 5)
  } catch {
    rand = Math.random().toString(36).slice(2, 7)
  }
  return `SNAP-${Date.now().toString(36).toUpperCase()}-${rand.toUpperCase()}`
}

export function formatSnapshotTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function buildBundledTree(): TemplateTree {
  return {}
}
