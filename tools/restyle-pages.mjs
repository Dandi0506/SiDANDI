// Meratakan gaya "kartu" pada halaman: aman dijalankan ulang (idempoten).
// Pemakaian (dari folder proyek):  node tools/restyle-pages.mjs
//  1. Menghapus blok <style> tertanam di DokumenPage & AiAssistantPage (CSS-nya sudah ada di src/style.css).
//  2. Panel terpilih bergaya kotak aksen -> blok dengan garis aksen di kiri.
//  3. Kotak berbingkai netral -> baris dengan garis bawah.
//  4. Radius sudut 7-12 -> 6, pil 999 -> 4.
import fs from 'node:fs'
import path from 'node:path'

const dir = path.join(process.cwd(), 'src', 'pages')
const RADIUS = /borderRadius: (?:7|8|9|10|12)\b/g
const stats = { styleBlok: 0, aksen: 0, kotak: 0, radius: 0, pil: 0, fileDiubah: 0 }

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
  const full = path.join(dir, file)
  const original = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n')
  let s = original

  if (/DokumenPage|AiAssistantPage/.test(file)) {
    s = s.replace(/\n[ \t]*<style>\{`((?:(?!`\}<\/style>)[\s\S])*)`\}<\/style>[ \t]*\n/, (all, css) => {
      if (/\.dok-three-grid|\.ai-studio-wrap/.test(css)) {
        stats.styleBlok += 1
        return '\n'
      }
      return all
    })
  }

  s = s.replace(/style=\{\{([\s\S]*?)\}\}/g, (all, body) => {
    const hasRadius = /borderRadius: (?:7|8|9|10|12)\b/.test(body)
    let next = body
    if (hasRadius && body.includes("border: '1px solid var(--ac)'") && body.includes("background: 'var(--acs)'")) {
      next = next
        .replace(RADIUS, 'borderRadius: 0')
        .replace("border: '1px solid var(--ac)'", "border: 'none', borderLeft: '3px solid var(--ac)'")
      stats.aksen += 1
    } else if (
      hasRadius &&
      body.includes("border: '1px solid var(--bd)'") &&
      /background: '(?:var\(--sf\)|var\(--bg\)|var\(--card\))'/.test(body)
    ) {
      next = next
        .replace(RADIUS, 'borderRadius: 0')
        .replace("border: '1px solid var(--bd)'", "border: 'none', borderBottom: '1px solid var(--bd)'")
        .replace(/background: '(?:var\(--sf\)|var\(--bg\)|var\(--card\))'/, "background: 'transparent'")
      stats.kotak += 1
    }
    return next === body ? all : `style={{${next}}}`
  })

  s = s.replace(RADIUS, () => (stats.radius++, 'borderRadius: 6'))
  s = s.replace(/borderRadius: 999\b/g, () => (stats.pil++, 'borderRadius: 4'))

  if (s !== original) {
    fs.writeFileSync(full, s, 'utf8')
    stats.fileDiubah += 1
  }
}
console.log('Selesai:', stats)
