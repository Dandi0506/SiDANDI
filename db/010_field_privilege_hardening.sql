-- SiDANDI Field (Phase 1 Hardening): Pencabutan Table-Level Privileges dari anon, authenticated, dan public.
-- Defense-in-depth melengkapi ENABLE ROW LEVEL SECURITY (mencegah hak TRUNCATE / akses langsung pada 7 tabel Field).
-- 100% non-destruktif, idempotent, dan kompatibel dengan Supabase maupun PostgreSQL standar (guard pg_roles).

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table
      project_assignments,
      field_media,
      attendances,
      timesheets,
      timesheet_entries,
      approvals,
      sync_logs
    from anon;
  end if;

  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table
      project_assignments,
      field_media,
      attendances,
      timesheets,
      timesheet_entries,
      approvals,
      sync_logs
    from authenticated;
  end if;

  revoke all on table
    project_assignments,
    field_media,
    attendances,
    timesheets,
    timesheet_entries,
    approvals,
    sync_logs
  from public;
end
$$;
