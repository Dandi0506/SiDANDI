// Panel AI Laboratory: telemetri token, playground terisolasi, dan regression test suite.
import { useState } from 'react'
import { AlertBanner } from '../../components/ui/AlertBanner'
import { fetchAiLab, runAiPlayground, runAiRegression } from '../../services/devConsoleService'
import { fmtTime } from './formatters'
import type { PlaygroundResult, RegressionResult } from './types'
import { useDevPanelLoader } from './useDevPanelLoader'

export function AiLabPanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const { data, loading, err, setErr, reload } = useDevPanelLoader(
    (signal) => fetchAiLab(40, signal),
    active,
    refreshSeq,
    'Gagal memuat AI Laboratory.'
  )

  const [systemPrompt, setSystemPrompt] = useState(
    'Anda adalah asisten AI uji coba SiDANDI dalam mode sandbox terisolasi. Jawab ringkas dalam Bahasa Indonesia.'
  )
  const [prompt, setPrompt] = useState('')
  const [runningPlay, setRunningPlay] = useState(false)
  const [playResult, setPlayResult] = useState<PlaygroundResult | null>(null)
  const [runningReg, setRunningReg] = useState(false)
  const [regResult, setRegResult] = useState<RegressionResult | null>(null)

  async function handleRunPlayground() {
    if (runningPlay) return
    setRunningPlay(true)
    setErr('')
    setPlayResult(null)
    try {
      const json = await runAiPlayground({ systemPrompt, prompt, mode: 'playground' })
      setPlayResult(json)
      await reload()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Playground gagal dijalankan.')
    } finally {
      setRunningPlay(false)
    }
  }

  async function handleRunRegression() {
    if (runningReg) return
    setRunningReg(true)
    setErr('')
    setRegResult(null)
    try {
      const json = await runAiRegression()
      setRegResult(json)
      await reload()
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
            <div className="sub">
              {data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}
            </div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void reload()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <AlertBanner tone="err">{err}</AlertBanner>}
        {data && (
          <>
            <div className="dev-kpi-grid" style={{ marginTop: 12 }}>
              <div className="dev-kpi">
                <div className="dev-kpi-label">Provider Aktif</div>
                <div className="dev-kpi-val">{data.registry.activeProvider}</div>
                <div className="dev-kpi-sub">
                  Model: <code>{data.registry.activeModel}</code> ·{' '}
                  <span className={data.registry.configured ? 'bd g' : 'bd s'}>
                    {data.registry.configured ? 'Terkonfigurasi' : 'Belum Aktif'}
                  </span>
                </div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-label">Total Trace AI</div>
                <div className="dev-kpi-val">{data.metrics.totalCalls}</div>
                <div className="dev-kpi-sub">
                  Error: {data.metrics.errorCount} · Sumber: {data.traces.source}
                </div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-label">Rata-rata Latensi</div>
                <div className="dev-kpi-val">{data.metrics.avgLatencyMs} ms</div>
                <div className="dev-kpi-sub">Metadata saja (tanpa simpan isi chat)</div>
              </div>
              <div className="dev-kpi">
                <div className="dev-kpi-label">Total Token (Prompt / Output)</div>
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

      <div className="dev-section">
        <h2>Prompt Playground (Sandbox Terisolasi dari Data Produksi)</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
          <label style={{ margin: 0 }}>
            System Prompt
            <textarea
              rows={2}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
            />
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
            <button
              type="button"
              className="btn"
              disabled={runningPlay || !prompt.trim()}
              onClick={() => void handleRunPlayground()}
            >
              {runningPlay ? 'Menjalankan...' : 'Jalankan Playground'}
            </button>
          </div>
        </div>
        {playResult && (
          <AlertBanner tone="ok" style={{ marginTop: 12 }}>
            <div className="sub" style={{ marginBottom: 6 }}>
              <b>
                {playResult.provider}:{playResult.model}
              </b>{' '}
              · {playResult.latencyMs} ms · Token: {playResult.usage.promptTokens} in /{' '}
              {playResult.usage.completionTokens} out
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{playResult.reply}</div>
          </AlertBanner>
        )}
      </div>

      <div className="dev-section">
        <div className="dev-section-head">
          <div>
            <h2>AI Evaluation &amp; Regression Test Suite</h2>
            <div className="sub">
              Menguji Bahasa Indonesia formal, format JSON, dan penolakan akses lintas perusahaan.
            </div>
          </div>
          <button
            type="button"
            className="btn o"
            disabled={runningReg}
            onClick={() => void handleRunRegression()}
          >
            {runningReg ? 'Menguji...' : 'Jalankan Regression Suite'}
          </button>
        </div>
        {regResult && (
          <div className="dev-table-wrap" style={{ marginTop: 10 }}>
            <div className="sub" style={{ marginBottom: 6 }}>
              Model:{' '}
              <b>
                {regResult.provider}:{regResult.model}
              </b>{' '}
              · Lulus{' '}
              <b>
                {regResult.summary.pass}/{regResult.summary.total}
              </b>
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
                    <td>
                      <strong>{r.name}</strong>
                    </td>
                    <td>
                      <span className={r.passed ? 'bd g' : 'bd err-pill'}>
                        {r.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                    <td>{r.latencyMs} ms</td>
                    <td>{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
                      <td>
                        <code>{t.model}</code>
                      </td>
                      <td>
                        {t.promptTokens} / {t.completionTokens}
                      </td>
                      <td>{t.latencyMs} ms</td>
                      <td>
                        <span className={t.status === 'ok' ? 'bd g' : 'bd err-pill'}>
                          {t.status}
                        </span>
                      </td>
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
