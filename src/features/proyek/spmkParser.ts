// Parser Smart Local-First + Gemini Vision AI untuk dokumen SPMK/Kontrak proyek
// serta kalkulator progres waktu kontrak otomatis (real-time tanpa input manual).
import * as pdfjsLib from 'pdfjs-dist'
import type { ProjectDeliverable, ProjectSpmkMetadata, ProjectStatus } from '../../types'
import { isLowQualityPdfText } from '../pegawai/pegawaiParsers.ts'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env?.BASE_URL ?? '/'}pdf.worker.min.mjs`

const ID_MONTHS: Record<string, number> = {
  januari: 1,
  jan: 1,
  februari: 2,
  feb: 2,
  pebruari: 2,
  maret: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  jun: 6,
  juli: 7,
  jul: 7,
  agustus: 8,
  agt: 8,
  agu: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  nopember: 11,
  desember: 12,
  des: 12,
  dec: 12,
}

const ID_MONTH_NAMES = [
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

export interface ExtractedSpmkProject extends ProjectSpmkMetadata {
  nama?: string
  startDate?: string
  endDate?: string
  periode?: string
  suggestedStatus?: ProjectStatus
  suggestedTimezone?: string
}

export interface SpmkExtractionResult {
  extracted: ExtractedSpmkProject
  engine: 'local-text' | 'gemini-vision' | 'local-fallback'
  model?: string
  fallbackReason?: string
}

export interface ContractScheduleProgress {
  percent: number
  elapsedDays: number
  totalDays: number
  remainingDays: number
  phase: 'persiapan' | 'berjalan' | 'selesai' | 'lewat' | 'tanpa_jadwal'
  label: string
}

function cleanInline(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseIndonesianDateToYmd(raw: string): string {
  const s = cleanInline(raw).replace(/[.,;]+$/, '')
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s

  const dmyText = s.match(/\b(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\b/)
  if (dmyText) {
    const day = Number(dmyText[1])
    const month = ID_MONTHS[dmyText[2].toLowerCase()]
    const year = Number(dmyText[3])
    if (month && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }

  const dmyNum = s.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/)
  if (dmyNum) {
    const day = Number(dmyNum[1])
    const month = Number(dmyNum[2])
    const year = Number(dmyNum[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  return ''
}

export function formatYmdToIndonesian(ymd: string): string {
  const m = String(ymd || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return ''
  const year = Number(m[1])
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  if (monthIdx < 0 || monthIdx > 11) return ymd
  return `${day} ${ID_MONTH_NAMES[monthIdx]} ${year}`
}

export function formatIndonesianPeriod(startDate?: string | null, endDate?: string | null): string {
  const s = startDate ? formatYmdToIndonesian(startDate) : ''
  const e = endDate ? formatYmdToIndonesian(endDate) : ''
  if (s && e) return `${s} – ${e}`
  return s || e || ''
}

export function inferTimezoneFromLocation(lokasi: string): string {
  const upper = lokasi.toUpperCase()
  if (/(PAPUA|MALUKU)/.test(upper)) return 'Asia/Jayapura'
  if (/(SULAWESI|BALI|NUSA TENGGARA|KALIMANTAN TIMUR|KALIMANTAN SELATAN|KALIMANTAN UTARA|BALIKPAPAN|SAMARINDA|MAKASSAR|BANJARMASIN|DENPASAR)/.test(upper)) {
    return 'Asia/Makassar'
  }
  return 'Asia/Jakarta'
}

export function computeContractScheduleProgress(
  startDate?: string | null,
  endDate?: string | null,
  status?: ProjectStatus,
  todayYmd?: string
): ContractScheduleProgress {
  const parseUtc = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }

  const nowStr =
    todayYmd && /^\d{4}-\d{2}-\d{2}$/.test(todayYmd)
      ? todayYmd
      : new Date().toISOString().slice(0, 10)

  if (!startDate || !endDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return {
      percent: status === 'Selesai' ? 100 : 0,
      elapsedDays: 0,
      totalDays: 0,
      remainingDays: 0,
      phase: status === 'Selesai' ? 'selesai' : 'tanpa_jadwal',
      label: status === 'Selesai' ? 'Selesai' : 'Jadwal belum diatur',
    }
  }

  const startMs = parseUtc(startDate)
  const endMs = parseUtc(endDate)
  const nowMs = parseUtc(nowStr)
  const dayMs = 86400000
  const totalDays = Math.max(1, Math.round((endMs - startMs) / dayMs) + 1)

  if (status === 'Selesai') {
    return {
      percent: 100,
      elapsedDays: totalDays,
      totalDays,
      remainingDays: 0,
      phase: 'selesai',
      label: `Selesai (${totalDays} hari)`,
    }
  }

  if (nowMs < startMs) {
    const daysUntil = Math.max(1, Math.round((startMs - nowMs) / dayMs))
    return {
      percent: 0,
      elapsedDays: 0,
      totalDays,
      remainingDays: totalDays,
      phase: 'persiapan',
      label: `Mulai dalam ${daysUntil} hari`,
    }
  }

  if (nowMs > endMs) {
    const overdueDays = Math.max(1, Math.round((nowMs - endMs) / dayMs))
    return {
      percent: 100,
      elapsedDays: totalDays,
      totalDays,
      remainingDays: -overdueDays,
      phase: 'lewat',
      label: `Lewat tenggat ${overdueDays} hari`,
    }
  }

  const elapsedDays = Math.min(totalDays, Math.max(1, Math.round((nowMs - startMs) / dayMs) + 1))
  const remainingDays = Math.max(0, totalDays - elapsedDays)
  const percent = Math.min(100, Math.max(0, Math.round((elapsedDays / totalDays) * 100)))
  return {
    percent,
    elapsedDays,
    totalDays,
    remainingDays,
    phase: 'berjalan',
    label: `Hari ke-${elapsedDays}/${totalDays} · Sisa ${remainingDays} hari`,
  }
}

export function parseSpmkTextToProject(rawText: string): ExtractedSpmkProject {
  const text = String(rawText || '')
  const out: ExtractedSpmkProject = {}

  const spmkNo = text.match(
    /SURAT\s+PERINTAH\s+MULAI\s+KERJA\s*(?:\(SPMK\))?[\s\S]{0,80}?Nomor\s*[:-]?\s*([A-Z0-9./-]{4,})/i
  )
  if (spmkNo) out.nomorSpmk = cleanInline(spmkNo[1]).replace(/[.,;]+$/, '')

  const macam = text.match(
    /(?:1\.\s*)?Macam\s+pekerjaan\s*[:-]?\s*([\s\S]{5,260}?)(?=\s*(?:2\.\s*Tanggal|Tanggal\s+mulai|Syarat-syarat|\n\s*2\.))/i
  )
  const paketHeader = text.match(
    /Paket\s+Pekerjaan(?:\s+Jasa\s+Konsultansi(?:\s+Konstruksi)?)?\s*[:-]?\s*([\s\S]{5,240}?)(?=\s*(?:Yang\s+bertanda\s+tangan|Nomor\s*:))/i
  )
  const rawNama = macam?.[1] || paketHeader?.[1] || ''
  if (rawNama) out.nama = cleanInline(rawNama).replace(/[.;]+$/, '')

  const kontrakMatch = text.match(
    /Surat\s+Perjanjian(?:\s+Pekerjaan)?[\s\S]{0,220}?nomor\s*[:-]?\s*([A-Z0-9./-]{4,})\s+tanggal\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{4})/i
  )
  if (kontrakMatch) {
    out.nomorKontrak = cleanInline(kontrakMatch[1]).replace(/[.,;]+$/, '')
    const tglK = parseIndonesianDateToYmd(kontrakMatch[2])
    if (tglK) out.tanggalKontrak = tglK
  }

  const instansi = text.match(/\b((?:DINAS|BADAN|KEMENTERIAN|BALAI|SATUAN\s+KERJA)\s+[A-ZÀ-Ža-zà-ž\s.&/-]{4,140}?)(?=\s*(?:ALAMAT\s*:|JALAN\b|JL\.|\n))/i)
  const pemkab = text.match(/\b(PEMERINTAH\s+(?:KABUPATEN|KOTA|PROVINSI)\s+[A-ZÀ-Ža-zà-ž\s.-]{3,80}?)(?=\s*(?:DINAS|BADAN|ALAMAT|\n))/i)
  if (instansi) {
    const d = cleanInline(instansi[1])
    const p = pemkab ? cleanInline(pemkab[1]).replace(/^PEMERINTAH\s+/i, '') : ''
    out.penggunaJasa = p && !d.toUpperCase().includes(p.toUpperCase()) ? `${d} ${p}` : d
  }

  if (pemkab) {
    const kab = cleanInline(pemkab[1]).replace(/^PEMERINTAH\s+/i, '')
    const provMatch = text.match(/\b(KALIMANTAN\s+\w+|JAWA\s+\w+|SUMATERA\s+\w+|SULAWESI\s+\w+|PAPUA\s*\w*|BALI|BANTEN|DKI\s+JAKARTA|DI\s+YOGYAKARTA|LAMPUNG|RIAU|JAMBI|BENGKULU|ACEH|MALUKU\s*\w*|NUSA\s+TENGGARA\s+\w+)\b/i)
    out.lokasi = provMatch ? `${kab}, ${cleanInline(provMatch[1])}` : kab
  }

  const ppkBlock = text.match(/Yang\s+bertanda\s+tangan\s+di\s+bawah\s+ini[\s\S]{0,500}?Pejabat\s+Penandatangan\s+Kontrak/i)
  if (ppkBlock) {
    const b = ppkBlock[0]
    const namaPpk = b.match(/Nama\s*[:-]?\s*([^\n]+?)(?=\s+Jabatan|\n)/i)
    if (namaPpk) out.ppkNama = cleanInline(namaPpk[1]).replace(/[.;]+$/, '')
    const jabPpk = b.match(/Jabatan\s*[:-]?\s*([\s\S]{4,220}?)(?=\s+Alamat\s*:)/i)
    if (jabPpk) out.ppkJabatan = cleanInline(jabPpk[1]).replace(/[.;]+$/, '')
    const almtPpk = b.match(/Alamat\s*[:-]?\s*([\s\S]{5,240}?)(?=\s+Selanjutnya\s+disebut)/i)
    if (almtPpk) out.alamatInstansi = cleanInline(almtPpk[1]).replace(/[.;]+$/, '')
  }

  const nipMatch = text.match(/NIP\.?\s*[:-]?\s*([0-9\s]{15,24})/i)
  if (nipMatch) out.ppkNip = nipMatch[1].replace(/\s+/g, '')

  const penyediaBlock = text.match(/bersama\s+ini\s+memerintahkan[\s\S]{0,500}?Penyedia\s+Jasa/i)
  if (penyediaBlock) {
    const b = penyediaBlock[0]
    const dir = b.match(/Nama\s*[:-]?\s*([^\n]+?)(?=\s+Jabatan|\n)/i)
    if (dir) out.direkturPenyedia = cleanInline(dir[1]).replace(/[.;]+$/, '')
    const pt = b.match(/\b((?:PT|CV)\.?\s+[A-ZÀ-Ža-zà-ž\s.-]{3,100}?)(?=\s+Alamat|\n|$)/i)
    if (pt) out.penyediaJasa = cleanInline(pt[1]).replace(/[.;]+$/, '')
  }

  const tglMulai = text.match(
    /Tanggal\s+mulai\s+kerja\s*[:-]?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{4})/i
  )
  if (tglMulai) {
    const ymd = parseIndonesianDateToYmd(tglMulai[1])
    if (ymd) out.startDate = ymd
  }

  const waktuBlock = text.match(
    /Waktu\s+penyelesaian\s*[:-]?\s*([\s\S]{5,240}?)(?=\s*(?:5\.\s*Hasil|Hasil\s+Pekerjaan|Sanksi|\n\s*5\.))/i
  )
  if (waktuBlock) {
    const wb = waktuBlock[1]
    const dur = wb.match(/(\d{1,4})\s*(?:\([^)]+\)\s*)?Hari\s+Kalender/i)
    if (dur) out.durasiHari = Number(dur[1])
    const tglSelesai = wb.match(
      /(?:selesai\s+pada(?:\s+tanggal)?|sampai\s+dengan)\s*[:-]?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{4})/i
    )
    if (tglSelesai) {
      const ymd = parseIndonesianDateToYmd(tglSelesai[1])
      if (ymd) out.endDate = ymd
    }
  }

  const hasilBlock = text.match(
    /Hasil\s+Pekerjaan\s*[:-]?\s*([\s\S]{10,700}?)(?=\s*(?:6\.\s*Sanksi|\bSanksi\s*:|Untuk\s+dan\s+atas\s+nama|$))/i
  )
  if (hasilBlock) {
    const hb = hasilBlock[1]
    const itemMatches = Array.from(hb.matchAll(/(?:^|\s)[a-z]\)\s*([^\n]+?)(?=(?:\s+[a-z]\)\s*|$))/gi))
    const deliverables: ProjectDeliverable[] = itemMatches
      .map((m) => cleanInline(m[1]).replace(/[.;]+$/, ''))
      .filter((s) => s.length >= 3)
      .slice(0, 20)
      .map((label) => ({ label, done: false }))
    if (deliverables.length > 0) out.deliverables = deliverables
  }

  if (out.startDate || out.endDate) {
    out.periode = formatIndonesianPeriod(out.startDate, out.endDate)
  }
  if (out.lokasi) {
    out.suggestedTimezone = inferTimezoneFromLocation(out.lokasi)
  }
  if (out.endDate) {
    const todayYmd = new Date().toISOString().slice(0, 10)
    out.suggestedStatus = out.endDate < todayYmd ? 'Selesai' : 'Berjalan'
  }

  return out
}

function countCoreSpmkFields(e: ExtractedSpmkProject): number {
  let score = 0
  if (e.nama) score += 1
  if (e.nomorSpmk || e.nomorKontrak) score += 1
  if (e.penggunaJasa) score += 1
  if (e.startDate) score += 1
  if (e.endDate) score += 1
  return score
}

export async function extractSpmkPdfSmart(
  file: File,
  options: {
    apiBaseUrl?: string
    sessionToken?: string
    activeCompanyId?: string
    onStage?: (stage: string) => void
  } = {}
): Promise<SpmkExtractionResult> {
  const { apiBaseUrl, sessionToken, activeCompanyId, onStage } = options

  // Lapis 1 (Smart Local-First): Cek teks PDF digital bawaan (< 0.2 detik, 0 kuota AI)
  onStage?.('Membaca teks dokumen SPMK secara lokal…')
  let localExtracted: ExtractedSpmkProject = {}
  let isCleanDigitalText = false
  try {
    const buffer = await file.arrayBuffer()
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise
    const pages: string[] = []
    for (let i = 1; i <= Math.min(pdf.numPages, 6); i++) {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      const line = content.items
        .map((it: unknown) =>
          typeof it === 'object' && it !== null && 'str' in it ? String((it as { str?: unknown }).str ?? '') : ''
        )
        .join(' ')
        .trim()
      pages.push(line)
    }
    const fullText = pages.join('\n')
    if (!isLowQualityPdfText(fullText)) {
      isCleanDigitalText = true
      localExtracted = parseSpmkTextToProject(fullText)
    }
  } catch {
    // Lanjut ke Vision AI jika pdfjs gagal membaca teks
  }

  if (isCleanDigitalText && countCoreSpmkFields(localExtracted) >= 4) {
    return {
      extracted: localExtracted,
      engine: 'local-text',
    }
  }

  // Lapis 2: Gemini Vision AI (untuk SPMK hasil scan / teks kurang lengkap)
  let fallbackReason = 'Vision AI tidak aktif'
  if (apiBaseUrl && sessionToken && file.size > 0 && file.size <= 15 * 1024 * 1024) {
    try {
      onStage?.('Memindai dokumen SPMK dengan Gemini Vision AI…')
      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        Authorization: `Bearer ${sessionToken}`,
      }
      if (activeCompanyId) headers['X-Company-Id'] = activeCompanyId

      const res = await fetch(`${apiBaseUrl}/api/projects/extract-spmk`, {
        method: 'POST',
        headers,
        body: file,
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok && data?.extracted && typeof data.extracted === 'object') {
        const aiExt = data.extracted as ExtractedSpmkProject
        const merged: ExtractedSpmkProject = {
          ...localExtracted,
          ...aiExt,
        }
        if (merged.startDate || merged.endDate) {
          merged.periode = formatIndonesianPeriod(merged.startDate, merged.endDate)
        }
        if (merged.lokasi) {
          merged.suggestedTimezone = inferTimezoneFromLocation(merged.lokasi)
        }
        if (merged.endDate) {
          const todayYmd = new Date().toISOString().slice(0, 10)
          merged.suggestedStatus = merged.endDate < todayYmd ? 'Selesai' : 'Berjalan'
        }
        return {
          extracted: merged,
          engine: 'gemini-vision',
          model: typeof data.model === 'string' ? data.model : undefined,
        }
      }
      fallbackReason =
        typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : `Vision AI HTTP ${res.status}`
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : 'Vision AI tidak tersedia'
    }
  }

  return {
    extracted: localExtracted,
    engine: 'local-fallback',
    fallbackReason: fallbackReason || undefined,
  }
}
