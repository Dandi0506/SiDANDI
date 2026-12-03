import { useSyncExternalStore } from 'react'

export const PAGES = [
  'dashboard',
  'pegawai',
  'proyek',
  'dokumen',
  'dokumen-cv',
  'dokumen-referensi',
  'dokumen-pq',
  'dokumen-invoice',
  'arsip',
  'timesheet',
  'ai-assistant',
  'online-users',
  'log-aktivitas',
  'buat-akun',
  'keamanan-auth',
  'dev-console',
  'profil',
] as const

export type Page = (typeof PAGES)[number]

function getDefaultPage(): Page {
  if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 820px)').matches) {
    return 'arsip'
  }
  return 'dashboard'
}

function currentPage(): Page {
  const h = location.hash.slice(1)
  return (PAGES as readonly string[]).includes(h) ? (h as Page) : getDefaultPage()
}

function subscribe(onChange: () => void): () => void {
  addEventListener('hashchange', onChange)
  return () => removeEventListener('hashchange', onChange)
}

export function useHashPage(): Page {
  return useSyncExternalStore(subscribe, currentPage, () => 'dashboard')
}

export function goTo(page: Page): void {
  location.hash = '#' + page
}

export function resetRouteHash(): void {
  if (typeof window === 'undefined') return
  if (location.hash) {
    history.replaceState(null, '', location.pathname + location.search)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }
}