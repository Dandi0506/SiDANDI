// Impor sekali jalan: data/accounts.json dan data/activity-logs.json -> database.
// Aman diulang (data yang sudah ada dilewati, tidak ditimpa).
import fs from 'node:fs'
import path from 'node:path'
import { createPool } from './connect.mjs'

const dataDir = path.join(process.cwd(), 'data')
const readJson = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'))
  } catch {
    return fallback
  }
}

let pool
try {
  pool = await createPool()
} catch (err) {
  console.error('GAGAL:', err.message)
  process.exit(1)
}
try {
  const accounts = readJson('accounts.json', {})
  let accNew = 0
  for (const [username, a] of Object.entries(accounts)) {
    if (!a?.salt || !a?.hash || !['dev', 'admin', 'user'].includes(a.role)) continue
    const r = await pool.query(
      `insert into accounts (username, role, nama_lengkap, salt, hash, created_at, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (username) do nothing`,
      [username, a.role, a.namaLengkap || '', a.salt, a.hash, a.createdAt || new Date().toISOString(), a.createdBy || 'system']
    )
    accNew += r.rowCount
  }
  console.log(`Akun: ${accNew} baru dari ${Object.keys(accounts).length} di file.`)

  const logs = readJson('activity-logs.json', [])
  let logNew = 0
  for (const l of Array.isArray(logs) ? logs : []) {
    const ts = new Date(l.timestamp)
    const r = await pool.query(
      `insert into activity_logs (client_id, created_at, actor, role, category, action, detail)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (client_id) where client_id is not null do nothing`,
      [
        String(l.id || ''),
        Number.isNaN(ts.getTime()) ? new Date().toISOString() : ts.toISOString(),
        String(l.actor || 'guest'),
        String(l.role || 'user'),
        String(l.category || 'sistem'),
        String(l.action || 'Aktivitas'),
        String(l.detail || ''),
      ]
    )
    logNew += r.rowCount
  }
  console.log(`Log: ${logNew} baru dari ${Array.isArray(logs) ? logs.length : 0} di file.`)
} catch (err) {
  console.error('GAGAL:', err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
