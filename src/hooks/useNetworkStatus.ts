// Hook utilitas untuk memantau konektivitas jaringan browser secara real-time.
import { useEffect, useRef, useState } from 'react'

export function useNetworkStatus(onOnline?: () => void): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  )
  const onOnlineRef = useRef(onOnline)

  useEffect(() => {
    onOnlineRef.current = onOnline
  }, [onOnline])

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true)
      onOnlineRef.current?.()
    }
    const handleOffline = () => setIsOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  return isOnline
}
