// Tipe data yang dipakai di seluruh aplikasi.

export type EmployeeStatus = 'Aktif' | 'Cuti' | 'Nonaktif'
export type ProjectStatus = 'Berjalan' | 'Selesai' | 'Tertunda'


export interface Employee {
  id: number
  nama: string
  nip: string
  jabatan: string
  unit: string
  status: EmployeeStatus
}

export interface ProjectDeliverable {
  label: string
  done: boolean
}

export interface ProjectSpmkMetadata {
  nomorSpmk?: string
  nomorKontrak?: string
  tanggalKontrak?: string
  penggunaJasa?: string
  lokasi?: string
  alamatInstansi?: string
  ppkNama?: string
  ppkNip?: string
  ppkJabatan?: string
  penyediaJasa?: string
  direkturPenyedia?: string
  durasiHari?: number
  nilaiKontrak?: string
  sumberDana?: string
  deliverables?: ProjectDeliverable[]
}

export interface Project {
  id?: number
  kode: string
  nama: string
  pic: string      // penanggung jawab
  periode: string
  progres: number  // 0-100
  status: ProjectStatus
  companyId?: string
  timezone?: string
  siteLat?: number | null
  siteLng?: number | null
  geofenceRadiusM?: number
  startDate?: string | null
  endDate?: string | null
  spmkMetadata?: ProjectSpmkMetadata
}

/** Satu baris timesheet: label proyek + jam kerja Senin..Minggu. */
export interface TimesheetRow {
  label: string
  jam: number[]
}
