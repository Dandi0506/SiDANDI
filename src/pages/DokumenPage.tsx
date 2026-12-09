// Halaman Generate Dokumen: 1. Load Dokumen, 2. Input Placeholder, 3. Preview, Print & Download + Snapshot Riwayat.
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import {
  PreviewLoadingOverlay,
  PreviewModeToggle,
  PreviewStatusBadge,
  SafeFontsToggle,
} from '../components/PreviewLoadingState'
import { useSafeFontsPreference } from '../components/safeFontsHook'
import { usePreviewModePreference } from '../components/previewModeHook'
import { fetchServerPdfPreviewBlob } from '../previewPdfServer'
import { IconDownload, IconPrint, IconRefresh } from '../components/ActionIcons'
import { PageHeader } from '../components/ui/PageHeader'
import { archiveGeneratedDocx } from '../archiveClient'
import type { Project } from '../types'
import { templates } from '../templates'
import type { TemplateName } from '../templates'
import type { AuthSession } from '../components/LoginPage'
import type { AiDocumentCommand } from '../App'
import { buildApiHeaders as buildClientApiHeaders } from '../services/httpClient'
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
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { PromptDialog, type PromptDialogState } from '../components/PromptDialog'
import { useToast } from '../components/toastContext'
import {
  makeUniqueZipEntryName,
  parseInvoiceExcelFile,
  type ParsedInvoiceWorkbook,
} from '../invoiceSpreadsheetParser'
import {
  TRIGGER_LABELS,
  type DocumentSnapshotItem,
  type SnapshotTriggerType,
  type TemplateFileItem,
  type TemplateTree,
} from '../features/dokumen/types'
import {
  MAX_DOC_SNAPSHOTS,
  MAX_INITIAL_PREVIEW_PAGES,
  PREVIEW_DEBOUNCE_MS,
  SCROLL_PAGE_THRESHOLD,
  STORAGE_API_KEY,
  buildBundledTree,
  formatSnapshotTimestamp,
  generateSnapshotId,
  getInitialApiBase,
  getInitialCustomValues,
  getInitialDocSnapshots,
  getInitialScopedDrafts,
  getInitialSkkSummary,
  persistSnapshotsSafely,
} from '../features/dokumen/dokumenStorage'
import {
  buildPerSkkIndexedPlaceholders,
  formatPlaceholderLabel,
  isIndexedProjectFieldKey,
  isLongFieldKey,
  isMeaningfulProjectFieldKey,
  resolveAiPlaceholdersToDocumentKeys,
} from '../features/dokumen/dokumenPlaceholders'
import { renderAsync } from 'docx-preview'
import {
  appendFloatingImagesOverlay,
  applyDocxPreviewFontFallback,
  prepareDocxForPreview,
  utf8ToBase64Url,
} from '../features/dokumen/docxPreviewPrep'
import { DocumentSnapshotsPanel } from '../features/dokumen/DocumentSnapshotsPanel'

export type { SnapshotTriggerType, DocumentSnapshotItem }

interface Props {
  active: boolean
  projects?: Project[]
  projectIndex?: number
  onProjectChange?: (index: number) => void
  session?: AuthSession | null
  activeCompanyId?: string
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
  aiCommand?: AiDocumentCommand | null
}

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

function buildApiHeaders(
  baseUrl: string,
  extra?: Record<string, string>,
  token?: string
): Record<string, string> {
  return buildClientApiHeaders({ baseUrl, extra, token })
}

export default function DokumenPage({
  active,
  projects = [],
  projectIndex = 0,
  onProjectChange,
  session,
  activeCompanyId = '',
  onLogActivity,
  aiCommand,
}: Props) {
  const toast = useToast()
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const [promptState, setPromptState] = useState<PromptDialogState | null>(null)
  const [showAllSnapshots, setShowAllSnapshots] = useState(false)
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
  const [totalPdfPages, setTotalPdfPages] = useState<number>(0)
  const [showAllPages, setShowAllPages] = useState<boolean>(false)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewScale, setPreviewScale] = useState(0.45)
  const [previewHeight, setPreviewHeight] = useState<number | 'auto'>('auto')
  const [pdfFrameHeight, setPdfFrameHeight] = useState<number>(620)
  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()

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
      window.queueMicrotask(() => {
        setSelectedSkkSourceFolder(skkMatch ? skkMatch.key : allDocumentFolders[0].key)
      })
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
                `Otomatis terbaca ${cumulative.items.length} SKK dari "${matchedSource.label}" (${cumulative.totalHariEfektif} hari / ${cumulative.totalTahunEfektif} tahun efektif).`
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

    let naturalDocWidth: number
    let naturalDocHeight: number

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
    async (blob: Blob, renderAllPages: boolean, signal?: AbortSignal): Promise<boolean> => {
      const container = pdfCanvasContainerRef.current
      const paperEl = paperRef.current
      if (!container || !paperEl) return false

      const arrayBuf = await blob.arrayBuffer()
      if (signal?.aborted) return false
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuf })

      try {
        const pdfDoc = await loadingTask.promise
        if (signal?.aborted) return false
        setTotalPdfPages(pdfDoc.numPages)

        const pagesToRender = renderAllPages
          ? pdfDoc.numPages
          : Math.min(pdfDoc.numPages, MAX_INITIAL_PREVIEW_PAGES)

        const targetWidth = Math.max(240, (paperEl.clientWidth || 360) - 12)
        const nativeDpr = window.devicePixelRatio || 1
        const highResDpr = Math.min(Math.max(nativeDpr, 1.5), 2)

        for (let pageNum = 1; pageNum <= pagesToRender; pageNum++) {
          if (signal?.aborted) return false
          const page = await pdfDoc.getPage(pageNum)
          if (signal?.aborted) return false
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
            canvas,
            canvasContext: ctx,
            viewport: renderViewport,
          }).promise
          if (signal?.aborted) return false

          if (pageNum === 1) {
            container.replaceChildren(canvas)
          } else {
            container.appendChild(canvas)
          }
        }

        return true
      } finally {
        await loadingTask.destroy().catch(() => {})
      }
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

  const loadTemplatesRef = useRef(loadTemplatesFromServer)
  useEffect(() => {
    loadTemplatesRef.current = loadTemplatesFromServer
  })
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void loadTemplatesRef.current()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [active, apiBaseUrl, authToken, activeCompanyId])

  useEffect(() => {
    const expected = Math.min(docSnapshots.length, MAX_DOC_SNAPSHOTS)
    const persisted = persistSnapshotsSafely(docSnapshots)
    if (persisted < expected) {
      window.queueMicrotask(() => {
        setSnapshotNotice(
          `Penyimpanan browser penuh: hanya ${persisted} dari ${expected} snapshot terbaru yang tersimpan permanen. Pertimbangkan membersihkan riwayat.`
        )
      })
    }
  }, [docSnapshots])

  useEffect(() => {
    window.queueMicrotask(() => {
      setShowAllPages(false)
      setTotalPdfPages(0)
    })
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

    const nowLabel = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    setHasUnsavedChanges(false)
    setLastSavedTime(nowLabel)
    toast.success('Perubahan draf disimpan untuk sesi kerja aktif.')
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
      toast.error(err instanceof Error ? err.message : 'Gagal membaca file Excel.')
    } finally {
      e.target.value = ''
    }
  }

  async function handleBatchGenerateInvoiceRowsZip() {
    if (!activeFile?.url || activeInvoiceRows.length === 0) return
    try {
      setIsBatchGeneratingRows(true)
      const renderedItems: Array<{ filename: string; blob: Blob }> = []
      const usedNames = new Set<string>()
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
          filename: makeUniqueZipEntryName(`${activeFile.name} - ${safeName}.docx`, usedNames),
          blob,
        })
      }

      const zipBlob = await createZipFromBlobs(renderedItems)
      downloadBlob(
        zipBlob,
        `${activeFile.name} - ${selectedInvoiceSheet} (${activeInvoiceRows.length} file).zip`
      )
      captureDocumentSnapshot('batch-excel')
      toast.success(`Berhasil mengekspor ${activeInvoiceRows.length} dokumen ke ZIP.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat paket ZIP dari Excel.')
    } finally {
      setIsBatchGeneratingRows(false)
    }
  }

  async function handleExtractSkkFromActiveFolder() {
    if (!isReferensiSelected || isExtractingSkk) return
    if (activeSkkSourceFiles.length === 0) {
      toast.warning('Folder sumber SKK yang dipilih masih kosong.')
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
        toast.warning('Tidak ada data SKK yang berhasil dibaca dari folder sumber tersebut.')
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
        `Terbaca ${cumulative.items.length} SKK (${cumulative.totalHariEfektif} hari / ${cumulative.totalTahunEfektif} tahun efektif) & tersimpan.`
      )

      if (errors.length > 0) {
        toast.warning(
          `Selesai membaca ${items.length} file SKK, namun ${errors.length} file gagal diproses.`
        )
      } else {
        toast.success(`Berhasil mengekstrak ${cumulative.items.length} data SKK.`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Terjadi kesalahan saat membaca folder SKK.')
    } finally {
      setIsExtractingSkk(false)
    }
  }

  async function handleBuatReferensi() {
    if (!isReferensiSelected || isBuildingReferensi) return
    if (!skkSummary && activeProjectCount === 0) {
      toast.warning('Klik "Ambil Data SKK" terlebih dahulu untuk mengekstrak data SKK.')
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
        void archiveGeneratedDocx({
          title: activeFile.name,
          docType: selectedJenis || 'Umum',
          fileName: `${activeFile.name}.docx`,
          blob,
          authToken: session?.token,
          apiBaseUrl,
        }).catch(() => {})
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
      const statusText = `Referensi diterapkan ke "${activeFile?.name || 'Referensi'}" (${activeProjectCount} proyek terisi)${
        downloaded ? ' dan file .docx diunduh.' : '.'
      }`
      setReferensiStatusMsg(statusText)
      toast.success(statusText)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat dokumen referensi.')
    } finally {
      setIsBuildingReferensi(false)
    }
  }

  async function handleCreateFolder() {
    if (!canManage) {
      toast.error('Akses ditolak: hanya Administrator atau Pengembang yang dapat membuat folder baru.')
      return
    }
    if (!apiBaseUrl) {
      toast.error('Koneksi server belum tersedia. Muat ulang halaman lalu coba lagi.')
      return
    }

    const targetJenis = (newJenisInput.trim() || selectedJenis || 'Umum').trim()
    const targetFolder = newFolderInput.trim()

    if (!targetJenis || !targetFolder) {
      toast.warning('Masukkan nama jenis dokumen dan nama folder baru.')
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
      toast.success(`Folder "${result.folder || targetFolder}" berhasil dibuat.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat folder.')
    } finally {
      setCreatingFolder(false)
    }
  }

  function handleRenameActiveFolder() {
    if (!canManage) {
      toast.error('Akses ditolak: hanya Administrator atau Pengembang yang dapat mengganti nama folder.')
      return
    }
    if (!apiBaseUrl || !selectedFolder) return
    const targetJenis = isReferensiSelected
      ? referensiTreeKey || 'Referensi'
      : resolvedJenisKey || selectedJenis
    if (!targetJenis) return
    const oldFolder = selectedFolder
    setPromptState({
      title: 'Ubah Nama Folder Template',
      label: 'Nama folder baru',
      defaultValue: oldFolder,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama folder tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === oldFolder) return
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
          method: 'POST',
          headers: buildApiHeaders(apiBaseUrl, { 'Content-Type': 'application/json' }, authToken),
          body: JSON.stringify({ jenis: targetJenis, oldFolder, newFolder: nextName }),
        })
        const result = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(result?.error || `HTTP ${res.status}`)
        if (result?.tree) setTemplateTree(normalizeServerTree(result.tree, apiBaseUrl))
        const resolvedName = result?.newFolder || nextName
        setSelectedFolder(resolvedName)
        clearTemplateCache()
        onLogActivity?.({
          category: 'dokumen',
          action: `Ubah Nama Folder (${targetJenis})`,
          detail: `${oldFolder} -> ${resolvedName}`,
        })
        toast.success(`Folder berhasil diubah menjadi "${resolvedName}".`)
      },
    })
  }

  function handleRenameActiveFile() {
    if (!canManage) {
      toast.error('Akses ditolak: hanya Administrator atau Pengembang yang dapat mengganti nama file template.')
      return
    }
    if (!apiBaseUrl || !selectedFolder || !activeFile) return
    const targetJenis = isReferensiSelected
      ? referensiTreeKey || 'Referensi'
      : resolvedJenisKey || selectedJenis
    if (!targetJenis) return
    const currentFolder = selectedFolder
    const oldFileName = activeFile.fileName
    const currentBase = oldFileName.replace(/\.docx$/i, '')
    setPromptState({
      title: 'Ubah Nama File Template',
      label: 'Nama file baru (tanpa atau dengan .docx)',
      defaultValue: currentBase,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama file tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === currentBase || nextName === oldFileName) return
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
          method: 'POST',
          headers: buildApiHeaders(apiBaseUrl, { 'Content-Type': 'application/json' }, authToken),
          body: JSON.stringify({
            jenis: targetJenis,
            folder: currentFolder,
            oldFileName,
            newFileName: nextName,
          }),
        })
        const result = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(result?.error || `HTTP ${res.status}`)
        if (result?.tree) setTemplateTree(normalizeServerTree(result.tree, apiBaseUrl))
        clearTemplateCache()
        const resolvedFile = result?.newFileName || nextName
        onLogActivity?.({
          category: 'dokumen',
          action: `Ubah Nama File (${targetJenis})`,
          detail: `${currentFolder}/${oldFileName} -> ${resolvedFile}`,
        })
        toast.success(`Nama file berhasil diubah menjadi "${resolvedFile}".`)
      },
    })
  }

  async function handleCreateReferensiFolder(e?: FormEvent) {
    e?.preventDefault()
    if (!canManage) {
      toast.error('Akses ditolak: hanya Administrator atau Pengembang yang dapat membuat folder baru.')
      return
    }
    if (!apiBaseUrl) {
      toast.error('Koneksi server belum tersedia. Muat ulang halaman lalu coba lagi.')
      return
    }

    const targetFolder = newReferensiFolderInput.trim()
    if (!targetFolder) {
      toast.warning('Masukkan nama folder template Referensi baru.')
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
      toast.success(`Folder template Referensi "${result.folder || targetFolder}" berhasil dibuat.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat folder template Referensi.')
    } finally {
      setCreatingReferensiFolder(false)
    }
  }

  function handleTriggerImportDocx() {
    if (isReferensiSelected && folderOptions.length === 0) {
      setShowNewReferensiFolderForm(true)
      toast.warning('Buat folder template Referensi terlebih dahulu sebelum mengunggah file .docx.')
      return
    }
    if (!isReferensiSelected && folderOptions.length === 0) {
      setNewJenisInput(selectedJenis)
      setShowNewFolderForm(true)
      toast.warning(
        `Buat folder untuk jenis dokumen "${selectedJenis}" terlebih dahulu sebelum mengunggah file .docx.`
      )
      return
    }
    fileUploadInputRef.current?.click()
  }

  async function handleImportFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return

    if (!canManage) {
      toast.error('Akses ditolak: hanya Administrator atau Pengembang yang dapat mengunggah template.')
      e.target.value = ''
      return
    }
    if (!apiBaseUrl) {
      toast.error('Koneksi server belum tersedia. Muat ulang halaman lalu coba lagi.')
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
      let uploadedCount = 0

      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) {
          toast.warning(`File "${file.name}" dilewati karena bukan format .docx.`)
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
        uploadedCount += 1
      }

      // Template bernama sama bisa saja diganti: buang cache agar versi terbaru yang dipakai
      invalidateTemplateCache()
      if (latestTree) setTemplateTree(latestTree)
      if (lastUploadedUrl) setSelectedFileUrl(lastUploadedUrl)
      if (uploadedCount > 0) {
        toast.success(`${uploadedCount} template .docx berhasil diunggah ke "${targetFolder}".`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunggah file template.')
    } finally {
      setUploadingFiles(false)
      e.target.value = ''
    }
  }

  const fileListKey = useMemo(() => fileList.map((f) => f.url).join('|'), [fileList])

  useEffect(() => {
    if (!active) return
    if (fileList.length === 0) {
      window.queueMicrotask(() => {
        setFolderPlaceholders([])
        setPlaceholderUsage({})
        setFilePlaceholdersByDoc({})
      })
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

  const activePdfUrlRef = useRef<string | null>(null)
  const activePdfBlobRef = useRef<Blob | null>(null)
  const showAllPagesRef = useRef(showAllPages)
  useEffect(() => {
    showAllPagesRef.current = showAllPages
  }, [showAllPages])
  useEffect(() => {
    return () => {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
      activePdfBlobRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!active) return
    if (!activeFile?.url) {
      activePdfBlobRef.current = null
      window.queueMicrotask(() => {
        setPreviewMode('text')
      })
      return
    }

    let cancelled = false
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

        const docxBlob = await renderDocx(activeFile.url, data, activeProjectCount, { safeFonts })
        if (cancelled) return

        if (previewEngineMode === 'pdf' && apiBaseUrl) {
          try {
            const pdfBlob = await fetchServerPdfPreviewBlob(
              apiBaseUrl,
              docxBlob,
              authToken,
              abortController.signal
            )

            if (pdfBlob) {
              if (cancelled) return

              activePdfBlobRef.current = pdfBlob
              const nextUrl = URL.createObjectURL(pdfBlob)
              if (activePdfUrlRef.current) {
                URL.revokeObjectURL(activePdfUrlRef.current)
              }
              activePdfUrlRef.current = nextUrl
              setPdfUrl(nextUrl)
              setApiConnected(true)

              const renderedCleanCanvas = await renderPdfToCleanCanvas(
                pdfBlob,
                showAllPagesRef.current,
                abortController.signal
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

        activePdfBlobRef.current = null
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

        appendFloatingImagesOverlay(tempContainer, floatingImages)
        applyDocxPreviewFontFallback(tempContainer)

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
    }, previewEngineMode === 'instant' ? Math.min(PREVIEW_DEBOUNCE_MS, 260) : PREVIEW_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
      abortController.abort()
    }
  }, [
    active,
    activeFile?.url,
    project,
    tanggalPanjang,
    effectiveCustomValues,
    activeProjectCount,
    apiBaseUrl,
    authToken,
    safeFonts,
    previewEngineMode,
    recalculateDocxLayout,
    templateVersion,
    renderPdfToCleanCanvas,
  ])

  useEffect(() => {
    if (previewMode !== 'pdf-canvas') return
    const pdfBlob = activePdfBlobRef.current
    if (!pdfBlob) return
    const abortController = new AbortController()
    void renderPdfToCleanCanvas(pdfBlob, showAllPages, abortController.signal).catch(() => {})
    return () => abortController.abort()
  }, [showAllPages, previewMode, renderPdfToCleanCanvas])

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
    if (targetKeys.length > 0) {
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
    }
    setSkkSummary(null)
    setSkkErrors([])
    setReferensiStatusMsg('')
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
      void archiveGeneratedDocx({
        title: activeFile.name,
        docType: selectedJenis || 'Umum',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => {})
      captureDocumentSnapshot('docx')
      toast.success(`Dokumen "${activeFile.name}.docx" berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat file Word.')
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
      const usedNames = new Set<string>()

      for (const file of fileList) {
        const blob = await renderDocx(file.url, data, activeProjectCount)
        renderedItems.push({
          filename: makeUniqueZipEntryName(`${file.name}.docx`, usedNames),
          blob,
        })
      }

      const zipBlob = await createZipFromBlobs(renderedItems)
      const safeFolder = selectedFolder.replace(/[/\\?%*:|"<>]/g, '-')
      downloadBlob(zipBlob, `${selectedJenis} - ${safeFolder} (${fileList.length} dokumen).zip`)
      captureDocumentSnapshot('zip')
      toast.success(`Paket ZIP (${fileList.length} dokumen) berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat arsip ZIP folder.')
    } finally {
      setLoadingBatchZip(false)
    }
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
      <div key={key} className="dok-field-row">
        <label htmlFor={inputId} className="dok-field-label">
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
          <code className="dok-field-code">{`{${key}}`}</code>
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

      <PageHeader
        title="Buat Dokumen"
        subtitle="Pilih template, lengkapi kolom isian, lalu pratinjau, cetak, atau unduh dokumen."
        actions={
          session ? (
            <div className="row noprint" style={{ gap: 8, alignItems: 'center' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  fontWeight: 500,
                  color: 'var(--mut)',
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
          ) : undefined
        }
      />

      <div className="dok-three-grid">
        <div className="card pad dok-sync-card" style={{ gap: 14 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <b>1. Load Dokumen</b>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {import.meta.env.DEV && canManage && (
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
                    title="Atur URL Server (Dev)"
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
                  className="btn o icon"
                  onClick={() => loadTemplatesFromServer()}
                  disabled={isScanningFolders}
                  title="Muat ulang daftar folder & file"
                  aria-label="Muat ulang daftar folder & file"
                >
                  <IconRefresh />
                </button>
              </div>
            </div>

            {import.meta.env.DEV && canManage && showApiConfig && (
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
                  borderRadius: 0,
                  border: 'none', borderLeft: '3px solid var(--ac)',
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
              <label htmlFor="dJenis">Jenis Dokumen</label>
              {(() => {
                const nonRefJenisOptions = jenisOptions.filter((j) => j.toLowerCase() !== 'referensi')
                const matchedNonRefJenis = nonRefJenisOptions.find(
                  (j) => j.toLowerCase() === selectedJenis.toLowerCase()
                )
                const currentValue = isReferensiSelected
                  ? '__REFERENSI__'
                  : (matchedNonRefJenis ?? selectedJenis)
                return (
                  <select
                    id="dJenis"
                    aria-label="Jenis Dokumen"
                    value={currentValue}
                    onChange={(e) => {
                      if (e.target.value === '__REFERENSI__') {
                        handleSelectReferensiJenis()
                      } else {
                        handleSelectJenis(e.target.value)
                      }
                    }}
                  >
                    {!isReferensiSelected && selectedJenis && !matchedNonRefJenis && (
                      <option value={selectedJenis}>{selectedJenis} (0 folder)</option>
                    )}
                    {nonRefJenisOptions.map((jenis) => {
                      const matchedKey =
                        Object.keys(templateTree).find(
                          (k) => k.toLowerCase() === jenis.toLowerCase()
                        ) ?? jenis
                      const folderCount = Object.keys(templateTree[matchedKey] ?? {}).length
                      return (
                        <option key={jenis} value={jenis}>
                          {jenis} ({folderCount} folder)
                        </option>
                      )
                    })}
                    <option value="__REFERENSI__">
                      Referensi ({referensiFolderCount} folder)
                    </option>
                  </select>
                )
              })()}
            </div>

            <div>
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}
              >
                <label htmlFor="dFolder" style={{ marginBottom: 0 }}>
                  {isReferensiSelected ? 'Folder Template Referensi' : 'Folder Dokumen'}
                </label>

                <div className="row" style={{ gap: 6 }}>
                  {canManage && apiBaseUrl && selectedFolder && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                      onClick={() => void handleRenameActiveFolder()}
                    >
                      Ubah Nama
                    </button>
                  )}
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
              </div>

              {isReferensiSelected && canManage && showNewReferensiFolderForm && (
                <form
                  onSubmit={handleCreateReferensiFolder}
                  style={{
                    padding: 10,
                    marginBottom: 8,
                    borderRadius: 0,
                    border: 'none', borderLeft: '3px solid var(--ac)',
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
                  <div className="row" style={{ gap: 6 }}>
                    {apiBaseUrl && activeFile && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => void handleRenameActiveFile()}
                      >
                        Ubah Nama
                      </button>
                    )}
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
                      {uploadingFiles ? 'Mengimpor...' : 'Impor'}
                    </button>
                  </div>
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

              <div className="dok-file-list">
                {filteredFileList.length === 0 ? (
                  <div className="dok-empty-note">
                    {fileList.length === 0 ? (
                      <>
                        {isReferensiSelected ? (
                          folderOptions.length === 0 ? (
                            <>
                              Belum ada folder template <b>Referensi</b>.
                              {canManage && (
                                <>
                                  {' '}
                                  Klik <b>+ Buat Folder</b> lalu <b>Impor</b> untuk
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
                                  Klik <b>Impor</b> untuk menambahkan template dokumen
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
                                Klik <b>+ Folder</b> lalu <b>Impor</b> untuk menambahkan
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
                                Klik <b>Impor</b> untuk menambahkan template.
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
                        className={`dok-file-item ${isSelected ? 'on' : ''}`}
                        onClick={() => setSelectedFileUrl(file.url)}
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
                        <span className="dok-file-meta">
                          {isSelected ? '● Aktif' : '.docx'}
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
                  <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
                    ● Perubahan belum disimpan
                  </span>
                ) : lastSavedTime ? (
                  <span style={{ color: 'var(--ok)', fontWeight: 600 }}>
                    ✓ Tersimpan ({lastSavedTime})
                  </span>
                ) : (
                  <span>Tersimpan otomatis di sesi aktif</span>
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
                  borderRadius: 4,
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
                  borderRadius: 0,
                  border: 'none', borderLeft: '3px solid var(--ac)',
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
                  borderRadius: 0,
                  border: 'none', borderBottom: '1px solid var(--bd)',
                  background: 'transparent',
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
                  borderRadius: 0,
                  border: 'none', borderBottom: '1px solid var(--bd)',
                  background: 'transparent',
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
                    className={`dok-callout ${skkSummary.memenuhiMinimal4Tahun ? 'ok' : 'warn'}`}
                    style={{ fontSize: 11.5 }}
                  >
                    <div>
                      Terisi <b>{populatedProjectIndices.length} proyek</b> dari{' '}
                      <b>{skkSummary.items.length} dokumen</b> (rentang{' '}
                      <b>{skkSummary.rentangTahun}</b>) · Masa kerja efektif:{' '}
                      <b>
                        {skkSummary.totalHariEfektif} hari ({skkSummary.totalTahunEfektif} tahun)
                      </b>{' '}
                      (min. {skkSummary.minHari ?? 1460} hari / 4 tahun; jumlah mentah{' '}
                      {skkSummary.totalHari} hari / {skkSummary.totalTahun} tahun, periode yang
                      tumpang tindih tidak dihitung ganda) —{' '}
                      <b>
                        {skkSummary.memenuhiMinimal4Tahun
                          ? 'Memenuhi'
                          : `Kurang ${skkSummary.kekuranganHari ?? Math.max(0, (skkSummary.minHari ?? 1460) - skkSummary.totalHariEfektif)} hari (${skkSummary.kekuranganTahun} tahun)`}
                      </b>
                    </div>
                    {droppedEmptyOrExcessSkkCount > 0 && (
                      <div style={{ marginTop: 3, color: 'var(--warn)' }}>
                        {droppedEmptyOrExcessSkkCount} data SKK kosong/berlebih disaring agar tidak
                        menghasilkan baris kosong.
                      </div>
                    )}
                    {skkErrors.length > 0 && (
                      <div style={{ marginTop: 3, color: 'var(--err)' }}>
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
                        border: 'none', borderBottom: '1px solid var(--bd)',
                        borderRadius: 0,
                        overflow: 'hidden',
                        background: 'transparent',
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
                  3. Pratinjau, Cetak &amp; Unduh
                </div>
                <div className="row" style={{ gap: 6, marginTop: 4 }}>
                  {activeFile && (
                    <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>{activeFile.name}</span>
                  )}
                  <PreviewStatusBadge
                    loading={isRenderingPreview}
                    hasPdf={previewMode === 'pdf-canvas' || previewMode === 'pdf-iframe'}
                    extraText={
                      totalPdfPages > 0
                        ? `${showAllPages ? totalPdfPages : Math.min(totalPdfPages, MAX_INITIAL_PREVIEW_PAGES)}/${totalPdfPages} halaman`
                        : previewMode === 'text'
                          ? 'Pratinjau Teks'
                          : undefined
                    }
                  />
                </div>
              </div>

              <div className="row" style={{ gap: 6, alignItems: 'center', flexShrink: 0, flexWrap: 'wrap' }}>
                <PreviewModeToggle />
                <SafeFontsToggle />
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
              <PreviewLoadingOverlay
                visible={isRenderingPreview}
                hasContent={previewMode === 'pdf-canvas' || previewMode === 'pdf-iframe' || previewMode === 'docx-html'}
              />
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
              onClick={handleDownloadDocx}
              disabled={loadingDocx || !activeFile}
            >
              <IconDownload size={14} />
              <span>{loadingDocx ? '...' : 'Simpan DOCX (.docx)'}</span>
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
              className="btn o icon"
              title="Cetak dokumen"
              aria-label="Cetak dokumen"
              onClick={handlePrint}
              disabled={!activeFile}
            >
              <IconPrint />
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

      <DocumentSnapshotsPanel
        snapshots={docSnapshots}
        snapshotNotice={snapshotNotice}
        showAllSnapshots={showAllSnapshots}
        onDismissNotice={() => setSnapshotNotice('')}
        onRequestClearAll={() =>
          setConfirmState({
            title: 'Bersihkan Riwayat Snapshot?',
            description: 'Seluruh riwayat snapshot dokumen pada browser ini akan dihapus.',
            confirmLabel: 'Ya, Bersihkan',
            tone: 'danger',
            onConfirm: () => {
              setDocSnapshots([])
              setSnapshotNotice('')
              toast.info('Riwayat snapshot dibersihkan.')
            },
          })
        }
        onRestoreSnapshot={handleRestoreSnapshot}
        onDeleteSnapshot={handleDeleteSnapshot}
        onToggleShowAll={() => setShowAllSnapshots((v) => !v)}
      />
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
      <PromptDialog state={promptState} onClose={() => setPromptState(null)} />
    </section>
  )
}