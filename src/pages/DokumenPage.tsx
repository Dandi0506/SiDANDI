// Halaman Generate Dokumen: 1. Load Dokumen, 2. Input Placeholder, 3. Preview, Print & Download + Snapshot Riwayat.
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import PizZip from 'pizzip'
import { renderAsync } from 'docx-preview'
import type { Employee, Project } from '../types'
import { templates } from '../templates'
import type { TemplateName } from '../templates'
import type { AuthSession } from '../components/LoginPage'
import type { AiDocumentCommand } from '../App'
import {
  buildData,
  extractFolderPlaceholders,
  renderDocx,
  createZipFromBlobs,
  downloadBlob,
  clearTemplateCache,
} from '../docx'
import { extractSkkFromLoadedFolder } from '../skkExtractor'
import { buildCumulativeSkkReference, type SkkCumulativeResult } from '../skkCumulativeMapper'
import {
  parseInvoiceExcelFile,
  type ParsedInvoiceWorkbook,
} from '../invoiceSpreadsheetParser'

export type SnapshotTriggerType =
  | 'manual'
  | 'pdf'
  | 'docx'
  | 'zip'
  | 'print'
  | 'referensi'
  | 'batch-excel'

export interface DocumentSnapshotItem {
  id: string
  createdAt: string
  actor: string
  role: string
  trigger: SnapshotTriggerType
  jenis: string
  folder: string
  fileName: string
  fileUrl: string
  isReferensi: boolean
  projectIndex: number
  projectName: string
  filledFieldsCount: number
  customValues: Record<string, string>
}

interface Props {
  active: boolean
  projects?: Project[]
  employees?: Employee[]
  projectIndex?: number
  onProjectChange?: (index: number) => void
  session?: AuthSession | null
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
  aiCommand?: AiDocumentCommand | null
}

interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

type TemplateTree = Record<string, Record<string, TemplateFileItem[]>>

const STORAGE_API_KEY = 'sidandi_custom_api_base'
const STORAGE_FORM_VALUES_KEY = 'sidandi_dokumen_custom_values'
const STORAGE_SCOPED_DRAFTS_KEY = 'sidandi_dokumen_scoped_drafts_v2'
const STORAGE_SKK_SUMMARY_KEY = 'sidandi_dokumen_skk_summary_v2'
const STORAGE_DOC_SNAPSHOTS_KEY = 'sidandi_dokumen_snapshots_v1'
const MAX_DOC_SNAPSHOTS = 40
const PREVIEW_DEBOUNCE_MS = 600
const DEFAULT_LOCAL_API = 'http://localhost:3001'
const PDFJS_CDN_SCRIPT = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'
const PDFJS_CDN_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
const SCROLL_PAGE_THRESHOLD = 2
const MAX_INITIAL_PREVIEW_PAGES = 6

const BUNDLED_TEMPLATE_URLS = import.meta.glob('/public/templates/**/*.docx', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

interface PdfJsViewport {
  width: number
  height: number
}

interface PdfJsPage {
  getViewport: (params: { scale: number }) => PdfJsViewport
  render: (params: {
    canvasContext: CanvasRenderingContext2D
    viewport: PdfJsViewport
  }) => { promise: Promise<void> }
}

interface PdfJsDocument {
  numPages: number
  getPage: (pageNumber: number) => Promise<PdfJsPage>
}

interface PdfJsLib {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument: (params: { data: ArrayBuffer }) => { promise: Promise<PdfJsDocument> }
}

let pdfJsLoaderPromise: Promise<PdfJsLib | null> | null = null

function loadPdfJsFromCdn(): Promise<PdfJsLib | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  const existing = (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib
  if (existing) {
    existing.GlobalWorkerOptions.workerSrc = PDFJS_CDN_WORKER
    return Promise.resolve(existing)
  }
  if (pdfJsLoaderPromise) return pdfJsLoaderPromise

  pdfJsLoaderPromise = new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = PDFJS_CDN_SCRIPT
    script.async = true
    script.onload = () => {
      const lib = (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib
      if (lib) {
        lib.GlobalWorkerOptions.workerSrc = PDFJS_CDN_WORKER
        resolve(lib)
      } else {
        pdfJsLoaderPromise = null
        resolve(null)
      }
    }
    script.onerror = () => {
      pdfJsLoaderPromise = null
      resolve(null)
    }
    document.head.appendChild(script)
  })

  return pdfJsLoaderPromise
}

function getInitialApiBase(): string {
  try {
    const urlParams = new URLSearchParams(window.location.search)
    const paramApi = urlParams.get('api')?.trim()
    if (paramApi) {
      const cleaned = paramApi.replace(/\/+$/, '')
      localStorage.setItem(STORAGE_API_KEY, cleaned)
      return cleaned
    }

    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }

  const isLocalHost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  return isLocalHost ? DEFAULT_LOCAL_API : ''
}

function getInitialCustomValues(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_FORM_VALUES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function getInitialScopedDrafts(): Record<string, Record<string, string>> {
  try {
    const raw = localStorage.getItem(STORAGE_SCOPED_DRAFTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function getInitialSkkSummary(): SkkCumulativeResult | null {
  try {
    const raw = localStorage.getItem(STORAGE_SKK_SUMMARY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
      ? (parsed as SkkCumulativeResult)
      : null
  } catch {
    return null
  }
}

function getInitialDocSnapshots(): DocumentSnapshotItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_DOC_SNAPSHOTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as DocumentSnapshotItem[]) : []
  } catch {
    return []
  }
}

function persistSnapshotsSafely(list: DocumentSnapshotItem[]): number {
  let count = Math.min(list.length, MAX_DOC_SNAPSHOTS)
  while (count > 0) {
    try {
      localStorage.setItem(STORAGE_DOC_SNAPSHOTS_KEY, JSON.stringify(list.slice(0, count)))
      return count
    } catch {
      count = Math.floor(count / 2)
    }
  }
  try {
    localStorage.removeItem(STORAGE_DOC_SNAPSHOTS_KEY)
  } catch {
    // Abaikan
  }
  return 0
}

function generateSnapshotId(): string {
  let rand = ''
  try {
    rand = crypto.randomUUID().replace(/-/g, '').slice(0, 5)
  } catch {
    rand = Math.random().toString(36).slice(2, 7)
  }
  return `SNAP-${Date.now().toString(36).toUpperCase()}-${rand.toUpperCase()}`
}

function formatSnapshotTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const TRIGGER_LABELS: Record<SnapshotTriggerType, string> = {
  manual: 'Simpan Snapshot',
  pdf: 'Simpan PDF',
  docx: 'Unduh .docx',
  zip: 'Unduh ZIP',
  print: 'Cetak / Print',
  referensi: 'Buat Referensi',
  'batch-excel': 'Batch Excel ZIP',
}

function buildApiHeaders(
  baseUrl: string,
  extra?: Record<string, string>,
  token?: string
): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  if (baseUrl.includes('ngrok')) {
    headers['ngrok-skip-browser-warning'] = 'true'
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  return headers
}

function formatPlaceholderLabel(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function normalizePlaceholderKey(key: string): string {
  return key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

function resolveAiPlaceholdersToDocumentKeys(
  rawIncoming: Record<string, string>,
  availableDocKeys: string[]
): Record<string, string> {
  const resolved: Record<string, string> = {}
  const normalizedMap = new Map<string, string[]>()

  for (const docKey of availableDocKeys) {
    const norm = normalizePlaceholderKey(docKey)
    const list = normalizedMap.get(norm) ?? []
    list.push(docKey)
    normalizedMap.set(norm, list)
  }

  const aliasGroups: Record<string, string[]> = {
    nama: [
      'nama',
      'nama_lengkap',
      'nama_tenaga_ahli',
      'nama_tenaga_ahli_pendamping',
      'nama_ahli',
      'nama_personil',
      'nama_personil_lapangan',
      'nama_penandatangan',
      'nama_pembuat_pernyataan',
      'nama_pegawai',
      // 'nama_direktur' & 'nama_pj' sengaja tidak ikut: itu pejabat perusahaan, bukan tenaga ahli
    ],
    jabatan: [
      'jabatan',
      'jabatan_tenaga_ahli',
      'posisi_yang_diusulkan',
      'posisi_penugasan',
      'jabatan_penandatangan',
      'posisi',
      'tenaga_ahli',
    ],
    perusahaan: [
      'nama_perusahaan',
      'nama_perusahaan_skk',
      'nama_perusahaan_proyek',
      'perusahaan',
      'instansi',
    ],
    nomor: [
      'nomor',
      'nomor_referensi',
      'no_referensi',
      'nomor_surat',
      'no_surat',
      'no_kwitansi',
    ],
    tanggal: [
      'tanggal',
      'tanggal_referensi',
      'tanggal_surat',
      'tempat_tanggal_pernyataan',
    ],
  }

  for (const [rawKey, rawVal] of Object.entries(rawIncoming)) {
    if (!rawKey.trim() || typeof rawVal !== 'string') continue
    const val = rawVal.trim()
    if (!val || /^\[.*\]$/.test(val) || /^\{.*\}$/.test(val)) continue

    const normIn = normalizePlaceholderKey(rawKey)
    if (!normIn || normIn === 'sumber_skk' || normIn === 'folder_skk' || normIn === 'skk') {
      continue
    }

    // 1. Cocokkan langsung (exact / case-insensitive) dengan key di dokumen
    const exactMatches = normalizedMap.get(normIn)
    if (exactMatches && exactMatches.length > 0) {
      for (const targetKey of exactMatches) {
        resolved[targetKey] = val
      }
      continue
    }

    // 2. Cocokkan via kelompok sinonim umum (nama, jabatan, perusahaan, nomor, tanggal)
    let matchedViaAlias = false
    for (const [canonical, aliases] of Object.entries(aliasGroups)) {
      if (normIn === canonical || aliases.includes(normIn)) {
        for (const alias of aliases) {
          const targets = normalizedMap.get(alias)
          if (targets && targets.length > 0) {
            for (const targetKey of targets) {
              resolved[targetKey] = val
            }
            matchedViaAlias = true
          }
        }
      }
    }
    if (matchedViaAlias) continue

    // 3a. Cocokkan key dokumen yang mengandung segmen "nama" jika input adalah "nama"
    if (normIn === 'nama') {
      const nameLikeKeys = availableDocKeys.filter((docKey) =>
        /(^|_)nama(_|$)/i.test(normalizePlaceholderKey(docKey))
      )
      if (nameLikeKeys.length > 0) {
        for (const targetKey of nameLikeKeys) {
          resolved[targetKey] = val
        }
        continue
      }
    }

    // 3b. Cocokkan partial key non-indexed di dokumen (misal "alamat" -> "alamat_perusahaan")
    const partialMatches = availableDocKeys.filter((docKey) => {
      if (/_\d+$/.test(docKey)) return false
      const normDoc = normalizePlaceholderKey(docKey)
      return normDoc.startsWith(`${normIn}_`) || normDoc.endsWith(`_${normIn}`)
    })

    if (partialMatches.length > 0) {
      for (const targetKey of partialMatches) {
        resolved[targetKey] = val
      }
    } else if (isIndexedProjectFieldKey(rawKey.trim())) {
      // Hanya key berindeks proyek (mis. nama_proyek_3) yang dipertahankan walau tidak ada di template;
      // key karangan model lainnya dibuang agar tidak mencemari isian & snapshot.
      resolved[rawKey.trim()] = val
    }
  }

  return resolved
}

function isLongFieldKey(key: string): boolean {
  return /(alamat|uraian|deskripsi|keterangan|catatan|ringkasan|tujuan|latar|ruang_lingkup)/i.test(
    key
  )
}

function isIndexedProjectFieldKey(key: string): boolean {
  return /^(no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|nama_perusahaan_proyek|uraian_tugas|jabatan|periode|waktu_pelaksanaan|posisi_penugasan|durasi_tahun|durasi_hari)_\d+$/i.test(
    key
  )
}

function isMeaningfulProjectFieldKey(key: string): boolean {
  return /^(nama_proyek|lokasi_proyek|pengguna_jasa|uraian_tugas|jabatan|periode|waktu_pelaksanaan|posisi_penugasan|durasi_tahun|durasi_hari)_\d+$/i.test(
    key
  )
}

function pickFirstNonEmpty(raw: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = raw[k]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
    if (typeof val === 'number' && !Number.isNaN(val)) {
      return String(val)
    }
  }
  return ''
}

function inferLocationFromProjectName(namaProyek: string): string {
  if (!namaProyek) return ''
  const match = namaProyek.match(
    /\b((?:Kab\.?|Kabupaten|Kota)\s+[A-Za-zÀ-ÿ\s]+?)(?:\s*\(|\s*,|\s*$)/i
  )
  return match ? match[1].trim() : ''
}

function buildPerSkkIndexedPlaceholders(
  summary: SkkCumulativeResult | null
): Record<string, string> {
  if (!summary || !Array.isArray(summary.items)) return {}

  const out: Record<string, string> = {
    ...(summary.placeholders ?? {}),
  }

  let defaultPerusahaan = pickFirstNonEmpty(out, [
    'nama_perusahaan_skk',
    'nama_perusahaan',
    'perusahaan',
  ])
  let defaultJabatan = pickFirstNonEmpty(out, [
    'jabatan_tenaga_ahli',
    'jabatan',
    'posisi_yang_diusulkan',
  ])

  let validIdx = 0

  summary.items.forEach((item) => {
    const raw = item as unknown as Record<string, unknown>

    const namaProyek = pickFirstNonEmpty(raw, [
      'namaProyek',
      'nama_proyek',
      'namaPekerjaan',
      'nama_pekerjaan',
      'pekerjaan',
      'judulProyek',
      'judul_proyek',
    ])

    const lokasiProyek =
      pickFirstNonEmpty(raw, [
        'lokasiProyek',
        'lokasi_proyek',
        'lokasiPekerjaan',
        'lokasi_pekerjaan',
        'lokasiKegiatan',
        'lokasi_kegiatan',
        'lokasi',
        'kabupatenKota',
        'kabupaten_kota',
      ]) || inferLocationFromProjectName(namaProyek)

    const penggunaJasa = pickFirstNonEmpty(raw, [
      'penggunaJasa',
      'pengguna_jasa',
      'pemberiTugas',
      'pemberi_tugas',
      'instansi',
      'namaInstansi',
      'nama_instansi',
      'satker',
      'ppk',
    ])

    const uraianTugas = pickFirstNonEmpty(raw, [
      'uraianTugas',
      'uraian_tugas',
      'tugas',
      'lingkupPekerjaan',
      'lingkup_pekerjaan',
      'deskripsi',
    ])

    const periode = pickFirstNonEmpty(raw, [
      'periode',
      'waktuPelaksanaan',
      'waktu_pelaksanaan',
      'jangkaWaktu',
      'jangka_waktu',
    ])

    const jabatanItem = pickFirstNonEmpty(raw, [
      'jabatan',
      'posisiPenugasan',
      'posisi_penugasan',
      'posisi',
      'jabatanAhli',
      'jabatan_ahli',
    ])

    const hasAnyCoreField = Boolean(
      namaProyek || lokasiProyek || penggunaJasa || uraianTugas || periode || jabatanItem
    )
    if (!hasAnyCoreField) return

    validIdx += 1
    const idx = validIdx

    const perusahaanItem = pickFirstNonEmpty(raw, [
      'namaPerusahaanSkk',
      'nama_perusahaan_skk',
      'namaPerusahaan',
      'nama_perusahaan',
      'perusahaan',
    ])
    if (perusahaanItem && !defaultPerusahaan) {
      defaultPerusahaan = perusahaanItem
    }
    const finalPerusahaan = perusahaanItem || defaultPerusahaan

    if (jabatanItem && !defaultJabatan) {
      defaultJabatan = jabatanItem
    }
    const finalJabatan = jabatanItem || defaultJabatan

    out[`no_${idx}`] = String(idx)
    if (namaProyek) out[`nama_proyek_${idx}`] = namaProyek
    if (lokasiProyek) out[`lokasi_proyek_${idx}`] = lokasiProyek
    if (penggunaJasa) out[`pengguna_jasa_${idx}`] = penggunaJasa
    if (finalPerusahaan) {
      out[`nama_perusahaan_skk_${idx}`] = finalPerusahaan
      out[`nama_perusahaan_proyek_${idx}`] = finalPerusahaan
    }
    if (uraianTugas) out[`uraian_tugas_${idx}`] = uraianTugas
    if (periode) {
      out[`periode_${idx}`] = periode
      out[`waktu_pelaksanaan_${idx}`] = periode
    }
    if (finalJabatan) {
      out[`jabatan_${idx}`] = finalJabatan
      out[`posisi_penugasan_${idx}`] = finalJabatan
    }
  })

  if (!out.jabatan_tenaga_ahli && defaultJabatan) {
    out.jabatan_tenaga_ahli = defaultJabatan
  }
  if (!out.nama_perusahaan_skk && defaultPerusahaan) {
    out.nama_perusahaan_skk = defaultPerusahaan
  }

  return out
}

function buildBundledTree(): TemplateTree {
  const tree: TemplateTree = {}

  for (const [rawPath, assetUrl] of Object.entries(BUNDLED_TEMPLATE_URLS)) {
    const rel = rawPath.replace(/^\/public\/templates\//, '')
    const parts = rel.split('/')
    if (parts.some((p) => p.startsWith('.') || p.startsWith('~$'))) continue

    const fileName = parts[parts.length - 1]
    const docName = fileName.replace(/\.docx$/i, '')

    let jenis = 'Umum'
    let folder = 'Default'

    if (parts.length >= 3) {
      jenis = parts[0]
      folder = parts[1]
    } else if (parts.length === 2) {
      jenis = parts[0]
      folder = 'Umum'
    }

    if (!tree[jenis]) tree[jenis] = {}
    if (!tree[jenis][folder]) tree[jenis][folder] = []

    tree[jenis][folder].push({
      name: docName,
      fileName,
      url: assetUrl,
    })
  }

  return tree
}

interface FloatingImageMeta {
  rId: string
  dataUrl: string
  widthPx: number
  heightPx: number
  leftPx: number
  topPx: number
  relH: string
  relV: string
  behindDoc: boolean
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  const CHUNK = 8192
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]))
  }
  return btoa(chunks.join(''))
}

function utf8ToBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str)
  return uint8ArrayToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function getMimeFromExt(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'svg':
      return 'image/svg+xml'
    case 'emf':
    case 'wmf':
      return 'image/png'
    default:
      return 'image/png'
  }
}

async function prepareDocxForPreview(docxBlob: Blob): Promise<{
  blob: Blob
  floatingImages: FloatingImageMeta[]
}> {
  const floatingImages: FloatingImageMeta[] = []

  try {
    const buf = await docxBlob.arrayBuffer()
    const zip = new PizZip(buf)

    const mediaMap: Record<string, string> = {}
    const relFiles = Object.keys(zip.files).filter((f) =>
      /^word\/_rels\/(document|header\d+|footer\d+)\.xml\.rels$/.test(f)
    )

    for (const relPath of relFiles) {
      const relXml = zip.file(relPath)?.asText() ?? ''
      const relMatches = relXml.matchAll(
        /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g
      )
      for (const m of relMatches) {
        const rId = m[1]
        const target = m[2].replace(/^\/?word\//, '')
        const mediaPath = target.startsWith('media/')
          ? `word/${target}`
          : `word/${target.replace(/^\.\.\//, '')}`
        const mediaFile = zip.file(mediaPath)
        if (mediaFile) {
          const b64 = uint8ArrayToBase64(mediaFile.asUint8Array())
          mediaMap[rId] = `data:${getMimeFromExt(mediaPath)};base64,${b64}`
        }
      }
    }

    const xmlTargets = Object.keys(zip.files).filter((f) =>
      /^word\/(document|header\d+|footer\d+)\.xml$/.test(f)
    )

    let modified = false

    for (const xmlPath of xmlTargets) {
      const file = zip.file(xmlPath)
      if (!file) continue
      let xml = file.asText()

      if (xml.includes('<mc:AlternateContent>')) {
        xml = xml.replace(
          /<mc:AlternateContent>[\s\S]*?<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>[\s\S]*?<\/mc:AlternateContent>/g,
          '$1'
        )
        modified = true
      }

      const anchorRegex = /<wp:anchor\b([^>]*)>([\s\S]*?)<\/wp:anchor>/g
      let anchorMatch: RegExpExecArray | null
      while ((anchorMatch = anchorRegex.exec(xml)) !== null) {
        const attrs = anchorMatch[1]
        const body = anchorMatch[2]
        const blipMatch = body.match(/<a:blip\b[^>]*r:embed="([^"]+)"/)
        if (!blipMatch) continue

        const rId = blipMatch[1]
        const dataUrl = mediaMap[rId]
        if (!dataUrl) continue

        const extMatch = body.match(/<wp:extent\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/)
        const posHMatch = body.match(
          /<wp:positionH\b[^>]*relativeFrom="([^"]+)"[^>]*>[\s\S]*?<wp:posOffset>(-?\d+)<\/wp:posOffset>/
        )
        const posVMatch = body.match(
          /<wp:positionV\b[^>]*relativeFrom="([^"]+)"[^>]*>[\s\S]*?<wp:posOffset>(-?\d+)<\/wp:posOffset>/
        )

        const emuToPx = (emu: string) => Math.round(parseInt(emu, 10) / 9525)

        floatingImages.push({
          rId,
          dataUrl,
          widthPx: extMatch ? emuToPx(extMatch[1]) : 100,
          heightPx: extMatch ? emuToPx(extMatch[2]) : 100,
          leftPx: posHMatch ? emuToPx(posHMatch[2]) : 0,
          topPx: posVMatch ? emuToPx(posVMatch[2]) : 0,
          relH: posHMatch ? posHMatch[1] : 'column',
          relV: posVMatch ? posVMatch[1] : 'paragraph',
          behindDoc: /behindDoc="1"/.test(attrs),
        })
      }

      if (xml.includes('v:imagedata')) {
        xml = xml.replace(
          /<v:shape\b([^>]*)>[\s\S]*?<v:imagedata\b[^>]*r:id="([^"]+)"[^>]*\/?>[\s\S]*?<\/v:shape>/g,
          (_match, shapeAttrs: string, rId: string) => {
            const wMatch = shapeAttrs.match(/width:\s*([0-9.]+)(pt|px|in|cm|mm)/i)
            const hMatch = shapeAttrs.match(/height:\s*([0-9.]+)(pt|px|in|cm|mm)/i)
            const toEmu = (val: string, unit: string) => {
              const n = parseFloat(val)
              switch (unit.toLowerCase()) {
                case 'in':
                  return Math.round(n * 914400)
                case 'cm':
                  return Math.round(n * 360000)
                case 'mm':
                  return Math.round(n * 36000)
                case 'px':
                  return Math.round(n * 9525)
                default:
                  return Math.round(n * 12700)
              }
            }
            const cx = wMatch ? toEmu(wMatch[1], wMatch[2]) : 1500000
            const cy = hMatch ? toEmu(hMatch[1], hMatch[2]) : 1500000

            modified = true
            return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
          }
        )
      }

      if (modified) {
        zip.file(xmlPath, xml)
      }
    }

    if (!modified) return { blob: docxBlob, floatingImages }
    const outBlob = zip.generate({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    return { blob: outBlob, floatingImages }
  } catch {
    return { blob: docxBlob, floatingImages }
  }
}

export default function DokumenPage({
  active,
  projects = [],
  projectIndex = 0,
  onProjectChange,
  session,
  onLogActivity,
  aiCommand,
}: Props) {
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const initialTree = useMemo(() => buildBundledTree(), [])
  const initialJenis = Object.keys(initialTree)[0] ?? 'Umum'
  const initialFolder = Object.keys(initialTree[initialJenis] ?? {})[0] ?? 'Default'

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => getInitialApiBase())
  const [showApiConfig, setShowApiConfig] = useState(false)
  const [apiUrlInput, setApiUrlInput] = useState<string>(() => getInitialApiBase())
  const [apiConnected, setApiConnected] = useState<boolean>(false)

  const [templateTree, setTemplateTree] = useState<TemplateTree>(initialTree)
  const [selectedJenis, setSelectedJenis] = useState<string>(initialJenis)
  const [selectedFolder, setSelectedFolder] = useState<string>(initialFolder)
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>(
    initialTree[initialJenis]?.[initialFolder]?.[0]?.url ?? ''
  )
  const [fileSearch, setFileSearch] = useState('')
  const [isScanningFolders, setIsScanningFolders] = useState(false)

  const [showNewFolderForm, setShowNewFolderForm] = useState(false)
  const [newJenisInput, setNewJenisInput] = useState('')
  const [newFolderInput, setNewFolderInput] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)

  const [showNewReferensiFolderForm, setShowNewReferensiFolderForm] = useState(false)
  const [newReferensiFolderInput, setNewReferensiFolderInput] = useState('')
  const [creatingReferensiFolder, setCreatingReferensiFolder] = useState(false)

  const [uploadingFiles, setUploadingFiles] = useState(false)

  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingBatchZip, setLoadingBatchZip] = useState(false)

  const [isReferensiSelected, setIsReferensiSelected] = useState(false)
  const [selectedSkkSourceFolder, setSelectedSkkSourceFolder] = useState<string>('')
  const [isExtractingSkk, setIsExtractingSkk] = useState(false)
  const [isBuildingReferensi, setIsBuildingReferensi] = useState(false)
  const [skkSummary, setSkkSummary] = useState<SkkCumulativeResult | null>(() =>
    getInitialSkkSummary()
  )
  const [skkErrors, setSkkErrors] = useState<Array<{ fileName: string; message: string }>>([])
  const [referensiStatusMsg, setReferensiStatusMsg] = useState<string>('')

  const [invoiceWorkbook, setInvoiceWorkbook] = useState<ParsedInvoiceWorkbook | null>(null)
  const [selectedInvoiceSheet, setSelectedInvoiceSheet] = useState<string>('')
  const [selectedInvoiceRowIdx, setSelectedInvoiceRowIdx] = useState<number>(0)
  const [isBatchGeneratingRows, setIsBatchGeneratingRows] = useState<boolean>(false)

  const [folderPlaceholders, setFolderPlaceholders] = useState<string[]>([])
  const [placeholderUsage, setPlaceholderUsage] = useState<Record<string, string[]>>({})
  const [filePlaceholdersByDoc, setFilePlaceholdersByDoc] = useState<Record<string, string[]>>({})
  const [customValues, setCustomValues] = useState<Record<string, string>>(() =>
    getInitialCustomValues()
  )
  const [scopedDrafts, setScopedDrafts] = useState<Record<string, Record<string, string>>>(() =>
    getInitialScopedDrafts()
  )
  const [docSnapshots, setDocSnapshots] = useState<DocumentSnapshotItem[]>(() =>
    getInitialDocSnapshots()
  )
  const [snapshotNotice, setSnapshotNotice] = useState<string>('')
  // Naik setiap kali isi template di server bisa berubah (refresh/impor) agar cache, daftar placeholder, dan preview ikut diperbarui
  const [templateVersion, setTemplateVersion] = useState(0)
  const [showAllFolderFieldsInCv, setShowAllFolderFieldsInCv] = useState(false)
  const [placeholderFilter, setPlaceholderFilter] = useState('')
  const [expandedProjectIndex, setExpandedProjectIndex] = useState<number>(1)
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [lastSavedTime, setLastSavedTime] = useState<string>('')
  const [middleScrollMaxHeight, setMiddleScrollMaxHeight] = useState<number>(480)

  const [previewMode, setPreviewMode] = useState<'pdf-canvas' | 'pdf-iframe' | 'docx-html' | 'text'>('text')
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [pdfBlobData, setPdfBlobData] = useState<Blob | null>(null)
  const [totalPdfPages, setTotalPdfPages] = useState<number>(0)
  const [showAllPages, setShowAllPages] = useState<boolean>(false)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewScale, setPreviewScale] = useState(0.45)
  const [previewHeight, setPreviewHeight] = useState<number | 'auto'>('auto')
  const [pdfFrameHeight, setPdfFrameHeight] = useState<number>(620)

  const rightCardRef = useRef<HTMLDivElement>(null)
  const middleCardHeaderRef = useRef<HTMLDivElement>(null)
  const middleFooterRef = useRef<HTMLDivElement>(null)
  const paperRef = useRef<HTMLDivElement>(null)
  const pdfCanvasContainerRef = useRef<HTMLDivElement>(null)
  const docxRootRef = useRef<HTMLDivElement>(null)
  const pdfIframeRef = useRef<HTMLIFrameElement>(null)
  const fileUploadInputRef = useRef<HTMLInputElement>(null)
  const excelUploadInputRef = useRef<HTMLInputElement>(null)
  const lastMeasuredWidthRef = useRef<number>(0)
  const lastHandledAiCommandIdRef = useRef<string>('')
  const cancelAiRunRef = useRef<(() => void) | null>(null)
  const latestSelectionRef = useRef({
    isReferensiSelected: false,
    selectedJenis: '',
    selectedFolder: '',
    activeFileName: '',
  })

  const project = projects[projectIndex] ?? projects[0]

  const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

  const activeScopeKey = useMemo(() => {
    const modeTag = isReferensiSelected ? 'Referensi' : selectedJenis || 'Umum'
    const folderTag = selectedFolder || 'Default'
    return `${modeTag}::${folderTag}`
  }, [isReferensiSelected, selectedJenis, selectedFolder])

  const jenisOptions = useMemo(() => {
    const keys = Object.keys(templateTree)
    const base = keys.length > 0 ? [...keys] : ['Umum']
    if (!base.some((k) => k.toLowerCase() === 'invoice')) {
      base.push('Invoice')
    }
    return base
  }, [templateTree])

  const resolvedJenisKey = useMemo(() => {
    if (isReferensiSelected) {
      return Object.keys(templateTree).find((k) => k.toLowerCase() === 'referensi') ?? 'Referensi'
    }
    return (
      Object.keys(templateTree).find((k) => k.toLowerCase() === selectedJenis.toLowerCase()) ??
      selectedJenis
    )
  }, [isReferensiSelected, templateTree, selectedJenis])

  const isInvoiceSelected = !isReferensiSelected && selectedJenis.toLowerCase() === 'invoice'

  const referensiTreeKey = useMemo(
    () => Object.keys(templateTree).find((k) => k.toLowerCase() === 'referensi'),
    [templateTree]
  )

  const referensiFolderCount = useMemo(() => {
    if (!referensiTreeKey) return 0
    return Object.keys(templateTree[referensiTreeKey] ?? {}).length
  }, [templateTree, referensiTreeKey])

  const allDocumentFolders = useMemo(() => {
    const entries: Array<{ key: string; label: string; files: TemplateFileItem[] }> = []
    for (const [jenis, folders] of Object.entries(templateTree)) {
      if (jenis.toLowerCase() === 'referensi') continue
      for (const [folder, items] of Object.entries(folders ?? {})) {
        const list = Array.isArray(items) ? items : []
        entries.push({
          key: `${jenis}::${folder}`,
          label: `${jenis} / ${folder} (${list.length} file)`,
          files: list,
        })
      }
    }
    return entries
  }, [templateTree])

  useEffect(() => {
    if (allDocumentFolders.length === 0) return
    const exists = allDocumentFolders.some((f) => f.key === selectedSkkSourceFolder)
    if (!exists) {
      const skkMatch = allDocumentFolders.find(
        (f) =>
          f.key.toLowerCase().includes('cv::tes') ||
          f.key.toLowerCase().includes('skk')
      )
      setSelectedSkkSourceFolder(skkMatch ? skkMatch.key : allDocumentFolders[0].key)
    }
  }, [allDocumentFolders, selectedSkkSourceFolder])

  const activeSkkSourceFiles = useMemo(() => {
    const found = allDocumentFolders.find((f) => f.key === selectedSkkSourceFolder)
    return found ? found.files : []
  }, [allDocumentFolders, selectedSkkSourceFolder])

  const folderOptions = useMemo(() => {
    if (isReferensiSelected) {
      return referensiTreeKey ? Object.keys(templateTree[referensiTreeKey] ?? {}) : []
    }
    return Object.keys(templateTree[resolvedJenisKey] ?? {})
  }, [isReferensiSelected, referensiTreeKey, templateTree, resolvedJenisKey])

  const fileList = useMemo(() => {
    if (isReferensiSelected) {
      if (!referensiTreeKey) return []
      const list = templateTree[referensiTreeKey]?.[selectedFolder]
      return Array.isArray(list) ? list : []
    }
    const list = templateTree[resolvedJenisKey]?.[selectedFolder]
    return Array.isArray(list) ? list : []
  }, [isReferensiSelected, referensiTreeKey, templateTree, resolvedJenisKey, selectedFolder])

  const filteredFileList = useMemo(() => {
    const q = fileSearch.trim().toLowerCase()
    if (!q) return fileList
    return fileList.filter((f) => f.name.toLowerCase().includes(q))
  }, [fileList, fileSearch])

  const activeFileIndex = useMemo(() => {
    const idx = fileList.findIndex((f) => f.url === selectedFileUrl)
    return idx >= 0 ? idx : 0
  }, [fileList, selectedFileUrl])

  const activeFile = fileList[activeFileIndex]

  useEffect(() => {
    latestSelectionRef.current = {
      isReferensiSelected,
      selectedJenis,
      selectedFolder,
      activeFileName: activeFile?.fileName ?? '',
    }
  }, [isReferensiSelected, selectedJenis, selectedFolder, activeFile?.fileName])

  // Diletakkan setelah allDocumentFolders agar aman dari ReferenceError
  useEffect(() => {
    if (!aiCommand || !aiCommand.id) return
    if (lastHandledAiCommandIdRef.current === aiCommand.id) return
    lastHandledAiCommandIdRef.current = aiCommand.id

    // Batalkan perintah AI sebelumnya yang masih berjalan. Pembatalan TIDAK dilakukan lewat cleanup efek:
    // StrictMode menjalankan cleanup tepat setelah efek pertama, lalu efek kedua berhenti oleh guard id,
    // sehingga perintah AI terbuang di mode dev.
    cancelAiRunRef.current?.()
    let cancelled = false
    cancelAiRunRef.current = () => {
      cancelled = true
    }

    const runAiDocumentCommand = async () => {
      const reqJenis = String(aiCommand.jenis || '').trim()
      const reqFolder = String(aiCommand.folder || '').trim()
      const reqFileName = String(aiCommand.fileName || '').trim().toLowerCase()
      const incomingPlaceholders = aiCommand.placeholders ?? {}

      const wantsReferensi = reqJenis.toLowerCase() === 'referensi'
      let targetJenisKey = resolvedJenisKey
      let targetFolderKey = selectedFolder
      let targetFileObj: TemplateFileItem | undefined = activeFile

      if (wantsReferensi) {
        setIsReferensiSelected(true)
        const refKey = referensiTreeKey || 'Referensi'
        targetJenisKey = refKey
        setSelectedJenis(refKey)

        const refFolders = Object.keys(templateTree[refKey] ?? {})
        const matchedFolder =
          refFolders.find((f) => f.toLowerCase() === reqFolder.toLowerCase()) ??
          refFolders.find((f) => f.toLowerCase().includes(reqFolder.toLowerCase())) ??
          (refFolders.includes(selectedFolder) ? selectedFolder : refFolders[0] ?? '')

        targetFolderKey = matchedFolder
        setSelectedFolder(matchedFolder)

        const refFiles = templateTree[refKey]?.[matchedFolder] ?? []
        if (refFiles.length > 0) {
          const chosen =
            (typeof aiCommand.templateIndex === 'number' && refFiles[aiCommand.templateIndex]) ||
            refFiles.find((f) => f.name.toLowerCase() === reqFileName) ||
            refFiles.find((f) => f.name.toLowerCase().includes(reqFileName)) ||
            refFiles[0]
          targetFileObj = chosen
          setSelectedFileUrl(chosen.url)
        }
      } else {
        setIsReferensiSelected(false)
        if (reqJenis) {
          const matchedJenis =
            Object.keys(templateTree).find((k) => k.toLowerCase() === reqJenis.toLowerCase()) ??
            Object.keys(templateTree).find((k) => k.toLowerCase().includes(reqJenis.toLowerCase())) ??
            selectedJenis
          targetJenisKey = matchedJenis
          setSelectedJenis(matchedJenis)
        }

        const availableFolders = Object.keys(templateTree[targetJenisKey] ?? {})
        if (availableFolders.length > 0) {
          const matchedFolder = reqFolder
            ? (availableFolders.find((f) => f.toLowerCase() === reqFolder.toLowerCase()) ??
              availableFolders.find((f) => f.toLowerCase().includes(reqFolder.toLowerCase())) ??
              availableFolders[0])
            : availableFolders.includes(selectedFolder)
              ? selectedFolder
              : availableFolders[0]

          targetFolderKey = matchedFolder
          setSelectedFolder(matchedFolder)

          const filesInFolder = templateTree[targetJenisKey]?.[matchedFolder] ?? []
          if (filesInFolder.length > 0) {
            const chosen =
              (typeof aiCommand.templateIndex === 'number' && filesInFolder[aiCommand.templateIndex]) ||
              (reqFileName
                ? filesInFolder.find((f) => f.name.toLowerCase() === reqFileName) ||
                  filesInFolder.find((f) => f.name.toLowerCase().includes(reqFileName))
                : undefined) ||
              filesInFolder[0]
            targetFileObj = chosen
            setSelectedFileUrl(chosen.url)
          }
        }
      }

      const targetScope = `${wantsReferensi ? 'Referensi' : targetJenisKey || 'Umum'}::${
        targetFolderKey || 'Default'
      }`

      // Ambil daftar placeholder asli dari dokumen target agar key dari AI (misal "nama", "jabatan")
      // dipetakan ke nama placeholder aktual di template (misal "nama_penandatangan", "NAMA", dll.)
      let docAvailableKeys: string[] = []
      const folderFilesForScan =
        templateTree[targetJenisKey]?.[targetFolderKey] ?? (targetFileObj ? [targetFileObj] : [])
      if (folderFilesForScan.length > 0) {
        try {
          const scanned = await extractFolderPlaceholders(folderFilesForScan)
          docAvailableKeys = scanned.allKeys
        } catch {
          docAvailableKeys = []
        }
      }
      if (cancelled) return

      const userPromptPatch = resolveAiPlaceholdersToDocumentKeys(
        incomingPlaceholders,
        docAvailableKeys
      )

      let mergedPatch: Record<string, string> = { ...userPromptPatch }

      if (wantsReferensi && allDocumentFolders.length > 0) {
        const rawSkkHint = String(
          incomingPlaceholders.sumber_skk ||
            incomingPlaceholders.folder_skk ||
            incomingPlaceholders.skk ||
            ''
        ).trim()

        const isDummyPlaceholder =
          /^\[.*\]$/.test(rawSkkHint) || /^\{.*\}$/.test(rawSkkHint)
        const normalizedSkkHint = isDummyPlaceholder
          ? ''
          : rawSkkHint
              .toLowerCase()
              .replace(/\\/g, '/')
              .replace(/^\/+|\/+$/g, '')
              .replace(/::/g, '/')

        const matchedSource =
          (normalizedSkkHint
            ? allDocumentFolders.find((f) => {
                const normalizedKey = f.key.toLowerCase().replace(/::/g, '/')
                const normalizedLabel = f.label.toLowerCase()
                return (
                  normalizedKey === normalizedSkkHint ||
                  normalizedKey.includes(normalizedSkkHint) ||
                  normalizedLabel.includes(normalizedSkkHint)
                )
              })
            : undefined) ??
          allDocumentFolders.find(
            (f) =>
              f.key.toLowerCase().includes('cv::tes') ||
              f.key.toLowerCase().includes('skk')
          ) ??
          allDocumentFolders[0]

        if (matchedSource && matchedSource.files.length > 0) {
          setSelectedSkkSourceFolder(matchedSource.key)
          try {
            setIsExtractingSkk(true)
            const headers = apiBaseUrl
              ? buildApiHeaders(apiBaseUrl, undefined, authToken)
              : undefined
            const { items, errors } = await extractSkkFromLoadedFolder(
              matchedSource.files,
              headers
            )
            if (cancelled) return
            setSkkErrors(errors)

            if (items.length > 0) {
              const cumulative = buildCumulativeSkkReference(items, {
                minYears: 4,
                basis: 'efektif',
                slotCapacity: Math.max(25, items.length),
              })
              const mapped = buildPerSkkIndexedPlaceholders(cumulative)

              // Nilai eksplisit dari prompt (userPromptPatch) diletakkan setelah mapped agar tidak tertimpa
              mergedPatch = {
                ...mapped,
                ...userPromptPatch,
              }

              setSkkSummary(cumulative)
              setReferensiStatusMsg(
                `Otomatis terbaca ${cumulative.items.length} SKK dari "${matchedSource.label}" (${cumulative.totalTahunEfektif} tahun efektif).`
              )
            }
          } catch (err) {
            console.warn('Gagal ekstraksi SKK otomatis dari perintah AI:', err)
          } finally {
            setIsExtractingSkk(false)
          }
        }
      }

      const appliedCount = Object.keys(mergedPatch).length
      if (appliedCount > 0) {
        setCustomValues((prev) => ({ ...prev, ...mergedPatch }))
        setScopedDrafts((prev) => ({
          ...prev,
          [targetScope]: {
            ...(prev[targetScope] ?? {}),
            ...mergedPatch,
          },
        }))
      }

      setHasUnsavedChanges(false)
      setLastSavedTime(
        new Date().toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      )
      setShowAllFolderFieldsInCv(false)
      setPlaceholderFilter('')
      setFileSearch('')

      if (targetFileObj?.url || appliedCount > 0) {
        setSnapshotNotice(
          `AI Assistant menyiapkan "${targetFileObj?.name || targetFolderKey || 'Dokumen'}" (${appliedCount} field terisi otomatis).`
        )
      }
    }

    runAiDocumentCommand().catch((err) => {
      console.warn('Perintah AI gagal diproses:', err)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiCommand])

  const indexedSkkPlaceholders = useMemo(
    () => buildPerSkkIndexedPlaceholders(skkSummary),
    [skkSummary]
  )

  const effectiveCustomValues = useMemo(() => {
    const currentScopeValues = scopedDrafts[activeScopeKey] ?? {}
    return {
      ...(isReferensiSelected ? indexedSkkPlaceholders : {}),
      ...customValues,
      ...currentScopeValues,
    }
  }, [isReferensiSelected, indexedSkkPlaceholders, customValues, scopedDrafts, activeScopeKey])

  const populatedProjectIndices = useMemo(() => {
    const indices = new Set<number>()
    for (const [key, val] of Object.entries(effectiveCustomValues)) {
      if (!isMeaningfulProjectFieldKey(key)) continue
      if (!val || val.trim().length === 0) continue
      const match = key.match(/_(\d+)$/)
      if (!match) continue
      const n = parseInt(match[1], 10)
      if (Number.isFinite(n) && n > 0) {
        indices.add(n)
      }
    }
    return Array.from(indices).sort((a, b) => a - b)
  }, [effectiveCustomValues])

  const activeProjectCount = useMemo(() => {
    if (populatedProjectIndices.length === 0) return 0
    return populatedProjectIndices[populatedProjectIndices.length - 1]
  }, [populatedProjectIndices])

  const totalSkkExtractedCount = skkSummary?.items.length ?? 0
  const droppedEmptyOrExcessSkkCount = Math.max(
    0,
    totalSkkExtractedCount - populatedProjectIndices.length
  )

  const allCombinedPlaceholders = useMemo(() => {
    const ordered = new Set<string>(folderPlaceholders)
    if (isReferensiSelected) {
      Object.keys(indexedSkkPlaceholders).forEach((k) => {
        if (!/^no_\d+$/i.test(k)) ordered.add(k)
      })
    }
    return Array.from(ordered)
  }, [folderPlaceholders, isReferensiSelected, indexedSkkPlaceholders])

  const activeDocSpecificKeys = useMemo(() => {
    if (!activeFile) return []
    const byUrl = filePlaceholdersByDoc[activeFile.url]
    if (Array.isArray(byUrl) && byUrl.length > 0) return byUrl
    return allCombinedPlaceholders.filter((key) => {
      const files = placeholderUsage[key] ?? []
      return (
        files.includes(activeFile.name) ||
        files.includes(activeFile.fileName) ||
        isIndexedProjectFieldKey(key)
      )
    })
  }, [activeFile, filePlaceholdersByDoc, allCombinedPlaceholders, placeholderUsage])

  const visiblePlaceholders = useMemo(() => {
    let baseList =
      !isReferensiSelected && !showAllFolderFieldsInCv && activeFile
        ? activeDocSpecificKeys
        : allCombinedPlaceholders

    const q = placeholderFilter.trim().toLowerCase()
    if (q) {
      baseList = baseList.filter(
        (key) =>
          key.toLowerCase().includes(q) ||
          formatPlaceholderLabel(key).toLowerCase().includes(q) ||
          (effectiveCustomValues[key] ?? '').toLowerCase().includes(q)
      )
    }

    return baseList
  }, [
    isReferensiSelected,
    showAllFolderFieldsInCv,
    activeFile,
    activeDocSpecificKeys,
    allCombinedPlaceholders,
    placeholderFilter,
    effectiveCustomValues,
  ])

  const generalPlaceholders = useMemo(
    () => visiblePlaceholders.filter((key) => !isIndexedProjectFieldKey(key)),
    [visiblePlaceholders]
  )

  const groupedProjectPlaceholders = useMemo(() => {
    const groups: Record<number, string[]> = {}
    for (const key of visiblePlaceholders) {
      if (!isIndexedProjectFieldKey(key)) continue
      const match = key.match(/_(\d+)$/)
      if (!match) continue
      const idx = parseInt(match[1], 10)
      if (!groups[idx]) groups[idx] = []
      groups[idx].push(key)
    }

    return Object.entries(groups)
      .map(([idxStr, keys]) => ({
        index: Number(idxStr),
        keys,
      }))
      .filter((group) => {
        const hasMeaningfulValue = group.keys.some((k) => {
          if (!isMeaningfulProjectFieldKey(k)) return false
          return (effectiveCustomValues[k] ?? '').trim().length > 0
        })
        return hasMeaningfulValue
      })
      .sort((a, b) => a.index - b.index)
  }, [visiblePlaceholders, effectiveCustomValues])

  const activeScopeKeysForProgress = useMemo(() => {
    if (!isReferensiSelected && !showAllFolderFieldsInCv && activeFile) {
      return activeDocSpecificKeys
    }
    return allCombinedPlaceholders
  }, [
    isReferensiSelected,
    showAllFolderFieldsInCv,
    activeFile,
    activeDocSpecificKeys,
    allCombinedPlaceholders,
  ])

  const filledCount = useMemo(
    () =>
      activeScopeKeysForProgress.filter(
        (k) => (effectiveCustomValues[k] ?? '').trim().length > 0
      ).length,
    [activeScopeKeysForProgress, effectiveCustomValues]
  )

  const progressPct =
    activeScopeKeysForProgress.length > 0
      ? Math.round((filledCount / activeScopeKeysForProgress.length) * 100)
      : 0

  const shouldScrollPreview = totalPdfPages > SCROLL_PAGE_THRESHOLD

  useEffect(() => {
    const rightEl = rightCardRef.current
    if (!rightEl) return

    const syncMiddleHeight = () => {
      if (window.innerWidth <= 1180) {
        setMiddleScrollMaxHeight(440)
        return
      }
      const rightH = rightEl.getBoundingClientRect().height
      const headerH = middleCardHeaderRef.current?.getBoundingClientRect().height ?? 44
      const footerH = middleFooterRef.current?.getBoundingClientRect().height ?? 46
      const nextMax = Math.max(200, Math.floor(rightH - headerH - footerH - 42))
      setMiddleScrollMaxHeight((prev) => (Math.abs(prev - nextMax) >= 2 ? nextMax : prev))
    }

    syncMiddleHeight()
    const observer = new ResizeObserver(syncMiddleHeight)
    observer.observe(rightEl)
    window.addEventListener('resize', syncMiddleHeight)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncMiddleHeight)
    }
  }, [previewMode, previewHeight, pdfFrameHeight, isReferensiSelected, isInvoiceSelected])

  const recalculateDocxLayout = useCallback(() => {
    const paperEl = paperRef.current
    const rootEl = docxRootRef.current
    if (!paperEl || !rootEl) return

    const sections = Array.from(rootEl.querySelectorAll('section.docx-viewer')) as HTMLElement[]
    const innerWidth = Math.max(220, (paperEl.clientWidth || 320) - 12)

    let naturalDocWidth = 794
    let naturalDocHeight = 0

    if (sections.length > 0) {
      naturalDocWidth = Math.max(
        1,
        ...sections.map((sec) => sec.scrollWidth || sec.offsetWidth || 794)
      )
      naturalDocHeight = sections.reduce((sum, sec, idx) => {
        const secH = sec.offsetHeight || sec.scrollHeight || 0
        const gap = idx < sections.length - 1 ? 10 : 0
        return sum + secH + gap
      }, 0)
    } else {
      naturalDocWidth = Math.max(1, rootEl.scrollWidth || 794)
      naturalDocHeight = rootEl.scrollHeight || 0
    }

    const scale = Math.min(1, innerWidth / naturalDocWidth)
    setPreviewScale((prev) => (Math.abs(prev - scale) < 0.002 ? prev : scale))

    const exactScaledHeight = Math.ceil(naturalDocHeight * scale) + 12
    if (exactScaledHeight > 24) {
      setPreviewHeight((prev) => (prev === exactScaledHeight ? prev : exactScaledHeight))
    }
  }, [])

  const renderPdfToCleanCanvas = useCallback(
    async (blob: Blob, renderAllPages: boolean): Promise<boolean> => {
      const container = pdfCanvasContainerRef.current
      const paperEl = paperRef.current
      if (!container || !paperEl) return false

      const pdfjsLib = await loadPdfJsFromCdn()
      if (!pdfjsLib) return false

      const arrayBuf = await blob.arrayBuffer()
      const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuf }).promise
      setTotalPdfPages(pdfDoc.numPages)

      const pagesToRender = renderAllPages
        ? pdfDoc.numPages
        : Math.min(pdfDoc.numPages, MAX_INITIAL_PREVIEW_PAGES)

      const targetWidth = Math.max(240, (paperEl.clientWidth || 360) - 12)
      const nativeDpr = window.devicePixelRatio || 1
      const highResDpr =
        pdfDoc.numPages > 12
          ? Math.max(nativeDpr, 2)
          : Math.min(Math.max(nativeDpr * 1.5, 2), 3)

      const fragment = document.createDocumentFragment()

      for (let pageNum = 1; pageNum <= pagesToRender; pageNum++) {
        const page = await pdfDoc.getPage(pageNum)
        const baseViewport = page.getViewport({ scale: 1 })
        const fitScale = targetWidth / baseViewport.width
        const renderViewport = page.getViewport({ scale: fitScale * highResDpr })

        const canvas = document.createElement('canvas')
        canvas.width = Math.round(renderViewport.width)
        canvas.height = Math.round(renderViewport.height)
        canvas.style.display = 'block'
        canvas.style.width = '100%'
        canvas.style.height = 'auto'
        canvas.style.background = '#ffffff'
        canvas.style.boxShadow = '0 2px 6px rgba(0, 0, 0, 0.14)'
        if (pageNum < pagesToRender) {
          canvas.style.marginBottom = '10px'
        }

        const ctx = canvas.getContext('2d', { alpha: false })
        if (!ctx) continue

        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'

        await page.render({
          canvasContext: ctx,
          viewport: renderViewport,
        }).promise

        fragment.appendChild(canvas)
      }

      container.replaceChildren(fragment)
      return true
    },
    []
  )

  function invalidateTemplateCache() {
    clearTemplateCache()
    setTemplateVersion((v) => v + 1)
  }

  function normalizeServerTree(data: TemplateTree, base: string): TemplateTree {
    const normalizedTree: TemplateTree = {}
    for (const [jenis, folders] of Object.entries(data)) {
      normalizedTree[jenis] = {}
      for (const [folder, items] of Object.entries(folders ?? {})) {
        normalizedTree[jenis][folder] = (items ?? []).map((item) => {
          if (item.url.startsWith('/templates/')) {
            const relPath = decodeURIComponent(item.url.replace(/^\/templates\//, ''))
            const b64 = utf8ToBase64Url(relPath)
            return {
              ...item,
              url: `${base}/api/templates/file?id=${b64}`,
            }
          }
          if (item.url.startsWith('/')) {
            return { ...item, url: `${base}${item.url}` }
          }
          return item
        })
      }
    }
    return normalizedTree
  }

  async function loadTemplatesFromServer(overrideBase?: string) {
    const targetBase = (overrideBase !== undefined ? overrideBase : apiBaseUrl)
      .trim()
      .replace(/\/+$/, '')

    if (!targetBase) {
      setApiConnected(false)
      setTemplateTree(initialTree)
      return
    }

    try {
      setIsScanningFolders(true)
      const res = await fetch(`${targetBase}/api/templates`, {
        headers: buildApiHeaders(targetBase, undefined, authToken),
      })
      if (!res.ok) throw new Error('Server tidak merespons')
      const data: TemplateTree = await res.json()
      if (!data || typeof data !== 'object') throw new Error('Data tidak valid')

      const normalizedTree = normalizeServerTree(data, targetBase)
      const jenisList = Object.keys(normalizedTree)
      if (jenisList.length === 0) return

      setApiConnected(true)
      invalidateTemplateCache()
      setTemplateTree(normalizedTree)

      const sel = latestSelectionRef.current

      if (sel.isReferensiSelected) {
        const refKey = jenisList.find((k) => k.toLowerCase() === 'referensi')
        if (refKey) {
          setSelectedJenis(refKey)
          const refFolders = Object.keys(normalizedTree[refKey] ?? {})
          const nextFolder = refFolders.includes(sel.selectedFolder)
            ? sel.selectedFolder
            : (refFolders[0] ?? '')
          setSelectedFolder(nextFolder)
          const refFiles = normalizedTree[refKey]?.[nextFolder] ?? []
          if (refFiles.length > 0) {
            const matched = refFiles.find((f) => f.fileName === sel.activeFileName)
            setSelectedFileUrl(matched ? matched.url : refFiles[0].url)
          }
        }
        return
      }

      const matchedJenisKey = jenisList.find(
        (k) => k.toLowerCase() === sel.selectedJenis.toLowerCase()
      )
      if (!matchedJenisKey && sel.selectedJenis.toLowerCase() === 'invoice') {
        setSelectedFolder('')
        setSelectedFileUrl('')
        return
      }

      const firstJenis = matchedJenisKey ?? jenisList[0]
      setSelectedJenis(firstJenis)

      const folderList = Object.keys(normalizedTree[firstJenis] ?? {})
      const firstFolder = folderList.includes(sel.selectedFolder)
        ? sel.selectedFolder
        : (folderList[0] ?? '')
      setSelectedFolder(firstFolder)

      const files = normalizedTree[firstJenis]?.[firstFolder] ?? []
      if (files.length > 0) {
        const matched = files.find((f) => f.fileName === sel.activeFileName)
        setSelectedFileUrl(matched ? matched.url : files[0].url)
      }
    } catch {
      setApiConnected(false)
    } finally {
      setIsScanningFolders(false)
    }
  }

  useEffect(() => {
    loadTemplatesFromServer()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl, authToken])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_FORM_VALUES_KEY, JSON.stringify(customValues))
    } catch {
      // Abaikan
    }
  }, [customValues])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SCOPED_DRAFTS_KEY, JSON.stringify(scopedDrafts))
    } catch {
      // Abaikan
    }
  }, [scopedDrafts])

  useEffect(() => {
    try {
      if (skkSummary) {
        localStorage.setItem(STORAGE_SKK_SUMMARY_KEY, JSON.stringify(skkSummary))
      }
    } catch {
      // Abaikan
    }
  }, [skkSummary])

  useEffect(() => {
    const expected = Math.min(docSnapshots.length, MAX_DOC_SNAPSHOTS)
    const persisted = persistSnapshotsSafely(docSnapshots)
    if (persisted < expected) {
      setSnapshotNotice(
        `Penyimpanan browser penuh: hanya ${persisted} dari ${expected} snapshot terbaru yang tersimpan permanen. Pertimbangkan membersihkan riwayat.`
      )
    }
  }, [docSnapshots])

  useEffect(() => {
    setShowAllPages(false)
    setTotalPdfPages(0)
  }, [activeFile?.url])

  useEffect(() => {
    const paperEl = paperRef.current
    if (!paperEl) return

    lastMeasuredWidthRef.current = paperEl.clientWidth

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      const nextWidth = Math.round(entry?.contentRect.width ?? paperEl.clientWidth)
      if (Math.abs(nextWidth - lastMeasuredWidthRef.current) < 2) return
      lastMeasuredWidthRef.current = nextWidth

      if (previewMode === 'docx-html') {
        recalculateDocxLayout()
      } else if (previewMode === 'pdf-iframe') {
        setPdfFrameHeight(Math.round(nextWidth * 1.414))
      }
    })

    observer.observe(paperEl)
    return () => observer.disconnect()
  }, [previewMode, recalculateDocxLayout])

  const captureDocumentSnapshot = useCallback(
    (trigger: SnapshotTriggerType, overrideValues?: Record<string, string>) => {
      const source = overrideValues ?? effectiveCustomValues
      const snapshotValues: Record<string, string> = {}
      for (const [k, v] of Object.entries(source)) {
        if ((v ?? '').trim().length > 0) snapshotValues[k] = v
      }
      const nonEmptyKeys = Object.keys(snapshotValues)

      const snapId = generateSnapshotId()
      const docLabel = activeFile?.name || selectedFolder || selectedJenis || 'Dokumen'
      const projLabel = project?.nama || `Proyek #${projectIndex + 1}`

      const newSnap: DocumentSnapshotItem = {
        id: snapId,
        createdAt: formatSnapshotTimestamp(),
        actor: session?.username || 'user',
        role: session?.role || 'user',
        trigger,
        jenis: isReferensiSelected ? referensiTreeKey || 'Referensi' : resolvedJenisKey || selectedJenis,
        folder: selectedFolder || 'Default',
        fileName: docLabel,
        fileUrl: activeFile?.url || '',
        isReferensi: isReferensiSelected,
        projectIndex,
        projectName: projLabel,
        filledFieldsCount: nonEmptyKeys.length,
        customValues: snapshotValues,
      }

      setDocSnapshots((prev) => [newSnap, ...prev].slice(0, MAX_DOC_SNAPSHOTS))
      setSnapshotNotice(`Snapshot ${snapId} tersimpan (${TRIGGER_LABELS[trigger]}).`)

      onLogActivity?.({
        category: 'dokumen',
        action: `${TRIGGER_LABELS[trigger]} · ${docLabel}`,
        detail: `Snapshot ${snapId} direkam (${nonEmptyKeys.length} field terisi, folder "${newSnap.folder}").`,
      })
    },
    [
      effectiveCustomValues,
      activeFile,
      selectedFolder,
      selectedJenis,
      project,
      projectIndex,
      session,
      isReferensiSelected,
      referensiTreeKey,
      resolvedJenisKey,
      onLogActivity,
    ]
  )

  function handleRestoreSnapshot(snap: DocumentSnapshotItem) {
    const targetJenis = snap.jenis || 'Umum'
    const targetFolder = snap.folder || 'Default'
    const targetScope = `${snap.isReferensi ? 'Referensi' : targetJenis}::${targetFolder}`

    setIsReferensiSelected(snap.isReferensi)
    setShowNewFolderForm(false)
    setShowNewReferensiFolderForm(false)
    setShowAllFolderFieldsInCv(false)
    setPlaceholderFilter('')
    setFileSearch('')

    const matchedJenisKey =
      Object.keys(templateTree).find((k) => k.toLowerCase() === targetJenis.toLowerCase()) ??
      targetJenis
    setSelectedJenis(matchedJenisKey)

    const foldersInJenis = Object.keys(templateTree[matchedJenisKey] ?? {})
    const resolvedFolder = foldersInJenis.includes(targetFolder)
      ? targetFolder
      : (foldersInJenis[0] ?? targetFolder)
    setSelectedFolder(resolvedFolder)

    const filesInFolder = templateTree[matchedJenisKey]?.[resolvedFolder] ?? []
    const matchedFile =
      filesInFolder.find((f) => f.url === snap.fileUrl) ??
      filesInFolder.find((f) => f.name === snap.fileName) ??
      filesInFolder[0]
    if (matchedFile) {
      setSelectedFileUrl(matchedFile.url)
    }

    if (onProjectChange && typeof snap.projectIndex === 'number' && projects[snap.projectIndex]) {
      onProjectChange(snap.projectIndex)
    }

    setCustomValues((prev) => ({
      ...prev,
      ...snap.customValues,
    }))
    setScopedDrafts((prev) => ({
      ...prev,
      [targetScope]: {
        ...(prev[targetScope] ?? {}),
        ...snap.customValues,
      },
      [activeScopeKey]: {
        ...(prev[activeScopeKey] ?? {}),
        ...snap.customValues,
      },
    }))

    setHasUnsavedChanges(false)
    setLastSavedTime(
      new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    )
    setSnapshotNotice(
      `Konfigurasi ${snap.id} (${snap.fileName}) berhasil dipulihkan.`
    )

    onLogActivity?.({
      category: 'dokumen',
      action: 'Pulihkan Snapshot Dokumen',
      detail: `Memuat ulang konfigurasi ${snap.id} untuk "${snap.fileName}" (${snap.filledFieldsCount} field).`,
    })
  }

  function handleDeleteSnapshot(id: string) {
    setDocSnapshots((prev) => prev.filter((item) => item.id !== id))
  }

  const persistCurrentScopeSnapshot = useCallback(() => {
    setScopedDrafts((prev) => ({
      ...prev,
      [activeScopeKey]: {
        ...(prev[activeScopeKey] ?? {}),
        ...effectiveCustomValues,
      },
    }))
    setCustomValues((prev) => ({
      ...prev,
      ...effectiveCustomValues,
    }))
  }, [activeScopeKey, effectiveCustomValues])

  function handleSavePlaceholdersNow() {
    persistCurrentScopeSnapshot()
    try {
      const mergedScope = {
        ...(scopedDrafts[activeScopeKey] ?? {}),
        ...effectiveCustomValues,
      }
      const nextAllScopes = {
        ...scopedDrafts,
        [activeScopeKey]: mergedScope,
      }
      const nextGlobal = {
        ...customValues,
        ...effectiveCustomValues,
      }
      localStorage.setItem(STORAGE_SCOPED_DRAFTS_KEY, JSON.stringify(nextAllScopes))
      localStorage.setItem(STORAGE_FORM_VALUES_KEY, JSON.stringify(nextGlobal))
      if (skkSummary) {
        localStorage.setItem(STORAGE_SKK_SUMMARY_KEY, JSON.stringify(skkSummary))
      }
    } catch {
      // Abaikan
    }

    const nowLabel = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    setHasUnsavedChanges(false)
    setLastSavedTime(nowLabel)
  }

  function handleSaveApiConfig() {
    const cleaned = apiUrlInput.trim().replace(/\/+$/, '')
    setApiBaseUrl(cleaned)
    try {
      if (cleaned) {
        localStorage.setItem(STORAGE_API_KEY, cleaned)
      } else {
        localStorage.removeItem(STORAGE_API_KEY)
      }
    } catch {
      // Abaikan
    }
    setShowApiConfig(false)
    loadTemplatesFromServer(cleaned)
  }

  function handleSelectJenis(jenis: string) {
    persistCurrentScopeSnapshot()
    setIsReferensiSelected(false)
    setShowNewReferensiFolderForm(false)
    setShowAllFolderFieldsInCv(false)
    setReferensiStatusMsg('')
    setPlaceholderFilter('')
    const actualKey =
      Object.keys(templateTree).find((k) => k.toLowerCase() === jenis.toLowerCase()) ?? jenis
    setSelectedJenis(actualKey)
    setFileSearch('')
    const folders = Object.keys(templateTree[actualKey] ?? {})
    const nextFolder = folders[0] ?? ''
    setSelectedFolder(nextFolder)
    const nextFiles = templateTree[actualKey]?.[nextFolder] ?? []
    setSelectedFileUrl(nextFiles[0]?.url ?? '')
  }

  function handleSelectReferensiJenis() {
    persistCurrentScopeSnapshot()
    setIsReferensiSelected(true)
    setShowNewFolderForm(false)
    setShowAllFolderFieldsInCv(false)
    setReferensiStatusMsg('')
    setPlaceholderFilter('')
    setFileSearch('')
    if (referensiTreeKey) {
      setSelectedJenis(referensiTreeKey)
      const folders = Object.keys(templateTree[referensiTreeKey] ?? {})
      const nextFolder = folders[0] ?? ''
      setSelectedFolder(nextFolder)
      const nextFiles = templateTree[referensiTreeKey]?.[nextFolder] ?? []
      setSelectedFileUrl(nextFiles[0]?.url ?? '')
    } else {
      setSelectedJenis('Referensi')
      setSelectedFolder('')
      setSelectedFileUrl('')
    }
  }

  function handleSelectFolder(folder: string) {
    persistCurrentScopeSnapshot()
    setShowAllFolderFieldsInCv(false)
    setSelectedFolder(folder)
    setFileSearch('')
    const ownerJenis = isReferensiSelected && referensiTreeKey ? referensiTreeKey : resolvedJenisKey
    const nextFiles = templateTree[ownerJenis]?.[folder] ?? []
    setSelectedFileUrl(nextFiles[0]?.url ?? '')
  }

  function handleStepFile(offset: number) {
    if (fileList.length <= 1) return
    const nextIndex = (activeFileIndex + offset + fileList.length) % fileList.length
    setSelectedFileUrl(fileList[nextIndex].url)
  }

  const activeInvoiceRows = useMemo(() => {
    if (!invoiceWorkbook || !selectedInvoiceSheet) return []
    return invoiceWorkbook.rowsBySheet[selectedInvoiceSheet] ?? []
  }, [invoiceWorkbook, selectedInvoiceSheet])

  function applyInvoicePlaceholders(nextPlaceholders: Record<string, string>) {
    setCustomValues((prev) => ({ ...prev, ...nextPlaceholders }))
    setScopedDrafts((prev) => ({
      ...prev,
      [activeScopeKey]: {
        ...(prev[activeScopeKey] ?? {}),
        ...nextPlaceholders,
      },
    }))
    setHasUnsavedChanges(false)
    setLastSavedTime(
      new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    )
  }

  function handleSelectInvoiceSheet(nextSheet: string) {
    if (!invoiceWorkbook) return
    setSelectedInvoiceSheet(nextSheet)
    setSelectedInvoiceRowIdx(0)
    const sheetAgg = invoiceWorkbook.aggregatedBySheet[nextSheet] ?? {}
    const firstRow = invoiceWorkbook.rowsBySheet[nextSheet]?.[0]?.placeholders ?? {}
    applyInvoicePlaceholders({
      ...sheetAgg,
      ...firstRow,
    })
  }

  async function handleImportExcelSpreadsheet(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      const parsed = await parseInvoiceExcelFile(file)
      setInvoiceWorkbook(parsed)

      const preferredSheet =
        parsed.sheetNames.find((s) => /input\s*gaji/i.test(s)) ??
        parsed.sheetNames.find((s) => (parsed.rowsBySheet[s]?.length ?? 0) > 0) ??
        parsed.sheetNames[0] ??
        ''

      setSelectedInvoiceSheet(preferredSheet)
      setSelectedInvoiceRowIdx(0)

      const sheetAgg = parsed.aggregatedBySheet[preferredSheet] ?? {}
      const firstRow = parsed.rowsBySheet[preferredSheet]?.[0]?.placeholders ?? {}
      applyInvoicePlaceholders({
        ...sheetAgg,
        ...firstRow,
      })
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membaca file Excel')
    } finally {
      e.target.value = ''
    }
  }

  async function handleBatchGenerateInvoiceRowsZip() {
    if (!activeFile?.url || activeInvoiceRows.length === 0) return
    try {
      setIsBatchGeneratingRows(true)
      const renderedItems: Array<{ filename: string; blob: Blob }> = []
      const sheetAgg = invoiceWorkbook?.aggregatedBySheet[selectedInvoiceSheet] ?? {}

      for (const row of activeInvoiceRows) {
        const merged = {
          ...effectiveCustomValues,
          ...sheetAgg,
          ...row.placeholders,
        }
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: merged.no_kwitansi || merged.nomor || '',
          customValues: merged,
        })
        const blob = await renderDocx(activeFile.url, data, activeProjectCount)
        const safeName = (
          row.placeholders.nama ||
          row.placeholders.uraian ||
          row.placeholders.no_kwitansi ||
          `Baris_${row.rowIndex}`
        ).replace(/[/\\?%*:|"<>]/g, '-')
        renderedItems.push({
          filename: `${activeFile.name} - ${safeName}.docx`,
          blob,
        })
      }

      const zipBlob = await createZipFromBlobs(renderedItems)
      downloadBlob(
        zipBlob,
        `${activeFile.name} - ${selectedInvoiceSheet} (${activeInvoiceRows.length} file).zip`
      )
      captureDocumentSnapshot('batch-excel')
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal generate batch ZIP dari Excel')
    } finally {
      setIsBatchGeneratingRows(false)
    }
  }

  async function handleExtractSkkFromActiveFolder() {
    if (!isReferensiSelected || isExtractingSkk) return
    if (activeSkkSourceFiles.length === 0) {
      alert('Folder sumber SKK yang dipilih masih kosong.')
      return
    }

    try {
      setIsExtractingSkk(true)
      setSkkErrors([])
      setReferensiStatusMsg('')

      const headers = apiBaseUrl
        ? buildApiHeaders(apiBaseUrl, undefined, authToken)
        : undefined

      const { items, errors } = await extractSkkFromLoadedFolder(activeSkkSourceFiles, headers)
      setSkkErrors(errors)

      if (items.length === 0) {
        setSkkSummary(null)
        alert('Tidak ada data SKK yang berhasil dibaca dari folder sumber tersebut.')
        return
      }

      const cumulative = buildCumulativeSkkReference(items, {
        minYears: 4,
        basis: 'efektif',
        slotCapacity: Math.max(25, items.length),
      })

      const mapped = buildPerSkkIndexedPlaceholders(cumulative)

      setSkkSummary(cumulative)
      setCustomValues((prev) => ({ ...prev, ...mapped }))
      setScopedDrafts((prev) => ({
        ...prev,
        [activeScopeKey]: {
          ...(prev[activeScopeKey] ?? {}),
          ...mapped,
        },
      }))
      setHasUnsavedChanges(false)
      setLastSavedTime(
        new Date().toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      )
      setReferensiStatusMsg(
        `Terbaca ${cumulative.items.length} SKK (${cumulative.totalTahunEfektif} tahun efektif) & tersimpan.`
      )

      if (errors.length > 0) {
        alert(
          `Selesai membaca ${items.length} file SKK, namun ${errors.length} file gagal diproses.`
        )
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Terjadi kesalahan saat membaca folder SKK')
    } finally {
      setIsExtractingSkk(false)
    }
  }

  async function handleBuatReferensi() {
    if (!isReferensiSelected || isBuildingReferensi) return
    if (!skkSummary && activeProjectCount === 0) {
      alert('Klik "Ambil Data SKK" terlebih dahulu untuk mengekstrak data SKK.')
      return
    }

    try {
      setIsBuildingReferensi(true)

      const mergedValues: Record<string, string> = {
        ...effectiveCustomValues,
        tanggal_referensi: effectiveCustomValues.tanggal_referensi || tanggalPanjang,
        tanggal: effectiveCustomValues.tanggal || tanggalPanjang,
        tempat_tanggal_pernyataan:
          effectiveCustomValues.tempat_tanggal_pernyataan || `Bandung, ${tanggalPanjang}`,
      }

      setCustomValues((prev) => ({ ...prev, ...mergedValues }))
      setScopedDrafts((prev) => ({
        ...prev,
        [activeScopeKey]: {
          ...(prev[activeScopeKey] ?? {}),
          ...mergedValues,
        },
      }))

      let downloaded = false
      if (activeFile?.url) {
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: mergedValues.nomor_referensi || mergedValues.nomor || '',
          customValues: mergedValues,
        })
        const blob = await renderDocx(activeFile.url, data, activeProjectCount)
        downloadBlob(blob, `${activeFile.name}.docx`)
        downloaded = true
      }

      captureDocumentSnapshot('referensi', mergedValues)

      setHasUnsavedChanges(false)
      setLastSavedTime(
        new Date().toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      )
      setReferensiStatusMsg(
        `Referensi diterapkan ke "${activeFile?.name || 'Referensi'}" (${activeProjectCount} proyek terisi)${
          downloaded ? ' dan file .docx diunduh.' : '.'
        }`
      )
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat dokumen referensi')
    } finally {
      setIsBuildingReferensi(false)
    }
  }

  async function handleCreateFolder() {
    if (!canManage) {
      alert('Akses ditolak: hanya peran DEV atau Admin yang dapat membuat folder baru.')
      return
    }
    if (!apiBaseUrl) {
      alert('Atur URL Server PDF / Tunnel terlebih dahulu untuk membuat folder baru.')
      return
    }

    const targetJenis = (newJenisInput.trim() || selectedJenis || 'Umum').trim()
    const targetFolder = newFolderInput.trim()

    if (!targetJenis || !targetFolder) {
      alert('Masukkan nama jenis dokumen dan nama folder baru.')
      return
    }

    try {
      setCreatingFolder(true)
      const res = await fetch(`${apiBaseUrl}/api/templates/folder`, {
        method: 'POST',
        headers: buildApiHeaders(apiBaseUrl, { 'Content-Type': 'application/json' }, authToken),
        body: JSON.stringify({ jenis: targetJenis, folder: targetFolder }),
      })
      const result = await res.json()
      if (!res.ok) {
        throw new Error(result.error || 'Gagal membuat folder')
      }

      if (result.tree) setTemplateTree(normalizeServerTree(result.tree, apiBaseUrl))
      const createdIsRef = String(result.jenis ?? targetJenis).toLowerCase() === 'referensi'
      setIsReferensiSelected(createdIsRef)
      setSelectedJenis(result.jenis || targetJenis)
      setSelectedFolder(result.folder || targetFolder)
      setSelectedFileUrl('')
      setNewFolderInput('')
      setNewJenisInput('')
      setShowNewFolderForm(false)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat folder')
    } finally {
      setCreatingFolder(false)
    }
  }

  async function handleCreateReferensiFolder(e?: FormEvent) {
    e?.preventDefault()
    if (!canManage) {
      alert('Akses ditolak: hanya peran DEV atau Admin yang dapat membuat folder baru.')
      return
    }
    if (!apiBaseUrl) {
      alert('Atur URL Server PDF / Tunnel terlebih dahulu untuk membuat folder template Referensi.')
      return
    }

    const targetFolder = newReferensiFolderInput.trim()
    if (!targetFolder) {
      alert('Masukkan nama folder template Referensi baru.')
      return
    }

    const targetJenis = referensiTreeKey || 'Referensi'

    try {
      setCreatingReferensiFolder(true)
      const res = await fetch(`${apiBaseUrl}/api/templates/folder`, {
        method: 'POST',
        headers: buildApiHeaders(apiBaseUrl, { 'Content-Type': 'application/json' }, authToken),
        body: JSON.stringify({ jenis: targetJenis, folder: targetFolder }),
      })
      const result = await res.json()
      if (!res.ok) {
        throw new Error(result.error || 'Gagal membuat folder template Referensi')
      }

      if (result.tree) {
        setTemplateTree(normalizeServerTree(result.tree, apiBaseUrl))
      } else {
        setTemplateTree((prev) => ({
          ...prev,
          [targetJenis]: {
            ...(prev[targetJenis] ?? {}),
            [targetFolder]: prev[targetJenis]?.[targetFolder] ?? [],
          },
        }))
      }

      setIsReferensiSelected(true)
      setSelectedJenis(result.jenis || targetJenis)
      setSelectedFolder(result.folder || targetFolder)
      setSelectedFileUrl('')
      setNewReferensiFolderInput('')
      setShowNewReferensiFolderForm(false)
      setReferensiStatusMsg(
        `Folder template Referensi "${result.folder || targetFolder}" berhasil dibuat.`
      )
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat folder template Referensi')
    } finally {
      setCreatingReferensiFolder(false)
    }
  }

  function handleTriggerImportDocx() {
    if (isReferensiSelected && folderOptions.length === 0) {
      setShowNewReferensiFolderForm(true)
      alert('Buat folder template Referensi terlebih dahulu sebelum mengimpor file .docx.')
      return
    }
    if (!isReferensiSelected && folderOptions.length === 0) {
      setNewJenisInput(selectedJenis)
      setShowNewFolderForm(true)
      alert(
        `Buat folder untuk jenis dokumen "${selectedJenis}" terlebih dahulu sebelum mengimpor file .docx.`
      )
      return
    }
    fileUploadInputRef.current?.click()
  }

  async function handleImportFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return

    if (!canManage) {
      alert('Akses ditolak: hanya peran DEV atau Admin yang dapat mengimpor template.')
      e.target.value = ''
      return
    }
    if (!apiBaseUrl) {
      alert('Atur URL Server PDF / Tunnel terlebih dahulu untuk mengimpor file template.')
      e.target.value = ''
      return
    }

    const targetJenis = isReferensiSelected
      ? referensiTreeKey || 'Referensi'
      : resolvedJenisKey || 'Umum'
    const targetFolder = selectedFolder || 'Default'

    try {
      setUploadingFiles(true)
      let latestTree: TemplateTree | null = null
      let lastUploadedUrl = ''

      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) {
          alert(`File "${file.name}" dilewati karena bukan format .docx`)
          continue
        }

        const buffer = await file.arrayBuffer()
        const res = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          headers: buildApiHeaders(
            apiBaseUrl,
            {
              'Content-Type': 'application/octet-stream',
              'X-Jenis': encodeURIComponent(targetJenis),
              'X-Folder': encodeURIComponent(targetFolder),
              'X-Filename': encodeURIComponent(file.name),
            },
            authToken
          ),
          body: buffer,
        })

        const result = await res.json()
        if (!res.ok) {
          throw new Error(result.error || `Gagal mengunggah ${file.name}`)
        }
        if (result.tree) latestTree = normalizeServerTree(result.tree, apiBaseUrl)
        if (result.url) {
          lastUploadedUrl = result.url.startsWith('/') ? `${apiBaseUrl}${result.url}` : result.url
        }
      }

      // Template bernama sama bisa saja diganti: buang cache agar versi terbaru yang dipakai
      invalidateTemplateCache()
      if (latestTree) setTemplateTree(latestTree)
      if (lastUploadedUrl) setSelectedFileUrl(lastUploadedUrl)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal mengimpor file template')
    } finally {
      setUploadingFiles(false)
      e.target.value = ''
    }
  }

  const fileListKey = useMemo(() => fileList.map((f) => f.url).join('|'), [fileList])

  useEffect(() => {
    if (fileList.length === 0) {
      setFolderPlaceholders([])
      setPlaceholderUsage({})
      setFilePlaceholdersByDoc({})
      return
    }

    let cancelled = false
    Promise.all([
      extractFolderPlaceholders(fileList),
      Promise.all(
        fileList.map(async (item) => {
          try {
            const single = await extractFolderPlaceholders([item])
            return [item.url, single.allKeys] as const
          } catch {
            return [item.url, [] as string[]] as const
          }
        })
      ),
    ])
      .then(([{ allKeys, keyToFiles }, perDocPairs]) => {
        if (!cancelled) {
          setFolderPlaceholders(allKeys)
          setPlaceholderUsage(keyToFiles)
          const mapByDoc: Record<string, string[]> = {}
          for (const [url, keys] of perDocPairs) {
            mapByDoc[url] = keys
          }
          setFilePlaceholdersByDoc(mapByDoc)
        }
      })
      .catch((err) => {
        console.warn('Tidak dapat membaca placeholder folder:', err)
        if (!cancelled) {
          setFolderPlaceholders([])
          setPlaceholderUsage({})
          setFilePlaceholdersByDoc({})
        }
      })

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileListKey, templateVersion])

  useEffect(() => {
    if (!activeFile?.url) {
      setPreviewMode('text')
      return
    }

    let cancelled = false
    let generatedObjectUrl: string | null = null
    const abortController = new AbortController()

    const timer = setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: '',
          customValues: effectiveCustomValues,
        })

        const docxBlob = await renderDocx(activeFile.url, data, activeProjectCount)
        if (cancelled) return

        if (apiBaseUrl) {
          try {
            const res = await fetch(`${apiBaseUrl}/api/preview-pdf`, {
              method: 'POST',
              headers: buildApiHeaders(
                apiBaseUrl,
                { 'Content-Type': 'application/octet-stream' },
                authToken
              ),
              body: docxBlob,
              signal: abortController.signal,
            })

            if (res.ok) {
              const pdfBlob = await res.blob()
              if (cancelled) return

              generatedObjectUrl = URL.createObjectURL(pdfBlob)
              setPdfBlobData(pdfBlob)
              setPdfUrl(generatedObjectUrl)
              setApiConnected(true)

              const renderedCleanCanvas = await renderPdfToCleanCanvas(
                pdfBlob,
                showAllPages
              ).catch(() => false)
              if (cancelled) return

              if (renderedCleanCanvas) {
                setPreviewMode('pdf-canvas')
                return
              }

              const currentPaperWidth = paperRef.current?.clientWidth || 360
              setPdfFrameHeight(Math.round(currentPaperWidth * 1.414))
              setPreviewMode('pdf-iframe')
              return
            }
          } catch {
            // Lanjut ke fallback HTML jika server lokal / tunnel sedang offline
          }
          if (cancelled) return
        }

        setPdfBlobData(null)
        setTotalPdfPages(0)
        const root = docxRootRef.current
        if (!root) return

        const { blob: previewableBlob, floatingImages } = await prepareDocxForPreview(docxBlob)
        if (cancelled) return

        const tempContainer = document.createElement('div')
        await renderAsync(previewableBlob, tempContainer, undefined, {
          className: 'docx-viewer',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          experimental: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
        })

        if (cancelled) return

        const sectionEl = tempContainer.querySelector('section.docx-viewer') as HTMLElement | null

        if (sectionEl && floatingImages.length > 0) {
          const renderedSrcs = new Set(
            Array.from(sectionEl.querySelectorAll('img')).map((img) => img.getAttribute('src') || '')
          )

          const padLeft = parseFloat(sectionEl.style.paddingLeft || '72') || 72
          const padTop = parseFloat(sectionEl.style.paddingTop || '72') || 72

          for (const item of floatingImages) {
            if (renderedSrcs.has(item.dataUrl)) continue

            const overlayImg = document.createElement('img')
            overlayImg.src = item.dataUrl
            overlayImg.alt = ''
            overlayImg.style.position = 'absolute'
            overlayImg.style.width = `${item.widthPx}px`
            overlayImg.style.height = `${item.heightPx}px`
            overlayImg.style.pointerEvents = 'none'
            overlayImg.style.zIndex = item.behindDoc ? '1' : '5'

            const leftBase = item.relH === 'page' ? 0 : padLeft
            const topBase = item.relV === 'page' ? 0 : padTop
            overlayImg.style.left = `${Math.max(0, leftBase + item.leftPx)}px`
            overlayImg.style.top = `${Math.max(0, topBase + item.topPx)}px`

            sectionEl.appendChild(overlayImg)
          }
        }

        const imgs = Array.from(tempContainer.querySelectorAll('img'))
        await Promise.all(
          imgs.map((img) =>
            img.complete
              ? Promise.resolve()
              : new Promise<void>((resolve) => {
                  img.onload = () => resolve()
                  img.onerror = () => resolve()
                })
          )
        )

        if (cancelled) return

        root.replaceChildren(...Array.from(tempContainer.childNodes))
        setPreviewMode('docx-html')
        requestAnimationFrame(() => {
          if (!cancelled) recalculateDocxLayout()
        })
      } catch (err) {
        console.error('Gagal memuat template docx:', err)
        if (!cancelled) setPreviewMode('text')
      } finally {
        if (!cancelled) setIsRenderingPreview(false)
      }
    }, PREVIEW_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
      abortController.abort()
      if (generatedObjectUrl) {
        URL.revokeObjectURL(generatedObjectUrl)
      }
    }
  }, [
    activeFile?.url,
    project,
    tanggalPanjang,
    effectiveCustomValues,
    activeProjectCount,
    apiBaseUrl,
    authToken,
    showAllPages,
    recalculateDocxLayout,
    templateVersion,
    renderPdfToCleanCanvas,
  ])

  function handleCustomChange(key: string, value: string) {
    setHasUnsavedChanges(true)
    setCustomValues((prev) => ({ ...prev, [key]: value }))
    setScopedDrafts((prev) => ({
      ...prev,
      [activeScopeKey]: {
        ...(prev[activeScopeKey] ?? {}),
        [key]: value,
      },
    }))
  }

  function handleResetForm() {
    const targetKeys =
      activeScopeKeysForProgress.length > 0 ? activeScopeKeysForProgress : allCombinedPlaceholders
    if (targetKeys.length === 0) return
    setCustomValues((prev) => {
      const next = { ...prev }
      for (const key of targetKeys) {
        delete next[key]
      }
      return next
    })
    setScopedDrafts((prev) => {
      const nextScope = { ...(prev[activeScopeKey] ?? {}) }
      for (const key of targetKeys) {
        delete nextScope[key]
      }
      return {
        ...prev,
        [activeScopeKey]: nextScope,
      }
    })
    setHasUnsavedChanges(false)
    setLastSavedTime('')
  }

  async function handleDownloadDocx() {
    if (!activeFile?.url) return
    try {
      setLoadingDocx(true)
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: '',
        customValues: effectiveCustomValues,
      })

      const blob = await renderDocx(activeFile.url, data, activeProjectCount)
      downloadBlob(blob, `${activeFile.name}.docx`)
      captureDocumentSnapshot('docx')
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat file Word')
    } finally {
      setLoadingDocx(false)
    }
  }

  async function handleDownloadAllZip() {
    if (fileList.length === 0) return
    try {
      setLoadingBatchZip(true)
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: '',
        customValues: effectiveCustomValues,
      })

      const renderedItems: Array<{ filename: string; blob: Blob }> = []

      for (const file of fileList) {
        const blob = await renderDocx(file.url, data, activeProjectCount)
        renderedItems.push({
          filename: `${file.name}.docx`,
          blob,
        })
      }

      const zipBlob = await createZipFromBlobs(renderedItems)
      const safeFolder = selectedFolder.replace(/[/\\?%*:|"<>]/g, '-')
      downloadBlob(zipBlob, `${selectedJenis} - ${safeFolder} (${fileList.length} dokumen).zip`)
      captureDocumentSnapshot('zip')
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat arsip ZIP folder')
    } finally {
      setLoadingBatchZip(false)
    }
  }

  function handleSavePdf() {
    if (pdfBlobData && activeFile) {
      downloadBlob(pdfBlobData, `${activeFile.name}.pdf`)
      captureDocumentSnapshot('pdf')
      return
    }
    window.print()
    captureDocumentSnapshot('pdf')
  }

  function handlePrint() {
    if (previewMode === 'pdf-iframe' && pdfIframeRef.current?.contentWindow) {
      pdfIframeRef.current.contentWindow.focus()
      pdfIframeRef.current.contentWindow.print()
      captureDocumentSnapshot('print')
      return
    }
    if (pdfUrl && previewMode === 'pdf-canvas') {
      const printWin = window.open(pdfUrl, '_blank')
      if (printWin) {
        printWin.addEventListener('load', () => {
          printWin.focus()
          printWin.print()
          captureDocumentSnapshot('print')
        })
        return
      }
    }
    window.print()
    captureDocumentSnapshot('print')
  }

  const displayDocTitle = (activeFile?.name || 'DOKUMEN').toUpperCase()
  const fallbackTemplateFn =
    activeFile?.name && templates && Object.prototype.hasOwnProperty.call(templates, activeFile.name)
      ? templates[activeFile.name as TemplateName]
      : undefined

  function renderFieldItem(key: string) {
    const usedInCount = placeholderUsage[key]?.length ?? 1
    const val = effectiveCustomValues[key] ?? ''
    const isFilled = val.trim().length > 0
    const useTextarea = isLongFieldKey(key) || val.includes('\n')
    const inputId = `${isReferensiSelected ? 'ref' : 'dyn'}-${key}`

    return (
      <div
        key={key}
        style={{
          padding: '7px 9px',
          borderRadius: 8,
          border: isFilled ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid var(--bd)',
          background: isFilled ? 'rgba(16, 185, 129, 0.03)' : 'var(--sf)',
        }}
      >
        <label
          htmlFor={inputId}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            marginBottom: 4,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: isFilled ? '#10b981' : 'var(--in)',
                flexShrink: 0,
              }}
            />
            <span style={{ fontWeight: 600 }}>{formatPlaceholderLabel(key)}</span>
            {!isReferensiSelected && fileList.length > 1 && (
              <span style={{ fontSize: 10.5, color: 'var(--mut)', fontWeight: 400 }}>
                ({usedInCount}/{fileList.length})
              </span>
            )}
          </span>
          <code style={{ fontSize: 10, opacity: 0.65, flexShrink: 0 }}>{`{${key}}`}</code>
        </label>

        {useTextarea ? (
          <textarea
            id={inputId}
            className="dok-textarea"
            rows={2}
            placeholder={`Masukkan ${formatPlaceholderLabel(key).toLowerCase()}...`}
            value={val}
            onChange={(e) => handleCustomChange(key, e.target.value)}
          />
        ) : (
          <input
            id={inputId}
            placeholder={`Masukkan ${formatPlaceholderLabel(key).toLowerCase()}...`}
            value={val}
            onChange={(e) => handleCustomChange(key, e.target.value)}
          />
        )}
      </div>
    )
  }

  return (
    <section id="dokumen" className={active ? 'on' : undefined}>
      <style>{`
        .dok-three-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
          align-items: start;
        }
        @media (max-width: 1180px) {
          .dok-three-grid {
            grid-template-columns: 1fr;
          }
        }
        .dok-sync-card {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }
        .dok-ref-scroll {
          display: flex;
          flex-direction: column;
          gap: 9px;
          overflow-y: auto;
          padding-right: 4px;
        }
        .dok-doc-pill-list {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .dok-doc-pill {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: 100%;
          padding: 6px 9px;
          border-radius: 7px;
          border: 1px solid var(--bd);
          background: var(--sf);
          color: inherit;
          cursor: pointer;
          text-align: left;
          font-size: 11.5px;
        }
        .dok-doc-pill.on {
          border-color: var(--ac);
          background: var(--acs);
          font-weight: 600;
        }
        .dok-textarea {
          width: 100%;
          min-height: 64px;
          padding: 8px 10px;
          border: 1px solid var(--in);
          border-radius: 8px;
          background: var(--sf);
          color: var(--ink);
          font: inherit;
          line-height: 1.4;
          resize: vertical;
        }
        .dok-textarea:focus {
          outline: 2px solid var(--ac);
          outline-offset: -1px;
        }
        .dok-stable-paper {
          background: #e5e7eb !important;
          padding: 6px !important;
          margin: 0 !important;
          border-radius: 8px !important;
          width: 100%;
        }
        .docx-preview-stage .docx-wrapper {
          background: transparent !important;
          padding: 0 !important;
          display: block !important;
        }
        .docx-preview-stage section.docx-viewer {
          position: relative !important;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14) !important;
          border: none !important;
          margin: 0 0 10px 0 !important;
          background: #ffffff !important;
          color: #000000 !important;
        }
        .docx-preview-stage section.docx-viewer:last-child {
          margin-bottom: 0 !important;
        }
        .docx-preview-stage section.docx-viewer table {
          border-collapse: collapse;
        }
        .docx-preview-stage section.docx-viewer img,
        .docx-preview-stage section.docx-viewer svg {
          max-width: none !important;
        }
      `}</style>

      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Generate Dokumen</h1>
          <div className="sub">Muat template, isi placeholder, lalu pratinjau, cetak, atau unduh dokumen.</div>
        </div>

        {session && (
          <div className="row noprint" style={{ gap: 8, alignItems: 'center' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: 'var(--sf)',
                border: '1px solid var(--bd)',
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: apiConnected ? '#10b981' : '#94a3b8',
                }}
              />
              {session.username} · {session.role.toUpperCase()}
            </span>
          </div>
        )}
      </div>

      <div className="dok-three-grid">
        <div className="card pad dok-sync-card" style={{ gap: 14 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <b>1. Load Dokumen</b>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {canManage && (
                  <button
                    type="button"
                    className="btn o"
                    style={{
                      padding: '4px 9px',
                      fontSize: 11.5,
                      minHeight: 'auto',
                      borderColor: apiConnected ? 'var(--ac)' : undefined,
                    }}
                    onClick={() => {
                      setApiUrlInput(apiBaseUrl)
                      setShowApiConfig((v) => !v)
                    }}
                    title="Atur URL Server PDF / Tunnel"
                  >
                    {apiConnected ? '● Server' : '○ Server'}
                  </button>
                )}
                {canManage && (
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                    onClick={() => {
                      if (isReferensiSelected) {
                        setShowNewReferensiFolderForm((v) => !v)
                        setShowNewFolderForm(false)
                      } else {
                        setNewJenisInput(selectedJenis)
                        setShowNewFolderForm((v) => !v)
                      }
                    }}
                  >
                    {(isReferensiSelected ? showNewReferensiFolderForm : showNewFolderForm)
                      ? 'Tutup'
                      : '+ Folder'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => loadTemplatesFromServer()}
                  disabled={isScanningFolders}
                  title="Muat ulang daftar folder & file"
                >
                  {isScanningFolders ? '...' : 'Refresh'}
                </button>
              </div>
            </div>

            {canManage && showApiConfig && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: '1px solid var(--ac)',
                  background: 'var(--acs)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>URL Server PDF / Tunnel</div>
                <input
                  placeholder="Contoh: http://localhost:3001 atau URL tunnel"
                  value={apiUrlInput}
                  onChange={(e) => setApiUrlInput(e.target.value)}
                />
                <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => setShowApiConfig(false)}
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '5px 12px', fontSize: 12, minHeight: 'auto' }}
                    onClick={handleSaveApiConfig}
                  >
                    Simpan URL
                  </button>
                </div>
              </div>
            )}

            {canManage && showNewFolderForm && !isReferensiSelected && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: '1px solid var(--ac)',
                  background: 'var(--acs)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>Buat Jenis / Folder Dokumen Baru</div>
                <div>
                  <label htmlFor="newJenis" style={{ fontSize: 12 }}>
                    Jenis dokumen (pilih atau ketik baru)
                  </label>
                  <input
                    id="newJenis"
                    list="jenisSuggestions"
                    placeholder="Contoh: CV, Invoice, Surat Keterangan..."
                    value={newJenisInput}
                    onChange={(e) => setNewJenisInput(e.target.value)}
                  />
                  <datalist id="jenisSuggestions">
                    {jenisOptions.map((j) => (
                      <option key={j} value={j} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="newFolder" style={{ fontSize: 12 }}>
                    Nama folder dokumen
                  </label>
                  <input
                    id="newFolder"
                    placeholder="Contoh: Kwitansi, Slip Gaji, Monthly Certificate..."
                    value={newFolderInput}
                    onChange={(e) => setNewFolderInput(e.target.value)}
                  />
                </div>
                <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '6px 12px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => setShowNewFolderForm(false)}
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '6px 14px', fontSize: 12, minHeight: 'auto' }}
                    onClick={handleCreateFolder}
                    disabled={creatingFolder}
                  >
                    {creatingFolder ? 'Menyimpan...' : 'Simpan Folder'}
                  </button>
                </div>
              </div>
            )}

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--mut)', marginBottom: 6 }}>
                Jenis Dokumen
              </div>
              <div className="grid2">
                {jenisOptions
                  .filter((j) => j.toLowerCase() !== 'referensi')
                  .map((jenis) => {
                    const matchedKey =
                      Object.keys(templateTree).find(
                        (k) => k.toLowerCase() === jenis.toLowerCase()
                      ) ?? jenis
                    const folderCount = Object.keys(templateTree[matchedKey] ?? {}).length
                    const isSelected =
                      !isReferensiSelected &&
                      jenis.toLowerCase() === selectedJenis.toLowerCase()
                    return (
                      <button
                        key={jenis}
                        type="button"
                        className={`btn ${isSelected ? 'on' : 'o'}`}
                        style={{
                          minHeight: 42,
                          padding: '6px 10px',
                          textAlign: 'left',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 13,
                        }}
                        onClick={() => handleSelectJenis(jenis)}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {jenis}
                        </span>
                        <span style={{ fontSize: 11, opacity: 0.72, fontWeight: 500, flexShrink: 0 }}>
                          {folderCount}
                        </span>
                      </button>
                    )
                  })}

                <button
                  type="button"
                  className={`btn ${isReferensiSelected ? 'on' : 'o'}`}
                  style={{
                    minHeight: 42,
                    padding: '6px 10px',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    fontSize: 13,
                  }}
                  onClick={handleSelectReferensiJenis}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Referensi
                  </span>
                  <span style={{ fontSize: 11, opacity: 0.72, fontWeight: 500, flexShrink: 0 }}>
                    {referensiFolderCount}
                  </span>
                </button>
              </div>
            </div>

            <div>
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}
              >
                <label htmlFor="dFolder" style={{ marginBottom: 0 }}>
                  {isReferensiSelected ? 'Folder Template Referensi' : 'Folder Dokumen'}
                </label>

                {isReferensiSelected && canManage && (
                  <button
                    type="button"
                    className="btn o"
                    style={{
                      padding: '3px 9px',
                      fontSize: 11.5,
                      minHeight: 'auto',
                      borderColor: 'var(--ac)',
                    }}
                    onClick={() => setShowNewReferensiFolderForm((v) => !v)}
                  >
                    {showNewReferensiFolderForm ? 'Tutup' : '+ Buat Folder'}
                  </button>
                )}
              </div>

              {isReferensiSelected && canManage && showNewReferensiFolderForm && (
                <form
                  onSubmit={handleCreateReferensiFolder}
                  style={{
                    padding: 10,
                    marginBottom: 8,
                    borderRadius: 9,
                    border: '1px solid var(--ac)',
                    background: 'var(--acs)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600 }}>
                    Buat Folder Template Referensi Baru
                  </div>
                  <input
                    type="text"
                    placeholder="Contoh: Team Leader, Ahli Jembatan..."
                    value={newReferensiFolderInput}
                    onChange={(e) => setNewReferensiFolderInput(e.target.value)}
                    autoFocus
                  />
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 11.5, minHeight: 'auto' }}
                      onClick={() => {
                        setShowNewReferensiFolderForm(false)
                        setNewReferensiFolderInput('')
                      }}
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      className="btn"
                      style={{ padding: '4px 12px', fontSize: 11.5, minHeight: 'auto' }}
                      disabled={creatingReferensiFolder || !newReferensiFolderInput.trim()}
                    >
                      {creatingReferensiFolder ? 'Menyimpan...' : 'Simpan Folder'}
                    </button>
                  </div>
                </form>
              )}

              <select
                id="dFolder"
                value={selectedFolder}
                onChange={(e) => handleSelectFolder(e.target.value)}
              >
                {folderOptions.length === 0 ? (
                  <option value="">
                    {isReferensiSelected
                      ? '(Belum ada folder template Referensi)'
                      : `(Belum ada folder untuk ${selectedJenis})`}
                  </option>
                ) : (
                  folderOptions.map((folder) => {
                    const ownerJenis =
                      isReferensiSelected && referensiTreeKey ? referensiTreeKey : resolvedJenisKey
                    const count = templateTree[ownerJenis]?.[folder]?.length ?? 0
                    return (
                      <option key={folder} value={folder}>
                        {folder} ({count} file)
                      </option>
                    )
                  })
                )}
              </select>
            </div>

            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {isReferensiSelected
                    ? `File Template Referensi (${fileList.length})`
                    : `File Template (${fileList.length})`}
                </span>
                {canManage && (
                  <>
                    <input
                      ref={fileUploadInputRef}
                      type="file"
                      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      multiple
                      style={{ display: 'none' }}
                      onChange={handleImportFiles}
                    />
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleTriggerImportDocx}
                      disabled={uploadingFiles}
                    >
                      {uploadingFiles ? 'Mengimpor...' : '+ Impor .docx'}
                    </button>
                  </>
                )}
              </div>

              {fileList.length > 5 && (
                <input
                  type="search"
                  placeholder="Cari nama file dalam folder..."
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  style={{ minHeight: 36, fontSize: 13, marginBottom: 8 }}
                />
              )}

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {filteredFileList.length === 0 ? (
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--mut)',
                      padding: '14px 12px',
                      border: '1px dashed var(--in)',
                      borderRadius: 8,
                      textAlign: 'center',
                    }}
                  >
                    {fileList.length === 0 ? (
                      <>
                        {isReferensiSelected ? (
                          folderOptions.length === 0 ? (
                            <>
                              Belum ada folder template <b>Referensi</b>.
                              {canManage && (
                                <>
                                  {' '}
                                  Klik <b>+ Buat Folder</b> lalu <b>+ Impor .docx</b> untuk
                                  menambahkan template dokumen referensi.
                                </>
                              )}
                            </>
                          ) : (
                            <>
                              Folder template <b>{selectedFolder || 'Referensi'}</b> masih kosong.
                              {canManage && (
                                <>
                                  {' '}
                                  Klik <b>+ Impor .docx</b> untuk menambahkan template dokumen
                                  referensi.
                                </>
                              )}
                            </>
                          )
                        ) : folderOptions.length === 0 ? (
                          <>
                            Belum ada folder untuk <b>{selectedJenis}</b>.
                            {canManage && (
                              <>
                                {' '}
                                Klik <b>+ Folder</b> lalu <b>+ Impor .docx</b> untuk menambahkan
                                template {selectedJenis}.
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            Folder <b>{selectedFolder || 'ini'}</b> masih kosong.
                            {canManage && (
                              <>
                                {' '}
                                Klik <b>+ Impor .docx</b> untuk menambahkan template.
                              </>
                            )}
                          </>
                        )}
                      </>
                    ) : (
                      <>Tidak ada file yang cocok dengan &ldquo;{fileSearch}&rdquo;.</>
                    )}
                  </div>
                ) : (
                  filteredFileList.map((file) => {
                    const realIdx = fileList.findIndex((f) => f.url === file.url)
                    const isSelected = activeFile?.url === file.url
                    return (
                      <button
                        key={file.url}
                        type="button"
                        onClick={() => setSelectedFileUrl(file.url)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: 8,
                          border: isSelected ? '1.5px solid var(--ac)' : '1px solid var(--bd)',
                          background: isSelected ? 'var(--acs)' : 'transparent',
                          color: 'inherit',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 13,
                          fontWeight: isSelected ? 600 : 400,
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {realIdx + 1}. {file.name}
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: isSelected ? 'var(--ac)' : 'var(--th)',
                            color: isSelected ? 'var(--acx)' : 'var(--mut)',
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          {isSelected ? 'Aktif' : '.docx'}
                        </span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="card pad dok-sync-card" style={{ gap: 10 }}>
          <div
            ref={middleCardHeaderRef}
            className="row"
            style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}
          >
            <div>
              <b>{isReferensiSelected ? '2. Program Referensi' : '2. Input Placeholder'}</b>
              <div style={{ fontSize: 11, color: 'var(--mut)', marginTop: 2 }}>
                {hasUnsavedChanges ? (
                  <span style={{ color: '#d97706', fontWeight: 600 }}>
                    ● Perubahan belum disimpan
                  </span>
                ) : lastSavedTime ? (
                  <span style={{ color: '#059669', fontWeight: 600 }}>
                    ✓ Tersimpan ({lastSavedTime})
                  </span>
                ) : (
                  <span>Auto-tersimpan per tab</span>
                )}
              </div>
            </div>

            <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {activeScopeKeysForProgress.length > 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
                  {filledCount}/{activeScopeKeysForProgress.length} ({progressPct}%)
                </span>
              )}
              {filledCount > 0 && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={handleResetForm}
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 11px', fontSize: 11.5, minHeight: 'auto' }}
                onClick={handleSavePlaceholdersNow}
              >
                Simpan
              </button>
            </div>
          </div>

          <div
            className="dok-ref-scroll"
            style={{ maxHeight: `${middleScrollMaxHeight}px` }}
          >
            {activeScopeKeysForProgress.length > 0 && (
              <div
                style={{
                  height: 5,
                  borderRadius: 999,
                  background: 'var(--bd)',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    width: `${progressPct}%`,
                    height: '100%',
                    background: 'var(--ac)',
                    transition: 'width 0.2s ease',
                  }}
                />
              </div>
            )}

            {isInvoiceSelected && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 9,
                  borderRadius: 9,
                  border: '1px solid var(--ac)',
                  background: 'var(--acs)',
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                    Data Spreadsheet (.xlsx / .csv)
                  </span>
                  <input
                    ref={excelUploadInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    style={{ display: 'none' }}
                    onChange={handleImportExcelSpreadsheet}
                  />
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '4px 10px', fontSize: 11.5, minHeight: 'auto' }}
                    onClick={() => excelUploadInputRef.current?.click()}
                  >
                    {invoiceWorkbook ? 'Ganti Excel' : '+ Import Excel'}
                  </button>
                </div>

                {invoiceWorkbook && (
                  <>
                    <div style={{ fontSize: 11, color: 'var(--mut)' }}>
                      File: <b>{invoiceWorkbook.fileName}</b>
                    </div>

                    <div className="grid2" style={{ gap: 6 }}>
                      <div>
                        <label htmlFor="invoiceSheetSelect" style={{ fontSize: 11, marginBottom: 3 }}>
                          Pilih Sheet
                        </label>
                        <select
                          id="invoiceSheetSelect"
                          value={selectedInvoiceSheet}
                          onChange={(e) => handleSelectInvoiceSheet(e.target.value)}
                        >
                          {invoiceWorkbook.sheetNames.map((s) => (
                            <option key={s} value={s}>
                              {s} ({invoiceWorkbook.rowsBySheet[s]?.length ?? 0})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="invoiceRowSelect" style={{ fontSize: 11, marginBottom: 3 }}>
                          Pilih Baris Data
                        </label>
                        <select
                          id="invoiceRowSelect"
                          value={selectedInvoiceRowIdx}
                          onChange={(e) => {
                            const idx = Number(e.target.value)
                            setSelectedInvoiceRowIdx(idx)
                            const chosen = activeInvoiceRows[idx]
                            const sheetAgg =
                              invoiceWorkbook.aggregatedBySheet[selectedInvoiceSheet] ?? {}
                            if (chosen) {
                              applyInvoicePlaceholders({
                                ...sheetAgg,
                                ...chosen.placeholders,
                              })
                            }
                          }}
                        >
                          {activeInvoiceRows.length === 0 ? (
                            <option value={0}>(Tidak ada baris data)</option>
                          ) : (
                            activeInvoiceRows.map((r, i) => (
                              <option key={r.rowIndex} value={i}>
                                {r.label}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    </div>

                    {activeInvoiceRows.length > 0 && activeFile && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 10px', fontSize: 11.5, minHeight: 'auto' }}
                        onClick={handleBatchGenerateInvoiceRowsZip}
                        disabled={isBatchGeneratingRows}
                      >
                        {isBatchGeneratingRows
                          ? 'Membuat ZIP...'
                          : `Generate Semua (${activeInvoiceRows.length} Baris) ke .zip`}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            {!isReferensiSelected && fileList.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: 9,
                  borderRadius: 9,
                  border: '1px solid var(--bd)',
                  background: 'var(--sf)',
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--mut)' }}>
                    Daftar Dokumen ({fileList.length})
                  </span>
                  <button
                    type="button"
                    className={`btn ${showAllFolderFieldsInCv ? 'on' : 'o'}`}
                    style={{ padding: '2px 8px', fontSize: 11, minHeight: 'auto' }}
                    onClick={() => setShowAllFolderFieldsInCv((v) => !v)}
                  >
                    {showAllFolderFieldsInCv ? 'Per Dokumen' : `Semua (${allCombinedPlaceholders.length})`}
                  </button>
                </div>

                <div className="dok-doc-pill-list">
                  {fileList.map((docItem, idx) => {
                    const isCurrentDoc = !showAllFolderFieldsInCv && activeFile?.url === docItem.url
                    const docKeys = filePlaceholdersByDoc[docItem.url] ?? []
                    const docFilled = docKeys.filter(
                      (k) => (effectiveCustomValues[k] ?? '').trim().length > 0
                    ).length

                    return (
                      <button
                        key={docItem.url}
                        type="button"
                        className={`dok-doc-pill ${isCurrentDoc ? 'on' : ''}`}
                        onClick={() => {
                          setShowAllFolderFieldsInCv(false)
                          setSelectedFileUrl(docItem.url)
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {idx + 1}. {docItem.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: 'var(--mut)', flexShrink: 0 }}>
                          {docFilled}/{docKeys.length}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {isReferensiSelected && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 9,
                  borderRadius: 9,
                  border: '1px solid var(--bd)',
                  background: 'var(--sf)',
                }}
              >
                <div>
                  <label htmlFor="skkSourceSelect" style={{ fontSize: 11.5, marginBottom: 4 }}>
                    Folder Dokumen Sumber SKK
                  </label>
                  <select
                    id="skkSourceSelect"
                    value={selectedSkkSourceFolder}
                    onChange={(e) => setSelectedSkkSourceFolder(e.target.value)}
                  >
                    {allDocumentFolders.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '6px 11px', fontSize: 12, minHeight: 'auto' }}
                    onClick={handleExtractSkkFromActiveFolder}
                    disabled={isExtractingSkk || activeSkkSourceFiles.length === 0}
                  >
                    {isExtractingSkk ? 'Mengambil SKK...' : 'Ambil Data SKK'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '6px 11px', fontSize: 12, minHeight: 'auto' }}
                    onClick={handleBuatReferensi}
                    disabled={isBuildingReferensi || (!skkSummary && activeProjectCount === 0)}
                  >
                    {isBuildingReferensi ? 'Membuat...' : 'Buat Referensi'}
                  </button>
                </div>

                {skkSummary && (
                  <div
                    style={{
                      fontSize: 11.5,
                      padding: '7px 9px',
                      borderRadius: 7,
                      border: '1px solid var(--bd)',
                      background: skkSummary.memenuhiMinimal4Tahun
                        ? 'rgba(16, 185, 129, 0.08)'
                        : 'rgba(245, 158, 11, 0.1)',
                    }}
                  >
                    <div>
                      Terisi <b>{populatedProjectIndices.length} proyek</b> dari{' '}
                      <b>{skkSummary.items.length} dokumen</b> (rentang{' '}
                      <b>{skkSummary.rentangTahun}</b>) · Masa kerja efektif:{' '}
                      <b>{skkSummary.totalTahunEfektif} tahun</b> (min. 4 tahun; jumlah mentah{' '}
                      {skkSummary.totalTahun} tahun, periode yang tumpang tindih tidak dihitung ganda) —{' '}
                      <b>
                        {skkSummary.memenuhiMinimal4Tahun
                          ? 'Memenuhi'
                          : `Kurang ${skkSummary.kekuranganTahun} tahun`}
                      </b>
                    </div>
                    {droppedEmptyOrExcessSkkCount > 0 && (
                      <div style={{ marginTop: 3, color: '#b45309' }}>
                        {droppedEmptyOrExcessSkkCount} data SKK kosong/berlebih disaring agar tidak
                        menghasilkan baris kosong.
                      </div>
                    )}
                    {skkErrors.length > 0 && (
                      <div style={{ marginTop: 3, color: '#dc2626' }}>
                        Gagal dibaca: {skkErrors.map((e) => e.fileName).join(', ')}
                      </div>
                    )}
                  </div>
                )}

                {referensiStatusMsg && (
                  <div style={{ fontSize: 11.5, color: 'var(--mut)' }}>{referensiStatusMsg}</div>
                )}
              </div>
            )}

            {activeScopeKeysForProgress.length > 3 && (
              <input
                type="search"
                placeholder="Cari placeholder atau nilai..."
                value={placeholderFilter}
                onChange={(e) => setPlaceholderFilter(e.target.value)}
                style={{ minHeight: 34, fontSize: 12.5 }}
              />
            )}

            {generalPlaceholders.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--mut)' }}>
                  {!isReferensiSelected && activeFile && !showAllFolderFieldsInCv
                    ? `Field ${activeFile.name} (${generalPlaceholders.length})`
                    : `Data Utama & Personil (${generalPlaceholders.length})`}
                </div>
                {generalPlaceholders.map((key) => renderFieldItem(key))}
              </div>
            )}

            {groupedProjectPlaceholders.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--mut)' }}>
                  Detail Pengalaman Proyek ({groupedProjectPlaceholders.length} Terisi)
                </div>
                {groupedProjectPlaceholders.map((group) => {
                  const isExpanded =
                    expandedProjectIndex === group.index || Boolean(placeholderFilter.trim())
                  const titlePreview =
                    effectiveCustomValues[`nama_proyek_${group.index}`]?.trim() ||
                    `Proyek #${group.index}`
                  const locPreview =
                    effectiveCustomValues[`lokasi_proyek_${group.index}`]?.trim() || ''

                  return (
                    <div
                      key={group.index}
                      style={{
                        border: '1px solid var(--bd)',
                        borderRadius: 8,
                        overflow: 'hidden',
                        background: 'var(--sf)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedProjectIndex(isExpanded ? -1 : group.index)
                        }
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 9px',
                          background: isExpanded ? 'var(--acs)' : 'transparent',
                          border: 'none',
                          color: 'inherit',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {group.index}) {titlePreview}
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            color: 'var(--mut)',
                            fontWeight: 500,
                            flexShrink: 0,
                          }}
                        >
                          {locPreview ? `${locPreview} · ` : ''}
                          {isExpanded ? 'Tutup' : 'Edit'}
                        </span>
                      </button>

                      {isExpanded && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 7,
                            padding: 8,
                            borderTop: '1px solid var(--bd)',
                          }}
                        >
                          {group.keys.map((key) => renderFieldItem(key))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {generalPlaceholders.length === 0 &&
              groupedProjectPlaceholders.length === 0 &&
              !isReferensiSelected && (
                <div style={{ fontSize: 12.5, color: 'var(--mut)', padding: '4px 0' }}>
                  {activeScopeKeysForProgress.length === 0
                    ? 'Tidak ada placeholder {...} pada dokumen ini.'
                    : 'Tidak ada field yang cocok dengan filter.'}
                </div>
              )}
          </div>

          {activeScopeKeysForProgress.length > 0 && (
            <div
              ref={middleFooterRef}
              className="row noprint"
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                paddingTop: 10,
                borderTop: '1px solid var(--bd)',
              }}
            >
              <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
                {isReferensiSelected
                  ? 'Tab: Referensi'
                  : activeFile && !showAllFolderFieldsInCv
                    ? `Dok: ${activeFile.name}`
                    : `Tab: ${selectedJenis}`}
              </span>
              <button
                type="button"
                className="btn"
                style={{ minHeight: 34, padding: '0 14px', fontSize: 12 }}
                onClick={handleSavePlaceholdersNow}
              >
                Simpan Perubahan
              </button>
            </div>
          )}
        </div>

        <div ref={rightCardRef} className="card pad dok-sync-card" style={{ gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              className="row noprint"
              style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontWeight: 700,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={activeFile?.name}
                >
                  3. Preview, Print &amp; Download
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--mut)', marginTop: 2 }}>
                  {activeFile ? `${activeFile.name} · ` : ''}
                  {isRenderingPreview
                    ? 'Memperbarui...'
                    : totalPdfPages > 0
                      ? `${showAllPages ? totalPdfPages : Math.min(totalPdfPages, MAX_INITIAL_PREVIEW_PAGES)}/${totalPdfPages} hal`
                      : previewMode === 'pdf-canvas' || previewMode === 'pdf-iframe'
                        ? 'PDF Server'
                        : previewMode === 'docx-html'
                          ? 'Pratinjau Browser'
                          : 'Teks'}
                </div>
              </div>

              <div className="row" style={{ gap: 6, alignItems: 'center', flexShrink: 0 }}>
                {totalPdfPages > MAX_INITIAL_PREVIEW_PAGES && (
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '4px 8px', fontSize: 11.5, minHeight: 'auto' }}
                    onClick={() => setShowAllPages((v) => !v)}
                  >
                    {showAllPages ? `Ringkas (${MAX_INITIAL_PREVIEW_PAGES})` : `Semua (${totalPdfPages})`}
                  </button>
                )}

                {fileList.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 8px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => handleStepFile(-1)}
                      title="Dokumen sebelumnya"
                    >
                      ‹
                    </button>
                    <span style={{ fontSize: 12, color: 'var(--mut)' }}>
                      {activeFileIndex + 1}/{fileList.length}
                    </span>
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 8px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => handleStepFile(1)}
                      title="Dokumen berikutnya"
                    >
                      ›
                    </button>
                  </>
                )}
              </div>
            </div>

            <div
              ref={paperRef}
              className="paper dok-stable-paper"
              id="paper"
              style={{
                whiteSpace: previewMode === 'text' ? 'pre-wrap' : 'normal',
                overflowY: shouldScrollPreview ? 'auto' : 'hidden',
                overflowX: 'hidden',
                height: shouldScrollPreview
                  ? '680px'
                  : previewMode === 'docx-html'
                    ? previewHeight
                    : 'auto',
                minHeight: previewMode === 'pdf-iframe' ? `${pdfFrameHeight}px` : '220px',
                position: 'relative',
              }}
            >
              <div
                ref={pdfCanvasContainerRef}
                style={{
                  display: previewMode === 'pdf-canvas' ? 'block' : 'none',
                  width: '100%',
                }}
              />

              {previewMode === 'pdf-iframe' && pdfUrl && (
                <iframe
                  ref={pdfIframeRef}
                  src={`${pdfUrl}#toolbar=0&navpanes=0&scrollbar=0&view=Fit`}
                  title="Pratinjau PDF"
                  style={{
                    display: 'block',
                    width: '100%',
                    height: `${pdfFrameHeight}px`,
                    border: 'none',
                  }}
                />
              )}

              <div
                className="docx-preview-stage"
                style={{
                  display: previewMode === 'docx-html' ? 'block' : 'none',
                  transformOrigin: 'top left',
                  transform: `scale(${previewScale})`,
                }}
              >
                <div ref={docxRootRef} />
              </div>

              {previewMode === 'text' && (
                <div
                  style={{
                    background: '#ffffff',
                    color: '#000000',
                    padding: 16,
                    borderRadius: 4,
                  }}
                >
                  <h2>{displayDocTitle}</h2>
                  {'\n' +
                    (project && fallbackTemplateFn
                      ? fallbackTemplateFn(project, tanggalPanjang)
                      : '') +
                    '\n\n\n'}
                  <div style={{ textAlign: 'right' }}>
                    {effectiveCustomValues.nama_penandatangan ||
                      effectiveCustomValues.penandatangan ||
                      '[PENANDATANGAN]'}
                    <br />
                    {effectiveCustomValues.jabatan_penandatangan ||
                      effectiveCustomValues.jabatan ||
                      '[JABATAN]'}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div
            className="row noprint"
            style={{
              gap: 6,
              flexWrap: 'wrap',
              paddingTop: 10,
              borderTop: '1px solid var(--bd)',
            }}
          >
            <button
              type="button"
              className="btn"
              style={{ minHeight: 34, padding: '0 11px', fontSize: 12 }}
              onClick={handleSavePdf}
              disabled={!activeFile}
            >
              Simpan PDF
            </button>
            <button
              type="button"
              className="btn o"
              style={{ minHeight: 34, padding: '0 11px', fontSize: 12 }}
              onClick={handleDownloadDocx}
              disabled={loadingDocx || !activeFile}
            >
              {loadingDocx ? '...' : 'Unduh .docx'}
            </button>
            {fileList.length > 1 && (
              <button
                type="button"
                className="btn o"
                style={{ minHeight: 34, padding: '0 11px', fontSize: 12 }}
                onClick={handleDownloadAllZip}
                disabled={loadingBatchZip}
                title="Generate & unduh semua file Word dalam folder ini sekaligus"
              >
                {loadingBatchZip ? '...' : `ZIP (${fileList.length})`}
              </button>
            )}
            <button
              type="button"
              className="btn o"
              style={{ minHeight: 34, padding: '0 11px', fontSize: 12 }}
              onClick={handlePrint}
              disabled={!activeFile}
            >
              Print
            </button>
            <button
              type="button"
              className="btn o"
              style={{ minHeight: 34, padding: '0 11px', fontSize: 12 }}
              onClick={() => captureDocumentSnapshot('manual')}
              title="Simpan titik snapshot konfigurasi dokumen & placeholder saat ini"
            >
              + Snapshot
            </button>
          </div>
        </div>
      </div>

      <div
        className="card pad noprint"
        style={{
          marginTop: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div
          className="row"
          style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
        >
          <div>
            <b>Riwayat Snapshot Dokumen &amp; One-Click Restore</b>
            <div style={{ fontSize: 12, color: 'var(--mut)', marginTop: 2 }}>
              Rekaman otomatis saat cetak/unduh atau disimpan manual. Klik <b>Muat Ulang</b> untuk
              mengembalikan template &amp; seluruh isian placeholder ke titik tersebut.
            </div>
          </div>

          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--mut)' }}>
              {docSnapshots.length} snapshot tersimpan
            </span>
            {docSnapshots.length > 0 && (
              <button
                type="button"
                className="btn o"
                style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                onClick={() => {
                  if (confirm('Hapus semua riwayat snapshot dokumen?')) {
                    setDocSnapshots([])
                    setSnapshotNotice('')
                  }
                }}
              >
                Bersihkan Riwayat
              </button>
            )}
          </div>
        </div>

        {snapshotNotice && (
          <div
            style={{
              padding: '8px 11px',
              borderRadius: 9,
              fontSize: 12,
              background: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.45)',
              color: 'var(--ink)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span>{snapshotNotice}</span>
            <button
              type="button"
              onClick={() => setSnapshotNotice('')}
              aria-label="Tutup pemberitahuan"
              style={{
                background: 'none',
                border: 'none',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              ✕
            </button>
          </div>
        )}

        {docSnapshots.length === 0 ? (
          <div
            style={{
              padding: '16px 12px',
              borderRadius: 10,
              border: '1px dashed var(--in)',
              textAlign: 'center',
              fontSize: 12.5,
              color: 'var(--mut)',
            }}
          >
            Belum ada snapshot dokumen. Tekan <b>Simpan PDF</b>, <b>Unduh .docx</b>, <b>Print</b>,
            atau <b>+ Snapshot</b> untuk merekam konfigurasi dokumen pertama.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: 12.5,
                textAlign: 'left',
              }}
            >
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--bd)',
                    color: 'var(--mut)',
                    fontSize: 11.5,
                  }}
                >
                  <th style={{ padding: '9px 8px' }}>ID &amp; Waktu</th>
                  <th style={{ padding: '9px 8px' }}>Dokumen &amp; Folder</th>
                  <th style={{ padding: '9px 8px' }}>Aksi</th>
                  <th style={{ padding: '9px 8px' }}>Isian</th>
                  <th style={{ padding: '9px 8px' }}>Oleh</th>
                  <th style={{ padding: '9px 8px', textAlign: 'right' }}>Pulihkan</th>
                </tr>
              </thead>
              <tbody>
                {docSnapshots.slice(0, 10).map((snap) => (
                  <tr key={snap.id} style={{ borderBottom: '1px solid var(--bd)' }}>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 700 }}>{snap.id}</div>
                      <div style={{ fontSize: 11, color: 'var(--mut)', fontVariantNumeric: 'tabular-nums' }}>
                        {snap.createdAt}
                      </div>
                    </td>
                    <td style={{ padding: '9px 8px' }}>
                      <div style={{ fontWeight: 600 }}>{snap.fileName}</div>
                      <div style={{ fontSize: 11, color: 'var(--mut)' }}>
                        {snap.jenis} / {snap.folder} · {snap.projectName}
                      </div>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          background: 'var(--acs)',
                          border: '1px solid var(--ac)',
                        }}
                      >
                        {TRIGGER_LABELS[snap.trigger] ?? snap.trigger}
                      </span>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap', color: 'var(--mut)' }}>
                      {snap.filledFieldsCount} field
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                      <strong>{snap.actor}</strong>{' '}
                      <span style={{ fontSize: 11, color: 'var(--mut)' }}>({snap.role})</span>
                    </td>
                    <td style={{ padding: '9px 8px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '4px 10px', fontSize: 11.5, minHeight: 'auto' }}
                          onClick={() => handleRestoreSnapshot(snap)}
                        >
                          Muat Ulang
                        </button>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '4px 8px', fontSize: 11.5, minHeight: 'auto' }}
                          onClick={() => handleDeleteSnapshot(snap.id)}
                          title="Hapus snapshot ini"
                        >
                          Hapus
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}