-- SiDANDI Fase 4: Keamanan Autentikasi (2FA TOTP RFC 6238, Trusted Device, & Kebijakan per Role).

create table if not exists auth_role_policies (
  role        text primary key check (role in ('dev', 'admin', 'user')),
  totp_policy text not null default 'off' check (totp_policy in ('off', 'new_device', 'always')),
  trust_days  integer not null default 30 check (trust_days >= 1 and trust_days <= 90),
  updated_at  timestamptz not null default now(),
  updated_by  text not null default 'system'
);

insert into auth_role_policies (role, totp_policy, trust_days)
values
  ('dev',   'new_device', 30),
  ('admin', 'new_device', 30),
  ('user',  'off',        30)
on conflict (role) do nothing;

create table if not exists user_2fa (
  username    text primary key references accounts (username) on delete cascade,
  totp_secret text not null,
  enabled     boolean not null default false,
  enabled_at  timestamptz,
  updated_at  timestamptz not null default now()
);

create table if not exists trusted_devices (
  id           text primary key,
  username     text not null references accounts (username) on delete cascade,
  device_hash  text not null,
  device_label text not null default '',
  expires_at   timestamptz not null,
  last_used_at timestamptz not null default now(),
  created_at   timestamptz not null default now()
);
create index if not exists trusted_devices_user_idx on trusted_devices (username, expires_at);
create unique index if not exists trusted_devices_hash_uidx on trusted_devices (username, device_hash);

alter table auth_role_policies enable row level security;
alter table user_2fa           enable row level security;
alter table trusted_devices    enable row level security;
