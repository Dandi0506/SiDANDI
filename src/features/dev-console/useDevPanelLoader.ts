// Hook generik pemuat data panel Developer Console dengan AbortController & sinkronisasi refresh header.
import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseDevPanelLoaderResult<T> {
  data: T | null
  loading: boolean
  err: string
  setErr: (msg: string) => void
  reload: (signal?: AbortSignal) => Promise<void>
}

export function useDevPanelLoader<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  active: boolean,
  refreshSeq: number,
  fallbackError: string,
  onSuccess?: (result: T) => void
): UseDevPanelLoaderResult<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const handledRefreshRef = useRef(0)
  const onSuccessRef = useRef(onSuccess)

  useEffect(() => {
    onSuccessRef.current = onSuccess
  }, [onSuccess])

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      setErr('')
      try {
        const result = await fetcher(signal)
        if (signal?.aborted) return
        setData(result)
        onSuccessRef.current?.(result)
      } catch (e) {
        if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) return
        setErr(e instanceof Error ? e.message : fallbackError)
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [fetcher, fallbackError]
  )

  useEffect(() => {
    if (!active) return
    const needsRefresh = refreshSeq > 0 && refreshSeq !== handledRefreshRef.current
    if (data && !needsRefresh) return
    handledRefreshRef.current = refreshSeq
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void reload(controller.signal)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, data, refreshSeq, reload])

  return { data, loading, err, setErr, reload }
}
