import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AuthSession } from '../components/LoginPage'
import { getApiBase } from '../apiBase'
import { getStoredCompanyId } from '../companyContext'
import { IconRefresh } from '../components/ActionIcons'
import { normalizeCleanText } from '../utils'

export type LogCategory = 'dokumen' | 'pegawai' | 'proyek' | 'sistem'

export interface ActivityLogItem {
  id: string
  timestamp: string
  actor: string
  role: string
  category: LogCategory
  action: string
  detail: string
}

export interface AddLogPayload {
  category: LogCategory
  action: string
  detail: string
  actor?: string
  role?: string
}

interface LogAktivitasPageProps {
  active: boolean
  session?: AuthSession | null
  activeCompanyId?: string
  logs?: ActivityLogItem[]
  onAddLog?: (input: AddLogPayload) => void
  onResetLogs?: () => void
}

const PAGE_SIZE = 10

const VALID_CATEGORIES: ReadonlySet<LogCategory> = new Set([
  'dokumen',
  'pegawai',
  'proyek',
  'sistem',
])

const CATEGORY_META: Record<
  LogCategory,
  { label: string; badgeClass: string }
> = {
  dokumen: { label: 'Dokumen', badgeClass: 'bd g' },
  pegawai: { label: 'Pegawai', badgeClass: 'bd b' },
  proyek: { label: 'Proyek', badgeClass: 'bd a' },
  sistem: { label: 'Sistem', badgeClass: 'bd' },
}

function formatNow(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export default function LogAktivitasPage({
  active,
  session,
  activeCompanyId = '',
  logs: externalLogs,
  onAddLog,
  onResetLogs,
}: LogAktivitasPageProps) {
  void onAddLog
  void onResetLogs
  const [serverLogs, setServerLogs] = useState<ActivityLogItem[]>([])
  const [loading, setLoading] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<'all' | LogCategory>('all')
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [errorMsg, setErrorMsg] = useState('')

  const abortRef = useRef<AbortController | null>(null)
  const sessionToken = session?.token ?? ''
  const resolvedCompanyId = activeCompanyId || getStoredCompanyId()

  const loadServerLogs = useCallback(async () => {
    const apiBase = getApiBase()
    if (!apiBase || !sessionToken) return
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setLoading(true)
    setErrorMsg('')
    try {
      const res = await fetch(`${apiBase}/api/activity-logs?limit=150`, {
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          ...(resolvedCompanyId ? { 'X-Company-Id': resolvedCompanyId } : {}),
          ...(apiBase.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        },
      })
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        throw new Error(errBody?.error || `Gagal memuat riwayat aktivitas (kode ${res.status}).`)
      }
      const data = (await res.json().catch(() => ({}))) as { items?: ActivityLogItem[] }
      if (!ctrl.signal.aborted) {
        setServerLogs(Array.isArray(data.items) ? data.items : [])
      }
    } catch (err) {
      if (!ctrl.signal.aborted && (err as Error)?.name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat riwayat aktivitas.')
      }
    } finally {
      if (!ctrl.signal.aborted) {
        setLoading(false)
      }
    }
  }, [resolvedCompanyId, sessionToken])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      void loadServerLogs()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      abortRef.current?.abort()
    }
  }, [active, loadServerLogs])

  const logs = useMemo(() => {
    const seenIds = new Set<string>()
    const merged: ActivityLogItem[] = []
    for (const item of [...(externalLogs ?? []), ...serverLogs]) {
      const id = normalizeCleanText(item.id)
      if (id && seenIds.has(id)) continue
      if (id) seenIds.add(id)
      const cat: LogCategory = VALID_CATEGORIES.has(item.category) ? item.category : 'sistem'
      merged.push({
        ...item,
        id: id || `LOG-${merged.length + 1}`,
        timestamp: normalizeCleanText(item.timestamp) || formatNow(),
        actor: normalizeCleanText(item.actor) || normalizeCleanText(session?.username) || 'user',
        role: normalizeCleanText(item.role) || normalizeCleanText(session?.role) || 'user',
        category: cat,
        action: normalizeCleanText(item.action) || 'Aktivitas Sistem',
        detail: normalizeCleanText(item.detail),
      })
    }
    return merged
  }, [externalLogs, serverLogs, session?.username, session?.role])

  const categoryCounts = useMemo(() => {
    const counts: Record<'all' | LogCategory, number> = {
      all: logs.length,
      dokumen: 0,
      pegawai: 0,
      proyek: 0,
      sistem: 0,
    }
    for (const item of logs) {
      if (item.category in counts) {
        counts[item.category] += 1
      }
    }
    return counts
  }, [logs])

  const filteredLogs = useMemo(() => {
    const q = normalizeCleanText(search).toLowerCase()
    return logs.filter((item) => {
      const matchCat = categoryFilter === 'all' || item.category === categoryFilter
      if (!matchCat) return false
      if (!q) return true
      return (
        item.action.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q) ||
        item.actor.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      )
    })
  }, [logs, categoryFilter, search])

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / PAGE_SIZE))
  const safePage = Math.min(currentPage, totalPages)

  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE
    return filteredLogs.slice(start, start + PAGE_SIZE)
  }, [filteredLogs, safePage])

  const startIndex = filteredLogs.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1
  const endIndex = Math.min(safePage * PAGE_SIZE, filteredLogs.length)

  return (
    <section id="log-aktivitas" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Log Aktivitas</h1>
          <div className="sub">
            Riwayat aktivitas sistem &amp; pengguna pada perusahaan aktif.
          </div>
        </div>
        <button
          type="button"
          className="btn o icon"
          title="Muat ulang log aktivitas"
          aria-label="Muat ulang log aktivitas"
          disabled={loading}
          onClick={() => void loadServerLogs()}
        >
          <IconRefresh />
        </button>
      </div>

      {errorMsg && (
        <div className="alert err" role="alert" style={{ marginBottom: 12 }}>
          {errorMsg}
        </div>
      )}

      <div
        className="card pad"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                ['all', 'Semua'],
                ['dokumen', 'Dokumen'],
                ['pegawai', 'Pegawai'],
                ['proyek', 'Proyek'],
                ['sistem', 'Sistem'],
              ] as const
            ).map(([key, label]) => {
              const isSel = categoryFilter === key
              return (
                <button
                  key={key}
                  type="button"
                  className={`btn ${isSel ? 'on' : 'o'}`}
                  style={{ padding: '5px 11px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => {
                    setCategoryFilter(key)
                    setCurrentPage(1)
                  }}
                >
                  {label} ({categoryCounts[key]})
                </button>
              )
            })}
          </div>

          <input
            type="search"
            aria-label="Cari log aktivitas"
            placeholder="Cari aktivitas, pengguna, atau keterangan..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setCurrentPage(1)
            }}
            style={{
              minWidth: 230,
              minHeight: 36,
              fontSize: 12.5,
            }}
          />
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: 12.5,
              textAlign: 'left',
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: '1px solid var(--bd)',
                  color: 'var(--mut)',
                  fontSize: 11.5,
                }}
              >
                <th style={{ padding: '10px 8px' }}>Waktu</th>
                <th style={{ padding: '10px 8px' }}>Pengguna</th>
                <th style={{ padding: '10px 8px' }}>Kategori</th>
                <th style={{ padding: '10px 8px' }}>Aktivitas</th>
                <th style={{ padding: '10px 8px' }}>Keterangan</th>
              </tr>
            </thead>
            <tbody>
              {loading && logs.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 20, textAlign: 'center', color: 'var(--mut)' }}>
                    Memuat riwayat aktivitas…
                  </td>
                </tr>
              ) : paginatedLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 20, textAlign: 'center', color: 'var(--mut)' }}>
                    Belum ada data log aktivitas.
                  </td>
                </tr>
              ) : (
                paginatedLogs.map((log) => {
                  const badge = CATEGORY_META[log.category]
                  return (
                    <tr
                      key={log.id}
                      style={{
                        borderBottom: '1px solid var(--bd)',
                      }}
                    >
                      <td
                        style={{
                          padding: '10px 8px',
                          whiteSpace: 'nowrap',
                          color: 'var(--mut)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {log.timestamp}
                      </td>
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <strong>{log.actor}</strong>{' '}
                        <span style={{ fontSize: 11, color: 'var(--mut)' }}>({log.role})</span>
                      </td>
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <span className={badge.badgeClass}>{badge.label}</span>
                      </td>
                      <td style={{ padding: '10px 8px', fontWeight: 600 }}>{log.action}</td>
                      <td style={{ padding: '10px 8px', color: 'var(--mut)' }}>{log.detail}</td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        <div
          className="noprint"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingTop: 4,
            fontSize: 12,
            color: 'var(--mut)',
          }}
        >
          <span>
            Menampilkan {startIndex}–{endIndex} dari {filteredLogs.length} data log
          </span>

          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="btn o"
              disabled={safePage <= 1}
              style={{ padding: '5px 11px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            >
              Sebelumnya
            </button>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
              Halaman {safePage} / {totalPages}
            </span>
            <button
              type="button"
              className="btn o"
              disabled={safePage >= totalPages}
              style={{ padding: '5px 11px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            >
              Berikutnya
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
