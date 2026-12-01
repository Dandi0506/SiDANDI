export interface GeneratedCvArtifact {
  id: string
  name: string
  fileName: string
  folder: string
  createdAt: string
  dataUrl: string
}

export const STORAGE_CV_GENERATED_KEY = 'sidandi_cv_generated_docs_v1'
export const CV_GENERATED_EVENT_NAME = 'sidandi:cv-generated-updated'

export function loadGeneratedCvArtifactsFromStorage(): GeneratedCvArtifact[] {
  try {
    const raw = localStorage.getItem(STORAGE_CV_GENERATED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is GeneratedCvArtifact =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.fileName === 'string' &&
        typeof item.folder === 'string' &&
        typeof item.createdAt === 'string' &&
        typeof item.dataUrl === 'string' &&
        item.dataUrl.startsWith('data:')
    )
  } catch {
    return []
  }
}
