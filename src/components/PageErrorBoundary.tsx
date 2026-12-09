import { Component, type ErrorInfo, type ReactNode } from 'react'

interface PageErrorBoundaryProps {
  pageKey: string
  children: ReactNode
  onResetPage?: (pageKey: string) => void
}

interface PageErrorBoundaryState {
  hasError: boolean
  isChunkError: boolean
  message: string
  techDetail: string
}

export class PageErrorBoundary extends Component<
  PageErrorBoundaryProps,
  PageErrorBoundaryState
> {
  state: PageErrorBoundaryState = {
    hasError: false,
    isChunkError: false,
    message: '',
    techDetail: '',
  }

  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    const raw = error?.message || ''
    const isChunkError =
      /Failed to fetch dynamically imported module|Loading chunk|Importing a module script failed|error loading dynamically imported module/i.test(
        raw
      )
    return {
      hasError: true,
      isChunkError,
      message: isChunkError
        ? 'Pembaruan aplikasi tersedia atau koneksi sempat terputus saat memuat halaman. Muat ulang aplikasi untuk melanjutkan.'
        : 'Terjadi kendala tak terduga saat menampilkan halaman ini. Anda dapat mencoba membuka ulang halaman atau memuat ulang aplikasi.',
      techDetail: raw,
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[SiDANDI PageErrorBoundary]', error, info.componentStack)
  }

  componentDidUpdate(prevProps: PageErrorBoundaryProps) {
    if (this.state.hasError && prevProps.pageKey !== this.props.pageKey) {
      this.setState({ hasError: false, isChunkError: false, message: '', techDetail: '' })
    }
  }

  render() {
    if (this.state.hasError) {
      const { isChunkError, message, techDetail } = this.state
      return (
        <div className="card pad" role="alert" style={{ maxWidth: 560, margin: '24px auto' }}>
          <h2 style={{ marginTop: 0, marginBottom: 8 }}>Halaman mengalami gangguan</h2>
          <p className="sub" style={{ marginBottom: 14 }}>
            {message}
          </p>
          {techDetail && !isChunkError && (
            <details style={{ marginBottom: 14, fontSize: 12, color: 'var(--ink2)' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Detail teknis</summary>
              <pre style={{ marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {techDetail}
              </pre>
            </details>
          )}
          <div className="row" style={{ gap: 8 }}>
            {isChunkError ? (
              <button
                type="button"
                className="btn"
                onClick={() => window.location.reload()}
              >
                Muat Ulang Aplikasi
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    this.props.onResetPage?.(this.props.pageKey)
                    this.setState({ hasError: false, isChunkError: false, message: '', techDetail: '' })
                  }}
                >
                  Coba Lagi
                </button>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => window.location.reload()}
                >
                  Muat Ulang Aplikasi
                </button>
              </>
            )}
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
