// Modal konfirmasi terpadu untuk aksi krusial / destruktif di seluruh aplikasi SiDANDI.
import { useEffect } from 'react'

export type ConfirmTone = 'danger' | 'warn' | 'accent'

export interface ConfirmDialogState {
  title: string
  description: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  hideCancel?: boolean
  tone?: ConfirmTone
  onConfirm: () => void | Promise<void>
}

interface Props {
  state: ConfirmDialogState | null
  busy?: boolean
  onClose: () => void
}

export function ConfirmDialog({ state, busy = false, onClose }: Props) {
  useEffect(() => {
    if (!state) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) {
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [state, busy, onClose])

  if (!state) return null

  const tone: ConfirmTone = state.tone ?? 'danger'
  const confirmClass =
    tone === 'danger' ? 'btn danger-solid' : tone === 'warn' ? 'btn warn-cta' : 'btn'

  return (
    <div
      className="confirm-backdrop noprint"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !busy) onClose()
      }}
    >
      <div className={`confirm-card tone-${tone}`}>
        <div className="confirm-head">
          <div className={`confirm-icon tone-${tone}`} aria-hidden="true">
            {tone === 'danger' ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            )}
          </div>
          <h3 id="confirm-dialog-title" className="confirm-title">
            {state.title}
          </h3>
        </div>

        <p id="confirm-dialog-desc" className="confirm-desc">
          {state.description}
        </p>

        {state.detail && <div className="confirm-detail">{state.detail}</div>}

        <div className="confirm-actions">
          {!state.hideCancel && (
            <button type="button" className="btn o" onClick={onClose} disabled={busy}>
              {state.cancelLabel || 'Batal'}
            </button>
          )}
          <button
            type="button"
            className={confirmClass}
            disabled={busy}
            onClick={() => {
              void Promise.resolve(state.onConfirm()).finally(() => onClose())
            }}
          >
            {busy ? 'Memproses…' : state.confirmLabel || 'Ya, Lanjutkan'}
          </button>
        </div>
      </div>
    </div>
  )
}
