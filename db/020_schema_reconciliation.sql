-- Gate AUDIT-1 (OOD-DB-FRESH-PROVISION = Option A, CRIT-01):
-- Idempotent schema reconciliation matching db/005_multi_company & runtime contracts,
-- sessions.access_expires_at persistence, duplicate index cleanup from db/019,
-- and missing composite tenant indexes.

-- 1. Reconcile multi-company columns on employees & projects in case 005 ran before core tables existed.
--    Constraints/defaults strictly match db/005_multi_company.sql & runtime employees.mjs / projects.mjs.
alter table if exists employees
  add column if not exists home_company_id text,
  add column if not exists pool_scope text not null default 'shared',
  add column if not exists mobilization_status text not null default 'tersedia';

alter table if exists projects
  add column if not exists company_id text not null default 'shared';

alter table if exists projects
  alter column geofence_radius_m set default 250;

-- 2. Persist Field short-lived access token expiry (HIGH-BE-02)
alter table if exists sessions
  add column if not exists access_expires_at timestamptz;

update sessions
   set access_expires_at = least(expires_at, created_at + interval '30 minutes')
 where coalesce(client_type, 'web') = 'field'
   and access_expires_at is null;

-- 3. Drop duplicate indexes introduced alongside 001/009 in db/019_ddl_parity_and_deprecation.sql
drop index if exists idx_sessions_expires_at;
drop index if exists sessions_refresh_hash_idx;
drop index if exists idx_activity_logs_created_at;

-- 4. Missing composite & multi-tenant query indexes
create index if not exists idx_archive_documents_company_created
  on archive_documents (company_id, created_at desc);

create index if not exists idx_archive_documents_r2_key
  on archive_documents (r2_key);

create index if not exists idx_activity_logs_company_created
  on activity_logs (company_id, created_at desc);

create index if not exists idx_projects_company_id
  on projects (company_id);

create index if not exists idx_employees_home_company_pool
  on employees (home_company_id, pool_scope);

create index if not exists idx_employee_loans_owner_status
  on employee_loans (owner_company_id, status);

create index if not exists idx_sessions_username_lower
  on sessions (lower(username));
