-- SiDANDI Hardening (Gate 4.1B — Migration 014):
-- Penegakan provenance membership multi-perusahaan, rekonsiliasi akun OOD-4.1-2,
-- default `activity_logs.company_id = 'system'` (MA-09), dan kolom anti-replay TOTP `user_2fa` (MA-05).
--
-- Keputusan Owner terkunci:
--   - OOD-3.2-4 / OOD-4.1-2 (LOCKED):
--     * Pertahankan akun `dev` dengan status `auto_expanded`.
--     * Cabut akses & hapus akun bawaan sistem `admin` dan `user` (`created_by = 'system'`) secara aman.
--     * Promosikan akun `penguji` (`nkp`, `phl`, role `user`) menjadi `verified_explicit`.
--     * Pertahankan `mobile`, `user1`, dan baris historis lain sebagai `unverified_historical`.
--
-- Invarian:
--   - Independen penuh dari nomor migrasi `013` (dicadangkan untuk OOD-3.2-3 / Gate 4.1D).
--   - 100% idempoten (aman dijalankan berulang) dan TANPA `CROSS JOIN` akun x perusahaan.

-- 1) Kolom provenance pada `account_companies`
alter table if exists account_companies
  add column if not exists provenance_status      text        not null default 'unverified_historical',
  add column if not exists provenance_verified_by text,
  add column if not exists provenance_verified_at timestamptz;

do $$
begin
  if to_regclass('public.account_companies') is not null then
    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.account_companies'::regclass
         and conname = 'account_companies_provenance_status_chk'
    ) then
      alter table account_companies
        add constraint account_companies_provenance_status_chk
        check (provenance_status in ('verified_explicit', 'unverified_historical', 'auto_expanded'));
    end if;
  end if;
end $$;

create index if not exists account_companies_prov_idx
  on account_companies (username, provenance_status);

-- 2) Rekonsiliasi akun & provenance (OOD-4.1-2 LOCKED) — guarded & idempoten
do $$
begin
  if to_regclass('public.accounts') is not null then
    -- a) Cabut seluruh sesi & membership akun bawaan sistem `admin` dan `user`
    if to_regclass('public.account_companies') is not null then
      delete from account_companies ac
       using accounts a
       where ac.username = a.username
         and lower(a.username) in ('admin', 'user')
         and lower(a.created_by) = 'system';
    end if;

    if to_regclass('public.sessions') is not null then
      delete from sessions s
       using accounts a
       where s.username = a.username
         and lower(a.username) in ('admin', 'user')
         and lower(a.created_by) = 'system';
    end if;

    -- b) Hapus akun bawaan sistem `admin` dan `user` hanya bila tidak dirujuk FK ON DELETE RESTRICT
    if to_regclass('public.approvals') is not null and to_regclass('public.attendances') is not null then
      execute $del$
        delete from accounts a
         where lower(a.username) in ('admin', 'user')
           and lower(a.created_by) = 'system'
           and not exists (
             select 1 from approvals ap where lower(ap.actor_username) = lower(a.username)
           )
           and not exists (
             select 1 from attendances at
              where lower(at.recorded_by) = lower(a.username)
                 or lower(at.reviewed_by) = lower(a.username)
           )
      $del$;
    elsif to_regclass('public.approvals') is not null then
      execute $del$
        delete from accounts a
         where lower(a.username) in ('admin', 'user')
           and lower(a.created_by) = 'system'
           and not exists (
             select 1 from approvals ap where lower(ap.actor_username) = lower(a.username)
           )
      $del$;
    elsif to_regclass('public.attendances') is not null then
      execute $del$
        delete from accounts a
         where lower(a.username) in ('admin', 'user')
           and lower(a.created_by) = 'system'
           and not exists (
             select 1 from attendances at
              where lower(at.recorded_by) = lower(a.username)
                 or lower(at.reviewed_by) = lower(a.username)
           )
      $del$;
    else
      delete from accounts a
       where lower(a.username) in ('admin', 'user')
         and lower(a.created_by) = 'system';
    end if;

    -- c) Pertahankan akun `dev` sebagai `auto_expanded`
    if to_regclass('public.account_companies') is not null then
      update account_companies ac
         set provenance_status = 'auto_expanded',
             provenance_verified_by = null,
             provenance_verified_at = null
        from accounts a
       where ac.username = a.username
         and (lower(ac.username) = 'dev' or lower(a.role) = 'dev')
         and ac.provenance_status is distinct from 'auto_expanded';

      -- d) Promosikan akun `penguji` untuk (nkp, user) dan (phl, user) -> `verified_explicit`
      if exists (select 1 from accounts where lower(username) = 'penguji') then
        update account_companies ac
           set provenance_status = 'verified_explicit',
               provenance_verified_by = 'owner_ood_4_1_2',
               provenance_verified_at = coalesce(ac.provenance_verified_at, now())
         where lower(ac.username) = 'penguji'
           and ac.company_id in ('nkp', 'phl')
           and lower(ac.role) = 'user'
           and (
             ac.provenance_status is distinct from 'verified_explicit'
             or ac.provenance_verified_by is distinct from 'owner_ood_4_1_2'
           );
      end if;
    end if;
    -- e) Akun historis lain (mis. `mobile`, `user1`) tetap dipertahankan sebagai `unverified_historical`.
  end if;
end $$;

-- 3) Persiapan `activity_logs.company_id` (MA-09: default `'system'` tanpa mengubah baris historis)
alter table if exists activity_logs
  add column if not exists company_id text not null default 'system';

do $$
begin
  if to_regclass('public.activity_logs') is not null then
    alter table activity_logs
      alter column company_id set default 'system';
  end if;
end $$;

-- 4) Persiapan `user_2fa.last_used_totp_step` (MA-05: TOTP anti-replay pada Gate 4.1C)
alter table if exists user_2fa
  add column if not exists last_used_totp_step bigint;
