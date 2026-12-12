// Menjalankan semua db/*.sql secara berurutan, masing-masing dalam satu transaksi.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPool } from './connect.mjs'
import { bootstrapCoreTables } from './bootstrap-core-tables.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
let pool
try {
  pool = await createPool()
} catch (err) {
  console.error('GAGAL:', err.message)
  process.exit(1)
}
try {
  await pool.query('select 1')
  console.log('Koneksi database OK.')
  await bootstrapCoreTables(pool)
  console.log('- Core tables (employees & projects): siap')
  await pool.query(
    'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())'
  )
  const files = fs.readdirSync(dir).filter((f) => /^\d+.*\.sql$/.test(f)).sort()
  for (const file of files) {
    const done = await pool.query('select 1 from schema_migrations where name = $1', [file])
    if (done.rowCount > 0) {
      console.log(`- ${file}: sudah diterapkan, dilewati`)
      continue
    }
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'))
      await client.query('insert into schema_migrations (name) values ($1)', [file])
      await client.query('commit')
      console.log(`- ${file}: diterapkan`)
    } catch (err) {
      await client.query('rollback').catch(() => {})
      throw new Error(`Migrasi ${file} gagal: ${err.message}`)
    } finally {
      client.release()
    }
  }
  console.log('Selesai.')
} catch (err) {
  console.error('GAGAL:', err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
