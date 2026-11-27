import { useEffect, useMemo, useState } from 'react'
import type { AuthSession } from '../components/LoginPage'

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

const INITIAL_DUMMY_LOGS: ActivityLogItem[] = [
  {
    id: 'LOG-001',
    timestamp: '2026-11-26 09:05:12',
    actor: 'admin',
    role: 'admin',
    category: 'dokumen',
    action: 'Generate & Preview Dokumen SKK',
    detail: 'Menghasilkan draf dokumen personil dari data referensi proyek pengawasan.',
  },
  {
    id: 'LOG-002',
    timestamp: '2026-11-26 08:48:30',
    actor: 'dev',
    role: 'dev',
    category: 'sistem',
    action: 'Cek Koneksi Preview Server Lokal',
    detail: 'Verifikasi layanan pratinjau dokumen di jaringan lokal (LAN) berjalan normal.',
  },
  {
    id: 'LOG-003',
    timestamp: '2026-11-26 08:20:04',
    actor: 'user',
    role: 'user',
    category: 'pegawai',
    action: 'Perbarui Data Personil',
    detail: 'Menambahkan catatan masa berlaku sertifikat/SKK tenaga ahli pengawas.',
  },
  {
    id: 'LOG-004',
    timestamp: '2026-11-25 16:40:19',
    actor: 'admin',
    role: 'admin',
    category: 'proyek',
    action: 'Pilih Proyek Aktif',
    detail: 'Mengalihkan konteks proyek aktif ke modul Generate Dokumen.',
  },
  {
    id: 'LOG-005',
    timestamp: '2026-11-25 15:12:55',
    actor: 'user',
    role: 'user',
    category: 'dokumen',
    action: 'Ekspor Batch Dokumen (.docx)',
    detail: 'Mengunduh paket dokumen administrasi proyek (data dummy uji coba).',
  },
]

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
  const [internalLogs, setInternalLogs] = useState<ActivityLogItem[]>(INITIAL_DUMMY_LOGS)
  const [categoryFilter, setCategoryFilter] = useState<'all' | LogCategory>('all')
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)

  const logs = externalLogs ?? internalLogs

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase()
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

  function handleAddDummyLog() {
    const payload: AddLogPayload = {
      actor: session?.username || 'admin',
      role: session?.role || 'admin',
      category: 'dokumen',
      action: 'Uji Coba Aktivitas Dummy',
      detail: 'Entri log simulasi ditambahkan secara lokal untuk pengujian tampilan.',
    }

    if (onAddLog) {
      onAddLog(payload)
      setCurrentPage(1)
      return
    }

    const nextNum = internalLogs.length + 1
    const newItem: ActivityLogItem = {
      id: `LOG-${String(nextNum).padStart(3, '0')}`,
      timestamp: formatNow(),
      actor: payload.actor || 'admin',
      role: payload.role || 'admin',
      category: payload.category,
      action: payload.action,
      detail: payload.detail,
    }
    setInternalLogs((prev) => [newItem, ...prev])
    setCurrentPage(1)
  }

  function handleResetDummy() {
    if (onResetLogs) {
      onResetLogs()
    } else {
      setInternalLogs(INITIAL_DUMMY_LOGS)
    }
    setCategoryFilter('all')
    setSearch('')
    setCurrentPage(1)
  }

  const startIndex = filteredLogs.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1
  const endIndex = Math.min(safePage * PAGE_SIZE, filteredLogs.length)

  return (
    <section id="log-aktivitas" className={active ? 'on' : undefined}>
      <div className="head" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Log Aktivitas</h1>
          <div className="sub">
            Riwayat aktivitas sistem &amp; pengguna aplikasi (maksimal {PAGE_SIZE} baris per halaman).
          </div>
        </div>

        <div className="row noprint" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            style={{ padding: '7px 12px', fontSize: 12.5, minHeight: 'auto' }}
            onClick={handleAddDummyLog}
          >
            + Tambah Log Dummy
          </button>
          <button
            type="button"
            className="btn o"
            style={{ padding: '7px 12px', fontSize: 12.5, minHeight: 'auto' }}
            onClick={handleResetDummy}
          >
            Reset Dummy
          </button>
        </div>
      </div>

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
                  {label}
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
                    Tidak ada data log yang cocok dengan filter.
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
                            borderRadius: 999,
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
    </section>
  )
}