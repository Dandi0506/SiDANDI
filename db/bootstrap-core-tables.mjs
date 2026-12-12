// Dedicated Pre-Migrate Bootstrap Script untuk Fresh Test / Staging Database (P1-BLK-05, Opsi 1).
// Menggunakan definisi aktual `ensureEmployeesTable()` dan `ensureProjectsTable()` dari preview-server.mjs
// tanpa mengubah struktur maupun migrasi existing db/001..db/008.
//
// Urutan eksekusi pada Fresh DB:
//   1) node db/bootstrap-core-tables.mjs
//   2) npm run db:migrate   (menjalankan db/001..db/009 secara berurutan)
//
// Script ini 100% idempotent (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS)
// dan aman dijalankan berulang kali tanpa menghapus atau mengubah data.

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPool } from './connect.mjs'

export const BOOTSTRAP_EMPLOYEES_SQL = `
  create table if not exists employees (
    id serial primary key,
    kode_unik varchar(32) not null unique,
    nama varchar(200) not null,
    nip varchar(100) not null,
    jabatan varchar(150) not null,
    unit varchar(150) not null,
    status varchar(20) not null default 'Aktif'
      check (status in ('Aktif', 'Cuti', 'Nonaktif')),
    skk text,
    template_url text,
    placeholders jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index if not exists idx_employees_status on employees (status);
  create index if not exists idx_employees_nama on employees (nama);
  create index if not exists idx_employees_placeholders_gin on employees using gin (placeholders);
  alter table employees enable row level security;
`

export const BOOTSTRAP_PROJECTS_SQL = `
  create table if not exists projects (
    id serial primary key,
    kode varchar(50) not null unique,
    nama varchar(250) not null,
    pic varchar(150) not null default '-',
    periode varchar(120) not null default '-',
    progres integer not null default 0 check (progres >= 0 and progres <= 100),
    status varchar(20) not null default 'Berjalan'
      check (status in ('Berjalan', 'Selesai', 'Tertunda')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index if not exists idx_projects_status on projects (status);
  alter table projects enable row level security;
`

export const BOOTSTRAP_SESSIONS_COMPAT_SQL = `
  alter table if exists sessions add column if not exists access_expires_at timestamptz;
`

export async function bootstrapCoreTables(pool) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(BOOTSTRAP_EMPLOYEES_SQL)
    await client.query(BOOTSTRAP_PROJECTS_SQL)
    await client.query(BOOTSTRAP_SESSIONS_COMPAT_SQL)
    await client.query('commit')
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

const isDirectRun =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectRun) {
  let pool
  try {
    pool = await createPool()
  } catch (err) {
    console.error('GAGAL:', err.message)
    process.exit(1)
  }
  try {
    await pool.query('select 1')
    console.log('Koneksi database OK. Menjalankan bootstrap tabel inti (employees & projects)...')
    await bootstrapCoreTables(pool)
    console.log('- employees: siap (CREATE TABLE IF NOT EXISTS + indexes + RLS)')
    console.log('- projects : siap (CREATE TABLE IF NOT EXISTS + index + RLS)')
    console.log('Bootstrap selesai. Lanjutkan dengan: npm run db:migrate')
  } catch (err) {
    console.error('GAGAL bootstrap tabel inti:', err.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
