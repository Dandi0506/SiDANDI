import crypto from 'node:crypto'
import { encryptSecretAtRest } from '../security.mjs'
import { safeDecodeUriComponent } from '../ooxmlGuard.mjs'

export function createAuthRoutes({
  getDbPool,
  requireIdentity,
  requireRole,
  requireSystemDevRole,
  resolveIdentity,
  resolveRequestCompanyContext,
  readRawBody,
  sendJson,
  getClientIp,
  getBearerToken,
  hashToken,
  sessions,
  onlineUsers,
  loginFails,
  loginMaxFails,
  loginLockMs,
  maxLoginFailEntries,
  accountsFile,
  validRoles,
  minPasswordLength,
  dummyAccount,
  withFileLock,
  writeJsonAtomic,
  loadAccountsFile,
  getAccount,
  listAccounts,
  createAccount,
  hashPassword,
  verifyPassword,
  normalizeUsername,
  createSession,
  upgradeSessionScopeToFull,
  createFieldSession,
  setFieldRefreshCookie,
  clearFieldRefreshCookie,
  destroySession,
  revokeAllUserSessions,
  getRoleAuthPolicy,
  getUser2faRecord,
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  verifyAndConsumeTotpCode,
  isTrustedDeviceForUser,
  registerTrustedDevice,
  parseDeviceLabel,
  listActiveCompanies,
  recordDataPlaneAudit,
}) {
  const ensureSystemDev = typeof requireSystemDevRole === 'function' ? requireSystemDevRole : requireRole

  async function auditAuth(req, entry) {
    if (typeof recordDataPlaneAudit !== 'function') return
    await recordDataPlaneAudit(req, entry)
  }

  async function upgradeCurrentSessionScope(token) {
    if (typeof upgradeSessionScopeToFull === 'function') {
      await upgradeSessionScopeToFull(token)
      return
    }
    const cleanToken = String(token || '').trim()
    if (!cleanToken) return
    const key = typeof hashToken === 'function' ? hashToken(cleanToken) : ''
    if (key && sessions instanceof Map) {
      const memSess = sessions.get(key)
      if (memSess) memSess.scope = 'full'
    }
    const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
    if (key && dbPool) {
      await dbPool.query("update sessions set scope = 'full' where token_hash = $1", [key]).catch(() => {})
    }
  }

  async function getValidCompanyIdSet(dbPool) {
    if (typeof listActiveCompanies === 'function') {
      const rows = await listActiveCompanies()
      if (Array.isArray(rows) && rows.length > 0) {
        return new Set(
          rows.map((r) => String(r?.id ?? r?.companyId ?? r ?? '').trim().toLowerCase()).filter(Boolean)
        )
      }
    }
    if (dbPool) {
      try {
        const { rows } = await dbPool.query('select id from companies where is_active = true')
        return new Set(rows.map((r) => String(r?.id || '').trim().toLowerCase()).filter(Boolean))
      } catch {
        return new Set()
      }
    }
    return new Set()
  }

  async function revokeUserSessions(username) {
    if (typeof revokeAllUserSessions === 'function') {
      await revokeAllUserSessions(username)
      return
    }
    const lower = String(username || '').trim().toLowerCase()
    if (!lower) return
    for (const [k, s] of sessions.entries()) {
      if (String(s?.username || '').trim().toLowerCase() === lower) {
        sessions.delete(k)
      }
    }
    const dbPool = typeof getDbPool === 'function' ? getDbPool() : null
    if (dbPool) {
      await dbPool.query('delete from sessions where lower(username) = lower($1)', [username]).catch(() => {})
    }
  }

  function recordLoginFail(failKey) {
    const current = loginFails.get(failKey)
    const count = (current?.count || 0) + 1
    if (loginFails.size >= maxLoginFailEntries && !loginFails.has(failKey)) {
      const oldest = loginFails.keys().next().value
      if (oldest !== undefined) loginFails.delete(oldest)
    }
    loginFails.set(failKey, {
      count,
      until: count >= loginMaxFails ? Date.now() + loginLockMs : 0,
    })
  }

  async function handle(req, res, pathname) {
    const dbPool = getDbPool()

    // Profil pengguna sendiri: GET & PUT /api/profile
    if (pathname === '/api/profile') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true

      if (req.method === 'GET') {
        if (dbPool) {
          const { rows } = await dbPool.query(
            'select username, role, nama_lengkap, created_at from accounts where lower(username) = lower($1) limit 1',
            [identity.username]
          )
          const r = rows[0]
          sendJson(res, 200, {
            ok: true,
            profile: {
              username: r?.username || identity.username,
              role: r?.role || identity.role,
              namaLengkap: r?.nama_lengkap || identity.namaLengkap || '',
              createdAt: r?.created_at || null,
            },
          })
          return true
        }
        const accounts = await loadAccountsFile()
        const acc = accounts[identity.username]
        sendJson(res, 200, {
          ok: true,
          profile: {
            username: identity.username,
            role: acc?.role || identity.role,
            namaLengkap: acc?.namaLengkap || identity.namaLengkap || '',
            createdAt: acc?.createdAt || null,
          },
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 64 * 1024)
        let body = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}')
        } catch {
          sendJson(res, 400, { error: 'Body JSON tidak valid.' })
          return true
        }

        const namaLengkap = String(body.namaLengkap ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
        const currentPassword = String(body.currentPassword || '')
        const newPassword = String(body.newPassword || '')

        if (newPassword) {
          if (!currentPassword) {
            sendJson(res, 400, { error: 'Masukkan password saat ini untuk mengganti password.' })
            return true
          }
          if (newPassword.length < minPasswordLength) {
            sendJson(res, 400, { error: `Password baru minimal ${minPasswordLength} karakter.` })
            return true
          }
        }

        if (dbPool) {
          const { rows } = await dbPool.query(
            'select username, role, nama_lengkap, salt, hash, created_at from accounts where lower(username) = lower($1) limit 1',
            [identity.username]
          )
          const acc = rows[0]
          if (!acc) {
            sendJson(res, 404, { error: 'Akun tidak ditemukan.' })
            return true
          }
          if (newPassword) {
            if (!(await verifyPassword(currentPassword, acc))) {
              await auditAuth(req, {
                actor: identity.username,
                actorRole: identity.role,
                action: 'auth.password.change_failed',
                target: acc.username,
                outcome: 'failure',
                meta: { reason: 'invalid_current_password' },
              })
              sendJson(res, 400, { error: 'Password saat ini tidak sesuai.' })
              return true
            }
            const nextCred = await hashPassword(newPassword)
            await dbPool.query(
              'update accounts set nama_lengkap = $1, salt = $2, hash = $3 where username = $4',
              [namaLengkap, nextCred.salt, nextCred.hash, acc.username]
            )
            await revokeUserSessions(acc.username)
            await auditAuth(req, {
              actor: identity.username,
              actorRole: identity.role,
              action: 'auth.password.changed',
              target: acc.username,
              outcome: 'success',
              meta: { revokedAllSessions: true },
            })
          } else {
            await dbPool.query('update accounts set nama_lengkap = $1 where username = $2', [
              namaLengkap,
              acc.username,
            ])
            const token = getBearerToken(req)
            if (token) {
              const s = sessions.get(hashToken(token))
              if (s) s.namaLengkap = namaLengkap
            }
          }
          sendJson(res, 200, {
            ok: true,
            profile: {
              username: acc.username,
              role: acc.role,
              namaLengkap,
              createdAt: acc.created_at || null,
            },
          })
          return true
        }

        const result = await withFileLock(accountsFile, async () => {
          const accounts = await loadAccountsFile()
          const acc = accounts[identity.username]
          if (!acc) return { status: 404, error: 'Akun tidak ditemukan.' }
          if (newPassword) {
            if (!(await verifyPassword(currentPassword, acc))) {
              return { status: 400, error: 'Password saat ini tidak sesuai.' }
            }
            const nextCred = await hashPassword(newPassword)
            acc.salt = nextCred.salt
            acc.hash = nextCred.hash
          }
          acc.namaLengkap = namaLengkap
          await writeJsonAtomic(accountsFile, accounts)
          return {
            status: 200,
            profile: {
              username: identity.username,
              role: acc.role,
              namaLengkap,
              createdAt: acc.createdAt || null,
            },
          }
        })
        if (result.status !== 200) {
          if (newPassword && result.status === 400) {
            await auditAuth(req, {
              actor: identity.username,
              actorRole: identity.role,
              action: 'auth.password.change_failed',
              target: identity.username,
              outcome: 'failure',
              meta: { reason: 'invalid_current_password' },
            })
          }
          sendJson(res, result.status, { error: result.error })
          return true
        }
        if (newPassword) {
          await revokeUserSessions(identity.username)
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.password.changed',
            target: identity.username,
            outcome: 'success',
            meta: { revokedAllSessions: true },
          })
        }
        sendJson(res, 200, { ok: true, profile: result.profile })
        return true
      }

      sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/profile' })
      return true
    }

    // 2FA Self-Service untuk Profil pengguna: /api/profile/2fa* & /api/profile/trusted-devices
    if (pathname.startsWith('/api/profile/2fa') || pathname === '/api/profile/trusted-devices') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      if (req.method === 'GET' && pathname === '/api/profile/2fa') {
        const policy = await getRoleAuthPolicy(identity.role)
        const rec = await getUser2faRecord(identity.username)
        const { rows: devices } = await dbPool.query(
          `select id, device_label, expires_at, last_used_at, created_at
             from trusted_devices
            where lower(username) = lower($1) and expires_at > now()
            order by last_used_at desc`,
          [identity.username]
        )
        sendJson(res, 200, {
          ok: true,
          enabled: Boolean(rec?.enabled),
          enabledAt: rec?.enabled_at || null,
          policy: policy.totpPolicy,
          trustDays: policy.trustDays,
          trustedDevices: devices.map((d) => ({
            id: d.id,
            deviceLabel: d.device_label || 'Perangkat',
            expiresAt: d.expires_at,
            lastUsedAt: d.last_used_at,
            createdAt: d.created_at,
          })),
        })
        return true
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/setup') {
        const existing2fa = await getUser2faRecord(identity.username)
        if (existing2fa?.enabled) {
          sendJson(res, 400, {
            error: '2FA sudah aktif. Nonaktifkan 2FA dengan konfirmasi password terlebih dahulu sebelum mengatur ulang.',
          })
          return true
        }
        const secret = generateTotpSecret()
        const storedSecret = encryptSecretAtRest(secret)
        await dbPool.query(
          `insert into user_2fa (username, totp_secret, enabled, last_used_totp_step, updated_at)
           values ($1, $2, false, null, now())
           on conflict (username) do update
             set totp_secret = excluded.totp_secret,
                 enabled = false,
                 enabled_at = null,
                 last_used_totp_step = null,
                 updated_at = now()`,
          [identity.username, storedSecret]
        )
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.2fa.setup_started',
          target: identity.username,
          outcome: 'success',
        })
        sendJson(res, 200, {
          ok: true,
          secret,
          otpauthUri: buildOtpAuthUri(identity.username, secret),
        })
        return true
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/verify') {
        const raw = await readRawBody(req, 16 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const code = String(body.code || '').trim()
        const rec = await getUser2faRecord(identity.username)
        if (!rec?.totp_secret) {
          sendJson(res, 400, { error: 'Silakan mulai pengaturan 2FA terlebih dahulu.' })
          return true
        }
        const totpOk =
          typeof verifyAndConsumeTotpCode === 'function'
            ? await verifyAndConsumeTotpCode(identity.username, rec.totp_secret, code, { enableOnSuccess: true })
            : verifyTotpCode(rec.totp_secret, code)
        if (!totpOk) {
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.2fa.verify_failed',
            target: identity.username,
            outcome: 'failure',
          })
          sendJson(res, 400, { error: 'Kode 6 digit tidak sesuai atau sudah digunakan. Pastikan jam perangkat akurat dan coba lagi.' })
          return true
        }
        if (typeof verifyAndConsumeTotpCode !== 'function') {
          await dbPool.query(
            'update user_2fa set enabled = true, enabled_at = now(), updated_at = now() where username = $1',
            [rec.username]
          )
        }
        if (identity.clientType === 'field' && typeof createFieldSession === 'function') {
          const account = await getAccount(identity.username)
          if (!account) {
            sendJson(res, 404, { error: 'Akun tidak ditemukan.' })
            return true
          }
          const deviceId =
            identity.deviceId || String(body.deviceId || req.headers['x-device-id'] || '').trim() || null
          const fieldSess = await createFieldSession(identity.username, account, {
            deviceId,
            scope: 'full',
          })
          if (typeof setFieldRefreshCookie === 'function') {
            setFieldRefreshCookie(req, res, fieldSess.refreshToken, fieldSess.refreshMaxAgeSec)
          }
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.2fa.enabled',
            target: identity.username,
            outcome: 'success',
            meta: {
              scopeUpgradedTo: 'full',
              clientType: 'field',
              issuedFieldRefreshCookie: true,
            },
          })
          sendJson(res, 200, {
            ok: true,
            enabled: true,
            scope: 'full',
            token: fieldSess.token,
            accessExpiresAt: new Date(fieldSess.accessExpiresAt).toISOString(),
          })
          return true
        }
        await upgradeCurrentSessionScope(identity.token)
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.2fa.enabled',
          target: identity.username,
          outcome: 'success',
          meta: { scopeUpgradedTo: 'full' },
        })
        sendJson(res, 200, { ok: true, enabled: true, scope: 'full' })
        return true
      }

      if (req.method === 'POST' && pathname === '/api/profile/2fa/disable') {
        const raw = await readRawBody(req, 16 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const currentPassword = String(body.currentPassword || '')
        const acc = await getAccount(identity.username)
        if (!acc || !(await verifyPassword(currentPassword, acc))) {
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.2fa.disable_failed',
            target: identity.username,
            outcome: 'failure',
            meta: { reason: 'invalid_current_password' },
          })
          sendJson(res, 400, { error: 'Password saat ini tidak sesuai.' })
          return true
        }
        await dbPool.query('delete from user_2fa where lower(username) = lower($1)', [identity.username])
        await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [identity.username])
        await revokeUserSessions(identity.username)
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.2fa.disabled',
          target: identity.username,
          outcome: 'success',
          meta: { revokedAllSessions: true },
        })
        sendJson(res, 200, { ok: true, enabled: false })
        return true
      }

      if (req.method === 'DELETE' && pathname === '/api/profile/trusted-devices') {
        await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [identity.username])
        sendJson(res, 200, { ok: true })
        return true
      }
    }

    // Kebijakan Autentikasi Seluruh Role (khusus DEV): /api/auth/policies & /api/auth/users/:username/reset-2fa
    if (pathname === '/api/auth/policies') {
      const identity = await ensureSystemDev(req, res, 'Forbidden: hanya DEV yang dapat mengatur kebijakan autentikasi.')
      if (!identity) return true
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      if (req.method === 'GET') {
        const { rows: polRows } = await dbPool.query(
          'select role, totp_policy, trust_days, updated_at, updated_by from auth_role_policies order by role asc'
        )
        const { rows: userRows } = await dbPool.query(`
          select a.username, a.nama_lengkap, a.role,
                 coalesce(u.enabled, false) as totp_enabled,
                 u.enabled_at,
                 (select count(*)::int from trusted_devices td
                   where td.username = a.username and td.expires_at > now()) as trusted_count
            from accounts a
            left join user_2fa u on u.username = a.username
           order by a.role asc, a.username asc
        `)
        sendJson(res, 200, {
          ok: true,
          policies: polRows.map((p) => ({
            role: p.role,
            totpPolicy: p.totp_policy,
            trustDays: Number(p.trust_days || 30),
            updatedAt: p.updated_at,
            updatedBy: p.updated_by,
          })),
          users: userRows.map((u) => ({
            username: u.username,
            namaLengkap: u.nama_lengkap || '',
            role: u.role,
            totpEnabled: Boolean(u.totp_enabled),
            enabledAt: u.enabled_at || null,
            trustedDeviceCount: Number(u.trusted_count || 0),
          })),
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const role = String(body.role || '').toLowerCase()
        const totpPolicy = String(body.totpPolicy || '').toLowerCase()
        const trustDays = Math.min(90, Math.max(1, Math.round(Number(body.trustDays) || 30)))

        if (!['dev', 'admin', 'user'].includes(role)) {
          sendJson(res, 400, { error: 'Role tidak valid (dev, admin, user).' })
          return true
        }
        if (!['off', 'new_device', 'always'].includes(totpPolicy)) {
          sendJson(res, 400, { error: 'Kebijakan 2FA tidak valid (off, new_device, always).' })
          return true
        }
        await dbPool.query(
          `insert into auth_role_policies (role, totp_policy, trust_days, updated_at, updated_by)
           values ($1, $2, $3, now(), $4)
           on conflict (role) do update
             set totp_policy = excluded.totp_policy,
                 trust_days = excluded.trust_days,
                 updated_at = now(),
                 updated_by = excluded.updated_by`,
          [role, totpPolicy, trustDays, identity.username]
        )
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.2fa_policy.updated',
          target: `role:${role}`,
          outcome: 'success',
          meta: { targetRole: role, totpPolicy, trustDays },
        })
        sendJson(res, 200, { ok: true, policy: { role, totpPolicy, trustDays } })
        return true
      }
    }

    const reset2faMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/reset-2fa$/)
    if (reset2faMatch && req.method === 'POST') {
      const identity = await ensureSystemDev(req, res, 'Forbidden: hanya DEV yang dapat mereset 2FA pengguna.')
      if (!identity) return true
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }
      const decodedTarget = safeDecodeUriComponent(reset2faMatch[1])
      if (!decodedTarget.ok || !decodedTarget.value.trim()) {
        sendJson(res, 400, { error: 'Parameter username tidak valid.' })
        return true
      }
      const targetUser = decodedTarget.value
      await dbPool.query('delete from user_2fa where lower(username) = lower($1)', [targetUser])
      await dbPool.query('delete from trusted_devices where lower(username) = lower($1)', [targetUser])
      await revokeUserSessions(targetUser)
      await auditAuth(req, {
        actor: identity.username,
        actorRole: identity.role,
        action: 'auth.2fa.reset',
        target: targetUser,
        outcome: 'success',
        meta: { revokedAllSessions: true },
      })
      sendJson(res, 200, { ok: true, username: targetUser })
      return true
    }

    // Konteks Perusahaan Aktif & Role Efektif (Tahap 1 & 2)
    if (req.method === 'GET' && pathname === '/api/companies/context') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      const ctx = await resolveRequestCompanyContext(req, identity)
      if (ctx.invalidRequestedCompany) {
        sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
        return true
      }
      sendJson(res, 200, {
        ok: true,
        activeCompanyId: ctx.activeCompanyId,
        activeCompanyCode: ctx.activeCompanyCode,
        activeCompanyName: ctx.activeCompanyName,
        baseRole: ctx.baseRole,
        effectiveRole: ctx.effectiveRole,
        elevatedUntil: ctx.elevatedUntil,
        memberships: ctx.memberships,
      })
      return true
    }

    // Matriks Akses Perusahaan & Role per Akun (khusus DEV)
    if (pathname === '/api/auth/company-access') {
      const identity = await ensureSystemDev(req, res, 'Forbidden: hanya DEV yang dapat mengatur akses perusahaan.')
      if (!identity) return true
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      if (req.method === 'GET') {
        const companies = await listActiveCompanies()
        const { rows: accRows } = await dbPool.query(
          'select username, nama_lengkap, role from accounts order by role asc, username asc'
        )
        const { rows: mapRows } = await dbPool.query(
          'select username, company_id, role from account_companies'
        )
        const mapByUser = new Map()
        for (const m of mapRows) {
          const rec = mapByUser.get(m.username) || {}
          rec[m.company_id] = m.role
          mapByUser.set(m.username, rec)
        }
        sendJson(res, 200, {
          ok: true,
          companies,
          accounts: accRows.map((a) => ({
            username: a.username,
            namaLengkap: a.nama_lengkap || '',
            globalRole: a.role,
            companyRoles: mapByUser.get(a.username) || {},
          })),
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const targetUser = normalizeUsername(body.username)
        const companyRoles = body.companyRoles && typeof body.companyRoles === 'object' ? body.companyRoles : null
        if (!targetUser || !companyRoles) {
          sendJson(res, 400, { error: 'Data username dan companyRoles wajib diisi.' })
          return true
        }
        const validCompanyIds = await getValidCompanyIdSet(dbPool)
        const rawEntries = Object.entries(companyRoles).map(([cid, r]) => [
          String(cid || '').trim().toLowerCase(),
          String(r || '').trim().toLowerCase(),
        ])
        const unknownCompanies = rawEntries.filter(([cid]) => cid && validCompanyIds.size > 0 && !validCompanyIds.has(cid))
        if (unknownCompanies.length > 0) {
          sendJson(res, 400, { error: `Perusahaan tidak dikenal atau nonaktif: ${unknownCompanies[0][0]}.` })
          return true
        }
        const entries = rawEntries.filter(
          ([cid, r]) =>
            (validCompanyIds.size > 0 ? validCompanyIds.has(cid) : /^[a-z0-9_-]{1,64}$/.test(cid)) &&
            ['dev', 'admin', 'user'].includes(r)
        )
        if (entries.length === 0) {
          sendJson(res, 400, { error: 'Setiap akun minimal harus memiliki akses ke 1 perusahaan yang valid.' })
          return true
        }

        const execAccessWrite = async (q) => {
          await q.query('delete from account_companies where lower(username) = lower($1)', [targetUser])
          for (const [cid, r] of entries) {
            await q.query(
              `insert into account_companies
                 (username, company_id, role, provenance_status, provenance_verified_by, provenance_verified_at)
               select username, $2, $3, 'verified_explicit', $4, now()
                 from accounts where lower(username) = lower($1)
               on conflict (username, company_id) do update
                 set role = excluded.role,
                     provenance_status = 'verified_explicit',
                     provenance_verified_by = excluded.provenance_verified_by,
                     provenance_verified_at = excluded.provenance_verified_at`,
              [targetUser, cid, String(r), identity.username]
            )
          }
        }

        if (typeof dbPool.connect === 'function') {
          const client = await dbPool.connect()
          try {
            await client.query('begin')
            await execAccessWrite(client)
            await client.query('commit')
          } catch (err) {
            await client.query('rollback').catch(() => {})
            throw err
          } finally {
            client.release()
          }
        } else {
          await execAccessWrite(dbPool)
        }
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.company_access.updated',
          target: targetUser,
          outcome: 'success',
          meta: {
            companyCount: entries.length,
            companies: entries.map(([cid, r]) => `${cid}:${r}`),
          },
        })
        sendJson(res, 200, { ok: true, username: targetUser })
        return true
      }
    }

    // Tahap 2: Request Sesi Role Admin Sementara (JIT Elevation, 1..1440 menit)
    if (pathname === '/api/auth/elevations' || pathname.startsWith('/api/auth/elevations/')) {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      if (req.method === 'GET' && pathname === '/api/auth/elevations') {
        const isDevUser = identity.role === 'dev'
        const { rows } = isDevUser
          ? await dbPool.query(
              `select r.*, a.nama_lengkap, c.code as company_code, c.name as company_name
                 from role_elevation_requests r
                 join accounts a on a.username = r.username
                 join companies c on c.id = r.company_id
                order by case when r.status = 'pending' then 0 else 1 end, r.created_at desc
                limit 150`
            )
          : await dbPool.query(
              `select r.*, a.nama_lengkap, c.code as company_code, c.name as company_name
                 from role_elevation_requests r
                 join accounts a on a.username = r.username
                 join companies c on c.id = r.company_id
                where lower(r.username) = lower($1)
                order by r.created_at desc
                limit 50`,
              [identity.username]
            )

        const nowMs = Date.now()
        sendJson(res, 200, {
          ok: true,
          items: rows.map((r) => {
            const untilMs = r.elevated_until ? new Date(r.elevated_until).getTime() : 0
            return {
              id: r.id,
              username: r.username,
              namaLengkap: r.nama_lengkap || r.username,
              companyId: r.company_id,
              companyCode: r.company_code,
              companyName: r.company_name,
              requestedMinutes: Number(r.requested_minutes || 60),
              approvedMinutes: r.approved_minutes ? Number(r.approved_minutes) : null,
              reason: r.reason || '',
              status: r.status,
              isActiveNow: r.status === 'approved' && untilMs > nowMs,
              elevatedUntil: r.elevated_until || null,
              decidedBy: r.decided_by || null,
              createdAt: r.created_at,
              resolvedAt: r.resolved_at || null,
            }
          }),
        })
        return true
      }

      if (req.method === 'POST' && pathname === '/api/auth/elevations') {
        if (identity.role === 'dev') {
          sendJson(res, 400, {
            error: 'Role DEV sistem tidak dapat mengajukan eskalasi admin perusahaan tanpa keanggotaan tenant terverifikasi.',
          })
          return true
        }
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const ctx = await resolveRequestCompanyContext(req, identity, String(body.companyId || ''))
        if (ctx.invalidRequestedCompany || !ctx.activeCompanyId) {
          sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
          return true
        }
        const membership = ctx.memberships.find((m) => m.companyId === ctx.activeCompanyId)
        if (!membership || membership.baseRole !== 'user') {
          sendJson(res, 400, { error: 'Anda sudah memiliki hak Admin pada perusahaan yang dipilih.' })
          return true
        }
        const requestedMinutes = Math.round(Number(body.requestedMinutes) || 0)
        if (!Number.isFinite(requestedMinutes) || requestedMinutes < 1 || requestedMinutes > 1440) {
          sendJson(res, 400, { error: 'Durasi harus antara 1 menit hingga 1440 menit (maks. 24 jam).' })
          return true
        }
        const reason = String(body.reason || '').trim().slice(0, 400)
        if (!reason) {
          sendJson(res, 400, { error: 'Alasan pengajuan akses Admin sementara wajib diisi.' })
          return true
        }

        const { rows: existingPending } = await dbPool.query(
          `select id from role_elevation_requests
            where lower(username) = lower($1) and company_id = $2 and status = 'pending'
            limit 1`,
          [identity.username, ctx.activeCompanyId]
        )
        if (existingPending.length > 0) {
          sendJson(res, 409, { error: 'Anda masih memiliki pengajuan yang menunggu persetujuan DEV pada perusahaan ini.' })
          return true
        }

        const id = crypto.randomUUID()
        const { rows } = await dbPool.query(
          `insert into role_elevation_requests (id, username, company_id, requested_minutes, reason, status)
           values ($1, $2, $3, $4, $5, 'pending')
           returning *`,
          [id, identity.username, ctx.activeCompanyId, requestedMinutes, reason]
        )
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.elevation.requested',
          target: id,
          companyId: ctx.activeCompanyId,
          outcome: 'success',
          meta: { requestedMinutes },
        })
        sendJson(res, 201, { ok: true, item: rows[0] })
        return true
      }

      const elMatch = pathname.match(/^\/api\/auth\/elevations\/([^/]+)$/)
      if (elMatch && req.method === 'PATCH') {
        if (identity.role !== 'dev') {
          sendJson(res, 403, { error: 'Forbidden: hanya DEV yang dapat menyetujui, menolak, atau mencabut akses Admin sementara.' })
          return true
        }
        const decodedEl = safeDecodeUriComponent(elMatch[1])
        if (!decodedEl.ok || !decodedEl.value.trim()) {
          sendJson(res, 400, { error: 'Parameter ID eskalasi tidak valid.' })
          return true
        }
        const elId = decodedEl.value
        const raw = await readRawBody(req, 32 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const action = String(body.action || '').trim().toLowerCase()
        if (!['approve', 'reject', 'revoke'].includes(action)) {
          sendJson(res, 400, { error: 'Aksi tidak valid (approve, reject, revoke).' })
          return true
        }

        const { rows: found } = await dbPool.query(
          'select * from role_elevation_requests where id = $1 limit 1',
          [elId]
        )
        if (found.length === 0) {
          sendJson(res, 404, { error: 'Permintaan eskalasi tidak ditemukan.' })
          return true
        }
        const rec = found[0]
        const requiredCurrentStatus = action === 'revoke' ? 'approved' : 'pending'
        if (rec.status !== requiredCurrentStatus) {
          sendJson(res, 409, {
            ok: false,
            code: 'INVALID_STATE_TRANSITION',
            error: `Permintaan eskalasi berstatus '${rec.status}' tidak dapat diubah dengan aksi '${action}' (wajib '${requiredCurrentStatus}').`,
          })
          return true
        }

        if (action === 'approve') {
          const rawApproved = body.approvedMinutes !== undefined ? Math.round(Number(body.approvedMinutes)) : Number(rec.requested_minutes)
          const approvedMinutes = Math.min(1440, Math.max(1, Number.isFinite(rawApproved) ? rawApproved : Number(rec.requested_minutes)))
          const elevatedUntil = new Date(Date.now() + approvedMinutes * 60 * 1000)
          const { rows: updated } = await dbPool.query(
            `update role_elevation_requests
                set status = 'approved',
                    approved_minutes = $1,
                    elevated_until = $2,
                    decided_by = $3,
                    resolved_at = now()
              where id = $4 and status = 'pending'
              returning *`,
            [approvedMinutes, elevatedUntil, identity.username, elId]
          )
          if (updated.length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'INVALID_STATE_TRANSITION',
              error: 'Status permintaan eskalasi telah berubah secara bersamaan.',
            })
            return true
          }
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.elevation.approved',
            target: rec.username || elId,
            companyId: rec.company_id || '',
            outcome: 'success',
            meta: { elevationId: elId, approvedMinutes },
          })
          sendJson(res, 200, { ok: true, item: updated[0] })
          return true
        }

        if (action === 'revoke') {
          const { rows: updated } = await dbPool.query(
            `update role_elevation_requests
                set status = 'revoked',
                    elevated_until = now(),
                    decided_by = $1,
                    resolved_at = now()
              where id = $2 and status = 'approved'
              returning *`,
            [identity.username, elId]
          )
          if (updated.length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'INVALID_STATE_TRANSITION',
              error: 'Status permintaan eskalasi telah berubah secara bersamaan.',
            })
            return true
          }
          await auditAuth(req, {
            actor: identity.username,
            actorRole: identity.role,
            action: 'auth.elevation.revoked',
            target: rec.username || elId,
            companyId: rec.company_id || '',
            outcome: 'success',
            meta: { elevationId: elId },
          })
          sendJson(res, 200, { ok: true, item: updated[0] })
          return true
        }

        const { rows: updated } = await dbPool.query(
          `update role_elevation_requests
              set status = 'rejected',
                  decided_by = $1,
                  resolved_at = now()
            where id = $2 and status = 'pending'
            returning *`,
          [identity.username, elId]
        )
        if (updated.length === 0) {
          sendJson(res, 409, {
            ok: false,
            code: 'INVALID_STATE_TRANSITION',
            error: 'Status permintaan eskalasi telah berubah secara bersamaan.',
          })
          return true
        }
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.elevation.rejected',
          target: rec.username || elId,
          companyId: rec.company_id || '',
          outcome: 'success',
          meta: { elevationId: elId },
        })
        sendJson(res, 200, { ok: true, item: updated[0] })
        return true
      }
    }

    if (pathname === '/api/cv-values') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true

      const companyCtx = await resolveRequestCompanyContext(req, identity)
      const scopeKey = String(companyCtx.activeCompanyId || '').trim().toLowerCase()
      if (companyCtx.invalidRequestedCompany || !scopeKey) {
        sendJson(res, 403, { error: 'Forbidden: akses perusahaan tidak sah.', code: 'TENANT_ACCESS_DENIED' })
        return true
      }

      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      if (req.method === 'GET') {
        const { rows } = await dbPool.query(
          'select folder, file_name, employee_id, values_json from cv_drafts where username = $1',
          [identity.username]
        )
        const rawJson = rows[0]?.values_json
        const scopedMap =
          rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson) && rawJson.__byCompany
            ? rawJson.__byCompany
            : null
        if (scopedMap && typeof scopedMap === 'object') {
          const entry = scopedMap[scopeKey] || {}
          sendJson(res, 200, {
            ok: true,
            folder: entry.folder ?? '',
            fileName: entry.fileName ?? '',
            employeeId: entry.employeeId ?? null,
            values: entry.values ?? {},
          })
          return true
        }
        sendJson(res, 200, {
          ok: true,
          folder: '',
          fileName: '',
          employeeId: null,
          values: {},
        })
        return true
      }

      if (req.method === 'PUT') {
        const raw = await readRawBody(req, 512 * 1024)
        const body = JSON.parse(raw.toString('utf8') || '{}')
        const { rows: existingRows } = await dbPool.query(
          'select values_json from cv_drafts where username = $1',
          [identity.username]
        )
        const prevJson = existingRows[0]?.values_json
        const prevByCompany =
          prevJson && typeof prevJson === 'object' && !Array.isArray(prevJson) && prevJson.__byCompany
            ? { ...prevJson.__byCompany }
            : {}
        const folderVal = String(body?.folder ?? '').slice(0, 120)
        const fileNameVal = String(body?.fileName ?? '').slice(0, 200)
        const empIdVal = body?.employeeId ? String(body.employeeId).slice(0, 64) : null
        const valuesVal = body?.values && typeof body.values === 'object' ? body.values : {}

        prevByCompany[scopeKey] = {
          folder: folderVal,
          fileName: fileNameVal,
          employeeId: empIdVal,
          values: valuesVal,
        }

        await dbPool.query(
          `insert into cv_drafts (username, folder, file_name, employee_id, values_json, updated_at)
           values ($1, $2, $3, $4, $5::jsonb, now())
           on conflict (username) do update set
             folder = excluded.folder,
             file_name = excluded.file_name,
             employee_id = excluded.employee_id,
             values_json = excluded.values_json,
             updated_at = now()`,
          [
            identity.username,
            folderVal,
            fileNameVal,
            empIdVal,
            JSON.stringify({ __byCompany: prevByCompany }),
          ]
        )
        sendJson(res, 200, { ok: true })
        return true
      }

      sendJson(res, 405, { error: 'Method tidak diizinkan untuk /api/cv-values' })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const raw = await readRawBody(req, 16 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = normalizeUsername(body.username)
      const password = String(body.password || '')
      if (!body.username || !password) {
        sendJson(res, 400, { error: 'Username dan password wajib diisi.' })
        return true
      }
      const failKey = `${getClientIp(req)}|${username}`
      const fail = loginFails.get(failKey)
      if (fail?.until && fail.until > Date.now()) {
        const retryAfterSec = Math.max(1, Math.ceil((fail.until - Date.now()) / 1000))
        if (typeof res.setHeader === 'function') {
          res.setHeader('Retry-After', String(retryAfterSec))
        }
        await auditAuth(req, {
          actor: username,
          action: 'auth.login.locked',
          target: username,
          outcome: 'denied',
          meta: { reason: 'rate_lockout' },
        })
        sendJson(res, 429, {
          ok: false,
          code: 'RATE_LIMIT_EXCEEDED',
          retryAfterSec,
          error: 'Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.',
        })
        return true
      }
      const account = await getAccount(username)
      const ok = (await verifyPassword(password, account || dummyAccount)) && !!account
      if (!ok) {
        recordLoginFail(failKey)
        await auditAuth(req, {
          actor: username,
          action: 'auth.login.failed',
          target: username,
          outcome: 'failure',
          meta: { reason: 'invalid_credentials' },
        })
        sendJson(res, 401, { error: 'Username atau password tidak sesuai.' })
        return true
      }

      // Evaluasi kebijakan 2FA & Trusted Device sesuai role
      const rolePolicy = await getRoleAuthPolicy(account.role)
      const user2fa = await getUser2faRecord(username)
      const totpEnabled = Boolean(user2fa?.enabled && user2fa?.totp_secret)
      const policyNeeds2fa = rolePolicy.totpPolicy === 'always' || rolePolicy.totpPolicy === 'new_device'
      // Aktivasi 2FA memerlukan PostgreSQL (tabel user_2fa); di file-mode tanpa DB jangan kunci akun pada 2fa_setup_only.
      const requires2faSetup = Boolean(dbPool) && policyNeeds2fa && !totpEnabled

      let issuedDeviceToken = null
      if (policyNeeds2fa && totpEnabled) {
        const clientDeviceToken = String(body.deviceToken || '').trim()
        const trusted =
          rolePolicy.totpPolicy === 'new_device' &&
          (await isTrustedDeviceForUser(username, clientDeviceToken))

        if (!trusted) {
          const totpCode = String(body.totpCode || '').trim()
          if (!totpCode) {
            sendJson(res, 200, {
              ok: false,
              require2fa: true,
              allowTrustDevice: rolePolicy.totpPolicy === 'new_device',
              trustDays: rolePolicy.trustDays,
              message:
                rolePolicy.totpPolicy === 'new_device'
                  ? 'Perangkat baru terdeteksi. Masukkan kode 6 digit dari aplikasi Authenticator Anda.'
                  : 'Masukkan kode 6 digit dari aplikasi Authenticator Anda.',
            })
            return true
          }
          const validTotp =
            typeof verifyAndConsumeTotpCode === 'function'
              ? await verifyAndConsumeTotpCode(username, user2fa.totp_secret, totpCode)
              : verifyTotpCode(user2fa.totp_secret, totpCode)
          if (!validTotp) {
            recordLoginFail(failKey)
            await auditAuth(req, {
              actor: username,
              actorRole: account.role,
              action: 'auth.login.failed',
              target: username,
              outcome: 'failure',
              meta: { reason: 'invalid_2fa_code' },
            })
            sendJson(res, 401, { error: 'Kode 2FA tidak valid atau sudah kedaluwarsa.' })
            return true
          }
          if (body.trustDevice && rolePolicy.totpPolicy === 'new_device') {
            issuedDeviceToken = await registerTrustedDevice(
              username,
              parseDeviceLabel(req),
              rolePolicy.trustDays
            ).catch(() => null)
          }
        }
      }

      // Reset counter gagal login HANYA setelah password & verifikasi 2FA valid
      loginFails.delete(failKey)

      const rawClientType = String(body.clientType || req.headers['x-client-type'] || 'web').trim().toLowerCase()
      const clientType = rawClientType === 'mobile' || rawClientType === 'field' ? rawClientType : 'web'
      const sessionScope = requires2faSetup ? '2fa_setup_only' : 'full'

      if (requires2faSetup) {
        if (typeof clearFieldRefreshCookie === 'function') {
          clearFieldRefreshCookie(req, res)
        }
        const setupDeviceId = String(body.deviceId || req.headers['x-device-id'] || '').trim() || null
        const setupToken = await createSession(username, account, clientType, {
          scope: '2fa_setup_only',
          deviceId: setupDeviceId,
        })
        await auditAuth(req, {
          actor: username,
          actorRole: account.role,
          action: 'auth.login.success',
          target: username,
          outcome: 'success',
          meta: { clientType, scope: '2fa_setup_only', requires2faSetup: true, used2fa: false },
        })
        sendJson(res, 200, {
          ok: true,
          token: setupToken,
          clientType,
          username,
          role: account.role,
          namaLengkap: account.namaLengkap || '',
          requires2faSetup: true,
          scope: '2fa_setup_only',
          ...(issuedDeviceToken ? { deviceToken: issuedDeviceToken } : {}),
        })
        return true
      }

      if (clientType === 'field' && typeof createFieldSession === 'function') {
        const deviceId = String(body.deviceId || req.headers['x-device-id'] || '').trim() || null
        const fieldSess = await createFieldSession(username, account, { deviceId, scope: sessionScope })
        if (typeof setFieldRefreshCookie === 'function') {
          setFieldRefreshCookie(req, res, fieldSess.refreshToken, fieldSess.refreshMaxAgeSec)
        }
        await auditAuth(req, {
          actor: username,
          actorRole: account.role,
          action: 'auth.login.success',
          target: username,
          outcome: 'success',
          meta: {
            clientType: 'field',
            scope: sessionScope,
            requires2faSetup: false,
            used2fa: Boolean(policyNeeds2fa && totpEnabled),
          },
        })
        sendJson(res, 200, {
          ok: true,
          token: fieldSess.token,
          accessExpiresAt: new Date(fieldSess.accessExpiresAt).toISOString(),
          clientType: 'field',
          username,
          role: account.role,
          namaLengkap: account.namaLengkap || '',
          requires2faSetup: false,
          scope: sessionScope,
          ...(issuedDeviceToken ? { deviceToken: issuedDeviceToken } : {}),
        })
        return true
      }

      const token = await createSession(username, account, clientType, { scope: sessionScope })
      await auditAuth(req, {
        actor: username,
        actorRole: account.role,
        action: 'auth.login.success',
        target: username,
        outcome: 'success',
        meta: {
          clientType,
          scope: sessionScope,
          requires2faSetup: false,
          used2fa: Boolean(policyNeeds2fa && totpEnabled),
        },
      })
      sendJson(res, 200, {
        ok: true,
        token,
        clientType,
        username,
        role: account.role,
        namaLengkap: account.namaLengkap || '',
        requires2faSetup: false,
        scope: sessionScope,
        ...(issuedDeviceToken ? { deviceToken: issuedDeviceToken } : {}),
      })
      return true
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const identity = await resolveIdentity(req)
      if (identity) {
        await destroySession(identity.token)
        for (const [key, entry] of onlineUsers.entries()) {
          if (entry.username === identity.username) onlineUsers.delete(key)
        }
        await auditAuth(req, {
          actor: identity.username,
          actorRole: identity.role,
          action: 'auth.logout',
          target: identity.username,
          outcome: 'success',
        })
      }
      if (typeof clearFieldRefreshCookie === 'function') {
        clearFieldRefreshCookie(req, res)
      }
      sendJson(res, 200, { ok: true })
      return true
    }

    if (req.method === 'GET' && pathname === '/api/accounts') {
      if (!(await ensureSystemDev(req, res, 'Forbidden: hanya DEV yang dapat melihat daftar akun.'))) return true
      const list = await listAccounts()
      sendJson(res, 200, { ok: true, accounts: list })
      return true
    }

    // Phase 2B Gate 1: Account <-> Employee Mapping Read / Map / Unmap (Strictly Global DEV only)
    if (req.method === 'GET' && pathname === '/api/accounts/employee-mappings') {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      if (String(identity.role || '').toLowerCase() !== 'dev') {
        sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN',
          error: 'Forbidden: hanya global DEV yang dapat melihat mapping akun-pegawai.',
        })
        return true
      }
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }
      const [{ rows }, { rows: employeeRows }] = await Promise.all([
        dbPool.query(
          `select a.username, a.role, a.nama_lengkap, a.employee_id,
                  e.nama as employee_name, e.jabatan as employee_jabatan,
                  e.home_company_id as employee_home_company_id, e.pool_scope as employee_pool_scope
             from accounts a
             left join employees e on e.id = a.employee_id
            order by a.role asc, a.username asc`
        ),
        dbPool.query(
          `select id, nama, jabatan, home_company_id, pool_scope
             from employees
            order by nama asc`
        ),
      ])
      sendJson(res, 200, {
        ok: true,
        items: rows.map((r) => ({
          username: r.username,
          role: r.role,
          namaLengkap: r.nama_lengkap || '',
          mapped: r.employee_id !== null && r.employee_id !== undefined,
          employeeId: r.employee_id !== null && r.employee_id !== undefined ? Number(r.employee_id) : null,
          employeeName: r.employee_name || null,
          employeeJabatan: r.employee_jabatan || null,
          employeeHomeCompanyId: r.employee_home_company_id ?? null,
          employeePoolScope: r.employee_pool_scope || null,
        })),
        employees: employeeRows.map((e) => ({
          id: Number(e.id),
          nama: e.nama || '',
          jabatan: e.jabatan || '',
          homeCompanyId: e.home_company_id ?? null,
          poolScope: e.pool_scope || 'shared',
        })),
      })
      return true
    }

    const empMapMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/employee$/)
    if (empMapMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const identity = await requireIdentity(req, res)
      if (!identity) return true
      if (String(identity.role || '').toLowerCase() !== 'dev') {
        sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN',
          error: 'Forbidden: hanya global DEV yang dapat mengubah mapping akun-pegawai.',
        })
        return true
      }
      if (!dbPool) {
        sendJson(res, 503, { error: 'PostgreSQL belum aktif (DATABASE_URL belum diatur).' })
        return true
      }

      const decodedEmpUser = safeDecodeUriComponent(empMapMatch[1])
      if (!decodedEmpUser.ok) {
        sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Username pada URL tidak valid.' })
        return true
      }
      const targetUsername = normalizeUsername(decodedEmpUser.value)
      let employeeId = null
      if (req.method === 'PATCH') {
        const raw = await readRawBody(req, 16 * 1024)
        let body = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}')
        } catch {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', error: 'Body JSON tidak valid.' })
          return true
        }
        if (body.employeeId !== null && body.employeeId !== undefined && body.employeeId !== '') {
          const parsed = Number(body.employeeId)
          if (!Number.isInteger(parsed) || parsed <= 0) {
            sendJson(res, 400, {
              ok: false,
              code: 'VALIDATION_ERROR',
              error: 'employeeId harus berupa integer positif atau null untuk unmapping.',
            })
            return true
          }
          employeeId = parsed
        }
      }

      const client = await dbPool.connect()
      try {
        await client.query('BEGIN')
        const { rows: accRows } = await client.query(
          `select username, role, nama_lengkap, employee_id
             from accounts
            where lower(username) = lower($1)
            for update`,
          [targetUsername]
        )
        const acc = accRows[0]
        if (!acc) {
          await client.query('ROLLBACK')
          sendJson(res, 404, { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'Akun tidak ditemukan.' })
          return true
        }

        let emp = null
        if (employeeId !== null) {
          const { rows: empRows } = await client.query(
            `select id, nama, jabatan, home_company_id, pool_scope
               from employees
              where id = $1
              for update`,
            [employeeId]
          )
          emp = empRows[0] || null
          if (!emp) {
            await client.query('ROLLBACK')
            sendJson(res, 404, { ok: false, code: 'EMPLOYEE_NOT_FOUND', error: 'Pegawai tidak ditemukan.' })
            return true
          }

          const { rows: conflictRows } = await client.query(
            `select username from accounts
              where employee_id = $1 and lower(username) <> lower($2)
              for update`,
            [employeeId, acc.username]
          )
          if (conflictRows.length > 0) {
            await client.query('ROLLBACK')
            sendJson(res, 409, {
              ok: false,
              code: 'EMPLOYEE_ALREADY_MAPPED',
              error: 'Pegawai sudah terhubung dengan akun lain.',
            })
            return true
          }
        }

        await client.query('update accounts set employee_id = $1 where username = $2', [employeeId, acc.username])
        await client.query('COMMIT')

        sendJson(res, 200, {
          ok: true,
          mapping: {
            username: acc.username,
            role: acc.role,
            namaLengkap: acc.nama_lengkap || '',
            mapped: employeeId !== null,
            employeeId,
            employeeName: emp?.nama || null,
            employeeJabatan: emp?.jabatan || null,
            employeeHomeCompanyId: emp?.home_company_id ?? null,
            employeePoolScope: emp?.pool_scope || null,
          },
        })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        if (err?.code === '23505') {
          sendJson(res, 409, {
            ok: false,
            code: 'EMPLOYEE_ALREADY_MAPPED',
            error: 'Pegawai sudah terhubung dengan akun lain.',
          })
          return true
        }
        throw err
      } finally {
        client.release()
      }
      return true
    }

    if (req.method === 'POST' && pathname === '/api/accounts') {
      const identity = await ensureSystemDev(req, res, 'Akses ditolak: hanya role DEV yang dapat membuat akun.')
      if (!identity) return true
      const raw = await readRawBody(req, 16 * 1024)
      const body = JSON.parse(raw.toString('utf8') || '{}')
      const username = normalizeUsername(body.username)
      const password = String(body.password || '')
      const role = String(body.role || '').toLowerCase()
      const namaLengkap = String(body.namaLengkap || '').replace(/\s+/g, ' ').trim().slice(0, 80)
      if (username === 'guest') {
        sendJson(res, 400, { error: "Username 'guest' dicadangkan oleh sistem. Gunakan username lain (mis. tamu atau staf1)." })
        return true
      }
      if (!body.username || username.length < 3 || username.length > 32) {
        sendJson(res, 400, { error: 'Username 3-32 karakter (huruf, angka, titik, strip, garis bawah).' })
        return true
      }
      if (password.length < minPasswordLength) {
        sendJson(res, 400, { error: `Password minimal ${minPasswordLength} karakter.` })
        return true
      }
      if (!validRoles.includes(role)) {
        sendJson(res, 400, { error: 'Role tidak valid.' })
        return true
      }
      const validCompanyIds = await getValidCompanyIdSet(dbPool)
      const reqCompanyRoles =
        body.companyRoles && typeof body.companyRoles === 'object' && !Array.isArray(body.companyRoles)
          ? body.companyRoles
          : null
      const singleCompanyId = String(body.companyId || '').trim().toLowerCase()
      let entries = []
      if (reqCompanyRoles) {
        const normalizedPairs = Object.entries(reqCompanyRoles).map(([cid, r]) => [
          String(cid || '').trim().toLowerCase(),
          String(r || '').trim().toLowerCase(),
        ])
        const badCid = normalizedPairs.find(([cid]) => cid && validCompanyIds.size > 0 && !validCompanyIds.has(cid))
        if (badCid) {
          sendJson(res, 400, { error: `Perusahaan tidak dikenal atau nonaktif: ${badCid[0]}.` })
          return true
        }
        entries = normalizedPairs.filter(
          ([cid, r]) =>
            (validCompanyIds.size > 0 ? validCompanyIds.has(cid) : /^[a-z0-9_-]{1,64}$/.test(cid)) &&
            ['dev', 'admin', 'user'].includes(r)
        )
        if (entries.length === 0) {
          sendJson(res, 400, { error: 'companyRoles tidak valid atau kosong.' })
          return true
        }
      } else if (singleCompanyId) {
        if (
          (validCompanyIds.size > 0 && !validCompanyIds.has(singleCompanyId)) ||
          !/^[a-z0-9_-]{1,64}$/.test(singleCompanyId)
        ) {
          sendJson(res, 400, { error: `Perusahaan tidak dikenal atau nonaktif: ${singleCompanyId}.` })
          return true
        }
        entries = [[singleCompanyId, role]]
      }

      const created = await createAccount(username, {
        ...(await hashPassword(password)),
        role,
        namaLengkap,
        createdAt: new Date().toISOString(),
        createdBy: identity.username,
      })
      if (!created) {
        sendJson(res, 409, { error: `Username "${username}" sudah digunakan.` })
        return true
      }
      if (dbPool && entries.length > 0) {
        for (const [cid, r] of entries) {
          await dbPool.query(
            `insert into account_companies
               (username, company_id, role, provenance_status, provenance_verified_by, provenance_verified_at)
             values ($1, $2, $3, 'verified_explicit', $4, now())
             on conflict (username, company_id) do update
               set role = excluded.role,
                   provenance_status = 'verified_explicit',
                   provenance_verified_by = excluded.provenance_verified_by,
                   provenance_verified_at = excluded.provenance_verified_at`,
            [username, cid, String(r), identity.username]
          )
        }
      }
      await auditAuth(req, {
        actor: identity.username,
        actorRole: identity.role,
        action: 'auth.account.created',
        target: username,
        companyId: entries.length === 1 ? entries[0][0] : '',
        outcome: 'success',
        meta: {
          role,
          companies: entries.map(([cid, r]) => `${cid}:${r}`),
        },
      })
      sendJson(res, 200, { ok: true, username, role })
      return true
    }

    return false
  }

  return {
    handle,
  }
}
