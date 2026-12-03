-- SiDANDI Fase 6 (Developer Console — Fase 0 & 1):
-- Control Plane tables: dev_audit_logs (append-only via DB trigger),
-- dev_deployments, dev_feature_flags, dan dev_ai_traces (metadata saja, tanpa konten rahasia).
-- Semua tabel mengaktifkan RLS tanpa policy publik (selaras 001..005.sql).

create table if not exists dev_audit_logs (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor      text not null,
  action     text not null,
  target     text not null default '',
  reason     text not null default '',
  risk_level text not null default 'low' check (risk_level in ('low', 'medium', 'high', 'critical')),
  meta_json  jsonb not null default '{}'::jsonb,
  ip_hash    text not null default ''
);
create index if not exists dev_audit_logs_created_idx on dev_audit_logs (created_at desc);
create index if not exists dev_audit_logs_actor_idx   on dev_audit_logs (actor, created_at desc);

-- Tegakkan append-only di level database agar tidak dapat dibypass dari aplikasi
create or replace function prevent_dev_audit_logs_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'dev_audit_logs bersifat append-only dan tidak dapat diubah atau dihapus';
end;
$$;

drop trigger if exists trg_dev_audit_logs_no_update on dev_audit_logs;
create trigger trg_dev_audit_logs_no_update
  before update on dev_audit_logs
  for each row execute function prevent_dev_audit_logs_mutation();

drop trigger if exists trg_dev_audit_logs_no_delete on dev_audit_logs;
create trigger trg_dev_audit_logs_no_delete
  before delete on dev_audit_logs
  for each row execute function prevent_dev_audit_logs_mutation();

-- Riwayat boot & deployment server (Fase 1)
create table if not exists dev_deployments (
  id           text primary key,
  started_at   timestamptz not null default now(),
  app_version  text not null default '0.0.0',
  node_version text not null default '',
  git_commit   text not null default '',
  environment  text not null default 'development',
  status       text not null default 'ready' check (status in ('starting', 'ready', 'degraded', 'failed'))
);
create index if not exists dev_deployments_started_idx on dev_deployments (started_at desc);

-- Fondasi Feature Flags (diaktifkan di Fase 3)
create table if not exists dev_feature_flags (
  key         text primary key,
  enabled     boolean not null default false,
  description text not null default '',
  scope       text not null default 'global',
  updated_at  timestamptz not null default now(),
  updated_by  text not null default 'system'
);

-- Fondasi AI Trace Metadata (diaktifkan di Fase 5; dilarang menyimpan isi percakapan)
create table if not exists dev_ai_traces (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  mode              text not null default 'general',
  model             text not null default '',
  prompt_tokens     integer not null default 0,
  completion_tokens integer not null default 0,
  latency_ms        integer not null default 0,
  has_action        boolean not null default false,
  status            text not null default 'ok'
);
create index if not exists dev_ai_traces_created_idx on dev_ai_traces (created_at desc);

alter table dev_audit_logs    enable row level security;
alter table dev_deployments   enable row level security;
alter table dev_feature_flags enable row level security;
alter table dev_ai_traces     enable row level security;
