export interface GoogleSpreadsheetInfo {
  sheetId: string
  gid: string
  embedUrl: string
  minimalEmbedUrl: string
  openUrl: string
  exportUrl: string
}

export type ParseGoogleSpreadsheetResult =
  | { valid: true; info: GoogleSpreadsheetInfo }
  | { valid: false; error: string }

const SHEET_ID_RE = /^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/

/** Memvalidasi URL Google Sheets secara ketat (hanya https://docs.google.com/spreadsheets/d/<ID>). */
export function parseGoogleSpreadsheetUrl(rawUrl: string): ParseGoogleSpreadsheetResult {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) {
    return { valid: false, error: 'Masukkan tautan Google Sheets terlebih dahulu.' }
  }

  const normalized = /^docs\.google\.com\//i.test(trimmed) ? `https://${trimmed}` : trimmed
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    return { valid: false, error: 'Format tautan Google Sheets tidak valid.' }
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'docs.google.com') {
    return {
      valid: false,
      error: 'Hanya tautan resmi https://docs.google.com/spreadsheets/d/... yang diizinkan.',
    }
  }

  const m = SHEET_ID_RE.exec(parsed.pathname)
  if (!m) {
    return {
      valid: false,
      error: 'ID Google Sheets tidak ditemukan di URL (pastikan link mengandung /spreadsheets/d/...).',
    }
  }

  const sheetId = m[1]!
  const queryGid = parsed.searchParams.get('gid') || ''
  const hashGidMatch = /gid=(\d+)/.exec(parsed.hash || '')
  const rawGid = /^\d+$/.test(queryGid)
    ? queryGid
    : hashGidMatch
      ? hashGidMatch[1]!
      : ''

  const embedUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/edit${
    rawGid ? `?gid=${rawGid}#gid=${rawGid}` : ''
  }`
  const minimalEmbedUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/edit?rm=minimal${
    rawGid ? `&gid=${rawGid}#gid=${rawGid}` : ''
  }`
  const openUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/edit${
    rawGid ? `#gid=${rawGid}` : ''
  }`
  const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx${
    rawGid ? `&gid=${rawGid}` : ''
  }`

  return {
    valid: true,
    info: {
      sheetId,
      gid: rawGid,
      embedUrl,
      minimalEmbedUrl,
      openUrl,
      exportUrl,
    },
  }
}
