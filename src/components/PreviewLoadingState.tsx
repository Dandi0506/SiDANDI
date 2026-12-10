import { useEffect, useState } from 'react'
import { useSafeFontsPreference } from './safeFontsHook'
import { usePreviewModePreference } from './previewModeHook'

interface PreviewStatusBadgeProps {
  loading: boolean
  hasPdf?: boolean
  extraText?: string
}

export function PreviewStatusBadge({
  loading,
  hasPdf = false,
  extraText,
}: PreviewStatusBadgeProps) {
  return (
    <span className={`preview-status-badge${loading ? ' is-loading' : ''}`} role="status" aria-live="polite">
      <span className="preview-status-dot" aria-hidden="true" />
      <span>
        {loading
          ? 'Menyiapkan pratinjau…'
          : extraText
            ? extraText
            : hasPdf
              ? 'Pratinjau PDF'
              : 'Pratinjau Cepat'}
      </span>
    </span>
  )
}

interface PreviewLoadingOverlayProps {
  visible: boolean
  label?: string
  hasContent?: boolean
  onCancel?: () => void
}

export function PreviewLoadingOverlay({
  visible,
  label = 'Menyiapkan pratinjau dokumen…',
  hasContent = false,
  onCancel,
}: PreviewLoadingOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    if (!visible) {
      setElapsedSec(0)
      return
    }
    const start = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [visible])

  if (!visible) return null

  const progressiveMessage =
    elapsedSec >= 15
      ? `Masih memproses dokumen tebal di server (${elapsedSec}d)… mohon tunggu`
      : elapsedSec >= 4
        ? `Merender halaman di server (${elapsedSec}d)… dokumen dengan banyak lampiran SKK butuh waktu lebih lama`
        : label

  if (hasContent) {
    return (
      <div className="preview-loading-overlay is-refreshing" role="status" aria-live="polite" aria-busy="true">
        <div className="preview-progress-track" aria-hidden="true">
          <div className="preview-progress-bar" />
        </div>
        <div className="preview-refresh-pill">
          <span className="preview-refresh-dot" aria-hidden="true" />
          <span>{elapsedSec >= 4 ? progressiveMessage : 'Memperbarui pratinjau…'}</span>
          {onCancel && elapsedSec >= 4 && (
            <button
              type="button"
              className="btn o"
              onClick={onCancel}
              style={{ minHeight: 22, padding: '0 8px', fontSize: 11, marginLeft: 6 }}
            >
              Batalkan
            </button>
          )}
        </div>
      </div>
    )
  }
  return (
    <div
      className="preview-loading-overlay"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={progressiveMessage}
    >
      <div className="preview-progress-track" aria-hidden="true">
        <div className="preview-progress-bar" />
      </div>
      <div className="preview-loading-hint">
        <span>{progressiveMessage}</span>
        {onCancel && elapsedSec >= 4 && (
          <button
            type="button"
            className="btn o"
            onClick={onCancel}
            style={{ minHeight: 24, padding: '0 10px', fontSize: 11.5 }}
          >
            Batalkan
          </button>
        )}
      </div>
      <div className="preview-doc-skeleton" aria-hidden="true">
        <span className="skel-shimmer" style={{ display: 'block', width: '48%', height: 18, borderRadius: 6 }} />
        <span className="skel-shimmer" style={{ display: 'block', width: '76%', height: 11, borderRadius: 4 }} />
        <div style={{ height: 1, background: 'var(--bd)', margin: '4px 0' }} />
        <span className="skel-shimmer" style={{ display: 'block', width: '92%', height: 11, borderRadius: 4 }} />
        <span className="skel-shimmer" style={{ display: 'block', width: '85%', height: 11, borderRadius: 4 }} />
        <span className="skel-shimmer" style={{ display: 'block', width: '68%', height: 11, borderRadius: 4 }} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 6 }}>
          <span className="skel-shimmer" style={{ display: 'block', height: 28, borderRadius: 6 }} />
          <span className="skel-shimmer" style={{ display: 'block', height: 28, borderRadius: 6 }} />
          <span className="skel-shimmer" style={{ display: 'block', height: 28, borderRadius: 6 }} />
        </div>
        <span className="skel-shimmer" style={{ display: 'block', width: '88%', height: 11, borderRadius: 4, marginTop: 6 }} />
        <span className="skel-shimmer" style={{ display: 'block', width: '72%', height: 11, borderRadius: 4 }} />
      </div>
    </div>
  )
}

interface PreviewTriggerButtonProps {
  hasTemplate: boolean
  hasRendered: boolean
  isDirty: boolean
  loading: boolean
  onTrigger: () => void
  compact?: boolean
}

export function PreviewTriggerButton({
  hasTemplate,
  hasRendered,
  isDirty,
  loading,
  onTrigger,
  compact = true,
}: PreviewTriggerButtonProps) {
  const [mode] = usePreviewModePreference()
  const modeLabel = mode === 'pdf' ? 'Preview PDF' : 'Preview Cepat'
  const buttonText = loading
    ? 'Merender…'
    : hasRendered && isDirty
      ? `Perbarui ${modeLabel}`
      : hasRendered
        ? `Muat Ulang ${modeLabel}`
        : modeLabel

  return (
    <button
      type="button"
      className={`btn ${!hasRendered || isDirty ? 'p' : 'o'}`}
      disabled={!hasTemplate || loading}
      onClick={onTrigger}
      title={`${modeLabel} (Ctrl+Enter)`}
      style={{
        minHeight: compact ? 28 : 34,
        padding: compact ? '0 10px' : '0 12px',
        fontSize: compact ? 11.5 : 12.5,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <span>{buttonText}</span>
      <kbd className="preview-kbd-hint">Ctrl+↵</kbd>
    </button>
  )
}

interface PreviewDirtyBannerProps {
  visible: boolean
  loading: boolean
  onTrigger: () => void
}

export function PreviewDirtyBanner({ visible, loading, onTrigger }: PreviewDirtyBannerProps) {
  const [mode] = usePreviewModePreference()
  if (!visible) return null
  const modeLabel = mode === 'pdf' ? 'Preview PDF' : 'Preview Cepat'
  return (
    <div className="preview-dirty-banner noprint" role="status" aria-live="polite">
      <span>Ada perubahan pada form — pratinjau di bawah adalah versi sebelumnya.</span>
      <button
        type="button"
        className="btn p"
        disabled={loading}
        onClick={onTrigger}
        style={{ minHeight: 26, padding: '0 10px', fontSize: 11.5 }}
      >
        {loading ? 'Merender…' : `Perbarui ${modeLabel} (Ctrl+↵)`}
      </button>
    </div>
  )
}

interface PreviewEmptyPromptProps {
  hasTemplate: boolean
  templateName?: string
  loading: boolean
  onTrigger: () => void
}

export function PreviewEmptyPrompt({
  hasTemplate,
  templateName,
  loading,
  onTrigger,
}: PreviewEmptyPromptProps) {
  const [mode] = usePreviewModePreference()
  const modeLabel = mode === 'pdf' ? 'Preview PDF' : 'Preview Cepat'

  if (!hasTemplate) {
    return (
      <div className="preview-empty-prompt">
        <div className="preview-empty-title">Belum Ada Template Dipilih</div>
        <div className="preview-empty-desc">
          Pilih folder dan file template di panel kiri untuk membaca placeholder dan menampilkan form input secara instan.
        </div>
      </div>
    )
  }

  return (
    <div className="preview-empty-prompt">
      <div className="preview-empty-title">
        {templateName ? `Template "${templateName}" Siap` : 'Template Siap'}
      </div>
      <div className="preview-empty-desc">
        Isi form placeholder di sebelah kiri tanpa gangguan loading, lalu tekan tombol di bawah atau{' '}
        <strong>Ctrl+Enter</strong> saat siap melihat hasil pratinjau.
      </div>
      <button
        type="button"
        className="btn p"
        disabled={loading}
        onClick={onTrigger}
        style={{ marginTop: 10 }}
      >
        {loading ? 'Merender…' : `${modeLabel} (Ctrl+Enter)`}
      </button>
    </div>
  )
}

interface SafeFontsToggleProps {
  compact?: boolean
}

export function SafeFontsToggle({ compact = true }: SafeFontsToggleProps) {
  const [safeFonts, toggle] = useSafeFontsPreference()
  return (
    <button
      type="button"
      className={`btn o btn-safe-fonts${safeFonts ? ' is-active' : ''}`}
      data-tip={
        safeFonts
          ? 'Mode Font Aman aktif: Arial / Times New Roman untuk Word lintas perangkat'
          : 'Standarkan font ke Arial / Times New Roman agar layout Word tidak bergeser'
      }
      aria-pressed={safeFonts}
      onClick={() => toggle()}
      style={{
        minHeight: compact ? 28 : 34,
        padding: compact ? '0 9px' : '0 11px',
        fontSize: compact ? 11.5 : 12,
      }}
    >
      <span className="safe-fonts-dot" aria-hidden="true" />
      <span>{safeFonts ? 'Font Aman: Aktif' : 'Font Aman'}</span>
    </button>
  )
}

interface PreviewModeToggleProps {
  compact?: boolean
}

export function PreviewModeToggle({ compact = true }: PreviewModeToggleProps) {
  const [mode, toggle] = usePreviewModePreference()
  const isPdf = mode === 'pdf'
  return (
    <button
      type="button"
      className={`btn o btn-safe-fonts${isPdf ? ' is-active' : ''}`}
      data-tip={
        isPdf
          ? 'Pratinjau PDF presisi dari server (dengan cache R2). Klik untuk beralih ke Mode Cepat.'
          : 'Pratinjau cepat di browser tanpa server. Klik untuk beralih ke PDF Presisi.'
      }
      aria-pressed={isPdf}
      onClick={() => toggle()}
      style={{
        minHeight: compact ? 28 : 34,
        padding: compact ? '0 9px' : '0 11px',
        fontSize: compact ? 11.5 : 12,
      }}
    >
      <span className="safe-fonts-dot" aria-hidden="true" />
      <span>{isPdf ? 'Mode: PDF Presisi' : 'Mode: Cepat'}</span>
    </button>
  )
}
