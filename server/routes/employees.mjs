import crypto from 'node:crypto'
import { canMutateCompanyEmployee, canResolveKsoLoanAction, hasTenantRoleAccess } from '../security.mjs'
import { safeDecodeUriComponent } from '../ooxmlGuard.mjs'
import { parsePaginationParams } from '../apiResponse.mjs'
import { isPdfBuffer } from '../pdfCloudAdapters.mjs'
import { extractEmployeeFieldsFromPdfWithGemini } from '../dev/aiLab.mjs'

const WA_PII_KEY_RE = /^(no_?wa|whatsapp|wa|no_?hp|hp|telepon|telp|phone|nomor_?wa|nomor_?hp|kontak_?wa)$/i

function sanitizeEmployeePlaceholdersForRole(placeholders, allowSensitivePii) {
  if (!placeholders || typeof placeholders !== 'object' || Array.isArray(placeholders)) return {}
  if (allowSensitivePii) return placeholders
  const out = {}
  for (const [k, v] of Object.entries(placeholders)) {
    if (WA_PII_KEY_RE.test(String(k).trim())) continue
    out[k] = v
  }
  return out
}
function resolveValidatedHomeCompanyId(rawHomeCompanyId, { companyCtx, activeCompanyId, defaultWhenOmitted }) {
  if (rawHomeCompanyId === undefined) {
    return { ok: true, value: defaultWhenOmitted }
  }
  if (rawHomeCompanyId === '' || rawHomeCompanyId === null) {
    return { ok: true, value: null }
  }
  const requestedCo = String(rawHomeCompanyId).trim().toLowerCase()
  if (!requestedCo) {
    return { ok: true, value: null }
  }
  const memberships = Array.isArray(companyCtx?.memberships) ? companyCtx.memberships : null
  const hasAdminOnTarget = memberships
    ? memberships.some(
        (m) =>
          String(m?.companyId || '').trim().toLowerCase() === requestedCo &&
          ['dev', 'admin'].includes(String(m?.effectiveRole || '').trim().toLowerCase())
      )
    : requestedCo === String(activeCompanyId || '').trim().toLowerCase() &&
      hasTenantRoleAccess(companyCtx, ['dev', 'admin'])
  if (!hasAdminOnTarget) {
    return { ok: false }
  }
  return { ok: true, value: requestedCo }
}

export function mapRowToEmployee(row, activeLoan = null) {
  const ph = row.placeholders && typeof row.placeholders === 'object' ? row.placeholders : {}
  return {
    id: row.id,
    kodeUnik: row.kode_unik,
    nama: row.nama,
    nip: row.nip,
    jabatan: row.jabatan,
    unit: row.unit,
    status: row.status,
    skk: row.skk ?? undefined,
    templateUrl: row.template_url ?? undefined,
    homeCompanyId: row.home_company_id ?? null,
    poolScope: row.pool_scope || 'shared',
    mobilizationStatus: row.mobilization_status || 'tersedia',
    activeLoan: activeLoan || undefined,
    placeholders: {
      ...ph,
      kode_unik: ph.kode_unik || row.kode_unik,
      nama: ph.nama || row.nama,
      nip: ph.nip || row.nip,
      jabatan: ph.jabatan || row.jabatan,
      unit: ph.unit || row.unit,
      status_pegawai: ph.status_pegawai || row.status,
    },
  }
}

export function createEmployeesRoutes({
  getDbPool,
  requireIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
}) {
  async function handle(req, res, pathname, parsedUrl) {
    const identity = await requireIdentity(req, res)
    if (!identity) return true

    const dbPool = getDbPool()
    if (!dbPool) {
      sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
      return true
    }

    const companyCtx = await resolveRequestCompanyContext(req, identity)
    if (companyCtx.invalidRequestedCompany || !companyCtx.activeCompanyId) {
      sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
      return true
    }
    const activeCompanyId = companyCtx.activeCompanyId
    const canWrite = ['dev', 'admin'].includes(companyCtx.effectiveRole)

    // ----- Ekstraksi PDF Tenaga Ahli via Gemini Vision AI (POST /api/employees/extract-pdf) -----
    if (req.method === 'POST' && pathname === '/api/employees/extract-pdf') {
      if (!canWrite) {
        sendJson(res, 403, { error: 'Forbidden: hanya admin/dev yang dapat mengekstrak data pegawai.' })
        return true
      }
      let rawBuf
      try {
        rawBuf = await readRawBody(req, 15 * 1024 * 1024)
      } catch (err) {
        sendJson(res, 413, {
          ok: false,
          fallback: true,
          error: err instanceof Error ? err.message : 'Ukuran berkas PDF melebihi batas 15 MB.',
        })
        return true
      }
      if (!isPdfBuffer(rawBuf)) {
        sendJson(res, 400, {
          ok: false,
          fallback: false,
          error: 'Berkas yang diunggah bukan file PDF yang valid.',
        })
        return true
      }
      const result = await extractEmployeeFieldsFromPdfWithGemini(rawBuf)
      if (!result.ok) {
        sendJson(res, result.status || 503, {
          ok: false,
          fallback: Boolean(result.fallback),
          model: result.model || '',
          error: result.error || 'Gemini Vision tidak tersedia.',
        })
        return true
      }
      sendJson(res, 200, {
        ok: true,
        engine: 'gemini-vision',
        model: result.model,
        latencyMs: result.latencyMs,
        placeholders: result.placeholders,
      })
      return true
    }

    // ----- Tahap 3: Peminjaman Tenaga Ahli KSO (/api/employees/loans*) -----
    if (pathname === '/api/employees/loans' || pathname.startsWith('/api/employees/loans/')) {
      if (req.method === 'GET' && pathname === '/api/employees/loans') {
        const { rows: loanRows } = await dbPool.query(
          `select l.*, e.nama as employee_name, e.jabatan as employee_jabatan,
                  co.code as owner_code, co.name as owner_name,
                  cb.code as borrower_code, cb.name as borrower_name
             from employee_loans l
             join employees e on e.id = l.employee_id
             join companies co on co.id = l.owner_company_id
             join companies cb on cb.id = l.borrower_company_id
            where l.owner_company_id = any($1::text[])
               or l.borrower_company_id = any($1::text[])
            order by l.created_at desc
            limit 200`,
          [companyCtx.accessibleCompanyIds]
        )

        const borrowableRows = canWrite
          ? (
              await dbPool.query(
                `select e.id, e.nama, e.jabatan, e.home_company_id, e.pool_scope, c.code as owner_code, c.name as owner_name
                   from employees e
                   left join companies c on c.id = e.home_company_id
                  where e.home_company_id is not null
                    and e.home_company_id <> $1
                    and (e.pool_scope is null or lower(e.pool_scope) = 'shared')
                  order by e.nama asc`,
                [activeCompanyId]
              )
            ).rows
          : []

        sendJson(res, 200, {
          ok: true,
          activeCompanyId,
          loans: loanRows.map((r) => ({
            id: r.id,
            employeeId: r.employee_id,
            employeeName: r.employee_name,
            employeeJabatan: r.employee_jabatan,
            ownerCompanyId: r.owner_company_id,
            ownerCode: r.owner_code,
            ownerName: r.owner_name,
            borrowerCompanyId: r.borrower_company_id,
            borrowerCode: r.borrower_code,
            borrowerName: r.borrower_name,
            projectName: r.project_name,
            startDate: r.start_date,
            endDate: r.end_date,
            approvalMode: r.approval_mode,
            directNote: r.direct_note,
            status: r.status,
            requestedBy: r.requested_by,
            approvedBy: r.approved_by,
            createdAt: r.created_at,
            resolvedAt: r.resolved_at,
          })),
          borrowableEmployees: borrowableRows.map((b) => ({
            id: b.id,
            nama: b.nama,
            jabatan: b.jabatan,
            ownerCompanyId: b.home_company_id,
            ownerCode: b.owner_code || String(b.home_company_id || '').toUpperCase(),
            ownerName: b.owner_name || b.home_company_id,
            poolScope: b.pool_scope || 'shared',
          })),
        })
        return true
      }

      if (!canWrite) {
        sendJson(res, 403, { error: 'Forbidden: hanya DEV atau Admin yang dapat mengelola peminjaman tenaga ahli KSO.' })
        return true
      }

      if (req.method === 'POST' && pathname === '/api/employees/loans') {
        const raw = await readRawBody(req, 64 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const employeeId = Number(body.employeeId)
        const projectName = String(body.projectName || '').trim().slice(0, 200)
        const startDate = String(body.startDate || '').trim().slice(0, 40)
        const endDate = String(body.endDate || '').trim().slice(0, 40)
        const approvalMode = body.approvalMode === 'direct' ? 'direct' : 'request'
        const directNote = String(body.directNote || '').trim().slice(0, 400)

        if (!Number.isFinite(employeeId) || employeeId <= 0) {
          sendJson(res, 400, { error: 'Tenaga ahli yang dipinjam wajib dipilih.' })
          return true
        }
        if (!projectName) {
          sendJson(res, 400, { error: 'Nama proyek KSO wajib diisi.' })
          return true
        }
        if (approvalMode === 'direct' && !directNote) {
          sendJson(res, 400, {
            error: 'Akses langsung wajib menyertakan label keterangan konfirmasi (mis. konfirmasi tatap muka dengan pimpinan).',
          })
          return true
        }

        const { rows: empRows } = await dbPool.query(
          'select id, nama, home_company_id, pool_scope from employees where id = $1 limit 1',
          [employeeId]
        )
        if (empRows.length === 0) {
          sendJson(res, 404, { error: 'Data tenaga ahli tidak ditemukan.' })
          return true
        }
        if (empRows[0].pool_scope && String(empRows[0].pool_scope).toLowerCase() !== 'shared') {
          sendJson(res, 403, {
            error: 'Forbidden: tenaga ahli ini tidak termasuk dalam pool bersama (shared) KSO.',
            code: 'FORBIDDEN',
          })
          return true
        }
        const ownerCompanyId = String(empRows[0].home_company_id || '').trim().toLowerCase()
        if (!ownerCompanyId) {
          sendJson(res, 400, {
            error: 'Tenaga ahli independen (tanpa perusahaan asal) tidak menggunakan mekanisme peminjaman KSO antar perusahaan.',
          })
          return true
        }
        if (ownerCompanyId === activeCompanyId) {
          sendJson(res, 400, { error: 'Tenaga ahli ini sudah berasal dari perusahaan yang sedang aktif.' })
          return true
        }
        if (approvalMode === 'direct') {
          const ownerMembership = (companyCtx.memberships || []).find((m) => m.companyId === ownerCompanyId)
          if (ownerMembership?.effectiveRole !== 'admin') {
            sendJson(res, 403, {
              error:
                'Forbidden: akses langsung (direct) hanya diizinkan bagi Admin perusahaan pemilik tenaga ahli. Gunakan mode request.',
              code: 'FORBIDDEN',
            })
            return true
          }
        }

        const { rows: dupLoan } = await dbPool.query(
          `select id, status from employee_loans
            where employee_id = $1
              and borrower_company_id = $2
              and status in ('pending', 'approved')
            limit 1`,
          [employeeId, activeCompanyId]
        )
        if (dupLoan.length > 0) {
          sendJson(res, 409, {
            error:
              dupLoan[0].status === 'approved'
                ? 'Tenaga ahli ini sedang aktif dipinjam oleh perusahaan Anda.'
                : 'Sudah ada permintaan peminjaman KSO yang masih menunggu persetujuan untuk tenaga ahli ini.',
          })
          return true
        }

        const id = crypto.randomUUID()
        const status = approvalMode === 'direct' ? 'approved' : 'pending'
        const approvedBy = approvalMode === 'direct' ? identity.username : null
        const resolvedAt = approvalMode === 'direct' ? new Date().toISOString() : null

        let rows
        try {
          const result = await dbPool.query(
            `insert into employee_loans
              (id, employee_id, owner_company_id, borrower_company_id, project_name, start_date, end_date,
               approval_mode, direct_note, status, requested_by, approved_by, resolved_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             returning *`,
            [
              id,
              employeeId,
              ownerCompanyId,
              activeCompanyId,
              projectName,
              startDate,
              endDate,
              approvalMode,
              directNote,
              status,
              identity.username,
              approvedBy,
              resolvedAt,
            ]
          )
          rows = result.rows
        } catch (err) {
          if (err?.code === '23503') {
            sendJson(res, 400, { error: 'Perusahaan asal atau tujuan tenaga ahli tidak valid.' })
            return true
          }
          throw err
        }
        sendJson(res, 201, { ok: true, loan: rows[0] })
        return true
      }

      const loanIdMatch = pathname.match(/^\/api\/employees\/loans\/([^/]+)$/)
      if (loanIdMatch && req.method === 'PATCH') {
        const decodedLoan = safeDecodeUriComponent(loanIdMatch[1])
        if (!decodedLoan.ok) {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'ID peminjaman pada URL tidak valid.' })
          return true
        }
        const loanId = decodedLoan.value
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const action = String(body.action || '').trim().toLowerCase()
        if (!['approve', 'reject', 'return'].includes(action)) {
          sendJson(res, 400, { error: 'Aksi tidak valid (approve, reject, return).' })
          return true
        }

        const { rows: found } = await dbPool.query('select * from employee_loans where id = $1 limit 1', [loanId])
        if (found.length === 0) {
          sendJson(res, 404, { error: 'Data peminjaman KSO tidak ditemukan.' })
          return true
        }
        const loan = found[0]
        const ownerMembership = companyCtx.memberships.find((m) => m.companyId === loan.owner_company_id)
        const borrowerMembership = companyCtx.memberships.find((m) => m.companyId === loan.borrower_company_id)
        const allowedLoanAction = canResolveKsoLoanAction({
          action,
          ownerEffectiveRole: ownerMembership?.effectiveRole,
          borrowerEffectiveRole: borrowerMembership?.effectiveRole,
          requestedBy: loan.requested_by,
          actorUsername: identity.username,
        })

        if (!allowedLoanAction) {
          sendJson(res, 403, {
            error:
              action === 'return'
                ? 'Forbidden: hanya Admin perusahaan pemilik atau peminjam yang dapat menyelesaikan pinjaman KSO.'
                : 'Hanya Admin perusahaan pemilik tenaga ahli (atau DEV) yang dapat menyetujui/menolak.',
          })
          return true
        }

        const requiredCurrentStatus = action === 'return' ? 'approved' : 'pending'
        if (loan.status !== requiredCurrentStatus) {
          sendJson(res, 409, {
            ok: false,
            code: 'INVALID_STATE_TRANSITION',
            error: `Peminjaman KSO berstatus '${loan.status}' tidak dapat diubah dengan aksi '${action}' (wajib '${requiredCurrentStatus}').`,
          })
          return true
        }

        const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'returned'
        const { rows: updated } = await dbPool.query(
          `update employee_loans
              set status = $1,
                  approved_by = case when $1 in ('approved', 'rejected') then $2 else approved_by end,
                  resolved_at = now()
            where id = $3 and status = $4
            returning *`,
          [nextStatus, identity.username, loanId, requiredCurrentStatus]
        )
        if (updated.length === 0) {
          sendJson(res, 409, {
            ok: false,
            code: 'INVALID_STATE_TRANSITION',
            error: 'Status peminjaman KSO telah berubah secara bersamaan. Muat ulang data dan coba lagi.',
          })
          return true
        }
        sendJson(res, 200, { ok: true, loan: updated[0] })
        return true
      }
    }

    if (req.method === 'GET' && pathname === '/api/employees') {
      const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase()
      const status = String(parsedUrl.searchParams.get('status') || '').trim()
      const conditions = [
        `(pool_scope = 'shared' or home_company_id is null or home_company_id = $1 or exists (select 1 from employee_loans el where el.employee_id = employees.id and el.borrower_company_id = $1 and el.status = 'approved'))`,
      ]
      const params = [activeCompanyId]

      if (['Aktif', 'Cuti', 'Nonaktif'].includes(status)) {
        params.push(status)
        conditions.push(`status = $${params.length}`)
      }
      if (q) {
        params.push(`%${q}%`)
        const idx = params.length
        conditions.push(
          `(lower(kode_unik) like $${idx} or lower(nama) like $${idx} or lower(nip) like $${idx} or lower(jabatan) like $${idx} or lower(unit) like $${idx} or lower(coalesce(skk, '')) like $${idx} or lower(placeholders::text) like $${idx})`
        )
      }

      const whereSql = `where ${conditions.join(' and ')}`
      const pagination = parsePaginationParams(parsedUrl?.searchParams)
      let totalCount = null
      let rows
      if (pagination.enabled) {
        const countRes = await dbPool.query(`select count(*)::int as total from employees ${whereSql}`, params)
        totalCount = Number(countRes.rows?.[0]?.total || 0)
        const pagedParams = [...params, pagination.limit, pagination.offset]
        const listRes = await dbPool.query(
          `select * from employees ${whereSql} order by id asc limit $${pagedParams.length - 1} offset $${pagedParams.length}`,
          pagedParams
        )
        rows = listRes.rows
      } else {
        const listRes = await dbPool.query(`select * from employees ${whereSql} order by id asc`, params)
        rows = listRes.rows
      }

      const activeLoanMap = new Map()
      try {
        const { rows: activeLoans } = await dbPool.query(
          `select l.*, c.code as owner_code
             from employee_loans l
             join companies c on c.id = l.owner_company_id
            where l.borrower_company_id = $1 and l.status = 'approved'
            order by l.created_at desc`,
          [activeCompanyId]
        )
        for (const l of activeLoans) {
          if (!activeLoanMap.has(l.employee_id)) {
            activeLoanMap.set(l.employee_id, {
              id: l.id,
              ownerCompanyId: l.owner_company_id,
              ownerCode: l.owner_code,
              projectName: l.project_name,
              approvalMode: l.approval_mode,
              directNote: l.direct_note,
            })
          }
        }
      } catch {
        // Abaikan
      }

      let ownEmployeeId = null
      if (!canWrite && identity?.username) {
        try {
          const { rows: ownRows } = await dbPool.query(
            'select employee_id from account_employees where username = $1 limit 1',
            [String(identity.username).trim().toLowerCase()]
          )
          if (ownRows?.[0]?.employee_id) ownEmployeeId = Number(ownRows[0].employee_id)
        } catch {
          // Fail-closed: tidak membuka PII WA
        }
      }

      sendJson(res, 200, {
        ok: true,
        activeCompanyId,
        ...(pagination.enabled
          ? { pagination: { page: pagination.page, limit: pagination.limit, total: totalCount } }
          : {}),
        employees: rows.map((r) => {
          const mapped = mapRowToEmployee(r, activeLoanMap.get(r.id) || null)
          const allowPii = canWrite || (ownEmployeeId !== null && Number(r.id) === ownEmployeeId)
          return {
            ...mapped,
            placeholders: sanitizeEmployeePlaceholdersForRole(mapped.placeholders, allowPii),
          }
        }),
      })
      return true
    }

    if (req.method !== 'GET' && !canWrite) {
      sendJson(res, 403, { error: 'Forbidden: hanya DEV atau Admin pada perusahaan aktif yang dapat mengubah data pegawai.' })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/employees') {
      const raw = await readRawBody(req, 512 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const ph = body.placeholders && typeof body.placeholders === 'object' ? body.placeholders : {}
      const kodeUnik = String(body.kodeUnik || ph.kode_unik || `TA-${Date.now().toString().slice(-6)}`).trim().slice(0, 32)
      const nama = String(body.nama || ph.nama || '').trim().slice(0, 200)
      if (!nama) {
        sendJson(res, 400, { error: 'Nama pegawai wajib diisi.' })
        return true
      }

      const nip = String(body.nip || ph.nip || kodeUnik).trim().slice(0, 100)
      const jabatan = String(body.jabatan || ph.jabatan || 'Tenaga Ahli').trim().slice(0, 150)
      const unit = String(body.unit || ph.unit || 'Umum').trim().slice(0, 150)
      const rawStatus = String(body.status || ph.status_pegawai || 'Aktif').trim()
      const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
      const skk = body.skk ? String(body.skk).trim() : null
      const templateUrl = body.templateUrl ? String(body.templateUrl).trim() : null
      const homeCompanyRes = resolveValidatedHomeCompanyId(body.homeCompanyId, {
        companyCtx,
        activeCompanyId,
        defaultWhenOmitted: activeCompanyId,
      })
      if (!homeCompanyRes.ok) {
        sendJson(res, 403, {
          error: 'Forbidden: Anda tidak memiliki akses Admin pada perusahaan asal (homeCompanyId) yang dipilih.',
          code: 'TENANT_ACCESS_DENIED',
        })
        return true
      }
      const homeCompanyId = homeCompanyRes.value
      const poolScope = body.poolScope === 'private' ? 'private' : 'shared'
      const mergedPh = { ...ph, kode_unik: kodeUnik, nama, nip, jabatan, unit, status_pegawai: status }

      try {
        const { rows } = await dbPool.query(
          `insert into employees (kode_unik, nama, nip, jabatan, unit, status, skk, template_url, home_company_id, pool_scope, placeholders)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
           returning *`,
          [kodeUnik, nama, nip, jabatan, unit, status, skk, templateUrl, homeCompanyId, poolScope, JSON.stringify(mergedPh)]
        )
        sendJson(res, 201, { ok: true, employee: mapRowToEmployee(rows[0]) })
      } catch (err) {
        if (err?.code === '23505') {
          sendJson(res, 409, { error: 'Kode unik pegawai sudah digunakan.' })
          return true
        }
        if (err?.code === '22001') {
          sendJson(res, 400, { error: 'Panjang teks melebihi batas kolom database.' })
          return true
        }
        throw err
      }
      return true
    }

    if (req.method === 'POST' && pathname === '/api/employees/bulk-import') {
      const raw = await readRawBody(req, 5 * 1024 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const items = Array.isArray(body.employees) ? body.employees : []
      if (items.length > 500) {
        sendJson(res, 400, {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: 'Maksimal 500 data tenaga ahli per sekali bulk-import.',
        })
        return true
      }
      const client = await dbPool.connect()
      try {
        await client.query('begin')
        let count = 0
        for (const item of items) {
          const ph = item?.placeholders && typeof item.placeholders === 'object' ? item.placeholders : {}
          const kodeUnik = String(item?.kodeUnik || ph.kode_unik || '').trim().slice(0, 32)
          const nama = String(item?.nama || ph.nama || '').trim().slice(0, 200)
          if (!kodeUnik || !nama) continue

          const nip = String(item?.nip || ph.nip || kodeUnik).trim().slice(0, 100)
          const jabatan = String(item?.jabatan || ph.jabatan || 'Tenaga Ahli').trim().slice(0, 150)
          const unit = String(item?.unit || ph.unit || 'Umum').trim().slice(0, 150)
          const rawStatus = String(item?.status || ph.status_pegawai || 'Aktif').trim()
          const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
          const skk = item?.skk ? String(item.skk).trim() : null
          const templateUrl = item?.templateUrl ? String(item.templateUrl).trim() : null
          const mergedPh = { ...ph, kode_unik: kodeUnik, nama, nip, jabatan, unit, status_pegawai: status }

          await client.query(
            `insert into employees (kode_unik, nama, nip, jabatan, unit, status, skk, template_url, home_company_id, placeholders)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
             on conflict (kode_unik) do update set
               nama = excluded.nama,
               nip = excluded.nip,
               jabatan = excluded.jabatan,
               unit = excluded.unit,
               status = excluded.status,
               skk = coalesce(excluded.skk, employees.skk),
               template_url = coalesce(excluded.template_url, employees.template_url),
               placeholders = employees.placeholders || excluded.placeholders,
               updated_at = now()
             where employees.home_company_id is null or employees.home_company_id = $9`,
            [kodeUnik, nama, nip, jabatan, unit, status, skk, templateUrl, activeCompanyId, JSON.stringify(mergedPh)]
          )
          count += 1
        }
        await client.query('commit')
        sendJson(res, 200, { ok: true, count })
      } catch (err) {
        await client.query('rollback')
        throw err
      } finally {
        client.release()
      }
      return true
    }

    const idMatch = pathname.match(/^\/api\/employees\/(\d+)$/)
    if (idMatch) {
      const id = Number(idMatch[1])
      // Multi-Tenant IDOR guard: hanya Admin perusahaan asal (atau Independen) yang dapat mengubah/menghapus tanpa bypass global 'dev'
      const { rows: existingEmp } = await dbPool.query(
        'select id, home_company_id from employees where id = $1 limit 1',
        [id]
      )
      if (existingEmp.length === 0) {
        sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
        return true
      }
      const empOwner = existingEmp[0].home_company_id
      if (
        !canMutateCompanyEmployee({
          effectiveRole: companyCtx.effectiveRole,
          employeeHomeCompanyId: empOwner,
          activeCompanyId,
        })
      ) {
        sendJson(res, 403, {
          error: 'Forbidden: tenaga ahli ini berasal dari perusahaan lain (hanya dapat diubah/dihapus dari perusahaan asalnya).',
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 512 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const ph = body.placeholders && typeof body.placeholders === 'object' ? body.placeholders : {}
        const kodeUnik = String(body.kodeUnik || ph.kode_unik || '').trim().slice(0, 32)
        const nama = String(body.nama || ph.nama || '').trim().slice(0, 200)
        const nip = String(body.nip || ph.nip || kodeUnik).trim().slice(0, 100)
        const jabatan = String(body.jabatan || ph.jabatan || 'Tenaga Ahli').trim().slice(0, 150)
        const unit = String(body.unit || ph.unit || 'Umum').trim().slice(0, 150)
        const rawStatus = String(body.status || ph.status_pegawai || 'Aktif').trim()
        const status = ['Aktif', 'Cuti', 'Nonaktif'].includes(rawStatus) ? rawStatus : 'Aktif'
        const skk = body.skk !== undefined ? (body.skk ? String(body.skk).trim() : null) : null
        const templateUrl = body.templateUrl ? String(body.templateUrl).trim() : null
        const homeCompanyRes = resolveValidatedHomeCompanyId(body.homeCompanyId, {
          companyCtx,
          activeCompanyId,
          defaultWhenOmitted: undefined,
        })
        if (!homeCompanyRes.ok) {
          sendJson(res, 403, {
            error: 'Forbidden: Anda tidak memiliki akses Admin pada perusahaan asal (homeCompanyId) yang dipilih.',
            code: 'TENANT_ACCESS_DENIED',
          })
          return true
        }
        const homeCompanyId = homeCompanyRes.value
        const poolScope =
          body.poolScope === 'private' || body.poolScope === 'shared' ? body.poolScope : null
        const mergedPh = {
          ...ph,
          ...(kodeUnik ? { kode_unik: kodeUnik } : {}),
          ...(nama ? { nama } : {}),
          ...(nip ? { nip } : {}),
          ...(jabatan ? { jabatan } : {}),
          ...(unit ? { unit } : {}),
          status_pegawai: status,
        }

        try {
          const { rows } = await dbPool.query(
            `update employees
                set kode_unik = coalesce(nullif($1, ''), kode_unik),
                    nama = coalesce(nullif($2, ''), nama),
                    nip = coalesce(nullif($3, ''), nip),
                    jabatan = coalesce(nullif($4, ''), jabatan),
                    unit = coalesce(nullif($5, ''), unit),
                    status = $6,
                    skk = coalesce($7, skk),
                    template_url = coalesce($8, template_url),
                    home_company_id = case when $11::boolean then $12 else home_company_id end,
                    pool_scope = coalesce($13, pool_scope),
                    placeholders = placeholders || $9::jsonb,
                    updated_at = now()
              where id = $10
              returning *`,
            [
              kodeUnik,
              nama,
              nip,
              jabatan,
              unit,
              status,
              skk,
              templateUrl,
              JSON.stringify(mergedPh),
              id,
              homeCompanyId !== undefined,
              homeCompanyId === undefined ? null : homeCompanyId,
              poolScope,
            ]
          )
          if (rows.length === 0) {
            sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
            return true
          }
          sendJson(res, 200, { ok: true, employee: mapRowToEmployee(rows[0]) })
        } catch (err) {
          if (err?.code === '23505') {
            sendJson(res, 409, { error: 'Kode unik tenaga ahli sudah digunakan.' })
            return true
          }
          if (err?.code === '22001') {
            sendJson(res, 400, { error: 'Panjang teks melebihi batas kolom database.' })
            return true
          }
          throw err
        }
        return true
      }

      if (req.method === 'DELETE') {
        try {
          const { rowCount } = await dbPool.query('delete from employees where id = $1', [id])
          if (rowCount === 0) {
            sendJson(res, 404, { error: 'Data pegawai tidak ditemukan.' })
            return true
          }
          sendJson(res, 200, { ok: true, deleted: true, id })
        } catch (err) {
          if (err?.code === '23503') {
            sendJson(res, 409, {
              ok: false,
              code: 'FOREIGN_KEY_CONFLICT',
              error: 'Tenaga ahli tidak dapat dihapus karena masih terhubung dengan penugasan atau data lapangan.',
            })
            return true
          }
          throw err
        }
        return true
      }
    }

    sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/employees' })
    return true
  }

  return {
    handle,
  }
}
