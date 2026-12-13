// Pembuat koneksi PostgreSQL (Supabase) yang dipakai server dan skrip db.
// Phase 3 Gate 7E-B / 7E-B-D: Production PostgreSQL TLS Hardening (fail-closed verify-full + strict URL/PEM validation).
import crypto from 'node:crypto'
import fs from 'node:fs'

// Baca file .env di folder proyek (jika ada) agar tidak perlu `set` manual di setiap jendela.
// Variabel yang sudah ada di environment tidak ditimpa. Butuh Node 20.12+/21.7+; di versi lebih lama dilewati.
try {
  process.loadEnvFile('.env')
} catch {
  // .env tidak ada atau Node terlalu lama: abaikan
}

const VALID_DEV_SSL_MODES = new Set(['verify-full', 'require', 'no-verify', 'disable'])
const TLS_QUERY_PARAMS = new Set([
  'sslmode',
  'ssl',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'uselibpqcompat',
])
const PEM_CERT_BLOCK_RE = /-----BEGIN CERTIFICATE-----\n[\s\S]+?\n-----END CERTIFICATE-----/g

/**
 * Validates that a PEM string contains one or more syntactically and structurally valid
 * X.509 certificates using Node's native crypto.X509Certificate parser, and contains NO
 * unexpected non-whitespace content or broken delimiters outside valid certificate blocks.
 * Preserves the exact normalized PEM bundle passed to Node TLS.
 * Trust-chain, expiry, and hostname verification are performed by Node/OpenSSL during handshake.
 */
export function validatePemCertificates(pemText, sourceLabel = 'CA certificate') {
  const normalized = String(pemText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\\n/g, '\n')
    .trim()

  if (!normalized) {
    throw new Error(`${sourceLabel} kosong.`)
  }

  const blocks = normalized.match(PEM_CERT_BLOCK_RE)
  if (!blocks || blocks.length === 0) {
    throw new Error(`${sourceLabel} tidak mengandung blok PEM X.509 yang valid.`)
  }

  const remainder = normalized.replace(PEM_CERT_BLOCK_RE, '').trim()
  if (remainder.length > 0) {
    throw new Error(
      `${sourceLabel} mengandung konten tidak valid atau delimiter PEM tidak lengkap di luar blok sertifikat.`
    )
  }

  for (let i = 0; i < blocks.length; i += 1) {
    try {
      new crypto.X509Certificate(blocks[i])
    } catch {
      throw new Error(`${sourceLabel} rusak atau format X.509 tidak valid (sertifikat ke-${i + 1}).`)
    }
  }

  return normalized
}

function loadAndValidateCa(env, required) {
  const caFile = String(env.DATABASE_CA_FILE || '').trim()
  const caCertInline = String(env.DATABASE_CA_CERT || '').trim()

  if (caFile && caCertInline) {
    throw new Error(
      'Konflik konfigurasi TLS: tentukan salah satu saja antara DATABASE_CA_FILE atau DATABASE_CA_CERT.'
    )
  }

  if (caFile) {
    let stat
    try {
      stat = fs.statSync(caFile)
    } catch (err) {
      const code = err && err.code ? ` (${err.code})` : ''
      throw new Error(`DATABASE_CA_FILE tidak ditemukan atau tidak dapat diakses${code}.`)
    }
    if (!stat.isFile()) {
      throw new Error('DATABASE_CA_FILE harus menunjuk ke file sertifikat reguler.')
    }
    let content
    try {
      content = fs.readFileSync(caFile, 'utf8')
    } catch (err) {
      const code = err && err.code ? ` (${err.code})` : ''
      throw new Error(`DATABASE_CA_FILE tidak dapat dibaca${code}.`)
    }
    return validatePemCertificates(content, 'DATABASE_CA_FILE')
  }

  if (caCertInline) {
    return validatePemCertificates(caCertInline, 'DATABASE_CA_CERT')
  }

  if (required) {
    throw new Error(
      'Produksi/verify-full mewajibkan sertifikat CA melalui DATABASE_CA_FILE (mis. /etc/secrets/supabase-ca.crt).'
    )
  }

  return null
}

/**
 * Inspects DATABASE_URL query parameters for TLS-related overrides that pg@8.23.1
 * (pg-connection-string@2.14.1) would otherwise merge over the explicit `ssl` object
 * via `Object.assign({}, config, parse(config.connectionString))`.
 *
 * - Detects case-insensitive & URL-decoded duplicate TLS parameters and rejects them.
 * - Rejects empty/whitespace-only TLS parameter values.
 * - Rejects sslcert, sslkey, sslrootcert, uselibpqcompat, and conflicting sslmode/ssl values.
 * - Preserves ALL unrelated query parameters, IPv6 hosts, and URL encodings verbatim.
 * - Strips only validated, non-conflicting `sslmode`/`ssl` params so pg does not overwrite
 *   `{ ca, rejectUnauthorized: true }`.
 */
function inspectAndSanitizeDatabaseUrl(rawUrl, { isProduction, effectiveSslMode, hasExplicitCa }) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('DATABASE_URL tidak memiliki format URL PostgreSQL yang valid.')
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL harus menggunakan skema postgres:// atau postgresql://.')
  }

  // Collect ALL TLS-related query params (URL.searchParams automatically decodes %XX names & values)
  const tlsParamValues = new Map()
  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase()
    if (TLS_QUERY_PARAMS.has(lower)) {
      const list = tlsParamValues.get(lower) || []
      list.push(String(value ?? '').trim().toLowerCase())
      tlsParamValues.set(lower, list)
    }
  }

  // Reject duplicate or empty TLS parameter values immediately
  for (const [paramName, values] of tlsParamValues.entries()) {
    if (values.length > 1) {
      throw new Error(
        `Konflik konfigurasi TLS: parameter ${paramName} duplikat pada DATABASE_URL tidak diizinkan.`
      )
    }
    if (values[0] === '') {
      throw new Error(
        `Konflik konfigurasi TLS: parameter ${paramName} pada DATABASE_URL tidak boleh kosong.`
      )
    }
  }

  const urlSslMode = tlsParamValues.get('sslmode')?.[0] || ''
  const urlSsl = tlsParamValues.get('ssl')?.[0] || ''
  const urlSslRootCert = tlsParamValues.get('sslrootcert')?.[0] || ''
  const urlSslCert = tlsParamValues.get('sslcert')?.[0] || ''
  const urlSslKey = tlsParamValues.get('sslkey')?.[0] || ''
  const urlUseLibpqCompat = tlsParamValues.get('uselibpqcompat')?.[0] || ''

  // Reject sslcert / sslkey / sslrootcert because pg-connection-string@2.14.1 creates
  // `config.ssl = {}` whenever any of these is present, overwriting `{ ca, rejectUnauthorized: true }`.
  if (urlSslCert && (hasExplicitCa || isProduction || effectiveSslMode === 'verify-full')) {
    throw new Error(
      'Konflik konfigurasi TLS: parameter sslcert pada DATABASE_URL tidak diizinkan dalam mode verify-full/produksi.'
    )
  }
  if (urlSslKey && (hasExplicitCa || isProduction || effectiveSslMode === 'verify-full')) {
    throw new Error(
      'Konflik konfigurasi TLS: parameter sslkey pada DATABASE_URL tidak diizinkan dalam mode verify-full/produksi.'
    )
  }
  if (urlSslRootCert && (hasExplicitCa || isProduction || effectiveSslMode === 'verify-full')) {
    throw new Error(
      'Konflik konfigurasi TLS: jangan gunakan sslrootcert di DATABASE_URL bersamaan dengan DATABASE_CA_FILE/mode produksi.'
    )
  }
  if (urlUseLibpqCompat && (isProduction || effectiveSslMode === 'verify-full')) {
    throw new Error(
      'Konflik konfigurasi TLS: parameter uselibpqcompat pada DATABASE_URL tidak diizinkan dalam mode verify-full/produksi.'
    )
  }

  // Production / verify-full strict checks
  if (isProduction || effectiveSslMode === 'verify-full') {
    if (urlSslMode && urlSslMode !== 'verify-full') {
      throw new Error(
        `Konflik konfigurasi TLS: DATABASE_URL mengandung sslmode=${urlSslMode} yang tidak sesuai dengan verify-full.`
      )
    }
    if (urlSsl && urlSsl !== 'true' && urlSsl !== '1') {
      throw new Error(
        `Konflik konfigurasi TLS: DATABASE_URL mengandung ssl=${urlSsl} yang tidak sesuai dengan verify-full.`
      )
    }
  } else if (effectiveSslMode === 'disable') {
    if (urlSslMode && urlSslMode !== 'disable') {
      throw new Error(
        `Konflik konfigurasi TLS: DATABASE_SSL=disable bertentangan dengan sslmode=${urlSslMode} pada DATABASE_URL.`
      )
    }
    if (urlSsl && urlSsl !== 'false' && urlSsl !== '0') {
      throw new Error(
        `Konflik konfigurasi TLS: DATABASE_SSL=disable bertentangan dengan ssl=${urlSsl} pada DATABASE_URL.`
      )
    }
  } else {
    // Development require / no-verify
    if (urlSslMode === 'disable' || urlSsl === 'false' || urlSsl === '0') {
      throw new Error(
        'Konflik konfigurasi TLS: DATABASE_URL menonaktifkan SSL sementara DATABASE_SSL aktif.'
      )
    }
    if (urlSslMode && !['require', 'no-verify', 'prefer'].includes(urlSslMode)) {
      throw new Error(
        `Konflik konfigurasi TLS: sslmode=${urlSslMode} pada DATABASE_URL bertentangan dengan DATABASE_SSL=${effectiveSslMode}.`
      )
    }
  }

  // Remove only validated, non-conflicting sslmode/ssl query params so pg@8.23.1
  // does not overwrite the validated `ssl` object (`{ ca, rejectUnauthorized: true }`)
  // or emit pg-connection-string deprecation warnings. All non-TLS params stay intact.
  const keysToStrip = []
  for (const key of parsed.searchParams.keys()) {
    const lower = key.toLowerCase()
    if (lower === 'sslmode' || lower === 'ssl') {
      keysToStrip.push(key)
    }
  }
  for (const key of keysToStrip) {
    parsed.searchParams.delete(key)
  }

  return parsed.toString()
}

/**
 * Resolves and validates PostgreSQL Pool configuration from environment variables.
 * Pure (except for reading DATABASE_CA_FILE when specified) and secret-safe.
 */
export function resolveDatabasePoolConfig(env = process.env) {
  const rawUrl = String(env.DATABASE_URL || '').trim()
  if (!rawUrl) {
    throw new Error('DATABASE_URL belum diisi.')
  }

  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production'
  const rawSslMode = String(env.DATABASE_SSL || '').trim().toLowerCase()

  let effectiveSslMode
  if (isProduction) {
    if (rawSslMode === 'disable') {
      throw new Error('DATABASE_SSL=disable dilarang di lingkungan production.')
    }
    if (!rawSslMode || rawSslMode !== 'verify-full') {
      throw new Error(
        `Produksi mewajibkan DATABASE_SSL=verify-full (nilai saat ini: ${rawSslMode || 'kosong'}).`
      )
    }
    effectiveSslMode = 'verify-full'
  } else {
    effectiveSslMode = rawSslMode || 'require'
    if (!VALID_DEV_SSL_MODES.has(effectiveSslMode)) {
      throw new Error(
        `Nilai DATABASE_SSL tidak valid: ${effectiveSslMode}. Gunakan verify-full, require, no-verify, atau disable.`
      )
    }
  }

  const caRequired = isProduction || effectiveSslMode === 'verify-full'
  const caPem = effectiveSslMode === 'disable' ? null : loadAndValidateCa(env, caRequired)

  const sanitizedUrl = inspectAndSanitizeDatabaseUrl(rawUrl, {
    isProduction,
    effectiveSslMode,
    hasExplicitCa: Boolean(caPem),
  })

  let ssl = false
  if (effectiveSslMode === 'verify-full' || (effectiveSslMode !== 'disable' && caPem)) {
    // Node.js default checkServerIdentity is preserved -> verifies both CA chain AND hostname.
    ssl = { ca: caPem, rejectUnauthorized: true }
  } else if (effectiveSslMode !== 'disable') {
    // Development-only unverified TLS mode when CA is not configured locally.
    ssl = { rejectUnauthorized: false }
  }

  const max = Math.min(20, Math.max(1, Number(env.DATABASE_POOL_MAX) || 10))
  const statementTimeout = Math.max(1000, Number(env.DATABASE_STATEMENT_TIMEOUT_MS) || 15_000)

  return {
    connectionString: sanitizedUrl,
    ssl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: statementTimeout,
  }
}

export async function createPool(env = process.env) {
  const poolConfig = resolveDatabasePoolConfig(env)

  let mod
  try {
    mod = await import('pg')
  } catch {
    throw new Error('Paket "pg" belum terpasang. Jalankan: npm install')
  }
  const { Pool } = mod.default || mod

  const pool = new Pool(poolConfig)
  pool.on('error', (err) => console.error('[DB] kesalahan koneksi idle:', err.message))
  return pool
}
