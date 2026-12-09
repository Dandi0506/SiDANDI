// Kontrak tipe data dan label aksi untuk fitur generator dokumen & riwayat snapshot.
export type SnapshotTriggerType =
  | 'manual'
  | 'pdf'
  | 'docx'
  | 'zip'
  | 'print'
  | 'referensi'
  | 'batch-excel'

export interface DocumentSnapshotItem {
  id: string
  createdAt: string
  actor: string
  role: string
  trigger: SnapshotTriggerType
  jenis: string
  folder: string
  fileName: string
  fileUrl: string
  isReferensi: boolean
  projectIndex: number
  projectName: string
  filledFieldsCount: number
  customValues: Record<string, string>
}

export interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

export type TemplateTree = Record<string, Record<string, TemplateFileItem[]>>

export interface FloatingImageMeta {
  rId: string
  dataUrl: string
  widthPx: number
  heightPx: number
  leftPx: number
  topPx: number
  relH: string
  relV: string
  behindDoc: boolean
}

export const TRIGGER_LABELS: Record<SnapshotTriggerType, string> = {
  manual: 'Simpan Snapshot',
  pdf: 'Simpan PDF',
  docx: 'Unduh .docx',
  zip: 'Unduh ZIP',
  print: 'Cetak / Print',
  referensi: 'Buat Referensi',
  'batch-excel': 'Batch Excel ZIP',
}
