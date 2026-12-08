// SiDANDI PreToolUse safety hook for run_command.
// Blocks accidental execution of:
// - `npm test` / `npm.cmd test` / `npm run test` (package.json glob includes live-DB field-live-pg.test.mjs)
// - `db:migrate` / `db/migrate.mjs`
// - Direct invocation of `tests/field-live-pg.test.mjs` or `tests/tenant-isolation.test.mjs`

import fs from 'node:fs'

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

function inspectCommand(cmd) {
  const text = String(cmd || '')

  if (/\bnpm(?:\.cmd)?\s+(?:run\s+)?test(?:\s|$|;|&|\||")/i.test(text)) {
    return {
      blocked: true,
      reason:
        'DIBLOKIR oleh sidandi-safety-gate: `npm test` menjalankan glob default termasuk tests/field-live-pg.test.mjs yang menulis ke Supabase DEVELOPMENT. Gunakan `node --test <daftar-file-unit-eksplisit>` (lihat docs/ACTIVE_GATE.md).',
    }
  }

  if (/db:migrate|db[\\/]migrate\.mjs/i.test(text)) {
    return {
      blocked: true,
      reason:
        'DIBLOKIR oleh sidandi-safety-gate: eksekusi migrasi database (`db:migrate`) memerlukan otorisasi eksplisit Owner di luar alur normal sub-gate.',
    }
  }

  if (/field-live-pg\.test\.mjs|tenant-isolation\.test\.mjs/i.test(text)) {
    return {
      blocked: true,
      reason:
        'DIBLOKIR oleh sidandi-safety-gate: `field-live-pg.test.mjs` dan `tenant-isolation.test.mjs` menulis/mengakses Supabase DEVELOPMENT saat .env tersedia. Jalankan hanya file unit/mock non-live eksplisit.',
    }
  }

  return { blocked: false }
}

function main() {
  const raw = readStdin()
  let payload = {}
  try {
    payload = raw ? JSON.parse(raw) : {}
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }))
    return
  }

  const commandLine = payload?.toolCall?.args?.CommandLine ?? ''
  const verdict = inspectCommand(commandLine)

  if (verdict.blocked) {
    process.stdout.write(JSON.stringify({ decision: 'deny', reason: verdict.reason }))
    return
  }

  process.stdout.write(JSON.stringify({ decision: 'allow' }))
}

main()
