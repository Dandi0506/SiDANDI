// Route Modul: Master Jabatan, Master Perusahaan, & User Timesheets (PostgreSQL + Multi-Tenant RLS)

function mapRowToMasterJabatan(row) {
  return {
    id: Number(row.id),
    companyId: row.company_id || 'nkp',
    nama: String(row.nama || '').trim(),
    uraianTugasTemplate: String(row.uraian_tugas_template || ''),
    createdBy: String(row.created_by || ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createMasterDataRoutes({
  getDbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
}) {
  async function ensureTables() {
    const dbPool = getDbPool()
    if (!dbPool) return
    try {
      await dbPool.query(`
        create table if not exists master_jabatan (
          id                    serial primary key,
          company_id            text not null default 'nkp',
          nama                  text not null,
          uraian_tugas_template text not null default '',
          created_by            text not null default 'system',
          created_at            timestamptz not null default now(),
          updated_at            timestamptz not null default now()
        );
        create unique index if not exists master_jabatan_company_nama_uidx
          on master_jabatan (company_id, lower(nama));
        create index if not exists master_jabatan_company_idx
          on master_jabatan (company_id, nama);
        alter table master_jabatan enable row level security;

        create table if not exists master_perusahaan (
          id         serial primary key,
          company_id text not null default 'nkp',
          nama       text not null,
          created_by text not null default 'system',
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
        create unique index if not exists master_perusahaan_company_nama_uidx
          on master_perusahaan (company_id, lower(nama));
        create index if not exists master_perusahaan_company_idx
          on master_perusahaan (company_id, nama);
        alter table master_perusahaan enable row level security;

        create table if not exists user_timesheets (
          id         serial primary key,
          company_id text not null default 'nkp',
          username   text not null,
          week_key   text not null default 'default',
          rows_json  jsonb not null default '[]'::jsonb,
          updated_at timestamptz not null default now()
        );
        create unique index if not exists user_timesheets_scope_uidx
          on user_timesheets (company_id, lower(username), week_key);
        alter table user_timesheets enable row level security;
      `)
    } catch (err) {
      console.warn('[DB] Gagal inisialisasi tabel master_jabatan/perusahaan/timesheet:', err?.message || err)
    }
  }

  async function handleMasterJabatan(req, res, pathname) {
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

    if (req.method === 'GET' && pathname === '/api/master-jabatan') {
      const { rows } = await dbPool.query(
        `select * from master_jabatan
          where company_id = $1 or company_id = 'shared'
          order by lower(nama) asc`,
        [activeCompanyId]
      )
      sendJson(res, 200, { ok: true, activeCompanyId, items: rows.map(mapRowToMasterJabatan) })
      return true
    }

    if (req.method !== 'GET' && !canWrite) {
      sendJson(res, 403, {
        error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengelola Master Jabatan.',
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/master-jabatan') {
      const raw = await readRawBody(req, 256 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const nama = String(body.nama || '').trim()
      const uraianTugasTemplate = String(body.uraianTugasTemplate || '').trim()
      if (!nama || nama.length > 150) {
        sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Nama jabatan wajib diisi (maksimal 150 karakter).' })
        return true
      }
      if (uraianTugasTemplate.length > 5000) {
        sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Uraian tugas maksimal 5.000 karakter.' })
        return true
      }
      try {
        const { rows } = await dbPool.query(
          `insert into master_jabatan (company_id, nama, uraian_tugas_template, created_by)
           values ($1, $2, $3, $4)
           returning *`,
          [activeCompanyId, nama, uraianTugasTemplate, identity.username]
        )
        sendJson(res, 201, { ok: true, item: mapRowToMasterJabatan(rows[0]) })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: `Jabatan "${nama}" sudah terdaftar.` })
        } else {
          throw err
        }
      }
      return true
    }

    const idMatch = pathname.match(/^\/api\/master-jabatan\/(\d+)$/)
    if (idMatch) {
      const id = Number.parseInt(idMatch[1], 10)
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const raw = await readRawBody(req, 256 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const nama = String(body.nama || '').trim()
        const uraianTugasTemplate =
          body.uraianTugasTemplate !== undefined ? String(body.uraianTugasTemplate).trim() : null
        if (!nama || nama.length > 150) {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Nama jabatan wajib diisi (maksimal 150 karakter).' })
          return true
        }
        if (uraianTugasTemplate !== null && uraianTugasTemplate.length > 5000) {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Uraian tugas maksimal 5.000 karakter.' })
          return true
        }
        try {
          const { rows } = await dbPool.query(
            `update master_jabatan
                set nama = $1,
                    uraian_tugas_template = coalesce($2, uraian_tugas_template),
                    updated_at = now()
              where id = $3 and company_id = $4
              returning *`,
            [nama, uraianTugasTemplate, id, activeCompanyId]
          )
          if (rows.length === 0) {
            sendJson(res, 404, { error: 'Data jabatan tidak ditemukan.' })
            return true
          }
          sendJson(res, 200, { ok: true, item: mapRowToMasterJabatan(rows[0]) })
        } catch (err) {
          if (err?.code === '23505') {
            sendJson(res, 409, { error: `Jabatan "${nama}" sudah terdaftar.` })
          } else {
            throw err
          }
        }
        return true
      }

      if (req.method === 'DELETE') {
        const { rowCount } = await dbPool.query(
          'delete from master_jabatan where id = $1 and company_id = $2',
          [id, activeCompanyId]
        )
        if (rowCount === 0) {
          sendJson(res, 404, { error: 'Data jabatan tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, { ok: true, deleted: true, id })
        return true
      }
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/master-jabatan' })
    return true
  }

  async function handleMasterPerusahaan(req, res, pathname) {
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

    if (req.method === 'GET' && pathname === '/api/master-perusahaan') {
      const { rows } = await dbPool.query(
        `select * from master_perusahaan
          where company_id = $1 or company_id = 'shared'
          order by lower(nama) asc`,
        [activeCompanyId]
      )
      sendJson(res, 200, {
        ok: true,
        activeCompanyId,
        items: rows.map((r) => ({
          id: Number(r.id),
          companyId: r.company_id || 'nkp',
          nama: String(r.nama || '').trim(),
        })),
      })
      return true
    }

    if (req.method !== 'GET' && !canWrite) {
      sendJson(res, 403, {
        error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengelola Master Perusahaan.',
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/master-perusahaan') {
      const raw = await readRawBody(req, 128 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const nama = String(body.nama || '').trim()
      if (!nama || nama.length > 150) {
        sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Nama perusahaan wajib diisi (maksimal 150 karakter).' })
        return true
      }
      try {
        const { rows } = await dbPool.query(
          `insert into master_perusahaan (company_id, nama, created_by)
           values ($1, $2, $3)
           returning *`,
          [activeCompanyId, nama, identity.username]
        )
        sendJson(res, 201, {
          ok: true,
          item: { id: Number(rows[0].id), companyId: rows[0].company_id, nama: rows[0].nama },
        })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: `Perusahaan "${nama}" sudah terdaftar.` })
        } else {
          throw err
        }
      }
      return true
    }

    const idMatch = pathname.match(/^\/api\/master-perusahaan\/(\d+)$/)
    if (idMatch) {
      const id = Number.parseInt(idMatch[1], 10)
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const raw = await readRawBody(req, 128 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const nama = String(body.nama || '').trim()
        if (!nama || nama.length > 150) {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Nama perusahaan wajib diisi (maksimal 150 karakter).' })
          return true
        }
        try {
          const { rows } = await dbPool.query(
            `update master_perusahaan
                set nama = $1, updated_at = now()
              where id = $2 and company_id = $3
              returning *`,
            [nama, id, activeCompanyId]
          )
          if (rows.length === 0) {
            sendJson(res, 404, { error: 'Data perusahaan tidak ditemukan.' })
            return true
          }
          sendJson(res, 200, {
            ok: true,
            item: { id: Number(rows[0].id), companyId: rows[0].company_id, nama: rows[0].nama },
          })
        } catch (err) {
          if (err?.code === '23505') {
            sendJson(res, 409, { error: `Perusahaan "${nama}" sudah terdaftar.` })
          } else {
            throw err
          }
        }
        return true
      }

      if (req.method === 'DELETE') {
        const { rowCount } = await dbPool.query(
          'delete from master_perusahaan where id = $1 and company_id = $2',
          [id, activeCompanyId]
        )
        if (rowCount === 0) {
          sendJson(res, 404, { error: 'Data perusahaan tidak ditemukan.' })
          return true
        }
        sendJson(res, 200, { ok: true, deleted: true, id })
        return true
      }
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/master-perusahaan' })
    return true
  }

  async function handleTimesheets(req, res, pathname, parsedUrl) {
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
    const weekKey = String(parsedUrl.searchParams.get('week') || 'default').trim().slice(0, 64) || 'default'

    if (req.method === 'GET' && pathname === '/api/timesheets') {
      const { rows } = await dbPool.query(
        `select rows_json, updated_at from user_timesheets
          where company_id = $1 and lower(username) = lower($2) and week_key = $3
          limit 1`,
        [activeCompanyId, identity.username, weekKey]
      )
      sendJson(res, 200, {
        ok: true,
        activeCompanyId,
        weekKey,
        rows: Array.isArray(rows[0]?.rows_json) ? rows[0].rows_json : [],
        updatedAt: rows[0]?.updated_at || null,
      })
      return true
    }

    if (req.method === 'PUT' && pathname === '/api/timesheets') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const targetWeek = String(body.weekKey || weekKey || 'default').trim().slice(0, 64) || 'default'
      const items = Array.isArray(body.rows) ? body.rows.slice(0, 100) : []
      await dbPool.query(
        `insert into user_timesheets (company_id, username, week_key, rows_json, updated_at)
         values ($1, $2, $3, $4::jsonb, now())
         on conflict (company_id, lower(username), week_key)
         do update set rows_json = excluded.rows_json, updated_at = now()`,
        [activeCompanyId, identity.username, targetWeek, JSON.stringify(items)]
      )
      sendJson(res, 200, { ok: true, activeCompanyId, weekKey: targetWeek, count: items.length })
      return true
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/timesheets' })
    return true
  }

  return {
    ensureTables,
    handleMasterJabatan,
    handleMasterPerusahaan,
    handleTimesheets,
  }
}
