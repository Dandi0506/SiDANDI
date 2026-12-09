// Komponen presentasi murni untuk dialog peringatan sebelum logout otomatis akibat idle.

export interface IdleWarningModalProps {
  countdownSeconds: number | null
  onExtend: () => void
  onLogout: () => void
}

export function IdleWarningModal({
  countdownSeconds,
  onExtend,
  onLogout,
}: IdleWarningModalProps) {
  if (countdownSeconds === null) return null

  return (
    <div
      className="mobile-notice-backdrop noprint"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="idle-warn-title"
    >
      <div className="mobile-notice-card">
        <h2 id="idle-warn-title" className="mobile-notice-title">
          Sesi Akan Segera Berakhir
        </h2>
        <p className="mobile-notice-desc">
          Tidak ada aktivitas terdeteksi. Demi keamanan, Anda akan keluar secara otomatis dalam{' '}
          <strong>{countdownSeconds} detik</strong>.
        </p>
        <div className="mobile-notice-actions">
          <button type="button" className="btn" onClick={onExtend}>
            Perpanjang Sesi
          </button>
          <button type="button" className="btn o" onClick={onLogout}>
            Keluar Sekarang
          </button>
        </div>
      </div>
    </div>
  )
}
