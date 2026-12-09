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
        <div className="alert err" role="alert" style={{ marginBottom: 14 }}>
          {errorMsg}
        </div>
      )}

      {loading && !data ? (
        <div className="dash-skeleton" role="status" aria-label="Memuat ringkasan dashboard">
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
          <div className="dash-action-block" style={{ marginTop: 18 }}>
            <span className="skel-shimmer" style={{ display: 'block', width: '32%', height: 14, borderRadius: 4 }} />
            <span className="skel-shimmer" style={{ display: 'block', width: '80%', height: 12, borderRadius: 4, marginTop: 12 }} />
            <span className="skel-shimmer" style={{ display: 'block', width: '65%', height: 12, borderRadius: 4, marginTop: 8 }} />
          </div>
        </div>
      ) : data && kpi ? (
        <>
          {/* 1. Aero Prism KPI Strip (4 metrik utama ringkas + Hero KPI) */}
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

          {/* 2. Ringkasan Operasional Bento 3 Kolom (mengisi penuh tinggi viewport desktop) */}
          <div className="dash-bento-main">
            {/* Kolom 1: Perlu Tindakan & Aktivitas Terbaru */}
            <div className="dash-col" role="region" aria-label="Perlu Tindakan">
              <div className="dash-section-head">
                <div>
                  <h2>Perlu Tindakan</h2>
                  <div className="dash-muted">
                    {data.actionQueue.length > 0
                      ? `${data.actionQueue.length} item prioritas.`
                      : 'Semua antrean bersih.'}
                  </div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  {data.actionQueue.length > 0 && (
                    <button
                      type="button"
                      className="dash-link-btn"
                      onClick={() => goTo(primaryApprovalTarget)}
                    >
                      Lihat Antrean →
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn o icon"
                    style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
                    data-tip="Muat Ulang Ringkasan"
                    aria-label="Muat Ulang Ringkasan"
                    disabled={loading}
                    onClick={() => void loadSummary()}
                  >
                    <IconRefresh size={13} />
                  </button>
                </div>
              </div>

              {data.actionQueue.length === 0 ? (
                <div className="dash-empty">
                  Tidak ada persetujuan atau tenggat KSO yang tertunda.
                </div>
              ) : (
                <div className="dash-list">
                  {data.actionQueue.map((item) => (
                    <div key={item.id} className="dash-row">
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
              )}

              <details className="dash-activity-details">
                <summary className="dash-activity-summary">
                  <span>
                    Aktivitas Terbaru ({data.recentActivity.length})
                    <span className="dash-muted" style={{ marginLeft: 8 }}>
                      {canManage ? data.company.code : 'Anda'}
                    </span>
                  </span>
                </summary>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                  <button
                    type="button"
                    className="dash-link-btn"
                    onClick={() => goTo('log-aktivitas')}
                  >
                    Buka Log Lengkap →
                  </button>
                </div>

                {data.recentActivity.length === 0 ? (
                  <div className="dash-empty">Belum ada aktivitas tercatat.</div>
                ) : (
                  <div className="dash-list" style={{ marginTop: 8 }}>
                    {data.recentActivity.map((log, idx) => (
                      <div key={log.id || `act-${idx}`} className="dash-row">
                        <div className="dash-row-main">
                          <div className="dash-row-top">
                            <span className="bd">{log.category}</span>
                            <span className="dash-row-title">{log.action}</span>
                          </div>
                          <div className="dash-row-sub">
                            @{log.actor} · {log.detail || '—'} · {formatDateTimeShort(log.timestamp)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            </div>

            {/* Kolom 2: Arsip Terbaru & Aksi Cepat */}
            <div className="dash-col">
              <div className="dash-section-head">
                <h2>Arsip Dokumen Terbaru</h2>
                <button type="button" className="dash-link-btn" onClick={() => goTo('arsip')}>
                  Lihat Semua →
                </button>
              </div>

              {data.recentArchive.length === 0 ? (
                <div className="dash-empty">
                  Belum ada dokumen arsip pada perusahaan {data.company.code}.
                </div>
              ) : (
                <div className="dash-list">
                  {data.recentArchive.map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      className="dash-row dash-row-btn"
                      onClick={() => goTo('arsip')}
                    >
                      <div className="dash-row-main">
                        <div className="dash-row-top">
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

              <div className="dash-quick-actions" aria-label="Aksi Cepat">
                <span className="dash-eyebrow">Aksi Cepat</span>
                <div className="dash-quick-btns">
                  <button
                    type="button"
                    className="btn icon"
                    data-tip="Buat Dokumen"
                    aria-label="Buat Dokumen"
                    onClick={() => goTo('dokumen')}
                  >
                    <IconPlus size={15} />
                  </button>
                  <button
                    type="button"
                    className="btn o icon"
                    data-tip="Timesheet"
                    aria-label="Timesheet"
                    onClick={() => goTo('timesheet')}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <polyline points="12 7 12 12 15.5 14" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="btn o icon"
                    data-tip="Asisten AI"
                    aria-label="Asisten AI"
                    onClick={() => goTo('ai-assistant')}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                      <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
                    </svg>
                  </button>
                  {canManage ? (
                    <button
                      type="button"
                      className="btn o icon"
                      data-tip="Kelola Pegawai"
                      aria-label="Kelola Pegawai"
                      onClick={() => goTo('pegawai')}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                      </svg>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn o icon"
                      data-tip="Arsip Dokumen"
                      aria-label="Arsip Dokumen"
                      onClick={() => goTo('arsip')}
                    >
                      <IconFileDoc size={15} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Kolom 3: Ringkasan Proyek & KSO Aktif */}
            <div className="dash-col">
              <div className="dash-section-head">
                <h2>Ringkasan Proyek</h2>
                <button type="button" className="dash-link-btn" onClick={() => goTo('proyek')}>
                  Kelola Proyek →
                </button>
              </div>

              {data.activeProjects.length === 0 ? (
                <div className="dash-empty">
                  Belum ada proyek terdaftar pada perusahaan {data.company.code}.
                </div>
              ) : (
                <div className="dash-list">
                  {data.activeProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="dash-row dash-row-btn"
                      onClick={() => goTo('proyek')}
                    >
                      <div className="dash-row-main">
                        <div className="dash-row-top">
                          <span className="dash-row-title">{p.nama}</span>
                          {p.status && <span className={projectStatusBadgeClass(p.status)}>{p.status}</span>}
                        </div>
                        <div className="dash-row-sub">
                          {p.kode ? `${p.kode} · ` : ''}
                          PIC: {p.pic || '-'} · Progres {p.progres}%
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <div className="dash-sub-section">
                <div className="dash-section-head">
                  <h3>Peminjaman KSO Aktif</h3>
                  <button type="button" className="dash-link-btn" onClick={() => goTo('pegawai')}>
                    Detail KSO →
                  </button>
                </div>
                {data.activeKsoLoans.length === 0 ? (
                  <div className="dash-empty">Tidak ada peminjaman tenaga ahli KSO yang aktif.</div>
                ) : (
                  <div className="dash-list">
                    {data.activeKsoLoans.map((loan) => (
                      <div key={loan.id} className="dash-row">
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
              </div>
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
