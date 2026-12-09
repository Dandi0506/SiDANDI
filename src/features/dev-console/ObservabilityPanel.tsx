// Panel Observability Developer Console: profil latensi API, pelacakan error, dan ring buffer log.
import { AlertBanner } from '../../components/ui/AlertBanner'
import { fetchObservability } from '../../services/devConsoleService'
import { fmtTime } from './formatters'
import { useDevPanelLoader } from './useDevPanelLoader'

export function ObservabilityPanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const { data, loading, err, reload } = useDevPanelLoader(
    (signal) => fetchObservability(60, signal),
    active,
    refreshSeq,
    'Gagal memuat telemetry.'
  )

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
          <button type="button" className="btn o" disabled={loading} onClick={() => void reload()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <AlertBanner tone="err">{err}</AlertBanner>}
        {data && (
          <div className="dev-kpi-grid" style={{ marginTop: 12 }}>
            <div className="dev-kpi">
              <div className="dev-kpi-label">PDF Job Queue</div>
              <div className="dev-kpi-val">
                {data.pdfQueue.activeOrQueued} / {data.pdfQueue.maxQueue}
              </div>
              <div className="dev-kpi-sub">
                Engine: {data.pdfQueue.engine} · Selesai {data.pdfQueue.completed} · Gagal{' '}
                {data.pdfQueue.failed}
              </div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-label">Route Terpantau</div>
              <div className="dev-kpi-val">{data.profiler.length}</div>
              <div className="dev-kpi-sub">Profiler P50 / P95 latensi API</div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-label">Fingerprint Error</div>
              <div className="dev-kpi-val">{data.errors.length}</div>
              <div className="dev-kpi-sub">Tergrup otomatis &amp; tersanitasi</div>
            </div>
            <div className="dev-kpi">
              <div className="dev-kpi-label">Background Tasks</div>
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
                        <td>
                          <code>
                            {r.method} {r.route}
                          </code>
                        </td>
                        <td>{r.count}</td>
                        <td>{r.errorCount}</td>
                        <td>{r.p50Ms} ms</td>
                        <td>
                          <strong>{r.p95Ms} ms</strong>
                        </td>
                        <td>{r.maxMs} ms</td>
                        <td>
                          <span
                            className={
                              r.lastStatus >= 500
                                ? 'bd err-pill'
                                : r.lastStatus >= 400
                                  ? 'bd a'
                                  : 'bd g'
                            }
                          >
                            {r.lastStatus}
                          </span>
                        </td>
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
              <div className="dok-empty-note">
                Tidak ada error runtime yang tercatat pada sesi server ini.
              </div>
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
                        <td>
                          <code>{e.fingerprint}</code>
                        </td>
                        <td>{e.source}</td>
                        <td>{e.message}</td>
                        <td>
                          <strong>{e.count}</strong>
                        </td>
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
                        <td>
                          <span
                            className={
                              l.level === 'error'
                                ? 'bd err-pill'
                                : l.level === 'warn'
                                  ? 'bd a'
                                  : 'bd s'
                            }
                          >
                            {l.level}
                          </span>
                        </td>
                        <td>
                          <code>{l.source}</code>
                        </td>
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
