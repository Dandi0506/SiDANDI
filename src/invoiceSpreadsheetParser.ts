import * as XLSX from 'xlsx'
import type { Project } from './types'
import { formatIndonesianPeriod, formatYmdToIndonesian } from './features/proyek/spmkParser.ts'

export interface SpreadsheetRowRecord {
  rowIndex: number
  label: string
  placeholders: Record<string, string>
}

export interface CompactSheetRowItem {
  rowNum: number
  text: string
}

export interface CompactSheetSnapshot {
  name: string
  rows: string[]
  maxColLetter?: string
  maxRow?: number
  rowItems?: CompactSheetRowItem[]
}

export interface ParsedInvoiceWorkbook {
  fileName: string
  sheetNames: string[]
  rowsBySheet: Record<string, SpreadsheetRowRecord[]>
  aggregatedBySheet: Record<string, Record<string, string>>
  workbookSummary: Record<string, string>
  sheetSnapshots?: CompactSheetSnapshot[]
}

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function parseNumeric(val: unknown): number {
  if (typeof val === 'number' && !Number.isNaN(val)) return val
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed || /tidak ditemukan/i.test(trimmed)) return 0
    const noPrefix = trimmed.replace(/rp/gi, '').replace(/\s+/g, '')
    const hasDot = noPrefix.includes('.')
    const hasComma = noPrefix.includes(',')
    let normalized = noPrefix
    if (hasDot && hasComma) {
      // Pemisah terakhir adalah desimal: 1.500,50 -> 1500.50; 1,500.50 -> 1500.50
      if (noPrefix.lastIndexOf(',') > noPrefix.lastIndexOf('.')) {
        normalized = noPrefix.replace(/\./g, '').replace(',', '.')
      } else {
        normalized = noPrefix.replace(/,/g, '')
      }
    } else if (hasDot) {
      // Titik tunggal dengan 1-2 digit di belakang (mis. 1500.50) adalah desimal; >=3 digit atau multi-titik adalah ribuan
      if (/^-?\d+\.\d{1,2}$/.test(noPrefix)) {
        normalized = noPrefix
      } else {
        normalized = noPrefix.replace(/\./g, '')
      }
    } else if (hasComma) {
      if (/^-?\d+,\d{1,2}$/.test(noPrefix)) {
        normalized = noPrefix.replace(',', '.')
      } else {
        normalized = noPrefix.replace(/,/g, '')
      }
    }
    const cleaned = normalized.replace(/[^\d.-]/g, '')
    const num = Number(cleaned)
    return Number.isFinite(num) ? num : 0
  }
  return 0
}

export function makeUniqueZipEntryName(baseName: string, usedNames: Set<string>): string {
  const clean = String(baseName || 'dokumen.docx').trim() || 'dokumen.docx'
  const dotIdx = clean.lastIndexOf('.')
  const stem = dotIdx > 0 ? clean.slice(0, dotIdx) : clean
  const ext = dotIdx > 0 ? clean.slice(dotIdx) : ''
  let candidate = clean
  let suffix = 2
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${stem}_${suffix}${ext}`
    suffix += 1
  }
  usedNames.add(candidate.toLowerCase())
  return candidate
}

export function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(Math.round(amount))
}

export function formatAngkaComma(amount: number): string {
  return `${Math.round(Math.abs(amount)).toLocaleString('id-ID')},00`
}

export function formatRupiahComma(amount: number): string {
  return `Rp. ${formatAngkaComma(amount)}`
}

export const TERMIN_PRESETS = [
  { id: '100', label: '100% (Lunas / Sekaligus)', percent: 100 },
  { id: '70', label: '70% (Pelunasan)', percent: 70 },
  { id: '50', label: '50% (Termin 50%)', percent: 50 },
  { id: '30', label: '30% (Uang Muka / Termin 1)', percent: 30 },
  { id: 'custom', label: 'Custom (%)' },
] as const

export type TerminPresetId = (typeof TERMIN_PRESETS)[number]['id']

export interface PaymentTerminMeta {
  preset: TerminPresetId
  percentValue: number
  persenTermin: string
  contractAmount: number
  paymentAmount: number
  placeholders: Record<string, string>
}

/** Mengekstrak persentase termin (0..100) dari string/angka seperti "25%", "25", atau "33,5%". */
export function parseTerminPercent(raw?: string | number | null): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0
    return Math.min(100, raw)
  }
  const s = String(raw || '').trim()
  if (!s) return 0
  const cleaned = s.replace(/%/g, '').replace(/\s+/g, '').replace(',', '.')
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.min(100, num)
}

/** Menghitung nominal pembayaran & terbilang otomatis berdasarkan nilai kontrak dan persentase termin. */
export function buildPaymentTerminPlaceholders(
  contractAmount: number,
  preset: TerminPresetId,
  customPercent = ''
): PaymentTerminMeta {
  const presetItem = TERMIN_PRESETS.find((p) => p.id === preset)
  const percentValue =
    preset === 'custom'
      ? parseTerminPercent(customPercent)
      : presetItem && 'percent' in presetItem
        ? presetItem.percent
        : 0
  const persenTermin = percentValue > 0 ? `${percentValue}%` : ''
  const baseContract =
    Number.isFinite(contractAmount) && contractAmount > 0 ? Math.round(contractAmount) : 0
  const paymentAmount =
    baseContract > 0 && percentValue > 0 ? Math.round((baseContract * percentValue) / 100) : 0

  const placeholders: Record<string, string> = {}
  if (persenTermin) {
    placeholders.persen_termin = persenTermin
  }
  if (baseContract > 0) {
    const contractWords = angkaKeTerbilang(baseContract)
    placeholders.nilai_kontrak = formatRupiahComma(baseContract)
    placeholders.nilai_kontrak_angka = formatAngkaComma(baseContract)
    placeholders.terbilang_kontrak = contractWords
    placeholders.nilai_kontrak_terbilang = contractWords
  }
  if (paymentAmount > 0) {
    const payFormatted = formatRupiahComma(paymentAmount)
    const payNumeric = formatAngkaComma(paymentAmount)
    const payWords = angkaKeTerbilang(paymentAmount)
    placeholders.nilai_pembayaran = payFormatted
    placeholders.nilai_pembayaran_angka = payNumeric
    placeholders.nilai_tagihan = payFormatted
    placeholders.nilai_tagihan_angka = payNumeric
    placeholders.nilai_total_ppn = payFormatted
    placeholders.nilai_total_ppn_angka = payNumeric
    placeholders.terbilang_total = payWords
    placeholders.terbilang_pembayaran = payWords
    placeholders.terbilang_tagihan = payWords
    placeholders.nilai_pembayaran_terbilang = payWords
    placeholders.nilai_tagihan_terbilang = payWords
    placeholders.nilai_total_ppn_terbilang = payWords
  }

  return {
    preset,
    percentValue,
    persenTermin,
    contractAmount: baseContract,
    paymentAmount,
    placeholders,
  }
}

export const PHO_LAMPIRAN_PRESETS = [
  { id: '1_berkas', label: '1 (Satu) Berkas' },
  { id: '2_berkas', label: '2 (Dua) Berkas' },
  { id: '1_bundel', label: '1 (Satu) Bundel' },
  { id: 'tanpa', label: '-' },
  { id: 'custom', label: 'Custom (Ketik Sendiri)' },
] as const

export type PhoLampiranPresetId = (typeof PHO_LAMPIRAN_PRESETS)[number]['id']

/** Membentuk nilai placeholder Surat Permohonan PHO dari pilihan Lampiran & persentase realisasi fisik. */
export function buildPhoPlaceholders(
  lampiranPreset: PhoLampiranPresetId,
  customLampiran = '',
  persenRealisasi = '100%'
): Record<string, string> {
  const presetItem = PHO_LAMPIRAN_PRESETS.find((p) => p.id === lampiranPreset)
  const lampiranValue =
    lampiranPreset === 'custom' ? customLampiran.trim() : (presetItem?.label ?? '1 (Satu) Berkas')

  const rawRealisasi = String(persenRealisasi || '').trim()
  let realisasi = rawRealisasi
  if (rawRealisasi && /^\d+(?:[.,]\d+)?$/.test(rawRealisasi)) {
    realisasi = `${rawRealisasi}%`
  }

  return {
    lampiran: lampiranValue,
    lampiran_pho: lampiranValue,
    perihal: 'Surat Permohonan PHO',
    perihal_pho: 'Surat Permohonan PHO',
    ...(realisasi ? { persen_realisasi: realisasi } : {}),
  }
}

function terbilangSatuan(n: number): string {
  const satuan = [
    '',
    'Satu',
    'Dua',
    'Tiga',
    'Empat',
    'Lima',
    'Enam',
    'Tujuh',
    'Delapan',
    'Sembilan',
    'Sepuluh',
    'Sebelas',
  ]
  if (n < 12) return satuan[n]
  if (n < 20) return `${terbilangSatuan(n - 10)} Belas`
  if (n < 100) return `${terbilangSatuan(Math.floor(n / 10))} Puluh ${terbilangSatuan(n % 10)}`.trim()
  if (n < 200) return `Seratus ${terbilangSatuan(n - 100)}`.trim()
  if (n < 1000) return `${terbilangSatuan(Math.floor(n / 100))} Ratus ${terbilangSatuan(n % 100)}`.trim()
  if (n < 2000) return `Seribu ${terbilangSatuan(n - 1000)}`.trim()
  if (n < 1_000_000)
    return `${terbilangSatuan(Math.floor(n / 1000))} Ribu ${terbilangSatuan(n % 1000)}`.trim()
  if (n < 1_000_000_000)
    return `${terbilangSatuan(Math.floor(n / 1_000_000))} Juta ${terbilangSatuan(n % 1_000_000)}`.trim()
  if (n < 1_000_000_000_000)
    return `${terbilangSatuan(Math.floor(n / 1_000_000_000))} Miliar ${terbilangSatuan(n % 1_000_000_000)}`.trim()
  return String(n)
}

export function angkaKeTerbilang(amount: number): string {
  const bulat = Math.round(Math.abs(amount))
  if (bulat === 0) return 'Nol Rupiah'
  return `${terbilangSatuan(bulat).replace(/\s+/g, ' ').trim()} Rupiah`
}

const ID_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']
const ID_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
]

/** Membentuk label input form yang bersih dari nama placeholder (menghilangkan {}, %, dan mengganti _ dengan spasi). */
export function formatInvoiceFieldLabel(rawKey: string): string {
  const isImage = rawKey.trim().startsWith('%')
  const cleaned = rawKey
    .replace(/[{}%]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return isImage ? 'Gambar' : 'Kolom'
  const titled = cleaned
    .split(' ')
    .map((word) => {
      const upper = word.toUpperCase()
      if (['SPK', 'SPMK', 'PHO', 'MC', 'PPN', 'PPH', 'PPK', 'KPA', 'NIP', 'NIK', 'KTP', 'STNK', 'NPWP', 'PT', 'CV', 'CPU', 'RAM', 'SSD', 'DD', 'YYYY'].includes(upper)) {
        return upper
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    })
    .join(' ')
  return isImage ? `${titled} (Gambar)` : titled
}

const ROMAN_MONTHS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

export const AUTO_DERIVED_DATE_KEYS = new Set([
  'hari',
  'tanggal',
  'dd',
  'tanggal_terbilang',
  'bulan',
  'bulan_angka',
  'mm',
  'bulan_romawi',
  'tahun',
  'yyyy',
  'tahun_terbilang',
  'dd_bulan_yyyy',
  'dd_mm_yyyy',
  'bulan_yyyy',
  'tanggal_sewa_terbilang',
])

export const SEWA_PRESETS = [
  { id: 'kantor', label: 'Kantor' },
  { id: 'motor', label: 'Motor' },
  { id: 'laptop', label: 'Laptop' },
  { id: 'custom', label: 'Custom (Ketik Sendiri)' },
] as const

export type SewaPresetId = (typeof SEWA_PRESETS)[number]['id']

export interface SewaAgreementMeta {
  preset: SewaPresetId
  label: string
  labelUpper: string
  labelLower: string
  slug: string
  judulSurat: string
  judulFoto: string
  fotoPlaceholderKey: string
  placeholders: Record<string, string>
}

const SEWA_TITLE_KEYS = [
  'judul',
  'judul_surat',
  'judul_perjanjian',
  'judul_sewa',
  'judul_surat_perjanjian',
  'judul_kapital',
  'judul_surat_kapital',
  'judul_perjanjian_kapital',
]

const SEWA_PHOTO_TITLE_KEYS = [
  'judul_foto',
  'judul_foto_kapital',
  'judul_lampiran_foto',
  'label_foto',
  'keterangan_foto',
]

const SEWA_TYPE_KEYS = [
  'jenis_sewa',
  'jenis_surat',
  'jenis_perjanjian',
  'objek_sewa',
  'nama_aset',
  'nama_barang',
]

const SEWA_TYPE_UPPER_KEYS = [
  'jenis_sewa_kapital',
  'jenis_surat_kapital',
  'jenis_perjanjian_kapital',
  'objek_sewa_kapital',
  'nama_aset_kapital',
  'nama_barang_kapital',
]

/** Membentuk metadata judul, label foto, dan placeholder Surat Perjanjian dari pilihan jenis (Kantor/Motor/Laptop/Custom). */
export function buildSewaAgreementMeta(
  preset: SewaPresetId,
  customName = ''
): SewaAgreementMeta {
  let label = ''
  if (preset === 'custom') {
    const trimmed = customName.trim().replace(/\s+/g, ' ')
    if (trimmed) {
      label =
        trimmed === trimmed.toLowerCase()
          ? trimmed
              .split(' ')
              .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(' ')
          : trimmed
    }
  } else {
    label = SEWA_PRESETS.find((p) => p.id === preset)?.label ?? ''
  }

  const labelUpper = label.toUpperCase()
  const labelLower = label.toLowerCase()
  const slug = labelLower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  const judulSurat = labelUpper ? `PERJANJIAN SEWA ${labelUpper}` : ''
  const judulFoto = labelUpper ? `FOTO ${labelUpper}` : ''
  const fotoPlaceholderKey = slug ? `%foto_${slug}` : '%foto_sewa'

  const placeholders: Record<string, string> = {}
  for (const k of SEWA_TITLE_KEYS) placeholders[k] = judulSurat
  for (const k of SEWA_PHOTO_TITLE_KEYS) placeholders[k] = judulFoto
  for (const k of SEWA_TYPE_KEYS) placeholders[k] = label
  for (const k of SEWA_TYPE_UPPER_KEYS) placeholders[k] = labelUpper

  return {
    preset,
    label,
    labelUpper,
    labelLower,
    slug,
    judulSurat,
    judulFoto,
    fotoPlaceholderKey,
    placeholders,
  }
}

/** Menentukan apakah placeholder gambar merupakan foto objek sewa dinamis (bukan header, tanda tangan, KTP, STNK, dll.). */
export function isDynamicAssetPhotoKey(rawKey: string): boolean {
  const trimmed = rawKey.trim()
  if (!trimmed.startsWith('%')) return false
  const bare = trimmed.replace(/^%+/, '').toLowerCase()
  if (
    bare === 'header' ||
    bare.includes('kop') ||
    bare === 'ttd' ||
    bare === 'tanda_tangan' ||
    bare === 'ttd_gambar' ||
    bare.includes('ktp') ||
    bare.includes('stnk') ||
    bare.includes('npwp') ||
    bare.includes('sim') ||
    bare.includes('materai') ||
    bare.includes('meterai')
  ) {
    return false
  }
  return bare === 'foto' || bare.startsWith('foto_') || bare === 'gambar' || bare.startsWith('gambar_')
}

/** Mengembalikan label & contoh placeholder dinamis untuk field Surat Perjanjian sesuai jenis pilihan. */
export function getDynamicSewaFieldHint(
  rawKey: string,
  meta: SewaAgreementMeta
): { label?: string; placeholder?: string } {
  const key = rawKey.trim().toLowerCase()
  if (isDynamicAssetPhotoKey(rawKey)) {
    return {
      label: meta.label ? `Foto ${meta.label} (Gambar)` : 'Foto Objek Sewa (Gambar)',
      placeholder: meta.fotoPlaceholderKey,
    }
  }
  if (SEWA_PHOTO_TITLE_KEYS.includes(key)) {
    return { placeholder: meta.judulFoto || 'mis. FOTO MOBIL' }
  }
  if (SEWA_TITLE_KEYS.includes(key)) {
    return { placeholder: meta.judulSurat || 'mis. PERJANJIAN SEWA MOBIL' }
  }
  if (SEWA_TYPE_UPPER_KEYS.includes(key)) {
    return { placeholder: meta.labelUpper || 'mis. MOBIL' }
  }
  if (SEWA_TYPE_KEYS.includes(key)) {
    return { placeholder: meta.label || 'mis. Mobil' }
  }
  return {}
}

/** Mengonversi input tanggal fleksibel ("27/07/2027", "27-07-2027", atau "2027-07-27") ke YYYY-MM-DD. */
export function normalizeFlexibleDateToYmd(raw?: string | null): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (dmy) {
    const day = Number(dmy[1])
    const month = Number(dmy[2])
    const year = Number(dmy[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1900 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  return ''
}

/** Memecah 1 tanggal ("27/07/2027" atau "2027-07-27") otomatis ke seluruh variasi format placeholder tanggal Indonesia. */
export function buildSplitIndonesianDatePlaceholders(rawDate?: string | null): Record<string, string> {
  const ymd = normalizeFlexibleDateToYmd(rawDate)
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return {}
  const year = Number(m[1])
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) return {}
  const dt = new Date(Date.UTC(year, monthIdx, day))
  const hari = ID_DAYS[dt.getUTCDay()] ?? ''
  const dd = String(day).padStart(2, '0')
  const mm = String(monthIdx + 1).padStart(2, '0')
  const tanggal_terbilang = terbilangSatuan(day).replace(/\s+/g, ' ').trim()
  const bulan = ID_MONTHS[monthIdx] ?? ''
  const bulan_romawi = ROMAN_MONTHS[monthIdx] ?? ''
  const tahun = String(year)
  const tahun_terbilang = terbilangSatuan(year).replace(/\s+/g, ' ').trim()
  const dd_bulan_yyyy = `${day} ${bulan} ${year}`
  const dd_mm_yyyy = `${dd}/${mm}/${year}`
  const bulan_yyyy = `${bulan} ${year}`
  return {
    hari,
    tanggal: String(day),
    dd,
    tanggal_terbilang,
    bulan,
    bulan_angka: mm,
    mm,
    bulan_romawi,
    tahun,
    yyyy: tahun,
    tahun_terbilang,
    dd_bulan_yyyy,
    dd_mm_yyyy,
    bulan_yyyy,
    tanggal_surat: `Bandung, ${dd_bulan_yyyy}`,
    tanggal_surat_pho: `Bandung, ${dd_bulan_yyyy}`,
    tanggal_sewa_terbilang: `${hari} tanggal ${tanggal_terbilang} bulan ${bulan} tahun ${tahun_terbilang}`,
  }
}

/** Menerapkan aturan otomatis _kapital & _terbilang saat user mengubah nilai kolom di form Invoice. */
export function applySmartInvoiceFieldChange(
  prev: Record<string, string>,
  key: string,
  rawVal: string,
  allKeys: string[] = []
): Record<string, string> {
  const finalVal = key.endsWith('_kapital') ? rawVal.toUpperCase() : rawVal
  const next: Record<string, string> = { ...prev, [key]: finalVal }

  const keySet = new Set([...allKeys, ...Object.keys(prev)])
  const kapitalSibling = `${key}_kapital`
  if (keySet.has(kapitalSibling)) {
    next[kapitalSibling] = rawVal.toUpperCase()
  }

  const terbilangSibling = `${key}_terbilang`
  const explicitTargetMap: Record<string, string[]> = {
    nilai_total_ppn: ['terbilang_total'],
    nilai_pembayaran: ['terbilang_pembayaran', 'terbilang_total'],
    nilai_tagihan: ['terbilang_tagihan', 'terbilang_total'],
    nilai_kontrak: ['terbilang_kontrak'],
    nominal: ['terbilang'],
    harga_sewa_motor: ['terbilang_sewa_motor'],
    harga_sewa_kantor: ['terbilang_sewa_kantor'],
    harga_sewa_laptop: ['terbilang_sewa_laptop'],
  }
  const alwaysPropagateKeys = new Set([
    'nilai_total_ppn',
    'nilai_pembayaran',
    'nilai_tagihan',
    'nominal',
  ])
  const num = parseNumeric(rawVal)
  if (num > 0) {
    const words = angkaKeTerbilang(num)
    if (keySet.has(terbilangSibling)) {
      next[terbilangSibling] = words
    }
    const mappedTargets = explicitTargetMap[key] ?? []
    for (const mappedTarget of mappedTargets) {
      if (keySet.has(mappedTarget) || alwaysPropagateKeys.has(key)) {
        next[mappedTarget] = words
      }
    }
  }

  return next
}

/** Mengubah YYYY-MM-DD menjadi format legal surat sewa, mis. "Senin tanggal Dua Puluh Tujuh bulan Juli tahun Dua Ribu Dua Puluh Enam". */
export function formatTanggalTerbilangIndonesia(ymd?: string | null): string {
  return buildSplitIndonesianDatePlaceholders(ymd).tanggal_sewa_terbilang ?? ''
}

export function buildInvoicePlaceholdersFromProjectAndCompany(
  project: Project | undefined,
  activeCompanyId: string,
  todayStr: string
): Record<string, string> {
  const out: Record<string, string> = {
    persen_termin: '100%',
    jabatan_tujuan: 'Kuasa Pengguna Anggaran',
    ppk_jabatan: 'Pejabat Pembuat Komitmen',
    jabatan_tujuan_pho: 'Pejabat Pembuat Komitmen',
    lampiran: '1 (Satu) Berkas',
    lampiran_pho: '1 (Satu) Berkas',
    perihal_pho: 'Surat Permohonan PHO',
    persen_realisasi: '100%',
    kota_surat: 'Bandung',
    tanggal_surat: `Bandung, ${todayStr}`,
    tanggal_surat_pho: `Bandung, ${todayStr}`,
  }

  const co = String(activeCompanyId || '').trim().toLowerCase()
  if (co === 'phl') {
    out.nama_perusahaan = 'PT. Putra Hegar Lugina'
    out.nama_perusahaan_kapital = 'PT. PUTRA HEGAR LUGINA'
    out.alamat_perusahaan = 'Jln. Taman Kopo Indah Blok O No. 156, Bandung'
    out.alamat_pihak_pertama = out.alamat_perusahaan
    out.direktur = 'Endi Ramdani Surya'
    out.direktur_kapital = 'ENDI RAMDANI SURYA'
    out.nama_penandatangan = 'Endi Ramdani Surya'
    out.nama_penandatangan_kapital = 'ENDI RAMDANI SURYA'
    out.jabatan_penandatangan = 'Direktur'
    out.nama_pihak_pertama_kapital = 'ENDI RAMDANI SURYA'
    out.jabatan_pihak_pertama = 'Direktur'
    out.atas_nama_rekening = 'PT. PUTRA HEGAR LUGINA'
  } else if (co === 'nkp') {
    out.nama_perusahaan = 'PT. Nusa Karya Pembangunan'
    out.nama_perusahaan_kapital = 'PT. NUSA KARYA PEMBANGUNAN'
    out.alamat_perusahaan =
      'Rukan Puri Dago Jln. Terusan Jakarta No. 392 Lt. 2 Kel. Sukamiskin, Kec. Arcamanik, Kota Bandung 40293'
    out.alamat_pihak_pertama = out.alamat_perusahaan
    out.direktur = 'Endi Ramdani Surya'
    out.direktur_kapital = 'ENDI RAMDANI SURYA'
    out.nama_penandatangan = 'Endi Ramdani Surya'
    out.nama_penandatangan_kapital = 'ENDI RAMDANI SURYA'
    out.jabatan_penandatangan = 'Direktur'
    out.nama_pihak_pertama_kapital = 'ENDI RAMDANI SURYA'
    out.jabatan_pihak_pertama = 'Direktur'
    out.atas_nama_rekening = 'PT. NUSA KARYA PEMBANGUNAN'
  } else if (co === 'akt' || co === 'akita' || co.includes('akita')) {
    out.nama_perusahaan = 'PT. Akita Consultant Engineering'
    out.nama_perusahaan_kapital = 'PT. AKITA CONSULTANT ENGINEERING'
    out.alamat_perusahaan =
      'Komplek Margaasih Permai Jl. Melati Blok U-2 No. 26 Margaasih Kabupaten Bandung'
    out.alamat_pihak_pertama = out.alamat_perusahaan
    out.direktur = 'Rika Nuraini, SE'
    out.direktur_kapital = 'RIKA NURAINI, SE'
    out.nama_penandatangan = 'Rika Nuraini, SE'
    out.nama_penandatangan_kapital = 'RIKA NURAINI, SE'
    out.jabatan_penandatangan = 'Direktur'
    out.nama_pihak_pertama_kapital = 'RIKA NURAINI, SE'
    out.jabatan_pihak_pertama = 'Direktur'
    out.nama_bank = 'BJB Cabang Buah Batu'
    out.atas_nama_rekening = 'AKITA CONSULTANT ENGINEERING PT'
    out.no_rekening = '0081214721472'
  }

  if (!project) return out

  const meta = project.spmkMetadata ?? {}
  if (project.nama) out.nama_proyek = project.nama
  if (meta.penggunaJasa) {
    out.pengguna_jasa = meta.penggunaJasa
    out.pengguna_jasa_kapital = meta.penggunaJasa.toUpperCase()
  }
  if (meta.lokasi) {
    out.lokasi_proyek = meta.lokasi
    out.lokasi_proyek_kapital = meta.lokasi.toUpperCase()
  }
  if (meta.alamatInstansi) out.alamat_instansi = meta.alamatInstansi
  if (meta.nomorKontrak) {
    out.nomor_kontrak = meta.nomorKontrak
    out.nomor_spk = meta.nomorKontrak
  }
  if (meta.tanggalKontrak) {
    const tglK = formatYmdToIndonesian(meta.tanggalKontrak) || meta.tanggalKontrak
    out.tanggal_kontrak = tglK
    out.tanggal_spk = tglK
  }
  if (meta.nomorSpmk) out.nomor_spmk = meta.nomorSpmk
  if (project.startDate) {
    out.tanggal_spmk = formatYmdToIndonesian(project.startDate) || project.startDate
    Object.assign(out, buildSplitIndonesianDatePlaceholders(project.startDate))
  }
  const periodeStr =
    (project.periode && project.periode !== '-' ? project.periode : '') ||
    formatIndonesianPeriod(project.startDate, project.endDate)
  if (periodeStr) out.periode = periodeStr

  if (meta.durasiHari && meta.durasiHari > 0) {
    const months = Math.max(1, Math.round(meta.durasiHari / 30))
    out.durasi_bulan = `${months} bulan`
    out.bulan_durasi_sewa = String(months)
  }
  if (meta.ppkNama) out.ppk_nama = meta.ppkNama
  if (meta.ppkNip) out.ppk_nip = meta.ppkNip
  if (meta.ppkJabatan) {
    out.ppk_jabatan = meta.ppkJabatan
    out.jabatan_tujuan_pho = meta.ppkJabatan
  }
  if (project.endDate) {
    const tglSelesai = formatYmdToIndonesian(project.endDate) || project.endDate
    out.tanggal_selesai_pekerjaan = tglSelesai
    out.tanggal_surat_pho = `Bandung, ${tglSelesai}`
  }
  if (meta.penyediaJasa) {
    out.nama_perusahaan = meta.penyediaJasa
    out.nama_perusahaan_kapital = meta.penyediaJasa.toUpperCase()
  }
  if (meta.direkturPenyedia) {
    out.direktur = meta.direkturPenyedia
    out.direktur_kapital = meta.direkturPenyedia.toUpperCase()
    out.nama_penandatangan = meta.direkturPenyedia
    out.nama_penandatangan_kapital = meta.direkturPenyedia.toUpperCase()
    out.nama_pihak_pertama_kapital = meta.direkturPenyedia.toUpperCase()
  }
  if (meta.nilaiKontrak) {
    const num = parseNumeric(meta.nilaiKontrak)
    if (num > 0) {
      Object.assign(out, buildPaymentTerminPlaceholders(num, '100').placeholders)
    }
  }

  return out
}

export function extractInvoiceWorkbookPlaceholders(workbook: XLSX.WorkBook): Record<string, string> {
  const out: Record<string, string> = {}

  const pickLargestAmount = (cells: unknown[], minVal = 10000): number => {
    let best = 0
    for (const c of cells) {
      const n = parseNumeric(c)
      if (n >= minVal && n > best) best = n
    }
    return best
  }

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })

    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r] ?? []
      const textCells = row
        .map((c) => String(c ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
      if (textCells.length === 0) continue
      const joined = textCells.join(' ')
      const upper = joined.toUpperCase()

      if (r < 12) {
        if (!out.pengguna_jasa && /^DINAS\s+/i.test(textCells[0])) {
          out.pengguna_jasa = textCells[0]
        }
        if (!out.lokasi_proyek && /^PEMERINTAH\s+/i.test(textCells[0])) {
          out.lokasi_proyek = textCells[0]
        }
        if (!out.nama_proyek && /KONSULTAN\s+PENGAWAS|PERENCANAAN|REKONSTRUKSI|REHABILITASI/i.test(joined)) {
          out.nama_proyek = textCells.find((c) => /KONSULTAN|PERENCANAAN|REKONSTRUKSI|REHABILITASI/i.test(c)) || joined
        }
        if (!out.periode && /\d{1,2}\s+[A-Za-z]+\s+\d{4}\s*(?:s\/d|–|-)\s*\d{1,2}\s+[A-Za-z]+\s+\d{4}/i.test(joined)) {
          out.periode = textCells.find((c) => /\d{4}/.test(c)) || joined
        }
      }

      if (/BIAYA\s+LANGSUNG\s+PERSONIL/i.test(upper) && !out.biaya_personil) {
        const amt = pickLargestAmount(row)
        if (amt > 0) out.biaya_personil = formatRupiah(amt)
      } else if (/BIAYA\s+LANGSUNG\s+NON\s+PERSONIL/i.test(upper) && !out.biaya_non_personil) {
        const amt = pickLargestAmount(row)
        if (amt > 0) out.biaya_non_personil = formatRupiah(amt)
      } else if (/JUMLAH\s*\(TANPA\s*PPN\)|^A\s+JUMLAH\s+BIAYA\b/i.test(upper) && !out.jumlah_tanpa_ppn) {
        const amt = pickLargestAmount(row)
        if (amt > 0) out.jumlah_tanpa_ppn = formatRupiah(amt)
      } else if (/P\s*P\s*N\s*11\s*%|PAJAK\s+PERTAMBAHAN\s+NILAI/i.test(upper) && !out.ppn_11) {
        const amt = pickLargestAmount(row)
        if (amt > 0) out.ppn_11 = formatRupiah(amt)
      } else if (/TERMASUK\s+P\s*P\s*N/i.test(upper) && !out.nilai_total_ppn) {
        const amt = pickLargestAmount(row)
        if (amt > 0) {
          out.nilai_total_ppn = formatRupiah(amt)
          out.terbilang_total = angkaKeTerbilang(amt)
          out.nominal = formatRupiah(amt)
          out.terbilang = angkaKeTerbilang(amt)
        }
      } else if (/PRESTASI\s+PEKERJAAN/i.test(upper) && !out.persen_termin) {
        for (const c of row) {
          const n = parseNumeric(c)
          if (n > 0 && n <= 100) {
            out.persen_termin = `${Math.round(n)}%`
            break
          }
        }
      } else if (/SEWA\s+KENDARAAN|SEWA\s+MOTOR/i.test(upper) && !out.harga_sewa_motor) {
        const amt = pickLargestAmount(row)
        if (amt > 0) {
          out.harga_sewa_motor = formatRupiah(amt)
          out.terbilang_sewa_motor = angkaKeTerbilang(amt)
        }
      } else if (/SEWA\s+KANTOR/i.test(upper) && !/FURNITURE/i.test(upper) && !out.harga_sewa_kantor) {
        const amt = pickLargestAmount(row)
        if (amt > 0) {
          out.harga_sewa_kantor = formatRupiah(amt)
          out.terbilang_sewa_kantor = angkaKeTerbilang(amt)
        }
      } else if (/SEWA\s+LAPTOP/i.test(upper) && !out.harga_sewa_laptop) {
        const amt = pickLargestAmount(row)
        if (amt > 0) {
          out.harga_sewa_laptop = formatRupiah(amt)
          out.terbilang_sewa_laptop = angkaKeTerbilang(amt)
        }
      } else if (/SUPERVISION\s+ENGINEER/i.test(upper) && !out.durasi_bulan) {
        const labelIdx = row.findIndex((c) => /SUPERVISION\s+ENGINEER/i.test(String(c ?? '')))
        const smallNums = row
          .slice(labelIdx >= 0 ? labelIdx + 1 : 0)
          .map((c) => parseNumeric(c))
          .filter((n) => n >= 1 && n <= 36)
        if (smallNums.length >= 2) {
          out.durasi_bulan = `${Math.round(smallNums[1])} bulan`
        }
      }
    }
  }

  return out
}

function pickField(row: Record<string, unknown>, candidates: string[]): unknown {
  for (const key of Object.keys(row)) {
    const norm = normalizeKey(key)
    if (candidates.some((c) => normalizeKey(c) === norm)) {
      return row[key]
    }
  }
  return ''
}

function buildInputGajiPlaceholders(rawRow: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}

  for (const [k, v] of Object.entries(rawRow)) {
    const key = normalizeKey(k)
    if (!key) continue
    out[key] = v == null ? '' : String(v).trim()
  }

  const gajiPokok = parseNumeric(pickField(rawRow, ['Gaji Pokok', 'gaji_pokok']))
  const tunjJabatan = parseNumeric(pickField(rawRow, ['Tunjangan_Jabatan', 'Tunjangan Jabatan']))
  const tunjBpjs = parseNumeric(pickField(rawRow, ['Tunjangan BPJS', 'Tunjangan_BPJS']))
  const uangMakan = parseNumeric(pickField(rawRow, ['Uang_Makan', 'Uang Makan']))
  const uangTransport = parseNumeric(pickField(rawRow, ['Uang_Transportasi', 'Uang Transportasi']))
  const lembur = parseNumeric(pickField(rawRow, ['Lembur']))
  const thr = parseNumeric(pickField(rawRow, ['THR']))
  const bonus = parseNumeric(pickField(rawRow, ['Bonus']))

  const potPph21 = parseNumeric(pickField(rawRow, ['Potongan_PPh21', 'Potongan PPh21']))
  const potKasbon = parseNumeric(pickField(rawRow, ['Potongan_Kasbon', 'Potongan Kasbon']))
  const potLain = parseNumeric(pickField(rawRow, ['Potongan_Lain', 'Potongan Lain']))

  const totalPendapatan =
    gajiPokok + tunjJabatan + tunjBpjs + uangMakan + uangTransport + lembur + thr + bonus
  const totalPotongan = potPph21 + potKasbon + potLain
  const gajiBersih = Math.max(0, totalPendapatan - totalPotongan)

  out.gaji_pokok = formatRupiah(gajiPokok)
  out.tunjangan_jabatan = formatRupiah(tunjJabatan)
  out.tunjangan_bpjs = formatRupiah(tunjBpjs)
  out.uang_makan = formatRupiah(uangMakan)
  out.uang_transportasi = formatRupiah(uangTransport)
  out.lembur = formatRupiah(lembur)
  out.thr = formatRupiah(thr)
  out.bonus = formatRupiah(bonus)

  out.potongan_pph21 = formatRupiah(potPph21)
  out.potongan_kasbon = formatRupiah(potKasbon)
  out.potongan_lain = formatRupiah(potLain)

  out.total_pendapatan = formatRupiah(totalPendapatan)
  out.total_potongan = formatRupiah(totalPotongan)
  out.total_diterima = formatRupiah(gajiBersih)
  out.gaji_bersih = formatRupiah(gajiBersih)
  out.nominal = formatRupiah(gajiBersih)
  out.terbilang = angkaKeTerbilang(gajiBersih)

  if (out.nama) {
    out.nama_pegawai = out.nama
    out.nama_karyawan = out.nama
    out.penerima = out.nama
  }
  if (out.id_karyawan) {
    out.nik = out.id_karyawan
  }

  return out
}

function buildGenericOrKwitansiPlaceholders(rawRow: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}

  for (const [k, v] of Object.entries(rawRow)) {
    const key = normalizeKey(k)
    if (!key) continue
    out[key] = v == null ? '' : String(v).trim()
  }

  const nominalRaw = pickField(rawRow, [
    'nominal',
    'jumlah',
    'nilai',
    'total',
    'jumlah_bayar',
    'nilai_tagihan',
  ])
  const nominalNum = parseNumeric(nominalRaw)
  if (nominalNum > 0) {
    out.nominal = formatRupiah(nominalNum)
    out.nominal_angka = String(nominalNum)
    out.terbilang = angkaKeTerbilang(nominalNum)
  }

  return out
}

function buildSheetAggregatedSummary(
  sheetName: string,
  sheet: XLSX.WorkSheet,
  records: SpreadsheetRowRecord[]
): Record<string, string> {
  const agg: Record<string, string> = {}
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })

  // Deteksi judul/periode/pekerjaan pada baris header atas (umum pada sheet MC, REKAP, Sheet3)
  for (let r = 0; r < Math.min(matrix.length, 10); r++) {
    const row = matrix[r] ?? []
    const nonEmptyCells = row
      .map((c) => String(c ?? '').trim())
      .filter((c) => c.length > 0 && !/^\[merged\]$/i.test(c))
    const uniqueText = Array.from(new Set(nonEmptyCells)).join(' — ')
    if (uniqueText) {
      if (/konsultan|pengawas|rekonstruksi|ruas|jalan|pekerjaan/i.test(uniqueText) && !agg.nama_pekerjaan) {
        agg.nama_pekerjaan = uniqueText
      }
      if (/\d{1,2}\s+[A-Za-z]+\s+\d{4}.*(s\/d|-|sampai)/i.test(uniqueText) && !agg.periode_mc) {
        agg.periode_mc = uniqueText
      }
    }
  }

  // Hitung total nilai numerik jika sheet berbentuk rekap/MC
  let totalKontrak = 0
  let totalBulanIni = 0
  let totalSdBulanIni = 0
  let totalSisa = 0
  let itemIdx = 0

  records.forEach((rec) => {
    const p = rec.placeholders
    const uraian = p.uraian || p.item_pekerjaan || p.nama || p.nama_personil || ''
    const nilaiKontrak = parseNumeric(p.nilai_kontrak || p.kontrak)
    const bulanIni = parseNumeric(p.bulan_ini || p.progres_mc_ini || p.nominal)
    const sdBulanIni = parseNumeric(p.s_d_bulan_ini || p.sd_bulan_ini || p.kumulatif_mc)
    const sisa = parseNumeric(p.sisa_kontrak || p.sisa)

    if (uraian && (nilaiKontrak > 0 || bulanIni > 0 || sdBulanIni > 0)) {
      itemIdx += 1
      agg[`mc_no_${itemIdx}`] = String(itemIdx)
      agg[`mc_uraian_${itemIdx}`] = uraian
      if (nilaiKontrak > 0) agg[`mc_nilai_kontrak_${itemIdx}`] = formatRupiah(nilaiKontrak)
      if (bulanIni > 0) agg[`mc_bulan_ini_${itemIdx}`] = formatRupiah(bulanIni)
      if (sdBulanIni > 0) agg[`mc_sd_bulan_ini_${itemIdx}`] = formatRupiah(sdBulanIni)
      if (sisa > 0) agg[`mc_sisa_kontrak_${itemIdx}`] = formatRupiah(sisa)
    }

    totalKontrak += nilaiKontrak
    totalBulanIni += bulanIni
    totalSdBulanIni += sdBulanIni
    totalSisa += sisa
  })

  if (totalKontrak > 0) {
    agg.mc_total_kontrak = formatRupiah(totalKontrak)
    agg.total_nilai_kontrak = formatRupiah(totalKontrak)
  }
  if (totalBulanIni > 0) {
    agg.mc_total_bulan_ini = formatRupiah(totalBulanIni)
    agg.total_tagihan_bulan_ini = formatRupiah(totalBulanIni)
    agg.nominal = formatRupiah(totalBulanIni)
    agg.terbilang = angkaKeTerbilang(totalBulanIni)
  }
  if (totalSdBulanIni > 0) {
    agg.mc_total_sd_bulan_ini = formatRupiah(totalSdBulanIni)
  }
  if (totalSisa > 0) {
    agg.mc_total_sisa_kontrak = formatRupiah(totalSisa)
  }

  if (/^mc$|^rekap$|^sheet3$/i.test(sheetName)) {
    agg.sheet_mc_aktif = sheetName
  }

  return agg
}

export function extractCompactSheetSnapshots(workbook: XLSX.WorkBook): CompactSheetSnapshot[] {
  const snapshots: CompactSheetSnapshot[] = []
  let totalChars = 0
  const MAX_TOTAL_CHARS = 18000

  for (const sheetName of workbook.SheetNames.slice(0, 10)) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet || !sheet['!ref']) continue
    const range = XLSX.utils.decode_range(sheet['!ref'])
    const maxRow = Math.min(range.e.r, 250)
    const maxCol = Math.min(range.e.c, 26)
    const maxColLetter = XLSX.utils.encode_col(Math.max(0, maxCol))
    const rows: string[] = []
    const rowItems: CompactSheetRowItem[] = []
    let lastNonEmptyRowNum = 1

    for (let r = range.s.r; r <= maxRow; r++) {
      const cells: string[] = []
      for (let c = range.s.c; c <= maxCol; c++) {
        const addr = XLSX.utils.encode_cell({ r, c })
        const cell = sheet[addr] as XLSX.CellObject | undefined
        if (!cell) continue
        const w = String(cell.w ?? '').replace(/\s+/g, ' ').trim()
        const rawV = cell.v == null ? '' : String(cell.v).replace(/\s+/g, ' ').trim()
        if (!w && !rawV) continue
        let token = w || rawV
        if (typeof cell.v === 'number' && Number.isFinite(cell.v) && w && w !== rawV) {
          token = `${rawV} (${w})`
        }
        if (token.length > 90) token = `${token.slice(0, 87)}…`
        cells.push(token)
        if (cells.length >= 12) break
      }
      if (cells.length === 0) continue
      const rowNum = r + 1
      lastNonEmptyRowNum = rowNum
      const previewText = cells.join(' | ')
      rowItems.push({ rowNum, text: previewText })
      const line = `R${rowNum}: ${previewText}`
      if (totalChars + line.length <= MAX_TOTAL_CHARS && rows.length < 75) {
        rows.push(line)
        totalChars += line.length
      }
    }

    if (rowItems.length > 0) {
      snapshots.push({
        name: sheetName,
        rows,
        maxColLetter,
        maxRow: lastNonEmptyRowNum,
        rowItems,
      })
    }
  }

  return snapshots
}

export interface AiSheetMappingCandidate {
  value?: string
  numericValue?: number | null
  source?: string
  confidence?: 'high' | 'medium' | 'low'
  reason?: string
}

export interface AiMappedFieldEntry {
  key: string
  value: string
  previousValue: string
  source: string
  confidence: 'high' | 'medium' | 'low'
  reason: string
}

const AI_MONEY_FIELD_RE =
  /^(?:nilai_|nominal|jumlah_tanpa_ppn|ppn_|biaya_|harga_sewa_|gaji_|tunjangan_|potongan_|total_)/i

export function applyAiInvoiceSheetMappings(params: {
  mappings: Record<string, AiSheetMappingCandidate>
  allowedKeys: string[]
  currentValues: Record<string, string>
  terminPercent?: string
}): {
  nextValues: Record<string, string>
  appliedItems: AiMappedFieldEntry[]
} {
  const allowedSet = new Set(params.allowedKeys.map((k) => String(k || '').trim()).filter(Boolean))
  const nextValues: Record<string, string> = { ...params.currentValues }
  const appliedItems: AiMappedFieldEntry[] = []

  const recordApplied = (
    key: string,
    formattedVal: string,
    cand: AiSheetMappingCandidate,
  ) => {
    const prevVal = nextValues[key] ?? ''
    nextValues[key] = formattedVal
    appliedItems.push({
      key,
      value: formattedVal,
      previousValue: prevVal,
      source: String(cand.source || '').trim() || 'AI Sheet Mapper',
      confidence:
        cand.confidence === 'high' || cand.confidence === 'low' ? cand.confidence : 'medium',
      reason: String(cand.reason || '').trim(),
    })
  }

  // Pertama terapkan non-terbilang dulu agar angka final dipakai menghitung terbilang secara deterministik
  for (const [rawKey, cand] of Object.entries(params.mappings || {})) {
    const key = rawKey.trim()
    if (!key || key.startsWith('%') || /^terbilang/i.test(key)) continue
    if (allowedSet.size > 0 && !allowedSet.has(key)) continue
    if (!cand || typeof cand !== 'object') continue

    const rawText = cand.value == null ? '' : String(cand.value).trim()
    const numFromField =
      typeof cand.numericValue === 'number' && Number.isFinite(cand.numericValue)
        ? cand.numericValue
        : parseNumeric(rawText)

    if (/^persen_(?:termin|realisasi)$/i.test(key)) {
      if (numFromField > 0 && numFromField <= 100) {
        const pct = Number.isInteger(numFromField)
          ? `${numFromField}%`
          : `${String(numFromField).replace('.', ',')}%`
        recordApplied(key, pct, cand)
      } else if (rawText) {
        recordApplied(key, rawText.includes('%') ? rawText : `${rawText}%`, cand)
      }
      continue
    }

    if (AI_MONEY_FIELD_RE.test(key) && numFromField > 0) {
      if (/_angka$/i.test(key)) {
        recordApplied(key, formatAngkaComma(numFromField), cand)
      } else if (/^(?:nilai_pembayaran|nominal_pembayaran)$/i.test(key)) {
        recordApplied(key, formatRupiahComma(numFromField), cand)
      } else {
        recordApplied(key, formatRupiah(numFromField), cand)
      }

      // Sinkronkan terbilang deterministik agar ejaan Rupiah selalu 100% akurat
      if (/^(?:nilai_total_ppn|nominal|nominal_pembayaran|nilai_pembayaran)$/i.test(key)) {
        const cleanTerbilang = angkaKeTerbilang(numFromField)
        nextValues.terbilang_total = cleanTerbilang
        nextValues.terbilang = cleanTerbilang
        nextValues.nominal = nextValues.nominal || formatRupiah(numFromField)
      } else if (key === 'harga_sewa_motor') {
        nextValues.terbilang_sewa_motor = angkaKeTerbilang(numFromField)
      } else if (key === 'harga_sewa_kantor') {
        nextValues.terbilang_sewa_kantor = angkaKeTerbilang(numFromField)
      } else if (key === 'harga_sewa_laptop') {
        nextValues.terbilang_sewa_laptop = angkaKeTerbilang(numFromField)
      }
      continue
    }

    if (rawText) {
      recordApplied(key, rawText, cand)
    }
  }

  return { nextValues, appliedItems }
}

export function parseInvoiceExcelBuffer(
  buf: ArrayBuffer | Uint8Array,
  fileName = 'Google_Sheets.xlsx'
): ParsedInvoiceWorkbook {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const workbook = XLSX.read(bytes, { type: 'array' })
  const rowsBySheet: Record<string, SpreadsheetRowRecord[]> = {}
  const aggregatedBySheet: Record<string, Record<string, string>> = {}

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue

    const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
    })

    const records: SpreadsheetRowRecord[] = []

    jsonRows.forEach((rawRow, idx) => {
      const namaVal = String(pickField(rawRow, ['Nama', 'nama_personil', 'uraian']) ?? '').trim()
      const gajiVal = String(pickField(rawRow, ['Gaji Pokok', 'gaji_pokok']) ?? '').trim()
      if (gajiVal.toLowerCase().includes('tidak ditemukan')) return

      const hasAnyValue = Object.values(rawRow).some((v) => String(v ?? '').trim().length > 0)
      if (!hasAnyValue) return

      const isGajiSheet = /input\s*gaji|master\s*pegawai/i.test(sheetName)
      if (
        isGajiSheet &&
        !namaVal &&
        !String(pickField(rawRow, ['ID Karyawan', 'id_karyawan']) ?? '').trim()
      ) {
        return
      }

      const mapped = isGajiSheet
        ? buildInputGajiPlaceholders(rawRow)
        : buildGenericOrKwitansiPlaceholders(rawRow)

      const rowLabel =
        mapped.nama ||
        mapped.uraian ||
        mapped.item_pekerjaan ||
        mapped.no_kwitansi ||
        mapped.id_karyawan ||
        `Baris #${idx + 1}`

      records.push({
        rowIndex: idx + 1,
        label: `${records.length + 1}. ${rowLabel}${mapped.periode ? ` (${mapped.periode})` : ''}`,
        placeholders: mapped,
      })
    })

    rowsBySheet[sheetName] = records
    aggregatedBySheet[sheetName] = buildSheetAggregatedSummary(sheetName, sheet, records)
  }

  const workbookSummary = extractInvoiceWorkbookPlaceholders(workbook)
  const sheetSnapshots = extractCompactSheetSnapshots(workbook)

  return {
    fileName,
    sheetNames: workbook.SheetNames,
    rowsBySheet,
    aggregatedBySheet,
    workbookSummary,
    sheetSnapshots,
  }
}

export async function parseInvoiceExcelFile(file: File): Promise<ParsedInvoiceWorkbook> {
  const buf = await file.arrayBuffer()
  return parseInvoiceExcelBuffer(buf, file.name)
}