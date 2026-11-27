import { useEffect, useState } from 'react'
import type { AuthSession } from './LoginPage'

interface PostLoginTransitionProps {
  session: AuthSession
  onComplete: () => void
  durationMs?: number
}

const STEPS = [
  'Memverifikasi sesi lokal...',
  'Menyiapkan ruang kerja dokumen...',
  'Menyesuaikan hak akses peran...',
]

export default function PostLoginTransition({
  session,
  onComplete,
  durationMs = 10150,
}: PostLoginTransitionProps) {
  const [progress, setProgress] = useState(0)
  const [stepIndex, setStepIndex] = useState(0)
  const [exiting, setExiting] = useState(false)

  useEffect(() => {
    let rafId = 0
    let finishTimer = 0
    const startTime = performance.now()

    const tick = (now: number) => {
      const elapsed = now - startTime
      const rawRatio = Math.min(elapsed / durationMs, 1)
      const eased = 1 - Math.pow(1 - rawRatio, 3)
      const pct = Math.round(eased * 100)

      setProgress(pct)
      setStepIndex(Math.min(STEPS.length - 1, Math.floor(rawRatio * STEPS.length)))

      if (rawRatio < 1) {
        rafId = requestAnimationFrame(tick)
      } else {
        setExiting(true)
        finishTimer = window.setTimeout(() => {
          onComplete()
        }, 220)
      }
    }

    rafId = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(rafId)
      clearTimeout(finishTimer)
    }
  }, [durationMs, onComplete])

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
        background: 'var(--bg, #0b1120)',
        color: 'var(--fg, #f8fafc)',
        opacity: exiting ? 0 : 1,
        transform: exiting ? 'scale(1.015)' : 'scale(1)',
        transition: 'opacity 0.22s ease, transform 0.22s ease',
      }}
    >
      <style>{`
        @keyframes sidandiOrbit {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes sidandiFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-4px); }
        }
        .sidandi-orbit {
          animation: sidandiOrbit 3.6s linear infinite;
          will-change: transform;
        }
        .sidandi-float {
          animation: sidandiFloat 2.2s ease-in-out infinite;
          will-change: transform;
        }
      `}</style>

      <div
        style={{
          width: '100%',
          maxWidth: 380,
          padding: 24,
          borderRadius: 18,
          background: 'rgba(15, 23, 42, 0.9)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
          boxShadow: '0 20px 50px -18px rgba(0, 0, 0, 0.7)',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            className="sidandi-float"
            style={{
              position: 'relative',
              width: 52,
              height: 52,
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <div
              className="sidandi-orbit"
              style={{
                position: 'absolute',
                inset: 0,
                borderRadius: '50%',
                border: '1.5px dashed rgba(52, 211, 153, 0.55)',
              }}
            />
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'rgba(16, 185, 129, 0.14)',
                border: '1px solid rgba(110, 231, 183, 0.35)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <svg width="22" height="22" viewBox="0 0 28 28" fill="none" aria-hidden="true">
                <path
                  d="M7 4.5C7 3.67157 7.67157 3 8.5 3H16.8787L22 8.12132V23.5C22 24.3284 21.3284 25 20.5 25H8.5C7.67157 25 7 24.3284 7 23.5V4.5Z"
                  stroke="#34D399"
                  strokeWidth="2"
                />
                <path
                  d="M10.5 13H18.5M10.5 16.5H15.5"
                  stroke="#E2E8F0"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          </div>

          <div>
            <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em' }}>
              Selamat datang, {session.username}
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
              Peran aktif:{' '}
              <span style={{ color: '#6ee7b7', fontWeight: 600 }}>
                {session.role.toUpperCase()}
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div
            style={{
              width: '100%',
              height: 6,
              borderRadius: 999,
              background: 'rgba(30, 41, 59, 0.9)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${progress}%`,
                height: '100%',
                borderRadius: 999,
                background: 'linear-gradient(90deg, #34d399 0%, #38bdf8 100%)',
                transition: 'width 60ms linear',
              }}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 12,
              color: '#cbd5e1',
            }}
          >
            <span>{STEPS[stepIndex]}</span>
            <span style={{ color: '#94a3b8', fontVariantNumeric: 'tabular-nums' }}>
              {progress}%
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}