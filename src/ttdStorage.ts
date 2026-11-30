export interface TtdItem {
  name: string
  key: string
  url: string
}

export interface TtdSizeConfig {
  maxFileBytes: number
  widthPx: number
  heightPx: number
  keepAspectRatio?: boolean
}

export const DEFAULT_TTD_SIZE_CONFIG: TtdSizeConfig = {
  maxFileBytes: 500 * 1024, // 500 KB
  widthPx: 180,
  heightPx: 80,
  keepAspectRatio: true,
}

export function sanitizeTtdName(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\\/]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildTtdR2Key(rawName: string): string {
  const safeName = sanitizeTtdName(rawName)
  return `TTD/${safeName}/${safeName}.png`
}

export function formatBytesToReadable(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

export function validateTtdFileSize(
  file: File | Blob,
  maxFileBytes = DEFAULT_TTD_SIZE_CONFIG.maxFileBytes
): string | null {
  if (file.size <= 0) {
    return 'File gambar kosong.'
  }
  if (file.size > maxFileBytes) {
    return `Ukuran file (${formatBytesToReadable(file.size)}) melebihi batas maksimal ${formatBytesToReadable(maxFileBytes)}.`
  }
  return null
}

export function fitImageSizeWithinBox(
  naturalWidth: number,
  naturalHeight: number,
  maxWidthPx: number,
  maxHeightPx: number
): { width: number; height: number } {
  const safeMaxW = Math.max(20, Math.round(maxWidthPx || DEFAULT_TTD_SIZE_CONFIG.widthPx))
  const safeMaxH = Math.max(20, Math.round(maxHeightPx || DEFAULT_TTD_SIZE_CONFIG.heightPx))

  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: safeMaxW, height: safeMaxH }
  }

  const ratio = Math.min(safeMaxW / naturalWidth, safeMaxH / naturalHeight)
  return {
    width: Math.max(1, Math.round(naturalWidth * ratio)),
    height: Math.max(1, Math.round(naturalHeight * ratio)),
  }
}

export function resolveTtdRenderSize(
  config: TtdSizeConfig,
  naturalDim?: { width: number; height: number } | null
): { width: number; height: number } {
  const safeW = Math.max(20, Math.round(config.widthPx || DEFAULT_TTD_SIZE_CONFIG.widthPx))
  const safeH = Math.max(20, Math.round(config.heightPx || DEFAULT_TTD_SIZE_CONFIG.heightPx))
  const keepRatio = config.keepAspectRatio ?? true

  if (keepRatio && naturalDim && naturalDim.width > 0 && naturalDim.height > 0) {
    return fitImageSizeWithinBox(naturalDim.width, naturalDim.height, safeW, safeH)
  }
  return { width: safeW, height: safeH }
}

export async function readImageNaturalSize(
  file: File | Blob
): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file)
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
      img.onerror = () => reject(new Error('File bukan gambar valid atau rusak.'))
      img.src = objectUrl
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function readImageNaturalSizeFromUrl(
  url: string,
  signal?: AbortSignal
): Promise<{ width: number; height: number } | null> {
  if (!url) return null
  return new Promise((resolve) => {
    const img = new Image()
    if (!url.startsWith('blob:') && !url.startsWith('data:')) {
      img.crossOrigin = 'anonymous'
    }
    const onAbort = () => {
      cleanup()
      resolve(null)
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    img.onload = () => {
      cleanup()
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ width: img.naturalWidth, height: img.naturalHeight })
      } else {
        resolve(null)
      }
    }
    img.onerror = () => {
      cleanup()
      resolve(null)
    }
    img.src = url
  })
}

function resolveTtdUrl(baseUrl: string, rawUrl?: string, key?: string): string {
  const target = (rawUrl || '').trim()
  if (/^https?:\/\//i.test(target) || target.startsWith('blob:') || target.startsWith('data:')) {
    return target
  }
  const cleanBase = baseUrl.replace(/\/+$/, '')
  if (target.startsWith('/')) {
    return cleanBase ? `${cleanBase}${target}` : target
  }
  const cleanKey = (key || target).replace(/^\/+/, '')
  return cleanBase ? `${cleanBase}/api/ttd/file?key=${encodeURIComponent(cleanKey)}` : cleanKey
}

export async function listTtdFromR2(
  baseUrl: string,
  authToken?: string,
  signal?: AbortSignal
): Promise<TtdItem[]> {
  if (!baseUrl) return []
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/ttd/list`, {
    signal,
    headers: {
      ...(baseUrl.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
  })
  if (!res.ok) {
    throw new Error(`Gagal memuat daftar TTD (${res.status})`)
  }
  const payload = await res.json().catch(() => ({}))
  const rawItems: Array<{ name?: string; key?: string; url?: string }> = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : []

  const normalized: TtdItem[] = []
  for (const it of rawItems) {
    const key = String(it.key ?? '').trim()
    const match = key.match(/^TTD\/([^/]+)\/[^/]+\.png$/i)
    const name = sanitizeTtdName(it.name || (match ? decodeURIComponent(match[1]) : ''))
    if (!name) continue
    const finalKey = key || buildTtdR2Key(name)
    normalized.push({
      name,
      key: finalKey,
      url: resolveTtdUrl(baseUrl, it.url, finalKey),
    })
  }
  return normalized
}

export async function upsertTtdToR2(params: {
  baseUrl: string
  name: string
  file: File | Blob
  maxFileBytes?: number
  authToken?: string
}): Promise<TtdItem> {
  const safeName = sanitizeTtdName(params.name)
  if (!safeName) {
    throw new Error('Nama tanda tangan wajib diisi.')
  }
  if (!params.baseUrl) {
    throw new Error('URL backend/R2 belum dikonfigurasi.')
  }

  const sizeError = validateTtdFileSize(
    params.file,
    params.maxFileBytes ?? DEFAULT_TTD_SIZE_CONFIG.maxFileBytes
  )
  if (sizeError) {
    throw new Error(sizeError)
  }

  const key = buildTtdR2Key(safeName)
  const buf = await params.file.arrayBuffer()
  const base = params.baseUrl.replace(/\/+$/, '')
  const uploadUrl = `${base}/api/ttd/upload?name=${encodeURIComponent(safeName)}&key=${encodeURIComponent(key)}`

  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': 'image/png',
      ...(base.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(params.authToken ? { Authorization: `Bearer ${params.authToken}` } : {}),
    },
    body: buf,
  })

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}))
    throw new Error(errBody?.error || `Gagal menyimpan gambar TTD ke R2 (${res.status})`)
  }

  const data = await res.json().catch(() => ({}))
  return {
    name: safeName,
    key,
    url: resolveTtdUrl(base, data?.url, key),
  }
}

export async function fetchTtdBuffer(
  url: string,
  options?: { baseUrl?: string; authToken?: string; signal?: AbortSignal }
): Promise<ArrayBuffer | null> {
  const cleanUrl = String(url ?? '').trim()
  if (!cleanUrl) return null

  const baseUrl = options?.baseUrl ?? ''
  const authToken = options?.authToken ?? ''

  const res = await fetch(cleanUrl, {
    signal: options?.signal,
    headers: {
      ...(baseUrl.includes('ngrok') || cleanUrl.includes('ngrok')
        ? { 'ngrok-skip-browser-warning': 'true' }
        : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
  })
  if (!res.ok) {
    throw new Error(`Gagal mengunduh gambar TTD (${res.status})`)
  }
  return res.arrayBuffer()
}

export async function fetchTtdBlobUrl(
  url: string,
  options?: { baseUrl?: string; authToken?: string; signal?: AbortSignal }
): Promise<string | null> {
  const cleanUrl = String(url ?? '').trim()
  if (!cleanUrl) return null
  if (cleanUrl.startsWith('blob:') || cleanUrl.startsWith('data:')) return cleanUrl

  const buf = await fetchTtdBuffer(cleanUrl, options)
  if (!buf || buf.byteLength === 0) return null
  return URL.createObjectURL(new Blob([buf], { type: 'image/png' }))
}