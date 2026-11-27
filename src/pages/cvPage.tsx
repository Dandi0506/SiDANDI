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

type FolderMap = Record<string, TemplateFileItem[]>

const STORAGE_CV_VALUES_KEY = 'sidandi_cv_values_v1'

const BUNDLED_CV_URLS = import.meta.glob('/public/templates/**/*.docx', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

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

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>(() =>
    loadExtendedEmployeesFromStorage()
  )

  const [cvFolders, setCvFolders] = useState<FolderMap>(() => buildInitialCvFolders())
  const folderNames = useMemo(() => Object.keys(cvFolders), [cvFolders])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('')
  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_CV_VALUES_KEY)
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })

  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingZip, setLoadingZip] = useState(false)
  const [importingArchive, setImportingArchive] = useState(false)
  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const archiveInputRef = useRef<HTMLInputElement>(null)

  const project = projects[projectIndex] ?? projects[0]
  const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

  // Gabungkan daftar pegawai dari props dan hasil baca PDF/DOCX di localStorage
  const quickFillEmployees = useMemo<Employee[]>(() => {
    const mapById = new Map<string, Employee>()
    for (const ext of extendedList) {
      mapById.set(String(ext.id), ext)
    }
    for (const emp of employees) {
      if (!mapById.has(String(emp.id))) {
        mapById.set(String(emp.id), emp)
      }
    }
    return Array.from(mapById.values())
  }, [employees, extendedList])

  const extendedById = useMemo(() => {
    const m = new Map<string, ExtendedEmployee>()
    for (const ext of extendedList) {
      m.set(String(ext.id), ext)
    }
    return m
  }, [extendedList])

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
    if (folderNames.length > 0 && !folderNames.includes(selectedFolder)) {
      setSelectedFolder(folderNames[0])
    }
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (selectedFolder ? cvFolders[selectedFolder] ?? [] : []),
    [cvFolders, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length > 0 && !fileList.some((f) => f.url === selectedFileUrl)) {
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
  }, [values])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'cv') return
    if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
      setSelectedFolder(aiCommand.folder)
    }
    if (aiCommand.placeholders && Object.keys(aiCommand.placeholders).length > 0) {
      setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
    }
  }, [aiCommand, folderNames])

  async function refreshCvTemplatesFromServer() {
    if (!apiBaseUrl) return
    const res = await fetch(`${apiBaseUrl}/api/templates`, {
      headers: {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    })
    const tree = res.ok ? await res.json() : null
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
    }
  }

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    refreshCvTemplatesFromServer().catch(() => {})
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
          objectUrl = URL.createObjectURL(pdfBlob)
          setPdfBlobData(pdfBlob)
          setPdfPreviewUrl(objectUrl)
          return
        }

        setPdfBlobData(null)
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
  }

  async function handleImportArchiveFolder(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !canManage || !apiBaseUrl) return

    const lowerName = file.name.toLowerCase()
    const baseFolderName =
      file.name.replace(/\.(zip|rar)$/i, '').trim() || 'Folder_Baru'

    setImportingArchive(true)
    try {
if (lowerName.endsWith('.zip')) {
  const buf = await file.arrayBuffer()
  const zip = new PizZip(buf)
  let firstCreatedFolder = ''
  let uploadedCount = 0
  const skippedFiles: string[] = []

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue
    const cleanPath = entryPath.replace(/\\/g, '/')
    const segments = cleanPath.split('/').filter(Boolean)
    if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue

    const fileName = segments[segments.length - 1]
    if (!fileName || fileName.startsWith('~$')) continue

    // Hanya izinkan file berekstensi .docx; abaikan .doc atau format lain
    if (!fileName.toLowerCase().endsWith('.docx')) {
      skippedFiles.push(fileName)
      continue
    }

    const targetFolder =
      segments.length >= 2 ? segments[segments.length - 2] : baseFolderName

    if (!firstCreatedFolder) firstCreatedFolder = targetFolder
    const docxArrayBuffer = entry.asArrayBuffer()

    await fetch(`${apiBaseUrl}/api/templates/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Jenis': encodeURIComponent('CV'),
        'X-Folder': encodeURIComponent(targetFolder),
        'X-Filename': encodeURIComponent(fileName),
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: docxArrayBuffer,
    })
    uploadedCount++
  }

  if (uploadedCount === 0) {
    alert(
      skippedFiles.length > 0
        ? `Tidak ada file .docx valid di dalam .zip. File non-.docx diabaikan: ${skippedFiles.join(', ')}`
        : 'Tidak ditemukan file .docx di dalam arsip .zip tersebut.'
    )
    return
  }

  await refreshCvTemplatesFromServer()
  if (firstCreatedFolder) setSelectedFolder(firstCreatedFolder)

  if (skippedFiles.length > 0) {
    alert(
      `Berhasil mengimpor ${uploadedCount} file .docx. File selain .docx diabaikan: ${skippedFiles.join(', ')}`
    )
  }

  onLogActivity?.({
    category: 'dokumen',
    action: `Impor Folder CV (.zip) · ${firstCreatedFolder || baseFolderName}`,
    detail: `Mengimpor ${uploadedCount} template .docx dari "${file.name}" (${skippedFiles.length} file non-.docx diabaikan).`,
  })
} else if (lowerName.endsWith('.rar')) {
        const buf = await file.arrayBuffer()
        const res = await fetch(`${apiBaseUrl}/api/templates/upload-archive`, {
          method: 'POST',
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

        if (!res.ok) {
          const msg = await res.text().catch(() => '')
          alert(
            msg ||
              'Server belum mendukung ekstraksi .rar. Gunakan .zip atau pasang 7-Zip/WinRAR di server.'
          )
          return
        }

        const result = await res.json().catch(() => ({}))
        await refreshCvTemplatesFromServer()
        setSelectedFolder(result.folder || baseFolderName)
        onLogActivity?.({
          category: 'dokumen',
          action: `Impor Folder CV (.rar) · ${result.folder || baseFolderName}`,
          detail: `Mengimpor arsip "${file.name}" ke folder CV.`,
        })
      }
    } finally {
      setImportingArchive(false)
      e.target.value = ''
    }
  }

  async function handleUploadCv(e: ChangeEvent<HTMLInputElement>) {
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
            'X-Jenis': encodeURIComponent('CV'),
            'X-Folder': encodeURIComponent(targetFolder),
            'X-Filename': encodeURIComponent(file.name),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: buf,
        })
      }
      await refreshCvTemplatesFromServer()
    } finally {
      e.target.value = ''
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
      onLogActivity?.({
        category: 'dokumen',
        action: `Unduh CV (.docx) · ${activeFile.name}`,
        detail: `Mengunduh file CV dari folder "${selectedFolder}".`,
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
      downloadBlob(zipBlob, `CV - ${selectedFolder} (${fileList.length} file).zip`)
    } finally {
      setLoadingZip(false)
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
    <section id="dokumen-cv" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dokumen CV Tenaga Ahli</h1>
          <div className="sub">Halaman mandiri khusus pembuatan &amp; pratinjau Curriculum Vitae personil.</div>
        </div>
      </div>

      <div className="cols">
        <div className="card pad">
          <b>1. Pilih Template &amp; Personil CV</b>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="cvFolder" style={{ marginBottom: 0 }}>Folder CV</label>
              {canManage && apiBaseUrl && (
                <>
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
                    disabled={importingArchive}
                  >
                    {importingArchive ? 'Mengimpor...' : '+ Folder (.zip/.rar)'}
                  </button>
                </>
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
                  >
                    + Impor .docx
                  </button>
                </>
              )}
            </div>
            <select
              id="cvFile"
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
    </section>
  )
}