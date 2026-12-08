// SiDANDI Field Biometric Face Matching Helper (128-dim descriptor validation & Euclidean matching)

export const BIOMETRIC_MODEL_VERSION = 'face-api-128d-v1'
export const BIOMETRIC_DESCRIPTOR_LENGTH = 128
export const BIOMETRIC_MATCH_THRESHOLD = 0.5

/**
 * Validates and normalizes a 128-dimensional face embedding vector.
 * @param {unknown} raw
 * @returns {{ ok: true, vector: number[] } | { ok: false, error: string }}
 */
export function validateFaceDescriptor(raw) {
  if (!Array.isArray(raw) || raw.length !== BIOMETRIC_DESCRIPTOR_LENGTH) {
    return {
      ok: false,
      error: `Descriptor wajah harus berupa array ${BIOMETRIC_DESCRIPTOR_LENGTH} angka.`,
    }
  }
  const vector = new Array(BIOMETRIC_DESCRIPTOR_LENGTH)
  let sumSq = 0
  for (let i = 0; i < BIOMETRIC_DESCRIPTOR_LENGTH; i++) {
    const val = Number(raw[i])
    if (!Number.isFinite(val) || Math.abs(val) > 10) {
      return {
        ok: false,
        error: 'Descriptor wajah mengandung nilai numerik tidak valid.',
      }
    }
    const rounded = Math.round(val * 1e6) / 1e6
    vector[i] = rounded
    sumSq += rounded * rounded
  }
  if (Math.sqrt(sumSq) < 0.1) {
    return {
      ok: false,
      error: 'Descriptor wajah kosong atau tidak terbaca dengan jelas.',
    }
  }
  return { ok: true, vector }
}

/**
 * Computes Euclidean distance between two equal-length 128-dim descriptors.
 * @param {number[]} vecA
 * @param {number[]} vecB
 * @returns {number}
 */
export function computeEuclideanDistance(vecA, vecB) {
  if (
    !Array.isArray(vecA) ||
    !Array.isArray(vecB) ||
    vecA.length !== BIOMETRIC_DESCRIPTOR_LENGTH ||
    vecB.length !== BIOMETRIC_DESCRIPTOR_LENGTH
  ) {
    return Number.POSITIVE_INFINITY
  }
  let sum = 0
  for (let i = 0; i < BIOMETRIC_DESCRIPTOR_LENGTH; i++) {
    const diff = Number(vecA[i]) - Number(vecB[i])
    if (!Number.isFinite(diff)) return Number.POSITIVE_INFINITY
    sum += diff * diff
  }
  return Math.sqrt(sum)
}

/**
 * Compares live 128-dim descriptor against stored template using Euclidean distance threshold.
 * @param {number[]} liveVec
 * @param {number[]} storedVec
 * @param {number} [threshold]
 */
export function matchFaceDescriptor(liveVec, storedVec, threshold = BIOMETRIC_MATCH_THRESHOLD) {
  const distance = computeEuclideanDistance(liveVec, storedVec)
  const validDistance = Number.isFinite(distance)
  return {
    matched: validDistance && distance <= threshold,
    distance: validDistance ? Math.round(distance * 10000) / 10000 : null,
    threshold,
  }
}
