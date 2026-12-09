// Halaman Pengaturan Keamanan Autentikasi, Persetujuan Admin Sementara (JIT), & Matriks Akses Perusahaan (khusus role DEV).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getApiBase } from '../apiBase'
import { IconRefresh } from '../components/ActionIcons'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { TableSkeletonRows } from '../components/ui/TableSkeletonRows'
import type { AuthSession, UserRole } from '../components/LoginPage'
import { JIT_PRESET_MINUTES, formatMinutesId, type CompanyMembership } from '../companyContext'
import type { NewActivityLogInput } from '../App'

interface Props {
  active: boolean
  session?: AuthSession | null
  memberships?: CompanyMembership[]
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

interface ElevationRow {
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

interface CompanyInfo {
  id: string
  code: string
  name: string
}

interface AccountCompanyAccessRow {
  username: string
  namaLengkap: string
  globalRole: UserRole
  companyRoles: Record<string, string>
}

function formatDateTimeShort(raw?: string | null): string {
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

const ROLE_LABELS: Record<UserRole, { name: string; desc: string }> = {
  dev: { name: 'Developer', desc: 'Akses penuh sistem, manajemen akun, dan kebijakan keamanan' },
  admin: { name: 'Administrator', desc: 'Kelola data pegawai, proyek, template, & pantau pengguna aktif' },
  user: { name: 'Operator', desc: 'Pembuatan dokumen, arsip, & operasional harian' },
}

export default function KeamananAuthPage({ active, session, memberships = [], onLogActivity }: Props) {
  const isDev = session?.role === 'dev'
  const sessionToken = session?.token ?? ''
  const [policies, setPolicies] = useState<RolePolicyRow[]>([
    { role: 'dev', totpPolicy: 'new_device', trustDays: 30 },
    { role: 'admin', totpPolicy: 'new_device', trustDays: 30 },
    { role: 'user', totpPolicy: 'off', trustDays: 30 },
  ])
  const [users, setUsers] = useState<User2faStatusRow[]>([])
  const [elevations, setElevations] = useState<ElevationRow[]>([])
  const [overrideMinutesById, setOverrideMinutesById] = useState<Record<string, number>>({})
  const [overrideDraftById, setOverrideDraftById] = useState<Record<string, string>>({})
  const [trustDaysDraftByRole, setTrustDaysDraftByRole] = useState<Record<string, string>>({})
  const [busyElevationId, setBusyElevationId] = useState<string>('')

  const [companies, setCompanies] = useState<CompanyInfo[]>(() =>
    memberships.length > 0
      ? memberships.map((m) => ({ id: m.companyId, code: m.code, name: m.name }))
      : [
          { id: 'nkp', code: 'NKP', name: 'PT Nusa Karya Pembangunan' },
          { id: 'phl', code: 'PHL', name: 'PT Putra Hegar Lugina' },
        ]
  )
  const [companyAccounts, setCompanyAccounts] = useState<AccountCompanyAccessRow[]>([])
  const [dirtyAccessUsers, setDirtyAccessUsers] = useState<Record<string, boolean>>({})
  const [savingAccessUser, setSavingAccessUser] = useState<string>('')

  const [loading, setLoading] = useState(false)
  const [savingRole, setSavingRole] = useState<string>('')
  const [resettingUser, setResettingUser] = useState<string>('')
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const loadAbortRef = useRef<AbortController | null>(null)

  const pendingElevationCount = useMemo(
    () => elevations.filter((e) => e.status === 'pending').length,
    [elevations]
  )

  const loadData = useCallback(async () => {
    if (!sessionToken || !isDev) return
    loadAbortRef.current?.abort()
    const ctrl = new AbortController()
    loadAbortRef.current = ctrl
    setLoading(true)
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const headers = { Authorization: `Bearer ${sessionToken}` }
      const [polRes, elRes, accRes] = await Promise.all([
        fetch(`${base}/api/auth/policies`, { headers, signal: ctrl.signal }),
        fetch(`${base}/api/auth/elevations`, { headers, signal: ctrl.signal }),
        fetch(`${base}/api/auth/company-access`, { headers, signal: ctrl.signal }),
      ])
      if (ctrl.signal.aborted) return

      const errors: string[] = []
      const polData = await polRes.json().catch(() => ({}))
      if (!polRes.ok) {
        errors.push(polData?.error || `Gagal memuat kebijakan autentikasi (HTTP ${polRes.status}).`)
      } else {
        if (Array.isArray(polData.policies) && polData.policies.length > 0) {
          const order: UserRole[] = ['dev', 'admin', 'user']
          const map = new Map<UserRole, RolePolicyRow>()
          for (const p of polData.policies as RolePolicyRow[]) {
            map.set(p.role, p)
          }
          const normalizedPolicies: RolePolicyRow[] = order.map(
            (r): RolePolicyRow =>
              map.get(r) ?? {
                role: r,
                totpPolicy: (r === 'user' ? 'off' : 'new_device') as TotpPolicy,
                trustDays: 30,
              }
          )
          setPolicies(normalizedPolicies)
          setTrustDaysDraftByRole(
            Object.fromEntries(normalizedPolicies.map((p) => [p.role, String(p.trustDays)]))
          )
        }
        setUsers(Array.isArray(polData.users) ? (polData.users as User2faStatusRow[]) : [])
      }

      const elData = await elRes.json().catch(() => ({}))
      if (!elRes.ok) {
        errors.push(elData?.error || `Gagal memuat daftar Admin Sementara (HTTP ${elRes.status}).`)
      } else {
        const list = Array.isArray(elData.items) ? (elData.items as ElevationRow[]) : []
        setElevations(list)
        setOverrideMinutesById((prev) => {
          const next = { ...prev }
          for (const item of list) {
            if (item.status === 'pending' && next[item.id] === undefined) {
              next[item.id] = item.requestedMinutes
            }
          }
          return next
        })
      }

      const accData = await accRes.json().catch(() => ({}))
      if (!accRes.ok) {
        errors.push(accData?.error || `Gagal memuat akses perusahaan akun (HTTP ${accRes.status}).`)
      } else {
        if (Array.isArray(accData.companies) && accData.companies.length > 0) {
          setCompanies(accData.companies as CompanyInfo[])
        }
        setCompanyAccounts(
          Array.isArray(accData.accounts) ? (accData.accounts as AccountCompanyAccessRow[]) : []
        )
        setDirtyAccessUsers({})
      }

      if (errors.length > 0) {
        setErrorMsg(errors.join(' · '))
      }
    } catch (err) {
      if (!ctrl.signal.aborted && (err as Error)?.name !== 'AbortError') {
        setErrorMsg('Tidak dapat terhubung ke server.')
      }
    } finally {
      if (!ctrl.signal.aborted) {
        setLoading(false)
      }
    }
  }, [sessionToken, isDev])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void loadData()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      loadAbortRef.current?.abort()
    }
  }, [active, loadData])

  const executeDecideElevation = async (
    el: ElevationRow,
    action: 'approve' | 'reject' | 'revoke'
  ) => {
    if (!session?.token) return
    const chosenMinutes = Math.min(
      1440,
      Math.max(1, Math.round(Number(overrideMinutesById[el.id] ?? el.requestedMinutes) || 60))
    )
    setBusyElevationId(el.id)
    setStatusMsg('')
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/auth/elevations/${encodeURIComponent(el.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          action,
          ...(action === 'approve' ? { approvedMinutes: chosenMinutes } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || 'Gagal memproses permintaan akses Admin sementara.')
        return
      }
      const actionText =
        action === 'approve'
          ? `Disetujui (${formatMinutesId(chosenMinutes)})`
          : action === 'revoke'
            ? 'Dicabut'
            : 'Ditolak'
      setStatusMsg(
        `Akses Admin sementara untuk ${el.namaLengkap} (@${el.username}) di ${el.companyCode}: ${actionText}.`
      )
      onLogActivity?.({
        category: 'sistem',
        action:
          action === 'approve'
            ? 'Setujui Admin Sementara (JIT)'
            : action === 'revoke'
              ? 'Cabut Admin Sementara (JIT)'
              : 'Tolak Admin Sementara (JIT)',
        detail: `${actionText} untuk @${el.username} pada ${el.companyName}.`,
      })
      await loadData()
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setBusyElevationId('')
    }
  }

  const handleDecideElevation = (
    el: ElevationRow,
    action: 'approve' | 'reject' | 'revoke'
  ) => {
    if (!session?.token) return
    if (action === 'revoke') {
      setConfirmState({
        title: 'Cabut Akses Admin Sementara?',
        description:
          'Hak akses Admin sementara pengguna ini akan langsung dihentikan sekarang juga dan kembali ke role dasar.',
        detail: `${el.namaLengkap} (@${el.username}) · Perusahaan: ${el.companyCode}`,
        confirmLabel: 'Cabut Sekarang',
        tone: 'danger',
        onConfirm: () => executeDecideElevation(el, 'revoke'),
      })
      return
    }
    if (action === 'reject') {
      setConfirmState({
        title: 'Tolak Pengajuan Admin Sementara?',
        description: 'Pengguna tidak akan memperoleh akses Admin sementara untuk pengajuan ini.',
        detail: `${el.namaLengkap} (@${el.username}) · ${el.companyCode} · Diminta ${formatMinutesId(el.requestedMinutes)}`,
        confirmLabel: 'Tolak Pengajuan',
        tone: 'danger',
        onConfirm: () => executeDecideElevation(el, 'reject'),
      })
      return
    }
    void executeDecideElevation(el, 'approve')
  }

  const updateLocalCompanyRole = (username: string, companyId: string, nextRole: string) => {
    setDirtyAccessUsers((prev) => ({ ...prev, [username]: true }))
    setCompanyAccounts((prev) =>
      prev.map((acc) => {
        if (acc.username !== username) return acc
        const nextRoles = { ...acc.companyRoles }
        if (!nextRole) {
          delete nextRoles[companyId]
        } else {
          nextRoles[companyId] = nextRole
        }
        return { ...acc, companyRoles: nextRoles }
      })
    )
  }

  const executeSaveCompanyAccess = async (acc: AccountCompanyAccessRow) => {
    if (!sessionToken) return
    setSavingAccessUser(acc.username)
    setStatusMsg('')
    setErrorMsg('')
    try {
      const base = getApiBase().replace(/\/+$/, '')
      const res = await fetch(`${base}/api/auth/company-access`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          username: acc.username,
          companyRoles: acc.companyRoles,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMsg(data?.error || 'Gagal menyimpan akses perusahaan akun.')
        return
      }
      const summary = Object.entries(acc.companyRoles)
        .map(([cid, r]) => `${cid.toUpperCase()}=${String(r).toUpperCase()}`)
        .join(', ')
      setDirtyAccessUsers((prev) => {
        const next = { ...prev }
        delete next[acc.username]
        return next
      })
      setStatusMsg(`Akses perusahaan akun "${acc.username}" diperbarui (${summary}).`)
      onLogActivity?.({
        category: 'sistem',
        action: 'Ubah Akses Perusahaan Akun',
        detail: `Mengatur akses perusahaan @${acc.username}: ${summary}.`,
      })
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server.')
    } finally {
      setSavingAccessUser('')
    }
  }

  const handleSaveCompanyAccess = (acc: AccountCompanyAccessRow) => {
    if (!session?.token) return
    const activeEntries = Object.entries(acc.companyRoles).filter(([, r]) => Boolean(r))
    if (activeEntries.length === 0) {
      setErrorMsg(`Akun "@${acc.username}" minimal harus memiliki akses ke 1 perusahaan (NKP atau PHL).`)
      return
    }
    const summary = activeEntries
      .map(([cid, r]) => `${cid.toUpperCase()}=${String(r).toUpperCase()}`)
      .join(', ')
    const hasDev = activeEntries.some(([, r]) => r === 'dev')
    const missingAnyCompany = activeEntries.length < companies.length

    if (hasDev || missingAnyCompany) {
      setConfirmState({
        title: 'Simpan Perubahan Akses Perusahaan?',
        description: hasDev
          ? `Anda memberikan role DEV (akses penuh) pada akun "@${acc.username}". Pastikan perubahan ini sudah sesuai.`
          : `Akun "@${acc.username}" hanya akan memiliki akses ke ${activeEntries.length} dari ${companies.length} perusahaan.`,
        detail: `Ringkasan akses baru: ${summary}`,
        confirmLabel: 'Simpan Akses',
        tone: 'warn',
        onConfirm: () => executeSaveCompanyAccess(acc),
      })
      return
    }
    void executeSaveCompanyAccess(acc)
  }

  const updateLocalPolicy = (role: UserRole, patch: Partial<RolePolicyRow>) => {
    setPolicies((prev) => prev.map((p) => (p.role === role ? { ...p, ...patch } : p)))
  }

  const executeSavePolicy = async (row: RolePolicyRow) => {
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
        `Kebijakan autentikasi peran ${row.role.toUpperCase()} berhasil diperbarui (${
          row.totpPolicy === 'always'
            ? 'Wajib 2FA Setiap Login'
            : row.totpPolicy === 'new_device'
              ? `2FA di Perangkat Baru · ${row.trustDays} hari`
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

  const handleSavePolicy = (row: RolePolicyRow) => {
    if (!session?.token) return
    if (row.totpPolicy === 'off' && (row.role === 'dev' || row.role === 'admin')) {
      setConfirmState({
        title: `Nonaktifkan 2FA untuk Role ${row.role.toUpperCase()}?`,
        description:
          'Menonaktifkan 2FA pada role berhak akses tinggi akan menurunkan tingkat keamanan login (hanya memakai password).',
        detail: `Role: ${row.role.toUpperCase()} · Kebijakan baru: Nonaktif (Password saja)`,
        confirmLabel: 'Ya, Nonaktifkan 2FA',
        tone: 'warn',
        onConfirm: () => executeSavePolicy(row),
      })
      return
    }
    void executeSavePolicy(row)
  }

  const executeResetUser2fa = async (username: string) => {
    if (!session?.token) return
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

  const handleResetUser2fa = (username: string) => {
    if (!session?.token) return
    setConfirmState({
      title: `Reset 2FA Akun "@${username}"?`,
      description:
        'Konfigurasi Authenticator dan seluruh perangkat terpercaya akun ini akan dicabut. Pengguna perlu mengaktifkan ulang 2FA di halaman Profil.',
      detail: `Target akun: @${username}`,
      confirmLabel: 'Reset 2FA',
      tone: 'danger',
      onConfirm: () => executeResetUser2fa(username),
    })
  }

  return (
    <section id="keamanan-auth" className={active ? 'on' : undefined}>
      {!isDev ? (
        <div className="card pad">
          <b>Akses Terbatas</b>
          <div className="sub" style={{ marginTop: 4 }}>
            Halaman pengaturan keamanan autentikasi hanya tersedia untuk pengguna dengan peran{' '}
            <b>Developer</b>.
          </div>
        </div>
      ) : (
        <>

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

      {/* Tahap 2: Permintaan Akses Admin Sementara (JIT Elevation) */}
      <div className="card pad">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <h2>
              Permintaan Akses Admin Sementara (JIT)
              {pendingElevationCount > 0 ? ` — ${pendingElevationCount} Menunggu` : ''}
            </h2>
            <div className="sub">
              DEV dapat menyesuaikan durasi akhir sebelum menyetujui (preset 1, 2, 6, 12, 24 jam
              atau custom 1–1440 menit), maupun mencabut sesi yang sedang aktif.
            </div>
          </div>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            {pendingElevationCount > 0 && (
              <span className="bd a">{pendingElevationCount} Menunggu Persetujuan</span>
            )}
            <button
              type="button"
              className="btn o icon"
              onClick={() => void loadData()}
              disabled={loading}
              data-tip="Muat Ulang Kebijakan"
              title="Muat ulang kebijakan autentikasi"
              aria-label="Muat ulang kebijakan autentikasi"
            >
              <IconRefresh />
            </button>
          </div>
        </div>

        {elevations.length === 0 ? (
          loading ? (
            <div role="status" aria-label="Memuat daftar permintaan" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 0' }}>
              {[0, 1, 2].map((i) => (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 0', borderBottom: '1px solid var(--bd)' }}>
                  <span className="skel-shimmer" style={{ display: 'block', width: '45%', height: 13, borderRadius: 5 }} />
                  <span className="skel-shimmer" style={{ display: 'block', width: '68%', height: 10, borderRadius: 4 }} />
                </div>
              ))}
            </div>
          ) : (
            <div className="sub" style={{ padding: '12px 0' }}>
              Belum ada pengajuan akses Admin sementara.
            </div>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {elevations.slice(0, 20).map((el) => {
              const isBusy = busyElevationId === el.id
              const overrideVal = overrideMinutesById[el.id] ?? el.requestedMinutes
              const statusLabel = el.isActiveNow
                ? `Aktif s/d ${formatDateTimeShort(el.elevatedUntil)}`
                : el.status === 'pending'
                  ? 'Menunggu DEV'
                  : el.status === 'approved'
                    ? 'Kedaluwarsa'
                    : el.status === 'revoked'
                      ? 'Dicabut'
                      : 'Ditolak'
              const badgeCls = el.isActiveNow
                ? 'bd g'
                : el.status === 'pending'
                  ? 'bd a'
                  : 'bd s'

              return (
                <div
                  key={el.id}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: `1px solid ${el.status === 'pending' ? 'var(--ac)' : 'var(--bd)'}`,
                    background: el.status === 'pending' ? 'var(--acs)' : 'var(--sf-2)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    className="row"
                    style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}
                  >
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {el.namaLengkap}{' '}
                        <span className="sub" style={{ fontWeight: 400 }}>
                          (@{el.username})
                        </span>{' '}
                        · <span className="bd b">{el.companyCode}</span>
                      </div>
                      <div className="sub" style={{ fontSize: 12, marginTop: 2 }}>
                        Diminta: <b>{formatMinutesId(el.requestedMinutes)}</b>
                        {el.approvedMinutes ? (
                          <>
                            {' '}
                            · Disetujui: <b style={{ color: 'var(--ac)' }}>{formatMinutesId(el.approvedMinutes)}</b>
                          </>
                        ) : null}
                        {' · '}
                        {formatDateTimeShort(el.createdAt)}
                      </div>
                      <div style={{ fontSize: 12.5, marginTop: 4 }}>Alasan: {el.reason}</div>
                    </div>
                    <span className={badgeCls}>{statusLabel}</span>
                  </div>

                  {el.status === 'pending' && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        paddingTop: 8,
                        borderTop: '1px solid var(--bd)',
                      }}
                    >
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="sub" style={{ fontSize: 12 }}>
                          Durasi Disetujui:
                        </span>
                        {JIT_PRESET_MINUTES.map((p) => (
                          <button
                            key={p.minutes}
                            type="button"
                            className={overrideVal === p.minutes ? 'btn' : 'btn o'}
                            style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                            disabled={isBusy}
                            onClick={() =>
                              setOverrideMinutesById((prev) => ({ ...prev, [el.id]: p.minutes }))
                            }
                          >
                            {p.label}
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={1440}
                          value={overrideDraftById[el.id] ?? String(overrideVal)}
                          onChange={(e) => {
                            const raw = e.target.value
                            setOverrideDraftById((prev) => ({ ...prev, [el.id]: raw }))
                            const parsed = Number(raw)
                            if (raw !== '' && Number.isFinite(parsed)) {
                              const clamped = Math.min(1440, Math.max(1, Math.round(parsed)))
                              setOverrideMinutesById((prev) => ({ ...prev, [el.id]: clamped }))
                            }
                          }}
                          onBlur={() => {
                            setOverrideDraftById((prev) => ({ ...prev, [el.id]: String(overrideVal) }))
                          }}
                          style={{ width: 84, padding: '4px 8px', fontSize: 12 }}
                          aria-label={`Durasi menit untuk ${el.username}`}
                          disabled={isBusy}
                        />
                        <span className="sub" style={{ fontSize: 12 }}>
                          menit ({formatMinutesId(overrideVal)})
                        </span>
                      </div>

                      <div className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '5px 12px', fontSize: 12, minHeight: 'auto' }}
                          disabled={isBusy}
                          onClick={() => handleDecideElevation(el, 'approve')}
                        >
                          {isBusy ? 'Memproses…' : `Setujui (${formatMinutesId(overrideVal)})`}
                        </button>
                        <button
                          type="button"
                          className="btn o danger"
                          style={{ padding: '5px 12px', fontSize: 12, minHeight: 'auto' }}
                          disabled={isBusy}
                          onClick={() => handleDecideElevation(el, 'reject')}
                        >
                          Tolak
                        </button>
                      </div>
                    </div>
                  )}

                  {el.isActiveNow && (
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn o danger"
                        style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                        disabled={isBusy}
                        onClick={() => handleDecideElevation(el, 'revoke')}
                      >
                        {isBusy ? 'Mencabut…' : 'Cabut Akses Sekarang'}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Tahap 1: Matriks Akses Perusahaan & Role per Akun */}
      <div className="card pad">
        <div>
          <h2>Akses Perusahaan &amp; Peran per Akun ({companyAccounts.length})</h2>
          <div className="sub">
            Setiap akun dapat memiliki peran berbeda antar perusahaan (
            {companies.map((c) => c.code).join(' & ')}) atau dibatasi hanya untuk 1 perusahaan.
          </div>
        </div>

        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Akun</th>
                {companies.map((c) => (
                  <th key={c.id}>
                    {c.code} <span className="sub" style={{ fontWeight: 400 }}>({c.name})</span>
                  </th>
                ))}
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {companyAccounts.length === 0 ? (
                loading ? (
                  <TableSkeletonRows cols={companies.length + 2} rows={4} ariaLabel="Memuat matriks akses perusahaan" />
                ) : (
                  <tr>
                    <td colSpan={companies.length + 2} className="sub" style={{ textAlign: 'center', padding: 18 }}>
                      Belum ada data akun.
                    </td>
                  </tr>
                )
              ) : (
                companyAccounts.map((acc) => (
                  <tr key={acc.username}>
                    <td>
                      <b>{acc.username}</b>
                      <div className="sub" style={{ fontSize: 11.5 }}>
                        {acc.namaLengkap || '-'} · Global {acc.globalRole.toUpperCase()}
                      </div>
                    </td>
                    {companies.map((c) => (
                      <td key={c.id} style={{ minWidth: 140 }}>
                        <select
                          value={acc.companyRoles[c.id] || ''}
                          onChange={(e) =>
                            updateLocalCompanyRole(acc.username, c.id, e.target.value)
                          }
                          disabled={savingAccessUser === acc.username}
                        >
                          <option value="">Tidak Ada Akses</option>
                          <option value="user">USER</option>
                          <option value="admin">ADMIN</option>
                          <option value="dev">DEV</option>
                        </select>
                      </td>
                    ))}
                    <td>
                      <button
                        type="button"
                        className={dirtyAccessUsers[acc.username] ? 'btn' : 'btn o'}
                        style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                        disabled={savingAccessUser === acc.username}
                        onClick={() => handleSaveCompanyAccess(acc)}
                      >
                        {savingAccessUser === acc.username
                          ? 'Menyimpan…'
                          : dirtyAccessUsers[acc.username]
                            ? 'Simpan *'
                            : 'Simpan'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Kebijakan per Role */}
      <div className="card pad">
        <div>
          <h2>Kebijakan 2FA per Peran</h2>
          <div className="sub">
            Pengguna yang belum mengaktifkan 2FA di halaman Profil tetap dapat masuk agar akun
            tidak terkunci, dan akan mendapat pengingat untuk mengaktifkan 2FA.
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
                        <option value="new_device">2FA di Perangkat Baru (Trusted Device)</option>
                        <option value="always">Wajib 2FA Setiap Login</option>
                      </select>
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={trustDaysDraftByRole[row.role] ?? String(row.trustDays)}
                          disabled={row.totpPolicy !== 'new_device'}
                          onChange={(e) => {
                            const raw = e.target.value
                            setTrustDaysDraftByRole((prev) => ({ ...prev, [row.role]: raw }))
                            const parsed = Number(raw)
                            if (raw !== '' && Number.isFinite(parsed)) {
                              updateLocalPolicy(row.role, {
                                trustDays: Math.min(90, Math.max(1, Math.round(parsed))),
                              })
                            }
                          }}
                          onBlur={() => {
                            setTrustDaysDraftByRole((prev) => ({
                              ...prev,
                              [row.role]: String(row.trustDays),
                            }))
                          }}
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
                loading ? (
                  <TableSkeletonRows cols={6} rows={4} ariaLabel="Memuat daftar akun" />
                ) : (
                  <tr>
                    <td colSpan={6} className="sub" style={{ textAlign: 'center', padding: 20 }}>
                      Belum ada data akun.
                    </td>
                  </tr>
                )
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
      <ConfirmDialog
        state={confirmState}
        busy={Boolean(busyElevationId || savingAccessUser || savingRole || resettingUser)}
        onClose={() => setConfirmState(null)}
      />
        </>
      )}
    </section>
  )
}
