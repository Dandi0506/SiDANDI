// Route Modul: Proyek Perusahaan (/api/projects, /api/projects/bulk-import, /api/projects/:id)
// Phase 2B Step 4: mendukung konfigurasi Field (timezone, site_lat, site_lng, geofence_radius_m, start_date, end_date)
import { canMutateCompanyProject, hasMultiCompanyAdminAccess } from '../security.mjs'
import { formatPgDateYmd, isValidDateYmd } from '../fieldLogic.mjs'
import { parsePaginationParams } from '../apiResponse.mjs'
import { isPdfBuffer } from '../pdfCloudAdapters.mjs'
import { extractProjectFromSpmkWithGemini } from '../dev/aiLab.mjs'

export function sanitizeProjectSpmkMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const cleanStr = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  const out = {}
  const strFields = [
    ['nomorSpmk', 120],
    ['nomorKontrak', 120],
    ['tanggalKontrak', 20],
    ['penggunaJasa', 250],
    ['lokasi', 200],
    ['alamatInstansi', 300],
    ['ppkNama', 150],
    ['ppkNip', 60],
    ['ppkJabatan', 220],
    ['penyediaJasa', 180],
    ['direkturPenyedia', 150],
    ['nilaiKontrak', 100],
    ['sumberDana', 120],
  ]
  for (const [k, max] of strFields) {
    const val = cleanStr(raw[k], max)
    if (val) out[k] = val
  }
  const durasi = Number(raw.durasiHari)
  if (Number.isFinite(durasi) && durasi > 0 && durasi <= 3650) {
    out.durasiHari = Math.round(durasi)
  }
  if (Array.isArray(raw.deliverables)) {
    const list = raw.deliverables
      .map((item) => {
        if (typeof item === 'string') {
          const label = cleanStr(item, 220)
          return label ? { label, done: false } : null
        }
        if (item && typeof item === 'object') {
          const label = cleanStr(item.label, 220)
          return label ? { label, done: Boolean(item.done) } : null
        }
        return null
      })
      .filter(Boolean)
      .slice(0, 25)
    if (list.length > 0) out.deliverables = list
  }
  return out
}

export function isValidIanaTimezone(tz) {
  const clean = String(tz || '').trim()
  if (!clean || clean.length > 40) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: clean })
    return true
  } catch {
    return false
  }
}

export function validateProjectFieldConfig(body, existing = null) {
  const hasTz = body.timezone !== undefined
  const timezone = hasTz ? String(body.timezone ?? '').trim() : existing?.timezone || 'Asia/Jakarta'
  if (!isValidIanaTimezone(timezone)) {
    return { ok: false, error: `Timezone IANA tidak valid: "${timezone}". Contoh: Asia/Jakarta, Asia/Makassar, Asia/Jayapura.` }
  }

  const parseNullableCoord = (raw, label, min, max, fallback) => {
    if (raw === undefined) return { ok: true, value: fallback }
    if (raw === null || raw === '') return { ok: true, value: null }
    const num = Number(raw)
    if (!Number.isFinite(num) || num < min || num > max) {
      return { ok: false, error: `${label} harus berada pada rentang ${min} hingga ${max}.` }
    }
    return { ok: true, value: num }
  }

  const latRes = parseNullableCoord(
    body.siteLat,
    'Latitude (siteLat)',
    -90,
    90,
    existing?.site_lat !== undefined && existing?.site_lat !== null ? Number(existing.site_lat) : null
  )
  if (!latRes.ok) return latRes

  const lngRes = parseNullableCoord(
    body.siteLng,
    'Longitude (siteLng)',
    -180,
    180,
    existing?.site_lng !== undefined && existing?.site_lng !== null ? Number(existing.site_lng) : null
  )
  if (!lngRes.ok) return lngRes

  if ((latRes.value === null) !== (lngRes.value === null)) {
    return { ok: false, error: 'Koordinat siteLat dan siteLng harus diisi berpasangan (atau keduanya dikosongkan).' }
  }

  let geofenceRadiusM =
    existing?.geofence_radius_m !== undefined && existing?.geofence_radius_m !== null
      ? Number(existing.geofence_radius_m)
      : 250
  if (body.geofenceRadiusM !== undefined) {
    const rawRad = body.geofenceRadiusM
    if (rawRad === null || rawRad === '') {
      return { ok: false, error: 'geofenceRadiusM wajib berupa bilangan bulat antara 25 hingga 10000 meter.' }
    }
    const parsedRad = Number(rawRad)
    if (!Number.isInteger(parsedRad) || parsedRad < 25 || parsedRad > 10000) {
      return { ok: false, error: 'geofenceRadiusM harus berupa bilangan bulat antara 25 hingga 10000 meter.' }
    }
    geofenceRadiusM = parsedRad
  }

  const parseNullableDate = (raw, label, fallback) => {
    if (raw === undefined) return { ok: true, value: fallback }
    if (raw === null || raw === '') return { ok: true, value: null }
    const str = String(raw).trim()
    if (!isValidDateYmd(str)) {
      return { ok: false, error: `${label} harus berformat YYYY-MM-DD yang valid.` }
    }
    return { ok: true, value: str }
  }

  const startRes = parseNullableDate(
    body.startDate,
    'Tanggal mulai (startDate)',
    existing ? formatPgDateYmd(existing.start_date) : null
  )
  if (!startRes.ok) return startRes

  const endRes = parseNullableDate(
    body.endDate,
    'Tanggal selesai (endDate)',
    existing ? formatPgDateYmd(existing.end_date) : null
  )
  if (!endRes.ok) return endRes

  if (startRes.value && endRes.value && endRes.value < startRes.value) {
    return { ok: false, error: 'Tanggal selesai (endDate) tidak boleh mendahului tanggal mulai (startDate).' }
  }

  return {
    ok: true,
    config: {
      timezone,
      siteLat: latRes.value,
      siteLng: lngRes.value,
      geofenceRadiusM,
      startDate: startRes.value,
      endDate: endRes.value,
    },
  }
}

export function mapRowToProject(row) {
  return {
    id: row.id,
    kode: row.kode,
    nama: row.nama,
    pic: row.pic,
    periode: row.periode,
    progres: Number(row.progres) || 0,
    status: row.status,
    companyId: row.company_id || 'shared',
    timezone: row.timezone || 'Asia/Jakarta',
    siteLat: row.site_lat !== null && row.site_lat !== undefined ? Number(row.site_lat) : null,
    siteLng: row.site_lng !== null && row.site_lng !== undefined ? Number(row.site_lng) : null,
    geofenceRadiusM:
      row.geofence_radius_m !== null && row.geofence_radius_m !== undefined
        ? Number(row.geofence_radius_m)
        : 250,
    startDate: formatPgDateYmd(row.start_date),
    endDate: formatPgDateYmd(row.end_date),
    spmkMetadata: sanitizeProjectSpmkMetadata(row.spmk_metadata),
  }
}

export function createProjectsRoutes({
  getDbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
}) {
  async function handle(req, res, pathname) {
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
    const activeCompanyId = companyCtx.activeCompanyId
    const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

    if (req.method === 'GET' && pathname === '/api/projects') {
      const searchParams = new URL(req.url || pathname, 'http://localhost').searchParams
      const pagination = parsePaginationParams(searchParams)
      let totalCount = null
      let rows
      if (pagination.enabled) {
        const countRes = await dbPool.query(
          `select count(*)::int as total from projects where company_id = $1 or company_id = 'shared'`,
          [activeCompanyId]
        )
        totalCount = Number(countRes.rows?.[0]?.total || 0)
        const listRes = await dbPool.query(
          `select * from projects
            where company_id = $1 or company_id = 'shared'
            order by id asc
            limit $2 offset $3`,
          [activeCompanyId, pagination.limit, pagination.offset]
        )
        rows = listRes.rows
      } else {
        const listRes = await dbPool.query(
          `select * from projects
            where company_id = $1 or company_id = 'shared'
            order by id asc`,
          [activeCompanyId]
        )
        rows = listRes.rows
      }
      sendJson(res, 200, {
        ok: true,
        activeCompanyId,
        ...(pagination.enabled
          ? { pagination: { page: pagination.page, limit: pagination.limit, total: totalCount } }
          : {}),
        projects: rows.map(mapRowToProject),
      })
      return true
    }

    if (req.method !== 'GET' && !canWrite) {
      sendJson(res, 403, {
        error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengubah data proyek.',
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/projects/extract-spmk') {
      let rawBuf
      try {
        rawBuf = await readRawBody(req, 15 * 1024 * 1024)
      } catch (err) {
        sendJson(res, 413, {
          ok: false,
          fallback: true,
          error: err instanceof Error ? err.message : 'Ukuran berkas PDF melebihi batas 15 MB.',
        })
        return true
      }
      if (!isPdfBuffer(rawBuf)) {
        sendJson(res, 400, {
          ok: false,
          fallback: false,
          error: 'Berkas yang diunggah bukan file PDF yang valid.',
        })
        return true
      }
      const result = await extractProjectFromSpmkWithGemini(rawBuf)
      if (!result.ok) {
        sendJson(res, result.status || 503, {
          ok: false,
          fallback: Boolean(result.fallback),
          model: result.model || '',
          error: result.error || 'Gemini Vision tidak tersedia.',
        })
        return true
      }
      sendJson(res, 200, {
        ok: true,
        engine: 'gemini-vision',
        model: result.model,
        latencyMs: result.latencyMs,
        extracted: result.extracted,
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/projects') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const kode = String(body.kode || `PRJ-${Date.now().toString().slice(-4)}`).trim().slice(0, 50)
      const nama = String(body.nama || '').trim().slice(0, 250)
      if (!nama) {
        sendJson(res, 400, { error: 'Nama proyek wajib diisi.' })
        return true
      }
      const pic = (String(body.pic || '-').trim() || '-').slice(0, 150)
      const periode = (String(body.periode || '-').trim() || '-').slice(0, 120)
      const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
      const rawStatus = String(body.status || 'Berjalan').trim()
      const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'
      const canManageShared = hasMultiCompanyAdminAccess(companyCtx)
      if (body.companyId === 'shared' && !canManageShared) {
        sendJson(res, 403, {
          ok: false,
          code: 'SHARED_PROJECT_FORBIDDEN',
          error: 'Forbidden: hanya administrator multi-perusahaan yang dapat membuat proyek bersama (shared).',
        })
        return true
      }
      const projectCompanyId = body.companyId === 'shared' ? 'shared' : activeCompanyId

      const fieldCfg = validateProjectFieldConfig(body, null)
      if (!fieldCfg.ok) {
        sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: fieldCfg.error })
        return true
      }

      const spmkMetadata = sanitizeProjectSpmkMetadata(body.spmkMetadata)

      try {
        const { rows } = await dbPool.query(
          `insert into projects (
             kode, nama, pic, periode, progres, status, company_id,
             timezone, site_lat, site_lng, geofence_radius_m, start_date, end_date, spmk_metadata
           )
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
           returning *`,
          [
            kode,
            nama,
            pic,
            periode,
            progres,
            status,
            projectCompanyId,
            fieldCfg.config.timezone,
            fieldCfg.config.siteLat,
            fieldCfg.config.siteLng,
            fieldCfg.config.geofenceRadiusM,
            fieldCfg.config.startDate,
            fieldCfg.config.endDate,
            JSON.stringify(spmkMetadata),
          ]
        )
        sendJson(res, 201, { ok: true, project: mapRowToProject(rows[0]) })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: 'Kode proyek sudah digunakan.' })
          return true
        }
        if (err?.code === '22001') {
          sendJson(res, 400, { error: 'Panjang teks melebihi batas kolom database.' })
          return true
        }
        throw err
      }
      return true
    }

    if (req.method === 'POST' && pathname === '/api/projects/bulk-import') {
      const canManageShared = hasMultiCompanyAdminAccess(companyCtx)
      const raw = await readRawBody(req, 2 * 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const items = Array.isArray(body.projects) ? body.projects : []
      const client = await dbPool.connect()
      try {
        await client.query('begin')
        let count = 0
        const conflictWhere = canManageShared
          ? "projects.company_id in ($7, 'shared')"
          : 'projects.company_id = $7'
        for (const item of items) {
          const kode = String(item?.kode || '').trim().slice(0, 50)
          const nama = String(item?.nama || '').trim().slice(0, 250)
          if (!kode || !nama) continue
          const pic = (String(item?.pic || '-').trim() || '-').slice(0, 150)
          const periode = (String(item?.periode || '-').trim() || '-').slice(0, 120)
          const progres = Math.min(100, Math.max(0, Math.round(Number(item?.progres) || 0)))
          const rawStatus = String(item?.status || 'Berjalan').trim()
          const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'

          await client.query(
            `insert into projects (kode, nama, pic, periode, progres, status, company_id)
             values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (kode) do update set
               nama = excluded.nama,
               pic = excluded.pic,
               periode = excluded.periode,
               progres = excluded.progres,
               status = excluded.status,
               updated_at = now()
             where ${conflictWhere}`,
            [kode, nama, pic, periode, progres, status, activeCompanyId]
          )
          count += 1
        }
        await client.query('commit')
        sendJson(res, 200, { ok: true, count })
      } catch (err) {
        await client.query('rollback')
        throw err
      } finally {
        client.release()
      }
      return true
    }

    const idMatch = pathname.match(/^\/api\/projects\/(\d+)$/)
    if (idMatch) {
      const id = Number(idMatch[1])
      const { rows: existingProj } = await dbPool.query(
        'select * from projects where id = $1 limit 1',
        [id]
      )
      if (existingProj.length === 0) {
        sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
        return true
      }
      const currentProj = existingProj[0]

      const projCompany = String(currentProj.company_id || 'shared').toLowerCase()
      const canManageShared = hasMultiCompanyAdminAccess(companyCtx)
      if (
        !canMutateCompanyProject({
          effectiveRole: companyCtx.effectiveRole,
          projectCompanyId: projCompany,
          activeCompanyId,
          canManageShared,
        })
      ) {
        sendJson(res, 403, {
          ok: false,
          code: projCompany === 'shared' ? 'SHARED_PROJECT_FORBIDDEN' : 'TENANT_ACCESS_DENIED',
          error:
            projCompany === 'shared'
              ? 'Forbidden: hanya administrator multi-perusahaan yang dapat mengubah/menghapus proyek bersama (shared).'
              : 'Forbidden: proyek ini milik perusahaan lain dan tidak dapat diubah/dihapus dari perusahaan aktif.',
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 512 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const kode = String(body.kode || '').trim().slice(0, 50)
        const nama = String(body.nama || '').trim().slice(0, 250)
        const pic = (String(body.pic || '-').trim() || '-').slice(0, 150)
        const periode = (String(body.periode || '-').trim() || '-').slice(0, 120)
        const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
        const rawStatus = String(body.status || 'Berjalan').trim()
        const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'

        const fieldCfg = validateProjectFieldConfig(body, currentProj)
        if (!fieldCfg.ok) {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: fieldCfg.error })
          return true
        }

        const spmkMetadata =
          body.spmkMetadata !== undefined
            ? sanitizeProjectSpmkMetadata(body.spmkMetadata)
            : sanitizeProjectSpmkMetadata(currentProj.spmk_metadata)

        try {
          const { rows } = await dbPool.query(
            `update projects
                set kode = coalesce(nullif($1, ''), kode),
                    nama = coalesce(nullif($2, ''), nama),
                    pic = $3,
                    periode = $4,
                    progres = $5,
                    status = $6,
                    timezone = $7,
                    site_lat = $8,
                    site_lng = $9,
                    geofence_radius_m = $10,
                    start_date = $11,
                    end_date = $12,
                    spmk_metadata = $13::jsonb,
                    updated_at = now()
              where id = $14
              returning *`,
            [
              kode,
              nama,
              pic,
              periode,
              progres,
              status,
              fieldCfg.config.timezone,
              fieldCfg.config.siteLat,
              fieldCfg.config.siteLng,
              fieldCfg.config.geofenceRadiusM,
              fieldCfg.config.startDate,
              fieldCfg.config.endDate,
              JSON.stringify(spmkMetadata),
              id,
            ]
          )
          sendJson(res, 200, { ok: true, project: mapRowToProject(rows[0]) })
        } catch (err) {
          if (err?.code === '23505') {
            sendJson(res, 409, { error: 'Kode proyek sudah digunakan.' })
            return true
          }
          if (err?.code === '22001') {
            sendJson(res, 400, { error: 'Panjang teks melebihi batas kolom database.' })
            return true
          }
          throw err
        }
        return true
      }

      if (req.method === 'DELETE') {
        try {
          const { rowCount } = await dbPool.query('delete from projects where id = $1', [id])
          if (rowCount === 0) {
            sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
            return true
          }
          sendJson(res, 200, { ok: true, deleted: true, id })
        } catch (err) {
          if (err?.code === '23503') {
            sendJson(res, 409, {
              ok: false,
              code: 'FOREIGN_KEY_CONFLICT',
              error: 'Proyek tidak dapat dihapus karena masih memiliki penugasan atau data operasional lapangan terkait.',
            })
            return true
          }
          throw err
        }
        return true
      }
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/projects' })
    return true
  }

  return { handle }
}
