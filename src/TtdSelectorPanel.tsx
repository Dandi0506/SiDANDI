import { useState, useEffect, useRef, type ChangeEvent } from 'react'
import {
  listTtdFromR2,
  upsertTtdToR2,
  sanitizeTtdName,
  validateTtdFileSize,
  readImageNaturalSize,
  readImageNaturalSizeFromUrl,
  resolveTtdRenderSize,
  formatBytesToReadable,
  fetchTtdBlobUrl,
  DEFAULT_TTD_SIZE_CONFIG,
  type TtdItem,
  type TtdSizeConfig,
} from './ttdStorage'

export interface TtdSelectorPanelProps {
  apiBaseUrl: string
  authToken?: string
  canManage?: boolean
  selectedTtdName: string
  sizeConfig?: TtdSizeConfig
  onChangeSizeConfig?: (next: TtdSizeConfig) => void
  onSelectTtd: (item: TtdItem | null) => void
  onAfterChange?: () => void
}

export function TtdSelectorPanel({
  apiBaseUrl,
  authToken,
  canManage = true,
  selectedTtdName,
  sizeConfig = DEFAULT_TTD_SIZE_CONFIG,
  onChangeSizeConfig,
  onSelectTtd,
  onAfterChange,
}: TtdSelectorPanelProps) {
  const [items, setItems] = useState<TtdItem[]>([])
  const [mode, setMode] = useState<'select' | 'add' | 'replace'>('select')
  const [newName, setNewName] = useState('')
  const [maxKbInput, setMaxKbInput] = useState<number>(() =>
    Math.round((sizeConfig.maxFileBytes ?? DEFAULT_TTD_SIZE_CONFIG.maxFileBytes) / 1024)
  )
  const [widthPxInput, setWidthPxInput] = useState<number>(
    sizeConfig.widthPx ?? DEFAULT_TTD_SIZE_CONFIG.widthPx
  )
  const [heightPxInput, setHeightPxInput] = useState<number>(
    sizeConfig.heightPx ?? DEFAULT_TTD_SIZE_CONFIG.heightPx
  )
  const [keepAspectRatio, setKeepAspectRatio] = useState<boolean>(
    sizeConfig.keepAspectRatio ?? true
  )
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string>('')
  const [naturalDim, setNaturalDim] = useState<{ width: number; height: number } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [cacheBust, setCacheBust] = useState<number>(() => Date.now())

  const fileInputRef = useRef<HTMLInputElement>(null)

  function syncSizeConfig(
    nextMaxKb: number,
    nextW: number,
    nextH: number,
    nextKeepRatio = keepAspectRatio
  ) {
    const safeKb = Math.max(10, Math.min(10240, Number(nextMaxKb) || 500))
    const safeW = Math.max(20, Math.min(1200, Number(nextW) || 180))
    const safeH = Math.max(20, Math.min(1200, Number(nextH) || 80))

    setMaxKbInput(safeKb)
    setWidthPxInput(safeW)
    setHeightPxInput(safeH)
    setKeepAspectRatio(nextKeepRatio)

    onChangeSizeConfig?.({
      maxFileBytes: safeKb * 1024,
      widthPx: safeW,
      heightPx: safeH,
      keepAspectRatio: nextKeepRatio,
    })
  }

  async function loadList(preferredName?: string) {
    if (!apiBaseUrl) return
    setIsLoading(true)
    try {
      const list = await listTtdFromR2(apiBaseUrl, authToken)
      setItems(list)
      const targetName = preferredName ?? selectedTtdName
      const found = list.find((x) => x.name === targetName) ?? list[0] ?? null
      onSelectTtd(found)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Gagal memuat daftar TTD.')
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    loadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl, authToken])

  const activeItem = items.find((x) => x.name === selectedTtdName) ?? null
  const remoteSrc = activeItem
    ? `${activeItem.url}${activeItem.url.includes('?') ? '&' : '?'}v=${cacheBust}`
    : ''

  useEffect(() => {
    if (!remoteSrc) {
      setPreviewBlobUrl('')
      setNaturalDim(null)
      return
    }

    const controller = new AbortController()
    let createdObjectUrl = ''

    fetchTtdBlobUrl(remoteSrc, {
      baseUrl: apiBaseUrl,
      authToken,
      signal: controller.signal,
    })
      .then(async (blobUrl) => {
        if (controller.signal.aborted) {
          if (blobUrl?.startsWith('blob:')) URL.revokeObjectURL(blobUrl)
          return
        }
        if (!blobUrl) {
          setPreviewBlobUrl('')
          setNaturalDim(null)
          return
        }
        createdObjectUrl = blobUrl
        setPreviewBlobUrl(blobUrl)
        const dim = await readImageNaturalSizeFromUrl(blobUrl, controller.signal)
        if (!controller.signal.aborted) {
          setNaturalDim(dim)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPreviewBlobUrl('')
          setNaturalDim(null)
        }
      })

    return () => {
      controller.abort()
      if (createdObjectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(createdObjectUrl)
      }
    }
  }, [remoteSrc, apiBaseUrl, authToken])

  const fittedPreviewDim = resolveTtdRenderSize(
    {
      maxFileBytes: maxKbInput * 1024,
      widthPx: widthPxInput,
      heightPx: heightPxInput,
      keepAspectRatio,
    },
    naturalDim
  )

  async function handleFileChosen(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    const targetName =
      mode === 'add' ? sanitizeTtdName(newName) : sanitizeTtdName(activeItem?.name || '')

    if (!targetName) {
      setMsg('Masukkan nama tanda tangan terlebih dahulu.')
      return
    }

    const maxBytes = maxKbInput * 1024
    const sizeErr = validateTtdFileSize(file, maxBytes)
    if (sizeErr) {
      setMsg(sizeErr)
      return
    }

    setIsSaving(true)
    setMsg('')
    try {
      const dim = await readImageNaturalSize(file).catch(() => null)
      if (dim) setNaturalDim(dim)

      const saved = await upsertTtdToR2({
        baseUrl: apiBaseUrl,
        name: targetName,
        file,
        maxFileBytes: maxBytes,
        authToken,
      })
      setCacheBust(Date.now())
      await loadList(saved.name)
      setNewName('')
      setMode('select')
      setMsg(
        mode === 'add'
          ? `TTD "${saved.name}" (${formatBytesToReadable(file.size)}) ditambahkan ke ${saved.key}.`
          : `Gambar TTD "${saved.name}" (${formatBytesToReadable(file.size)}) diperbarui di ${saved.key}.`
      )
      onAfterChange?.()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Gagal menyimpan gambar TTD.')
    } finally {
      setIsSaving(false)
    }
  }

  function triggerPickFile(nextMode: 'add' | 'replace') {
    if (nextMode === 'add' && !sanitizeTtdName(newName)) {
      setMsg('Isi nama tanda tangan baru sebelum memilih file.')
      return
    }
    if (nextMode === 'replace' && !activeItem?.name) {
      setMsg('Pilih nama TTD di dropdown terlebih dahulu untuk mengganti gambar.')
      return
    }
    setMode(nextMode)
    fileInputRef.current?.click()
  }

  return (
    <div
      style={{
        padding: 12,
        borderBottom: '1px solid var(--bd)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label htmlFor="ttdDropdown" style={{ marginBottom: 0, fontSize: 12 }}>
          Tanda Tangan (R2: TTD/&lt;nama&gt;/&lt;nama&gt;.png)
        </label>
        {isLoading && <span style={{ fontSize: 11, color: 'var(--mut)' }}>Memuat...</span>}
      </div>

      <select
        id="ttdDropdown"
        value={activeItem?.name ?? ''}
        onChange={(e) => {
          const found = items.find((x) => x.name === e.target.value) ?? null
          setCacheBust(Date.now())
          onSelectTtd(found)
          onAfterChange?.()
        }}
      >
        <option value="">-- Pilih Nama TTD --</option>
        {items.map((it) => (
          <option key={it.key} value={it.name}>
            {it.name}
          </option>
        ))}
      </select>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ width: 96 }}>
          <label htmlFor="ttdMaxKb" style={{ fontSize: 11, marginBottom: 3 }}>
            Maks Size (KB)
          </label>
          <input
            id="ttdMaxKb"
            type="number"
            min={10}
            max={10240}
            value={maxKbInput}
            onChange={(e) =>
              syncSizeConfig(Number(e.target.value), widthPxInput, heightPxInput, keepAspectRatio)
            }
            style={{ fontSize: 12, padding: '4px 7px' }}
          />
        </div>

        <div style={{ width: 88 }}>
          <label htmlFor="ttdWidthPx" style={{ fontSize: 11, marginBottom: 3 }}>
            Lebar (px)
          </label>
          <input
            id="ttdWidthPx"
            type="number"
            min={20}
            max={1200}
            value={widthPxInput}
            onChange={(e) => {
              syncSizeConfig(maxKbInput, Number(e.target.value), heightPxInput, keepAspectRatio)
              onAfterChange?.()
            }}
            style={{ fontSize: 12, padding: '4px 7px' }}
          />
        </div>

        <div style={{ width: 88 }}>
          <label htmlFor="ttdHeightPx" style={{ fontSize: 11, marginBottom: 3 }}>
            Tinggi (px)
          </label>
          <input
            id="ttdHeightPx"
            type="number"
            min={20}
            max={1200}
            value={heightPxInput}
            onChange={(e) => {
              syncSizeConfig(maxKbInput, widthPxInput, Number(e.target.value), keepAspectRatio)
              onAfterChange?.()
            }}
            style={{ fontSize: 12, padding: '4px 7px' }}
          />
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 11,
            marginBottom: 5,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={keepAspectRatio}
            onChange={(e) => {
              syncSizeConfig(maxKbInput, widthPxInput, heightPxInput, e.target.checked)
              onAfterChange?.()
            }}
          />
          Jaga rasio
        </label>
      </div>

      {previewBlobUrl && (
        <div
          style={{
            padding: 8,
            background: '#fff',
            border: '1px solid var(--bd)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <img
            src={previewBlobUrl}
            alt={`TTD ${activeItem?.name ?? ''}`}
            style={{
              width: `${fittedPreviewDim.width}px`,
              height: `${fittedPreviewDim.height}px`,
              objectFit: 'contain',
            }}
          />
          <div style={{ fontSize: 11, color: 'var(--mut)', wordBreak: 'break-all' }}>
            <div>{activeItem?.key}</div>
            <div>
              Ukuran: {fittedPreviewDim.width}×{fittedPreviewDim.height} px (maks {maxKbInput} KB)
            </div>
          </div>
        </div>
      )}

      {canManage && (
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png"
            style={{ display: 'none' }}
            onChange={handleFileChosen}
          />

          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nama TTD baru (mis. Budi Santoso)"
              style={{ flex: 1, minWidth: 160, fontSize: 12 }}
              disabled={isSaving}
            />
            <button
              type="button"
              className="btn o"
              style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => triggerPickFile('add')}
              disabled={isSaving}
            >
              {isSaving && mode === 'add' ? 'Menyimpan...' : '+ Tambah TTD'}
            </button>
            <button
              type="button"
              className="btn o"
              style={{ padding: '5px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => triggerPickFile('replace')}
              disabled={isSaving || !activeItem}
            >
              {isSaving && mode === 'replace' ? 'Mengganti...' : 'Ganti Gambar'}
            </button>
          </div>
        </>
      )}

      {msg && <div style={{ fontSize: 11.5 }}>{msg}</div>}
    </div>
  )
}