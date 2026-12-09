// Komponen presentasi murni untuk modal dialog tambah/edit data lengkap tenaga ahli.
import type { ChangeEvent, FormEvent, RefObject } from 'react'
import { AlertBanner } from '../../components/ui/AlertBanner'
import { STATUSES } from './pegawaiParsers'
import type { MasterPlaceholderField, PlaceholderGroupName } from './types'

export interface EmployeeFormDialogProps {
  dialogRef: RefObject<HTMLDialogElement | null>
  pdfInputRef: RefObject<HTMLInputElement | null>
  editingId: number | null
  isBusy: boolean
  modalError: string
  draftHomeCompanyId: string
  draftPoolScope: 'shared' | 'private'
  draftPlaceholders: Record<string, string>
  groupedFields: Array<[PlaceholderGroupName, MasterPlaceholderField[]]>
  onCancelDialog: () => void
  onCloseDialog: () => void
  onSubmit: (e: FormEvent) => void
  onAutoFillPdf: (e: ChangeEvent<HTMLInputElement>) => void
  onRandomCode: () => void
  onChangeHomeCompany: (val: string) => void
  onChangePoolScope: (val: 'shared' | 'private') => void
  onChangePlaceholder: (key: string, val: string) => void
}

export function EmployeeFormDialog({
  dialogRef,
  pdfInputRef,
  editingId,
  isBusy,
  modalError,
  draftHomeCompanyId,
  draftPoolScope,
  draftPlaceholders,
  groupedFields,
  onCancelDialog,
  onCloseDialog,
  onSubmit,
  onAutoFillPdf,
  onRandomCode,
  onChangeHomeCompany,
  onChangePoolScope,
  onChangePlaceholder,
}: EmployeeFormDialogProps) {
  return (
    <dialog
      ref={dialogRef}
      style={{ maxWidth: 760, width: '95vw' }}
      onCancel={(e) => {
        if (isBusy) {
          e.preventDefault()
          return
        }
        onCancelDialog()
      }}
    >
      <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <input
          ref={pdfInputRef}
          type="file"
          accept=".pdf,application/pdf"
          style={{ display: 'none' }}
          onChange={onAutoFillPdf}
        />

        <div
          className="row"
          style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
        >
          <div>
            <b style={{ fontSize: 16 }}>
              {editingId !== null ? 'Edit Data Tenaga Ahli' : 'Tambah Tenaga Ahli & Buat Dokumen'}
            </b>
            <div style={{ fontSize: 12, color: 'var(--mut)', marginTop: 2 }}>
              Kolom yang belum terisi boleh dikosongkan sementara. Kode unik:{' '}
              <code>{draftPlaceholders.kode_unik || '-'}</code>
            </div>
          </div>

          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn o"
              onClick={() => pdfInputRef.current?.click()}
              disabled={isBusy}
            >
              Auto-Isi dari PDF
            </button>
            <button type="button" className="btn o" onClick={onRandomCode} disabled={isBusy}>
              Acak Kode Unik
            </button>
          </div>
        </div>

        {modalError && <AlertBanner tone="err">{modalError}</AlertBanner>}

        <div
          style={{
            maxHeight: '55vh',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            paddingRight: 4,
          }}
        >
          <div
            style={{
              border: '1px solid var(--bd)',
              borderRadius: 6,
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <b style={{ fontSize: 12.5 }}>Kepemilikan Perusahaan &amp; Pool KSO</b>
            <div className="grid2" style={{ gap: 8 }}>
              <div>
                <label htmlFor="emp-home-company" style={{ fontSize: 11.5 }}>
                  Perusahaan Asal (Home Company)
                </label>
                <select
                  id="emp-home-company"
                  value={draftHomeCompanyId}
                  onChange={(e) => onChangeHomeCompany(e.target.value)}
                >
                  <option value="">Independen (Tanpa PT Asal)</option>
                  <option value="nkp">PT Nusa Karya Pembangunan (NKP)</option>
                  <option value="phl">PT Putra Hegar Lugina (PHL)</option>
                </select>
              </div>
              <div>
                <label htmlFor="emp-pool-scope" style={{ fontSize: 11.5 }}>
                  Visibilitas Pool Tenaga Ahli
                </label>
                <select
                  id="emp-pool-scope"
                  value={draftPoolScope}
                  onChange={(e) =>
                    onChangePoolScope(e.target.value === 'private' ? 'private' : 'shared')
                  }
                >
                  <option value="shared">Bersama (Tampil di NKP &amp; PHL)</option>
                  <option value="private">Privat (Hanya PT Asal, pinjam via KSO)</option>
                </select>
              </div>
            </div>
          </div>

          {groupedFields.map(([groupName, fields]) => (
            <div
              key={groupName}
              style={{
                border: '1px solid var(--bd)',
                borderRadius: 6,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <b style={{ fontSize: 12.5 }}>{groupName}</b>
              <div className="grid2" style={{ gap: 8 }}>
                {fields.map((f) => {
                  const val = draftPlaceholders[f.key] ?? ''
                  if (f.key === 'status_pegawai') {
                    return (
                      <div key={f.key}>
                        <label htmlFor={`ph-${f.key}`} style={{ fontSize: 11.5 }}>
                          {f.label} <code>{`{${f.key}}`}</code>
                        </label>
                        <select
                          id={`ph-${f.key}`}
                          value={val || 'Aktif'}
                          onChange={(e) => onChangePlaceholder(f.key, e.target.value)}
                        >
                          {STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>
                    )
                  }

                  return (
                    <div
                      key={f.key}
                      style={f.multiline ? { gridColumn: '1 / -1' } : undefined}
                    >
                      <label htmlFor={`ph-${f.key}`} style={{ fontSize: 11.5 }}>
                        {f.label} <code>{`{${f.key}}`}</code>
                      </label>
                      {f.multiline ? (
                        <textarea
                          id={`ph-${f.key}`}
                          rows={2}
                          placeholder="Opsional"
                          value={val}
                          onChange={(e) => onChangePlaceholder(f.key, e.target.value)}
                        />
                      ) : (
                        <input
                          id={`ph-${f.key}`}
                          placeholder="Opsional"
                          value={val}
                          onChange={(e) => onChangePlaceholder(f.key, e.target.value)}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn o" onClick={onCloseDialog} disabled={isBusy}>
            Batal
          </button>
          <button type="submit" className="btn" disabled={isBusy}>
            {editingId !== null ? 'Simpan Perubahan' : 'Simpan & Buat Dokumen'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
