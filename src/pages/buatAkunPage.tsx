import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthSession } from '../components/LoginPage'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { AccountEmployeeMappingPanel } from '../components/AccountEmployeeMappingPanel'

export type AccountRole = 'dev' | 'admin' | 'user'

export interface ManagedAccount {
  id: string
  username: string
  role: AccountRole
  namaLengkap?: string
  createdAt: string
  createdBy: string
}

export interface NewAccountInput {
  username: string
  password: string
  role: AccountRole
  namaLengkap?: string
}

interface BuatAkunPageProps {
  active: boolean
  session?: AuthSession | null
  accounts?: ManagedAccount[]
  onCreateAccount: (input: NewAccountInput) => Promise<{ ok: boolean; message: string }>
}

function formatCreatedAt(raw: string): string {
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString('id-ID')
}

const ROLES: { value: AccountRole; label: string; desc: string }[] = [
  { value: 'user', label: 'User (Standar)', desc: 'Akses operasional & pembuatan dokumen harian.' },
  {
    value: 'admin',
    label: 'Admin',
    desc: 'Kelola data pegawai / tenaga ahli, proyek, KSO, & monitoring user online.',
  },
  {
    value: 'dev',
    label: 'Dev (Developer)',
    desc: 'Akses penuh termasuk pembuatan akun, keamanan auth, & konfigurasi multi-perusahaan.',
  },
]

export default function BuatAkunPage({
  active,
  session,
  accounts = [],
  onCreateAccount,
}: BuatAkunPageProps) {
  const isDev = session?.role === 'dev'

  const [username, setUsername] = useState('')
  const [namaLengkap, setNamaLengkap] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [role, setRole] = useState<AccountRole>('user')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  async function executeCreateAccount(payload: NewAccountInput) {
    setSubmitting(true)
    const res = await onCreateAccount(payload)
    setSubmitting(false)

    if (!res.ok) {
      setFeedback({ type: 'err', text: res.message })
      return
    }

    setFeedback({ type: 'ok', text: res.message })
    setUsername('')
    setNamaLengkap('')
    setPassword('')
    setConfirmPassword('')
    setRole('user')
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setFeedback(null)

    if (!isDev) {
      setFeedback({ type: 'err', text: 'Akses ditolak: hanya role DEV yang dapat membuat akun.' })
      return
    }

    const cleanUser = username.trim()
    const cleanName = namaLengkap.trim()

    if (!cleanUser || !password) {
      setFeedback({ type: 'err', text: 'Username dan password wajib diisi.' })
      return
    }

    if (cleanUser.length < 3 || cleanUser.length > 32) {
      setFeedback({ type: 'err', text: 'Username harus 3–32 karakter.' })
      return
    }

    if (password.length < 8) {
      setFeedback({ type: 'err', text: 'Password minimal 8 karakter.' })
      return
    }

    if (password !== confirmPassword) {
      setFeedback({ type: 'err', text: 'Konfirmasi password tidak cocok.' })
      return
    }

    const payload: NewAccountInput = {
      username: cleanUser,
      password,
      role,
      namaLengkap: cleanName || undefined,
    }

    if (role === 'dev') {
      setConfirmState({
        title: 'Buat Akun Superadmin (DEV)?',
        description:
          'Akun dengan role DEV memiliki kendali penuh atas seluruh akun, kebijakan 2FA, persetujuan Admin sementara, dan akses kedua perusahaan.',
        detail: `Username: @${cleanUser}${cleanName ? ` (${cleanName})` : ''} · Role: DEV`,
        confirmLabel: 'Ya, Buat Akun DEV',
        tone: 'warn',
        onConfirm: () => executeCreateAccount(payload),
      })
      return
    }

    await executeCreateAccount(payload)
  }

  return (
    <section id="buat-akun" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Buat Akun</h1>
          <div className="sub">Manajemen pembuatan akun pengguna SiDANDI (khusus role DEV).</div>
        </div>
      </div>

      {!isDev ? (
        <div className="card pad">
          <b>Akses Terbatas</b>
          <div className="sub" style={{ marginTop: 4 }}>
            Halaman ini hanya dapat diakses oleh pengguna dengan peran <b>DEV</b>.
          </div>
        </div>
      ) : (
        <div className="row" style={{ alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div className="card pad" style={{ flex: '1 1 360px', maxWidth: 520 }}>
            <b style={{ fontSize: 15 }}>Form Akun Baru</b>
            <div className="sub" style={{ marginBottom: 14 }}>
              Akun baru akan langsung aktif untuk masuk ke SiDANDI.
            </div>

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label htmlFor="accUser">Username</label>
                <input
                  id="accUser"
                  type="text"
                  required
                  autoComplete="off"
                  placeholder="contoh: budi.santoso"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="accName">Nama Lengkap (Opsional)</label>
                <input
                  id="accName"
                  type="text"
                  placeholder="contoh: Budi Santoso"
                  value={namaLengkap}
                  onChange={(e) => setNamaLengkap(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="accRole">Role / Hak Akses</label>
                <select
                  id="accRole"
                  value={role}
                  onChange={(e) => setRole(e.target.value as AccountRole)}
                >
                  {ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <div className="sub" style={{ marginTop: 4 }}>
                  {ROLES.find((r) => r.value === role)?.desc}
                </div>
              </div>

              <div>
                <label htmlFor="accPass">Password</label>
                <input
                  id="accPass"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  placeholder="Minimal 8 karakter"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="accPass2">Konfirmasi Password</label>
                <input
                  id="accPass2"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  placeholder="Ulangi password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={showPassword}
                  onChange={(e) => setShowPassword(e.target.checked)}
                />
                <span className="sub" style={{ margin: 0 }}>Tampilkan password</span>
              </label>

              {feedback && (
                <div
                  className="sub"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    color: feedback.type === 'ok' ? '#6ee7b7' : '#fca5a5',
                    background:
                      feedback.type === 'ok'
                        ? 'rgba(52, 211, 153, 0.12)'
                        : 'rgba(248, 113, 113, 0.12)',
                    border: `1px solid ${
                      feedback.type === 'ok'
                        ? 'rgba(52, 211, 153, 0.3)'
                        : 'rgba(248, 113, 113, 0.3)'
                    }`,
                  }}
                >
                  {feedback.text}
                </div>
              )}

              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
                <button type="submit" className="btn" disabled={submitting}>
                  {submitting ? 'Menyimpan…' : 'Simpan Akun'}
                </button>
              </div>
            </form>
          </div>

          <div className="card pad" style={{ flex: '1 1 320px' }}>
            <b style={{ fontSize: 15 }}>Daftar Akun ({accounts.length})</b>
            <div className="sub" style={{ marginBottom: 12 }}>
              Semua akun terdaftar di server (password tidak pernah ditampilkan).
            </div>

            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Username</th>
                    <th>Role</th>
                    <th>Dibuat</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.length === 0 ? (
                    <tr>
                      <td colSpan={3} style={{ color: 'var(--mut)' }}>
                        Belum ada akun.
                      </td>
                    </tr>
                  ) : (
                    accounts.map((acc) => (
                      <tr key={acc.id}>
                        <td>
                          <b>{acc.username}</b>
                          {acc.namaLengkap ? (
                            <div className="sub" style={{ margin: 0 }}>
                              {acc.namaLengkap}
                            </div>
                          ) : null}
                        </td>
                        <td>{acc.role.toUpperCase()}</td>
                        <td className="sub" style={{ whiteSpace: 'nowrap' }}>
                          {formatCreatedAt(acc.createdAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {isDev && (
        <AccountEmployeeMappingPanel
          active={active}
          isDev={isDev}
          accountsVersion={accounts.length}
        />
      )}
      <ConfirmDialog
        state={confirmState}
        busy={submitting}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}