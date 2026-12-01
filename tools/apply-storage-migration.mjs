// Menerapkan pemindahan penyimpanan (localStorage -> server) pada proyek SiDANDI.
//
// Pemakaian dari folder proyek:
//   node tools/apply-storage-migration.mjs --dry-run    (hanya menampilkan rencana)
//   node tools/apply-storage-migration.mjs              (menerapkan)
//
// Yang dilakukan (aman diulang; file yang sudah diubah dilewati):
//  1. preview-server.mjs : tambah impor server-store.mjs + 2 kait (pembuatan rute dan pemanggilan rute).
//  2. src/**/*.ts(x)     : `localStorage.getItem/setItem/removeItem` -> `store.*` (kecuali alamat API).
//  3. src/App.tsx        : bungkus tampilan utama dengan <StoreGate> (memuat data dari server dulu).
// Akhir baris (CRLF/LF) setiap file dipertahankan.
import fs from 'node:fs'
import path from 'node:path'

const DRY = process.argv.includes('--dry-run')
const root = process.cwd()
const log = []
let problems = 0

const readText = (file) => {
  const raw = fs.readFileSync(file, 'utf8')
  return { text: raw.replace(/\r\n/g, '\n'), crlf: raw.includes('\r\n') }
}
const writeText = (file, text, crlf) => {
  if (!DRY) fs.writeFileSync(file, crlf ? text.replace(/\n/g, '\r\n') : text, 'utf8')
}
const fail = (msg) => {
  problems += 1
  log.push(`  ! ${msg}`)
}

// ---- 0. Pastikan file baru sudah disalin ----
for (const f of ['server-store.mjs', 'src/store.ts', 'src/components/StoreGate.tsx', 'src/apiBase.ts']) {
  if (!fs.existsSync(path.join(root, f))) fail(`File ${f} belum ada. Salin isi zip migrasi ke folder proyek terlebih dahulu.`)
}
if (problems) {
  console.log(log.join('\n'))
  process.exit(1)
}

// ---- 1. Server ----
{
  const file = path.join(root, 'preview-server.mjs')
  const { text, crlf } = readText(file)
  if (text.includes('createStoreRoutes')) {
    log.push('preview-server.mjs : sudah terpasang, dilewati')
  } else {
    let s = text
    const needed = [
      'requireIdentity', 'requireRole', 'sendJson', 'readRawBody', 'withFileLock',
      'writeJsonAtomic', 'ensureDataDir', 'DATA_DIR', 'ACTIVITY_LOGS_FILE', 'appendServerActivityLog', 'dbPool',
    ]
    const missing = needed.filter((n) => !new RegExp(`\\b${n}\\b`).test(s))
    if (missing.length) {
      fail(`preview-server.mjs tidak memuat: ${missing.join(', ')}. Kait tidak dipasang; lihat server-store.mjs untuk kebutuhan helper.`)
    } else {
      const importLine = "import { createStoreRoutes } from './server-store.mjs'\n"
      const anchorImport = "import { createPool } from './db/connect.mjs'\n"
      if (s.includes(anchorImport)) s = s.replace(anchorImport, anchorImport + importLine)
      else {
        const imports = [...s.matchAll(/^import .*\n/gm)]
        if (!imports.length) fail('Tidak menemukan baris import di preview-server.mjs')
        else {
          const last = imports[imports.length - 1]
          s = s.slice(0, last.index + last[0].length) + importLine + s.slice(last.index + last[0].length)
        }
      }

      const create = `const storeRoutes = createStoreRoutes({
  getPool: () => dbPool,
  requireIdentity,
  requireRole,
  sendJson,
  readRawBody,
  withFileLock,
  writeJsonAtomic,
  ensureDataDir,
  dataDir: DATA_DIR,
  activityLogsFile: ACTIVITY_LOGS_FILE,
  appendServerActivityLog,
})

`
      const anchorServer = 'const server = http.createServer('
      const hookAnchor = "    if (req.method === 'GET' && pathname === '/api/health') {"
      if (!s.includes(anchorServer)) fail("Anchor 'const server = http.createServer(' tidak ditemukan")
      else if (!s.includes(hookAnchor)) fail("Anchor route '/api/health' tidak ditemukan")
      else {
        s = s.replace(anchorServer, create + anchorServer)
        s = s.replace(hookAnchor, '    if (await storeRoutes.handle(req, res, pathname, parsedUrl)) return\n\n' + hookAnchor)
        if (!problems) {
          writeText(file, s, crlf)
          log.push('preview-server.mjs : kait penyimpanan dipasang')
        }
      }
    }
  }
}

// ---- 2. Klien: localStorage -> store ----
const SKIP = new Set(['apiBase.ts', 'authFetch.ts', 'store.ts', 'StoreGate.tsx'])
// Halaman/berkas ini hanya menyimpan CACHE data yang sudah memakai API server (pegawai, proyek, log lokal),
// jadi tetap memakai localStorage.
const KEEP_LOCAL = new Set(['PegawaiPage.tsx', 'ProyekPage.tsx', 'App.tsx'])
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name)
    return d.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(d.name) ? [full] : []
  })

let filesChanged = 0
let callsChanged = 0
for (const file of walk(path.join(root, 'src'))) {
  if (SKIP.has(path.basename(file)) || KEEP_LOCAL.has(path.basename(file))) continue
  const { text, crlf } = readText(file)
  if (!/localStorage\.(getItem|setItem|removeItem)\(/.test(text)) continue
  let count = 0
  let s = text.replace(/localStorage\.(getItem|setItem|removeItem)\((\s*)(?!STORAGE_API_KEY\b)/g, (_m, fn, ws) => {
    count += 1
    return `store.${fn}(${ws}`
  })
  if (count === 0) continue
  if (!/from '(\.\.?\/)+store'/.test(s)) {
    const rel = path.relative(path.dirname(file), path.join(root, 'src', 'store')).replace(/\\/g, '/')
    const spec = rel.startsWith('.') ? rel : `./${rel}`
    const first = s.search(/^import /m)
    s = first === -1 ? `import { store } from '${spec}'\n` + s : s.slice(0, first) + `import { store } from '${spec}'\n` + s.slice(first)
  }
  writeText(file, s, crlf)
  filesChanged += 1
  callsChanged += count
  log.push(`${path.relative(root, file).replace(/\\/g, '/')} : ${count} pemanggilan -> store`)
}
if (filesChanged === 0) log.push('src/**           : tidak ada localStorage yang perlu diganti (sudah dimigrasi)')

// ---- 3. App.tsx: bungkus dengan StoreGate ----
{
  const file = path.join(root, 'src', 'App.tsx')
  if (fs.existsSync(file)) {
    const { text, crlf } = readText(file)
    if (text.includes('<StoreGate')) {
      log.push('src/App.tsx        : StoreGate sudah terpasang, dilewati')
    } else {
      const open = '  return (\n    <>\n      {isEntering && ('
      const close = '    </>\n  )\n}'
      const iOpen = text.indexOf(open)
      const iClose = text.lastIndexOf(close)
      if (iOpen === -1 || iClose === -1 || iClose < iOpen) {
        fail(
          'src/App.tsx: bentuk return() berbeda dari yang dikenali. Pasang manual: import StoreGate dari ' +
            "'./components/StoreGate' lalu ganti <> ... </> pada return terakhir dengan <StoreGate session={session}> ... </StoreGate>."
        )
      } else {
        let s = text
        s =
          s.slice(0, iClose) +
          '    </StoreGate>\n  )\n}' +
          s.slice(iClose + close.length)
        s = s.replace(open, '  return (\n    <StoreGate session={session}>\n      {isEntering && (')
        const first = s.search(/^import /m)
        s = s.slice(0, first) + "import StoreGate from './components/StoreGate'\n" + s.slice(first)
        writeText(file, s, crlf)
        log.push('src/App.tsx        : dibungkus <StoreGate>')
      }
    }
  } else {
    fail('src/App.tsx tidak ditemukan')
  }
}

console.log((DRY ? '[DRY-RUN] ' : '') + 'Hasil:\n' + log.map((l) => (l.startsWith('  !') ? l : `  - ${l}`)).join('\n'))
if (problems) {
  console.log(`\n${problems} masalah. Perbaiki dulu lalu jalankan ulang.`)
  process.exit(1)
}
console.log(`\nSelesai${DRY ? ' (tidak ada file yang diubah)' : ''}: ${filesChanged} file klien, ${callsChanged} pemanggilan.`)
