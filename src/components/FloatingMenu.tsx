import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface FloatingMenuPos {
  top: number
  left: number
  openUp: boolean
}

export function computeFloatingMenuPosition(
  anchorEl: HTMLElement,
  opts?: { menuWidth?: number; estimatedHeight?: number }
): FloatingMenuPos {
  const rect = anchorEl.getBoundingClientRect()
  const menuWidth = opts?.menuWidth ?? 196
  const estHeight = opts?.estimatedHeight ?? 190
  const openUp = rect.bottom + estHeight > window.innerHeight - 12
  const left = Math.max(12, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 12))
  const top = openUp
    ? Math.max(12, rect.top - 6)
    : Math.min(rect.bottom + 6, window.innerHeight - 12)
  return { top, left, openUp }
}

interface FloatingMenuProps {
  open: boolean
  pos: FloatingMenuPos | null
  onClose: () => void
  minWidth?: number
  children: ReactNode
}

export function FloatingMenu({
  open,
  pos,
  onClose,
  minWidth = 196,
  children,
}: FloatingMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      if (target.closest('[data-floating-menu-trigger="1"]')) return
      onClose()
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onClose, true)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onClose, true)
      window.removeEventListener('resize', onClose)
    }
  }, [open, onClose])

  if (!open || !pos || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={menuRef}
      className="header-dropdown-menu"
      role="menu"
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        right: 'auto',
        bottom: 'auto',
        marginTop: 0,
        minWidth,
        zIndex: 1200,
        transform: pos.openUp ? 'translateY(-100%)' : undefined,
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.24)',
      }}
    >
      {children}
    </div>,
    document.body
  )
}
