import { useEffect, useRef, useState } from 'react'
import type { AuthSession } from './LoginPage'

interface PostLoginTransitionProps {
  session: AuthSession
  onComplete: () => void
  durationMs?: number
}

const STAGES = [
  'Memverifikasi sesi…',
  'Menyiapkan ruang kerja…',
  'Selesai',
] as const

function getRoleLabel(role: string): string {
  const r = role.toLowerCase()
  if (r === 'dev') return 'Developer'
  if (r === 'admin') return 'Administrator'
  return 'Operator'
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
    const exitLeadMs = 320

    const t1 = window.setTimeout(() => setStageIdx(1), Math.round(safeDuration * 0.38))
    const t2 = window.setTimeout(() => setStageIdx(2), Math.round(safeDuration * 0.82))
    const tExit = window.setTimeout(() => setIsExiting(true), safeDuration - exitLeadMs)
    const tDone = window.setTimeout(() => {
      if (doneRef.current) return
      doneRef.current = true
      onComplete()
    }, safeDuration)

    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
      window.clearTimeout(tExit)
      window.clearTimeout(tDone)
    }
  }, [durationMs, onComplete])

  const progressDurationMs = Math.max(800, durationMs - 320)

  return (
    <div
      className={`post-login-overlay ${isExiting ? 'is-exiting' : ''}`}
      role="status"
      aria-live="polite"
      aria-label="Memuat ruang kerja SiDANDI"
    >
      <div className="post-login-panel">
        <div className="post-login-brand">
          <span className="post-login-wordmark">SiDANDI</span>
          <span className="post-login-subbrand">Sistem Administrasi Dokumen</span>
        </div>

        <div className="post-login-divider" aria-hidden="true" />

        <h1 className="post-login-heading">Selamat datang, {session.username}</h1>
        <p className="post-login-role-line">{getRoleLabel(session.role)}</p>

        <div className="post-login-progress">
          <div className="post-login-progress-track">
            <div
              className="post-login-progress-fill"
              style={{ animationDuration: `${progressDurationMs}ms` }}
            />
          </div>
          <div className="post-login-status">{STAGES[stageIdx]}</div>
        </div>
      </div>
    </div>
  )
}
