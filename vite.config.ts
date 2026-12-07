import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { cleanWebDistOutput } from './scripts/cleanWebDist.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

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
  plugins: [react(), preserveFieldDistCleanupPlugin()],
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
