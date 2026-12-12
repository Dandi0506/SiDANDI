import { useEffect, useRef, useState } from 'react'

export interface UploadProgressState {
  title: string
  currentIndex: number
  totalFiles: number
  currentFileName: string
  stageLabel: string
  uploadedCount: number
  autoTemplatizedCount: number
  convertedDocCount: number
  startedAtMs: number
}

interface UploadProgressModalProps {
  progress: UploadProgressState | null
  onCancel?: () => void
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function UploadProgressModal({ progress, onCancel }: UploadProgressModalProps) {
  const [elapsedMs, setElapsedMs] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const isOpen = Boolean(progress)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (isOpen) {
      if (!el.open) {
        el.showModal()
      }
    } else if (el.open) {
      el.close()
    }
  }, [isOpen])

  const startedAtMs = progress?.startedAtMs ?? null
  const [prevStartedAtMs, setPrevStartedAtMs] = useState<number | null>(startedAtMs)

  if (startedAtMs !== prevStartedAtMs) {
    setPrevStartedAtMs(startedAtMs)
    setElapsedMs(0)
  }

  useEffect(() => {
    if (startedAtMs === null) return
    const tick = () => setElapsedMs(Date.now() - startedAtMs)
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [startedAtMs])

  if (!progress) return null

  const pct =
    progress.totalFiles > 0
      ? Math.min(100, Math.max(2, Math.round((progress.currentIndex / progress.totalFiles) * 100)))
      : 10

  return (
    <dialog
      ref={dialogRef}
      aria-live="polite"
      aria-label={progress.title}
      onCancel={(e) => {
        e.preventDefault()
        onCancel?.()
      }}
      style={{
        width: 'min(480px, 92vw)',
        padding: 20,
        margin: 'auto',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              aria-hidden="true"
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: '2.5px solid var(--border, #cbd5e1)',
                borderTopColor: 'var(--primary, #2563eb)',
                animation: 'spinSmooth 0.8s linear infinite',
                flexShrink: 0,
              }}
            />
            <b style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {progress.title}
            </b>
          </div>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--primary, #2563eb)', flexShrink: 0 }}>
            {pct}%
          </span>
        </div>

        {/* Determinate progress bar */}
        <div
          style={{
            width: '100%',
            height: 10,
            borderRadius: 999,
            background: 'var(--surface-2, rgba(148, 163, 184, 0.22))',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              borderRadius: 999,
              background: 'var(--primary, #2563eb)',
              transition: 'width 240ms ease',
            }}
          />
        </div>

        {/* Counter + elapsed */}
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5, opacity: 0.85 }}>
          <span>
            {progress.totalFiles > 0
              ? `Berkas ${Math.min(progress.currentIndex, progress.totalFiles)} dari ${progress.totalFiles}`
              : 'Memindai berkas…'}
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>Waktu: {formatElapsed(elapsedMs)}</span>
        </div>

        {/* Current stage + filename */}
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--surface-2, rgba(148, 163, 184, 0.12))',
            border: '1px solid var(--border, rgba(148, 163, 184, 0.25))',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--primary, #2563eb)' }}>
            {progress.stageLabel}
          </span>
          {progress.currentFileName && (
            <span
              title={progress.currentFileName}
              style={{
                fontSize: 12.5,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                opacity: 0.9,
              }}
            >
              {progress.currentFileName}
            </span>
          )}
        </div>

        {/* Live tally — hanya tampilkan penghitung ketika memproses lebih dari 1 berkas agar tidak membingungkan */}
        {(progress.totalFiles > 1 || progress.autoTemplatizedCount > 0 || progress.convertedDocCount > 0) && (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
            {progress.totalFiles > 1 && (
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: 'rgba(16, 185, 129, 0.14)',
                  color: '#059669',
                  fontWeight: 600,
                }}
              >
                Selesai: {progress.uploadedCount} / {progress.totalFiles}
              </span>
            )}
            {progress.autoTemplatizedCount > 0 && (
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: 'rgba(37, 99, 235, 0.14)',
                  color: '#2563eb',
                  fontWeight: 600,
                }}
              >
                Auto-Template: {progress.autoTemplatizedCount}
              </span>
            )}
            {progress.convertedDocCount > 0 && (
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: 'rgba(217, 119, 6, 0.14)',
                  color: '#d97706',
                  fontWeight: 600,
                }}
              >
                Konversi .doc: {progress.convertedDocCount}
              </span>
            )}
          </div>
        )}

        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
          <span style={{ fontSize: 11.5, opacity: 0.72 }}>
            Jangan tutup halaman sampai proses selesai.
          </span>
          {onCancel && (
            <button
              type="button"
              className="btn o"
              style={{ padding: '5px 12px', fontSize: 12, minHeight: 'auto' }}
              onClick={onCancel}
            >
              Batalkan
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}
