// Modul 2 (Fase 2): Observability in-memory terikat batas (bounded ring buffers, zero disk overhead).
// Mencakup Application Logs, Error Tracker (dedup by fingerprint), Performance Profiler (P50/P95),
// PDF Job Queue Monitor, Background Task Monitor, dan Security Event Ring untuk Fase 4.
import crypto from 'node:crypto'
import { hashClientIp, sanitizeErrorSummary } from './guards.mjs'

export const OBSERVABILITY_LIMITS = Object.freeze({
  maxLogs: 500,
  maxErrors: 120,
  maxRoutes: 80,
  maxSamplesPerRoute: 200,
  maxSecurityEvents: 300,
})

function pushBounded(arr, item, maxLen) {
  arr.unshift(item)
  if (arr.length > maxLen) arr.length = maxLen
}

export function normalizeRouteKey(pathname) {
  const clean = String(pathname || '/').split('?')[0]
  return clean
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{16,}/gi, '/:uuid')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .replace(/\/(DOC|REQ|LOAN|ELEV|LOG)-[A-Za-z0-9_-]+/g, '/:id')
    .slice(0, 120)
}

export function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil((p / 100) * sortedNums.length) - 1))
  return Math.round(sortedNums[idx] * 10) / 10
}

export function createTelemetryStore(ctx) {
  const appLogs = []
  const errorMap = new Map()
  const routeStats = new Map()
  const securityEvents = []
  const backgroundTasks = new Map()
  const pdfStats = {
    completed: 0,
    failed: 0,
    lastDurationMs: null,
    lastFinishedAt: null,
    lastError: null,
  }

  let logSeq = 0

  function recordAppLog(level, source, message) {
    const cleanLevel = ['info', 'warn', 'error'].includes(level) ? level : 'info'
    pushBounded(
      appLogs,
      {
        id: `log-${++logSeq}`,
        timestamp: new Date().toISOString(),
        level: cleanLevel,
        source: String(source || 'server').slice(0, 48),
        message: sanitizeErrorSummary(message),
      },
      OBSERVABILITY_LIMITS.maxLogs
    )
  }

  function recordError(source, err, context = '') {
    const summary = sanitizeErrorSummary(err)
    const src = String(source || 'server').slice(0, 48)
    const fp = crypto
      .createHash('sha1')
      .update(`${src}:${summary.replace(/\d+/g, '#')}`)
      .digest('hex')
      .slice(0, 12)

    const nowIso = new Date().toISOString()
    const existing = errorMap.get(fp)
    if (existing) {
      existing.count += 1
      existing.lastSeenAt = nowIso
      if (context) existing.context = String(context).slice(0, 120)
    } else {
      if (errorMap.size >= OBSERVABILITY_LIMITS.maxErrors) {
        const oldestKey = errorMap.keys().next().value
        if (oldestKey) errorMap.delete(oldestKey)
      }
      const rawStack = typeof err?.stack === 'string' ? err.stack : ''
      const sanitizedStack = rawStack
        .split('\n')
        .slice(0, 4)
        .map((line) => sanitizeErrorSummary(line))
        .join('\n')
      errorMap.set(fp, {
        fingerprint: fp,
        source: src,
        message: summary,
        context: String(context || '').slice(0, 120),
        count: 1,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
        stackPreview: sanitizedStack,
      })
    }
    recordAppLog('error', src, `${summary}${context ? ` (${context})` : ''}`)
  }

  function recordSecurityEvent({ type, actor = '', pathname = '', statusCode = 0, ip = '', detail = '' }) {
    pushBounded(
      securityEvents,
      {
        id: `sec-${++logSeq}`,
        timestamp: new Date().toISOString(),
        type: String(type || 'auth_event').slice(0, 40),
        actor: String(actor || 'anonymous').slice(0, 64),
        pathname: normalizeRouteKey(pathname),
        statusCode: Number(statusCode) || 0,
        ipHash: hashClientIp(ip),
        detail: sanitizeErrorSummary(detail),
      },
      OBSERVABILITY_LIMITS.maxSecurityEvents
    )
  }

  function recordHttpRequest({ method, pathname, statusCode, durationMs, ip = '', actor = '' }) {
    const cleanMethod = String(method || 'GET').toUpperCase()
    const route = normalizeRouteKey(pathname)
    if (!route.startsWith('/api/')) return

    const key = `${cleanMethod} ${route}`
    const dur = Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs * 10) / 10 : 0
    let entry = routeStats.get(key)
    if (!entry) {
      if (routeStats.size >= OBSERVABILITY_LIMITS.maxRoutes) {
        const oldestKey = routeStats.keys().next().value
        if (oldestKey) routeStats.delete(oldestKey)
      }
      entry = {
        method: cleanMethod,
        route,
        count: 0,
        errorCount: 0,
        totalMs: 0,
        maxMs: 0,
        samples: [],
        lastStatus: statusCode,
        lastSeenAt: '',
      }
      routeStats.set(key, entry)
    }

    entry.count += 1
    if (statusCode >= 500) entry.errorCount += 1
    entry.totalMs += dur
    if (dur > entry.maxMs) entry.maxMs = dur
    entry.lastStatus = statusCode
    entry.lastSeenAt = new Date().toISOString()
    entry.samples.push(dur)
    if (entry.samples.length > OBSERVABILITY_LIMITS.maxSamplesPerRoute) {
      entry.samples.shift()
    }

    if (statusCode >= 500) {
      recordAppLog('error', 'http', `${key} -> ${statusCode} (${dur}ms)`)
    } else if (dur >= 500) {
      recordAppLog('warn', 'http', `Slow request ${key} -> ${statusCode} (${dur}ms)`)
    }

    if (statusCode === 401 || statusCode === 403 || statusCode === 429) {
      recordSecurityEvent({
        type: statusCode === 429 ? 'rate_limit' : statusCode === 401 ? 'unauthorized' : 'forbidden',
        actor,
        pathname: route,
        statusCode,
        ip,
        detail: `${cleanMethod} ${route} ditolak dengan HTTP ${statusCode}`,
      })
    }
  }

  function recordPdfJob({ ok, durationMs = 0, error = '' }) {
    if (ok) {
      pdfStats.completed += 1
      pdfStats.lastError = null
    } else {
      pdfStats.failed += 1
      pdfStats.lastError = sanitizeErrorSummary(error)
    }
    pdfStats.lastDurationMs = Math.round(Number(durationMs) || 0)
    pdfStats.lastFinishedAt = new Date().toISOString()
  }

  function recordBackgroundTask(name, { intervalMs = 0, status = 'ok', detail = '' } = {}) {
    const key = String(name || 'task').slice(0, 64)
    const prev = backgroundTasks.get(key)
    backgroundTasks.set(key, {
      name: key,
      intervalMs: Number(intervalMs) || prev?.intervalMs || 0,
      status: String(status || 'ok'),
      runCount: (prev?.runCount || 0) + 1,
      lastRunAt: new Date().toISOString(),
      detail: sanitizeErrorSummary(detail || prev?.detail || 'Berjalan normal'),
    })
  }

  function getProfilerSummary() {
    const items = []
    for (const entry of routeStats.values()) {
      const sorted = [...entry.samples].sort((a, b) => a - b)
      items.push({
        method: entry.method,
        route: entry.route,
        count: entry.count,
        errorCount: entry.errorCount,
        avgMs: entry.count > 0 ? Math.round((entry.totalMs / entry.count) * 10) / 10 : 0,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: entry.maxMs,
        lastStatus: entry.lastStatus,
        lastSeenAt: entry.lastSeenAt,
      })
    }
    items.sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count)
    return items
  }

  function buildObservabilitySnapshot(rawLimit = 50) {
    const limit = Math.min(200, Math.max(1, Number(rawLimit) || 50))
    const pdfInfo = ctx.getPdfInfo()
    const errors = Array.from(errorMap.values()).sort((a, b) =>
      String(b.lastSeenAt).localeCompare(String(a.lastSeenAt))
    )
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      limits: OBSERVABILITY_LIMITS,
      logs: appLogs.slice(0, limit),
      errors: errors.slice(0, 50),
      profiler: getProfilerSummary().slice(0, 40),
      pdfQueue: {
        engine: pdfInfo.engine || 'none',
        activeOrQueued: Number(pdfInfo.queueLength || 0),
        maxQueue: Number(pdfInfo.maxQueue || 0),
        completed: pdfStats.completed,
        failed: pdfStats.failed,
        lastDurationMs: pdfStats.lastDurationMs,
        lastFinishedAt: pdfStats.lastFinishedAt,
        lastError: pdfStats.lastError,
      },
      backgroundTasks: Array.from(backgroundTasks.values()),
    }
  }

  function getSecurityEvents(rawLimit = 50) {
    const limit = Math.min(200, Math.max(1, Number(rawLimit) || 50))
    return securityEvents.slice(0, limit)
  }

  function getBackgroundTasks() {
    return Array.from(backgroundTasks.values())
  }

  return {
    recordAppLog,
    recordError,
    recordSecurityEvent,
    recordHttpRequest,
    recordPdfJob,
    recordBackgroundTask,
    buildObservabilitySnapshot,
    getSecurityEvents,
    getBackgroundTasks,
  }
}
