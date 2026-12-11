import { useState, type ReactNode } from 'react'
import { FloatingMenu } from './FloatingMenu'
import { computeFloatingMenuPosition, type FloatingMenuPos } from './floatingMenuPosition'

export interface OverflowMenuItem {
  id: string
  label: string
  icon?: ReactNode
  title?: string
  disabled?: boolean
  danger?: boolean
  hidden?: boolean
  onClick: () => void
}

interface OverflowMenuButtonProps {
  items: OverflowMenuItem[]
  disabled?: boolean
  title?: string
  ariaLabel?: string
  compact?: boolean
  minWidth?: number
}

export function OverflowMenuButton({
  items,
  disabled = false,
  title = 'Aksi lainnya',
  ariaLabel = 'Aksi lainnya',
  compact = false,
  minWidth = 200,
}: OverflowMenuButtonProps) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<FloatingMenuPos | null>(null)

  const visibleItems = items.filter((it) => !it.hidden)
  if (visibleItems.length === 0) return null

  return (
    <>
      <button
        type="button"
        className="btn o icon"
        data-floating-menu-trigger="1"
        data-tip={!open && title ? title : undefined}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        style={
          compact
            ? { padding: '4px 8px', minHeight: 'auto', minWidth: 30, fontSize: 15, lineHeight: 1 }
            : { minWidth: 36, fontSize: 16, lineHeight: 1 }
        }
        onClick={(ev) => {
          ev.stopPropagation()
          if (open) {
            setOpen(false)
            return
          }
          setPos(
            computeFloatingMenuPosition(ev.currentTarget, {
              menuWidth: minWidth,
              estimatedHeight: Math.min(280, visibleItems.length * 40 + 16),
            })
          )
          setOpen(true)
        }}
      >
        ⋮
      </button>

      <FloatingMenu open={open} pos={pos} onClose={() => setOpen(false)} minWidth={minWidth}>
        {visibleItems.map((it) => (
          <button
            key={it.id}
            type="button"
            role="menuitem"
            className={`header-dropdown-item${it.danger ? ' danger' : ''}`}
            title={it.title}
            disabled={it.disabled}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              textAlign: 'left',
            }}
            onClick={() => {
              setOpen(false)
              it.onClick()
            }}
          >
            {it.icon && <span style={{ display: 'inline-flex', flexShrink: 0 }}>{it.icon}</span>}
            <span>{it.label}</span>
          </button>
        ))}
      </FloatingMenu>
    </>
  )
}
