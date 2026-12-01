import { extractWilayahFromText, type SkkTenagaAhliItem } from './skkExtractor'

export interface SkkWithDuration extends SkkTenagaAhliItem {
  startDateMs: number | null
  endDateMs: number | null
  durasiTahun: number
  durasiHari: number
}

export interface SkkCumulativeResult {
  items: SkkWithDuration[]
  totalTahun: number
  totalHari: number
  totalTahunEfektif: number
  totalHariEfektif: number
  memenuhiMinimal4Tahun: boolean
  kekuranganTahun: number
  rentangTahun: string
  /** Dasar penentuan `memenuhiMinimal4Tahun` (opsional: data lama di localStorage belum memilikinya). */
  dasarPerhitungan?: SkkYearsBasis
  placeholders: Record<string, string>
}

/**
 * - `efektif`  : rentang hari antar-proyek yang tumpang tindih digabung agar hari yang sama tidak dihitung ganda.
 * - `kumulatif`: penjumlahan langsung durasi hari tiap proyek.
 */
export type SkkYearsBasis = 'efektif' | 'kumulatif'

type OptionalSkkFields = SkkWithDuration & {
  statusKepegawaian?: string
  status_kepegawaian?: string
}

type RawSkkInput = SkkTenagaAhliItem & {
  statusKepegawaian?: string
  status_kepegawaian?: string
}

const EMPTY_VALUE_FALLBACK = 'Belum diisi'
const DAYS_PER_YEAR = 365.25
const MS_PER_DAY = 1000 * 60 * 60 * 24

const BULAN_ID: Record<string, number> = {
  januari: 0,
  jan: 0,
  februari: 1,
  feb: 1,
  maret: 2,
  mar: 2,
  april: 3,
  apr: 3,
  mei: 4,
  juni: 5,
  jun: 5,
  juli: 6,
  jul: 6,
  agustus: 7,
  agu: 7,
  ags: 7,
  september: 8,
  sep: 8,
  oktober: 9,
  okt: 9,
  november: 10,
  nov: 10,
  desember: 11,
  des: 11,
}

function normalizeText(raw: unknown): string {
  return String(raw ?? '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()
}

function normalizeEmploymentStatus(raw: unknown): 'Tetap' | 'Tidak Tetap' | '' {
  const clean = normalizeText(raw).toLowerCase()
  if (!clean) return ''
  if (clean === 'tidak tetap' || clean.includes('tidak tetap') || clean.includes('kontrak')) {
    return 'Tidak Tetap'
  }
  if (clean === 'tetap' || clean.includes('tetap')) {
    return 'Tetap'
  }
  return ''
}

function pickStatusKepegawaian(item: OptionalSkkFields): 'Tetap' | 'Tidak Tetap' | '' {
  return (
    normalizeEmploymentStatus(item.statusKepegawaian) ||
    normalizeEmploymentStatus(item.status_kepegawaian) ||
    ''
  )
}

function inferPeriodeFallback(item: SkkTenagaAhliItem): string {
  const direct = normalizeText(item.periode)
  if (direct) return direct
  const yearMatch = `${normalizeText(item.namaProyek)} ${normalizeText(item.sumberFile)}`.match(
    /\b((?:19|20)\d{2})\b/
  )
  return yearMatch?.[1] ?? ''
}

function parseSingleDateOrYear(raw: string, isEnd = false): Date | null {
  const s = normalizeText(raw)
  if (!s) return null

  const fullIndo = s.match(/^(\d{1,2})\s+([A-Za-zÀ-ÿ]+)\s+(\d{4})$/)
  if (fullIndo) {
    const day = parseInt(fullIndo[1], 10)
    const month = BULAN_ID[fullIndo[2].toLowerCase()]
    const year = parseInt(fullIndo[3], 10)
    if (month !== undefined) return new Date(Date.UTC(year, month, day))
  }

  const numeric = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (numeric) {
    const day = parseInt(numeric[1], 10)
    const month = parseInt(numeric[2], 10) - 1
    const year = parseInt(numeric[3], 10)
    if (month >= 0 && month <= 11) return new Date(Date.UTC(year, month, day))
  }

  const monthYear = s.match(/^([A-Za-zÀ-ÿ]+)\s+(\d{4})$/)
  if (monthYear) {
    const month = BULAN_ID[monthYear[1].toLowerCase()]
    const year = parseInt(monthYear[2], 10)
    if (month !== undefined) {
      return isEnd
        ? new Date(Date.UTC(year, month + 1, 0))
        : new Date(Date.UTC(year, month, 1))
    }
  }

  const yearOnly = s.match(/^(\d{4})$/)
  if (yearOnly) {
    const year = parseInt(yearOnly[1], 10)
    return isEnd
      ? new Date(Date.UTC(year, 11, 31))
      : new Date(Date.UTC(year, 0, 1))
  }

  return null
}

function calculateDaysBetweenInclusive(startMs: number, endMs: number): number {
  if (endMs < startMs) return 0
  return Math.round((endMs - startMs) / MS_PER_DAY) + 1
}

export function hitungDurasiPeriode(periode: string): {
  startMs: number | null
  endMs: number | null
  days: number
  years: number
} {
  const cleanPeriode = normalizeText(periode)
  if (!cleanPeriode) {
    return { startMs: null, endMs: null, days: 0, years: 0 }
  }

  const parts = cleanPeriode.split(/\s*(?:s\/d|s\.?d\.?|sampai\s+(?:dengan)?|–|-|—)\s*/i)
  const startRaw = parts[0] ?? ''
  const endRaw = parts.length >= 2 ? (parts[1] ?? '') : parts[0] ?? ''

  const start = parseSingleDateOrYear(startRaw, false)
  const end = parseSingleDateOrYear(endRaw, true)
  if (!start || !end || end < start) {
    return { startMs: null, endMs: null, days: 0, years: 0 }
  }

  const startMs = start.getTime()
  const endMs = end.getTime()
  const days = calculateDaysBetweenInclusive(startMs, endMs)
  const years = Number((days / DAYS_PER_YEAR).toFixed(2))

  return {
    startMs,
    endMs,
    days,
    years,
  }
}

function hitungHariEfektifMerged(
  intervals: Array<{ startMs: number; endMs: number }>
): number {
  if (intervals.length === 0) return 0

  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs)
  const merged: Array<{ startMs: number; endMs: number }> = [{ ...sorted[0]! }]

  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i]!
    const last = merged[merged.length - 1]!
    if (curr.startMs <= last.endMs + MS_PER_DAY) {
      last.endMs = Math.max(last.endMs, curr.endMs)
    } else {
      merged.push({ ...curr })
    }
  }

  return merged.reduce(
    (sum, seg) => sum + calculateDaysBetweenInclusive(seg.startMs, seg.endMs),
    0
  )
}

function inferLokasi(item: SkkTenagaAhliItem): string {
  const fromProject = extractWilayahFromText(normalizeText(item.namaProyek))
  if (fromProject) return fromProject

  const fromSource = extractWilayahFromText(normalizeText(item.sumberFile))
  if (fromSource) return fromSource

  const fromPengguna = extractWilayahFromText(normalizeText(item.penggunaJasa))
  if (fromPengguna) return fromPengguna

  const explicit = normalizeText(item.lokasiProyek)
  if (explicit) return explicit

  return ''
}

export function buildCumulativeSkkReference(
  skkItems: SkkTenagaAhliItem[],
  options?: { minYears?: number; slotCapacity?: number; basis?: SkkYearsBasis }
): SkkCumulativeResult {
  const basis: SkkYearsBasis = options?.basis === 'kumulatif' ? 'kumulatif' : 'efektif'
  const minYears =
    typeof options?.minYears === 'number' && Number.isFinite(options.minYears) && options.minYears >= 0
      ? options.minYears
      : 4
  const slotCapacity =
    typeof options?.slotCapacity === 'number' && Number.isFinite(options.slotCapacity) && options.slotCapacity > 0
      ? Math.floor(options.slotCapacity)
      : 25

  const safeList = Array.isArray(skkItems) ? skkItems : []
  const seen = new Set<string>()
  const uniqueRaw: RawSkkInput[] = []

  for (const rawItem of safeList) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as RawSkkInput
    const namaProyek = normalizeText(item.namaProyek)
    const jabatan = normalizeText(item.jabatan)
    const periode = inferPeriodeFallback(item)

    if (!namaProyek && !jabatan && !periode) continue

    const sumberFile = normalizeText(item.sumberFile)
    const key = `${sumberFile.toLowerCase()}|${namaProyek.toLowerCase()}|${periode.toLowerCase()}`
    if (!seen.has(key)) {
      seen.add(key)
      uniqueRaw.push({
        ...item,
        sumberFile,
        nama: normalizeText(item.nama),
        namaProyek,
        lokasiProyek: normalizeText(item.lokasiProyek),
        penggunaJasa: normalizeText(item.penggunaJasa),
        namaPerusahaan: normalizeText(item.namaPerusahaan),
        jabatan,
        periode,
      })
    }
  }

  let totalDays = 0
  const validIntervals: Array<{ startMs: number; endMs: number }> = []

  const itemsWithDuration: OptionalSkkFields[] = uniqueRaw.map((item) => {
    const { startMs, endMs, days, years } = hitungDurasiPeriode(item.periode)
    totalDays += days
    if (startMs !== null && endMs !== null) {
      validIntervals.push({ startMs, endMs })
    }
    return {
      ...item,
      startDateMs: startMs,
      endDateMs: endMs,
      durasiHari: days,
      durasiTahun: years,
    }
  })

  const items: OptionalSkkFields[] = itemsWithDuration.sort((a, b) => {
    if (a.startDateMs === null && b.startDateMs === null) return 0
    if (a.startDateMs === null) return 1
    if (b.startDateMs === null) return -1
    return a.startDateMs - b.startDateMs
  })

  const totalHariEfektif = hitungHariEfektifMerged(validIntervals)
  const totalTahun = Number((totalDays / DAYS_PER_YEAR).toFixed(2))
  const totalTahunEfektif = Number((totalHariEfektif / DAYS_PER_YEAR).toFixed(2))

  const tahunPembanding = basis === 'efektif' ? totalTahunEfektif : totalTahun
  const memenuhiMinimal4Tahun = tahunPembanding >= minYears
  const kekuranganTahun = memenuhiMinimal4Tahun
    ? 0
    : Number((minYears - tahunPembanding).toFixed(2))

  let rentangTahun = EMPTY_VALUE_FALLBACK
  if (validIntervals.length > 0) {
    const minYear = new Date(
      Math.min(...validIntervals.map((iv) => iv.startMs))
    ).getUTCFullYear()
    const maxYear = new Date(
      Math.max(...validIntervals.map((iv) => iv.endMs))
    ).getUTCFullYear()
    rentangTahun = minYear === maxYear ? `${minYear}` : `${minYear} - ${maxYear}`
  }

  const firstNamed = items.find((it) => normalizeText(it.nama).length > 0)
  const firstJabatan = items.find((it) => normalizeText(it.jabatan).length > 0)
  const firstPerusahaan = items.find((it) => normalizeText(it.namaPerusahaan).length > 0)

  const defaultJabatanProyek = firstJabatan ? normalizeText(firstJabatan.jabatan) : ''
  const defaultPerusahaan = firstPerusahaan ? normalizeText(firstPerusahaan.namaPerusahaan) : ''

  const statusReferensiText = memenuhiMinimal4Tahun
    ? `Memenuhi (>= ${minYears} Tahun)`
    : `Belum Memenuhi (Kurang ${kekuranganTahun} tahun)`

  const placeholders: Record<string, string> = {
    nama_tenaga_ahli: firstNamed ? normalizeText(firstNamed.nama) : EMPTY_VALUE_FALLBACK,
    jabatan_tenaga_ahli: defaultJabatanProyek || EMPTY_VALUE_FALLBACK,
    surat_referensi: 'Terlampir',
    surat_refrensi: 'Terlampir',
    nomor_referensi: 'Terlampir',
    total_hari_kerja: `${totalDays} hari`,
    total_hari_kerja_efektif: `${totalHariEfektif} hari`,
    total_masa_kerja: `${totalTahun} tahun (${totalDays} hari)`,
    total_masa_kerja_efektif: `${totalTahunEfektif} tahun (${totalHariEfektif} hari)`,
    rentang_tahun_pengalaman: rentangTahun,
    status_referensi: statusReferensiText,
  }

  const totalSlots = Math.max(slotCapacity, items.length)
  for (let i = 0; i < totalSlots; i++) {
    const idx = i + 1
    const item = items[i]
    if (item) {
      const lokasi = inferLokasi(item)
      const penggunaJasa = normalizeText(item.penggunaJasa)
      const perusahaan = normalizeText(item.namaPerusahaan) || defaultPerusahaan
      const jabatanItem = normalizeText(item.jabatan) || defaultJabatanProyek
      const statusPegawaiItem: 'Tetap' | 'Tidak Tetap' =
        pickStatusKepegawaian(item) || 'Tidak Tetap'

      placeholders[`no_${idx}`] = String(idx)
      placeholders[`nama_proyek_${idx}`] =
        normalizeText(item.namaProyek) ||
        normalizeText(item.sumberFile).replace(/\.docx$/i, '') ||
        EMPTY_VALUE_FALLBACK
      placeholders[`lokasi_proyek_${idx}`] = lokasi || EMPTY_VALUE_FALLBACK
      placeholders[`pengguna_jasa_${idx}`] = penggunaJasa || EMPTY_VALUE_FALLBACK
      placeholders[`nama_perusahaan_skk_${idx}`] = perusahaan || EMPTY_VALUE_FALLBACK
      placeholders[`jabatan_${idx}`] = jabatanItem || EMPTY_VALUE_FALLBACK
      placeholders[`periode_${idx}`] = normalizeText(item.periode) || EMPTY_VALUE_FALLBACK
      placeholders[`durasi_hari_${idx}`] = `${item.durasiHari} hari`
      placeholders[`durasi_tahun_${idx}`] = `${item.durasiTahun} tahun`
      placeholders[`status_kepegawaian_${idx}`] = statusPegawaiItem
      placeholders[`surat_referensi_${idx}`] = 'Terlampir'
      placeholders[`surat_refrensi_${idx}`] = 'Terlampir'
      placeholders[`nomor_referensi_${idx}`] = 'Terlampir'
      placeholders[`status_referensi_${idx}`] = statusReferensiText
    } else {
      placeholders[`no_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`nama_proyek_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`lokasi_proyek_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`pengguna_jasa_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`nama_perusahaan_skk_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`jabatan_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`periode_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`durasi_hari_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`durasi_tahun_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`status_kepegawaian_${idx}`] = EMPTY_VALUE_FALLBACK
      placeholders[`surat_referensi_${idx}`] = 'Terlampir'
      placeholders[`surat_refrensi_${idx}`] = 'Terlampir'
      placeholders[`nomor_referensi_${idx}`] = 'Terlampir'
      placeholders[`status_referensi_${idx}`] = EMPTY_VALUE_FALLBACK
    }
  }

  return {
    items,
    totalTahun,
    totalHari: totalDays,
    totalTahunEfektif,
    totalHariEfektif,
    memenuhiMinimal4Tahun,
    kekuranganTahun,
    rentangTahun,
    dasarPerhitungan: basis,
    placeholders,
  }
}