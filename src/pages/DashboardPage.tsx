import { useCallback, useEffect, useRef, useState } from 'react'
import { getApiBase } from '../apiBase'
import { IconFileDoc, IconPlus, IconRefresh } from '../components/ActionIcons'
import type { AuthSession } from '../components/LoginPage'
import { goTo, type Page } from '../router'

interface Props {
  active: boolean
  session: AuthSession | null
  activeCompanyId: string
  companySwitchSeq?: number
}

interface DashboardSummaryResponse {
  ok: boolean
  generatedAt: string
  storageMode: 'postgres' | 'file'
  company: {
    id: string
    code: string
    name: string
  }
  actor: {
    username: string
    baseRole: string
    effectiveRole: string
    canManage: boolean
    isDev: boolean
    elevatedUntil: string | null
  }
  kpi: {
    employees: {
      total: number
      active: number
      leave: number
      inactive: number
      ksoBorrowedIn: number
      ksoLoanedOut: number
    }
    projects: {
      total: number
      active: number
      completed: number
      other: number
    }
    archive: {
      total: number
      recent7Days: number
    }
    approvals: {
      pendingTotal: number
      pendingArchiveIncoming: number
      pendingKso: number
      pendingJit: number
      myPendingTotal: number
      myPendingArchive: number
      myPendingJit: number
    }
  }
  actionQueue: Array<{
    id: string
    kind: 'archive_request' | 'kso_loan' | 'jit_elevation' | 'kso_expiring'
    badge: string
    title: string
    subtitle: string
    createdAt: string
    targetPage: Page
  }>
  recentArchive: Array<{
    id: string
    title: string
    docType: string
    fileName: string
    authorUsername: string
    authorName: string
    companyCode: string
    fileSize: number
    updatedAt: string
  }>
  activeProjects: Array<{
    id: number
    kode: string
    nama: string
    pic: string
    periode: string
    progres: number
    status: string
    companyId: string
  }>
  activeKsoLoans: Array<{
    id: string
    employeeName: string
    employeeJabatan: string
    ownerCode: string
    borrowerCode: string
    direction: 'in' | 'out'
    projectName: string
    startDate: string
    endDate: string
  }>
  recentActivity: Array<{
    id: string
    timestamp: string
    actor: string
    role: string
    category: string
    action: string
    detail: string
  }>
  devSystemStrip: {
    storage: string
    templates: string
    pdfEngine: string
    targetPage: Page
  } | null
}

function formatDateTimeShort(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

function projectStatusBadgeClass(status: string): string {
  const s = String(status || '').trim().toLowerCase()
  if (['aktif', 'berjalan', 'ongoing', 'in progress', 'proses'].includes(s)) return 'bd g'
  if (['selesai', 'completed', 'done'].includes(s)) return 'bd b'
  return 'bd'
}

export default function DashboardPage({ active, session, activeCompanyId, companySwitchSeq = 0 }: Props) {
  const [data, setData] = useState<DashboardSummaryResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const lastCompanyRef = useRef(activeCompanyId)

  const loadSummary = useCallback(async () => {
    if (!session?.token) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    if (lastCompanyRef.current !== activeCompanyId) {
      lastCompanyRef.current = activeCompanyId
      setData(null)
    }

    setLoading(true)
    setErrorMsg('')
    try {
      const base = getApiBase()
      const res = await fetch(`${base}/api/dashboard/summary`, {
        headers: activeCompanyId ? { 'X-Company-Id': activeCompanyId } : undefined,
        signal: controller.signal,
      })
      const json = (await res.json().catch(() => null)) as
        | (DashboardSummaryResponse & { error?: string })
        | null
      if (seq !== reqSeqRef.current || controller.signal.aborted) return
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Gagal memuat ringkasan dashboard (HTTP ${res.status}).`)
      }
      setData(json)
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat ringkasan dashboard.')
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [session?.token, activeCompanyId])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void loadSummary()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      abortRef.current?.abort()
    }
  }, [active, companySwitchSeq, loadSummary])

  const kpi = data?.kpi
  const actor = data?.actor
  const canManage = Boolean(actor?.canManage)
  const approvalCardCount =
    canManage || (kpi?.approvals.pendingTotal ?? 0) > 0
      ? (kpi?.approvals.pendingTotal ?? 0)
      : (kpi?.approvals.myPendingTotal ?? 0)
  const approvalCardLabel =
    canManage || (kpi?.approvals.pendingTotal ?? 0) > 0 ? 'Perlu Persetujuan' : 'Pengajuan Saya'

  const primaryApprovalTarget: Page =
    !canManage && (kpi?.approvals.pendingTotal ?? 0) === 0
      ? (kpi?.approvals.myPendingJit ?? 0) > 0 && (kpi?.approvals.myPendingArchive ?? 0) === 0
        ? 'profil'
        : 'arsip'
      : (kpi?.approvals.pendingArchiveIncoming ?? 0) > 0
        ? 'arsip'
        : (kpi?.approvals.pendingKso ?? 0) > 0
          ? 'pegawai'
          : (kpi?.approvals.pendingJit ?? 0) > 0
            ? 'keamanan-auth'
            : 'arsip'

  return (
    <section id="dashboard" className={active ? 'on' : undefined}>
      {data?.devSystemStrip && (
        <div className="dash-dev-strip" role="status">
          <div className="dash-dev-strip-info">
            <span className="bd b">DEV</span>
            <span>
              Storage: <b>{data.devSystemStrip.storage}</b> · Templates:{' '}
              <b>{data.devSystemStrip.templates}</b> · PDF:{' '}
              <b>{data.devSystemStrip.pdfEngine}</b>
            </span>
          </div>
          <button
            type="button"
            className="dash-link-btn"
            onClick={() => goTo(data.devSystemStrip!.targetPage)}
          >
            Developer Console →
          </button>
        </div>
      )}

      {data?.storageMode === 'file' && (
        <div className="alert warn" role="status" style={{ marginBottom: 14 }}>
          {actor?.isDev
            ? 'Mode penyimpanan file aktif (PostgreSQL belum terkonfigurasi). Metrik tabel operasional ditampilkan apa adanya (0).'
            : 'Data operasional belum tersambung ke server database utama.'}
        </div>
      )}

      {errorMsg && (
        <div
          className="alert err"
          role="alert"
          style={{
            marginBottom: 14,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            className="btn o"
            disabled={loading}
            onClick={() => void loadSummary()}
          >
            <IconRefresh size={14} />
            <span>{loading ? 'Memuat…' : 'Muat Ulang'}</span>
          </button>
        </div>
      )}

      {loading && !data ? (
        <div className="dash-skeleton" role="status" aria-label="Memuat ringkasan dashboard">
          <div className="dash-topbar">
            <div className="dash-topbar-meta">
              <span className="skel-shimmer" style={{ display: 'block', width: 190, height: 18, borderRadius: 6 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: 240, height: 11, borderRadius: 4, marginTop: 6 }} />
            </div>
            <div className="dash-quick-bar">
              {[110, 96, 102, 118].map((w, idx) => (
                <span key={idx} className="skel-shimmer" style={{ display: 'block', width: w, height: 32, borderRadius: 10 }} />
              ))}
            </div>
          </div>

          <div className="dash-kpi-strip">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="dash-kpi-cell">
                <span className="dash-kpi-ico skel-shimmer" aria-hidden="true" />
                <span className="dash-kpi-body">
                  <span className="skel-shimmer" style={{ display: 'block', width: '48%', height: 15, borderRadius: 5 }} />
                  <span className="skel-shimmer" style={{ display: 'block', width: '74%', height: 10, borderRadius: 4, marginTop: 4 }} />
                </span>
              </div>
            ))}
          </div>

          <div className="dash-card dash-action-card is-clear" style={{ padding: '10px 16px' }}>
            <span className="skel-shimmer" style={{ display: 'block', width: '42%', height: 14, borderRadius: 4 }} />
          </div>

          <div className="dash-layout">
            <div className="dash-card dash-card-primary">
              <span className="skel-shimmer" style={{ display: 'block', width: '38%', height: 15, borderRadius: 5 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '92%', height: 12, borderRadius: 4, marginTop: 14 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '80%', height: 12, borderRadius: 4, marginTop: 10 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '86%', height: 12, borderRadius: 4, marginTop: 10 }} />
            </div>
            <div className="dash-stack dash-col-right">
              <div className="dash-card dash-card-top">
                <span className="skel-shimmer" style={{ display: 'block', width: '48%', height: 15, borderRadius: 5 }} />
                <span className="skel-shimmer" style={{ display: 'block', width: '86%', height: 12, borderRadius: 4, marginTop: 14 }} />
              </div>
              <div className="dash-card dash-card-bottom">
                <span className="skel-shimmer" style={{ display: 'block', width: '44%', height: 15, borderRadius: 5 }} />
                <span className="skel-shimmer" style={{ display: 'block', width: '88%', height: 12, borderRadius: 4, marginTop: 14 }} />
              </div>
            </div>
          </div>
        </div>
      ) : data && kpi ? (
        <>
          {/* 1. Bar Atas Dashboard: Konteks Operasional & Aksi Cepat Berlabel Teks */}
          <div className="dash-topbar">
            <div className="dash-topbar-meta">
              <h1 className="dash-topbar-title">Dashboard Operasional</h1>
              <div className="dash-topbar-sub">
                <span className="bd b">{data.company.code}</span>
                <span>{data.company.name}</span>
                <span aria-hidden="true">·</span>
                <span>Diperbarui {formatDateTimeShort(data.generatedAt)}</span>
              </div>
            </div>

            <div className="dash-quick-bar" role="toolbar" aria-label="Aksi Cepat">
              <button
                type="button"
                className="btn dash-qa-btn"
                onClick={() => goTo('dokumen')}
              >
                <IconPlus size={14} />
                <span>Buat Dokumen</span>
              </button>
              {actor?.isDev && (
                <button
                  type="button"
                  className="btn o dash-qa-btn"
                  onClick={() => goTo('timesheet')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <polyline points="12 7 12 12 15.5 14" />
                  </svg>
                  <span>Timesheet</span>
                </button>
              )}
              <button
                type="button"
                className="btn o dash-qa-btn"
                onClick={() => goTo('ai-assistant')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
                </svg>
                <span>Asisten AI</span>
              </button>
              {canManage ? (
                <button
                  type="button"
                  className="btn o dash-qa-btn"
                  onClick={() => goTo('pegawai')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                  </svg>
                  <span>Kelola Pegawai</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn o dash-qa-btn"
                  onClick={() => goTo('arsip')}
                >
                  <IconFileDoc size={14} />
                  <span>Arsip Dokumen</span>
                </button>
              )}
              <button
                type="button"
                className="btn o dash-qa-btn"
                disabled={loading}
                onClick={() => void loadSummary()}
              >
                <IconRefresh size={13} />
                <span>{loading ? 'Memuat…' : 'Muat Ulang'}</span>
              </button>
            </div>
          </div>

          {/* 2. Ringkasan KPI Operasional */}
          <div className="dash-kpi-strip" role="region" aria-label="Ringkasan KPI Operasional">
            <button
              type="button"
              className="dash-kpi-cell dash-kpi-hero"
              onClick={() => goTo(primaryApprovalTarget)}
              title="Buka antrean persetujuan"
            >
              <span className="dash-kpi-ico" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
              </span>
              <span className="dash-kpi-body">
                <span className="dash-kpi-headline">
                  <span className={`dash-kpi-val${approvalCardCount > 0 ? ' accent' : ''}`}>
                    {approvalCardCount}
                  </span>
                  <span className="dash-eyebrow">{approvalCardLabel}</span>
                </span>
                <span className="dash-kpi-sub">
                  {canManage
                    ? `Arsip ${kpi.approvals.pendingArchiveIncoming} · KSO ${kpi.approvals.pendingKso}${actor?.isDev ? ` · JIT ${kpi.approvals.pendingJit}` : ''}`
                    : `Arsip ${kpi.approvals.myPendingArchive} · JIT ${kpi.approvals.myPendingJit}`}
                </span>
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('pegawai')}
              title="Buka halaman Data Pegawai"
            >
              <span className="dash-kpi-ico" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                </svg>
              </span>
              <span className="dash-kpi-body">
                <span className="dash-kpi-headline">
                  <span className="dash-kpi-val">{kpi.employees.active}</span>
                  <span className="dash-eyebrow">Pegawai Aktif</span>
                </span>
                <span className="dash-kpi-sub">
                  dari {kpi.employees.total} total
                  {kpi.employees.ksoBorrowedIn > 0 || ksoSummaryHasOut(kpi.employees.ksoLoanedOut)
                    ? ` · KSO ${kpi.employees.ksoBorrowedIn}/${kpi.employees.ksoLoanedOut}`
                    : ''}
                </span>
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('proyek')}
              title="Buka halaman Data Proyek"
            >
              <span className="dash-kpi-ico" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                </svg>
              </span>
              <span className="dash-kpi-body">
                <span className="dash-kpi-headline">
                  <span className="dash-kpi-val">{kpi.projects.active}</span>
                  <span className="dash-eyebrow">Proyek Berjalan</span>
                </span>
                <span className="dash-kpi-sub">
                  dari {kpi.projects.total} proyek ({kpi.projects.completed} selesai)
                </span>
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('arsip')}
              title="Buka halaman Arsip Dokumen"
            >
              <span className="dash-kpi-ico" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <polyline points="21 8 21 21 3 21 3 8" />
                  <rect x="1" y="3" width="22" height="5" rx="1" />
                </svg>
              </span>
              <span className="dash-kpi-body">
                <span className="dash-kpi-headline">
                  <span className="dash-kpi-val">{kpi.archive.total}</span>
                  <span className="dash-eyebrow">Arsip Dokumen</span>
                </span>
                <span className="dash-kpi-sub">+{kpi.archive.recent7Days} dlm 7 hari</span>
              </span>
            </button>
          </div>

          {/* 3. Strip Perlu Tindakan Adaptif (1 baris saat 0 antrean, melebar hanya saat ada item tertunda) */}
          {data.actionQueue.length === 0 ? (
            <section className="dash-card dash-action-card is-clear" aria-label="Perlu Tindakan">
              <div className="dash-clear-lead">
                <span className="dash-clear-ico" aria-hidden="true">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </span>
                <div className="dash-clear-text">
                  <h2>Perlu Tindakan</h2>
                  <span className="dash-muted">
                    Semua antrean bersih — tidak ada persetujuan atau tenggat KSO tertunda.
                  </span>
                </div>
              </div>
              <span className="bd g">0 tertunda</span>
            </section>
          ) : (
            <section className="dash-card dash-action-card has-items" aria-label="Perlu Tindakan">
              <div className="dash-card-head">
                <div className="dash-card-title-row">
                  <h2>Perlu Tindakan</h2>
                  <span className="bd b">{data.actionQueue.length} prioritas</span>
                </div>
                <button
                  type="button"
                  className="dash-link-btn"
                  onClick={() => goTo(primaryApprovalTarget)}
                >
                  Lihat Antrean →
                </button>
              </div>

              <div className="dash-list-clean">
                {data.actionQueue.map((item) => (
                  <div key={item.id} className="dash-item">
                    <div className="dash-row-main">
                      <div className="dash-row-top">
                        <span className="bd b">{item.badge}</span>
                        <span className="dash-row-title">{item.title}</span>
                      </div>
                      <div className="dash-row-sub">
                        {item.subtitle}
                        {item.createdAt ? ` · ${formatDateTimeShort(item.createdAt)}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn o dash-row-cta"
                      onClick={() => goTo(item.targetPage)}
                    >
                      Tindak →
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4. Area Utama 2 Kolom (~55% Daftar Proyek | ~45% Arsip Dokumen Terbaru + Peminjaman KSO Aktif) */}
          <div className="dash-layout">
            {/* Kolom Utama Kiri (~55%): Daftar Proyek */}
            <section className="dash-card dash-card-primary" aria-label="Daftar Proyek">
              <div className="dash-card-head">
                <div className="dash-card-title-row">
                  <h2>Daftar Proyek</h2>
                  <span className="dash-muted">{data.activeProjects.length} aktif</span>
                </div>
                <button type="button" className="dash-link-btn" onClick={() => goTo('proyek')}>
                  Kelola Proyek →
                </button>
              </div>

              {data.activeProjects.length === 0 ? (
                <div className="dash-empty">
                  Belum ada proyek terdaftar pada perusahaan {data.company.code}.
                </div>
              ) : (
                <div className="dash-list-clean">
                  {data.activeProjects.map((p) => {
                    const pct = Math.max(0, Math.min(100, Math.round(Number(p.progres) || 0)))
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className="dash-item dash-item-btn"
                        onClick={() => goTo('proyek')}
                      >
                        <div className="dash-row-main">
                          <div className="dash-row-top" style={{ justifyContent: 'space-between' }}>
                            <span className="dash-row-title">{p.nama}</span>
                            {p.status && (
                              <span className={projectStatusBadgeClass(p.status)}>{p.status}</span>
                            )}
                          </div>
                          <div className="dash-row-sub">
                            {p.kode ? `${p.kode} · ` : ''}
                            PIC: {p.pic || '-'}
                            {p.periode ? ` · ${p.periode}` : ''}
                          </div>
                          <div className="dash-prog-row" aria-label={`Progres ${pct}%`}>
                            <div className="dash-prog-track" aria-hidden="true">
                              <div
                                className={`dash-prog-fill${pct >= 100 ? ' is-done' : ''}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="dash-prog-pct">{pct}%</span>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Kolom Kanan (~45%): Arsip Dokumen Terbaru di atas + Peminjaman KSO Aktif di bawah */}
            <div className="dash-stack dash-col-right">
              <section className="dash-card dash-card-top" aria-label="Arsip Dokumen Terbaru">
                <div className="dash-card-head">
                  <div className="dash-card-title-row">
                    <h2>Arsip Dokumen Terbaru</h2>
                    <span className="dash-muted">{data.company.code}</span>
                  </div>
                  <button type="button" className="dash-link-btn" onClick={() => goTo('arsip')}>
                    Lihat Semua →
                  </button>
                </div>

                {data.recentArchive.length === 0 ? (
                  <div className="dash-empty">
                    Belum ada dokumen arsip pada perusahaan {data.company.code}.
                  </div>
                ) : (
                  <div className="dash-list-clean">
                    {data.recentArchive.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        className="dash-item dash-item-btn"
                        onClick={() => goTo('arsip')}
                      >
                        <div className="dash-row-main">
                          <div className="dash-row-top" style={{ justifyContent: 'space-between' }}>
                            <span className="dash-row-title">{doc.title}</span>
                            <span className="bd">{doc.docType}</span>
                          </div>
                          <div className="dash-row-sub">
                            @{doc.authorUsername} · {formatDateTimeShort(doc.updatedAt)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section className="dash-card dash-card-bottom" aria-label="Peminjaman KSO Aktif">
                <div className="dash-card-head">
                  <div className="dash-card-title-row">
                    <h2>Peminjaman KSO Aktif</h2>
                    {data.activeKsoLoans.length > 0 && (
                      <span className="bd g">{data.activeKsoLoans.length}</span>
                    )}
                  </div>
                  <button type="button" className="dash-link-btn" onClick={() => goTo('pegawai')}>
                    Detail KSO →
                  </button>
                </div>

                {data.activeKsoLoans.length === 0 ? (
                  <div className="dash-empty">
                    Tidak ada peminjaman tenaga ahli KSO yang aktif.
                  </div>
                ) : (
                  <div className="dash-list-clean">
                    {data.activeKsoLoans.map((loan) => (
                      <div key={loan.id} className="dash-item">
                        <div className="dash-row-main">
                          <div className="dash-row-top">
                            <span className={loan.direction === 'in' ? 'bd g' : 'bd b'}>
                              {loan.direction === 'in' ? 'Masuk' : 'Keluar'}
                            </span>
                            <span className="dash-row-title">{loan.employeeName}</span>
                          </div>
                          <div className="dash-row-sub">
                            {loan.ownerCode} → {loan.borrowerCode} · {loan.projectName}
                            {loan.endDate ? ` · s/d ${loan.endDate}` : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </>
      ) : null}
    </section>
  )
}

function ksoSummaryHasOut(loanedOut: number): boolean {
  return loanedOut > 0
}
