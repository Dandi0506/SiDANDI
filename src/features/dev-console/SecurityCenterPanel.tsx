// Panel Security Center: simulator hak akses, inspector sesi aktif, pencabutan sesi, dan event keamanan.
import { useState } from 'react'
import { AlertBanner } from '../../components/ui/AlertBanner'
import { goTo } from '../../router'
import {
  fetchSecurityCenter,
  revokeDevSession,
  simulatePermission,
} from '../../services/devConsoleService'
import { fmtTime } from './formatters'
import type { SimResult } from './types'
import { useDevPanelLoader } from './useDevPanelLoader'

export function SecurityCenterPanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const { data, loading, err, setErr, reload } = useDevPanelLoader(
    (signal) => fetchSecurityCenter(30, signal),
    active,
    refreshSeq,
    'Gagal memuat Security Center.'
  )
  const [msg, setMsg] = useState('')

  const [revokeRef, setRevokeRef] = useState('')
  const [revokeReason, setRevokeReason] = useState('')
  const [revokeConfirm, setRevokeConfirm] = useState('')
  const [revoking, setRevoking] = useState(false)

  const [simGlobalRole, setSimGlobalRole] = useState('user')
  const [simBaseRole, setSimBaseRole] = useState('user')
  const [simActiveCo, setSimActiveCo] = useState('nkp')
  const [simTargetCo, setSimTargetCo] = useState('phl')
  const [simJit, setSimJit] = useState(false)
  const [simulating, setSimulating] = useState(false)
  const [simResult, setSimResult] = useState<SimResult | null>(null)

  async function runSimulator() {
    if (simulating) return
    setSimulating(true)
    setErr('')
    try {
      const json = await simulatePermission({
        globalRole: simGlobalRole,
        baseRole: simBaseRole,
        activeCompanyId: simActiveCo,
        targetCompanyId: simTargetCo,
        jitActive: simJit,
      })
      setSimResult(json)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Simulasi gagal.')
    } finally {
      setSimulating(false)
    }
  }

  async function handleRevokeSession() {
    if (revoking) return
    setRevoking(true)
    setErr('')
    setMsg('')
    try {
      const json = await revokeDevSession({
        sessionRef: revokeRef,
        reason: revokeReason,
        confirmPhrase: revokeConfirm,
      })
      setMsg(
        `Sesi ${json.sessionRef} (@${json.targetUsername}) dicabut dan dicatat di dev_audit_logs.`
      )
      setRevokeRef('')
      setRevokeReason('')
      setRevokeConfirm('')
      await reload()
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
            <div className="sub">
              {data ? `Diperbarui ${fmtTime(data.generatedAt)}` : 'Memuat...'}
            </div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn o" onClick={() => goTo('keamanan-auth')}>
              Keamanan Auth →
            </button>
            <button type="button" className="btn o" onClick={() => goTo('buat-akun')}>
              Buat Akun →
            </button>
            <button type="button" className="btn o" disabled={loading} onClick={() => void reload()}>
              {loading ? 'Memuat...' : 'Muat Ulang'}
            </button>
          </div>
        </div>
        {err && <AlertBanner tone="err">{err}</AlertBanner>}
        {msg && <AlertBanner tone="ok">{msg}</AlertBanner>}
      </div>

      <div className="dev-section">
        <h2>Permission Simulator (Simulasi Hak Akses)</h2>
        <div
          className="row"
          style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}
        >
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
          <button
            type="button"
            className="btn"
            disabled={simulating}
            onClick={() => void runSimulator()}
          >
            {simulating ? 'Menyimulasikan...' : 'Simulasikan'}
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
                    <td>
                      <span className={m.allowed ? 'bd g' : 'bd err-pill'}>
                        {m.allowed ? 'IZINKAN' : 'TOLAK'}
                      </span>
                    </td>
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
          <div className="dev-section">
            <div className="dev-section-head">
              <h2>
                Session Inspector ({data.sessions.items.length} aktif · {data.sessions.source})
              </h2>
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
                      <td>
                        <code>{s.sessionRef}</code>{' '}
                        {s.isCurrentSession && <span className="bd b">Sesi Ini</span>}
                      </td>
                      <td>
                        <strong>{s.username}</strong>
                      </td>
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

            {revokeRef &&
              (() => {
                const selectedRevokeSession = data.sessions.items.find(
                  (s) => s.sessionRef === revokeRef
                )
                const isRevokingSelf = Boolean(selectedRevokeSession?.isCurrentSession)
                const canConfirmRevoke =
                  !revoking &&
                  revokeReason.trim().length >= 5 &&
                  revokeConfirm.trim() === 'REVOKE_SESSION'
                return (
                  <AlertBanner tone="warn" style={{ marginTop: 12 }}>
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>
                      Konfirmasi 2 Langkah — Cabut Sesi <code>{revokeRef}</code>
                    </div>
                    {isRevokingSelf && (
                      <div style={{ marginBottom: 8, fontWeight: 600 }}>
                        Peringatan: Ini adalah sesi login Anda yang sedang aktif. Mencabut sesi ini
                        akan langsung mengeluarkan Anda dari aplikasi.
                      </div>
                    )}
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                      <label style={{ flex: '1 1 200px', margin: 0 }}>
                        Alasan Wajib (min. 5 karakter)
                        <input
                          value={revokeReason}
                          onChange={(e) => setRevokeReason(e.target.value)}
                          placeholder="Mis. sesi mencurigakan"
                        />
                      </label>
                      <label style={{ flex: '1 1 180px', margin: 0 }}>
                        Ketik: REVOKE_SESSION
                        <input
                          value={revokeConfirm}
                          onChange={(e) => setRevokeConfirm(e.target.value)}
                          placeholder="REVOKE_SESSION"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn danger-solid"
                        disabled={!canConfirmRevoke}
                        onClick={() => void handleRevokeSession()}
                      >
                        {revoking ? 'Mencabut...' : 'Cabut Sesi'}
                      </button>
                      <button
                        type="button"
                        className="btn o"
                        disabled={revoking}
                        onClick={() => setRevokeRef('')}
                      >
                        Batal
                      </button>
                    </div>
                  </AlertBanner>
                )
              })()}
          </div>

          <div className="dev-section">
            <h2>Security Event Viewer ({data.securityEvents.length})</h2>
            {data.securityEvents.length === 0 ? (
              <div className="dok-empty-note">
                Belum ada event keamanan (401/403/429/revoke) tercatat.
              </div>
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
                        <td>
                          <span className="bd a">{ev.type}</span>
                        </td>
                        <td>
                          <code>{ev.pathname}</code>
                        </td>
                        <td>{ev.statusCode}</td>
                        <td>
                          <code>{ev.ipHash || '—'}</code>
                        </td>
                        <td>{ev.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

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
                        <td>
                          <strong>{a.actor}</strong> ({a.role})
                        </td>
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
