import { useEffect, useState } from 'react'
import {
  SAFE_FONTS_EVENT,
  getStoredSafeFontsPref,
  setStoredSafeFontsPref,
} from '../docxFontFallback'

export function useSafeFontsPreference(): [boolean, (next?: boolean) => void] {
  const [safeFonts, setSafeFonts] = useState<boolean>(() => getStoredSafeFontsPref())

  useEffect(() => {
    const onChanged = () => {
      setSafeFonts(getStoredSafeFontsPref())
    }
    window.addEventListener(SAFE_FONTS_EVENT, onChanged)
    return () => window.removeEventListener(SAFE_FONTS_EVENT, onChanged)
  }, [])

  const toggle = (explicit?: boolean) => {
    const next = typeof explicit === 'boolean' ? explicit : !getStoredSafeFontsPref()
    setStoredSafeFontsPref(next)
    setSafeFonts(next)
  }

  return [safeFonts, toggle]
}
