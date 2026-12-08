// Modul Backend Dashboard Operasional MVP (/api/dashboard/summary)
// Terisolasi per perusahaan aktif (NKP/PHL), mematuhi RBAC (dev/admin/user),
// dan 100% bersumber dari data riil (tanpa data dummy, tanpa ekspos secret / r2_key).
import fsp from 'node:fs/promises'

const MAX_RECENT_ARCHIVE = 5
const MAX_ACTIVE_PROJECTS = 5
const MAX_ACTIVE_KSO = 5
const MAX_RECENT_ACTIVITY = 8
const MAX_ACTION_QUEUE = 8
const KSO_EXPIRY_WINDOW_DAYS = 14

/**
 * Mengecek apakah string tanggal YYYY-MM-DD berada dalam rentang [0..windowDays] hari dari nowMs.
 */
export function isDateWithinDays(dateStr, windowDays = KSO_EXPIRY_WINDOW_DAYS, nowMs = Date.now()) {
  const raw = String(dateStr || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false
  const targetMs = Date.parse(`${raw}T23:59:59Z`)
  if (!Number.isFinite(targetMs)) return false
  const diffDays = (targetMs - nowMs) / (24 * 60 * 60 * 1000)
  return diffDays >= -1 && diffDays <= windowDays
}

/**
 * Menyaring dan memformat log aktivitas sesuai RBAC & tenant perusahaan aktif.
 */
export function sanitizeDashboardActivity(rows, { activeCompanyId, username, canManage, limit = MAX_RECENT_ACTIVITY }) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || MAX_RECENT_ACTIVITY))
  const normUser = String(username || '').trim().toLowerCase()
  const normComp = String(activeCompanyId || '').trim().toLowerCase()
  if (!normComp) return []

  const out = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const rowComp = String(row.company_id ?? row.companyId ?? 'system').trim().toLowerCase()
    if (rowComp !== normComp) continue
    const actor = String(row.actor || '').trim()
    if (!canManage && actor.toLowerCase() !== normUser) continue
    out.push({
      id: String(row.client_id || row.id || ''),
      timestamp: row.created_at
        ? new Date(row.created_at).toISOString()
        : String(row.timestamp || ''),
      actor,
      role: String(row.role || ''),
      category: String(row.category || 'sistem'),
      action: String(row.action || 'Aktivitas'),
      detail: String(row.detail || '').slice(0, 220),
    })
    if (out.length >= safeLimit) break
  }
  return out
}

/**
 * Menentukan apakah user berwenang menyetujui peminjaman KSO tertentu berdasarkan membership perusahaan pemilik.
 */
export function canUserApproveKsoLoan(loan, { memberships }) {
  if (!loan || loan.status !== 'pending') return false
  const ownerId = String(loan.owner_company_id ?? loan.ownerCompanyId ?? '').trim().toLowerCase()
  const mem = (Array.isArray(memberships) ? memberships : []).find(
    (m) => String(m.companyId || '').toLowerCase() === ownerId
  )
  return mem?.effectiveRole === 'admin'
}

export function createDashboardModule(ctx) {
  async function readFileActivityLogs() {
    if (!ctx.activityLogsFile) return []
    try {
      const raw = await fsp.readFile(ctx.activityLogsFile, 'utf8')
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  async function buildSummary(req, identity, preResolvedCompanyCtx = null) {
    const companyCtx = preResolvedCompanyCtx || (await ctx.resolveRequestCompanyContext(req, identity))
    if (companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      const err = new Error('Forbidden: akses perusahaan tidak sah.')
      err.statusCode = 403
      err.code = 'TENANT_ACCESS_DENIED'
      throw err
    }
    const activeCompanyId = companyCtx.activeCompanyId
    const isDev = identity.role === 'dev'
    const canManage = companyCtx.effectiveRole === 'admin'
    const dbPool = ctx.getDbPool()
    const storageMode = dbPool ? 'postgres' : 'file'

    const devSystemStrip = isDev
      ? {
          storage: storageMode,
          templates: ctx.getStorageModes().templates,
          pdfEngine: ctx.getStorageModes().pdfEngine,
          targetPage: 'dev-console',
        }
      : null

    if (!dbPool) {
      const fileLogs = await readFileActivityLogs()
      const recentActivity = sanitizeDashboardActivity(fileLogs, {
        activeCompanyId,
        username: identity.username,
        canManage,
      })

      return {
        ok: true,
        generatedAt: new Date().toISOString(),
        storageMode,
        company: {
          id: companyCtx.activeCompanyId,
          code: companyCtx.activeCompanyCode,
          name: companyCtx.activeCompanyName,
        },
        actor: {
          username: identity.username,
          baseRole: companyCtx.baseRole,
          effectiveRole: companyCtx.effectiveRole,
          canManage,
          isDev,
          elevatedUntil: companyCtx.elevatedUntil || null,
        },
        kpi: {
          employees: { total: 0, active: 0, leave: 0, inactive: 0, ksoBorrowedIn: 0, ksoLoanedOut: 0 },
          projects: { total: 0, active: 0, completed: 0, other: 0 },
          archive: { total: 0, recent7Days: 0 },
          approvals: {
            pendingTotal: 0,
            pendingArchiveIncoming: 0,
            pendingKso: 0,
            pendingJit: 0,
            myPendingTotal: 0,
            myPendingArchive: 0,
            myPendingJit: 0,
          },
        },
        actionQueue: [],
        recentArchive: [],
        activeProjects: [],
        activeKsoLoans: [],
        recentActivity,
        devSystemStrip,
      }
    }

    // 1. KPI Pegawai (terisolasi tenant sesuai aturan GET /api/employees)
    const empScopeWhere = `(pool_scope = 'shared' or home_company_id is null or home_company_id = $1 or exists (select 1 from employee_loans el where el.employee_id = employees.id and el.borrower_company_id = $1 and el.status = 'approved'))`
    const [
      empAggRes,
      ksoCountsRes,
      projAggRes,
      activeProjRes,
      archiveAggRes,
      recentArchiveRes,
      incomingArchiveReqRes,
      myArchiveReqRes,
      ksoPendingRes,
      ksoActiveRes,
      jitPendingRes,
      myJitPendingRes,
      activityRes,
    ] = await Promise.all([
      dbPool.query(
        `select
           count(*)::int as total,
           count(*) filter (where status = 'Aktif')::int as active,
           count(*) filter (where status = 'Cuti')::int as leave_count,
           count(*) filter (where status not in ('Aktif', 'Cuti'))::int as inactive
         from employees
        where ${empScopeWhere}`,
        [activeCompanyId]
      ),
      dbPool.query(
        `select
           count(*) filter (where borrower_company_id = $1 and status = 'approved')::int as borrowed_in,
           count(*) filter (where owner_company_id = $1 and status = 'approved')::int as loaned_out
         from employee_loans`,
        [activeCompanyId]
      ),
      dbPool.query(
        `select
           count(*)::int as total,
           count(*) filter (where status = 'Berjalan')::int as active,
           count(*) filter (where status = 'Selesai')::int as completed
         from projects
        where company_id = $1 or company_id = 'shared'`,
        [activeCompanyId]
      ),
      dbPool.query(
        `select id, kode, nama, pic, periode, progres, status, company_id
           from projects
          where company_id = $1 or company_id = 'shared'
          order by
            case when status = 'Berjalan' then 0 when status = 'Tertunda' then 1 else 2 end,
            id desc
          limit $2`,
        [activeCompanyId, MAX_ACTIVE_PROJECTS]
      ),
      dbPool.query(
        `select
           count(*)::int as total,
           count(*) filter (where created_at >= now() - interval '7 days')::int as recent_7d
         from archive_documents
        where company_id = $1 or company_id = 'shared'`,
        [activeCompanyId]
      ),
      dbPool.query(
        `select d.id, d.title, d.doc_type, d.file_name, d.author_username, d.author_name,
                d.company_id, coalesce(c.code, upper(d.company_id)) as company_code,
                d.file_size, d.updated_at
           from archive_documents d
           left join companies c on c.id = d.company_id
          where d.company_id = $1 or d.company_id = 'shared'
          order by d.updated_at desc, d.created_at desc
          limit $2`,
        [activeCompanyId, MAX_RECENT_ARCHIVE]
      ),
      dbPool.query(
        `select r.id, r.document_id, r.requester_username, r.requester_name, r.note, r.created_at,
                d.title as document_title
           from archive_requests r
           join archive_documents d on d.id = r.document_id
          where r.status = 'pending'
            and lower(d.author_username) = lower($1)
            and (d.company_id = $2 or d.company_id = 'shared')
          order by r.created_at desc
          limit 20`,
        [identity.username, activeCompanyId]
      ),
      dbPool.query(
        `select count(*)::int as cnt
           from archive_requests r
           join archive_documents d on d.id = r.document_id
          where r.status = 'pending'
            and lower(r.requester_username) = lower($1)
            and (d.company_id = $2 or d.company_id = 'shared')`,
        [identity.username, activeCompanyId]
      ),
      dbPool.query(
        `select l.id, l.employee_id, l.owner_company_id, l.borrower_company_id, l.project_name,
                l.status, l.requested_by, l.created_at,
                e.nama as employee_name, co.code as owner_code, cb.code as borrower_code
           from employee_loans l
           join employees e on e.id = l.employee_id
           join companies co on co.id = l.owner_company_id
           join companies cb on cb.id = l.borrower_company_id
          where l.status = 'pending'
            and l.owner_company_id = $1
          order by l.created_at desc
          limit 25`,
        [activeCompanyId]
      ),
      dbPool.query(
        `select l.id, l.owner_company_id, l.borrower_company_id, l.project_name,
                l.start_date, l.end_date, e.nama as employee_name, e.jabatan as employee_jabatan,
                co.code as owner_code, cb.code as borrower_code
           from employee_loans l
           join employees e on e.id = l.employee_id
           join companies co on co.id = l.owner_company_id
           join companies cb on cb.id = l.borrower_company_id
          where l.status = 'approved'
            and (l.owner_company_id = $1 or l.borrower_company_id = $1)
          order by l.created_at desc
          limit 25`,
        [activeCompanyId]
      ),
      isDev
        ? dbPool.query(
            `select r.id, r.username, r.company_id, r.requested_minutes, r.reason, r.created_at,
                    a.nama_lengkap, c.code as company_code
               from role_elevation_requests r
               join accounts a on a.username = r.username
               join companies c on c.id = r.company_id
              where r.status = 'pending'
                and r.company_id = $1
              order by r.created_at desc
              limit 15`,
            [activeCompanyId]
          )
        : Promise.resolve({ rows: [] }),
      dbPool.query(
        `select count(*)::int as cnt
           from role_elevation_requests
          where status = 'pending'
            and lower(username) = lower($1)
            and company_id = $2`,
        [identity.username, activeCompanyId]
      ),
      canManage
        ? dbPool.query(
            `select id, client_id, created_at, actor, role, category, action, detail, company_id
               from activity_logs
              where company_id = $1
              order by created_at desc
              limit $2`,
            [activeCompanyId, MAX_RECENT_ACTIVITY]
          )
        : dbPool.query(
            `select id, client_id, created_at, actor, role, category, action, detail, company_id
               from activity_logs
              where company_id = $1
                and lower(actor) = lower($2)
              order by created_at desc
              limit $3`,
            [activeCompanyId, identity.username, MAX_RECENT_ACTIVITY]
          ),
    ])

    const empAgg = empAggRes.rows[0] || {}
    const ksoCounts = ksoCountsRes.rows[0] || {}
    const projAgg = projAggRes.rows[0] || {}
    const archiveAgg = archiveAggRes.rows[0] || {}

    const actionableKsoRows = ksoPendingRes.rows.filter((loan) =>
      canUserApproveKsoLoan(loan, { isDev, memberships: companyCtx.memberships })
    )

    const pendingArchiveIncoming = incomingArchiveReqRes.rows.length
    const pendingKso = actionableKsoRows.length
    const pendingJit = jitPendingRes.rows.length
    const pendingTotal = pendingArchiveIncoming + pendingKso + pendingJit

    const myPendingArchive = Number(myArchiveReqRes.rows[0]?.cnt || 0)
    const myPendingJit = Number(myJitPendingRes.rows[0]?.cnt || 0)
    const myPendingTotal = myPendingArchive + myPendingJit

    const actionQueue = []

    for (const r of incomingArchiveReqRes.rows) {
      actionQueue.push({
        id: `arc-${r.id}`,
        kind: 'archive_request',
        badge: 'Akses Arsip',
        title: `Permintaan akses: ${r.document_title}`,
        subtitle: `Diajukan oleh ${r.requester_name || r.requester_username}${r.note ? ` — "${String(r.note).slice(0, 80)}"` : ''}`,
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
        targetPage: 'arsip',
      })
    }

    for (const l of actionableKsoRows) {
      actionQueue.push({
        id: `kso-${l.id}`,
        kind: 'kso_loan',
        badge: 'KSO',
        title: `Peminjaman ${l.employee_name} (${l.owner_code} → ${l.borrower_code})`,
        subtitle: `Proyek: ${l.project_name} · Diajukan @${l.requested_by}`,
        createdAt: l.created_at ? new Date(l.created_at).toISOString() : '',
        targetPage: 'pegawai',
      })
    }

    for (const j of jitPendingRes.rows) {
      actionQueue.push({
        id: `jit-${j.id}`,
        kind: 'jit_elevation',
        badge: 'Admin Sementara',
        title: `Permintaan JIT ${j.nama_lengkap || j.username} (${j.company_code})`,
        subtitle: `${j.requested_minutes} menit${j.reason ? ` — ${String(j.reason).slice(0, 80)}` : ''}`,
        createdAt: j.created_at ? new Date(j.created_at).toISOString() : '',
        targetPage: 'keamanan-auth',
      })
    }

    for (const l of ksoActiveRes.rows) {
      if (isDateWithinDays(l.end_date)) {
        actionQueue.push({
          id: `kso-exp-${l.id}`,
          kind: 'kso_expiring',
          badge: 'KSO Segera Berakhir',
          title: `Masa pinjam ${l.employee_name} berakhir ${l.end_date}`,
          subtitle: `${l.owner_code} → ${l.borrower_code} · Proyek ${l.project_name}`,
          createdAt: l.end_date,
          targetPage: 'pegawai',
        })
      }
    }

    actionQueue.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))

    const projTotal = Number(projAgg.total || 0)
    const projActive = Number(projAgg.active || 0)
    const projCompleted = Number(projAgg.completed || 0)

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      storageMode,
      company: {
        id: companyCtx.activeCompanyId,
        code: companyCtx.activeCompanyCode,
        name: companyCtx.activeCompanyName,
      },
      actor: {
        username: identity.username,
        baseRole: companyCtx.baseRole,
        effectiveRole: companyCtx.effectiveRole,
        canManage,
        isDev,
        elevatedUntil: companyCtx.elevatedUntil || null,
      },
      kpi: {
        employees: {
          total: Number(empAgg.total || 0),
          active: Number(empAgg.active || 0),
          leave: Number(empAgg.leave_count || 0),
          inactive: Number(empAgg.inactive || 0),
          ksoBorrowedIn: Number(ksoCounts.borrowed_in || 0),
          ksoLoanedOut: Number(ksoCounts.loaned_out || 0),
        },
        projects: {
          total: projTotal,
          active: projActive,
          completed: projCompleted,
          other: Math.max(0, projTotal - projActive - projCompleted),
        },
        archive: {
          total: Number(archiveAgg.total || 0),
          recent7Days: Number(archiveAgg.recent_7d || 0),
        },
        approvals: {
          pendingTotal,
          pendingArchiveIncoming,
          pendingKso,
          pendingJit,
          myPendingTotal,
          myPendingArchive,
          myPendingJit,
        },
      },
      actionQueue: actionQueue.slice(0, MAX_ACTION_QUEUE),
      recentArchive: recentArchiveRes.rows.map((d) => ({
        id: d.id,
        title: d.title,
        docType: d.doc_type,
        fileName: d.file_name,
        authorUsername: d.author_username,
        authorName: d.author_name,
        companyCode: d.company_code,
        fileSize: Number(d.file_size || 0),
        updatedAt: d.updated_at ? new Date(d.updated_at).toISOString() : '',
      })),
      activeProjects: activeProjRes.rows.map((p) => ({
        id: p.id,
        kode: p.kode || '',
        nama: p.nama,
        pic: p.pic || '-',
        periode: p.periode || '-',
        progres: Number(p.progres || 0),
        status: p.status || 'Berjalan',
        companyId: p.company_id || activeCompanyId,
      })),
      activeKsoLoans: ksoActiveRes.rows.slice(0, MAX_ACTIVE_KSO).map((l) => ({
        id: l.id,
        employeeName: l.employee_name,
        employeeJabatan: l.employee_jabatan || '',
        ownerCode: l.owner_code,
        borrowerCode: l.borrower_code,
        direction: l.borrower_company_id === activeCompanyId ? 'in' : 'out',
        projectName: l.project_name,
        startDate: l.start_date || '',
        endDate: l.end_date || '',
      })),
      recentActivity: sanitizeDashboardActivity(activityRes.rows, {
        activeCompanyId,
        username: identity.username,
        canManage,
      }),
      devSystemStrip,
    }
  }

  async function handle(req, res, pathname) {
    if (pathname !== '/api/dashboard/summary') return false

    const identity = await ctx.requireIdentity(req, res)
    if (!identity) return true

    if (req.method !== 'GET') {
      ctx.sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/dashboard/summary' })
      return true
    }

    const companyCtx = await ctx.resolveRequestCompanyContext(req, identity)
    if (companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      ctx.sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return true
    }

    const payload = await buildSummary(req, identity, companyCtx)
    ctx.sendJson(res, 200, payload)
    return true
  }

  return {
    handle,
    buildSummary,
  }
}
