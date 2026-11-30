// Pemakaian: node reset-password.mjs <username> <passwordBaru>
// Hentikan server dulu, jalankan dari folder proyek, lalu nyalakan server lagi.
// Mode otomatis: database bila DATABASE_URL diisi, selain itu file data/accounts.json.
import fs from 'node:fs'
import crypto from 'node:crypto'
import { createPool } from './db/connect.mjs'

const [username, password] = process.argv.slice(2)
if (!username || !password || password.length < 8) {
  console.log('Pemakaian: node reset-password.mjs <username> <passwordBaru (min 8 karakter)>')
  process.exit(1)
}
const key = username.trim().toLowerCase()
const salt = crypto.randomBytes(16)
const saltHex = salt.toString('hex')
const hashHex = crypto.scryptSync(password, salt, 64).toString('hex')

if (String(process.env.DATABASE_URL || '').trim()) {
  const pool = await createPool().catch((err) => {
    console.log('GAGAL:', err.message)
    process.exit(1)
  })
  try {
    const r = await pool.query('update accounts set salt = $1, hash = $2 where username = $3', [saltHex, hashHex, key])
    if (r.rowCount === 0) {
      const all = await pool.query('select username from accounts order by username')
      console.log(`Akun "${key}" tidak ada. Akun yang ada: ${all.rows.map((x) => x.username).join(', ')}`)
      process.exit(1)
    }
    // Cabut semua sesi akun ini agar login lama tidak berlaku
    await pool.query('delete from sessions where username = $1', [key])
    console.log(`Password akun "${key}" (database) berhasil diganti.`)
  } finally {
    await pool.end()
  }
} else {
  const file = 'data/accounts.json'
  if (!fs.existsSync(file)) {
    console.log('data/accounts.json belum ada. Jalankan server sekali dulu untuk membuat akun awal.')
    process.exit(1)
  }
  const accounts = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Object.hasOwn(accounts, key)) {
    console.log(`Akun "${key}" tidak ada. Akun yang ada: ${Object.keys(accounts).join(', ')}`)
    process.exit(1)
  }
  accounts[key].salt = saltHex
  accounts[key].hash = hashHex
  fs.writeFileSync(file, JSON.stringify(accounts, null, 2))
  console.log(`Password akun "${key}" (file) berhasil diganti.`)
}
