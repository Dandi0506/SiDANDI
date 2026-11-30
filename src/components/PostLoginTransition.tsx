import { useEffect, useRef } from 'react'
import type { AuthSession } from './LoginPage'

interface PostLoginTransitionProps {
  session: AuthSession
  onComplete: () => void
  durationMs?: number
}

/**
 * Transisi pasca-login ditiadakan: pengguna langsung masuk ke aplikasi.
 * Komponen dipertahankan (hanya memanggil onComplete sekali) agar App tidak perlu berubah.
 */
export default function PostLoginTransition({ onComplete }: PostLoginTransitionProps) {
  const doneRef = useRef(false)
  useEffect(() => {
    if (doneRef.current) return
    doneRef.current = true
    onComplete()
  }, [onComplete])
  return null
}
