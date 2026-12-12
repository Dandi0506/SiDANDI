/**
 * Content Security Policy builders for SiDANDI Field PWA and Web Admin.
 *
 * - Field PWA (`/field/*`): strict CSP with zero `'unsafe-inline'`.
 * - Web Admin (`OOD-ADMIN-CSP = Option A`): removes `'unsafe-inline'` from `script-src`
 *   and replaces wildcard `https:` in `connect-src` with an explicit origin allowlist.
 */

export const FIELD_STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

const BASE_ADMIN_CONNECT_SOURCES = [
  "'self'",
  'blob:',
  'data:',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
]

const DEV_LOCAL_CONNECT_SOURCES = [
  'http://localhost:*',
  'http://127.0.0.1:*',
  'ws://localhost:*',
  'ws://127.0.0.1:*',
]

/**
 * Parses `SIDANDI_CSP_CONNECT_EXTRA` (comma-separated) keeping only concrete `http://` or `https://`
 * origin/prefix URLs. Wildcards like `*`, `https:`, or non-HTTP schemes are ignored fail-closed.
 */
export function parseExtraConnectOrigins(rawValue) {
  const raw = String(rawValue || '').trim()
  if (!raw) return []
  const allowed = []
  for (const part of raw.split(',')) {
    const candidate = part.trim()
    if (!candidate || candidate.includes('*')) continue
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue
      allowed.push(parsed.origin)
    } catch {
      // Ignore malformed origins fail-closed
    }
  }
  return Array.from(new Set(allowed))
}

/**
 * Builds the Web Admin Content-Security-Policy header (`OOD-ADMIN-CSP = Option A`).
 */
export function buildWebAdminCspHeader(env = process.env) {
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production'
  const connectSources = [
    ...BASE_ADMIN_CONNECT_SOURCES,
    ...(isProduction ? [] : DEV_LOCAL_CONNECT_SOURCES),
    ...parseExtraConnectOrigins(env.SIDANDI_CSP_CONNECT_EXTRA),
  ]

  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${connectSources.join(' ')}`,
    "frame-src 'self' blob: https://docs.google.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}
