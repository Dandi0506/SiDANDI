// Helper murni pra-proses DOCX (VML/AlternateContent/gambar mengambang/font fallback HTML) untuk pratinjau.
import PizZip from 'pizzip'
import { renderAsync } from 'docx-preview'
import type { FloatingImageMeta } from './types'

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  const CHUNK = 8192
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]))
  }
  return btoa(chunks.join(''))
}

export function utf8ToBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str)
  return uint8ArrayToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function getMimeFromExt(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'svg':
      return 'image/svg+xml'
    case 'emf':
    case 'wmf':
      return 'image/png'
    default:
      return 'image/png'
  }
}

export async function prepareDocxForPreview(docxBlob: Blob): Promise<{
  blob: Blob
  floatingImages: FloatingImageMeta[]
}> {
  const floatingImages: FloatingImageMeta[] = []

  try {
    const buf = await docxBlob.arrayBuffer()
    const zip = new PizZip(buf)

    const mediaMapByPart: Record<string, Record<string, string>> = {}
    const relFiles = Object.keys(zip.files).filter((f) =>
      /^word\/_rels\/(document|header\d+|footer\d+)\.xml\.rels$/.test(f)
    )

    for (const relPath of relFiles) {
      const partPath = relPath.replace('word/_rels/', 'word/').replace(/\.rels$/, '')
      const partMap: Record<string, string> = (mediaMapByPart[partPath] ??= {})
      const relXml = zip.file(relPath)?.asText() ?? ''
      const relMatches = relXml.matchAll(
        /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g
      )
      for (const m of relMatches) {
        const rId = m[1]
        const target = m[2].replace(/^\/?word\//, '')
        const mediaPath = target.startsWith('media/')
          ? `word/${target}`
          : `word/${target.replace(/^\.\.\//, '')}`
        const mediaFile = zip.file(mediaPath)
        if (mediaFile) {
          const b64 = uint8ArrayToBase64(mediaFile.asUint8Array())
          partMap[rId] = `data:${getMimeFromExt(mediaPath)};base64,${b64}`
        }
      }
    }

    const xmlTargets = Object.keys(zip.files).filter((f) =>
      /^word\/(document|header\d+|footer\d+)\.xml$/.test(f)
    )

    let anyFileModified = false

    for (const xmlPath of xmlTargets) {
      const file = zip.file(xmlPath)
      if (!file) continue
      let xml = file.asText()
      let modified = false
      const mediaMap = mediaMapByPart[xmlPath] ?? {}

      if (xml.includes('<mc:AlternateContent>')) {
        xml = xml.replace(
          /<mc:AlternateContent>[\s\S]*?<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>[\s\S]*?<\/mc:AlternateContent>/g,
          '$1'
        )
        modified = true
      }

      const anchorRegex = /<wp:anchor\b([^>]*)>([\s\S]*?)<\/wp:anchor>/g
      let anchorMatch: RegExpExecArray | null
      while ((anchorMatch = anchorRegex.exec(xml)) !== null) {
        const attrs = anchorMatch[1]
        const body = anchorMatch[2]
        const blipMatch = body.match(/<a:blip\b[^>]*r:embed="([^"]+)"/)
        if (!blipMatch) continue

        const rId = blipMatch[1]
        const dataUrl = mediaMap[rId]
        if (!dataUrl) continue

        const extMatch = body.match(/<wp:extent\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/)
        const posHMatch = body.match(
          /<wp:positionH\b[^>]*relativeFrom="([^"]+)"[^>]*>[\s\S]*?<wp:posOffset>(-?\d+)<\/wp:posOffset>/
        )
        const posVMatch = body.match(
          /<wp:positionV\b[^>]*relativeFrom="([^"]+)"[^>]*>[\s\S]*?<wp:posOffset>(-?\d+)<\/wp:posOffset>/
        )

        const emuToPx = (emu: string) => Math.round(parseInt(emu, 10) / 9525)

        floatingImages.push({
          rId,
          dataUrl,
          widthPx: extMatch ? emuToPx(extMatch[1]) : 100,
          heightPx: extMatch ? emuToPx(extMatch[2]) : 100,
          leftPx: posHMatch ? emuToPx(posHMatch[2]) : 0,
          topPx: posVMatch ? emuToPx(posVMatch[2]) : 0,
          relH: posHMatch ? posHMatch[1] : 'column',
          relV: posVMatch ? posVMatch[1] : 'paragraph',
          behindDoc: /behindDoc="1"/.test(attrs),
        })
      }

      if (xml.includes('v:imagedata')) {
        xml = xml.replace(
          /<v:shape\b([^>]*)>[\s\S]*?<v:imagedata\b[^>]*r:id="([^"]+)"[^>]*\/?>[\s\S]*?<\/v:shape>/g,
          (_match, shapeAttrs: string, rId: string) => {
            const wMatch = shapeAttrs.match(/width:\s*([0-9.]+)(pt|px|in|cm|mm)/i)
            const hMatch = shapeAttrs.match(/height:\s*([0-9.]+)(pt|px|in|cm|mm)/i)
            const toEmu = (val: string, unit: string) => {
              const n = parseFloat(val)
              switch (unit.toLowerCase()) {
                case 'in':
                  return Math.round(n * 914400)
                case 'cm':
                  return Math.round(n * 360000)
                case 'mm':
                  return Math.round(n * 36000)
                case 'px':
                  return Math.round(n * 9525)
                default:
                  return Math.round(n * 12700)
              }
            }
            const cx = wMatch ? toEmu(wMatch[1], wMatch[2]) : 1500000
            const cy = hMatch ? toEmu(hMatch[1], hMatch[2]) : 1500000

            modified = true
            return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
          }
        )
      }

      if (modified) {
        anyFileModified = true
        zip.file(xmlPath, xml)
      }
    }

    if (!anyFileModified) return { blob: docxBlob, floatingImages }
    const outBlob = zip.generate({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    return { blob: outBlob, floatingImages }
  } catch {
    return { blob: docxBlob, floatingImages }
  }
}

export function appendMetricWebFontFallbacks(fontFamilyValue: string): string {
  const raw = String(fontFamilyValue || '').trim()
  if (!raw) return raw
  const lower = raw.toLowerCase()
  let extras: string[]
  if (/(?:calibri|aptos|segoe\s+ui)/i.test(lower)) {
    extras = ["'Carlito'", "'Arimo'", 'sans-serif']
  } else if (/(?:cambria|georgia)/i.test(lower)) {
    extras = ["'Caladea'", "'Tinos'", 'serif']
  } else if (/(?:times\s+new\s+roman|\btimes\b|garamond|bookman|palatino|century\s+schoolbook)/i.test(lower)) {
    extras = ["'Tinos'", "'Caladea'", 'serif']
  } else if (/(?:arial|helvetica|tahoma|verdana|century\s+gothic|trebuchet|franklin\s+gothic|inter|poppins|roboto)/i.test(lower)) {
    extras = ["'Arimo'", "'Carlito'", 'sans-serif']
  } else if (/(?:courier|consolas|lucida\s+console|monaco)/i.test(lower)) {
    extras = ["'Cousine'", 'monospace']
  } else {
    return raw
  }

  const existingTokens = new Set(
    raw
      .split(',')
      .map((part) => part.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
      .filter(Boolean)
  )
  const toAppend = extras.filter((candidate) => {
    const clean = candidate.replace(/^['"]|['"]$/g, '').toLowerCase()
    return !existingTokens.has(clean)
  })
  return toAppend.length > 0 ? `${raw}, ${toAppend.join(', ')}` : raw
}

export function buildDocxPreviewFontFallbackCss(): string {
  const aliases: Array<[string, string[]]> = [
    ['Aptos', ['Calibri', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Aptos Body', ['Calibri', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Aptos Display', ['Calibri', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Calibri', ['Calibri', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Calibri Light', ['Calibri Light', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Cambria', ['Cambria', 'Caladea', 'Tinos', 'Liberation Serif', 'Times New Roman']],
    ['Times New Roman', ['Times New Roman', 'Tinos', 'Liberation Serif', 'Caladea', 'Georgia']],
    ['Arial', ['Arial', 'Arimo', 'Liberation Sans', 'Carlito']],
    ['Arial Narrow', ['Arial Narrow', 'Arimo', 'Liberation Sans Narrow', 'Carlito', 'Arial']],
    ['Bookman Old Style', ['Bookman Old Style', 'Tinos', 'Caladea', 'URW Bookman', 'Liberation Serif', 'Times New Roman']],
    ['Century Gothic', ['Century Gothic', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Segoe UI', ['Segoe UI', 'Carlito', 'Arimo', 'Liberation Sans', 'Arial']],
    ['Georgia', ['Georgia', 'Caladea', 'Tinos', 'Liberation Serif', 'Times New Roman']],
    ['Garamond', ['Garamond', 'Tinos', 'Caladea', 'EB Garamond', 'Liberation Serif', 'Times New Roman']],
    ['Courier New', ['Courier New', 'Cousine', 'Liberation Mono']],
    ['Consolas', ['Consolas', 'Cousine', 'Liberation Mono', 'Courier New']],
  ]

  const rules: string[] = []
  for (const [family, targets] of aliases) {
    const srcList = targets.map((t) => `local('${t}')`).join(', ')
    for (const weight of ['normal', 'bold']) {
      for (const style of ['normal', 'italic']) {
        rules.push(
          `@font-face { font-family: '${family}'; src: ${srcList}; font-weight: ${weight}; font-style: ${style}; font-display: swap; }`
        )
      }
    }
  }
  return rules.join('\n')
}

export function applyDocxPreviewFontFallback(container: HTMLElement): void {
  if (!container.querySelector('style[data-sidandi-font-fallback="1"]')) {
    const style = document.createElement('style')
    style.setAttribute('data-sidandi-font-fallback', '1')
    style.textContent = buildDocxPreviewFontFallbackCss()
    container.prepend(style)
  }

  for (const styleEl of Array.from(container.querySelectorAll('style'))) {
    if (styleEl.getAttribute('data-sidandi-font-fallback') === '1') continue
    if (styleEl.getAttribute('data-sidandi-font-rewritten') === '1') continue
    const cssText = styleEl.textContent ?? ''
    if (cssText.includes('font-family')) {
      styleEl.textContent = cssText.replace(
        /font-family\s*:\s*([^;}]+)(?=[;}])/gi,
        (_m, val: string) => `font-family: ${appendMetricWebFontFallbacks(val)}`
      )
    }
    styleEl.setAttribute('data-sidandi-font-rewritten', '1')
  }

  for (const el of Array.from(container.querySelectorAll<HTMLElement>('[style*="font-family"]'))) {
    if (el.getAttribute('data-sidandi-font-rewritten') === '1') continue
    const current = el.style.fontFamily
    if (current) {
      el.style.fontFamily = appendMetricWebFontFallbacks(current)
    }
    el.setAttribute('data-sidandi-font-rewritten', '1')
  }
}

export function appendFloatingImagesOverlay(
  container: HTMLElement,
  floatingImages: FloatingImageMeta[]
): void {
  if (floatingImages.length === 0) return
  const sectionEl = container.querySelector('section.docx-viewer') as HTMLElement | null
  if (!sectionEl) return

  const renderedSrcs = new Set(
    Array.from(sectionEl.querySelectorAll('img')).map((img) => img.getAttribute('src') || '')
  )
  const padLeft = parseFloat(sectionEl.style.paddingLeft || '72') || 72
  const padTop = parseFloat(sectionEl.style.paddingTop || '72') || 72

  for (const item of floatingImages) {
    if (renderedSrcs.has(item.dataUrl)) continue
    const overlayImg = document.createElement('img')
    overlayImg.src = item.dataUrl
    overlayImg.alt = ''
    overlayImg.style.position = 'absolute'
    overlayImg.style.width = `${item.widthPx}px`
    overlayImg.style.height = `${item.heightPx}px`
    overlayImg.style.pointerEvents = 'none'
    overlayImg.style.zIndex = item.behindDoc ? '1' : '5'

    const leftBase = item.relH === 'page' ? 0 : padLeft
    const topBase = item.relV === 'page' ? 0 : padTop
    overlayImg.style.left = `${Math.max(0, leftBase + item.leftPx)}px`
    overlayImg.style.top = `${Math.max(0, topBase + item.topPx)}px`

    sectionEl.appendChild(overlayImg)
  }
}

const docxResizeObservers = new WeakMap<HTMLElement, ResizeObserver>()

function applyPerPageTransformScale(targetEl: HTMLElement): void {
  const availW = Math.max(240, (targetEl.clientWidth || 680) - 12)
  const wraps = Array.from(targetEl.querySelectorAll<HTMLElement>('.docx-scaled-page-wrap'))
  for (const wrap of wraps) {
    const sec = wrap.firstElementChild as HTMLElement | null
    if (!sec) continue
    sec.style.transform = ''
    sec.style.transformOrigin = 'top left'
    sec.style.margin = '0'
    const rawW = sec.scrollWidth || sec.offsetWidth || parseFloat(sec.style.width || '') || 794
    const rawH = sec.scrollHeight || sec.offsetHeight || parseFloat(sec.style.minHeight || '') || 1123
    const scale = Math.max(0.32, Math.min(1, availW / rawW))
    const scaledW = Math.round(rawW * scale)
    const scaledH = Math.ceil(rawH * scale)
    sec.style.transform = scale < 0.999 ? `scale(${scale})` : ''
    wrap.style.width = `${scaledW}px`
    wrap.style.height = `${scaledH}px`
  }
}

export async function renderDocxHtmlFallback(
  docxBlob: Blob,
  targetEl: HTMLElement,
  options?: { fitContainer?: boolean; signal?: AbortSignal }
): Promise<void> {
  const { blob: previewableBlob, floatingImages } = await prepareDocxForPreview(docxBlob)
  if (options?.signal?.aborted) return

  const tempContainer = document.createElement('div')
  await renderAsync(previewableBlob, tempContainer, undefined, {
    className: 'docx-viewer',
    inWrapper: true,
    ignoreWidth: false,
    ignoreHeight: false,
    ignoreFonts: false,
    breakPages: true,
    experimental: true,
    useBase64URL: true,
    renderHeaders: true,
    renderFooters: true,
  })
  if (options?.signal?.aborted) return

  appendFloatingImagesOverlay(tempContainer, floatingImages)
  applyDocxPreviewFontFallback(tempContainer)

  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 350)),
    ])
    if (options?.signal?.aborted) return
  }

  // Bungkus tiap halaman (section.docx-viewer) agar scaling Portrait/Landscape konsisten di semua browser (Chrome/Firefox/Safari)
  if (options?.fitContainer) {
    const sections = Array.from(tempContainer.querySelectorAll('section.docx-viewer')) as HTMLElement[]
    for (const sec of sections) {
      const parent = sec.parentElement
      if (!parent) continue
      const wrap = document.createElement('div')
      wrap.className = 'docx-scaled-page-wrap'
      parent.insertBefore(wrap, sec)
      wrap.appendChild(sec)
    }
  }

  targetEl.replaceChildren(...Array.from(tempContainer.childNodes))

  const prevObs = docxResizeObservers.get(targetEl)
  if (prevObs) {
    prevObs.disconnect()
    docxResizeObservers.delete(targetEl)
  }

  if (options?.fitContainer) {
    applyPerPageTransformScale(targetEl)
    if (typeof ResizeObserver !== 'undefined') {
      let rafId = 0
      const obs = new ResizeObserver(() => {
        window.cancelAnimationFrame(rafId)
        rafId = window.requestAnimationFrame(() => applyPerPageTransformScale(targetEl))
      })
      obs.observe(targetEl)
      docxResizeObservers.set(targetEl, obs)
    }
  }
}
