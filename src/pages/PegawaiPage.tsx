// Halaman Data Pegawai: baca data .docx & PDF, cari, filter status, CRUD (admin & dev),
// form placeholder (boleh simpan walau kosong), kode unik, dan generate .docx per nama.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import PizZip from 'pizzip'
import * as pdfjsLib from 'pdfjs-dist'
import { createWorker } from 'tesseract.js'
import type { Employee, EmployeeStatus } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { Badge } from '../components/Badge'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { FloatingMenu } from '../components/FloatingMenu'
import { computeFloatingMenuPosition, type FloatingMenuPos } from '../components/floatingMenuPosition'
import { IconDownload, IconEdit, IconFileDoc, IconPlus, IconTrash, IconUpload } from '../components/ActionIcons'
import { initials, normalizeCleanText } from '../utils'
import { buildData, downloadBlob, renderDocx } from '../docx'
import { resolvePreviewServerBase } from '../previewPdfServer'
import {
  STORAGE_EMPLOYEES_KEY,
  type EmployeeActiveLoan,
  type ExtendedEmployee,
} from '../cvEmployeeMapper'
import { getStoredCompanyId, type CompanyMembership } from '../companyContext'

interface KsoLoanItem {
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

interface BorrowableEmployeeItem {
  id: number
  nama: string
  jabatan: string
  ownerCompanyId: string
  ownerCode: string
  ownerName: string
  poolScope: string
}

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

type Filter = 'Semua' | EmployeeStatus
type SortKey = 'kodeUnik' | 'nama' | 'nip' | 'status'
type SortDir = 'asc' | 'desc'
type NewEmployee = Omit<Employee, 'id'>
type DetectedDocType = 'ktp' | 'npwp' | 'ijazah' | 'skk' | 'unknown'

const FILTERS: Filter[] = ['Semua', 'Aktif', 'Cuti', 'Nonaktif']
const STATUSES: EmployeeStatus[] = ['Aktif', 'Cuti', 'Nonaktif']
const PROCESS_TIMEOUT_MS = 15000
const EMPLOYEE_PAGE_SIZE = 10

function getEmployeeWhatsapp(emp: ExtendedEmployee): string {
  const ph = emp.placeholders ?? {}
  return String(ph.whatsapp || ph.no_wa || ph.no_hp || ph.telepon || '').trim()
}

function getAllowedWhatsappRoles(emp: ExtendedEmployee): string[] {
  const raw = String(emp.placeholders?.whatsapp_roles || '').trim()
  if (!raw) return ['dev', 'admin']
  const parsed = raw
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r === 'dev' || r === 'admin' || r === 'user')
  return parsed.includes('dev') ? parsed : ['dev', ...parsed]
}

function normalizeWhatsappForUrl(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('0')) return `62${digits.slice(1)}`
  return digits
}

function IconWhatsapp() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.031 2c-5.516 0-9.969 4.453-9.969 9.969 0 1.766.469 3.484 1.344 5l-1.406 5.156 5.281-1.391c1.469.797 3.109 1.219 4.75 1.219 5.516 0 9.969-4.453 9.969-9.969S17.547 2 12.031 2zm5.813 14.078c-.25.703-1.438 1.344-2 1.422-.516.078-1.172.109-1.891-.125-.438-.141-1-.328-1.719-.641-3.031-1.313-5.016-4.375-5.172-4.578-.156-.203-1.234-1.641-1.234-3.125 0-1.484.781-2.219 1.063-2.516.281-.297.609-.375.813-.375.203 0 .406.004.578.012.188.008.438-.07.688.531.25.609.859 2.094.938 2.25.078.156.125.344.031.547-.094.203-.141.328-.297.5-.156.172-.313.391-.453.516-.156.141-.313.297-.141.594.172.297.781 1.281 1.672 2.078 1.156 1.031 2.125 1.344 2.422 1.5.297.156.469.125.641-.078.172-.203.734-.859.938-1.156.203-.297.406-.25.672-.141.266.109 1.719.813 2.016.953.297.141.484.219.563.344.078.125.078.719-.172 1.422z" />
    </svg>
  )
}

const MASTER_PLACEHOLDER_FIELDS: Array<{
  key: string
  label: string
  group:
    | 'Identitas & Pajak'
    | 'Alamat & Domisili'
    | 'Pendidikan (_1)'
    | 'Sertifikasi SKK (_1)'
    | 'Pengalaman Proyek (_1)'
    | 'Kepegawaian & Pengesahan'
  multiline?: boolean
}> = [
  { key: 'kode_unik', label: 'Kode Unik Tenaga Ahli', group: 'Identitas & Pajak' },
  { key: 'nama', label: 'Nama Lengkap & Gelar', group: 'Identitas & Pajak' },
  { key: 'nip', label: 'NIP / ID Pegawai', group: 'Identitas & Pajak' },
  { key: 'nik', label: 'NIK (KTP)', group: 'Identitas & Pajak' },
  { key: 'npwp', label: 'NPWP', group: 'Identitas & Pajak' },
  { key: 'tempat_lahir', label: 'Tempat Lahir', group: 'Identitas & Pajak' },
  { key: 'tanggal_lahir', label: 'Tanggal Lahir', group: 'Identitas & Pajak' },
  { key: 'tempat_tanggal_lahir', label: 'Tempat, Tanggal Lahir', group: 'Identitas & Pajak' },
  { key: 'jenis_kelamin', label: 'Jenis Kelamin', group: 'Identitas & Pajak' },
  { key: 'agama', label: 'Agama', group: 'Identitas & Pajak' },
  { key: 'status_perkawinan', label: 'Status Perkawinan', group: 'Identitas & Pajak' },
  { key: 'pekerjaan', label: 'Pekerjaan', group: 'Identitas & Pajak' },
  { key: 'kewarganegaraan', label: 'Kewarganegaraan', group: 'Identitas & Pajak' },

  { key: 'alamat', label: 'Alamat Jalan / No. Rumah', group: 'Alamat & Domisili', multiline: true },
  { key: 'rt_rw', label: 'RT / RW', group: 'Alamat & Domisili' },
  { key: 'kelurahan_desa', label: 'Kelurahan / Desa', group: 'Alamat & Domisili' },
  { key: 'kecamatan', label: 'Kecamatan', group: 'Alamat & Domisili' },
  { key: 'kabupaten_kota', label: 'Kabupaten / Kota', group: 'Alamat & Domisili' },
  { key: 'provinsi', label: 'Provinsi', group: 'Alamat & Domisili' },
  { key: 'alamat_lengkap', label: 'Alamat Lengkap Gabungan', group: 'Alamat & Domisili', multiline: true },

  { key: 'pendidikan_jenjang_1', label: 'Jenjang Pendidikan (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_institusi_1', label: 'Perguruan Tinggi / Institusi (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_jurusan_1', label: 'Jurusan / Prodi (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_tanggal_lulus_1', label: 'Tanggal Lulus (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_no_ijazah_1', label: 'Nomor Ijazah (_1)', group: 'Pendidikan (_1)' },

  { key: 'skk_nomor_1', label: 'Nomor Sertifikat / Registrasi SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_klasifikasi_1', label: 'Klasifikasi SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_bidang_1', label: 'Subklasifikasi / Bidang SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_jenjang_1', label: 'Jenjang / Level SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_okupasi_1', label: 'Okupasi / Jabatan Kerja SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_lembaga_1', label: 'Lembaga Sertifikasi / LSP / LPJK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_masa_berlaku_1', label: 'Masa Berlaku SKK (_1)', group: 'Sertifikasi SKK (_1)' },

  { key: 'nama_proyek_1', label: 'Nama Proyek / Pekerjaan (_1)', group: 'Pengalaman Proyek (_1)', multiline: true },
  { key: 'lokasi_proyek_1', label: 'Lokasi Proyek (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'pengguna_jasa_1', label: 'Pengguna Jasa (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'jabatan_1', label: 'Posisi Penugasan (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'periode_1', label: 'Periode Proyek (_1)', group: 'Pengalaman Proyek (_1)' },

  { key: 'status_pegawai', label: 'Status Pegawai (Aktif/Cuti/Nonaktif)', group: 'Kepegawaian & Pengesahan' },
  { key: 'jabatan', label: 'Jabatan / Posisi Utama', group: 'Kepegawaian & Pengesahan' },
  { key: 'unit', label: 'Unit Kerja / Divisi', group: 'Kepegawaian & Pengesahan' },
  { key: 'nama_perusahaan', label: 'Nama Perusahaan', group: 'Kepegawaian & Pengesahan' },
  { key: 'tempat_tanggal_pernyataan', label: 'Tempat & Tanggal Pernyataan', group: 'Kepegawaian & Pengesahan' },
]

function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'ProcessTimeoutError'
  return err
}

function runWithTimeout<T>(task: () => Promise<T>, timeoutMs = PROCESS_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(createTimeoutError(timeoutMs))
    }, timeoutMs)

    task()
      .then((res) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(res)
      })
      .catch((err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      })
  })
}

function createEmptyPlaceholderMap(overrides: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {}
  for (const field of MASTER_PLACEHOLDER_FIELDS) {
    base[field.key] = String(overrides[field.key] ?? '')
  }
  for (const [k, v] of Object.entries(overrides)) {
    base[k] = String(v ?? '')
  }
  return base
}

function generateUniqueEmployeeCode(existingCodes: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const rand = Math.floor(100000 + Math.random() * 900000)
    const code = `TA-${rand}`
    if (!existingCodes.has(code)) return code
  }
  return `TA-${Date.now().toString().slice(-6)}`
}

function sanitizeDocxFileName(rawName: string, fallbackCode: string): string {
  const clean = normalizeCleanText(rawName || fallbackCode || 'Tenaga_Ahli')
    .replace(/[/\\?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${clean || 'Tenaga_Ahli'}.docx`
}

function cleanPersonName(rawName: string, fallbackCode: string): string {
  const cleaned = normalizeCleanText(rawName).replace(/^Data\s+/i, '').trim()
  return cleaned || `Tenaga Ahli ${fallbackCode}`
}

function toEmployeeFromPlaceholders(
  id: number,
  placeholders: Record<string, string>,
  fallbackCode: string,
  templateUrl?: string
): ExtendedEmployee {
  const kodeUnik = normalizeCleanText(placeholders.kode_unik || fallbackCode) || fallbackCode
  const nama = cleanPersonName(placeholders.nama || '', kodeUnik)
  const nip = normalizeCleanText(placeholders.nip || kodeUnik) || kodeUnik
  const jabatan = normalizeCleanText(placeholders.jabatan || placeholders.skk_okupasi_1 || '') || 'Tenaga Ahli'
  const unit = normalizeCleanText(placeholders.unit || placeholders.skk_klasifikasi_1 || 'Umum') || 'Umum'
  const rawStatus = normalizeCleanText(placeholders.status_pegawai || '')
  const status: EmployeeStatus =
    rawStatus === 'Cuti' || rawStatus === 'Nonaktif' ? rawStatus : 'Aktif'

  const skkParts = [
    normalizeCleanText(placeholders.skk_okupasi_1),
    normalizeCleanText(placeholders.skk_nomor_1) ? `(${normalizeCleanText(placeholders.skk_nomor_1)})` : '',
  ].filter(Boolean)

  const mergedPlaceholders = createEmptyPlaceholderMap({
    ...placeholders,
    kode_unik: kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status_pegawai: status,
  })

  return {
    id,
    kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status,
    skk: skkParts.length > 0 ? skkParts.join(' ') : undefined,
    templateUrl,
    placeholders: mergedPlaceholders,
  }
}

function normalizeServerEmployee(raw: unknown, idx: number): ExtendedEmployee | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const ph =
    r.placeholders && typeof r.placeholders === 'object' && !Array.isArray(r.placeholders)
      ? (r.placeholders as Record<string, string>)
      : {}
  const fallbackCode = `TA-${100000 + idx}`
  const kodeUnik = normalizeCleanText(r.kodeUnik ?? r.kode_unik ?? ph.kode_unik ?? fallbackCode) || fallbackCode
  const nama = cleanPersonName(normalizeCleanText(r.nama ?? ph.nama ?? ''), kodeUnik)
  const nip = normalizeCleanText(r.nip ?? ph.nip ?? kodeUnik) || kodeUnik
  const jabatan = normalizeCleanText(r.jabatan ?? ph.jabatan ?? 'Tenaga Ahli') || 'Tenaga Ahli'
  const unit = normalizeCleanText(r.unit ?? ph.unit ?? 'Umum') || 'Umum'
  const rawStatus = normalizeCleanText(r.status ?? ph.status_pegawai ?? 'Aktif')
  const status: EmployeeStatus =
    rawStatus === 'Cuti' || rawStatus === 'Nonaktif' ? rawStatus : 'Aktif'
  const id = Number(r.id) || idx + 1

  const skkParts = [
    normalizeCleanText(ph.skk_okupasi_1),
    normalizeCleanText(ph.skk_nomor_1) ? `(${normalizeCleanText(ph.skk_nomor_1)})` : '',
  ].filter(Boolean)

  const rawHome = r.homeCompanyId ?? r.home_company_id
  const homeCompanyId =
    rawHome === null || rawHome === '' || rawHome === undefined
      ? null
      : String(rawHome).trim().toLowerCase()
  const rawPool = String(r.poolScope ?? r.pool_scope ?? 'shared').trim().toLowerCase()
  const poolScope: 'shared' | 'private' = rawPool === 'private' ? 'private' : 'shared'
  const mobilizationStatus = String(r.mobilizationStatus ?? r.mobilization_status ?? 'tersedia').trim()
  const rawLoan = r.activeLoan && typeof r.activeLoan === 'object' ? (r.activeLoan as EmployeeActiveLoan) : undefined

  return {
    id,
    kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status,
    skk: normalizeCleanText(r.skk) || (skkParts.length > 0 ? skkParts.join(' ') : undefined),
    templateUrl: normalizeCleanText(r.templateUrl ?? r.template_url) || undefined,
    homeCompanyId,
    poolScope,
    mobilizationStatus,
    activeLoan: rawLoan,
    placeholders: createEmptyPlaceholderMap({
      ...ph,
      kode_unik: kodeUnik,
      nama,
      nip,
      jabatan,
      unit,
      status_pegawai: status,
    }),
  }
}

function parseDocxBufferToPlaceholders(arrayBuffer: ArrayBuffer): Record<string, string> {
  const zip = new PizZip(arrayBuffer)
  const docXml = zip.file('word/document.xml')?.asText()
  if (!docXml) return {}

  const extracted: Record<string, string> = {}

  const extractCellText = (cellXml: string): string => {
    const texts: string[] = []
    const tMatches = cellXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)
    for (const m of tMatches) {
      texts.push(
        m[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
      )
    }
    return normalizeCleanText(texts.join(''))
  }

  const rowMatches = docXml.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)
  for (const rMatch of rowMatches) {
    const cells: string[] = []
    const cellMatches = rMatch[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)
    for (const cMatch of cellMatches) {
      cells.push(extractCellText(cMatch[1]))
    }

    if (cells.length >= 3) {
      const tagMatch = cells[1].match(/^\{\s*([a-zA-Z0-9_]+)\s*\}$/)
      if (tagMatch) {
        const key = tagMatch[1]
        const val = cells[2]
        if (!/^\{.*\}$/.test(val)) {
          extracted[key] = val
        }
      }
    }

    for (const cellText of cells) {
      const tagMatch = cellText.match(/^\{\s*([a-zA-Z0-9_]+)\s*\}$/)
      if (tagMatch && !(tagMatch[1] in extracted)) {
        extracted[tagMatch[1]] = ''
      }
    }
  }

  return extracted
}

function detectPageDocType(text: string): DetectedDocType {
  const upper = text.toUpperCase()
  if (
    upper.includes('SERTIFIKAT KOMPETENSI') ||
    upper.includes('SUBKLASIFIKASI') ||
    upper.includes('KUALIFIKASI') ||
    upper.includes('OKUPASI') ||
    upper.includes('LEMBAGA PENGEMBANGAN JASA KONSTRUKSI')
  ) {
    return 'skk'
  }
  if (
    upper.includes('IJAZAH') ||
    upper.includes('PROGRAM STUDI') ||
    upper.includes('NOMOR INDUK MAHASISWA') ||
    upper.includes('DINYATAKAN LULUS') ||
    upper.includes('NOMOR SERI')
  ) {
    return 'ijazah'
  }
  if (
    upper.includes('NPWP') ||
    upper.includes('KPP PRATAMA') ||
    upper.includes('TANGGAL TERDAFTAR')
  ) {
    return 'npwp'
  }
  if (
    upper.includes('NIK') ||
    upper.includes('KECAMATAN') ||
    upper.includes('KEL/DESA') ||
    upper.includes('STATUS PERKAWINAN')
  ) {
    return 'ktp'
  }
  return 'unknown'
}

function splitTempatTanggalLahir(ttlText: string): {
  tempatLahir?: string
  tanggalLahir?: string
} {
  const cleaned = normalizeCleanText(ttlText)
  if (!cleaned) return {}

  const commaMatch = cleaned.match(
    /^([A-ZÀ-Ža-zà-ž\s.-]+?)\s*,\s*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})$/
  )
  if (commaMatch) {
    return {
      tempatLahir: normalizeCleanText(commaMatch[1]),
      tanggalLahir: normalizeCleanText(commaMatch[2]),
    }
  }

  const dateOnlyMatch = cleaned.match(
    /(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/
  )
  if (dateOnlyMatch) {
    const tanggalLahir = normalizeCleanText(dateOnlyMatch[1])
    const tempatLahir = normalizeCleanText(
      cleaned.replace(dateOnlyMatch[0], '').replace(/[,/:-]+$/, '')
    )
    return {
      tempatLahir: tempatLahir || undefined,
      tanggalLahir,
    }
  }

  return { tempatLahir: cleaned }
}

function extractFromKtpBlock(block: string, out: Record<string, string>) {
  const nik = block.match(/\b(\d{16})\b/)
  if (nik) out.nik = nik[1]

  const nama = block.match(
    /(?:^|\n|\s)Nama\s*[:-]?\s*([A-ZÀ-Ž][A-ZÀ-Ž\s.,']+?)(?=\s+(?:Tempat|Jenis|Gol|Alamat|RT|Kel|Kec|Agama|Status|Pekerjaan|Kewarganegaraan|Berlaku|\n|$))/i
  )
  if (nama) {
    const cleanedName = normalizeCleanText(nama[1]).replace(/^Data\s+/i, '')
    if (cleanedName && !/^NIK\b/i.test(cleanedName)) {
      out.nama = cleanedName
    }
  }

  const ttl = block.match(
    /Tempat\s*\/?\s*(?:Tgl|Tanggal)\s*Lahir\s*[:-]?\s*([^\n]+?)(?=\s+(?:Jenis|Gol|Alamat|RT|Kel|Kec|Agama|Status|Pekerjaan|\n|$))/i
  )
  if (ttl) {
    const rawTtl = normalizeCleanText(ttl[1].replace(/^[:-]\s*/, ''))
    out.tempat_tanggal_lahir = rawTtl
    const parts = splitTempatTanggalLahir(rawTtl)
    if (parts.tempatLahir && !out.tempat_lahir) out.tempat_lahir = parts.tempatLahir
    if (parts.tanggalLahir && !out.tanggal_lahir) out.tanggal_lahir = parts.tanggalLahir
  }

  const jk = block.match(/\b(LAKI-LAKI|PEREMPUAN)\b/i)
  if (jk) out.jenis_kelamin = normalizeCleanText(jk[1])

  const alamat = block.match(
    /(?:^|\n|\s)Alamat\s*[:-]?\s*([^\n]+?)(?=\s+(?:RT\s*\/?\s*RW|Kel|Kec|Agama|Status|\n|$))/i
  )
  if (alamat) out.alamat = normalizeCleanText(alamat[1].replace(/^[:-]\s*/, ''))

  const rtRw = block.match(/RT\s*\/?\s*RW\s*[:-]?\s*(\d{1,3}\s*\/\s*\d{1,3})/i)
  if (rtRw) out.rt_rw = normalizeCleanText(rtRw[1])

  const kel = block.match(
    /(?:Kel\s*\/?\s*Desa|Kelurahan|Desa)\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Kecamatan|Kec\b|Agama|Status|Pekerjaan|\n|$))/i
  )
  if (kel) out.kelurahan_desa = normalizeCleanText(kel[1].replace(/^[:-]\s*/, ''))

  const kec = block.match(
    /(?:Kecamatan|Kec)\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Agama|Status|Pekerjaan|Kewarganegaraan|Kabupaten|Kota|\n|$))/i
  )
  if (kec) out.kecamatan = normalizeCleanText(kec[1].replace(/^[:-]\s*/, ''))

  const kab = block.match(
    /\b(?:KOTA|KABUPATEN|KAB\.?)\s+([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:\d{16}|NIK|Nama|Provinsi|\n|$))/i
  )
  if (kab) {
    const prefix = /^KAB/i.test(kab[0].trim()) ? 'Kabupaten' : 'Kota'
    out.kabupaten_kota = normalizeCleanText(`${prefix} ${kab[1]}`)
  }

  const prov = block.match(
    /\bPROVINSI\s+([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:KOTA|KABUPATEN|\n|$))/i
  )
  if (prov) out.provinsi = normalizeCleanText(prov[1])

  const agama = block.match(
    /\bAgama\s*[:-]?\s*(ISLAM|KRISTEN|KATOLIK|HINDU|BUDDHA|KONGHUCU)\b/i
  )
  if (agama) out.agama = normalizeCleanText(agama[1])

  const kawin = block.match(
    /\bStatus\s*Perkawinan\s*[:-]?\s*(BELUM KAWIN|KAWIN|CERAI HIDUP|CERAI MATI)\b/i
  )
  if (kawin) out.status_perkawinan = normalizeCleanText(kawin[1])

  const kerja = block.match(
    /\bPekerjaan\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s/.-]+?)(?=\s+(?:Kewarganegaraan|Berlaku|\n|$))/i
  )
  if (kerja) out.pekerjaan = normalizeCleanText(kerja[1].replace(/^[:-]\s*/, ''))

  const wni = block.match(/\bKewarganegaraan\s*[:-]?\s*(WNI|WNA)\b/i)
  if (wni) out.kewarganegaraan = normalizeCleanText(wni[1])
}

function extractFromNpwpBlock(block: string, out: Record<string, string>) {
  const npwpFormatted = block.match(/\b(\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3})\b/)
  const npwp16 = block.match(/(?:NPWP|NIK\s*\/\s*NPWP)\s*[:-]?\s*(\d{16})\b/i)
  if (npwpFormatted) {
    out.npwp = npwpFormatted[1]
  } else if (npwp16) {
    out.npwp = npwp16[1]
  }

  const nik = block.match(/\b(\d{16})\b/)
  if (nik && !out.nik) out.nik = nik[1]
}

function extractFromIjazahBlock(block: string, out: Record<string, string>) {
  const noIjazah = block.match(
    /(?:Nomor\s*Ijazah|No\.?\s*Ijazah|Nomor\s*Keputusan|PIN)\s*[:-]?\s*([A-Z0-9./-]{5,})/i
  )
  if (noIjazah) out.pendidikan_no_ijazah_1 = normalizeCleanText(noIjazah[1])

  const univ = block.match(
    /\b((?:UNIVERSITAS|INSTITUT|SEKOLAH\s+TINGGI|POLITEKNIK)\s+[A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Keputusan|Nomor|Program|Fakultas|NIM|\n|$))/i
  )
  if (univ) {
    out.pendidikan_institusi_1 = normalizeCleanText(univ[1])
    out.pendidikan_jenjang_1 = out.pendidikan_jenjang_1 || 'S1'
  }

  const tglLulus = block.match(
    /(?:dinyatakan\s+lulus\s+(?:pada\s+)?tanggal|Tanggal\s+Lulus)\s*[:-]?\s*([^\n]+?)(?=\s+(?:dan\s+memenuhi|Program|Nomor|\n|$))/i
  )
  if (tglLulus) out.pendidikan_tanggal_lulus_1 = normalizeCleanText(tglLulus[1])

  const prodi = block.match(
    /Program\s*Studi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Kepada|Diberikan|Gelar|Nomor|\n|$))/i
  )
  if (prodi) out.pendidikan_jurusan_1 = normalizeCleanText(prodi[1])
}

function extractFromSkkBlock(block: string, out: Record<string, string>) {
  const noSert = block.match(
    /(?:Nomor\s*Sertifikat(?:\s*\/\s*Certificate\s*Number)?|Nomor\s*Registrasi)\s*[:-]?\s*([0-9.\s]{12,}?)(?=\s+(?:Dengan\s+ini|This\s+certifies|Klasifikasi|Subklasifikasi|\n|$))/i
  )
  if (noSert) out.skk_nomor_1 = normalizeCleanText(noSert[1])

  const klas = block.match(
    /\bKlasifikasi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Classification|Subklasifikasi|\n|$))/i
  )
  if (klas) out.skk_klasifikasi_1 = normalizeCleanText(klas[1])

  const subklas = block.match(
    /\bSubklasifikasi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Subclassification|Kualifikasi|\n|$))/i
  )
  if (subklas) out.skk_bidang_1 = normalizeCleanText(subklas[1])

  const jenjang = block.match(
    /\bJenjang\s*[:-]?\s*([0-9]+\s*\([^)]+\)|[A-ZÀ-Ž0-9\s()-]+?)(?=\s+(?:Level|Okupasi|\n|$))/i
  )
  if (jenjang) out.skk_jenjang_1 = normalizeCleanText(jenjang[1])

  const okupasi = block.match(
    /(?:\bOkupasi|Kualifikasi\s*\/\s*Kompetensi)\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Occupation|Sertifikat|Ditetapkan|Lembaga|\n|$))/i
  )
  if (okupasi) {
    const val = normalizeCleanText(okupasi[1])
    out.skk_okupasi_1 = val
    if (!out.jabatan) out.jabatan = val
  }

  const lsp = block.match(
    /\b(Lembaga\s+Sertifikasi\s+Profesi\s+[A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:AsTI\s+Professional|CONSTRUCTION\s+SERVICES|Ditetapkan|\n|$))/i
  )
  if (lsp) out.skk_lembaga_1 = normalizeCleanText(lsp[1])

  const berlaku = block.match(/Sertifikat\s+ini\s+berlaku\s+untuk\s+\d+\s*\([^)]+\)\s*tahun/i)
  if (berlaku) {
    out.skk_masa_berlaku_1 = normalizeCleanText(berlaku[0])
  }
}

async function parsePdfFileToPlaceholders(file: File): Promise<Record<string, string>> {
  const buffer = await file.arrayBuffer()
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise
  const worker = await createWorker('ind+eng')

  const buckets: Record<DetectedDocType, string[]> = {
    ktp: [],
    npwp: [],
    ijazah: [],
    skk: [],
    unknown: [],
  }

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum)
      const textContent = await page.getTextContent()
      let pageText = textContent.items
        .map((item: unknown) => {
          if (typeof item === 'object' && item !== null && 'str' in item) {
            return String((item as { str?: unknown }).str ?? '')
          }
          return ''
        })
        .join(' ')
        .trim()

      if (pageText.length < 40) {
        const viewport = page.getViewport({ scale: 2 })
        const canvas = document.createElement('canvas')
        canvas.width = viewport.width
        canvas.height = viewport.height
        const ctx = canvas.getContext('2d')
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise
          const { data } = await worker.recognize(canvas)
          pageText = data.text
        }
      }

      const docType = detectPageDocType(pageText)
      buckets[docType].push(pageText)
    }
  } finally {
    await worker.terminate()
  }

  const extracted: Record<string, string> = {}

  extractFromKtpBlock([...buckets.ktp, ...buckets.unknown].join('\n\n'), extracted)
  extractFromNpwpBlock([...buckets.npwp, ...buckets.unknown].join('\n\n'), extracted)
  extractFromIjazahBlock([...buckets.ijazah, ...buckets.unknown].join('\n\n'), extracted)
  extractFromSkkBlock([...buckets.skk, ...buckets.unknown].join('\n\n'), extracted)

  if (extracted.nama) {
    extracted.nama = normalizeCleanText(extracted.nama).replace(/^Data\s+/i, '')
  }

  const alamatParts = [
    extracted.alamat,
    extracted.rt_rw ? `RT/RW ${extracted.rt_rw}` : '',
    extracted.kelurahan_desa ? `Kel. ${extracted.kelurahan_desa}` : '',
    extracted.kecamatan ? `Kec. ${extracted.kecamatan}` : '',
    extracted.kabupaten_kota,
    extracted.provinsi,
  ]
    .map((x) => normalizeCleanText(x))
    .filter(Boolean)

  if (alamatParts.length > 0 && !extracted.alamat_lengkap) {
    extracted.alamat_lengkap = alamatParts.join(', ')
  }

  return extracted
}

function readStoredEmployees(): ExtendedEmployee[] | null {
  clearStoredEmployees()
  return null
}

function writeStoredEmployees(_items: ExtendedEmployee[], broadcast = true): void {
  clearStoredEmployees()
  if (broadcast && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sidandi:employees-changed'))
  }
}

function clearStoredEmployees(): void {
  try {
    localStorage.removeItem(STORAGE_EMPLOYEES_KEY)
  } catch {
    // Abaikan jika penyimpanan tidak tersedia
  }
}

interface Props {
  active: boolean
  employees: Employee[]
  session?: AuthSession | null
  memberships?: CompanyMembership[]
  isSystemDev?: boolean
  onAdd: (e: NewEmployee) => void
  onUpdate?: (e: Employee) => void
  onDelete: (id: number) => void
}

export default function PegawaiPage({
  active,
  employees,
  session,
  memberships,
  isSystemDev,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const canCrud = session?.role === 'admin' || session?.role === 'dev'
  const apiBaseUrl = resolvePreviewServerBase()

  const [masterTemplateUrl, setMasterTemplateUrl] = useState('')

  useEffect(() => {
    if (!active || !apiBaseUrl || !session?.token) return
    let cancelled = false
    fetch(`${apiBaseUrl}/api/templates`, {
      headers: {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        Authorization: `Bearer ${session.token}`,
      },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((tree) => {
        if (cancelled || !tree || typeof tree !== 'object') return
        const entries: Array<{ name: string; url: string }> = []
        for (const folders of Object.values(tree as Record<string, Record<string, Array<{ fileName?: string; name?: string; url?: string }>>>)) {
          if (!folders || typeof folders !== 'object') continue
          for (const items of Object.values(folders)) {
            if (!Array.isArray(items)) continue
            for (const item of items) {
              if (!item?.url) continue
              const resolvedUrl = item.url.startsWith('/') ? `${apiBaseUrl}${item.url}` : item.url
              entries.push({ name: String(item.fileName || item.name || ''), url: resolvedUrl })
            }
          }
        }
        const specific = entries.find((e) =>
          /Template_Master_Data_Tenaga_Ahli_Referensi\.docx$/i.test(e.name)
        )
        const anyMaster = entries.find((e) => /master|pegawai|tenaga.?ahli/i.test(e.name))
        const picked = specific?.url || anyMaster?.url || entries[0]?.url || ''
        setMasterTemplateUrl(picked)
      })
      .catch(() => {
        // Abaikan jika daftar template belum tersedia
      })
    return () => {
      cancelled = true
    }
  }, [active, apiBaseUrl, session?.token])

  const [records, setRecords] = useState<ExtendedEmployee[]>(() => {
    const stored = readStoredEmployees()
    if (stored && stored.length > 0) return stored
    if (employees.length > 0) {
      return employees.map((emp, idx) =>
        toEmployeeFromPlaceholders(
          emp.id,
          {
            kode_unik: `TA-${300000 + idx}`,
            nama: emp.nama,
            nip: emp.nip,
            jabatan: emp.jabatan,
            unit: emp.unit,
            status_pegawai: emp.status,
          },
          `TA-${300000 + idx}`
        )
      )
    }
    return []
  })

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('Semua')
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [showImportMenu, setShowImportMenu] = useState(false)
  const [importMenuPos, setImportMenuPos] = useState<FloatingMenuPos | null>(null)
  const [openRowMenuId, setOpenRowMenuId] = useState<number | null>(null)
  const [openRowMenuPos, setOpenRowMenuPos] = useState<FloatingMenuPos | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [draftHomeCompanyId, setDraftHomeCompanyId] = useState<string>(() => getStoredCompanyId())
  const [draftPoolScope, setDraftPoolScope] = useState<'shared' | 'private'>('shared')
  const [draftPlaceholders, setDraftPlaceholders] = useState<Record<string, string>>(() =>
    createEmptyPlaceholderMap()
  )
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string>('')
  const [loadingLabel, setLoadingLabel] = useState<string>('')
  const [exportingId, setExportingId] = useState<number | null>(null)

  // State Tahap 3: Peminjaman Tenaga Ahli KSO
  const [showKsoPanel, setShowKsoPanel] = useState(false)
  const [activeCompanyCode, setActiveCompanyCode] = useState<string>(() =>
    getStoredCompanyId().toUpperCase()
  )
  const [ksoLoans, setKsoLoans] = useState<KsoLoanItem[]>([])
  const [borrowableEmployees, setBorrowableEmployees] = useState<BorrowableEmployeeItem[]>([])
  const [ksoEmployeeId, setKsoEmployeeId] = useState<string>('')
  const [ksoProjectName, setKsoProjectName] = useState<string>('')
  const [ksoStartDate, setKsoStartDate] = useState<string>('')
  const [ksoEndDate, setKsoEndDate] = useState<string>('')
  const [ksoApprovalMode, setKsoApprovalMode] = useState<'request' | 'direct'>('request')
  const [ksoDirectNote, setKsoDirectNote] = useState<string>('')
  const [ksoBusy, setKsoBusy] = useState(false)
  const [ksoBusyLoanId, setKsoBusyLoanId] = useState('')
  const [companySyncTick, setCompanySyncTick] = useState(0)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  // State Kontak WhatsApp TA (khusus mode DEV)
  const [waModalEmp, setWaModalEmp] = useState<ExtendedEmployee | null>(null)
  const [waDraft, setWaDraft] = useState('')
  const [waAllowAdmin, setWaAllowAdmin] = useState(true)
  const [waAllowUser, setWaAllowUser] = useState(false)
  const [waBusy, setWaBusy] = useState(false)

  const dialog = useRef<HTMLDialogElement>(null)
  const docxFileInputRef = useRef<HTMLInputElement>(null)
  const pdfToolbarInputRef = useRef<HTMLInputElement>(null)
  const pdfModalInputRef = useRef<HTMLInputElement>(null)
  const actionSeqRef = useRef(0)

  const isDevUser = Boolean(isSystemDev ?? session?.role === 'dev')
  const selectedBorrowable =
    borrowableEmployees.find((b) => String(b.id) === ksoEmployeeId) ?? null
  const canUseDirectKso = Boolean(
    selectedBorrowable &&
      (memberships || []).some(
        (m) => m.companyId === selectedBorrowable.ownerCompanyId && m.effectiveRole === 'admin'
      )
  )
  const effectiveKsoApprovalMode: 'request' | 'direct' = canUseDirectKso
    ? ksoApprovalMode
    : 'request'

  function openWaModal(emp: ExtendedEmployee) {
    const existingWa = getEmployeeWhatsapp(emp)
    const roles = getAllowedWhatsappRoles(emp)
    setWaModalEmp(emp)
    setWaDraft(existingWa)
    setWaAllowAdmin(roles.includes('admin'))
    setWaAllowUser(roles.includes('user'))
  }

  async function saveWaContact(deleteNumber = false) {
    if (!waModalEmp || !apiBaseUrl || !session?.token) return
    const normalized = deleteNumber ? '' : normalizeWhatsappForUrl(waDraft)
    if (!deleteNumber && (!normalized || normalized.length < 9)) {
      setErrorMessage('Masukkan nomor WhatsApp yang valid (minimal 9 digit).')
      return
    }
    setWaBusy(true)
    setErrorMessage('')
    try {
      const roles: string[] = ['dev']
      if (!deleteNumber && waAllowAdmin) roles.push('admin')
      if (!deleteNumber && waAllowUser) roles.push('user')
      const nextPh: Record<string, string> = {
        ...(waModalEmp.placeholders ?? {}),
        whatsapp: normalized,
        no_wa: normalized,
        whatsapp_roles: normalized ? roles.join(',') : '',
      }
      const res = await fetch(`${apiBaseUrl}/api/employees/${encodeURIComponent(String(waModalEmp.id))}`, {
        method: 'PUT',
        headers: { ...buildHeaders(true), 'X-Company-Id': getStoredCompanyId() },
        body: JSON.stringify({
          kodeUnik: waModalEmp.kodeUnik,
          nama: waModalEmp.nama,
          nip: waModalEmp.nip,
          jabatan: waModalEmp.jabatan,
          unit: waModalEmp.unit,
          status: waModalEmp.status,
          skk: waModalEmp.skk ?? null,
          placeholders: nextPh,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(data?.error || `Gagal menyimpan kontak WA (HTTP ${res.status})`)
      setRecords((prev) =>
        prev.map((item) => (item.id === waModalEmp.id ? { ...item, placeholders: nextPh } : item))
      )
      window.dispatchEvent(new CustomEvent('sidandi:employees-changed'))
      setStatusMessage(
        deleteNumber
          ? `Nomor WhatsApp ${waModalEmp.nama} berhasil dihapus.`
          : `Nomor WhatsApp ${waModalEmp.nama} berhasil disimpan.`
      )
      setWaModalEmp(null)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menyimpan kontak WhatsApp.')
    } finally {
      setWaBusy(false)
    }
  }

  const isBusy = Boolean(loadingLabel) || exportingId !== null

  function buildHeaders(withJson = false): Record<string, string> {
    return {
      ...(withJson ? { 'Content-Type': 'application/json' } : {}),
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
    }
  }

  async function fetchEmployeesFromDb(): Promise<ExtendedEmployee[] | null> {
    if (!apiBaseUrl || !session?.token) return null
    const res = await fetch(`${apiBaseUrl}/api/employees`, {
      headers: buildHeaders(false),
    })
    if (!res.ok) {
      throw new Error(`Gagal memuat pegawai (HTTP ${res.status})`)
    }
    const data = await res.json()
    const rawList = Array.isArray(data?.employees) ? data.employees : []
    return rawList
      .map((item: unknown, idx: number) => normalizeServerEmployee(item, idx))
      .filter((item: ExtendedEmployee | null): item is ExtendedEmployee => item !== null)
  }

  async function fetchKsoLoans() {
    if (!apiBaseUrl || !session?.token) return
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans`, {
        headers: buildHeaders(false),
      })
      if (!res.ok) return
      const data = await res.json().catch(() => ({}))
      if (data?.activeCompanyId) {
        setActiveCompanyCode(String(data.activeCompanyId).toUpperCase())
      }
      setKsoLoans(Array.isArray(data?.loans) ? (data.loans as KsoLoanItem[]) : [])
      setBorrowableEmployees(
        Array.isArray(data?.borrowableEmployees)
          ? (data.borrowableEmployees as BorrowableEmployeeItem[])
          : []
      )
    } catch {
      // Abaikan jika gagal memuat daftar pinjaman KSO
    }
  }

  useEffect(() => {
    const onCompanyChanged = () => {
      setActiveCompanyCode(getStoredCompanyId().toUpperCase())
      setCompanySyncTick((n) => n + 1)
    }
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    return () => window.removeEventListener('sidandi:company-changed', onCompanyChanged)
  }, [])

  useEffect(() => {
    if (!active) return
    let cancelled = false

    async function syncEmployees() {
      if (!apiBaseUrl || !session?.token) return
      setLoadingLabel('Memuat data pegawai...')
      try {
        let list = await fetchEmployeesFromDb()
        if (!list) return

        if (list.length === 0 && getStoredCompanyId() === 'nkp') {
          const legacyLocal = readStoredEmployees()
          if (legacyLocal && legacyLocal.length > 0) {
            const importRes = await fetch(`${apiBaseUrl}/api/employees/bulk-import`, {
              method: 'POST',
              headers: buildHeaders(true),
              body: JSON.stringify({ employees: legacyLocal }),
            })
            if (importRes.ok) {
              const refreshed = await fetchEmployeesFromDb()
              if (refreshed) {
                list = refreshed
                clearStoredEmployees()
                if (!cancelled) {
                  setStatusMessage(
                    `Sinkronisasi ${refreshed.length} data pegawai selesai.`
                  )
                }
              }
            }
          }
        }

        if (!cancelled) {
          setRecords(list)
          writeStoredEmployees(list, false)
        }
        await fetchKsoLoans()
      } catch (err) {
        if (!cancelled) {
          const fallback = readStoredEmployees()
          if (fallback) setRecords(fallback)
          const msg = err instanceof Error ? err.message : 'Gagal terhubung ke database pegawai'
          setErrorMessage(`${msg} — memakai cache lokal sementara.`)
        }
      } finally {
        if (!cancelled) setLoadingLabel('')
      }
    }

    void syncEmployees()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, apiBaseUrl, session?.token, companySyncTick])

  const pendingKsoCount = useMemo(
    () => ksoLoans.filter((l) => l.status === 'pending').length,
    [ksoLoans]
  )

  const executeSubmitKsoLoan = async (payload: {
    employeeId: number
    projectName: string
    startDate: string
    endDate: string
    approvalMode: 'request' | 'direct'
    directNote: string
  }) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    setKsoBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans`, {
        method: 'POST',
        headers: buildHeaders(true),
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMessage(data?.error || 'Gagal mengajukan peminjaman tenaga ahli KSO.')
        return
      }
      setKsoEmployeeId('')
      setKsoProjectName('')
      setKsoStartDate('')
      setKsoEndDate('')
      setKsoDirectNote('')
      setKsoApprovalMode('request')
      setStatusMessage(
        payload.approvalMode === 'direct'
          ? 'Peminjaman KSO (Akses Langsung) berhasil diaktifkan dengan label keterangan konfirmasi.'
          : 'Permintaan peminjaman tenaga ahli KSO berhasil dikirim dan menunggu persetujuan Admin pemilik.'
      )
      await fetchKsoLoans()
      const refreshed = await fetchEmployeesFromDb()
      if (refreshed) {
        setRecords(refreshed)
        writeStoredEmployees(refreshed)
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal memproses peminjaman KSO.')
    } finally {
      setKsoBusy(false)
    }
  }

  const handleSubmitKsoLoan = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || !apiBaseUrl || !session?.token) return
    const empId = Number(ksoEmployeeId)
    if (!empId) {
      setErrorMessage('Pilih tenaga ahli dari perusahaan lain yang akan dipinjam.')
      return
    }
    const cleanProject = ksoProjectName.trim()
    if (cleanProject.length < 3) {
      setErrorMessage('Nama proyek KSO wajib diisi (minimal 3 karakter).')
      return
    }
    if (ksoStartDate && ksoEndDate && ksoEndDate < ksoStartDate) {
      setErrorMessage('Tanggal selesai KSO tidak boleh lebih awal dari tanggal mulai.')
      return
    }
    const cleanNote = ksoDirectNote.trim()
    if (effectiveKsoApprovalMode === 'direct' && cleanNote.length < 10) {
      setErrorMessage(
        'Akses langsung wajib menyertakan keterangan konfirmasi yang jelas (minimal 10 karakter, mis. disetujui lisan oleh Direktur pada rapat KSO).'
      )
      return
    }

    const payload = {
      employeeId: empId,
      projectName: cleanProject,
      startDate: ksoStartDate,
      endDate: ksoEndDate,
      approvalMode: effectiveKsoApprovalMode,
      directNote: cleanNote,
    }

    if (effectiveKsoApprovalMode === 'direct') {
      const empMeta = borrowableEmployees.find((b) => b.id === empId)
      setConfirmState({
        title: 'Aktifkan Akses Langsung KSO?',
        description:
          'Peminjaman ini akan langsung aktif tanpa menunggu persetujuan Admin perusahaan pemilik, dan label keterangan konfirmasi akan tercatat pada riwayat audit.',
        detail: `Tenaga Ahli: ${empMeta ? `[${empMeta.ownerCode}] ${empMeta.nama}` : `#${empId}`} · Proyek: ${cleanProject} · Keterangan: "${cleanNote}"`,
        confirmLabel: 'Ya, Aktifkan Langsung',
        tone: 'warn',
        onConfirm: () => executeSubmitKsoLoan(payload),
      })
      return
    }

    await executeSubmitKsoLoan(payload)
  }

  const executeResolveKsoLoan = async (
    loan: KsoLoanItem,
    action: 'approve' | 'reject' | 'return'
  ) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    setKsoBusyLoanId(loan.id)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans/${encodeURIComponent(loan.id)}`, {
        method: 'PATCH',
        headers: buildHeaders(true),
        body: JSON.stringify({ action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMessage(data?.error || 'Gagal memperbarui status peminjaman KSO.')
        return
      }
      const label =
        action === 'approve'
          ? 'disetujui'
          : action === 'reject'
            ? 'ditolak'
            : 'ditandai selesai / dikembalikan'
      setStatusMessage(`Peminjaman KSO "${loan.employeeName}" (${loan.projectName}) telah ${label}.`)
      await fetchKsoLoans()
      const refreshed = await fetchEmployeesFromDb()
      if (refreshed) {
        setRecords(refreshed)
        writeStoredEmployees(refreshed)
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal memperbarui peminjaman KSO.')
    } finally {
      setKsoBusyLoanId('')
    }
  }

  const handleResolveKsoLoan = (
    loan: KsoLoanItem,
    action: 'approve' | 'reject' | 'return'
  ) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    if (action === 'reject') {
      setConfirmState({
        title: 'Tolak Permintaan Peminjaman KSO?',
        description: 'Permintaan peminjaman tenaga ahli ini akan ditolak dan tidak dapat digunakan di perusahaan peminjam.',
        detail: `${loan.employeeName} (${loan.ownerCode} → ${loan.borrowerCode}) · Proyek: ${loan.projectName}`,
        confirmLabel: 'Tolak Peminjaman',
        tone: 'danger',
        onConfirm: () => executeResolveKsoLoan(loan, 'reject'),
      })
      return
    }
    if (action === 'return') {
      setConfirmState({
        title: 'Selesaikan & Kembalikan Tenaga Ahli KSO?',
        description: 'Akses pinjaman KSO akan diakhiri dan tenaga ahli kembali ke perusahaan asalnya.',
        detail: `${loan.employeeName} (${loan.ownerCode} → ${loan.borrowerCode}) · Proyek: ${loan.projectName}`,
        confirmLabel: 'Ya, Kembalikan',
        tone: 'warn',
        onConfirm: () => executeResolveKsoLoan(loan, 'return'),
      })
      return
    }
    void executeResolveKsoLoan(loan, 'approve')
  }

  const existingCodes = useMemo(() => {
    const set = new Set<string>()
    for (const r of records) {
      if (r.kodeUnik) set.add(r.kodeUnik)
      if (r.placeholders.kode_unik) set.add(r.placeholders.kode_unik)
    }
    return set
  }, [records])

  const filterCounts = useMemo(() => {
    const counts: Record<Filter, number> = {
      Semua: records.length,
      Aktif: 0,
      Cuti: 0,
      Nonaktif: 0,
    }
    for (const r of records) {
      if (r.status === 'Aktif' || r.status === 'Cuti' || r.status === 'Nonaktif') {
        counts[r.status] += 1
      }
    }
    return counts
  }, [records])

  const q = normalizeCleanText(query).toLowerCase()
  const filteredList = useMemo(() => {
    const matched = records.filter((e) => {
      const matchStatus = filter === 'Semua' || e.status === filter
      const searchable = [
        e.kodeUnik ?? '',
        e.nama,
        e.nip,
        e.jabatan,
        e.unit,
        e.skk ?? '',
        ...Object.values(e.placeholders),
      ]
        .join(' ')
        .toLowerCase()
      return matchStatus && searchable.includes(q)
    })
    if (!sortKey) return matched
    const mul = sortDir === 'asc' ? 1 : -1
    return [...matched].sort((a, b) => {
      const valA =
        sortKey === 'kodeUnik'
          ? a.kodeUnik || ''
          : sortKey === 'nama'
            ? a.nama || ''
            : sortKey === 'nip'
              ? a.nip || ''
              : a.status || ''
      const valB =
        sortKey === 'kodeUnik'
          ? b.kodeUnik || ''
          : sortKey === 'nama'
            ? b.nama || ''
            : sortKey === 'nip'
              ? b.nip || ''
              : b.status || ''
      return valA.localeCompare(valB, 'id', { numeric: true, sensitivity: 'base' }) * mul
    })
  }, [records, filter, q, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(filteredList.length / EMPLOYEE_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const pageStartIndex = (safePage - 1) * EMPLOYEE_PAGE_SIZE
  const pagedList = useMemo(
    () => filteredList.slice(pageStartIndex, pageStartIndex + EMPLOYEE_PAGE_SIZE),
    [filteredList, pageStartIndex]
  )

  const toggleSort = (key: SortKey) => {
    setCurrentPage(1)
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
    } else {
      setSortKey(null)
      setSortDir('asc')
    }
  }

  const sortArrow = (key: SortKey) => {
    if (sortKey !== key) return '⇅'
    return sortDir === 'asc' ? '▲' : '▼'
  }

  const groupedFields = useMemo(() => {
    const groups: Record<string, typeof MASTER_PLACEHOLDER_FIELDS> = {}
    for (const f of MASTER_PLACEHOLDER_FIELDS) {
      if (!groups[f.group]) groups[f.group] = []
      groups[f.group].push(f)
    }
    return Object.entries(groups)
  }, [])

  const openCreateDialog = () => {
    if (!canCrud || isBusy) return
    const uniqueCode = generateUniqueEmployeeCode(existingCodes)
    setErrorMessage('')
    setEditingId(null)
    setDraftHomeCompanyId(getStoredCompanyId())
    setDraftPoolScope('shared')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        kode_unik: uniqueCode,
        status_pegawai: 'Aktif',
      })
    )
    dialog.current?.showModal()
  }

  const openEditDialog = (emp: ExtendedEmployee) => {
    if (!canCrud || isBusy) return
    const code = emp.kodeUnik || emp.placeholders.kode_unik || generateUniqueEmployeeCode(existingCodes)
    setErrorMessage('')
    setEditingId(emp.id)
    setDraftHomeCompanyId(emp.homeCompanyId || '')
    setDraftPoolScope(emp.poolScope === 'private' ? 'private' : 'shared')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        ...emp.placeholders,
        kode_unik: code,
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      })
    )
    dialog.current?.showModal()
  }

  const closeDialog = () => {
    if (isBusy) return
    setEditingId(null)
    setDraftPlaceholders(createEmptyPlaceholderMap())
    dialog.current?.close()
  }

  const generateAndDownloadEmployeeDocx = async (emp: ExtendedEmployee): Promise<boolean> => {
    const sourceUrl = emp.templateUrl || masterTemplateUrl
    if (!sourceUrl) return false

    const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })

    const data = buildData({
      proyek: undefined,
      tanggal: tanggalPanjang,
      nomor: emp.kodeUnik || emp.nip || '',
      customValues: {
        ...emp.placeholders,
        kode_unik: emp.kodeUnik || emp.placeholders.kode_unik || '',
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      },
    })

    const blob = await runWithTimeout(() => renderDocx(sourceUrl, data, 1))
    const fileName = sanitizeDocxFileName(
      emp.placeholders.nama || emp.nama,
      emp.kodeUnik || `TA-${emp.id}`
    )
    downloadBlob(blob, fileName)
    return true
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || isBusy) return

    const seq = ++actionSeqRef.current
    setErrorMessage('')

    const uniqueCode =
      normalizeCleanText(draftPlaceholders.kode_unik) || generateUniqueEmployeeCode(existingCodes)
    const normalizedPlaceholders = createEmptyPlaceholderMap({
      ...draftPlaceholders,
      kode_unik: uniqueCode,
    })

    if (editingId !== null) {
      const existingItem = records.find((r) => r.id === editingId)
      const draftEmp = toEmployeeFromPlaceholders(
        editingId,
        normalizedPlaceholders,
        uniqueCode,
        existingItem?.templateUrl || masterTemplateUrl
      )

      try {
        setLoadingLabel('Menyimpan perubahan...')
        let savedEmp = draftEmp
        if (apiBaseUrl && session?.token) {
          const res = await fetch(`${apiBaseUrl}/api/employees/${editingId}`, {
            method: 'PUT',
            headers: buildHeaders(true),
            body: JSON.stringify({
              kodeUnik: draftEmp.kodeUnik,
              nama: draftEmp.nama,
              nip: draftEmp.nip,
              jabatan: draftEmp.jabatan,
              unit: draftEmp.unit,
              status: draftEmp.status,
              skk: draftEmp.skk ?? null,
              templateUrl: draftEmp.templateUrl ?? null,
              homeCompanyId: draftHomeCompanyId || null,
              poolScope: draftPoolScope,
              placeholders: normalizedPlaceholders,
            }),
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}))
            throw new Error(errBody?.error || `Gagal memperbarui pegawai (HTTP ${res.status})`)
          }
          const data = await res.json()
          savedEmp = normalizeServerEmployee(data?.employee, 0) ?? draftEmp
        }
        if (seq !== actionSeqRef.current) return

        setRecords((prev) => {
          const next = prev.map((item) => (item.id === editingId ? savedEmp : item))
          writeStoredEmployees(next)
          return next
        })
        onUpdate?.({
          id: savedEmp.id,
          nama: savedEmp.nama,
          nip: savedEmp.nip,
          jabatan: savedEmp.jabatan,
          unit: savedEmp.unit,
          status: savedEmp.status,
        })
        setStatusMessage(
          `Data ${savedEmp.nama} (${savedEmp.kodeUnik}) berhasil disimpan.`
        )
        setEditingId(null)
        setDraftPlaceholders(createEmptyPlaceholderMap())
        dialog.current?.close()
      } catch (err) {
        if (seq !== actionSeqRef.current) return
        setErrorMessage(err instanceof Error ? err.message : 'Gagal menyimpan perubahan pegawai')
      } finally {
        if (seq === actionSeqRef.current) setLoadingLabel('')
      }
      return
    }

    const tempId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
    const draftCreated = toEmployeeFromPlaceholders(
      tempId,
      normalizedPlaceholders,
      uniqueCode,
      masterTemplateUrl
    )

    try {
      setLoadingLabel('Menyimpan data pegawai...')
      let createdEmp = draftCreated
      if (apiBaseUrl && session?.token) {
        const res = await fetch(`${apiBaseUrl}/api/employees`, {
          method: 'POST',
          headers: buildHeaders(true),
          body: JSON.stringify({
            kodeUnik: draftCreated.kodeUnik,
            nama: draftCreated.nama,
            nip: draftCreated.nip,
            jabatan: draftCreated.jabatan,
            unit: draftCreated.unit,
            status: draftCreated.status,
            skk: draftCreated.skk ?? null,
            templateUrl: draftCreated.templateUrl ?? null,
            homeCompanyId: draftHomeCompanyId || null,
            poolScope: draftPoolScope,
            placeholders: normalizedPlaceholders,
          }),
        })
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || `Gagal menyimpan pegawai baru (HTTP ${res.status})`)
        }
        const data = await res.json()
        createdEmp = normalizeServerEmployee(data?.employee, 0) ?? draftCreated
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, createdEmp]
        writeStoredEmployees(next)
        return next
      })
      onAdd({
        nama: createdEmp.nama,
        nip: createdEmp.nip,
        jabatan: createdEmp.jabatan,
        unit: createdEmp.unit,
        status: createdEmp.status,
      })

      setLoadingLabel('Merender dokumen .docx...')
      const exported = await generateAndDownloadEmployeeDocx(createdEmp)
      if (seq !== actionSeqRef.current) return

      setStatusMessage(
        exported
          ? `Pegawai baru ditambahkan (${createdEmp.kodeUnik}) dan file .docx "${sanitizeDocxFileName(createdEmp.nama, createdEmp.kodeUnik || '')}" berhasil dibuat.`
          : `Pegawai baru ditambahkan (${createdEmp.kodeUnik}).`
      )
      setEditingId(null)
      setDraftPlaceholders(createEmptyPlaceholderMap())
      dialog.current?.close()
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal memproses pegawai baru'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
      }
    }
  }

  const executeRemove = async (emp: ExtendedEmployee) => {
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    try {
      setLoadingLabel('Menghapus data pegawai...')
      if (apiBaseUrl && session?.token && emp.id > 0) {
        const res = await fetch(`${apiBaseUrl}/api/employees/${emp.id}`, {
          method: 'DELETE',
          headers: buildHeaders(false),
        })
        if (!res.ok && res.status !== 404) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || `Gagal menghapus pegawai (HTTP ${res.status})`)
        }
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = prev.filter((item) => item.id !== emp.id)
        writeStoredEmployees(next)
        return next
      })
      onDelete(emp.id)
      setStatusMessage(`Data ${emp.nama} (${emp.kodeUnik || emp.id}) telah dihapus.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus pegawai')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const remove = (emp: ExtendedEmployee) => {
    if (!canCrud || isBusy) return
    setConfirmState({
      title: 'Hapus Permanen Pegawai / Tenaga Ahli?',
      description: 'Seluruh data master & placeholder milik personil ini akan dihapus permanen dan tidak dapat dipulihkan.',
      detail: `${emp.nama} · Kode: ${emp.kodeUnik || emp.id} · NIP: ${emp.nip}`,
      confirmLabel: 'Hapus Permanen',
      tone: 'danger',
      onConfirm: () => executeRemove(emp),
    })
  }

  const persistImportedEmployee = async (draft: ExtendedEmployee): Promise<ExtendedEmployee> => {
    if (!apiBaseUrl || !session?.token) return draft
    const res = await fetch(`${apiBaseUrl}/api/employees`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        kodeUnik: draft.kodeUnik,
        nama: draft.nama,
        nip: draft.nip,
        jabatan: draft.jabatan,
        unit: draft.unit,
        status: draft.status,
        skk: draft.skk ?? null,
        templateUrl: draft.templateUrl ?? null,
        placeholders: draft.placeholders,
      }),
    })
    if (!res.ok) return draft
    const data = await res.json().catch(() => ({}))
    return normalizeServerEmployee(data?.employee, 0) ?? draft
  }

  const handleDownloadSingleDocx = async (emp: ExtendedEmployee) => {
    if (isBusy) return
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    setExportingId(emp.id)
    setLoadingLabel('Merender dokumen .docx...')
    try {
      const ok = await generateAndDownloadEmployeeDocx(emp)
      if (seq !== actionSeqRef.current) return
      if (!ok) {
        setErrorMessage('Template master .docx tidak ditemukan.')
      }
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membuat file .docx'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setExportingId(null)
        setLoadingLabel('')
      }
    }
  }

  const handleImportDocxData = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy) return

    const seq = ++actionSeqRef.current
    setErrorMessage('')
    setLoadingLabel('Membaca file .docx...')
    try {
      const buf = await runWithTimeout(() => file.arrayBuffer())
      if (seq !== actionSeqRef.current) return

      const parsed = parseDocxBufferToPlaceholders(buf)
      const uniqueCode =
        normalizeCleanText(parsed.kode_unik) || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.docx$/i, ''), uniqueCode)

      const draftEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...parsed,
          kode_unik: uniqueCode,
          nama: parsed.nama || fallbackName,
        },
        uniqueCode,
        masterTemplateUrl
      )
      const importedEmp = await persistImportedEmployee(draftEmp)
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, importedEmp]
        writeStoredEmployees(next)
        return next
      })
      setStatusMessage(
        `Berhasil membaca "${file.name}" dan menambahkan ${importedEmp.nama} (${importedEmp.kodeUnik}).`
      )
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membaca file .docx'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
      }
      e.target.value = ''
    }
  }

  const handleImportPdfToList = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy) return

    const seq = ++actionSeqRef.current
    setErrorMessage('')
    setLoadingLabel('Mengekstrak data PDF...')
    try {
      const extracted = await runWithTimeout(() => parsePdfFileToPlaceholders(file))
      if (seq !== actionSeqRef.current) return

      const uniqueCode =
        normalizeCleanText(extracted.kode_unik) || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.pdf$/i, ''), uniqueCode)

      const draftEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...extracted,
          kode_unik: uniqueCode,
          nama: extracted.nama || fallbackName,
          status_pegawai: extracted.status_pegawai || 'Aktif',
        },
        uniqueCode,
        masterTemplateUrl
      )
      const importedEmp = await persistImportedEmployee(draftEmp)
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, importedEmp]
        writeStoredEmployees(next)
        return next
      })
      setStatusMessage(
        `Berhasil mengekstrak PDF "${file.name}" ke data ${importedEmp.nama} (${importedEmp.kodeUnik}).`
      )
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membaca file PDF'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
      }
      e.target.value = ''
    }
  }

  const handleAutoFillModalFromPdf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy) return

    const seq = ++actionSeqRef.current
    setErrorMessage('')
    setLoadingLabel('Auto-isi dari PDF...')
    try {
      const extracted = await runWithTimeout(() => parsePdfFileToPlaceholders(file))
      if (seq !== actionSeqRef.current) return

      setDraftPlaceholders((prev) => {
        const next = { ...prev }
        for (const [k, v] of Object.entries(extracted)) {
          const cleanVal = normalizeCleanText(v)
          if (cleanVal) {
            next[k] = cleanVal
          }
        }
        if (!normalizeCleanText(next.kode_unik)) {
          next.kode_unik = generateUniqueEmployeeCode(existingCodes)
        }
        return next
      })
      setStatusMessage(`Auto-isi dari PDF "${file.name}" selesai. Silakan periksa & simpan.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal mengekstrak file PDF'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
      }
      e.target.value = ''
    }
  }

  const setPlaceholderValue = (key: string, value: string) => {
    setDraftPlaceholders((prev) => ({
      ...prev,
      [key]: value,
    }))
  }

  return (
    <section
      id="pegawai"
      className={active ? 'on' : undefined}
    >
      <style>{`
        @keyframes pegawaiSpinnerSpin {
          to { transform: rotate(360deg); }
        }
      `}</style>

      <div className="head">
        <div>
          <h1>Data Pegawai / Tenaga Ahli</h1>
          <div className="sub">
            Kelola data pegawai / tenaga ahli, impor berkas .docx &amp; PDF, serta buat dokumen
            master otomatis.
            {!canCrud && ' (Mode baca saja)'}
          </div>
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={docxFileInputRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={handleImportDocxData}
          />
          <input
            ref={pdfToolbarInputRef}
            type="file"
            accept=".pdf,application/pdf"
            style={{ display: 'none' }}
            onChange={handleImportPdfToList}
          />

          <button
            type="button"
            className={showKsoPanel ? 'btn on' : 'btn o'}
            onClick={() => setShowKsoPanel((v) => !v)}
            title="Kelola peminjaman tenaga ahli antar perusahaan (NKP ↔ PHL)"
          >
            {showKsoPanel ? 'Tutup Panel KSO' : 'Peminjaman KSO'}
            {pendingKsoCount > 0 ? ` (${pendingKsoCount})` : ''}
          </button>

          <div className="header-dropdown">
            <button
              type="button"
              data-floating-menu-trigger="1"
              className={`btn o${showImportMenu ? ' on' : ''}`}
              aria-haspopup="menu"
              aria-expanded={showImportMenu}
              disabled={isBusy}
              onClick={(ev) => {
                if (showImportMenu) {
                  setShowImportMenu(false)
                  setImportMenuPos(null)
                  return
                }
                setShowImportMenu(true)
                setImportMenuPos(
                  computeFloatingMenuPosition(ev.currentTarget, {
                    menuWidth: 250,
                    estimatedHeight: 110,
                  })
                )
              }}
              title="Impor data pegawai / tenaga ahli dari berkas .docx atau PDF"
            >
              <IconUpload size={15} />
              <span>Impor ▾</span>
            </button>
            <FloatingMenu
              open={showImportMenu}
              pos={importMenuPos}
              onClose={() => {
                setShowImportMenu(false)
                setImportMenuPos(null)
              }}
              minWidth={250}
            >
              <button
                type="button"
                role="menuitem"
                className="header-dropdown-item"
                disabled={isBusy}
                onClick={() => {
                  setShowImportMenu(false)
                  setImportMenuPos(null)
                  docxFileInputRef.current?.click()
                }}
              >
                <IconFileDoc size={15} />
                <span>Baca File .docx</span>
              </button>
              {canCrud && (
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  disabled={isBusy}
                  onClick={() => {
                    setShowImportMenu(false)
                    setImportMenuPos(null)
                    pdfToolbarInputRef.current?.click()
                  }}
                >
                  <IconUpload size={15} />
                  <span>Auto-Isi dari PDF (KTP/SKK/Ijazah)</span>
                </button>
              )}
            </FloatingMenu>
          </div>

          {canCrud && (
            <button
              type="button"
              className="btn icon"
              onClick={openCreateDialog}
              disabled={isBusy}
              title="Tambah Pegawai / Tenaga Ahli"
              aria-label="Tambah Pegawai / Tenaga Ahli"
            >
              <IconPlus size={16} />
            </button>
          )}
        </div>
      </div>

      {active && loadingLabel && (
        <div
          role="status"
          aria-live="polite"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '8px 12px',
            borderRadius: 0,
            background: 'var(--acs)',
            border: 'none', borderLeft: '3px solid var(--ac)',
            fontSize: 12.5,
            fontWeight: 500,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 14,
              height: 14,
              borderRadius: '50%',
              border: '2px solid rgba(37, 99, 235, 0.2)',
              borderTopColor: 'var(--ac)',
              animation: 'pegawaiSpinnerSpin 0.75s linear infinite',
              flexShrink: 0,
            }}
          />
          <span>{loadingLabel}</span>
        </div>
      )}

      {errorMessage && (
        <div className="alert err" role="alert">
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="alert ok" role="status">
          {statusMessage}
        </div>
      )}

      <div className="row">
        <div style={{ flex: 1, minWidth: 220 }}>
          <input
            type="search"
            aria-label="Cari pegawai atau tenaga ahli"
            placeholder="Cari nama, NIP, atau jabatan..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCurrentPage(1)
            }}
          />
        </div>
        <div className="row">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className={`btn ${f === filter ? 'on' : 'o'}`}
              onClick={() => {
                setFilter(f)
                setCurrentPage(1)
              }}
            >
              {f} ({filterCounts[f]})
            </button>
          ))}
        </div>
      </div>

      <div className="card scroll">
        <table>
          <thead>
            <tr>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nama' ? ' active' : ''}`}
                  onClick={() => toggleSort('nama')}
                  title="Urutkan berdasarkan Nama"
                >
                  <span>Nama</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nama')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nip' ? ' active' : ''}`}
                  onClick={() => toggleSort('nip')}
                  title="Urutkan berdasarkan NIP"
                >
                  <span>NIP</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nip')}
                  </span>
                </button>
              </th>
              <th>Jabatan</th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'status' ? ' active' : ''}`}
                  onClick={() => toggleSort('status')}
                  title="Urutkan berdasarkan Status"
                >
                  <span>Status</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('status')}
                  </span>
                </button>
              </th>
              <th style={{ textAlign: 'right' }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {pagedList.length === 0 && (
              <tr>
                <td colSpan={5}>Tidak ada data pegawai / tenaga ahli yang cocok.</td>
              </tr>
            )}
            {pagedList.map((e) => {
              const waNum = normalizeWhatsappForUrl(getEmployeeWhatsapp(e))
              const allowed = getAllowedWhatsappRoles(e)
              const userRole = String(session?.role || 'user').toLowerCase()
              const canSeeWa = Boolean(waNum) && (isDevUser || allowed.includes(userRole))
              const menuOpen = openRowMenuId === e.id
              const extraActionCount = 1 + (isDevUser ? 1 : 0) + (canCrud ? 2 : 0)
              const useCollapse = (canSeeWa ? 1 : 0) + extraActionCount > 2

              return (
                <tr key={e.id}>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div>
                        <span className="av">{initials(e.nama)}</span>
                        {e.nama}
                      </div>
                      <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
                        <span className="emp-chip">
                          {e.homeCompanyId ? e.homeCompanyId.toUpperCase() : 'Independen'}
                        </span>
                        {e.poolScope === 'private' && (
                          <span className="emp-chip subtle">Privat</span>
                        )}
                        {e.activeLoan && (
                          <span
                            title={
                              e.activeLoan.approvalMode === 'direct' && e.activeLoan.directNote
                                ? `Akses Langsung: ${e.activeLoan.directNote}`
                                : `Proyek KSO: ${e.activeLoan.projectName}`
                            }
                            style={{
                              fontSize: 10.5,
                              fontWeight: 600,
                              padding: '1.5px 6.5px',
                              borderRadius: 4,
                              background: 'var(--acs)',
                              border: '1px solid color-mix(in srgb, var(--ac) 45%, transparent)',
                              color: 'var(--ac)',
                            }}
                          >
                            Pinjaman KSO · dari {e.activeLoan.ownerCode}
                            {e.activeLoan.approvalMode === 'direct' ? ' (Langsung)' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>{e.nip}</td>
                  <td>{e.jabatan}</td>
                  <td>
                    <Badge status={e.status} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                      {canSeeWa && (
                        <a
                          href={`https://wa.me/${waNum}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn o icon"
                          style={{ color: '#25D366', borderColor: 'rgba(37,211,102,0.45)' }}
                          title={`Hubungi ${e.nama} via WhatsApp`}
                          aria-label={`Hubungi ${e.nama} via WhatsApp`}
                        >
                          <IconWhatsapp />
                        </a>
                      )}
                      {!useCollapse ? (
                        <button
                          type="button"
                          className="btn o icon accent"
                          title={`Unduh rekap data master (.docx) — ${e.nama}`}
                          aria-label={`Unduh rekap data master (.docx) ${e.nama}`}
                          onClick={() => handleDownloadSingleDocx(e)}
                          disabled={isBusy}
                        >
                          {exportingId === e.id ? '…' : <IconDownload />}
                        </button>
                      ) : (
                        <div className="header-dropdown">
                          <button
                            type="button"
                            data-floating-menu-trigger="1"
                            className={`btn o icon${menuOpen ? ' on' : ''}`}
                            title="Aksi lainnya"
                            aria-label={`Aksi lainnya untuk ${e.nama}`}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            onClick={(ev) => {
                              if (menuOpen) {
                                setOpenRowMenuId(null)
                                setOpenRowMenuPos(null)
                                return
                              }
                              setOpenRowMenuId(e.id)
                              setOpenRowMenuPos(
                                computeFloatingMenuPosition(ev.currentTarget, {
                                  menuWidth: 196,
                                  estimatedHeight: 190,
                                })
                              )
                            }}
                            disabled={isBusy}
                          >
                            ⋮
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {(() => {
        const activeEmp =
          openRowMenuId === null
            ? null
            : pagedList.find((item) => item.id === openRowMenuId) ?? null
        const activeWaNum = activeEmp ? normalizeWhatsappForUrl(getEmployeeWhatsapp(activeEmp)) : ''
        const closeFloatingMenu = () => {
          setOpenRowMenuId(null)
          setOpenRowMenuPos(null)
        }
        return (
          <FloatingMenu
            open={Boolean(activeEmp)}
            pos={openRowMenuPos}
            onClose={closeFloatingMenu}
            minWidth={196}
          >
            {activeEmp && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeFloatingMenu()
                    handleDownloadSingleDocx(activeEmp)
                  }}
                >
                  <IconDownload />
                  <span>Unduh Rekap (.docx)</span>
                </button>
                {isDevUser && (
                  <button
                    type="button"
                    role="menuitem"
                    className="header-dropdown-item"
                    onClick={() => {
                      closeFloatingMenu()
                      openWaModal(activeEmp)
                    }}
                  >
                    <IconWhatsapp />
                    <span>{activeWaNum ? 'Ubah Kontak WA' : 'Tambah Kontak WA'}</span>
                  </button>
                )}
                {canCrud && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        closeFloatingMenu()
                        openEditDialog(activeEmp)
                      }}
                    >
                      <IconEdit />
                      <span>Edit Data</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      style={{ color: 'var(--err)' }}
                      onClick={() => {
                        closeFloatingMenu()
                        remove(activeEmp)
                      }}
                    >
                      <IconTrash />
                      <span>Hapus Permanen</span>
                    </button>
                  </>
                )}
              </>
            )}
          </FloatingMenu>
        )
      })()}

      <div
        className="row"
        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
      >
        <div className="sub">
          Menampilkan{' '}
          {filteredList.length === 0
            ? '0'
            : `${pageStartIndex + 1}–${Math.min(pageStartIndex + EMPLOYEE_PAGE_SIZE, filteredList.length)}`}{' '}
          dari {filteredList.length} pegawai / tenaga ahli
          {filteredList.length !== records.length ? ` (total ${records.length})` : ''} · Perusahaan
          aktif: <b>{activeCompanyCode}</b>
        </div>
        {totalPages > 1 && (
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              disabled={safePage <= 1}
              onClick={() => setCurrentPage(safePage - 1)}
            >
              ‹ Sebelumnya
            </button>
            <span className="sub" style={{ fontSize: 12 }}>
              Hal <b>{safePage}</b> / {totalPages}
            </span>
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage(safePage + 1)}
            >
              Berikutnya ›
            </button>
          </div>
        )}
      </div>

      {/* Tahap 3: Panel Peminjaman Tenaga Ahli KSO */}
      {showKsoPanel && (
        <div className="card pad" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0 }}>Peminjaman Tenaga Ahli (KSO)</h2>
              <div className="sub">
                Pinjam tenaga ahli antar perusahaan (NKP ↔ PHL) untuk program KSO. Mendukung
                persetujuan Admin pemilik maupun <b>Akses Langsung</b> (dengan label keterangan
                konfirmasi tatap muka / lisan).
              </div>
            </div>
            <span className="bd b">Aktif: {activeCompanyCode}</span>
          </div>

          {canCrud && (
            <form
              onSubmit={handleSubmitKsoLoan}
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
                  Belum ada tenaga ahli dengan perusahaan asal dari PT lain. Untuk meminjam via
                  KSO, tetapkan <b>Perusahaan Asal</b> (NKP atau PHL) pada tombol Edit data tenaga
                  ahli terlebih dahulu.
                </div>
              ) : (
                <>
                  <div className="grid2">
                    <label>
                      Pilih Tenaga Ahli (dari PT Lain)
                      <select
                        value={ksoEmployeeId}
                        onChange={(e) => {
                          setKsoEmployeeId(e.target.value)
                          setKsoApprovalMode('request')
                        }}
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
                        onChange={(e) => setKsoProjectName(e.target.value)}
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
                        onChange={(e) => setKsoStartDate(e.target.value)}
                        disabled={ksoBusy}
                      />
                    </label>
                    <label>
                      Tanggal Selesai (Opsional)
                      <input
                        type="date"
                        value={ksoEndDate}
                        onChange={(e) => setKsoEndDate(e.target.value)}
                        disabled={ksoBusy}
                      />
                    </label>
                  </div>

                  <div className="grid2">
                    <label>
                      Metode Persetujuan
                      <select
                        value={effectiveKsoApprovalMode}
                        onChange={(e) =>
                          setKsoApprovalMode(
                            e.target.value === 'direct' && canUseDirectKso ? 'direct' : 'request'
                          )
                        }
                        disabled={ksoBusy}
                      >
                        <option value="request">
                          Ajukan Persetujuan Admin Perusahaan Pemilik
                        </option>
                        {canUseDirectKso && (
                          <option value="direct">
                            Akses Langsung — Konfirmasi Tatap Muka / Lisan
                          </option>
                        )}
                      </select>
                    </label>

                    {effectiveKsoApprovalMode === 'direct' && (
                      <label>
                        Label Keterangan Konfirmasi (Wajib)
                        <input
                          type="text"
                          placeholder="Mis. Sudah disetujui langsung oleh Direktur pada rapat KSO"
                          value={ksoDirectNote}
                          onChange={(e) => setKsoDirectNote(e.target.value)}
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
                        : effectiveKsoApprovalMode === 'direct'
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
                {ksoLoans.length === 0 ? (
                  <tr>
                    <td colSpan={canCrud ? 6 : 5} className="sub" style={{ textAlign: 'center', padding: 16 }}>
                      Belum ada riwayat peminjaman tenaga ahli KSO.
                    </td>
                  </tr>
                ) : (
                  ksoLoans.map((l) => {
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
                        {canCrud && (() => {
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
                            Boolean(session?.username) &&
                            String(l.requestedBy || '').trim().toLowerCase() ===
                              String(session?.username || '').trim().toLowerCase()
                          const canApproveOrReject = isOwnerAdmin && !isSelfRequester
                          const canReturn = isOwnerAdmin || isBorrowerAdmin
                          return (
                            <td style={{ textAlign: 'right' }}>
                              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                                {l.status === 'pending' && canApproveOrReject && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn"
                                      style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                                      disabled={busy}
                                      onClick={() => handleResolveKsoLoan(l, 'approve')}
                                    >
                                      Setujui
                                    </button>
                                    <button
                                      type="button"
                                      className="btn o danger"
                                      style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                                      disabled={busy}
                                      onClick={() => handleResolveKsoLoan(l, 'reject')}
                                    >
                                      Tolak
                                    </button>
                                  </>
                                )}
                                {l.status === 'approved' && canReturn && (
                                  <button
                                    type="button"
                                    className="btn o"
                                    style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                                    disabled={busy}
                                    onClick={() => handleResolveKsoLoan(l, 'return')}
                                  >
                                    Kembalikan
                                  </button>
                                )}
                              </div>
                            </td>
                          )
                        })()}
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {canCrud && (
        <dialog ref={dialog} style={{ maxWidth: 760, width: '95vw' }}>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <input
              ref={pdfModalInputRef}
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              onChange={handleAutoFillModalFromPdf}
            />

            <div
              className="row"
              style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
            >
              <div>
                <b style={{ fontSize: 16 }}>
                  {editingId !== null
                    ? 'Edit Placeholder Tenaga Ahli'
                    : 'Tambah Tenaga Ahli & Generate .docx'}
                </b>
                <div style={{ fontSize: 12, color: 'var(--mut)', marginTop: 2 }}>
                  Boleh disimpan walau ada field kosong. Kode unik:{' '}
                  <code>{draftPlaceholders.kode_unik || '-'}</code>
                </div>
              </div>

              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => pdfModalInputRef.current?.click()}
                  disabled={isBusy}
                >
                  Auto-Isi dari PDF
                </button>
                <button
                  type="button"
                  className="btn o"
                  onClick={() =>
                    setPlaceholderValue('kode_unik', generateUniqueEmployeeCode(existingCodes))
                  }
                  disabled={isBusy}
                >
                  Acak Kode Unik
                </button>
              </div>
            </div>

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
              {/* Kepemilikan Perusahaan & Pool KSO */}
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
                      onChange={(e) => setDraftHomeCompanyId(e.target.value)}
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
                        setDraftPoolScope(e.target.value === 'private' ? 'private' : 'shared')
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
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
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
                              placeholder={`Opsional: {${f.key}}`}
                              value={val}
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
                            />
                          ) : (
                            <input
                              id={`ph-${f.key}`}
                              placeholder={`Opsional: {${f.key}}`}
                              value={val}
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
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
              <button type="button" className="btn o" onClick={closeDialog} disabled={isBusy}>
                Batal
              </button>
              <button type="submit" className="btn" disabled={isBusy}>
                {editingId !== null ? 'Simpan Perubahan' : 'Simpan & Buat File .docx'}
              </button>
            </div>
          </form>
        </dialog>
      )}
      {waModalEmp && (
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
          onClick={() => !waBusy && setWaModalEmp(null)}
        >
          <div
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
            <h3 style={{ margin: 0 }}>Kelola Kontak WhatsApp TA</h3>
            <div className="sub" style={{ marginTop: -4 }}>
              {waModalEmp.nama} · {waModalEmp.jabatan}
            </div>
            <div>
              <label style={{ fontSize: 12, color: 'var(--mut)' }}>Nomor WhatsApp</label>
              <input
                type="tel"
                value={waDraft}
                onChange={(ev) => setWaDraft(ev.target.value)}
                placeholder="Contoh: 081234567890 atau 6281234567890"
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--mut)' }}>Izin Peran untuk Tombol WhatsApp</span>
              <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={waAllowAdmin}
                  onChange={(ev) => setWaAllowAdmin(ev.target.checked)}
                  style={{ width: 'auto' }}
                />
                <span>Izinkan Admin</span>
              </label>
              <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={waAllowUser}
                  onChange={(ev) => setWaAllowUser(ev.target.checked)}
                  style={{ width: 'auto' }}
                />
                <span>Izinkan Pengguna (User)</span>
              </label>
              <span className="sub" style={{ fontSize: 11.5 }}>
                Peran DEV selalu memiliki akses penuh.
              </span>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              {Boolean(getEmployeeWhatsapp(waModalEmp)) && (
                <button
                  type="button"
                  className="btn o danger"
                  disabled={waBusy}
                  onClick={() => void saveWaContact(true)}
                >
                  Hapus Nomor
                </button>
              )}
              <button type="button" className="btn o" disabled={waBusy} onClick={() => setWaModalEmp(null)}>
                Batal
              </button>
              <button type="button" className="btn" disabled={waBusy} onClick={() => void saveWaContact(false)}>
                {waBusy ? 'Menyimpan...' : 'Simpan'}
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        state={confirmState}
        busy={isBusy || ksoBusy || Boolean(ksoBusyLoanId)}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}