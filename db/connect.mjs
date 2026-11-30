// Pembuat koneksi PostgreSQL (Supabase) yang dipakai server dan skrip db.
import fs from 'node:fs'

// Baca file .env di folder proyek (jika ada) agar tidak perlu `set` manual di setiap jendela.
// Variabel yang sudah ada di environment tidak ditimpa. Butuh Node 20.12+/21.7+; di versi lebih lama dilewati.
try {
  process.loadEnvFile('.env')
} catch {
  // .env tidak ada atau Node terlalu lama: abaikan
}

export async function createPool() {
  const url = String(process.env.DATABASE_URL || '').trim()
  if (!url) throw new Error('DATABASE_URL belum diisi.')

  let mod
  try {
    mod = await import('pg')
  } catch {
    throw new Error('Paket "pg" belum terpasang. Jalankan: npm install')
  }
  const { Pool } = mod.default || mod

  // DATABASE_SSL: require (default) | disable.
  // Isi DATABASE_CA_FILE dengan sertifikat CA dari dashboard Supabase agar sertifikat server
  // diverifikasi penuh. Tanpa itu, koneksi tetap terenkripsi tetapi sertifikat tidak diverifikasi.
  const sslMode = String(process.env.DATABASE_SSL || 'require').toLowerCase()
  let ssl = false
  if (sslMode !== 'disable') {
    const caFile = String(process.env.DATABASE_CA_FILE || '').trim()
    ssl = caFile
      ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true }
      : { rejectUnauthorized: false }
  }

  const max = Math.min(20, Math.max(1, Number(process.env.DATABASE_POOL_MAX) || 5))
  const pool = new Pool({
    connectionString: url,
    ssl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  pool.on('error', (err) => console.error('[DB] kesalahan koneksi idle:', err.message))
  return pool
}