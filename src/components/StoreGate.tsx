import { useEffect, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { AuthSession } from './LoginPage'
import {
  STORE_EVENTS,
  dismissImport,
  findLegacyEntries,
  importLegacy,
  initStore,
  isImportDismissed,
  resetStore,
} from '../store'
import type { LegacyEntry } from '../store'

type Phase = 'loading' | 'error' | 'import' | 'ready'

const KEY_LABELS: Record<string, string> = {
  sidandi_ref_jabatan_list_v1: 'Daftar jabatan (Referensi)',
  sidandi_ref_perusahaan_list_v1: 'Daftar perusahaan (Referensi)',
  sidandi_cv_values_v1: 'Isian form CV',
  sidandi_cv_generated_docs_v1: 'Riwayat CV yang sudah dibuat',
  sidandi_referensi_values_v1: 'Isian form Referensi',
  sidandi_pq_values_v1: 'Isian form PQ',
  sidandi_invoice_values_v1: 'Isian form Invoice',
  sidandi_dokumen_custom_values: 'Isian halaman Dokumen',
  sidandi_dokumen_scoped_drafts_v2: 'Draf per dokumen',
  sidandi_dokumen_skk_summary_v2: 'Ringkasan SKK',
  sidandi_dokumen_snapshots_v1: 'Riwayat snapshot dokumen',
  sidandi_ai_threads_v1: 'Percakapan Asisten AI',
  sidandi_timesheet_v1: 'Timesheet',
}

function labelOf(key: string): string {
  const base = Object.keys(KEY_LABELS).find((p) => key === p || key.startsWith(p + ':'))
  if (!base) return key
  const rest = key.slice(base.length + 1)
  return rest ? `${KEY_LABELS[base]} (${rest})` : KEY_LABELS[base]
}

function formatBytes(chars: number): string {
  return chars < 1024 ? `${chars} B` : `${(chars / 1024).toFixed(1)} KB`
}

const centered: CSSProperties = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
}

export default function StoreGate({ session, children }: { session: AuthSession; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [legacy, setLegacy] = useState<LegacyEntry[]>([])
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [importError, setImportError] = useState('')
  const [banner, setBanner] = useState<{ type: 'conflict' | 'sync'; text: string } | null>(null)

  const username = session.username

  // Muat data dari server. Dilepas (cache dikosongkan) saat logout / ganti user.
  useEffect(() => {
    let cancelled = false
    initStore()
      .then(() => {
        if (cancelled) return
        const entries = isImportDismissed(username) ? [] : findLegacyEntries(username)
        setLegacy(entries)
        setPhase(entries.length > 0 ? 'import' : 'ready')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Gagal memuat data dari server.')
        setPhase('error')
      })
    return () => {
      cancelled = true
      resetStore()
    }
  }, [username, attempt])

  // Pemberitahuan konflik / gagal sinkron
  useEffect(() => {
    const onConflict = () =>
      setBanner({
        type: 'conflict',
        text: 'Data bersama baru saja diubah pengguna lain. Muat ulang halaman agar data terbaru tampil, lalu ulangi perubahan Anda jika perlu.',
      })
    const onError = () =>
      setBanner({ type: 'sync', text: 'Perubahan belum tersimpan ke server. Sistem akan mencoba lagi otomatis.' })
    const onOk = () => setBanner((prev) => (prev?.type === 'sync' ? null : prev))
    window.addEventListener(STORE_EVENTS.conflict, onConflict)
    window.addEventListener(STORE_EVENTS.syncError, onError)
    window.addEventListener(STORE_EVENTS.syncOk, onOk)
    return () => {
      window.removeEventListener(STORE_EVENTS.conflict, onConflict)
      window.removeEventListener(STORE_EVENTS.syncError, onError)
      window.removeEventListener(STORE_EVENTS.syncOk, onOk)
    }
  }, [])

  const retry = () => {
    setPhase('loading')
    setError('')
    setAttempt((n) => n + 1)
  }

  const runImport = async () => {
    setBusy(true)
    setImportError('')
    try {
      await importLegacy(legacy, overwrite)
      dismissImport(username)
      setPhase('ready')
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Impor gagal.')
    } finally {
      setBusy(false)
    }
  }

  if (phase === 'loading') {
    return (
      <div
        role="status"
        aria-label="Memuat ruang kerja SiDANDI"
        style={{
          minHeight: '100vh',
          padding: '20px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} style={{ padding: '8px 10px', borderLeft: '2px solid var(--bd)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="skel-shimmer" style={{ display: 'block', width: '48%', height: 14, borderRadius: 5 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '72%', height: 10, borderRadius: 4 }} />
            </div>
          ))}
        </div>
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 14 }}>
          {[0, 1, 2].map((col) => (
            <div key={col} className="card pad" style={{ gap: 12 }}>
              <span className="skel-shimmer" style={{ display: 'block', width: '42%', height: 15, borderRadius: 5 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '88%', height: 12, borderRadius: 4 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '74%', height: 12, borderRadius: 4 }} />
              <span className="skel-shimmer" style={{ display: 'block', width: '82%', height: 12, borderRadius: 4 }} />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div style={centered}>
        <div style={{ maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h1>Data tidak dapat dimuat</h1>
          <div className="alert err" role="alert">
            {error}
          </div>
          <div>
            <button type="button" className="btn" onClick={retry}>
              Coba lagi
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'import') {
    const hasServerCopy = legacy.some((e) => e.serverHas)
    return (
      <div style={centered}>
        <div style={{ width: '100%', maxWidth: 640, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <h1>Data lama ditemukan di browser ini</h1>
            <div className="sub">
              Data kerja kini disimpan di server. Impor data berikut agar bisa dipakai dari komputer mana pun.
              Salinan di browser ini tidak dihapus.
            </div>
          </div>

          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Jenis</th>
                  <th>Ukuran</th>
                  <th>Di server</th>
                </tr>
              </thead>
              <tbody>
                {legacy.map((e) => (
                  <tr key={e.key}>
                    <td>{labelOf(e.key)}</td>
                    <td>{e.scope === 'shared' ? 'Bersama' : 'Pribadi'}</td>
                    <td>{formatBytes(e.bytes)}</td>
                    <td>{e.serverHas ? 'Sudah ada' : 'Kosong'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {hasServerCopy && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}>
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              Timpa data yang sudah ada di server (jika tidak dicentang, data itu dilewati)
            </label>
          )}

          {importError && (
            <div className="alert err" role="alert">
              {importError}
            </div>
          )}

          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={runImport}>
              {busy ? 'Mengimpor…' : 'Impor ke server'}
            </button>
            <button type="button" className="btn o" disabled={busy} onClick={() => setPhase('ready')}>
              Lewati sekarang
            </button>
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={() => {
                dismissImport(username)
                setPhase('ready')
              }}
            >
              Jangan tanya lagi
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      {banner && (
        <div
          role="alert"
          className={`alert ${banner.type === 'conflict' ? 'err' : 'info'}`}
          style={{ position: 'fixed', top: 12, left: 'min(260px, 16px)', right: 12, zIndex: 60, display: 'flex', gap: 12, alignItems: 'center' }}
        >
          <span style={{ flex: 1 }}>{banner.text}</span>
          {banner.type === 'conflict' && (
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Muat ulang
            </button>
          )}
          <button type="button" className="btn o" onClick={() => setBanner(null)}>
            Tutup
          </button>
        </div>
      )}
      {children}
    </>
  )
}
