-- Migrasi 017: Metadata SPMK / Kontrak & Checklist Hasil Pekerjaan pada tabel projects
alter table projects
  add column if not exists spmk_metadata jsonb not null default '{}'::jsonb;
