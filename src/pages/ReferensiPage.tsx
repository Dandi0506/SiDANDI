// Halaman Mandiri Khusus Dokumen Referensi & Ekstraksi SKK (#dokumen-referensi).
import { useState, useEffect, useRef, useMemo } from 'react'
import type { ChangeEvent } from 'react'
import { renderDocxHtmlFallback } from '../features/dokumen/docxPreviewPrep'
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
import {
  buildCumulativeSkkReference,
  cleanProjectNameFromSumberFile,
  type SkkCumulativeResult,
} from '../skkCumulativeMapper'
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
import {
  PreviewDirtyBanner,
  PreviewEmptyPrompt,
  PreviewLoadingOverlay,
  PreviewModeToggle,
  PreviewStatusBadge,
  PreviewTriggerButton,
  SafeFontsToggle,
} from '../components/PreviewLoadingState'
import { useSafeFontsPreference } from '../components/safeFontsHook'
import { usePreviewModePreference } from '../components/previewModeHook'
import { PdfCanvasPreview } from '../components/PdfCanvasPreview'
import { ReferensiBundleModal } from '../features/referensi/ReferensiBundleModal'
import { IconDownload, IconPrint } from '../components/ActionIcons'
import { OverflowMenuButton } from '../components/OverflowMenuButton'
import {
  LOCAL_CV_GROUP_LABEL,
  parseCvExpertFolderPath,
  TEMPLATES_UPDATED_EVENT,
} from '../features/cv/cvBatchStorage'
import { PageHeader } from '../components/ui/PageHeader'
import {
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
import { PromptDialog, type PromptDialogState } from '../components/PromptDialog'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { useToast } from '../components/toastContext'
import { printPreviewDocument } from '../printPreview'
import {
  EMPLOYEE_JABATAN_KEYS,
  EMPLOYEE_PROFILE_KEYS,
  EMPLOYMENT_STATUS_OPTIONS,
  EMPTY_VALUE_TEXT,
  PERUSAHAAN_KEYS,
  PREVIEW_TIMEOUT_MS,
  STORAGE_TTD_SIZE_KEY,
  TTD_PLACEHOLDER_KEYS,
  buildBundledTree,
  cleanPeriodText,
  extractEmployeeProfileFields,
  formatIndoDateFromIso,
  getTodayIsoDate,
  isIndexedJabatanKey,
  isSkkExtractedKey,
  isSkkProjectIndexedOneKey,
  isSuratReferensiKey,
  loadTtdSizeConfigFromStorage,
  normalizeEmploymentChoice,
  normalizePlaceholderValues,
  parseTempatTanggal,
  resolveTemplateAssetUrl,
  runWithTimeout,
  type DocumentNameSource,
  type EmploymentStatusOption,
  type PopulateProjectNamesFromFilesOptions,
  type TemplateFileItem,
  type TemplateTree,
} from '../features/referensi/referensiUtils'

export type { DocumentNameSource, PopulateProjectNamesFromFilesOptions }

interface Props {
  active: boolean
  projects?: Project[]
  employees?: Employee[]
  projectIndex?: number
  session?: AuthSession | null
  activeCompanyId?: string
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
  aiCommand?: AiDocumentCommand | null
}

export default function ReferensiPage({
  active,
  projects = [],
  employees = [],
  projectIndex = 0,
  session,
  activeCompanyId = '',
  onLogActivity,
  aiCommand,
}: Props) {
  const toast = useToast()
  const [promptState, setPromptState] = useState<PromptDialogState | null>(null)
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => resolvePreviewServerBase())
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [docxBlobData, setDocxBlobData] = useState<Blob | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [hasRenderedPreview, setHasRenderedPreview] = useState(false)
  const [previewErrorMsg, setPreviewErrorMsg] = useState('')
  const [isPreviewDirty, setIsPreviewDirty] = useState(false)
  const [r2SyncState, setR2SyncState] = useState<'idle' | 'syncing' | 'synced' | 'fallback'>('idle')

  const [selectedTtd, setSelectedTtd] = useState<TtdItem | null>(null)
  const [ttdSyncTick, setTtdSyncTick] = useState(0)
  const [ttdSizeConfig, setTtdSizeConfig] = useState<TtdSizeConfig>(() =>
    loadTtdSizeConfigFromStorage()
  )

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>([])
  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()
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

  const [selectedFolder, setSelectedFolder] = useState<string>('')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedSkkExpert, setSelectedSkkExpert] = useState<string>('')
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
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const [showBundleModal, setShowBundleModal] = useState(false)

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
      const companyHeader = activeCompanyId || getStoredCompanyId()
      fetch(`${apiBaseUrl}/api/employees`, {
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${authToken}`,
          ...(companyHeader ? { 'X-Company-Id': companyHeader } : {}),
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
  }, [active, apiBaseUrl, authToken, activeCompanyId, empSyncTick])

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

  const effectiveSelectedFolder = useMemo(() => {
    if (folderNames.length === 0) return ''
    return folderNames.includes(selectedFolder) ? selectedFolder : ''
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (effectiveSelectedFolder ? tree[refKey]?.[effectiveSelectedFolder] ?? [] : []),
    [tree, refKey, effectiveSelectedFolder]
  )

  const activeFile = useMemo(
    () => fileList.find((f) => f.url === selectedFileUrl),
    [fileList, selectedFileUrl]
  )

  const skkSourceFolders = useMemo(() => {
    const out: Array<{
      key: string
      label: string
      expertName: string
      subFolder: string
      isExpertScoped: boolean
      files: TemplateFileItem[]
    }> = []

    const cvSection =
      Object.entries(tree).find(([jenis]) => jenis.toLowerCase() === 'cv')?.[1] ?? {}

    for (const [folder, files] of Object.entries(cvSection)) {
      const safeFiles = Array.isArray(files) ? files : []
      const parsed = parseCvExpertFolderPath(folder)
      out.push({
        key: `CV::${folder}`,
        label: `${parsed.subFolder} (${safeFiles.length} file)`,
        expertName: parsed.expertName,
        subFolder: parsed.subFolder,
        isExpertScoped: parsed.isExpertScoped,
        files: safeFiles,
      })
    }

    if (generatedCvDocs.length > 0) {
      out.push({
        key: 'CV::__GENERATED__',
        label: `Hasil Generate Page CV (${generatedCvDocs.length} file)`,
        expertName: LOCAL_CV_GROUP_LABEL,
        subFolder: 'Semua Hasil Lokal',
        isExpertScoped: false,
        files: generatedCvDocs.map((doc) => ({
          name: `${doc.name} (${doc.folder})`,
          fileName: doc.fileName,
          url: doc.dataUrl,
        })),
      })
    }

    return out
  }, [tree, generatedCvDocs])

  // List Level 1 (Nama Tenaga Ahli) -> Level 2 (Folder CV milik tenaga ahli tersebut)
  const skkExpertGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        expertName: string
        isExpertScoped: boolean
        totalFiles: number
        folders: typeof skkSourceFolders
      }
    >()
    for (const src of skkSourceFolders) {
      const existing = map.get(src.expertName)
      if (existing) {
        existing.folders.push(src)
        existing.totalFiles += src.files.length
      } else {
        map.set(src.expertName, {
          expertName: src.expertName,
          isExpertScoped: src.isExpertScoped,
          totalFiles: src.files.length,
          folders: [src],
        })
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.isExpertScoped !== b.isExpertScoped) return a.isExpertScoped ? -1 : 1
      return a.expertName.localeCompare(b.expertName, 'id')
    })
  }, [skkSourceFolders])

  const effectiveSkkExpertGroup = useMemo(() => {
    if (skkExpertGroups.length === 0) return null
    if (selectedSkkExpert) {
      const matched = skkExpertGroups.find((g) => g.expertName === selectedSkkExpert)
      if (matched) return matched
    }
    if (selectedSkkSourceKey) {
      const byKey = skkExpertGroups.find((g) =>
        g.folders.some((f) => f.key === selectedSkkSourceKey)
      )
      if (byKey) return byKey
    }
    return skkExpertGroups[0] ?? null
  }, [skkExpertGroups, selectedSkkExpert, selectedSkkSourceKey])

  const skkLevel2Folders = useMemo(
    () => effectiveSkkExpertGroup?.folders ?? [],
    [effectiveSkkExpertGroup]
  )

  const effectiveSkkSourceKey = useMemo(() => {
    if (skkLevel2Folders.length === 0) return ''
    if (skkLevel2Folders.some((f) => f.key === selectedSkkSourceKey)) return selectedSkkSourceKey
    return skkLevel2Folders[0]?.key ?? ''
  }, [skkLevel2Folders, selectedSkkSourceKey])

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
    const timer = window.setTimeout(() => {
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
    }, 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiCommand, folderNames, fileList, skkSourceFolders, availableEmployees, placeholders])

  useEffect(() => {
    if (!active || !pendingAutoExtractRef.current || !effectiveSkkSourceKey || isBusy) return
    const timer = window.setTimeout(() => {
      if (!pendingAutoExtractRef.current) return
      pendingAutoExtractRef.current = ''
      void handleExtractSkk()
    }, 250)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, effectiveSkkSourceKey, isBusy])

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

  const normalizeTreeUrls = (rawTree: TemplateTree): TemplateTree => {
    const normalized: TemplateTree = {}
    for (const [j, folders] of Object.entries(rawTree)) {
      normalized[j] = {}
      for (const [f, items] of Object.entries(folders ?? {})) {
        normalized[j][f] = (Array.isArray(items) ? items : []).map((it) => ({
          ...it,
          url: resolveTemplateAssetUrl(apiBaseUrl, it.url),
        }))
      }
    }
    return normalized
  }

  async function refreshTemplateTree(signal?: AbortSignal) {
    if (!apiBaseUrl) return
    setR2SyncState('syncing')
    try {
      const companyHeader = activeCompanyId || getStoredCompanyId()
      const res = await fetch(`${apiBaseUrl}/api/templates`, {
        signal,
        headers: {
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(companyHeader ? { 'X-Company-Id': companyHeader } : {}),
        },
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      const data: TemplateTree | null = await res.json().catch(() => null)
      if (!data || typeof data !== 'object') {
        throw new Error('Format tree template tidak valid')
      }

      clearTemplateCache()
      setTree(normalizeTreeUrls(data))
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
    const timer = window.setTimeout(() => {
      void refreshTemplateTree(controller.signal).catch(() => {})
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, apiBaseUrl, authToken, activeCompanyId])

  useEffect(() => {
    const onTemplatesUpdated = () => {
      if (!apiBaseUrl) return
      void refreshTemplateTree().catch(() => {})
    }
    window.addEventListener(TEMPLATES_UPDATED_EVENT, onTemplatesUpdated)
    return () => window.removeEventListener(TEMPLATES_UPDATED_EVENT, onTemplatesUpdated)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl, authToken, activeCompanyId])

  useEffect(() => {
    const seq = ++placeholderSeqRef.current
    if (!activeFile?.url) {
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

  const activePlaceholders = activeFile?.url ? placeholders : []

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

  async function buildRenderPayloadValues(
    signal?: AbortSignal,
    overrideValues?: Record<string, string>
  ): Promise<Record<string, unknown>> {
    const payloadValues: Record<string, unknown> = normalizePlaceholderValues(
      overrideValues ?? values,
      placeholders
    )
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
          const generatedDocx = await renderDocx(activeFile.url, data, activeProjectCount, { safeFonts })
          if (signal.aborted) {
            throw new DOMException('Proses pratinjau dibatalkan.', 'AbortError')
          }
          const generatedPdf =
            previewEngineMode === 'pdf'
              ? await fetchServerPdfPreviewBlob(
                  apiBaseUrl,
                  generatedDocx,
                  authToken,
                  signal
                ).catch(() => null)
              : null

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
        setHasRenderedPreview(true)
        hasRenderedInitialPreviewRef.current = true
        return
      }

      replaceActivePdfPreviewUrl(null)

      if (docxRootRef.current) {
        await renderDocxHtmlFallback(docxBlob, docxRootRef.current, {
          fitContainer: true,
          signal: controller.signal,
        })
      }

      setIsPreviewDirty(false)
      setHasRenderedPreview(true)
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

  function cancelActivePreview() {
    previewControllerRef.current?.abort()
    previewSeqRef.current += 1
    setIsRenderingPreview(false)
  }

  const activeFileUrl = activeFile?.url ?? ''
  const [prevFileUrl, setPrevFileUrl] = useState(activeFileUrl)

  if (activeFileUrl !== prevFileUrl) {
    setPrevFileUrl(activeFileUrl)
    setPdfPreviewUrl(null)
    setDocxBlobData(null)
    setHasRenderedPreview(false)
    setIsPreviewDirty(false)
    setIsRenderingPreview(false)
    setPreviewErrorMsg('')
  }

  // Bersihkan resource DOM/URL pratinjau lama saat user mengganti file template (tanpa auto-render)
  useEffect(() => {
    previewControllerRef.current?.abort()
    previewSeqRef.current += 1
    if (activePdfUrlRef.current) {
      URL.revokeObjectURL(activePdfUrlRef.current)
      activePdfUrlRef.current = null
    }
    if (docxRootRef.current) {
      docxRootRef.current.replaceChildren()
    }
    hasRenderedInitialPreviewRef.current = false
  }, [activeFileUrl])

  // Tandai dirty saat preferensi font/mode berubah setelah pratinjau pernah tampil
  useEffect(() => {
    if (hasRenderedInitialPreviewRef.current) {
      setIsPreviewDirty(true)
    }
  }, [safeFonts, previewEngineMode])

  // Shortcut Ctrl+Enter untuk memicu pratinjau manual
  useEffect(() => {
    if (!active || !activeFile?.url) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        void triggerRenderPreview()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeFile?.url, isRenderingPreview, isBuilding, safeFonts, previewEngineMode, values, project, selectedTtd, ttdSizeConfig, ttdTempat, ttdTanggalIso])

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
    window.queueMicrotask(() => {
      applyEmployeeDataToState(selectedEmployeeId, false)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableEmployees, extendedById, activePlaceholders])

  function resetSkkExtractedState() {
    extractSeqRef.current += 1
    setSkkSummary(null)
    setSkkErrors([])
    setValues((prev) => {
      const cleaned: Record<string, string> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (!isSkkExtractedKey(k)) {
          cleaned[k] = v
        }
      }
      return normalizePlaceholderValues(cleaned, placeholders)
    })
    setIsPreviewDirty(true)
  }

  async function handleExtractSkk() {
    if (isExtracting || isBuilding) return
    const source = skkSourceFolders.find((f) => f.key === effectiveSkkSourceKey)
    if (!source || source.files.length === 0) {
      resetSkkExtractedState()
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
        resetSkkExtractedState()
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
        // Reset bersih seluruh field hasil ekstraksi SKK lama (_1.._N & ringkasan SKK) agar tidak saling menimpa
        const preserved: Record<string, string> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (!isSkkExtractedKey(k) && !isSkkProjectIndexedOneKey(k)) {
            preserved[k] = v
          }
        }

        const skkPlaceholders = cumulative.placeholders ?? {}
        const next: Record<string, string> = {
          ...preserved,
        }

        for (const [k, v] of Object.entries(skkPlaceholders)) {
          const cleanV = cleanPeriodText(v)
          if (isSkkExtractedKey(k) || isSkkProjectIndexedOneKey(k)) {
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

          // Gunakan nama proyek hasil ekstraksi isi dokumen; hanya fallback ke nama file yang sudah dibersihkan dari nama tenaga ahli/jabatan
          const projKey = `nama_proyek_${idx}`
          const currentProj = (next[projKey] ?? '').trim()
          const item = cumulative.items[idx - 1]
          if ((!currentProj || currentProj === EMPTY_VALUE_TEXT) && item) {
            const cleanedFromFile = cleanProjectNameFromSumberFile(
              item.sumberFile,
              item.nama || cumulative.placeholders.nama_tenaga_ahli || '',
              item.jabatan || ''
            )
            if (cleanedFromFile) {
              next[projKey] = cleanedFromFile
            }
          }

          const titleLokasi = extractWilayahFromText(next[projKey] ?? '')
          if (titleLokasi) {
            next[`lokasi_proyek_${idx}`] = titleLokasi
          }
        }

        return normalizePlaceholderValues(next, placeholders)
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

      const payloadValues = await buildRenderPayloadValues(undefined, merged)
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
      const archived = await archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'Referensi',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => null)
      if (archived) {
        setStatusMsg(`Dokumen "${activeFile.name}.docx" berhasil diunduh & diarsipkan.`)
        toast.success(`Dokumen "${activeFile.name}.docx" berhasil diunduh dan diarsipkan.`)
      } else {
        setStatusMsg(`Dokumen "${activeFile.name}.docx" terunduh (gagal menyalin otomatis ke Arsip).`)
        toast.warning(`Dokumen "${activeFile.name}.docx" terunduh, tetapi gagal tersimpan ke Arsip.`)
      }
      onLogActivity?.({
        category: 'dokumen',
        action: `Buat Referensi (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen referensi (${activeProjectCount} proyek terindeks).`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat dokumen referensi.'
      setStatusMsg(`Gagal membuat (.docx): ${msg}`)
      toast.error(msg)
    } finally {
      setIsBuilding(false)
    }
  }

  function handleRenameRefFolder() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || isBusy) return
    const oldFolder = effectiveSelectedFolder
    setPromptState({
      title: 'Ubah Nama Folder Referensi',
      label: 'Nama folder baru',
      defaultValue: oldFolder,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama folder tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === oldFolder) return
        setStatusMsg('')
        const companyHeader = activeCompanyId || getStoredCompanyId()
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(companyHeader ? { 'X-Company-Id': companyHeader } : {}),
          },
          body: JSON.stringify({ jenis: refKey, oldFolder, newFolder: nextName }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
        if (data?.tree) setTree(normalizeTreeUrls(data.tree as TemplateTree))
        const resolvedFolder = data?.newFolder || nextName
        setSelectedFolder(resolvedFolder)
        clearTemplateCache()
        setStatusMsg(`Folder "${oldFolder}" diganti menjadi "${resolvedFolder}".`)
        toast.success(`Folder "${oldFolder}" berhasil diganti menjadi "${resolvedFolder}".`)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama Folder Referensi',
          detail: `${oldFolder} -> ${resolvedFolder}`,
        })
      },
    })
  }

  function handleRenameRefFile() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || !activeFile || isBusy) return
    const currentFolder = effectiveSelectedFolder
    const oldFileName = activeFile.fileName
    const currentBase = oldFileName.replace(/\.docx$/i, '')
    setPromptState({
      title: 'Ubah Nama File Template Referensi',
      label: 'Nama file baru (tanpa atau dengan .docx)',
      defaultValue: currentBase,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama file tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === currentBase || nextName === oldFileName) return
        setStatusMsg('')
        const companyHeader = activeCompanyId || getStoredCompanyId()
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(companyHeader ? { 'X-Company-Id': companyHeader } : {}),
          },
          body: JSON.stringify({
            jenis: refKey,
            folder: currentFolder,
            oldFileName,
            newFileName: nextName,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
        if (data?.tree) setTree(normalizeTreeUrls(data.tree as TemplateTree))
        clearTemplateCache()
        const resolvedName = data?.newFileName || nextName
        setStatusMsg(`File "${oldFileName}" diganti menjadi "${resolvedName}".`)
        toast.success(`Nama file template diubah menjadi "${resolvedName}".`)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama Template Referensi',
          detail: `${currentFolder}/${oldFileName} -> ${resolvedName}`,
        })
      },
    })
  }

  async function handleUploadTemplate(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl || isBusy) return
    const targetFolder = normalizeCleanText(effectiveSelectedFolder) || 'Umum'
    const validFiles = Array.from(files).filter((f) => f.name.toLowerCase().endsWith('.docx'))
    if (validFiles.length === 0) {
      setStatusMsg('Tidak ada file .docx valid yang dipilih.')
      e.target.value = ''
      return
    }
    const controller = new AbortController()
    uploadAbortRef.current = controller
    const startedAtMs = Date.now()
    setIsUploadingTemplate(true)
    setStatusMsg('')
    try {
      let uploaded = 0
      for (let i = 0; i < validFiles.length; i++) {
        if (controller.signal.aborted) return
        const file = validFiles[i]!
        setUploadProgress({
          title: 'Mengunggah Template Referensi',
          currentIndex: i + 1,
          totalFiles: validFiles.length,
          currentFileName: file.name,
          stageLabel: 'Mengunggah berkas .docx ke server…',
          uploadedCount: uploaded,
          autoTemplatizedCount: 0,
          convertedDocCount: 0,
          startedAtMs,
        })
        const buf = await file.arrayBuffer()
        const res = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          signal: controller.signal,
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
      setUploadProgress({
        title: 'Mengunggah Template Referensi',
        currentIndex: validFiles.length,
        totalFiles: validFiles.length,
        currentFileName: targetFolder,
        stageLabel: 'Menyegarkan daftar template…',
        uploadedCount: uploaded,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })
      await refreshTemplateTree()
      if (uploaded > 0) {
        setSelectedFolder(targetFolder)
        setIsPreviewDirty(true)
        setStatusMsg(`Berhasil menyimpan ${uploaded} template ke folder "${targetFolder}".`)
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setStatusMsg('Proses unggah template dibatalkan.')
        return
      }
      const msg = err instanceof Error ? err.message : 'Gagal mengunggah template.'
      setStatusMsg(`Error unggah template: ${msg}`)
    } finally {
      setIsUploadingTemplate(false)
      setUploadProgress(null)
      uploadAbortRef.current = null
      e.target.value = ''
    }
  }

  async function handleSaveDocx() {
    if (!activeFile) return
    if (!isPreviewDirty && docxBlobData) {
      downloadBlob(docxBlobData, `${activeFile.name}.docx`)
      const archived = await archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'Referensi',
        fileName: `${activeFile.name}.docx`,
        blob: docxBlobData,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => null)
      if (archived) {
        setStatusMsg(`Dokumen "${activeFile.name}.docx" berhasil diunduh & diarsipkan.`)
        toast.success(`Dokumen "${activeFile.name}.docx" berhasil diunduh dan diarsipkan.`)
      } else {
        setStatusMsg(`Dokumen "${activeFile.name}.docx" terunduh (gagal menyalin otomatis ke Arsip).`)
        toast.warning(`Dokumen "${activeFile.name}.docx" terunduh, tetapi gagal tersimpan ke Arsip.`)
      }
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
      <PageHeader
        title="Dokumen Referensi & SKK"
        subtitle="Ambil data SKK, hitung masa kerja, dan buat surat referensi."
        actions={
          r2SyncState === 'syncing' ? (
            <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
              Menyinkronkan template...
            </span>
          ) : undefined
        }
      />

      <div className="cols">
        <div className="card pad">
          <b>1. Template &amp; Sumber Data SKK</b>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="refFolder" style={{ marginBottom: 0 }}>Folder Template Referensi</label>
              {canManage && apiBaseUrl && effectiveSelectedFolder && (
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
              value={effectiveSelectedFolder}
              onChange={(e) => {
                setSelectedFolder(e.target.value)
                setSelectedFileUrl('')
              }}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder Referensi)</option>
              ) : (
                <>
                  <option value="">-- Pilih Folder Referensi --</option>
                  {folderNames.map((f) => (
                    <option key={f} value={f}>
                      {f} ({tree[refKey]?.[f]?.length ?? 0} file)
                    </option>
                  ))}
                </>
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
                <option value="">
                  {effectiveSelectedFolder ? '(Tidak ada file di folder ini)' : '-- Pilih Folder Terlebih Dahulu --'}
                </option>
              ) : (
                <>
                  <option value="">-- Pilih File Template Referensi --</option>
                  {fileList.map((f) => (
                    <option key={f.url} value={f.url}>
                      {f.name}
                    </option>
                  ))}
                </>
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
            <label htmlFor="skkExpertLevel" style={{ marginBottom: 0 }}>
              Sumber Dokumen / Folder dari Page CV (Level 1 · Tenaga Ahli)
            </label>
            <select
              id="skkExpertLevel"
              value={effectiveSkkExpertGroup?.expertName ?? ''}
              onChange={(e) => {
                const nextExpert = e.target.value
                setSelectedSkkExpert(nextExpert)
                const grp = skkExpertGroups.find((g) => g.expertName === nextExpert)
                if (grp && grp.folders.length > 0) {
                  setSelectedSkkSourceKey(grp.folders[0]!.key)
                }
                resetSkkExtractedState()
              }}
            >
              {skkExpertGroups.length === 0 ? (
                <option value="">(Belum ada tenaga ahli / dokumen dari Page CV)</option>
              ) : (
                skkExpertGroups.map((g) => (
                  <option key={g.expertName} value={g.expertName}>
                    {g.expertName} ({g.folders.length} folder · {g.totalFiles} file)
                  </option>
                ))
              )}
            </select>

            <label htmlFor="skkSource" style={{ marginBottom: 0 }}>
              Level 2 · Folder Dokumen CV
            </label>
            <select
              id="skkSource"
              value={effectiveSkkSourceKey}
              onChange={(e) => {
                setSelectedSkkSourceKey(e.target.value)
                resetSkkExtractedState()
              }}
            >
              {skkLevel2Folders.length === 0 ? (
                <option value="">(Belum ada folder pada tenaga ahli ini)</option>
              ) : (
                skkLevel2Folders.map((s) => (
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
                {canManage && Boolean(apiBaseUrl) && (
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
                )}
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

              {canManage && Boolean(apiBaseUrl) && showPerusahaanCrud && (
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
                        setValues((prev) => ({ ...prev, [key]: nextVal }))
                        setIsPreviewDirty(true)
                      }}
                      placeholder={`${key.replace(/[_-]+/g, ' ')} (${EMPTY_VALUE_TEXT})`}
                    />
                  </div>
                )
              })}
          </div>

          <div className="row editor-sticky-actions">
            <button
              type="button"
              className="btn p"
              onClick={() => setShowBundleModal(true)}
              disabled={isBusy || !activeFile}
              title="Buat paket ZIP (Ref/ .docx+.pdf+.jpg + Ref TL + Merged PDF) atau PDF Final 1-klik"
            >
              <IconDownload />
              <span>Buat Bundle Final</span>
            </button>
            <button
              type="button"
              className="btn o"
              onClick={handleSaveDocx}
              disabled={isBusy || !activeFile}
              title="Unduh dokumen Referensi (.docx) dan simpan salinan ke Arsip"
            >
              <IconDownload />
              <span>{isBuilding ? 'Menyiapkan…' : 'Simpan DOCX'}</span>
            </button>
            <OverflowMenuButton
              title="Aksi dokumen lainnya"
              ariaLabel="Aksi dokumen lainnya"
              disabled={!activeFile}
              items={[
                {
                  id: 'print-ref',
                  label: 'Cetak Dokumen',
                  icon: <IconPrint size={14} />,
                  onClick: () => printPreviewDocument({ pdfUrl: pdfPreviewUrl, title: activeFile?.name }),
                },
              ]}
            />
          </div>
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <div className="row" style={{ gap: 8 }}>
              <b>2. Pratinjau Dokumen Referensi</b>
              <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <PreviewTriggerButton
                hasTemplate={Boolean(activeFile?.url)}
                hasRendered={hasRenderedPreview}
                isDirty={isPreviewDirty}
                loading={isRenderingPreview}
                onTrigger={() => void triggerRenderPreview()}
              />
              <PreviewModeToggle />
              <SafeFontsToggle />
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

          <PreviewDirtyBanner
            visible={hasRenderedPreview && isPreviewDirty}
            loading={isRenderingPreview}
            onTrigger={() => void triggerRenderPreview()}
          />

          <div className="preview-stage">
            <PreviewLoadingOverlay
              visible={isRenderingPreview}
              hasContent={hasRenderedPreview}
              onCancel={cancelActivePreview}
            />
            {!hasRenderedPreview && !isRenderingPreview && (
              <PreviewEmptyPrompt
                hasTemplate={Boolean(activeFile?.url)}
                templateName={activeFile?.name}
                loading={isRenderingPreview}
                onTrigger={() => void triggerRenderPreview()}
              />
            )}
            <div
              className="paper"
              style={{
                overflowX: 'auto',
                display: hasRenderedPreview ? 'block' : 'none',
              }}
            >
              {pdfPreviewUrl && (
                <PdfCanvasPreview pdfUrl={pdfPreviewUrl} title="Pratinjau PDF Referensi" />
              )}
              <div ref={docxRootRef} style={{ display: pdfPreviewUrl ? 'none' : 'block' }} />
            </div>
          </div>
        </div>
      </div>
      <ReferensiBundleModal
        open={showBundleModal}
        onClose={() => setShowBundleModal(false)}
        apiBaseUrl={apiBaseUrl}
        authToken={authToken}
        activeCompanyId={activeCompanyId}
        employeeId={selectedEmployeeId}
        employeeName={
          availableEmployees.find((e) => String(e.id) === selectedEmployeeId)?.nama ||
          values.nama_personil ||
          values.nama ||
          values.nama_tenaga_ahli ||
          ''
        }
        defaultJabatanProyek={employeeJabatanValue || 'Ketua Tim'}
        defaultJabatanSertifikat={
          extendedById.get(selectedEmployeeId)?.skk ||
          availableEmployees.find((e) => String(e.id) === selectedEmployeeId)?.jabatan ||
          ''
        }
        projectName={project?.nama}
        ttdKey={selectedTtd?.key}
        cvSourceFiles={
          skkSourceFolders.find((f) => f.key === selectedSkkSourceKey)?.files ?? []
        }
        renderReferensiDocx={async (signal) => {
          if (!activeFile?.url) throw new Error('Template Referensi belum dipilih.')
          const payloadValues = await buildRenderPayloadValues(signal)
          const data = buildData({
            proyek: project,
            tanggal: tanggalPanjang,
            nomor: 'Terlampir',
            customValues: payloadValues as Record<string, string>,
          })
          return await renderDocx(activeFile.url, data, activeProjectCount, { safeFonts })
        }}
        onLogActivity={onLogActivity}
      />
      <UploadProgressModal
        progress={uploadProgress}
        onCancel={() => {
          uploadAbortRef.current?.abort()
          setUploadProgress(null)
        }}
      />
      <PromptDialog state={promptState} onClose={() => setPromptState(null)} />
    </section>
  )
}