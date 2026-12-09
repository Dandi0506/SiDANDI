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
  const [showAddForm, setShowAddForm] = useState(false)
  const [showSizeSettings, setShowSizeSettings] = useState(false)
  const [maxKbInput, setMaxKbInput] = useState<number>(() =>
    Math.round((sizeConfig.maxFileBytes ?? DEFAULT_TTD_SIZE_CONFIG.maxFileBytes) / 1024)
  )
  const [widthPxInput, setWidthPxInput] = useState<number>(
    sizeConfig.widthPx ?? DEFAULT_TTD_SIZE_CONFIG.widthPx
  )
  const [heightPxInput, setHeightPxInput] = useState<number>(
    sizeConfig.heightPx ?? DEFAULT_TTD_SIZE_CONFIG.heightPx
  )
  const [widthDraft, setWidthDraft] = useState<string>(() =>
    String(sizeConfig.widthPx ?? DEFAULT_TTD_SIZE_CONFIG.widthPx)
  )
  const [heightDraft, setHeightDraft] = useState<string>(() =>
    String(sizeConfig.heightPx ?? DEFAULT_TTD_SIZE_CONFIG.heightPx)
  )
  const [maxKbDraft, setMaxKbDraft] = useState<string>(() =>
    String(Math.round((sizeConfig.maxFileBytes ?? DEFAULT_TTD_SIZE_CONFIG.maxFileBytes) / 1024))
  )
  const [keepAspectRatio, setKeepAspectRatio] = useState<boolean>(
    sizeConfig.keepAspectRatio ?? true
  )
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string>('')
  const [naturalDim, setNaturalDim] = useState<{ width: number; height: number } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [msgTone, setMsgTone] = useState<'ok' | 'err'>('ok')
  const [cacheBust, setCacheBust] = useState<number>(() => Date.now())

  const fileInputRef = useRef<HTMLInputElement>(null)
  const selectedTtdNameRef = useRef(selectedTtdName)
  const onSelectTtdRef = useRef(onSelectTtd)
  useEffect(() => {
    selectedTtdNameRef.current = selectedTtdName
    onSelectTtdRef.current = onSelectTtd
  }, [selectedTtdName, onSelectTtd])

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
    setMaxKbDraft(String(safeKb))
    setWidthDraft(String(safeW))
    setHeightDraft(String(safeH))
    setKeepAspectRatio(nextKeepRatio)

    onChangeSizeConfig?.({
      maxFileBytes: safeKb * 1024,
      widthPx: safeW,
      heightPx: safeH,
      keepAspectRatio: nextKeepRatio,
    })
  }

  async function reloadList(preferredName?: string) {
    if (!apiBaseUrl) return
    setIsLoading(true)
    try {
      const list = await listTtdFromR2(apiBaseUrl, authToken)
      setItems(list)
      const targetName = preferredName ?? selectedTtdNameRef.current
      if (targetName) {
        const found = list.find((x) => x.name === targetName) ?? null
        if (found) onSelectTtdRef.current(found)
      }
    } catch (err) {
      setMsgTone('err')
      setMsg(err instanceof Error ? err.message : 'Gagal memuat daftar TTD.')
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (!apiBaseUrl) return
    let cancelled = false
    const run = async () => {
      setIsLoading(true)
      try {
        const list = await listTtdFromR2(apiBaseUrl, authToken)
        if (cancelled) return
        setItems(list)
        const targetName = selectedTtdNameRef.current
        if (targetName) {
          const found = list.find((x) => x.name === targetName) ?? null
          if (found) onSelectTtdRef.current(found)
        } else if (list.length > 0 && !selectedTtdNameRef.current) {
          onSelectTtdRef.current(list[0])
        }
      } catch (err) {
        if (!cancelled) {
          setMsgTone('err')
          setMsg(err instanceof Error ? err.message : 'Gagal memuat daftar TTD.')
        }
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [apiBaseUrl, authToken])

  const activeItem = items.find((x) => x.name === selectedTtdName) ?? null
  const remoteSrc = activeItem
    ? `${activeItem.url}${activeItem.url.includes('?') ? '&' : '?'}v=${cacheBust}`
    : ''

  useEffect(() => {
    if (!remoteSrc) {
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

  const activePreviewUrl = remoteSrc ? previewBlobUrl : ''
  const activeNaturalDim = remoteSrc ? naturalDim : null

  const fittedPreviewDim = resolveTtdRenderSize(
    {
      maxFileBytes: maxKbInput * 1024,
      widthPx: widthPxInput,
      heightPx: heightPxInput,
      keepAspectRatio,
    },
    activeNaturalDim
  )

  async function handleFileChosen(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    const targetName =
      mode === 'add' ? sanitizeTtdName(newName) : sanitizeTtdName(activeItem?.name || '')

    if (!targetName) {
      setMsgTone('err')
      setMsg('Masukkan nama tanda tangan terlebih dahulu.')
      return
    }

    const maxBytes = maxKbInput * 1024
    const sizeErr = validateTtdFileSize(file, maxBytes)
    if (sizeErr) {
      setMsgTone('err')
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
      await reloadList(saved.name)
      setNewName('')
      setShowAddForm(false)
      setMode('select')
      setMsgTone('ok')
      setMsg(
        mode === 'add'
          ? `TTD "${saved.name}" (${formatBytesToReadable(file.size)}) ditambahkan.`
          : `TTD "${saved.name}" (${formatBytesToReadable(file.size)}) diperbarui.`
      )
      onAfterChange?.()
    } catch (err) {
      setMsgTone('err')
      setMsg(err instanceof Error ? err.message : 'Gagal menyimpan gambar TTD.')
    } finally {
      setIsSaving(false)
    }
  }

  function triggerPickFile(nextMode: 'add' | 'replace') {
    if (nextMode === 'add' && !sanitizeTtdName(newName)) {
      setMsgTone('err')
      setMsg('Isi nama tanda tangan baru sebelum memilih file.')
      return
    }
    if (nextMode === 'replace' && !activeItem?.name) {
      setMsgTone('err')
      setMsg('Pilih nama TTD terlebih dahulu untuk mengganti gambar.')
      return
    }
    setMode(nextMode)
    fileInputRef.current?.click()
  }

  return (
    <div
      style={{
        padding: '10px 0 12px',
        borderBottom: '1px solid var(--bd)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {canManage && (
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png"
          style={{ display: 'none' }}
          onChange={handleFileChosen}
        />
      )}

      {/* Header + tombol aksi ikon minimalis */}
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          <label htmlFor="ttdDropdown" style={{ marginBottom: 0, fontSize: 12 }}>
            Tanda Tangan Digital
          </label>
          {isLoading && <span style={{ fontSize: 11, color: 'var(--mut)' }}>Memuat…</span>}
        </div>

        <div className="row" style={{ gap: 4, alignItems: 'center' }}>
          {canManage && (
            <>
              <button
                type="button"
                className={`btn ${showAddForm ? 'on' : 'o'} icon`}
                style={{ width: 26, minWidth: 26, height: 26, minHeight: 26 }}
                onClick={() => {
                  setShowAddForm((v) => !v)
                  setMsg('')
                }}
                disabled={isSaving}
                title="Tambah tanda tangan baru"
                aria-label="Tambah tanda tangan baru"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              <button
                type="button"
                className="btn o icon"
                style={{ width: 26, minWidth: 26, height: 26, minHeight: 26 }}
                onClick={() => triggerPickFile('replace')}
                disabled={isSaving || !activeItem}
                title="Ganti gambar TTD terpilih (PNG)"
                aria-label="Ganti gambar TTD terpilih"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </button>
            </>
          )}
          <button
            type="button"
            className={`btn ${showSizeSettings ? 'on' : 'o'} icon`}
            style={{ width: 26, minWidth: 26, height: 26, minHeight: 26 }}
            onClick={() => setShowSizeSettings((v) => !v)}
            title="Atur ukuran & batas file TTD"
            aria-label="Atur ukuran & batas file TTD"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="4" y1="21" x2="4" y2="14" />
              <line x1="4" y1="10" x2="4" y2="3" />
              <line x1="12" y1="21" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12" y2="3" />
              <line x1="20" y1="21" x2="20" y2="16" />
              <line x1="20" y1="12" x2="20" y2="3" />
              <line x1="1" y1="14" x2="7" y2="14" />
              <line x1="9" y1="8" x2="15" y2="8" />
              <line x1="17" y1="16" x2="23" y2="16" />
            </svg>
          </button>
        </div>
      </div>

      {/* Dropdown pilih TTD */}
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

      {/* Pratinjau mini ringkas */}
      {activePreviewUrl && (
        <div
          className="row"
          style={{
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            paddingTop: 2,
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: 6,
              padding: '4px 10px',
              border: '1px solid var(--bd)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              maxWidth: '58%',
            }}
          >
            <img
              src={activePreviewUrl}
              alt={`TTD ${activeItem?.name ?? ''}`}
              style={{
                maxWidth: `${Math.min(fittedPreviewDim.width, 130)}px`,
                maxHeight: '40px',
                width: 'auto',
                height: 'auto',
                objectFit: 'contain',
                display: 'block',
              }}
            />
          </div>

          <button
            type="button"
            onClick={() => setShowSizeSettings((v) => !v)}
            title="Klik untuk ubah ukuran TTD"
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              fontSize: 11,
              color: 'var(--mut)',
              textAlign: 'right',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {fittedPreviewDim.width}×{fittedPreviewDim.height} px · maks {maxKbInput} KB
          </button>
        </div>
      )}

      {/* Panel on-demand: Tambah TTD baru */}
      {canManage && showAddForm && (
        <div
          className="row"
          style={{
            gap: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--bd)',
            alignItems: 'flex-end',
          }}
        >
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Nama penandatangan baru…"
            style={{ flex: 1, minWidth: 140, fontSize: 12 }}
            disabled={isSaving}
            autoFocus
          />
          <button
            type="button"
            className="btn"
            style={{ padding: '0 10px', fontSize: 11.5, minHeight: 32 }}
            onClick={() => triggerPickFile('add')}
            disabled={isSaving || !newName.trim()}
          >
            {isSaving && mode === 'add' ? 'Menyimpan…' : 'Pilih PNG'}
          </button>
          <button
            type="button"
            className="btn o"
            style={{ padding: '0 9px', fontSize: 11.5, minHeight: 32 }}
            onClick={() => {
              setShowAddForm(false)
              setNewName('')
            }}
          >
            Batal
          </button>
        </div>
      )}

      {/* Panel on-demand: Pengaturan ukuran */}
      {showSizeSettings && (
        <div
          className="row"
          style={{
            gap: 10,
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            paddingTop: 6,
            borderTop: '1px solid var(--bd)',
          }}
        >
          <div style={{ width: 76 }}>
            <label htmlFor="ttdWidthPx" style={{ fontSize: 11, marginBottom: 2 }}>
              Lebar (px)
            </label>
            <input
              id="ttdWidthPx"
              type="number"
              min={20}
              max={1200}
              value={widthDraft}
              onChange={(e) => setWidthDraft(e.target.value)}
              onBlur={() => {
                syncSizeConfig(maxKbInput, Number(widthDraft), heightPxInput, keepAspectRatio)
                onAfterChange?.()
              }}
              style={{ fontSize: 12, minHeight: 30 }}
            />
          </div>

          <div style={{ width: 76 }}>
            <label htmlFor="ttdHeightPx" style={{ fontSize: 11, marginBottom: 2 }}>
              Tinggi (px)
            </label>
            <input
              id="ttdHeightPx"
              type="number"
              min={20}
              max={1200}
              value={heightDraft}
              onChange={(e) => setHeightDraft(e.target.value)}
              onBlur={() => {
                syncSizeConfig(maxKbInput, widthPxInput, Number(heightDraft), keepAspectRatio)
                onAfterChange?.()
              }}
              style={{ fontSize: 12, minHeight: 30 }}
            />
          </div>

          <div style={{ width: 82 }}>
            <label htmlFor="ttdMaxKb" style={{ fontSize: 11, marginBottom: 2 }}>
              Maks (KB)
            </label>
            <input
              id="ttdMaxKb"
              type="number"
              min={10}
              max={10240}
              value={maxKbDraft}
              onChange={(e) => setMaxKbDraft(e.target.value)}
              onBlur={() => {
                syncSizeConfig(Number(maxKbDraft), widthPxInput, heightPxInput, keepAspectRatio)
              }}
              style={{ fontSize: 12, minHeight: 30 }}
            />
          </div>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11.5,
              marginBottom: 4,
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
      )}

      {msg && (
        <div
          className={`alert ${msgTone === 'err' ? 'err' : 'ok'}`}
          role={msgTone === 'err' ? 'alert' : 'status'}
          style={{ fontSize: 11.5 }}
        >
          {msg}
        </div>
      )}
    </div>
  )
}
