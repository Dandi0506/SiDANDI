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
}

export function PreviewLoadingOverlay({
  visible,
  label = 'Menyiapkan pratinjau dokumen…',
  hasContent = false,
}: PreviewLoadingOverlayProps) {
  if (!visible) return null
  if (hasContent) {
    return (
      <div className="preview-loading-overlay is-refreshing" role="status" aria-live="polite" aria-busy="true">
        <div className="preview-progress-track" aria-hidden="true">
          <div className="preview-progress-bar" />
        </div>
        <div className="preview-refresh-pill">
          <span className="preview-refresh-dot" aria-hidden="true" />
          <span>Memperbarui…</span>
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
      aria-label={label}
    >
      <div className="preview-progress-track" aria-hidden="true">
        <div className="preview-progress-bar" />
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
          ? 'Pratinjau PDF dari server (Cloud / LibreOffice). Klik untuk kembali ke Mode Cepat.'
          : 'Pratinjau instan di browser (< 200 ms, lancar di semua perangkat). Klik untuk beralih ke PDF Presisi server.'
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
