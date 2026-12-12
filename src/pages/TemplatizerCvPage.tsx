// Halaman Khusus Templatizer CV (#dokumen-templatizer-cv):
// Mengonversi master CV (.doc/.docx/Folder/ZIP) menjadi template reusable {nama} & {jabatan}
// lalu menyimpan berkas yang berhasil ke R2 (templates/CV/<Folder>/) agar siap dimuat di Halaman CV.
import { useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import PizZip from 'pizzip'
import type { AuthSession } from '../components/LoginPage'
import { PageHeader } from '../components/ui/PageHeader'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { IconDownload, IconFileDoc, IconUpload } from '../components/ActionIcons'
import { OverflowMenuButton } from '../components/OverflowMenuButton'
import { useToast } from '../components/toastContext'
import { autoTemplatizeCvDocx, type PejabatNameFormat } from '../features/cv/cvAutoTemplatize'
import {
  autoTemplatizeInvoiceDocx,
  type DetectedInvoiceDocType,
  type InvoiceReplacementDetail,
  type InvoiceTemplateDocType,
} from '../features/invoice/invoiceAutoTemplatize'
import { autoTemplatizeInvoiceXlsx } from '../features/invoice/xlsxAutoTemplatize'
import { TEMPLATES_UPDATED_EVENT } from '../features/cv/cvBatchStorage'
import { downloadBlob, clearTemplateCache } from '../docx'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'
import { normalizeCleanText } from '../utils'
import { goTo } from '../router'

interface Props {
  active: boolean
  session?: AuthSession
  activeCompanyId?: string
  onLogActivity?: (entry: {
    category: 'dokumen' | 'proyek' | 'pegawai'
    action: string
    detail: string
  }) => void
}

type TemplatizerMode = 'cv' | 'invoice'
type TemplatizeItemStatus = 'berhasil' | 'sudah_template' | 'cek_manual' | 'gagal'
type FilterTab = 'semua' | 'berhasil' | 'sudah_template' | 'cek_manual'

interface RawDocEntry {
  fileName: string
  readBuffer: () => Promise<ArrayBuffer>
}

function isSupportedTemplateExt(lowerName: string, allowXlsx: boolean): boolean {
  return (
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.doc') ||
    (allowXlsx && lowerName.endsWith('.xlsx'))
  )
}

function collectValidFolderEntries(
  files: FileList,
  allowXlsx = false
): {
  entries: RawDocEntry[]
  detectedFolder: string
} {
  const entries: RawDocEntry[] = []
  let detectedFolder = ''
  for (const file of Array.from(files)) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/')
    const segs = rel.split('/').filter(Boolean)
    if (segs.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue
    const name = (segs[segs.length - 1] || '').trim()
    if (!name || name.startsWith('~$')) continue
    const lower = name.toLowerCase()
    if (!isSupportedTemplateExt(lower, allowXlsx)) continue
    if (!detectedFolder && segs.length > 1) {
      detectedFolder = normalizeCleanText(segs[0] || '')
    }
    entries.push({ fileName: name, readBuffer: () => file.arrayBuffer() })
  }
  return { entries, detectedFolder }
}

async function collectValidZipEntries(
  file: File,
  allowXlsx = false
): Promise<{
  entries: RawDocEntry[]
  detectedFolder: string
}> {
  const buf = await file.arrayBuffer()
  const zip = new PizZip(buf)
  const entries: RawDocEntry[] = []
  let detectedFolder = normalizeCleanText(file.name.replace(/\.zip$/i, ''))
  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue
    const segs = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
    if (segs.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue
    const name = (segs[segs.length - 1] || '').trim()
    if (!name || name.startsWith('~$')) continue
    const lower = name.toLowerCase()
    if (!isSupportedTemplateExt(lower, allowXlsx)) continue
    if (segs.length > 1 && !detectedFolder) {
      detectedFolder = normalizeCleanText(segs[0] || '')
    }
    entries.push({ fileName: name, readBuffer: async () => entry.asArrayBuffer() })
  }
  return { entries, detectedFolder }
}

function collectValidDocFiles(files: FileList, allowXlsx = false): RawDocEntry[] {
  return Array.from(files)
    .filter((f) => {
      const name = f.name.trim()
      const lower = name.toLowerCase()
      return isSupportedTemplateExt(lower, allowXlsx) && !name.startsWith('~$')
    })
    .map((f) => ({ fileName: f.name.trim(), readBuffer: () => f.arrayBuffer() }))
}

function formatInvoiceDocTypeLabel(t: DetectedInvoiceDocType): string {
  switch (t) {
    case 'perjanjian':
      return 'Perjanjian Sewa'
    case 'pembayaran':
      return 'Pembayaran'
    case 'pho':
      return 'PHO'
    default:
      return 'Umum'
  }
}

interface InvoiceTemplatizeQueueItem {
  id: string
  originalName: string
  outputFileName: string
  fileKind: 'docx' | 'xlsx'
  convertedFromDoc: boolean
  status: TemplatizeItemStatus
  selected: boolean
  detectedType: DetectedInvoiceDocType
  suggestedFolder: string
  protectedFormulaCount?: number
  replacements: InvoiceReplacementDetail[]
  detectedPlaceholders: string[]
  reason?: string
  docxBytes: Uint8Array | null
  savedToR2?: boolean
}

interface TemplatizeQueueItem {
  id: string
  originalName: string
  outputFileName: string
  convertedFromDoc: boolean
  status: TemplatizeItemStatus
  selected: boolean
  replacedNama: boolean
  replacedJabatan: boolean
  syncedNamaFormat?: boolean
  pejabatFormat?: PejabatNameFormat | null
  oldNama: string
  oldJabatan: string
  reason?: string
  docxBytes: Uint8Array | null
  savedToR2?: boolean
}

export default function TemplatizerCvPage({
  active,
  session,
  activeCompanyId: activeCompanyIdProp,
  onLogActivity,
}: Props) {
  const toast = useToast()
  const apiBaseUrl = useMemo(() => resolvePreviewServerBase(), [])
  const authToken = session?.token ?? ''
  const activeCompanyId = activeCompanyIdProp ?? getStoredCompanyId()
  const canManage = session?.role === 'dev' || session?.role === 'admin'

  const [mode, setMode] = useState<TemplatizerMode>('cv')
  const [items, setItems] = useState<TemplatizeQueueItem[]>([])
  const [targetFolder, setTargetFolder] = useState('')
  const [overwriteExisting, setOverwriteExisting] = useState(true)
  const [filterTab, setFilterTab] = useState<FilterTab>('semua')
  const [isBusy, setIsBusy] = useState(false)
  const [progress, setProgress] = useState<UploadProgressState | null>(null)
  const [statusMsg, setStatusMsg] = useState('')
  const [lastSavedFolder, setLastSavedFolder] = useState('')

  const [invItems, setInvItems] = useState<InvoiceTemplatizeQueueItem[]>([])
  const [invDocType, setInvDocType] = useState<InvoiceTemplateDocType>('auto')
  const [invReplaceHeaderImg, setInvReplaceHeaderImg] = useState(false)
  const [invTargetFolder, setInvTargetFolder] = useState('')
  const [invOverwriteExisting, setInvOverwriteExisting] = useState(true)
  const [invFilterTab, setInvFilterTab] = useState<FilterTab>('semua')
  const [invStatusMsg, setInvStatusMsg] = useState('')
  const [invLastSavedFolder, setInvLastSavedFolder] = useState('')

  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const filesInputRef = useRef<HTMLInputElement | null>(null)
  const invFolderInputRef = useRef<HTMLInputElement | null>(null)
  const invZipInputRef = useRef<HTMLInputElement | null>(null)
  const invFilesInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const counts = useMemo(() => {
    let berhasil = 0
    let sudahTemplate = 0
    let cekManual = 0
    let selected = 0
    for (const it of items) {
      if (it.status === 'berhasil') berhasil++
      else if (it.status === 'sudah_template') sudahTemplate++
      else cekManual++
      if (it.selected && it.docxBytes) selected++
    }
    return { total: items.length, berhasil, sudahTemplate, cekManual, selected }
  }, [items])

  const filteredItems = useMemo(() => {
    if (filterTab === 'semua') return items
    if (filterTab === 'berhasil') return items.filter((it) => it.status === 'berhasil')
    if (filterTab === 'sudah_template') return items.filter((it) => it.status === 'sudah_template')
    return items.filter((it) => it.status === 'cek_manual' || it.status === 'gagal')
  }, [items, filterTab])

  const invCounts = useMemo(() => {
    let berhasil = 0
    let sudahTemplate = 0
    let cekManual = 0
    let selected = 0
    for (const it of invItems) {
      if (it.status === 'berhasil') berhasil++
      else if (it.status === 'sudah_template') sudahTemplate++
      else cekManual++
      if (it.selected && it.docxBytes) selected++
    }
    return { total: invItems.length, berhasil, sudahTemplate, cekManual, selected }
  }, [invItems])

  const filteredInvItems = useMemo(() => {
    if (invFilterTab === 'semua') return invItems
    if (invFilterTab === 'berhasil') return invItems.filter((it) => it.status === 'berhasil')
    if (invFilterTab === 'sudah_template')
      return invItems.filter((it) => it.status === 'sudah_template')
    return invItems.filter((it) => it.status === 'cek_manual' || it.status === 'gagal')
  }, [invItems, invFilterTab])

  function cancelActiveJob() {
    abortRef.current?.abort()
    abortRef.current = null
    setProgress(null)
    setIsBusy(false)
    setStatusMsg('Proses dibatalkan oleh pengguna.')
  }

  async function convertDocOnServer(
    fileName: string,
    rawBuffer: ArrayBuffer,
    signal: AbortSignal
  ): Promise<ArrayBuffer> {
    if (!apiBaseUrl) {
      throw new Error('Server konversi .doc belum terhubung.')
    }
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
      throw new Error(err?.error || `Gagal konversi .doc "${fileName}" (${res.status})`)
    }
    return await res.arrayBuffer()
  }

  async function processRawEntries(
    entries: Array<{ fileName: string; readBuffer: () => Promise<ArrayBuffer> }>,
    suggestedFolder: string,
    modalTitle: string
  ) {
    if (entries.length === 0 || isBusy) return
    const controller = new AbortController()
    abortRef.current = controller
    const startedAtMs = Date.now()
    setIsBusy(true)
    setStatusMsg('')
    setLastSavedFolder('')
    if (!targetFolder.trim() && suggestedFolder) {
      setTargetFolder(suggestedFolder)
    }

    const processed: TemplatizeQueueItem[] = []
    let autoCount = 0
    let convertedDocCount = 0

    try {
      for (let i = 0; i < entries.length; i++) {
        if (controller.signal.aborted) return
        const entry = entries[i]!
        const isLegacyDoc = entry.fileName.toLowerCase().endsWith('.doc')
        const updateStage = (stageLabel: string) => {
          setProgress({
            title: modalTitle,
            currentIndex: i + 1,
            totalFiles: entries.length,
            currentFileName: entry.fileName,
            stageLabel,
            uploadedCount: processed.filter((p) => p.status === 'berhasil' || p.status === 'sudah_template').length,
            autoTemplatizedCount: autoCount,
            convertedDocCount,
            startedAtMs,
          })
        }

        try {
          updateStage('Membaca berkas lokal…')
          const rawBuf = await entry.readBuffer()
          if (controller.signal.aborted) return

          let docxBuf = rawBuf
          let outputFileName = entry.fileName
          let convertedFromDoc = false
          if (isLegacyDoc) {
            updateStage('Mengonversi berkas .doc → .docx di server…')
            docxBuf = await convertDocOnServer(entry.fileName, rawBuf, controller.signal)
            outputFileName = `${entry.fileName.slice(0, -4)}.docx`
            convertedFromDoc = true
            convertedDocCount++
          }

          updateStage('Memasang placeholder {nama} & {jabatan} otomatis…')
          const res = autoTemplatizeCvDocx(docxBuf)
          if (res.converted) {
            autoCount++
            processed.push({
              id: `${Date.now()}-${i}-${outputFileName}`,
              originalName: entry.fileName,
              outputFileName,
              convertedFromDoc,
              status: 'berhasil',
              selected: true,
              replacedNama: res.replacedNama,
              replacedJabatan: res.replacedJabatan,
              syncedNamaFormat: res.syncedNamaFormat,
              pejabatFormat: res.pejabatFormat,
              oldNama: res.detectedOldNama,
              oldJabatan: res.detectedOldJabatan,
              docxBytes: res.docxBytes,
            })
          } else if (res.alreadyHasPlaceholders) {
            processed.push({
              id: `${Date.now()}-${i}-${outputFileName}`,
              originalName: entry.fileName,
              outputFileName,
              convertedFromDoc,
              status: 'sudah_template',
              selected: true,
              replacedNama: false,
              replacedJabatan: false,
              oldNama: '',
              oldJabatan: '',
              reason: res.reason,
              docxBytes: res.docxBytes,
            })
          } else {
            processed.push({
              id: `${Date.now()}-${i}-${outputFileName}`,
              originalName: entry.fileName,
              outputFileName,
              convertedFromDoc,
              status: 'cek_manual',
              selected: false,
              replacedNama: false,
              replacedJabatan: false,
              oldNama: '',
              oldJabatan: '',
              reason: res.reason || 'Pola blok Tenaga Ahli tidak terdeteksi.',
              docxBytes: res.docxBytes,
            })
          }
        } catch (err) {
          if (controller.signal.aborted) return
          processed.push({
            id: `${Date.now()}-${i}-${entry.fileName}`,
            originalName: entry.fileName,
            outputFileName: entry.fileName,
            convertedFromDoc: false,
            status: 'gagal',
            selected: false,
            replacedNama: false,
            replacedJabatan: false,
            oldNama: '',
            oldJabatan: '',
            reason: err instanceof Error ? err.message : 'Gagal memproses berkas.',
            docxBytes: null,
          })
        }

        // Yield agar UI browser tetap responsif di antrean banyak berkas
        await new Promise((r) => window.setTimeout(r, 0))
      }

      setItems(processed)
      setFilterTab('semua')
      const okTotal = processed.filter((p) => p.status === 'berhasil' || p.status === 'sudah_template').length
      const failTotal = processed.length - okTotal
      const msg = `Pemindaian selesai: ${autoCount} dipasang {nama}/{jabatan}, ${okTotal - autoCount} sudah template, ${failTotal} perlu cek manual.`
      setStatusMsg(msg)
      toast.success(msg)
    } finally {
      setIsBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  async function handleSelectFolder(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    const { entries, detectedFolder } = collectValidFolderEntries(files)
    e.target.value = ''
    if (entries.length === 0) {
      toast.warning('Tidak ditemukan file .doc / .docx valid di dalam folder.')
      return
    }
    await processRawEntries(entries, detectedFolder || 'Master_CV', 'Memproses Folder Master CV')
  }

  async function handleSelectZip(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      toast.warning('Hanya arsip .zip yang didukung.')
      return
    }
    try {
      const { entries, detectedFolder } = await collectValidZipEntries(file)
      if (entries.length === 0) {
        toast.warning('Tidak ditemukan file .doc / .docx di dalam arsip .zip tersebut.')
        return
      }
      await processRawEntries(entries, detectedFolder || 'Master_CV', 'Memproses Arsip ZIP Master CV')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuka arsip .zip.')
    }
  }

  async function handleSelectFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    const valid = collectValidDocFiles(files)
    e.target.value = ''
    if (valid.length === 0) {
      toast.warning('Pilih minimal satu berkas .doc atau .docx.')
      return
    }
    await processRawEntries(valid, 'Master_CV', 'Memproses Berkas Master CV')
  }

  async function processInvoiceEntries(
    entries: RawDocEntry[],
    suggestedFolderOverride: string,
    modalTitle: string
  ) {
    if (entries.length === 0 || isBusy) return
    const controller = new AbortController()
    abortRef.current = controller
    const startedAtMs = Date.now()
    setIsBusy(true)
    setInvStatusMsg('')
    setInvLastSavedFolder('')

    const processed: InvoiceTemplatizeQueueItem[] = []
    let autoCount = 0
    let convertedDocCount = 0
    let firstSuggestedFolder = suggestedFolderOverride

    try {
      for (let i = 0; i < entries.length; i++) {
        if (controller.signal.aborted) return
        const entry = entries[i]!
        const isLegacyDoc = entry.fileName.toLowerCase().endsWith('.doc')
        const updateStage = (stageLabel: string) => {
          setProgress({
            title: modalTitle,
            currentIndex: i + 1,
            totalFiles: entries.length,
            currentFileName: entry.fileName,
            stageLabel,
            uploadedCount: processed.filter(
              (p) => p.status === 'berhasil' || p.status === 'sudah_template'
            ).length,
            autoTemplatizedCount: autoCount,
            convertedDocCount,
            startedAtMs,
          })
        }

        try {
          updateStage('Membaca berkas lokal…')
          const rawBuf = await entry.readBuffer()
          if (controller.signal.aborted) return

          let docxBuf = rawBuf
          let outputFileName = entry.fileName
          let convertedFromDoc = false
          const isXlsx = entry.fileName.toLowerCase().endsWith('.xlsx')

          if (isXlsx) {
            updateStage('Memasang placeholder workbook Excel (.xlsx) & melindungi rumus…')
            const xRes = autoTemplatizeInvoiceXlsx(rawBuf)
            const xFolder = 'Spreadsheet'
            if (!firstSuggestedFolder) firstSuggestedFolder = xFolder
            const mappedReplacements: InvoiceReplacementDetail[] = xRes.replacements.map((r) => ({
              placeholder: r.placeholder,
              label: `${r.sheetName}!${r.cellRef} · ${r.label}`,
              oldValue: r.oldValue,
            }))
            if (xRes.converted) {
              autoCount++
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'xlsx',
                convertedFromDoc: false,
                status: 'berhasil',
                selected: true,
                detectedType: 'umum',
                suggestedFolder: xFolder,
                protectedFormulaCount: xRes.protectedFormulaCount,
                replacements: mappedReplacements,
                detectedPlaceholders: xRes.detectedPlaceholders,
                docxBytes: xRes.xlsxBytes,
              })
            } else if (xRes.alreadyHasPlaceholders) {
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'xlsx',
                convertedFromDoc: false,
                status: 'sudah_template',
                selected: true,
                detectedType: 'umum',
                suggestedFolder: xFolder,
                protectedFormulaCount: xRes.protectedFormulaCount,
                replacements: [],
                detectedPlaceholders: xRes.detectedPlaceholders,
                reason: xRes.reason,
                docxBytes: xRes.xlsxBytes,
              })
            } else {
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'xlsx',
                convertedFromDoc: false,
                status: 'cek_manual',
                selected: false,
                detectedType: 'umum',
                suggestedFolder: xFolder,
                protectedFormulaCount: xRes.protectedFormulaCount,
                replacements: [],
                detectedPlaceholders: xRes.detectedPlaceholders,
                reason: xRes.reason || 'Pola sel header/tanda tangan Excel tidak terdeteksi.',
                docxBytes: xRes.xlsxBytes,
              })
            }
          } else {
            if (isLegacyDoc) {
              updateStage('Mengonversi berkas .doc → .docx di server…')
              docxBuf = await convertDocOnServer(entry.fileName, rawBuf, controller.signal)
              outputFileName = `${entry.fileName.slice(0, -4)}.docx`
              convertedFromDoc = true
              convertedDocCount++
            }

            updateStage('Memasang placeholder surat Invoice otomatis…')
            const res = autoTemplatizeInvoiceDocx(docxBuf, {
              docType: invDocType,
              replaceHeaderImage: invReplaceHeaderImg,
            })
            if (!firstSuggestedFolder && res.suggestedFolder) {
              firstSuggestedFolder = res.suggestedFolder
            }
            if (res.converted) {
              autoCount++
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'docx',
                convertedFromDoc,
                status: 'berhasil',
                selected: true,
                detectedType: res.detectedType,
                suggestedFolder: res.suggestedFolder,
                replacements: res.replacements,
                detectedPlaceholders: res.detectedPlaceholders,
                docxBytes: res.docxBytes,
              })
            } else if (res.alreadyHasPlaceholders) {
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'docx',
                convertedFromDoc,
                status: 'sudah_template',
                selected: true,
                detectedType: res.detectedType,
                suggestedFolder: res.suggestedFolder,
                replacements: [],
                detectedPlaceholders: res.detectedPlaceholders,
                reason: res.reason,
                docxBytes: res.docxBytes,
              })
            } else {
              processed.push({
                id: `${Date.now()}-${i}-${outputFileName}`,
                originalName: entry.fileName,
                outputFileName,
                fileKind: 'docx',
                convertedFromDoc,
                status: 'cek_manual',
                selected: false,
                detectedType: res.detectedType,
                suggestedFolder: res.suggestedFolder,
                replacements: [],
                detectedPlaceholders: res.detectedPlaceholders,
                reason: res.reason || 'Pola kolom surat Invoice tidak terdeteksi.',
                docxBytes: res.docxBytes,
              })
            }
          }
        } catch (err) {
          if (controller.signal.aborted) return
          processed.push({
            id: `${Date.now()}-${i}-${entry.fileName}`,
            originalName: entry.fileName,
            outputFileName: entry.fileName,
            fileKind: entry.fileName.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'docx',
            convertedFromDoc: false,
            status: 'gagal',
            selected: false,
            detectedType: 'umum',
            suggestedFolder: 'Umum',
            replacements: [],
            detectedPlaceholders: [],
            reason: err instanceof Error ? err.message : 'Gagal memproses berkas.',
            docxBytes: null,
          })
        }

        await new Promise((r) => window.setTimeout(r, 0))
      }

      if (!invTargetFolder.trim() && firstSuggestedFolder) {
        setInvTargetFolder(firstSuggestedFolder)
      }
      setInvItems(processed)
      setInvFilterTab('semua')
      const okTotal = processed.filter(
        (p) => p.status === 'berhasil' || p.status === 'sudah_template'
      ).length
      const failTotal = processed.length - okTotal
      const msg = `Pemindaian Invoice selesai: ${autoCount} dipasang placeholder otomatis, ${okTotal - autoCount} sudah template, ${failTotal} perlu cek manual.`
      setInvStatusMsg(msg)
      toast.success(msg)
    } finally {
      setIsBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  async function handleSelectInvFolder(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    const { entries, detectedFolder } = collectValidFolderEntries(files, true)
    e.target.value = ''
    if (entries.length === 0) {
      toast.warning('Tidak ditemukan file .doc, .docx, atau .xlsx valid di dalam folder.')
      return
    }
    await processInvoiceEntries(entries, detectedFolder, 'Memproses Folder Dokumen Invoice')
  }

  async function handleSelectInvZip(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      toast.warning('Hanya arsip .zip yang didukung.')
      return
    }
    try {
      const { entries, detectedFolder } = await collectValidZipEntries(file, true)
      if (entries.length === 0) {
        toast.warning('Tidak ditemukan file .doc, .docx, atau .xlsx di dalam arsip .zip tersebut.')
        return
      }
      await processInvoiceEntries(entries, detectedFolder, 'Memproses Arsip ZIP Dokumen Invoice')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuka arsip .zip.')
    }
  }

  async function handleSelectInvFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    const valid = collectValidDocFiles(files, true)
    e.target.value = ''
    if (valid.length === 0) {
      toast.warning('Pilih minimal satu berkas .doc, .docx, atau .xlsx.')
      return
    }
    await processInvoiceEntries(valid, '', 'Memproses Berkas Dokumen Invoice')
  }

  async function handleSaveSelectedToR2() {
    if (!canManage || !apiBaseUrl || isBusy) return
    const toSave = items.filter((it) => it.selected && it.docxBytes)
    if (toSave.length === 0) {
      toast.warning('Pilih minimal satu berkas yang berhasil untuk disimpan ke server.')
      return
    }
    const cleanFolder = normalizeCleanText(targetFolder) || 'Master_CV'
    const controller = new AbortController()
    abortRef.current = controller
    const startedAtMs = Date.now()
    setIsBusy(true)
    setStatusMsg('')

    try {
      setProgress({
        title: `Menyimpan Template · Folder "${cleanFolder}"`,
        currentIndex: 0,
        totalFiles: toSave.length,
        currentFileName: cleanFolder,
        stageLabel: `Menyiapkan folder "${cleanFolder}" di server…`,
        uploadedCount: 0,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })

      const folderRes = await fetch(`${apiBaseUrl}/api/templates/folder`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
        body: JSON.stringify({ jenis: 'CV', folder: cleanFolder }),
      })
      if (!folderRes.ok) {
        const err = await folderRes.json().catch(() => ({}))
        throw new Error(err?.error || `Gagal membuat folder "${cleanFolder}" (${folderRes.status})`)
      }

      let savedCount = 0
      const savedIds = new Set<string>()
      for (let i = 0; i < toSave.length; i++) {
        if (controller.signal.aborted) return
        const item = toSave[i]!
        setProgress({
          title: `Menyimpan Template · Folder "${cleanFolder}"`,
          currentIndex: i + 1,
          totalFiles: toSave.length,
          currentFileName: item.outputFileName,
          stageLabel: `Mengunggah ke folder "${cleanFolder}"…`,
          uploadedCount: savedCount,
          autoTemplatizedCount: 0,
          convertedDocCount: 0,
          startedAtMs,
        })

        const uploadRes = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent('CV'),
            'X-Folder': encodeURIComponent(cleanFolder),
            'X-Filename': encodeURIComponent(item.outputFileName),
            ...(overwriteExisting ? { 'X-Overwrite': 'true' } : {}),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: item.docxBytes!.slice().buffer,
        })
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({}))
          throw new Error(err?.error || `Gagal mengunggah "${item.outputFileName}" (${uploadRes.status})`)
        }
        savedCount++
        savedIds.add(item.id)
      }

      clearTemplateCache()
      window.dispatchEvent(new CustomEvent(TEMPLATES_UPDATED_EVENT))
      setItems((prev) => prev.map((it) => (savedIds.has(it.id) ? { ...it, savedToR2: true } : it)))
      setLastSavedFolder(cleanFolder)
      const msg = `${savedCount} template CV berhasil disimpan ke folder "${cleanFolder}" dan siap digunakan di Halaman CV.`
      setStatusMsg(msg)
      toast.success(msg)
      onLogActivity?.({
        category: 'dokumen',
        action: `Templatizer CV · ${cleanFolder}`,
        detail: `Menyimpan ${savedCount} template CV ke folder "${cleanFolder}".`,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan template ke server.'
      setStatusMsg(`Gagal menyimpan: ${msg}`)
      toast.error(msg)
    } finally {
      setIsBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  async function handleSaveSelectedInvoiceToR2() {
    if (!canManage || !apiBaseUrl || isBusy) return
    const toSave = invItems.filter((it) => it.selected && it.docxBytes)
    if (toSave.length === 0) {
      toast.warning('Pilih minimal satu berkas yang berhasil untuk disimpan ke server.')
      return
    }
    const cleanFolder =
      normalizeCleanText(invTargetFolder) || toSave[0]?.suggestedFolder || 'Permohonan-Pembayaran'
    const controller = new AbortController()
    abortRef.current = controller
    const startedAtMs = Date.now()
    setIsBusy(true)
    setInvStatusMsg('')

    try {
      setProgress({
        title: `Menyimpan Template Invoice · Folder "${cleanFolder}"`,
        currentIndex: 0,
        totalFiles: toSave.length,
        currentFileName: cleanFolder,
        stageLabel: `Menyiapkan folder "${cleanFolder}" di server…`,
        uploadedCount: 0,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })

      const folderRes = await fetch(`${apiBaseUrl}/api/templates/folder`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
        },
        body: JSON.stringify({ jenis: 'Invoice', folder: cleanFolder }),
      })
      if (!folderRes.ok) {
        const err = await folderRes.json().catch(() => ({}))
        throw new Error(err?.error || `Gagal membuat folder "${cleanFolder}" (${folderRes.status})`)
      }

      let savedCount = 0
      const savedIds = new Set<string>()
      for (let i = 0; i < toSave.length; i++) {
        if (controller.signal.aborted) return
        const item = toSave[i]!
        setProgress({
          title: `Menyimpan Template Invoice · Folder "${cleanFolder}"`,
          currentIndex: i + 1,
          totalFiles: toSave.length,
          currentFileName: item.outputFileName,
          stageLabel: `Mengunggah ke folder "${cleanFolder}"…`,
          uploadedCount: savedCount,
          autoTemplatizedCount: 0,
          convertedDocCount: 0,
          startedAtMs,
        })

        const uploadRes = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent('Invoice'),
            'X-Folder': encodeURIComponent(cleanFolder),
            'X-Filename': encodeURIComponent(item.outputFileName),
            ...(invOverwriteExisting ? { 'X-Overwrite': 'true' } : {}),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
          },
          body: item.docxBytes!.slice().buffer,
        })
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({}))
          throw new Error(err?.error || `Gagal mengunggah "${item.outputFileName}" (${uploadRes.status})`)
        }
        savedCount++
        savedIds.add(item.id)
      }

      clearTemplateCache()
      window.dispatchEvent(new CustomEvent(TEMPLATES_UPDATED_EVENT))
      setInvItems((prev) =>
        prev.map((it) => (savedIds.has(it.id) ? { ...it, savedToR2: true } : it))
      )
      setInvLastSavedFolder(cleanFolder)
      const msg = `${savedCount} template Invoice berhasil disimpan ke folder "${cleanFolder}" dan siap digunakan di Halaman Invoice.`
      setInvStatusMsg(msg)
      toast.success(msg)
      onLogActivity?.({
        category: 'dokumen',
        action: `Templatizer Invoice · ${cleanFolder}`,
        detail: `Menyimpan ${savedCount} template Invoice ke folder "${cleanFolder}".`,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan template Invoice ke server.'
      setInvStatusMsg(`Gagal menyimpan: ${msg}`)
      toast.error(msg)
    } finally {
      setIsBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  return (
    <section
      id="dokumen-templatizer-cv"
      className={active ? 'on' : undefined}
      style={{ display: active ? 'flex' : 'none', flexDirection: 'column', gap: 14 }}
    >
      <PageHeader
        title="Templatizer"
        subtitle="Konversi dokumen master (.doc/.docx/Folder/ZIP) menjadi template CV atau Invoice ber-placeholder otomatis, tinjau hasilnya, lalu simpan ke server."
      />

      <nav className="dev-tabs" aria-label="Submenu Templatizer">
        <button
          type="button"
          className={`dev-tab${mode === 'cv' ? ' on' : ''}`}
          disabled={isBusy}
          onClick={() => setMode('cv')}
        >
          Templatizer CV
        </button>
        <button
          type="button"
          className={`dev-tab${mode === 'invoice' ? ' on' : ''}`}
          disabled={isBusy}
          onClick={() => setMode('invoice')}
        >
          Templatizer Invoice
        </button>
      </nav>

      {mode === 'cv' ? (
        <div key="templatizer-mode-cv" style={{ display: 'contents' }}>

      <div className="card pad" style={{ gap: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <b>1. Pilih Sumber Master CV</b>
            <div style={{ fontSize: 12, opacity: 0.75, marginTop: 2 }}>
              Mendukung <code>.doc</code> (otomatis dikonversi ke <code>.docx</code>), <code>.docx</code>, <code>.zip</code>, maupun satu folder sekaligus. Blok PPK, kop surat, dan stempel tetap aman.
            </div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              key="cv-folder-input"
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
              onChange={handleSelectFolder}
            />
            <button
              type="button"
              className="btn"
              title="Pilih satu folder berisi dokumen master CV (.doc / .docx)"
              disabled={isBusy}
              onClick={() => folderInputRef.current?.click()}
            >
              <IconUpload size={14} />
              <span>Pilih Folder</span>
            </button>

            <input
              key="cv-zip-input"
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              style={{ display: 'none' }}
              onChange={handleSelectZip}
            />
            <input
              key="cv-files-input"
              ref={filesInputRef}
              type="file"
              accept=".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              multiple
              style={{ display: 'none' }}
              onChange={handleSelectFiles}
            />
            <OverflowMenuButton
              title="Sumber impor lainnya"
              ariaLabel="Sumber impor lainnya"
              disabled={isBusy}
              items={[
                {
                  id: 'pick-zip',
                  label: 'Pilih Arsip (.zip)',
                  icon: <IconUpload size={14} />,
                  disabled: isBusy,
                  onClick: () => zipInputRef.current?.click(),
                },
                {
                  id: 'pick-files',
                  label: 'Pilih Berkas Satuan (.doc / .docx)',
                  icon: <IconFileDoc size={14} />,
                  disabled: isBusy,
                  onClick: () => filesInputRef.current?.click(),
                },
              ]}
            />
          </div>
        </div>

        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 260px', minWidth: 220 }}>
            <label htmlFor="tplTargetFolder" style={{ fontSize: 12 }}>
              Nama Folder Tujuan (untuk dimuat di Halaman CV)
            </label>
            <input
              id="tplTargetFolder"
              value={targetFolder}
              onChange={(e) => setTargetFolder(e.target.value)}
              placeholder="Contoh: Master CV Ertiga"
              disabled={isBusy}
            />
          </div>
          <label
            className="row"
            style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', marginBottom: 8, userSelect: 'none' }}
          >
            <input
              type="checkbox"
              checked={overwriteExisting}
              onChange={(e) => setOverwriteExisting(e.target.checked)}
              disabled={isBusy}
            />
            <span>Timpa berkas jika nama file sudah ada di folder tujuan</span>
          </label>
        </div>

        {statusMsg && (
          <div
            style={{
              fontSize: 12.5,
              padding: '8px 12px',
              borderRadius: 8,
              background: 'var(--surface-2, rgba(37, 99, 235, 0.08))',
              border: '1px solid var(--bd)',
            }}
          >
            {statusMsg}
          </div>
        )}
      </div>

      <div className="card pad" style={{ gap: 12, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <b>2. Hasil Pemindaian Templatizer ({counts.total} berkas)</b>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn ${filterTab === 'semua' ? '' : 'o'}`}
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setFilterTab('semua')}
            >
              Semua ({counts.total})
            </button>
            <button
              type="button"
              className={`btn ${filterTab === 'berhasil' ? '' : 'o'}`}
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setFilterTab('berhasil')}
            >
              Berhasil ({counts.berhasil})
            </button>
            <button
              type="button"
              className={`btn ${filterTab === 'sudah_template' ? '' : 'o'}`}
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setFilterTab('sudah_template')}
            >
              Sudah Template ({counts.sudahTemplate})
            </button>
            <button
              type="button"
              className={`btn ${filterTab === 'cek_manual' ? '' : 'o'}`}
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setFilterTab('cek_manual')}
            >
              Perlu Cek Manual ({counts.cekManual})
            </button>
          </div>
        </div>

        <div className="scroll" style={{ flex: 1, minHeight: 220, maxHeight: '48vh', overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 38, textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    aria-label="Pilih semua berhasil"
                    checked={counts.selected > 0 && counts.selected === items.filter((i) => i.docxBytes).length}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setItems((prev) =>
                        prev.map((it) => (it.docxBytes ? { ...it, selected: checked } : it))
                      )
                    }}
                    disabled={items.length === 0 || isBusy}
                  />
                </th>
                <th>Nama Berkas</th>
                <th style={{ width: 155 }}>Status</th>
                <th>Detail Perubahan Placeholder</th>
                <th style={{ width: 110, textAlign: 'right' }}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 28, opacity: 0.7 }}>
                    {items.length === 0
                      ? 'Belum ada berkas dipindai. Pilih folder, arsip .zip, atau berkas .doc/.docx di atas.'
                      : 'Tidak ada berkas pada filter ini.'}
                  </td>
                </tr>
              ) : (
                filteredItems.map((it) => (
                  <tr key={it.id}>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={it.selected}
                        disabled={!it.docxBytes || isBusy}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setItems((prev) =>
                            prev.map((row) => (row.id === it.id ? { ...row, selected: checked } : row))
                          )
                        }}
                      />
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{it.outputFileName}</div>
                      {it.convertedFromDoc && (
                        <div style={{ fontSize: 11, opacity: 0.7 }}>
                          Dikonversi dari <code>.doc</code>
                        </div>
                      )}
                    </td>
                    <td>
                      {it.savedToR2 ? (
                        <span className="pill ok">Tersimpan</span>
                      ) : it.status === 'berhasil' ? (
                        <span className="pill ok">
                          {it.replacedNama && it.replacedJabatan
                            ? '✓ Berhasil Penuh'
                            : it.syncedNamaFormat && !it.replacedNama && !it.replacedJabatan
                              ? '✓ Format Diselaraskan'
                              : '✓ Sebagian'}
                        </span>
                      ) : it.status === 'sudah_template' ? (
                        <span className="pill">Sudah Template</span>
                      ) : (
                        <span className="pill warn">Perlu Cek Manual</span>
                      )}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {it.status === 'berhasil' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          {it.replacedNama && (
                            <span>
                              <b>Nama:</b> <span style={{ opacity: 0.75 }}>{it.oldNama || '(kosong)'}</span> →{' '}
                              <code>{'{nama}'}</code>
                            </span>
                          )}
                          {it.replacedJabatan && (
                            <span>
                              <b>Jabatan:</b>{' '}
                              <span style={{ opacity: 0.75 }}>{it.oldJabatan || '(kosong)'}</span> →{' '}
                              <code>{'{jabatan}'}</code>
                            </span>
                          )}
                          {it.syncedNamaFormat && it.pejabatFormat && (
                            <span style={{ fontSize: 11.5, color: 'var(--ac)' }}>
                              Format <code>{'{nama}'}</code> ikuti Pejabat ({it.pejabatFormat.detectedName}):{' '}
                              <b>
                                {[
                                  it.pejabatFormat.allCaps ? 'KAPSLOK' : 'Normal',
                                  it.pejabatFormat.bold ? 'Bold' : 'Reguler',
                                ].join(' · ')}
                              </b>
                            </span>
                          )}
                        </div>
                      ) : (
                        <span style={{ opacity: 0.8 }}>{it.reason || '-'}</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {it.docxBytes && (
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                          onClick={() => {
                            const blob = new Blob([it.docxBytes!.slice().buffer], {
                              type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                            })
                            downloadBlob(blob, it.outputFileName)
                          }}
                        >
                          <IconDownload size={13} />
                          <span>Unduh</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="row editor-sticky-actions" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {canManage ? (
              <button
                type="button"
                className="btn"
                disabled={isBusy || counts.selected === 0 || !apiBaseUrl}
                onClick={() => void handleSaveSelectedToR2()}
              >
                Simpan yang Terpilih ke Server ({counts.selected} berkas)
              </button>
            ) : (
              <span style={{ fontSize: 12, opacity: 0.75 }}>
                Hanya Administrator yang dapat menyimpan template ke server.
              </span>
            )}
            {items.length > 0 && (
              <button
                type="button"
                className="btn o"
                disabled={isBusy}
                onClick={() => {
                  setItems([])
                  setStatusMsg('')
                  setLastSavedFolder('')
                }}
              >
                Bersihkan Daftar
              </button>
            )}
          </div>

          {lastSavedFolder && (
            <button
              type="button"
              className="btn p"
              onClick={() => goTo('dokumen-cv')}
            >
              Buka Halaman CV →
            </button>
          )}
        </div>
      </div>
        </div>
      ) : (
        <div key="templatizer-mode-invoice" style={{ display: 'contents' }}>
          <div className="card pad" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <b>1. Pilih Sumber Dokumen Invoice</b>
                <div style={{ fontSize: 12, opacity: 0.75, marginTop: 2 }}>
                  Mendukung surat jadi (<code>.doc</code> / <code>.docx</code>), workbook Excel (<code>.xlsx</code> dengan rumus tetap aman), Folder, atau <code>.zip</code>.
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  key="inv-files-input"
                  ref={invFilesInputRef}
                  type="file"
                  accept=".doc,.docx,.xlsx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleSelectInvFiles}
                />
                <button
                  type="button"
                  className="btn"
                  title="Pilih berkas Word (.doc/.docx) atau Excel (.xlsx)"
                  disabled={isBusy}
                  onClick={() => invFilesInputRef.current?.click()}
                >
                  <IconFileDoc size={14} />
                  <span>Pilih Berkas (.doc / .docx / .xlsx)</span>
                </button>

                <input
                  key="inv-folder-input"
                  ref={(el) => {
                    invFolderInputRef.current = el
                    if (el) {
                      el.setAttribute('webkitdirectory', '')
                      el.setAttribute('directory', '')
                    }
                  }}
                  type="file"
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleSelectInvFolder}
                />
                <input
                  key="inv-zip-input"
                  ref={invZipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  style={{ display: 'none' }}
                  onChange={handleSelectInvZip}
                />
                <OverflowMenuButton
                  title="Sumber impor lainnya"
                  ariaLabel="Sumber impor lainnya"
                  disabled={isBusy}
                  items={[
                    {
                      id: 'inv-pick-folder',
                      label: 'Pilih Folder',
                      icon: <IconUpload size={14} />,
                      disabled: isBusy,
                      onClick: () => invFolderInputRef.current?.click(),
                    },
                    {
                      id: 'inv-pick-zip',
                      label: 'Pilih Arsip (.zip)',
                      icon: <IconUpload size={14} />,
                      disabled: isBusy,
                      onClick: () => invZipInputRef.current?.click(),
                    },
                  ]}
                />
              </div>
            </div>

            <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 220px', minWidth: 200 }}>
                <label htmlFor="invTplDocType" style={{ fontSize: 12 }}>
                  Jenis Surat Invoice
                </label>
                <select
                  id="invTplDocType"
                  value={invDocType}
                  disabled={isBusy}
                  onChange={(e) => setInvDocType(e.target.value as InvoiceTemplateDocType)}
                >
                  <option value="auto">Deteksi Otomatis</option>
                  <option value="perjanjian">Surat Perjanjian Sewa</option>
                  <option value="pembayaran">Surat Permohonan Pembayaran</option>
                  <option value="pho">Surat Permohonan PHO</option>
                </select>
              </div>
              <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                <label htmlFor="invTplTargetFolder" style={{ fontSize: 12 }}>
                  Nama Folder Tujuan (di Halaman Invoice)
                </label>
                <input
                  id="invTplTargetFolder"
                  value={invTargetFolder}
                  onChange={(e) => setInvTargetFolder(e.target.value)}
                  placeholder="Contoh: Permohonan-Pembayaran / Perjanjian-Sewa / Permohonan-PHO"
                  disabled={isBusy}
                />
              </div>
            </div>

            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label
                className="row"
                style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', userSelect: 'none' }}
              >
                <input
                  type="checkbox"
                  checked={invReplaceHeaderImg}
                  onChange={(e) => setInvReplaceHeaderImg(e.target.checked)}
                  disabled={isBusy}
                />
                <span>Ganti gambar kop surat di bagian atas menjadi {'{%header}'}</span>
              </label>
              <label
                className="row"
                style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', userSelect: 'none' }}
              >
                <input
                  type="checkbox"
                  checked={invOverwriteExisting}
                  onChange={(e) => setInvOverwriteExisting(e.target.checked)}
                  disabled={isBusy}
                />
                <span>Timpa berkas jika nama file sudah ada di folder tujuan</span>
              </label>
            </div>

            {invStatusMsg && (
              <div
                style={{
                  fontSize: 12.5,
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'var(--surface-2, rgba(37, 99, 235, 0.08))',
                  border: '1px solid var(--bd)',
                }}
              >
                {invStatusMsg}
              </div>
            )}
          </div>

          <div className="card pad" style={{ gap: 12, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>2. Hasil Pemindaian Templatizer Invoice ({invCounts.total} berkas)</b>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn ${invFilterTab === 'semua' ? '' : 'o'}`}
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => setInvFilterTab('semua')}
                >
                  Semua ({invCounts.total})
                </button>
                <button
                  type="button"
                  className={`btn ${invFilterTab === 'berhasil' ? '' : 'o'}`}
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => setInvFilterTab('berhasil')}
                >
                  Berhasil ({invCounts.berhasil})
                </button>
                <button
                  type="button"
                  className={`btn ${invFilterTab === 'sudah_template' ? '' : 'o'}`}
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => setInvFilterTab('sudah_template')}
                >
                  Sudah Template ({invCounts.sudahTemplate})
                </button>
                <button
                  type="button"
                  className={`btn ${invFilterTab === 'cek_manual' ? '' : 'o'}`}
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => setInvFilterTab('cek_manual')}
                >
                  Perlu Cek Manual ({invCounts.cekManual})
                </button>
              </div>
            </div>

            <div className="scroll" style={{ flex: 1, minHeight: 220, maxHeight: '48vh', overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 38, textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label="Pilih semua berhasil"
                        checked={
                          invCounts.selected > 0 &&
                          invCounts.selected === invItems.filter((i) => i.docxBytes).length
                        }
                        onChange={(e) => {
                          const checked = e.target.checked
                          setInvItems((prev) =>
                            prev.map((it) => (it.docxBytes ? { ...it, selected: checked } : it))
                          )
                        }}
                        disabled={invItems.length === 0 || isBusy}
                      />
                    </th>
                    <th>Nama Berkas</th>
                    <th style={{ width: 165 }}>Status</th>
                    <th>Detail Perubahan Placeholder</th>
                    <th style={{ width: 110, textAlign: 'right' }}>Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredInvItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: 28, opacity: 0.7 }}>
                        {invItems.length === 0
                          ? 'Belum ada berkas dipindai. Pilih berkas .doc/.docx, folder, atau arsip .zip di atas.'
                          : 'Tidak ada berkas pada filter ini.'}
                      </td>
                    </tr>
                  ) : (
                    filteredInvItems.map((it) => (
                      <tr key={it.id}>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={it.selected}
                            disabled={!it.docxBytes || isBusy}
                            onChange={(e) => {
                              const checked = e.target.checked
                              setInvItems((prev) =>
                                prev.map((row) => (row.id === it.id ? { ...row, selected: checked } : row))
                              )
                            }}
                          />
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{it.outputFileName}</div>
                          <div className="row" style={{ gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
                            <span className="pill" style={{ fontSize: 10.5 }}>
                              {it.fileKind === 'xlsx'
                                ? 'Excel (.xlsx)'
                                : formatInvoiceDocTypeLabel(it.detectedType)}
                            </span>
                            {it.fileKind === 'xlsx' && (it.protectedFormulaCount ?? 0) > 0 && (
                              <span style={{ fontSize: 11, opacity: 0.75 }}>
                                {it.protectedFormulaCount} rumus aman
                              </span>
                            )}
                            {it.convertedFromDoc && (
                              <span style={{ fontSize: 11, opacity: 0.7 }}>
                                Dikonversi dari <code>.doc</code>
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          {it.savedToR2 ? (
                            <span className="pill ok">Tersimpan</span>
                          ) : it.status === 'berhasil' ? (
                            <span className="pill ok">✓ {it.replacements.length} placeholder</span>
                          ) : it.status === 'sudah_template' ? (
                            <span className="pill">Sudah Template</span>
                          ) : (
                            <span className="pill warn">Perlu Cek Manual</span>
                          )}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {it.status === 'berhasil' ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              {it.replacements.slice(0, 6).map((rep, idx) => (
                                <span key={`${rep.placeholder}-${idx}`}>
                                  <b>{rep.label}:</b>{' '}
                                  <span style={{ opacity: 0.75 }}>{rep.oldValue}</span> →{' '}
                                  <code>{rep.placeholder}</code>
                                </span>
                              ))}
                              {it.replacements.length > 6 && (
                                <span style={{ fontSize: 11, opacity: 0.75 }}>
                                  +{it.replacements.length - 6} placeholder lainnya (
                                  {it.detectedPlaceholders.slice(0, 5).join(', ')}…)
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ opacity: 0.8 }}>{it.reason || '-'}</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {it.docxBytes && (
                            <button
                              type="button"
                              className="btn o"
                              style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                              onClick={() => {
                                const mime =
                                  it.fileKind === 'xlsx'
                                    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                                    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                const blob = new Blob([it.docxBytes!.slice().buffer], { type: mime })
                                downloadBlob(blob, it.outputFileName)
                              }}
                            >
                              <IconDownload size={13} />
                              <span>Unduh</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="row editor-sticky-actions" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {canManage ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={isBusy || invCounts.selected === 0 || !apiBaseUrl}
                    onClick={() => void handleSaveSelectedInvoiceToR2()}
                  >
                    Simpan yang Terpilih ke Server ({invCounts.selected} berkas)
                  </button>
                ) : (
                  <span style={{ fontSize: 12, opacity: 0.75 }}>
                    Hanya Administrator yang dapat menyimpan template ke server.
                  </span>
                )}
                {invItems.length > 0 && (
                  <button
                    type="button"
                    className="btn o"
                    disabled={isBusy}
                    onClick={() => {
                      setInvItems([])
                      setInvStatusMsg('')
                      setInvLastSavedFolder('')
                    }}
                  >
                    Bersihkan Daftar
                  </button>
                )}
              </div>

              {invLastSavedFolder && (
                <button
                  type="button"
                  className="btn p"
                  onClick={() => goTo('dokumen-invoice')}
                >
                  Buka Halaman Invoice →
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <UploadProgressModal progress={progress} onCancel={cancelActiveJob} />
    </section>
  )
}
