import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { Project } from '../types'
import { ConfirmDialog, type ConfirmDialogState } from './ConfirmDialog'
import { TableSkeletonRows } from './ui/TableSkeletonRows'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'

export type FieldRole = 'supervisor_engineer' | 'operator_komputer' | 'tenaga_ahli'
export type AssignmentRole = 'primary' | 'replacement'
export type AssignmentStatus = 'active' | 'ended' | 'cancelled'

interface ProjectAssignmentRow {
  id: string
  company_id: string
  project_id: number
  project_code?: string
  project_name?: string
  employee_id: number
  employee_name?: string
  employee_position?: string
  employee_username?: string | null
  assignment_role: AssignmentRole
  field_role: FieldRole
  replaced_employee_id: number | null
  replacement_reason: string
  supervisor_username: string | null
  start_date: string
  end_date: string
  status: AssignmentStatus
}

interface EmployeeItem {
  id: number
  nama: string
  jabatan: string
  homeCompanyId: string | null
  poolScope: string
}

interface AssignmentFormDraft {
  projectId: string
  employeeId: string
  fieldRole: FieldRole
  assignmentRole: AssignmentRole
  supervisorUsername: string
  replacedEmployeeId: string
  replacementReason: string
  startDate: string
  endDate: string
  status: AssignmentStatus
}

interface ProjectAssignmentsPanelProps {
  active: boolean
  canCrud: boolean
  isSystemDev?: boolean
  activeCompanyId?: string
  projects: Project[]
  initialProjectId?: number | null
}

const FIELD_ROLE_LABELS: Record<FieldRole, string> = {
  supervisor_engineer: 'Supervisor Engineer',
  operator_komputer: 'Operator Komputer',
  tenaga_ahli: 'Tenaga Ahli',
}

const ASSIGNMENT_ROLE_LABELS: Record<AssignmentRole, string> = {
  primary: 'Penugasan Utama',
  replacement: 'Penugasan Pengganti',
}

const STATUS_BADGE: Record<AssignmentStatus, { label: string; cls: string }> = {
  active: { label: 'Aktif', cls: 'g' },
  ended: { label: 'Selesai', cls: 's' },
  cancelled: { label: 'Dibatalkan', cls: 'r' },
}

function todayYmd(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function createEmptyDraft(defaultProjectId = ''): AssignmentFormDraft {
  return {
    projectId: defaultProjectId,
    employeeId: '',
    fieldRole: 'tenaga_ahli',
    assignmentRole: 'primary',
    supervisorUsername: '',
    replacedEmployeeId: '',
    replacementReason: '',
    startDate: todayYmd(),
    endDate: todayYmd(),
    status: 'active',
  }
}

export function ProjectAssignmentsPanel({
  active,
  canCrud,
  isSystemDev = false,
  activeCompanyId: activeCompanyIdProp,
  projects,
  initialProjectId = null,
}: ProjectAssignmentsPanelProps) {
  const canManageAssignments = canCrud && !isSystemDev
  const apiBase = resolvePreviewServerBase()
  const activeCompanyId = activeCompanyIdProp || getStoredCompanyId()

  const [assignments, setAssignments] = useState<ProjectAssignmentRow[]>([])
  const [employees, setEmployees] = useState<EmployeeItem[]>([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [filterProjectId, setFilterProjectId] = useState<string>(
    initialProjectId ? String(initialProjectId) : '',
  )
  const [filterStatus, setFilterStatus] = useState<'all' | AssignmentStatus>('all')
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [draft, setDraft] = useState<AssignmentFormDraft>(() =>
    createEmptyDraft(initialProjectId ? String(initialProjectId) : ''),
  )
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  const loadData = useCallback(async (signal?: AbortSignal) => {
    const [asnRes, empRes] = await Promise.all([
      fetch(`${apiBase}/api/v1/field/assignments?includeInactive=true&companyId=${encodeURIComponent(activeCompanyId)}`, { signal }),
      fetch(`${apiBase}/api/employees`, { signal }),
    ])
    const asnData = (await asnRes.json().catch(() => ({}))) as {
      ok?: boolean
      items?: ProjectAssignmentRow[]
      error?: string
    }
    if (!asnRes.ok || !asnData.ok) {
      throw new Error(asnData.error || 'Gagal memuat daftar penugasan proyek.')
    }
    const empData = (await empRes.json().catch(() => ({}))) as {
      employees?: Array<Record<string, unknown>>
      error?: string
    }
    if (!empRes.ok) {
      throw new Error(empData.error || 'Gagal memuat daftar pegawai.')
    }
    const nextEmps: EmployeeItem[] = Array.isArray(empData.employees)
      ? empData.employees
          .map((e) => ({
            id: Number(e.id),
            nama: String(e.nama || ''),
            jabatan: String(e.jabatan || ''),
            homeCompanyId: e.homeCompanyId ? String(e.homeCompanyId) : null,
            poolScope: String(e.poolScope || 'shared'),
          }))
          .filter((e) => Number.isInteger(e.id) && e.id > 0 && e.nama)
      : []

    return { nextAssignments: asnData.items || [], nextEmployees: nextEmps }
  }, [apiBase, activeCompanyId])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true)
        try {
          const { nextAssignments, nextEmployees } = await loadData(controller.signal)
          if (controller.signal.aborted) return
          setAssignments(nextAssignments)
          setEmployees(nextEmployees)
        } catch (err: unknown) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Gagal memuat penugasan proyek.',
          })
        } finally {
          if (!controller.signal.aborted) setLoading(false)
        }
      })()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, loadData])

  const filteredAssignments = useMemo(() => {
    const q = search.trim().toLowerCase()
    return assignments.filter((a) => {
      if (filterProjectId && String(a.project_id) !== filterProjectId) return false
      if (filterStatus !== 'all' && a.status !== filterStatus) return false
      if (!q) return true
      return (
        (a.employee_name || '').toLowerCase().includes(q) ||
        (a.project_name || '').toLowerCase().includes(q) ||
        (a.project_code || '').toLowerCase().includes(q) ||
        (a.supervisor_username || '').toLowerCase().includes(q) ||
        FIELD_ROLE_LABELS[a.field_role].toLowerCase().includes(q)
      )
    })
  }, [assignments, filterProjectId, filterStatus, search])

  const projectPeersForReplacement = useMemo(() => {
    const pid = Number(draft.projectId)
    if (!Number.isInteger(pid) || pid <= 0) return []
    const seen = new Map<number, string>()
    for (const a of assignments) {
      if (
        a.project_id === pid &&
        a.company_id === activeCompanyId &&
        String(a.employee_id) !== draft.employeeId
      ) {
        seen.set(a.employee_id, a.employee_name || `Pegawai #${a.employee_id}`)
      }
    }
    return Array.from(seen.entries()).map(([id, nama]) => ({ id, nama }))
  }, [assignments, activeCompanyId, draft.projectId, draft.employeeId])

  const projectSupervisors = useMemo(() => {
    const pid = Number(draft.projectId)
    if (!Number.isInteger(pid) || pid <= 0) return []
    const seen = new Map<string, string>()
    for (const a of assignments) {
      if (
        a.project_id === pid &&
        a.company_id === activeCompanyId &&
        a.status === 'active' &&
        a.field_role === 'supervisor_engineer' &&
        a.employee_username &&
        String(a.employee_id) !== draft.employeeId
      ) {
        seen.set(
          a.employee_username,
          `${a.employee_name || `Pegawai #${a.employee_id}`} (@${a.employee_username})`
        )
      }
    }
    return Array.from(seen.entries()).map(([username, label]) => ({ username, label }))
  }, [assignments, activeCompanyId, draft.projectId, draft.employeeId])

  async function refreshNow() {
    if (loading || submitting) return
    setLoading(true)
    setFeedback(null)
    try {
      const { nextAssignments, nextEmployees } = await loadData()
      setAssignments(nextAssignments)
      setEmployees(nextEmployees)
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat ulang penugasan.',
      })
    } finally {
      setLoading(false)
    }
  }

  function openCreateForm() {
    setEditingId(null)
    setFeedback(null)
    const defProj = filterProjectId || (projects[0]?.id ? String(projects[0].id) : '')
    setDraft(createEmptyDraft(defProj))
    setShowForm(true)
  }

  function openEditForm(row: ProjectAssignmentRow) {
    setEditingId(row.id)
    setFeedback(null)
    setDraft({
      projectId: String(row.project_id),
      employeeId: String(row.employee_id),
      fieldRole: row.field_role,
      assignmentRole: row.assignment_role,
      supervisorUsername: row.supervisor_username || '',
      replacedEmployeeId: row.replaced_employee_id ? String(row.replaced_employee_id) : '',
      replacementReason: row.replacement_reason || '',
      startDate: row.start_date,
      endDate: row.end_date,
      status: row.status,
    })
    setShowForm(true)
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    setFeedback(null)

    const projectId = Number(draft.projectId)
    const employeeId = Number(draft.employeeId)
    if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(employeeId) || employeeId <= 0) {
      setFeedback({ type: 'err', text: 'Proyek dan pegawai wajib dipilih.' })
      return
    }
    if (!draft.startDate || !draft.endDate || draft.endDate < draft.startDate) {
      setFeedback({ type: 'err', text: 'Tanggal selesai tidak boleh sebelum tanggal mulai.' })
      return
    }
    if (draft.assignmentRole === 'replacement') {
      const repId = Number(draft.replacedEmployeeId)
      if (!Number.isInteger(repId) || repId <= 0 || repId === employeeId) {
        setFeedback({ type: 'err', text: 'Pegawai yang digantikan wajib dipilih dan tidak boleh sama dengan pegawai pengganti.' })
        return
      }
      if (!draft.replacementReason.trim()) {
        setFeedback({ type: 'err', text: 'Alasan penggantian wajib diisi.' })
        return
      }
    }

    const supervisorUsername =
      draft.fieldRole === 'supervisor_engineer'
        ? null
        : draft.supervisorUsername.trim() || null

    setSubmitting(true)
    try {
      const isEdit = editingId !== null
      const url = isEdit
        ? `${apiBase}/api/v1/field/assignments/${encodeURIComponent(editingId)}`
        : `${apiBase}/api/v1/field/assignments`
      const payload = isEdit
        ? {
            assignmentRole: draft.assignmentRole,
            fieldRole: draft.fieldRole,
            supervisorUsername,
            replacedEmployeeId:
              draft.assignmentRole === 'replacement' ? Number(draft.replacedEmployeeId) : null,
            replacementReason:
              draft.assignmentRole === 'replacement' ? draft.replacementReason.trim() : '',
            endDate: draft.endDate,
            status: draft.status,
          }
        : {
            companyId: activeCompanyId,
            projectId,
            employeeId,
            assignmentRole: draft.assignmentRole,
            fieldRole: draft.fieldRole,
            supervisorUsername,
            replacedEmployeeId:
              draft.assignmentRole === 'replacement' ? Number(draft.replacedEmployeeId) : null,
            replacementReason:
              draft.assignmentRole === 'replacement' ? draft.replacementReason.trim() : '',
            startDate: draft.startDate,
            endDate: draft.endDate,
          }

      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
      }
      if (!res.ok || !data.ok) {
        setFeedback({ type: 'err', text: data.error || 'Gagal menyimpan penugasan proyek.' })
        return
      }

      const { nextAssignments, nextEmployees } = await loadData()
      setAssignments(nextAssignments)
      setEmployees(nextEmployees)
      setShowForm(false)
      setEditingId(null)
      setFeedback({
        type: 'ok',
        text: isEdit ? 'Penugasan lapangan berhasil diperbarui.' : 'Penugasan lapangan baru berhasil ditambahkan.',
      })
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Terjadi kesalahan jaringan.',
      })
    } finally {
      setSubmitting(false)
    }
  }

  async function updateAssignmentStatus(row: ProjectAssignmentRow, nextStatus: 'ended' | 'cancelled') {
    if (submitting) return
    setSubmitting(true)
    setFeedback(null)
    try {
      const res = await fetch(`${apiBase}/api/v1/field/assignments/${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setFeedback({ type: 'err', text: data.error || 'Gagal mengubah status penugasan.' })
        return
      }
      const { nextAssignments, nextEmployees } = await loadData()
      setAssignments(nextAssignments)
      setEmployees(nextEmployees)
      setFeedback({
        type: 'ok',
        text: `Penugasan ${row.employee_name || `#${row.employee_id}`} ditandai ${STATUS_BADGE[nextStatus].label} (riwayat tetap tersimpan).`,
      })
    } catch (err: unknown) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal mengubah status.' })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="card pad proyek-assignment-card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <b style={{ fontSize: 15 }}>Penugasan Lapangan ({activeCompanyId.toUpperCase()})</b>
          <div className="sub">
            Kelola penugasan personel lapangan per proyek, terpisah dari jabatan HR.
          </div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn o" onClick={() => void refreshNow()} disabled={loading || submitting}>
            {loading ? 'Memuat…' : 'Muat Ulang'}
          </button>
          {canManageAssignments && (
            <button type="button" className="btn" onClick={openCreateForm} disabled={submitting}>
              + Tambah Penugasan
            </button>
          )}
        </div>
      </div>

      {isSystemDev && (
        <div className="alert warn" style={{ marginTop: 10 }}>
          Mode <b>Developer</b> bersifat baca-saja pada Penugasan Lapangan. Gunakan akun <b>Admin perusahaan terverifikasi</b> untuk membuat atau mengubah penugasan proyek.
        </div>
      )}

      <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <select
          aria-label="Filter Proyek"
          value={filterProjectId}
          onChange={(e) => setFilterProjectId(e.target.value)}
          style={{ minWidth: 200 }}
        >
          <option value="">Semua Proyek</option>
          {projects.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.kode} — {p.nama}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter Status Penugasan"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value as 'all' | AssignmentStatus)}
        >
          <option value="all">Semua Status</option>
          <option value="active">Aktif</option>
          <option value="ended">Selesai</option>
          <option value="cancelled">Dibatalkan</option>
        </select>

        <input
          type="search"
          placeholder="Cari pegawai / supervisor / peran…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 200px' }}
        />
      </div>

      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`alert ${feedback.type}`}
          style={{ marginTop: 10 }}
        >
          {feedback.text}
        </div>
      )}

      {showForm && canManageAssignments && (
        <form
          onSubmit={handleSubmit}
          className="box pad"
          style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <b>{editingId ? 'Ubah Penugasan Lapangan' : 'Tambah Penugasan Lapangan Baru'}</b>

          <div className="grid2" style={{ gap: 10 }}>
            <div>
              <label htmlFor="asn-proj">Proyek</label>
              <select
                id="asn-proj"
                required
                disabled={editingId !== null}
                value={draft.projectId}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    projectId: e.target.value,
                    supervisorUsername: '',
                    replacedEmployeeId: '',
                  }))
                }
              >
                <option value="">— Pilih Proyek —</option>
                {projects.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.kode} — {p.nama}
                  </option>
                ))}
              </select>
              {projects.length === 0 && (
                <div className="sub" style={{ marginTop: 4 }}>
                  Belum ada proyek pada perusahaan ini.
                </div>
              )}
            </div>

            <div>
              <label htmlFor="asn-emp">Pegawai</label>
              <select
                id="asn-emp"
                required
                disabled={editingId !== null}
                value={draft.employeeId}
                onChange={(e) => setDraft((p) => ({ ...p, employeeId: e.target.value }))}
              >
                <option value="">— Pilih Pegawai —</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={String(emp.id)}>
                    {emp.nama} ({emp.jabatan || '-'})
                  </option>
                ))}
              </select>
              {employees.length === 0 && !loading && (
                <div className="sub" style={{ marginTop: 4 }}>
                  Belum ada data pegawai tersedia.
                </div>
              )}
            </div>

            <div>
              <label htmlFor="asn-field-role">Peran Lapangan</label>
              <select
                id="asn-field-role"
                value={draft.fieldRole}
                onChange={(e) => {
                  const nextFr = e.target.value as FieldRole
                  setDraft((p) => ({
                    ...p,
                    fieldRole: nextFr,
                    supervisorUsername: nextFr === 'supervisor_engineer' ? '' : p.supervisorUsername,
                  }))
                }}
              >
                <option value="tenaga_ahli">Tenaga Ahli</option>
                <option value="operator_komputer">Operator Komputer (Asisten Supervisor)</option>
                <option value="supervisor_engineer">Supervisor Engineer (Penyetuju Tim)</option>
              </select>
            </div>

            <div>
              <label htmlFor="asn-role">Jenis Penugasan</label>
              <select
                id="asn-role"
                value={draft.assignmentRole}
                onChange={(e) => {
                  const nextAr = e.target.value as AssignmentRole
                  setDraft((p) => ({
                    ...p,
                    assignmentRole: nextAr,
                    replacedEmployeeId: nextAr === 'primary' ? '' : p.replacedEmployeeId,
                    replacementReason: nextAr === 'primary' ? '' : p.replacementReason,
                  }))
                }}
              >
                <option value="primary">Penugasan Utama</option>
                <option value="replacement">Penugasan Pengganti</option>
              </select>
            </div>

            <div>
              <label htmlFor="asn-sup">Supervisor Proyek</label>
              <select
                id="asn-sup"
                disabled={draft.fieldRole === 'supervisor_engineer' || !draft.projectId}
                value={draft.fieldRole === 'supervisor_engineer' ? '' : draft.supervisorUsername}
                onChange={(e) => setDraft((p) => ({ ...p, supervisorUsername: e.target.value }))}
              >
                <option value="">
                  {draft.fieldRole === 'supervisor_engineer'
                    ? 'Langsung disetujui PIC Kantor'
                    : '— Langsung ke PIC Kantor (tanpa Supervisor) —'}
                </option>
                {draft.fieldRole !== 'supervisor_engineer' &&
                  projectSupervisors.map((sup) => (
                    <option key={sup.username} value={sup.username}>
                      {sup.label}
                    </option>
                  ))}
                {draft.fieldRole !== 'supervisor_engineer' &&
                  draft.supervisorUsername &&
                  !projectSupervisors.some((s) => s.username === draft.supervisorUsername) && (
                    <option value={draft.supervisorUsername}>
                      @{draft.supervisorUsername} (eksisting)
                    </option>
                  )}
              </select>
            </div>

            <div>
              <label htmlFor="asn-start">Tanggal Mulai</label>
              <input
                id="asn-start"
                type="date"
                required
                disabled={editingId !== null}
                value={draft.startDate}
                onChange={(e) => setDraft((p) => ({ ...p, startDate: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="asn-end">Tanggal Selesai</label>
              <input
                id="asn-end"
                type="date"
                required
                value={draft.endDate}
                onChange={(e) => setDraft((p) => ({ ...p, endDate: e.target.value }))}
              />
            </div>

            {editingId !== null && (
              <div>
                <label htmlFor="asn-status">Status</label>
                <select
                  id="asn-status"
                  value={draft.status}
                  onChange={(e) => setDraft((p) => ({ ...p, status: e.target.value as AssignmentStatus }))}
                >
                  <option value="active">Aktif</option>
                  <option value="ended">Selesai</option>
                  <option value="cancelled">Dibatalkan</option>
                </select>
              </div>
            )}

            {draft.assignmentRole === 'replacement' && (
              <>
                <div>
                  <label htmlFor="asn-rep-emp">Pegawai yang Digantikan (Wajib)</label>
                  <select
                    id="asn-rep-emp"
                    required
                    value={draft.replacedEmployeeId}
                    onChange={(e) => setDraft((p) => ({ ...p, replacedEmployeeId: e.target.value }))}
                  >
                    <option value="">— Pilih Pegawai di Proyek Ini —</option>
                    {projectPeersForReplacement.map((peer) => (
                      <option key={peer.id} value={String(peer.id)}>
                        {peer.nama} (#{peer.id})
                      </option>
                    ))}
                  </select>
                  {projectPeersForReplacement.length === 0 && (
                    <div className="sub" style={{ marginTop: 4 }}>
                      Belum ada personel lain di proyek ini untuk digantikan.
                    </div>
                  )}
                </div>
                <div>
                  <label htmlFor="asn-rep-reason">Alasan Penggantian (Wajib)</label>
                  <input
                    id="asn-rep-reason"
                    type="text"
                    required
                    placeholder="Contoh: Cuti dinas / mutasi proyek"
                    value={draft.replacementReason}
                    onChange={(e) => setDraft((p) => ({ ...p, replacementReason: e.target.value }))}
                  />
                </div>
              </>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn o"
              onClick={() => {
                setShowForm(false)
                setEditingId(null)
              }}
              disabled={submitting}
            >
              Batal
            </button>
            <button type="submit" className="btn" disabled={submitting}>
              {submitting ? 'Menyimpan…' : editingId ? 'Simpan Perubahan' : 'Simpan Penugasan'}
            </button>
          </div>
        </form>
      )}

      <div className="scroll" style={{ marginTop: 12 }}>
        <table>
          <thead>
            <tr>
              <th>Pegawai</th>
              <th>Proyek</th>
              <th>Peran Lapangan</th>
              <th>Penugasan</th>
              <th>Supervisor</th>
              <th>Periode</th>
              <th>Status</th>
              {canManageAssignments && <th style={{ textAlign: 'right' }}>Aksi</th>}
            </tr>
          </thead>
          <tbody>
            {filteredAssignments.length === 0 ? (
              loading ? (
                <TableSkeletonRows cols={canManageAssignments ? 8 : 7} rows={4} ariaLabel="Memuat daftar penugasan" />
              ) : (
                <tr>
                  <td colSpan={canManageAssignments ? 8 : 7} style={{ color: 'var(--mut)' }}>
                    Belum ada penugasan lapangan pada filter ini.
                  </td>
                </tr>
              )
            ) : (
              filteredAssignments.map((a) => {
                const st = STATUS_BADGE[a.status]
                return (
                  <tr key={a.id}>
                    <td>
                      <b>{a.employee_name || `#${a.employee_id}`}</b>
                      <div className="sub" style={{ margin: 0 }}>
                        Jabatan HR: {a.employee_position || '-'}
                      </div>
                    </td>
                    <td>
                      <b>{a.project_code || `#${a.project_id}`}</b>
                      <div className="sub" style={{ margin: 0 }}>
                        {a.project_name || '-'} · {a.company_id.toUpperCase()}
                      </div>
                    </td>
                    <td>
                      <b>{FIELD_ROLE_LABELS[a.field_role]}</b>
                    </td>
                    <td>
                      {ASSIGNMENT_ROLE_LABELS[a.assignment_role]}
                      {a.assignment_role === 'replacement' && a.replacement_reason ? (
                        <div className="sub" style={{ margin: 0 }}>
                          Alasan: {a.replacement_reason}
                        </div>
                      ) : null}
                    </td>
                    <td className="sub">{a.supervisor_username ? `@${a.supervisor_username}` : 'PIC Kantor'}</td>
                    <td className="sub" style={{ whiteSpace: 'nowrap' }}>
                      {a.start_date} s/d {a.end_date}
                    </td>
                    <td>
                      <span className={`bd ${st.cls}`}>{st.label}</span>
                    </td>
                    {canManageAssignments && (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '4px 8px', fontSize: 12, minHeight: 'auto' }}
                            disabled={submitting}
                            onClick={() => openEditForm(a)}
                          >
                            Ubah
                          </button>
                          {a.status === 'active' && (
                            <>
                              <button
                                type="button"
                                className="btn o"
                                style={{ padding: '4px 8px', fontSize: 12, minHeight: 'auto' }}
                                disabled={submitting}
                                onClick={() =>
                                  setConfirmState({
                                    title: 'Akhiri Penugasan Lapangan?',
                                    description:
                                      'Penugasan akan ditandai Selesai. Riwayat absensi, timesheet, dan penugasan tetap tersimpan.',
                                    detail: `${a.employee_name || `#${a.employee_id}`} · ${a.project_name || `#${a.project_id}`}`,
                                    confirmLabel: 'Ya, Akhiri',
                                    tone: 'warn',
                                    onConfirm: () => updateAssignmentStatus(a, 'ended'),
                                  })
                                }
                              >
                                Akhiri
                              </button>
                              <button
                                type="button"
                                className="btn o"
                                style={{ padding: '4px 8px', fontSize: 12, minHeight: 'auto', color: 'var(--err)' }}
                                disabled={submitting}
                                onClick={() =>
                                  setConfirmState({
                                    title: 'Batalkan Penugasan Lapangan?',
                                    description:
                                      'Penugasan akan ditandai Dibatalkan. Riwayat penugasan tidak dihapus.',
                                    detail: `${a.employee_name || `#${a.employee_id}`} · ${a.project_name || `#${a.project_id}`}`,
                                    confirmLabel: 'Ya, Batalkan',
                                    tone: 'danger',
                                    onConfirm: () => updateAssignmentStatus(a, 'cancelled'),
                                  })
                                }
                              >
                                Batal
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        state={confirmState}
        busy={submitting}
        onClose={() => setConfirmState(null)}
      />
    </div>
  )
}
