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
}

export function PreviewLoadingOverlay({
  visible,
  label = 'Menyiapkan pratinjau dokumen…',
}: PreviewLoadingOverlayProps) {
  if (!visible) return null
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
