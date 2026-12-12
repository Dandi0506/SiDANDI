// Parser murni & helper normalisasi data pegawai (.docx, PDF OCR, KTP/NPWP/Ijazah/SKK, kontak WA).
import PizZip from 'pizzip'
import * as pdfjsLib from 'pdfjs-dist'
import { createWorker } from 'tesseract.js'
import type { EmployeeStatus } from '../../types'
import { normalizeCleanText } from '../../utils.ts'
import {
  STORAGE_EMPLOYEES_KEY,
  type EmployeeActiveLoan,
  type ExtendedEmployee,
} from '../../cvEmployeeMapper.ts'
import type {
  DetectedDocType,
  MasterPlaceholderField,
  PegawaiFilter,
  PlaceholderGroupName,
} from './types'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env?.BASE_URL ?? '/'}pdf.worker.min.mjs`

export const FILTERS: PegawaiFilter[] = ['Semua', 'Aktif', 'Cuti', 'Nonaktif']
export const STATUSES: EmployeeStatus[] = ['Aktif', 'Cuti', 'Nonaktif']
export const PROCESS_TIMEOUT_MS = 15000
export const PDF_PARSE_TIMEOUT_MS = 90000
export const EMPLOYEE_PAGE_SIZE = 10

export interface PdfParseProgress {
  pageNum: number
  totalPages: number
  stage: string
}

export interface PdfExtractionSummary {
  filledKeys: string[]
  filledLabels: string[]
  missingLabels: string[]
  totalKeyFields: number
  engineLabel?: string
}

export interface PdfExtractionResult {
  placeholders: Record<string, string>
  engine: 'gemini-vision' | 'ocr-local'
  model?: string
  fallbackReason?: string
}

const KEY_PDF_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'jabatan', label: 'Posisi Yang Diusulkan' },
  { key: 'nama_perusahaan', label: 'Nama Perusahaan' },
  { key: 'nama', label: 'Nama Personil' },
  { key: 'tempat_tanggal_lahir', label: 'Tempat / Tanggal Lahir' },
  { key: 'pendidikan_jenjang_1', label: 'Jenjang Pendidikan' },
  { key: 'pendidikan_jurusan_1', label: 'Jurusan / Prodi' },
  { key: 'pendidikan_institusi_1', label: 'Institusi / Perguruan Tinggi' },
  { key: 'pendidikan_no_ijazah_1', label: 'No. Ijazah' },
  { key: 'skk_okupasi_1', label: 'Pendidikan Non Formal / Okupasi SKK' },
  { key: 'skk_nomor_1', label: 'No. Reg / Sertifikat SKK' },
]

export function getCompanyFullName(companyId: string): string {
  const normalized = String(companyId || '').trim().toLowerCase()
  if (normalized === 'nkp') return 'PT Nusa Karya Pembangunan'
  if (normalized === 'phl') return 'PT Putra Hegar Lugina'
  return ''
}

/** Memperbaiki karakter huruf yang sering tertukar dengan angka saat OCR KTP/NPWP. */
export function normalizeOcrDigits(raw: string): string {
  return String(raw || '')
    .replace(/[OoQq]/g, '0')
    .replace(/[Il|]/g, '1')
    .replace(/[Zz]/g, '2')
    .replace(/[Ss]/g, '5')
    .replace(/G/g, '6')
    .replace(/B/g, '8')
    .replace(/\D/g, '')
}

/** Memformat 15 digit NPWP ke XX.XXX.XXX.X-XXX.XXX atau mempertahankan 16 digit (NIK/NPWP baru). */
export function formatNpwpDigits(digits: string): string {
  if (digits.length === 15) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}.${digits.slice(8, 9)}-${digits.slice(9, 12)}.${digits.slice(12, 15)}`
  }
  if (digits.length === 16) return digits
  return ''
}

export function summarizePdfExtraction(extracted: Record<string, string>): PdfExtractionSummary {
  const filledKeys = Object.entries(extracted)
    .filter(([, v]) => normalizeCleanText(v).length > 0)
    .map(([k]) => k)
  const filledSet = new Set(filledKeys)

  const filledLabels: string[] = []
  const missingLabels: string[] = []
  for (const field of KEY_PDF_FIELDS) {
    const hasValue =
      filledSet.has(field.key) ||
      (field.key === 'jabatan' && filledSet.has('skk_okupasi_1')) ||
      (field.key === 'pendidikan_no_ijazah_1' && filledSet.has('no_ijazah_1'))
    if (hasValue) {
      filledLabels.push(field.label)
    } else {
      missingLabels.push(field.label)
    }
  }

  return {
    filledKeys,
    filledLabels,
    missingLabels,
    totalKeyFields: KEY_PDF_FIELDS.length,
  }
}

export function formatPdfParseError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message ?? '').trim()
    if (msg) return msg
  }
  return 'Gagal membaca file PDF. Pastikan file tidak terenkripsi password atau rusak.'
}

export const MASTER_PLACEHOLDER_FIELDS: MasterPlaceholderField[] = [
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

export function groupMasterPlaceholderFields(): Array<[PlaceholderGroupName, MasterPlaceholderField[]]> {
  const map = new Map<PlaceholderGroupName, MasterPlaceholderField[]>()
  for (const field of MASTER_PLACEHOLDER_FIELDS) {
    const arr = map.get(field.group) ?? []
    arr.push(field)
    map.set(field.group, arr)
  }
  return Array.from(map.entries())
}

export function getEmployeeWhatsapp(emp: ExtendedEmployee): string {
  const ph = emp.placeholders ?? {}
  return String(ph.whatsapp || ph.no_wa || ph.no_hp || ph.telepon || '').trim()
}

export function getAllowedWhatsappRoles(emp: ExtendedEmployee): string[] {
  const raw = String(emp.placeholders?.whatsapp_roles || '').trim()
  if (!raw) return ['dev', 'admin']
  const parsed = raw
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r === 'dev' || r === 'admin' || r === 'user')
  return parsed.includes('dev') ? parsed : ['dev', ...parsed]
}

export function normalizeWhatsappForUrl(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('0')) return `62${digits.slice(1)}`
  return digits
}

export function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'ProcessTimeoutError'
  return err
}

export function runWithTimeout<T>(
  task: () => Promise<T>,
  timeoutMs = PROCESS_TIMEOUT_MS,
  onTimeout?: () => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        onTimeout?.()
      } catch {
        // Abaikan error pembersihan timeout
      }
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

export function createEmptyPlaceholderMap(overrides: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {}
  for (const field of MASTER_PLACEHOLDER_FIELDS) {
    base[field.key] = String(overrides[field.key] ?? '')
  }
  for (const [k, v] of Object.entries(overrides)) {
    base[k] = String(v ?? '')
  }
  return base
}

export function generateUniqueEmployeeCode(existingCodes: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const rand = Math.floor(100000 + Math.random() * 900000)
    const code = `TA-${rand}`
    if (!existingCodes.has(code)) return code
  }
  return `TA-${Date.now().toString().slice(-6)}`
}

export function sanitizeDocxFileName(rawName: string, fallbackCode: string): string {
  const clean = normalizeCleanText(rawName || fallbackCode || 'Tenaga_Ahli')
    .replace(/[/\\?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${clean || 'Tenaga_Ahli'}.docx`
}

export function cleanPersonName(rawName: string, fallbackCode: string): string {
  const cleaned = normalizeCleanText(rawName).replace(/^Data\s+/i, '').trim()
  return cleaned || `Tenaga Ahli ${fallbackCode}`
}

export function toEmployeeFromPlaceholders(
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

  const noIjazahSynced = normalizeCleanText(
    placeholders.pendidikan_no_ijazah_1 || placeholders.no_ijazah_1 || ''
  )
  const mergedPlaceholders = createEmptyPlaceholderMap({
    ...placeholders,
    kode_unik: kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status_pegawai: status,
    ...(noIjazahSynced
      ? { pendidikan_no_ijazah_1: noIjazahSynced, no_ijazah_1: noIjazahSynced }
      : {}),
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

export function normalizeServerEmployee(raw: unknown, idx: number): ExtendedEmployee | null {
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
      ...(normalizeCleanText(ph.pendidikan_no_ijazah_1 || ph.no_ijazah_1)
        ? {
            pendidikan_no_ijazah_1: normalizeCleanText(ph.pendidikan_no_ijazah_1 || ph.no_ijazah_1),
            no_ijazah_1: normalizeCleanText(ph.no_ijazah_1 || ph.pendidikan_no_ijazah_1),
          }
        : {}),
    }),
  }
}

export function parseDocxBufferToPlaceholders(arrayBuffer: ArrayBuffer): Record<string, string> {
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

export function isLowQualityPdfText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 40) return true

  const nonSpace = trimmed.replace(/\s+/g, '')
  if (nonSpace.length < 30) return true

  // Deteksi lapisan teks OCR rusak dari scanner lama (aksara CJK/Jepang/Korea, box drawing, replacement char)
  const garbageChars = nonSpace.match(
    /[\u3000-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u2500-\u25FF\uFFFD]/g
  )
  const garbageCount = garbageChars?.length ?? 0
  if (garbageCount >= 3 || garbageCount / nonSpace.length > 0.02) {
    return true
  }

  const cleanChars = nonSpace.match(/[A-Za-z0-9À-ž.,:/()\-'"&+%@!?#*]/g)
  const cleanRatio = (cleanChars?.length ?? 0) / nonSpace.length
  return cleanRatio < 0.72
}

export function detectPageDocTypes(text: string): DetectedDocType[] {
  const upper = text.toUpperCase()
  const types: DetectedDocType[] = []

  if (
    upper.includes('SERTIFIKAT KOMPETENSI') ||
    upper.includes('SUBKLASIFIKASI') ||
    upper.includes('KUALIFIKASI') ||
    upper.includes('OKUPASI') ||
    upper.includes('LEMBAGA PENGEMBANGAN JASA KONSTRUKSI')
  ) {
    types.push('skk')
  }
  if (
    upper.includes('IJAZAH') ||
    upper.includes('PROGRAM STUDI') ||
    upper.includes('NOMOR INDUK MAHASISWA') ||
    upper.includes('DINYATAKAN LULUS') ||
    upper.includes('NOMOR SERI') ||
    upper.includes('SARJANA')
  ) {
    types.push('ijazah')
  }
  if (
    upper.includes('NPWP') ||
    upper.includes('KPP PRATAMA') ||
    upper.includes('TANGGAL TERDAFTAR') ||
    upper.includes('DIREKTORAT JENDERAL PAJAK')
  ) {
    types.push('npwp')
  }
  if (
    upper.includes('KECAMATAN') ||
    upper.includes('KEL/DESA') ||
    upper.includes('KELURAHAN') ||
    upper.includes('STATUS PERKAWINAN') ||
    upper.includes('TEMPAT/TGL LAHIR') ||
    upper.includes('KEWARGANEGARAAN') ||
    (types.length === 0 && upper.includes('NIK'))
  ) {
    types.push('ktp')
  }

  return types.length > 0 ? types : ['unknown']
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
  const nikStrict = block.match(/\b(\d{16})\b/)
  if (nikStrict) {
    out.nik = nikStrict[1]
  } else {
    const nikLabeled = block.match(/\bNIK\s*[:-]?\s*([0-9OoQqIl|ZzSsGB\s-]{16,24})/i)
    if (nikLabeled) {
      const repaired = normalizeOcrDigits(nikLabeled[1])
      if (repaired.length === 16) out.nik = repaired
    }
  }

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
  const npwpFormatted = block.match(/\b([0-9OoQqIl|]{2}\.[0-9OoQqIl|]{3}\.[0-9OoQqIl|]{3}\.[0-9OoQqIl|]-[0-9OoQqIl|]{3}\.[0-9OoQqIl|]{3})\b/)
  const npwpLabeled = block.match(/(?:NPWP|NIK\s*\/\s*NPWP)\s*[:-]?\s*([0-9OoQqIl|ZzSsGB.\s-]{15,25})/i)
  if (npwpFormatted) {
    const repaired = formatNpwpDigits(normalizeOcrDigits(npwpFormatted[1]))
    if (repaired) out.npwp = repaired
  } else if (npwpLabeled) {
    const repaired = formatNpwpDigits(normalizeOcrDigits(npwpLabeled[1]))
    if (repaired) out.npwp = repaired
  }

  const nik = block.match(/\b(\d{16})\b/)
  if (nik && !out.nik) out.nik = nik[1]
}

export function extractFromIjazahBlock(block: string, out: Record<string, string>) {
  const noIjazah = block.match(
    /(?:Nomor\s*Seri\s*Ijazah|No\.?\s*Seri\s*Ijazah|Nomor\s*Ijazah|No\.?\s*Ijazah|Nomor\s*Keputusan|PIN)\s*[:-]?\s*([A-Z0-9./-]{5,})/i
  )
  if (noIjazah) {
    const cleanedNo = normalizeCleanText(noIjazah[1]).replace(/[.,;:]+$/, '')
    out.pendidikan_no_ijazah_1 = cleanedNo
    out.no_ijazah_1 = cleanedNo
  }

  const univ = block.match(
    /\b((?:UNIVERSITAS|INSTITUT|SEKOLAH\s+TINGGI|POLITEKNIK|AKADEMI)\s+[A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Memberikan|Menyatakan|Dengan|Keputusan|Nomor|Program|Fakultas|NIM|\n|$))/i
  )
  if (univ) {
    out.pendidikan_institusi_1 = normalizeCleanText(univ[1]).replace(/[.,;:]+$/, '')
  }

  if (!out.pendidikan_jenjang_1) {
    if (/\b(?:DOKTOR|STRATA\s+TIGA|S-?3)\b/i.test(block)) {
      out.pendidikan_jenjang_1 = 'S3'
    } else if (/\b(?:MAGISTER|STRATA\s+DUA|S-?2)\b/i.test(block)) {
      out.pendidikan_jenjang_1 = 'S2'
    } else if (/\b(?:DIPLOMA\s*(?:IV|4)|SARJANA\s+TERAPAN|D-?4)\b/i.test(block)) {
      out.pendidikan_jenjang_1 = 'D4'
    } else if (/\b(?:DIPLOMA\s*(?:III|3)|AHLI\s+MADYA|D-?3)\b/i.test(block)) {
      out.pendidikan_jenjang_1 = 'D3'
    } else if (/\b(?:SARJANA\s+STRATA\s+SATU|SARJANA|S-?1)\b/i.test(block) || univ) {
      out.pendidikan_jenjang_1 = 'S1'
    }
  }

  const tglLulus = block.match(
    /(?:dinyatakan\s+lulus\s+(?:pada\s+)?(?:tanggal\s+)?|Tanggal\s+Lulus\s*[:-]?\s*)(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|[^\n.,;]+?)(?=[.,;]|\s+(?:dan\s+memenuhi|dengan|Program|Nomor|\n|$))/i
  )
  if (tglLulus) {
    out.pendidikan_tanggal_lulus_1 = normalizeCleanText(tglLulus[1]).replace(/[.,;:]+$/, '')
  }

  const prodi = block.match(
    /Program\s*Studi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s.&/-]+?)(?=\s+(?:Status|Berdasarkan|Kepada|Diberikan|Gelar|Nomor|Fakultas|Terakreditasi|Berakreditasi|\n|$))/i
  )
  if (prodi) {
    out.pendidikan_jurusan_1 = normalizeCleanText(prodi[1]).replace(/[.,;:]+$/, '')
  }

  if (!out.tempat_tanggal_lahir) {
    const ttlIjazah = block.match(
      /lahir\s+di\s+([A-ZÀ-Ža-zà-ž\s.-]+?)(?:\s*,?\s*(?:pada\s+)?(?:tanggal\s+)?|\s*,\s*)(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
    )
    if (ttlIjazah) {
      const tempat = normalizeCleanText(ttlIjazah[1]).replace(/[,.:;-]+$/, '')
      const tanggal = normalizeCleanText(ttlIjazah[2]).replace(/[,.:;-]+$/, '')
      if (tempat && tanggal) {
        out.tempat_tanggal_lahir = `${tempat}, ${tanggal}`
        if (!out.tempat_lahir) out.tempat_lahir = tempat
        if (!out.tanggal_lahir) out.tanggal_lahir = tanggal
      }
    }
  }

  if (!out.nama) {
    const namaIjazah = block.match(
      /Memberikan\s+ijazah\s+kepada\s+([A-ZÀ-Ž][A-ZÀ-Ž\s.,']+?)(?=\s+(?:lahir|NIM|NRP|Nomor|\n|$))/i
    )
    if (namaIjazah) {
      out.nama = normalizeCleanText(namaIjazah[1]).replace(/[.,;:]+$/, '')
    }
  }
}

export function extractFromSkkBlock(block: string, out: Record<string, string>) {
  const noSert = block.match(
    /(?:Nomor\s*Sertifikat(?:\s*\/\s*Certificate\s*Number)?|Nomor\s*Registrasi|No\.?\s*Reg(?:istrasi)?)\s*[:-]?\s*([0-9A-Z./\s-]{10,}?)(?=\s+(?:Dengan\s+ini|This\s+certifies|Klasifikasi|Subklasifikasi|\n|$))/i
  )
  if (noSert) out.skk_nomor_1 = normalizeCleanText(noSert[1]).replace(/[.,;:]+$/, '')

  const klas = block.match(
    /\bKlasifikasi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Classification|Subklasifikasi|\n|$))/i
  )
  if (klas) out.skk_klasifikasi_1 = normalizeCleanText(klas[1])

  const subklas = block.match(
    /\bSubklasifikasi\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Subclassification|Kualifikasi|\n|$))/i
  )
  if (subklas) out.skk_bidang_1 = normalizeCleanText(subklas[1])

  const jenjang = block.match(
    /\bJenjang\s*[:-]?\s*([0-9]+\s*\([^)]+\)|[A-ZÀ-Ž0-9\s()-]+?)(?=\s+(?:Level|Okupasi|Jabatan\s+Kerja|\n|$))/i
  )
  if (jenjang) out.skk_jenjang_1 = normalizeCleanText(jenjang[1])

  const okupasi = block.match(
    /(?:\bOkupasi|\bJabatan\s+Kerja|Kualifikasi\s*\/\s*Kompetensi)\s*[:-]?\s*([A-ZÀ-Ža-zà-ž\s/-]+?)(?=\s+(?:Occupation|Sertifikat|Ditetapkan|Lembaga|Jenjang|\n|$))/i
  )
  if (okupasi) {
    const val = normalizeCleanText(okupasi[1]).replace(/[.,;:]+$/, '')
    out.skk_okupasi_1 = val
    if (!out.jabatan) out.jabatan = val
  }

  if (!out.nama) {
    const namaSkk = block.match(
      /Dengan\s+ini\s+menyatakan\s+bahwa\s*[:-]?\s*(?:This\s+is\s+to\s+certify\s+that\s*)?([A-ZÀ-Ž][A-ZÀ-Ž\s.,']+?)(?=\s+(?:Nomor\s+Registrasi|No\.?\s*Reg|Telah|Has\s+been|Klasifikasi|\n|$))/i
    )
    if (namaSkk) {
      out.nama = normalizeCleanText(namaSkk[1]).replace(/[.,;:]+$/, '')
    }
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

export async function parsePdfFileToPlaceholders(
  file: File,
  signal?: AbortSignal,
  registerWorker?: (worker: Awaited<ReturnType<typeof createWorker>> | null) => void,
  onProgress?: (info: PdfParseProgress) => void
): Promise<Record<string, string>> {
  const buffer = await file.arrayBuffer()
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null

  const buckets: Record<DetectedDocType, string[]> = {
    ktp: [],
    npwp: [],
    ijazah: [],
    skk: [],
    unknown: [],
  }

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      if (signal?.aborted) {
        throw createTimeoutError(PDF_PARSE_TIMEOUT_MS)
      }
      onProgress?.({
        pageNum,
        totalPages: pdf.numPages,
        stage: `Membaca teks halaman ${pageNum} / ${pdf.numPages}…`,
      })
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

      if (isLowQualityPdfText(pageText)) {
        onProgress?.({
          pageNum,
          totalPages: pdf.numPages,
          stage: `Memindai OCR halaman ${pageNum} / ${pdf.numPages}…`,
        })
        const viewport = page.getViewport({ scale: 2 })
        const canvas = document.createElement('canvas')
        canvas.width = viewport.width
        canvas.height = viewport.height
        const ctx = canvas.getContext('2d')
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise
          if (signal?.aborted) {
            throw createTimeoutError(PDF_PARSE_TIMEOUT_MS)
          }
          if (!worker) {
            onProgress?.({
              pageNum,
              totalPages: pdf.numPages,
              stage: `Menyiapkan mesin OCR (halaman ${pageNum} / ${pdf.numPages})…`,
            })
            const base = import.meta.env?.BASE_URL || '/'
            worker = await createWorker('ind+eng', 1, {
              workerPath: `${base}tesseract/worker.min.js`,
              corePath: `${base}tesseract/`,
              langPath: `${base}tesseract/lang`,
              workerBlobURL: false,
              cacheMethod: 'write',
            })
            registerWorker?.(worker)
          }
          const { data } = await worker.recognize(canvas)
          pageText = data.text
        }
      }

      const docTypes = detectPageDocTypes(pageText)
      for (const docType of docTypes) {
        buckets[docType].push(pageText)
      }
    }
  } finally {
    registerWorker?.(null)
    if (worker) {
      await worker.terminate().catch(() => {})
    }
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

const VISION_PDF_MAX_BYTES = 15 * 1024 * 1024

export async function extractPdfPlaceholdersWithAiFallback(
  file: File,
  options: {
    apiBaseUrl?: string
    sessionToken?: string
    activeCompanyId?: string
    signal?: AbortSignal
    registerWorker?: (worker: Awaited<ReturnType<typeof createWorker>> | null) => void
    onProgress?: (info: PdfParseProgress) => void
  } = {}
): Promise<PdfExtractionResult> {
  const { apiBaseUrl, sessionToken, activeCompanyId, signal, registerWorker, onProgress } = options
  let fallbackReason = ''

  if (apiBaseUrl && sessionToken && file.size > 0 && file.size <= VISION_PDF_MAX_BYTES) {
    try {
      onProgress?.({
        pageNum: 1,
        totalPages: 1,
        stage: 'Membaca dokumen PDF dengan Gemini Vision AI…',
      })
      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        Authorization: `Bearer ${sessionToken}`,
      }
      if (activeCompanyId) {
        headers['X-Company-Id'] = activeCompanyId
      }
      const res = await fetch(`${apiBaseUrl}/api/employees/extract-pdf`, {
        method: 'POST',
        headers,
        body: file,
        signal,
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok && data?.placeholders && typeof data.placeholders === 'object') {
        const cleaned: Record<string, string> = {}
        for (const [k, v] of Object.entries(data.placeholders as Record<string, unknown>)) {
          const cleanVal = normalizeCleanText(v)
          if (cleanVal) cleaned[k] = cleanVal
        }
        if (Object.keys(cleaned).length > 0) {
          return {
            placeholders: cleaned,
            engine: 'gemini-vision',
            model: typeof data.model === 'string' ? data.model : undefined,
          }
        }
        fallbackReason = 'Vision AI tidak menemukan teks terbaca'
      } else if (res.status === 400 && data?.fallback === false) {
        throw new Error(data?.error || 'Berkas bukan PDF yang valid.')
      } else {
        fallbackReason =
          typeof data?.error === 'string' && data.error.trim()
            ? data.error.trim()
            : `Vision AI HTTP ${res.status}`
      }
    } catch (err) {
      if (signal?.aborted) {
        throw createTimeoutError(PDF_PARSE_TIMEOUT_MS)
      }
      if (err instanceof Error && /bukan PDF yang valid/i.test(err.message)) {
        throw err
      }
      fallbackReason = err instanceof Error ? err.message : 'Vision AI tidak tersedia'
    }
  } else if (file.size > VISION_PDF_MAX_BYTES) {
    fallbackReason = 'Ukuran PDF > 15 MB'
  }

  onProgress?.({
    pageNum: 1,
    totalPages: 1,
    stage: fallbackReason
      ? 'Beralih ke OCR lokal (Vision AI sedang tidak tersedia)…'
      : 'Membaca dokumen dengan OCR lokal…',
  })
  const ocrExtracted = await parsePdfFileToPlaceholders(file, signal, registerWorker, onProgress)
  return {
    placeholders: ocrExtracted,
    engine: 'ocr-local',
    fallbackReason: fallbackReason || undefined,
  }
}

export function clearStoredEmployees(): void {
  try {
    localStorage.removeItem(STORAGE_EMPLOYEES_KEY)
  } catch {
    // Abaikan jika penyimpanan tidak tersedia
  }
}

export function broadcastEmployeesChanged(): void {
  clearStoredEmployees()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sidandi:employees-changed'))
  }
}
