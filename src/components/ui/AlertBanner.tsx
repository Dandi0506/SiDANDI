// Komponen presentasi murni untuk banner umpan balik dan peringatan terstandar.
import type { CSSProperties, ReactNode } from 'react'

export type AlertTone = 'ok' | 'err' | 'warn' | 'info'

export interface AlertBannerProps {
  tone: AlertTone
  children: ReactNode
  className?: string
  style?: CSSProperties
}

export function AlertBanner({ tone, children, className = '', style }: AlertBannerProps) {
  const role = tone === 'err' || tone === 'warn' ? 'alert' : 'status'
  const mergedClass = `alert ${tone}${className ? ` ${className}` : ''}`
  return (
    <div role={role} className={mergedClass} style={style}>
      {children}
    </div>
  )
}
