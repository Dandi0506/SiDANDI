// Penyimpanan data aplikasi (pengganti localStorage) + daftar/hapus log aktivitas.
// Modul terpisah: preview-server.mjs hanya perlu 3 baris kait (lihat tools/apply-storage-migration.mjs).
//
//   Bersama (kv_shared): satu salinan untuk semua user + nomor versi untuk deteksi bentrok.
//   Pribadi (kv_user)  : terpisah per user.
// Dengan DATABASE_URL -> PostgreSQL. Tanpa itu -> file data/kv.json.
import fs from 'node:fs'
import path from 'node:path'

const fsp = fs.promises

const MAX_VALUE_CHARS = 5 * 1024 * 1024

// Daftar putih kunci. Kunci lain ditolak, sehingga API ini tidak bisa dipakai sebagai tempat simpan bebas.
const SHARED_KEYS = new Set(['sidandi_ref_jabatan_list_v1', 'sidandi_ref_perusahaan_list_v1'])
const USER_PREFIXES = [
  'sidandi_cv_values_v1',
  'sidandi_cv_generated_docs_v1',
  'sidandi_referensi_values_v1',
  'sidandi_pq_values_v1',
  'sidandi_invoice_values_v1',
  'sidandi_dokumen_custom_values',
  'sidandi_dokumen_scoped_drafts_v2',
  'sidandi_dokumen_skk_summary_v2',
  'sidandi_dokumen_snapshots_v1',
  'sidandi_ai_threads_v1',
  'sidandi_timesheet_v1',
]

/** 'shared' | 'user' | null (kunci tidak dikenal = ditolak). */
export function classifyKey(key) {
  if (typeof key !== 'string' || key.length > 200 || !/^sidandi_[A-Za-z0-9_:.-]+$/.test(key)) return null
  if (SHARED_KEYS.has(key)) return 'shared'
  return USER_PREFIXES.some((p) => key === p || key.startsWith(p + ':')) ? 'user' : null
}

const isoOrEmpty = (v) => (v instanceof Date ? v.toISOString() : String(v || ''))

export function createStoreRoutes(ctx) {
  const {
    getPool,
    requireIdentity,
    requireRole,
    sendJson,
    readRawBody,
    withFileLock,
    writeJsonAtomic,
    ensureDataDir,
    dataDir,
    activityLogsFile,
    appendServerActivityLog,
  } = ctx
  const kvFile = path.join(dataDir, 'kv.json')

  async function fileRead() {
    try {
      const parsed = JSON.parse(await fsp.readFile(kvFile, 'utf8'))
      return { shared: parsed.shared || {}, user: parsed.user || {} }
    } catch {
      return { shared: {}, user: {} }
    }
  }

  async function loadAll(username) {
    const pool = getPool()
    const toMap = (rows) => Object.fromEntries(rows.map((r) => [r.key, { value: r.value, version: Number(r.version) }]))
    if (pool) {
      const [shared, user] = await Promise.all([
        pool.query('select key, value, version from kv_shared'),
        pool.query('select key, value, version from kv_user where username = $1', [username]),
      ])
      return { shared: toMap(shared.rows), user: toMap(user.rows) }
    }
    const kv = await fileRead()
    return { shared: kv.shared, user: kv.user[username] || {} }
  }

  /** value === null berarti hapus. Data bersama: baseVersion harus cocok, jika tidak -> bentrok. */
  async function put(scope, username, key, value, baseVersion) {
    const pool = getPool()
    if (pool) {
      if (scope === 'shared') {
        if (value === null) {
          await pool.query('delete from kv_shared where key = $1', [key])
          return { ok: true, version: 0 }
        }
        const r = await pool.query(
          `insert into kv_shared (key, value, version, updated_by)
           values ($1, $2, 1, $3)
           on conflict (key) do update
             set value = excluded.value, version = kv_shared.version + 1,
                 updated_at = now(), updated_by = excluded.updated_by
             where kv_shared.version = $4
           returning version`,
          [key, value, username, baseVersion]
        )
        if (r.rowCount > 0) return { ok: true, version: Number(r.rows[0].version) }
        const cur = await pool.query('select value, version from kv_shared where key = $1', [key])
        const row = cur.rows[0]
        return { ok: false, conflict: true, current: row ? { value: row.value, version: Number(row.version) } : null }
      }
      if (value === null) {
        await pool.query('delete from kv_user where username = $1 and key = $2', [username, key])
        return { ok: true, version: 0 }
      }
      const r = await pool.query(
        `insert into kv_user (username, key, value, version)
         values ($1, $2, $3, 1)
         on conflict (username, key) do update
           set value = excluded.value, version = kv_user.version + 1, updated_at = now()
         returning version`,
        [username, key, value]
      )
      return { ok: true, version: Number(r.rows[0].version) }
    }

    return withFileLock(kvFile, async () => {
      await ensureDataDir()
      const kv = await fileRead()
      if (scope === 'shared') {
        const cur = kv.shared[key]
        if (value === null) {
          delete kv.shared[key]
        } else {
          if ((cur ? cur.version : 0) !== baseVersion) return { ok: false, conflict: true, current: cur || null }
          kv.shared[key] = { value, version: (cur ? cur.version : 0) + 1 }
        }
        await writeJsonAtomic(kvFile, kv)
        return { ok: true, version: kv.shared[key]?.version || 0 }
      }
      kv.user[username] = kv.user[username] || {}
      if (value === null) {
        delete kv.user[username][key]
      } else {
        const cur = kv.user[username][key]
        kv.user[username][key] = { value, version: (cur ? cur.version : 0) + 1 }
      }
      await writeJsonAtomic(kvFile, kv)
      return { ok: true, version: kv.user[username][key]?.version || 0 }
    })
  }

  async function listLogs(identity, limit) {
    const canSeeAll = identity.role === 'dev' || identity.role === 'admin'
    const pool = getPool()
    if (pool) {
      const { rows } = canSeeAll
        ? await pool.query(
            `select id, client_id, created_at, actor, role, category, action, detail
               from activity_logs order by created_at desc, id desc limit $1`,
            [limit]
          )
        : await pool.query(
            `select id, client_id, created_at, actor, role, category, action, detail
               from activity_logs where actor = $2 order by created_at desc, id desc limit $1`,
            [limit, identity.username]
          )
      return rows.map((r) => ({
        id: r.client_id || `LOG-DB-${r.id}`,
        timestamp: isoOrEmpty(r.created_at),
        actor: r.actor,
        role: r.role,
        category: r.category,
        action: r.action,
        detail: r.detail,
      }))
    }
    let list = []
    try {
      const parsed = JSON.parse(await fsp.readFile(activityLogsFile, 'utf8'))
      if (Array.isArray(parsed)) list = parsed
    } catch {
      list = []
    }
    return (canSeeAll ? list : list.filter((l) => l.actor === identity.username)).slice(0, limit)
  }

  async function clearLogs() {
    const pool = getPool()
    if (pool) {
      await pool.query('delete from activity_logs')
      return
    }
    await withFileLock(activityLogsFile, async () => {
      await ensureDataDir()
      await writeJsonAtomic(activityLogsFile, [])
    })
  }

  /** Mengembalikan true bila permintaan sudah ditangani. */
  async function handle(req, res, pathname, parsedUrl) {
    if (req.method === 'GET' && pathname === '/api/store') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      const data = await loadAll(identity.username)
      sendJson(res, 200, { ok: true, shared: data.shared, user: data.user })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/store/item') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      const raw = await readRawBody(req, 6 * 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const scope = classifyKey(body.key)
      if (!scope) {
        sendJson(res, 400, { error: 'Kunci penyimpanan tidak dikenal.' })
        return true
      }
      const isDelete = body.value === null
      if (!isDelete && typeof body.value !== 'string') {
        sendJson(res, 400, { error: 'Nilai harus berupa teks atau null.' })
        return true
      }
      if (!isDelete && body.value.length > MAX_VALUE_CHARS) {
        sendJson(res, 413, { error: 'Data terlalu besar untuk disimpan (maks 5 MB per item).' })
        return true
      }
      const baseVersion = Number.isInteger(body.baseVersion) && body.baseVersion >= 0 ? body.baseVersion : null
      if (scope === 'shared' && !isDelete && baseVersion === null) {
        sendJson(res, 400, { error: 'baseVersion wajib untuk data bersama.' })
        return true
      }
      const result = await put(scope, identity.username, body.key, isDelete ? null : body.value, baseVersion)
      if (!result.ok) {
        sendJson(res, 409, { error: 'Data sudah diubah oleh pengguna lain.', conflict: true, current: result.current })
        return true
      }
      sendJson(res, 200, { ok: true, version: result.version })
      return true
    }

    // Belum dipakai klien; disiapkan untuk halaman Log agar membaca dari server.
    if (req.method === 'GET' && pathname === '/api/activity-logs') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      const limit = Math.min(1000, Math.max(1, Number(parsedUrl.searchParams.get('limit')) || 300))
      sendJson(res, 200, { ok: true, logs: await listLogs(identity, limit) })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/activity-logs/clear') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      // Fase 0 Security Hardening: penghapusan massal log aktivitas dinonaktifkan
      // hingga kebijakan retensi & otorisasi resmi disetujui.
      await appendServerActivityLog({
        id: `LOG-CLEAR-BLOCKED-${Date.now()}`,
        actor: identity.username,
        role: identity.role,
        category: 'sistem',
        action: 'Percobaan Hapus Log Ditolak',
        detail: 'Penghapusan massal log aktivitas dinonaktifkan demi integritas audit trail.',
      }).catch(() => {})
      sendJson(res, 403, {
        error:
          'Penghapusan massal log aktivitas dinonaktifkan demi integritas audit trail. Gunakan kebijakan retensi resmi.',
      })
      return true
    }

    return false
  }

  return { handle }
}
