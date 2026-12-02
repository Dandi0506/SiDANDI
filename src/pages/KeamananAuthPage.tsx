// Halaman Pengaturan Keamanan Autentikasi Seluruh Role (khusus role DEV).
import { useCallback, useEffect, useState } from 'react'
import { getApiBase } from '../apiBase'
import { IconRefresh } from '../components/ActionIcons'
import type { AuthSession, UserRole } from '../components/LoginPage'
import type { NewActivityLogInput } from '../App'

interface Props {
  active: boolean
  session?: AuthSession | null
  onLogActivity?: (entry: NewActivityLogInput) => void
}

type TotpPolicy = 'off' | 'new_device' | 'always'

interface RolePolicyRow {
  role: UserRole
  totpPolicy: TotpPolicy
  trustDays: number
  updatedAt?: string | null
  updatedBy?: string | null
}

interface User2faStatusRow {
  username: string
  namaLengkap: string
  role: UserRole
  totpEnabled: boolean
  enabledAt?: string | null
  trustedDeviceCount: number
}

const ROLE_LABELS: Record<UserRole, { name: string; desc: string }> = {
  dev: { name: 'Developer (DEV)', desc: 'Superadmin, manajemen akun & kebijakan keamanan' },
  admin: { name: 'Administrator (ADMIN)', desc: 'Kelola master pegawai, proyek, template & monitoring' },
  user: { name: 'Operator (USER)', desc: 'Pembuatan dokumen, arsip & operasional harian' },
}

export default function KeamananAuthPage({ active, session, onLogActivity }: Props) {
  const [policies, setPolicies] = useState<RolePolicyRow[]>([
    { role: 'dev', totpPolicy: 'new_device', trustDays: 30 },
    { role: 'admin', totpPolicy: 'new_device', trustDays: 30 },
    { role: 'user', totpPolicy: 'off', trustDays: 30 },
  ])
  const [users, setUsers] = useState<User2faStatusRow[]>([])
  const [loading, setLoading] = useState(false)
  const [savingRole, setSavingRole] = useState<string>('')
  const [resettingUser, setResettingUser] = useState<string>('')
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')

  const loadData = useCallback(async () => {
    if (!session?.token || session.role !== 'dev') return
    setLoading(true)
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/auth/policies`, {
        headers: { Authorization: `Bearer ${session.token}` },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || `Gagal memuat kebijakan autentikasi (HTTP ${res.status}).`)
        return
      }
      if (Array.isArray(data.policies) && data.policies.length > 0) {
        const order: UserRole[] = ['dev', 'admin', 'user']
        const map = new Map<UserRole, RolePolicyRow>()
        for (const p of data.policies as RolePolicyRow[]) {
          map.set(p.role, p)
        }
        setPolicies(
          order.map(
            (r) =>
              map.get(r) ?? {
                role: r,
                totpPolicy: r === 'user' ? 'off' : 'new_device',
                trustDays: 30,
              }
          )
        )
      }
      setUsers(Array.isArray(data.users) ? (data.users as User2faStatusRow[]) : [])
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setLoading(false)
    }
  }, [session?.token, session?.role])

  useEffect(() => {
    if (!active) return
    void loadData()
  }, [active, loadData])

  const updateLocalPolicy = (role: UserRole, patch: Partial<RolePolicyRow>) => {
    setPolicies((prev) => prev.map((p) => (p.role === role ? { ...p, ...patch } : p)))
  }

  const handleSavePolicy = async (row: RolePolicyRow) => {
    if (!session?.token) return
    setSavingRole(row.role)
    setStatusMsg('')
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/auth/policies`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          role: row.role,
          totpPolicy: row.totpPolicy,
          trustDays: row.trustDays,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || 'Gagal menyimpan kebijakan.')
        return
      }
      setStatusMsg(
        `Kebijakan autentikasi role ${row.role.toUpperCase()} berhasil diperbarui (${
          row.totpPolicy === 'always'
            ? 'Wajib 2FA Setiap Login'
            : row.totpPolicy === 'new_device'
              ? `2FA di Device Asing · ${row.trustDays} hari`
              : 'Nonaktif'
        }).`
      )
      onLogActivity?.({
        category: 'sistem',
        action: 'Ubah Kebijakan Autentikasi Role',
        detail: `Mengatur kebijakan 2FA role ${row.role.toUpperCase()} menjadi "${row.totpPolicy}" (trusted device ${row.trustDays} hari).`,
      })
      await loadData()
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setSavingRole('')
    }
  }

  const handleResetUser2fa = async (username: string) => {
    if (!session?.token) return
    const ok = window.confirm(
      `Reset 2FA dan cabut seluruh perangkat terpercaya milik "${username}"? User perlu mengaktifkan ulang 2FA di halaman Profil.`
    )
    if (!ok) return
    setResettingUser(username)
    setStatusMsg('')
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(
        `${base}/api/auth/users/${encodeURIComponent(username)}/reset-2fa`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.token}` },
        }
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || 'Gagal mereset 2FA pengguna.')
        return
      }
      setStatusMsg(`2FA & perangkat terpercaya milik "${username}" berhasil direset.`)
      onLogActivity?.({
        category: 'sistem',
        action: 'Reset 2FA Pengguna',
        detail: `Mereset 2FA dan mencabut perangkat terpercaya akun "${username}".`,
      })
      await loadData()
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setResettingUser('')
    }
  }

  return (
    <section id="keamanan-auth" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Keamanan Autentikasi</h1>
          <div className="sub">
            Atur kebijakan 2FA (TOTP Authenticator) &amp; perangkat terpercaya untuk seluruh role
            (khusus DEV).
          </div>
        </div>
        <button
          type="button"
          className="btn o icon"
          onClick={loadData}
          disabled={loading}
          title="Muat ulang kebijakan autentikasi"
          aria-label="Muat ulang kebijakan autentikasi"
        >
          <IconRefresh />
        </button>
      </div>

      {errorMsg && (
        <div className="alert err" role="alert">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="alert ok" role="status">
          {statusMsg}
        </div>
      )}

      {/* Kebijakan per Role */}
      <div className="card pad">
        <div>
          <h2>Kebijakan 2FA per Role</h2>
          <div className="sub">
            Pengguna yang belum mengaktifkan 2FA di halaman Profil tetap dapat masuk (anti-lockout)
            dan akan mendapat pengingat untuk mengaktifkan 2FA.
          </div>
        </div>

        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Role</th>
                <th>Mode 2FA (Authenticator)</th>
                <th>Masa Perangkat Terpercaya</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {policies.map((row) => {
                const meta = ROLE_LABELS[row.role]
                return (
                  <tr key={row.role}>
                    <td>
                      <b>{meta.name}</b>
                      <div className="sub" style={{ fontSize: 12, marginTop: 2 }}>
                        {meta.desc}
                      </div>
                    </td>
                    <td style={{ minWidth: 230 }}>
                      <select
                        value={row.totpPolicy}
                        onChange={(e) =>
                          updateLocalPolicy(row.role, {
                            totpPolicy: e.target.value as TotpPolicy,
                          })
                        }
                      >
                        <option value="off">Nonaktif (Password saja)</option>
                        <option value="new_device">2FA di Device Asing (Trusted Device)</option>
                        <option value="always">Wajib 2FA Setiap Login</option>
                      </select>
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={row.trustDays}
                          disabled={row.totpPolicy !== 'new_device'}
                          onChange={(e) =>
                            updateLocalPolicy(row.role, {
                              trustDays: Math.min(90, Math.max(1, Number(e.target.value) || 30)),
                            })
                          }
                          style={{ width: 76 }}
                        />
                        <span className="sub" style={{ margin: 0 }}>
                          hari
                        </span>
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn"
                        disabled={savingRole === row.role}
                        onClick={() => handleSavePolicy(row)}
                      >
                        {savingRole === row.role ? 'Menyimpan…' : 'Simpan'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Status 2FA Seluruh Akun */}
      <div className="card pad">
        <div>
          <h2>Status 2FA Seluruh Akun ({users.length})</h2>
          <div className="sub">
            Gunakan tombol <b>Reset 2FA</b> jika pengguna kehilangan HP/Authenticator.
          </div>
        </div>

        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Nama Lengkap</th>
                <th>Role</th>
                <th>Status 2FA</th>
                <th>Perangkat Terpercaya</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="sub" style={{ textAlign: 'center', padding: 20 }}>
                    {loading ? 'Memuat daftar akun…' : 'Belum ada data akun.'}
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.username}>
                    <td>
                      <b>{u.username}</b>
                    </td>
                    <td>{u.namaLengkap || '-'}</td>
                    <td>
                      <span className="bd b">{u.role.toUpperCase()}</span>
                    </td>
                    <td>
                      <span className={`bd ${u.totpEnabled ? 'g' : 's'}`}>
                        {u.totpEnabled ? 'Aktif' : 'Belum Aktif'}
                      </span>
                    </td>
                    <td>{u.trustedDeviceCount} perangkat</td>
                    <td>
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                        disabled={
                          resettingUser === u.username ||
                          (!u.totpEnabled && u.trustedDeviceCount === 0)
                        }
                        onClick={() => handleResetUser2fa(u.username)}
                      >
                        {resettingUser === u.username ? 'Mereset…' : 'Reset 2FA'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
