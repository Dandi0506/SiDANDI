// Phase 3 Gate 5A Remediation — Automated Regression Tests for Targeted Web Dist Cleanup
// Verifies:
// - Test A: Preserve dist/field/** byte-for-byte (SHA-256)
// - Test B: Clean stale Web Admin generated assets (assets/*, index.html, mirrored public/*)
// - Test C: Preserve unrelated protected files in dist/
// - Test D: Repeatability (idempotent across repeated runs)
// - Test E: Both build orders (Main -> Field packaging, and Field packaging -> Main cleanup/build)
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanWebDistOutput, resolveWebCleanupTargets } from '../scripts/cleanWebDist.ts'

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function writeFixture(root, relPath, content) {
  const full = path.join(root, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf8')
  return full
}

describe('Phase 3 Gate 5A Remediation — Targeted Web Dist Cleanup (Preserve dist/field)', () => {
  let tmpRoot = ''
  let outDir = ''
  let publicDir = ''

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sidandi-dist-clean-'))
    outDir = path.join(tmpRoot, 'dist')
    publicDir = path.join(tmpRoot, 'public')
    fs.mkdirSync(outDir, { recursive: true })
    fs.mkdirSync(publicDir, { recursive: true })

    // Representative main public/ assets
    writeFixture(publicDir, 'favicon.svg', '<svg id="web-fav"/>')
    writeFixture(publicDir, 'templates/sample.docx', 'DOCX_BYTES')
    // Even if a stray 'field' directory existed in publicDir, it must NEVER be targeted
    writeFixture(publicDir, 'field/do-not-delete.txt', 'PROTECTED')
  })

  afterEach(() => {
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('Test A — preserves dist/field/** byte-for-byte (SHA-256)', () => {
    const fIndex = writeFixture(outDir, 'field/index.html', '<title>SiDANDI Field</title>')
    const fJs = writeFixture(outDir, 'field/assets/index-abc123.js', 'console.log("field");')
    const fSw = writeFixture(outDir, 'field/sw.js', 'self.addEventListener("install", () => {});')
    const fMan = writeFixture(outDir, 'field/manifest.webmanifest', '{"scope":"/field/"}')

    const beforeHashes = {
      index: sha256(fIndex),
      js: sha256(fJs),
      sw: sha256(fSw),
      man: sha256(fMan),
    }

    const targets = resolveWebCleanupTargets(publicDir)
    assert.equal(targets.includes('field'), false)

    const res = cleanWebDistOutput(outDir, publicDir)
    assert.equal(res.preservedField, true)
    assert.equal(sha256(fIndex), beforeHashes.index)
    assert.equal(sha256(fJs), beforeHashes.js)
    assert.equal(sha256(fSw), beforeHashes.sw)
    assert.equal(sha256(fMan), beforeHashes.man)
  })

  it('Test B — cleans stale Web Admin generated outputs (index.html, assets/*, mirrored public/*)', () => {
    const staleHtml = writeFixture(outDir, 'index.html', '<title>Old Web Admin</title>')
    const staleJs = writeFixture(outDir, 'assets/index-OLDHASH.js', 'old-bundle')
    const staleFav = writeFixture(outDir, 'favicon.svg', '<svg id="old-fav"/>')
    const staleTpl = writeFixture(outDir, 'templates/sample.docx', 'OLD_DOCX')

    const res = cleanWebDistOutput(outDir, publicDir)
    assert.equal(fs.existsSync(staleHtml), false)
    assert.equal(fs.existsSync(staleJs), false)
    assert.equal(fs.existsSync(staleFav), false)
    assert.equal(fs.existsSync(staleTpl), false)
    assert.ok(res.removed.includes('index.html'))
    assert.ok(res.removed.includes('assets'))
    assert.ok(res.removed.includes('favicon.svg'))
    assert.ok(res.removed.includes('templates'))
  })

  it('Test C — preserves unrelated protected files placed in dist/', () => {
    const unrelatedFile = writeFixture(outDir, 'custom-protected.txt', 'DO_NOT_DELETE')
    const unrelatedDirFile = writeFixture(outDir, 'well-known/verify.txt', 'KEEP_ME')
    const beforeHash = sha256(unrelatedFile)

    cleanWebDistOutput(outDir, publicDir)

    assert.equal(fs.existsSync(unrelatedFile), true)
    assert.equal(sha256(unrelatedFile), beforeHash)
    assert.equal(fs.existsSync(unrelatedDirFile), true)
  })

  it('Test D — is repeatable and deterministic across multiple runs', () => {
    const fIndex = writeFixture(outDir, 'field/index.html', '<title>Field</title>')
    writeFixture(outDir, 'assets/stale.js', 'stale')

    const run1 = cleanWebDistOutput(outDir, publicDir)
    assert.ok(run1.removed.includes('assets'))
    assert.equal(run1.preservedField, true)

    const run2 = cleanWebDistOutput(outDir, publicDir)
    assert.deepEqual(run2.removed, [])
    assert.equal(run2.preservedField, true)
    assert.equal(fs.existsSync(fIndex), true)
  })

  it('Test E — supports both build orders (Main -> Field and Field -> Main) without losing either app', () => {
    const simulateMainBuild = (ver) => {
      cleanWebDistOutput(outDir, publicDir)
      writeFixture(outDir, 'index.html', `<title>Web Admin v${ver}</title>`)
      writeFixture(outDir, `assets/web-${ver}.js`, `web-v${ver}`)
      writeFixture(outDir, 'favicon.svg', '<svg id="web-fav"/>')
    }
    const simulateFieldPackage = (ver) => {
      const fieldDir = path.join(outDir, 'field')
      fs.rmSync(fieldDir, { recursive: true, force: true })
      writeFixture(outDir, 'field/index.html', `<title>Field v${ver}</title>`)
      writeFixture(outDir, `field/assets/field-${ver}.js`, `field-v${ver}`)
    }

    // Order 1: Main build -> Field packaging
    simulateMainBuild(1)
    simulateFieldPackage(1)
    assert.equal(fs.existsSync(path.join(outDir, 'index.html')), true)
    assert.equal(fs.existsSync(path.join(outDir, 'assets/web-1.js')), true)
    assert.equal(fs.existsSync(path.join(outDir, 'field/index.html')), true)
    assert.equal(fs.existsSync(path.join(outDir, 'field/assets/field-1.js')), true)

    // Order 2: Field already packaged -> Main build v2 cleans stale web-1.js but preserves field-1.js
    const fieldJsHash = sha256(path.join(outDir, 'field/assets/field-1.js'))
    simulateMainBuild(2)
    assert.equal(fs.existsSync(path.join(outDir, 'assets/web-1.js')), false)
    assert.equal(fs.existsSync(path.join(outDir, 'assets/web-2.js')), true)
    assert.equal(fs.existsSync(path.join(outDir, 'field/index.html')), true)
    assert.equal(sha256(path.join(outDir, 'field/assets/field-1.js')), fieldJsHash)
  })
})
