import { useSafeFontsPreference } from './safeFontsHook'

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
              : 'Pratinjau Dokumen'}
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
          <span className="preview-spinner" aria-hidden="true" />
          <span>Memperbarui…</span>
        </div>
      </div>
    )
  }
  return (
    <div className="preview-loading-overlay" role="status" aria-live="polite" aria-busy="true">
      <div className="preview-progress-track" aria-hidden="true">
        <div className="preview-progress-bar" />
      </div>
      <div className="preview-loading-card">
        <span className="preview-spinner" aria-hidden="true" />
        <div className="preview-loading-text">
          <strong>{label}</strong>
          <span>Mohon tunggu sebentar</span>
        </div>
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
