import { useEffect, useMemo, useRef, useState } from 'react'
import type { AuthSession } from '../components/LoginPage'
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
  logs?: ActivityLogItem[]
  onAddLog?: (input: AddLogPayload) => void
  onResetLogs?: () => void
}

const PAGE_SIZE = 10
const LOG_ACTION_DELAY_MS = 160
const LOG_TIMEOUT_MS = 8000

const VALID_CATEGORIES: ReadonlySet<LogCategory> = new Set([
  'dokumen',
  'pegawai',
  'proyek',
  'sistem',
])

const CATEGORY_META: Record<
  LogCategory,
  { label: string; color: string; bg: string; border: string }
> = {
  dokumen: {
    label: 'Dokumen',
    color: '#6ee7b7',
    bg: 'rgba(52, 211, 153, 0.14)',
    border: 'rgba(52, 211, 153, 0.32)',
  },
  pegawai: {
    label: 'Pegawai',
    color: '#7dd3fc',
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.32)',
  },
  proyek: {
    label: 'Proyek',
    color: '#fcd34d',
    bg: 'rgba(251, 191, 36, 0.14)',
    border: 'rgba(251, 191, 36, 0.32)',
  },
  sistem: {
    label: 'Sistem',
    color: '#c4b5fd',
    bg: 'rgba(167, 139, 250, 0.14)',
    border: 'rgba(167, 139, 250, 0.32)',
  },
}

function createTimeoutError(ms: number): Error {
  const err = new Error(`Proses log melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'LogTimeoutError'
  return err
}

function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs = LOG_TIMEOUT_MS,
  parentSignal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let settled = false

    const onParentAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      controller.abort()
      reject(new DOMException('Proses dibatalkan.', 'AbortError'))
    }

    if (parentSignal?.aborted) {
      onParentAbort()
      return
    }

    parentSignal?.addEventListener('abort', onParentAbort, { once: true })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      parentSignal?.removeEventListener('abort', onParentAbort)
      controller.abort()
      reject(createTimeoutError(timeoutMs))
    }, timeoutMs)

    task(controller.signal)
      .then((res) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        parentSignal?.removeEventListener('abort', onParentAbort)
        resolve(res)
      })
      .catch((err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        parentSignal?.removeEventListener('abort', onParentAbort)
        reject(err)
      })
  })
}

function formatNow(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export default function LogAktivitasPage({
  active,
  session,
  logs: externalLogs,
  onAddLog,
  onResetLogs,
}: LogAktivitasPageProps) {
  const [internalLogs, setInternalLogs] = useState<ActivityLogItem[]>([])
  const [categoryFilter, setCategoryFilter] = useState<'all' | LogCategory>('all')
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [isProcessing, setIsProcessing] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const actionSeqRef = useRef(0)
  const activeAbortRef = useRef<AbortController | null>(null)

  const logs = useMemo(() => {
    const rawList = externalLogs ?? internalLogs
    return rawList.map((item, index) => {
      const cat: LogCategory = VALID_CATEGORIES.has(item.category) ? item.category : 'sistem'
      return {
        ...item,
        id: normalizeCleanText(item.id) || `LOG-${String(index + 1).padStart(3, '0')}`,
        timestamp: normalizeCleanText(item.timestamp) || formatNow(),
        actor: normalizeCleanText(item.actor) || normalizeCleanText(session?.username) || 'user',
        role: normalizeCleanText(item.role) || normalizeCleanText(session?.role) || 'user',
        category: cat,
        action: normalizeCleanText(item.action) || 'Aktivitas Sistem',
        detail: normalizeCleanText(item.detail),
      }
    })
  }, [externalLogs, internalLogs, session?.username, session?.role])

  // Bekukan input keyboard & mouse saat pembaruan log berjalan
  useEffect(() => {
    if (!active || !isProcessing) return

    const freezeEvent = (ev: Event) => {
      ev.preventDefault()
      ev.stopPropagation()
      if ('stopImmediatePropagation' in ev && typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation()
      }
    }

    const inputEvents: Array<keyof WindowEventMap> = [
      'keydown',
      'keypress',
      'keyup',
      'pointerdown',
      'mousedown',
      'click',
      'dblclick',
      'contextmenu',
      'wheel',
    ]

    for (const evtName of inputEvents) {
      window.addEventListener(evtName, freezeEvent, { capture: true, passive: false })
    }

    return () => {
      for (const evtName of inputEvents) {
        window.removeEventListener(evtName, freezeEvent, { capture: true })
      }
    }
  }, [active, isProcessing])

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort()
    }
  }, [])

  // Expose helper sinkronisasi log internal bila diperlukan oleh pemanggil
  useEffect(() => {
    if (!onAddLog && !onResetLogs) return
  }, [onAddLog, onResetLogs])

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

  useEffect(() => {
    setCurrentPage(1)
  }, [categoryFilter, search])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE
    return filteredLogs.slice(start, start + PAGE_SIZE)
  }, [filteredLogs, safePage])

  // Menjaga helper eksekusi asinkron tetap siap jika dipicu lewat callback
  async function runLogTask(taskFn: () => void) {
    if (isProcessing) return
    const seq = ++actionSeqRef.current
    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller

    setErrorMsg('')
    setIsProcessing(true)

    try {
      await runWithTimeout(
        (signal) =>
          new Promise<void>((resolve, reject) => {
            if (signal.aborted) {
              reject(new DOMException('Proses dibatalkan.', 'AbortError'))
              return
            }
            const timer = window.setTimeout(() => {
              resolve()
            }, LOG_ACTION_DELAY_MS)

            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                reject(new DOMException('Proses dibatalkan.', 'AbortError'))
              },
              { once: true }
            )
          }),
        LOG_TIMEOUT_MS,
        controller.signal
      )

      if (seq !== actionSeqRef.current) return
      taskFn()
      if (!onAddLog && !onResetLogs) {
        setInternalLogs((prev) => prev)
      }
    } catch (err) {
      if (seq !== actionSeqRef.current) return
      const errObj = err instanceof Error ? err : new Error(String(err))
      if (errObj.name === 'AbortError') return
      setErrorMsg(errObj.message || 'Gagal memperbarui log aktivitas.')
    } finally {
      if (seq === actionSeqRef.current) {
        setIsProcessing(false)
      }
    }
  }

  void runLogTask

  const startIndex = filteredLogs.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1
  const endIndex = Math.min(safePage * PAGE_SIZE, filteredLogs.length)

  return (
    <section id="log-aktivitas" className={active ? 'on' : undefined} style={{ position: 'relative' }}>
      <style>{`
        @keyframes logSpinnerSpin {
          to { transform: rotate(360deg); }
        }
      `}</style>

      {/* Kartu Loading Konvensional di Tengah Layar */}
      {active && isProcessing && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.16)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              background: 'var(--card, #ffffff)',
              color: 'var(--fg, #0f172a)',
              border: '1px solid var(--bd, #e2e8f0)',
              borderRadius: 6,
              padding: '14px 20px',
              boxShadow: '0 10px 25px rgba(15, 23, 42, 0.14)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 18,
                height: 18,
                borderRadius: '50%',
                border: '2.5px solid rgba(37, 99, 235, 0.2)',
                borderTopColor: 'var(--ac, #2563eb)',
                animation: 'logSpinnerSpin 0.75s linear infinite',
                flexShrink: 0,
              }}
            />
            <span style={{ fontSize: 13, fontWeight: 500 }}>Memperbarui log aktivitas...</span>
          </div>
        </div>
      )}

      <fieldset
        disabled={isProcessing}
        style={{ border: 'none', margin: 0, padding: 0, minInlineSize: 'auto' }}
      >
        <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1>Log Aktivitas</h1>
            <div className="sub">
              Riwayat aktivitas sistem &amp; pengguna aplikasi (maksimal {PAGE_SIZE} baris per halaman).
            </div>
          </div>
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
                    onClick={() => setCategoryFilter(key)}
                  >
                    {label} ({categoryCounts[key]})
                  </button>
                )
              })}
            </div>

            <input
              type="search"
              placeholder="Cari aksi, user, atau detail..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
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
                {paginatedLogs.length === 0 ? (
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
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '2px 8px',
                              borderRadius: 4,
                              fontSize: 11,
                              fontWeight: 600,
                              color: badge.color,
                              background: badge.bg,
                              border: `1px solid ${badge.border}`,
                            }}
                          >
                            {badge.label}
                          </span>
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
                Prev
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
                Next
              </button>
            </div>
          </div>
        </div>
      </fieldset>
    </section>
  )
}