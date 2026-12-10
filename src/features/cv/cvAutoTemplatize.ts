// Engine Auto-Templatize Master CV (.docx) -> menyisipkan {nama} & {jabatan} otomatis
// khusus di bawah jangkar "menerangkan bahwa" tanpa menyentuh blok PPK, kop surat, tanggal, atau stempel.
import PizZip from 'pizzip'
import { normalizeZipTimestamps } from '../../docx.ts'

export interface AutoTemplatizeResult {
  docxBytes: Uint8Array
  converted: boolean
  alreadyHasPlaceholders: boolean
  replacedNama: boolean
  replacedJabatan: boolean
  detectedOldNama: string
  detectedOldJabatan: string
  reason?: string
}

const ANCHOR_RE =
  /menerangk?an(?:\s+dengan)?(?:\s+sebenarnya)?\s+bahwa|bahwa\s+yang\s+bersangkutan|menyatakan\s+bahwa|bertindak\s+untuk\s+dan\s+atas\s+nama/i
const STOP_BLOCK_RE = /(?:berdasarkan\s+surat|nama\s+pekerjaan|nama\s+paket|demikian\s+surat|pejabat\s+pembuat\s+komitmen)/i
const NAMA_LABEL_RE = /^nama(?:\s+(?:tenaga\s+ahli|personil|lengkap))?$/i
const JABATAN_LABEL_RE =
  /^(?:jabatan|posisi+)(?:\s*\/\s*(?:jabatan|posisi+))?(?:\s+(?:penugasan|yang\s+diusulkan|diusulkan|tenaga\s+ahli|personil|dalam\s+proyek))?$/i

function stripXmlTags(xml: string): string {
  return xml
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function replaceTextRunsInContainer(containerXml: string, newText: string): string {
  // Pertahankan <w:rPr> dari run teks pertama agar font/ukuran/bold 100% utuh
  let replaced = false
  return containerXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, () => {
    if (!replaced) {
      replaced = true
      return `<w:t xml:space="preserve">${newText}</w:t>`
    }
    return '<w:t></w:t>'
  })
}

function replaceValueAfterColonInParagraph(paraXml: string, newText: string): { xml: string; oldValue: string; changed: boolean } {
  // Cari posisi ":" di dalam urutan <w:t> dalam paragraf, lalu ganti teks setelah ":" saja
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
  let foundColon = false
  const oldValueParts: string[] = []
  let inserted = false

  const nextXml = paraXml.replace(tokenRe, (full, inner: string) => {
    if (!foundColon) {
      const colonIdx = inner.indexOf(':')
      if (colonIdx >= 0) {
        foundColon = true
        const beforeAndColon = inner.slice(0, colonIdx + 1)
        const afterColon = inner.slice(colonIdx + 1)
        if (afterColon.trim()) oldValueParts.push(afterColon.trim())
        inserted = true
        const leadingSpace = afterColon.startsWith(' ') || afterColon.length === 0 ? ' ' : ''
        return `<w:t xml:space="preserve">${beforeAndColon}${leadingSpace}${newText}</w:t>`
      }
      return full
    }
    if (inner.trim()) oldValueParts.push(inner.trim())
    if (!inserted) {
      inserted = true
      return `<w:t xml:space="preserve"> ${newText}</w:t>`
    }
    return '<w:t></w:t>'
  })

  return {
    xml: nextXml,
    oldValue: oldValueParts.join(' ').trim(),
    changed: foundColon && inserted,
  }
}

/**
 * Mengonversi master CV (.docx) lama yang berisi nama/jabatan statis menjadi template reusable
 * dengan placeholder {nama} & {jabatan} khusus di blok Tenaga Ahli (setelah "menerangkan bahwa").
 */
export function autoTemplatizeCvDocx(docxBuffer: ArrayBuffer | Uint8Array): AutoTemplatizeResult {
  const inputBytes = docxBuffer instanceof Uint8Array ? docxBuffer : new Uint8Array(docxBuffer)
  const zip = new PizZip(inputBytes)
  const docFile = zip.file('word/document.xml')
  if (!docFile) {
    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: false,
      replacedNama: false,
      replacedJabatan: false,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: 'Berkas DOCX tidak memiliki word/document.xml.',
    }
  }

  const originalXml = docFile.asText()
  const plainFull = stripXmlTags(originalXml)
  if (/\{\s*(?:nama|nama_tenaga_ahli|jabatan|posisi|posisi_yang_diusulkan)\s*\}/i.test(plainFull)) {
    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: true,
      replacedNama: false,
      replacedJabatan: false,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: 'Dokumen sudah memiliki placeholder {nama}/{jabatan}.',
    }
  }

  // Temukan posisi blok jangkar ("menerangkan bahwa" / "bahwa yang bersangkutan")
  // Kita memindai elemen top-level & row tabel secara berurutan agar posisi jangkar akurat
  let anchorPassed = false
  let replacedNama = false
  let replacedJabatan = false
  let detectedOldNama = ''
  let detectedOldJabatan = ''
  let rowsAfterAnchor = 0

  // Proses berbasis token <w:tr> (baris tabel) dan <w:p> di luar tabel
  const blockRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  const updatedXml = originalXml.replace(blockRe, (block) => {
    const plain = stripXmlTags(block)
    if (!plain) return block

    if (!anchorPassed) {
      if (ANCHOR_RE.test(plain)) {
        anchorPassed = true
      }
      return block
    }

    if (replacedNama && replacedJabatan) return block
    if (rowsAfterAnchor > 8 || STOP_BLOCK_RE.test(plain)) return block
    rowsAfterAnchor += 1

    // Pola A: Baris Tabel <w:tr> dengan >= 2 sel <w:tc>
    if (block.startsWith('<w:tr')) {
      const cellMatches = [...block.matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)]
      if (cellMatches.length >= 2) {
        const labelText = stripXmlTags(cellMatches[0]![0]).replace(/[:：]+$/, '').trim()
        // Sel nilai biasanya sel terakhir (3 kolom: Label | : | Nilai) atau sel ke-2 (2 kolom: Label | : Nilai)
        const valueCellIdx =
          cellMatches.length >= 3 && stripXmlTags(cellMatches[1]![0]) === ':'
            ? 2
            : cellMatches.length - 1
        const valueCellXml = cellMatches[valueCellIdx]![0]
        const rawVal = stripXmlTags(valueCellXml).replace(/^[:：\s]+/, '').trim()

        if (!replacedNama && NAMA_LABEL_RE.test(labelText) && rawVal) {
          replacedNama = true
          detectedOldNama = rawVal
          const newCell =
            valueCellIdx === 1 && stripXmlTags(valueCellXml).startsWith(':')
              ? replaceValueAfterColonInParagraph(valueCellXml, '{nama}').xml
              : replaceTextRunsInContainer(valueCellXml, '{nama}')
          return block.replace(valueCellXml, newCell)
        }

        if (!replacedJabatan && JABATAN_LABEL_RE.test(labelText) && rawVal) {
          replacedJabatan = true
          detectedOldJabatan = rawVal
          const newCell =
            valueCellIdx === 1 && stripXmlTags(valueCellXml).startsWith(':')
              ? replaceValueAfterColonInParagraph(valueCellXml, '{jabatan}').xml
              : replaceTextRunsInContainer(valueCellXml, '{jabatan}')
          return block.replace(valueCellXml, newCell)
        }
      }
      return block
    }

    // Pola B: Paragraf <w:p> "Label : Nilai"
    const colonIdx = plain.indexOf(':')
    if (colonIdx > 0) {
      const labelText = plain.slice(0, colonIdx).trim()
      const valText = plain.slice(colonIdx + 1).trim()
      if (!replacedNama && NAMA_LABEL_RE.test(labelText) && valText) {
        const res = replaceValueAfterColonInParagraph(block, '{nama}')
        if (res.changed) {
          replacedNama = true
          detectedOldNama = res.oldValue || valText
          return res.xml
        }
      }
      if (!replacedJabatan && JABATAN_LABEL_RE.test(labelText) && valText) {
        const res = replaceValueAfterColonInParagraph(block, '{jabatan}')
        if (res.changed) {
          replacedJabatan = true
          detectedOldJabatan = res.oldValue || valText
          return res.xml
        }
      }
    }

    return block
  })

  if (!replacedNama && !replacedJabatan) {
    return {
      docxBytes: inputBytes,
      converted: false,
      alreadyHasPlaceholders: false,
      replacedNama: false,
      replacedJabatan: false,
      detectedOldNama: '',
      detectedOldJabatan: '',
      reason: anchorPassed
        ? 'Tidak ditemukan baris Nama/Jabatan Tenaga Ahli setelah jangkar "menerangkan bahwa".'
        : 'Tidak ditemukan frasa jangkar "menerangkan bahwa" — perlu cek manual.',
    }
  }

  zip.file('word/document.xml', updatedXml)
  normalizeZipTimestamps(zip)
  const outBytes = zip.generate({ type: 'uint8array' })

  return {
    docxBytes: outBytes,
    converted: true,
    alreadyHasPlaceholders: false,
    replacedNama,
    replacedJabatan,
    detectedOldNama,
    detectedOldJabatan,
  }
}
