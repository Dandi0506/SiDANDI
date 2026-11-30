-- SiDANDI Fase 1: akun, sesi, log aktivitas.
-- Jalankan lewat: npm run db:migrate   (aman diulang; migrasi yang sudah jalan dilewati)

create table if not exists accounts (
  username     text primary key,
  role         text not null check (role in ('dev', 'admin', 'user')),
  nama_lengkap text not null default '',
  salt         text not null,
  hash         text not null,
  created_at   timestamptz not null default now(),
  created_by   text not null default 'system'
);

-- Hanya hash SHA-256 dari token yang disimpan; token asli tidak pernah masuk database.
create table if not exists sessions (
  token_hash text primary key,
  username   text not null references accounts (username) on delete cascade,
  role       text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists sessions_expires_idx on sessions (expires_at);

create table if not exists activity_logs (
  id         bigint generated always as identity primary key,
  client_id  text,
  created_at timestamptz not null default now(),
  actor      text not null,
  role       text not null,
  category   text not null default 'sistem',
  action     text not null default 'Aktivitas',
  detail     text not null default ''
);
create index if not exists activity_logs_created_idx on activity_logs (created_at desc);
create unique index if not exists activity_logs_client_id_uidx
  on activity_logs (client_id) where client_id is not null;

-- Keamanan: aktifkan RLS TANPA policy. Server memakai role pemilik database (melewati RLS),
-- sedangkan akses lewat API publik Supabase (anon/authenticated) tidak bisa membaca apa pun.
alter table accounts      enable row level security;
alter table sessions      enable row level security;
alter table activity_logs enable row level security;
