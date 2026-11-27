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
  /^(?:nama|jabatan(?:\s+(?:dalam\s+proyek|penugasan))?(?:\s*\/\s*posisi)?|posisi(?:\s+penugasan)?|perusahaan|nama\s*perusahaan|alamat(?:\s+kantor)?|pekerjaan|nama\s*(?:pekerjaan|proyek|kegiatan)|judul\s*(?:pekerjaan|proyek|kegiatan)|lokasi(?:\s*(?:proyek|pekerjaan|kegiatan))?|pengguna\s*jasa|pemberi\s*tugas|instansi|nama\s*instansi|no\.?\s*&\s*tgl\.?\s*kontrak|waktu\s*pelaksanaan|periode|nip)$/i

function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function extractParagraphsFromDocx(arrayBuffer: ArrayBuffer): string[] {
  const zip = new PizZip(arrayBuffer)
  const docXml = zip.file('word/document.xml')
  if (!docXml) {
    throw new Error('word/document.xml tidak ditemukan di dalam file .docx')
  }

  const xmlDoc = new DOMParser().parseFromString(docXml.asText(), 'application/xml')
  const pNodes = Array.from(xmlDoc.getElementsByTagName('w:p'))

  const rawLines = pNodes
    .map((p) => {
      const tNodes = Array.from(p.getElementsByTagName('w:t'))
      return normalizeSpace(tNodes.map((t) => t.textContent ?? '').join(''))
    })
    .filter(Boolean)

  const mergedLines: string[] = []
  let i = 0
  while (i < rawLines.length) {
    const current = rawLines[i]!

    if (KNOWN_FIELD_LABEL_RE.test(current) && !current.includes(':')) {
      let j = i + 1
      if (rawLines[j] === ':') {
        j += 1
      }
      const nextVal = rawLines[j]
      if (nextVal && !KNOWN_FIELD_LABEL_RE.test(nextVal) && nextVal !== ':') {
        mergedLines.push(`${current} : ${nextVal}`)
        i = j + 1
        continue
      }
    }

    if (current === ':') {
      i += 1
      continue
    }

    mergedLines.push(current)
    i += 1
  }

  return mergedLines
}

function parseFieldValue(line: string, labelPattern: string): string {
  const match = line.match(new RegExp(`^${labelPattern}\\s*:\\s*(.+)$`, 'i'))
  return match?.[1] ? normalizeSpace(match[1]) : ''
}

function extractInlineSignerJabatan(line: string): string {
  const match = line.match(
    /yang\s+bertanda\s+tangan\s+(?:di\s*bawah|dibawah)\s+ini\s*[,:]\s*(.+?)(?:,\s*(?:selaku|sebagai|dalam\s+hal\s+ini|menerangkan)\b|\s+menerangkan\b|$)/i
  )
  if (!match?.[1]) return ''
  const cleaned = normalizeSpace(match[1]).replace(/[,;]+$/, '').trim()
  if (/^(?:nama|nip|jabatan|alamat|\d+\.?)$/i.test(cleaned)) return ''
  return cleaned
}

function isNoiseLine(line: string): boolean {
  return (
    /\b(?:telp\.?|telepon|fax\.?|faksimile|email|e-mail|website|www\.|http|npwp|kode\s*pos|tahun\s*anggaran)\b/i.test(
      line
    ) ||
    /\b(?:jl\.?|jalan|kec\.?|kecamatan|kel\.?|kelurahan|desa|rt\.?\s*\d|rw\.?\s*\d)\b/i.test(
      line
    ) ||
    /\b(?:pemerintah\s+(?:kota|kabupaten|provinsi)|dinas\s+pekerjaan\s+umum|kementerian\s+pekerjaan\s+umum|sub\s+kegiatan|yang\s+bersangkutan\s+telah\s+menunjuk[a-z]*|memenuhi\s+semua\s+kewajibannya)\b/i.test(
      line
    )
  )
}

function isBoilerplateProjectPhrase(value: string): boolean {
  return (
    /^(?:tersebut\s+di\s+atas|dengan\s+baik\s+dan\s+memenuhi|memenuhi\s+semua\s+kewajibannya|apbd|apbn|dana\s+apbd|dana\s+apbn|umum\s+dan\s+(?:penataan|tata)\s+ruang|kab\.?|kabupaten|kota)\b/i.test(
      value
    ) ||
    /\b(?:yang\s+bersangkutan\s+telah\s+menunjuk[a-z]*|dedikasi\s+dan\s+kerjasama|memenuhi\s+semua\s+kewajibannya)\b/i.test(
      value
    )
  )
}

function cleanProjectCandidate(raw: string): string {
  let s = normalizeSpace(raw)

  s = s
    .replace(
      /\b(?:tersebut\s+di\s+atas|yang\s+bersangkutan|dengan\s+baik\s+dan\s+memenuhi|memenuhi\s+semua\s+kewajibannya|sumber\s+dana|bersumber\s+dana|melalui\s+apbd|melalui\s+apbn|dari\s+apbd|dari\s+apbn)\b[\s\S]*$/i,
      ''
    )
    .replace(
      /,\s*(?:sesuai\b|berdasarkan\b|nomor\b|no\.?\b|tanggal\b|tgl\.?\b|nilai\b|sumber\s+dana\b|tahun\s+anggaran\b|apbd\b|apbn\b|di\s+lingkungan\b|pada\s+dinas\b|dengan\s+nomor\b|masa\s+kontrak\b)[\s\S]*$/i,
      ''
    )
    .replace(
      /\s+(?:dengan\s+nomor\s+surat\s+perjanjian|dengan\s+nomor\s+kontrak|masa\s+kontrak|tahun\s+anggaran)\b[\s\S]*$/i,
      ''
    )
    .replace(/\s*\.\s*$/, '')
    .replace(/^[,;:\-\s]+|[,;:\-\s]+$/g, '')
    .trim()

  if (s.length < 8 || isBoilerplateProjectPhrase(s)) {
    return ''
  }

  return s
}

function extractProjectFromLine(line: string): string {
  const labeled = parseFieldValue(
    line,
    '(?:pekerjaan|nama\\s*(?:pekerjaan|proyek|kegiatan)|judul\\s*(?:pekerjaan|proyek|kegiatan))'
  )
  if (labeled) {
    const cleaned = cleanProjectCandidate(labeled)
    if (cleaned) return cleaned
  }

  if (isNoiseLine(line)) return ''

  const matches = Array.from(
    line.matchAll(
      /(?:dalam\s+|pada\s+|untuk\s+)?(?:pekerjaan|proyek|kegiatan)\s+(?!umum\s+dan\b)([^.;]+?)(?:,\s*sesuai\b|,\s*berdasarkan\b|,\s*nomor\b|,\s*no\.?\b|,\s*sumber\s+dana\b|\.\s*$|$)/gi
    )
  )

  for (const m of matches) {
    if (!m[1]) continue
    const cleaned = cleanProjectCandidate(m[1])
    if (cleaned) return cleaned
  }

  return ''
}

function extractPeriodeFromText(text: string): string {
  const match = text.match(
    /(?:terhitung\s+(?:sejak|mulai)\s+(?:tanggal\s+)?)?(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|[A-Za-z]+\s+\d{4}|\d{4})\s*(?:s\/d|s\.?d\.?|sampai\s+dengan)\s*(?:tanggal\s+)?(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|[A-Za-z]+\s+\d{4}|\d{4})/i
  )
  if (!match?.[1] || !match?.[2]) return ''
  return `${normalizeSpace(match[1])} s/d ${normalizeSpace(match[2])}`
}

function extractSignerPlaceFromLine(line: string): string {
  const match = line.match(
    /^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s.-]{1,40}?)\s*,\s*\d{1,2}\s+(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|[a-z]+)\s+\d{4}\s*$/i
  )
  return match?.[1] ? normalizeSpace(match[1]) : ''
}

function extractWilayahFromProjectName(namaProyek: string): string {
  if (!namaProyek) return ''

  const matches = Array.from(
    namaProyek.matchAll(
      /\b((?:Kab\.?|Kabupaten|Kota)\s+[A-Za-zÀ-ÿ]+(?:\s+[A-Za-zÀ-ÿ]+){0,2}?)(?=\s+(?:Paket\b|Tahun\b|TA\.?\b|Wilayah\b|Kec\.?\b|Kecamatan\b|Kel\.?\b|Kelurahan\b|Desa\b|Ruas\b|Segmen\b|Seksi\b)|\s*\(|\s*,|\s*\.|\s*$)/gi
    )
  )

  for (const m of matches) {
    const candidate = m[1] ? normalizeSpace(m[1]) : ''
    if (candidate && !/^(?:kab\.?|kabupaten|kota)$/i.test(candidate)) {
      return candidate
    }
  }

  return ''
}

function extractPenggunaJasaFromLine(line: string, inSignerBlock: boolean): string {
  const inlineSigner = extractInlineSignerJabatan(line)
  if (inlineSigner) return inlineSigner

  if (inSignerBlock) {
    const signerJabatan = parseFieldValue(
      line,
      '(?:jabatan|posisi|pengguna\\s*jasa|pemberi\\s*tugas|instansi|unit\\s*kerja)'
    )
    if (signerJabatan) return signerJabatan

    if (
      !/^(?:nama|nip|alamat|yang\s+bertanda\s+tangan|\d+\.?$)/i.test(line) &&
      /\b(?:pejabat\s+pembuat\s+komitmen|ppk|kuasa\s+pengguna\s+anggaran|kpa|kepala\s+dinas|kepala\s+bidang|direktur|pimpinan|dinas|balai)\b/i.test(
        line
      )
    ) {
      return normalizeSpace(line.replace(/[,;]+$/, ''))
    }
  }

  const direct = parseFieldValue(
    line,
    '(?:pengguna\\s*jasa|pemberi\\s*tugas|instansi|nama\\s*instansi|pejabat\\s*pembuat\\s*komitmen|ppk)'
  )
  if (direct) return direct

  const inlineMatch = line.match(
    /(?:pengguna\s*jasa|pemberi\s*tugas|instansi)\s*:\s*([^;\n]+)/i
  )
  return inlineMatch?.[1] ? normalizeSpace(inlineMatch[1]) : ''
}

function extractTenagaAhliJabatanFromLine(line: string): string {
  const labeled = parseFieldValue(
    line,
    '(?:jabatan\\s+(?:dalam\\s+proyek|penugasan)|jabatan\\s*\\/\\s*posisi|posisi\\s+penugasan|posisi|jabatan)'
  )
  if (labeled) return labeled

  const sebagaiMatch = line.match(
    /\bsebagai\s+(?:tenaga\s+ahli\s+)?([A-Za-zÀ-ÿ\s/&()-]{3,80}?)(?=,|\s+pada\b|\s+dalam\b|\s+untuk\b|\s+dengan\b|\.\s*$|$)/i
  )
  return sebagaiMatch?.[1] ? normalizeSpace(sebagaiMatch[1]) : ''
}

/**
 * Mengambil Nama & Jabatan Tenaga Ahli, Nama Proyek/Pekerjaan, Lokasi Proyek (dari tempat
 * penandatangan surat, fallback ke wilayah di nama proyek), Periode, dan Pengguna Jasa.
 */
export async function extractSkkTenagaAhli(
  source: Blob | ArrayBuffer | string,
  sumberFile = 'SKK.docx',
  headers?: Record<string, string>
): Promise<SkkTenagaAhliItem> {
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

  const lines = extractParagraphsFromDocx(arrayBuffer)

  let inSignerBlock = false
  let inTenagaAhliBlock = false
  let nama = ''
  let jabatan = ''
  let namaPerusahaan = ''
  let namaProyek = ''
  let lokasiProyek = ''
  let penggunaJasa = ''
  let periode = ''

  for (const line of lines) {
    if (/yang\s+bertanda\s+tangan\s+(?:di\s*bawah|dibawah)\s+ini/i.test(line)) {
      inSignerBlock = true
      inTenagaAhliBlock = false

      if (!penggunaJasa) {
        const inlineSigner = extractInlineSignerJabatan(line)
        if (inlineSigner) {
          penggunaJasa = inlineSigner
        }
      }

      if (!/menerangkan\s+bahwa/i.test(line)) {
        continue
      }
    }

    if (/(?:dengan\s+ini\s+)?menerangkan(?:\s+dengan\s+sesungguhnya)?\s+bahwa/i.test(line)) {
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
          const valPerusahaan = parseFieldValue(line, '(?:nama\\s*perusahaan|perusahaan)')
          if (valPerusahaan) {
            namaPerusahaan = valPerusahaan
            continue
          }
        }
      }
    }

    if (!jabatan && /(?:jabatan\s+(?:dalam\s+proyek|penugasan)|posisi\s+penugasan)/i.test(line)) {
      const fallbackJabatan = extractTenagaAhliJabatanFromLine(line)
      if (fallbackJabatan) {
        jabatan = fallbackJabatan
      }
    }

    if (!namaProyek) {
      const candidate = extractProjectFromLine(line)
      if (candidate) {
        namaProyek = candidate
      }
    }

    if (!lokasiProyek) {
      const signerPlace = extractSignerPlaceFromLine(line)
      if (signerPlace) {
        lokasiProyek = signerPlace
      }
    }

    if (!penggunaJasa) {
      penggunaJasa = extractPenggunaJasaFromLine(line, inSignerBlock)
    }

    if (!periode && /(?:s\/d|s\.?d\.?|sampai\s+dengan)/i.test(line)) {
      periode = extractPeriodeFromText(line)
    }
  }

  if (!lokasiProyek && namaProyek) {
    lokasiProyek = extractWilayahFromProjectName(namaProyek)
  }

  return {
    nama,
    jabatan,
    periode,
    namaProyek,
    namaPerusahaan: namaPerusahaan || undefined,
    lokasiProyek: lokasiProyek || undefined,
    penggunaJasa: penggunaJasa || undefined,
    sumberFile,
  }
}

/**
 * Mengambil data SKK dari seluruh file .docx di dalam folder yang sedang di-load user.
 */
export async function extractSkkFromLoadedFolder(
  folderFiles: Array<{ name: string; fileName?: string; url: string }>,
  headers?: Record<string, string>
): Promise<BatchSkkFolderResult> {
  const docxFiles = folderFiles.filter((f) =>
    (f.fileName || f.name || '').toLowerCase().endsWith('.docx')
  )

  const settled = await Promise.allSettled(
    docxFiles.map((file) =>
      extractSkkTenagaAhli(file.url, file.fileName || file.name, headers)
    )
  )

  const items: SkkTenagaAhliItem[] = []
  const errors: Array<{ fileName: string; message: string }> = []

  settled.forEach((outcome, index) => {
    const label = docxFiles[index]?.fileName || docxFiles[index]?.name || `File-${index + 1}`
    if (outcome.status === 'fulfilled') {
      items.push(outcome.value)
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