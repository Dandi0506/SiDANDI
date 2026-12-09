// Modal input terpadu yang aksesibel untuk menggantikan window.prompt di seluruh SiDANDI.
import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'

export interface PromptDialogState {
  title: string
  description?: string
  label?: string
  placeholder?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
  validate?: (value: string) => string | null
  onConfirm: (value: string) => void | Promise<void>
}

interface PromptDialogProps {
  state: PromptDialogState | null
  onClose: () => void
}

function PromptDialogInner({ state, onClose }: { state: PromptDialogState; onClose: () => void }) {
  const [value, setValue] = useState(state.defaultValue ?? '')
  const [errorMsg, setErrorMsg] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const inputId = useId()
  const titleId = useId()
  const descId = useId()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !submitting) {
        ev.preventDefault()
        onClose()
        return
      }
      if (ev.key === 'Tab' && cardRef.current) {
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
  }, [onClose, submitting])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const validationError = state.validate ? state.validate(value) : null
    if (validationError) {
      setErrorMsg(validationError)
      inputRef.current?.focus()
      return
    }
    setErrorMsg('')
    setSubmitting(true)
    const activeState = state
    try {
      await activeState.onConfirm(value)
      if (stateRef.current === activeState) {
        onClose()
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memproses input.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="confirm-backdrop noprint"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={state.description ? descId : undefined}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !submitting) onClose()
      }}
    >
      <div ref={cardRef} className="confirm-card tone-accent prompt-dialog-box">
        <div className="confirm-head">
          <h3 id={titleId} className="confirm-title">
            {state.title}
          </h3>
        </div>
        {state.description && (
          <p id={descId} className="confirm-desc">
            {state.description}
          </p>
        )}
        <form onSubmit={handleSubmit} className="prompt-dialog-form">
          {state.label && (
            <label htmlFor={inputId} className="prompt-dialog-label">
              {state.label}
            </label>
          )}
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            className="prompt-dialog-input"
            value={value}
            placeholder={state.placeholder}
            disabled={submitting}
            onChange={(e) => {
              setValue(e.target.value)
              if (errorMsg) setErrorMsg('')
            }}
          />
          {errorMsg && (
            <div className="alert err" role="alert" style={{ marginTop: 8 }}>
              {errorMsg}
            </div>
          )}
          <div className="confirm-actions" style={{ marginTop: 14 }}>
            <button type="button" className="btn o" onClick={onClose} disabled={submitting}>
              {state.cancelLabel || 'Batal'}
            </button>
            <button type="submit" className="btn" disabled={submitting}>
              {submitting ? 'Memproses…' : state.confirmLabel || 'Simpan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function PromptDialog({ state, onClose }: PromptDialogProps) {
  if (!state) return null
  return <PromptDialogInner key={`${state.title}:${state.defaultValue ?? ''}`} state={state} onClose={onClose} />
}
