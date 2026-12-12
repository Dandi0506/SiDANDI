// Hapus seluruh impor & persistensi proyek dummy/unscoped; proyek disinkronkan dari server per perusahaan aktif.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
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
import { fetchArchiveList } from './archiveClient'
import { isRecentApproval, loadAckApprovedIds } from './features/arsip/archiveNotificationState'
import type { SessionExpiredReason } from './authFetch'
import {
  fetchCompanyContext,
  getStoredCompanyId,
  setStoredCompanyId,
  type CompanyMembership,
} from './companyContext'
import { Sidebar, type SidebarDocOption } from './components/Sidebar'
import LoginPage, { type AuthSession, type UserRole } from './components/LoginPage'
import TwoFaSetupGate from './components/TwoFaSetupGate'
import PostLoginTransition from './components/PostLoginTransition'
import PageSkeleton from './components/PageSkeleton'
import { PageErrorBoundary } from './components/PageErrorBoundary'
import { ConfirmDialog, type ConfirmDialogState } from './components/ConfirmDialog'
import { useToast } from './components/toastContext'
import { useNetworkStatus } from './hooks/useNetworkStatus'
import { useIdleSessionGuard } from './hooks/useIdleSessionGuard'
import { IdleWarningModal } from './features/shell/IdleWarningModal'
import { LogoutNoticeModal, type LogoutNoticeReason } from './features/shell/LogoutNoticeModal'
import { MobileDesktopNotice } from './features/shell/MobileDesktopNotice'
import { LiveNotificationStack, type LiveToastNotification } from './features/shell/LiveNotificationStack'
import {
  clearFormDraftsStorage,
  formatLogTimestamp,
  generateLogId,
  getActiveApiBase,
  getStoredSession,
  IDLE_NOTICE_KEY,
  IDLE_TIMEOUT_MS,
  IDLE_WARNING_MS,
  MAX_STORED_LOGS,
  playNotificationChime,
  SESSION_KEY,
  TWO_FA_BANNER_DISMISSED_KEY,
} from './features/shell/sessionStorage'
import type { AiActionPayload } from './pages/AiAssistantPage'
import type { ActivityLogItem, LogCategory } from './pages/LogPage'
import type { ManagedAccount, NewAccountInput } from './pages/buatAkunPage'

const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const PegawaiPage = lazy(() => import('./pages/PegawaiPage'))
const ProyekPage = lazy(() => import('./pages/ProyekPage'))
const DokumenPage = lazy(() => import('./pages/DokumenPage'))
const CvPage = lazy(() => import('./pages/cvPage'))
const TemplatizerCvPage = lazy(() => import('./pages/TemplatizerCvPage'))
const RasterizerPage = lazy(() => import('./pages/RasterizerPage'))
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
const DemoTourShell = lazy(() => import('./features/demo/DemoTourShell'))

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

export interface NewActivityLogInput {
  category: LogCategory
  action: string
  detail: string
  actor?: string
  role?: string
}

const INITIAL_ACTIVITY_LOGS: ActivityLogItem[] = []

export default function App() {
  const toast = useToast()
  const [session, setSession] = useState<AuthSession | null>(() => getStoredSession())
  const [demoMode, setDemoMode] = useState(false)
  const [isEntering, setIsEntering] = useState(false)
  const page = useRoutePage()
  const [visitedPages, setVisitedPages] = useState<Page[]>(() => [page])
  const isTwoFaSetupLocked = Boolean(
    session && (session.scope === '2fa_setup_only' || session.requires2faSetup)
  )

  useEffect(() => {
    if (!session || isTwoFaSetupLocked) return
    const timer = window.setTimeout(() => {
      setVisitedPages((prev) => (prev.includes(page) ? prev : [...prev, page]))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [page, session, isTwoFaSetupLocked])
  const isVisited = (target: Page) => page === target || visitedPages.includes(target)

  const [employees, setEmployees] = useState<Employee[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [docProject, setDocProject] = useState(0)
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => getActiveApiBase())
  const [activityLogs, setActivityLogs] = useState<ActivityLogItem[]>(INITIAL_ACTIVITY_LOGS)
  const [accounts, setAccounts] = useState<ManagedAccount[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [accountsVersion, setAccountsVersion] = useState(0)
  const [aiDocumentCommand, setAiDocumentCommand] = useState<AiDocumentCommand | null>(null)
  const [liveToasts, setLiveToasts] = useState<LiveToastNotification[]>([])
  const [memberships, setMemberships] = useState<CompanyMembership[]>([])
  const [activeCompanyId, setActiveCompanyId] = useState<string>(() => getStoredCompanyId())
  const [companyContextLoaded, setCompanyContextLoaded] = useState(false)
  const [companySwitchSeq, setCompanySwitchSeq] = useState(0)
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(max-width: 820px)').matches) : false
  )
  const [serverUnreachable, setServerUnreachable] = useState(false)
  const isOnline = useNetworkStatus(() => setServerUnreachable(false))
  const isOffline = !isOnline
  const [retryingConn, setRetryingConn] = useState(false)
  const [logoutConfirmState, setLogoutConfirmState] = useState<ConfirmDialogState | null>(null)
  const [underDevNotice, setUnderDevNotice] = useState<{ label: string; target: Page } | null>(null)
  const [dismissed2faToken, setDismissed2faToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(TWO_FA_BANNER_DISMISSED_KEY) || ''
    } catch {
      return ''
    }
  })
  const [mobileNoticeDismissed, setMobileNoticeDismissed] = useState(false)
  const [logoutNoticeReason, setLogoutNoticeReason] = useState<LogoutNoticeReason | null>(() => {
    try {
      const saved = sessionStorage.getItem(IDLE_NOTICE_KEY)
      if (saved === 'idle' || saved === '1') return 'idle'
      if (saved === 'replaced') return 'replaced'
      if (saved === 'expired') return 'expired'
      return null
    } catch {
      return null
    }
  })
  const seenArchiveEventsRef = useRef<Set<string>>(new Set())
  const archivePollingReadyRef = useRef(false)
  const liveToastTimersRef = useRef<Set<number>>(new Set())
  const companyContextSeqRef = useRef(0)
  const resetIdleTimerRef = useRef<() => void>(() => {})
  const pageRef = useRef<Page>(page)
  useEffect(() => {
    pageRef.current = page
  }, [page])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(max-width: 820px)')
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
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
    if (!session || isTwoFaSetupLocked) return
    if (!isDev && isUnderDevelopmentPage(page)) {
      const pageLabel = getUnderDevelopmentPageLabel(page)
      const fallback = getDefaultPage(isMobileViewport)
      const timer = window.setTimeout(() => {
        setUnderDevNotice({ label: pageLabel, target: fallback })
      }, 0)
      goTo(fallback, { replace: true })
      return () => window.clearTimeout(timer)
    }
    const checkTenantReady = page !== 'online-users' || companyContextLoaded
    if (
      checkTenantReady &&
      !canRoleAccessPage(page, {
        baseRole: session.role,
        effectiveRole,
        hasTenantAccess: companyContextLoaded ? hasTenantAccess : true,
      })
    ) {
      goTo(getDefaultPage(isMobileViewport), { replace: true })
      return
    }
    const explicit = getExplicitPageFromLocation()
    if (!explicit) {
      goTo(page, { replace: true })
    }
  }, [session, isTwoFaSetupLocked, isDev, page, effectiveRole, hasTenantAccess, companyContextLoaded, isMobileViewport])

  const sessionToken = session?.token ?? ''

  const refreshCompanyContext = useCallback(
    async (preferredId?: string) => {
      if (!sessionToken || !apiBaseUrl) return
      const seq = ++companyContextSeqRef.current
      const ctx = await fetchCompanyContext(sessionToken, apiBaseUrl, preferredId)
      if (!ctx || seq !== companyContextSeqRef.current) return
      setMemberships(ctx.memberships)
      const nextCid = ctx.activeCompanyId || ''
      setActiveCompanyId(nextCid)
      setStoredCompanyId(nextCid || null)
      setCompanyContextLoaded(true)
    },
    [sessionToken, apiBaseUrl]
  )

  const handleSwitchCompany = useCallback(
    (nextCompanyId: string) => {
      companyContextSeqRef.current += 1
      clearFormDraftsStorage()
      for (const timerId of liveToastTimersRef.current) {
        window.clearTimeout(timerId)
      }
      liveToastTimersRef.current.clear()
      seenArchiveEventsRef.current = new Set()
      archivePollingReadyRef.current = false
      setLiveToasts([])
      setEmployees([])
      setProjects([])
      setDocProject(0)
      setActivityLogs([])
      setAiDocumentCommand(null)
      setVisitedPages([pageRef.current])
      setStoredCompanyId(nextCompanyId)
      setActiveCompanyId(nextCompanyId)
      setCompanySwitchSeq((n) => n + 1)
      void refreshCompanyContext(nextCompanyId)
    },
    [refreshCompanyContext]
  )

  useEffect(() => {
    if (!sessionToken || isTwoFaSetupLocked) return
    void refreshCompanyContext()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void refreshCompanyContext()
    }, 20000)
    return () => window.clearInterval(timer)
  }, [sessionToken, isTwoFaSetupLocked, refreshCompanyContext])

  // Sinkronkan daftar pegawai & proyek langsung dari PostgreSQL per perusahaan aktif
  useEffect(() => {
    try {
      localStorage.removeItem('sidandi_employees_v1')
      localStorage.removeItem('sidandi_projects_v1')
      localStorage.removeItem('sidandi_activity_logs_v1')
    } catch {
      // Abaikan
    }
  }, [])

  useEffect(() => {
    if (!sessionToken || !apiBaseUrl || isTwoFaSetupLocked) {
      const timer = window.setTimeout(() => {
        setEmployees([])
        setProjects([])
      }, 0)
      return () => window.clearTimeout(timer)
    }
    const companyId = activeCompanyId || getStoredCompanyId()
    if (!companyId) {
      const timer = window.setTimeout(() => {
        setEmployees([])
        setProjects([])
      }, 0)
      return () => window.clearTimeout(timer)
    }

    const controller = new AbortController()
    let cancelled = false

    const headers: Record<string, string> = {
      Authorization: `Bearer ${sessionToken}`,
      'X-Company-Id': companyId,
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
    }

    const syncTenantLists = async () => {
      try {
        const [empRes, projRes] = await Promise.all([
          fetch(`${apiBaseUrl}/api/employees`, { headers, signal: controller.signal }),
          fetch(`${apiBaseUrl}/api/projects`, { headers, signal: controller.signal }),
        ])
        if (cancelled) return
        if (empRes.ok) {
          const data = await empRes.json().catch(() => ({}))
          const list = Array.isArray(data?.employees) ? (data.employees as Employee[]) : []
          if (!cancelled) setEmployees(list)
        }
        if (projRes.ok) {
          const data = await projRes.json().catch(() => ({}))
          const list = Array.isArray(data?.projects) ? (data.projects as Project[]) : []
          if (!cancelled) setProjects(list)
        }
      } catch {
        // Pertahankan state terakhir jika jaringan sementara terganggu
      }
    }

    void syncTenantLists()
    const onEmployeesChanged = () => {
      void syncTenantLists()
    }
    const onProjectsChanged = () => {
      void syncTenantLists()
    }
    window.addEventListener('sidandi:employees-changed', onEmployeesChanged)
    window.addEventListener('sidandi:projects-changed', onProjectsChanged)
    window.addEventListener('focus', onEmployeesChanged)
    return () => {
      cancelled = true
      controller.abort()
      window.removeEventListener('sidandi:employees-changed', onEmployeesChanged)
      window.removeEventListener('sidandi:projects-changed', onProjectsChanged)
      window.removeEventListener('focus', onEmployeesChanged)
    }
  }, [sessionToken, apiBaseUrl, activeCompanyId, companySwitchSeq, isTwoFaSetupLocked])

  useEffect(() => {
    const syncApiBase = () => setApiBaseUrl(getActiveApiBase())
    window.addEventListener('focus', syncApiBase)
    window.addEventListener('storage', syncApiBase)
    return () => {
      window.removeEventListener('focus', syncApiBase)
      window.removeEventListener('storage', syncApiBase)
    }
  }, [])

  // Daftar akun (khusus DEV) diambil dari server.
  useEffect(() => {
    if (session?.role !== 'dev' || page !== 'buat-akun' || !sessionToken || isTwoFaSetupLocked) return
    const controller = new AbortController()
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      setAccountsLoading(true)
      fetch(`${apiBaseUrl}/api/accounts`, {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${sessionToken}` },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled && Array.isArray(data?.accounts)) setAccounts(data.accounts as ManagedAccount[])
        })
        .catch(() => {
          // Abaikan: daftar akun hanya informasi tambahan
        })
        .finally(() => {
          if (!cancelled) setAccountsLoading(false)
        })
    }, 0)
    return () => {
      window.clearTimeout(timer)
      cancelled = true
      controller.abort()
    }
  }, [session?.role, sessionToken, page, apiBaseUrl, accountsVersion, isTwoFaSetupLocked])

  // Live notification polling untuk status persetujuan & permintaan arsip dokumen
  useEffect(() => {
    if (!sessionToken || !apiBaseUrl || isTwoFaSetupLocked) {
      seenArchiveEventsRef.current = new Set()
      archivePollingReadyRef.current = false
      return
    }

    let cancelled = false
    const roleNow = session?.role ?? 'user'
    const usernameNow = session?.username ?? ''

    const scheduleToastDismiss = (id: string) => {
      const t = window.setTimeout(() => {
        liveToastTimersRef.current.delete(t)
        setLiveToasts((prev) => prev.filter((item) => item.id !== id))
      }, 6000)
      liveToastTimersRef.current.add(t)
    }

    const pollArchiveNotifications = async () => {
      if (document.visibilityState === 'hidden' || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return
      }
      try {
        const items = await fetchArchiveList({
          authToken: sessionToken,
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
            headers: { Authorization: `Bearer ${sessionToken}` },
          })
          if (cancelled) return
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
            if (cancelled) return
            const elItems = Array.isArray(elData.items) ? elData.items : []
            for (const el of elItems) {
              if (roleNow === 'dev' && el.status === 'pending') {
                const evKey = `jit-in:${el.id}`
                if (!seenArchiveEventsRef.current.has(evKey)) {
                  seenArchiveEventsRef.current.add(evKey)
                  if (archivePollingReadyRef.current) {
                    newToasts.push({
                      id: evKey,
                      kind: 'incoming',
                      title: 'Permintaan Admin Sementara Masuk',
                      body: `${el.namaLengkap} mengajukan akses Admin sementara untuk ${el.companyCode}.`,
                      targetPage: 'keamanan-auth',
                    })
                  }
                }
              } else if (roleNow !== 'dev' && el.status === 'approved' && el.isActiveNow) {
                const evKey = `jit-ok:${el.id}`
                if (!seenArchiveEventsRef.current.has(evKey)) {
                  seenArchiveEventsRef.current.add(evKey)
                  if (archivePollingReadyRef.current) {
                    newToasts.push({
                      id: evKey,
                      kind: 'approved',
                      title: 'Akses Admin Sementara Disetujui',
                      body: `Permintaan akses Admin sementara Anda untuk ${el.companyCode} telah disetujui Administrator Sistem.`,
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

        if (cancelled) return

        const ackIds = loadAckApprovedIds(usernameNow)
        for (const doc of items) {
          if (!doc.isAuthor && doc.myRequest?.status === 'approved') {
            const evKey = `approved:${doc.myRequest.id}`
            if (!seenArchiveEventsRef.current.has(evKey)) {
              seenArchiveEventsRef.current.add(evKey)
              const unreadFresh =
                !ackIds.has(doc.myRequest.id) &&
                isRecentApproval(doc.myRequest.resolvedAt, doc.myRequest.createdAt)
              if (archivePollingReadyRef.current && unreadFresh) {
                newToasts.push({
                  id: evKey,
                  kind: 'approved',
                  title: 'Permintaan Dokumen Disetujui',
                  body: `"${doc.title}" disetujui oleh ${doc.authorName} dan siap diunduh.`,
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
          if (pageRef.current !== 'arsip') {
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
              setLiveToasts((prev) => [initToast, ...prev].slice(0, 2))
              playNotificationChime('incoming')
              scheduleToastDismiss(initToast.id)
            }
          }
          return
        }

        if (newToasts.length > 0) {
          const hasArchiveEvent = newToasts.some((t) => !t.targetPage || t.targetPage === 'arsip')
          if (hasArchiveEvent) {
            window.dispatchEvent(new CustomEvent('sidandi:archive-updated'))
          }
          const visibleToasts =
            pageRef.current === 'arsip'
              ? newToasts.filter((t) => Boolean(t.targetPage && t.targetPage !== 'arsip'))
              : newToasts
          if (visibleToasts.length > 0) {
            setLiveToasts((prev) => [...visibleToasts, ...prev].slice(0, 2))
            playNotificationChime(visibleToasts[0]!.kind)
            for (const t of visibleToasts) {
              scheduleToastDismiss(t.id)
            }
          }
        }
      } catch {
        // Abaikan gangguan jaringan sementara saat polling
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollArchiveNotifications()
      }
    }

    void pollArchiveNotifications()
    const timer = window.setInterval(pollArchiveNotifications, 12000)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionToken, session?.role, session?.username, apiBaseUrl, activeCompanyId, isTwoFaSetupLocked, refreshCompanyContext])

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
          ...(isDev ? (['dokumen-pq', 'dokumen-invoice', 'timesheet'] as Page[]) : []),
          'arsip',
          'profil',
          'pegawai',
          'proyek',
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
              : jenisLower === 'pq' && isDev
                ? 'dokumen-pq'
                : jenisLower === 'invoice' && isDev
                  ? 'dokumen-invoice'
                  : 'dokumen'

        if (!isDev && (jenisLower === 'pq' || jenisLower === 'invoice')) {
          toast.info(`Jenis dokumen "${jenis}" belum tersedia; dialihkan ke halaman Dokumen Umum.`)
        }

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
    [canManage, isDev, recordActivity, toast]
  )

  const handleResetActivityLogs = useCallback(() => {
    setActivityLogs(INITIAL_ACTIVITY_LOGS)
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
    resetIdleTimerRef.current()
    const mobileNow =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 820px)').matches)
    const requestedPage = getExplicitPageFromLocation()
    const initialPage: Page = resolvePostLoginPage(
      requestedPage,
      { baseRole: nextSession.role, effectiveRole: nextSession.role },
      mobileNow
    )
    goTo(initialPage, { replace: true })
    setVisitedPages([initialPage])
    const lockedSetup =
      nextSession.scope === '2fa_setup_only' || Boolean(nextSession.requires2faSetup)
    setCompanyContextLoaded(false)
    setUnderDevNotice(null)
    setSession(nextSession)
    setIsEntering(!lockedSetup)
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession))
    } catch {
      // Abaikan
    }
    if (!lockedSetup) {
      recordActivity(
        {
          category: 'sistem',
          action: 'Login ke SiDANDI',
          detail: `Pengguna "${nextSession.username}" masuk dengan hak akses ${nextSession.role.toUpperCase()}.`,
        },
        nextSession
      )
    }
  }

  const handleTwoFaGateVerified = useCallback(() => {
    setSession((prev) => {
      if (!prev) return prev
      const upgraded: AuthSession = {
        ...prev,
        requires2faSetup: false,
        scope: 'full',
      }
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(upgraded))
      } catch {
        // Abaikan
      }
      recordActivity(
        {
          category: 'sistem',
          action: 'Aktifkan 2FA & Masuk Workspace',
          detail: `Pengguna "${upgraded.username}" menyelesaikan aktivasi 2FA wajib.`,
        },
        upgraded
      )
      return upgraded
    })
    setCompanyContextLoaded(false)
    setIsEntering(true)
  }, [recordActivity])

  const handleTransitionComplete = useCallback(() => {
    setIsEntering(false)
  }, [])

  const handleLogout = useCallback(
    async (reason: 'manual' | 'idle' | 'replaced' | 'expired' = 'manual') => {
      const currentSession = session
      const finishClientLogout = () => {
        for (const timerId of liveToastTimersRef.current) {
          window.clearTimeout(timerId)
        }
        liveToastTimersRef.current.clear()
        clearFormDraftsStorage()
        setStoredCompanyId(null)
        setAiDocumentCommand(null)
        setMobileNoticeDismissed(false)
        setUnderDevNotice(null)
        resetIdleTimerRef.current()
        setLiveToasts([])
        seenArchiveEventsRef.current = new Set()
        archivePollingReadyRef.current = false
        setVisitedPages([])
        setIsEntering(false)
        setEmployees([])
        setProjects([])
        setActivityLogs([])
        setAccounts([])
        setDocProject(0)
        setMemberships([])
        setActiveCompanyId('')
        setCompanyContextLoaded(false)
        setSession(null)
        resetRoutePath()
        if (reason === 'idle' || reason === 'replaced' || reason === 'expired') {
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
      }

      if (currentSession && apiBaseUrl && reason !== 'replaced' && reason !== 'expired') {
        // Catat log sebelum membatalkan token sesi di server agar tidak memicu 401 basi
        try {
          await Promise.race([
            fetch(`${apiBaseUrl}/api/activity-logs`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${currentSession.token}`,
              },
              body: JSON.stringify({
                id: generateLogId(),
                timestamp: formatLogTimestamp(),
                actor: currentSession.username,
                role: currentSession.role,
                category: 'sistem',
                action: reason === 'idle' ? 'Logout Otomatis (Idle 10 Menit)' : 'Logout dari SiDANDI',
                detail:
                  reason === 'idle'
                    ? `Sesi "${currentSession.username}" diakhiri otomatis karena tidak ada aktivitas selama 10 menit.`
                    : `Pengguna "${currentSession.username}" mengakhiri sesi aktif.`,
              }),
            }),
            new Promise((resolve) => window.setTimeout(resolve, 1200)),
          ])
        } catch {
          // Abaikan kesalahan jaringan saat logout
        }
        fetch(`${apiBaseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: currentSession.token ? { Authorization: `Bearer ${currentSession.token}` } : undefined,
        }).catch(() => {})
      }

      finishClientLogout()
    },
    [session, apiBaseUrl]
  )

  const handleLogoutRef = useRef(handleLogout)
  useEffect(() => {
    handleLogoutRef.current = handleLogout
  }, [handleLogout])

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

  // Dengarkan sinyal 401 global dari authFetch agar logout instan dengan info alasan yang akurat
  useEffect(() => {
    if (!sessionToken) return
    const onSessionExpired = (ev: Event) => {
      ev.preventDefault()
      const detail = (ev as CustomEvent<{ reason?: SessionExpiredReason }>).detail
      const reason: 'replaced' | 'expired' = detail?.reason === 'replaced' ? 'replaced' : 'expired'
      void handleLogoutRef.current(reason)
    }
    window.addEventListener('sidandi:session-expired', onSessionExpired)
    return () => window.removeEventListener('sidandi:session-expired', onSessionExpired)
  }, [sessionToken])

  // Kunci UI segera ke gerbang 2FA bila server mengembalikan 403 TWO_FA_SETUP_REQUIRED
  useEffect(() => {
    if (!sessionToken) return
    const onSetupRequired = () => {
      setSession((prev) => {
        if (!prev) return prev
        if (prev.scope === '2fa_setup_only' && prev.requires2faSetup) return prev
        const locked: AuthSession = { ...prev, requires2faSetup: true, scope: '2fa_setup_only' }
        try {
          sessionStorage.setItem(SESSION_KEY, JSON.stringify(locked))
        } catch {
          // Abaikan
        }
        return locked
      })
      setIsEntering(false)
    }
    window.addEventListener('sidandi:2fa-setup-required', onSetupRequired)
    return () => window.removeEventListener('sidandi:2fa-setup-required', onSetupRequired)
  }, [sessionToken])

  // Heartbeat sesi aktif & pantau keterjangkauan server (tidak bergantung pada perubahan halaman)
  useEffect(() => {
    if (!sessionToken || !apiBaseUrl || isTwoFaSetupLocked) return
    const controller = new AbortController()
    let cancelled = false
    let failedCount = 0

    const sendHeartbeat = () => {
      if (document.visibilityState === 'hidden') return
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return
      }
      fetch(`${apiBaseUrl}/api/users/heartbeat`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ page: pageRef.current }),
      })
        .then((res) => {
          if (cancelled) return
          if (res.status === 401) {
            // 401 ditangani terpusat oleh authFetch sidandi:session-expired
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
          if (cancelled || controller.signal.aborted) return
          failedCount += 1
          if (failedCount >= 2) setServerUnreachable(true)
        })
    }

    sendHeartbeat()
    const interval = window.setInterval(sendHeartbeat, 15000)
    return () => {
      cancelled = true
      controller.abort()
      window.clearInterval(interval)
    }
  }, [sessionToken, apiBaseUrl, isTwoFaSetupLocked])

  const { idleWarningSeconds, resetIdleTimer } = useIdleSessionGuard({
    enabled: Boolean(sessionToken),
    timeoutMs: IDLE_TIMEOUT_MS,
    warningWindowMs: IDLE_WARNING_MS,
    onIdleExpire: () => {
      void handleLogoutRef.current('idle')
    },
  })

  useEffect(() => {
    resetIdleTimerRef.current = resetIdleTimer
  }, [resetIdleTimer])

  if (!session) {
    if (demoMode) {
      return (
        <Suspense fallback={<PageSkeleton page="dashboard" />}>
          <DemoTourShell onExitDemo={() => setDemoMode(false)} />
        </Suspense>
      )
    }
    return (
      <>
        <LoginPage
          onLoginSuccess={handleLoginSuccess}
          onEnterDemo={() => setDemoMode(true)}
          apiBaseUrl={apiBaseUrl}
        />
        <LogoutNoticeModal reason={logoutNoticeReason} onDismiss={dismissIdleLogoutNotice} />
      </>
    )
  }

  if (isTwoFaSetupLocked) {
    return (
      <TwoFaSetupGate
        session={session}
        apiBaseUrl={apiBaseUrl}
        onVerified={handleTwoFaGateVerified}
        onLogout={() => void handleLogout('manual')}
      />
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
          isReady={companyContextLoaded || isOffline || serverUnreachable}
          minDurationMs={220}
          onComplete={handleTransitionComplete}
        />
      )}

      <MobileDesktopNotice
        open={showMobileDesktopNotice}
        onGoArsip={() => {
          setMobileNoticeDismissed(true)
          goTo('arsip')
        }}
        onDismiss={() => setMobileNoticeDismissed(true)}
      />

      <LiveNotificationStack
        items={liveToasts}
        onDismiss={(id) => setLiveToasts((prev) => prev.filter((item) => item.id !== id))}
        onNavigate={(toastItem) => {
          goTo(toastItem.targetPage || 'arsip')
          setLiveToasts((prev) => prev.filter((item) => item.id !== toastItem.id))
        }}
      />

      <div className="app" key={`${session.token}:${companySwitchSeq}`}>
        <Sidebar
          page={page}
          session={session}
          effectiveRole={effectiveRole}
          canManage={canManage}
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
                  ? 'Koneksi internet terputus. Hindari menutup tab hingga koneksi pulih agar pekerjaan di layar tidak hilang.'
                  : 'Koneksi ke server sedang terganggu atau server sedang memulai ulang. Sistem akan menyambung kembali secara otomatis.'}
              </span>
              {!isOffline && (
                <button
                  type="button"
                  className="btn o"
                  disabled={retryingConn}
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => {
                    if (retryingConn) return
                    setRetryingConn(true)
                    fetch(`${apiBaseUrl}/api/health`)
                      .then((r) => {
                        if (r.ok) {
                          setServerUnreachable(false)
                          toast.success('Koneksi ke server kembali normal.')
                        } else {
                          toast.warning('Server masih dalam proses pemulihan. Coba beberapa saat lagi.')
                        }
                      })
                      .catch(() => {
                        toast.error('Server belum dapat dijangkau. Periksa koneksi jaringan Anda.')
                      })
                      .finally(() => setRetryingConn(false))
                  }}
                >
                  {retryingConn ? 'Memeriksa…' : 'Coba Sekarang'}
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
          <Suspense fallback={<PageSkeleton page={page} />}>
            {isVisited('dashboard') && (
              <PageErrorBoundary pageKey={`dashboard:${page}`}>
                <DashboardPage
                  active={page === 'dashboard'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  companySwitchSeq={companySwitchSeq}
                />
              </PageErrorBoundary>
            )}
            {isVisited('pegawai') && (
              <PageErrorBoundary pageKey={`pegawai:${page}`}>
                <PegawaiPage
                  active={page === 'pegawai'}
                  employees={employees}
                  session={{ ...session, role: effectiveRole }}
                  memberships={memberships}
                  activeCompanyId={activeCompanyId}
                  isSystemDev={isDev}
                  onAdd={addEmployee}
                  onUpdate={updateEmployee}
                  onDelete={deleteEmployee}
                />
              </PageErrorBoundary>
            )}
            {isVisited('proyek') && (
              <PageErrorBoundary pageKey={`proyek:${page}`}>
                <ProyekPage
                  active={page === 'proyek'}
                  projects={projects}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  isSystemDev={isDev}
                  onGenerate={(selectedProj) => {
                    const matchedIndex = projects.findIndex(
                      (item) => (selectedProj.id && item.id === selectedProj.id) || item.kode === selectedProj.kode
                    )
                    const idx = matchedIndex >= 0 ? matchedIndex : 0
                    setDocProject(idx)
                    recordActivity({
                      category: 'proyek',
                      action: 'Pilih Proyek untuk Dokumen',
                      detail: `Membuka proyek "${selectedProj.nama}" di modul Buat Dokumen.`,
                    })
                    goTo('dokumen')
                  }}
                  onAdd={addProject}
                  onUpdate={updateProject}
                  onDelete={deleteProject}
                />
              </PageErrorBoundary>
            )}
            {isVisited('dokumen') && (
              <PageErrorBoundary pageKey={`dokumen:${page}`}>
                <DokumenPage
                  active={page === 'dokumen'}
                  projects={projects}
                  projectIndex={docProject}
                  onProjectChange={setDocProject}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              </PageErrorBoundary>
            )}
            {isVisited('dokumen-cv') && (
              <PageErrorBoundary pageKey={`dokumen-cv:${page}`}>
                <CvPage
                  active={page === 'dokumen-cv'}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              </PageErrorBoundary>
            )}
            {isVisited('dokumen-templatizer-cv') && (
              <PageErrorBoundary pageKey={`dokumen-templatizer-cv:${page}`}>
                <TemplatizerCvPage
                  active={page === 'dokumen-templatizer-cv'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                />
              </PageErrorBoundary>
            )}
            {isVisited('dokumen-rasterizer') && (
              <PageErrorBoundary pageKey={`dokumen-rasterizer:${page}`}>
                <RasterizerPage
                  active={page === 'dokumen-rasterizer'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                />
              </PageErrorBoundary>
            )}
            {isVisited('dokumen-referensi') && (
              <PageErrorBoundary pageKey={`dokumen-referensi:${page}`}>
                <ReferensiPage
                  active={page === 'dokumen-referensi'}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('dokumen-pq') && (
              <PageErrorBoundary pageKey={`dokumen-pq:${page}`}>
                <PqPage
                  active={page === 'dokumen-pq'}
                  projects={projects}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('dokumen-invoice') && (
              <PageErrorBoundary pageKey={`dokumen-invoice:${page}`}>
                <InvoicePage
                  active={page === 'dokumen-invoice'}
                  projects={projects}
                  projectIndex={docProject}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                  aiCommand={aiDocumentCommand}
                />
              </PageErrorBoundary>
            )}
            {isVisited('arsip') && (
              <PageErrorBoundary pageKey={`arsip:${page}`}>
                <ArsipPage
                  active={page === 'arsip'}
                  session={{ ...session, role: effectiveRole }}
                  memberships={memberships}
                  activeCompanyId={activeCompanyId}
                  onLogActivity={recordActivity}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('timesheet') && (
              <PageErrorBoundary pageKey={`timesheet:${page}`}>
                <TimesheetPage
                  active={page === 'timesheet'}
                  owner={session.username}
                  authToken={session.token}
                  activeCompanyId={activeCompanyId}
                />
              </PageErrorBoundary>
            )}
            {isVisited('ai-assistant') && (
              <PageErrorBoundary pageKey={`ai-assistant:${page}`}>
                <AiAssistantPage
                  active={page === 'ai-assistant'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  projects={projects}
                  employees={employees}
                  projectIndex={docProject}
                  onLogActivity={recordActivity}
                  onAiAction={handleAiAction}
                />
              </PageErrorBoundary>
            )}
            {isVisited('log-aktivitas') && (
              <PageErrorBoundary pageKey={`log-aktivitas:${page}`}>
                <LogAktivitasPage
                  active={page === 'log-aktivitas'}
                  session={{ ...session, role: effectiveRole }}
                  activeCompanyId={activeCompanyId}
                  logs={activityLogs}
                  onAddLog={recordActivity}
                  onResetLogs={handleResetActivityLogs}
                />
              </PageErrorBoundary>
            )}
            {canManage && isVisited('online-users') && (
              <PageErrorBoundary pageKey={`online-users:${page}`}>
                <OnlineUsersPage
                  active={page === 'online-users'}
                  session={{ ...session, role: effectiveRole }}
                  apiBaseUrl={apiBaseUrl}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('buat-akun') && (
              <PageErrorBoundary pageKey={`buat-akun:${page}`}>
                <BuatAkunPage
                  active={page === 'buat-akun'}
                  session={session}
                  accounts={accounts}
                  accountsLoading={accountsLoading}
                  accountsVersion={accountsVersion}
                  onCreateAccount={handleCreateAccount}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('keamanan-auth') && (
              <PageErrorBoundary pageKey={`keamanan-auth:${page}`}>
                <KeamananAuthPage
                  active={page === 'keamanan-auth'}
                  session={session}
                  memberships={memberships}
                  onLogActivity={recordActivity}
                />
              </PageErrorBoundary>
            )}
            {isDev && isVisited('dev-console') && (
              <PageErrorBoundary pageKey={`dev-console:${page}`}>
                <DevConsolePage active={page === 'dev-console'} session={session} />
              </PageErrorBoundary>
            )}
            {isVisited('profil') && (
              <PageErrorBoundary pageKey={`profil:${page}`}>
                <ProfilPage
                  active={page === 'profil'}
                  session={session}
                  memberships={memberships}
                  activeCompanyId={activeCompanyId}
                  onRefreshCompanyContext={() => void refreshCompanyContext()}
                  onProfileUpdated={(namaLengkap) => {
                    setSession((prev) => {
                      if (!prev) return prev
                      const next = { ...prev, namaLengkap }
                      try {
                        sessionStorage.setItem(SESSION_KEY, JSON.stringify(next))
                      } catch {
                        // Abaikan
                      }
                      return next
                    })
                  }}
                  onLogout={requestManualLogout}
                  onTwoFaSetupStateChange={handleTwoFaSetupStateChange}
                  onLogActivity={recordActivity}
                />
              </PageErrorBoundary>
            )}
          </Suspense>
        </main>
      </div>
      <IdleWarningModal
        countdownSeconds={idleWarningSeconds}
        onExtend={resetIdleTimer}
        onLogout={() => void handleLogout('manual')}
      />
      <ConfirmDialog
        state={
          underDevNotice
            ? {
                title: 'Halaman Belum Tersedia',
                description: `Halaman "${underDevNotice.label}" saat ini masih dalam tahap pengembangan dan belum dapat diakses.`,
                detail:
                  underDevNotice.target === 'arsip'
                    ? 'Anda otomatis diarahkan ke halaman Arsip.'
                    : 'Anda otomatis diarahkan kembali ke halaman Dashboard.',
                confirmLabel: 'Mengerti',
                hideCancel: true,
                tone: 'warn',
                onConfirm: () => setUnderDevNotice(null),
              }
            : logoutConfirmState
        }
        onClose={() => {
          if (underDevNotice) {
            setUnderDevNotice(null)
          } else {
            setLogoutConfirmState(null)
          }
        }}
      />
    </>
  )
}