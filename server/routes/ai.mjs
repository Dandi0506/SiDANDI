import fsp from 'node:fs/promises'
import {
  getAvailableModelsForProvider,
  resolveAiProviderConfig,
  runUniversalAiCompletion,
  sanitizeModelOverride,
} from '../dev/aiLab.mjs'

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const HAS_DOC_INTENT_REGEX =
  /\b(buatkan|siapkan|bikin|susun|generate|isi)\s+(dokumen|referensi|template|surat|skk)\b|\b(dokumen|referensi|skk|template)\b/i

export function createAiRoutes({
  aiUsageFile,
  ensureDataDir,
  withFileLock,
  writeJsonAtomic,
  normalizeRole,
  normalizeUsername,
  getAllowedPagesForRole,
  getCurrentTemplateTree,
  requireIdentity,
  resolveRequestCompanyContext,
  listActiveCompanies,
  hasSystemDevAccess,
  readRawBody,
  sendJson,
  getDevConsole,
}) {
  const OLLAMA_BASE_URL = String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434')
    .trim()
    .replace(/\/+$/, '')
  // Default untuk GPU 8 GB (mis. RX 580 via Vulkan): model 7B Q4 (~4,7 GB) + konteks 4096 muat di VRAM.
  const OLLAMA_MODEL = String(process.env.OLLAMA_MODEL || 'qwen2.5:7b-instruct').trim()
  const OLLAMA_AUTH_TOKEN = String(process.env.OLLAMA_AUTH_TOKEN || '').trim()
  const OLLAMA_NUM_CTX = envInt('OLLAMA_NUM_CTX', 4096, 1024, 32768)
  const OLLAMA_NUM_PREDICT = envInt('OLLAMA_NUM_PREDICT', 700, 100, 4096)
  const OLLAMA_KEEP_ALIVE = String(process.env.OLLAMA_KEEP_ALIVE || '30m').trim()
  const AI_MAX_PROMPT_EMPLOYEES = envInt('AI_MAX_PROMPT_EMPLOYEES', 12, 1, 60)
  const AI_MAX_PROMPT_PROJECTS = envInt('AI_MAX_PROMPT_PROJECTS', 5, 1, 20)
  const AI_MAX_QUEUE = 3
  const AI_MIN_INTERVAL_MS = 1500
  const MAX_AI_RATE_ENTRIES = 1000
  const AI_LAST_REQUEST_AT = new Map()
  let aiRunning = 0
  const aiWaiters = []

  function getOllamaHeaders(extra = {}) {
    return {
      ...extra,
      ...(OLLAMA_AUTH_TOKEN ? { Authorization: `Bearer ${OLLAMA_AUTH_TOKEN}` } : {}),
    }
  }

  function acquireAiSlot() {
    if (aiRunning < 1) {
      aiRunning += 1
      return Promise.resolve(true)
    }
    if (aiWaiters.length >= AI_MAX_QUEUE) return Promise.resolve(false)
    return new Promise((resolve) => aiWaiters.push(() => resolve(true)))
  }

  function parseJsonObjectFromAiText(rawReply) {
    const cleanedJson = String(rawReply || '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim()
    const firstBrace = cleanedJson.indexOf('{')
    const lastBrace = cleanedJson.lastIndexOf('}')
    const jsonCandidate =
      firstBrace !== -1 && lastBrace > firstBrace
        ? cleanedJson.slice(firstBrace, lastBrace + 1)
        : cleanedJson
    return JSON.parse(jsonCandidate)
  }

  function consumeAiRateLimit(username) {
    const nowTs = Date.now()
    if (nowTs - (AI_LAST_REQUEST_AT.get(username) || 0) < AI_MIN_INTERVAL_MS) {
      return false
    }
    if (!AI_LAST_REQUEST_AT.has(username) && AI_LAST_REQUEST_AT.size >= MAX_AI_RATE_ENTRIES) {
      for (const [k, ts] of AI_LAST_REQUEST_AT.entries()) {
        if (nowTs - ts >= AI_MIN_INTERVAL_MS * 10) {
          AI_LAST_REQUEST_AT.delete(k)
        }
      }
      if (AI_LAST_REQUEST_AT.size >= MAX_AI_RATE_ENTRIES) {
        const oldestKey = AI_LAST_REQUEST_AT.keys().next().value
        if (oldestKey !== undefined) AI_LAST_REQUEST_AT.delete(oldestKey)
      }
    }
    AI_LAST_REQUEST_AT.set(username, nowTs)
    return true
  }

  function releaseAiSlot() {
    const next = aiWaiters.shift()
    if (next) next()
    else aiRunning -= 1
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
      const raw = await fsp.readFile(aiUsageFile, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  async function getRoleUsageSnapshot(role, companyId = '') {
    const safeRole = normalizeRole(role)
    const safeCo = String(companyId || '').trim().toLowerCase()
    const bucketKey = safeCo ? `${safeCo}:${safeRole}` : safeRole
    const store = await readRoleUsageStore()
    return store[bucketKey] || createEmptyRoleBucket(safeRole)
  }

  function recordRoleTokenUsage(args) {
    return withFileLock(aiUsageFile, () => recordRoleTokenUsageUnsafe(args))
  }

  async function recordRoleTokenUsageUnsafe({
    companyId = '',
    role,
    username,
    promptTokens = 0,
    completionTokens = 0,
  }) {
    const safeRole = normalizeRole(role)
    const safeCo = String(companyId || '').trim().toLowerCase()
    const bucketKey = safeCo ? `${safeCo}:${safeRole}` : safeRole
    const safeUser = normalizeUsername(username)
    const pTok = Math.max(0, Number(promptTokens) || 0)
    const cTok = Math.max(0, Number(completionTokens) || 0)
    const totalTok = pTok + cTok

    const store = await readRoleUsageStore()
    if (!store[bucketKey]) {
      store[bucketKey] = createEmptyRoleBucket(safeRole)
    }

    const roleBucket = store[bucketKey]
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

    await writeJsonAtomic(aiUsageFile, store)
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

    const hasDocOrFileVerb = /\b(siapkan|buatkan|buat|isi|generate|referensi|skk|kwitansi|invoice)\b/.test(clean)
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

  async function resolveAiActorRole(req, identity) {
    const isSystemDev =
      typeof hasSystemDevAccess === 'function' ? hasSystemDevAccess(identity) : identity.role === 'dev'
    let isTenantAdmin = identity.role === 'admin'
    let effectiveTenantRole = normalizeRole(identity.role)
    let companyCtx = null
    if (typeof resolveRequestCompanyContext === 'function') {
      companyCtx = await resolveRequestCompanyContext(req, identity)
      if (!isSystemDev) {
        isTenantAdmin = !companyCtx.invalidRequestedCompany && companyCtx.effectiveRole === 'admin'
        effectiveTenantRole =
          !companyCtx.invalidRequestedCompany && companyCtx.effectiveRole
            ? normalizeRole(companyCtx.effectiveRole)
            : 'user'
      }
    }
    return {
      isAdminLike: isSystemDev || isTenantAdmin,
      actorRole: isSystemDev ? 'dev' : effectiveTenantRole,
      companyCtx,
    }
  }

  async function handle(req, res, pathname, parsedUrl) {
    if (req.method === 'GET' && pathname === '/api/ai/status') {
      if (!(await requireIdentity(req, res))) return true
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
        return true
      }
      const status = await checkOllamaStatus()
      const ollamaModels = Array.isArray(status.models)
        ? status.models.map((id) => ({ id, label: id, tag: 'Ollama' }))
        : getAvailableModelsForProvider(aiCfg)
      sendJson(res, 200, { provider: 'ollama', availableModels: ollamaModels, ...status })
      return true
    }

    if (req.method === 'GET' && pathname === '/api/ai/usage') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      const { isAdminLike, actorRole, companyCtx } = await resolveAiActorRole(req, identity)
      const activeCompanyId = String(companyCtx?.activeCompanyId || '').trim().toLowerCase()
      if (companyCtx?.invalidRequestedCompany || !activeCompanyId) {
        sendJson(res, 403, {
          ok: false,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Akses perusahaan tidak sah untuk melihat statistik penggunaan AI.',
        })
        return true
      }
      const roleParam = isAdminLike
        ? normalizeRole(parsedUrl.searchParams.get('role'))
        : actorRole
      const roleUsage = await getRoleUsageSnapshot(roleParam, activeCompanyId)
      sendJson(res, 200, { ok: true, companyId: activeCompanyId, role: roleParam, roleUsage })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/ai/chat') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true

      const { actorRole, companyCtx } = await resolveAiActorRole(req, identity)
      const activeCompanyId = String(companyCtx?.activeCompanyId || '').trim().toLowerCase()
      if (companyCtx?.invalidRequestedCompany || !activeCompanyId) {
        sendJson(res, 403, {
          ok: false,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Akses perusahaan tidak sah untuk menggunakan Asisten AI.',
        })
        return true
      }

      if (!consumeAiRateLimit(identity.username)) {
        sendJson(res, 429, { error: 'Terlalu cepat. Tunggu sebentar sebelum mengirim lagi.' })
        return true
      }

      const raw = await readRawBody(req, 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const messages = Array.isArray(body.messages) ? body.messages : []
      const mode = String(body.mode || 'general')
      const context = body.context && typeof body.context === 'object' ? body.context : {}
      const actorUsername = identity.username

      if (messages.length === 0) {
        sendJson(res, 400, { error: 'Pesan tidak boleh kosong' })
        return true
      }

      const lastUserMessage = String(messages[messages.length - 1]?.text || '').trim()
      const isClarification = detectClarificationQuestion(lastUserMessage)

      const directNav = detectDirectNavigationIntent(lastUserMessage, actorRole)
      if (directNav) {
        const roleUsage = await recordRoleTokenUsage({
          companyId: activeCompanyId,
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
        return true
      }

      const accessibleCompanyIds = Array.isArray(companyCtx?.accessibleCompanyIds)
        ? companyCtx.accessibleCompanyIds.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
        : companyCtx?.activeCompanyId
          ? [String(companyCtx.activeCompanyId).trim().toLowerCase()]
          : []
      const uniqueAccessible = Array.from(new Set(accessibleCompanyIds))
      const knownRows =
        typeof listActiveCompanies === 'function' ? await listActiveCompanies().catch(() => []) : []
      const knownCompanyIds = Array.from(
        new Set([
          ...(Array.isArray(knownRows)
            ? knownRows.map((c) => String(c?.id ?? c?.companyId ?? c ?? '').trim().toLowerCase())
            : []),
          ...uniqueAccessible,
        ].filter(Boolean))
      )
      const currentTemplateTree =
        !companyCtx?.invalidRequestedCompany && uniqueAccessible.length > 0
          ? await getCurrentTemplateTree({
              accessibleCompanyIds: uniqueAccessible,
              activeCompanyId: String(companyCtx?.activeCompanyId || '').trim().toLowerCase(),
              knownCompanyIds,
              allowLegacy: uniqueAccessible.length >= 2,
            })
          : {}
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
        return true
      }

      const aiCfg = resolveAiProviderConfig(process.env)
      const requestedModel = sanitizeModelOverride(body.model, aiCfg.model, { cfg: aiCfg, env: process.env })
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
          const devConsole = getDevConsole?.()
          if (devConsole?.aiLab?.recordTrace) {
            await devConsole.aiLab.recordTrace({
              mode,
              model: `${extRes.provider}:${extRes.model}`,
              promptTokens: extRes.usage.promptTokens,
              completionTokens: extRes.usage.completionTokens,
              latencyMs: extRes.latencyMs,
              hasAction: Boolean(extRes.reply && /"action"\s*:/.test(extRes.reply)),
              status: extRes.ok ? 'ok' : 'error',
            })
          }
          if (!extRes.ok) {
            console.error('[AI] External provider non-OK:', extRes.error)
            sendJson(res, 503, { error: 'Asisten AI gagal merespons. Silakan coba lagi sebentar.' })
            return true
          }
          ollamaRes = { ok: true, status: 200 }
          data = {
            message: { content: extRes.reply },
            prompt_eval_count: extRes.usage.promptTokens,
            eval_count: extRes.usage.completionTokens,
          }
        } else {
          const t0 = Date.now()
          usedModelLabel = sanitizeModelOverride(requestedModel, OLLAMA_MODEL, {
            cfg: { provider: 'ollama', model: OLLAMA_MODEL },
            env: process.env,
          })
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
        sendJson(res, ollamaRes.status >= 500 ? 503 : ollamaRes.status, {
          error: 'Asisten lokal gagal merespons. Coba lagi sebentar.',
        })
        return true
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
        const parsed = parseJsonObjectFromAiText(rawReply)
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

          const cvEntry = Object.entries(currentTemplateTree).find(([j]) => j.toLowerCase() === 'cv')
          const cvMap = cvEntry?.[1] && typeof cvEntry[1] === 'object' ? cvEntry[1] : {}
          const cvFolders = Object.keys(cvMap).filter((f) => !String(f || '').startsWith('_'))

          const refEntry = Object.entries(currentTemplateTree).find(([j]) => j.toLowerCase() === 'referensi')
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
            const partialCvMatches = cvFolders.filter((f) => f.toLowerCase().includes(lastReplyLower))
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
        companyId: activeCompanyId,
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
      return true
    }

    if (req.method === 'POST' && pathname === '/api/ai/map-invoice-sheet') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true

      let companyCtx = null
      if (typeof resolveRequestCompanyContext === 'function') {
        companyCtx = await resolveRequestCompanyContext(req, identity)
        if (companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
          sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
          return true
        }
      }

      if (!consumeAiRateLimit(identity.username)) {
        sendJson(res, 429, { error: 'Terlalu cepat. Tunggu sebentar sebelum memetakan ulang dengan AI.' })
        return true
      }

      let raw
      try {
        raw = await readRawBody(req, 512 * 1024)
      } catch {
        sendJson(res, 413, { error: 'Payload data spreadsheet terlalu besar.' })
        return true
      }

      let body
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'Body JSON tidak valid.' })
        return true
      }

      const rawSheets = Array.isArray(body?.sheets) ? body.sheets.slice(0, 10) : []
      const rawFields = Array.isArray(body?.targetFields) ? body.targetFields.slice(0, 80) : []
      if (rawSheets.length === 0 || rawFields.length === 0) {
        sendJson(res, 400, { ok: false, error: 'Data sheet dan daftar target placeholder wajib diisi.' })
        return true
      }

      const aiCfg = resolveAiProviderConfig(process.env)
      if (aiCfg.provider !== 'ollama' && !aiCfg.configured) {
        sendJson(res, 503, {
          ok: false,
          configured: false,
          provider: aiCfg.provider,
          error: 'Provider AI belum terkonfigurasi di server. Pemetaan memakai mode heuristik.',
        })
        return true
      }

      const allowedTargets = []
      const allowedKeySet = new Set()
      for (const f of rawFields) {
        const key = String(f?.key || '').trim()
        if (!key || key.startsWith('%') || /^terbilang/i.test(key) || key.length > 80) continue
        if (allowedKeySet.has(key)) continue
        allowedKeySet.add(key)
        const label = String(f?.label || key).trim().slice(0, 80)
        const hint = String(f?.hint || '').trim().slice(0, 140)
        allowedTargets.push(`- ${key} (${label})${hint ? `: ${hint}` : ''}`)
      }
      if (allowedTargets.length === 0) {
        sendJson(res, 400, { ok: false, error: 'Tidak ada field target valid untuk dipetakan.' })
        return true
      }

      const sheetsText = rawSheets
        .map((s) => {
          const sheetName = String(s?.name || 'Sheet').trim().slice(0, 64)
          const rows = Array.isArray(s?.rows)
            ? s.rows
                .slice(0, 75)
                .map((r) => String(r || '').trim().slice(0, 420))
                .filter(Boolean)
            : []
          return `[Sheet: ${sheetName}]\n${rows.join('\n')}`
        })
        .join('\n\n')
        .slice(0, 22000)

      const heuristicEntries = Object.entries(body?.heuristicValues && typeof body.heuristicValues === 'object' ? body.heuristicValues : {})
        .filter(([k, v]) => allowedKeySet.has(k) && String(v || '').trim())
        .slice(0, 40)
        .map(([k, v]) => `- ${k} = ${String(v).trim().slice(0, 120)}`)

      const letterCtx = body?.letterContext && typeof body.letterContext === 'object' ? body.letterContext : {}
      const sysPrompt = [
        'Kamu adalah mesin pemetaan akuntansi & administrasi dokumen Indonesia (SiDANDI).',
        'Tugasmu: memetakan isi sel spreadsheet Excel/Google Sheets ke daftar key placeholder surat dengan AKURASI TINGGI.',
        'ATURAN KETAT:',
        '1) Petakan HANYA data yang benar-benar ada di isi spreadsheet di bawah. DILARANG mengarang angka, rekening, nomor surat, atau nama proyek.',
        '2) Untuk nilai uang (nilai_*, nominal*, biaya_*, harga_sewa_*, jumlah_*, ppn_*) dan persen (persen_*), WAJIB isi "numericValue" sebagai angka murni (mis. 63136800 atau 100) berdasarkan angka evaluasi di sel (bukan rumus). Untuk non-angka isi "numericValue": null.',
        '3) Jika ada subtotal sebelum PPN, PPN 11%, dan total termasuk PPN, bedakan secara tepat (jangan tertukar antara subtotal tanpa PPN vs total dengan PPN).',
        '4) Jika nilai di spreadsheet tidak ditemukan untuk suatu key, JANGAN masukkan key tersebut ke output.',
        '5) Cantumkan "source" sebagai lokasi sel, mis. "MC!R14", serta "confidence" ("high"|"medium"|"low") dan "reason" singkat (<12 kata).',
        '6) Balas HANYA JSON valid tanpa markdown:',
        '{"mappings":{"<key>":{"value":"...","numericValue":null,"source":"Sheet!R1","confidence":"high","reason":"..."}},"warnings":[]}',
        '',
        `Konteks surat: subPage=${String(letterCtx.activeSubPage || '-')}, sewaPreset=${String(letterCtx.sewaPreset || '-')}, terminPercent=${String(letterCtx.terminPercent || '-')}, template=${String(letterCtx.templateName || '-')}.`,
        'Daftar key target yang diizinkan:',
        allowedTargets.join('\n'),
        heuristicEntries.length > 0 ? `\nDeteksi heuristik awal (koreksi bila keliru / lengkapi yang kosong):\n${heuristicEntries.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n')

      const userPrompt = `Isi spreadsheet untuk dipetakan:\n\n${sheetsText}`
      const { actorRole, companyCtx: mapCompanyCtx } = await resolveAiActorRole(req, identity)
      const mapActiveCompanyId = String(mapCompanyCtx?.activeCompanyId || '').trim().toLowerCase()
      if (mapCompanyCtx?.invalidRequestedCompany || !mapActiveCompanyId) {
        sendJson(res, 403, {
          ok: false,
          code: 'TENANT_ACCESS_DENIED',
          error: 'Akses perusahaan tidak sah untuk pemetaan AI.',
        })
        return true
      }
      const requestedModel = sanitizeModelOverride(body?.model, aiCfg.model, { cfg: aiCfg, env: process.env })

      const gotSlot = await acquireAiSlot()
      if (!gotSlot) {
        sendJson(res, 429, { error: 'Asisten AI sedang sibuk. Coba lagi sebentar.' })
        return true
      }

      let rawReply = ''
      let usedModelLabel = aiCfg.model
      let aiLatencyMs = 0
      let usage = { promptTokens: 0, completionTokens: 0 }
      try {
        if (aiCfg.provider !== 'ollama') {
          const extRes = await runUniversalAiCompletion({
            systemPrompt: sysPrompt,
            messages: [{ role: 'user', content: userPrompt }],
            maxTokens: 1400,
            temperature: 0.1,
            modelOverride: requestedModel,
            jsonMode: true,
          })
          usedModelLabel = extRes.model
          aiLatencyMs = extRes.latencyMs
          usage = extRes.usage || usage
          const devConsole = getDevConsole?.()
          if (devConsole?.aiLab?.recordTrace) {
            await devConsole.aiLab.recordTrace({
              mode: 'invoice-sheet-map',
              model: `${extRes.provider}:${extRes.model}`,
              promptTokens: usage.promptTokens || 0,
              completionTokens: usage.completionTokens || 0,
              latencyMs: aiLatencyMs,
              hasAction: Boolean(extRes.ok),
              status: extRes.ok ? 'ok' : 'error',
            })
          }
          if (!extRes.ok) {
            console.error('[AI Map] External provider non-OK:', extRes.error)
            sendJson(res, 503, { ok: false, configured: true, error: 'Asisten AI gagal merespons. Silakan coba lagi sebentar.' })
            return true
          }
          rawReply = String(extRes.reply || '').trim()
        } else {
          const t0 = Date.now()
          usedModelLabel = sanitizeModelOverride(requestedModel, OLLAMA_MODEL, {
            cfg: { provider: 'ollama', model: OLLAMA_MODEL },
            env: process.env,
          })
          const ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
            method: 'POST',
            headers: getOllamaHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              model: usedModelLabel,
              messages: [
                { role: 'system', content: sysPrompt },
                { role: 'user', content: userPrompt },
              ],
              format: 'json',
              stream: false,
              keep_alive: OLLAMA_KEEP_ALIVE,
              options: {
                temperature: 0.1,
                num_ctx: OLLAMA_NUM_CTX,
                num_predict: 1200,
              },
            }),
            signal: AbortSignal.timeout(90000),
          })
          aiLatencyMs = Date.now() - t0
          if (!ollamaRes.ok) {
            console.error('[AI Map] Ollama non-OK:', ollamaRes.status)
            sendJson(res, 503, {
              ok: false,
              configured: false,
              provider: 'ollama',
              error: `Ollama tidak tersedia (${ollamaRes.status}). Pemetaan memakai mode heuristik.`,
            })
            return true
          }
          const ollamaData = await ollamaRes.json()
          rawReply = String(ollamaData?.message?.content || '').trim()
          usage = {
            promptTokens: Number(ollamaData?.prompt_eval_count) || 0,
            completionTokens: Number(ollamaData?.eval_count) || 0,
          }
        }
      } catch (err) {
        console.error('[AI Map] Provider failure:', err?.message || err)
        sendJson(res, 503, {
          ok: false,
          configured: aiCfg.configured,
          provider: aiCfg.provider,
          error: 'Gagal menghubungi penyedia AI. Silakan coba lagi sebentar.',
        })
        return true
      } finally {
        releaseAiSlot()
      }

      let parsedObj = null
      try {
        parsedObj = parseJsonObjectFromAiText(rawReply)
      } catch {
        sendJson(res, 502, { ok: false, error: 'Respons AI bukan JSON pemetaan yang valid.' })
        return true
      }

      const rawMappings = parsedObj?.mappings && typeof parsedObj.mappings === 'object' ? parsedObj.mappings : {}
      const cleanMappings = {}
      for (const [k, cand] of Object.entries(rawMappings)) {
        const cleanKey = String(k || '').trim()
        if (!allowedKeySet.has(cleanKey) || !cand || typeof cand !== 'object') continue
        const val = cand.value == null ? '' : String(cand.value).trim().slice(0, 400)
        const num =
          typeof cand.numericValue === 'number' && Number.isFinite(cand.numericValue)
            ? cand.numericValue
            : null
        if (!val && num === null) continue
        cleanMappings[cleanKey] = {
          value: val,
          numericValue: num,
          source: String(cand.source || '').trim().slice(0, 80) || 'AI Sheet Mapper',
          confidence:
            cand.confidence === 'high' || cand.confidence === 'low' ? cand.confidence : 'medium',
          reason: String(cand.reason || '').trim().slice(0, 120),
        }
      }

      const warnings = Array.isArray(parsedObj?.warnings)
        ? parsedObj.warnings.map((w) => String(w || '').trim().slice(0, 200)).filter(Boolean).slice(0, 10)
        : []

      await recordRoleTokenUsage({
        companyId: mapActiveCompanyId,
        role: actorRole,
        username: identity.username,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      })

      sendJson(res, 200, {
        ok: true,
        provider: aiCfg.provider,
        modelUsed: usedModelLabel,
        latencyMs: aiLatencyMs,
        mappings: cleanMappings,
        warnings,
      })
      return true
    }

    return false
  }

  return {
    checkOllamaStatus,
    getRateLimitCount: () => AI_LAST_REQUEST_AT.size,
    handle,
  }
}
