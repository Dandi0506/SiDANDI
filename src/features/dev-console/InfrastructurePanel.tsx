// Panel Infrastructure Inspector Developer Console: statistik DB, R2, environment allowlist, dan katalog route.
import { AlertBanner } from '../../components/ui/AlertBanner'
import { fetchInfrastructure } from '../../services/devConsoleService'
import { fmtBytes, fmtTime } from './formatters'
import { useDevPanelLoader } from './useDevPanelLoader'

export function InfrastructurePanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const { data, loading, err, reload } = useDevPanelLoader(
    fetchInfrastructure,
    active,
    refreshSeq,
    'Gagal memuat infrastructure inspector.'
  )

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
          <button type="button" className="btn o" disabled={loading} onClick={() => void reload()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <AlertBanner tone="err">{err}</AlertBanner>}
      </div>

      {data && (
        <>
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>PostgreSQL Metadata Inspector</h2>
              <span className={data.postgres.status === 'healthy' ? 'bd g' : 'bd s'}>
                {data.postgres.status}
              </span>
            </div>
            {data.postgres.status !== 'healthy' ? (
              <div className="dok-empty-note">{data.postgres.detail || data.postgres.error}</div>
            ) : (
              <>
                <div className="sub" style={{ marginBottom: 10 }}>
                  Ukuran DB: <b>{fmtBytes(data.postgres.databaseBytes || 0)}</b> · Koneksi:{' '}
                  <b>{data.postgres.connections?.active_conns || 0} aktif</b> /{' '}
                  {data.postgres.connections?.total_conns || 0} total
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
                          <td>
                            <code>{t.name}</code>
                          </td>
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
              <span className={data.storage.status === 'healthy' ? 'bd g' : 'bd s'}>
                {data.storage.status}
              </span>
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
                        <td>
                          <code>{p.prefix}</code>
                        </td>
                        <td>
                          {p.objectCount}
                          {p.truncated ? '+' : ''}
                        </td>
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
              Redis: <span className="bd s">{data.cache.externalRedis.status}</span>{' '}
              {data.cache.externalRedis.detail} · Webhook:{' '}
              <span className="bd s">{data.webhooks.status}</span> {data.webhooks.detail}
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
                      <td>
                        <code>{v.key}</code>
                      </td>
                      <td>Non-Secret</td>
                      <td>
                        <code>{v.value}</code>
                      </td>
                    </tr>
                  ))}
                  {data.env.secretFlags.map((s) => (
                    <tr key={s.key}>
                      <td>
                        <code>{s.key}</code>
                      </td>
                      <td>Secret (Mask)</td>
                      <td>
                        <span className={s.configured ? 'bd g' : 'bd s'}>{s.status}</span>
                      </td>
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
                      <td>
                        <code>{r.method}</code>
                      </td>
                      <td>
                        <code>{r.path}</code>
                      </td>
                      <td>
                        <span className={r.auth === 'dev' ? 'bd b' : 'bd s'}>{r.auth}</span>
                      </td>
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
