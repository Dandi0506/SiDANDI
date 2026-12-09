import { useCallback, useEffect, useMemo, useState } from 'react'
import { ConfirmDialog, type ConfirmDialogState } from './ConfirmDialog'
import { TableSkeletonRows } from './ui/TableSkeletonRows'
import { resolvePreviewServerBase } from '../previewPdfServer'

export interface AccountMappingItem {
  username: string
  role: string
  namaLengkap: string
  mapped: boolean
  employeeId: number | null
  employeeName: string | null
  employeeJabatan: string | null
  employeeHomeCompanyId: string | null
  employeePoolScope: string | null
}

interface EmployeeOption {
  id: number
  nama: string
  jabatan: string
  homeCompanyId: string | null
  poolScope: string
}

interface AccountEmployeeMappingPanelProps {
  active: boolean
  isDev: boolean
  accountsVersion: number
}

export function AccountEmployeeMappingPanel({
  active,
  isDev,
  accountsVersion,
}: AccountEmployeeMappingPanelProps) {
  const apiBase = resolvePreviewServerBase()
  const [items, setItems] = useState<AccountMappingItem[]>([])
  const [employees, setEmployees] = useState<EmployeeOption[]>([])
  const [loading, setLoading] = useState(false)
  const [busyUser, setBusyUser] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [selectedByUser, setSelectedByUser] = useState<Record<string, string>>({})
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)

  const reloadAll = useCallback(async (signal?: AbortSignal) => {
    const mapRes = await fetch(`${apiBase}/api/accounts/employee-mappings`, { signal })

    if (mapRes.status === 401 || mapRes.status === 403) {
      throw new Error('Akses ditolak: hanya Developer sistem yang dapat mengelola tautan akun dan pegawai.')
    }
    const mapData = (await mapRes.json().catch(() => ({}))) as {
      ok?: boolean
      items?: AccountMappingItem[]
      employees?: Array<Record<string, unknown>>
      error?: string
    }
    if (!mapRes.ok || !mapData.ok) {
      throw new Error(mapData.error || 'Gagal memuat tautan akun-pegawai.')
    }

    let rawEmployees = Array.isArray(mapData.employees) ? mapData.employees : null
    if (!rawEmployees) {
      const empRes = await fetch(`${apiBase}/api/employees`, { signal })
      const empData = (await empRes.json().catch(() => ({}))) as {
        employees?: Array<Record<string, unknown>>
        error?: string
      }
      if (!empRes.ok) {
        throw new Error(empData.error || 'Gagal memuat daftar pegawai.')
      }
      rawEmployees = Array.isArray(empData.employees) ? empData.employees : []
    }
    const nextEmployees: EmployeeOption[] = rawEmployees
      .map((e) => ({
        id: Number(e.id),
        nama: String(e.nama || ''),
        jabatan: String(e.jabatan || ''),
        homeCompanyId: e.homeCompanyId ? String(e.homeCompanyId) : null,
        poolScope: String(e.poolScope || 'shared'),
      }))
      .filter((e) => Number.isInteger(e.id) && e.id > 0 && e.nama)

    return { nextItems: mapData.items || [], nextEmployees }
  }, [apiBase])

  useEffect(() => {
    if (!active || !isDev) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true)
        try {
          const { nextItems, nextEmployees } = await reloadAll(controller.signal)
          if (controller.signal.aborted) return
          setItems(nextItems)
          setEmployees(nextEmployees)
          setSelectedByUser((prev) => {
            const next = { ...prev }
            for (const it of nextItems) {
              next[it.username] = it.employeeId !== null ? String(it.employeeId) : ''
            }
            return next
          })
        } catch (err: unknown) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Gagal memuat tautan akun dan pegawai.',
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
  }, [active, isDev, accountsVersion, reloadAll])

  async function handleRefreshClick() {
    if (loading || busyUser !== null) return
    setLoading(true)
    setFeedback(null)
    try {
      const { nextItems, nextEmployees } = await reloadAll()
      setItems(nextItems)
      setEmployees(nextEmployees)
      const nextSel: Record<string, string> = {}
      for (const it of nextItems) {
        nextSel[it.username] = it.employeeId !== null ? String(it.employeeId) : ''
      }
      setSelectedByUser(nextSel)
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memuat ulang data.',
      })
    } finally {
      setLoading(false)
    }
  }

  async function applyMapping(username: string, employeeId: number | null) {
    if (busyUser !== null) return
    setBusyUser(username)
    setFeedback(null)
    try {
      const res = await fetch(`${apiBase}/api/accounts/${encodeURIComponent(username)}/employee`, {
        method: employeeId === null ? 'DELETE' : 'PATCH',
        headers: employeeId === null ? undefined : { 'Content-Type': 'application/json' },
        body: employeeId === null ? undefined : JSON.stringify({ employeeId }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        code?: string
        error?: string
      }

      if (!res.ok || !data.ok) {
        if (res.status === 409) {
          setFeedback({
            type: 'err',
            text: data.error || 'Pegawai ini sudah terhubung ke akun lain.',
          })
        } else if (res.status === 401 || res.status === 403) {
          setFeedback({
            type: 'err',
            text: data.error || 'Akses ditolak: hanya Developer sistem yang dapat mengubah tautan.',
          })
        } else {
          setFeedback({
            type: 'err',
            text: data.error || 'Gagal memperbarui tautan akun dan pegawai.',
          })
        }
        return
      }

      const { nextItems, nextEmployees } = await reloadAll()
      setItems(nextItems)
      setEmployees(nextEmployees)
      const nextSel: Record<string, string> = {}
      for (const it of nextItems) {
        nextSel[it.username] = it.employeeId !== null ? String(it.employeeId) : ''
      }
      setSelectedByUser(nextSel)
      setFeedback({
        type: 'ok',
        text:
          employeeId === null
            ? `Tautan pegawai untuk @${username} berhasil dilepas.`
            : `Akun @${username} berhasil dihubungkan ke pegawai terpilih.`,
      })
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Terjadi kesalahan jaringan.',
      })
    } finally {
      setBusyUser(null)
    }
  }

  const mappedEmployeeOwners = useMemo(() => {
    const map = new Map<number, string>()
    for (const it of items) {
      if (it.employeeId !== null) map.set(it.employeeId, it.username)
    }
    return map
  }, [items])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (it) =>
        it.username.toLowerCase().includes(q) ||
        it.namaLengkap.toLowerCase().includes(q) ||
        (it.employeeName || '').toLowerCase().includes(q),
    )
  }, [items, search])

  if (!isDev) return null

  return (
    <div className="card pad" style={{ marginTop: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <b style={{ fontSize: 15 }}>Tautan Akun &amp; Pegawai (Khusus Developer)</b>
          <div className="sub">
            Menghubungkan satu akun login ke satu data pegawai untuk identitas aplikasi lapangan. Melepas tautan tidak menghapus akun, pegawai, maupun penugasan.
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <input
            type="search"
            placeholder="Cari username / pegawai…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 210 }}
          />
          <button
            type="button"
            className="btn o"
            onClick={() => void handleRefreshClick()}
            disabled={loading || busyUser !== null}
          >
            {loading ? 'Memuat…' : 'Muat Ulang'}
          </button>
        </div>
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

      <div className="scroll" style={{ marginTop: 12 }}>
        <table>
          <thead>
            <tr>
              <th>Akun</th>
              <th>Status</th>
              <th>Pegawai Terhubung</th>
              <th>Pilih Pegawai</th>
              <th style={{ textAlign: 'right' }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {filteredItems.length === 0 ? (
              loading ? (
                <TableSkeletonRows cols={5} rows={4} ariaLabel="Memuat daftar tautan akun" />
              ) : (
                <tr>
                  <td colSpan={5} style={{ color: 'var(--mut)' }}>
                    Tidak ada akun yang cocok.
                  </td>
                </tr>
              )
            ) : (
              filteredItems.map((it) => {
                const draftVal = selectedByUser[it.username] ?? (it.employeeId !== null ? String(it.employeeId) : '')
                const isRowBusy = busyUser === it.username
                const anyBusy = busyUser !== null
                const selectedId = draftVal ? Number(draftVal) : null
                const isDirty = selectedId !== it.employeeId

                return (
                  <tr key={it.username}>
                    <td>
                      <b>@{it.username}</b>
                      <div className="sub" style={{ margin: 0 }}>
                        {it.role.toUpperCase()}
                        {it.namaLengkap ? ` · ${it.namaLengkap}` : ''}
                      </div>
                    </td>
                    <td>
                      <span className={`bd ${it.mapped ? 'g' : 's'}`}>
                        {it.mapped ? 'Terhubung' : 'Belum Tertaut'}
                      </span>
                    </td>
                    <td>
                      {it.mapped ? (
                        <div>
                          <b>{it.employeeName || `#${it.employeeId}`}</b>
                          <div className="sub" style={{ margin: 0 }}>
                            {it.employeeJabatan || '-'} ·{' '}
                            {it.employeeHomeCompanyId
                              ? it.employeeHomeCompanyId.toUpperCase()
                              : 'Independen'}
                          </div>
                        </div>
                      ) : (
                        <span className="sub">—</span>
                      )}
                    </td>
                    <td>
                      <select
                        aria-label={`Pilih pegawai untuk ${it.username}`}
                        value={draftVal}
                        disabled={anyBusy}
                        onChange={(e) =>
                          setSelectedByUser((prev) => ({
                            ...prev,
                            [it.username]: e.target.value,
                          }))
                        }
                        style={{ minWidth: 220 }}
                      >
                        <option value="" disabled={it.mapped}>
                          {it.mapped ? '— Pilih pegawai atau klik Lepas —' : '— Belum tertaut —'}
                        </option>
                        {employees.map((emp) => {
                          const owner = mappedEmployeeOwners.get(emp.id)
                          const usedByOther = owner && owner !== it.username
                          return (
                            <option key={emp.id} value={String(emp.id)}>
                              {emp.nama} ({emp.homeCompanyId ? emp.homeCompanyId.toUpperCase() : 'IND'})
                              {usedByOther ? ` [dipakai @${owner}]` : ''}
                            </option>
                          )
                        })}
                      </select>
                      {employees.length === 0 && !loading && (
                        <div className="sub" style={{ marginTop: 4 }}>
                          Belum ada data pegawai tersedia.
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                          disabled={anyBusy || !isDirty || selectedId === null}
                          onClick={() => {
                            if (selectedId !== null) void applyMapping(it.username, selectedId)
                          }}
                        >
                          {isRowBusy ? 'Menyimpan…' : 'Simpan'}
                        </button>
                        {it.mapped && (
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                            disabled={anyBusy}
                            onClick={() =>
                              setConfirmState({
                                title: `Lepas Tautan @${it.username}?`,
                                description:
                                  'Hubungan akun ini dengan data pegawai akan dilepas. Akun, data pegawai, keanggotaan perusahaan, dan riwayat penugasan tidak akan dihapus.',
                                detail: `Akun: @${it.username} · Pegawai: ${it.employeeName || `#${it.employeeId}`}`,
                                confirmLabel: 'Ya, Lepas Tautan',
                                tone: 'warn',
                                onConfirm: () => applyMapping(it.username, null),
                              })
                            }
                          >
                            Lepas
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        state={confirmState}
        busy={busyUser !== null}
        onClose={() => setConfirmState(null)}
      />
    </div>
  )
}
