-- SiDANDI Hardening (Gate 4.1D Non-Live — Migration 013):
-- Tegakkan append-only pada tabel `approvals` di level database via PostgreSQL trigger
-- `BEFORE UPDATE` & `BEFORE DELETE` (selaras dengan pola `dev_audit_logs` di `db/006_dev_console.sql`).
--
-- Keputusan Owner terkunci:
--   - OOD-3.2-3 = Opsi B (LOCKED):
--     * Pasang DB-level append-only trigger (`trg_approvals_no_update`, `trg_approvals_no_delete`) sekarang.
--     * Pemisahan least-privilege DB role aplikasi dijadwalkan pada setup Production (Jan 2027).
--
-- Invarian:
--   - Independen penuh dari Migration `014` (`db/014_main_provenance_hardening.sql`).
--   - 100% aditif, non-destruktif terhadap baris data, dan idempoten (aman untuk double-run).

create or replace function prevent_approvals_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'approvals bersifat append-only dan tidak dapat diubah atau dihapus';
end;
$$;

do $$
begin
  if to_regclass('public.approvals') is not null then
    drop trigger if exists trg_approvals_no_update on approvals;
    create trigger trg_approvals_no_update
      before update on approvals
      for each row execute function prevent_approvals_mutation();

    drop trigger if exists trg_approvals_no_delete on approvals;
    create trigger trg_approvals_no_delete
      before delete on approvals
      for each row execute function prevent_approvals_mutation();
  end if;
end $$;
