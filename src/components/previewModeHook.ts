import { useEffect, useState } from 'react'

export type PreviewEngineMode = 'instant' | 'pdf'

export const STORAGE_PREVIEW_MODE_KEY = 'sidandi_preview_engine_mode_v1'
export const PREVIEW_MODE_EVENT = 'sidandi:preview-mode-changed'

export function getStoredPreviewMode(): PreviewEngineMode {
  try {
    if (typeof localStorage === 'undefined') return 'pdf'
    return localStorage.getItem(STORAGE_PREVIEW_MODE_KEY) === 'instant' ? 'instant' : 'pdf'
  } catch {
    return 'pdf'
  }
}

export function setStoredPreviewMode(mode: PreviewEngineMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (mode === 'instant') {
        localStorage.setItem(STORAGE_PREVIEW_MODE_KEY, 'instant')
      } else {
        localStorage.removeItem(STORAGE_PREVIEW_MODE_KEY)
      }
    }
  } catch {
    // Abaikan jika storage tidak tersedia
  }
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(PREVIEW_MODE_EVENT, { detail: { mode } }))
    }
  } catch {
    // Abaikan di lingkungan non-DOM
  }
}

export function usePreviewModePreference(): [PreviewEngineMode, (next?: PreviewEngineMode) => void] {
  const [mode, setMode] = useState<PreviewEngineMode>(() => getStoredPreviewMode())

  useEffect(() => {
    const onChanged = () => {
      setMode(getStoredPreviewMode())
    }
    window.addEventListener(PREVIEW_MODE_EVENT, onChanged)
    return () => window.removeEventListener(PREVIEW_MODE_EVENT, onChanged)
  }, [])

  const toggle = (explicit?: PreviewEngineMode) => {
    const next: PreviewEngineMode =
      explicit ?? (getStoredPreviewMode() === 'pdf' ? 'instant' : 'pdf')
    setStoredPreviewMode(next)
    setMode(next)
  }

  return [mode, toggle]
}
