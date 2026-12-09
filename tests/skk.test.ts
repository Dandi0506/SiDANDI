import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extractWilayahFromText } from '../src/skkExtractor.ts'
import {
  buildCumulativeSkkReference,
  hitungDurasiPeriode,
} from '../src/skkCumulativeMapper.ts'

describe('extractWilayahFromText — normalisasi Kabupaten & Kota', () => {
  it('menormalisasi singkatan Kab / Kab. menjadi Kabupaten dan mempertahankan Kota', () => {
    const cases: Array<[string, string]> = [
      [
        '2020 Survey untuk Penguatan Database Jembatan Wilayah III Kab Kuningan',
        'Kabupaten Kuningan',
      ],
      [
        '2021 Desain Penguatan Database Kondisi Jalan dan Jembatan Kota Bogor Paket 2',
        'Kota Bogor',
      ],
      [
        '2023 Jasa Konsultansi Perencanaan Teknis Pembangunan Jalan dan Jembatan Paket 2, Kabupaten Purwakarta',
        'Kabupaten Purwakarta',
      ],
      [
        '2023 Konsultan Perencanaan Rehabilitasi TPT di Kelurahan Tegallega Kecamatan Bogor Tengah, Kota Bogor',
        'Kota Bogor',
      ],
      [
        '2024 Penyusunan DED Pembangunan, Rekonstruksi, dan atau Rehabilitasi Jalan dan Bangunan Pelengkap Jalan Paket 1 Kab. Bogor (Wilayah Barat)',
        'Kabupaten Bogor',
      ],
      [
        '2024 Perencanaan Pemb. Jalan dan Jembatan Sikan Tumpung Laung Kab. Barito Utara',
        'Kabupaten Barito Utara',
      ],
    ]

    for (const [input, expected] of cases) {
      assert.equal(extractWilayahFromText(input), expected)
    }
  })

  it('mengekstrak Provinsi jika judul memuat nama provinsi tanpa Kabupaten/Kota', () => {
    assert.equal(
      extractWilayahFromText('PR-02 Perencanaan Teknis Penanganan Longsoran Provinsi Sumatera Selatan'),
      'Provinsi Sumatera Selatan'
    )
    assert.equal(
      extractWilayahFromText('Manajemen Pembangunan Dinding Penahan Tanah BPK RI Perwakilan Provinsi Papua'),
      'Provinsi Papua'
    )
  })

  it('mengembalikan string kosong jika judul tidak memuat Kabupaten/Kota/Provinsi', () => {
    assert.equal(extractWilayahFromText('2024 Penyusunan DED Jalan Nasional'), '')
  })
})

describe('hitungDurasiPeriode — format s/d, s.d., sampai dengan, dan numerik', () => {
  it('menghitung jumlah hari inklusif secara konsisten untuk seluruh variasi pemisah', () => {
    const formats = [
      '28 Agustus 2020 s/d 10 November 2020',
      '28 Agustus 2020 s/d. 10 November 2020',
      '28 Agustus 2020 s.d. 10 November 2020',
      '28 Agustus 2020 s.d 10 November 2020',
      '28 Agustus 2020 sampai dengan 10 November 2020',
      'terhitung sejak 28 Agustus 2020 sampai dengan tanggal 10 Nopember 2020',
      '28-08-2020 s/d 10-11-2020',
      '28/08/2020 s.d. 10/11/2020',
      '28 Agustus s/d 10 November 2020',
    ]

    for (const periode of formats) {
      const res = hitungDurasiPeriode(periode)
      assert.equal(res.days, 75, `Gagal pada format: ${periode}`)
    }
  })

  it('menghitung rentang dalam bulan yang sama dan format tahun tunggal', () => {
    assert.equal(hitungDurasiPeriode('05 - 20 Mei 2023').days, 16)
    assert.equal(hitungDurasiPeriode('15 Maret 2023 s/d 13 Mei 2023').days, 60)
    assert.equal(hitungDurasiPeriode('2021').days, 365)
  })

  it('mengembalikan 0 hari untuk input kosong atau tanggal terbalik', () => {
    assert.equal(hitungDurasiPeriode('').days, 0)
    assert.equal(hitungDurasiPeriode('20 Mei 2023 s/d 05 Mei 2023').days, 0)
  })
})

describe('buildCumulativeSkkReference — interval merging anti-overlap & status hari/tahun', () => {
  it('mengurutkan kronologis, menggabungkan periode tumpang tindih, dan memprioritaskan lokasi dari judul', () => {
    const result = buildCumulativeSkkReference([
      {
        nama: 'Kharan Parisyi Subagja, S.T.',
        jabatan: 'Site Engineer',
        periode: '06 November 2024 s/d 05 Desember 2024',
        namaProyek: '2024 Penyusunan DED Jalan Paket 1 Kab. Bogor',
        lokasiProyek: 'Cibinong',
        sumberFile: '2024 Penyusunan DED Jalan Paket 1 Kab. Bogor.docx',
      },
      {
        nama: 'Kharan Parisyi Subagja, S.T.',
        jabatan: 'Ahli Teknik Jembatan',
        periode: '25 September 2024 s/d 23 November 2024',
        namaProyek: '2024 Perencanaan Pemb. Jalan dan Jembatan Kab. Barito Utara',
        lokasiProyek: 'Muara Teweh',
        sumberFile: '2024 Perencanaan Pemb. Jalan dan Jembatan Kab. Barito Utara.docx',
      },
    ])

    // Urutan kronologis: 25 Sep 2024 lebih dulu daripada 06 Nov 2024
    assert.equal(result.placeholders.nama_proyek_1, '2024 Perencanaan Pemb. Jalan dan Jembatan Kab. Barito Utara')
    assert.equal(result.placeholders.lokasi_proyek_1, 'Kabupaten Barito Utara')
    assert.equal(result.placeholders.nama_proyek_2, '2024 Penyusunan DED Jalan Paket 1 Kab. Bogor')
    assert.equal(result.placeholders.lokasi_proyek_2, 'Kabupaten Bogor')

    // Mentah: 60 + 30 = 90 hari; Efektif (25 Sep..05 Des 2024): 72 hari (18 hari overlap tidak dihitung ganda)
    assert.equal(result.totalHari, 90)
    assert.equal(result.totalHariEfektif, 72)
    assert.equal(result.minHari, 1460)
    assert.equal(result.memenuhiMinimal4Tahun, false)
    assert.equal(result.kekuranganHari, 1388)
    assert.match(result.placeholders.status_referensi, /Kurang 1388 hari \/ .+ tahun/)
  })

  it('menandai Memenuhi jika hari efektif >= 1460 hari (4 tahun)', () => {
    const result = buildCumulativeSkkReference([
      {
        nama: 'Tenaga Ahli Senior',
        jabatan: 'Team Leader',
        periode: '01 Januari 2020 s/d 31 Desember 2023',
        namaProyek: '2020-2023 Konsultan Manajemen Konstruksi Kota Bandung',
        sumberFile: 'proyek-4-tahun.docx',
      },
    ])

    assert.equal(result.totalHariEfektif, 1461)
    assert.equal(result.memenuhiMinimal4Tahun, true)
    assert.equal(result.kekuranganHari, 0)
    assert.equal(result.placeholders.status_referensi, 'Memenuhi (>= 1460 hari / 4 tahun)')
  })

  it('tidak memasukkan nama tenaga ahli atau jabatan dari nama file ke nama_proyek saat fallback', () => {
    const result = buildCumulativeSkkReference([
      {
        nama: 'Kharan Parisyi Subagja, S.T.',
        jabatan: 'Ahli Teknik Jalan',
        periode: '28 Agustus 2020 s/d 10 November 2020',
        namaProyek: '',
        sumberFile:
          '2020 Survey untuk Penguatan Database Jembatan Wilayah III Kab Kuningan - Kharan Parisyi Subagja, S.T. - Ahli Teknik Jalan.docx',
      },
    ])

    assert.equal(
      result.placeholders.nama_proyek_1,
      '2020 Survey untuk Penguatan Database Jembatan Wilayah III Kab Kuningan'
    )
  })
})
