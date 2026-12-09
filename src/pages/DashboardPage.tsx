import { useCallback, useEffect, useRef, useState } from 'react'
import { getApiBase } from '../apiBase'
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
  const [fetchedAtMs, setFetchedAtMs] = useState(0)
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
      setFetchedAtMs(Date.now())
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

  const elevatedUntilLabel = (() => {
    if (!actor?.elevatedUntil) return ''
    const d = new Date(actor.elevatedUntil)
    const refMs = data?.generatedAt ? Date.parse(data.generatedAt) : fetchedAtMs
    if (!Number.isFinite(d.getTime()) || (Number.isFinite(refMs) && d.getTime() <= refMs)) return ''
    return new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' }).format(d)
  })()

  return (
    <section id="dashboard" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dashboard Operasional</h1>
          <div className="sub">
            {data
              ? `${data.company.code} — ${data.company.name} · Peran aktif: ${
                  data.actor.effectiveRole === 'dev'
                    ? 'Developer'
                    : data.actor.effectiveRole === 'admin'
                      ? 'Administrator'
                      : 'Operator'
                }`
              : 'Ringkasan operasional harian perusahaan aktif.'}
            {elevatedUntilLabel ? ` · Admin Sementara s/d ${elevatedUntilLabel}` : ''}
          </div>
        </div>
        <div className="dash-head-actions">
          {data?.generatedAt && (
            <span className="dash-updated">Diperbarui {formatDateTimeShort(data.generatedAt)}</span>
          )}
          <button
            type="button"
            className="btn o"
            disabled={loading}
            onClick={() => void loadSummary()}
          >
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
      </div>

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
                <span className="skel-shimmer" style={{ display: 'block', width: '55%', height: 11, borderRadius: 4 }} />
                <span className="skel-shimmer" style={{ display: 'block', width: '38%', height: 28, borderRadius: 6, marginTop: 10 }} />
                <span className="skel-shimmer" style={{ display: 'block', width: '72%', height: 11, borderRadius: 4, marginTop: 8 }} />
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
          {/* 1. KPI Strip (4 metrik utama, hairline-separated) */}
          <div className="dash-kpi-strip" role="region" aria-label="Ringkasan KPI Operasional">
            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('pegawai')}
              title="Buka halaman Data Pegawai"
            >
              <span className="dash-eyebrow">Pegawai Aktif</span>
              <span className="dash-kpi-val">{kpi.employees.active}</span>
              <span className="dash-kpi-sub">
                dari {kpi.employees.total} total
                {kpi.employees.ksoBorrowedIn > 0 || ksoSummaryHasOut(kpi.employees.ksoLoanedOut)
                  ? ` · KSO ${kpi.employees.ksoBorrowedIn} masuk / ${kpi.employees.ksoLoanedOut} keluar`
                  : ''}
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('proyek')}
              title="Buka halaman Data Proyek"
            >
              <span className="dash-eyebrow">Proyek Berjalan</span>
              <span className="dash-kpi-val">{kpi.projects.active}</span>
              <span className="dash-kpi-sub">
                dari {kpi.projects.total} proyek ({kpi.projects.completed} selesai)
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo(primaryApprovalTarget)}
              title="Buka antrean persetujuan"
            >
              <span className="dash-eyebrow">{approvalCardLabel}</span>
              <span className={`dash-kpi-val${approvalCardCount > 0 ? ' accent' : ''}`}>
                {approvalCardCount}
              </span>
              <span className="dash-kpi-sub">
                {canManage
                  ? `Arsip ${kpi.approvals.pendingArchiveIncoming} · KSO ${kpi.approvals.pendingKso}${actor?.isDev ? ` · Admin Sementara ${kpi.approvals.pendingJit}` : ''}`
                  : `Arsip ${kpi.approvals.myPendingArchive} · Admin Sementara ${kpi.approvals.myPendingJit}`}
              </span>
            </button>

            <button
              type="button"
              className="dash-kpi-cell"
              onClick={() => goTo('arsip')}
              title="Buka halaman Arsip Dokumen"
            >
              <span className="dash-eyebrow">Arsip Dokumen</span>
              <span className="dash-kpi-val">{kpi.archive.total}</span>
              <span className="dash-kpi-sub">+{kpi.archive.recent7Days} dalam 7 hari terakhir</span>
            </button>
          </div>

          {/* 2. Blok Perlu Tindakan (Action Queue) */}
          <div className="dash-action-block" role="region" aria-label="Perlu Tindakan">
            <div className="dash-section-head">
              <div>
                <h2>Perlu Tindakan</h2>
                <div className="dash-muted">
                  {data.actionQueue.length > 0
                    ? `${data.actionQueue.length} item prioritas yang perlu ditindaklanjuti.`
                    : 'Semua antrean bersih — tidak ada persetujuan atau tenggat KSO yang tertunda.'}
                </div>
              </div>
              {data.actionQueue.length > 0 && (
                <button
                  type="button"
                  className="dash-link-btn"
                  onClick={() => goTo(primaryApprovalTarget)}
                >
                  Lihat Antrean →
                </button>
              )}
            </div>

            {data.actionQueue.length > 0 && (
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
          </div>

          {/* 3. Ringkasan Operasional (2 Kolom Open-Canvas) */}
          <div className="dash-grid-2">
            {/* Kolom Kiri: Arsip Terbaru & Aksi Cepat */}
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
                  <button type="button" className="btn p" onClick={() => goTo('dokumen')}>
                    + Buat Dokumen
                  </button>
                  <button type="button" className="btn o" onClick={() => goTo('timesheet')}>
                    Timesheet
                  </button>
                  <button type="button" className="btn o" onClick={() => goTo('ai-assistant')}>
                    Asisten AI
                  </button>
                  {canManage && (
                    <button type="button" className="btn o" onClick={() => goTo('pegawai')}>
                      Kelola Pegawai
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Kolom Kanan: Ringkasan Proyek & KSO Aktif */}
            <div className="dash-col dash-col-div">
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

          {/* 4. Feed Aktivitas Terbaru (Disclosure agar layar 14" tetap lega) */}
          <details className="dash-activity-details">
            <summary className="dash-activity-summary">
              <span>
                Aktivitas Terbaru ({data.recentActivity.length})
                <span className="dash-muted" style={{ marginLeft: 8 }}>
                  {canManage ? `Perusahaan ${data.company.code}` : 'Aktivitas Anda'}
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
              <div className="dash-empty">Belum ada aktivitas tercatat pada perusahaan ini.</div>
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
        </>
      ) : null}
    </section>
  )
}

function ksoSummaryHasOut(loanedOut: number): boolean {
  return loanedOut > 0
}
