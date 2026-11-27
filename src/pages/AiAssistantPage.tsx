import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import type { Employee, Project } from '../types'
import type { AuthSession } from '../components/LoginPage'

export interface AiActionPayload {
  type?: 'NONE' | 'NAVIGATE' | 'PREPARE_DOCUMENT' | string
  page?: string
  jenis?: string
  folder?: string
  fileName?: string
  templateIndex?: number
  placeholders?: Record<string, string>
  autoSave?: boolean
}

interface Props {
  active: boolean
  session?: AuthSession | null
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
const STORAGE_API_KEY = 'sidandi_custom_api_base'

const DOCUMENT_INTENT_REGEX =
  /\b(buatkan|siapkan|bikin|susun|generate|isi)\s+(dokumen|referensi|template|surat|skk)\b|\b(dokumen|referensi|skk|template)\b/i

const STOPWORDS = new Set([
  'buatkan',
  'siapkan',
  'bikin',
  'susun',
  'generate',
  'dokumen',
  'referensi',
  'template',
  'surat',
  'untuk',
  'sebagai',
  'dengan',
  'dan',
  'atau',
  'yang',
  'pada',
  'dari',
  'pegawai',
  'jabatan',
  'saya',
  'kamu',
  'tolong',
  'buka',
  'halaman',
  'pindah',
  'ke',
  'di',
  'isi',
])

const ASSISTANT_MODES = [
  { id: 'general', label: 'SiDANDI Assist', desc: 'Ringkasan & bantuan kerja harian' },
  { id: 'dokumen', label: 'Dokumen & SKK', desc: 'Cek isian template & administrasi' },
  { id: 'proyek', label: 'Proyek & Personil', desc: 'Analisis progres & status tim' },
] as const

const STARTER_CARDS = [
  {
    title: 'Ringkas status proyek aktif',
    prompt: 'Buatkan ringkasan singkat progres proyek yang sedang aktif beserta konteks personilnya.',
  },
  {
    title: 'Cek daftar pegawai aktif',
    prompt: 'Siapa saja personil yang berstatus Aktif saat ini beserta jabatan dan unitnya?',
  },
  {
    title: 'Buka modul Dokumen',
    prompt: 'Buka halaman dokumen sekarang.',
  },
  {
    title: 'Buka data Pegawai',
    prompt: 'Pindah ke halaman pegawai.',
  },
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

function getThreadsStorageKey(session?: AuthSession | null): string {
  return `${STORAGE_THREADS_PREFIX}:${normalizeRoleKey(session)}:${normalizeUserKey(session)}`
}

function resolveApiBaseUrl(): string {
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }
  const host = window.location.hostname || 'localhost'
  return `http://${host}:3001`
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
  if (!rawMode) return 'SiDANDI Assist'
  return rawMode.replace(/\s*·\s*qwen[\w.:-]*/gi, '').trim() || 'SiDANDI Assist'
}

function loadStoredThreads(session?: AuthSession | null): ChatThread[] {
  const key = getThreadsStorageKey(session)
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

export default function AiAssistantPage({
  active,
  session,
  projects = [],
  employees = [],
  projectIndex = 0,
  onLogActivity,
  onAiAction,
}: Props) {
  const activeRole = normalizeRoleKey(session)
  const activeUsername = normalizeUserKey(session)
  const storageKey = getThreadsStorageKey(session)

  const activeProject = projects[projectIndex] ?? projects[0]
  const activeEmployeeCount = employees.filter((e) => e.status === 'Aktif').length
  const cutiEmployeeCount = employees.filter((e) => e.status === 'Cuti').length
  const nonaktifEmployeeCount = employees.filter((e) => e.status === 'Nonaktif').length

  const [threads, setThreads] = useState<ChatThread[]>(() => loadStoredThreads(session))
  const [activeThreadId, setActiveThreadId] = useState<string>(() => {
    const loaded = loadStoredThreads(session)
    return loaded[0]?.id ?? ''
  })
  const [modeId, setModeId] = useState<(typeof ASSISTANT_MODES)[number]['id']>('general')
  const [promptInput, setPromptInput] = useState('')
  const [isThinking, setIsThinking] = useState(false)
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [roleUsage, setRoleUsage] = useState<RoleTokenUsage>({
    role: activeRole,
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  })

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const scrollEndRef = useRef<HTMLDivElement | null>(null)

  const currentThread =
    threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? createInitialThread()
  const currentMode = ASSISTANT_MODES.find((m) => m.id === modeId) ?? ASSISTANT_MODES[0]

  useEffect(() => {
    const loaded = loadStoredThreads(session)
    setThreads(loaded)
    setActiveThreadId(loaded[0]?.id ?? '')
    setPromptInput('')
  }, [activeRole, activeUsername, session])

  const checkAiStatusAndUsage = useCallback(async () => {
    const baseUrl = resolveApiBaseUrl()
    const authHeaders: Record<string, string> = session?.token
      ? { Authorization: `Bearer ${session.token}` }
      : {}
    try {
      const [statusRes, usageRes] = await Promise.all([
        fetch(`${baseUrl}/api/ai/status`, { headers: authHeaders }),
        fetch(`${baseUrl}/api/ai/usage?role=${encodeURIComponent(activeRole)}`, {
          headers: authHeaders,
        }),
      ])

      if (!statusRes.ok) {
        setEngineOnline(false)
      } else {
        const data = await statusRes.json()
        setEngineOnline(Boolean(data?.online && data?.hasModel))
      }

      if (usageRes.ok) {
        const usageData = await usageRes.json()
        if (usageData?.roleUsage && typeof usageData.roleUsage === 'object') {
          setRoleUsage({
            role: activeRole,
            requests: Number(usageData.roleUsage.requests || 0),
            promptTokens: Number(usageData.roleUsage.promptTokens || 0),
            completionTokens: Number(usageData.roleUsage.completionTokens || 0),
            totalTokens: Number(usageData.roleUsage.totalTokens || 0),
          })
        }
      }
    } catch {
      setEngineOnline(false)
    }
  }, [activeRole, session?.token])

  useEffect(() => {
    if (active) {
      void checkAiStatusAndUsage()
    }
  }, [active, checkAiStatusAndUsage])

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(threads.slice(0, 15)))
    } catch {
      // Abaikan jika localStorage penuh atau diblokir
    }
  }, [threads, storageKey])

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
    const projStatus = activeProject?.status || 'Berjalan'

    if (modeId === 'dokumen') {
      return (
        `Mode Dokumen & SKK (Fallback Lokal)\n` +
        (reason ? `Info: ${reason}\n\n` : '\n') +
        `Untuk permintaan "${userText}", berikut poin pemeriksaan awal pada konteks ${projName}:\n` +
        `• Pastikan nama personil, jabatan, dan nomor SKK/sertifikat sesuai dengan data pegawai aktif (${activeEmployeeCount} personil aktif).\n` +
        `• Verifikasi periode proyek (${activeProject?.periode || '-'}) dan nama penanggung jawab (${activeProject?.pic || '-'}) sebelum cetak PDF atau ekspor .docx.\n` +
        `• Simpan snapshot dokumen jika akan melakukan beberapa variasi isian.`
      )
    }

    if (modeId === 'proyek') {
      return (
        `Mode Proyek & Personil (Fallback Lokal)\n` +
        (reason ? `Info: ${reason}\n\n` : '\n') +
        `Ringkasan cepat berdasarkan data lokal saat ini:\n` +
        `• Proyek terpilih: ${projName} (${projStatus}, progres ${projProgress}%)\n` +
        `• Total personil: ${employees.length} orang (${activeEmployeeCount} aktif, ${cutiEmployeeCount} cuti)\n` +
        `• Pertanyaan kamu: "${userText}"`
      )
    }

    return (
      `SiDANDI Assist (Fallback Lokal)\n` +
      (reason ? `Info: ${reason}\n\n` : '\n') +
      `Pesan diterima: "${userText}"\n` +
      `Konteks aktif saat ini mengarah ke ${projName} (progres ${projProgress}%) dengan ${activeEmployeeCount} pegawai aktif.\n\n` +
      `Pastikan layanan lokal SiDANDI pada port 3001 sudah aktif di PC host.`
    )
  }

  async function requestAiReply(
    historyMessages: ChatMessage[],
    selectedMode: string
  ): Promise<{ text: string; isFallback: boolean }> {
    const lastUserText = historyMessages[historyMessages.length - 1]?.text || ''
    const employeeMatches = findMatchingEmployees(lastUserText, employees)

    try {
      const res = await fetch(`${resolveApiBaseUrl()}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: JSON.stringify({
          mode: selectedMode,
          session: {
            username: session?.username || activeUsername,
            role: session?.role || activeRole,
          },
          messages: historyMessages,
          context: {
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
          },
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setEngineOnline(false)
        return {
          text: buildFallbackResponse(lastUserText, data?.error || `HTTP ${res.status}`),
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
      if (safeAction && safeAction.type !== 'NONE') {
        onAiAction?.(safeAction)
      }

      return {
        text: String(data?.reply || 'Tidak ada respons dari asisten lokal.'),
        isFallback: false,
      }
    } catch {
      setEngineOnline(false)
      return {
        text: buildFallbackResponse(
          lastUserText,
          'Layanan lokal pada port 3001 belum aktif.'
        ),
        isFallback: true,
      }
    }
  }

  async function sendPrompt(rawText: string) {
    const trimmed = rawText.trim()
    if (!trimmed || isThinking) return

    const nowClock = getNowClock()
    const nowStamp = getNowStamp()
    const targetThreadId = currentThread.id

    const userMsg: ChatMessage = {
      id: `U-${Date.now()}`,
      sender: 'user',
      time: nowClock,
      text: trimmed,
    }

    const nextHistory = [...currentThread.messages, userMsg]

    setThreads((prev) => {
      const exists = prev.some((t) => t.id === targetThreadId)
      const baseList = exists ? prev : [currentThread, ...prev]
      return baseList.map((t) => {
        if (t.id !== targetThreadId) return t
        const nextTitle =
          t.messages.length === 0
            ? trimmed.slice(0, 36) + (trimmed.length > 36 ? '…' : '')
            : t.title
        return {
          ...t,
          title: nextTitle,
          updatedAt: nowStamp,
          messages: nextHistory,
        }
      })
    })

    setPromptInput('')
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
    setIsThinking(true)

    onLogActivity?.({
      category: 'sistem',
      action: 'Tanya AI Assistant',
      detail: `[${currentMode.label} · ${activeRole.toUpperCase()}] "${trimmed.slice(0, 72)}${trimmed.length > 72 ? '…' : ''}"`,
    })

    try {
      const result = await requestAiReply(nextHistory, modeId)
      const aiMsg: ChatMessage = {
        id: `A-${Date.now() + 1}`,
        sender: 'assistant',
        time: getNowClock(),
        mode: result.isFallback ? `${currentMode.label} · Fallback` : currentMode.label,
        text: result.text,
        isFallback: result.isFallback,
      }

      setThreads((prev) =>
        prev.map((t) =>
          t.id === targetThreadId
            ? {
                ...t,
                updatedAt: getNowStamp(),
                messages: [...t.messages, aiMsg],
              }
            : t
        )
      )
    } finally {
      setIsThinking(false)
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

  function handleNewThread() {
    const fresh = createInitialThread()
    setThreads((prev) => [fresh, ...prev].slice(0, 15))
    setActiveThreadId(fresh.id)
    setPromptInput('')
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.focus()
    }
  }

  function handleClearAllThreads() {
    const fresh = createInitialThread()
    setThreads([fresh])
    setActiveThreadId(fresh.id)
    try {
      localStorage.removeItem(storageKey)
    } catch {
      // Abaikan jika localStorage diblokir
    }
  }

  async function handleCopyMessage(msg: ChatMessage) {
    try {
      await navigator.clipboard.writeText(msg.text)
      setCopiedId(msg.id)
      window.setTimeout(() => setCopiedId(null), 1600)
    } catch {
      // Abaikan jika clipboard tidak tersedia
    }
  }

  return (
    <section id="ai-assistant" className={active ? 'on' : undefined}>
      <style>{`
        .ai-studio-wrap {
          display: grid;
          grid-template-columns: 248px minmax(0, 1fr);
          gap: 18px;
          align-items: start;
          min-height: calc(100vh - 150px);
        }
        @media (max-width: 920px) {
          .ai-studio-wrap {
            grid-template-columns: 1fr;
            min-height: auto;
          }
        }
        .ai-history-panel {
          background: var(--sf);
          border: 1px solid var(--bd);
          border-radius: 14px;
          padding: 14px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          position: sticky;
          top: 16px;
        }
        @media (max-width: 920px) {
          .ai-history-panel {
            position: static;
          }
        }
        .ai-thread-btn {
          width: 100%;
          text-align: left;
          padding: 9px 11px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--ink);
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 2px;
          transition: background 0.14s ease, border-color 0.14s ease;
        }
        .ai-thread-btn:hover {
          background: var(--th);
        }
        .ai-thread-btn.on {
          background: var(--acs);
          border-color: var(--ac);
        }
        .ai-chat-shell {
          background: var(--sf);
          border: 1px solid var(--bd);
          border-radius: 16px;
          display: flex;
          flex-direction: column;
          min-height: 620px;
          max-height: calc(100vh - 155px);
          overflow: hidden;
        }
        .ai-chat-topbar {
          padding: 12px 18px;
          border-bottom: 1px solid var(--bd);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          background: var(--th);
        }
        .ai-mode-pill {
          min-height: 32px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid var(--bd);
          background: var(--sf);
          color: var(--mut);
          font: 600 12px/1 inherit;
          cursor: pointer;
          transition: all 0.14s ease;
        }
        .ai-mode-pill:hover {
          color: var(--ink);
          border-color: var(--in);
        }
        .ai-mode-pill.on {
          background: var(--acs);
          color: var(--ink);
          border-color: var(--ac);
        }
        .ai-stream {
          flex: 1;
          overflow-y: auto;
          padding: 24px 22px;
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .ai-welcome {
          max-width: 680px;
          margin: auto;
          width: 100%;
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .ai-starter-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
        }
        @media (max-width: 640px) {
          .ai-starter-grid {
            grid-template-columns: 1fr;
          }
        }
        .ai-starter-card {
          text-align: left;
          padding: 12px 14px;
          border-radius: 12px;
          border: 1px solid var(--bd);
          background: var(--sf);
          color: var(--ink);
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 4px;
          transition: border-color 0.14s ease, background 0.14s ease, transform 0.14s ease;
        }
        .ai-starter-card:hover {
          border-color: var(--ac);
          background: var(--th);
          transform: translateY(-1px);
        }
        .ai-msg-row {
          display: flex;
          flex-direction: column;
          gap: 6px;
          max-width: min(760px, 92%);
        }
        .ai-msg-row.user {
          align-self: flex-end;
          align-items: flex-end;
        }
        .ai-msg-row.assistant {
          align-self: flex-start;
          align-items: flex-start;
        }
        .ai-bubble-user {
          background: var(--ac);
          color: var(--acx);
          padding: 11px 16px;
          border-radius: 16px 16px 4px 16px;
          font-size: 13.5px;
          line-height: 1.55;
          white-space: pre-wrap;
        }
        .ai-bubble-assistant {
          background: var(--th);
          border: 1px solid var(--bd);
          color: var(--ink);
          padding: 14px 16px;
          border-radius: 4px 16px 16px 16px;
          font-size: 13.5px;
          line-height: 1.62;
          white-space: pre-wrap;
        }
        .ai-copy-btn {
          border: 1px solid var(--bd);
          background: var(--sf);
          color: var(--mut);
          border-radius: 6px;
          padding: 2px 8px;
          font-size: 11px;
          cursor: pointer;
        }
        .ai-copy-btn:hover {
          color: var(--ink);
          border-color: var(--in);
        }
        .ai-composer-wrap {
          padding: 12px 18px 16px;
          border-top: 1px solid var(--bd);
          background: var(--sf);
        }
        .ai-composer-box {
          border: 1px solid var(--in);
          border-radius: 16px;
          background: var(--sf);
          padding: 10px 12px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          transition: border-color 0.14s ease, box-shadow 0.14s ease;
        }
        .ai-composer-box:focus-within {
          border-color: var(--ac);
          box-shadow: 0 0 0 3px rgba(14, 124, 123, 0.12);
        }
        .ai-textarea {
          width: 100%;
          min-height: 44px;
          max-height: 168px;
          resize: none;
          border: 0;
          outline: none;
          background: transparent;
          color: var(--ink);
          font: inherit;
          font-size: 13.5px;
          line-height: 1.5;
          padding: 2px 4px;
        }
      `}</style>

      <div className="head">
        <div>
          <h1>AI Assistant</h1>
          <div className="sub">Asisten kerja lokal terintegrasi di jaringan LAN SiDANDI.</div>
        </div>

        <div className="row noprint" style={{ gap: 8 }}>
          <button
            type="button"
            className={`bd ${engineOnline === true ? 'g' : engineOnline === false ? 'a' : 'b'}`}
            style={{ border: 'none', cursor: 'pointer' }}
            title="Klik untuk cek ulang koneksi asisten lokal"
            onClick={() => void checkAiStatusAndUsage()}
          >
            {engineOnline === true
              ? 'Asisten Aktif'
              : engineOnline === false
                ? 'Mode Offline'
                : 'Memeriksa…'}
          </button>
          {session && (
            <span className="bd s">
              {session.username} · {session.role.toUpperCase()}
            </span>
          )}
        </div>
      </div>

      <div className="ai-studio-wrap">
        <aside
          className="ai-history-panel noprint"
          style={{ position: 'sticky', width: 'auto', background: 'var(--sf)', padding: 14, gap: 10 }}
        >
          <button
            type="button"
            className="btn"
            style={{ minHeight: 38, padding: '0 14px', fontSize: 13, width: '100%' }}
            onClick={handleNewThread}
          >
            + Obrolan Baru
          </button>

          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--mut)',
              padding: '4px 4px 0',
            }}
          >
            Riwayat {activeRole.toUpperCase()} ({threads.length})
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              maxHeight: 280,
              overflowY: 'auto',
            }}
          >
            {threads.map((t) => {
              const isSel = t.id === currentThread.id
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`ai-thread-btn ${isSel ? 'on' : ''}`}
                  onClick={() => setActiveThreadId(t.id)}
                >
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: isSel ? 700 : 500,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t.title}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--mut)' }}>
                    {t.updatedAt} · {t.messages.length} pesan
                  </span>
                </button>
              )
            })}
          </div>

          <div
            style={{
              marginTop: 4,
              padding: '10px 11px',
              borderRadius: 10,
              background: 'var(--th)',
              border: '1px solid var(--bd)',
              fontSize: 11.5,
              color: 'var(--mut)',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--ink)' }}>Konteks Aktif</div>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Proyek: {activeProject?.nama || '-'}
            </div>
            <div>
              Pegawai aktif: {activeEmployeeCount}/{employees.length}
            </div>
          </div>

          <div
            style={{
              padding: '10px 11px',
              borderRadius: 10,
              background: 'var(--th)',
              border: '1px solid var(--bd)',
              fontSize: 11.5,
              color: 'var(--mut)',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--ink)' }}>
              Pemakaian Token ({activeRole.toUpperCase()})
            </div>
            <div>Total token: {roleUsage.totalTokens.toLocaleString('id-ID')}</div>
            <div>
              Input: {roleUsage.promptTokens.toLocaleString('id-ID')} · Output:{' '}
              {roleUsage.completionTokens.toLocaleString('id-ID')}
            </div>
            <div>Permintaan: {roleUsage.requests.toLocaleString('id-ID')}</div>
          </div>

          <button
            type="button"
            className="btn o"
            style={{ minHeight: 34, padding: '0 10px', fontSize: 12, width: '100%' }}
            onClick={handleClearAllThreads}
          >
            Bersihkan Riwayat
          </button>
        </aside>

        <div className="ai-chat-shell">
          <div className="ai-chat-topbar">
            <div className="row" style={{ gap: 6 }}>
              {ASSISTANT_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`ai-mode-pill ${modeId === m.id ? 'on' : ''}`}
                  title={m.desc}
                  onClick={() => setModeId(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <span style={{ fontSize: 12, color: 'var(--mut)' }}>{currentMode.desc}</span>
          </div>

          <div className="ai-stream">
            {currentThread.messages.length === 0 ? (
              <div className="ai-welcome">
                <div>
                  <div
                    style={{
                      fontSize: 22,
                      fontWeight: 700,
                      letterSpacing: '-0.02em',
                      marginBottom: 6,
                    }}
                  >
                    Ada yang bisa saya bantu hari ini{session?.username ? `, ${session.username}` : ''}?
                  </div>
                  <div style={{ fontSize: 13.5, color: 'var(--mut)' }}>
                    Pilih kartu prompt di bawah atau ketik perintah pada kotak input untuk diproses
                    secara lokal di SiDANDI.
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
                      <span style={{ fontSize: 13, fontWeight: 700 }}>{card.title}</span>
                      <span
                        style={{
                          fontSize: 12,
                          color: 'var(--mut)',
                          lineHeight: 1.4,
                        }}
                      >
                        {card.prompt}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              currentThread.messages.map((msg) => {
                const isUser = msg.sender === 'user'
                return (
                  <div key={msg.id} className={`ai-msg-row ${isUser ? 'user' : 'assistant'}`}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--mut)',
                        padding: '0 4px',
                      }}
                    >
                      <span>
                        {isUser
                          ? `${session?.username || 'Kamu'} · ${msg.time}`
                          : `${msg.mode || currentMode.label} · ${msg.time}`}
                      </span>
                      {!isUser && (
                        <button
                          type="button"
                          className="ai-copy-btn"
                          onClick={() => void handleCopyMessage(msg)}
                        >
                          {copiedId === msg.id ? 'Tersalin' : 'Salin'}
                        </button>
                      )}
                    </div>
                    <div className={isUser ? 'ai-bubble-user' : 'ai-bubble-assistant'}>
                      {msg.text}
                    </div>
                  </div>
                )
              })
            )}

            {isThinking && (
              <div className="ai-msg-row assistant">
                <div
                  className="ai-bubble-assistant"
                  style={{ color: 'var(--mut)', fontStyle: 'italic' }}
                >
                  Sedang menyusun jawaban…
                </div>
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          <div className="ai-composer-wrap noprint">
            <form onSubmit={handleFormSubmit} className="ai-composer-box">
              <textarea
                ref={textareaRef}
                rows={1}
                className="ai-textarea"
                placeholder='Tanya atau beri perintah (misal: "buka halaman pegawai")…'
                value={promptInput}
                onChange={(e) => {
                  setPromptInput(e.target.value)
                  resizeTextarea()
                }}
                onKeyDown={handleKeyDown}
              />

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  paddingTop: 2,
                }}
              >
                <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
                  <b>Enter</b> untuk kirim · <b>Shift + Enter</b> baris baru
                </span>

                <button
                  type="submit"
                  className="btn"
                  style={{ minHeight: 36, padding: '0 16px', fontSize: 13 }}
                  disabled={!promptInput.trim() || isThinking}
                >
                  {isThinking ? 'Memproses…' : 'Kirim'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </section>
  )
}