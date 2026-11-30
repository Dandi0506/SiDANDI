import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Base path bisa diatur lewat VITE_BASE (default '/').
// Aplikasi ini butuh backend Node (preview-server.mjs), jadi tidak cocok untuk hosting statis.
export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE || '/',
})
