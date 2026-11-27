import { useCallback, useEffect, useState } from 'react'
import type { AuthSession, UserRole } from '../components/LoginPage'

export interface OnlineUserItem {
  id: string
  username: string
  role: UserRole | string
  ip: string
  page: string
  loginAt: number
  lastSeen: number
}

interface OnlineUsersPageProps {
  active: boolean
  session: AuthSession | null
  apiBaseUrl: string
  onLogout?: () => void
}

const STORAGE_API_KEY = 'sidandi_custom_api_base'
const DEFAULT_LOCAL_API = 'http://localhost:3001'

function resolveApiBase(propBase: string): string {
  if (propBase?.trim()) return propBase.trim().replace(/\/+$/, '')
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }
  const isLocal =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  return isLocal ? DEFAULT_LOCAL_API : ''
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export default function OnlineUsersPage({
  active,
  session,
  apiBaseUrl,
  onLogout,
}: OnlineUsersPageProps) {
  const canMonitor = session?.role === 'dev' || session?.role === 'admin'

  const [users, setUsers] = useState<OnlineUserItem[]>([])
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)

  const targetBase = resolveApiBase(apiBaseUrl)

  const fetchOnlineUsers = useCallback(async () => {
    if (!canMonitor) {
      setErrorMsg('Akses ditolak: hanya peran DEV atau Admin yang dapat melihat daftar user online.')
      setUsers([])
      return
    }

    if (!targetBase) {
      setErrorMsg('URL Server PDF / Tunnel belum diatur.')
      return
    }

    try {
      setLoading(true)
      const headers: Record<string, string> = {}
      if (targetBase.includes('ngrok')) {
        headers['ngrok-skip-browser-warning'] = 'true'
      }
      if (session?.token) {
        headers['Authorization'] = `Bearer ${session.token}`
      }

      const res = await fetch(`${targetBase}/api/users/online`, { headers })
      if (res.status === 403) {
        setErrorMsg('Akses ditolak: token tidak memiliki hak akses DEV / Admin.')
        setUsers([])
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)

      const data = await res.json()
      setUsers(Array.isArray(data.users) ? data.users : [])
      setErrorMsg('')
      setLastUpdated(Date.now())
    } catch {
      setErrorMsg('Tidak dapat memuat daftar user online dari server.')
    } finally {
      setLoading(false)
    }
  }, [canMonitor, targetBase, session?.token])

  useEffect(() => {
    if (!active || !canMonitor) return
    fetchOnlineUsers()
    const timer = setInterval(fetchOnlineUsers, 10000)
    return () => clearInterval(timer)
  }, [active, canMonitor, fetchOnlineUsers])

  return (
    <section id="online-users" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>User Online</h1>
          <div className="sub">
            Pantau pengguna yang sedang aktif terhubung ke server.
          </div>
        </div>

        <div className="row noprint" style={{ gap: 8, alignItems: 'center' }}>
          {canMonitor && (
            <button
              type="button"
              className="btn o"
              style={{ padding: '6px 12px', fontSize: 12.5, minHeight: 'auto' }}
              onClick={fetchOnlineUsers}
              disabled={loading}
            >
              {loading ? 'Memuat...' : 'Refresh'}
            </button>
          )}
          {onLogout && (
            <button
              type="button"
              className="btn o"
              style={{ padding: '6px 12px', fontSize: 12.5, minHeight: 'auto' }}
              onClick={onLogout}
            >
              Keluar
            </button>
          )}
        </div>
      </div>

      {!canMonitor ? (
        <div className="card pad">
          <div style={{ fontSize: 13.5, color: '#f87171', fontWeight: 600 }}>
            Akses Ditolak
          </div>
          <div style={{ fontSize: 13, color: 'var(--mut)', marginTop: 4 }}>
            Halaman pemantauan user online hanya tersedia untuk akun dengan peran <b>DEV</b> atau <b>Admin</b>.
          </div>
        </div>
      ) : (
        <div className="card pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13.5 }}>
              Total user aktif: <b>{users.length}</b>
              {lastUpdated && (
                <span style={{ color: 'var(--mut)', marginLeft: 10, fontSize: 12 }}>
                  Diperbarui pukul {formatTime(lastUpdated)}
                </span>
              )}
            </div>
            {targetBase && <code style={{ fontSize: 12, opacity: 0.75 }}>{targetBase}</code>}
          </div>

          {errorMsg && (
            <div style={{ fontSize: 13, color: '#f87171' }}>
              {errorMsg}
            </div>
          )}

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--line, rgba(148,163,184,0.25))', textAlign: 'left' }}>
                  <th style={{ padding: '10px 8px' }}>Status</th>
                  <th style={{ padding: '10px 8px' }}>User</th>
                  <th style={{ padding: '10px 8px' }}>Role</th>
                  <th style={{ padding: '10px 8px' }}>Alamat IP</th>
                  <th style={{ padding: '10px 8px' }}>Halaman</th>
                  <th style={{ padding: '10px 8px' }}>Aktivitas Terakhir</th>
                </tr>
              </thead>
              <tbody>
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: '16px 8px', color: 'var(--mut)', textAlign: 'center' }}>
                      Belum ada user online yang tercatat.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isCurrentUser =
                      session &&
                      u.username.toLowerCase() === session.username.toLowerCase() &&
                      u.role === session.role

                    return (
                      <tr
                        key={u.id}
                        style={{ borderBottom: '1px solid var(--line, rgba(148,163,184,0.12))' }}
                      >
                        <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                          <span style={{ color: '#2dd4bf', fontWeight: 600 }}>● Online</span>
                        </td>
                        <td style={{ padding: '10px 8px', fontWeight: isCurrentUser ? 700 : 500 }}>
                          {u.username} {isCurrentUser ? '(Anda)' : ''}
                        </td>
                        <td style={{ padding: '10px 8px', textTransform: 'uppercase', fontSize: 12 }}>
                          {u.role}
                        </td>
                        <td style={{ padding: '10px 8px' }}>
                          <code>{u.ip || '-'}</code>
                        </td>
                        <td style={{ padding: '10px 8px' }}>{u.page || 'dokumen'}</td>
                        <td style={{ padding: '10px 8px', color: 'var(--mut)', whiteSpace: 'nowrap' }}>
                          {formatTime(u.lastSeen)}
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