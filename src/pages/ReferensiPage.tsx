// Halaman Mandiri Khusus Dokumen Referensi & Ekstraksi SKK (#dokumen-referensi).
import { useState, useEffect, useRef, useMemo } from 'react'
import type { ChangeEvent } from 'react'
import { renderAsync } from 'docx-preview'
import type { Employee, Project } from '../types'
import type { AuthSession } from '../components/LoginPage'
import type { AiDocumentCommand } from '../App'
import {
  buildData,
  extractFolderPlaceholders,
  renderDocx,
  downloadBlob,
  clearTemplateCache,
} from '../docx'
import { extractSkkFromLoadedFolder } from '../skkExtractor'
import { buildCumulativeSkkReference, type SkkCumulativeResult } from '../skkCumulativeMapper'
import {
  fetchServerPdfPreviewBlob,
  resolvePreviewServerBase,
} from '../previewPdfServer'
import {
  loadCvValuesFromStorage,
  loadExtendedEmployeesFromStorage,
  mergeEmployeeIntoValues,
  type ExtendedEmployee,
} from '../cvEmployeeMapper'

interface Props {
  active: boolean
  projects?: Project[]
  employees?: Employee[]
  projectIndex?: number
  session?: AuthSession | null
  onLogActivity?: (input: {
    category: 'dokumen' | 'pegawai' | 'proyek' | 'sistem'
    action: string
    detail: string
  }) => void
  aiCommand?: AiDocumentCommand | null
}

interface TemplateFileItem {
  name: string
  fileName: string
  url: string
}

type TemplateTree = Record<string, Record<string, TemplateFileItem[]>>

const STORAGE_REF_VALUES_KEY = 'sidandi_referensi_values_v1'
const STORAGE_JABATAN_LIST_KEY = 'sidandi_ref_jabatan_list_v1'
const STORAGE_PERUSAHAAN_LIST_KEY = 'sidandi_ref_perusahaan_list_v1'

const DEFAULT_JABATAN_LIST = [
  'Team Leader',
  'Ahli Madya Geoteknik',
  'Ahli Teknik Jalan',
  'Ahli Teknik Jembatan',
  'Site Engineer',
  'Inspector / Pengawas Lapangan',
]

const DEFAULT_PERUSAHAAN_LIST = [
  'CV. Nusa Karya Pembangunan',
]

const JABATAN_KEYS = new Set([
  'jabatan',
  'posisi',
  'posisi_diusulkan',
  'posisi_yang_diusulkan',
  'jabatan_personil',
  'jabatan_tenaga_ahli',
  'jabatan_1',
])

const PERUSAHAAN_KEYS = new Set([
  'nama_perusahaan',
  'perusahaan',
  'nama_perusahaan_skk_1',
])

const TTD_PLACEHOLDER_KEYS = new Set([
  'tempat_tanggal_pernyataan',
  'tempat_tanggal_ttd',
  'tempat_tanggal',
])

const BUNDLED_URLS = import.meta.glob('/public/templates/**/*.docx', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

function buildBundledTree(): TemplateTree {
  const tree: TemplateTree = {}
  for (const [rawPath, assetUrl] of Object.entries(BUNDLED_URLS)) {
    const rel = rawPath.replace(/^\/public\/templates\//, '')
    const parts = rel.split('/')
    if (parts.some((p) => p.startsWith('.') || p.startsWith('~$'))) continue
    const fileName = parts[parts.length - 1]
    const docName = fileName.replace(/\.docx$/i, '')
    const jenis = parts.length >= 2 ? parts[0] : 'Umum'
    const folder = parts.length >= 3 ? parts[1] : 'Umum'
    if (!tree[jenis]) tree[jenis] = {}
    if (!tree[jenis][folder]) tree[jenis][folder] = []
    tree[jenis][folder].push({ name: docName, fileName, url: assetUrl })
  }
  return tree
}

function loadStringList(key: string, fallback: string[]): string[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const cleaned = parsed.map((x) => String(x || '').trim()).filter(Boolean)
      return cleaned.length > 0 ? cleaned : fallback
    }
    return fallback
  } catch {
    return fallback
  }
}

function getTodayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatIndoDateFromIso(iso: string): string {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  const dateObj = new Date(y, m - 1, d)
  return dateObj.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function parseTempatTanggal(
  raw: string,
  fallbackTempat = 'Ciamis',
  fallbackIso = getTodayIsoDate()
): { tempat: string; isoDate: string } {
  const clean = String(raw || '').trim()
  if (!clean) {
    return {
      tempat: fallbackTempat,
      isoDate: fallbackIso,
    }
  }

  const commaIdx = clean.indexOf(',')
  const tempatPart =
    commaIdx >= 0 ? clean.slice(0, commaIdx).trim() || fallbackTempat : fallbackTempat
  const datePart = commaIdx >= 0 ? clean.slice(commaIdx + 1).trim() : clean

  const bulanMap: Record<string, number> = {
    januari: 1,
    februari: 2,
    maret: 3,
    april: 4,
    mei: 5,
    juni: 6,
    juli: 7,
    agustus: 8,
    september: 9,
    oktober: 10,
    november: 11,
    desember: 12,
  }

  const m = datePart.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/)
  if (m) {
    const day = Number(m[1])
    const month = bulanMap[m[2].toLowerCase()]
    const year = Number(m[3])
    if (day && month && year) {
      return {
        tempat: tempatPart,
        isoDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      }
    }
  }

  return {
    tempat: tempatPart,
    isoDate: fallbackIso,
  }
}

export default function ReferensiPage({
  active,
  projects = [],
  employees = [],
  projectIndex = 0,
  session,
  onLogActivity,
  aiCommand,
}: Props) {
  const canManage = session?.role === 'dev' || session?.role === 'admin'
  const authToken = session?.token ?? ''

  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => resolvePreviewServerBase())
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [pdfBlobData, setPdfBlobData] = useState<Blob | null>(null)
  const [isRenderingPreview, setIsRenderingPreview] = useState(false)

  const [extendedList, setExtendedList] = useState<ExtendedEmployee[]>(() =>
    loadExtendedEmployeesFromStorage()
  )
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('')

  const [tree, setTree] = useState<TemplateTree>(() => buildBundledTree())
  const refKey = useMemo(
    () => Object.keys(tree).find((k) => k.toLowerCase() === 'referensi') ?? 'Referensi',
    [tree]
  )
  const folderNames = useMemo(() => Object.keys(tree[refKey] ?? {}), [tree, refKey])

  const [selectedFolder, setSelectedFolder] = useState<string>(() => folderNames[0] ?? '')
  const [selectedFileUrl, setSelectedFileUrl] = useState<string>('')
  const [selectedSkkSourceKey, setSelectedSkkSourceKey] = useState<string>('')

  const [placeholders, setPlaceholders] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_REF_VALUES_KEY)
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })

  // State CRUD dinamis untuk Jabatan
  const [jabatanList, setJabatanList] = useState<string[]>(() =>
    loadStringList(STORAGE_JABATAN_LIST_KEY, DEFAULT_JABATAN_LIST)
  )
  const [jabatanDraft, setJabatanDraft] = useState('')
  const [editingJabatanIdx, setEditingJabatanIdx] = useState<number | null>(null)
  const [showJabatanCrud, setShowJabatanCrud] = useState(false)

  // State CRUD dinamis untuk Nama Perusahaan
  const [perusahaanList, setPerusahaanList] = useState<string[]>(() =>
    loadStringList(STORAGE_PERUSAHAAN_LIST_KEY, DEFAULT_PERUSAHAAN_LIST)
  )
  const [perusahaanDraft, setPerusahaanDraft] = useState('')
  const [editingPerusahaanIdx, setEditingPerusahaanIdx] = useState<number | null>(null)
  const [showPerusahaanCrud, setShowPerusahaanCrud] = useState(false)

  // State Tempat & Tanggal Tanda Tangan (Tempat custom + Kalender Tanggal Pernyataan)
  const [ttdTempat, setTtdTempat] = useState<string>(
    () => parseTempatTanggal(values.tempat_tanggal_pernyataan || '', 'Ciamis', getTodayIsoDate()).tempat
  )
  const [ttdTanggalIso, setTtdTanggalIso] = useState<string>(
    () => parseTempatTanggal(values.tempat_tanggal_pernyataan || '', 'Ciamis', getTodayIsoDate()).isoDate
  )

  const [skkSummary, setSkkSummary] = useState<SkkCumulativeResult | null>(null)
  const [skkErrors, setSkkErrors] = useState<Array<{ fileName: string; message: string }>>([])
  const [statusMsg, setStatusMsg] = useState('')
  const [isExtracting, setIsExtracting] = useState(false)
  const [isBuilding, setIsBuilding] = useState(false)

  const docxRootRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  const project = projects[projectIndex] ?? projects[0]
  const tanggalPanjang = useMemo(
    () =>
      formatIndoDateFromIso(ttdTanggalIso) ||
      new Date().toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    [ttdTanggalIso]
  )

  const availableEmployees = useMemo<Employee[]>(() => {
    const mapById = new Map<string, Employee>()
    for (const ext of extendedList) {
      mapById.set(String(ext.id), ext)
    }
    for (const emp of employees) {
      if (!mapById.has(String(emp.id))) {
        mapById.set(String(emp.id), emp)
      }
    }
    return Array.from(mapById.values())
  }, [employees, extendedList])

  const extendedById = useMemo(() => {
    const m = new Map<string, ExtendedEmployee>()
    for (const ext of extendedList) {
      m.set(String(ext.id), ext)
    }
    return m
  }, [extendedList])

  const activeJabatanValue =
    values.jabatan || values.posisi_yang_diusulkan || values.jabatan_tenaga_ahli || ''
  const activePerusahaanValue =
    values.nama_perusahaan || values.nama_perusahaan_skk_1 || ''

  const mergedJabatanOptions = useMemo(() => {
    const set = new Set<string>(jabatanList)
    for (const emp of availableEmployees) {
      if (emp.jabatan?.trim()) set.add(emp.jabatan.trim())
    }
    if (activeJabatanValue.trim()) set.add(activeJabatanValue.trim())
    return Array.from(set)
  }, [jabatanList, availableEmployees, activeJabatanValue])

  const mergedPerusahaanOptions = useMemo(() => {
    const set = new Set<string>(perusahaanList)
    if (activePerusahaanValue.trim()) set.add(activePerusahaanValue.trim())
    return Array.from(set)
  }, [perusahaanList, activePerusahaanValue])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_JABATAN_LIST_KEY, JSON.stringify(jabatanList))
    } catch {
      // Abaikan
    }
  }, [jabatanList])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PERUSAHAAN_LIST_KEY, JSON.stringify(perusahaanList))
    } catch {
      // Abaikan
    }
  }, [perusahaanList])

  useEffect(() => {
    const syncAll = () => {
      setApiBaseUrl(resolvePreviewServerBase())
      setExtendedList(loadExtendedEmployeesFromStorage())
    }
    syncAll()
    window.addEventListener('focus', syncAll)
    window.addEventListener('storage', syncAll)
    return () => {
      window.removeEventListener('focus', syncAll)
      window.removeEventListener('storage', syncAll)
    }
  }, [active])

  useEffect(() => {
    if (folderNames.length > 0 && !folderNames.includes(selectedFolder)) {
      setSelectedFolder(folderNames[0])
    }
  }, [folderNames, selectedFolder])

  const fileList = useMemo(
    () => (selectedFolder ? tree[refKey]?.[selectedFolder] ?? [] : []),
    [tree, refKey, selectedFolder]
  )

  useEffect(() => {
    if (fileList.length > 0 && !fileList.some((f) => f.url === selectedFileUrl)) {
      setSelectedFileUrl(fileList[0].url)
    }
  }, [fileList, selectedFileUrl])

  const activeFile = fileList.find((f) => f.url === selectedFileUrl) ?? fileList[0]

  const skkSourceFolders = useMemo(() => {
    const out: Array<{ key: string; label: string; files: TemplateFileItem[] }> = []
    for (const [jenis, folders] of Object.entries(tree)) {
      if (jenis.toLowerCase() === 'referensi') continue
      for (const [folder, files] of Object.entries(folders ?? {})) {
        out.push({
          key: `${jenis}::${folder}`,
          label: `${jenis} / ${folder} (${files.length} file)`,
          files,
        })
      }
    }
    return out
  }, [tree])

  useEffect(() => {
    if (skkSourceFolders.length > 0 && !skkSourceFolders.some((f) => f.key === selectedSkkSourceKey)) {
      const match = skkSourceFolders.find(
        (f) => f.key.toLowerCase().includes('cv') || f.key.toLowerCase().includes('skk')
      )
      setSelectedSkkSourceKey(match ? match.key : skkSourceFolders[0].key)
    }
  }, [skkSourceFolders, selectedSkkSourceKey])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_REF_VALUES_KEY, JSON.stringify(values))
    } catch {
      // Abaikan
    }
  }, [values])

  // Sinkronkan tempat & tanggal kalender ke placeholder tempat_tanggal_pernyataan
  useEffect(() => {
    const formattedDate = formatIndoDateFromIso(ttdTanggalIso)
    const cleanTempat = ttdTempat.trim()
    const combined =
      cleanTempat && formattedDate
        ? `${cleanTempat}, ${formattedDate}`
        : cleanTempat || formattedDate

    setValues((prev) => {
      if (prev.tempat_tanggal_pernyataan === combined) return prev
      return {
        ...prev,
        tempat_tanggal_pernyataan: combined,
        ...(formattedDate ? { tanggal: formattedDate } : {}),
      }
    })
  }, [ttdTempat, ttdTanggalIso])

  useEffect(() => {
    if (!aiCommand || aiCommand.jenis?.toLowerCase() !== 'referensi') return
    if (aiCommand.folder && folderNames.includes(aiCommand.folder)) {
      setSelectedFolder(aiCommand.folder)
    }
    if (aiCommand.placeholders) {
      setValues((prev) => ({ ...prev, ...aiCommand.placeholders }))
      if (aiCommand.placeholders.tempat_tanggal_pernyataan) {
        const parsedTtd = parseTempatTanggal(
          aiCommand.placeholders.tempat_tanggal_pernyataan,
          'Ciamis',
          getTodayIsoDate()
        )
        setTtdTempat(parsedTtd.tempat)
        setTtdTanggalIso(parsedTtd.isoDate)
      }
    }
  }, [aiCommand, folderNames])

  async function refreshTemplateTree() {
    if (!apiBaseUrl) return
    const res = await fetch(`${apiBaseUrl}/api/templates`, {
      headers: {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    })
    const data: TemplateTree | null = res.ok ? await res.json() : null
    if (!data) return
    const normalized: TemplateTree = {}
    for (const [j, folders] of Object.entries(data)) {
      normalized[j] = {}
      for (const [f, items] of Object.entries(folders ?? {})) {
        normalized[j][f] = (items ?? []).map((it) => ({
          ...it,
          url: it.url.startsWith('/') ? `${apiBaseUrl}${it.url}` : it.url,
        }))
      }
    }
    clearTemplateCache()
    setTree(normalized)
  }

  useEffect(() => {
    if (!active || !apiBaseUrl) return
    refreshTemplateTree().catch(() => {})
  }, [active, apiBaseUrl, authToken])

  useEffect(() => {
    if (!activeFile?.url) {
      setPlaceholders([])
      return
    }
    extractFolderPlaceholders([activeFile])
      .then(({ allKeys }) => setPlaceholders(allKeys))
      .catch(() => setPlaceholders([]))
  }, [activeFile])

  // Placeholder non-indeks yang benar-benar ada di file .docx aktif
  const activeNonIndexedPlaceholders = useMemo(
    () => placeholders.filter((k) => !/_\d+$/.test(k)),
    [placeholders]
  )

  const hasJabatanPlaceholder = useMemo(
    () => activeNonIndexedPlaceholders.some((k) => JABATAN_KEYS.has(k.toLowerCase())),
    [activeNonIndexedPlaceholders]
  )

  const hasPerusahaanPlaceholder = useMemo(
    () => activeNonIndexedPlaceholders.some((k) => PERUSAHAAN_KEYS.has(k.toLowerCase())),
    [activeNonIndexedPlaceholders]
  )

  const hasTtdPlaceholder = useMemo(
    () => activeNonIndexedPlaceholders.some((k) => TTD_PLACEHOLDER_KEYS.has(k.toLowerCase())),
    [activeNonIndexedPlaceholders]
  )

  // Hanya tampilkan input teks bebas untuk placeholder di .docx yang belum ditangani kontrol khusus
  const visiblePlaceholders = useMemo(
    () =>
      activeNonIndexedPlaceholders.filter((k) => {
        const lower = k.toLowerCase()
        return (
          !JABATAN_KEYS.has(lower) &&
          !PERUSAHAAN_KEYS.has(lower) &&
          !TTD_PLACEHOLDER_KEYS.has(lower)
        )
      }),
    [activeNonIndexedPlaceholders]
  )

  const activeProjectCount = useMemo(() => {
    let maxIdx = 0
    for (const [k, v] of Object.entries(values)) {
      if (!v?.trim()) continue
      const m = k.match(/^nama_proyek_(\d+)$/i)
      if (m) maxIdx = Math.max(maxIdx, Number(m[1]))
    }
    if (skkSummary) {
      return Math.min(maxIdx, skkSummary.items.length)
    }
    return maxIdx
  }, [values, skkSummary])

  useEffect(() => {
    if (!active || !activeFile?.url) return

    let cancelled = false
    let objectUrl: string | null = null
    const abortController = new AbortController()

    const timer = setTimeout(async () => {
      try {
        setIsRenderingPreview(true)
        const data = buildData({
          proyek: project,
          tanggal: tanggalPanjang,
          nomor: values.nomor_referensi || values.nomor || '',
          customValues: values,
        })
        const docxBlob = await renderDocx(activeFile.url, data, activeProjectCount)
        if (cancelled) return

        const pdfBlob = await fetchServerPdfPreviewBlob(
          apiBaseUrl,
          docxBlob,
          authToken,
          abortController.signal
        ).catch(() => null)
        if (cancelled) return

        if (pdfBlob) {
          objectUrl = URL.createObjectURL(pdfBlob)
          setPdfBlobData(pdfBlob)
          setPdfPreviewUrl(objectUrl)
          return
        }

        setPdfBlobData(null)
        setPdfPreviewUrl(null)
        if (docxRootRef.current) {
          const container = document.createElement('div')
          await renderAsync(docxBlob, container, undefined, {
            className: 'docx-viewer',
            inWrapper: true,
            breakPages: true,
            useBase64URL: true,
          })
          if (!cancelled && docxRootRef.current) {
            docxRootRef.current.replaceChildren(...Array.from(container.childNodes))
          }
        }
      } catch {
        // Abaikan jika dibatalkan
      } finally {
        if (!cancelled) setIsRenderingPreview(false)
      }
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
      abortController.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [active, activeFile?.url, project, tanggalPanjang, values, activeProjectCount, apiBaseUrl, authToken])

  function applyJabatanValue(val: string) {
    setValues((prev) => {
      const next = { ...prev }
      for (const k of JABATAN_KEYS) {
        next[k] = val
      }
      for (const k of placeholders) {
        if (JABATAN_KEYS.has(k.toLowerCase())) {
          next[k] = val
        }
      }
      return next
    })
  }

  function applyPerusahaanValue(val: string) {
    setValues((prev) => {
      const next = { ...prev }
      for (const k of PERUSAHAAN_KEYS) {
        next[k] = val
      }
      for (const k of placeholders) {
        if (PERUSAHAAN_KEYS.has(k.toLowerCase())) {
          next[k] = val
        }
      }
      return next
    })
  }

  // Handler CRUD Jabatan
  function handleSaveJabatanCrud() {
    const clean = jabatanDraft.trim()
    if (!clean) return
    if (editingJabatanIdx !== null) {
      const oldVal = jabatanList[editingJabatanIdx]
      setJabatanList((prev) =>
        prev.map((item, idx) => (idx === editingJabatanIdx ? clean : item))
      )
      if (activeJabatanValue === oldVal) {
        applyJabatanValue(clean)
      }
      setEditingJabatanIdx(null)
    } else {
      if (!jabatanList.some((x) => x.toLowerCase() === clean.toLowerCase())) {
        setJabatanList((prev) => [...prev, clean])
      }
      applyJabatanValue(clean)
    }
    setJabatanDraft('')
  }

  function handleDeleteJabatanCrud(idx: number) {
    const target = jabatanList[idx]
    setJabatanList((prev) => prev.filter((_, i) => i !== idx))
    if (editingJabatanIdx === idx) {
      setEditingJabatanIdx(null)
      setJabatanDraft('')
    }
    if (activeJabatanValue === target) {
      applyJabatanValue('')
    }
  }

  // Handler CRUD Nama Perusahaan
  function handleSavePerusahaanCrud() {
    const clean = perusahaanDraft.trim()
    if (!clean) return
    if (editingPerusahaanIdx !== null) {
      const oldVal = perusahaanList[editingPerusahaanIdx]
      setPerusahaanList((prev) =>
        prev.map((item, idx) => (idx === editingPerusahaanIdx ? clean : item))
      )
      if (activePerusahaanValue === oldVal) {
        applyPerusahaanValue(clean)
      }
      setEditingPerusahaanIdx(null)
    } else {
      if (!perusahaanList.some((x) => x.toLowerCase() === clean.toLowerCase())) {
        setPerusahaanList((prev) => [...prev, clean])
      }
      applyPerusahaanValue(clean)
    }
    setPerusahaanDraft('')
  }

  function handleDeletePerusahaanCrud(idx: number) {
    const target = perusahaanList[idx]
    setPerusahaanList((prev) => prev.filter((_, i) => i !== idx))
    if (editingPerusahaanIdx === idx) {
      setEditingPerusahaanIdx(null)
      setPerusahaanDraft('')
    }
    if (activePerusahaanValue === target) {
      applyPerusahaanValue('')
    }
  }

  function handleSelectEmployee(empId: string) {
    setSelectedEmployeeId(empId)
    if (!empId) return

    const emp = availableEmployees.find((e) => String(e.id) === empId)
    if (!emp) return

    const ext = extendedById.get(empId) ?? null
    const cvSnap = loadCvValuesFromStorage()
    setValues((prev) => {
      const merged = mergeEmployeeIntoValues(prev, emp, {
        proyekNama: values.nama_perusahaan || project?.nama,
        tanggal: tanggalPanjang,
        templateKeys: placeholders,
        extended: ext,
        cvValues: cvSnap,
      })

      const currentTtd = `${ttdTempat.trim()}, ${formatIndoDateFromIso(ttdTanggalIso)}`
      if (currentTtd.trim()) {
        merged.tempat_tanggal_pernyataan = currentTtd
      }
      return merged
    })
    setStatusMsg(`Data pegawai & CV "${emp.nama}" diterapkan ke placeholder referensi.`)
  }

  async function handleExtractSkk() {
    const source = skkSourceFolders.find((f) => f.key === selectedSkkSourceKey)
    if (!source || source.files.length === 0) {
      alert('Folder sumber SKK masih kosong.')
      return
    }
    setIsExtracting(true)
    setSkkErrors([])
    try {
      const headers: Record<string, string> = {
        ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      }
      const { items, errors } = await extractSkkFromLoadedFolder(source.files, headers)
      setSkkErrors(errors)
      if (items.length === 0) {
        alert('Tidak ada data SKK yang terbaca dari folder tersebut.')
        return
      }
      const cumulative = buildCumulativeSkkReference(items, {
        minYears: 4,
        basis: 'efektif',
        slotCapacity: Math.max(25, items.length),
      })
      setSkkSummary(cumulative)

      setValues((prev) => {
        const cleanedPrev: Record<string, string> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (!/^(?:no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|jabatan|periode)_\d+$/i.test(k)) {
            cleanedPrev[k] = v
          }
        }
        const next = {
          ...cleanedPrev,
          ...(cumulative.placeholders ?? {}),
        }
        const existingJabatan =
          prev.jabatan_tenaga_ahli || prev.jabatan || prev.posisi_yang_diusulkan || ''
        if (!next.jabatan_tenaga_ahli && existingJabatan) {
          next.jabatan_tenaga_ahli = existingJabatan
        }
        return next
      })
      setStatusMsg(
        `Terbaca ${cumulative.items.length} SKK · Total masa kerja efektif: ${cumulative.totalTahunEfektif} tahun (${cumulative.rentangTahun}).`
      )
    } finally {
      setIsExtracting(false)
    }
  }

  async function handleGenerateReferensi() {
    if (!activeFile?.url) return
    setIsBuilding(true)
    try {
      const merged: Record<string, string> = {
        ...values,
        tanggal_referensi: values.tanggal_referensi || tanggalPanjang,
        tanggal: values.tanggal || tanggalPanjang,
      }
      setValues(merged)
      const data = buildData({
        proyek: project,
        tanggal: tanggalPanjang,
        nomor: merged.nomor_referensi || merged.nomor || '',
        customValues: merged,
      })
      const blob = await renderDocx(activeFile.url, data, activeProjectCount)
      downloadBlob(blob, `${activeFile.name}.docx`)
      onLogActivity?.({
        category: 'dokumen',
        action: `Buat Referensi (.docx) · ${activeFile.name}`,
        detail: `Mengunduh dokumen referensi (${activeProjectCount} proyek terindeks).`,
      })
    } finally {
      setIsBuilding(false)
    }
  }

  async function handleUploadTemplate(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0 || !canManage || !apiBaseUrl) return
    const targetFolder = selectedFolder || 'Umum'
    try {
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.docx')) continue
        const buf = await file.arrayBuffer()
        await fetch(`${apiBaseUrl}/api/templates/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Jenis': encodeURIComponent(refKey),
            'X-Folder': encodeURIComponent(targetFolder),
            'X-Filename': encodeURIComponent(file.name),
            ...(apiBaseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
          body: buf,
        })
      }
      await refreshTemplateTree()
    } finally {
      e.target.value = ''
    }
  }

  function handleSavePdf() {
    if (pdfBlobData && activeFile) {
      downloadBlob(pdfBlobData, `${activeFile.name}.pdf`)
      return
    }
    window.print()
  }

  return (
    <section id="dokumen-referensi" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Dokumen Referensi &amp; SKK</h1>
          <div className="sub">Halaman mandiri ekstraksi SKK, perhitungan masa kerja efektif, dan generate referensi.</div>
        </div>
      </div>

      <div className="cols">
        <div className="card pad">
          <b>1. Template &amp; Sumber Data SKK</b>

          <div>
            <label htmlFor="refFolder">Folder Template Referensi</label>
            <select
              id="refFolder"
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
            >
              {folderNames.length === 0 ? (
                <option value="">(Belum ada folder Referensi)</option>
              ) : (
                folderNames.map((f) => (
                  <option key={f} value={f}>
                    {f} ({tree[refKey]?.[f]?.length ?? 0} file)
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label htmlFor="refFile" style={{ marginBottom: 0 }}>File Template Referensi</label>
              {canManage && apiBaseUrl && (
                <>
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept=".docx"
                    multiple
                    style={{ display: 'none' }}
                    onChange={handleUploadTemplate}
                  />
                  <button
                    type="button"
                    className="btn o"
                    style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    + Impor .docx
                  </button>
                </>
              )}
            </div>
            <select
              id="refFile"
              value={activeFile?.url ?? ''}
              onChange={(e) => setSelectedFileUrl(e.target.value)}
            >
              {fileList.map((f) => (
                <option key={f.url} value={f.url}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="refEmp">Isi Cepat dari Data Pegawai</label>
            <select
              id="refEmp"
              value={selectedEmployeeId}
              onChange={(e) => handleSelectEmployee(e.target.value)}
            >
              <option value="">-- Pilih Pegawai --</option>
              {availableEmployees.map((emp) => (
                <option key={emp.id} value={String(emp.id)}>
                  {emp.nama} · {emp.jabatan}
                </option>
              ))}
            </select>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              border: '1px solid var(--ac)',
              background: 'var(--acs)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <label htmlFor="skkSource" style={{ marginBottom: 0 }}>
              Folder Sumber SKK
            </label>
            <select
              id="skkSource"
              value={selectedSkkSourceKey}
              onChange={(e) => setSelectedSkkSourceKey(e.target.value)}
            >
              {skkSourceFolders.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>

            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn o"
                onClick={handleExtractSkk}
                disabled={isExtracting}
              >
                {isExtracting ? 'Mengekstrak SKK...' : 'Ambil Data SKK'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleGenerateReferensi}
                disabled={isBuilding || !activeFile}
              >
                {isBuilding ? 'Membuat...' : 'Buat Referensi (.docx)'}
              </button>
            </div>

            {skkSummary && (
              <div style={{ fontSize: 12 }}>
                Status Kumulatif: <b>{skkSummary.totalTahunEfektif} tahun efektif</b> —{' '}
                <b>
                  {skkSummary.memenuhiMinimal4Tahun
                    ? 'Memenuhi Minimal 4 Tahun'
                    : `Kurang ${skkSummary.kekuranganTahun} tahun`}
                </b>
              </div>
            )}
            {skkErrors.length > 0 && (
              <div style={{ fontSize: 11.5, color: '#dc2626' }}>
                Gagal dibaca: {skkErrors.map((e) => e.fileName).join(', ')}
              </div>
            )}
            {statusMsg && <div style={{ fontSize: 12 }}>{statusMsg}</div>}
          </div>

          {/* Kontrol List Dinamis + CRUD Jabatan / Posisi */}
          {hasJabatanPlaceholder && (
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="refJabatanSelect" style={{ marginBottom: 0, fontSize: 12 }}>
                  Jabatan / Posisi yang Diusulkan
                </label>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => {
                    setShowJabatanCrud((v) => !v)
                    setEditingJabatanIdx(null)
                    setJabatanDraft('')
                  }}
                >
                  {showJabatanCrud ? 'Tutup Kelola' : 'Kelola List'}
                </button>
              </div>
              <select
                id="refJabatanSelect"
                value={activeJabatanValue}
                onChange={(e) => applyJabatanValue(e.target.value)}
              >
                <option value="">-- Pilih Jabatan / Posisi --</option>
                {mergedJabatanOptions.map((jab) => (
                  <option key={jab} value={jab}>
                    {jab}
                  </option>
                ))}
              </select>

              {showJabatanCrud && (
                <div
                  style={{
                    marginTop: 8,
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--bd)',
                    background: 'var(--bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      value={jabatanDraft}
                      onChange={(e) => setJabatanDraft(e.target.value)}
                      placeholder={
                        editingJabatanIdx !== null ? 'Ubah nama jabatan...' : 'Tambah jabatan baru...'
                      }
                      style={{ flex: 1, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleSaveJabatanCrud}
                    >
                      {editingJabatanIdx !== null ? 'Simpan' : 'Tambah'}
                    </button>
                    {editingJabatanIdx !== null && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 8px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => {
                          setEditingJabatanIdx(null)
                          setJabatanDraft('')
                        }}
                      >
                        Batal
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {jabatanList.map((item, idx) => (
                      <div
                        key={`${item}-${idx}`}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '3px 6px',
                          borderRadius: 6,
                          background: 'var(--card)',
                        }}
                      >
                        <span
                          style={{ cursor: 'pointer', flex: 1 }}
                          onClick={() => applyJabatanValue(item)}
                        >
                          {item}
                        </span>
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => {
                              setEditingJabatanIdx(idx)
                              setJabatanDraft(item)
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto', color: '#dc2626' }}
                            onClick={() => handleDeleteJabatanCrud(idx)}
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Kontrol List Dinamis + CRUD Nama Perusahaan */}
          {hasPerusahaanPlaceholder && (
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <label htmlFor="refPerusahaanSelect" style={{ marginBottom: 0, fontSize: 12 }}>
                  Nama Perusahaan
                </label>
                <button
                  type="button"
                  className="btn o"
                  style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => {
                    setShowPerusahaanCrud((v) => !v)
                    setEditingPerusahaanIdx(null)
                    setPerusahaanDraft('')
                  }}
                >
                  {showPerusahaanCrud ? 'Tutup Kelola' : 'Kelola List'}
                </button>
              </div>
              <select
                id="refPerusahaanSelect"
                value={activePerusahaanValue}
                onChange={(e) => applyPerusahaanValue(e.target.value)}
              >
                <option value="">-- Pilih Nama Perusahaan --</option>
                {mergedPerusahaanOptions.map((comp) => (
                  <option key={comp} value={comp}>
                    {comp}
                  </option>
                ))}
              </select>

              {showPerusahaanCrud && (
                <div
                  style={{
                    marginTop: 8,
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--bd)',
                    background: 'var(--bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      value={perusahaanDraft}
                      onChange={(e) => setPerusahaanDraft(e.target.value)}
                      placeholder={
                        editingPerusahaanIdx !== null
                          ? 'Ubah nama perusahaan...'
                          : 'Tambah perusahaan baru...'
                      }
                      style={{ flex: 1, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
                      onClick={handleSavePerusahaanCrud}
                    >
                      {editingPerusahaanIdx !== null ? 'Simpan' : 'Tambah'}
                    </button>
                    {editingPerusahaanIdx !== null && (
                      <button
                        type="button"
                        className="btn o"
                        style={{ padding: '5px 8px', fontSize: 12, minHeight: 'auto' }}
                        onClick={() => {
                          setEditingPerusahaanIdx(null)
                          setPerusahaanDraft('')
                        }}
                      >
                        Batal
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {perusahaanList.map((item, idx) => (
                      <div
                        key={`${item}-${idx}`}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '3px 6px',
                          borderRadius: 6,
                          background: 'var(--card)',
                        }}
                      >
                        <span
                          style={{ cursor: 'pointer', flex: 1 }}
                          onClick={() => applyPerusahaanValue(item)}
                        >
                          {item}
                        </span>
                        <div className="row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => {
                              setEditingPerusahaanIdx(idx)
                              setPerusahaanDraft(item)
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn o"
                            style={{ padding: '2px 6px', fontSize: 11, minHeight: 'auto', color: '#dc2626' }}
                            onClick={() => handleDeletePerusahaanCrud(idx)}
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Kontrol Tempat (Custom) + Kalender Tanggal Tanda Tangan */}
          {hasTtdPlaceholder && (
            <div>
              <label style={{ fontSize: 12 }}>Tempat &amp; Tanggal Tanda Tangan</label>
              <div className="row" style={{ gap: 8 }}>
                <input
                  aria-label="Tempat Tanda Tangan"
                  value={ttdTempat}
                  onChange={(e) => setTtdTempat(e.target.value)}
                  placeholder="Tempat (mis. Ciamis)"
                  style={{ flex: 1 }}
                />
                <input
                  type="date"
                  aria-label="Tanggal Tanda Tangan"
                  value={ttdTanggalIso}
                  onChange={(e) => setTtdTanggalIso(e.target.value)}
                  style={{ width: 155 }}
                />
              </div>
              <div style={{ fontSize: 11, color: 'var(--mut)', marginTop: 4 }}>
                Hasil di dokumen: <b>{values.tempat_tanggal_pernyataan || '-'}</b>
              </div>
            </div>
          )}

          {/* Input Placeholder Lainnya yang Ada di Template .docx (termasuk tempat_tanggal_lahir dari data pegawai) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visiblePlaceholders.map((key) => (
              <div key={key}>
                <label htmlFor={`ref-${key}`} style={{ fontSize: 12 }}>
                  {key.replace(/[_-]+/g, ' ')}
                </label>
                <input
                  id={`ref-${key}`}
                  value={values[key] ?? ''}
                  onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder={`Masukkan ${key.replace(/[_-]+/g, ' ')}...`}
                />
              </div>
            ))}
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={handleSavePdf}
              disabled={!activeFile}
            >
              Simpan PDF
            </button>
            <button type="button" className="btn o" onClick={() => window.print()}>
              Print
            </button>
          </div>
        </div>

        <div className="card pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <b>2. Pratinjau Dokumen Referensi</b>
            <span style={{ fontSize: 11.5, color: 'var(--mut)' }}>
              {isRenderingPreview
                ? 'Merender pratinjau...'
                : pdfPreviewUrl
                  ? 'Server PDF'
                  : 'Pratinjau Browser'}
            </span>
          </div>
          <div className="paper" style={{ overflowX: 'auto' }}>
            {pdfPreviewUrl ? (
              <iframe
                src={`${pdfPreviewUrl}#toolbar=1&navpanes=0&view=FitH`}
                title="Pratinjau PDF Referensi"
                style={{ width: '100%', height: 640, border: 'none', display: 'block' }}
              />
            ) : (
              <div ref={docxRootRef} />
            )}
          </div>
        </div>
      </div>
    </section>
  )
}