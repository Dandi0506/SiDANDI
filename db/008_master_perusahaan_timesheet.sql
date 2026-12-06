-- Migrasi Total Data Bisnis: Master Perusahaan & Timesheet (100% PostgreSQL, Multi-Tenant + RLS)
create table if not exists master_perusahaan (
  id         serial primary key,
  company_id text not null default 'nkp',
  nama       text not null,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists master_perusahaan_company_nama_uidx
  on master_perusahaan (company_id, lower(nama));

create index if not exists master_perusahaan_company_idx
  on master_perusahaan (company_id, nama);

alter table master_perusahaan enable row level security;

create table if not exists user_timesheets (
  id         serial primary key,
  company_id text not null default 'nkp',
  username   text not null,
  week_key   text not null default 'default',
  rows_json  jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create unique index if not exists user_timesheets_scope_uidx
  on user_timesheets (company_id, lower(username), week_key);

alter table user_timesheets enable row level security;
