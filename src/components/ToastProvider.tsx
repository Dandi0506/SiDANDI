// Sistem notifikasi toast enterprise terpadu untuk menggantikan window.alert.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ToastContext, type ToastItem, type ToastOptions, type ToastTone } from './toastContext'

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const timersRef = useRef<Map<string, number>>(new Map())

  const dismiss = useCallback((id: string) => {
    const t = timersRef.current.get(id)
    if (t !== undefined) {
      window.clearTimeout(t)
      timersRef.current.delete(id)
    }
    setItems((prev) => prev.filter((it) => it.id !== id))
  }, [])

  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const t of timers.values()) {
        window.clearTimeout(t)
      }
      timers.clear()
    }
  }, [])

  const pushToast = useCallback(
    (tone: ToastTone, message: string, opts?: ToastOptions) => {
      const cleanMsg = String(message || '').trim()
      if (!cleanMsg) return
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const durationMs = opts?.durationMs ?? (tone === 'err' || tone === 'warn' ? 6500 : 4500)

      setItems((prev) => [...prev.slice(-4), { id, tone, title: opts?.title, message: cleanMsg }])
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id)
        setItems((prev) => prev.filter((it) => it.id !== id))
      }, durationMs)
      timersRef.current.set(id, timer)
    },
    []
  )

  const success = useCallback(
    (message: string, opts?: ToastOptions) => pushToast('ok', message, opts),
    [pushToast]
  )
  const error = useCallback(
    (message: string, opts?: ToastOptions) => pushToast('err', message, opts),
    [pushToast]
  )
  const warning = useCallback(
    (message: string, opts?: ToastOptions) => pushToast('warn', message, opts),
    [pushToast]
  )
  const info = useCallback(
    (message: string, opts?: ToastOptions) => pushToast('info', message, opts),
    [pushToast]
  )

  return (
    <ToastContext.Provider value={{ pushToast, success, error, warning, info }}>
      {children}
      {items.length > 0 && (
        <div className="app-toast-stack noprint" aria-label="Notifikasi aplikasi">
          {items.map((item) => (
            <div
              key={item.id}
              className={`app-toast ${item.tone}`}
              role={item.tone === 'err' || item.tone === 'warn' ? 'alert' : 'status'}
              aria-live={item.tone === 'err' || item.tone === 'warn' ? 'assertive' : 'polite'}
            >
              <div className="app-toast-body">
                {item.title && <div className="app-toast-title">{item.title}</div>}
                <div className="app-toast-msg">{item.message}</div>
              </div>
              <button
                type="button"
                className="app-toast-close"
                aria-label="Tutup notifikasi"
                onClick={() => dismiss(item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}
