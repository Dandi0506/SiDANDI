// Helper murni kompatibilitas font OOXML (.docx) & pencegahan terpotongnya baris tabel saat font berbeda antar perangkat.
import type PizZip from 'pizzip'

export type OoxmlFontFamily = 'swiss' | 'roman' | 'modern' | 'decorative'
export type OoxmlPitch = 'variable' | 'fixed'

export interface FontFallbackMeta {
  altName: string
  safeFamily: 'Arial' | 'Times New Roman' | 'Courier New'
  ooxmlFamily: OoxmlFontFamily
  pitch: OoxmlPitch
}

export const STORAGE_SAFE_FONTS_KEY = 'sidandi_docx_safe_fonts'
export const SAFE_FONTS_EVENT = 'sidandi:safe-fonts-changed'

export function getStoredSafeFontsPref(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    return localStorage.getItem(STORAGE_SAFE_FONTS_KEY) === '1'
  } catch {
    return false
  }
}

export function setStoredSafeFontsPref(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (enabled) {
        localStorage.setItem(STORAGE_SAFE_FONTS_KEY, '1')
      } else {
        localStorage.removeItem(STORAGE_SAFE_FONTS_KEY)
      }
    }
  } catch {
    // Abaikan jika storage tidak tersedia
  }
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SAFE_FONTS_EVENT, { detail: { enabled } }))
    }
  } catch {
    // Abaikan di lingkungan non-DOM
  }
}

const UNIVERSAL_CORE_FONTS = new Set([
  'arial',
  'times new roman',
  'courier new',
])

const KNOWN_FONT_MAP: Record<string, FontFallbackMeta> = {
  aptos: { altName: 'Calibri', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'aptos body': { altName: 'Calibri', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'aptos display': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'aptos narrow': { altName: 'Arial Narrow', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'aptos serif': { altName: 'Cambria', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'aptos mono': { altName: 'Courier New', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' },
  calibri: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'calibri light': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  cambria: { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'cambria math': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'times new roman': { altName: 'Liberation Serif', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  times: { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  arial: { altName: 'Liberation Sans', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'arial narrow': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'arial black': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  helvetica: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'segoe ui': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'segoe ui semibold': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  tahoma: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  verdana: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'trebuchet ms': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'bookman old style': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'century gothic': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'century schoolbook': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'palatino linotype': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  palatino: { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  georgia: { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  garamond: { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'eb garamond': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'franklin gothic book': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'franklin gothic medium': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'tw cen mt': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  poppins: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  montserrat: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  inter: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  roboto: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  lato: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'open sans': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'plus jakarta sans': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  nunito: { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  carlito: { altName: 'Calibri', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  caladea: { altName: 'Cambria', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'liberation sans': { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' },
  'liberation serif': { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' },
  'liberation mono': { altName: 'Courier New', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' },
  consolas: { altName: 'Courier New', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' },
  'courier new': { altName: 'Liberation Mono', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' },
  'lucida console': { altName: 'Courier New', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' },
}

export function resolveFontFallbackMeta(fontName: string): FontFallbackMeta {
  const clean = fontName.trim()
  const lower = clean.toLowerCase()
  const exact = KNOWN_FONT_MAP[lower]
  if (exact) return exact

  if (/mono|courier|consolas|code|fixed|terminal/i.test(lower)) {
    return { altName: 'Courier New', safeFamily: 'Courier New', ooxmlFamily: 'modern', pitch: 'fixed' }
  }
  if (/serif|roman|times|cambria|garamond|georgia|palatino|bookman|schoolbook|baskerville|bodoni|caladea/i.test(lower)) {
    return { altName: 'Times New Roman', safeFamily: 'Times New Roman', ooxmlFamily: 'roman', pitch: 'variable' }
  }
  return { altName: 'Arial', safeFamily: 'Arial', ooxmlFamily: 'swiss', pitch: 'variable' }
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function decodeXmlAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

export function collectDocumentFontNames(zip: PizZip): Set<string> {
  const found = new Set<string>()
  const names = Object.keys(zip.files)

  for (const fileName of names) {
    if (!/^word\/(document|header\d+|footer\d+|styles|footnotes|endnotes)\.xml$/.test(fileName)) {
      continue
    }
    const xml = zip.file(fileName)?.asText() ?? ''
    for (const m of xml.matchAll(/<w:rFonts\b([^>]*)\/?>/g)) {
      const attrs = m[1]
      for (const am of attrs.matchAll(/\bw:(?:ascii|hAnsi|cs|eastAsia)="([^"]+)"/g)) {
        const font = decodeXmlAttr(am[1]).trim()
        if (font && !font.startsWith('+')) {
          found.add(font)
        }
      }
    }
  }

  for (const fileName of names) {
    if (!/^word\/theme\/theme\d*\.xml$/.test(fileName)) continue
    const xml = zip.file(fileName)?.asText() ?? ''
    for (const m of xml.matchAll(/\btypeface="([^"]+)"/g)) {
      const font = decodeXmlAttr(m[1]).trim()
      if (font && !font.startsWith('+') && font.toLowerCase() !== 'none') {
        found.add(font)
      }
    }
  }

  return found
}

function insertFamilyInCtFontOrder(innerXml: string, familyVal: OoxmlFontFamily): string {
  const familyTag = `<w:family w:val="${familyVal}"/>`
  const anchorRe = /<w:(?:notTrueType|pitch|sig|embedRegular|embedBold|embedItalic|embedBoldItalic)\b/
  const m = anchorRe.exec(innerXml)
  if (m) {
    return `${innerXml.slice(0, m.index)}${familyTag}${innerXml.slice(m.index)}`
  }
  return `${innerXml}${familyTag}`
}

export function enrichFontTableXml(fontTableXml: string, usedFonts: Set<string>): string {
  if (!fontTableXml.includes('<w:fonts')) return fontTableXml

  const declaredLower = new Set<string>()
  const fontBlockRe = /<w:font\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:font>)/g

  let updated = fontTableXml.replace(
    fontBlockRe,
    (fullMatch, rawAttrs: string, rawInner?: string) => {
      const nameMatch = rawAttrs.match(/\bw:name="([^"]+)"/)
      if (!nameMatch) return fullMatch
      const fontName = decodeXmlAttr(nameMatch[1]).trim()
      if (!fontName) return fullMatch
      declaredLower.add(fontName.toLowerCase())

      const meta = resolveFontFallbackMeta(fontName)
      let inner = typeof rawInner === 'string' ? rawInner : ''
      let changed = typeof rawInner !== 'string'

      if (!/<w:altName\b/.test(inner) && meta.altName.toLowerCase() !== fontName.toLowerCase()) {
        // CT_Font schema mewajibkan <w:altName> berada di urutan paling awal di dalam <w:font>
        inner = `<w:altName w:val="${escapeXmlAttr(meta.altName)}"/>${inner}`
        changed = true
      }

      if (!/<w:family\b/.test(inner)) {
        inner = insertFamilyInCtFontOrder(inner, meta.ooxmlFamily)
        changed = true
      }

      if (!changed) return fullMatch
      return `<w:font${rawAttrs}>${inner}</w:font>`
    }
  )

  const additions: string[] = []
  for (const fontName of usedFonts) {
    const clean = fontName.trim()
    if (!clean || clean.startsWith('+') || declaredLower.has(clean.toLowerCase())) continue
    declaredLower.add(clean.toLowerCase())
    const meta = resolveFontFallbackMeta(clean)
    const altTag =
      meta.altName.toLowerCase() !== clean.toLowerCase()
        ? `<w:altName w:val="${escapeXmlAttr(meta.altName)}"/>`
        : ''
    additions.push(
      `<w:font w:name="${escapeXmlAttr(clean)}">${altTag}<w:charset w:val="00"/><w:family w:val="${meta.ooxmlFamily}"/><w:pitch w:val="${meta.pitch}"/></w:font>`
    )
  }

  if (additions.length > 0 && updated.includes('</w:fonts>')) {
    updated = updated.replace('</w:fonts>', `${additions.join('')}</w:fonts>`)
  }

  return updated
}

export function relaxExactRowHeightsForDynamicRows(xml: string): string {
  if (!xml.includes('w:hRule="exact"')) return xml

  const openTagRe = /<w:tr(?:\s[^>]*)?>/g
  const closeTag = '</w:tr>'
  let out = ''
  let lastWritten = 0
  let searchFrom = 0
  let openMatch: RegExpExecArray | null

  while ((openMatch = openTagRe.exec(xml)) !== null) {
    if (openMatch.index < searchFrom) continue

    const start = openMatch.index
    let depth = 1
    let cursor = openTagRe.lastIndex

    while (depth > 0 && cursor < xml.length) {
      const nextOpen = xml.indexOf('<w:tr', cursor)
      const nextClose = xml.indexOf(closeTag, cursor)
      if (nextClose === -1) {
        depth = 0
        cursor = xml.length
        break
      }
      if (nextOpen !== -1 && nextOpen < nextClose) {
        const afterOpen = xml[nextOpen + 5]
        if (afterOpen === '>' || afterOpen === ' ' || afterOpen === '\t' || afterOpen === '\r' || afterOpen === '\n') {
          depth += 1
          cursor = nextOpen + 5
          continue
        }
      }
      depth -= 1
      cursor = nextClose + closeTag.length
    }

    if (depth === 0) {
      const rowXml = xml.slice(start, cursor)
      if (rowXml.includes('w:hRule="exact"')) {
        const plain = rowXml.replace(/<[^>]+>/g, '')
        if (/\{[^{}]+\}/.test(plain)) {
          const relaxed = rowXml.replace(
            /(<w:trHeight\b[^>]*\bw:hRule=)"exact"([^>]*>)/g,
            '$1"atLeast"$2'
          )
          if (relaxed !== rowXml) {
            out += xml.slice(lastWritten, start) + relaxed
            lastWritten = cursor
          }
        }
      }
      searchFrom = cursor
      openTagRe.lastIndex = cursor
    }
  }

  if (lastWritten === 0) return xml
  return out + xml.slice(lastWritten)
}

export function remapXmlFontsToUniversal(xml: string, isThemeXml = false): string {
  if (isThemeXml) {
    return xml.replace(
      /(<a:(?:latin|ea|cs)\b[^>]*\btypeface=")([^"]+)("[^>]*>)/g,
      (full, prefix: string, rawFont: string, suffix: string) => {
        const clean = decodeXmlAttr(rawFont).trim()
        if (!clean || clean.startsWith('+') || clean.toLowerCase() === 'none') return full
        if (UNIVERSAL_CORE_FONTS.has(clean.toLowerCase())) return full
        const safe = resolveFontFallbackMeta(clean).safeFamily
        return `${prefix}${escapeXmlAttr(safe)}${suffix}`
      }
    )
  }

  return xml.replace(/<w:rFonts\b([^>]*?)(\/?>)/g, (full, attrs: string, close: string) => {
    let changed = false
    const nextAttrs = attrs.replace(
      /(\bw:(?:ascii|hAnsi|cs|eastAsia)=")([^"]+)(")/g,
      (attrFull, pfx: string, rawFont: string, sfx: string) => {
        const clean = decodeXmlAttr(rawFont).trim()
        if (!clean || clean.startsWith('+')) return attrFull
        if (UNIVERSAL_CORE_FONTS.has(clean.toLowerCase())) return attrFull
        const safe = resolveFontFallbackMeta(clean).safeFamily
        if (safe !== clean) {
          changed = true
          return `${pfx}${escapeXmlAttr(safe)}${sfx}`
        }
        return attrFull
      }
    )
    return changed ? `<w:rFonts${nextAttrs}${close}` : full
  })
}

export function applyDocxFontCompatibility(
  zip: PizZip,
  options?: { safeFonts?: boolean }
): boolean {
  let modified = false
  const useSafeFonts = Boolean(options?.safeFonts)

  if (useSafeFonts) {
    for (const fileName of Object.keys(zip.files)) {
      const isDocPart = /^word\/(document|header\d+|footer\d+|styles|footnotes|endnotes)\.xml$/.test(fileName)
      const isThemePart = /^word\/theme\/theme\d*\.xml$/.test(fileName)
      if (!isDocPart && !isThemePart) continue
      const file = zip.file(fileName)
      if (!file) continue
      const original = file.asText()
      const next = remapXmlFontsToUniversal(original, isThemePart)
      if (next !== original) {
        zip.file(fileName, next)
        modified = true
      }
    }
  }

  const fontTableFile = zip.file('word/fontTable.xml')
  if (fontTableFile) {
    const usedFonts = collectDocumentFontNames(zip)
    const originalTable = fontTableFile.asText()
    const nextTable = enrichFontTableXml(originalTable, usedFonts)
    if (nextTable !== originalTable) {
      zip.file('word/fontTable.xml', nextTable)
      modified = true
    }
  }

  return modified
}
