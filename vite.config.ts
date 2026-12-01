import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Aplikasi ini butuh backend Node (preview-server.mjs), jadi tidak cocok untuk hosting statis.
export default defineConfig({
  plugins: [react()],
  base: '/',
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
