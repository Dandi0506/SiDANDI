import PizZip from 'pizzip'

export interface SkkTenagaAhliItem {
  nama: string
  jabatan: string
  periode: string
  namaProyek: string
  namaPerusahaan?: string
  lokasiProyek?: string
  penggunaJasa?: string
  sumberFile: string
}

export interface BatchSkkFolderResult {
  items: SkkTenagaAhliItem[]
  errors: Array<{ fileName: string; message: string }>
}

const KNOWN_FIELD_LABEL_RE =
  /^(?:nama|nip|jabatan(?:\s+(?:dalam\s+proyek|penugasan))?(?:\s*\/\s*posisi)?|posisii?(?:\s*\/\s*jabatan|\s+penugasan)?|perusahaan|nama\s*perusahaan|konsultan|nama\s*konsultan|alamat(?:\s+kantor)?|pekerjaan|paket\s*pekerjaan|nama\s*(?:paket(?:\s*pekerjaan)?|pekerjaan|proyek|kegiatan)|judul\s*(?:pekerjaan|proyek|kegiatan)|lokasi(?:\s*(?:proyek|pekerjaan|kegiatan))?|pengguna\s*jasa|pemberi\s*tugas|instansi|nama\s*instansi|no\.?\s*(?:&|dan)?\s*tgl\.?\s*kontrak|nomor\s*kontrak|tanggal\s*kontrak|nilai\s*kontrak|waktu\s*(?:pelaksanaan|penyelesaian|penugasan)|masa\s*(?:kerja|pelaksanaan)|terhitung\s+dari\s+tanggal|periode|tahun(?:\s*(?:anggaran|pelaksanaan|proyek))?)$/i

const MONTH_NAME_PATTERN =
  '(?:januari|februari|pebruari|maret|april|mei|may|juni|june|juli|july|agustus|august|september|oktober|october|november|nopember|desember|december|jan|feb|peb|mar|apr|jun|jul|agu|ags|aug|sep|sept|okt|oct|nov|nop|des|dec)'

const DATE_TOKEN =
  `(?:\\d{1,2}\\s+${MONTH_NAME_PATTERN}\\.?\\s+\\d{4}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|${MONTH_NAME_PATTERN}\\.?\\s+\\d{4}|(?:19|20)\\d{2})`

const START_DATE_TOKEN =
  `(?:\\d{1,2}\\s+${MONTH_NAME_PATTERN}\\.?\\s+\\d{4}|\\d{1,2}\\s+${MONTH_NAME_PATTERN}\\.?|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|${MONTH_NAME_PATTERN}\\.?\\s+\\d{4}|(?:19|20)\\d{2})`

const DATE_RANGE_SEP =
  '(?:\\bs\\s*\\/\\s*d\\.?|\\bs\\.\\s*d\\.?|\\bsd\\b\\.?|\\bsampai\\s+dengan\\b|\\bsampai\\b|\\bhingga\\b|[–—]|\\s+-\\s+)'

const DATE_RANGE_RE = new RegExp(
  `(?:terhitung\\s+(?:sejak|mulai)\\s+|sejak\\s+|mulai\\s+)?(?:tanggal\\s+|tgl\\.?\\s+)?(${START_DATE_TOKEN})\\s*${DATE_RANGE_SEP}\\s*(?:tanggal\\s+|tgl\\.?\\s+)?(${DATE_TOKEN})`,
  'i'
)

function stripUnrenderedPlaceholder(value: string): string {
  const clean = normalizeSpace(value)
  if (!clean || /^\{[a-zA-Z0-9_\s-]+\}$/.test(clean)) return ''
  return clean
}

function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function stripPipeArtifacts(value: string): string {
  const withoutPipes = value.includes('|') ? value.split('|')[0]! : value
  return normalizeSpace(withoutPipes.replace(/^[\s|:;,-]+|[\s|:;,-]+$/g, ''))
}

function isColonOnly(value: string): boolean {
  return /^[:|]+$/.test(normalizeSpace(value))
}

function getDirectChildrenByTag(parent: Element, tagName: string): Element[] {
  const out: Element[] = []
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i]
    if (child && child.nodeType === 1 && (child as Element).nodeName === tagName) {
      out.push(child as Element)
    }
  }
  return out
}

function getParagraphText(p: Element): string {
  const tNodes = Array.from(p.getElementsByTagName('w:t'))
  return normalizeSpace(tNodes.map((t) => t.textContent ?? '').join(''))
}

function extractStructuredLinesFromDocx(arrayBuffer: ArrayBuffer): string[] {
  const zip = new PizZip(arrayBuffer)
  const docXml = zip.file('word/document.xml')
  if (!docXml) {
    throw new Error('word/document.xml tidak ditemukan di dalam file .docx')
  }

  const xmlDoc = new DOMParser().parseFromString(docXml.asText(), 'application/xml')
  const body = xmlDoc.getElementsByTagName('w:body')[0] ?? xmlDoc.documentElement

  const rawLines: string[] = []

  for (let i = 0; i < body.childNodes.length; i++) {
    const node = body.childNodes[i]
    if (!node || node.nodeType !== 1) continue
    const el = node as Element

    if (el.nodeName === 'w:p') {
      const txt = getParagraphText(el)
      if (txt) rawLines.push(txt)
    } else if (el.nodeName === 'w:tbl') {
      const rows = Array.from(el.getElementsByTagName('w:tr'))
      for (const tr of rows) {
        const cells = getDirectChildrenByTag(tr, 'w:tc')
        const cellTexts = cells
          .map((tc) => {
            const pList = Array.from(tc.getElementsByTagName('w:p'))
            return normalizeSpace(pList.map((p) => getParagraphText(p)).filter(Boolean).join(' '))
          })
          .filter(Boolean)

        if (cellTexts.length === 0) continue

        if (cellTexts.length >= 3 && isColonOnly(cellTexts[1]!)) {
          rawLines.push(`${cellTexts[0]!} : ${cellTexts.slice(2).join(' ')}`)
        } else if (cellTexts.length === 2) {
          if (isColonOnly(cellTexts[1]!)) {
            // Baris tabel dengan sel nilai kosong (misal "Nama | : | "): jangan gabungkan dengan paragraf berikutnya
            rawLines.push(`${cellTexts[0]!} :`)
          } else {
            rawLines.push(`${cellTexts[0]!} : ${cellTexts[1]!}`)
          }
        } else {
          rawLines.push(cellTexts[0]!)
        }
      }
    }
  }

  const mergedLines: string[] = []
  let i = 0
  while (i < rawLines.length) {
    const current = rawLines[i]!

    if (KNOWN_FIELD_LABEL_RE.test(current) && !current.includes(':')) {
      let j = i + 1
      if (rawLines[j] && isColonOnly(rawLines[j]!)) {
        j += 1
      }
      const nextVal = rawLines[j]
      if (nextVal && !KNOWN_FIELD_LABEL_RE.test(nextVal) && !isColonOnly(nextVal)) {
        mergedLines.push(`${current} : ${nextVal}`)
        i = j + 1
        continue
      }
    }

    if (isColonOnly(current)) {
      i += 1
      continue
    }

    mergedLines.push(current)
    i += 1
  }

  return mergedLines
}

function parseFieldValue(line: string, labelPattern: string): string {
  const match = line.match(new RegExp(`^${labelPattern}\\s*[:|]\\s*(.+)$`, 'i'))
  return match?.[1] ? stripPipeArtifacts(match[1]) : ''
}

function extractInlineSignerJabatan(line: string): string {
  const match = line.match(
    /yang\s+bertanda\s*tangan\s+(?:di\s*bawah|dibawah)\s+ini\s*[,:]?\s*(.+?)(?:,\s*(?:selaku|sebagai|dalam\s+hal\s+ini|menerangk?an)\b|\s+menerangk?an\b|$)/i
  )
  if (!match?.[1]) return ''
  const cleaned = stripPipeArtifacts(match[1]).replace(/[,;]+$/, '').trim()
  if (/^(?:nama|nip|jabatan|alamat|\d+\.?)$/i.test(cleaned)) return ''
  return cleaned
}

function isNoiseLine(line: string): boolean {
  // Hanya anggap baris alamat bila diawali label Alamat/Jl./Jalan atau mengandung Telp/Fax/Email/RT/RW
  if (/^(?:alamat(?:\s+kantor)?\s*[:|]|jl\.?\s+|jln\.?\s+|komplek\s+perkantoran\b)/i.test(line)) {
    return true
  }
  return (
    /\b(?:telp\.?|telepon|fax\.?|faksimile|email|e-mail|website|www\.|http|npwp|kode\s*pos)\b/i.test(
      line
    ) ||
    /\b(?:rt\.?\s*\d|rw\.?\s*\d)\b/i.test(line) ||
    /\b(?:pemerintah\s+(?:kota|kabupaten|provinsi)|kementerian\s+pekerjaan\s+umum|yang\s+bersangkutan\s+telah\s+menunjuk[a-z]*|memenuhi\s+semua\s+kewajibannya)\b/i.test(
      line
    )
  )
}

function isBoilerplateProjectPhrase(value: string): boolean {
  return (
    /^(?:tersebut\s+di\s+atas|dengan\s+baik\b|selama\s+\d+\b|memenuhi\s+semua\s+kewajibannya|apbd|apbn|dana\s+apbd|dana\s+apbn|umum(?:\s*,|\s+dan|\s+kota|\s+kab)|kab\.?|kabupaten|kota|jasa\s+konsultan(?:si)?$)/i.test(
      value
    ) ||
    /\b(?:yang\s+bersangkutan\s+telah\s+menunjuk[a-z]*|dedikasi\s+dan\s+kerjasama|memenuhi\s+semua\s+kewajibannya|terhitung\s+mulai\s+tanggal|terhitung\s+dari\s+tanggal)\b/i.test(
      value
    ) ||
    /\bpada\s+pekerjaan\s*$/i.test(value)
  )
}

function cleanProjectCandidate(raw: string): string {
  let s = stripPipeArtifacts(raw)

  // Jika baris menggabungkan "Kegiatan ... Pekerjaan : <judul spesifik>", ambil judul spesifik setelah "Pekerjaan :"
  const nestedPekerjaan = s.match(/\bpekerjaan\s*:\s*(.+)$/i)
  if (nestedPekerjaan?.[1] && nestedPekerjaan[1].trim().length >= 10) {
    s = nestedPekerjaan[1].trim()
  }

  s = s
    .replace(
      /\b(?:tersebut\s+di\s+atas|yang\s+bersangkutan|dengan\s+baik\s+dan\s+memenuhi|memenuhi\s+semua\s+kewajibannya|sumber\s+dana|bersumber\s+dana|melalui\s+apbd|melalui\s+apbn|dari\s+apbd|dari\s+apbn)\b[\s\S]*$/i,
      ''
    )
    .replace(
      /,\s*(?:dengan\s+hasil\s+yang\s+baik\b|dengan\s+waktu\s+pekerjaan\b|sesuai\b|berdasarkan\b|nomor\b|no\.?\b|tanggal\b|tgl\.?\b|nilai\b|sumber\s+dana\b|tahun\s+anggaran\b|apbd\b|apbn\b|di\s+lingkungan\b|pada\s+dinas\b|dengan\s+nomor\b|masa\s+kontrak\b|terhitung\b|sejak\b|selama\s+\d+\b)[\s\S]*$/i,
      ''
    )
    .replace(
      /\s+(?:dengan\s+nomor\s+surat\s+perjanjian|dengan\s+nomor\s+kontrak|masa\s+kontrak|tahun\s+anggaran|terhitung\s+sejak|sejak\s+tanggal|selama\s+\d+\s*\()[\s\S]*$/i,
      ''
    )
    .replace(/\s*\.\s*$/, '')
    .replace(/^[,;:\-\s]+|[,;:\-\s]+$/g, '')
    .trim()

  if (s.length < 10 || isBoilerplateProjectPhrase(s)) {
    return ''
  }

  return s
}

function extractProjectsFromLine(line: string): string[] {
  const results: string[] = []

  const labeled = parseFieldValue(
    line,
    '(?:nama\\s*paket\\s*pekerjaan|nama\\s*paket|paket\\s*pekerjaan|pekerjaan|nama\\s*(?:pekerjaan|proyek|kegiatan)|judul\\s*(?:pekerjaan|proyek|kegiatan))'
  )
  if (labeled) {
    const cleaned = cleanProjectCandidate(labeled)
    if (cleaned) results.push(cleaned)
  }

  if (isNoiseLine(line)) return results

  const matches = Array.from(
    line.matchAll(
      /(?:dalam\s+|pada\s+|untuk\s+|melaksanakan\s+|menyelesaikan\s+dengan\s+baik\s+|perihal\s+kegiatan\s+jasa\s+konsultansi\s+)?(?:paket\s+pekerjaan|pekerjaan\s+jasa\s+konsultansi|pekerjaan|proyek|kegiatan)\s+(?!umum\s+dan\b)(?!tersebut\b)((?:[^.;|]|\.(?!\s|$))+?)(?:,\s*dengan\s+hasil\s+yang\s+baik\b|,\s*sesuai\b|,\s*berdasarkan\b|,\s*dengan\s+nomor\b|,\s*nomor\b|,\s*no\.?\b|,\s*bahwa\b|,\s*sejak\b|,\s*sumber\s+dana\b|\s+sesuai\s+dengan\s+kontrak\b|\s*\|\s*|\.\s*$|$)/gi
    )
  )

  for (const m of matches) {
    if (!m[1]) continue
    const cleaned = cleanProjectCandidate(m[1])
    if (cleaned && !results.some((r) => r.toLowerCase() === cleaned.toLowerCase())) {
      results.push(cleaned)
    }
  }

  return results
}

function isBareYearPeriode(value: string): boolean {
  return /^\d{4}$/.test(normalizeSpace(value))
}

function extractExplicitRangeFromText(text: string): string {
  const cleanText = stripPipeArtifacts(text)
  const rangeMatch = cleanText.match(DATE_RANGE_RE)
  if (rangeMatch?.[1] && rangeMatch?.[2]) {
    return `${normalizeSpace(rangeMatch[1])} s/d ${normalizeSpace(rangeMatch[2])}`
  }
  return ''
}

function extractPeriodeFromText(text: string): string {
  const explicitRange = extractExplicitRangeFromText(text)
  if (explicitRange) return explicitRange

  const cleanText = stripPipeArtifacts(text)
  if (/\b(?:nomor|no\.?|nip|telp|fax|kode\s*pos)\b/i.test(cleanText)) {
    return ''
  }

  const labeledYear = cleanText.match(
    /(?:waktu\s*pelaksanaan|periode|tahun\s*(?:pelaksanaan|proyek)|t\.?a\.?)\s*[:.]?\s*((?:19|20)\d{2}(?:\s*(?:s\/d|-|–)\s*(?:19|20)\d{2})?)/i
  )
  if (labeledYear?.[1]) {
    return normalizeSpace(labeledYear[1])
  }

  return ''
}

function extractSignerPlaceFromLine(line: string): string {
  const clean = stripPipeArtifacts(line)
  const match = clean.match(
    /^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s.-]{1,40}?)\s*,\s*\d{1,2}\s+(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|[a-z]+)\s+\d{4}\s*$/i
  )
  return match?.[1] ? normalizeSpace(match[1]) : ''
}

export function extractWilayahFromText(text: string): string {
  if (!text) return ''

  const cleaned = text
    .replace(/\.(?:docx?|pdf)$/i, '')
    .replace(/#\d+$/, '')
    // Abaikan frasa generik "Kabupaten/Kota dan Desa" agar tidak menghasilkan lokasi palsu "Kota dan"
    .replace(/\b(?:kab\.?|kabupaten)\s*\/\s*kota(?:\s+dan\s+desa)?\b/gi, ' ')
  const kabKotaMatches = Array.from(
    cleaned.matchAll(
      /\b((?:Kab\.?|Kabupaten|Kota)\s+[A-Za-zÀ-ÿ]+(?:\s+[A-Za-zÀ-ÿ]+){0,2}?)(?=\s+(?:Paket\b|Tahun\b|TA\.?\b|Wilayah\b|Kec\.?\b|Kecamatan\b|Kel\.?\b|Kelurahan\b|Desa\b|Ruas\b|Segmen\b|Seksi\b|Prov\.?\b|Provinsi\b|Jawa\b|Sumatera\b|Kalimantan\b|Sulawesi\b|Papua\b)|\s*\(|\s*,|\s*\.|\s*$)/gi
    )
  )

  for (const m of kabKotaMatches) {
    let candidate = m[1] ? normalizeSpace(m[1]) : ''
    if (!candidate || /^(?:kab\.?|kabupaten|kota)$/i.test(candidate)) continue
    if (/^(?:kab\.?|kabupaten|kota)\s+(?:dan|atau|serta|desa|kecamatan|lainnya|setempat|tersebut|yang|di|ke|dari)\b/i.test(candidate)) {
      continue
    }
    candidate = candidate
      .replace(/^kab\.?\s+/i, 'Kabupaten ')
      .replace(/^kabupaten\s+/i, 'Kabupaten ')
      .replace(/^kota\s+/i, 'Kota ')
    return candidate
  }

  const provMatch = cleaned.match(
    /\b(?:Prov\.?|Provinsi)\s+([A-Za-zÀ-ÿ]+(?:\s+[A-Za-zÀ-ÿ]+){0,2}?)(?=\s+(?:Paket\b|Tahun\b|TA\.?\b|Selaku\b|Pada\b|Sub\b)|\s*\(|\s*,|\s*\.|\s*$)/i
  )
  if (provMatch?.[1]) {
    return `Provinsi ${normalizeSpace(provMatch[1])}`
  }

  return ''
}

function extractPenggunaJasaFromLine(line: string, inSignerBlock: boolean): string {
  const inlineSigner = extractInlineSignerJabatan(line)
  if (inlineSigner) return inlineSigner

  if (inSignerBlock) {
    const signerJabatan = parseFieldValue(
      line,
      '(?:posisii?\\s*\\/\\s*jabatan|jabatan\\s*\\/\\s*posisi|jabatan|posisi|pengguna\\s*jasa|pemberi\\s*tugas|instansi|unit\\s*kerja)'
    )
    if (signerJabatan) return signerJabatan

    if (
      !/^(?:nama|nip|alamat|yang\s+bertanda\s+tangan|\d+\.?$)/i.test(line) &&
      /\b(?:pejabat\s+pembuat\s+komitmen|ppk|kuasa\s+pengguna\s+anggaran|kpa|kepala\s+dinas|kepala\s+bidang|kepala\s+seksi|direktur|pimpinan|dinas|balai)\b/i.test(
        line
      )
    ) {
      return stripPipeArtifacts(
        line
          .replace(/^(?:posisii?\s*\/\s*jabatan|jabatan\s*\/\s*posisi|jabatan|posisi)\s*[:|]\s*/i, '')
          .replace(/[,;]+$/, '')
      )
    }
  }

  const direct = parseFieldValue(
    line,
    '(?:pengguna\\s*jasa|pemberi\\s*tugas|instansi|nama\\s*instansi|pejabat\\s*pembuat\\s*komitmen|ppk)'
  )
  if (direct) return direct

  const inlineMatch = line.match(
    /(?:pengguna\s*jasa|pemberi\s*tugas|instansi)\s*[:|]\s*([^;\n|]+)/i
  )
  return inlineMatch?.[1] ? stripPipeArtifacts(inlineMatch[1]) : ''
}

function extractTenagaAhliJabatanFromLine(line: string): string {
  const labeled = parseFieldValue(
    line,
    '(?:jabatan\\s+(?:dalam\\s+proyek|penugasan)|jabatan\\s*\\/\\s*posisi|posisii?\\s*\\/\\s*jabatan|posisi\\s+penugasan|posisi|jabatan)'
  )
  if (labeled) return labeled

  const sebagaiMatch = line.match(
    /\bsebagai\s+(?:tenaga\s+ahli\s+)?([A-Za-zÀ-ÿ\s/&()-]{3,80}?)(?=,|\s+pada\b|\s+dalam\b|\s+untuk\b|\s+dengan\b|\s*\|\s*|\.\s*$|$)/i
  )
  return sebagaiMatch?.[1] ? stripPipeArtifacts(sebagaiMatch[1]) : ''
}

export async function extractSkkTenagaAhliList(
  source: Blob | ArrayBuffer | string,
  sumberFile = 'SKK.docx',
  headers?: Record<string, string>
): Promise<SkkTenagaAhliItem[]> {
  let arrayBuffer: ArrayBuffer
  if (typeof source === 'string') {
    const res = await fetch(source, { headers })
    if (!res.ok) {
      throw new Error(`Gagal memuat file (${res.status}): ${sumberFile}`)
    }
    arrayBuffer = await res.arrayBuffer()
  } else if (source instanceof Blob) {
    arrayBuffer = await source.arrayBuffer()
  } else {
    arrayBuffer = source
  }

  const lines = extractStructuredLinesFromDocx(arrayBuffer)

  let inSignerBlock = false
  let inTenagaAhliBlock = false
  let nama = ''
  let jabatan = ''
  let namaPerusahaan = ''
  let lokasiProyek = ''
  let penggunaJasa = ''
  let periode = ''
  let pendingExecutionDateLookahead = 0
  const detectedProjects: Array<{
    namaProyek: string
    periode: string
    jabatan: string
    penggunaJasa: string
  }> = []

  for (const line of lines) {
    if (/yang\s+bertanda\s*tangan\s+(?:di\s*bawah|dibawah)\s+ini/i.test(line)) {
      inSignerBlock = true
      inTenagaAhliBlock = false

      if (!penggunaJasa) {
        const inlineSigner = extractInlineSignerJabatan(line)
        if (inlineSigner) {
          penggunaJasa = inlineSigner
        }
      }

      if (!/menerangk?an(?:\s+dengan\s+(?:sesungguhnya|sebenarnya))?\s+bahwa/i.test(line)) {
        continue
      }
    }

    if (
      /(?:dengan\s+ini\s+)?menerangk?an(?:\s*(?:\/|dan)\s*menyatakan|\s+dengan\s+(?:sesungguhnya|sebenarnya)|\s+sebenarnya)?\s+bahwa/i.test(
        line
      )
    ) {
      inSignerBlock = false
      inTenagaAhliBlock = true
      continue
    }

    if (inSignerBlock && !penggunaJasa) {
      const valSignerJabatan = extractPenggunaJasaFromLine(line, true)
      if (valSignerJabatan) {
        penggunaJasa = valSignerJabatan
        continue
      }
    }

    if (inTenagaAhliBlock) {
      if (
        /benar\s+telah\s+bekerja|adalah\s+benar\s+tenaga\s+ahli|demikian\s+(?:surat|referensi)/i.test(
          line
        )
      ) {
        inTenagaAhliBlock = false
      } else {
        if (!nama) {
          const valNama = parseFieldValue(line, 'nama')
          if (valNama) {
            nama = valNama
            continue
          }
        }
        if (!jabatan) {
          const valJabatan = extractTenagaAhliJabatanFromLine(line)
          if (valJabatan) {
            jabatan = valJabatan
            continue
          }
        }
        if (!namaPerusahaan) {
          const valPerusahaan = parseFieldValue(line, '(?:nama\\s*perusahaan|perusahaan|nama\\s*konsultan|konsultan)')
          if (valPerusahaan) {
            namaPerusahaan = valPerusahaan
            continue
          }
        }
      }
    }

    if (!namaPerusahaan) {
      const topPerusahaan = parseFieldValue(line, '(?:nama\\s*perusahaan|perusahaan|nama\\s*konsultan|konsultan)')
      if (topPerusahaan) {
        namaPerusahaan = topPerusahaan
      }
    }

    if (!lokasiProyek) {
      const explicitLokasi = parseFieldValue(line, 'lokasi(?:\\s*(?:proyek|pekerjaan|kegiatan))?')
      if (explicitLokasi) {
        lokasiProyek = explicitLokasi
      }
    }

    if (!jabatan && /(?:jabatan\s+(?:dalam\s+proyek|penugasan)|posisi\s+penugasan|posisii?\s*\/\s*jabatan)/i.test(line)) {
      const fallbackJabatan = extractTenagaAhliJabatanFromLine(line)
      if (fallbackJabatan) {
        jabatan = fallbackJabatan
      }
    }

    if (/(?:waktu\s*(?:pelaksanaan|penyelesaian|penugasan)|masa\s*(?:kerja|kontrak|pelaksanaan)|terhitung\s+dari\s+tanggal|periode)/i.test(line)) {
      pendingExecutionDateLookahead = 2
    }

    const lineProjects = extractProjectsFromLine(line)
    let linePeriode = extractPeriodeFromText(line)
    if (!linePeriode && pendingExecutionDateLookahead > 0) {
      const lookaheadRange = extractExplicitRangeFromText(line)
      if (lookaheadRange) {
        linePeriode = lookaheadRange
        pendingExecutionDateLookahead = 0
      } else {
        pendingExecutionDateLookahead -= 1
      }
    } else if (linePeriode) {
      pendingExecutionDateLookahead = 0
    }

    const lineJabatan = extractTenagaAhliJabatanFromLine(line)
    const linePengguna = extractPenggunaJasaFromLine(line, inSignerBlock)

    if (lineProjects.length > 0) {
      for (const proj of lineProjects) {
        const resolvedProjPeriode =
          linePeriode && (!isBareYearPeriode(linePeriode) || !periode || isBareYearPeriode(periode))
            ? linePeriode
            : periode
        detectedProjects.push({
          namaProyek: proj,
          periode: resolvedProjPeriode,
          jabatan: lineJabatan || jabatan,
          penggunaJasa: linePengguna || penggunaJasa,
        })
      }
    } else if (linePeriode && detectedProjects.length > 0) {
      const lastProj = detectedProjects[detectedProjects.length - 1]!
      if (!lastProj.periode || (isBareYearPeriode(lastProj.periode) && !isBareYearPeriode(linePeriode))) {
        lastProj.periode = linePeriode
      }
    }

    if (!lokasiProyek) {
      const signerPlace = extractSignerPlaceFromLine(line)
      if (signerPlace) {
        lokasiProyek = signerPlace
      }
    }

    if (!penggunaJasa && linePengguna) {
      penggunaJasa = linePengguna
    }

    if (linePeriode && (!periode || (isBareYearPeriode(periode) && !isBareYearPeriode(linePeriode)))) {
      periode = linePeriode
    }
  }

  if (detectedProjects.length === 0) {
    const fallbackLokasi =
      extractWilayahFromText(sumberFile) ||
      extractWilayahFromText(penggunaJasa) ||
      lokasiProyek ||
      undefined
    return [
      {
        nama: stripUnrenderedPlaceholder(stripPipeArtifacts(nama)),
        jabatan: stripUnrenderedPlaceholder(stripPipeArtifacts(jabatan)),
        periode: stripPipeArtifacts(periode),
        namaProyek: '',
        namaPerusahaan: namaPerusahaan ? stripUnrenderedPlaceholder(stripPipeArtifacts(namaPerusahaan)) || undefined : undefined,
        lokasiProyek: fallbackLokasi ? stripPipeArtifacts(fallbackLokasi) : undefined,
        penggunaJasa: penggunaJasa ? stripUnrenderedPlaceholder(stripPipeArtifacts(penggunaJasa)) || undefined : undefined,
        sumberFile,
      },
    ]
  }

  // Setiap berkas Surat Keterangan Kerja / Referensi merepresentasikan 1 proyek utama.
  // Pilih 1 kandidat proyek terbaik (paling lengkap & bersih) agar 1 berkas tidak terpecah menjadi 2-4 baris duplikat.
  const bestProject = detectedProjects.reduce((best, cand) => {
    const score = (item: (typeof detectedProjects)[number]): number => {
      const name = item.namaProyek.trim()
      let s = Math.min(name.length, 160)
      if (/\b(?:pengawasan|perencanaan|ded|penyusunan|pembangunan|rehabilitasi|peningkatan|pemeliharaan|sistem\s+informasi|manajemen|studi|kajian|desain)\b/i.test(name)) {
        s += 45
      }
      if (item.periode && !isBareYearPeriode(item.periode)) s += 15
      return s
    }
    return score(cand) > score(best) ? cand : best
  }, detectedProjects[0]!)

  const bestPeriode =
    detectedProjects.find((p) => p.periode && !isBareYearPeriode(p.periode))?.periode ||
    bestProject.periode ||
    periode
  const resolvedPengguna = stripUnrenderedPlaceholder(
    stripPipeArtifacts(bestProject.penggunaJasa || penggunaJasa || '')
  )
  const resolvedLokasi =
    extractWilayahFromText(bestProject.namaProyek) ||
    extractWilayahFromText(sumberFile) ||
    extractWilayahFromText(resolvedPengguna) ||
    lokasiProyek ||
    undefined

  return [
    {
      nama: stripUnrenderedPlaceholder(stripPipeArtifacts(nama)),
      jabatan: stripUnrenderedPlaceholder(stripPipeArtifacts(bestProject.jabatan || jabatan)),
      periode: stripPipeArtifacts(bestPeriode),
      namaProyek: stripUnrenderedPlaceholder(stripPipeArtifacts(bestProject.namaProyek)),
      namaPerusahaan: namaPerusahaan
        ? stripUnrenderedPlaceholder(stripPipeArtifacts(namaPerusahaan)) || undefined
        : undefined,
      lokasiProyek: resolvedLokasi ? stripPipeArtifacts(resolvedLokasi) : undefined,
      penggunaJasa: resolvedPengguna || undefined,
      sumberFile,
    },
  ]
}

export async function extractSkkTenagaAhli(
  source: Blob | ArrayBuffer | string,
  sumberFile = 'SKK.docx',
  headers?: Record<string, string>
): Promise<SkkTenagaAhliItem> {
  const list = await extractSkkTenagaAhliList(source, sumberFile, headers)
  return (
    list[0] ?? {
      nama: '',
      jabatan: '',
      periode: '',
      namaProyek: '',
      sumberFile,
    }
  )
}

export async function extractSkkFromLoadedFolder(
  folderFiles: Array<{ name: string; fileName?: string; url: string }>,
  headers?: Record<string, string>
): Promise<BatchSkkFolderResult> {
  const docxFiles = folderFiles.filter((f) =>
    (f.fileName || f.name || '').toLowerCase().endsWith('.docx')
  )

  const settled = await Promise.allSettled(
    docxFiles.map((file) =>
      extractSkkTenagaAhliList(file.url, file.fileName || file.name, headers)
    )
  )

  const items: SkkTenagaAhliItem[] = []
  const errors: Array<{ fileName: string; message: string }> = []

  settled.forEach((outcome, index) => {
    const label = docxFiles[index]?.fileName || docxFiles[index]?.name || `File-${index + 1}`
    if (outcome.status === 'fulfilled') {
      items.push(...outcome.value)
    } else {
      errors.push({
        fileName: label,
        message:
          outcome.reason instanceof Error
            ? outcome.reason.message
            : 'Gagal mengekstrak data SKK',
      })
    }
  })

  return { items, errors }
}