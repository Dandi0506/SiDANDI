import { useCallback, useEffect, useState } from 'react'
import { IconRefresh } from '../components/ActionIcons'
import type { AuthSession } from '../components/LoginPage'
import {
  fetchDevAuditLogs,
  fetchDevDeployments,
  fetchDevDiagnostics,
  fetchDevOverview,
} from '../services/devConsoleService'
import {
  formatDateTime,
  formatUptime,
  statusBadgeClass,
  statusLabel,
} from '../features/dev-console/formatters'
import type {
  DeploymentItem,
  DevAuditItem,
  DevTab,
  DiagnosticsResponse,
  OverviewResponse,
} from '../features/dev-console/types'
import { ObservabilityPanel } from '../features/dev-console/ObservabilityPanel'
import { InfrastructurePanel } from '../features/dev-console/InfrastructurePanel'
import { DevToolsPanel } from '../features/dev-console/DevToolsPanel'
import { SecurityCenterPanel } from '../features/dev-console/SecurityCenterPanel'
import { AiLabPanel } from '../features/dev-console/AiLabPanel'
import { SystemOperationsPanel } from '../features/dev-console/SystemOperationsPanel'

interface Props {
  active: boolean
  session: AuthSession | null
}

const TABS: Array<{ id: DevTab; label: string; phase?: string }> = [
  { id: 'overview', label: 'Overview & Health' },
  { id: 'diagnostics', label: 'Diagnostics & Deployments' },
  { id: 'observability', label: 'Observability' },
  { id: 'infrastructure', label: 'Infrastructure' },
  { id: 'security', label: 'Security Center' },
  { id: 'devtools', label: 'Dev Tools & Ops' },
  { id: 'ai-lab', label: 'AI Laboratory' },
]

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
  const [refreshSeq, setRefreshSeq] = useState(0)

  const isDev = session?.role === 'dev'

  const loadOverview = useCallback(
    async (forceRefresh = false, signal?: AbortSignal) => {
      if (!isDev) return
      setLoadingOverview(true)
      setErrorMsg('')
      try {
        const data = await fetchDevOverview(forceRefresh, signal)
        if (signal?.aborted) return
        setOverview(data)
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) return
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat status sistem.')
      } finally {
        if (!signal?.aborted) setLoadingOverview(false)
      }
    },
    [isDev]
  )

  const loadDiagnosticsAndHistory = useCallback(
    async (runDiag = false, signal?: AbortSignal) => {
      if (!isDev) return
      setLoadingDiag(true)
      setErrorMsg('')
      try {
        const [diagData, depData, audData] = await Promise.all([
          runDiag ? fetchDevDiagnostics(signal) : Promise.resolve(null),
          fetchDevDeployments(20, signal).catch(() => null),
          fetchDevAuditLogs(30, signal).catch(() => null),
        ])
        if (signal?.aborted) return
        if (diagData) {
          setDiagnostics(diagData)
        }
        if (depData?.ok) {
          setDeployments(depData.items ?? [])
          setDeploymentsSource(depData.source || '')
        }
        if (audData?.ok) {
          setAuditLogs(audData.items ?? [])
          setAuditSource(audData.source || '')
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) return
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat diagnostics.')
      } finally {
        if (!signal?.aborted) setLoadingDiag(false)
      }
    },
    [isDev]
  )

  useEffect(() => {
    if (!active || !isDev || overview) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void loadOverview(false, controller.signal)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, isDev, overview, loadOverview])

  useEffect(() => {
    if (!active || !isDev || tab !== 'diagnostics' || deployments.length > 0) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void loadDiagnosticsAndHistory(false, controller.signal)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, isDev, tab, deployments.length, loadDiagnosticsAndHistory])

  if (!isDev) {
    return (
      <section id="dev-console" className={active ? 'on' : undefined}>
        <div className="dok-callout err" role="alert">
          Forbidden: Halaman Control Plane ini hanya tersedia bagi role DEV.
        </div>
      </section>
    )
  }

  return (
    <section id="dev-console" className={active ? 'on' : undefined}>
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
        <div className="row" style={{ marginLeft: 'auto', gap: 6, flexShrink: 0 }}>
          {overview && (
            <span className={statusBadgeClass(overview.overallStatus)}>
              Sistem: {statusLabel(overview.overallStatus)}
            </span>
          )}
          <button
            type="button"
            className="btn o icon"
            style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
            data-tip="Muat Ulang Data"
            title="Muat ulang metrik console"
            aria-label="Muat ulang metrik console"
            disabled={loadingOverview || loadingDiag}
            onClick={() => {
              if (tab === 'overview') void loadOverview(true)
              else if (tab === 'diagnostics') void loadDiagnosticsAndHistory(false)
              else setRefreshSeq((n) => n + 1)
            }}
          >
            <IconRefresh size={14} />
          </button>
        </div>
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
            loadingOverview ? (
              <div role="status" aria-label="Memuat metrik kesehatan sistem" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="dev-kpi-grid">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="dev-kpi">
                      <span className="skel-shimmer" style={{ display: 'block', width: '48%', height: 10, borderRadius: 4 }} />
                      <span className="skel-shimmer" style={{ display: 'block', width: '62%', height: 16, borderRadius: 5, marginTop: 4 }} />
                      <span className="skel-shimmer" style={{ display: 'block', width: '78%', height: 10, borderRadius: 4, marginTop: 3 }} />
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {[0, 1, 2, 3].map((r) => (
                    <span key={r} className="skel-shimmer" style={{ display: 'block', width: `${88 - r * 7}%`, height: 13, borderRadius: 5 }} />
                  ))}
                </div>
              </div>
            ) : (
              <div className="dok-empty-note">Belum ada data kesehatan sistem.</div>
            )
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
                        <td>
                          <strong>
                            AI Runtime (
                            {overview.components.ai.provider === 'gemini'
                              ? 'Gemini'
                              : overview.components.ai.provider === 'openai_compat'
                                ? 'OpenAI-Compat'
                                : 'Ollama'}
                            )
                          </strong>
                        </td>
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

      {tab === 'observability' && <ObservabilityPanel active={active} refreshSeq={refreshSeq} />}
      {tab === 'infrastructure' && <InfrastructurePanel active={active} refreshSeq={refreshSeq} />}
      {tab === 'security' && <SecurityCenterPanel active={active} refreshSeq={refreshSeq} />}

      {/* TAB DEV TOOLS & SYSTEM OPERATIONS (FASE 3 + FASE 5) */}
      {tab === 'devtools' && (
        <>
          <DevToolsPanel active={active} refreshSeq={refreshSeq} />
          <SystemOperationsPanel active={active} refreshSeq={refreshSeq} />
        </>
      )}

      {/* TAB FASE 5: AI LABORATORY */}
      {tab === 'ai-lab' && <AiLabPanel active={active} refreshSeq={refreshSeq} />}
    </section>
  )
}
