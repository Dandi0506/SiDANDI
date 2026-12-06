-- SiDANDI Field (Phase 1): Skema Inti Penugasan, Absensi Lapangan, Timesheet, Media, Approval & Sync.
-- Authoritative Reference: Technical Specification v2.1 (AUD-01 s/d AUD-11, D-1 s/d D-9).
-- 100% non-destruktif & idempotent (aman diulang via `npm run db:migrate`).
-- Seluruh tabel baru mengaktifkan Row Level Security (RLS) tanpa policy publik (selaras db/001..db/008).

-- 1) Perluasan non-destruktif pada tabel existing
alter table if exists accounts
  add column if not exists employee_id integer references employees (id) on delete set null;

create unique index if not exists accounts_employee_id_uidx
  on accounts (employee_id) where employee_id is not null;

alter table if exists projects
  add column if not exists timezone varchar(40) not null default 'Asia/Jakarta',
  add column if not exists site_lat double precision,
  add column if not exists site_lng double precision,
  add column if not exists geofence_radius_m integer not null default 250,
  add column if not exists start_date date,
  add column if not exists end_date date;

do $$
begin
  if to_regclass('public.projects') is not null then
    if not exists (select 1 from pg_constraint where conname = 'projects_site_lat_chk') then
      alter table projects
        add constraint projects_site_lat_chk
        check (site_lat is null or (site_lat >= -90 and site_lat <= 90));
    end if;
    if not exists (select 1 from pg_constraint where conname = 'projects_site_lng_chk') then
      alter table projects
        add constraint projects_site_lng_chk
        check (site_lng is null or (site_lng >= -180 and site_lng <= 180));
    end if;
    if not exists (select 1 from pg_constraint where conname = 'projects_geofence_radius_chk') then
      alter table projects
        add constraint projects_geofence_radius_chk
        check (geofence_radius_m >= 25 and geofence_radius_m <= 10000);
    end if;
    if not exists (select 1 from pg_constraint where conname = 'projects_date_range_chk') then
      alter table projects
        add constraint projects_date_range_chk
        check (end_date is null or start_date is null or end_date >= start_date);
    end if;
  end if;
end
$$;

alter table if exists sessions
  add column if not exists device_id varchar(80),
  add column if not exists refresh_hash varchar(128);

create unique index if not exists sessions_refresh_hash_uidx
  on sessions (refresh_hash) where refresh_hash is not null;

-- 2) Penugasan Tenaga Ahli ke Proyek (Utama / Pengganti + KSO opsional)
create table if not exists project_assignments (
  id                   uuid primary key,
  company_id           text not null references companies (id) on delete restrict,
  project_id           integer not null references projects (id) on delete restrict,
  employee_id          integer not null references employees (id) on delete restrict,
  assignment_role      varchar(20) not null default 'primary'
    check (assignment_role in ('primary', 'replacement')),
  replaced_employee_id integer references employees (id) on delete set null,
  replacement_reason   text not null default '',
  loan_id              text references employee_loans (id) on delete set null,
  supervisor_username  text references accounts (username) on delete set null,
  start_date           date not null,
  end_date             date not null,
  status               varchar(20) not null default 'active'
    check (status in ('active', 'ended', 'cancelled')),
  created_by           text not null default 'system',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint project_assignments_id_company_emp_uk unique (id, company_id, employee_id),
  check (end_date >= start_date)
);

create index if not exists project_assignments_emp_idx
  on project_assignments (employee_id, status, start_date, end_date);
create index if not exists project_assignments_proj_idx
  on project_assignments (project_id, status);
create index if not exists project_assignments_company_idx
  on project_assignments (company_id, status);
create index if not exists project_assignments_supervisor_idx
  on project_assignments (supervisor_username) where supervisor_username is not null;

-- 3) Pelacakan Media Foto Lapangan (R2 prefix Field/, reserve-first anti-orphan & anti-photo-replay)
create table if not exists field_media (
  id                   uuid primary key,
  company_id           text not null references companies (id) on delete restrict,
  employee_id          integer not null references employees (id) on delete restrict,
  r2_key               text not null unique,
  mime_type            varchar(40) not null
    check (mime_type in ('image/jpeg', 'image/webp')),
  size_bytes           integer not null check (size_bytes > 0 and size_bytes <= 1048576),
  sha256               varchar(64) not null,
  status               varchar(16) not null default 'staged'
    check (status in ('staged', 'attached', 'deleted')),
  attached_entity_type varchar(32)
    check (attached_entity_type is null or attached_entity_type in ('attendance', 'timesheet_entry')),
  attached_entity_id   uuid,
  created_at           timestamptz not null default now()
);

create index if not exists field_media_emp_idx on field_media (employee_id, created_at desc);
create index if not exists field_media_staged_idx on field_media (status, created_at) where status = 'staged';

-- 4) Absensi Lapangan (Strictly 1 sesi/hari/proyek/penugasan + dukungan WIB/WITA/WIT & shift lintas tengah malam)
create table if not exists attendances (
  id                   uuid primary key,
  client_event_id      uuid not null unique,
  company_id           text not null,
  employee_id          integer not null,
  assignment_id        uuid not null,
  work_date            date not null,
  attendance_type      varchar(16) not null check (attendance_type in ('check_in', 'check_out')),
  paired_check_in_id   uuid references attendances (id) on delete set null,
  client_timestamp     timestamptz not null,
  server_received_at   timestamptz not null default now(),
  timezone             varchar(40) not null default 'Asia/Jakarta',
  lat                  double precision,
  lng                  double precision,
  accuracy_m           real,
  gps_status           varchar(24) not null default 'ok'
    check (gps_status in ('ok', 'denied', 'unavailable', 'low_accuracy')),
  distance_from_site_m integer,
  media_id             uuid references field_media (id) on delete set null,
  photo_r2_key         text,
  photo_bypass_reason  text not null default '',
  verification_flags   jsonb not null default '[]'::jsonb,
  created_at           timestamptz not null default now(),
  constraint attendances_assignment_scope_fk
    foreign key (assignment_id, company_id, employee_id)
    references project_assignments (id, company_id, employee_id)
    on delete restrict,
  constraint attendances_pairing_chk
    check (
      (attendance_type = 'check_in' and paired_check_in_id is null) or
      (attendance_type = 'check_out' and paired_check_in_id is not null)
    )
);

create unique index if not exists attendances_daily_type_uidx
  on attendances (employee_id, assignment_id, work_date, attendance_type);
create unique index if not exists attendances_paired_check_in_uidx
  on attendances (paired_check_in_id) where paired_check_in_id is not null;
create index if not exists attendances_open_checkin_idx
  on attendances (employee_id, assignment_id, client_timestamp desc)
  where attendance_type = 'check_in';
create index if not exists attendances_company_date_idx
  on attendances (company_id, work_date desc);
create index if not exists attendances_emp_date_idx
  on attendances (employee_id, work_date desc);

-- 5) Header Timesheet Harian (mendukung submit & bulk-approve mingguan/bulanan via batch_period & submission_batch_id)
create table if not exists timesheets (
  id                  uuid primary key,
  company_id          text not null,
  employee_id         integer not null,
  assignment_id       uuid not null,
  work_date           date not null,
  batch_period        varchar(7) not null check (batch_period ~ '^\d{4}-\d{2}$'),
  submission_batch_id uuid,
  attendance_in_id    uuid references attendances (id) on delete set null,
  total_minutes       integer not null default 0 check (total_minutes >= 0 and total_minutes <= 1440),
  status              varchar(20) not null default 'draft'
    check (status in ('draft', 'submitted', 'approved', 'rejected')),
  revision_no         integer not null default 1 check (revision_no >= 1),
  submitted_at        timestamptz,
  approved_at         timestamptz,
  approved_by         text references accounts (username) on delete set null,
  rejection_remarks   text not null default '',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint timesheets_assignment_scope_fk
    foreign key (assignment_id, company_id, employee_id)
    references project_assignments (id, company_id, employee_id)
    on delete restrict
);

create unique index if not exists timesheets_emp_asn_date_uidx
  on timesheets (employee_id, assignment_id, work_date);
create index if not exists timesheets_company_status_idx
  on timesheets (company_id, status, work_date desc);
create index if not exists timesheets_emp_period_idx
  on timesheets (employee_id, batch_period, work_date desc);
create index if not exists timesheets_submission_batch_idx
  on timesheets (submission_batch_id) where submission_batch_id is not null;

-- 6) Rincian Aktivitas Pekerjaan Harian (terpisah tegas dari attendance; timestamptz untuk dukungan shift malam)
create table if not exists timesheet_entries (
  id               uuid primary key,
  client_event_id  uuid not null unique,
  timesheet_id     uuid not null references timesheets (id) on delete cascade,
  start_at         timestamptz not null,
  end_at           timestamptz not null,
  duration_minutes integer not null check (duration_minutes > 0 and duration_minutes <= 1440),
  category         varchar(80) not null default 'Pengawasan Lapangan',
  description      text not null check (length(trim(description)) > 0),
  media_id         uuid references field_media (id) on delete set null,
  photo_r2_key     text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (end_at > start_at)
);

create index if not exists timesheet_entries_ts_start_idx
  on timesheet_entries (timesheet_id, start_at);

-- 7) Jejak Persetujuan & Penolakan (Immutable Audit Trail)
create table if not exists approvals (
  id             uuid primary key,
  company_id     text not null references companies (id) on delete restrict,
  entity_type    varchar(24) not null check (entity_type in ('timesheet', 'attendance')),
  entity_id      uuid not null,
  revision_no    integer not null default 1 check (revision_no >= 1),
  action         varchar(24) not null check (action in ('submitted', 'approved', 'rejected', 'revised')),
  actor_username text not null references accounts (username) on delete restrict,
  remarks        text not null default '',
  created_at     timestamptz not null default now()
);

create index if not exists approvals_entity_idx
  on approvals (entity_type, entity_id, created_at desc);

-- 8) Log Idempotensi & Sinkronisasi Offline (global UUID PK + payload_hash deteksi reuse key)
create table if not exists sync_logs (
  client_event_id  uuid primary key,
  username         text not null references accounts (username) on delete cascade,
  device_id        varchar(80) not null default '',
  entity_type      varchar(32) not null,
  payload_hash     varchar(64) not null,
  target_entity_id uuid,
  status           varchar(20) not null check (status in ('applied', 'duplicate', 'conflict', 'rejected')),
  client_timestamp timestamptz not null,
  server_synced_at timestamptz not null default now(),
  detail           text not null default ''
);

create index if not exists sync_logs_user_time_idx
  on sync_logs (username, server_synced_at desc);

-- 9) Row Level Security (tanpa policy publik — akses hanya lewat role pemilik DB di backend)
alter table project_assignments enable row level security;
alter table field_media         enable row level security;
alter table attendances         enable row level security;
alter table timesheets          enable row level security;
alter table timesheet_entries   enable row level security;
alter table approvals           enable row level security;
alter table sync_logs           enable row level security;
