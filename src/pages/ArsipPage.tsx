// Halaman Arsip Dokumen: menyimpan, melihat pratinjau, edit/hapus (author), dan request dokumen (non-author).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  archiveGeneratedDocx,
  deleteArchiveDoc,
  downloadArchiveDocx,
  fetchArchiveList,
  fetchArchivePreviewPdf,
  requestArchiveDoc,
  resolveArchiveRequest,
  updateArchiveDoc,
  type ArchiveDocumentItem,
} from '../archiveClient'
import {
  IconCheck,
  IconClose,
  IconDownload,
  IconEdit,
  IconFileDoc,
  IconRefresh,
  IconTrash,
  IconUpload,
} from '../components/ActionIcons'
import type { AuthSession } from '../components/LoginPage'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { computeFloatingMenuPosition, type FloatingMenuPos } from '../components/floatingMenuPosition'
import { PreviewLoadingOverlay, PreviewStatusBadge } from '../components/PreviewLoadingState'
import { PdfCanvasPreview } from '../components/PdfCanvasPreview'
import { useToast } from '../components/toastContext'
import { getStoredCompanyId, type CompanyMembership } from '../companyContext'
import { ArchiveNotificationPopover } from '../features/arsip/ArchiveNotificationPopover'
import {
  loadAckApprovedIds,
  saveAckApprovedIds,
  selectUnreadApprovedDocs,
} from '../features/arsip/archiveNotificationState'
import type { NewActivityLogInput } from '../App'

interface Props {
  active: boolean
  session?: AuthSession | null
  memberships?: CompanyMembership[]
  activeCompanyId?: string
  onLogActivity?: (entry: NewActivityLogInput) => void
}

const DOC_TYPES = ['Semua', 'Referensi', 'CV', 'PQ', 'Invoice', 'Umum'] as const
const EDIT_DOC_TYPES = ['Referensi', 'CV', 'PQ', 'Invoice', 'Umum'] as const
const ARCHIVE_PAGE_SIZE = 6

function formatDateTimeId(raw: string): string {
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw || '-'
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export default function ArsipPage({
  active,
  session,
  memberships = [],
  activeCompanyId = '',
  onLogActivity,
}: Props) {
  const toast = useToast()
  const sessionToken = session?.token ?? ''
  const [items, setItems] = useState<ArchiveDocumentItem[]>([])
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState('')

  const [searchQ, setSearchQ] = useState('')
  const [debouncedSearchQ, setDebouncedSearchQ] = useState('')
  const [filterType, setFilterType] = useState<string>('Semua')
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'title_asc' | 'title_desc' | 'size_desc'>('newest')
  const [mineOnly, setMineOnly] = useState(false)
  const [pageByCompany, setPageByCompany] = useState<Record<string, number>>({})
  const [selectedArchiveCompany, setSelectedArchiveCompany] = useState<string>(() =>
    (activeCompanyId || getStoredCompanyId() || memberships[0]?.companyId || '').toLowerCase()
  )

  const [selectedId, setSelectedId] = useState<string>('')
  const [previewingMobileId, setPreviewingMobileId] = useState<string>('')
  const [mobileFallbackPdf, setMobileFallbackPdf] = useState<{ title: string; url: string } | null>(
    null
  )
  const [previewPdfUrl, setPreviewPdfUrl] = useState('')
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const previewAbortRef = useRef<AbortController | null>(null)
  const listAbortRef = useRef<AbortController | null>(null)
  const previewPdfUrlRef = useRef('')
  const mobileFallbackUrlRef = useRef('')

  // Modal unggah manual
  const [showUpload, setShowUpload] = useState(false)
  const [uploadTitle, setUploadTitle] = useState('')
  const [uploadType, setUploadType] = useState<string>('Umum')
  const [uploadCompanyId, setUploadCompanyId] = useState<string>(
    () => activeCompanyId || getStoredCompanyId() || memberships[0]?.companyId || ''
  )
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)

  // Modal edit (Author)
  const [editingDoc, setEditingDoc] = useState<ArchiveDocumentItem | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editType, setEditType] = useState<string>('Umum')
  const [editFile, setEditFile] = useState<File | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)

  // Modal request dokumen (Non-Author)
  const [requestingDoc, setRequestingDoc] = useState<ArchiveDocumentItem | null>(null)
  const [requestNote, setRequestNote] = useState('')
  const [sendingRequest, setSendingRequest] = useState(false)

  const [busyActionId, setBusyActionId] = useState('')
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const [ackApprovedIds, setAckApprovedIds] = useState<Set<string>>(() =>
    loadAckApprovedIds(session?.username)
  )
  const [showNotifMenu, setShowNotifMenu] = useState(false)
  const [notifMenuPos, setNotifMenuPos] = useState<FloatingMenuPos | null>(null)

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearchQ(searchQ)
    }, 300)
    return () => window.clearTimeout(t)
  }, [searchQ])

  const loadArchive = useCallback(async (): Promise<ArchiveDocumentItem[]> => {
    if (!sessionToken) return []
    listAbortRef.current?.abort()
    const ctrl = new AbortController()
    listAbortRef.current = ctrl
    setLoadingList(true)
    setListError('')
    try {
      const data = await fetchArchiveList({
        authToken: sessionToken,
        q: debouncedSearchQ,
        docType: filterType,
        mineOnly,
        signal: ctrl.signal,
      })
      if (!ctrl.signal.aborted) {
        setItems(data)
      }
      return data
    } catch (err) {
      if (!ctrl.signal.aborted && (err as Error)?.name !== 'AbortError') {
        setListError(err instanceof Error ? err.message : 'Gagal memuat arsip dokumen.')
      }
      return []
    } finally {
      if (!ctrl.signal.aborted) {
        setLoadingList(false)
      }
    }
  }, [sessionToken, debouncedSearchQ, filterType, mineOnly])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void loadArchive()
    }, 0)
    const onArchiveUpdated = () => {
      void loadArchive()
    }
    const onCompanyChanged = () => {
      const nextCo = activeCompanyId || getStoredCompanyId() || memberships[0]?.companyId || ''
      setUploadCompanyId(nextCo)
      if (nextCo) setSelectedArchiveCompany(nextCo.toLowerCase())
      void loadArchive()
    }
    window.addEventListener('sidandi:archive-updated', onArchiveUpdated)
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    return () => {
      window.clearTimeout(timer)
      listAbortRef.current?.abort()
      window.removeEventListener('sidandi:archive-updated', onArchiveUpdated)
      window.removeEventListener('sidandi:company-changed', onCompanyChanged)
    }
  }, [active, activeCompanyId, memberships, loadArchive])

  const isMultiCompany = memberships.length > 1

  const sortedItems = useMemo(() => {
    const copy = [...items]
    copy.sort((a, b) => {
      if (sortBy === 'oldest') return new Date(a.updatedAt || 0).getTime() - new Date(b.updatedAt || 0).getTime()
      if (sortBy === 'title_asc') return a.title.localeCompare(b.title, 'id')
      if (sortBy === 'title_desc') return b.title.localeCompare(a.title, 'id')
      if (sortBy === 'size_desc') return (b.fileSize || 0) - (a.fileSize || 0)
      return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    })
    return copy
  }, [items, sortBy])

  const companyGroups = useMemo(() => {
    if (!isMultiCompany) {
      const totalPages = Math.max(1, Math.ceil(sortedItems.length / ARCHIVE_PAGE_SIZE))
      const rawPage = pageByCompany['__all__'] || 1
      const currentPage = Math.min(Math.max(1, rawPage), totalPages)
      const start = (currentPage - 1) * ARCHIVE_PAGE_SIZE
      return [
        {
          key: '__all__',
          code: memberships[0]?.code || 'NKP',
          name: memberships[0]?.name || 'Arsip Perusahaan',
          total: sortedItems.length,
          totalPages,
          currentPage,
          docs: sortedItems.slice(start, start + ARCHIVE_PAGE_SIZE),
        },
      ]
    }

    const grouped = new Map<string, ArchiveDocumentItem[]>()
    for (const m of memberships) {
      grouped.set(m.companyId, [])
    }
    for (const doc of sortedItems) {
      const cid = String(doc.companyId || 'nkp').toLowerCase()
      const bucket = grouped.get(cid)
      if (bucket) {
        bucket.push(doc)
      } else {
        grouped.set(cid, [doc])
      }
    }

    return Array.from(grouped.entries()).map(([cid, docs]) => {
      const meta = memberships.find((m) => m.companyId === cid)
      const totalPages = Math.max(1, Math.ceil(docs.length / ARCHIVE_PAGE_SIZE))
      const rawPage = pageByCompany[cid] || 1
      const currentPage = Math.min(Math.max(1, rawPage), totalPages)
      const start = (currentPage - 1) * ARCHIVE_PAGE_SIZE
      return {
        key: cid,
        code: meta?.code || docs[0]?.companyCode || cid.toUpperCase(),
        name:
          meta?.name ||
          docs[0]?.companyName ||
          (cid === 'phl' ? 'PT Putra Hegar Lugina' : cid === 'nkp' ? 'PT Nusa Karya Pembangunan' : cid.toUpperCase()),
        total: docs.length,
        totalPages,
        currentPage,
        docs: docs.slice(start, start + ARCHIVE_PAGE_SIZE),
      }
    })
  }, [isMultiCompany, sortedItems, memberships, pageByCompany])

  const setGroupPage = (groupKey: string, nextPage: number) => {
    setPageByCompany((prev) => ({ ...prev, [groupKey]: nextPage }))
  }

  const activeGroup = useMemo(() => {
    if (companyGroups.length === 0) return null
    if (!isMultiCompany) return companyGroups[0] ?? null
    return companyGroups.find((g) => g.key === selectedArchiveCompany) ?? companyGroups[0] ?? null
  }, [companyGroups, isMultiCompany, selectedArchiveCompany])

  const selectedDoc = useMemo(
    () => items.find((it) => it.id === selectedId) ?? null,
    [items, selectedId]
  )

  const unreadApprovedDocs = useMemo(
    () => selectUnreadApprovedDocs(items, ackApprovedIds),
    [items, ackApprovedIds]
  )

  const pendingIncomingList = useMemo(
    () =>
      items.flatMap((doc) =>
        doc.isAuthor
          ? doc.incomingRequests
              .filter((req) => req.status === 'pending')
              .map((req) => ({ doc, req }))
          : []
      ),
    [items]
  )

  const notifCount = pendingIncomingList.length + unreadApprovedDocs.length

  const acknowledgeApprovedIds = useCallback(
    (reqIds: string[]) => {
      if (reqIds.length === 0) return
      setAckApprovedIds((prev) => {
        const next = new Set(prev)
        let changed = false
        for (const id of reqIds) {
          if (id && !next.has(id)) {
            next.add(id)
            changed = true
          }
        }
        if (!changed) return prev
        saveAckApprovedIds(session?.username, next)
        return next
      })
    },
    [session?.username]
  )

  const setSafeMobileFallback = useCallback(
    (next: { title: string; url: string } | null) => {
      if (mobileFallbackUrlRef.current && mobileFallbackUrlRef.current !== next?.url) {
        URL.revokeObjectURL(mobileFallbackUrlRef.current)
      }
      mobileFallbackUrlRef.current = next?.url || ''
      setMobileFallbackPdf(next)
    },
    []
  )

  const handlePreviewDoc = useCallback(
    async (doc: ArchiveDocumentItem) => {
      if (!sessionToken) return
      const isMobileView =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(max-width: 1024px)').matches)

      if (isMobileView) {
        setPreviewingMobileId(doc.id)
        setSafeMobileFallback(null)
        // Buka tab kosong secara sinkron agar tidak diblokir popup blocker iOS Safari / Android Chrome
        const nativeWin = window.open('', '_blank')
        if (nativeWin) {
          try {
            nativeWin.document.title = `Pratinjau — ${doc.title}`
            nativeWin.document.body.innerHTML =
              '<div style="font-family:system-ui,-apple-system,sans-serif;background:#F4F6FA;color:#0F172A;min-height:100vh;display:flex;align-items:center;justify-content:center;margin:0;padding:24px;text-align:center;"><div><div style="font-size:15px;font-weight:600;margin-bottom:6px;">Menyiapkan pratinjau PDF…</div><div style="font-size:13px;color:#64748B;">Mohon tunggu sebentar, dokumen akan dibuka dengan viewer perangkat Anda.</div></div></div>'
          } catch {
            // Abaikan jika browser membatasi akses dokumen tab baru
          }
        }
        try {
          const pdfBlob = await fetchArchivePreviewPdf({
            id: doc.id,
            cacheKey: doc.updatedAt || String(doc.fileSize || ''),
            authToken: sessionToken,
          })
          const nextUrl = URL.createObjectURL(pdfBlob)
          if (nativeWin && !nativeWin.closed) {
            nativeWin.location.href = nextUrl
            // MED-FE-04: bebaskan ObjectURL setelah viewer tab baru memuat blob
            window.setTimeout(() => {
              try {
                URL.revokeObjectURL(nextUrl)
              } catch {
                // Abaikan
              }
            }, 60_000)
          } else {
            setSafeMobileFallback({ title: doc.title, url: nextUrl })
            toast.info(`Pratinjau "${doc.title}" siap. Ketuk tombol Buka PDF di atas.`)
          }
        } catch (err) {
          if (nativeWin && !nativeWin.closed) nativeWin.close()
          toast.error(
            err instanceof Error ? err.message : 'Gagal menyiapkan pratinjau PDF dokumen.'
          )
        } finally {
          setPreviewingMobileId('')
        }
        return
      }

      setSelectedId(doc.id)
      setPreviewError('')
      setIsRenderingPreview(true)
      previewAbortRef.current?.abort()
      const controller = new AbortController()
      previewAbortRef.current = controller

      try {
        const pdfBlob = await fetchArchivePreviewPdf({
          id: doc.id,
          cacheKey: doc.updatedAt || String(doc.fileSize || ''),
          authToken: sessionToken,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const nextUrl = URL.createObjectURL(pdfBlob)
        if (previewPdfUrlRef.current && previewPdfUrlRef.current !== nextUrl) {
          URL.revokeObjectURL(previewPdfUrlRef.current)
        }
        previewPdfUrlRef.current = nextUrl
        setPreviewPdfUrl(nextUrl)
      } catch (err) {
        if (controller.signal.aborted) return
        setPreviewError(
          err instanceof Error ? err.message : 'Gagal merender pratinjau PDF dokumen.'
        )
      } finally {
        if (!controller.signal.aborted) {
          setIsRenderingPreview(false)
        }
      }
    },
    [sessionToken, setSafeMobileFallback, toast]
  )

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort()
      if (previewPdfUrlRef.current) {
        URL.revokeObjectURL(previewPdfUrlRef.current)
        previewPdfUrlRef.current = ''
      }
      if (mobileFallbackUrlRef.current) {
        URL.revokeObjectURL(mobileFallbackUrlRef.current)
        mobileFallbackUrlRef.current = ''
      }
    }
  }, [])

  useEffect(() => {
    if (!editingDoc && !requestingDoc) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (editingDoc && !savingEdit) setEditingDoc(null)
        if (requestingDoc && !sendingRequest) setRequestingDoc(null)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [editingDoc, savingEdit, requestingDoc, sendingRequest])

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!sessionToken || !uploadFile) return
    const cleanTitle = uploadTitle.trim() || uploadFile.name.replace(/\.docx$/i, '')
    const targetCompany =
      uploadCompanyId || activeCompanyId || getStoredCompanyId() || memberships[0]?.companyId || ''
    const startedAtMs = Date.now()
    setUploading(true)
    setUploadProgress({
      title: 'Mengunggah Dokumen ke Arsip',
      currentIndex: 1,
      totalFiles: 1,
      currentFileName: uploadFile.name,
      stageLabel: 'Mengunggah berkas .docx ke server…',
      uploadedCount: 0,
      autoTemplatizedCount: 0,
      convertedDocCount: 0,
      startedAtMs,
    })
    try {
      const created = await archiveGeneratedDocx({
        title: cleanTitle,
        docType: uploadType,
        fileName: uploadFile.name,
        blob: uploadFile,
        companyId: isMultiCompany ? targetCompany || undefined : undefined,
        authToken: sessionToken,
      })
      setUploadProgress({
        title: 'Mengunggah Dokumen ke Arsip',
        currentIndex: 1,
        totalFiles: 1,
        currentFileName: uploadFile.name,
        stageLabel: 'Menyegarkan daftar arsip…',
        uploadedCount: 1,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })
      onLogActivity?.({
        category: 'dokumen',
        action: 'Unggah Dokumen ke Arsip',
        detail: `Mengarsipkan "${cleanTitle}" (${uploadType}).`,
      })
      setShowUpload(false)
      setUploadTitle('')
      setUploadFile(null)
      toast.success(`Dokumen "${cleanTitle}" berhasil diarsipkan.`)
      await loadArchive()
      if (created) {
        void handlePreviewDoc(created)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunggah dokumen.')
    } finally {
      setUploading(false)
      setUploadProgress(null)
    }
  }

  const openEditModal = (doc: ArchiveDocumentItem) => {
    setEditingDoc(doc)
    setEditTitle(doc.title)
    setEditType(doc.docType || 'Umum')
    setEditFile(null)
  }

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!sessionToken || !editingDoc) return
    const cleanTitle = editTitle.trim()
    if (!cleanTitle) return
    const startedAtMs = Date.now()
    setSavingEdit(true)
    if (editFile) {
      setUploadProgress({
        title: 'Mengunggah Revisi Arsip',
        currentIndex: 1,
        totalFiles: 1,
        currentFileName: editFile.name,
        stageLabel: 'Mengunggah berkas revisi .docx ke server…',
        uploadedCount: 0,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })
    }
    try {
      const hadRevisionFile = Boolean(editFile)
      await updateArchiveDoc({
        id: editingDoc.id,
        title: cleanTitle,
        docType: editType,
        file: editFile,
        authToken: sessionToken,
      })
      if (hadRevisionFile && editFile) {
        setUploadProgress({
          title: 'Mengunggah Revisi Arsip',
          currentIndex: 1,
          totalFiles: 1,
          currentFileName: editFile.name,
          stageLabel: 'Menyegarkan daftar arsip…',
          uploadedCount: 1,
          autoTemplatizedCount: 0,
          convertedDocCount: 0,
          startedAtMs,
        })
      }
      onLogActivity?.({
        category: 'dokumen',
        action: 'Edit Arsip Dokumen',
        detail: `Memperbarui arsip "${cleanTitle}"${hadRevisionFile ? ' beserta berkas revisi .docx' : ''}.`,
      })
      const editedId = editingDoc.id
      setEditingDoc(null)
      setEditFile(null)
      toast.success(`Arsip "${cleanTitle}" berhasil diperbarui.`)
      const freshItems = await loadArchive()
      if (selectedId === editedId && hadRevisionFile) {
        const refreshed = freshItems.find((i) => i.id === editedId)
        if (refreshed) void handlePreviewDoc(refreshed)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui arsip.')
    } finally {
      setSavingEdit(false)
      setUploadProgress(null)
    }
  }

  const executeDelete = async (doc: ArchiveDocumentItem) => {
    if (!sessionToken) return
    setBusyActionId(doc.id)
    try {
      await deleteArchiveDoc({ id: doc.id, authToken: sessionToken })
      onLogActivity?.({
        category: 'dokumen',
        action: 'Hapus Arsip Dokumen',
        detail: `Menghapus arsip "${doc.title}" (${doc.fileName}).`,
      })
      if (selectedId === doc.id) {
        setSelectedId('')
        if (previewPdfUrlRef.current) {
          URL.revokeObjectURL(previewPdfUrlRef.current)
          previewPdfUrlRef.current = ''
        }
        setPreviewPdfUrl('')
      }
      toast.success(`Arsip "${doc.title}" berhasil dihapus.`)
      await loadArchive()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus dokumen.')
    } finally {
      setBusyActionId('')
    }
  }

  const handleDelete = (doc: ArchiveDocumentItem) => {
    if (!sessionToken) return
    setConfirmState({
      title: 'Hapus Permanen Dokumen Arsip?',
      description: 'Berkas .docx akan dihapus permanen dari penyimpanan arsip dan tidak dapat dipulihkan.',
      detail: `${doc.companyCode ? `[${doc.companyCode}] ` : ''}${doc.title} (${doc.fileName})`,
      confirmLabel: 'Hapus Permanen',
      tone: 'danger',
      onConfirm: () => executeDelete(doc),
    })
  }

  const handleDownload = async (doc: ArchiveDocumentItem) => {
    if (!sessionToken) return
    setBusyActionId(doc.id)
    try {
      await downloadArchiveDocx({
        id: doc.id,
        fileName: doc.fileName,
        authToken: sessionToken,
      })
      if (!doc.isAuthor && doc.myRequest?.status === 'approved' && doc.myRequest.id) {
        acknowledgeApprovedIds([doc.myRequest.id])
      }
      onLogActivity?.({
        category: 'dokumen',
        action: 'Unduh Dokumen Arsip',
        detail: `Mengunduh arsip "${doc.title}" karya ${doc.authorName}.`,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunduh dokumen.')
    } finally {
      setBusyActionId('')
    }
  }

  const handleRequestSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!sessionToken || !requestingDoc) return
    setSendingRequest(true)
    try {
      await requestArchiveDoc({
        id: requestingDoc.id,
        note: requestNote,
        authToken: sessionToken,
      })
      onLogActivity?.({
        category: 'dokumen',
        action: 'Ajukan Akses Dokumen Arsip',
        detail: `Mengajukan permintaan akses dokumen "${requestingDoc.title}" ke ${requestingDoc.authorName}.`,
      })
      toast.success(
        `Permintaan "${requestingDoc.title}" dikirim ke ${requestingDoc.authorName}.`
      )
      setRequestingDoc(null)
      setRequestNote('')
      await loadArchive()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengirim permintaan dokumen.')
    } finally {
      setSendingRequest(false)
    }
  }

  const executeResolveRequest = async (
    doc: ArchiveDocumentItem,
    requestId: string,
    requesterName: string,
    status: 'approved' | 'rejected'
  ) => {
    if (!sessionToken) return
    setBusyActionId(requestId)
    try {
      await resolveArchiveRequest({
        requestId,
        status,
        authToken: sessionToken,
      })
      onLogActivity?.({
        category: 'dokumen',
        action: status === 'approved' ? 'Setujui Permintaan Dokumen' : 'Tolak Permintaan Dokumen',
        detail: `${status === 'approved' ? 'Menyetujui' : 'Menolak'} permintaan "${doc.title}" dari ${requesterName}.`,
      })
      toast.success(
        `Permintaan dari ${requesterName} untuk "${doc.title}" ${status === 'approved' ? 'disetujui' : 'ditolak'}.`
      )
      await loadArchive()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memproses permintaan.')
    } finally {
      setBusyActionId('')
    }
  }

  const handleResolveRequest = (
    doc: ArchiveDocumentItem,
    requestId: string,
    requesterName: string,
    status: 'approved' | 'rejected'
  ) => {
    if (!session?.token) return
    if (status === 'rejected') {
      setConfirmState({
        title: 'Tolak Permintaan Dokumen?',
        description: `${requesterName} tidak akan mendapatkan akses unduh untuk dokumen ini kecuali mengajukan ulang.`,
        detail: `Dokumen: "${doc.title}" · Pemohon: ${requesterName}`,
        confirmLabel: 'Tolak Permintaan',
        tone: 'danger',
        onConfirm: () => executeResolveRequest(doc, requestId, requesterName, 'rejected'),
      })
      return
    }
    void executeResolveRequest(doc, requestId, requesterName, 'approved')
  }

  return (
    <section id="arsip" className={active ? 'on' : undefined}>
      {showUpload && (
        <form
          onSubmit={handleUploadSubmit}
          className="card pad"
          style={{ marginBottom: 16, display: 'grid', gap: 12 }}
        >
          <b>Unggah Dokumen (.docx) ke Arsip</b>
          <div className="grid2">
            <label>
              Judul Dokumen
              <input
                type="text"
                placeholder="Mis. CV Ahli Geoteknik 2026"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
              />
            </label>
            <label>
              Jenis Dokumen
              <select value={uploadType} onChange={(e) => setUploadType(e.target.value)}>
                {EDIT_DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {isMultiCompany && (
            <label>
              Perusahaan Pemilik Arsip
              <select
                value={uploadCompanyId}
                onChange={(e) => setUploadCompanyId(e.target.value)}
              >
                {memberships.map((m) => (
                  <option key={m.companyId} value={m.companyId}>
                    [{m.code}] {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Pilih Berkas (.docx)
            <input
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              required
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn o" onClick={() => setShowUpload(false)}>
              Batal
            </button>
            <button type="submit" className="btn" disabled={uploading || !uploadFile}>
              {uploading ? 'Mengunggah…' : 'Simpan ke Arsip'}
            </button>
          </div>
        </form>
      )}

      {mobileFallbackPdf && (
        <div
          className="card pad"
          role="status"
          style={{
            marginBottom: 14,
            padding: '10px 0 10px 14px',
            fontSize: 13,
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            borderLeft: '3px solid var(--ac)',
            borderBottom: '1px solid var(--bd)',
            background: 'transparent',
          }}
        >
          <span>
            Pratinjau <b>{mobileFallbackPdf.title}</b> siap dibuka.
          </span>
          <a
            href={mobileFallbackPdf.url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn"
            style={{ padding: '6px 12px', fontSize: 12.5, textDecoration: 'none' }}
            onClick={() => setMobileFallbackPdf(null)}
          >
            Buka PDF
          </a>
        </div>
      )}

      <div className="cols arsip-cols">
        {/* Panel Kiri: Filter & Daftar Arsip */}
        <div className="card pad arsip-list-pane" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              type="search"
              placeholder="Cari judul, pembuat, atau jenis dokumen…"
              value={searchQ}
              onChange={(e) => {
                setSearchQ(e.target.value)
                setPageByCompany({})
              }}
              style={{ flex: '1 1 180px' }}
            />
            <select
              value={filterType}
              onChange={(e) => {
                setFilterType(e.target.value)
                setPageByCompany({})
              }}
              aria-label="Filter jenis dokumen"
              style={{ width: 'auto', minWidth: 135 }}
            >
              {DOC_TYPES.map((t) => (
                <option key={t} value={t}>
                  Jenis: {t}
                </option>
              ))}
            </select>
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as 'newest' | 'oldest' | 'title_asc' | 'title_desc' | 'size_desc')
                setPageByCompany({})
              }}
              aria-label="Urutkan arsip"
              style={{ width: 'auto', minWidth: 145 }}
            >
              <option value="newest">Urutkan: Terbaru</option>
              <option value="oldest">Urutkan: Terlama</option>
              <option value="title_asc">Urutkan: Judul A–Z</option>
              <option value="title_desc">Urutkan: Judul Z–A</option>
              <option value="size_desc">Urutkan: Ukuran Terbesar</option>
            </select>
          </div>

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, gap: 8 }}>
            <div className="row" style={{ gap: 10, alignItems: 'center' }}>
              <label className="row" style={{ gap: 6, cursor: 'pointer', flexDirection: 'row', alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={mineOnly}
                  onChange={(e) => {
                    setMineOnly(e.target.checked)
                    setPageByCompany({})
                  }}
                  style={{ width: 'auto' }}
                />
                <span>Hanya dokumen saya</span>
              </label>
              <span className="sub">
                {items.length} dokumen
              </span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                data-floating-menu-trigger="1"
                className={`btn icon ${showNotifMenu ? 'on' : 'o'}`}
                style={{ position: 'relative' }}
                onClick={(ev) => {
                  if (showNotifMenu) {
                    setShowNotifMenu(false)
                    setNotifMenuPos(null)
                    return
                  }
                  setShowNotifMenu(true)
                  setNotifMenuPos(
                    computeFloatingMenuPosition(ev.currentTarget, {
                      menuWidth: 340,
                      estimatedHeight: 280,
                    })
                  )
                }}
                data-tip={notifCount > 0 ? `Notifikasi Persetujuan (${notifCount})` : 'Notifikasi Persetujuan'}
                title="Lihat permintaan masuk & dokumen disetujui"
                aria-label="Notifikasi Persetujuan Arsip"
                aria-haspopup="menu"
                aria-expanded={showNotifMenu}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
                {notifCount > 0 && <span className="arsip-bell-badge">{notifCount}</span>}
              </button>
              <ArchiveNotificationPopover
                open={showNotifMenu}
                pos={notifMenuPos}
                onClose={() => {
                  setShowNotifMenu(false)
                  setNotifMenuPos(null)
                }}
                pendingIncoming={pendingIncomingList}
                unreadApproved={unreadApprovedDocs}
                busyActionId={busyActionId}
                onResolveRequest={handleResolveRequest}
                onDownloadApproved={(doc) => void handleDownload(doc)}
                onSelectDoc={(doc) => {
                  setShowNotifMenu(false)
                  setNotifMenuPos(null)
                  if (isMultiCompany && doc.companyId) {
                    setSelectedArchiveCompany(doc.companyId.toLowerCase())
                  }
                  void handlePreviewDoc(doc)
                }}
                onMarkAllApprovedRead={() => {
                  const ids = unreadApprovedDocs
                    .map((d) => d.myRequest?.id || '')
                    .filter(Boolean)
                  acknowledgeApprovedIds(ids)
                }}
              />
              <button
                type="button"
                className="btn o icon"
                onClick={loadArchive}
                disabled={loadingList}
                data-tip="Muat Ulang Arsip"
                title="Muat ulang daftar arsip"
                aria-label="Muat ulang daftar arsip"
              >
                <IconRefresh />
              </button>
              <button
                type="button"
                className={showUpload ? 'btn o icon' : 'btn icon'}
                onClick={() => setShowUpload((v) => !v)}
                data-tip={showUpload ? 'Tutup Form Unggah' : 'Unggah ke Arsip'}
                title={showUpload ? 'Tutup form unggah' : 'Unggah dokumen (.docx) ke arsip'}
                aria-label={showUpload ? 'Tutup Form Unggah' : 'Unggah Dokumen ke Arsip'}
              >
                {showUpload ? <IconClose /> : <IconUpload />}
              </button>
            </div>
          </div>

          {isMultiCompany && companyGroups.length > 1 && (
            <div className="arsip-company-switch" role="tablist" aria-label="Pilih perusahaan arsip">
              {companyGroups.map((g) => {
                const isSelCo = activeGroup?.key === g.key
                return (
                  <button
                    key={g.key}
                    type="button"
                    role="tab"
                    aria-selected={isSelCo}
                    className={`arsip-co-tab${isSelCo ? ' on' : ''}`}
                    onClick={() => setSelectedArchiveCompany(g.key)}
                    title={g.name}
                  >
                    <span>{g.code}</span>
                    <span className="arsip-co-count">{g.total}</span>
                  </button>
                )
              })}
            </div>
          )}

          {listError && (
            <div className="alert err" role="alert">
              {listError}
            </div>
          )}

          {loadingList && items.length === 0 ? (
            <div role="status" aria-label="Memuat daftar arsip" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {[0, 1, 2, 3, 4].map((idx) => (
                <div key={idx} className="arsip-item-row" aria-hidden={idx > 0 ? true : undefined}>
                  <span className="skel-shimmer" style={{ display: 'block', width: idx % 2 === 0 ? '68%' : '54%', height: 13, borderRadius: 5 }} />
                  <span className="skel-shimmer" style={{ display: 'block', width: '44%', height: 10, borderRadius: 4 }} />
                  <div className="row" style={{ gap: 6, marginTop: 2 }}>
                    <span className="skel-shimmer" style={{ width: 28, height: 28, borderRadius: 7 }} />
                    <span className="skel-shimmer" style={{ width: 28, height: 28, borderRadius: 7 }} />
                    <span className="skel-shimmer" style={{ width: 28, height: 28, borderRadius: 7 }} />
                  </div>
                </div>
              ))}
            </div>
          ) : !activeGroup || (items.length === 0 && !isMultiCompany) ? (
            <div className="sub" style={{ padding: '24px 8px', textAlign: 'center' }}>
              Belum ada dokumen di arsip. Dokumen yang dibuat dari halaman CV, Referensi, PQ, Invoice,
              atau Semua Dokumen akan otomatis tersimpan di sini.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {activeGroup.totalPages > 1 && (
                <div
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    paddingBottom: 6,
                    borderBottom: '1px solid var(--bd)',
                    flexWrap: 'wrap',
                  }}
                >
                  <span className="sub" style={{ fontSize: 11.5 }}>
                    {activeGroup.name} · {activeGroup.total} dokumen
                  </span>
                  <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '2px 8px', fontSize: 11.5, minHeight: 'auto' }}
                      disabled={activeGroup.currentPage <= 1}
                      onClick={() => setGroupPage(activeGroup.key, activeGroup.currentPage - 1)}
                      aria-label={`Halaman sebelumnya ${activeGroup.code}`}
                    >
                      ‹ Sebelumnya
                    </button>
                    <span className="sub" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                      Hal {activeGroup.currentPage} / {activeGroup.totalPages}
                    </span>
                    <button
                      type="button"
                      className="btn o"
                      style={{ padding: '2px 8px', fontSize: 11.5, minHeight: 'auto' }}
                      disabled={activeGroup.currentPage >= activeGroup.totalPages}
                      onClick={() => setGroupPage(activeGroup.key, activeGroup.currentPage + 1)}
                      aria-label={`Halaman berikutnya ${activeGroup.code}`}
                    >
                      Berikutnya ›
                    </button>
                  </div>
                </div>
              )}

              {activeGroup.docs.length === 0 ? (
                <div className="sub" style={{ fontSize: 12, padding: '16px 4px', textAlign: 'center' }}>
                  Belum ada dokumen di {activeGroup.name} untuk filter saat ini.
                </div>
              ) : (
                activeGroup.docs.map((doc) => {
                  const isSelected = doc.id === selectedId
                  const pendingReqs = doc.incomingRequests.filter((r) => r.status === 'pending')
                  const isBusy = busyActionId === doc.id

                  return (
                    <div
                      key={doc.id}
                      className={`arsip-item-row${isSelected ? ' is-selected' : ''}`}
                    >
                      <div
                        className="row"
                        style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            className="row"
                            style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
                          >
                            <span
                              style={{
                                fontWeight: 600,
                                fontSize: 13.5,
                                wordBreak: 'break-word',
                                color: 'var(--ink)',
                              }}
                            >
                              {doc.title}
                            </span>
                          </div>
                          <div className="sub" style={{ fontSize: 12, marginTop: 2 }}>
                            Author: <b>{doc.authorName}</b> ({doc.authorRole.toUpperCase()}) ·{' '}
                            {formatDateTimeId(doc.createdAt)}
                          </div>
                          <div className="sub" style={{ fontSize: 11.5, marginTop: 2 }}>
                            {doc.docType} · {formatBytes(doc.fileSize)}
                            {doc.isAuthor ? ' · Dokumen Anda' : ''}
                          </div>
                        </div>
                      </div>

                      {/* Tombol Aksi */}
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={`btn icon ${isSelected ? 'on' : 'o'}`}
                          style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                          onClick={() => handlePreviewDoc(doc)}
                          disabled={previewingMobileId === doc.id}
                          data-tip={previewingMobileId === doc.id ? 'Menyiapkan PDF…' : 'Pratinjau PDF'}
                          title="Lihat pratinjau PDF"
                          aria-label={`Pratinjau ${doc.title}`}
                        >
                          <IconFileDoc size={14} />
                        </button>

                        {doc.isAuthor ? (
                          <>
                            <button
                              type="button"
                              className="btn o icon"
                              style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                              onClick={() => handleDownload(doc)}
                              disabled={isBusy}
                              data-tip="Unduh (.docx)"
                              title="Unduh dokumen (.docx)"
                              aria-label={`Unduh ${doc.title}`}
                            >
                              <IconDownload size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn o icon"
                              style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                              onClick={() => openEditModal(doc)}
                              disabled={isBusy}
                              data-tip="Edit Dokumen"
                              title="Edit judul atau ganti berkas (.docx)"
                              aria-label={`Edit ${doc.title}`}
                            >
                              <IconEdit size={14} />
                            </button>
                            <span className="action-split" aria-hidden="true" />
                            <button
                              type="button"
                              className="btn o danger icon"
                              style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                              onClick={() => handleDelete(doc)}
                              disabled={isBusy}
                              data-tip="Hapus Dokumen"
                              title="Hapus permanen dokumen dari arsip"
                              aria-label={`Hapus ${doc.title}`}
                            >
                              <IconTrash size={14} />
                            </button>
                          </>
                        ) : doc.canDownload ? (
                          <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                            <button
                              type="button"
                              className="btn icon"
                              style={{ width: 28, minWidth: 28, height: 28, minHeight: 28, borderRadius: 7 }}
                              onClick={() => handleDownload(doc)}
                              disabled={isBusy}
                              data-tip={`Unduh (.docx) — Disetujui ${doc.authorName}`}
                              title={`Disetujui oleh ${doc.authorName}`}
                              aria-label={`Unduh ${doc.title}`}
                            >
                              <IconDownload size={14} />
                            </button>
                            <span
                              className="arsip-approved-pill"
                              title={`Permintaan disetujui oleh ${doc.authorName}`}
                            >
                              <IconCheck size={11} />
                              <span>Disetujui</span>
                            </span>
                          </div>
                        ) : doc.myRequest?.status === 'pending' ? (
                          <span
                            className="preview-status-badge"
                            style={{ fontSize: 11, padding: '3px 8px' }}
                            title="Menunggu persetujuan pembuat dokumen"
                          >
                            Menunggu Persetujuan
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 10px', fontSize: 11.5, minHeight: 28 }}
                            onClick={() => {
                              setRequestingDoc(doc)
                              setRequestNote('')
                            }}
                          >
                            <span>
                              {doc.myRequest?.status === 'rejected'
                                ? 'Ajukan Ulang'
                                : 'Ajukan Akses'}
                            </span>
                          </button>
                        )}
                      </div>

                          {/* Permintaan Masuk (hanya untuk Author) */}
                          {doc.isAuthor && pendingReqs.length > 0 && (
                            <div
                              style={{
                                marginTop: 4,
                                paddingLeft: 9,
                                borderLeft: '2.5px solid var(--ac)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 5,
                              }}
                            >
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ac)' }}>
                                Permintaan Dokumen Masuk ({pendingReqs.length})
                              </div>
                              {pendingReqs.map((r) => (
                                <div
                                  key={r.id}
                                  className="row"
                                  style={{
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 8,
                                    fontSize: 12,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <div>
                                    <b>{r.requesterName}</b> ({r.requesterRole.toUpperCase()})
                                    {r.note ? ` — "${r.note}"` : ''}
                                  </div>
                                  <div className="row" style={{ gap: 6 }}>
                                    <button
                                      type="button"
                                      className="btn icon"
                                      style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
                                      data-tip="Setujui Permintaan"
                                      title="Setujui permintaan akses"
                                      aria-label={`Setujui ${r.requesterName}`}
                                      disabled={busyActionId === r.id}
                                      onClick={() =>
                                        handleResolveRequest(doc, r.id, r.requesterName, 'approved')
                                      }
                                    >
                                      <IconCheck size={13} />
                                    </button>
                                    <button
                                      type="button"
                                      className="btn o danger icon"
                                      style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
                                      data-tip="Tolak Permintaan"
                                      title="Tolak permintaan akses"
                                      aria-label={`Tolak ${r.requesterName}`}
                                      disabled={busyActionId === r.id}
                                      onClick={() =>
                                        handleResolveRequest(doc, r.id, r.requesterName, 'rejected')
                                      }
                                    >
                                      <IconClose size={13} />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              )}
        </div>

        {/* Panel Kanan: Pratinjau PDF */}
        <div className="card pad arsip-preview-pane">
          <div
            className="row"
            style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}
          >
            <div style={{ minWidth: 0, flex: '1 1 180px' }}>
              <b>{selectedDoc ? selectedDoc.title : 'Pratinjau Dokumen Arsip'}</b>
              {selectedDoc && (
                <div className="sub" style={{ fontSize: 12 }}>
                  Author: {selectedDoc.authorName} · {formatDateTimeId(selectedDoc.createdAt)}
                </div>
              )}
            </div>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              {previewPdfUrl && (
                <a
                  href={previewPdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn o"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto', textDecoration: 'none' }}
                >
                  Buka PDF
                </a>
              )}
              <PreviewStatusBadge
                loading={isRenderingPreview}
                hasPdf={Boolean(previewPdfUrl)}
              />
            </div>
          </div>

          {previewError && (
            <div className="alert err" role="alert" style={{ marginBottom: 10 }}>
              {previewError}
            </div>
          )}

          <div className="preview-stage">
            <PreviewLoadingOverlay
              visible={isRenderingPreview}
              label="Memuat pratinjau dokumen arsip…"
              hasContent={Boolean(previewPdfUrl)}
            />
            <div className="paper" style={{ overflowX: 'auto' }}>
              {previewPdfUrl ? (
                <PdfCanvasPreview
                  pdfUrl={previewPdfUrl}
                  title={selectedDoc?.title || 'Pratinjau PDF Arsip'}
                />
              ) : (
                <div
                  className="sub"
                  style={{
                    padding: '48px 20px',
                    textAlign: 'center',
                    minHeight: 320,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  Pilih salah satu dokumen di sebelah kiri lalu klik "Pratinjau" untuk melihat isi
                  dokumen.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Modal Edit (Khusus Author) */}
      {editingDoc && (
        <div
          className="confirm-backdrop noprint"
          role="dialog"
          aria-modal="true"
          aria-label="Edit Dokumen Arsip"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget && !savingEdit) setEditingDoc(null)
          }}
        >
          <div className="confirm-card tone-accent prompt-dialog-box">
            <form onSubmit={handleEditSubmit} className="prompt-dialog-form">
              <h3 className="confirm-title" style={{ marginBottom: 6 }}>Edit Dokumen Arsip</h3>
              <label>
                Judul Dokumen
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </label>
              <label>
                Jenis Dokumen
                <select value={editType} onChange={(e) => setEditType(e.target.value)}>
                  {EDIT_DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Ganti Berkas (.docx) — Opsional
                <input
                  type="file"
                  accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(e) => setEditFile(e.target.files?.[0] ?? null)}
                />
              </label>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn o"
                  onClick={() => setEditingDoc(null)}
                  disabled={savingEdit}
                >
                  Batal
                </button>
                <button type="submit" className="btn" disabled={savingEdit}>
                  {savingEdit ? 'Menyimpan…' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Ajukan Akses Dokumen (Khusus Non-Author) */}
      {requestingDoc && (
        <div
          className="confirm-backdrop noprint"
          role="dialog"
          aria-modal="true"
          aria-label="Ajukan Akses Dokumen"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget && !sendingRequest) setRequestingDoc(null)
          }}
        >
          <div className="confirm-card tone-accent prompt-dialog-box">
            <form onSubmit={handleRequestSubmit} className="prompt-dialog-form">
              <h3 className="confirm-title" style={{ marginBottom: 4 }}>Ajukan Akses Dokumen</h3>
              <div className="sub" style={{ fontSize: 13 }}>
                Mengajukan permintaan unduh <b>{requestingDoc.title}</b> kepada{' '}
                <b>{requestingDoc.authorName}</b>. Silakan hubungi pembuat dokumen yang bersangkutan
                untuk persetujuan.
              </div>
              <label>
                Catatan / Keperluan (Opsional)
                <textarea
                  rows={3}
                  placeholder="Mis. Untuk kelengkapan dokumen tender proyek Q2…"
                  value={requestNote}
                  onChange={(e) => setRequestNote(e.target.value)}
                />
              </label>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn o"
                  onClick={() => setRequestingDoc(null)}
                  disabled={sendingRequest}
                >
                  Batal
                </button>
                <button type="submit" className="btn" disabled={sendingRequest}>
                  {sendingRequest ? 'Mengirim…' : 'Kirim Permintaan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <UploadProgressModal progress={uploadProgress} />
      <ConfirmDialog
        state={confirmState}
        busy={Boolean(busyActionId)}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}
