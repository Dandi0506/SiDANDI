// Route Modul: Proyek Perusahaan (/api/projects, /api/projects/bulk-import, /api/projects/:id)
import { canMutateCompanyProject } from '../security.mjs'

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
    const activeCompanyId = companyCtx.activeCompanyId
    const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

    if (req.method === 'GET' && pathname === '/api/projects') {
      const { rows } = await dbPool.query(
        `select * from projects
          where company_id = $1 or company_id = 'shared'
          order by id asc`,
        [activeCompanyId]
      )
      sendJson(res, 200, { ok: true, activeCompanyId, projects: rows.map(mapRowToProject) })
      return true
    }

    if (req.method !== 'GET' && !canWrite) {
      sendJson(res, 403, {
        error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengubah data proyek.',
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/projects') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const kode = String(body.kode || `PRJ-${Date.now().toString().slice(-4)}`).trim()
      const nama = String(body.nama || '').trim()
      if (!nama) {
        sendJson(res, 400, { error: 'Nama proyek wajib diisi.' })
        return true
      }
      const pic = String(body.pic || '-').trim() || '-'
      const periode = String(body.periode || '-').trim() || '-'
      const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
      const rawStatus = String(body.status || 'Berjalan').trim()
      const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'
      const projectCompanyId = body.companyId === 'shared' ? 'shared' : activeCompanyId

      try {
        const { rows } = await dbPool.query(
          `insert into projects (kode, nama, pic, periode, progres, status, company_id)
           values ($1, $2, $3, $4, $5, $6, $7)
           returning *`,
          [kode, nama, pic, periode, progres, status, projectCompanyId]
        )
        sendJson(res, 201, { ok: true, project: mapRowToProject(rows[0]) })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: 'Kode proyek sudah digunakan.' })
          return true
        }
        throw err
      }
      return true
    }

    if (req.method === 'POST' && pathname === '/api/projects/bulk-import') {
      const raw = await readRawBody(req, 2 * 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const items = Array.isArray(body.projects) ? body.projects : []
      const client = await dbPool.connect()
      try {
        await client.query('begin')
        let count = 0
        for (const item of items) {
          const kode = String(item?.kode || '').trim()
          const nama = String(item?.nama || '').trim()
          if (!kode || !nama) continue
          const pic = String(item?.pic || '-').trim() || '-'
          const periode = String(item?.periode || '-').trim() || '-'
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
             where projects.company_id in ($7, 'shared')`,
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
      if (identity.role !== 'dev') {
        const { rows: existingProj } = await dbPool.query(
          'select id, company_id from projects where id = $1 limit 1',
          [id]
        )
        if (existingProj.length === 0) {
          sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
          return true
        }
        const projCompany = String(existingProj[0].company_id || 'shared').toLowerCase()
        if (
          !canMutateCompanyProject({
            globalRole: identity.role,
            effectiveRole: companyCtx.effectiveRole,
            projectCompanyId: projCompany,
            activeCompanyId,
          })
        ) {
          sendJson(res, 403, {
            error: 'Forbidden: proyek ini milik perusahaan lain dan tidak dapat diubah/dihapus dari perusahaan aktif.',
          })
          return true
        }
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 512 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const kode = String(body.kode || '').trim()
        const nama = String(body.nama || '').trim()
        const pic = String(body.pic || '-').trim() || '-'
        const periode = String(body.periode || '-').trim() || '-'
        const progres = Math.min(100, Math.max(0, Math.round(Number(body.progres) || 0)))
        const rawStatus = String(body.status || 'Berjalan').trim()
        const status = ['Berjalan', 'Selesai', 'Tertunda'].includes(rawStatus) ? rawStatus : 'Berjalan'

        const { rows } = await dbPool.query(
          `update projects
              set kode = coalesce(nullif($1, ''), kode),
                  nama = coalesce(nullif($2, ''), nama),
                  pic = $3,
                  periode = $4,
                  progres = $5,
                  status = $6,
                  updated_at = now()
            where id = $7
            returning *`,
          [kode, nama, pic, periode, progres, status, id]
        )
        if (rows.length === 0) {
          sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, { ok: true, project: mapRowToProject(rows[0]) })
        return true
      }

      if (req.method === 'DELETE') {
        const { rowCount } = await dbPool.query('delete from projects where id = $1', [id])
        if (rowCount === 0) {
          sendJson(res, 404, { error: 'Data proyek tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, { ok: true, deleted: true, id })
        return true
      }
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/projects' })
    return true
  }

  return { handle }
}
