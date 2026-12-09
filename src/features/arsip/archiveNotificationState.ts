// Manajemen status notifikasi persetujuan Arsip (dibaca/diunduh & batas kesegaran).
import type { ArchiveDocumentItem } from '../../archiveClient'

export const ARCHIVE_ACK_STORAGE_PREFIX = 'sidandi_archive_ack_approved_v1:'
export const ARCHIVE_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_ACK_HISTORY = 200

function storageKeyForUser(username?: string | null): string {
  const clean = String(username || '').trim().toLowerCase()
  return `${ARCHIVE_ACK_STORAGE_PREFIX}${clean || '_anon'}`
}

export function loadAckApprovedIds(username?: string | null): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set()
    const raw = localStorage.getItem(storageKeyForUser(username))
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.length > 0))
  } catch {
    return new Set()
  }
}

export function saveAckApprovedIds(
  username: string | null | undefined,
  ids: Iterable<string>
): void {
  try {
    if (typeof localStorage === 'undefined') return
    const unique = Array.from(new Set(Array.from(ids).filter((v) => typeof v === 'string' && v.length > 0)))
    const bounded = unique.slice(-MAX_ACK_HISTORY)
    localStorage.setItem(storageKeyForUser(username), JSON.stringify(bounded))
  } catch {
    // Abaikan kuota / private mode
  }
}

export function isRecentApproval(
  resolvedAt?: string | null,
  createdAt?: string | null,
  nowMs = Date.now()
): boolean {
  const raw = resolvedAt || createdAt
  if (!raw) return true
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) return true
  return nowMs - parsed <= ARCHIVE_APPROVAL_TTL_MS
}

export function selectUnreadApprovedDocs(
  items: readonly ArchiveDocumentItem[],
  ackIds: ReadonlySet<string>,
  nowMs = Date.now()
): ArchiveDocumentItem[] {
  return items.filter((doc) => {
    if (doc.isAuthor) return false
    const req = doc.myRequest
    if (!req || req.status !== 'approved' || !req.id) return false
    if (ackIds.has(req.id)) return false
    return isRecentApproval(req.resolvedAt, req.createdAt, nowMs)
  })
}
