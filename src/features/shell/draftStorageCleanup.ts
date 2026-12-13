// Pembersihan kunci sensitif localStorage saat logout atau pergantian sesi (shared-PC hygiene).

export const FORM_DRAFT_STORAGE_KEYS = [
  'sidandi_cv_values_v1',
  'sidandi_cv_generated_docs_v1',
  'sidandi_pegawai_docx_records_v2',
  'sidandi_referensi_values_v1',
  'sidandi_ref_selected_ttd_v1',
  'sidandi_ref_ttd_size_v1',
  'sidandi_pq_values_v1',
  'sidandi_invoice_values_v1',
  'sidandi_invoice_bank_profile_v1',
  'sidandi_ai_selected_model_v1',
  'sidandi_dokumen_custom_values',
  'sidandi_dokumen_scoped_drafts_v2',
  'sidandi_dokumen_skk_summary_v2',
  'sidandi_dokumen_snapshots_v1',
  'sidandi_projects_v1',
  'sidandi_activity_logs_v1',
] as const

export const SENSITIVE_DRAFT_STORAGE_PREFIXES = [
  'sidandi_cv_local_results_v1:',
  'sidandi_ai_threads_v1',
  'sidandi_archive_ack_',
  'sidandi_dokumen_',
] as const

export function clearFormDraftsStorage(storage?: Pick<Storage, 'length' | 'key' | 'removeItem'> | null): void {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!target) return
    for (const key of FORM_DRAFT_STORAGE_KEYS) {
      target.removeItem(key)
    }
    const keysToRemove: string[] = []
    for (let i = 0; i < target.length; i += 1) {
      const k = target.key(i)
      if (!k) continue
      if (SENSITIVE_DRAFT_STORAGE_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      target.removeItem(k)
    }
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}
