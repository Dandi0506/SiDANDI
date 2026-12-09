// Baris skeleton tabel yang dapat dipakai ulang selama proses pengambilan data.

export interface TableSkeletonRowsProps {
  cols: number
  rows?: number
  ariaLabel?: string
}

const CELL_WIDTHS = ['74%', '56%', '64%', '48%', '80%', '60%']

export function TableSkeletonRows({
  cols,
  rows = 5,
  ariaLabel = 'Memuat data tabel',
}: TableSkeletonRowsProps) {
  const colCount = Math.max(1, cols)
  return (
    <>
      {Array.from({ length: rows }, (_, rowIdx) => (
        <tr
          key={rowIdx}
          aria-label={rowIdx === 0 ? ariaLabel : undefined}
          aria-hidden={rowIdx > 0 ? true : undefined}
        >
          {Array.from({ length: colCount }, (_, colIdx) => {
            const w = CELL_WIDTHS[(rowIdx + colIdx) % CELL_WIDTHS.length]
            return (
              <td key={colIdx}>
                <span
                  className="skel-shimmer"
                  style={{
                    display: 'block',
                    width: w,
                    height: 12,
                    borderRadius: 5,
                  }}
                />
              </td>
            )
          })}
        </tr>
      ))}
    </>
  )
}
