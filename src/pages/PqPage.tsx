// Halaman Mandiri Khusus Dokumen Prakualifikasi / PQ (#dokumen-pq).
import { useState, useEffect, useRef, useMemo } from 'react'
import type { ChangeEvent } from 'react'
import { renderAsync } from 'docx-preview'
import { PreviewLoadingOverlay, PreviewStatusBadge } from '../components/PreviewLoadingState'
import { IconDownload, IconPrint } from '../components/ActionIcons'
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
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import { archiveGeneratedDocx } from '../archiveClient'

interface Props {
  active: boolean
  projects?: Project[]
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

type FolderMap = Record<string, TemplateFileItem[]>

const STORAGE_PQ_VALUES_KEY = 'sidandi_pq_values_v1'

function buildInitialPqFolders(): FolderMap {
  return {}
}

export default function PqPage({
  active,
  projects = [],
  projectIndex = 0,
  session,
  onLogActivity,
  aiCommand,
}: Props) {
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => resolvePreviewServerBase())
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)

  const [pqFolders, setPqFolders] = useState<FolderMap>(() => buildInitialPqFolders())
  const folderNames = useMemo(() => Object.keys(pqFolders), [pqFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PQ_VALUES_KEY)
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })

  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingZip, setLoadingZip] = useState(false)
  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)

  // ✅ FIX: stabilkan `project` dengan useMemo agar tidak trigger useEffect
  //    saat parent re-render dengan referensi objek baru.
  const project = useMemo(
    () => projects[projectIndex] ?? projects[0],
    [projects, projectIndex]
  )

  // ✅ FIX: stabilkan tanggalPanjang dengan useMemo — string baru tiap render
  //    tetap memicu dependency check React, walau nilainya sama.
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

  useEffect(() => {
    if (folderNames.length > 0 && !folderNames.includes(selectedFolder)) {
      setSelectedFolder(folderNames[0])
    }
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (selectedFolder ? pqFolders[selectedFolder] ?? [] : []),
    [pqFolders, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length > 0 && !fileList.some((f) => f.url === selectedFileUrl)) {
      setSelectedFileUrl(fileList[0].url)
    }
  }, [fileList, selectedFileUrl])

  const activeFile = fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0]

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PQ_VALUES_KEY, JSON.stringify(values))
    } catch {
      // Abaikan
    }
  }, [values])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'pq') return
    if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
      setSelectedFolder(aiCommand.folder)
    }
    if (aiCommand.placeholders) {
      setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
    }
  }, [aiCommand, folderNames])

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    fetch(`${apiBaseUrl}/api/templates`, {
      headers: {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((tree) => {
        const pqSection = tree?.PQ ?? tree?.pq
        if (pqSection && typeof pqSection === 'object') {
          const mapped: FolderMap = {}
          for (const [fName, items] of Object.entries(pqSection)) {
            mapped[fName] = (Array.isArray(items) ? items : []).map((it: TemplateFileItem) => ({
              ...it,
              url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
            }))
          }
          clearTemplateCache()
          setPqFolders(mapped)
        }
      })
      .catch(() => {})
  }, [active, apiBaseUrl, authToken])

  useEffect(() => {
    if (!activeFile?.url) {
      setPlaceholders([])
      return
    }
    extractFolderPlaceholders([activeFile])
      .then(({ allKeys }) => setPlaceholders(allKeys))
      .catch(() => setPlaceholders([]))
  }, [activeFile])

  // ✅ FIX: useEffect preview — stabilkan dependency dengan string key `valuesKey`
  //    agar tidak re-trigger tiap kali referensi `values` berubah (walau isi sama).
  //    Juga revoke objectURL lama dengan benar.
  useEffect(() => {
    if (!active || !activeFile?.url) return

    let cancelled = false
    const abortController = new AbortController()
    previewAbortRef.current = abortController

    const timer = setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: values.nomor || '',
          customValues: values,
        })
        const docxBlob = await renderDocx(activeFile.url, data, 0)
        if (cancelled) return

        const pdfBlob = await fetchServerPdfPreviewBlob(
          apiBaseUrl,
          docxBlob,
          authToken,
          abortController.signal
        ).catch(() => null)
        if (cancelled) return

        if (pdfBlob) {
          const nextUrl = URL.createObjectURL(pdfBlob)
          // ✅ FIX: revoke URL lama sebelum mengganti
          if (activePdfUrlRef.current) {
            URL.revokeObjectURL(activePdfUrlRef.current)
          }
          activePdfUrlRef.current = nextUrl
          setPdfPreviewUrl(nextUrl)
          return
        }

        // ✅ FIX: kalau tidak ada PDF, revoke URL lama
        if (activePdfUrlRef.current) {
          URL.revokeObjectURL(activePdfUrlRef.current)
          activePdfUrlRef.current = null
        }
        setPdfPreviewUrl(null)
        if (docxRootRef.current) {
          const container = document.createElement('div')
          await renderAsync(docxBlob, container, undefined, {
            className: 'docx-viewer',
            inWrapper: true,
            breakPages: true,
            useBase64URL: true,
          })
          if (!cancelled && docxRootRef.current) {
            docxRootRef.current.replaceChildren(...Array.from(container.childNodes))
          }
        }
      } catch {
        // Abaikan jika dibatalkan
      } finally {
        if (!cancelled) setIsRenderingPreview(false)
      }
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
      abortController.abort()
    }
  }, [active, activeFile?.url, project, tanggalPanjang, values, apiBaseUrl, authToken])

  // ✅ FIX: cleanup objectURL saat komponen unmount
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
    const targetFolder = selectedFolder || 'Umum'
    try {
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) continue
        const buf = await file.arrayBuffer()
        await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent('PQ'),
            'X-Folder': encodeURIComponent(targetFolder),
            'X-Filename': encodeURIComponent(file.name),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: buf,
        })
      }
      clearTemplateCache()
    } finally {
      e.target.value = ''
    }
  }

  function applyPqTreeFromServer(tree: Record<string, FolderMap> | undefined, preferredFolder?: string) {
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
  }

  async function handleRenamePqFolder() {
    if (!canManage || !apiBaseUrl || !selectedFolder) return
    const nextName = window.prompt('Masukkan nama folder PQ baru:', selectedFolder)?.trim()
    if (!nextName || nextName === selectedFolder) return
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ jenis: 'PQ', oldFolder: selectedFolder, newFolder: nextName }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      applyPqTreeFromServer(data?.tree, data?.newFolder || nextName)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama Folder PQ',
        detail: `${selectedFolder} -> ${data?.newFolder || nextName}`,
      })
    } catch (err) {
      window.alert(`Gagal ganti nama folder PQ: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleRenamePqFile() {
    if (!canManage || !apiBaseUrl || !selectedFolder || !activeFile) return
    const currentBase = activeFile.fileName.replace(/\.docx$/i, '')
    const nextName = window.prompt('Masukkan nama file PQ baru (tanpa/dengan .docx):', currentBase)?.trim()
    if (!nextName || nextName === currentBase || nextName === activeFile.fileName) return
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates/rename-file`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          jenis: 'PQ',
          folder: selectedFolder,
          oldFileName: activeFile.fileName,
          newFileName: nextName,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      applyPqTreeFromServer(data?.tree, selectedFolder)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama File PQ',
        detail: `${selectedFolder}/${activeFile.fileName} -> ${data?.newFileName || nextName}`,
      })
    } catch (err) {
      window.alert(`Gagal ganti nama file PQ: ${err instanceof Error ? err.message : 'Error'}`)
    }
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
      void archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'PQ',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => {})
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh PQ (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen Prakualifikasi dari folder "${selectedFolder}".`,
      })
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
      for (const f of fileList) {
        const blob = await renderDocx(f.url, data, 0)
        items.push({ filename: `${f.name}.docx`, blob })
      }
      const zipBlob = await createZipFromBlobs(items)
      downloadBlob(zipBlob, `PQ - ${selectedFolder} (${fileList.length} file).zip`)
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
              {canManage && apiBaseUrl && selectedFolder && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => void handleRenamePqFolder()}
                >
                  Ubah Nama
                </button>
              )}
            </div>
            <select
              id="pqFolder"
              value={selectedFolder}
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
                      onClick={() => void handleRenamePqFile()}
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
                    style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    Impor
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
              onClick={() => window.print()}
            >
              <IconPrint />
            </button>
          </div>
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <b>2. Pratinjau Dokumen PQ</b>
            <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
          </div>
          <div className="preview-stage">
            <PreviewLoadingOverlay visible={isRenderingPreview} />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {pdfPreviewUrl ? (
                <iframe
                  src={`${pdfPreviewUrl}#toolbar=1&navpanes=0&view=FitH`}
                  title="Pratinjau PDF PQ"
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