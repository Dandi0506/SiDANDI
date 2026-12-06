-- SiDANDI Field (Phase 2B Step 2 — DEP-P2B-01 Opsi B):
-- Menambahkan kolom `field_role` pada `project_assignments` untuk memisahkan secara tegas:
--   1. employees.jabatan                   : jabatan umum pegawai
--   2. project_assignments.assignment_role : status penugasan (primary / replacement)
--   3. project_assignments.field_role      : peran operasional proyek (supervisor_engineer / operator_komputer / tenaga_ahli)
--
-- Konvensi: dijalankan dalam 1 transaksi atomik oleh `db/migrate.mjs`.
-- 100% non-destruktif & idempotent (aman untuk double-run).
-- Tidak mengubah migration 009/010, tidak mengubah `employees.jabatan`, tidak mengubah `assignment_role`,
-- dan tidak menambahkan CHECK kaku antara `field_role` dan `supervisor_username`.

alter table if exists project_assignments
  add column if not exists field_role varchar(32) not null default 'tenaga_ahli';

do $$
begin
  if to_regclass('public.project_assignments') is not null then
    if not exists (
      select 1
        from pg_constraint
       where conname = 'project_assignments_field_role_chk'
    ) then
      alter table project_assignments
        add constraint project_assignments_field_role_chk
        check (field_role in ('supervisor_engineer', 'operator_komputer', 'tenaga_ahli'));
    end if;
  end if;
end
$$;

create index if not exists project_assignments_proj_field_role_idx
  on project_assignments (project_id, field_role)
  where status = 'active';
