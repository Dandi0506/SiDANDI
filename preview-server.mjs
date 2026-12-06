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
import { pathToFileURL } from 'node:url'
import {
  encryptSecretAtRest,
  decryptSecretAtRest,
  isEncryptedSecret,
  computeEffectiveCompanyRole,
  selectActiveCompanyMembership,
  canAccessArchiveDocument,
  canMutateCompanyProject,
  canMutateCompanyEmployee,
  canResolveKsoLoanAction,
  isValidScopedR2Key,
} from './server/security.mjs'
import { createDevConsole } from './server/dev/index.mjs'
import { getAvailableModelsForProvider, resolveAiProviderConfig, runUniversalAiCompletion } from './server/dev/aiLab.mjs'
import { createDashboardModule } from './server/dashboard.mjs'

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

const OLLAMA_BASE_URL = String(
  process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434'
)
  .trim()
  .replace(/\/+$/, '')
// Default untuk GPU 8 GB (mis. RX 580 via Vulkan): model 7B Q4 (~4,7 GB) + konteks 4096 muat di VRAM.
const OLLAMA_MODEL = String(process.env.OLLAMA_MODEL || 'qwen2.5:7b-instruct').trim()
const OLLAMA_AUTH_TOKEN = String(process.env.OLLAMA_AUTH_TOKEN || '').trim()

function getOllamaHeaders(extra = {}) {
  return {
    ...extra,
    ...(OLLAMA_AUTH_TOKEN ? { Authorization: `Bearer ${OLLAMA_AUTH_TOKEN}` } : {}),
  }
}

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const OLLAMA_NUM_CTX = envInt('OLLAMA_NUM_CTX', 4096, 1024, 32768)
const OLLAMA_NUM_PREDICT = envInt('OLLAMA_NUM_PREDICT', 700, 100, 4096)
const OLLAMA_KEEP_ALIVE = String(process.env.OLLAMA_KEEP_ALIVE || '30m').trim()
// Batasi data konteks agar prompt tidak membengkak (prefill di GPU kelas Polaris cukup lambat)
const AI_MAX_PROMPT_EMPLOYEES = envInt('AI_MAX_PROMPT_EMPLOYEES', 12, 1, 60)
const AI_MAX_PROMPT_PROJECTS = envInt('AI_MAX_PROMPT_PROJECTS', 5, 1, 20)
const AI_MAX_QUEUE = 3 // permintaan yang boleh menunggu; selebihnya ditolak 429
const AI_MIN_INTERVAL_MS = 1500 // jeda minimum antar permintaan per pengguna
const AI_LAST_REQUEST_AT = new Map()
let aiRunning = 0
const aiWaiters = []

function acquireAiSlot() {
  if (aiRunning < 1) {
    aiRunning += 1
    return Promise.resolve(true)
  }
  if (aiWaiters.length >= AI_MAX_QUEUE) return Promise.resolve(false)
  return new Promise((resolve) => aiWaiters.push(() => resolve(true)))
}

function releaseAiSlot() {
  const next = aiWaiters.shift()
  if (next) next()
  else aiRunning -= 1
}

const ONLINE_USERS = new Map()
const ONLINE_TIMEOUT_MS = 45 * 1000

const HAS_DOC_INTENT_REGEX =
  /\b(buatkan|siapkan|bikin|susun|generate|isi)\s+(dokumen|referensi|template|surat|skk)\b|\b(dokumen|referensi|skk|template)\b/i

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
    await dbPool.query(`
      create table if not exists companies (
        id         text primary key,
        code       text not null,
        name       text not null,
        is_active  boolean not null default true,
        created_at timestamptz not null default now()
      );
      insert into companies (id, code, name, is_active)
      values
        ('nkp', 'NKP', 'PT Nusa Karya Pembangunan', true),
        ('phl', 'PHL', 'PT Putra Hegar Lugina', true)
      on conflict (id) do nothing;

      create table if not exists account_companies (
        username   text not null references accounts (username) on delete cascade,
        company_id text not null references companies (id) on delete cascade,
        role       text not null check (role in ('dev', 'admin', 'user')),
        created_at timestamptz not null default now(),
        primary key (username, company_id)
      );
      create index if not exists account_companies_company_idx on account_companies (company_id);

      insert into account_companies (username, company_id, role)
      select a.username, c.id, a.role
        from accounts a
       cross join companies c
      on conflict (username, company_id) do nothing;

      alter table if exists employees
        add column if not exists home_company_id text,
        add column if not exists pool_scope text not null default 'shared',
        add column if not exists mobilization_status text not null default 'tersedia';

      alter table if exists projects
        add column if not exists company_id text not null default 'shared';

      alter table if exists archive_documents
        add column if not exists company_id text not null default 'nkp';

      alter table if exists activity_logs
        add column if not exists company_id text not null default 'nkp';

      create table if not exists role_elevation_requests (
        id                text primary key,
        username          text not null references accounts (username) on delete cascade,
        company_id        text not null references companies (id) on delete cascade,
        requested_minutes integer not null check (requested_minutes >= 1 and requested_minutes <= 1440),
        approved_minutes  integer check (approved_minutes is null or (approved_minutes >= 1 and approved_minutes <= 1440)),
        reason            text not null default '',
        status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'revoked')),
        elevated_until    timestamptz,
        decided_by        text,
        created_at        timestamptz not null default now(),
        resolved_at       timestamptz
      );
      create index if not exists role_elevation_user_idx on role_elevation_requests (username, company_id, status);
      create index if not exists role_elevation_created_idx on role_elevation_requests (created_at desc);

      create table if not exists employee_loans (
        id                  text primary key,
        employee_id         integer not null references employees (id) on delete cascade,
        owner_company_id    text not null references companies (id) on delete cascade,
        borrower_company_id text not null references companies (id) on delete cascade,
        project_name        text not null,
        start_date          text not null default '',
        end_date            text not null default '',
        approval_mode       text not null default 'request' check (approval_mode in ('request', 'direct')),
        direct_note         text not null default '',
        status              text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'returned')),
        requested_by        text not null,
        approved_by         text,
        created_at          timestamptz not null default now(),
        resolved_at         timestamptz
      );
      create index if not exists employee_loans_emp_idx on employee_loans (employee_id, status);
      create index if not exists employee_loans_borrower_idx on employee_loans (borrower_company_id, status);

      alter table companies               enable row level security;
      alter table account_companies       enable row level security;
      alter table role_elevation_requests enable row level security;
      alter table employee_loans          enable row level security;
    `)
  } catch (err) {
    console.warn('[DB] Gagal inisialisasi tabel multi-company:', err?.message || err)
  }
}

const DEFAULT_COMPANIES = [
  { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
  { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
]

async function listActiveCompanies() {
  if (!dbPool) return DEFAULT_COMPANIES
  try {
    const { rows } = await dbPool.query(
      'select id, code, name from companies where is_active = true order by case when id = \'nkp\' then 0 else 1 end, name asc'
    )
    return rows.length > 0 ? rows : DEFAULT_COMPANIES
  } catch {
    return DEFAULT_COMPANIES
  }
}

async function getUserCompanyMemberships(username, globalRole) {
  const companies = await listActiveCompanies()
  const isDev = globalRole === 'dev'
  if (!dbPool) {
    return companies.map((c) => ({
      companyId: c.id,
      code: c.code,
      name: c.name,
      baseRole: globalRole,
      effectiveRole: globalRole,
      elevatedUntil: null,
    }))
  }

  let rows = []
  try {
    const res = await dbPool.query(
      `select ac.company_id, ac.role, c.code, c.name
         from account_companies ac
         join companies c on c.id = ac.company_id and c.is_active = true
        where lower(ac.username) = lower($1)
        order by case when c.id = 'nkp' then 0 else 1 end, c.name asc`,
      [username]
    )
    rows = res.rows
  } catch {
    rows = []
  }

  // Fallback tahap development: jika belum ada entri di account_companies, beri akses ke semua perusahaan aktif
  if (rows.length === 0) {
    rows = companies.map((c) => ({
      company_id: c.id,
      role: globalRole,
      code: c.code,
      name: c.name,
    }))
  } else if (isDev) {
    const existingIds = new Set(rows.map((r) => r.company_id))
    for (const c of companies) {
      if (!existingIds.has(c.id)) {
        rows.push({ company_id: c.id, role: 'dev', code: c.code, name: c.name })
      }
    }
  }

  // Cek sesi Admin Sementara (JIT Elevation) yang sedang aktif
  const activeElevations = new Map()
  try {
    const { rows: elRows } = await dbPool.query(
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
  const active =
    selectActiveCompanyMembership(memberships, rawHeader) || {
      companyId: 'nkp',
      code: 'NKP',
      name: 'PT Nusa Karya Pembangunan',
      baseRole: identity.role,
      effectiveRole: identity.role,
      elevatedUntil: null,
    }
  return {
    activeCompanyId: active.companyId,
    activeCompanyCode: active.code,
    activeCompanyName: active.name,
    baseRole: active.baseRole,
    effectiveRole: active.effectiveRole,
    elevatedUntil: active.elevatedUntil,
    accessibleCompanyIds: memberships.map((m) => m.companyId),
    memberships,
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
        username    text primary key references accounts (username) on delete cascade,
        totp_secret text not null,
        enabled     boolean not null default false,
        enabled_at  timestamptz,
        updated_at  timestamptz not null default now()
      );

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

function verifyTotpCode(secretBase32, inputCode, windowSteps = 1) {
  const cleanCode = String(inputCode || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(cleanCode) || !secretBase32) return false
  const step = Math.floor(Date.now() / 30000)
  const inputBuf = Buffer.from(cleanCode)
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = Buffer.from(generateTotpCodeForCounter(secretBase32, step + delta))
    if (crypto.timingSafeEqual(inputBuf, expected)) return true
  }
  return false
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

async function ensureMasterJabatanTable() {
  if (!dbPool) return
  try {
    await dbPool.query(`
      create table if not exists master_jabatan (
        id                    serial primary key,
        company_id            text not null default 'nkp',
        nama                  text not null,
        uraian_tugas_template text not null default '',
        created_by            text not null default 'system',
        created_at            timestamptz not null default now(),
        updated_at            timestamptz not null default now()
      );
      create unique index if not exists master_jabatan_company_nama_uidx
        on master_jabatan (company_id, lower(nama));
      create index if not exists master_jabatan_company_idx
        on master_jabatan (company_id, nama);
      alter table master_jabatan enable row level security;

      create table if not exists master_perusahaan (
        id         serial primary key,
        company_id text not null default 'nkp',
        nama       text not null,
        created_by text not null default 'system',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create unique index if not exists master_perusahaan_company_nama_uidx
        on master_perusahaan (company_id, lower(nama));
      create index if not exists master_perusahaan_company_idx
        on master_perusahaan (company_id, nama);
      alter table master_perusahaan enable row level security;

      create table if not exists user_timesheets (
        id         serial primary key,
        company_id text not null default 'nkp',
        username   text not null,
        week_key   text not null default 'default',
        rows_json  jsonb not null default '[]'::jsonb,
        updated_at timestamptz not null default now()
      );
      create unique index if not exists user_timesheets_scope_uidx
        on user_timesheets (company_id, lower(username), week_key);
      alter table user_timesheets enable row level security;
    `)
  } catch (err) {
    console.warn('[DB] Gagal inisialisasi tabel master_jabatan/perusahaan/timesheet:', err?.message || err)
  }
}

async function ensureArchiveTables() {
  if (!dbPool) return
  try {
    await dbPool.query(`
      create table if not exists archive_documents (
        id              text primary key,
        title           text not null,
        doc_type        text not null default 'Umum',
        file_name       text not null,
        r2_key          text not null,
        author_username text not null,
        author_name     text not null,
        author_role     text not null,
        file_size       integer not null default 0,
        created_at      timestamptz not null default now(),
        updated_at      timestamptz not null default now()
      );
      create index if not exists archive_documents_created_idx on archive_documents (created_at desc);
      create index if not exists archive_documents_author_idx  on archive_documents (author_username);
      create table if not exists archive_requests (
        id                 text primary key,
        document_id        text not null references archive_documents (id) on delete cascade,
        requester_username text not null,
        requester_name     text not null,
        requester_role     text not null,
        note               text not null default '',
        status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
        created_at         timestamptz not null default now(),
        resolved_at        timestamptz
      );
      create index if not exists archive_requests_doc_idx on archive_requests (document_id, created_at desc);
      create index if not exists archive_requests_req_idx on archive_requests (requester_username);
      alter table archive_documents enable row level security;
      alter table archive_requests  enable row level security;
    `)
  } catch (err) {
    console.warn('[DB] Gagal inisialisasi tabel arsip:', err?.message || err)
  }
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
    if (!fileName.toLowerCase().endsWith('.docx')) continue

    tree[jenis][folder].push({
      name: fileName.replace(/\.docx$/i, ''),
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
      expires_at timestamptz not null
    );
    alter table sessions add column if not exists client_type varchar(16) not null default 'web';
    create index if not exists idx_sessions_expires_at on sessions (expires_at);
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
      'select username, role, nama_lengkap, created_at, created_by from accounts order by created_at desc'
    )
    return rows.map((r) => ({
      id: `ACC-${r.username}`,
      username: r.username,
      role: r.role,
      namaLengkap: r.nama_lengkap || '',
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
  for (const role of VALID_ROLES) {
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

async function persistSession(tokenHash, sess) {
  if (!dbPool) return
  try {
    const clientType = sess.clientType === 'mobile' ? 'mobile' : 'web'
    await dbPool.query(
      `insert into sessions (token_hash, username, role, client_type, expires_at)
       values ($1, $2, $3, $4, $5)
       on conflict (token_hash) do update set expires_at = excluded.expires_at, client_type = excluded.client_type`,
      [tokenHash, sess.username, sess.role, clientType, new Date(sess.expiresAt).toISOString()]
    )
  } catch (err) {
    dbWarn('simpan sesi', err)
  }
}

async function loadSessionsFromDb() {
  if (!dbPool) return
  const { rows } = await dbPool.query(
    `select s.token_hash, s.username, s.role, coalesce(s.client_type, 'web') as client_type, s.expires_at, a.nama_lengkap
       from sessions s join accounts a on a.username = s.username
      where s.expires_at > now()`
  )
  for (const r of rows) {
    SESSIONS.set(r.token_hash, {
      username: r.username,
      role: r.role,
      clientType: r.client_type === 'mobile' ? 'mobile' : 'web',
      namaLengkap: r.nama_lengkap || '',
      expiresAt: new Date(r.expires_at).getTime(),
      persistedAt: Date.now(),
    })
  }
  console.log(`[DB] ${rows.length} sesi aktif dimuat.`)
}

async function revokeAllUserSessions(username, clientType = null) {
  const lower = String(username || '').toLowerCase()
  if (!lower) return
  const targetType = clientType === 'mobile' || clientType === 'web' ? clientType : null
  for (const [k, s] of SESSIONS.entries()) {
    if (String(s.username || '').toLowerCase() !== lower) continue
    if (targetType && (s.clientType || 'web') !== targetType) continue
    SESSIONS.delete(k)
  }
  if (dbPool) {
    if (targetType) {
      await dbPool
        .query("delete from sessions where lower(username) = lower($1) and coalesce(client_type, 'web') = $2", [
          username,
          targetType,
        ])
        .catch((err) => dbWarn('hapus sesi lama user', err))
    } else {
      await dbPool
        .query('delete from sessions where lower(username) = lower($1)', [username])
        .catch((err) => dbWarn('hapus sesi lama user', err))
    }
  }
}

async function createSession(username, account, clientType = 'web') {
  const safeClientType = clientType === 'mobile' ? 'mobile' : 'web'
  // Pisah slot sesi: maksimal 1 sesi web + 1 sesi mobile per akun
  await revokeAllUserSessions(username, safeClientType)
  const token = 'sd_' + crypto.randomBytes(32).toString('base64url')
  const sess = {
    username,
    role: account.role,
    clientType: safeClientType,
    namaLengkap: account.namaLengkap || '',
    expiresAt: Date.now() + SESSION_TTL_MS,
    persistedAt: Date.now(),
    verifiedAt: Date.now(),
  }
  const key = hashToken(token)
  SESSIONS.set(key, sess)
  await persistSession(key, sess)
  return token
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

async function resolveIdentity(req) {
  const token = getBearerToken(req)
  if (!token) return null
  const key = hashToken(token)
  const now = Date.now()
  let sess = SESSIONS.get(key)
  const needsDbCheck = dbPool && (!sess || now - (sess.verifiedAt || 0) > SESSION_REVALIDATE_MS)
  if (needsDbCheck) {
    try {
      const { rows } = await dbPool.query(
        `select s.username, s.role, s.expires_at, a.nama_lengkap
           from sessions s join accounts a on a.username = s.username
          where s.token_hash = $1 and s.expires_at > now()`,
        [key]
      )
      const r = rows[0]
      if (r) {
        sess = {
          username: r.username,
          role: r.role,
          namaLengkap: r.nama_lengkap || '',
          expiresAt: new Date(r.expires_at).getTime(),
          persistedAt: sess?.persistedAt || now,
          verifiedAt: now,
        }
        SESSIONS.set(key, sess)
      } else {
        SESSIONS.delete(key)
        return null
      }
    } catch (err) {
      dbWarn('muat sesi', err)
    }
  }
  if (!sess) return null
  if (sess.expiresAt <= now) {
    SESSIONS.delete(key)
    return null
  }
  sess.expiresAt = now + SESSION_TTL_MS
  if (now - sess.persistedAt > SESSION_PERSIST_EVERY_MS) {
    sess.persistedAt = now
    void persistSession(key, sess)
  }
  return { role: sess.role, username: sess.username, token }
}

async function requireIdentity(req, res) {
  const identity = await resolveIdentity(req)
  if (!identity) {
    sendJson(res, 401, { error: 'Sesi tidak valid atau sudah berakhir. Silakan login ulang.' })
    return null
  }
  return identity
}

async function requireRole(req, res, roles, message) {
  const identity = await requireIdentity(req, res)
  if (!identity) return null
  // Hanya global DEV yang dapat langsung lolos tanpa pembatasan role per perusahaan.
  if (identity.role === 'dev' && roles.includes('dev')) return identity
  // Untuk non-DEV, selalu validasi role efektif pada perusahaan aktif (+ Admin Sementara JIT).
  const ctx = await resolveRequestCompanyContext(req, identity)
  if (roles.includes(ctx.effectiveRole)) {
    return { ...identity, role: ctx.effectiveRole, baseRole: ctx.baseRole, companyId: ctx.activeCompanyId }
  }
  sendJson(res, 403, { error: message || 'Forbidden: role Anda tidak memiliki akses.' })
  return null
}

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
  const base = ['dokumen', 'arsip', 'profil', 'pegawai', 'proyek', 'timesheet', 'log-aktivitas']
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
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Company-Id, X-Jenis, X-Folder, X-Filename, ngrok-skip-browser-warning'
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' blob: data: https: http://localhost:* http://127.0.0.1:*; frame-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  )
  if (process.env.TRUST_PROXY === '1' || req.headers['x-forwarded-proto'] === 'https') {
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

async function appendServerActivityLog(entry) {
  const companyId = ['nkp', 'phl', 'shared'].includes(String(entry?.companyId || '').toLowerCase())
    ? String(entry.companyId).toLowerCase()
    : 'nkp'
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
      category: String(entry?.category || 'sistem'),
      action: String(entry?.action || 'Aktivitas'),
      detail: String(entry?.detail || ''),
    },
    ...list,
  ].slice(0, MAX_SERVER_ACTIVITY_LOGS)

  await writeJsonAtomic(ACTIVITY_LOGS_FILE, nextList)
}

function mapRowToEmployee(row, activeLoan = null) {
  const ph = row.placeholders && typeof row.placeholders === 'object' ? row.placeholders : {}
  return {
    id: row.id,
    kodeUnik: row.kode_unik,
    nama: row.nama,
    nip: row.nip,
    jabatan: row.jabatan,
    unit: row.unit,
    status: row.status,
    skk: row.skk ?? undefined,
    templateUrl: row.template_url ?? undefined,
    homeCompanyId: row.home_company_id ?? null,
    poolScope: row.pool_scope || 'shared',
    mobilizationStatus: row.mobilization_status || 'tersedia',
    activeLoan: activeLoan || undefined,
    placeholders: {
      ...ph,
      kode_unik: ph.kode_unik || row.kode_unik,
      nama: ph.nama || row.nama,
      nip: ph.nip || row.nip,
      jabatan: ph.jabatan || row.jabatan,
      unit: ph.unit || row.unit,
      status_pegawai: ph.status_pegawai || row.status,
    },
  }
}

async function handleEmployeesRequest(req, res, pathname, parsedUrl) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const activeCompanyId = companyCtx.activeCompanyId
  const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

  // ----- Tahap 3: Peminjaman Tenaga Ahli KSO (/api/employees/loans*) -----
  if (pathname === '/api/employees/loans' || pathname.startsWith('/api/employees/loans/')) {
    if (req.method === 'GET' && pathname === '/api/employees/loans') {
      const { rows: loanRows } = await dbPool.query(
        `select l.*, e.nama as employee_name, e.jabatan as employee_jabatan,
                co.code as owner_code, co.name as owner_name,
                cb.code as borrower_code, cb.name as borrower_name
           from employee_loans l
           join employees e on e.id = l.employee_id
           join companies co on co.id = l.owner_company_id
           join companies cb on cb.id = l.borrower_company_id
          where l.owner_company_id = any($1::text[])
             or l.borrower_company_id = any($1::text[])
          order by l.created_at desc
          limit 200`,
        [companyCtx.accessibleCompanyIds]
      )

      const { rows: borrowableRows } = await dbPool.query(
        `select e.id, e.nama, e.jabatan, e.home_company_id, e.pool_scope, c.code as owner_code, c.name as owner_name
           from employees e
           left join companies c on c.id = e.home_company_id
          where e.home_company_id is not null
            and e.home_company_id <> $1
          order by e.nama asc`,
        [activeCompanyId]
      )

      sendJson(res, 200, {
        ok: true,
        activeCompanyId,
        loans: loanRows.map((r) => ({
          id: r.id,
          employeeId: r.employee_id,
          employeeName: r.employee_name,
          employeeJabatan: r.employee_jabatan,
          ownerCompanyId: r.owner_company_id,
          ownerCode: r.owner_code,
          ownerName: r.owner_name,
          borrowerCompanyId: r.borrower_company_id,
          borrowerCode: r.borrower_code,
          borrowerName: r.borrower_name,
          projectName: r.project_name,
          startDate: r.start_date,
          endDate: r.end_date,
          approvalMode: r.approval_mode,
          directNote: r.direct_note,
          status: r.status,
          requestedBy: r.requested_by,
          approvedBy: r.approved_by,
          createdAt: r.created_at,
          resolvedAt: r.resolved_at,
        })),
        borrowableEmployees: borrowableRows.map((b) => ({
          id: b.id,
          nama: b.nama,
          jabatan: b.jabatan,
          ownerCompanyId: b.home_company_id,
          ownerCode: b.owner_code || String(b.home_company_id || '').toUpperCase(),
          ownerName: b.owner_name || b.home_company_id,
          poolScope: b.pool_scope || 'shared',
        })),
      })
      return true
    }

    if (!canWrite) {
      sendJson(res, 403, { error: 'Forbidden: hanya DEV atau Admin yang dapat mengelola peminjaman tenaga ahli KSO.' })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/employees/loans') {
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const employeeId = Number(body.employeeId)
      const projectName = String(body.projectName || '').trim().slice(0, 200)
      const startDate = String(body.startDate || '').trim().slice(0, 40)
      const endDate = String(body.endDate || '').trim().slice(0, 40)
      const approvalMode = body.approvalMode === 'direct' ? 'direct' : 'request'
      const directNote = String(body.directNote || '').trim().slice(0, 400)

      if (!Number.isFinite(employeeId) || employeeId <= 0) {
        sendJson(res, 400, { error: 'Tenaga ahli yang dipinjam wajib dipilih.' })
        return true
      }
      if (!projectName) {
        sendJson(res, 400, { error: 'Nama proyek KSO wajib diisi.' })
        return true
      }
      if (approvalMode === 'direct' && !directNote) {
        sendJson(res, 400, {
          error: 'Akses langsung wajib menyertakan label keterangan konfirmasi (mis. konfirmasi tatap muka dengan pimpinan).',
        })
        return true
      }

      const { rows: empRows } = await dbPool.query(
        'select id, nama, home_company_id from employees where id = $1 limit 1',
        [employeeId]
      )
      if (empRows.length === 0) {
        sendJson(res, 404, { error: 'Data tenaga ahli tidak ditemukan.' })
        return true
      }
      const ownerCompanyId = empRows[0].home_company_id || (activeCompanyId === 'nkp' ? 'phl' : 'nkp')
      if (ownerCompanyId === activeCompanyId) {
        sendJson(res, 400, { error: 'Tenaga ahli ini sudah berasal dari perusahaan yang sedang aktif.' })
        return true
      }

      const { rows: dupLoan } = await dbPool.query(
        `select id, status from employee_loans
          where employee_id = $1
            and borrower_company_id = $2
            and status in ('pending', 'approved')
          limit 1`,
        [employeeId, activeCompanyId]
      )
      if (dupLoan.length > 0) {
        sendJson(res, 409, {
          error:
            dupLoan[0].status === 'approved'
              ? 'Tenaga ahli ini sedang aktif dipinjam oleh perusahaan Anda.'
              : 'Sudah ada permintaan peminjaman KSO yang masih menunggu persetujuan untuk tenaga ahli ini.',
        })
        return true
      }

      const id = crypto.randomUUID()
      const status = approvalMode === 'direct' ? 'approved' : 'pending'
      const approvedBy = approvalMode === 'direct' ? identity.username : null
      const resolvedAt = approvalMode === 'direct' ? new Date().toISOString() : null

      const { rows } = await dbPool.query(
        `insert into employee_loans
          (id, employee_id, owner_company_id, borrower_company_id, project_name, start_date, end_date,
           approval_mode, direct_note, status, requested_by, approved_by, resolved_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning *`,
        [
          id,
          employeeId,
          ownerCompanyId,
          activeCompanyId,
          projectName,
          startDate,
          endDate,
          approvalMode,
          directNote,
          status,
          identity.username,
          approvedBy,
          resolvedAt,
        ]
      )
      sendJson(res, 201, { ok: true, loan: rows[0] })
      return true
    }

    const loanIdMatch = pathname.match(/^\/api\/employees\/loans\/([^/]+)$/)
    if (loanIdMatch && req.method === 'PATCH') {
      const loanId = decodeURIComponent(loanIdMatch[1])
      const raw = await readRawBody(req, 32 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const action = String(body.action || '').trim().toLowerCase()
      if (!['approve', 'reject', 'return'].includes(action)) {
        sendJson(res, 400, { error: 'Aksi tidak valid (approve, reject, return).' })
        return true
      }

      const { rows: found } = await dbPool.query('select * from employee_loans where id = $1 limit 1', [loanId])
      if (found.length === 0) {
        sendJson(res, 404, { error: 'Data peminjaman KSO tidak ditemukan.' })
        return true
      }
      const loan = found[0]
      const ownerMembership = companyCtx.memberships.find((m) => m.companyId === loan.owner_company_id)
      const borrowerMembership = companyCtx.memberships.find((m) => m.companyId === loan.borrower_company_id)
      const allowedLoanAction = canResolveKsoLoanAction({
        globalRole: identity.role,
        action,
        ownerEffectiveRole: ownerMembership?.effectiveRole,
        borrowerEffectiveRole: borrowerMembership?.effectiveRole,
      })

      if (!allowedLoanAction) {
        sendJson(res, 403, {
          error:
            action === 'return'
              ? 'Forbidden: hanya Admin perusahaan pemilik atau peminjam yang dapat menyelesaikan pinjaman KSO.'
              : 'Hanya Admin perusahaan pemilik tenaga ahli (atau DEV) yang dapat menyetujui/menolak.',
        })
        return true
      }

      const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'returned'
      const { rows: updated } = await dbPool.query(
        `update employee_loans
            set status = $1,
                approved_by = case when $1 in ('approved', 'rejected') then $2 else approved_by end,
                resolved_at = now()
          where id = $3
          returning *`,
        [nextStatus, identity.username, loanId]
      )
      sendJson(res, 200, { ok: true, loan: updated[0] })
      return true
    }
  }

  if (req.method === 'GET' && pathname === '/api/employees') {
    const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
    const status = String(parsedUrl.searchParams.get('status') || '').trim()
    const conditions = [
      `(pool_scope = 'shared' or home_company_id is null or home_company_id = $1 or exists (select 1 from employee_loans el where el.employee_id = employees.id and el.borrower_company_id = $1 and el.status = 'approved'))`,
    ]
    const params = [activeCompanyId]

    if (['Aktif', 'Cuti', 'Nonaktif'].includes(status)) {
      params.push(status)
      conditions.push(`status = $${params.length}`)
    }
    if (q) {
      params.push(`%${q}%`)
      const idx = params.length
      conditions.push(
        `(lower(kode_unik) like $${idx} or lower(nama) like $${idx} or lower(nip) like $${idx} or lower(jabatan) like $${idx} or lower(unit) like $${idx} or lower(coalesce(skk, '')) like $${idx} or lower(placeholders::text) like $${idx})`
      )
    }

    const whereSql = `where ${conditions.join(' and ')}`
    const { rows } = await dbPool.query(`select * from employees ${whereSql} order by id asc`, params)

    const activeLoanMap = new Map()
    try {
      const { rows: activeLoans } = await dbPool.query(
        `select l.*, c.code as owner_code
           from employee_loans l
           join companies c on c.id = l.owner_company_id
          where l.borrower_company_id = $1 and l.status = 'approved'
          order by l.created_at desc`,
        [activeCompanyId]
      )
      for (const l of activeLoans) {
        if (!activeLoanMap.has(l.employee_id)) {
          activeLoanMap.set(l.employee_id, {
            id: l.id,
            ownerCompanyId: l.owner_company_id,
            ownerCode: l.owner_code,
            projectName: l.project_name,
            approvalMode: l.approval_mode,
            directNote: l.direct_note,
          })
        }
      }
    } catch {
      // Abaikan
    }

    sendJson(res, 200, {
      ok: true,
      activeCompanyId,
      employees: rows.map((r) => mapRowToEmployee(r, activeLoanMap.get(r.id) || null)),
    })
    return true
  }

  if (req.method !== 'GET' && !canWrite) {
    sendJson(res, 403, { error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengubah data pegawai.' })
    return true
  }

  if (req.method === 'POST' && pathname === '/api/employees') {
    const raw = await readRawBody(req, 512 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const ph = body.placeholders && typeof body.placeholders === 'object' ? body.placeholders : {}
    const kodeUnik = String(body.kodeUnik || ph.kode_unik || `TA-${Date.now().toString().slice(-6)}`).trim()
    const nama = String(body.nama || ph.nama || '').trim()
    if (!nama) {
      sendJson(res, 400, { error: 'Nama pegawai wajib diisi.' })
      return true
    }

    const nip = String(body.nip || ph.nip || kodeUnik).trim()
    const jabatan = String(body.jabatan || ph.jabatan || 'Tenaga Ahli').trim()
    const unit = String(body.unit || ph.unit || 'Umum').trim()
    const rawStatus = String(body.status || ph.status_pegawai || 'Aktif').trim()
    const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
    const skk = body.skk ? String(body.skk).trim() : null
    const templateUrl = body.templateUrl ? String(body.templateUrl).trim() : null
    const homeCompanyId =
      body.homeCompanyId === '' || body.homeCompanyId === null
        ? null
        : ['nkp', 'phl'].includes(String(body.homeCompanyId || '').toLowerCase())
          ? String(body.homeCompanyId).toLowerCase()
          : activeCompanyId
    const poolScope = body.poolScope === 'private' ? 'private' : 'shared'
    const mergedPh = { ...ph, kode_unik: kodeUnik, nama, nip, jabatan, unit, status_pegawai: status }

    try {
      const { rows } = await dbPool.query(
        `insert into employees (kode_unik, nama, nip, jabatan, unit, status, skk, template_url, home_company_id, pool_scope, placeholders)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         returning *`,
        [kodeUnik, nama, nip, jabatan, unit, status, skk, templateUrl, homeCompanyId, poolScope, JSON.stringify(mergedPh)]
      )
      sendJson(res, 201, { ok: true, employee: mapRowToEmployee(rows[0]) })
    } catch (err) {
      if (err?.code === '23505') {
        sendJson(res, 409, { error: 'Kode unik pegawai sudah digunakan.' })
        return true
      }
      throw err
    }
    return true
  }

  if (req.method === 'POST' && pathname === '/api/employees/bulk-import') {
    const raw = await readRawBody(req, 5 * 1024 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const items = Array.isArray(body.employees) ? body.employees : []
    const client = await dbPool.connect()
    try {
      await client.query('begin')
      let count = 0
      for (const item of items) {
        const ph = item?.placeholders && typeof item.placeholders === 'object' ? item.placeholders : {}
        const kodeUnik = String(item?.kodeUnik || ph.kode_unik || '').trim()
        const nama = String(item?.nama || ph.nama || '').trim()
        if (!kodeUnik || !nama) continue

        const nip = String(item?.nip || ph.nip || kodeUnik).trim()
        const jabatan = String(item?.jabatan || ph.jabatan || 'Tenaga Ahli').trim()
        const unit = String(item?.unit || ph.unit || 'Umum').trim()
        const rawStatus = String(item?.status || ph.status_pegawai || 'Aktif').trim()
        const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
        const skk = item?.skk ? String(item.skk).trim() : null
        const templateUrl = item?.templateUrl ? String(item.templateUrl).trim() : null
        const mergedPh = { ...ph, kode_unik: kodeUnik, nama, nip, jabatan, unit, status_pegawai: status }

        await client.query(
          `insert into employees (kode_unik, nama, nip, jabatan, unit, status, skk, template_url, home_company_id, placeholders)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
           on conflict (kode_unik) do update set
             nama = excluded.nama,
             nip = excluded.nip,
             jabatan = excluded.jabatan,
             unit = excluded.unit,
             status = excluded.status,
             skk = coalesce(excluded.skk, employees.skk),
             template_url = coalesce(excluded.template_url, employees.template_url),
             placeholders = employees.placeholders || excluded.placeholders,
             updated_at = now()
           where employees.home_company_id is null or employees.home_company_id = $9`,
          [kodeUnik, nama, nip, jabatan, unit, status, skk, templateUrl, activeCompanyId, JSON.stringify(mergedPh)]
        )
        count += 1
      }
      await client.query('commit')
      sendJson(res, 200, { ok: true, count })
    } catch (err) {
      await client.query('rollback')
      throw err
    } finally {
      client.release()
    }
    return true
  }

  const idMatch = pathname.match(/^\/api\/employees\/(\d+)$/)
  if (idMatch) {
    const id = Number(idMatch[1])
    // Multi-Tenant IDOR guard: hanya DEV atau Admin perusahaan asal (atau Independen) yang dapat mengubah/menghapus
    if (identity.role !== 'dev') {
      const { rows: existingEmp } = await dbPool.query(
        'select id, home_company_id from employees where id = $1 limit 1',
        [id]
      )
      if (existingEmp.length === 0) {
        sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
        return true
      }
      const empOwner = existingEmp[0].home_company_id
      if (
        !canMutateCompanyEmployee({
          globalRole: identity.role,
          effectiveRole: companyCtx.effectiveRole,
          employeeHomeCompanyId: empOwner,
          activeCompanyId,
        })
      ) {
        sendJson(res, 403, {
          error: 'Forbidden: tenaga ahli ini berasal dari perusahaan lain (hanya dapat diubah/dihapus dari perusahaan asalnya).',
        })
        return true
      }
    }

    if (req.method === 'PUT') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const ph = body.placeholders && typeof body.placeholders === 'object' ? body.placeholders : {}
      const kodeUnik = String(body.kodeUnik || ph.kode_unik || '').trim()
      const nama = String(body.nama || ph.nama || '').trim()
      const nip = String(body.nip || ph.nip || kodeUnik).trim()
      const jabatan = String(body.jabatan || ph.jabatan || 'Tenaga Ahli').trim()
      const unit = String(body.unit || ph.unit || 'Umum').trim()
      const rawStatus = String(body.status || ph.status_pegawai || 'Aktif').trim()
      const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
      const skk = body.skk !== undefined ? (body.skk ? String(body.skk).trim() : null) : null
      const templateUrl = body.templateUrl ? String(body.templateUrl).trim() : null
      const homeCompanyId =
        body.homeCompanyId === undefined
          ? undefined
          : body.homeCompanyId === '' || body.homeCompanyId === null
            ? null
            : ['nkp', 'phl'].includes(String(body.homeCompanyId).toLowerCase())
              ? String(body.homeCompanyId).toLowerCase()
              : undefined
      const poolScope =
        body.poolScope === 'private' || body.poolScope === 'shared' ? body.poolScope : null
      const mergedPh = {
        ...ph,
        ...(kodeUnik ? { kode_unik: kodeUnik } : {}),
        ...(nama ? { nama } : {}),
        ...(nip ? { nip } : {}),
        ...(jabatan ? { jabatan } : {}),
        ...(unit ? { unit } : {}),
        status_pegawai: status,
      }

      const { rows } = await dbPool.query(
        `update employees
            set kode_unik = coalesce(nullif($1, ''), kode_unik),
                nama = coalesce(nullif($2, ''), nama),
                nip = coalesce(nullif($3, ''), nip),
                jabatan = coalesce(nullif($4, ''), jabatan),
                unit = coalesce(nullif($5, ''), unit),
                status = $6,
                skk = coalesce($7, skk),
                template_url = coalesce($8, template_url),
                home_company_id = case when $11::boolean then $12 else home_company_id end,
                pool_scope = coalesce($13, pool_scope),
                placeholders = placeholders || $9::jsonb,
                updated_at = now()
          where id = $10
          returning *`,
        [
          kodeUnik,
          nama,
          nip,
          jabatan,
          unit,
          status,
          skk,
          templateUrl,
          JSON.stringify(mergedPh),
          id,
          homeCompanyId !== undefined,
          homeCompanyId === undefined ? null : homeCompanyId,
          poolScope,
        ]
      )
      if (rows.length === 0) {
        sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, employee: mapRowToEmployee(rows[0]) })
      return true
    }

    if (req.method === 'DELETE') {
      const { rowCount } = await dbPool.query('delete from employees where id = $1', [id])
      if (rowCount === 0) {
        sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, deleted: true, id })
      return true
    }
  }

  sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/employees' })
  return true
}

function mapRowToMasterJabatan(row) {
  return {
    id: Number(row.id),
    companyId: row.company_id || 'nkp',
    nama: String(row.nama || '').trim(),
    uraianTugasTemplate: String(row.uraian_tugas_template || ''),
    createdBy: String(row.created_by || ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function handleMasterJabatanRequest(req, res, pathname) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const activeCompanyId = companyCtx.activeCompanyId
  const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

  if (req.method === 'GET' && pathname === '/api/master-jabatan') {
    const { rows } = await dbPool.query(
      `select * from master_jabatan
        where company_id = $1 or company_id = 'shared'
        order by lower(nama) asc`,
      [activeCompanyId]
    )
    sendJson(res, 200, { ok: true, activeCompanyId, items: rows.map(mapRowToMasterJabatan) })
    return true
  }

  if (req.method !== 'GET' && !canWrite) {
    sendJson(res, 403, {
      error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengelola Master Jabatan.',
    })
    return true
  }

  if (req.method === 'POST' && pathname === '/api/master-jabatan') {
    const raw = await readRawBody(req, 256 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const nama = String(body.nama || '').trim()
    const uraianTugasTemplate = String(body.uraianTugasTemplate || '').trim()
    if (!nama) {
      sendJson(res, 400, { error: 'Nama jabatan wajib diisi.' })
      return true
    }
    try {
      const { rows } = await dbPool.query(
        `insert into master_jabatan (company_id, nama, uraian_tugas_template, created_by)
         values ($1, $2, $3, $4)
         returning *`,
        [activeCompanyId, nama, uraianTugasTemplate, identity.username]
      )
      sendJson(res, 201, { ok: true, item: mapRowToMasterJabatan(rows[0]) })
    } catch (err) {
      if (err?.code === '23505') {
        sendJson(res, 409, { error: `Jabatan "${nama}" sudah terdaftar.` })
      } else {
        throw err
      }
    }
    return true
  }

  const idMatch = pathname.match(/^\/api\/master-jabatan\/(\d+)$/)
  if (idMatch) {
    const id = Number.parseInt(idMatch[1], 10)
    if (req.method === 'PUT' || req.method === 'PATCH') {
      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const nama = String(body.nama || '').trim()
      const uraianTugasTemplate =
        body.uraianTugasTemplate !== undefined ? String(body.uraianTugasTemplate).trim() : null
      if (!nama) {
        sendJson(res, 400, { error: 'Nama jabatan wajib diisi.' })
        return true
      }
      try {
        const { rows } = await dbPool.query(
          `update master_jabatan
              set nama = $1,
                  uraian_tugas_template = coalesce($2, uraian_tugas_template),
                  updated_at = now()
            where id = $3 and company_id = $4
            returning *`,
          [nama, uraianTugasTemplate, id, activeCompanyId]
        )
        if (rows.length === 0) {
          sendJson(res, 404, { error: 'Data jabatan tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, { ok: true, item: mapRowToMasterJabatan(rows[0]) })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: `Jabatan "${nama}" sudah terdaftar.` })
        } else {
          throw err
        }
      }
      return true
    }

    if (req.method === 'DELETE') {
      const { rowCount } = await dbPool.query(
        'delete from master_jabatan where id = $1 and company_id = $2',
        [id, activeCompanyId]
      )
      if (rowCount === 0) {
        sendJson(res, 404, { error: 'Data jabatan tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, deleted: true, id })
      return true
    }
  }

  sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/master-jabatan' })
  return true
}

async function handleMasterPerusahaanRequest(req, res, pathname) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const activeCompanyId = companyCtx.activeCompanyId
  const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

  if (req.method === 'GET' && pathname === '/api/master-perusahaan') {
    const { rows } = await dbPool.query(
      `select * from master_perusahaan
        where company_id = $1 or company_id = 'shared'
        order by lower(nama) asc`,
      [activeCompanyId]
    )
    sendJson(res, 200, {
      ok: true,
      activeCompanyId,
      items: rows.map((r) => ({
        id: Number(r.id),
        companyId: r.company_id || 'nkp',
        nama: String(r.nama || '').trim(),
      })),
    })
    return true
  }

  if (req.method !== 'GET' && !canWrite) {
    sendJson(res, 403, {
      error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengelola Master Perusahaan.',
    })
    return true
  }

  if (req.method === 'POST' && pathname === '/api/master-perusahaan') {
    const raw = await readRawBody(req, 128 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const nama = String(body.nama || '').trim()
    if (!nama) {
      sendJson(res, 400, { error: 'Nama perusahaan wajib diisi.' })
      return true
    }
    try {
      const { rows } = await dbPool.query(
        `insert into master_perusahaan (company_id, nama, created_by)
         values ($1, $2, $3)
         returning *`,
        [activeCompanyId, nama, identity.username]
      )
      sendJson(res, 201, {
        ok: true,
        item: { id: Number(rows[0].id), companyId: rows[0].company_id, nama: rows[0].nama },
      })
    } catch (err) {
      if (err?.code === '23505') {
        sendJson(res, 409, { error: `Perusahaan "${nama}" sudah terdaftar.` })
      } else {
        throw err
      }
    }
    return true
  }

  const idMatch = pathname.match(/^\/api\/master-perusahaan\/(\d+)$/)
  if (idMatch) {
    const id = Number.parseInt(idMatch[1], 10)
    if (req.method === 'PUT' || req.method === 'PATCH') {
      const raw = await readRawBody(req, 128 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const nama = String(body.nama || '').trim()
      if (!nama) {
        sendJson(res, 400, { error: 'Nama perusahaan wajib diisi.' })
        return true
      }
      try {
        const { rows } = await dbPool.query(
          `update master_perusahaan
              set nama = $1, updated_at = now()
            where id = $2 and company_id = $3
            returning *`,
          [nama, id, activeCompanyId]
        )
        if (rows.length === 0) {
          sendJson(res, 404, { error: 'Data perusahaan tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, {
          ok: true,
          item: { id: Number(rows[0].id), companyId: rows[0].company_id, nama: rows[0].nama },
        })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: `Perusahaan "${nama}" sudah terdaftar.` })
        } else {
          throw err
        }
      }
      return true
    }

    if (req.method === 'DELETE') {
      const { rowCount } = await dbPool.query(
        'delete from master_perusahaan where id = $1 and company_id = $2',
        [id, activeCompanyId]
      )
      if (rowCount === 0) {
        sendJson(res, 404, { error: 'Data perusahaan tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, deleted: true, id })
      return true
    }
  }

  sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/master-perusahaan' })
  return true
}

async function handleTimesheetsRequest(req, res, pathname, parsedUrl) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const activeCompanyId = companyCtx.activeCompanyId
  const weekKey = String(parsedUrl.searchParams.get('week') || 'default').trim().slice(0, 64) || 'default'

  if (req.method === 'GET' && pathname === '/api/timesheets') {
    const { rows } = await dbPool.query(
      `select rows_json, updated_at from user_timesheets
        where company_id = $1 and lower(username) = lower($2) and week_key = $3
        limit 1`,
      [activeCompanyId, identity.username, weekKey]
    )
    sendJson(res, 200, {
      ok: true,
      activeCompanyId,
      weekKey,
      rows: Array.isArray(rows[0]?.rows_json) ? rows[0].rows_json : [],
      updatedAt: rows[0]?.updated_at || null,
    })
    return true
  }

  if (req.method === 'PUT' && pathname === '/api/timesheets') {
    const raw = await readRawBody(req, 512 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const targetWeek = String(body.weekKey || weekKey || 'default').trim().slice(0, 64) || 'default'
    const items = Array.isArray(body.rows) ? body.rows.slice(0, 100) : []
    await dbPool.query(
      `insert into user_timesheets (company_id, username, week_key, rows_json, updated_at)
       values ($1, $2, $3, $4::jsonb, now())
       on conflict (company_id, lower(username), week_key)
       do update set rows_json = excluded.rows_json, updated_at = now()`,
      [activeCompanyId, identity.username, targetWeek, JSON.stringify(items)]
    )
    sendJson(res, 200, { ok: true, activeCompanyId, weekKey: targetWeek, count: items.length })
    return true
  }

  sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/timesheets' })
  return true
}

function mapRowToProject(row) {
  return {
    id: row.id,
    kode: row.kode,
    nama: row.nama,
    pic: row.pic,
    periode: row.periode,
    progres: Number(row.progres) || 0,
    status: row.status,
    companyId: row.company_id || 'shared',
  }
}

async function handleProjectsRequest(req, res, pathname) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const activeCompanyId = companyCtx.activeCompanyId
  const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

  if (req.method === 'GET' && pathname === '/api/projects') {
    const { rows } = await dbPool.query(
      `select * from projects
        where company_id = $1 or company_id = 'shared'
        order by id asc`,
      [activeCompanyId]
    )
    sendJson(res, 200, { ok: true, activeCompanyId, projects: rows.map(mapRowToProject) })
    return true
  }

  if (req.method !== 'GET' && !canWrite) {
    sendJson(res, 403, { error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengubah data proyek.' })
    return true
  }

  if (req.method === 'POST' && pathname === '/api/projects') {
    const raw = await readRawBody(req, 512 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const kode = String(body.kode || `PRJ-${Date.now().toString().slice(-4)}`).trim()
    const nama = String(body.nama || '').trim()
    if (!nama) {
      sendJson(res, 400, { error: 'Nama proyek wajib diisi.' })
      return true
    }
    const pic = String(body.pic || '-').trim() || '-'
    const periode = String(body.periode || '-').trim() || '-'
    const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
    const rawStatus = String(body.status || 'Berjalan').trim()
    const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'
    const projectCompanyId =
      body.companyId === 'shared' ? 'shared' : activeCompanyId

    try {
      const { rows } = await dbPool.query(
        `insert into projects (kode, nama, pic, periode, progres, status, company_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning *`,
        [kode, nama, pic, periode, progres, status, projectCompanyId]
      )
      sendJson(res, 201, { ok: true, project: mapRowToProject(rows[0]) })
    } catch (err) {
      if (err?.code === '23505') {
        sendJson(res, 409, { error: 'Kode proyek sudah digunakan.' })
        return true
      }
      throw err
    }
    return true
  }

  if (req.method === 'POST' && pathname === '/api/projects/bulk-import') {
    const raw = await readRawBody(req, 2 * 1024 * 1024)
    const body = JSON.parse(raw.toString('utf8') || '{}')
    const items = Array.isArray(body.projects) ? body.projects : []
    const client = await dbPool.connect()
    try {
      await client.query('begin')
      let count = 0
      for (const item of items) {
        const kode = String(item?.kode || '').trim()
        const nama = String(item?.nama || '').trim()
        if (!kode || !nama) continue
        const pic = String(item?.pic || '-').trim() || '-'
        const periode = String(item?.periode || '-').trim() || '-'
        const progres = Math.min(100, Math.max(0, Math.round(Number(item?.progres) || 0)))
        const rawStatus = String(item?.status || 'Berjalan').trim()
        const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'

        await client.query(
          `insert into projects (kode, nama, pic, periode, progres, status, company_id)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (kode) do update set
             nama = excluded.nama,
             pic = excluded.pic,
             periode = excluded.periode,
             progres = excluded.progres,
             status = excluded.status,
             updated_at = now()
           where projects.company_id in ($7, 'shared')`,
          [kode, nama, pic, periode, progres, status, activeCompanyId]
        )
        count += 1
      }
      await client.query('commit')
      sendJson(res, 200, { ok: true, count })
    } catch (err) {
      await client.query('rollback')
      throw err
    } finally {
      client.release()
    }
    return true
  }

  const idMatch = pathname.match(/^\/api\/projects\/(\d+)$/)
  if (idMatch) {
    const id = Number(idMatch[1])
    // Multi-Tenant IDOR guard: cegah Admin satu perusahaan mengubah/menghapus proyek milik perusahaan lain
    if (identity.role !== 'dev') {
      const { rows: existingProj } = await dbPool.query(
        'select id, company_id from projects where id = $1 limit 1',
        [id]
      )
      if (existingProj.length === 0) {
        sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
        return true
      }
      const projCompany = String(existingProj[0].company_id || 'shared').toLowerCase()
      if (
        !canMutateCompanyProject({
          globalRole: identity.role,
          effectiveRole: companyCtx.effectiveRole,
          projectCompanyId: projCompany,
          activeCompanyId,
        })
      ) {
        sendJson(res, 403, {
          error: 'Forbidden: proyek ini milik perusahaan lain dan tidak dapat diubah/dihapus dari perusahaan aktif.',
        })
        return true
      }
    }

    if (req.method === 'PUT') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const kode = String(body.kode || '').trim()
      const nama = String(body.nama || '').trim()
      const pic = String(body.pic || '-').trim() || '-'
      const periode = String(body.periode || '-').trim() || '-'
      const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
      const rawStatus = String(body.status || 'Berjalan').trim()
      const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'

      const { rows } = await dbPool.query(
        `update projects
            set kode = coalesce(nullif($1, ''), kode),
                nama = coalesce(nullif($2, ''), nama),
                pic = $3,
                periode = $4,
                progres = $5,
                status = $6,
                updated_at = now()
          where id = $7
          returning *`,
        [kode, nama, pic, periode, progres, status, id]
      )
      if (rows.length === 0) {
        sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, project: mapRowToProject(rows[0]) })
      return true
    }

    if (req.method === 'DELETE') {
      const { rowCount } = await dbPool.query('delete from projects where id = $1', [id])
      if (rowCount === 0) {
        sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
        return true
      }
      sendJson(res, 200, { ok: true, deleted: true, id })
      return true
    }
  }

  sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/projects' })
  return true
}

// ----- Sistem Pengarsipan Dokumen (R2: Archive/<Nama Author>/<dokumen.docx> + PostgreSQL) -----
const LOCAL_ARCHIVE_DIR = path.join(DATA_DIR, 'archive-files')
const ARCHIVE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024

function sanitizeArchiveSegment(raw, fallback = 'Tanpa Nama') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

function sanitizeArchiveFileName(raw, fallbackTitle = 'Dokumen') {
  const base = sanitizeArchiveSegment(String(raw ?? '').replace(/\.docx$/i, ''), fallbackTitle)
  return `${base.slice(0, 140)}.docx`
}

function buildArchiveR2Key(authorName, fileName, companyId = '') {
  const safeAuthor = sanitizeArchiveSegment(authorName, 'User')
  const safeFile = sanitizeArchiveFileName(fileName, 'Dokumen')
  const cleanCo = sanitizeArchiveSegment(companyId, '').toLowerCase()
  return cleanCo
    ? `${ARCHIVE_PREFIX}${cleanCo}/${safeAuthor}/${safeFile}`
    : `${ARCHIVE_PREFIX}${safeAuthor}/${safeFile}`
}

async function resolveAuthorDisplayName(username) {
  const cleanUser = String(username || '').trim()
  if (!cleanUser) return 'User'
  if (dbPool) {
    try {
      const { rows } = await dbPool.query(
        'select nama_lengkap from accounts where lower(username) = lower($1) limit 1',
        [cleanUser]
      )
      const full = String(rows[0]?.nama_lengkap || '').trim()
      if (full) return full
    } catch {
      // Fallback ke username
    }
  }
  return cleanUser
}

async function putArchiveBinary(r2Key, buffer) {
  if (r2Client && S3) {
    await r2Client.send(
      new S3.PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: r2Key,
        Body: buffer,
        ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
    )
    return
  }
  const fullPath = path.resolve(LOCAL_ARCHIVE_DIR, r2Key)
  if (!fullPath.startsWith(path.resolve(LOCAL_ARCHIVE_DIR))) {
    throw new Error('Path arsip tidak valid.')
  }
  await fsp.mkdir(path.dirname(fullPath), { recursive: true })
  await fsp.writeFile(fullPath, buffer)
}

async function getArchiveBinary(r2Key) {
  if (r2Client && S3) {
    return await getR2ObjectBuffer(r2Key)
  }
  const fullPath = path.resolve(LOCAL_ARCHIVE_DIR, r2Key)
  if (!fullPath.startsWith(path.resolve(LOCAL_ARCHIVE_DIR))) return null
  try {
    return await fsp.readFile(fullPath)
  } catch {
    return null
  }
}

async function deleteArchiveBinary(r2Key) {
  if (!r2Key) return
  if (r2Client && S3) {
    try {
      await r2Client.send(
        new S3.DeleteObjectCommand({
          Bucket: R2_BUCKET_NAME,
          Key: r2Key,
        })
      )
    } catch (err) {
      console.warn('[Archive] Gagal hapus objek R2:', err?.message || err)
    }
    return
  }
  const fullPath = path.resolve(LOCAL_ARCHIVE_DIR, r2Key)
  if (fullPath.startsWith(path.resolve(LOCAL_ARCHIVE_DIR))) {
    await fsp.rm(fullPath, { force: true }).catch(() => {})
  }
}

async function handleArchiveRequest(req, res, pathname, parsedUrl) {
  const identity = await requireIdentity(req, res)
  if (!identity) return true

  if (!dbPool) {
    sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
    return true
  }

  const companyCtx = await resolveRequestCompanyContext(req, identity)
  const companyMap = new Map(companyCtx.memberships.map((m) => [m.companyId, m]))

  // GET /api/archive — daftar arsip ter-filter sesuai perusahaan yang dapat diakses user
  if (req.method === 'GET' && pathname === '/api/archive') {
    const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
    const docType = String(parsedUrl.searchParams.get('docType') || '').trim()
    const mineOnly = parsedUrl.searchParams.get('mine') === '1'

    const conditions = [`(company_id = any($1::text[]) or company_id = 'shared')`]
    const params = [companyCtx.accessibleCompanyIds]
    if (docType && docType !== 'Semua') {
      params.push(docType)
      conditions.push(`lower(doc_type) = lower($${params.length})`)
    }
    if (mineOnly) {
      params.push(identity.username)
      conditions.push(`lower(author_username) = lower($${params.length})`)
    }
    if (q) {
      params.push(`%${q}%`)
      const idx = params.length
      conditions.push(
        `(lower(title) like $${idx} or lower(author_name) like $${idx} or lower(author_username) like $${idx} or lower(doc_type) like $${idx} or lower(file_name) like $${idx})`
      )
    }

    const whereSql = `where ${conditions.join(' and ')}`
    const { rows: docs } = await dbPool.query(
      `select * from archive_documents ${whereSql} order by created_at desc limit 400`,
      params
    )

    const docIds = docs.map((d) => d.id)
    let reqRows = []
    if (docIds.length > 0) {
      const { rows } = await dbPool.query(
        `select * from archive_requests where document_id = any($1::text[]) order by created_at desc`,
        [docIds]
      )
      reqRows = rows
    }

    const requestsByDoc = new Map()
    for (const r of reqRows) {
      const list = requestsByDoc.get(r.document_id) || []
      list.push(r)
      requestsByDoc.set(r.document_id, list)
    }

    const items = docs.map((d) => {
      const isAuthor = String(d.author_username).toLowerCase() === String(identity.username).toLowerCase()
      const allReqs = requestsByDoc.get(d.id) || []
      const myReq = allReqs.find(
        (r) => String(r.requester_username).toLowerCase() === String(identity.username).toLowerCase()
      )
      const incomingRequests = isAuthor
        ? allReqs.map((r) => ({
            id: r.id,
            requesterUsername: r.requester_username,
            requesterName: r.requester_name,
            requesterRole: r.requester_role,
            note: r.note,
            status: r.status,
            createdAt: r.created_at,
            resolvedAt: r.resolved_at,
          }))
        : []
      const cid = String(d.company_id || 'nkp').toLowerCase()
      const coMeta = companyMap.get(cid)

      return {
        id: d.id,
        title: d.title,
        docType: d.doc_type,
        fileName: d.file_name,
        r2Key: d.r2_key,
        r2Path: R2_BUCKET_NAME ? `${R2_BUCKET_NAME}/${d.r2_key}` : d.r2_key,
        companyId: cid,
        companyCode: coMeta?.code || cid.toUpperCase(),
        companyName: coMeta?.name || (cid === 'phl' ? 'PT Putra Hegar Lugina' : 'PT Nusa Karya Pembangunan'),
        authorUsername: d.author_username,
        authorName: d.author_name,
        authorRole: d.author_role,
        fileSize: Number(d.file_size || 0),
        createdAt: d.created_at,
        updatedAt: d.updated_at,
        isAuthor,
        canDownload: isAuthor || myReq?.status === 'approved',
        myRequest: myReq
          ? {
              id: myReq.id,
              status: myReq.status,
              note: myReq.note,
              createdAt: myReq.created_at,
              resolvedAt: myReq.resolved_at,
            }
          : null,
        incomingRequests,
      }
    })

    sendJson(res, 200, { ok: true, items, companies: companyCtx.memberships })
    return true
  }

  // POST /api/archive — simpan dokumen .docx ke R2 (Archive/<companyId>/<Nama Author>/<dokumen.docx>) & DB
  if (req.method === 'POST' && pathname === '/api/archive') {
    const raw = await readRawBody(req, Math.ceil(ARCHIVE_MAX_UPLOAD_BYTES * 1.4))
    let body = {}
    try {
      body = JSON.parse(raw.toString('utf8') || '{}')
    } catch {
      sendJson(res, 400, { error: 'Body JSON tidak valid.' })
      return true
    }

    const title = String(body.title || '').trim()
    const docType = String(body.docType || 'Umum').trim() || 'Umum'
    const base64 = String(body.contentBase64 || '').trim()
    if (!title) {
      sendJson(res, 400, { error: 'Judul dokumen wajib diisi.' })
      return true
    }
    if (!base64) {
      sendJson(res, 400, { error: 'Berkas dokumen (.docx) wajib disertakan.' })
      return true
    }

    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      sendJson(res, 400, { error: 'Berkas bukan dokumen .docx yang valid.' })
      return true
    }
    if (buffer.length > ARCHIVE_MAX_UPLOAD_BYTES) {
      sendJson(res, 413, { error: 'Ukuran berkas melebihi batas 25 MB.' })
      return true
    }

    const targetCompanyId =
      body.companyId && companyCtx.accessibleCompanyIds.includes(String(body.companyId).toLowerCase())
        ? String(body.companyId).toLowerCase()
        : companyCtx.activeCompanyId
    const targetCoMeta = companyMap.get(targetCompanyId)
    const authorName = await resolveAuthorDisplayName(identity.username)
    let fileName = sanitizeArchiveFileName(body.fileName || title, title)
    let r2Key = buildArchiveR2Key(authorName, fileName, targetCompanyId)

    const existing = await dbPool.query('select id from archive_documents where r2_key = $1 limit 1', [r2Key])
    if (existing.rows.length > 0) {
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
      const stem = fileName.replace(/\.docx$/i, '')
      fileName = `${stem}_${stamp}.docx`
      r2Key = buildArchiveR2Key(authorName, fileName, targetCompanyId)
    }

    await putArchiveBinary(r2Key, buffer)

    const id = crypto.randomUUID()
    const { rows } = await dbPool.query(
      `insert into archive_documents (id, title, doc_type, file_name, r2_key, company_id, author_username, author_name, author_role, file_size)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       returning *`,
      [id, title, docType, fileName, r2Key, targetCompanyId, identity.username, authorName, companyCtx.effectiveRole, buffer.length]
    )

    const doc = rows[0]
    sendJson(res, 201, {
      ok: true,
      item: {
        id: doc.id,
        title: doc.title,
        docType: doc.doc_type,
        fileName: doc.file_name,
        r2Key: doc.r2_key,
        r2Path: R2_BUCKET_NAME ? `${R2_BUCKET_NAME}/${doc.r2_key}` : doc.r2_key,
        companyId: targetCompanyId,
        companyCode: targetCoMeta?.code || targetCompanyId.toUpperCase(),
        companyName: targetCoMeta?.name || targetCompanyId,
        authorUsername: doc.author_username,
        authorName: doc.author_name,
        authorRole: doc.author_role,
        fileSize: Number(doc.file_size || 0),
        createdAt: doc.created_at,
        updatedAt: doc.updated_at,
        isAuthor: true,
        canDownload: true,
        myRequest: null,
        incomingRequests: [],
      },
    })
    return true
  }

  // PATCH /api/archive/requests/:reqId — Author menyetujui/menolak permintaan dokumen
  const reqMatch = pathname.match(/^\/api\/archive\/requests\/([^/]+)$/)
  if (reqMatch && req.method === 'PATCH') {
    const reqId = decodeURIComponent(reqMatch[1])
    const raw = await readRawBody(req, 64 * 1024)
    let body = {}
    try {
      body = JSON.parse(raw.toString('utf8') || '{}')
    } catch {
      sendJson(res, 400, { error: 'Body JSON tidak valid.' })
      return true
    }
    const nextStatus = String(body.status || '').trim()
    if (!['approved', 'rejected'].includes(nextStatus)) {
      sendJson(res, 400, { error: 'Status harus "approved" atau "rejected".' })
      return true
    }

    const { rows: found } = await dbPool.query(
      `select r.id, r.document_id, d.author_username
         from archive_requests r
         join archive_documents d on d.id = r.document_id
        where r.id = $1
        limit 1`,
      [reqId]
    )
    if (found.length === 0) {
      sendJson(res, 404, { error: 'Permintaan dokumen tidak ditemukan.' })
      return true
    }
    if (String(found[0].author_username).toLowerCase() !== String(identity.username).toLowerCase()) {
      sendJson(res, 403, { error: 'Forbidden: hanya author dokumen yang dapat memproses permintaan ini.' })
      return true
    }

    const { rows: updated } = await dbPool.query(
      `update archive_requests
          set status = $1, resolved_at = now()
        where id = $2
        returning *`,
      [nextStatus, reqId]
    )
    sendJson(res, 200, { ok: true, request: updated[0] })
    return true
  }

  // Rute per dokumen: /api/archive/:id(/preview|/download|/request)
  const docMatch = pathname.match(/^\/api\/archive\/([^/]+)(?:\/(preview|download|request))?$/)
  if (docMatch) {
    const docId = decodeURIComponent(docMatch[1])
    const subAction = docMatch[2] || ''

    const { rows: foundDocs } = await dbPool.query(
      'select * from archive_documents where id = $1 limit 1',
      [docId]
    )
    if (foundDocs.length === 0) {
      sendJson(res, 404, { error: 'Dokumen arsip tidak ditemukan.' })
      return true
    }
    const doc = foundDocs[0]
    const isAuthor = String(doc.author_username).toLowerCase() === String(identity.username).toLowerCase()
    const docCompanyId = String(doc.company_id || 'nkp').toLowerCase()
    const hasCompanyAccess = canAccessArchiveDocument({
      isAuthor,
      docCompanyId,
      accessibleCompanyIds: companyCtx.accessibleCompanyIds,
    })
    const safeArchiveKey = isValidScopedR2Key(
      doc.r2_key,
      ARCHIVE_PREFIX,
      isAuthor ? null : companyCtx.accessibleCompanyIds
    )
    if (!hasCompanyAccess || !safeArchiveKey) {
      sendJson(res, 403, { error: 'Forbidden: Anda tidak memiliki akses ke dokumen arsip perusahaan ini.' })
      return true
    }

    // GET /api/archive/:id/preview — siapapun (login) dapat melihat pratinjau PDF
    if (req.method === 'GET' && subAction === 'preview') {
      if (!pdfEngine) {
        sendJson(res, 501, { error: 'Mesin pratinjau PDF tidak tersedia di server.' })
        return true
      }
      const docxBuf = await getArchiveBinary(doc.r2_key)
      if (!docxBuf) {
        sendJson(res, 404, { error: 'Berkas dokumen tidak ditemukan di penyimpanan R2.' })
        return true
      }
      try {
        const pdfBuf = await convertDocxBufferToPdfBuffer(docxBuf)
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': pdfBuf.length,
          'Cache-Control': 'private, no-cache',
        })
        res.end(pdfBuf)
      } catch (err) {
        sendJson(res, err?.statusCode || 500, { error: err?.message || 'Gagal merender pratinjau PDF.' })
      }
      return true
    }

    // GET /api/archive/:id/download — Author atau requester yang sudah disetujui (approved)
    if (req.method === 'GET' && subAction === 'download') {
      if (!isAuthor) {
        const { rows: approvedRows } = await dbPool.query(
          `select id from archive_requests
            where document_id = $1
              and lower(requester_username) = lower($2)
              and status = 'approved'
            limit 1`,
          [doc.id, identity.username]
        )
        if (approvedRows.length === 0) {
          sendJson(res, 403, {
            error: 'Akses unduh belum disetujui. Silakan ajukan Request Dokumen ke author terlebih dahulu.',
          })
          return true
        }
      }
      const docxBuf = await getArchiveBinary(doc.r2_key)
      if (!docxBuf) {
        sendJson(res, 404, { error: 'Berkas dokumen tidak ditemukan di penyimpanan R2.' })
        return true
      }
      const safeDownloadName = sanitizeArchiveFileName(doc.file_name || doc.title, 'Dokumen')
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${safeDownloadName.replace(/"/g, '')}"`,
        'Content-Length': docxBuf.length,
        'Cache-Control': 'private, no-store',
      })
      res.end(docxBuf)
      return true
    }

    // POST /api/archive/:id/request — Non-Author mengajukan permintaan dokumen
    if (req.method === 'POST' && subAction === 'request') {
      if (isAuthor) {
        sendJson(res, 400, { error: 'Anda adalah author dokumen ini dan dapat langsung mengunduhnya.' })
        return true
      }
      const raw = await readRawBody(req, 64 * 1024)
      let body = {}
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        body = {}
      }
      const note = String(body.note || '').trim().slice(0, 400)
      const requesterName = await resolveAuthorDisplayName(identity.username)

      const { rows: existingReq } = await dbPool.query(
        `select * from archive_requests
          where document_id = $1 and lower(requester_username) = lower($2)
          order by created_at desc limit 1`,
        [doc.id, identity.username]
      )
      if (existingReq.length > 0 && existingReq[0].status === 'pending') {
        sendJson(res, 200, { ok: true, request: existingReq[0], message: 'Permintaan sudah tercatat dan menunggu persetujuan.' })
        return true
      }
      if (existingReq.length > 0 && existingReq[0].status === 'approved') {
        sendJson(res, 200, { ok: true, request: existingReq[0], message: 'Permintaan Anda sudah disetujui.' })
        return true
      }

      const reqId = crypto.randomUUID()
      const { rows: inserted } = await dbPool.query(
        `insert into archive_requests (id, document_id, requester_username, requester_name, requester_role, note, status)
         values ($1, $2, $3, $4, $5, $6, 'pending')
         returning *`,
        [reqId, doc.id, identity.username, requesterName, identity.role, note]
      )
      sendJson(res, 201, { ok: true, request: inserted[0] })
      return true
    }

    // PUT /api/archive/:id — Author mengedit judul / jenis / mengganti berkas .docx
    if (req.method === 'PUT' && !subAction) {
      if (!isAuthor) {
        sendJson(res, 403, { error: 'Forbidden: hanya author yang dapat mengedit dokumen ini.' })
        return true
      }
      const raw = await readRawBody(req, Math.ceil(ARCHIVE_MAX_UPLOAD_BYTES * 1.4))
      let body = {}
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'Body JSON tidak valid.' })
        return true
      }

      const nextTitle = String(body.title ?? doc.title).trim() || doc.title
      const nextDocType = String(body.docType ?? doc.doc_type).trim() || doc.doc_type
      let nextFileName = doc.file_name
      let nextR2Key = doc.r2_key
      let nextFileSize = Number(doc.file_size || 0)

      const base64 = String(body.contentBase64 || '').trim()
      if (base64) {
        const buffer = Buffer.from(base64, 'base64')
        if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
          sendJson(res, 400, { error: 'Berkas revisi bukan dokumen .docx yang valid.' })
          return true
        }
        if (buffer.length > ARCHIVE_MAX_UPLOAD_BYTES) {
          sendJson(res, 413, { error: 'Ukuran berkas melebihi batas 25 MB.' })
          return true
        }
        nextFileName = sanitizeArchiveFileName(body.fileName || nextTitle, nextTitle)
        nextR2Key = buildArchiveR2Key(doc.author_name, nextFileName, doc.company_id || 'nkp')
        await putArchiveBinary(nextR2Key, buffer)
        if (nextR2Key !== doc.r2_key) {
          await deleteArchiveBinary(doc.r2_key)
        }
        nextFileSize = buffer.length
      }

      const { rows: updated } = await dbPool.query(
        `update archive_documents
            set title = $1, doc_type = $2, file_name = $3, r2_key = $4, file_size = $5, updated_at = now()
          where id = $6
          returning *`,
        [nextTitle, nextDocType, nextFileName, nextR2Key, nextFileSize, doc.id]
      )
      sendJson(res, 200, { ok: true, item: updated[0] })
      return true
    }

    // DELETE /api/archive/:id — Author menghapus dokumen dari R2 & DB
    if (req.method === 'DELETE' && !subAction) {
      if (!isAuthor) {
        sendJson(res, 403, { error: 'Forbidden: hanya author yang dapat menghapus dokumen ini.' })
        return true
      }
      await deleteArchiveBinary(doc.r2_key)
      await dbPool.query('delete from archive_documents where id = $1', [doc.id])
      sendJson(res, 200, { ok: true, deleted: true, id: doc.id })
      return true
    }
  }

  sendJson(res, 404, { error: 'Endpoint arsip tidak ditemukan.' })
  return true
}

function createEmptyRoleBucket(role) {
  return {
    role,
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    updatedAt: null,
    users: {},
  }
}

async function readRoleUsageStore() {
  await ensureDataDir()
  try {
    const raw = await fsp.readFile(AI_USAGE_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function getRoleUsageSnapshot(role) {
  const safeRole = normalizeRole(role)
  const store = await readRoleUsageStore()
  return store[safeRole] || createEmptyRoleBucket(safeRole)
}

function recordRoleTokenUsage(args) {
  return withFileLock(AI_USAGE_FILE, () => recordRoleTokenUsageUnsafe(args))
}

async function recordRoleTokenUsageUnsafe({
  role,
  username,
  promptTokens = 0,
  completionTokens = 0,
}) {
  const safeRole = normalizeRole(role)
  const safeUser = normalizeUsername(username)
  const pTok = Math.max(0, Number(promptTokens) || 0)
  const cTok = Math.max(0, Number(completionTokens) || 0)
  const totalTok = pTok + cTok

  const store = await readRoleUsageStore()
  if (!store[safeRole]) {
    store[safeRole] = createEmptyRoleBucket(safeRole)
  }

  const roleBucket = store[safeRole]
  roleBucket.requests += 1
  roleBucket.promptTokens += pTok
  roleBucket.completionTokens += cTok
  roleBucket.totalTokens += totalTok
  roleBucket.updatedAt = new Date().toISOString()

  if (!roleBucket.users[safeUser]) {
    roleBucket.users[safeUser] = {
      username: safeUser,
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }
  }

  roleBucket.users[safeUser].requests += 1
  roleBucket.users[safeUser].promptTokens += pTok
  roleBucket.users[safeUser].completionTokens += cTok
  roleBucket.users[safeUser].totalTokens += totalTok

  await writeJsonAtomic(AI_USAGE_FILE, store)
  return roleBucket
}

function detectClarificationQuestion(userText) {
  const clean = String(userText || '').trim().toLowerCase()
  if (!clean) return false
  const hasExplicitActionVerb =
    /\b(buka|pindah|tampilkan|arahkan|masuk|menuju|siapkan|buatkan|buat|isi|generate|ambilkan|ekstrak|unduh|cetak)\b/.test(
      clean
    )
  if (hasExplicitActionVerb) return false

  return (
    /\?$/.test(clean) ||
    /^(dokumen apa|apa saja|apakah|bisa apa|bagaimana|kenapa|mengapa|siapa|mana|berapa|gimana|jelaskan|sebutkan)\b/.test(
      clean
    )
  )
}

function detectDirectNavigationIntent(userText, role = 'user') {
  const clean = String(userText || '').toLowerCase().trim()
  if (detectClarificationQuestion(clean)) return null

  const hasDocOrFileVerb = /\b(siapkan|buatkan|buat|isi|generate|referensi|skk|kwitansi|invoice)\b/.test(
    clean
  )
  if (hasDocOrFileVerb) return null

  const hasNavVerb = /\b(buka|pindah|ke|tampilkan|lihat|arahkan|masuk|menuju)\b/.test(clean)
  if (!hasNavVerb || clean.length > 75) return null

  const allowed = new Set(getAllowedPagesForRole(role))

  const routes = [
    { page: 'pegawai', label: 'Data Pegawai', keywords: ['pegawai', 'personil', 'karyawan', 'tenaga ahli'] },
    { page: 'dokumen', label: 'Generate Dokumen', keywords: ['halaman dokumen', 'modul dokumen', 'menu dokumen'] },
    { page: 'proyek', label: 'Data Proyek', keywords: ['proyek', 'project', 'pekerjaan'] },
    { page: 'timesheet', label: 'Timesheet', keywords: ['timesheet', 'absensi', 'jam kerja'] },
    { page: 'log-aktivitas', label: 'Log Aktivitas', keywords: ['log', 'aktivitas', 'riwayat sistem'] },
    { page: 'online-users', label: 'User Online', keywords: ['online', 'pengguna aktif', 'user aktif'] },
    { page: 'buat-akun', label: 'Buat Akun', keywords: ['buat akun', 'tambah akun', 'manajemen akun'] },
  ]

  for (const r of routes) {
    if (r.keywords.some((kw) => clean.includes(kw))) {
      if (!allowed.has(r.page)) {
        return {
          reply: `Maaf, akses ke halaman ${r.label} tidak tersedia untuk role ${role.toUpperCase()}.`,
          action: { type: 'NONE' },
        }
      }
      return {
        reply: `Membuka halaman ${r.label}…`,
        action: { type: 'NAVIGATE', page: r.page },
      }
    }
  }
  return null
}

function formatTemplatesCatalogForPrompt(tree = {}) {
  const lines = []
  for (const [jenis, folders] of Object.entries(tree)) {
    for (const [folder, files] of Object.entries(folders || {})) {
      if (String(folder || '').startsWith('_')) continue
      const names = Array.isArray(files)
        ? files.map((f, idx) => `[${idx}] ${f.name}`).join(', ')
        : ''
      lines.push(`- Jenis="${jenis}" | Folder="${folder}" | File: ${names || '(kosong)'}`)
    }
  }
  return lines.length > 0 ? lines.join('\n') : '- (Belum ada template di server)'
}

function buildSidandiSystemPrompt(mode, context = {}, role = 'user', templatesCatalogText = '') {
  const proj = context?.activeProject || {}
  const emp = context?.employeesSummary || {}
  const empList =
    Array.isArray(context?.employeesAll) && context.employeesAll.length > 0
      ? context.employeesAll
      : Array.isArray(context?.employeesPreview)
        ? context.employeesPreview
        : []
  const matches = Array.isArray(context?.employeeMatches) ? context.employeeMatches : []
  const projList = Array.isArray(context?.projectsPreview) ? context.projectsPreview : []
  const allowedPages = getAllowedPagesForRole(role)

  const rosterText =
    empList.length > 0
      ? empList
          .slice(0, AI_MAX_PROMPT_EMPLOYEES)
          .map(
            (p, idx) =>
              `${idx + 1}. ${p.nama || '-'} | NIP: ${p.nip || '-'} | Jabatan: ${p.jabatan || '-'} | Unit: ${p.unit || '-'} | Status: ${p.status || '-'}${p.skk ? ` | SKK: ${p.skk}` : ''}${typeof p.pengalamanTahun === 'number' ? ` | Pengalaman: ${p.pengalamanTahun} thn` : ''}`
          )
          .join('\n')
      : 'Tidak ada rincian daftar personil.'

  const matchesText =
    matches.length > 0
      ? matches
          .slice(0, 8)
          .map(
            (m, idx) =>
              `${idx + 1}. ${m.nama} (NIP: ${m.nip || '-'}, Jabatan: ${m.jabatan || '-'}, Unit: ${m.unit || '-'}, Status: ${m.status || '-'}${m.skk ? `, SKK: ${m.skk}` : ''})`
          )
          .join('\n')
      : 'Tidak ada kandidat personil yang cocok langsung.'

  const projectsText =
    projList.length > 0
      ? projList
          .slice(0, AI_MAX_PROMPT_PROJECTS)
          .map(
            (pr, idx) =>
              `${idx + 1}. ${pr.nama || '-'} | Status: ${pr.status || '-'} | Progres: ${pr.progres ?? 0}% | PIC: ${pr.pic || '-'}`
          )
          .join('\n')
      : '-'

  const baseInfo = [
    'Kamu adalah asisten resmi bawaan aplikasi SiDANDI yang sudah terintegrasi penuh dengan navigasi dan pengisian formulir dokumen aplikasi.',
    `Role pengguna saat ini: ${role.toUpperCase()}.`,
    'Kamu bisa membantu membuka halaman dokumen, mengekstrak data SKK, dan mengisi placeholder pada form dokumen SiDANDI.',
    'Jika pengguna bertanya "apakah kamu sudah bisa membuat dokumen?" atau menanyakan kemampuan/daftar dokumen, jawab dengan jelas bahwa kamu bisa menyiapkan dokumen, mengekstrak SKK, dan mengisi placeholder di aplikasi dengan action {"type":"NONE"}. JANGAN mengatakan bahwa kamu tidak memiliki akses ke aplikasi.',
    'JANGAN mengklaim file sudah tersimpan atau terunduh ke komputer sebelum pengguna menjalankan aksi di halaman dokumen.',
    'Jika pengguna mengajukan pertanyaan (seperti "dokumen apa", "apa saja", "apakah kamu bisa", "bagaimana"), jawab pertanyaan tersebut secara langsung dan jelas berdasarkan Katalog Template Dokumen Tersedia dengan action {"type":"NONE"}. JANGAN menyalin frasa aksi seperti "Membuka halaman dokumen dan mengisi placeholder." untuk menjawab pertanyaan.',
    'Jawab dalam Bahasa Indonesia yang singkat, sopan, dan akurat.',
    'JANGAN mengarang data pribadi, NIP, nomor SKK, alamat, atau riwayat yang tidak ada di data berikut. Jika field tidak ada di data pegawai, biarkan kosong atau sebutkan bahwa data belum tersedia.',
    'Jika nama pegawai pada perintah ambigu/tidak lengkap atau jabatan pada prompt tidak sama persis dengan jabatan pegawai, JANGAN langsung melakukan NAVIGATE ke halaman pegawai—jawab dengan action {"type":"NONE"} dan minta konfirmasi atau sebutkan data personil yang ada.',
    `Proyek Aktif: Nama="${proj.nama || '-'}", Status="${proj.status || '-'}", Progres=${proj.progres ?? 0}%, Periode="${proj.periode || '-'}", PIC="${proj.pic || '-'}".`,
    `Daftar Proyek:\n${projectsText}`,
    `Ringkasan Personil: Total=${emp.total ?? 0}, Aktif=${emp.aktif ?? 0}, Cuti=${emp.cuti ?? 0}, Nonaktif=${emp.nonaktif ?? 0}.`,
    `Daftar Personil:\n${rosterText}`,
    `Kandidat Personil Terdeteksi dari Prompt:\n${matchesText}`,
    `Katalog Template Dokumen Tersedia:\n${templatesCatalogText}`,
    '',
    'Kamu WAJIB membalas HANYA dalam objek JSON dengan salah satu pola berikut:',
    '1) Tanya jawab atau klarifikasi: {"reply":"Ya, saya bisa membantu menyiapkan dokumen, mengekstrak data SKK, dan mengisi placeholder pada form dokumen SiDANDI.","action":{"type":"NONE"}}',
    '2) Navigasi halaman atas perintah langsung: {"reply":"Membuka halaman Data Pegawai…","action":{"type":"NAVIGATE","page":"pegawai"}}',
    '3) Siapkan & langsung generate dokumen/referensi atas perintah langsung: {"reply":"Menyiapkan, mengekstrak data CV, dan men-generate dokumen Referensi…","action":{"type":"PREPARE_DOCUMENT","jenis":"Referensi","folder":"<folder template referensi>","fileName":"<nama template referensi>","skkFolder":"<nama subfolder CV untuk ekstraksi>","placeholders":{"nama":"<nama tenaga ahli>"},"autoSave":true}}',
    `Nilai "page" yang valid untuk role ${role.toUpperCase()}: ${allowedPages.map((p) => `"${p}"`).join(', ')}.`,
    'Gunakan "PREPARE_DOCUMENT" HANYA ketika pengguna memberi perintah eksplisit untuk menyiapkan, membuatkan, mengekstrak SKK, atau mengisi dokumen/referensi. Cocokkan "jenis", "folder", "fileName", dan "skkFolder" dengan katalog di atas.',
    'ATURAN WAJIB UNTUK DOKUMEN REFERENSI: Pembuatan Referensi membutuhkan (A) Sumber Folder CV (subfolder dari Jenis="CV" pada katalog untuk ekstraksi data proyek/SKK -> field "skkFolder") dan (B) Template Referensi (folder & nama file dari Jenis="Referensi" pada katalog -> field "folder" & "fileName").',
    'Jika pengguna hanya menyebut "dari folder cv" secara umum (tanpa menyebut nama subfolder CV spesifik) ATAU belum menyebut template Referensi mana yang dipilih (sementara di katalog tersedia lebih dari 1 pilihan), JANGAN langsung mengeluarkan PREPARE_DOCUMENT dengan folder default! Balas dengan action {"type":"NONE"} lalu BERTANYA BALIK secara sopan sambil mengirimkan daftar bernomor: (1) Daftar Folder CV yang tersedia untuk diekstrak, dan (2) Daftar Template Referensi yang tersedia, lalu minta pengguna memilih keduanya.',
    'Jika pada pesan berikutnya pengguna membalas dengan nomor atau nama Folder CV dan Template Referensi pilihannya, gabungkan dengan nama tenaga ahli dari pesan sebelumnya lalu keluarkan action "PREPARE_DOCUMENT" lengkap dengan "folder", "fileName", "skkFolder", "placeholders", dan "autoSave":true.',
  ].join('\n')

  if (mode === 'dokumen') {
    return `${baseInfo}\nFokus: administrasi dokumen, SKK, pemilihan template, dan pengisian placeholder personil.`
  }
  if (mode === 'proyek') {
    return `${baseInfo}\nFokus: ringkasan progres proyek dan kesiapan tim lapangan.`
  }
  return baseInfo
}

async function checkOllamaStatus() {
  try {
    const r = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      headers: getOllamaHeaders(),
      signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) {
      return { online: false, model: OLLAMA_MODEL, hasModel: false, models: [] }
    }
    const data = await r.json()
    const models = Array.isArray(data?.models)
      ? data.models.map((m) => String(m?.name || '')).filter(Boolean)
      : []
    const hasModel = models.some(
      (name) => name === OLLAMA_MODEL || name.startsWith(`${OLLAMA_MODEL}:`)
    )
    return { online: true, model: OLLAMA_MODEL, hasModel, models }
  } catch {
    return { online: false, model: OLLAMA_MODEL, hasModel: false, models: [] }
  }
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
        if (!fileEntry.isFile()) continue
        if (fileEntry.name.startsWith('.') || fileEntry.name.startsWith('~$')) continue
        if (!fileEntry.name.toLowerCase().endsWith('.docx')) continue

        const relId = encodeBase64Url(`${jenisName}/${folderName}/${fileEntry.name}`)
        docxItems.push({
          name: fileEntry.name.replace(/\.docx$/i, ''),
          fileName: fileEntry.name,
          url: `/api/templates/file?id=${relId}`,
        })
      }

      docxItems.sort((a, b) => a.name.localeCompare(b.name, 'id'))
      tree[jenisName][folderName] = docxItems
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

async function convertDocxWithWord(docxBuffer) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-pdf-'))
  const docxPath = path.join(tempDir, 'input.docx')
  const pdfPath = path.join(tempDir, 'output.pdf')
  const psPath = path.join(tempDir, 'convert.ps1')

  try {
    await fsp.writeFile(docxPath, docxBuffer)

    const psScript = `
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open('${docxPath.replace(/'/g, "''")}', $false, $true)
  # 17 = wdExportFormatPDF
  $doc.ExportAsFixedFormat('${pdfPath.replace(/'/g, "''")}', 17)
} finally {
  if ($doc -ne $null) {
    try { $doc.Close($false) } catch {}
  }
  if ($word -ne $null) {
    try { $word.Quit() } catch {}
  }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
    await fsp.writeFile(psPath, psScript, 'utf8')

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
      { timeout: 60000 }
    )

    return await fsp.readFile(pdfPath)
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

// ----- Konversi DOCX -> PDF -----
// Windows: Microsoft Word (COM). Linux/Docker/Render: LibreOffice headless (soffice).
// LibreOffice tidak bisa dijalankan paralel dengan profil yang sama, jadi konversi diantrekan satu per satu.
const PDF_TIMEOUT_MS = envInt('PDF_TIMEOUT_SECONDS', 60, 10, 300) * 1000
const PDF_MAX_QUEUE = envInt('PDF_MAX_QUEUE', 6, 1, 50)
const PDF_CACHE_MAX_BYTES = envInt('PDF_CACHE_MB', 40, 0, 512) * 1024 * 1024
const LO_PROFILE_DIR = path.join(os.tmpdir(), 'sidandi-lo-profile')
let pdfEngine = null // 'word' | 'libreoffice' | null
let pdfEngineVersion = ''
let sofficeBin = 'soffice'
let pdfQueue = Promise.resolve()
let pdfQueueLength = 0
const pdfCache = new Map() // sha1(docx) -> Buffer; urutan Map = LRU
let pdfCacheBytes = 0

async function detectPdfEngine() {
  if (process.platform === 'win32' && String(process.env.PDF_ENGINE || '').toLowerCase() !== 'libreoffice') {
    pdfEngine = 'word'
    pdfEngineVersion = 'Microsoft Word (COM)'
    return
  }
  const candidates = [
    process.env.SOFFICE_PATH,
    'soffice',
    'libreoffice',
    '/usr/bin/soffice',
    '/opt/libreoffice/program/soffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  ].filter(Boolean)
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 30000 })
      sofficeBin = bin
      pdfEngine = 'libreoffice'
      pdfEngineVersion = String(stdout).trim().split('\n')[0]
      return
    } catch {
      // coba kandidat berikutnya
    }
  }
  pdfEngine = null
}

async function convertDocxWithLibreOffice(docxBuffer) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-pdf-'))
  const inPath = path.join(tempDir, 'input.docx')
  try {
    await fsp.writeFile(inPath, docxBuffer)
    await execFileAsync(
      sofficeBin,
      [
        `-env:UserInstallation=${pathToFileURL(LO_PROFILE_DIR).href}`,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        '--nologo',
        '--convert-to',
        'pdf:writer_pdf_Export',
        '--outdir',
        tempDir,
        inPath,
      ],
      { timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL', env: { ...process.env, HOME: process.env.HOME || os.tmpdir() } }
    )
    return await fsp.readFile(path.join(tempDir, 'input.pdf'))
  } catch (err) {
    // Profil bisa rusak bila proses dimatikan paksa: hapus agar dibuat ulang pada konversi berikutnya.
    await fsp.rm(LO_PROFILE_DIR, { recursive: true, force: true }).catch(() => {})
    throw err
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function convertDocxBufferToPdfBuffer(docxBuffer) {
  if (!pdfEngine) {
    throw Object.assign(new Error('Server tidak memiliki mesin konversi PDF (Microsoft Word atau LibreOffice).'), {
      statusCode: 501,
    })
  }
  const key = crypto.createHash('sha1').update(docxBuffer).digest('hex')
  const hit = pdfCache.get(key)
  if (hit) {
    pdfCache.delete(key)
    pdfCache.set(key, hit)
    return hit
  }
  if (pdfQueueLength >= PDF_MAX_QUEUE) {
    throw Object.assign(new Error('Server sedang memproses banyak PDF. Coba lagi sebentar lagi.'), { statusCode: 503 })
  }
  pdfQueueLength += 1
  const job = pdfQueue.then(() =>
    pdfEngine === 'word' ? convertDocxWithWord(docxBuffer) : convertDocxWithLibreOffice(docxBuffer)
  )
  pdfQueue = job.catch(() => {})
  try {
    const pdf = await job
    if (pdf.length <= PDF_CACHE_MAX_BYTES / 2) {
      pdfCache.set(key, pdf)
      pdfCacheBytes += pdf.length
      for (const [k, v] of pdfCache) {
        if (pdfCacheBytes <= PDF_CACHE_MAX_BYTES) break
        pdfCache.delete(k)
        pdfCacheBytes -= v.length
      }
    }
    return pdf
  } catch (err) {
    if (err && err.killed) {
      throw Object.assign(new Error('Konversi PDF melebihi batas waktu.'), { statusCode: 504 })
    }
    throw err
  } finally {
    pdfQueueLength -= 1
  }
}

const DIST_DIR = path.join(ROOT_DIR, 'dist')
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
  const type = STATIC_TYPES[ext]
  if (!type) return false

  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
  const immutable = rel.startsWith('assets/')
  const headers = {
    'Content-Type': type,
    ETag: etag,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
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
    engine: pdfEngine,
    version: pdfEngineVersion,
    queueLength: pdfQueueLength,
    maxQueue: PDF_MAX_QUEUE,
  }),
  getSessionStats: () => ({
    inMemorySessions: SESSIONS.size,
    onlineUsers: ONLINE_USERS.size,
    activeLoginLockouts: LOGIN_FAILS.size,
    aiRateLimits: AI_LAST_REQUEST_AT.size,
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
            clientType: r.client_type === 'mobile' ? 'mobile' : 'web',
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
        clientType: sess.clientType === 'mobile' ? 'mobile' : 'web',
        createdAt: '',
        expiresAt: new Date(sess.expiresAt).toISOString(),
        isCurrentSession: Boolean(currentHash && tokenHash === currentHash),
      })
    }
    return { source: 'memory', items }
  },
  revokeSessionByPrefix: async (prefix) => {
    const cleanPrefix = String(prefix || '').trim().toLowerCase()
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
  checkOllamaStatus,
})

const dashboardModule = createDashboardModule({
  requireIdentity,
  resolveRequestCompanyContext,
  sendJson,
  getDbPool: () => dbPool,
  activityLogsFile: ACTIVITY_LOGS_FILE,
  getStorageModes: () => ({
    templates: r2Client ? 'r2' : 'local',
    pdfEngine: pdfEngine || 'none',
  }),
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

  // Selama layanan belum siap (atau gagal start), jawab dengan status yang bisa dibaca.
  // /api/health selalu bisa dibuka: 503 saat "starting", 200 dengan ok:false + penyebab saat "failed".
  if (bootState !== 'ready') {
    const detail = bootState === 'failed' ? (process.env.HIDE_BOOT_ERROR === '1' ? 'Lihat log server.' : bootError) : ''
    if (pathname === '/api/health') {
      sendJson(res, bootState === 'failed' ? 200 : 503, {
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

    if (pathname === '/api/dashboard/summary') {
      if (await dashboardModule.handle(req, res, pathname)) return
    }

    if (pathname === '/api/ttd/list') {
      if (!(await requireIdentity(req, res))) return
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/list' })
        return
      }
      const items = await listTtdItems()
      sendJson(res, 200, { ok: true, items })
      return
    }

    if (pathname === '/api/ttd/upload') {
      if (!(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan mengelola TTD.'))) return
      if (req.method !== 'PUT' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/upload' })
        return
      }
      const rawName = String(parsedUrl.searchParams.get('name') || '').trim()
      const name = sanitizeTtdNameServer(rawName)
      if (!name) {
        sendJson(res, 400, { error: 'Parameter name wajib diisi.' })
        return
      }
      const rawKey = String(parsedUrl.searchParams.get('key') || '').trim()
      const key =
        rawKey.startsWith(TTD_PREFIX) && !rawKey.includes('..')
          ? rawKey
          : buildTtdKey(name)

      const fileBuffer = await readRawBody(req, 5 * 1024 * 1024)
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'File gambar TTD kosong.' })
        return
      }
      // Validasi PNG signature (89 50 4E 47 0D 0A 1A 0A)
      const isPng =
        fileBuffer.length >= 8 &&
        fileBuffer[0] === 0x89 &&
        fileBuffer[1] === 0x50 &&
        fileBuffer[2] === 0x4e &&
        fileBuffer[3] === 0x47
      if (!isPng) {
        sendJson(res, 400, { error: 'File tanda tangan harus berformat PNG (.png) yang valid.' })
        return
      }

      await saveTtdBuffer(name, key, fileBuffer)
      sendJson(res, 200, {
        ok: true,
        name,
        key,
        url: `/api/ttd/file?key=${encodeURIComponent(key)}`,
      })
      return
    }

    if (pathname === '/api/ttd/file') {
      if (!(await requireIdentity(req, res))) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/file' })
        return
      }
      const key = String(parsedUrl.searchParams.get('key') || '').trim()
      if (!isValidScopedR2Key(key, TTD_PREFIX)) {
        sendJson(res, 400, { error: 'Key TTD tidak valid.' })
        return
      }
      const buf = await getTtdBufferByKey(key)
      if (!buf) {
        sendJson(res, 404, { error: 'File tanda tangan tidak ditemukan.' })
        return
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': buf.length,
      })
      if (req.method === 'HEAD') return res.end()
      res.end(buf)
      return
    }

    if (pathname === '/api/employees' || pathname.startsWith('/api/employees/')) {
      await handleEmployeesRequest(req, res, pathname, parsedUrl)
      return
    }

    if (pathname === '/api/projects' || pathname.startsWith('/api/projects/')) {
      await handleProjectsRequest(req, res, pathname)
      return
    }

    if (pathname === '/api/master-jabatan' || pathname.startsWith('/api/master-jabatan/')) {
      await handleMasterJabatanRequest(req, res, pathname)
      return
    }

    if (pathname === '/api/master-perusahaan' || pathname.startsWith('/api/master-perusahaan/')) {
      await handleMasterPerusahaanRequest(req, res, pathname)
      return
    }

    if (pathname === '/api/timesheets') {
      await handleTimesheetsRequest(req, res, pathname, parsedUrl)
      return
    }

    if (pathname === '/api/archive' || pathname.startsWith('/api/archive/')) {
      await handleArchiveRequest(req, res, pathname, parsedUrl)
      return
    }

    // Profil pengguna sendiri: GET & PUT /api/profile
    if (pathname === '/api/profile') {
      const identity = await requireIdentity(req, res)
      if (!identity) return

      if (req.method === 'GET') {
        if (dbPool) {
          const { rows } = await dbPool.query(
            'select username, role, nama_lengkap, created_at from accounts where lower(username) = lower($1) limit 1',
            [identity.username]
          )
          const r = rows[0]
          sendJson(res, 200, {
            ok: true,
            profile: {
              username: r?.username || identity.username,
              role: r?.role || identity.role,
              namaLengkap: r?.nama_lengkap || identity.namaLengkap || '',
              createdAt: r?.created_at || null,
            },
          })
          return
        }
        const accounts = await loadAccountsFile()
        const acc = accounts[identity.username]
        sendJson(res, 200, {
          ok: true,
          profile: {
            username: identity.username,
            role: acc?.role || identity.role,
            namaLengkap: acc?.namaLengkap || identity.namaLengkap || '',
            createdAt: acc?.createdAt || null,
          },
        })
        return
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 64 * 1024)
        let body = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}')
        } catch {
          sendJson(res, 400, { error: 'Body JSON tidak valid.' })
          return
        }

        const namaLengkap = String(body.namaLengkap ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
        const currentPassword = String(body.currentPassword || '')
        const newPassword = String(body.newPassword || '')

        if (newPassword) {
          if (!currentPassword) {
            sendJson(res, 400, { error: 'Masukkan password saat ini untuk mengganti password.' })
            return
          }
          if (newPassword.length < MIN_PASSWORD_LENGTH) {
            sendJson(res, 400, { error: `Password baru minimal ${MIN_PASSWORD_LENGTH} karakter.` })
            return
          }
        }

        if (dbPool) {
          const { rows } = await dbPool.query(
            'select username, role, nama_lengkap, salt, hash, created_at from accounts where lower(username) = lower($1) limit 1',
            [identity.username]
          )
          const acc = rows[0]
          if (!acc) {
            sendJson(res, 404, { error: 'Akun tidak ditemukan.' })
            return
          }
          if (newPassword) {
            if (!verifyPassword(currentPassword, acc)) {
              sendJson(res, 400, { error: 'Password saat ini tidak sesuai.' })
              return
            }
            const nextCred = hashPassword(newPassword)
            await dbPool.query(
              'update accounts set nama_lengkap = $1, salt = $2, hash = $3 where username = $4',
              [namaLengkap, nextCred.salt, nextCred.hash, acc.username]
            )
          } else {
            await dbPool.query('update accounts set nama_lengkap = $1 where username = $2', [
              namaLengkap,
              acc.username,
            ])
          }
          const token = getBearerToken(req)
          if (token) {
            const s = SESSIONS.get(hashToken(token))
            if (s) s.namaLengkap = namaLengkap
          }
          sendJson(res, 200, {
            ok: true,
            profile: {
              username: acc.username,
              role: acc.role,
              namaLengkap,
              createdAt: acc.created_at || null,
            },
          })
          return
        }

        const result = await withFileLock(ACCOUNTS_FILE, async () => {
          const accounts = await loadAccountsFile()
          const acc = accounts[identity.username]
          if (!acc) return { status: 404, error: 'Akun tidak ditemukan.' }
          if (newPassword) {
            if (!verifyPassword(currentPassword, acc)) {
              return { status: 400, error: 'Password saat ini tidak sesuai.' }
            }
            const nextCred = hashPassword(newPassword)
            acc.salt = nextCred.salt
            acc.hash = nextCred.hash
          }
          acc.namaLengkap = namaLengkap
          await writeJsonAtomic(ACCOUNTS_FILE, accounts)
          return {
            status: 200,
            profile: {
              username: identity.username,
              role: acc.role,
              namaLengkap,
              createdAt: acc.createdAt || null,
            },
          }
        })
        if (result.status !== 200) {
          sendJson(res, result.status, { error: result.error })
          return
        }
        sendJson(res, 200, { ok: true, profile: result.profile })
        return
      }

      sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/profile' })
      return
    }

    // 2FA Self-Service untuk Profil pengguna: /api/profile/2fa* & /api/profile/trusted-devices
    if (pathname.startsWith('/api/profile/2fa') || pathname === '/api/profile/trusted-devices') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }

      if (req.method === 'GET' && pathname === '/api/profile/2fa') {
        const policy = await getRoleAuthPolicy(identity.role)
        const rec = await getUser2faRecord(identity.username)
        const { rows: devices } = await dbPool.query(
          `select id, device_label, expires_at, last_used_at, created_at
             from trusted_devices
            where lower(username) = lower($1) and expires_at > now()
            order by last_used_at desc`,
          [identity.username]
        )
        sendJson(res, 200, {
          ok: true,
          enabled: Boolean(rec?.enabled),
          enabledAt: rec?.enabled_at || null,
          policy: policy.totpPolicy,
          trustDays: policy.trustDays,
          trustedDevices: devices.map((d) => ({
            id: d.id,
            deviceLabel: d.device_label || 'Perangkat',
            expiresAt: d.expires_at,
            lastUsedAt: d.last_used_at,
            createdAt: d.created_at,
          })),
        })
        return
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/setup') {
        const existing2fa = await getUser2faRecord(identity.username)
        if (existing2fa?.enabled) {
          sendJson(res, 400, {
            error: '2FA sudah aktif. Nonaktifkan 2FA dengan konfirmasi password terlebih dahulu sebelum mengatur ulang.',
          })
          return
        }
        const secret = generateTotpSecret()
        const storedSecret = encryptSecretAtRest(secret)
        await dbPool.query(
          `insert into user_2fa (username, totp_secret, enabled, updated_at)
           values ($1, $2, false, now())
           on conflict (username) do update
             set totp_secret = excluded.totp_secret, enabled = false, enabled_at = null, updated_at = now()`,
          [identity.username, storedSecret]
        )
        sendJson(res, 200, {
          ok: true,
          secret,
          otpauthUri: buildOtpAuthUri(identity.username, secret),
        })
        return
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/verify') {
        const raw = await readRawBody(req, 16 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const code = String(body.code || '').trim()
        const rec = await getUser2faRecord(identity.username)
        if (!rec?.totp_secret) {
          sendJson(res, 400, { error: 'Silakan mulai pengaturan 2FA terlebih dahulu.' })
          return
        }
        if (!verifyTotpCode(rec.totp_secret, code)) {
          sendJson(res, 400, { error: 'Kode 6 digit tidak sesuai. Pastikan jam perangkat akurat dan coba lagi.' })
          return
        }
        await dbPool.query(
          'update user_2fa set enabled = true, enabled_at = now(), updated_at = now() where username = $1',
          [rec.username]
        )
        sendJson(res, 200, { ok: true, enabled: true })
        return
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/disable') {
        const raw = await readRawBody(req, 16 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const currentPassword = String(body.currentPassword || '')
        const acc = await getAccount(identity.username)
        if (!acc || !verifyPassword(currentPassword, acc)) {
          sendJson(res, 400, { error: 'Password saat ini tidak sesuai.' })
          return
        }
        await dbPool.query('delete from user_2fa where lower(username) = lower($1)', [identity.username])
        await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [identity.username])
        sendJson(res, 200, { ok: true, enabled: false })
        return
      }

      if (req.method === 'DELETE' && pathname === '/api/profile/trusted-devices') {
        await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [identity.username])
        sendJson(res, 200, { ok: true })
        return
      }
    }

    // Kebijakan Autentikasi Seluruh Role (khusus DEV): /api/auth/policies & /api/auth/users/:username/reset-2fa
    if (pathname === '/api/auth/policies') {
      const identity = await requireRole(req, res, ['dev'], 'Forbidden: hanya DEV yang dapat mengatur kebijakan autentikasi.')
      if (!identity) return
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }

      if (req.method === 'GET') {
        const { rows: polRows } = await dbPool.query(
          'select role, totp_policy, trust_days, updated_at, updated_by from auth_role_policies order by role asc'
        )
        const { rows: userRows } = await dbPool.query(`
          select a.username, a.nama_lengkap, a.role,
                 coalesce(u.enabled, false) as totp_enabled,
                 u.enabled_at,
                 (select count(*)::int from trusted_devices td
                   where td.username = a.username and td.expires_at > now()) as trusted_count
            from accounts a
            left join user_2fa u on u.username = a.username
           order by a.role asc, a.username asc
        `)
        sendJson(res, 200, {
          ok: true,
          policies: polRows.map((p) => ({
            role: p.role,
            totpPolicy: p.totp_policy,
            trustDays: Number(p.trust_days || 30),
            updatedAt: p.updated_at,
            updatedBy: p.updated_by,
          })),
          users: userRows.map((u) => ({
            username: u.username,
            namaLengkap: u.nama_lengkap || '',
            role: u.role,
            totpEnabled: Boolean(u.totp_enabled),
            enabledAt: u.enabled_at || null,
            trustedDeviceCount: Number(u.trusted_count || 0),
          })),
        })
        return
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const role = String(body.role || '').toLowerCase()
        const totpPolicy = String(body.totpPolicy || '').toLowerCase()
        const trustDays = Math.min(90, Math.max(1, Math.round(Number(body.trustDays) || 30)))

        if (!['dev', 'admin', 'user'].includes(role)) {
          sendJson(res, 400, { error: 'Role tidak valid (dev, admin, user).' })
          return
        }
        if (!['off', 'new_device', 'always'].includes(totpPolicy)) {
          sendJson(res, 400, { error: 'Kebijakan 2FA tidak valid (off, new_device, always).' })
          return
        }
        await dbPool.query(
          `insert into auth_role_policies (role, totp_policy, trust_days, updated_at, updated_by)
           values ($1, $2, $3, now(), $4)
           on conflict (role) do update
             set totp_policy = excluded.totp_policy,
                 trust_days = excluded.trust_days,
                 updated_at = now(),
                 updated_by = excluded.updated_by`,
          [role, totpPolicy, trustDays, identity.username]
        )
        sendJson(res, 200, { ok: true, policy: { role, totpPolicy, trustDays } })
        return
      }
    }

    const reset2faMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/reset-2fa$/)
    if (reset2faMatch && req.method === 'POST') {
      const identity = await requireRole(req, res, ['dev'], 'Forbidden: hanya DEV yang dapat mereset 2FA pengguna.')
      if (!identity) return
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }
      const targetUser = decodeURIComponent(reset2faMatch[1])
      await dbPool.query('delete from user_2fa where lower(username) = lower($1)', [targetUser])
      await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [targetUser])
      sendJson(res, 200, { ok: true, username: targetUser })
      return
    }

    // Konteks Perusahaan Aktif & Role Efektif (Tahap 1 & 2)
    if (req.method === 'GET' && pathname === '/api/companies/context') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const ctx = await resolveRequestCompanyContext(req, identity)
      sendJson(res, 200, {
        ok: true,
        activeCompanyId: ctx.activeCompanyId,
        activeCompanyCode: ctx.activeCompanyCode,
        activeCompanyName: ctx.activeCompanyName,
        baseRole: ctx.baseRole,
        effectiveRole: ctx.effectiveRole,
        elevatedUntil: ctx.elevatedUntil,
        memberships: ctx.memberships,
      })
      return
    }

    // Matriks Akses Perusahaan & Role per Akun (khusus DEV)
    if (pathname === '/api/auth/company-access') {
      const identity = await requireRole(req, res, ['dev'], 'Forbidden: hanya DEV yang dapat mengatur akses perusahaan.')
      if (!identity) return
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }

      if (req.method === 'GET') {
        const companies = await listActiveCompanies()
        const { rows: accRows } = await dbPool.query(
          'select username, nama_lengkap, role from accounts order by role asc, username asc'
        )
        const { rows: mapRows } = await dbPool.query(
          'select username, company_id, role from account_companies'
        )
        const mapByUser = new Map()
        for (const m of mapRows) {
          const rec = mapByUser.get(m.username) || {}
          rec[m.company_id] = m.role
          mapByUser.set(m.username, rec)
        }
        sendJson(res, 200, {
          ok: true,
          companies,
          accounts: accRows.map((a) => ({
            username: a.username,
            namaLengkap: a.nama_lengkap || '',
            globalRole: a.role,
            companyRoles: mapByUser.get(a.username) || {},
          })),
        })
        return
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const targetUser = normalizeUsername(body.username)
        const companyRoles = body.companyRoles && typeof body.companyRoles === 'object' ? body.companyRoles : null
        if (!targetUser || !companyRoles) {
          sendJson(res, 400, { error: 'Data username dan companyRoles wajib diisi.' })
          return
        }
        const entries = Object.entries(companyRoles).filter(
          ([cid, r]) => ['nkp', 'phl'].includes(cid) && ['dev', 'admin', 'user'].includes(String(r))
        )
        if (entries.length === 0) {
          sendJson(res, 400, { error: 'Setiap akun minimal harus memiliki akses ke 1 perusahaan.' })
          return
        }

        await dbPool.query('delete from account_companies where lower(username) = lower($1)', [targetUser])
        for (const [cid, r] of entries) {
          await dbPool.query(
            `insert into account_companies (username, company_id, role)
             select username, $2, $3 from accounts where lower(username) = lower($1)
             on conflict (username, company_id) do update set role = excluded.role`,
            [targetUser, cid, String(r)]
          )
        }
        sendJson(res, 200, { ok: true, username: targetUser })
        return
      }
    }

    // Tahap 2: Request Sesi Role Admin Sementara (JIT Elevation, 1..1440 menit)
    if (pathname === '/api/auth/elevations' || pathname.startsWith('/api/auth/elevations/')) {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }

      if (req.method === 'GET' && pathname === '/api/auth/elevations') {
        const isDevUser = identity.role === 'dev'
        const { rows } = isDevUser
          ? await dbPool.query(
              `select r.*, a.nama_lengkap, c.code as company_code, c.name as company_name
                 from role_elevation_requests r
                 join accounts a on a.username = r.username
                 join companies c on c.id = r.company_id
                order by case when r.status = 'pending' then 0 else 1 end, r.created_at desc
                limit 150`
            )
          : await dbPool.query(
              `select r.*, a.nama_lengkap, c.code as company_code, c.name as company_name
                 from role_elevation_requests r
                 join accounts a on a.username = r.username
                 join companies c on c.id = r.company_id
                where lower(r.username) = lower($1)
                order by r.created_at desc
                limit 50`,
              [identity.username]
            )

        const nowMs = Date.now()
        sendJson(res, 200, {
          ok: true,
          items: rows.map((r) => {
            const untilMs = r.elevated_until ? new Date(r.elevated_until).getTime() : 0
            return {
              id: r.id,
              username: r.username,
              namaLengkap: r.nama_lengkap || r.username,
              companyId: r.company_id,
              companyCode: r.company_code,
              companyName: r.company_name,
              requestedMinutes: Number(r.requested_minutes || 60),
              approvedMinutes: r.approved_minutes ? Number(r.approved_minutes) : null,
              reason: r.reason || '',
              status: r.status,
              isActiveNow: r.status === 'approved' && untilMs > nowMs,
              elevatedUntil: r.elevated_until || null,
              decidedBy: r.decided_by || null,
              createdAt: r.created_at,
              resolvedAt: r.resolved_at || null,
            }
          }),
        })
        return
      }

      if (req.method === 'POST' && pathname === '/api/auth/elevations') {
        if (identity.role === 'dev') {
          sendJson(res, 400, { error: 'Role DEV sudah memiliki akses penuh tanpa perlu eskalasi sementara.' })
          return
        }
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const ctx = await resolveRequestCompanyContext(req, identity, String(body.companyId || ''))
        const membership = ctx.memberships.find((m) => m.companyId === ctx.activeCompanyId)
        if (!membership || membership.baseRole !== 'user') {
          sendJson(res, 400, { error: 'Anda sudah memiliki hak Admin pada perusahaan yang dipilih.' })
          return
        }
        const requestedMinutes = Math.round(Number(body.requestedMinutes) || 0)
        if (!Number.isFinite(requestedMinutes) || requestedMinutes < 1 || requestedMinutes > 1440) {
          sendJson(res, 400, { error: 'Durasi harus antara 1 menit hingga 1440 menit (maks. 24 jam).' })
          return
        }
        const reason = String(body.reason || '').trim().slice(0, 400)
        if (!reason) {
          sendJson(res, 400, { error: 'Alasan pengajuan akses Admin sementara wajib diisi.' })
          return
        }

        const { rows: existingPending } = await dbPool.query(
          `select id from role_elevation_requests
            where lower(username) = lower($1) and company_id = $2 and status = 'pending'
            limit 1`,
          [identity.username, ctx.activeCompanyId]
        )
        if (existingPending.length > 0) {
          sendJson(res, 409, { error: 'Anda masih memiliki pengajuan yang menunggu persetujuan DEV pada perusahaan ini.' })
          return
        }

        const id = crypto.randomUUID()
        const { rows } = await dbPool.query(
          `insert into role_elevation_requests (id, username, company_id, requested_minutes, reason, status)
           values ($1, $2, $3, $4, $5, 'pending')
           returning *`,
          [id, identity.username, ctx.activeCompanyId, requestedMinutes, reason]
        )
        sendJson(res, 201, { ok: true, item: rows[0] })
        return
      }

      const elMatch = pathname.match(/^\/api\/auth\/elevations\/([^/]+)$/)
      if (elMatch && req.method === 'PATCH') {
        if (identity.role !== 'dev') {
          sendJson(res, 403, { error: 'Forbidden: hanya DEV yang dapat menyetujui, menolak, atau mencabut akses Admin sementara.' })
          return
        }
        const elId = decodeURIComponent(elMatch[1])
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const action = String(body.action || '').trim().toLowerCase()
        if (!['approve', 'reject', 'revoke'].includes(action)) {
          sendJson(res, 400, { error: 'Aksi tidak valid (approve, reject, revoke).' })
          return
        }

        const { rows: found } = await dbPool.query(
          'select * from role_elevation_requests where id = $1 limit 1',
          [elId]
        )
        if (found.length === 0) {
          sendJson(res, 404, { error: 'Permintaan eskalasi tidak ditemukan.' })
          return
        }
        const rec = found[0]

        if (action === 'approve') {
          const rawApproved = body.approvedMinutes !== undefined ? Math.round(Number(body.approvedMinutes)) : Number(rec.requested_minutes)
          const approvedMinutes = Math.min(1440, Math.max(1, Number.isFinite(rawApproved) ? rawApproved : Number(rec.requested_minutes)))
          const elevatedUntil = new Date(Date.now() + approvedMinutes * 60 * 1000)
          const { rows: updated } = await dbPool.query(
            `update role_elevation_requests
                set status = 'approved',
                    approved_minutes = $1,
                    elevated_until = $2,
                    decided_by = $3,
                    resolved_at = now()
              where id = $4
              returning *`,
            [approvedMinutes, elevatedUntil, identity.username, elId]
          )
          sendJson(res, 200, { ok: true, item: updated[0] })
          return
        }

        if (action === 'revoke') {
          const { rows: updated } = await dbPool.query(
            `update role_elevation_requests
                set status = 'revoked',
                    elevated_until = now(),
                    decided_by = $1,
                    resolved_at = now()
              where id = $2
              returning *`,
            [identity.username, elId]
          )
          sendJson(res, 200, { ok: true, item: updated[0] })
          return
        }

        const { rows: updated } = await dbPool.query(
          `update role_elevation_requests
              set status = 'rejected',
                  decided_by = $1,
                  resolved_at = now()
            where id = $2
            returning *`,
          [identity.username, elId]
        )
        sendJson(res, 200, { ok: true, item: updated[0] })
        return
      }
    }

    if (pathname === '/api/cv-values') {
      const identity = await requireIdentity(req, res)
      if (!identity) return

      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return
      }

      if (req.method === 'GET') {
        const { rows } = await dbPool.query(
          'select folder, file_name, employee_id, values_json from cv_drafts where username = $1',
          [identity.username]
        )
        sendJson(res, 200, {
          ok: true,
          folder: rows[0]?.folder ?? '',
          fileName: rows[0]?.file_name ?? '',
          employeeId: rows[0]?.employee_id ?? null,
          values: rows[0]?.values_json ?? {},
        })
        return
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 512 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        await dbPool.query(
          `insert into cv_drafts (username, folder, file_name, employee_id, values_json, updated_at)
           values ($1, $2, $3, $4, $5::jsonb, now())
           on conflict (username) do update set
             folder = excluded.folder,
             file_name = excluded.file_name,
             employee_id = excluded.employee_id,
             values_json = excluded.values_json,
             updated_at = now()`,
          [
            identity.username,
            String(body?.folder ?? ''),
            String(body?.fileName ?? ''),
            body?.employeeId ? String(body.employeeId) : null,
            JSON.stringify(body?.values ?? {}),
          ]
        )
        sendJson(res, 200, { ok: true })
        return
      }

      sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/cv-values' })
      return
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const raw = await readRawBody(req, 16 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = normalizeUsername(body.username)
      const password = String(body.password || '')
      if (!body.username || !password) {
        sendJson(res, 400, { error: 'Username dan password wajib diisi.' })
        return
      }
      const failKey = `${getClientIp(req)}|${username}`
      const fail = LOGIN_FAILS.get(failKey)
      if (fail?.until && fail.until > Date.now()) {
        sendJson(res, 429, { error: 'Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.' })
        return
      }
      const account = await getAccount(username)
      const ok = verifyPassword(password, account || DUMMY_ACCOUNT) && !!account
      if (!ok) {
        const count = (fail?.count || 0) + 1
        if (LOGIN_FAILS.size >= MAX_LOGIN_FAIL_ENTRIES) {
          const oldest = LOGIN_FAILS.keys().next().value
          if (oldest !== undefined) LOGIN_FAILS.delete(oldest)
        }
        LOGIN_FAILS.set(failKey, {
          count,
          until: count >= LOGIN_MAX_FAILS ? Date.now() + LOGIN_LOCK_MS : 0,
        })
        sendJson(res, 401, { error: 'Username atau password tidak sesuai.' })
        return
      }
      LOGIN_FAILS.delete(failKey)

      // Evaluasi kebijakan 2FA & Trusted Device sesuai role
      const rolePolicy = await getRoleAuthPolicy(account.role)
      const user2fa = await getUser2faRecord(username)
      const totpEnabled = Boolean(user2fa?.enabled && user2fa?.totp_secret)
      const policyNeeds2fa = rolePolicy.totpPolicy === 'always' || rolePolicy.totpPolicy === 'new_device'
      const requires2faSetup = policyNeeds2fa && !totpEnabled

      let issuedDeviceToken = null
      if (policyNeeds2fa && totpEnabled) {
        const clientDeviceToken = String(body.deviceToken || '').trim()
        const trusted =
          rolePolicy.totpPolicy === 'new_device' &&
          (await isTrustedDeviceForUser(username, clientDeviceToken))

        if (!trusted) {
          const totpCode = String(body.totpCode || '').trim()
          if (!totpCode) {
            sendJson(res, 200, {
              ok: false,
              require2fa: true,
              allowTrustDevice: rolePolicy.totpPolicy === 'new_device',
              trustDays: rolePolicy.trustDays,
              message:
                rolePolicy.totpPolicy === 'new_device'
                  ? 'Perangkat baru terdeteksi. Masukkan kode 6 digit dari aplikasi Authenticator Anda.'
                  : 'Masukkan kode 6 digit dari aplikasi Authenticator Anda.',
            })
            return
          }
          const validTotp = verifyTotpCode(user2fa.totp_secret, totpCode)
          if (!validTotp) {
            const count = (fail?.count || 0) + 1
            LOGIN_FAILS.set(failKey, {
              count,
              until: count >= LOGIN_MAX_FAILS ? Date.now() + LOGIN_LOCK_MS : 0,
            })
            sendJson(res, 401, { error: 'Kode 2FA tidak valid atau sudah kedaluwarsa.' })
            return
          }
          if (body.trustDevice && rolePolicy.totpPolicy === 'new_device') {
            issuedDeviceToken = await registerTrustedDevice(
              username,
              parseDeviceLabel(req),
              rolePolicy.trustDays
            ).catch(() => null)
          }
        }
      }

      const clientType =
        String(body.clientType || req.headers['x-client-type'] || 'web').trim().toLowerCase() === 'mobile'
          ? 'mobile'
          : 'web'
      const token = await createSession(username, account, clientType)
      sendJson(res, 200, {
        ok: true,
        token,
        clientType,
        username,
        role: account.role,
        namaLengkap: account.namaLengkap || '',
        requires2faSetup,
        ...(issuedDeviceToken ? { deviceToken: issuedDeviceToken } : {}),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const identity = await resolveIdentity(req)
      if (identity) {
        await destroySession(identity.token)
        for (const [key, entry] of ONLINE_USERS.entries()) {
          if (entry.username === identity.username) ONLINE_USERS.delete(key)
        }
      }
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'GET' && pathname === '/api/accounts') {
      if (!(await requireRole(req, res, ['dev'], 'Forbidden: hanya DEV yang dapat melihat daftar akun.'))) return
      const list = await listAccounts()
      sendJson(res, 200, { ok: true, accounts: list })
      return
    }

    if (req.method === 'POST' && pathname === '/api/accounts') {
      const identity = await requireRole(req, res, ['dev'], 'Akses ditolak: hanya role DEV yang dapat membuat akun.')
      if (!identity) return
      const raw = await readRawBody(req, 16 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = normalizeUsername(body.username)
      const password = String(body.password || '')
      const role = String(body.role || '').toLowerCase()
      const namaLengkap = String(body.namaLengkap || '').replace(/\s+/g, ' ').trim().slice(0, 80)
      if (username === 'guest') {
        sendJson(res, 400, { error: "Username 'guest' dicadangkan oleh sistem. Gunakan username lain (mis. tamu atau staf1)." })
        return
      }
      if (!body.username || username.length < 3 || username.length > 32) {
        sendJson(res, 400, { error: 'Username 3-32 karakter (huruf, angka, titik, strip, garis bawah).' })
        return
      }
      if (password.length < MIN_PASSWORD_LENGTH) {
        sendJson(res, 400, { error: `Password minimal ${MIN_PASSWORD_LENGTH} karakter.` })
        return
      }
      if (!VALID_ROLES.includes(role)) {
        sendJson(res, 400, { error: 'Role tidak valid.' })
        return
      }
      const created = await createAccount(username, {
        ...hashPassword(password),
        role,
        namaLengkap,
        createdAt: new Date().toISOString(),
        createdBy: identity.username,
      })
      if (!created) {
        sendJson(res, 409, { error: `Username "${username}" sudah digunakan.` })
        return
      }
      if (dbPool) {
        const reqCompanyRoles =
          body.companyRoles && typeof body.companyRoles === 'object' ? body.companyRoles : null
        const entries = reqCompanyRoles
          ? Object.entries(reqCompanyRoles).filter(
              ([cid, r]) => ['nkp', 'phl'].includes(cid) && ['dev', 'admin', 'user'].includes(String(r))
            )
          : [
              ['nkp', role],
              ['phl', role],
            ]
        for (const [cid, r] of entries) {
          await dbPool
            .query(
              `insert into account_companies (username, company_id, role)
               values ($1, $2, $3)
               on conflict (username, company_id) do update set role = excluded.role`,
              [username, cid, String(r)]
            )
            .catch(() => {})
        }
      }
      sendJson(res, 200, { ok: true, username, role })
      return
    }

    if (req.method === 'GET' && pathname === '/api/diag') {
      if (!(await requireRole(req, res, ['dev', 'admin'], 'Hanya DEV atau Admin yang dapat melihat diagnosa server.'))) return
      const mb = (n) => Math.round(n / 1024 / 1024)
      const mem = process.memoryUsage()
      const out = {
        ok: true,
        node: process.version,
        platform: process.platform,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: { rss: mb(mem.rss), heapUsed: mb(mem.heapUsed) },
        pdf: { engine: pdfEngine || 'none', version: pdfEngineVersion, queue: pdfQueueLength },
        storage: dbPool ? 'postgres' : 'file',
        templates: r2Client ? 'r2' : 'local',
        ttd: r2Client ? 'r2' : 'local',
      }
      if (dbPool) {
        out.db = await dbPool.query('select 1').then(() => ({ ok: true })).catch((e) => ({ ok: false, error: String(e?.message || e) }))
      }
      if (r2Client) {
        out.r2 = await r2Client
          .send(new S3.ListObjectsV2Command({ Bucket: R2_BUCKET_NAME, Prefix: R2_PREFIX, MaxKeys: 1 }))
          .then((r) => ({ ok: true, hasTemplates: (r.KeyCount || 0) > 0 }))
          .catch((e) => ({ ok: false, error: String(e?.message || e) }))
      }
      out.templateTree = await getCurrentTemplateTree()
        .then((t) => ({ ok: true, jenis: Object.keys(t).length, files: Object.values(t).flatMap((f) => Object.values(f)).reduce((n, items) => n + items.length, 0) }))
        .catch((e) => ({ ok: false, error: String(e?.message || e) }))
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
        pdf: pdfEngine || 'none',
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/ai/status') {
      if (!(await requireIdentity(req, res))) return
      const aiCfg = resolveAiProviderConfig(process.env)
      if (aiCfg.provider !== 'ollama') {
        const availableModels = aiCfg.configured ? getAvailableModelsForProvider(aiCfg) : []
        sendJson(res, 200, {
          online: aiCfg.configured,
          provider: aiCfg.provider,
          model: aiCfg.model,
          hasModel: aiCfg.configured,
          models: availableModels.map((m) => m.id),
          availableModels,
          detail: aiCfg.configured
            ? `Provider ${aiCfg.provider} aktif (${aiCfg.model}).`
            : `Provider ${aiCfg.provider} belum terkonfigurasi.`,
        })
        return
      }
      const status = await checkOllamaStatus()
      const ollamaModels = Array.isArray(status.models)
        ? status.models.map((id) => ({ id, label: id, tag: 'Ollama' }))
        : getAvailableModelsForProvider(aiCfg)
      sendJson(res, 200, { provider: 'ollama', availableModels: ollamaModels, ...status })
      return
    }

    if (req.method === 'GET' && pathname === '/api/ai/usage') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const isAdminLike = identity.role === 'dev' || identity.role === 'admin'
      const roleParam = isAdminLike
        ? normalizeRole(parsedUrl.searchParams.get('role'))
        : identity.role
      const roleUsage = await getRoleUsageSnapshot(roleParam)
      sendJson(res, 200, { ok: true, role: roleParam, roleUsage })
      return
    }

    if (req.method === 'POST' && pathname === '/api/activity-logs/clear') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      await appendServerActivityLog({
        id: `LOG-CLEAR-BLOCKED-${Date.now()}`,
        actor: identity.username,
        role: identity.role,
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

    if (req.method === 'POST' && pathname === '/api/activity-logs') {
      const identity = await requireIdentity(req, res)
      if (!identity) return
      const companyCtx = await resolveRequestCompanyContext(req, identity)
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      await appendServerActivityLog({
        ...body,
        actor: identity.username,
        role: companyCtx.effectiveRole,
        companyId: companyCtx.activeCompanyId,
      })
      sendJson(res, 200, { ok: true, id: body?.id || null })
      return
    }

    if (req.method === 'POST' && pathname === '/api/ai/chat') {
      const identity = await requireIdentity(req, res)
      if (!identity) return

      const nowTs = Date.now()
      if (nowTs - (AI_LAST_REQUEST_AT.get(identity.username) || 0) < AI_MIN_INTERVAL_MS) {
        sendJson(res, 429, { error: 'Terlalu cepat. Tunggu sebentar sebelum mengirim lagi.' })
        return
      }
      AI_LAST_REQUEST_AT.set(identity.username, nowTs)

      const raw = await readRawBody(req, 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const messages = Array.isArray(body.messages) ? body.messages : []
      const mode = String(body.mode || 'general')
      const context = body.context && typeof body.context === 'object' ? body.context : {}
      const actorRole = identity.role
      const actorUsername = identity.username

      if (messages.length === 0) {
        sendJson(res, 400, { error: 'Pesan tidak boleh kosong' })
        return
      }

      const lastUserMessage = String(messages[messages.length - 1]?.text || '').trim()
      const isClarification = detectClarificationQuestion(lastUserMessage)

      const directNav = detectDirectNavigationIntent(lastUserMessage, actorRole)
      if (directNav) {
        const roleUsage = await recordRoleTokenUsage({
          role: actorRole,
          username: actorUsername,
          promptTokens: 0,
          completionTokens: 0,
        })
        sendJson(res, 200, {
          reply: directNav.reply,
          action: directNav.action,
          role: actorRole,
          roleUsage,
        })
        return
      }

      const currentTemplateTree = await getCurrentTemplateTree()
      const templatesCatalogText = formatTemplatesCatalogForPrompt(currentTemplateTree)

      const cleanHistory = messages
        .filter((m) => !m?.isFallback && String(m?.text || '').trim())
        .slice(-4)
        .map((m) => ({
          role: m?.sender === 'user' ? 'user' : 'assistant',
          content: String(m.text).trim(),
        }))

      const ollamaMessages = [
        {
          role: 'system',
          content: buildSidandiSystemPrompt(mode, context, actorRole, templatesCatalogText),
        },
        ...cleanHistory,
      ]

      const gotSlot = await acquireAiSlot()
      if (!gotSlot) {
        sendJson(res, 429, { error: 'Asisten sedang sibuk. Coba lagi sebentar.' })
        return
      }

      const aiCfg = resolveAiProviderConfig(process.env)
      const requestedModel = String(body.model || '').trim()
      let usedModelLabel = aiCfg.model
      let aiLatencyMs = 0
      let ollamaRes
      let data
      try {
        if (aiCfg.provider !== 'ollama' && aiCfg.configured) {
          const extRes = await runUniversalAiCompletion({
            systemPrompt: ollamaMessages[0]?.content || '',
            messages: cleanHistory,
            maxTokens: OLLAMA_NUM_PREDICT,
            temperature: 0.2,
            modelOverride: requestedModel,
            jsonMode: true,
          })
          usedModelLabel = extRes.model
          aiLatencyMs = extRes.latencyMs
          await devConsole.aiLab.recordTrace({
            mode,
            model: `${extRes.provider}:${extRes.model}`,
            promptTokens: extRes.usage.promptTokens,
            completionTokens: extRes.usage.completionTokens,
            latencyMs: extRes.latencyMs,
            hasAction: Boolean(extRes.reply && /"action"\s*:/.test(extRes.reply)),
            status: extRes.ok ? 'ok' : 'error',
          })
          if (!extRes.ok) {
            sendJson(res, 503, { error: 'Asisten AI gagal merespons', detail: extRes.error })
            return
          }
          ollamaRes = { ok: true, status: 200 }
          data = {
            message: { content: extRes.reply },
            prompt_eval_count: extRes.usage.promptTokens,
            eval_count: extRes.usage.completionTokens,
          }
        } else {
          const t0 = Date.now()
          usedModelLabel = requestedModel || OLLAMA_MODEL
          ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
            method: 'POST',
            headers: getOllamaHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              model: usedModelLabel,
              messages: ollamaMessages,
              format: 'json',
              stream: false,
              keep_alive: OLLAMA_KEEP_ALIVE,
              options: {
                temperature: 0.2,
                num_ctx: OLLAMA_NUM_CTX,
                num_predict: OLLAMA_NUM_PREDICT,
              },
            }),
            signal: AbortSignal.timeout(120000),
          })
          aiLatencyMs = Date.now() - t0
          if (ollamaRes.ok) data = await ollamaRes.json()
        }
      } finally {
        releaseAiSlot()
      }

      if (!ollamaRes.ok) {
        const errDetail = await ollamaRes.text().catch(() => '')
        console.error('[ollama /api/chat non-OK]:', ollamaRes.status, errDetail)
        sendJson(res, ollamaRes.status, {
          error: 'Asisten lokal gagal merespons',
          detail: errDetail,
        })
        return
      }

      const toMs = (ns) => (Number.isFinite(ns) ? Math.round(ns / 1e6) : '?')
      console.log(
        `[ai] ${OLLAMA_MODEL} prompt=${data?.prompt_eval_count ?? '?'}/${OLLAMA_NUM_CTX} tok (${toMs(data?.prompt_eval_duration)} ms)` +
          ` keluaran=${data?.eval_count ?? '?'} tok (${toMs(data?.eval_duration)} ms) selesai=${data?.done_reason ?? '?'}`
      )
      if ((data?.prompt_eval_count ?? 0) >= OLLAMA_NUM_CTX - 32) {
        console.warn(
          '[ai] PERINGATAN: prompt memenuhi num_ctx, instruksi sistem kemungkinan terpotong. Naikkan OLLAMA_NUM_CTX atau kurangi data konteks.'
        )
      }
      const rawReply = String(data?.message?.content || '').trim()
      let reply = rawReply || 'Tidak ada respons dari asisten lokal.'
      let action = { type: 'NONE' }

      try {
        const cleanedJson = rawReply
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim()
        const firstBrace = cleanedJson.indexOf('{')
        const lastBrace = cleanedJson.lastIndexOf('}')
        const jsonCandidate =
          firstBrace !== -1 && lastBrace > firstBrace
            ? cleanedJson.slice(firstBrace, lastBrace + 1)
            : cleanedJson
        const parsed = JSON.parse(jsonCandidate)
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.reply === 'string' && parsed.reply.trim()) {
            reply = parsed.reply.trim()
          }
          if (parsed.action && typeof parsed.action === 'object') {
            action = parsed.action
          }
        }
      } catch {
        if (rawReply.startsWith('{') || /^```(?:json)?\s*\{/i.test(rawReply)) {
          const m = rawReply.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)"/)
          if (m?.[1]) {
            try {
              reply = JSON.parse(`"${m[1]}"`)
            } catch {
              reply = m[1].replace(/\\n/g, '\n')
            }
          } else {
            reply = 'Jawaban asisten terpotong sebelum selesai. Coba ulangi dengan perintah yang lebih singkat.'
          }
        }
      }

      if (isClarification) {
        action = { type: 'NONE' }
        if (
          /^membuka halaman dokumen dan mengisi placeholder\.?$/i.test(reply) ||
          /tidak memiliki akses ke aplikasi/i.test(reply)
        ) {
          const catalogSummary = Object.entries(currentTemplateTree)
            .map(([j, fMap]) => `${j} (${Object.keys(fMap || {}).join(', ') || 'umum'})`)
            .join('; ')
          reply = catalogSummary
            ? `Ya, saya dapat membantu menyiapkan dokumen, mengekstrak data SKK, dan mengisi placeholder di aplikasi. Template yang tersedia antara lain: ${catalogSummary}.`
            : 'Ya, saya dapat membantu menyiapkan dokumen, mengekstrak data SKK, dan mengisi placeholder di aplikasi.'
        }
      } else if (action?.type === 'NAVIGATE' && action?.page) {
        const targetPage = String(action.page).trim().toLowerCase()
        const allowedPages = new Set(getAllowedPagesForRole(actorRole))
        if (HAS_DOC_INTENT_REGEX.test(lastUserMessage) && targetPage === 'pegawai') {
          action = { type: 'NONE' }
        } else if (!allowedPages.has(targetPage)) {
          action = { type: 'NONE' }
          reply = `${reply} (Akses navigasi ke "${targetPage}" dibatasi untuk role ${actorRole.toUpperCase()}.)`
        }
      } else if (action?.type === 'PREPARE_DOCUMENT') {
        const cleanPlaceholders = {}
        if (action.placeholders && typeof action.placeholders === 'object') {
          for (const [k, v] of Object.entries(action.placeholders)) {
            const cleanKey = String(k || '').trim()
            if (cleanKey && v !== undefined && v !== null) {
              cleanPlaceholders[cleanKey] = String(v)
            }
          }
        }
        const nextAction = {
          type: 'PREPARE_DOCUMENT',
          jenis: typeof action.jenis === 'string' ? action.jenis.trim() : '',
          folder: typeof action.folder === 'string' ? action.folder.trim() : '',
          fileName: typeof action.fileName === 'string' ? action.fileName.trim() : '',
          skkFolder: typeof action.skkFolder === 'string' ? action.skkFolder.trim() : '',
          templateIndex:
            typeof action.templateIndex === 'number' && Number.isFinite(action.templateIndex)
              ? action.templateIndex
              : undefined,
          placeholders: cleanPlaceholders,
          autoSave: Boolean(action.autoSave),
        }

        // Gate deterministik nama tenaga ahli (anti-salah-orang saat nama depan duplikat / tidak lengkap)
        const empListAll =
          Array.isArray(context?.employeesAll) && context.employeesAll.length > 0
            ? context.employeesAll
            : Array.isArray(context?.employeesPreview)
              ? context.employeesPreview
              : []

        const requestedEmpRaw = String(
          cleanPlaceholders.nama ||
            cleanPlaceholders.nama_personil ||
            cleanPlaceholders.nama_tenaga_ahli ||
            ''
        ).trim()

        let ambiguousEmployees = []
        if (requestedEmpRaw && empListAll.length > 0) {
          const normStr = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
          const reqNorm = normStr(requestedEmpRaw)
          const exactMatches = empListAll.filter((e) => normStr(e?.nama) === reqNorm)
          if (exactMatches.length === 1) {
            cleanPlaceholders.nama = String(exactMatches[0].nama).trim()
            if (cleanPlaceholders.nama_personil) {
              cleanPlaceholders.nama_personil = cleanPlaceholders.nama
            }
          } else if (exactMatches.length === 0) {
            const reqTokens = reqNorm.split(' ').filter((t) => t.length >= 2)
            const partialMatches = empListAll.filter((e) => {
              const nameNorm = normStr(e?.nama)
              if (!nameNorm) return false
              if (nameNorm.includes(reqNorm)) return true
              return reqTokens.length > 0 && reqTokens.every((tok) => nameNorm.includes(tok))
            })
            if (partialMatches.length === 1) {
              cleanPlaceholders.nama = String(partialMatches[0].nama).trim()
              if (cleanPlaceholders.nama_personil) {
                cleanPlaceholders.nama_personil = cleanPlaceholders.nama
              }
            } else if (partialMatches.length > 1) {
              ambiguousEmployees = partialMatches
            }
          }
        }

        // Gate deterministik khusus Referensi: jangan pernah asal memilih folder default jika ada >1 Folder CV atau >1 Template Referensi
        if (nextAction.jenis.toLowerCase() === 'referensi') {
          const userTextAll = cleanHistory
            .filter((m) => m.role === 'user')
            .map((m) => m.content)
            .join(' ')
            .toLowerCase()

          const cvEntry = Object.entries(currentTemplateTree).find(
            ([j]) => j.toLowerCase() === 'cv'
          )
          const cvMap = cvEntry?.[1] && typeof cvEntry[1] === 'object' ? cvEntry[1] : {}
          const cvFolders = Object.keys(cvMap).filter((f) => !String(f || '').startsWith('_'))

          const refEntry = Object.entries(currentTemplateTree).find(
            ([j]) => j.toLowerCase() === 'referensi'
          )
          const refMap = refEntry?.[1] && typeof refEntry[1] === 'object' ? refEntry[1] : {}
          const refTemplates = []
          for (const [rfFolder, rfFiles] of Object.entries(refMap)) {
            if (String(rfFolder || '').startsWith('_')) continue
            const list = Array.isArray(rfFiles) ? rfFiles : []
            for (const f of list) {
              refTemplates.push({
                folder: rfFolder,
                fileName: String(f?.name || f?.fileName || '').trim(),
              })
            }
          }

          const wordMatchInUser = (needle) => {
            const clean = String(needle || '').trim().toLowerCase()
            if (!clean) return false
            const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(userTextAll)
          }

          const lastReplyLower = String(lastUserMessage || '').trim().toLowerCase()
          const numberChoiceMatch = lastReplyLower.match(/^(?:pilih\s+|nomor\s+|no\.?\s*|#)?(\d{1,2})$/i)
          const selectedNumber = numberChoiceMatch ? Number.parseInt(numberChoiceMatch[1], 10) : null

          let matchedCvInUser = [...cvFolders]
            .sort((a, b) => b.length - a.length)
            .find((f) => wordMatchInUser(f))

          if (!matchedCvInUser && lastReplyLower.length >= 3) {
            const partialCvMatches = cvFolders.filter((f) =>
              f.toLowerCase().includes(lastReplyLower)
            )
            if (partialCvMatches.length === 1) {
              matchedCvInUser = partialCvMatches[0]
            }
          }

          const stripExt = (s) => String(s || '').replace(/\.docx$/i, '').trim()
          let matchedRefInUser = [...refTemplates]
            .sort((a, b) => stripExt(b.fileName).length - stripExt(a.fileName).length)
            .find((t) => {
              const baseName = stripExt(t.fileName)
              if (wordMatchInUser(baseName) || wordMatchInUser(t.fileName)) return true
              const filesInSameFolder = refTemplates.filter((x) => x.folder === t.folder).length
              return filesInSameFolder === 1 && wordMatchInUser(t.folder)
            })

          if (!matchedRefInUser && lastReplyLower.length >= 3) {
            const partialRefMatches = refTemplates.filter(
              (t) =>
                stripExt(t.fileName).toLowerCase().includes(lastReplyLower) ||
                t.folder.toLowerCase().includes(lastReplyLower)
            )
            if (partialRefMatches.length === 1) {
              matchedRefInUser = partialRefMatches[0]
            }
          }

          // Dukung balasan berupa nomor pilihan (mis. "3" atau "pilih 3") jika hanya 1 daftar pilihan yang dibutuhkan
          const rawNeedsEmp = ambiguousEmployees.length > 1
          const rawNeedsCv = cvFolders.length > 1 && !matchedCvInUser
          const rawNeedsRef = refTemplates.length > 1 && !matchedRefInUser
          const pendingCategories = [rawNeedsEmp, rawNeedsCv, rawNeedsRef].filter(Boolean).length

          if (selectedNumber && selectedNumber >= 1 && pendingCategories === 1) {
            if (rawNeedsCv && selectedNumber <= cvFolders.length) {
              matchedCvInUser = cvFolders[selectedNumber - 1]
            } else if (rawNeedsRef && selectedNumber <= refTemplates.length) {
              matchedRefInUser = refTemplates[selectedNumber - 1]
            } else if (rawNeedsEmp && selectedNumber <= ambiguousEmployees.length) {
              const chosenEmp = ambiguousEmployees[selectedNumber - 1]
              cleanPlaceholders.nama = String(chosenEmp.nama).trim()
              if (cleanPlaceholders.nama_personil) {
                cleanPlaceholders.nama_personil = cleanPlaceholders.nama
              }
              ambiguousEmployees = []
            }
          }

          const needsCvChoice = cvFolders.length > 1 && !matchedCvInUser
          const needsRefChoice = refTemplates.length > 1 && !matchedRefInUser
          const needsEmpChoice = ambiguousEmployees.length > 1

          if (needsEmpChoice || needsCvChoice || needsRefChoice) {
            const personName =
              cleanPlaceholders.nama ||
              cleanPlaceholders.nama_personil ||
              cleanPlaceholders.nama_tenaga_ahli ||
              ''
            const parts = [
              personName && !needsEmpChoice
                ? `Sebelum saya mengekstrak CV dan membuat dokumen Referensi untuk **${personName}**, mohon pilih nomor atau nama berikut:`
                : 'Sebelum saya mengekstrak CV dan membuat dokumen Referensi, mohon pilih nomor atau nama berikut:',
            ]

            let sectionNum = 1
            if (needsEmpChoice) {
              parts.push(
                `\n**${sectionNum++}. Pilih Tenaga Ahli (ditemukan beberapa nama mirip "${requestedEmpRaw}"):**\n` +
                  ambiguousEmployees
                    .map(
                      (e, idx) =>
                        `[${idx + 1}] **${e.nama}**${e.jabatan ? ` — ${e.jabatan}` : ''}${e.nip ? ` (NIP: ${e.nip})` : ''}`
                    )
                    .join('\n')
              )
            }

            if (needsCvChoice) {
              parts.push(
                `\n**${sectionNum++}. Folder CV (Sumber Ekstraksi Data):**\n` +
                  cvFolders
                    .map((f, idx) => {
                      const count = Array.isArray(cvMap[f]) ? cvMap[f].length : 0
                      return `[${idx + 1}] Folder CV \`${f}\` (${count} file)`
                    })
                    .join('\n')
              )
            }

            if (needsRefChoice) {
              parts.push(
                `\n**${sectionNum++}. Template Referensi:**\n` +
                  refTemplates
                    .map((t, idx) => `[${idx + 1}] Folder \`${t.folder}\` — ${t.fileName}`)
                    .join('\n')
              )
            }

            parts.push(
              '\nSilakan balas dengan **nomor pilihan** (mis. `3`) atau **potongan nama** (mis. `2020-2024`).'
            )

            reply = parts.join('\n')
            action = { type: 'NONE' }
          } else {
            if (matchedCvInUser) {
              nextAction.skkFolder = matchedCvInUser
            } else if (cvFolders.length === 1 && !nextAction.skkFolder) {
              nextAction.skkFolder = cvFolders[0]
            }
            if (matchedRefInUser) {
              nextAction.folder = matchedRefInUser.folder
              nextAction.fileName = matchedRefInUser.fileName
            } else if (refTemplates.length === 1) {
              nextAction.folder = refTemplates[0].folder
              nextAction.fileName = refTemplates[0].fileName
            }
            action = nextAction
          }
        } else if (ambiguousEmployees.length > 1) {
          reply =
            `Ditemukan beberapa pegawai dengan nama mirip **"${requestedEmpRaw}"**. Mohon balas dengan nomor atau nama lengkap yang dimaksud:\n` +
            ambiguousEmployees
              .map(
                (e, idx) =>
                  `[${idx + 1}] **${e.nama}**${e.jabatan ? ` — ${e.jabatan}` : ''}${e.nip ? ` (NIP: ${e.nip})` : ''}`
              )
              .join('\n')
          action = { type: 'NONE' }
        } else {
          action = nextAction
        }
      }

      const roleUsage = await recordRoleTokenUsage({
        role: actorRole,
        username: actorUsername,
        promptTokens: data?.prompt_eval_count,
        completionTokens: data?.eval_count,
      })

      sendJson(res, 200, {
        reply,
        action,
        role: actorRole,
        roleUsage,
        modelUsed: usedModelLabel,
        provider: aiCfg.provider,
        latencyMs: aiLatencyMs,
      })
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
      if (
        !(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan memantau daftar user online.'))
      )
        return

      const activeSessions = cleanupAndGetOnlineUsers()
      const onlineByUsername = new Map()
      for (const s of activeSessions) {
        const key = String(s.username || '').toLowerCase()
        const existing = onlineByUsername.get(key)
        if (!existing || (s.lastSeen || 0) > (existing.lastSeen || 0)) {
          onlineByUsername.set(key, s)
        }
      }

      const registeredAccounts = await listAccounts().catch(() => [])
      const merged = new Map()

      for (const acc of registeredAccounts) {
        const key = String(acc.username || '').toLowerCase()
        const live = onlineByUsername.get(key)
        merged.set(key, {
          id: acc.id || `ACC-${acc.username}`,
          username: acc.username,
          namaLengkap: acc.namaLengkap || '',
          role: acc.role,
          online: Boolean(live),
          page: live ? live.page || 'dokumen' : '',
          loginAt: live ? live.loginAt : null,
          lastSeen: live ? live.lastSeen : null,
        })
      }

      for (const [key, live] of onlineByUsername.entries()) {
        if (!merged.has(key)) {
          merged.set(key, {
            id: live.id || `LIVE-${live.username}`,
            username: live.username,
            namaLengkap: '',
            role: live.role,
            online: true,
            page: live.page || 'dokumen',
            loginAt: live.loginAt,
            lastSeen: live.lastSeen,
          })
        }
      }

      const users = Array.from(merged.values()).sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1
        if (a.online && b.online) return (b.lastSeen || 0) - (a.lastSeen || 0)
        return String(a.username || '').localeCompare(String(b.username || ''), 'id')
      })

      const onlineCount = users.filter((u) => u.online).length
      sendJson(res, 200, { ok: true, count: onlineCount, totalCount: users.length, users })
      return
    }

    if (req.method === 'GET' && pathname === '/api/templates') {
      if (!(await requireIdentity(req, res))) return
      const tree = await getCurrentTemplateTree()
      sendJson(res, 200, tree)
      return
    }

    if (req.method === 'GET' && pathname === '/api/templates/file') {
      if (!(await requireIdentity(req, res))) return
      const id = parsedUrl.searchParams.get('id') || ''
      const decoded = decodeBase64Url(id)

      if (decoded.startsWith('r2:')) {
        const key = decoded.slice(3)
        if (!isValidScopedR2Key(key, R2_PREFIX)) {
          sendJson(res, 400, { error: 'Key template R2 tidak valid' })
          return
        }
        if (!r2Client) {
          sendJson(res, 404, { error: 'Penyimpanan R2 tidak aktif di server ini' })
          return
        }
        const entry = await getTemplateFileCached(`r2:${key}`, () => getR2ObjectBuffer(key).catch(() => null))
        if (!entry) {
          sendJson(res, 404, { error: 'File template tidak ditemukan di Cloudflare R2' })
          return
        }
        const fileName = path.basename(key)
        const baseHeaders = { ETag: entry.etag, 'Cache-Control': 'private, no-cache' }
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, baseHeaders)
          res.end()
          return
        }
        res.writeHead(200, {
          ...baseHeaders,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
          'Content-Length': entry.buf.length,
        })
        res.end(entry.buf)
        return
      }

      const parts = decoded.split('/').filter(Boolean)
      const filePath = resolveInsideDir(TEMPLATES_DIR, ...parts)

      if (!filePath || !fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File template tidak ditemukan' })
        return
      }

      const stat = await fsp.stat(filePath)
      const localEtag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
      if (req.headers['if-none-match'] === localEtag) {
        res.writeHead(304, { ETag: localEtag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return
      }
      res.writeHead(200, {
        ETag: localEtag,
        'Cache-Control': 'private, no-cache',
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': stat.size,
      })
      streamFileToResponse(filePath, res, false)
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/folder') {
      if (
        !(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan membuat folder baru.'))
      )
        return

      const raw = await readRawBody(req, 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, 'Umum')
      const folder = sanitizeSegment(body.folder, '')

      if (!folder) {
        sendJson(res, 400, { error: 'Nama folder tidak boleh kosong' })
        return
      }

      if (r2Client) {
        const keepKey = buildR2Key(jenis, folder, '.keep')
        await r2Client.send(
          new S3.PutObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: keepKey,
            Body: Buffer.from(''),
            ContentType: 'application/octet-stream',
          })
        )
        const tree = await scanTemplateTreeFromR2()
        sendJson(res, 200, { ok: true, jenis, folder, tree })
        return
      }

      const targetDir = resolveInsideDir(TEMPLATES_DIR, jenis, folder)
      if (!targetDir) {
        sendJson(res, 400, { error: 'Path folder tidak valid' })
        return
      }

      await fsp.mkdir(targetDir, { recursive: true })
      const tree = await scanTemplateTree()
      sendJson(res, 200, { ok: true, jenis, folder, tree })
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/rename-folder') {
      if (
        !(await requireRole(
          req,
          res,
          ['dev', 'admin'],
          'Forbidden: hanya DEV atau Admin yang diizinkan mengganti nama folder.'
        ))
      )
        return

      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, '')
      const oldFolder = sanitizeSegment(body.oldFolder, '')
      const newFolder = sanitizeSegment(body.newFolder, '')

      if (!jenis || !oldFolder || !newFolder) {
        sendJson(res, 400, { error: 'jenis, oldFolder, dan newFolder wajib diisi.' })
        return
      }
      if (oldFolder === newFolder) {
        sendJson(res, 400, { error: 'Nama folder baru harus berbeda dari nama lama.' })
        return
      }

      if (r2Client) {
        const oldPrefix = `${R2_PREFIX}${jenis}/${oldFolder}/`
        const newPrefix = `${R2_PREFIX}${jenis}/${newFolder}/`
        const keysToMove = []
        let token
        do {
          const listed = await r2Client.send(
            new S3.ListObjectsV2Command({
              Bucket: R2_BUCKET_NAME,
              Prefix: oldPrefix,
              ContinuationToken: token,
            })
          )
          for (const obj of listed.Contents || []) {
            if (obj.Key) keysToMove.push(obj.Key)
          }
          token = listed.IsTruncated ? listed.NextContinuationToken : undefined
        } while (token)

        if (keysToMove.length === 0) {
          sendJson(res, 404, { error: `Folder "${oldFolder}" tidak ditemukan di R2.` })
          return
        }

        const encodeSource = (k) =>
          `${R2_BUCKET_NAME}/${k.split('/').map(encodeURIComponent).join('/')}`

        for (const oldKey of keysToMove) {
          const suffix = oldKey.slice(oldPrefix.length)
          const newKey = `${newPrefix}${suffix}`
          await r2Client.send(
            new S3.CopyObjectCommand({
              Bucket: R2_BUCKET_NAME,
              CopySource: encodeSource(oldKey),
              Key: newKey,
            })
          )
          await r2Client.send(
            new S3.DeleteObjectCommand({
              Bucket: R2_BUCKET_NAME,
              Key: oldKey,
            })
          )
        }

        const tree = await scanTemplateTreeFromR2()
        sendJson(res, 200, { ok: true, jenis, oldFolder, newFolder, movedCount: keysToMove.length, tree })
        return
      }

      const oldDir = resolveInsideDir(TEMPLATES_DIR, jenis, oldFolder)
      const newDir = resolveInsideDir(TEMPLATES_DIR, jenis, newFolder)
      if (!oldDir || !newDir) {
        sendJson(res, 400, { error: 'Path folder tidak valid.' })
        return
      }
      if (!fs.existsSync(oldDir)) {
        sendJson(res, 404, { error: `Folder "${oldFolder}" tidak ditemukan.` })
        return
      }
      if (fs.existsSync(newDir)) {
        sendJson(res, 409, { error: `Folder "${newFolder}" sudah ada.` })
        return
      }
      await fsp.rename(oldDir, newDir)
      const tree = await scanTemplateTree()
      sendJson(res, 200, { ok: true, jenis, oldFolder, newFolder, tree })
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/rename-file') {
      if (
        !(await requireRole(
          req,
          res,
          ['dev', 'admin'],
          'Forbidden: hanya DEV atau Admin yang diizinkan mengganti nama file template.'
        ))
      )
        return

      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, '')
      const folder = sanitizeSegment(body.folder, '')
      const rawOldFile = String(body.oldFileName || '').trim()
      const rawNewFile = String(body.newFileName || '').trim()

      const cleanFileName = (name) => {
        const base = sanitizeSegment(name.replace(/\.docx$/i, ''), '')
        return base ? `${base}.docx` : ''
      }
      const oldFileName = cleanFileName(rawOldFile)
      const newFileName = cleanFileName(rawNewFile)

      if (!jenis || !folder || !oldFileName || !newFileName) {
        sendJson(res, 400, { error: 'jenis, folder, oldFileName, dan newFileName wajib diisi.' })
        return
      }
      if (oldFileName === newFileName) {
        sendJson(res, 400, { error: 'Nama file baru harus berbeda dari nama lama.' })
        return
      }

      if (r2Client) {
        const oldKey = buildR2Key(jenis, folder, oldFileName)
        const newKey = buildR2Key(jenis, folder, newFileName)
        const encodeSource = (k) =>
          `${R2_BUCKET_NAME}/${k.split('/').map(encodeURIComponent).join('/')}`
        try {
          await r2Client.send(
            new S3.CopyObjectCommand({
              Bucket: R2_BUCKET_NAME,
              CopySource: encodeSource(oldKey),
              Key: newKey,
            })
          )
          await r2Client.send(
            new S3.DeleteObjectCommand({
              Bucket: R2_BUCKET_NAME,
              Key: oldKey,
            })
          )
        } catch (err) {
          sendJson(res, 404, { error: `Gagal mengganti nama file di R2: ${err?.message || err}` })
          return
        }
        const tree = await scanTemplateTreeFromR2()
        sendJson(res, 200, { ok: true, jenis, folder, oldFileName, newFileName, tree })
        return
      }

      const oldPath = resolveInsideDir(TEMPLATES_DIR, jenis, folder, oldFileName)
      const newPath = resolveInsideDir(TEMPLATES_DIR, jenis, folder, newFileName)
      if (!oldPath || !newPath) {
        sendJson(res, 400, { error: 'Path file tidak valid.' })
        return
      }
      if (!fs.existsSync(oldPath)) {
        sendJson(res, 404, { error: `File "${oldFileName}" tidak ditemukan.` })
        return
      }
      if (fs.existsSync(newPath)) {
        sendJson(res, 409, { error: `File "${newFileName}" sudah ada.` })
        return
      }
      await fsp.rename(oldPath, newPath)
      const tree = await scanTemplateTree()
      sendJson(res, 200, { ok: true, jenis, folder, oldFileName, newFileName, tree })
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/upload') {
      if (
        !(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan mengunggah template.'))
      )
        return

      const jenis = sanitizeSegment(
        decodeURIComponent(String(req.headers['x-jenis'] || 'Umum')),
        'Umum'
      )
      const folder = sanitizeSegment(
        decodeURIComponent(String(req.headers['x-folder'] || 'Default')),
        'Default'
      )
      const rawFilename = decodeURIComponent(String(req.headers['x-filename'] || 'template.docx'))
      const safeFilename = sanitizeSegment(rawFilename, 'template.docx').replace(
        /(\.docx)?$/i,
        '.docx'
      )

      const fileBuffer = await readRawBody(req)
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'File kosong' })
        return
      }

      if (fileBuffer.length < 4 || fileBuffer[0] !== 0x50 || fileBuffer[1] !== 0x4b) {
        sendJson(res, 400, { error: 'File bukan dokumen .docx yang valid.' })
        return
      }

      if (r2Client) {
        let safeFinalName = safeFilename
        for (let i = 2; await r2KeyExists(buildR2Key(jenis, folder, safeFinalName)); i += 1) {
          safeFinalName = safeFilename.replace(/\.docx$/i, ` (${i}).docx`)
        }
        const objectKey = buildR2Key(jenis, folder, safeFinalName)
        await r2Client.send(
          new S3.PutObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: objectKey,
            Body: fileBuffer,
            ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          })
        )

        const tree = await scanTemplateTreeFromR2()
        sendJson(res, 200, {
          ok: true,
          jenis,
          folder,
          fileName: safeFinalName,
          url: `/api/templates/file?id=${encodeBase64Url(`r2:${objectKey}`)}`,
          tree,
        })
        return
      }

      const targetDir = resolveInsideDir(TEMPLATES_DIR, jenis, folder)
      if (!targetDir) {
        sendJson(res, 400, { error: 'Direktori tujuan tidak valid' })
        return
      }

      await fsp.mkdir(targetDir, { recursive: true })
      let safeFinalName = safeFilename
      for (let i = 2; fs.existsSync(path.join(targetDir, safeFinalName)); i += 1) {
        safeFinalName = safeFilename.replace(/\.docx$/i, ` (${i}).docx`)
      }
      const destFile = path.join(targetDir, safeFinalName)
      await fsp.writeFile(destFile, fileBuffer)

      const tree = await scanTemplateTree()
      const fileId = encodeBase64Url(`${jenis}/${folder}/${safeFinalName}`)
      sendJson(res, 200, {
        ok: true,
        jenis,
        folder,
        fileName: safeFinalName,
        url: `/api/templates/file?id=${fileId}`,
        tree,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/upload-archive') {
      if (!(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan mengunggah arsip.'))) return
      req.resume()
      res.writeHead(501, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Impor arsip .rar belum didukung di server ini. Gunakan file .zip.')
      return
    }

    if (req.method === 'POST' && pathname === '/api/preview-pdf') {
      if (!(await requireIdentity(req, res))) return
      if (!pdfEngine) {
        req.resume()
        sendJson(res, 501, {
          error: 'Preview PDF membutuhkan Microsoft Word (Windows) atau LibreOffice (Linux/Docker) di server.',
        })
        return
      }
      const docxBuffer = await readRawBody(req)
      if (!docxBuffer || docxBuffer.length === 0) {
        sendJson(res, 400, { error: 'Dokumen DOCX kosong' })
        return
      }
      // Tolak berkas yang jelas bukan DOCX (DOCX = arsip ZIP, diawali "PK")
      if (docxBuffer.length < 4 || docxBuffer[0] !== 0x50 || docxBuffer[1] !== 0x4b) {
        sendJson(res, 400, { error: 'Berkas bukan dokumen DOCX yang valid' })
        return
      }

      let pdfBuffer
      try {
        pdfBuffer = await convertDocxBufferToPdfBuffer(docxBuffer)
      } catch (err) {
        const status = err?.statusCode || 500
        console.error('[PDF] Konversi gagal:', err?.message || err)
        sendJson(res, status, { error: status === 500 ? 'Konversi PDF gagal di server.' : err.message })
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuffer.length,
      })
      res.end(pdfBuffer)
      return
    }

    // Klien membundel daftar template awal dengan URL "/templates/<jenis>/<folder>/<berkas>.docx".
    // URL itu TIDAK lagi disajikan sebagai file statis publik; di sini ia dilayani hanya untuk pengguna yang login.
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/templates/') && /\.docx$/i.test(pathname)) {
      if (!(await requireIdentity(req, res))) return
      let rel = ''
      try {
        rel = decodeURIComponent(pathname.slice('/templates/'.length))
      } catch {
        sendJson(res, 400, { error: 'Path template tidak valid' })
        return
      }
      const parts = rel.split('/').filter(Boolean)
      if (parts.length === 0 || parts.some((p) => p === '..' || p.startsWith('~$'))) {
        sendJson(res, 400, { error: 'Path template tidak valid' })
        return
      }
      const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      if (r2Client) {
        const key = `${R2_PREFIX}${parts.join('/')}`
        const entry = await getTemplateFileCached(`r2:${key}`, () => getR2ObjectBuffer(key).catch(() => null))
        if (entry) {
          const h = { ETag: entry.etag, 'Cache-Control': 'private, no-cache' }
          if (req.headers['if-none-match'] === entry.etag) {
            res.writeHead(304, h)
            res.end()
            return
          }
          res.writeHead(200, { ...h, 'Content-Type': docxType, 'Content-Length': entry.buf.length })
          res.end(req.method === 'HEAD' ? undefined : entry.buf)
          return
        }
      }
      const filePath = resolveInsideDir(TEMPLATES_DIR, ...parts)
      const st = filePath ? await fsp.stat(filePath).catch(() => null) : null
      if (!filePath || !st || !st.isFile()) {
        sendJson(res, 404, { error: 'File template tidak ditemukan' })
        return
      }
      const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return
      }
      res.writeHead(200, { ETag: etag, 'Cache-Control': 'private, no-cache', 'Content-Type': docxType, 'Content-Length': st.size })
      if (req.method === 'HEAD') res.end()
      else streamFileToResponse(filePath, res, false)
      return
    }

    // Saat build, Vite menyalin template yang di-glob klien menjadi /assets/<nama>-<hash>.docx.
    // File itu berisi dokumen klien, jadi hanya dilayani untuk pengguna yang login (bukan statis publik).
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/assets/') && /\.docx$/i.test(pathname)) {
      if (!(await requireIdentity(req, res))) return
      let rel = ''
      try {
        rel = decodeURIComponent(pathname.slice(1))
      } catch {
        sendJson(res, 400, { error: 'Path berkas tidak valid' })
        return
      }
      const parts = rel.split('/').filter(Boolean)
      if (parts.some((p) => p === '..')) {
        sendJson(res, 400, { error: 'Path berkas tidak valid' })
        return
      }
      const filePath = resolveInsideDir(DIST_DIR, ...parts)
      const st = filePath ? await fsp.stat(filePath).catch(() => null) : null
      if (!filePath || !st || !st.isFile()) {
        sendJson(res, 404, { error: 'Berkas tidak ditemukan' })
        return
      }
      const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return
      }
      res.writeHead(200, {
        ETag: etag,
        'Cache-Control': 'private, no-cache',
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': st.size,
      })
      if (req.method === 'HEAD') res.end()
      else streamFileToResponse(filePath, res, false)
      return
    }

    const isReservedBackendPath =
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/templates' ||
      pathname.startsWith('/templates/')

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
    } else if (isTransientDb) {
      sendJson(res, 503, { error: 'Koneksi database sedang terganggu sementara. Silakan coba lagi.' })
    } else {
      sendJson(res, 500, { error: 'Terjadi kesalahan internal server' })
    }
  }
})

function shutdown(signal) {
  console.log(`[${signal}] Menghentikan server...`)
  server.close(() => {
    Promise.resolve(dbPool ? dbPool.end() : null)
      .catch(() => {})
      .finally(() => process.exit(0))
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('unhandledRejection', (reason) => console.error('[UNHANDLED]', reason))
process.on('uncaughtException', (err) => console.error('[UNCAUGHT]', err))

async function boot() {
  server.listen(PORT, HOST, () => {
    console.log(`SiDANDI Preview Server mendengarkan di http://${HOST}:${PORT} (menyiapkan layanan...)`)
  })

  try {
    await ensureTemplatesDir()
    await ensureDataDir()
    await fsp.mkdir(LOCAL_TTD_DIR, { recursive: true })
    await initDatabase()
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
      await detectPdfEngine()
    }
    console.log(
      pdfEngine
        ? `[PDF] Mesin konversi: ${pdfEngineVersion}`
        : '[PDF] Tidak ada Microsoft Word/LibreOffice: preview PDF di server dinonaktifkan (pratinjau memakai tampilan DOCX).'
    )
    await seedR2FromLocalDir(TEMPLATES_DIR)
    // Urutan migrasi cold-boot: buat tabel inti + akun awal terlebih dahulu, lalu tabel relasional (arsip, 2FA, multi-company)
    await ensureAccountsTable()
    await ensureSessionsTable()
    await ensureActivityLogsTable()
    await ensureEmployeesTable()
    await ensureProjectsTable()
    await ensureCvDraftsTable()
    await ensureDefaultAccounts()
    await ensureArchiveTables()
    await ensureMasterJabatanTable()
    await ensureAuthSecurityTables()
    await ensureMultiCompanyTables()
    await devConsole.ensureTables()
    await loadSessionsFromDb()
    await devConsole.recordBootDeployment('ready')
    bootState = 'ready'
    console.log('[BOOT] Server siap.')
  } catch (err) {
    bootState = 'failed'
    bootError = describeBootError(err)
    console.error('[BOOT] Server gagal start:', bootError)
  }
}

boot().catch((err) => {
  console.error('[BOOT] Server gagal start:', describeBootError(err))
  process.exit(1)
})
