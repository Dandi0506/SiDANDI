#!/usr/bin/env node
/**
 * SiDANDI Local-Only Virtual Load Test (100+ Virtual Users)
 *
 * ATURAN KEAMANAN:
 * 1. Hanya mengizinkan target http://localhost atau http://127.0.0.1 (menolak keras URL eksternal/production).
 * 2. Read-only & non-destruktif: secara default menjalankan instance preview-server.mjs terisolasi
 *    dengan temp SIDANDI_DATA_DIR, tanpa DATABASE_URL dan tanpa R2.
 * 3. Menggunakan Node.js native (fetch + perf_hooks) tanpa tool eksternal.
 */
import { performance } from 'node:perf_hooks'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import PizZip from 'pizzip'

const execFileAsync = promisify(execFile)

const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

function assertLocalhostUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`URL tidak valid: "${rawUrl}"`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(
      `DITOLAK KERAS: Load test hanya boleh diarahkan ke localhost / 127.0.0.1! Target "${rawUrl}" diblokir demi keamanan production.`
    )
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`DITOLAK: Hanya protokol http:// lokal yang diizinkan (bukan ${parsed.protocol}).`)
  }
  return parsed.origin
}

function buildMinimalDocxBuffer(uniqueLabel) {
  const fixedDate = new Date(2020, 0, 1, 0, 0, 0, 0)
  const zip = new PizZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    { date: fixedDate }
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
    { date: fixedDate }
  )
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    { date: fixedDate }
  )
  const escaped = String(uniqueLabel).replace(/[<>&'"]/g, '')
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body><w:p><w:r><w:t>SiDANDI Load Test Document — ${escaped}</w:t></w:r></w:p></w:body>` +
      '</w:document>',
    { date: fixedDate }
  )
  return Buffer.from(zip.generate({ type: 'uint8array' }))
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function summarizeResults(name, results, elapsedMs) {
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b)
  let ok2xx = 0
  let rateOrQueue = 0
  let err5xx = 0
  let otherErr = 0
  let cacheHitL1 = 0
  let cacheMiss = 0

  for (const r of results) {
    if (r.status >= 200 && r.status < 300) ok2xx++
    else if (r.status === 429 || r.status === 503) rateOrQueue++
    else if (r.status >= 500) err5xx++
    else otherErr++

    if (r.cacheHeader === 'HIT-L1' || r.cacheHeader === 'HIT-L2') cacheHitL1++
    else if (r.cacheHeader === 'MISS') cacheMiss++
  }

  const total = results.length
  const elapsedSec = Math.max(0.001, elapsedMs / 1000)
  return {
    name,
    total,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    rps: Number((total / elapsedSec).toFixed(2)),
    ok2xx,
    rateOrQueue,
    err5xx,
    otherErr,
    errorRatePct: Number((((total - ok2xx) / Math.max(1, total)) * 100).toFixed(2)),
    cacheHitL1,
    cacheMiss,
    p50: Number(percentile(latencies, 50).toFixed(1)),
    p95: Number(percentile(latencies, 95).toFixed(1)),
    p99: Number(percentile(latencies, 99).toFixed(1)),
    max: Number((latencies[latencies.length - 1] ?? 0).toFixed(1)),
  }
}

async function sampleProcessMemoryMb(serverPid) {
  if (process.platform === 'win32') {
    try {
      const cmd = `
        $nodeMb = 0; $loMb = 0; $loCount = 0;
        $p = Get-Process -Id ${serverPid} -ErrorAction SilentlyContinue;
        if ($p) { $nodeMb = [math]::Round($p.WorkingSet64 / 1MB, 1) }
        $los = Get-Process soffice* -ErrorAction SilentlyContinue;
        if ($los) {
          $loCount = @($los).Count;
          $loMb = [math]::Round((($los | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1);
        }
        Write-Output "$nodeMb,$loMb,$loCount"
      `
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', cmd], {
        timeout: 4000,
      })
      const [nodeMb, loMb, loCount] = String(stdout).trim().split(',').map(Number)
      return {
        nodeMb: Number.isFinite(nodeMb) ? nodeMb : 0,
        loMb: Number.isFinite(loMb) ? loMb : 0,
        loCount: Number.isFinite(loCount) ? loCount : 0,
      }
    } catch {
      return { nodeMb: 0, loMb: 0, loCount: 0 }
    }
  }
  return { nodeMb: 0, loMb: 0, loCount: 0 }
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`)
      if (res.ok) return await res.json()
    } catch {
      // masih booting
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Server lokal ${baseUrl} tidak merespons /api/health dalam ${timeoutMs}ms.`)
}

async function timedRequest(url, init = {}) {
  const t0 = performance.now()
  try {
    const res = await fetch(url, init)
    await res.arrayBuffer()
    return {
      status: res.status,
      ms: performance.now() - t0,
      cacheHeader: res.headers.get('x-pdf-cache') || '',
      engineHeader: res.headers.get('x-pdf-engine') || '',
    }
  } catch {
    return {
      status: 0,
      ms: performance.now() - t0,
      cacheHeader: '',
      engineHeader: '',
    }
  }
}

async function runScenarioA(baseUrl, headers, sharedDocx) {
  // Warm up 1 request agar L1 cache terisi, lalu 100 VU mengakses /api/health + POST /api/preview-pdf (3 ronde = 600 req)
  const warmup = await timedRequest(`${baseUrl}/api/preview-pdf`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: sharedDocx,
  })
  if (warmup.status !== 200) {
    throw new Error(`Warmup Skenario A gagal (HTTP ${warmup.status})`)
  }

  const results = []
  const tStart = performance.now()
  const vus = Array.from({ length: 100 }, async () => {
    for (let round = 0; round < 3; round++) {
      const rHealth = await timedRequest(`${baseUrl}/api/health`)
      results.push(rHealth)
      const rPreview = await timedRequest(`${baseUrl}/api/preview-pdf`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: sharedDocx,
      })
      results.push(rPreview)
    }
  })
  await Promise.all(vus)
  return summarizeResults('Skenario A: 100 VU Browsing + Cache HIT (600 req)', results, performance.now() - tStart)
}

async function runScenarioB(baseUrl, headers, concurrency) {
  const payloads = Array.from({ length: concurrency }, (_, i) =>
    buildMinimalDocxBuffer(`BURST-${concurrency}-DOC-${i + 1}-${Date.now()}`)
  )
  const tStart = performance.now()
  const results = await Promise.all(
    payloads.map((buf) =>
      timedRequest(`${baseUrl}/api/preview-pdf`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: buf,
      })
    )
  )
  return summarizeResults(
    `Skenario B (${concurrency} Concurrent Cold Render)`,
    results,
    performance.now() - tStart
  )
}

async function runScenarioC(baseUrl, headers, sharedDocx, durationSec = 35) {
  const results = []
  const tStart = performance.now()
  const deadline = tStart + durationSec * 1000
  let coldSeq = 0

  const vus = Array.from({ length: 100 }, async (_, vuIdx) => {
    // Stagger awal agar tidak semua 100 VU menembak di milidetik ke-0
    await new Promise((r) => setTimeout(r, (vuIdx % 25) * 120))
    while (performance.now() < deadline) {
      const roll = Math.random()
      let res
      if (roll < 0.40) {
        res = await timedRequest(`${baseUrl}/api/health`)
      } else if (roll < 0.85) {
        res = await timedRequest(`${baseUrl}/api/preview-pdf`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/octet-stream' },
          body: sharedDocx,
        })
      } else {
        const uniqueBuf = buildMinimalDocxBuffer(`MIXED-COLD-${++coldSeq}-VU${vuIdx}`)
        res = await timedRequest(`${baseUrl}/api/preview-pdf`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/octet-stream' },
          body: uniqueBuf,
        })
      }
      results.push(res)

      const thinkMs = 2000 + Math.floor(Math.random() * 3000)
      if (performance.now() + thinkMs >= deadline) break
      await new Promise((r) => setTimeout(r, thinkMs))
    }
  })

  await Promise.all(vus)
  return summarizeResults(
    `Skenario C: Mixed 100 VU (${durationSec}s, 85% HIT/read + 15% Cold)`,
    results,
    performance.now() - tStart
  )
}

async function main() {
  const args = process.argv.slice(2)
  const urlArgIdx = args.indexOf('--url')
  const durArgIdx = args.indexOf('--duration')
  const durationSec = durArgIdx >= 0 ? Math.max(15, Number(args[durArgIdx + 1]) || 35) : 35

  const PORT = 3099
  const targetUrl = assertLocalhostUrl(urlArgIdx >= 0 ? args[urlArgIdx + 1] : `http://127.0.0.1:${PORT}`)
  const useExternalLocal = urlArgIdx >= 0

  let tempRoot = ''
  let serverProc = null
  let memSampler = null
  let peakNodeMb = 0
  let peakLoMb = 0
  let peakTotalMb = 0
  let maxLoProcs = 0

  try {
    const devPass = 'LoadTestLocal#2026'
    if (!useExternalLocal) {
      tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sidandi-loadtest-'))
      const dataDir = path.join(tempRoot, 'data')
      const templatesDir = path.join(tempRoot, 'templates')
      await fsp.mkdir(dataDir, { recursive: true })
      await fsp.mkdir(templatesDir, { recursive: true })

      const loCandidates = [
        process.env.SOFFICE_PATH,
        'C:\\Program Files\\LibreOffice\\program\\soffice.com',
        'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com',
        'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
        'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
      ].filter(Boolean)
      const foundLo = loCandidates.find((p) => fs.existsSync(p)) || ''

      serverProc = spawn(process.execPath, ['preview-server.mjs'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(PORT),
          DATABASE_URL: '',
          R2_ACCOUNT_ID: '',
          R2_ACCESS_KEY_ID: '',
          R2_SECRET_ACCESS_KEY: '',
          NODE_ENV: 'development',
          SIDANDI_ENV: 'development',
          SIDANDI_FILE_MODE_TEST_MEMBERSHIPS: JSON.stringify({ dev: { nkp: 'dev' } }),
          SIDANDI_DATA_DIR: dataDir,
          SIDANDI_TEMPLATES_DIR: templatesDir,
          SIDANDI_DEV_PASSWORD: devPass,
          SIDANDI_SKIP_PDF_WARMUP: '1',
          ...(foundLo ? { PDF_ENGINE: 'libreoffice', SOFFICE_PATH: foundLo } : {}),
        },
        stdio: 'ignore',
      })

      memSampler = setInterval(async () => {
        if (!serverProc?.pid) return
        const snap = await sampleProcessMemoryMb(serverProc.pid)
        peakNodeMb = Math.max(peakNodeMb, snap.nodeMb)
        peakLoMb = Math.max(peakLoMb, snap.loMb)
        peakTotalMb = Math.max(peakTotalMb, snap.nodeMb + snap.loMb)
        maxLoProcs = Math.max(maxLoProcs, snap.loCount)
      }, 500)
    }

    const health = await waitForHealth(targetUrl)
    console.log('=== SiDANDI Local Load Test ===')
    console.log(`Target : ${targetUrl}`)
    console.log(`Engine : ${health.pdf} (${health.pdfVersion || 'n/a'})`)
    console.log('')

    // Login untuk mendapatkan bearer token valid (read-only)
    const loginRes = await fetch(`${targetUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dev', password: devPass }),
    })
    const loginData = await loginRes.json().catch(() => ({}))
    if (!loginRes.ok || !loginData.token) {
      throw new Error(`Login lokal gagal (HTTP ${loginRes.status}): ${loginData.error || 'unknown'}`)
    }

    const authHeaders = {
      Authorization: `Bearer ${loginData.token}`,
      'X-Company-Id': 'nkp',
    }

    const sharedDocx = buildMinimalDocxBuffer('SHARED-CACHE-HIT-DOCX')

    const report = []
    console.log('[1/4] Menjalankan Skenario A (100 VU Browsing + Cache HIT)...')
    report.push(await runScenarioA(targetUrl, authHeaders, sharedDocx))

    console.log('[2/4] Menjalankan Skenario B1 (5 Concurrent Cold Render)...')
    report.push(await runScenarioB(targetUrl, authHeaders, 5))

    console.log('[3/4] Menjalankan Skenario B2 (10 Concurrent Cold Render)...')
    report.push(await runScenarioB(targetUrl, authHeaders, 10))

    console.log(`[4/4] Menjalankan Skenario C (Mixed 100 VU, ${durationSec} detik)...`)
    report.push(await runScenarioC(targetUrl, authHeaders, sharedDocx, durationSec))

    // Tunggu sebentar agar proses LibreOffice terakhir selesai cleanly
    await new Promise((r) => setTimeout(r, 1500))
    const postSnap = serverProc?.pid ? await sampleProcessMemoryMb(serverProc.pid) : { nodeMb: 0, loMb: 0, loCount: 0 }

    console.log('\n=== RINGKASAN METRIK (JSON) ===')
    console.log(
      JSON.stringify(
        {
          engine: health.pdf,
          pdfVersion: health.pdfVersion || '',
          memory: {
            peakNodeMb: Number(peakNodeMb.toFixed(1)),
            peakLibreOfficeMb: Number(peakLoMb.toFixed(1)),
            peakCombinedMb: Number(peakTotalMb.toFixed(1)),
            maxConcurrentLoProcs: maxLoProcs,
            postTestLoProcs: postSnap.loCount,
          },
          scenarios: report,
        },
        null,
        2
      )
    )
  } finally {
    if (memSampler) clearInterval(memSampler)
    if (serverProc && !serverProc.killed) {
      serverProc.kill()
      await new Promise((r) => setTimeout(r, 800))
    }
    if (tempRoot) {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    }
  }
}

main().catch((err) => {
  console.error('[LoadTest Error]', err?.message || err)
  process.exit(1)
})
