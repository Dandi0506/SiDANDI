// Halaman Profil Pengguna: lihat informasi akun, edit nama lengkap / password, JIT Admin sementara, 2FA, dan logout.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { getApiBase } from '../apiBase'
import { IconLogout } from '../components/ActionIcons'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import type { AuthSession } from '../components/LoginPage'
import {
  JIT_PRESET_MINUTES,
  formatMinutesId,
  type CompanyMembership,
} from '../companyContext'
import type { NewActivityLogInput } from '../App'

interface Props {
  active: boolean
  session?: AuthSession | null
  memberships?: CompanyMembership[]
  activeCompanyId?: string
  onRefreshCompanyContext?: () => void
  onLogout?: () => void
  onProfileUpdated?: (namaLengkap: string) => void
  onTwoFaSetupStateChange?: (requiresSetup: boolean) => void
  onLogActivity?: (entry: NewActivityLogInput) => void
}

interface ElevationItem {
  id: string
  username: string
  namaLengkap: string
  companyId: string
  companyCode: string
  companyName: string
  requestedMinutes: number
  approvedMinutes: number | null
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'revoked'
  isActiveNow: boolean
  elevatedUntil: string | null
  decidedBy: string | null
  createdAt: string
  resolvedAt: string | null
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

function formatTimeHm(raw?: string | null): string {
  if (!raw) return '-'
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

export default function ProfilPage({
  active,
  session,
  memberships = [],
  activeCompanyId,
  onRefreshCompanyContext,
  onLogout,
  onProfileUpdated,
  onTwoFaSetupStateChange,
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

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const attr = document.documentElement.dataset.theme
      if (attr === 'light' || attr === 'dark') return attr
      const saved = localStorage.getItem('sidandi_theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // Abaikan
    }
    return 'light'
  })

  const handleSelectTheme = (next: 'light' | 'dark') => {
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('sidandi_theme', next)
    } catch {
      // Abaikan
    }
    window.dispatchEvent(new CustomEvent('sidandi:theme-changed', { detail: next }))
  }

  useEffect(() => {
    const onThemeChanged = (ev: Event) => {
      const next = (ev as CustomEvent<'light' | 'dark'>).detail
      if (next === 'light' || next === 'dark') {
        setTheme(next)
      }
    }
    window.addEventListener('sidandi:theme-changed', onThemeChanged)
    return () => window.removeEventListener('sidandi:theme-changed', onThemeChanged)
  }, [])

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

  // State Akses Admin Sementara (JIT Elevation)
  const eligibleCompanies = useMemo(
    () => memberships.filter((m) => m.baseRole === 'user'),
    [memberships]
  )
  const [jitCompanyId, setJitCompanyId] = useState('')
  const [jitMinutes, setJitMinutes] = useState<number>(60)
  const [jitReason, setJitReason] = useState('')
  const [jitBusy, setJitBusy] = useState(false)
  const [jitErr, setJitErr] = useState('')
  const [jitMsg, setJitMsg] = useState('')
  const [elevations, setElevations] = useState<ElevationItem[]>([])
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  const selectedJitCompanyId = useMemo(() => {
    if (jitCompanyId && eligibleCompanies.some((c) => c.companyId === jitCompanyId)) {
      return jitCompanyId
    }
    if (activeCompanyId && eligibleCompanies.some((c) => c.companyId === activeCompanyId)) {
      return activeCompanyId
    }
    return eligibleCompanies[0]?.companyId || ''
  }, [jitCompanyId, activeCompanyId, eligibleCompanies])

  const sessionToken = session?.token ?? ''
  const sessionRole = session?.role ?? 'user'
  const profileAbortRef = useRef<AbortController | null>(null)
  const [jitMinutesDraft, setJitMinutesDraft] = useState<string>('60')

  const loadElevations = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionToken || sessionRole === 'dev') return
      try {
        const base = getApiBase().replace(/\/+$/, '')
        const res = await fetch(`${base}/api/auth/elevations`, {
          signal,
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
        const data = await res.json().catch(() => ({}))
        if (!signal?.aborted && res.ok && Array.isArray(data.items)) {
          setElevations(data.items as ElevationItem[])
        }
      } catch {
        // Abaikan
      }
    },
    [sessionToken, sessionRole]
  )

  const handleSubmitJit = async (e: FormEvent) => {
    e.preventDefault()
    if (!session?.token || !selectedJitCompanyId) return
    const mins = Math.round(Number(jitMinutes) || 0)
    if (mins < 1 || mins > 1440) {
      setJitErr('Durasi harus antara 1 menit hingga 1440 menit (maks. 24 jam).')
      return
    }
    const cleanReason = jitReason.trim()
    if (cleanReason.length < 8) {
      setJitErr('Tuliskan alasan pengajuan yang jelas (minimal 8 karakter).')
      return
    }

    setJitBusy(true)
    setJitErr('')
    setJitMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/auth/elevations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          companyId: selectedJitCompanyId,
          requestedMinutes: mins,
          reason: cleanReason,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setJitErr(data?.error || 'Gagal mengajukan akses Admin sementara.')
        return
      }
      const targetMeta = eligibleCompanies.find((c) => c.companyId === selectedJitCompanyId)
      setJitReason('')
      setJitMsg(
        `Pengajuan Admin sementara (${formatMinutesId(mins)}) untuk ${targetMeta?.code || selectedJitCompanyId.toUpperCase()} telah dikirim ke DEV.`
      )
      onLogActivity?.({
        category: 'sistem',
        action: 'Ajukan Akses Admin Sementara',
        detail: `Mengajukan role Admin sementara selama ${formatMinutesId(mins)} pada ${targetMeta?.name || selectedJitCompanyId} — "${cleanReason}".`,
      })
      await loadElevations()
      onRefreshCompanyContext?.()
    } catch {
      setJitErr('Tidak dapat terhubung ke server.')
    } finally {
      setJitBusy(false)
    }
  }

  const loadProfile = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionToken) return
      setLoadingProfile(true)
      try {
        const base = getApiBase().replace(/\/+$/, '')
        const res = await fetch(`${base}/api/profile`, {
          signal,
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
        const data = await res.json().catch(() => ({}))
        if (signal?.aborted) return
        if (!res.ok) {
          setErrorMsg(data?.error || 'Gagal memuat data profil.')
          return
        }
        if (data?.profile) {
          setNamaLengkap(String(data.profile.namaLengkap || ''))
          setCreatedAt(data.profile.createdAt ?? null)
        }
      } catch (err) {
        if (!signal?.aborted && (err as Error)?.name !== 'AbortError') {
          setErrorMsg('Tidak dapat memuat data profil dari server.')
        }
      } finally {
        if (!signal?.aborted) setLoadingProfile(false)
      }
    },
    [sessionToken]
  )

  const load2faStatus = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionToken) return
      try {
        const base = getApiBase().replace(/\/+$/, '')
        const res = await fetch(`${base}/api/profile/2fa`, {
          signal,
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
        const data = await res.json().catch(() => ({}))
        if (!signal?.aborted && res.ok) {
          const isEnabled = Boolean(data.enabled)
          const policyVal =
            data.policy === 'off' || data.policy === 'new_device' || data.policy === 'always'
              ? data.policy
              : 'off'
          setTwoFaEnabled(isEnabled)
          setRolePolicy(policyVal)
          setTrustDays(Number(data.trustDays || 30))
          setTrustedDevices(Array.isArray(data.trustedDevices) ? data.trustedDevices : [])
          onTwoFaSetupStateChange?.(!isEnabled && policyVal !== 'off')
        }
      } catch {
        // Abaikan
      }
    },
    [sessionToken, onTwoFaSetupStateChange]
  )

  useEffect(() => {
    if (!active) return
    profileAbortRef.current?.abort()
    const ctrl = new AbortController()
    profileAbortRef.current = ctrl
    const timer = window.setTimeout(() => {
      void loadProfile(ctrl.signal)
      void load2faStatus(ctrl.signal)
      void loadElevations(ctrl.signal)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [active, loadProfile, load2faStatus, loadElevations])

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

  const executeDisable2fa = async () => {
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

  const handleDisable2fa = (e: FormEvent) => {
    e.preventDefault()
    if (!session?.token || !disablePass) return
    setConfirmState({
      title: 'Nonaktifkan Autentikasi 2FA?',
      description:
        'Autentikasi dua faktor dan seluruh perangkat terpercaya pada akun Anda akan dihapus.',
      confirmLabel: 'Ya, Nonaktifkan 2FA',
      tone: 'danger',
      onConfirm: executeDisable2fa,
    })
  }

  const executeRevokeTrustedDevices = async () => {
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
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTwoFaErr(data?.error || `Gagal mencabut perangkat terpercaya (kode ${res.status}).`)
        return
      }
      try {
        localStorage.removeItem(`sidandi_device_token_${session.username.toLowerCase()}`)
      } catch {
        // Abaikan
      }
      setTwoFaMsg('Seluruh perangkat terpercaya berhasil dicabut.')
      await load2faStatus()
    } catch {
      setTwoFaErr('Gagal mencabut perangkat terpercaya.')
    } finally {
      setTwoFaBusy(false)
    }
  }

  const handleRevokeTrustedDevices = () => {
    if (!session?.token) return
    setConfirmState({
      title: 'Cabut Semua Perangkat Terpercaya?',
      description:
        'Seluruh perangkat yang sebelumnya dipercaya akan dihapus. Login berikutnya pada perangkat tersebut akan meminta kode 6 digit 2FA kembali.',
      detail: `Jumlah perangkat terpercaya saat ini: ${trustedDevices.length} perangkat`,
      confirmLabel: 'Cabut Semua Perangkat',
      tone: 'warn',
      onConfirm: executeRevokeTrustedDevices,
    })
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
      if (newPassword.length < 8) {
        setErrorMsg('Password baru minimal 8 karakter.')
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
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ink)' }}>
              {displayTitle}
            </div>
            <div className="sub" style={{ marginTop: 2 }}>
              @{session?.username} · Role{' '}
              <b style={{ color: 'var(--ac)', textTransform: 'uppercase' }}>{session?.role}</b>
              {createdAt ? ` · Bergabung ${formatDateId(createdAt)}` : ''}
            </div>
            {memberships.length > 0 && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {memberships.map((m) => (
                  <span
                    key={m.companyId}
                    style={{
                      fontSize: 11,
                      padding: '2px 8px',
                      borderRadius: 4,
                      background: m.elevatedUntil ? 'var(--acs)' : 'var(--sf-2)',
                      border: `1px solid ${m.elevatedUntil ? 'var(--ac)' : 'var(--bd)'}`,
                      color: m.elevatedUntil ? 'var(--ac)' : 'var(--ink-2)',
                    }}
                  >
                    <b>{m.code}</b>: {m.effectiveRole.toUpperCase()}
                    {m.elevatedUntil ? ` (Sementara s/d ${formatTimeHm(m.elevatedUntil)})` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="profil-columns">
          {/* Kolom Kiri: Form Edit Profil & Ganti Password */}
          <div className="profil-col-left">
            <form onSubmit={handleSave} className="profil-section profil-form-card">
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

              <hr style={{ margin: '2px 0' }} />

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
                    placeholder="Minimal 8 karakter"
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

              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 'auto', paddingTop: 4 }}>
                <label
                  className="row"
                  style={{ gap: 8, cursor: 'pointer', flexDirection: 'row', alignItems: 'center', fontWeight: 500, margin: 0 }}
                >
                  <input
                    type="checkbox"
                    checked={showPasswords}
                    onChange={(e) => setShowPasswords(e.target.checked)}
                  />
                  <span>Tampilkan password</span>
                </label>
                <button type="submit" className="btn" disabled={saving || loadingProfile}>
                  {saving ? 'Menyimpan…' : 'Simpan Perubahan'}
                </button>
              </div>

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
            </form>
          </div>

          {/* Kolom Kanan: Tampilan, 2FA, JIT (opsional), Sesi & Logout */}
          <div className="profil-col-right">
            {/* Preferensi Tampilan (Tema Terang / Gelap) */}
            <div className="profil-section profil-theme-card">
              <div style={{ minWidth: 0 }}>
                <h2>Tampilan</h2>
                <div className="sub">
                  Pilih tema antarmuka untuk perangkat Anda.
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                <button
                  type="button"
                  className={`btn ${theme === 'light' ? 'on' : 'o'}`}
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 12.5 }}
                  onClick={() => handleSelectTheme('light')}
                  aria-pressed={theme === 'light'}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                  </svg>
                  <span>Terang</span>
                </button>
                <button
                  type="button"
                  className={`btn ${theme === 'dark' ? 'on' : 'o'}`}
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 12.5 }}
                  onClick={() => handleSelectTheme('dark')}
                  aria-pressed={theme === 'dark'}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                  <span>Gelap</span>
                </button>
              </div>
            </div>

        {/* Bagian Pengajuan Akses Admin Sementara (JIT Elevation) */}
        {session?.role !== 'dev' && eligibleCompanies.length > 0 && (
          <div className="profil-section" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h2>Akses Admin Sementara</h2>
              <div className="sub">
                Ajukan hak akses <b>Administrator</b> berbatas waktu kepada Administrator Sistem
                (durasi akhir mengikuti persetujuan dan tetap berlaku hingga masa aktif berakhir).
              </div>
            </div>

            {jitErr && (
              <div className="alert err" role="alert">
                {jitErr}
              </div>
            )}
            {jitMsg && (
              <div className="alert ok" role="status">
                {jitMsg}
              </div>
            )}

            <form
              onSubmit={handleSubmitJit}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              {eligibleCompanies.length > 1 ? (
                <label>
                  Perusahaan Tujuan
                  <select
                    value={selectedJitCompanyId}
                    onChange={(e) => setJitCompanyId(e.target.value)}
                    disabled={jitBusy}
                  >
                    {eligibleCompanies.map((c) => (
                      <option key={c.companyId} value={c.companyId}>
                        [{c.code}] {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="sub" style={{ fontSize: 12.5 }}>
                  Perusahaan: <b>[{eligibleCompanies[0]!.code}] {eligibleCompanies[0]!.name}</b>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)' }}>
                  Durasi Permintaan (Template Jam atau Custom Menit, maks. 24 jam)
                </div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {JIT_PRESET_MINUTES.map((preset) => {
                    const activePreset = jitMinutes === preset.minutes
                    return (
                      <button
                        key={preset.minutes}
                        type="button"
                        className={activePreset ? 'btn' : 'btn o'}
                        style={{ padding: '5px 11px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => {
                          setJitMinutes(preset.minutes)
                          setJitMinutesDraft(String(preset.minutes))
                        }}
                        disabled={jitBusy}
                      >
                        {preset.label}
                      </button>
                    )
                  })}
                </div>
                <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ margin: 0, width: 170 }}>
                    Custom (Menit, 1–1440)
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      step={1}
                      value={jitMinutesDraft}
                      onChange={(e) => {
                        const raw = e.target.value
                        setJitMinutesDraft(raw)
                        const parsed = Number(raw)
                        if (raw !== '' && Number.isFinite(parsed)) {
                          setJitMinutes(Math.min(1440, Math.max(1, Math.round(parsed))))
                        }
                      }}
                      onBlur={() => setJitMinutesDraft(String(jitMinutes))}
                      disabled={jitBusy}
                      required
                    />
                  </label>
                  <span className="sub" style={{ fontSize: 12.5, paddingTop: 18 }}>
                    Total durasi: <b style={{ color: 'var(--ac)' }}>{formatMinutesId(jitMinutes)}</b>
                  </span>
                </div>
              </div>

              <label>
                Alasan / Keperluan
                <textarea
                  rows={2}
                  placeholder="Mis. Perlu input data proyek baru dan unggah template dokumen untuk tender besok…"
                  value={jitReason}
                  onChange={(e) => setJitReason(e.target.value)}
                  disabled={jitBusy}
                  required
                />
              </label>

              <div>
                <button type="submit" className="btn" disabled={jitBusy || !selectedJitCompanyId}>
                  {jitBusy ? 'Mengirim Pengajuan…' : 'Ajukan Akses Admin Sementara'}
                </button>
              </div>
            </form>

            {elevations.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)' }}>
                  Riwayat Pengajuan Anda
                </div>
                {elevations.slice(0, 6).map((el) => {
                  const statusLabel = el.isActiveNow
                    ? `Aktif s/d ${formatTimeHm(el.elevatedUntil)}`
                    : el.status === 'pending'
                      ? 'Menunggu DEV'
                      : el.status === 'approved'
                        ? 'Selesai / Kedaluwarsa'
                        : el.status === 'revoked'
                          ? 'Dicabut DEV'
                          : 'Ditolak'
                  const badgeClass = el.isActiveNow
                    ? 'bd g'
                    : el.status === 'pending'
                      ? 'bd a'
                      : 'bd'
                  return (
                    <div
                      key={el.id}
                      style={{
                        padding: '10px 0',
                        borderBottom: '1px solid var(--bd)',
                        background: 'transparent',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div
                        className="row"
                        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
                      >
                        <div style={{ fontSize: 12.5 }}>
                          <b>[{el.companyCode}]</b> Diminta{' '}
                          <b>{formatMinutesId(el.requestedMinutes)}</b>
                          {el.approvedMinutes && el.approvedMinutes !== el.requestedMinutes ? (
                            <>
                              {' '}
                              → Disetujui <b style={{ color: 'var(--ac)' }}>{formatMinutesId(el.approvedMinutes)}</b>
                            </>
                          ) : el.approvedMinutes ? (
                            <> · Disetujui {formatMinutesId(el.approvedMinutes)}</>
                          ) : null}
                        </div>
                        <span className={badgeClass}>{statusLabel}</span>
                      </div>
                      <div className="sub" style={{ fontSize: 12 }}>
                        {el.reason}
                      </div>
                      <div className="sub" style={{ fontSize: 11 }}>
                        Diajukan {formatTimeHm(el.createdAt)}
                        {el.decidedBy ? ` · Diproses oleh @${el.decidedBy}` : ''}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Bagian 2FA Authenticator & Perangkat Terpercaya */}
        <div className="profil-section profil-section-grow" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2>Autentikasi Dua Faktor (2FA)</h2>
              <div className="sub">
                Kebijakan role <b>{(session?.role || '').toUpperCase()}</b>:{' '}
                <b>
                  {rolePolicy === 'always'
                    ? 'Wajib 2FA Setiap Login'
                    : rolePolicy === 'new_device'
                      ? `Wajib 2FA di Perangkat Baru (terpercaya ${trustDays} hari)`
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
                padding: '12px 0 12px 14px',
                borderLeft: '2px solid var(--ac)',
                background: 'transparent',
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
                  onClick={async () => {
                    setTwoFaErr('')
                    setTwoFaMsg('')
                    if (!navigator.clipboard?.writeText) {
                      setTwoFaErr('Salin otomatis tidak tersedia di browser ini. Salin kode rahasia secara manual.')
                      return
                    }
                    try {
                      await navigator.clipboard.writeText(setupSecret)
                      setTwoFaMsg('Kunci rahasia 2FA disalin ke clipboard.')
                    } catch {
                      setTwoFaErr('Gagal menyalin ke clipboard. Silakan salin kode rahasia secara manual.')
                    }
                  }}
                >
                  Salin Kunci
                </button>
              </div>
              {setupUri && (
                <a href={setupUri} style={{ fontSize: 12.5 }}>
                  Buka langsung di aplikasi Authenticator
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
                  style={{ gap: 8, alignItems: 'flex-end', marginTop: 4, flexWrap: 'wrap' }}
                >
                  <label style={{ flex: '1 1 220px', margin: 0 }}>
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
        <div className="profil-section profil-session-card">
          <div>
            <h2>Sesi &amp; Keamanan</h2>
            <div className="sub">
              Setiap akun hanya aktif pada <b>1 perangkat</b> dalam satu waktu dan keluar otomatis setelah{' '}
              <b>10 menit</b> tanpa aktivitas.
            </div>
          </div>
          {onLogout && (
            <button type="button" className="btn danger-solid" style={{ flexShrink: 0 }} onClick={onLogout}>
              <IconLogout size={16} />
              <span>Keluar dari SiDANDI</span>
            </button>
          )}
        </div>
          </div>
        </div>
      </div>
      <ConfirmDialog
        state={confirmState}
        busy={twoFaBusy}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}
