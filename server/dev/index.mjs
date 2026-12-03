// Router utama Control Plane Developer Console (/api/dev/*).
// Terisolasi dari Data Plane; seluruh endpoint wajib melewati requireDevControlPlane.
import {
  DEV_TELEMETRY_LIMITS,
  createDevAuditStore,
  ensureDevConsoleTables,
  requireDevControlPlane,
} from './guards.mjs'
import { createHealthModule } from './health.mjs'

export function createDevConsole(ctx) {
  const audit = createDevAuditStore(ctx)
  const health = createHealthModule(ctx)

  async function ensureTables() {
    const pool = ctx.getDbPool()
    await ensureDevConsoleTables(pool)
  }

  async function handle(req, res, pathname, parsedUrl) {
    if (!pathname.startsWith('/api/dev/')) return false

    const identity = await requireDevControlPlane(req, res, ctx)
    if (!identity) return true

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

    ctx.sendJson(res, 404, { error: 'Endpoint Developer Console tidak ditemukan.' })
    return true
  }

  return {
    ensureTables,
    recordBootDeployment: health.recordBootDeployment,
    recordAudit: audit.record,
    handle,
    limits: DEV_TELEMETRY_LIMITS,
  }
}
