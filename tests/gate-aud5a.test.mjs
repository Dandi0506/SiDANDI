import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FIELD_STRICT_CSP,
  buildWebAdminCspHeader,
  parseExtraConnectOrigins,
} from '../server/csp.mjs'
import {
  DEFAULT_ROLE_POLICIES,
  buildOtpAuthUri,
  generateTotpCodeForCounter,
  generateTotpSecret,
  matchTotpCodeStep,
  parseDeviceLabel,
  verifyTotpCode,
} from '../server/totp.mjs'
import {
  RUNTIME_DDL_BOOT_ENABLED,
  consumeTotpStep,
  matchTotpCodeStep as serverMatchTotpCodeStep,
} from '../preview-server.mjs'
import { runEnsureMultiCompanyTables } from '../server/tenantIsolation.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

describe('Gate AUD-5A — Cleanup, Modularization, OOD-ADMIN-CSP, OOD-DB-DDL-DEPRECATION & REL-M2', () => {
  it('[Cleanup] removes unused server-store.mjs permanently', () => {
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, 'server-store.mjs')),
      false,
      'Legacy server-store.mjs must be removed',
    )
  })

  it('[OOD-ADMIN-CSP = Option A] strips unsafe-inline from script-src and restricts connect-src to explicit allowlist', () => {
    const prodCsp = buildWebAdminCspHeader({ NODE_ENV: 'production' })
    const scriptSrc = prodCsp.split(';').find((d) => d.trim().startsWith('script-src')) || ''
    const connectSrc = prodCsp.split(';').find((d) => d.trim().startsWith('connect-src')) || ''

    assert.match(scriptSrc, /'self'/)
    assert.doesNotMatch(scriptSrc, /'unsafe-inline'/)
    assert.doesNotMatch(connectSrc, /\bhttps:(?!\/\/)/, 'Must not contain wildcard https: in connect-src')
    assert.doesNotMatch(connectSrc, /localhost/)
    assert.match(connectSrc, /https:\/\/fonts\.googleapis\.com/)
    assert.match(connectSrc, /https:\/\/fonts\.gstatic\.com/)

    const devCsp = buildWebAdminCspHeader({ NODE_ENV: 'development' })
    const devConnectSrc = devCsp.split(';').find((d) => d.trim().startsWith('connect-src')) || ''
    assert.match(devConnectSrc, /http:\/\/localhost:\*/)
    assert.match(devConnectSrc, /http:\/\/127\.0\.0\.1:\*/)

    assert.deepEqual(
      parseExtraConnectOrigins(
        'https://api.sidandi.test/path, https://*, javascript:alert(1), http://custom.local:8080/x',
      ),
      ['https://api.sidandi.test', 'http://custom.local:8080'],
    )
    const extraCsp = buildWebAdminCspHeader({
      NODE_ENV: 'production',
      SIDANDI_CSP_CONNECT_EXTRA: 'https://worker.sidandi.test/api',
    })
    assert.match(extraCsp, /connect-src [^;]*https:\/\/worker\.sidandi\.test/)

    assert.doesNotMatch(FIELD_STRICT_CSP, /'unsafe-inline'/)

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8')
    assert.doesNotMatch(indexHtml, /<script\b[^>]*>(?!\s*<\/script>)/is)
    assert.doesNotMatch(indexHtml, /\son[a-z]+\s*=/i)
  })

  it('[Modularization] extracts RFC 6238 TOTP helpers into server/totp.mjs while keeping preview-server.mjs exports', () => {
    assert.equal(DEFAULT_ROLE_POLICIES.admin.totpPolicy, 'new_device')
    const secret = generateTotpSecret()
    assert.match(secret, /^[A-Z2-7]{32}$/)
    const uri = buildOtpAuthUri('budi', secret)
    assert.ok(uri.startsWith('otpauth://totp/SiDANDI%3Abudi?secret='))

    const fixedStep = Math.floor(Date.now() / 30000)
    const code = generateTotpCodeForCounter(secret, fixedStep)
    assert.match(code, /^\d{6}$/)
    assert.equal(verifyTotpCode(secret, code), true)
    assert.equal(matchTotpCodeStep(secret, code), fixedStep)
    assert.equal(serverMatchTotpCodeStep(secret, code), fixedStep)
    assert.equal(typeof consumeTotpStep, 'function')

    assert.equal(
      parseDeviceLabel({ headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' } }),
      'Chrome · Windows',
    )
  })

  it('[OOD-DB-DDL-DEPRECATION = Option A] disables runtime boot DDL and puts 100% DDL parity into db/019_ddl_parity_and_deprecation.sql', () => {
    assert.equal(RUNTIME_DDL_BOOT_ENABLED, false)
    assert.equal(typeof runEnsureMultiCompanyTables, 'function')

    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'preview-server.mjs'), 'utf8')
    const deprecatedHelpers = [
      'ensureEmployeesTable',
      'ensureProjectsTable',
      'ensureAccountsTable',
      'ensureSessionsTable',
      'ensureActivityLogsTable',
      'ensureCvDraftsTable',
      'ensureBiometricFaceTable',
      'ensureAuthSecurityTables',
      'ensureMultiCompanyTables',
    ]
    for (const fnName of deprecatedHelpers) {
      assert.equal(
        serverSrc.includes(fnName),
        false,
        `Runtime DDL helper ${fnName} must not remain in preview-server.mjs`,
      )
    }

    const bootMatch = serverSrc.match(/async function boot\(\) \{[\s\S]*?\n\}/)
    assert.ok(bootMatch, 'Expected async function boot() in preview-server.mjs')
    assert.doesNotMatch(bootMatch[0], /\.ensureTables?\s*\(/)
    assert.match(bootMatch[0], /devConsole\.hydrateState\(\)/)

    const migSql = fs.readFileSync(
      path.join(ROOT_DIR, 'db', '019_ddl_parity_and_deprecation.sql'),
      'utf8',
    )
    for (const table of [
      'employees',
      'projects',
      'accounts',
      'sessions',
      'activity_logs',
      'auth_role_policies',
      'user_2fa',
      'trusted_devices',
      'cv_drafts',
      'employee_face_templates',
    ]) {
      assert.match(migSql, new RegExp(`\\b${table}\\b`, 'i'))
    }
  })

  it('[REL-M2] excludes dev/test/docs/.agents from runtime Docker image in .dockerignore and Dockerfile', () => {
    const dockerignore = fs.readFileSync(path.join(ROOT_DIR, '.dockerignore'), 'utf8')
    for (const entry of ['tests', 'docs', '.agents']) {
      assert.match(dockerignore, new RegExp(`^${entry.replace('.', '\\.')}$`, 'm'))
    }

    const dockerfile = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8')
    assert.match(dockerfile, /rm -rf \/app\/src \/app\/tests \/app\/docs \/app\/\.agents/)
    assert.match(dockerfile, /test ! -e \/app\/src/)
    assert.match(dockerfile, /test ! -e \/app\/tests/)
    assert.match(dockerfile, /test ! -e \/app\/docs/)
    assert.match(dockerfile, /test ! -e \/app\/\.agents/)
  })
})
