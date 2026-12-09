// Modal konfirmasi terpadu untuk aksi krusial / destruktif di seluruh aplikasi SiDANDI.
import { useEffect, useId, useRef, useState } from 'react'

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

function ConfirmDialogInner({
  state,
  busy = false,
  onClose,
}: {
  state: ConfirmDialogState
  busy: boolean
  onClose: () => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState('')
  const effectiveBusy = busy || submitting

  const titleId = useId()
  const descId = useId()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null)
  const stateRef = useRef(state)

  useEffect(() => {
    stateRef.current = state
  }, [state])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const frame = window.requestAnimationFrame(() => {
      if (!state.hideCancel && cancelBtnRef.current) {
        cancelBtnRef.current.focus()
      } else {
        confirmBtnRef.current?.focus()
      }
    })

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !effectiveBusy) {
        ev.preventDefault()
        onClose()
        return
      }
      if (ev.key === 'Tab' && cardRef.current) {
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault()
          last.focus()
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      if (previousFocus && document.contains(previousFocus)) {
        previousFocus.focus()
      }
    }
  }, [effectiveBusy, onClose, state.hideCancel])

  const tone: ConfirmTone = state.tone ?? 'danger'
  const confirmClass =
    tone === 'danger' ? 'btn danger-solid' : tone === 'warn' ? 'btn warn-cta' : 'btn'

  async function handleConfirm() {
    if (effectiveBusy) return
    setActionError('')
    setSubmitting(true)
    const activeState = state
    try {
      await activeState.onConfirm()
      if (stateRef.current === activeState) {
        onClose()
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gagal menjalankan tindakan.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="confirm-backdrop noprint"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !effectiveBusy) onClose()
      }}
    >
      <div ref={cardRef} className={`confirm-card tone-${tone}`}>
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
          <h3 id={titleId} className="confirm-title">
            {state.title}
          </h3>
        </div>

        <p id={descId} className="confirm-desc">
          {state.description}
        </p>

        {state.detail && <div className="confirm-detail">{state.detail}</div>}
        {actionError && (
          <div className="alert err" role="alert" style={{ marginTop: 10 }}>
            {actionError}
          </div>
        )}

        <div className="confirm-actions">
          {!state.hideCancel && (
            <button
              ref={cancelBtnRef}
              type="button"
              className="btn o"
              onClick={onClose}
              disabled={effectiveBusy}
            >
              {state.cancelLabel || 'Batal'}
            </button>
          )}
          <button
            ref={confirmBtnRef}
            type="button"
            className={confirmClass}
            disabled={effectiveBusy}
            onClick={() => void handleConfirm()}
          >
            {effectiveBusy ? 'Memproses…' : state.confirmLabel || 'Ya, Lanjutkan'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ConfirmDialog({ state, busy = false, onClose }: Props) {
  if (!state) return null
  return <ConfirmDialogInner key={`${state.title}:${state.description}`} state={state} busy={busy} onClose={onClose} />
}
