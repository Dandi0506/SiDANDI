// Phase 2B Step 1 + Gate 4.1A — Tenant Isolation Hardening
// Enforces fail-closed two-key runtime env and zero auto-expansion for global dev accounts.
import { resolveVerifiedRuntimeEnvironment } from './attendanceContract.mjs'

/**
 * Idempotent multi-company schema bootstrap.
 * Security invariants (Gate 4.1B / OOD-4.1-2):
 * 1. NEVER performs CROSS JOIN accounts x companies for ANY role (including global 'dev').
 * 2. Preserves all existing account_companies rows without deleting or expanding them.
 * 3. Ensures provenance columns/index exist on account_companies (default 'unverified_historical').
 * 4. @deprecated For runtime boot: schema DDL is managed by `db/001..019.sql` (`npm run db:migrate`).
 *    Kept exported for idempotency/isolation unit & live-DB tests only.
 */
export async function runEnsureMultiCompanyTables(dbPool) {
  if (!dbPool) return
  await dbPool.query(`
    create table if not exists companies (
      id         text primary key,
      code       text not null,
      name       text not null,
      is_active  boolean not null default true,
      created_at timestamptz not null default now()
    );
    insert into companies (id, code, name, is_active)
    values
      ('nkp', 'NKP', 'PT Nusa Karya Pembangunan', true),
      ('phl', 'PHL', 'PT Putra Hegar Lugina', true)
    on conflict (id) do nothing;

    create table if not exists account_companies (
      username   text not null references accounts (username) on delete cascade,
      company_id text not null references companies (id) on delete cascade,
      role       text not null check (role in ('dev', 'admin', 'user')),
      created_at timestamptz not null default now(),
      primary key (username, company_id)
    );
    create index if not exists account_companies_company_idx on account_companies (company_id);

    alter table if exists account_companies
      add column if not exists provenance_status text not null default 'unverified_historical',
      add column if not exists provenance_verified_by text,
      add column if not exists provenance_verified_at timestamptz;
    create index if not exists account_companies_prov_idx on account_companies (username, provenance_status);

    alter table if exists employees
      add column if not exists home_company_id text,
      add column if not exists pool_scope text not null default 'shared',
      add column if not exists mobilization_status text not null default 'tersedia';

    alter table if exists projects
      add column if not exists company_id text not null default 'shared';

    alter table if exists archive_documents
      add column if not exists company_id text not null default 'nkp';

    alter table if exists activity_logs
      add column if not exists company_id text not null default 'system';

    create table if not exists role_elevation_requests (
      id                text primary key,
      username          text not null references accounts (username) on delete cascade,
      company_id        text not null references companies (id) on delete cascade,
      requested_minutes integer not null check (requested_minutes >= 1 and requested_minutes <= 1440),
      approved_minutes  integer check (approved_minutes is null or (approved_minutes >= 1 and approved_minutes <= 1440)),
      reason            text not null default '',
      status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'revoked')),
      elevated_until    timestamptz,
      decided_by        text,
      created_at        timestamptz not null default now(),
      resolved_at       timestamptz
    );
    create index if not exists role_elevation_user_idx on role_elevation_requests (username, company_id, status);
    create index if not exists role_elevation_created_idx on role_elevation_requests (created_at desc);

    create table if not exists employee_loans (
      id                  text primary key,
      employee_id         integer not null references employees (id) on delete cascade,
      owner_company_id    text not null references companies (id) on delete cascade,
      borrower_company_id text not null references companies (id) on delete cascade,
      project_name        text not null,
      start_date          text not null default '',
      end_date            text not null default '',
      approval_mode       text not null default 'request' check (approval_mode in ('request', 'direct')),
      direct_note         text not null default '',
      status              text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'returned')),
      requested_by        text not null,
      approved_by         text,
      created_at          timestamptz not null default now(),
      resolved_at         timestamptz
    );
    create index if not exists employee_loans_emp_idx on employee_loans (employee_id, status);
    create index if not exists employee_loans_borrower_idx on employee_loans (borrower_company_id, status);

    alter table companies               enable row level security;
    alter table account_companies       enable row level security;
    alter table role_elevation_requests enable row level security;
    alter table employee_loans          enable row level security;
  `)
}

/**
 * Pure membership row resolver enforcing fail-closed behavior and OOD-4.1-1 (no dev auto-expansion).
 * - Accounts with explicit DB rows receive ONLY those rows.
 * - Global 'dev' accounts with 0 DB rows receive [] (zero implicit cross-company expansion).
 * - Accounts with 0 DB rows receive [] (fail-closed) across production and unknown/unverified env.
 * - Optional dev-only fallback requires BOTH resolveVerifiedRuntimeEnvironment(env).isVerifiedDevelopment === true
 *   AND explicit allowDevFallback === true (or SIDANDI_ALLOW_EMPTY_MEMBERSHIP_FALLBACK === '1').
 */
export function resolveEffectiveMembershipRows({
  dbRows,
  companies,
  globalRole,
  env = process.env,
  allowDevFallback,
} = {}) {
  const cleanRole = String(globalRole || 'user').trim().toLowerCase()
  const activeCompanies = Array.isArray(companies) ? companies : []
  const rows = Array.isArray(dbRows) ? [...dbRows] : []

  if (rows.length > 0) {
    return rows
  }

  // Two-key fail-closed check: only verified 'development' + explicit opt-in allows empty-membership fallback
  const runtimeEnv = resolveVerifiedRuntimeEnvironment(env)
  const fallbackEnabled =
    allowDevFallback !== undefined
      ? allowDevFallback === true
      : String(env?.SIDANDI_ALLOW_EMPTY_MEMBERSHIP_FALLBACK || '') === '1'

  if (runtimeEnv.isVerifiedDevelopment === true && fallbackEnabled === true) {
    return activeCompanies.map((c) => ({
      company_id: c.id,
      role: cleanRole,
      code: c.code,
      name: c.name,
    }))
  }

  return []
}

/** Fail-closed company context returned when a non-dev user has 0 active company memberships. */
export function buildFailClosedCompanyContext() {
  return {
    activeCompanyId: null,
    activeCompanyCode: '',
    activeCompanyName: '',
    baseRole: 'none',
    effectiveRole: 'none',
    elevatedUntil: null,
    accessibleCompanyIds: [],
    memberships: [],
  }
}
