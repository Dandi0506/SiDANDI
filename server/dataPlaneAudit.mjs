// Gate AUD-4A [SEC-M1]: Request correlationId & persistent append-only Data-Plane Audit Trail.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

const SAFE_CORRELATION_RE = /^[a-zA-Z0-9._-]{8,64}$/
const SAFE_COMPANY_SLUG_RE = /^[a-z0-9_-]{1,64}$/
const VALID_OUTCOMES = new Set(['success', 'failure', 'denied'])
const SENSITIVE_META_KEYS = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'totpsecret',
  'totpcode',
  'secret',
  'token',
  'refreshtoken',
  'devicetoken',
  'hash',
  'salt',
  'nik',
  'npwp',
  'email',
  'phone',
  'address',
  'contentbase64',
])

export function resolveRequestCorrelationId(req) {
  if (req && typeof req.correlationId === 'string' && SAFE_CORRELATION_RE.test(req.correlationId)) {
    return req.correlationId
  }
  const incoming = String(
    req?.headers?.['x-correlation-id'] || req?.headers?.['x-request-id'] || ''
  ).trim()
  if (SAFE_CORRELATION_RE.test(incoming)) {
    return incoming
  }
  return crypto.randomUUID()
}

export function sanitizeDataPlaneAuditMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return {}
  }
  const out = {}
  let count = 0
  for (const [rawKey, rawVal] of Object.entries(meta)) {
    if (count >= 16) break
    const key = String(rawKey || '').trim().slice(0, 64)
    if (!key) continue
    if (SENSITIVE_META_KEYS.has(key.toLowerCase())) continue
    if (rawVal === undefined) continue
    if (rawVal === null || typeof rawVal === 'boolean' || typeof rawVal === 'number') {
      out[key] = rawVal
      count += 1
    } else if (typeof rawVal === 'string') {
      out[key] = rawVal.slice(0, 160)
      count += 1
    } else if (Array.isArray(rawVal)) {
      out[key] = rawVal
        .slice(0, 12)
        .filter((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
        .map((v) => (typeof v === 'string' ? v.slice(0, 80) : v))
      count += 1
    }
  }
  return out
}

function defaultHashIp(rawIp) {
  const clean = String(rawIp || '').trim()
  if (!clean) return ''
  return crypto.createHash('sha256').update(clean, 'utf8').digest('hex').slice(0, 16)
}

export function createDataPlaneAuditStore({
  getDbPool = () => null,
  dataDir = '',
  getClientIp = () => '',
  hashIp = defaultHashIp,
} = {}) {
  const auditFile = dataDir ? path.join(dataDir, 'data-plane-audit.jsonl') : ''

  async function ensureTable() {
    const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
    if (!dbPool) return
    await dbPool.query(`
      create table if not exists data_plane_audit_logs (
        id             bigint generated always as identity primary key,
        created_at     timestamptz not null default now(),
        correlation_id text not null,
        actor          text not null,
        actor_role     text not null default '',
        action         text not null,
        target         text not null default '',
        company_id     text not null default '',
        outcome        text not null default 'success' check (outcome in ('success', 'failure', 'denied')),
        meta_json      jsonb not null default '{}'::jsonb,
        ip_hash        text not null default ''
      );
      create index if not exists dp_audit_logs_created_idx on data_plane_audit_logs (created_at desc);
      create index if not exists dp_audit_logs_corr_idx on data_plane_audit_logs (correlation_id);
      create index if not exists dp_audit_logs_actor_idx on data_plane_audit_logs (actor, created_at desc);
      create index if not exists dp_audit_logs_company_idx on data_plane_audit_logs (company_id, created_at desc);
      alter table data_plane_audit_logs enable row level security;
      create or replace function prevent_data_plane_audit_logs_mutation()
      returns trigger
      language plpgsql
      as $$
      begin
        raise exception 'data_plane_audit_logs bersifat append-only dan tidak dapat diubah atau dihapus';
      end;
      $$;
      drop trigger if exists trg_dp_audit_no_update on data_plane_audit_logs;
      create trigger trg_dp_audit_no_update
        before update on data_plane_audit_logs
        for each row execute function prevent_data_plane_audit_logs_mutation();
      drop trigger if exists trg_dp_audit_no_delete on data_plane_audit_logs;
      create trigger trg_dp_audit_no_delete
        before delete on data_plane_audit_logs
        for each row execute function prevent_data_plane_audit_logs_mutation();
    `)
  }

  async function record(req, entry = {}) {
    const correlationId = resolveRequestCorrelationId(req)
    const rawIp = typeof getClientIp === 'function' ? getClientIp(req) : ''
    const ipHash = typeof hashIp === 'function' ? String(hashIp(rawIp) || '').slice(0, 32) : defaultHashIp(rawIp)
    const rawCid = String(entry?.companyId || '').trim().toLowerCase()
    const cleanCompanyId = SAFE_COMPANY_SLUG_RE.test(rawCid) ? rawCid : ''
    const rawOutcome = String(entry?.outcome || 'success').trim().toLowerCase()
    const cleanOutcome = VALID_OUTCOMES.has(rawOutcome) ? rawOutcome : 'success'
    const cleanMeta = sanitizeDataPlaneAuditMeta(entry?.meta)
    const normalizedEntry = {
      createdAt: new Date().toISOString(),
      correlationId,
      actor: String(entry?.actor || 'anonymous').trim().toLowerCase().slice(0, 80) || 'anonymous',
      actorRole: String(entry?.actorRole || '').trim().toLowerCase().slice(0, 32),
      action: String(entry?.action || 'unknown').trim().slice(0, 120) || 'unknown',
      target: String(entry?.target || '').trim().slice(0, 160),
      companyId: cleanCompanyId,
      outcome: cleanOutcome,
      meta: cleanMeta,
      ipHash,
    }

    const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
    try {
      if (dbPool) {
        await dbPool.query(
          `insert into data_plane_audit_logs
             (correlation_id, actor, actor_role, action, target, company_id, outcome, meta_json, ip_hash)
           values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            normalizedEntry.correlationId,
            normalizedEntry.actor,
            normalizedEntry.actorRole,
            normalizedEntry.action,
            normalizedEntry.target,
            normalizedEntry.companyId,
            normalizedEntry.outcome,
            JSON.stringify(normalizedEntry.meta),
            normalizedEntry.ipHash,
          ]
        )
        return { ok: true, correlationId, entry: normalizedEntry }
      }

      if (auditFile) {
        await fsp.mkdir(path.dirname(auditFile), { recursive: true })
        await fsp.appendFile(auditFile, `${JSON.stringify(normalizedEntry)}\n`, 'utf8')
      }
      return { ok: true, correlationId, entry: normalizedEntry }
    } catch (err) {
      console.warn('[DataPlaneAudit] Gagal mencatat audit:', err?.message || err)
      return { ok: false, correlationId, entry: normalizedEntry }
    }
  }

  async function list({ companyId = '', actor = '', correlationId = '', limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(Number(limit) || 100)))
    const cleanCid = String(companyId || '').trim().toLowerCase()
    const cleanActor = String(actor || '').trim().toLowerCase()
    const cleanCorr = String(correlationId || '').trim()

    const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
    if (dbPool) {
      const clauses = []
      const params = []
      if (cleanCid) {
        params.push(cleanCid)
        clauses.push(`company_id = $${params.length}`)
      }
      if (cleanActor) {
        params.push(cleanActor)
        clauses.push(`actor = $${params.length}`)
      }
      if (cleanCorr) {
        params.push(cleanCorr)
        clauses.push(`correlation_id = $${params.length}`)
      }
      params.push(safeLimit)
      const whereSql = clauses.length > 0 ? `where ${clauses.join(' and ')}` : ''
      const { rows } = await dbPool.query(
        `select created_at, correlation_id, actor, actor_role, action, target, company_id, outcome, meta_json, ip_hash
           from data_plane_audit_logs
           ${whereSql}
          order by created_at desc, id desc
          limit $${params.length}`,
        params
      )
      return rows.map((r) => ({
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
        correlationId: r.correlation_id,
        actor: r.actor,
        actorRole: r.actor_role,
        action: r.action,
        target: r.target,
        companyId: r.company_id,
        outcome: r.outcome,
        meta: r.meta_json || {},
        ipHash: r.ip_hash || '',
      }))
    }

    if (!auditFile) return []
    try {
      const raw = await fsp.readFile(auditFile, 'utf8')
      const items = raw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((it) => {
          if (cleanCid && String(it.companyId || '').toLowerCase() !== cleanCid) return false
          if (cleanActor && String(it.actor || '').toLowerCase() !== cleanActor) return false
          if (cleanCorr && String(it.correlationId || '') !== cleanCorr) return false
          return true
        })
      return items.reverse().slice(0, safeLimit)
    } catch {
      return []
    }
  }

  return {
    ensureTable,
    record,
    list,
  }
}
