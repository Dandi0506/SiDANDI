import { useEffect, useRef, useState } from 'react'
import type { UserRole } from './LoginPage'

interface PostLoginTransitionProps {
  role: UserRole
  companyName?: string | null
  isReady: boolean
  onComplete: () => void
  minDurationMs?: number
  maxWaitMs?: number
}

function formatRoleLabel(role: UserRole): string {
  if (role === 'dev') return 'Developer'
  if (role === 'admin') return 'Administrator'
  return 'Operator'
}

export default function PostLoginTransition({
  role,
  companyName,
  isReady,
  onComplete,
  minDurationMs = 220,
  maxWaitMs = 2200,
}: PostLoginTransitionProps) {
  const doneRef = useRef(false)
  const exitingRef = useRef(false)
  const minElapsedRef = useRef(false)
  const readyRef = useRef(isReady)
  const exitTimerRef = useRef<number | null>(null)

  useEffect(() => {
    readyRef.current = isReady
  }, [isReady])

  const [isExiting, setIsExiting] = useState(false)

  const triggerExitRef = useRef<() => void>(() => {})

  useEffect(() => {
    triggerExitRef.current = () => {
      if (exitingRef.current || doneRef.current) return
      exitingRef.current = true
      setIsExiting(true)
      exitTimerRef.current = window.setTimeout(() => {
        if (doneRef.current) return
        doneRef.current = true
        onComplete()
      }, 240)
    }
  }, [onComplete])

  useEffect(() => {
    const minTimer = window.setTimeout(() => {
      minElapsedRef.current = true
      if (readyRef.current) {
        triggerExitRef.current()
      }
    }, minDurationMs)

    const maxTimer = window.setTimeout(() => {
      triggerExitRef.current()
    }, Math.max(minDurationMs + 200, maxWaitMs))

    return () => {
      window.clearTimeout(minTimer)
      window.clearTimeout(maxTimer)
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current)
        exitTimerRef.current = null
      }
    }
  }, [maxWaitMs, minDurationMs])

  useEffect(() => {
    if (isReady && minElapsedRef.current) {
      triggerExitRef.current()
    }
  }, [isReady])

  const roleText = formatRoleLabel(role)
  const companyText = companyName?.trim() || 'Ruang Kerja SiDANDI'

  return (
    <div
      className={`post-login-overlay ${isExiting ? 'is-exiting' : ''}`}
      role="status"
      aria-live="polite"
      aria-label="Menyiapkan ruang kerja SiDANDI"
    >
      {/* 1. Header Identitas (Tengah Atas) */}
      <div className="post-login-header">
        <img src="/logo-mark.svg" alt="Logo SiDANDI" className="post-login-logo" />
        <div className="post-login-brand-row">
          <span className="post-login-wordmark">SiDANDI</span>
        </div>
        <div className="post-login-sub">
          {roleText} · {companyText}
        </div>
      </div>

      {/* 2. Indikator Proses & 3. Skeleton Preview */}
      <div className="post-login-center">
        <div className="post-login-spinner-wrap" aria-hidden="true">
          <span className="post-login-spinner-track" />
          <span className="post-login-spinner-arc" />
        </div>
        <div className="post-login-status">Menyiapkan ruang kerja Anda...</div>

        <div className="post-login-skel-stack" aria-hidden="true">
          <div className="post-login-kpi-row">
            <div className="post-login-skel-card">
              <span className="skel-shimmer post-login-skel-line" style={{ width: '58%', height: 10 }} />
              <span className="skel-shimmer post-login-skel-line" style={{ width: '42%', height: 22 }} />
            </div>
            <div className="post-login-skel-card">
              <span className="skel-shimmer post-login-skel-line" style={{ width: '58%', height: 10 }} />
              <span className="skel-shimmer post-login-skel-line" style={{ width: '42%', height: 22 }} />
            </div>
          </div>

          <div className="post-login-skel-card">
            <div className="post-login-skel-card-top">
              <span className="skel-shimmer post-login-skel-line" style={{ width: '64%', height: 13 }} />
              <span className="skel-shimmer post-login-skel-line" style={{ width: 48, height: 18 }} />
            </div>
            <span className="skel-shimmer post-login-skel-line" style={{ width: '46%', height: 10 }} />
          </div>

          <div className="post-login-skel-card">
            <div className="post-login-skel-card-top">
              <span className="skel-shimmer post-login-skel-line" style={{ width: '52%', height: 13 }} />
              <span className="skel-shimmer post-login-skel-line" style={{ width: 54, height: 18 }} />
            </div>
            <span className="skel-shimmer post-login-skel-line" style={{ width: '38%', height: 10 }} />
          </div>
        </div>
      </div>

      {/* 4. Label Bawah Minimal */}
      <div className="post-login-footer">Memeriksa akses &amp; data perusahaan aktif…</div>
    </div>
  )
}
