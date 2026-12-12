import { useSyncExternalStore } from 'react'

export const PAGES = [
  'dashboard',
  'pegawai',
  'proyek',
  'dokumen',
  'dokumen-cv',
  'dokumen-templatizer-cv',
  'dokumen-rasterizer',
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

const PAGE_SET: ReadonlySet<string> = new Set(PAGES)
const DEV_ONLY_PAGES: ReadonlySet<Page> = new Set(['buat-akun', 'keamanan-auth', 'dev-console'])
const MANAGE_ONLY_PAGES: ReadonlySet<Page> = new Set(['online-users'])
export const UNDER_DEVELOPMENT_PAGES: ReadonlySet<Page> = new Set([
  'dokumen-pq',
  'dokumen-invoice',
  'timesheet',
])
const UNDER_DEVELOPMENT_LABELS: Partial<Record<Page, string>> = {
  'dokumen-pq': 'Dokumen PQ',
  'dokumen-invoice': 'Dokumen Invoice',
  timesheet: 'Timesheet',
}
const ROUTE_CHANGE_EVENT = 'sidandi:routechange'

export function isUnderDevelopmentPage(page: Page): boolean {
  return UNDER_DEVELOPMENT_PAGES.has(page)
}

export function getUnderDevelopmentPageLabel(page: Page): string {
  return UNDER_DEVELOPMENT_LABELS[page] || page
}

export function isValidPage(value: string): value is Page {
  return PAGE_SET.has(value)
}

export function getDefaultPage(isMobileViewport?: boolean): Page {
  const mobile =
    typeof isMobileViewport === 'boolean'
      ? isMobileViewport
      : typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 820px)').matches)
  return mobile ? 'arsip' : 'dashboard'
}

/**
 * Mem-parsing Page valid dari pathname (mis. "/dokumen-cv", "/dokumen-cv/", "/Dokumen-CV").
 * Mengembalikan null untuk root "/" atau path yang tidak terdaftar di PAGES.
 */
export function parsePageFromPathname(pathname: string): Page | null {
  const cleaned = String(pathname || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  if (!cleaned || cleaned.includes('/')) return null
  return isValidPage(cleaned) ? cleaned : null
}

/**
 * Mem-parsing Page valid dari legacy hash URL (mis. "#dokumen-cv" atau "#/dokumen-cv").
 */
export function parsePageFromLegacyHash(hash: string): Page | null {
  const cleaned = String(hash || '')
    .trim()
    .replace(/^#\/?/, '')
    .replace(/\/+$/, '')
    .toLowerCase()
  if (!cleaned || cleaned.includes('/')) return null
  return isValidPage(cleaned) ? cleaned : null
}

/**
 * Validasi akses RBAC per route di sisi UI (selaras dengan backend authorization).
 */
export function canRoleAccessPage(
  page: Page,
  roles: { baseRole?: string | null; effectiveRole?: string | null; hasTenantAccess?: boolean }
): boolean {
  const base = String(roles.baseRole || '').trim().toLowerCase()
  const eff = String(roles.effectiveRole || base).trim().toLowerCase()
  if (DEV_ONLY_PAGES.has(page)) return base === 'dev'
  if (MANAGE_ONLY_PAGES.has(page)) {
    const hasAccess = roles.hasTenantAccess !== undefined ? roles.hasTenantAccess : true
    return hasAccess && (eff === 'dev' || eff === 'admin')
  }
  return true
}

/**
 * Menentukan halaman pasca-login secara aman: hanya mempertahankan deep link jika
 * route terdaftar di PAGES dan diizinkan oleh role pengguna; selain itu fallback ke default.
 */
export function resolvePostLoginPage(
  requestedPage: Page | null,
  roles: { baseRole?: string | null; effectiveRole?: string | null; hasTenantAccess?: boolean },
  isMobileViewport?: boolean
): Page {
  const isDev = String(roles.baseRole || '').trim().toLowerCase() === 'dev'
  if (
    requestedPage &&
    (isDev || !isUnderDevelopmentPage(requestedPage)) &&
    canRoleAccessPage(requestedPage, roles)
  ) {
    return requestedPage
  }
  return getDefaultPage(isMobileViewport)
}

/**
 * Membaca route eksplisit dari URL saat ini (memprioritaskan pathname, lalu fallback legacy hash).
 */
export function getExplicitPageFromLocation(): Page | null {
  if (typeof window === 'undefined') return null
  return (
    parsePageFromPathname(window.location.pathname) ??
    parsePageFromLegacyHash(window.location.hash)
  )
}

function emitRouteChange(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(ROUTE_CHANGE_EVENT))
}

/**
 * Menormalisasi URL browser menggunakan history.replaceState (tanpa menambah entri history):
 * - Legacy hash "/#dokumen-cv" -> "/dokumen-cv"
 * - Trailing slash / huruf besar "/Dokumen-CV/" -> "/dokumen-cv"
 */
export function normalizeCurrentRouteUrl(): void {
  if (typeof window === 'undefined') return
  const { pathname, search, hash } = window.location

  const legacyPage = parsePageFromLegacyHash(hash)
  if (legacyPage) {
    window.history.replaceState(null, '', `/${legacyPage}${search}`)
    return
  }

  const parsedPage = parsePageFromPathname(pathname)
  if (parsedPage) {
    const canonical = `/${parsedPage}`
    if (pathname !== canonical || hash) {
      window.history.replaceState(null, '', `${canonical}${search}`)
    }
  }
}

function currentPage(): Page {
  if (typeof window === 'undefined') return 'dashboard'
  const fromPath = parsePageFromPathname(window.location.pathname)
  if (fromPath) return fromPath
  const fromHash = parsePageFromLegacyHash(window.location.hash)
  if (fromHash) return fromHash
  return getDefaultPage()
}

function subscribe(onChange: () => void): () => void {
  const handleNavigation = () => {
    normalizeCurrentRouteUrl()
    onChange()
  }
  window.addEventListener('popstate', handleNavigation)
  window.addEventListener('hashchange', handleNavigation)
  window.addEventListener(ROUTE_CHANGE_EVENT, onChange)

  const mq = typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 820px)') : null
  mq?.addEventListener?.('change', onChange)

  return () => {
    window.removeEventListener('popstate', handleNavigation)
    window.removeEventListener('hashchange', handleNavigation)
    window.removeEventListener(ROUTE_CHANGE_EVENT, onChange)
    mq?.removeEventListener?.('change', onChange)
  }
}

export function useRoutePage(): Page {
  return useSyncExternalStore(subscribe, currentPage, () => 'dashboard')
}

// Alias kompatibilitas bila ada pemanggil lama
export const useHashPage = useRoutePage

export function goTo(page: Page, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return
  if (!isValidPage(page)) return
  const targetUrl = `/${page}`
  const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (currentFull === targetUrl) return

  if (options?.replace) {
    window.history.replaceState(null, '', targetUrl)
  } else {
    window.history.pushState(null, '', targetUrl)
  }
  emitRouteChange()
}

/**
 * Mengembalikan URL ke root "/" memakai replaceState (dipakai saat logout).
 */
export function resetRoutePath(): void {
  if (typeof window === 'undefined') return
  if (window.location.pathname !== '/' || window.location.hash || window.location.search) {
    window.history.replaceState(null, '', '/')
    emitRouteChange()
  }
}

// Alias kompatibilitas
export const resetRouteHash = resetRoutePath
