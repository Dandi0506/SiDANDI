// Sub-halaman Hasil CV: kumpulan dokumen hasil lokal (Satuan & Batch), edit revisi per dokumen, pratinjau, unduh ZIP, dan Simpan Semua.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Employee, Project } from '../../types'
import type { MasterJabatanItem } from '../../masterJabatanClient'
import {
  mergeEmployeeIntoValues,
  type ExtendedEmployee,
} from '../../cvEmployeeMapper'
import {
  buildData,
  createZipFromBlobs,
  downloadBlob,
  inspectTemplateNomorSurat,
  renderDocx,
} from '../../docx'
import { fetchServerPdfPreviewBlob } from '../../previewPdfServer'
import { renderDocxHtmlFallback } from '../dokumen/docxPreviewPrep'
import { archiveGeneratedDocx } from '../../archiveClient'
import { makeUniqueZipEntryName } from '../../invoiceSpreadsheetParser'
import { printPreviewDocument } from '../../printPreview'
import { PdfCanvasPreview } from '../../components/PdfCanvasPreview'
import {
  PreviewLoadingOverlay,
  PreviewModeToggle,
  PreviewStatusBadge,
  SafeFontsToggle,
} from '../../components/PreviewLoadingState'
import { useSafeFontsPreference } from '../../components/safeFontsHook'
import { usePreviewModePreference } from '../../components/previewModeHook'
import { ConfirmDialog, type ConfirmDialogState } from '../../components/ConfirmDialog'
import { IconDownload, IconPrint } from '../../components/ActionIcons'
import { useToast } from '../../components/toastContext'
import {
  applyJabatanToValues,
  buildCvExpertFolderPath,
  TEMPLATES_UPDATED_EVENT,
  type CvLocalResultItem,
} from './cvBatchStorage'

type CvResultFilter = 'semua' | 'dikerjakan' | 'selesai'

function formatCvDateTime(iso?: string): string {
  if (!iso) return '—'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return '—'
  return dt.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatCvRelativeTime(iso?: string): string {
  if (!iso) return ''
  const ts = new Date(iso).getTime()
  if (!Number.isFinite(ts)) return ''
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  if (diffMin < 1) return 'baru saja'
  if (diffMin < 60) return `${diffMin} mnt lalu`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} jam lalu`
  const diffDay = Math.floor(diffHour / 24)
  return `${diffDay} hari lalu`
}

interface CvResultsSubpageProps {
  active: boolean
  items: CvLocalResultItem[]
  project?: Project
  tanggalPanjang: string
  apiBaseUrl: string
  authToken: string
  activeCompanyId?: string
  employees: Employee[]
  extendedById: Map<string, ExtendedEmployee>
  masterJabatanItems: MasterJabatanItem[]
  onUpdateItem: (updated: CvLocalResultItem) => void
  onDeleteItem: (id: string) => void
  onClearAll: () => void
  onMarkSaved: (ids: string[]) => void
  onSaveArtifact: (folder: string, baseName: string, blob: Blob) => Promise<void>
  onBackToEditor: () => void
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
}

export function CvResultsSubpage({
  active,
  items,
  project,
  tanggalPanjang,
  apiBaseUrl,
  authToken,
  activeCompanyId = '',
  employees,
  extendedById,
  masterJabatanItems,
  onUpdateItem,
  onDeleteItem,
  onClearAll,
  onMarkSaved,
  onSaveArtifact,
  onBackToEditor,
  onLogActivity,
}: CvResultsSubpageProps) {
  const toast = useToast()
  const [selectedId, setSelectedId] = useState<string>(() => items[0]?.id ?? '')
  const [statusFilter, setStatusFilter] = useState<CvResultFilter>('semua')
  const [searchQuery, setSearchQuery] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editFileName, setEditFileName] = useState('')
  const [editEmployeeId, setEditEmployeeId] = useState('')
  const [editEmployeeName, setEditEmployeeName] = useState('')
  const [editJabatan, setEditJabatan] = useState('')
  const [editNomorSurat, setEditNomorSurat] = useState('')
  const [editOriginalNomorSurat, setEditOriginalNomorSurat] = useState('')
  const [editHasNomorPlaceholder, setEditHasNomorPlaceholder] = useState(false)
  const [editValues, setEditValues] = useState<Record<string, string>>({})
  const [editPlaceholders, setEditPlaceholders] = useState<string[]>([])

  const [safeFonts] = useSafeFontsPreference()
  const [previewEngineMode] = usePreviewModePreference()
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewErrorMsg, setPreviewErrorMsg] = useState('')
  const [savingAll, setSavingAll] = useState(false)
  const [savingProgress, setSavingProgress] = useState('')
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadingZip, setDownloadingZip] = useState(false)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const activePdfUrlRef = useRef<string | null>(null)
  const previewSeqRef = useRef(0)

  const selectedItem = useMemo(
    () => items.find((it) => it.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  )

  const unsavedItems = useMemo(
    () =>
      items
        .filter((it) => it.status !== 'tersimpan')
        .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()),
    [items]
  )

  const completedItems = useMemo(
    () =>
      items
        .filter((it) => it.status === 'tersimpan')
        .sort(
          (a, b) =>
            new Date(b.savedAt || b.updatedAt || b.createdAt).getTime() -
            new Date(a.savedAt || a.updatedAt || a.createdAt).getTime()
        ),
    [items]
  )

  const matchesSearch = (item: CvLocalResultItem): boolean => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return true
    return (
      item.fileName.toLowerCase().includes(q) ||
      item.employeeName.toLowerCase().includes(q) ||
      item.jabatan.toLowerCase().includes(q) ||
      item.folder.toLowerCase().includes(q)
    )
  }

  const filteredInProgress = useMemo(
    () => (statusFilter === 'selesai' ? [] : unsavedItems.filter(matchesSearch)),
    [statusFilter, unsavedItems, searchQuery] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const filteredCompleted = useMemo(
    () => (statusFilter === 'dikerjakan' ? [] : completedItems.filter(matchesSearch)),
    [statusFilter, completedItems, searchQuery] // eslint-disable-line react-hooks/exhaustive-deps
  )

  function replacePdfUrl(nextUrl: string | null) {
    if (activePdfUrlRef.current && activePdfUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(activePdfUrlRef.current)
    }
    activePdfUrlRef.current = nextUrl
    setPdfPreviewUrl(nextUrl)
  }

  useEffect(() => {
    return () => {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
    }
  }, [])

  const activePreviewKey = active && selectedItem ? selectedItem.id : ''
  const [prevActivePreviewKey, setPrevActivePreviewKey] = useState(activePreviewKey)

  if (activePreviewKey !== prevActivePreviewKey) {
    setPrevActivePreviewKey(activePreviewKey)
    if (!activePreviewKey) {
      setPdfPreviewUrl(null)
    }
  }

  // Pratinjau dokumen hasil terpilih (mengikuti mode PDF Presisi / Cepat yang sama dengan seluruh aplikasi)
  useEffect(() => {
    if (!active || !selectedItem) {
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current)
        activePdfUrlRef.current = null
      }
      if (docxRootRef.current) docxRootRef.current.replaceChildren()
      return
    }

    const seq = ++previewSeqRef.current
    let cancelled = false
    const controller = new AbortController()

    const timer = window.setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        setPreviewErrorMsg('')

        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: selectedItem.values.nomor || '',
          customValues: selectedItem.values,
        })
        const docxBlob = await renderDocx(selectedItem.templateUrl, data, 0, {
          safeFonts,
          nomorSuratOverride: selectedItem.nomorSuratOverride,
        })
        if (cancelled || seq !== previewSeqRef.current) return

        const pdfBlob =
          previewEngineMode === 'pdf' && apiBaseUrl
            ? await fetchServerPdfPreviewBlob(
                apiBaseUrl,
                docxBlob,
                authToken,
                controller.signal
              ).catch(() => null)
            : null

        if (cancelled || seq !== previewSeqRef.current) return

        if (pdfBlob) {
          replacePdfUrl(URL.createObjectURL(pdfBlob))
          return
        }

        replacePdfUrl(null)
        if (docxRootRef.current) {
          await renderDocxHtmlFallback(docxBlob, docxRootRef.current, {
            fitContainer: true,
            signal: controller.signal,
          })
        }
      } catch (err) {
        if (cancelled || seq !== previewSeqRef.current) return
        if (err instanceof Error && err.name === 'AbortError') return
        replacePdfUrl(null)
        if (docxRootRef.current) docxRootRef.current.replaceChildren()
        setPreviewErrorMsg(
          `Gagal memuat pratinjau hasil CV: ${err instanceof Error ? err.message : 'Error'}`
        )
      } finally {
        if (!cancelled && seq === previewSeqRef.current) {
          setIsRenderingPreview(false)
        }
      }
    }, 220)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, selectedItem, project, tanggalPanjang, apiBaseUrl, authToken, safeFonts, previewEngineMode])

  function startEditRevision(item: CvLocalResultItem) {
    setSelectedId(item.id)
    setEditingId(item.id)
    setEditFileName(item.fileName)
    setEditEmployeeId(item.employeeId)
    setEditEmployeeName(item.employeeName)
    setEditJabatan(item.jabatan)
    setEditValues({ ...item.values })
    const keys =
      item.placeholders.length > 0
        ? item.placeholders
        : Object.keys(item.values)
    setEditPlaceholders(keys)
    const hasNomorPh = keys.some((k) => /^(?:nomor|nomor_surat|no_surat)$/i.test(k.trim()))
    setEditHasNomorPlaceholder(hasNomorPh)
    const origNomor = item.originalNomorSurat ?? ''
    setEditOriginalNomorSurat(origNomor)
    setEditNomorSurat(item.nomorSuratOverride || origNomor)

    if (!hasNomorPh && !origNomor) {
      inspectTemplateNomorSurat(item.templateUrl)
        .then((info) => {
          setEditOriginalNomorSurat(info.nomorSurat)
          if (!item.nomorSuratOverride) {
            setEditNomorSurat((prev) => (prev ? prev : info.nomorSurat))
          }
        })
        .catch(() => {})
    }
  }

  function handleChangeRevisionEmployee(empId: string) {
    setEditEmployeeId(empId)
    const emp = employees.find((e) => String(e.id) === empId)
    if (!emp) return
    setEditEmployeeName(emp.nama)
    const ext = extendedById.get(empId) ?? null
    const merged = mergeEmployeeIntoValues(editValues, emp, {
      proyekNama: project?.nama,
      tanggal: tanggalPanjang,
      templateKeys: editPlaceholders,
      extended: ext,
    })
    // Pertahankan jabatan yang sedang diedit (aturan: nama statis, jabatan dinamis per dokumen)
    const withCurrentJabatan = editJabatan.trim()
      ? applyJabatanToValues(merged, editPlaceholders, editJabatan, masterJabatanItems)
      : merged
    setEditValues(withCurrentJabatan)
  }

  function handleChangeRevisionJabatan(nextJabatan: string) {
    setEditJabatan(nextJabatan)
    if (nextJabatan.trim()) {
      setEditValues((prev) =>
        applyJabatanToValues(prev, editPlaceholders, nextJabatan, masterJabatanItems)
      )
    }
  }

  function handleSaveRevision() {
    if (!editingId) return
    const target = items.find((it) => it.id === editingId)
    if (!target) return

    const finalValues = editJabatan.trim()
      ? applyJabatanToValues(editValues, editPlaceholders, editJabatan, masterJabatanItems)
      : { ...editValues }

    const cleanEditNomor = editNomorSurat.trim()
    const cleanOrigNomor = editOriginalNomorSurat.trim()
    const nextNomorOverride =
      !editHasNomorPlaceholder && cleanEditNomor && cleanEditNomor !== cleanOrigNomor
        ? cleanEditNomor
        : undefined

    const updated: CvLocalResultItem = {
      ...target,
      fileName: editFileName.trim() || target.fileName,
      employeeId: editEmployeeId,
      employeeName: editEmployeeName.trim() || target.employeeName,
      jabatan: editJabatan.trim(),
      values: finalValues,
      placeholders: editPlaceholders,
      nomorSuratOverride: nextNomorOverride,
      originalNomorSurat: cleanOrigNomor || target.originalNomorSurat,
      status: 'draft_lokal',
      savedAt: undefined,
      revisionCount: target.revisionCount + 1,
      updatedAt: new Date().toISOString(),
    }

    onUpdateItem(updated)
    setEditingId(null)
    toast.success(`Revisi #${updated.revisionCount} untuk "${updated.fileName}" tersimpan lokal.`)
  }

  async function handleDownloadSingle(item: CvLocalResultItem) {
    if (downloadingId || savingAll) return
    setDownloadingId(item.id)
    try {
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: item.values.nomor || '',
        customValues: item.values,
      })
      const blob = await renderDocx(item.templateUrl, data, 0, {
        nomorSuratOverride: item.nomorSuratOverride,
      })
      await onSaveArtifact(item.folder || 'Umum', item.fileName, blob)
      downloadBlob(blob, `${item.fileName}.docx`)
      toast.success(`"${item.fileName}.docx" berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunduh file .docx')
    } finally {
      setDownloadingId(null)
    }
  }

  async function handleDownloadAllZip() {
    if (items.length === 0 || downloadingZip || savingAll) return
    setDownloadingZip(true)
    try {
      const rendered: Array<{ filename: string; blob: Blob }> = []
      const usedNames = new Set<string>()
      for (const item of items) {
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: item.values.nomor || '',
          customValues: item.values,
        })
        const blob = await renderDocx(item.templateUrl, data, 0, {
          nomorSuratOverride: item.nomorSuratOverride,
        })
        await onSaveArtifact(item.folder || 'Umum', item.fileName, blob)
        rendered.push({
          filename: makeUniqueZipEntryName(`${item.fileName}.docx`, usedNames),
          blob,
        })
      }
      const zipBlob = await createZipFromBlobs(rendered)
      downloadBlob(zipBlob, `Hasil CV (${rendered.length} dokumen).zip`)
      toast.success(`Paket ZIP (${rendered.length} dokumen CV) berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat paket ZIP.')
    } finally {
      setDownloadingZip(false)
    }
  }

  async function saveDocxToR2CvExpertFolder(
    item: CvLocalResultItem,
    docxBlob: Blob
  ): Promise<boolean> {
    if (!apiBaseUrl) return false
    const expertName =
      item.employeeName.trim() ||
      item.values.nama?.trim() ||
      item.values.nama_tenaga_ahli?.trim() ||
      'Tanpa Nama'
    const cvExpertFolder = buildCvExpertFolderPath(expertName, item.folder || 'Umum')
    const baseHeaders: Record<string, string> = {
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
    }

    // 1. Jika folder belum ada di R2, buatkan path sidandi-templates/templates/CV/<nama tenaga ahli>/<Folder>
    await fetch(`${apiBaseUrl}/api/templates/folder`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...baseHeaders,
      },
      body: JSON.stringify({ jenis: 'CV', folder: cvExpertFolder, cvResult: true }),
    }).catch(() => null)

    // 2. Simpan hasil CV .docx ke templates/CV/<nama tenaga ahli>/<Folder>/<file>.docx
    const fileBuf = await docxBlob.arrayBuffer()
    const uploadRes = await fetch(`${apiBaseUrl}/api/templates/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Jenis': encodeURIComponent('CV'),
        'X-Folder': encodeURIComponent(cvExpertFolder),
        'X-Filename': encodeURIComponent(`${item.fileName}.docx`),
        'X-Cv-Result': '1',
        ...baseHeaders,
      },
      body: fileBuf,
    }).catch(() => null)

    return Boolean(uploadRes?.ok)
  }

  async function handleSaveAllToServer() {
    const targets = unsavedItems.length > 0 ? unsavedItems : items
    if (targets.length === 0 || savingAll) return

    setSavingAll(true)
    const savedIds: string[] = []
    let savedR2CvCount = 0
    let failedCount = 0

    try {
      for (let i = 0; i < targets.length; i++) {
        const item = targets[i]!
        setSavingProgress(`Menyimpan ${i + 1}/${targets.length}: ${item.fileName}…`)
        try {
          const data = buildData({
            proyek: project,
            tanggal: tanggalPanjang,
            nomor: item.values.nomor || '',
            customValues: item.values,
          })
          const blob = await renderDocx(item.templateUrl, data, 0, {
            nomorSuratOverride: item.nomorSuratOverride,
          })
          await onSaveArtifact(item.folder || 'Umum', item.fileName, blob)
          const [archived, savedToR2Cv] = await Promise.all([
            archiveGeneratedDocx({
              title: item.fileName,
              docType: 'CV',
              fileName: `${item.fileName}.docx`,
              blob,
              authToken,
              apiBaseUrl,
            }).catch(() => null),
            saveDocxToR2CvExpertFolder(item, blob).catch(() => false),
          ])

          if (savedToR2Cv) savedR2CvCount++
          if (archived || savedToR2Cv) {
            savedIds.push(item.id)
          } else {
            failedCount++
          }
        } catch {
          failedCount++
        }
      }

      if (savedR2CvCount > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(TEMPLATES_UPDATED_EVENT, { detail: { jenis: 'CV' } })
        )
      }

      if (savedIds.length > 0) {
        onMarkSaved(savedIds)
        onLogActivity?.({
          category: 'dokumen',
          action: `Simpan Semua Hasil CV (${savedIds.length} dokumen)`,
          detail: `Mengarsipkan ${savedIds.length} dokumen CV & menyimpan ${savedR2CvCount} file ke templates/CV/<nama tenaga ahli>/<Folder> untuk Ekstraksi SKK.`,
        })
      }

      if (failedCount === 0) {
        toast.success(
          savedR2CvCount > 0
            ? `Semua ${savedIds.length} CV berhasil disimpan ke server & siap dipakai di halaman Referensi (Ekstraksi SKK).`
            : `Semua ${savedIds.length} dokumen CV berhasil disimpan ke Arsip server.`
        )
      } else if (savedIds.length > 0) {
        toast.warning(
          `${savedIds.length} dokumen tersimpan (${savedR2CvCount} siap untuk Referensi/SKK), ${failedCount} gagal (tetap aman di lokal).`
        )
      } else {
        toast.error('Gagal menyimpan ke server. Periksa koneksi server, data tetap aman di lokal.')
      }
    } finally {
      setSavingAll(false)
      setSavingProgress('')
    }
  }

  return (
    <>
      <div className="cols">
        {/* Kolom Kiri: Daftar Hasil Lokal & Editor Revisi */}
        <div className="card pad" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <b>Kumpulan Hasil CV (Lokal)</b>
              <div className="sub" style={{ fontSize: 12 }}>
                Tersimpan lokal di perangkat Anda. Cek, revisi bila perlu, lalu klik <b>Simpan Semua</b>.
              </div>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className={`bd ${unsavedItems.length > 0 ? 'a' : 's'}`}>
                {unsavedItems.length} Masih Dikerjakan
              </span>
              <span className={`bd ${completedItems.length > 0 ? 'g' : 's'}`}>
                {completedItems.length} Selesai
              </span>
            </div>
          </div>

          {/* Filter Klasifikasi & Pencarian */}
          {items.length > 0 && (
            <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div className="cv-filter-tabs" role="tablist" aria-label="Klasifikasi status hasil CV">
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === 'semua'}
                  className={`cv-filter-tab${statusFilter === 'semua' ? ' is-active' : ''}`}
                  onClick={() => setStatusFilter('semua')}
                >
                  Semua ({items.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === 'dikerjakan'}
                  className={`cv-filter-tab${statusFilter === 'dikerjakan' ? ' is-active' : ''}`}
                  onClick={() => setStatusFilter('dikerjakan')}
                >
                  Masih Dikerjakan ({unsavedItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === 'selesai'}
                  className={`cv-filter-tab${statusFilter === 'selesai' ? ' is-active' : ''}`}
                  onClick={() => setStatusFilter('selesai')}
                >
                  Selesai ({completedItems.length})
                </button>
              </div>
              {items.length > 3 && (
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari proyek / nama / jabatan…"
                  style={{ maxWidth: 210, minHeight: 30, fontSize: 12 }}
                />
              )}
            </div>
          )}

          {/* Aksi Global */}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={items.length === 0 || savingAll}
              onClick={() => void handleSaveAllToServer()}
            >
              {savingAll
                ? savingProgress || 'Menyimpan…'
                : unsavedItems.length > 0
                  ? `Simpan Semua (${unsavedItems.length})`
                  : `Simpan Ulang Semua (${items.length})`}
            </button>
            <button
              type="button"
              className="btn o"
              disabled={items.length === 0 || downloadingZip || savingAll}
              onClick={() => void handleDownloadAllZip()}
            >
              <IconDownload size={14} />
              <span>{downloadingZip ? 'Membuat ZIP…' : `Unduh ZIP (${items.length})`}</span>
            </button>
            {items.length > 0 && (
              <button
                type="button"
                className="btn o"
                style={{ color: 'var(--err)' }}
                disabled={savingAll}
                onClick={() =>
                  setConfirmState({
                    title: 'Bersihkan Daftar Hasil Lokal?',
                    description: `Hapus seluruh ${items.length} dokumen dari daftar hasil lokal CV?`,
                    detail: 'Dokumen yang sudah di-Simpan ke Arsip tetap aman di halaman Arsip.',
                    confirmLabel: 'Ya, Bersihkan',
                    tone: 'danger',
                    onConfirm: () => {
                      onClearAll()
                      setEditingId(null)
                      setConfirmState(null)
                    },
                  })
                }
              >
                Bersihkan
              </button>
            )}
          </div>

          {/* Panel Edit Revisi Per Dokumen */}
          {editingId && (
            <div className="cv-revision-box">
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <b style={{ fontSize: 13.5, color: 'var(--ac)' }}>Edit / Revisi Dokumen</b>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => setEditingId(null)}
                >
                  Tutup
                </button>
              </div>

              <label style={{ fontSize: 12 }}>
                Nama File Output
                <input
                  value={editFileName}
                  onChange={(e) => setEditFileName(e.target.value)}
                  placeholder="Nama file CV..."
                />
              </label>

              <div className="grid2">
                <label style={{ fontSize: 12 }}>
                  Tenaga Ahli (Nama Statis)
                  <select
                    value={editEmployeeId}
                    onChange={(e) => handleChangeRevisionEmployee(e.target.value)}
                  >
                    <option value="">{editEmployeeName || '-- Tetap / Custom --'}</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={String(emp.id)}>
                        {emp.nama}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ fontSize: 12 }}>
                  Jabatan / Posisi (Dinamis)
                  <input
                    list="cv-revision-jabatan-list"
                    value={editJabatan}
                    onChange={(e) => handleChangeRevisionJabatan(e.target.value)}
                    placeholder="Pilih atau ketik jabatan..."
                  />
                  <datalist id="cv-revision-jabatan-list">
                    {masterJabatanItems.map((j) => (
                      <option key={j.id} value={j.nama} />
                    ))}
                  </datalist>
                </label>
              </div>

              <div className="cv-revision-fields">
                {!editHasNomorPlaceholder && (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <label htmlFor="cv-rev-nomor-surat" style={{ fontSize: 11.5, margin: 0 }}>
                        Nomor Surat CV (Tanpa Placeholder)
                      </label>
                      {editOriginalNomorSurat &&
                        editNomorSurat.trim() !== editOriginalNomorSurat.trim() && (
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 7px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => setEditNomorSurat(editOriginalNomorSurat)}
                          >
                            Reset ke Asli
                          </button>
                        )}
                    </div>
                    <input
                      id="cv-rev-nomor-surat"
                      value={editNomorSurat}
                      onChange={(e) => setEditNomorSurat(e.target.value)}
                      placeholder={
                        editOriginalNomorSurat
                          ? `Kosongkan agar tetap pakai nomor asli (${editOriginalNomorSurat})`
                          : 'Masukkan nomor surat pengganti (opsional)'
                      }
                    />
                  </div>
                )}
                {editPlaceholders.map((key) => (
                  <div key={key}>
                    <label htmlFor={`cv-rev-${key}`} style={{ fontSize: 11.5 }}>
                      {key.replace(/[_-]+/g, ' ')}
                    </label>
                    <input
                      id={`cv-rev-${key}`}
                      value={editValues[key] ?? ''}
                      onChange={(e) =>
                        setEditValues((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                    />
                  </div>
                ))}
              </div>

              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => setEditingId(null)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={handleSaveRevision}
                >
                  Simpan Revisi (Lokal)
                </button>
              </div>
            </div>
          )}

          {/* Daftar Item Hasil Lokal Terklasifikasi */}
          {items.length === 0 ? (
            <div className="dok-empty-note" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span>Belum ada dokumen CV di daftar hasil lokal.</span>
              <div>
                <button
                  type="button"
                  className="btn o"
                  style={{ minHeight: 30, fontSize: 12 }}
                  onClick={onBackToEditor}
                >
                  Kembali ke Buat CV (Satuan / Batch)
                </button>
              </div>
            </div>
          ) : filteredInProgress.length === 0 && filteredCompleted.length === 0 ? (
            <div className="dok-empty-note">
              Tidak ada proyek CV yang cocok dengan filter klasifikasi atau kata kunci pencarian saat ini.
            </div>
          ) : (
            <div className="cv-result-list">
              {[
                {
                  key: 'dikerjakan',
                  title: 'Masih Dikerjakan (Draft Lokal)',
                  tone: 'is-progress',
                  list: filteredInProgress,
                },
                {
                  key: 'selesai',
                  title: 'Selesai (Tersimpan di Server)',
                  tone: 'is-done',
                  list: filteredCompleted,
                },
              ]
                .filter((group) => group.list.length > 0)
                .map((group) => (
                  <div key={group.key} className="cv-result-group">
                    <div className={`cv-group-header ${group.tone}`}>
                      <span>{group.title}</span>
                      <span className="cv-group-count">{group.list.length} proyek</span>
                    </div>
                    {group.list.map((item) => {
                      const isSelected = selectedItem?.id === item.id
                      const isEditing = editingId === item.id
                      const isDone = item.status === 'tersimpan'
                      const finishedIso = item.savedAt || item.updatedAt
                      const activeIso = item.updatedAt || item.createdAt
                      const relText = formatCvRelativeTime(isDone ? finishedIso : activeIso)

                      return (
                        <div
                          key={item.id}
                          className={`cv-result-row ${isDone ? 'is-done' : 'is-progress'}${isSelected ? ' is-selected' : ''}`}
                        >
                          <div
                            className="cv-result-main"
                            onClick={() => setSelectedId(item.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setSelectedId(item.id)
                              }
                            }}
                          >
                            <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>{item.fileName}</strong>
                              <div className="row" style={{ gap: 4 }}>
                                {item.revisionCount > 0 && (
                                  <span className="bd b">Rev #{item.revisionCount}</span>
                                )}
                                <span className={`bd ${isDone ? 'g' : 'a'}`}>
                                  {isDone ? 'Selesai' : 'Masih Dikerjakan'}
                                </span>
                              </div>
                            </div>
                            <div className="sub" style={{ fontSize: 11.5 }}>
                              Tenaga Ahli: <b>{item.employeeName || '—'}</b> · Jabatan:{' '}
                              <b style={{ color: 'var(--ac)' }}>{item.jabatan || '—'}</b> · Folder: {item.folder}
                            </div>
                            <div className="cv-result-time">
                              <span>Mulai: {formatCvDateTime(item.createdAt)}</span>
                              <span>·</span>
                              {isDone ? (
                                <span className="cv-time-done">
                                  Selesai: {formatCvDateTime(finishedIso)}
                                  {relText ? ` (${relText})` : ''}
                                </span>
                              ) : (
                                <span className="cv-time-progress">
                                  Terakhir dikerjakan: {formatCvDateTime(activeIso)}
                                  {relText ? ` (${relText})` : ''}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className={`btn ${isEditing ? '' : 'o'}`}
                              style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                              onClick={() => startEditRevision(item)}
                            >
                              {isEditing ? 'Sedang Direvisi' : 'Edit / Revisi'}
                            </button>
                            <button
                              type="button"
                              className="btn o"
                              style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                              disabled={downloadingId === item.id || savingAll}
                              onClick={() => void handleDownloadSingle(item)}
                            >
                              {downloadingId === item.id ? '…' : 'Unduh .docx'}
                            </button>
                            <button
                              type="button"
                              className="btn o"
                              style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto', color: 'var(--err)' }}
                              disabled={savingAll}
                              onClick={() => {
                                if (editingId === item.id) setEditingId(null)
                                onDeleteItem(item.id)
                              }}
                            >
                              Hapus
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ))}
            </div>
          )}
        </div>

        {/* Kolom Kanan: Pratinjau Dokumen Hasil Terpilih */}
        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <b style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {selectedItem ? `Pratinjau: ${selectedItem.fileName}` : 'Pratinjau Hasil CV'}
            </b>
            <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <PreviewModeToggle />
              <SafeFontsToggle />
              <PreviewStatusBadge loading={isRenderingPreview} hasPdf={Boolean(pdfPreviewUrl)} />
              {selectedItem && (
                <button
                  type="button"
                  className="btn o icon"
                  title="Cetak dokumen"
                  aria-label="Cetak dokumen"
                  onClick={() =>
                    printPreviewDocument({ pdfUrl: pdfPreviewUrl, title: selectedItem.fileName })
                  }
                >
                  <IconPrint />
                </button>
              )}
            </div>
          </div>

          {previewErrorMsg && (
            <div role="alert" className="dok-callout err" style={{ marginBottom: 10 }}>
              {previewErrorMsg}
            </div>
          )}

          <div className="preview-stage">
            <PreviewLoadingOverlay
              visible={isRenderingPreview}
              hasContent={Boolean(pdfPreviewUrl)}
            />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {!selectedItem ? (
                <div className="sub" style={{ padding: '48px 20px', textAlign: 'center' }}>
                  Pilih dokumen hasil di sebelah kiri untuk melihat pratinjau atau melakukan revisi.
                </div>
              ) : (
                <>
                  {pdfPreviewUrl && (
                    <PdfCanvasPreview
                      pdfUrl={pdfPreviewUrl}
                      title={`Pratinjau PDF ${selectedItem.fileName}`}
                    />
                  )}
                  <div ref={docxRootRef} style={{ display: pdfPreviewUrl ? 'none' : 'block' }} />
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </>
  )
}
