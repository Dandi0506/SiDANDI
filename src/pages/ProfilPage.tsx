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

  // State 2FA TOTP & Perangkat Terpercaya
  const [twoFaEnabled, setTwoFaEnabled] = useState(false)
  const [rolePolicy, setRolePolicy] = useState<'off' | 'new_device' | 'always'>('off')
  const [trustDays, setTrustDays] = useState(30)
  const [trustedDevices, setTrustedDevices] = useState<
    Array<{ id: string; deviceLabel: string; expiresAt: string; lastUsedAt: string }>
  >([])
  const [setupSecret, setSetupSecret] = useState('')
  const [setupUri, setSetupUri] = useState('')
  const [verifyCode, setVerifyCode] = useState('')
  const [disablePass, setDisablePass] = useState('')
  const [showDisableBox, setShowDisableBox] = useState(false)
  const [twoFaMsg, setTwoFaMsg] = useState('')
  const [twoFaErr, setTwoFaErr] = useState('')
  const [twoFaBusy, setTwoFaBusy] = useState(false)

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

  const load2faStatus = useCallback(async () => {
    if (!session?.token) return
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile/2fa`, {
        headers: { Authorization: `Bearer ${session.token}` },
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setTwoFaEnabled(Boolean(data.enabled))
        if (data.policy === 'off' || data.policy === 'new_device' || data.policy === 'always') {
          setRolePolicy(data.policy)
        }
        setTrustDays(Number(data.trustDays || 30))
        setTrustedDevices(Array.isArray(data.trustedDevices) ? data.trustedDevices : [])
      }
    } catch {
      // Abaikan
    }
  }, [session?.token])

  useEffect(() => {
    if (!active) return
    void loadProfile()
    void load2faStatus()
  }, [active, loadProfile, load2faStatus])

  const handleStart2faSetup = async () => {
    if (!session?.token) return
    setTwoFaBusy(true)
    setTwoFaErr('')
    setTwoFaMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile/2fa/setup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTwoFaErr(data?.error || 'Gagal menyiapkan 2FA.')
        return
      }
      setSetupSecret(String(data.secret || ''))
      setSetupUri(String(data.otpauthUri || ''))
      setVerifyCode('')
    } catch {
      setTwoFaErr('Tidak dapat terhubung ke server.')
    } finally {
      setTwoFaBusy(false)
    }
  }

  const handleVerify2faSetup = async (e: FormEvent) => {
    e.preventDefault()
    if (!session?.token || !/^\d{6}$/.test(verifyCode.trim())) {
      setTwoFaErr('Masukkan 6 digit kode dari aplikasi Authenticator.')
      return
    }
    setTwoFaBusy(true)
    setTwoFaErr('')
    setTwoFaMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile/2fa/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ code: verifyCode.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTwoFaErr(data?.error || 'Verifikasi kode 2FA gagal.')
        return
      }
      setSetupSecret('')
      setSetupUri('')
      setVerifyCode('')
      setTwoFaMsg('2FA berhasil diaktifkan pada akun Anda.')
      onLogActivity?.({
        category: 'sistem',
        action: 'Aktifkan 2FA (TOTP)',
        detail: `Mengaktifkan autentikasi dua faktor pada akun "${session.username}".`,
      })
      await load2faStatus()
    } catch {
      setTwoFaErr('Tidak dapat terhubung ke server.')
    } finally {
      setTwoFaBusy(false)
    }
  }

  const handleDisable2fa = async (e: FormEvent) => {
    e.preventDefault()
    if (!session?.token || !disablePass) return
    setTwoFaBusy(true)
    setTwoFaErr('')
    setTwoFaMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile/2fa/disable`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ currentPassword: disablePass }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTwoFaErr(data?.error || 'Gagal menonaktifkan 2FA.')
        return
      }
      setShowDisableBox(false)
      setDisablePass('')
      setTwoFaMsg('2FA berhasil dinonaktifkan dan perangkat terpercaya telah dicabut.')
      onLogActivity?.({
        category: 'sistem',
        action: 'Nonaktifkan 2FA (TOTP)',
        detail: `Menonaktifkan 2FA pada akun "${session.username}".`,
      })
      await load2faStatus()
    } catch {
      setTwoFaErr('Tidak dapat terhubung ke server.')
    } finally {
      setTwoFaBusy(false)
    }
  }

  const handleRevokeTrustedDevices = async () => {
    if (!session?.token) return
    setTwoFaBusy(true)
    setTwoFaErr('')
    setTwoFaMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/profile/trusted-devices`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.token}` },
      })
      if (res.ok) {
        try {
          localStorage.removeItem(`sidandi_device_token_${session.username.toLowerCase()}`)
        } catch {
          // Abaikan
        }
        setTwoFaMsg('Seluruh perangkat terpercaya berhasil dicabut.')
        await load2faStatus()
      }
    } catch {
      setTwoFaErr('Gagal mencabut perangkat terpercaya.')
    } finally {
      setTwoFaBusy(false)
    }
  }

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

        {/* Bagian 2FA Authenticator & Perangkat Terpercaya */}
        <div className="profil-section" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2>Autentikasi Dua Faktor (2FA)</h2>
              <div className="sub">
                Kebijakan role <b>{(session?.role || '').toUpperCase()}</b>:{' '}
                <b>
                  {rolePolicy === 'always'
                    ? 'Wajib 2FA Setiap Login'
                    : rolePolicy === 'new_device'
                      ? `Wajib 2FA di Device Asing (terpercaya ${trustDays} hari)`
                      : 'Opsional / Nonaktif'}
                </b>
              </div>
            </div>
            <span className={`bd ${twoFaEnabled ? 'g' : 'a'}`}>
              {twoFaEnabled ? '2FA Aktif' : 'Belum Aktif'}
            </span>
          </div>

          {twoFaErr && (
            <div className="alert err" role="alert">
              {twoFaErr}
            </div>
          )}
          {twoFaMsg && (
            <div className="alert ok" role="status">
              {twoFaMsg}
            </div>
          )}

          {!twoFaEnabled && !setupSecret && (
            <div>
              <button
                type="button"
                className="btn"
                onClick={handleStart2faSetup}
                disabled={twoFaBusy}
              >
                {twoFaBusy ? 'Menyiapkan…' : 'Aktifkan 2FA (Authenticator)'}
              </button>
            </div>
          )}

          {setupSecret && (
            <form
              onSubmit={handleVerify2faSetup}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                padding: 14,
                borderRadius: 8,
                background: 'var(--sf-elev)',
                border: '1px solid var(--bd-strong)',
              }}
            >
              <div style={{ fontSize: 13, lineHeight: 1.55 }}>
                1. Buka <b>Google Authenticator</b> atau <b>Microsoft Authenticator</b> di HP Anda.
                <br />
                2. Pilih <b>Tambah Akun → Masukkan Kunci Penyiapan (Setup Key)</b> lalu masukkan kode
                rahasia di bawah:
              </div>
              <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                <code
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: 6,
                    background: 'var(--bg)',
                    border: '1px solid var(--bd)',
                    fontSize: 13.5,
                    letterSpacing: '0.12em',
                    wordBreak: 'break-all',
                    color: 'var(--ac)',
                  }}
                >
                  {setupSecret}
                </code>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => {
                    void navigator.clipboard?.writeText(setupSecret)
                    setTwoFaMsg('Kunci rahasia 2FA disalin ke clipboard.')
                  }}
                >
                  Salin Kunci
                </button>
              </div>
              {setupUri && (
                <a href={setupUri} style={{ fontSize: 12.5 }}>
                  Atau buka langsung di aplikasi Authenticator (otpauth://)
                </a>
              )}
              <label>
                3. Masukkan 6 Digit Kode Verifikasi dari Authenticator
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  style={{ maxWidth: 180, letterSpacing: '0.24em', fontWeight: 700 }}
                  required
                />
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button type="submit" className="btn" disabled={twoFaBusy}>
                  {twoFaBusy ? 'Memverifikasi…' : 'Konfirmasi & Aktifkan 2FA'}
                </button>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => {
                    setSetupSecret('')
                    setSetupUri('')
                  }}
                >
                  Batal
                </button>
              </div>
            </form>
          )}

          {twoFaEnabled && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sub">
                Perangkat terpercaya aktif: <b>{trustedDevices.length} perangkat</b>
                {trustedDevices.length > 0
                  ? ` (${trustedDevices.map((d) => d.deviceLabel).join(', ')})`
                  : ''}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {trustedDevices.length > 0 && (
                  <button
                    type="button"
                    className="btn o"
                    onClick={handleRevokeTrustedDevices}
                    disabled={twoFaBusy}
                  >
                    Cabut Semua Perangkat Terpercaya
                  </button>
                )}
                <button
                  type="button"
                  className="btn o"
                  onClick={() => setShowDisableBox((v) => !v)}
                  disabled={twoFaBusy}
                >
                  {showDisableBox ? 'Batal Nonaktifkan' : 'Nonaktifkan 2FA'}
                </button>
              </div>
              {showDisableBox && (
                <form
                  onSubmit={handleDisable2fa}
                  className="row"
                  style={{ gap: 8, alignItems: 'flex-end', marginTop: 4 }}
                >
                  <label style={{ flex: 1, margin: 0 }}>
                    Konfirmasi Password Saat Ini
                    <input
                      type="password"
                      value={disablePass}
                      onChange={(e) => setDisablePass(e.target.value)}
                      required
                    />
                  </label>
                  <button type="submit" className="btn danger-solid" disabled={twoFaBusy}>
                    Matikan 2FA
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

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
