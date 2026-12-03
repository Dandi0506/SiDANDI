// Modul 6 (Fase 3): Development Tools (Feature Flags, Migration Monitor, Dependencies, Scheduler, Release Notes).
import fsp from 'node:fs/promises'
import path from 'node:path'
import { sanitizeErrorSummary, withTimeout } from './guards.mjs'

const FLAG_KEY_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/
export const FEATURE_FLAG_CONFIRM_PHRASE = 'TOGGLE_FEATURE_FLAG'

export function createDevToolsModule(ctx, audit, telemetry) {
  const memoryFlags = new Map()

  async function listMigrations() {
    const dbDir = path.join(ctx.rootDir, 'db')
    let diskFiles = []
    try {
      const entries = await fsp.readdir(dbDir)
      diskFiles = entries.filter((f) => f.endsWith('.sql')).sort()
    } catch {
      diskFiles = []
    }

    const pool = ctx.getDbPool()
    if (!pool) {
      return {
        status: 'unconfigured',
        detail: 'PostgreSQL tidak aktif; hanya daftar file migrasi di disk yang ditampilkan.',
        items: diskFiles.map((file) => ({ file, applied: null, appliedAt: null })),
      }
    }

    try {
      const { rows } = await withTimeout(
        pool.query(`select version, applied_at from schema_migrations order by version asc`),
        2500,
        'schema_migrations'
      )
      const appliedMap = new Map(rows.map((r) => [String(r.version), r.applied_at]))
      const items = diskFiles.map((file) => {
        const appliedAt = appliedMap.get(file) || appliedMap.get(file.replace(/\.sql$/, '')) || null
        return {
          file,
          applied: Boolean(appliedAt),
          appliedAt: appliedAt ? new Date(appliedAt).toISOString() : null,
        }
      })
      return { status: 'healthy', items }
    } catch (err) {
      return {
        status: 'degraded',
        detail: sanitizeErrorSummary(err),
        items: diskFiles.map((file) => ({ file, applied: null, appliedAt: null })),
      }
    }
  }

  async function listFeatureFlags() {
    const pool = ctx.getDbPool()
    if (pool) {
      try {
        const { rows } = await withTimeout(
          pool.query(`select key, enabled, description, scope, updated_at, updated_by from dev_feature_flags order by key asc`),
          2500,
          'dev_feature_flags'
        )
        return {
          source: 'postgres',
          items: rows.map((r) => ({
            key: r.key,
            enabled: Boolean(r.enabled),
            description: r.description || '',
            scope: r.scope || 'global',
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
            updatedBy: r.updated_by || 'system',
          })),
        }
      } catch {
        // fallback ke memori
      }
    }
    return {
      source: 'memory',
      items: Array.from(memoryFlags.values()).sort((a, b) => a.key.localeCompare(b.key)),
    }
  }

  async function readDependencies() {
    try {
      const raw = await fsp.readFile(path.join(ctx.rootDir, 'package.json'), 'utf8')
      const pkg = JSON.parse(raw)
      return {
        appName: pkg.name || 'sidandi',
        appVersion: pkg.version || '0.0.0',
        nodeVersion: process.version,
        platform: `${process.platform} (${process.arch})`,
        dependencies: Object.entries(pkg.dependencies || {}).map(([name, version]) => ({ name, version })),
        devDependencies: Object.entries(pkg.devDependencies || {}).map(([name, version]) => ({ name, version })),
      }
    } catch {
      return {
        appName: 'sidandi',
        appVersion: '0.0.0',
        nodeVersion: process.version,
        platform: `${process.platform} (${process.arch})`,
        dependencies: [],
        devDependencies: [],
      }
    }
  }

  async function buildSnapshot() {
    const [migrations, featureFlags, runtime] = await Promise.all([
      listMigrations(),
      listFeatureFlags(),
      readDependencies(),
    ])
    const pdfInfo = ctx.getPdfInfo()
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      featureFlags,
      migrations,
      runtime: {
        ...runtime,
        pdfEngine: pdfInfo.engine || 'none',
        pdfVersion: pdfInfo.version || '',
      },
      schedulers: telemetry.getBackgroundTasks(),
      releaseNotes: [
        { version: 'Fase 4', title: 'Developer Console Security Center', summary: 'Security events, session inspector + revoke 2 langkah, permission simulator & server audit viewer.' },
        { version: 'Fase 3', title: 'Infrastructure Inspector & Dev Tools', summary: 'PG metadata, R2 prefix stats, cache, env allowlist, feature flags & migration monitor.' },
        { version: 'Fase 2', title: 'Observability Engine', summary: 'Ring buffer logs, error fingerprint tracker, profiler P50/P95 & PDF queue monitor.' },
        { version: 'MVP', title: 'Operational Dashboard & Path-Based Routing', summary: 'Dashboard NKP/PHL terisolasi tenant serta migrasi URL bersih tanpa hash.' },
      ],
    }
  }

  async function upsertFeatureFlag(req, identity, body) {
    const key = String(body?.key || '').trim().toLowerCase()
    const enabled = Boolean(body?.enabled)
    const description = String(body?.description || '').trim().slice(0, 200)
    const scope = ['global', 'nkp', 'phl'].includes(String(body?.scope || '').toLowerCase())
      ? String(body.scope).toLowerCase()
      : 'global'
    const reason = String(body?.reason || '').trim()
    const confirmPhrase = String(body?.confirmPhrase || '').trim()

    if (!FLAG_KEY_RE.test(key)) {
      return { status: 400, payload: { error: 'Key feature flag tidak valid (gunakan a-z, 0-9, titik, dash, underscore; 2-64 karakter).' } }
    }
    if (confirmPhrase !== FEATURE_FLAG_CONFIRM_PHRASE) {
      return { status: 400, payload: { error: `Konfirmasi tidak cocok. Ketik persis: ${FEATURE_FLAG_CONFIRM_PHRASE}` } }
    }
    if (reason.length < 5) {
      return { status: 400, payload: { error: 'Alasan perubahan wajib diisi minimal 5 karakter.' } }
    }

    const nowIso = new Date().toISOString()
    const pool = ctx.getDbPool()
    let source = 'memory'
    if (pool) {
      try {
        await withTimeout(
          pool.query(
            `insert into dev_feature_flags (key, enabled, description, scope, updated_at, updated_by)
             values ($1, $2, $3, $4, now(), $5)
             on conflict (key) do update set
               enabled = excluded.enabled,
               description = case when excluded.description <> '' then excluded.description else dev_feature_flags.description end,
               scope = excluded.scope,
               updated_at = now(),
               updated_by = excluded.updated_by`,
            [key, enabled, description, scope, identity.username]
          ),
          2500,
          'upsert dev_feature_flags'
        )
        source = 'postgres'
      } catch (err) {
        return { status: 500, payload: { error: sanitizeErrorSummary(err) } }
      }
    } else {
      memoryFlags.set(key, {
        key,
        enabled,
        description: description || memoryFlags.get(key)?.description || '',
        scope,
        updatedAt: nowIso,
        updatedBy: identity.username,
      })
    }

    await audit.record(req, {
      actor: identity.username,
      action: 'dev.feature_flag.update',
      target: key,
      reason,
      riskLevel: 'medium',
      meta: { module: 'devtools', endpoint: '/api/dev/tools/feature-flags', status: enabled ? 'enabled' : 'disabled' },
    })

    const list = await listFeatureFlags()
    return { status: 200, payload: { ok: true, source, featureFlags: list } }
  }

  return {
    buildSnapshot,
    upsertFeatureFlag,
  }
}
