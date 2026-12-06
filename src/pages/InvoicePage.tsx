// Halaman Mandiri Khusus Dokumen Invoice & Spreadsheet Excel (#dokumen-invoice).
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
  parseInvoiceExcelFile,
  type ParsedInvoiceWorkbook,
} from '../invoiceSpreadsheetParser'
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

const STORAGE_INV_VALUES_KEY = 'sidandi_invoice_values_v1'

function buildInitialInvoiceFolders(): FolderMap {
  return {}
}

export default function InvoicePage({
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

  const [invFolders, setInvFolders] = useState<FolderMap>(() => buildInitialInvoiceFolders())
  const folderNames = useMemo(() => Object.keys(invFolders), [invFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_INV_VALUES_KEY)
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })

  const [workbook, setWorkbook] = useState<ParsedInvoiceWorkbook | null>(null)
  const [selectedSheet, setSelectedSheet] = useState('')
  const [selectedRowIdx, setSelectedRowIdx] = useState(0)
  const [isBatchGenerating, setIsBatchGenerating] = useState(false)
  const [loadingDocx, setLoadingDocx] = useState(false)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const excelInputRef = useRef<HTMLInputElement>(null)

  const project = projects[projectIndex] ?? projects[0]
  const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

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
    () => (selectedFolder ? invFolders[selectedFolder] ?? [] : []),
    [invFolders, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length > 0 && !fileList.some((f) => f.url === selectedFileUrl)) {
      setSelectedFileUrl(fileList[0].url)
    }
  }, [fileList, selectedFileUrl])

  const activeFile = fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0]

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_INV_VALUES_KEY, JSON.stringify(values))
    } catch {
      // Abaikan
    }
  }, [values])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'invoice') return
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
        const invSection = tree?.Invoice ?? tree?.invoice ?? tree?.INVOICE
        if (invSection && typeof invSection === 'object') {
          const mapped: FolderMap = {}
          for (const [fName, items] of Object.entries(invSection)) {
            mapped[fName] = (Array.isArray(items) ? items : []).map((it: TemplateFileItem) => ({
              ...it,
              url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
            }))
          }
          clearTemplateCache()
          setInvFolders(mapped)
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

  useEffect(() => {
    if (!active || !activeFile?.url) return

    let cancelled = false
    let objectUrl: string | null = null
    const abortController = new AbortController()

    const timer = setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: values.no_kwitansi || values.nomor || '',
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
          objectUrl = URL.createObjectURL(pdfBlob)
          setPdfPreviewUrl(objectUrl)
          return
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
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [active, activeFile?.url, project, tanggalPanjang, values, apiBaseUrl, authToken])

  const activeRows = useMemo(() => {
    if (!workbook || !selectedSheet) return []
    return workbook.rowsBySheet[selectedSheet] ?? []
  }, [workbook, selectedSheet])

  async function handleImportExcel(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const parsed = await parseInvoiceExcelFile(file)
      setWorkbook(parsed)
      const firstSheet =
        parsed.sheetNames.find((s) => (parsed.rowsBySheet[s]?.length ?? 0) > 0) ??
        parsed.sheetNames[0] ??
        ''
      setSelectedSheet(firstSheet)
      setSelectedRowIdx(0)
      const agg = parsed.aggregatedBySheet[firstSheet] ?? {}
      const row0 = parsed.rowsBySheet[firstSheet]?.[0]?.placeholders ?? {}
      setValues((prev) => ({ ...prev, ...agg, ...row0 }))
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membaca file Excel')
    } finally {
      e.target.value = ''
    }
  }

  async function handleBatchGenerateZip() {
    if (!activeFile?.url || activeRows.length === 0) return
    setIsBatchGenerating(true)
    try {
      const items: Array<{ filename: string; blob: Blob }> = []
      const agg = workbook?.aggregatedBySheet[selectedSheet] ?? {}
      for (const row of activeRows) {
        const merged = { ...values, ...agg, ...row.placeholders }
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: merged.no_kwitansi || merged.nomor || '',
          customValues: merged,
        })
        const blob = await renderDocx(activeFile.url, data, 0)
        const safeName = (
          row.placeholders.nama ||
          row.placeholders.uraian ||
          row.placeholders.no_kwitansi ||
          `Baris_${row.rowIndex}`
        ).replace(/[/\\?%*:|"<>]/g, '-')
        items.push({ filename: `${activeFile.name} - ${safeName}.docx`, blob })
      }
      const zipBlob = await createZipFromBlobs(items)
      downloadBlob(zipBlob, `${activeFile.name} - ${selectedSheet} (${activeRows.length} file).zip`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Batch Invoice ZIP · ${activeFile.name}`,
        detail: `Mengekspor ${activeRows.length} baris dari sheet "${selectedSheet}".`,
      })
    } finally {
      setIsBatchGenerating(false)
    }
  }

  async function handleUploadTemplate(e: ChangeEvent<HTMLInputElement>) {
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
            'X-Jenis': encodeURIComponent('Invoice'),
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

  function applyInvTreeFromServer(tree: Record<string, FolderMap> | undefined, preferredFolder?: string) {
    const invSection = tree?.Invoice ?? tree?.invoice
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
  }

  async function handleRenameInvFolder() {
    if (!canManage || !apiBaseUrl || !selectedFolder) return
    const nextName = window.prompt('Masukkan nama folder Invoice baru:', selectedFolder)?.trim()
    if (!nextName || nextName === selectedFolder) return
    try {
      const res = await fetch(`${apiBaseUrl}/api/templates/rename-folder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ jenis: 'Invoice', oldFolder: selectedFolder, newFolder: nextName }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      applyInvTreeFromServer(data?.tree, data?.newFolder || nextName)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama Folder Invoice',
        detail: `${selectedFolder} -> ${data?.newFolder || nextName}`,
      })
    } catch (err) {
      window.alert(`Gagal ganti nama folder Invoice: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleRenameInvFile() {
    if (!canManage || !apiBaseUrl || !selectedFolder || !activeFile) return
    const currentBase = activeFile.fileName.replace(/\.docx$/i, '')
    const nextName = window.prompt('Masukkan nama file Invoice baru (tanpa/dengan .docx):', currentBase)?.trim()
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
          jenis: 'Invoice',
          folder: selectedFolder,
          oldFileName: activeFile.fileName,
          newFileName: nextName,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      applyInvTreeFromServer(data?.tree, selectedFolder)
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ubah Nama File Invoice',
        detail: `${selectedFolder}/${activeFile.fileName} -> ${data?.newFileName || nextName}`,
      })
    } catch (err) {
      window.alert(`Gagal ganti nama file Invoice: ${err instanceof Error ? err.message : 'Error'}`)
    }
  }

  async function handleDownloadDocx() {
    if (!activeFile?.url) return
    setLoadingDocx(true)
    try {
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: values.no_kwitansi || values.nomor || '',
        customValues: values,
      })
      const blob = await renderDocx(activeFile.url, data, 0)
      downloadBlob(blob, `${activeFile.name}.docx`)
      void archiveGeneratedDocx({
        title: activeFile.name,
        docType: 'Invoice',
        fileName: `${activeFile.name}.docx`,
        blob,
        authToken: session?.token,
        apiBaseUrl,
      }).catch(() => {})
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh Invoice (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen invoice dari folder "${selectedFolder}".`,
      })
    } finally {
      setLoadingDocx(false)
    }
  }

  return (
    <section id="dokumen-invoice" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dokumen Invoice &amp; Keuangan</h1>
          <div className="sub">Buat kwitansi, slip gaji, dan dokumen keuangan dari data Excel.</div>
        </div>
      </div>

      <div className="cols">
        <div className="card pad">
          <b>1. Template Invoice &amp; Data Spreadsheet</b>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="invFolder" style={{ marginBottom: 0 }}>Folder Invoice</label>
              {canManage && apiBaseUrl && selectedFolder && (
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => void handleRenameInvFolder()}
                >
                  Ubah Nama
                </button>
              )}
            </div>
            <select
              id="invFolder"
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder Invoice)</option>
              ) : (
                folderNames.map((f) => (
                  <option key={f} value={f}>
                    {f} ({invFolders[f]?.length ?? 0} file)
                  </option>
                ))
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
                      onClick={() => void handleRenameInvFile()}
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
                  >
                    Impor
                  </button>
                </div>
              )}
            </div>
            <select
              id="invFile"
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
                Impor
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
              </>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {placeholders.map((key) => (
              <div key={key}>
                <label htmlFor={`inv-${key}`} style={{ fontSize: 12 }}>
                  {key.replace(/[_-]+/g, ' ')}
                </label>
                <input
                  id={`inv-${key}`}
                  value={values[key] ?? ''}
                  onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              </div>
            ))}
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={handleDownloadDocx}
              disabled={loadingDocx || !activeFile}
            >
              <IconDownload />
              <span>{loadingDocx ? 'Membuat...' : 'Simpan DOCX (.docx)'}</span>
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
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <b>2. Pratinjau Dokumen Invoice</b>
            <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
          </div>
          <div className="preview-stage">
            <PreviewLoadingOverlay visible={isRenderingPreview} />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {pdfPreviewUrl ? (
                <iframe
                  src={`${pdfPreviewUrl}#toolbar=1&navpanes=0&view=FitH`}
                  title="Pratinjau PDF Invoice"
                  style={{ width: '100%', height: 640, border: 'none', display: 'block' }}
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