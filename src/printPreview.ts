// Helper cetak pratinjau dokumen: mendukung blob PDF dalam iframe maupun pratinjau HTML fallback.

export function printPreviewDocument(opts: {
  pdfUrl?: string | null
  title?: string
}): void {
  const pdfUrl = typeof opts.pdfUrl === 'string' ? opts.pdfUrl.trim() : ''
  if (pdfUrl && (pdfUrl.startsWith('blob:') || pdfUrl.startsWith('/'))) {
    const iframe = document.createElement('iframe')
    iframe.style.position = 'fixed'
    iframe.style.right = '0'
    iframe.style.bottom = '0'
    iframe.style.width = '1px'
    iframe.style.height = '1px'
    iframe.style.border = '0'
    iframe.style.opacity = '0'
    iframe.style.pointerEvents = 'none'
    iframe.setAttribute('aria-hidden', 'true')
    if (opts.title) iframe.title = opts.title
    iframe.src = pdfUrl

    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe)
      }
    }

    const fallbackTimer = window.setTimeout(cleanup, 60_000)

    iframe.onload = () => {
      try {
        const win = iframe.contentWindow
        if (win) {
          win.addEventListener('afterprint', () => {
            window.clearTimeout(fallbackTimer)
            window.setTimeout(cleanup, 400)
          })
          win.focus()
          win.print()
          return
        }
      } catch {
        // Fallback cetak halaman bila akses contentWindow dibatasi browser
      }
      window.clearTimeout(fallbackTimer)
      cleanup()
      window.print()
    }

    document.body.appendChild(iframe)
    return
  }

  window.print()
}
