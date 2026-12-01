// Satu-satunya tempat yang menentukan alamat backend SiDANDI.
//   1. Hasil build produksi (!import.meta.env.DEV): selalu pakai window.location.origin
//      (mencegah pembajakan API/token lewat ?api= atau localStorage).
//   2. Mode pengembangan Vite (npm run dev): boleh memakai override lokal, default port 3001.
export const STORAGE_API_KEY = 'sidandi_custom_api_base'

export function getApiBase(): string {
  if (!import.meta.env.DEV) {
    return window.location.origin
  }
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved && /^https?:\/\//i.test(saved)) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }
  return `http://${window.location.hostname || 'localhost'}:3001`
}
