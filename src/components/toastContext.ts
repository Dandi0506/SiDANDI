import { createContext, useContext } from 'react'

export type ToastTone = 'ok' | 'err' | 'warn' | 'info'

export interface ToastItem {
  id: string
  tone: ToastTone
  title?: string
  message: string
}

export interface ToastOptions {
  title?: string
  durationMs?: number
}

export interface ToastContextValue {
  pushToast: (tone: ToastTone, message: string, opts?: ToastOptions) => void
  success: (message: string, opts?: ToastOptions) => void
  error: (message: string, opts?: ToastOptions) => void
  warning: (message: string, opts?: ToastOptions) => void
  info: (message: string, opts?: ToastOptions) => void
}

const noop = () => {}

export const DEFAULT_TOAST_CONTEXT: ToastContextValue = {
  pushToast: noop,
  success: noop,
  error: noop,
  warning: noop,
  info: noop,
}

export const ToastContext = createContext<ToastContextValue>(DEFAULT_TOAST_CONTEXT)

export function useToast(): ToastContextValue {
  return useContext(ToastContext)
}
