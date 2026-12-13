import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  canAccessTenantStorageKey,
  hasTenantRoleAccess,
  isValidScopedR2Key,
  parseScopedStorageKey,
} from '../security.mjs'
import { safeDecodeUriComponent, validateOoxmlZipBuffer } from '../ooxmlGuard.mjs'

const TEMPLATE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const PREVIEW_PDF_MAX_BYTES = 25 * 1024 * 1024
const GOOGLE_SHEET_EXPORT_MAX_BYTES = 20 * 1024 * 1024
const MAX_R2_COLLISION_CHECKS = 50

export function createTemplatesRoutes({
  getR2Client,
  getS3,
  r2BucketName,
  r2Prefix = 'templates/',
  ttdPrefix = 'TTD/',
  templatesDir,
  distDir,
  requireIdentity,
  requireRole,
  resolveRequestCompanyContext,
  listActiveCompanies,
  readRawBody,
  sendJson,
  sanitizeTtdNameServer,
  buildTtdKey,
  listTtdItems,
  saveTtdBuffer,
  getTtdBufferByKey,
  sanitizeSegment,
  resolveInsideDir,
  encodeBase64Url,
  decodeBase64Url,
  buildR2Key,
  r2KeyExists,
  getR2ObjectBuffer,
  scanTemplateTree,
  scanTemplateTreeFromR2,
  getCurrentTemplateTree,
  getTemplateFileCached,
  invalidateTemplateCaches,
  streamFileToResponse,
  pdfService,
}) {
  function sanitizeFolderPath(raw, fallback = 'Default') {
    const parts = String(raw || '')
      .replace(/\\/g, '/')
      .split('/')
      .map((seg) => sanitizeSegment(seg, ''))
      .filter(Boolean)
      .slice(0, 2)
    return parts.length > 0 ? parts.join('/') : fallback
  }

  function parseGoogleSheetExportRequest(rawUrl, options = {}) {
    const trimmed = String(rawUrl || '').trim()
    if (!trimmed) return null
    const normalized = /^docs\.google\.com\//i.test(trimmed) ? `https://${trimmed}` : trimmed
    let parsed
    try {
      parsed = new URL(normalized)
    } catch {
      return null
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'docs.google.com') {
      return null
    }
    const m = /^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/.exec(parsed.pathname)
    if (!m) return null
    const sheetId = m[1]
    const format = String(options?.format || 'xlsx').toLowerCase() === 'pdf' ? 'pdf' : 'xlsx'
    if (format === 'xlsx') {
      return {
        format: 'xlsx',
        url: `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`,
      }
    }

    const queryGid = parsed.searchParams.get('gid') || ''
    const hashGidMatch = /gid=(\d+)/.exec(parsed.hash || '')
    const explicitGid = /^\d+$/.test(String(options?.gid || '').trim()) ? String(options.gid).trim() : ''
    const gid = explicitGid || (/^\d+$/.test(queryGid) ? queryGid : hashGidMatch ? hashGidMatch[1] : '')
    const scope = String(options?.scope || 'all').toLowerCase() === 'active' ? 'active' : 'all'
    const portrait = String(options?.orientation || 'landscape').toLowerCase() === 'portrait'
    const rawSize = String(options?.size || 'a4').trim().toLowerCase()
    const size = ['a4', 'folio', 'legal', 'letter', 'a3'].includes(rawSize) ? rawSize : 'a4'
    const rawScale = Number(options?.scale)
    const scale = [1, 2, 3, 4].includes(rawScale)
      ? rawScale
      : options?.fitWidth === false
        ? 1
        : 2
    const gridlines = options?.gridlines !== false
    const repeatFrozenRows = options?.repeatFrozenRows !== false
    const sheetNames = options?.sheetNames !== false
    const printTitle = options?.printTitle !== false
    const rawPageNum = String(options?.pageNumbers || 'UNDEFINED').trim().toUpperCase()
    const pagenum = ['CENTER', 'LEFT', 'RIGHT', 'UNDEFINED'].includes(rawPageNum) ? rawPageNum : 'UNDEFINED'
    const rawHAlign = String(options?.hAlign || 'LEFT').trim().toUpperCase()
    const hAlign = ['LEFT', 'CENTER', 'RIGHT'].includes(rawHAlign) ? rawHAlign : 'LEFT'
    const pageOrder = String(options?.pageOrder || '1') === '2' ? '2' : '1'
    const rawRange = String(options?.range || '').trim().toUpperCase()
    const cleanRange = /^[A-Z]{1,3}\d{1,5}(?::[A-Z]{1,3}\d{1,5})?$/.test(rawRange) ? rawRange : ''

    const exportUrl = new URL(`https://docs.google.com/spreadsheets/d/${sheetId}/export`)
    exportUrl.searchParams.set('format', 'pdf')
    exportUrl.searchParams.set('size', size)
    exportUrl.searchParams.set('portrait', portrait ? 'true' : 'false')
    exportUrl.searchParams.set('scale', String(scale))
    exportUrl.searchParams.set('sheetnames', sheetNames ? 'true' : 'false')
    exportUrl.searchParams.set('printtitle', printTitle ? 'true' : 'false')
    exportUrl.searchParams.set('gridlines', gridlines ? 'true' : 'false')
    exportUrl.searchParams.set('fzr', repeatFrozenRows ? 'true' : 'false')
    exportUrl.searchParams.set('pagenum', pagenum)
    exportUrl.searchParams.set('horizontal_alignment', hAlign)
    exportUrl.searchParams.set('pageorder', pageOrder)

    if (options?.margins && typeof options.margins === 'object') {
      const clampMarginIn = (v, def = 0.5) => {
        const n = Number(v)
        return Number.isFinite(n) ? Math.min(3, Math.max(0, n)).toFixed(2) : def.toFixed(2)
      }
      exportUrl.searchParams.set('top_margin', clampMarginIn(options.margins.top, 0.59))
      exportUrl.searchParams.set('bottom_margin', clampMarginIn(options.margins.bottom, 0.59))
      exportUrl.searchParams.set('left_margin', clampMarginIn(options.margins.left, 0.47))
      exportUrl.searchParams.set('right_margin', clampMarginIn(options.margins.right, 0.47))
    }

    if (cleanRange) {
      exportUrl.searchParams.set('range', cleanRange)
      exportUrl.searchParams.set('gid', gid || '0')
    } else if (scope === 'active' && gid) {
      exportUrl.searchParams.set('gid', gid)
    }

    return {
      format: 'pdf',
      url: exportUrl.toString(),
    }
  }

  function isAllowedGoogleExportHost(hostname) {
    const host = String(hostname || '').toLowerCase()
    return (
      host === 'docs.google.com' ||
      host.endsWith('.googleusercontent.com') ||
      host === 'drive.usercontent.google.com'
    )
  }

  async function requireTenantMember(req, res) {
    const identity = await requireIdentity(req, res)
    if (!identity) return null
    if (typeof resolveRequestCompanyContext !== 'function') {
      sendJson(res, 403, { error: 'Forbidden: konteks perusahaan tidak tersedia.', code: 'TENANT_ACCESS_DENIED' })
      return null
    }
    const companyCtx = await resolveRequestCompanyContext(req, identity)
    if (!companyCtx || companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return null
    }
    return { identity, companyCtx }
  }

  async function getKnownCompanyIds(companyCtx) {
    const out = new Set()
    if (typeof listActiveCompanies === 'function') {
      const rows = await listActiveCompanies().catch(() => [])
      for (const r of Array.isArray(rows) ? rows : []) {
        const id = String(r?.id ?? r?.companyId ?? r ?? '').trim().toLowerCase()
        if (id) out.add(id)
      }
    }
    for (const c of Array.isArray(companyCtx?.accessibleCompanyIds) ? companyCtx.accessibleCompanyIds : []) {
      const id = String(c || '').trim().toLowerCase()
      if (id) out.add(id)
    }
    const active = String(companyCtx?.activeCompanyId || '').trim().toLowerCase()
    if (active) out.add(active)
    return Array.from(out)
  }

  function getAdminCompanyIds(companyCtx) {
    const memberships = Array.isArray(companyCtx?.memberships) ? companyCtx.memberships : []
    const adminIds = memberships
      .filter((m) => ['dev', 'admin'].includes(String(m?.effectiveRole || m?.role || '').trim().toLowerCase()))
      .map((m) => String(m?.companyId || '').trim().toLowerCase())
      .filter(Boolean)
    if (adminIds.length > 0) return Array.from(new Set(adminIds))
    const active = String(companyCtx?.activeCompanyId || '').trim().toLowerCase()
    const eff = String(companyCtx?.effectiveRole || '').trim().toLowerCase()
    if (active && ['dev', 'admin'].includes(eff)) return [active]
    return []
  }

  function buildScopeOpts(companyCtx, knownCompanyIds) {
    const accessible = Array.isArray(companyCtx?.accessibleCompanyIds)
      ? companyCtx.accessibleCompanyIds.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
      : companyCtx?.activeCompanyId
        ? [String(companyCtx.activeCompanyId).trim().toLowerCase()]
        : []
    const uniqueAccessible = Array.from(new Set(accessible))
    return {
      accessibleCompanyIds: uniqueAccessible,
      activeCompanyId: String(companyCtx?.activeCompanyId || '').trim().toLowerCase(),
      knownCompanyIds,
      allowLegacy: uniqueAccessible.length >= 2,
    }
  }

  async function requireTenantAdmin(req, res, message) {
    const roleActor = await requireRole(req, res, ['dev', 'admin'], message)
    if (!roleActor) return null
    let companyCtx = roleActor.companyCtx
    if (!companyCtx && typeof resolveRequestCompanyContext === 'function') {
      companyCtx = await resolveRequestCompanyContext(req, roleActor)
    }
    const activeCompanyId = String(companyCtx?.activeCompanyId || roleActor.companyId || '').trim().toLowerCase()
    if (!companyCtx || companyCtx.invalidRequestedCompany || !activeCompanyId) {
      sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return null
    }
    if (!companyCtx.activeCompanyId) {
      companyCtx = { ...companyCtx, activeCompanyId }
    }
    return { identity: roleActor, companyCtx }
  }

  async function handleTtd(req, res, pathname, parsedUrl) {
    if (pathname === '/api/ttd/list') {
      const memberCtx = await requireTenantMember(req, res)
      if (!memberCtx) return true
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/list' })
        return true
      }
      const knownCompanyIds = await getKnownCompanyIds(memberCtx.companyCtx)
      const items = await listTtdItems(buildScopeOpts(memberCtx.companyCtx, knownCompanyIds))
      sendJson(res, 200, { ok: true, items })
      return true
    }

    if (pathname === '/api/ttd/upload') {
      const adminCtx = await requireTenantAdmin(
        req,
        res,
        'Forbidden: hanya DEV atau Admin yang diizinkan mengelola TTD.'
      )
      if (!adminCtx) return true
      if (req.method !== 'PUT' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/upload' })
        return true
      }
      const rawName = String(parsedUrl.searchParams.get('name') || '').trim()
      const name = sanitizeTtdNameServer(rawName)
      if (!name) {
        sendJson(res, 400, { error: 'Parameter name wajib diisi.' })
        return true
      }
      const activeCompanyId = adminCtx.companyCtx.activeCompanyId
      const adminCompanyIds = getAdminCompanyIds(adminCtx.companyCtx)
      const knownCompanyIds = await getKnownCompanyIds(adminCtx.companyCtx)
      const rawKey = String(parsedUrl.searchParams.get('key') || '').trim()
      if (rawKey) {
        if (!isValidScopedR2Key(rawKey, ttdPrefix) || !/\.png$/i.test(rawKey)) {
          sendJson(res, 400, { error: 'Key TTD tidak valid.' })
          return true
        }
        const parsedKey = parseScopedStorageKey(rawKey, ttdPrefix, knownCompanyIds)
        if (!parsedKey.ok || parsedKey.isLegacy || !adminCompanyIds.includes(parsedKey.companyId)) {
          sendJson(res, 403, {
            error: 'Forbidden: hanya Admin perusahaan tujuan yang diizinkan mengelola key TTD tersebut.',
            code: 'TENANT_ACCESS_DENIED',
          })
          return true
        }
      }
      const key = rawKey || buildTtdKey(name, activeCompanyId)

      const fileBuffer = await readRawBody(req, 5 * 1024 * 1024)
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'File gambar TTD kosong.' })
        return true
      }
      // Validasi PNG signature (89 50 4E 47 0D 0A 1A 0A)
      const isPng =
        fileBuffer.length >= 8 &&
        fileBuffer[0] === 0x89 &&
        fileBuffer[1] === 0x50 &&
        fileBuffer[2] === 0x4e &&
        fileBuffer[3] === 0x47
      if (!isPng) {
        sendJson(res, 400, { error: 'File tanda tangan harus berformat PNG (.png) yang valid.' })
        return true
      }

      await saveTtdBuffer(name, key, fileBuffer, activeCompanyId)
      sendJson(res, 200, {
        ok: true,
        name,
        key,
        companyId: activeCompanyId,
        url: `/api/ttd/file?key=${encodeURIComponent(key)}`,
      })
      return true
    }

    if (pathname === '/api/ttd/file') {
      const memberCtx = await requireTenantMember(req, res)
      if (!memberCtx) return true
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/ttd/file' })
        return true
      }
      const key = String(parsedUrl.searchParams.get('key') || '').trim()
      if (!isValidScopedR2Key(key, ttdPrefix)) {
        sendJson(res, 400, { error: 'Key TTD tidak valid.' })
        return true
      }
      const knownCompanyIds = await getKnownCompanyIds(memberCtx.companyCtx)
      const scopeOpts = buildScopeOpts(memberCtx.companyCtx, knownCompanyIds)
      const access = canAccessTenantStorageKey({
        key,
        rootPrefix: ttdPrefix,
        accessibleCompanyIds: scopeOpts.accessibleCompanyIds,
        knownCompanyIds,
        allowLegacyForMultiCompany: true,
      })
      if (!access.allowed) {
        sendJson(res, 403, { error: 'Forbidden: akses tanda tangan perusahaan lain ditolak.', code: 'TENANT_ACCESS_DENIED' })
        return true
      }
      const buf = await getTtdBufferByKey(key)
      if (!buf) {
        sendJson(res, 404, { error: 'File tanda tangan tidak ditemukan.' })
        return true
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': buf.length,
      })
      if (req.method === 'HEAD') {
        res.end()
        return true
      }
      res.end(buf)
      return true
    }

    return false
  }

  async function handle(req, res, pathname, parsedUrl) {
    if (pathname.startsWith('/api/ttd/')) {
      return await handleTtd(req, res, pathname, parsedUrl)
    }

    const r2Client = getR2Client()
    const S3 = getS3()

    if (req.method === 'GET' && pathname === '/api/templates') {
      const memberCtx = await requireTenantMember(req, res)
      if (!memberCtx) return true
      const knownCompanyIds = await getKnownCompanyIds(memberCtx.companyCtx)
      const tree = await getCurrentTemplateTree(buildScopeOpts(memberCtx.companyCtx, knownCompanyIds))
      sendJson(res, 200, tree)
      return true
    }

    if (req.method === 'GET' && pathname === '/api/templates/file') {
      const memberCtx = await requireTenantMember(req, res)
      if (!memberCtx) return true
      const id = parsedUrl.searchParams.get('id') || ''
      const decoded = decodeBase64Url(id)
      const knownCompanyIds = await getKnownCompanyIds(memberCtx.companyCtx)
      const scopeOpts = buildScopeOpts(memberCtx.companyCtx, knownCompanyIds)

      if (decoded.startsWith('r2:')) {
        const key = decoded.slice(3)
        if (!isValidScopedR2Key(key, r2Prefix)) {
          sendJson(res, 400, { error: 'Key template R2 tidak valid' })
          return true
        }
        const access = canAccessTenantStorageKey({
          key,
          rootPrefix: r2Prefix,
          accessibleCompanyIds: scopeOpts.accessibleCompanyIds,
          knownCompanyIds,
          allowLegacyForMultiCompany: true,
        })
        if (!access.allowed) {
          sendJson(res, 403, { error: 'Forbidden: akses template perusahaan lain ditolak.', code: 'TENANT_ACCESS_DENIED' })
          return true
        }
        if (!r2Client) {
          sendJson(res, 404, { error: 'Penyimpanan R2 tidak aktif di server ini' })
          return true
        }
        const entry = await getTemplateFileCached(`r2:${key}`, () => getR2ObjectBuffer(key).catch(() => null))
        if (!entry) {
          sendJson(res, 404, { error: 'File template tidak ditemukan di Cloudflare R2' })
          return true
        }
        const fileName = path.basename(key)
        const baseHeaders = { ETag: entry.etag, 'Cache-Control': 'private, no-cache' }
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, baseHeaders)
          res.end()
          return true
        }
        res.writeHead(200, {
          ...baseHeaders,
          'Content-Type': fileName.toLowerCase().endsWith('.xlsx')
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
          'Content-Length': entry.buf.length,
        })
        res.end(entry.buf)
        return true
      }

      const relClean = decoded.replace(/^\/+/, '')
      const localCheck = canAccessTenantStorageKey({
        key: `${r2Prefix}${relClean}`,
        rootPrefix: r2Prefix,
        accessibleCompanyIds: scopeOpts.accessibleCompanyIds,
        knownCompanyIds,
        allowLegacyForMultiCompany: true,
      })
      if (!localCheck.allowed) {
        sendJson(res, localCheck.reason === 'INVALID_KEY' ? 400 : 403, {
          error:
            localCheck.reason === 'INVALID_KEY'
              ? 'Path file template tidak valid.'
              : 'Forbidden: akses template perusahaan lain ditolak.',
          ...(localCheck.reason === 'INVALID_KEY' ? {} : { code: 'TENANT_ACCESS_DENIED' }),
        })
        return true
      }

      const parts = relClean.split('/').filter(Boolean)
      const filePath = resolveInsideDir(templatesDir, ...parts)

      if (!filePath || !fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File template tidak ditemukan' })
        return true
      }

      const stat = await fsp.stat(filePath)
      const localEtag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
      if (req.headers['if-none-match'] === localEtag) {
        res.writeHead(304, { ETag: localEtag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return true
      }
      res.writeHead(200, {
        ETag: localEtag,
        'Cache-Control': 'private, no-cache',
        'Content-Type': filePath.toLowerCase().endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': stat.size,
      })
      streamFileToResponse(filePath, res, false)
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/folder') {
      // MED-BE-08: Autentikasi & validasi tenant WAJIB sebelum readRawBody
      const actorCtx = await requireTenantMember(req, res)
      if (!actorCtx) return true

      const raw = await readRawBody(req, 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, 'Umum')
      const folder = sanitizeFolderPath(body.folder, '')
      const isCvExpertResult =
        Boolean(body.cvResult) && jenis.toLowerCase() === 'cv' && folder.includes('/')

      if (!isCvExpertResult && !hasTenantRoleAccess(actorCtx.companyCtx, ['dev', 'admin'])) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya DEV atau Admin yang diizinkan membuat folder baru.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }

      if (!folder) {
        sendJson(res, 400, { error: 'Nama folder tidak boleh kosong' })
        return true
      }

      const activeCompanyId = actorCtx.companyCtx.activeCompanyId
      const knownCompanyIds = await getKnownCompanyIds(actorCtx.companyCtx)
      const scopeOpts = buildScopeOpts(actorCtx.companyCtx, knownCompanyIds)

      if (r2Client) {
        const keepKey = buildR2Key(jenis, folder, '.keep', activeCompanyId)
        await r2Client.send(
          new S3.PutObjectCommand({
            Bucket: r2BucketName,
            Key: keepKey,
            Body: Buffer.from(''),
            ContentType: 'application/octet-stream',
          })
        )
        const tree = await scanTemplateTreeFromR2(scopeOpts)
        sendJson(res, 200, { ok: true, jenis, folder, companyId: activeCompanyId, tree })
        return true
      }

      const targetDir = resolveInsideDir(templatesDir, activeCompanyId, jenis, ...folder.split('/'))
      if (!targetDir) {
        sendJson(res, 400, { error: 'Path folder tidak valid' })
        return true
      }

      await fsp.mkdir(targetDir, { recursive: true })
      const tree = await scanTemplateTree(scopeOpts)
      sendJson(res, 200, { ok: true, jenis, folder, companyId: activeCompanyId, tree })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/rename-folder') {
      const adminCtx = await requireTenantAdmin(
        req,
        res,
        'Forbidden: hanya DEV atau Admin yang diizinkan mengganti nama folder.'
      )
      if (!adminCtx) return true

      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, '')
      const oldFolder = sanitizeSegment(body.oldFolder, '')
      const newFolder = sanitizeSegment(body.newFolder, '')

      if (!jenis || !oldFolder || !newFolder) {
        sendJson(res, 400, { error: 'jenis, oldFolder, dan newFolder wajib diisi.' })
        return true
      }
      if (oldFolder === newFolder) {
        sendJson(res, 400, { error: 'Nama folder baru harus berbeda dari nama lama.' })
        return true
      }

      const activeCompanyId = adminCtx.companyCtx.activeCompanyId
      const knownCompanyIds = await getKnownCompanyIds(adminCtx.companyCtx)
      const scopeOpts = buildScopeOpts(adminCtx.companyCtx, knownCompanyIds)
      const canTouchLegacy = getAdminCompanyIds(adminCtx.companyCtx).length >= 2

      if (r2Client) {
        const listR2ByPrefix = async (prefix) => {
          const out = []
          let token
          do {
            const listed = await r2Client.send(
              new S3.ListObjectsV2Command({
                Bucket: r2BucketName,
                Prefix: prefix,
                ContinuationToken: token,
              })
            )
            for (const obj of listed.Contents || []) {
              if (obj.Key) out.push(obj.Key)
            }
            token = listed.IsTruncated ? listed.NextContinuationToken : undefined
          } while (token)
          return out
        }

        let oldPrefix = `${r2Prefix}${activeCompanyId}/${jenis}/${oldFolder}/`
        const newPrefix = `${r2Prefix}${activeCompanyId}/${jenis}/${newFolder}/`
        let keysToMove = await listR2ByPrefix(oldPrefix)
        if (keysToMove.length === 0 && canTouchLegacy) {
          const legacyPrefix = `${r2Prefix}${jenis}/${oldFolder}/`
          const legacyKeys = await listR2ByPrefix(legacyPrefix)
          if (legacyKeys.length > 0) {
            oldPrefix = legacyPrefix
            keysToMove = legacyKeys
          }
        }

        if (keysToMove.length === 0) {
          sendJson(res, 404, { error: `Folder "${oldFolder}" tidak ditemukan di R2.` })
          return true
        }

        const encodeSource = (k) =>
          `${r2BucketName}/${k.split('/').map(encodeURIComponent).join('/')}`

        for (const oldKey of keysToMove) {
          const suffix = oldKey.slice(oldPrefix.length)
          const newKey = `${newPrefix}${suffix}`
          await r2Client.send(
            new S3.CopyObjectCommand({
              Bucket: r2BucketName,
              CopySource: encodeSource(oldKey),
              Key: newKey,
            })
          )
          await r2Client.send(
            new S3.DeleteObjectCommand({
              Bucket: r2BucketName,
              Key: oldKey,
            })
          )
        }

        const tree = await scanTemplateTreeFromR2(scopeOpts)
        sendJson(res, 200, { ok: true, jenis, oldFolder, newFolder, movedCount: keysToMove.length, tree })
        return true
      }

      const oldDir = resolveInsideDir(templatesDir, activeCompanyId, jenis, oldFolder)
      const newDir = resolveInsideDir(templatesDir, activeCompanyId, jenis, newFolder)
      if (!oldDir || !newDir) {
        sendJson(res, 400, { error: 'Path folder tidak valid.' })
        return true
      }
      if (!fs.existsSync(oldDir)) {
        sendJson(res, 404, { error: `Folder "${oldFolder}" tidak ditemukan.` })
        return true
      }
      if (fs.existsSync(newDir)) {
        sendJson(res, 409, { error: `Folder "${newFolder}" sudah ada.` })
        return true
      }
      await fsp.rename(oldDir, newDir)
      const tree = await scanTemplateTree(scopeOpts)
      sendJson(res, 200, { ok: true, jenis, oldFolder, newFolder, tree })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/rename-file') {
      const adminCtx = await requireTenantAdmin(
        req,
        res,
        'Forbidden: hanya DEV atau Admin yang diizinkan mengganti nama file template.'
      )
      if (!adminCtx) return true

      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const jenis = sanitizeSegment(body.jenis, '')
      const folder = sanitizeSegment(body.folder, '')
      const rawOldFile = String(body.oldFileName || '').trim()
      const rawNewFile = String(body.newFileName || '').trim()

      const oldExtMatch = rawOldFile.match(/\.(docx|xlsx)$/i)
      const preservedExt = oldExtMatch ? oldExtMatch[0].toLowerCase() : '.docx'
      const cleanFileName = (name, ext = preservedExt) => {
        const base = sanitizeSegment(name.replace(/\.(docx|xlsx)$/i, ''), '')
        return base ? `${base}${ext}` : ''
      }
      const oldFileName = cleanFileName(rawOldFile, preservedExt)
      const newFileName = cleanFileName(rawNewFile, preservedExt)

      if (!jenis || !folder || !oldFileName || !newFileName) {
        sendJson(res, 400, { error: 'jenis, folder, oldFileName, dan newFileName wajib diisi.' })
        return true
      }
      if (oldFileName === newFileName) {
        sendJson(res, 400, { error: 'Nama file baru harus berbeda dari nama lama.' })
        return true
      }

      const activeCompanyId = adminCtx.companyCtx.activeCompanyId
      const knownCompanyIds = await getKnownCompanyIds(adminCtx.companyCtx)
      const scopeOpts = buildScopeOpts(adminCtx.companyCtx, knownCompanyIds)
      const canTouchLegacy = getAdminCompanyIds(adminCtx.companyCtx).length >= 2

      if (r2Client) {
        let oldKey = buildR2Key(jenis, folder, oldFileName, activeCompanyId)
        let sourceFound = await r2KeyExists(oldKey).catch(() => false)
        if (!sourceFound && canTouchLegacy) {
          const legacyKey = buildR2Key(jenis, folder, oldFileName)
          if (await r2KeyExists(legacyKey).catch(() => false)) {
            oldKey = legacyKey
            sourceFound = true
          }
        }
        if (!sourceFound) {
          sendJson(res, 404, { error: `File "${oldFileName}" tidak ditemukan di penyimpanan.` })
          return true
        }
        const newKey = buildR2Key(jenis, folder, newFileName, activeCompanyId)
        if (await r2KeyExists(newKey).catch(() => false)) {
          sendJson(res, 409, {
            ok: false,
            code: 'FILE_ALREADY_EXISTS',
            error: `File "${newFileName}" sudah ada. Gunakan nama lain untuk mencegah penimpaan.`,
          })
          return true
        }
        const encodeSource = (k) =>
          `${r2BucketName}/${k.split('/').map(encodeURIComponent).join('/')}`
        try {
          await r2Client.send(
            new S3.CopyObjectCommand({
              Bucket: r2BucketName,
              CopySource: encodeSource(oldKey),
              Key: newKey,
            })
          )
          await r2Client.send(
            new S3.DeleteObjectCommand({
              Bucket: r2BucketName,
              Key: oldKey,
            })
          )
        } catch (err) {
          console.error('[R2] Gagal mengganti nama file:', err?.message || err)
          sendJson(res, 502, { error: 'Gagal mengganti nama file di penyimpanan R2.' })
          return true
        }
        const tree = await scanTemplateTreeFromR2(scopeOpts)
        sendJson(res, 200, { ok: true, jenis, folder, oldFileName, newFileName, tree })
        return true
      }

      const oldPath = resolveInsideDir(templatesDir, activeCompanyId, jenis, folder, oldFileName)
      const newPath = resolveInsideDir(templatesDir, activeCompanyId, jenis, folder, newFileName)
      if (!oldPath || !newPath) {
        sendJson(res, 400, { error: 'Path file tidak valid.' })
        return true
      }
      if (!fs.existsSync(oldPath)) {
        sendJson(res, 404, { error: `File "${oldFileName}" tidak ditemukan.` })
        return true
      }
      if (fs.existsSync(newPath)) {
        sendJson(res, 409, { error: `File "${newFileName}" sudah ada.` })
        return true
      }
      await fsp.rename(oldPath, newPath)
      const tree = await scanTemplateTree(scopeOpts)
      sendJson(res, 200, { ok: true, jenis, folder, oldFileName, newFileName, tree })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/upload') {
      const decJenis = safeDecodeUriComponent(req.headers['x-jenis'] || 'Umum')
      const decFolder = safeDecodeUriComponent(req.headers['x-folder'] || 'Default')
      const decFilename = safeDecodeUriComponent(req.headers['x-filename'] || 'template.docx')
      if (!decJenis.ok || !decFolder.ok || !decFilename.ok) {
        sendJson(res, 400, { error: 'Header nama atau folder template mengandung encoding URI tidak valid.' })
        return true
      }

      const jenis = sanitizeSegment(decJenis.value, 'Umum')
      const folder = sanitizeFolderPath(decFolder.value, 'Default')
      const isCvExpertResult =
        String(req.headers['x-cv-result'] || '') === '1' &&
        jenis.toLowerCase() === 'cv' &&
        folder.includes('/')

      let uploaderIsAdminOrDev = false
      let uploaderCompanyCtx
      if (isCvExpertResult) {
        const memberCtx = await requireTenantMember(req, res)
        if (!memberCtx) return true
        uploaderCompanyCtx = memberCtx.companyCtx
        uploaderIsAdminOrDev = hasTenantRoleAccess(memberCtx.companyCtx, ['dev', 'admin'])
      } else {
        const adminCtx = await requireTenantAdmin(
          req,
          res,
          'Forbidden: hanya DEV atau Admin yang diizinkan mengunggah template.'
        )
        if (!adminCtx) return true
        uploaderCompanyCtx = adminCtx.companyCtx
        uploaderIsAdminOrDev = true
      }

      const requestedOverwrite = String(req.headers['x-overwrite'] || '').trim().toLowerCase() === 'true'
      if (requestedOverwrite && !uploaderIsAdminOrDev) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya DEV atau Admin yang diizinkan menimpa (overwrite) template atau dokumen yang ada.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }

      const rawFilename = decFilename.value
      const isXlsxAllowed = jenis.toLowerCase() === 'invoice' && /\.xlsx$/i.test(rawFilename)
      const safeFilename = isXlsxAllowed
        ? sanitizeSegment(rawFilename, 'template.xlsx').replace(/(\.xlsx)?$/i, '.xlsx')
        : sanitizeSegment(rawFilename, 'template.docx').replace(/(\.docx)?$/i, '.docx')

      let fileBuffer
      try {
        fileBuffer = await readRawBody(req, TEMPLATE_MAX_UPLOAD_BYTES)
      } catch (err) {
        const isTooLarge = err?.statusCode === 413 || /melebihi batas|terlalu besar|413/i.test(String(err?.message || ''))
        sendJson(res, isTooLarge ? 413 : 400, {
          error: isTooLarge ? 'Ukuran berkas template melebihi batas 25 MB.' : 'Gagal membaca berkas template.',
        })
        return true
      }
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'File kosong' })
        return true
      }

      const ooxmlCheck = validateOoxmlZipBuffer(fileBuffer, isXlsxAllowed ? 'xlsx' : 'docx')
      if (!ooxmlCheck.ok) {
        sendJson(res, 400, { error: ooxmlCheck.error, code: ooxmlCheck.code })
        return true
      }

      const activeCompanyId = uploaderCompanyCtx.activeCompanyId
      const knownCompanyIds = await getKnownCompanyIds(uploaderCompanyCtx)
      const scopeOpts = buildScopeOpts(uploaderCompanyCtx, knownCompanyIds)
      const allowOverwrite = requestedOverwrite && uploaderIsAdminOrDev
      const uploadContentType = isXlsxAllowed
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

      if (r2Client) {
        let safeFinalName = safeFilename
        if (!allowOverwrite) {
          let collisionResolved = false
          for (let i = 2, checks = 0; checks < MAX_R2_COLLISION_CHECKS; i += 1, checks += 1) {
            const exists = await r2KeyExists(buildR2Key(jenis, folder, safeFinalName, activeCompanyId))
            if (!exists) {
              collisionResolved = true
              break
            }
            safeFinalName = isXlsxAllowed
              ? safeFilename.replace(/\.xlsx$/i, ` (${i}).xlsx`)
              : safeFilename.replace(/\.docx$/i, ` (${i}).docx`)
          }
          if (!collisionResolved) {
            const suffix = Date.now().toString(36)
            safeFinalName = isXlsxAllowed
              ? safeFilename.replace(/\.xlsx$/i, ` (${suffix}).xlsx`)
              : safeFilename.replace(/\.docx$/i, ` (${suffix}).docx`)
          }
        }
        const objectKey = buildR2Key(jenis, folder, safeFinalName, activeCompanyId)
        await r2Client.send(
          new S3.PutObjectCommand({
            Bucket: r2BucketName,
            Key: objectKey,
            Body: fileBuffer,
            ContentType: uploadContentType,
          })
        )
        invalidateTemplateCaches?.()

        const tree = await scanTemplateTreeFromR2(scopeOpts)
        sendJson(res, 200, {
          ok: true,
          jenis,
          folder,
          companyId: activeCompanyId,
          fileName: safeFinalName,
          url: `/api/templates/file?id=${encodeBase64Url(`r2:${objectKey}`)}`,
          tree,
        })
        return true
      }

      const targetDir = resolveInsideDir(templatesDir, activeCompanyId, jenis, ...folder.split('/'))
      if (!targetDir) {
        sendJson(res, 400, { error: 'Direktori tujuan tidak valid' })
        return true
      }

      await fsp.mkdir(targetDir, { recursive: true })
      let safeFinalName = safeFilename
      if (!allowOverwrite) {
        for (let i = 2; fs.existsSync(path.join(targetDir, safeFinalName)); i += 1) {
          safeFinalName = isXlsxAllowed
            ? safeFilename.replace(/\.xlsx$/i, ` (${i}).xlsx`)
            : safeFilename.replace(/\.docx$/i, ` (${i}).docx`)
        }
      }
      const destFile = path.join(targetDir, safeFinalName)
      await fsp.writeFile(destFile, fileBuffer)
      invalidateTemplateCaches?.()

      const tree = await scanTemplateTree(scopeOpts)
      const fileId = encodeBase64Url(`${activeCompanyId}/${jenis}/${folder}/${safeFinalName}`)
      sendJson(res, 200, {
        ok: true,
        jenis,
        folder,
        companyId: activeCompanyId,
        fileName: safeFinalName,
        url: `/api/templates/file?id=${fileId}`,
        tree,
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/upload-archive') {
      if (!(await requireRole(req, res, ['dev', 'admin'], 'Forbidden: hanya DEV atau Admin yang diizinkan mengunggah arsip.'))) {
        return true
      }
      req.resume()
      res.writeHead(501, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Impor arsip .rar belum didukung di server ini. Gunakan file .zip.')
      return true
    }

    if (req.method === 'POST' && pathname === '/api/templates/convert-doc') {
      const auth = await requireTenantMember(req, res)
      if (!auth) return true
      if (!pdfService.convertDocBufferToDocxBuffer) {
        req.resume()
        sendJson(res, 501, { error: 'Konversi .doc ke .docx tidak tersedia di server ini.' })
        return true
      }
      const docBuffer = await readRawBody(req, 25 * 1024 * 1024)
      if (!docBuffer || docBuffer.length < 8) {
        sendJson(res, 400, { error: 'Berkas .doc kosong atau tidak valid.' })
        return true
      }
      // Jika sudah DOCX (PK), validasi struktur OOXML lalu kembalikan
      if (docBuffer[0] === 0x50 && docBuffer[1] === 0x4b) {
        const ooxml = validateOoxmlZipBuffer(docBuffer, 'docx')
        if (!ooxml.ok) {
          sendJson(res, 400, { error: ooxml.error, code: ooxml.code })
          return true
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Length': docBuffer.length,
        })
        res.end(docBuffer)
        return true
      }
      // Validasi OLE2 magic bytes .doc (D0 CF 11 E0)
      if (docBuffer[0] !== 0xd0 || docBuffer[1] !== 0xcf || docBuffer[2] !== 0x11 || docBuffer[3] !== 0xe0) {
        sendJson(res, 400, { error: 'Berkas bukan dokumen Microsoft Word (.doc) yang valid.' })
        return true
      }
      try {
        const docxBuf = await pdfService.convertDocBufferToDocxBuffer(docBuffer)
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Length': docxBuf.length,
        })
        res.end(docxBuf)
      } catch (err) {
        const status = err?.statusCode || 500
        console.error('[DOC->DOCX] Konversi gagal:', err?.message || err)
        sendJson(res, status, {
          error:
            status === 503
              ? 'Server sedang sibuk memproses konversi dokumen. Coba lagi sebentar.'
              : 'Gagal mengonversi .doc ke .docx.',
        })
      }
      return true
    }

    if (req.method === 'POST' && pathname === '/api/preview-pdf') {
      const auth = await requireTenantMember(req, res)
      if (!auth) return true
      const activeCompanyId = String(auth.companyCtx?.activeCompanyId || '').trim().toLowerCase()
      if (!activeCompanyId) {
        sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
        return true
      }
      if (!pdfService.getEngine()) {
        req.resume()
        sendJson(res, 501, {
          error: 'Preview PDF membutuhkan Microsoft Word (Windows) atau LibreOffice (Linux/Docker) di server.',
        })
        return true
      }
      let docxBuffer
      try {
        docxBuffer = await readRawBody(req, PREVIEW_PDF_MAX_BYTES)
      } catch (err) {
        const isTooLarge = err?.statusCode === 413 || /melebihi batas|terlalu besar|413/i.test(String(err?.message || ''))
        sendJson(res, isTooLarge ? 413 : 400, {
          error: isTooLarge ? 'Ukuran dokumen DOCX melebihi batas 25 MB.' : 'Gagal membaca dokumen DOCX.',
        })
        return true
      }
      if (!docxBuffer || docxBuffer.length === 0) {
        sendJson(res, 400, { error: 'Dokumen DOCX kosong' })
        return true
      }
      const ooxml = validateOoxmlZipBuffer(docxBuffer, 'docx')
      if (!ooxml.ok) {
        sendJson(res, 400, { error: ooxml.error, code: ooxml.code })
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

      let pdfBuffer
      let pdfMeta = { cacheStatus: 'MISS', engine: pdfService.getEngine() || 'unknown' }
      try {
        pdfBuffer = await pdfService.convertDocxBufferToPdfBuffer(docxBuffer, {
          signal: abortController.signal,
          companyId: activeCompanyId,
          onMeta: (meta) => {
            if (meta && typeof meta === 'object') {
              pdfMeta = {
                cacheStatus: String(meta.cacheStatus || 'MISS'),
                engine: String(meta.engine || pdfService.getEngine() || 'unknown'),
              }
            }
          },
        })
      } catch (err) {
        if (abortController.signal.aborted || err?.name === 'AbortError' || res.writableEnded) {
          return true
        }
        const status = err?.statusCode || 500
        console.error('[PDF] Konversi gagal:', err?.message || err)
        const safeMessage =
          status === 413
            ? 'Ukuran dokumen DOCX terlalu besar.'
            : status >= 400 && status < 500
              ? 'Dokumen DOCX tidak dapat dikonversi ke PDF.'
              : 'Konversi PDF gagal di server.'
        sendJson(res, status, { error: safeMessage })
        return true
      } finally {
        if (typeof res.off === 'function') {
          res.off('close', onResClose)
        } else if (typeof res.removeListener === 'function') {
          res.removeListener('close', onResClose)
        }
      }
      if (abortController.signal.aborted || res.writableEnded) {
        return true
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuffer.length,
        'X-Pdf-Cache': pdfMeta.cacheStatus,
        'X-Pdf-Engine': pdfMeta.engine,
      })
      res.end(pdfBuffer)
      return true
    }

    // Klien membundel daftar template awal dengan URL "/templates/<jenis>/<folder>/<berkas>.docx".
    // URL itu TIDAK lagi disajikan sebagai file statis publik; di sini ia dilayani hanya untuk pengguna yang login.
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/templates/') && /\.docx$/i.test(pathname)) {
      const memberCtx = await requireTenantMember(req, res)
      if (!memberCtx) return true
      let rel = ''
      try {
        rel = decodeURIComponent(pathname.slice('/templates/'.length))
      } catch {
        sendJson(res, 400, { error: 'Path template tidak valid' })
        return true
      }
      const parts = rel.split('/').filter(Boolean)
      if (parts.length === 0 || parts.some((p) => p === '..' || p.startsWith('~$'))) {
        sendJson(res, 400, { error: 'Path template tidak valid' })
        return true
      }
      const key = `${r2Prefix}${parts.join('/')}`
      const knownCompanyIds = await getKnownCompanyIds(memberCtx.companyCtx)
      const scopeOpts = buildScopeOpts(memberCtx.companyCtx, knownCompanyIds)
      const access = canAccessTenantStorageKey({
        key,
        rootPrefix: r2Prefix,
        accessibleCompanyIds: scopeOpts.accessibleCompanyIds,
        knownCompanyIds,
        allowLegacyForMultiCompany: true,
      })
      if (!access.allowed) {
        sendJson(res, access.reason === 'INVALID_KEY' ? 400 : 403, {
          error:
            access.reason === 'INVALID_KEY'
              ? 'Path template tidak valid'
              : 'Forbidden: akses template perusahaan lain ditolak.',
          ...(access.reason === 'INVALID_KEY' ? {} : { code: 'TENANT_ACCESS_DENIED' }),
        })
        return true
      }
      const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      if (r2Client) {
        const entry = await getTemplateFileCached(`r2:${key}`, () => getR2ObjectBuffer(key).catch(() => null))
        if (entry) {
          const h = { ETag: entry.etag, 'Cache-Control': 'private, no-cache' }
          if (req.headers['if-none-match'] === entry.etag) {
            res.writeHead(304, h)
            res.end()
            return true
          }
          res.writeHead(200, { ...h, 'Content-Type': docxType, 'Content-Length': entry.buf.length })
          res.end(req.method === 'HEAD' ? undefined : entry.buf)
          return true
        }
      }
      const filePath = resolveInsideDir(templatesDir, ...parts)
      const st = filePath ? await fsp.stat(filePath).catch(() => null) : null
      if (!filePath || !st || !st.isFile()) {
        sendJson(res, 404, { error: 'File template tidak ditemukan' })
        return true
      }
      const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return true
      }
      res.writeHead(200, { ETag: etag, 'Cache-Control': 'private, no-cache', 'Content-Type': docxType, 'Content-Length': st.size })
      if (req.method === 'HEAD') res.end()
      else streamFileToResponse(filePath, res, false)
      return true
    }

    // Saat build, Vite menyalin template yang di-glob klien menjadi /assets/<nama>-<hash>.docx.
    // File itu berisi dokumen klien, jadi hanya dilayani untuk pengguna yang login (bukan statis publik).
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/assets/') && /\.docx$/i.test(pathname)) {
      if (!(await requireTenantMember(req, res))) return true
      let rel = ''
      try {
        rel = decodeURIComponent(pathname.slice(1))
      } catch {
        sendJson(res, 400, { error: 'Path berkas tidak valid' })
        return true
      }
      const parts = rel.split('/').filter(Boolean)
      if (parts.some((p) => p === '..')) {
        sendJson(res, 400, { error: 'Path berkas tidak valid' })
        return true
      }
      const filePath = resolveInsideDir(distDir, ...parts)
      const st = filePath ? await fsp.stat(filePath).catch(() => null) : null
      if (!filePath || !st || !st.isFile()) {
        sendJson(res, 404, { error: 'Berkas tidak ditemukan' })
        return true
      }
      const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
        res.end()
        return true
      }
      res.writeHead(200, {
        ETag: etag,
        'Cache-Control': 'private, no-cache',
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': st.size,
      })
      if (req.method === 'HEAD') res.end()
      else streamFileToResponse(filePath, res, false)
      return true
    }

    if (req.method === 'POST' && pathname === '/api/invoice/google-sheet-export') {
      if (!(await requireTenantMember(req, res))) return true
      let rawBody
      try {
        rawBody = await readRawBody(req, 4096)
      } catch {
        sendJson(res, 413, { error: 'Payload tautan terlalu besar.' })
        return true
      }
      let body
      try {
        body = JSON.parse(rawBody.toString('utf8'))
      } catch {
        sendJson(res, 400, { error: 'Body JSON tidak valid.' })
        return true
      }
      const exportSpec = parseGoogleSheetExportRequest(body?.url, {
        format: body?.format,
        scope: body?.scope,
        gid: body?.gid,
        orientation: body?.orientation,
        size: body?.size,
        scale: body?.scale,
        fitWidth: body?.fitWidth,
        margins: body?.margins,
        gridlines: body?.gridlines,
        repeatFrozenRows: body?.repeatFrozenRows,
        sheetNames: body?.sheetNames,
        printTitle: body?.printTitle,
        pageNumbers: body?.pageNumbers,
        hAlign: body?.hAlign,
        pageOrder: body?.pageOrder,
        range: body?.range,
      })
      if (!exportSpec) {
        sendJson(res, 400, {
          error: 'Tautan tidak valid. Gunakan link resmi https://docs.google.com/spreadsheets/d/...',
        })
        return true
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20000)
      if (typeof timer.unref === 'function') timer.unref()
      try {
        let currentUrl = exportSpec.url
        let resp = null
        for (let hop = 0; hop < 5; hop += 1) {
          resp = await fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
              Accept:
                exportSpec.format === 'pdf'
                  ? 'application/pdf,*/*'
                  : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*',
            },
          })
          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get('location')
            if (!loc) break
            const nextParsed = new URL(loc, currentUrl)
            if (nextParsed.hostname.toLowerCase() === 'accounts.google.com') {
              sendJson(res, 422, {
                error:
                  'Google Sheets bersifat privat. Ubah akses Bagikan (Share) menjadi "Siapa saja yang memiliki link" terlebih dahulu.',
              })
              return true
            }
            if (nextParsed.protocol !== 'https:' || !isAllowedGoogleExportHost(nextParsed.hostname)) {
              sendJson(res, 502, { error: 'Redirect ekspor Google Sheets ditolak demi keamanan.' })
              return true
            }
            currentUrl = nextParsed.toString()
            continue
          }
          break
        }

        if (!resp || !resp.ok) {
          const code = resp?.status || 502
          if (code === 401 || code === 403 || code === 404) {
            sendJson(res, 422, {
              error:
                'Google Sheets tidak dapat diakses. Pastikan tautan benar dan setelan Bagikan (Share) disetel ke "Siapa saja yang memiliki link".',
            })
            return true
          }
          sendJson(res, 502, { error: `Gagal mengunduh data Google Sheets (kode ${code}).` })
          return true
        }

        const declaredLen = Number(resp.headers?.get?.('content-length'))
        if (Number.isFinite(declaredLen) && declaredLen > GOOGLE_SHEET_EXPORT_MAX_BYTES) {
          controller.abort()
          sendJson(res, 413, { error: 'Ukuran ekspor Google Sheets melebihi batas 20 MB.' })
          return true
        }

        let buf
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader()
          const chunks = []
          let totalBytes = 0
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
            totalBytes += chunk.length
            if (totalBytes > GOOGLE_SHEET_EXPORT_MAX_BYTES) {
              await reader.cancel().catch(() => {})
              controller.abort()
              sendJson(res, 413, { error: 'Ukuran ekspor Google Sheets melebihi batas 20 MB.' })
              return true
            }
            chunks.push(chunk)
          }
          buf = Buffer.concat(chunks)
        } else {
          buf = Buffer.from(await resp.arrayBuffer())
          if (buf.length > GOOGLE_SHEET_EXPORT_MAX_BYTES) {
            sendJson(res, 413, { error: 'Ukuran ekspor Google Sheets melebihi batas 20 MB.' })
            return true
          }
        }

        if (exportSpec.format === 'pdf') {
          const isValidPdf =
            buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46
          if (!isValidPdf) {
            sendJson(res, 422, {
              error:
                'Google Sheets mengembalikan halaman HTML/login, bukan data spreadsheet. Pastikan akses link disetel ke "Siapa saja yang memiliki link".',
            })
            return true
          }
        } else {
          const looksLikeZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b
          if (!looksLikeZip) {
            sendJson(res, 422, {
              error:
                'Google Sheets mengembalikan halaman HTML/login, bukan data spreadsheet. Pastikan akses link disetel ke "Siapa saja yang memiliki link".',
            })
            return true
          }
          const ooxml = validateOoxmlZipBuffer(buf, 'xlsx')
          if (!ooxml.ok) {
            sendJson(res, 400, { error: ooxml.error, code: ooxml.code })
            return true
          }
        }

        res.writeHead(200, {
          'Content-Type':
            exportSpec.format === 'pdf'
              ? 'application/pdf'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Cache-Control': 'no-store, private',
          'Content-Length': buf.length,
        })
        res.end(buf)
        return true
      } catch (err) {
        if (err?.name === 'AbortError') {
          sendJson(res, 504, { error: 'Waktu tunggu sinkronisasi Google Sheets habis.' })
          return true
        }
        sendJson(res, 502, { error: 'Gagal terhubung ke Google Sheets.' })
        return true
      } finally {
        clearTimeout(timer)
      }
    }

    return false
  }

  return {
    handle,
  }
}
