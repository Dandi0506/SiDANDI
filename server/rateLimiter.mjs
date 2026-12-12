// Bounded in-memory token-bucket rate limiter (OOD-RATE-LIMIT = Option A) for single-instance Render.

/**
 * Creates a bounded token-bucket limiter keyed by client identifier (e.g., IP or IP|username).
 * Oldest keys are evicted once `maxEntries` is reached so heap usage remains O(1).
 */
export function createTokenBucketLimiter({
  capacity = 10,
  refillPerSec = 0.5,
  maxEntries = 2000,
  now = () => Date.now(),
} = {}) {
  const safeCapacity = Math.max(1, Number(capacity) || 10)
  const safeRefill = Math.max(0.001, Number(refillPerSec) || 0.5)
  const safeMaxEntries = Math.max(10, Math.floor(Number(maxEntries) || 2000))
  const buckets = new Map()

  function consume(rawKey, cost = 1) {
    const key = String(rawKey || 'anonymous').slice(0, 180)
    const currentMs = now()
    let entry = buckets.get(key)

    if (!entry) {
      if (buckets.size >= safeMaxEntries) {
        const oldestKey = buckets.keys().next().value
        if (oldestKey !== undefined) buckets.delete(oldestKey)
      }
      entry = {
        tokens: safeCapacity,
        lastRefillMs: currentMs,
      }
    } else {
      const elapsedSec = Math.max(0, (currentMs - entry.lastRefillMs) / 1000)
      entry.tokens = Math.min(safeCapacity, entry.tokens + elapsedSec * safeRefill)
      entry.lastRefillMs = currentMs
      // Refresh LRU insertion order
      buckets.delete(key)
    }

    const needed = Math.max(1, Number(cost) || 1)
    if (entry.tokens >= needed) {
      entry.tokens -= needed
      buckets.set(key, entry)
      return {
        allowed: true,
        remaining: Math.floor(entry.tokens),
        retryAfterSec: 0,
      }
    }

    buckets.set(key, entry)
    const deficit = needed - entry.tokens
    const retryAfterSec = Math.max(1, Math.ceil(deficit / safeRefill))
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
    }
  }

  function reset() {
    buckets.clear()
  }

  return {
    consume,
    reset,
    size: () => buckets.size,
  }
}

/**
 * Emits standardized HTTP 429 response with `Retry-After` header.
 */
export function sendRateLimitExceeded(
  sendJson,
  res,
  retryAfterSec,
  message = 'Terlalu banyak permintaan. Coba lagi beberapa saat lagi.'
) {
  const cleanSec = Math.max(1, Math.ceil(Number(retryAfterSec) || 1))
  if (typeof res?.setHeader === 'function') {
    res.setHeader('Retry-After', String(cleanSec))
  } else if (res?.headers && typeof res.headers === 'object') {
    res.headers['Retry-After'] = String(cleanSec)
  }
  sendJson(res, 429, {
    ok: false,
    code: 'RATE_LIMIT_EXCEEDED',
    error: message,
    retryAfterSec: cleanSec,
  })
}
