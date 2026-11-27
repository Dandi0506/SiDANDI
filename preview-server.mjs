import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const PORT = Number(process.env.PREVIEW_SERVER_PORT || 3001)
const HOST = String(process.env.PREVIEW_SERVER_HOST || '0.0.0.0').trim() || '0.0.0.0'
const ROOT_DIR = process.cwd()
const TEMPLATES_DIR = path.join(ROOT_DIR, 'public', 'templates')
const DATA_DIR = path.join(ROOT_DIR, 'data')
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

const ADMIN_TOKENS = new Set([
  'SIDANDI_DEV_TOKEN_2026',
  'SIDANDI_ADMIN_TOKEN_2026',
])

const ONLINE_USERS = new Map()
const ONLINE_TIMEOUT_MS = 45 * 1000

const HAS_DOC_INTENT_REGEX =
  /\b(buatkan|siapkan|bikin|susun|generate|isi)\s+(dokumen|referensi|template|surat|skk)\b|\b(dokumen|referensi|skk|template)\b/i

function isAuthorizedAdmin(req) {
  const authHeader = String(req.headers['authorization'] || '')
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  return ADMIN_TOKENS.has(token)
}

const FIXED_TOKEN_IDENTITIES = new Map([
  ['SIDANDI_DEV_TOKEN_2026', { role: 'dev', username: 'dev' }],
  ['SIDANDI_ADMIN_TOKEN_2026', { role: 'admin', username: 'admin' }],
  ['SIDANDI_USER_TOKEN_2026', { role: 'user', username: 'user' }],
])

/**
 * Identitas diambil dari token Bearer (bukan dari body request).
 * CATATAN: selama login masih di sisi klien, token ini tetap bisa dibaca dari bundle;
 * ini mencegah akses tanpa token dan pemalsuan role/username lewat body, bukan pengganti login server-side.
 */
function resolveIdentity(req) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return null
  const fixed = FIXED_TOKEN_IDENTITIES.get(token)
  if (fixed) return fixed
  const m = /^SIDANDI_(DEV|ADMIN|USER)_CUSTOM_(.+)$/.exec(token)
  if (m) return { role: m[1].toLowerCase(), username: normalizeUsername(m[2]) }
  return null
}

function requireIdentity(req, res) {
  const identity = resolveIdentity(req)
  if (!identity) {
    sendJson(res, 401, { error: 'Token tidak valid atau belum login' })
    return null
  }
  return identity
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
  const base = ['dokumen', 'pegawai', 'proyek', 'timesheet', 'log-aktivitas']
  if (role === 'dev') {
    return [...base, 'online-users', 'buat-akun']
  }
  if (role === 'admin') {
    return [...base, 'online-users']
  }
  return base
}

function getClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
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

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Jenis, X-Folder, X-Filename, ngrok-skip-browser-warning'
  )
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function ensureDataDir() {
  await fsp.mkdir(DATA_DIR, { recursive: true })
}

// Serialisasi baca-ubah-tulis per file agar dua request bersamaan tidak saling menimpa
const fileLocks = new Map()
function withFileLock(key, task) {
  const prev = fileLocks.get(key) || Promise.resolve()
  const run = prev.catch(() => {}).then(task)
  fileLocks.set(key, run.catch(() => {}))
  return run
}

// Tulis ke file sementara lalu rename, sehingga file tidak pernah setengah tertulis
async function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fsp.rename(tmp, file)
}

function appendServerActivityLog(entry) {
  return withFileLock(ACTIVITY_LOGS_FILE, () => appendServerActivityLogUnsafe(entry))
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
    '3) Siapkan & isi dokumen/referensi atas perintah langsung: {"reply":"Menyiapkan dokumen dan mengisi placeholder…","action":{"type":"PREPARE_DOCUMENT","jenis":"Referensi","folder":"ref dandi","fileName":"tes referensi","placeholders":{}}}',
    `Nilai "page" yang valid untuk role ${role.toUpperCase()}: ${allowedPages.map((p) => `"${p}"`).join(', ')}.`,
    'Gunakan "PREPARE_DOCUMENT" HANYA ketika pengguna memberi perintah eksplisit untuk menyiapkan, membuatkan, mengekstrak SKK, atau mengisi dokumen/referensi. Cocokkan "jenis", "folder", dan "fileName" dengan katalog di atas.',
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

function readRawBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0

    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Ukuran payload melebihi batas maksimal'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function convertDocxBufferToPdfBuffer(docxBuffer) {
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

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res)

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = parsedUrl.pathname

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, service: 'sidandi-preview-server' })
      return
    }

    if (req.method === 'GET' && pathname === '/api/ai/status') {
      if (!requireIdentity(req, res)) return
      const status = await checkOllamaStatus()
      sendJson(res, 200, status)
      return
    }

    if (req.method === 'GET' && pathname === '/api/ai/usage') {
      const identity = requireIdentity(req, res)
      if (!identity) return
      // Non-admin hanya boleh melihat penggunaan role-nya sendiri
      const isAdminLike = identity.role === 'dev' || identity.role === 'admin'
      const roleParam = isAdminLike
        ? normalizeRole(parsedUrl.searchParams.get('role'))
        : identity.role
      const roleUsage = await getRoleUsageSnapshot(roleParam)
      sendJson(res, 200, { ok: true, role: roleParam, roleUsage })
      return
    }

    if (req.method === 'POST' && pathname === '/api/activity-logs') {
      const identity = requireIdentity(req, res)
      if (!identity) return
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      // actor & role selalu dari token, bukan dari klaim klien
      await appendServerActivityLog({ ...body, actor: identity.username, role: identity.role })
      sendJson(res, 200, { ok: true, id: body?.id || null })
      return
    }

    if (req.method === 'POST' && pathname === '/api/ai/chat') {
      const identity = requireIdentity(req, res)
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

      const currentTemplateTree = await scanTemplateTree()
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

      let ollamaRes
      let data
      try {
      ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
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
      if (ollamaRes.ok) data = await ollamaRes.json()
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
        const parsed = JSON.parse(rawReply)
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.reply === 'string' && parsed.reply.trim()) {
            reply = parsed.reply.trim()
          }
          if (parsed.action && typeof parsed.action === 'object') {
            action = parsed.action
          }
        }
      } catch {
        // JSON terpotong (mis. mencapai num_predict): jangan tampilkan JSON mentah ke pengguna
        if (rawReply.startsWith('{')) {
          reply = 'Jawaban asisten terpotong sebelum selesai. Coba ulangi dengan perintah yang lebih singkat.'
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
        action = {
          type: 'PREPARE_DOCUMENT',
          jenis: typeof action.jenis === 'string' ? action.jenis.trim() : '',
          folder: typeof action.folder === 'string' ? action.folder.trim() : '',
          fileName: typeof action.fileName === 'string' ? action.fileName.trim() : '',
          templateIndex:
            typeof action.templateIndex === 'number' && Number.isFinite(action.templateIndex)
              ? action.templateIndex
              : undefined,
          placeholders: cleanPlaceholders,
          autoSave: Boolean(action.autoSave),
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
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/users/heartbeat') {
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = String(body.username || '').trim().toLowerCase()
      const role = normalizeRole(body.role)
      const page = String(body.page || 'dokumen').trim()
      const ip = getClientIp(req)

      if (!username) {
        sendJson(res, 400, { error: 'Username wajib diisi' })
        return
      }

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
      const raw = await readRawBody(req, 64 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = String(body.username || '').trim().toLowerCase()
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
      if (!isAuthorizedAdmin(req)) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya DEV atau Admin yang diizinkan memantau daftar user online.',
        })
        return
      }

      const users = cleanupAndGetOnlineUsers()
      sendJson(res, 200, { ok: true, count: users.length, users })
      return
    }

    if (req.method === 'GET' && pathname === '/api/templates') {
      const tree = await scanTemplateTree()
      sendJson(res, 200, tree)
      return
    }

    if (req.method === 'GET' && pathname === '/api/templates/file') {
      const id = parsedUrl.searchParams.get('id') || ''
      const relPath = decodeBase64Url(id)
      const parts = relPath.split('/').filter(Boolean)
      const filePath = resolveInsideDir(TEMPLATES_DIR, ...parts)

      if (!filePath || !fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File template tidak ditemukan' })
        return
      }

      const stat = await fsp.stat(filePath)
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': stat.size,
      })
      fs.createReadStream(filePath).pipe(res)
      return
    }

    if (req.method === 'POST' && pathname === '/api/templates/folder') {
      if (!isAuthorizedAdmin(req)) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya DEV atau Admin yang diizinkan membuat folder baru.',
        })
        return
      }

      const raw = await readRawBody(req, 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, 'Umum')
      const folder = sanitizeSegment(body.folder, '')

      if (!folder) {
        sendJson(res, 400, { error: 'Nama folder tidak boleh kosong' })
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

    if (req.method === 'POST' && pathname === '/api/templates/upload') {
      if (!isAuthorizedAdmin(req)) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya DEV atau Admin yang diizinkan mengunggah template.',
        })
        return
      }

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

      const targetDir = resolveInsideDir(TEMPLATES_DIR, jenis, folder)
      if (!targetDir) {
        sendJson(res, 400, { error: 'Direktori tujuan tidak valid' })
        return
      }

      const fileBuffer = await readRawBody(req)
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'File kosong' })
        return
      }

      await fsp.mkdir(targetDir, { recursive: true })
      const destFile = path.join(targetDir, safeFilename)
      await fsp.writeFile(destFile, fileBuffer)

      const tree = await scanTemplateTree()
      const fileId = encodeBase64Url(`${jenis}/${folder}/${safeFilename}`)
      sendJson(res, 200, {
        ok: true,
        jenis,
        folder,
        fileName: safeFilename,
        url: `/api/templates/file?id=${fileId}`,
        tree,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/preview-pdf') {
      const docxBuffer = await readRawBody(req)
      if (!docxBuffer || docxBuffer.length === 0) {
        sendJson(res, 400, { error: 'Dokumen DOCX kosong' })
        return
      }

      const pdfBuffer = await convertDocxBufferToPdfBuffer(docxBuffer)
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuffer.length,
      })
      res.end(pdfBuffer)
      return
    }

    sendJson(res, 404, { error: 'Endpoint tidak ditemukan' })
  } catch (err) {
    console.error('[preview-server error]:', err)
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Terjadi kesalahan internal server',
    })
  }
})

server.listen(PORT, HOST, async () => {
  await ensureTemplatesDir()
  await ensureDataDir()
  console.log(`SiDANDI Preview Server berjalan di http://localhost:${PORT} (host: ${HOST})`)
})