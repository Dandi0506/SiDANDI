import * as XLSX from 'xlsx'

export interface SpreadsheetRowRecord {
  rowIndex: number
  label: string
  placeholders: Record<string, string>
}

export interface ParsedInvoiceWorkbook {
  fileName: string
  sheetNames: string[]
  rowsBySheet: Record<string, SpreadsheetRowRecord[]>
  aggregatedBySheet: Record<string, Record<string, string>>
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

export async function parseInvoiceExcelFile(file: File): Promise<ParsedInvoiceWorkbook> {
  const buf = await file.arrayBuffer()
  const workbook = XLSX.read(buf, { type: 'array' })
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

  return {
    fileName: file.name,
    sheetNames: workbook.SheetNames,
    rowsBySheet,
    aggregatedBySheet,
  }
}