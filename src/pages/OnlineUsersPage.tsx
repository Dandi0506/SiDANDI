import { useCallback, useEffect, useState } from 'react'
import type { AuthSession, UserRole } from '../components/LoginPage'
import { getApiBase } from '../apiBase'
import { IconLogout, IconRefresh } from '../components/ActionIcons'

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
  onLogout?: () => void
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
      setErrorMsg('Koneksi server belum tersedia.')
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
        setErrorMsg('Akses ditolak: akun Anda tidak memiliki izin untuk melihat halaman ini.')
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
    const onCompanyChanged = () => {
      void fetchOnlineUsers()
    }
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    const timer = setInterval(fetchOnlineUsers, 10000)
    return () => {
      window.removeEventListener('sidandi:company-changed', onCompanyChanged)
      clearInterval(timer)
    }
  }, [active, canMonitor, fetchOnlineUsers])

  return (
    <section id="online-users" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Status Pengguna</h1>
          <div className="sub">
            Pantau seluruh pengguna terdaftar beserta status online dan offline secara real-time.
          </div>
        </div>

        <div className="row noprint" style={{ gap: 8, alignItems: 'center' }}>
          {canMonitor && (
            <button
              type="button"
              className="btn o icon"
              title="Muat ulang daftar user online"
              aria-label="Muat ulang daftar user online"
              onClick={fetchOnlineUsers}
              disabled={loading}
            >
              <IconRefresh />
            </button>
          )}
          {onLogout && (
            <button
              type="button"
              className="btn o icon danger"
              title="Keluar"
              aria-label="Keluar"
              onClick={onLogout}
            >
              <IconLogout />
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
              Online: <b style={{ color: 'var(--ok, #4ADE80)' }}>{users.filter((u) => u.online !== false).length}</b>
              {' · '}Offline: <b>{users.filter((u) => u.online === false).length}</b>
              {' · '}Total terdaftar: <b>{users.length}</b>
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
                  <th style={{ padding: '10px 8px' }}>Pengguna</th>
                  <th style={{ padding: '10px 8px' }}>Peran</th>
                  <th style={{ padding: '10px 8px' }}>Halaman</th>
                  <th style={{ padding: '10px 8px' }}>Aktivitas Terakhir</th>
                </tr>
              </thead>
              <tbody>
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '16px 8px', color: 'var(--mut)', textAlign: 'center' }}>
                      Belum ada pengguna terdaftar yang tercatat.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isOnline = u.online !== false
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
                          {isOnline ? (
                            <span style={{ color: 'var(--ok, #4ADE80)', fontWeight: 600 }}>● Online</span>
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
                          {isOnline ? u.page || 'dokumen' : '-'}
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