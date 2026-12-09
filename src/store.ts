// Penyimpanan data aplikasi yang menggantikan localStorage untuk data kerja.
//
// - API-nya sama dengan Storage (getItem / setItem / removeItem) dan SINKRON,
//   jadi kode halaman cukup mengganti `localStorage.` menjadi `store.`.
// - Kunci yang dikelola server (lihat daftar di bawah) dibaca dari cache memori yang diisi
//   saat login (initStore) dan ditulis ke server dengan jeda singkat.
// - Kunci lain (cache pegawai/proyek, dll.) tetap diteruskan ke localStorage biasa.
// - Data bersama memakai nomor versi: jika pengguna lain sudah mengubahnya, penulisan
//   ditolak server, cache diganti dengan versi terbaru, dan event STORE_EVENTS.conflict dikirim.
import { getApiBase } from './apiBase'

export type StoreScope = 'shared' | 'user'

// Harus sama dengan daftar putih di server-store.mjs.
const SHARED_KEYS = new Set(['sidandi_ref_jabatan_list_v1', 'sidandi_ref_perusahaan_list_v1'])
const USER_PREFIXES = [
  'sidandi_cv_values_v1',
  'sidandi_cv_generated_docs_v1',
  'sidandi_referensi_values_v1',
  'sidandi_pq_values_v1',
  'sidandi_invoice_values_v1',
  'sidandi_dokumen_custom_values',
  'sidandi_dokumen_scoped_drafts_v2',
  'sidandi_dokumen_skk_summary_v2',
  'sidandi_dokumen_snapshots_v1',
  'sidandi_ai_threads_v1',
  'sidandi_timesheet_v1',
]

export const STORE_EVENTS = {
  conflict: 'sidandi:store-conflict',
  syncError: 'sidandi:store-sync-error',
  syncOk: 'sidandi:store-sync-ok',
} as const

const DEBOUNCE_MS = 600
const RETRY_MS = 5000

export function scopeOf(key: string): StoreScope | null {
  if (SHARED_KEYS.has(key)) return 'shared'
  return USER_PREFIXES.some((p) => key === p || key.startsWith(p + ':')) ? 'user' : null
}

const cache = new Map<string, string>()
const versions = new Map<string, number>()
const dirty = new Map<string, string | null>() // nilai terbaru yang belum terkirim (null = hapus)
const timers = new Map<string, ReturnType<typeof setTimeout>>()
let queue: Promise<void> = Promise.resolve()
let listenersAttached = false

function emit(name: string, detail?: unknown) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name, { detail }))
}

async function sendKey(key: string, keepalive = false): Promise<void> {
  if (!dirty.has(key)) return
  const value = dirty.get(key) ?? null
  dirty.delete(key)

  try {
    const res = await fetch(`${getApiBase()}/api/store/item`, {
      method: 'POST',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value, baseVersion: versions.get(key) ?? 0 }),
    })

    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as { version?: number }
      if (value === null) versions.delete(key)
      else if (typeof data.version === 'number') versions.set(key, data.version)
      emit(STORE_EVENTS.syncOk)
      return
    }

    if (res.status === 409) {
      // Pengguna lain sudah mengubah data bersama ini: pakai versi server, buang perubahan lokal.
      const data = (await res.json().catch(() => ({}))) as { current?: { value: string; version: number } | null }
      if (data.current) {
        cache.set(key, data.current.value)
        versions.set(key, data.current.version)
      } else {
        cache.delete(key)
        versions.delete(key)
      }
      emit(STORE_EVENTS.conflict, { key })
      return
    }

    if (res.status >= 400 && res.status < 500) {
      emit(STORE_EVENTS.syncError, { key, message: `Permintaan ditolak (kode ${res.status}).` })
      return
    }

    throw new Error(`HTTP ${res.status}`)
  } catch (err) {
    // Jaringan/server bermasalah: simpan kembali agar dicoba lagi, kecuali sudah ada nilai yang lebih baru.
    if (!dirty.has(key)) dirty.set(key, value)
    emit(STORE_EVENTS.syncError, { key, message: err instanceof Error ? err.message : String(err) })
    schedule(key, RETRY_MS)
  }
}

function schedule(key: string, delay: number) {
  const old = timers.get(key)
  if (old) clearTimeout(old)
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key)
      queue = queue.then(() => sendKey(key)).catch(() => {})
    }, delay)
  )
}

function enqueue(key: string, value: string | null) {
  dirty.set(key, value)
  schedule(key, DEBOUNCE_MS)
}

/** Kirim semua perubahan yang tertunda sekarang juga dan tunggu hasilnya. */
export async function flushStore(): Promise<void> {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  for (const key of [...dirty.keys()]) {
    queue = queue.then(() => sendKey(key)).catch(() => {})
  }
  await queue
}

/** Jumlah kunci yang belum berhasil dikirim ke server. */
export function pendingCount(): number {
  return dirty.size
}

function flushOnLeave() {
  // Tanpa await: dipanggil saat tab ditutup/disembunyikan (keepalive hanya aman di bawah ~60 KB).
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  for (const key of [...dirty.keys()]) {
    const val = dirty.get(key) ?? ''
    const approxBytes = key.length + (val ? val.length : 0)
    void sendKey(key, approxBytes < 55_000)
  }
}

/** Muat semua data milik user yang login + data bersama dari server. Panggil sebelum halaman dirender. */
export async function initStore(): Promise<void> {
  const res = await fetch(`${getApiBase()}/api/store`)
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(data.error || `Gagal memuat data dari server (kode ${res.status}).`)
  }
  const data = (await res.json()) as {
    shared?: Record<string, { value: string; version: number }>
    user?: Record<string, { value: string; version: number }>
  }
  resetStore()
  for (const group of [data.shared || {}, data.user || {}]) {
    for (const [key, entry] of Object.entries(group)) {
      cache.set(key, entry.value)
      versions.set(key, entry.version)
    }
  }
  if (!listenersAttached && typeof window !== 'undefined') {
    listenersAttached = true
    window.addEventListener('pagehide', flushOnLeave)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnLeave()
    })
  }
}

/** Kosongkan cache (saat logout/ganti user). Perubahan yang belum terkirim dibuang. */
export function resetStore(): void {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  cache.clear()
  versions.clear()
  dirty.clear()
}

export const store = {
  getItem(key: string): string | null {
    if (scopeOf(key) === null) return localStorage.getItem(key)
    return cache.get(key) ?? null
  },
  setItem(key: string, value: string): void {
    if (scopeOf(key) === null) {
      localStorage.setItem(key, value)
      return
    }
    if (cache.get(key) === value) return // tidak berubah: jangan kirim apa pun
    cache.set(key, value)
    enqueue(key, value)
  },
  removeItem(key: string): void {
    if (scopeOf(key) === null) {
      localStorage.removeItem(key)
      return
    }
    if (!cache.has(key)) return
    cache.delete(key)
    enqueue(key, null)
  },
}

// ---------------------------------------------------------------------------
// Impor data lama dari localStorage browser ini ke server (sekali jalan)
// ---------------------------------------------------------------------------

export interface LegacyEntry {
  key: string
  scope: StoreScope
  bytes: number
  /** true bila server sudah punya data untuk kunci ini. */
  serverHas: boolean
}

const OWNED_PREFIXES = ['sidandi_ai_threads_v1', 'sidandi_timesheet_v1'] // kunci yang memuat nama pemilik

function importFlagKey(username: string): string {
  return `sidandi_store_import_done:${username.toLowerCase()}`
}

export function isImportDismissed(username: string): boolean {
  try {
    return localStorage.getItem(importFlagKey(username)) === '1'
  } catch {
    return false
  }
}

export function dismissImport(username: string): void {
  try {
    localStorage.setItem(importFlagKey(username), '1')
  } catch {
    // abaikan
  }
}

/** Cari data lama di localStorage yang layak diimpor oleh user ini. */
export function findLegacyEntries(username: string): LegacyEntry[] {
  const user = username.toLowerCase()
  const out: LegacyEntry[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key) continue
      const scope = scopeOf(key)
      if (!scope) continue
      const value = localStorage.getItem(key)
      if (!value || value === '[]' || value === '{}' || value === 'null') continue
      // Kunci yang memuat nama pemilik hanya diimpor oleh pemiliknya.
      if (OWNED_PREFIXES.some((p) => key.startsWith(p + ':')) && !key.toLowerCase().split(':').slice(1).includes(user)) {
        continue
      }
      out.push({ key, scope, bytes: value.length, serverHas: cache.has(key) })
    }
  } catch {
    return []
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** Kirim data lama terpilih ke server. Data yang sudah ada di server hanya ditimpa jika overwrite = true. */
export async function importLegacy(
  entries: LegacyEntry[],
  overwrite: boolean
): Promise<{ imported: number; skipped: number }> {
  let imported = 0
  let skipped = 0
  for (const entry of entries) {
    const local = localStorage.getItem(entry.key)
    if (local === null || (cache.has(entry.key) && !overwrite)) {
      skipped++
      continue
    }
    store.setItem(entry.key, local)
    imported++
  }
  await flushStore()
  if (pendingCount() > 0) {
    throw new Error('Sebagian data belum terkirim ke server. Periksa koneksi lalu coba lagi.')
  }
  return { imported, skipped }
}
