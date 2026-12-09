// Komponen presentasi murni untuk kontrol paginasi dan ringkasan jumlah baris.
import type { ReactNode } from 'react'

export interface PaginationBarProps {
  currentPage: number
  totalPages: number
  totalFiltered: number
  totalAll?: number
  pageStartIndex: number
  pageSize: number
  itemLabel: string
  extraMeta?: ReactNode
  onPageChange: (nextPage: number) => void
}

export function PaginationBar({
  currentPage,
  totalPages,
  totalFiltered,
  totalAll,
  pageStartIndex,
  pageSize,
  itemLabel,
  extraMeta,
  onPageChange,
}: PaginationBarProps) {
  const start = totalFiltered === 0 ? 0 : pageStartIndex + 1
  const end = Math.min(pageStartIndex + pageSize, totalFiltered)

  return (
    <div
      className="row"
      style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
    >
      <div className="sub">
        Menampilkan {totalFiltered === 0 ? '0' : `${start}–${end}`} dari {totalFiltered} {itemLabel}
        {typeof totalAll === 'number' && totalAll !== totalFiltered ? ` (total ${totalAll})` : ''}
        {extraMeta ? <> · {extraMeta}</> : null}
      </div>
      {totalPages > 1 && (
        <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className="btn o"
            style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
            disabled={currentPage <= 1}
            onClick={() => onPageChange(currentPage - 1)}
          >
            ‹ Sebelumnya
          </button>
          <span className="sub" style={{ fontSize: 12 }}>
            Hal <b>{currentPage}</b> / {totalPages}
          </span>
          <button
            type="button"
            className="btn o"
            style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(currentPage + 1)}
          >
            Berikutnya ›
          </button>
        </div>
      )}
    </div>
  )
}
