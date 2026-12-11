// Halaman Data Proyek: CRUD (admin & dev), cari, filter status, sinkronisasi PostgreSQL,
// dan tombol "Generate Dokumen".
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import type { Project, ProjectDeliverable, ProjectSpmkMetadata, ProjectStatus } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { Badge } from '../components/Badge'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { FloatingMenu } from '../components/FloatingMenu'
import { computeFloatingMenuPosition, type FloatingMenuPos } from '../components/floatingMenuPosition'
import { IconEdit, IconFileDoc, IconPlus, IconTrash, IconUpload } from '../components/ActionIcons'
import { ProjectAssignmentsPanel } from '../components/ProjectAssignmentsPanel'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'
import { buildApiHeaders } from '../services/httpClient'
import { AlertBanner } from '../components/ui/AlertBanner'
import { EmptyTableRow } from '../components/ui/EmptyTableRow'
import { PaginationBar } from '../components/ui/PaginationBar'
import {
  computeContractScheduleProgress,
  extractSpmkPdfSmart,
  formatIndonesianPeriod,
} from '../features/proyek/spmkParser'

type ProyekTab = 'proyek' | 'penugasan'
type Filter = 'Semua' | ProjectStatus
type SortKey = 'kode' | 'nama' | 'pic' | 'progres' | 'status'
type SortDir = 'asc' | 'desc'
type NewProject = Omit<Project, 'id'>

const PROJECT_PAGE_SIZE = 10
const DEFAULT_FIELD_TIMEZONE = 'Asia/Jakarta'
const DEFAULT_GEOFENCE_RADIUS_M = 250
const TIMEZONE_PRESETS = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'] as const
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

interface ProjectFormDraft {
  kode: string
  nama: string
  pic: string
  periode: string
  progres: string
  status: ProjectStatus
  timezone: string
  siteLat: string
  siteLng: string
  geofenceRadiusM: string
  startDate: string
  endDate: string
  nomorSpmk: string
  nomorKontrak: string
  tanggalKontrak: string
  penggunaJasa: string
  lokasi: string
  alamatInstansi: string
  ppkNama: string
  ppkNip: string
  ppkJabatan: string
  penyediaJasa: string
  direkturPenyedia: string
  durasiHari: string
  nilaiKontrak: string
  sumberDana: string
  deliverables: ProjectDeliverable[]
}

function isValidIanaTimezone(tz: string): boolean {
  const value = cleanText(tz)
  if (!value) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value })
    return true
  } catch {
    return false
  }
}

function normalizeOptionalNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

function normalizeOptionalDateYmd(raw: unknown): string | null {
  const val = cleanText(raw)
  if (!val) return null
  return YMD_RE.test(val) ? val : null
}

const FILTERS: Filter[] = ['Semua', 'Berjalan', 'Selesai', 'Tertunda']
const STATUSES: ProjectStatus[] = ['Berjalan', 'Selesai', 'Tertunda']

function cleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

function clampProgres(raw: unknown): number {
  const num = Number(raw)
  if (!Number.isFinite(num)) return 0
  return Math.min(100, Math.max(0, Math.round(num)))
}

function normalizeStatus(raw: unknown): ProjectStatus {
  const val = cleanText(raw)
  if (val === 'Selesai' || val === 'Tertunda') return val
  return 'Berjalan'
}

function generateProjectCode(existingCodes: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const code = `PRJ-${Math.floor(100 + Math.random() * 900)}`
    if (!existingCodes.has(code)) return code
  }
  return `PRJ-${Date.now().toString().slice(-4)}`
}

function normalizeProject(raw: unknown, idx: number): Project | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kode = cleanText(r.kode ?? r.kode_proyek ?? `PRJ-${100 + idx}`) || `PRJ-${100 + idx}`
  const nama = cleanText(r.nama ?? r.nama_proyek ?? '')
  const rawId = Number(r.id)
  const id = Number.isFinite(rawId) && rawId > 0 ? rawId : idx + 1
  if (!nama) return null

  const rawRadius = Number(r.geofenceRadiusM ?? r.geofence_radius_m)
  const geofenceRadiusM =
    Number.isInteger(rawRadius) && rawRadius >= 25 && rawRadius <= 10000
      ? rawRadius
      : DEFAULT_GEOFENCE_RADIUS_M

  const rawMeta = (r.spmkMetadata ?? r.spmk_metadata) as ProjectSpmkMetadata | undefined
  const spmkMetadata: ProjectSpmkMetadata | undefined =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : undefined

  return {
    id,
    companyId: cleanText(r.companyId ?? r.company_id ?? '') || undefined,
    kode,
    nama,
    pic: cleanText(r.pic ?? '') || '-',
    periode: cleanText(r.periode ?? '') || '-',
    progres: clampProgres(r.progres),
    status: normalizeStatus(r.status),
    timezone: cleanText(r.timezone ?? '') || DEFAULT_FIELD_TIMEZONE,
    siteLat: normalizeOptionalNumber(r.siteLat ?? r.site_lat),
    siteLng: normalizeOptionalNumber(r.siteLng ?? r.site_lng),
    geofenceRadiusM,
    startDate: normalizeOptionalDateYmd(r.startDate ?? r.start_date),
    endDate: normalizeOptionalDateYmd(r.endDate ?? r.end_date),
    spmkMetadata,
  }
}

function createEmptyDraft(kode = ''): ProjectFormDraft {
  return {
    kode,
    nama: '',
    pic: '',
    periode: '',
    progres: '0',
    status: 'Berjalan',
    timezone: DEFAULT_FIELD_TIMEZONE,
    siteLat: '',
    siteLng: '',
    geofenceRadiusM: String(DEFAULT_GEOFENCE_RADIUS_M),
    startDate: '',
    endDate: '',
    nomorSpmk: '',
    nomorKontrak: '',
    tanggalKontrak: '',
    penggunaJasa: '',
    lokasi: '',
    alamatInstansi: '',
    ppkNama: '',
    ppkNip: '',
    ppkJabatan: '',
    penyediaJasa: '',
    direkturPenyedia: '',
    durasiHari: '',
    nilaiKontrak: '',
    sumberDana: '',
    deliverables: [],
  }
}

function buildSpmkMetadataFromDraft(d: ProjectFormDraft): ProjectSpmkMetadata {
  const meta: ProjectSpmkMetadata = {}
  if (cleanText(d.nomorSpmk)) meta.nomorSpmk = cleanText(d.nomorSpmk)
  if (cleanText(d.nomorKontrak)) meta.nomorKontrak = cleanText(d.nomorKontrak)
  if (cleanText(d.tanggalKontrak)) meta.tanggalKontrak = cleanText(d.tanggalKontrak)
  if (cleanText(d.penggunaJasa)) meta.penggunaJasa = cleanText(d.penggunaJasa)
  if (cleanText(d.lokasi)) meta.lokasi = cleanText(d.lokasi)
  if (cleanText(d.alamatInstansi)) meta.alamatInstansi = cleanText(d.alamatInstansi)
  if (cleanText(d.ppkNama)) meta.ppkNama = cleanText(d.ppkNama)
  if (cleanText(d.ppkNip)) meta.ppkNip = cleanText(d.ppkNip)
  if (cleanText(d.ppkJabatan)) meta.ppkJabatan = cleanText(d.ppkJabatan)
  if (cleanText(d.penyediaJasa)) meta.penyediaJasa = cleanText(d.penyediaJasa)
  if (cleanText(d.direkturPenyedia)) meta.direkturPenyedia = cleanText(d.direkturPenyedia)
  if (cleanText(d.nilaiKontrak)) meta.nilaiKontrak = cleanText(d.nilaiKontrak)
  if (cleanText(d.sumberDana)) meta.sumberDana = cleanText(d.sumberDana)
  const dur = Number(d.durasiHari)
  if (Number.isFinite(dur) && dur > 0) meta.durasiHari = Math.round(dur)
  const cleanDeliv = d.deliverables
    .map((item) => ({ label: cleanText(item.label), done: Boolean(item.done) }))
    .filter((item) => item.label.length > 0)
  if (cleanDeliv.length > 0) meta.deliverables = cleanDeliv
  return meta
}

interface Props {
  active: boolean
  projects: Project[]
  session?: AuthSession | null
  activeCompanyId?: string
  isSystemDev?: boolean
  onGenerate: (project: Project) => void
  onAdd?: (p: NewProject) => void
  onUpdate?: (p: Project) => void
  onDelete?: (id: number) => void
}

export default function ProyekPage({
  active,
  projects,
  session,
  activeCompanyId: activeCompanyIdProp,
  isSystemDev = false,
  onGenerate,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const canCrud = session?.role === 'admin' || session?.role === 'dev'
  const apiBaseUrl = resolvePreviewServerBase()
  const sessionToken = session?.token ?? ''
  const activeCompanyId = activeCompanyIdProp || getStoredCompanyId()
  const activeCompanyCode = activeCompanyId.toUpperCase()

  const normalizeProjectList = (list: Project[]) =>
    list
      .map((p, idx) => normalizeProject(p, idx))
      .filter((p): p is Project => p !== null)

  const [companyScope, setCompanyScope] = useState(activeCompanyId)
  const [records, setRecords] = useState<Project[]>(() => normalizeProjectList(projects))

  const [activeTab, setActiveTab] = useState<ProyekTab>('proyek')
  const [selectedAssignmentProjectId, setSelectedAssignmentProjectId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('Semua')
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [openRowMenuId, setOpenRowMenuId] = useState<number | null>(null)
  const [openRowMenuPos, setOpenRowMenuPos] = useState<FloatingMenuPos | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const [draft, setDraft] = useState<ProjectFormDraft>(() => createEmptyDraft())
  const [loadingLabel, setLoadingLabel] = useState('')
  const [fetchingProjects, setFetchingProjects] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [modalError, setModalError] = useState('')
  const [spmkBanner, setSpmkBanner] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)
  const [newDeliverableText, setNewDeliverableText] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  if (companyScope !== activeCompanyId) {
    setCompanyScope(activeCompanyId)
    setRecords(normalizeProjectList(projects))
    setCurrentPage(1)
    setOpenRowMenuId(null)
    setOpenRowMenuPos(null)
    setErrorMessage('')
    setModalError('')
    setSpmkBanner(null)
    setStatusMessage('')
  }

  const dialog = useRef<HTMLDialogElement>(null)
  const spmkModalInputRef = useRef<HTMLInputElement>(null)
  const spmkToolbarInputRef = useRef<HTMLInputElement>(null)
  const actionSeqRef = useRef(0)

  function buildHeaders(withJson = false): Record<string, string> {
    return buildApiHeaders({
      token: sessionToken,
      companyId: activeCompanyId,
      baseUrl: apiBaseUrl,
      json: withJson,
    })
  }

  useEffect(() => {
    if (!active || !apiBaseUrl || !sessionToken) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        setFetchingProjects(true)
        try {
          const res = await fetch(`${apiBaseUrl}/api/projects`, {
            headers: buildApiHeaders({
              token: sessionToken,
              companyId: activeCompanyId,
              baseUrl: apiBaseUrl,
            }),
            signal: controller.signal,
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}))
            throw new Error(errBody?.error || 'Gagal memuat data proyek.')
          }
          const data = await res.json()
          if (controller.signal.aborted) return
          const rawList = Array.isArray(data?.projects) ? data.projects : []
          const normalized = rawList
            .map((item: unknown, idx: number) => normalizeProject(item, idx))
            .filter((item: Project | null): item is Project => item !== null)
          setRecords(normalized)
          setErrorMessage('')
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
          setErrorMessage(err instanceof Error ? err.message : 'Gagal terhubung ke server data proyek.')
        } finally {
          if (!controller.signal.aborted) {
            setFetchingProjects(false)
          }
        }
      })()
    }, 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, activeCompanyId, apiBaseUrl, sessionToken])

  const existingCodes = useMemo(() => {
    const set = new Set<string>()
    for (const r of records) {
      if (r.kode) set.add(r.kode)
    }
    return set
  }, [records])

  const filterCounts = useMemo(() => {
    const counts: Record<Filter, number> = {
      Semua: records.length,
      Berjalan: 0,
      Selesai: 0,
      Tertunda: 0,
    }
    for (const r of records) {
      if (r.status === 'Berjalan' || r.status === 'Selesai' || r.status === 'Tertunda') {
        counts[r.status] += 1
      }
    }
    return counts
  }, [records])

  const filteredList = useMemo(() => {
    const q = cleanText(query).toLowerCase()
    const matched = records.filter((p) => {
      const matchStatus = filter === 'Semua' || p.status === filter
      const searchable = `${p.kode} ${p.nama} ${p.pic} ${p.periode} ${p.status}`.toLowerCase()
      return matchStatus && searchable.includes(q)
    })
    if (!sortKey) return matched
    const mul = sortDir === 'asc' ? 1 : -1
    return [...matched].sort((a, b) => {
      if (sortKey === 'progres') {
        return ((a.progres || 0) - (b.progres || 0)) * mul
      }
      const valA =
        sortKey === 'kode'
          ? a.kode || ''
          : sortKey === 'nama'
            ? a.nama || ''
            : sortKey === 'pic'
              ? a.pic || ''
              : a.status || ''
      const valB =
        sortKey === 'kode'
          ? b.kode || ''
          : sortKey === 'nama'
            ? b.nama || ''
            : sortKey === 'pic'
              ? b.pic || ''
              : b.status || ''
      return valA.localeCompare(valB, 'id', { numeric: true, sensitivity: 'base' }) * mul
    })
  }, [records, filter, query, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(filteredList.length / PROJECT_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const pageStartIndex = (safePage - 1) * PROJECT_PAGE_SIZE
  const pagedList = useMemo(
    () => filteredList.slice(pageStartIndex, pageStartIndex + PROJECT_PAGE_SIZE),
    [filteredList, pageStartIndex]
  )

  const toggleSort = (key: SortKey) => {
    setCurrentPage(1)
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
    } else {
      setSortKey(null)
      setSortDir('asc')
    }
  }

  const sortArrow = (key: SortKey) => {
    if (sortKey !== key) return '⇅'
    return sortDir === 'asc' ? '▲' : '▼'
  }

  const openCreateDialog = () => {
    if (!canCrud || loadingLabel) return
    setModalError('')
    setSpmkBanner(null)
    setNewDeliverableText('')
    setErrorMessage('')
    setEditingId(null)
    setDraft(createEmptyDraft(generateProjectCode(existingCodes)))
    dialog.current?.showModal()
  }

  const openEditDialog = (proj: Project, fallbackId = 0) => {
    if (!canCrud || loadingLabel) return
    const targetId = proj.id ?? fallbackId
    const meta = proj.spmkMetadata ?? {}
    setModalError('')
    setSpmkBanner(null)
    setNewDeliverableText('')
    setErrorMessage('')
    setEditingId(targetId)
    setDraft({
      kode: proj.kode,
      nama: proj.nama,
      pic: proj.pic,
      periode: proj.periode,
      progres: String(proj.progres),
      status: proj.status,
      timezone: proj.timezone || DEFAULT_FIELD_TIMEZONE,
      siteLat: proj.siteLat !== null && proj.siteLat !== undefined ? String(proj.siteLat) : '',
      siteLng: proj.siteLng !== null && proj.siteLng !== undefined ? String(proj.siteLng) : '',
      geofenceRadiusM: String(proj.geofenceRadiusM ?? DEFAULT_GEOFENCE_RADIUS_M),
      startDate: proj.startDate || '',
      endDate: proj.endDate || '',
      nomorSpmk: meta.nomorSpmk || '',
      nomorKontrak: meta.nomorKontrak || '',
      tanggalKontrak: meta.tanggalKontrak || '',
      penggunaJasa: meta.penggunaJasa || '',
      lokasi: meta.lokasi || '',
      alamatInstansi: meta.alamatInstansi || '',
      ppkNama: meta.ppkNama || '',
      ppkNip: meta.ppkNip || '',
      ppkJabatan: meta.ppkJabatan || '',
      penyediaJasa: meta.penyediaJasa || '',
      direkturPenyedia: meta.direkturPenyedia || '',
      durasiHari: meta.durasiHari ? String(meta.durasiHari) : '',
      nilaiKontrak: meta.nilaiKontrak || '',
      sumberDana: meta.sumberDana || '',
      deliverables: Array.isArray(meta.deliverables) ? meta.deliverables.map((d) => ({ ...d })) : [],
    })
    dialog.current?.showModal()
  }

  const closeDialog = () => {
    if (loadingLabel) return
    setEditingId(null)
    setModalError('')
    setSpmkBanner(null)
    setNewDeliverableText('')
    setDraft(createEmptyDraft())
    dialog.current?.close()
  }

  const handleAutoFillSpmk = async (e: ChangeEvent<HTMLInputElement>, openNewModal: boolean) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !canCrud || loadingLabel) return

    if (openNewModal) {
      setModalError('')
      setSpmkBanner(null)
      setNewDeliverableText('')
      setErrorMessage('')
      setEditingId(null)
      setDraft(createEmptyDraft(generateProjectCode(existingCodes)))
      dialog.current?.showModal()
    }

    const startedAtMs = Date.now()
    setModalError('')
    setSpmkBanner(null)
    setLoadingLabel('Membaca dokumen SPMK...')
    setUploadProgress({
      title: 'Auto-Isi Proyek dari SPMK',
      currentIndex: 1,
      totalFiles: 1,
      currentFileName: file.name,
      stageLabel: 'Menganalisis dokumen SPMK/Kontrak…',
      uploadedCount: 0,
      autoTemplatizedCount: 0,
      convertedDocCount: 0,
      startedAtMs,
    })

    try {
      const res = await extractSpmkPdfSmart(file, {
        apiBaseUrl,
        sessionToken,
        activeCompanyId,
        onStage: (stage) => {
          setUploadProgress({
            title: 'Auto-Isi Proyek dari SPMK',
            currentIndex: 1,
            totalFiles: 1,
            currentFileName: file.name,
            stageLabel: stage,
            uploadedCount: 0,
            autoTemplatizedCount: 0,
            convertedDocCount: 0,
            startedAtMs,
          })
        },
      })
      const ext = res.extracted
      const hasAny = Boolean(
        ext.nama || ext.nomorSpmk || ext.nomorKontrak || ext.penggunaJasa || ext.startDate
      )
      if (!hasAny) {
        setSpmkBanner({
          tone: 'warn',
          text: `Data SPMK belum terbaca dari "${file.name}". Silakan isi kolom secara manual.`,
        })
        return
      }

      setDraft((prev) => {
        const nextStart = ext.startDate || prev.startDate
        const nextEnd = ext.endDate || prev.endDate
        const nextStatus = ext.suggestedStatus || prev.status
        const schedule = computeContractScheduleProgress(nextStart, nextEnd, nextStatus)
        return {
          ...prev,
          nama: ext.nama || prev.nama,
          pic: ext.direkturPenyedia || prev.pic,
          periode: ext.periode || formatIndonesianPeriod(nextStart, nextEnd) || prev.periode,
          status: nextStatus,
          progres: nextStart && nextEnd ? String(schedule.percent) : prev.progres,
          timezone: ext.suggestedTimezone || prev.timezone,
          startDate: nextStart,
          endDate: nextEnd,
          nomorSpmk: ext.nomorSpmk || prev.nomorSpmk,
          nomorKontrak: ext.nomorKontrak || prev.nomorKontrak,
          tanggalKontrak: ext.tanggalKontrak || prev.tanggalKontrak,
          penggunaJasa: ext.penggunaJasa || prev.penggunaJasa,
          lokasi: ext.lokasi || prev.lokasi,
          alamatInstansi: ext.alamatInstansi || prev.alamatInstansi,
          ppkNama: ext.ppkNama || prev.ppkNama,
          ppkNip: ext.ppkNip || prev.ppkNip,
          ppkJabatan: ext.ppkJabatan || prev.ppkJabatan,
          penyediaJasa: ext.penyediaJasa || prev.penyediaJasa,
          direkturPenyedia: ext.direkturPenyedia || prev.direkturPenyedia,
          durasiHari: ext.durasiHari ? String(ext.durasiHari) : prev.durasiHari,
          nilaiKontrak: ext.nilaiKontrak || prev.nilaiKontrak,
          sumberDana: ext.sumberDana || prev.sumberDana,
          deliverables:
            ext.deliverables && ext.deliverables.length > 0 ? ext.deliverables : prev.deliverables,
        }
      })

      const engineText =
        res.engine === 'local-text'
          ? 'Teks Digital Lokal (0 kuota AI)'
          : res.engine === 'gemini-vision'
            ? `Gemini Vision AI${res.model ? ` · ${res.model}` : ''}`
            : 'Parser Lokal (Fallback)'
      setSpmkBanner({
        tone: 'ok',
        text: `Dokumen "${file.name}" berhasil dibaca via ${engineText}. Periksa data hasil ekstraksi lalu tekan Simpan.`,
      })
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal membaca dokumen PDF SPMK.')
    } finally {
      setLoadingLabel('')
      setUploadProgress(null)
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || loadingLabel) return

    const nama = cleanText(draft.nama)
    if (!nama) {
      setModalError('Nama proyek wajib diisi.')
      return
    }

    const timezone = cleanText(draft.timezone) || DEFAULT_FIELD_TIMEZONE
    if (!isValidIanaTimezone(timezone)) {
      setModalError('Zona waktu proyek tidak valid. Contoh: Asia/Jakarta.')
      return
    }

    const rawLat = cleanText(draft.siteLat)
    const rawLng = cleanText(draft.siteLng)
    if ((rawLat && !rawLng) || (!rawLat && rawLng)) {
      setModalError('Koordinat Latitude dan Longitude harus diisi berpasangan atau dikosongkan keduanya.')
      return
    }

    let siteLat: number | null = null
    let siteLng: number | null = null
    if (rawLat && rawLng) {
      const parsedLat = Number(rawLat)
      const parsedLng = Number(rawLng)
      if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
        setModalError('Latitude lokasi harus berupa angka antara -90 dan 90.')
        return
      }
      if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
        setModalError('Longitude lokasi harus berupa angka antara -180 dan 180.')
        return
      }
      siteLat = parsedLat
      siteLng = parsedLng
    }

    const rawRadius = cleanText(draft.geofenceRadiusM)
    const geofenceRadiusM = rawRadius === '' ? DEFAULT_GEOFENCE_RADIUS_M : Number(rawRadius)
    if (!Number.isInteger(geofenceRadiusM) || geofenceRadiusM < 25 || geofenceRadiusM > 10000) {
      setModalError('Radius area absen harus bilangan bulat antara 25 hingga 10000 meter.')
      return
    }

    const startDate = cleanText(draft.startDate) || null
    const endDate = cleanText(draft.endDate) || null
    if (startDate && !YMD_RE.test(startDate)) {
      setModalError('Format tanggal mulai proyek tidak valid.')
      return
    }
    if (endDate && !YMD_RE.test(endDate)) {
      setModalError('Format tanggal selesai proyek tidak valid.')
      return
    }
    if (startDate && endDate && endDate < startDate) {
      setModalError('Tanggal selesai proyek tidak boleh lebih awal dari tanggal mulai.')
      return
    }

    const seq = ++actionSeqRef.current
    setModalError('')
    setErrorMessage('')

    const kode = cleanText(draft.kode) || generateProjectCode(existingCodes)
    const pic = cleanText(draft.pic) || '-'
    const periode = cleanText(draft.periode) || formatIndonesianPeriod(startDate, endDate) || '-'
    const status = normalizeStatus(draft.status)
    const spmkMetadata = buildSpmkMetadataFromDraft(draft)
    const doneDelivCount = (spmkMetadata.deliverables || []).filter((d) => d.done).length
    const totalDelivCount = (spmkMetadata.deliverables || []).length
    const autoSchedule = computeContractScheduleProgress(startDate, endDate, status)
    const progres =
      totalDelivCount > 0 && doneDelivCount > 0
        ? Math.round((doneDelivCount / totalDelivCount) * 100)
        : startDate && endDate
          ? autoSchedule.percent
          : clampProgres(draft.progres)
    const fieldConfig = {
      timezone,
      siteLat,
      siteLng,
      geofenceRadiusM,
      startDate,
      endDate,
      spmkMetadata,
    }

    if (editingId !== null) {
      const updatedDraft: Project = {
        id: editingId,
        kode,
        nama,
        pic,
        periode,
        progres,
        status,
        ...fieldConfig,
      }
      try {
        setLoadingLabel('Menyimpan perubahan proyek...')
        let saved = updatedDraft
        if (apiBaseUrl && sessionToken) {
          const res = await fetch(`${apiBaseUrl}/api/projects/${editingId}`, {
            method: 'PUT',
            headers: buildHeaders(true),
            body: JSON.stringify(updatedDraft),
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}))
            throw new Error(errBody?.error || 'Gagal memperbarui proyek.')
          }
          const data = await res.json()
          saved = normalizeProject(data?.project, 0) ?? updatedDraft
        }
        if (seq !== actionSeqRef.current) return

        setRecords((prev) => prev.map((item, idx) => ((item.id ?? idx + 1) === editingId ? saved : item)))
        onUpdate?.(saved)
        setStatusMessage(`Proyek "${saved.nama}" (${saved.kode}) berhasil diperbarui.`)
        setEditingId(null)
        setDraft(createEmptyDraft())
        dialog.current?.close()
      } catch (err) {
        if (seq !== actionSeqRef.current) return
        setModalError(err instanceof Error ? err.message : 'Gagal menyimpan perubahan proyek.')
      } finally {
        if (seq === actionSeqRef.current) setLoadingLabel('')
      }
      return
    }

    const tempId = records.reduce((max, item, idx) => Math.max(max, item.id ?? idx + 1), 100) + 1
    const createdDraft: Project = {
      id: tempId,
      kode,
      nama,
      pic,
      periode,
      progres,
      status,
      ...fieldConfig,
    }

    try {
      setLoadingLabel('Menyimpan data proyek...')
      let created = createdDraft
      if (apiBaseUrl && sessionToken) {
        const res = await fetch(`${apiBaseUrl}/api/projects`, {
          method: 'POST',
          headers: buildHeaders(true),
          body: JSON.stringify({ kode, nama, pic, periode, progres, status, ...fieldConfig }),
        })
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || 'Gagal menyimpan proyek baru.')
        }
        const data = await res.json()
        created = normalizeProject(data?.project, 0) ?? createdDraft
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => [...prev, created])
      onAdd?.({
        kode: created.kode,
        nama: created.nama,
        pic: created.pic,
        periode: created.periode,
        progres: created.progres,
        status: created.status,
        timezone: created.timezone,
        siteLat: created.siteLat,
        siteLng: created.siteLng,
        geofenceRadiusM: created.geofenceRadiusM,
        startDate: created.startDate,
        endDate: created.endDate,
        spmkMetadata: created.spmkMetadata,
      })
      setStatusMessage(`Proyek baru "${created.nama}" (${created.kode}) berhasil ditambahkan.`)
      setEditingId(null)
      setDraft(createEmptyDraft())
      dialog.current?.close()
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setModalError(err instanceof Error ? err.message : 'Gagal menambahkan proyek.')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const executeRemove = async (proj: Project, targetId: number) => {
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    try {
      setLoadingLabel('Menghapus proyek...')
      if (apiBaseUrl && sessionToken && targetId > 0) {
        const res = await fetch(`${apiBaseUrl}/api/projects/${targetId}`, {
          method: 'DELETE',
          headers: buildHeaders(false),
        })
        if (!res.ok && res.status !== 404) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || 'Gagal menghapus proyek.')
        }
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => prev.filter((item, idx) => (item.id ?? idx + 1) !== targetId))
      onDelete?.(targetId)
      setStatusMessage(`Proyek "${proj.nama}" (${proj.kode}) telah dihapus.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus proyek.')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const remove = (proj: Project, fallbackId = 0) => {
    if (!canCrud || loadingLabel) return
    const targetId = proj.id ?? fallbackId
    setConfirmState({
      title: 'Hapus Permanen Proyek?',
      description: 'Data proyek yang dihapus tidak dapat dikembalikan.',
      detail: `Kode: ${proj.kode} · Nama: ${proj.nama} · PIC: ${proj.pic}`,
      confirmLabel: 'Hapus Proyek',
      tone: 'danger',
      onConfirm: () => executeRemove(proj, targetId),
    })
  }

  return (
    <section id="proyek" className={active ? 'on' : undefined}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {activeTab === 'proyek' && (
          <div style={{ flex: '1 1 220px', minWidth: 180 }}>
            <input
              type="search"
              aria-label="Cari proyek"
              placeholder="Cari kode, nama proyek, PIC, atau periode..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setCurrentPage(1)
              }}
            />
          </div>
        )}

        <div className="row" style={{ gap: 8, alignItems: 'center', marginLeft: 'auto', flexWrap: 'wrap' }}>
          {activeTab === 'proyek' && (
            <select
              aria-label="Filter status proyek"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as Filter)
                setCurrentPage(1)
              }}
              style={{ width: 'auto', minWidth: 165 }}
            >
              {FILTERS.map((f) => (
                <option key={f} value={f}>
                  Status: {f} ({filterCounts[f]})
                </option>
              ))}
            </select>
          )}

          <div className="row" role="tablist" aria-label="Sub-panel Proyek" style={{ gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'proyek'}
              className={`btn ${activeTab === 'proyek' ? 'on' : 'o'}`}
              onClick={() => setActiveTab('proyek')}
            >
              Daftar Proyek ({records.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'penugasan'}
              className={`btn ${activeTab === 'penugasan' ? 'on' : 'o'}`}
              onClick={() => {
                setSelectedAssignmentProjectId(null)
                setActiveTab('penugasan')
              }}
            >
              Penugasan Lapangan
            </button>
          </div>

          {canCrud && activeTab === 'proyek' && (
            <>
              <input
                ref={spmkToolbarInputRef}
                type="file"
                accept=".pdf,application/pdf"
                style={{ display: 'none' }}
                onChange={(ev) => void handleAutoFillSpmk(ev, true)}
              />
              <button
                type="button"
                className="btn o icon"
                onClick={() => spmkToolbarInputRef.current?.click()}
                disabled={Boolean(loadingLabel)}
                data-tip="Impor Proyek dari PDF SPMK"
                title="Impor Proyek dari PDF SPMK"
                aria-label="Impor Proyek dari PDF SPMK"
              >
                <IconUpload />
              </button>
              <button
                type="button"
                className="btn icon"
                onClick={openCreateDialog}
                disabled={Boolean(loadingLabel)}
                data-tip="Tambah Proyek"
                title="Tambah Proyek"
                aria-label="Tambah Proyek"
              >
                <IconPlus />
              </button>
            </>
          )}
        </div>
      </div>

      {activeTab === 'penugasan' ? (
        <ProjectAssignmentsPanel
          key={`${activeCompanyId}:${selectedAssignmentProjectId ?? 'all'}`}
          active={active && activeTab === 'penugasan'}
          canCrud={canCrud}
          isSystemDev={isSystemDev}
          activeCompanyId={activeCompanyId}
          projects={records}
          initialProjectId={selectedAssignmentProjectId}
        />
      ) : (
        <>

      {active && loadingLabel && (
        <div className="floating-busy-pill" role="status" aria-live="polite">
          <span className="floating-busy-dot" aria-hidden="true" />
          <span>{loadingLabel}</span>
        </div>
      )}

      {errorMessage && <AlertBanner tone="err">{errorMessage}</AlertBanner>}

      {statusMessage && <AlertBanner tone="ok">{statusMessage}</AlertBanner>}

      <div className="card scroll">
        <table>
          <thead>
            <tr>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'kode' ? ' active' : ''}`}
                  onClick={() => toggleSort('kode')}
                  title="Urutkan berdasarkan Kode Proyek"
                >
                  <span>Kode</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('kode')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nama' ? ' active' : ''}`}
                  onClick={() => toggleSort('nama')}
                  title="Urutkan berdasarkan Nama Proyek"
                >
                  <span>Nama Proyek</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nama')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'pic' ? ' active' : ''}`}
                  onClick={() => toggleSort('pic')}
                  title="Urutkan berdasarkan PIC"
                >
                  <span>PIC</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('pic')}
                  </span>
                </button>
              </th>
              <th>Periode</th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'progres' ? ' active' : ''}`}
                  onClick={() => toggleSort('progres')}
                  title="Urutkan berdasarkan Progres"
                >
                  <span>Progres</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('progres')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'status' ? ' active' : ''}`}
                  onClick={() => toggleSort('status')}
                  title="Urutkan berdasarkan Status"
                >
                  <span>Status</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('status')}
                  </span>
                </button>
              </th>
              <th style={{ textAlign: 'right' }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {pagedList.length === 0 && (
              <EmptyTableRow
                colSpan={7}
                loading={fetchingProjects}
                loadingText="Memuat daftar proyek..."
                emptyText="Tidak ada data proyek yang cocok."
              />
            )}
            {pagedList.map((p, i) => {
              const rowId = p.id ?? pageStartIndex + i + 1
              const meta = p.spmkMetadata ?? {}
              const schedule = computeContractScheduleProgress(p.startDate, p.endDate, p.status)
              const delivList = meta.deliverables ?? []
              const delivDone = delivList.filter((d) => d.done).length
              const displayPct =
                delivList.length > 0 && delivDone > 0
                  ? Math.round((delivDone / delivList.length) * 100)
                  : p.startDate && p.endDate
                    ? schedule.percent
                    : p.progres
              return (
                <tr key={rowId}>
                  <td>
                    <code className="emp-code">{p.kode}</code>
                  </td>
                  <td>
                    <b>{p.nama}</b>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginTop: 4,
                        fontSize: 11.5,
                        color: 'var(--tx2)',
                      }}
                    >
                      {meta.penggunaJasa && <span>{meta.penggunaJasa}</span>}
                      {meta.penggunaJasa && (meta.nomorSpmk || meta.nomorKontrak) && <span>·</span>}
                      {meta.nomorSpmk ? (
                        <span>SPMK: {meta.nomorSpmk}</span>
                      ) : meta.nomorKontrak ? (
                        <span>Kontrak: {meta.nomorKontrak}</span>
                      ) : null}
                      {meta.lokasi && (
                        <>
                          {(meta.penggunaJasa || meta.nomorSpmk || meta.nomorKontrak) && <span>·</span>}
                          <span>{meta.lokasi}</span>
                        </>
                      )}
                      {!meta.penggunaJasa && !meta.nomorSpmk && !meta.nomorKontrak && !meta.lokasi && (
                        <span>Zona Waktu: {p.timezone || DEFAULT_FIELD_TIMEZONE}</span>
                      )}
                    </div>
                  </td>
                  <td>{p.pic}</td>
                  <td>
                    <div>{p.periode}</div>
                    {meta.durasiHari ? (
                      <div style={{ fontSize: 11, color: 'var(--tx2)', marginTop: 2 }}>
                        {meta.durasiHari} Hari Kalender
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="bar">
                        <i style={{ width: `${displayPct}%` }} />
                      </span>
                      <span>{displayPct}%</span>
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        marginTop: 2,
                        color: schedule.phase === 'lewat' ? 'var(--err)' : 'var(--tx2)',
                      }}
                    >
                      {delivList.length > 0
                        ? `Hasil: ${delivDone}/${delivList.length}${p.startDate && p.endDate ? ` · ${schedule.label}` : ''}`
                        : schedule.label}
                    </div>
                  </td>
                  <td>
                    <Badge status={p.status} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                      <button
                        type="button"
                        className="btn o icon accent"
                        title={`Buat dokumen untuk proyek — ${p.nama}`}
                        aria-label={`Buat dokumen untuk ${p.nama}`}
                        onClick={() => onGenerate(p)}
                        disabled={Boolean(loadingLabel)}
                      >
                        <IconFileDoc />
                      </button>
                      {canCrud && (
                        <div className="header-dropdown">
                          <button
                            type="button"
                            data-floating-menu-trigger="1"
                            className={`btn o icon${openRowMenuId === rowId ? ' on' : ''}`}
                            title="Aksi lainnya"
                            aria-label={`Aksi lainnya untuk ${p.nama}`}
                            aria-haspopup="menu"
                            aria-expanded={openRowMenuId === rowId}
                            onClick={(ev) => {
                              if (openRowMenuId === rowId) {
                                setOpenRowMenuId(null)
                                setOpenRowMenuPos(null)
                                return
                              }
                              setOpenRowMenuId(rowId)
                              setOpenRowMenuPos(
                                computeFloatingMenuPosition(ev.currentTarget, {
                                  menuWidth: 176,
                                  estimatedHeight: 110,
                                })
                              )
                            }}
                            disabled={Boolean(loadingLabel)}
                          >
                            ⋮
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {(() => {
        const activeIdx =
          openRowMenuId === null
            ? -1
            : pagedList.findIndex((p, i) => (p.id ?? pageStartIndex + i + 1) === openRowMenuId)
        const activeProject = activeIdx >= 0 ? pagedList[activeIdx] : null
        const activeRowId = activeProject ? (activeProject.id ?? pageStartIndex + activeIdx + 1) : null
        const closeMenu = () => {
          setOpenRowMenuId(null)
          setOpenRowMenuPos(null)
        }
        return (
          <FloatingMenu
            open={Boolean(activeProject && activeRowId !== null)}
            pos={openRowMenuPos}
            onClose={closeMenu}
            minWidth={176}
          >
            {activeProject && activeRowId !== null && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeMenu()
                    setSelectedAssignmentProjectId(activeRowId)
                    setActiveTab('penugasan')
                  }}
                >
                  <span>Penugasan Lapangan</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeMenu()
                    openEditDialog(activeProject, activeRowId)
                  }}
                >
                  <IconEdit />
                  <span>Edit Proyek</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  style={{ color: 'var(--err)' }}
                  onClick={() => {
                    closeMenu()
                    remove(activeProject, activeRowId)
                  }}
                >
                  <IconTrash />
                  <span>Hapus Proyek</span>
                </button>
              </>
            )}
          </FloatingMenu>
        )
      })()}

      <PaginationBar
        currentPage={safePage}
        totalPages={totalPages}
        totalFiltered={filteredList.length}
        totalAll={records.length}
        pageStartIndex={pageStartIndex}
        pageSize={PROJECT_PAGE_SIZE}
        itemLabel="proyek"
        extraMeta={
          <>
            {' '}
            · Perusahaan aktif: <b>{activeCompanyCode}</b>
          </>
        }
        onPageChange={setCurrentPage}
      />
        </>
      )}

      {canCrud && (
        <dialog
          ref={dialog}
          style={{ maxWidth: 740, width: '95vw' }}
          onCancel={(e) => {
            if (loadingLabel) {
              e.preventDefault()
              return
            }
            setEditingId(null)
            setModalError('')
            setSpmkBanner(null)
            setDraft(createEmptyDraft())
          }}
        >
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <input
              ref={spmkModalInputRef}
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              onChange={(ev) => void handleAutoFillSpmk(ev, false)}
            />

            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <b style={{ fontSize: 16 }}>
                  {editingId !== null ? 'Edit Data Proyek & SPMK' : 'Tambah Proyek & Auto-Isi SPMK'}
                </b>
                <div className="sub" style={{ fontSize: 11.5, marginTop: 2 }}>
                  Progres waktu kontrak dihitung otomatis dari tanggal mulai &amp; selesai SPMK.
                </div>
              </div>
              <button
                type="button"
                className="btn o"
                onClick={() => spmkModalInputRef.current?.click()}
                disabled={Boolean(loadingLabel)}
              >
                Auto-Isi dari PDF SPMK
              </button>
            </div>

            {modalError && <AlertBanner tone="err">{modalError}</AlertBanner>}
            {spmkBanner && <AlertBanner tone={spmkBanner.tone}>{spmkBanner.text}</AlertBanner>}

            <div
              style={{
                maxHeight: '58vh',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                paddingRight: 4,
              }}
            >
              <div className="grid2" style={{ gap: 10 }}>
                <div>
                  <label htmlFor="prj-kode">Kode Proyek</label>
                  <input
                    id="prj-kode"
                    value={draft.kode}
                    onChange={(e) => setDraft((prev) => ({ ...prev, kode: e.target.value }))}
                    placeholder="PRJ-001"
                  />
                </div>
                <div>
                  <label htmlFor="prj-status">Status</label>
                  <select
                    id="prj-status"
                    value={draft.status}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, status: normalizeStatus(e.target.value) }))
                    }
                  >
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ gridColumn: '1 / -1' }}>
                  <label htmlFor="prj-nama">Nama Proyek / Paket Pekerjaan</label>
                  <input
                    id="prj-nama"
                    value={draft.nama}
                    onChange={(e) => setDraft((prev) => ({ ...prev, nama: e.target.value }))}
                    placeholder="Nama paket pekerjaan sesuai SPMK / Kontrak"
                    required
                  />
                </div>

                <div>
                  <label htmlFor="prj-spmk">Nomor SPMK</label>
                  <input
                    id="prj-spmk"
                    value={draft.nomorSpmk}
                    onChange={(e) => setDraft((prev) => ({ ...prev, nomorSpmk: e.target.value }))}
                    placeholder="mis. 392/IX/DPUPR-BM/2024"
                  />
                </div>
                <div>
                  <label htmlFor="prj-kontrak">Nomor Kontrak / Perjanjian</label>
                  <input
                    id="prj-kontrak"
                    value={draft.nomorKontrak}
                    onChange={(e) => setDraft((prev) => ({ ...prev, nomorKontrak: e.target.value }))}
                    placeholder="mis. 391/IX/DPUPR-BM/2024"
                  />
                </div>

                <div>
                  <label htmlFor="prj-pengguna">Pengguna Jasa / Instansi</label>
                  <input
                    id="prj-pengguna"
                    value={draft.penggunaJasa}
                    onChange={(e) => setDraft((prev) => ({ ...prev, penggunaJasa: e.target.value }))}
                    placeholder="Dinas / Instansi Pemberi Tugas"
                  />
                </div>
                <div>
                  <label htmlFor="prj-lokasi">Lokasi Proyek</label>
                  <input
                    id="prj-lokasi"
                    value={draft.lokasi}
                    onChange={(e) => setDraft((prev) => ({ ...prev, lokasi: e.target.value }))}
                    placeholder="Kabupaten/Kota, Provinsi"
                  />
                </div>

                <div>
                  <label htmlFor="prj-start-date">Tanggal Mulai Kerja</label>
                  <input
                    id="prj-start-date"
                    type="date"
                    value={draft.startDate}
                    onChange={(e) => {
                      const nextStart = e.target.value
                      setDraft((prev) => ({
                        ...prev,
                        startDate: nextStart,
                        periode: formatIndonesianPeriod(nextStart, prev.endDate) || prev.periode,
                      }))
                    }}
                  />
                </div>
                <div>
                  <label htmlFor="prj-end-date">Tanggal Selesai</label>
                  <input
                    id="prj-end-date"
                    type="date"
                    value={draft.endDate}
                    onChange={(e) => {
                      const nextEnd = e.target.value
                      setDraft((prev) => ({
                        ...prev,
                        endDate: nextEnd,
                        periode: formatIndonesianPeriod(prev.startDate, nextEnd) || prev.periode,
                      }))
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="prj-durasi">Durasi (Hari Kalender)</label>
                  <input
                    id="prj-durasi"
                    type="number"
                    min={1}
                    max={3650}
                    value={draft.durasiHari}
                    onChange={(e) => setDraft((prev) => ({ ...prev, durasiHari: e.target.value }))}
                    placeholder="mis. 60"
                  />
                </div>
                <div>
                  <label htmlFor="prj-periode">Periode Tampil</label>
                  <input
                    id="prj-periode"
                    value={draft.periode}
                    onChange={(e) => setDraft((prev) => ({ ...prev, periode: e.target.value }))}
                    placeholder="Otomatis dari tanggal mulai–selesai"
                  />
                </div>

                <div>
                  <label htmlFor="prj-ppk">Pejabat Penandatangan Kontrak (PPK / KPA)</label>
                  <input
                    id="prj-ppk"
                    value={draft.ppkNama}
                    onChange={(e) => setDraft((prev) => ({ ...prev, ppkNama: e.target.value }))}
                    placeholder="Nama & gelar PPK/KPA"
                  />
                </div>
                <div>
                  <label htmlFor="prj-ppk-nip">NIP PPK / KPA</label>
                  <input
                    id="prj-ppk-nip"
                    value={draft.ppkNip}
                    onChange={(e) => setDraft((prev) => ({ ...prev, ppkNip: e.target.value }))}
                    placeholder="Opsional"
                  />
                </div>

                <div>
                  <label htmlFor="prj-pic">PIC / Direktur Penyedia</label>
                  <input
                    id="prj-pic"
                    value={draft.pic}
                    onChange={(e) => setDraft((prev) => ({ ...prev, pic: e.target.value }))}
                    placeholder="Nama PIC / Direktur"
                  />
                </div>
                <div>
                  <label htmlFor="prj-nilai">Nilai Kontrak (Opsional)</label>
                  <input
                    id="prj-nilai"
                    value={draft.nilaiKontrak}
                    onChange={(e) => setDraft((prev) => ({ ...prev, nilaiKontrak: e.target.value }))}
                    placeholder="mis. Rp 250.000.000"
                  />
                </div>
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--bd)',
                  paddingTop: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div>
                  <b style={{ fontSize: 13 }}>Checklist Hasil Pekerjaan (Opsional)</b>
                  <div className="sub" style={{ fontSize: 11.5 }}>
                    Diisi otomatis dari poin Hasil Pekerjaan SPMK. Centang jika dokumen sudah selesai.
                  </div>
                </div>
                {draft.deliverables.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {draft.deliverables.map((item, idx) => (
                      <div
                        key={`${idx}-${item.label}`}
                        className="row"
                        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                      >
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            margin: 0,
                            fontSize: 12.5,
                            cursor: 'pointer',
                            textDecoration: item.done ? 'line-through' : 'none',
                            opacity: item.done ? 0.7 : 1,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={item.done}
                            onChange={(ev) =>
                              setDraft((prev) => ({
                                ...prev,
                                deliverables: prev.deliverables.map((d, i) =>
                                  i === idx ? { ...d, done: ev.target.checked } : d
                                ),
                              }))
                            }
                          />
                          <span>{item.label}</span>
                        </label>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 8px', fontSize: 11, minHeight: 'auto' }}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              deliverables: prev.deliverables.filter((_, i) => i !== idx),
                            }))
                          }
                        >
                          Hapus
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="row" style={{ gap: 6 }}>
                  <input
                    value={newDeliverableText}
                    onChange={(e) => setNewDeliverableText(e.target.value)}
                    placeholder="Tambah target hasil pekerjaan (opsional)…"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const txt = cleanText(newDeliverableText)
                        if (!txt) return
                        setDraft((prev) => ({
                          ...prev,
                          deliverables: [...prev.deliverables, { label: txt, done: false }],
                        }))
                        setNewDeliverableText('')
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn o"
                    onClick={() => {
                      const txt = cleanText(newDeliverableText)
                      if (!txt) return
                      setDraft((prev) => ({
                        ...prev,
                        deliverables: [...prev.deliverables, { label: txt, done: false }],
                      }))
                      setNewDeliverableText('')
                    }}
                  >
                    Tambah
                  </button>
                </div>
              </div>

              <details style={{ borderTop: '1px solid var(--bd)', paddingTop: 10 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
                  Pengaturan Absensi Lapangan &amp; Geofence (Opsional)
                </summary>
                <div className="grid2" style={{ gap: 10, marginTop: 10 }}>
                  <div>
                    <label htmlFor="prj-timezone">Zona Waktu Lokasi</label>
                    <input
                      id="prj-timezone"
                      list="prj-timezone-presets"
                      value={draft.timezone}
                      onChange={(e) => setDraft((prev) => ({ ...prev, timezone: e.target.value }))}
                      placeholder="Asia/Jakarta"
                      required
                    />
                    <datalist id="prj-timezone-presets">
                      {TIMEZONE_PRESETS.map((tz) => (
                        <option key={tz} value={tz} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label htmlFor="prj-geofence">Radius Area Absen (meter)</label>
                    <input
                      id="prj-geofence"
                      type="number"
                      min={25}
                      max={10000}
                      step={1}
                      value={draft.geofenceRadiusM}
                      onChange={(e) => setDraft((prev) => ({ ...prev, geofenceRadiusM: e.target.value }))}
                      placeholder="250"
                    />
                  </div>

                  <div>
                    <label htmlFor="prj-lat">Latitude Lokasi</label>
                    <input
                      id="prj-lat"
                      type="text"
                      inputMode="decimal"
                      value={draft.siteLat}
                      onChange={(e) => setDraft((prev) => ({ ...prev, siteLat: e.target.value }))}
                      placeholder="Opsional (mis. -6.200000)"
                    />
                  </div>

                  <div>
                    <label htmlFor="prj-lng">Longitude Lokasi</label>
                    <input
                      id="prj-lng"
                      type="text"
                      inputMode="decimal"
                      value={draft.siteLng}
                      onChange={(e) => setDraft((prev) => ({ ...prev, siteLng: e.target.value }))}
                      placeholder="Opsional (mis. 106.816666)"
                    />
                  </div>
                </div>
              </details>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn o" onClick={closeDialog} disabled={Boolean(loadingLabel)}>
                Batal
              </button>
              <button type="submit" className="btn" disabled={Boolean(loadingLabel)}>
                {editingId !== null ? 'Simpan Perubahan' : 'Simpan Proyek'}
              </button>
            </div>
          </form>
        </dialog>
      )}
      <UploadProgressModal progress={uploadProgress} />
      <ConfirmDialog
        state={confirmState}
        busy={Boolean(loadingLabel)}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}