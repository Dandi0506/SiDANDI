// OOXML (.docx / .xlsx) structural inspector & anti-ZIP-bomb guard using zero-decompression Central Directory parsing.
const ZIP_EOCD_SIG = 0x06054b50
const ZIP_CD_SIG = 0x02014b50
const MAX_ZIP_COMMENT_BYTES = 65535

/**
 * Safely decodes a URI component without throwing on malformed percent-escapes.
 */
export function safeDecodeUriComponent(raw) {
  try {
    return { ok: true, value: decodeURIComponent(String(raw ?? '')) }
  } catch {
    return { ok: false, value: '' }
  }
}

/**
 * Inspects the ZIP Central Directory in `buffer` without inflating entries, preventing ZIP bombs
 * while verifying real OOXML structure (`[Content_Types].xml` + `word/` or `xl/` payload).
 */
export function validateOoxmlZipBuffer(
  buffer,
  kind = 'docx',
  {
    maxEntries = 2000,
    maxUncompressedBytes = 100 * 1024 * 1024,
    maxCompressionRatio = 100,
    minRatioCheckBytes = 1024 * 1024,
  } = {}
) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    return {
      ok: false,
      code: 'INVALID_OOXML',
      error: `Berkas bukan dokumen .${kind === 'xlsx' ? 'xlsx' : 'docx'} yang valid.`,
    }
  }
  const hasPkHeader =
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  if (!hasPkHeader) {
    return {
      ok: false,
      code: 'INVALID_OOXML',
      error: `Berkas bukan arsip ZIP .${kind === 'xlsx' ? 'xlsx' : 'docx'} yang valid.`,
    }
  }

  const minOffset = Math.max(0, buffer.length - 22 - MAX_ZIP_COMMENT_BYTES)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIG) {
      const commentLen = buffer.readUInt16LE(i + 20)
      if (i + 22 + commentLen === buffer.length) {
        eocdOffset = i
        break
      }
    }
  }
  if (eocdOffset < 0) {
    return {
      ok: false,
      code: 'INVALID_ZIP_STRUCTURE',
      error: `Struktur arsip .${kind === 'xlsx' ? 'xlsx' : 'docx'} rusak atau tidak lengkap.`,
    }
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  const cdSize = buffer.readUInt32LE(eocdOffset + 12)
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16)

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return {
      ok: false,
      code: 'ZIP_BOMB_REJECTED',
      error: 'Arsip ZIP64 melebihi batas ukuran atau entri yang diizinkan.',
    }
  }
  if (totalEntries === 0 || totalEntries > maxEntries) {
    return {
      ok: false,
      code: totalEntries === 0 ? 'INVALID_OOXML' : 'ZIP_BOMB_REJECTED',
      error:
        totalEntries === 0
          ? 'Arsip dokumen tidak memiliki isi.'
          : `Jumlah entri arsip (${totalEntries}) melebihi batas maksimal ${maxEntries}.`,
    }
  }
  if (cdOffset + cdSize > eocdOffset || cdOffset < 0) {
    return {
      ok: false,
      code: 'INVALID_ZIP_STRUCTURE',
      error: 'Direktori sentral arsip ZIP tidak konsisten.',
    }
  }

  let cursor = cdOffset
  let totalCompressedBytes = 0
  let totalUncompressedBytes = 0
  let hasContentTypes = false
  let hasExpectedRootFolder = false
  const expectedPrefix = kind === 'xlsx' ? 'xl/' : 'word/'

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdOffset + cdSize || buffer.readUInt32LE(cursor) !== ZIP_CD_SIG) {
      return {
        ok: false,
        code: 'INVALID_ZIP_STRUCTURE',
        error: 'Header entri arsip OOXML rusak.',
      }
    }

    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const fileNameLen = buffer.readUInt16LE(cursor + 28)
    const extraLen = buffer.readUInt16LE(cursor + 30)
    const commentLen = buffer.readUInt16LE(cursor + 32)
    const nextCursor = cursor + 46 + fileNameLen + extraLen + commentLen
    if (nextCursor > cdOffset + cdSize) {
      return {
        ok: false,
        code: 'INVALID_ZIP_STRUCTURE',
        error: 'Panjang nama entri arsip melebihi batas direktori.',
      }
    }

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      return {
        ok: false,
        code: 'ZIP_BOMB_REJECTED',
        error: 'Ukuran entri arsip ZIP64 melebihi batas aman.',
      }
    }

    const rawName = buffer.toString('utf8', cursor + 46, cursor + 46 + fileNameLen)
    if (
      !rawName ||
      rawName.includes('\0') ||
      rawName.startsWith('/') ||
      rawName.startsWith('\\') ||
      rawName.split(/[\\/]/).includes('..')
    ) {
      return {
        ok: false,
        code: 'INVALID_ZIP_ENTRY',
        error: 'Nama entri di dalam arsip dokumen tidak aman.',
      }
    }

    totalCompressedBytes += compressedSize
    totalUncompressedBytes += uncompressedSize
    if (totalUncompressedBytes > maxUncompressedBytes) {
      return {
        ok: false,
        code: 'ZIP_BOMB_REJECTED',
        error: 'Total ukuran dekompresi dokumen melebihi batas aman (anti-ZIP bomb).',
      }
    }

    const normName = rawName.replace(/\\/g, '/').toLowerCase()
    if (normName === '[content_types].xml') {
      hasContentTypes = true
    }
    if (normName.startsWith(expectedPrefix)) {
      hasExpectedRootFolder = true
    }

    cursor = nextCursor
  }

  if (
    totalUncompressedBytes >= minRatioCheckBytes &&
    totalUncompressedBytes > Math.max(1, totalCompressedBytes) * maxCompressionRatio
  ) {
    return {
      ok: false,
      code: 'ZIP_BOMB_REJECTED',
      error: 'Rasio kompresi dokumen tidak wajar (ditolak oleh proteksi anti-ZIP bomb).',
    }
  }

  if (!hasContentTypes || !hasExpectedRootFolder) {
    return {
      ok: false,
      code: 'INVALID_OOXML',
      error: `Berkas ZIP bukan dokumen .${kind === 'xlsx' ? 'xlsx' : 'docx'} OOXML yang valid.`,
    }
  }

  return {
    ok: true,
    entryCount: totalEntries,
    totalCompressedBytes,
    totalUncompressedBytes,
  }
}
