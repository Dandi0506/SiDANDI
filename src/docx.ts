// Helper untuk membaca placeholder & mengisi template Word (.docx) menggunakan docxtemplater.
import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import type { Project } from './types'

export interface DocxInput {
  proyek: Project | undefined
  tanggal: string
  nomor: string
  customValues?: Record<string, string>
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

async function fetchDocxArrayBuffer(templateUrl: string): Promise<ArrayBuffer> {
  const res = await fetch(templateUrl)
  if (!res.ok) {
    throw new Error(`Template "${templateUrl}" tidak ditemukan (${res.status})`)
  }
  const buffer = await res.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  // Header ZIP standar (.docx) selalu diawali byte 0x50 0x4B ("PK")
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      `File "${templateUrl}" bukan arsip .docx yang valid (kemungkinan file tidak ada di server atau berformat .doc lama).`
    )
  }
  return buffer
}

// ---------- Cache template ----------
// Pratinjau dirender ulang setiap data berubah; tanpa cache, file template diunduh ulang di setiap ketikan.
// Panggil clearTemplateCache() setelah impor/refresh agar template yang diganti terbaca ulang.
const bufferCache = new Map<string, Promise<ArrayBuffer>>()

function getBuffer(url: string): Promise<ArrayBuffer> {
  let p = bufferCache.get(url)
  if (!p) {
    p = fetchDocxArrayBuffer(url)
    bufferCache.set(url, p)
    p.catch(() => bufferCache.delete(url)) // jangan simpan kegagalan
  }
  return p
}

export function clearTemplateCache(): void {
  bufferCache.clear()
}

// ---------- Normalisasi Tag Placeholder Terpecah XML ----------
/**
 * Menggabungkan teks di dalam `{ ... }` apabila terpecah oleh tag XML (<w:r>, <w:t>, <w:rPr>, dsb.)
 * di dalam satu paragraf/baris sehingga tag placeholder tetap utuh.
 */
function coalesceSplitPlaceholdersInXml(xml: string): string {
  return xml.replace(/\{[\s\S]*?\}/g, (rawTag) => {
    if (!rawTag.includes('<')) return rawTag
    const innerText = rawTag.replace(/<[^>]+>/g, '').trim()
    if (/^[#/^a-zA-Z0-9_.\-\s]+$/.test(innerText)) {
      return `{${innerText}}`
    }
    return rawTag
  })
}

function normalizePlaceholdersInZipBuffer(docxBuffer: ArrayBuffer): ArrayBuffer {
  const zip = new PizZip(docxBuffer)
  const xmlTargets = Object.keys(zip.files).filter((name) =>
    /^word\/(document|header\d+|footer\d+)\.xml$/.test(name)
  )

  let anyModified = false
  for (const xmlPath of xmlTargets) {
    const file = zip.file(xmlPath)
    if (!file) continue
    const originalXml = file.asText()
    const coalescedXml = coalesceSplitPlaceholdersInXml(originalXml)
    if (coalescedXml !== originalXml) {
      zip.file(xmlPath, coalescedXml)
      anyModified = true
    }
  }

  if (!anyModified) return docxBuffer

  const outBytes = zip.generate({ type: 'uint8array' })
  const copy = new Uint8Array(outBytes.byteLength)
  copy.set(outBytes)
  return copy.buffer
}

// ---------- Ekspansi Blok Proyek Terindeks (_1 -> _1.._N) ----------
/**
 * Menggandakan khusus blok baris pengalaman proyek (dimulai dari baris `{no_1}` / `{nama_proyek_1}`
 * sampai baris terakhir atribut proyek `_1`, tanpa menyentuh baris pendidikan/sertifikasi `_1`),
 * lalu menaikkan akhiran `_1` menjadi `_2`, `_3`, ..., `_${projectCount}`.
 */
export function expandIndexedProjectBlocks(
  docxBuffer: ArrayBuffer,
  projectCount?: number
): ArrayBuffer {
  const normalizedBuffer = normalizePlaceholdersInZipBuffer(docxBuffer)
  if (!projectCount || projectCount <= 1) {
    return normalizedBuffer
  }

  const zip = new PizZip(normalizedBuffer)
  const xmlTargets = Object.keys(zip.files).filter((name) =>
    /^word\/(document|header\d+|footer\d+)\.xml$/.test(name)
  )

  let anyModified = false

  for (const xmlPath of xmlTargets) {
    const file = zip.file(xmlPath)
    if (!file) continue
    const xml = file.asText()

    const trRegex = /<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g
    const matches: Array<{ full: string; start: number; end: number; plainText: string }> = []

    let m: RegExpExecArray | null
    while ((m = trRegex.exec(xml)) !== null) {
      const full = m[0]
      const plainText = full.replace(/<[^>]+>/g, '')
      matches.push({
        full,
        start: m.index,
        end: m.index + full.length,
        plainText,
      })
    }

    // Cari indeks baris awal proyek (mengandung {no_1} atau {nama_proyek_1})
    const startIdx = matches.findIndex((row) =>
      /\{\s*(?:no_1|nama_proyek_1)\s*\}/.test(row.plainText)
    )
    if (startIdx === -1) continue

    // Kumpulkan baris proyek berurutan dari startIdx sampai baris terakhir yang masih punya *_1
    // (berhenti jika ketemu baris penutup di luar item proyek)
    let endIdx = startIdx
    for (let i = startIdx; i < matches.length; i++) {
      const text = matches[i].plainText
      if (/status kepegawaian|surat refr?ensi/i.test(text)) {
        break
      }
      if (/\{[^{}\r\n]*_1\}/.test(text)) {
        endIdx = i
      }
    }

    const firstRow = matches[startIdx]
    const lastRow = matches[endIdx]
    const templateSegment = xml.slice(firstRow.start, lastRow.end)

    const generatedSegments: string[] = []
    for (let idx = 1; idx <= projectCount; idx++) {
      if (idx === 1) {
        generatedSegments.push(templateSegment)
        continue
      }

      const cloned = templateSegment.replace(
        /\{([^{}\r\n]*?)_1\}/g,
        (_fullMatch, prefix: string) => `{${prefix}_${idx}}`
      )
      generatedSegments.push(cloned)
    }

    const updatedXml =
      xml.slice(0, firstRow.start) +
      generatedSegments.join('') +
      xml.slice(lastRow.end)

    zip.file(xmlPath, updatedXml)
    anyModified = true
  }

  if (!anyModified) return normalizedBuffer

  const outBytes = zip.generate({ type: 'uint8array' })
  const copy = new Uint8Array(outBytes.byteLength)
  copy.set(outBytes)
  return copy.buffer
}

// ---------- Placeholder ----------
export async function extractPlaceholders(templateUrl: string): Promise<string[]> {
  const buffer = await getBuffer(templateUrl)
  const normalizedBuffer = normalizePlaceholdersInZipBuffer(buffer)
  const zip = new PizZip(normalizedBuffer)

  const xmlFiles = Object.keys(zip.files).filter((name) =>
    /^word\/(document|header\d+|footer\d+)\.xml$/.test(name)
  )

  const found: string[] = []
  const seen = new Set<string>()

  for (const fileName of xmlFiles) {
    const file = zip.file(fileName)
    if (!file) continue
    const xml = file.asText()
    const plainText = xml.replace(/<[^>]+>/g, '')
    const matches = plainText.matchAll(/\{([^{}]+)\}/g)
    for (const m of matches) {
      const rawKey = m[1].trim()
      if (!rawKey || /^[#/^]/.test(rawKey)) continue
      if (!seen.has(rawKey)) {
        seen.add(rawKey)
        found.push(rawKey)
      }
    }
  }

  return found
}

export async function extractFolderPlaceholders(
  files: Array<{ name: string; url: string }>
): Promise<{ allKeys: string[]; keyToFiles: Record<string, string[]> }> {
  const allKeys: string[] = []
  const seen = new Set<string>()
  const keyToFiles: Record<string, string[]> = {}

  await Promise.all(
    files.map(async (file) => {
      try {
        const keys = await extractPlaceholders(file.url)
        for (const k of keys) {
          if (!keyToFiles[k]) keyToFiles[k] = []
          if (!keyToFiles[k].includes(file.name)) {
            keyToFiles[k].push(file.name)
          }
          if (!seen.has(k)) {
            seen.add(k)
            allKeys.push(k)
          }
        }
      } catch (err) {
        console.warn(`Gagal memindai placeholder di ${file.name}:`, err)
      }
    })
  )

  return { allKeys, keyToFiles }
}

// ---------- Data untuk template ----------
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Placeholder bertitik, mis. {pegawai.nama}, dibaca docxtemplater sebagai objek bersarang. */
function setNested(target: Record<string, unknown>, key: string, value: string): void {
  const parts = key.split('.').map((s) => s.trim())
  if (parts.length < 2 || parts.some((p) => !p || BLOCKED_KEYS.has(p))) return
  let cur = target
  for (const part of parts.slice(0, -1)) {
    if (typeof cur[part] !== 'object' || cur[part] === null) cur[part] = {}
    cur = cur[part] as Record<string, unknown>
  }
  cur[parts[parts.length - 1]] = value
}

export function buildData({ proyek, tanggal, nomor, customValues }: DocxInput): Record<string, unknown> {
  const data: Record<string, unknown> = {
    nomor,
    nomor_dokumen: nomor,
    tanggal,
    tanggal_dokumen: tanggal,

    kode_proyek: proyek?.kode ?? '',
    nama_proyek: proyek?.nama ?? '',
    pic: proyek?.pic ?? '',
    pic_proyek: proyek?.pic ?? '',
    periode: proyek?.periode ?? '',
    periode_proyek: proyek?.periode ?? '',
    waktu_pelaksanaan: proyek?.periode ?? '',
    progres: proyek ? `${proyek.progres}%` : '', // sudah berisi tanda %, tulis {progres} saja di Word
    progres_angka: proyek ? String(proyek.progres) : '', // tanpa tanda %, untuk template "{progres_angka} persen"
    status_proyek: proyek?.status ?? '',
  }

  if (customValues) {
    for (const [k, v] of Object.entries(customValues)) {
      if (BLOCKED_KEYS.has(k)) continue
      data[k] = v ?? ''
      if (k.includes('.')) setNested(data, k, v ?? '')
    }
  }

  const rawNama =
    typeof data.nama === 'string' && data.nama.trim()
      ? data.nama.trim()
      : typeof data.nama_lengkap === 'string' && data.nama_lengkap.trim()
        ? data.nama_lengkap.trim()
        : typeof data.nama_tenaga_ahli === 'string' && data.nama_tenaga_ahli.trim()
          ? data.nama_tenaga_ahli.trim()
          : ''

  if (rawNama) {
    const namaAliases = [
      'nama',
      'Nama',
      'NAMA',
      'nama_lengkap',
      'Nama Lengkap',
      'NAMA LENGKAP',
      'nama_tenaga_ahli',
      'nama_personil',
      'nama_pegawai',
      'nama_penandatangan',
    ]
    for (const alias of namaAliases) {
      if (data[alias] === undefined || String(data[alias]).trim() === '') {
        data[alias] = rawNama
      }
    }
  }

  return data
}

// ---------- Render ----------
/** Ubah error docxtemplater ("Multi error") menjadi pesan yang menyebut penyebab sebenarnya. */
function explainError(err: unknown): Error {
  const e = err as {
    message?: string
    properties?: { errors?: { properties?: { explanation?: string } }[]; explanation?: string }
  }
  const list = (e.properties?.errors ?? [])
    .map((x) => x.properties?.explanation)
    .filter((x): x is string => Boolean(x))
  if (list.length > 0) return new Error('Template Word bermasalah:\n- ' + list.join('\n- '))
  if (e.properties?.explanation) return new Error('Template Word bermasalah: ' + e.properties.explanation)
  return new Error(e.message ?? 'Gagal membuat dokumen')
}

export async function renderDocx(
  templateUrl: string,
  data: Record<string, unknown>,
  projectCount?: number
): Promise<Blob> {
  const rawBuffer = await getBuffer(templateUrl)
  const expandedBuffer = expandIndexedProjectBlocks(rawBuffer, projectCount)
  const zip = new PizZip(expandedBuffer)
  try {
    const doc = new Docxtemplater(zip, {
      paragraphLoop: true,
      linebreaks: true,
      nullGetter: () => '', // placeholder tanpa nilai tampil kosong, bukan "undefined"
    })
    doc.render(data)
    return doc.getZip().generate({ type: 'blob', mimeType: DOCX_MIME })
  } catch (err) {
    throw explainError(err)
  }
}

export async function createZipFromBlobs(
  items: Array<{ filename: string; blob: Blob }>
): Promise<Blob> {
  const zip = new PizZip()
  for (const item of items) {
    const buf = await item.blob.arrayBuffer()
    zip.file(item.filename, buf)
  }
  return zip.generate({
    type: 'blob',
    mimeType: 'application/zip',
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}