// Modul Fase 1: Overview & System Health Monitor, System Diagnostics, dan Deployment History.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  DEV_TELEMETRY_LIMITS,
  clampLimit,
  sanitizeErrorSummary,
  withTimeout,
} from './guards.mjs'
import { getAvailableModelsForProvider, resolveAiProviderConfig } from './aiLab.mjs'

const CORE_RLS_TABLES = [
  'accounts',
  'sessions',
  'activity_logs',
  'cv_drafts',
  'kv_shared',
  'kv_user',
  'employees',
  'projects',
  'archive_documents',
  'archive_requests',
  'master_jabatan',
  'master_perusahaan',
  'user_timesheets',
  'auth_role_policies',
  'user_2fa',
  'trusted_devices',
  'companies',
  'account_companies',
  'role_elevation_requests',
  'employee_loans',
  'project_assignments',
  'employee_face_templates',
  'field_media',
  'attendances',
  'timesheets',
  'timesheet_entries',
  'approvals',
  'sync_logs',
  'dev_audit_logs',
  'dev_deployments',
  'dev_feature_flags',
  'dev_ai_traces',
]

function measureEventLoopLagMs() {
  return new Promise((resolve) => {
    const start = performance.now()
    setTimeout(() => {
      const lag = Math.max(0, Math.round((performance.now() - start) * 10) / 10)
      resolve(lag)
    }, 0)
  })
}

function readAppVersion(rootDir) {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return String(parsed?.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

function detectGitCommit() {
  return String(
    process.env.RENDER_GIT_COMMIT ||
      process.env.GIT_COMMIT ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      ''
  )
    .trim()
    .slice(0, 40)
}

function detectEnvironment() {
  if (process.env.RENDER === 'true') return 'render-production'
  return String(process.env.NODE_ENV || 'development').trim() || 'development'
}

export function createHealthModule(ctx) {
  const memoryDeployments = []
  let overviewCache = { expiresAt: 0, payload: null }
  const appVersion = readAppVersion(ctx.rootDir)
  const gitCommit = detectGitCommit()
  const environment = detectEnvironment()

  async function recordBootDeployment(status = 'ready') {
    const id = `DEP-${Date.now().toString(36).toUpperCase()}`
    const item = {
      id,
      startedAt: new Date().toISOString(),
      appVersion,
      nodeVersion: process.version,
      gitCommit: gitCommit || 'local',
      environment,
      status,
    }
    memoryDeployments.unshift(item)
    if (memoryDeployments.length > DEV_TELEMETRY_LIMITS.inMemoryDeploymentsCap) {
      memoryDeployments.length = DEV_TELEMETRY_LIMITS.inMemoryDeploymentsCap
    }

    const pool = ctx.getDbPool()
    if (pool) {
      try {
        await withTimeout(
          pool.query(
            `insert into dev_deployments (id, started_at, app_version, node_version, git_commit, environment, status)
             values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (id) do nothing`,
            [
              item.id,
              item.startedAt,
              item.appVersion,
              item.nodeVersion,
              item.gitCommit,
              item.environment,
              item.status,
            ]
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'insert dev_deployments'
        )
      } catch {
        // Fail-safe: boot tetap lanjut meski insert deployment gagal
      }
    }
    return item
  }

  async function listDeployments(rawLimit) {
    const limit = clampLimit(
      rawLimit,
      DEV_TELEMETRY_LIMITS.defaultDeploymentsLimit,
      DEV_TELEMETRY_LIMITS.maxDeploymentsLimit
    )
    const pool = ctx.getDbPool()
    if (pool) {
      try {
        const { rows } = await withTimeout(
          pool.query(
            `select id, started_at, app_version, node_version, git_commit, environment, status
               from dev_deployments
              order by started_at desc
              limit $1`,
            [limit]
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'list dev_deployments'
        )
        return {
          source: 'postgres',
          limit,
          items: rows.map((r) => ({
            id: r.id,
            startedAt: r.started_at ? new Date(r.started_at).toISOString() : '',
            appVersion: r.app_version,
            nodeVersion: r.node_version,
            gitCommit: r.git_commit,
            environment: r.environment,
            status: r.status,
          })),
        }
      } catch (err) {
        return {
          source: 'degraded',
          limit,
          error: sanitizeErrorSummary(err),
          items: memoryDeployments.slice(0, limit),
        }
      }
    }
    return {
      source: 'memory',
      limit,
      items: memoryDeployments.slice(0, limit),
    }
  }

  async function probeDatabase() {
    const pool = ctx.getDbPool()
    if (!pool) {
      return {
        status: 'unconfigured',
        provider: 'file-fallback',
        latencyMs: null,
        pool: null,
      }
    }
    const t0 = performance.now()
    try {
      await withTimeout(pool.query('select 1'), DEV_TELEMETRY_LIMITS.pingTimeoutMs, 'PostgreSQL ping')
      return {
        status: 'healthy',
        provider: 'postgresql',
        latencyMs: Math.round(performance.now() - t0),
        pool: {
          totalCount: Number(pool.totalCount || 0),
          idleCount: Number(pool.idleCount || 0),
          waitingCount: Number(pool.waitingCount || 0),
        },
      }
    } catch (err) {
      return {
        status: 'down',
        provider: 'postgresql',
        latencyMs: Math.round(performance.now() - t0),
        error: sanitizeErrorSummary(err),
        pool: {
          totalCount: Number(pool.totalCount || 0),
          idleCount: Number(pool.idleCount || 0),
          waitingCount: Number(pool.waitingCount || 0),
        },
      }
    }
  }

  async function probeR2() {
    const r2 = ctx.getR2Info()
    if (!r2.client) {
      return {
        status: 'unconfigured',
        provider: 'local-fs',
        latencyMs: null,
      }
    }
    const t0 = performance.now()
    try {
      const result = await withTimeout(
        r2.ping(),
        DEV_TELEMETRY_LIMITS.pingTimeoutMs,
        'Cloudflare R2 ping'
      )
      return {
        status: 'healthy',
        provider: 'cloudflare-r2',
        latencyMs: Math.round(performance.now() - t0),
        hasObjects: Boolean(result?.hasObjects),
      }
    } catch (err) {
      return {
        status: 'down',
        provider: 'cloudflare-r2',
        latencyMs: Math.round(performance.now() - t0),
        error: sanitizeErrorSummary(err),
      }
    }
  }

  async function probeOllama() {
    const aiCfg = resolveAiProviderConfig(process.env)
    if (aiCfg.provider !== 'ollama') {
      const models = aiCfg.configured ? getAvailableModelsForProvider(aiCfg) : []
      return {
        status: aiCfg.configured ? 'healthy' : 'unconfigured',
        provider: aiCfg.provider,
        online: aiCfg.configured,
        model: aiCfg.model,
        hasModel: aiCfg.configured,
        modelCount: models.length,
        latencyMs: 0,
      }
    }
    const t0 = performance.now()
    try {
      const st = await withTimeout(
        ctx.checkOllamaStatus(),
        DEV_TELEMETRY_LIMITS.pingTimeoutMs,
        'Ollama ping'
      )
      return {
        status: st?.online ? (st.hasModel ? 'healthy' : 'degraded') : 'unconfigured',
        provider: 'ollama',
        online: Boolean(st?.online),
        model: String(st?.model || ''),
        hasModel: Boolean(st?.hasModel),
        modelCount: Array.isArray(st?.models) ? st.models.length : 0,
        latencyMs: Math.round(performance.now() - t0),
      }
    } catch (err) {
      return {
        status: 'unconfigured',
        provider: 'ollama',
        online: false,
        model: '',
        hasModel: false,
        modelCount: 0,
        latencyMs: Math.round(performance.now() - t0),
        error: sanitizeErrorSummary(err),
      }
    }
  }

  async function buildOverview(forceRefresh = false) {
    const now = Date.now()
    if (!forceRefresh && overviewCache.payload && overviewCache.expiresAt > now) {
      return { ...overviewCache.payload, cached: true }
    }

    const [db, storage, ai, eventLoopLagMs] = await Promise.all([
      probeDatabase(),
      probeR2(),
      probeOllama(),
      measureEventLoopLagMs(),
    ])

    const mem = process.memoryUsage()
    const mb = (n) => Math.round((n / 1024 / 1024) * 10) / 10
    const distIndexPath = path.join(ctx.rootDir, 'dist', 'index.html')
    const frontendBuilt = fs.existsSync(distIndexPath)
    const pdf = ctx.getPdfInfo()
    const sessionStats = ctx.getSessionStats()

    // Status keseluruhan: fail-safe terhadap dependency kritis
    let overallStatus = 'healthy'
    if (db.status === 'down' || storage.status === 'down') {
      overallStatus = 'down'
    } else if (
      db.status === 'degraded' ||
      storage.status === 'degraded' ||
      eventLoopLagMs > 150 ||
      (pdf.maxQueue > 0 && pdf.queueLength >= pdf.maxQueue)
    ) {
      overallStatus = 'degraded'
    }

    const loadAvg = process.platform === 'win32' ? null : os.loadavg().map((n) => Math.round(n * 100) / 100)

    const payload = {
      ok: true,
      cached: false,
      generatedAt: new Date().toISOString(),
      overallStatus,
      service: {
        name: 'SiDANDI Control Plane',
        appVersion,
        gitCommit: gitCommit || 'local',
        environment,
        nodeVersion: process.version,
        platform: process.platform,
        uptimeSeconds: Math.round(process.uptime()),
      },
      resources: {
        memoryMb: {
          rss: mb(mem.rss),
          heapUsed: mb(mem.heapUsed),
          heapTotal: mb(mem.heapTotal),
          external: mb(mem.external),
        },
        eventLoopLagMs,
        cpuCount: os.cpus().length,
        loadAvg,
      },
      components: {
        frontend: {
          status: frontendBuilt ? 'healthy' : 'degraded',
          built: frontendBuilt,
          detail: frontendBuilt ? 'dist/index.html tersedia' : 'Mode dev / dist belum dibangun',
        },
        backend: {
          status: 'healthy',
          bootState: ctx.getBootState(),
          uptimeSeconds: Math.round(process.uptime()),
        },
        database: db,
        storage,
        pdf: {
          status: pdf.engine ? 'healthy' : 'unconfigured',
          engine: pdf.engine || 'none',
          version: pdf.version || '',
          queueLength: pdf.queueLength,
          maxQueue: pdf.maxQueue,
        },
        ai,
      },
      sessionsSummary: {
        inMemorySessions: sessionStats.inMemorySessions,
        onlineUsers: sessionStats.onlineUsers,
        activeLoginLockouts: sessionStats.activeLoginLockouts,
      },
      limits: DEV_TELEMETRY_LIMITS,
    }

    overviewCache = {
      expiresAt: now + DEV_TELEMETRY_LIMITS.healthCacheTtlMs,
      payload,
    }
    return payload
  }

  async function buildDiagnostics() {
    const started = performance.now()
    const checks = []
    const pool = ctx.getDbPool()

    // 1. Database connectivity
    if (!pool) {
      checks.push({
        id: 'db_connectivity',
        category: 'Database',
        name: 'Koneksi PostgreSQL',
        status: 'warn',
        detail: 'DATABASE_URL tidak dikonfigurasi (berjalan pada mode penyimpanan file lokal).',
      })
    } else {
      const t0 = performance.now()
      try {
        await withTimeout(pool.query('select 1'), DEV_TELEMETRY_LIMITS.pingTimeoutMs, 'DB check')
        checks.push({
          id: 'db_connectivity',
          category: 'Database',
          name: 'Koneksi PostgreSQL',
          status: 'pass',
          detail: `Terhubung (${Math.round(performance.now() - t0)} ms).`,
        })
      } catch (err) {
        checks.push({
          id: 'db_connectivity',
          category: 'Database',
          name: 'Koneksi PostgreSQL',
          status: 'fail',
          detail: sanitizeErrorSummary(err),
        })
      }
    }

    // 2. Append-only trigger & tabel dev_audit_logs
    if (!pool) {
      checks.push({
        id: 'dev_audit_trigger',
        category: 'Security',
        name: 'Trigger Append-Only dev_audit_logs',
        status: 'skip',
        detail: 'Membutuhkan PostgreSQL untuk verifikasi trigger database.',
      })
    } else {
      try {
        const { rows } = await withTimeout(
          pool.query(
            `select tgname from pg_trigger
              where tgrelid = 'public.dev_audit_logs'::regclass
                and not tgisinternal`
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'Trigger check'
        )
        const names = rows.map((r) => r.tgname)
        const hasNoUpd = names.includes('trg_dev_audit_logs_no_update')
        const hasNoDel = names.includes('trg_dev_audit_logs_no_delete')
        checks.push({
          id: 'dev_audit_trigger',
          category: 'Security',
          name: 'Trigger Append-Only dev_audit_logs',
          status: hasNoUpd && hasNoDel ? 'pass' : 'fail',
          detail:
            hasNoUpd && hasNoDel
              ? 'Trigger BEFORE UPDATE & BEFORE DELETE aktif di level PostgreSQL.'
              : `Trigger belum lengkap (terdeteksi: ${names.join(', ') || 'tidak ada'}).`,
        })
      } catch (err) {
        checks.push({
          id: 'dev_audit_trigger',
          category: 'Security',
          name: 'Trigger Append-Only dev_audit_logs',
          status: 'fail',
          detail: sanitizeErrorSummary(err),
        })
      }
    }

    // 3. Row Level Security (RLS) audit pada tabel inti
    if (!pool) {
      checks.push({
        id: 'pg_rls_audit',
        category: 'Security',
        name: 'Row Level Security (RLS) Tabel Inti',
        status: 'skip',
        detail: 'Membutuhkan PostgreSQL.',
      })
    } else {
      try {
        const { rows } = await withTimeout(
          pool.query(
            `select c.relname as table_name, c.relrowsecurity as rls_enabled
               from pg_class c
               join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public'
                and c.relkind = 'r'
                and c.relname = any($1::text[])`,
            [CORE_RLS_TABLES]
          ),
          DEV_TELEMETRY_LIMITS.pingTimeoutMs,
          'RLS check'
        )
        const unprotected = rows.filter((r) => !r.rls_enabled).map((r) => r.table_name)
        checks.push({
          id: 'pg_rls_audit',
          category: 'Security',
          name: 'Row Level Security (RLS) Tabel Inti',
          status: unprotected.length === 0 ? 'pass' : 'fail',
          detail:
            unprotected.length === 0
              ? `${rows.length} tabel inti terdeteksi dan seluruhnya mengaktifkan RLS.`
              : `Tabel tanpa RLS: ${unprotected.join(', ')}.`,
        })
      } catch (err) {
        checks.push({
          id: 'pg_rls_audit',
          category: 'Security',
          name: 'Row Level Security (RLS) Tabel Inti',
          status: 'fail',
          detail: sanitizeErrorSummary(err),
        })
      }
    }

    // 4. Enkripsi at-rest 2FA (tanpa mengekspos nilai key)
    const hasEncKey = Boolean(
      String(process.env.SIDANDI_ENCRYPTION_KEY || process.env.SIDANDI_TOTP_ENCRYPTION_KEY || '').trim()
    )
    checks.push({
      id: 'encryption_key',
      category: 'Security',
      name: 'Kunci Enkripsi At-Rest (2FA TOTP)',
      status: hasEncKey ? 'pass' : environment === 'render-production' ? 'fail' : 'warn',
      detail: hasEncKey
        ? 'SIDANDI_ENCRYPTION_KEY terkonfigurasi (AES-256-GCM).'
        : 'SIDANDI_ENCRYPTION_KEY belum diatur pada environment.',
    })

    // 5. Cloudflare R2 Storage
    const r2 = await probeR2()
    checks.push({
      id: 'r2_storage',
      category: 'Storage',
      name: 'Cloudflare R2 Object Storage',
      status: r2.status === 'healthy' ? 'pass' : r2.status === 'unconfigured' ? 'warn' : 'fail',
      detail:
        r2.status === 'healthy'
          ? `Terhubung (${r2.latencyMs} ms).`
          : r2.status === 'unconfigured'
            ? 'R2 tidak dikonfigurasi (menggunakan folder lokal).'
            : r2.error || 'Gagal menghubungi R2.',
    })

    // 6. PDF Engine
    const pdf = ctx.getPdfInfo()
    checks.push({
      id: 'pdf_engine',
      category: 'Runtime',
      name: 'Mesin Konversi PDF (LibreOffice/Word)',
      status: pdf.engine ? 'pass' : 'warn',
      detail: pdf.engine
        ? `${pdf.version || pdf.engine} · antrean ${pdf.queueLength}/${pdf.maxQueue}.`
        : 'Mesin konversi PDF server tidak terdeteksi (pratinjau memakai DOCX client-side).',
    })

    // 7. CORS & Proxy
    const securityCfg = ctx.getSecurityConfigSummary()
    checks.push({
      id: 'cors_proxy',
      category: 'Security',
      name: 'Kebijakan CORS & Reverse Proxy',
      status: securityCfg.allowedOriginsCount > 0 ? 'pass' : 'warn',
      detail: `${securityCfg.allowedOriginsCount} origin terdaftar · TRUST_PROXY=${securityCfg.trustProxy ? '1' : '0'}.`,
    })

    // 8. Layanan AI (Gemini / OpenAI-Compatible / Ollama)
    const ai = await probeOllama()
    const aiProviderLabel =
      ai.provider === 'gemini'
        ? 'Gemini'
        : ai.provider === 'openai_compat'
          ? 'OpenAI-Compatible'
          : 'Ollama'
    checks.push({
      id: 'ollama_ai',
      category: 'AI',
      name: `Layanan AI (${aiProviderLabel})`,
      status: ai.status === 'healthy' ? 'pass' : ai.status === 'degraded' ? 'warn' : 'skip',
      detail: ai.online
        ? `Online (${ai.latencyMs} ms) · provider: ${aiProviderLabel} · model aktif: ${ai.model} (${ai.hasModel ? 'tersedia' : 'belum ditarik'}).`
        : 'Tidak aktif / tidak terkonfigurasi pada host ini.',
    })

    const summary = {
      total: checks.length,
      pass: checks.filter((c) => c.status === 'pass').length,
      warn: checks.filter((c) => c.status === 'warn').length,
      fail: checks.filter((c) => c.status === 'fail').length,
      skip: checks.filter((c) => c.status === 'skip').length,
      durationMs: Math.round(performance.now() - started),
    }

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      summary,
      checks,
    }
  }

  return {
    recordBootDeployment,
    listDeployments,
    buildOverview,
    buildDiagnostics,
  }
}
