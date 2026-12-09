// Komponen popover terpusat untuk antrean permintaan masuk & dokumen arsip yang disetujui.
import type { ArchiveDocumentItem, ArchiveIncomingRequest } from '../../archiveClient'
import { FloatingMenu } from '../../components/FloatingMenu'
import type { FloatingMenuPos } from '../../components/floatingMenuPosition'
import { IconCheck, IconClose, IconDownload } from '../../components/ActionIcons'

export interface IncomingRequestEntry {
  doc: ArchiveDocumentItem
  req: ArchiveIncomingRequest
}

interface ArchiveNotificationPopoverProps {
  open: boolean
  pos: FloatingMenuPos | null
  onClose: () => void
  pendingIncoming: IncomingRequestEntry[]
  unreadApproved: ArchiveDocumentItem[]
  busyActionId: string
  onResolveRequest: (
    doc: ArchiveDocumentItem,
    requestId: string,
    requesterName: string,
    status: 'approved' | 'rejected'
  ) => void
  onDownloadApproved: (doc: ArchiveDocumentItem) => void
  onSelectDoc: (doc: ArchiveDocumentItem) => void
  onMarkAllApprovedRead: () => void
}

export function ArchiveNotificationPopover({
  open,
  pos,
  onClose,
  pendingIncoming,
  unreadApproved,
  busyActionId,
  onResolveRequest,
  onDownloadApproved,
  onSelectDoc,
  onMarkAllApprovedRead,
}: ArchiveNotificationPopoverProps) {
  const hasAny = pendingIncoming.length > 0 || unreadApproved.length > 0

  return (
    <FloatingMenu open={open} pos={pos} onClose={onClose} minWidth={330}>
      <div className="arsip-notif-wrap" role="region" aria-label="Notifikasi Persetujuan Arsip">
        <div className="arsip-notif-head">
          <span>Notifikasi Persetujuan</span>
          {unreadApproved.length > 0 && (
            <button
              type="button"
              className="dash-link-btn"
              style={{ fontSize: 11.5 }}
              onClick={onMarkAllApprovedRead}
            >
              Tandai dibaca
            </button>
          )}
        </div>

        {!hasAny ? (
          <div className="arsip-notif-empty">Semua notifikasi persetujuan sudah bersih.</div>
        ) : (
          <div className="arsip-notif-list">
            {pendingIncoming.length > 0 && (
              <div className="arsip-notif-section">
                <div className="arsip-notif-sec-label">
                  Permintaan Masuk ({pendingIncoming.length})
                </div>
                {pendingIncoming.map(({ doc, req }) => {
                  const isBusy = busyActionId === req.id
                  return (
                    <div key={req.id} className="arsip-notif-row">
                      <button
                        type="button"
                        className="arsip-notif-main"
                        onClick={() => onSelectDoc(doc)}
                        title={`Pratinjau ${doc.title}`}
                      >
                        <span className="arsip-notif-title">{doc.title}</span>
                        <span className="arsip-notif-meta">
                          <b>{req.requesterName}</b> ({req.requesterRole.toUpperCase()})
                          {req.note ? ` · "${req.note}"` : ''}
                        </span>
                      </button>
                      <div className="row" style={{ gap: 4, flex: 'none' }}>
                        <button
                          type="button"
                          className="btn icon"
                          style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
                          disabled={isBusy}
                          data-tip="Setujui"
                          aria-label={`Setujui permintaan ${req.requesterName}`}
                          onClick={() => onResolveRequest(doc, req.id, req.requesterName, 'approved')}
                        >
                          <IconCheck size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn o danger icon"
                          style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
                          disabled={isBusy}
                          data-tip="Tolak"
                          aria-label={`Tolak permintaan ${req.requesterName}`}
                          onClick={() => onResolveRequest(doc, req.id, req.requesterName, 'rejected')}
                        >
                          <IconClose size={13} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {unreadApproved.length > 0 && (
              <div className="arsip-notif-section">
                <div className="arsip-notif-sec-label">
                  Disetujui &amp; Siap Diunduh ({unreadApproved.length})
                </div>
                {unreadApproved.map((doc) => {
                  const isBusy = busyActionId === doc.id
                  return (
                    <div key={doc.id} className="arsip-notif-row">
                      <button
                        type="button"
                        className="arsip-notif-main"
                        onClick={() => onSelectDoc(doc)}
                        title={`Pratinjau ${doc.title}`}
                      >
                        <span className="arsip-notif-title">{doc.title}</span>
                        <span className="arsip-notif-meta">
                          Disetujui oleh <b>{doc.authorName}</b>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn icon"
                        style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7, flex: 'none' }}
                        disabled={isBusy}
                        data-tip="Unduh (.docx)"
                        aria-label={`Unduh ${doc.title}`}
                        onClick={() => onDownloadApproved(doc)}
                      >
                        <IconDownload size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </FloatingMenu>
  )
}
