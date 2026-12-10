// Halaman Smart Tender Bundle Builder (Fase 1 — Bundle Tenaga Ahli, Gate BDL-3)
// Pola acuan: <No>. <Jabatan> (<Keahlian>) - <Nama Tenaga Ahli>
// Hybrid: konversi .docx -> .pdf bertahap (max 2 paralel via L2 R2 cache), merge pdf-lib + Bookmarks & ZIP di browser.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Employee, Project } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { PageHeader } from '../components/ui/PageHeader'
import { useToast } from '../components/toastContext'
import { IconDownload, IconPlus, IconTrash, IconUpload } from '../components/ActionIcons'
import { downloadBlob } from '../docx'
import { fetchServerPdfPreviewBlob, resolvePreviewServerBase } from '../previewPdfServer'
import { fetchArchiveList, type ArchiveDocumentItem } from '../archiveClient'
import {
  fetchEmployeeDocPdfBytes,
  listEmployeeDocs,
  uploadEmployeeDocPdf,
  type EmployeeDocItem,
} from '../employeeDocsClient'
import { parseCvExpertFolderPath } from '../features/cv/cvBatchStorage'
import {
  buildStructuredTenderZip,
  convertDocxBatchThrottled,
  formatDataDiriFileName,
  formatExpertBundleFolderName,
  formatRefBundleFileName,
  formatTtdFileName,
  mergePdfsWithBookmarks,
  runBundlePreFlightCheck,
  type BundleReferenceDoc,
  type ExpertBundleItem,
  type MergePdfSection,
} from '../features/bundle/tenderBundleEngine'

interface TemplateFileRef {
  name: string
  fileName: string
  url: string
}

interface TtdListItem {
  name: string
  key: string
  url: string
}

interface ExpertDraftRow {
  id: string
  employeeId: string
  employeeName: string
  jabatan: string
  keahlian: string
  drhSource: 'archive' | 'local' | ''
  drhArchiveId: string
  drhLocalName: string
  drhLocalBytes: Uint8Array | null
  drhLocalIsPdf: boolean
  dataDiriSource: 'r2' | 'local' | ''
  dataDiriR2Docs: EmployeeDocItem[]
  dataDiriR2Key: string
  dataDiriLocalName: string
  dataDiriLocalBytes: Uint8Array | null
  refCvFolder: string
  refLocalFiles: Array<{ id: string; name: string; bytes: Uint8Array; isPdf: boolean }>
  ttdKey: string
}

interface Props {
  active: boolean
  projects?: Project[]
  employees?: Employee[]
  session: AuthSession
  activeCompanyId?: string
  onLogActivity?: (entry: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
}

function makeRowId(): string {
  return `bdl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export default function BundleTenderPage({
  active,
  projects = [],
  employees = [],
  session,
  activeCompanyId = '',
  onLogActivity,
}: Props) {
  const toast = useToast()
  const authToken = session?.token ?? ''
  const apiBaseUrl = useMemo(() => resolvePreviewServerBase(), [])

  const [selectedProjectIdx, setSelectedProjectIdx] = useState(0)
  const [customBundleTitle, setCustomBundleTitle] = useState('')
  const [sizeLimitMb, setSizeLimitMb] = useState<number>(10)
  const [includeToc, setIncludeToc] = useState(true)
  const [includeMergedInZip, setIncludeMergedInZip] = useState(true)

  const [rows, setRows] = useState<ExpertDraftRow[]>([])
  const [archiveDocs, setArchiveDocs] = useState<ArchiveDocumentItem[]>([])
  const [cvFolders, setCvFolders] = useState<Record<string, TemplateFileRef[]>>({})
  const [ttdItems, setTtdItems] = useState<TtdListItem[]>([])
  const [loadingSources, setLoadingSources] = useState(false)

  const [exportingMode, setExportingMode] = useState<'zip' | 'pdf' | null>(null)
  const [exportProgressText, setExportProgressText] = useState('')
  const [exportProgressPct, setExportProgressPct] = useState(0)
  const [exportWarnings, setExportWarnings] = useState<string[]>([])
  const [uploadingEmpDocRowId, setUploadingEmpDocRowId] = useState<string | null>(null)
  const exportAbortRef = useRef<AbortController | null>(null)

  const activeProject = projects[selectedProjectIdx] ?? projects[0]
  const effectiveBundleTitle =
    customBundleTitle.trim() || activeProject?.nama || 'Paket Dokumen Tenaga Ahli'

  // Reset draft saat ganti perusahaan (isolasi tenant sisi UI)
  const prevCompanyRef = useRef(activeCompanyId)
  useEffect(() => {
    if (prevCompanyRef.current && prevCompanyRef.current !== activeCompanyId) {
      setRows([])
      setExportWarnings([])
    }
    prevCompanyRef.current = activeCompanyId
  }, [activeCompanyId])

  const loadServerSources = useCallback(async () => {
    if (!active || !apiBaseUrl) return
    setLoadingSources(true)
    const headers: Record<string, string> = {
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
    }
    try {
      const [archList, tplRes, ttdRes] = await Promise.all([
        fetchArchiveList({ authToken, apiBaseUrl }).catch(() => []),
        fetch(`${apiBaseUrl}/api/templates`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`${apiBaseUrl}/api/ttd/list`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ])
      setArchiveDocs(archList)

      const cvBranch = tplRes?.CV ?? tplRes?.cv ?? {}
      const mappedCv: Record<string, TemplateFileRef[]> = {}
      if (cvBranch && typeof cvBranch === 'object') {
        for (const [folder, list] of Object.entries(cvBranch as Record<string, TemplateFileRef[]>)) {
          mappedCv[folder] = (Array.isArray(list) ? list : []).map((it) => ({
            ...it,
            url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
          }))
        }
      }
      setCvFolders(mappedCv)
      setTtdItems(Array.isArray(ttdRes?.items) ? ttdRes.items : [])
    } finally {
      setLoadingSources(false)
    }
  }, [active, apiBaseUrl, authToken, activeCompanyId])

  useEffect(() => {
    void loadServerSources()
  }, [loadServerSources])

  const cvFolderNames = useMemo(() => Object.keys(cvFolders).sort(), [cvFolders])

  function addExpertRow() {
    setRows((prev) => [
      ...prev,
      {
        id: makeRowId(),
        employeeId: '',
        employeeName: '',
        jabatan: prev.length === 0 ? 'Ketua Tim' : 'Tenaga Ahli',
        keahlian: '',
        drhSource: '',
        drhArchiveId: '',
        drhLocalName: '',
        drhLocalBytes: null,
        drhLocalIsPdf: false,
        dataDiriSource: '',
        dataDiriR2Docs: [],
        dataDiriR2Key: '',
        dataDiriLocalName: '',
        dataDiriLocalBytes: null,
        refCvFolder: '',
        refLocalFiles: [],
        ttdKey: '',
      },
    ])
  }

  function updateRow(id: string, patch: Partial<ExpertDraftRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  function moveRow(index: number, delta: -1 | 1) {
    setRows((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.length) return prev
      const copy = [...prev]
      const [moved] = copy.splice(index, 1)
      copy.splice(target, 0, moved!)
      return copy
    })
  }

  function removeRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id))
  }

  async function handleSelectEmployeeForRow(rowId: string, empId: string) {
    const emp = employees.find((e) => String(e.id) === empId)
    if (!emp) {
      updateRow(rowId, { employeeId: '', employeeName: '', dataDiriR2Docs: [], dataDiriR2Key: '' })
      return
    }
    const lowerName = emp.nama.trim().toLowerCase()
    // Cocokkan folder CV khusus tenaga ahli ini (Level 1 = nama tenaga ahli)
    const matchedCvFolder =
      cvFolderNames.find((f) => parseCvExpertFolderPath(f).expertName.toLowerCase() === lowerName) || ''
    // Cocokkan TTD PNG jika ada
    const matchedTtd =
      ttdItems.find((t) => t.name.toLowerCase().includes(lowerName) || lowerName.includes(t.name.toLowerCase()))?.key || ''

    updateRow(rowId, {
      employeeId: String(emp.id),
      employeeName: emp.nama,
      keahlian: emp.jabatan || '',
      refCvFolder: matchedCvFolder,
      ttdKey: matchedTtd,
    })

    // Muat Data <Nama>.pdf statis dari R2 EmployeeDocs
    try {
      const docs = await listEmployeeDocs({ employeeId: String(emp.id), authToken, apiBaseUrl })
      updateRow(rowId, {
        dataDiriR2Docs: docs,
        ...(docs.length > 0 ? { dataDiriSource: 'r2', dataDiriR2Key: docs[0]!.key } : {}),
      })
    } catch {
      // Abaikan jika gagal memuat daftar dokumen statis
    }
  }

  async function handleSaveLocalDataDiriToR2(row: ExpertDraftRow) {
    if (!row.employeeId || !row.dataDiriLocalBytes) {
      toast.warning('Pilih pegawai dan berkas PDF lokal terlebih dahulu.')
      return
    }
    setUploadingEmpDocRowId(row.id)
    try {
      const targetFileName = formatDataDiriFileName(row.employeeName || row.employeeId)
      const uploaded = await uploadEmployeeDocPdf({
        employeeId: row.employeeId,
        fileName: targetFileName,
        file: row.dataDiriLocalBytes,
        authToken,
        apiBaseUrl,
      })
      const refreshed = await listEmployeeDocs({ employeeId: row.employeeId, authToken, apiBaseUrl })
      updateRow(row.id, {
        dataDiriR2Docs: refreshed.length > 0 ? refreshed : [uploaded],
        dataDiriSource: 'r2',
        dataDiriR2Key: uploaded.key,
      })
      toast.success(`"${uploaded.fileName}" tersimpan permanen di profil pegawai (R2).`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan PDF ke profil pegawai.')
    } finally {
      setUploadingEmpDocRowId(null)
    }
  }

  // Bangun model estimasi Pre-Flight Check secara reaktif (tanpa unduh biner)
  const preFlightModel = useMemo<ExpertBundleItem[]>(() => {
    return rows.map((row, idx) => {
      const archDoc = row.drhSource === 'archive' ? archiveDocs.find((a) => a.id === row.drhArchiveId) : undefined
      const r2DataDoc =
        row.dataDiriSource === 'r2' ? row.dataDiriR2Docs.find((d) => d.key === row.dataDiriR2Key) : undefined
      const cvRefFiles = row.refCvFolder ? cvFolders[row.refCvFolder] ?? [] : []

      const refs: BundleReferenceDoc[] = [
        ...cvRefFiles.map((f, i) => ({
          id: `cvref-${i}-${f.url}`,
          title: f.name,
          fileName: f.fileName,
          estimatedBytes: 380 * 1024, // estimasi rata-rata 380 KB/PDF referensi
        })),
        ...row.refLocalFiles.map((lf) => ({
          id: lf.id,
          title: lf.name.replace(/\.(pdf|docx)$/i, ''),
          fileName: lf.name,
          ...(lf.isPdf ? { pdfBytes: lf.bytes } : { docxBytes: lf.bytes }),
        })),
      ]

      return {
        id: row.id,
        orderNo: idx + 1,
        jabatan: row.jabatan,
        keahlian: row.keahlian,
        employeeId: row.employeeId,
        employeeName: row.employeeName,
        drhDocxBytes:
          row.drhSource === 'local' && !row.drhLocalIsPdf
            ? row.drhLocalBytes
            : archDoc
              ? new Uint8Array(Math.min(16, Math.max(4, archDoc.fileSize || 4)))
              : null,
        drhPdfBytes: row.drhSource === 'local' && row.drhLocalIsPdf ? row.drhLocalBytes : null,
        drhEstimatedBytes: archDoc ? Math.max(archDoc.fileSize || 250 * 1024, 250 * 1024) : undefined,
        dataDiriPdfName:
          row.dataDiriSource === 'local'
            ? row.dataDiriLocalName
            : r2DataDoc?.fileName || formatDataDiriFileName(row.employeeName),
        dataDiriPdfBytes: row.dataDiriSource === 'local' ? row.dataDiriLocalBytes : null,
        dataDiriEstimatedBytes: r2DataDoc ? r2DataDoc.size : undefined,
        references: refs,
      }
    })
  }, [rows, archiveDocs, cvFolders])

  const preFlight = useMemo(
    () => runBundlePreFlightCheck(preFlightModel, { sizeLimitMb }),
    [preFlightModel, sizeLimitMb]
  )

  async function hydrateExpertsAndConvertPdfs(signal: AbortSignal): Promise<ExpertBundleItem[]> {
    const authHeaders: Record<string, string> = {
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
    }

    const hydrated: ExpertBundleItem[] = []
    const docxJobs: Array<{
      label: string
      docxBytes: Uint8Array
      assign: (pdfBytes: Uint8Array) => void
    }> = []

    setExportProgressText('Mengunduh berkas sumber dari server…')
    setExportProgressPct(10)

    for (let i = 0; i < rows.length; i++) {
      if (signal.aborted) throw new DOMException('Dibatalkan', 'AbortError')
      const row = rows[i]!
      const folderLabel = formatExpertBundleFolderName({
        orderNo: i + 1,
        jabatan: row.jabatan,
        keahlian: row.keahlian,
        employeeName: row.employeeName,
      })

      const item: ExpertBundleItem = {
        id: row.id,
        orderNo: i + 1,
        jabatan: row.jabatan,
        keahlian: row.keahlian,
        employeeId: row.employeeId,
        employeeName: row.employeeName,
        references: [],
      }

      // 1. DRH / CV Utama
      if (row.drhSource === 'archive' && row.drhArchiveId) {
        // Ambil PDF langsung dari /api/archive/:id/preview (memanfaatkan L1/L2 R2 Cache) + DOCX jika author/approved
        const pdfRes = await fetch(`${apiBaseUrl}/api/archive/${encodeURIComponent(row.drhArchiveId)}/preview`, {
          headers: authHeaders,
          signal,
        })
        if (pdfRes.ok) {
          item.drhPdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
        }
        const dlRes = await fetch(`${apiBaseUrl}/api/archive/${encodeURIComponent(row.drhArchiveId)}/download`, {
          headers: authHeaders,
          signal,
        }).catch(() => null)
        if (dlRes?.ok) {
          item.drhDocxBytes = new Uint8Array(await dlRes.arrayBuffer())
        }
      } else if (row.drhSource === 'local' && row.drhLocalBytes) {
        if (row.drhLocalIsPdf) {
          item.drhPdfBytes = row.drhLocalBytes
        } else {
          item.drhDocxBytes = row.drhLocalBytes
          docxJobs.push({
            label: `${folderLabel}.docx`,
            docxBytes: row.drhLocalBytes,
            assign: (pdf) => {
              item.drhPdfBytes = pdf
            },
          })
        }
      }

      // 2. Data Identitas Statis (Data <Nama>.pdf)
      if (row.dataDiriSource === 'local' && row.dataDiriLocalBytes) {
        item.dataDiriPdfName = row.dataDiriLocalName || formatDataDiriFileName(row.employeeName)
        item.dataDiriPdfBytes = row.dataDiriLocalBytes
      } else if (row.dataDiriSource === 'r2' && row.dataDiriR2Key && row.employeeId) {
        const bytes = await fetchEmployeeDocPdfBytes({
          employeeId: row.employeeId,
          key: row.dataDiriR2Key,
          authToken,
          apiBaseUrl,
          signal,
        })
        const meta = row.dataDiriR2Docs.find((d) => d.key === row.dataDiriR2Key)
        item.dataDiriPdfName = meta?.fileName || formatDataDiriFileName(row.employeeName)
        item.dataDiriPdfBytes = bytes
      }

      // 3. TTD PNG
      if (row.ttdKey) {
        const ttdRes = await fetch(`${apiBaseUrl}/api/ttd/file?key=${encodeURIComponent(row.ttdKey)}`, {
          headers: authHeaders,
          signal,
        }).catch(() => null)
        if (ttdRes?.ok) {
          item.ttdPngName = formatTtdFileName(row.employeeName)
          item.ttdPngBytes = new Uint8Array(await ttdRes.arrayBuffer())
        }
      }

      // 4. Referensi Kerja dari folder CV server
      const cvRefFiles = row.refCvFolder ? cvFolders[row.refCvFolder] ?? [] : []
      for (const f of cvRefFiles) {
        if (signal.aborted) throw new DOMException('Dibatalkan', 'AbortError')
        const res = await fetch(f.url, { headers: authHeaders, signal }).catch(() => null)
        if (!res?.ok) continue
        const buf = new Uint8Array(await res.arrayBuffer())
        const refEntry: BundleReferenceDoc = {
          id: f.url,
          title: f.name,
          fileName: f.fileName,
          docxBytes: buf,
        }
        item.references.push(refEntry)
        docxJobs.push({
          label: f.name,
          docxBytes: buf,
          assign: (pdf) => {
            refEntry.pdfBytes = pdf
          },
        })
      }

      // 5. Referensi Kerja dari attach lokal
      for (const lf of row.refLocalFiles) {
        const refEntry: BundleReferenceDoc = {
          id: lf.id,
          title: lf.name.replace(/\.(pdf|docx)$/i, ''),
          fileName: lf.name,
          ...(lf.isPdf ? { pdfBytes: lf.bytes } : { docxBytes: lf.bytes }),
        }
        item.references.push(refEntry)
        if (!lf.isPdf) {
          docxJobs.push({
            label: lf.name,
            docxBytes: lf.bytes,
            assign: (pdf) => {
              refEntry.pdfBytes = pdf
            },
          })
        }
      }

      hydrated.push(item)
    }

    // Konversi bertahap (max 2 paralel) via /api/preview-pdf (memanfaatkan L1/L2 R2 cache)
    if (docxJobs.length > 0) {
      const converted = await convertDocxBatchThrottled(
        docxJobs,
        async (docxBytes, sig) => {
          const blob = new Blob([docxBytes.slice().buffer], {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          })
          const pdfBlob = await fetchServerPdfPreviewBlob(apiBaseUrl, blob, authToken, sig)
          return pdfBlob ? new Uint8Array(await pdfBlob.arrayBuffer()) : null
        },
        {
          concurrency: 2,
          signal,
          onProgress: ({ completed, total, currentLabel }) => {
            const pct = 15 + Math.round((completed / Math.max(1, total)) * 65)
            setExportProgressPct(pct)
            setExportProgressText(`Mengonversi PDF (${completed}/${total}): ${currentLabel}…`)
          },
        }
      )

      const convWarnings: string[] = []
      for (const r of converted) {
        if (r.pdfBytes) {
          r.job.assign(r.pdfBytes)
        } else {
          convWarnings.push(`Gagal mengonversi "${r.job.label}" ke PDF (${r.error || 'server tidak merespons'}).`)
        }
      }
      if (convWarnings.length > 0) {
        setExportWarnings((prev) => [...prev, ...convWarnings])
      }
    }

    return hydrated
  }

  async function handleExport(mode: 'zip' | 'pdf') {
    if (!preFlight.canExport || exportingMode) return
    exportAbortRef.current?.abort()
    const controller = new AbortController()
    exportAbortRef.current = controller

    setExportingMode(mode)
    setExportWarnings([])
    setExportProgressPct(5)
    setExportProgressText('Mempersiapkan paket bundle…')

    try {
      const hydrated = await hydrateExpertsAndConvertPdfs(controller.signal)
      if (controller.signal.aborted) return

      setExportProgressPct(85)
      if (mode === 'zip') {
        setExportProgressText('Menyusun arsip ZIP terstruktur…')
        const { zipBytes, warnings } = await buildStructuredTenderZip({
          experts: hydrated,
          projectName: activeProject?.nama,
          includeToc,
          includeMergedPdfPerExpert: includeMergedInZip,
        })
        if (warnings.length > 0) setExportWarnings((prev) => [...prev, ...warnings])
        const outBlob = new Blob([zipBytes.slice().buffer], { type: 'application/zip' })
        downloadBlob(outBlob, `${effectiveBundleTitle} (Bundle).zip`)
        toast.success(`ZIP Bundle berhasil dibuat (${(zipBytes.byteLength / (1024 * 1024)).toFixed(2)} MB).`)
      } else {
        setExportProgressText('Menggabungkan PDF & menyusun Bookmarks…')
        const sections: MergePdfSection[] = []
        for (const exp of hydrated) {
          const folderLabel = formatExpertBundleFolderName({
            orderNo: exp.orderNo,
            jabatan: exp.jabatan,
            keahlian: exp.keahlian,
            employeeName: exp.employeeName,
          })
          const children: Array<{ title: string; fileName: string; pdfBytes: Uint8Array }> = []
          if (exp.dataDiriPdfBytes) {
            children.push({
              title: exp.dataDiriPdfName || formatDataDiriFileName(exp.employeeName),
              fileName: exp.dataDiriPdfName || formatDataDiriFileName(exp.employeeName),
              pdfBytes: exp.dataDiriPdfBytes,
            })
          }
          for (const ref of exp.references) {
            if (ref.pdfBytes) {
              children.push({
                title: ref.title,
                fileName: `${ref.title}.pdf`,
                pdfBytes: ref.pdfBytes,
              })
            }
          }
          sections.push({
            title: folderLabel,
            fileName: `${folderLabel}.pdf`,
            pdfBytes: exp.drhPdfBytes ?? new Uint8Array(0),
            children,
          })
        }

        const merged = await mergePdfsWithBookmarks(sections, {
          includeToc,
          bundleTitle: effectiveBundleTitle,
          projectName: activeProject?.nama,
        })
        if (merged.warnings.length > 0) setExportWarnings((prev) => [...prev, ...merged.warnings])
        const outBlob = new Blob([merged.pdfBytes.slice().buffer], { type: 'application/pdf' })
        downloadBlob(outBlob, `${effectiveBundleTitle} (Merged).pdf`)
        toast.success(
          `Merged PDF berhasil dibuat (${merged.totalPages} halaman, ${merged.bookmarkCount} bookmarks).`
        )
      }

      setExportProgressPct(100)
      onLogActivity?.({
        category: 'dokumen',
        action: `Export Bundle Tender (${mode.toUpperCase()})`,
        detail: `${effectiveBundleTitle} — ${hydrated.length} tenaga ahli.`,
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        toast.info('Proses export bundle dibatalkan.')
      } else {
        toast.error(err instanceof Error ? err.message : 'Gagal membuat paket bundle.')
      }
    } finally {
      setExportingMode(null)
      setExportProgressText('')
      setExportProgressPct(0)
    }
  }

  return (
    <section className={`page${active ? ' on' : ''}`} id="p-bundle-tender">
      <PageHeader
        title="Bundle Tender (Tenaga Ahli)"
        subtitle="Susun paket dokumen final 1-klik: ZIP folder terstruktur atau 1 file Merged PDF dengan Bookmarks, memanfaatkan L2 R2 PDF Cache."
        actions={
          <button
            type="button"
            className="btn o"
            onClick={() => void loadServerSources()}
            disabled={loadingSources || Boolean(exportingMode)}
          >
            {loadingSources ? 'Memuat sumber…' : 'Segarkan Sumber'}
          </button>
        }
      />

      <div className="cols">
        {/* Kolom Kiri: Pengaturan Paket & Daftar Tenaga Ahli */}
        <div className="card pad" style={{ gap: 14 }}>
          <div className="grid2">
            <label style={{ fontSize: 12 }}>
              Proyek / Paket
              <select
                value={selectedProjectIdx}
                onChange={(e) => setSelectedProjectIdx(Number(e.target.value))}
              >
                {projects.length === 0 ? (
                  <option value={0}>(Belum ada data proyek)</option>
                ) : (
                  projects.map((p, idx) => (
                    <option key={p.id ?? idx} value={idx}>
                      {p.nama}
                    </option>
                  ))
                )}
              </select>
            </label>
            <label style={{ fontSize: 12 }}>
              Nama Paket Output (Opsional)
              <input
                value={customBundleTitle}
                onChange={(e) => setCustomBundleTitle(e.target.value)}
                placeholder={activeProject?.nama || 'Contoh: Paket Geoteknik 2026'}
              />
            </label>
          </div>

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <b>Daftar Tenaga Ahli ({rows.length} posisi)</b>
            <button
              type="button"
              className="btn"
              onClick={addExpertRow}
              disabled={Boolean(exportingMode)}
            >
              <IconPlus size={14} />
              <span>Tambah Tenaga Ahli</span>
            </button>
          </div>

          {rows.length === 0 ? (
            <div className="preview-empty-prompt" style={{ minHeight: 180 }}>
              <div className="preview-empty-title">Belum Ada Posisi Tenaga Ahli</div>
              <div className="preview-empty-desc">
                Klik <strong>Tambah Tenaga Ahli</strong> untuk menyusun struktur folder bernomor (
                <code>01. Ketua Tim (Ahli Geoteknik) - Nama</code>) beserta Data Diri PDF dan Referensi Kerja.
              </div>
            </div>
          ) : (
            <div className="bundle-expert-list">
              {rows.map((row, idx) => {
                const folderPreview = formatExpertBundleFolderName({
                  orderNo: idx + 1,
                  jabatan: row.jabatan,
                  keahlian: row.keahlian,
                  employeeName: row.employeeName || 'Nama Tenaga Ahli',
                })
                const cvRefCount = row.refCvFolder ? (cvFolders[row.refCvFolder]?.length ?? 0) : 0
                return (
                  <div key={row.id} className="bundle-expert-card">
                    <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13, color: 'var(--ac)' }}>{folderPreview}</strong>
                      <div className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 8px', minHeight: 'auto', fontSize: 11.5 }}
                          disabled={idx === 0 || Boolean(exportingMode)}
                          onClick={() => moveRow(idx, -1)}
                          title="Pindah ke atas"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 8px', minHeight: 'auto', fontSize: 11.5 }}
                          disabled={idx === rows.length - 1 || Boolean(exportingMode)}
                          onClick={() => moveRow(idx, 1)}
                          title="Pindah ke bawah"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="btn o"
                          style={{ padding: '2px 8px', minHeight: 'auto', fontSize: 11.5, color: 'var(--err)' }}
                          disabled={Boolean(exportingMode)}
                          onClick={() => removeRow(row.id)}
                          title="Hapus posisi"
                        >
                          <IconTrash size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="grid2">
                      <label style={{ fontSize: 11.5 }}>
                        Tenaga Ahli
                        <select
                          value={row.employeeId}
                          onChange={(e) => void handleSelectEmployeeForRow(row.id, e.target.value)}
                        >
                          <option value="">-- Pilih Tenaga Ahli --</option>
                          {employees.map((e) => (
                            <option key={e.id} value={String(e.id)}>
                              {e.nama}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label style={{ fontSize: 11.5 }}>
                        Jabatan / Posisi
                        <input
                          value={row.jabatan}
                          onChange={(e) => updateRow(row.id, { jabatan: e.target.value })}
                          placeholder="Ketua Tim / Ahli..."
                        />
                      </label>
                    </div>

                    <div className="grid2">
                      <label style={{ fontSize: 11.5 }}>
                        Keahlian (Opsional)
                        <input
                          value={row.keahlian}
                          onChange={(e) => updateRow(row.id, { keahlian: e.target.value })}
                          placeholder="Ahli Geoteknik / Ahli Jalan..."
                        />
                      </label>
                      <label style={{ fontSize: 11.5 }}>
                        Tanda Tangan (.png, Opsional)
                        <select
                          value={row.ttdKey}
                          onChange={(e) => updateRow(row.id, { ttdKey: e.target.value })}
                        >
                          <option value="">(Tanpa file TTD terpisah)</option>
                          {ttdItems.map((t) => (
                            <option key={t.key} value={t.key}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {/* Slot 1: DRH / CV Utama */}
                    <div className="bundle-slot-box">
                      <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>1. Dokumen CV / DRH Utama (Wajib)</span>
                        <label className="btn o" style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5, cursor: 'pointer' }}>
                          <IconUpload size={12} />
                          <span>Attach Lokal (.docx/.pdf)</span>
                          <input
                            type="file"
                            accept=".docx,.pdf"
                            style={{ display: 'none' }}
                            onChange={async (e) => {
                              const file = e.target.files?.[0]
                              e.target.value = ''
                              if (!file) return
                              const bytes = new Uint8Array(await file.arrayBuffer())
                              updateRow(row.id, {
                                drhSource: 'local',
                                drhArchiveId: '',
                                drhLocalName: file.name,
                                drhLocalBytes: bytes,
                                drhLocalIsPdf: file.name.toLowerCase().endsWith('.pdf'),
                              })
                            }}
                          />
                        </label>
                      </div>
                      <select
                        value={row.drhSource === 'archive' ? row.drhArchiveId : ''}
                        onChange={(e) =>
                          updateRow(row.id, {
                            drhSource: e.target.value ? 'archive' : '',
                            drhArchiveId: e.target.value,
                            drhLocalBytes: null,
                            drhLocalName: '',
                          })
                        }
                      >
                        <option value="">-- Pilih dari Arsip SiDANDI --</option>
                        {archiveDocs.map((a) => (
                          <option key={a.id} value={a.id}>
                            [{a.docType}] {a.title} ({a.fileName})
                          </option>
                        ))}
                      </select>
                      {row.drhSource === 'local' && row.drhLocalName && (
                        <div className="sub" style={{ fontSize: 11.5 }}>
                          Berkas lokal terpilih: <b>{row.drhLocalName}</b>
                        </div>
                      )}
                    </div>

                    {/* Slot 2: Data <Nama>.pdf (R2 EmployeeDocs atau Lokal Override) */}
                    <div className="bundle-slot-box">
                      <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>
                          2. {formatDataDiriFileName(row.employeeName || 'Pegawai')} (KTP/NPWP/Ijazah/SKK)
                        </span>
                        <div className="row" style={{ gap: 6 }}>
                          <label className="btn o" style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5, cursor: 'pointer' }}>
                            <IconUpload size={12} />
                            <span>Pilih PDF Lokal</span>
                            <input
                              type="file"
                              accept=".pdf,application/pdf"
                              style={{ display: 'none' }}
                              onChange={async (e) => {
                                const file = e.target.files?.[0]
                                e.target.value = ''
                                if (!file) return
                                const bytes = new Uint8Array(await file.arrayBuffer())
                                updateRow(row.id, {
                                  dataDiriSource: 'local',
                                  dataDiriLocalName: file.name,
                                  dataDiriLocalBytes: bytes,
                                })
                              }}
                            />
                          </label>
                          {row.dataDiriSource === 'local' && row.dataDiriLocalBytes && row.employeeId && (
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5 }}
                              disabled={uploadingEmpDocRowId === row.id}
                              onClick={() => void handleSaveLocalDataDiriToR2(row)}
                            >
                              {uploadingEmpDocRowId === row.id ? 'Menyimpan…' : 'Simpan ke Profil (R2)'}
                            </button>
                          )}
                        </div>
                      </div>
                      {row.dataDiriR2Docs.length > 0 && (
                        <select
                          value={row.dataDiriSource === 'r2' ? row.dataDiriR2Key : ''}
                          onChange={(e) =>
                            updateRow(row.id, {
                              dataDiriSource: e.target.value ? 'r2' : '',
                              dataDiriR2Key: e.target.value,
                            })
                          }
                        >
                          <option value="">-- Pilih dari Profil Pegawai (R2) --</option>
                          {row.dataDiriR2Docs.map((d) => (
                            <option key={d.key} value={d.key}>
                              {d.fileName} ({(d.size / (1024 * 1024)).toFixed(2)} MB)
                            </option>
                          ))}
                        </select>
                      )}
                      {row.dataDiriSource === 'local' && row.dataDiriLocalName && (
                        <div className="sub" style={{ fontSize: 11.5 }}>
                          Override lokal: <b>{row.dataDiriLocalName}</b> (
                          {((row.dataDiriLocalBytes?.byteLength || 0) / (1024 * 1024)).toFixed(2)} MB)
                        </div>
                      )}
                    </div>

                    {/* Slot 3: Sub-folder Ref/ (Hasil CV R2 + Attach Lokal) */}
                    <div className="bundle-slot-box">
                      <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>
                          3. Sub-folder Ref/ → {formatRefBundleFileName(row.employeeName || 'Pegawai')} (
                          {cvRefCount + row.refLocalFiles.length} berkas)
                        </span>
                        <label className="btn o" style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5, cursor: 'pointer' }}>
                          <IconUpload size={12} />
                          <span>+ Tambah File Ref (.pdf/.docx)</span>
                          <input
                            type="file"
                            accept=".pdf,.docx"
                            multiple
                            style={{ display: 'none' }}
                            onChange={async (e) => {
                              const list = Array.from(e.target.files || [])
                              e.target.value = ''
                              if (list.length === 0) return
                              const added = await Promise.all(
                                list.map(async (f) => ({
                                  id: makeRowId(),
                                  name: f.name,
                                  bytes: new Uint8Array(await f.arrayBuffer()),
                                  isPdf: f.name.toLowerCase().endsWith('.pdf'),
                                }))
                              )
                              updateRow(row.id, { refLocalFiles: [...row.refLocalFiles, ...added] })
                            }}
                          />
                        </label>
                      </div>
                      <select
                        value={row.refCvFolder}
                        onChange={(e) => updateRow(row.id, { refCvFolder: e.target.value })}
                      >
                        <option value="">-- Pilih Folder Hasil CV (R2) --</option>
                        {cvFolderNames.map((f) => (
                          <option key={f} value={f}>
                            {f} ({cvFolders[f]?.length ?? 0} file)
                          </option>
                        ))}
                      </select>
                      {row.refLocalFiles.length > 0 && (
                        <div className="sub" style={{ fontSize: 11.5 }}>
                          +{row.refLocalFiles.length} berkas referensi lokal ditambahkan.{' '}
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '1px 6px', minHeight: 'auto', fontSize: 11 }}
                            onClick={() => updateRow(row.id, { refLocalFiles: [] })}
                          >
                            Reset Lokal
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Kolom Kanan: Pre-Flight Check & Export 1-Klik */}
        <div className="card pad" style={{ gap: 14 }}>
          <b>Pre-Flight Check & Export 1-Klik</b>

          <div className="grid2">
            <label style={{ fontSize: 12 }}>
              Batas Ukuran Portal Tender
              <select value={sizeLimitMb} onChange={(e) => setSizeLimitMb(Number(e.target.value))}>
                <option value={10}>10 MB (Standar SPSE)</option>
                <option value={25}>25 MB (Batas Besar)</option>
              </select>
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, justifyContent: 'center', fontSize: 12 }}>
              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={includeToc} onChange={(e) => setIncludeToc(e.target.checked)} />
                <span>Sertakan 00_Daftar_Isi.pdf</span>
              </label>
              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeMergedInZip}
                  onChange={(e) => setIncludeMergedInZip(e.target.checked)}
                />
                <span>Sertakan Merged PDF di dalam ZIP</span>
              </label>
            </div>
          </div>

          {/* Ringkasan Metrik Pre-Flight */}
          <div className="bundle-preflight-box">
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5 }}>
              <span>Estimasi Ukuran Paket</span>
              <strong style={{ color: preFlight.exceedsSizeLimit ? 'var(--err)' : 'var(--ok)' }}>
                {preFlight.estimatedTotalMb} MB / {preFlight.sizeLimitMb} MB
              </strong>
            </div>
            <div className="bundle-size-bar">
              <div
                className={`bundle-size-fill${preFlight.exceedsSizeLimit ? ' is-over' : ''}`}
                style={{
                  width: `${Math.min(100, Math.round((preFlight.estimatedTotalMb / Math.max(1, preFlight.sizeLimitMb)) * 100))}%`,
                }}
              />
            </div>
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, color: 'var(--mut)' }}>
              <span>PDF Siap: <b>{preFlight.readyPdfCount}</b></span>
              <span>Perlu Konversi Server: <b>{preFlight.needsConversionCount}</b> (~{preFlight.estimatedConvertSec}d)</span>
            </div>
          </div>

          {preFlight.missingRequired.length > 0 && (
            <div className="dok-callout err" style={{ fontSize: 12 }}>
              <b>Syarat Wajib Belum Lengkap:</b>
              <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
                {preFlight.missingRequired.map((issue, idx) => (
                  <li key={idx}>
                    <b>{issue.expertLabel}:</b> {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preFlight.warnings.length > 0 && (
            <div className="preview-dirty-banner" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <b>Catatan Pre-Flight:</b>
              <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                {preFlight.warnings.map((w, idx) => (
                  <li key={idx}>
                    <b>{w.expertLabel}:</b> {w.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {exportingMode && (
            <div className="bundle-preflight-box">
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <span>{exportProgressText || 'Memproses…'}</span>
                <strong>{exportProgressPct}%</strong>
              </div>
              <div className="bundle-size-bar">
                <div className="bundle-size-fill" style={{ width: `${exportProgressPct}%` }} />
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn o"
                  style={{ minHeight: 26, padding: '0 10px', fontSize: 11.5 }}
                  onClick={() => exportAbortRef.current?.abort()}
                >
                  Batalkan
                </button>
              </div>
            </div>
          )}

          {exportWarnings.length > 0 && (
            <div className="preview-dirty-banner" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <b>Peringatan Export (Berkas Dilewati):</b>
              <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                {exportWarnings.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn p"
              disabled={!preFlight.canExport || Boolean(exportingMode)}
              onClick={() => void handleExport('pdf')}
            >
              <IconDownload size={14} />
              <span>{exportingMode === 'pdf' ? 'Menggabungkan PDF…' : 'Unduh Merged PDF (+ Bookmarks)'}</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={!preFlight.canExport || Boolean(exportingMode)}
              onClick={() => void handleExport('zip')}
            >
              <IconDownload size={14} />
              <span>{exportingMode === 'zip' ? 'Membuat ZIP…' : 'Unduh ZIP Folder Terstruktur'}</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
