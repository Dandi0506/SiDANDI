import { Component, type ErrorInfo, type ReactNode } from 'react'

interface PageErrorBoundaryProps {
  pageKey: string
  children: ReactNode
}

interface PageErrorBoundaryState {
  hasError: boolean
  message: string
}

export class PageErrorBoundary extends Component<
  PageErrorBoundaryProps,
  PageErrorBoundaryState
> {
  state: PageErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    const raw = error?.message || ''
    const isChunkError =
      /Failed to fetch dynamically imported module|Loading chunk|Importing a module script failed|error loading dynamically imported module/i.test(
        raw
      )
    return {
      hasError: true,
      message: isChunkError
        ? 'Versi terbaru SiDANDI baru saja dirilis atau koneksi sempat terputus saat memuat halaman. Klik "Muat Ulang Aplikasi" untuk memperbarui.'
        : raw || 'Terjadi kesalahan saat menampilkan halaman.',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[SiDANDI PageErrorBoundary]', error, info.componentStack)
  }

  componentDidUpdate(prevProps: PageErrorBoundaryProps) {
    if (this.state.hasError && prevProps.pageKey !== this.props.pageKey) {
      this.setState({ hasError: false, message: '' })
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="card pad" role="alert" style={{ maxWidth: 560, margin: '24px auto' }}>
          <h2 style={{ marginTop: 0, marginBottom: 8 }}>Halaman mengalami gangguan</h2>
          <p className="sub" style={{ marginBottom: 14 }}>
            {this.state.message}
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() => this.setState({ hasError: false, message: '' })}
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
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
