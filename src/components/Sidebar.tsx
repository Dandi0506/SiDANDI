import { useEffect, useState } from 'react'
import { goTo, isUnderDevelopmentPage } from '../router'
import type { Page } from '../router'
import { normalizeCleanText } from '../utils'
import { IconLogout, IconMoon, IconSun } from './ActionIcons'
import type { AuthSession, UserRole } from './LoginPage'
import type { CompanyMembership } from '../companyContext'

export interface SidebarDocOption {
  id: string
  targetPage: Page
  label: string
  hint: string
}

interface SidebarProps {
  page: Page
  session?: AuthSession | null
  effectiveRole?: UserRole | null
  canManage?: boolean
  memberships?: CompanyMembership[]
  activeCompanyId?: string
  elevatedUntil?: string | null
  onSwitchCompany?: (companyId: string) => void
  onLogout?: () => void
  onSelectDocMenu?: (option: SidebarDocOption) => void
}

type NavItemId = Exclude<
  Page,
  | 'online-users'
  | 'buat-akun'
  | 'keamanan-auth'
  | 'profil'
  | 'dokumen-cv'
  | 'dokumen-referensi'
  | 'dokumen-pq'
  | 'dokumen-invoice'
>

const VALID_ROLES: ReadonlySet<UserRole> = new Set(['dev', 'admin', 'user'])

const DOC_PAGES: ReadonlySet<Page> = new Set([
  'dokumen',
  'dokumen-cv',
  'dokumen-referensi',
  'dokumen-pq',
  'dokumen-invoice',
])

const OPERATIONAL_ITEMS: { id: NavItemId; label: string; hint: string }[] = [
  { id: 'dashboard', label: 'Dashboard', hint: 'Ringkasan operasional & antrean tindakan' },
  { id: 'pegawai', label: 'Data Pegawai', hint: 'Data pegawai / tenaga ahli & SKK' },
  { id: 'proyek', label: 'Data Proyek', hint: 'Daftar pekerjaan' },
  { id: 'timesheet', label: 'Timesheet', hint: 'Catatan waktu kerja' },
]

const DOCUMENT_ITEMS: { id: NavItemId; label: string; hint: string }[] = [
  { id: 'dokumen', label: 'Buat Dokumen', hint: 'Menu per jenis dokumen' },
  { id: 'arsip', label: 'Arsip', hint: 'Arsip dokumen & permintaan akses' },
]

const SYSTEM_ITEMS: { id: NavItemId; label: string; hint: string }[] = [
  { id: 'ai-assistant', label: 'Asisten AI', hint: 'Bantu draf & cek data' },
  { id: 'log-aktivitas', label: 'Log Aktivitas', hint: 'Riwayat aktivitas' },
]

const DOKUMEN_SUB_ITEMS: SidebarDocOption[] = [
  {
    id: 'sub-cv',
    targetPage: 'dokumen-cv',
    label: 'CV',
    hint: 'Susun CV tenaga ahli',
  },
  {
    id: 'sub-referensi',
    targetPage: 'dokumen-referensi',
    label: 'Referensi',
    hint: 'Surat referensi & data SKK',
  },
  {
    id: 'sub-pq',
    targetPage: 'dokumen-pq',
    label: 'PQ',
    hint: 'Dokumen kualifikasi tender',
  },
  {
    id: 'sub-invoice',
    targetPage: 'dokumen-invoice',
    label: 'Invoice',
    hint: 'Kwitansi, slip gaji & keuangan',
  },
  {
    id: 'sub-semua',
    targetPage: 'dokumen',
    label: 'Semua Dokumen',
    hint: 'Buat berbagai jenis dokumen',
  },
]

function NavIcon({ id }: { id: Page }) {
  switch (id) {
    case 'dashboard':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </svg>
      )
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
    case 'arsip':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <polyline points="21 8 21 21 3 21 3 8" />
          <rect x="1" y="3" width="22" height="5" rx="1" />
          <line x1="10" y1="12" x2="14" y2="12" />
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
    case 'keamanan-auth':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      )
    case 'dev-console':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      )
    case 'profil':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <circle cx="12" cy="8" r="4" />
          <path d="M20 21a8 8 0 0 0-16 0" />
        </svg>
      )
  }
}


function MenuLink({
  id,
  label,
  hint,
  active,
  onClick,
}: {
  id: Page
  label: string
  hint: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      title={hint}
      aria-current={active ? 'page' : undefined}
      className={`sb-link${active ? ' on' : ''}`}
      onClick={onClick}
    >
      <NavIcon id={id} />
      <span className="sb-text">{label}</span>
    </button>
  )
}

function formatRoleDisplay(role: UserRole | null): string {
  if (role === 'dev') return 'Developer'
  if (role === 'admin') return 'Administrator'
  if (role === 'user') return 'Operator'
  return '-'
}

function formatElevatedTimeLabel(elevatedUntil?: string | null): string {
  if (!elevatedUntil) return ''
  const dt = new Date(elevatedUntil)
  if (!Number.isFinite(dt.getTime()) || dt.getTime() <= Date.now()) return ''
  try {
    return new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' }).format(dt)
  } catch {
    return ''
  }
}

export function Sidebar({
  page,
  session,
  effectiveRole,
  canManage: canManageProp,
  memberships = [],
  activeCompanyId = '',
  elevatedUntil,
  onSwitchCompany,
  onLogout,
  onSelectDocMenu,
}: SidebarProps) {
  const validBaseRole: UserRole | null = session && VALID_ROLES.has(session.role) ? session.role : null
  const activeRole: UserRole | null =
    effectiveRole && VALID_ROLES.has(effectiveRole) ? effectiveRole : validBaseRole
  const canMonitor =
    typeof canManageProp === 'boolean'
      ? canManageProp
      : activeRole === 'dev' || activeRole === 'admin'
  const isDev = validBaseRole === 'dev'
  const isAnyDocPage = DOC_PAGES.has(page)
  const activeCompany = memberships.find((m) => m.companyId === activeCompanyId) ?? memberships[0] ?? null
  const elevatedTimeLabel = formatElevatedTimeLabel(elevatedUntil)

  // null = ikuti halaman aktif (terbuka saat berada di halaman dokumen); true/false = pilihan manual
  const [docManual, setDocManual] = useState<boolean | null>(null)
  const docOpen = docManual ?? isAnyDocPage
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [navErrorMsg, setNavErrorMsg] = useState('')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const attr = document.documentElement.dataset.theme
      if (attr === 'light' || attr === 'dark') return attr
      const saved = localStorage.getItem('sidandi_theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // Abaikan
    }
    return 'light'
  })

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('sidandi_theme', next)
    } catch {
      // Abaikan
    }
  }

  useEffect(() => {
    if (!mobileMenuOpen) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setMobileMenuOpen(false)
      }
    }
    const onDocPointerDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null
      if (target && !target.closest('.sidebar')) {
        setMobileMenuOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onDocPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onDocPointerDown)
    }
  }, [mobileMenuOpen])

  const handleNavigatePage = (target: Page) => {
    if (!isDev && isUnderDevelopmentPage(target)) {
      setNavErrorMsg('Fitur ini sedang disiapkan dan belum tersedia untuk akun Anda.')
      return
    }
    if (
      (target === 'online-users' && !canMonitor) ||
      ((target === 'buat-akun' || target === 'keamanan-auth' || target === 'dev-console') && !isDev)
    ) {
      setNavErrorMsg('Akses halaman tidak sesuai dengan peran aktif Anda.')
      return
    }
    setNavErrorMsg('')
    setMobileMenuOpen(false)
    if (page !== target) goTo(target)
  }

  const handleSelectSubOption = (opt: SidebarDocOption) => {
    if (!isDev && isUnderDevelopmentPage(opt.targetPage)) {
      setNavErrorMsg('Fitur ini sedang disiapkan dan belum tersedia untuk akun Anda.')
      return
    }
    setNavErrorMsg('')
    setMobileMenuOpen(false)
    if (onSelectDocMenu) {
      onSelectDocMenu(opt)
    } else if (page !== opt.targetPage) {
      goTo(opt.targetPage)
    }
  }

  const cleanUsername = normalizeCleanText(session?.username)

  return (
    <aside className={`sidebar noprint${mobileMenuOpen ? ' mobile-open' : ''}`}>
      <div className="sb-brand">
        <div className="sb-logo" aria-hidden="true">
          <img src="/logo-mark.svg" alt="SiDANDI" className="sb-logo-img" />
        </div>
        <div className="sb-brand-meta">
          <div className="sb-name">SiDANDI</div>
          <div className="sb-tag">Dokumen &amp; Administrasi</div>
        </div>
        <div className="sb-mobile-actions">
          {page !== 'arsip' && (
            <button
              type="button"
              className="btn o sb-mobile-arsip-btn"
              onClick={() => handleNavigatePage('arsip')}
            >
              Arsip
            </button>
          )}
          <button
            type="button"
            className="btn o icon sb-mobile-toggle"
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
            onClick={() => setMobileMenuOpen((v) => !v)}
          >
            {mobileMenuOpen ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {activeCompany && (
        <div className="sb-company-box">
          <div
            className="sb-company-rail-badge"
            title={`${activeCompany.code} — ${activeCompany.name}`}
            aria-hidden="true"
          >
            {activeCompany.code}
          </div>
          <div className="sb-company-full">
            {memberships.length > 1 && onSwitchCompany ? (
              <label style={{ margin: 0 }}>
                <span className="sb-company-label">Perusahaan Aktif</span>
                <select
                  className="sb-company-select"
                  aria-label="Pilih Perusahaan Aktif"
                  title={`${activeCompany.code} — ${activeCompany.name}`}
                  value={activeCompany.companyId}
                  onChange={(e) => onSwitchCompany(e.target.value)}
                >
                  {memberships.map((m) => (
                    <option key={m.companyId} value={m.companyId} title={`${m.code} — ${m.name}`}>
                      {m.code} — {m.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="sb-company-single" title={`${activeCompany.code} — ${activeCompany.name}`}>
                <span className="bd b" style={{ fontSize: 10.5, padding: '2px 7px' }}>
                  {activeCompany.code}
                </span>
                <span className="sb-company-name" title={activeCompany.name}>
                  {activeCompany.name}
                </span>
              </div>
            )}
            <div className="sb-company-meta">
              <span>
                Peran: <b>{formatRoleDisplay(activeRole)}</b>
              </span>
              {elevatedTimeLabel && (
                <span className="bd b" style={{ fontSize: 10, padding: '1px 6px' }}>
                  Admin Sementara s/d {elevatedTimeLabel}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      <nav className="sb-nav" aria-label="Navigasi utama">
        {navErrorMsg && (
          <div role="alert" className="alert err sb-error">
            {navErrorMsg}
          </div>
        )}
        <div className="sb-label">Operasional</div>
        {OPERATIONAL_ITEMS.map((item) => (
          <MenuLink
            key={item.id}
            id={item.id}
            label={item.label}
            hint={item.hint}
            active={page === item.id}
            onClick={() => handleNavigatePage(item.id)}
          />
        ))}

        <div className="sb-label">Dokumen &amp; Arsip</div>
        {DOCUMENT_ITEMS.map((item) => {
          if (item.id === 'dokumen') {
            return (
              <div key={item.id}>
                <button
                  type="button"
                  title={item.hint}
                  aria-expanded={docOpen}
                  aria-controls="sidebar-dokumen-submenu"
                  aria-current={isAnyDocPage ? 'page' : undefined}
                  className={`sb-link${isAnyDocPage ? ' on' : ''}`}
                  onClick={() => setDocManual(!docOpen)}
                >
                  <NavIcon id={item.id} />
                  <span className="sb-text">{item.label}</span>
                  <svg
                    className={`sb-chev${docOpen ? ' open' : ''}`}
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    aria-hidden="true"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
                {docOpen && (
                  <div id="sidebar-dokumen-submenu" className="sb-sub" role="group" aria-label="Submenu Buat Dokumen">
                    {DOKUMEN_SUB_ITEMS.map((sub) => {
                      const lockedUnderDev = !isDev && isUnderDevelopmentPage(sub.targetPage)
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          title={lockedUnderDev ? 'Segera hadir untuk akun perusahaan' : sub.hint}
                          aria-current={page === sub.targetPage ? 'page' : undefined}
                          disabled={lockedUnderDev}
                          className={`sb-sublink${page === sub.targetPage ? ' on' : ''}${lockedUnderDev ? ' is-soon' : ''}`}
                          onClick={() => handleSelectSubOption(sub)}
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
                        >
                          <span>{sub.label}</span>
                          {lockedUnderDev && (
                            <span className="sb-soon-pill">Segera</span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          }
          return (
            <MenuLink
              key={item.id}
              id={item.id}
              label={item.label}
              hint={item.hint}
              active={page === item.id}
              onClick={() => handleNavigatePage(item.id)}
            />
          )
        })}

        <div className="sb-label">Sistem &amp; Asisten</div>
        {SYSTEM_ITEMS.map((item) => {
          const lockedUnderDev = !isDev && isUnderDevelopmentPage(item.id)
          if (lockedUnderDev) {
            return (
              <button
                key={item.id}
                type="button"
                disabled
                title="Fitur ini sedang disiapkan untuk rilis berikutnya"
                className="sb-link is-soon"
                style={{ opacity: 0.62, cursor: 'not-allowed' }}
              >
                <NavIcon id={item.id} />
                <span className="sb-text">{item.label}</span>
                <span className="sb-soon-pill">Segera</span>
              </button>
            )
          }
          return (
            <MenuLink
              key={item.id}
              id={item.id}
              label={item.label}
              hint={item.hint}
              active={page === item.id}
              onClick={() => handleNavigatePage(item.id)}
            />
          )
        })}

        {canMonitor && (
          <>
            <div className="sb-label">Monitoring</div>
            <MenuLink
              id="online-users"
              label="User Online"
              hint="Sesi aktif"
              active={page === 'online-users'}
              onClick={() => handleNavigatePage('online-users')}
            />
          </>
        )}
        {isDev && (
          <>
            <div className="sb-label">Developer</div>
            <MenuLink
              id="buat-akun"
              label="Buat Akun"
              hint="Registrasi user dan role"
              active={page === 'buat-akun'}
              onClick={() => handleNavigatePage('buat-akun')}
            />
            <MenuLink
              id="keamanan-auth"
              label="Keamanan Auth"
              hint="Kebijakan 2FA & perangkat terpercaya"
              active={page === 'keamanan-auth'}
              onClick={() => handleNavigatePage('keamanan-auth')}
            />
            <MenuLink
              id="dev-console"
              label="Developer Console"
              hint="Pusat kendali & diagnostik sistem"
              active={page === 'dev-console'}
              onClick={() => handleNavigatePage('dev-console')}
            />
          </>
        )}

        <div className="sb-label sb-label-akun">
          <span className="sb-label-text">Akun</span>
          <button
            type="button"
            className="btn o icon"
            style={{ width: 26, minWidth: 26, height: 26, minHeight: 26, borderRadius: 7 }}
            data-tip={theme === 'dark' ? 'Mode Terang' : 'Mode Gelap'}
            aria-label={theme === 'dark' ? 'Beralih ke Mode Terang' : 'Beralih ke Mode Gelap'}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? <IconSun size={13} /> : <IconMoon size={13} />}
          </button>
        </div>
        <MenuLink
          id="profil"
          label={cleanUsername ? `Profil (${cleanUsername})` : 'Profil'}
          hint="Informasi akun & edit profil"
          active={page === 'profil'}
          onClick={() => handleNavigatePage('profil')}
        />
        {onLogout && (
          <button
            type="button"
            className="sb-link sb-logout-nav"
            title="Keluar dari SiDANDI"
            onClick={() => {
              setMobileMenuOpen(false)
              onLogout()
            }}
          >
            <IconLogout size={16} />
            <span className="sb-text">Keluar</span>
          </button>
        )}
      </nav>
    </aside>
  )
}
