// Helper murni pra-proses DOCX (VML/AlternateContent/gambar mengambang) untuk pratinjau.
import PizZip from 'pizzip'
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
