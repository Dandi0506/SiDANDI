// Utilitas sesi lokal, pembersihan draf sementara, pembentuk ID log, dan audio notifikasi shell aplikasi.
import { getApiBase } from '../../apiBase'
import type { AuthSession } from '../../components/LoginPage'

export const SESSION_KEY = 'sidandi_auth_session'
export const IDLE_NOTICE_KEY = 'sidandi_idle_logout_notice'
export const TWO_FA_BANNER_DISMISSED_KEY = 'sidandi_2fa_banner_dismissed_token'
export const IDLE_TIMEOUT_MS = 10 * 60 * 1000
export const IDLE_WARNING_MS = 60 * 1000
export const MAX_STORED_LOGS = 200

export const FORM_DRAFT_STORAGE_KEYS = [
  'sidandi_cv_values_v1',
  'sidandi_cv_generated_docs_v1',
  'sidandi_pegawai_docx_records_v2',
  'sidandi_referensi_values_v1',
  'sidandi_ref_selected_ttd_v1',
  'sidandi_ref_ttd_size_v1',
  'sidandi_pq_values_v1',
  'sidandi_invoice_values_v1',
  'sidandi_dokumen_custom_values',
  'sidandi_dokumen_scoped_drafts_v2',
  'sidandi_dokumen_skk_summary_v2',
  'sidandi_dokumen_snapshots_v1',
  'sidandi_projects_v1',
  'sidandi_activity_logs_v1',
] as const

export function clearFormDraftsStorage(): void {
  try {
    for (const key of FORM_DRAFT_STORAGE_KEYS) {
      localStorage.removeItem(key)
    }
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}

export function playNotificationChime(kind: 'approved' | 'incoming'): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const notes = kind === 'approved' ? [880, 1174.66] : [783.99, 987.77]

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.11)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.11)
      osc.stop(now + idx * 0.11 + 0.24)
    })

    window.setTimeout(() => {
      void ctx.close().catch(() => {})
    }, 600)
  } catch {
    // Abaikan jika browser memblokir autoplay audio sebelum interaksi pengguna
  }
}

export function formatLogTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function generateLogId(): string {
  let rand: string
  try {
    rand = crypto.randomUUID().replace(/-/g, '').slice(0, 4)
  } catch {
    rand = Math.random().toString(36).slice(2, 6)
  }
  return `LOG-${Date.now().toString(36).toUpperCase()}-${rand.toUpperCase()}`
}

export function getStoredSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.username && parsed?.role && parsed?.token) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

export function getActiveApiBase(): string {
  return getApiBase()
}
