-- Gate AUD-5A (OOD-DB-DDL-DEPRECATION = Option A):
-- Parity DDL untuk seluruh tabel inti, kolom tambahan, index, dan RLS yang
-- sebelumnya dijalankan melalui runtime ensure*Table() di preview-server.mjs.
-- Dengan migrasi ini, `npm run db:migrate` (db/001..019.sql) menjamin 100%
-- kesiapan skema database tanpa DDL saat boot produksi.

-- 1. Core Master Tables (employees & projects) + kolom lanjutan lapangan/SPMK
create table if not exists employees (
  id           serial primary key,
  kode_unik    varchar(32) not null unique,
  nama         varchar(200) not null,
  nip          varchar(100) not null,
  jabatan      varchar(150) not null,
  unit         varchar(150) not null,
  status       varchar(20) not null default 'Aktif'
    check (status in ('Aktif', 'Cuti', 'Nonaktif')),
  skk          text,
  template_url text,
  placeholders jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_employees_status on employees (status);
create index if not exists idx_employees_nama on employees (nama);
create index if not exists idx_employees_placeholders_gin on employees using gin (placeholders);
alter table employees enable row level security;

create table if not exists projects (
  id                serial primary key,
  kode              varchar(50) not null unique,
  nama              varchar(250) not null,
  pic               varchar(150) not null default '-',
  periode           varchar(120) not null default '-',
  progres           integer not null default 0 check (progres >= 0 and progres <= 100),
  status            varchar(20) not null default 'Berjalan'
    check (status in ('Berjalan', 'Selesai', 'Tertunda')),
  timezone          varchar(64) not null default 'Asia/Jakarta',
  site_lat          double precision,
  site_lng          double precision,
  geofence_radius_m integer not null default 150,
  start_date        date,
  end_date          date,
  spmk_metadata     jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
alter table projects
  add column if not exists timezone varchar(64) not null default 'Asia/Jakarta',
  add column if not exists site_lat double precision,
  add column if not exists site_lng double precision,
  add column if not exists geofence_radius_m integer not null default 150,
  add column if not exists start_date date,
  add column if not exists end_date date,
  add column if not exists spmk_metadata jsonb not null default '{}'::jsonb;
create index if not exists idx_projects_status on projects (status);
alter table projects enable row level security;

-- 2. Phase 1 Auth / Sessions / Logs + kolom & indeks tambahan
alter table if exists accounts add column if not exists employee_id integer;
alter table if exists accounts enable row level security;

alter table if exists sessions add column if not exists client_type varchar(16) not null default 'web';
alter table if exists sessions add column if not exists device_id varchar(128);
alter table if exists sessions add column if not exists refresh_hash varchar(128);
alter table if exists sessions add column if not exists scope varchar(32) not null default 'full';
alter table if exists sessions add column if not exists created_at timestamptz not null default now();
create index if not exists idx_sessions_expires_at on sessions (expires_at);
create index if not exists sessions_refresh_hash_idx on sessions (refresh_hash) where refresh_hash is not null;
alter table if exists sessions enable row level security;

create index if not exists idx_activity_logs_created_at on activity_logs (created_at desc);
alter table if exists activity_logs enable row level security;

-- 3. Auth Security Tables parity
alter table if exists user_2fa add column if not exists last_used_totp_step bigint;
create index if not exists trusted_devices_user_idx on trusted_devices (username, expires_at);
create unique index if not exists trusted_devices_hash_uidx on trusted_devices (username, device_hash);
alter table if exists auth_role_policies enable row level security;
alter table if exists user_2fa enable row level security;
alter table if exists trusted_devices enable row level security;

-- 4. CV Drafts & Biometric Face Templates RLS/indexes parity
create table if not exists cv_drafts (
  username    varchar(64) primary key,
  folder      varchar(120) not null default '',
  file_name   varchar(200) not null default '',
  employee_id varchar(64),
  values_json jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
alter table cv_drafts enable row level security;

create table if not exists employee_face_templates (
  employee_id   integer primary key references employees (id) on delete cascade,
  descriptor    jsonb not null,
  model_version varchar(64) not null default 'face-api-128d-v1',
  enrolled_by   text not null,
  enrolled_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    text
);
create index if not exists employee_face_templates_active_idx
  on employee_face_templates (employee_id)
  where revoked_at is null;
alter table employee_face_templates enable row level security;
