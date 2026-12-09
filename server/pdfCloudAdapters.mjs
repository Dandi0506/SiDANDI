import crypto from 'node:crypto'

/**
 * Memastikan buffer merupakan PDF valid (%PDF).
 * @param {unknown} buf
 * @returns {boolean}
 */
export function isPdfBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 4 &&
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46
  )
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8')
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function combineSignalWithTimeout(parentSignal, timeoutMs) {
  const controller = new AbortController()
  const abortFromParent = () => {
    controller.abort(parentSignal?.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }))
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      abortFromParent()
    } else if (typeof parentSignal.addEventListener === 'function') {
      parentSignal.addEventListener('abort', abortFromParent, { once: true })
    }
  }

  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 45000
  const timer = setTimeout(() => {
    controller.abort(Object.assign(new Error('Cloud PDF conversion timeout'), { name: 'TimeoutError', statusCode: 504 }))
  }, ms)
  if (typeof timer.unref === 'function') timer.unref()

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      if (parentSignal && typeof parentSignal.removeEventListener === 'function') {
        parentSignal.removeEventListener('abort', abortFromParent)
      }
    },
  }
}

/**
 * Adapter offload konversi DOCX -> PDF ke worker eksternal (Gotenberg atau endpoint raw HTTP).
 */
export function createExternalWorkerAdapter({
  url,
  apiKey = '',
  mode = '',
  timeoutMs = 45000,
  fetchImpl = globalThis.fetch,
}) {
  const cleanUrl = String(url || '').trim()
  if (!cleanUrl) {
    throw new Error('PDF_CONVERTER_URL tidak boleh kosong.')
  }
  const normalizedMode = String(mode || '').trim().toLowerCase()
  const useGotenberg =
    normalizedMode === 'gotenberg' ||
    (normalizedMode !== 'raw' && /\/forms\/libreoffice\/convert|gotenberg/i.test(cleanUrl))

  return {
    engine: 'external',
    version: useGotenberg ? 'Gotenberg Worker' : 'External PDF Worker',
    async convert(docxBuffer, opts = {}) {
      const { signal, cleanup } = combineSignalWithTimeout(opts?.signal, timeoutMs)
      try {
        const headers = {}
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`
          headers['X-API-Key'] = apiKey
        }

        let body
        if (useGotenberg) {
          const form = new FormData()
          form.append(
            'files',
            new Blob([docxBuffer], {
              type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            }),
            'input.docx'
          )
          body = form
        } else {
          headers['Content-Type'] =
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          body = docxBuffer
        }

        const res = await fetchImpl(cleanUrl, {
          method: 'POST',
          headers,
          body,
          signal,
        })
        if (!res.ok) {
          const errText = await res.text().catch(() => '')
          throw Object.assign(
            new Error(`External PDF worker error (${res.status}): ${errText.slice(0, 180) || res.statusText}`),
            { statusCode: res.status >= 500 ? 502 : res.status }
          )
        }
        const pdfBuf = Buffer.from(await res.arrayBuffer())
        if (!isPdfBuffer(pdfBuf)) {
          throw Object.assign(new Error('Respons worker eksternal bukan berkas PDF yang valid.'), {
            statusCode: 502,
          })
        }
        return pdfBuf
      } finally {
        cleanup()
      }
    },
  }
}

/**
 * Adapter offload konversi DOCX -> PDF via Google Drive API (Service Account JWT).
 * Upload sementara -> export PDF -> hapus file sementara secara otomatis.
 */
export function createGoogleDriveAdapter({
  clientEmail,
  privateKey,
  folderId = '',
  timeoutMs = 45000,
  fetchImpl = globalThis.fetch,
}) {
  const email = String(clientEmail || '').trim()
  const pemKey = String(privateKey || '').replace(/\\n/g, '\n').trim()
  if (!email || !pemKey) {
    throw new Error('Kredensial Google Drive Service Account tidak lengkap.')
  }

  let cachedToken = ''
  let tokenExpiresAtMs = 0

  async function getAccessToken(signal) {
    const nowSec = Math.floor(Date.now() / 1000)
    if (cachedToken && Date.now() < tokenExpiresAtMs - 60000) {
      return cachedToken
    }

    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: email,
        scope: 'https://www.googleapis.com/auth/drive.file',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    )
    const signingInput = `${header}.${payload}`
    const signer = crypto.createSign('RSA-SHA256')
    signer.update(signingInput)
    signer.end()
    const signature = base64UrlEncode(signer.sign(pemKey))
    const assertion = `${signingInput}.${signature}`

    const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
      signal,
    })

    if (!tokenRes.ok) {
      const msg = await tokenRes.text().catch(() => '')
      throw Object.assign(
        new Error(`Google OAuth gagal (${tokenRes.status}): ${msg.slice(0, 180)}`),
        { statusCode: 502 }
      )
    }

    const tokenData = await tokenRes.json()
    if (!tokenData?.access_token) {
      throw Object.assign(new Error('Google OAuth tidak mengembalikan access_token.'), {
        statusCode: 502,
      })
    }
    const expiresInSec = Number(tokenData.expires_in) || 3600
    cachedToken = String(tokenData.access_token)
    tokenExpiresAtMs = Date.now() + expiresInSec * 1000
    return cachedToken
  }

  return {
    engine: 'google-drive',
    version: 'Google Drive Export API',
    async convert(docxBuffer, opts = {}) {
      const { signal, cleanup } = combineSignalWithTimeout(opts?.signal, timeoutMs)
      let uploadedFileId = ''
      let accessToken = ''
      try {
        accessToken = await getAccessToken(signal)

        const boundary = `sidandi-${crypto.randomUUID()}`
        const metadata = {
          name: 'sidandi-preview.docx',
          mimeType: 'application/vnd.google-apps.document',
          ...(folderId ? { parents: [String(folderId).trim()] } : {}),
        }

        const headPart = Buffer.from(
          `--${boundary}\r\n` +
            `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
            `${JSON.stringify(metadata)}\r\n` +
            `--${boundary}\r\n` +
            `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`,
          'utf8'
        )
        const tailPart = Buffer.from(`\r\n--${boundary}--`, 'utf8')
        const multipartBody = Buffer.concat([headPart, Buffer.from(docxBuffer), tailPart])

        const uploadRes = await fetchImpl(
          'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body: multipartBody,
            signal,
          }
        )
        if (!uploadRes.ok) {
          const msg = await uploadRes.text().catch(() => '')
          throw Object.assign(
            new Error(`Google Drive upload gagal (${uploadRes.status}): ${msg.slice(0, 180)}`),
            { statusCode: 502 }
          )
        }

        const uploadData = await uploadRes.json()
        uploadedFileId = String(uploadData?.id || '').trim()
        if (!uploadedFileId) {
          throw Object.assign(new Error('Google Drive tidak mengembalikan file id.'), {
            statusCode: 502,
          })
        }

        const exportRes = await fetchImpl(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(uploadedFileId)}/export?mimeType=application/pdf`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
            signal,
          }
        )
        if (!exportRes.ok) {
          const msg = await exportRes.text().catch(() => '')
          throw Object.assign(
            new Error(`Google Drive export gagal (${exportRes.status}): ${msg.slice(0, 180)}`),
            { statusCode: 502 }
          )
        }

        const pdfBuf = Buffer.from(await exportRes.arrayBuffer())
        if (!isPdfBuffer(pdfBuf)) {
          throw Object.assign(new Error('Respons Google Drive export bukan berkas PDF valid.'), {
            statusCode: 502,
          })
        }
        return pdfBuf
      } finally {
        cleanup()
        if (uploadedFileId && accessToken) {
          try {
            const delCtrl = new AbortController()
            const delTimer = setTimeout(() => delCtrl.abort(), 8000)
            if (typeof delTimer.unref === 'function') delTimer.unref()
            try {
              await fetchImpl(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(uploadedFileId)}`,
                {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${accessToken}` },
                  signal: delCtrl.signal,
                }
              )
            } finally {
              clearTimeout(delTimer)
            }
          } catch {
            // Abaikan error penghapusan file sementara agar hasil/error utama tetap terjaga
          }
        }
      }
    },
  }
}

/**
 * Menentukan adapter konversi PDF cloud/eksternal dari environment server.
 * Return null bila hanya engine lokal yang dipakai atau PDF_ENGINE memaksa lokal.
 */
export function resolveCloudPdfAdapterFromEnv(env = process.env, opts = {}) {
  const forcedEngine = String(env.PDF_ENGINE || '').trim().toLowerCase()
  if (forcedEngine === 'local' || forcedEngine === 'libreoffice' || forcedEngine === 'word') {
    return null
  }

  const timeoutMs = Number.isFinite(opts?.timeoutMs) ? opts.timeoutMs : 45000
  const fetchImpl = typeof opts?.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch

  const converterUrl = String(env.PDF_CONVERTER_URL || '').trim()
  if (converterUrl) {
    return createExternalWorkerAdapter({
      url: converterUrl,
      apiKey: String(env.PDF_CONVERTER_API_KEY || '').trim(),
      mode: String(env.PDF_CONVERTER_MODE || '').trim(),
      timeoutMs,
      fetchImpl,
    })
  }

  const saJsonRaw = String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim()
  let clientEmail = String(env.GOOGLE_DRIVE_CLIENT_EMAIL || '').trim()
  let privateKey = String(env.GOOGLE_DRIVE_PRIVATE_KEY || '').trim()

  if (saJsonRaw) {
    try {
      const parsed = JSON.parse(saJsonRaw)
      if (parsed && typeof parsed === 'object') {
        if (!clientEmail && typeof parsed.client_email === 'string') {
          clientEmail = parsed.client_email.trim()
        }
        if (!privateKey && typeof parsed.private_key === 'string') {
          privateKey = parsed.private_key.trim()
        }
      }
    } catch {
      console.warn('[PDF] GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON tidak valid JSON, dilewati.')
    }
  }

  if (clientEmail && privateKey) {
    return createGoogleDriveAdapter({
      clientEmail,
      privateKey,
      folderId: String(env.GOOGLE_DRIVE_FOLDER_ID || '').trim(),
      timeoutMs,
      fetchImpl,
    })
  }

  return null
}
