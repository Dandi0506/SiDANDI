// Hook pengelola batas waktu idle sesi dengan peringatan hitungan mundur sebelum logout otomatis.
import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseIdleSessionGuardOptions {
  enabled: boolean
  timeoutMs?: number
  warningWindowMs?: number
  onIdleExpire: () => void
}

export interface UseIdleSessionGuardResult {
  idleWarningSeconds: number | null
  resetIdleTimer: () => void
}

export function useIdleSessionGuard({
  enabled,
  timeoutMs = 10 * 60 * 1000,
  warningWindowMs = 60 * 1000,
  onIdleExpire,
}: UseIdleSessionGuardOptions): UseIdleSessionGuardResult {
  const [idleWarningSeconds, setIdleWarningSeconds] = useState<number | null>(null)
  const lastActivityRef = useRef<number>(0)
  const onIdleExpireRef = useRef(onIdleExpire)

  useEffect(() => {
    onIdleExpireRef.current = onIdleExpire
  }, [onIdleExpire])

  const resetIdleTimer = useCallback(() => {
    lastActivityRef.current = Date.now()
    setIdleWarningSeconds(null)
  }, [])

  useEffect(() => {
    if (!enabled) return

    lastActivityRef.current = Date.now()
    let lastThrottle = Date.now()

    const markActivity = () => {
      const now = Date.now()
      if (now - lastThrottle < 1000) return
      lastThrottle = now
      lastActivityRef.current = now
      setIdleWarningSeconds((prev) => (prev !== null ? null : prev))
    }

    const checkIdle = () => {
      const elapsed = Date.now() - lastActivityRef.current
      if (elapsed >= timeoutMs) {
        setIdleWarningSeconds(null)
        onIdleExpireRef.current()
        return
      }
      const remaining = timeoutMs - elapsed
      if (remaining <= warningWindowMs) {
        setIdleWarningSeconds(Math.max(1, Math.ceil(remaining / 1000)))
      } else {
        setIdleWarningSeconds(null)
      }
    }

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'pointerdown',
      'click',
    ]
    for (const ev of events) {
      window.addEventListener(
        ev,
        markActivity,
        ev === 'scroll' ? { passive: true, capture: true } : { passive: true }
      )
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIdle()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    const timer = window.setInterval(checkIdle, 1000)
    return () => {
      for (const ev of events) {
        if (ev === 'scroll') {
          window.removeEventListener(ev, markActivity, { capture: true })
        } else {
          window.removeEventListener(ev, markActivity)
        }
      }
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [enabled, timeoutMs, warningWindowMs])

  return { idleWarningSeconds, resetIdleTimer }
}
