// Komponen presentasi murni untuk panel peminjaman tenaga ahli antar perusahaan (KSO).
import type { FormEvent } from 'react'
import type { CompanyMembership } from '../../companyContext'
import { IconCheck, IconClose, IconReturn } from '../../components/ActionIcons'
import { AlertBanner } from '../../components/ui/AlertBanner'
import type { BorrowableEmployeeItem, KsoLoanItem } from './types'

export interface KsoLoansPanelProps {
  open: boolean
  activeCompanyCode: string
  canCrud: boolean
  isDevUser: boolean
  memberships?: CompanyMembership[]
  currentUsername?: string
  borrowableEmployees: BorrowableEmployeeItem[]
  loans: KsoLoanItem[]
  ksoEmployeeId: string
  ksoProjectName: string
  ksoStartDate: string
  ksoEndDate: string
  effectiveApprovalMode: 'request' | 'direct'
  ksoDirectNote: string
  canUseDirectKso: boolean
  ksoBusy: boolean
  ksoBusyLoanId: string
  onChangeEmployeeId: (id: string) => void
  onChangeProjectName: (val: string) => void
  onChangeStartDate: (val: string) => void
  onChangeEndDate: (val: string) => void
  onChangeApprovalMode: (mode: 'request' | 'direct') => void
  onChangeDirectNote: (val: string) => void
  onSubmit: (e: FormEvent) => void
  onResolveLoan: (loan: KsoLoanItem, action: 'approve' | 'reject' | 'return') => void
}

export function KsoLoansPanel({
  open,
  activeCompanyCode,
  canCrud,
  isDevUser,
  memberships,
  currentUsername,
  borrowableEmployees,
  loans,
  ksoEmployeeId,
  ksoProjectName,
  ksoStartDate,
  ksoEndDate,
  effectiveApprovalMode,
  ksoDirectNote,
  canUseDirectKso,
  ksoBusy,
  ksoBusyLoanId,
  onChangeEmployeeId,
  onChangeProjectName,
  onChangeStartDate,
  onChangeEndDate,
  onChangeApprovalMode,
  onChangeDirectNote,
  onSubmit,
  onResolveLoan,
}: KsoLoansPanelProps) {
  if (!open) return null

  return (
    <div className="card pad" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="row"
        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
      >
        <div>
          <h2 style={{ margin: 0 }}>Peminjaman Tenaga Ahli (KSO)</h2>
          <div className="sub">
            Pinjam tenaga ahli antar perusahaan (NKP ↔ PHL) untuk program KSO. Mendukung persetujuan
            Admin pemilik maupun <b>Akses Langsung</b> (dengan label keterangan konfirmasi tatap muka
            / lisan).
          </div>
        </div>
        <span className="bd b">Aktif: {activeCompanyCode}</span>
      </div>

      {!canCrud && (
        <AlertBanner tone="warn">
          Mode baca saja: Anda dapat memantau riwayat peminjaman KSO tanpa mengajukan atau
          menyetujui permintaan.
        </AlertBanner>
      )}

      {canCrud && isDevUser && (
        <AlertBanner tone="warn">
          Mode <b>Developer</b>: Anda dapat memantau peminjaman lintas perusahaan. Persetujuan
          permintaan KSO tetap memerlukan peran Admin perusahaan pemilik tenaga ahli.
        </AlertBanner>
      )}

      {canCrud && (
        <form
          onSubmit={onSubmit}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: '14px 0',
            borderTop: '1px solid var(--bd)',
            borderBottom: '1px solid var(--bd)',
            background: 'transparent',
          }}
        >
          <b style={{ fontSize: 13 }}>
            Pinjam Tenaga Ahli ke Perusahaan Aktif ({activeCompanyCode})
          </b>

          {borrowableEmployees.length === 0 ? (
            <div className="sub" style={{ fontSize: 12.5 }}>
              Belum ada tenaga ahli dengan perusahaan asal dari PT lain. Untuk meminjam via KSO,
              tetapkan <b>Perusahaan Asal</b> (NKP atau PHL) pada tombol Edit data tenaga ahli
              terlebih dahulu.
            </div>
          ) : (
            <>
              <div className="grid2">
                <label>
                  Pilih Tenaga Ahli (dari PT Lain)
                  <select
                    value={ksoEmployeeId}
                    onChange={(e) => onChangeEmployeeId(e.target.value)}
                    disabled={ksoBusy}
                    required
                  >
                    <option value="">— Pilih Tenaga Ahli —</option>
                    {borrowableEmployees.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        [{b.ownerCode}] {b.nama} — {b.jabatan}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Nama Proyek KSO
                  <input
                    type="text"
                    placeholder="Mis. KSO Pembangunan Jembatan Ruas Timur"
                    value={ksoProjectName}
                    onChange={(e) => onChangeProjectName(e.target.value)}
                    disabled={ksoBusy}
                    required
                  />
                </label>
              </div>

              <div className="grid2">
                <label>
                  Tanggal Mulai (Opsional)
                  <input
                    type="date"
                    value={ksoStartDate}
                    onChange={(e) => onChangeStartDate(e.target.value)}
                    disabled={ksoBusy}
                  />
                </label>
                <label>
                  Tanggal Selesai (Opsional)
                  <input
                    type="date"
                    value={ksoEndDate}
                    onChange={(e) => onChangeEndDate(e.target.value)}
                    disabled={ksoBusy}
                  />
                </label>
              </div>

              <div className="grid2">
                <label>
                  Metode Persetujuan
                  <select
                    value={effectiveApprovalMode}
                    onChange={(e) =>
                      onChangeApprovalMode(
                        e.target.value === 'direct' && canUseDirectKso ? 'direct' : 'request'
                      )
                    }
                    disabled={ksoBusy}
                  >
                    <option value="request">Ajukan Persetujuan Admin Perusahaan Pemilik</option>
                    {canUseDirectKso && (
                      <option value="direct">
                        Akses Langsung — Konfirmasi Tatap Muka / Lisan
                      </option>
                    )}
                  </select>
                </label>

                {effectiveApprovalMode === 'direct' && (
                  <label>
                    Label Keterangan Konfirmasi (Wajib)
                    <input
                      type="text"
                      placeholder="Mis. Sudah disetujui langsung oleh Direktur pada rapat KSO"
                      value={ksoDirectNote}
                      onChange={(e) => onChangeDirectNote(e.target.value)}
                      disabled={ksoBusy}
                      required
                    />
                  </label>
                )}
              </div>

              <div>
                <button type="submit" className="btn" disabled={ksoBusy}>
                  {ksoBusy
                    ? 'Memproses…'
                    : effectiveApprovalMode === 'direct'
                      ? 'Aktifkan Akses Langsung KSO'
                      : 'Kirim Permintaan Peminjaman KSO'}
                </button>
              </div>
            </>
          )}
        </form>
      )}

      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Tenaga Ahli</th>
              <th>Alur KSO</th>
              <th>Proyek &amp; Periode</th>
              <th>Mode &amp; Keterangan</th>
              <th>Status</th>
              {canCrud && <th style={{ textAlign: 'right' }}>Aksi</th>}
            </tr>
          </thead>
          <tbody>
            {loans.length === 0 ? (
              <tr>
                <td
                  colSpan={canCrud ? 6 : 5}
                  className="sub"
                  style={{ textAlign: 'center', padding: 16 }}
                >
                  Belum ada riwayat peminjaman tenaga ahli KSO.
                </td>
              </tr>
            ) : (
              loans.map((l) => {
                const statusText =
                  l.status === 'pending'
                    ? 'Menunggu Persetujuan'
                    : l.status === 'approved'
                      ? 'Aktif / Disetujui'
                      : l.status === 'returned'
                        ? 'Selesai / Dikembalikan'
                        : 'Ditolak'
                const badgeCls =
                  l.status === 'approved'
                    ? 'bd g'
                    : l.status === 'pending'
                      ? 'bd a'
                      : 'bd s'
                const busy = ksoBusyLoanId === l.id
                const hasMembershipsProp = Array.isArray(memberships)
                const isOwnerAdmin = !hasMembershipsProp
                  ? true
                  : memberships.some(
                      (m) => m.companyId === l.ownerCompanyId && m.effectiveRole === 'admin'
                    )
                const isBorrowerAdmin = !hasMembershipsProp
                  ? true
                  : memberships.some(
                      (m) => m.companyId === l.borrowerCompanyId && m.effectiveRole === 'admin'
                    )
                const isSelfRequester =
                  Boolean(currentUsername) &&
                  String(l.requestedBy || '').trim().toLowerCase() ===
                    String(currentUsername || '').trim().toLowerCase()
                const canApproveOrReject = isOwnerAdmin && !isSelfRequester
                const canReturn = isOwnerAdmin || isBorrowerAdmin

                return (
                  <tr key={l.id}>
                    <td>
                      <b>{l.employeeName}</b>
                      <div className="sub" style={{ fontSize: 11.5 }}>
                        {l.employeeJabatan}
                      </div>
                    </td>
                    <td>
                      <span className="bd b">{l.ownerCode}</span> →{' '}
                      <span className="bd b">{l.borrowerCode}</span>
                    </td>
                    <td>
                      <div>{l.projectName}</div>
                      {(l.startDate || l.endDate) && (
                        <div className="sub" style={{ fontSize: 11.5 }}>
                          {l.startDate || '?'} s/d {l.endDate || '?'}
                        </div>
                      )}
                    </td>
                    <td>
                      {l.approvalMode === 'direct' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span className="bd a" style={{ alignSelf: 'flex-start' }}>
                            Akses Langsung
                          </span>
                          <span className="sub" style={{ fontSize: 11.5 }}>
                            &ldquo;{l.directNote}&rdquo;
                          </span>
                        </div>
                      ) : (
                        <span className="sub" style={{ fontSize: 12 }}>
                          Persetujuan Sistem (oleh @{l.requestedBy})
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={badgeCls}>{statusText}</span>
                    </td>
                    {canCrud && (
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          {l.status === 'pending' && canApproveOrReject && (
                            <>
                              <button
                                type="button"
                                className="btn icon"
                                disabled={busy}
                                data-tip="Setujui KSO"
                                aria-label="Setujui peminjaman KSO"
                                onClick={() => onResolveLoan(l, 'approve')}
                              >
                                <IconCheck size={15} />
                              </button>
                              <button
                                type="button"
                                className="btn o icon danger"
                                disabled={busy}
                                data-tip="Tolak KSO"
                                aria-label="Tolak peminjaman KSO"
                                onClick={() => onResolveLoan(l, 'reject')}
                              >
                                <IconClose size={15} />
                              </button>
                            </>
                          )}
                          {l.status === 'approved' && canReturn && (
                            <button
                              type="button"
                              className="btn o icon"
                              disabled={busy}
                              data-tip="Kembalikan"
                              aria-label="Kembalikan tenaga ahli KSO"
                              onClick={() => onResolveLoan(l, 'return')}
                            >
                              <IconReturn size={15} />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
