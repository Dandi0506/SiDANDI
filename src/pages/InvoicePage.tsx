// Halaman Mandiri Khusus Dokumen Invoice & Spreadsheet Excel (#dokumen-invoice).
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { ChangeEvent } from 'react'
import { renderDocxHtmlFallback } from '../features/dokumen/docxPreviewPrep'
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
import {
  IconCheck,
  IconClose,
  IconDownload,
  IconExternalLink,
  IconFileDoc,
  IconInfo,
  IconPrint,
  IconRefresh,
  IconSave,
  IconSwap,
  IconTrash,
  IconUpload,
} from '../components/ActionIcons'
import { OverflowMenuButton } from '../components/OverflowMenuButton'
import { PromptDialog, type PromptDialogState } from '../components/PromptDialog'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { useToast } from '../components/toastContext'
import { printPreviewDocument } from '../printPreview'
import { computePreviewFingerprint } from '../utils/previewFingerprint'
import type { Project } from '../types'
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
import {
  AUTO_DERIVED_DATE_KEYS,
  PHO_LAMPIRAN_PRESETS,
  SEWA_PRESETS,
  TERMIN_PRESETS,
  applyAiInvoiceSheetMappings,
  applySmartInvoiceFieldChange,
  buildInvoicePlaceholdersFromProjectAndCompany,
  buildPaymentTerminPlaceholders,
  buildPhoPlaceholders,
  buildSewaAgreementMeta,
  buildSplitIndonesianDatePlaceholders,
  formatInvoiceFieldLabel,
  getDynamicSewaFieldHint,
  isDynamicAssetPhotoKey,
  makeUniqueZipEntryName,
  normalizeFlexibleDateToYmd,
  parseInvoiceExcelBuffer,
  parseInvoiceExcelFile,
  parseNumeric,
  type AiMappedFieldEntry,
  type ParsedInvoiceWorkbook,
  type PhoLampiranPresetId,
  type SewaPresetId,
  type TerminPresetId,
} from '../invoiceSpreadsheetParser'
import {
  buildInvoiceTargetFieldCatalog,
  requestAiSheetMapping,
} from '../features/invoice/aiSheetMapperClient'
import {
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import { archiveGeneratedDocx, archiveGeneratedPdf } from '../archiveClient'
import {
  extractXlsxPlaceholders,
  renderXlsxTemplate,
} from '../features/invoice/xlsxAutoTemplatize'
import {
  parseGoogleSpreadsheetUrl,
  type GoogleSpreadsheetInfo,
} from '../features/invoice/googleSheetLink'
import {
  PAPER_SIZE_OPTIONS,
  SCALE_MODE_TO_GOOGLE_CODE,
  buildPageBreakRanges,
  mergePdfBuffersWithPdfLib,
  resolveMarginsInches,
  type MarginsCm,
  type SheetAlignMode,
  type SheetMarginPreset,
  type SheetPageNumMode,
  type SheetPaperSize,
  type SheetScaleMode,
} from '../features/invoice/sheetPrintSetup'

interface Props {
  active: boolean
  projects?: Project[]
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

interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

type FolderMap = Record<string, TemplateFileItem[]>
type InvoiceSubPage = 'pembayaran' | 'cover' | 'pho' | 'spreadsheet' | 'perjanjian'

const DYNAMIC_SEWA_PHOTO_KEY = '__sewa_asset_photo__'
const BANK_PROFILE_STORAGE_KEY = 'sidandi_invoice_bank_profile_v1'

interface SavedBankProfile {
  nama_bank?: string
  atas_nama_rekening?: string
  no_rekening?: string
}

function loadSavedBankProfile(companyId: string): SavedBankProfile {
  try {
    const raw = window.localStorage.getItem(BANK_PROFILE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, SavedBankProfile>
    const key = (companyId || 'default').trim().toLowerCase()
    return parsed?.[key] ?? {}
  } catch {
    return {}
  }
}

function saveBankProfile(companyId: string, profile: SavedBankProfile): void {
  try {
    const raw = window.localStorage.getItem(BANK_PROFILE_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, SavedBankProfile>) : {}
    const key = (companyId || 'default').trim().toLowerCase()
    parsed[key] = profile
    window.localStorage.setItem(BANK_PROFILE_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Abaikan error kuota storage browser
  }
}

const INVOICE_SUBPAGES: Array<{ id: InvoiceSubPage; label: string; ready?: boolean }> = [
  { id: 'perjanjian', label: 'Surat Perjanjian', ready: true },
  { id: 'cover', label: 'Cover' },
  { id: 'pembayaran', label: 'Surat Permohonan Pembayaran', ready: true },
  { id: 'pho', label: 'Surat Permohonan PHO', ready: true },
  { id: 'spreadsheet', label: 'Spreadsheet Editor', ready: true },
]

export default function InvoicePage({
  active,
  projects = [],
  projectIndex = 0,
  session,
  activeCompanyId = '',
  onLogActivity,
  aiCommand,
}: Props) {
  const toast = useToast()
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => resolvePreviewServerBase())
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [hasRenderedPreview, setHasRenderedPreview] = useState(false)
  const [isPreviewDirty, setIsPreviewDirty] = useState(false)
  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()
  const [previewError, setPreviewError] = useState('')

  const [invFolders, setInvFolders] = useState<FolderMap>({})
  const folderNames = useMemo(() => Object.keys(invFolders), [invFolders])

  const [activeSubPage, setActiveSubPage] = useState<InvoiceSubPage>('perjanjian')
  const [sewaPreset, setSewaPreset] = useState<SewaPresetId>('kantor')
  const [customSewaName, setCustomSewaName] = useState<string>('')
  const [terminPreset, setTerminPreset] = useState<TerminPresetId>('100')
  const [customTerminPercent, setCustomTerminPercent] = useState<string>('')
  const [phoLampiranPreset, setPhoLampiranPreset] = useState<PhoLampiranPresetId>('1_berkas')
  const [customPhoLampiran, setCustomPhoLampiran] = useState<string>('')
  const [phoRealisasi, setPhoRealisasi] = useState<string>('100%')
  const sewaMeta = useMemo(
    () => buildSewaAgreementMeta(sewaPreset, customSewaName),
    [sewaPreset, customSewaName]
  )
  const [selectedFolder, setSelectedFolder] = useState<string>('')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedProjectIdx, setSelectedProjectIdx] = useState<number>(projectIndex)
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(
    () => buildSewaAgreementMeta('kantor', '').placeholders
  )
  const [masterDateInput, setMasterDateInput] = useState<string>('')
  const [imageValues, setImageValues] = useState<Record<string, { name: string; bytes: Uint8Array }>>({})

  const [workbook, setWorkbook] = useState<ParsedInvoiceWorkbook | null>(null)
  const [selectedSheet, setSelectedSheet] = useState('')
  const [selectedRowIdx, setSelectedRowIdx] = useState(0)
  // Link Google Sheets bersifat sementara (in-memory saja): tidak disimpan di browser/server & hilang saat logout
  const [googleSheetUrlInput, setGoogleSheetUrlInput] = useState('')
  const [activeGoogleSheet, setActiveGoogleSheet] = useState<GoogleSpreadsheetInfo | null>(null)
  const [isSyncingGoogleSheet, setIsSyncingGoogleSheet] = useState(false)
  const [googleSheetSyncInfo, setGoogleSheetSyncInfo] = useState('')
  const [googleSheetError, setGoogleSheetError] = useState('')
  const [googleSheetCompactMode, setGoogleSheetCompactMode] = useState(false)
  const [showSheetLinkTip, setShowSheetLinkTip] = useState(false)
  const [showLocalExcelBar, setShowLocalExcelBar] = useState(false)
  const [isAiMappingSheet, setIsAiMappingSheet] = useState(false)
  const [showAiMappingDetails, setShowAiMappingDetails] = useState(false)
  const [aiMappingReport, setAiMappingReport] = useState<{
    provider: string
    modelUsed: string
    latencyMs: number
    items: AiMappedFieldEntry[]
    warnings: string[]
  } | null>(null)
  const [showSheetPdfPanel, setShowSheetPdfPanel] = useState(false)
  const [showPageBreakSetup, setShowPageBreakSetup] = useState(false)
  const [sheetPdfScope, setSheetPdfScope] = useState<'all' | 'active'>('all')
  const [sheetPdfGidOverride, setSheetPdfGidOverride] = useState('')
  const [sheetPdfPaperSize, setSheetPdfPaperSize] = useState<SheetPaperSize>('a4')
  const [sheetPdfOrientation, setSheetPdfOrientation] = useState<'landscape' | 'portrait'>('landscape')
  const [sheetPdfScaleMode, setSheetPdfScaleMode] = useState<SheetScaleMode>('fit_width')
  const [sheetPdfMarginPreset, setSheetPdfMarginPreset] = useState<SheetMarginPreset>('normal')
  const [sheetPdfMarginsCm, setSheetPdfMarginsCm] = useState<MarginsCm>({
    top: 1.5,
    bottom: 1.5,
    left: 1.2,
    right: 1.2,
  })
  const [sheetPdfPrintArea, setSheetPdfPrintArea] = useState('')
  const [sheetPdfGridlines, setSheetPdfGridlines] = useState(true)
  const [sheetPdfRepeatHeader, setSheetPdfRepeatHeader] = useState(true)
  const [sheetPdfHAlign, setSheetPdfHAlign] = useState<SheetAlignMode>('LEFT')
  const [sheetPdfPageNum, setSheetPdfPageNum] = useState<SheetPageNumMode>('UNDEFINED')
  const [pageBreakSheetName, setPageBreakSheetName] = useState('')
  const [sheetBreakRowsMap, setSheetBreakRowsMap] = useState<Record<string, number[]>>({})
  const [isLoadingSheetRows, setIsLoadingSheetRows] = useState(false)
  const [sheetPdfTitle, setSheetPdfTitle] = useState('')
  const [sheetPdfUrl, setSheetPdfUrl] = useState<string | null>(null)
  const [sheetPdfBlob, setSheetPdfBlob] = useState<Blob | null>(null)
  const [isGeneratingSheetPdf, setIsGeneratingSheetPdf] = useState(false)
  const [isSavingSheetPdfToR2, setIsSavingSheetPdfToR2] = useState(false)
  const [sheetPdfSavedPath, setSheetPdfSavedPath] = useState('')
  const [sheetPdfError, setSheetPdfError] = useState('')
  const sessionGoogleSheet = authToken ? activeGoogleSheet : null
  const sessionSheetPdfUrl = authToken && sessionGoogleSheet ? sheetPdfUrl : null
  const [isBatchGenerating, setIsBatchGenerating] = useState(false)
  const [loadingDocx, setLoadingDocx] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const [promptState, setPromptState] = useState<PromptDialogState | null>(null)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const excelInputRef = useRef<HTMLInputElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const sheetPdfUrlRef = useRef<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const previewSeqRef = useRef(0)
  const lastAppliedAiIdRef = useRef<string>('')

  const project = useMemo(
    () => projects[selectedProjectIdx] ?? projects[projectIndex] ?? projects[0],
    [projects, selectedProjectIdx, projectIndex]
  )
  const tanggalPanjang = useMemo(
    () =>
      new Date().toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    []
  )

  const applyProjectAndCompanyDefaults = useCallback(
    (targetProject: Project | undefined, notify = false) => {
      const mapped = buildInvoicePlaceholdersFromProjectAndCompany(
        targetProject,
        activeCompanyId,
        tanggalPanjang
      )
      const savedBank = loadSavedBankProfile(activeCompanyId)
      if (savedBank.nama_bank) mapped.nama_bank = savedBank.nama_bank
      if (savedBank.atas_nama_rekening) mapped.atas_nama_rekening = savedBank.atas_nama_rekening
      if (savedBank.no_rekening) mapped.no_rekening = savedBank.no_rekening

      if (activeSubPage === 'pembayaran') {
        const contractNum = parseNumeric(targetProject?.spmkMetadata?.nilaiKontrak)
        if (contractNum > 0) {
          Object.assign(
            mapped,
            buildPaymentTerminPlaceholders(contractNum, terminPreset, customTerminPercent).placeholders
          )
        }
      }

      if (activeSubPage === 'pho') {
        mapped.jabatan_tujuan = mapped.jabatan_tujuan_pho || 'Pejabat Pembuat Komitmen'
        Object.assign(
          mapped,
          buildPhoPlaceholders(phoLampiranPreset, customPhoLampiran, phoRealisasi)
        )
      }

      setValues((prev) => ({ ...prev, ...mapped }))
      setIsPreviewDirty(true)
      if (notify) {
        toast.success(
          targetProject
            ? `Data Proyek "${targetProject.nama}" & profil perusahaan diterapkan ke form Invoice.`
            : 'Profil perusahaan diterapkan ke form Invoice.'
        )
      }
    },
    [
      activeCompanyId,
      tanggalPanjang,
      activeSubPage,
      terminPreset,
      customTerminPercent,
      phoLampiranPreset,
      customPhoLampiran,
      phoRealisasi,
      toast,
    ]
  )

  const handleFieldChange = useCallback(
    (key: string, rawVal: string) => {
      setValues((prev) => applySmartInvoiceFieldChange(prev, key, rawVal, placeholders))
    },
    [placeholders]
  )

  const handleImagePlaceholderChange = useCallback(
    async (key: string, file: File | undefined) => {
      if (!file) return
      try {
        const buf = await file.arrayBuffer()
        setImageValues((prev) => ({
          ...prev,
          [key]: { name: file.name, bytes: new Uint8Array(buf) },
        }))
        setIsPreviewDirty(true)
      } catch {
        toast.error(`Gagal membaca file gambar "${file.name}".`)
      }
    },
    [toast]
  )

  const buildCombinedCustomValues = useCallback(
    (baseValues: Record<string, string>): Record<string, unknown> => {
      const merged: Record<string, unknown> = { ...baseValues }
      for (const [k, img] of Object.entries(imageValues)) {
        if (k === DYNAMIC_SEWA_PHOTO_KEY) continue
        merged[k] = img.bytes
      }
      if (activeSubPage === 'perjanjian') {
        const dynamicKeyInTemplate = placeholders.find((k) => isDynamicAssetPhotoKey(k))
        const dynamicBytes =
          imageValues[DYNAMIC_SEWA_PHOTO_KEY]?.bytes ??
          (dynamicKeyInTemplate ? imageValues[dynamicKeyInTemplate]?.bytes : undefined)
        if (dynamicBytes) {
          const targets = new Set<string>([
            sewaMeta.fotoPlaceholderKey,
            '%foto_sewa',
            '%foto_objek',
            '%foto_aset',
            '%foto_barang',
            '%foto_unit',
            '%foto',
            ...placeholders.filter((k) => isDynamicAssetPhotoKey(k)),
          ])
          for (const targetKey of targets) {
            merged[targetKey] = dynamicBytes
          }
        }
      }
      return merged
    },
    [imageValues, activeSubPage, sewaMeta, placeholders]
  )

  useEffect(() => {
    const syncUrl = () => setApiBaseUrl(resolvePreviewServerBase())
    syncUrl()
    window.addEventListener('focus', syncUrl)
    window.addEventListener('storage', syncUrl)
  return () => {
      window.removeEventListener('focus', syncUrl)
      window.removeEventListener('storage', syncUrl)
    }
  }, [active])

  const effectiveSelectedFolder = useMemo(() => {
    if (selectedFolder && folderNames.includes(selectedFolder)) return selectedFolder
    if (activeSubPage === 'perjanjian') {
      const match = folderNames.find((f) => /perjanjian|sewa/i.test(f))
      if (match) return match
    }
    if (activeSubPage === 'pembayaran') {
      const match = folderNames.find((f) => /pembayaran|permohonan/i.test(f) && !/\bpho\b/i.test(f))
      if (match) return match
    }
    if (activeSubPage === 'pho') {
      const match = folderNames.find((f) => /\bpho\b|serah\s*terima/i.test(f))
      if (match) return match
    }
    if (activeSubPage === 'spreadsheet') {
      const match = folderNames.find((f) =>
        /spreadsheet|excel|mc|rekap|kwitansi|gaji/i.test(f)
      )
      if (match) return match
    }
    return ''
  }, [folderNames, selectedFolder, activeSubPage])

  const fileList = useMemo(() => {
    const raw = effectiveSelectedFolder ? invFolders[effectiveSelectedFolder] ?? [] : []
    if (activeSubPage === 'spreadsheet') {
      return [...raw].sort((a, b) => {
        const ax = a.fileName.toLowerCase().endsWith('.xlsx') ? 0 : 1
        const bx = b.fileName.toLowerCase().endsWith('.xlsx') ? 0 : 1
        return ax - bx
      })
    }
    return raw.filter((f) => !f.fileName.toLowerCase().endsWith('.xlsx'))
  }, [invFolders, effectiveSelectedFolder, activeSubPage])

  const activeFile = useMemo(
    () => fileList.find((f) => f.url === selectedFileUrl),
    [fileList, selectedFileUrl]
  )

  const isActiveXlsx = Boolean(activeFile?.fileName.toLowerCase().endsWith('.xlsx'))

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'invoice') return
    if (lastAppliedAiIdRef.current === aiCommand.id) return
    lastAppliedAiIdRef.current = aiCommand.id
    window.queueMicrotask(() => {
      if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
        setSelectedFolder(aiCommand.folder)
      }
      if (aiCommand.placeholders) {
        setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
      }
    })
  }, [aiCommand, folderNames])

  const applyInvTreeFromServer = useCallback(
    (tree: Record<string, FolderMap> | undefined, preferredFolder?: string) => {
      const invSection = tree?.Invoice ?? tree?.invoice ?? tree?.INVOICE
      if (!invSection || typeof invSection !== 'object') return
      const mapped: FolderMap = {}
      for (const [fName, items] of Object.entries(invSection)) {
        mapped[fName] = (Array.isArray(items) ? items : []).map((it: TemplateFileItem) => ({
          ...it,
          url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
        }))
      }
      clearTemplateCache()
      setInvFolders(mapped)
      if (preferredFolder && mapped[preferredFolder]) {
        setSelectedFolder(preferredFolder)
      }
    },
    [apiBaseUrl]
  )

  const fetchInvoiceTemplates = useCallback(
    async (signal?: AbortSignal) => {
      if (!apiBaseUrl) return
      const res = await fetch(`${apiBaseUrl}/api/templates`, {
        signal,
        headers: {
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
      })
      if (!res.ok) return
      const tree = (await res.json().catch(() => null)) as Record<string, FolderMap> | null
      if (tree) applyInvTreeFromServer(tree)
    },
    [apiBaseUrl, authToken, activeCompanyId, applyInvTreeFromServer]
  )

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchInvoiceTemplates(controller.signal).catch(() => {})
    }, 0)
  return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, apiBaseUrl, fetchInvoiceTemplates])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      if (!activeFile?.url) {
        if (!cancelled) setPlaceholders([])
        return
      }
      try {
        if (activeFile.fileName.toLowerCase().endsWith('.xlsx')) {
          const res = await fetch(activeFile.url, {
            cache: 'no-cache',
            headers: {
              ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
              ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
              ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
            },
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const buf = await res.arrayBuffer()
          const keys = extractXlsxPlaceholders(buf)
          if (!cancelled) setPlaceholders(keys)
          return
        }
        const { allKeys } = await extractFolderPlaceholders([activeFile])
        if (!cancelled) setPlaceholders(allKeys)
      } catch {
        if (!cancelled) setPlaceholders([])
      }
    }
    void run()
  return () => {
      cancelled = true
    }
  }, [activeFile, apiBaseUrl, authToken, activeCompanyId])

  const activeFileUrl = activeFile?.url ?? ''
  const [prevFileUrl, setPrevFileUrl] = useState(activeFileUrl)
  const [renderedFingerprint, setRenderedFingerprint] = useState<string | null>(null)
  const previewFingerprint = computePreviewFingerprint({
    activeFileUrl,
    values,
    project,
    safeFonts,
    previewEngineMode,
    selectedSheet,
    selectedRowIdx,
  })

  if (activeFileUrl !== prevFileUrl) {
    setPrevFileUrl(activeFileUrl)
    setPdfPreviewUrl(null)
    setHasRenderedPreview(false)
    setIsPreviewDirty(false)
    setRenderedFingerprint(null)
    setIsRenderingPreview(false)
    setPreviewError('')
  } else if (
    hasRenderedPreview &&
    renderedFingerprint !== null &&
    renderedFingerprint !== previewFingerprint
  ) {
    setIsPreviewDirty(true)
    setRenderedFingerprint(null)
  }

  const cancelActivePreview = useCallback(() => {
    previewAbortRef.current?.abort()
    previewSeqRef.current += 1
    setIsRenderingPreview(false)
  }, [])

  const triggerRenderPreview = useCallback(async () => {
    if (!activeFileUrl) return
    const targetFingerprint = previewFingerprint
    previewAbortRef.current?.abort()
    const abortController = new AbortController()
    previewAbortRef.current = abortController
    const seq = ++previewSeqRef.current

    try {
      setIsRenderingPreview(true)
      setPreviewError('')
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.nomor_surat || values.nomor_surat_pho || values.no_kwitansi || values.nomor || '',
        customValues: buildCombinedCustomValues(values),
      })
      const docxBlob = await renderDocx(activeFileUrl, data, 0, { safeFonts })
      if (abortController.signal.aborted || seq !== previewSeqRef.current) return

      const pdfBlob =
        previewEngineMode === 'pdf'
          ? await fetchServerPdfPreviewBlob(
              apiBaseUrl,
              docxBlob,
              authToken,
              abortController.signal
            ).catch(() => null)
          : null
      if (abortController.signal.aborted || seq !== previewSeqRef.current) return

      if (pdfBlob) {
        const nextUrl = URL.createObjectURL(pdfBlob)
        if (activePdfUrlRef.current) {
          URL.revokeObjectURL(activePdfUrlRef.current)
        }
        activePdfUrlRef.current = nextUrl
        setPdfPreviewUrl(nextUrl)
        setHasRenderedPreview(true)
        setIsPreviewDirty(false)
        setRenderedFingerprint(targetFingerprint)
        return
      }

      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
      setPdfPreviewUrl(null)
      if (docxRootRef.current) {
        await renderDocxHtmlFallback(docxBlob, docxRootRef.current, {
          fitContainer: true,
          signal: abortController.signal,
        })
      }
      if (!abortController.signal.aborted && seq === previewSeqRef.current) {
        setHasRenderedPreview(true)
        setIsPreviewDirty(false)
        setRenderedFingerprint(targetFingerprint)
      }
    } catch (err) {
      if (!abortController.signal.aborted && seq === previewSeqRef.current) {
        setPreviewError(err instanceof Error ? err.message : 'Gagal merender pratinjau dokumen Invoice.')
      }
    } finally {
      if (seq === previewSeqRef.current) setIsRenderingPreview(false)
    }
  }, [
    activeFileUrl,
    project,
    tanggalPanjang,
    values,
    buildCombinedCustomValues,
    apiBaseUrl,
    authToken,
    safeFonts,
    previewEngineMode,
    previewFingerprint,
  ])

  useEffect(() => {
    previewAbortRef.current?.abort()
    previewSeqRef.current += 1
    if (activePdfUrlRef.current) {
      URL.revokeObjectURL(activePdfUrlRef.current)
      activePdfUrlRef.current = null
    }
    if (docxRootRef.current) {
      docxRootRef.current.replaceChildren()
    }
  }, [activeFileUrl])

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
  }, [active, activeFile?.url, triggerRenderPreview])

  useEffect(() => {
    if (!showSheetPdfPanel) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowSheetPdfPanel(false)
      }
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [showSheetPdfPanel])

  useEffect(() => {
  return () => {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
      if (sheetPdfUrlRef.current) {
        URL.revokeObjectURL(sheetPdfUrlRef.current)
        sheetPdfUrlRef.current = null
      }
    }
  }, [])

  const activeRows = useMemo(() => {
    if (!workbook || !selectedSheet) return []
    return workbook.rowsBySheet[selectedSheet] ?? []
  }, [workbook, selectedSheet])

  const handleSewaSelectionChange = useCallback(
    (nextPreset: SewaPresetId, nextCustom: string) => {
      setSewaPreset(nextPreset)
      setCustomSewaName(nextCustom)
      const nextMeta = buildSewaAgreementMeta(nextPreset, nextCustom)
      setValues((prev) => {
        const next: Record<string, string> = {
          ...prev,
          ...nextMeta.placeholders,
        }
        const summary = workbook?.workbookSummary
        if (summary && nextMeta.slug) {
          const price = summary[`harga_sewa_${nextMeta.slug}`]
          if (price) {
            next[`harga_sewa_${nextMeta.slug}`] = price
            next.harga_sewa = price
          }
          const words = summary[`terbilang_sewa_${nextMeta.slug}`]
          if (words) {
            next[`harga_sewa_${nextMeta.slug}_terbilang`] = words
            next[`terbilang_sewa_${nextMeta.slug}`] = words
            next.harga_sewa_terbilang = words
          }
        }
        return next
      })
      if (nextMeta.slug && fileList.length > 0) {
        const pattern = new RegExp(nextMeta.slug.replace(/_/g, '[\\s_-]+'), 'i')
        const matched = fileList.find((f) => pattern.test(f.name))
        if (matched) {
          setSelectedFileUrl(matched.url)
        }
      }
      setIsPreviewDirty(true)
    },
    [workbook, fileList]
  )

  const handleTerminSelectionChange = useCallback(
    (nextPreset: TerminPresetId, nextCustom: string) => {
      setTerminPreset(nextPreset)
      setCustomTerminPercent(nextCustom)
      const baseContract =
        parseNumeric(values.nilai_kontrak) ||
        parseNumeric(workbook?.workbookSummary?.nilai_total_ppn) ||
        parseNumeric(project?.spmkMetadata?.nilaiKontrak)
      const meta = buildPaymentTerminPlaceholders(baseContract, nextPreset, nextCustom)
      setValues((prev) => ({
        ...prev,
        ...meta.placeholders,
        ...(meta.persenTermin ? { persen_termin: meta.persenTermin } : {}),
      }))
      setIsPreviewDirty(true)
    },
    [values.nilai_kontrak, workbook, project]
  )

  const handleSaveBankProfile = useCallback(() => {
    const nama_bank = (values.nama_bank || '').trim()
    const atas_nama_rekening = (values.atas_nama_rekening || '').trim()
    const no_rekening = (values.no_rekening || '').trim()
    if (!nama_bank && !atas_nama_rekening && !no_rekening) {
      toast.warning('Isi minimal Nama Bank, Atas Nama, atau No. Rekening terlebih dahulu.')
      return
    }
    saveBankProfile(activeCompanyId, { nama_bank, atas_nama_rekening, no_rekening })
    toast.success('Profil rekening berhasil disimpan sebagai default perusahaan ini.')
  }, [values.nama_bank, values.atas_nama_rekening, values.no_rekening, activeCompanyId, toast])

  const handlePhoSettingsChange = useCallback(
    (nextPreset: PhoLampiranPresetId, nextCustom: string, nextRealisasi: string) => {
      setPhoLampiranPreset(nextPreset)
      setCustomPhoLampiran(nextCustom)
      setPhoRealisasi(nextRealisasi)
      const mapped = buildPhoPlaceholders(nextPreset, nextCustom, nextRealisasi)
      setValues((prev) => ({
        ...prev,
        ...mapped,
        jabatan_tujuan: prev.jabatan_tujuan_pho || prev.ppk_jabatan || 'Pejabat Pembuat Komitmen',
      }))
      setIsPreviewDirty(true)
    },
    []
  )

  const applyParsedWorkbook = useCallback((parsed: ParsedInvoiceWorkbook): Record<string, string> => {
    setWorkbook(parsed)
    const firstSheet =
      parsed.sheetNames.find((s) => (parsed.rowsBySheet[s]?.length ?? 0) > 0) ??
      parsed.sheetNames[0] ??
      ''
    setSelectedSheet(firstSheet)
    setSelectedRowIdx(0)
    const agg = parsed.aggregatedBySheet[firstSheet] ?? {}
    const row0 = parsed.rowsBySheet[firstSheet]?.[0]?.placeholders ?? {}
    const nextPatch = { ...parsed.workbookSummary, ...agg, ...row0 }
    setValues((prev) => ({ ...prev, ...nextPatch }))
    setIsPreviewDirty(true)
    return nextPatch
  }, [])

  const collectTemplatePlaceholderKeys = useCallback(async (): Promise<string[]> => {
    const keySet = new Set<string>(placeholders)
    if (keySet.size === 0 || activeSubPage === 'spreadsheet') {
      const docxFiles: TemplateFileItem[] = []
      for (const files of Object.values(invFolders)) {
        for (const f of files) {
          if (f.fileName.toLowerCase().endsWith('.docx')) {
            docxFiles.push(f)
          }
        }
      }
      if (docxFiles.length > 0) {
        try {
          const { allKeys } = await extractFolderPlaceholders(docxFiles.slice(0, 8))
          for (const k of allKeys) keySet.add(k)
        } catch {
          // Gunakan katalog standar bila pembacaan template gagal
        }
      }
    }
    return Array.from(keySet)
  }, [placeholders, activeSubPage, invFolders])

  const runAiMappingOnWorkbook = useCallback(
    async (
      parsedWb: ParsedInvoiceWorkbook,
      heuristicPatch: Record<string, string>,
      options?: { silentOffline?: boolean },
    ): Promise<{ ok: boolean; count: number; modelUsed?: string; offline?: boolean; error?: string }> => {
      if (!apiBaseUrl || !parsedWb.sheetSnapshots || parsedWb.sheetSnapshots.length === 0) {
        return { ok: false, count: 0, error: 'Snapshot data Excel belum tersedia.' }
      }
      setIsAiMappingSheet(true)
      try {
        const templateKeys = await collectTemplatePlaceholderKeys()
        const targetFields = buildInvoiceTargetFieldCatalog(templateKeys)
        const baseSnapshotValues = { ...values, ...heuristicPatch }
        const res = await requestAiSheetMapping({
          apiBaseUrl,
          authToken,
          activeCompanyId,
          sheets: parsedWb.sheetSnapshots,
          targetFields,
          heuristicValues: baseSnapshotValues,
          letterContext: {
            activeSubPage,
            sewaPreset,
            terminPercent: baseSnapshotValues.persen_termin || (terminPreset === 'custom' ? customTerminPercent : terminPreset),
            templateName: activeFile?.name || '',
          },
        })
        if (!res.ok) {
          const isOffline = res.configured === false
          if (!options?.silentOffline) {
            toast.warning(res.error || 'AI tidak tersedia saat ini; tetap memakai pemetaan heuristik.')
          }
          return { ok: false, count: 0, offline: isOffline, error: res.error }
        }

        const allowedKeys = targetFields.map((f) => f.key)
        const applied = applyAiInvoiceSheetMappings({
          mappings: res.mappings,
          allowedKeys,
          currentValues: baseSnapshotValues,
        })
        if (applied.appliedItems.length > 0) {
          setValues(applied.nextValues)
          setIsPreviewDirty(true)
        }
        setAiMappingReport({
          provider: res.provider || 'ai',
          modelUsed: res.modelUsed || 'AI',
          latencyMs: res.latencyMs || 0,
          items: applied.appliedItems,
          warnings: res.warnings,
        })
        return {
          ok: true,
          count: applied.appliedItems.length,
          modelUsed: res.modelUsed || 'AI',
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menjalankan pemetaan AI.'
        if (!options?.silentOffline) {
          toast.warning(msg)
        }
        return { ok: false, count: 0, error: msg }
      } finally {
        setIsAiMappingSheet(false)
      }
    },
    [
      apiBaseUrl,
      collectTemplatePlaceholderKeys,
      values,
      authToken,
      activeCompanyId,
      activeSubPage,
      sewaPreset,
      terminPreset,
      customTerminPercent,
      activeFile,
      toast,
    ],
  )

  const revokeSheetPdfPreview = useCallback(() => {
    if (sheetPdfUrlRef.current) {
      URL.revokeObjectURL(sheetPdfUrlRef.current)
      sheetPdfUrlRef.current = null
    }
    setSheetPdfUrl(null)
    setSheetPdfBlob(null)
    setSheetPdfSavedPath('')
    setSheetPdfError('')
  }, [])

  const resolveActiveGoogleSheetTarget = useCallback((): GoogleSpreadsheetInfo | null => {
    if (sessionGoogleSheet) return sessionGoogleSheet
    const parsed = parseGoogleSpreadsheetUrl(googleSheetUrlInput)
    if (!parsed.valid) {
      setGoogleSheetError(parsed.error)
      toast.error(parsed.error)
      return null
    }
    setActiveGoogleSheet(parsed.info)
    return parsed.info
  }, [sessionGoogleSheet, googleSheetUrlInput, toast])

  const handleOpenGoogleSheet = useCallback(() => {
    const parsed = parseGoogleSpreadsheetUrl(googleSheetUrlInput)
    if (!parsed.valid) {
      setGoogleSheetError(parsed.error)
      toast.error(parsed.error)
      return
    }
    setGoogleSheetError('')
    setActiveGoogleSheet(parsed.info)
    setGoogleSheetSyncInfo('')
    revokeSheetPdfPreview()
  }, [googleSheetUrlInput, toast, revokeSheetPdfPreview])

  const handleGoogleSheetInputChange = useCallback(
    (nextVal: string) => {
      setGoogleSheetUrlInput(nextVal)
      if (!nextVal.trim()) {
        setGoogleSheetError('')
        return
      }
      const parsed = parseGoogleSpreadsheetUrl(nextVal)
      if (parsed.valid) {
        setGoogleSheetError('')
        if (parsed.info.sheetId !== activeGoogleSheet?.sheetId) {
          setGoogleSheetSyncInfo('')
          revokeSheetPdfPreview()
        }
        setActiveGoogleSheet(parsed.info)
      }
    },
    [activeGoogleSheet?.sheetId, revokeSheetPdfPreview],
  )

  const handleClearGoogleSheet = useCallback(() => {
    setGoogleSheetUrlInput('')
    setActiveGoogleSheet(null)
    setGoogleSheetError('')
    setGoogleSheetSyncInfo('')
    setShowSheetPdfPanel(false)
    setShowPageBreakSetup(false)
    setSheetBreakRowsMap({})
    setSheetPdfPrintArea('')
    setSheetPdfGidOverride('')
    setAiMappingReport(null)
    setShowAiMappingDetails(false)
    revokeSheetPdfPreview()
  }, [revokeSheetPdfPreview])

  const handleSyncGoogleSheet = useCallback(async () => {
    const targetInfo = resolveActiveGoogleSheetTarget()
    if (!targetInfo) return
    if (!apiBaseUrl) {
      toast.error('Server API belum terhubung untuk menyinkronkan Google Sheets.')
      return
    }

    setIsSyncingGoogleSheet(true)
    setGoogleSheetError('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/invoice/google-sheet-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
        body: JSON.stringify({ url: targetInfo.openUrl, format: 'xlsx' }),
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData?.error || `Gagal menyinkronkan Google Sheets (kode ${res.status}).`)
      }
      const buf = await res.arrayBuffer()
      const parsedWb = parseInvoiceExcelBuffer(buf, 'Google_Sheets_Invoice.xlsx')
      const heuristicPatch = applyParsedWorkbook(parsedWb)
      const aiRes = await runAiMappingOnWorkbook(parsedWb, heuristicPatch, { silentOffline: true })
      const summaryCount = Object.keys(parsedWb.workbookSummary).length
      const syncTime = new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
      const modeTag = aiRes.ok
        ? `AI (${aiRes.modelUsed || 'AI'}) memetakan ${aiRes.count} field`
        : `${summaryCount} nilai terpetakan (heuristik)`
      const msg = `Tersinkron ${syncTime} · ${parsedWb.sheetNames.length} sheet · ${modeTag}`
      setGoogleSheetSyncInfo(msg)
      toast.success(
        aiRes.ok
          ? `Google Sheets tersinkron & dipetakan AI (${aiRes.count} field ke surat).`
          : `Data Google Sheets berhasil disinkronkan (${summaryCount} kolom terpetakan).`,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menyinkronkan Google Sheets.'
      setGoogleSheetError(msg)
      toast.error(msg)
    } finally {
      setIsSyncingGoogleSheet(false)
    }
  }, [
    resolveActiveGoogleSheetTarget,
    apiBaseUrl,
    authToken,
    activeCompanyId,
    applyParsedWorkbook,
    runAiMappingOnWorkbook,
    toast,
  ])

  const handleManualAiMapWorkbook = useCallback(async () => {
    if (!workbook) {
      toast.error('Sinkronkan Google Sheets atau impor Excel lokal terlebih dahulu.')
      return
    }
    const aiRes = await runAiMappingOnWorkbook(workbook, {}, { silentOffline: false })
    if (aiRes.ok) {
      setShowAiMappingDetails(true)
      toast.success(`AI (${aiRes.modelUsed || 'AI'}) memetakan ${aiRes.count} field dengan akurat ke surat.`)
    }
  }, [workbook, runAiMappingOnWorkbook, toast])

  const resolveSheetPdfBaseName = useCallback(() => {
    const projectName = project?.nama ?? ''
    const fallbackTitle = projectName
      ? `Sheet Invoice - ${projectName}`
      : 'Sheet Invoice Spreadsheet'
    const raw = (sheetPdfTitle.trim() || fallbackTitle).replace(/\.pdf$/i, '')
    return raw.replace(/[/\\?%*:|"<>]/g, '-').trim() || 'Sheet Invoice'
  }, [sheetPdfTitle, project])

  const activeBreakSnapshot = useMemo(() => {
    const snaps = workbook?.sheetSnapshots ?? []
    if (snaps.length === 0) return null
    return snaps.find((s) => s.name === pageBreakSheetName) ?? snaps[0]!
  }, [workbook, pageBreakSheetName])

  const activeBreakRows = useMemo(() => {
    if (!activeBreakSnapshot) return []
    return sheetBreakRowsMap[activeBreakSnapshot.name] ?? []
  }, [activeBreakSnapshot, sheetBreakRowsMap])

  const activePageBreakRanges = useMemo(
    () =>
      buildPageBreakRanges({
        printArea: sheetPdfPrintArea,
        maxColLetter: activeBreakSnapshot?.maxColLetter,
        maxRow: activeBreakSnapshot?.maxRow,
        breakAfterRows: activeBreakRows,
      }),
    [sheetPdfPrintArea, activeBreakSnapshot, activeBreakRows],
  )

  const handleLoadRowsForPageBreaks = useCallback(async () => {
    const targetInfo = resolveActiveGoogleSheetTarget()
    if (!targetInfo || !apiBaseUrl) return
    setIsLoadingSheetRows(true)
    try {
      const res = await fetch(`${apiBaseUrl}/api/invoice/google-sheet-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
        body: JSON.stringify({ url: targetInfo.openUrl, format: 'xlsx' }),
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData?.error || `Gagal membaca baris sheet (kode ${res.status}).`)
      }
      const buf = await res.arrayBuffer()
      const parsedWb = parseInvoiceExcelBuffer(buf, 'Google_Sheets_Invoice.xlsx')
      setWorkbook(parsedWb)
      if (!pageBreakSheetName && parsedWb.sheetNames[0]) {
        setPageBreakSheetName(parsedWb.sheetNames[0])
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memuat daftar baris sheet.')
    } finally {
      setIsLoadingSheetRows(false)
    }
  }, [resolveActiveGoogleSheetTarget, apiBaseUrl, authToken, activeCompanyId, pageBreakSheetName, toast])

  const handleToggleRowPageBreak = useCallback(
    (rowNum: number) => {
      if (!activeBreakSnapshot) return
      const sName = activeBreakSnapshot.name
      setSheetBreakRowsMap((prev) => {
        const current = prev[sName] ?? []
        const exists = current.includes(rowNum)
        const nextList = exists
          ? current.filter((n) => n !== rowNum)
          : [...current, rowNum].sort((a, b) => a - b)
        return { ...prev, [sName]: nextList }
      })
    },
    [activeBreakSnapshot],
  )

  const handleGenerateGoogleSheetPdf = useCallback(async () => {
    const targetInfo = resolveActiveGoogleSheetTarget()
    if (!targetInfo) return
    if (!apiBaseUrl) {
      toast.error('Server API belum terhubung untuk merender PDF Google Sheets.')
      return
    }

    setShowSheetPdfPanel(true)
    setIsGeneratingSheetPdf(true)
    setSheetPdfError('')
    setSheetPdfSavedPath('')
    try {
      const marginsIn = resolveMarginsInches(sheetPdfMarginPreset, sheetPdfMarginsCm)
      const scaleCode = SCALE_MODE_TO_GOOGLE_CODE[sheetPdfScaleMode]
      const cleanGid = sheetPdfGidOverride.trim() || targetInfo.gid || ''
      const requestExportChunk = async (rangeStr?: string): Promise<ArrayBuffer> => {
        const res = await fetch(`${apiBaseUrl}/api/invoice/google-sheet-export`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({
            url: targetInfo.openUrl,
            format: 'pdf',
            scope: rangeStr ? 'active' : sheetPdfScope,
            gid: cleanGid,
            size: sheetPdfPaperSize,
            orientation: sheetPdfOrientation,
            scale: scaleCode,
            margins: marginsIn,
            gridlines: sheetPdfGridlines,
            repeatFrozenRows: sheetPdfRepeatHeader,
            hAlign: sheetPdfHAlign,
            pageNumbers: sheetPdfPageNum,
            ...(rangeStr ? { range: rangeStr } : {}),
          }),
        })
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData?.error || `Gagal membuat PDF Google Sheets (kode ${res.status}).`)
        }
        return res.arrayBuffer()
      }

      let blob: Blob
      if (activePageBreakRanges.length > 0) {
        const chunkBuffers: ArrayBuffer[] = []
        for (const r of activePageBreakRanges) {
          chunkBuffers.push(await requestExportChunk(r))
        }
        blob = await mergePdfBuffersWithPdfLib(chunkBuffers)
      } else {
        const buf = await requestExportChunk()
        blob = new Blob([buf], { type: 'application/pdf' })
      }

      if (!blob || blob.size === 0) {
        throw new Error('Google Sheets mengembalikan PDF kosong.')
      }
      const nextUrl = URL.createObjectURL(blob)
      if (sheetPdfUrlRef.current) {
        URL.revokeObjectURL(sheetPdfUrlRef.current)
      }
      sheetPdfUrlRef.current = nextUrl
      setSheetPdfBlob(blob)
      setSheetPdfUrl(nextUrl)
      toast.success(
        activePageBreakRanges.length > 1
          ? `PDF ${activePageBreakRanges.length} batas halaman selesai dirender.`
          : 'PDF Sheet berhasil dibuat. Siap dicetak atau disimpan ke Object Storage.',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat PDF Google Sheets.'
      setSheetPdfError(msg)
      toast.error(msg)
    } finally {
      setIsGeneratingSheetPdf(false)
    }
  }, [
    resolveActiveGoogleSheetTarget,
    apiBaseUrl,
    authToken,
    activeCompanyId,
    sheetPdfMarginPreset,
    sheetPdfMarginsCm,
    sheetPdfScaleMode,
    sheetPdfGidOverride,
    sheetPdfScope,
    sheetPdfPaperSize,
    sheetPdfOrientation,
    sheetPdfGridlines,
    sheetPdfRepeatHeader,
    sheetPdfHAlign,
    sheetPdfPageNum,
    activePageBreakRanges,
    toast,
  ])

  const handleSaveSheetPdfToObjectStorage = useCallback(async () => {
    if (!sheetPdfBlob) {
      toast.error('Buat PDF Sheet terlebih dahulu sebelum menyimpan ke Object Storage.')
      return
    }
    const cleanTitle = resolveSheetPdfBaseName()
    setIsSavingSheetPdfToR2(true)
    try {
      const saved = await archiveGeneratedPdf({
        title: cleanTitle,
        docType: 'Invoice',
        fileName: `${cleanTitle}.pdf`,
        blob: sheetPdfBlob,
        companyId: activeCompanyId || undefined,
        authToken,
        apiBaseUrl,
      })
      if (!saved) {
        throw new Error('Sesi atau server Object Storage belum siap.')
      }
      setSheetPdfSavedPath(saved.r2Path || saved.r2Key || saved.fileName)
      onLogActivity?.({
        category: 'dokumen',
        action: `Simpan PDF Sheet Invoice · ${cleanTitle}`,
        detail: `Menyimpan hasil print sheet ke Object Storage (${saved.r2Key || saved.fileName}) untuk Bundle Invoice.`,
      })
      toast.success(`"${saved.fileName}" tersimpan ke Object Storage (Arsip Invoice).`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan PDF ke Object Storage.')
    } finally {
      setIsSavingSheetPdfToR2(false)
    }
  }, [sheetPdfBlob, resolveSheetPdfBaseName, activeCompanyId, authToken, apiBaseUrl, onLogActivity, toast])

  async function handleImportExcel(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const parsed = await parseInvoiceExcelFile(file)
      const heuristicPatch = applyParsedWorkbook(parsed)
      setShowLocalExcelBar(true)
      const aiRes = await runAiMappingOnWorkbook(parsed, heuristicPatch, { silentOffline: true })
      const firstSheet =
        parsed.sheetNames.find((s) => (parsed.rowsBySheet[s]?.length ?? 0) > 0) ??
        parsed.sheetNames[0] ??
        ''
      const summaryCount = Object.keys(parsed.workbookSummary).length
      toast.success(
        aiRes.ok
          ? `Excel "${file.name}" dimuat & dipetakan AI (${aiRes.count} field ke surat).`
          : `Data Excel "${file.name}" berhasil dimuat (${parsed.rowsBySheet[firstSheet]?.length ?? 0} baris${summaryCount > 0 ? ` · ${summaryCount} kolom MC/Sewa terpetakan otomatis` : ''}).`
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membaca file Excel.')
    } finally {
      e.target.value = ''
    }
  }

  async function handleBatchGenerateZip() {
    if (!activeFile?.url || activeRows.length === 0) return
    setIsBatchGenerating(true)
    try {
      const items: Array<{ filename: string; blob: Blob }> = []
      const usedNames = new Set<string>()
      const agg = workbook?.aggregatedBySheet[selectedSheet] ?? {}
      for (const row of activeRows) {
        const merged = { ...values, ...agg, ...row.placeholders }
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: merged.nomor_surat_pho || merged.no_kwitansi || merged.nomor || '',
          customValues: buildCombinedCustomValues(merged),
        })
        const blob = await renderDocx(activeFile.url, data, 0)
        const safeName = (
          row.placeholders.nama ||
          row.placeholders.uraian ||
          row.placeholders.no_kwitansi ||
          `Baris_${row.rowIndex}`
        ).replace(/[/\\?%*:|"<>]/g, '-')
        const uniqueFilename = makeUniqueZipEntryName(`${activeFile.name} - ${safeName}.docx`, usedNames)
        items.push({ filename: uniqueFilename, blob })
      }
      const zipBlob = await createZipFromBlobs(items)
      downloadBlob(zipBlob, `${activeFile.name} - ${selectedSheet} (${activeRows.length} file).zip`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Batch Invoice ZIP · ${activeFile.name}`,
        detail: `Mengekspor ${activeRows.length} baris dari sheet "${selectedSheet}".`,
      })
      toast.success(`Berhasil mengekspor ${activeRows.length} dokumen invoice ke ZIP.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat paket ZIP invoice.')
    } finally {
      setIsBatchGenerating(false)
    }
  }

  async function handleUploadTemplate(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl) return
    const targetFolder = effectiveSelectedFolder || 'Umum'
    const validFiles: File[] = []
    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase()
      const allowed =
        lower.endsWith('.docx') || (activeSubPage === 'spreadsheet' && lower.endsWith('.xlsx'))
      if (!allowed) {
        toast.warning(
          activeSubPage === 'spreadsheet'
            ? `Berkas "${file.name}" dilewati karena bukan format .docx atau .xlsx.`
            : `Berkas "${file.name}" dilewati karena bukan format .docx.`
        )
        continue
      }
      validFiles.push(file)
    }
    if (validFiles.length === 0) {
      e.target.value = ''
      return
    }
    const controller = new AbortController()
    uploadAbortRef.current = controller
    const startedAtMs = Date.now()
    setIsUploading(true)
    let uploadedCount = 0
    try {
      for (let i = 0; i < validFiles.length; i++) {
        if (controller.signal.aborted) return
        const file = validFiles[i]!
        setUploadProgress({
          title: 'Mengunggah Template Invoice',
          currentIndex: i + 1,
          totalFiles: validFiles.length,
          currentFileName: file.name,
          stageLabel: 'Mengunggah berkas .docx ke server…',
          uploadedCount,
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
            'X-Jenis': encodeURIComponent('Invoice'),
            'X-Folder': encodeURIComponent(targetFolder),
            'X-Filename': encodeURIComponent(file.name),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: buf,
        })
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData?.error || `Gagal mengunggah ${file.name} (kode ${res.status}).`)
        }
        uploadedCount += 1
      }
      if (uploadedCount > 0) {
        setUploadProgress({
          title: 'Mengunggah Template Invoice',
          currentIndex: validFiles.length,
          totalFiles: validFiles.length,
          currentFileName: targetFolder,
          stageLabel: 'Menyegarkan daftar template Invoice…',
          uploadedCount,
          autoTemplatizedCount: 0,
          convertedDocCount: 0,
          startedAtMs,
        })
        clearTemplateCache()
        await fetchInvoiceTemplates()
        toast.success(`${uploadedCount} template Invoice berhasil diunggah ke folder "${targetFolder}".`)
      }
    } catch (err) {
      if (controller.signal.aborted) {
        toast.info('Proses unggah template Invoice dibatalkan.')
        return
      }
      toast.error(err instanceof Error ? err.message : 'Gagal mengunggah template Invoice.')
    } finally {
      setIsUploading(false)
      setUploadProgress(null)
      uploadAbortRef.current = null
      e.target.value = ''
    }
  }

  function handleRenameInvFolder() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder) return
    const oldFolder = effectiveSelectedFolder
    setPromptState({
      title: 'Ubah Nama Folder Invoice',
      label: 'Nama folder baru',
      defaultValue: oldFolder,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama folder tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === oldFolder) return
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({ jenis: 'Invoice', oldFolder, newFolder: nextName }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        applyInvTreeFromServer(data?.tree, data?.newFolder || nextName)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama Folder Invoice',
          detail: `${oldFolder} -> ${data?.newFolder || nextName}`,
        })
        toast.success(`Folder berhasil diubah menjadi "${data?.newFolder || nextName}".`)
      },
    })
  }

  function handleRenameInvFile() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || !activeFile) return
    const currentFolder = effectiveSelectedFolder
    const oldFileName = activeFile.fileName
    const currentBase = oldFileName.replace(/\.docx$/i, '')
    setPromptState({
      title: 'Ubah Nama File Template Invoice',
      label: 'Nama file baru (tanpa atau dengan .docx)',
      defaultValue: currentBase,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama file tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === currentBase || nextName === oldFileName) return
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({
            jenis: 'Invoice',
            folder: currentFolder,
            oldFileName,
            newFileName: nextName,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        applyInvTreeFromServer(data?.tree, currentFolder)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama File Invoice',
          detail: `${currentFolder}/${oldFileName} -> ${data?.newFileName || nextName}`,
        })
        toast.success(`Nama file berhasil diubah menjadi "${data?.newFileName || nextName}".`)
      },
    })
  }

  async function handleDownloadDocx() {
    if (!activeFile?.url) return
    setLoadingDocx(true)
    try {
      if (isActiveXlsx) {
        const res = await fetch(activeFile.url, {
          cache: 'no-cache',
          headers: {
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
        })
        if (!res.ok) {
          throw new Error(`Template Excel "${activeFile.name}" gagal diunduh (${res.status}).`)
        }
        const buf = await res.arrayBuffer()
        const renderedBytes = renderXlsxTemplate(buf, values)
        const blob = new Blob([renderedBytes.slice().buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        const outName = `${activeFile.name}.xlsx`
        downloadBlob(blob, outName)
        onLogActivity?.({
          category: 'dokumen',
          action: `Unduh Invoice (.xlsx) · ${activeFile.name}`,
          detail: `Mengunduh template Excel terisi dari folder "${effectiveSelectedFolder}".`,
        })
        toast.success(`Workbook "${outName}" berhasil diisi & diunduh (rumus tetap utuh).`)
        return
      }

      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.nomor_surat || values.nomor_surat_pho || values.no_kwitansi || values.nomor || '',
        customValues: buildCombinedCustomValues(values),
      })
      const blob = await renderDocx(activeFile.url, data, 0)
      let baseStem = activeFile.name
      if (
        activeSubPage === 'perjanjian' &&
        sewaMeta.label &&
        !activeFile.name.toLowerCase().includes(sewaMeta.labelLower)
      ) {
        baseStem = `${activeFile.name} - ${sewaMeta.label}`.replace(/[/\\?%*:|"<>]/g, '-')
      } else if (
        activeSubPage === 'pembayaran' &&
        values.persen_termin &&
        values.persen_termin !== '100%' &&
        !activeFile.name.toLowerCase().includes(values.persen_termin.toLowerCase())
      ) {
        const terminTag = values.persen_termin.replace(/%/g, ' persen')
        baseStem = `${activeFile.name} - ${terminTag}`.replace(/[/\\?%*:|"<>]/g, '-')
      }
      downloadBlob(blob, `${baseStem}.docx`)
      const archived = await archiveGeneratedDocx({
        title: baseStem,
        docType: 'Invoice',
        fileName: `${baseStem}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => null)
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh Invoice (.docx) · ${baseStem}`,
        detail: `Mengunduh dokumen invoice dari folder "${effectiveSelectedFolder}".`,
      })
      if (archived) {
        toast.success(`Dokumen "${baseStem}.docx" berhasil diunduh dan diarsipkan.`)
      } else {
        toast.warning(`Dokumen "${baseStem}.docx" terunduh, tetapi gagal tersimpan otomatis ke Arsip.`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat dokumen Invoice.')
    } finally {
      setLoadingDocx(false)
    }
  }

  const aiMappingReportCard =
    showAiMappingDetails && aiMappingReport ? (
      <div
        style={{
          border: '1px solid var(--bd)',
          borderRadius: 6,
          padding: '8px 10px',
          background: 'var(--bg)',
          fontSize: 11.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <b>
            Hasil Pemetaan AI ({aiMappingReport.modelUsed} · {aiMappingReport.latencyMs} ms)
          </b>
          <button
            type="button"
            className="btn icon"
            style={{ width: 26, minWidth: 26, height: 26, minHeight: 26 }}
            data-tip="Tutup detail AI"
            aria-label="Tutup detail AI"
            onClick={() => setShowAiMappingDetails(false)}
          >
            <IconClose size={13} />
          </button>
        </div>
        {aiMappingReport.warnings.length > 0 && (
          <div className="sub" style={{ fontSize: 11, color: 'var(--warn, #b45309)' }}>
            Catatan AI: {aiMappingReport.warnings.join(' · ')}
          </div>
        )}
        {aiMappingReport.items.length === 0 ? (
          <div className="sub">Tidak ada field tambahan yang diubah AI.</div>
        ) : (
          <div style={{ maxHeight: 190, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {aiMappingReport.items.map((item) => (
              <div
                key={item.key}
                className="row"
                style={{
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '3px 6px',
                  borderRadius: 4,
                  background: 'var(--card)',
                  border: '1px solid var(--bd)',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <b>{formatInvoiceFieldLabel(item.key)}</b>{' '}
                  <span style={{ color: 'var(--ac)', fontWeight: 600 }}>{item.value}</span>{' '}
                  <span className="sub" style={{ fontSize: 10.5 }}>
                    ({item.source} · {item.confidence}
                    {item.reason ? ` · ${item.reason}` : ''})
                  </span>
                </div>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '2px 6px', fontSize: 10.5, minHeight: 'auto' }}
                  onClick={() => {
                    setValues((prev) => ({ ...prev, [item.key]: item.previousValue }))
                    setIsPreviewDirty(true)
                  }}
                >
                  Kembalikan
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    ) : null

  return (
    <section id="dokumen-invoice" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dokumen Invoice &amp; Keuangan</h1>
          <div className="sub">Buat kwitansi, slip gaji, dan dokumen keuangan dari data Excel.</div>
        </div>
      </div>

      <nav className="dev-tabs" aria-label="Subhalaman Dokumen Invoice">
        {INVOICE_SUBPAGES.map((sp) => (
          <button
            key={sp.id}
            type="button"
            className={`dev-tab${activeSubPage === sp.id ? ' on' : ''}`}
            onClick={() => {
              if (sp.id !== activeSubPage) {
                setActiveSubPage(sp.id)
                setSelectedFolder('')
                setSelectedFileUrl('')
              }
            }}
          >
            <span>{sp.label}</span>
            {!sp.ready && <span className="dev-tab-phase">Segera</span>}
          </button>
        ))}
      </nav>

      {activeSubPage === 'spreadsheet' ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            paddingRight: 4,
          }}
        >
          <input
            ref={excelInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImportExcel}
          />

          <div className="card pad sheet-topbar" style={{ gap: 6, padding: '8px 12px', flexShrink: 0 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap', alignItems: 'center' }}>
              <input
                id="invGoogleSheetUrl"
                type="url"
                autoComplete="off"
                spellCheck={false}
                style={{ flex: '1 1 240px', minWidth: 160, padding: '6px 10px', fontSize: 12.5, height: 34 }}
                placeholder="Tempel link Google Sheets (https://docs.google.com/spreadsheets/d/...)..."
                value={googleSheetUrlInput}
                onChange={(e) => handleGoogleSheetInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleOpenGoogleSheet()
                  }
                }}
              />
              <button
                type="button"
                className="btn p icon"
                data-tip={
                  isSyncingGoogleSheet || isAiMappingSheet
                    ? 'Menyinkronkan & Memetakan AI…'
                    : 'Sinkronkan Nilai + AI ke Surat'
                }
                aria-label="Sinkronkan Nilai dan Pemetaan AI ke Surat"
                onClick={() => void handleSyncGoogleSheet()}
                disabled={
                  isSyncingGoogleSheet ||
                  isAiMappingSheet ||
                  (!sessionGoogleSheet && !googleSheetUrlInput.trim())
                }
              >
                <IconRefresh />
              </button>
              <button
                type="button"
                className="btn icon accent"
                data-tip={isGeneratingSheetPdf ? 'Menyiapkan PDF…' : 'Print Sheet (PDF)'}
                aria-label="Print Sheet (PDF)"
                onClick={() => void handleGenerateGoogleSheetPdf()}
                disabled={isGeneratingSheetPdf || (!sessionGoogleSheet && !googleSheetUrlInput.trim())}
              >
                <IconPrint />
              </button>
              <OverflowMenuButton
                title="Aksi & opsi tambahan (⋮)"
                ariaLabel="Aksi dan opsi tambahan spreadsheet"
                minWidth={230}
                items={[
                  {
                    id: 'open-sheet',
                    label: sessionGoogleSheet ? 'Muat Ulang Link Sheet' : 'Buka Link Sheet',
                    icon: <IconCheck />,
                    disabled: !googleSheetUrlInput.trim(),
                    onClick: handleOpenGoogleSheet,
                  },
                  {
                    id: 'import-local-xlsx',
                    label: workbook ? 'Impor Ulang Excel Lokal (.xlsx)' : 'Impor Excel Lokal (.xlsx)',
                    icon: <IconUpload />,
                    title: 'Pilih file .xlsx/.xls/.csv dari komputer',
                    onClick: () => excelInputRef.current?.click(),
                  },
                  {
                    id: 'ai-remap',
                    label: isAiMappingSheet ? 'Memetakan AI…' : 'Petakan Ulang dengan AI',
                    icon: <IconRefresh />,
                    hidden: !workbook,
                    disabled: isAiMappingSheet,
                    onClick: () => void handleManualAiMapWorkbook(),
                  },
                  {
                    id: 'ai-detail',
                    label: showAiMappingDetails
                      ? 'Tutup Detail Pemetaan AI'
                      : `Detail Pemetaan AI (${aiMappingReport?.items.length ?? 0})`,
                    icon: <IconInfo />,
                    hidden: !aiMappingReport,
                    onClick: () => setShowAiMappingDetails((prev) => !prev),
                  },
                  {
                    id: 'toggle-local-bar',
                    label: showLocalExcelBar ? 'Sembunyikan Bar Excel Lokal' : 'Pilih Sheet / Template (.xlsx)',
                    icon: <IconFileDoc />,
                    hidden: !workbook && !fileList.some((f) => f.fileName.toLowerCase().endsWith('.xlsx')),
                    onClick: () => setShowLocalExcelBar((prev) => !prev),
                  },
                  {
                    id: 'open-new-tab',
                    label: 'Buka Google Sheets di Tab Baru',
                    icon: <IconExternalLink />,
                    hidden: !sessionGoogleSheet,
                    onClick: () => {
                      if (sessionGoogleSheet) {
                        window.open(sessionGoogleSheet.openUrl, '_blank', 'noopener,noreferrer')
                      }
                    },
                  },
                  {
                    id: 'toggle-compact',
                    label: googleSheetCompactMode ? 'Tampilkan Tab & Toolbar' : 'Mode Ringkas Editor',
                    icon: <IconSwap />,
                    hidden: !sessionGoogleSheet,
                    onClick: () => setGoogleSheetCompactMode((prev) => !prev),
                  },
                  {
                    id: 'toggle-info',
                    label: showSheetLinkTip ? 'Sembunyikan Info Sesi' : 'Info Tautan Sesi & Share',
                    icon: <IconInfo />,
                    onClick: () => setShowSheetLinkTip((prev) => !prev),
                  },
                  {
                    id: 'clear-link',
                    label: 'Hapus Link & Reset Sesi',
                    icon: <IconTrash />,
                    danger: true,
                    hidden: !sessionGoogleSheet && !googleSheetUrlInput && !workbook,
                    onClick: () => {
                      handleClearGoogleSheet()
                      setWorkbook(null)
                      setShowLocalExcelBar(false)
                    },
                  },
                ]}
              />
            </div>

            {showSheetLinkTip && (
              <div className="sub" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                Link <b>tidak disimpan</b> di browser/server (wajib input ulang saat logout). Di Google Sheets setel <b>Bagikan (Share) → Siapa saja yang memiliki link</b> agar sinkronisasi &amp; Print PDF bekerja.
              </div>
            )}

            {googleSheetError && (
              <div className="alert err" role="alert" style={{ padding: '6px 10px', fontSize: 12 }}>
                {googleSheetError}
              </div>
            )}

            {googleSheetSyncInfo && (
              <div
                style={{
                  fontSize: 11.5,
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'var(--acs)',
                  borderLeft: '3px solid var(--ac)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <b>✓ {googleSheetSyncInfo}</b>
                {workbook?.workbookSummary.nilai_total_ppn && (
                  <span className="pill">Total: {workbook.workbookSummary.nilai_total_ppn}</span>
                )}
                {workbook?.workbookSummary.harga_sewa_motor && (
                  <span className="pill">Motor: {workbook.workbookSummary.harga_sewa_motor}</span>
                )}
                {workbook?.workbookSummary.harga_sewa_kantor && (
                  <span className="pill">Kantor: {workbook.workbookSummary.harga_sewa_kantor}</span>
                )}
                {workbook?.workbookSummary.harga_sewa_laptop && (
                  <span className="pill">Laptop: {workbook.workbookSummary.harga_sewa_laptop}</span>
                )}
                {aiMappingReport && (
                  <button
                    type="button"
                    className="btn o"
                    style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: 11, minHeight: 'auto' }}
                    onClick={() => setShowAiMappingDetails((prev) => !prev)}
                  >
                    {showAiMappingDetails
                      ? 'Tutup Detail AI'
                      : `Lihat Detail AI (${aiMappingReport.items.length})`}
                  </button>
                )}
              </div>
            )}

            {aiMappingReportCard}
          </div>

          {showLocalExcelBar && (workbook || fileList.some((f) => f.fileName.toLowerCase().endsWith('.xlsx'))) && (
            <div className="card pad sheet-topbar" style={{ gap: 8, padding: '8px 12px', flexShrink: 0 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {workbook && (
                  <>
                    <select
                      id="invSheet"
                      aria-label="Pilih Sheet Excel Lokal"
                      style={{ flex: '1 1 160px', padding: '5px 8px', fontSize: 12, height: 32 }}
                      value={selectedSheet}
                      onChange={(e) => {
                        const s = e.target.value
                        setSelectedSheet(s)
                        setSelectedRowIdx(0)
                        const agg = workbook.aggregatedBySheet[s] ?? {}
                        const row0 = workbook.rowsBySheet[s]?.[0]?.placeholders ?? {}
                        setValues((prev) => ({ ...prev, ...agg, ...row0 }))
                      }}
                    >
                      {workbook.sheetNames.map((s) => (
                        <option key={s} value={s}>
                          Sheet: {s} ({workbook.rowsBySheet[s]?.length ?? 0})
                        </option>
                      ))}
                    </select>
                    <select
                      id="invRow"
                      aria-label="Pilih Baris Data Excel"
                      style={{ flex: '1 1 200px', padding: '5px 8px', fontSize: 12, height: 32 }}
                      value={selectedRowIdx}
                      onChange={(e) => {
                        const idx = Number(e.target.value)
                        setSelectedRowIdx(idx)
                        const chosen = activeRows[idx]
                        const agg = workbook.aggregatedBySheet[selectedSheet] ?? {}
                        if (chosen) {
                          setValues((prev) => ({ ...prev, ...agg, ...chosen.placeholders }))
                        }
                      }}
                    >
                      {activeRows.map((r, i) => (
                        <option key={r.rowIndex} value={i}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                {fileList.some((f) => f.fileName.toLowerCase().endsWith('.xlsx')) && (
                  <select
                    aria-label="Pilih template Excel server"
                    style={{ flex: '1 1 200px', padding: '5px 8px', fontSize: 12, height: 32 }}
                    value={activeFile?.url ?? ''}
                    onChange={(e) => setSelectedFileUrl(e.target.value)}
                  >
                    <option value="">-- Template Excel (.xlsx) Server --</option>
                    {fileList
                      .filter((f) => f.fileName.toLowerCase().endsWith('.xlsx'))
                      .map((f) => (
                        <option key={f.url} value={f.url}>
                          {f.name}
                        </option>
                      ))}
                  </select>
                )}
                {isActiveXlsx && (
                  <button
                    type="button"
                    className="btn p icon"
                    data-tip={loadingDocx ? 'Membuat .xlsx…' : 'Unduh Template Terisi (.xlsx)'}
                    aria-label="Unduh Template Terisi (.xlsx)"
                    onClick={handleDownloadDocx}
                    disabled={loadingDocx}
                  >
                    <IconDownload />
                  </button>
                )}
                <button
                  type="button"
                  className="btn icon"
                  data-tip="Impor Excel Lokal (.xlsx)"
                  aria-label="Impor Excel Lokal (.xlsx)"
                  onClick={() => excelInputRef.current?.click()}
                >
                  <IconUpload />
                </button>
                <button
                  type="button"
                  className="btn icon"
                  data-tip="Tutup bar Excel lokal"
                  aria-label="Tutup bar Excel lokal"
                  onClick={() => setShowLocalExcelBar(false)}
                >
                  <IconClose />
                </button>
              </div>
            </div>
          )}

          {showSheetPdfPanel && sessionGoogleSheet && (
            <div
              className="confirm-backdrop"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setShowSheetPdfPanel(false)
                }
              }}
            >
              <div
                className="card pad"
                role="dialog"
                aria-modal="true"
                aria-label="Menu Print Sheet dan Batas Halaman"
                style={{
                  width: 'min(1100px, 96vw)',
                  maxHeight: '92vh',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  gap: 10,
                  padding: '14px 16px',
                  boxShadow: '0 24px 60px rgba(15, 23, 42, 0.35)',
                }}
              >
                <div
                  className="row sheet-topbar"
                  style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <div>
                    <b style={{ fontSize: 14 }}>Print Sheet (PDF) &amp; Pengaturan Batas Halaman</b>
                    <span className="sub" style={{ fontSize: 11.5, marginLeft: 8 }}>
                      Atur ukuran kertas, margin, &amp; batas halaman lalu cetak atau simpan ke Object Storage.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn icon danger"
                    data-tip="Tutup Menu Print (Esc)"
                    aria-label="Tutup Menu Print"
                    onClick={() => setShowSheetPdfPanel(false)}
                  >
                    <IconClose />
                  </button>
                </div>

                <div className="row sheet-topbar" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  id="sheetPdfTitleInput"
                  type="text"
                  aria-label="Nama Dokumen PDF"
                  style={{ flex: '1 1 170px', minWidth: 140, padding: '5px 9px', fontSize: 12, height: 34 }}
                  placeholder={project?.nama ? `Sheet Invoice - ${project.nama}` : 'Nama Dokumen PDF'}
                  value={sheetPdfTitle}
                  onChange={(e) => setSheetPdfTitle(e.target.value)}
                />
                <select
                  id="sheetPdfScopeSelect"
                  aria-label="Cakupan Sheet PDF"
                  style={{ padding: '5px 8px', fontSize: 12, height: 34 }}
                  value={sheetPdfScope}
                  onChange={(e) => setSheetPdfScope(e.target.value === 'active' ? 'active' : 'all')}
                >
                  <option value="all">Semua Sheet</option>
                  <option value="active">
                    {sheetPdfGidOverride.trim() || sessionGoogleSheet.gid
                      ? `Sheet Aktif (gid ${sheetPdfGidOverride.trim() || sessionGoogleSheet.gid})`
                      : 'Sheet Pertama'}
                  </option>
                </select>
                <select
                  id="sheetPdfPaperSizeSelect"
                  aria-label="Ukuran Kertas PDF"
                  style={{ padding: '5px 8px', fontSize: 12, height: 34 }}
                  value={sheetPdfPaperSize}
                  onChange={(e) => setSheetPdfPaperSize(e.target.value as SheetPaperSize)}
                >
                  {PAPER_SIZE_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <select
                  id="sheetPdfOrientSelect"
                  aria-label="Orientasi Kertas PDF"
                  style={{ padding: '5px 8px', fontSize: 12, height: 34 }}
                  value={sheetPdfOrientation}
                  onChange={(e) => setSheetPdfOrientation(e.target.value === 'portrait' ? 'portrait' : 'landscape')}
                >
                  <option value="landscape">Landscape</option>
                  <option value="portrait">Portrait</option>
                </select>
                <select
                  id="sheetPdfScaleSelect"
                  aria-label="Skala Halaman PDF"
                  style={{ padding: '5px 8px', fontSize: 12, height: 34 }}
                  value={sheetPdfScaleMode}
                  onChange={(e) => setSheetPdfScaleMode(e.target.value as SheetScaleMode)}
                >
                  <option value="fit_width">Skala: Sesuaikan Lebar</option>
                  <option value="fit_page">Skala: Muat 1 Halaman</option>
                  <option value="fit_height">Skala: Sesuaikan Tinggi</option>
                  <option value="normal">Skala: Normal (100%)</option>
                </select>
                <button
                  type="button"
                  className={`btn${showPageBreakSetup ? ' p' : ' o'}`}
                  style={{ padding: '5px 10px', fontSize: 12, height: 34, minHeight: 34 }}
                  onClick={() => {
                    const next = !showPageBreakSetup
                    setShowPageBreakSetup(next)
                    if (next && !workbook) {
                      void handleLoadRowsForPageBreaks()
                    }
                  }}
                >
                  {`Batas Halaman & Margin${
                    activeBreakRows.length > 0 || sheetPdfPrintArea.trim()
                      ? ` (${Math.max(1, activePageBreakRanges.length)} hal)`
                      : ''
                  }`}
                </button>
                <button
                  type="button"
                  className="btn icon accent"
                  data-tip="Cetak PDF Sheet"
                  aria-label="Cetak PDF Sheet"
                  disabled={!sessionSheetPdfUrl}
                  onClick={() =>
                    printPreviewDocument({
                      pdfUrl: sessionSheetPdfUrl,
                      title: resolveSheetPdfBaseName(),
                    })
                  }
                >
                  <IconPrint />
                </button>
                <button
                  type="button"
                  className="btn p icon"
                  data-tip={isSavingSheetPdfToR2 ? 'Menyimpan ke Object Storage…' : 'Simpan PDF ke Object Storage (R2)'}
                  aria-label="Simpan PDF ke Object Storage"
                  disabled={!sheetPdfBlob || isSavingSheetPdfToR2}
                  onClick={() => void handleSaveSheetPdfToObjectStorage()}
                >
                  <IconSave />
                </button>
                <OverflowMenuButton
                  title="Opsi PDF lainnya (⋮)"
                  ariaLabel="Opsi PDF lainnya"
                  minWidth={210}
                  items={[
                    {
                      id: 'reload-pdf',
                      label: isGeneratingSheetPdf ? 'Memuat PDF…' : 'Terapkan Pengaturan & Muat Ulang PDF',
                      icon: <IconRefresh />,
                      disabled: isGeneratingSheetPdf,
                      onClick: () => void handleGenerateGoogleSheetPdf(),
                    },
                    {
                      id: 'download-pdf',
                      label: 'Unduh PDF',
                      icon: <IconDownload />,
                      disabled: !sheetPdfBlob,
                      onClick: () => {
                        if (sheetPdfBlob) {
                          downloadBlob(sheetPdfBlob, `${resolveSheetPdfBaseName()}.pdf`)
                        }
                      },
                    },
                    {
                      id: 'close-pdf',
                      label: 'Tutup Pratinjau PDF',
                      icon: <IconClose />,
                      onClick: () => setShowSheetPdfPanel(false),
                    },
                  ]}
                />
              </div>

              {showPageBreakSetup && (
                <div
                  style={{
                    border: '1px solid var(--bd)',
                    borderRadius: 8,
                    padding: 10,
                    background: 'var(--bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <div>
                      <label htmlFor="sheetPdfMarginPreset" style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Margin Halaman
                      </label>
                      <select
                        id="sheetPdfMarginPreset"
                        style={{ padding: '4px 8px', fontSize: 12, height: 30 }}
                        value={sheetPdfMarginPreset}
                        onChange={(e) => setSheetPdfMarginPreset(e.target.value as SheetMarginPreset)}
                      >
                        <option value="normal">Normal (1,5 cm)</option>
                        <option value="narrow">Sempit / Narrow (0,6 cm)</option>
                        <option value="wide">Lebar (2,5 cm)</option>
                        <option value="none">Tanpa Margin (0 cm)</option>
                        <option value="custom">Kustom (cm)</option>
                      </select>
                    </div>
                    {sheetPdfMarginPreset === 'custom' && (
                      <>
                        {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
                          <div key={side} style={{ width: 66 }}>
                            <label style={{ display: 'block', fontSize: 10.5, fontWeight: 600, marginBottom: 3 }}>
                              {side === 'top'
                                ? 'Atas (cm)'
                                : side === 'bottom'
                                  ? 'Bawah (cm)'
                                  : side === 'left'
                                    ? 'Kiri (cm)'
                                    : 'Kanan (cm)'}
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={7}
                              step={0.1}
                              style={{ width: '100%', padding: '4px 6px', fontSize: 12, height: 30 }}
                              value={sheetPdfMarginsCm[side]}
                              onChange={(e) =>
                                setSheetPdfMarginsCm((prev) => ({
                                  ...prev,
                                  [side]: Number.parseFloat(e.target.value || '0') || 0,
                                }))
                              }
                            />
                          </div>
                        ))}
                      </>
                    )}
                    <div style={{ width: 150 }}>
                      <label htmlFor="sheetPdfPrintAreaInput" style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Area Cetak (mis. A1:H45)
                      </label>
                      <input
                        id="sheetPdfPrintAreaInput"
                        type="text"
                        placeholder="Semua sel terisi"
                        style={{ width: '100%', padding: '4px 8px', fontSize: 12, height: 30 }}
                        value={sheetPdfPrintArea}
                        onChange={(e) => setSheetPdfPrintArea(e.target.value)}
                      />
                    </div>
                    <div style={{ width: 125 }}>
                      <label htmlFor="sheetPdfGidInput" style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        GID Tab (Opsional)
                      </label>
                      <input
                        id="sheetPdfGidInput"
                        type="text"
                        placeholder={sessionGoogleSheet.gid || '0 (Tab #1)'}
                        style={{ width: '100%', padding: '4px 8px', fontSize: 12, height: 30 }}
                        value={sheetPdfGidOverride}
                        onChange={(e) => setSheetPdfGidOverride(e.target.value.replace(/[^\d]/g, ''))}
                      />
                    </div>
                    <div>
                      <label htmlFor="sheetPdfPageNum" style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 3 }}>
                        Nomor Halaman
                      </label>
                      <select
                        id="sheetPdfPageNum"
                        style={{ padding: '4px 8px', fontSize: 12, height: 30 }}
                        value={sheetPdfPageNum}
                        onChange={(e) => setSheetPdfPageNum(e.target.value as SheetPageNumMode)}
                      >
                        <option value="UNDEFINED">Tanpa Nomor</option>
                        <option value="CENTER">Tengah Bawah</option>
                        <option value="RIGHT">Kanan Bawah</option>
                        <option value="LEFT">Kiri Bawah</option>
                      </select>
                    </div>
                  </div>

                  <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
                    <label className="row" style={{ gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={sheetPdfGridlines}
                        onChange={(e) => setSheetPdfGridlines(e.target.checked)}
                      />
                      <span>Garis Grid</span>
                    </label>
                    <label className="row" style={{ gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={sheetPdfRepeatHeader}
                        onChange={(e) => setSheetPdfRepeatHeader(e.target.checked)}
                      />
                      <span>Ulangi Baris Header Beku</span>
                    </label>
                    <label className="row" style={{ gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={sheetPdfHAlign === 'CENTER'}
                        onChange={(e) => setSheetPdfHAlign(e.target.checked ? 'CENTER' : 'LEFT')}
                      />
                      <span>Tengahkan Horizontal</span>
                    </label>
                    <button
                      type="button"
                      className="btn p"
                      style={{ marginLeft: 'auto', padding: '4px 12px', fontSize: 12, minHeight: 30 }}
                      disabled={isGeneratingSheetPdf}
                      onClick={() => void handleGenerateGoogleSheetPdf()}
                    >
                      {isGeneratingSheetPdf ? 'Merender PDF…' : 'Terapkan Batas & Render PDF'}
                    </button>
                  </div>

                  <div
                    style={{
                      borderTop: '1px solid var(--bd)',
                      paddingTop: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ fontSize: 11.5 }}>
                        <b>Potong Batas Halaman Manual (Page Break Preview ala Excel):</b>{' '}
                        <span className="sub">
                          Klik garis di bawah suatu baris untuk memaksa pindah ke halaman PDF berikutnya.
                        </span>
                      </div>
                      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                        {workbook?.sheetSnapshots && workbook.sheetSnapshots.length > 0 && (
                          <select
                            aria-label="Pilih sheet untuk batas halaman"
                            style={{ padding: '3px 7px', fontSize: 11.5, height: 28 }}
                            value={activeBreakSnapshot?.name ?? ''}
                            onChange={(e) => setPageBreakSheetName(e.target.value)}
                          >
                            {workbook.sheetSnapshots.map((s) => (
                              <option key={s.name} value={s.name}>
                                {s.name} ({s.rowItems?.length ?? s.rows.length} baris)
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '3px 8px', fontSize: 11, minHeight: 28 }}
                          disabled={isLoadingSheetRows}
                          onClick={() => void handleLoadRowsForPageBreaks()}
                        >
                          {isLoadingSheetRows ? 'Memuat…' : workbook ? 'Segarkan Baris' : 'Muat Baris Sheet'}
                        </button>
                        {activeBreakRows.length > 0 && activeBreakSnapshot && (
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '3px 8px', fontSize: 11, minHeight: 28 }}
                            onClick={() =>
                              setSheetBreakRowsMap((prev) => ({
                                ...prev,
                                [activeBreakSnapshot.name]: [],
                              }))
                            }
                          >
                            Reset Batas
                          </button>
                        )}
                      </div>
                    </div>

                    {activePageBreakRanges.length > 0 && (
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11 }}>
                        <span style={{ fontWeight: 600 }}>Pembagian Halaman Cetak:</span>
                        {activePageBreakRanges.map((rng, idx) => (
                          <span key={rng} className="pill" style={{ fontSize: 11 }}>
                            Hal {idx + 1}: {rng}
                          </span>
                        ))}
                      </div>
                    )}

                    {activeBreakSnapshot?.rowItems && activeBreakSnapshot.rowItems.length > 0 && (
                      <div
                        style={{
                          maxHeight: 220,
                          overflowY: 'auto',
                          border: '1px solid var(--bd)',
                          borderRadius: 6,
                          background: 'var(--card)',
                          fontSize: 11.5,
                        }}
                      >
                        {activeBreakSnapshot.rowItems.map((rowItem, idx) => {
                          const hasBreakAfter = activeBreakRows.includes(rowItem.rowNum)
                          const isLast = idx === activeBreakSnapshot.rowItems!.length - 1
                          return (
                            <div key={rowItem.rowNum}>
                              <div
                                className="row"
                                style={{
                                  padding: '4px 8px',
                                  gap: 8,
                                  alignItems: 'center',
                                  borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
                                }}
                              >
                                <span
                                  style={{
                                    minWidth: 36,
                                    fontWeight: 700,
                                    fontSize: 10.5,
                                    color: 'var(--mut)',
                                  }}
                                >
                                  R{rowItem.rowNum}
                                </span>
                                <span
                                  style={{
                                    flex: 1,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                  title={rowItem.text}
                                >
                                  {rowItem.text}
                                </span>
                                {!isLast && (
                                  <button
                                    type="button"
                                    className={`btn${hasBreakAfter ? ' p' : ' o'}`}
                                    style={{ padding: '2px 7px', fontSize: 10.5, minHeight: 'auto' }}
                                    onClick={() => handleToggleRowPageBreak(rowItem.rowNum)}
                                  >
                                    {hasBreakAfter ? 'Hapus Batas' : '+ Batas Halaman'}
                                  </button>
                                )}
                              </div>
                              {hasBreakAfter && !isLast && (
                                <div
                                  role="button"
                                  tabIndex={0}
                                  onClick={() => handleToggleRowPageBreak(rowItem.rowNum)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      handleToggleRowPageBreak(rowItem.rowNum)
                                    }
                                  }}
                                  style={{
                                    borderTop: '2px dashed #2563eb',
                                    background: 'rgba(37, 99, 235, 0.08)',
                                    color: '#1d4ed8',
                                    textAlign: 'center',
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    padding: '2px 6px',
                                    cursor: 'pointer',
                                  }}
                                  title="Klik untuk menghapus batas halaman ini"
                                >
                                  ✂ Batas Halaman (Halaman berikutnya mulai Baris {rowItem.rowNum + 1})
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {sheetPdfError && (
                <div className="alert err" role="alert" style={{ padding: '6px 10px', fontSize: 12 }}>
                  {sheetPdfError}
                </div>
              )}

              {sheetPdfSavedPath && (
                <div
                  style={{
                    fontSize: 12,
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: 'var(--acs)',
                    borderLeft: '3px solid var(--ac)',
                  }}
                >
                  <b>✓ Tersimpan di Object Storage (Arsip Invoice):</b> <code>{sheetPdfSavedPath}</code>
                </div>
              )}

              {sessionSheetPdfUrl && (
                <div
                  className="paper"
                  style={{
                    maxHeight: '58vh',
                    overflowY: 'auto',
                    overscrollBehavior: 'contain',
                    border: '1px solid var(--bd)',
                    borderRadius: 8,
                    background: '#f5f6f8',
                    padding: 12,
                  }}
                >
                  <PdfCanvasPreview pdfUrl={sessionSheetPdfUrl} title="Pratinjau Cetak Sheet Invoice (PDF)" />
                </div>
              )}
              </div>
            </div>
          )}

          {sessionGoogleSheet && (
            <div className="card" style={{ padding: 6, flexShrink: 0 }}>
              <iframe
                title="Google Sheets Editor"
                src={googleSheetCompactMode ? sessionGoogleSheet.minimalEmbedUrl : sessionGoogleSheet.embedUrl}
                referrerPolicy="no-referrer"
                allow="clipboard-read; clipboard-write"
                style={{
                  width: '100%',
                  height: 'calc(100vh - 205px)',
                  minHeight: 580,
                  border: '1px solid var(--bd)',
                  borderRadius: 8,
                  background: '#ffffff',
                }}
              />
            </div>
          )}
        </div>
      ) : activeSubPage !== 'perjanjian' &&
      activeSubPage !== 'pembayaran' &&
      activeSubPage !== 'pho' ? (
        <div className="card pad" style={{ maxWidth: 680 }}>
          <b style={{ fontSize: 15 }}>
            Subhalaman {INVOICE_SUBPAGES.find((s) => s.id === activeSubPage)?.label}
          </b>
          <div className="sub" style={{ marginTop: 6, lineHeight: 1.6 }}>
            Subhalaman ini sudah masuk dalam peta pemetaan Invoice dan siap dibangun berikutnya
            setelah subhalaman <b>Surat Perjanjian</b> selesai diuji bersama template Anda.
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setActiveSubPage('perjanjian')
                setSelectedFolder('')
                setSelectedFileUrl('')
              }}
            >
              Buka Surat Perjanjian
            </button>
          </div>
        </div>
      ) : (
      <div className="cols">
        <div className="card pad">
          <b>
            {activeSubPage === 'perjanjian'
              ? '1. Proyek Acuan, Jenis & Template Surat Perjanjian'
              : activeSubPage === 'pembayaran'
                ? '1. Proyek Acuan, Termin & Template Surat Permohonan Pembayaran'
                : activeSubPage === 'pho'
                  ? '1. Proyek Acuan, Realisasi & Template Surat Permohonan PHO'
                  : '1. Proyek Acuan, Template Invoice & Spreadsheet'}
          </b>

          {projects.length > 0 && (
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="invProject" style={{ marginBottom: 0 }}>Proyek Acuan (SPMK)</label>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => applyProjectAndCompanyDefaults(project, true)}
                >
                  Isi dari Proyek &amp; PT
                </button>
              </div>
              <select
                id="invProject"
                value={selectedProjectIdx}
                onChange={(e) => {
                  const idx = Number(e.target.value)
                  setSelectedProjectIdx(idx)
                  applyProjectAndCompanyDefaults(projects[idx], false)
                }}
              >
                {projects.map((p, idx) => (
                  <option key={p.id ?? p.kode ?? idx} value={idx}>
                    {p.kode} — {p.nama}
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeSubPage === 'perjanjian' && (
            <div
              style={{
                padding: 10,
                border: '1px solid var(--bd)',
                borderRadius: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <label htmlFor="invSewaPreset" style={{ marginBottom: 0 }}>
                Jenis Surat Perjanjian
              </label>
              <select
                id="invSewaPreset"
                value={sewaPreset}
                onChange={(e) =>
                  handleSewaSelectionChange(e.target.value as SewaPresetId, customSewaName)
                }
              >
                {SEWA_PRESETS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {sewaPreset === 'custom' && (
                <input
                  id="invSewaCustom"
                  type="text"
                  placeholder="Ketik jenis surat, mis. Mobil, Alat Ukur, Basecamp..."
                  value={customSewaName}
                  onChange={(e) => handleSewaSelectionChange('custom', e.target.value)}
                />
              )}
              <div className="sub" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Judul otomatis:{' '}
                <b>{sewaMeta.judulSurat || '(isi jenis custom terlebih dahulu)'}</b>
                {' · '}
                Judul foto: <b>{sewaMeta.judulFoto || 'FOTO ...'}</b>
                {' · '}
                Placeholder foto: <code>{`{${sewaMeta.fotoPlaceholderKey}}`}</code>
              </div>
            </div>
          )}

          {activeSubPage === 'pembayaran' && (
            <div
              style={{
                padding: 10,
                border: '1px solid var(--bd)',
                borderRadius: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                <label htmlFor="invTerminPreset" style={{ marginBottom: 0 }}>
                  Persentase Pembayaran (Termin)
                </label>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 8px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={handleSaveBankProfile}
                >
                  Simpan Rekening Default
                </button>
              </div>
              <select
                id="invTerminPreset"
                value={terminPreset}
                onChange={(e) =>
                  handleTerminSelectionChange(e.target.value as TerminPresetId, customTerminPercent)
                }
              >
                {TERMIN_PRESETS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {terminPreset === 'custom' && (
                <input
                  id="invTerminCustom"
                  type="text"
                  placeholder="Ketik persen termin, mis. 25% atau 40"
                  value={customTerminPercent}
                  onChange={(e) => handleTerminSelectionChange('custom', e.target.value)}
                />
              )}
              <div className="sub" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Termin: <b>{values.persen_termin || '100%'}</b>
                {(values.nilai_pembayaran || values.nilai_total_ppn) && (
                  <>
                    {' · Tagihan: '}
                    <b>{values.nilai_pembayaran || values.nilai_total_ppn}</b>
                  </>
                )}
                {values.terbilang_total && (
                  <div style={{ marginTop: 2 }}>
                    Terbilang: <i>{values.terbilang_total}</i>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeSubPage === 'pho' && (
            <div
              style={{
                padding: 10,
                border: '1px solid var(--bd)',
                borderRadius: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <b style={{ fontSize: 12.5 }}>Pengaturan Surat Permohonan PHO</b>
              <div className="grid2" style={{ gap: 6 }}>
                <div>
                  <label htmlFor="invPhoLampiran" style={{ fontSize: 11.5 }}>
                    Lampiran
                  </label>
                  <select
                    id="invPhoLampiran"
                    value={phoLampiranPreset}
                    onChange={(e) =>
                      handlePhoSettingsChange(
                        e.target.value as PhoLampiranPresetId,
                        customPhoLampiran,
                        phoRealisasi
                      )
                    }
                  >
                    {PHO_LAMPIRAN_PRESETS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="invPhoRealisasi" style={{ fontSize: 11.5 }}>
                    Kemajuan Fisik / Realisasi
                  </label>
                  <input
                    id="invPhoRealisasi"
                    type="text"
                    placeholder="100%"
                    value={phoRealisasi}
                    onChange={(e) =>
                      handlePhoSettingsChange(phoLampiranPreset, customPhoLampiran, e.target.value)
                    }
                  />
                </div>
              </div>
              {phoLampiranPreset === 'custom' && (
                <input
                  id="invPhoCustomLampiran"
                  type="text"
                  placeholder="Ketik lampiran, mis. 3 (Tiga) Berkas"
                  value={customPhoLampiran}
                  onChange={(e) =>
                    handlePhoSettingsChange('custom', e.target.value, phoRealisasi)
                  }
                />
              )}
              <div className="sub" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Tujuan: <b>{values.jabatan_tujuan_pho || values.ppk_jabatan || 'Pejabat Pembuat Komitmen'}</b>
                {' · '}
                Lampiran: <b>{values.lampiran || '1 (Satu) Berkas'}</b>
                {' · '}
                Realisasi: <b>{values.persen_realisasi || '100%'}</b>
                {values.tanggal_selesai_pekerjaan && (
                  <>
                    {' · Selesai Proyek: '}
                    <b>{values.tanggal_selesai_pekerjaan}</b>
                  </>
                )}
              </div>
            </div>
          )}

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="invFolder" style={{ marginBottom: 0 }}>Folder Invoice</label>
              {canManage && apiBaseUrl && effectiveSelectedFolder && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={handleRenameInvFolder}
                >
                  Ubah Nama
                </button>
              )}
            </div>
            <select
              id="invFolder"
              value={effectiveSelectedFolder}
              onChange={(e) => {
                setSelectedFolder(e.target.value)
                setSelectedFileUrl('')
              }}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder Invoice)</option>
              ) : (
                <>
                  <option value="">-- Pilih Folder Invoice --</option>
                  {folderNames.map((f) => (
                    <option key={f} value={f}>
                      {f} ({invFolders[f]?.length ?? 0} file)
                    </option>
                  ))}
                </>
              )}
            </select>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="invFile" style={{ marginBottom: 0 }}>File Template Invoice</label>
              {canManage && apiBaseUrl && (
                <div className="row" style={{ gap: 6 }}>
                  {activeFile && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleRenameInvFile}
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
                    disabled={isUploading}
                    style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    {isUploading ? 'Mengunggah…' : 'Unggah'}
                  </button>
                </div>
              )}
            </div>
            <select
              id="invFile"
              value={activeFile?.url ?? ''}
              onChange={(e) => setSelectedFileUrl(e.target.value)}
            >
              <option value="">
                {effectiveSelectedFolder ? '-- Pilih File Template Invoice --' : '-- Pilih Folder Terlebih Dahulu --'}
              </option>
              {fileList.map((f) => (
                <option key={f.url} value={f.url}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 0,
              border: 'none', borderLeft: '3px solid var(--ac)',
              background: 'var(--acs)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                Data Spreadsheet (.xlsx / .csv)
              </span>
              <input
                ref={excelInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                style={{ display: 'none' }}
                onChange={handleImportExcel}
              />
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                onClick={() => excelInputRef.current?.click()}
              >
                {workbook ? 'Ganti File Excel' : '+ Pilih Excel'}
              </button>
            </div>

            {workbook && (
              <>
                <div className="grid2">
                  <div>
                    <label htmlFor="invSheet" style={{ fontSize: 11.5 }}>Sheet</label>
                    <select
                      id="invSheet"
                      value={selectedSheet}
                      onChange={(e) => {
                        const s = e.target.value
                        setSelectedSheet(s)
                        setSelectedRowIdx(0)
                        const agg = workbook.aggregatedBySheet[s] ?? {}
                        const row0 = workbook.rowsBySheet[s]?.[0]?.placeholders ?? {}
                        setValues((prev) => ({ ...prev, ...agg, ...row0 }))
                      }}
                    >
                      {workbook.sheetNames.map((s) => (
                        <option key={s} value={s}>
                          {s} ({workbook.rowsBySheet[s]?.length ?? 0})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="invRow" style={{ fontSize: 11.5 }}>Baris Data</label>
                    <select
                      id="invRow"
                      value={selectedRowIdx}
                      onChange={(e) => {
                        const idx = Number(e.target.value)
                        setSelectedRowIdx(idx)
                        const chosen = activeRows[idx]
                        const agg = workbook.aggregatedBySheet[selectedSheet] ?? {}
                        if (chosen) {
                          setValues((prev) => ({ ...prev, ...agg, ...chosen.placeholders }))
                        }
                      }}
                    >
                      {activeRows.map((r, i) => (
                        <option key={r.rowIndex} value={i}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {activeRows.length > 0 && (
                  <button
                    type="button"
                    className="btn o"
                    onClick={handleBatchGenerateZip}
                    disabled={isBatchGenerating}
                  >
                    {isBatchGenerating
                      ? 'Membuat ZIP...'
                      : `Generate Semua (${activeRows.length} Baris) ke .zip`}
                  </button>
                )}

                {workbook.sheetSnapshots && workbook.sheetSnapshots.length > 0 && (
                  <>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn p"
                        style={{ flex: '1 1 180px' }}
                        disabled={isAiMappingSheet}
                        onClick={() => void handleManualAiMapWorkbook()}
                      >
                        {isAiMappingSheet ? 'AI Memetakan Form…' : 'Petakan Form Ini dengan AI'}
                      </button>
                      {aiMappingReport && (
                        <button
                          type="button"
                          className="btn o"
                          onClick={() => setShowAiMappingDetails((prev) => !prev)}
                        >
                          {showAiMappingDetails
                            ? 'Tutup Detail AI'
                            : `Detail AI (${aiMappingReport.items.length})`}
                        </button>
                      )}
                    </div>
                    {aiMappingReportCard}
                  </>
                )}
              </>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(() => {
              const matchedAutoDateKeys = placeholders.filter((k) => AUTO_DERIVED_DATE_KEYS.has(k))
              const hasDateSurat =
                placeholders.includes('tanggal_surat') ||
                placeholders.includes('tanggal_surat_pho')
              const showMasterDatePicker = matchedAutoDateKeys.length > 0 || hasDateSurat
              const visiblePlaceholders = placeholders.filter((k) => !AUTO_DERIVED_DATE_KEYS.has(k))

  return (
                <>
                  {showMasterDatePicker && (
                    <div
                      style={{
                        padding: 10,
                        border: '1px solid var(--bd)',
                        borderRadius: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <label htmlFor="inv-master-date" style={{ fontSize: 12, fontWeight: 600 }}>
                        Tanggal Dokumen (1 Input → Otomatis ke Semua Format Tanggal)
                      </label>
                      <div className="grid2" style={{ gap: 6 }}>
                        <input
                          id="inv-master-date"
                          type="date"
                          value={normalizeFlexibleDateToYmd(masterDateInput)}
                          onChange={(e) => {
                            const ymd = e.target.value
                            setMasterDateInput(ymd)
                            const split = buildSplitIndonesianDatePlaceholders(ymd)
                            if (Object.keys(split).length > 0) {
                              setValues((prev) => ({ ...prev, ...split }))
                              setIsPreviewDirty(true)
                            }
                          }}
                        />
                        <input
                          type="text"
                          placeholder="atau ketik 27/07/2027"
                          value={masterDateInput}
                          onChange={(e) => {
                            const raw = e.target.value
                            setMasterDateInput(raw)
                            const split = buildSplitIndonesianDatePlaceholders(raw)
                            if (Object.keys(split).length > 0) {
                              setValues((prev) => ({ ...prev, ...split }))
                              setIsPreviewDirty(true)
                            }
                          }}
                        />
                      </div>
                      {matchedAutoDateKeys.length > 0 && values.dd_bulan_yyyy && (
                        <div className="sub" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                          Otomatis terisi ({matchedAutoDateKeys.length} kolom):{' '}
                          <b>{values.hari}</b>, <b>{values.dd_bulan_yyyy}</b>
                          {values.bulan_romawi ? ` · Romawi ${values.bulan_romawi}` : ''}
                        </div>
                      )}
                    </div>
                  )}
                  {visiblePlaceholders.map((key) => {
                    const baseLabel = formatInvoiceFieldLabel(key)
                    const isDynamicPhoto =
                      activeSubPage === 'perjanjian' && isDynamicAssetPhotoKey(key)
                    const dynamicHint =
                      activeSubPage === 'perjanjian'
                        ? getDynamicSewaFieldHint(key, sewaMeta)
                        : {}
                    const label = dynamicHint.label ?? baseLabel
                    const isImg = key.trim().startsWith('%')
                    if (isImg) {
                      const picked = isDynamicPhoto
                        ? (imageValues[key] ?? imageValues[DYNAMIC_SEWA_PHOTO_KEY])
                        : imageValues[key]
  return (
                        <div key={key}>
                          <label htmlFor={`inv-${key}`} style={{ fontSize: 12 }}>
                            {label}
                          </label>
                          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                            <input
                              id={`inv-${key}`}
                              type="file"
                              accept="image/*"
                              onChange={(e) => {
                                const file = e.target.files?.[0]
                                if (file && isDynamicPhoto) {
                                  void (async () => {
                                    await handleImagePlaceholderChange(key, file)
                                    await handleImagePlaceholderChange(DYNAMIC_SEWA_PHOTO_KEY, file)
                                  })()
                                } else {
                                  void handleImagePlaceholderChange(key, file)
                                }
                                e.target.value = ''
                              }}
                            />
                            {picked && (
                              <button
                                type="button"
                                className="btn o"
                                style={{ padding: '4px 8px', fontSize: 11.5, minHeight: 'auto' }}
                                onClick={() => {
                                  setImageValues((prev) => {
                                    const next = { ...prev }
                                    delete next[key]
                                    if (isDynamicPhoto) {
                                      delete next[DYNAMIC_SEWA_PHOTO_KEY]
                                      for (const k of Object.keys(next)) {
                                        if (isDynamicAssetPhotoKey(k)) {
                                          delete next[k]
                                        }
                                      }
                                    }
                                    return next
                                  })
                                  setIsPreviewDirty(true)
                                }}
                              >
                                Hapus
                              </button>
                            )}
                          </div>
                          {isDynamicPhoto && (
                            <div className="sub" style={{ fontSize: 11, marginTop: 3 }}>
                              Placeholder foto otomatis:{' '}
                              <code>{`{${sewaMeta.fotoPlaceholderKey}}`}</code>
                              {key !== sewaMeta.fotoPlaceholderKey && (
                                <>
                                  {' · dipetakan ke '}
                                  <code>{`{${key}}`}</code>
                                </>
                              )}
                            </div>
                          )}
                          {picked && (
                            <div className="sub" style={{ fontSize: 11, marginTop: 3 }}>
                              Terpasang: {picked.name}
                            </div>
                          )}
                        </div>
                      )
                    }
                    const isOtherDateField =
                      /^tanggal_/i.test(key) &&
                      key !== 'tanggal_surat' &&
                      key !== 'tanggal_surat_pho'
  return (
                      <div key={key}>
                        <label htmlFor={`inv-${key}`} style={{ fontSize: 12 }}>
                          {label}
                        </label>
                        {isOtherDateField ? (
                          <div className="row" style={{ gap: 6 }}>
                            <input
                              id={`inv-${key}`}
                              style={{ flex: 1 }}
                              placeholder="mis. 27/07/2027 atau 27 Juli 2027"
                              value={values[key] ?? ''}
                              onChange={(e) => {
                                const raw = e.target.value
                                const split = buildSplitIndonesianDatePlaceholders(raw)
                                handleFieldChange(key, split.dd_bulan_yyyy || raw)
                              }}
                            />
                            <input
                              type="date"
                              aria-label={`Pilih ${label}`}
                              style={{ width: 42, flexShrink: 0, padding: '0 4px' }}
                              onChange={(e) => {
                                const split = buildSplitIndonesianDatePlaceholders(e.target.value)
                                if (split.dd_bulan_yyyy) {
                                  handleFieldChange(key, split.dd_bulan_yyyy)
                                }
                              }}
                            />
                          </div>
                        ) : (
                          <input
                            id={`inv-${key}`}
                            placeholder={dynamicHint.placeholder}
                            value={values[key] ?? ''}
                            onChange={(e) => handleFieldChange(key, e.target.value)}
                          />
                        )}
                      </div>
                    )
                  })}
                </>
              )
            })()}
          </div>

          <div className="row editor-sticky-actions">
            <button
              type="button"
              className="btn"
              onClick={handleDownloadDocx}
              disabled={loadingDocx || !activeFile}
            >
              <IconDownload />
              <span>
                {loadingDocx
                  ? 'Membuat...'
                  : isActiveXlsx
                    ? 'Simpan Excel (.xlsx)'
                    : 'Simpan DOCX (.docx)'}
              </span>
            </button>
            {!isActiveXlsx && (
              <button
                type="button"
                className="btn o icon"
                title="Cetak dokumen"
                aria-label="Cetak dokumen"
                onClick={() => printPreviewDocument({ pdfUrl: pdfPreviewUrl, title: activeFile?.name })}
              >
                <IconPrint />
              </button>
            )}
          </div>
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <b>
              {activeSubPage === 'perjanjian'
                ? '2. Pratinjau Surat Perjanjian'
                : activeSubPage === 'pembayaran'
                  ? '2. Pratinjau Surat Permohonan Pembayaran'
                  : activeSubPage === 'pho'
                    ? '2. Pratinjau Surat Permohonan PHO'
                    : '2. Pratinjau Dokumen Invoice'}
            </b>
            {!isActiveXlsx && (
              <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <PreviewTriggerButton
                  hasTemplate={Boolean(activeFile?.url)}
                  hasRendered={hasRenderedPreview}
                  isDirty={isPreviewDirty}
                  loading={isRenderingPreview}
                  onTrigger={() => void triggerRenderPreview()}
                />
                <PreviewModeToggle />
                <SafeFontsToggle />
                <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
              </div>
            )}
          </div>
          {isActiveXlsx ? (
            <div
              className="card pad"
              style={{
                background: 'var(--acs)',
                borderLeft: '3px solid var(--ac)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <b>Template Workbook Excel (.xlsx) Siap Diisi</b>
              <div className="sub" style={{ lineHeight: 1.6 }}>
                Workbook <b>{activeFile?.fileName}</b> memiliki <b>{placeholders.length}</b>{' '}
                placeholder aktif yang akan diisi langsung di selnya, sementara seluruh rumus
                Excel (<code>SUM</code>, <code>XLOOKUP</code>, <code>terbilang</code>, tanggal),
                border, merge cell, dan logo tetap terjaga 100%.
              </div>
              <div className="row" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={handleDownloadDocx}
                  disabled={loadingDocx}
                >
                  <IconDownload />
                  <span>{loadingDocx ? 'Membuat...' : 'Unduh Workbook Terisi (.xlsx)'}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
          {previewError && (
            <div className="alert err" role="alert" style={{ marginBottom: 8 }}>
              {previewError}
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
                <PdfCanvasPreview pdfUrl={pdfPreviewUrl} title="Pratinjau PDF Invoice" />
              )}
              <div ref={docxRootRef} style={{ display: pdfPreviewUrl ? 'none' : 'block' }} />
            </div>
          </div>
            </>
          )}
        </div>
      </div>
      )}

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
