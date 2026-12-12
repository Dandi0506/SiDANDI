import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { createPool } from './db/connect.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  encryptSecretAtRest,
  decryptSecretAtRest,
  isEncryptedSecret,
  computeEffectiveCompanyRole,
  resolveActiveCompanySelection,
  hasSystemDevAccess,
  hasTenantRoleAccess,
  isValidScopedR2Key,
} from './server/security.mjs'
import { resolveVerifiedRuntimeEnvironment } from './server/attendanceContract.mjs'
import { createDevConsole } from './server/dev/index.mjs'
import { createDashboardModule } from './server/dashboard.mjs'
import { createMasterDataRoutes } from './server/routes/masterData.mjs'
import { createProjectsRoutes } from './server/routes/projects.mjs'
import { createArchiveRoutes } from './server/routes/archive.mjs'
import { createEmployeesRoutes } from './server/routes/employees.mjs'
import { createEmployeeDocsRoutes } from './server/routes/employeeDocs.mjs'
import { createAiRoutes } from './server/routes/ai.mjs'
import { createTemplatesRoutes } from './server/routes/templates.mjs'
import { createAuthRoutes } from './server/routes/auth.mjs'
import { createFieldRoutes } from './server/routes/field.mjs'
import { createPdfEngine } from './server/pdfEngine.mjs'
import {
  runEnsureMultiCompanyTables,
  resolveEffectiveMembershipRows,
  buildFailClosedCompanyContext,
} from './server/tenantIsolation.mjs'

const pdfService = createPdfEngine({
  l2Cache: {
    async get(key) {
      if (!r2Client || !S3) return null
      try {
        return await getR2ObjectBuffer(key)
      } catch (err) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
          return null
        }
        throw err
      }
    },
    async put(key, buffer) {
      if (!r2Client || !S3) return
      await r2Client.send(
        new S3.PutObjectCommand({
          Bucket: R2_BUCKET_NAME,
          Key: key,
          Body: buffer,
          ContentType: 'application/pdf',
        })
      )
    },
  },
})

const execFileAsync = promisify(execFile)

const PORT = Number(process.env.PORT) || 3001;
const HOST = '0.0.0.0';


const ROOT_DIR = process.cwd()
const TEMPLATES_DIR =
  String(process.env.SIDANDI_TEMPLATES_DIR || '').trim() || path.join(ROOT_DIR, 'public', 'templates')
const DATA_DIR = String(process.env.SIDANDI_DATA_DIR || '').trim() || path.join(ROOT_DIR, 'data')
const LOCAL_TTD_DIR = path.join(DATA_DIR, 'ttd')
const AI_USAGE_FILE = path.join(DATA_DIR, 'ai-role-usage.json')
const ACTIVITY_LOGS_FILE = path.join(DATA_DIR, 'activity-logs.json')
const MAX_SERVER_ACTIVITY_LOGS = 300

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const ONLINE_USERS = new Map()
const ONLINE_TIMEOUT_MS = 45 * 1000
const MAX_ONLINE_USERS = 1000

// ===== Autentikasi sisi server =====
// Akun disimpan di data/accounts.json (password di-hash scrypt). Sesi berupa token acak
// di memori server dengan masa berlaku; tidak ada token tetap/hardcoded.
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
const SESSION_TTL_MS = envInt('SESSION_TTL_HOURS', 8, 1, 72) * 60 * 60 * 1000
const SESSIONS = new Map() // tokenHash -> { username, role, namaLengkap, expiresAt, persistedAt }
const LOGIN_FAILS = new Map() // `${ip}|${username}` -> { count, until }
const LOGIN_MAX_FAILS = 5
const LOGIN_LOCK_MS = 10 * 60 * 1000
const VALID_ROLES = ['dev', 'admin', 'user']
const MIN_PASSWORD_LENGTH = 8

function hashPassword(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, 64)
  return { salt: salt.toString('hex'), hash: hash.toString('hex') }
}

function verifyPassword(password, account) {
  const expected = Buffer.from(account.hash, 'hex')
  const actual = crypto.scryptSync(String(password), Buffer.from(account.salt, 'hex'), 64)
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
}

const DUMMY_ACCOUNT = { ...hashPassword('dummy-password-untuk-menyamakan-waktu') }

// ----- Penyimpanan Metadata/Data: PostgreSQL bila DATABASE_URL diisi, selain itu file lokal (data/*.json) -----
let dbPool = null

async function initDatabase() {
  if (!String(process.env.DATABASE_URL || '').trim()) {
    console.log('[DB] DATABASE_URL tidak diisi: memakai penyimpanan file lokal (data/*.json).')
    return
  }
  dbPool = await createPool()
  await dbPool.query('select 1')
  console.log('[DB] Terhubung ke PostgreSQL.')
}

async function ensureMultiCompanyTables() {
  if (!dbPool) return
  try {
    await runEnsureMultiCompanyTables(dbPool)
  } catch (err) {
    console.warn('[DB] Gagal inisialisasi tabel multi-company:', err?.message || err)
  }
}

const DEFAULT_COMPANIES = [
  { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
  { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
]

export const SESSION_REF_RE = /^[a-f0-9]{12,64}$/i
const TOTP_LAST_USED_STEP = new Map() // fallback memory anti-replay when !dbPool

export class ServiceUnavailableError extends Error {
  constructor(message = 'Layanan sementara tidak tersedia.') {
    super(message)
    this.name = 'ServiceUnavailableError'
    this.statusCode = 503
    this.code = 'SERVICE_UNAVAILABLE'
  }
}

export function parseFileModeTestMemberships(rawJson) {
  const clean = String(rawJson || '').trim()
  if (!clean) return null
  try {
    const parsed = JSON.parse(clean)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

export function resolveFileModeMemberships(username, globalRole, env = process.env, companies = DEFAULT_COMPANIES) {
  // OOD-4.1-5 Opsi A (MA-03a / H-04): fail-closed when !dbPool outside verified development or without explicit fixture
  const runtimeEnv = resolveVerifiedRuntimeEnvironment(env)
  if (!runtimeEnv.isVerifiedDevelopment) return []
  const fixtureMap = parseFileModeTestMemberships(env?.SIDANDI_FILE_MODE_TEST_MEMBERSHIPS)
  if (!fixtureMap) return []
  const lowerUser = String(username || '').trim().toLowerCase()
  const entry = fixtureMap[lowerUser] || fixtureMap['*']
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
  const out = []
  for (const c of companies) {
    const rawRole = entry[c.id]
    if (!rawRole) continue
    const cleanBase = ['dev', 'admin', 'user'].includes(String(rawRole).trim().toLowerCase())
      ? String(rawRole).trim().toLowerCase()
      : null
    if (!cleanBase) continue
    const { baseRole, effectiveRole } = computeEffectiveCompanyRole({
      globalRole,
      baseRole: cleanBase,
      elevatedUntil: null,
    })
    out.push({
      companyId: c.id,
      code: c.code,
      name: c.name,
      baseRole,
      effectiveRole,
      elevatedUntil: null,
    })
  }
  return out
}

export function shouldFailBootWithoutEncryptionKey(hasDbPool, env = process.env) {
  if (!hasDbPool) return false
  const hasKey = Boolean(String(env?.SIDANDI_ENCRYPTION_KEY || env?.SIDANDI_TOTP_ENCRYPTION_KEY || '').trim())
  if (hasKey) return false
  return !resolveVerifiedRuntimeEnvironment(env).isVerifiedDevelopment
}

async function listActiveCompanies(db = dbPool) {
  if (!db) return DEFAULT_COMPANIES
  try {
    const { rows } = await db.query(
      'select id, code, name from companies where is_active = true order by case when id = \'nkp\' then 0 else 1 end, name asc'
    )
    return rows.length > 0 ? rows : DEFAULT_COMPANIES
  } catch {
    return DEFAULT_COMPANIES
  }
}

export async function getUserCompanyMemberships(username, globalRole, { db = dbPool } = {}) {
  const companies = await listActiveCompanies(db)
  if (!db) {
    return resolveFileModeMemberships(username, globalRole, process.env, companies)
  }

  let rows = []
  try {
    const res = await db.query(
      `select ac.company_id, ac.role, c.code, c.name
         from account_companies ac
         join companies c on c.id = ac.company_id and c.is_active = true
        where lower(ac.username) = lower($1)
        order by case when c.id = 'nkp' then 0 else 1 end, c.name asc`,
      [username]
    )
    rows = res.rows
  } catch (err) {
    dbWarn('verifikasi keanggotaan perusahaan', err)
    throw new ServiceUnavailableError('Layanan verifikasi keanggotaan perusahaan sedang tidak tersedia.')
  }

  // Phase 2B Step 1 + Gate 4.1A: Fail-closed membership resolver (no global dev bypass / non-dev fallback)
  rows = resolveEffectiveMembershipRows({
    dbRows: rows,
    companies,
    globalRole,
    env: process.env,
  })

  // Cek sesi Admin Sementara (JIT Elevation) yang sedang aktif
  const activeElevations = new Map()
  try {
    const { rows: elRows } = await db.query(
      `select company_id, max(elevated_until) as elevated_until
         from role_elevation_requests
        where lower(username) = lower($1)
          and status = 'approved'
          and elevated_until > now()
        group by company_id`,
      [username]
    )
    for (const r of elRows) {
      activeElevations.set(r.company_id, r.elevated_until)
    }
  } catch {
    // Abaikan jika tabel belum siap
  }

  return rows.map((r) => {
    const elevatedUntil = activeElevations.get(r.company_id) || null
    const { baseRole, effectiveRole, isElevated } = computeEffectiveCompanyRole({
      globalRole,
      baseRole: r.role,
      elevatedUntil,
    })
    return {
      companyId: r.company_id,
      code: r.code,
      name: r.name,
      baseRole,
      effectiveRole,
      elevatedUntil: isElevated ? elevatedUntil : null,
    }
  })
}

async function resolveRequestCompanyContext(req, identity, preferredCompanyId = '') {
  const memberships = await getUserCompanyMemberships(identity.username, identity.role)
  const rawHeader = String(
    preferredCompanyId || req.headers['x-company-id'] || ''
  )
    .trim()
    .toLowerCase()
  const selection = resolveActiveCompanySelection(memberships, rawHeader)
  if (selection.rejected) {
    return {
      ...buildFailClosedCompanyContext(),
      invalidRequestedCompany: true,
      requestedCompanyId: selection.requestedCompanyId,
    }
  }
  if (!selection.membership) {
    return {
      ...buildFailClosedCompanyContext(),
      invalidRequestedCompany: false,
    }
  }
  const active = selection.membership
  return {
    activeCompanyId: active.companyId,
    activeCompanyCode: active.code,
    activeCompanyName: active.name,
    baseRole: active.baseRole,
    effectiveRole: active.effectiveRole,
    elevatedUntil: active.elevatedUntil,
    accessibleCompanyIds: memberships.map((m) => m.companyId),
    memberships,
    invalidRequestedCompany: false,
  }
}

async function ensureAuthSecurityTables() {
  if (!dbPool) return
  try {
    await dbPool.query(`
      create table if not exists auth_role_policies (
        role        text primary key check (role in ('dev', 'admin', 'user')),
        totp_policy text not null default 'off' check (totp_policy in ('off', 'new_device', 'always')),
        trust_days  integer not null default 30 check (trust_days >= 1 and trust_days <= 90),
        updated_at  timestamptz not null default now(),
        updated_by  text not null default 'system'
      );
      insert into auth_role_policies (role, totp_policy, trust_days)
      values
        ('dev',   'new_device', 30),
        ('admin', 'new_device', 30),
        ('user',  'off',        30)
      on conflict (role) do nothing;

      create table if not exists user_2fa (
        username           text primary key references accounts (username) on delete cascade,
        totp_secret        text not null,
        enabled            boolean not null default false,
        enabled_at         timestamptz,
        last_used_totp_step bigint,
        updated_at         timestamptz not null default now()
      );
      alter table user_2fa add column if not exists last_used_totp_step bigint;

      create table if not exists trusted_devices (
        id           text primary key,
        username     text not null references accounts (username) on delete cascade,
        device_hash  text not null,
        device_label text not null default '',
        expires_at   timestamptz not null,
        last_used_at timestamptz not null default now(),
        created_at   timestamptz not null default now()
      );
      create index if not exists trusted_devices_user_idx on trusted_devices (username, expires_at);
      create unique index if not exists trusted_devices_hash_uidx on trusted_devices (username, device_hash);

      alter table auth_role_policies enable row level security;
      alter table user_2fa           enable row level security;
      alter table trusted_devices    enable row level security;
    `)
  } catch (err) {
    console.warn('[DB] Gagal inisialisasi tabel keamanan auth:', err?.message || err)
  }
}

// ----- Mesin 2FA TOTP (RFC 6238, murni node:crypto) & Perangkat Terpercaya -----
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const DEFAULT_ROLE_POLICIES = {
  dev: { role: 'dev', totpPolicy: 'new_device', trustDays: 30 },
  admin: { role: 'admin', totpPolicy: 'new_device', trustDays: 30 },
  user: { role: 'user', totpPolicy: 'off', trustDays: 30 },
}

function base32Encode(buffer) {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const bytes = []
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx === -1) continue
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20))
}

function generateTotpCodeForCounter(secretBase32, counter) {
  const key = base32Decode(secretBase32)
  const msg = Buffer.alloc(8)
  const hi = Math.floor(counter / 0x100000000)
  const lo = counter >>> 0
  msg.writeUInt32BE(hi, 0)
  msg.writeUInt32BE(lo, 4)
  const hmac = crypto.createHmac('sha1', key).update(msg).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  return String(binCode % 1_000_000).padStart(6, '0')
}

export function matchTotpCodeStep(secretBase32, inputCode, windowSteps = 1, nowMs = Date.now()) {
  const cleanCode = String(inputCode || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(cleanCode) || !secretBase32) return null
  const step = Math.floor(nowMs / 30000)
  const inputBuf = Buffer.from(cleanCode)
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = Buffer.from(generateTotpCodeForCounter(secretBase32, step + delta))
    if (crypto.timingSafeEqual(inputBuf, expected)) return step + delta
  }
  return null
}

function verifyTotpCode(secretBase32, inputCode, windowSteps = 1) {
  return matchTotpCodeStep(secretBase32, inputCode, windowSteps) !== null
}

export async function consumeTotpStep(username, matchedStep, { db = dbPool, memoryMap = TOTP_LAST_USED_STEP, enableOnSuccess = false } = {}) {
  if (!Number.isInteger(matchedStep)) return false
  const cleanUser = normalizeUsername(username)
  if (!cleanUser) return false
  if (db) {
    const sql = enableOnSuccess
      ? `update user_2fa
            set enabled = true,
                enabled_at = coalesce(enabled_at, now()),
                last_used_totp_step = $2,
                updated_at = now()
          where lower(username) = lower($1)
            and (last_used_totp_step is null or last_used_totp_step < $2)
         returning username`
      : `update user_2fa
            set last_used_totp_step = $2,
                updated_at = now()
          where lower(username) = lower($1)
            and (last_used_totp_step is null or last_used_totp_step < $2)
         returning username`
    const res = await db.query(sql, [cleanUser, matchedStep])
    return (res?.rowCount || 0) > 0
  }
  const prev = memoryMap.get(cleanUser)
  if (typeof prev === 'number' && matchedStep <= prev) return false
  memoryMap.set(cleanUser, matchedStep)
  return true
}

async function verifyAndConsumeTotpCode(username, secretBase32, inputCode, { enableOnSuccess = false, windowSteps = 1 } = {}) {
  const matchedStep = matchTotpCodeStep(secretBase32, inputCode, windowSteps)
  if (matchedStep === null) return false
  return consumeTotpStep(username, matchedStep, { enableOnSuccess })
}

function buildOtpAuthUri(username, secret) {
  const label = encodeURIComponent(`SiDANDI:${username}`)
  return `otpauth://totp/${label}?secret=${secret}&issuer=SiDANDI&algorithm=SHA1&digits=6&period=30`
}

function parseDeviceLabel(req) {
  const ua = String(req.headers['user-agent'] || '')
  const os = /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
      ? 'Android'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Perangkat'
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser'
  return `${browser} · ${os}`
}

async function getRoleAuthPolicy(role) {
  const cleanRole = ['dev', 'admin', 'user'].includes(role) ? role : 'user'
  const fallback = DEFAULT_ROLE_POLICIES[cleanRole]
  if (!dbPool) return fallback
  try {
    const { rows } = await dbPool.query(
      'select role, totp_policy, trust_days from auth_role_policies where role = $1 limit 1',
      [cleanRole]
    )
    if (!rows[0]) return fallback
    return {
      role: rows[0].role,
      totpPolicy: rows[0].totp_policy || fallback.totpPolicy,
      trustDays: Number(rows[0].trust_days || fallback.trustDays),
    }
  } catch {
    return fallback
  }
}

async function getUser2faRecord(username) {
  if (!dbPool) return null
  try {
    const { rows } = await dbPool.query(
      'select username, totp_secret, enabled, enabled_at from user_2fa where lower(username) = lower($1) limit 1',
      [username]
    )
    const row = rows[0]
    if (!row) return null
    const decrypted = decryptSecretAtRest(row.totp_secret)
    if (!decrypted) return null
    // Migrasi otomatis plaintext lama -> AES-256-GCM jika SIDANDI_ENCRYPTION_KEY sudah diatur
    const hasEncKey = Boolean(
      String(process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY || '').trim()
    )
    if (hasEncKey && !isEncryptedSecret(row.totp_secret)) {
      const upgraded = encryptSecretAtRest(decrypted)
      await dbPool
        .query('update user_2fa set totp_secret = $1, updated_at = now() where username = $2', [
          upgraded,
          row.username,
        ])
        .catch(() => {})
    }
    return { ...row, totp_secret: decrypted }
  } catch {
    return null
  }
}

async function isTrustedDeviceForUser(username, deviceToken) {
  if (!dbPool || !deviceToken) return false
  const deviceHash = hashToken(deviceToken)
  try {
    const { rows } = await dbPool.query(
      `select id from trusted_devices
        where lower(username) = lower($1)
          and device_hash = $2
          and expires_at > now()
        limit 1`,
      [username, deviceHash]
    )
    if (rows.length > 0) {
      await dbPool
        .query('update trusted_devices set last_used_at = now() where id = $1', [rows[0].id])
        .catch(() => {})
      return true
    }
    return false
  } catch {
    return false
  }
}

async function registerTrustedDevice(username, deviceLabel, trustDays) {
  if (!dbPool) return null
  const deviceToken = 'dt_' + crypto.randomBytes(32).toString('base64url')
  const deviceHash = hashToken(deviceToken)
  const id = crypto.randomUUID()
  const days = Math.min(90, Math.max(1, Number(trustDays) || 30))
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  await dbPool.query(
    `insert into trusted_devices (id, username, device_hash, device_label, expires_at)
     values ($1, $2, $3, $4, $5)`,
    [id, username, deviceHash, deviceLabel, expiresAt]
  )
  return deviceToken
}

// ----- Penyimpanan File Template & TTD: Cloudflare R2 bila kredensial R2 diisi, selain itu disk lokal -----
const R2_ACCOUNT_ID = String(process.env.R2_ACCOUNT_ID || '').trim()
const R2_ACCESS_KEY_ID = String(process.env.R2_ACCESS_KEY_ID || '').trim()
const R2_SECRET_ACCESS_KEY = String(process.env.R2_SECRET_ACCESS_KEY || '').trim()
const R2_BUCKET_NAME = String(process.env.R2_BUCKET_NAME || '').trim()
const R2_ENDPOINT =
  String(process.env.R2_ENDPOINT || '').trim() ||
  (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')
const R2_PREFIX = 'templates/'
const TTD_PREFIX = 'TTD/'
const ARCHIVE_PREFIX = 'Archive/'

let r2Client = null
let S3 = null // modul @aws-sdk/client-s3, dimuat hanya bila R2 aktif

async function initR2Storage() {
  if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
    console.log('[R2] Kredensial R2 belum lengkap: memakai penyimpanan template lokal (public/templates).')
    return
  }
  try {
    S3 = await import('@aws-sdk/client-s3')
  } catch {
    throw new Error('Kredensial R2 diisi tetapi paket "@aws-sdk/client-s3" belum terpasang. Jalankan: npm install @aws-sdk/client-s3')
  }
  r2Client = new S3.S3Client({
    region: 'auto',
    endpoint: R2_ENDPOINT,
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
    },
  })
  console.log(`[R2] Terhubung ke bucket "${R2_BUCKET_NAME}".`)
}

function sanitizeTtdNameServer(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[\\/]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildTtdKey(rawName) {
  const safeName = sanitizeTtdNameServer(rawName)
  return `${TTD_PREFIX}${safeName}/${safeName}.png`
}

async function listTtdItems() {
  if (r2Client) {
    const keys = []
    let continuationToken
    do {
      const resp = await r2Client.send(
        new S3.ListObjectsV2Command({
          Bucket: R2_BUCKET_NAME,
          Prefix: TTD_PREFIX,
          ContinuationToken: continuationToken,
        })
      )
      for (const obj of resp.Contents || []) {
        if (obj.Key) keys.push(obj.Key)
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined
    } while (continuationToken)

    const items = []
    for (const key of keys) {
      const m = key.match(/^TTD\/([^/]+)\/[^/]+\.png$/i)
      if (!m) continue
      const name = sanitizeTtdNameServer(decodeURIComponent(m[1]))
      if (!name) continue
      items.push({
        name,
        key,
        url: `/api/ttd/file?key=${encodeURIComponent(key)}`,
      })
    }
    items.sort((a, b) => a.name.localeCompare(b.name, 'id'))
    return items
  }

  await fsp.mkdir(LOCAL_TTD_DIR, { recursive: true })
  const entries = await fsp.readdir(LOCAL_TTD_DIR, { withFileTypes: true })
  const items = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const name = sanitizeTtdNameServer(entry.name)
    if (!name) continue
    const filePath = path.join(LOCAL_TTD_DIR, name, `${name}.png`)
    if (fs.existsSync(filePath)) {
      const key = buildTtdKey(name)
      items.push({
        name,
        key,
        url: `/api/ttd/file?key=${encodeURIComponent(key)}`,
      })
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'id'))
  return items
}

async function saveTtdBuffer(name, key, buf) {
  if (r2Client) {
    await r2Client.send(
      new S3.PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
        Body: buf,
        ContentType: 'image/png',
      })
    )
    return
  }

  const folderDir = resolveInsideDir(LOCAL_TTD_DIR, name)
  if (!folderDir) {
    throw new Error('Nama TTD tidak valid.')
  }
  await fsp.mkdir(folderDir, { recursive: true })
  const destFile = path.join(folderDir, `${name}.png`)
  await fsp.writeFile(destFile, buf)
}

async function getTtdBufferByKey(key) {
  if (r2Client) {
    return await getR2ObjectBuffer(key).catch(() => null)
  }
  const rel = key.slice(TTD_PREFIX.length)
  const parts = rel.split('/').filter(Boolean)
  const target = resolveInsideDir(LOCAL_TTD_DIR, ...parts)
  if (!target || !fs.existsSync(target)) return null
  return await fsp.readFile(target)
}

function buildR2Key(jenis, folder, fileName) {
  return `${R2_PREFIX}${jenis}/${folder}/${fileName}`
}

async function r2KeyExists(key) {
  try {
    await r2Client.send(new S3.HeadObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }))
    return true
  } catch (err) {
    const code = err?.name || err?.$metadata?.httpStatusCode
    if (code === 'NotFound' || code === 404) return false
    throw err
  }
}

async function listAllR2Keys() {
  const keys = []
  let continuationToken
  do {
    const resp = await r2Client.send(
      new S3.ListObjectsV2Command({
        Bucket: R2_BUCKET_NAME,
        Prefix: R2_PREFIX,
        ContinuationToken: continuationToken,
      })
    )
    for (const obj of resp.Contents || []) {
      if (obj.Key) keys.push(obj.Key)
    }
    continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined
  } while (continuationToken)
  return keys
}

async function seedR2FromLocalDir(rootDir) {
  if (!r2Client) return
  const existingKeys = await listAllR2Keys()
  if (existingKeys.length > 0) return

  let seeded = 0

  async function walk(currentDir, segments = []) {
    let entries
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || entry.name === '__MACOSX') {
        continue
      }
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath, [...segments, entry.name])
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.docx')) {
        const jenis = sanitizeSegment(segments[0] || 'CV', 'CV')
        const folder = sanitizeSegment(
          segments.length >= 2 ? segments.slice(1).join('-') : 'Umum',
          'Umum'
        )
        const safeFilename = sanitizeSegment(entry.name, 'template.docx').replace(
          /(\.docx)?$/i,
          '.docx'
        )
        const buf = await fsp.readFile(fullPath)
        if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) continue

        const key = buildR2Key(jenis, folder, safeFilename)
        await r2Client.send(
          new S3.PutObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: key,
            Body: buf,
            ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          })
        )
        seeded += 1
      }
    }
  }

  await walk(rootDir, [])
  if (seeded > 0) {
    console.log(`[R2] Berhasil seed ${seeded} template .docx dari ${rootDir} ke bucket "${R2_BUCKET_NAME}".`)
  }
}

async function scanTemplateTreeFromR2() {
  const keys = await listAllR2Keys()
  const tree = {}

  for (const key of keys) {
    if (!key.startsWith(R2_PREFIX)) continue
    const rel = key.slice(R2_PREFIX.length)
    const parts = rel.split('/').filter(Boolean)
    if (parts.length < 2) continue

    const jenis = parts[0]
    const folder = parts.length >= 3 ? parts.slice(1, -1).join('/') : 'Umum'
    const fileName = parts[parts.length - 1]

    if (!tree[jenis]) tree[jenis] = {}
    if (!tree[jenis][folder]) tree[jenis][folder] = []

    if (fileName === '.keep') continue
    if (fileName.startsWith('.') || fileName.startsWith('~$')) continue
    const lowerFile = fileName.toLowerCase()
    const isAllowedExt =
      lowerFile.endsWith('.docx') || (jenis.toLowerCase() === 'invoice' && lowerFile.endsWith('.xlsx'))
    if (!isAllowedExt) continue

    tree[jenis][folder].push({
      name: fileName.replace(/\.(?:docx|xlsx)$/i, ''),
      fileName,
      url: `/api/templates/file?id=${encodeBase64Url(`r2:${key}`)}`,
    })
  }

  for (const folders of Object.values(tree)) {
    for (const items of Object.values(folders)) {
      items.sort((a, b) => a.name.localeCompare(b.name, 'id'))
    }
  }

  return tree
}

async function getR2ObjectBuffer(key) {
  const resp = await r2Client.send(
    new S3.GetObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
    })
  )
  if (!resp.Body) return null
  if (typeof resp.Body.transformToByteArray === 'function') {
    const bytes = await resp.Body.transformToByteArray()
    return Buffer.from(bytes)
  }
  const chunks = []
  for await (const chunk of resp.Body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function ensureEmployeesTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists employees (
      id serial primary key,
      kode_unik varchar(32) not null unique,
      nama varchar(200) not null,
      nip varchar(100) not null,
      jabatan varchar(150) not null,
      unit varchar(150) not null,
      status varchar(20) not null default 'Aktif'
        check (status in ('Aktif', 'Cuti', 'Nonaktif')),
      skk text,
      template_url text,
      placeholders jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create index if not exists idx_employees_status on employees (status);
    create index if not exists idx_employees_nama on employees (nama);
    create index if not exists idx_employees_placeholders_gin on employees using gin (placeholders);
    alter table employees enable row level security;
  `)
}

async function ensureProjectsTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists projects (
      id serial primary key,
      kode varchar(50) not null unique,
      nama varchar(250) not null,
      pic varchar(150) not null default '-',
      periode varchar(120) not null default '-',
      progres integer not null default 0 check (progres >= 0 and progres <= 100),
      status varchar(20) not null default 'Berjalan'
        check (status in ('Berjalan', 'Selesai', 'Tertunda')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    alter table projects
      add column if not exists timezone varchar(64) not null default 'Asia/Jakarta',
      add column if not exists site_lat double precision,
      add column if not exists site_lng double precision,
      add column if not exists geofence_radius_m integer not null default 150,
      add column if not exists start_date date,
      add column if not exists end_date date,
      add column if not exists spmk_metadata jsonb not null default '{}'::jsonb;
    create index if not exists idx_projects_status on projects (status);
    alter table projects enable row level security;
  `)
}

async function ensureAccountsTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists accounts (
      username varchar(64) primary key,
      role varchar(20) not null check (role in ('dev', 'admin', 'user')),
      nama_lengkap varchar(120) not null default '',
      salt text not null,
      hash text not null,
      created_at timestamptz not null default now(),
      created_by varchar(64) not null default ''
    );
    alter table accounts add column if not exists employee_id integer;
    alter table accounts enable row level security;
  `)
}

async function ensureSessionsTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists sessions (
      token_hash varchar(128) primary key,
      username varchar(64) not null references accounts(username) on delete cascade,
      role varchar(20) not null,
      client_type varchar(16) not null default 'web',
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    );
    alter table sessions add column if not exists client_type varchar(16) not null default 'web';
    alter table sessions add column if not exists device_id varchar(128);
    alter table sessions add column if not exists refresh_hash varchar(128);
    alter table sessions add column if not exists created_at timestamptz not null default now();
    create index if not exists idx_sessions_expires_at on sessions (expires_at);
    create index if not exists sessions_refresh_hash_idx on sessions (refresh_hash) where refresh_hash is not null;
    alter table sessions enable row level security;
  `)
}

async function ensureActivityLogsTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists activity_logs (
      id serial primary key,
      client_id varchar(80) unique,
      created_at timestamptz not null default now(),
      actor varchar(64) not null,
      role varchar(20) not null,
      category varchar(50) not null,
      action varchar(200) not null,
      detail text not null default ''
    );
    create index if not exists idx_activity_logs_created_at on activity_logs (created_at desc);
    alter table activity_logs enable row level security;
  `)
}

async function ensureCvDraftsTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists cv_drafts (
      username varchar(64) primary key,
      folder varchar(120) not null default '',
      file_name varchar(200) not null default '',
      employee_id varchar(64),
      values_json jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now()
    );
    alter table cv_drafts enable row level security;
  `)
}

async function ensureBiometricFaceTable() {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists employee_face_templates (
      employee_id   integer primary key references employees (id) on delete cascade,
      descriptor    jsonb not null,
      model_version varchar(64) not null default 'face-api-128d-v1',
      enrolled_by   text not null,
      enrolled_at   timestamptz not null default now(),
      updated_at    timestamptz not null default now(),
      revoked_at    timestamptz,
      revoked_by    text
    );
    create index if not exists employee_face_templates_active_idx
      on employee_face_templates (employee_id)
      where revoked_at is null;
    alter table employee_face_templates enable row level security;
  `)
}

function isoOrEmpty(value) {
  return value instanceof Date ? value.toISOString() : String(value || '')
}

async function loadAccountsFile() {
  try {
    const parsed = JSON.parse(await fsp.readFile(ACCOUNTS_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function getAccount(username) {
  if (dbPool) {
    const { rows } = await dbPool.query(
      'select username, role, nama_lengkap, salt, hash, created_at, created_by from accounts where username = $1',
      [username]
    )
    const r = rows[0]
    if (!r) return null
    return {
      salt: r.salt,
      hash: r.hash,
      role: r.role,
      namaLengkap: r.nama_lengkap || '',
      createdAt: isoOrEmpty(r.created_at),
      createdBy: r.created_by || '',
    }
  }
  const accounts = await loadAccountsFile()
  return Object.prototype.hasOwnProperty.call(accounts, username) ? accounts[username] : null
}

async function listAccounts() {
  if (dbPool) {
    const { rows } = await dbPool.query(
      `select a.username, a.role, a.nama_lengkap, a.created_at, a.created_by, a.employee_id,
              e.nama as employee_name, e.home_company_id as employee_home_company_id
         from accounts a
         left join employees e on e.id = a.employee_id
        order by a.created_at desc`
    )
    return rows.map((r) => ({
      id: `ACC-${r.username}`,
      username: r.username,
      role: r.role,
      namaLengkap: r.nama_lengkap || '',
      employeeId: r.employee_id !== null && r.employee_id !== undefined ? Number(r.employee_id) : null,
      employeeName: r.employee_name || null,
      employeeHomeCompanyId: r.employee_home_company_id ?? null,
      mapped: r.employee_id !== null && r.employee_id !== undefined,
      createdAt: isoOrEmpty(r.created_at),
      createdBy: r.created_by || '',
    }))
  }
  const accounts = await loadAccountsFile()
  return Object.entries(accounts)
    .map(([username, a]) => ({
      id: `ACC-${username}`,
      username,
      role: a.role,
      namaLengkap: a.namaLengkap || '',
      createdAt: a.createdAt || '',
      createdBy: a.createdBy || '',
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

async function countAccounts() {
  if (dbPool) {
    const { rows } = await dbPool.query('select count(*)::int as n from accounts')
    return Number(rows[0]?.n || 0)
  }
  return Object.keys(await loadAccountsFile()).length
}

async function createAccount(username, record) {
  if (dbPool) {
    const r = await dbPool.query(
      `insert into accounts (username, role, nama_lengkap, salt, hash, created_at, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (username) do nothing`,
      [username, record.role, record.namaLengkap || '', record.salt, record.hash, record.createdAt, record.createdBy]
    )
    return r.rowCount > 0
  }
  return withFileLock(ACCOUNTS_FILE, async () => {
    await ensureDataDir()
    const accounts = await loadAccountsFile()
    if (Object.prototype.hasOwnProperty.call(accounts, username)) return false
    accounts[username] = record
    await writeJsonAtomic(ACCOUNTS_FILE, accounts)
    return true
  })
}

async function ensureDefaultAccounts() {
  if ((await countAccounts()) > 0) return
  const nowIso = new Date().toISOString()
  // Gate 4.1B (OOD-4.1-2): only bootstrap 'dev' on empty cold boot; never auto-seed 'admin' or 'user'.
  const bootstrapRoles = ['dev']
  for (const role of bootstrapRoles) {
    const fromEnv = String(process.env[`SIDANDI_${role.toUpperCase()}_PASSWORD`] || '')
    const generated = fromEnv.length >= MIN_PASSWORD_LENGTH ? '' : crypto.randomBytes(9).toString('base64url')
    const password = generated || fromEnv
    await createAccount(role, {
      ...hashPassword(password),
      role,
      namaLengkap: '',
      createdAt: nowIso,
      createdBy: 'system',
    })
    if (generated) console.log(`[AKUN AWAL] ${role} / ${generated}  (catat sekarang, tidak akan ditampilkan lagi)`)
  }
}

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex')
const SESSION_PERSIST_EVERY_MS = 5 * 60 * 1000
const SESSION_REVALIDATE_MS = 60 * 1000
const MAX_LOGIN_FAIL_ENTRIES = 5000

function dbWarn(what, err) {
  console.error(`[DB] ${what} gagal:`, err?.message || err)
}

const FIELD_ACCESS_TTL_MS = envInt('FIELD_ACCESS_TTL_MINUTES', 30, 5, 1440) * 60 * 1000
const FIELD_REFRESH_TTL_MS = envInt('FIELD_REFRESH_TTL_DAYS', 14, 1, 30) * 24 * 60 * 60 * 1000
const FIELD_REFRESH_COOKIE_NAME = 'sidandi_field_rt'

function normalizeClientType(raw) {
  const clean = String(raw || 'web').trim().toLowerCase()
  if (clean === 'mobile' || clean === 'field') return clean
  return 'web'
}

export function isSecureRequest(req, env = process.env) {
  if (req?.socket?.encrypted === true) return true
  if (env?.TRUST_PROXY !== '1') return false
  const proto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
  return proto === 'https'
}

function setFieldRefreshCookie(req, res, refreshToken, maxAgeSeconds) {
  const parts = [
    `${FIELD_REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/api/v1/field/auth',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ]
  if (isSecureRequest(req)) parts.push('Secure')
  res.setHeader('Set-Cookie', parts.join('; '))
}

function clearFieldRefreshCookie(req, res) {
  setFieldRefreshCookie(req, res, '', 0)
}

async function persistSession(tokenHash, sess, dbClient = dbPool) {
  if (!dbClient) return
  try {
    const clientType = normalizeClientType(sess.clientType)
    await dbClient.query(
      `insert into sessions (token_hash, username, role, client_type, device_id, refresh_hash, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (token_hash) do update set
         expires_at = excluded.expires_at,
         client_type = excluded.client_type,
         device_id = coalesce(excluded.device_id, sessions.device_id),
         refresh_hash = coalesce(excluded.refresh_hash, sessions.refresh_hash)`,
      [
        tokenHash,
        sess.username,
        sess.role,
        clientType,
        sess.deviceId || null,
        sess.refreshHash || null,
        new Date(sess.expiresAt).toISOString(),
      ]
    )
  } catch (err) {
    if (dbClient !== dbPool) throw err
    dbWarn('simpan sesi', err)
  }
}

async function loadSessionsFromDb() {
  if (!dbPool) return
  const { rows } = await dbPool.query(
    `select s.token_hash, s.username, s.role, coalesce(s.client_type, 'web') as client_type,
            s.device_id, s.refresh_hash, s.expires_at, a.nama_lengkap
       from sessions s join accounts a on a.username = s.username
      where s.expires_at > now()`
  )
  const now = Date.now()
  for (const r of rows) {
    const clientType = normalizeClientType(r.client_type)
    const expMs = new Date(r.expires_at).getTime()
    SESSIONS.set(r.token_hash, {
      username: r.username,
      role: r.role,
      clientType,
      deviceId: r.device_id || null,
      refreshHash: r.refresh_hash || null,
      namaLengkap: r.nama_lengkap || '',
      expiresAt: expMs,
      accessExpiresAt: clientType === 'field' ? Math.min(expMs, now + FIELD_ACCESS_TTL_MS) : expMs,
      persistedAt: now,
      verifiedAt: now,
    })
  }
  console.log(`[DB] ${rows.length} sesi aktif dimuat.`)
}

async function revokeAllUserSessions(username, clientType = null, dbClient = dbPool, { skipMemory = false, sessions = SESSIONS } = {}) {
  const lower = String(username || '').toLowerCase()
  if (!lower) return
  const targetType =
    clientType === 'mobile' || clientType === 'web' || clientType === 'field' ? clientType : null
  if (!skipMemory) {
    for (const [k, s] of sessions.entries()) {
      if (String(s.username || '').toLowerCase() !== lower) continue
      if (targetType && (s.clientType || 'web') !== targetType) continue
      sessions.delete(k)
    }
  }
  if (dbClient) {
    const run = async () => {
      if (targetType) {
        await dbClient.query(
          "delete from sessions where lower(username) = lower($1) and coalesce(client_type, 'web') = $2",
          [username, targetType]
        )
      } else {
        await dbClient.query('delete from sessions where lower(username) = lower($1)', [username])
      }
    }
    if (dbClient !== dbPool) {
      await run()
    } else {
      await run().catch((err) => dbWarn('hapus sesi lama user', err))
    }
  }
}

async function createSession(username, account, clientType = 'web') {
  const safeClientType = normalizeClientType(clientType)
  // Pisah slot sesi: maksimal 1 sesi web + 1 sesi mobile + 1 sesi field per akun
  await revokeAllUserSessions(username, safeClientType)
  const token = 'sd_' + crypto.randomBytes(32).toString('base64url')
  const now = Date.now()
  const ttlMs = safeClientType === 'field' ? FIELD_REFRESH_TTL_MS : SESSION_TTL_MS
  const sess = {
    username,
    role: account.role,
    clientType: safeClientType,
    deviceId: null,
    refreshHash: null,
    namaLengkap: account.namaLengkap || '',
    expiresAt: now + ttlMs,
    accessExpiresAt: safeClientType === 'field' ? now + FIELD_ACCESS_TTL_MS : now + ttlMs,
    persistedAt: now,
    verifiedAt: now,
  }
  const key = hashToken(token)
  SESSIONS.set(key, sess)
  await persistSession(key, sess)
  return token
}

async function issueFieldSessionRecord(
  username,
  account,
  { deviceId = null, dbClient = dbPool, skipMemory = false, sessions = SESSIONS } = {}
) {
  await revokeAllUserSessions(username, 'field', dbClient, { skipMemory, sessions })
  const token = 'sd_' + crypto.randomBytes(32).toString('base64url')
  const refreshToken = 'sdr_' + crypto.randomBytes(32).toString('base64url')
  const now = Date.now()
  const accessExpiresAt = now + FIELD_ACCESS_TTL_MS
  const refreshExpiresAt = now + FIELD_REFRESH_TTL_MS
  const cleanDeviceId = deviceId ? String(deviceId).trim().slice(0, 80) : null
  const sess = {
    username,
    role: account.role,
    clientType: 'field',
    deviceId: cleanDeviceId,
    refreshHash: hashToken(refreshToken),
    namaLengkap: account.namaLengkap || '',
    expiresAt: refreshExpiresAt,
    accessExpiresAt,
    persistedAt: now,
    verifiedAt: now,
  }
  const key = hashToken(token)
  if (!skipMemory) {
    sessions.set(key, sess)
  }
  await persistSession(key, sess, dbClient)
  return {
    token,
    refreshToken,
    accessExpiresAt,
    refreshExpiresAt,
    refreshMaxAgeSec: Math.floor(FIELD_REFRESH_TTL_MS / 1000),
    tokenHash: key,
    sess,
  }
}

async function createFieldSession(username, account, options = {}) {
  const rec = await issueFieldSessionRecord(username, account, options)
  return {
    token: rec.token,
    refreshToken: rec.refreshToken,
    accessExpiresAt: rec.accessExpiresAt,
    refreshExpiresAt: rec.refreshExpiresAt,
    refreshMaxAgeSec: rec.refreshMaxAgeSec,
  }
}

export async function rotateFieldRefreshSession(
  refreshToken,
  incomingDeviceId = null,
  { db = dbPool, sessions = SESSIONS, getAccountFn = getAccount } = {}
) {
  const cleanRt = String(refreshToken || '').trim()
  if (!cleanRt) return null
  const rtHash = hashToken(cleanRt)
  const reqDevice = String(incomingDeviceId || '').trim()

  if (db) {
    const client = await db.connect()
    let rolledBack = false
    try {
      await client.query('begin')
      const { rows } = await client.query(
        `select s.token_hash, s.username, s.role, s.device_id, s.expires_at, a.nama_lengkap
           from sessions s join accounts a on a.username = s.username
          where s.refresh_hash = $1
            and coalesce(s.client_type, 'web') = 'field'
            and s.expires_at > now()
          for update of s`,
        [rtHash]
      )
      const row = rows[0]
      if (!row) {
        await client.query('rollback')
        rolledBack = true
        return null
      }
      const boundDevice = String(row.device_id || '').trim()
      if ((boundDevice && reqDevice && boundDevice !== reqDevice) || (boundDevice && !reqDevice)) {
        await client.query('rollback')
        rolledBack = true
        return null
      }
      const account = await getAccountFn(row.username)
      if (!account) {
        await client.query('rollback')
        rolledBack = true
        return null
      }
      const delRes = await client.query('delete from sessions where token_hash = $1', [row.token_hash])
      if ((delRes?.rowCount || 0) !== 1) {
        await client.query('rollback')
        rolledBack = true
        return null
      }
      const next = await issueFieldSessionRecord(row.username, account, {
        deviceId: boundDevice || reqDevice || null,
        dbClient: client,
        skipMemory: true,
        sessions,
      })
      await client.query('commit')

      // Sinkronkan cache memori hanya setelah transaksi DB sukses commit
      sessions.delete(row.token_hash)
      const lowerUser = String(row.username || '').toLowerCase()
      for (const [k, s] of sessions.entries()) {
        if (String(s.username || '').toLowerCase() === lowerUser && (s.clientType || 'web') === 'field') {
          sessions.delete(k)
        }
      }
      sessions.set(next.tokenHash, next.sess)

      return {
        token: next.token,
        refreshToken: next.refreshToken,
        accessExpiresAt: next.accessExpiresAt,
        refreshExpiresAt: next.refreshExpiresAt,
        refreshMaxAgeSec: next.refreshMaxAgeSec,
        username: row.username,
        role: account.role,
        namaLengkap: account.namaLengkap || '',
      }
    } catch (err) {
      if (!rolledBack) {
        await client.query('rollback').catch(() => {})
      }
      throw err
    } finally {
      client.release?.()
    }
  }

  // Fallback mode memori (!dbPool)
  const now = Date.now()
  let matchedKey = null
  let matchedSess = null
  for (const [k, s] of sessions.entries()) {
    if (s.clientType === 'field' && s.refreshHash === rtHash && s.expiresAt > now) {
      matchedKey = k
      matchedSess = s
      break
    }
  }
  if (!matchedSess) return null

  const boundDevice = String(matchedSess.deviceId || '').trim()
  if ((boundDevice && reqDevice && boundDevice !== reqDevice) || (boundDevice && !reqDevice)) {
    return null
  }

  const account = await getAccountFn(matchedSess.username)
  if (!account) return null

  // Hapus token lama di memori secara sinkron sebelum membuat token baru
  if (matchedKey) sessions.delete(matchedKey)

  const next = await issueFieldSessionRecord(matchedSess.username, account, {
    deviceId: boundDevice || reqDevice || null,
    dbClient: null,
    skipMemory: false,
    sessions,
  })
  return {
    token: next.token,
    refreshToken: next.refreshToken,
    accessExpiresAt: next.accessExpiresAt,
    refreshExpiresAt: next.refreshExpiresAt,
    refreshMaxAgeSec: next.refreshMaxAgeSec,
    username: matchedSess.username,
    role: account.role,
    namaLengkap: account.namaLengkap || '',
  }
}

/** SEC-P2A-03: Revoke field refresh session by refresh cookie even when Bearer access token is expired/absent. */
async function destroyFieldSessionByRefreshToken(refreshToken) {
  const cleanRt = String(refreshToken || '').trim()
  if (!cleanRt) return false
  const rtHash = hashToken(cleanRt)
  let revoked = false
  for (const [k, s] of SESSIONS.entries()) {
    if (s.clientType === 'field' && s.refreshHash === rtHash) {
      SESSIONS.delete(k)
      revoked = true
    }
  }
  if (dbPool) {
    const res = await dbPool
      .query("delete from sessions where refresh_hash = $1 and coalesce(client_type, 'web') = 'field'", [rtHash])
      .catch((err) => {
        dbWarn('hapus sesi refresh field', err)
        return null
      })
    if (res && res.rowCount > 0) revoked = true
  }
  return revoked
}

async function destroySession(token) {
  const key = hashToken(token)
  SESSIONS.delete(key)
  if (dbPool) {
    await dbPool.query('delete from sessions where token_hash = $1', [key]).catch((err) => dbWarn('hapus sesi', err))
  }
}

setInterval(() => {
  const now = Date.now()
  for (const [k, sess] of SESSIONS.entries()) if (sess.expiresAt <= now) SESSIONS.delete(k)
  for (const [k, v] of LOGIN_FAILS.entries()) if (v.until && v.until <= now) LOGIN_FAILS.delete(k)
  if (typeof devConsole !== 'undefined' && devConsole?.telemetry) {
    devConsole.telemetry.recordBackgroundTask('session-cleanup', {
      intervalMs: 60000,
      status: 'ok',
      detail: `Active in-memory sessions: ${SESSIONS.size}`,
    })
  }
  if (dbPool) dbPool.query('delete from sessions where expires_at <= now()').catch((err) => dbWarn('bersihkan sesi', err))
}, 60 * 1000).unref()

function getBearerToken(req) {
  return String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim()
}

const SESSION_MAX_STALE_GRACE_MS = envInt('SESSION_MAX_STALE_GRACE_MS', 60_000, 5_000, 300_000)

export function evaluateStaleSessionGrace({
  hasSession,
  nowMs,
  verifiedAtMs,
  graceMs = SESSION_MAX_STALE_GRACE_MS,
}) {
  if (!hasSession) return false
  const verified = Number(verifiedAtMs || 0)
  if (!Number.isFinite(verified) || verified <= 0) return false
  return nowMs - verified <= graceMs
}

export async function resolveIdentity(req, { db = dbPool, sessions = SESSIONS, nowMs = Date.now() } = {}) {
  const token = getBearerToken(req)
  if (!token) return null
  const key = hashToken(token)
  const now = nowMs
  let sess = sessions.get(key)
  const needsDbCheck = db && (!sess || now - (sess.verifiedAt || 0) > SESSION_REVALIDATE_MS)
  if (needsDbCheck) {
    try {
      const { rows } = await db.query(
        `select s.username, s.role, coalesce(s.client_type, 'web') as client_type,
                s.device_id, s.refresh_hash, s.expires_at, a.nama_lengkap
           from sessions s join accounts a on a.username = s.username
          where s.token_hash = $1 and s.expires_at > now()`,
        [key]
      )
      const r = rows[0]
      if (r) {
        const ct = normalizeClientType(r.client_type)
        const expMs = new Date(r.expires_at).getTime()
        sess = {
          username: r.username,
          role: r.role,
          clientType: ct,
          deviceId: r.device_id || null,
          refreshHash: r.refresh_hash || null,
          namaLengkap: r.nama_lengkap || '',
          expiresAt: expMs,
          accessExpiresAt: sess?.accessExpiresAt || (ct === 'field' ? Math.min(expMs, now + FIELD_ACCESS_TTL_MS) : expMs),
          persistedAt: sess?.persistedAt || now,
          verifiedAt: now,
        }
        sessions.set(key, sess)
      } else {
        sessions.delete(key)
        return null
      }
    } catch (err) {
      dbWarn('muat sesi', err)
      if (
        !evaluateStaleSessionGrace({
          hasSession: Boolean(sess),
          nowMs: now,
          verifiedAtMs: sess?.verifiedAt,
        })
      ) {
        throw new ServiceUnavailableError('Layanan verifikasi sesi sedang tidak tersedia.')
      }
    }
  }
  if (!sess) return null
  if (sess.expiresAt <= now) {
    sessions.delete(key)
    return null
  }
  if (sess.clientType === 'field') {
    if (sess.accessExpiresAt && sess.accessExpiresAt <= now) {
      return null
    }
  } else {
    sess.expiresAt = now + SESSION_TTL_MS
    if (now - sess.persistedAt > SESSION_PERSIST_EVERY_MS) {
      sess.persistedAt = now
      void persistSession(key, sess)
    }
  }
  return {
    role: sess.role,
    username: sess.username,
    namaLengkap: sess.namaLengkap || '',
    clientType: sess.clientType || 'web',
    token,
  }
}

async function requireIdentity(req, res) {
  let identity = null
  try {
    identity = await resolveIdentity(req)
  } catch (err) {
    if (err?.statusCode === 503 || err?.code === 'SERVICE_UNAVAILABLE') {
      sendJson(res, 503, { error: 'Layanan sementara tidak tersedia. Silakan coba lagi nanti.', code: 'SERVICE_UNAVAILABLE' })
      return null
    }
    throw err
  }
  if (!identity) {
    sendJson(res, 401, { error: 'Sesi tidak valid atau sudah berakhir. Silakan login ulang.' })
    return null
  }
  return identity
}

async function requireSystemDevRole(req, res, message) {
  const identity = await requireIdentity(req, res)
  if (!identity) return null
  if (hasSystemDevAccess(identity)) {
    return identity
  }
  sendJson(res, 403, {
    error: message || 'Forbidden: hanya role DEV sistem yang memiliki akses.',
    code: 'FORBIDDEN',
  })
  return null
}

async function requireTenantRole(req, res, roles, message) {
  const identity = await requireIdentity(req, res)
  if (!identity) return null
  const ctx = await resolveRequestCompanyContext(req, identity)
  if (ctx.invalidRequestedCompany || !ctx.activeCompanyId) {
    sendJson(res, 403, {
      error: 'Forbidden: akses perusahaan tidak sah.',
      code: 'TENANT_ACCESS_DENIED',
    })
    return null
  }
  if (hasTenantRoleAccess(ctx, roles)) {
    return {
      ...identity,
      role: ctx.effectiveRole,
      baseRole: ctx.baseRole,
      companyId: ctx.activeCompanyId,
      companyCtx: ctx,
    }
  }
  sendJson(res, 403, { error: message || 'Forbidden: role Anda tidak memiliki akses.', code: 'FORBIDDEN' })
  return null
}

const requireRole = requireTenantRole

function normalizeRole(rawRole) {
  const clean = String(rawRole || 'user').trim().toLowerCase()
  if (clean === 'dev' || clean === 'admin') return clean
  return 'user'
}

function normalizeUsername(rawUsername) {
  const clean = String(rawUsername || 'guest')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
  return clean || 'guest'
}

function getAllowedPagesForRole(role) {
  const base = [
    'dashboard',
    'dokumen',
    'dokumen-cv',
    'dokumen-referensi',
    'dokumen-pq',
    'dokumen-invoice',
    'arsip',
    'profil',
    'pegawai',
    'proyek',
    'timesheet',
    'ai-assistant',
    'log-aktivitas',
  ]
  if (role === 'dev') {
    return [...base, 'online-users', 'buat-akun', 'keamanan-auth', 'dev-console']
  }
  if (role === 'admin') {
    return [...base, 'online-users']
  }
  return base
}

function getClientIp(req) {
  const forwarded =
    process.env.TRUST_PROXY === '1'
      ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
      : ''
  const rawIp = forwarded || req.socket?.remoteAddress || ''
  return rawIp.replace(/^::ffff:/, '')
}

function cleanupAndGetOnlineUsers() {
  const now = Date.now()
  const list = []
  for (const [key, entry] of ONLINE_USERS.entries()) {
    if (now - entry.lastSeen > ONLINE_TIMEOUT_MS) {
      ONLINE_USERS.delete(key)
    } else {
      list.push({
        id: key,
        username: entry.username,
        role: entry.role,
        ip: entry.ip,
        page: entry.page,
        loginAt: entry.loginAt,
        lastSeen: entry.lastSeen,
      })
    }
  }
  return list.sort((a, b) => b.lastSeen - a.lastSeen)
}

const ALLOWED_ORIGINS = String(
  process.env.SIDANDI_ALLOWED_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173'
)
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean)

function setCorsHeaders(req, res) {
  const origin = String(req.headers.origin || '')
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Company-Id, X-Jenis, X-Folder, X-Filename, X-Overwrite, X-Requested-With, X-Client-Type, X-Device-Id, Idempotency-Key, ngrok-skip-browser-warning'
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'same-origin')

  const reqPath = String(req.url || '/').split('?')[0]
  const isFieldPath = reqPath === '/field' || reqPath.startsWith('/field/')
  if (isFieldPath) {
    // D-1: Strict CSP untuk /field/* tanpa 'unsafe-inline'
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    )
  } else {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' blob: data: https: http://localhost:* http://127.0.0.1:*; frame-src 'self' blob: https://docs.google.com; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    )
  }
  if (isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function ensureDataDir() {
  await fsp.mkdir(DATA_DIR, { recursive: true })
}

const fileLocks = new Map()
function withFileLock(key, task) {
  const prev = fileLocks.get(key) || Promise.resolve()
  const run = prev.catch(() => {}).then(task)
  fileLocks.set(key, run.catch(() => {}))
  return run
}

async function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fsp.rename(tmp, file)
}

export function sanitizeActivityLogPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {}
  }
  const out = {}
  if (body.id !== undefined && body.id !== null) out.id = String(body.id).slice(0, 80)
  if (body.category !== undefined && body.category !== null) out.category = String(body.category).slice(0, 50)
  if (body.action !== undefined && body.action !== null) out.action = String(body.action).slice(0, 200)
  if (body.detail !== undefined && body.detail !== null) out.detail = String(body.detail).slice(0, 2000)
  if (body.timestamp !== undefined && body.timestamp !== null) out.timestamp = String(body.timestamp).slice(0, 64)
  return out
}

async function appendServerActivityLog(entry) {
  const rawCid = String(entry?.companyId || '').toLowerCase()
  const companyId = ['nkp', 'phl', 'shared'].includes(rawCid) ? rawCid : 'system'
  if (dbPool) {
    const ts = new Date(entry?.timestamp)
    await dbPool.query(
      `insert into activity_logs (client_id, created_at, actor, role, category, action, detail, company_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (client_id) where client_id is not null do nothing`,
      [
        entry?.id ? String(entry.id).slice(0, 80) : null,
        Number.isNaN(ts.getTime()) ? new Date().toISOString() : ts.toISOString(),
        normalizeUsername(entry?.actor),
        normalizeRole(entry?.role),
        String(entry?.category || 'sistem').slice(0, 50),
        String(entry?.action || 'Aktivitas').slice(0, 200),
        String(entry?.detail || '').slice(0, 2000),
        companyId,
      ]
    )
    return
  }
  return withFileLock(ACTIVITY_LOGS_FILE, () => appendServerActivityLogUnsafe({ ...entry, companyId }))
}

async function appendServerActivityLogUnsafe(entry) {
  await ensureDataDir()
  let list = []
  try {
    const raw = await fsp.readFile(ACTIVITY_LOGS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) list = parsed
  } catch {
    list = []
  }

  const nextList = [
    {
      id: String(entry?.id || `LOG-${Date.now()}`),
      timestamp: String(entry?.timestamp || new Date().toISOString()),
      actor: normalizeUsername(entry?.actor),
      role: normalizeRole(entry?.role),
      companyId: String(entry?.companyId || 'system'),
      category: String(entry?.category || 'sistem'),
      action: String(entry?.action || 'Aktivitas'),
      detail: String(entry?.detail || ''),
    },
    ...list,
  ].slice(0, MAX_SERVER_ACTIVITY_LOGS)

  await writeJsonAtomic(ACTIVITY_LOGS_FILE, nextList)
}

function sanitizeSegment(raw, fallback = 'Umum') {
  const cleaned = String(raw || '')
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\.\./g, '')
    .trim()
  return cleaned || fallback
}

function resolveInsideDir(baseDir, ...segments) {
  const resolvedBase = path.resolve(baseDir)
  const target = path.resolve(resolvedBase, ...segments)
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    return null
  }
  return target
}

function encodeBase64Url(str) {
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function decodeBase64Url(b64url) {
  const padded = String(b64url || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
  const padLen = (4 - (padded.length % 4)) % 4
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8')
}

async function ensureTemplatesDir() {
  await fsp.mkdir(TEMPLATES_DIR, { recursive: true })
  await fsp.mkdir(path.join(TEMPLATES_DIR, 'Invoice'), { recursive: true })
}

async function scanTemplateTree() {
  await ensureTemplatesDir()
  const tree = {}

  const jenisEntries = await fsp.readdir(TEMPLATES_DIR, { withFileTypes: true })
  for (const jEntry of jenisEntries) {
    if (!jEntry.isDirectory() || jEntry.name.startsWith('.')) continue
    const jenisName = jEntry.name
    const jenisPath = path.join(TEMPLATES_DIR, jenisName)
    tree[jenisName] = {}

    const folderEntries = await fsp.readdir(jenisPath, { withFileTypes: true })
    for (const fEntry of folderEntries) {
      if (!fEntry.isDirectory() || fEntry.name.startsWith('.')) continue
      const folderName = fEntry.name
      const folderPath = path.join(jenisPath, folderName)

      const files = await fsp.readdir(folderPath, { withFileTypes: true })
      const docxItems = []

      for (const fileEntry of files) {
        if (fileEntry.isDirectory() && !fileEntry.name.startsWith('.')) {
          const subFolderName = fileEntry.name
          const subFolderPath = path.join(folderPath, subFolderName)
          const subFiles = await fsp.readdir(subFolderPath, { withFileTypes: true })
          const subDocxItems = []
          for (const subEntry of subFiles) {
            if (!subEntry.isFile()) continue
            if (subEntry.name.startsWith('.') || subEntry.name.startsWith('~$')) continue
            const lowerSub = subEntry.name.toLowerCase()
            const isAllowedSub =
              lowerSub.endsWith('.docx') ||
              (jenisName.toLowerCase() === 'invoice' && lowerSub.endsWith('.xlsx'))
            if (!isAllowedSub) continue
            const subRelId = encodeBase64Url(`${jenisName}/${folderName}/${subFolderName}/${subEntry.name}`)
            subDocxItems.push({
              name: subEntry.name.replace(/\.(?:docx|xlsx)$/i, ''),
              fileName: subEntry.name,
              url: `/api/templates/file?id=${subRelId}`,
            })
          }
          subDocxItems.sort((a, b) => a.name.localeCompare(b.name, 'id'))
          tree[jenisName][`${folderName}/${subFolderName}`] = subDocxItems
          continue
        }
        if (!fileEntry.isFile()) continue
        if (fileEntry.name.startsWith('.') || fileEntry.name.startsWith('~$')) continue
        const lowerFile = fileEntry.name.toLowerCase()
        const isAllowedFile =
          lowerFile.endsWith('.docx') ||
          (jenisName.toLowerCase() === 'invoice' && lowerFile.endsWith('.xlsx'))
        if (!isAllowedFile) continue

        const relId = encodeBase64Url(`${jenisName}/${folderName}/${fileEntry.name}`)
        docxItems.push({
          name: fileEntry.name.replace(/\.(?:docx|xlsx)$/i, ''),
          fileName: fileEntry.name,
          url: `/api/templates/file?id=${relId}`,
        })
      }

      docxItems.sort((a, b) => a.name.localeCompare(b.name, 'id'))
      if (docxItems.length > 0 || !files.some((e) => e.isDirectory() && !e.name.startsWith('.'))) {
        tree[jenisName][folderName] = docxItems
      }
    }
  }

  return tree
}

const TEMPLATE_TREE_TTL_MS = 30_000
const TEMPLATE_CACHE_MAX_BYTES = envInt('TEMPLATE_CACHE_MB', 80, 0, 512) * 1024 * 1024
let templateTreeCache = null
const templateFileCache = new Map()
let templateFileCacheBytes = 0

function invalidateTemplateCaches() {
  templateTreeCache = null
  templateFileCache.clear()
  templateFileCacheBytes = 0
}

async function getCurrentTemplateTree() {
  if (templateTreeCache && Date.now() - templateTreeCache.at < TEMPLATE_TREE_TTL_MS) {
    return templateTreeCache.tree
  }
  const tree = r2Client ? await scanTemplateTreeFromR2() : await scanTemplateTree()
  templateTreeCache = { at: Date.now(), tree }
  return tree
}

async function getTemplateFileCached(cacheKey, loader) {
  const hit = templateFileCache.get(cacheKey)
  if (hit) {
    templateFileCache.delete(cacheKey)
    templateFileCache.set(cacheKey, hit)
    return hit
  }
  const buf = await loader()
  if (!buf) return null
  const entry = { buf, etag: `"${crypto.createHash('sha1').update(buf).digest('hex')}"` }
  if (buf.length <= TEMPLATE_CACHE_MAX_BYTES / 4) {
    templateFileCache.set(cacheKey, entry)
    templateFileCacheBytes += buf.length
    for (const [k, v] of templateFileCache) {
      if (templateFileCacheBytes <= TEMPLATE_CACHE_MAX_BYTES) break
      templateFileCache.delete(k)
      templateFileCacheBytes -= v.buf.length
    }
  }
  return entry
}

function readRawBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false

    const failTooLarge = () => {
      if (settled) return
      settled = true
      chunks.length = 0
      req.resume()
      reject(new Error('Ukuran payload melebihi batas maksimal'))
    }

    const declaredLen = Number(req.headers['content-length'])
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      failTooLarge()
      return
    }

    req.on('data', (chunk) => {
      if (settled) return
      total += chunk.length
      if (total > maxBytes) {
        failTooLarge()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (!settled) {
        settled = true
        resolve(Buffer.concat(chunks))
      }
    })
    req.on('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
  })
}

const DIST_DIR = path.join(ROOT_DIR, 'dist')
const FIELD_DIST_DIR = process.env.SIDANDI_FIELD_DIST_DIR
  ? path.resolve(process.env.SIDANDI_FIELD_DIST_DIR)
  : path.join(DIST_DIR, 'field')
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
}
const GZIP_TYPES = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.map', '.webmanifest'])

function streamFileToResponse(filePath, res, useGzip = false) {
  const onDone = (err) => {
    if (!err || err.code === 'ERR_STREAM_PREMATURE_CLOSE' || err.code === 'ECONNRESET') return
    console.error('[stream error]:', err?.message || err)
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Gagal membaca berkas di server.' })
    } else if (!res.writableEnded) {
      res.destroy()
    }
  }
  const src = fs.createReadStream(filePath)
  if (useGzip) {
    pipeline(src, zlib.createGzip(), res, onDone)
  } else {
    pipeline(src, res, onDone)
  }
}

function sendStaticFile(req, res, target, stat, ext, cacheControl) {
  const type = STATIC_TYPES[ext]
  if (!type) return false
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
  const headers = {
    'Content-Type': type,
    ETag: etag,
    'Cache-Control': cacheControl,
  }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers)
    res.end()
    return true
  }
  const gzip = GZIP_TYPES.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && stat.size > 1024
  if (gzip) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' })
    if (req.method === 'HEAD') return res.end(), true
    streamFileToResponse(target, res, true)
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size })
    if (req.method === 'HEAD') return res.end(), true
    streamFileToResponse(target, res, false)
  }
  return true
}

function resolveFieldCacheControl(fieldRel) {
  if (fieldRel.startsWith('assets/') || fieldRel.startsWith('models/')) {
    return 'public, max-age=31536000, immutable'
  }
  return 'no-cache'
}

async function serveFieldStatic(req, res, pathname) {
  let fieldRel
  try {
    fieldRel = decodeURIComponent(pathname.slice('/field/'.length))
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Path Field tidak valid.')
    return true
  }

  if (fieldRel.includes('\0') || fieldRel.includes('\\')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Path Field tidak valid.')
    return true
  }

  const segments = fieldRel.split('/').filter(Boolean)
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Path Field tidak valid.')
    return true
  }

  const normalizedRel = segments.join('/')
  const target = normalizedRel ? resolveInsideDir(FIELD_DIST_DIR, ...segments) : null
  if (normalizedRel && !target) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Path Field tidak valid.')
    return true
  }

  const ext = path.extname(normalizedRel).toLowerCase()
  const stat = target ? await fsp.stat(target).catch(() => null) : null

  if (stat && stat.isFile()) {
    if (sendStaticFile(req, res, target, stat, ext, resolveFieldCacheControl(normalizedRel))) {
      return true
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Tipe aset Field tidak didukung.')
    return true
  }

  // Missing physical static asset (e.g. /field/assets/missing.js, /field/sw.js) MUST return 404, never HTML
  if (ext) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('Aset SiDANDI Field tidak ditemukan.')
    return true
  }

  // SPA navigation fallback under /field/* -> Field index.html (NEVER Web Admin dist/index.html)
  const fieldIndex = path.join(FIELD_DIST_DIR, 'index.html')
  const indexStat = await fsp.stat(fieldIndex).catch(() => null)
  if (!indexStat || !indexStat.isFile()) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('SiDANDI Field belum tersedia (build Field tidak ditemukan).')
    return true
  }

  sendStaticFile(req, res, fieldIndex, indexStat, '.html', 'no-cache')
  return true
}

async function serveStatic(req, res, pathname) {
  let rel
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '')
  } catch {
    return false
  }
  let target = rel ? resolveInsideDir(DIST_DIR, ...rel.split('/').filter(Boolean)) : null
  let ext = path.extname(rel).toLowerCase()

  let stat = null
  if (target) stat = await fsp.stat(target).catch(() => null)
  if (!stat || !stat.isFile()) {
    if (ext) return false
    target = path.join(DIST_DIR, 'index.html')
    stat = await fsp.stat(target).catch(() => null)
    if (!stat || !stat.isFile()) return false
    ext = '.html'
  }
  const cacheControl = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  return sendStaticFile(req, res, target, stat, ext, cacheControl)
}

// Status start: port dibuka lebih dulu (Render butuh port terbuka), inisialisasi berjalan sesudahnya.
let bootState = 'starting' // 'starting' | 'ready' | 'failed'
let bootError = ''

function describeBootError(err) {
  const raw = String(err?.message || err || 'kesalahan tidak diketahui')
  // Samarkan string koneksi bila ikut tertulis di pesan error
  return raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://***').slice(0, 400)
}

const devConsole = createDevConsole({
  rootDir: ROOT_DIR,
  requireIdentity,
  sendJson,
  readRawBody,
  getClientIp,
  activityLogsFile: ACTIVITY_LOGS_FILE,
  getDbPool: () => dbPool,
  getBootState: () => bootState,
  getR2Info: () => ({
    client: r2Client,
    ping: async () => {
      const r = await r2Client.send(
        new S3.ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: R2_PREFIX, MaxKeys: 1 })
      )
      return { hasObjects: (r.KeyCount || 0) > 0 }
    },
    listPrefixStats: async (prefix) => {
      const r = await r2Client.send(
        new S3.ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: prefix, MaxKeys: 1000 })
      )
      const contents = Array.isArray(r.Contents) ? r.Contents : []
      const totalBytes = contents.reduce((acc, obj) => acc + Number(obj.Size || 0), 0)
      return {
        objectCount: contents.length,
        totalBytes,
        truncated: Boolean(r.IsTruncated),
      }
    },
  }),
  getPdfInfo: () => ({
    engine: pdfService.getEngine(),
    version: pdfService.getVersion(),
    queueLength: pdfService.getQueueLength(),
    maxQueue: pdfService.getMaxQueue(),
  }),
  getSessionStats: () => ({
    inMemorySessions: SESSIONS.size,
    onlineUsers: ONLINE_USERS.size,
    activeLoginLockouts: LOGIN_FAILS.size,
    aiRateLimits: aiRoutes.getRateLimitCount(),
  }),
  getSecurityConfigSummary: () => ({
    allowedOriginsCount: ALLOWED_ORIGINS.length,
    trustProxy: process.env.TRUST_PROXY === '1',
  }),
  listActiveSessions: async (req) => {
    const authHeader = String(req.headers.authorization || '')
    const currentToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    const currentHash = currentToken ? hashToken(currentToken) : ''
    const now = Date.now()
    if (dbPool) {
      try {
        const { rows } = await dbPool.query(
          `select token_hash, username, role, client_type, created_at, expires_at
             from sessions
            where expires_at > now()
            order by created_at desc
            limit 100`
        )
        return {
          source: 'postgres',
          items: rows.map((r) => ({
            sessionRef: String(r.token_hash || '').slice(0, 12),
            username: r.username,
            role: r.role,
            clientType: ['mobile', 'field'].includes(r.client_type) ? r.client_type : 'web',
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
            expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : '',
            isCurrentSession: Boolean(currentHash && r.token_hash === currentHash),
          })),
        }
      } catch {
        // fallback ke memori
      }
    }
    const items = []
    for (const [tokenHash, sess] of SESSIONS.entries()) {
      if (sess.expiresAt <= now) continue
      items.push({
        sessionRef: String(tokenHash).slice(0, 12),
        username: sess.username,
        role: sess.role,
        clientType: ['mobile', 'field'].includes(sess.clientType) ? sess.clientType : 'web',
        createdAt: '',
        expiresAt: new Date(sess.expiresAt).toISOString(),
        isCurrentSession: Boolean(currentHash && tokenHash === currentHash),
      })
    }
    return { source: 'memory', items }
  },
  revokeSessionByPrefix: async (prefix) => {
    const cleanPrefix = String(prefix || '').trim().toLowerCase()
    if (!SESSION_REF_RE.test(cleanPrefix)) {
      return { revokedCount: 0, targetUsername: '', rejected: true }
    }
    let revokedCount = 0
    let targetUsername = ''
    for (const [tokenHash, sess] of SESSIONS.entries()) {
      if (String(tokenHash).toLowerCase().startsWith(cleanPrefix)) {
        targetUsername = targetUsername || sess.username
        SESSIONS.delete(tokenHash)
        revokedCount += 1
      }
    }
    if (dbPool) {
      try {
        const { rows } = await dbPool.query(
          `delete from sessions where lower(token_hash) like $1 returning username`,
          [`${cleanPrefix}%`]
        )
        if (rows.length > 0) {
          targetUsername = targetUsername || rows[0].username
          revokedCount = Math.max(revokedCount, rows.length)
        }
      } catch {
        // Abaikan jika gagal
      }
    }
    return { revokedCount, targetUsername }
  },
  checkOllamaStatus: () => aiRoutes.checkOllamaStatus(),
})

const aiRoutes = createAiRoutes({
  aiUsageFile: AI_USAGE_FILE,
  ensureDataDir,
  withFileLock,
  writeJsonAtomic,
  normalizeRole,
  normalizeUsername,
  getAllowedPagesForRole,
  getCurrentTemplateTree,
  requireIdentity,
  resolveRequestCompanyContext,
  hasSystemDevAccess,
  readRawBody,
  sendJson,
  getDevConsole: () => devConsole,
})

const masterDataRoutes = createMasterDataRoutes({
  getDbPool: () => dbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
})

const projectsRoutes = createProjectsRoutes({
  getDbPool: () => dbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
})

const employeesRoutes = createEmployeesRoutes({
  getDbPool: () => dbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
})

const employeeDocsRoutes = createEmployeeDocsRoutes({
  getDbPool: () => dbPool,
  getR2Client: () => r2Client,
  getS3: () => S3,
  getR2ObjectBuffer,
  r2BucketName: R2_BUCKET_NAME,
  dataDir: DATA_DIR,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
})

const archiveRoutes = createArchiveRoutes({
  getDbPool: () => dbPool,
  getR2Client: () => r2Client,
  getS3: () => S3,
  getR2ObjectBuffer,
  getPdfEngine: () => pdfService.getEngine(),
  convertDocxBufferToPdfBuffer: pdfService.convertDocxBufferToPdfBuffer,
  getCachedPdfByAlias: pdfService.getCachedPdfByAlias,
  invalidateCacheAlias: pdfService.invalidateCacheAlias,
  r2BucketName: R2_BUCKET_NAME,
  archivePrefix: ARCHIVE_PREFIX,
  dataDir: DATA_DIR,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
})

const templatesRoutes = createTemplatesRoutes({
  getR2Client: () => r2Client,
  getS3: () => S3,
  r2BucketName: R2_BUCKET_NAME,
  r2Prefix: R2_PREFIX,
  ttdPrefix: TTD_PREFIX,
  templatesDir: TEMPLATES_DIR,
  distDir: DIST_DIR,
  requireIdentity,
  requireRole,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  sanitizeTtdNameServer,
  buildTtdKey,
  listTtdItems,
  saveTtdBuffer,
  getTtdBufferByKey,
  sanitizeSegment,
  resolveInsideDir,
  encodeBase64Url,
  decodeBase64Url,
  buildR2Key,
  r2KeyExists,
  getR2ObjectBuffer,
  scanTemplateTree,
  scanTemplateTreeFromR2,
  getCurrentTemplateTree,
  getTemplateFileCached,
  invalidateTemplateCaches,
  streamFileToResponse,
  pdfService,
})

const dashboardModule = createDashboardModule({
  requireIdentity,
  resolveRequestCompanyContext,
  sendJson,
  getDbPool: () => dbPool,
  activityLogsFile: ACTIVITY_LOGS_FILE,
  getStorageModes: () => ({
    templates: r2Client ? 'r2' : 'local',
    pdfEngine: pdfService.getEngine() || 'none',
  }),
})

const authRoutes = createAuthRoutes({
  getDbPool: () => dbPool,
  requireIdentity,
  requireRole,
  requireSystemDevRole,
  resolveIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  getClientIp,
  getBearerToken,
  hashToken,
  sessions: SESSIONS,
  onlineUsers: ONLINE_USERS,
  loginFails: LOGIN_FAILS,
  loginMaxFails: LOGIN_MAX_FAILS,
  loginLockMs: LOGIN_LOCK_MS,
  maxLoginFailEntries: MAX_LOGIN_FAIL_ENTRIES,
  accountsFile: ACCOUNTS_FILE,
  validRoles: VALID_ROLES,
  minPasswordLength: MIN_PASSWORD_LENGTH,
  dummyAccount: DUMMY_ACCOUNT,
  withFileLock,
  writeJsonAtomic,
  loadAccountsFile,
  getAccount,
  listAccounts,
  createAccount,
  hashPassword,
  verifyPassword,
  normalizeUsername,
  createSession,
  createFieldSession,
  setFieldRefreshCookie,
  clearFieldRefreshCookie,
  destroySession,
  revokeAllUserSessions,
  getRoleAuthPolicy,
  getUser2faRecord,
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  verifyAndConsumeTotpCode,
  isTrustedDeviceForUser,
  registerTrustedDevice,
  parseDeviceLabel,
  listActiveCompanies,
})

const fieldRoutes = createFieldRoutes({
  getDbPool: () => dbPool,
  getR2Client: () => r2Client,
  r2BucketName: R2_BUCKET_NAME,
  getS3Commands: () => S3,
  localFieldMediaDir: path.join(DATA_DIR, 'field-media'),
  allowedOrigins: ALLOWED_ORIGINS,
  requireIdentity,
  resolveIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  rotateFieldRefreshSession,
  destroyFieldSessionByRefreshToken,
  setFieldRefreshCookie,
  clearFieldRefreshCookie,
  destroySession,
})

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res)

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = parsedUrl.pathname
  const reqStartMs = Date.now()
  if (pathname.startsWith('/api/')) {
    res.on('finish', () => {
      devConsole.telemetry.recordHttpRequest({
        method: req.method,
        pathname,
        statusCode: res.statusCode,
        durationMs: Date.now() - reqStartMs,
        ip: getClientIp(req),
      })
    })
  }

  // Selama layanan belum siap (atau gagal start), jawab dengan status 503.
  // /api/health wajib 503 saat "starting" maupun "failed" agar Render tidak menganggap container rusak sebagai healthy.
  if (bootState !== 'ready') {
    const detail = bootState === 'failed' ? (process.env.HIDE_BOOT_ERROR === '1' ? 'Lihat log server.' : bootError) : ''
    if (pathname === '/api/health') {
      sendJson(res, 503, {
        ok: false,
        service: 'sidandi-preview-server',
        boot: bootState,
        ...(detail ? { error: detail } : {}),
      })
      return
    }
    if (pathname.startsWith('/api/')) {
      sendJson(res, 503, {
        error: bootState === 'failed' ? `Server gagal start: ${detail}` : 'Server sedang menyiapkan layanan. Coba lagi sebentar.',
      })
      return
    }
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '10' })
    res.end(
      bootState === 'failed'
        ? `SiDANDI gagal start.\n\n${detail}\n\nPeriksa environment variable di Render, lalu deploy ulang.`
        : 'SiDANDI sedang menyiapkan layanan. Muat ulang beberapa saat lagi.'
    )
    return
  }

  if (req.method === 'POST' && pathname.startsWith('/api/templates/')) {
    res.on('finish', invalidateTemplateCaches)
  }

  try {
    if (pathname.startsWith('/api/dev/')) {
      if (await devConsole.handle(req, res, pathname, parsedUrl)) return
    }

    // Maintenance Mode Gate (Fase 5): blokir API operasional non-DEV dengan HTTP 503,
    // namun tetap izinkan /api/health, /api/auth/login, /api/auth/logout, dan role DEV.
    const maintState = devConsole.operations.getMaintenanceState()
    if (
      maintState.enabled &&
      pathname.startsWith('/api/') &&
      pathname !== '/api/health' &&
      pathname !== '/api/auth/login' &&
      pathname !== '/api/auth/logout'
    ) {
      const maintIdentity = await resolveIdentity(req).catch(() => null)
      if (!maintIdentity || String(maintIdentity.role || '').toLowerCase() !== 'dev') {
        sendJson(res, 503, {
          error: maintState.message,
          maintenance: true,
        })
        return
      }
    }

    if (pathname.startsWith('/api/v1/field/')) {
      if (await fieldRoutes.handle(req, res, pathname, parsedUrl)) return
    }

    if (pathname === '/api/dashboard/summary') {
      if (await dashboardModule.handle(req, res, pathname)) return
    }

    if (pathname.startsWith('/api/ttd/')) {
      if (await templatesRoutes.handle(req, res, pathname, parsedUrl)) return
    }

    if (pathname === '/api/employees' || pathname.startsWith('/api/employees/')) {
      await employeesRoutes.handle(req, res, pathname, parsedUrl)
      return
    }

    if (pathname === '/api/employee-docs' || pathname.startsWith('/api/employee-docs/')) {
      await employeeDocsRoutes.handle(req, res, pathname, parsedUrl)
      return
    }

    if (pathname === '/api/projects' || pathname.startsWith('/api/projects/')) {
      await projectsRoutes.handle(req, res, pathname)
      return
    }

    if (pathname === '/api/master-jabatan' || pathname.startsWith('/api/master-jabatan/')) {
      await masterDataRoutes.handleMasterJabatan(req, res, pathname)
      return
    }

    if (pathname === '/api/master-perusahaan' || pathname.startsWith('/api/master-perusahaan/')) {
      await masterDataRoutes.handleMasterPerusahaan(req, res, pathname)
      return
    }

    if (pathname === '/api/timesheets') {
      await masterDataRoutes.handleTimesheets(req, res, pathname, parsedUrl)
      return
    }

    if (pathname === '/api/archive' || pathname.startsWith('/api/archive/')) {
      await archiveRoutes.handle(req, res, pathname, parsedUrl)
      return
    }

    if (await authRoutes.handle(req, res, pathname)) return

    if (req.method === 'GET' && pathname === '/api/diag') {
      if (!(await requireSystemDevRole(req, res, 'Hanya DEV yang dapat melihat diagnosa server.'))) return
      const mb = (n) => Math.round(n / 1024 / 1024)
      const mem = process.memoryUsage()
      const out = {
        ok: true,
        node: process.version,
        platform: process.platform,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: { rss: mb(mem.rss), heapUsed: mb(mem.heapUsed) },
        pdf: { engine: pdfService.getEngine() || 'none', version: pdfService.getVersion(), queue: pdfService.getQueueLength() },
        storage: dbPool ? 'postgres' : 'file',
        templates: r2Client ? 'r2' : 'local',
        ttd: r2Client ? 'r2' : 'local',
      }
      if (dbPool) {
        out.db = await dbPool.query('select 1').then(() => ({ ok: true })).catch(() => ({ ok: false, code: 'DB_UNAVAILABLE' }))
      }
      if (r2Client) {
        out.r2 = await r2Client
          .send(new S3.ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: R2_PREFIX, MaxKeys: 1 }))
          .then((r) => ({ ok: true, hasTemplates: (r.KeyCount || 0) > 0 }))
          .catch(() => ({ ok: false, code: 'R2_UNAVAILABLE' }))
      }
      out.templateTree = await getCurrentTemplateTree()
        .then((t) => ({ ok: true, jenis: Object.keys(t).length, files: Object.values(t).flatMap((f) => Object.values(f)).reduce((n, items) => n + items.length, 0) }))
        .catch(() => ({ ok: false, code: 'TEMPLATE_TREE_UNAVAILABLE' }))
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'sidandi-preview-server',
        storage: dbPool ? 'postgres' : 'file',
        templates: r2Client ? 'r2' : 'local',
        ttd: r2Client ? 'r2' : 'local',
        pdf: pdfService.getEngine() || 'none',
      })
      return
    }

    if (pathname.startsWith('/api/ai/')) {
      if (await aiRoutes.handle(req, res, pathname, parsedUrl)) return
    }

    if (req.method === 'POST' && pathname === '/api/activity-logs/clear') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      await appendServerActivityLog({
        id: `LOG-CLEAR-BLOCKED-${Date.now()}`,
        actor: identity.username,
        role: identity.role,
        companyId: 'system',
        category: 'sistem',
        action: 'Percobaan Hapus Log Ditolak',
        detail: 'Penghapusan massal log aktivitas dinonaktifkan demi integritas audit trail.',
      }).catch(() => {})
      sendJson(res, 403, {
        error:
          'Penghapusan massal log aktivitas dinonaktifkan demi integritas audit trail. Gunakan kebijakan retensi resmi.',
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/activity-logs') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const companyCtx = await resolveRequestCompanyContext(req, identity)
      if (companyCtx.invalidRequestedCompany) {
        sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
        return
      }
      const rawLimit = Number(parsedUrl.searchParams.get('limit') || 150)
      const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 150
      const activeCid = companyCtx.activeCompanyId || ''

      if (dbPool) {
        let rows = []
        if (activeCid) {
          const result = await dbPool.query(
            `select client_id, created_at, actor, role, category, action, detail, company_id
               from activity_logs
              where company_id = $1
              order by created_at desc
              limit $2`,
            [activeCid, limit]
          )
          rows = result.rows
        } else if (identity.role === 'dev') {
          const result = await dbPool.query(
            `select client_id, created_at, actor, role, category, action, detail, company_id
               from activity_logs
              where company_id = 'system'
              order by created_at desc
              limit $1`,
            [limit]
          )
          rows = result.rows
        }
        const items = rows.map((r, idx) => {
          const dt = r.created_at ? new Date(r.created_at) : new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const formatted = Number.isNaN(dt.getTime())
            ? String(r.created_at || '')
            : `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
          return {
            id: r.client_id || `LOG-DB-${idx}`,
            timestamp: formatted,
            actor: String(r.actor || ''),
            role: String(r.role || 'user'),
            companyId: String(r.company_id || activeCid || 'system'),
            category: String(r.category || 'sistem'),
            action: String(r.action || ''),
            detail: String(r.detail || ''),
          }
        })
        sendJson(res, 200, { ok: true, items, activeCompanyId: activeCid })
        return
      }

      let fileList = []
      try {
        const raw = await fsp.readFile(ACTIVITY_LOGS_FILE, 'utf8')
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) fileList = parsed
      } catch {
        fileList = []
      }
      const filtered = fileList
        .filter((it) => {
          const cid = String(it?.companyId || '').toLowerCase()
          if (activeCid) return cid === activeCid.toLowerCase()
          return identity.role === 'dev' ? cid === 'system' : false
        })
        .slice(0, limit)
      sendJson(res, 200, { ok: true, items: filtered, activeCompanyId: activeCid })
      return
    }

    if (req.method === 'POST' && pathname === '/api/activity-logs') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const companyCtx = await resolveRequestCompanyContext(req, identity)
      if (companyCtx.invalidRequestedCompany) {
        sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
        return
      }
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const safePayload = sanitizeActivityLogPayload(body)
      await appendServerActivityLog({
        ...safePayload,
        actor: identity.username,
        role: companyCtx.activeCompanyId ? companyCtx.effectiveRole : identity.role,
        companyId: companyCtx.activeCompanyId || 'system',
      })
      sendJson(res, 200, { ok: true, id: safePayload.id || null })
      return
    }

    if (req.method === 'POST' && pathname === '/api/users/heartbeat') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = identity.username
      const role = identity.role
      const page = String(body.page || 'dokumen').trim().slice(0, 40)
      const ip = getClientIp(req)

      const key = `${username}@${ip || 'local'}`
      const prev = ONLINE_USERS.get(key)
      const now = Date.now()

      if (!ONLINE_USERS.has(key) && ONLINE_USERS.size >= MAX_ONLINE_USERS) {
        for (const [entryKey, entry] of ONLINE_USERS.entries()) {
          if (now - entry.lastSeen > ONLINE_TIMEOUT_MS) {
            ONLINE_USERS.delete(entryKey)
          }
        }
        if (ONLINE_USERS.size >= MAX_ONLINE_USERS) {
          const oldestKey = ONLINE_USERS.keys().next().value
          if (oldestKey !== undefined) ONLINE_USERS.delete(oldestKey)
        }
      }

      ONLINE_USERS.set(key, {
        username,
        role,
        ip,
        page,
        loginAt: prev?.loginAt || now,
        lastSeen: now,
      })

      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'POST' && pathname === '/api/users/offline') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const username = identity.username
      const ip = getClientIp(req)

      if (username) {
        for (const [key, entry] of ONLINE_USERS.entries()) {
          if (entry.username === username && (!ip || entry.ip === ip)) {
            ONLINE_USERS.delete(key)
          }
        }
      }

      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'GET' && pathname === '/api/users/online') {
      const actor = await requireTenantRole(
        req,
        res,
        ['dev', 'admin'],
        'Forbidden: hanya DEV atau Admin yang diizinkan memantau daftar user online.'
      )
      if (!actor) return

      const activeSessions = cleanupAndGetOnlineUsers()
      const onlineByUsername = new Map()
      for (const s of activeSessions) {
        const key = String(s.username || '').toLowerCase()
        const existing = onlineByUsername.get(key)
        if (!existing || (s.lastSeen || 0) > (existing.lastSeen || 0)) {
          onlineByUsername.set(key, s)
        }
      }

      const tenantAccounts = []
      if (dbPool) {
        try {
          const { rows } = await dbPool.query(
            `select a.username, a.nama_lengkap, ac.role as company_role
               from accounts a
               join account_companies ac on lower(ac.username) = lower(a.username)
              where ac.company_id = $1
                and ac.provenance_status = 'verified_explicit'
              order by a.username asc`,
            [actor.companyId]
          )
          for (const r of rows) {
            tenantAccounts.push({
              id: `ACC-${r.username}`,
              username: r.username,
              namaLengkap: r.nama_lengkap || '',
              role: r.company_role,
            })
          }
        } catch (err) {
          dbWarn('muat user online tenant', err)
          throw new ServiceUnavailableError('Layanan daftar pengguna online sedang tidak tersedia.')
        }
      } else {
        const allAccounts = await listAccounts().catch(() => [])
        for (const acc of allAccounts) {
          const accMemberships = await getUserCompanyMemberships(acc.username, acc.role)
          const match = accMemberships.find((m) => m.companyId === actor.companyId)
          if (!match) continue
          tenantAccounts.push({
            id: acc.id || `ACC-${acc.username}`,
            username: acc.username,
            namaLengkap: acc.namaLengkap || '',
            role: match.effectiveRole,
          })
        }
      }

      const users = tenantAccounts
        .map((acc) => {
          const key = String(acc.username || '').toLowerCase()
          const live = onlineByUsername.get(key)
          return {
            id: acc.id,
            username: acc.username,
            namaLengkap: acc.namaLengkap || '',
            role: acc.role,
            online: Boolean(live),
            page: live ? live.page || 'dokumen' : '',
            loginAt: live ? live.loginAt : null,
            lastSeen: live ? live.lastSeen : null,
          }
        })
        .sort((a, b) => {
          if (a.online !== b.online) return a.online ? -1 : 1
          if (a.online && b.online) return (b.lastSeen || 0) - (a.lastSeen || 0)
          return String(a.username || '').localeCompare(String(b.username || ''), 'id')
        })

      const onlineCount = users.filter((u) => u.online).length
      sendJson(res, 200, { ok: true, companyId: actor.companyId, count: onlineCount, totalCount: users.length, users })
      return
    }

    if (await templatesRoutes.handle(req, res, pathname, parsedUrl)) return

    const isReservedBackendPath =
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/templates' ||
      pathname.startsWith('/templates/')

    const rawReqPath = String(req.url || '/').split('?')[0]
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      rawReqPath.startsWith('/field/') &&
      /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)|\\|%5c/i.test(rawReqPath)
    ) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end('Path Field tidak valid.')
      return
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/field') {
      res.writeHead(302, {
        Location: `/field/${parsedUrl.search || ''}`,
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/field/')) {
      await serveFieldStatic(req, res, pathname)
      return
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && !isReservedBackendPath) {
      if (await serveStatic(req, res, pathname)) return
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Halaman tidak ditemukan. Jalankan "npm run build" agar frontend tersedia di folder dist/.')
      return
    }
    sendJson(res, 404, { error: 'Endpoint tidak ditemukan' })
  } catch (err) {
    devConsole.telemetry.recordError('http-server', err, pathname)
    console.error('[preview-server error]:', err)
    if (res.headersSent) {
      try {
        res.end()
      } catch {
        // Abaikan jika socket sudah tertutup
      }
      return
    }
    const errCode = String(err?.code || '')
    const errMsg = String(err?.message || '')
    const isTransientDb =
      ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', '57P01', '08006', '08001'].includes(errCode) ||
      /Connection terminated|timeout exceeded|Client has encountered a connection error/i.test(errMsg)

    if (err instanceof SyntaxError) {
      sendJson(res, 400, { error: 'Body permintaan bukan JSON yang valid.' })
    } else if (err instanceof Error && errMsg.includes('Ukuran payload')) {
      sendJson(res, 413, { error: errMsg })
    } else if (err?.statusCode === 503 || errCode === 'SERVICE_UNAVAILABLE') {
      sendJson(res, 503, { error: 'Layanan sementara tidak tersedia. Silakan coba lagi nanti.', code: 'SERVICE_UNAVAILABLE' })
    } else if (isTransientDb) {
      sendJson(res, 503, { error: 'Koneksi database sedang terganggu sementara. Silakan coba lagi.' })
    } else {
      sendJson(res, 500, { error: 'Terjadi kesalahan internal server' })
    }
  }
})

let shutdownPromise = null

function shutdown(signal, exitCode = 0) {
  if (shutdownPromise) return shutdownPromise
  console.log(`[${signal}] Menghentikan server...`)
  shutdownPromise = new Promise((resolve) => {
    const finish = () => {
      Promise.resolve(dbPool ? dbPool.end() : null)
        .catch(() => {})
        .finally(() => {
          resolve()
          process.exit(exitCode)
        })
    }
    if (server.listening) {
      server.close(finish)
    } else {
      finish()
    }
  })
  setTimeout(() => process.exit(exitCode || 1), 10_000).unref()
  return shutdownPromise
}
function isDirectMainExecution() {
  if (!process.argv[1]) return false
  return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
}

if (isDirectMainExecution()) {
  process.on('SIGINT', () => {
    void shutdown('SIGINT', 0)
  })
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM', 0)
  })
  process.on('unhandledRejection', (reason) => console.error('[UNHANDLED]', reason))
  process.on('uncaughtException', (err) => console.error('[UNCAUGHT]', err))
}

async function boot() {
  server.listen(PORT, HOST, () => {
    console.log(`SiDANDI Preview Server mendengarkan di http://${HOST}:${PORT} (menyiapkan layanan...)`)
  })

  try {
    await ensureTemplatesDir()
    await ensureDataDir()
    await fsp.mkdir(LOCAL_TTD_DIR, { recursive: true })
    await initDatabase()
    if (shouldFailBootWithoutEncryptionKey(Boolean(dbPool), process.env)) {
      throw new Error(
        'ENCRYPTION_KEY_REQUIRED: SIDANDI_ENCRYPTION_KEY wajib diatur pada lingkungan non-development saat PostgreSQL aktif.'
      )
    }
    if (
      dbPool &&
      !String(process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY || '').trim()
    ) {
      console.warn(
        '[SECURITY] SIDANDI_ENCRYPTION_KEY belum diatur: totp_secret belum dienkripsi at-rest. Set SIDANDI_ENCRYPTION_KEY sebelum pilot/produksi.'
      )
    }
    await initR2Storage()
    if (process.env.SIDANDI_SKIP_PDF_DETECT !== '1') {
      await pdfService.detect()
    }
    console.log(
      pdfService.getEngine()
        ? `[PDF] Mesin konversi: ${pdfService.getVersion()}`
        : '[PDF] Tidak ada Microsoft Word/LibreOffice: preview PDF di server dinonaktifkan (pratinjau memakai tampilan DOCX).'
    )
    await seedR2FromLocalDir(TEMPLATES_DIR)
    // Urutan migrasi cold-boot: buat tabel inti + akun awal terlebih dahulu, lalu tabel relasional (arsip, 2FA, multi-company)
    await ensureAccountsTable()
    await ensureSessionsTable()
    await ensureActivityLogsTable()
    await ensureEmployeesTable()
    await ensureProjectsTable()
    await ensureBiometricFaceTable()
    await ensureCvDraftsTable()
    await ensureDefaultAccounts()
    await archiveRoutes.ensureTables()
    await masterDataRoutes.ensureTables()
    await ensureAuthSecurityTables()
    await ensureMultiCompanyTables()
    await devConsole.ensureTables()
    await loadSessionsFromDb()
    await devConsole.recordBootDeployment('ready')
    bootState = 'ready'
    console.log('[BOOT] Server siap.')
    if (process.env.SIDANDI_SKIP_PDF_DETECT !== '1' && process.env.SIDANDI_SKIP_PDF_WARMUP !== '1') {
      void pdfService.warmup()
    }
  } catch (err) {
    bootState = 'failed'
    bootError = describeBootError(err)
    console.error('[BOOT] Server gagal start:', bootError)
    // Tutup listener & pool secara bersih lalu keluar dengan exit code non-zero
    // agar orchestrator (Render/Docker) membatalkan deploy yang gagal.
    await shutdown('BOOT_FAILED', 1)
  }
}

if (isDirectMainExecution()) {
  boot().catch((err) => {
    console.error('[BOOT] Server gagal start:', describeBootError(err))
    process.exit(1)
  })
}
