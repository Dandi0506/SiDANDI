// Kontrak tipe data terpusat untuk modul Data Pegawai & Peminjaman Tenaga Ahli KSO.
import type { Employee, EmployeeStatus } from '../../types'

export interface KsoLoanItem {
  id: string
  employeeId: number
  employeeName: string
  employeeJabatan: string
  ownerCompanyId: string
  ownerCode: string
  ownerName: string
  borrowerCompanyId: string
  borrowerCode: string
  borrowerName: string
  projectName: string
  startDate: string
  endDate: string
  approvalMode: 'request' | 'direct'
  directNote: string
  status: 'pending' | 'approved' | 'rejected' | 'returned'
  requestedBy: string
  approvedBy: string | null
  createdAt: string
  resolvedAt: string | null
}

export interface BorrowableEmployeeItem {
  id: number
  nama: string
  jabatan: string
  ownerCompanyId: string
  ownerCode: string
  ownerName: string
  poolScope: string
}

export type PegawaiFilter = 'Semua' | EmployeeStatus
export type PegawaiSortKey = 'kodeUnik' | 'nama' | 'nip' | 'status'
export type PegawaiSortDir = 'asc' | 'desc'
export type NewEmployee = Omit<Employee, 'id'>
export type DetectedDocType = 'ktp' | 'npwp' | 'ijazah' | 'skk' | 'unknown'

export type PlaceholderGroupName =
  | 'Identitas & Pajak'
  | 'Alamat & Domisili'
  | 'Pendidikan (_1)'
  | 'Sertifikasi SKK (_1)'
  | 'Pengalaman Proyek (_1)'
  | 'Kepegawaian & Pengesahan'

export interface MasterPlaceholderField {
  key: string
  label: string
  group: PlaceholderGroupName
  multiline?: boolean
}
