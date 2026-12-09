// Komponen presentasi murni untuk baris kosong atau indikator muat data tabel.
import { TableSkeletonRows } from './TableSkeletonRows'

export interface EmptyTableRowProps {
  colSpan: number
  loading?: boolean
  loadingText: string
  emptyText: string
}

export function EmptyTableRow({
  colSpan,
  loading = false,
  loadingText,
  emptyText,
}: EmptyTableRowProps) {
  if (loading) {
    return <TableSkeletonRows cols={colSpan} rows={6} ariaLabel={loadingText} />
  }
  return (
    <tr>
      <td colSpan={colSpan} style={{ color: 'var(--mut)' }}>
        {emptyText}
      </td>
    </tr>
  )
}
