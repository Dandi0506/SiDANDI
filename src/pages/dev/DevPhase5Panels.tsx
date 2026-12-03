// Panel UI Modular untuk Developer Console Fase 5:
// 1. AI Laboratory (Model Registry, Prompt Playground terisolasi, Token & Latency Monitor, AI Regression Test, RAG Status)
// 2. System Operations (Maintenance Mode + bypass DEV, Storage Temp Cleanup Dry-Run -> Confirm, Backup & Recovery Status)
import { useCallback, useEffect, useState } from 'react'
import { getApiBase } from '../../apiBase'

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

/* ==================== AI LABORATORY PANEL ==================== */
interface AiLabData {
  generatedAt: string
  registry: {
    activeProvider: string
    activeModel: string
    configured: boolean
    endpointHost: string
    supportedProviders: Array<{ id: string; label: string; envVars: string[] }>
  }
  ragInspector: { status: string; detail: string }
  metrics: {
    totalCalls: number
    avgLatencyMs: number
    totalPromptTokens: number
    totalCompletionTokens: number
    errorCount: number
  }
  traces: {
    source: string
    items: Array<{
      id: string
      createdAt: string
      mode: string
      model: string
      promptTokens: number
      completionTokens: number
      latencyMs: number
      hasAction: boolean
      status: string
    }>
  }
  regressionCases: Array<{ id: string; name: string; mode: string; prompt: string }>
}

interface RegressionResult {
  provider: string
  model: string
  summary: { total: number; pass: number; fail: number }
  results: Array<{ id: string; name: string; passed: boolean; latencyMs: number; reason: string; preview: string }>
}

export function AiLabPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<AiLabData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const [systemPrompt, setSystemPrompt] = useState(
    'Anda adalah asisten AI uji coba SiDANDI dalam mode sandbox terisolasi. Jawab ringkas dalam Bahasa Indonesia.'
  )
  const [prompt, setPrompt] = useState('')
  const [runningPlay, setRunningPlay] = useState(false)
  const [playResult, setPlayResult] = useState<{
    provider: string
    model: string
    reply: string
    latencyMs: number
    usage: { promptTokens: number; completionTokens: number }
  } | null>(null)

  const [runningReg, setRunningReg] = useState(false)
  const [regResult, setRegResult] = useState<RegressionResult | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/ai-lab?limit=40`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as AiLabData)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat AI Laboratory.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  async function handleRunPlayground() {
    setRunningPlay(true)
    setErr('')
    setPlayResult(null)
    try {
      const res = await fetch(`${getApiBase()}/api/dev/ai-lab/playground`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemPrompt, prompt, mode: 'playground' }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setPlayResult(json)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Playground gagal dijalankan.')
    } finally {
      setRunningPlay(false)
    }
  }

  async function handleRunRegression() {
    setRunningReg(true)
    setErr('')
    setRegResult(null)
    try {
      const res = await fetch(`${getApiBase()}/api/dev/ai-lab/regression`, { method: 'POST' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setRegResult(json as RegressionResult)
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Regression test gagal.')
    } finally {
      setRunningReg(false)
    }
  }

  return (
    <div className="dev-stack">
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>AI Laboratory — Model Registry &amp; Token Telemetry</h2>
            <div className="sub">{data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}</div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void load()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <div className="alert err">{err}</div>}
        {data && (
          <>
            <div className="dev-kpi-grid" style={{ marginTop: 12 }}>
              <div className="dev-kpi">
                <div className="dev-kpi-lbl">Provider Aktif</div>
                <div className="dev-kpi-val">{data.registry.activeProvider}</div>
                <div className="dev-kpi-sub">
                  Model: <code>{data.registry.activeModel}</code> ·{' '}
                  <span className={data.registry.configured ? 'bd g' : 'bd s'}>
                    {data.registry.configured ? 'Terkonfigurasi' : 'Belum Aktif'}
                  </span>
                </div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-lbl">Total Trace AI</div>
                <div className="dev-kpi-val">{data.metrics.totalCalls}</div>
                <div className="dev-kpi-sub">Error: {data.metrics.errorCount} · Sumber: {data.traces.source}</div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-lbl">Rata-rata Latensi</div>
                <div className="dev-kpi-val">{data.metrics.avgLatencyMs} ms</div>
                <div className="dev-kpi-sub">Metadata saja (tanpa simpan isi chat)</div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-lbl">Total Token (Prompt / Output)</div>
                <div className="dev-kpi-val">
                  {data.metrics.totalPromptTokens} / {data.metrics.totalCompletionTokens}
                </div>
                <div className="dev-kpi-sub">
                  RAG: <span className="bd s">{data.ragInspector.status}</span>
                </div>
              </div>
            </div>
            <div className="sub" style={{ marginTop: 10 }}>
              RAG Inspector: {data.ragInspector.detail}
            </div>
          </>
        )}
      </div>

      {/* Prompt Playground Terisolasi */}
      <div className="dev-section">
        <h2>Prompt Playground (Sandbox Terisolasi dari Data Produksi)</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
          <label style={{ margin: 0 }}>
            System Prompt
            <textarea rows={2} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} />
          </label>
          <label style={{ margin: 0 }}>
            Prompt Uji
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Contoh: Buatkan contoh poin pengalaman kerja konsultan supervisi jalan secara ringkas."
            />
          </label>
          <div>
            <button type="button" className="btn p" disabled={runningPlay || !prompt.trim()} onClick={() => void handleRunPlayground()}>
              {runningPlay ? 'Menjalankan...' : 'Jalankan Playground'}
            </button>
          </div>
        </div>
        {playResult && (
          <div className="alert ok" style={{ marginTop: 12 }}>
            <div className="sub" style={{ marginBottom: 6 }}>
              <b>{playResult.provider}:{playResult.model}</b> · {playResult.latencyMs} ms · Token:{' '}
              {playResult.usage.promptTokens} in / {playResult.usage.completionTokens} out
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{playResult.reply}</div>
          </div>
        )}
      </div>

      {/* AI Regression Test Suite */}
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>AI Evaluation &amp; Regression Test Suite</h2>
            <div className="sub">Menguji Bahasa Indonesia formal, format JSON, dan penolakan akses lintas perusahaan.</div>
          </div>
          <button type="button" className="btn o" disabled={runningReg} onClick={() => void handleRunRegression()}>
            {runningReg ? 'Menguji...' : 'Jalankan Regression Suite'}
          </button>
        </div>
        {regResult && (
          <div className="dev-table-wrap" style={{ marginTop: 10 }}>
            <div className="sub" style={{ marginBottom: 6 }}>
              Model: <b>{regResult.provider}:{regResult.model}</b> · Lulus{' '}
              <b>{regResult.summary.pass}/{regResult.summary.total}</b>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Kasus Uji</th>
                  <th>Status</th>
                  <th>Latensi</th>
                  <th>Catatan</th>
                </tr>
              </thead>
              <tbody>
                {regResult.results.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong></td>
                    <td><span className={r.passed ? 'bd g' : 'bd err-pill'}>{r.passed ? 'PASS' : 'FAIL'}</span></td>
                    <td>{r.latencyMs} ms</td>
                    <td>{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Token & Latency Trace Table */}
      {data && (
        <div className="dev-section">
          <h2>Token &amp; Latency Traces ({data.traces.items.length})</h2>
          {data.traces.items.length === 0 ? (
            <div className="dok-empty-note">Belum ada trace eksekusi AI tercatat.</div>
          ) : (
            <div className="dev-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Waktu</th>
                    <th>Mode</th>
                    <th>Model</th>
                    <th>Token (In/Out)</th>
                    <th>Latensi</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.traces.items.map((t) => (
                    <tr key={t.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{fmtTime(t.createdAt)}</td>
                      <td>{t.mode}</td>
                      <td><code>{t.model}</code></td>
                      <td>{t.promptTokens} / {t.completionTokens}</td>
                      <td>{t.latencyMs} ms</td>
                      <td><span className={t.status === 'ok' ? 'bd g' : 'bd err-pill'}>{t.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ==================== SYSTEM OPERATIONS PANEL ==================== */
interface OpsData {
  generatedAt: string
  maintenance: { enabled: boolean; message: string; updatedAt: string | null; updatedBy: string }
  storageCleanup: { scope: string; tmpDirName: string; candidateCount: number; totalBytes: number }
  backupRecovery: {
    database: { provider: string; status: string; detail: string }
    objectStorage: { provider: string; status: string; detail: string }
  }
}

export function SystemOperationsPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<OpsData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const [maintMessage, setMaintMessage] = useState('')
  const [maintReason, setMaintReason] = useState('')
  const [maintConfirm, setMaintConfirm] = useState('')
  const [savingMaint, setSavingMaint] = useState(false)

  const [cleanReason, setCleanReason] = useState('')
  const [cleanConfirm, setCleanConfirm] = useState('')
  const [cleaning, setCleaning] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/operations`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setData(json as OpsData)
      setMaintMessage(json.maintenance?.message || '')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat System Operations.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && !data) void load()
  }, [active, data, load])

  async function handleToggleMaintenance(nextEnabled: boolean) {
    setSavingMaint(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/operations/maintenance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextEnabled,
          message: maintMessage,
          reason: maintReason,
          confirmPhrase: maintConfirm,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setMsg(`Maintenance Mode ${nextEnabled ? 'DIAKTIFKAN' : 'DINONAKTIFKAN'} dan dicatat di dev_audit_logs.`)
      setMaintConfirm('')
      setMaintReason('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah Maintenance Mode.')
    } finally {
      setSavingMaint(false)
    }
  }

  async function handleCleanup(execute: boolean) {
    setCleaning(true)
    setErr('')
    setMsg('')
    try {
      const res = await fetch(`${getApiBase()}/api/dev/operations/storage-cleanup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          execute,
          reason: cleanReason,
          confirmPhrase: cleanConfirm,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`)
      setMsg(
        execute
          ? `Pembersihan selesai: ${json.deletedCount} item temp dihapus dan dicatat di dev_audit_logs.`
          : `Dry-run: ditemukan ${json.candidateCount} berkas temp (${fmtBytes(json.totalBytes)}).`
      )
      if (execute) {
        setCleanConfirm('')
        setCleanReason('')
      }
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Storage cleanup gagal.')
    } finally {
      setCleaning(false)
    }
  }

  return (
    <div className="dev-stack" style={{ marginTop: 18 }}>
      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>System Operations — Maintenance Mode &amp; Storage Cleanup</h2>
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
              <h2>Maintenance Mode (Bypass Khusus DEV)</h2>
              <span className={data.maintenance.enabled ? 'bd err-pill' : 'bd g'}>
                {data.maintenance.enabled ? 'AKTIF (503 Non-DEV)' : 'NONAKTIF (Normal)'}
              </span>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
              <label style={{ flex: '2 1 240px', margin: 0 }}>
                Pesan Pemeliharaan
                <input value={maintMessage} onChange={(e) => setMaintMessage(e.target.value)} />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib (Audit)
                <input value={maintReason} onChange={(e) => setMaintReason(e.target.value)} placeholder="Min. 5 karakter" />
              </label>
              <label style={{ flex: '1 1 200px', margin: 0 }}>
                Ketik: TOGGLE_MAINTENANCE_MODE
                <input value={maintConfirm} onChange={(e) => setMaintConfirm(e.target.value)} placeholder="TOGGLE_MAINTENANCE_MODE" />
              </label>
              <button
                type="button"
                className={data.maintenance.enabled ? 'btn p' : 'btn danger-solid'}
                disabled={savingMaint}
                onClick={() => void handleToggleMaintenance(!data.maintenance.enabled)}
              >
                {savingMaint
                  ? 'Memproses...'
                  : data.maintenance.enabled
                    ? 'Nonaktifkan Maintenance'
                    : 'Aktifkan Maintenance'}
              </button>
            </div>
          </div>

          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Storage Temp Cleanup &amp; Backup Status</h2>
              <span className="sub">
                Kandidat temp: <b>{data.storageCleanup.candidateCount}</b> ({fmtBytes(data.storageCleanup.totalBytes)})
              </span>
            </div>
            <div className="sub" style={{ marginBottom: 10 }}>{data.storageCleanup.scope}</div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <button type="button" className="btn o" disabled={cleaning} onClick={() => void handleCleanup(false)}>
                Scan Dry-Run
              </button>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib
                <input value={cleanReason} onChange={(e) => setCleanReason(e.target.value)} placeholder="Min. 5 karakter" />
              </label>
              <label style={{ flex: '1 1 190px', margin: 0 }}>
                Ketik: CLEANUP_TEMP_STORAGE
                <input value={cleanConfirm} onChange={(e) => setCleanConfirm(e.target.value)} placeholder="CLEANUP_TEMP_STORAGE" />
              </label>
              <button type="button" className="btn danger-solid" disabled={cleaning} onClick={() => void handleCleanup(true)}>
                Bersihkan Temp
              </button>
            </div>
            <div className="sub" style={{ marginTop: 14 }}>
              Backup DB: <b>{data.backupRecovery.database.provider}</b> ({data.backupRecovery.database.status}) — {data.backupRecovery.database.detail}
            </div>
            <div className="sub" style={{ marginTop: 4 }}>
              Storage: <b>{data.backupRecovery.objectStorage.provider}</b> ({data.backupRecovery.objectStorage.status}) — {data.backupRecovery.objectStorage.detail}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
