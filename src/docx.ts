// Helper untuk membaca placeholder & mengisi template Word (.docx) menggunakan docxtemplater.
import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import ImageModule from 'docxtemplater-image-module-free'
import type { Project } from './types'
import {
  applyDocxFontCompatibility,
  getStoredSafeFontsPref,
  relaxExactRowHeightsForDynamicRows,
} from './docxFontFallback.ts'
import {
  extractCvNomorSurat,
  patchCvNomorSuratInZip,
  type CvNomorSuratInfo,
} from './features/cv/cvNomorSurat.ts'

export interface DocxInput {
  proyek: Project | undefined
  tanggal: string
  nomor: string
  customValues?: Record<string, unknown>
}

interface TrSpan {
  full: string
  start: number
  end: number
  plainText: string
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
// Gunakan waktu lokal 2020-01-01 00:00:00 (bukan Date.UTC) karena PizZip menulis DOS timestamp
// memakai date.getFullYear()/getHours()/getMinutes() lokal, sehingga hash .docx 100% identik
// lintas hard-refresh maupun lintas zona waktu (WIB/WITA/WIT/UTC).
const DETERMINISTIC_ZIP_DATE = new Date(2020, 0, 1, 0, 0, 0, 0)
const EMPTY_PLACEHOLDER_FALLBACK = 'Belum diisi'

export function normalizeZipTimestamps(zip: PizZip, fixedDate: Date = DETERMINISTIC_ZIP_DATE): PizZip {
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name] as PizZip.ZipObject & {
      date?: Date
      options?: { date?: Date }
    }
    if (!entry) continue
    entry.date = fixedDate
    if (entry.options && typeof entry.options === 'object') {
      entry.options.date = fixedDate
    }
  }
  return zip
}
const IMAGE_PLACEHOLDER_KEYS = new Set([
  'ttd',
  '%ttd',
  'tanda_tangan',
  '%tanda_tangan',
  'ttd_gambar',
  '%ttd_gambar',
])

const ttdBufferRegistry = new Map<string, Uint8Array>()
let ttdTokenSeq = 0
const MAX_TTD_REGISTRY_ENTRIES = 64

function isBinaryBuffer(val: unknown): val is ArrayBuffer | ArrayBufferView {
  return val instanceof ArrayBuffer || ArrayBuffer.isView(val)
}

function toArrayBuffer(val: unknown): ArrayBuffer | null {
  if (!val) return null
  if (val instanceof ArrayBuffer) {
    return val.byteLength > 0 ? val : null
  }
  if (ArrayBuffer.isView(val)) {
    if (val.byteLength <= 0) return null
    const view = new Uint8Array(val.buffer, val.byteOffset, val.byteLength)
    const copy = new Uint8Array(view.byteLength)
    copy.set(view)
    return copy.buffer
  }
  return null
}

function toUint8Array(val: unknown): Uint8Array | null {
  const buf = toArrayBuffer(val)
  if (!buf || buf.byteLength <= 0) return null
  return new Uint8Array(buf)
}

function registerTtdBytes(val: unknown): string {
  const bytes = toUint8Array(val)
  if (!bytes || bytes.byteLength <= 0) return ''
  // Gunakan token unik per registrasi agar TTD dokumen sebelumnya tidak bocor ke dokumen berikutnya
  const token = `__SIDANDI_TTD_${++ttdTokenSeq}__`
  ttdBufferRegistry.set(token, bytes)
  while (ttdBufferRegistry.size > MAX_TTD_REGISTRY_ENTRIES) {
    const oldest = ttdBufferRegistry.keys().next().value
    if (oldest === undefined) break
    ttdBufferRegistry.delete(oldest)
  }
  return token
}

function resolveTtdBytes(tagValue?: unknown): Uint8Array | null {
  if (typeof tagValue === 'string') {
    const cleanToken = tagValue.trim()
    if (!cleanToken) return null
    const fromMap = ttdBufferRegistry.get(cleanToken)
    if (fromMap && fromMap.byteLength > 0) return fromMap
    return null
  }
  const direct = toUint8Array(tagValue)
  if (direct && direct.byteLength > 0) return direct
  return null
}

function isImageKey(key: string): boolean {
  const trimmed = key.trim()
  if (trimmed.startsWith('%')) return true
  const clean = trimmed.replace(/^%+/, '').toLowerCase()
  return clean === 'ttd' || clean === 'tanda_tangan' || clean === 'ttd_gambar'
}

function isDimensionKey(key: string): boolean {
  return /^(?:ttd_width_px|ttd_height_px)$/i.test(key.trim())
}

function cleanPipeArtifact(raw: unknown): string {
  return String(raw ?? '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()
}

function isSuratReferensiPlaceholder(key: string): boolean {
  return /^(?:surat_referensi|surat_refrensi|surat_referensi_dari_pengguna_jasa|surat_refrensi_dari_pengguna_jasa)(?:_\d+)?$/i.test(
    key.trim()
  )
}

function normalizeFilledValue(key: string, rawVal: unknown): unknown {
  if (isImageKey(key)) {
    if (typeof rawVal === 'string' && ttdBufferRegistry.has(rawVal)) {
      return rawVal
    }
    return registerTtdBytes(rawVal)
  }
  if (isDimensionKey(key)) {
    const n = Number(rawVal)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 80
  }
  if (isBinaryBuffer(rawVal)) {
    return toUint8Array(rawVal) ?? ''
  }
  const clean = cleanPipeArtifact(rawVal)
  if (isSuratReferensiPlaceholder(key)) {
    return clean || 'Terlampir'
  }
  return clean || EMPTY_PLACEHOLDER_FALLBACK
}

async function fetchDocxArrayBuffer(templateUrl: string): Promise<ArrayBuffer> {
  const res = await fetch(templateUrl, { cache: 'no-cache' })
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
const bufferCache = new Map<string, Promise<ArrayBuffer>>()

function getBuffer(url: string): Promise<ArrayBuffer> {
  let p = bufferCache.get(url)
  if (!p) {
    p = fetchDocxArrayBuffer(url)
    bufferCache.set(url, p)
    p.catch(() => bufferCache.delete(url))
  }
  return p
}

export function clearTemplateCache(): void {
  bufferCache.clear()
}

export async function inspectTemplateNomorSurat(templateUrl: string): Promise<CvNomorSuratInfo> {
  const rawBuffer = await getBuffer(templateUrl)
  return extractCvNomorSurat(rawBuffer)
}

// ---------- Normalisasi Tag Placeholder Terpecah XML ----------
function coalesceSplitPlaceholdersInXml(xml: string): string {
  return xml.replace(/\{[\s\S]*?\}/g, (rawTag) => {
    if (!rawTag.includes('<')) return rawTag
    if (/<\/?w:(?:p|tc|tr|tbl)[\s>/]/.test(rawTag)) return rawTag
    const innerText = rawTag.slice(1, -1).replace(/<[^>]+>/g, '').trim()
    if (innerText && /^[#/^%a-zA-Z0-9_.\-\s]+$/.test(innerText)) {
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

  normalizeZipTimestamps(zip)
  const outBytes = zip.generate({ type: 'uint8array' })
  const copy = new Uint8Array(outBytes.byteLength)
  copy.set(outBytes)
  return copy.buffer
}

// ---------- Ekstraksi Baris <w:tr> Berbasis Kedalaman Tag ----------
function extractTopLevelTrSpans(xml: string): TrSpan[] {
  const spans: TrSpan[] = []
  const openTagRe = /<w:tr(?:\s[^>]*)?>/g
  const closeTag = '</w:tr>'

  let openMatch: RegExpExecArray | null
  let searchFrom = 0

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
        const afterOpenChar = xml[nextOpen + 5]
        if (
          afterOpenChar === '>' ||
          afterOpenChar === ' ' ||
          afterOpenChar === '\t' ||
          afterOpenChar === '\r' ||
          afterOpenChar === '\n'
        ) {
          depth += 1
          cursor = nextOpen + 5
          continue
        }
      }

      depth -= 1
      cursor = nextClose + closeTag.length
    }

    if (depth === 0) {
      const full = xml.slice(start, cursor)
      const plainText = full.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      spans.push({ full, start, end: cursor, plainText })
      searchFrom = cursor
      openTagRe.lastIndex = cursor
    }
  }

  return spans
}

// ---------- Ekspansi Blok Proyek Terindeks (_1 -> _1.._N) ----------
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

    const matches = extractTopLevelTrSpans(xml)
    if (matches.length === 0) continue

    let startIdx = matches.findIndex((row) =>
      /\{\s*(?:no_1|nama_proyek_1)\s*\}/.test(row.plainText)
    )
    if (startIdx === -1) {
      startIdx = matches.findIndex((row) =>
        /\{\s*[a-zA-Z0-9_.-]+?_1\s*\}/.test(row.plainText)
      )
    }
    if (startIdx === -1) continue

    let lastIndexedRowIdx = startIdx
    for (let i = startIdx; i < matches.length; i++) {
      const text = matches[i].plainText
      if (
        /daftar riwayat hidup ini saya buat|yang membuat pernyataan|tempat_tanggal_pernyataan/i.test(
          text
        )
      ) {
        break
      }
      if (
        i > startIdx &&
        !/\{\s*[a-zA-Z0-9_.-]+?_1\s*\}/.test(text) &&
        matches[i].start > matches[i - 1].end + 32
      ) {
        break
      }
      if (/\{\s*[a-zA-Z0-9_.-]+?_1\s*\}/.test(text)) {
        lastIndexedRowIdx = i
      }
    }

    for (let i = lastIndexedRowIdx + 1; i < matches.length; i++) {
      const text = matches[i].plainText
      if (
        /daftar riwayat hidup ini saya buat|yang membuat pernyataan|tempat_tanggal_pernyataan/i.test(text) ||
        /\{[^{}]+\}/.test(text) ||
        matches[i].start > matches[i - 1].end + 32
      ) {
        break
      }
      lastIndexedRowIdx = i
    }

    const firstRow = matches[startIdx]
    const lastRow = matches[lastIndexedRowIdx]
    const templateSegment = xml.slice(firstRow.start, lastRow.end)

    const generatedSegments: string[] = [templateSegment]
    for (let idx = 2; idx <= projectCount; idx++) {
      const cloned = templateSegment.replace(
        /\{\s*([a-zA-Z0-9_.-]+?)_1\s*\}/g,
        (_fullMatch, keyPrefix: string) => `{${keyPrefix}_${idx}}`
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

  normalizeZipTimestamps(zip)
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
  files: Array<{ name: string; url: string }>,
  onProgress?: (current: number, total: number, fileName: string) => void
): Promise<{ allKeys: string[]; keyToFiles: Record<string, string[]> }> {
  const allKeys: string[] = []
  const seen = new Set<string>()
  const keyToFiles: Record<string, string[]> = {}

  // Proses antrean berurutan (1 per 1) agar tidak membebani jaringan & CPU saat folder berisi banyak dokumen
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!
    onProgress?.(i + 1, files.length, file.name)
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
  }

  return { allKeys, keyToFiles }
}

function extractKeysFromXmlBuffer(docxBuffer: ArrayBuffer): string[] {
  const zip = new PizZip(docxBuffer)
  const xmlFiles = Object.keys(zip.files).filter((name) =>
    /^word\/(document|header\d+|footer\d+)\.xml$/.test(name)
  )
  const keys: string[] = []
  const seen = new Set<string>()
  for (const fileName of xmlFiles) {
    const file = zip.file(fileName)
    if (!file) continue
    const plainText = file.asText().replace(/<[^>]+>/g, '')
    for (const m of plainText.matchAll(/\{([^{}]+)\}/g)) {
      const rawKey = m[1].trim()
      if (!rawKey || /^[#/^]/.test(rawKey)) continue
      if (!seen.has(rawKey)) {
        seen.add(rawKey)
        keys.push(rawKey)
      }
    }
  }
  return keys
}

// ---------- Data untuk template ----------
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function setNested(target: Record<string, unknown>, key: string, value: unknown): void {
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
    nomor: normalizeFilledValue('nomor', nomor),
    nomor_dokumen: normalizeFilledValue('nomor_dokumen', nomor),
    tanggal: normalizeFilledValue('tanggal', tanggal),
    tanggal_dokumen: normalizeFilledValue('tanggal_dokumen', tanggal),

    kode_proyek: normalizeFilledValue('kode_proyek', proyek?.kode),
    nama_proyek: normalizeFilledValue('nama_proyek', proyek?.nama),
    pic: normalizeFilledValue('pic', proyek?.pic),
    pic_proyek: normalizeFilledValue('pic_proyek', proyek?.pic),
    periode: normalizeFilledValue('periode', proyek?.periode),
    periode_proyek: normalizeFilledValue('periode_proyek', proyek?.periode),
    waktu_pelaksanaan: normalizeFilledValue('waktu_pelaksanaan', proyek?.periode),
    progres: proyek ? `${proyek.progres}%` : EMPTY_PLACEHOLDER_FALLBACK,
    progres_angka: proyek ? String(proyek.progres) : EMPTY_PLACEHOLDER_FALLBACK,
    status_proyek: normalizeFilledValue('status_proyek', proyek?.status),
    ...(proyek?.spmkMetadata?.penggunaJasa
      ? { pengguna_jasa: normalizeFilledValue('pengguna_jasa', proyek.spmkMetadata.penggunaJasa) }
      : {}),
    ...(proyek?.spmkMetadata?.lokasi
      ? { lokasi_proyek: normalizeFilledValue('lokasi_proyek', proyek.spmkMetadata.lokasi) }
      : {}),
    ...(proyek?.spmkMetadata?.nomorSpmk
      ? { nomor_spmk: normalizeFilledValue('nomor_spmk', proyek.spmkMetadata.nomorSpmk) }
      : {}),
    ...(proyek?.spmkMetadata?.nomorKontrak
      ? { nomor_kontrak: normalizeFilledValue('nomor_kontrak', proyek.spmkMetadata.nomorKontrak) }
      : {}),
    ...(proyek?.spmkMetadata?.ppkNama
      ? { ppk_nama: normalizeFilledValue('ppk_nama', proyek.spmkMetadata.ppkNama) }
      : {}),
    ...(proyek?.spmkMetadata?.ppkNip
      ? { ppk_nip: normalizeFilledValue('ppk_nip', proyek.spmkMetadata.ppkNip) }
      : {}),
    ...(proyek?.spmkMetadata?.ppkJabatan
      ? { ppk_jabatan: normalizeFilledValue('ppk_jabatan', proyek.spmkMetadata.ppkJabatan) }
      : {}),
    ...(proyek?.spmkMetadata?.nilaiKontrak
      ? { nilai_kontrak: normalizeFilledValue('nilai_kontrak', proyek.spmkMetadata.nilaiKontrak) }
      : {}),
    ...(proyek?.spmkMetadata?.durasiHari
      ? { durasi_hari: `${proyek.spmkMetadata.durasiHari} Hari Kalender` }
      : {}),
  }

  if (customValues) {
    for (const [k, v] of Object.entries(customValues)) {
      if (BLOCKED_KEYS.has(k)) continue
      const normalized = normalizeFilledValue(k, v)
      data[k] = normalized
      if (k.startsWith('%')) {
        const bareKey = k.slice(1)
        if (bareKey && !BLOCKED_KEYS.has(bareKey)) {
          data[bareKey] = normalized
        }
      }
      if (k.includes('.')) setNested(data, k, normalized)
    }
  }

  const sharedImgBytes =
    resolveTtdBytes(data['%ttd']) ??
    resolveTtdBytes(data['ttd']) ??
    resolveTtdBytes(data['%tanda_tangan']) ??
    resolveTtdBytes(data['tanda_tangan'])

  if (sharedImgBytes && sharedImgBytes.byteLength > 0) {
    const token = registerTtdBytes(sharedImgBytes)
    for (const imgKey of IMAGE_PLACEHOLDER_KEYS) {
      if (!BLOCKED_KEYS.has(imgKey)) {
        data[imgKey] = token
      }
    }
  }

  const rawNama =
    typeof data.nama === 'string' &&
    data.nama.trim() &&
    data.nama.trim() !== EMPTY_PLACEHOLDER_FALLBACK
      ? data.nama.trim()
      : typeof data.nama_lengkap === 'string' &&
          data.nama_lengkap.trim() &&
          data.nama_lengkap.trim() !== EMPTY_PLACEHOLDER_FALLBACK
        ? data.nama_lengkap.trim()
        : typeof data.nama_tenaga_ahli === 'string' &&
            data.nama_tenaga_ahli.trim() &&
            data.nama_tenaga_ahli.trim() !== EMPTY_PLACEHOLDER_FALLBACK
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
      const cur = data[alias]
      if (
        cur === undefined ||
        String(cur).trim() === '' ||
        String(cur).trim() === EMPTY_PLACEHOLDER_FALLBACK
      ) {
        data[alias] = rawNama
      }
    }
  }

  return data
}

// ---------- Render ----------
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
  projectCount?: number,
  options?: { safeFonts?: boolean; nomorSuratOverride?: string }
): Promise<Blob> {
  const rawBuffer = await getBuffer(templateUrl)
  const expandedBuffer = expandIndexedProjectBlocks(rawBuffer, projectCount)
  const detectedKeys = extractKeysFromXmlBuffer(expandedBuffer)

  const sharedImgBytes =
    resolveTtdBytes(data['%ttd']) ??
    resolveTtdBytes(data['ttd']) ??
    resolveTtdBytes(data['%tanda_tangan']) ??
    resolveTtdBytes(data['tanda_tangan'])

  const activeToken = sharedImgBytes ? registerTtdBytes(sharedImgBytes) : ''
  const cleanNomorOverride = String(options?.nomorSuratOverride ?? '').trim()

  const finalData: Record<string, unknown> = { ...data }
  for (const key of detectedKeys) {
    if (isImageKey(key)) {
      const existingBytes = toUint8Array(finalData[key])
      if (existingBytes) {
        finalData[key] = registerTtdBytes(existingBytes)
      } else if (typeof finalData[key] === 'string' && ttdBufferRegistry.has(finalData[key] as string)) {
        // sudah berupa token string yang terdaftar
      } else {
        finalData[key] = activeToken
      }
      continue
    }
    if (cleanNomorOverride && /^(?:nomor|nomor_surat|no_surat)$/i.test(key.trim())) {
      finalData[key] = cleanNomorOverride
      continue
    }
    const existing = finalData[key]
    if (existing === undefined || existing === null || String(existing).trim() === '') {
      finalData[key] = normalizeFilledValue(key, '')
    }
  }

  const zip = new PizZip(expandedBuffer)
  for (const xmlPath of Object.keys(zip.files)) {
    if (!/^word\/(document|header\d+|footer\d+)\.xml$/.test(xmlPath)) continue
    const file = zip.file(xmlPath)
    if (!file) continue
    const orig = file.asText()
    const relaxed = relaxExactRowHeightsForDynamicRows(orig)
    if (relaxed !== orig) {
      zip.file(xmlPath, relaxed)
    }
  }
  try {
    const imageModule = new ImageModule({
      centered: false,
      getImage: (tagValue: unknown): Uint8Array => {
        return resolveTtdBytes(tagValue) ?? new Uint8Array(0)
      },
      getSize: (_img: unknown, tagValue: unknown, tagName?: string): [number, number] => {
        const hasBytes = Boolean(resolveTtdBytes(tagValue))
        if (!hasBytes) return [0, 0]
        const cleanTag = String(tagName || '').replace(/^%+/, '').toLowerCase()
        if (cleanTag === 'header' || cleanTag.includes('kop')) {
          return [600, 110]
        }
        if (
          cleanTag === 'foto' ||
          cleanTag.startsWith('foto_') ||
          cleanTag === 'gambar' ||
          cleanTag.startsWith('gambar_') ||
          cleanTag.includes('ktp') ||
          cleanTag.includes('stnk')
        ) {
          return [400, 260]
        }
        const w = Number(finalData.ttd_width_px)
        const h = Number(finalData.ttd_height_px)
        const widthPx = Number.isFinite(w) && w > 0 ? Math.round(w) : 180
        const heightPx = Number.isFinite(h) && h > 0 ? Math.round(h) : 80
        return [widthPx, heightPx]
      },
    })

    const doc = new Docxtemplater(zip, {
      paragraphLoop: true,
      linebreaks: true,
      modules: [imageModule],
      nullGetter: (part) => {
        const tagKey = typeof part?.value === 'string' ? part.value : ''
        if (isImageKey(tagKey)) return ''
        return normalizeFilledValue(tagKey, '')
      },
    })
    doc.render(finalData)
    const outZip = doc.getZip()
    if (cleanNomorOverride) {
      patchCvNomorSuratInZip(outZip, cleanNomorOverride)
    }
    const safeFonts = options?.safeFonts ?? getStoredSafeFontsPref()
    applyDocxFontCompatibility(outZip, { safeFonts })
    normalizeZipTimestamps(outZip)
    return outZip.generate({ type: 'blob', mimeType: DOCX_MIME })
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
    zip.file(item.filename, buf, { date: DETERMINISTIC_ZIP_DATE })
  }
  normalizeZipTimestamps(zip)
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