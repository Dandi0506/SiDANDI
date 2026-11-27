import type { SkkTenagaAhliItem } from './skkExtractor'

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
 * - `efektif`  : rentang yang tumpang tindih digabung, jadi proyek paralel tidak dihitung ganda (default).
 * - `kumulatif`: jumlah mentah durasi semua dokumen SKK.
 */
export type SkkYearsBasis = 'efektif' | 'kumulatif'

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

function parseSingleDateOrYear(raw: string, isEnd = false): Date | null {
  const s = raw.trim()

  // 1. "28 Agustus 2020"
  const fullIndo = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/)
  if (fullIndo) {
    const day = parseInt(fullIndo[1], 10)
    const month = BULAN_ID[fullIndo[2].toLowerCase()]
    const year = parseInt(fullIndo[3], 10)
    if (month !== undefined) return new Date(Date.UTC(year, month, day))
  }

  // 2. "28/08/2020" atau "28-08-2020"
  const numeric = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (numeric) {
    const day = parseInt(numeric[1], 10)
    const month = parseInt(numeric[2], 10) - 1
    const year = parseInt(numeric[3], 10)
    if (month >= 0 && month <= 11) return new Date(Date.UTC(year, month, day))
  }

  // 3. "Agustus 2020" -> tanggal 1 jika awal, akhir bulan jika akhir
  const monthYear = s.match(/^([A-Za-z]+)\s+(\d{4})$/)
  if (monthYear) {
    const month = BULAN_ID[monthYear[1].toLowerCase()]
    const year = parseInt(monthYear[2], 10)
    if (month !== undefined) {
      return isEnd
        ? new Date(Date.UTC(year, month + 1, 0))
        : new Date(Date.UTC(year, month, 1))
    }
  }

  // 4. "2020" -> 1 Jan jika awal, 31 Des jika akhir
  const yearOnly = s.match(/^(\d{4})$/)
  if (yearOnly) {
    const year = parseInt(yearOnly[1], 10)
    return isEnd
      ? new Date(Date.UTC(year, 11, 31))
      : new Date(Date.UTC(year, 0, 1))
  }

  return null
}

/**
 * Menghitung rentang tanggal & lama hari/tahun dari periode berpola "... s/d ..." atau "... sampai dengan ..."
 * Berlaku untuk semua tahun (2015, 2020, 2021, 2023, 2024, 2025, dst.)
 */
export function hitungDurasiPeriode(periode: string): {
  startMs: number | null
  endMs: number | null
  days: number
  years: number
} {
  const parts = periode.split(/\s*(?:s\/d|s\.?d\.?|sampai\s+dengan)\s*/i)
  if (parts.length < 2) {
    return { startMs: null, endMs: null, days: 0, years: 0 }
  }

  const start = parseSingleDateOrYear(parts[0], false)
  const end = parseSingleDateOrYear(parts[1], true)
  if (!start || !end || end < start) {
    return { startMs: null, endMs: null, days: 0, years: 0 }
  }

  const msPerDay = 1000 * 60 * 60 * 24
  const days = Math.round((end.getTime() - start.getTime()) / msPerDay) + 1
  const years = Number((days / 365.25).toFixed(2))

  return {
    startMs: start.getTime(),
    endMs: end.getTime(),
    days,
    years,
  }
}

/**
 * Menghitung total hari efektif dengan menggabungkan rentang tanggal yang tumpang tindih (overlap).
 */
function hitungHariEfektifMerged(
  intervals: Array<{ startMs: number; endMs: number }>
): number {
  if (intervals.length === 0) return 0

  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs)
  const merged: Array<{ startMs: number; endMs: number }> = [sorted[0]]

  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i]
    const last = merged[merged.length - 1]
    if (curr.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, curr.endMs)
    } else {
      merged.push({ ...curr })
    }
  }

  const msPerDay = 1000 * 60 * 60 * 24
  return merged.reduce(
    (sum, seg) => sum + Math.round((seg.endMs - seg.startMs) / msPerDay) + 1,
    0
  )
}

function inferLokasi(item: SkkTenagaAhliItem): string {
  if (item.lokasiProyek?.trim()) return item.lokasiProyek.trim()
  const match = item.namaProyek.match(
    /\b((?:Kab\.?|Kabupaten|Kota)\s+[A-Za-zÀ-ÿ\s]+?)(?:\s*\(|\s*,|\s*$)/i
  )
  return match?.[1] ? match[1].trim() : ''
}

/**
 * Menggabungkan seluruh daftar SKK dari semua tahun secara kumulatif,
 * mengurutkannya secara kronologis, mengecek syarat minimal 4 tahun,
 * dan menyiapkan placeholder bernomor untuk dokumen target.
 */
export function buildCumulativeSkkReference(
  skkItems: SkkTenagaAhliItem[],
  options?: { minYears?: number; slotCapacity?: number; basis?: SkkYearsBasis }
): SkkCumulativeResult {
  const basis: SkkYearsBasis = options?.basis ?? 'efektif'
  const minYears = options?.minYears ?? 4
  const slotCapacity = options?.slotCapacity ?? 25

  const seen = new Set<string>()
  const uniqueRaw: SkkTenagaAhliItem[] = []

  for (const item of skkItems) {
    const namaProyek = item.namaProyek.trim()
    const jabatan = item.jabatan.trim()
    const periode = item.periode.trim()

    if (!namaProyek && !jabatan && !periode) continue

    const key = `${item.sumberFile.toLowerCase()}|${namaProyek.toLowerCase()}|${periode.toLowerCase()}`
    if (!seen.has(key)) {
      seen.add(key)
      uniqueRaw.push({ ...item, namaProyek, jabatan, periode })
    }
  }

  let totalDays = 0
  const validIntervals: Array<{ startMs: number; endMs: number }> = []

  const itemsWithDuration: SkkWithDuration[] = uniqueRaw.map((item) => {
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

  // Urutkan kronologis dari tahun paling awal ke paling akhir
  const items = itemsWithDuration.sort((a, b) => {
    if (a.startDateMs === null && b.startDateMs === null) return 0
    if (a.startDateMs === null) return 1
    if (b.startDateMs === null) return -1
    return a.startDateMs - b.startDateMs
  })

  const totalHariEfektif = hitungHariEfektifMerged(validIntervals)
  const totalTahun = Number((totalDays / 365.25).toFixed(2))
  const totalTahunEfektif = Number((totalHariEfektif / 365.25).toFixed(2))

  const tahunPembanding = basis === 'efektif' ? totalTahunEfektif : totalTahun
  const memenuhiMinimal4Tahun = tahunPembanding >= minYears
  const kekuranganTahun = memenuhiMinimal4Tahun
    ? 0
    : Number((minYears - tahunPembanding).toFixed(2))

  let rentangTahun = '-'
  if (validIntervals.length > 0) {
    const minYear = new Date(
      Math.min(...validIntervals.map((iv) => iv.startMs))
    ).getUTCFullYear()
    const maxYear = new Date(
      Math.max(...validIntervals.map((iv) => iv.endMs))
    ).getUTCFullYear()
    rentangTahun = minYear === maxYear ? `${minYear}` : `${minYear} - ${maxYear}`
  }

  const firstNamed = items.find((it) => it.nama.trim().length > 0)
  const firstJabatan = items.find((it) => it.jabatan.trim().length > 0)
  const firstPerusahaan = items.find((it) => (it.namaPerusahaan ?? '').trim().length > 0)

  const defaultJabatan = firstJabatan ? firstJabatan.jabatan.trim() : ''
  const defaultPerusahaan = firstPerusahaan ? (firstPerusahaan.namaPerusahaan ?? '').trim() : ''

  const placeholders: Record<string, string> = {
    nama_tenaga_ahli: firstNamed ? firstNamed.nama.trim() : '',
    jabatan_tenaga_ahli: defaultJabatan,
    total_masa_kerja: `${totalTahun} tahun`,
    total_masa_kerja_efektif: `${totalTahunEfektif} tahun`,
    rentang_tahun_pengalaman: rentangTahun,
    status_referensi: memenuhiMinimal4Tahun
      ? `Memenuhi (>= ${minYears} Tahun)`
      : `Belum Memenuhi (Kurang ${kekuranganTahun} tahun)`,
  }

  const totalSlots = Math.max(slotCapacity, items.length)
  for (let i = 0; i < totalSlots; i++) {
    const idx = i + 1
    const item = items[i]
    if (item) {
      const lokasi = inferLokasi(item)
      const penggunaJasa = (item.penggunaJasa ?? '').trim()
      const perusahaan = (item.namaPerusahaan ?? '').trim() || defaultPerusahaan
      const jabatanItem = item.jabatan.trim() || defaultJabatan

      placeholders[`no_${idx}`] = String(idx)
      placeholders[`nama_proyek_${idx}`] =
        item.namaProyek || item.sumberFile.replace(/\.docx$/i, '')
      placeholders[`lokasi_proyek_${idx}`] = lokasi
      placeholders[`pengguna_jasa_${idx}`] = penggunaJasa
      placeholders[`nama_perusahaan_skk_${idx}`] = perusahaan
      placeholders[`jabatan_${idx}`] = jabatanItem || '-'
      placeholders[`periode_${idx}`] = item.periode || '-'
    } else {
      placeholders[`no_${idx}`] = ''
      placeholders[`nama_proyek_${idx}`] = ''
      placeholders[`lokasi_proyek_${idx}`] = ''
      placeholders[`pengguna_jasa_${idx}`] = ''
      placeholders[`nama_perusahaan_skk_${idx}`] = ''
      placeholders[`jabatan_${idx}`] = ''
      placeholders[`periode_${idx}`] = ''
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