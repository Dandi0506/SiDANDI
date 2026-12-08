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
