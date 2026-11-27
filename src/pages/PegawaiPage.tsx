// Halaman Data Pegawai: baca & tampilkan data berbasis .docx / PDF multi-dokumen,
// cari, filter status, CRUD (admin & dev), form lengkap seluruh placeholder
// (boleh simpan walau kosong), kode unik, dan generate .docx per nama.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import PizZip from 'pizzip'
import * as pdfjsLib from 'pdfjs-dist'
import { createWorker } from 'tesseract.js'
import type { Employee, EmployeeStatus } from '../types'
import type { AuthSession } from '../components/LoginPage'
import { Badge } from '../components/Badge'
import { initials } from '../utils'
import { buildData, downloadBlob, renderDocx } from '../docx'
import { STORAGE_EMPLOYEES_KEY, type ExtendedEmployee } from '../cvEmployeeMapper'

pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.mjs`

type Filter = 'Semua' | EmployeeStatus
type NewEmployee = Omit<Employee, 'id'>
type DetectedDocType = 'ktp' | 'npwp' | 'ijazah' | 'skk' | 'unknown'


const FILTERS: Filter[] = ['Semua', 'Aktif', 'Cuti', 'Nonaktif']
const STATUSES: EmployeeStatus[] = ['Aktif', 'Cuti', 'Nonaktif']


const BUNDLED_DOCX_URLS = import.meta.glob('/public/templates/**/*.docx', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

export const MASTER_PLACEHOLDER_FIELDS: Array<{
  key: string
  label: string
  group:
    | 'Identitas & Pajak'
    | 'Alamat & Domisili'
    | 'Pendidikan (_1)'
    | 'Sertifikasi SKK (_1)'
    | 'Pengalaman Proyek (_1)'
    | 'Kepegawaian & Pengesahan'
  multiline?: boolean
}> = [
  // 1. Identitas Pribadi, Kependudukan & Pajak
  { key: 'kode_unik', label: 'Kode Unik Tenaga Ahli', group: 'Identitas & Pajak' },
  { key: 'nama', label: 'Nama Lengkap & Gelar', group: 'Identitas & Pajak' },
  { key: 'nip', label: 'NIP / ID Pegawai', group: 'Identitas & Pajak' },
  { key: 'nik', label: 'NIK (KTP)', group: 'Identitas & Pajak' },
  { key: 'npwp', label: 'NPWP', group: 'Identitas & Pajak' },
  { key: 'tanggal_terdaftar_npwp', label: 'Tanggal Terdaftar NPWP', group: 'Identitas & Pajak' },
  { key: 'kpp_terdaftar', label: 'KPP Terdaftar', group: 'Identitas & Pajak' },
  { key: 'tempat_lahir', label: 'Tempat Lahir', group: 'Identitas & Pajak' },
  { key: 'tanggal_lahir', label: 'Tanggal Lahir', group: 'Identitas & Pajak' },
  { key: 'tempat_tanggal_lahir', label: 'Tempat, Tanggal Lahir', group: 'Identitas & Pajak' },
  { key: 'jenis_kelamin', label: 'Jenis Kelamin', group: 'Identitas & Pajak' },
  { key: 'agama', label: 'Agama', group: 'Identitas & Pajak' },
  { key: 'status_perkawinan', label: 'Status Perkawinan', group: 'Identitas & Pajak' },
  { key: 'pekerjaan', label: 'Pekerjaan', group: 'Identitas & Pajak' },
  { key: 'kewarganegaraan', label: 'Kewarganegaraan', group: 'Identitas & Pajak' },
  { key: 'berlaku_ktp', label: 'Berlaku KTP Hingga', group: 'Identitas & Pajak' },

  // 2. Alamat & Domisili
  { key: 'alamat', label: 'Alamat Jalan / No. Rumah', group: 'Alamat & Domisili', multiline: true },
  { key: 'rt_rw', label: 'RT / RW', group: 'Alamat & Domisili' },
  { key: 'kelurahan_desa', label: 'Kelurahan / Desa', group: 'Alamat & Domisili' },
  { key: 'kecamatan', label: 'Kecamatan', group: 'Alamat & Domisili' },
  { key: 'kabupaten_kota', label: 'Kabupaten / Kota', group: 'Alamat & Domisili' },
  { key: 'provinsi', label: 'Provinsi', group: 'Alamat & Domisili' },
  { key: 'kode_pos', label: 'Kode Pos', group: 'Alamat & Domisili' },
  { key: 'alamat_lengkap', label: 'Alamat Lengkap Gabungan', group: 'Alamat & Domisili', multiline: true },

  // 3. Riwayat Pendidikan Formal (_1)
  { key: 'edu_no_1', label: 'No. Pendidikan (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_jenjang_1', label: 'Jenjang Pendidikan (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_institusi_1', label: 'Perguruan Tinggi / Institusi (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_jurusan_1', label: 'Jurusan / Prodi (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_tahun_masuk_1', label: 'Tahun Masuk (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_tanggal_lulus_1', label: 'Tanggal Lulus (_1)', group: 'Pendidikan (_1)' },
  { key: 'pendidikan_no_ijazah_1', label: 'Nomor Ijazah (_1)', group: 'Pendidikan (_1)' },
  { key: 'nim_1', label: 'NIM / Nomor Induk Mahasiswa (_1)', group: 'Pendidikan (_1)' },
  { key: 'gelar_akademik_1', label: 'Gelar Akademik (_1)', group: 'Pendidikan (_1)' },
  { key: 'no_seri_ijazah_1', label: 'Nomor Seri Ijazah (_1)', group: 'Pendidikan (_1)' },
  { key: 'tanggal_ijazah_1', label: 'Tanggal & Tempat Ijazah (_1)', group: 'Pendidikan (_1)' },
  { key: 'pejabat_ijazah_1', label: 'Pejabat Penandatangan Ijazah (_1)', group: 'Pendidikan (_1)' },

  // 4. Sertifikasi Kompetensi Kerja / SKK (_1)
  { key: 'skk_nomor_1', label: 'Nomor Sertifikat / Registrasi SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_klasifikasi_1', label: 'Klasifikasi SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_bidang_1', label: 'Subklasifikasi / Bidang SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_kualifikasi_1', label: 'Kualifikasi SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_jenjang_1', label: 'Jenjang / Level SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_okupasi_1', label: 'Okupasi / Jabatan Kerja SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_lembaga_1', label: 'Lembaga Sertifikasi / LSP / LPJK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_tanggal_terbit_1', label: 'Tanggal Ditetapkan SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_masa_berlaku_1', label: 'Masa Berlaku SKK (_1)', group: 'Sertifikasi SKK (_1)' },
  { key: 'skk_pejabat_1', label: 'Ketua LSP / Pejabat Pengesah (_1)', group: 'Sertifikasi SKK (_1)' },

  // 5. Riwayat Pengalaman Proyek (_1)
  { key: 'no_1', label: 'No. Proyek (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'nama_proyek_1', label: 'Nama Proyek / Pekerjaan (_1)', group: 'Pengalaman Proyek (_1)', multiline: true },
  { key: 'lokasi_proyek_1', label: 'Lokasi Proyek (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'pengguna_jasa_1', label: 'Pengguna Jasa (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'jabatan_1', label: 'Posisi Penugasan (_1)', group: 'Pengalaman Proyek (_1)' },
  { key: 'periode_1', label: 'Periode Proyek (_1)', group: 'Pengalaman Proyek (_1)' },

  // 6. Kepegawaian & Pengesahan
  { key: 'status_pegawai', label: 'Status Pegawai (Aktif/Cuti/Nonaktif)', group: 'Kepegawaian & Pengesahan' },
  { key: 'jabatan', label: 'Jabatan / Posisi Utama', group: 'Kepegawaian & Pengesahan' },
  { key: 'unit', label: 'Unit Kerja / Divisi', group: 'Kepegawaian & Pengesahan' },
  { key: 'nama_perusahaan', label: 'Nama Perusahaan', group: 'Kepegawaian & Pengesahan' },
  { key: 'tempat_tanggal_pernyataan', label: 'Tempat & Tanggal Pernyataan', group: 'Kepegawaian & Pengesahan' },
  { key: 'nama_penandatangan', label: 'Nama Penandatangan', group: 'Kepegawaian & Pengesahan' },
  { key: 'jabatan_penandatangan', label: 'Jabatan Penandatangan', group: 'Kepegawaian & Pengesahan' },
]

function createEmptyPlaceholderMap(overrides: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {}
  for (const field of MASTER_PLACEHOLDER_FIELDS) {
    base[field.key] = overrides[field.key] ?? ''
  }
  for (const [k, v] of Object.entries(overrides)) {
    base[k] = v ?? ''
  }
  return base
}

function generateUniqueEmployeeCode(existingCodes: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const rand = Math.floor(100000 + Math.random() * 900000)
    const code = `TA-${rand}`
    if (!existingCodes.has(code)) return code
  }
  return `TA-${Date.now().toString().slice(-6)}`
}

function sanitizeDocxFileName(rawName: string, fallbackCode: string): string {
  const clean = (rawName || fallbackCode || 'Tenaga_Ahli')
    .replace(/[/\\?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${clean || 'Tenaga_Ahli'}.docx`
}

function cleanPersonName(rawName: string, fallbackCode: string): string {
  const cleaned = rawName
    .replace(/^Data\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || `Tenaga Ahli ${fallbackCode}`
}

function toEmployeeFromPlaceholders(
  id: number,
  placeholders: Record<string, string>,
  fallbackCode: string,
  templateUrl?: string
): ExtendedEmployee {
  const kodeUnik = (placeholders.kode_unik || fallbackCode).trim()
  const nama = cleanPersonName(placeholders.nama || '', kodeUnik)
  const nip = (placeholders.nip || kodeUnik).trim()
  const jabatan = (placeholders.jabatan || placeholders.skk_okupasi_1 || '').trim() || 'Tenaga Ahli'
  const unit = (placeholders.unit || placeholders.skk_klasifikasi_1 || 'Umum').trim()
  const rawStatus = (placeholders.status_pegawai || '').trim()
  const status: EmployeeStatus =
    rawStatus === 'Cuti' || rawStatus === 'Nonaktif' ? rawStatus : 'Aktif'

  const skkParts = [
    placeholders.skk_okupasi_1,
    placeholders.skk_nomor_1 ? `(${placeholders.skk_nomor_1})` : '',
  ]
    .map((s) => (s || '').trim())
    .filter(Boolean)

  const mergedPlaceholders = createEmptyPlaceholderMap({
    ...placeholders,
    kode_unik: kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status_pegawai: status,
  })

  return {
    id,
    kodeUnik,
    nama,
    nip,
    jabatan,
    unit,
    status,
    skk: skkParts.length > 0 ? skkParts.join(' ') : undefined,
    templateUrl,
    placeholders: mergedPlaceholders,
  }
}

export const DUMMY_EMPLOYEES: ExtendedEmployee[] = [
  toEmployeeFromPlaceholders(
    101,
    {
      kode_unik: 'TA-101001',
      nama: 'Dandi Darmawan',
      nip: 'PEG-001',
      jabatan: 'Site Engineer',
      unit: 'Pengawasan Infrastruktur',
      status_pegawai: 'Aktif',
      skk_okupasi_1: 'Ahli Muda Teknik Jalan',
      skk_nomor_1: 'SKK-0142',
      nama_proyek_1: 'Pengawasan Pembangunan Jalan & Drainase',
      lokasi_proyek_1: 'Kab. Tasikmalaya',
      periode_1: '2022 - 2025',
    },
    'TA-101001'
  ),
  toEmployeeFromPlaceholders(
    102,
    {
      kode_unik: 'TA-102002',
      nama: 'Kharan Parisyi Subagja, S.T.',
      nip: 'PEG-002',
      nik: '3271040512940006',
      npwp: '82.584.392.3-404.000',
      tempat_lahir: 'Bogor',
      tanggal_lahir: '05-12-1994',
      tempat_tanggal_lahir: 'Bogor, 05 Desember 1994',
      jenis_kelamin: 'Laki-Laki',
      agama: 'Islam',
      status_perkawinan: 'Kawin',
      kewarganegaraan: 'WNI',
      alamat: 'Jl. Mekar Saluyu No. 19',
      rt_rw: '004/016',
      kelurahan_desa: 'Cilendek Barat',
      kecamatan: 'Bogor Barat',
      kabupaten_kota: 'Kota Bogor',
      provinsi: 'Jawa Barat',
      pendidikan_jenjang_1: 'S1',
      pendidikan_institusi_1: 'Universitas Jember',
      pendidikan_jurusan_1: 'Teknik Sipil',
      pendidikan_tanggal_lulus_1: '13 Februari 2017',
      skk_nomor_1: '74321 2142.99 8 00000940 2024',
      skk_klasifikasi_1: 'Sipil',
      skk_bidang_1: 'Geoteknik Dan Pondasi',
      skk_jenjang_1: '8 (Delapan)',
      skk_okupasi_1: 'Ahli Madya Geoteknik',
      skk_lembaga_1: 'LSP AsTI / BNSP',
      skk_masa_berlaku_1: '5 Tahun (Sejak 7 Mei 2024)',
      jabatan: 'Ahli Madya Geoteknik',
      unit: 'Geoteknik & Pondasi',
      status_pegawai: 'Aktif',
    },
    'TA-102002'
  ),
  toEmployeeFromPlaceholders(
    103,
    {
      kode_unik: 'TA-103003',
      nama: 'Nadia Kusuma',
      nip: 'PEG-003',
      jabatan: 'Quantity & Quality Engineer',
      unit: 'Pengendalian Mutu & Kontrak',
      status_pegawai: 'Aktif',
      skk_okupasi_1: 'Ahli Muda Teknik Jembatan',
      skk_nomor_1: 'SKK-0211',
    },
    'TA-103003'
  ),
]

function parseDocxBufferToPlaceholders(arrayBuffer: ArrayBuffer): Record<string, string> {
  const zip = new PizZip(arrayBuffer)
  const docXml = zip.file('word/document.xml')?.asText()
  if (!docXml) return {}

  const extracted: Record<string, string> = {}

  const extractCellText = (cellXml: string): string => {
    const texts: string[] = []
    const tMatches = cellXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)
    for (const m of tMatches) {
      texts.push(
        m[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
      )
    }
    return texts.join('').trim()
  }

  const rowMatches = docXml.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)
  for (const rMatch of rowMatches) {
    const cells: string[] = []
    const cellMatches = rMatch[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)
    for (const cMatch of cellMatches) {
      cells.push(extractCellText(cMatch[1]))
    }

    if (cells.length >= 3) {
      const tagMatch = cells[1].match(/^\{\s*([a-zA-Z0-9_]+)\s*\}$/)
      if (tagMatch) {
        const key = tagMatch[1]
        const val = cells[2]
        if (!/^\{.*\}$/.test(val)) {
          extracted[key] = val
        }
      }
    }

    for (const cellText of cells) {
      const tagMatch = cellText.match(/^\{\s*([a-zA-Z0-9_]+)\s*\}$/)
      if (tagMatch && !(tagMatch[1] in extracted)) {
        extracted[tagMatch[1]] = ''
      }
    }
  }

  return extracted
}

function detectPageDocType(text: string): DetectedDocType {
  const upper = text.toUpperCase()
  if (
    upper.includes('SERTIFIKAT KOMPETENSI') ||
    upper.includes('SUBKLASIFIKASI') ||
    upper.includes('KUALIFIKASI') ||
    upper.includes('OKUPASI') ||
    upper.includes('LEMBAGA PENGEMBANGAN JASA KONSTRUKSI')
  ) {
    return 'skk'
  }
  if (
    upper.includes('IJAZAH') ||
    upper.includes('PROGRAM STUDI') ||
    upper.includes('NOMOR INDUK MAHASISWA') ||
    upper.includes('DINYATAKAN LULUS') ||
    upper.includes('NOMOR SERI')
  ) {
    return 'ijazah'
  }
  if (
    upper.includes('NPWP') ||
    upper.includes('KPP PRATAMA') ||
    upper.includes('TANGGAL TERDAFTAR')
  ) {
    return 'npwp'
  }
  if (
    upper.includes('NIK') ||
    upper.includes('KECAMATAN') ||
    upper.includes('KEL/DESA') ||
    upper.includes('STATUS PERKAWINAN')
  ) {
    return 'ktp'
  }
  return 'unknown'
}

function cleanSpaces(v: string): string {
  return v.replace(/\s+/g, ' ').trim()
}

function balanceParentheses(value: string): string {
  const openCount = (value.match(/\(/g) || []).length
  const closeCount = (value.match(/\)/g) || []).length
  if (openCount > closeCount) {
    return `${value}${')'.repeat(openCount - closeCount)}`
  }
  return value
}

function splitTempatTanggalLahir(ttlText: string): {
  tempatLahir?: string
  tanggalLahir?: string
} {
  const cleaned = cleanSpaces(ttlText)
  if (!cleaned) return {}

  const commaMatch = cleaned.match(
    /^([A-ZÀ-Ža-zà-ž\s.-]+?)\s*,\s*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})$/
  )
  if (commaMatch) {
    return {
      tempatLahir: cleanSpaces(commaMatch[1]),
      tanggalLahir: cleanSpaces(commaMatch[2]),
    }
  }

  const dateOnlyMatch = cleaned.match(
    /(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/
  )
  if (dateOnlyMatch) {
    const tanggalLahir = cleanSpaces(dateOnlyMatch[1])
    const tempatLahir = cleanSpaces(
      cleaned.replace(dateOnlyMatch[0], '').replace(/[,/:-]+$/, '')
    )
    return {
      tempatLahir: tempatLahir || undefined,
      tanggalLahir,
    }
  }

  return { tempatLahir: cleaned }
}

function extractFromKtpBlock(block: string, out: Record<string, string>) {
  const nik = block.match(/\b(\d{16})\b/)
  if (nik) out.nik = nik[1]

  const nama = block.match(
    /(?:^|\n|\s)Nama\s*[:\-]?\s*([A-ZÀ-Ž][A-ZÀ-Ž\s.,']+?)(?=\s+(?:Tempat|Jenis|Gol|Alamat|RT|Kel|Kec|Agama|Status|Pekerjaan|Kewarganegaraan|Berlaku|\n|$))/i
  )
  if (nama) {
    const cleanedName = cleanSpaces(nama[1]).replace(/^Data\s+/i, '')
    if (cleanedName && !/^NIK\b/i.test(cleanedName)) {
      out.nama = cleanedName
    }
  }

  const ttl = block.match(
    /Tempat\s*\/?\s*(?:Tgl|Tanggal)\s*Lahir\s*[:\-]?\s*([^\n]+?)(?=\s+(?:Jenis|Gol|Alamat|RT|Kel|Kec|Agama|Status|Pekerjaan|\n|$))/i
  )
if (ttl) {
    const rawTtl = cleanSpaces(ttl[1].replace(/^[:\-]\s*/, ''))
    out.tempat_tanggal_lahir = rawTtl
    const parts = splitTempatTanggalLahir(rawTtl)
    if (parts.tempatLahir && !out.tempat_lahir) out.tempat_lahir = parts.tempatLahir
    if (parts.tanggalLahir && !out.tanggal_lahir) out.tanggal_lahir = parts.tanggalLahir
  }

  const jk = block.match(/\b(LAKI-LAKI|PEREMPUAN)\b/i)
  if (jk) out.jenis_kelamin = cleanSpaces(jk[1])

  const alamat = block.match(
    /(?:^|\n|\s)Alamat\s*[:\-]?\s*([^\n]+?)(?=\s+(?:RT\s*\/?\s*RW|Kel|Kec|Agama|Status|\n|$))/i
  )
  if (alamat) out.alamat = cleanSpaces(alamat[1].replace(/^[:\-]\s*/, ''))

  const rtRw = block.match(/RT\s*\/?\s*RW\s*[:\-]?\s*(\d{1,3}\s*\/\s*\d{1,3})/i)
  if (rtRw) out.rt_rw = cleanSpaces(rtRw[1])

  const kel = block.match(
    /(?:Kel\s*\/?\s*Desa|Kelurahan|Desa)\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Kecamatan|Kec\b|Agama|Status|Pekerjaan|\n|$))/i
  )
  if (kel) out.kelurahan_desa = cleanSpaces(kel[1].replace(/^[:\-]\s*/, ''))

  const kec = block.match(
    /(?:Kecamatan|Kec)\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Agama|Status|Pekerjaan|Kewarganegaraan|Kabupaten|Kota|\n|$))/i
  )
  if (kec) out.kecamatan = cleanSpaces(kec[1].replace(/^[:\-]\s*/, ''))

  const kab = block.match(
    /\b(?:KOTA|KABUPATEN|KAB\.?)\s+([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:\d{16}|NIK|Nama|Provinsi|Kode\s*Pos|\n|$))/i
  )
  if (kab) {
    const prefix = /^KAB/i.test(kab[0].trim()) ? 'Kabupaten' : 'Kota'
    out.kabupaten_kota = cleanSpaces(`${prefix} ${kab[1]}`)
  }

  const prov = block.match(
    /\bPROVINSI\s+([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:KOTA|KABUPATEN|Kode\s*Pos|\n|$))/i
  )
  if (prov) out.provinsi = cleanSpaces(prov[1])

  const kodePos = block.match(/\b(?:Kode\s*Pos\s*[:\-]?\s*)?(\d{5})\b/i)
  if (kodePos && !out.kode_pos) out.kode_pos = kodePos[1]

  const agama = block.match(
    /\bAgama\s*[:\-]?\s*(ISLAM|KRISTEN|KATOLIK|HINDU|BUDDHA|KONGHUCU)\b/i
  )
  if (agama) out.agama = cleanSpaces(agama[1])

  const kawin = block.match(
    /\bStatus\s*Perkawinan\s*[:\-]?\s*(BELUM KAWIN|KAWIN|CERAI HIDUP|CERAI MATI)\b/i
  )
  if (kawin) out.status_perkawinan = cleanSpaces(kawin[1])

  const kerja = block.match(
    /\bPekerjaan\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s/.-]+?)(?=\s+(?:Kewarganegaraan|Berlaku|\n|$))/i
  )
  if (kerja) out.pekerjaan = cleanSpaces(kerja[1].replace(/^[:\-]\s*/, ''))

  const wni = block.match(/\bKewarganegaraan\s*[:\-]?\s*(WNI|WNA)\b/i)
  if (wni) out.kewarganegaraan = cleanSpaces(wni[1])
}

function extractFromNpwpBlock(block: string, out: Record<string, string>) {
  const npwpFormatted = block.match(/\b(\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3})\b/)
  const npwp16 = block.match(/(?:NPWP|NIK\s*\/\s*NPWP)\s*[:\-]?\s*(\d{16})\b/i)
  if (npwpFormatted) {
    out.npwp = npwpFormatted[1]
  } else if (npwp16) {
    out.npwp = npwp16[1]
  }

  const kpp = block.match(
    /(KPP\s+(?:PRATAMA|MADYA)\s+[A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:\d{2}\.\d{3}|\d{16}|Tanggal|\n|$))/i
  )
  if (kpp) out.kpp_terdaftar = cleanSpaces(kpp[1])

  const tglDaftar = block.match(
    /Tanggal\s*Terdaftar\s*[:\-]?\s*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i
  )
  if (tglDaftar) out.tanggal_terdaftar_npwp = cleanSpaces(tglDaftar[1])

  const nik = block.match(/\b(\d{16})\b/)
  if (nik && !out.nik) out.nik = nik[1]
}

function extractFromIjazahBlock(block: string, out: Record<string, string>) {
  out.edu_no_1 = out.edu_no_1 || '1'

  const noIjazah = block.match(
    /(?:Nomor\s*Ijazah|No\.?\s*Ijazah|Nomor\s*Keputusan|PIN)\s*[:\-]?\s*([A-Z0-9./-]{5,})/i
  )
  if (noIjazah) out.pendidikan_no_ijazah_1 = cleanSpaces(noIjazah[1])

  const noSeri = block.match(/(?:Nomor\s*Seri|No\.?\s*Seri)\s*[:\-]?\s*([A-Z0-9./-]+)/i)
  if (noSeri) out.no_seri_ijazah_1 = cleanSpaces(noSeri[1])

  const univ = block.match(
    /\b((?:UNIVERSITAS|INSTITUT|SEKOLAH\s+TINGGI|POLITEKNIK)\s+[A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Keputusan|Nomor|Program|Fakultas|NIM|\n|$))/i
  )
  if (univ) {
    out.pendidikan_institusi_1 = cleanSpaces(univ[1])
    out.pendidikan_jenjang_1 = out.pendidikan_jenjang_1 || 'S1'
  }

  const nim = block.match(/(?:Nomor\s*Induk\s*Mahasiswa|NIM)\s*[:\-]?\s*([A-Z0-9.-]+)/i)
  if (nim) out.nim_1 = cleanSpaces(nim[1])

  const tahunMasuk = block.match(/(?:Tahun\s*Masuk|Angkatan)\s*[:\-]?\s*(\d{4})/i)
  if (tahunMasuk) out.pendidikan_tahun_masuk_1 = cleanSpaces(tahunMasuk[1])

  const tglLulus = block.match(
    /(?:dinyatakan\s+lulus\s+(?:pada\s+)?tanggal|Tanggal\s+Lulus)\s*[:\-]?\s*([^\n]+?)(?=\s+(?:dan\s+memenuhi|Program|Nomor|\n|$))/i
  )
  if (tglLulus) out.pendidikan_tanggal_lulus_1 = cleanSpaces(tglLulus[1])

  const prodi = block.match(
    /Program\s*Studi\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s.-]+?)(?=\s+(?:Kepada|Diberikan|Gelar|Nomor|\n|$))/i
  )
  if (prodi) out.pendidikan_jurusan_1 = cleanSpaces(prodi[1])

  const gelar = block.match(
    /gelar\s+((?:Sarjana|Magister|Doktor|Ahli\s+Madya)\s+[A-ZÀ-Ža-zà-ž\s.()0-9-]+?)(?=\s+(?:beserta|Nomor|Diberikan|\n|$))/i
  )
  if (gelar) {
    const fixedGelar = balanceParentheses(
      cleanSpaces(gelar[1])
        .replace(/Sarjana\s+Teknik\s*\(5\.1\.\)/i, 'Sarjana Teknik (S.T.)')
        .replace(/\s*\)\s*$/, '')
    )
    out.gelar_akademik_1 = fixedGelar
  }

  const tglIjazah = block.match(
    /(?:Diberikan\s+di\s+[^\n.]+(?:\.)?|Ditetapkan\s+di\s+[^\n.]+(?:\.)?)/i
  )
  if (tglIjazah) out.tanggal_ijazah_1 = cleanSpaces(tglIjazah[0])

  // Tangkap nama pejabat setelah jabatan eksplisit & cegah potongan OCR acak
  const pejabatIjazah = block.match(
    /(?:Rektor|Dekan\s+Fakultas\s+[A-ZÀ-Ža-zà-ž\s]+|Ketua\s+Sekolah\s+Tinggi\s+[A-ZÀ-Ža-zà-ž\s]+|Direktur\s+Politeknik\s+[A-ZÀ-Ža-zà-ž\s]+)\s*[:\n-]\s*([A-ZÀ-Ž][A-Za-zà-ž.'-]+(?:\s+[A-ZÀ-Ža-zà-ž.'-]+){1,5})(?=\s+(?:NIP|NIDN|Ditetapkan|Diberikan|\n|$))/
  )
  if (pejabatIjazah) {
    const candidate = cleanSpaces(pejabatIjazah[1])
    if (!/^[A-Z]{2,}\s+[A-Z]{2,}$/.test(candidate)) {
      out.pejabat_ijazah_1 = candidate
    }
  }
}

function extractFromSkkBlock(block: string, out: Record<string, string>) {
  const noSert = block.match(
    /(?:Nomor\s*Sertifikat(?:\s*\/\s*Certificate\s*Number)?|Nomor\s*Registrasi)\s*[:\-]?\s*([0-9.\s]{12,}?)(?=\s+(?:Dengan\s+ini|This\s+certifies|Klasifikasi|Subklasifikasi|\n|$))/i
  )
  if (noSert) out.skk_nomor_1 = cleanSpaces(noSert[1])

  const klas = block.match(
    /\bKlasifikasi\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Classification|Subklasifikasi|\n|$))/i
  )
  if (klas) out.skk_klasifikasi_1 = cleanSpaces(klas[1])

  const subklas = block.match(
    /\bSubklasifikasi\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Subclassification|Kualifikasi|\n|$))/i
  )
  if (subklas) out.skk_bidang_1 = cleanSpaces(subklas[1])

  const kual = block.match(
    /\bKualifikasi\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Qualification|Jenjang|\n|$))/i
  )
  if (kual) out.skk_kualifikasi_1 = cleanSpaces(kual[1])

  const jenjang = block.match(
    /\bJenjang\s*[:\-]?\s*([0-9]+\s*\([^)]+\)|[A-ZÀ-Ž0-9\s()-]+?)(?=\s+(?:Level|Okupasi|\n|$))/i
  )
  if (jenjang) out.skk_jenjang_1 = cleanSpaces(jenjang[1])

  const okupasi = block.match(
    /(?:\bOkupasi|Kualifikasi\s*\/\s*Kompetensi)\s*[:\-]?\s*([A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:Occupation|Sertifikat|Ditetapkan|Lembaga|\n|$))/i
  )
  if (okupasi) {
    const val = cleanSpaces(okupasi[1])
    out.skk_okupasi_1 = val
    if (!out.jabatan) out.jabatan = val
  }

  const lsp = block.match(
    /\b(Lembaga\s+Sertifikasi\s+Profesi\s+[A-ZÀ-Ža-zà-ž\s]+?)(?=\s+(?:AsTI\s+Professional|CONSTRUCTION\s+SERVICES|Ditetapkan|\n|$))/i
  )
  if (lsp) out.skk_lembaga_1 = cleanSpaces(lsp[1])

  const tglTerbitSkk = block.match(
    /(?:Ditetapkan\s+di\s+[A-ZÀ-Ža-zà-ž\s]+?,?\s*(?:pada\s+)?tanggal\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}|Tanggal\s+Ditetapkan\s*[:\-]?\s*\d{1,2}\s+[A-Za-z]+\s+\d{4})/i
  )
  if (tglTerbitSkk) out.skk_tanggal_terbit_1 = cleanSpaces(tglTerbitSkk[0])

  const berlaku = block.match(/Sertifikat\s+ini\s+berlaku\s+untuk\s+\d+\s*\([^)]+\)\s*tahun/i)
  if (berlaku) {
    out.skk_masa_berlaku_1 = cleanSpaces(berlaku[0])
  }

  // Batasi agar tidak menyerap lembaga/LPJK/teks bahasa Inggris/kalimat "Ditetapkan di"
  const ketuaLsp = block.match(
    /(?:Ketua\s+LSP|Ketua\s+Komite|Direktur\s+Eksekutif)\s*[:\-]?\s*([A-ZÀ-Ž][A-Za-zà-ž.'-]+(?:\s+[A-ZÀ-Ža-zà-ž.'-]+){1,4})(?=\s+(?:LEMBAGA|CONSTRUCTION|BADAN|Ditetapkan|Chairman|\n|$))/
  )
  if (ketuaLsp) out.skk_pejabat_1 = cleanSpaces(ketuaLsp[1])
}

export async function parsePdfFileToPlaceholders(file: File): Promise<Record<string, string>> {
  const buffer = await file.arrayBuffer()
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise
  const worker = await createWorker('ind+eng')

  const buckets: Record<DetectedDocType, string[]> = {
    ktp: [],
    npwp: [],
    ijazah: [],
    skk: [],
    unknown: [],
  }

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum)
      const textContent = await page.getTextContent()
      let pageText = textContent.items
        .map((item: unknown) => {
          if (typeof item === 'object' && item !== null && 'str' in item) {
            return String((item as { str?: unknown }).str ?? '')
          }
          return ''
        })
        .join(' ')
        .trim()

      if (pageText.length < 40) {
        const viewport = page.getViewport({ scale: 2 })
        const canvas = document.createElement('canvas')
        canvas.width = viewport.width
        canvas.height = viewport.height
        const ctx = canvas.getContext('2d')
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise
          const { data } = await worker.recognize(canvas)
          pageText = data.text
        }
      }

      const docType = detectPageDocType(pageText)
      buckets[docType].push(pageText)
    }
  } finally {
    await worker.terminate()
  }

  const extracted: Record<string, string> = {}

  extractFromKtpBlock([...buckets.ktp, ...buckets.unknown].join('\n\n'), extracted)
  extractFromNpwpBlock([...buckets.npwp, ...buckets.unknown].join('\n\n'), extracted)
  extractFromIjazahBlock([...buckets.ijazah, ...buckets.unknown].join('\n\n'), extracted)
  extractFromSkkBlock([...buckets.skk, ...buckets.unknown].join('\n\n'), extracted)

  if (extracted.nama) {
    extracted.nama = extracted.nama.replace(/^Data\s+/i, '').trim()
  }

  const alamatParts = [
    extracted.alamat,
    extracted.rt_rw ? `RT/RW ${extracted.rt_rw}` : '',
    extracted.kelurahan_desa ? `Kel. ${extracted.kelurahan_desa}` : '',
    extracted.kecamatan ? `Kec. ${extracted.kecamatan}` : '',
    extracted.kabupaten_kota,
    extracted.provinsi,
  ].filter(Boolean)
  if (alamatParts.length > 0 && !extracted.alamat_lengkap) {
    extracted.alamat_lengkap = alamatParts.join(', ')
  }

  return extracted
}

function readStoredEmployees(): ExtendedEmployee[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_EMPLOYEES_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    return parsed.map((item: ExtendedEmployee, idx: number) => ({
      ...item,
      kodeUnik: item.kodeUnik || item.placeholders?.kode_unik || `TA-${200000 + idx}`,
      placeholders: createEmptyPlaceholderMap({
        ...(item.placeholders ?? {}),
        nama: item.placeholders?.nama ?? item.nama ?? '',
        nip: item.placeholders?.nip ?? item.nip ?? '',
        jabatan: item.placeholders?.jabatan ?? item.jabatan ?? '',
        unit: item.placeholders?.unit ?? item.unit ?? '',
        status_pegawai: item.placeholders?.status_pegawai ?? item.status ?? 'Aktif',
      }),
    }))
  } catch {
    return null
  }
}

function writeStoredEmployees(items: ExtendedEmployee[]): void {
  try {
    localStorage.setItem(STORAGE_EMPLOYEES_KEY, JSON.stringify(items))
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}

interface Props {
  active: boolean
  employees: Employee[]
  session?: AuthSession | null
  onAdd: (e: NewEmployee) => void
  onUpdate?: (e: Employee) => void
  onDelete: (id: number) => void
}

export default function PegawaiPage({
  active,
  employees,
  session,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const canCrud = session?.role === 'admin' || session?.role === 'dev'

  const masterTemplateUrl = useMemo(() => {
    const entries = Object.entries(BUNDLED_DOCX_URLS)
    const specific = entries.find(([path]) =>
      /Template_Master_Data_Tenaga_Ahli_Referensi\.docx$/i.test(path)
    )
    if (specific) return specific[1]
    const anyMaster = entries.find(([path]) => /master|pegawai|tenaga.?ahli/i.test(path))
    return anyMaster ? anyMaster[1] : entries[0]?.[1] ?? ''
  }, [])

  const [records, setRecords] = useState<ExtendedEmployee[]>(() => {
    const stored = readStoredEmployees()
    if (stored && stored.length > 0) return stored
    if (employees.length > 0) {
      return employees.map((emp, idx) =>
        toEmployeeFromPlaceholders(
          emp.id,
          {
            kode_unik: `TA-${300000 + idx}`,
            nama: emp.nama,
            nip: emp.nip,
            jabatan: emp.jabatan,
            unit: emp.unit,
            status_pegawai: emp.status,
          },
          `TA-${300000 + idx}`
        )
      )
    }
    return DUMMY_EMPLOYEES
  })

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('Semua')
  const [activeGroup, setActiveGroup] = useState<string>('Semua')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [draftPlaceholders, setDraftPlaceholders] = useState<Record<string, string>>(() =>
    createEmptyPlaceholderMap()
  )
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [isExportingId, setIsExportingId] = useState<number | null>(null)
  const [isGeneratingNewDocx, setIsGeneratingNewDocx] = useState<boolean>(false)
  const [isReadingPdf, setIsReadingPdf] = useState<boolean>(false)

  const dialog = useRef<HTMLDialogElement>(null)
  const docxFileInputRef = useRef<HTMLInputElement>(null)
  const pdfToolbarInputRef = useRef<HTMLInputElement>(null)
  const pdfModalInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (records.length > 0) {
      writeStoredEmployees(records)
    }
  }, [records])

  const existingCodes = useMemo(() => {
    const set = new Set<string>()
    for (const r of records) {
      if (r.kodeUnik) set.add(r.kodeUnik)
      if (r.placeholders.kode_unik) set.add(r.placeholders.kode_unik)
    }
    return set
  }, [records])

  const q = query.trim().toLowerCase()
  const filteredList = useMemo(() => {
    return records.filter((e) => {
      const matchStatus = filter === 'Semua' || e.status === filter
      const searchable = [
        e.kodeUnik ?? '',
        e.nama,
        e.nip,
        e.jabatan,
        e.unit,
        e.skk ?? '',
        ...Object.values(e.placeholders),
      ]
        .join(' ')
        .toLowerCase()
      return matchStatus && searchable.includes(q)
    })
  }, [records, filter, q])

  const groupedFields = useMemo(() => {
    const groups: Record<string, typeof MASTER_PLACEHOLDER_FIELDS> = {}
    for (const f of MASTER_PLACEHOLDER_FIELDS) {
      if (activeGroup !== 'Semua' && f.group !== activeGroup) continue
      if (!groups[f.group]) groups[f.group] = []
      groups[f.group].push(f)
    }
    return Object.entries(groups)
  }, [activeGroup])

  const openCreateDialog = () => {
    if (!canCrud) return
    const uniqueCode = generateUniqueEmployeeCode(existingCodes)
    setEditingId(null)
    setActiveGroup('Semua')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        kode_unik: uniqueCode,
        status_pegawai: 'Aktif',
      })
    )
    dialog.current?.showModal()
  }

  const openEditDialog = (emp: ExtendedEmployee) => {
    if (!canCrud) return
    const code = emp.kodeUnik || emp.placeholders.kode_unik || generateUniqueEmployeeCode(existingCodes)
    setEditingId(emp.id)
    setActiveGroup('Semua')
    setDraftPlaceholders(
      createEmptyPlaceholderMap({
        ...emp.placeholders,
        kode_unik: code,
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      })
    )
    dialog.current?.showModal()
  }

  const closeDialog = () => {
    setEditingId(null)
    setDraftPlaceholders(createEmptyPlaceholderMap())
    dialog.current?.close()
  }

  const generateAndDownloadEmployeeDocx = async (emp: ExtendedEmployee): Promise<boolean> => {
    const sourceUrl = emp.templateUrl || masterTemplateUrl
    if (!sourceUrl) return false

    const tanggalPanjang = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })

    const data = buildData({
      proyek: undefined,
      tanggal: tanggalPanjang,
      nomor: emp.kodeUnik || emp.nip || '',
      customValues: {
        ...emp.placeholders,
        kode_unik: emp.kodeUnik || emp.placeholders.kode_unik || '',
        nama: emp.placeholders.nama || emp.nama,
        nip: emp.placeholders.nip || emp.nip,
        jabatan: emp.placeholders.jabatan || emp.jabatan,
        unit: emp.placeholders.unit || emp.unit,
        status_pegawai: emp.placeholders.status_pegawai || emp.status,
      },
    })

    const blob = await renderDocx(sourceUrl, data, 1)
    const fileName = sanitizeDocxFileName(
      emp.placeholders.nama || emp.nama,
      emp.kodeUnik || `TA-${emp.id}`
    )
    downloadBlob(blob, fileName)
    return true
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canCrud) return

    const uniqueCode =
      (draftPlaceholders.kode_unik || '').trim() || generateUniqueEmployeeCode(existingCodes)
    const normalizedPlaceholders = createEmptyPlaceholderMap({
      ...draftPlaceholders,
      kode_unik: uniqueCode,
    })

    if (editingId !== null) {
      const updatedEmp = toEmployeeFromPlaceholders(
        editingId,
        normalizedPlaceholders,
        uniqueCode,
        records.find((r) => r.id === editingId)?.templateUrl || masterTemplateUrl
      )
      setRecords((prev) => prev.map((item) => (item.id === editingId ? updatedEmp : item)))
      onUpdate?.({
        id: updatedEmp.id,
        nama: updatedEmp.nama,
        nip: updatedEmp.nip,
        jabatan: updatedEmp.jabatan,
        unit: updatedEmp.unit,
        status: updatedEmp.status,
      })
      setStatusMessage(
        `Data ${updatedEmp.nama} (${updatedEmp.kodeUnik}) berhasil disimpan (placeholder kosong tetap diizinkan).`
      )
      closeDialog()
      return
    }

    const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
    const createdEmp = toEmployeeFromPlaceholders(
      nextId,
      normalizedPlaceholders,
      uniqueCode,
      masterTemplateUrl
    )

    setRecords((prev) => [...prev, createdEmp])
    onAdd({
      nama: createdEmp.nama,
      nip: createdEmp.nip,
      jabatan: createdEmp.jabatan,
      unit: createdEmp.unit,
      status: createdEmp.status,
    })

    try {
      setIsGeneratingNewDocx(true)
      const exported = await generateAndDownloadEmployeeDocx(createdEmp)
      setStatusMessage(
        exported
          ? `Pegawai baru ditambahkan dengan kode unik ${createdEmp.kodeUnik} dan file .docx "${sanitizeDocxFileName(createdEmp.nama, createdEmp.kodeUnik || '')}" telah dibuat.`
          : `Pegawai baru ditambahkan dengan kode unik ${createdEmp.kodeUnik} (template .docx belum tersedia di folder).`
      )
    } catch {
      setStatusMessage(
        `Pegawai baru ditambahkan dengan kode unik ${createdEmp.kodeUnik}, namun gagal me-render file .docx otomatis.`
      )
    } finally {
      setIsGeneratingNewDocx(false)
      closeDialog()
    }
  }

  const remove = (emp: ExtendedEmployee) => {
    if (!canCrud) return
    if (confirm(`Hapus pegawai ${emp.nama} (${emp.kodeUnik || emp.id})?`)) {
      setRecords((prev) => prev.filter((item) => item.id !== emp.id))
      onDelete(emp.id)
      setStatusMessage(`Data ${emp.nama} dihapus dari daftar.`)
    }
  }

  const handleDownloadSingleDocx = async (emp: ExtendedEmployee) => {
    try {
      setIsExportingId(emp.id)
      const ok = await generateAndDownloadEmployeeDocx(emp)
      if (!ok) {
        alert('Template master .docx tidak ditemukan.')
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membuat file .docx')
    } finally {
      setIsExportingId(null)
    }
  }

  const handleImportDocxData = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      const buf = await file.arrayBuffer()
      const parsed = parseDocxBufferToPlaceholders(buf)
      const uniqueCode =
        (parsed.kode_unik || '').trim() || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.docx$/i, ''), uniqueCode)

      const importedEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...parsed,
          kode_unik: uniqueCode,
          nama: parsed.nama || fallbackName,
        },
        uniqueCode
      )

      setRecords((prev) => [...prev, importedEmp])
      setStatusMessage(
        `Berhasil membaca file "${file.name}" via PizZip dan menambah data ${importedEmp.nama} (${importedEmp.kodeUnik}).`
      )
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membaca file .docx')
    } finally {
      e.target.value = ''
    }
  }

  const handleImportPdfToList = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      setIsReadingPdf(true)
      const extracted = await parsePdfFileToPlaceholders(file)
      const uniqueCode =
        (extracted.kode_unik || '').trim() || generateUniqueEmployeeCode(existingCodes)
      const nextId = records.reduce((max, item) => Math.max(max, item.id), 100) + 1
      const fallbackName = cleanPersonName(file.name.replace(/\.pdf$/i, ''), uniqueCode)

      const importedEmp = toEmployeeFromPlaceholders(
        nextId,
        {
          ...extracted,
          kode_unik: uniqueCode,
          nama: extracted.nama || fallbackName,
          status_pegawai: extracted.status_pegawai || 'Aktif',
        },
        uniqueCode,
        masterTemplateUrl
      )

      setRecords((prev) => [...prev, importedEmp])
      setStatusMessage(
        `Berhasil mengekstrak PDF "${file.name}" ke data ${importedEmp.nama} (${importedEmp.kodeUnik}).`
      )
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal membaca file PDF')
    } finally {
      setIsReadingPdf(false)
      e.target.value = ''
    }
  }

  const handleAutoFillModalFromPdf = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      setIsReadingPdf(true)
      const extracted = await parsePdfFileToPlaceholders(file)
      setDraftPlaceholders((prev) => {
        const next = { ...prev }
        for (const [k, v] of Object.entries(extracted)) {
          if (v) {
            next[k] = v
          }
        }
        if (!next.kode_unik?.trim()) {
          next.kode_unik = generateUniqueEmployeeCode(existingCodes)
        }
        return next
      })
      setStatusMessage(`Auto-isi placeholder dari PDF "${file.name}" selesai. Silakan cek & simpan.`)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal mengekstrak file PDF')
    } finally {
      setIsReadingPdf(false)
      e.target.value = ''
    }
  }

  const handleRestoreDummyData = () => {
    if (!canCrud) return
    setRecords(DUMMY_EMPLOYEES)
    writeStoredEmployees(DUMMY_EMPLOYEES)
    setStatusMessage('Data awal tenaga ahli dipulihkan.')
  }

  const setPlaceholderValue = (key: string, value: string) => {
    setDraftPlaceholders((prev) => ({
      ...prev,
      [key]: value,
    }))
  }

  return (
    <section id="pegawai" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Data Pegawai</h1>
          <div className="sub">
            Menampilkan data tenaga ahli berbasis template .docx master · Baca .docx &amp; PDF · Kode
            unik otomatis &amp; generate .docx per nama.
            {!canCrud && ' (Mode baca saja — CRUD khusus role Admin & Dev)'}
          </div>
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={docxFileInputRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={handleImportDocxData}
          />
          <input
            ref={pdfToolbarInputRef}
            type="file"
            accept=".pdf,application/pdf"
            style={{ display: 'none' }}
            onChange={handleImportPdfToList}
          />

          <button
            type="button"
            className="btn o"
            onClick={() => docxFileInputRef.current?.click()}
          >
            Baca File .docx
          </button>

          {canCrud && (
            <>
              <button
                type="button"
                className="btn o"
                onClick={() => pdfToolbarInputRef.current?.click()}
                disabled={isReadingPdf}
              >
                {isReadingPdf ? 'Membaca PDF...' : 'Baca File PDF'}
              </button>
              <button type="button" className="btn o" onClick={handleRestoreDummyData}>
                Muat Data Awal
              </button>
              <button
                type="button"
                className="btn"
                onClick={openCreateDialog}
                disabled={isGeneratingNewDocx}
              >
                {isGeneratingNewDocx ? 'Membuat .docx...' : '+ Tambah Pegawai'}
              </button>
            </>
          )}
        </div>
      </div>

      {statusMessage && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            marginBottom: 12,
            fontSize: 12.5,
            background: 'rgba(16, 185, 129, 0.1)',
            border: '1px solid rgba(16, 185, 129, 0.4)',
          }}
        >
          {statusMessage}
        </div>
      )}

      <div className="row">
        <div style={{ flex: 1, minWidth: 220 }}>
          <input
            type="search"
            aria-label="Cari pegawai"
            placeholder="Cari kode unik, nama, NIP, NIK, jabatan, unit, atau SKK..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="row">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className={`btn ${f === filter ? 'on' : 'o'}`}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="card scroll">
        <table>
          <thead>
            <tr>
              <th>Kode Unik</th>
              <th>Nama</th>
              <th>NIP</th>
              <th>Jabatan</th>
              <th>Unit</th>
              <th>SKK / Kualifikasi</th>
              <th>Status</th>
              <th style={{ textAlign: 'right' }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {filteredList.length === 0 && (
              <tr>
                <td colSpan={8}>Tidak ada data.</td>
              </tr>
            )}
            {filteredList.map((e) => (
              <tr key={e.id}>
                <td>
                  <code style={{ fontSize: 12 }}>{e.kodeUnik || '-'}</code>
                </td>
                <td>
                  <span className="av">{initials(e.nama)}</span>
                  {e.nama}
                </td>
                <td>{e.nip}</td>
                <td>{e.jabatan}</td>
                <td>{e.unit}</td>
                <td>{e.skk || '-'}</td>
                <td>
                  <Badge status={e.status} />
                </td>
                <td style={{ textAlign: 'right' }}>
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="btn o"
                      onClick={() => handleDownloadSingleDocx(e)}
                      disabled={isExportingId === e.id}
                    >
                      {isExportingId === e.id ? '...' : 'Unduh .docx'}
                    </button>
                    {canCrud && (
                      <>
                        <button
                          type="button"
                          className="btn o"
                          aria-label={`Edit ${e.nama}`}
                          onClick={() => openEditDialog(e)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn o"
                          aria-label={`Hapus ${e.nama}`}
                          onClick={() => remove(e)}
                        >
                          Hapus
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="sub">
        Menampilkan {filteredList.length} dari {records.length} data tenaga ahli
      </div>

      {canCrud && (
        <dialog ref={dialog} style={{ maxWidth: 760, width: '95vw' }}>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <input
              ref={pdfModalInputRef}
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              onChange={handleAutoFillModalFromPdf}
            />

            <div
              className="row"
              style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
            >
              <div>
                <b style={{ fontSize: 16 }}>
                  {editingId !== null
                    ? 'Edit Seluruh Placeholder Tenaga Ahli'
                    : 'Tambah Tenaga Ahli & Generate .docx'}
                </b>
                <div style={{ fontSize: 12, color: 'var(--mut)', marginTop: 2 }}>
                  Boleh disimpan meskipun ada placeholder yang dikosongkan. Kode unik:{' '}
                  <code>{draftPlaceholders.kode_unik || '-'}</code>
                </div>
              </div>

              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => pdfModalInputRef.current?.click()}
                  disabled={isReadingPdf}
                >
                  {isReadingPdf ? 'Ekstrak PDF...' : 'Auto-Isi dari PDF'}
                </button>
                <button
                  type="button"
                  className="btn o"
                  onClick={() =>
                    setPlaceholderValue('kode_unik', generateUniqueEmployeeCode(existingCodes))
                  }
                >
                  Acak Kode Unik
                </button>
              </div>
            </div>

            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {[
                'Semua',
                'Identitas & Pajak',
                'Alamat & Domisili',
                'Pendidikan (_1)',
                'Sertifikasi SKK (_1)',
                'Pengalaman Proyek (_1)',
                'Kepegawaian & Pengesahan',
              ].map((grp) => (
                <button
                  key={grp}
                  type="button"
                  className={`btn ${activeGroup === grp ? 'on' : 'o'}`}
                  style={{ padding: '4px 9px', fontSize: 11.5, minHeight: 'auto' }}
                  onClick={() => setActiveGroup(grp)}
                >
                  {grp}
                </button>
              ))}
            </div>

            <div
              style={{
                maxHeight: '55vh',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                paddingRight: 4,
              }}
            >
              {groupedFields.map(([groupName, fields]) => (
                <div
                  key={groupName}
                  style={{
                    border: '1px solid var(--bd)',
                    borderRadius: 10,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <b style={{ fontSize: 12.5 }}>{groupName}</b>
                  <div className="grid2" style={{ gap: 8 }}>
                    {fields.map((f) => {
                      const val = draftPlaceholders[f.key] ?? ''
                      if (f.key === 'status_pegawai') {
                        return (
                          <div key={f.key}>
                            <label htmlFor={`ph-${f.key}`} style={{ fontSize: 11.5 }}>
                              {f.label} <code>{`{${f.key}}`}</code>
                            </label>
                            <select
                              id={`ph-${f.key}`}
                              value={val || 'Aktif'}
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
                            >
                              {STATUSES.map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          </div>
                        )
                      }

                      return (
                        <div
                          key={f.key}
                          style={f.multiline ? { gridColumn: '1 / -1' } : undefined}
                        >
                          <label htmlFor={`ph-${f.key}`} style={{ fontSize: 11.5 }}>
                            {f.label} <code>{`{${f.key}}`}</code>
                          </label>
                          {f.multiline ? (
                            <textarea
                              id={`ph-${f.key}`}
                              rows={2}
                              placeholder={`Opsional: {${f.key}}`}
                              value={val}
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
                            />
                          ) : (
                            <input
                              id={`ph-${f.key}`}
                              placeholder={`Opsional: {${f.key}}`}
                              value={val}
                              onChange={(e) => setPlaceholderValue(f.key, e.target.value)}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn o" onClick={closeDialog}>
                Batal
              </button>
              <button type="submit" className="btn">
                {editingId !== null ? 'Simpan Perubahan' : 'Simpan & Buat File .docx'}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  )
}