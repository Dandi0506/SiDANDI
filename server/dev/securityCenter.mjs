// Modul 4 (Fase 4): Security Center (Security Events, Session Inspector + Revoke 2 langkah,
// Permission Simulator memakai server/security.mjs riil, JIT Monitor, & Server Audit Trail Viewer).
import fsp from 'node:fs/promises'
import {
  canAccessArchiveDocument,
  canMutateCompanyEmployee,
  canMutateCompanyProject,
  canResolveKsoLoanAction,
  computeEffectiveCompanyRole,
  isValidScopedR2Key,
} from '../security.mjs'
import { clampLimit, sanitizeErrorSummary, withTimeout } from './guards.mjs'

export const REVOKE_SESSION_CONFIRM_PHRASE = 'REVOKE_SESSION'
const SESSION_REF_RE = /^[a-f0-9]{12,64}$/i

/**
 * Dry-run Permission Simulator menggunakan fungsi otorisasi riil dari server/security.mjs.
 */
export function simulatePermissions(input = {}) {
  const globalRole = ['dev', 'admin', 'user'].includes(String(input.globalRole || '').toLowerCase())
    ? String(input.globalRole).toLowerCase()
    : 'user'
  const baseRole = ['dev', 'admin', 'user'].includes(String(input.baseRole || '').toLowerCase())
    ? String(input.baseRole).toLowerCase()
    : globalRole
  const activeCompanyId = ['nkp', 'phl'].includes(String(input.activeCompanyId || '').toLowerCase())
    ? String(input.activeCompanyId).toLowerCase()
    : 'nkp'
  const targetCompanyId = ['nkp', 'phl', 'shared'].includes(String(input.targetCompanyId || '').toLowerCase())
    ? String(input.targetCompanyId).toLowerCase()
    : activeCompanyId
  const jitActive = Boolean(input.jitActive)
  const elevatedUntil = jitActive ? new Date(Date.now() + 30 * 60 * 1000).toISOString() : null
  const isAuthor = Boolean(input.isAuthor)

  const roleResult = computeEffectiveCompanyRole({
    globalRole,
    baseRole,
    elevatedUntil,
  })

  const accessibleCompanyIds =
    globalRole === 'dev'
      ? ['nkp', 'phl']
      : Array.isArray(input.accessibleCompanyIds) && input.accessibleCompanyIds.length > 0
        ? input.accessibleCompanyIds.map((c) => String(c).toLowerCase())
        : [activeCompanyId]

  const sampleR2Key = `Archive/${targetCompanyId === 'shared' ? activeCompanyId : targetCompanyId}/sample/doc.docx`

  return {
    input: {
      globalRole,
      baseRole,
      activeCompanyId,
      targetCompanyId,
      jitActive,
      isAuthor,
      accessibleCompanyIds,
    },
    computedRole: roleResult,
    matrix: [
      {
        capability: 'Developer Console (/api/dev/*)',
        allowed: globalRole === 'dev',
        reason: globalRole === 'dev' ? 'Global role DEV' : 'Khusus global role DEV (JIT tidak berlaku)',
      },
      {
        capability: `Akses Arsip (${targetCompanyId.toUpperCase()})`,
        allowed: canAccessArchiveDocument({
          isAuthor,
          docCompanyId: targetCompanyId,
          accessibleCompanyIds,
        }),
        reason: `Verifikasi membership aktif ${targetCompanyId.toUpperCase()}${isAuthor ? ' (author dokumen)' : ''}`,
      },
      {
        capability: `Mutasi Proyek (${targetCompanyId.toUpperCase()})`,
        allowed: canMutateCompanyProject({
          globalRole,
          effectiveRole: roleResult.effectiveRole,
          projectCompanyId: targetCompanyId,
          activeCompanyId,
        }),
        reason: `effectiveRole=${roleResult.effectiveRole}, active=${activeCompanyId.toUpperCase()}`,
      },
      {
        capability: `Mutasi Pegawai (${targetCompanyId.toUpperCase()})`,
        allowed: canMutateCompanyEmployee({
          globalRole,
          effectiveRole: roleResult.effectiveRole,
          employeeHomeCompanyId: targetCompanyId === 'shared' ? null : targetCompanyId,
          activeCompanyId,
        }),
        reason: `effectiveRole=${roleResult.effectiveRole}, home=${targetCompanyId.toUpperCase()}`,
      },
      {
        capability: 'Approve/Reject Pinjaman KSO (sebagai Pemilik)',
        allowed: canResolveKsoLoanAction({
          globalRole,
          action: 'approve',
          ownerEffectiveRole: targetCompanyId === activeCompanyId ? roleResult.effectiveRole : 'user',
          borrowerEffectiveRole: roleResult.effectiveRole,
        }),
        reason: targetCompanyId === activeCompanyId ? 'Role pada perusahaan pemilik' : 'Bukan admin perusahaan pemilik',
      },
      {
        capability: `Validasi Scoped R2 Key (${sampleR2Key})`,
        allowed: isValidScopedR2Key(sampleR2Key, 'Archive/', accessibleCompanyIds),
        reason: 'Prefix Archive/ + allowlist perusahaan',
      },
    ],
  }
}

export function createSecurityCenterModule(ctx, audit, telemetry) {
  async function readServerActivityLogs(limit) {
    const pool = ctx.getDbPool()
    if (pool) {
      try {
        const { rows } = await withTimeout(
          pool.query(
            `select id, client_id, created_at, actor, role, category, action, detail, company_id
               from activity_logs
              order by created_at desc
              limit $1`,
            [limit]
          ),
          2500,
          'activity_logs'
        )
        return {
          source: 'postgres',
          items: rows.map((r) => ({
            id: String(r.client_id || r.id),
            timestamp: r.created_at ? new Date(r.created_at).toISOString() : '',
            actor: r.actor,
            role: r.role,
            companyId: r.company_id || 'system',
            category: r.category,
            action: r.action,
            detail: String(r.detail || '').slice(0, 200),
          })),
        }
      } catch (err) {
        return { source: 'error', error: sanitizeErrorSummary(err), items: [] }
      }
    }

    if (!ctx.activityLogsFile) return { source: 'file', items: [] }
    try {
      const raw = await fsp.readFile(ctx.activityLogsFile, 'utf8')
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed) ? parsed.slice(0, limit) : []
      return {
        source: 'file',
        items: list.map((r) => ({
          id: String(r.id || ''),
          timestamp: String(r.timestamp || ''),
          actor: String(r.actor || ''),
          role: String(r.role || ''),
          companyId: String(r.companyId || 'system'),
          category: String(r.category || 'sistem'),
          action: String(r.action || 'Aktivitas'),
          detail: String(r.detail || '').slice(0, 200),
        })),
      }
    } catch {
      return { source: 'file', items: [] }
    }
  }

  async function readJitMonitor(limit) {
    const pool = ctx.getDbPool()
    if (!pool) {
      return { status: 'unconfigured', detail: 'PostgreSQL belum aktif (JIT Elevation memerlukan DB).', items: [] }
    }
    try {
      const { rows } = await withTimeout(
        pool.query(
          `select r.id, r.username, r.company_id, r.requested_minutes, r.approved_minutes,
                  r.status, r.elevated_until, r.decided_by, r.created_at,
                  c.code as company_code
             from role_elevation_requests r
             left join companies c on c.id = r.company_id
            order by r.created_at desc
            limit $1`,
          [limit]
        ),
        2500,
        'role_elevation_requests'
      )
      const nowMs = Date.now()
      return {
        status: 'healthy',
        items: rows.map((r) => {
          const untilMs = r.elevated_until ? new Date(r.elevated_until).getTime() : 0
          return {
            id: r.id,
            username: r.username,
            companyCode: r.company_code || String(r.company_id || '').toUpperCase(),
            requestedMinutes: Number(r.requested_minutes || 0),
            approvedMinutes: r.approved_minutes ? Number(r.approved_minutes) : null,
            status: r.status,
            isActiveNow: r.status === 'approved' && untilMs > nowMs,
            elevatedUntil: r.elevated_until ? new Date(r.elevated_until).toISOString() : null,
            decidedBy: r.decided_by || null,
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
          }
        }),
      }
    } catch (err) {
      return { status: 'degraded', detail: sanitizeErrorSummary(err), items: [] }
    }
  }

  async function buildSnapshot(req, rawLimit = 30) {
    const limit = clampLimit(rawLimit, 30, 100)
    const [sessions, jit, activityLogs, devAuditLogs] = await Promise.all([
      typeof ctx.listActiveSessions === 'function' ? ctx.listActiveSessions(req) : Promise.resolve({ source: 'memory', items: [] }),
      readJitMonitor(25),
      readServerActivityLogs(limit),
      audit.list(limit),
    ])

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      securityEvents: telemetry.getSecurityEvents(limit),
      sessions,
      jit,
      activityLogs,
      devAuditLogs,
    }
  }

  async function revokeSession(req, identity, body) {
    const sessionRef = String(body?.sessionRef || '').trim().toLowerCase()
    const reason = String(body?.reason || '').trim()
    const confirmPhrase = String(body?.confirmPhrase || '').trim()

    if (!SESSION_REF_RE.test(sessionRef)) {
      return { status: 400, payload: { error: 'Referensi sesi (sessionRef) tidak valid.' } }
    }
    if (confirmPhrase !== REVOKE_SESSION_CONFIRM_PHRASE) {
      return { status: 400, payload: { error: `Konfirmasi tidak cocok. Ketik persis: ${REVOKE_SESSION_CONFIRM_PHRASE}` } }
    }
    if (reason.length < 5) {
      return { status: 400, payload: { error: 'Alasan pencabutan sesi wajib diisi minimal 5 karakter.' } }
    }

    const revoked =
      typeof ctx.revokeSessionByPrefix === 'function'
        ? await ctx.revokeSessionByPrefix(sessionRef)
        : { revokedCount: 0, targetUsername: '' }

    if (!revoked || revoked.revokedCount === 0) {
      return { status: 404, payload: { error: 'Sesi aktif dengan referensi tersebut tidak ditemukan.' } }
    }

    telemetry.recordSecurityEvent({
      type: 'session_revoked',
      actor: identity.username,
      pathname: '/api/dev/security/sessions/revoke',
      statusCode: 200,
      ip: ctx.getClientIp(req),
      detail: `Sesi ${sessionRef} (${revoked.targetUsername || 'unknown'}) dicabut oleh ${identity.username}`,
    })

    await audit.record(req, {
      actor: identity.username,
      action: 'dev.session.revoke',
      target: `${revoked.targetUsername || 'session'}:${sessionRef}`,
      reason,
      riskLevel: 'high',
      meta: {
        module: 'security',
        endpoint: '/api/dev/security/sessions/revoke',
        status: 'revoked',
      },
    })

    return {
      status: 200,
      payload: {
        ok: true,
        revokedCount: revoked.revokedCount,
        sessionRef,
        targetUsername: revoked.targetUsername || '',
      },
    }
  }

  return {
    buildSnapshot,
    revokeSession,
    simulatePermissions,
  }
}
