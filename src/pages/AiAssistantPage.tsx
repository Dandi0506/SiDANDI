import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import type { Employee, Project } from '../types'
import type { AuthSession, UserRole } from '../components/LoginPage'
import { IconDownload } from '../components/ActionIcons'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { useToast } from '../components/toastContext'
import { getApiBase } from '../apiBase'

export interface AiActionPayload {
  type?: 'NONE' | 'NAVIGATE' | 'PREPARE_DOCUMENT' | string
  page?: string
  jenis?: string
  folder?: string
  fileName?: string
  skkFolder?: string
  templateIndex?: number
  placeholders?: Record<string, string>
  autoSave?: boolean
}

interface Props {
  active: boolean
  session?: AuthSession | null
  activeCompanyId?: string
  projects?: Project[]
  employees?: Employee[]
  projectIndex?: number
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
  onAiAction?: (action: AiActionPayload) => void
}

interface ChatMessage {
  id: string
  sender: 'assistant' | 'user'
  time: string
  text: string
  mode?: string
  modelUsed?: string
  latencyMs?: number
  isFallback?: boolean
}

interface ChatThread {
  id: string
  title: string
  updatedAt: string
  messages: ChatMessage[]
}

interface RoleTokenUsage {
  role: string
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

interface AvailableModelOption {
  id: string
  label: string
  tag?: string
}

interface EmployeeContextItem {
  id: number
  nama: string
  nip: string
  jabatan: string
  unit: string
  status: string
  skk?: string
  pengalamanTahun?: number
  score?: number
}

const STORAGE_THREADS_PREFIX = 'sidandi_ai_threads_v1'
const STORAGE_SELECTED_MODEL_KEY = 'sidandi_ai_selected_model_v1'

let chatSeq = 0
function nextChatMsgId(prefix: string): string {
  chatSeq += 1
  return `${prefix}-${Date.now()}-${chatSeq}`
}

const DOCUMENT_INTENT_REGEX =
  /\b(buatkan|siapkan|bikin|susun|generate|isi)\s+(dokumen|referensi|template|surat|skk)\b|\b(dokumen|referensi|skk|template)\b/i

const STOPWORDS = new Set([
  'buatkan', 'siapkan', 'bikin', 'susun', 'generate', 'dokumen', 'referensi', 'template',
  'surat', 'untuk', 'sebagai', 'dengan', 'dan', 'atau', 'yang', 'pada', 'dari', 'pegawai',
  'jabatan', 'saya', 'kamu', 'tolong', 'buka', 'halaman', 'pindah', 'ke', 'di', 'isi',
])

const ASSISTANT_MODES = [
  { id: 'general', label: 'Asisten SiDANDI', desc: 'Ringkasan & bantuan kerja harian' },
  { id: 'dokumen', label: 'Dokumen & SKK', desc: 'Cek isian template & administrasi' },
  { id: 'proyek', label: 'Proyek & Personil', desc: 'Analisis progres & status tim' },
] as const

const STARTER_CARDS = [
  {
    tag: 'Proyek',
    title: 'Ringkas status proyek aktif',
    prompt: 'Buatkan ringkasan singkat progres proyek yang sedang aktif beserta konteks personilnya.',
  },
  {
    tag: 'Personil',
    title: 'Cek daftar pegawai aktif',
    prompt: 'Siapa saja personil yang berstatus Aktif saat ini beserta jabatan dan unitnya?',
  },
  {
    tag: 'Dokumen',
    title: 'Susun draf surat referensi',
    prompt: 'Bantu cek komponen wajib surat referensi pengalaman kerja tenaga ahli untuk proyek aktif.',
  },
  {
    tag: 'Navigasi',
    title: 'Buka modul Dokumen',
    prompt: 'Buka halaman dokumen sekarang.',
  },
]

const QUICK_FOLLOWUPS = [
  { label: 'Buat lebih ringkas', prompt: 'Ringkas jawaban sebelumnya menjadi 3 poin utama yang padat.' },
  { label: 'Format poin-poin', prompt: 'Ubah jawaban sebelumnya ke format poin-poin rapi siap tempel.' },
  { label: 'Gaya surat resmi', prompt: 'Susun ulang dalam gaya bahasa surat administrasi resmi Bahasa Indonesia.' },
]

function normalizeRoleKey(session?: AuthSession | null): string {
  const clean = String(session?.role || 'user').trim().toLowerCase()
  if (clean === 'dev' || clean === 'admin') return clean
  return 'user'
}

function normalizeUserKey(session?: AuthSession | null): string {
  const clean = String(session?.username || 'guest')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
  return clean || 'guest'
}

function normalizeCompanyKey(companyId?: string): string {
  const clean = String(companyId || 'default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
  return clean || 'default'
}

function getThreadsStorageKey(session?: AuthSession | null, activeCompanyId?: string): string {
  return `${STORAGE_THREADS_PREFIX}:${normalizeCompanyKey(activeCompanyId)}:${normalizeRoleKey(session)}:${normalizeUserKey(session)}`
}

function getNowClock(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function getNowStamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function createInitialThread(): ChatThread {
  return {
    id: `THR-${Date.now()}`,
    title: 'Percakapan Baru',
    updatedAt: getNowStamp(),
    messages: [],
  }
}

function sanitizeMessageMode(rawMode?: string): string {
  if (!rawMode) return 'Asisten SiDANDI'
  const cleaned = rawMode.replace(/\s*·\s*qwen[\w.:-]*/gi, '').trim()
  if (!cleaned || cleaned === 'SiDANDI Assist') return 'Asisten SiDANDI'
  return cleaned
}

function loadStoredThreads(session?: AuthSession | null, activeCompanyId?: string): ChatThread[] {
  const key = getThreadsStorageKey(session, activeCompanyId)
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return [createInitialThread()]
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((thread: ChatThread) => ({
        ...thread,
        messages: Array.isArray(thread.messages)
          ? thread.messages.map((msg: ChatMessage) => ({
              ...msg,
              mode: msg.sender === 'assistant' ? sanitizeMessageMode(msg.mode) : msg.mode,
            }))
          : [],
      }))
    }
    return [createInitialThread()]
  } catch {
    return [createInitialThread()]
  }
}

function serializeEmployee(emp: Employee, score?: number): EmployeeContextItem {
  const ext = emp as Employee & { skk?: string; pengalamanTahun?: number }
  return {
    id: emp.id,
    nama: emp.nama,
    nip: emp.nip,
    jabatan: emp.jabatan,
    unit: emp.unit,
    status: emp.status,
    ...(ext.skk ? { skk: ext.skk } : {}),
    ...(typeof ext.pengalamanTahun === 'number' ? { pengalamanTahun: ext.pengalamanTahun } : {}),
    ...(typeof score === 'number' ? { score } : {}),
  }
}

function findMatchingEmployees(prompt: string, allEmployees: Employee[]): EmployeeContextItem[] {
  const lower = prompt.toLowerCase()
  const tokens = lower
    .split(/[^a-z0-9à-ÿ]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))

  if (tokens.length === 0) return []

  return allEmployees
    .map((emp) => {
      const ext = emp as Employee & { skk?: string }
      const hay = `${emp.nama} ${emp.nip} ${emp.jabatan} ${emp.unit} ${emp.status} ${ext.skk ?? ''}`.toLowerCase()
      const matchedTokens = tokens.filter((tok) => hay.includes(tok))
      return serializeEmployee(emp, matchedTokens.length)
    })
    .filter((item) => (item.score ?? 0) > 0)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
}

function guardDocumentAction(
  rawAction: AiActionPayload | undefined,
  userPrompt: string,
  allEmployees: Employee[],
): AiActionPayload | null {
  if (!rawAction || rawAction.type === 'NONE') return null

  const wantsDocument = DOCUMENT_INTENT_REGEX.test(userPrompt)
  const targetPage = String(rawAction.page || '').trim().toLowerCase()

  if (wantsDocument && rawAction.type === 'NAVIGATE' && targetPage === 'pegawai') {
    const matches = findMatchingEmployees(userPrompt, allEmployees)
    const topMatch = matches.length === 1 ? matches[0] : undefined
    return {
      type: 'PREPARE_DOCUMENT',
      jenis: 'Referensi',
      folder: 'Referensi',
      placeholders: {
        ...(topMatch
          ? {
              nama: topMatch.nama,
              jabatan: topMatch.jabatan,
              nip: topMatch.nip,
              unit: topMatch.unit,
              ...(topMatch.skk ? { skk: topMatch.skk } : {}),
            }
          : {}),
        ...(rawAction.placeholders || {}),
      },
    }
  }

  return rawAction
}

/** Renderer teks kaya ringan (XSS-safe): mendukung **bold**, `code`, fenced code block + salin, & daftar poin. */
function renderInlineTokens(line: string, keyPrefix: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${keyPrefix}-b-${idx}`}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={`${keyPrefix}-c-${idx}`} className="ai-inline-code">{part.slice(1, -1)}</code>
    }
    return <span key={`${keyPrefix}-t-${idx}`}>{part}</span>
  })
}

function unwrapJsonReplyText(rawText: string): string {
  const raw = String(rawText || '').trim()
  if (!raw) return ''
  if (!raw.startsWith('{') && !/^```(?:json)?\s*\{/i.test(raw)) return raw
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
    const parsed = JSON.parse(cleaned)
    if (parsed && typeof parsed === 'object' && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      return parsed.reply.trim()
    }
  } catch {
    const m = raw.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)"/)
    if (m?.[1]) {
      try {
        return JSON.parse(`"${m[1]}"`)
      } catch {
        return m[1].replace(/\\n/g, '\n')
      }
    }
  }
  return raw
}

function RichMessageText({
  text,
  onCopyCode,
  copiedCodeKey,
}: {
  text: string
  onCopyCode: (code: string, key: string) => void
  copiedCodeKey: string | null
}) {
  const displayText = unwrapJsonReplyText(text)
  const segments = displayText.split(/(```[\s\S]*?```)/g)
  return (
    <div className="ai-rich-text">
      {segments.map((seg, segIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const inner = seg.slice(3, -3)
          const nlIdx = inner.indexOf('\n')
          const lang = nlIdx > -1 ? inner.slice(0, nlIdx).trim() : ''
          const code = nlIdx > -1 ? inner.slice(nlIdx + 1).replace(/\n$/, '') : inner.trim()
          const codeKey = `code-${segIdx}-${code.slice(0, 16)}`
          return (
            <div key={codeKey} className="ai-code-block">
              <div className="ai-code-head">
                <span>{lang || 'kode'}</span>
                <button
                  type="button"
                  className="ai-mini-action"
                  onClick={() => onCopyCode(code, codeKey)}
                >
                  {copiedCodeKey === codeKey ? 'Tersalin' : 'Salin'}
                </button>
              </div>
              <pre><code>{code}</code></pre>
            </div>
          )
        }

        const lines = seg.split('\n')
        return (
          <div key={`txt-${segIdx}`} className="ai-rich-block">
            {lines.map((rawLine, lineIdx) => {
              const trimmed = rawLine.trim()
              if (!trimmed) return <div key={`sp-${lineIdx}`} className="ai-rich-gap" />
              const bulletMatch = trimmed.match(/^(?:[-•*]|\d+[.)])\s+(.*)$/)
              if (bulletMatch) {
                return (
                  <div key={`li-${lineIdx}`} className="ai-rich-li">
                    <span className="ai-rich-bullet" aria-hidden="true">•</span>
                    <span>{renderInlineTokens(bulletMatch[1], `${segIdx}-${lineIdx}`)}</span>
                  </div>
                )
              }
              return (
                <p key={`p-${lineIdx}`} className="ai-rich-p">
                  {renderInlineTokens(rawLine, `${segIdx}-${lineIdx}`)}
                </p>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export default function AiAssistantPage({
  active,
  session,
  activeCompanyId = '',
  projects = [],
  employees = [],
  projectIndex = 0,
  onLogActivity,
  onAiAction,
}: Props) {
  const toast = useToast()
  const activeRole = normalizeRoleKey(session)
  const activeUsername = normalizeUserKey(session)
  const sessionToken = session?.token ?? ''
  const isDev = session?.role === 'dev'
  const storageKey = getThreadsStorageKey(session, activeCompanyId)

  const activeProject = projects[projectIndex] ?? projects[0]
  const activeEmployeeCount = employees.filter((e) => e.status === 'Aktif').length
  const cutiEmployeeCount = employees.filter((e) => e.status === 'Cuti').length
  const nonaktifEmployeeCount = employees.filter((e) => e.status === 'Nonaktif').length

  const [threadStore, setThreadStore] = useState<{
    scopeKey: string
    threads: ChatThread[]
    activeThreadId: string
  }>(() => {
    const loaded = loadStoredThreads(session, activeCompanyId)
    return {
      scopeKey: storageKey,
      threads: loaded,
      activeThreadId: loaded[0]?.id ?? '',
    }
  })

  if (threadStore.scopeKey !== storageKey) {
    const loaded = loadStoredThreads(session, activeCompanyId)
    setThreadStore({
      scopeKey: storageKey,
      threads: loaded,
      activeThreadId: loaded[0]?.id ?? '',
    })
  }

  const threads = threadStore.threads
  const activeThreadId = threadStore.activeThreadId

  const setThreads = useCallback((updater: ChatThread[] | ((prev: ChatThread[]) => ChatThread[])) => {
    setThreadStore((prev) => ({
      ...prev,
      threads: typeof updater === 'function' ? updater(prev.threads) : updater,
    }))
  }, [])

  const setActiveThreadId = useCallback((nextId: string) => {
    setThreadStore((prev) => ({
      ...prev,
      activeThreadId: nextId,
    }))
  }, [])

  const [modeId, setModeId] = useState<(typeof ASSISTANT_MODES)[number]['id']>('general')
  const [promptInput, setPromptInput] = useState('')
  const [thinkingThreadId, setThinkingThreadId] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null)
  const [providerName, setProviderName] = useState<string>('')
  const [availableModels, setAvailableModels] = useState<AvailableModelOption[]>([])
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_SELECTED_MODEL_KEY) || ''
    } catch {
      return ''
    }
  })
  const [includeContext, setIncludeContext] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? !window.matchMedia('(max-width: 820px)').matches : true
  )
  const [threadSearch, setThreadSearch] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null)
  const [roleUsage, setRoleUsage] = useState<RoleTokenUsage>({
    role: activeRole,
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  })

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const scrollEndRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const statusAbortRef = useRef<AbortController | null>(null)
  const copyMsgTimerRef = useRef<number | null>(null)
  const copyCodeTimerRef = useRef<number | null>(null)

  const currentThread =
    threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? createInitialThread()
  const currentMode = ASSISTANT_MODES.find((m) => m.id === modeId) ?? ASSISTANT_MODES[0]
  const isThinking = thinkingThreadId === currentThread.id
  const isBusy = thinkingThreadId !== null

  const filteredThreads = useMemo(() => {
    const q = threadSearch.trim().toLowerCase()
    if (!q) return threads
    return threads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.messages.some((m) => m.text.toLowerCase().includes(q))
    )
  }, [threads, threadSearch])

  const checkAiStatusAndUsage = useCallback(async () => {
    statusAbortRef.current?.abort()
    const controller = new AbortController()
    statusAbortRef.current = controller
    const baseUrl = getApiBase()
    const authHeaders: Record<string, string> = {}
    if (sessionToken) authHeaders.Authorization = `Bearer ${sessionToken}`
    if (activeCompanyId) authHeaders['X-Company-Id'] = activeCompanyId
    try {
      const [statusRes, usageRes] = await Promise.all([
        fetch(`${baseUrl}/api/ai/status`, { headers: authHeaders, signal: controller.signal }),
        fetch(`${baseUrl}/api/ai/usage?role=${encodeURIComponent(activeRole)}`, {
          headers: authHeaders,
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted) return

      if (!statusRes.ok) {
        setEngineOnline(false)
      } else {
        const data = await statusRes.json()
        if (controller.signal.aborted) return
        setEngineOnline(Boolean(data?.online && data?.hasModel))
        setProviderName(String(data?.provider || ''))
        const modelsList: AvailableModelOption[] = Array.isArray(data?.availableModels)
          ? data.availableModels
          : data?.model
            ? [{ id: String(data.model), label: String(data.model) }]
            : []
        setAvailableModels(modelsList)
        setSelectedModel((prev) => {
          if (prev && modelsList.some((m) => m.id === prev)) return prev
          const fallback = String(data?.model || modelsList[0]?.id || '')
          return fallback
        })
      }

      if (usageRes.ok) {
        const usageData = await usageRes.json()
        if (controller.signal.aborted) return
        if (usageData?.roleUsage && typeof usageData.roleUsage === 'object') {
          setRoleUsage({
            role: (usageData.role === 'dev' || usageData.role === 'admin' || usageData.role === 'user'
              ? usageData.role
              : activeRole) as UserRole,
            requests: Number(usageData.roleUsage.requests || 0),
            promptTokens: Number(usageData.roleUsage.promptTokens || 0),
            completionTokens: Number(usageData.roleUsage.completionTokens || 0),
            totalTokens: Number(usageData.roleUsage.totalTokens || 0),
          })
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setEngineOnline(false)
    }
  }, [activeCompanyId, activeRole, sessionToken])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void checkAiStatusAndUsage()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      statusAbortRef.current?.abort()
    }
  }, [active, checkAiStatusAndUsage])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      statusAbortRef.current?.abort()
      if (copyMsgTimerRef.current !== null) window.clearTimeout(copyMsgTimerRef.current)
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(threads.slice(0, 15)))
    } catch {
      // Abaikan jika localStorage penuh
    }
  }, [threads, storageKey])

  useEffect(() => {
    if (!selectedModel) return
    try {
      localStorage.setItem(STORAGE_SELECTED_MODEL_KEY, selectedModel)
    } catch {
      // Abaikan
    }
  }, [selectedModel])

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [currentThread.messages.length, isThinking, active])

  function resizeTextarea() {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }

  function buildFallbackResponse(userText: string, reason?: string): string {
    const projName = activeProject?.nama || 'Proyek Pengawasan Aktif'
    const projProgress = activeProject?.progres ?? 0
    return (
      `**Asisten SiDANDI (Mode Offline)**\n` +
      (reason ? `Info: ${reason}\n\n` : '\n') +
      `Pesan diterima: "${userText}"\n` +
      `- Konteks proyek aktif: **${projName}** (progres ${projProgress}%)\n` +
      `- Pegawai aktif: **${activeEmployeeCount}/${employees.length}** personil\n\n` +
      `Layanan asisten sedang tidak tersedia. Coba pilih model lain atau muat ulang status koneksi.`
    )
  }

  async function requestAiReply(
    historyMessages: ChatMessage[],
    selectedMode: string,
    signal: AbortSignal
  ): Promise<{ text: string; isFallback: boolean; modelUsed?: string; latencyMs?: number }> {
    const lastUserText = historyMessages[historyMessages.length - 1]?.text || ''
    const employeeMatches = includeContext ? findMatchingEmployees(lastUserText, employees) : []

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`
      if (activeCompanyId) headers['X-Company-Id'] = activeCompanyId

      const res = await fetch(`${getApiBase()}/api/ai/chat`, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          mode: selectedMode,
          model: selectedModel || undefined,
          session: {
            username: session?.username || activeUsername,
            role: session?.role || activeRole,
          },
          messages: historyMessages,
          context: includeContext
            ? {
                activeProject: activeProject
                  ? {
                      nama: activeProject.nama,
                      status: activeProject.status,
                      progres: activeProject.progres,
                      periode: activeProject.periode,
                      pic: activeProject.pic,
                    }
                  : null,
                projectsPreview: projects.slice(0, 10).map((p) => ({
                  nama: p.nama,
                  status: p.status,
                  progres: p.progres,
                  pic: p.pic,
                })),
                employeesSummary: {
                  total: employees.length,
                  aktif: activeEmployeeCount,
                  cuti: cutiEmployeeCount,
                  nonaktif: nonaktifEmployeeCount,
                },
                employeesPreview: employees.slice(0, 15).map((e) => serializeEmployee(e)),
                employeesAll: employees.slice(0, 60).map((e) => serializeEmployee(e)),
                employeeMatches,
              }
            : {},
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (res.status === 503) setEngineOnline(false)
        return {
          text: buildFallbackResponse(lastUserText, data?.detail || data?.error || `HTTP ${res.status}`),
          isFallback: true,
        }
      }

      setEngineOnline(true)
      if (data?.roleUsage && typeof data.roleUsage === 'object') {
        setRoleUsage({
          role: activeRole,
          requests: Number(data.roleUsage.requests || 0),
          promptTokens: Number(data.roleUsage.promptTokens || 0),
          completionTokens: Number(data.roleUsage.completionTokens || 0),
          totalTokens: Number(data.roleUsage.totalTokens || 0),
        })
      }

      const safeAction = guardDocumentAction(data?.action, lastUserText, employees)
      if (safeAction && onAiAction) {
        onAiAction(safeAction)
      }

      return {
        text: String(data?.reply || '').trim() || 'Asisten tidak mengembalikan teks.',
        isFallback: false,
        modelUsed: data?.modelUsed ? String(data.modelUsed) : selectedModel || undefined,
        latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : undefined,
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { text: 'Permintaan dihentikan oleh pengguna.', isFallback: true }
      }
      setEngineOnline(false)
      return {
        text: buildFallbackResponse(lastUserText, 'Koneksi ke server AI terputus.'),
        isFallback: true,
      }
    }
  }

  async function sendPrompt(rawText: string) {
    const clean = rawText.trim()
    if (!clean || isBusy) return

    const userMsg: ChatMessage = {
      id: nextChatMsgId('usr'),
      sender: 'user',
      time: getNowClock(),
      text: clean,
    }

    const threadId = currentThread.id
    const nextHistory = [...currentThread.messages, userMsg]
    const nextTitle =
      currentThread.messages.length === 0
        ? clean.slice(0, 44) + (clean.length > 44 ? '…' : '')
        : currentThread.title

    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? { ...t, title: nextTitle, updatedAt: getNowStamp(), messages: nextHistory }
          : t
      )
    )
    setPromptInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'

    onLogActivity?.({
      category: 'sistem',
      action: 'Kirim Pesan Asisten AI',
      detail: `Mode ${currentMode.label}: "${clean.slice(0, 80)}"`,
    })

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setThinkingThreadId(threadId)

    try {
      const reply = await requestAiReply(nextHistory, modeId, controller.signal)
      const assistantMsg: ChatMessage = {
        id: nextChatMsgId('ai'),
        sender: 'assistant',
        time: getNowClock(),
        text: reply.text,
        mode: currentMode.label,
        modelUsed: reply.modelUsed,
        latencyMs: reply.latencyMs,
        isFallback: reply.isFallback,
      }
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? { ...t, updatedAt: getNowStamp(), messages: [...t.messages, assistantMsg] }
            : t
        )
      )
    } finally {
      setThinkingThreadId(null)
      abortRef.current = null
    }
  }

  async function handleRegenerate(assistantMsgIndex: number) {
    if (isBusy) return
    const historyUpToUser = currentThread.messages.slice(0, assistantMsgIndex)
    const lastMsg = historyUpToUser[historyUpToUser.length - 1]
    if (!lastMsg || lastMsg.sender !== 'user') return

    const threadId = currentThread.id
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId ? { ...t, updatedAt: getNowStamp(), messages: historyUpToUser } : t
      )
    )

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setThinkingThreadId(threadId)

    try {
      const reply = await requestAiReply(historyUpToUser, modeId, controller.signal)
      const nextAssistant: ChatMessage = {
        id: nextChatMsgId('ai'),
        sender: 'assistant',
        time: getNowClock(),
        text: reply.text,
        mode: currentMode.label,
        modelUsed: reply.modelUsed,
        latencyMs: reply.latencyMs,
        isFallback: reply.isFallback,
      }
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? { ...t, updatedAt: getNowStamp(), messages: [...historyUpToUser, nextAssistant] }
            : t
        )
      )
    } finally {
      setThinkingThreadId(null)
      abortRef.current = null
    }
  }

  function handleStopGeneration() {
    abortRef.current?.abort()
  }

  function handleNewThread() {
    const created = createInitialThread()
    setThreads((prev) => [created, ...prev].slice(0, 15))
    setActiveThreadId(created.id)
    setPromptInput('')
    textareaRef.current?.focus()
  }

  function handleDeleteThread(thread: ChatThread) {
    if (thinkingThreadId === thread.id) abortRef.current?.abort()
    setConfirmState({
      title: 'Hapus Percakapan',
      description: `Percakapan "${thread.title}" akan dihapus dari riwayat Anda di perusahaan aktif.`,
      confirmLabel: 'Hapus',
      tone: 'danger',
      onConfirm: () => {
        setThreadStore((prev) => {
          const remaining = prev.threads.filter((t) => t.id !== thread.id)
          if (remaining.length === 0) {
            const fresh = createInitialThread()
            return { ...prev, threads: [fresh], activeThreadId: fresh.id }
          }
          return {
            ...prev,
            threads: remaining,
            activeThreadId: prev.activeThreadId === thread.id ? remaining[0].id : prev.activeThreadId,
          }
        })
        setConfirmState(null)
        toast.success('Percakapan dihapus.')
      },
    })
  }

  function handleClearAllThreads() {
    setConfirmState({
      title: 'Bersihkan Semua Riwayat',
      description: 'Seluruh riwayat percakapan asisten pada perusahaan ini akan dihapus permanen.',
      confirmLabel: 'Bersihkan Semua',
      tone: 'danger',
      onConfirm: () => {
        abortRef.current?.abort()
        const fresh = createInitialThread()
        setThreadStore((prev) => ({
          ...prev,
          threads: [fresh],
          activeThreadId: fresh.id,
        }))
        setConfirmState(null)
        toast.success('Seluruh riwayat percakapan dibersihkan.')
      },
    })
  }

  function handleExportTranscript() {
    if (currentThread.messages.length === 0) return
    const lines = [
      `# Transkrip Asisten SiDANDI — ${currentThread.title}`,
      `Tanggal: ${currentThread.updatedAt}`,
      '',
      ...currentThread.messages.map(
        (m) =>
          `### ${m.sender === 'user' ? session?.username || 'Pengguna' : m.mode || 'Asisten SiDANDI'} (${m.time})\n${m.text}\n`
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `sidandi-asisten-${Date.now()}.md`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Transkrip percakapan berhasil diunduh.')
  }

  async function handleCopyMessage(msg: ChatMessage) {
    try {
      await navigator.clipboard.writeText(msg.text)
      setCopiedId(msg.id)
      if (copyMsgTimerRef.current !== null) window.clearTimeout(copyMsgTimerRef.current)
      copyMsgTimerRef.current = window.setTimeout(() => {
        setCopiedId((prev) => (prev === msg.id ? null : prev))
      }, 1600)
    } catch {
      toast.error('Gagal menyalin teks ke clipboard.')
    }
  }

  async function handleCopyCode(code: string, key: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCodeKey(key)
      if (copyCodeTimerRef.current !== null) window.clearTimeout(copyCodeTimerRef.current)
      copyCodeTimerRef.current = window.setTimeout(() => {
        setCopiedCodeKey((prev) => (prev === key ? null : prev))
      }, 1600)
    } catch {
      toast.error('Gagal menyalin potongan teks.')
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault()
    void sendPrompt(promptInput)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void sendPrompt(promptInput)
    }
  }

  const userInitial = String(session?.username || 'U').slice(0, 2).toUpperCase()
  const activeModelObj = availableModels.find((m) => m.id === selectedModel)

  return (
    <section id="ai-assistant" className={active ? 'on' : undefined}>
      <div className={`ai-workspace ${sidebarOpen ? '' : 'focus-mode'}`}>
        {sidebarOpen && (
          <aside className="ai-history-pane noprint" aria-label="Riwayat percakapan AI">
            <div className="ai-history-head">
              <button type="button" className="btn" style={{ width: '100%', minHeight: 34, fontSize: 12.5 }} onClick={handleNewThread}>
                + Percakapan Baru
              </button>
              <input
                type="search"
                value={threadSearch}
                onChange={(e) => setThreadSearch(e.target.value)}
                placeholder="Cari riwayat…"
                aria-label="Cari riwayat percakapan"
                style={{ minHeight: 32, fontSize: 12 }}
              />
            </div>

            <div className="ai-thread-list">
              {filteredThreads.length === 0 ? (
                <div className="ai-thread-empty">Tidak ada percakapan yang cocok.</div>
              ) : (
                filteredThreads.map((t) => {
                  const isSel = t.id === currentThread.id
                  return (
                    <div key={t.id} className={`ai-thread-item ${isSel ? 'on' : ''}`}>
                      <button
                        type="button"
                        className="ai-thread-main"
                        onClick={() => setActiveThreadId(t.id)}
                      >
                        <span className="ai-thread-title">{t.title}</span>
                        <span className="ai-thread-meta">
                          {t.updatedAt} · {t.messages.length} pesan
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ai-thread-del"
                        aria-label={`Hapus percakapan ${t.title}`}
                        title="Hapus percakapan ini"
                        onClick={() => handleDeleteThread(t)}
                      >
                        ×
                      </button>
                    </div>
                  )
                })
              )}
            </div>

            {isDev && (
              <div className="ai-token-strip">
                <div className="ai-token-title">Pemakaian ({activeRole.toUpperCase()})</div>
                <div>
                  Total: <b>{roleUsage.totalTokens.toLocaleString('id-ID')}</b> · {roleUsage.requests} permintaan
                </div>
              </div>
            )}

            <button
              type="button"
              className="btn o"
              style={{ minHeight: 32, padding: '0 10px', fontSize: 11.5, width: '100%' }}
              onClick={handleClearAllThreads}
            >
              Bersihkan Semua Riwayat
            </button>
          </aside>
        )}

        <div className="ai-chat-shell">
          {/* Topbar: Mode Selector + Model Selector */}
          <div className="ai-chat-topbar">
            <div className="ai-mode-group" role="tablist" aria-label="Mode Asisten AI">
              {ASSISTANT_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={modeId === m.id}
                  className={`ai-mode-pill ${modeId === m.id ? 'on' : ''}`}
                  title={m.desc}
                  onClick={() => setModeId(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span
                className={`ai-status-pill ${engineOnline === true ? 'online' : engineOnline === false ? 'offline' : 'checking'}`}
                title="Status koneksi asisten saat ini"
              >
                <span className="ai-status-dot" aria-hidden="true" />
                {engineOnline === true
                  ? `Siap${isDev && providerName ? ` · ${providerName.toUpperCase()}` : ''}`
                  : engineOnline === false
                    ? 'Offline'
                    : 'Memeriksa…'}
              </span>
              <button
                type="button"
                className={`btn icon ${sidebarOpen ? 'o' : 'on'}`}
                style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                onClick={() => setSidebarOpen((v) => !v)}
                data-tip={sidebarOpen ? 'Mode Fokus' : 'Tampilkan Riwayat'}
                title={sidebarOpen ? 'Sembunyikan riwayat (mode fokus)' : 'Tampilkan riwayat percakapan'}
                aria-label={sidebarOpen ? 'Mode Fokus' : 'Tampilkan Riwayat'}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                </svg>
              </button>
              {currentThread.messages.length > 0 && (
                <button
                  type="button"
                  className="btn o icon"
                  style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                  onClick={handleExportTranscript}
                  data-tip="Unduh Transkrip"
                  title="Unduh transkrip percakapan"
                  aria-label="Unduh Transkrip"
                >
                  <IconDownload size={14} />
                </button>
              )}
              <div className="ai-model-picker">
                <label htmlFor="aiModelSelect" className="ai-model-label">Model</label>
                <select
                  id="aiModelSelect"
                  className="ai-model-select"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  disabled={availableModels.length === 0}
                  title="Pilih model AI aktif"
                >
                  {availableModels.length === 0 ? (
                    <option value="">Belum terkonfigurasi</option>
                  ) : (
                    availableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}{m.tag ? ` (${m.tag})` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          </div>

          {/* Stream Percakapan */}
          <div className="ai-stream">
            {currentThread.messages.length === 0 ? (
              <div className="ai-welcome">
                <div className="ai-welcome-head">
                  <img src="/logo-mark.svg" alt="SiDANDI AI" className="ai-welcome-mark" />
                  <div>
                    <h2>
                      Ada yang bisa saya bantu{session?.username ? `, ${session.username}` : ''}?
                    </h2>
                    <div className="sub">
                      {activeModelObj
                        ? `Siap membantu menggunakan ${activeModelObj.label}. Pilih contoh perintah di bawah atau ketik pertanyaan Anda.`
                        : 'Pilih contoh perintah di bawah atau ketik pertanyaan langsung pada kotak input.'}
                    </div>
                  </div>
                </div>

                <div className="ai-starter-grid">
                  {STARTER_CARDS.map((card) => (
                    <button
                      key={card.title}
                      type="button"
                      className="ai-starter-card"
                      onClick={() => void sendPrompt(card.prompt)}
                    >
                      <span className="ai-starter-tag">{card.tag}</span>
                      <span className="ai-starter-title">{card.title}</span>
                      <span className="ai-starter-desc">{card.prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              currentThread.messages.map((msg, idx) => {
                const isUser = msg.sender === 'user'
                const isLastAssistant = !isUser && idx === currentThread.messages.length - 1 && !isThinking
                return (
                  <div key={msg.id} className={`ai-msg-row ${isUser ? 'user' : 'assistant'}`}>
                    <div className="ai-msg-avatar" aria-hidden="true">
                      {isUser ? (
                        <span>{userInitial}</span>
                      ) : (
                        <img src="/logo-mark.svg" alt="" className="ai-avatar-img" />
                      )}
                    </div>

                    <div className="ai-msg-body">
                      <div className="ai-msg-meta">
                        <span className="ai-msg-author">
                          {isUser ? session?.username || 'Anda' : msg.mode || currentMode.label}
                        </span>
                        <span className="ai-msg-time">{msg.time}</span>
                        {isDev && !isUser && msg.modelUsed && (
                          <span className="ai-msg-model-badge">
                            {msg.modelUsed}
                            {typeof msg.latencyMs === 'number' && msg.latencyMs > 0 ? ` · ${msg.latencyMs}ms` : ''}
                          </span>
                        )}
                      </div>

                      <div className={isUser ? 'ai-bubble-user' : `ai-bubble-assistant${msg.isFallback ? ' fallback' : ''}`}>
                        {isUser ? (
                          <div style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</div>
                        ) : (
                          <RichMessageText
                            text={msg.text}
                            onCopyCode={handleCopyCode}
                            copiedCodeKey={copiedCodeKey}
                          />
                        )}
                      </div>

                      <div className="ai-bubble-actions">
                        {isUser ? (
                          <button
                            type="button"
                            className="ai-mini-action"
                            onClick={() => {
                              setPromptInput(msg.text)
                              textareaRef.current?.focus()
                              window.setTimeout(resizeTextarea, 0)
                            }}
                          >
                            Edit &amp; Kirim Ulang
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ai-mini-action"
                              onClick={() => void handleCopyMessage(msg)}
                            >
                              {copiedId === msg.id ? 'Tersalin ✓' : 'Salin'}
                            </button>
                            <button
                              type="button"
                              className="ai-mini-action"
                              disabled={isBusy}
                              onClick={() => void handleRegenerate(idx)}
                            >
                              Ulangi
                            </button>
                          </>
                        )}
                      </div>

                      {isLastAssistant && !msg.isFallback && (
                        <div className="ai-followup-row" aria-label="Tindak lanjut cepat">
                          {QUICK_FOLLOWUPS.map((f) => (
                            <button
                              key={f.label}
                              type="button"
                              className="ai-followup-chip"
                              onClick={() => void sendPrompt(f.prompt)}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })
            )}

            {isThinking && (
              <div className="ai-msg-row assistant">
                <div className="ai-msg-avatar" aria-hidden="true">
                  <img src="/logo-mark.svg" alt="" className="ai-avatar-img" />
                </div>
                <div className="ai-msg-body">
                  <div className="ai-bubble-assistant ai-thinking-bubble">
                    <span className="ai-typing-dots" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                    <span>
                      {isDev && selectedModel ? `${selectedModel} sedang menyusun jawaban…` : 'Sedang menyusun jawaban…'}
                    </span>
                    <button type="button" className="ai-mini-action" onClick={handleStopGeneration}>
                      Hentikan
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          {/* Composer + Context Strip */}
          <div className="ai-composer-wrap noprint">
            <div className="ai-context-bar">
              <label className="ai-context-toggle">
                <input
                  type="checkbox"
                  checked={includeContext}
                  onChange={(e) => setIncludeContext(e.target.checked)}
                />
                <span>Konteks Aktif</span>
              </label>
              {includeContext && (
                <div className="ai-context-pills">
                  <span className="ai-ctx-pill" title={activeProject?.nama || 'Belum ada proyek'}>
                    Proyek: {activeProject?.nama || '—'}
                  </span>
                  <span className="ai-ctx-pill">
                    Pegawai Aktif: {activeEmployeeCount}/{employees.length}
                  </span>
                </div>
              )}
            </div>

            <form onSubmit={handleFormSubmit} className="ai-composer-box">
              <textarea
                ref={textareaRef}
                rows={1}
                className="ai-textarea"
                placeholder='Tanya atau beri perintah (mis. "ringkas progres proyek aktif" atau "buka halaman pegawai")…'
                value={promptInput}
                onChange={(e) => {
                  setPromptInput(e.target.value)
                  resizeTextarea()
                }}
                onKeyDown={handleKeyDown}
              />

              <div className="ai-composer-foot">
                <span className="ai-composer-hint">
                  <b>Enter</b> kirim · <b>Shift + Enter</b> baris baru
                </span>

                <div className="row" style={{ gap: 8 }}>
                  {isThinking ? (
                    <button
                      type="button"
                      className="btn o"
                      style={{ minHeight: 34, padding: '0 14px', fontSize: 12.5 }}
                      onClick={handleStopGeneration}
                    >
                      Hentikan
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="btn"
                      style={{ minHeight: 34, padding: '0 16px', fontSize: 12.5 }}
                      disabled={!promptInput.trim() || isBusy}
                    >
                      Kirim →
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>

      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </section>
  )
}
