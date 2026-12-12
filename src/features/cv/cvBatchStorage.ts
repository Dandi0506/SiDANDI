// Penyimpanan lokal hasil pembuatan CV (mode Satuan & Batch) sebelum disimpan permanen ke server/Arsip.
import type { MasterJabatanItem } from '../../masterJabatanClient'

export type CvLocalResultStatus = 'draft_lokal' | 'tersimpan'

export interface CvLocalResultItem {
  id: string
  folder: string
  templateUrl: string
  templateName: string
  fileName: string
  employeeId: string
  employeeName: string
  jabatan: string
  values: Record<string, string>
  placeholders: string[]
  nomorSuratOverride?: string
  originalNomorSurat?: string
  status: CvLocalResultStatus
  revisionCount: number
  createdAt: string
  updatedAt: string
  savedAt?: string
}

const STORAGE_PREFIX = 'sidandi_cv_local_results_v1:'
const MAX_LOCAL_RESULTS = 100

function getStorageKey(companyId?: string): string {
  const scope = (companyId || 'default').trim() || 'default'
  return `${STORAGE_PREFIX}${scope}`
}

export function loadCvLocalResults(companyId?: string): CvLocalResultItem[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(getStorageKey(companyId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is CvLocalResultItem => Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.templateUrl === 'string'))
      .slice(0, MAX_LOCAL_RESULTS)
  } catch {
    return []
  }
}

export function saveCvLocalResults(items: CvLocalResultItem[], companyId?: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(getStorageKey(companyId), JSON.stringify(items.slice(0, MAX_LOCAL_RESULTS)))
  } catch {
    // Abaikan jika kuota localStorage penuh atau tidak tersedia
  }
}

export function generateCvLocalResultId(): string {
  return `cvres-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

const JABATAN_PLACEHOLDER_KEYS = new Set([
  'jabatan',
  'posisi',
  'posisi_diusulkan',
  'posisi_yang_diusulkan',
  'posisi_penugasan',
  'jabatan_penugasan',
  'jabatan_personil',
  'jabatan_tenaga_ahli',
])

/**
 * Menerapkan jabatan dinamis ke placeholder dokumen CV tanpa mengubah nama tenaga ahli yang statis.
 */
export function applyJabatanToValues(
  baseValues: Record<string, string>,
  placeholders: string[],
  jabatan: string,
  masterJabatanItems: MasterJabatanItem[] = []
): Record<string, string> {
  const cleanJabatan = jabatan.trim()
  if (!cleanJabatan) return { ...baseValues }

  const matchedItem = masterJabatanItems.find(
    (j) => j.nama.trim().toLowerCase() === cleanJabatan.toLowerCase()
  )
  const next: Record<string, string> = { ...baseValues }
  let matchedAnyJabatanKey = false

  for (const key of placeholders) {
    const lower = key.toLowerCase()
    if (JABATAN_PLACEHOLDER_KEYS.has(lower)) {
      next[key] = cleanJabatan
      matchedAnyJabatanKey = true
    }
    if (matchedItem?.uraianTugasTemplate && lower.includes('uraian_tugas')) {
      next[key] = matchedItem.uraianTugasTemplate
    }
  }

  // Pastikan key umum tetap terisi jika template memakai fallback buildData
  if (!matchedAnyJabatanKey) {
    next.jabatan = cleanJabatan
    next.posisi_yang_diusulkan = cleanJabatan
  }

  return next
}

export function buildDefaultCvOutputFileName(templateName: string): string {
  // Nama tenaga ahli & folder sudah menjadi path di R2 (templates/CV/<nama tenaga ahli>/<Folder>),
  // sehingga nama file cukup mempertahankan judul proyek/template agar tidak mengotori ekstraksi SKK.
  return (templateName.trim() || 'Dokumen CV')
    .replace(/[/\\?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const MASTER_CV_GROUP_LABEL = 'Master Template CV'
export const LOCAL_CV_GROUP_LABEL = 'Hasil Generate Lokal (Browser)'
export const TEMPLATES_UPDATED_EVENT = 'sidandi:templates-updated'

function sanitizePathPart(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\.\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

/**
 * Membangun path folder 2-level di R2: "templates/CV/<Nama Tenaga Ahli>/<Nama Folder>".
 */
export function buildCvExpertFolderPath(employeeName: string, folder: string): string {
  const expert = sanitizePathPart(employeeName, 'Tanpa Nama')
  const sub = sanitizePathPart(folder, 'Umum')
  return `${expert}/${sub}`
}

/**
 * Memecah key folder di cabang CV menjadi Level 1 (Nama Tenaga Ahli) dan Level 2 (Nama Folder).
 */
export function parseCvExpertFolderPath(rawFolder: string): {
  expertName: string
  subFolder: string
  isExpertScoped: boolean
} {
  const text = String(rawFolder || '').replace(/\\/g, '/').trim()
  const slashIdx = text.indexOf('/')
  if (slashIdx > 0) {
    const expertName = text.slice(0, slashIdx).trim()
    const subFolder = text.slice(slashIdx + 1).trim() || 'Umum'
    if (expertName) {
      return { expertName, subFolder, isExpertScoped: true }
    }
  }
  return {
    expertName: MASTER_CV_GROUP_LABEL,
    subFolder: text || 'Umum',
    isExpertScoped: false,
  }
}
