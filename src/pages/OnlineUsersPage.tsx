import { useCallback, useEffect, useRef, useState } from 'react'
import type { AuthSession, UserRole } from '../components/LoginPage'
import { getApiBase } from '../apiBase'
import { IconRefresh } from '../components/ActionIcons'

export interface OnlineUserItem {
  id: string
  username: string
  namaLengkap?: string
  role: UserRole | string
  online?: boolean
  page: string
  loginAt: number | null
  lastSeen: number | null
}

interface OnlineUsersPageProps {
  active: boolean
  session: AuthSession | null
  apiBaseUrl: string
}

const PAGE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  pegawai: 'Data Pegawai',
  proyek: 'Data Proyek',
  dokumen: 'Buat Dokumen',
  'dokumen-cv': 'Dokumen CV',
  'dokumen-referensi': 'Dokumen Referensi',
  'dokumen-pq': 'Dokumen PQ',
  'dokumen-invoice': 'Dokumen Invoice',
  arsip: 'Arsip',
  timesheet: 'Timesheet',
  'ai-assistant': 'Asisten AI',
  'online-users': 'Pengguna Online',
  'log-aktivitas': 'Log Aktivitas',
  'buat-akun': 'Buat Akun',
  'keamanan-auth': 'Keamanan Autentikasi',
  'dev-console': 'Developer Console',
  profil: 'Profil Saya',
}

function formatPageLabel(slug: string): string {
  const clean = String(slug || '').trim().toLowerCase()
  return PAGE_LABELS[clean] || slug || 'Dashboard'
}

function resolveApiBase(propBase: string): string {
  if (propBase?.trim()) return propBase.trim().replace(/\/+$/, '')
  return getApiBase()
}

function formatTime(ts?: number | null): string {
  if (!ts) return '-'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '-'
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export default function OnlineUsersPage({
  active,
  session,
  apiBaseUrl,
}: OnlineUsersPageProps) {
  const canMonitor = session?.role === 'dev' || session?.role === 'admin'
  const isDev = session?.role === 'dev'

  const [users, setUsers] = useState<OnlineUserItem[]>([])
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)

  const targetBase = resolveApiBase(apiBaseUrl)
  const sessionToken = session?.token ?? ''
  const abortRef = useRef<AbortController | null>(null)
  const inFlightRef = useRef(false)

  const fetchOnlineUsers = useCallback(async () => {
    if (!canMonitor) {
      setErrorMsg('Akses ditolak: hanya Administrator atau Developer yang dapat melihat status pengguna.')
      setUsers([])
      return
    }
    if (!targetBase) {
      setErrorMsg('Koneksi server belum tersedia.')
      return
    }
    if (inFlightRef.current) return
    inFlightRef.current = true

    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      setLoading(true)
      const headers: Record<string, string> = {}
      if (targetBase.includes('ngrok')) {
        headers['ngrok-skip-browser-warning'] = 'true'
      }
      if (sessionToken) {
        headers['Authorization'] = `Bearer ${sessionToken}`
      }

      const res = await fetch(`${targetBase}/api/users/online`, {
        headers,
        signal: ctrl.signal,
      })
      if (ctrl.signal.aborted) return
      if (res.status === 403) {
        setErrorMsg('Akses ditolak: akun Anda tidak memiliki izin untuk melihat halaman ini.')
        setUsers([])
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)

      const data = await res.json()
      if (ctrl.signal.aborted) return
      setUsers(Array.isArray(data.users) ? data.users : [])
      setErrorMsg('')
      setLastUpdated(Date.now())
    } catch (err) {
      if (!ctrl.signal.aborted && (err as Error)?.name !== 'AbortError') {
        setErrorMsg('Tidak dapat memuat daftar pengguna aktif dari server.')
      }
    } finally {
      inFlightRef.current = false
      if (!ctrl.signal.aborted) {
        setLoading(false)
      }
    }
  }, [canMonitor, targetBase, sessionToken])

  useEffect(() => {
    if (!active || !canMonitor) return
    const initTimer = window.setTimeout(() => {
      void fetchOnlineUsers()
    }, 0)
    const onCompanyChanged = () => {
      void fetchOnlineUsers()
    }
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void fetchOnlineUsers()
    }, 10000)
    return () => {
      window.clearTimeout(initTimer)
      abortRef.current?.abort()
      window.removeEventListener('sidandi:company-changed', onCompanyChanged)
      window.clearInterval(timer)
    }
  }, [active, canMonitor, fetchOnlineUsers])

  return (
    <section id="online-users" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Status Pengguna</h1>
          <div className="sub">
            Pantau seluruh pengguna terdaftar beserta status aktif secara real-time.
          </div>
        </div>

        <div className="row noprint" style={{ gap: 8, alignItems: 'center' }}>
          {canMonitor && (
            <button
              type="button"
              className="btn o icon"
              title="Muat ulang daftar pengguna"
              aria-label="Muat ulang daftar pengguna"
              onClick={() => void fetchOnlineUsers()}
              disabled={loading}
            >
              <IconRefresh />
            </button>
          )}
        </div>
      </div>

      {!canMonitor ? (
        <div className="card pad">
          <div className="alert err" role="alert">
            Akses Terbatas: halaman pemantauan pengguna hanya tersedia untuk Administrator atau Developer.
          </div>
        </div>
      ) : (
        <div className="card pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13.5 }}>
              Online: <b style={{ color: 'var(--ok)' }}>{users.filter((u) => u.online !== false).length}</b>
              {' · '}Offline: <b>{users.filter((u) => u.online === false).length}</b>
              {' · '}Total terdaftar: <b>{users.length}</b>
              {lastUpdated && (
                <span style={{ color: 'var(--mut)', marginLeft: 10, fontSize: 12 }}>
                  Diperbarui pukul {formatTime(lastUpdated)}
                </span>
              )}
            </div>
            {isDev && targetBase && <code style={{ fontSize: 12, opacity: 0.75 }}>{targetBase}</code>}
          </div>

          {errorMsg && (
            <div className="alert err" role="alert">
              {errorMsg}
            </div>
          )}

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--bd)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 8px' }}>Status</th>
                  <th style={{ padding: '10px 8px' }}>Pengguna</th>
                  <th style={{ padding: '10px 8px' }}>Peran</th>
                  <th style={{ padding: '10px 8px' }}>Halaman</th>
                  <th style={{ padding: '10px 8px' }}>Aktivitas Terakhir</th>
                </tr>
              </thead>
              <tbody>
                {loading && users.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '16px 8px', color: 'var(--mut)', textAlign: 'center' }}>
                      Memuat status pengguna…
                    </td>
                  </tr>
                ) : users.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '16px 8px', color: 'var(--mut)', textAlign: 'center' }}>
                      Belum ada pengguna terdaftar yang tercatat.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isOnline = u.online !== false
                    const isCurrentUser =
                      Boolean(session) &&
                      u.username.toLowerCase() === session!.username.toLowerCase()

                    return (
                      <tr
                        key={u.id}
                        style={{ borderBottom: '1px solid var(--bd)' }}
                      >
                        <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                          {isOnline ? (
                            <span style={{ color: 'var(--ok)', fontWeight: 600 }}>● Online</span>
                          ) : (
                            <span style={{ color: 'var(--mut)', fontWeight: 500 }}>● Offline</span>
                          )}
                        </td>
                        <td style={{ padding: '10px 8px', fontWeight: isCurrentUser ? 700 : 500 }}>
                          {u.namaLengkap ? `${u.namaLengkap} (@${u.username})` : u.username}{' '}
                          {isCurrentUser ? '(Anda)' : ''}
                        </td>
                        <td style={{ padding: '10px 8px', textTransform: 'uppercase', fontSize: 12 }}>
                          {u.role}
                        </td>
                        <td style={{ padding: '10px 8px', color: isOnline ? undefined : 'var(--mut)' }}>
                          {isOnline ? formatPageLabel(u.page) : '-'}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--mut)', whiteSpace: 'nowrap' }}>
                          {isOnline ? formatTime(u.lastSeen) : 'Tidak aktif'}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}
