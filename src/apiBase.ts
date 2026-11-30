// Satu-satunya tempat yang menentukan alamat backend SiDANDI.
//   1. Override tersimpan di browser (diatur dari halaman Dokumen, atau ?api=...)
//   2. Mode pengembangan Vite (npm run dev): server API di port 3001 pada host yang sama
//   3. Hasil build (npm run build): frontend disajikan oleh preview-server.mjs, jadi API ada di origin yang sama.
//      Ini yang membuat aplikasi bisa dipakai lewat domain/IP VPS tanpa pengaturan tambahan.
export const STORAGE_API_KEY = 'sidandi_custom_api_base'

export function getApiBase(): string {
  try {
    const saved = localStorage.getItem(STORAGE_API_KEY)?.trim()
    if (saved) return saved.replace(/\/+$/, '')
  } catch {
    // Abaikan jika localStorage diblokir
  }
  if (import.meta.env.DEV) return `http://${window.location.hostname || 'localhost'}:3001`
  return window.location.origin
}
