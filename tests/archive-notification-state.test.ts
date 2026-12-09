import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { ArchiveDocumentItem } from '../src/archiveClient.ts'
import {
  ARCHIVE_APPROVAL_TTL_MS,
  isRecentApproval,
  loadAckApprovedIds,
  saveAckApprovedIds,
  selectUnreadApprovedDocs,
} from '../src/features/arsip/archiveNotificationState.ts'

function makeArchiveDoc(overrides: Partial<ArchiveDocumentItem> = {}): ArchiveDocumentItem {
  return {
    id: 'doc-1',
    title: 'Dokumen Tes',
    docType: 'Umum',
    fileName: 'tes.docx',
    r2Key: 'Archive/author/tes.docx',
    r2Path: 'Archive/author/tes.docx',
    authorUsername: 'author1',
    authorName: 'Author Satu',
    authorRole: 'admin',
    fileSize: 1024,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    isAuthor: false,
    canDownload: true,
    myRequest: {
      id: 'req-1',
      status: 'approved',
      note: '',
      createdAt: '2026-12-08T10:00:00.000Z',
      resolvedAt: '2026-12-09T08:00:00.000Z',
    },
    incomingRequests: [],
    ...overrides,
  }
}

describe('Archive Notification State Logic', () => {
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage

  afterEach(() => {
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage
    } else {
      ;(globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage
    }
  })

  it('menyaring hanya dokumen non-author dengan approval baru yang belum di-ack', () => {
    const now = Date.parse('2026-12-09T12:00:00.000Z')
    const staleIso = new Date(now - ARCHIVE_APPROVAL_TTL_MS - 60_000).toISOString()

    const docs: ArchiveDocumentItem[] = [
      // 1. Fresh unread approval -> MUST appear
      makeArchiveDoc({
        id: 'doc-fresh',
        myRequest: {
          id: 'req-fresh',
          status: 'approved',
          note: '',
          createdAt: '2026-12-09T07:00:00.000Z',
          resolvedAt: '2026-12-09T09:00:00.000Z',
        },
      }),
      // 2. Already acknowledged -> MUST NOT appear
      makeArchiveDoc({
        id: 'doc-acked',
        myRequest: {
          id: 'req-acked',
          status: 'approved',
          note: '',
          createdAt: '2026-12-09T07:00:00.000Z',
          resolvedAt: '2026-12-09T09:00:00.000Z',
        },
      }),
      // 3. Stale approval (> 7 days) -> MUST NOT appear
      makeArchiveDoc({
        id: 'doc-stale',
        myRequest: {
          id: 'req-stale',
          status: 'approved',
          note: '',
          createdAt: staleIso,
          resolvedAt: staleIso,
        },
      }),
      // 4. Author doc -> MUST NOT appear
      makeArchiveDoc({
        id: 'doc-author',
        isAuthor: true,
        myRequest: {
          id: 'req-author',
          status: 'approved',
          note: '',
          createdAt: '2026-12-09T07:00:00.000Z',
          resolvedAt: '2026-12-09T09:00:00.000Z',
        },
      }),
      // 5. Pending request -> MUST NOT appear
      makeArchiveDoc({
        id: 'doc-pending',
        canDownload: false,
        myRequest: {
          id: 'req-pending',
          status: 'pending',
          note: '',
          createdAt: '2026-12-09T07:00:00.000Z',
        },
      }),
    ]

    const result = selectUnreadApprovedDocs(docs, new Set(['req-acked']), now)
    assert.deepEqual(
      result.map((d) => d.id),
      ['doc-fresh']
    )
    assert.equal(isRecentApproval(staleIso, null, now), false)
    assert.equal(isRecentApproval('2026-12-09T09:00:00.000Z', null, now), true)
  })

  it('menyimpan & memuat ID acknowledged per username secara terisolasi', () => {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
    }

    saveAckApprovedIds('Budi', ['req-1', 'req-2', 'req-1'])
    saveAckApprovedIds('Ani', ['req-9'])

    const budiAck = loadAckApprovedIds('budi')
    const aniAck = loadAckApprovedIds('ani')

    assert.deepEqual(Array.from(budiAck), ['req-1', 'req-2'])
    assert.deepEqual(Array.from(aniAck), ['req-9'])
  })
})
