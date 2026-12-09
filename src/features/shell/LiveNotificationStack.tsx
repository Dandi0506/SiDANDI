// Komponen presentasi murni untuk daftar notifikasi live arsip & persetujuan aplikasi.
import type { Page } from '../../router'

export interface LiveToastNotification {
  id: string
  kind: 'approved' | 'incoming'
  title: string
  body: string
  targetPage?: Page
}

export interface LiveNotificationStackProps {
  items: LiveToastNotification[]
  onDismiss: (id: string) => void
  onNavigate: (item: LiveToastNotification) => void
}

export function LiveNotificationStack({
  items,
  onDismiss,
  onNavigate,
}: LiveNotificationStackProps) {
  if (items.length === 0) return null

  return (
    <div className="live-toast-stack noprint" aria-live="polite" aria-atomic="false">
      {items.map((toast) => (
        <div key={toast.id} className={`live-toast ${toast.kind}`} role="status">
          <div className="live-toast-head">
            <strong>{toast.title}</strong>
            <button
              type="button"
              className="live-toast-close"
              aria-label="Tutup notifikasi"
              onClick={() => onDismiss(toast.id)}
            >
              ×
            </button>
          </div>
          <div className="live-toast-body">{toast.body}</div>
          <div className="live-toast-actions">
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => onNavigate(toast)}
            >
              {toast.targetPage === 'keamanan-auth'
                ? 'Buka Keamanan Auth'
                : toast.targetPage === 'profil'
                  ? 'Buka Profil'
                  : 'Buka Arsip'}
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
