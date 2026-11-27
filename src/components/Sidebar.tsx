import { useEffect, useState } from 'react'
import { goTo } from '../router'
import type { Page } from '../router'
import type { AuthSession } from './LoginPage'

export interface SidebarDocOption {
  id: string
  targetPage: Page
  label: string
  hint: string
}

interface SidebarProps {
  page: Page
  session?: AuthSession | null
  onLogout?: () => void
  onSelectDocMenu?: (option: SidebarDocOption) => void
}

type NavItemId = Exclude<
  Page,
  | 'online-users'
  | 'buat-akun'
  | 'dokumen-cv'
  | 'dokumen-referensi'
  | 'dokumen-pq'
  | 'dokumen-invoice'
>

const DOC_PAGES: Page[] = [
  'dokumen',
  'dokumen-cv',
  'dokumen-referensi',
  'dokumen-pq',
  'dokumen-invoice',
]

const BASE_ITEMS: { id: NavItemId; label: string; hint: string }[] = [
  { id: 'pegawai', label: 'Data Pegawai', hint: 'Personil & SKK' },
  { id: 'proyek', label: 'Data Proyek', hint: 'Daftar pekerjaan' },
  { id: 'dokumen', label: 'Generate Dokumen', hint: 'Menu per jenis dokumen' },
  { id: 'timesheet', label: 'Timesheet', hint: 'Rekap waktu kerja' },
  { id: 'ai-assistant', label: 'AI Assistant', hint: 'Asisten draf & cek data' },
  { id: 'log-aktivitas', label: 'Log Aktivitas', hint: 'Riwayat aksi' },
]

const DOKUMEN_SUB_ITEMS: SidebarDocOption[] = [
  {
    id: 'sub-cv',
    targetPage: 'dokumen-cv',
    label: 'CV',
    hint: 'Halaman khusus CV tenaga ahli',
  },
  {
    id: 'sub-referensi',
    targetPage: 'dokumen-referensi',
    label: 'Referensi',
    hint: 'Halaman khusus SKK & referensi',
  },
  {
    id: 'sub-pq',
    targetPage: 'dokumen-pq',
    label: 'PQ',
    hint: 'Halaman khusus prakualifikasi',
  },
  {
    id: 'sub-invoice',
    targetPage: 'dokumen-invoice',
    label: 'Invoice',
    hint: 'Halaman khusus invoice & excel',
  },
  {
    id: 'sub-semua',
    targetPage: 'dokumen',
    label: 'Semua Dokumen',
    hint: 'Halaman utama generate dokumen',
  },
]

function NavIcon({ id }: { id: Page }) {
  switch (id) {
    case 'pegawai':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      )
    case 'proyek':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
        </svg>
      )
    case 'dokumen':
    case 'dokumen-cv':
    case 'dokumen-referensi':
    case 'dokumen-pq':
    case 'dokumen-invoice':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <path d="M12 18v-6" />
          <path d="M9.5 15.5 12 18l2.5-2.5" />
        </svg>
      )
    case 'timesheet':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15.5 14" />
        </svg>
      )
    case 'ai-assistant':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
          <path d="M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9L19 16z" />
        </svg>
      )
    case 'log-aktivitas':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <line x1="8" y1="6" x2="21" y2="6" />
          <line x1="8" y1="12" x2="21" y2="12" />
          <line x1="8" y1="18" x2="21" y2="18" />
          <circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'online-users':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <circle cx="19" cy="11" r="2.2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'buat-akun':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <line x1="19" y1="8" x2="19" y2="14" />
          <line x1="22" y1="11" x2="16" y2="11" />
        </svg>
      )
  }
}

export function Sidebar({ page, session, onLogout, onSelectDocMenu }: SidebarProps) {
  const canMonitor = session?.role === 'dev' || session?.role === 'admin'
  const isDev = session?.role === 'dev'
  const isAnyDocPage = DOC_PAGES.includes(page)
  const [docDropdownOpen, setDocDropdownOpen] = useState<boolean>(() => isAnyDocPage)

  useEffect(() => {
    if (isAnyDocPage) {
      setDocDropdownOpen(true)
    }
  }, [isAnyDocPage])

  const handleSelectSubOption = (opt: SidebarDocOption) => {
    goTo(opt.targetPage)
    onSelectDocMenu?.(opt)
  }

  return (
    <aside
      className="sidebar noprint"
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 16,
      }}
    >
      <style>{`
        .sidandi-nav-btn {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 10px;
          text-align: left;
          padding: 9px 11px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: transparent;
          color: inherit;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .sidandi-nav-btn:hover {
          background: rgba(148, 163, 184, 0.09);
          border-color: rgba(148, 163, 184, 0.16);
        }
        .sidandi-nav-btn.on {
          background: rgba(52, 211, 153, 0.14);
          border-color: rgba(52, 211, 153, 0.36);
          color: #6ee7b7;
          font-weight: 600;
        }
        .sidandi-nav-label-wrap {
          display: flex;
          flex-direction: column;
          min-width: 0;
          flex: 1;
        }
        .sidandi-nav-title {
          font-size: 13.5px;
          line-height: 1.25;
        }
        .sidandi-nav-hint {
          font-size: 11px;
          color: #94a3b8;
          line-height: 1.2;
          margin-top: 2px;
        }
        .sidandi-chevron {
          flex-shrink: 0;
          color: #94a3b8;
          transition: transform 0.18s ease;
        }
        .sidandi-chevron.open {
          transform: rotate(180deg);
          color: #6ee7b7;
        }
        .sidandi-submenu {
          display: flex;
          flex-direction: column;
          gap: 3px;
          margin: 4px 0 4px 14px;
          padding-left: 10px;
          border-left: 1px solid rgba(148, 163, 184, 0.22);
        }
        .sidandi-sub-btn {
          width: 100%;
          min-height: 36px;
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          justify-content: center;
          padding: 6px 10px;
          border-radius: 8px;
          border: 1px solid transparent;
          background: transparent;
          color: #cbd5e1;
          cursor: pointer;
          text-align: left;
          transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
        }
        .sidandi-sub-btn:hover {
          background: rgba(148, 163, 184, 0.09);
          color: #f8fafc;
        }
        .sidandi-sub-btn.on {
          background: rgba(52, 211, 153, 0.12);
          border-color: rgba(52, 211, 153, 0.3);
          color: #6ee7b7;
        }
        .sidandi-sub-title {
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1.25;
        }
        .sidandi-sub-hint {
          font-size: 10.5px;
          color: #94a3b8;
          line-height: 1.2;
          margin-top: 1px;
        }
        .sidandi-section-label {
          font-size: 10.5px;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: #64748b;
          padding: 0 10px;
          margin-bottom: 4px;
        }
        .sidandi-logout-btn {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 8px 12px;
          border-radius: 10px;
          border: 1px solid rgba(248, 113, 113, 0.28);
          background: rgba(239, 68, 68, 0.1);
          color: #fca5a5;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
      `}</style>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div
          className="brand"
          style={{
            alignItems: 'center',
            gap: 11,
            paddingBottom: 12,
            borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          }}
        >
          <div
            className="logo"
            aria-hidden="true"
            style={{
              width: 38,
              height: 38,
              borderRadius: 11,
              display: 'grid',
              placeItems: 'center',
              background: 'rgba(52, 211, 153, 0.14)',
              border: '1px solid rgba(52, 211, 153, 0.32)',
              color: '#34d399',
              flexShrink: 0,
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.25 }}>
            <span style={{ fontWeight: 800, letterSpacing: '-0.01em' }}>SiDANDI</span>
            <span style={{ fontSize: 11.5, fontWeight: 400, color: '#9AA7BD', lineHeight: 1.3 }}>
              Sistem Informasi Dokumen dan Administrasi
            </span>
          </div>
        </div>

        <nav className="nav" aria-label="Navigasi utama" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="sidandi-section-label">Menu Utama</div>

          {BASE_ITEMS.map((item) => {
            const isActive = page === item.id

            if (item.id === 'dokumen') {
              return (
                <div key={item.id} style={{ display: 'flex', flexDirection: 'column' }}>
                  <button
                    type="button"
                    aria-expanded={docDropdownOpen}
                    aria-controls="sidebar-dokumen-submenu"
                    aria-current={isAnyDocPage ? 'page' : undefined}
                    className={`sidandi-nav-btn ${isAnyDocPage ? 'on' : ''}`}
                    onClick={() => setDocDropdownOpen((prev) => !prev)}
                  >
                    <NavIcon id={item.id} />
                    <span className="sidandi-nav-label-wrap">
                      <span className="sidandi-nav-title">{item.label}</span>
                      <span className="sidandi-nav-hint">{item.hint}</span>
                    </span>
                    <svg
                      className={`sidandi-chevron ${docDropdownOpen ? 'open' : ''}`}
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>

                  {docDropdownOpen && (
                    <div
                      id="sidebar-dokumen-submenu"
                      className="sidandi-submenu"
                      role="group"
                      aria-label="Submenu Generate Dokumen"
                    >
                      {DOKUMEN_SUB_ITEMS.map((sub) => {
                        const isSubActive = page === sub.targetPage
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            className={`sidandi-sub-btn ${isSubActive ? 'on' : ''}`}
                            onClick={() => handleSelectSubOption(sub)}
                          >
                            <span className="sidandi-sub-title">{sub.label}</span>
                            <span className="sidandi-sub-hint">{sub.hint}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            }

            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                className={`sidandi-nav-btn ${isActive ? 'on' : ''}`}
                onClick={() => goTo(item.id)}
              >
                <NavIcon id={item.id} />
                <span className="sidandi-nav-label-wrap">
                  <span className="sidandi-nav-title">{item.label}</span>
                  <span className="sidandi-nav-hint">{item.hint}</span>
                </span>
              </button>
            )
          })}

          {canMonitor && (
            <>
              <div className="sidandi-section-label" style={{ marginTop: 10 }}>
                Monitoring
              </div>
              <button
                type="button"
                aria-current={page === 'online-users' ? 'page' : undefined}
                className={`sidandi-nav-btn ${page === 'online-users' ? 'on' : ''}`}
                onClick={() => goTo('online-users')}
              >
                <NavIcon id="online-users" />
                <span className="sidandi-nav-label-wrap">
                  <span className="sidandi-nav-title">User Online</span>
                  <span className="sidandi-nav-hint">Sesi aktif di LAN</span>
                </span>
              </button>
            </>
          )}

          {isDev && (
            <>
              <div className="sidandi-section-label" style={{ marginTop: 10 }}>
                Developer
              </div>
              <button
                type="button"
                aria-current={page === 'buat-akun' ? 'page' : undefined}
                className={`sidandi-nav-btn ${page === 'buat-akun' ? 'on' : ''}`}
                onClick={() => goTo('buat-akun')}
              >
                <NavIcon id="buat-akun" />
                <span className="sidandi-nav-label-wrap">
                  <span className="sidandi-nav-title">Buat Akun</span>
                  <span className="sidandi-nav-hint">Registrasi user &amp; role</span>
                </span>
              </button>
            </>
          )}
        </nav>
      </div>

      {session && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(148, 163, 184, 0.14)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            fontSize: 12,
          }}
        >
          <div>
            <div style={{ fontWeight: 700, color: '#f1f5f9' }}>{session.username}</div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>Role: {session.role}</div>
          </div>
          {onLogout && (
            <button type="button" onClick={onLogout} className="sidandi-logout-btn">
              Logout
            </button>
          )}
        </div>
      )}
    </aside>
  )
}