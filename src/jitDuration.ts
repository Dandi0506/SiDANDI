// Helper murni untuk preset & format durasi Admin Sementara (JIT Elevation, 1..1440 menit).
export const JIT_PRESET_MINUTES = [
  { label: '1 jam', minutes: 60 },
  { label: '2 jam', minutes: 120 },
  { label: '6 jam', minutes: 360 },
  { label: '12 jam', minutes: 720 },
  { label: '24 jam', minutes: 1440 },
] as const

export function formatMinutesId(totalMinutes: number): string {
  const m = Math.max(1, Math.round(totalMinutes || 0))
  const hours = Math.floor(m / 60)
  const mins = m % 60
  if (hours === 0) return `${mins} menit`
  if (mins === 0) return `${hours} jam`
  return `${hours} jam ${mins} menit`
}
