import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { normalizeCleanText } from '../utils'

export type UserRole = 'dev' | 'admin' | 'user'

export interface AuthSession {
  username: string
  role: UserRole
  token: string
  namaLengkap?: string
  requires2faSetup?: boolean
}

interface LoginPageProps {
  onLoginSuccess: (session: AuthSession) => void
  onEnterDemo?: () => void
  /** Alamat backend (kosong = origin yang sama). */
  apiBaseUrl: string
}

const LOGIN_TIMEOUT_MS = 8000
const REMEMBERED_USER_KEY = 'sidandi_remembered_username'

function readRememberedUsername(): string {
  try {
    return localStorage.getItem(REMEMBERED_USER_KEY)?.trim() || ''
  } catch {
    return ''
  }
}

const ROLE_META: Record<UserRole, { label: string; desc: string }> = {
  dev: { label: 'Developer', desc: 'Akses penuh & administrasi sistem' },
  admin: { label: 'Administrator', desc: 'Kelola template & rekap data' },
  user: { label: 'Operator', desc: 'Input data, preview & cetak' },
}

const SUPPORT_WHATSAPP = import.meta.env.VITE_SUPPORT_WHATSAPP?.trim() || ''

function createTimeoutError(ms: number): Error {
  const err = new Error(`Verifikasi sesi melebihi batas waktu ${Math.round(ms / 1000)} detik.`)
  err.name = 'LoginTimeoutError'
  return err
}

function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs = LOGIN_TIMEOUT_MS,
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
      reject(new DOMException('Verifikasi dibatalkan.', 'AbortError'))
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

export default function LoginPage({ onLoginSuccess, onEnterDemo, apiBaseUrl }: LoginPageProps) {
  const [username, setUsername] = useState(() => readRememberedUsername())
  const [rememberMe, setRememberMe] = useState(() => Boolean(readRememberedUsername()))
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [needs2fa, setNeeds2fa] = useState(false)
  const [totpCode, setTotpCode] = useState('')
  const [allowTrustDevice, setAllowTrustDevice] = useState(false)
  const [trustDays, setTrustDays] = useState(30)
  const [trustDevice, setTrustDevice] = useState(false)
  const [twoFaPromptMsg, setTwoFaPromptMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const submitSeqRef = useRef(0)
  const activeAbortRef = useRef<AbortController | null>(null)
  const passInputRef = useRef<HTMLInputElement | null>(null)
  const totpInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort()
    }
  }, [])

  function triggerError(msg: string) {
    setErrorMsg(msg)
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (isSubmitting) return

    const seq = ++submitSeqRef.current
    const cleanUser = normalizeCleanText(username).toLowerCase()

    if (!cleanUser || !password) {
      triggerError('Username dan password wajib diisi.')
      return
    }
    if (needs2fa && !/^\d{6}$/.test(totpCode.trim())) {
      triggerError('Masukkan 6 digit kode verifikasi dari aplikasi Authenticator Anda.')
      return
    }

    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller

    setErrorMsg('')
    setIsSubmitting(true)

    try {
      let storedDeviceToken = ''
      try {
        storedDeviceToken = localStorage.getItem(`sidandi_device_token_${cleanUser}`) || ''
      } catch {
        // Abaikan
      }

      // Verifikasi kredensial dilakukan di server; browser tidak menyimpan daftar akun/password.
      const result = await runWithTimeout(
        async (signal) => {
          const base = apiBaseUrl.trim().replace(/\/+$/, '')
          let res: Response
          try {
            res = await fetch(`${base}/api/auth/login`, {
              method: 'POST',
              signal,
              headers: {
                'Content-Type': 'application/json',
                ...(base.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
              },
              body: JSON.stringify({
                username: cleanUser,
                password,
                ...(storedDeviceToken ? { deviceToken: storedDeviceToken } : {}),
                ...(needs2fa
                  ? {
                      totpCode: totpCode.trim(),
                      ...(allowTrustDevice && trustDevice ? { trustDevice: true } : {}),
                    }
                  : {}),
              }),
            })
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') throw err
            throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu coba lagi.', {
              cause: err,
            })
          }
          const data = (await res.json().catch(() => ({}))) as {
            error?: string
            require2fa?: boolean
            allowTrustDevice?: boolean
            trustDays?: number
            message?: string
            token?: string
            username?: string
            role?: string
            deviceToken?: string
            requires2faSetup?: boolean
          }
          if (!res.ok) {
            throw new Error(data.error || `Login gagal (kode ${res.status}).`)
          }
          if (data.require2fa) {
            return {
              require2fa: true as const,
              allowTrustDevice: Boolean(data.allowTrustDevice),
              trustDays: Number(data.trustDays || 30),
              message:
                data.message ||
                'Masukkan kode 6 digit dari aplikasi Authenticator Anda.',
            }
          }
          if (!data.token || !data.username || !data.role || !(data.role in ROLE_META)) {
            throw new Error('Respons server tidak valid.')
          }
          return {
            require2fa: false as const,
            token: data.token,
            username: data.username,
            role: data.role as UserRole,
            deviceToken: data.deviceToken,
            requires2faSetup: Boolean(data.requires2faSetup),
          }
        },
        LOGIN_TIMEOUT_MS,
        controller.signal
      )

      if (seq !== submitSeqRef.current) return

      if (result.require2fa) {
        try {
          localStorage.removeItem(`sidandi_device_token_${cleanUser}`)
        } catch {
          // Abaikan
        }
        setNeeds2fa(true)
        setAllowTrustDevice(result.allowTrustDevice)
        setTrustDays(result.trustDays)
        setTrustDevice(false)
        setTwoFaPromptMsg(result.message)
        setTotpCode('')
        return
      }

      if (result.deviceToken) {
        try {
          localStorage.setItem(`sidandi_device_token_${result.username.toLowerCase()}`, result.deviceToken)
        } catch {
          // Abaikan
        }
      }

      try {
        if (rememberMe) {
          localStorage.setItem(REMEMBERED_USER_KEY, result.username)
        } else {
          localStorage.removeItem(REMEMBERED_USER_KEY)
        }
      } catch {
        // Abaikan
      }

      onLoginSuccess({
        username: result.username,
        role: result.role,
        token: result.token,
        requires2faSetup: result.requires2faSetup,
      })
    } catch (err) {
      if (seq !== submitSeqRef.current) return
      const errObj = err instanceof Error ? err : new Error(String(err))
      if (errObj.name === 'AbortError') return
      triggerError(errObj.message || 'Gagal memverifikasi sesi.')
      window.requestAnimationFrame(() => {
        if (needs2fa) {
          totpInputRef.current?.focus()
        } else {
          passInputRef.current?.focus()
        }
      })
    } finally {
      if (seq === submitSeqRef.current) {
        setIsSubmitting(false)
      }
    }
  }

  return (
    <div className="login">
      <div className="login-side" aria-hidden="true">
        <div className="login-brand">
          <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
          <div className="login-brand-text">
            <span className="login-brand-name">SiDANDI</span>
            <span className="login-brand-sub">Dokumen &amp; Administrasi</span>
          </div>
        </div>
        <div>
          <h2>Sistem Informasi Dokumen dan Administrasi</h2>
          <p>
            Kelola data pegawai / tenaga ahli dan proyek, lalu susun dokumen CV, referensi, PQ, dan
            invoice dari satu tempat.
          </p>
        </div>
        <div style={{ fontSize: 12.5, opacity: 0.78 }}>© 2026 SiDANDI · v1.0.0</div>
      </div>

      <div className="login-main">
        <svg
          className="login-ornament login-ornament-tr"
          viewBox="0 0 240 240"
          fill="none"
          aria-hidden="true"
        >
          <path d="M240 28H116L92 52V240" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <path d="M240 68H146L128 86V176" stroke="currentColor" strokeWidth="1" opacity="0.13" />
          <circle cx="146" cy="68" r="2.5" fill="var(--ac)" opacity="0.55" />
          <circle cx="92" cy="52" r="2" fill="currentColor" opacity="0.35" />
          <path d="M184 0V96H240" stroke="var(--ac)" strokeWidth="1" opacity="0.22" />
          <rect x="172" y="84" width="24" height="24" rx="4" stroke="currentColor" strokeWidth="1" opacity="0.16" />
        </svg>

        <svg
          className="login-ornament login-ornament-bl"
          viewBox="0 0 220 180"
          fill="none"
          aria-hidden="true"
        >
          <path d="M0 144H96L124 116H220" stroke="currentColor" strokeWidth="1" opacity="0.16" />
          <path d="M28 180V92L56 64H132" stroke="var(--ac)" strokeWidth="1" opacity="0.2" />
          <circle cx="56" cy="64" r="2.5" fill="var(--ac)" opacity="0.5" />
          <circle cx="96" cy="144" r="2" fill="currentColor" opacity="0.32" />
          <rect x="16" y="132" width="18" height="18" rx="3" stroke="currentColor" strokeWidth="1" opacity="0.14" />
        </svg>

        <form className="login-form" onSubmit={handleSubmit}>
          <div className="login-mobile-brand">
            <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
            <div className="login-brand-text">
              <span className="login-brand-name">SiDANDI</span>
              <span className="login-brand-sub">Dokumen &amp; Administrasi</span>
            </div>
          </div>
          <div className="login-form-head">
            <div className="login-form-eyebrow">
              <span className="login-eyebrow-bar" aria-hidden="true" />
              <span>Portal Internal · NKP &amp; PHL</span>
            </div>
            <h1>{needs2fa ? 'Verifikasi 2FA' : 'Masuk'}</h1>
            <div className="sub">
              {needs2fa
                ? `Masukkan kode keamanan untuk akun @${normalizeCleanText(username).toLowerCase() || 'pengguna'}.`
                : 'Gunakan akun yang diberikan administrator.'}
            </div>
          </div>

          <fieldset
            disabled={isSubmitting}
            style={{
              border: 0,
              margin: 0,
              padding: 0,
              minInlineSize: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            {!needs2fa ? (
              <>
                <div className="login-field">
                  <label htmlFor="loginUser">Username</label>
                  <input
                    id="loginUser"
                    type="text"
                    autoComplete="username"
                    autoFocus
                    placeholder="Masukkan username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value)
                      if (errorMsg) setErrorMsg('')
                    }}
                    required
                  />
                </div>

                <div className="login-field">
                  <div className="login-field-head">
                    <label htmlFor="loginPass">Password</label>
                    <button
                      type="button"
                      className="login-link"
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((prev) => !prev)}
                    >
                      {showPassword ? 'Sembunyikan' : 'Tampilkan'}
                    </button>
                  </div>
                  <input
                    ref={passInputRef}
                    id="loginPass"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Masukkan password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (errorMsg) setErrorMsg('')
                    }}
                    required
                  />
                </div>

                <label className="login-remember">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                  />
                  <span>Ingat saya</span>
                </label>
              </>
            ) : (
              <>
                <div className="alert info" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                  {twoFaPromptMsg}
                </div>
                <div className="login-field">
                  <div className="login-field-head">
                    <label htmlFor="loginTotp">Kode 2FA (6 Digit)</label>
                    <button
                      type="button"
                      className="login-link"
                      onClick={() => {
                        setNeeds2fa(false)
                        setTotpCode('')
                        setErrorMsg('')
                      }}
                    >
                      Kembali
                    </button>
                  </div>
                  <input
                    ref={totpInputRef}
                    id="loginTotp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    placeholder="000000"
                    value={totpCode}
                    onChange={(e) => {
                      setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      if (errorMsg) setErrorMsg('')
                    }}
                    style={{ letterSpacing: '0.28em', fontWeight: 700, fontSize: 18, textAlign: 'center' }}
                    required
                  />
                </div>
                {allowTrustDevice && (
                  <label
                    className="row"
                    style={{ gap: 8, cursor: 'pointer', flexDirection: 'row', alignItems: 'center', fontWeight: 500 }}
                  >
                    <input
                      type="checkbox"
                      checked={trustDevice}
                      onChange={(e) => setTrustDevice(e.target.checked)}
                    />
                    <span>Percayai perangkat ini selama {trustDays} hari</span>
                  </label>
                )}
              </>
            )}

            {errorMsg && (
              <div role="alert" className="alert err">
                {errorMsg}
              </div>
            )}

            <button type="submit" className="btn login-submit" disabled={isSubmitting}>
              {isSubmitting ? 'Memverifikasi…' : needs2fa ? 'Verifikasi & Masuk' : 'Masuk'}
            </button>

            {!needs2fa && onEnterDemo && (
              <div className="login-demo-block">
                <div className="login-divider" aria-hidden="true">
                  <span>atau</span>
                </div>
                <button
                  type="button"
                  className="btn o login-demo-btn"
                  onClick={onEnterDemo}
                  disabled={isSubmitting}
                >
                  <span>Coba Mode Demo</span>
                  <span className="login-demo-tag">Tur Interaktif</span>
                </button>
              </div>
            )}

            <p className="login-help">
              Kendala login atau lupa password?{' '}
              {SUPPORT_WHATSAPP ? (
                <>
                  Hubungi{' '}
                  <a
                    href={`https://wa.me/${SUPPORT_WHATSAPP.replace(/\D/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="login-link"
                    title="Hubungi Administrator via WhatsApp"
                  >
                    administrator
                  </a>
                  .
                </>
              ) : (
                'Silakan hubungi administrator perusahaan Anda.'
              )}
            </p>
          </fieldset>
        </form>
      </div>
    </div>
  )
}
