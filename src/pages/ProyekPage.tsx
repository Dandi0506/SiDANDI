// Halaman Data Proyek: CRUD (admin & dev), cari, filter status, sinkronisasi PostgreSQL,
// dan tombol "Generate Dokumen".
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Project, ProjectStatus } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { Badge } from '../components/Badge'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { FloatingMenu } from '../components/FloatingMenu'
import { computeFloatingMenuPosition, type FloatingMenuPos } from '../components/floatingMenuPosition'
import { IconEdit, IconFileDoc, IconPlus, IconTrash } from '../components/ActionIcons'
import { ProjectAssignmentsPanel } from '../components/ProjectAssignmentsPanel'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'

type ProyekTab = 'proyek' | 'penugasan'
type Filter = 'Semua' | ProjectStatus
type SortKey = 'kode' | 'nama' | 'pic' | 'progres' | 'status'
type SortDir = 'asc' | 'desc'
type NewProject = Omit<Project, 'id'>

const PROJECT_PAGE_SIZE = 10
const DEFAULT_FIELD_TIMEZONE = 'Asia/Jakarta'
const DEFAULT_GEOFENCE_RADIUS_M = 250
const TIMEZONE_PRESETS = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'] as const
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

interface ProjectFormDraft {
  kode: string
  nama: string
  pic: string
  periode: string
  progres: string
  status: ProjectStatus
  timezone: string
  siteLat: string
  siteLng: string
  geofenceRadiusM: string
  startDate: string
  endDate: string
}

function isValidIanaTimezone(tz: string): boolean {
  const value = cleanText(tz)
  if (!value) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value })
    return true
  } catch {
    return false
  }
}

function normalizeOptionalNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

function normalizeOptionalDateYmd(raw: unknown): string | null {
  const val = cleanText(raw)
  if (!val) return null
  return YMD_RE.test(val) ? val : null
}

const FILTERS: Filter[] = ['Semua', 'Berjalan', 'Selesai', 'Tertunda']
const STATUSES: ProjectStatus[] = ['Berjalan', 'Selesai', 'Tertunda']
const STORAGE_PROJECTS_KEY = 'sidandi_projects_v1'

function cleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

function clampProgres(raw: unknown): number {
  const num = Number(raw)
  if (!Number.isFinite(num)) return 0
  return Math.min(100, Math.max(0, Math.round(num)))
}

function normalizeStatus(raw: unknown): ProjectStatus {
  const val = cleanText(raw)
  if (val === 'Selesai' || val === 'Tertunda') return val
  return 'Berjalan'
}

function generateProjectCode(existingCodes: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const code = `PRJ-${Math.floor(100 + Math.random() * 900)}`
    if (!existingCodes.has(code)) return code
  }
  return `PRJ-${Date.now().toString().slice(-4)}`
}

function normalizeProject(raw: unknown, idx: number): Project | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kode = cleanText(r.kode ?? r.kode_proyek ?? `PRJ-${100 + idx}`) || `PRJ-${100 + idx}`
  const nama = cleanText(r.nama ?? r.nama_proyek ?? '')
  const rawId = Number(r.id)
  const id = Number.isFinite(rawId) && rawId > 0 ? rawId : idx + 1
  if (!nama) return null

  const rawRadius = Number(r.geofenceRadiusM ?? r.geofence_radius_m)
  const geofenceRadiusM =
    Number.isInteger(rawRadius) && rawRadius >= 25 && rawRadius <= 10000
      ? rawRadius
      : DEFAULT_GEOFENCE_RADIUS_M

  return {
    id,
    companyId: cleanText(r.companyId ?? r.company_id ?? '') || undefined,
    kode,
    nama,
    pic: cleanText(r.pic ?? '') || '-',
    periode: cleanText(r.periode ?? '') || '-',
    progres: clampProgres(r.progres),
    status: normalizeStatus(r.status),
    timezone: cleanText(r.timezone ?? '') || DEFAULT_FIELD_TIMEZONE,
    siteLat: normalizeOptionalNumber(r.siteLat ?? r.site_lat),
    siteLng: normalizeOptionalNumber(r.siteLng ?? r.site_lng),
    geofenceRadiusM,
    startDate: normalizeOptionalDateYmd(r.startDate ?? r.start_date),
    endDate: normalizeOptionalDateYmd(r.endDate ?? r.end_date),
  }
}

function getScopedProjectsKey(companyId = getStoredCompanyId()): string {
  return `${STORAGE_PROJECTS_KEY}_${companyId}`
}

function readStoredProjects(companyId = getStoredCompanyId()): Project[] | null {
  clearStoredProjects(companyId)
  return null
}

function writeStoredProjects(_items: Project[], companyId = getStoredCompanyId()): void {
  clearStoredProjects(companyId)
}

function clearStoredProjects(companyId = getStoredCompanyId()): void {
  try {
    localStorage.removeItem(getScopedProjectsKey(companyId))
    if (companyId === 'nkp') {
      localStorage.removeItem(STORAGE_PROJECTS_KEY)
    }
  } catch {
    // Abaikan jika penyimpanan lokal tidak tersedia
  }
}

function createEmptyDraft(kode = ''): ProjectFormDraft {
  return {
    kode,
    nama: '',
    pic: '',
    periode: '',
    progres: '0',
    status: 'Berjalan',
    timezone: DEFAULT_FIELD_TIMEZONE,
    siteLat: '',
    siteLng: '',
    geofenceRadiusM: String(DEFAULT_GEOFENCE_RADIUS_M),
    startDate: '',
    endDate: '',
  }
}

interface Props {
  active: boolean
  projects: Project[]
  session?: AuthSession | null
  isSystemDev?: boolean
  onGenerate: (index: number) => void
  onAdd?: (p: NewProject) => void
  onUpdate?: (p: Project) => void
  onDelete?: (id: number) => void
}

export default function ProyekPage({
  active,
  projects,
  session,
  isSystemDev = false,
  onGenerate,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const canCrud = session?.role === 'admin' || session?.role === 'dev'
  const apiBaseUrl = resolvePreviewServerBase()

  const [records, setRecords] = useState<Project[]>(() => {
    const stored = readStoredProjects()
    if (stored && stored.length > 0) return stored
    return projects
      .map((p, idx) => normalizeProject(p, idx))
      .filter((p): p is Project => p !== null)
  })

  const [activeTab, setActiveTab] = useState<ProyekTab>('proyek')
  const [selectedAssignmentProjectId, setSelectedAssignmentProjectId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('Semua')
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [openRowMenuId, setOpenRowMenuId] = useState<number | null>(null)
  const [openRowMenuPos, setOpenRowMenuPos] = useState<FloatingMenuPos | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const activeCompanyCode = getStoredCompanyId().toUpperCase()
  const [draft, setDraft] = useState<ProjectFormDraft>(() => createEmptyDraft())
  const [loadingLabel, setLoadingLabel] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  const dialog = useRef<HTMLDialogElement>(null)
  const actionSeqRef = useRef(0)

  function buildHeaders(withJson = false): Record<string, string> {
    return {
      ...(withJson ? { 'Content-Type': 'application/json' } : {}),
      ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
    }
  }

  async function fetchProjectsFromDb(): Promise<Project[] | null> {
    if (!apiBaseUrl || !session?.token) return null
    const res = await fetch(`${apiBaseUrl}/api/projects`, {
      headers: buildHeaders(false),
    })
    if (!res.ok) {
      throw new Error(`Gagal memuat data proyek (HTTP ${res.status})`)
    }
    const data = await res.json()
    const rawList = Array.isArray(data?.projects) ? data.projects : []
    return rawList
      .map((item: unknown, idx: number) => normalizeProject(item, idx))
      .filter((item: Project | null): item is Project => item !== null)
  }

  useEffect(() => {
    if (!active) return
    let cancelled = false

    async function syncProjects() {
      if (!apiBaseUrl || !session?.token) return
      setLoadingLabel('Memuat data proyek...')
      try {
        let list = await fetchProjectsFromDb()
        if (!list) return

        const activeCid = getStoredCompanyId()
        if (list.length === 0 && activeCid === 'nkp') {
          const legacyLocal = readStoredProjects('nkp')
          if (legacyLocal && legacyLocal.length > 0) {
            const importRes = await fetch(`${apiBaseUrl}/api/projects/bulk-import`, {
              method: 'POST',
              headers: buildHeaders(true),
              body: JSON.stringify({ projects: legacyLocal }),
            })
            if (importRes.ok) {
              const refreshed = await fetchProjectsFromDb()
              if (refreshed) {
                list = refreshed
                clearStoredProjects('nkp')
                if (!cancelled) {
                  setStatusMessage(
                    `Sinkronisasi ${refreshed.length} data proyek selesai.`
                  )
                }
              }
            }
          }
        }

        if (!cancelled) {
          setRecords(list)
          writeStoredProjects(list, activeCid)
        }
      } catch (err) {
        if (!cancelled) {
          const fallback = readStoredProjects()
          if (fallback) setRecords(fallback)
          const msg = err instanceof Error ? err.message : 'Gagal terhubung ke database proyek'
          setErrorMessage(`${msg} — memakai cache lokal sementara.`)
        }
      } finally {
        if (!cancelled) setLoadingLabel('')
      }
    }

    void syncProjects()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, apiBaseUrl, session?.token])

  const existingCodes = useMemo(() => {
    const set = new Set<string>()
    for (const r of records) {
      if (r.kode) set.add(r.kode)
    }
    return set
  }, [records])

  const filterCounts = useMemo(() => {
    const counts: Record<Filter, number> = {
      Semua: records.length,
      Berjalan: 0,
      Selesai: 0,
      Tertunda: 0,
    }
    for (const r of records) {
      if (r.status === 'Berjalan' || r.status === 'Selesai' || r.status === 'Tertunda') {
        counts[r.status] += 1
      }
    }
    return counts
  }, [records])

  const filteredList = useMemo(() => {
    const q = cleanText(query).toLowerCase()
    const matched = records.filter((p) => {
      const matchStatus = filter === 'Semua' || p.status === filter
      const searchable = `${p.kode} ${p.nama} ${p.pic} ${p.periode} ${p.status}`.toLowerCase()
      return matchStatus && searchable.includes(q)
    })
    if (!sortKey) return matched
    const mul = sortDir === 'asc' ? 1 : -1
    return [...matched].sort((a, b) => {
      if (sortKey === 'progres') {
        return ((a.progres || 0) - (b.progres || 0)) * mul
      }
      const valA =
        sortKey === 'kode'
          ? a.kode || ''
          : sortKey === 'nama'
            ? a.nama || ''
            : sortKey === 'pic'
              ? a.pic || ''
              : a.status || ''
      const valB =
        sortKey === 'kode'
          ? b.kode || ''
          : sortKey === 'nama'
            ? b.nama || ''
            : sortKey === 'pic'
              ? b.pic || ''
              : b.status || ''
      return valA.localeCompare(valB, 'id', { numeric: true, sensitivity: 'base' }) * mul
    })
  }, [records, filter, query, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(filteredList.length / PROJECT_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const pageStartIndex = (safePage - 1) * PROJECT_PAGE_SIZE
  const pagedList = useMemo(
    () => filteredList.slice(pageStartIndex, pageStartIndex + PROJECT_PAGE_SIZE),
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

  const openCreateDialog = () => {
    if (!canCrud || loadingLabel) return
    setErrorMessage('')
    setEditingId(null)
    setDraft(createEmptyDraft(generateProjectCode(existingCodes)))
    dialog.current?.showModal()
  }

  const openEditDialog = (proj: Project, fallbackId = 0) => {
    if (!canCrud || loadingLabel) return
    const targetId = proj.id ?? fallbackId
    setErrorMessage('')
    setEditingId(targetId)
    setDraft({
      kode: proj.kode,
      nama: proj.nama,
      pic: proj.pic,
      periode: proj.periode,
      progres: String(proj.progres),
      status: proj.status,
      timezone: proj.timezone || DEFAULT_FIELD_TIMEZONE,
      siteLat: proj.siteLat !== null && proj.siteLat !== undefined ? String(proj.siteLat) : '',
      siteLng: proj.siteLng !== null && proj.siteLng !== undefined ? String(proj.siteLng) : '',
      geofenceRadiusM: String(proj.geofenceRadiusM ?? DEFAULT_GEOFENCE_RADIUS_M),
      startDate: proj.startDate || '',
      endDate: proj.endDate || '',
    })
    dialog.current?.showModal()
  }

  const closeDialog = () => {
    if (loadingLabel) return
    setEditingId(null)
    setDraft(createEmptyDraft())
    dialog.current?.close()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud || loadingLabel) return

    const nama = cleanText(draft.nama)
    if (!nama) {
      setErrorMessage('Nama proyek wajib diisi.')
      return
    }

    const timezone = cleanText(draft.timezone) || DEFAULT_FIELD_TIMEZONE
    if (!isValidIanaTimezone(timezone)) {
      setErrorMessage('Timezone proyek tidak valid. Gunakan nama zona IANA, misalnya Asia/Jakarta.')
      return
    }

    const rawLat = cleanText(draft.siteLat)
    const rawLng = cleanText(draft.siteLng)
    if ((rawLat && !rawLng) || (!rawLat && rawLng)) {
      setErrorMessage('Latitude dan Longitude lokasi proyek harus diisi berpasangan atau dikosongkan keduanya.')
      return
    }

    let siteLat: number | null = null
    let siteLng: number | null = null
    if (rawLat && rawLng) {
      const parsedLat = Number(rawLat)
      const parsedLng = Number(rawLng)
      if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
        setErrorMessage('Latitude lokasi harus berupa angka antara -90 dan 90.')
        return
      }
      if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
        setErrorMessage('Longitude lokasi harus berupa angka antara -180 dan 180.')
        return
      }
      siteLat = parsedLat
      siteLng = parsedLng
    }

    const rawRadius = cleanText(draft.geofenceRadiusM)
    const geofenceRadiusM = rawRadius === '' ? DEFAULT_GEOFENCE_RADIUS_M : Number(rawRadius)
    if (!Number.isInteger(geofenceRadiusM) || geofenceRadiusM < 25 || geofenceRadiusM > 10000) {
      setErrorMessage('Radius geofence harus berupa bilangan bulat antara 25 hingga 10000 meter.')
      return
    }

    const startDate = cleanText(draft.startDate) || null
    const endDate = cleanText(draft.endDate) || null
    if (startDate && !YMD_RE.test(startDate)) {
      setErrorMessage('Format tanggal mulai proyek tidak valid (YYYY-MM-DD).')
      return
    }
    if (endDate && !YMD_RE.test(endDate)) {
      setErrorMessage('Format tanggal selesai proyek tidak valid (YYYY-MM-DD).')
      return
    }
    if (startDate && endDate && endDate < startDate) {
      setErrorMessage('Tanggal selesai proyek tidak boleh lebih awal dari tanggal mulai.')
      return
    }

    const seq = ++actionSeqRef.current
    setErrorMessage('')

    const kode = cleanText(draft.kode) || generateProjectCode(existingCodes)
    const pic = cleanText(draft.pic) || '-'
    const periode = cleanText(draft.periode) || '-'
    const progres = clampProgres(draft.progres)
    const status = normalizeStatus(draft.status)
    const fieldConfig = {
      timezone,
      siteLat,
      siteLng,
      geofenceRadiusM,
      startDate,
      endDate,
    }

    if (editingId !== null) {
      const updatedDraft: Project = {
        id: editingId,
        kode,
        nama,
        pic,
        periode,
        progres,
        status,
        ...fieldConfig,
      }
      try {
        setLoadingLabel('Menyimpan perubahan proyek...')
        let saved = updatedDraft
        if (apiBaseUrl && session?.token) {
          const res = await fetch(`${apiBaseUrl}/api/projects/${editingId}`, {
            method: 'PUT',
            headers: buildHeaders(true),
            body: JSON.stringify(updatedDraft),
          })
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}))
            throw new Error(errBody?.error || `Gagal memperbarui proyek (HTTP ${res.status})`)
          }
          const data = await res.json()
          saved = normalizeProject(data?.project, 0) ?? updatedDraft
        }
        if (seq !== actionSeqRef.current) return

        setRecords((prev) => {
          const next = prev.map((item, idx) => ((item.id ?? idx + 1) === editingId ? saved : item))
          writeStoredProjects(next)
          return next
        })
        onUpdate?.(saved)
        setStatusMessage(`Proyek "${saved.nama}" (${saved.kode}) berhasil diperbarui.`)
        setEditingId(null)
        setDraft(createEmptyDraft())
        dialog.current?.close()
      } catch (err) {
        if (seq !== actionSeqRef.current) return
        setErrorMessage(err instanceof Error ? err.message : 'Gagal menyimpan perubahan proyek')
      } finally {
        if (seq === actionSeqRef.current) setLoadingLabel('')
      }
      return
    }

    const tempId = records.reduce((max, item, idx) => Math.max(max, item.id ?? idx + 1), 100) + 1
    const createdDraft: Project = {
      id: tempId,
      kode,
      nama,
      pic,
      periode,
      progres,
      status,
      ...fieldConfig,
    }

    try {
      setLoadingLabel('Menyimpan data proyek...')
      let created = createdDraft
      if (apiBaseUrl && session?.token) {
        const res = await fetch(`${apiBaseUrl}/api/projects`, {
          method: 'POST',
          headers: buildHeaders(true),
          body: JSON.stringify({ kode, nama, pic, periode, progres, status, ...fieldConfig }),
        })
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || `Gagal menyimpan proyek baru (HTTP ${res.status})`)
        }
        const data = await res.json()
        created = normalizeProject(data?.project, 0) ?? createdDraft
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = [...prev, created]
        writeStoredProjects(next)
        return next
      })
      onAdd?.({
        kode: created.kode,
        nama: created.nama,
        pic: created.pic,
        periode: created.periode,
        progres: created.progres,
        status: created.status,
        timezone: created.timezone,
        siteLat: created.siteLat,
        siteLng: created.siteLng,
        geofenceRadiusM: created.geofenceRadiusM,
        startDate: created.startDate,
        endDate: created.endDate,
      })
      setStatusMessage(`Proyek baru "${created.nama}" (${created.kode}) berhasil ditambahkan.`)
      setEditingId(null)
      setDraft(createEmptyDraft())
      dialog.current?.close()
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menambahkan proyek')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const executeRemove = async (proj: Project, targetId: number) => {
    const seq = ++actionSeqRef.current
    setErrorMessage('')
    try {
      setLoadingLabel('Menghapus proyek...')
      if (apiBaseUrl && session?.token && targetId > 0) {
        const res = await fetch(`${apiBaseUrl}/api/projects/${targetId}`, {
          method: 'DELETE',
          headers: buildHeaders(false),
        })
        if (!res.ok && res.status !== 404) {
          const errBody = await res.json().catch(() => ({}))
          throw new Error(errBody?.error || `Gagal menghapus proyek (HTTP ${res.status})`)
        }
      }
      if (seq !== actionSeqRef.current) return

      setRecords((prev) => {
        const next = prev.filter((item, idx) => (item.id ?? idx + 1) !== targetId)
        writeStoredProjects(next)
        return next
      })
      onDelete?.(targetId)
      setStatusMessage(`Proyek "${proj.nama}" (${proj.kode}) telah dihapus.`)
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus proyek')
    } finally {
      if (seq === actionSeqRef.current) setLoadingLabel('')
    }
  }

  const remove = (proj: Project, fallbackId = 0) => {
    if (!canCrud || loadingLabel) return
    const targetId = proj.id ?? fallbackId
    setConfirmState({
      title: 'Hapus Permanen Proyek?',
      description: 'Data proyek yang dihapus tidak dapat dikembalikan.',
      detail: `Kode: ${proj.kode} · Nama: ${proj.nama} · PIC: ${proj.pic}`,
      confirmLabel: 'Hapus Proyek',
      tone: 'danger',
      onConfirm: () => executeRemove(proj, targetId),
    })
  }

  return (
    <section id="proyek" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Data Proyek</h1>
          <div className="sub">
            Pantau daftar proyek, konfigurasi lapangan, penugasan personil, dan dokumen terkait.
            {!canCrud && ' (Mode baca saja)'}
          </div>
        </div>
        {canCrud && activeTab === 'proyek' && (
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn icon"
              onClick={openCreateDialog}
              disabled={Boolean(loadingLabel)}
              title="Tambah Proyek"
              aria-label="Tambah Proyek"
            >
              <IconPlus />
            </button>
          </div>
        )}
      </div>

      <div className="row" role="tablist" aria-label="Sub-panel Proyek" style={{ gap: 8 }}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'proyek'}
          className={`btn ${activeTab === 'proyek' ? 'on' : 'o'}`}
          onClick={() => setActiveTab('proyek')}
        >
          Daftar Proyek ({records.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'penugasan'}
          className={`btn ${activeTab === 'penugasan' ? 'on' : 'o'}`}
          onClick={() => {
            setSelectedAssignmentProjectId(null)
            setActiveTab('penugasan')
          }}
        >
          Penugasan Lapangan
        </button>
      </div>

      {activeTab === 'penugasan' ? (
        <ProjectAssignmentsPanel
          key={selectedAssignmentProjectId ?? 'all'}
          active={active && activeTab === 'penugasan'}
          canCrud={canCrud}
          isSystemDev={isSystemDev}
          projects={records}
          initialProjectId={selectedAssignmentProjectId}
        />
      ) : (
        <>

      {active && loadingLabel && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: '8px 12px',
            borderRadius: 0,
            background: 'var(--acs)',
            border: 'none', borderLeft: '3px solid var(--ac)',
            fontSize: 12.5,
            fontWeight: 500,
          }}
        >
          {loadingLabel}
        </div>
      )}

      {errorMessage && (
        <div className="alert err" role="alert">
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="alert ok" role="status">
          {statusMessage}
        </div>
      )}

      <div className="row">
        <div style={{ flex: 1, minWidth: 220 }}>
          <input
            type="search"
            aria-label="Cari proyek"
            placeholder="Cari kode, nama proyek, PIC, atau periode..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCurrentPage(1)
            }}
          />
        </div>
        <div className="row">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className={`btn ${f === filter ? 'on' : 'o'}`}
              onClick={() => {
                setFilter(f)
                setCurrentPage(1)
              }}
            >
              {f} ({filterCounts[f]})
            </button>
          ))}
        </div>
      </div>

      <div className="card scroll">
        <table>
          <thead>
            <tr>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'kode' ? ' active' : ''}`}
                  onClick={() => toggleSort('kode')}
                  title="Urutkan berdasarkan Kode Proyek"
                >
                  <span>Kode</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('kode')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'nama' ? ' active' : ''}`}
                  onClick={() => toggleSort('nama')}
                  title="Urutkan berdasarkan Nama Proyek"
                >
                  <span>Nama Proyek</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('nama')}
                  </span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'pic' ? ' active' : ''}`}
                  onClick={() => toggleSort('pic')}
                  title="Urutkan berdasarkan PIC"
                >
                  <span>PIC</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('pic')}
                  </span>
                </button>
              </th>
              <th>Periode</th>
              <th>
                <button
                  type="button"
                  className={`th-sort-btn${sortKey === 'progres' ? ' active' : ''}`}
                  onClick={() => toggleSort('progres')}
                  title="Urutkan berdasarkan Progres"
                >
                  <span>Progres</span>
                  <span className="th-sort-arrow" aria-hidden="true">
                    {sortArrow('progres')}
                  </span>
                </button>
              </th>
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
              <tr>
                <td colSpan={7}>Tidak ada data proyek yang cocok.</td>
              </tr>
            )}
            {pagedList.map((p, i) => {
              const rowId = p.id ?? pageStartIndex + i + 1
              const sourceIndex = Math.max(
                0,
                projects.findIndex((item) => item.id === p.id || item.kode === p.kode)
              )
              return (
                <tr key={rowId}>
                  <td>
                    <code className="emp-code">{p.kode}</code>
                  </td>
                  <td>
                    <b>{p.nama}</b>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginTop: 4,
                        fontSize: 11.5,
                        color: 'var(--tx2)',
                      }}
                    >
                      <span>TZ: {p.timezone || DEFAULT_FIELD_TIMEZONE}</span>
                      <span>·</span>
                      {p.siteLat !== null &&
                      p.siteLat !== undefined &&
                      p.siteLng !== null &&
                      p.siteLng !== undefined ? (
                        <span>
                          Geofence {p.geofenceRadiusM ?? DEFAULT_GEOFENCE_RADIUS_M}m (
                          {p.siteLat.toFixed(4)}, {p.siteLng.toFixed(4)})
                        </span>
                      ) : (
                        <span style={{ opacity: 0.8 }}>Lokasi Field: Belum diatur</span>
                      )}
                      {(p.startDate || p.endDate) && (
                        <>
                          <span>·</span>
                          <span>
                            {p.startDate || '—'} s/d {p.endDate || '—'}
                          </span>
                        </>
                      )}
                    </div>
                  </td>
                  <td>{p.pic}</td>
                  <td>{p.periode}</td>
                  <td>
                    <span className="bar">
                      <i style={{ width: `${p.progres}%` }} />
                    </span>
                    {p.progres}%
                  </td>
                  <td>
                    <Badge status={p.status} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
                      <button
                        type="button"
                        className="btn o icon accent"
                        title={`Buat dokumen untuk proyek — ${p.nama}`}
                        aria-label={`Buat dokumen untuk ${p.nama}`}
                        onClick={() => onGenerate(sourceIndex)}
                        disabled={Boolean(loadingLabel)}
                      >
                        <IconFileDoc />
                      </button>
                      {canCrud && (
                        <div className="header-dropdown">
                          <button
                            type="button"
                            data-floating-menu-trigger="1"
                            className={`btn o icon${openRowMenuId === rowId ? ' on' : ''}`}
                            title="Aksi lainnya"
                            aria-label={`Aksi lainnya untuk ${p.nama}`}
                            aria-haspopup="menu"
                            aria-expanded={openRowMenuId === rowId}
                            onClick={(ev) => {
                              if (openRowMenuId === rowId) {
                                setOpenRowMenuId(null)
                                setOpenRowMenuPos(null)
                                return
                              }
                              setOpenRowMenuId(rowId)
                              setOpenRowMenuPos(
                                computeFloatingMenuPosition(ev.currentTarget, {
                                  menuWidth: 176,
                                  estimatedHeight: 110,
                                })
                              )
                            }}
                            disabled={Boolean(loadingLabel)}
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
        const activeIdx =
          openRowMenuId === null
            ? -1
            : pagedList.findIndex((p, i) => (p.id ?? pageStartIndex + i + 1) === openRowMenuId)
        const activeProject = activeIdx >= 0 ? pagedList[activeIdx] : null
        const activeRowId = activeProject ? (activeProject.id ?? pageStartIndex + activeIdx + 1) : null
        const closeMenu = () => {
          setOpenRowMenuId(null)
          setOpenRowMenuPos(null)
        }
        return (
          <FloatingMenu
            open={Boolean(activeProject && activeRowId !== null)}
            pos={openRowMenuPos}
            onClose={closeMenu}
            minWidth={176}
          >
            {activeProject && activeRowId !== null && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeMenu()
                    setSelectedAssignmentProjectId(activeRowId)
                    setActiveTab('penugasan')
                  }}
                >
                  <span>Penugasan Lapangan</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  onClick={() => {
                    closeMenu()
                    openEditDialog(activeProject, activeRowId)
                  }}
                >
                  <IconEdit />
                  <span>Edit Proyek</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-dropdown-item"
                  style={{ color: 'var(--err)' }}
                  onClick={() => {
                    closeMenu()
                    remove(activeProject, activeRowId)
                  }}
                >
                  <IconTrash />
                  <span>Hapus Proyek</span>
                </button>
              </>
            )}
          </FloatingMenu>
        )
      })()}

      <div
        className="row"
        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
      >
        <div className="sub">
          Menampilkan{' '}
          {filteredList.length === 0
            ? '0'
            : `${pageStartIndex + 1}–${Math.min(pageStartIndex + PROJECT_PAGE_SIZE, filteredList.length)}`}{' '}
          dari {filteredList.length} proyek
          {filteredList.length !== records.length ? ` (total ${records.length})` : ''} · Perusahaan
          aktif: <b>{activeCompanyCode}</b>
        </div>
        {totalPages > 1 && (
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              disabled={safePage <= 1}
              onClick={() => setCurrentPage(safePage - 1)}
            >
              ‹ Sebelumnya
            </button>
            <span className="sub" style={{ fontSize: 12 }}>
              Hal <b>{safePage}</b> / {totalPages}
            </span>
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage(safePage + 1)}
            >
              Berikutnya ›
            </button>
          </div>
        )}
      </div>
        </>
      )}

      {canCrud && (
        <dialog ref={dialog} style={{ maxWidth: 640, width: '95vw' }}>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <b style={{ fontSize: 16 }}>
                {editingId !== null ? 'Edit Data Proyek' : 'Tambah Data Proyek'}
              </b>
            </div>

            <div className="grid2" style={{ gap: 10 }}>
              <div>
                <label htmlFor="prj-kode">Kode Proyek</label>
                <input
                  id="prj-kode"
                  value={draft.kode}
                  onChange={(e) => setDraft((prev) => ({ ...prev, kode: e.target.value }))}
                  placeholder="PRJ-001"
                />
              </div>
              <div>
                <label htmlFor="prj-status">Status</label>
                <select
                  id="prj-status"
                  value={draft.status}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, status: normalizeStatus(e.target.value) }))
                  }
                >
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="prj-nama">Nama Proyek</label>
                <input
                  id="prj-nama"
                  value={draft.nama}
                  onChange={(e) => setDraft((prev) => ({ ...prev, nama: e.target.value }))}
                  placeholder="Nama pekerjaan / proyek"
                  required
                />
              </div>

              <div>
                <label htmlFor="prj-pic">PIC / Penanggung Jawab</label>
                <input
                  id="prj-pic"
                  value={draft.pic}
                  onChange={(e) => setDraft((prev) => ({ ...prev, pic: e.target.value }))}
                  placeholder="Nama PIC"
                />
              </div>
              <div>
                <label htmlFor="prj-periode">Periode</label>
                <input
                  id="prj-periode"
                  value={draft.periode}
                  onChange={(e) => setDraft((prev) => ({ ...prev, periode: e.target.value }))}
                  placeholder="mis. Jan - Jun 2026"
                />
              </div>

              <div style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="prj-progres">Progres ({clampProgres(draft.progres)}%)</label>
                <input
                  id="prj-progres"
                  type="number"
                  min={0}
                  max={100}
                  value={draft.progres}
                  onChange={(e) => setDraft((prev) => ({ ...prev, progres: e.target.value }))}
                />
              </div>
            </div>

            <div
              style={{
                borderTop: '1px solid var(--bd)',
                paddingTop: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div>
                <b style={{ fontSize: 13.5 }}>Konfigurasi Lapangan (SiDANDI Field)</b>
                <div className="sub" style={{ fontSize: 11.5 }}>
                  Kosongkan koordinat atau tanggal jika belum diatur; radius geofence wajib 25–10000 meter.
                </div>
              </div>

              <div className="grid2" style={{ gap: 10 }}>
                <div>
                  <label htmlFor="prj-timezone">Timezone Proyek (IANA)</label>
                  <input
                    id="prj-timezone"
                    list="prj-timezone-presets"
                    value={draft.timezone}
                    onChange={(e) => setDraft((prev) => ({ ...prev, timezone: e.target.value }))}
                    placeholder="Asia/Jakarta"
                    required
                  />
                  <datalist id="prj-timezone-presets">
                    {TIMEZONE_PRESETS.map((tz) => (
                      <option key={tz} value={tz} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label htmlFor="prj-geofence">Radius Geofence (meter)</label>
                  <input
                    id="prj-geofence"
                    type="number"
                    min={25}
                    max={10000}
                    step={1}
                    value={draft.geofenceRadiusM}
                    onChange={(e) => setDraft((prev) => ({ ...prev, geofenceRadiusM: e.target.value }))}
                    placeholder="250"
                  />
                </div>

                <div>
                  <label htmlFor="prj-lat">Latitude Lokasi</label>
                  <input
                    id="prj-lat"
                    type="text"
                    inputMode="decimal"
                    value={draft.siteLat}
                    onChange={(e) => setDraft((prev) => ({ ...prev, siteLat: e.target.value }))}
                    placeholder="Belum diatur (mis. -6.200000)"
                  />
                </div>

                <div>
                  <label htmlFor="prj-lng">Longitude Lokasi</label>
                  <input
                    id="prj-lng"
                    type="text"
                    inputMode="decimal"
                    value={draft.siteLng}
                    onChange={(e) => setDraft((prev) => ({ ...prev, siteLng: e.target.value }))}
                    placeholder="Belum diatur (mis. 106.816666)"
                  />
                </div>

                <div>
                  <label htmlFor="prj-start-date">Tanggal Mulai Proyek</label>
                  <input
                    id="prj-start-date"
                    type="date"
                    value={draft.startDate}
                    onChange={(e) => setDraft((prev) => ({ ...prev, startDate: e.target.value }))}
                  />
                </div>

                <div>
                  <label htmlFor="prj-end-date">Tanggal Selesai Proyek</label>
                  <input
                    id="prj-end-date"
                    type="date"
                    value={draft.endDate}
                    onChange={(e) => setDraft((prev) => ({ ...prev, endDate: e.target.value }))}
                  />
                </div>
              </div>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn o" onClick={closeDialog} disabled={Boolean(loadingLabel)}>
                Batal
              </button>
              <button type="submit" className="btn" disabled={Boolean(loadingLabel)}>
                {editingId !== null ? 'Simpan Perubahan' : 'Simpan Proyek'}
              </button>
            </div>
          </form>
        </dialog>
      )}
      <ConfirmDialog
        state={confirmState}
        busy={Boolean(loadingLabel)}
        onClose={() => setConfirmState(null)}
      />
    </section>
  )
}