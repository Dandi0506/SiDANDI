import { copyFileSync, createReadStream, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { cleanWebDistOutput } from './scripts/cleanWebDist.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const TESSERACT_WORKER_FILE = 'worker.min.js'
const TESSERACT_CORE_FILES = [
  'tesseract-core-relaxedsimd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm',
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-lstm.wasm',
] as const

const TESSERACT_LANG_FILES = {
  'ind.traineddata.gz': 'node_modules/@tesseract.js-data/ind/4.0.0_best_int/ind.traineddata.gz',
  'eng.traineddata.gz': 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
} as const

/**
 * Self-hosts Tesseract.js worker, WASM core, and ind/eng language traineddata under
 * `/tesseract/` so PDF OCR runs strictly under same-origin CSP (`OOD-ADMIN-CSP` &
 * `OOD-ADMIN-TESSERACT-LANG = Option A`) without hitting blocked external CDNs.
 */
function tesseractAssetsPlugin(): Plugin {
  const workerSrcDir = path.resolve(__dirname, 'node_modules/tesseract.js/dist')
  const coreSrcDir = path.resolve(__dirname, 'node_modules/tesseract.js-core')
  const coreSet = new Set<string>(TESSERACT_CORE_FILES)

  return {
    name: 'sidandi-tesseract-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url || '').split('?')[0] ?? ''
        if (!rawUrl.startsWith('/tesseract/')) {
          next()
          return
        }
        const fileName = rawUrl.slice('/tesseract/'.length)
        let filePath: string
        let contentType = 'text/javascript; charset=utf-8'
        if (fileName === TESSERACT_WORKER_FILE) {
          filePath = path.join(workerSrcDir, fileName)
        } else if (coreSet.has(fileName)) {
          filePath = path.join(coreSrcDir, fileName)
          if (fileName.endsWith('.wasm')) contentType = 'application/wasm'
        } else if (fileName.startsWith('lang/')) {
          const langFile = fileName.slice('lang/'.length) as keyof typeof TESSERACT_LANG_FILES
          const relLangPath = TESSERACT_LANG_FILES[langFile]
          if (!relLangPath) {
            res.statusCode = 404
            res.end('Not found')
            return
          }
          filePath = path.resolve(__dirname, relLangPath)
          // PENTING: jangan set Content-Encoding: gzip; tesseract.js men-decompress .traineddata.gz secara internal
          contentType = 'application/octet-stream'
        } else {
          res.statusCode = 404
          res.end('Not found')
          return
        }
        if (!existsSync(filePath)) {
          res.statusCode = 404
          res.end('Asset missing')
          return
        }
        res.setHeader('Content-Type', contentType)
        res.setHeader('Cache-Control', 'public, max-age=3600')
        createReadStream(filePath).pipe(res)
      })
    },
    closeBundle() {
      const targetDir = path.resolve(__dirname, 'dist/tesseract')
      const langTargetDir = path.join(targetDir, 'lang')
      mkdirSync(langTargetDir, { recursive: true })
      const workerSrc = path.join(workerSrcDir, TESSERACT_WORKER_FILE)
      if (!existsSync(workerSrc)) {
        throw new Error(`Tesseract worker asset missing: ${workerSrc}`)
      }
      copyFileSync(workerSrc, path.join(targetDir, TESSERACT_WORKER_FILE))
      for (const fileName of TESSERACT_CORE_FILES) {
        const src = path.join(coreSrcDir, fileName)
        if (existsSync(src)) {
          copyFileSync(src, path.join(targetDir, fileName))
        }
      }
      for (const [langFile, relLangPath] of Object.entries(TESSERACT_LANG_FILES)) {
        const src = path.resolve(__dirname, relLangPath)
        if (!existsSync(src)) {
          throw new Error(`Tesseract language asset missing: ${src}`)
        }
        copyFileSync(src, path.join(langTargetDir, langFile))
      }
    },
  }
}

/**
 * Cleans only known Web Admin generated outputs in `dist/` before each
 * production build so packaged SiDANDI Field artifacts in `dist/field/`
 * are preserved byte-for-byte regardless of build order (DEC-P3-01 Option 1).
 */
function preserveFieldDistCleanupPlugin(): Plugin {
  return {
    name: 'sidandi-preserve-field-dist-cleanup',
    apply: 'build',
    buildStart() {
      cleanWebDistOutput(path.resolve(__dirname, 'dist'), path.resolve(__dirname, 'public'))
    },
  }
}

// Aplikasi ini butuh backend Node (preview-server.mjs), jadi tidak cocok untuk hosting statis.
export default defineConfig({
  plugins: [react(), preserveFieldDistCleanupPlugin(), tesseractAssetsPlugin()],
  base: '/',
  build: {
    emptyOutDir: false,
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/templates': 'http://127.0.0.1:3001',
    },
  },
  preview: {
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/templates': 'http://127.0.0.1:3001',
    },
  },
})
