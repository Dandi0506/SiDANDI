// Komponen presentasi murni untuk baris kosong atau indikator muat data tabel.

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
  return (
    <tr>
      <td colSpan={colSpan} style={{ color: 'var(--mut)' }}>
        {loading ? loadingText : emptyText}
      </td>
    </tr>
  )
}
