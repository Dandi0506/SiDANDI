// Halaman Mandiri Khusus Dokumen CV Tenaga Ahli (#dokumen-cv).
import { useState, useEffect, useRef, useMemo } from 'react'
import type { ChangeEvent } from 'react'
import PizZip from 'pizzip'
import { renderAsync } from 'docx-preview'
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
  loadExtendedEmployeesFromStorage,
  mergeEmployeeIntoValues,
  type ExtendedEmployee,
} from '../cvEmployeeMapper'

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

export interface GeneratedCvArtifact {
  id: string
  name: string
  fileName: string
  folder: string
  createdAt: string
  dataUrl: string
}

type FolderMap = Record<string, TemplateFileItem[]>

const STORAGE_CV_VALUES_KEY = 'sidandi_cv_values_v1'
export const STORAGE_CV_GENERATED_KEY = 'sidandi_cv_generated_docs_v1'
export const CV_GENERATED_EVENT_NAME = 'sidandi:cv-generated-updated'

const PREVIEW_DEBOUNCE_MS = 350
const DB_SYNC_DEBOUNCE_MS = 800
const PROCESS_TIMEOUT_MS = 12000
const MAX_STORED_GENERATED_ITEMS = 20
const MAX_STORED_DOCX_BYTES = 1_800_000

const BUNDLED_CV_URLS = import.meta.glob('/public/templates/**/*.docx', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

function normalizeCleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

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

export function loadGeneratedCvArtifactsFromStorage(): GeneratedCvArtifact[] {
  try {
    const raw = localStorage.getItem(STORAGE_CV_GENERATED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is GeneratedCvArtifact =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.fileName === 'string' &&
        typeof item.folder === 'string' &&
        typeof item.createdAt === 'string' &&
        typeof item.dataUrl === 'string' &&
        item.dataUrl.startsWith('data:')
    )
  } catch {
    return []
  }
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

function loadStoredCvValues(key: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return {}
    return sanitizeValuesRecord(JSON.parse(raw))
  } catch {
    return {}
  }
}

function buildInitialCvFolders(): FolderMap {
  const folders: FolderMap = {}
  for (const [rawPath, assetUrl] of Object.entries(BUNDLED_CV_URLS)) {
    const rel = rawPath.replace(/^\/public\/templates\//, '')
    const parts = rel.split('/')
    if (parts.some((p) => p.startsWith('.') || p.startsWith('~$'))) continue
    if (parts[0]?.toLowerCase() !== 'cv') continue

    const fileName = parts[parts.length - 1]
    const docName = fileName.replace(/\.docx$/i, '')
    const folderName = parts.length >= 3 ? parts[1] : 'Umum'

    if (!folders[folderName]) folders[folderName] = []
    folders[folderName].push({ name: docName, fileName, url: assetUrl })
  }
  return folders
}

export default function CvPage({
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
  const [pdfBlobData, setPdfBlobData] = useState<Blob | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewErrorMsg, setPreviewErrorMsg] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [dbSyncState, setDbSyncState] = useState<'idle' | 'syncing' | 'synced' | 'offline'>('idle')

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>(() =>
    loadExtendedEmployeesFromStorage()
  )
  const [dbEmployees, setDbEmployees] = useState<ExtendedEmployee[]>([])

  const [cvFolders, setCvFolders] = useState<FolderMap>(() => buildInitialCvFolders())
  const folderNames = useMemo(() => Object.keys(cvFolders), [cvFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(() =>
    loadStoredCvValues(STORAGE_CV_VALUES_KEY)
  )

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
  const previewSeqRef = useRef(0)
  const placeholderSeqRef = useRef(0)
  const actionSeqRef = useRef(0)
  const hasHydratedDbValuesRef = useRef(false)

  const isActionBusy =
    loadingDocx || loadingZip || importingArchive || importingFolder || uploadingDocx
  const isInputFrozen = isRenderingPreview || isActionBusy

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
    if (!active || !isRenderingPreview) return

    const freezeEvent = (ev: Event) => {
      ev.preventDefault()
      ev.stopPropagation()
      if ('stopImmediatePropagation' in ev && typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation()
      }
    }

    const inputEvents: Array<keyof WindowEventMap> = [
      'keydown',
      'keypress',
      'keyup',
      'pointerdown',
      'mousedown',
      'click',
      'dblclick',
      'contextmenu',
      'wheel',
    ]

    for (const evtName of inputEvents) {
      window.addEventListener(evtName, freezeEvent, { capture: true, passive: false })
    }

    return () => {
      for (const evtName of inputEvents) {
        window.removeEventListener(evtName, freezeEvent, { capture: true })
      }
    }
  }, [active, isRenderingPreview])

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
  }, [active, apiBaseUrl, authToken])

  useEffect(() => {
    if (folderNames.length > 0 && !folderNames.includes(selectedFolder)) {
      setSelectedFolder(folderNames[0])
    } else if (folderNames.length === 0 && selectedFolder) {
      setSelectedFolder('')
    }
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (selectedFolder ? cvFolders[selectedFolder] ?? [] : []),
    [cvFolders, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length === 0) {
      setSelectedFileUrl('')
      return
    }
    if (!fileList.some((f) => f.url === selectedFileUrl)) {
      setSelectedFileUrl(fileList[0].url)
    }
  }, [fileList, selectedFileUrl])

  const activeFile = fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0]

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CV_VALUES_KEY, JSON.stringify(values))
    } catch {
      // Abaikan jika penyimpanan penuh/diblokir
    }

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
          },
          body: JSON.stringify({
            folder: selectedFolder,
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
  }, [active, apiBaseUrl, authToken, values, selectedFolder, activeFile?.fileName, selectedEmployeeId])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'cv') return
    if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
      setSelectedFolder(aiCommand.folder)
    }
    if (aiCommand.placeholders && Object.keys(aiCommand.placeholders).length > 0) {
      setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
    }
  }, [aiCommand, folderNames])

  async function refreshCvTemplatesFromServer(
    signal?: AbortSignal,
    preferredFolder?: string
  ) {
    if (!apiBaseUrl) return
    const res = await fetch(`${apiBaseUrl}/api/templates`, {
      signal,
      headers: {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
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
      } else if (
        availableFolders.length > 0 &&
        !availableFolders.includes(selectedFolder)
      ) {
        setSelectedFolder(availableFolders[0])
      }
    }
  }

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
    refreshCvTemplatesFromServer(controller.signal).catch(() => {})
    return () => controller.abort()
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
        }
      })
      .catch(() => {
        if (seq === placeholderSeqRef.current) {
          setPlaceholders([])
        }
      })
  }, [activeFile])

  function replaceActivePdfPreviewUrl(nextUrl: string | null) {
    if (activePdfUrlRef.current && activePdfUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(activePdfUrlRef.current)
    }
    activePdfUrlRef.current = nextUrl
    setPdfPreviewUrl(nextUrl)
  }

  useEffect(() => {
    if (!active || !activeFile?.url) return

    const seq = ++previewSeqRef.current
    let cancelled = false
    const parentController = new AbortController()

    const timer = setTimeout(async () => {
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
            const generatedDocx = await renderDocx(activeFile.url, data, 0)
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
          PROCESS_TIMEOUT_MS,
          parentController.signal
        )

        if (cancelled || seq !== previewSeqRef.current) return

        if (pdfBlob) {
          const nextUrl = URL.createObjectURL(pdfBlob)
          setPdfBlobData(pdfBlob)
          replaceActivePdfPreviewUrl(nextUrl)
          return
        }

        setPdfBlobData(null)
        replaceActivePdfPreviewUrl(null)

        if (docxRootRef.current) {
          const container = document.createElement('div')
          await renderAsync(docxBlob, container, undefined, {
            className: 'docx-viewer',
            inWrapper: true,
            breakPages: true,
            useBase64URL: true,
          })
          if (!cancelled && seq === previewSeqRef.current && docxRootRef.current) {
            docxRootRef.current.replaceChildren(...Array.from(container.childNodes))
          }
        }
      } catch (err) {
        if (cancelled || seq !== previewSeqRef.current) return
        const errorObj = err instanceof Error ? err : new Error(String(err))
        if (errorObj.name === 'AbortError') return

        setPdfBlobData(null)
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
        if (!cancelled && seq === previewSeqRef.current) {
          setIsRenderingPreview(false)
        }
      }
    }, PREVIEW_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
      parentController.abort()
    }
  }, [active, activeFile?.url, project, tanggalPanjang, values, apiBaseUrl, authToken])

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
        templateKeys: placeholders,
        extended: ext,
      })
    )
    setStatusMsg(`Data pegawai "${emp.nama}" diterapkan ke placeholder CV.`)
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
      const skippedFiles: string[] = []

      for (const file of Array.from(files)) {
        const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/')
        const segments = relPath.split('/').filter(Boolean)
        if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue

        const fileName = segments[segments.length - 1]
        if (!fileName || fileName.startsWith('~$')) continue

        if (!fileName.toLowerCase().endsWith('.docx')) {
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

        const buf = await runWithTimeout(() => file.arrayBuffer())
        if (seq !== actionSeqRef.current) return

        await runWithTimeout((signal) =>
          uploadSingleTemplateToServer(targetFolder, fileName, buf, signal)
        )
        if (seq !== actionSeqRef.current) return
        uploadedCount++
      }

      if (uploadedCount === 0) {
        setStatusMsg(
          skippedFiles.length > 0
            ? `Tidak ada file .docx valid di dalam folder. Diabaikan: ${skippedFiles.join(', ')}`
            : 'Tidak ditemukan file .docx di dalam folder yang dipilih.'
        )
        return
      }

      await refreshCvTemplatesFromServer(undefined, primaryFolder)
      if (seq !== actionSeqRef.current) return

      setStatusMsg(
        skippedFiles.length > 0
          ? `Folder baru "${primaryFolder}" dibuat (${uploadedCount} file .docx tersimpan, ${skippedFiles.length} non-.docx diabaikan).`
          : `Folder baru "${primaryFolder}" dibuat dengan ${uploadedCount} template .docx.`
      )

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
        const skippedFiles: string[] = []

        for (const [entryPath, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue
          const cleanPath = entryPath.replace(/\\/g, '/')
          const segments = cleanPath.split('/').filter(Boolean)
          if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue

          const fileName = segments[segments.length - 1]
          if (!fileName || fileName.startsWith('~$')) continue

          if (!fileName.toLowerCase().endsWith('.docx')) {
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

          const docxArrayBuffer = entry.asArrayBuffer()
          await runWithTimeout((signal) =>
            uploadSingleTemplateToServer(targetFolder, fileName, docxArrayBuffer, signal)
          )
          if (seq !== actionSeqRef.current) return
          uploadedCount++
        }

        if (uploadedCount === 0) {
          setStatusMsg(
            skippedFiles.length > 0
              ? `Tidak ada file .docx valid di dalam .zip. Diabaikan: ${skippedFiles.join(', ')}`
              : 'Tidak ditemukan file .docx di dalam arsip .zip tersebut.'
          )
          return
        }

        await refreshCvTemplatesFromServer(undefined, primaryFolder)
        if (seq !== actionSeqRef.current) return

        setStatusMsg(
          skippedFiles.length > 0
            ? `Folder baru "${primaryFolder}" dibuat dari ZIP (${uploadedCount} file .docx tersimpan, ${skippedFiles.length} non-.docx diabaikan).`
            : `Folder baru "${primaryFolder}" dibuat dengan ${uploadedCount} template .docx.`
        )

        onLogActivity?.({
          category: 'dokumen',
          action: `Impor Folder CV (.zip) · ${primaryFolder}`,
          detail: `Membuat folder "${primaryFolder}" dan menyimpan ${uploadedCount} template .docx dari "${file.name}".`,
        })
      } else if (lowerName.endsWith('.rar')) {
        const buf = await runWithTimeout(() => file.arrayBuffer())
        if (seq !== actionSeqRef.current) return

        const res = await runWithTimeout((signal) =>
          fetch(`${apiBaseUrl}/api/templates/upload-archive`, {
            method: 'POST',
            signal,
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Jenis': encodeURIComponent('CV'),
              'X-Folder': encodeURIComponent(baseFolderName),
              'X-Filename': encodeURIComponent(file.name),
              ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
              ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            },
            body: buf,
          })
        )
        if (seq !== actionSeqRef.current) return

        if (!res.ok) {
          const msg = await res.text().catch(() => '')
          setStatusMsg(
            msg ||
              'Server belum mendukung ekstraksi .rar. Gunakan .zip atau pasang 7-Zip/WinRAR di server.'
          )
          return
        }

        const result = await res.json().catch(() => ({}))
        const targetFolder = result.folder || baseFolderName
        await refreshCvTemplatesFromServer(undefined, targetFolder)
        if (seq !== actionSeqRef.current) return

        setStatusMsg(`Folder baru "${targetFolder}" berhasil diimpor dari "${file.name}".`)
        onLogActivity?.({
          category: 'dokumen',
          action: `Impor Folder CV (.rar) · ${targetFolder}`,
          detail: `Mengimpor arsip "${file.name}" ke folder "${targetFolder}".`,
        })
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

      await saveGeneratedCvArtifact(selectedFolder || 'Umum', activeFile.name, blob)
      downloadBlob(blob, `${activeFile.name}.docx`)
      setStatusMsg(`File "${activeFile.name}.docx" dibuat & tersimpan sebagai sumber SKK CV.`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh CV (.docx) · ${activeFile.name}`,
        detail: `Mengunduh file CV dari folder "${selectedFolder}".`,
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
      for (const f of fileList) {
        const blob = await runWithTimeout(() => renderDocx(f.url, data, 0))
        if (seq !== actionSeqRef.current) return
        await saveGeneratedCvArtifact(selectedFolder || 'Umum', f.name, blob)
        items.push({ filename: `${f.name}.docx`, blob })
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

  function handleSavePdf() {
    if (pdfBlobData && activeFile) {
      downloadBlob(pdfBlobData, `${activeFile.name}.pdf`)
      return
    }
    window.print()
  }

  return (
    <section id="dokumen-cv" className={active ? 'on' : undefined} style={{ position: 'relative' }}>
      <style>{`
        @keyframes cvSpinnerSpin {
          to { transform: rotate(360deg); }
        }
      `}</style>

      {active && isRenderingPreview && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.16)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              background: 'var(--card, #ffffff)',
              color: 'var(--fg, #0f172a)',
              border: '1px solid var(--bd, #e2e8f0)',
              borderRadius: 12,
              padding: '14px 20px',
              boxShadow: '0 10px 25px rgba(15, 23, 42, 0.14)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 18,
                height: 18,
                borderRadius: '50%',
                border: '2.5px solid rgba(37, 99, 235, 0.2)',
                borderTopColor: 'var(--ac, #2563eb)',
                animation: 'cvSpinnerSpin 0.75s linear infinite',
                flexShrink: 0,
              }}
            />
            <span style={{ fontSize: 13, fontWeight: 500 }}>
              Merender pratinjau dokumen...
            </span>
          </div>
        </div>
      )}

      <fieldset
        disabled={isInputFrozen}
        style={{ border: 'none', margin: 0, padding: 0, minInlineSize: 'auto' }}
      >
        <div className="head">
          <div>
            <h1>Dokumen CV Tenaga Ahli</h1>
            <div className="sub">Halaman mandiri khusus pembuatan &amp; pratinjau Curriculum Vitae personil.</div>
          </div>
          {dbSyncState !== 'idle' && (
            <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
              {dbSyncState === 'syncing'
                ? 'Menyimpan ke database...'
                : dbSyncState === 'synced'
                  ? 'Database tersinkron'
                  : 'Mode lokal'}
            </span>
          )}
        </div>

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
                      accept=".zip,.rar,application/zip,application/x-rar-compressed"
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
                      {importingArchive ? 'Mengimpor...' : '+ .zip/.rar'}
                    </button>
                  </div>
                )}
              </div>
              <select
                id="cvFolder"
                value={selectedFolder}
                onChange={(e) => setSelectedFolder(e.target.value)}
              >
                {folderNames.length === 0 ? (
                  <option value="">(Belum ada folder CV)</option>
                ) : (
                  folderNames.map((f) => (
                    <option key={f} value={f}>
                      {f} ({cvFolders[f]?.length ?? 0} file)
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="cvFile" style={{ marginBottom: 0 }}>File Template CV</label>
                {canManage && apiBaseUrl && (
                  <>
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
                      {uploadingDocx ? 'Mengimpor...' : '+ Impor .docx'}
                    </button>
                  </>
                )}
              </div>
              <select
                id="cvFile"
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

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {placeholders.map((key) => (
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
                onClick={handleSavePdf}
                disabled={!activeFile}
              >
                Simpan PDF
              </button>
              <button
                type="button"
                className="btn o"
                onClick={handleDownloadDocx}
                disabled={loadingDocx || !activeFile}
              >
                {loadingDocx ? 'Membuat...' : 'Unduh .docx'}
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
              <button type="button" className="btn o" onClick={() => window.print()}>
                Print
              </button>
            </div>
          </div>

          <div className="card pad">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <b>2. Pratinjau Dokumen CV</b>
              <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
                {isRenderingPreview
                  ? 'Merender pratinjau...'
                  : pdfPreviewUrl
                    ? 'Server PDF'
                    : 'Pratinjau Browser'}
              </span>
            </div>

            {previewErrorMsg && (
              <div
                role="alert"
                style={{
                  marginBottom: 10,
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid #dc2626',
                  background: 'rgba(220, 38, 38, 0.08)',
                  color: '#b91c1c',
                  fontSize: 12,
                }}
              >
                {previewErrorMsg}
              </div>
            )}

            <div className="paper" style={{ overflowX: 'auto' }}>
              {pdfPreviewUrl ? (
                <iframe
                  src={`${pdfPreviewUrl}#toolbar=1&navpanes=0&view=FitH`}
                  title="Pratinjau PDF CV"
                  style={{ width: '100%', height: 640, border: 'none', display: 'block' }}
                />
              ) : (
                <div ref={docxRootRef} />
              )}
            </div>
          </div>
        </div>
      </fieldset>
    </section>
  )
}