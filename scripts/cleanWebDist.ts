import fs from 'node:fs'
import path from 'node:path'

/**
 * Top-level subdirectories inside `dist/` that are strictly reserved for
 * independent sub-applications and MUST NEVER be deleted by the main Web build.
 */
export const PROTECTED_DIST_ENTRIES: ReadonlySet<string> = new Set(['field'])

/**
 * Core Web Admin generated entries always owned by the main Vite build.
 */
const CORE_WEB_GENERATED_ENTRIES: readonly string[] = ['index.html', 'assets', 'tesseract']

export interface CleanWebDistResult {
  readonly removed: readonly string[]
  readonly preservedField: boolean
}

function isSafeEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

function resolveInsideOutDir(resolvedOutDir: string, entryName: string): string | null {
  if (!isSafeEntryName(entryName)) return null
  const candidate = path.resolve(resolvedOutDir, entryName)
  if (candidate === resolvedOutDir || !candidate.startsWith(resolvedOutDir + path.sep)) {
    return null
  }
  return candidate
}

/**
 * Computes the narrow allowlist of Web Admin generated top-level entries
 * inside `dist/`: `index.html`, `assets`, and exact top-level names mirrored
 * from `publicDir` (explicitly excluding `field`).
 */
export function resolveWebCleanupTargets(publicDir: string | null | undefined): string[] {
  const targets = new Set<string>(CORE_WEB_GENERATED_ENTRIES)

  if (publicDir && fs.existsSync(publicDir)) {
    const stat = fs.statSync(publicDir)
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(publicDir)) {
        if (!isSafeEntryName(entry)) continue
        if (PROTECTED_DIST_ENTRIES.has(entry.toLowerCase())) continue
        targets.add(entry)
      }
    }
  }

  return Array.from(targets).sort()
}

/**
 * Narrowly cleans ONLY known Web Admin generated outputs inside `outDir`,
 * preserving `dist/field/**` and any unrelated files byte-for-byte.
 */
export function cleanWebDistOutput(
  outDir: string,
  publicDir: string | null | undefined = null
): CleanWebDistResult {
  const resolvedOutDir = path.resolve(outDir)
  if (!fs.existsSync(resolvedOutDir)) {
    return { removed: [], preservedField: false }
  }

  const targets = resolveWebCleanupTargets(publicDir)
  const removed: string[] = []

  for (const entryName of targets) {
    if (PROTECTED_DIST_ENTRIES.has(entryName.toLowerCase())) continue
    const targetPath = resolveInsideOutDir(resolvedOutDir, entryName)
    if (!targetPath || !fs.existsSync(targetPath)) continue
    fs.rmSync(targetPath, { recursive: true, force: true })
    removed.push(entryName)
  }

  const fieldDir = resolveInsideOutDir(resolvedOutDir, 'field')
  const preservedField = Boolean(fieldDir && fs.existsSync(fieldDir))

  return { removed, preservedField }
}
