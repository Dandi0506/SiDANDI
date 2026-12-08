-- SiDANDI Attendance (Gate 3.1 — Migration 012):
-- Perluasan aditif kontrak absensi v2 pada `attendances` (11 kolom + 2 index)
-- dan `approvals` (1 kolom `change_payload jsonb` khusus action = 'revised').
--
-- Keputusan Owner terkunci:
--   - D1: `supervisor_verified` tidak dimasukkan ke `verification_level`.
--   - D2 / Opsi A: `review_status` memakai nilai kanonis `'pending'` untuk review queue.
--   - D3: `legacy_recorded` & `legacy_unknown` terpisah dari kehadiran recognized (tanpa mass UPDATE).
--   - Provenance opsional menggunakan NULL (bukan empty string); actor FK memakai ON DELETE RESTRICT.
--
-- Konvensi: dijalankan dalam 1 transaksi atomik oleh `db/migrate.mjs`.
-- 100% aditif, non-destruktif, dan idempotent (aman untuk double-run).

-- 1) Perluasan aditif 11 kolom pada `attendances`
alter table if exists attendances
  add column if not exists attendance_method  varchar(32) not null default 'legacy_unknown',
  add column if not exists attendance_source  varchar(32) not null default 'legacy_unknown',
  add column if not exists verification_level varchar(32) not null default 'legacy_unknown',
  add column if not exists review_status      varchar(32) not null default 'legacy_recorded',
  add column if not exists revision_no        integer     not null default 1,
  add column if not exists recorded_by        text,
  add column if not exists reviewed_by        text,
  add column if not exists reviewed_at        timestamptz,
  add column if not exists review_reason      text,
  add column if not exists source_reference   text,
  add column if not exists device_id          varchar(80);

-- 2) CHECK constraints & FK ON DELETE RESTRICT pada `attendances` (idempotent via pg_constraint)
do $$
begin
  if to_regclass('public.attendances') is not null then
    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_attendance_method_chk'
    ) then
      alter table attendances
        add constraint attendances_attendance_method_chk
        check (attendance_method in (
          'legacy_unknown',
          'biometric',
          'digital_non_biometric',
          'offline_fallback',
          'traditional'
        ));
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_attendance_source_chk'
    ) then
      alter table attendances
        add constraint attendances_attendance_source_chk
        check (attendance_source in (
          'legacy_unknown',
          'field_pwa_online',
          'field_pwa_offline_sync',
          'supervisor_entry',
          'admin_reconciliation',
          'operator_proposal',
          'paper_sheet_import'
        ));
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_verification_level_chk'
    ) then
      alter table attendances
        add constraint attendances_verification_level_chk
        check (verification_level in (
          'legacy_unknown',
          'authenticated_session',
          'manual_recorded',
          'biometric_verified'
        ));
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_review_status_chk'
    ) then
      alter table attendances
        add constraint attendances_review_status_chk
        check (review_status in (
          'legacy_recorded',
          'recorded_direct',
          'auto_verified',
          'pending',
          'approved',
          'rejected',
          'recorded_by_authority'
        ));
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_revision_no_chk'
    ) then
      alter table attendances
        add constraint attendances_revision_no_chk
        check (revision_no >= 1);
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_recorded_by_fkey'
    ) then
      alter table attendances
        add constraint attendances_recorded_by_fkey
        foreign key (recorded_by) references accounts (username) on delete restrict;
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_reviewed_by_fkey'
    ) then
      alter table attendances
        add constraint attendances_reviewed_by_fkey
        foreign key (reviewed_by) references accounts (username) on delete restrict;
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_review_reason_chk'
    ) then
      alter table attendances
        add constraint attendances_review_reason_chk
        check (review_reason is null or length(trim(review_reason)) > 0);
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_source_reference_chk'
    ) then
      alter table attendances
        add constraint attendances_source_reference_chk
        check (source_reference is null or length(trim(source_reference)) > 0);
    end if;

    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.attendances'::regclass
         and conname = 'attendances_device_id_chk'
    ) then
      alter table attendances
        add constraint attendances_device_id_chk
        check (device_id is null or length(trim(device_id)) > 0);
    end if;
  end if;
end
$$;

-- 3) Perluasan aditif 1 kolom pada `approvals` (hanya diisi untuk action = 'revised')
alter table if exists approvals
  add column if not exists change_payload jsonb;

-- 4) Dua index minimal berbasis query aktual pada `attendances`
create index if not exists attendances_review_queue_idx
  on attendances (company_id, work_date desc)
  where review_status = 'pending';

create index if not exists attendances_assignment_review_idx
  on attendances (assignment_id, review_status, work_date desc);
