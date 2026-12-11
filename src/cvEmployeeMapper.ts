import type { Employee, EmployeeStatus } from './types'

export const STORAGE_EMPLOYEES_KEY = 'sidandi_pegawai_docx_records_v2'
export const STORAGE_CV_VALUES_KEY = 'sidandi_cv_values_v1'

export interface EmployeeActiveLoan {
  id: string
  ownerCompanyId: string
  ownerCode: string
  projectName: string
  approvalMode: 'request' | 'direct'
  directNote?: string
}

export interface ExtendedEmployee extends Employee {
  kodeUnik?: string
  skk?: string
  pengalamanTahun?: number
  templateUrl?: string
  homeCompanyId?: string | null
  poolScope?: 'shared' | 'private'
  mobilizationStatus?: string
  activeLoan?: EmployeeActiveLoan
  placeholders: Record<string, string>
}

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function loadCvValuesFromStorage(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_CV_VALUES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export function loadExtendedEmployeesFromStorage(): ExtendedEmployee[] {
  try {
    const raw = localStorage.getItem(STORAGE_EMPLOYEES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed.map((item: Partial<ExtendedEmployee>, idx: number) => {
      const rawStatus = String(item.status ?? 'Aktif')
      const status: EmployeeStatus =
        rawStatus === 'Cuti' || rawStatus === 'Nonaktif' ? rawStatus : 'Aktif'
      const placeholders: Record<string, string> =
        item.placeholders && typeof item.placeholders === 'object' ? item.placeholders : {}

      return {
        id: typeof item.id === 'number' ? item.id : idx + 1,
        nama: String(item.nama ?? placeholders.nama ?? '').trim(),
        nip: String(item.nip ?? placeholders.nip ?? '').trim(),
        jabatan: String(item.jabatan ?? placeholders.jabatan ?? 'Tenaga Ahli').trim(),
        unit: String(item.unit ?? placeholders.unit ?? 'Umum').trim(),
        status,
        kodeUnik: item.kodeUnik ?? placeholders.kode_unik,
        skk: item.skk,
        pengalamanTahun: item.pengalamanTahun,
        templateUrl: item.templateUrl,
        placeholders,
      }
    })
  } catch {
    return []
  }
}

export function mapEmployeeToCvPlaceholders(
  emp: Employee,
  extraContext?: {
    proyekNama?: string
    tanggal?: string
    extended?: ExtendedEmployee | null
    cvValues?: Record<string, string>
  }
): Record<string, string> {
  const ext = extraContext?.extended ?? (emp as Partial<ExtendedEmployee>) ?? {}
  const storedPlaceholders: Record<string, string> =
    ext.placeholders && typeof ext.placeholders === 'object' ? ext.placeholders : {}
  const cvSnap = extraContext?.cvValues ?? {}

  const nama = String(
    storedPlaceholders.nama ||
      storedPlaceholders.nama_tenaga_ahli ||
      emp.nama ||
      ''
  ).trim()
  const nip = String(storedPlaceholders.nip || emp.nip || '').trim()
  const jabatan = String(
    storedPlaceholders.jabatan ||
      storedPlaceholders.posisi_yang_diusulkan ||
      storedPlaceholders.skk_okupasi_1 ||
      emp.jabatan ||
      ''
  ).trim()
  const unit = String(
    storedPlaceholders.unit ||
      storedPlaceholders.skk_klasifikasi_1 ||
      emp.unit ||
      ''
  ).trim()
  const status = String(storedPlaceholders.status_pegawai || emp.status || '').trim()

  const tempatTanggalLahir = String(
    storedPlaceholders.tempat_tanggal_lahir ||
      storedPlaceholders.ttl ||
      cvSnap.tempat_tanggal_lahir ||
      ''
  ).trim()

  const pendidikanJenjang1 = String(
    storedPlaceholders.pendidikan_jenjang_1 ||
      cvSnap.pendidikan_jenjang_1 ||
      ''
  ).trim()
  const pendidikanJurusan1 = String(
    storedPlaceholders.pendidikan_jurusan_1 ||
      cvSnap.pendidikan_jurusan_1 ||
      ''
  ).trim()
  const pendidikanInstitusi1 = String(
    storedPlaceholders.pendidikan_institusi_1 ||
      cvSnap.pendidikan_institusi_1 ||
      ''
  ).trim()
  const noIjazah1 = String(
    storedPlaceholders.no_ijazah_1 ||
      storedPlaceholders.pendidikan_no_ijazah_1 ||
      storedPlaceholders.no_ijazah ||
      cvSnap.no_ijazah_1 ||
      cvSnap.pendidikan_no_ijazah_1 ||
      cvSnap.no_ijazah ||
      ''
  ).trim()

  const skkOkupasi1 = String(
    storedPlaceholders.skk_okupasi_1 ||
      storedPlaceholders.jenis_Pendidikan ||
      cvSnap.skk_okupasi_1 ||
      cvSnap.jenis_Pendidikan ||
      ''
  ).trim()
  const skkNomor1 = String(
    storedPlaceholders.skk_nomor_1 ||
      storedPlaceholders.no_reg_certi ||
      cvSnap.skk_nomor_1 ||
      cvSnap.no_reg_certi ||
      ''
  ).trim()

  const namaPerusahaan = String(
    storedPlaceholders.nama_perusahaan ||
      extraContext?.proyekNama ||
      cvSnap.nama_perusahaan ||
      ''
  ).trim()

  const tempatTanggalPernyataan = String(
    storedPlaceholders.tempat_tanggal_pernyataan ||
      cvSnap.tempat_tanggal_pernyataan ||
      (extraContext?.tanggal ? `Ciamis, ${extraContext.tanggal}` : '')
  ).trim()

  const combined: Record<string, string> = {
    ...storedPlaceholders,
    kode_unik: ext.kodeUnik || storedPlaceholders.kode_unik || '',
    nama,
    nama_lengkap: nama,
    nama_personil: nama,
    nama_pegawai: nama,
    nama_tenaga_ahli: nama,
    nip,
    no_nip: nip,
    jabatan,
    jabatan_personil: jabatan,
    jabatan_tenaga_ahli: jabatan,
    posisi: jabatan,
    posisi_diusulkan: jabatan,
    posisi_yang_diusulkan: jabatan,
    nama_perusahaan: namaPerusahaan,
    unit,
    unit_kerja: unit,
    divisi: unit,
    status,
    status_pegawai: status,
    tempat_tanggal_lahir: tempatTanggalLahir,
    pendidikan_jenjang_1: pendidikanJenjang1,
    pendidikan_jurusan_1: pendidikanJurusan1,
    pendidikan_institusi_1: pendidikanInstitusi1,
    no_ijazah_1: noIjazah1,
    skk_okupasi_1: skkOkupasi1,
    skk_nomor_1: skkNomor1,
    tempat_tanggal_pernyataan: tempatTanggalPernyataan,
  }

  if (extraContext?.proyekNama && !combined.nama_proyek) {
    combined.nama_proyek = extraContext.proyekNama
  }
  if (extraContext?.tanggal && !combined.tanggal) {
    combined.tanggal = extraContext.tanggal
  }

  const normalizedMap: Record<string, string> = {}
  for (const [k, v] of Object.entries(combined)) {
    const cleanVal = String(v ?? '').trim()
    if (!cleanVal) continue
    normalizedMap[k] = cleanVal
    const nk = normalizeKey(k)
    if (nk && !normalizedMap[nk]) {
      normalizedMap[nk] = cleanVal
    }
  }

  return normalizedMap
}

export function mergeEmployeeIntoValues(
  currentValues: Record<string, string>,
  emp: Employee,
  options?: {
    proyekNama?: string
    tanggal?: string
    templateKeys?: string[]
    extended?: ExtendedEmployee | null
    cvValues?: Record<string, string>
  }
): Record<string, string> {
  const mapped = mapEmployeeToCvPlaceholders(emp, {
    proyekNama: options?.proyekNama,
    tanggal: options?.tanggal,
    extended: options?.extended,
    cvValues: options?.cvValues,
  })

  const next: Record<string, string> = { ...currentValues }

  for (const [key, val] of Object.entries(mapped)) {
    if (val) {
      next[key] = val
    }
  }

  for (const rawKey of options?.templateKeys ?? []) {
    const nk = normalizeKey(rawKey)
    const matchedVal = mapped[rawKey] ?? mapped[nk]
    if (matchedVal) {
      next[rawKey] = matchedVal
    }
  }

  return next
}