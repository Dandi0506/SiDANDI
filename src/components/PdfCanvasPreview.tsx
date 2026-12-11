import { useCallback, useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

interface PdfCanvasPreviewProps {
  pdfUrl: string
  title?: string
  maxInitialPages?: number
}

const MIN_ZOOM = 0.25
const MAX_ZOOM = 2.0
const ZOOM_STEP_SMALL = 0.1
const ZOOM_STEP_LARGE = 0.2

function stepZoom(current: number, direction: 1 | -1): number {
  const step = (direction > 0 ? current >= 1 : current > 1) ? ZOOM_STEP_LARGE : ZOOM_STEP_SMALL
  const next = Math.round((current + step * direction) * 100) / 100
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
}
const THIN_DOC_MAX_PAGES = 3
const MEDIUM_DOC_MAX_PAGES = 6
const HEAVY_DOC_MIN_PAGES = 16
const HEAVY_DOC_KEEP_RADIUS = 10

function computeAdaptiveDpr(numPages: number, targetWidth: number): number {
  const nativeDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  if (numPages <= THIN_DOC_MAX_PAGES) {
    return Math.min(Math.max(nativeDpr, 1.5), 2.25)
  }
  if (numPages <= MEDIUM_DOC_MAX_PAGES) {
    return Math.min(Math.max(nativeDpr, 1.5), 1.75)
  }
  if (numPages >= HEAVY_DOC_MIN_PAGES || targetWidth < 520) {
    return Math.min(Math.max(nativeDpr, 1), 1.25)
  }
  return Math.min(Math.max(nativeDpr, 1.25), 1.5)
}

export function PdfCanvasPreview({
  pdfUrl,
  title = 'Pratinjau PDF',
}: PdfCanvasPreviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasBoxRef = useRef<HTMLDivElement | null>(null)
  const slotMapRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const pageAspectRef = useRef<number>(1.414)

  const [urlState, setUrlState] = useState<{
    url: string
    totalPages: number
    currentPage: number
    useIframeFallback: boolean
  }>({
    url: pdfUrl,
    totalPages: 0,
    currentPage: 1,
    useIframeFallback: false,
  })
  const [containerWidth, setContainerWidth] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [pageJumpDraft, setPageJumpDraft] = useState('')

  const isSameUrl = urlState.url === pdfUrl
  const totalPages = isSameUrl ? urlState.totalPages : 0
  const currentPage = isSameUrl ? urlState.currentPage : 1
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

  const scrollToPage = useCallback(
    (targetPage: number) => {
      if (totalPages <= 0) return
      const clamped = Math.max(1, Math.min(totalPages, Math.round(targetPage)))
      setUrlState((prev) =>
        prev.url === pdfUrl ? { ...prev, currentPage: clamped } : prev
      )
      const slot = slotMapRef.current.get(clamped)
      if (slot) {
        slot.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    },
    [pdfUrl, totalPages]
  )

  useEffect(() => {
    const box = canvasBoxRef.current
    const host = hostRef.current
    if (!box || !host || !pdfUrl || useIframeFallback) return

    const controller = new AbortController()
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null
    let lazyObserver: IntersectionObserver | null = null
    let activePageObserver: IntersectionObserver | null = null
    const renderedPages = new Set<number>()
    const queuedPages = new Set<number>()
    const pendingQueue: number[] = []
    let processingQueue = false
    let latestVisiblePage = 1

    slotMapRef.current.clear()

    void (async () => {
      try {
        const res = await fetch(pdfUrl, { signal: controller.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const arrayBuf = await res.arrayBuffer()
        if (controller.signal.aborted) return

        loadingTask = pdfjsLib.getDocument({ data: arrayBuf })
        const pdfDoc = await loadingTask.promise
        if (controller.signal.aborted) return

        const numPages = pdfDoc.numPages
        setUrlState({
          url: pdfUrl,
          totalPages: numPages,
          currentPage: 1,
          useIframeFallback: false,
        })

        const baseTargetWidth = Math.max(240, (containerWidth || host.clientWidth || 680) - 12)
        const adaptiveDpr = computeAdaptiveDpr(numPages, baseTargetWidth)
        const isThickDoc = numPages > MEDIUM_DOC_MAX_PAGES
        const isHeavyDoc = numPages >= HEAVY_DOC_MIN_PAGES

        // Ambil dimensi halaman 1 untuk estimasi tinggi placeholder agar scrollbar stabil
        const firstPage = await pdfDoc.getPage(1)
        if (controller.signal.aborted) return
        const firstViewport = firstPage.getViewport({ scale: 1 })
        pageAspectRef.current = firstViewport.height / Math.max(1, firstViewport.width)
        const defaultFitScale = (baseTargetWidth / firstViewport.width) * zoom
        const defaultCssWidth = Math.round(firstViewport.width * defaultFitScale)
        const defaultCssHeight = Math.round(firstViewport.height * defaultFitScale)

        const renderPageIntoSlot = async (pageNum: number) => {
          if (controller.signal.aborted || renderedPages.has(pageNum)) return
          const slot = slotMapRef.current.get(pageNum)
          if (!slot) return

          const page = pageNum === 1 ? firstPage : await pdfDoc.getPage(pageNum)
          if (controller.signal.aborted) return

          // Tiap halaman dihitung skalanya sendiri agar dokumen campuran Portrait & Landscape/F4/A4 tetap proporsional
          const baseViewport = page.getViewport({ scale: 1 })
          const fitScale = (baseTargetWidth / baseViewport.width) * zoom
          const cssWidth = Math.round(baseViewport.width * fitScale)
          const cssHeight = Math.round(baseViewport.height * fitScale)
          const renderViewport = page.getViewport({ scale: fitScale * adaptiveDpr })

          const canvas = document.createElement('canvas')
          canvas.width = Math.round(renderViewport.width)
          canvas.height = Math.round(renderViewport.height)
          canvas.style.display = 'block'
          canvas.style.width = zoom <= 1 ? '100%' : `${cssWidth}px`
          canvas.style.maxWidth = zoom <= 1 ? `${cssWidth}px` : 'none'
          canvas.style.height = zoom <= 1 ? 'auto' : `${cssHeight}px`
          canvas.style.margin = '0 auto'
          canvas.style.background = '#ffffff'
          canvas.style.boxShadow = '0 2px 6px rgba(0, 0, 0, 0.14)'

          const ctx = canvas.getContext('2d', { alpha: false })
          if (!ctx) return
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'

          await page.render({
            canvas,
            canvasContext: ctx,
            viewport: renderViewport,
          }).promise
          if (controller.signal.aborted) return

          slot.style.minHeight = ''
          slot.replaceChildren(canvas)
          renderedPages.add(pageNum)

          // Untuk dokumen sangat tebal (>= 16 hal), lepas canvas halaman yang sangat jauh agar RAM aman di mobile
          if (isHeavyDoc && renderedPages.size > HEAVY_DOC_KEEP_RADIUS * 2 + 2) {
            for (const renderedNum of Array.from(renderedPages)) {
              if (Math.abs(renderedNum - latestVisiblePage) > HEAVY_DOC_KEEP_RADIUS) {
                const farSlot = slotMapRef.current.get(renderedNum)
                if (farSlot) {
                  const prevHeight = farSlot.getBoundingClientRect().height || defaultCssHeight
                  farSlot.style.minHeight = `${Math.max(180, Math.round(prevHeight))}px`
                  farSlot.innerHTML = `<span class="pdf-page-slot-label">Halaman ${renderedNum}</span>`
                }
                renderedPages.delete(renderedNum)
              }
            }
          }
        }

        const drainQueue = async () => {
          if (processingQueue) return
          processingQueue = true
          try {
            while (pendingQueue.length > 0 && !controller.signal.aborted) {
              const nextPage = pendingQueue.shift()
              if (nextPage === undefined) break
              queuedPages.delete(nextPage)
              await renderPageIntoSlot(nextPage)
            }
          } finally {
            processingQueue = false
          }
        }

        const enqueuePage = (pageNum: number, prioritize = false) => {
          if (controller.signal.aborted || renderedPages.has(pageNum) || queuedPages.has(pageNum)) return
          queuedPages.add(pageNum)
          if (prioritize) {
            pendingQueue.unshift(pageNum)
          } else {
            pendingQueue.push(pageNum)
          }
          void drainQueue()
        }

        // Bangun slot halaman 1..N sekali di DOM
        const frag = document.createDocumentFragment()
        for (let pageNum = 1; pageNum <= numPages; pageNum++) {
          const slot = document.createElement('div')
          slot.className = 'pdf-page-slot'
          slot.dataset.pageNum = String(pageNum)
          slot.style.width = zoom <= 1 ? '100%' : `${defaultCssWidth}px`
          slot.style.maxWidth = zoom <= 1 ? `${defaultCssWidth}px` : 'none'
          slot.style.minHeight = `${Math.max(180, defaultCssHeight)}px`
          slot.style.margin = pageNum < numPages ? '0 auto 10px' : '0 auto'
          slot.innerHTML = `<span class="pdf-page-slot-label">Memuat halaman ${pageNum}…</span>`
          slotMapRef.current.set(pageNum, slot)
          frag.appendChild(slot)
        }
        box.replaceChildren(frag)

        // Observer halaman aktif untuk indikator "Hal X / N" pada dokumen menengah & tebal
        if (numPages > THIN_DOC_MAX_PAGES && typeof IntersectionObserver !== 'undefined') {
          activePageObserver = new IntersectionObserver(
            (entries) => {
              let bestPage = 0
              let bestRatio = 0
              for (const entry of entries) {
                if (!entry.isIntersecting) continue
                const p = Number((entry.target as HTMLElement).dataset.pageNum || 0)
                if (p > 0 && entry.intersectionRatio >= bestRatio) {
                  bestRatio = entry.intersectionRatio
                  bestPage = p
                }
              }
              if (bestPage > 0) {
                latestVisiblePage = bestPage
                setUrlState((prev) =>
                  prev.url === pdfUrl && prev.currentPage !== bestPage
                    ? { ...prev, currentPage: bestPage }
                    : prev
                )
              }
            },
            { threshold: [0.15, 0.4, 0.7] }
          )
          for (const slot of slotMapRef.current.values()) {
            activePageObserver.observe(slot)
          }
        }

        if (!isThickDoc || typeof IntersectionObserver === 'undefined') {
          // Dokumen tipis (1–3 hal) & menengah (4–6 hal): render langsung seluruh halaman
          for (let pageNum = 1; pageNum <= numPages; pageNum++) {
            if (controller.signal.aborted) return
            await renderPageIntoSlot(pageNum)
          }
        } else {
          // Dokumen tebal (> 6 hal): render cepat 2 halaman awal + lazy render via IntersectionObserver
          enqueuePage(1, true)
          if (numPages >= 2) enqueuePage(2)

          lazyObserver = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (!entry.isIntersecting) continue
                const p = Number((entry.target as HTMLElement).dataset.pageNum || 0)
                if (p > 0) {
                  enqueuePage(p)
                }
              }
            },
            { rootMargin: '600px 0px' }
          )
          for (const slot of slotMapRef.current.values()) {
            lazyObserver.observe(slot)
          }
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
        setUrlState((prev) => ({
          url: pdfUrl,
          totalPages: prev.url === pdfUrl ? prev.totalPages : 0,
          currentPage: 1,
          useIframeFallback: true,
        }))
      }
    })()

    return () => {
      controller.abort()
      lazyObserver?.disconnect()
      activePageObserver?.disconnect()
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {})
      }
    }
  }, [pdfUrl, containerWidth, useIframeFallback, zoom])

  if (useIframeFallback) {
    return (
      <iframe
        src={`${pdfUrl}#toolbar=1&navpanes=0&view=FitH`}
        title={title}
        style={{ width: '100%', minHeight: 620, border: 0, display: 'block' }}
      />
    )
  }

  const isThinDoc = totalPages > 0 && totalPages <= THIN_DOC_MAX_PAGES
  const isThickDoc = totalPages > MEDIUM_DOC_MAX_PAGES

  const fitWholePage = () => {
    const host = hostRef.current
    if (!host) return
    const scroller =
      (host.closest('.paper') as HTMLElement | null) ||
      (host.parentElement as HTMLElement | null)
    const toolbarH = (host.querySelector('.pdf-preview-toolbar') as HTMLElement | null)?.offsetHeight || 36
    const availH = Math.max(160, (scroller?.clientHeight || window.innerHeight * 0.7) - toolbarH - 24)
    const baseWidth = Math.max(240, (containerWidth || host.clientWidth || 680) - 12)
    const pageHeightAtFitWidth = baseWidth * pageAspectRef.current
    const target = Math.floor((availH / pageHeightAtFitWidth) * 100) / 100
    setZoom(Math.min(1, Math.max(MIN_ZOOM, target)))
  }

  return (
    <div ref={hostRef} aria-label={title} className="pdf-canvas-host">
      {totalPages > 0 && (
        <div className="pdf-preview-toolbar noprint">
          <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {isThinDoc ? (
              <span className="pdf-preview-meta">{totalPages} halaman</span>
            ) : (
              <span className="pdf-preview-meta">
                Hal {currentPage} / {totalPages}
              </span>
            )}

            {isThickDoc && (
              <div className="row" style={{ gap: 3, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn o pdf-tool-btn"
                  aria-label="Halaman pertama"
                  title="Halaman pertama"
                  disabled={currentPage <= 1}
                  onClick={() => scrollToPage(1)}
                >
                  ⟪
                </button>
                <button
                  type="button"
                  className="btn o pdf-tool-btn"
                  aria-label="Halaman sebelumnya"
                  title="Halaman sebelumnya"
                  disabled={currentPage <= 1}
                  onClick={() => scrollToPage(currentPage - 1)}
                >
                  ‹
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const parsed = Number.parseInt(pageJumpDraft, 10)
                    if (Number.isFinite(parsed)) {
                      scrollToPage(parsed)
                    }
                    setPageJumpDraft('')
                  }}
                  style={{ display: 'inline-flex', alignItems: 'center' }}
                >
                  <input
                    type="number"
                    min={1}
                    max={totalPages}
                    className="pdf-nav-input"
                    aria-label="Lompat ke nomor halaman"
                    placeholder={String(currentPage)}
                    value={pageJumpDraft}
                    onChange={(e) => setPageJumpDraft(e.target.value)}
                  />
                </form>
                <button
                  type="button"
                  className="btn o pdf-tool-btn"
                  aria-label="Halaman berikutnya"
                  title="Halaman berikutnya"
                  disabled={currentPage >= totalPages}
                  onClick={() => scrollToPage(currentPage + 1)}
                >
                  ›
                </button>
                <button
                  type="button"
                  className="btn o pdf-tool-btn"
                  aria-label="Halaman terakhir"
                  title="Halaman terakhir"
                  disabled={currentPage >= totalPages}
                  onClick={() => scrollToPage(totalPages)}
                >
                  ⟫
                </button>
              </div>
            )}
          </div>

          <div className="row" style={{ gap: 4, alignItems: 'center' }}>
            <button
              type="button"
              className="btn o pdf-tool-btn"
              aria-label="Tampilkan satu halaman penuh"
              title="Pas satu halaman penuh"
              onClick={fitWholePage}
            >
              Pas Hal
            </button>
            <button
              type="button"
              className="btn o pdf-tool-btn"
              aria-label="Perkecil pratinjau"
              title="Perkecil"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((z) => stepZoom(z, -1))}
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
              title="Perbesar"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((z) => stepZoom(z, 1))}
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
