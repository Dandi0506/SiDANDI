// Helper envelope respons error standar (LOW-BE-01) dan paginasi opsional (MED-BE-05).

export function sendApiError(sendJson, res, statusCode, code, error, extra = undefined) {
  const payload = {
    ok: false,
    code: String(code || 'INTERNAL_ERROR'),
    error: String(error || 'Terjadi kesalahan pada server.'),
    ...(extra && typeof extra === 'object' ? extra : {}),
  }
  sendJson(res, statusCode, payload)
}

export function parsePaginationParams(searchParams, { defaultLimit = 0, maxLimit = 500 } = {}) {
  const rawLimit = searchParams?.get?.('limit')
  const rawPage = searchParams?.get?.('page')
  if ((rawLimit === null || rawLimit === undefined || rawLimit === '') && defaultLimit <= 0) {
    return { enabled: false, page: 1, limit: 0, offset: 0 }
  }
  const safeMaxLimit = Math.max(1, Number.isFinite(maxLimit) ? Math.floor(maxLimit) : 500)
  const parsedLimit = Number.parseInt(String(rawLimit ?? defaultLimit), 10)
  const fallbackLimit = Math.min(safeMaxLimit, Math.max(1, defaultLimit || 50))
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(safeMaxLimit, parsedLimit) : fallbackLimit
  const parsedPage = Number.parseInt(String(rawPage ?? '1'), 10)
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1
  return {
    enabled: true,
    page,
    limit,
    offset: (page - 1) * limit,
  }
}
