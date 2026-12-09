// Komponen presentasi murni untuk rekomendasi penggunaan desktop saat diakses melalui perangkat mobile.

export interface MobileDesktopNoticeProps {
  open: boolean
  onGoArsip: () => void
  onDismiss: () => void
}

export function MobileDesktopNotice({
  open,
  onGoArsip,
  onDismiss,
}: MobileDesktopNoticeProps) {
  if (!open) return null

  return (
    <div
      className="mobile-notice-backdrop noprint"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-notice-title"
    >
      <div className="mobile-notice-card">
        <div className="mobile-notice-icon" aria-hidden="true">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
          >
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <line x1="8" y1="21" x2="16" y2="21" />
            <line x1="12" y1="17" x2="12" y2="21" />
          </svg>
        </div>
        <h2 id="mobile-notice-title" className="mobile-notice-title">
          Tampilan Optimal di Perangkat Desktop
        </h2>
        <p className="mobile-notice-desc">
          Halaman ini dirancang khusus untuk layar desktop atau laptop. Di perangkat mobile, beberapa
          fitur—seperti penyusunan dokumen, ekstraksi SKK, dan pratinjau berdampingan—
          <strong>tidak akan berfungsi sebagaimana mestinya</strong>.
        </p>
        <p className="mobile-notice-hint">
          Untuk mengakses, melihat pratinjau, atau mengajukan permintaan dokumen dari HP, silakan
          gunakan halaman <b>Arsip</b>.
        </p>
        <div className="mobile-notice-actions">
          <button type="button" className="btn" onClick={onGoArsip}>
            Kembali ke Arsip
          </button>
          <button type="button" className="btn o" onClick={onDismiss}>
            Tetap Lanjutkan
          </button>
        </div>
      </div>
    </div>
  )
}
