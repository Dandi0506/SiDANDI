import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import App from './App'
import { installAuthFetch } from './authFetch'

try {
  const savedTheme = localStorage.getItem('sidandi_theme')
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme
  }
} catch {
  // Abaikan jika localStorage tidak tersedia
}

installAuthFetch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
