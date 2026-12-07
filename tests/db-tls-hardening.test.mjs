// Phase 3 Gate 7E-B — Regression Tests for Production PostgreSQL TLS Hardening
// Covers configuration validation, pg@8.23.1 URL override protection, secret-safe errors,
// development compatibility, and REAL local TLS handshakes via createPool() against
// ephemeral trusted/untrusted CAs and matching/mismatched hostnames.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { createPool, resolveDatabasePoolConfig, validatePemCertificates } from '../db/connect.mjs'

const SECRET_SENTINEL = 'Sup3rS3cretP@ssw0rd!'
const BASE_URL = `postgresql://postgres:${encodeURIComponent(SECRET_SENTINEL)}@db.example.test:5432/postgres`

function findOpenSslBinary() {
  const candidates = [
    process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl',
    'openssl',
  ]
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' })
      return bin
    } catch {
      // try next candidate
    }
  }
  throw new Error('OpenSSL binary not found for generating ephemeral TLS test certificates.')
}

function generateTestPki(tmpDir) {
  const openssl = findOpenSslBinary()
  const minimalConfPath = path.join(tmpDir, 'openssl-minimal.cnf')
  fs.writeFileSync(
    minimalConfPath,
    '[req]\ndistinguished_name = dn\nprompt = no\nx509_extensions = v3_ca\n[dn]\nCN = SiDANDI-Test\n[v3_ca]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign,cRLSign\nsubjectKeyIdentifier = hash\n',
    'utf8'
  )
  const cleanEnv = { ...process.env }
  delete cleanEnv.OPENSSL_CONF

  const run = (args) =>
    execFileSync(openssl, args, {
      cwd: tmpDir,
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

  // 1. Trusted CA
  const trustedCaKey = path.join(tmpDir, 'trusted-ca.key')
  const trustedCaCert = path.join(tmpDir, 'trusted-ca.crt')
  run([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-config', minimalConfPath,
    '-keyout', trustedCaKey,
    '-out', trustedCaCert,
    '-days', '2',
    '-subj', '/CN=SiDANDI-Test-Trusted-CA',
  ])

  // 2. Untrusted CA
  const untrustedCaKey = path.join(tmpDir, 'untrusted-ca.key')
  const untrustedCaCert = path.join(tmpDir, 'untrusted-ca.crt')
  run([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-config', minimalConfPath,
    '-keyout', untrustedCaKey,
    '-out', untrustedCaCert,
    '-days', '2',
    '-subj', '/CN=SiDANDI-Test-Untrusted-CA',
  ])

  const issueLeaf = (prefix, dnsName, caCert, caKey) => {
    const keyPath = path.join(tmpDir, `${prefix}.key`)
    const csrPath = path.join(tmpDir, `${prefix}.csr`)
    const certPath = path.join(tmpDir, `${prefix}.crt`)
    const extPath = path.join(tmpDir, `${prefix}.ext`)
    fs.writeFileSync(
      extPath,
      `subjectAltName=DNS:${dnsName}\nextendedKeyUsage=serverAuth\n`,
      'utf8'
    )
    run([
      'req', '-newkey', 'rsa:2048', '-nodes',
      '-config', minimalConfPath,
      '-keyout', keyPath,
      '-out', csrPath,
      '-subj', `/CN=${dnsName}`,
    ])
    run([
      'x509', '-req', '-in', csrPath,
      '-CA', caCert, '-CAkey', caKey, '-CAcreateserial',
      '-out', certPath, '-days', '2',
      '-extfile', extPath,
    ])
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    }
  }

  return {
    trustedCaPath: trustedCaCert,
    trustedCaPem: fs.readFileSync(trustedCaCert, 'utf8'),
    untrustedCaPath: untrustedCaCert,
    matchingLeaf: issueLeaf('matching', 'localhost', trustedCaCert, trustedCaKey),
    mismatchedLeaf: issueLeaf('mismatched', 'wrong-host.example.test', trustedCaCert, trustedCaKey),
    untrustedLeaf: issueLeaf('untrusted', 'localhost', untrustedCaCert, untrustedCaKey),
  }
}

/**
 * Starts a minimal PostgreSQL-protocol SSLRequest -> TLS upgrade test server.
 * When a client completes the TLS handshake, sets `state.tlsSucceeded = true` and closes cleanly.
 */
async function startPgTlsProbeServer({ key, cert }) {
  const state = { sslRequestReceived: false, tlsSucceeded: false, serverTlsError: null }
  const server = net.createServer((rawSocket) => {
    rawSocket.once('data', (chunk) => {
      // PostgreSQL SSLRequest: 8 bytes (length=8, code=80877103)
      if (chunk.length >= 8 && chunk.readInt32BE(0) === 8 && chunk.readInt32BE(4) === 80877103) {
        state.sslRequestReceived = true
        rawSocket.write('S')
        const tlsSocket = new tls.TLSSocket(rawSocket, {
          isServer: true,
          key,
          cert,
        })
        tlsSocket.once('secure', () => {
          state.tlsSucceeded = true
          // Close immediately after TLS handshake so pg client exits without needing PG auth
          tlsSocket.end()
        })
        tlsSocket.on('error', (err) => {
          state.serverTlsError = err
        })
      } else {
        rawSocket.destroy()
      }
    })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    port: address.port,
    state,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

describe('Phase 3 Gate 7E-B — Production PostgreSQL TLS Hardening', () => {
  let tmpDir = ''
  let pki = null
  let malformedCaPath = ''
  let emptyCaPath = ''

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidandi-tls-test-'))
    pki = generateTestPki(tmpDir)
    malformedCaPath = path.join(tmpDir, 'malformed-ca.crt')
    fs.writeFileSync(
      malformedCaPath,
      '-----BEGIN CERTIFICATE-----\nNOT_A_VALID_DER_PAYLOAD\n-----END CERTIFICATE-----\n',
      'utf8'
    )
    emptyCaPath = path.join(tmpDir, 'empty-ca.crt')
    fs.writeFileSync(emptyCaPath, '   \n', 'utf8')
  })

  after(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('1. accepts Production + valid CA file + DATABASE_SSL=verify-full', () => {
    const cfg = resolveDatabasePoolConfig({
      NODE_ENV: 'production',
      DATABASE_URL: BASE_URL,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    assert.equal(cfg.ssl.rejectUnauthorized, true)
    assert.equal(cfg.ssl.ca, pki.trustedCaPem.trim())
    assert.equal(cfg.ssl.checkServerIdentity, undefined, 'Default Node.js hostname check must stay active')
  })

  it('2. accepts Production + valid inline DATABASE_CA_CERT and rejects dual CA conflict', () => {
    const cfg = resolveDatabasePoolConfig({
      NODE_ENV: 'production',
      DATABASE_URL: BASE_URL,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_CERT: pki.trustedCaPem,
    })
    assert.equal(cfg.ssl.rejectUnauthorized, true)
    assert.ok(cfg.ssl.ca.includes('BEGIN CERTIFICATE'))

    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
          DATABASE_CA_FILE: pki.trustedCaPath,
          DATABASE_CA_CERT: pki.trustedCaPem,
        }),
      /Konflik konfigurasi TLS/
    )
  })

  it('3. rejects Production + missing CA', () => {
    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
        }),
      /mewajibkan sertifikat CA/
    )
  })

  it('4. rejects Production + malformed or empty CA', () => {
    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
          DATABASE_CA_FILE: malformedCaPath,
        }),
      /rusak atau format X\.509 tidak valid/
    )
    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
          DATABASE_CA_FILE: emptyCaPath,
        }),
      /kosong/
    )
    assert.throws(() => validatePemCertificates('plain text not a cert'), /tidak mengandung blok PEM/)
  })

  it('5. rejects Production + missing/unreadable CA file or directory path', () => {
    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
          DATABASE_CA_FILE: path.join(tmpDir, 'does-not-exist.crt'),
        }),
      /tidak ditemukan atau tidak dapat diakses/
    )
    assert.throws(
      () =>
        resolveDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: BASE_URL,
          DATABASE_SSL: 'verify-full',
          DATABASE_CA_FILE: tmpDir,
        }),
      /file sertifikat reguler/
    )
  })

  it('6. rejects Production + DATABASE_SSL=disable, missing, or weaker mode', () => {
    for (const badMode of ['disable', '', 'require', 'no-verify', 'prefer']) {
      assert.throws(
        () =>
          resolveDatabasePoolConfig({
            NODE_ENV: 'production',
            DATABASE_URL: BASE_URL,
            DATABASE_SSL: badMode,
            DATABASE_CA_FILE: pki.trustedCaPath,
          }),
        (err) => {
          assert.ok(!err.message.includes(SECRET_SENTINEL), 'Error must never leak password')
          return /dilarang|mewajibkan DATABASE_SSL=verify-full/.test(err.message)
        }
      )
    }
  })

  it('7. rejects Production + sslmode=disable and conflicting SSL URL parameters without leaking secrets', () => {
    const conflictingQueries = [
      'sslmode=disable',
      'sslmode=require',
      'sslmode=no-verify',
      'sslmode=verify-ca',
      'ssl=false',
      'ssl=0',
      'uselibpqcompat=true',
      'sslrootcert=/tmp/other.crt',
      'sslcert=/tmp/client.crt',
      'sslkey=/tmp/client.key',
      'sslmode=verify-full&sslmode=disable',
      'ssl=true&ssl=false',
      'ssl=true&SSL=false',
      'sslcert=a&SSLCERT=b',
      '%73%73%6C%6D%6F%64%65=verify-full&sslmode=verify-full',
      'sslmode=',
      'ssl=%20',
    ]
    for (const q of conflictingQueries) {
      assert.throws(
        () =>
          resolveDatabasePoolConfig({
            NODE_ENV: 'production',
            DATABASE_URL: `${BASE_URL}?${q}`,
            DATABASE_SSL: 'verify-full',
            DATABASE_CA_FILE: pki.trustedCaPath,
          }),
        (err) => {
          assert.ok(!err.message.includes(SECRET_SENTINEL), 'Error must never leak DATABASE_URL secret')
          return /Konflik konfigurasi TLS/.test(err.message)
        },
        `Expected rejection for query: ${q}`
      )
    }
  })

  it('7b. validates all 8 PEM bundle cases (single, multi-cert, malformed, trailing text, broken delimiters, empty)', () => {
    const multiCertBundle = `${pki.trustedCaPem.trim()}\n\n${pki.untrustedLeaf.cert.trim()}\n`
    const validatedSingle = validatePemCertificates(pki.trustedCaPem, 'single')
    assert.equal(validatedSingle, pki.trustedCaPem.trim())

    const validatedMulti = validatePemCertificates(multiCertBundle, 'multi')
    assert.ok(validatedMulti.includes('BEGIN CERTIFICATE'))
    assert.equal(validatedMulti.match(/-----BEGIN CERTIFICATE-----/g).length, 2)

    const validPlusMalformedBlock =
      `${pki.trustedCaPem.trim()}\n-----BEGIN CERTIFICATE-----\nBROKEN_BASE64_DATA\n-----END CERTIFICATE-----\n`
    assert.throws(() => validatePemCertificates(validPlusMalformedBlock), /rusak atau format X\.509/)

    const validPlusTrailingText = `${pki.trustedCaPem.trim()}\nUNEXPECTED_TRAILING_GARBAGE\n`
    assert.throws(() => validatePemCertificates(validPlusTrailingText), /konten tidak valid/)

    const misspelledBegin = pki.trustedCaPem.replace('-----BEGIN CERTIFICATE-----', '-----BEGN CERTIFICATE-----')
    assert.throws(() => validatePemCertificates(misspelledBegin), /tidak mengandung blok PEM/)

    const missingEnd = pki.trustedCaPem.replace('-----END CERTIFICATE-----', '')
    assert.throws(() => validatePemCertificates(missingEnd), /tidak mengandung blok PEM/)

    assert.throws(() => validatePemCertificates('   \n\t  '), /kosong/)
    assert.throws(
      () => validatePemCertificates('-----BEGIN CERTIFICATE-----\nQUFBQQ==\n-----END CERTIFICATE-----'),
      /rusak atau format X\.509/
    )
  })

  it('8. preserves non-TLS URL parameters and IPv6 hosts while preventing pg@8.23.1 sslmode override', () => {
    const cfg = resolveDatabasePoolConfig({
      NODE_ENV: 'production',
      DATABASE_URL: `${BASE_URL}?application_name=sidandi-prod&connect_timeout=15&options=-c%20statement_timeout%3D5000&sslmode=verify-full`,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    const parsedOut = new URL(cfg.connectionString)
    assert.equal(parsedOut.searchParams.get('application_name'), 'sidandi-prod')
    assert.equal(parsedOut.searchParams.get('connect_timeout'), '15')
    assert.equal(parsedOut.searchParams.get('options'), '-c statement_timeout=5000')
    assert.equal(parsedOut.searchParams.get('sslmode'), null)
    assert.equal(cfg.ssl.rejectUnauthorized, true)
    assert.equal(cfg.ssl.ca, pki.trustedCaPem.trim())

    const ipv6Cfg = resolveDatabasePoolConfig({
      NODE_ENV: 'production',
      DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_SENTINEL)}@[::1]:5432/postgres?application_name=ipv6-app&sslmode=verify-full`,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    const parsedIpv6 = new URL(ipv6Cfg.connectionString)
    assert.equal(parsedIpv6.hostname, '[::1]')
    assert.equal(parsedIpv6.searchParams.get('application_name'), 'ipv6-app')
    assert.equal(parsedIpv6.searchParams.get('sslmode'), null)
  })

  it('9. preserves Development compatibility (require without CA, disable, and verify-full with CA)', () => {
    const devDefault = resolveDatabasePoolConfig({
      NODE_ENV: 'development',
      DATABASE_URL: `${BASE_URL}?application_name=dev-app`,
    })
    assert.deepEqual(devDefault.ssl, { rejectUnauthorized: false })
    assert.equal(new URL(devDefault.connectionString).searchParams.get('application_name'), 'dev-app')

    const devDisable = resolveDatabasePoolConfig({
      NODE_ENV: 'development',
      DATABASE_URL: BASE_URL,
      DATABASE_SSL: 'disable',
    })
    assert.equal(devDisable.ssl, false)

    const devStrict = resolveDatabasePoolConfig({
      NODE_ENV: 'development',
      DATABASE_URL: BASE_URL,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    assert.equal(devStrict.ssl.rejectUnauthorized, true)
    assert.equal(devStrict.ssl.ca, pki.trustedCaPem.trim())
  })

  it('10. REAL TLS HANDSHAKE (Production): accepts trusted CA + matching hostname via createPool()', async () => {
    const probe = await startPgTlsProbeServer(pki.matchingLeaf)
    const pool = await createPool({
      NODE_ENV: 'production',
      DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_SENTINEL)}@localhost:${probe.port}/postgres?sslmode=verify-full&application_name=tls-probe`,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    try {
      await assert.rejects(
        () => pool.query('select 1'),
        (err) => {
          // TLS handshake succeeded and probe server closed socket cleanly (NOT a TLS cert error)
          assert.ok(
            !['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(
              err.code
            ),
            `Unexpected TLS rejection: ${err.code} ${err.message}`
          )
          return true
        }
      )
      assert.equal(probe.state.sslRequestReceived, true)
      assert.equal(probe.state.tlsSucceeded, true, 'Expected real TLS handshake to succeed with trusted CA + matching hostname')
    } finally {
      await pool.end()
      await probe.close()
    }
  })

  it('11. REAL TLS HANDSHAKE (Production): rejects untrusted CA via createPool()', async () => {
    const probe = await startPgTlsProbeServer(pki.untrustedLeaf)
    const pool = await createPool({
      NODE_ENV: 'production',
      DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_SENTINEL)}@localhost:${probe.port}/postgres`,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    try {
      await assert.rejects(
        () => pool.query('select 1'),
        (err) => {
          assert.ok(
            ['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT'].includes(
              err.code
            ) || /self-signed|unable to verify/i.test(err.message),
            `Expected CA verification failure, got: ${err.code} ${err.message}`
          )
          return true
        }
      )
      assert.equal(probe.state.sslRequestReceived, true)
      assert.equal(probe.state.tlsSucceeded, false, 'Untrusted CA must be rejected before TLS completes')
    } finally {
      await pool.end()
      await probe.close()
    }
  })

  it('12. REAL TLS HANDSHAKE (Production): rejects hostname mismatch even with trusted CA via createPool()', async () => {
    const probe = await startPgTlsProbeServer(pki.mismatchedLeaf)
    const pool = await createPool({
      NODE_ENV: 'production',
      DATABASE_URL: `postgresql://postgres:${encodeURIComponent(SECRET_SENTINEL)}@localhost:${probe.port}/postgres`,
      DATABASE_SSL: 'verify-full',
      DATABASE_CA_FILE: pki.trustedCaPath,
    })
    try {
      await assert.rejects(
        () => pool.query('select 1'),
        (err) => {
          assert.ok(
            err.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames|Hostname\/IP does not match/i.test(err.message),
            `Expected hostname mismatch error, got: ${err.code} ${err.message}`
          )
          return true
        }
      )
      assert.equal(probe.state.sslRequestReceived, true)
      assert.equal(probe.state.tlsSucceeded, false, 'Hostname mismatch must be rejected by default Node TLS verification')
    } finally {
      await pool.end()
      await probe.close()
    }
  })
})
