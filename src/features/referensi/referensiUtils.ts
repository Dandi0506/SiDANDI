// Utilitas murni, kontrak tipe data, dan helper ekstraksi SKK untuk halaman Referensi.
import type { Employee } from '../../types'
import type { ExtendedEmployee } from '../../cvEmployeeMapper'
import { DEFAULT_TTD_SIZE_CONFIG, type TtdSizeConfig } from '../../ttdStorage'
import { normalizeCleanText } from '../../utils'
import { cleanProjectNameFromSumberFile } from '../../skkCumulativeMapper'

export interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

export interface DocumentNameSource {
  name?: string
  fileName?: string
}

export interface PopulateProjectNamesFromFilesOptions {
  emptyFallback?: string
  maxCount?: number
  prefix?: string
}

export type TemplateTree = Record<string, Record<string, TemplateFileItem[]>>

export type EmploymentStatusOption = 'Tetap' | 'Tidak Tetap'

export type LooseRecord = Record<string, unknown>

export const EMPTY_VALUE_TEXT = 'Belum diisi'
export const STORAGE_TTD_SIZE_KEY = 'sidandi_ref_ttd_size_v1'
export const PREVIEW_TIMEOUT_MS = 95000

export const EMPLOYMENT_STATUS_OPTIONS: readonly EmploymentStatusOption[] = [
  'Tetap',
  'Tidak Tetap',
]

export const EMPLOYEE_JABATAN_KEYS = new Set([
  'jabatan',
  'posisi',
  'posisi_diusulkan',
  'posisi_yang_diusulkan',
  'jabatan_personil',
  'jabatan_tenaga_ahli',
])

export const EMPLOYEE_PROFILE_KEYS = new Set([
  'pendidikan_jenjang_1',
  'pendidikan_jurusan_1',
  'pendidikan_institusi_1',
  'no_ijazah_1',
  'skk_okupasi_1',
  'skk_nomor_1',
])

export const PERUSAHAAN_KEYS = new Set([
  'nama_perusahaan',
  'perusahaan',
  'nama_perusahaan_skk_1',
])

export const TTD_PLACEHOLDER_KEYS = new Set([
  'tempat_tanggal_pernyataan',
  'tempat_tanggal_ttd',
  'tempat_tanggal',
])

export const SURAT_REFERENSI_KEYS = new Set([
  'surat_referensi',
  'surat_refrensi',
  'surat_referensi_dari_pengguna_jasa',
  'surat_refrensi_dari_pengguna_jasa',
])

export function cleanPeriodText(raw: unknown): string {
  return normalizeCleanText(raw)
    .replace(/\bs\/d[A-Za-z]+\b/g, 's/d')
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractProjectNameFromFileTitle(
  rawTitle: unknown,
  fallbackValue?: unknown,
  emptyFallback = EMPTY_VALUE_TEXT
): string {
  const cleanedTitle = cleanProjectNameFromSumberFile(
    String(rawTitle ?? '')
      .replace(/\.(?:docx|doc|pdf|xlsx|xls|pptx|ppt|txt|md)$/i, '')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )

  if (cleanedTitle) {
    return cleanedTitle
  }

  const cleanedFallback = normalizeCleanText(fallbackValue)
  if (cleanedFallback && cleanedFallback !== emptyFallback) {
    return cleanedFallback
  }

  return emptyFallback
}

export function fillProjectNamePlaceholdersFromFiles(
  currentValues: Record<string, string>,
  files: readonly DocumentNameSource[],
  options: PopulateProjectNamesFromFilesOptions = {}
): Record<string, string> {
  const emptyFallback = options.emptyFallback ?? EMPTY_VALUE_TEXT
  const prefix = options.prefix ?? 'nama_proyek'
  const count =
    typeof options.maxCount === 'number' && options.maxCount > 0
      ? Math.min(files.length, options.maxCount)
      : files.length

  const next: Record<string, string> = { ...currentValues }

  for (let i = 0; i < count; i++) {
    const idx = i + 1
    const key = `${prefix}_${idx}`
    const file = files[i]
    const rawTitle = file?.name || file?.fileName || ''

    next[key] = extractProjectNameFromFileTitle(rawTitle, next[key], emptyFallback)
  }

  return next
}

export const SKK_SUMMARY_KEYS = new Set([
  'nama_tenaga_ahli',
  'jabatan_tenaga_ahli',
  'total_hari_kerja',
  'total_hari_kerja_efektif',
  'total_masa_kerja',
  'total_masa_kerja_efektif',
  'rentang_tahun_pengalaman',
  'status_referensi',
])

export function isSkkProjectIndexedOneKey(key: string): boolean {
  const lower = key.trim().toLowerCase()
  if (!lower.endsWith('_1')) return false
  if (EMPLOYEE_PROFILE_KEYS.has(lower)) return false
  return true
}

/**
 * Mencocokkan seluruh key hasil ekstraksi SKK (semua slot _1.._N & ringkasan SKK)
 * agar di-reset bersih saat mengganti sumber SKK atau mengekstrak ulang.
 */
export function isSkkExtractedKey(key: string): boolean {
  const lower = key.trim().toLowerCase()
  if (EMPLOYEE_PROFILE_KEYS.has(lower)) return false
  if (SKK_SUMMARY_KEYS.has(lower)) return true
  if (
    /^(?:no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|jabatan|periode|durasi_hari|durasi_tahun|status_kepegawaian|surat_referensi|surat_refrensi|nomor_referensi|status_referensi)_\d+$/i.test(
      lower
    )
  ) {
    return true
  }
  return false
}

export function resolveTemplateAssetUrl(baseUrl: string, rawUrl: string): string {
  const cleanUrl = String(rawUrl ?? '').trim()
  if (!cleanUrl) return ''
  if (/^https?:\/\//i.test(cleanUrl) || cleanUrl.startsWith('blob:') || cleanUrl.startsWith('data:')) {
    return cleanUrl
  }
  if (cleanUrl.startsWith('/')) {
    return baseUrl ? `${baseUrl.replace(/\/+$/, '')}${cleanUrl}` : cleanUrl
  }
  return baseUrl ? `${baseUrl.replace(/\/+$/, '')}/${cleanUrl.replace(/^\/+/, '')}` : cleanUrl
}

export function normalizeEmploymentChoice(raw: unknown): EmploymentStatusOption {
  const clean = normalizeCleanText(raw).toLowerCase()
  if (clean === 'tidak tetap' || clean.includes('tidak tetap') || clean.includes('kontrak')) {
    return 'Tidak Tetap'
  }
  return 'Tetap'
}

export function isIndexedJabatanKey(key: string): boolean {
  return /^jabatan_\d+$/i.test(key)
}

export function isSuratReferensiKey(key: string): boolean {
  const lower = key.toLowerCase()
  if (SURAT_REFERENSI_KEYS.has(lower)) return true
  return /^(?:surat_referensi|surat_refrensi|surat_referensi_dari_pengguna_jasa|surat_refrensi_dari_pengguna_jasa)_\d+$/i.test(
    lower
  )
}

export function pickFirstNonEmpty(sources: LooseRecord[], keys: string[]): string {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue
    for (const key of keys) {
      const val = normalizeCleanText(src[key])
      if (val && val !== EMPTY_VALUE_TEXT && val !== '-') {
        return val
      }
    }
  }
  return ''
}

export function extractEmployeeProfileFields(
  emp: Employee,
  ext: ExtendedEmployee | null,
  cvSnap: Record<string, string>
): Record<string, string> {
  const empRec = emp as unknown as LooseRecord
  const extRec = (ext ?? {}) as unknown as LooseRecord
  const extPlaceholders =
    ext?.placeholders && typeof ext.placeholders === 'object'
      ? (ext.placeholders as unknown as LooseRecord)
      : {}
  const cvRec = (cvSnap ?? {}) as unknown as LooseRecord

  const nestedPendidikan =
    extRec.pendidikanFormal && typeof extRec.pendidikanFormal === 'object'
      ? (extRec.pendidikanFormal as LooseRecord)
      : extRec.pendidikan_formal && typeof extRec.pendidikan_formal === 'object'
        ? (extRec.pendidikan_formal as LooseRecord)
        : Array.isArray(extRec.pendidikan) && extRec.pendidikan[0] && typeof extRec.pendidikan[0] === 'object'
          ? (extRec.pendidikan[0] as LooseRecord)
          : {}

  const nestedNonFormal =
    extRec.pendidikanNonFormal && typeof extRec.pendidikanNonFormal === 'object'
      ? (extRec.pendidikanNonFormal as LooseRecord)
      : extRec.pendidikan_non_formal && typeof extRec.pendidikan_non_formal === 'object'
        ? (extRec.pendidikan_non_formal as LooseRecord)
        : extRec.skk && typeof extRec.skk === 'object'
          ? (extRec.skk as LooseRecord)
          : Array.isArray(extRec.sertifikat) && extRec.sertifikat[0] && typeof extRec.sertifikat[0] === 'object'
            ? (extRec.sertifikat[0] as LooseRecord)
            : {}

  const sources = [
    extPlaceholders,
    extRec,
    nestedPendidikan,
    nestedNonFormal,
    empRec,
    cvRec,
  ]

  const jenjang = pickFirstNonEmpty(sources, [
    'pendidikan_jenjang_1',
    'pendidikan_jenjang',
    'pendidikanJenjang1',
    'jenjang_pendidikan_1',
    'jenjang_pendidikan',
    'jenjang',
    'pendidikan_terakhir',
    'pendidikan',
  ])

  const jurusan = pickFirstNonEmpty(sources, [
    'pendidikan_jurusan_1',
    'pendidikan_jurusan',
    'pendidikanJurusan1',
    'jurusan_pendidikan_1',
    'jurusan_pendidikan',
    'jurusan',
    'program_studi',
    'prodi',
  ])

  const institusi = pickFirstNonEmpty(sources, [
    'pendidikan_institusi_1',
    'pendidikan_institusi',
    'pendidikanInstitusi1',
    'institusi_pendidikan_1',
    'institusi_pendidikan',
    'institusi',
    'universitas',
    'perguruan_tinggi',
    'asal_universitas',
    'sekolah',
  ])

  const noIjazah = pickFirstNonEmpty(sources, [
    'no_ijazah_1',
    'noIjazah1',
    'no_ijazah',
    'nomor_ijazah_1',
    'nomor_ijazah',
    'noIjazah',
  ])

  const skkOkupasi = pickFirstNonEmpty(sources, [
    'skk_okupasi_1',
    'skk_okupasi',
    'skkOkupasi1',
    'jenis_Pendidikan',
    'jenis_pendidikan',
    'okupasi_skk',
    'okupasi',
    'kualifikasi_skk',
    'klasifikasi_skk',
    'subklasifikasi',
    'pendidikan_non_formal_1',
    'pendidikan_non_formal',
    'pendidikanNonFormal1',
  ])

  const skkNomor = pickFirstNonEmpty(sources, [
    'skk_nomor_1',
    'skk_nomor',
    'skkNomor1',
    'no_reg_certi',
    'no_reg_skk',
    'no_registrasi_skk',
    'no_registrasi',
    'no_reg',
    'nomor_reg',
    'nomor_skk',
    'no_skk',
    'noReg',
  ])

  const tempatLahir = pickFirstNonEmpty(sources, [
    'tempat_lahir',
    'tempatLahir',
    'kota_lahir',
  ])
  const tanggalLahir = pickFirstNonEmpty(sources, [
    'tanggal_lahir',
    'tanggalLahir',
    'tgl_lahir',
  ])
  const ttlGabung = pickFirstNonEmpty(sources, [
    'tempat_tanggal_lahir',
    'tempatTanggalLahir',
    'ttl',
  ])

  const resolvedTtl =
    ttlGabung ||
    (tempatLahir && tanggalLahir ? `${tempatLahir}, ${tanggalLahir}` : tempatLahir || tanggalLahir)

  const out: Record<string, string> = {}
  if (normalizeCleanText(emp.nama)) out.nama = normalizeCleanText(emp.nama)
  if (normalizeCleanText(emp.jabatan)) {
    const cleanJab = normalizeCleanText(emp.jabatan)
    for (const k of EMPLOYEE_JABATAN_KEYS) {
      out[k] = cleanJab
    }
  }
  if (resolvedTtl) out.tempat_tanggal_lahir = resolvedTtl
  if (jenjang) out.pendidikan_jenjang_1 = jenjang
  if (jurusan) out.pendidikan_jurusan_1 = jurusan
  if (institusi) out.pendidikan_institusi_1 = institusi
  if (noIjazah) out.no_ijazah_1 = noIjazah
  if (skkOkupasi) out.skk_okupasi_1 = skkOkupasi
  if (skkNomor) out.skk_nomor_1 = skkNomor

  return out
}

export function normalizePlaceholderValues(
  map: Record<string, string>,
  templateKeys: string[] = []
): Record<string, string> {
  const next: Record<string, string> = {}

  for (const [k, v] of Object.entries(map)) {
    const clean = normalizeCleanText(v)
    if (isSuratReferensiKey(k)) {
      next[k] = clean || 'Terlampir'
    } else {
      next[k] = clean || EMPTY_VALUE_TEXT
    }
  }

  next.surat_referensi = normalizeCleanText(next.surat_referensi) || 'Terlampir'
  next.surat_refrensi = normalizeCleanText(next.surat_refrensi) || 'Terlampir'

  for (const key of templateKeys) {
    const cleanKey = key.trim()
    if (!cleanKey) continue
    const cleanVal = normalizeCleanText(next[cleanKey])
    if (isSuratReferensiKey(cleanKey)) {
      next[cleanKey] = cleanVal || 'Terlampir'
    } else if (!cleanVal) {
      next[cleanKey] = EMPTY_VALUE_TEXT
    }
  }

  return next
}

export function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses pratinjau melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'PreviewTimeoutError'
  return err
}

export function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let settled = false

    const onParentAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      controller.abort()
      reject(new DOMException('Proses dibatalkan.', 'AbortError'))
    }

    if (parentSignal?.aborted) {
      onParentAbort()
      return
    }

    parentSignal?.addEventListener('abort', onParentAbort, { once: true })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      parentSignal?.removeEventListener('abort', onParentAbort)
      controller.abort()
      reject(createTimeoutError(timeoutMs))
    }, timeoutMs)

    task(controller.signal)
      .then((res) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        parentSignal?.removeEventListener('abort', onParentAbort)
        resolve(res)
      })
      .catch((err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        parentSignal?.removeEventListener('abort', onParentAbort)
        reject(err)
      })
  })
}

export function buildBundledTree(): TemplateTree {
  return {}
}

export function loadTtdSizeConfigFromStorage(): TtdSizeConfig {
  try {
    const raw = localStorage.getItem(STORAGE_TTD_SIZE_KEY)
    if (!raw) return DEFAULT_TTD_SIZE_CONFIG
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return DEFAULT_TTD_SIZE_CONFIG
    return {
      maxFileBytes:
        typeof parsed.maxFileBytes === 'number' && parsed.maxFileBytes > 0
          ? parsed.maxFileBytes
          : DEFAULT_TTD_SIZE_CONFIG.maxFileBytes,
      widthPx:
        typeof parsed.widthPx === 'number' && parsed.widthPx > 0
          ? parsed.widthPx
          : DEFAULT_TTD_SIZE_CONFIG.widthPx,
      heightPx:
        typeof parsed.heightPx === 'number' && parsed.heightPx > 0
          ? parsed.heightPx
          : DEFAULT_TTD_SIZE_CONFIG.heightPx,
      keepAspectRatio:
        typeof parsed.keepAspectRatio === 'boolean'
          ? parsed.keepAspectRatio
          : DEFAULT_TTD_SIZE_CONFIG.keepAspectRatio,
    }
  } catch {
    return DEFAULT_TTD_SIZE_CONFIG
  }
}

export function getTodayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatIndoDateFromIso(iso: string): string {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return ''
  const dateObj = new Date(y, m - 1, d)
  if (Number.isNaN(dateObj.getTime())) return ''
  return dateObj.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export function parseTempatTanggal(
  raw: string,
  fallbackTempat = 'Ciamis',
  fallbackIso = getTodayIsoDate()
): { tempat: string; isoDate: string } {
  const clean = normalizeCleanText(raw)
  if (!clean || clean === EMPTY_VALUE_TEXT) {
    return {
      tempat: fallbackTempat,
      isoDate: fallbackIso,
    }
  }

  const commaIdx = clean.indexOf(',')
  const tempatPart =
    commaIdx >= 0 ? normalizeCleanText(clean.slice(0, commaIdx)) || fallbackTempat : fallbackTempat
  const datePart = commaIdx >= 0 ? normalizeCleanText(clean.slice(commaIdx + 1)) : clean

  const bulanMap: Record<string, number> = {
    januari: 1,
    februari: 2,
    maret: 3,
    april: 4,
    mei: 5,
    juni: 6,
    juli: 7,
    agustus: 8,
    september: 9,
    oktober: 10,
    november: 11,
    desember: 12,
  }

  const m = datePart.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/)
  if (m) {
    const day = Number(m[1])
    const month = bulanMap[m[2].toLowerCase()]
    const year = Number(m[3])
    if (day >= 1 && day <= 31 && month && year >= 1900 && year <= 2100) {
      return {
        tempat: tempatPart,
        isoDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      }
    }
  }

  return {
    tempat: tempatPart,
    isoDate: fallbackIso,
  }
}
