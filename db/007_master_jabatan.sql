-- Fase Master Jabatan Terpusat (100% Database PostgreSQL, Multi-Tenant + RLS)
create table if not exists master_jabatan (
  id                    serial primary key,
  company_id            text not null default 'nkp',
  nama                  text not null,
  uraian_tugas_template text not null default '',
  created_by            text not null default 'system',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create unique index if not exists master_jabatan_company_nama_uidx
  on master_jabatan (company_id, lower(nama));

create index if not exists master_jabatan_company_idx
  on master_jabatan (company_id, nama);

alter table master_jabatan enable row level security;
