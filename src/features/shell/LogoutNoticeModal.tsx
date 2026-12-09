// Komponen presentasi murni untuk informasi penghentian sesi otomatis di halaman login.

export type LogoutNoticeReason = 'idle' | 'replaced' | 'expired'

export interface LogoutNoticeModalProps {
  reason: LogoutNoticeReason | null
  onDismiss: () => void
}

export function LogoutNoticeModal({ reason, onDismiss }: LogoutNoticeModalProps) {
  if (!reason) return null

  return (
    <div
      className="mobile-notice-backdrop noprint"
      role="dialog"
      aria-modal="true"
      aria-labelledby="idle-notice-title"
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
            <circle cx="12" cy="12" r="9" />
            <polyline points="12 7 12 12 15.5 14" />
          </svg>
        </div>
        <h2 id="idle-notice-title" className="mobile-notice-title">
          {reason === 'replaced'
            ? 'Sesi Dialihkan ke Perangkat Lain'
            : reason === 'expired'
              ? 'Sesi Anda Telah Berakhir'
              : 'Sesi Berakhir Otomatis'}
        </h2>
        <p className="mobile-notice-desc">
          {reason === 'replaced' ? (
            <>
              Akun Anda baru saja masuk di <strong>perangkat lain</strong>. Demi keamanan, SiDANDI hanya
              mengizinkan <strong>1 sesi aktif</strong> dalam satu waktu.
            </>
          ) : reason === 'expired' ? (
            <>
              Sesi masuk Anda telah kedaluwarsa atau diakhiri oleh sistem. Seluruh draf sementara
              lokal telah dibersihkan demi keamanan.
            </>
          ) : (
            <>
              Anda telah keluar secara otomatis karena tidak ada aktivitas selama{' '}
              <strong>10 menit</strong>. Demi keamanan data, seluruh draf sementara pada sesi
              sebelumnya telah dibersihkan.
            </>
          )}
        </p>
        <p className="mobile-notice-hint">
          Silakan masuk kembali menggunakan akun Anda untuk melanjutkan pekerjaan.
        </p>
        <div className="mobile-notice-actions">
          <button type="button" className="btn" onClick={onDismiss}>
            Mengerti &amp; Tutup
          </button>
        </div>
      </div>
    </div>
  )
}
