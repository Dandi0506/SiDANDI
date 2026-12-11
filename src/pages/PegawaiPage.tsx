// Halaman Data Pegawai: baca data .docx & PDF, cari, filter status, CRUD (admin & dev),
// form placeholder (boleh simpan walau kosong), kode unik, dan generate .docx per nama.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import type { Employee } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { Badge } from '../components/Badge'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { UploadProgressModal, type UploadProgressState } from '../components/UploadProgressModal'
import { FloatingMenu } from '../components/FloatingMenu'
import { computeFloatingMenuPosition, type FloatingMenuPos } from '../components/floatingMenuPosition'
import { IconDownload, IconEdit, IconFileDoc, IconPlus, IconSwap, IconTrash, IconUpload } from '../components/ActionIcons'
import { AlertBanner } from '../components/ui/AlertBanner'
import { EmptyTableRow } from '../components/ui/EmptyTableRow'
import { PaginationBar } from '../components/ui/PaginationBar'
import { initials, normalizeCleanText } from '../utils'
import { buildData, downloadBlob, renderDocx } from '../docx'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { uploadEmployeeDocPdf } from '../employeeDocsClient'
import { formatDataDiriFileName } from '../features/bundle/tenderBundleEngine'
import { buildApiHeaders } from '../services/httpClient'
import type { ExtendedEmployee } from '../cvEmployeeMapper'
import { getStoredCompanyId, type CompanyMembership } from '../companyContext'
import type {
  BorrowableEmployeeItem,
  PegawaiFilter as Filter,
  KsoLoanItem,
  NewEmployee,
  PegawaiSortDir as SortDir,
  PegawaiSortKey as SortKey,
} from '../features/pegawai/types'
import {
  EMPLOYEE_PAGE_SIZE,
  FILTERS,
  PDF_PARSE_TIMEOUT_MS,
  broadcastEmployeesChanged,
  cleanPersonName,
  clearStoredEmployees,
  createEmptyPlaceholderMap,
  extractPdfPlaceholdersWithAiFallback,
  formatPdfParseError,
  generateUniqueEmployeeCode,
  getAllowedWhatsappRoles,
  getCompanyFullName,
  getEmployeeWhatsapp,
  groupMasterPlaceholderFields,
  normalizeServerEmployee,
  normalizeWhatsappForUrl,
  parseDocxBufferToPlaceholders,
  runWithTimeout,
  sanitizeDocxFileName,
  summarizePdfExtraction,
  toEmployeeFromPlaceholders,
  type PdfExtractionSummary,
} from '../features/pegawai/pegawaiParsers'
import { KsoLoansPanel } from '../features/pegawai/KsoLoansPanel'
import { EmployeeFormDialog } from '../features/pegawai/EmployeeFormDialog'
import { WhatsappContactModal } from '../features/pegawai/WhatsappContactModal'

function IconWhatsapp() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.031 2c-5.516 0-9.969 4.453-9.969 9.969 0 1.766.469 3.484 1.344 5l-1.406 5.156 5.281-1.391c1.469.797 3.109 1.219 4.75 1.219 5.516 0 9.969-4.453 9.969-9.969S17.547 2 12.031 2zm5.813 14.078c-.25.703-1.438 1.344-2 1.422-.516.078-1.172.109-1.891-.125-.438-.141-1-.328-1.719-.641-3.031-1.313-5.016-4.375-5.172-4.578-.156-.203-1.234-1.641-1.234-3.125 0-1.484.781-2.219 1.063-2.516.281-.297.609-.375.813-.375.203 0 .406.004.578.012.188.008.438-.07.688.531.25.609.859 2.094.938 2.25.078.156.125.344.031.547-.094.203-.141.328-.297.5-.156.172-.313.391-.453.516-.156.141-.313.297-.141.594.172.297.781 1.281 1.672 2.078 1.156 1.031 2.125 1.344 2.422 1.5.297.156.469.125.641-.078.172-.203.734-.859.938-1.156.203-.297.406-.25.672-.141.266.109 1.719.813 2.016.953.297.141.484.219.563.344.078.125.078.719-.172 1.422z" />
    </svg>
  )
}

interface Props {
  active: boolean
  employees: Employee[]
  session?: AuthSession | null
  memberships?: CompanyMembership[]
  activeCompanyId?: string
  isSystemDev?: boolean
  onAdd: (e: NewEmployee) => void
  onUpdate?: (e: Employee) => void
  onDelete: (id: number) => void
}

export default function PegawaiPage({
  active,
  employees,
  session,
  memberships,
  activeCompanyId: activeCompanyIdProp,
  isSystemDev,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const canCrud = session?.role === 'admin' || session?.role === 'dev'
  const apiBaseUrl = resolvePreviewServerBase()
  const sessionToken = session?.token ?? ''
  const activeCompanyId = activeCompanyIdProp || getStoredCompanyId()

  const [masterTemplateUrl, setMasterTemplateUrl] = useState('')

  useEffect(() => {
    if (!active || !apiBaseUrl || !sessionToken) return
    const controller = new AbortController()
    fetch(`${apiBaseUrl}/api/templates`, {
      headers: buildApiHeaders({
        token: sessionToken,
        companyId: activeCompanyId,
        baseUrl: apiBaseUrl,
      }),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((tree) => {
        if (controller.signal.aborted || !tree || typeof tree !== 'object') return
        const entries: Array<{ name: string; url: string }> = []
        for (const folders of Object.values(tree as Record<string, Record<string, Array<{ fileName?: string; name?: string; url?: string }>>>)) {
          if (!folders || typeof folders !== 'object') continue
          for (const items of Object.values(folders)) {
            if (!Array.isArray(items)) continue
            for (const item of items) {
              if (!item?.url) continue
              const resolvedUrl = item.url.startsWith('/') ? `${apiBaseUrl}${item.url}` : item.url
              entries.push({ name: String(item.fileName || item.name || ''), url: resolvedUrl })
            }
          }
        }
        const specific = entries.find((e) =>
          /Template_Master_Data_Tenaga_Ahli_Referensi\.docx$/i.test(e.name)
        )
        const anyMaster = entries.find((e) => /master|pegawai|tenaga.?ahli/i.test(e.name))
        const picked = specific?.url || anyMaster?.url || entries[0]?.url || ''
        setMasterTemplateUrl(picked)
      })
      .catch(() => {
        // Abaikan jika daftar template belum tersedia
      })
    return () => {
      controller.abort()
    }
  }, [active, activeCompanyId, apiBaseUrl, sessionToken])

  const [records, setRecords] = useState<ExtendedEmployee[]>(() => {
    clearStoredEmployees()
    if (employees.length > 0) {
      return employees.map((emp, idx) =>
        toEmployeeFromPlaceholders(
          emp.id,
          {
            kode_unik: `TA-${300000 + idx}`,
            nama: emp.nama,
            nip: emp.nip,
            jabatan: emp.jabatan,
            unit: emp.unit,
            status_pegawai: emp.status,
          },
          `TA-${300000 + idx}`
        )
      )
    }
    return []
  })

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('Semua')
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [showImportMenu, setShowImportMenu] = useState(false)
  const [importMenuPos, setImportMenuPos] = useState<FloatingMenuPos | null>(null)
  const [openRowMenuId, setOpenRowMenuId] = useState<number | null>(null)
  const [openRowMenuPos, setOpenRowMenuPos] = useState<FloatingMenuPos | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)
  const [draftHomeCompanyId, setDraftHomeCompanyId] = useState<string>(() => getStoredCompanyId())
  const [draftPoolScope, setDraftPoolScope] = useState<'shared' | 'private'>('shared')
  const [draftPlaceholders, setDraftPlaceholders] = useState<Record<string, string>>(() =>
    createEmptyPlaceholderMap()
  )
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string>('')
  const [modalError, setModalError] = useState<string>('')
  const [pdfSummary, setPdfSummary] = useState<PdfExtractionSummary | null>(null)
  const [waError, setWaError] = useState<string>('')
  const [loadingLabel, setLoadingLabel] = useState<string>('')
  const [fetchingEmployees, setFetchingEmployees] = useState(false)
  const [exportingId, setExportingId] = useState<number | null>(null)
  const empDataPdfInputRef = useRef<HTMLInputElement>(null)
  const empDataPdfTargetRef = useRef<ExtendedEmployee | null>(null)
  const pendingAutoFillPdfRef = useRef<File | null>(null)

  // State Tahap 3: Peminjaman Tenaga Ahli KSO
  const [showKsoPanel, setShowKsoPanel] = useState(false)
  const [activeCompanyCode, setActiveCompanyCode] = useState<string>(() =>
    activeCompanyId.toUpperCase()
  )
  const [ksoLoans, setKsoLoans] = useState<KsoLoanItem[]>([])
  const [borrowableEmployees, setBorrowableEmployees] = useState<BorrowableEmployeeItem[]>([])
  const [ksoEmployeeId, setKsoEmployeeId] = useState<string>('')
  const [ksoProjectName, setKsoProjectName] = useState<string>('')
  const [ksoStartDate, setKsoStartDate] = useState<string>('')
  const [ksoEndDate, setKsoEndDate] = useState<string>('')
  const [ksoApprovalMode, setKsoApprovalMode] = useState<'request' | 'direct'>('request')
  const [ksoDirectNote, setKsoDirectNote] = useState<string>('')
  const [ksoBusy, setKsoBusy] = useState(false)
  const [ksoBusyLoanId, setKsoBusyLoanId] = useState('')
  const [companySyncTick, setCompanySyncTick] = useState(0)
  const [companyScope, setCompanyScope] = useState(activeCompanyId)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  // State Kontak WhatsApp TA (khusus mode DEV)
  const [waModalEmp, setWaModalEmp] = useState<ExtendedEmployee | null>(null)
  const [waDraft, setWaDraft] = useState('')
  const [waAllowAdmin, setWaAllowAdmin] = useState(true)
  const [waAllowUser, setWaAllowUser] = useState(false)
  const [waBusy, setWaBusy] = useState(false)

  if (companyScope !== activeCompanyId) {
    setCompanyScope(activeCompanyId)
    setActiveCompanyCode(activeCompanyId.toUpperCase())
    setErrorMessage('')
    setStatusMessage('')
    setModalError('')
    setWaError('')
    setOpenRowMenuId(null)
    setOpenRowMenuPos(null)
  }

  const dialog = useRef<HTMLDialogElement>(null)
  const docxFileInputRef = useRef<HTMLInputElement>(null)
  const pdfToolbarInputRef = useRef<HTMLInputElement>(null)
  const pdfModalInputRef = useRef<HTMLInputElement>(null)
  const actionSeqRef = useRef(0)

  useEffect(() => {
    if (!waModalEmp) return
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape' && !waBusy) {
        setWaModalEmp(null)
        setWaError('')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [waModalEmp, waBusy])

  const isDevUser = Boolean(isSystemDev ?? session?.role === 'dev')
  const selectedBorrowable =
    borrowableEmployees.find((b) => String(b.id) === ksoEmployeeId) ?? null
  const canUseDirectKso = Boolean(
    selectedBorrowable &&
      (memberships || []).some(
        (m) => m.companyId === selectedBorrowable.ownerCompanyId && m.effectiveRole === 'admin'
      )
  )
  const effectiveKsoApprovalMode: 'request' | 'direct' = canUseDirectKso
    ? ksoApprovalMode
    : 'request'

  function openWaModal(emp: ExtendedEmployee) {
    const existingWa = getEmployeeWhatsapp(emp)
    const roles = getAllowedWhatsappRoles(emp)
    setWaError('')
    setWaModalEmp(emp)
    setWaDraft(existingWa)
    setWaAllowAdmin(roles.includes('admin'))
    setWaAllowUser(roles.includes('user'))
  }

  async function saveWaContact(deleteNumber = false) {
    if (!waModalEmp || !apiBaseUrl || !sessionToken || waBusy) return
    const normalized = deleteNumber ? '' : normalizeWhatsappForUrl(waDraft)
    if (!deleteNumber && (!normalized || normalized.length < 9)) {
      setWaError('Masukkan nomor WhatsApp yang valid (minimal 9 digit).')
      return
    }
    setWaBusy(true)
    setWaError('')
    setErrorMessage('')
    try {
      const roles: string[] = ['dev']
      if (!deleteNumber && waAllowAdmin) roles.push('admin')
      if (!deleteNumber && waAllowUser) roles.push('user')
      const nextPh: Record<string, string> = {
        ...(waModalEmp.placeholders ?? {}),
        whatsapp: normalized,
        no_wa: normalized,
        whatsapp_roles: normalized ? roles.join(',') : '',
      }
      const res = await fetch(`${apiBaseUrl}/api/employees/${encodeURIComponent(String(waModalEmp.id))}`, {
        method: 'PUT',
        headers: buildHeaders(true),
        body: JSON.stringify({
          kodeUnik: waModalEmp.kodeUnik,
          nama: waModalEmp.nama,
          nip: waModalEmp.nip,
          jabatan: waModalEmp.jabatan,
          unit: waModalEmp.unit,
          status: waModalEmp.status,
          skk: waModalEmp.skk ?? null,
          placeholders: nextPh,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(data?.error || 'Gagal menyimpan kontak WhatsApp.')
      setRecords((prev) =>
        prev.map((item) => (item.id === waModalEmp.id ? { ...item, placeholders: nextPh } : item))
      )
      window.dispatchEvent(new CustomEvent('sidandi:employees-changed'))
      setStatusMessage(
        deleteNumber
          ? `Nomor WhatsApp ${waModalEmp.nama} berhasil dihapus.`
          : `Nomor WhatsApp ${waModalEmp.nama} berhasil disimpan.`
      )
      setWaModalEmp(null)
    } catch (err) {
      setWaError(err instanceof Error ? err.message : 'Gagal menyimpan kontak WhatsApp.')
    } finally {
      setWaBusy(false)
    }
  }

  const isBusy = Boolean(loadingLabel) || exportingId !== null

  function buildHeaders(withJson = false): Record<string, string> {
    return buildApiHeaders({
      token: sessionToken,
      companyId: activeCompanyId,
      baseUrl: apiBaseUrl,
      json: withJson,
    })
  }

  async function fetchEmployeesFromDb(signal?: AbortSignal): Promise<ExtendedEmployee[] | null> {
    if (!apiBaseUrl || !sessionToken) return null
    const res = await fetch(`${apiBaseUrl}/api/employees`, {
      headers: buildHeaders(false),
      signal,
    })
    if (!res.ok) {
      throw new Error('Gagal memuat data pegawai.')
    }
    const data = await res.json()
    const rawList = Array.isArray(data?.employees) ? data.employees : []
    return rawList
      .map((item: unknown, idx: number) => normalizeServerEmployee(item, idx))
      .filter((item: ExtendedEmployee | null): item is ExtendedEmployee => item !== null)
  }

  async function fetchKsoLoans(signal?: AbortSignal) {
    if (!apiBaseUrl || !sessionToken) return
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans`, {
        headers: buildHeaders(false),
        signal,
      })
      if (!res.ok || signal?.aborted) return
      const data = await res.json().catch(() => ({}))
      if (signal?.aborted) return
      if (data?.activeCompanyId) {
        setActiveCompanyCode(String(data.activeCompanyId).toUpperCase())
      }
      setKsoLoans(Array.isArray(data?.loans) ? (data.loans as KsoLoanItem[]) : [])
      setBorrowableEmployees(
        Array.isArray(data?.borrowableEmployees)
          ? (data.borrowableEmployees as BorrowableEmployeeItem[])
          : []
      )
    } catch {
      // Abaikan jika gagal memuat daftar pinjaman KSO
    }
  }

  useEffect(() => {
    const onCompanyChanged = () => {
      setActiveCompanyCode(getStoredCompanyId().toUpperCase())
      setCompanySyncTick((n) => n + 1)
    }
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    return () => window.removeEventListener('sidandi:company-changed', onCompanyChanged)
  }, [])

  useEffect(() => {
    if (!active || !apiBaseUrl || !sessionToken) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        setFetchingEmployees(true)
        try {
          const list = await fetchEmployeesFromDb(controller.signal)
          if (!list || controller.signal.aborted) return
          setRecords(list)
          clearStoredEmployees()
          setErrorMessage('')
          await fetchKsoLoans(controller.signal)
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
          const msg = err instanceof Error ? err.message : 'Gagal terhubung ke server data pegawai.'
          setErrorMessage(msg)
        } finally {
          if (!controller.signal.aborted) {
            setFetchingEmployees(false)
          }
        }
      })()
    }, 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeCompanyId, apiBaseUrl, sessionToken, companySyncTick])

  const pendingKsoCount = useMemo(
    () => ksoLoans.filter((l) => l.status === 'pending').length,
    [ksoLoans]
  )

  const executeSubmitKsoLoan = async (payload: {
    employeeId: number
    projectName: string
    startDate: string
    endDate: string
    approvalMode: 'request' | 'direct'
    directNote: string
  }) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    setKsoBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans`, {
        method: 'POST',
        headers: buildHeaders(true),
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMessage(data?.error || 'Gagal mengajukan peminjaman tenaga ahli KSO.')
        return
      }
      setKsoEmployeeId('')
      setKsoProjectName('')
      setKsoStartDate('')
      setKsoEndDate('')
      setKsoDirectNote('')
      setKsoApprovalMode('request')
      setStatusMessage(
        payload.approvalMode === 'direct'
          ? 'Peminjaman KSO (Akses Langsung) berhasil diaktifkan dengan label keterangan konfirmasi.'
          : 'Permintaan peminjaman tenaga ahli KSO berhasil dikirim dan menunggu persetujuan Admin pemilik.'
      )
      await fetchKsoLoans()
      const refreshed = await fetchEmployeesFromDb()
      if (refreshed) {
        setRecords(refreshed)
        broadcastEmployeesChanged()
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal memproses peminjaman KSO.')
    } finally {
      setKsoBusy(false)
    }
  }

  const handleSubmitKsoLoan = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || !apiBaseUrl || !session?.token) return
    const empId = Number(ksoEmployeeId)
    if (!empId) {
      setErrorMessage('Pilih tenaga ahli dari perusahaan lain yang akan dipinjam.')
      return
    }
    const cleanProject = ksoProjectName.trim()
    if (cleanProject.length < 3) {
      setErrorMessage('Nama proyek KSO wajib diisi (minimal 3 karakter).')
      return
    }
    if (ksoStartDate && ksoEndDate && ksoEndDate < ksoStartDate) {
      setErrorMessage('Tanggal selesai KSO tidak boleh lebih awal dari tanggal mulai.')
      return
    }
    const cleanNote = ksoDirectNote.trim()
    if (effectiveKsoApprovalMode === 'direct' && cleanNote.length < 10) {
      setErrorMessage(
        'Akses langsung wajib menyertakan keterangan konfirmasi yang jelas (minimal 10 karakter, mis. disetujui lisan oleh Direktur pada rapat KSO).'
      )
      return
    }

    const payload = {
      employeeId: empId,
      projectName: cleanProject,
      startDate: ksoStartDate,
      endDate: ksoEndDate,
      approvalMode: effectiveKsoApprovalMode,
      directNote: cleanNote,
    }

    if (effectiveKsoApprovalMode === 'direct') {
      const empMeta = borrowableEmployees.find((b) => b.id === empId)
      setConfirmState({
        title: 'Aktifkan Akses Langsung KSO?',
        description:
          'Peminjaman ini akan langsung aktif tanpa menunggu persetujuan Admin perusahaan pemilik, dan label keterangan konfirmasi akan tercatat pada riwayat audit.',
        detail: `Tenaga Ahli: ${empMeta ? `[${empMeta.ownerCode}] ${empMeta.nama}` : `#${empId}`} · Proyek: ${cleanProject} · Keterangan: "${cleanNote}"`,
        confirmLabel: 'Ya, Aktifkan Langsung',
        tone: 'warn',
        onConfirm: () => executeSubmitKsoLoan(payload),
      })
      return
    }

    await executeSubmitKsoLoan(payload)
  }

  const executeResolveKsoLoan = async (
    loan: KsoLoanItem,
    action: 'approve' | 'reject' | 'return'
  ) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    setKsoBusyLoanId(loan.id)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await fetch(`${apiBaseUrl}/api/employees/loans/${encodeURIComponent(loan.id)}`, {
        method: 'PATCH',
        headers: buildHeaders(true),
        body: JSON.stringify({ action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrorMessage(data?.error || 'Gagal memperbarui status peminjaman KSO.')
        return
      }
      const label =
        action === 'approve'
          ? 'disetujui'
          : action === 'reject'
            ? 'ditolak'
            : 'ditandai selesai / dikembalikan'
      setStatusMessage(`Peminjaman KSO "${loan.employeeName}" (${loan.projectName}) telah ${label}.`)
      await fetchKsoLoans()
      const refreshed = await fetchEmployeesFromDb()
      if (refreshed) {
        setRecords(refreshed)
        broadcastEmployeesChanged()
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal memperbarui peminjaman KSO.')
    } finally {
      setKsoBusyLoanId('')
    }
  }

  const handleResolveKsoLoan = (
    loan: KsoLoanItem,
    action: 'approve' | 'reject' | 'return'
  ) => {
    if (!canCrud || !apiBaseUrl || !session?.token) return
    if (action === 'reject') {
      setConfirmState({
        title: 'Tolak Permintaan Peminjaman KSO?',
        description: 'Permintaan peminjaman tenaga ahli ini akan ditolak dan tidak dapat digunakan di perusahaan peminjam.',
        detail: `${loan.employeeName} (${loan.ownerCode} → ${loan.borrowerCode}) · Proyek: ${loan.projectName}`,
        confirmLabel: 'Tolak Peminjaman',
        tone: 'danger',
        onConfirm: () => executeResolveKsoLoan(loan, 'reject'),
      })
      return
    }
    if (action === 'return') {
      setConfirmState({
        title: 'Selesaikan & Kembalikan Tenaga Ahli KSO?',
        description: 'Akses pinjaman KSO akan diakhiri dan tenaga ahli kembali ke perusahaan asalnya.',
        detail: `${loan.employeeName} (${loan.ownerCode} → ${loan.borrowerCode}) · Proyek: ${loan.projectName}`,
        confirmLabel: 'Ya, Kembalikan',
        tone: 'warn',
        onConfirm: () => executeResolveKsoLoan(loan, 'return'),
      })
      return
    }
    void executeResolveKsoLoan(loan, 'approve')
  }

  const existingCodes = useMemo(() => {
    const set = new Set<string>()
    for (const r of records) {
      if (r.kodeUnik) set.add(r.kodeUnik)
      if (r.placeholders.kode_unik) set.add(r.placeholders.kode_unik)
    }
    return set
  }, [records])

  const filterCounts = useMemo(() => {
    const counts: Record<Filter, number> = {
      Semua: records.length,
      Aktif: 0,
      Cuti: 0,
      Nonaktif: 0,
    }
    for (const r of records) {
      if (r.status === 'Aktif' || r.status === 'Cuti' || r.status === 'Nonaktif') {
        counts[r.status] += 1
      }
    }
    return counts
  }, [records])

  const q = normalizeCleanText(query).toLowerCase()
  const filteredList = useMemo(() => {
    const matched = records.filter((e) => {
      const matchStatus = filter === 'Semua' || e.status === filter
      const searchable = [
        e.kodeUnik ?? '',
        e.nama,
        e.nip,
        e.jabatan,
        e.unit,
        e.skk ?? '',
        ...Object.values(e.placeholders),
      ]
        .join(' ')
        .toLowerCase()
      return matchStatus && searchable.includes(q)
    })
    if (!sortKey) return matched
    const mul = sortDir === 'asc' ? 1 : -1
    return [...matched].sort((a, b) => {
      const valA =
        sortKey === 'kodeUnik'
          ? a.kodeUnik || ''
          : sortKey === 'nama'
            ? a.nama || ''
            : sortKey === 'nip'
              ? a.nip || ''
              : a.status || ''
      const valB =
        sortKey === 'kodeUnik'
          ? b.kodeUnik || ''
          : sortKey === 'nama'
            ? b.nama || ''
            : sortKey === 'nip'
              ? b.nip || ''
              : b.status || ''
      return valA.localeCompare(valB, 'id', { numeric: true, sensitivity: 'base' }) * mul
    })
  }, [records, filter, q, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(filteredList.length / EMPLOYEE_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const pageStartIndex = (safePage - 1) * EMPLOYEE_PAGE_SIZE
  const pagedList = useMemo(
    () => filteredList.slice(pageStartIndex, pageStartIndex + EMPLOYEE_PAGE_SIZE),
    [filteredList, pageStartIndex]
  )

  const toggleSort = (key: SortKey) => {
    setCurrentPage(1)
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
    } else {
      setSortKey(null)
      setSortDir('asc')
    }
  }

  const sortArrow = (key: SortKey) => {
    if (sortKey !== key) return '⇅'
    return sortDir === 'asc' ? '▲' : '▼'
  }

  const groupedFields = useMemo(() => groupMasterPlaceholderFields(), [])

  const openCreateDialog = () => {
    if (!canCrud || isBusy) return
    pendingAutoFillPdfRef.current = null
    const uniqueCode = generateUniqueEmployeeCode(existingCodes)
    setErrorMessage('')
    setModalError('')
    setPdfSummary(null)
    setEditingId(null)
    setDraftHomeCompanyId(activeCompanyId)
    setDraftPoolScope('shared')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        kode_unik: uniqueCode,
        status_pegawai: 'Aktif',
        nama_perusahaan: getCompanyFullName(activeCompanyId),
      })
    )
    dialog.current?.showModal()
  }

  const openEditDialog = (emp: ExtendedEmployee) => {
    if (!canCrud || isBusy) return
    pendingAutoFillPdfRef.current = null
    const code = emp.kodeUnik || emp.placeholders.kode_unik || generateUniqueEmployeeCode(existingCodes)
    setErrorMessage('')
    setModalError('')
    setEditingId(emp.id)
    setDraftHomeCompanyId(emp.homeCompanyId || '')
    setDraftPoolScope(emp.poolScope === 'private' ? 'private' : 'shared')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        ...emp.placeholders,
        kode_unik: code,
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      })
    )
    dialog.current?.showModal()
  }

  const closeDialog = () => {
    if (isBusy) return
    pendingAutoFillPdfRef.current = null
    setEditingId(null)
    setModalError('')
    setPdfSummary(null)
    setDraftPlaceholders(createEmptyPlaceholderMap())
    dialog.current?.close()
  }

  const generateAndDownloadEmployeeDocx = async (emp: ExtendedEmployee): Promise<boolean> => {
    const sourceUrl = emp.templateUrl || masterTemplateUrl
    if (!sourceUrl) return false

    const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })

    const data = buildData({
      proyek: undefined,
      tanggal: tanggalPanjang,
      nomor: emp.kodeUnik || emp.nip || '',
      customValues: {
        ...emp.placeholders,
        kode_unik: emp.kodeUnik || emp.placeholders.kode_unik || '',
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      },
    })

    const blob = await runWithTimeout(() => renderDocx(sourceUrl, data, 1))
    const fileName = sanitizeDocxFileName(
      emp.placeholders.nama || emp.nama,
      emp.kodeUnik || `TA-${emp.id}`
    )
    downloadBlob(blob, fileName)
    return true
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || isBusy) return

    const seq = ++actionSeqRef.current
    setModalError('')
    setErrorMessage('')

    const uniqueCode =
      normalizeCleanText(draftPlaceholders.kode_unik) || generateUniqueEmployeeCode(existingCodes)
    const normalizedPlaceholders = createEmptyPlaceholderMap({
      ...draftPlaceholders,
      kode_unik: uniqueCode,
    })

    if (editingId !== null) {
      const existingItem = records.find((r) => r.id === editingId)
      const draftEmp = toEmployeeFromPlaceholders(
        editingId,
        normalizedPlaceholders,
        uniqueCode,
        existingItem?.templateUrl || masterTemplateUrl
      )

      try {
        setLoadingLabel('Menyimpan perubahan...')
        let savedEmp = draftEmp
        if (apiBaseUrl && sessionToken) {
          const res = await fetch(`${apiBaseUrl}/api/employees/${editingId}`, {
            method: 'PUT',
            headers: buildHeaders(true),
            body: JSON.stringify({
              kodeUnik: draftEmp.kodeUnik,
              nama: draftEmp.nama,
              nip: draftEmp.nip,
              jabatan: draftEmp.jabatan,
              unit: draftEmp.unit,
              status: draftEmp.status,
              skk: draftEmp.skk ?? null,
              templateUrl: draftEmp.templateUrl ?? null,
              homeCompanyId: draftHomeCompanyId || null,
              poolScope: draftPoolScope,
              placeholders: normalizedPlaceholders,
            }),
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}))
            throw new Error(errBody?.error || 'Gagal memperbarui data pegawai.')
          }
          const data = await res.json()
          savedEmp = normalizeServerEmployee(data?.employee, 0) ?? draftEmp
        }
        if (seq !== actionSeqRef.current) return

        setRecords((prev) => {
          const next = prev.map((item) => (item.id === editingId ? savedEmp : item))
          broadcastEmployeesChanged()
          return next
        })
        onUpdate?.({
          id: savedEmp.id,
          nama: savedEmp.nama,
          nip: savedEmp.nip,
          jabatan: savedEmp.jabatan,
          unit: savedEmp.unit,
          status: savedEmp.status,
        })
        const pendingPdf = pendingAutoFillPdfRef.current
        pendingAutoFillPdfRef.current = null
        let autoSavedPdfName = ''
        if (pendingPdf && apiBaseUrl && sessionToken) {
          const uploaded = await uploadEmployeeDocPdf({
            employeeId: String(savedEmp.id),
            fileName: formatDataDiriFileName(savedEmp.nama),
            file: pendingPdf,
            authToken: sessionToken,
            apiBaseUrl,
          }).catch(() => null)
          if (uploaded) autoSavedPdfName = uploaded.fileName
        }

        setStatusMessage(
          autoSavedPdfName
            ? `Data ${savedEmp.nama} (${savedEmp.kodeUnik}) & berkas "${autoSavedPdfName}" berhasil disimpan.`
            : `Data ${savedEmp.nama} (${savedEmp.kodeUnik}) berhasil disimpan.`
        )
        setEditingId(null)
        setModalError('')
        setDraftPlaceholders(createEmptyPlaceholderMap())
        dialog.current?.close()
      } catch (err) {
        if (seq !== actionSeqRef.current) return
        setModalError(err instanceof Error ? err.message : 'Gagal menyimpan perubahan pegawai.')
      } finally {
        if (seq === actionSeqRef.current) setLoadingLabel('')
      }
      return
    }

    const tempId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
    const draftCreated = toEmployeeFromPlaceholders(
      tempId,
      normalizedPlaceholders,
      uniqueCode,
      masterTemplateUrl
    )

    try {
      setLoadingLabel('Menyimpan data pegawai...')
      let createdEmp = draftCreated
      if (apiBaseUrl && sessionToken) {
        const res = await fetch(`${apiBaseUrl}/api/employees`, {
          method: 'POST',
          headers: buildHeaders(true),
          body: JSON.stringify({
            kodeUnik: draftCreated.kodeUnik,
            nama: draftCreated.nama,
            nip: draftCreated.nip,
            jabatan: draftCreated.jabatan,
            unit: draftCreated.unit,
            status: draftCreated.status,
            skk: draftCreated.skk ?? null,
            templateUrl: draftCreated.templateUrl ?? null,
            homeCompanyId: draftHomeCompanyId || null,
            poolScope: draftPoolScope,
            placeholders: normalizedPlaceholders,
          }),
        })
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || 'Gagal menyimpan data pegawai baru.')
        }
        const data = await res.json()
        createdEmp = normalizeServerEmployee(data?.employee, 0) ?? draftCreated
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, createdEmp]
        broadcastEmployeesChanged()
        return next
      })
      onAdd({
        nama: createdEmp.nama,
        nip: createdEmp.nip,
        jabatan: createdEmp.jabatan,
        unit: createdEmp.unit,
        status: createdEmp.status,
      })

      const pendingPdf = pendingAutoFillPdfRef.current
      pendingAutoFillPdfRef.current = null
      if (pendingPdf && apiBaseUrl && sessionToken) {
        await uploadEmployeeDocPdf({
          employeeId: String(createdEmp.id),
          fileName: formatDataDiriFileName(createdEmp.nama),
          file: pendingPdf,
          authToken: sessionToken,
          apiBaseUrl,
        }).catch(() => null)
      }

      setEditingId(null)
      setModalError('')
      setDraftPlaceholders(createEmptyPlaceholderMap())
      dialog.current?.close()

      let exported = false
      let exportErrorMsg = ''
      try {
        setLoadingLabel('Menyiapkan dokumen pegawai...')
        exported = await generateAndDownloadEmployeeDocx(createdEmp)
      } catch (exportErr) {
        exportErrorMsg =
          exportErr instanceof Error ? exportErr.message : 'Gagal membuat dokumen pegawai.'
      }
      if (seq !== actionSeqRef.current) return

      setStatusMessage(
        exported
          ? `Pegawai baru ditambahkan (${createdEmp.kodeUnik}) dan dokumen "${sanitizeDocxFileName(createdEmp.nama, createdEmp.kodeUnik || '')}" berhasil dibuat.`
          : `Pegawai baru ditambahkan (${createdEmp.kodeUnik}).`
      )
      if (exportErrorMsg) {
        setErrorMessage(`Data pegawai tersimpan, namun unduh dokumen gagal: ${exportErrorMsg}`)
      }
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal memproses pegawai baru.'
      setModalError(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
      }
    }
  }

  const executeRemove = async (emp: ExtendedEmployee) => {
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    try {
      setLoadingLabel('Menghapus data pegawai...')
      if (apiBaseUrl && session?.token && emp.id > 0) {
        const res = await fetch(`${apiBaseUrl}/api/employees/${emp.id}`, {
          method: 'DELETE',
          headers: buildHeaders(false),
        })
        if (!res.ok && res.status !== 404) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || `Gagal menghapus pegawai (HTTP ${res.status})`)
        }
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = prev.filter((item) => item.id !== emp.id)
        broadcastEmployeesChanged()
        return next
      })
      onDelete(emp.id)
      setStatusMessage(`Data ${emp.nama} (${emp.kodeUnik || emp.id}) telah dihapus.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus pegawai')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const remove = (emp: ExtendedEmployee) => {
    if (!canCrud || isBusy) return
    setConfirmState({
      title: 'Hapus Permanen Pegawai / Tenaga Ahli?',
      description: 'Seluruh data master & placeholder milik personil ini akan dihapus permanen dan tidak dapat dipulihkan.',
      detail: `${emp.nama} · Kode: ${emp.kodeUnik || emp.id} · NIP: ${emp.nip}`,
      confirmLabel: 'Hapus Permanen',
      tone: 'danger',
      onConfirm: () => executeRemove(emp),
    })
  }

  const persistImportedEmployee = async (draft: ExtendedEmployee): Promise<ExtendedEmployee> => {
    if (!apiBaseUrl || !sessionToken) return draft
    const res = await fetch(`${apiBaseUrl}/api/employees`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({
        kodeUnik: draft.kodeUnik,
        nama: draft.nama,
        nip: draft.nip,
        jabatan: draft.jabatan,
        unit: draft.unit,
        status: draft.status,
        skk: draft.skk ?? null,
        templateUrl: draft.templateUrl ?? null,
        homeCompanyId: draft.homeCompanyId || activeCompanyId || null,
        poolScope: draft.poolScope || 'shared',
        placeholders: draft.placeholders,
      }),
    })
    const errOrData = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(errOrData?.error || 'Gagal menyimpan data impor pegawai.')
    }
    return normalizeServerEmployee(errOrData?.employee, 0) ?? draft
  }

  const handleDownloadSingleDocx = async (emp: ExtendedEmployee) => {
    if (isBusy) return
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    setExportingId(emp.id)
    setLoadingLabel('Merender dokumen .docx...')
    try {
      const ok = await generateAndDownloadEmployeeDocx(emp)
      if (seq !== actionSeqRef.current) return
      if (!ok) {
        setErrorMessage('Template master .docx tidak ditemukan.')
      }
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membuat file .docx'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setExportingId(null)
        setLoadingLabel('')
      }
    }
  }

  const handleImportDocxData = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy) return

    const seq = ++actionSeqRef.current
    const startedAtMs = Date.now()
    setErrorMessage('')
    setLoadingLabel('Membaca file .docx...')
    setUploadProgress({
      title: 'Mengimpor Data Pegawai (.docx)',
      currentIndex: 1,
      totalFiles: 1,
      currentFileName: file.name,
      stageLabel: 'Membaca & memetakan placeholder berkas .docx…',
      uploadedCount: 0,
      autoTemplatizedCount: 0,
      convertedDocCount: 0,
      startedAtMs,
    })
    try {
      const buf = await runWithTimeout(() => file.arrayBuffer())
      if (seq !== actionSeqRef.current) return

      const parsed = parseDocxBufferToPlaceholders(buf)
      const uniqueCode =
        normalizeCleanText(parsed.kode_unik) || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.docx$/i, ''), uniqueCode)

      const draftEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...parsed,
          kode_unik: uniqueCode,
          nama: parsed.nama || fallbackName,
        },
        uniqueCode,
        masterTemplateUrl
      )
      setUploadProgress({
        title: 'Mengimpor Data Pegawai (.docx)',
        currentIndex: 1,
        totalFiles: 1,
        currentFileName: file.name,
        stageLabel: `Menyimpan data ${draftEmp.nama} ke database…`,
        uploadedCount: 0,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })
      const importedEmp = await persistImportedEmployee(draftEmp)
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, importedEmp]
        broadcastEmployeesChanged()
        return next
      })
      onAdd({
        nama: importedEmp.nama,
        nip: importedEmp.nip,
        jabatan: importedEmp.jabatan,
        unit: importedEmp.unit,
        status: importedEmp.status,
      })
      setStatusMessage(
        `Berhasil membaca "${file.name}" dan menambahkan ${importedEmp.nama} (${importedEmp.kodeUnik}).`
      )
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const msg = err instanceof Error ? err.message : 'Gagal membaca file .docx'
      setErrorMessage(msg)
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
        setUploadProgress(null)
      }
      e.target.value = ''
    }
  }

  const handleImportPdfToList = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy || !canCrud) return

    const seq = ++actionSeqRef.current
    const startedAtMs = Date.now()
    const pdfController = new AbortController()
    let activeWorker: { terminate: () => Promise<unknown> } | null = null
    setErrorMessage('')
    setLoadingLabel('Mengekstrak data PDF...')
    setUploadProgress({
      title: 'Mengimpor Pegawai dari PDF',
      currentIndex: 1,
      totalFiles: 1,
      currentFileName: file.name,
      stageLabel: 'Membaca teks & OCR berkas PDF (KTP/Ijazah/SKK)…',
      uploadedCount: 0,
      autoTemplatizedCount: 0,
      convertedDocCount: 0,
      startedAtMs,
    })
    try {
      const result = await runWithTimeout(
        () =>
          extractPdfPlaceholdersWithAiFallback(file, {
            apiBaseUrl,
            sessionToken,
            activeCompanyId,
            signal: pdfController.signal,
            registerWorker: (w) => {
              activeWorker = w
            },
            onProgress: (prog) => {
              setUploadProgress({
                title: 'Mengimpor Pegawai dari PDF',
                currentIndex: prog.pageNum,
                totalFiles: prog.totalPages,
                currentFileName: file.name,
                stageLabel: prog.stage,
                uploadedCount: 0,
                autoTemplatizedCount: 0,
                convertedDocCount: 0,
                startedAtMs,
              })
            },
          }),
        PDF_PARSE_TIMEOUT_MS,
        () => {
          pdfController.abort()
          void activeWorker?.terminate().catch(() => {})
        }
      )
      if (seq !== actionSeqRef.current) return
      const extracted = result.placeholders
      const engineTag =
        result.engine === 'gemini-vision'
          ? `Gemini Vision (${result.model || 'AI'})`
          : 'OCR Lokal'

      const enrichedExtracted: Record<string, string> = {
        ...extracted,
        nama_perusahaan:
          normalizeCleanText(extracted.nama_perusahaan) || getCompanyFullName(activeCompanyId),
      }
      if (enrichedExtracted.pendidikan_no_ijazah_1 && !enrichedExtracted.no_ijazah_1) {
        enrichedExtracted.no_ijazah_1 = enrichedExtracted.pendidikan_no_ijazah_1
      }
      const summary = summarizePdfExtraction(enrichedExtracted)
      const uniqueCode =
        normalizeCleanText(enrichedExtracted.kode_unik) || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.pdf$/i, ''), uniqueCode)

      const draftEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...enrichedExtracted,
          kode_unik: uniqueCode,
          nama: enrichedExtracted.nama || fallbackName,
          status_pegawai: enrichedExtracted.status_pegawai || 'Aktif',
        },
        uniqueCode,
        masterTemplateUrl
      )
      setUploadProgress({
        title: 'Mengimpor Pegawai dari PDF',
        currentIndex: 1,
        totalFiles: 1,
        currentFileName: file.name,
        stageLabel: `Menyimpan data ${draftEmp.nama} ke database…`,
        uploadedCount: 0,
        autoTemplatizedCount: 0,
        convertedDocCount: 0,
        startedAtMs,
      })
      const importedEmp = await persistImportedEmployee(draftEmp)
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, importedEmp]
        broadcastEmployeesChanged()
        return next
      })
      onAdd({
        nama: importedEmp.nama,
        nip: importedEmp.nip,
        jabatan: importedEmp.jabatan,
        unit: importedEmp.unit,
        status: importedEmp.status,
      })
      const missingNote =
        summary.missingLabels.length > 0
          ? ` Kolom belum terbaca: ${summary.missingLabels.join(', ')} — silakan lengkapi manual melalui tombol Edit.`
          : ' Seluruh kolom utama berhasil terbaca.'
      setStatusMessage(
        `Berhasil mengekstrak PDF "${file.name}" via ${engineTag} ke data ${importedEmp.nama} (${importedEmp.kodeUnik}) · ${summary.filledLabels.length}/${summary.totalKeyFields} kolom utama terbaca.${missingNote}`
      )
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(formatPdfParseError(err))
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
        setUploadProgress(null)
      }
      e.target.value = ''
    }
  }

  const handleAutoFillModalFromPdf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || isBusy || !canCrud) return

    const seq = ++actionSeqRef.current
    const startedAtMs = Date.now()
    const pdfController = new AbortController()
    let activeWorker: { terminate: () => Promise<unknown> } | null = null
    setModalError('')
    setLoadingLabel('Auto-isi dari PDF...')
    setUploadProgress({
      title: 'Auto-Isi Pegawai dari PDF',
      currentIndex: 1,
      totalFiles: 1,
      currentFileName: file.name,
      stageLabel: 'Mengekstrak identitas & kualifikasi dari PDF…',
      uploadedCount: 0,
      autoTemplatizedCount: 0,
      convertedDocCount: 0,
      startedAtMs,
    })
    try {
      const result = await runWithTimeout(
        () =>
          extractPdfPlaceholdersWithAiFallback(file, {
            apiBaseUrl,
            sessionToken,
            activeCompanyId,
            signal: pdfController.signal,
            registerWorker: (w) => {
              activeWorker = w
            },
            onProgress: (prog) => {
              setUploadProgress({
                title: 'Auto-Isi Pegawai dari PDF',
                currentIndex: prog.pageNum,
                totalFiles: prog.totalPages,
                currentFileName: file.name,
                stageLabel: prog.stage,
                uploadedCount: 0,
                autoTemplatizedCount: 0,
                convertedDocCount: 0,
                startedAtMs,
              })
            },
          }),
        PDF_PARSE_TIMEOUT_MS,
        () => {
          pdfController.abort()
          void activeWorker?.terminate().catch(() => {})
        }
      )
      if (seq !== actionSeqRef.current) return
      const extracted = result.placeholders
      const engineLabel =
        result.engine === 'gemini-vision'
          ? `Gemini Vision AI${result.model ? ` · ${result.model}` : ''}`
          : result.fallbackReason
            ? 'OCR Lokal (Fallback)'
            : 'OCR Lokal'

      const defaultCompanyName =
        normalizeCleanText(extracted.nama_perusahaan) ||
        normalizeCleanText(draftPlaceholders.nama_perusahaan) ||
        getCompanyFullName(draftHomeCompanyId || activeCompanyId)
      const enrichedExtracted: Record<string, string> = {
        ...extracted,
        ...(defaultCompanyName ? { nama_perusahaan: defaultCompanyName } : {}),
      }
      if (enrichedExtracted.pendidikan_no_ijazah_1 && !enrichedExtracted.no_ijazah_1) {
        enrichedExtracted.no_ijazah_1 = enrichedExtracted.pendidikan_no_ijazah_1
      }

      const summary: PdfExtractionSummary = {
        ...summarizePdfExtraction(enrichedExtracted),
        engineLabel,
      }
      setPdfSummary(summary)
      setDraftPlaceholders((prev) => {
        const next = { ...prev }
        for (const [k, v] of Object.entries(enrichedExtracted)) {
          const cleanVal = normalizeCleanText(v)
          if (cleanVal) {
            next[k] = cleanVal
          }
        }
        if (!normalizeCleanText(next.kode_unik)) {
          next.kode_unik = generateUniqueEmployeeCode(existingCodes)
        }
        return next
      })
      pendingAutoFillPdfRef.current = file
      const missingNote =
        summary.missingLabels.length > 0
          ? ` Kolom belum terbaca: ${summary.missingLabels.join(', ')} — silakan lengkapi manual.`
          : ' Seluruh kolom utama berhasil terbaca.'
      setStatusMessage(
        `Auto-isi dari PDF "${file.name}" selesai (${summary.filledLabels.length}/${summary.totalKeyFields} kolom utama terbaca).${missingNote}`
      )
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setModalError(formatPdfParseError(err))
    } finally {
      if (seq === actionSeqRef.current) {
        setLoadingLabel('')
        setUploadProgress(null)
      }
      e.target.value = ''
    }
  }

  const setPlaceholderValue = (key: string, value: string) => {
    setDraftPlaceholders((prev) => ({
      ...prev,
      [key]: value,
    }))
  }

  return (
    <section
      id="pegawai"
      className={active ? 'on' : undefined}
    >
      {active && loadingLabel && (
        <div className="floating-busy-pill" role="status" aria-live="polite">
          <span className="floating-busy-dot" aria-hidden="true" />
          <span>{loadingLabel}</span>
        </div>
      )}

      {errorMessage && <AlertBanner tone="err">{errorMessage}</AlertBanner>}

      {statusMessage && <AlertBanner tone="ok">{statusMessage}</AlertBanner>}

      <div className="row">
        <div style={{ flex: 1, minWidth: 220 }}>
          <input
            type="search"
            aria-label="Cari pegawai atau tenaga ahli"
            placeholder="Cari nama, NIP, atau jabatan..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCurrentPage(1)
            }}
          />
        </div>
        <select
          aria-label="Filter status pegawai"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as Filter)
            setCurrentPage(1)
          }}
          style={{ width: 'auto', minWidth: 155 }}
        >
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              Status: {f} ({filterCounts[f]})
            </option>
          ))}
        </select>
        <div className="row" style={{ gap: 6 }}>
          <input
            ref={docxFileInputRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={handleImportDocxData}
          />
          <input
            ref={pdfToolbarInputRef}
            type="file"
            accept=".pdf,application/pdf"
            style={{ display: 'none' }}
            onChange={handleImportPdfToList}
          />

          <button
            type="button"
            className={`btn icon ${showKsoPanel ? 'on' : 'o'}`}
            style={{ position: 'relative' }}
            onClick={() => setShowKsoPanel((v) => !v)}
            data-tip={showKsoPanel ? 'Tutup Panel KSO' : 'Peminjaman KSO'}
            title="Kelola peminjaman tenaga ahli antar perusahaan (NKP ↔ PHL)"
            aria-label={showKsoPanel ? 'Tutup Panel KSO' : 'Peminjaman KSO'}
          >
            <IconSwap size={16} />
            {pendingKsoCount > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: -4,
                  right: -4,
                  minWidth: 16,
                  height: 16,
                  padding: '0 4px',
                  borderRadius: 999,
                  background: 'var(--warn)',
                  color: '#FFFFFF',
                  fontSize: 10.5,
                  fontWeight: 700,
                  lineHeight: '16px',
                  textAlign: 'center',
                }}
              >
                {pendingKsoCount}
              </span>
            )}
          </button>

          {canCrud && (
            <div className="header-dropdown">
              <button
                type="button"
                data-floating-menu-trigger="1"
                className={`btn icon o${showImportMenu ? ' on' : ''}`}
                aria-haspopup="menu"
                aria-expanded={showImportMenu}
                disabled={isBusy}
                onClick={(ev) => {
                  if (showImportMenu) {
                    setShowImportMenu(false)
                    setImportMenuPos(null)
                    return
                  }
                  setShowImportMenu(true)
                  setImportMenuPos(
                    computeFloatingMenuPosition(ev.currentTarget, {
                      menuWidth: 250,
                      estimatedHeight: 110,
                    })
                  )
                }}
                data-tip="Impor Word / PDF"
                title="Impor data pegawai / tenaga ahli dari berkas Word atau PDF"
                aria-label="Impor data pegawai dari Word atau PDF"
              >
                <IconUpload size={16} />
              </button>
              <FloatingMenu
                open={showImportMenu}
                pos={importMenuPos}
                onClose={() => {
                  setShowImportMenu(false)
                  setImportMenuPos(null)
                }}
                minWidth={250}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  disabled={isBusy}
                  onClick={() => {
                    setShowImportMenu(false)
                    setImportMenuPos(null)
                    docxFileInputRef.current?.click()
                  }}
                >
                  <IconFileDoc size={15} />
                  <span>Baca Dokumen Word</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  disabled={isBusy}
                  onClick={() => {
                    setShowImportMenu(false)
                    setImportMenuPos(null)
                    pdfToolbarInputRef.current?.click()
                  }}
                >
                  <IconUpload size={15} />
                  <span>Auto-Isi dari PDF (KTP/SKK/Ijazah)</span>
                </button>
              </FloatingMenu>
            </div>
          )}

          {canCrud && (
            <button
              type="button"
              className="btn icon"
              onClick={openCreateDialog}
              disabled={isBusy}
              data-tip="Tambah Pegawai"
              title="Tambah Pegawai / Tenaga Ahli"
              aria-label="Tambah Pegawai / Tenaga Ahli"
            >
              <IconPlus size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="card scroll">
        <table>
          <thead>
            <tr>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nama' ? ' active' : ''}`}
                  onClick={() => toggleSort('nama')}
                  title="Urutkan berdasarkan Nama"
                >
                  <span>Nama</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nama')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nip' ? ' active' : ''}`}
                  onClick={() => toggleSort('nip')}
                  title="Urutkan berdasarkan NIP"
                >
                  <span>NIP</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nip')}
                  </span>
                </button>
              </th>
              <th>Jabatan</th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'status' ? ' active' : ''}`}
                  onClick={() => toggleSort('status')}
                  title="Urutkan berdasarkan Status"
                >
                  <span>Status</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('status')}
                  </span>
                </button>
              </th>
              <th style={{ textAlign: 'right' }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {pagedList.length === 0 && (
              <EmptyTableRow
                colSpan={5}
                loading={fetchingEmployees}
                loadingText="Memuat daftar pegawai..."
                emptyText="Tidak ada data pegawai / tenaga ahli yang cocok."
              />
            )}
            {pagedList.map((e) => {
              const waNum = normalizeWhatsappForUrl(getEmployeeWhatsapp(e))
              const allowed = getAllowedWhatsappRoles(e)
              const userRole = String(session?.role || 'user').toLowerCase()
              const canSeeWa = Boolean(waNum) && (isDevUser || allowed.includes(userRole))
              const menuOpen = openRowMenuId === e.id
              const extraActionCount = 1 + (isDevUser ? 1 : 0) + (canCrud ? 2 : 0)
              const useCollapse = (canSeeWa ? 1 : 0) + extraActionCount > 2

              return (
                <tr key={e.id}>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div>
                        <span className="av">{initials(e.nama)}</span>
                        {e.nama}
                      </div>
                      <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
                        <span className="emp-chip">
                          {e.homeCompanyId ? e.homeCompanyId.toUpperCase() : 'Independen'}
                        </span>
                        {e.poolScope === 'private' && (
                          <span className="emp-chip subtle">Privat</span>
                        )}
                        {e.activeLoan && (
                          <span
                            title={
                              e.activeLoan.approvalMode === 'direct' && e.activeLoan.directNote
                                ? `Akses Langsung: ${e.activeLoan.directNote}`
                                : `Proyek KSO: ${e.activeLoan.projectName}`
                            }
                            style={{
                              fontSize: 10.5,
                              fontWeight: 600,
                              padding: '1.5px 6.5px',
                              borderRadius: 4,
                              background: 'var(--acs)',
                              border: '1px solid color-mix(in srgb, var(--ac) 45%, transparent)',
                              color: 'var(--ac)',
                            }}
                          >
                            Pinjaman KSO · dari {e.activeLoan.ownerCode}
                            {e.activeLoan.approvalMode === 'direct' ? ' (Langsung)' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>{e.nip}</td>
                  <td>{e.jabatan}</td>
                  <td>
                    <Badge status={e.status} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                      {canSeeWa && (
                        <a
                          href={`https://wa.me/${waNum}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn o icon"
                          style={{ color: '#25D366', borderColor: 'rgba(37,211,102,0.45)' }}
                          data-tip="Chat WhatsApp"
                          title={`Hubungi ${e.nama} via WhatsApp`}
                          aria-label={`Hubungi ${e.nama} via WhatsApp`}
                        >
                          <IconWhatsapp />
                        </a>
                      )}
                      {!useCollapse ? (
                        <button
                          type="button"
                          className="btn o icon accent"
                          data-tip="Unduh .docx"
                          title={`Unduh rekap data master (.docx) — ${e.nama}`}
                          aria-label={`Unduh rekap data master (.docx) ${e.nama}`}
                          onClick={() => handleDownloadSingleDocx(e)}
                          disabled={isBusy}
                        >
                          {exportingId === e.id ? '…' : <IconDownload />}
                        </button>
                      ) : (
                        <div className="header-dropdown">
                          <button
                            type="button"
                            data-floating-menu-trigger="1"
                            className={`btn o icon${menuOpen ? ' on' : ''}`}
                            data-tip="Menu Aksi"
                            title="Aksi lainnya"
                            aria-label={`Aksi lainnya untuk ${e.nama}`}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            onClick={(ev) => {
                              if (menuOpen) {
                                setOpenRowMenuId(null)
                                setOpenRowMenuPos(null)
                                return
                              }
                              setOpenRowMenuId(e.id)
                              setOpenRowMenuPos(
                                computeFloatingMenuPosition(ev.currentTarget, {
                                  menuWidth: 196,
                                  estimatedHeight: 190,
                                })
                              )
                            }}
                            disabled={isBusy}
                          >
                            ⋮
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {(() => {
        const activeEmp =
          openRowMenuId === null
            ? null
            : pagedList.find((item) => item.id === openRowMenuId) ?? null
        const activeWaNum = activeEmp ? normalizeWhatsappForUrl(getEmployeeWhatsapp(activeEmp)) : ''
        const closeFloatingMenu = () => {
          setOpenRowMenuId(null)
          setOpenRowMenuPos(null)
        }
        return (
          <FloatingMenu
            open={Boolean(activeEmp)}
            pos={openRowMenuPos}
            onClose={closeFloatingMenu}
            minWidth={196}
          >
            {activeEmp && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeFloatingMenu()
                    handleDownloadSingleDocx(activeEmp)
                  }}
                >
                  <IconDownload />
                  <span>Unduh Rekap (.docx)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    empDataPdfTargetRef.current = activeEmp
                    closeFloatingMenu()
                    empDataPdfInputRef.current?.click()
                  }}
                >
                  <IconUpload size={15} />
                  <span>Unggah Data Diri (PDF)</span>
                </button>
                {isDevUser && (
                  <button
                    type="button"
                    role="menuitem"
                    className="header-dropdown-item"
                    onClick={() => {
                      closeFloatingMenu()
                      openWaModal(activeEmp)
                    }}
                  >
                    <IconWhatsapp />
                    <span>{activeWaNum ? 'Ubah Kontak WA' : 'Tambah Kontak WA'}</span>
                  </button>
                )}
                {canCrud && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        closeFloatingMenu()
                        openEditDialog(activeEmp)
                      }}
                    >
                      <IconEdit />
                      <span>Edit Data</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      style={{ color: 'var(--err)' }}
                      onClick={() => {
                        closeFloatingMenu()
                        remove(activeEmp)
                      }}
                    >
                      <IconTrash />
                      <span>Hapus Permanen</span>
                    </button>
                  </>
                )}
              </>
            )}
          </FloatingMenu>
        )
      })()}

      <PaginationBar
        currentPage={safePage}
        totalPages={totalPages}
        totalFiltered={filteredList.length}
        totalAll={records.length}
        pageStartIndex={pageStartIndex}
        pageSize={EMPLOYEE_PAGE_SIZE}
        itemLabel="pegawai / tenaga ahli"
        extraMeta={
          <>
            {' '}
            · Perusahaan aktif: <b>{activeCompanyCode}</b>
          </>
        }
        onPageChange={setCurrentPage}
      />

      {/* Tahap 3: Panel Peminjaman Tenaga Ahli KSO */}
      <KsoLoansPanel
        open={showKsoPanel}
        activeCompanyCode={activeCompanyCode}
        canCrud={canCrud}
        isDevUser={isDevUser}
        memberships={memberships}
        currentUsername={session?.username}
        borrowableEmployees={borrowableEmployees}
        loans={ksoLoans}
        ksoEmployeeId={ksoEmployeeId}
        ksoProjectName={ksoProjectName}
        ksoStartDate={ksoStartDate}
        ksoEndDate={ksoEndDate}
        effectiveApprovalMode={effectiveKsoApprovalMode}
        ksoDirectNote={ksoDirectNote}
        canUseDirectKso={canUseDirectKso}
        ksoBusy={ksoBusy}
        ksoBusyLoanId={ksoBusyLoanId}
        onChangeEmployeeId={(id) => {
          setKsoEmployeeId(id)
          setKsoApprovalMode('request')
        }}
        onChangeProjectName={setKsoProjectName}
        onChangeStartDate={setKsoStartDate}
        onChangeEndDate={setKsoEndDate}
        onChangeApprovalMode={setKsoApprovalMode}
        onChangeDirectNote={setKsoDirectNote}
        onSubmit={handleSubmitKsoLoan}
        onResolveLoan={handleResolveKsoLoan}
      />

      {canCrud && (
        <EmployeeFormDialog
          dialogRef={dialog}
          pdfInputRef={pdfModalInputRef}
          editingId={editingId}
          isBusy={isBusy}
          modalError={modalError}
          pdfSummary={pdfSummary}
          draftHomeCompanyId={draftHomeCompanyId}
          draftPoolScope={draftPoolScope}
          draftPlaceholders={draftPlaceholders}
          groupedFields={groupedFields}
          onCancelDialog={() => {
            setEditingId(null)
            setModalError('')
            setDraftPlaceholders(createEmptyPlaceholderMap())
          }}
          onCloseDialog={closeDialog}
          onSubmit={submit}
          onAutoFillPdf={handleAutoFillModalFromPdf}
          onRandomCode={() =>
            setPlaceholderValue('kode_unik', generateUniqueEmployeeCode(existingCodes))
          }
          onChangeHomeCompany={(val) => {
            setDraftHomeCompanyId(val)
            const nextCompanyName = getCompanyFullName(val)
            setDraftPlaceholders((prev) => {
              const cur = normalizeCleanText(prev.nama_perusahaan)
              const isDefaultCompany =
                !cur || cur === getCompanyFullName('nkp') || cur === getCompanyFullName('phl')
              if (!isDefaultCompany) return prev
              return { ...prev, nama_perusahaan: nextCompanyName }
            })
          }}
          onChangePoolScope={setDraftPoolScope}
          onChangePlaceholder={(key, val) => {
            if (key === 'pendidikan_no_ijazah_1') {
              setDraftPlaceholders((prev) => ({ ...prev, pendidikan_no_ijazah_1: val, no_ijazah_1: val }))
              return
            }
            setPlaceholderValue(key, val)
          }}
        />
      )}

      <WhatsappContactModal
        employee={waModalEmp}
        draft={waDraft}
        allowAdmin={waAllowAdmin}
        allowUser={waAllowUser}
        busy={waBusy}
        error={waError}
        hasExistingNumber={Boolean(waModalEmp && getEmployeeWhatsapp(waModalEmp))}
        onChangeDraft={setWaDraft}
        onChangeAllowAdmin={setWaAllowAdmin}
        onChangeAllowUser={setWaAllowUser}
        onSave={() => void saveWaContact(false)}
        onDelete={() => void saveWaContact(true)}
        onClose={() => {
          setWaModalEmp(null)
          setWaError('')
        }}
      />
      <input
        ref={empDataPdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        style={{ display: 'none' }}
        onChange={async (ev) => {
          const file = ev.target.files?.[0]
          ev.target.value = ''
          const targetEmp = empDataPdfTargetRef.current
          if (!file || !targetEmp) return
          const startedAtMs = Date.now()
          setLoadingLabel(`Mengunggah Data PDF ${targetEmp.nama}…`)
          setUploadProgress({
            title: 'Mengunggah Data Diri Pegawai (PDF)',
            currentIndex: 1,
            totalFiles: 1,
            currentFileName: file.name,
            stageLabel: `Menyimpan ${formatDataDiriFileName(targetEmp.nama)} ke server…`,
            uploadedCount: 0,
            autoTemplatizedCount: 0,
            convertedDocCount: 0,
            startedAtMs,
          })
          setErrorMessage('')
          try {
            const uploaded = await uploadEmployeeDocPdf({
              employeeId: String(targetEmp.id),
              fileName: formatDataDiriFileName(targetEmp.nama),
              file,
              authToken: sessionToken,
              apiBaseUrl,
            })
            setStatusMessage(
              `Dokumen "${uploaded.fileName}" berhasil disimpan & siap dipakai di Bundle Final.`
            )
          } catch (err) {
            setErrorMessage(
              err instanceof Error ? err.message : 'Gagal mengunggah Data Diri (PDF) pegawai.'
            )
          } finally {
            setLoadingLabel('')
            setUploadProgress(null)
          }
        }}
      />
      <UploadProgressModal progress={uploadProgress} />
      <ConfirmDialog
        state={confirmState}
        busy={isBusy || ksoBusy || Boolean(ksoBusyLoanId)}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}