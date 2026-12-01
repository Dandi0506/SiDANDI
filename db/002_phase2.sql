-- SiDANDI Fase 2: penyimpanan data aplikasi (pengganti localStorage).
--   kv_shared : data bersama semua user (daftar jabatan dan perusahaan). Pakai nomor versi untuk deteksi bentrok.
--   kv_user   : data pribadi per user (draf form, snapshot, timesheet, thread AI, hasil generate CV).
-- Pegawai dan proyek TIDAK memakai tabel ini; keduanya sudah punya tabel dan API sendiri.

create table if not exists kv_shared (
  key        text primary key,
  value      text not null,
  version    integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text not null default 'system'
);

create table if not exists kv_user (
  username   text not null references accounts (username) on delete cascade,
  key        text not null,
  value      text not null,
  version    integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (username, key)
);

alter table kv_shared enable row level security;
alter table kv_user   enable row level security;
