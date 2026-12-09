import { useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

interface PdfCanvasPreviewProps {
  pdfUrl: string
  title?: string
  maxInitialPages?: number
}

const MIN_ZOOM = 0.6
const MAX_ZOOM = 2.0
const ZOOM_STEP = 0.2

export function PdfCanvasPreview({
  pdfUrl,
  title = 'Pratinjau PDF',
  maxInitialPages = 6,
}: PdfCanvasPreviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasBoxRef = useRef<HTMLDivElement | null>(null)
  const [urlState, setUrlState] = useState<{
    url: string
    totalPages: number
    showAllPages: boolean
    useIframeFallback: boolean
  }>({
    url: pdfUrl,
    totalPages: 0,
    showAllPages: false,
    useIframeFallback: false,
  })
  const [containerWidth, setContainerWidth] = useState(0)
  const [zoom, setZoom] = useState(1)

  const isSameUrl = urlState.url === pdfUrl
  const totalPages = isSameUrl ? urlState.totalPages : 0
  const showAllPages = isSameUrl ? urlState.showAllPages : false
  const useIframeFallback = isSameUrl ? urlState.useIframeFallback : false

  useEffect(() => {
    const el = hostRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let rafId = 0
    const observer = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width || 0)
      if (nextWidth <= 0) return
      window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        setContainerWidth((prev) => (Math.abs(prev - nextWidth) >= 24 ? nextWidth : prev))
      })
    })
    observer.observe(el)
    return () => {
      window.cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const box = canvasBoxRef.current
    const host = hostRef.current
    if (!box || !host || !pdfUrl || useIframeFallback) return

    const controller = new AbortController()
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null

    void (async () => {
      try {
        const res = await fetch(pdfUrl, { signal: controller.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const arrayBuf = await res.arrayBuffer()
        if (controller.signal.aborted) return

        loadingTask = pdfjsLib.getDocument({ data: arrayBuf })
        const pdfDoc = await loadingTask.promise
        if (controller.signal.aborted) return

        setUrlState((prev) => ({
          url: pdfUrl,
          totalPages: pdfDoc.numPages,
          showAllPages: prev.url === pdfUrl ? prev.showAllPages : false,
          useIframeFallback: false,
        }))
        const pagesToRender = showAllPages
          ? pdfDoc.numPages
          : Math.min(pdfDoc.numPages, maxInitialPages)

        const baseTargetWidth = Math.max(240, (containerWidth || host.clientWidth || 680) - 12)
        const nativeDpr = window.devicePixelRatio || 1
        const highResDpr = Math.min(Math.max(nativeDpr, 1.5), 2.25)

        for (let pageNum = 1; pageNum <= pagesToRender; pageNum++) {
          if (controller.signal.aborted) return
          const page = await pdfDoc.getPage(pageNum)
          if (controller.signal.aborted) return

          // Tiap halaman dihitung skalanya sendiri agar dokumen campuran Portrait & Landscape/F4/A4 tetap proporsional
          const baseViewport = page.getViewport({ scale: 1 })
          const fitScale = (baseTargetWidth / baseViewport.width) * zoom
          const cssWidth = Math.round(baseViewport.width * fitScale)
          const cssHeight = Math.round(baseViewport.height * fitScale)
          const renderViewport = page.getViewport({ scale: fitScale * highResDpr })

          const canvas = document.createElement('canvas')
          canvas.width = Math.round(renderViewport.width)
          canvas.height = Math.round(renderViewport.height)
          canvas.style.display = 'block'
          canvas.style.width = zoom <= 1 ? '100%' : `${cssWidth}px`
          canvas.style.maxWidth = zoom <= 1 ? `${cssWidth}px` : 'none'
          canvas.style.height = zoom <= 1 ? 'auto' : `${cssHeight}px`
          canvas.style.margin = pageNum < pagesToRender ? '0 auto 10px' : '0 auto'
          canvas.style.background = '#ffffff'
          canvas.style.boxShadow = '0 2px 6px rgba(0, 0, 0, 0.14)'

          const ctx = canvas.getContext('2d', { alpha: false })
          if (!ctx) continue
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'

          await page.render({
            canvas,
            canvasContext: ctx,
            viewport: renderViewport,
          }).promise
          if (controller.signal.aborted) return

          if (pageNum === 1) {
            box.replaceChildren(canvas)
          } else {
            box.appendChild(canvas)
          }
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
        setUrlState((prev) => ({
          url: pdfUrl,
          totalPages: prev.url === pdfUrl ? prev.totalPages : 0,
          showAllPages: prev.url === pdfUrl ? prev.showAllPages : false,
          useIframeFallback: true,
        }))
      } finally {
        if (loadingTask) {
          await loadingTask.destroy().catch(() => {})
        }
      }
    })()

    return () => {
      controller.abort()
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {})
      }
    }
  }, [pdfUrl, showAllPages, maxInitialPages, containerWidth, useIframeFallback, zoom])

  if (useIframeFallback) {
    return (
      <iframe
        src={`${pdfUrl}#toolbar=1&navpanes=0&view=FitH`}
        title={title}
        style={{ width: '100%', minHeight: 620, border: 0, display: 'block' }}
      />
    )
  }

  const displayedPages = showAllPages ? totalPages : Math.min(totalPages, maxInitialPages)

  return (
    <div ref={hostRef} aria-label={title} className="pdf-canvas-host">
      {totalPages > 0 && (
        <div className="pdf-preview-toolbar noprint">
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <span className="pdf-preview-meta">
              {totalPages > maxInitialPages
                ? `${displayedPages}/${totalPages} hal`
                : `${totalPages} halaman`}
            </span>
            {totalPages > maxInitialPages && (
              <button
                type="button"
                className="btn o pdf-tool-btn"
                onClick={() =>
                  setUrlState((prev) => ({
                    url: pdfUrl,
                    totalPages: prev.url === pdfUrl ? prev.totalPages : 0,
                    showAllPages: !(prev.url === pdfUrl ? prev.showAllPages : false),
                    useIframeFallback: prev.url === pdfUrl ? prev.useIframeFallback : false,
                  }))
                }
              >
                {showAllPages ? `Ringkas (${maxInitialPages})` : `Semua (${totalPages})`}
              </button>
            )}
          </div>
          <div className="row" style={{ gap: 4, alignItems: 'center' }}>
            <button
              type="button"
              className="btn o pdf-tool-btn"
              aria-label="Perkecil pratinjau"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 10) / 10))}
            >
              −
            </button>
            <button
              type="button"
              className="btn o pdf-tool-btn"
              aria-label="Reset ukuran pratinjau ke pas lebar"
              title="Pas lebar (100%)"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="btn o pdf-tool-btn"
              aria-label="Perbesar pratinjau"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 10) / 10))}
            >
              +
            </button>
          </div>
        </div>
      )}
      <div ref={canvasBoxRef} className="pdf-canvas-stage" />
    </div>
  )
}
