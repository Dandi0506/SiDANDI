// Guard keamanan, batas telemetry eksplisit, sanitasi, & append-only audit log untuk Developer Console.
import crypto from 'node:crypto'

export const DEV_TELEMETRY_LIMITS = Object.freeze({
  pingTimeoutMs: 2500,
  healthCacheTtlMs: 3000,
  maxDeploymentsLimit: 50,
  defaultDeploymentsLimit: 20,
  maxAuditLimit: 100,
  defaultAuditLimit: 30,
  inMemoryAuditCap: 200,
  inMemoryDeploymentsCap: 50,
  maxReasonChars: 500,
  maxMetaBytes: 4096,
  auditMetaAllowlist: Object.freeze([
    'module',
    'endpoint',
    'checkCount',
    'passCount',
    'warnCount',
    'failCount',
    'skipCount',
    'status',
    'durationMs',
    'limit',
  ]),
})

const FORBIDDEN_KEY_RE = /(secret|token|password|passwd|key|cookie|auth|credential|totp|content|body|payload)/i

export function clampLimit(rawValue, defaultLimit, maxLimit) {
  const n = Number(rawValue)
  if (!Number.isFinite(n) || n < 1) return defaultLimit
  return Math.min(maxLimit, Math.floor(n))
}

export function hashClientIp(rawIp) {
  const clean = String(rawIp || '').trim()
  if (!clean) return ''
  return crypto.createHash('sha256').update(`sidandi-dev-ip:${clean}`).digest('hex').slice(0, 16)
}

export function sanitizeErrorSummary(err) {
  const raw = String(err?.message || err || 'kesalahan tidak diketahui')
  return raw
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://***')
    .replace(/https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, 'https://***@')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .slice(0, 180)
}

export function sanitizeAuditMeta(rawMeta) {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) return {}
  const allow = new Set(DEV_TELEMETRY_LIMITS.auditMetaAllowlist)
  const out = {}
  for (const [k, v] of Object.entries(rawMeta)) {
    if (!allow.has(k) || FORBIDDEN_KEY_RE.test(k)) continue
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v
    } else if (typeof v === 'boolean') {
      out[k] = v
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 200)
    }
  }
  const encoded = JSON.stringify(out)
  if (encoded.length > DEV_TELEMETRY_LIMITS.maxMetaBytes) {
    return { truncated: true }
  }
  return out
}

export async function withTimeout(
  promiseOrFn,
  timeoutMs = DEV_TELEMETRY_LIMITS.pingTimeoutMs,
  label = 'timeout',
  options = {}
) {
  const controller = options?.controller instanceof AbortController ? options.controller : new AbortController()
  let timer
  let detachExternalAbort = null

  if (options?.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason)
    } else if (typeof options.signal.addEventListener === 'function') {
      const onExternalAbort = () => controller.abort(options.signal.reason)
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
      detachExternalAbort = () => options.signal.removeEventListener?.('abort', onExternalAbort)
    }
  }

  const targetPromise =
    typeof promiseOrFn === 'function'
      ? Promise.resolve().then(() => promiseOrFn(controller.signal))
      : Promise.resolve(promiseOrFn)

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} melebihi batas waktu ${timeoutMs}ms`)
      err.code = 'DEV_TIMEOUT'
      if (!controller.signal.aborted) {
        controller.abort(err)
      }
      reject(err)
    }, timeoutMs)
    timer.unref?.()
  })

  try {
    return await Promise.race([targetPromise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
    detachExternalAbort?.()
  }
}

/**
 * Guard ketat khusus Control Plane (/api/dev/*):
 * - Unauthenticated -> 401
 * - Non-DEV (admin, user, termasuk user dengan JIT elevated admin) -> 403
 * - Hanya globalRole === 'dev' yang diizinkan.
 */
export async function requireDevControlPlane(req, res, ctx) {
  const identity = await ctx.requireIdentity(req, res)
  if (!identity) return null
  if (String(identity.role || '').toLowerCase() !== 'dev') {
    ctx.sendJson(res, 403, {
      error: 'Forbidden: Developer Console hanya dapat diakses oleh role DEV.',
    })
    return null
  }
  return identity
}

export async function ensureDevConsoleTables(pool) {
  if (!pool) return
  await pool.query(`
    create table if not exists dev_audit_logs (
      id         bigint generated always as identity primary key,
      created_at timestamptz not null default now(),
      actor      text not null,
      action     text not null,
      target     text not null default '',
      reason     text not null default '',
      risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high', 'critical')),
      meta_json  jsonb not null default '{}'::jsonb,
      ip_hash    text not null default ''
    );
    create index if not exists dev_audit_logs_created_idx on dev_audit_logs (created_at desc);
    create index if not exists dev_audit_logs_actor_idx   on dev_audit_logs (actor, created_at desc);

    create or replace function prevent_dev_audit_logs_mutation()
    returns trigger
    language plpgsql
    as $$
    begin
      raise exception 'dev_audit_logs bersifat append-only dan tidak dapat diubah atau dihapus';
    end;
    $$;

    drop trigger if exists trg_dev_audit_logs_no_update on dev_audit_logs;
    create trigger trg_dev_audit_logs_no_update
      before update on dev_audit_logs
      for each row execute function prevent_dev_audit_logs_mutation();

    drop trigger if exists trg_dev_audit_logs_no_delete on dev_audit_logs;
    create trigger trg_dev_audit_logs_no_delete
      before delete on dev_audit_logs
      for each row execute function prevent_dev_audit_logs_mutation();

    create table if not exists dev_deployments (
      id           text primary key,
      started_at   timestamptz not null default now(),
      app_version  text not null default '0.0.0',
      node_version text not null default '',
      git_commit   text not null default '',
      environment  text not null default 'development',
      status       text not null default 'ready' check (status in ('starting', 'ready', 'degraded', 'failed'))
    );
    create index if not exists dev_deployments_started_idx on dev_deployments (started_at desc);

    create table if not exists dev_feature_flags (
      key         text primary key,
      enabled     boolean not null default false,
      description text not null default '',
      scope       text not null default 'global',
      updated_at  timestamptz not null default now(),
      updated_by  text not null default 'system'
    );

    create table if not exists dev_ai_traces (
      id                bigint generated always as identity primary key,
      created_at        timestamptz not null default now(),
      mode              text not null default 'general',
      model             text not null default '',
      prompt_tokens     integer not null default 0,
      completion_tokens integer not null default 0,
      latency_ms        integer not null default 0,
      has_action        boolean not null default false,
      status            text not null default 'ok'
    );
    create index if not exists dev_ai_traces_created_idx on dev_ai_traces (created_at desc);

    alter table dev_audit_logs    enable row level security;
    alter table dev_deployments   enable row level security;
    alter table dev_feature_flags enable row level security;
    alter table dev_ai_traces     enable row level security;
  `)
}

export function createDevAuditStore(ctx) {
  const memoryAudit = []

  async function record(req, entry) {
    const allowedRisk = new Set(['low', 'medium', 'high', 'critical'])
    const riskLevel = allowedRisk.has(entry?.riskLevel) ? entry.riskLevel : 'low'
    const cleanEntry = {
      createdAt: new Date().toISOString(),
      actor: String(entry?.actor || 'system').slice(0, 64),
      action: String(entry?.action || 'dev.unknown').slice(0, 120),
      target: String(entry?.target || '').slice(0, 120),
      reason: String(entry?.reason || '').slice(0, DEV_TELEMETRY_LIMITS.maxReasonChars),
      riskLevel,
      meta: sanitizeAuditMeta(entry?.meta),
      ipHash: req ? hashClientIp(ctx.getClientIp(req)) : '',
    }

    const pool = ctx.getDbPool()
    if (pool) {
      try {
        await withTimeout(
          pool.query(
            `insert into dev_audit_logs (actor, action, target, reason, risk_level, meta_json, ip_hash)
             values ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
            [
              cleanEntry.actor,
              cleanEntry.action,
              cleanEntry.target,
              cleanEntry.reason,
              cleanEntry.riskLevel,
              JSON.stringify(cleanEntry.meta),
              cleanEntry.ipHash,
            ]
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'insert dev_audit_logs'
        )
        return
      } catch {
        // Fail-safe: simpan di memory ring agar tidak menjatuhkan request
      }
    }

    memoryAudit.unshift({
      id: `MEM-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...cleanEntry,
    })
    if (memoryAudit.length > DEV_TELEMETRY_LIMITS.inMemoryAuditCap) {
      memoryAudit.length = DEV_TELEMETRY_LIMITS.inMemoryAuditCap
    }
  }

  async function list(rawLimit) {
    const limit = clampLimit(
      rawLimit,
      DEV_TELEMETRY_LIMITS.defaultAuditLimit,
      DEV_TELEMETRY_LIMITS.maxAuditLimit
    )
    const pool = ctx.getDbPool()
    if (pool) {
      try {
        const { rows } = await withTimeout(
          pool.query(
            `select id, created_at, actor, action, target, reason, risk_level, meta_json, ip_hash
               from dev_audit_logs
              order by created_at desc, id desc
              limit $1`,
            [limit]
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'list dev_audit_logs'
        )
        return {
          source: 'postgres',
          limit,
          items: rows.map((r) => ({
            id: String(r.id),
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
            actor: r.actor,
            action: r.action,
            target: r.target,
            reason: r.reason,
            riskLevel: r.risk_level,
            meta: r.meta_json || {},
            ipHash: r.ip_hash || '',
          })),
        }
      } catch (err) {
        return {
          source: 'degraded',
          limit,
          error: sanitizeErrorSummary(err),
          items: memoryAudit.slice(0, limit),
        }
      }
    }
    return {
      source: 'memory',
      limit,
      items: memoryAudit.slice(0, limit),
    }
  }

  return { record, list }
}
