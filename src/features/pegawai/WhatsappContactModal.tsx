// Komponen presentasi murni modal pengaturan nomor WhatsApp dan izin peran per tenaga ahli.
import { AlertBanner } from '../../components/ui/AlertBanner'
import type { ExtendedEmployee } from '../../cvEmployeeMapper'

export interface WhatsappContactModalProps {
  employee: ExtendedEmployee | null
  draft: string
  allowAdmin: boolean
  allowUser: boolean
  busy: boolean
  error: string
  hasExistingNumber: boolean
  onChangeDraft: (val: string) => void
  onChangeAllowAdmin: (val: boolean) => void
  onChangeAllowUser: (val: boolean) => void
  onSave: () => void
  onDelete: () => void
  onClose: () => void
}

export function WhatsappContactModal({
  employee,
  draft,
  allowAdmin,
  allowUser,
  busy,
  error,
  hasExistingNumber,
  onChangeDraft,
  onChangeAllowAdmin,
  onChangeAllowUser,
  onSave,
  onDelete,
  onClose,
}: WhatsappContactModalProps) {
  if (!employee) return null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1200,
        padding: 16,
      }}
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="waModalTitle"
        className="card pad"
        style={{
          width: '100%',
          maxWidth: 420,
          background: 'var(--sf-elev)',
          border: '1px solid var(--bd-strong)',
          borderRadius: 12,
          padding: 20,
          gap: 12,
        }}
        onClick={(ev) => ev.stopPropagation()}
      >
        <h3 id="waModalTitle" style={{ margin: 0 }}>
          Kelola Kontak WhatsApp Tenaga Ahli
        </h3>
        <div className="sub" style={{ marginTop: -4 }}>
          {employee.nama} · {employee.jabatan}
        </div>
        {error && <AlertBanner tone="err">{error}</AlertBanner>}
        <div>
          <label htmlFor="waDraftInput" style={{ fontSize: 12, color: 'var(--mut)' }}>
            Nomor WhatsApp
          </label>
          <input
            id="waDraftInput"
            type="tel"
            value={draft}
            onChange={(ev) => onChangeDraft(ev.target.value)}
            placeholder="Contoh: 081234567890 atau 6281234567890"
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--mut)' }}>
            Izin Peran untuk Tombol WhatsApp
          </span>
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowAdmin}
              onChange={(ev) => onChangeAllowAdmin(ev.target.checked)}
              style={{ width: 'auto' }}
            />
            <span>Izinkan Admin</span>
          </label>
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowUser}
              onChange={(ev) => onChangeAllowUser(ev.target.checked)}
              style={{ width: 'auto' }}
            />
            <span>Izinkan Operator</span>
          </label>
          <span className="sub" style={{ fontSize: 11.5 }}>
            Peran Developer selalu memiliki akses penuh.
          </span>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          {hasExistingNumber && (
            <button
              type="button"
              className="btn o danger"
              disabled={busy}
              onClick={onDelete}
            >
              Hapus Nomor
            </button>
          )}
          <button type="button" className="btn o" disabled={busy} onClick={onClose}>
            Batal
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onSave}>
            {busy ? 'Menyimpan...' : 'Simpan'}
          </button>
        </div>
      </div>
    </div>
  )
}
