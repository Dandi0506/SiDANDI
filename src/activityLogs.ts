import type { AuthSession } from './components/LoginPage'

export type LogCategory = 'dokumen' | 'pegawai' | 'proyek' | 'sistem'

export interface ActivityLogItem {
  id: string
  timestamp: string
  actor: string
  role: string
  category: LogCategory
  action: string
  detail: string
}

export interface NewActivityLogInput {
  category: LogCategory
  action: string
  detail: string
  actor?: string
  role?: string
}

export function formatLogTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function createActivityLogItem(
  input: NewActivityLogInput,
  session?: AuthSession | null,
  seqNumber?: number
): ActivityLogItem {
  const suffix =
    typeof seqNumber === 'number'
      ? String(seqNumber).padStart(3, '0')
      : String(Date.now()).slice(-4)

  return {
    id: `LOG-${suffix}`,
    timestamp: formatLogTimestamp(),
    actor: input.actor || session?.username || 'guest',
    role: input.role || session?.role || 'user',
    category: input.category,
    action: input.action,
    detail: input.detail,
  }
}