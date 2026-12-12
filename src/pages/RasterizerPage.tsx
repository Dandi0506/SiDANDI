// Halaman Khusus Rasterizer PDF -> JPEG / PDF Scan (#dokumen-rasterizer):
// Menyediakan UI terpisah dengan panel "Save As JPEG Settings" bergaya Adobe Acrobat,
// pemrosesan 100% di browser untuk PDF (plus dukungan konversi awal DOCX via server bila tersedia),
// pratinjau halaman JPEG, serta ekspor JPEG satuan/ZIP dan PDF Scan satuan/gabungan.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import PizZip from 'pizzip'
import type { AuthSession } from '../components/LoginPage'
import { PageHeader } from '../components/ui/PageHeader'
import {
  IconDownload,
  IconFileDoc,
  IconRefresh,
  IconTrash,
  IconUpload,
} from '../components/ActionIcons'
import { OverflowMenuButton } from '../components/OverflowMenuButton'
import { useToast } from '../components/toastContext'
import { downloadBlob } from '../docx'
import { fetchServerPdfPreviewBlob, resolvePreviewServerBase } from '../previewPdfServer'
import { mergePdfsWithBookmarks, type MergePdfSection } from '../features/bundle/tenderBundleEngine'
import {
  buildPdfFromRasterPages,
  buildRasterJpegZip,
  DEFAULT_RASTERIZER_SETTINGS,
  formatRasterizerSummary,
  loadStoredRasterizerSettings,
  rasterizePdfWithSettings,
  saveStoredRasterizerSettings,
  type RasterizedPageResult,
  type RasterizerSettings,
} from '../features/rasterizer/pdfRasterizerEngine'
import { RasterizerSettingsPanel } from '../features/rasterizer/RasterizerSettingsPanel'
import { normalizeCleanText } from '../utils'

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

type QueueStatus = 'siap' | 'memproses' | 'selesai' | 'gagal'

interface RasterQueueItem {
  id: string
  fileName: string
  baseName: string
  fileKind: 'pdf' | 'docx'
  sourceBytes: Uint8Array
  originalBytesLen: number
  selected: boolean
  status: QueueStatus
  pages: RasterizedPageResult[]
  totalJpegBytes: number
  errorMsg?: string
  convertedPdfBytes?: Uint8Array
}

interface RawRasterSource {
  fileName: string
  fileKind: 'pdf' | 'docx'
  readBytes: () => Promise<Uint8Array>
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function stripExt(fileName: string): string {
  return fileName.replace(/\.(pdf|docx)$/i, '').trim() || 'dokumen'
}

function isSupportedRasterName(lowerName: string): 'pdf' | 'docx' | null {
  if (lowerName.endsWith('.pdf')) return 'pdf'
  if (lowerName.endsWith('.docx')) return 'docx'
  return null
}

function collectValidDropOrFiles(fileList: FileList | File[]): RawRasterSource[] {
  const out: RawRasterSource[] = []
  for (const f of Array.from(fileList)) {
    const cleanName = f.name.trim()
    if (!cleanName || cleanName.startsWith('~$')) continue
    const kind = isSupportedRasterName(cleanName.toLowerCase())
    if (!kind) continue
    out.push({
      fileName: cleanName,
      fileKind: kind,
      readBytes: async () => new Uint8Array(await f.arrayBuffer()),
    })
  }
  return out
}

function collectValidFolderSources(files: FileList): RawRasterSource[] {
  const out: RawRasterSource[] = []
  for (const file of Array.from(files)) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/')
    const segs = rel.split('/').filter(Boolean)
    if (segs.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue
    const name = (segs[segs.length - 1] || '').trim()
    if (!name || name.startsWith('~$')) continue
    const kind = isSupportedRasterName(name.toLowerCase())
    if (!kind) continue
    out.push({
      fileName: name,
      fileKind: kind,
      readBytes: async () => new Uint8Array(await file.arrayBuffer()),
    })
  }
  return out
}

async function collectValidZipSources(file: File): Promise<RawRasterSource[]> {
  const buf = await file.arrayBuffer()
  const zip = new PizZip(buf)
  const out: RawRasterSource[] = []
  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue
    const segs = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
    if (segs.some((s) => s === '__MACOSX' || s.startsWith('.'))) continue
    const name = (segs[segs.length - 1] || '').trim()
    if (!name || name.startsWith('~$')) continue
    const kind = isSupportedRasterName(name.toLowerCase())
    if (!kind) continue
    out.push({
      fileName: name,
      fileKind: kind,
      readBytes: async () => new Uint8Array(entry.asArrayBuffer()),
    })
  }
  return out
}

export default function RasterizerPage({
  active,
  session,
  activeCompanyId,
  onLogActivity,
}: Props) {
  const toast = useToast()
  const apiBaseUrl = useMemo(() => resolvePreviewServerBase(), [])
  const authToken = session?.token ?? ''

  const [settings, setSettings] = useState<RasterizerSettings>(() => loadStoredRasterizerSettings())
  const [items, setItems] = useState<RasterQueueItem[]>([])
  const [isBusy, setIsBusy] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [progressPct, setProgressPct] = useState(0)

  const [previewItemId, setPreviewItemId] = useState<string | null>(null)
  const [previewPageIdx, setPreviewPageIdx] = useState(0)

  const filesInputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const summary = useMemo(() => formatRasterizerSummary(settings), [settings])

  const counts = useMemo(() => {
    let selected = 0
    let done = 0
    let failed = 0
    let totalJpegBytes = 0
    for (const it of items) {
      if (it.selected) selected++
      if (it.status === 'selesai') {
        done++
        totalJpegBytes += it.totalJpegBytes
      } else if (it.status === 'gagal') {
        failed++
      }
    }
    return { total: items.length, selected, done, failed, totalJpegBytes }
  }, [items])

  const previewItem = useMemo(
    () => (previewItemId ? items.find((it) => it.id === previewItemId) ?? null : null),
    [items, previewItemId]
  )
  const activePreviewPage =
    previewItem && previewItem.pages.length > 0
      ? previewItem.pages[Math.min(previewPageIdx, previewItem.pages.length - 1)] ?? null
      : null

  const previewImageUrl = useMemo(() => {
    if (!activePreviewPage) return ''
    const blob = new Blob([activePreviewPage.jpegBytes.slice().buffer], { type: 'image/jpeg' })
    return URL.createObjectURL(blob)
  }, [activePreviewPage])

  useEffect(() => {
    return () => {
      if (previewImageUrl) {
        URL.revokeObjectURL(previewImageUrl)
      }
    }
  }, [previewImageUrl])

  async function enqueueSources(sources: RawRasterSource[]) {
    if (sources.length === 0) return
    const loaded: RasterQueueItem[] = []
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i]!
      try {
        const bytes = await src.readBytes()
        if (bytes.byteLength === 0) continue
        loaded.push({
          id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}-${src.fileName}`,
          fileName: normalizeCleanText(src.fileName) || src.fileName,
          baseName: stripExt(src.fileName),
          fileKind: src.fileKind,
          sourceBytes: bytes,
          originalBytesLen: bytes.byteLength,
          selected: true,
          status: 'siap',
          pages: [],
          totalJpegBytes: 0,
        })
      } catch {
        toast.warning(`Gagal membaca "${src.fileName}".`)
      }
    }
    if (loaded.length === 0) {
      toast.warning('Tidak ditemukan berkas .pdf atau .docx yang valid.')
      return
    }
    setItems((prev) => [...prev, ...loaded])
    toast.success(`${loaded.length} berkas ditambahkan ke antrean Rasterizer.`)
  }

  async function handleSelectFiles(e: ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    const sources = collectValidDropOrFiles(fileList)
    e.target.value = ''
    if (sources.length === 0) {
      toast.warning('Pilih berkas berformat .pdf atau .docx.')
      return
    }
    await enqueueSources(sources)
  }

  async function handleSelectFolder(e: ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    const sources = collectValidFolderSources(fileList)
    e.target.value = ''
    if (sources.length === 0) {
      toast.warning('Tidak ada berkas .pdf atau .docx valid di folder tersebut.')
      return
    }
    await enqueueSources(sources)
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
      const sources = await collectValidZipSources(file)
      if (sources.length === 0) {
        toast.warning('Tidak ada berkas .pdf atau .docx di dalam arsip ZIP tersebut.')
        return
      }
      await enqueueSources(sources)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuka arsip .zip.')
    }
  }

  async function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragOver(false)
    if (isBusy || isExporting) return
    const dropped = Array.from(e.dataTransfer.files || [])
    if (dropped.length === 0) return

    const directSources = collectValidDropOrFiles(dropped)
    const zipFiles = dropped.filter((f) => f.name.toLowerCase().endsWith('.zip'))
    for (const zf of zipFiles) {
      try {
        const inner = await collectValidZipSources(zf)
        directSources.push(...inner)
      } catch {
        toast.warning(`Gagal membaca arsip "${zf.name}".`)
      }
    }
    if (directSources.length === 0) {
      toast.warning('Lepas berkas .pdf, .docx, atau .zip berisi dokumen PDF/DOCX.')
      return
    }
    await enqueueSources(directSources)
  }

  async function handleRunRasterize(targetIds?: string[]) {
    if (isBusy || isExporting) return
    const targets = targetIds
      ? items.filter((it) => targetIds.includes(it.id))
      : items.filter((it) => it.selected)

    if (targets.length === 0) {
      toast.warning('Pilih minimal satu berkas untuk diraster.')
      return
    }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setIsBusy(true)
    setProgressPct(2)
    setProgressText(`Menyiapkan rasterisasi ${targets.length} berkas (${summary})…`)

    let okCount = 0
    let failCount = 0

    try {
      for (let i = 0; i < targets.length; i++) {
        if (controller.signal.aborted) break
        const target = targets[i]!
        setItems((prev) =>
          prev.map((row) =>
            row.id === target.id ? { ...row, status: 'memproses', errorMsg: undefined } : row
          )
        )

        const basePct = Math.round((i / targets.length) * 100)
        const spanPct = 100 / targets.length
        setProgressPct(Math.max(3, basePct))
        setProgressText(`Berkas ${i + 1}/${targets.length}: Memuat ${target.fileName}…`)

        try {
          let pdfBytes: Uint8Array | undefined =
            target.fileKind === 'pdf' ? target.sourceBytes : target.convertedPdfBytes

          if (!pdfBytes && target.fileKind === 'docx') {
            if (!apiBaseUrl) {
              throw new Error(
                'Konversi .docx ke PDF membutuhkan koneksi server aktif. Untuk pemrosesan 100% lokal tanpa server, unggah berkas .pdf.'
              )
            }
            setProgressText(`Berkas ${i + 1}/${targets.length}: Mengonversi DOCX → PDF di server…`)
            const docxBlob = new Blob([target.sourceBytes.slice().buffer], {
              type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            })
            const pdfBlob = await fetchServerPdfPreviewBlob(
              apiBaseUrl,
              docxBlob,
              authToken,
              controller.signal
            )
            if (!pdfBlob) {
              throw new Error('Server gagal mengonversi berkas .docx menjadi PDF.')
            }
            pdfBytes = new Uint8Array(await pdfBlob.arrayBuffer())
          }

          if (!pdfBytes || pdfBytes.byteLength === 0) {
            throw new Error('Data PDF kosong atau rusak.')
          }

          const pages = await rasterizePdfWithSettings(pdfBytes, settings, {
            signal: controller.signal,
            onPageProgress: (donePages, totalPages) => {
              const innerRatio = totalPages > 0 ? donePages / totalPages : 1
              setProgressPct(Math.min(99, Math.round(basePct + innerRatio * spanPct)))
              setProgressText(
                `Berkas ${i + 1}/${targets.length} (${target.fileName}) · Halaman ${donePages}/${totalPages}…`
              )
            },
          })

          if (pages.length === 0) {
            throw new Error('Tidak ada halaman yang berhasil diraster.')
          }

          const totalJpegBytes = pages.reduce((acc, p) => acc + p.jpegBytes.byteLength, 0)
          okCount++
          const cachedConvertedPdf = target.fileKind === 'docx' ? pdfBytes : undefined
          setItems((prev) =>
            prev.map((row) =>
              row.id === target.id
                ? {
                    ...row,
                    status: 'selesai',
                    pages,
                    totalJpegBytes,
                    errorMsg: undefined,
                    convertedPdfBytes: cachedConvertedPdf ?? row.convertedPdfBytes,
                  }
                : row
            )
          )
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            setItems((prev) =>
              prev.map((row) =>
                row.id === target.id && row.status === 'memproses' ? { ...row, status: 'siap' } : row
              )
            )
            throw err
          }
          failCount++
          const msg = err instanceof Error ? err.message : 'Gagal meraster berkas PDF.'
          setItems((prev) =>
            prev.map((row) =>
              row.id === target.id ? { ...row, status: 'gagal', errorMsg: msg, pages: [] } : row
            )
          )
        }
      }

      setProgressPct(100)
      if (okCount > 0) {
        toast.success(
          `Rasterisasi selesai: ${okCount} berkas berhasil${failCount > 0 ? `, ${failCount} gagal` : ''}.`
        )
        onLogActivity?.({
          category: 'dokumen',
          action: 'Rasterizer PDF → JPEG',
          detail: `Meraster ${okCount} berkas (${summary})${activeCompanyId ? ` [${activeCompanyId.toUpperCase()}]` : ''}.`,
        })
      } else if (failCount > 0) {
        toast.error(`${failCount} berkas gagal diraster. Periksa detail pesan di tabel.`)
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        toast.info('Proses rasterisasi dibatalkan.')
      } else {
        toast.error(err instanceof Error ? err.message : 'Terjadi kesalahan saat rasterisasi.')
      }
    } finally {
      setIsBusy(false)
      setProgressText('')
      setProgressPct(0)
      abortRef.current = null
    }
  }

  async function handleDownloadSinglePdfScan(item: RasterQueueItem) {
    if (item.pages.length === 0 || isExporting) return
    setIsExporting(true)
    try {
      const pdfBytes = await buildPdfFromRasterPages(item.pages)
      downloadBlob(
        new Blob([pdfBytes.slice().buffer], { type: 'application/pdf' }),
        `${item.baseName}_scan.pdf`
      )
      toast.success(`"${item.baseName}_scan.pdf" diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyusun PDF scan.')
    } finally {
      setIsExporting(false)
    }
  }

  function handleDownloadSingleJpegOrZip(item: RasterQueueItem) {
    if (item.pages.length === 0) return
    if (item.pages.length === 1) {
      downloadBlob(
        new Blob([item.pages[0]!.jpegBytes.slice().buffer], { type: 'image/jpeg' }),
        `${item.baseName}_p01.jpg`
      )
      toast.success(`"${item.baseName}_p01.jpg" diunduh.`)
      return
    }
    const zipBytes = buildRasterJpegZip([{ baseName: item.baseName, pages: item.pages }])
    downloadBlob(
      new Blob([zipBytes.slice().buffer], { type: 'application/zip' }),
      `${item.baseName}_jpeg.zip`
    )
    toast.success(`"${item.baseName}_jpeg.zip" (${item.pages.length} halaman) diunduh.`)
  }

  function handleDownloadBatchJpegs() {
    const ready = items.filter((it) => it.selected && it.status === 'selesai' && it.pages.length > 0)
    if (ready.length === 0) {
      toast.warning('Belum ada berkas terpilih yang selesai diraster.')
      return
    }
    if (ready.length === 1 && ready[0]!.pages.length === 1) {
      handleDownloadSingleJpegOrZip(ready[0]!)
      return
    }
    const zipBytes = buildRasterJpegZip(
      ready.map((it) => ({ baseName: it.baseName, pages: it.pages }))
    )
    const stamp = new Date().toISOString().slice(0, 10)
    downloadBlob(
      new Blob([zipBytes.slice().buffer], { type: 'application/zip' }),
      `SiDANDI_Raster_JPEG_${stamp}.zip`
    )
    toast.success(`Arsip JPEG (${ready.length} berkas) berhasil diunduh.`)
  }

  async function handleDownloadBatchPdfScans() {
    const ready = items.filter((it) => it.selected && it.status === 'selesai' && it.pages.length > 0)
    if (ready.length === 0 || isExporting) {
      if (ready.length === 0) toast.warning('Belum ada berkas terpilih yang selesai diraster.')
      return
    }
    if (ready.length === 1) {
      await handleDownloadSinglePdfScan(ready[0]!)
      return
    }
    setIsExporting(true)
    try {
      const zip = new PizZip()
      for (const it of ready) {
        const pdfBytes = await buildPdfFromRasterPages(it.pages)
        zip.file(`${it.baseName}_scan.pdf`, pdfBytes)
      }
      const zipBytes = zip.generate({ type: 'uint8array' })
      const stamp = new Date().toISOString().slice(0, 10)
      downloadBlob(
        new Blob([zipBytes.slice().buffer], { type: 'application/zip' }),
        `SiDANDI_PDF_Scan_${stamp}.zip`
      )
      toast.success(`Arsip ${ready.length} PDF Scan berhasil diunduh.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuat arsip PDF scan.')
    } finally {
      setIsExporting(false)
    }
  }

  async function handleMergeAllPdfScans() {
    const ready = items.filter((it) => it.selected && it.status === 'selesai' && it.pages.length > 0)
    if (ready.length === 0 || isExporting) {
      if (ready.length === 0) toast.warning('Belum ada berkas terpilih yang selesai diraster.')
      return
    }
    setIsExporting(true)
    try {
      const sections: MergePdfSection[] = []
      for (const it of ready) {
        const pdfBytes = await buildPdfFromRasterPages(it.pages)
        sections.push({
          title: it.baseName,
          fileName: `${it.baseName}_scan.pdf`,
          pdfBytes,
        })
      }
      const merged = await mergePdfsWithBookmarks(sections, {
        includeToc: false,
        bundleTitle: 'Gabungan Hasil Rasterisasi Scan',
      })
      const stamp = new Date().toISOString().slice(0, 10)
      downloadBlob(
        new Blob([merged.pdfBytes.slice().buffer], { type: 'application/pdf' }),
        `SiDANDI_Gabungan_Scan_${stamp}.pdf`
      )
      toast.success(
        `Gabungan PDF Scan selesai (${merged.totalPages} halaman, ${ready.length} bookmark).`
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menggabungkan PDF scan.')
    } finally {
      setIsExporting(false)
    }
  }

  function handleSaveDefaultSettings() {
    saveStoredRasterizerSettings(settings)
    toast.success(`Pengaturan default disimpan (${summary}).`)
  }

  return (
    <section
      id="dokumen-rasterizer"
      className={active ? 'on' : undefined}
      style={{ display: active ? 'flex' : 'none', flexDirection: 'column', gap: 14 }}
    >
      <PageHeader
        title="Rasterizer PDF ke JPEG"
        subtitle="Konversi halaman PDF (atau DOCX) menjadi gambar JPEG atau PDF datar bergaya scan dengan kontrol Save As JPEG Settings."
        actions={
          <span className="pill" title="Konfigurasi rasterisasi aktif saat ini">
            {summary}
          </span>
        }
      />

      <div className="raster-layout">
        {/* Kolom Kiri: Panel Save As JPEG Settings */}
        <div className="card pad" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Save As JPEG Settings</b>
            <span className="sub" style={{ fontSize: 11.5 }}>
              Acrobat Preset
            </span>
          </div>
          <RasterizerSettingsPanel
            settings={settings}
            onChange={setSettings}
            disabled={isBusy || isExporting}
            onResetDefaults={() => {
              setSettings({
                ...DEFAULT_RASTERIZER_SETTINGS,
                colorManagement: { ...DEFAULT_RASTERIZER_SETTINGS.colorManagement },
              })
              toast.info('Pengaturan dikembalikan ke bawaan Acrobat (CMYK · 300 DPI · Quality: Minimum).')
            }}
            onSaveAsDefault={handleSaveDefaultSettings}
          />
        </div>

        {/* Kolom Kanan: Sumber Berkas & Antrean Hasil */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div className="card pad" style={{ gap: 12 }}>
            <div
              className="row"
              style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
            >
              <div>
                <b>1. Pilih Berkas Sumber (.pdf / .docx)</b>
                <div className="sub" style={{ fontSize: 12, marginTop: 2 }}>
                  Berkas <code>.pdf</code> diproses 100% lokal di browser tanpa membebani server. Berkas{' '}
                  <code>.docx</code> akan dikonversi ke PDF via server terlebih dahulu bila terhubung.
                </div>
              </div>

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  key="raster-files-input"
                  ref={filesInputRef}
                  type="file"
                  accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleSelectFiles}
                />
                <input
                  key="raster-folder-input"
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
                <input
                  key="raster-zip-input"
                  ref={zipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  style={{ display: 'none' }}
                  onChange={handleSelectZip}
                />

                <button
                  type="button"
                  className="btn p"
                  disabled={isBusy || isExporting}
                  onClick={() => filesInputRef.current?.click()}
                >
                  <IconUpload size={14} />
                  <span>Pilih PDF / DOCX</span>
                </button>

                <OverflowMenuButton
                  title="Sumber impor lainnya"
                  ariaLabel="Sumber impor lainnya"
                  disabled={isBusy || isExporting}
                  items={[
                    {
                      id: 'raster-pick-folder',
                      label: 'Pilih Folder',
                      icon: <IconUpload size={14} />,
                      disabled: isBusy || isExporting,
                      onClick: () => folderInputRef.current?.click(),
                    },
                    {
                      id: 'raster-pick-zip',
                      label: 'Pilih Arsip (.zip)',
                      icon: <IconFileDoc size={14} />,
                      disabled: isBusy || isExporting,
                      onClick: () => zipInputRef.current?.click(),
                    },
                  ]}
                />
              </div>
            </div>

            <div
              className={`raster-dropzone${dragOver ? ' is-dragover' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                if (!isBusy && !isExporting) setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => void handleDrop(e)}
            >
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                {dragOver ? 'Lepaskan berkas di sini…' : 'Tarik & lepas file PDF / DOCX / ZIP ke area ini'}
              </div>
              <div className="sub" style={{ fontSize: 11.5 }}>
                Mendukung multi-file atau arsip ZIP; hasil JPEG akan diberi header DPI & profil warna sesuai panel di samping.
              </div>
            </div>
          </div>

          <div
            className="card pad"
            style={{ gap: 12, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
          >
            <div
              className="row"
              style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
            >
              <div>
                <b>2. Antrean &amp; Hasil Rasterisasi ({counts.total} berkas)</b>
                {counts.done > 0 && (
                  <div className="sub" style={{ fontSize: 11.5 }}>
                    {counts.done} selesai · Total keluaran JPEG {formatByteSize(counts.totalJpegBytes)}
                  </div>
                )}
              </div>

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {isBusy ? (
                  <button
                    type="button"
                    className="btn o"
                    onClick={() => abortRef.current?.abort()}
                  >
                    Batalkan Proses
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={counts.selected === 0 || isExporting}
                    onClick={() => void handleRunRasterize()}
                  >
                    <IconRefresh size={14} />
                    <span>Proses Rasterisasi ({counts.selected} berkas)</span>
                  </button>
                )}

                {items.length > 0 && (
                  <button
                    type="button"
                    className="btn o"
                    disabled={isBusy || isExporting}
                    onClick={() => {
                      setItems([])
                      setPreviewItemId(null)
                      setPreviewPageIdx(0)
                    }}
                  >
                    Bersihkan
                  </button>
                )}
              </div>
            </div>

            {isBusy && (
              <div className="bundle-preflight-box" role="status" aria-live="polite">
                <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                  <span>{progressText}</span>
                  <strong>{progressPct}%</strong>
                </div>
                <div className="bundle-size-bar">
                  <div className="bundle-size-fill" style={{ width: `${progressPct}%` }} />
                </div>
              </div>
            )}

            <div className="scroll" style={{ flex: 1, minHeight: 200, maxHeight: '46vh', overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 38, textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label="Pilih semua berkas"
                        checked={counts.selected > 0 && counts.selected === items.length}
                        disabled={items.length === 0 || isBusy || isExporting}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setItems((prev) => prev.map((it) => ({ ...it, selected: checked })))
                        }}
                      />
                    </th>
                    <th>Nama Berkas</th>
                    <th style={{ width: 120 }}>Status</th>
                    <th style={{ width: 165 }}>Ukuran &amp; Halaman</th>
                    <th style={{ width: 220, textAlign: 'right' }}>Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: 28, opacity: 0.72 }}>
                        Belum ada berkas di antrean. Pilih berkas <code>.pdf</code> / <code>.docx</code> atau tarik ke kotak di atas.
                      </td>
                    </tr>
                  ) : (
                    items.map((it) => {
                      const diffPct =
                        it.status === 'selesai' && it.originalBytesLen > 0
                          ? Math.round(
                              ((it.totalJpegBytes - it.originalBytesLen) / it.originalBytesLen) * 100
                            )
                          : null
                      const passthroughCount = it.pages.filter((p) => p.unchangedSingleJpeg).length

                      return (
                        <tr key={it.id}>
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={it.selected}
                              disabled={isBusy || isExporting}
                              onChange={(e) => {
                                const checked = e.target.checked
                                setItems((prev) =>
                                  prev.map((row) =>
                                    row.id === it.id ? { ...row, selected: checked } : row
                                  )
                                )
                              }}
                            />
                          </td>
                          <td>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{it.fileName}</div>
                            {it.errorMsg ? (
                              <div style={{ fontSize: 11.5, color: 'var(--err)', marginTop: 2 }}>
                                {it.errorMsg}
                              </div>
                            ) : passthroughCount > 0 ? (
                              <div className="sub" style={{ fontSize: 11 }}>
                                {passthroughCount} halaman JPEG penuh dibiarkan tanpa ubahan
                              </div>
                            ) : null}
                          </td>
                          <td>
                            {it.status === 'selesai' ? (
                              <span className="pill ok">Selesai</span>
                            ) : it.status === 'memproses' ? (
                              <span className="pill">Memproses…</span>
                            ) : it.status === 'gagal' ? (
                              <span className="pill err">Gagal</span>
                            ) : (
                              <span className="pill">Siap</span>
                            )}
                          </td>
                          <td style={{ fontSize: 12 }}>
                            {it.status === 'selesai' ? (
                              <div>
                                <div>
                                  {it.pages.length} hal · {formatByteSize(it.originalBytesLen)} →{' '}
                                  <b>{formatByteSize(it.totalJpegBytes)}</b>
                                </div>
                                {diffPct !== null && (
                                  <div className="sub" style={{ fontSize: 11 }}>
                                    {diffPct <= 0 ? `${diffPct}% lebih ringkas` : `+${diffPct}% (resolusi raster)`}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span>{formatByteSize(it.originalBytesLen)}</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                              {it.status === 'selesai' && it.pages.length > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn o"
                                    style={{ padding: '4px 8px', minHeight: 32, fontSize: 11.5 }}
                                    onClick={() => {
                                      setPreviewItemId(it.id)
                                      setPreviewPageIdx(0)
                                    }}
                                  >
                                    Pratinjau
                                  </button>
                                  <button
                                    type="button"
                                    className="btn o"
                                    style={{ padding: '4px 8px', minHeight: 32, fontSize: 11.5 }}
                                    onClick={() => handleDownloadSingleJpegOrZip(it)}
                                  >
                                    <IconDownload size={12} />
                                    <span>JPEG</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn o"
                                    style={{ padding: '4px 8px', minHeight: 32, fontSize: 11.5 }}
                                    disabled={isExporting}
                                    onClick={() => void handleDownloadSinglePdfScan(it)}
                                  >
                                    <IconDownload size={12} />
                                    <span>PDF</span>
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="btn o"
                                  style={{ padding: '4px 8px', minHeight: 32, fontSize: 11.5 }}
                                  disabled={isBusy || isExporting}
                                  onClick={() => void handleRunRasterize([it.id])}
                                >
                                  Raster
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn o"
                                title={`Hapus ${it.fileName}`}
                                aria-label={`Hapus ${it.fileName}`}
                                style={{ padding: '4px 8px', minHeight: 32 }}
                                disabled={isBusy || isExporting}
                                onClick={() => {
                                  setItems((prev) => prev.filter((row) => row.id !== it.id))
                                  if (previewItemId === it.id) setPreviewItemId(null)
                                }}
                              >
                                <IconTrash size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="row editor-sticky-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn o"
                  disabled={counts.done === 0 || isBusy || isExporting}
                  onClick={handleDownloadBatchJpegs}
                >
                  <IconDownload size={14} />
                  <span>Unduh Semua JPEG (.zip)</span>
                </button>
                <button
                  type="button"
                  className="btn o"
                  disabled={counts.done === 0 || isBusy || isExporting}
                  onClick={() => void handleDownloadBatchPdfScans()}
                >
                  <IconDownload size={14} />
                  <span>Unduh Semua PDF Scan</span>
                </button>
              </div>
              <button
                type="button"
                className="btn p"
                disabled={counts.done === 0 || isBusy || isExporting}
                onClick={() => void handleMergeAllPdfScans()}
              >
                <IconDownload size={14} />
                <span>{isExporting ? 'Menyusun PDF…' : 'Gabung Semua ke 1 PDF (.pdf)'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modal Pratinjau JPEG Hasil Rasterisasi */}
      {previewItem && activePreviewPage && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Pratinjau Raster JPEG — ${previewItem.fileName}`}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(2, 6, 23, 0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            className="card pad"
            style={{
              width: '100%',
              maxWidth: 780,
              maxHeight: '92vh',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div>
                <b>{previewItem.fileName}</b>
                <div className="sub" style={{ fontSize: 12 }}>
                  Halaman {activePreviewPage.pageNumber}/{previewItem.pages.length} ·{' '}
                  {activePreviewPage.pixelWidth} × {activePreviewPage.pixelHeight} px ·{' '}
                  {activePreviewPage.effectiveColorspace.toUpperCase()} ·{' '}
                  {formatByteSize(activePreviewPage.jpegBytes.byteLength)}
                  {activePreviewPage.unchangedSingleJpeg ? ' · JPEG Asli (Tanpa Ubah)' : ''}
                </div>
              </div>
              <button
                type="button"
                className="btn o"
                onClick={() => setPreviewItemId(null)}
              >
                Tutup
              </button>
            </div>

            <div
              style={{
                flex: 1,
                minHeight: 240,
                overflow: 'auto',
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'center',
                background: 'var(--in)',
                borderRadius: 10,
                border: '1px solid var(--bd)',
                padding: 12,
              }}
            >
              {previewImageUrl && (
                <img
                  src={previewImageUrl}
                  alt={`${previewItem.fileName} halaman ${activePreviewPage.pageNumber}`}
                  style={{
                    maxWidth: '100%',
                    height: 'auto',
                    borderRadius: 4,
                    boxShadow: '0 4px 18px rgba(0,0,0,0.2)',
                  }}
                />
              )}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn o"
                  disabled={previewPageIdx <= 0}
                  onClick={() => setPreviewPageIdx((p) => Math.max(0, p - 1))}
                >
                  ← Halaman Sebelumnya
                </button>
                <button
                  type="button"
                  className="btn o"
                  disabled={previewPageIdx >= previewItem.pages.length - 1}
                  onClick={() =>
                    setPreviewPageIdx((p) => Math.min(previewItem.pages.length - 1, p + 1))
                  }
                >
                  Halaman Berikutnya →
                </button>
              </div>
              <button
                type="button"
                className="btn p"
                onClick={() => {
                  const pad = String(activePreviewPage.pageNumber).padStart(2, '0')
                  downloadBlob(
                    new Blob([activePreviewPage.jpegBytes.slice().buffer], { type: 'image/jpeg' }),
                    `${previewItem.baseName}_p${pad}.jpg`
                  )
                }}
              >
                <IconDownload size={14} />
                <span>Unduh Halaman Ini (.jpg)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
