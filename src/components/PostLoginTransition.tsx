import { useEffect, useRef, useState } from 'react'
import type { AuthSession } from './LoginPage'

interface PostLoginTransitionProps {
  session: AuthSession
  onComplete: () => void
  durationMs?: number
}

const LOGIN_STAGES = [
  'Memverifikasi sesi & hak akses…',
  'Menyelaraskan konteks perusahaan & arsip…',
  'Menyiapkan ruang kerja SiDANDI…',
  'Siap digunakan',
] as const

function getGreeting(): string {
  const h = new Date().getHours()
  if (h >= 4 && h < 11) return 'Selamat Pagi'
  if (h >= 11 && h < 15) return 'Selamat Siang'
  if (h >= 15 && h < 18) return 'Selamat Sore'
  return 'Selamat Malam'
}

function getRoleLabel(role: string): string {
  const r = role.toLowerCase()
  if (r === 'dev') return 'Developer'
  if (r === 'admin') return 'Administrator'
  return 'Pengguna'
}

export default function PostLoginTransition({
  session,
  onComplete,
  durationMs = 3500,
}: PostLoginTransitionProps) {
  const doneRef = useRef(false)
  const [stageIdx, setStageIdx] = useState(0)
  const [isExiting, setIsExiting] = useState(false)

  useEffect(() => {
    const safeDuration = Math.max(1200, durationMs)
    const exitLeadMs = Math.min(480, Math.round(safeDuration * 0.14))

    const t1 = window.setTimeout(() => setStageIdx(1), Math.round(safeDuration * 0.30))
    const t2 = window.setTimeout(() => setStageIdx(2), Math.round(safeDuration * 0.62))
    const t3 = window.setTimeout(() => setStageIdx(3), Math.round(safeDuration * 0.84))
    const tExit = window.setTimeout(() => setIsExiting(true), safeDuration - exitLeadMs)
    const tDone = window.setTimeout(() => {
      if (doneRef.current) return
      doneRef.current = true
      onComplete()
    }, safeDuration)

    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
      window.clearTimeout(t3)
      window.clearTimeout(tExit)
      window.clearTimeout(tDone)
    }
  }, [durationMs, onComplete])

  const displayName = session.username
  const progressDurationMs = Math.max(800, durationMs - 480)

  return (
    <div
      className={`post-login-overlay ${isExiting ? 'is-exiting' : ''}`}
      role="status"
      aria-live="polite"
      aria-label="Memasuki ruang kerja SiDANDI"
    >
      <div className="post-login-grid-bg" aria-hidden="true" />
      <div className="post-login-glow" aria-hidden="true" />

      <div className="post-login-stage">
        <div className="post-login-emblem" aria-hidden="true">
          <span className="post-login-ring post-login-ring-outer" />
          <span className="post-login-ring post-login-ring-inner" />
          <div className="post-login-core">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z" />
              <path className="post-login-check" d="M9 12.2l2 2 4.2-4.4" />
            </svg>
          </div>
        </div>

        <div className="post-login-eyebrow">
          <span className="post-login-dot" aria-hidden="true" />
          <span>AUTENTIKASI BERHASIL</span>
        </div>

        <h1 className="post-login-title">
          {getGreeting()}, <span>{displayName}</span>
        </h1>

        <div className="post-login-meta">
          <span>@{session.username}</span>
          <span className="post-login-sep" aria-hidden="true">·</span>
          <span className="post-login-role">{getRoleLabel(session.role)}</span>
          <span className="post-login-sep" aria-hidden="true">·</span>
          <span>SiDANDI Enterprise</span>
        </div>

        <div className="post-login-progress-wrap">
          <div className="post-login-progress-track">
            <div
              className="post-login-progress-fill"
              style={{ animationDuration: `${progressDurationMs}ms` }}
            />
          </div>
          <div className="post-login-status-row">
            <span key={stageIdx} className="post-login-status-text">
              {LOGIN_STAGES[stageIdx]}
            </span>
            <span className="post-login-step-dots" aria-hidden="true">
              {LOGIN_STAGES.map((_, idx) => (
                <span
                  key={idx}
                  className={`post-login-step-dot ${idx <= stageIdx ? 'on' : ''}`}
                />
              ))}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
