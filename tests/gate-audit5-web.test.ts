import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { clearFormDraftsStorage } from '../src/features/shell/draftStorageCleanup.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function createMemoryStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    get length() {
      return map.size
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null
    },
    getItem(k: string) {
      return map.get(k) ?? null
    },
    removeItem(k: string) {
      map.delete(k)
    },
    keys() {
      return Array.from(map.keys())
    },
  }
}

describe('Gate AUDIT-5 — Web Admin Shared-PC Hygiene, Mobile Touch Targets & CSP', () => {
  it('[HIGH-FE-01] clearFormDraftsStorage menyapu PII CV, transkrip AI, & rekening bank sambil menjaga tema', () => {
    const store = createMemoryStorage({
      sidandi_theme: 'dark',
      sidandi_cv_values_v1: '{"nama":"Budi"}',
      'sidandi_cv_local_results_v1:nkp:admin': '[{"nama":"Budi"}]',
      'sidandi_ai_threads_v1:nkp:admin:admin': '[{"text":"rahasia"}]',
      sidandi_invoice_bank_profile_v1: '{"rekening":"1234567890"}',
      sidandi_ai_selected_model_v1: 'gemini-2.5-flash',
      sidandi_archive_ack_admin: '["doc-1"]',
    })

    clearFormDraftsStorage(store)

    assert.equal(store.getItem('sidandi_theme'), 'dark')
    assert.equal(store.getItem('sidandi_cv_values_v1'), null)
    assert.equal(store.getItem('sidandi_cv_local_results_v1:nkp:admin'), null)
    assert.equal(store.getItem('sidandi_ai_threads_v1:nkp:admin:admin'), null)
    assert.equal(store.getItem('sidandi_invoice_bank_profile_v1'), null)
    assert.equal(store.getItem('sidandi_ai_selected_model_v1'), null)
    assert.equal(store.getItem('sidandi_archive_ack_admin'), null)
  })

  it('[HIGH-FE-02 & MED-FE-03..04] target sentuh mobile >=44px, dead files terhapus, LRU visitedPages & blob revoke aktif', () => {
    const css = readFileSync(path.join(ROOT, 'src/style.css'), 'utf8')
    assert.match(css, /@media \(max-width:820px\)[\s\S]*min-height:44px/)
    assert.match(css, /@media \(max-width:820px\)[\s\S]*width:44px/)

    assert.equal(existsSync(path.join(ROOT, 'src/components/StoreGate.tsx')), false)
    assert.equal(existsSync(path.join(ROOT, 'src/store.ts')), false)

    const appSrc = readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8')
    assert.match(appSrc, /MAX_VISITED_PAGES\s*=\s*6/)

    const arsipSrc = readFileSync(path.join(ROOT, 'src/pages/ArsipPage.tsx'), 'utf8')
    assert.match(arsipSrc, /URL\.revokeObjectURL\(nextUrl\)/)
  })

  it('[HIGH-FE-05] index.html mematuhi Strict CSP (tanpa inline script atau inline event handler)', () => {
    const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i)
    assert.doesNotMatch(html, /\son(?:click|load|error|change)=/i)
  })
})
