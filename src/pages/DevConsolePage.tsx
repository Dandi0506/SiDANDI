import { useCallback, useEffect, useState } from 'react'
import { getApiBase } from '../apiBase'
import type { AuthSession } from '../components/LoginPage'
import { goTo } from '../router'

interface Props {
  active: boolean
  session: AuthSession | null
}

type DevTab =
  | 'overview'
  | 'diagnostics'
  | 'observability'
  | 'infrastructure'
  | 'security'
  | 'ai-lab'
  | 'devtools'

interface ComponentStatus {
  status: 'healthy' | 'degraded' | 'down' | 'unconfigured'
  provider?: string
  latencyMs?: number | null
  detail?: string
  error?: string
  built?: boolean
  bootState?: string
  uptimeSeconds?: number
  engine?: string
  version?: string
  queueLength?: number
  maxQueue?: number
  online?: boolean
  model?: string
  hasModel?: boolean
  modelCount?: number
  hasObjects?: boolean
  pool?: { totalCount: number; idleCount: number; waitingCount: number } | null
}

interface OverviewResponse {
  ok: boolean
  cached: boolean
  generatedAt: string
  overallStatus: 'healthy' | 'degraded' | 'down'
  service: {
    name: string
    appVersion: string
    gitCommit: string
    environment: string
    nodeVersion: string
    platform: string
    uptimeSeconds: number
  }
  resources: {
    memoryMb: { rss: number; heapUsed: number; heapTotal: number; external: number }
    eventLoopLagMs: number
    cpuCount: number
    loadAvg: number[] | null
  }
  components: {
    frontend: ComponentStatus
    backend: ComponentStatus
    database: ComponentStatus
    storage: ComponentStatus
    pdf: ComponentStatus
    ai: ComponentStatus
  }
  sessionsSummary: {
    inMemorySessions: number
    onlineUsers: number
    activeLoginLockouts: number
  }
}

interface DiagnosticCheck {
  id: string
  category: string
  name: string
  status: 'pass' | 'warn' | 'fail' | 'skip'
  detail: string
}

interface DiagnosticsResponse {
  ok: boolean
  generatedAt: string
  summary: {
    total: number
    pass: number
    warn: number
    fail: number
    skip: number
    durationMs: number
  }
  checks: DiagnosticCheck[]
}

interface DeploymentItem {
  id: string
  startedAt: string
  appVersion: string
  nodeVersion: string
  gitCommit: string
  environment: string
  status: string
}

interface DevAuditItem {
  id: string
  createdAt: string
  actor: string
  action: string
  target: string
  reason: string
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  meta: Record<string, unknown>
  ipHash: string
}

const TABS: Array<{ id: DevTab; label: string; phase?: string }> = [
  { id: 'overview', label: 'Overview & Health' },
  { id: 'diagnostics', label: 'Diagnostics & Deployments' },
  { id: 'observability', label: 'Observability', phase: 'Fase 2' },
  { id: 'infrastructure', label: 'Infrastructure', phase: 'Fase 3' },
  { id: 'security', label: 'Security Center', phase: 'Fase 4' },
  { id: 'ai-lab', label: 'AI Laboratory', phase: 'Fase 5' },
  { id: 'devtools', label: 'Dev Tools & Ops', phase: 'Fase 3/5' },
]

function formatUptime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (d > 0) return `${d}h ${h}j ${m}m`
  if (h > 0) return `${h}j ${m}m ${rem}d`
  if (m > 0) return `${m}m ${rem}d`
  return `${rem}d`
}

function formatDateTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d)
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'healthy':
    case 'pass':
    case 'ready':
      return 'bd g'
    case 'degraded':
    case 'warn':
      return 'bd a'
    case 'down':
    case 'fail':
    case 'failed':
      return 'bd err-pill'
    default:
      return 'bd s'
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'healthy':
      return 'Sehat'
    case 'degraded':
      return 'Terdegradasi'
    case 'down':
      return 'Gangguan'
    case 'unconfigured':
      return 'Belum Aktif'
    case 'pass':
      return 'Lulus'
    case 'warn':
      return 'Peringatan'
    case 'fail':
      return 'Gagal'
    case 'skip':
      return 'Dilewati'
    default:
      return status
  }
}

export default function DevConsolePage({ active, session }: Props) {
  const [tab, setTab] = useState<DevTab>('overview')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResponse | null>(null)
  const [deployments, setDeployments] = useState<DeploymentItem[]>([])
  const [deploymentsSource, setDeploymentsSource] = useState<string>('')
  const [auditLogs, setAuditLogs] = useState<DevAuditItem[]>([])
  const [auditSource, setAuditSource] = useState<string>('')
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [loadingDiag, setLoadingDiag] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const isDev = session?.role === 'dev'

  const loadOverview = useCallback(
    async (forceRefresh = false) => {
      if (!isDev) return
      setLoadingOverview(true)
      setErrorMsg('')
      try {
        const base = getApiBase()
        const qs = forceRefresh ? '?refresh=1' : ''
        const res = await fetch(`${base}/api/dev/overview${qs}`)
        const data = (await res.json().catch(() => null)) as OverviewResponse & { error?: string }
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || `Gagal memuat System Health (HTTP ${res.status}).`)
        }
        setOverview(data)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat status sistem.')
      } finally {
        setLoadingOverview(false)
      }
    },
    [isDev]
  )

  const loadDiagnosticsAndHistory = useCallback(
    async (runDiag = false) => {
      if (!isDev) return
      setLoadingDiag(true)
      setErrorMsg('')
      try {
        const base = getApiBase()
        const requests: Array<Promise<Response>> = [
          fetch(`${base}/api/dev/deployments?limit=20`),
          fetch(`${base}/api/dev/audit-logs?limit=30`),
        ]
        if (runDiag) {
          requests.unshift(fetch(`${base}/api/dev/diagnostics`))
        }
        const responses = await Promise.all(requests)
        let idx = 0
        if (runDiag) {
          const diagRes = responses[idx++]
          const diagData = (await diagRes.json().catch(() => null)) as DiagnosticsResponse & { error?: string }
          if (!diagRes.ok || !diagData?.ok) {
            throw new Error(diagData?.error || `Diagnostics gagal (HTTP ${diagRes.status}).`)
          }
          setDiagnostics(diagData)
        }
        const depRes = responses[idx++]
        const depData = (await depRes.json().catch(() => null)) as {
          ok?: boolean
          source?: string
          items?: DeploymentItem[]
        }
        if (depRes.ok && depData?.ok) {
          setDeployments(depData.items ?? [])
          setDeploymentsSource(depData.source || '')
        }

        const audRes = responses[idx++]
        const audData = (await audRes.json().catch(() => null)) as {
          ok?: boolean
          source?: string
          items?: DevAuditItem[]
        }
        if (audRes.ok && audData?.ok) {
          setAuditLogs(audData.items ?? [])
          setAuditSource(audData.source || '')
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat diagnostics.')
      } finally {
        setLoadingDiag(false)
      }
    },
    [isDev]
  )

  useEffect(() => {
    if (!active || !isDev) return
    if (!overview) {
      void loadOverview(false)
    }
  }, [active, isDev, overview, loadOverview])

  useEffect(() => {
    if (!active || !isDev) return
    if (tab === 'diagnostics' && deployments.length === 0) {
      void loadDiagnosticsAndHistory(false)
    }
  }, [active, isDev, tab, deployments.length, loadDiagnosticsAndHistory])

  if (!isDev) {
    return (
      <section id="dev-console" className={active ? 'on' : undefined}>
        <div className="head">
          <div>
            <h1>Developer Console</h1>
            <div className="sub">Akses dibatasi khusus untuk role Developer (DEV).</div>
          </div>
        </div>
        <div className="dok-callout err" role="alert">
          Forbidden: Halaman Control Plane ini hanya tersedia bagi role DEV.
        </div>
      </section>
    )
  }

  return (
    <section id="dev-console" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Developer Console</h1>
          <div className="sub">
            Control Plane teknis untuk monitoring kesehatan sistem, diagnostics, dan audit operasional.
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {overview && (
            <span className={statusBadgeClass(overview.overallStatus)}>
              Sistem: {statusLabel(overview.overallStatus)}
            </span>
          )}
          <button
            type="button"
            className="btn o"
            disabled={loadingOverview || loadingDiag}
            onClick={() => {
              if (tab === 'overview') void loadOverview(true)
              else if (tab === 'diagnostics') void loadDiagnosticsAndHistory(false)
            }}
          >
            {loadingOverview || loadingDiag ? 'Memuat…' : 'Muat Ulang'}
          </button>
        </div>
      </div>

      {/* Sub-navigasi 7 Modul Control Plane */}
      <nav className="dev-tabs" aria-label="Modul Developer Console">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`dev-tab${tab === t.id ? ' on' : ''}`}
            onClick={() => setTab(t.id)}
          >
            <span>{t.label}</span>
            {t.phase && <span className="dev-tab-phase">{t.phase}</span>}
          </button>
        ))}
      </nav>

      {errorMsg && (
        <div className="dok-callout err" role="alert" style={{ marginBottom: 16 }}>
          {errorMsg}
        </div>
      )}

      {/* TAB 1: OVERVIEW & SYSTEM HEALTH */}
      {tab === 'overview' && (
        <div className="dev-stack">
          {!overview ? (
            <div className="dok-empty-note">
              {loadingOverview ? 'Mengambil metrik kesehatan sistem…' : 'Belum ada data kesehatan sistem.'}
            </div>
          ) : (
            <>
              {/* Ringkasan Runtime & Resource */}
              <div className="dev-kpi-grid">
                <div className="dev-kpi">
                  <div className="dev-kpi-label">Lingkungan &amp; Versi</div>
                  <div className="dev-kpi-val">v{overview.service.appVersion}</div>
                  <div className="dev-kpi-sub">
                    {overview.service.environment} · {overview.service.nodeVersion}
                  </div>
                </div>
                <div className="dev-kpi">
                  <div className="dev-kpi-label">Uptime Server</div>
                  <div className="dev-kpi-val">{formatUptime(overview.service.uptimeSeconds)}</div>
                  <div className="dev-kpi-sub">
                    Commit: {overview.service.gitCommit.slice(0, 10)} · {overview.service.platform}
                  </div>
                </div>
                <div className="dev-kpi">
                  <div className="dev-kpi-label">Memori &amp; Event Loop</div>
                  <div className="dev-kpi-val">{overview.resources.memoryMb.rss} MB RSS</div>
                  <div className="dev-kpi-sub">
                    Heap {overview.resources.memoryMb.heapUsed}/{overview.resources.memoryMb.heapTotal} MB · Lag{' '}
                    {overview.resources.eventLoopLagMs} ms
                  </div>
                </div>
                <div className="dev-kpi">
                  <div className="dev-kpi-label">Sesi Aktif (Agregat)</div>
                  <div className="dev-kpi-val">{overview.sessionsSummary.onlineUsers} Online</div>
                  <div className="dev-kpi-sub">
                    {overview.sessionsSummary.inMemorySessions} sesi cache ·{' '}
                    {overview.sessionsSummary.activeLoginLockouts} lockout aktif
                  </div>
                </div>
              </div>

              {/* Status Komponen Infrastruktur */}
              <div className="dev-section">
                <div className="dev-section-head">
                  <h2>Status Komponen Infrastruktur</h2>
                  <span className="sub">
                    Diperbarui {formatDateTime(overview.generatedAt)}
                    {overview.cached ? ' (cache 3 dtk)' : ''}
                  </span>
                </div>

                <div className="dev-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Komponen</th>
                        <th>Status</th>
                        <th>Latensi</th>
                        <th>Detail Teknis</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>Frontend Web</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.frontend.status)}>
                            {statusLabel(overview.components.frontend.status)}
                          </span>
                        </td>
                        <td>—</td>
                        <td>{overview.components.frontend.detail}</td>
                      </tr>
                      <tr>
                        <td><strong>Backend API</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.backend.status)}>
                            {statusLabel(overview.components.backend.status)}
                          </span>
                        </td>
                        <td>{overview.resources.eventLoopLagMs} ms lag</td>
                        <td>
                          boot={overview.components.backend.bootState} · {overview.resources.cpuCount} CPU
                          {overview.resources.loadAvg ? ` · load ${overview.resources.loadAvg.join(' / ')}` : ''}
                        </td>
                      </tr>
                      <tr>
                        <td><strong>PostgreSQL Database</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.database.status)}>
                            {statusLabel(overview.components.database.status)}
                          </span>
                        </td>
                        <td>
                          {overview.components.database.latencyMs != null
                            ? `${overview.components.database.latencyMs} ms`
                            : '—'}
                        </td>
                        <td>
                          {overview.components.database.error
                            ? overview.components.database.error
                            : overview.components.database.pool
                              ? `Pool total=${overview.components.database.pool.totalCount}, idle=${overview.components.database.pool.idleCount}, waiting=${overview.components.database.pool.waitingCount}`
                              : `Provider: ${overview.components.database.provider}`}
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Cloudflare R2 Storage</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.storage.status)}>
                            {statusLabel(overview.components.storage.status)}
                          </span>
                        </td>
                        <td>
                          {overview.components.storage.latencyMs != null
                            ? `${overview.components.storage.latencyMs} ms`
                            : '—'}
                        </td>
                        <td>
                          {overview.components.storage.error
                            ? overview.components.storage.error
                            : `Provider: ${overview.components.storage.provider}`}
                        </td>
                      </tr>
                      <tr>
                        <td><strong>PDF Engine</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.pdf.status)}>
                            {statusLabel(overview.components.pdf.status)}
                          </span>
                        </td>
                        <td>—</td>
                        <td>
                          {overview.components.pdf.engine !== 'none'
                            ? `${overview.components.pdf.version || overview.components.pdf.engine} · Antrean ${overview.components.pdf.queueLength}/${overview.components.pdf.maxQueue}`
                            : 'Tidak terdeteksi (pratinjau fallback client-side DOCX)'}
                        </td>
                      </tr>
                      <tr>
                        <td><strong>AI Runtime (Ollama)</strong></td>
                        <td>
                          <span className={statusBadgeClass(overview.components.ai.status)}>
                            {statusLabel(overview.components.ai.status)}
                          </span>
                        </td>
                        <td>
                          {overview.components.ai.latencyMs != null
                            ? `${overview.components.ai.latencyMs} ms`
                            : '—'}
                        </td>
                        <td>
                          {overview.components.ai.online
                            ? `Model: ${overview.components.ai.model} (${overview.components.ai.modelCount} tersedia)`
                            : 'Tidak aktif / opsional pada host ini'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: DIAGNOSTICS, DEPLOYMENTS & CONTROL PLANE AUDIT */}
      {tab === 'diagnostics' && (
        <div className="dev-stack">
          <div className="dev-section">
            <div className="dev-section-head">
              <div>
                <h2>System Self-Diagnostics</h2>
                <div className="sub">
                  Pemeriksaan keamanan &amp; infrastruktur non-destruktif (setiap eksekusi tercatat di audit trail).
                </div>
              </div>
              <button
                type="button"
                className="btn"
                disabled={loadingDiag}
                onClick={() => void loadDiagnosticsAndHistory(true)}
              >
                {loadingDiag ? 'Menjalankan…' : 'Jalankan Diagnostics'}
              </button>
            </div>

            {!diagnostics ? (
              <div className="dok-empty-note">
                Klik <b>Jalankan Diagnostics</b> untuk memeriksa konektivitas DB, trigger append-only, RLS tabel inti,
                kunci enkripsi at-rest, R2, PDF engine, dan CORS/Proxy.
              </div>
            ) : (
              <>
                <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                  <span className="bd g">Lulus: {diagnostics.summary.pass}</span>
                  <span className="bd a">Peringatan: {diagnostics.summary.warn}</span>
                  <span className="bd err-pill">Gagal: {diagnostics.summary.fail}</span>
                  <span className="bd s">Dilewati: {diagnostics.summary.skip}</span>
                  <span className="sub" style={{ marginLeft: 'auto' }}>
                    Durasi {diagnostics.summary.durationMs} ms · {formatDateTime(diagnostics.generatedAt)}
                  </span>
                </div>

                <div className="dev-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Kategori</th>
                        <th>Pemeriksaan</th>
                        <th>Status</th>
                        <th>Hasil</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diagnostics.checks.map((c) => (
                        <tr key={c.id}>
                          <td>{c.category}</td>
                          <td><strong>{c.name}</strong></td>
                          <td>
                            <span className={statusBadgeClass(c.status)}>{statusLabel(c.status)}</span>
                          </td>
                          <td>{c.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Riwayat Boot &amp; Deployment ({deployments.length})</h2>
              <span className="sub">Sumber: {deploymentsSource || '—'}</span>
            </div>
            {deployments.length === 0 ? (
              <div className="dok-empty-note">Belum ada catatan deployment tersimpan.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Waktu Boot</th>
                      <th>Versi / Commit</th>
                      <th>Runtime</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deployments.map((d) => (
                      <tr key={d.id}>
                        <td><code>{d.id}</code></td>
                        <td>{formatDateTime(d.startedAt)}</td>
                        <td>v{d.appVersion} · <code>{d.gitCommit.slice(0, 10)}</code></td>
                        <td>{d.environment} ({d.nodeVersion})</td>
                        <td><span className={statusBadgeClass(d.status)}>{d.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dev-section">
            <div className="dev-section-head">
              <div>
                <h2>Control Plane Audit Trail (Append-Only)</h2>
                <div className="sub">
                  Catatan aktivitas Developer Console yang dilindungi trigger database (tidak dapat diubah/dihapus).
                </div>
              </div>
              <span className="sub">Sumber: {auditSource || '—'}</span>
            </div>
            {auditLogs.length === 0 ? (
              <div className="dok-empty-note">Belum ada catatan audit Control Plane.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Aktor</th>
                      <th>Aksi</th>
                      <th>Risiko</th>
                      <th>Metadata Tersanitasi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((a) => (
                      <tr key={a.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(a.createdAt)}</td>
                        <td><strong>{a.actor}</strong></td>
                        <td><code>{a.action}</code></td>
                        <td><span className="bd s">{a.riskLevel}</span></td>
                        <td>
                          <code style={{ fontSize: 11.5 }}>{JSON.stringify(a.meta)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB FASE BERIKUTNYA (Jujur, tanpa data dummy + tautan cepat ke halaman existing) */}
      {tab !== 'overview' && tab !== 'diagnostics' && (
        <div className="dev-section">
          <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
          <div className="dok-empty-note" style={{ marginTop: 10 }}>
            Modul ini dijadwalkan pada <b>{TABS.find((t) => t.id === tab)?.phase}</b> sesuai blueprint bertahap
            Developer Console. Tidak ada data simulasi atau dummy yang ditampilkan.
          </div>

          {tab === 'security' && (
            <div className="row" style={{ gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
              <button type="button" className="btn o" onClick={() => goTo('keamanan-auth')}>
                Buka Keamanan Auth (2FA, JIT &amp; Akses Perusahaan)
              </button>
              <button type="button" className="btn o" onClick={() => goTo('buat-akun')}>
                Buka Manajemen Akun
              </button>
              <button type="button" className="btn o" onClick={() => goTo('online-users')}>
                Buka User Online
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
