// Modul route dokumen statis pegawai (Data <Nama>.pdf: KTP/NPWP/Ijazah/SKK) untuk Bundle Tenaga Ahli (Gate BDL-1).
// Fail-closed multi-tenant per activeCompanyId + sanitasi employeeId + validasi magic bytes %PDF.
import fsp from 'node:fs/promises'
import path from 'node:path'
import { canMutateCompanyEmployee, hasTenantRoleAccess, isValidScopedR2Key } from '../security.mjs'
import { isPdfBuffer } from '../pdfCloudAdapters.mjs'
import { safeDecodeUriComponent } from '../ooxmlGuard.mjs'

export const EMPLOYEE_DOCS_PREFIX = 'EmployeeDocs/'
export const EMPLOYEE_DOCS_MAX_BYTES = 25 * 1024 * 1024

export function sanitizeEmployeeIdParam(raw) {
  const clean = String(raw || '').trim()
  if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\') || clean.includes('\0')) {
    return ''
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(clean)) return ''
  return clean
}

export function sanitizeEmployeeDocFileName(raw, fallback = 'Data-Pegawai.pdf') {
  const base = String(raw || '')
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\0]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const safeBase = (base || fallback.replace(/\.pdf$/i, '')).slice(0, 140)
  return `${safeBase}.pdf`
}

export function isMatchingEmployeeDocKey(key, companyId, employeeId, prefix = EMPLOYEE_DOCS_PREFIX) {
  const cleanCo = String(companyId || '').trim().toLowerCase()
  const cleanEmp = sanitizeEmployeeIdParam(employeeId)
  if (!cleanCo || !cleanEmp) return false
  if (!isValidScopedR2Key(key, prefix, [cleanCo])) return false
  const rest = String(key || '').trim().slice(prefix.length)
  const parts = rest.split('/')
  if (parts.length !== 3) return false
  const [keyCo, keyEmp, fileName] = parts
  if (keyCo.trim().toLowerCase() !== cleanCo) return false
  if (keyEmp !== cleanEmp) return false
  if (!fileName || !/\.pdf$/i.test(fileName)) return false
  return true
}

export function createEmployeeDocsRoutes({
  getDbPool,
  getR2Client,
  getS3,
  getR2ObjectBuffer,
  r2BucketName,
  employeeDocsPrefix = EMPLOYEE_DOCS_PREFIX,
  dataDir,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  recordDataPlaneAudit,
}) {
  async function writeAudit(req, entry) {
    if (typeof recordDataPlaneAudit !== 'function') return
    try {
      await recordDataPlaneAudit(req, entry)
    } catch {
      // Jangan gagalkan request utama bila audit log gagal sementara
    }
  }

  async function canReadEmployeePii({ companyCtx, identity, employeeId, dbPool }) {
    if (hasTenantRoleAccess(companyCtx, ['dev', 'admin'])) return true
    const cleanTarget = String(employeeId || '').trim().toLowerCase()
    if (!cleanTarget) return false
    if (identity?.employeeId !== undefined && identity?.employeeId !== null) {
      if (String(identity.employeeId).trim().toLowerCase() === cleanTarget) return true
    }
    if (dbPool && identity?.username) {
      try {
        const { rows } = await dbPool.query(
          `select e.id, e.kode_unik
             from account_employees ae
             join employees e on e.id = ae.employee_id
            where ae.username = $1
            limit 1`,
          [String(identity.username).trim().toLowerCase()]
        )
        const own = rows?.[0]
        if (own) {
          if (String(own.id) === cleanTarget) return true
          if (String(own.kode_unik || '').trim().toLowerCase() === cleanTarget) return true
        }
      } catch {
        // Fail-closed
      }
    }
    return false
  }
  const localRootDir = path.resolve(dataDir, 'employee-docs')

  function resolveSafeLocalPath(key) {
    const rel = key.startsWith(employeeDocsPrefix) ? key.slice(employeeDocsPrefix.length) : key
    const full = path.resolve(localRootDir, rel)
    if (!full.startsWith(localRootDir + path.sep) && full !== localRootDir) return null
    return full
  }

  async function listDocs(companyId, employeeId) {
    const dirPrefix = `${employeeDocsPrefix}${companyId}/${employeeId}/`
    const r2Client = getR2Client?.()
    const S3 = getS3?.()
    if (r2Client && S3) {
      const resp = await r2Client.send(
        new S3.ListObjectsV2Command({
          Bucket: r2BucketName,
          Prefix: dirPrefix,
          MaxKeys: 50,
        })
      )
      const contents = Array.isArray(resp?.Contents) ? resp.Contents : []
      return contents
        .filter((obj) => obj?.Key && isMatchingEmployeeDocKey(obj.Key, companyId, employeeId, employeeDocsPrefix))
        .map((obj) => ({
          key: obj.Key,
          fileName: path.posix.basename(obj.Key),
          size: Number(obj.Size || 0),
          updatedAt: obj.LastModified ? new Date(obj.LastModified).toISOString() : '',
          url: `/api/employee-docs/${encodeURIComponent(employeeId)}/file?key=${encodeURIComponent(obj.Key)}`,
        }))
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    }

    const localDir = resolveSafeLocalPath(`${companyId}/${employeeId}`)
    if (!localDir) return []
    let entries = []
    try {
      entries = await fsp.readdir(localDir, { withFileTypes: true })
    } catch {
      return []
    }
    const items = []
    for (const ent of entries) {
      if (!ent.isFile() || !/\.pdf$/i.test(ent.name)) continue
      const key = `${dirPrefix}${ent.name}`
      if (!isMatchingEmployeeDocKey(key, companyId, employeeId, employeeDocsPrefix)) continue
      const st = await fsp.stat(path.join(localDir, ent.name)).catch(() => null)
      items.push({
        key,
        fileName: ent.name,
        size: Number(st?.size || 0),
        updatedAt: st?.mtime ? st.mtime.toISOString() : '',
        url: `/api/employee-docs/${encodeURIComponent(employeeId)}/file?key=${encodeURIComponent(key)}`,
      })
    }
    return items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  }

  async function saveDocBuffer(key, buffer) {
    const r2Client = getR2Client?.()
    const S3 = getS3?.()
    if (r2Client && S3) {
      await r2Client.send(
        new S3.PutObjectCommand({
          Bucket: r2BucketName,
          Key: key,
          Body: buffer,
          ContentType: 'application/pdf',
        })
      )
      return
    }
    const fullPath = resolveSafeLocalPath(key)
    if (!fullPath) throw new Error('Path dokumen pegawai tidak valid.')
    await fsp.mkdir(path.dirname(fullPath), { recursive: true })
    await fsp.writeFile(fullPath, buffer)
  }

  async function readDocBuffer(key) {
    const r2Client = getR2Client?.()
    const S3 = getS3?.()
    if (r2Client && S3) {
      try {
        return await getR2ObjectBuffer(key)
      } catch (err) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null
        throw err
      }
    }
    const fullPath = resolveSafeLocalPath(key)
    if (!fullPath) return null
    try {
      return await fsp.readFile(fullPath)
    } catch {
      return null
    }
  }

  async function deleteDocBuffer(key) {
    const r2Client = getR2Client?.()
    const S3 = getS3?.()
    if (r2Client && S3) {
      await r2Client.send(
        new S3.DeleteObjectCommand({
          Bucket: r2BucketName,
          Key: key,
        })
      )
      return
    }
    const fullPath = resolveSafeLocalPath(key)
    if (fullPath) {
      await fsp.rm(fullPath, { force: true }).catch(() => {})
    }
  }

  async function handle(req, res, pathname, parsedUrl) {
    const identity = await requireIdentity(req, res)
    if (!identity) return true

    if (typeof resolveRequestCompanyContext !== 'function') {
      sendJson(res, 403, { error: 'Forbidden: konteks perusahaan tidak tersedia.', code: 'TENANT_ACCESS_DENIED' })
      return true
    }

    const companyCtx = await resolveRequestCompanyContext(req, identity)
    if (!companyCtx || companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return true
    }

    const activeCompanyId = String(companyCtx.activeCompanyId).trim().toLowerCase()

    // GET /api/employee-docs?employeeId=<id>
    if (req.method === 'GET' && pathname === '/api/employee-docs') {
      const rawEmpId = parsedUrl.searchParams.get('employeeId') || ''
      const employeeId = sanitizeEmployeeIdParam(rawEmpId)
      if (!employeeId) {
        sendJson(res, 400, { error: 'Parameter employeeId tidak valid.' })
        return true
      }
      const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
      const allowed = await canReadEmployeePii({ companyCtx, identity, employeeId, dbPool })
      if (!allowed) {
        await writeAudit(req, {
          actor: identity.username,
          actorRole: companyCtx.effectiveRole,
          action: 'employee_doc_list',
          targetType: 'employee_doc',
          targetId: employeeId,
          companyId: activeCompanyId,
          outcome: 'deny',
        })
        sendJson(res, 403, {
          ok: false,
          code: 'PII_ACCESS_FORBIDDEN',
          error: 'Forbidden: hanya Admin/DEV pada perusahaan aktif atau pemilik data yang dapat mengakses dokumen identitas pegawai.',
        })
        return true
      }
      const items = await listDocs(activeCompanyId, employeeId)
      await writeAudit(req, {
        actor: identity.username,
        actorRole: companyCtx.effectiveRole,
        action: 'employee_doc_list',
        targetType: 'employee_doc',
        targetId: employeeId,
        companyId: activeCompanyId,
        outcome: 'allow',
        metadata: { count: items.length },
      })
      sendJson(res, 200, { ok: true, companyId: activeCompanyId, employeeId, items })
      return true
    }

    // POST /api/employee-docs/:employeeId/upload
    const uploadMatch = pathname.match(/^\/api\/employee-docs\/([^/]+)\/upload$/)
    if (uploadMatch) {
      if (req.method !== 'POST' && req.method !== 'PUT') {
        sendJson(res, 405, { error: 'Method tidak diizinkan untuk upload dokumen pegawai.' })
        return true
      }
      if (!hasTenantRoleAccess(companyCtx, ['dev', 'admin'])) {
        sendJson(res, 403, {
          error: 'Forbidden: hanya Admin atau DEV pada perusahaan aktif yang dapat mengunggah dokumen pegawai.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }
      let decodedEmpId = ''
      try {
        decodedEmpId = decodeURIComponent(uploadMatch[1])
      } catch {
        sendJson(res, 400, { error: 'Parameter employeeId tidak valid.' })
        return true
      }
      const employeeId = sanitizeEmployeeIdParam(decodedEmpId)
      if (!employeeId) {
        sendJson(res, 400, { error: 'Parameter employeeId tidak valid.' })
        return true
      }

      const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
      if (dbPool) {
        const isNumericEmpId = /^\d+$/.test(employeeId)
        const { rows: empRows } = await dbPool.query(
          isNumericEmpId
            ? 'select id, home_company_id from employees where id = $1 limit 1'
            : 'select id, home_company_id from employees where kode_unik = $1 limit 1',
          [isNumericEmpId ? Number(employeeId) : employeeId]
        )
        if (!empRows || empRows.length === 0) {
          sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
          return true
        }
        const empOwner = empRows[0].home_company_id
        if (
          !canMutateCompanyEmployee({
            effectiveRole: companyCtx.effectiveRole,
            employeeHomeCompanyId: empOwner,
            activeCompanyId,
          })
        ) {
          sendJson(res, 403, {
            error: 'Forbidden: tenaga ahli berasal dari perusahaan lain.',
            code: 'TENANT_ACCESS_DENIED',
          })
          return true
        }
      }

      let headerFileName = ''
      if (req.headers?.['x-filename']) {
        const decHeader = safeDecodeUriComponent(String(req.headers['x-filename']))
        if (!decHeader.ok) {
          sendJson(res, 400, { error: 'Header X-Filename mengandung encoding URI tidak valid.' })
          return true
        }
        headerFileName = decHeader.value
      }
      const rawName = parsedUrl.searchParams.get('fileName') || headerFileName
      const safeFileName = sanitizeEmployeeDocFileName(rawName, `Data-${employeeId}.pdf`)
      const key = `${employeeDocsPrefix}${activeCompanyId}/${employeeId}/${safeFileName}`
      if (!isMatchingEmployeeDocKey(key, activeCompanyId, employeeId, employeeDocsPrefix)) {
        sendJson(res, 403, { error: 'Forbidden: key dokumen pegawai tidak valid.', code: 'TENANT_ACCESS_DENIED' })
        return true
      }

      let fileBuffer
      try {
        fileBuffer = await readRawBody(req, EMPLOYEE_DOCS_MAX_BYTES)
      } catch (err) {
        const status = err?.statusCode === 413 || /terlalu besar|limit|413/i.test(String(err?.message || '')) ? 413 : 400
        sendJson(res, status, {
          error: status === 413 ? 'Ukuran berkas PDF melebihi batas 25 MB.' : 'Gagal membaca berkas unggahan.',
        })
        return true
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { error: 'Berkas PDF kosong.' })
        return true
      }
      if (fileBuffer.length > EMPLOYEE_DOCS_MAX_BYTES) {
        sendJson(res, 413, { error: 'Ukuran berkas PDF melebihi batas 25 MB.' })
        return true
      }
      if (!isPdfBuffer(fileBuffer)) {
        sendJson(res, 400, { error: 'Berkas harus berupa PDF yang valid (%PDF).' })
        return true
      }

      await saveDocBuffer(key, fileBuffer)
      await writeAudit(req, {
        actor: identity.username,
        actorRole: companyCtx.effectiveRole,
        action: 'employee_doc_upload',
        targetType: 'employee_doc',
        targetId: employeeId,
        companyId: activeCompanyId,
        outcome: 'allow',
        metadata: { fileName: safeFileName, size: fileBuffer.length },
      })
      sendJson(res, 200, {
        ok: true,
        item: {
          key,
          fileName: safeFileName,
          size: fileBuffer.length,
          updatedAt: new Date().toISOString(),
          url: `/api/employee-docs/${encodeURIComponent(employeeId)}/file?key=${encodeURIComponent(key)}`,
        },
      })
      return true
    }

    // GET / DELETE /api/employee-docs/:employeeId/file?key=...
    const fileMatch = pathname.match(/^\/api\/employee-docs\/([^/]+)\/file$/)
    if (fileMatch) {
      let decodedEmpId = ''
      try {
        decodedEmpId = decodeURIComponent(fileMatch[1])
      } catch {
        sendJson(res, 400, { error: 'Parameter employeeId tidak valid.' })
        return true
      }
      const employeeId = sanitizeEmployeeIdParam(decodedEmpId)
      if (!employeeId) {
        sendJson(res, 400, { error: 'Parameter employeeId tidak valid.' })
        return true
      }

      const key = String(parsedUrl.searchParams.get('key') || '').trim()
      if (!key) {
        sendJson(res, 400, { error: 'Parameter key wajib diisi.' })
        return true
      }
      if (!isMatchingEmployeeDocKey(key, activeCompanyId, employeeId, employeeDocsPrefix)) {
        sendJson(res, 403, {
          error: 'Forbidden: key dokumen tidak cocok dengan perusahaan atau pegawai aktif.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
        const allowed = await canReadEmployeePii({ companyCtx, identity, employeeId, dbPool })
        if (!allowed) {
          await writeAudit(req, {
            actor: identity.username,
            actorRole: companyCtx.effectiveRole,
            action: 'employee_doc_read',
            targetType: 'employee_doc',
            targetId: employeeId,
            companyId: activeCompanyId,
            outcome: 'deny',
            metadata: { method: req.method },
          })
          sendJson(res, 403, {
            ok: false,
            code: 'PII_ACCESS_FORBIDDEN',
            error: 'Forbidden: hanya Admin/DEV pada perusahaan aktif atau pemilik data yang dapat mengakses dokumen identitas pegawai.',
          })
          return true
        }
        const buf = await readDocBuffer(key)
        if (!buf) {
          sendJson(res, 404, { error: 'Dokumen pegawai tidak ditemukan.' })
          return true
        }
        if (!isPdfBuffer(buf)) {
          sendJson(res, 502, { error: 'Berkas tersimpan bukan PDF yang valid (%PDF).' })
          return true
        }
        await writeAudit(req, {
          actor: identity.username,
          actorRole: companyCtx.effectiveRole,
          action: 'employee_doc_read',
          targetType: 'employee_doc',
          targetId: employeeId,
          companyId: activeCompanyId,
          outcome: 'allow',
          metadata: { method: req.method, size: buf.length },
        })
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': buf.length,
          'Cache-Control': 'private, no-store',
        })
        if (req.method === 'HEAD') {
          res.end()
        } else {
          res.end(buf)
        }
        return true
      }

      if (req.method === 'DELETE') {
        if (!hasTenantRoleAccess(companyCtx, ['dev', 'admin'])) {
          sendJson(res, 403, {
            error: 'Forbidden: hanya Admin atau DEV pada perusahaan aktif yang dapat menghapus dokumen pegawai.',
            code: 'TENANT_ACCESS_DENIED',
          })
          return true
        }
        await deleteDocBuffer(key)
        await writeAudit(req, {
          actor: identity.username,
          actorRole: companyCtx.effectiveRole,
          action: 'employee_doc_delete',
          targetType: 'employee_doc',
          targetId: employeeId,
          companyId: activeCompanyId,
          outcome: 'allow',
          metadata: { key },
        })
        sendJson(res, 200, { ok: true, deleted: true, key })
        return true
      }

      sendJson(res, 405, { error: 'Method tidak diizinkan untuk endpoint berkas dokumen pegawai.' })
      return true
    }

    sendJson(res, 404, { error: 'Endpoint dokumen pegawai tidak ditemukan.' })
    return true
  }

  return { handle }
}
