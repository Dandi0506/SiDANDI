// Router utama Control Plane Developer Console (/api/dev/*) — Fase 0 s/d Fase 4.
// Terisolasi dari Data Plane; seluruh endpoint wajib melewati requireDevControlPlane.
import {
  DEV_TELEMETRY_LIMITS,
  createDevAuditStore,
  ensureDevConsoleTables,
  requireDevControlPlane,
} from './guards.mjs'
import { createHealthModule } from './health.mjs'
import { createTelemetryStore } from './telemetry.mjs'
import { createInfrastructureModule } from './infrastructure.mjs'
import { createDevToolsModule } from './devTools.mjs'
import { createSecurityCenterModule } from './securityCenter.mjs'
import { createAiLabModule } from './aiLab.mjs'
import { createOperationsModule } from './operations.mjs'

async function readJsonBodySafe(req, ctx) {
  if (typeof ctx.readRawBody === 'function') {
    const raw = await ctx.readRawBody(req, 64 * 1024)
    try {
      return JSON.parse(raw.toString('utf8') || '{}')
    } catch {
      return null
    }
  }
  return {}
}

export function createDevConsole(ctx) {
  const audit = createDevAuditStore(ctx)
  const health = createHealthModule(ctx)
  const telemetry = createTelemetryStore(ctx)
  const infrastructure = createInfrastructureModule(ctx)
  const devTools = createDevToolsModule(ctx, audit, telemetry)
  const securityCenter = createSecurityCenterModule(ctx, audit, telemetry)
  const aiLab = createAiLabModule(ctx, audit)
  const operations = createOperationsModule(ctx, audit)

  /** @deprecated Schema DDL is managed by db/001..019.sql (npm run db:migrate). Kept for test compatibility; runtime boot does not execute DDL. */
  async function ensureTables() {
    const pool = ctx.getDbPool()
    await ensureDevConsoleTables(pool)
    await operations.hydrateMaintenanceFromDb()
  }

  async function hydrateState() {
    await operations.hydrateMaintenanceFromDb()
  }

  async function handle(req, res, pathname, parsedUrl) {
    if (!pathname.startsWith('/api/dev/')) return false

    const identity = await requireDevControlPlane(req, res, ctx)
    if (!identity) return true

    // --- Endpoint Mutasi / Dry-Run POST (Fase 3 & 4) ---
    if (pathname === '/api/dev/tools/feature-flags') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk memperbarui feature flag.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = await devTools.upsertFeatureFlag(req, identity, body)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    if (pathname === '/api/dev/security/simulate-permission') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk simulasi permission.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = securityCenter.simulatePermissions(body)
      ctx.sendJson(res, 200, { ok: true, ...result })
      return true
    }

    if (pathname === '/api/dev/security/sessions/revoke') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk mencabut sesi.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = await securityCenter.revokeSession(req, identity, body)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    // --- Endpoint POST Fase 5 (AI Laboratory & System Operations) ---
    if (pathname === '/api/dev/ai-lab/playground') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk Prompt Playground.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = await aiLab.runPlayground(req, identity, body)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    if (pathname === '/api/dev/ai-lab/regression') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk menjalankan AI Regression.' })
        return true
      }
      const result = await aiLab.runRegressionSuite(req, identity)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    if (pathname === '/api/dev/operations/maintenance') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk mengubah Maintenance Mode.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = await operations.toggleMaintenance(req, identity, body)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    if (pathname === '/api/dev/operations/storage-cleanup') {
      if (req.method !== 'POST') {
        ctx.sendJson(res, 405, { error: 'Gunakan method POST untuk Storage Cleanup.' })
        return true
      }
      const body = await readJsonBodySafe(req, ctx)
      if (!body) {
        ctx.sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
        return true
      }
      const result = await operations.runStorageCleanup(req, identity, body)
      ctx.sendJson(res, result.status, result.payload)
      return true
    }

    // --- Endpoint Read-Only GET (Fase 0-4) ---
    if (req.method !== 'GET') {
      ctx.sendJson(res, 405, { error: 'Method tidak diizinkan pada endpoint Control Plane ini.' })
      return true
    }

    if (pathname === '/api/dev/overview') {
      const forceRefresh = parsedUrl.searchParams.get('refresh') === '1'
      const payload = await health.buildOverview(forceRefresh)
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/diagnostics') {
      const payload = await health.buildDiagnostics()
      await audit.record(req, {
        actor: identity.username,
        action: 'dev.diagnostics.run',
        target: 'system',
        riskLevel: 'low',
        meta: {
          module: 'diagnostics',
          endpoint: '/api/dev/diagnostics',
          checkCount: payload.summary.total,
          passCount: payload.summary.pass,
          warnCount: payload.summary.warn,
          failCount: payload.summary.fail,
          skipCount: payload.summary.skip,
          durationMs: payload.summary.durationMs,
        },
      })
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/deployments') {
      const rawLimit = parsedUrl.searchParams.get('limit')
      const data = await health.listDeployments(rawLimit)
      ctx.sendJson(res, 200, { ok: true, ...data })
      return true
    }

    if (pathname === '/api/dev/audit-logs') {
      const rawLimit = parsedUrl.searchParams.get('limit')
      const data = await audit.list(rawLimit)
      ctx.sendJson(res, 200, { ok: true, ...data })
      return true
    }

    if (pathname === '/api/dev/observability') {
      const rawLimit = parsedUrl.searchParams.get('limit')
      const payload = telemetry.buildObservabilitySnapshot(rawLimit)
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/infrastructure') {
      const payload = await infrastructure.buildSnapshot()
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/tools') {
      const payload = await devTools.buildSnapshot()
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/security') {
      const rawLimit = parsedUrl.searchParams.get('limit')
      const payload = await securityCenter.buildSnapshot(req, rawLimit)
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/ai-lab') {
      const rawLimit = parsedUrl.searchParams.get('limit')
      const payload = await aiLab.buildSnapshot(rawLimit)
      ctx.sendJson(res, 200, payload)
      return true
    }

    if (pathname === '/api/dev/operations') {
      const payload = await operations.buildSnapshot()
      ctx.sendJson(res, 200, payload)
      return true
    }

    ctx.sendJson(res, 404, { error: 'Endpoint Developer Console tidak ditemukan.' })
    return true
  }

  return {
    ensureTables,
    hydrateState,
    recordBootDeployment: health.recordBootDeployment,
    recordAudit: audit.record,
    telemetry,
    aiLab,
    operations,
    handle,
    limits: DEV_TELEMETRY_LIMITS,
  }
}
