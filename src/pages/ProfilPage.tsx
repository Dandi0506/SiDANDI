// Halaman Profil Pengguna: lihat informasi akun, edit nama lengkap / password, dan tombol logout aksen merah.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { getApiBase } from '../apiBase'
import { IconLogout } from '../components/ActionIcons'
import type { AuthSession } from '../components/LoginPage'
import type { NewActivityLogInput } from '../App'

interface Props {
  active: boolean
  session?: AuthSession | null
  onLogout?: () => void
  onProfileUpdated?: (namaLengkap: string) => void
  onLogActivity?: (entry: NewActivityLogInput) => void
}

function formatDateId(raw?: string | null): string {
  if (!raw) return '-'
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(d)
}

export default function ProfilPage({
  active,
  session,
  onLogout,
  onProfileUpdated,
  onLogActivity,
}: Props) {
  const [namaLengkap, setNamaLengkap] = useState('')
  const [createdAt, setCreatedAt] = useState<string | null>(null)
  const [loadingProfile, setLoadingProfile] = useState(false)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPasswords, setShowPasswords] = useState(false)

  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  const loadProfile = useCallback(async () => {
    if (!session?.token) return
    setLoadingProfile(true)
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile`, {
        headers: { Authorization: `Bearer ${session.token}` },
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data?.profile) {
        setNamaLengkap(String(data.profile.namaLengkap || ''))
        setCreatedAt(data.profile.createdAt ?? null)
      }
    } catch {
      // Abaikan jika gagal memuat profil
    } finally {
      setLoadingProfile(false)
    }
  }, [session?.token])

  useEffect(() => {
    if (!active) return
    void loadProfile()
  }, [active, loadProfile])

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    if (!session?.token) return
    setErrorMsg('')
    setSuccessMsg('')

    if (newPassword || currentPassword || confirmPassword) {
      if (!currentPassword) {
        setErrorMsg('Masukkan password saat ini untuk mengganti password.')
        return
      }
      if (newPassword.length < 6) {
        setErrorMsg('Password baru minimal 6 karakter.')
        return
      }
      if (newPassword !== confirmPassword) {
        setErrorMsg('Konfirmasi password baru tidak cocok.')
        return
      }
    }

    setSaving(true)
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          namaLengkap: namaLengkap.trim(),
          ...(newPassword ? { currentPassword, newPassword } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || `Gagal memperbarui profil (HTTP ${res.status}).`)
        return
      }
      const nextName = String(data?.profile?.namaLengkap ?? namaLengkap.trim())
      setNamaLengkap(nextName)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setSuccessMsg(
        newPassword
          ? 'Profil dan password berhasil diperbarui.'
          : 'Profil berhasil diperbarui.'
      )
      onProfileUpdated?.(nextName)
      onLogActivity?.({
        category: 'sistem',
        action: 'Edit Profil Akun',
        detail: newPassword
          ? `Memperbarui nama lengkap & mengganti password akun "${session.username}".`
          : `Memperbarui nama lengkap akun "${session.username}" menjadi "${nextName || session.username}".`,
      })
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setSaving(false)
    }
  }

  const displayTitle = namaLengkap.trim() || session?.username || 'Pengguna'
  const initials = displayTitle.slice(0, 2).toUpperCase()

  return (
    <section id="profil" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Profil Akun</h1>
          <div className="sub">Kelola informasi pribadi, kata sandi, dan sesi aktif Anda.</div>
        </div>
      </div>

      <div className="profil-layout">
        {/* Ringkasan Identitas */}
        <div className="profil-hero">
          <div className="profil-avatar" aria-hidden="true">
            {initials}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)' }}>
              {displayTitle}
            </div>
            <div className="sub" style={{ marginTop: 2 }}>
              @{session?.username} · Role{' '}
              <b style={{ color: 'var(--ac)', textTransform: 'uppercase' }}>{session?.role}</b>
              {createdAt ? ` · Bergabung ${formatDateId(createdAt)}` : ''}
            </div>
          </div>
        </div>

        {/* Form Edit Profil */}
        <form onSubmit={handleSave} className="profil-section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h2>Edit Profil</h2>
            <div className="sub">
              Nama lengkap akan digunakan sebagai nama Author pada dokumen yang Anda arsipkan.
            </div>
          </div>

          <div className="grid2">
            <label>
              Username
              <input type="text" value={session?.username || ''} disabled />
            </label>
            <label>
              Role / Hak Akses
              <input type="text" value={(session?.role || '').toUpperCase()} disabled />
            </label>
          </div>

          <label>
            Nama Lengkap
            <input
              type="text"
              placeholder="Masukkan nama lengkap Anda"
              value={namaLengkap}
              onChange={(e) => setNamaLengkap(e.target.value)}
              disabled={loadingProfile || saving}
            />
          </label>

          <hr style={{ margin: '4px 0' }} />

          <div>
            <h3>Ganti Password (Opsional)</h3>
            <div className="sub">Biarkan kosong jika tidak ingin mengganti password.</div>
          </div>

          <label>
            Password Saat Ini
            <input
              type={showPasswords ? 'text' : 'password'}
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={saving}
            />
          </label>

          <div className="grid2">
            <label>
              Password Baru
              <input
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Minimal 6 karakter"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={saving}
              />
            </label>
            <label>
              Konfirmasi Password Baru
              <input
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={saving}
              />
            </label>
          </div>

          <label
            className="row"
            style={{ gap: 8, cursor: 'pointer', flexDirection: 'row', alignItems: 'center', fontWeight: 500 }}
          >
            <input
              type="checkbox"
              checked={showPasswords}
              onChange={(e) => setShowPasswords(e.target.checked)}
            />
            <span>Tampilkan password</span>
          </label>

          {errorMsg && (
            <div className="alert err" role="alert">
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="alert ok" role="status">
              {successMsg}
            </div>
          )}

          <div className="row" style={{ justifyContent: 'flex-start', gap: 10 }}>
            <button type="submit" className="btn" disabled={saving || loadingProfile}>
              {saving ? 'Menyimpan…' : 'Simpan Perubahan'}
            </button>
          </div>
        </form>

        {/* Zona Sesi & Logout Aksen Merah */}
        <div className="profil-section">
          <h2>Sesi &amp; Keamanan</h2>
          <div className="sub" style={{ marginBottom: 14 }}>
            Setiap akun hanya dapat aktif pada <b>1 perangkat</b> dalam satu waktu (login baru di
            perangkat lain akan otomatis mengeluarkan sesi lama), dan akan keluar otomatis setelah{' '}
            <b>10 menit</b> tanpa aktivitas.
          </div>
          {onLogout && (
            <button type="button" className="btn danger-solid" onClick={onLogout}>
              <IconLogout size={16} />
              <span>Keluar dari SiDANDI</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
