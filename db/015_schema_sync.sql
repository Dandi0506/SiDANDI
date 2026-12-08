-- 015_schema_sync.sql — Idempotent sync between db/ migrations and runtime DDL (additive only)

-- 1) Pastikan tabel sessions memiliki kolom client_type dan created_at pada DB yang diprovision via db:migrate
alter table if exists sessions
  add column if not exists client_type varchar(16) not null default 'web',
  add column if not exists created_at timestamptz not null default now();

-- 2) Pastikan tabel cv_drafts tersedia melalui jalur migrasi standar (beserta RLS konsisten)
create table if not exists cv_drafts (
  username    varchar(64) primary key,
  folder      varchar(120) not null default '',
  file_name   varchar(200) not null default '',
  employee_id varchar(64),
  values_json jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table cv_drafts enable row level security;
