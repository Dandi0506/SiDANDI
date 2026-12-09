import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import App from './App'
import { installAuthFetch } from './authFetch'
import { ToastProvider } from './components/ToastProvider'
import { PageErrorBoundary } from './components/PageErrorBoundary'

try {
  const savedTheme = localStorage.getItem('sidandi_theme')
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme
  }
} catch {
  // Abaikan jika localStorage tidak tersedia
}

installAuthFetch()

// Auto-recovery satu kali jika chunk lazy-load kadaluarsa tepat setelah redeploy server
window.addEventListener('vite:preloadError', (event) => {
  const guardKey = 'sidandi_chunk_reload_once'
  try {
    if (sessionStorage.getItem(guardKey) === '1') return
    sessionStorage.setItem(guardKey, '1')
    event.preventDefault()
    window.location.reload()
  } catch {
    // Abaikan jika sessionStorage tidak tersedia
  }
})
try {
  sessionStorage.removeItem('sidandi_chunk_reload_once')
} catch {
  // Abaikan
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PageErrorBoundary pageKey="__root__">
      <ToastProvider>
        <App />
      </ToastProvider>
    </PageErrorBoundary>
  </StrictMode>,
)
