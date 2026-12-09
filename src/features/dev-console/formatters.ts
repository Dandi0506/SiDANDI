// Utilitas pemformatan waktu, ukuran data, durasi aktif, dan label status untuk Developer Console.

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d)
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatUptime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (d > 0) return `${d}h ${h}j ${m}m`
  if (h > 0) return `${h}j ${m}m ${rem}dtk`
  if (m > 0) return `${m}m ${rem}dtk`
  return `${rem}dtk`
}

export function formatDateTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d)
}

export function statusBadgeClass(status: string): string {
  switch (status) {
    case 'healthy':
    case 'pass':
    case 'ready':
      return 'bd g'
    case 'degraded':
    case 'warn':
      return 'bd a'
    case 'down':
    case 'fail':
    case 'failed':
      return 'bd err-pill'
    default:
      return 'bd s'
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'healthy':
      return 'Sehat'
    case 'degraded':
      return 'Terdegradasi'
    case 'down':
      return 'Gangguan'
    case 'unconfigured':
      return 'Belum Aktif'
    case 'pass':
      return 'Lulus'
    case 'warn':
      return 'Peringatan'
    case 'fail':
      return 'Gagal'
    case 'skip':
      return 'Dilewati'
    default:
      return status
  }
}
