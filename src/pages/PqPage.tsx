// Halaman Mandiri Khusus Dokumen Prakualifikasi / PQ (#dokumen-pq).
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import type { ChangeEvent } from 'react'
import { renderDocxHtmlFallback } from '../features/dokumen/docxPreviewPrep'
import {
  PreviewLoadingOverlay,
  PreviewModeToggle,
  PreviewStatusBadge,
  SafeFontsToggle,
} from '../components/PreviewLoadingState'
import { useSafeFontsPreference } from '../components/safeFontsHook'
import { usePreviewModePreference } from '../components/previewModeHook'
import { PdfCanvasPreview } from '../components/PdfCanvasPreview'
import { IconDownload, IconPrint } from '../components/ActionIcons'
import { PromptDialog, type PromptDialogState } from '../components/PromptDialog'
import { useToast } from '../components/toastContext'
import { printPreviewDocument } from '../printPreview'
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
import { makeUniqueZipEntryName } from '../invoiceSpreadsheetParser'
import {
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import { archiveGeneratedDocx } from '../archiveClient'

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

export default function PqPage({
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
  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()
  const [previewError, setPreviewError] = useState('')

  const [pqFolders, setPqFolders] = useState<FolderMap>({})
  const folderNames = useMemo(() => Object.keys(pqFolders), [pqFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>('')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>({})

  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingZip, setLoadingZip] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [promptState, setPromptState] = useState<PromptDialogState | null>(null)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const lastAppliedAiIdRef = useRef<string>('')

  const project = useMemo(
    () => projects[projectIndex] ?? projects[0],
    [projects, projectIndex]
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
    return folderNames[0] ?? ''
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (effectiveSelectedFolder ? pqFolders[effectiveSelectedFolder] ?? [] : []),
    [pqFolders, effectiveSelectedFolder]
  )

  const activeFile = useMemo(
    () => fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0],
    [fileList, selectedFileUrl]
  )

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'pq') return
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

  const applyPqTreeFromServer = useCallback(
    (tree: Record<string, FolderMap> | undefined, preferredFolder?: string) => {
      const pqSection = tree?.PQ ?? tree?.pq
      if (!pqSection || typeof pqSection !== 'object') return
      const mapped: FolderMap = {}
      for (const [fName, items] of Object.entries(pqSection)) {
        mapped[fName] = (Array.isArray(items) ? items : []).map((it: TemplateFileItem) => ({
          ...it,
          url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
        }))
      }
      clearTemplateCache()
      setPqFolders(mapped)
      if (preferredFolder && mapped[preferredFolder]) {
        setSelectedFolder(preferredFolder)
      }
    },
    [apiBaseUrl]
  )

  const fetchPqTemplates = useCallback(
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
      if (tree) applyPqTreeFromServer(tree)
    },
    [apiBaseUrl, authToken, activeCompanyId, applyPqTreeFromServer]
  )

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchPqTemplates(controller.signal).catch(() => {})
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, apiBaseUrl, fetchPqTemplates])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      if (!activeFile?.url) {
        if (!cancelled) setPlaceholders([])
        return
      }
      try {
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
  }, [activeFile])

  useEffect(() => {
    if (!active || !activeFile?.url) return

    let cancelled = false
    const abortController = new AbortController()
    previewAbortRef.current = abortController

    const timer = setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        setPreviewError('')
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: values.nomor || '',
          customValues: values,
        })
        const docxBlob = await renderDocx(activeFile.url, data, 0, { safeFonts })
        if (cancelled) return

        const pdfBlob =
          previewEngineMode === 'pdf'
            ? await fetchServerPdfPreviewBlob(
                apiBaseUrl,
                docxBlob,
                authToken,
                abortController.signal
              ).catch(() => null)
            : null
        if (cancelled) return

        if (pdfBlob) {
          const nextUrl = URL.createObjectURL(pdfBlob)
          if (activePdfUrlRef.current) {
            URL.revokeObjectURL(activePdfUrlRef.current)
          }
          activePdfUrlRef.current = nextUrl
          setPdfPreviewUrl(nextUrl)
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
      } catch (err) {
        if (!cancelled && !abortController.signal.aborted) {
          setPreviewError(err instanceof Error ? err.message : 'Gagal merender pratinjau dokumen PQ.')
        }
      } finally {
        if (!cancelled) setIsRenderingPreview(false)
      }
    }, previewEngineMode === 'instant' ? 260 : 850)

    return () => {
      cancelled = true
      clearTimeout(timer)
      abortController.abort()
    }
  }, [active, activeFile?.url, project, tanggalPanjang, values, apiBaseUrl, authToken, safeFonts, previewEngineMode])

  useEffect(() => {
    return () => {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
    }
  }, [])

  async function handleUploadPq(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl) return
    const targetFolder = effectiveSelectedFolder || 'Umum'
    setIsUploading(true)
    let uploadedCount = 0
    try {
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) {
          toast.warning(`Berkas "${file.name}" dilewati karena bukan format .docx.`)
          continue
        }
        const buf = await file.arrayBuffer()
        const res = await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent('PQ'),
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
        clearTemplateCache()
        await fetchPqTemplates()
        toast.success(`${uploadedCount} template PQ berhasil diunggah ke folder "${targetFolder}".`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunggah template PQ.')
    } finally {
      setIsUploading(false)
      e.target.value = ''
    }
  }

  function handleRenamePqFolder() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder) return
    const oldFolder = effectiveSelectedFolder
    setPromptState({
      title: 'Ubah Nama Folder PQ',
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
          body: JSON.stringify({ jenis: 'PQ', oldFolder, newFolder: nextName }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        applyPqTreeFromServer(data?.tree, data?.newFolder || nextName)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama Folder PQ',
          detail: `${oldFolder} -> ${data?.newFolder || nextName}`,
        })
        toast.success(`Folder berhasil diubah menjadi "${data?.newFolder || nextName}".`)
      },
    })
  }

  function handleRenamePqFile() {
    if (!canManage || !apiBaseUrl || !effectiveSelectedFolder || !activeFile) return
    const currentFolder = effectiveSelectedFolder
    const oldFileName = activeFile.fileName
    const currentBase = oldFileName.replace(/\.docx$/i, '')
    setPromptState({
      title: 'Ubah Nama File Template PQ',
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
            jenis: 'PQ',
            folder: currentFolder,
            oldFileName,
            newFileName: nextName,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `Gagal mengubah nama (kode ${res.status}).`)
        applyPqTreeFromServer(data?.tree, currentFolder)
        onLogActivity?.({
          category: 'dokumen',
          action: 'Ubah Nama File PQ',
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
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.nomor || '',
        customValues: values,
      })
      const blob = await renderDocx(activeFile.url, data, 0)
      downloadBlob(blob, `${activeFile.name}.docx`)
      const archived = await archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'PQ',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => null)
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh PQ (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen Prakualifikasi dari folder "${effectiveSelectedFolder}".`,
      })
      if (archived) {
        toast.success(`Dokumen "${activeFile.name}.docx" berhasil diunduh dan diarsipkan.`)
      } else {
        toast.warning(`Dokumen "${activeFile.name}.docx" terunduh, tetapi gagal tersimpan otomatis ke Arsip.`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat dokumen PQ.')
    } finally {
      setLoadingDocx(false)
    }
  }

  async function handleDownloadZip() {
    if (fileList.length === 0) return
    setLoadingZip(true)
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
        const blob = await renderDocx(f.url, data, 0)
        items.push({ filename: makeUniqueZipEntryName(`${f.name}.docx`, usedNames), blob })
      }
      const zipBlob = await createZipFromBlobs(items)
      downloadBlob(zipBlob, `PQ - ${effectiveSelectedFolder} (${fileList.length} file).zip`)
      toast.success(`Paket ZIP PQ (${fileList.length} file) berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat paket ZIP PQ.')
    } finally {
      setLoadingZip(false)
    }
  }

  return (
    <section id="dokumen-pq" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dokumen Prakualifikasi (PQ)</h1>
          <div className="sub">Susun dokumen kualifikasi dan administrasi tender.</div>
        </div>
      </div>

      <div className="cols">
        <div className="card pad">
          <b>1. Pilih Folder &amp; Dokumen PQ</b>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="pqFolder" style={{ marginBottom: 0 }}>Folder PQ</label>
              {canManage && apiBaseUrl && effectiveSelectedFolder && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={handleRenamePqFolder}
                >
                  Ubah Nama
                </button>
              )}
            </div>
            <select
              id="pqFolder"
              value={effectiveSelectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder PQ)</option>
              ) : (
                folderNames.map((f) => (
                  <option key={f} value={f}>
                    {f} ({pqFolders[f]?.length ?? 0} file)
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="pqFile" style={{ marginBottom: 0 }}>File Template PQ</label>
              {canManage && apiBaseUrl && (
                <div className="row" style={{ gap: 6 }}>
                  {activeFile && (
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleRenamePqFile}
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
                    onChange={handleUploadPq}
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
              id="pqFile"
              value={activeFile?.url ?? ''}
              onChange={(e) => setSelectedFileUrl(e.target.value)}
            >
              {fileList.map((f) => (
                <option key={f.url} value={f.url}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {placeholders.map((key) => (
              <div key={key}>
                <label htmlFor={`pq-${key}`} style={{ fontSize: 12 }}>
                  {key.replace(/[_-]+/g, ' ')}
                </label>
                <input
                  id={`pq-${key}`}
                  value={values[key] ?? ''}
                  onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder={`Masukkan ${key.replace(/[_-]+/g, ' ')}...`}
                />
              </div>
            ))}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={handleDownloadDocx}
              disabled={loadingDocx || !activeFile}
            >
              <IconDownload />
              <span>{loadingDocx ? 'Membuat...' : 'Simpan DOCX (.docx)'}</span>
            </button>
            {fileList.length > 1 && (
              <button
                type="button"
                className="btn o"
                onClick={handleDownloadZip}
                disabled={loadingZip}
              >
                {loadingZip ? 'Membuat ZIP...' : `Unduh Paket PQ (${fileList.length} file)`}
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
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <b>2. Pratinjau Dokumen PQ</b>
            <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <PreviewModeToggle />
              <SafeFontsToggle />
              <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
            </div>
          </div>
          {previewError && (
            <div className="alert err" role="alert" style={{ marginBottom: 8 }}>
              {previewError}
            </div>
          )}
          <div className="preview-stage">
            <PreviewLoadingOverlay visible={isRenderingPreview} hasContent={Boolean(pdfPreviewUrl)} />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {pdfPreviewUrl && (
                <PdfCanvasPreview pdfUrl={pdfPreviewUrl} title="Pratinjau PDF PQ" />
              )}
              <div ref={docxRootRef} style={{ display: pdfPreviewUrl ? 'none' : 'block' }} />
            </div>
          </div>
        </div>
      </div>

      <PromptDialog state={promptState} onClose={() => setPromptState(null)} />
    </section>
  )
}
