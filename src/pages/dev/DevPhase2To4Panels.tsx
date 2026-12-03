// Panel UI Modular untuk Developer Console Fase 2 (Observability), Fase 3 (Infrastructure & Dev Tools),
// dan Fase 4 (Security Center). Menggunakan desain Open-Canvas tanpa data dummy.
import { useCallback, useEffect, useState } from 'react'
import { getApiBase } from '../../apiBase'
import { goTo } from '../../router'

type PanelKind = 'observability' | 'infrastructure' | 'devtools' | 'security'

interface Props {
  kind: PanelKind
  active: boolean
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d)
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/* ==================== FASE 2: OBSERVABILITY ==================== */
interface ObservabilityData {
  generatedAt: string
  logs: Array<{ id: string; timestamp: string; level: string; source: string; message: string }>
  errors: Array<{
    fingerprint: string
    source: string
    message: string
    context: string
    count: number
    lastSeenAt: string
  }>
  profiler: Array<{
    method: string
    route: string
    count: number
    errorCount: number
    avgMs: number
    p50Ms: number
    p95Ms: number
    maxMs: number
    lastStatus: number
  }>
  pdfQueue: {
    engine: string
    activeOrQueued: number
    maxQueue: number
    completed: number
    failed: number
    lastDurationMs: number | null
    lastError: string | null
  }
  backgroundTasks: Array<{
    name: string
    intervalMs: number
    status: string
    runCount: number
    lastRunAt: string
    detail: string
  }>
}

function ObservabilityPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<ObservabilityData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/observability?limit=60`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as ObservabilityData)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat telemetry.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  return (
    <div className="dev-stack">
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>Observability — Runtime Telemetry (In-Memory Ring Buffer)</h2>
            <div className="sub">
              {data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat metrik runtime...'}
            </div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void load()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <div className="alert err">{err}</div>}
        {data && (
          <div className="dev-kpi-grid" style={{ marginTop: 12 }}>
            <div className="dev-kpi">
              <div className="dev-kpi-lbl">PDF Job Queue</div>
              <div className="dev-kpi-val">
                {data.pdfQueue.activeOrQueued} / {data.pdfQueue.maxQueue}
              </div>
              <div className="dev-kpi-sub">
                Engine: {data.pdfQueue.engine} · Selesai {data.pdfQueue.completed} · Gagal {data.pdfQueue.failed}
              </div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-lbl">Route Terpantau</div>
              <div className="dev-kpi-val">{data.profiler.length}</div>
              <div className="dev-kpi-sub">Profiler P50 / P95 latensi API</div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-lbl">Fingerprint Error</div>
              <div className="dev-kpi-val">{data.errors.length}</div>
              <div className="dev-kpi-sub">Tergrup otomatis &amp; tersanitasi</div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-lbl">Background Tasks</div>
              <div className="dev-kpi-val">{data.backgroundTasks.length}</div>
              <div className="dev-kpi-sub">Timer periodik aktif di proses Node</div>
            </div>
          </div>
        )}
      </div>

      {data && (
        <>
          <div className="dev-section">
            <h2>Performance Profiler (P50 / P95 per Route API)</h2>
            {data.profiler.length === 0 ? (
              <div className="dok-empty-note">Belum ada sampel request API tercatat.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Method &amp; Route</th>
                      <th>Hits</th>
                      <th>5xx</th>
                      <th>P50</th>
                      <th>P95</th>
                      <th>Max</th>
                      <th>Last</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.profiler.map((r) => (
                      <tr key={`${r.method}-${r.route}`}>
                        <td><code>{r.method} {r.route}</code></td>
                        <td>{r.count}</td>
                        <td>{r.errorCount}</td>
                        <td>{r.p50Ms} ms</td>
                        <td><strong>{r.p95Ms} ms</strong></td>
                        <td>{r.maxMs} ms</td>
                        <td><span className={r.lastStatus >= 500 ? 'bd err-pill' : r.lastStatus >= 400 ? 'bd a' : 'bd g'}>{r.lastStatus}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dev-section">
            <h2>Error Tracker (Grouped by Fingerprint)</h2>
            {data.errors.length === 0 ? (
              <div className="dok-empty-note">Tidak ada error runtime yang tercatat pada sesi server ini.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Fingerprint</th>
                      <th>Sumber</th>
                      <th>Pesan Tersanitasi</th>
                      <th>Jumlah</th>
                      <th>Terakhir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.errors.map((e) => (
                      <tr key={e.fingerprint}>
                        <td><code>{e.fingerprint}</code></td>
                        <td>{e.source}</td>
                        <td>{e.message}</td>
                        <td><strong>{e.count}</strong></td>
                        <td>{fmtTime(e.lastSeenAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dev-section">
            <h2>Application Logs ({data.logs.length})</h2>
            {data.logs.length === 0 ? (
              <div className="dok-empty-note">Belum ada log peringatan/error di ring buffer.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Level</th>
                      <th>Sumber</th>
                      <th>Pesan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.logs.map((l) => (
                      <tr key={l.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtTime(l.timestamp)}</td>
                        <td><span className={l.level === 'error' ? 'bd err-pill' : l.level === 'warn' ? 'bd a' : 'bd s'}>{l.level}</span></td>
                        <td><code>{l.source}</code></td>
                        <td>{l.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/* ==================== FASE 3A: INFRASTRUCTURE INSPECTOR ==================== */
interface InfraData {
  generatedAt: string
  postgres: {
    status: string
    detail?: string
    error?: string
    databaseBytes?: number
    connections?: { total_conns: number; active_conns: number; idle_conns: number }
    tables?: Array<{ name: string; approxRows: number; seqScans: number; idxScans: number; totalBytes: number }>
  }
  storage: {
    status: string
    detail?: string
    error?: string
    prefixes: Array<{ prefix: string; objectCount: number; totalBytes: number; truncated: boolean }>
  }
  cache: {
    inMemory: { sessions: number; onlineUsers: number; loginLockouts: number; aiRateLimits: number }
    externalRedis: { status: string; detail: string }
  }
  env: {
    publicVars: Array<{ key: string; configured: boolean; value: string }>
    secretFlags: Array<{ key: string; configured: boolean; status: string }>
  }
  webhooks: { status: string; detail: string }
  apiCatalog: Array<{ method: string; path: string; auth: string; plane: string; description: string }>
}

function InfrastructurePanel({ active }: { active: boolean }) {
  const [data, setData] = useState<InfraData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/infrastructure`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as InfraData)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat infrastructure inspector.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  return (
    <div className="dev-stack">
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>Infrastructure Inspector (Read-Only · Zero Content Leakage)</h2>
            <div className="sub">
              {data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat metadata infrastruktur...'}
            </div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void load()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <div className="alert err">{err}</div>}
      </div>

      {data && (
        <>
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>PostgreSQL Metadata Inspector</h2>
              <span className={data.postgres.status === 'healthy' ? 'bd g' : 'bd s'}>{data.postgres.status}</span>
            </div>
            {data.postgres.status !== 'healthy' ? (
              <div className="dok-empty-note">{data.postgres.detail || data.postgres.error}</div>
            ) : (
              <>
                <div className="sub" style={{ marginBottom: 10 }}>
                  Ukuran DB: <b>{fmtBytes(data.postgres.databaseBytes || 0)}</b> · Koneksi:{' '}
                  <b>{data.postgres.connections?.active_conns || 0} aktif</b> / {data.postgres.connections?.total_conns || 0} total
                </div>
                <div className="dev-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Tabel</th>
                        <th>Est. Baris</th>
                        <th>Ukuran</th>
                        <th>Seq Scan</th>
                        <th>Idx Scan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.postgres.tables || []).map((t) => (
                        <tr key={t.name}>
                          <td><code>{t.name}</code></td>
                          <td>{t.approxRows}</td>
                          <td>{fmtBytes(t.totalBytes)}</td>
                          <td>{t.seqScans}</td>
                          <td>{t.idxScans}</td>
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
              <h2>Cloudflare R2 Prefix Stats &amp; Cache</h2>
              <span className={data.storage.status === 'healthy' ? 'bd g' : 'bd s'}>{data.storage.status}</span>
            </div>
            {data.storage.prefixes.length === 0 ? (
              <div className="dok-empty-note">{data.storage.detail || data.storage.error}</div>
            ) : (
              <div className="dev-table-wrap" style={{ marginBottom: 14 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Prefix</th>
                      <th>Jumlah Objek</th>
                      <th>Total Ukuran</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.storage.prefixes.map((p) => (
                      <tr key={p.prefix}>
                        <td><code>{p.prefix}</code></td>
                        <td>{p.objectCount}{p.truncated ? '+' : ''}</td>
                        <td>{fmtBytes(p.totalBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="sub">
              In-Memory Cache: Sessions <b>{data.cache.inMemory.sessions}</b> · Online{' '}
              <b>{data.cache.inMemory.onlineUsers}</b> · Login Lockouts{' '}
              <b>{data.cache.inMemory.loginLockouts}</b> · AI Rate Limits{' '}
              <b>{data.cache.inMemory.aiRateLimits}</b>
            </div>
            <div className="sub" style={{ marginTop: 6 }}>
              Redis: <span className="bd s">{data.cache.externalRedis.status}</span> {data.cache.externalRedis.detail} ·
              Webhook: <span className="bd s">{data.webhooks.status}</span> {data.webhooks.detail}
            </div>
          </div>

          <div className="dev-section">
            <h2>Environment Allowlist Inspector (Zero Secret Exposure)</h2>
            <div className="dev-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Variable</th>
                    <th>Tipe</th>
                    <th>Nilai / Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.env.publicVars.map((v) => (
                    <tr key={v.key}>
                      <td><code>{v.key}</code></td>
                      <td>Non-Secret</td>
                      <td><code>{v.value}</code></td>
                    </tr>
                  ))}
                  {data.env.secretFlags.map((s) => (
                    <tr key={s.key}>
                      <td><code>{s.key}</code></td>
                      <td>Secret (Mask)</td>
                      <td><span className={s.configured ? 'bd g' : 'bd s'}>{s.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="dev-section">
            <h2>API Route Catalog ({data.apiCatalog.length})</h2>
            <div className="dev-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Path</th>
                    <th>Auth</th>
                    <th>Plane</th>
                    <th>Deskripsi</th>
                  </tr>
                </thead>
                <tbody>
                  {data.apiCatalog.map((r) => (
                    <tr key={`${r.method}-${r.path}`}>
                      <td><code>{r.method}</code></td>
                      <td><code>{r.path}</code></td>
                      <td><span className={r.auth === 'dev' ? 'bd b' : 'bd s'}>{r.auth}</span></td>
                      <td>{r.plane}</td>
                      <td>{r.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/* ==================== FASE 3B: DEV TOOLS ==================== */
interface DevToolsData {
  generatedAt: string
  featureFlags: {
    source: string
    items: Array<{ key: string; enabled: boolean; description: string; scope: string; updatedAt: string; updatedBy: string }>
  }
  migrations: {
    status: string
    detail?: string
    items: Array<{ file: string; applied: boolean | null; appliedAt: string | null }>
  }
  runtime: {
    appVersion: string
    nodeVersion: string
    platform: string
    pdfEngine: string
    pdfVersion: string
    dependencies: Array<{ name: string; version: string }>
  }
  schedulers: Array<{ name: string; intervalMs: number; status: string; runCount: number; lastRunAt: string; detail: string }>
  releaseNotes: Array<{ version: string; title: string; summary: string }>
}

function DevToolsPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<DevToolsData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const [flagKey, setFlagKey] = useState('')
  const [flagEnabled, setFlagEnabled] = useState(true)
  const [flagScope, setFlagScope] = useState('global')
  const [flagDesc, setFlagDesc] = useState('')
  const [flagReason, setFlagReason] = useState('')
  const [flagConfirm, setFlagConfirm] = useState('')
  const [savingFlag, setSavingFlag] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/tools`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as DevToolsData)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat Dev Tools.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  async function handleSaveFlag() {
    setSavingFlag(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/tools/feature-flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: flagKey,
          enabled: flagEnabled,
          scope: flagScope,
          description: flagDesc,
          reason: flagReason,
          confirmPhrase: flagConfirm,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setMsg(`Feature flag "${flagKey}" diperbarui dan tercatat di dev_audit_logs.`)
      setFlagConfirm('')
      setFlagReason('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan feature flag.')
    } finally {
      setSavingFlag(false)
    }
  }

  return (
    <div className="dev-stack">
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>Development Tools — Feature Flags, Migrations &amp; Dependencies</h2>
            <div className="sub">{data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}</div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void load()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <div className="alert err">{err}</div>}
        {msg && <div className="alert ok">{msg}</div>}
      </div>

      {data && (
        <>
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Feature Flags ({data.featureFlags.source})</h2>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
              <label style={{ flex: '1 1 160px', margin: 0 }}>
                Key Flag
                <input value={flagKey} onChange={(e) => setFlagKey(e.target.value)} placeholder="mis. dashboard.beta" />
              </label>
              <label style={{ flex: '0 0 110px', margin: 0 }}>
                Status
                <select value={flagEnabled ? '1' : '0'} onChange={(e) => setFlagEnabled(e.target.value === '1')}>
                  <option value="1">Aktif</option>
                  <option value="0">Nonaktif</option>
                </select>
              </label>
              <label style={{ flex: '0 0 110px', margin: 0 }}>
                Scope
                <select value={flagScope} onChange={(e) => setFlagScope(e.target.value)}>
                  <option value="global">Global</option>
                  <option value="nkp">NKP</option>
                  <option value="phl">PHL</option>
                </select>
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Deskripsi
                <input value={flagDesc} onChange={(e) => setFlagDesc(e.target.value)} placeholder="Keterangan singkat" />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib (Audit)
                <input value={flagReason} onChange={(e) => setFlagReason(e.target.value)} placeholder="Min. 5 karakter" />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Ketik: TOGGLE_FEATURE_FLAG
                <input value={flagConfirm} onChange={(e) => setFlagConfirm(e.target.value)} placeholder="TOGGLE_FEATURE_FLAG" />
              </label>
              <button type="button" className="btn p" disabled={savingFlag} onClick={() => void handleSaveFlag()}>
                {savingFlag ? 'Menyimpan...' : 'Simpan Flag'}
              </button>
            </div>

            {data.featureFlags.items.length === 0 ? (
              <div className="dok-empty-note">Belum ada feature flag tersimpan.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Key</th>
                      <th>Status</th>
                      <th>Scope</th>
                      <th>Deskripsi</th>
                      <th>Diubah</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.featureFlags.items.map((f) => (
                      <tr key={f.key}>
                        <td><code>{f.key}</code></td>
                        <td><span className={f.enabled ? 'bd g' : 'bd s'}>{f.enabled ? 'Aktif' : 'Nonaktif'}</span></td>
                        <td>{f.scope}</td>
                        <td>{f.description || '—'}</td>
                        <td>{f.updatedBy} · {fmtTime(f.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Migration Monitor (`db/*.sql`)</h2>
              <span className={data.migrations.status === 'healthy' ? 'bd g' : 'bd s'}>{data.migrations.status}</span>
            </div>
            {data.migrations.detail && <div className="sub" style={{ marginBottom: 8 }}>{data.migrations.detail}</div>}
            <div className="dev-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>File Migrasi</th>
                    <th>Status</th>
                    <th>Diterapkan</th>
                  </tr>
                </thead>
                <tbody>
                  {data.migrations.items.map((m) => (
                    <tr key={m.file}>
                      <td><code>{m.file}</code></td>
                      <td>
                        <span className={m.applied === true ? 'bd g' : m.applied === false ? 'bd a' : 'bd s'}>
                          {m.applied === true ? 'Applied' : m.applied === false ? 'Pending' : 'Disk Only'}
                        </span>
                      </td>
                      <td>{fmtTime(m.appliedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="dev-section">
            <h2>Runtime &amp; Dependencies</h2>
            <div className="sub" style={{ marginBottom: 10 }}>
              Node <b>{data.runtime.nodeVersion}</b> · {data.runtime.platform} · PDF Engine:{' '}
              <b>{data.runtime.pdfEngine}</b> {data.runtime.pdfVersion ? `(${data.runtime.pdfVersion})` : ''}
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {data.runtime.dependencies.map((d) => (
                <span key={d.name} className="bd s">{d.name}@{d.version}</span>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/* ==================== FASE 4: SECURITY CENTER ==================== */
interface SecurityData {
  generatedAt: string
  securityEvents: Array<{
    id: string
    timestamp: string
    type: string
    actor: string
    pathname: string
    statusCode: number
    ipHash: string
    detail: string
  }>
  sessions: {
    source: string
    items: Array<{
      sessionRef: string
      username: string
      role: string
      clientType: string
      expiresAt: string
      isCurrentSession: boolean
    }>
  }
  jit: {
    status: string
    detail?: string
    items: Array<{
      id: string
      username: string
      companyCode: string
      requestedMinutes: number
      status: string
      isActiveNow: boolean
      elevatedUntil: string | null
    }>
  }
  activityLogs: {
    source: string
    items: Array<{ id: string; timestamp: string; actor: string; role: string; companyId: string; category: string; action: string; detail: string }>
  }
}

interface SimResult {
  computedRole: { baseRole: string; effectiveRole: string; isElevated: boolean }
  matrix: Array<{ capability: string; allowed: boolean; reason: string }>
}

function SecurityCenterPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<SecurityData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  // Revoke 2-step state
  const [revokeRef, setRevokeRef] = useState('')
  const [revokeReason, setRevokeReason] = useState('')
  const [revokeConfirm, setRevokeConfirm] = useState('')
  const [revoking, setRevoking] = useState(false)

  // Permission simulator state
  const [simGlobalRole, setSimGlobalRole] = useState('user')
  const [simBaseRole, setSimBaseRole] = useState('user')
  const [simActiveCo, setSimActiveCo] = useState('nkp')
  const [simTargetCo, setSimTargetCo] = useState('phl')
  const [simJit, setSimJit] = useState(false)
  const [simResult, setSimResult] = useState<SimResult | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/security?limit=30`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as SecurityData)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat Security Center.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  async function runSimulator() {
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/security/simulate-permission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          globalRole: simGlobalRole,
          baseRole: simBaseRole,
          activeCompanyId: simActiveCo,
          targetCompanyId: simTargetCo,
          jitActive: simJit,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setSimResult(json as SimResult)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Simulasi gagal.')
    }
  }

  async function handleRevokeSession() {
    setRevoking(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/security/sessions/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionRef: revokeRef,
          reason: revokeReason,
          confirmPhrase: revokeConfirm,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setMsg(`Sesi ${json.sessionRef} (@${json.targetUsername}) dicabut dan dicatat di dev_audit_logs.`)
      setRevokeRef('')
      setRevokeReason('')
      setRevokeConfirm('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mencabut sesi.')
    } finally {
      setRevoking(false)
    }
  }

  return (
    <div className="dev-stack">
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>Security Center — Events, Sessions, Simulator &amp; Server Audit Trail</h2>
            <div className="sub">{data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}</div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn o" onClick={() => goTo('keamanan-auth')}>Keamanan Auth →</button>
            <button type="button" className="btn o" onClick={() => goTo('buat-akun')}>Buat Akun →</button>
            <button type="button" className="btn o" disabled={loading} onClick={() => void load()}>
              {loading ? 'Memuat...' : 'Muat Ulang'}
            </button>
          </div>
        </div>
        {err && <div className="alert err">{err}</div>}
        {msg && <div className="alert ok">{msg}</div>}
      </div>

      {/* Permission Simulator */}
      <div className="dev-section">
        <h2>Permission Simulator (Dry-Run `server/security.mjs`)</h2>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
          <label style={{ flex: '0 0 120px', margin: 0 }}>
            Global Role
            <select value={simGlobalRole} onChange={(e) => setSimGlobalRole(e.target.value)}>
              <option value="user">user</option>
              <option value="admin">admin</option>
              <option value="dev">dev</option>
            </select>
          </label>
          <label style={{ flex: '0 0 130px', margin: 0 }}>
            Company Role
            <select value={simBaseRole} onChange={(e) => setSimBaseRole(e.target.value)}>
              <option value="user">user</option>
              <option value="admin">admin</option>
              <option value="dev">dev</option>
            </select>
          </label>
          <label style={{ flex: '0 0 110px', margin: 0 }}>
            Aktif
            <select value={simActiveCo} onChange={(e) => setSimActiveCo(e.target.value)}>
              <option value="nkp">NKP</option>
              <option value="phl">PHL</option>
            </select>
          </label>
          <label style={{ flex: '0 0 110px', margin: 0 }}>
            Target Data
            <select value={simTargetCo} onChange={(e) => setSimTargetCo(e.target.value)}>
              <option value="nkp">NKP</option>
              <option value="phl">PHL</option>
              <option value="shared">Shared</option>
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: '0 4px 6px' }}>
            <input type="checkbox" checked={simJit} onChange={(e) => setSimJit(e.target.checked)} />
            <span>JIT Aktif</span>
          </label>
          <button type="button" className="btn p" onClick={() => void runSimulator()}>
            Simulasikan
          </button>
        </div>

        {simResult && (
          <div className="dev-table-wrap" style={{ marginTop: 12 }}>
            <div className="sub" style={{ marginBottom: 6 }}>
              Effective Role: <b>{simResult.computedRole.effectiveRole.toUpperCase()}</b>{' '}
              {simResult.computedRole.isElevated ? '(JIT Elevated)' : ''}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Kapabilitas</th>
                  <th>Keputusan</th>
                  <th>Keterangan</th>
                </tr>
              </thead>
              <tbody>
                {simResult.matrix.map((m) => (
                  <tr key={m.capability}>
                    <td>{m.capability}</td>
                    <td><span className={m.allowed ? 'bd g' : 'bd err-pill'}>{m.allowed ? 'IZINKAN' : 'TOLAK'}</span></td>
                    <td>{m.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data && (
        <>
          {/* Session Inspector + Revoke 2 Langkah */}
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Session Inspector ({data.sessions.items.length} aktif · {data.sessions.source})</h2>
            </div>
            <div className="dev-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Ref Sesi</th>
                    <th>User</th>
                    <th>Role</th>
                    <th>Client</th>
                    <th>Kedaluwarsa</th>
                    <th>Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.items.map((s) => (
                    <tr key={s.sessionRef}>
                      <td><code>{s.sessionRef}</code> {s.isCurrentSession && <span className="bd b">Sesi Ini</span>}</td>
                      <td><strong>{s.username}</strong></td>
                      <td>{s.role}</td>
                      <td>{s.clientType}</td>
                      <td>{fmtTime(s.expiresAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '3px 8px', fontSize: 11.5, minHeight: 'auto' }}
                          onClick={() => setRevokeRef(s.sessionRef)}
                        >
                          Pilih Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {revokeRef && (
              <div className="alert warn" style={{ marginTop: 12 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>
                  Konfirmasi 2 Langkah — Cabut Sesi <code>{revokeRef}</code>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <label style={{ flex: '1 1 200px', margin: 0 }}>
                    Alasan Wajib (min. 5 karakter)
                    <input value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} placeholder="Mis. sesi mencurigakan" />
                  </label>
                  <label style={{ flex: '1 1 180px', margin: 0 }}>
                    Ketik: REVOKE_SESSION
                    <input value={revokeConfirm} onChange={(e) => setRevokeConfirm(e.target.value)} placeholder="REVOKE_SESSION" />
                  </label>
                  <button type="button" className="btn danger-solid" disabled={revoking} onClick={() => void handleRevokeSession()}>
                    {revoking ? 'Mencabut...' : 'Cabut Sesi'}
                  </button>
                  <button type="button" className="btn o" onClick={() => setRevokeRef('')}>Batal</button>
                </div>
              </div>
            )}
          </div>

          {/* Security Event Viewer */}
          <div className="dev-section">
            <h2>Security Event Viewer ({data.securityEvents.length})</h2>
            {data.securityEvents.length === 0 ? (
              <div className="dok-empty-note">Belum ada event keamanan (401/403/429/revoke) tercatat.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Tipe</th>
                      <th>Route</th>
                      <th>HTTP</th>
                      <th>IP Hash</th>
                      <th>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.securityEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtTime(ev.timestamp)}</td>
                        <td><span className="bd a">{ev.type}</span></td>
                        <td><code>{ev.pathname}</code></td>
                        <td>{ev.statusCode}</td>
                        <td><code>{ev.ipHash || '—'}</code></td>
                        <td>{ev.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Server Audit Trail */}
          <div className="dev-section">
            <h2>Server Activity Audit Trail ({data.activityLogs.source})</h2>
            {data.activityLogs.items.length === 0 ? (
              <div className="dok-empty-note">Belum ada catatan aktivitas di server.</div>
            ) : (
              <div className="dev-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Aktor</th>
                      <th>Perusahaan</th>
                      <th>Aksi</th>
                      <th>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.activityLogs.items.map((a) => (
                      <tr key={a.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtTime(a.timestamp)}</td>
                        <td><strong>{a.actor}</strong> ({a.role})</td>
                        <td>{a.companyId.toUpperCase()}</td>
                        <td>{a.action}</td>
                        <td>{a.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function DevPhase2To4Panels({ kind, active }: Props) {
  if (kind === 'observability') return <ObservabilityPanel active={active} />
  if (kind === 'infrastructure') return <InfrastructurePanel active={active} />
  if (kind === 'devtools') return <DevToolsPanel active={active} />
  return <SecurityCenterPanel active={active} />
}
