import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { normalizeCleanText } from '../utils'

export type UserRole = 'dev' | 'admin' | 'user'

export type SessionScope = 'full' | '2fa_setup_only'

export interface AuthSession {
  username: string
  role: UserRole
  token: string
  namaLengkap?: string
  requires2faSetup?: boolean
  scope?: SessionScope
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
            scope?: string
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
          const requiresSetup = Boolean(data.requires2faSetup) || data.scope === '2fa_setup_only'
          return {
            require2fa: false as const,
            token: data.token,
            username: data.username,
            role: data.role as UserRole,
            deviceToken: data.deviceToken,
            requires2faSetup: requiresSetup,
            scope: (requiresSetup ? '2fa_setup_only' : 'full') as SessionScope,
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
        scope: result.scope,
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
      {/* Ornamen Blueprint Garis (0 Glow): Kanan = Dokumen, Administrasi & Konstruksi; Kiri-Bawah = Garis Elevasi */}
      <svg
        className="login-bg-ornament"
        viewBox="0 0 1440 820"
        fill="none"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        {/* Garis tepi & marka skala blueprint kiri & kanan */}
        <path d="M30 32V788M1410 32V788" stroke="currentColor" strokeWidth="1" opacity="0.11" />
        <path d="M24 140H36M24 320H36M24 500H36M24 680H36" stroke="currentColor" strokeWidth="1" opacity="0.16" />
        <path d="M1404 140H1416M1404 320H1416M1404 500H1416M1404 680H1416" stroke="currentColor" strokeWidth="1" opacity="0.16" />

        {/* KIRI-BAWAH HALUS (di bawah area copywriting, tidak menabrak teks): Garis skala & rangka truss tipis */}
        <g opacity="0.72">
          <path d="M56 718H432M86 674H398" stroke="currentColor" strokeWidth="1" opacity="0.16" />
          <path
            d="M86 718L118 674L150 718L182 674L214 718L246 674L278 718L310 674L342 718L374 674L398 718"
            stroke="var(--ac)"
            strokeWidth="1"
            opacity="0.24"
          />
          <circle cx="118" cy="674" r="2" fill="var(--ac)" opacity="0.45" />
          <circle cx="246" cy="674" r="2" fill="var(--ac)" opacity="0.45" />
          <circle cx="374" cy="674" r="2" fill="var(--ac)" opacity="0.45" />
        </g>

        {/* KANAN-ATAS: Dokumen, Folder Arsip & Tabel Administrasi */}
        <g opacity="0.95">
          <path
            d="M1046 66H1106L1120 80H1364C1368.4 80 1372 83.6 1372 88V238C1372 242.4 1368.4 246 1364 246H1046C1041.6 246 1038 242.4 1038 238V74C1038 69.6 1041.6 66 1046 66Z"
            stroke="currentColor"
            strokeWidth="1"
            opacity="0.15"
          />
          <rect x="1078" y="102" width="190" height="224" rx="6" stroke="currentColor" strokeWidth="1.1" opacity="0.2" />
          <path
            d="M1098 102V88C1098 84.7 1100.7 82 1104 82H1344C1347.3 82 1350 84.7 1350 88V302C1350 305.3 1347.3 308 1344 308H1268"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="3 4"
            opacity="0.14"
          />
          <path d="M1102 132H1244" stroke="var(--ac)" strokeWidth="1.4" opacity="0.36" />
          <path d="M1102 150H1220M1102 166H1238M1102 182H1198" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <rect x="1102" y="202" width="142" height="58" rx="3" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <path d="M1102 222H1244M1102 241H1244M1146 202V260M1198 202V260" stroke="currentColor" strokeWidth="1" opacity="0.14" />
          <circle cx="1126" cy="288" r="16" stroke="var(--ac)" strokeWidth="1" strokeDasharray="3 3" opacity="0.36" />
          <path d="M1119.5 288L1124 292.5L1133 283.5" stroke="var(--ac)" strokeWidth="1.3" opacity="0.54" />
          <path d="M1156 282H1240M1156 294H1214" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <path d="M1078 48H1268M1078 43V53M1268 43V53" stroke="currentColor" strokeWidth="1" opacity="0.16" />
        </g>

        {/* GARIS PENGHUBUNG: Dokumen Administrasi -> Proyek Konstruksi */}
        <path d="M1173 326V406H1254V474" stroke="var(--ac)" strokeWidth="1" strokeDasharray="4 4" opacity="0.28" />
        <circle cx="1173" cy="326" r="3" fill="var(--ac)" opacity="0.52" />
        <circle cx="1254" cy="474" r="3" fill="var(--ac)" opacity="0.52" />

        {/* KANAN-BAWAH: Gedung Wireframe, Tower Crane, Jembatan Rangka Baja & Alat Drafting */}
        <g opacity="0.95">
          <rect x="1220" y="474" width="132" height="264" stroke="currentColor" strokeWidth="1.1" opacity="0.18" />
          <path d="M1246 474V738M1274 474V738M1302 474V738M1328 474V738" stroke="currentColor" strokeWidth="1" opacity="0.11" />
          <path d="M1220 510H1352M1220 546H1352M1220 582H1352M1220 618H1352M1220 654H1352M1220 690H1352" stroke="currentColor" strokeWidth="1" opacity="0.13" />
          <path d="M1274 474V406H1382M1274 406L1336 436H1274" stroke="currentColor" strokeWidth="1" opacity="0.19" />
          <path d="M1360 406V446" stroke="var(--ac)" strokeWidth="1" strokeDasharray="2.5 3" opacity="0.36" />
          <circle cx="1360" cy="448" r="2.5" fill="var(--ac)" opacity="0.52" />

          {/* Jembatan Rangka Baja */}
          <path d="M966 738H1392" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
          <path d="M992 662H1220" stroke="currentColor" strokeWidth="1.1" opacity="0.2" />
          <path d="M1018 610H1194" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <path
            d="M992 662L1018 610L1044 662L1070 610L1096 662L1122 610L1148 662L1174 610L1194 662L1220 610"
            stroke="var(--ac)"
            strokeWidth="1.15"
            opacity="0.34"
          />
          <path d="M1018 610V738M1122 610V738M1194 610V738" stroke="currentColor" strokeWidth="1.1" opacity="0.19" />
          <path d="M1004 738H1032M1108 738H1136M1180 738H1208" stroke="currentColor" strokeWidth="1.4" opacity="0.24" />
          <circle cx="1018" cy="610" r="2.5" fill="var(--ac)" opacity="0.55" />
          <circle cx="1070" cy="610" r="2.5" fill="var(--ac)" opacity="0.5" />
          <circle cx="1122" cy="610" r="2.5" fill="var(--ac)" opacity="0.55" />
          <circle cx="1174" cy="610" r="2.5" fill="var(--ac)" opacity="0.5" />

          {/* Segitiga siku drafting & busur derajat */}
          <path d="M1016 578V506L1088 578H1016Z" stroke="currentColor" strokeWidth="1" opacity="0.18" />
          <path d="M1030 564V532L1062 564H1030Z" stroke="var(--ac)" strokeWidth="1" opacity="0.28" />
          <path d="M1112 578A46 46 0 0 1 1204 578" stroke="currentColor" strokeWidth="1" strokeDasharray="3 4" opacity="0.18" />
          <path d="M992 762H1220M992 756V768M1106 758V766M1220 756V768" stroke="currentColor" strokeWidth="1" opacity="0.18" />
        </g>
      </svg>

      <div className="login-shell">
        <div className="login-side" aria-hidden="true">
          <div className="login-brand">
            <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
            <div className="login-brand-text">
              <span className="login-brand-name">SiDANDI</span>
              <span className="login-brand-sub">Dokumen &amp; Administrasi</span>
            </div>
          </div>

          <div className="login-copy">
            <h2>Sistem Informasi Dokumen dan Administrasi</h2>
            <p>
              Kelola data pegawai / tenaga ahli dan proyek, lalu susun dokumen CV, referensi, PQ, dan
              invoice dari satu tempat.
            </p>
          </div>

          <div className="login-foot">© 2026 SiDANDI · v1.0.0</div>
        </div>

        <div className="login-card-col">
          <form className="login-form" onSubmit={handleSubmit}>
            <div className="login-mobile-brand">
              <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
              <div className="login-brand-text">
                <span className="login-brand-name">SiDANDI</span>
                <span className="login-brand-sub">Dokumen &amp; Administrasi</span>
              </div>
            </div>

            <div className="login-form-head">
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
                gap: 13,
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
                    Coba Mode Demo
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

        <div className="login-right-spacer" aria-hidden="true" />
      </div>
    </div>
  )
}
