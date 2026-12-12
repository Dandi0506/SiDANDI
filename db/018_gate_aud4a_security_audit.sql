-- SiDANDI Gate AUD-4A:
-- 1. Kolom sessions.scope untuk token 2FA setup terbatas (OOD-AUTH-2FA-SETUP = Option A).
-- 2. Tabel data_plane_audit_logs bersifat append-only (via DB trigger + RLS aktif)
--    untuk audit trail mutasi sensitif auth & akses perusahaan beserta correlationId (SEC-M1).

alter table sessions add column if not exists scope varchar(32) not null default 'full';

create table if not exists data_plane_audit_logs (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  correlation_id text not null,
  actor          text not null,
  actor_role     text not null default '',
  action         text not null,
  target         text not null default '',
  company_id     text not null default '',
  outcome        text not null default 'success' check (outcome in ('success', 'failure', 'denied')),
  meta_json      jsonb not null default '{}'::jsonb,
  ip_hash        text not null default ''
);

create index if not exists dp_audit_logs_created_idx on data_plane_audit_logs (created_at desc);
create index if not exists dp_audit_logs_corr_idx on data_plane_audit_logs (correlation_id);
create index if not exists dp_audit_logs_actor_idx on data_plane_audit_logs (actor, created_at desc);
create index if not exists dp_audit_logs_company_idx on data_plane_audit_logs (company_id, created_at desc);

alter table data_plane_audit_logs enable row level security;

create or replace function prevent_data_plane_audit_logs_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'data_plane_audit_logs bersifat append-only dan tidak dapat diubah atau dihapus';
end;
$$;

drop trigger if exists trg_dp_audit_no_update on data_plane_audit_logs;
create trigger trg_dp_audit_no_update
  before update on data_plane_audit_logs
  for each row execute function prevent_data_plane_audit_logs_mutation();

drop trigger if exists trg_dp_audit_no_delete on data_plane_audit_logs;
create trigger trg_dp_audit_no_delete
  before delete on data_plane_audit_logs
  for each row execute function prevent_data_plane_audit_logs_mutation();
