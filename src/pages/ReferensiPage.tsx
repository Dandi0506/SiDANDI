// Halaman Mandiri Khusus Dokumen Referensi & Ekstraksi SKK (#dokumen-referensi).
import { useState, useEffect, useRef, useMemo } from 'react'
import type { ChangeEvent } from 'react'
import { renderAsync } from 'docx-preview'
import type { Employee, Project } from '../types'
import type { AuthSession } from '../components/LoginPage'
import type { AiDocumentCommand } from '../App'
import { normalizeCleanText } from '../utils'
import {
  buildData,
  extractFolderPlaceholders,
  renderDocx,
  downloadBlob,
  clearTemplateCache,
} from '../docx'
import { extractSkkFromLoadedFolder, extractWilayahFromText } from '../skkExtractor'
import { buildCumulativeSkkReference, type SkkCumulativeResult } from '../skkCumulativeMapper'
import {
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import { archiveGeneratedDocx } from '../archiveClient'
import {
  loadCvValuesFromStorage,
  mergeEmployeeIntoValues,
  type ExtendedEmployee,
} from '../cvEmployeeMapper'
import { getStoredCompanyId } from '../companyContext'
import {
  CV_GENERATED_EVENT_NAME,
  loadGeneratedCvArtifactsFromStorage,
  type GeneratedCvArtifact,
} from '../cvArtifactStorage'
import { TtdSelectorPanel } from '../TtdSelectorPanel'
import { PreviewLoadingOverlay, PreviewStatusBadge } from '../components/PreviewLoadingState'
import { IconDownload, IconPrint, IconRefresh } from '../components/ActionIcons'
import {
  DEFAULT_TTD_SIZE_CONFIG,
  fetchTtdBuffer,
  listTtdFromR2,
  readImageNaturalSizeFromUrl,
  resolveTtdRenderSize,
  type TtdItem,
  type TtdSizeConfig,
} from '../ttdStorage'
import {
  createMasterJabatan,
  deleteMasterJabatan,
  fetchMasterJabatan,
  purgeLegacyLocalDataStorage,
  updateMasterJabatan,
  type MasterJabatanItem,
} from '../masterJabatanClient'
import {
  createMasterPerusahaan,
  deleteMasterPerusahaan,
  fetchMasterPerusahaan,
  updateMasterPerusahaan,
  type MasterPerusahaanItem,
} from '../masterPerusahaanClient'

interface Props {
  active: boolean
  projects?: Project[]
  employees?: Employee[]
  projectIndex?: number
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

export interface DocumentNameSource {
  name?: string
  fileName?: string
}

export interface PopulateProjectNamesFromFilesOptions {
  emptyFallback?: string
  maxCount?: number
  prefix?: string
}

type TemplateTree = Record<string, Record<string, TemplateFileItem[]>>

type EmploymentStatusOption = 'Tetap' | 'Tidak Tetap'

type LooseRecord = Record<string, unknown>

const EMPTY_VALUE_TEXT = 'Belum diisi'
const STORAGE_TTD_SIZE_KEY = 'sidandi_ref_ttd_size_v1'

const PREVIEW_TIMEOUT_MS = 65000

const EMPLOYMENT_STATUS_OPTIONS: readonly EmploymentStatusOption[] = [
  'Tetap',
  'Tidak Tetap',
]

const EMPLOYEE_JABATAN_KEYS = new Set([
  'jabatan',
  'posisi',
  'posisi_diusulkan',
  'posisi_yang_diusulkan',
  'jabatan_personil',
  'jabatan_tenaga_ahli',
])

const EMPLOYEE_PROFILE_KEYS = new Set([
  'pendidikan_jenjang_1',
  'pendidikan_jurusan_1',
  'pendidikan_institusi_1',
  'no_ijazah_1',
  'skk_okupasi_1',
  'skk_nomor_1',
])

const PERUSAHAAN_KEYS = new Set([
  'nama_perusahaan',
  'perusahaan',
  'nama_perusahaan_skk_1',
])

const TTD_PLACEHOLDER_KEYS = new Set([
  'tempat_tanggal_pernyataan',
  'tempat_tanggal_ttd',
  'tempat_tanggal',
])

const SURAT_REFERENSI_KEYS = new Set([
  'surat_referensi',
  'surat_refrensi',
  'surat_referensi_dari_pengguna_jasa',
  'surat_refrensi_dari_pengguna_jasa',
])

function cleanPeriodText(raw: unknown): string {
  return normalizeCleanText(raw)
    .replace(/\bs\/d[A-Za-z]+\b/g, 's/d')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractProjectNameFromFileTitle(
  rawTitle: unknown,
  fallbackValue?: unknown,
  emptyFallback = EMPTY_VALUE_TEXT
): string {
  const cleanedTitle = String(rawTitle ?? '')
    .replace(/\.(?:docx|doc|pdf|xlsx|xls|pptx|ppt|txt|md)$/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleanedTitle) {
    return cleanedTitle
  }

  const cleanedFallback = normalizeCleanText(fallbackValue)
  if (cleanedFallback && cleanedFallback !== emptyFallback) {
    return cleanedFallback
  }

  return emptyFallback
}

function fillProjectNamePlaceholdersFromFiles(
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

function isSkkProjectIndexedOneKey(key: string): boolean {
  const lower = key.trim().toLowerCase()
  if (!lower.endsWith('_1')) return false
  if (EMPLOYEE_PROFILE_KEYS.has(lower)) return false
  return true
}

function resolveTemplateAssetUrl(baseUrl: string, rawUrl: string): string {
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

function normalizeEmploymentChoice(raw: unknown): EmploymentStatusOption {
  const clean = normalizeCleanText(raw).toLowerCase()
  if (clean === 'tidak tetap' || clean.includes('tidak tetap') || clean.includes('kontrak')) {
    return 'Tidak Tetap'
  }
  return 'Tetap'
}

function isIndexedJabatanKey(key: string): boolean {
  return /^jabatan_\d+$/i.test(key)
}

function isSuratReferensiKey(key: string): boolean {
  const lower = key.toLowerCase()
  if (SURAT_REFERENSI_KEYS.has(lower)) return true
  return /^(?:surat_referensi|surat_refrensi|surat_referensi_dari_pengguna_jasa|surat_refrensi_dari_pengguna_jasa)_\d+$/i.test(
    lower
  )
}

function pickFirstNonEmpty(sources: LooseRecord[], keys: string[]): string {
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

function extractEmployeeProfileFields(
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

function normalizePlaceholderValues(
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

function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses pratinjau melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'PreviewTimeoutError'
  return err
}

function runWithTimeout<T>(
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

function buildBundledTree(): TemplateTree {
  return {}
}

function loadTtdSizeConfigFromStorage(): TtdSizeConfig {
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

function getTodayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatIndoDateFromIso(iso: string): string {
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

function parseTempatTanggal(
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

export default function ReferensiPage({
  active,
  projects = [],
  employees = [],
  projectIndex = 0,
  session,
  onLogActivity,
  aiCommand,
}: Props) {
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => resolvePreviewServerBase())
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [docxBlobData, setDocxBlobData] = useState<Blob | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewErrorMsg, setPreviewErrorMsg] = useState('')
  const [isPreviewDirty, setIsPreviewDirty] = useState(false)
  const [r2SyncState, setR2SyncState] = useState<'idle' | 'syncing' | 'synced' | 'fallback'>('idle')

  const [selectedTtd, setSelectedTtd] = useState<TtdItem | null>(null)
  const [ttdSyncTick, setTtdSyncTick] = useState(0)
  const [ttdSizeConfig, setTtdSizeConfig] = useState<TtdSizeConfig>(() =>
    loadTtdSizeConfigFromStorage()
  )

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>([])
  const [empSyncTick, setEmpSyncTick] = useState(0)
  const [generatedCvDocs, setGeneratedCvDocs] = useState<GeneratedCvArtifact[]>(() =>
    loadGeneratedCvArtifactsFromStorage()
  )
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('')

  const [tree, setTree] = useState<TemplateTree>(() => buildBundledTree())
  const refKey = useMemo(
    () => Object.keys(tree).find((k) => k.toLowerCase() === 'referensi') ?? 'Referensi',
    [tree]
  )
  const folderNames = useMemo(() => Object.keys(tree[refKey] ?? {}), [tree, refKey])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedSkkSourceKey, setSelectedSkkSourceKey] = useState<string>('')

  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>({})

  const [masterJabatanItems, setMasterJabatanItems] = useState<MasterJabatanItem[]>([])
  const jabatanList = useMemo(() => masterJabatanItems.map((j) => j.nama), [masterJabatanItems])
  const [jabatanDraft, setJabatanDraft] = useState('')
  const [editingJabatanIdx, setEditingJabatanIdx] = useState<number | null>(null)
  const [showJabatanCrud, setShowJabatanCrud] = useState(false)

  const [masterPerusahaanItems, setMasterPerusahaanItems] = useState<MasterPerusahaanItem[]>([])
  const perusahaanList = useMemo(
    () => masterPerusahaanItems.map((p) => p.nama),
    [masterPerusahaanItems]
  )
  const [perusahaanDraft, setPerusahaanDraft] = useState('')
  const [editingPerusahaanIdx, setEditingPerusahaanIdx] = useState<number | null>(null)
  const [showPerusahaanCrud, setShowPerusahaanCrud] = useState(false)

  const [ttdTempat, setTtdTempat] = useState<string>(
    () => parseTempatTanggal(values.tempat_tanggal_pernyataan || '', 'Ciamis', getTodayIsoDate()).tempat
  )
  const [ttdTanggalIso, setTtdTanggalIso] = useState<string>(
    () => parseTempatTanggal(values.tempat_tanggal_pernyataan || '', 'Ciamis', getTodayIsoDate()).isoDate
  )

  const [skkSummary, setSkkSummary] = useState<SkkCumulativeResult | null>(null)
  const [skkErrors, setSkkErrors] = useState<Array<{ fileName: string; message: string }>>([])
  const [statusMsg, setStatusMsg] = useState('')
  const [isExtracting, setIsExtracting] = useState(false)
  const [isBuilding, setIsBuilding] = useState(false)
  const [isUploadingTemplate, setIsUploadingTemplate] = useState(false)

  const sectionRootRef = useRef<HTMLElement>(null)
  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const previewControllerRef = useRef<AbortController | null>(null)
  const previewSeqRef = useRef(0)
  const placeholderSeqRef = useRef(0)
  const extractSeqRef = useRef(0)
  const hasRenderedInitialPreviewRef = useRef(false)
  const lastAppliedTtdRef = useRef<string>('')
  const lastHandledAiCommandIdRef = useRef<string>('')
  const pendingAutoExtractRef = useRef<string>('')
  const pendingAutoGenerateRef = useRef<string>('')
  const ttdReadyForCommandRef = useRef<string>('')

  const isBusy = isRenderingPreview || isBuilding || isExtracting || isUploadingTemplate

  const project = projects[projectIndex] ?? projects[0]
  const tanggalPanjang = useMemo(
    () =>
      formatIndoDateFromIso(ttdTanggalIso) ||
      new Date().toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    [ttdTanggalIso]
  )

  const availableEmployees = useMemo<Employee[]>(() => {
    if (extendedList.length > 0) return extendedList
    return employees
  }, [employees, extendedList])

  const extendedById = useMemo(() => {
    const m = new Map<string, ExtendedEmployee>()
    for (const ext of extendedList) {
      m.set(String(ext.id), ext)
    }
    return m
  }, [extendedList])

  const employeeJabatanValue = useMemo(() => {
    const raw =
      values.jabatan ||
      values.jabatan_tenaga_ahli ||
      values.posisi_yang_diusulkan ||
      values.posisi ||
      ''
    return raw === EMPTY_VALUE_TEXT ? '' : raw
  }, [values])

  const activePerusahaanValue = useMemo(() => {
    const raw = values.nama_perusahaan || values.nama_perusahaan_skk_1 || ''
    return raw === EMPTY_VALUE_TEXT ? '' : raw
  }, [values])

  const mergedJabatanOptions = useMemo(() => {
    const set = new Set<string>(jabatanList)
    for (const emp of availableEmployees) {
      const cleanJab = normalizeCleanText(emp.jabatan)
      if (cleanJab) set.add(cleanJab)
    }
    for (const [k, v] of Object.entries(values)) {
      const cleanV = normalizeCleanText(v)
      if (
        isIndexedJabatanKey(k) &&
        cleanV &&
        cleanV !== '-' &&
        cleanV !== EMPTY_VALUE_TEXT
      ) {
        set.add(cleanV)
      }
    }
    const cleanEmpJab = normalizeCleanText(employeeJabatanValue)
    if (cleanEmpJab) set.add(cleanEmpJab)
    return Array.from(set)
  }, [jabatanList, availableEmployees, values, employeeJabatanValue])

  const mergedPerusahaanOptions = useMemo(() => {
    const set = new Set<string>(perusahaanList)
    const cleanActive = normalizeCleanText(activePerusahaanValue)
    if (cleanActive) set.add(cleanActive)
    return Array.from(set)
  }, [perusahaanList, activePerusahaanValue])

  useEffect(() => {
    return () => {
      previewControllerRef.current?.abort()
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    purgeLegacyLocalDataStorage()
  }, [])

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const ctrl = new AbortController()
    fetchMasterJabatan(apiBaseUrl, authToken, ctrl.signal)
      .then((items) => setMasterJabatanItems(items))
      .catch(() => {})
    fetchMasterPerusahaan(apiBaseUrl, authToken, ctrl.signal)
      .then((items) => setMasterPerusahaanItems(items))
      .catch(() => {})

    if (authToken) {
      fetch(`${apiBaseUrl}/api/employees`, {
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${authToken}`,
          'X-Company-Id': getStoredCompanyId(),
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.employees)) {
            setExtendedList(data.employees as ExtendedEmployee[])
          }
        })
        .catch(() => {})
    }
    return () => ctrl.abort()
  }, [active, apiBaseUrl, authToken, empSyncTick])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TTD_SIZE_KEY, JSON.stringify(ttdSizeConfig))
    } catch {
      // Abaikan kegagalan storage
    }
  }, [ttdSizeConfig])

  useEffect(() => {
    const syncAll = () => {
      setApiBaseUrl(resolvePreviewServerBase())
      setGeneratedCvDocs(loadGeneratedCvArtifactsFromStorage())
      setEmpSyncTick((n) => n + 1)
    }
    const onGeneratedCustomEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<GeneratedCvArtifact[]>).detail
      if (Array.isArray(detail)) {
        setGeneratedCvDocs(detail)
      } else {
        setGeneratedCvDocs(loadGeneratedCvArtifactsFromStorage())
      }
    }
    syncAll()
    window.addEventListener('focus', syncAll)
    window.addEventListener('storage', syncAll)
    window.addEventListener('sidandi:employees-changed', syncAll)
    window.addEventListener('sidandi:company-changed', syncAll)
    window.addEventListener(CV_GENERATED_EVENT_NAME, onGeneratedCustomEvent)
    return () => {
      window.removeEventListener('focus', syncAll)
      window.removeEventListener('storage', syncAll)
      window.removeEventListener('sidandi:employees-changed', syncAll)
      window.removeEventListener('sidandi:company-changed', syncAll)
      window.removeEventListener(CV_GENERATED_EVENT_NAME, onGeneratedCustomEvent)
    }
  }, [active])

  useEffect(() => {
    if (folderNames.length === 0) {
      if (selectedFolder) setSelectedFolder('')
      return
    }
    if (!folderNames.includes(selectedFolder)) {
      setSelectedFolder(folderNames[0])
    }
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (selectedFolder ? tree[refKey]?.[selectedFolder] ?? [] : []),
    [tree, refKey, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length === 0) {
      if (selectedFileUrl) setSelectedFileUrl('')
      return
    }
    if (!fileList.some((f) => f.url === selectedFileUrl)) {
      setSelectedFileUrl(fileList[0].url)
    }
  }, [fileList, selectedFileUrl])

  const activeFile = fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0]

  const skkSourceFolders = useMemo(() => {
    const out: Array<{ key: string; label: string; files: TemplateFileItem[] }> = []

    if (generatedCvDocs.length > 0) {
      out.push({
        key: 'CV::__GENERATED__',
        label: `Hasil Generate Page CV (${generatedCvDocs.length} file)`,
        files: generatedCvDocs.map((doc) => ({
          name: `${doc.name} (${doc.folder})`,
          fileName: doc.fileName,
          url: doc.dataUrl,
        })),
      })
    }

    const cvSection =
      Object.entries(tree).find(([jenis]) => jenis.toLowerCase() === 'cv')?.[1] ?? {}

    for (const [folder, files] of Object.entries(cvSection)) {
      const safeFiles = Array.isArray(files) ? files : []
      out.push({
        key: `CV::${folder}`,
        label: `Folder CV / ${folder} (${safeFiles.length} file)`,
        files: safeFiles,
      })
    }

    return out
  }, [tree, generatedCvDocs])

  useEffect(() => {
    if (skkSourceFolders.length === 0) {
      if (selectedSkkSourceKey) setSelectedSkkSourceKey('')
      return
    }
    if (!skkSourceFolders.some((f) => f.key === selectedSkkSourceKey)) {
      const generatedSource = skkSourceFolders.find((f) => f.key === 'CV::__GENERATED__')
      setSelectedSkkSourceKey(generatedSource ? generatedSource.key : skkSourceFolders[0].key)
    }
  }, [skkSourceFolders, selectedSkkSourceKey])

  // Nilai form tidak lagi disimpan di localStorage (100% berbasis DB & sesi aktif)

  useEffect(() => {
    const formattedDate = formatIndoDateFromIso(ttdTanggalIso)
    const cleanTempat = normalizeCleanText(ttdTempat)
    const combined =
      cleanTempat && formattedDate
        ? `${cleanTempat}, ${formattedDate}`
        : cleanTempat || formattedDate || EMPTY_VALUE_TEXT

    if (lastAppliedTtdRef.current === combined) return
    lastAppliedTtdRef.current = combined

    setValues((prev) => {
      if (prev.tempat_tanggal_pernyataan === combined) return prev
      return normalizePlaceholderValues(
        {
          ...prev,
          tempat_tanggal_pernyataan: combined,
          ...(formattedDate ? { tanggal: formattedDate } : {}),
        },
        placeholders
      )
    })
    setIsPreviewDirty(true)
  }, [ttdTempat, ttdTanggalIso, placeholders])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'referensi') return
    if (aiCommand.folder && folderNames.length > 0) {
      const targetLower = aiCommand.folder.trim().toLowerCase()
      const matchedFolder =
        folderNames.find((f) => f === aiCommand.folder) ||
        folderNames.find((f) => f.toLowerCase() === targetLower) ||
        folderNames.find((f) => f.toLowerCase().includes(targetLower) || targetLower.includes(f.toLowerCase()))
      if (matchedFolder) {
        setSelectedFolder(matchedFolder)
      }
    }
    if (aiCommand.fileName && fileList.length > 0) {
      const targetFileLower = aiCommand.fileName.trim().toLowerCase()
      const matchedFile =
        fileList.find((f) => f.name.toLowerCase() === targetFileLower || f.fileName.toLowerCase() === targetFileLower) ||
        fileList.find((f) => f.name.toLowerCase().includes(targetFileLower) || f.fileName.toLowerCase().includes(targetFileLower))
      if (matchedFile) {
        setSelectedFileUrl(matchedFile.url)
      }
    }
    if (aiCommand.skkFolder && skkSourceFolders.length > 0) {
      const targetSkkLower = aiCommand.skkFolder.trim().toLowerCase()
      const matchedSkk =
        skkSourceFolders.find((s) => s.key.toLowerCase() === `cv::${targetSkkLower}`) ||
        skkSourceFolders.find((s) => s.label.toLowerCase().includes(targetSkkLower))
      if (matchedSkk) {
        setSelectedSkkSourceKey(matchedSkk.key)
      }
    }

    const requestedName = (
      aiCommand.placeholders?.nama ||
      aiCommand.placeholders?.nama_personil ||
      aiCommand.placeholders?.nama_tenaga_ahli ||
      ''
    )
      .trim()
      .toLowerCase()

    if (aiCommand.placeholders) {
      if (requestedName && availableEmployees.length > 0) {
        const matchedEmp =
          availableEmployees.find((e) => e.nama.trim().toLowerCase() === requestedName) ||
          availableEmployees.find((e) => e.nama.trim().toLowerCase().includes(requestedName))
        if (matchedEmp) {
          handleSelectEmployee(String(matchedEmp.id))
        }
      }

      setValues((prev) =>
        normalizePlaceholderValues(
          {
            ...prev,
            ...aiCommand.placeholders,
          },
          placeholders
        )
      )
      setIsPreviewDirty(true)
      if (aiCommand.placeholders.tempat_tanggal_pernyataan) {
        const parsedTtd = parseTempatTanggal(
          aiCommand.placeholders.tempat_tanggal_pernyataan,
          'Ciamis',
          getTodayIsoDate()
        )
        setTtdTempat(parsedTtd.tempat)
        setTtdTanggalIso(parsedTtd.isoDate)
      }
    }

    if (lastHandledAiCommandIdRef.current !== aiCommand.id) {
      lastHandledAiCommandIdRef.current = aiCommand.id
      const cmdId = aiCommand.id
      pendingAutoGenerateRef.current = cmdId
      if (aiCommand.skkFolder || skkSourceFolders.length > 0) {
        pendingAutoExtractRef.current = cmdId
      }
      setStatusMsg('AI sedang menyiapkan data, mencocokkan TTD personil, & mengekstrak CV…')

      // Sinkronkan TTD agar tidak pernah memakai TTD personil lain/default sebelumnya
      if (requestedName) {
        ttdReadyForCommandRef.current = ''
        void (async () => {
          try {
            const ttdList = apiBaseUrl ? await listTtdFromR2(apiBaseUrl, authToken) : []
            const matchedTtd =
              ttdList.find((t) => t.name.trim().toLowerCase() === requestedName) ||
              ttdList.find(
                (t) =>
                  t.name.trim().toLowerCase().includes(requestedName) ||
                  requestedName.includes(t.name.trim().toLowerCase())
              ) ||
              null
            setSelectedTtd(matchedTtd)
          } catch {
            setSelectedTtd(null)
          } finally {
            ttdReadyForCommandRef.current = cmdId
            setTtdSyncTick((n) => n + 1)
          }
        })()
      } else {
        ttdReadyForCommandRef.current = cmdId
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiCommand, folderNames, fileList, skkSourceFolders, availableEmployees, placeholders])

  useEffect(() => {
    if (!active || !pendingAutoExtractRef.current || !selectedSkkSourceKey || isBusy) return
    const timer = window.setTimeout(() => {
      if (!pendingAutoExtractRef.current) return
      pendingAutoExtractRef.current = ''
      void handleExtractSkk()
    }, 250)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, selectedSkkSourceKey, isBusy])

  useEffect(() => {
    if (
      !active ||
      !pendingAutoGenerateRef.current ||
      pendingAutoExtractRef.current ||
      ttdReadyForCommandRef.current !== pendingAutoGenerateRef.current ||
      !activeFile?.url ||
      isBusy
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      if (!pendingAutoGenerateRef.current || pendingAutoExtractRef.current) return
      pendingAutoGenerateRef.current = ''
      void handleGenerateReferensi()
    }, 400)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeFile?.url, isBusy, selectedFolder, selectedTtd, ttdSyncTick, values])

  async function refreshTemplateTree(signal?: AbortSignal) {
    if (!apiBaseUrl) return
    setR2SyncState('syncing')
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates`, {
        signal,
        headers: {
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      const data: TemplateTree | null = await res.json().catch(() => null)
      if (!data || typeof data !== 'object') {
        throw new Error('Format tree template tidak valid')
      }

      const normalized: TemplateTree = {}
      for (const [j, folders] of Object.entries(data)) {
        normalized[j] = {}
        for (const [f, items] of Object.entries(folders ?? {})) {
          normalized[j][f] = (Array.isArray(items) ? items : []).map((it) => ({
            ...it,
            url: resolveTemplateAssetUrl(apiBaseUrl, it.url),
          }))
        }
      }

      clearTemplateCache()
      setTree(normalized)
      setR2SyncState('synced')
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return
      setR2SyncState('fallback')
      throw err
    }
  }

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const controller = new AbortController()
    refreshTemplateTree(controller.signal).catch(() => {})
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, apiBaseUrl, authToken])

  useEffect(() => {
    const seq = ++placeholderSeqRef.current
    if (!activeFile?.url) {
      setPlaceholders([])
      return
    }
    extractFolderPlaceholders([activeFile])
      .then(({ allKeys }) => {
        if (seq === placeholderSeqRef.current) {
          setPlaceholders(allKeys)
          setValues((prev) => normalizePlaceholderValues(prev, allKeys))
        }
      })
      .catch(() => {
        if (seq === placeholderSeqRef.current) {
          setPlaceholders([])
        }
      })
  }, [activeFile])

  const activeNonIndexedPlaceholders = useMemo(
    () => placeholders.filter((k) => !/_\d+$/.test(k)),
    [placeholders]
  )

  const hasPerusahaanPlaceholder = useMemo(
    () => activeNonIndexedPlaceholders.some((k) => PERUSAHAAN_KEYS.has(k.toLowerCase())),
    [activeNonIndexedPlaceholders]
  )

  const hasTtdPlaceholder = useMemo(
    () => activeNonIndexedPlaceholders.some((k) => TTD_PLACEHOLDER_KEYS.has(k.toLowerCase())),
    [activeNonIndexedPlaceholders]
  )

  const projectRowIndices = useMemo(() => {
    let maxIdx = 0
    for (const k of placeholders) {
      const m = k.match(/^(?:no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|jabatan|periode|status_kepegawaian)_(\d+)$/i)
      if (m) maxIdx = Math.max(maxIdx, Number(m[1]))
    }
    for (const [k, v] of Object.entries(values)) {
      const cleanV = normalizeCleanText(v)
      if (!cleanV || cleanV === EMPTY_VALUE_TEXT) continue
      const m = k.match(/^(?:no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|jabatan|periode|status_kepegawaian)_(\d+)$/i)
      if (m) maxIdx = Math.max(maxIdx, Number(m[1]))
    }
    if (skkSummary) {
      maxIdx = Math.max(maxIdx, skkSummary.items.length)
    }
    const count = Math.max(1, maxIdx)
    return Array.from({ length: count }, (_, i) => i + 1)
  }, [placeholders, values, skkSummary])

  const activeProjectCount = useMemo(() => {
    let maxIdx = 0
    for (const [k, v] of Object.entries(values)) {
      const cleanV = normalizeCleanText(v)
      if (!cleanV || cleanV === EMPTY_VALUE_TEXT) continue
      const m = k.match(/^nama_proyek_(\d+)$/i)
      if (m) maxIdx = Math.max(maxIdx, Number(m[1]))
    }
    if (skkSummary) {
      return Math.max(maxIdx, skkSummary.items.length)
    }
    return maxIdx
  }, [values, skkSummary])

  const visiblePlaceholders = useMemo(
    () =>
      placeholders.filter((k) => {
        const lower = k.toLowerCase()
        if (/_\d+$/.test(k) && !EMPLOYEE_PROFILE_KEYS.has(lower)) {
          return false
        }
        return (
          !PERUSAHAAN_KEYS.has(lower) &&
          !TTD_PLACEHOLDER_KEYS.has(lower) &&
          !isSuratReferensiKey(k)
        )
      }),
    [placeholders]
  )

async function buildRenderPayloadValues(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const payloadValues: Record<string, unknown> = normalizePlaceholderValues(values, placeholders)
    payloadValues.ttd_nama = selectedTtd?.name || EMPTY_VALUE_TEXT
    payloadValues.ttd_key = selectedTtd?.key || EMPTY_VALUE_TEXT

    if (selectedTtd?.url) {
      const buf = await fetchTtdBuffer(selectedTtd.url, {
        baseUrl: apiBaseUrl,
        authToken,
        signal,
      }).catch(() => null)

      let naturalDim: { width: number; height: number } | null = null
      if (buf && buf.byteLength > 0) {
        const tempBlobUrl = URL.createObjectURL(new Blob([buf], { type: 'image/png' }))
        try {
          naturalDim = await readImageNaturalSizeFromUrl(tempBlobUrl, signal).catch(() => null)
        } finally {
          URL.revokeObjectURL(tempBlobUrl)
        }
      }

      const fitted = resolveTtdRenderSize(ttdSizeConfig, naturalDim)
      payloadValues.ttd_width_px = fitted.width
      payloadValues.ttd_height_px = fitted.height
      payloadValues.ttd = buf ?? ''
      payloadValues.tanda_tangan = buf ?? ''
    } else {
      payloadValues.ttd = ''
      payloadValues.tanda_tangan = ''
    }

    return payloadValues
  }

  function replaceActivePdfPreviewUrl(nextUrl: string | null) {
    if (activePdfUrlRef.current && activePdfUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(activePdfUrlRef.current)
    }
    activePdfUrlRef.current = nextUrl
    setPdfPreviewUrl(nextUrl)
  }

  async function triggerRenderPreview() {
    if (!activeFile?.url || isRenderingPreview || isBuilding) return

    previewControllerRef.current?.abort()
    const controller = new AbortController()
    previewControllerRef.current = controller
    const seq = ++previewSeqRef.current

    try {
      setIsRenderingPreview(true)
      setPreviewErrorMsg('')

      const { docxBlob, pdfBlob } = await runWithTimeout(
        async (signal) => {
          const payloadValues = await buildRenderPayloadValues(signal)
          const data = buildData({
            proyek: project,
            tanggal: tanggalPanjang,
            nomor: 'Terlampir',
            customValues: payloadValues as Record<string, string>,
          })
          const generatedDocx = await renderDocx(activeFile.url, data, activeProjectCount)
          if (signal.aborted) {
            throw new DOMException('Proses pratinjau dibatalkan.', 'AbortError')
          }
          const generatedPdf = await fetchServerPdfPreviewBlob(
            apiBaseUrl,
            generatedDocx,
            authToken,
            signal
          ).catch(() => null)

          return { docxBlob: generatedDocx, pdfBlob: generatedPdf }
        },
        PREVIEW_TIMEOUT_MS,
        controller.signal
      )

      if (seq !== previewSeqRef.current) return

      setDocxBlobData(docxBlob)

      if (pdfBlob) {
        const nextUrl = URL.createObjectURL(pdfBlob)
        replaceActivePdfPreviewUrl(nextUrl)
        setIsPreviewDirty(false)
        hasRenderedInitialPreviewRef.current = true
        return
      }

      replaceActivePdfPreviewUrl(null)

      if (docxRootRef.current) {
        const container = document.createElement('div')
        await renderAsync(docxBlob, container, undefined, {
          className: 'docx-viewer',
          inWrapper: true,
          breakPages: true,
          useBase64URL: true,
        })
        if (seq === previewSeqRef.current && docxRootRef.current) {
          docxRootRef.current.replaceChildren(...Array.from(container.childNodes))
        }
      }

      setIsPreviewDirty(false)
      hasRenderedInitialPreviewRef.current = true
    } catch (err) {
      if (seq !== previewSeqRef.current) return
      const errorObj = err instanceof Error ? err : new Error(String(err))
      if (errorObj.name === 'AbortError') return

      setDocxBlobData(null)
      replaceActivePdfPreviewUrl(null)
      if (docxRootRef.current) {
        docxRootRef.current.replaceChildren()
      }
      if (errorObj.name === 'PreviewTimeoutError') {
        setPreviewErrorMsg(
          `Pratinjau melewati batas waktu ${Math.round(PREVIEW_TIMEOUT_MS / 1000)} detik. Silakan coba lagi.`
        )
      } else {
        setPreviewErrorMsg(`Gagal memuat pratinjau dokumen: ${errorObj.message}`)
      }
    } finally {
      if (seq === previewSeqRef.current) {
        setIsRenderingPreview(false)
      }
    }
  }

  useEffect(() => {
    if (!active || !activeFile?.url) return
    if (hasRenderedInitialPreviewRef.current) return
    triggerRenderPreview().catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeFile?.url])

  useEffect(() => {
    if (!activeFile?.url) return
    if (hasRenderedInitialPreviewRef.current) {
      setIsPreviewDirty(true)
    }
  }, [activeFile?.url])

  function applyRowEmploymentStatus(idx: number, choice: EmploymentStatusOption) {
    setValues((prev) =>
      normalizePlaceholderValues(
        {
          ...prev,
          [`status_kepegawaian_${idx}`]: choice,
        },
        placeholders
      )
    )
    setIsPreviewDirty(true)
  }

  function applyRowJabatan(idx: number, val: string) {
    const clean = normalizeCleanText(val) || EMPTY_VALUE_TEXT
    setValues((prev) =>
      normalizePlaceholderValues(
        {
          ...prev,
          [`jabatan_${idx}`]: clean,
        },
        placeholders
      )
    )
    setIsPreviewDirty(true)
  }

  function applyEmployeeJabatan(val: string) {
    const clean = normalizeCleanText(val) || EMPTY_VALUE_TEXT
    setValues((prev) => {
      const next = { ...prev }
      for (const k of EMPLOYEE_JABATAN_KEYS) {
        next[k] = clean
      }
      for (const k of placeholders) {
        if (EMPLOYEE_JABATAN_KEYS.has(k.toLowerCase())) {
          next[k] = clean
        }
      }
      return normalizePlaceholderValues(next, placeholders)
    })
    setIsPreviewDirty(true)
  }

  function applyPerusahaanValue(val: string) {
    const clean = normalizeCleanText(val) || EMPTY_VALUE_TEXT
    setValues((prev) => {
      const next = { ...prev }
      for (const k of PERUSAHAAN_KEYS) {
        next[k] = clean
      }
      for (const k of placeholders) {
        if (PERUSAHAAN_KEYS.has(k.toLowerCase())) {
          next[k] = clean
        }
      }
      return normalizePlaceholderValues(next, placeholders)
    })
    setIsPreviewDirty(true)
  }

  async function handleSaveJabatanCrud() {
    if (!canManage || !apiBaseUrl) return
    const clean = normalizeCleanText(jabatanDraft)
    if (!clean) return
    try {
      if (editingJabatanIdx !== null) {
        const target = masterJabatanItems[editingJabatanIdx]
        if (!target) return
        const updated = await updateMasterJabatan(apiBaseUrl, authToken, target.id, { nama: clean })
        setMasterJabatanItems((prev) =>
          prev.map((item) => (item.id === target.id ? updated : item))
        )
        if (employeeJabatanValue === target.nama) {
          applyEmployeeJabatan(updated.nama)
        }
        setEditingJabatanIdx(null)
        setStatusMsg(`Jabatan "${target.nama}" diperbarui menjadi "${updated.nama}" di database.`)
      } else {
        const created = await createMasterJabatan(apiBaseUrl, authToken, { nama: clean })
        setMasterJabatanItems((prev) => [...prev, created].sort((a, b) => a.nama.localeCompare(b.nama)))
        applyEmployeeJabatan(created.nama)
        setStatusMsg(`Jabatan "${created.nama}" ditambahkan ke database.`)
      }
      setJabatanDraft('')
    } catch (err) {
      setStatusMsg(`Gagal menyimpan jabatan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleDeleteJabatanCrud(idx: number) {
    if (!canManage || !apiBaseUrl) return
    const target = masterJabatanItems[idx]
    if (!target) return
    try {
      await deleteMasterJabatan(apiBaseUrl, authToken, target.id)
      setMasterJabatanItems((prev) => prev.filter((item) => item.id !== target.id))
      if (editingJabatanIdx === idx) {
        setEditingJabatanIdx(null)
        setJabatanDraft('')
      }
      if (employeeJabatanValue === target.nama) {
        applyEmployeeJabatan('')
      }
      setStatusMsg(`Jabatan "${target.nama}" dihapus dari database.`)
    } catch (err) {
      setStatusMsg(`Gagal menghapus jabatan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleSavePerusahaanCrud() {
    if (!canManage || !apiBaseUrl) return
    const clean = normalizeCleanText(perusahaanDraft)
    if (!clean) return
    try {
      if (editingPerusahaanIdx !== null) {
        const target = masterPerusahaanItems[editingPerusahaanIdx]
        if (!target) return
        const updated = await updateMasterPerusahaan(apiBaseUrl, authToken, target.id, clean)
        setMasterPerusahaanItems((prev) =>
          prev.map((item) => (item.id === target.id ? updated : item))
        )
        if (activePerusahaanValue === target.nama) {
          applyPerusahaanValue(updated.nama)
        }
        setEditingPerusahaanIdx(null)
        setStatusMsg(`Perusahaan "${target.nama}" diperbarui menjadi "${updated.nama}" di database.`)
      } else {
        const created = await createMasterPerusahaan(apiBaseUrl, authToken, clean)
        setMasterPerusahaanItems((prev) =>
          [...prev, created].sort((a, b) => a.nama.localeCompare(b.nama))
        )
        applyPerusahaanValue(created.nama)
        setStatusMsg(`Perusahaan "${created.nama}" ditambahkan ke database.`)
      }
      setPerusahaanDraft('')
    } catch (err) {
      setStatusMsg(`Gagal menyimpan perusahaan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleDeletePerusahaanCrud(idx: number) {
    if (!canManage || !apiBaseUrl) return
    const target = masterPerusahaanItems[idx]
    if (!target) return
    try {
      await deleteMasterPerusahaan(apiBaseUrl, authToken, target.id)
      setMasterPerusahaanItems((prev) => prev.filter((item) => item.id !== target.id))
      if (editingPerusahaanIdx === idx) {
        setEditingPerusahaanIdx(null)
        setPerusahaanDraft('')
      }
      if (activePerusahaanValue === target.nama) {
        applyPerusahaanValue('')
      }
      setStatusMsg(`Perusahaan "${target.nama}" dihapus dari database.`)
    } catch (err) {
      setStatusMsg(`Gagal menghapus perusahaan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  function applyEmployeeDataToState(empId: string, announce = false) {
    if (!empId) return
    const emp = availableEmployees.find((e) => String(e.id) === empId)
    if (!emp) return

    const ext = extendedById.get(empId) ?? null
    const cvSnap = loadCvValuesFromStorage()
    const profileFields = extractEmployeeProfileFields(emp, ext, cvSnap)

    setValues((prev) => {
      const merged = mergeEmployeeIntoValues(prev, emp, {
        proyekNama: activePerusahaanValue || project?.nama,
        tanggal: tanggalPanjang,
        templateKeys: placeholders,
        extended: ext,
        cvValues: cvSnap,
      })

      for (const [k, v] of Object.entries(profileFields)) {
        if (normalizeCleanText(v)) {
          merged[k] = normalizeCleanText(v)
        }
      }

      const currentTtd = `${normalizeCleanText(ttdTempat)}, ${formatIndoDateFromIso(ttdTanggalIso)}`
      if (normalizeCleanText(currentTtd)) {
        merged.tempat_tanggal_pernyataan = currentTtd
      }

      return normalizePlaceholderValues(merged, placeholders)
    })
    setIsPreviewDirty(true)
    if (announce) {
      setStatusMsg(`Data pegawai "${emp.nama}" diterapkan ke placeholder referensi.`)
    }
  }

  function handleSelectEmployee(empId: string) {
    setSelectedEmployeeId(empId)
    applyEmployeeDataToState(empId, true)
  }

  useEffect(() => {
    if (!selectedEmployeeId) return
    applyEmployeeDataToState(selectedEmployeeId, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableEmployees, extendedById, placeholders])

  async function handleExtractSkk() {
    if (isExtracting || isBuilding) return
    const source = skkSourceFolders.find((f) => f.key === selectedSkkSourceKey)
    if (!source || source.files.length === 0) {
      setStatusMsg('Sumber data dari halaman CV masih kosong. Generate atau impor dokumen CV terlebih dahulu.')
      return
    }
    const seq = ++extractSeqRef.current
    setIsExtracting(true)
    setSkkErrors([])
    try {
      const headers: Record<string, string> = {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      }
      const resolvedFiles = source.files.map((item) => ({
        ...item,
        url: resolveTemplateAssetUrl(apiBaseUrl, item.url),
      }))
      const { items, errors } = await extractSkkFromLoadedFolder(resolvedFiles, headers)
      if (seq !== extractSeqRef.current) return

      setSkkErrors(errors)
      if (items.length === 0) {
        setStatusMsg('Tidak ada data SKK yang terbaca dari sumber CV tersebut.')
        return
      }
      const cumulative = buildCumulativeSkkReference(items, {
        minYears: 4,
        basis: 'efektif',
        slotCapacity: Math.max(25, items.length),
      })
      if (seq !== extractSeqRef.current) return

      setSkkSummary(cumulative)

      setValues((prev) => {
        const preserved: Record<string, string> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (!isSkkProjectIndexedOneKey(k)) {
            preserved[k] = v
          }
        }

        const skkPlaceholders = cumulative.placeholders ?? {}
        const next: Record<string, string> = {
          ...preserved,
        }

        for (const [k, v] of Object.entries(skkPlaceholders)) {
          const cleanV = cleanPeriodText(v)
          if (isSkkProjectIndexedOneKey(k)) {
            next[k] = cleanV
          } else if (!next[k] || next[k] === EMPTY_VALUE_TEXT) {
            next[k] = cleanV
          }
        }

        for (let idx = 1; idx <= cumulative.items.length; idx++) {
          const perKey = `periode_${idx}`
          if (next[perKey]) {
            next[perKey] = cleanPeriodText(next[perKey])
          }
        }

        const orderedFileTitles: DocumentNameSource[] = cumulative.items.map((item) => {
          const cleanSource = item.sumberFile.replace(/#\d+$/, '')
          const matched = source.files.find(
            (f) => f.fileName === cleanSource || f.name === cleanSource
          )
          return matched ?? { name: cleanSource, fileName: cleanSource }
        })

        const withFileTitles = fillProjectNamePlaceholdersFromFiles(next, orderedFileTitles, {
          maxCount: cumulative.items.length,
        })

        for (let idx = 1; idx <= cumulative.items.length; idx++) {
          const titleLokasi = extractWilayahFromText(withFileTitles[`nama_proyek_${idx}`] ?? '')
          if (titleLokasi) {
            withFileTitles[`lokasi_proyek_${idx}`] = titleLokasi
          }
        }

        return normalizePlaceholderValues(withFileTitles, placeholders)
      })
      setIsPreviewDirty(true)
      setStatusMsg(
        `Terbaca ${cumulative.items.length} SKK dari "${source.label}" · Total masa kerja efektif: ${cumulative.totalHariEfektif} hari (${cumulative.totalTahunEfektif} tahun) · Rentang ${cumulative.rentangTahun}.`
      )
    } catch (err) {
      if (seq !== extractSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal mengekstrak data SKK.'
      setStatusMsg(`Error ekstraksi SKK: ${msg}`)
    } finally {
      if (seq === extractSeqRef.current) {
        setIsExtracting(false)
      }
    }
  }

  async function handleGenerateReferensi() {
    if (isBuilding || isRenderingPreview || !activeFile?.url) return
    setIsBuilding(true)
    setStatusMsg('')
    try {
      const merged = normalizePlaceholderValues(
        {
          ...values,
          tanggal_referensi:
            normalizeCleanText(values.tanggal_referensi) &&
            values.tanggal_referensi !== EMPTY_VALUE_TEXT
              ? values.tanggal_referensi
              : tanggalPanjang,
          tanggal:
            normalizeCleanText(values.tanggal) && values.tanggal !== EMPTY_VALUE_TEXT
              ? values.tanggal
              : tanggalPanjang,
        },
        placeholders
      )
      setValues(merged)

      const payloadValues = await buildRenderPayloadValues()
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: 'Terlampir',
        customValues: payloadValues as Record<string, string>,
      })
      const blob = await runWithTimeout(
        () => renderDocx(activeFile.url, data, activeProjectCount),
        PREVIEW_TIMEOUT_MS
      )
      downloadBlob(blob, `${activeFile.name}.docx`)
      void archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'Referensi',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => {})
      setStatusMsg(`Dokumen "${activeFile.name}.docx" berhasil diunduh & diarsipkan.`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Buat Referensi (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen referensi (${activeProjectCount} proyek terindeks).`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat dokumen referensi.'
      setStatusMsg(`Gagal membuat (.docx): ${msg}`)
    } finally {
      setIsBuilding(false)
    }
  }

  async function handleRenameRefFolder() {
    if (!canManage || !apiBaseUrl || !selectedFolder || isBusy) return
    const nextName = window.prompt('Masukkan nama folder Referensi baru:', selectedFolder)?.trim()
    if (!nextName || nextName === selectedFolder) return
    setStatusMsg('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ jenis: refKey, oldFolder: selectedFolder, newFolder: nextName }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      if (data?.tree) setTree(data.tree)
      setSelectedFolder(data?.newFolder || nextName)
      clearTemplateCache()
      setStatusMsg(`Folder "${selectedFolder}" diganti menjadi "${data?.newFolder || nextName}".`)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama Folder Referensi',
        detail: `${selectedFolder} -> ${data?.newFolder || nextName}`,
      })
    } catch (err) {
      setStatusMsg(`Gagal ganti nama folder: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleRenameRefFile() {
    if (!canManage || !apiBaseUrl || !selectedFolder || !activeFile || isBusy) return
    const currentBase = activeFile.fileName.replace(/\.docx$/i, '')
    const nextName = window.prompt('Masukkan nama file template baru (tanpa/dengan .docx):', currentBase)?.trim()
    if (!nextName || nextName === currentBase || nextName === activeFile.fileName) return
    setStatusMsg('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          jenis: refKey,
          folder: selectedFolder,
          oldFileName: activeFile.fileName,
          newFileName: nextName,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      if (data?.tree) setTree(data.tree)
      clearTemplateCache()
      setStatusMsg(`File "${activeFile.fileName}" diganti menjadi "${data?.newFileName || nextName}".`)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama Template Referensi',
        detail: `${selectedFolder}/${activeFile.fileName} -> ${data?.newFileName || nextName}`,
      })
    } catch (err) {
      setStatusMsg(`Gagal ganti nama file: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleUploadTemplate(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl || isBusy) return
    const targetFolder = normalizeCleanText(selectedFolder) || 'Umum'
    setIsUploadingTemplate(true)
    setStatusMsg('')
    try {
      let uploaded = 0
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) continue
        const buf = await file.arrayBuffer()
        const res = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent(refKey),
            'X-Folder': encodeURIComponent(targetFolder),
            'X-Filename': encodeURIComponent(file.name),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: buf,
        })
        if (!res.ok) {
          const errPayload = await res.json().catch(() => ({}))
          throw new Error(errPayload?.error || `Gagal mengunggah "${file.name}" (${res.status})`)
        }
        uploaded++
      }
      await refreshTemplateTree()
      if (uploaded > 0) {
        setSelectedFolder(targetFolder)
        setIsPreviewDirty(true)
        setStatusMsg(`Berhasil menyimpan ${uploaded} template ke folder "${targetFolder}".`)
      } else {
        setStatusMsg('Tidak ada file .docx valid yang dipilih.')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunggah template.'
      setStatusMsg(`Error unggah template: ${msg}`)
    } finally {
      setIsUploadingTemplate(false)
      e.target.value = ''
    }
  }

  async function handleSaveDocx() {
    if (!activeFile) return
    if (!isPreviewDirty && docxBlobData) {
      downloadBlob(docxBlobData, `${activeFile.name}.docx`)
      void archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'Referensi',
        fileName: `${activeFile.name}.docx`,
        blob: docxBlobData,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => {})
      setStatusMsg(`Dokumen "${activeFile.name}.docx" berhasil diunduh & diarsipkan.`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh Referensi (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen referensi (.docx) (${activeProjectCount} proyek terindeks).`,
      })
      return
    }
    await handleGenerateReferensi()
  }

  return (
    <section
      ref={sectionRootRef}
      id="dokumen-referensi"
      className={active ? 'on' : undefined}
    >
      <div className="head">
        <div>
          <h1>Dokumen Referensi &amp; SKK</h1>
          <div className="sub">Ambil data SKK, hitung masa kerja, dan buat surat referensi.</div>
        </div>
        {r2SyncState === 'syncing' && (
          <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
            Menyinkronkan template...
          </span>
        )}
      </div>

      <div className="cols">
        <div className="card pad">
          <b>1. Template &amp; Sumber Data SKK</b>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="refFolder" style={{ marginBottom: 0 }}>Folder Template Referensi</label>
              {canManage && apiBaseUrl && selectedFolder && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => void handleRenameRefFolder()}
                  disabled={isBusy}
                >
                  Ubah Nama
                </button>
              )}
            </div>
            <select
              id="refFolder"
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder Referensi)</option>
              ) : (
                folderNames.map((f) => (
                  <option key={f} value={f}>
                    {f} ({tree[refKey]?.[f]?.length ?? 0} file)
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="refFile" style={{ marginBottom: 0 }}>File Template Referensi</label>
              {canManage && apiBaseUrl && (
                <div className="row" style={{ gap: 6 }}>
                  {activeFile && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => void handleRenameRefFile()}
                      disabled={isBusy}
                    >
                      Ubah Nama
                    </button>
                  )}
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept=".docx"
                    multiple
                    style={{ display: 'none' }}
                    onChange={handleUploadTemplate}
                  />
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => uploadInputRef.current?.click()}
                    disabled={isBusy}
                  >
                    {isUploadingTemplate ? 'Mengunggah...' : 'Impor'}
                  </button>
                </div>
              )}
            </div>
            <select
              id="refFile"
              value={activeFile?.url ?? ''}
              onChange={(e) => setSelectedFileUrl(e.target.value)}
            >
              {fileList.length === 0 ? (
                <option value="">(Tidak ada file di folder ini)</option>
              ) : (
                fileList.map((f) => (
                  <option key={f.url} value={f.url}>
                    {f.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <TtdSelectorPanel
            apiBaseUrl={apiBaseUrl}
            authToken={authToken}
            canManage={canManage}
            selectedTtdName={selectedTtd?.name ?? ''}
            sizeConfig={ttdSizeConfig}
            onChangeSizeConfig={(next) => {
              setTtdSizeConfig(next)
              setIsPreviewDirty(true)
            }}
            onSelectTtd={(item) => {
              setSelectedTtd(item)
              setIsPreviewDirty(true)
            }}
            onAfterChange={() => setIsPreviewDirty(true)}
          />

          <div>
            <label htmlFor="refEmp">Data Pegawai (Jabatan Utama Personil)</label>
            <select
              id="refEmp"
              value={selectedEmployeeId}
              onChange={(e) => handleSelectEmployee(e.target.value)}
            >
              <option value="">-- Pilih Pegawai --</option>
              {availableEmployees.map((emp) => (
                <option key={emp.id} value={String(emp.id)}>
                  {emp.nama} · {emp.jabatan}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="refJabatanPegawaiSelect" style={{ marginBottom: 0, fontSize: 12 }}>
                Jabatan Pegawai (Data Pegawai)
              </label>
              {canManage && apiBaseUrl && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => {
                    setShowJabatanCrud((v) => !v)
                    setEditingJabatanIdx(null)
                    setJabatanDraft('')
                  }}
                >
                  {showJabatanCrud ? 'Tutup Kelola' : 'Kelola Jabatan'}
                </button>
              )}
            </div>
            <select
              id="refJabatanPegawaiSelect"
              value={employeeJabatanValue}
              onChange={(e) => applyEmployeeJabatan(e.target.value)}
            >
              <option value="">-- Pilih Jabatan Pegawai ({EMPTY_VALUE_TEXT}) --</option>
              {mergedJabatanOptions.map((jab) => (
                <option key={jab} value={jab}>
                  {jab}
                </option>
              ))}
            </select>

            {canManage && showJabatanCrud && (
              <div
                style={{
                  marginTop: 8,
                  padding: 10,
                  borderRadius: 0,
                  border: 'none',
                  borderBottom: '1px solid var(--bd)',
                  background: 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div className="row" style={{ gap: 6 }}>
                  <input
                    value={jabatanDraft}
                    onChange={(e) => setJabatanDraft(e.target.value)}
                    placeholder={
                      editingJabatanIdx !== null ? 'Ubah nama jabatan...' : 'Tambah jabatan baru...'
                    }
                    style={{ flex: 1, fontSize: 12 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={handleSaveJabatanCrud}
                  >
                    {editingJabatanIdx !== null ? 'Simpan' : 'Tambah'}
                  </button>
                  {editingJabatanIdx !== null && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '5px 8px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => {
                        setEditingJabatanIdx(null)
                        setJabatanDraft('')
                      }}
                    >
                      Batal
                    </button>
                  )}
                </div>
                <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {jabatanList.map((item, idx) => (
                    <div
                      key={`${item}-${idx}`}
                      className="row"
                      style={{
                        justifyContent: 'space-between',
                        fontSize: 12,
                        padding: '3px 6px',
                        borderRadius: 4,
                        background: 'var(--sf)',
                      }}
                    >
                      <span
                        style={{ cursor: 'pointer', flex: 1 }}
                        onClick={() => applyEmployeeJabatan(item)}
                      >
                        {item}
                      </span>
                      <div className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto' }}
                          onClick={() => {
                            setEditingJabatanIdx(idx)
                            setJabatanDraft(item)
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto', color: 'var(--err)' }}
                          onClick={() => handleDeleteJabatanCrud(idx)}
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 0,
              border: 'none',
              borderLeft: '3px solid var(--ac)',
              background: 'var(--acs)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <label htmlFor="skkSource" style={{ marginBottom: 0 }}>
              Sumber Dokumen / Folder dari Page CV
            </label>
            <select
              id="skkSource"
              value={selectedSkkSourceKey}
              onChange={(e) => setSelectedSkkSourceKey(e.target.value)}
            >
              {skkSourceFolders.length === 0 ? (
                <option value="">(Belum ada dokumen/folder dari Page CV)</option>
              ) : (
                skkSourceFolders.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))
              )}
            </select>

            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn o"
                onClick={handleExtractSkk}
                disabled={isBusy}
              >
                {isExtracting ? 'Mengekstrak SKK...' : 'Ambil Data SKK'}
              </button>
              <button
                type="button"
                className="btn o"
                onClick={() => triggerRenderPreview()}
                disabled={isBusy || !activeFile}
              >
                {isRenderingPreview ? 'Merender...' : 'Render Pratinjau'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleGenerateReferensi}
                disabled={isBusy || !activeFile}
              >
                {isBuilding ? 'Membuat...' : 'Buat Referensi (.docx)'}
              </button>
            </div>

            {skkSummary && (
              <div style={{ fontSize: 12 }}>
                Status Kumulatif:{' '}
                <b>
                  {skkSummary.totalHariEfektif} hari ({skkSummary.totalTahunEfektif} tahun) efektif
                </b>{' '}
                (mentah {skkSummary.totalHari} hari / {skkSummary.totalTahun} tahun) —{' '}
                <b>
                  {skkSummary.memenuhiMinimal4Tahun
                    ? `Memenuhi Minimal ${skkSummary.minHari ?? 1460} Hari (4 Tahun)`
                    : `Kurang ${skkSummary.kekuranganHari ?? Math.max(0, (skkSummary.minHari ?? 1460) - skkSummary.totalHariEfektif)} hari (${skkSummary.kekuranganTahun} tahun)`}
                </b>
              </div>
            )}
            {skkErrors.length > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--err)' }}>
                Gagal dibaca: {skkErrors.map((e) => e.fileName).join(', ')}
              </div>
            )}
            {statusMsg && <div style={{ fontSize: 12 }}>{statusMsg}</div>}
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 0,
              border: 'none',
              borderBottom: '1px solid var(--bd)',
              background: 'transparent',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b style={{ fontSize: 12.5 }}>Status &amp; Posisi Per Proyek</b>
              <span style={{ fontSize: 11, color: 'var(--mut)' }}>
                {projectRowIndices.length} item
              </span>
            </div>

            <div
              role="list"
              style={{
                maxHeight: 260,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingRight: 2,
              }}
            >
              {projectRowIndices.map((idx) => {
                const rawTitle = normalizeCleanText(values[`nama_proyek_${idx}`])
                const projectTitle =
                  rawTitle && rawTitle !== EMPTY_VALUE_TEXT ? rawTitle : `Proyek #${idx}`
                const rowStatus = normalizeEmploymentChoice(
                  values[`status_kepegawaian_${idx}`] ?? 'Tidak Tetap'
                )
                const rawJab = normalizeCleanText(values[`jabatan_${idx}`])
                const rowJabatan = rawJab === EMPTY_VALUE_TEXT ? '' : rawJab

                return (
                  <div
                    key={`proyek-list-${idx}`}
                    role="listitem"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 0,
                      border: 'none',
                      borderBottom: '1px solid var(--bd)',
                      background: 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={`#${idx} · ${projectTitle}`}
                    >
                      #{idx} · {projectTitle}
                    </div>

                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      <select
                        aria-label={`Posisi Penugasan proyek ${idx}`}
                        value={rowJabatan}
                        onChange={(e) => applyRowJabatan(idx, e.target.value)}
                        style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '5px 8px' }}
                      >
                        <option value="">-- jabatan_{idx} ({EMPTY_VALUE_TEXT}) --</option>
                        {mergedJabatanOptions.map((jab) => (
                          <option key={`jab-${idx}-${jab}`} value={jab}>
                            {jab}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label={`Status Kepegawaian proyek ${idx}`}
                        value={rowStatus}
                        onChange={(e) =>
                          applyRowEmploymentStatus(
                            idx,
                            normalizeEmploymentChoice(e.target.value)
                          )
                        }
                        style={{ width: 124, flexShrink: 0, fontSize: 12, padding: '5px 8px' }}
                      >
                        {EMPLOYMENT_STATUS_OPTIONS.map((opt) => (
                          <option key={`status-${idx}-${opt}`} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {hasPerusahaanPlaceholder && (
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="refPerusahaanSelect" style={{ marginBottom: 0, fontSize: 12 }}>
                  Nama Perusahaan
                </label>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => {
                    setShowPerusahaanCrud((v) => !v)
                    setEditingPerusahaanIdx(null)
                    setPerusahaanDraft('')
                  }}
                >
                  {showPerusahaanCrud ? 'Tutup Kelola' : 'Kelola List'}
                </button>
              </div>
              <select
                id="refPerusahaanSelect"
                value={activePerusahaanValue}
                onChange={(e) => applyPerusahaanValue(e.target.value)}
              >
                <option value="">-- Pilih Nama Perusahaan ({EMPTY_VALUE_TEXT}) --</option>
                {mergedPerusahaanOptions.map((comp) => (
                  <option key={comp} value={comp}>
                    {comp}
                  </option>
                ))}
              </select>

              {showPerusahaanCrud && (
                <div
                  style={{
                    marginTop: 8,
                    padding: 10,
                    borderRadius: 0,
                    border: 'none',
                    borderBottom: '1px solid var(--bd)',
                    background: 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      value={perusahaanDraft}
                      onChange={(e) => setPerusahaanDraft(e.target.value)}
                      placeholder={
                        editingPerusahaanIdx !== null
                          ? 'Ubah nama perusahaan...'
                          : 'Tambah perusahaan baru...'
                      }
                      style={{ flex: 1, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleSavePerusahaanCrud}
                    >
                      {editingPerusahaanIdx !== null ? 'Simpan' : 'Tambah'}
                    </button>
                    {editingPerusahaanIdx !== null && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 8px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => {
                          setEditingPerusahaanIdx(null)
                          setPerusahaanDraft('')
                        }}
                      >
                        Batal
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {perusahaanList.map((item, idx) => (
                      <div
                        key={`${item}-${idx}`}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '3px 6px',
                          borderRadius: 4,
                          background: 'var(--sf)',
                        }}
                      >
                        <span
                          style={{ cursor: 'pointer', flex: 1 }}
                          onClick={() => applyPerusahaanValue(item)}
                        >
                          {item}
                        </span>
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => {
                              setEditingPerusahaanIdx(idx)
                              setPerusahaanDraft(item)
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto', color: 'var(--err)' }}
                            onClick={() => handleDeletePerusahaanCrud(idx)}
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {hasTtdPlaceholder && (
            <div>
              <label style={{ fontSize: 12 }}>Tempat &amp; Tanggal Tanda Tangan</label>
              <div className="row" style={{ gap: 8 }}>
                <input
                  aria-label="Tempat Tanda Tangan"
                  value={ttdTempat}
                  onChange={(e) => setTtdTempat(e.target.value)}
                  placeholder="Tempat (mis. Ciamis)"
                  style={{ flex: 1 }}
                />
                <input
                  type="date"
                  aria-label="Tanggal Tanda Tangan"
                  value={ttdTanggalIso}
                  onChange={(e) => setTtdTanggalIso(e.target.value)}
                  style={{ width: 155 }}
                />
              </div>
              <div style={{ fontSize: 11, color: 'var(--mut)', marginTop: 4 }}>
                Hasil di dokumen: <b>{values.tempat_tanggal_pernyataan || EMPTY_VALUE_TEXT}</b>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visiblePlaceholders
              .filter((k) => !EMPLOYEE_JABATAN_KEYS.has(k.toLowerCase()))
              .map((key) => {
                const rawInputVal = values[key] ?? ''
                const displayInputVal =
                  rawInputVal === EMPTY_VALUE_TEXT ? '' : rawInputVal
                return (
                  <div key={key}>
                    <label htmlFor={`ref-${key}`} style={{ fontSize: 12 }}>
                      {key.replace(/[_-]+/g, ' ')}
                    </label>
                    <input
                      id={`ref-${key}`}
                      value={displayInputVal}
                      onChange={(e) => {
                        const nextVal = e.target.value
                        setValues((prev) =>
                          normalizePlaceholderValues({ ...prev, [key]: nextVal }, placeholders)
                        )
                        setIsPreviewDirty(true)
                      }}
                      placeholder={`${key.replace(/[_-]+/g, ' ')} (${EMPTY_VALUE_TEXT})`}
                    />
                  </div>
                )
              })}
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={handleSaveDocx}
              disabled={isBusy || !activeFile}
            >
              <IconDownload />
              <span>{isBuilding ? 'Menyiapkan...' : 'Simpan DOCX (.docx)'}</span>
            </button>
            <button
              type="button"
              className="btn o icon"
              title="Cetak dokumen"
              aria-label="Cetak dokumen"
              onClick={() => window.print()}
            >
              <IconPrint />
            </button>
          </div>
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <b>2. Pratinjau Dokumen Referensi</b>
              <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
            </div>
            <div className="row" style={{ gap: 8 }}>
              {isPreviewDirty && !isRenderingPreview && (
                <span style={{ fontSize: 11.5, color: 'var(--warn)', fontWeight: 500 }}>
                  Ada perubahan belum diperbarui
                </span>
              )}
              <button
                type="button"
                className="btn o icon"
                title="Perbarui pratinjau"
                aria-label="Perbarui pratinjau"
                onClick={() => triggerRenderPreview()}
                disabled={isBusy || !activeFile}
              >
                <IconRefresh />
              </button>
            </div>
          </div>

          {previewErrorMsg && (
            <div
              role="alert"
              className="dok-callout err"
              style={{ marginBottom: 10 }}
            >
              {previewErrorMsg}
            </div>
          )}

          <div className="preview-stage">
            <PreviewLoadingOverlay visible={isRenderingPreview} />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {pdfPreviewUrl ? (
                <iframe
                  src={`${pdfPreviewUrl}#toolbar=1&navpanes=0&view=FitH`}
                  title="Pratinjau PDF Referensi"
                  style={{ width: '100%', minHeight: 640, border: 'none', display: 'block' }}
                />
              ) : (
                <div ref={docxRootRef} />
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}