/**
 * Deterministic lightweight fingerprint helper for document preview inputs.
 * Used across DokumenPage, InvoicePage, PqPage, and cvPage to detect form/setting
 * changes since the last rendered preview without triggering setState in useEffect.
 */
export function computePreviewFingerprint(parts: Record<string, unknown>): string {
  try {
    return JSON.stringify(parts)
  } catch {
    return String(Date.now())
  }
}
