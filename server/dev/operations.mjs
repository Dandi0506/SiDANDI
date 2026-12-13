// Modul 7 (Fase 5): System Operations (Maintenance Mode dengan bypass DEV + konfirmasi 2 langkah,
// Storage Temp Cleanup Dry-Run -> Eksekusi Berkonfirmasi, dan Backup & Recovery Status Jujur).
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sanitizeErrorSummary, withTimeout } from './guards.mjs'

export const MAINTENANCE_CONFIRM_PHRASE = 'TOGGLE_MAINTENANCE_MODE'
export const CLEANUP_CONFIRM_PHRASE = 'CLEANUP_TEMP_STORAGE'
const TEMP_FILE_PREFIX = 'sidandi-'
const MIN_AGE_MS = 60 * 60 * 1000 // Hanya bersihkan berkas sementara > 1 jam

export function createOperationsModule(ctx, audit) {
  let maintenanceState = {
    enabled: false,
    message: 'Sistem sedang dalam pemeliharaan terjadwal. Silakan coba kembali beberapa saat lagi.',
    updatedAt: null,
    updatedBy: 'system',
  }

  async function hydrateMaintenanceFromDb() {
    const pool = ctx.getDbPool()
    if (!pool) return
    try {
      const { rows } = await withTimeout(
        pool.query(`select enabled, description, updated_at, updated_by from dev_feature_flags where key = 'system.maintenance_mode' limit 1`),
        2000,
        'hydrate maintenance'
      )
      if (rows.length > 0) {
        maintenanceState = {
          enabled: Boolean(rows[0].enabled),
          message: rows[0].description || maintenanceState.message,
          updatedAt: rows[0].updated_at ? new Date(rows[0].updated_at).toISOString() : null,
          updatedBy: rows[0].updated_by || 'system',
        }
      }
    } catch {
      // Abaikan saat DB belum siap
    }
  }

  function getMaintenanceState() {
    return { ...maintenanceState }
  }

  async function toggleMaintenance(req, identity, body) {
    const enabled = Boolean(body?.enabled)
    const message = String(body?.message || maintenanceState.message).trim().slice(0, 240)
    const reason = String(body?.reason || '').trim()
    const confirmPhrase = String(body?.confirmPhrase || '').trim()

    if (confirmPhrase !== MAINTENANCE_CONFIRM_PHRASE) {
      return { status: 400, payload: { error: `Konfirmasi tidak cocok. Ketik persis: ${MAINTENANCE_CONFIRM_PHRASE}` } }
    }
    if (reason.length < 5) {
      return { status: 400, payload: { error: 'Alasan wajib diisi minimal 5 karakter.' } }
    }

    const nowIso = new Date().toISOString()
    maintenanceState = {
      enabled,
      message: message || 'Sistem sedang dalam pemeliharaan terjadwal.',
      updatedAt: nowIso,
      updatedBy: identity.username,
    }

    const pool = ctx.getDbPool()
    if (pool) {
      try {
        await withTimeout(
          pool.query(
            `insert into dev_feature_flags (key, enabled, description, scope, updated_at, updated_by)
             values ('system.maintenance_mode', $1, $2, 'global', now(), $3)
             on conflict (key) do update set
               enabled = excluded.enabled,
               description = excluded.description,
               updated_at = now(),
               updated_by = excluded.updated_by`,
            [enabled, maintenanceState.message, identity.username]
          ),
          2500,
          'persist maintenance'
        )
      } catch {
        // State memori tetap aktif
      }
    }

    await audit.record(req, {
      actor: identity.username,
      action: enabled ? 'dev.maintenance.enable' : 'dev.maintenance.disable',
      target: 'system.maintenance_mode',
      reason,
      riskLevel: 'high',
      meta: {
        module: 'operations',
        endpoint: '/api/dev/operations/maintenance',
        status: enabled ? 'enabled' : 'disabled',
      },
    })

    return { status: 200, payload: { ok: true, maintenance: getMaintenanceState() } }
  }

  async function scanTempStorage() {
    const tmpDir = os.tmpdir()
    const now = Date.now()
    const candidates = []
    try {
      const entries = await fsp.readdir(tmpDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.name.startsWith(TEMP_FILE_PREFIX)) continue
        // HIGH-BE-07: Jangan pernah menghapus direktori profil LibreOffice aktif
        if (entry.name === 'sidandi-lo-profile' || entry.name.startsWith('sidandi-lo-profile-')) continue
        const fullPath = path.join(tmpDir, entry.name)
        const st = await fsp.stat(fullPath).catch(() => null)
        if (!st) continue
        const ageMs = now - st.mtimeMs
        if (ageMs >= MIN_AGE_MS) {
          candidates.push({
            name: entry.name,
            isDir: st.isDirectory(),
            sizeBytes: st.isFile() ? st.size : 0,
            ageMinutes: Math.round(ageMs / 60000),
          })
        }
        if (candidates.length >= 100) break
      }
    } catch {
      // Abaikan jika OS tmp tidak bisa dibaca
    }
    return {
      tmpDirName: path.basename(tmpDir),
      candidateCount: candidates.length,
      totalBytes: candidates.reduce((s, c) => s + c.sizeBytes, 0),
      candidates: candidates.slice(0, 25),
    }
  }

  async function runStorageCleanup(req, identity, body) {
    const execute = Boolean(body?.execute)
    const scan = await scanTempStorage()

    if (!execute) {
      return {
        status: 200,
        payload: { ok: true, mode: 'dry-run', ...scan, deletedCount: 0 },
      }
    }

    const reason = String(body?.reason || '').trim()
    const confirmPhrase = String(body?.confirmPhrase || '').trim()
    if (confirmPhrase !== CLEANUP_CONFIRM_PHRASE) {
      return { status: 400, payload: { error: `Konfirmasi tidak cocok. Ketik persis: ${CLEANUP_CONFIRM_PHRASE}` } }
    }
    if (reason.length < 5) {
      return { status: 400, payload: { error: 'Alasan pembersihan wajib diisi minimal 5 karakter.' } }
    }

    const tmpDir = os.tmpdir()
    let deletedCount = 0
    for (const c of scan.candidates) {
      const fullPath = path.join(tmpDir, c.name)
      try {
        await fsp.rm(fullPath, { recursive: true, force: true })
        deletedCount += 1
      } catch (err) {
        sanitizeErrorSummary(err)
      }
    }

    await audit.record(req, {
      actor: identity.username,
      action: 'dev.storage.cleanup_temp',
      target: 'os-tmpdir',
      reason,
      riskLevel: 'high',
      meta: {
        module: 'operations',
        endpoint: '/api/dev/operations/storage-cleanup',
        checkCount: scan.candidateCount,
        passCount: deletedCount,
      },
    })

    return {
      status: 200,
      payload: { ok: true, mode: 'executed', ...scan, deletedCount },
    }
  }

  async function buildSnapshot() {
    const tempScan = await scanTempStorage()
    const hasDb = Boolean(ctx.getDbPool())
    const hasR2 = Boolean(ctx.getR2Info()?.client)

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      maintenance: getMaintenanceState(),
      storageCleanup: {
        scope: 'Berkas sementara konversi PDF (os.tmpdir/sidandi-*, usia > 1 jam). Tidak pernah menyentuh Archive/* atau Templates/*.',
        ...tempScan,
      },
      backupRecovery: {
        database: hasDb
          ? { provider: 'Supabase PostgreSQL', status: 'managed', detail: 'Snapshot & point-in-time recovery dikelola oleh Supabase.' }
          : { provider: 'File Mode Lokal', status: 'unconfigured', detail: 'PostgreSQL belum terkonfigurasi.' },
        objectStorage: hasR2
          ? { provider: 'Cloudflare R2', status: 'managed', detail: 'Durabilitas objek dikelola oleh Cloudflare R2.' }
          : { provider: 'Disk Lokal', status: 'unconfigured', detail: 'Cloudflare R2 belum terkonfigurasi.' },
      },
    }
  }

  return {
    hydrateMaintenanceFromDb,
    getMaintenanceState,
    toggleMaintenance,
    runStorageCleanup,
    buildSnapshot,
  }
}
