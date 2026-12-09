import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import PizZip from 'pizzip'
import {
  applyDocxFontCompatibility,
  enrichFontTableXml,
  relaxExactRowHeightsForDynamicRows,
} from '../src/docxFontFallback.ts'
import { appendMetricWebFontFallbacks } from '../src/features/dokumen/docxPreviewPrep.ts'
import {
  getStoredPreviewMode,
  setStoredPreviewMode,
} from '../src/components/previewModeHook.ts'

describe('OOXML Font Fallback & Anti-Clipping Helpers', () => {
  it('1. enrichFontTableXml menyisipkan <w:altName> di posisi pertama <w:font>, menjaga <w:embedRegular>, dan menambah font yang belum terdaftar', () => {
    const fontTable =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:font w:name="Aptos"><w:charset w:val="00"/><w:pitch w:val="variable"/><w:embedRegular w:id="rId1"/></w:font>' +
      '<w:font w:name="Calibri"/>' +
      '</w:fonts>'

    const result = enrichFontTableXml(fontTable, new Set(['Aptos', 'Calibri', 'Bookman Old Style']))

    assert.match(
      result,
      /<w:font w:name="Aptos"><w:altName w:val="Calibri"\/>[\s\S]*<w:family w:val="swiss"\/><w:pitch w:val="variable"\/><w:embedRegular w:id="rId1"\/><\/w:font>/
    )
    assert.match(
      result,
      /<w:font w:name="Calibri"><w:altName w:val="Arial"\/><w:family w:val="swiss"\/><\/w:font>/
    )
    assert.match(
      result,
      /<w:font w:name="Bookman Old Style"><w:altName w:val="Times New Roman"\/><w:charset w:val="00"\/><w:family w:val="roman"\/><w:pitch w:val="variable"\/><\/w:font>/
    )
  })

  it('2. relaxExactRowHeightsForDynamicRows hanya mengubah w:hRule="exact" pada baris yang berisi placeholder', () => {
    const docXml =
      '<w:tbl>' +
      '<w:tr><w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>Spacer Statis</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:trPr><w:trHeight w:val="360" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>{nama_lengkap}</w:t></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl>'

    const out = relaxExactRowHeightsForDynamicRows(docXml)
    assert.match(out, /<w:trHeight w:val="240" w:hRule="exact"\/>[\s\S]*Spacer Statis/)
    assert.match(out, /<w:trHeight w:val="360" w:hRule="atLeast"\/>[\s\S]*\{nama_lengkap\}/)
  })

  it('3. applyDocxFontCompatibility dengan safeFonts=true menstandarkan font ke keluarga universal tanpa merusak arsip DOCX', () => {
    const zip = new PizZip()
    zip.file(
      'word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Bookman Old Style"/></w:rPr><w:t>Halo</w:t></w:r></w:p></w:body></w:document>'
    )
    zip.file(
      'word/styles.xml',
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph"><w:rPr><w:rFonts w:ascii="Poppins" w:hAnsi="Poppins"/></w:rPr></w:style></w:styles>'
    )
    zip.file(
      'word/theme/theme1.xml',
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Century Gothic"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'
    )
    zip.file(
      'word/fontTable.xml',
      '<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:font w:name="Times New Roman"><w:charset w:val="00"/></w:font></w:fonts>'
    )

    const modified = applyDocxFontCompatibility(zip, { safeFonts: true })
    assert.equal(modified, true)

    const docOut = zip.file('word/document.xml')?.asText() ?? ''
    const stylesOut = zip.file('word/styles.xml')?.asText() ?? ''
    const themeOut = zip.file('word/theme/theme1.xml')?.asText() ?? ''
    const fontTableOut = zip.file('word/fontTable.xml')?.asText() ?? ''

    assert.match(docOut, /w:ascii="Arial"/)
    assert.match(docOut, /w:hAnsi="Times New Roman"/)
    assert.match(stylesOut, /w:ascii="Arial"/)
    assert.match(themeOut, /<a:majorFont><a:latin typeface="Arial"\/>/)
    assert.match(themeOut, /<a:minorFont><a:latin typeface="Arial"\/>/)
    assert.match(fontTableOut, /<w:font w:name="Arial">/)
  })

  it('4. appendMetricWebFontFallbacks menambahkan padanan Google Web Font lintas perangkat secara idempoten', () => {
    const calibriChain = appendMetricWebFontFallbacks('Calibri')
    assert.match(calibriChain, /'Carlito'/)
    assert.equal(appendMetricWebFontFallbacks(calibriChain), calibriChain)

    assert.match(appendMetricWebFontFallbacks('"Cambria", serif'), /'Caladea'/)
    assert.match(appendMetricWebFontFallbacks('Times New Roman'), /'Tinos'/)
    assert.match(appendMetricWebFontFallbacks('Arial'), /'Arimo'/)
    assert.match(appendMetricWebFontFallbacks('Courier New'), /'Cousine'/)
  })

  it('5. previewModeHook default ke pdf (seragam lintas perangkat) dan mendukung perpindahan pdf <-> instant', () => {
    const origStorage = globalThis.localStorage
    const mem = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
        setItem: (k: string, v: string) => mem.set(k, String(v)),
        removeItem: (k: string) => mem.delete(k),
      },
    })
    try {
      assert.equal(getStoredPreviewMode(), 'pdf')
      setStoredPreviewMode('instant')
      assert.equal(getStoredPreviewMode(), 'instant')
      setStoredPreviewMode('pdf')
      assert.equal(getStoredPreviewMode(), 'pdf')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: origStorage,
      })
    }
  })
})
