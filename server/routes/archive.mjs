import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { canAccessArchiveDocument, isValidScopedR2Key } from '../security.mjs'

const ARCHIVE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024

export function sanitizeArchiveSegment(raw, fallback = 'Tanpa Nama') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

export function sanitizeArchiveFileName(raw, fallbackTitle = 'Dokumen') {
  const rawStr = String(raw ?? '').trim()
  const isPdf = /\.pdf$/i.test(rawStr)
  const ext = isPdf ? '.pdf' : '.docx'
  const base = sanitizeArchiveSegment(rawStr.replace(/\.(docx|pdf)$/i, ''), fallbackTitle)
  return `${base.slice(0, 140)}${ext}`
}

function isPdfBufferMagic(buffer) {
  return Boolean(
    buffer &&
      buffer.length >= 4 &&
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46,
  )
}

function isDocxBufferMagic(buffer) {
  return Boolean(buffer && buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b)
}

function getArchiveContentType(fileNameOrKey) {
  return /\.pdf$/i.test(String(fileNameOrKey || ''))
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}

export function createArchiveRoutes({
  getDbPool,
  getR2Client,
  getS3,
  getR2ObjectBuffer,
  getPdfEngine,
  convertDocxBufferToPdfBuffer,
  getCachedPdfByAlias,
  invalidateCacheAlias,
  r2BucketName,
  archivePrefix = 'Archive/',
  dataDir,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
}) {
  const localArchiveDir = path.join(dataDir, 'archive-files')

  function buildArchiveR2Key(authorName, fileName, companyId = '') {
    const safeAuthor = sanitizeArchiveSegment(authorName, 'User')
    const safeFile = sanitizeArchiveFileName(fileName, 'Dokumen')
    const cleanCo = sanitizeArchiveSegment(companyId, '').toLowerCase()
    return cleanCo
      ? `${archivePrefix}${cleanCo}/${safeAuthor}/${safeFile}`
      : `${archivePrefix}${safeAuthor}/${safeFile}`
  }

  async function resolveAuthorDisplayName(username) {
    const cleanUser = String(username || '').trim()
    if (!cleanUser) return 'User'
    const dbPool = getDbPool()
    if (dbPool) {
      try {
        const { rows } = await dbPool.query(
          'select nama_lengkap from accounts where lower(username) = lower($1) limit 1',
          [cleanUser]
        )
        const full = String(rows[0]?.nama_lengkap || '').trim()
        if (full) return full
      } catch {
        // Fallback ke username
      }
    }
    return cleanUser
  }

  async function putArchiveBinary(r2Key, buffer) {
    const r2Client = getR2Client()
    const S3 = getS3()
    if (r2Client && S3) {
      await r2Client.send(
        new S3.PutObjectCommand({
          Bucket: r2BucketName,
          Key: r2Key,
          Body: buffer,
          ContentType: getArchiveContentType(r2Key),
        })
      )
      return
    }
    const fullPath = path.resolve(localArchiveDir, r2Key)
    if (!fullPath.startsWith(path.resolve(localArchiveDir))) {
      throw new Error('Path arsip tidak valid.')
    }
    await fsp.mkdir(path.dirname(fullPath), { recursive: true })
    await fsp.writeFile(fullPath, buffer)
  }

  async function getArchiveBinary(r2Key) {
    const r2Client = getR2Client()
    const S3 = getS3()
    if (r2Client && S3) {
      return await getR2ObjectBuffer(r2Key)
    }
    const fullPath = path.resolve(localArchiveDir, r2Key)
    if (!fullPath.startsWith(path.resolve(localArchiveDir))) return null
    try {
      return await fsp.readFile(fullPath)
    } catch {
      return null
    }
  }

  async function deleteArchiveBinary(r2Key) {
    if (!r2Key) return
    const r2Client = getR2Client()
    const S3 = getS3()
    if (r2Client && S3) {
      try {
        await r2Client.send(
          new S3.DeleteObjectCommand({
            Bucket: r2BucketName,
            Key: r2Key,
          })
        )
      } catch (err) {
        console.warn('[Archive] Gagal hapus objek R2:', err?.message || err)
      }
      return
    }
    const fullPath = path.resolve(localArchiveDir, r2Key)
    if (fullPath.startsWith(path.resolve(localArchiveDir))) {
      await fsp.rm(fullPath, { force: true }).catch(() => {})
    }
  }

  async function ensureTables() {
    const dbPool = getDbPool()
    if (!dbPool) return
    try {
      await dbPool.query(`
        create table if not exists archive_documents (
          id              text primary key,
          title           text not null,
          doc_type        text not null default 'Umum',
          file_name       text not null,
          r2_key          text not null,
          author_username text not null,
          author_name     text not null,
          author_role     text not null,
          file_size       integer not null default 0,
          created_at      timestamptz not null default now(),
          updated_at      timestamptz not null default now()
        );
        create index if not exists archive_documents_created_idx on archive_documents (created_at desc);
        create index if not exists archive_documents_author_idx  on archive_documents (author_username);
        create table if not exists archive_requests (
          id                 text primary key,
          document_id        text not null references archive_documents (id) on delete cascade,
          requester_username text not null,
          requester_name     text not null,
          requester_role     text not null,
          note               text not null default '',
          status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
          created_at         timestamptz not null default now(),
          resolved_at        timestamptz
        );
        create index if not exists archive_requests_doc_idx on archive_requests (document_id, created_at desc);
        create index if not exists archive_requests_req_idx on archive_requests (requester_username);
        alter table archive_documents enable row level security;
        alter table archive_requests  enable row level security;
      `)
    } catch (err) {
      console.warn('[DB] Gagal inisialisasi tabel arsip:', err?.message || err)
    }
  }

  async function handle(req, res, pathname, parsedUrl) {
    const identity = await requireIdentity(req, res)
    if (!identity) return true

    const dbPool = getDbPool()
    if (!dbPool) {
      sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
      return true
    }

    const companyCtx = await resolveRequestCompanyContext(req, identity)
    if (companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return true
    }
    const companyMap = new Map(companyCtx.memberships.map((m) => [m.companyId, m]))

    // GET /api/archive — daftar arsip ter-filter sesuai perusahaan yang dapat diakses user
    if (req.method === 'GET' && pathname === '/api/archive') {
      const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
      const docType = String(parsedUrl.searchParams.get('docType') || '').trim()
      const mineOnly = parsedUrl.searchParams.get('mine') === '1'

      const conditions = [`(company_id = any($1::text[]) or company_id = 'shared')`]
      const params = [companyCtx.accessibleCompanyIds]
      if (docType && docType !== 'Semua') {
        params.push(docType)
        conditions.push(`lower(doc_type) = lower($${params.length})`)
      }
      if (mineOnly) {
        params.push(identity.username)
        conditions.push(`lower(author_username) = lower($${params.length})`)
      }
      if (q) {
        params.push(`%${q}%`)
        const idx = params.length
        conditions.push(
          `(lower(title) like $${idx} or lower(author_name) like $${idx} or lower(author_username) like $${idx} or lower(doc_type) like $${idx} or lower(file_name) like $${idx})`
        )
      }

      const whereSql = `where ${conditions.join(' and ')}`
      const { rows: docs } = await dbPool.query(
        `select * from archive_documents ${whereSql} order by created_at desc limit 400`,
        params
      )

      const docIds = docs.map((d) => d.id)
      let reqRows = []
      if (docIds.length > 0) {
        const { rows } = await dbPool.query(
          `select * from archive_requests where document_id = any($1::text[]) order by created_at desc`,
          [docIds]
        )
        reqRows = rows
      }

      const requestsByDoc = new Map()
      for (const r of reqRows) {
        const list = requestsByDoc.get(r.document_id) || []
        list.push(r)
        requestsByDoc.set(r.document_id, list)
      }

      const items = docs.map((d) => {
        const isAuthor = String(d.author_username).toLowerCase() === String(identity.username).toLowerCase()
        const allReqs = requestsByDoc.get(d.id) || []
        const myReq = allReqs.find(
          (r) => String(r.requester_username).toLowerCase() === String(identity.username).toLowerCase()
        )
        const incomingRequests = isAuthor
          ? allReqs.map((r) => ({
              id: r.id,
              requesterUsername: r.requester_username,
              requesterName: r.requester_name,
              requesterRole: r.requester_role,
              note: r.note,
              status: r.status,
              createdAt: r.created_at,
              resolvedAt: r.resolved_at,
            }))
          : []
        const cid = String(d.company_id || '').trim().toLowerCase()
        const coMeta = companyMap.get(cid)

        return {
          id: d.id,
          title: d.title,
          docType: d.doc_type,
          fileName: d.file_name,
          r2Key: d.r2_key,
          r2Path: r2BucketName ? `${r2BucketName}/${d.r2_key}` : d.r2_key,
          companyId: cid,
          companyCode: coMeta?.code || cid.toUpperCase(),
          companyName: coMeta?.name || (cid === 'phl' ? 'PT Putra Hegar Lugina' : 'PT Nusa Karya Pembangunan'),
          authorUsername: d.author_username,
          authorName: d.author_name,
          authorRole: d.author_role,
          fileSize: Number(d.file_size || 0),
          createdAt: d.created_at,
          updatedAt: d.updated_at,
          isAuthor,
          canDownload: isAuthor || myReq?.status === 'approved',
          myRequest: myReq
            ? {
                id: myReq.id,
                status: myReq.status,
                note: myReq.note,
                createdAt: myReq.created_at,
                resolvedAt: myReq.resolved_at,
              }
            : null,
          incomingRequests,
        }
      })

      sendJson(res, 200, { ok: true, items, companies: companyCtx.memberships })
      return true
    }

    // POST /api/archive — simpan dokumen .docx ke R2 (Archive/<companyId>/<Nama Author>/<dokumen.docx>) & DB
    if (req.method === 'POST' && pathname === '/api/archive') {
      const raw = await readRawBody(req, Math.ceil(ARCHIVE_MAX_UPLOAD_BYTES * 1.4))
      let body = {}
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'Body JSON tidak valid.' })
        return true
      }

      const title = String(body.title || '').trim()
      const docType = String(body.docType || 'Umum').trim() || 'Umum'
      const base64 = String(body.contentBase64 || '').trim()
      if (!title) {
        sendJson(res, 400, { error: 'Judul dokumen wajib diisi.' })
        return true
      }
      if (!base64) {
        sendJson(res, 400, { error: 'Berkas dokumen (.docx) wajib disertakan.' })
        return true
      }

      const buffer = Buffer.from(base64, 'base64')
      let fileName = sanitizeArchiveFileName(body.fileName || title, title)
      const expectsPdf = /\.pdf$/i.test(fileName)
      const validBinary = expectsPdf ? isPdfBufferMagic(buffer) : isDocxBufferMagic(buffer)
      if (!validBinary) {
        sendJson(res, 400, {
          error: expectsPdf ? 'Berkas bukan dokumen .pdf yang valid.' : 'Berkas bukan dokumen .docx yang valid.',
        })
        return true
      }
      if (buffer.length > ARCHIVE_MAX_UPLOAD_BYTES) {
        sendJson(res, 413, { error: 'Ukuran berkas melebihi batas 25 MB.' })
        return true
      }

      const targetCompanyId =
        body.companyId && companyCtx.accessibleCompanyIds.includes(String(body.companyId).toLowerCase())
          ? String(body.companyId).toLowerCase()
          : companyCtx.activeCompanyId
      const targetCoMeta = companyMap.get(targetCompanyId)
      const authorName = await resolveAuthorDisplayName(identity.username)
      let r2Key = buildArchiveR2Key(authorName, fileName, targetCompanyId)

      const existing = await dbPool.query('select id from archive_documents where r2_key = $1 limit 1', [r2Key])
      if (existing.rows.length > 0) {
        const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
        const ext = expectsPdf ? '.pdf' : '.docx'
        const stem = fileName.replace(/\.(docx|pdf)$/i, '')
        fileName = `${stem}_${stamp}${ext}`
        r2Key = buildArchiveR2Key(authorName, fileName, targetCompanyId)
      }

      await putArchiveBinary(r2Key, buffer)

      const id = crypto.randomUUID()
      const { rows } = await dbPool.query(
        `insert into archive_documents (id, title, doc_type, file_name, r2_key, company_id, author_username, author_name, author_role, file_size)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning *`,
        [id, title, docType, fileName, r2Key, targetCompanyId, identity.username, authorName, companyCtx.effectiveRole, buffer.length]
      )

      const doc = rows[0]
      sendJson(res, 201, {
        ok: true,
        item: {
          id: doc.id,
          title: doc.title,
          docType: doc.doc_type,
          fileName: doc.file_name,
          r2Key: doc.r2_key,
          r2Path: r2BucketName ? `${r2BucketName}/${doc.r2_key}` : doc.r2_key,
          companyId: targetCompanyId,
          companyCode: targetCoMeta?.code || targetCompanyId.toUpperCase(),
          companyName: targetCoMeta?.name || targetCompanyId,
          authorUsername: doc.author_username,
          authorName: doc.author_name,
          authorRole: doc.author_role,
          fileSize: Number(doc.file_size || 0),
          createdAt: doc.created_at,
          updatedAt: doc.updated_at,
          isAuthor: true,
          canDownload: true,
          myRequest: null,
          incomingRequests: [],
        },
      })
      return true
    }

    // PATCH /api/archive/requests/:reqId — Author menyetujui/menolak permintaan dokumen
    const reqMatch = pathname.match(/^\/api\/archive\/requests\/([^/]+)$/)
    if (reqMatch && req.method === 'PATCH') {
      const reqId = decodeURIComponent(reqMatch[1])
      const raw = await readRawBody(req, 64 * 1024)
      let body = {}
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'Body JSON tidak valid.' })
        return true
      }
      const nextStatus = String(body.status || '').trim()
      if (!['approved', 'rejected'].includes(nextStatus)) {
        sendJson(res, 400, { error: 'Status harus "approved" atau "rejected".' })
        return true
      }

      const { rows: found } = await dbPool.query(
        `select r.id, r.document_id, d.author_username, d.company_id
           from archive_requests r
           join archive_documents d on d.id = r.document_id
          where r.id = $1
          limit 1`,
        [reqId]
      )
      if (found.length === 0) {
        sendJson(res, 404, { error: 'Permintaan dokumen tidak ditemukan.' })
        return true
      }
      if (String(found[0].author_username).toLowerCase() !== String(identity.username).toLowerCase()) {
        sendJson(res, 403, { error: 'Forbidden: hanya author dokumen yang dapat memproses permintaan ini.' })
        return true
      }
      if (
        !canAccessArchiveDocument({
          docCompanyId: found[0].company_id,
          accessibleCompanyIds: companyCtx.accessibleCompanyIds,
        })
      ) {
        sendJson(res, 403, {
          error: 'Forbidden: author tidak lagi memiliki keanggotaan aktif pada perusahaan dokumen arsip ini.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }

      const { rows: updated } = await dbPool.query(
        `update archive_requests
            set status = $1, resolved_at = now()
          where id = $2
          returning *`,
        [nextStatus, reqId]
      )
      sendJson(res, 200, { ok: true, request: updated[0] })
      return true
    }

    // Rute per dokumen: /api/archive/:id(/preview|/download|/request)
    const docMatch = pathname.match(/^\/api\/archive\/([^/]+)(?:\/(preview|download|request))?$/)
    if (docMatch) {
      const docId = decodeURIComponent(docMatch[1])
      const subAction = docMatch[2] || ''

      const { rows: foundDocs } = await dbPool.query(
        'select * from archive_documents where id = $1 limit 1',
        [docId]
      )
      if (foundDocs.length === 0) {
        sendJson(res, 404, { error: 'Dokumen arsip tidak ditemukan.' })
        return true
      }
      const doc = foundDocs[0]
      const isAuthor = String(doc.author_username).toLowerCase() === String(identity.username).toLowerCase()
      const docCompanyId = String(doc.company_id || '').trim().toLowerCase()
      const hasCompanyAccess = canAccessArchiveDocument({
        docCompanyId,
        accessibleCompanyIds: companyCtx.accessibleCompanyIds,
      })
      const safeArchiveKey = isValidScopedR2Key(doc.r2_key, archivePrefix, companyCtx.accessibleCompanyIds)
      if (!hasCompanyAccess || !safeArchiveKey) {
        sendJson(res, 403, {
          error: 'Forbidden: Anda tidak memiliki akses ke dokumen arsip perusahaan ini.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }

      // GET /api/archive/:id/preview — siapapun (login) dapat melihat pratinjau PDF (fail-closed tenant check)
      if (req.method === 'GET' && subAction === 'preview') {
        const verifiedDocCompanyId = String(doc.company_id || '').trim().toLowerCase()
        const activeCompanyId = String(companyCtx.activeCompanyId || '').trim().toLowerCase()
        if (!verifiedDocCompanyId || !activeCompanyId || verifiedDocCompanyId !== activeCompanyId) {
          sendJson(res, 403, {
            error: 'Forbidden: akses perusahaan dokumen arsip tidak cocok.',
            code: 'TENANT_ACCESS_DENIED',
          })
          return true
        }
        const isDirectPdf = /\.pdf$/i.test(String(doc.r2_key || doc.file_name || ''))
        if (!isDirectPdf && !getPdfEngine()) {
          sendJson(res, 501, { error: 'Mesin pratinjau PDF tidak tersedia di server.' })
          return true
        }
        const updatedStamp = doc.updated_at ? new Date(doc.updated_at).getTime() : Number(doc.file_size || 0)
        const cacheAlias = `archive:${doc.id}:${doc.r2_key}:${Number.isFinite(updatedStamp) ? updatedStamp : 0}`
        const etag = `"arch-pdf-${crypto.createHash('sha1').update(`${verifiedDocCompanyId}:${cacheAlias}`).digest('hex').slice(0, 16)}"`
        const cacheHeaders = {
          ETag: etag,
          'Cache-Control': 'private, max-age=300, must-revalidate',
        }
        if (req.headers?.['if-none-match'] === etag) {
          res.writeHead(304, cacheHeaders)
          res.end()
          return true
        }

        if (isDirectPdf) {
          const directPdfBuf = await getArchiveBinary(doc.r2_key)
          if (!directPdfBuf) {
            sendJson(res, 404, { error: 'Berkas PDF tidak ditemukan di penyimpanan R2.' })
            return true
          }
          res.writeHead(200, {
            ...cacheHeaders,
            'Content-Type': 'application/pdf',
            'Content-Length': directPdfBuf.length,
            'X-Pdf-Cache': 'DIRECT',
            'X-Pdf-Engine': 'direct-pdf',
          })
          res.end(directPdfBuf)
          return true
        }

        const cachedPdf =
          typeof getCachedPdfByAlias === 'function'
            ? getCachedPdfByAlias(cacheAlias, { companyId: verifiedDocCompanyId })
            : null
        if (cachedPdf) {
          res.writeHead(200, {
            ...cacheHeaders,
            'Content-Type': 'application/pdf',
            'Content-Length': cachedPdf.length,
            'X-Pdf-Cache': 'HIT-L1',
            'X-Pdf-Engine': 'ram-cache',
          })
          res.end(cachedPdf)
          return true
        }

        const abortController = new AbortController()
        const onResClose = () => {
          if (!res.writableEnded) {
            abortController.abort()
          }
        }
        if (typeof res.on === 'function') {
          res.on('close', onResClose)
        }

        try {
          const docxBuf = await getArchiveBinary(doc.r2_key)
          if (abortController.signal.aborted || res.writableEnded) {
            return true
          }
          if (!docxBuf) {
            sendJson(res, 404, { error: 'Berkas dokumen tidak ditemukan di penyimpanan R2.' })
            return true
          }
          let pdfMeta = { cacheStatus: 'MISS', engine: getPdfEngine() || 'unknown' }
          const pdfBuf = await convertDocxBufferToPdfBuffer(docxBuf, {
            signal: abortController.signal,
            cacheAlias,
            companyId: verifiedDocCompanyId,
            onMeta: (meta) => {
              if (meta && typeof meta === 'object') {
                pdfMeta = {
                  cacheStatus: String(meta.cacheStatus || 'MISS'),
                  engine: String(meta.engine || getPdfEngine() || 'unknown'),
                }
              }
            },
          })
          if (abortController.signal.aborted || res.writableEnded) {
            return true
          }
          res.writeHead(200, {
            ...cacheHeaders,
            'Content-Type': 'application/pdf',
            'Content-Length': pdfBuf.length,
            'X-Pdf-Cache': pdfMeta.cacheStatus,
            'X-Pdf-Engine': pdfMeta.engine,
          })
          res.end(pdfBuf)
        } catch (err) {
          if (abortController.signal.aborted || err?.name === 'AbortError' || res.writableEnded) {
            return true
          }
          sendJson(res, err?.statusCode || 500, { error: err?.message || 'Gagal merender pratinjau PDF.' })
        } finally {
          if (typeof res.off === 'function') {
            res.off('close', onResClose)
          } else if (typeof res.removeListener === 'function') {
            res.removeListener('close', onResClose)
          }
        }
        return true
      }

      // GET /api/archive/:id/download — Author atau requester yang sudah disetujui (approved)
      if (req.method === 'GET' && subAction === 'download') {
        if (!isAuthor) {
          const { rows: approvedRows } = await dbPool.query(
            `select id from archive_requests
              where document_id = $1
                and lower(requester_username) = lower($2)
                and status = 'approved'
              limit 1`,
            [doc.id, identity.username]
          )
          if (approvedRows.length === 0) {
            sendJson(res, 403, {
              error: 'Akses unduh belum disetujui. Silakan ajukan Request Dokumen ke author terlebih dahulu.',
            })
            return true
          }
        }
        const docxBuf = await getArchiveBinary(doc.r2_key)
        if (!docxBuf) {
          sendJson(res, 404, { error: 'Berkas dokumen tidak ditemukan di penyimpanan R2.' })
          return true
        }
        const safeDownloadName = sanitizeArchiveFileName(doc.file_name || doc.title, 'Dokumen')
        res.writeHead(200, {
          'Content-Type': getArchiveContentType(doc.r2_key || safeDownloadName),
          'Content-Disposition': `attachment; filename="${safeDownloadName.replace(/"/g, '')}"`,
          'Content-Length': docxBuf.length,
          'Cache-Control': 'private, no-store',
        })
        res.end(docxBuf)
        return true
      }

      // POST /api/archive/:id/request — Non-Author mengajukan permintaan dokumen
      if (req.method === 'POST' && subAction === 'request') {
        if (isAuthor) {
          sendJson(res, 400, { error: 'Anda adalah author dokumen ini dan dapat langsung mengunduhnya.' })
          return true
        }
        const raw = await readRawBody(req, 64 * 1024)
        let body = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}')
        } catch {
          body = {}
        }
        const note = String(body.note || '').trim().slice(0, 400)
        const requesterName = await resolveAuthorDisplayName(identity.username)

        const { rows: existingReq } = await dbPool.query(
          `select * from archive_requests
            where document_id = $1 and lower(requester_username) = lower($2)
            order by created_at desc limit 1`,
          [doc.id, identity.username]
        )
        if (existingReq.length > 0 && existingReq[0].status === 'pending') {
          sendJson(res, 200, { ok: true, request: existingReq[0], message: 'Permintaan sudah tercatat dan menunggu persetujuan.' })
          return true
        }
        if (existingReq.length > 0 && existingReq[0].status === 'approved') {
          sendJson(res, 200, { ok: true, request: existingReq[0], message: 'Permintaan Anda sudah disetujui.' })
          return true
        }

        const reqId = crypto.randomUUID()
        const { rows: inserted } = await dbPool.query(
          `insert into archive_requests (id, document_id, requester_username, requester_name, requester_role, note, status)
           values ($1, $2, $3, $4, $5, $6, 'pending')
           returning *`,
          [reqId, doc.id, identity.username, requesterName, identity.role, note]
        )
        sendJson(res, 201, { ok: true, request: inserted[0] })
        return true
      }

      // PUT /api/archive/:id — Author mengedit judul / jenis / mengganti berkas .docx
      if (req.method === 'PUT' && !subAction) {
        if (!isAuthor) {
          sendJson(res, 403, { error: 'Forbidden: hanya author yang dapat mengedit dokumen ini.' })
          return true
        }
        const raw = await readRawBody(req, Math.ceil(ARCHIVE_MAX_UPLOAD_BYTES * 1.4))
        let body = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}')
        } catch {
          sendJson(res, 400, { error: 'Body JSON tidak valid.' })
          return true
        }

        const nextTitle = String(body.title ?? doc.title).trim() || doc.title
        const nextDocType = String(body.docType ?? doc.doc_type).trim() || doc.doc_type
        let nextFileName = doc.file_name
        let nextR2Key = doc.r2_key
        let nextFileSize = Number(doc.file_size || 0)

        const base64 = String(body.contentBase64 || '').trim()
        if (base64) {
          const buffer = Buffer.from(base64, 'base64')
          const candidateName = sanitizeArchiveFileName(body.fileName || nextTitle, nextTitle)
          const expectsPdf = /\.pdf$/i.test(candidateName)
          const validBinary = expectsPdf ? isPdfBufferMagic(buffer) : isDocxBufferMagic(buffer)
          if (!validBinary) {
            sendJson(res, 400, {
              error: expectsPdf
                ? 'Berkas revisi bukan dokumen .pdf yang valid.'
                : 'Berkas revisi bukan dokumen .docx yang valid.',
            })
            return true
          }
          if (buffer.length > ARCHIVE_MAX_UPLOAD_BYTES) {
            sendJson(res, 413, { error: 'Ukuran berkas melebihi batas 25 MB.' })
            return true
          }
          nextFileName = candidateName
          nextR2Key = buildArchiveR2Key(doc.author_name, nextFileName, docCompanyId)
          await putArchiveBinary(nextR2Key, buffer)
          if (nextR2Key !== doc.r2_key) {
            await deleteArchiveBinary(doc.r2_key)
          }
          nextFileSize = buffer.length
        }

        const { rows: updated } = await dbPool.query(
          `update archive_documents
              set title = $1, doc_type = $2, file_name = $3, r2_key = $4, file_size = $5, updated_at = now()
            where id = $6
            returning *`,
          [nextTitle, nextDocType, nextFileName, nextR2Key, nextFileSize, doc.id]
        )
        invalidateCacheAlias?.(`archive:${doc.id}:`)
        sendJson(res, 200, { ok: true, item: updated[0] })
        return true
      }

      // DELETE /api/archive/:id — Author menghapus dokumen dari R2 & DB
      if (req.method === 'DELETE' && !subAction) {
        if (!isAuthor) {
          sendJson(res, 403, { error: 'Forbidden: hanya author yang dapat menghapus dokumen ini.' })
          return true
        }
        await deleteArchiveBinary(doc.r2_key)
        await dbPool.query('delete from archive_documents where id = $1', [doc.id])
        invalidateCacheAlias?.(`archive:${doc.id}:`)
        sendJson(res, 200, { ok: true, deleted: true, id: doc.id })
        return true
      }
    }

    sendJson(res, 404, { error: 'Endpoint arsip tidak ditemukan.' })
    return true
  }

  return {
    ensureTables,
    handle,
  }
}
