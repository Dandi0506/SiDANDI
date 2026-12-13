// Modul 3 (Fase 3): Infrastructure Inspector (Read-Only, Zero Content & Zero Secret Leakage).
// Mencakup PG Metadata Inspector, R2 Prefix Stats, In-Memory Cache Inspector, Env Allowlist,
// API Route Catalog, dan status jujur External Cache / Webhook.
import { sanitizeErrorSummary, withTimeout } from './guards.mjs'

export const ENV_PUBLIC_ALLOWLIST = Object.freeze([
  'NODE_ENV',
  'PORT',
  'TRUST_PROXY',
  'SESSION_TTL_HOURS',
  'AI_PROVIDER',
  'GEMINI_MODEL',
  'AI_MODEL',
  'OLLAMA_MODEL',
  'PDF_MAX_QUEUE',
])

export const ENV_SECRET_STATUS_KEYS = Object.freeze([
  'DATABASE_URL',
  'SIDANDI_ENCRYPTION_KEY',
  'GEMINI_API_KEY',
  'AI_API_KEY',
  'AI_BASE_URL',
  'R2_ENDPOINT',
  'R2_BUCKET_NAME',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'SIDANDI_ALLOWED_ORIGINS',
])

export const API_ROUTE_CATALOG = Object.freeze([
  { method: 'GET', path: '/api/health', auth: 'public', plane: 'data', description: 'Health check layanan & mode storage' },
  { method: 'POST', path: '/api/auth/login', auth: 'public', plane: 'data', description: 'Login akun + verifikasi 2FA TOTP' },
  { method: 'POST', path: '/api/auth/logout', auth: 'authenticated', plane: 'data', description: 'Akhiri sesi aktif' },
  { method: 'GET', path: '/api/dashboard/summary', auth: 'authenticated', plane: 'data', description: 'Ringkasan KPI, Action Queue & overview per perusahaan' },
  { method: 'GET', path: '/api/employees', auth: 'authenticated', plane: 'data', description: 'Daftar pegawai / tenaga ahli terisolasi tenant' },
  { method: 'GET', path: '/api/employees/loans', auth: 'authenticated', plane: 'data', description: 'Daftar peminjaman tenaga ahli KSO' },
  { method: 'GET', path: '/api/projects', auth: 'authenticated', plane: 'data', description: 'Daftar proyek perusahaan aktif' },
  { method: 'GET', path: '/api/archive', auth: 'authenticated', plane: 'data', description: 'Daftar arsip dokumen terisolasi perusahaan' },
  { method: 'GET', path: '/api/auth/elevations', auth: 'authenticated', plane: 'data', description: 'Daftar permintaan Admin Sementara (JIT)' },
  { method: 'GET', path: '/api/profile', auth: 'authenticated', plane: 'data', description: 'Profil pengguna aktif' },
  { method: 'GET', path: '/api/dev/overview', auth: 'dev', plane: 'control', description: 'System Health & resource snapshot' },
  { method: 'GET', path: '/api/dev/diagnostics', auth: 'dev', plane: 'control', description: '8-Point Self-Diagnostics' },
  { method: 'GET', path: '/api/dev/deployments', auth: 'dev', plane: 'control', description: 'Riwayat deployment server' },
  { method: 'GET', path: '/api/dev/audit-logs', auth: 'dev', plane: 'control', description: 'Control Plane append-only audit logs' },
  { method: 'GET', path: '/api/dev/observability', auth: 'dev', plane: 'control', description: 'App Logs, Error Tracker, Profiler P50/P95 & PDF Queue' },
  { method: 'GET', path: '/api/dev/infrastructure', auth: 'dev', plane: 'control', description: 'PG Metadata, R2 Prefix Stats, Cache & Env Allowlist' },
  { method: 'GET', path: '/api/dev/tools', auth: 'dev', plane: 'control', description: 'Feature Flags, Migration Monitor & Dependencies' },
  { method: 'POST', path: '/api/dev/tools/feature-flags', auth: 'dev', plane: 'control', description: 'Toggle feature flag (konfirmasi 2 langkah + audit)' },
  { method: 'GET', path: '/api/dev/security', auth: 'dev', plane: 'control', description: 'Security Events, Session Inspector, JIT & Audit Viewer' },
  { method: 'POST', path: '/api/dev/security/simulate-permission', auth: 'dev', plane: 'control', description: 'Dry-run simulator matriks RBAC & Multi-Tenant' },
  { method: 'POST', path: '/api/dev/security/sessions/revoke', auth: 'dev', plane: 'control', description: 'Revoke sesi aktif (konfirmasi 2 langkah + audit)' },
  { method: 'GET', path: '/api/dev/ai-lab', auth: 'dev', plane: 'control', description: 'AI Model Registry, Token/Latency Traces & Regression Catalog' },
  { method: 'POST', path: '/api/dev/ai-lab/playground', auth: 'dev', plane: 'control', description: 'Prompt Playground terisolasi (Gemini / OpenAI-Compat / Ollama)' },
  { method: 'POST', path: '/api/dev/ai-lab/regression', auth: 'dev', plane: 'control', description: 'Jalankan suite evaluasi regresi AI' },
  { method: 'GET', path: '/api/dev/operations', auth: 'dev', plane: 'control', description: 'Status Maintenance Mode, Temp Cleanup & Backup/Recovery' },
  { method: 'POST', path: '/api/dev/operations/maintenance', auth: 'dev', plane: 'control', description: 'Toggle Maintenance Mode (konfirmasi 2 langkah + bypass DEV)' },
  { method: 'POST', path: '/api/dev/operations/storage-cleanup', auth: 'dev', plane: 'control', description: 'Dry-run & eksekusi pembersihan temp PDF berkonfirmasi' },
])

export function buildEnvInspector(envObj = process.env) {
  const publicVars = ENV_PUBLIC_ALLOWLIST.map((key) => ({
    key,
    configured: Boolean(String(envObj[key] || '').trim()),
    value: String(envObj[key] || '').trim() || '—',
  }))
  const secretFlags = ENV_SECRET_STATUS_KEYS.map((key) => ({
    key,
    configured: Boolean(String(envObj[key] || '').trim()),
    status: String(envObj[key] || '').trim() ? 'TERISI' : 'KOSONG',
  }))
  return { publicVars, secretFlags }
}

export function createInfrastructureModule(ctx) {
  async function inspectPostgres() {
    const pool = ctx.getDbPool()
    if (!pool) {
      return { status: 'unconfigured', detail: 'PostgreSQL belum terkonfigurasi (mode file aktif).' }
    }
    try {
      const [sizeRes, tablesRes, connRes] = await withTimeout(
        Promise.all([
          pool.query(`select pg_database_size(current_database())::bigint as db_bytes`),
          pool.query(`
            select relname as table_name,
                   n_live_tup::bigint as approx_rows,
                   seq_scan::bigint as seq_scans,
                   idx_scan::bigint as idx_scans,
                   pg_total_relation_size(relid)::bigint as total_bytes
              from pg_stat_user_tables
             order by pg_total_relation_size(relid) desc
             limit 30
          `),
          pool.query(`
            select count(*)::int as total_conns,
                   count(*) filter (where state = 'active')::int as active_conns,
                   count(*) filter (where state = 'idle')::int as idle_conns
              from pg_stat_activity
             where datname = current_database()
          `),
        ]),
        3000,
        'PostgreSQL metadata'
      )
      return {
        status: 'healthy',
        databaseBytes: Number(sizeRes.rows[0]?.db_bytes || 0),
        connections: connRes.rows[0] || { total_conns: 0, active_conns: 0, idle_conns: 0 },
        pool: {
          totalCount: Number(pool.totalCount || 0),
          idleCount: Number(pool.idleCount || 0),
          waitingCount: Number(pool.waitingCount || 0),
        },
        tables: tablesRes.rows.map((r) => ({
          name: r.table_name,
          approxRows: Number(r.approx_rows || 0),
          seqScans: Number(r.seq_scans || 0),
          idxScans: Number(r.idx_scans || 0),
          totalBytes: Number(r.total_bytes || 0),
        })),
      }
    } catch (err) {
      return { status: 'degraded', error: sanitizeErrorSummary(err) }
    }
  }

  async function inspectR2() {
    const r2 = ctx.getR2Info()
    if (!r2?.client || typeof r2.listPrefixStats !== 'function') {
      return { status: 'unconfigured', detail: 'Cloudflare R2 belum terkonfigurasi (fallback lokal aktif).', prefixes: [] }
    }
    const targetPrefixes = ['templates/', 'TTD/', 'EmployeeDocs/', 'Archive/nkp/', 'Archive/phl/']
    try {
      const prefixes = await withTimeout(
        Promise.all(
          targetPrefixes.map(async (prefix) => {
            const stat = await r2.listPrefixStats(prefix)
            return {
              prefix,
              objectCount: Number(stat?.objectCount || 0),
              totalBytes: Number(stat?.totalBytes || 0),
              truncated: Boolean(stat?.truncated),
            }
          })
        ),
        3500,
        'R2 prefix stats'
      )
      return { status: 'healthy', prefixes }
    } catch (err) {
      return { status: 'degraded', error: sanitizeErrorSummary(err), prefixes: [] }
    }
  }

  async function buildSnapshot() {
    const [postgres, storage] = await Promise.all([inspectPostgres(), inspectR2()])
    const sessionStats = ctx.getSessionStats()
    const envInspector = buildEnvInspector(process.env)

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      postgres,
      storage,
      cache: {
        inMemory: {
          sessions: Number(sessionStats.inMemorySessions || 0),
          onlineUsers: Number(sessionStats.onlineUsers || 0),
          loginLockouts: Number(sessionStats.activeLoginLockouts || 0),
          aiRateLimits: Number(sessionStats.aiRateLimits || 0),
        },
        externalRedis: {
          status: 'unconfigured',
          detail: 'External Cache (Redis) tidak dipasang pada arsitektur saat ini.',
        },
      },
      env: envInspector,
      webhooks: {
        status: 'unconfigured',
        detail: 'Webhook Broker belum diaktifkan pada SiDANDI.',
      },
      apiCatalog: API_ROUTE_CATALOG,
    }
  }

  return {
    buildSnapshot,
  }
}
