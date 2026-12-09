#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createPdfEngine } from '../../../../server/pdfEngine.mjs'
import { resolveCloudPdfAdapterFromEnv } from '../../../../server/pdfCloudAdapters.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..', '..', '..', '..')

function parseArgs(argv) {
  const out = { url: '', runTests: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--test') {
      out.runTests = true
    } else if (arg === '--url' && argv[i + 1]) {
      out.url = String(argv[i + 1]).trim().replace(/\/+$/, '')
      i += 1
    } else if (arg.startsWith('--url=')) {
      out.url = arg.slice('--url='.length).trim().replace(/\/+$/, '')
    }
  }
  return out
}

function flagEnv(name) {
  const val = String(process.env[name] ?? '').trim()
  return val ? 'SET (redacted)' : 'unset'
}

async function probeRemoteHealth(baseUrl) {
  const startedAt = Date.now()
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(10000),
    })
    const elapsedMs = Date.now() - startedAt
    const json = await res.json().catch(() => null)
    console.log(`\n[Remote Health] ${baseUrl}/api/health -> HTTP ${res.status} (${elapsedMs} ms)`)
    if (json && typeof json === 'object') {
      console.log(`  ok         : ${String(json.ok)}`)
      console.log(`  pdf field  : ${String(json.pdf ?? json.pdfEngine ?? 'unknown')}`)
    }
  } catch (err) {
    const elapsedMs = Date.now() - startedAt
    console.error(`\n[Remote Health] GAGAL (${elapsedMs} ms): ${err?.message || err}`)
    process.exitCode = 1
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  console.log('=== SiDANDI PDF Server Reliability Diagnostics ===')
  console.log(`Workspace : ${ROOT_DIR}`)
  console.log(`Platform  : ${process.platform} / Node ${process.version}`)

  const requiredFiles = [
    'server/pdfEngine.mjs',
    'server/pdfCloudAdapters.mjs',
    'server/routes/templates.mjs',
    'src/previewPdfServer.ts',
    'src/components/previewModeHook.ts',
    'src/components/PdfCanvasPreview.tsx',
    'src/features/dokumen/docxPreviewPrep.ts',
    'src/docxFontFallback.ts',
    'docker/fonts-local.conf',
    'Dockerfile',
    'index.html',
  ]

  console.log('\n[File Integritas]')
  let missingCount = 0
  for (const rel of requiredFiles) {
    const exists = fs.existsSync(path.join(ROOT_DIR, rel))
    if (!exists) missingCount += 1
    console.log(`  ${exists ? 'OK ' : 'ERR'} ${rel}`)
  }

  console.log('\n[Environment PDF (Secret-Safe)]')
  console.log(`  PDF_ENGINE                    : ${process.env.PDF_ENGINE || '(auto)'}`)
  console.log(`  PDF_CONVERTER_URL             : ${process.env.PDF_CONVERTER_URL ? 'SET' : 'unset'}`)
  console.log(`  PDF_CONVERTER_API_KEY         : ${flagEnv('PDF_CONVERTER_API_KEY')}`)
  console.log(`  PDF_CONVERTER_MODE            : ${process.env.PDF_CONVERTER_MODE || '(auto)'}`)
  console.log(`  GOOGLE_DRIVE_SERVICE_ACCOUNT  : ${flagEnv('GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON')}`)
  console.log(`  GOOGLE_DRIVE_CLIENT_EMAIL     : ${flagEnv('GOOGLE_DRIVE_CLIENT_EMAIL')}`)
  console.log(`  GOOGLE_DRIVE_PRIVATE_KEY      : ${flagEnv('GOOGLE_DRIVE_PRIVATE_KEY')}`)
  console.log(`  PDF_TIMEOUT_SECONDS           : ${process.env.PDF_TIMEOUT_SECONDS || '60 (default)'}`)
  console.log(`  PDF_MAX_QUEUE                 : ${process.env.PDF_MAX_QUEUE || '6 (default)'}`)
  console.log(`  PDF_CLOUD_CONCURRENCY         : ${process.env.PDF_CLOUD_CONCURRENCY || '4 (default)'}`)
  console.log(`  PDF_CACHE_MB                  : ${process.env.PDF_CACHE_MB || '64 (default)'}`)
  console.log(`  SIDANDI_SKIP_PDF_WARMUP       : ${process.env.SIDANDI_SKIP_PDF_WARMUP || '0 (default)'}`)

  const cloudAdapter = resolveCloudPdfAdapterFromEnv(process.env)
  const engine = createPdfEngine()
  await engine.detect()
  const status = engine.getStatus()

  console.log('\n[Engine Terdeteksi]')
  console.log(`  Cloud Adapter : ${cloudAdapter ? `${cloudAdapter.engine} (${cloudAdapter.version})` : 'none'}`)
  console.log(`  Active Engine : ${status.engine || 'none'}`)
  console.log(`  Version       : ${status.version || '-'}`)

  if (args.url) {
    await probeRemoteHealth(args.url)
  }

  if (args.runTests) {
    console.log('\n[Menjalankan Unit Test PDF & Font]')
    const res = spawnSync(
      process.execPath,
      ['--test', 'tests/pdf-font-optimization.test.mjs', 'tests/docx-font-fallback.test.ts'],
      { cwd: ROOT_DIR, stdio: 'inherit' }
    )
    if (res.status !== 0) {
      process.exitCode = res.status || 1
    }
  }

  if (missingCount > 0) {
    process.exitCode = 1
  }
}

void main()
