import { useMemo, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'

export type UserRole = 'dev' | 'admin' | 'user'

export interface AuthSession {
  username: string
  role: UserRole
  token: string
}

interface CustomStoredAccount {
  id?: string
  username: string
  password: string
  role: UserRole
  namaLengkap?: string
}

interface LoginPageProps {
  onLoginSuccess: (session: AuthSession) => void
}

const STORAGE_ACCOUNTS_KEY = 'sidandi_custom_accounts_v1'

const INTERNAL_ACCOUNTS: Record<
  string,
  {
    password: string
    role: UserRole
    token: string
    label: string
    desc: string
  }
> = {
  dev: {
    password: 'dev123',
    role: 'dev',
    token: 'SIDANDI_DEV_TOKEN_2026',
    label: 'Developer',
    desc: 'Akses penuh & debug sistem',
  },
  admin: {
    password: 'admin123',
    role: 'admin',
    token: 'SIDANDI_ADMIN_TOKEN_2026',
    label: 'Administrator',
    desc: 'Kelola template & rekap data',
  },
  user: {
    password: 'user123',
    role: 'user',
    token: 'SIDANDI_USER_TOKEN_2026',
    label: 'Operator',
    desc: 'Input data, preview & cetak',
  },
}

const ROLE_META: Record<UserRole, { label: string; desc: string }> = {
  dev: { label: 'Developer', desc: 'Akses penuh & debug sistem' },
  admin: { label: 'Administrator', desc: 'Kelola template & rekap data' },
  user: { label: 'Operator', desc: 'Input data, preview & cetak' },
}

function getCustomAccountsMap(): Record<
  string,
  {
    password: string
    role: UserRole
    token: string
    label: string
    desc: string
  }
> {
  try {
    const raw = localStorage.getItem(STORAGE_ACCOUNTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return {}

    const map: Record<
      string,
      {
        password: string
        role: UserRole
        token: string
        label: string
        desc: string
      }
    > = {}

    for (const item of parsed as CustomStoredAccount[]) {
      const key = item?.username?.trim().toLowerCase()
      if (!key || !item?.password || !item?.role) continue
      const meta = ROLE_META[item.role] ?? ROLE_META.user
      map[key] = {
        password: item.password,
        role: item.role,
        token: `SIDANDI_${item.role.toUpperCase()}_CUSTOM_${key.toUpperCase()}`,
        label: item.namaLengkap?.trim() || meta.label,
        desc: `Akun kustom (${meta.label})`,
      }
    }

    return map
  } catch {
    return {}
  }
}

function SiDandiLogo() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div
        style={{
          width: 46,
          height: 46,
          borderRadius: 14,
          background: 'linear-gradient(135deg, rgba(16,185,129,0.22), rgba(56,189,248,0.2))',
          border: '1px solid rgba(110, 231, 183, 0.35)',
          display: 'grid',
          placeItems: 'center',
          boxShadow: '0 10px 25px -10px rgba(16, 185, 129, 0.55)',
          flexShrink: 0,
        }}
      >
        <svg
          width="26"
          height="26"
          viewBox="0 0 28 28"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="sidandiGrad" x1="3" y1="3" x2="25" y2="25" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#34D399" />
              <stop offset="100%" stopColor="#38BDF8" />
            </linearGradient>
          </defs>
          <path
            d="M7 4.5C7 3.67157 7.67157 3 8.5 3H16.8787C17.2765 3 17.658 3.15804 17.9393 3.43934L21.5607 7.06066C21.842 7.34196 22 7.7235 22 8.12132V23.5C22 24.3284 21.3284 25 20.5 25H8.5C7.67157 25 7 24.3284 7 23.5V4.5Z"
            stroke="url(#sidandiGrad)"
            strokeWidth="2"
          />
          <path
            d="M17 3.5V7.5C17 8.05228 17.4477 8.5 18 8.5H21.5"
            stroke="url(#sidandiGrad)"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M10.5 13H18.5M10.5 16.5H16.5"
            stroke="#E2E8F0"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="17.8" cy="20.2" r="2.3" fill="#34D399" />
        </svg>
      </div>

      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontSize: 20,
              fontWeight: 800,
              letterSpacing: '-0.02em',
              background: 'linear-gradient(90deg, #F8FAFC 0%, #6EE7B7 55%, #7DD3FC 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
          >
            SiDANDI
          </span>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              padding: '2px 7px',
              borderRadius: 999,
              background: 'rgba(52, 211, 153, 0.14)',
              color: '#6EE7B7',
              border: '1px solid rgba(52, 211, 153, 0.28)',
            }}
          >
            LAN Workspace
          </span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--mut, #94a3b8)', marginTop: 1 }}>
          Sistem Dokumen &amp; Administrasi Terpadu
        </div>
      </div>
    </div>
  )
}

export default function LoginPage({ onLoginSuccess }: LoginPageProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [isShaking, setIsShaking] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [spot, setSpot] = useState({ x: 50, y: 35 })

  const allAccounts = useMemo(() => {
    const customMap = getCustomAccountsMap()
    // Akun internal bawaan tetap tersedia; akun kustom mengisi username baru
    return { ...customMap, ...INTERNAL_ACCOUNTS }
  }, [])

  function triggerError(msg: string) {
    setErrorMsg(msg)
    setIsShaking(false)
    requestAnimationFrame(() => {
      setIsShaking(true)
      setTimeout(() => setIsShaking(false), 380)
    })
  }

  function handleMouseMove(e: MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * 100
    const y = ((e.clientY - rect.top) / rect.height) * 100
    setSpot({ x, y })
  }

  function handleQuickFill(key: 'dev' | 'admin' | 'user') {
    const acc = INTERNAL_ACCOUNTS[key]
    setUsername(key)
    setPassword(acc.password)
    setErrorMsg('')
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (isSubmitting) return

    const cleanUser = username.trim().toLowerCase()
    const account = allAccounts[cleanUser]

    if (!account || account.password !== password) {
      triggerError('Username atau password tidak sesuai.')
      return
    }

    setErrorMsg('')
    setIsSubmitting(true)

    setTimeout(() => {
      onLoginSuccess({
        username: cleanUser,
        role: account.role,
        token: account.token,
      })
      setIsSubmitting(false)
    }, 240)
  }

  const activePreviewRole = allAccounts[username.trim().toLowerCase()]

  return (
    <div
      onMouseMove={handleMouseMove}
      style={{
        position: 'relative',
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
        overflow: 'hidden',
        background: `radial-gradient(240px circle at ${spot.x}% ${spot.y}%, rgba(16, 185, 129, 0.07), transparent 70%), var(--bg, #0b1120)`,
        color: 'var(--fg, #f8fafc)',
      }}
    >
      <style>{`
        @keyframes sidandiShake {
          0%, 100% { transform: translateX(0); }
          20% { transform: translateX(-7px); }
          40% { transform: translateX(7px); }
          60% { transform: translateX(-5px); }
          80% { transform: translateX(5px); }
        }
        .sidandi-shake {
          animation: sidandiShake 0.36s cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
        }
        .sidandi-input {
          width: 100%;
          box-sizing: border-box;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid rgba(148, 163, 184, 0.22);
          background: rgba(15, 23, 42, 0.72);
          color: #f8fafc;
          font-size: 13.5px;
          outline: none;
          transition: border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
        }
        .sidandi-input:focus {
          border-color: #34d399;
          background: rgba(15, 23, 42, 0.95);
          box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.18);
        }
        .sidandi-role-pill {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 2px;
          padding: 8px 10px;
          border-radius: 10px;
          border: 1px solid rgba(148, 163, 184, 0.18);
          background: rgba(30, 41, 59, 0.45);
          color: #e2e8f0;
          cursor: pointer;
          transition: transform 0.14s ease, border-color 0.18s ease, background 0.18s ease;
        }
        .sidandi-role-pill:hover {
          transform: translateY(-1px);
          border-color: rgba(52, 211, 153, 0.55);
          background: rgba(16, 185, 129, 0.12);
        }
        .sidandi-role-pill.active {
          border-color: #34d399;
          background: rgba(16, 185, 129, 0.18);
          box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0.25);
        }
        .sidandi-submit {
          width: 100%;
          padding: 10.5px 14px;
          border: none;
          border-radius: 10px;
          font-size: 14px;
          font-weight: 700;
          color: #06281e;
          background: linear-gradient(135deg, #34d399 0%, #38bdf8 100%);
          cursor: pointer;
          transition: transform 0.15s ease, filter 0.15s ease, box-shadow 0.18s ease;
          box-shadow: 0 10px 24px -10px rgba(52, 211, 153, 0.75);
        }
        .sidandi-submit:hover:not(:disabled) {
          transform: translateY(-1px);
          filter: brightness(1.05);
        }
        .sidandi-submit:active:not(:disabled) {
          transform: translateY(0);
        }
        .sidandi-submit:disabled {
          opacity: 0.7;
          cursor: wait;
        }
      `}</style>

      <div
        className={`card pad ${isShaking ? 'sidandi-shake' : ''}`}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: 420,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          padding: 24,
          borderRadius: 18,
          background: 'rgba(15, 23, 42, 0.82)',
          backdropFilter: 'blur(14px)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
          boxShadow: '0 24px 60px -15px rgba(0, 0, 0, 0.65)',
        }}
      >
        <SiDandiLogo />

        <div
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: 'rgba(30, 41, 59, 0.45)',
            border: '1px solid rgba(148, 163, 184, 0.12)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
            color: '#cbd5e1',
          }}
        >
          <span>
            {activePreviewRole
              ? `Role terdeteksi: ${activePreviewRole.label}`
              : 'Pilih akun cepat di bawah atau ketik manual'}
          </span>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: activePreviewRole ? '#6ee7b7' : '#94a3b8',
            }}
          >
            {activePreviewRole ? activePreviewRole.role.toUpperCase() : 'READY'}
          </span>
        </div>

        {/* Tombol quick-fill akun demo */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {(['dev', 'admin', 'user'] as const).map((key) => {
            const item = INTERNAL_ACCOUNTS[key]
            const selected = username.trim().toLowerCase() === key
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleQuickFill(key)}
                className={`sidandi-role-pill ${selected ? 'active' : ''}`}
                title={`Isi otomatis akun ${key}`}
              >
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#f8fafc' }}>
                  {key}
                </span>
                <span style={{ fontSize: 10.5, color: '#94a3b8', lineHeight: 1.25 }}>
                  {item.label}
                </span>
              </button>
            )
          })}
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <div>
            <label
              htmlFor="loginUser"
              style={{ display: 'block', fontSize: 12.5, fontWeight: 500, marginBottom: 5, color: '#e2e8f0' }}
            >
              Username
            </label>
            <input
              id="loginUser"
              className="sidandi-input"
              type="text"
              autoComplete="username"
              placeholder="dev, admin, atau user"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value)
                if (errorMsg) setErrorMsg('')
              }}
              required
            />
          </div>

          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 5,
              }}
            >
              <label
                htmlFor="loginPass"
                style={{ fontSize: 12.5, fontWeight: 500, color: '#e2e8f0' }}
              >
                Password
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: '#6ee7b7',
                  cursor: 'pointer',
                }}
              >
                {showPassword ? 'Sembunyikan' : 'Tampilkan'}
              </button>
            </div>

            <input
              id="loginPass"
              className="sidandi-input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                if (errorMsg) setErrorMsg('')
              }}
              required
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              style={{
                padding: '8px 11px',
                borderRadius: 10,
                fontSize: 12.5,
                color: '#fca5a5',
                background: 'rgba(239, 68, 68, 0.14)',
                border: '1px solid rgba(248, 113, 113, 0.35)',
              }}
            >
              {errorMsg}
            </div>
          )}

          <button type="submit" className="sidandi-submit" disabled={isSubmitting} style={{ marginTop: 4 }}>
            {isSubmitting ? 'Memverifikasi sesi...' : 'Masuk ke SiDANDI'}
          </button>
        </form>
      </div>
    </div>
  )
}