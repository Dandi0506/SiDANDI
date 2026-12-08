import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { projects as initialProjects } from './data'
import type { Employee, Project } from './types'
import {
  canRoleAccessPage,
  getDefaultPage,
  getExplicitPageFromLocation,
  getUnderDevelopmentPageLabel,
  goTo,
  isUnderDevelopmentPage,
  normalizeCurrentRouteUrl,
  resetRoutePath,
  resolvePostLoginPage,
  useRoutePage,
} from './router'
import type { Page } from './router'
import { getApiBase } from './apiBase'
import { fetchArchiveList } from './archiveClient'
import {
  fetchCompanyContext,
  getStoredCompanyId,
  setStoredCompanyId,
  type CompanyMembership,
} from './companyContext'
import { Sidebar, type SidebarDocOption } from './components/Sidebar'
import LoginPage, { type AuthSession, type UserRole } from './components/LoginPage'
import PostLoginTransition from './components/PostLoginTransition'
import PageSkeleton from './components/PageSkeleton'
import { PageErrorBoundary } from './components/PageErrorBoundary'
import { ConfirmDialog, type ConfirmDialogState } from './components/ConfirmDialog'
import type { AiActionPayload } from './pages/AiAssistantPage'
import type { ActivityLogItem, LogCategory } from './pages/LogPage'
import type { ManagedAccount, NewAccountInput } from './pages/buatAkunPage'

const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const PegawaiPage = lazy(() => import('./pages/PegawaiPage'))
const ProyekPage = lazy(() => import('./pages/ProyekPage'))
const DokumenPage = lazy(() => import('./pages/DokumenPage'))
const CvPage = lazy(() => import('./pages/cvPage'))
const ReferensiPage = lazy(() => import('./pages/ReferensiPage'))
const PqPage = lazy(() => import('./pages/PqPage'))
const InvoicePage = lazy(() => import('./pages/InvoicePage'))
const ArsipPage = lazy(() => import('./pages/ArsipPage'))
const TimesheetPage = lazy(() => import('./pages/TimesheetPage'))
const AiAssistantPage = lazy(() => import('./pages/AiAssistantPage'))
const OnlineUsersPage = lazy(() => import('./pages/OnlineUsersPage'))
const LogAktivitasPage = lazy(() => import('./pages/LogPage'))
const BuatAkunPage = lazy(() => import('./pages/buatAkunPage'))
const KeamananAuthPage = lazy(() => import('./pages/KeamananAuthPage'))
const DevConsolePage = lazy(() => import('./pages/DevConsolePage'))
const ProfilPage = lazy(() => import('./pages/ProfilPage'))

export interface AiDocumentCommand {
  id: string
  jenis?: string
  folder?: string
  fileName?: string
  skkFolder?: string
  templateIndex?: number
  placeholders?: Record<string, string>
  autoSave?: boolean
}

const SESSION_KEY = 'sidandi_auth_session'
const IDLE_NOTICE_KEY = 'sidandi_idle_logout_notice'
const TWO_FA_BANNER_DISMISSED_KEY = 'sidandi_2fa_banner_dismissed_token'
const IDLE_TIMEOUT_MS = 10 * 60 * 1000 // 10 menit tanpa aktivitas -> logout otomatis
const STORAGE_PROJECTS_KEY = 'sidandi_projects_v1'
const STORAGE_ACTIVITY_LOGS_KEY = 'sidandi_activity_logs_v1'
const MAX_STORED_LOGS = 200

const FORM_DRAFT_STORAGE_KEYS = [
  'sidandi_cv_values_v1',
  'sidandi_referensi_values_v1',
  'sidandi_ref_selected_ttd_v1',
  'sidandi_pq_values_v1',
  'sidandi_invoice_values_v1',
  'sidandi_dokumen_custom_values',
  'sidandi_dokumen_scoped_drafts_v2',
  'sidandi_dokumen_skk_summary_v2',
  'sidandi_dokumen_snapshots_v1',
] as const

function clearFormDraftsStorage(): void {
  try {
    for (const key of FORM_DRAFT_STORAGE_KEYS) {
      localStorage.removeItem(key)
    }
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}

function playNotificationChime(kind: 'approved' | 'incoming'): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const notes = kind === 'approved' ? [880, 1174.66] : [783.99, 987.77]

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.11)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.11)
      osc.stop(now + idx * 0.11 + 0.24)
    })

    window.setTimeout(() => {
      void ctx.close().catch(() => {})
    }, 600)
  } catch {
    // Abaikan jika browser memblokir autoplay audio sebelum interaksi pengguna
  }
}

export interface NewActivityLogInput {
  category: LogCategory
  action: string
  detail: string
  actor?: string
  role?: string
}

const INITIAL_ACTIVITY_LOGS: ActivityLogItem[] = []

function formatLogTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function generateLogId(): string {
  let rand: string
  try {
    rand = crypto.randomUUID().replace(/-/g, '').slice(0, 4)
  } catch {
    rand = Math.random().toString(36).slice(2, 6)
  }
  return `LOG-${Date.now().toString(36).toUpperCase()}-${rand.toUpperCase()}`
}

function getStoredSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.username && parsed?.role && parsed?.token) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

function getActiveApiBase(): string {
  return getApiBase()
}

function getStoredProjects(): Project[] {
  try {
    const raw = localStorage.getItem(STORAGE_PROJECTS_KEY)
    if (raw === null) return initialProjects
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as Project[]
    }
    return initialProjects
  } catch {
    return initialProjects
  }
}

function getStoredActivityLogs(): ActivityLogItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_ACTIVITY_LOGS_KEY)
    if (!raw) return INITIAL_ACTIVITY_LOGS
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
    }
    return INITIAL_ACTIVITY_LOGS
  } catch {
    return INITIAL_ACTIVITY_LOGS
  }
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(() => getStoredSession())
  const [isEntering, setIsEntering] = useState(false)
  const page = useRoutePage()
  const [visitedPages, setVisitedPages] = useState<Page[]>(() => [page])
  if (!visitedPages.includes(page)) {
    setVisitedPages((prev) => (prev.includes(page) ? prev : [...prev, page]))
  }
  const isVisited = (target: Page) => page === target || visitedPages.includes(target)
  const [isPageSwitching, setIsPageSwitching] = useState(false)
  const prevPageRef = useRef<Page>(page)
  useEffect(() => {
    if (prevPageRef.current === page) return
    prevPageRef.current = page
    setIsPageSwitching(true)
    const timer = window.setTimeout(() => setIsPageSwitching(false), 260)
    return () => window.clearTimeout(timer)
  }, [page])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [projects, setProjects] = useState<Project[]>(() => getStoredProjects())
  const [docProject, setDocProject] = useState(0)
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => getActiveApiBase())
  const [activityLogs, setActivityLogs] = useState<ActivityLogItem[]>(() =>
    getStoredActivityLogs()
  )
  const [accounts, setAccounts] = useState<ManagedAccount[]>([])
  const [accountsVersion, setAccountsVersion] = useState(0)
  const [aiDocumentCommand, setAiDocumentCommand] = useState<AiDocumentCommand | null>(null)
  const [liveToasts, setLiveToasts] = useState<
    Array<{ id: string; kind: 'approved' | 'incoming'; title: string; body: string; targetPage?: Page }>
  >([])
  const [memberships, setMemberships] = useState<CompanyMembership[]>([])
  const [activeCompanyId, setActiveCompanyId] = useState<string>(() => getStoredCompanyId())
  const [companyContextLoaded, setCompanyContextLoaded] = useState(false)
  const [companySwitchSeq, setCompanySwitchSeq] = useState(0)
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(max-width: 820px)').matches) : false
  )
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  )
  const [serverUnreachable, setServerUnreachable] = useState(false)
  const [logoutConfirmState, setLogoutConfirmState] = useState<ConfirmDialogState | null>(null)
  const [dismissed2faToken, setDismissed2faToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(TWO_FA_BANNER_DISMISSED_KEY) || ''
    } catch {
      return ''
    }
  })
  const [mobileNoticeDismissed, setMobileNoticeDismissed] = useState(false)
  const [logoutNoticeReason, setLogoutNoticeReason] = useState<'idle' | 'replaced' | null>(() => {
    try {
      const saved = sessionStorage.getItem(IDLE_NOTICE_KEY)
      if (saved === 'idle' || saved === '1') return 'idle'
      if (saved === 'replaced') return 'replaced'
      return null
    } catch {
      return null
    }
  })
  const seenArchiveEventsRef = useRef<Set<string>>(new Set())
  const archivePollingReadyRef = useRef(false)
  const lastActivityRef = useRef<number>(0)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(max-width: 820px)')
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // Pantau status koneksi internet (online / offline) secara real-time
  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false)
      setServerUnreachable(false)
    }
    const handleOffline = () => {
      setIsOffline(true)
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  const activeMembership =
    memberships.find((m) => m.companyId === activeCompanyId) ?? memberships[0] ?? null
  const hasTenantAccess = memberships.length > 0
  const effectiveRole: UserRole =
    activeMembership?.effectiveRole && (activeMembership.effectiveRole as string) !== 'none'
      ? activeMembership.effectiveRole
      : companyContextLoaded && !hasTenantAccess
        ? 'user'
        : (session?.role ?? 'user')
  const activeElevatedUntil = activeMembership?.elevatedUntil ?? null
  const canManage = hasTenantAccess && (effectiveRole === 'dev' || effectiveRole === 'admin')
  const isDev = session?.role === 'dev'

  // Normalisasi URL legacy hash (/#page -> /page) dan casing/trailing-slash memakai replaceState
  useEffect(() => {
    normalizeCurrentRouteUrl()
  }, [])

  // RBAC Route Guard, guard halaman dalam pengembangan (kecuali DEV) & kanonikalisasi path (selalu replaceState)
  useEffect(() => {
    if (!session) return
    if (!isDev && isUnderDevelopmentPage(page)) {
      const pageLabel = getUnderDevelopmentPageLabel(page)
      setLogoutConfirmState({
        title: 'Halaman Belum Tersedia',
        description: `Halaman "${pageLabel}" saat ini masih dalam tahap pengembangan dan belum dapat diakses.`,
        detail: 'Anda otomatis diarahkan kembali ke halaman Dashboard.',
        confirmLabel: 'Mengerti',
        hideCancel: true,
        tone: 'warn',
        onConfirm: () => {},
      })
      goTo('dashboard', { replace: true })
      return
    }
    if (!canRoleAccessPage(page, { baseRole: session.role, effectiveRole })) {
      goTo(getDefaultPage(isMobileViewport), { replace: true })
      return
    }
    const explicit = getExplicitPageFromLocation()
    if (!explicit) {
      goTo(page, { replace: true })
    }
  }, [session, isDev, page, effectiveRole, isMobileViewport])

  const refreshCompanyContext = useCallback(
    async (preferredId?: string) => {
      if (!session?.token || !apiBaseUrl) return
      const ctx = await fetchCompanyContext(session.token, apiBaseUrl, preferredId)
      if (!ctx) return
      setMemberships(ctx.memberships)
      setActiveCompanyId(ctx.activeCompanyId || '')
      setStoredCompanyId(ctx.activeCompanyId || null)
      setCompanyContextLoaded(true)
    },
    [session, apiBaseUrl]
  )

  const handleSwitchCompany = useCallback(
    (nextCompanyId: string) => {
      setStoredCompanyId(nextCompanyId)
      setActiveCompanyId(nextCompanyId)
      setCompanySwitchSeq((n) => n + 1)
      void refreshCompanyContext(nextCompanyId)
      window.dispatchEvent(
        new CustomEvent('sidandi:company-changed', { detail: { companyId: nextCompanyId } })
      )
    },
    [refreshCompanyContext]
  )

  useEffect(() => {
    if (!session?.token) return
    void refreshCompanyContext()
    const timer = window.setInterval(() => {
      void refreshCompanyContext()
    }, 20000)
    return () => window.clearInterval(timer)
  }, [session?.token, refreshCompanyContext])

  // Sinkronkan daftar pegawai langsung dari PostgreSQL (Single Source of Truth)
  useEffect(() => {
    try {
      localStorage.removeItem('sidandi_employees_v1')
    } catch {
      // Abaikan
    }
  }, [])

  useEffect(() => {
    if (!session?.token || !apiBaseUrl) {
      setEmployees([])
      return
    }
    let cancelled = false

    const syncEmployeesFromServer = async () => {
      try {
        const companyId = activeCompanyId || getStoredCompanyId()
        if (!companyId) {
          if (!cancelled) setEmployees([])
          return
        }
        const res = await fetch(`${apiBaseUrl}/api/employees`, {
          headers: {
            Authorization: `Bearer ${session.token}`,
            'X-Company-Id': companyId,
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          },
        })
        if (!res.ok) return
        const data = await res.json().catch(() => ({}))
        const list = Array.isArray(data?.employees) ? (data.employees as Employee[]) : []
        if (!cancelled) {
          setEmployees(list)
        }
      } catch {
        // Pertahankan state terakhir jika jaringan sementara terganggu
      }
    }

    void syncEmployeesFromServer()
    const onEmployeesChanged = () => {
      void syncEmployeesFromServer()
    }
    window.addEventListener('sidandi:employees-changed', onEmployeesChanged)
    window.addEventListener('focus', onEmployeesChanged)
    return () => {
      cancelled = true
      window.removeEventListener('sidandi:employees-changed', onEmployeesChanged)
      window.removeEventListener('focus', onEmployeesChanged)
    }
  }, [session?.token, apiBaseUrl, activeCompanyId, companySwitchSeq])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PROJECTS_KEY, JSON.stringify(projects))
    } catch {
      // Abaikan
    }
  }, [projects])

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_ACTIVITY_LOGS_KEY,
        JSON.stringify(activityLogs.slice(0, MAX_STORED_LOGS))
      )
    } catch {
      // Abaikan
    }
  }, [activityLogs])

  useEffect(() => {
    const syncApiBase = () => setApiBaseUrl(getActiveApiBase())
    window.addEventListener('focus', syncApiBase)
    window.addEventListener('storage', syncApiBase)
    return () => {
      window.removeEventListener('focus', syncApiBase)
      window.removeEventListener('storage', syncApiBase)
    }
  }, [])

  useEffect(() => {
    if (session && !canManage && page === 'online-users') {
      goTo('dokumen')
    }
  }, [session, canManage, page])

  // Daftar akun (khusus DEV) diambil dari server. setState hanya dipanggil di dalam callback async.
  useEffect(() => {
    if (session?.role !== 'dev' || page !== 'buat-akun') return
    let cancelled = false
    fetch(`${apiBaseUrl}/api/accounts`, {
      headers: session.token ? { Authorization: `Bearer ${session.token}` } : undefined,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.accounts)) setAccounts(data.accounts as ManagedAccount[])
      })
      .catch(() => {
        // Abaikan: daftar akun hanya informasi tambahan
      })
    return () => {
      cancelled = true
    }
  }, [session?.role, session?.token, page, apiBaseUrl, accountsVersion])

  useEffect(() => {
    if (session && !isDev && (page === 'buat-akun' || page === 'keamanan-auth')) {
      goTo('dokumen')
    }
  }, [session, isDev, page])

  // Live notification polling untuk status persetujuan & permintaan arsip dokumen
  useEffect(() => {
    if (!session?.token || !apiBaseUrl) {
      seenArchiveEventsRef.current = new Set()
      archivePollingReadyRef.current = false
      return
    }

    let cancelled = false

    const pollArchiveNotifications = async () => {
      try {
        const items = await fetchArchiveList({
          authToken: session.token,
          apiBaseUrl,
        })
        if (cancelled) return

        const newToasts: Array<{
          id: string
          kind: 'approved' | 'incoming'
          title: string
          body: string
          targetPage?: Page
        }> = []

        // Polling tambahan: notifikasi live untuk Request Admin Sementara (JIT Elevation)
        try {
          const elRes = await fetch(`${apiBaseUrl}/api/auth/elevations`, {
            headers: { Authorization: `Bearer ${session.token}` },
          })
          if (elRes.ok) {
            const elData = (await elRes.json().catch(() => ({}))) as {
              items?: Array<{
                id: string
                username: string
                namaLengkap: string
                companyCode: string
                status: string
                isActiveNow: boolean
              }>
            }
            const elItems = Array.isArray(elData.items) ? elData.items : []
            for (const el of elItems) {
              if (session.role === 'dev' && el.status === 'pending') {
                const evKey = `jit-in:${el.id}`
                if (!seenArchiveEventsRef.current.has(evKey)) {
                  seenArchiveEventsRef.current.add(evKey)
                  if (archivePollingReadyRef.current) {
                    newToasts.push({
                      id: evKey,
                      kind: 'incoming',
                      title: 'Request Admin Sementara Masuk',
                      body: `${el.namaLengkap} mengajukan akses Admin sementara untuk ${el.companyCode}.`,
                      targetPage: 'keamanan-auth',
                    })
                  }
                }
              } else if (session.role !== 'dev' && el.status === 'approved' && el.isActiveNow) {
                const evKey = `jit-ok:${el.id}`
                if (!seenArchiveEventsRef.current.has(evKey)) {
                  seenArchiveEventsRef.current.add(evKey)
                  if (archivePollingReadyRef.current) {
                    newToasts.push({
                      id: evKey,
                      kind: 'approved',
                      title: 'Akses Admin Sementara Disetujui',
                      body: `Permintaan akses Admin sementara Anda untuk ${el.companyCode} telah disetujui DEV.`,
                      targetPage: 'profil',
                    })
                    void refreshCompanyContext()
                  }
                }
              }
            }
          }
        } catch {
          // Abaikan gangguan jaringan sementara
        }

        for (const doc of items) {
          if (!doc.isAuthor && doc.myRequest?.status === 'approved') {
            const evKey = `approved:${doc.myRequest.id}`
            if (!seenArchiveEventsRef.current.has(evKey)) {
              seenArchiveEventsRef.current.add(evKey)
              if (archivePollingReadyRef.current) {
                newToasts.push({
                  id: evKey,
                  kind: 'approved',
                  title: 'Permintaan Dokumen Disetujui',
                  body: `Permintaan Anda untuk "${doc.title}" telah disetujui oleh ${doc.authorName}. Anda sudah dapat mengunduh dokumen.`,
                })
              }
            }
          }

          if (doc.isAuthor && Array.isArray(doc.incomingRequests)) {
            for (const req of doc.incomingRequests) {
              if (req.status !== 'pending') continue
              const evKey = `incoming:${req.id}`
              if (!seenArchiveEventsRef.current.has(evKey)) {
                seenArchiveEventsRef.current.add(evKey)
                if (archivePollingReadyRef.current) {
                  newToasts.push({
                    id: evKey,
                    kind: 'incoming',
                    title: 'Permintaan Dokumen Masuk',
                    body: `${req.requesterName} meminta akses dokumen "${doc.title}".`,
                  })
                }
              }
            }
          }
        }

        if (!archivePollingReadyRef.current) {
          archivePollingReadyRef.current = true
          // Saat baru login/membuka aplikasi, beri 1 notifikasi jika ada permintaan masuk yang menunggu persetujuan Author
          const initialPendingCount = items.reduce(
            (sum, doc) =>
              sum +
              (doc.isAuthor
                ? doc.incomingRequests.filter((r) => r.status === 'pending').length
                : 0),
            0
          )
          if (initialPendingCount > 0) {
            const initToast = {
              id: `initial-incoming-${Date.now()}`,
              kind: 'incoming' as const,
              title: 'Permintaan Dokumen Menunggu Persetujuan',
              body:
                initialPendingCount === 1
                  ? 'Ada 1 permintaan akses dokumen yang menunggu persetujuan Anda di halaman Arsip.'
                  : `Ada ${initialPendingCount} permintaan akses dokumen yang menunggu persetujuan Anda di halaman Arsip.`,
            }
            setLiveToasts((prev) => [initToast, ...prev].slice(0, 4))
            playNotificationChime('incoming')
            window.setTimeout(() => {
              setLiveToasts((prev) => prev.filter((item) => item.id !== initToast.id))
            }, 14000)
          }
          return
        }

        if (newToasts.length > 0) {
          setLiveToasts((prev) => [...newToasts, ...prev].slice(0, 4))
          playNotificationChime(newToasts[0]!.kind)
          window.dispatchEvent(new CustomEvent('sidandi:archive-updated'))
          for (const t of newToasts) {
            window.setTimeout(() => {
              setLiveToasts((prev) => prev.filter((item) => item.id !== t.id))
            }, 14000)
          }
        }
      } catch {
        // Abaikan gangguan jaringan sementara saat polling
      }
    }

    void pollArchiveNotifications()
    const timer = window.setInterval(pollArchiveNotifications, 12000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [session?.token, session?.role, apiBaseUrl, refreshCompanyContext])

  const recordActivity = useCallback(
    (input: NewActivityLogInput, overrideSession?: AuthSession | null) => {
      const activeUser = overrideSession ?? session
      const nextItem: ActivityLogItem = {
        id: generateLogId(),
        timestamp: formatLogTimestamp(),
        actor: input.actor || activeUser?.username || 'guest',
        role: input.role || activeUser?.role || 'user',
        category: input.category,
        action: input.action,
        detail: input.detail,
      }

      if (apiBaseUrl) {
        fetch(`${apiBaseUrl}/api/activity-logs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(activeUser?.token ? { Authorization: `Bearer ${activeUser.token}` } : {}),
          },
          body: JSON.stringify(nextItem),
        }).catch(() => {})
      }

      setActivityLogs((prev) => [nextItem, ...prev].slice(0, MAX_STORED_LOGS))
    },
    [session, apiBaseUrl]
  )

  const handleSelectDocMenu = useCallback(
    (option: SidebarDocOption) => {
      goTo(option.targetPage)
      recordActivity({
        category: 'dokumen',
        action: `Buka Halaman ${option.label}`,
        detail: `Membuka halaman mandiri "${option.label}" (${option.targetPage}).`,
      })
    },
    [recordActivity]
  )

  const handleAiAction = useCallback(
    (action?: AiActionPayload | null) => {
      if (!action || action.type === 'NONE') return

      if (action.type === 'NAVIGATE' && action.page) {
        const cleanPage = String(action.page).trim().toLowerCase()
        const allowedPages: Page[] = [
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
          ...(canManage ? (['online-users'] as Page[]) : []),
          ...(isDev ? (['buat-akun', 'keamanan-auth', 'dev-console'] as Page[]) : []),
        ]

        const matchedPage = allowedPages.find((p) => p === cleanPage)
        if (matchedPage) {
          goTo(matchedPage)
          recordActivity({
            category: 'sistem',
            action: 'Navigasi oleh AI Assistant',
            detail: `Berpindah ke halaman "${matchedPage}" atas perintah AI.`,
          })
        }
        return
      }

      if (action.type === 'PREPARE_DOCUMENT') {
        const normalizedPlaceholders: Record<string, string> = {}
        if (action.placeholders && typeof action.placeholders === 'object') {
          for (const [k, v] of Object.entries(action.placeholders)) {
            const cleanKey = String(k || '').trim()
            if (cleanKey && v !== undefined && v !== null) {
              normalizedPlaceholders[cleanKey] = String(v)
            }
          }
        }

        const jenis = typeof action.jenis === 'string' ? action.jenis.trim() : ''
        const folder = typeof action.folder === 'string' ? action.folder.trim() : ''
        const fileName = typeof action.fileName === 'string' ? action.fileName.trim() : ''
        const skkFolder = typeof action.skkFolder === 'string' ? action.skkFolder.trim() : ''

        const jenisLower = jenis.toLowerCase()
        const targetPage: Page =
          jenisLower === 'cv'
            ? 'dokumen-cv'
            : jenisLower === 'referensi'
              ? 'dokumen-referensi'
              : jenisLower === 'pq'
                ? 'dokumen-pq'
                : jenisLower === 'invoice'
                  ? 'dokumen-invoice'
                  : 'dokumen'

        setAiDocumentCommand({
          id: `DOC-CMD-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          jenis,
          folder,
          fileName,
          ...(skkFolder ? { skkFolder } : {}),
          templateIndex:
            typeof action.templateIndex === 'number' && Number.isFinite(action.templateIndex)
              ? action.templateIndex
              : undefined,
          placeholders: normalizedPlaceholders,
          autoSave: Boolean(action.autoSave),
        })
        goTo(targetPage)

        const filledKeysCount = Object.keys(normalizedPlaceholders).length
        recordActivity({
          category: 'dokumen',
          action: 'Siapkan Dokumen oleh AI Assistant',
          detail: `Membuka halaman "${targetPage}" (${jenis || 'Umum'} / ${folder || 'Default'}) dengan ${filledKeysCount} placeholder.`,
        })
      }
    },
    [canManage, isDev, recordActivity]
  )

  const handleResetActivityLogs = useCallback(() => {
    setActivityLogs(INITIAL_ACTIVITY_LOGS)
    try {
      localStorage.setItem(STORAGE_ACTIVITY_LOGS_KEY, JSON.stringify(INITIAL_ACTIVITY_LOGS))
    } catch {
      // Abaikan
    }
  }, [])

  async function handleCreateAccount(
    input: NewAccountInput
  ): Promise<{ ok: boolean; message: string }> {
    if (session?.role !== 'dev') {
      return { ok: false, message: 'Akses ditolak: hanya role DEV yang dapat membuat akun.' }
    }
    try {
      const res = await fetch(`${apiBaseUrl}/api/accounts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: JSON.stringify(input),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        return { ok: false, message: data?.error || `Gagal membuat akun (kode ${res.status}).` }
      }
      recordActivity({
        category: 'sistem',
        action: 'Buat Akun Pengguna',
        detail: `Membuat akun "${data.username}" dengan role ${String(data.role).toUpperCase()}.`,
      })
      setAccountsVersion((v) => v + 1)
      return {
        ok: true,
        message: `Akun "${data.username}" (${String(data.role).toUpperCase()}) berhasil dibuat.`,
      }
    } catch {
      return { ok: false, message: 'Tidak dapat terhubung ke server.' }
    }
  }

  const dismissIdleLogoutNotice = useCallback(() => {
    setLogoutNoticeReason(null)
    try {
      sessionStorage.removeItem(IDLE_NOTICE_KEY)
    } catch {
      // Abaikan
    }
  }, [])

  function handleLoginSuccess(nextSession: AuthSession) {
    clearFormDraftsStorage()
    setAiDocumentCommand(null)
    setMobileNoticeDismissed(false)
    setDismissed2faToken('')
    try {
      sessionStorage.removeItem(TWO_FA_BANNER_DISMISSED_KEY)
    } catch {
      // Abaikan
    }
    dismissIdleLogoutNotice()
    lastActivityRef.current = Date.now()
    const mobileNow =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 820px)').matches)
    const requestedPage = getExplicitPageFromLocation()
    const initialPage: Page = resolvePostLoginPage(
      requestedPage,
      { baseRole: nextSession.role, effectiveRole: nextSession.role },
      mobileNow
    )
    goTo(initialPage, { replace: true })
    prevPageRef.current = initialPage
    setIsPageSwitching(false)
    setVisitedPages([initialPage])
    setCompanyContextLoaded(false)
    setSession(nextSession)
    setIsEntering(true)
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession))
    } catch {
      // Abaikan
    }
    recordActivity(
      {
        category: 'sistem',
        action: 'Login ke SiDANDI',
        detail: `Pengguna "${nextSession.username}" masuk dengan hak akses ${nextSession.role.toUpperCase()}.`,
      },
      nextSession
    )
  }

  const handleTransitionComplete = useCallback(() => {
    setIsEntering(false)
  }, [])

  const handleLogout = useCallback(
    (reason: 'manual' | 'idle' | 'replaced' = 'manual') => {
      if (session && reason !== 'replaced') {
        recordActivity(
          {
            category: 'sistem',
            action: reason === 'idle' ? 'Logout Otomatis (Idle 10 Menit)' : 'Logout dari SiDANDI',
            detail:
              reason === 'idle'
                ? `Sesi "${session.username}" diakhiri otomatis karena tidak ada aktivitas selama 10 menit.`
                : `Pengguna "${session.username}" mengakhiri sesi aktif.`,
          },
          session
        )
      }
      if (session && apiBaseUrl && reason !== 'replaced') {
        fetch(`${apiBaseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: session.token ? { Authorization: `Bearer ${session.token}` } : undefined,
        }).catch(() => {})
      }
      clearFormDraftsStorage()
      setAiDocumentCommand(null)
      setMobileNoticeDismissed(false)
      setLiveToasts([])
      seenArchiveEventsRef.current = new Set()
      archivePollingReadyRef.current = false
      setVisitedPages([])
      setIsPageSwitching(false)
      setIsEntering(false)
      setMemberships([])
      setActiveCompanyId('')
      setCompanyContextLoaded(false)
      setSession(null)
      resetRoutePath()
      if (reason === 'idle' || reason === 'replaced') {
        setLogoutNoticeReason(reason)
        try {
          sessionStorage.setItem(IDLE_NOTICE_KEY, reason)
        } catch {
          // Abaikan
        }
      }
      try {
        sessionStorage.removeItem(SESSION_KEY)
        sessionStorage.removeItem(TWO_FA_BANNER_DISMISSED_KEY)
      } catch {
        // Abaikan
      }
      setDismissed2faToken('')
      setLogoutConfirmState(null)
    },
    [session, apiBaseUrl, recordActivity]
  )

  const handleTwoFaSetupStateChange = useCallback((requiresSetup: boolean) => {
    setSession((prev) => {
      if (!prev || Boolean(prev.requires2faSetup) === requiresSetup) return prev
      const updated = { ...prev, requires2faSetup: requiresSetup }
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(updated))
      } catch {
        // Abaikan
      }
      return updated
    })
  }, [])

  const requestManualLogout = useCallback(() => {
    if (!session) return
    setLogoutConfirmState({
      title: 'Keluar dari SiDANDI?',
      description: 'Sesi aktif Anda akan diakhiri dan Anda akan diarahkan kembali ke halaman masuk.',
      detail: `Akun aktif: @${session.username} · Draf form lokal yang belum disimpan ke server akan dibersihkan.`,
      confirmLabel: 'Ya, Keluar',
      cancelLabel: 'Batal',
      tone: 'danger',
      onConfirm: () => handleLogout('manual'),
    })
  }, [session, handleLogout])

  // Dengarkan sinyal 401 global dari authFetch agar logout instan dengan pop-up sesi dialihkan
  useEffect(() => {
    if (!session) return
    const onSessionExpired = (ev: Event) => {
      ev.preventDefault()
      handleLogout('replaced')
    }
    window.addEventListener('sidandi:session-expired', onSessionExpired)
    return () => window.removeEventListener('sidandi:session-expired', onSessionExpired)
  }, [session, handleLogout])

  // Heartbeat sesi aktif, deteksi sesi ganda (401), & pantau keterjangkauan server
  useEffect(() => {
    if (!session || !apiBaseUrl) return
    let failedCount = 0

    const sendHeartbeat = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOffline(true)
        return
      }
      fetch(`${apiBaseUrl}/api/users/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: JSON.stringify({ page }),
      })
        .then((res) => {
          if (res.status === 401) {
            handleLogout('replaced')
            return
          }
          if (res.ok) {
            failedCount = 0
            setServerUnreachable(false)
          } else if (res.status >= 500) {
            failedCount += 1
            if (failedCount >= 2) setServerUnreachable(true)
          }
        })
        .catch(() => {
          failedCount += 1
          if (failedCount >= 2) setServerUnreachable(true)
        })
    }

    sendHeartbeat()
    const interval = setInterval(sendHeartbeat, 15000)
    return () => clearInterval(interval)
  }, [session, apiBaseUrl, page, handleLogout])

  // Idle timeout 10 menit -> logout otomatis & tampilkan pop-up hingga ditutup di halaman login
  useEffect(() => {
    if (!session) return

    lastActivityRef.current = Date.now()
    let lastThrottle = Date.now()

    const markActivity = () => {
      const now = Date.now()
      if (now - lastThrottle < 1000) return
      lastThrottle = now
      lastActivityRef.current = now
    }

    const checkIdle = () => {
      if (Date.now() - lastActivityRef.current >= IDLE_TIMEOUT_MS) {
        handleLogout('idle')
      }
    }

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'pointerdown',
      'click',
    ]
    for (const ev of events) {
      window.addEventListener(ev, markActivity, { passive: true })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIdle()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    const timer = window.setInterval(checkIdle, 15000)
    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, markActivity)
      }
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [session, handleLogout])

  if (!session) {
    return (
      <>
        <LoginPage onLoginSuccess={handleLoginSuccess} apiBaseUrl={apiBaseUrl} />
        {logoutNoticeReason && (
          <div
            className="mobile-notice-backdrop noprint"
            role="dialog"
            aria-modal="true"
            aria-labelledby="idle-notice-title"
          >
            <div className="mobile-notice-card">
              <div className="mobile-notice-icon" aria-hidden="true">
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                >
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15.5 14" />
                </svg>
              </div>
              <h2 id="idle-notice-title" className="mobile-notice-title">
                {logoutNoticeReason === 'replaced'
                  ? 'Sesi Dialihkan ke Perangkat Lain'
                  : 'Sesi Berakhir Otomatis'}
              </h2>
              <p className="mobile-notice-desc">
                {logoutNoticeReason === 'replaced' ? (
                  <>
                    Akun Anda baru saja masuk di <strong>perangkat lain</strong>. Demi keamanan,
                    SiDANDI hanya mengizinkan <strong>1 sesi aktif</strong> dalam satu waktu.
                  </>
                ) : (
                  <>
                    Anda telah keluar secara otomatis karena tidak ada aktivitas selama{' '}
                    <strong>10 menit</strong>. Demi keamanan data, seluruh draf sementara pada sesi
                    sebelumnya telah dibersihkan.
                  </>
                )}
              </p>
              <p className="mobile-notice-hint">
                Silakan masuk kembali menggunakan akun Anda untuk melanjutkan pekerjaan.
              </p>
              <div className="mobile-notice-actions">
                <button type="button" className="btn" onClick={dismissIdleLogoutNotice}>
                  Mengerti &amp; Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    )
  }

  const addEmployee = (e: Omit<Employee, 'id'>) => {
    const nextId = Math.max(0, ...employees.map((x) => x.id)) + 1
    const created: Employee = { ...e, id: nextId }
    setEmployees((prev) => [...prev, created])
    recordActivity({
      category: 'pegawai',
      action: 'Tambah Pegawai',
      detail: `Menambahkan personil ${e.nama} (${e.nip}) — ${e.jabatan}, unit ${e.unit}.`,
    })
  }

  const updateEmployee = (updated: Employee) => {
    setEmployees((prev) => prev.map((e) => (e.id === updated.id ? updated : e)))
    recordActivity({
      category: 'pegawai',
      action: 'Edit Data Pegawai',
      detail: `Memperbarui data ${updated.nama} (${updated.nip}) · Status: ${updated.status}.`,
    })
  }

  const deleteEmployee = (id: number) => {
    const target = employees.find((e) => e.id === id)
    setEmployees((prev) => prev.filter((e) => e.id !== id))
    recordActivity({
      category: 'pegawai',
      action: 'Hapus Pegawai',
      detail: target
        ? `Menghapus personil ${target.nama} (${target.nip}).`
        : `Menghapus data pegawai ID #${id}.`,
    })
  }

  const addProject = (p: Omit<Project, 'id'>) => {
    const nextId =
      Math.max(0, ...projects.map((item, idx) => item.id ?? idx + 1)) + 1
    const created: Project = { ...p, id: nextId }
    setProjects((prev) => [...prev, created])
    recordActivity({
      category: 'proyek',
      action: 'Tambah Proyek',
      detail: `Menambahkan proyek "${created.nama}" (${created.kode}).`,
    })
  }

  const updateProject = (updated: Project) => {
    const targetId = updated.id ?? 0
    setProjects((prev) =>
      prev.map((item, idx) => ((item.id ?? idx + 1) === targetId ? updated : item))
    )
    recordActivity({
      category: 'proyek',
      action: 'Edit Data Proyek',
      detail: `Memperbarui proyek "${updated.nama}" (${updated.kode}) · Status: ${updated.status}.`,
    })
  }

  const deleteProject = (id: number) => {
    const target = projects.find((item, idx) => (item.id ?? idx + 1) === id)
    setProjects((prev) => prev.filter((item, idx) => (item.id ?? idx + 1) !== id))
    recordActivity({
      category: 'proyek',
      action: 'Hapus Proyek',
      detail: target
        ? `Menghapus proyek "${target.nama}" (${target.kode}).`
        : `Menghapus data proyek ID #${id}.`,
    })
  }

  const showMobileDesktopNotice =
    Boolean(session) &&
    isMobileViewport &&
    page !== 'arsip' &&
    page !== 'profil' &&
    !mobileNoticeDismissed

  return (
    <>
      {isEntering && (
        <PostLoginTransition
          role={effectiveRole}
          companyName={memberships.find((m) => m.companyId === activeCompanyId)?.name}
          isReady={memberships.length > 0 || isOffline || serverUnreachable}
          minDurationMs={750}
          onComplete={handleTransitionComplete}
        />
      )}

      {showMobileDesktopNotice && (
        <div
          className="mobile-notice-backdrop noprint"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-notice-title"
        >
          <div className="mobile-notice-card">
            <div className="mobile-notice-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                <rect x="2" y="3" width="20" height="14" rx="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </div>
            <h2 id="mobile-notice-title" className="mobile-notice-title">
              Tampilan Optimal di Perangkat Desktop
            </h2>
            <p className="mobile-notice-desc">
              Halaman ini dirancang khusus untuk layar desktop atau laptop. Di perangkat mobile,
              beberapa fitur—seperti penyusunan dokumen, ekstraksi SKK, dan pratinjau berdampingan—
              <strong>tidak akan berfungsi sebagaimana mestinya</strong>.
            </p>
            <p className="mobile-notice-hint">
              Untuk mengakses, melihat pratinjau, atau mengajukan permintaan dokumen dari HP,
              silakan gunakan halaman <b>Arsip</b>.
            </p>
            <div className="mobile-notice-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMobileNoticeDismissed(true)
                  goTo('arsip')
                }}
              >
                Kembali ke Arsip
              </button>
              <button
                type="button"
                className="btn o"
                onClick={() => setMobileNoticeDismissed(true)}
              >
                Tetap Lanjutkan
              </button>
            </div>
          </div>
        </div>
      )}

      {liveToasts.length > 0 && (
        <div className="live-toast-stack noprint" aria-live="polite" aria-atomic="false">
          {liveToasts.map((toast) => (
            <div key={toast.id} className={`live-toast ${toast.kind}`} role="status">
              <div className="live-toast-head">
                <strong>{toast.title}</strong>
                <button
                  type="button"
                  className="live-toast-close"
                  aria-label="Tutup notifikasi"
                  onClick={() =>
                    setLiveToasts((prev) => prev.filter((item) => item.id !== toast.id))
                  }
                >
                  ×
                </button>
              </div>
              <div className="live-toast-body">{toast.body}</div>
              <div className="live-toast-actions">
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => {
                    goTo(toast.targetPage || 'arsip')
                    setLiveToasts((prev) => prev.filter((item) => item.id !== toast.id))
                  }}
                >
                  {toast.targetPage === 'keamanan-auth'
                    ? 'Buka Keamanan Auth'
                    : toast.targetPage === 'profil'
                      ? 'Buka Profil'
                      : 'Buka Arsip'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="app" key={`${session.token}:${companySwitchSeq}`}>
        <Sidebar
          page={page}
          session={session}
          effectiveRole={effectiveRole}
          memberships={memberships}
          activeCompanyId={activeCompanyId}
          elevatedUntil={activeElevatedUntil}
          onSwitchCompany={handleSwitchCompany}
          onLogout={requestManualLogout}
          onSelectDocMenu={handleSelectDocMenu}
        />
        <main>
          {(isOffline || serverUnreachable) && (
            <div className="conn-banner noprint" role="alert">
              <span>
                {isOffline
                  ? 'Koneksi internet terputus. Draf isian form tetap tersimpan lokal di browser—jangan tutup tab sampai koneksi pulih.'
                  : 'Koneksi ke server sedang terganggu atau server sedang memulai ulang. Sistem akan menyambung kembali secara otomatis.'}
              </span>
              {!isOffline && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => {
                    fetch(`${apiBaseUrl}/api/health`)
                      .then((r) => {
                        if (r.ok) setServerUnreachable(false)
                      })
                      .catch(() => {})
                  }}
                >
                  Coba Sekarang
                </button>
              )}
            </div>
          )}
          {session.requires2faSetup &&
            page !== 'profil' &&
            dismissed2faToken !== (session.token || session.username) && (
            <div className="conn-banner noprint" role="status">
              <span>
                Kebijakan keamanan role <b>{session.role.toUpperCase()}</b> mewajibkan 2FA.
                Aktifkan 2FA (Authenticator) sekarang di halaman Profil.
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn warn-cta"
                  style={{ padding: '4px 12px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => goTo('profil')}
                >
                  Aktifkan di Profil
                </button>
                <button
                  type="button"
                  className="btn o"
                  aria-label="Tutup notifikasi 2FA untuk sesi ini"
                  title="Tutup untuk sesi login ini"
                  style={{ padding: '4px 9px', fontSize: 13, minHeight: 'auto', lineHeight: 1 }}
                  onClick={() => {
                    const tokenKey = session.token || session.username
                    setDismissed2faToken(tokenKey)
                    try {
                      sessionStorage.setItem(TWO_FA_BANNER_DISMISSED_KEY, tokenKey)
                    } catch {
                      // Abaikan
                    }
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          )}
          <PageErrorBoundary pageKey={page}>
            {isPageSwitching && <PageSkeleton page={page} />}
            <div style={isPageSwitching ? { display: 'none' } : undefined}>
              <Suspense fallback={<PageSkeleton page={page} />}>
              {isVisited('dashboard') && (
                <DashboardPage
                  active={page === 'dashboard'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  companySwitchSeq={companySwitchSeq}
                />
              )}
              {isVisited('pegawai') && (
                <PegawaiPage
                  active={page === 'pegawai'}
                  employees={employees}
                  session={{ ...session, role: effectiveRole }}
                  memberships={memberships}
                  isSystemDev={isDev}
                  onAdd={addEmployee}
                  onUpdate={updateEmployee}
                  onDelete={deleteEmployee}
                />
              )}
              {isVisited('proyek') && (
                <ProyekPage
                  active={page === 'proyek'}
                  projects={projects}
                  session={{ ...session, role: effectiveRole }}
                  isSystemDev={isDev}
                  onGenerate={(i) => {
                    const selectedProj = projects[i]
                    setDocProject(i)
                    recordActivity({
                      category: 'proyek',
                      action: 'Pilih Proyek untuk Dokumen',
                      detail: selectedProj
                        ? `Membuka proyek "${selectedProj.nama}" di modul Generate Dokumen.`
                        : `Membuka proyek #${i + 1} di modul Generate Dokumen.`,
                    })
                    goTo('dokumen')
                  }}
                  onAdd={addProject}
                  onUpdate={updateProject}
                  onDelete={deleteProject}
                />
              )}
              {isVisited('dokumen') && (
                <DokumenPage
                  active={page === 'dokumen'}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  onProjectChange={setDocProject}
                  session={{ ...session, role: effectiveRole }}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              )}
              {isVisited('dokumen-cv') && (
                <CvPage
                  active={page === 'dokumen-cv'}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              )}
              {isVisited('dokumen-referensi') && (
                <ReferensiPage
                  active={page === 'dokumen-referensi'}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              )}
              {isVisited('dokumen-pq') && (
                <PqPage
                  active={page === 'dokumen-pq'}
                  projects={projects}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              )}
              {isVisited('dokumen-invoice') && (
                <InvoicePage
                  active={page === 'dokumen-invoice'}
                  projects={projects}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              )}
              {isVisited('arsip') && (
                <ArsipPage
                  active={page === 'arsip'}
                  session={{ ...session, role: effectiveRole }}
                  memberships={memberships}
                  onLogActivity={recordActivity}
                />
              )}
              {isVisited('timesheet') && (
                <TimesheetPage active={page === 'timesheet'} owner={session.username} authToken={session.token} />
              )}
              {isVisited('ai-assistant') && (
                <AiAssistantPage
                  active={page === 'ai-assistant'}
                  session={{ ...session, role: effectiveRole }}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  onLogActivity={recordActivity}
                  onAiAction={handleAiAction}
                />
              )}
              {isVisited('log-aktivitas') && (
                <LogAktivitasPage
                  active={page === 'log-aktivitas'}
                  session={{ ...session, role: effectiveRole }}
                  logs={activityLogs}
                  onAddLog={recordActivity}
                  onResetLogs={handleResetActivityLogs}
                />
              )}
              {canManage && isVisited('online-users') && (
                <OnlineUsersPage
                  active={page === 'online-users'}
                  session={{ ...session, role: effectiveRole }}
                  apiBaseUrl={apiBaseUrl}
                  onLogout={requestManualLogout}
                />
              )}
              {isDev && isVisited('buat-akun') && (
                <BuatAkunPage
                  active={page === 'buat-akun'}
                  session={session}
                  accounts={accounts}
                  onCreateAccount={handleCreateAccount}
                />
              )}
              {isDev && isVisited('keamanan-auth') && (
                <KeamananAuthPage
                  active={page === 'keamanan-auth'}
                  session={session}
                  onLogActivity={recordActivity}
                />
              )}
              {isDev && isVisited('dev-console') && (
                <DevConsolePage active={page === 'dev-console'} session={session} />
              )}
              {isVisited('profil') && (
                <ProfilPage
                  active={page === 'profil'}
                  session={session}
                  memberships={memberships}
                  activeCompanyId={activeCompanyId}
                  onRefreshCompanyContext={() => void refreshCompanyContext()}
                  onLogout={requestManualLogout}
                  onTwoFaSetupStateChange={handleTwoFaSetupStateChange}
                  onLogActivity={recordActivity}
                />
              )}
              </Suspense>
            </div>
          </PageErrorBoundary>
        </main>
      </div>
      <ConfirmDialog
        state={logoutConfirmState}
        onClose={() => setLogoutConfirmState(null)}
      />
    </>
  )
}