import type {
  AiSheetMappingCandidate,
  CompactSheetSnapshot,
} from '../../invoiceSpreadsheetParser.ts'
import { formatInvoiceFieldLabel } from '../../invoiceSpreadsheetParser.ts'

export interface AiInvoiceTargetField {
  key: string
  label: string
  hint: string
}

export const STANDARD_INVOICE_TARGET_FIELDS: readonly AiInvoiceTargetField[] = [
  { key: 'nama_proyek', label: 'Nama Proyek / Paket', hint: 'Nama pekerjaan atau proyek konsultansi/konstruksi' },
  { key: 'pengguna_jasa', label: 'Pengguna Jasa / Dinas', hint: 'Instansi atau dinas pemberi kerja' },
  { key: 'lokasi_proyek', label: 'Lokasi / Pemda', hint: 'Kabupaten/kota/provinsi proyek' },
  { key: 'alamat_instansi', label: 'Alamat Instansi', hint: 'Alamat pengguna jasa/dinas' },
  { key: 'periode', label: 'Periode Pelaksanaan', hint: 'Rentang tanggal pekerjaan / bulan MC' },
  { key: 'durasi_bulan', label: 'Durasi (Bulan)', hint: 'Lama pelaksanaan dalam bulan, mis. 2 bulan' },
  { key: 'nomor_spk', label: 'Nomor SPK / Kontrak', hint: 'Nomor surat perjanjian / kontrak kerja' },
  { key: 'tanggal_spk', label: 'Tanggal SPK / Kontrak', hint: 'Tanggal tanda tangan SPK/kontrak' },
  { key: 'nomor_spmk', label: 'Nomor SPMK', hint: 'Nomor surat perintah mulai kerja' },
  { key: 'tanggal_spmk', label: 'Tanggal SPMK', hint: 'Tanggal mulai kerja' },
  { key: 'biaya_personil', label: 'Biaya Langsung Personil', hint: 'Total biaya personil sebelum PPN (angka rupiah)' },
  { key: 'biaya_non_personil', label: 'Biaya Langsung Non Personil', hint: 'Total biaya non personil sebelum PPN (angka rupiah)' },
  { key: 'jumlah_tanpa_ppn', label: 'Jumlah Sebelum PPN', hint: 'Subtotal sebelum pajak PPN 11% (angka rupiah)' },
  { key: 'ppn_11', label: 'Nilai PPN 11%', hint: 'Nominal pajak PPN 11% (angka rupiah)' },
  { key: 'nilai_total_ppn', label: 'Total Pekerjaan Termasuk PPN', hint: 'Grand total nilai kontrak/MC termasuk PPN 11%' },
  { key: 'persen_termin', label: 'Persen Termin (%)', hint: 'Persentase prestasi / termin pembayaran, mis. 100' },
  { key: 'nominal_pembayaran', label: 'Nominal Tagihan Pembayaran', hint: 'Nominal tagihan pembayaran termin saat ini (termasuk PPN jika 100%)' },
  { key: 'nilai_pembayaran', label: 'Nilai Pembayaran', hint: 'Sama dengan nominal tagihan pembayaran' },
  { key: 'persen_realisasi', label: 'Persen Realisasi PHO', hint: 'Persentase kemajuan fisik untuk PHO, mis. 100%' },
  { key: 'harga_sewa_motor', label: 'Biaya Sewa Motor / Kendaraan R2', hint: 'Total biaya sewa motor/kendaraan roda 2' },
  { key: 'harga_sewa_kantor', label: 'Biaya Sewa Kantor', hint: 'Total biaya sewa kantor proyek' },
  { key: 'harga_sewa_laptop', label: 'Biaya Sewa Laptop / Komputer', hint: 'Total biaya sewa laptop/perangkat' },
  { key: 'nama_bank', label: 'Nama Bank', hint: 'Nama bank tujuan pembayaran' },
  { key: 'atas_nama_rekening', label: 'Atas Nama Rekening', hint: 'Nama pemilik rekening bank perusahaan' },
  { key: 'no_rekening', label: 'Nomor Rekening', hint: 'Nomor rekening bank' },
  { key: 'ppk_nama', label: 'Nama PPK', hint: 'Nama Pejabat Pembuat Komitmen' },
  { key: 'ppk_nip', label: 'NIP PPK', hint: 'Nomor Induk Pegawai PPK' },
  { key: 'ppk_jabatan', label: 'Jabatan PPK', hint: 'Jabatan PPK tujuan surat' },
]

export function buildInvoiceTargetFieldCatalog(templateKeys: string[]): AiInvoiceTargetField[] {
  const byKey = new Map<string, AiInvoiceTargetField>()
  for (const item of STANDARD_INVOICE_TARGET_FIELDS) {
    byKey.set(item.key, item)
  }
  for (const rawKey of templateKeys) {
    const key = String(rawKey || '').trim()
    if (!key || key.startsWith('%') || /^terbilang/i.test(key)) continue
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        label: formatInvoiceFieldLabel(key),
        hint: `Placeholder khusus dari template surat: {${key}}`,
      })
    }
  }
  return Array.from(byKey.values())
}

export interface AiSheetMapResponse {
  ok: boolean
  configured?: boolean
  provider?: string
  modelUsed?: string
  latencyMs?: number
  mappings: Record<string, AiSheetMappingCandidate>
  warnings: string[]
  error?: string
}

export async function requestAiSheetMapping(params: {
  apiBaseUrl: string
  authToken?: string
  activeCompanyId?: string
  sheets: CompactSheetSnapshot[]
  targetFields: AiInvoiceTargetField[]
  heuristicValues: Record<string, string>
  letterContext?: {
    activeSubPage?: string
    sewaPreset?: string
    terminPercent?: string
    templateName?: string
  }
}): Promise<AiSheetMapResponse> {
  const base = params.apiBaseUrl.replace(/\/+$/, '')
  const res = await fetch(`${base}/api/ai/map-invoice-sheet`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(base.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(params.authToken ? { Authorization: `Bearer ${params.authToken}` } : {}),
      ...(params.activeCompanyId ? { 'X-Company-Id': params.activeCompanyId } : {}),
    },
    body: JSON.stringify({
      sheets: params.sheets,
      targetFields: params.targetFields,
      heuristicValues: params.heuristicValues,
      letterContext: params.letterContext ?? {},
    }),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<AiSheetMapResponse>
  if (!res.ok) {
    return {
      ok: false,
      configured: data?.configured,
      mappings: {},
      warnings: [],
      error: data?.error || `Pemetaan AI gagal (HTTP ${res.status}).`,
    }
  }
  return {
    ok: true,
    provider: data?.provider,
    modelUsed: data?.modelUsed,
    latencyMs: data?.latencyMs,
    mappings: (data?.mappings as Record<string, AiSheetMappingCandidate>) || {},
    warnings: Array.isArray(data?.warnings) ? data.warnings.map(String) : [],
  }
}
