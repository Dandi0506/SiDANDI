// Komponen presentasi murni untuk panel Riwayat Versi Dokumen (Snapshot).
import { IconRestore, IconTrash } from '../../components/ActionIcons'
import { TRIGGER_LABELS, type DocumentSnapshotItem } from './types'

export interface DocumentSnapshotsPanelProps {
  snapshots: DocumentSnapshotItem[]
  snapshotNotice: string
  showAllSnapshots: boolean
  onDismissNotice: () => void
  onRequestClearAll: () => void
  onRestoreSnapshot: (snap: DocumentSnapshotItem) => void
  onDeleteSnapshot: (id: string) => void
  onToggleShowAll: () => void
}

export function DocumentSnapshotsPanel({
  snapshots,
  snapshotNotice,
  showAllSnapshots,
  onDismissNotice,
  onRequestClearAll,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onToggleShowAll,
}: DocumentSnapshotsPanelProps) {
  const visibleSnapshots = showAllSnapshots ? snapshots : snapshots.slice(0, 10)

  return (
    <details className="dok-history-disclosure noprint" open={Boolean(snapshotNotice)}>
      <summary className="dok-history-summary">
        <div>
          <span className="dok-history-chev" aria-hidden="true">▸</span>
          <b>Riwayat Versi Dokumen</b>
          <span style={{ fontSize: 12, color: 'var(--mut)', marginLeft: 8 }}>
            {snapshots.length} snapshot tersimpan
          </span>
        </div>

        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          {snapshots.length > 0 && (
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 11.5, minHeight: 'auto' }}
              onClick={(e) => {
                e.preventDefault()
                onRequestClearAll()
              }}
            >
              Bersihkan Riwayat
            </button>
          )}
        </div>
      </summary>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
        <div style={{ fontSize: 12, color: 'var(--mut)' }}>
          Tersimpan otomatis saat cetak atau unduh. Klik <b>Muat Ulang</b> untuk mengembalikan
          template dan seluruh isian dokumen ke versi tersebut.
        </div>

        {snapshotNotice && (
          <div
            className="dok-callout ok"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span>{snapshotNotice}</span>
            <button
              type="button"
              onClick={onDismissNotice}
              aria-label="Tutup pemberitahuan"
              style={{
                background: 'none',
                border: 'none',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              ✕
            </button>
          </div>
        )}

        {snapshots.length === 0 ? (
          <div className="dok-empty-note">
            Belum ada snapshot dokumen. Tekan <b>Simpan DOCX (.docx)</b>, <b>Cetak</b>, atau{' '}
            <b>+ Snapshot</b> untuk merekam konfigurasi dokumen pertama.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: 12.5,
                textAlign: 'left',
              }}
            >
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--bd)',
                    color: 'var(--mut)',
                    fontSize: 11.5,
                  }}
                >
                  <th style={{ padding: '9px 8px' }}>ID &amp; Waktu</th>
                  <th style={{ padding: '9px 8px' }}>Dokumen &amp; Folder</th>
                  <th style={{ padding: '9px 8px' }}>Aksi</th>
                  <th style={{ padding: '9px 8px' }}>Isian</th>
                  <th style={{ padding: '9px 8px' }}>Oleh</th>
                  <th style={{ padding: '9px 8px', textAlign: 'right' }}>Pulihkan</th>
                </tr>
              </thead>
              <tbody>
                {visibleSnapshots.map((snap) => (
                  <tr key={snap.id} style={{ borderBottom: '1px solid var(--bd)' }}>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 700 }}>{snap.id}</div>
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--mut)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {snap.createdAt}
                      </div>
                    </td>
                    <td style={{ padding: '9px 8px' }}>
                      <div style={{ fontWeight: 600 }}>{snap.fileName}</div>
                      <div style={{ fontSize: 11, color: 'var(--mut)' }}>
                        {snap.jenis} / {snap.folder} · {snap.projectName}
                      </div>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: 'var(--ac)',
                        }}
                      >
                        {TRIGGER_LABELS[snap.trigger] ?? snap.trigger}
                      </span>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap', color: 'var(--mut)' }}>
                      {snap.filledFieldsCount} field
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <strong>{snap.actor}</strong>{' '}
                      <span style={{ fontSize: 11, color: 'var(--mut)' }}>({snap.role})</span>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn o icon accent"
                          title="Muat ulang versi ini"
                          aria-label="Muat ulang versi ini"
                          onClick={() => onRestoreSnapshot(snap)}
                        >
                          <IconRestore />
                        </button>
                        <button
                          type="button"
                          className="btn o icon danger"
                          onClick={() => onDeleteSnapshot(snap.id)}
                          title="Hapus riwayat versi ini"
                          aria-label="Hapus riwayat versi ini"
                        >
                          <IconTrash />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {snapshots.length > 10 && (
              <div style={{ marginTop: 8, display: 'flex', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn o"
                  style={{ fontSize: 12, padding: '4px 12px', minHeight: 'auto' }}
                  onClick={onToggleShowAll}
                >
                  {showAllSnapshots
                    ? 'Tampilkan 10 Terbaru'
                    : `Tampilkan Semua (${snapshots.length} snapshot)`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  )
}
