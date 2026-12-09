// Helper murni pemetaan alias placeholder, field SKK berindeks, dan label formulir dokumen.
import type { SkkCumulativeResult } from '../../skkCumulativeMapper'

export function formatPlaceholderLabel(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export function normalizePlaceholderKey(key: string): string {
  return key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function isLongFieldKey(key: string): boolean {
  return /(alamat|uraian|deskripsi|keterangan|catatan|ringkasan|tujuan|latar|ruang_lingkup)/i.test(
    key
  )
}

export function isIndexedProjectFieldKey(key: string): boolean {
  return /^(no|nama_proyek|lokasi_proyek|pengguna_jasa|nama_perusahaan_skk|nama_perusahaan_proyek|uraian_tugas|jabatan|periode|waktu_pelaksanaan|posisi_penugasan|durasi_tahun|durasi_hari)_\d+$/i.test(
    key
  )
}

export function isMeaningfulProjectFieldKey(key: string): boolean {
  return /^(nama_proyek|lokasi_proyek|pengguna_jasa|uraian_tugas|jabatan|periode|waktu_pelaksanaan|posisi_penugasan|durasi_tahun|durasi_hari)_\d+$/i.test(
    key
  )
}

export function resolveAiPlaceholdersToDocumentKeys(
  rawIncoming: Record<string, string>,
  availableDocKeys: string[]
): Record<string, string> {
  const resolved: Record<string, string> = {}
  const normalizedMap = new Map<string, string[]>()

  for (const docKey of availableDocKeys) {
    const norm = normalizePlaceholderKey(docKey)
    const list = normalizedMap.get(norm) ?? []
    list.push(docKey)
    normalizedMap.set(norm, list)
  }

  const aliasGroups: Record<string, string[]> = {
    nama: [
      'nama',
      'nama_lengkap',
      'nama_tenaga_ahli',
      'nama_tenaga_ahli_pendamping',
      'nama_ahli',
      'nama_personil',
      'nama_personil_lapangan',
      'nama_penandatangan',
      'nama_pembuat_pernyataan',
      'nama_pegawai',
    ],
    jabatan: [
      'jabatan',
      'jabatan_tenaga_ahli',
      'posisi_yang_diusulkan',
      'posisi_penugasan',
      'jabatan_penandatangan',
      'posisi',
      'tenaga_ahli',
    ],
    perusahaan: [
      'nama_perusahaan',
      'nama_perusahaan_skk',
      'nama_perusahaan_proyek',
      'perusahaan',
      'instansi',
    ],
    nomor: [
      'nomor',
      'nomor_referensi',
      'no_referensi',
      'nomor_surat',
      'no_surat',
      'no_kwitansi',
    ],
    tanggal: [
      'tanggal',
      'tanggal_referensi',
      'tanggal_surat',
      'tempat_tanggal_pernyataan',
    ],
  }

  for (const [rawKey, rawVal] of Object.entries(rawIncoming)) {
    if (!rawKey.trim() || typeof rawVal !== 'string') continue
    const val = rawVal.trim()
    if (!val || /^\[.*\]$/.test(val) || /^\{.*\}$/.test(val)) continue

    const normIn = normalizePlaceholderKey(rawKey)
    if (!normIn || normIn === 'sumber_skk' || normIn === 'folder_skk' || normIn === 'skk') {
      continue
    }

    const exactMatches = normalizedMap.get(normIn)
    if (exactMatches && exactMatches.length > 0) {
      for (const targetKey of exactMatches) {
        resolved[targetKey] = val
      }
      continue
    }

    let matchedViaAlias = false
    for (const [canonical, aliases] of Object.entries(aliasGroups)) {
      if (normIn === canonical || aliases.includes(normIn)) {
        for (const alias of aliases) {
          const targets = normalizedMap.get(alias)
          if (targets && targets.length > 0) {
            for (const targetKey of targets) {
              resolved[targetKey] = val
            }
            matchedViaAlias = true
          }
        }
      }
    }
    if (matchedViaAlias) continue

    if (normIn === 'nama') {
      const nameLikeKeys = availableDocKeys.filter((docKey) =>
        /(^|_)nama(_|$)/i.test(normalizePlaceholderKey(docKey))
      )
      if (nameLikeKeys.length > 0) {
        for (const targetKey of nameLikeKeys) {
          resolved[targetKey] = val
        }
        continue
      }
    }

    const partialMatches = availableDocKeys.filter((docKey) => {
      if (/_\d+$/.test(docKey)) return false
      const normDoc = normalizePlaceholderKey(docKey)
      return normDoc.startsWith(`${normIn}_`) || normDoc.endsWith(`_${normIn}`)
    })

    if (partialMatches.length > 0) {
      for (const targetKey of partialMatches) {
        resolved[targetKey] = val
      }
    } else if (isIndexedProjectFieldKey(rawKey.trim())) {
      resolved[rawKey.trim()] = val
    }
  }

  return resolved
}

export function pickFirstNonEmpty(raw: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = raw[k]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
    if (typeof val === 'number' && !Number.isNaN(val)) {
      return String(val)
    }
  }
  return ''
}

export function inferLocationFromProjectName(namaProyek: string): string {
  if (!namaProyek) return ''
  const match = namaProyek.match(
    /\b((?:Kab\.?|Kabupaten|Kota)\s+[A-Za-zÀ-ÿ\s]+?)(?:\s*\(|\s*,|\s*$)/i
  )
  return match ? match[1].trim() : ''
}

export function buildPerSkkIndexedPlaceholders(
  summary: SkkCumulativeResult | null
): Record<string, string> {
  if (!summary || !Array.isArray(summary.items)) return {}

  const out: Record<string, string> = {
    ...(summary.placeholders ?? {}),
  }

  let defaultPerusahaan = pickFirstNonEmpty(out, [
    'nama_perusahaan_skk',
    'nama_perusahaan',
    'perusahaan',
  ])
  let defaultJabatan = pickFirstNonEmpty(out, [
    'jabatan_tenaga_ahli',
    'jabatan',
    'posisi_yang_diusulkan',
  ])

  let validIdx = 0

  summary.items.forEach((item) => {
    const raw = item as unknown as Record<string, unknown>

    const namaProyek = pickFirstNonEmpty(raw, [
      'namaProyek',
      'nama_proyek',
      'namaPekerjaan',
      'nama_pekerjaan',
      'pekerjaan',
      'judulProyek',
      'judul_proyek',
    ])

    const lokasiProyek =
      pickFirstNonEmpty(raw, [
        'lokasiProyek',
        'lokasi_proyek',
        'lokasiPekerjaan',
        'lokasi_pekerjaan',
        'lokasiKegiatan',
        'lokasi_kegiatan',
        'lokasi',
        'kabupatenKota',
        'kabupaten_kota',
      ]) || inferLocationFromProjectName(namaProyek)

    const penggunaJasa = pickFirstNonEmpty(raw, [
      'penggunaJasa',
      'pengguna_jasa',
      'pemberiTugas',
      'pemberi_tugas',
      'instansi',
      'namaInstansi',
      'nama_instansi',
      'satker',
      'ppk',
    ])

    const uraianTugas = pickFirstNonEmpty(raw, [
      'uraianTugas',
      'uraian_tugas',
      'tugas',
      'lingkupPekerjaan',
      'lingkup_pekerjaan',
      'deskripsi',
    ])

    const periode = pickFirstNonEmpty(raw, [
      'periode',
      'waktuPelaksanaan',
      'waktu_pelaksanaan',
      'jangkaWaktu',
      'jangka_waktu',
    ])

    const jabatanItem = pickFirstNonEmpty(raw, [
      'jabatan',
      'posisiPenugasan',
      'posisi_penugasan',
      'posisi',
      'jabatanAhli',
      'jabatan_ahli',
    ])

    const hasAnyCoreField = Boolean(
      namaProyek || lokasiProyek || penggunaJasa || uraianTugas || periode || jabatanItem
    )
    if (!hasAnyCoreField) return

    validIdx += 1
    const idx = validIdx

    const perusahaanItem = pickFirstNonEmpty(raw, [
      'namaPerusahaanSkk',
      'nama_perusahaan_skk',
      'namaPerusahaan',
      'nama_perusahaan',
      'perusahaan',
    ])
    if (perusahaanItem && !defaultPerusahaan) {
      defaultPerusahaan = perusahaanItem
    }
    const finalPerusahaan = perusahaanItem || defaultPerusahaan

    if (jabatanItem && !defaultJabatan) {
      defaultJabatan = jabatanItem
    }
    const finalJabatan = jabatanItem || defaultJabatan

    out[`no_${idx}`] = String(idx)
    if (namaProyek) out[`nama_proyek_${idx}`] = namaProyek
    if (lokasiProyek) out[`lokasi_proyek_${idx}`] = lokasiProyek
    if (penggunaJasa) out[`pengguna_jasa_${idx}`] = penggunaJasa
    if (finalPerusahaan) {
      out[`nama_perusahaan_skk_${idx}`] = finalPerusahaan
      out[`nama_perusahaan_proyek_${idx}`] = finalPerusahaan
    }
    if (uraianTugas) out[`uraian_tugas_${idx}`] = uraianTugas
    if (periode) {
      out[`periode_${idx}`] = periode
      out[`waktu_pelaksanaan_${idx}`] = periode
    }
    if (finalJabatan) {
      out[`jabatan_${idx}`] = finalJabatan
      out[`posisi_penugasan_${idx}`] = finalJabatan
    }
  })

  if (!out.jabatan_tenaga_ahli && defaultJabatan) {
    out.jabatan_tenaga_ahli = defaultJabatan
  }
  if (!out.nama_perusahaan_skk && defaultPerusahaan) {
    out.nama_perusahaan_skk = defaultPerusahaan
  }

  return out
}
