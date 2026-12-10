// Halaman Mandiri Khusus Dokumen CV Tenaga Ahli (#dokumen-cv).
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { ChangeEvent } from 'react'
import PizZip from 'pizzip'
import { renderDocxHtmlFallback } from '../features/dokumen/docxPreviewPrep'
import type { Employee, Project } from '../types'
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
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import {
  createMasterJabatan,
  deleteMasterJabatan,
  fetchMasterJabatan,
  purgeLegacyLocalDataStorage,
  updateMasterJabatan,
  type MasterJabatanItem,
} from '../masterJabatanClient'
import { archiveGeneratedDocx } from '../archiveClient'
import {
  loadExtendedEmployeesFromStorage,
  mergeEmployeeIntoValues,
  type ExtendedEmployee,
} from '../cvEmployeeMapper'

import { PromptDialog, type PromptDialogState } from '../components/PromptDialog'
import { useToast } from '../components/toastContext'
import { printPreviewDocument } from '../printPreview'
import { makeUniqueZipEntryName } from '../invoiceSpreadsheetParser'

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

import {
  CV_GENERATED_EVENT_NAME,
  STORAGE_CV_GENERATED_KEY,
  loadGeneratedCvArtifactsFromStorage,
  type GeneratedCvArtifact,
} from '../cvArtifactStorage'
import { normalizeCleanText } from '../utils'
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
import { IconDownload, IconPrint } from '../components/ActionIcons'
import {
  applyJabatanToValues,
  buildDefaultCvOutputFileName,
  generateCvLocalResultId,
  loadCvLocalResults,
  saveCvLocalResults,
  type CvLocalResultItem,
} from '../features/cv/cvBatchStorage'
import { autoTemplatizeCvDocx } from '../features/cv/cvAutoTemplatize'
import { CvResultsSubpage } from '../features/cv/CvResultsSubpage'

interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

type FolderMap = Record<string, TemplateFileItem[]>

const DB_SYNC_DEBOUNCE_MS = 800
const PROCESS_TIMEOUT_MS = 95000
const MAX_STORED_GENERATED_ITEMS = 20
const MAX_STORED_DOCX_BYTES = 1_800_000

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Gagal mengonversi dokumen ke data URL.'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Gagal membaca blob dokumen.'))
    reader.readAsDataURL(blob)
  })
}

async function saveGeneratedCvArtifact(
  folder: string,
  baseName: string,
  blob: Blob
): Promise<void> {
  if (blob.size > MAX_STORED_DOCX_BYTES) return
  try {
    const dataUrl = await blobToDataUrl(blob)
    const cleanFolder = normalizeCleanText(folder) || 'Umum'
    const cleanName = normalizeCleanText(baseName) || 'Dokumen CV'
    const fileName = cleanName.toLowerCase().endsWith('.docx')
      ? cleanName
      : `${cleanName}.docx`

    const nextItem: GeneratedCvArtifact = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: fileName.replace(/\.docx$/i, ''),
      fileName,
      folder: cleanFolder,
      createdAt: new Date().toISOString(),
      dataUrl,
    }

    const existing = loadGeneratedCvArtifactsFromStorage().filter(
      (it) => !(it.folder === cleanFolder && it.fileName === fileName)
    )
    const updated = [nextItem, ...existing].slice(0, MAX_STORED_GENERATED_ITEMS)
    localStorage.setItem(STORAGE_CV_GENERATED_KEY, JSON.stringify(updated))
    window.dispatchEvent(new CustomEvent(CV_GENERATED_EVENT_NAME, { detail: updated }))
  } catch {
    // Abaikan jika kuota penyimpanan penuh atau tidak tersedia
  }
}

function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'ProcessTimeoutError'
  return err
}

function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs = PROCESS_TIMEOUT_MS,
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

function sanitizeValuesRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && (typeof v === 'string' || typeof v === 'number')) {
      map[k] = String(v)
    }
  }
  return map
}

function buildInitialCvFolders(): FolderMap {
  return {}
}

export default function CvPage({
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
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [hasRenderedPreview, setHasRenderedPreview] = useState(false)
  const [isPreviewDirty, setIsPreviewDirty] = useState(false)
  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()
  const [previewErrorMsg, setPreviewErrorMsg] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [dbSyncState, setDbSyncState] = useState<'idle' | 'syncing' | 'synced' | 'offline'>('idle')

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>(() =>
    loadExtendedEmployeesFromStorage()
  )
  const [dbEmployees, setDbEmployees] = useState<ExtendedEmployee[]>([])

  const [cvFolders, setCvFolders] = useState<FolderMap>(() => buildInitialCvFolders())
  const folderNames = useMemo(() => Object.keys(cvFolders), [cvFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>('')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>({})

  const [masterJabatanItems, setMasterJabatanItems] = useState<MasterJabatanItem[]>([])
  const [selectedCvJabatan, setSelectedCvJabatan] = useState<string>('')
  const [showJabatanCrud, setShowJabatanCrud] = useState(false)
  const [jabatanDraft, setJabatanDraft] = useState('')
  const [editingJabatanId, setEditingJabatanId] = useState<number | null>(null)

  // Sub-halaman CV ('buat' | 'hasil') & mode pembuatan ('satuan' | 'batch')
  const [cvSubPage, setCvSubPage] = useState<'buat' | 'hasil'>('buat')
  const [cvCreateMode, setCvCreateMode] = useState<'satuan' | 'batch'>('satuan')
  const [localResults, setLocalResults] = useState<CvLocalResultItem[]>(() =>
    loadCvLocalResults(activeCompanyId)
  )
  const [batchRowOverrides, setBatchRowOverrides] = useState<
    Record<string, { included?: boolean; jabatan?: string; employeeId?: string }>
  >({})
  const [creatingBatch, setCreatingBatch] = useState(false)

  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingZip, setLoadingZip] = useState(false)
  const [importingArchive, setImportingArchive] = useState(false)
  const [importingFolder, setImportingFolder] = useState(false)
  const [uploadingDocx, setUploadingDocx] = useState(false)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const archiveInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const previewSeqRef = useRef(0)
  const placeholderSeqRef = useRef(0)
  const actionSeqRef = useRef(0)
  const hasHydratedDbValuesRef = useRef(false)

  const isActionBusy =
    loadingDocx || loadingZip || importingArchive || importingFolder || uploadingDocx || creatingBatch
  const isInputFrozen = isActionBusy

  useEffect(() => {
    setLocalResults(loadCvLocalResults(activeCompanyId))
  }, [activeCompanyId])

  const persistLocalResults = useCallback(
    (updater: (prev: CvLocalResultItem[]) => CvLocalResultItem[]) => {
      setLocalResults((prev) => {
        const next = updater(prev)
        saveCvLocalResults(next, activeCompanyId)
        return next
      })
    },
    [activeCompanyId]
  )

  const draftLocalCount = useMemo(
    () => localResults.filter((it) => it.status !== 'tersimpan').length,
    [localResults]
  )

  const project = projects[projectIndex] ?? projects[0]
  const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

  const quickFillEmployees = useMemo<Employee[]>(() => {
    const mapById = new Map<string, Employee>()
    for (const dbEmp of dbEmployees) {
      mapById.set(String(dbEmp.id), dbEmp)
    }
    for (const ext of extendedList) {
      if (!mapById.has(String(ext.id))) {
        mapById.set(String(ext.id), ext)
      }
    }
    for (const emp of employees) {
      if (!mapById.has(String(emp.id))) {
        mapById.set(String(emp.id), emp)
      }
    }
    return Array.from(mapById.values())
  }, [dbEmployees, employees, extendedList])

  const extendedById = useMemo(() => {
    const m = new Map<string, ExtendedEmployee>()
    for (const ext of extendedList) {
      m.set(String(ext.id), ext)
    }
    for (const dbEmp of dbEmployees) {
      m.set(String(dbEmp.id), dbEmp)
    }
    return m
  }, [dbEmployees, extendedList])

  useEffect(() => {
    return () => {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const syncAll = () => {
      setApiBaseUrl(resolvePreviewServerBase())
      setExtendedList(loadExtendedEmployeesFromStorage())
    }
    syncAll()
    window.addEventListener('focus', syncAll)
    window.addEventListener('storage', syncAll)
    return () => {
      window.removeEventListener('focus', syncAll)
      window.removeEventListener('storage', syncAll)
    }
  }, [active])

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const controller = new AbortController()
    const headers: Record<string, string> = {
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
    }

    async function hydrateFromDatabase() {
      try {
        const [empRes, cvRes] = await Promise.all([
          fetch(`${apiBaseUrl}/api/employees`, { signal: controller.signal, headers }).catch(
            () => null
          ),
          fetch(`${apiBaseUrl}/api/cv-values`, { signal: controller.signal, headers }).catch(
            () => null
          ),
        ])

        if (empRes?.ok) {
          const empPayload = await empRes.json().catch(() => null)
          const rows = Array.isArray(empPayload)
            ? empPayload
            : Array.isArray(empPayload?.employees)
              ? empPayload.employees
              : []
          if (rows.length > 0) {
            setDbEmployees(rows as ExtendedEmployee[])
          }
        }

        if (cvRes?.ok) {
          const cvPayload = await cvRes.json().catch(() => null)
          const remoteValues = sanitizeValuesRecord(cvPayload?.values ?? cvPayload)
          if (Object.keys(remoteValues).length > 0) {
            setValues((prev) => ({ ...prev, ...remoteValues }))
          }
          setDbSyncState('synced')
        } else {
          setDbSyncState('offline')
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          setDbSyncState('offline')
        }
      } finally {
        hasHydratedDbValuesRef.current = true
      }
    }

    hydrateFromDatabase()
    return () => controller.abort()
  }, [active, apiBaseUrl, authToken, activeCompanyId])

  const effectiveSelectedFolder = useMemo(() => {
    if (folderNames.length === 0) return ''
    return folderNames.includes(selectedFolder) ? selectedFolder : ''
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (effectiveSelectedFolder ? cvFolders[effectiveSelectedFolder] ?? [] : []),
    [cvFolders, effectiveSelectedFolder]
  )

  const activeFile = useMemo(
    () => fileList.find((f) => f.url === selectedFileUrl),
    [fileList, selectedFileUrl]
  )

  useEffect(() => {
    purgeLegacyLocalDataStorage()
  }, [])

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const ctrl = new AbortController()
    fetchMasterJabatan(apiBaseUrl, authToken, ctrl.signal)
      .then((items) => setMasterJabatanItems(items))
      .catch(() => {})
    return () => ctrl.abort()
  }, [active, apiBaseUrl, authToken])

  useEffect(() => {
    if (!active || !apiBaseUrl || !hasHydratedDbValuesRef.current) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        setDbSyncState('syncing')
        const res = await fetch(`${apiBaseUrl}/api/cv-values`, {
          method: 'PUT',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({
            folder: effectiveSelectedFolder,
            fileName: activeFile?.fileName ?? '',
            employeeId: selectedEmployeeId || null,
            values,
          }),
        })
        setDbSyncState(res.ok ? 'synced' : 'offline')
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          setDbSyncState('offline')
        }
      }
    }, DB_SYNC_DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, apiBaseUrl, authToken, activeCompanyId, values, effectiveSelectedFolder, activeFile?.fileName, selectedEmployeeId])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'cv') return
    window.queueMicrotask(() => {
      if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
        setSelectedFolder(aiCommand.folder)
      }
      if (aiCommand.placeholders && Object.keys(aiCommand.placeholders).length > 0) {
        setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
      }
    })
  }, [aiCommand, folderNames])

  const refreshCvTemplatesFromServer = useCallback(
    async (signal?: AbortSignal, preferredFolder?: string) => {
      if (!apiBaseUrl) return
      const res = await fetch(`${apiBaseUrl}/api/templates`, {
        signal,
        headers: {
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
      })
      if (!res.ok) {
        throw new Error(`Gagal memuat daftar template (${res.status})`)
      }
      const tree = await res.json()
      const cvSection = tree?.CV ?? tree?.cv
      if (cvSection && typeof cvSection === 'object') {
        const mapped: FolderMap = {}
        for (const [fName, items] of Object.entries(cvSection)) {
          // Folder 2-level (<Nama Tenaga Ahli>/<Folder>) adalah hasil simpan CV untuk Ekstraksi SKK, bukan template master Buat CV
          if (fName.includes('/')) continue
          mapped[fName] = (Array.isArray(items) ? items : []).map((it: TemplateFileItem) => ({
            ...it,
            url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
          }))
        }
        clearTemplateCache()
        setCvFolders(mapped)

        const availableFolders = Object.keys(mapped)
        if (preferredFolder && availableFolders.includes(preferredFolder)) {
          setSelectedFolder(preferredFolder)
        } else {
          setSelectedFolder((prev) =>
            prev && availableFolders.includes(prev) ? prev : ''
          )
        }
      }
    },
    [apiBaseUrl, authToken, activeCompanyId]
  )

  async function ensureServerTemplateFolder(
    folderName: string,
    signal?: AbortSignal
  ) {
    const res = await fetch(`${apiBaseUrl}/api/templates/folder`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({ jenis: 'CV', folder: folderName }),
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      throw new Error(errData?.error || `Gagal membuat folder "${folderName}" (${res.status})`)
    }
  }

  async function uploadSingleTemplateToServer(
    folderName: string,
    fileName: string,
    fileBuffer: ArrayBuffer,
    signal?: AbortSignal
  ) {
    const res = await fetch(`${apiBaseUrl}/api/templates/upload`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Jenis': encodeURIComponent('CV'),
        'X-Folder': encodeURIComponent(folderName),
        'X-Filename': encodeURIComponent(fileName),
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: fileBuffer,
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      throw new Error(errData?.error || `Gagal mengunggah "${fileName}" (${res.status})`)
    }
  }

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void refreshCvTemplatesFromServer(controller.signal).catch(() => {})
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, apiBaseUrl, refreshCvTemplatesFromServer])

  useEffect(() => {
    const seq = ++placeholderSeqRef.current
    if (!activeFile?.url) {
      return
    }
    extractFolderPlaceholders([activeFile])
      .then(({ allKeys }) => {
        if (seq === placeholderSeqRef.current) {
          setPlaceholders(allKeys)
        }
      })
      .catch(() => {
        if (seq === placeholderSeqRef.current) {
          setPlaceholders([])
        }
      })
  }, [activeFile])

  const activePlaceholders = activeFile?.url ? placeholders : []

  function replaceActivePdfPreviewUrl(nextUrl: string | null) {
    if (activePdfUrlRef.current && activePdfUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(activePdfUrlRef.current)
    }
    activePdfUrlRef.current = nextUrl
    setPdfPreviewUrl(nextUrl)
  }

  const clearRenderedPreview = useCallback(() => {
    previewAbortRef.current?.abort()
    previewSeqRef.current += 1
    replaceActivePdfPreviewUrl(null)
    if (docxRootRef.current) {
      docxRootRef.current.replaceChildren()
    }
    setHasRenderedPreview(false)
    setIsPreviewDirty(false)
    setIsRenderingPreview(false)
    setPreviewErrorMsg('')
  }, [])

  const cancelActivePreview = useCallback(() => {
    previewAbortRef.current?.abort()
    previewSeqRef.current += 1
    setIsRenderingPreview(false)
  }, [])

  const triggerRenderPreview = useCallback(async () => {
    if (!activeFile?.url) return
    previewAbortRef.current?.abort()
    const parentController = new AbortController()
    previewAbortRef.current = parentController
    const seq = ++previewSeqRef.current

    try {
      setIsRenderingPreview(true)
      setPreviewErrorMsg('')

      const { pdfBlob, docxBlob } = await runWithTimeout(
        async (signal) => {
          const data = buildData({
            proyek: project,
            tanggal: tanggalPanjang,
            nomor: values.nomor || '',
            customValues: values,
          })
          const generatedDocx = await renderDocx(activeFile.url, data, 0, { safeFonts })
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
        PROCESS_TIMEOUT_MS,
        parentController.signal
      )

      if (parentController.signal.aborted || seq !== previewSeqRef.current) return

      if (pdfBlob) {
        const nextUrl = URL.createObjectURL(pdfBlob)
        replaceActivePdfPreviewUrl(nextUrl)
        setHasRenderedPreview(true)
        setIsPreviewDirty(false)
        return
      }

      replaceActivePdfPreviewUrl(null)

      if (docxRootRef.current) {
        await renderDocxHtmlFallback(docxBlob, docxRootRef.current, {
          fitContainer: true,
          signal: parentController.signal,
        })
      }
      if (!parentController.signal.aborted && seq === previewSeqRef.current) {
        setHasRenderedPreview(true)
        setIsPreviewDirty(false)
      }
    } catch (err) {
      if (parentController.signal.aborted || seq !== previewSeqRef.current) return
      const errorObj = err instanceof Error ? err : new Error(String(err))
      if (errorObj.name === 'AbortError') return

      replaceActivePdfPreviewUrl(null)
      if (docxRootRef.current) {
        docxRootRef.current.replaceChildren()
      }
      if (errorObj.name === 'ProcessTimeoutError') {
        setPreviewErrorMsg(
          `Pratinjau melewati batas waktu ${Math.round(PROCESS_TIMEOUT_MS / 1000)} detik. Silakan coba lagi.`
        )
      } else {
        setPreviewErrorMsg(`Gagal memuat pratinjau dokumen: ${errorObj.message}`)
      }
    } finally {
      if (seq === previewSeqRef.current) {
        setIsRenderingPreview(false)
      }
    }
  }, [activeFile?.url, project, tanggalPanjang, values, apiBaseUrl, authToken, safeFonts, previewEngineMode])

  useEffect(() => {
    clearRenderedPreview()
  }, [activeFile?.url, clearRenderedPreview])

  useEffect(() => {
    if (hasRenderedPreview) {
      setIsPreviewDirty(true)
    }
  }, [values, project, safeFonts, previewEngineMode]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active || cvSubPage !== 'buat' || cvCreateMode !== 'satuan' || !activeFile?.url) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        void triggerRenderPreview()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, cvSubPage, cvCreateMode, activeFile?.url, triggerRenderPreview])

  function handleSelectEmployee(empId: string) {
    setSelectedEmployeeId(empId)
    if (!empId) return

    const emp = quickFillEmployees.find((e) => String(e.id) === empId)
    if (!emp) return

    const ext = extendedById.get(empId) ?? null
    setValues((prev) =>
      mergeEmployeeIntoValues(prev, emp, {
        proyekNama: project?.nama,
        tanggal: tanggalPanjang,
        templateKeys: activePlaceholders,
        extended: ext,
      })
    )
    setStatusMsg(`Data pegawai "${emp.nama}" diterapkan ke placeholder CV.`)
  }

  async function prepareMasterCvForUpload(
    rawFileName: string,
    rawBuffer: ArrayBuffer,
    signal?: AbortSignal
  ): Promise<{
    fileName: string
    buffer: ArrayBuffer
    autoTemplatized: boolean
    alreadyTemplate: boolean
    needsManualCheck: boolean
  }> {
    let targetName = rawFileName
    let docxBuffer = rawBuffer
    if (targetName.toLowerCase().endsWith('.doc')) {
      const res = await fetch(`${apiBaseUrl}/api/templates/convert-doc`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/octet-stream',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
        body: rawBuffer,
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err?.error || `Gagal konversi .doc "${rawFileName}"`)
      }
      docxBuffer = await res.arrayBuffer()
      targetName = `${targetName.slice(0, -4)}.docx`
    }

    const templatized = autoTemplatizeCvDocx(docxBuffer)
    return {
      fileName: targetName,
      buffer: templatized.converted ? templatized.docxBytes.slice().buffer : docxBuffer,
      autoTemplatized: templatized.converted,
      alreadyTemplate: templatized.alreadyHasPlaceholders,
      needsManualCheck: !templatized.converted && !templatized.alreadyHasPlaceholders,
    }
  }

  async function handleImportDirectoryFolder(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl || isActionBusy) return

    const seq = ++actionSeqRef.current
    setImportingFolder(true)
    setStatusMsg('')

    try {
      const createdFolders = new Set<string>()
      let primaryFolder = ''
      let uploadedCount = 0
      let autoTemplatizedCount = 0
      const manualCheckFiles: string[] = []
      const skippedFiles: string[] = []

      for (const file of Array.from(files)) {
        const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/')
        const segments = relPath.split('/').filter(Boolean)
        if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue

        const fileName = segments[segments.length - 1]
        if (!fileName || fileName.startsWith('~$')) continue

        const lowerFile = fileName.toLowerCase()
        if (!lowerFile.endsWith('.docx') && !lowerFile.endsWith('.doc')) {
          skippedFiles.push(fileName)
          continue
        }

        const folderParts = segments
          .slice(0, -1)
          .map((s) => normalizeCleanText(s))
          .filter(Boolean)
        const targetFolder =
          folderParts.length > 0 ? folderParts.join(' - ') : selectedFolder || 'Folder_Baru'

        if (!primaryFolder) primaryFolder = targetFolder

        if (!createdFolders.has(targetFolder)) {
          await runWithTimeout((signal) => ensureServerTemplateFolder(targetFolder, signal))
          if (seq !== actionSeqRef.current) return
          createdFolders.add(targetFolder)
        }

        const rawBuf = await runWithTimeout(() => file.arrayBuffer())
        if (seq !== actionSeqRef.current) return

        const prepared = await runWithTimeout((signal) =>
          prepareMasterCvForUpload(fileName, rawBuf, signal)
        )
        if (seq !== actionSeqRef.current) return

        await runWithTimeout((signal) =>
          uploadSingleTemplateToServer(targetFolder, prepared.fileName, prepared.buffer, signal)
        )
        if (seq !== actionSeqRef.current) return
        uploadedCount++
        if (prepared.autoTemplatized) autoTemplatizedCount++
        if (prepared.needsManualCheck) manualCheckFiles.push(prepared.fileName)
      }

      if (uploadedCount === 0) {
        setStatusMsg(
          skippedFiles.length > 0
            ? `Tidak ada file .docx/.doc valid di dalam folder. Diabaikan: ${skippedFiles.join(', ')}`
            : 'Tidak ditemukan file .docx/.doc di dalam folder yang dipilih.'
        )
        return
      }

      await refreshCvTemplatesFromServer(undefined, primaryFolder)
      if (seq !== actionSeqRef.current) return

      const detailParts = [`${uploadedCount} template tersimpan`]
      if (autoTemplatizedCount > 0) {
        detailParts.push(`${autoTemplatizedCount} otomatis dipasang {nama}/{jabatan}`)
      }
      if (manualCheckFiles.length > 0) {
        detailParts.push(`${manualCheckFiles.length} perlu cek manual`)
      }
      if (skippedFiles.length > 0) {
        detailParts.push(`${skippedFiles.length} non-Word diabaikan`)
      }
      setStatusMsg(`Folder "${primaryFolder}" siap: ${detailParts.join(', ')}.`)

      onLogActivity?.({
        category: 'dokumen',
        action: `Load Folder CV · ${primaryFolder}`,
        detail: `Membuat folder baru "${primaryFolder}" dan menyimpan ${uploadedCount} template .docx ke penyimpanan server.`,
      })
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal memuat folder CV.'
      setStatusMsg(`Error load folder: ${msg}`)
    } finally {
      if (seq === actionSeqRef.current) {
        setImportingFolder(false)
      }
      e.target.value = ''
    }
  }

  async function handleImportArchiveFolder(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !canManage || !apiBaseUrl || isActionBusy) return

    const seq = ++actionSeqRef.current
    const lowerName = file.name.toLowerCase()
    const baseFolderName =
      normalizeCleanText(file.name.replace(/\.(zip|rar)$/i, '')) || 'Folder_Baru'

    setImportingArchive(true)
    setStatusMsg('')
    try {
      if (lowerName.endsWith('.zip')) {
        const buf = await runWithTimeout(() => file.arrayBuffer())
        if (seq !== actionSeqRef.current) return

        const zip = new PizZip(buf)
        const createdFolders = new Set<string>()
        let primaryFolder = ''
        let uploadedCount = 0
        let autoTemplatizedCount = 0
        const manualCheckFiles: string[] = []
        const skippedFiles: string[] = []

        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue
          const cleanPath = entryPath.replace(/\\/g, '/')
          const segments = cleanPath.split('/').filter(Boolean)
          if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue

          const fileName = segments[segments.length - 1]
          if (!fileName || fileName.startsWith('~$')) continue

          const lowerFile = fileName.toLowerCase()
          if (!lowerFile.endsWith('.docx') && !lowerFile.endsWith('.doc')) {
            skippedFiles.push(fileName)
            continue
          }

          const folderParts = segments
            .slice(0, -1)
            .map((s) => normalizeCleanText(s))
            .filter(Boolean)
          const targetFolder =
            folderParts.length > 0 ? folderParts.join(' - ') : baseFolderName

          if (!primaryFolder) primaryFolder = targetFolder

          if (!createdFolders.has(targetFolder)) {
            await runWithTimeout((signal) => ensureServerTemplateFolder(targetFolder, signal))
            if (seq !== actionSeqRef.current) return
            createdFolders.add(targetFolder)
          }

          const rawBuf = entry.asArrayBuffer()
          const prepared = await runWithTimeout((signal) =>
            prepareMasterCvForUpload(fileName, rawBuf, signal)
          )
          if (seq !== actionSeqRef.current) return

          await runWithTimeout((signal) =>
            uploadSingleTemplateToServer(targetFolder, prepared.fileName, prepared.buffer, signal)
          )
          if (seq !== actionSeqRef.current) return
          uploadedCount++
          if (prepared.autoTemplatized) autoTemplatizedCount++
          if (prepared.needsManualCheck) manualCheckFiles.push(prepared.fileName)
        }

        if (uploadedCount === 0) {
          setStatusMsg(
            skippedFiles.length > 0
              ? `Tidak ada file .docx/.doc valid di dalam .zip. Diabaikan: ${skippedFiles.join(', ')}`
              : 'Tidak ditemukan file .docx/.doc di dalam arsip .zip tersebut.'
          )
          return
        }

        await refreshCvTemplatesFromServer(undefined, primaryFolder)
        if (seq !== actionSeqRef.current) return

        const detailParts = [`${uploadedCount} template tersimpan`]
        if (autoTemplatizedCount > 0) {
          detailParts.push(`${autoTemplatizedCount} otomatis dipasang {nama}/{jabatan}`)
        }
        if (manualCheckFiles.length > 0) {
          detailParts.push(`${manualCheckFiles.length} perlu cek manual`)
        }
        if (skippedFiles.length > 0) {
          detailParts.push(`${skippedFiles.length} non-Word diabaikan`)
        }
        setStatusMsg(`Folder "${primaryFolder}" dari ZIP siap: ${detailParts.join(', ')}.`)

        onLogActivity?.({
          category: 'dokumen',
          action: `Impor Folder CV (.zip) · ${primaryFolder}`,
          detail: `Membuat folder "${primaryFolder}" dan menyimpan ${uploadedCount} template .docx dari "${file.name}".`,
        })
      } else if (lowerName.endsWith('.rar')) {
        setStatusMsg(
          'Impor arsip .rar belum didukung. Konversi arsip ke format .zip terlebih dahulu lalu impor ulang.'
        )
        return
      } else {
        setStatusMsg('Pilih arsip folder .zip atau minimal satu file template .docx.')
        return
      }
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal mengimpor arsip CV.'
      setStatusMsg(`Error impor arsip: ${msg}`)
    } finally {
      if (seq === actionSeqRef.current) {
        setImportingArchive(false)
      }
      e.target.value = ''
    }
  }

  function applyCvJabatanTemplate(nama: string) {
    setSelectedCvJabatan(nama)
    if (!nama) return
    const matchedItem = masterJabatanItems.find((j) => j.nama === nama)
    setValues((prev) => {
      const next = { ...prev }
      for (const k of activePlaceholders) {
        const lower = k.toLowerCase()
        if (
          lower === 'jabatan' ||
          lower === 'posisi' ||
          lower === 'posisi_diusulkan' ||
          lower === 'posisi_yang_diusulkan' ||
          lower === 'posisi_penugasan' ||
          lower === 'jabatan_penugasan' ||
          lower === 'jabatan_personil' ||
          lower === 'jabatan_tenaga_ahli'
        ) {
          next[k] = nama
        }
        if (matchedItem?.uraianTugasTemplate && lower.includes('uraian_tugas')) {
          next[k] = matchedItem.uraianTugasTemplate
        }
      }
      return next
    })
  }

  async function handleSaveCvJabatanCrud() {
    if (!canManage || !apiBaseUrl) return
    const clean = jabatanDraft.trim()
    if (!clean) return
    try {
      if (editingJabatanId !== null) {
        const updated = await updateMasterJabatan(apiBaseUrl, authToken, editingJabatanId, { nama: clean })
        setMasterJabatanItems((prev) => prev.map((j) => (j.id === editingJabatanId ? updated : j)))
        setEditingJabatanId(null)
        setStatusMsg(`Jabatan diperbarui menjadi "${updated.nama}" di database.`)
      } else {
        const created = await createMasterJabatan(apiBaseUrl, authToken, { nama: clean })
        setMasterJabatanItems((prev) => [...prev, created].sort((a, b) => a.nama.localeCompare(b.nama)))
        applyCvJabatanTemplate(created.nama)
        setStatusMsg(`Jabatan "${created.nama}" ditambahkan ke database.`)
      }
      setJabatanDraft('')
    } catch (err) {
      setStatusMsg(`Gagal menyimpan jabatan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleDeleteCvJabatanCrud(id: number, nama: string) {
    if (!canManage || !apiBaseUrl) return
    try {
      await deleteMasterJabatan(apiBaseUrl, authToken, id)
      setMasterJabatanItems((prev) => prev.filter((j) => j.id !== id))
      if (editingJabatanId === id) {
        setEditingJabatanId(null)
        setJabatanDraft('')
      }
      if (selectedCvJabatan === nama) setSelectedCvJabatan('')
      setStatusMsg(`Jabatan "${nama}" dihapus dari database.`)
    } catch (err) {
      setStatusMsg(`Gagal menghapus jabatan: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  function handleRenameCvFolder() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || isInputFrozen) return
    const oldFolder = effectiveSelectedFolder
    setPromptState({
      title: 'Ubah Nama Folder CV',
      label: 'Nama folder baru',
      defaultValue: oldFolder,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama folder tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === oldFolder) return
        setStatusMsg('')
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({ jenis: 'CV', oldFolder, newFolder: nextName }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        await refreshCvTemplatesFromServer(undefined, data?.newFolder || nextName)
        const successText = `Folder CV "${oldFolder}" diganti menjadi "${data?.newFolder || nextName}".`
        setStatusMsg(successText)
        toast.success(successText)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama Folder CV',
          detail: `${oldFolder} -> ${data?.newFolder || nextName}`,
        })
      },
    })
  }

  function handleRenameCvFile() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || !activeFile || isInputFrozen) return
    const currentFolder = effectiveSelectedFolder
    const oldFileName = activeFile.fileName
    const currentBase = oldFileName.replace(/\.docx$/i, '')
    setPromptState({
      title: 'Ubah Nama File CV',
      label: 'Nama file baru (tanpa atau dengan .docx)',
      defaultValue: currentBase,
      confirmLabel: 'Simpan Nama',
      validate: (val) => (!val.trim() ? 'Nama file tidak boleh kosong.' : null),
      onConfirm: async (rawVal) => {
        const nextName = rawVal.trim()
        if (!nextName || nextName === currentBase || nextName === oldFileName) return
        setStatusMsg('')
        const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: JSON.stringify({
            jenis: 'CV',
            folder: currentFolder,
            oldFileName,
            newFileName: nextName,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        await refreshCvTemplatesFromServer(undefined, currentFolder)
        const successText = `File "${oldFileName}" diganti menjadi "${data?.newFileName || nextName}".`
        setStatusMsg(successText)
        toast.success(successText)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama File CV',
          detail: `${currentFolder}/${oldFileName} -> ${data?.newFileName || nextName}`,
        })
      },
    })
  }

  async function handleUploadCv(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl || isActionBusy) return

    const seq = ++actionSeqRef.current
    const targetFolder = normalizeCleanText(selectedFolder) || 'Umum'
    setUploadingDocx(true)
    setStatusMsg('')
    try {
      await runWithTimeout((signal) => ensureServerTemplateFolder(targetFolder, signal))
      if (seq !== actionSeqRef.current) return

      let uploaded = 0
      const skipped: string[] = []

      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) {
          skipped.push(file.name)
          continue
        }
        const buf = await runWithTimeout(() => file.arrayBuffer())
        if (seq !== actionSeqRef.current) return

        await runWithTimeout((signal) =>
          uploadSingleTemplateToServer(targetFolder, file.name, buf, signal)
        )
        if (seq !== actionSeqRef.current) return
        uploaded++
      }

      if (uploaded === 0) {
        setStatusMsg(
          skipped.length > 0
            ? `Hanya file .docx yang didukung. Diabaikan: ${skipped.join(', ')}`
            : 'Tidak ada file .docx yang dipilih.'
        )
        return
      }

      await refreshCvTemplatesFromServer(undefined, targetFolder)
      if (seq !== actionSeqRef.current) return

      setStatusMsg(
        `Berhasil menyimpan ${uploaded} template .docx ke folder "${targetFolder}".`
      )
      onLogActivity?.({
        category: 'dokumen',
        action: `Impor .docx CV · ${targetFolder}`,
        detail: `Menyimpan ${uploaded} file .docx ke folder "${targetFolder}".`,
      })
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal mengunggah template CV.'
      setStatusMsg(`Error impor .docx: ${msg}`)
    } finally {
      if (seq === actionSeqRef.current) {
        setUploadingDocx(false)
      }
      e.target.value = ''
    }
  }

  async function handleDownloadDocx() {
    if (!activeFile?.url || isActionBusy) return
    const seq = ++actionSeqRef.current
    setLoadingDocx(true)
    setStatusMsg('')
    try {
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.nomor || '',
        customValues: values,
      })
      const blob = await runWithTimeout(() => renderDocx(activeFile.url, data, 0))
      if (seq !== actionSeqRef.current) return

      await saveGeneratedCvArtifact(effectiveSelectedFolder || 'Umum', activeFile.name, blob)
      downloadBlob(blob, `${activeFile.name}.docx`)
      const archived = await archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'CV',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => null)
      if (archived) {
        const msgText = `File "${activeFile.name}.docx" dibuat, diarsipkan & tersimpan sebagai sumber SKK CV.`
        setStatusMsg(msgText)
        toast.success(msgText)
      } else {
        const warnText = `File "${activeFile.name}.docx" berhasil diunduh, tetapi gagal tersimpan otomatis ke Arsip.`
        setStatusMsg(warnText)
        toast.warning(warnText)
      }
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh CV (.docx) · ${activeFile.name}`,
        detail: `Mengunduh file CV dari folder "${effectiveSelectedFolder}".`,
      })
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membuat file .docx'
      setStatusMsg(`Gagal unduh .docx: ${msg}`)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingDocx(false)
      }
    }
  }

  async function handleDownloadZip() {
    if (fileList.length === 0 || isActionBusy) return
    const seq = ++actionSeqRef.current
    setLoadingZip(true)
    setStatusMsg('')
    try {
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.nomor || '',
        customValues: values,
      })
      const items: Array<{ filename: string; blob: Blob }> = []
      const usedNames = new Set<string>()
      for (const f of fileList) {
        const blob = await runWithTimeout(() => renderDocx(f.url, data, 0))
        if (seq !== actionSeqRef.current) return
        await saveGeneratedCvArtifact(effectiveSelectedFolder || 'Umum', f.name, blob)
        items.push({ filename: makeUniqueZipEntryName(`${f.name}.docx`, usedNames), blob })
      }
      const zipBlob = await runWithTimeout(() => createZipFromBlobs(items))
      if (seq !== actionSeqRef.current) return

      downloadBlob(zipBlob, `CV - ${selectedFolder} (${fileList.length} file).zip`)
      setStatusMsg(`ZIP dibuat & ${items.length} file CV tersimpan sebagai sumber SKK.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membuat file ZIP'
      setStatusMsg(`Gagal unduh ZIP: ${msg}`)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingZip(false)
      }
    }
  }

  function handleSaveSingleToLocal() {
    if (!activeFile) {
      toast.warning('Pilih file template CV terlebih dahulu.')
      return
    }
    const emp = quickFillEmployees.find((e) => String(e.id) === selectedEmployeeId)
    const employeeName =
      emp?.nama ||
      values.nama ||
      values.nama_tenaga_ahli ||
      ''
    const jabatan =
      selectedCvJabatan.trim() ||
      values.jabatan ||
      values.posisi_yang_diusulkan ||
      values.posisi_diusulkan ||
      emp?.jabatan ||
      ''
    const finalValues = jabatan
      ? applyJabatanToValues(values, activePlaceholders, jabatan, masterJabatanItems)
      : { ...values }
    const nowIso = new Date().toISOString()
    const newItem: CvLocalResultItem = {
      id: generateCvLocalResultId(),
      folder: effectiveSelectedFolder || 'Umum',
      templateUrl: activeFile.url,
      templateName: activeFile.name,
      fileName: buildDefaultCvOutputFileName(activeFile.name, employeeName, jabatan),
      employeeId: selectedEmployeeId,
      employeeName,
      jabatan,
      values: finalValues,
      placeholders: [...activePlaceholders],
      status: 'draft_lokal',
      revisionCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    persistLocalResults((prev) => [newItem, ...prev])
    toast.success(`"${newItem.fileName}" disimpan lokal ke sub-halaman Hasil CV.`)
    setStatusMsg(`Tersimpan lokal di Hasil CV: ${newItem.fileName}`)
  }

  async function handleGenerateBatchToLocal() {
    if (fileList.length === 0 || creatingBatch) return
    const selectedFiles = fileList.filter((f) => batchRowOverrides[f.url]?.included !== false)
    if (selectedFiles.length === 0) {
      toast.warning('Centang minimal 1 dokumen template untuk diproses dalam Mode Batch.')
      return
    }

    setCreatingBatch(true)
    setStatusMsg('')
    try {
      const createdItems: CvLocalResultItem[] = []
      const nowIso = new Date().toISOString()

      for (const file of selectedFiles) {
        const override = batchRowOverrides[file.url]
        const rowEmpId = override?.employeeId ?? selectedEmployeeId
        const emp = quickFillEmployees.find((e) => String(e.id) === rowEmpId)
        const ext = rowEmpId ? (extendedById.get(rowEmpId) ?? null) : null

        const { allKeys } = await extractFolderPlaceholders([file]).catch(() => ({ allKeys: [] as string[] }))

        let rowValues: Record<string, string> = { ...values }
        if (emp) {
          rowValues = mergeEmployeeIntoValues(rowValues, emp, {
            proyekNama: project?.nama,
            tanggal: tanggalPanjang,
            templateKeys: allKeys,
            extended: ext,
          })
        }

        const rowJabatan =
          (override?.jabatan ?? '').trim() ||
          selectedCvJabatan.trim() ||
          emp?.jabatan ||
          rowValues.jabatan ||
          ''

        if (rowJabatan) {
          rowValues = applyJabatanToValues(rowValues, allKeys, rowJabatan, masterJabatanItems)
        }

        const employeeName =
          emp?.nama ||
          rowValues.nama ||
          rowValues.nama_tenaga_ahli ||
          ''

        createdItems.push({
          id: generateCvLocalResultId(),
          folder: effectiveSelectedFolder || 'Umum',
          templateUrl: file.url,
          templateName: file.name,
          fileName: buildDefaultCvOutputFileName(file.name, employeeName, rowJabatan),
          employeeId: rowEmpId,
          employeeName,
          jabatan: rowJabatan,
          values: rowValues,
          placeholders: allKeys,
          status: 'draft_lokal',
          revisionCount: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      }

      persistLocalResults((prev) => [...createdItems, ...prev])
      toast.success(
        `Batch selesai: ${createdItems.length} dokumen CV disimpan lokal. Silakan tinjau/revisi lalu klik Simpan Semua.`
      )
      setCvSubPage('hasil')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat batch CV.')
    } finally {
      setCreatingBatch(false)
    }
  }

  return (
    <section id="dokumen-cv" className={active ? 'on' : undefined} style={{ position: 'relative' }}>
      <fieldset
        disabled={isInputFrozen}
        style={{ border: 'none', margin: 0, padding: 0, minInlineSize: 'auto' }}
      >
        <div className="head">
          <div>
            <h1>Dokumen CV Tenaga Ahli</h1>
            <div className="sub">Susun dan pratinjau Curriculum Vitae tenaga ahli.</div>
          </div>
          {(dbSyncState === 'syncing' || dbSyncState === 'synced') && (
            <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
              {dbSyncState === 'syncing' ? 'Menyimpan draf…' : 'Draf tersimpan'}
            </span>
          )}
        </div>

        {/* Sub-navigasi Halaman CV: Buat CV (Satuan / Batch) & Hasil CV (Lokal + Revisi + Simpan Semua) */}
        <div className="cv-subnav noprint">
          <div className="cv-subnav-tabs" role="tablist" aria-label="Sub-halaman CV">
            <button
              type="button"
              role="tab"
              aria-selected={cvSubPage === 'buat'}
              className={`cv-subnav-tab${cvSubPage === 'buat' ? ' on' : ''}`}
              onClick={() => setCvSubPage('buat')}
            >
              <span>Buat CV</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={cvSubPage === 'hasil'}
              className={`cv-subnav-tab${cvSubPage === 'hasil' ? ' on' : ''}`}
              onClick={() => setCvSubPage('hasil')}
            >
              <span>Hasil CV</span>
              {localResults.length > 0 && (
                <span className={`cv-subnav-badge${draftLocalCount > 0 ? ' is-pending' : ''}`}>
                  {localResults.length}
                </span>
              )}
            </button>
          </div>

          {cvSubPage === 'buat' && (
            <div className="cv-mode-switch" role="group" aria-label="Mode pembuatan CV">
              <button
                type="button"
                className={`cv-mode-btn${cvCreateMode === 'satuan' ? ' on' : ''}`}
                aria-pressed={cvCreateMode === 'satuan'}
                onClick={() => setCvCreateMode('satuan')}
              >
                Mode Satuan
              </button>
              <button
                type="button"
                className={`cv-mode-btn${cvCreateMode === 'batch' ? ' on' : ''}`}
                aria-pressed={cvCreateMode === 'batch'}
                onClick={() => setCvCreateMode('batch')}
              >
                Mode Batch ({fileList.length})
              </button>
            </div>
          )}
        </div>

        {cvSubPage === 'hasil' ? (
          <CvResultsSubpage
            active={active && cvSubPage === 'hasil'}
            items={localResults}
            project={project}
            tanggalPanjang={tanggalPanjang}
            apiBaseUrl={apiBaseUrl}
            authToken={authToken}
            activeCompanyId={activeCompanyId}
            employees={quickFillEmployees}
            extendedById={extendedById}
            masterJabatanItems={masterJabatanItems}
            onUpdateItem={(updated) =>
              persistLocalResults((prev) =>
                prev.map((it) => (it.id === updated.id ? updated : it))
              )
            }
            onDeleteItem={(id) =>
              persistLocalResults((prev) => prev.filter((it) => it.id !== id))
            }
            onClearAll={() => persistLocalResults(() => [])}
            onMarkSaved={(ids) => {
              const idSet = new Set(ids)
              const nowIso = new Date().toISOString()
              persistLocalResults((prev) =>
                prev.map((it) =>
                  idSet.has(it.id)
                    ? { ...it, status: 'tersimpan', savedAt: nowIso, updatedAt: nowIso }
                    : it
                )
              )
            }}
            onSaveArtifact={saveGeneratedCvArtifact}
            onBackToEditor={() => setCvSubPage('buat')}
            onLogActivity={onLogActivity}
          />
        ) : (
        <div className="cols">
          <div className="card pad">
            <b>1. Pilih Template &amp; Personil CV</b>

            <div>
              <div
                className="row"
                style={{ justifyContent: 'space-between', marginBottom: 6, gap: 6, flexWrap: 'wrap' }}
              >
                <label htmlFor="cvFolder" style={{ marginBottom: 0 }}>Folder CV</label>
                {canManage && apiBaseUrl && (
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      ref={(el) => {
                        folderInputRef.current = el
                        if (el) {
                          el.setAttribute('webkitdirectory', '')
                          el.setAttribute('directory', '')
                        }
                      }}
                      type="file"
                      multiple
                      style={{ display: 'none' }}
                      onChange={handleImportDirectoryFolder}
                    />
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => folderInputRef.current?.click()}
                      disabled={importingFolder || isInputFrozen}
                    >
                      {importingFolder ? 'Memuat...' : '+ Load Folder'}
                    </button>

                    <input
                      ref={archiveInputRef}
                      type="file"
                      accept=".zip,application/zip"
                      style={{ display: 'none' }}
                      onChange={handleImportArchiveFolder}
                    />
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => archiveInputRef.current?.click()}
                      disabled={importingArchive || isInputFrozen}
                    >
                      {importingArchive ? 'Mengimpor...' : '+ .zip'}
                    </button>
                    {effectiveSelectedFolder && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => void handleRenameCvFolder()}
                        disabled={isInputFrozen}
                      >
                        Ubah Nama
                      </button>
                    )}
                  </div>
                )}
              </div>
              <select
                id="cvFolder"
                value={effectiveSelectedFolder}
                onChange={(e) => {
                  setSelectedFolder(e.target.value)
                  setSelectedFileUrl('')
                }}
              >
                {folderNames.length === 0 ? (
                  <option value="">(Belum ada folder CV)</option>
                ) : (
                  <>
                    <option value="">-- Pilih Folder CV --</option>
                    {folderNames.map((f) => (
                      <option key={f} value={f}>
                        {f} ({cvFolders[f]?.length ?? 0} file)
                      </option>
                    ))}
                  </>
                )}
              </select>
            </div>

            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="cvFile" style={{ marginBottom: 0 }}>File Template CV</label>
                {canManage && apiBaseUrl && (
                  <div className="row" style={{ gap: 6 }}>
                    {activeFile && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => void handleRenameCvFile()}
                        disabled={isInputFrozen}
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
                      onChange={handleUploadCv}
                    />
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => uploadInputRef.current?.click()}
                      disabled={uploadingDocx || isInputFrozen}
                    >
                      {uploadingDocx ? 'Mengimpor...' : 'Impor'}
                    </button>
                  </div>
                )}
              </div>
              <select
                id="cvFile"
                value={activeFile?.url ?? ''}
                onChange={(e) => setSelectedFileUrl(e.target.value)}
              >
                {fileList.length === 0 ? (
                  <option value="">
                    {effectiveSelectedFolder ? '(Tidak ada file di folder ini)' : '-- Pilih Folder Terlebih Dahulu --'}
                  </option>
                ) : (
                  <>
                    <option value="">-- Pilih File Template CV --</option>
                    {fileList.map((f) => (
                      <option key={f.url} value={f.url}>
                        {f.name}
                      </option>
                    ))}
                  </>
                )}
              </select>
            </div>

            <div>
              <label htmlFor="cvEmp">Isi Cepat dari Data Pegawai</label>
              <select
                id="cvEmp"
                value={selectedEmployeeId}
                onChange={(e) => handleSelectEmployee(e.target.value)}
              >
                <option value="">-- Pilih Pegawai --</option>
                {quickFillEmployees.map((emp) => (
                  <option key={emp.id} value={String(emp.id)}>
                    {emp.nama} · {emp.jabatan}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="cvJabatanTemplate" style={{ marginBottom: 0, fontSize: 12 }}>
                  Template Jabatan (Database)
                </label>
                {canManage && apiBaseUrl && (
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                    onClick={() => {
                      setShowJabatanCrud((v) => !v)
                      setEditingJabatanId(null)
                      setJabatanDraft('')
                    }}
                  >
                    {showJabatanCrud ? 'Tutup Kelola' : 'Kelola Jabatan'}
                  </button>
                )}
              </div>
              <select
                id="cvJabatanTemplate"
                value={selectedCvJabatan}
                onChange={(e) => applyCvJabatanTemplate(e.target.value)}
              >
                <option value="">
                  {masterJabatanItems.length === 0
                    ? '-- Belum ada data jabatan di database --'
                    : '-- Pilih Template Jabatan --'}
                </option>
                {masterJabatanItems.map((j) => (
                  <option key={j.id} value={j.nama}>
                    {j.nama}
                  </option>
                ))}
              </select>

              {canManage && showJabatanCrud && (
                <div
                  style={{
                    marginTop: 8,
                    padding: 10,
                    borderBottom: '1px solid var(--bd)',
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
                        editingJabatanId !== null ? 'Ubah nama jabatan...' : 'Tambah jabatan baru...'
                      }
                      style={{ flex: 1, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={() => void handleSaveCvJabatanCrud()}
                    >
                      {editingJabatanId !== null ? 'Simpan' : 'Tambah'}
                    </button>
                    {editingJabatanId !== null && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 8px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => {
                          setEditingJabatanId(null)
                          setJabatanDraft('')
                        }}
                      >
                        Batal
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {masterJabatanItems.map((item) => (
                      <div
                        key={item.id}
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
                          onClick={() => applyCvJabatanTemplate(item.nama)}
                        >
                          {item.nama}
                        </span>
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => {
                              setEditingJabatanId(item.id)
                              setJabatanDraft(item.nama)
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto', color: 'var(--err)' }}
                            onClick={() => void handleDeleteCvJabatanCrud(item.id, item.nama)}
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

            {cvCreateMode === 'batch' ? (
              <div className="cv-batch-panel">
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <b style={{ fontSize: 13 }}>Daftar Batch Dokumen ({fileList.length} file)</b>
                    <div className="sub" style={{ fontSize: 11.5 }}>
                      Nama tenaga ahli mengikuti pegawai terpilih (statis), atur <b>Jabatan</b> berbeda di tiap dokumen.
                    </div>
                  </div>
                  {fileList.length > 0 && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                      onClick={() => {
                        const allChecked = fileList.every((f) => batchRowOverrides[f.url]?.included !== false)
                        const next: Record<string, { included?: boolean; jabatan?: string; employeeId?: string }> = {
                          ...batchRowOverrides,
                        }
                        for (const f of fileList) {
                          next[f.url] = { ...next[f.url], included: !allChecked }
                        }
                        setBatchRowOverrides(next)
                      }}
                    >
                      {fileList.every((f) => batchRowOverrides[f.url]?.included !== false)
                        ? 'Batal Pilih Semua'
                        : 'Pilih Semua'}
                    </button>
                  )}
                </div>

                <datalist id="cv-batch-jabatan-list">
                  {masterJabatanItems.map((j) => (
                    <option key={j.id} value={j.nama} />
                  ))}
                </datalist>

                {fileList.length === 0 ? (
                  <div className="dok-empty-note">Folder ini belum memiliki file template .docx.</div>
                ) : (
                  <div className="cv-batch-list">
                    {fileList.map((file) => {
                      const rowCfg = batchRowOverrides[file.url] ?? {}
                      const isChecked = rowCfg.included !== false
                      const rowJabatan = rowCfg.jabatan ?? selectedCvJabatan
                      return (
                        <div
                          key={file.url}
                          className={`cv-batch-row${activeFile?.url === file.url ? ' is-active' : ''}`}
                        >
                          <div className="row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                            <label
                              className="row"
                              style={{ gap: 7, margin: 0, cursor: 'pointer', flex: 1, minWidth: 0, fontWeight: 600, fontSize: 12.5 }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) =>
                                  setBatchRowOverrides((prev) => ({
                                    ...prev,
                                    [file.url]: { ...prev[file.url], included: e.target.checked },
                                  }))
                                }
                              />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {file.name}
                              </span>
                            </label>
                            <button
                              type="button"
                              className="btn o"
                              style={{ padding: '2px 8px', fontSize: 11, minHeight: 'auto' }}
                              onClick={() => setSelectedFileUrl(file.url)}
                            >
                              Pratinjau
                            </button>
                          </div>

                          <div className="grid2" style={{ gap: 8 }}>
                            <input
                              list="cv-batch-jabatan-list"
                              value={rowJabatan}
                              disabled={!isChecked}
                              onChange={(e) =>
                                setBatchRowOverrides((prev) => ({
                                  ...prev,
                                  [file.url]: { ...prev[file.url], jabatan: e.target.value },
                                }))
                              }
                              placeholder="Jabatan khusus dokumen ini..."
                              style={{ fontSize: 12, minHeight: 32 }}
                            />
                            <select
                              value={rowCfg.employeeId ?? selectedEmployeeId}
                              disabled={!isChecked}
                              onChange={(e) =>
                                setBatchRowOverrides((prev) => ({
                                  ...prev,
                                  [file.url]: { ...prev[file.url], employeeId: e.target.value },
                                }))
                              }
                              style={{ fontSize: 12, minHeight: 32 }}
                            >
                              <option value="">-- Pegawai Default --</option>
                              {quickFillEmployees.map((emp) => (
                                <option key={emp.id} value={String(emp.id)}>
                                  {emp.nama}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={
                      creatingBatch ||
                      fileList.filter((f) => batchRowOverrides[f.url]?.included !== false).length === 0
                    }
                    onClick={() => void handleGenerateBatchToLocal()}
                  >
                    {creatingBatch
                      ? 'Membuat Batch…'
                      : `Simpan Batch ke Hasil Lokal (${fileList.filter((f) => batchRowOverrides[f.url]?.included !== false).length})`}
                  </button>
                  {localResults.length > 0 && (
                    <button
                      type="button"
                      className="btn o"
                      onClick={() => setCvSubPage('hasil')}
                    >
                      Buka Hasil CV ({localResults.length})
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {activePlaceholders.map((key) => (
                    <div key={key}>
                      <label htmlFor={`cv-${key}`} style={{ fontSize: 12 }}>
                        {key.replace(/[_-]+/g, ' ')}
                      </label>
                      <input
                        id={`cv-${key}`}
                        value={values[key] ?? ''}
                        onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                        placeholder={`Masukkan ${key.replace(/[_-]+/g, ' ')}...`}
                      />
                    </div>
                  ))}
                </div>

                {statusMsg && <div style={{ fontSize: 12 }}>{statusMsg}</div>}

                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={handleSaveSingleToLocal}
                    disabled={!activeFile}
                  >
                    + Simpan ke Hasil (Lokal)
                  </button>
                  <button
                    type="button"
                    className="btn o"
                    onClick={handleDownloadDocx}
                    disabled={loadingDocx || !activeFile}
                  >
                    <IconDownload />
                    <span>{loadingDocx ? 'Membuat...' : 'Unduh .docx'}</span>
                  </button>
                  {fileList.length > 1 && (
                    <button
                      type="button"
                      className="btn o"
                      onClick={handleDownloadZip}
                      disabled={loadingZip}
                    >
                      {loadingZip ? 'Membuat ZIP...' : `Unduh ZIP (${fileList.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn o icon"
                    title="Cetak dokumen"
                    aria-label="Cetak dokumen"
                    onClick={() => printPreviewDocument({ pdfUrl: pdfPreviewUrl, title: activeFile?.name })}
                  >
                    <IconPrint />
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="card pad">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <b>2. Pratinjau Dokumen CV</b>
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
                  <PdfCanvasPreview pdfUrl={pdfPreviewUrl} title="Pratinjau PDF CV" />
                )}
                <div ref={docxRootRef} style={{ display: pdfPreviewUrl ? 'none' : 'block' }} />
              </div>
            </div>
          </div>
        </div>
        )}
      </fieldset>
      <PromptDialog state={promptState} onClose={() => setPromptState(null)} />
    </section>
  )
}