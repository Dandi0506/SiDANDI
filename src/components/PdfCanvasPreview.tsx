import { useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

interface PdfCanvasPreviewProps {
  pdfUrl: string
  title?: string
  maxInitialPages?: number
}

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

        const targetWidth = Math.max(240, (containerWidth || host.clientWidth || 680) - 8)
        const nativeDpr = window.devicePixelRatio || 1
        const highResDpr = Math.min(Math.max(nativeDpr, 1.5), 2)

        for (let pageNum = 1; pageNum <= pagesToRender; pageNum++) {
          if (controller.signal.aborted) return
          const page = await pdfDoc.getPage(pageNum)
          if (controller.signal.aborted) return

          const baseViewport = page.getViewport({ scale: 1 })
          const fitScale = targetWidth / baseViewport.width
          const renderViewport = page.getViewport({ scale: fitScale * highResDpr })

          const canvas = document.createElement('canvas')
          canvas.width = Math.round(renderViewport.width)
          canvas.height = Math.round(renderViewport.height)
          canvas.style.display = 'block'
          canvas.style.width = '100%'
          canvas.style.height = 'auto'
          canvas.style.background = '#ffffff'
          canvas.style.boxShadow = '0 2px 6px rgba(0, 0, 0, 0.14)'
          if (pageNum < pagesToRender) {
            canvas.style.marginBottom = '10px'
          }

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
  }, [pdfUrl, showAllPages, maxInitialPages, containerWidth, useIframeFallback])

  if (useIframeFallback) {
    return (
      <iframe
        src={`${pdfUrl}#toolbar=1&navpanes=0&view=FitH`}
        title={title}
        style={{ width: '100%', minHeight: 620, border: 0, display: 'block' }}
      />
    )
  }

  return (
    <div ref={hostRef} aria-label={title} style={{ width: '100%' }}>
      {totalPages > maxInitialPages && (
        <div
          className="row"
          style={{
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 8,
            padding: '4px 8px',
            borderRadius: 8,
            background: 'var(--sf-2)',
            border: '1px solid var(--bd)',
            fontSize: 11.5,
          }}
        >
          <span style={{ color: 'var(--mut)' }}>
            Menampilkan {showAllPages ? totalPages : Math.min(totalPages, maxInitialPages)} dari{' '}
            {totalPages} halaman
          </span>
          <button
            type="button"
            className="btn o"
            style={{ padding: '3px 9px', fontSize: 11.5, minHeight: 'auto' }}
            onClick={() =>
              setUrlState((prev) => ({
                url: pdfUrl,
                totalPages: prev.url === pdfUrl ? prev.totalPages : 0,
                showAllPages: !(prev.url === pdfUrl ? prev.showAllPages : false),
                useIframeFallback: prev.url === pdfUrl ? prev.useIframeFallback : false,
              }))
            }
          >
            {showAllPages ? `Ringkas (${maxInitialPages})` : `Tampilkan Semua (${totalPages})`}
          </button>
        </div>
      )}
      <div ref={canvasBoxRef} style={{ width: '100%' }} />
    </div>
  )
}
