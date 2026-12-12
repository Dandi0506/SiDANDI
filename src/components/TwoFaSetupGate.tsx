import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { AuthSession } from './LoginPage'

interface TwoFaSetupGateProps {
  session: AuthSession
  apiBaseUrl: string
  onVerified: () => void
  onLogout: () => void
}

export default function TwoFaSetupGate({
  session,
  apiBaseUrl,
  onVerified,
  onLogout,
}: TwoFaSetupGateProps) {
  const [setupSecret, setSetupSecret] = useState('')
  const [setupUri, setSetupUri] = useState('')
  const [verifyCode, setVerifyCode] = useState('')
  const [loadingSetup, setLoadingSetup] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [infoMsg, setInfoMsg] = useState('')
  const [setupAttempt, setSetupAttempt] = useState(0)

  const baseUrl = apiBaseUrl.trim().replace(/\/+$/, '')

  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false

    fetch(`${baseUrl}/api/profile/2fa/setup`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${session.token}`,
      },
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string
          secret?: string
          otpauthUri?: string
        }
        if (cancelled) return
        if (!res.ok || !data?.secret) {
          setErrorMsg(data?.error || 'Gagal menyiapkan kunci autentikasi 2FA dari server.')
          return
        }
        setSetupSecret(String(data.secret))
        setSetupUri(String(data.otpauthUri || ''))
      })
      .catch((err) => {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return
        setErrorMsg('Tidak dapat terhubung ke server untuk menyiapkan 2FA. Periksa koneksi Anda lalu coba lagi.')
      })
      .finally(() => {
        if (!cancelled) setLoadingSetup(false)
      })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [baseUrl, session.token, setupAttempt])

  const handleCopySecret = useCallback(async () => {
    setErrorMsg('')
    setInfoMsg('')
    if (!setupSecret) return
    if (!navigator.clipboard?.writeText) {
      setErrorMsg('Salin otomatis tidak tersedia di browser ini. Salin kode rahasia secara manual.')
      return
    }
    try {
      await navigator.clipboard.writeText(setupSecret)
      setInfoMsg('Kunci rahasia 2FA disalin ke clipboard.')
    } catch {
      setErrorMsg('Gagal menyalin kunci ke clipboard. Salin kode rahasia secara manual.')
    }
  }, [setupSecret])

  async function handleVerify(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const cleanCode = verifyCode.replace(/\D/g, '').slice(0, 6)
    if (!/^\d{6}$/.test(cleanCode)) {
      setErrorMsg('Masukkan 6 digit kode verifikasi dari aplikasi Authenticator Anda.')
      return
    }
    setSubmitting(true)
    setErrorMsg('')
    setInfoMsg('')
    try {
      const res = await fetch(`${baseUrl}/api/profile/2fa/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ code: cleanCode }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
      }
      if (!res.ok || data?.ok !== true) {
        setErrorMsg(
          data?.error || 'Kode 2FA tidak sesuai atau kedaluwarsa. Pastikan jam perangkat akurat dan coba lagi.'
        )
        return
      }
      onVerified()
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server untuk memverifikasi kode 2FA.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login">
      <div className="login-shell">
        <div className="login-side" aria-hidden="true">
          <div className="login-brand">
            <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
            <div className="login-brand-text">
              <span className="login-brand-name">SiDANDI</span>
              <span className="login-brand-sub">Keamanan Akun &amp; 2FA</span>
            </div>
          </div>

          <div className="login-copy">
            <h2>Aktivasi Autentikasi Dua Faktor Wajib</h2>
            <p>
              Kebijakan keamanan akun <b>@{session.username}</b> ({session.role.toUpperCase()})
              mewajibkan 2FA sebelum workspace dan data perusahaan dapat dibuka.
            </p>
          </div>

          <div className="login-foot">Sesi terbatas 2FA Setup</div>
        </div>

        <div className="login-card-col">
          <form className="login-form" onSubmit={handleVerify}>
            <div className="login-mobile-brand">
              <img src="/logo-mark.svg" alt="Logo SiDANDI" className="login-logo-img" />
              <div className="login-brand-text">
                <span className="login-brand-name">SiDANDI</span>
                <span className="login-brand-sub">Keamanan Akun &amp; 2FA</span>
              </div>
            </div>

            <div className="login-form-head">
              <h1>Aktifkan 2FA Wajib</h1>
              <div className="sub">
                Akun <b>@{session.username}</b> ({session.role.toUpperCase()}) harus menyelesaikan
                aktivasi Authenticator sebelum masuk ke workspace.
              </div>
            </div>

            {errorMsg && (
              <div className="alert err" role="alert">
                {errorMsg}
              </div>
            )}
            {infoMsg && (
              <div className="alert ok" role="status">
                {infoMsg}
              </div>
            )}

            {loadingSetup ? (
              <div className="alert info" role="status">
                Menyiapkan kunci rahasia 2FA dari server…
              </div>
            ) : !setupSecret ? (
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setLoadingSetup(true)
                    setErrorMsg('')
                    setSetupAttempt((n) => n + 1)
                  }}
                >
                  Coba Siapkan Lagi
                </button>
                <button type="button" className="btn o" onClick={onLogout}>
                  Keluar
                </button>
              </div>
            ) : (
              <fieldset
                disabled={submitting}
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
                <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--ink-2)' }}>
                  1. Buka <b>Google Authenticator</b> atau <b>Microsoft Authenticator</b> di ponsel Anda.
                  <br />
                  2. Pilih <b>Tambah Akun → Masukkan Kunci Penyiapan</b> lalu salin kunci di bawah:
                </div>

                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <code
                    style={{
                      flex: 1,
                      padding: '9px 12px',
                      borderRadius: 6,
                      background: 'var(--bg)',
                      border: '1px solid var(--bd)',
                      fontSize: 13,
                      letterSpacing: '0.12em',
                      wordBreak: 'break-all',
                      color: 'var(--ac)',
                    }}
                  >
                    {setupSecret}
                  </code>
                  <button type="button" className="btn o" onClick={() => void handleCopySecret()}>
                    Salin
                  </button>
                </div>

                {setupUri && (
                  <a href={setupUri} style={{ fontSize: 12.5 }}>
                    Buka langsung di aplikasi Authenticator
                  </a>
                )}

                <div className="login-field">
                  <label htmlFor="twoFaGateCode">3. Kode 6 Digit Authenticator</label>
                  <input
                    id="twoFaGateCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    placeholder="000000"
                    value={verifyCode}
                    onChange={(e) => {
                      setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      if (errorMsg) setErrorMsg('')
                    }}
                    style={{ letterSpacing: '0.24em', fontWeight: 700 }}
                    required
                  />
                </div>

                <div className="row" style={{ gap: 8 }}>
                  <button type="submit" className="btn" style={{ flex: 1 }} disabled={submitting}>
                    {submitting ? 'Memverifikasi…' : 'Aktifkan & Masuk Workspace'}
                  </button>
                  <button type="button" className="btn o" onClick={onLogout} disabled={submitting}>
                    Keluar
                  </button>
                </div>
              </fieldset>
            )}
          </form>
        </div>
      </div>
    </div>
  )
}
