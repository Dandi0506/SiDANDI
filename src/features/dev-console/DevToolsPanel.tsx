// Panel Dev Tools: manajemen feature flags, monitor migrasi SQL, dan metadata runtime.
import { useState } from 'react'
import { AlertBanner } from '../../components/ui/AlertBanner'
import { fetchDevTools, saveFeatureFlag } from '../../services/devConsoleService'
import { fmtTime } from './formatters'
import { useDevPanelLoader } from './useDevPanelLoader'

export function DevToolsPanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const { data, loading, err, setErr, reload } = useDevPanelLoader(
    fetchDevTools,
    active,
    refreshSeq,
    'Gagal memuat Dev Tools.'
  )
  const [msg, setMsg] = useState('')
  const [flagKey, setFlagKey] = useState('')
  const [flagEnabled, setFlagEnabled] = useState(true)
  const [flagScope, setFlagScope] = useState('global')
  const [flagDesc, setFlagDesc] = useState('')
  const [flagReason, setFlagReason] = useState('')
  const [flagConfirm, setFlagConfirm] = useState('')
  const [savingFlag, setSavingFlag] = useState(false)

  async function handleSaveFlag() {
    if (savingFlag) return
    setSavingFlag(true)
    setErr('')
    setMsg('')
    try {
      await saveFeatureFlag({
        key: flagKey,
        enabled: flagEnabled,
        scope: flagScope,
        description: flagDesc,
        reason: flagReason,
        confirmPhrase: flagConfirm,
      })
      setMsg(`Feature flag "${flagKey}" diperbarui dan tercatat di dev_audit_logs.`)
      setFlagConfirm('')
      setFlagReason('')
      await reload()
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
            <div className="sub">
              {data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}
            </div>
          </div>
          <button type="button" className="btn o" disabled={loading} onClick={() => void reload()}>
            {loading ? 'Memuat...' : 'Muat Ulang'}
          </button>
        </div>
        {err && <AlertBanner tone="err">{err}</AlertBanner>}
        {msg && <AlertBanner tone="ok">{msg}</AlertBanner>}
      </div>

      {data && (
        <>
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Feature Flags ({data.featureFlags.source})</h2>
            </div>
            <div
              className="row"
              style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}
            >
              <label style={{ flex: '1 1 160px', margin: 0 }}>
                Flag Key
                <input
                  value={flagKey}
                  onChange={(e) => setFlagKey(e.target.value)}
                  placeholder="mis. ai_assistant_enabled"
                />
              </label>
              <label style={{ flex: '0 0 110px', margin: 0 }}>
                Status
                <select
                  value={flagEnabled ? '1' : '0'}
                  onChange={(e) => setFlagEnabled(e.target.value === '1')}
                >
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
                <input
                  value={flagDesc}
                  onChange={(e) => setFlagDesc(e.target.value)}
                  placeholder="Keterangan singkat"
                />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib (Audit)
                <input
                  value={flagReason}
                  onChange={(e) => setFlagReason(e.target.value)}
                  placeholder="Min. 5 karakter"
                />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Ketik: TOGGLE_FEATURE_FLAG
                <input
                  value={flagConfirm}
                  onChange={(e) => setFlagConfirm(e.target.value)}
                  placeholder="TOGGLE_FEATURE_FLAG"
                />
              </label>
              <button
                type="button"
                className="btn"
                disabled={
                  savingFlag ||
                  !flagKey.trim() ||
                  flagReason.trim().length < 5 ||
                  flagConfirm.trim() !== 'TOGGLE_FEATURE_FLAG'
                }
                onClick={() => void handleSaveFlag()}
              >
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
                        <td>
                          <code>{f.key}</code>
                        </td>
                        <td>
                          <span className={f.enabled ? 'bd g' : 'bd s'}>
                            {f.enabled ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        <td>{f.scope}</td>
                        <td>{f.description || '—'}</td>
                        <td>
                          {f.updatedBy} · {fmtTime(f.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dev-section">
            <div className="dev-section-head">
              <h2>Migration Monitor (db/*.sql)</h2>
              <span className={data.migrations.status === 'healthy' ? 'bd g' : 'bd s'}>
                {data.migrations.status}
              </span>
            </div>
            {data.migrations.detail && (
              <div className="sub" style={{ marginBottom: 8 }}>
                {data.migrations.detail}
              </div>
            )}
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
                      <td>
                        <code>{m.file}</code>
                      </td>
                      <td>
                        <span
                          className={
                            m.applied === true ? 'bd g' : m.applied === false ? 'bd a' : 'bd s'
                          }
                        >
                          {m.applied === true
                            ? 'Applied'
                            : m.applied === false
                              ? 'Pending'
                              : 'Disk Only'}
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
              <b>{data.runtime.pdfEngine}</b>{' '}
              {data.runtime.pdfVersion ? `(${data.runtime.pdfVersion})` : ''}
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {data.runtime.dependencies.map((d) => (
                <span key={d.name} className="bd s">
                  {d.name}@{d.version}
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
