// Modal "Buat Bundle Final" terintegrasi di ReferensiPage
// Menggabungkan: Referensi (tajam) -> Ref TL (CV scan JPEG kualitas rendah, tahun muda->tua) -> Data <Nama>.pdf (dari Auto-Isi Pegawai)
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconDownload, IconUpload } from '../../components/ActionIcons'
import { useToast } from '../../components/toastContext'
import { downloadBlob } from '../../docx'
import { fetchServerPdfPreviewBlob } from '../../previewPdfServer'
import {
  fetchEmployeeDocPdfBytes,
  listEmployeeDocs,
  uploadEmployeeDocPdf,
  type EmployeeDocItem,
} from '../../employeeDocsClient'
import {
  buildPdfFromScanJpegs,
  buildStructuredTenderZip,
  convertDocxBatchThrottled,
  formatDataDiriFileName,
  formatExpertBundleFolderName,
  formatRefBundleFileName,
  formatTtdFileName,
  mergePdfsWithBookmarks,
  rasterizePdfToScanJpegs,
  sortReferencesNewestFirst,
  type BundleReferenceDoc,
  type ExpertBundleItem,
  type MergePdfSection,
} from '../bundle/tenderBundleEngine'
import {
  DEFAULT_RASTERIZER_SETTINGS,
  formatRasterizerSummary,
  loadStoredRasterizerSettings,
  saveStoredRasterizerSettings,
  type RasterizerSettings,
} from '../rasterizer/pdfRasterizerEngine'
import { RasterizerSettingsPanel } from '../rasterizer/RasterizerSettingsPanel'
export interface BundleCvSourceFile {
  name: string
  fileName: string
  url: string
}

interface ReferensiBundleModalProps {
  open: boolean
  onClose: () => void
  apiBaseUrl: string
  authToken: string
  activeCompanyId: string
  employeeId: string
  employeeName: string
  defaultJabatanProyek: string
  defaultJabatanSertifikat: string
  projectName?: string
  ttdKey?: string
  cvSourceFiles: BundleCvSourceFile[]
  renderReferensiDocx: (signal: AbortSignal) => Promise<Blob>
  onLogActivity?: (entry: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
}

export function ReferensiBundleModal({
  open,
  onClose,
  apiBaseUrl,
  authToken,
  activeCompanyId,
  employeeId,
  employeeName,
  defaultJabatanProyek,
  defaultJabatanSertifikat,
  projectName,
  ttdKey,
  cvSourceFiles,
  renderReferensiDocx,
  onLogActivity,
}: ReferensiBundleModalProps) {
  const toast = useToast()
  const [orderNo, setOrderNo] = useState(1)
  const [jabatanProyek, setJabatanProyek] = useState(defaultJabatanProyek || 'Ketua Tim')
  const [jabatanSertifikat, setJabatanSertifikat] = useState(defaultJabatanSertifikat || '')
  const [refShortRole, setRefShortRole] = useState('TL')
  const [useScanJpegEffect, setUseScanJpegEffect] = useState(true)
  const [rasterSettings, setRasterSettings] = useState<RasterizerSettings>(() =>
    loadStoredRasterizerSettings()
  )
  const [showRasterSettingsModal, setShowRasterSettingsModal] = useState(false)
  const [draftRasterSettings, setDraftRasterSettings] = useState<RasterizerSettings>(() =>
    loadStoredRasterizerSettings()
  )
  const [includeDataDiriInPdf, setIncludeDataDiriInPdf] = useState(true)

  const [r2DataDocs, setR2DataDocs] = useState<EmployeeDocItem[]>([])
  const [selectedR2Key, setSelectedR2Key] = useState('')
  const [localDataName, setLocalDataName] = useState('')
  const [localDataBytes, setLocalDataBytes] = useState<Uint8Array | null>(null)
  const [uploadingData, setUploadingData] = useState(false)

  const [busyMode, setBusyMode] = useState<'zip' | 'pdf' | null>(null)
  const [progressText, setProgressText] = useState('')
  const [progressPct, setProgressPct] = useState(0)
  const [warnings, setWarnings] = useState<string[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const syncKey = open
    ? `${employeeId ?? ''}|${defaultJabatanProyek}|${defaultJabatanSertifikat}|${Boolean(apiBaseUrl)}`
    : ''
  const [prevSyncKey, setPrevSyncKey] = useState('')

  if (syncKey && syncKey !== prevSyncKey) {
    setPrevSyncKey(syncKey)
    setJabatanProyek(defaultJabatanProyek || 'Ketua Tim')
    setJabatanSertifikat(defaultJabatanSertifikat || '')
    setWarnings([])
    if (!employeeId || !apiBaseUrl) {
      setR2DataDocs([])
      setSelectedR2Key('')
    }
  } else if (!syncKey && prevSyncKey !== '') {
    setPrevSyncKey('')
  }

  useEffect(() => {
    if (!open || !employeeId || !apiBaseUrl) return
    let active = true
    listEmployeeDocs({ employeeId, authToken, apiBaseUrl })
      .then((docs) => {
        if (!active) return
        setR2DataDocs(docs)
        setSelectedR2Key(docs[0]?.key ?? '')
      })
      .catch(() => {
        if (!active) return
        setR2DataDocs([])
        setSelectedR2Key('')
      })
    return () => {
      active = false
    }
  }, [open, employeeId, apiBaseUrl, authToken])

  const sortedCvFiles = useMemo(
    () =>
      sortReferencesNewestFirst(
        cvSourceFiles.map((f) => ({
          ...f,
          title: f.name,
        }))
      ),
    [cvSourceFiles]
  )

  if (!open) return null

  const cleanEmpName = employeeName.trim() || 'Tenaga Ahli'
  const folderName = formatExpertBundleFolderName({
    orderNo,
    jabatan: jabatanProyek,
    keahlian: jabatanSertifikat,
    employeeName: cleanEmpName,
  })
  const refTlFileName = formatRefBundleFileName(cleanEmpName, refShortRole)
  const dataDiriLabel = formatDataDiriFileName(cleanEmpName)

  async function handleSaveLocalDataToR2() {
    if (!employeeId || !localDataBytes) return
    setUploadingData(true)
    try {
      const uploaded = await uploadEmployeeDocPdf({
        employeeId,
        fileName: dataDiriLabel,
        file: localDataBytes,
        authToken,
        apiBaseUrl,
      })
      const list = await listEmployeeDocs({ employeeId, authToken, apiBaseUrl })
      setR2DataDocs(list.length > 0 ? list : [uploaded])
      setSelectedR2Key(uploaded.key)
      setLocalDataBytes(null)
      setLocalDataName('')
      toast.success(`"${uploaded.fileName}" berhasil disimpan ke profil pegawai.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan PDF ke profil pegawai.')
    } finally {
      setUploadingData(false)
    }
  }

  async function handleRunExport(mode: 'zip' | 'pdf') {
    if (busyMode) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setBusyMode(mode)
    setWarnings([])
    setProgressPct(5)
    setProgressText('1/4 Merender dokumen Referensi (.docx & .pdf)…')

    const authHeaders: Record<string, string> = {
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(activeCompanyId ? { 'X-Company-Id': activeCompanyId } : {}),
    }

    try {
      // 1. Render Referensi (.docx -> .pdf tajam)
      const refDocxBlob = await renderReferensiDocx(controller.signal)
      const refDocxBytes = new Uint8Array(await refDocxBlob.arrayBuffer())
      if (controller.signal.aborted) throw new DOMException('Dibatalkan', 'AbortError')

      const refPdfBlob = await fetchServerPdfPreviewBlob(
        apiBaseUrl,
        refDocxBlob,
        authToken,
        controller.signal
      )
      if (!refPdfBlob) {
        throw new Error('Gagal mengonversi dokumen Referensi ke PDF di server.')
      }
      const refPdfBytes = new Uint8Array(await refPdfBlob.arrayBuffer())
      setProgressPct(18)

      // 2. Muat Data <Nama>.pdf (otomatis dari R2 Auto-Isi PDF atau attach lokal)
      let dataDiriBytes: Uint8Array | null = localDataBytes
      let dataDiriName = localDataName || dataDiriLabel
      if (!dataDiriBytes && selectedR2Key && employeeId) {
        setProgressText(`2/4 Memuat ${dataDiriLabel} dari profil pegawai…`)
        dataDiriBytes = await fetchEmployeeDocPdfBytes({
          employeeId,
          key: selectedR2Key,
          authToken,
          apiBaseUrl,
          signal: controller.signal,
        }).catch(() => null)
        const meta = r2DataDocs.find((d) => d.key === selectedR2Key)
        if (meta) dataDiriName = meta.fileName
      }

      // 3. Muat TTD PNG jika ada
      let ttdPngBytes: Uint8Array | null = null
      if (ttdKey) {
        const ttdRes = await fetch(`${apiBaseUrl}/api/ttd/file?key=${encodeURIComponent(ttdKey)}`, {
          headers: authHeaders,
          signal: controller.signal,
        }).catch(() => null)
        if (ttdRes?.ok) {
          ttdPngBytes = new Uint8Array(await ttdRes.arrayBuffer())
        }
      }

      // 4. Unduh & konversi kumpulan CV (urut tahun muda -> tua) bertahap max 2 paralel (L2 R2 Cache)
      const refDocs: BundleReferenceDoc[] = []
      const docxJobs: Array<{
        label: string
        docxBytes: Uint8Array
        target: BundleReferenceDoc
      }> = []

      setProgressText(`3/4 Memuat ${sortedCvFiles.length} berkas CV dari folder sumber…`)
      for (const f of sortedCvFiles) {
        if (controller.signal.aborted) throw new DOMException('Dibatalkan', 'AbortError')
        const res = await fetch(f.url, { headers: authHeaders, signal: controller.signal }).catch(() => null)
        if (!res?.ok) continue
        const bytes = new Uint8Array(await res.arrayBuffer())
        const entry: BundleReferenceDoc = {
          id: f.url,
          title: f.name,
          fileName: f.fileName,
          docxBytes: bytes,
        }
        refDocs.push(entry)
        docxJobs.push({ label: f.name, docxBytes: bytes, target: entry })
      }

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
            signal: controller.signal,
            onProgress: ({ completed, total, currentLabel }) => {
              const pct = 22 + Math.round((completed / Math.max(1, total)) * 42)
              setProgressPct(pct)
              setProgressText(`3/4 Konversi PDF CV (${completed}/${total}): ${currentLabel}…`)
            },
          }
        )

        const localWarns: string[] = []
        for (const r of converted) {
          if (r.pdfBytes) {
            r.job.target.pdfBytes = r.pdfBytes
          } else {
            localWarns.push(`Gagal mengonversi "${r.job.label}" ke PDF.`)
          }
        }
        if (localWarns.length > 0) setWarnings((prev) => [...prev, ...localWarns])
      }

      // 5. Rasterisasi PDF CV -> JPEG kualitas rendah + efek scan hangat halus (Ref/*.jpg & Ref TL)
      if (useScanJpegEffect) {
        const pdfReadyRefs = refDocs.filter((r) => r.pdfBytes && r.pdfBytes.byteLength > 0)
        for (let i = 0; i < pdfReadyRefs.length; i++) {
          if (controller.signal.aborted) throw new DOMException('Dibatalkan', 'AbortError')
          const refItem = pdfReadyRefs[i]!
          const pct = 65 + Math.round(((i + 1) / Math.max(1, pdfReadyRefs.length)) * 22)
          setProgressPct(pct)
          setProgressText(`4/4 Menyiapkan halaman format scan (${i + 1}/${pdfReadyRefs.length}): ${refItem.title}…`)
          try {
            refItem.jpegPages = await rasterizePdfToScanJpegs(refItem.pdfBytes!, {
              settings: rasterSettings,
              signal: controller.signal,
            })
          } catch (rasterErr) {
            if (rasterErr instanceof Error && rasterErr.name === 'AbortError') throw rasterErr
            setWarnings((prev) => [
              ...prev,
              `Format scan gagal untuk "${refItem.title}"; menggunakan berkas PDF asli.`,
            ])
          }
        }
      }

      const expertBundle: ExpertBundleItem = {
        id: employeeId || 'expert-1',
        orderNo,
        jabatan: jabatanProyek,
        keahlian: jabatanSertifikat,
        employeeId,
        employeeName: cleanEmpName,
        drhDocxBytes: refDocxBytes,
        drhPdfBytes: refPdfBytes,
        dataDiriPdfName: dataDiriName,
        dataDiriPdfBytes: dataDiriBytes,
        ttdPngName: formatTtdFileName(cleanEmpName),
        ttdPngBytes,
        references: refDocs,
      }

      setProgressPct(90)
      if (mode === 'zip') {
        setProgressText('Menyusun arsip ZIP lengkap (Ref/ .docx + .pdf + .jpg + Merged PDF)…')
        const zipOut = await buildStructuredTenderZip({
          experts: [expertBundle],
          projectName,
          refShortRole,
          includeToc: false,
          includeMergedPdfPerExpert: true,
          includeDataDiriInMergedPdf: includeDataDiriInPdf,
        })
        if (zipOut.warnings.length > 0) setWarnings((prev) => [...prev, ...zipOut.warnings])
        downloadBlob(new Blob([zipOut.zipBytes.slice().buffer], { type: 'application/zip' }), `${folderName}.zip`)
        toast.success(`Bundle ZIP "${folderName}.zip" berhasil dibuat!`)
      } else {
        setProgressText('Menggabungkan PDF Final (Referensi → Ref TL → Data Diri) + Bookmarks…')
        const refChildren: Array<{ title: string; fileName: string; pdfBytes: Uint8Array }> = []
        for (const r of refDocs) {
          if (r.jpegPages && r.jpegPages.length > 0) {
            const scanPdf = await buildPdfFromScanJpegs(r.jpegPages)
            refChildren.push({ title: r.title, fileName: `${r.title}.pdf`, pdfBytes: scanPdf })
          } else if (r.pdfBytes) {
            refChildren.push({ title: r.title, fileName: `${r.title}.pdf`, pdfBytes: r.pdfBytes })
          }
        }

        const sections: MergePdfSection[] = [
          { title: `Referensi / DRH — ${cleanEmpName}`, fileName: `${folderName}.pdf`, pdfBytes: refPdfBytes },
        ]
        if (refChildren.length > 0) {
          sections.push({
            title: `${refTlFileName} (${refChildren.length} surat)`,
            fileName: refTlFileName,
            pdfBytes: new Uint8Array(0),
            children: refChildren,
          })
        }
        if (includeDataDiriInPdf && dataDiriBytes) {
          sections.push({
            title: dataDiriName,
            fileName: dataDiriName,
            pdfBytes: dataDiriBytes,
          })
        }

        const merged = await mergePdfsWithBookmarks(sections)
        if (merged.warnings.length > 0) setWarnings((prev) => [...prev, ...merged.warnings])
        downloadBlob(new Blob([merged.pdfBytes.slice().buffer], { type: 'application/pdf' }), `${folderName}.pdf`)
        toast.success(`PDF Final "${folderName}.pdf" selesai (${merged.totalPages} halaman).`)
      }

      setProgressPct(100)
      onLogActivity?.({
        category: 'dokumen',
        action: `Buat Bundle Final (${mode.toUpperCase()})`,
        detail: `${folderName} (${refDocs.length} CV${dataDiriBytes ? ' + Data Diri PDF' : ''}).`,
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        toast.info('Pembuatan bundle dibatalkan.')
      } else {
        toast.error(err instanceof Error ? err.message : 'Gagal membuat bundle final.')
      }
    } finally {
      setBusyMode(null)
      setProgressText('')
      setProgressPct(0)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Buat Bundle Final Tenaga Ahli"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(2, 6, 23, 0.62)',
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
          maxWidth: 640,
          maxHeight: '90vh',
          overflowY: 'auto',
          gap: 12,
        }}
      >
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <b>Buat Bundle Final Tenaga Ahli</b>
            <div className="sub" style={{ fontSize: 12 }}>
              Urutan PDF: Referensi → {refTlFileName} (tahun muda→tua) → {dataDiriLabel}
            </div>
          </div>
          <button type="button" className="btn o" onClick={onClose} disabled={Boolean(busyMode)}>
            Tutup
          </button>
        </div>

        <div className="bundle-slot-box" style={{ fontSize: 12 }}>
          <span className="sub">Preview Nama Paket / Folder:</span>
          <strong style={{ color: 'var(--ac)', fontSize: 13 }}>{folderName}</strong>
        </div>

        <div className="grid2">
          <label style={{ fontSize: 12 }}>
            Nomor Urut
            <input
              type="number"
              min={1}
              max={99}
              value={orderNo}
              onChange={(e) => setOrderNo(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            Singkatan File Ref (mis. TL / AHLI)
            <input value={refShortRole} onChange={(e) => setRefShortRole(e.target.value)} placeholder="TL" />
          </label>
        </div>

        <div className="grid2">
          <label style={{ fontSize: 12 }}>
            Jabatan Proyek
            <input
              value={jabatanProyek}
              onChange={(e) => setJabatanProyek(e.target.value)}
              placeholder="Ketua Tim"
            />
          </label>
          <label style={{ fontSize: 12 }}>
            Jabatan Bawaan Sertifikat (SKK)
            <input
              value={jabatanSertifikat}
              onChange={(e) => setJabatanSertifikat(e.target.value)}
              placeholder="Ahli Geoteknik"
            />
          </label>
        </div>

        {/* Status CV Sumber (Urut Tahun Muda -> Tua) */}
        <div className="bundle-slot-box">
          <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
            <b>Kumpulan CV Sumber ({sortedCvFiles.length} file — urut tahun muda → tua)</b>
          </div>
          {sortedCvFiles.length === 0 ? (
            <div className="sub" style={{ fontSize: 11.5 }}>
              Belum ada folder CV terpilih di ReferensiPage. Pilih dulu sumber CV di panel SKK jika ingin menyertakan Ref TL & folder Ref/.
            </div>
          ) : (
            <div className="sub" style={{ fontSize: 11.5, maxHeight: 90, overflowY: 'auto' }}>
              {sortedCvFiles.map((f, idx) => (
                <div key={f.url}>
                  {idx + 1}. {f.name}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Status Data <Nama>.pdf (dari Auto-Isi PDF PegawaiPage) */}
        <div className="bundle-slot-box">
          <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <b style={{ fontSize: 12 }}>{dataDiriLabel} (KTP/NPWP/Ijazah/SKK)</b>
            <div className="row" style={{ gap: 6 }}>
              <label className="btn o" style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5, cursor: 'pointer' }}>
                <IconUpload size={12} />
                <span>Pilih PDF Lokal</span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (!f) return
                    setLocalDataName(f.name)
                    setLocalDataBytes(new Uint8Array(await f.arrayBuffer()))
                  }}
                />
              </label>
              {localDataBytes && employeeId && (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5 }}
                  disabled={uploadingData}
                  onClick={() => void handleSaveLocalDataToR2()}
                >
                  {uploadingData ? 'Menyimpan…' : 'Simpan ke Profil'}
                </button>
              )}
            </div>
          </div>
          {localDataBytes ? (
            <div className="sub" style={{ fontSize: 11.5 }}>
              Override lokal: <b>{localDataName}</b> ({(localDataBytes.byteLength / (1024 * 1024)).toFixed(2)} MB)
            </div>
          ) : r2DataDocs.length > 0 ? (
            <select value={selectedR2Key} onChange={(e) => setSelectedR2Key(e.target.value)}>
              <option value="">(Jangan sertakan Data Diri)</option>
              {r2DataDocs.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.fileName} ({(d.size / (1024 * 1024)).toFixed(2)} MB) — Tersimpan dari Auto-Isi Pegawai
                </option>
              ))}
            </select>
          ) : (
            <div className="sub" style={{ fontSize: 11.5 }}>
              Belum tersimpan di profil pegawai (unggah sekali saat Auto-Isi PDF di PegawaiPage atau pilih PDF lokal di atas).
            </div>
          )}
        </div>

        {/* Pengaturan Efek Scan & Penggabungan */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 6, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={useScanJpegEffect}
                onChange={(e) => setUseScanJpegEffect(e.target.checked)}
              />
              <span>
                Rasterisasi CV ke JPEG (efek scan/cetak):{' '}
                <span className="sub" style={{ fontSize: 11.5 }}>
                  {formatRasterizerSummary(rasterSettings)}
                </span>
              </span>
            </label>
            <button
              type="button"
              className="btn o"
              style={{ padding: '3px 8px', minHeight: 'auto', fontSize: 11.5 }}
              disabled={!useScanJpegEffect || Boolean(busyMode)}
              onClick={() => {
                setDraftRasterSettings({
                  ...rasterSettings,
                  colorManagement: { ...rasterSettings.colorManagement },
                })
                setShowRasterSettingsModal(true)
              }}
            >
              Pengaturan JPEG…
            </button>
          </div>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={includeDataDiriInPdf}
              onChange={(e) => setIncludeDataDiriInPdf(e.target.checked)}
            />
            <span>Gabungkan {dataDiriLabel} di bagian paling akhir PDF Final (seperti acuan 32 halaman)</span>
          </label>
        </div>

        {busyMode && (
          <div className="bundle-preflight-box">
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
              <span>{progressText}</span>
              <strong>{progressPct}%</strong>
            </div>
            <div className="bundle-size-bar">
              <div className="bundle-size-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn o"
                style={{ minHeight: 24, padding: '0 10px', fontSize: 11.5 }}
                onClick={() => abortRef.current?.abort()}
              >
                Batalkan
              </button>
            </div>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="preview-dirty-banner" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
            <b>Catatan Proses:</b>
            <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="row" style={{ gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn p"
            disabled={Boolean(busyMode)}
            onClick={() => void handleRunExport('pdf')}
          >
            <IconDownload size={14} />
            <span>{busyMode === 'pdf' ? 'Memproses PDF…' : 'Unduh PDF Final (.pdf)'}</span>
          </button>
          <button
            type="button"
            className="btn"
            disabled={Boolean(busyMode)}
            onClick={() => void handleRunExport('zip')}
          >
            <IconDownload size={14} />
            <span>{busyMode === 'zip' ? 'Membuat ZIP…' : 'Unduh Paket Lengkap (.zip)'}</span>
          </button>
        </div>
      </div>

      {showRasterSettingsModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Save As JPEG Settings"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1300,
            background: 'rgba(2, 6, 23, 0.72)',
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
              maxWidth: 420,
              maxHeight: '90vh',
              overflowY: 'auto',
              gap: 10,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <b>Save As JPEG Settings</b>
              <button
                type="button"
                className="btn o"
                style={{ padding: '2px 8px', minHeight: 'auto', fontSize: 12 }}
                onClick={() => setShowRasterSettingsModal(false)}
              >
                ✕
              </button>
            </div>
            <RasterizerSettingsPanel
              settings={draftRasterSettings}
              onChange={setDraftRasterSettings}
              onResetDefaults={() =>
                setDraftRasterSettings({
                  ...DEFAULT_RASTERIZER_SETTINGS,
                  colorManagement: { ...DEFAULT_RASTERIZER_SETTINGS.colorManagement },
                })
              }
              onOk={() => {
                setRasterSettings(draftRasterSettings)
                saveStoredRasterizerSettings(draftRasterSettings)
                setShowRasterSettingsModal(false)
              }}
              onCancel={() => setShowRasterSettingsModal(false)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
