// Panel System Operations: toggle Maintenance Mode, pembersihan berkas temp, dan status backup.
import { useState } from 'react'
import { AlertBanner } from '../../components/ui/AlertBanner'
import {
  fetchSystemOperations,
  runStorageCleanup,
  toggleMaintenanceMode,
} from '../../services/devConsoleService'
import { fmtBytes, fmtTime } from './formatters'
import { useDevPanelLoader } from './useDevPanelLoader'

export function SystemOperationsPanel({
  active,
  refreshSeq = 0,
}: {
  active: boolean
  refreshSeq?: number
}) {
  const [maintMessage, setMaintMessage] = useState('')
  const [maintReason, setMaintReason] = useState('')
  const [maintConfirm, setMaintConfirm] = useState('')
  const [savingMaint, setSavingMaint] = useState(false)
  const [cleanReason, setCleanReason] = useState('')
  const [cleanConfirm, setCleanConfirm] = useState('')
  const [cleaning, setCleaning] = useState(false)
  const [msg, setMsg] = useState('')

  const { data, loading, err, setErr, reload } = useDevPanelLoader(
    fetchSystemOperations,
    active,
    refreshSeq,
    'Gagal memuat System Operations.',
    (result) => setMaintMessage(result.maintenance?.message || '')
  )

  async function handleToggleMaintenance(nextEnabled: boolean) {
    if (savingMaint) return
    setSavingMaint(true)
    setErr('')
    setMsg('')
    try {
      await toggleMaintenanceMode({
        enabled: nextEnabled,
        message: maintMessage,
        reason: maintReason,
        confirmPhrase: maintConfirm,
      })
      setMsg(
        `Maintenance Mode ${nextEnabled ? 'DIAKTIFKAN' : 'DINONAKTIFKAN'} dan dicatat di dev_audit_logs.`
      )
      setMaintConfirm('')
      setMaintReason('')
      await reload()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal mengubah Maintenance Mode.')
    } finally {
      setSavingMaint(false)
    }
  }

  async function handleCleanup(execute: boolean) {
    if (cleaning) return
    setCleaning(true)
    setErr('')
    setMsg('')
    try {
      const json = await runStorageCleanup({
        execute,
        reason: cleanReason,
        confirmPhrase: cleanConfirm,
      })
      setMsg(
        execute
          ? `Pembersihan selesai: ${json.deletedCount} item temp dihapus dan dicatat di dev_audit_logs.`
          : `Dry-run: ditemukan ${json.candidateCount} berkas temp (${fmtBytes(json.totalBytes ?? 0)}).`
      )
      if (execute) {
        setCleanConfirm('')
        setCleanReason('')
      }
      await reload()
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
              <h2>Maintenance Mode (Bypass Khusus DEV)</h2>
              <span className={data.maintenance.enabled ? 'bd err-pill' : 'bd g'}>
                {data.maintenance.enabled ? 'AKTIF (503 Non-DEV)' : 'NONAKTIF (Normal)'}
              </span>
            </div>
            <div
              className="row"
              style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}
            >
              <label style={{ flex: '2 1 240px', margin: 0 }}>
                Pesan Pemeliharaan
                <input value={maintMessage} onChange={(e) => setMaintMessage(e.target.value)} />
              </label>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib (Audit)
                <input
                  value={maintReason}
                  onChange={(e) => setMaintReason(e.target.value)}
                  placeholder="Min. 5 karakter"
                />
              </label>
              <label style={{ flex: '1 1 200px', margin: 0 }}>
                Ketik: TOGGLE_MAINTENANCE_MODE
                <input
                  value={maintConfirm}
                  onChange={(e) => setMaintConfirm(e.target.value)}
                  placeholder="TOGGLE_MAINTENANCE_MODE"
                />
              </label>
              <button
                type="button"
                className={data.maintenance.enabled ? 'btn' : 'btn danger-solid'}
                disabled={
                  savingMaint ||
                  maintReason.trim().length < 5 ||
                  maintConfirm.trim() !== 'TOGGLE_MAINTENANCE_MODE'
                }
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
                Kandidat temp: <b>{data.storageCleanup.candidateCount}</b> (
                {fmtBytes(data.storageCleanup.totalBytes)})
              </span>
            </div>
            <div className="sub" style={{ marginBottom: 10 }}>
              {data.storageCleanup.scope}
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <button
                type="button"
                className="btn o"
                disabled={cleaning}
                onClick={() => void handleCleanup(false)}
              >
                Scan Dry-Run
              </button>
              <label style={{ flex: '1 1 180px', margin: 0 }}>
                Alasan Wajib
                <input
                  value={cleanReason}
                  onChange={(e) => setCleanReason(e.target.value)}
                  placeholder="Min. 5 karakter"
                />
              </label>
              <label style={{ flex: '1 1 190px', margin: 0 }}>
                Ketik: CLEANUP_TEMP_STORAGE
                <input
                  value={cleanConfirm}
                  onChange={(e) => setCleanConfirm(e.target.value)}
                  placeholder="CLEANUP_TEMP_STORAGE"
                />
              </label>
              <button
                type="button"
                className="btn danger-solid"
                disabled={
                  cleaning ||
                  cleanReason.trim().length < 5 ||
                  cleanConfirm.trim() !== 'CLEANUP_TEMP_STORAGE'
                }
                onClick={() => void handleCleanup(true)}
              >
                Bersihkan Temp
              </button>
            </div>
            <div className="sub" style={{ marginTop: 14 }}>
              Backup DB: <b>{data.backupRecovery.database.provider}</b> (
              {data.backupRecovery.database.status}) — {data.backupRecovery.database.detail}
            </div>
            <div className="sub" style={{ marginTop: 4 }}>
              Storage: <b>{data.backupRecovery.objectStorage.provider}</b> (
              {data.backupRecovery.objectStorage.status}) —{' '}
              {data.backupRecovery.objectStorage.detail}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
