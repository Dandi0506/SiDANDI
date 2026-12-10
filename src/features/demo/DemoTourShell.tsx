import { useEffect, useMemo, useState } from 'react'
import {
  AUTOFILL_SAMPLE_EMPLOYEE,
  DEMO_COMPANY_NAME,
  DEMO_MONTHLY_CHART,
  DEMO_PROJECTS,
  DEMO_SKK_ROWS,
  DEMO_TOUR_STEPS,
  INITIAL_DEMO_ARCHIVES,
  INITIAL_DEMO_EMPLOYEES,
  type DemoArchiveDoc,
  type DemoEmployee,
  type DemoSectionId,
  type DemoSkkRow,
} from './demoData'

interface DemoTourShellProps {
  onExitDemo: () => void
}

const NAV_ITEMS: Array<{ id: DemoSectionId; label: string; group: string }> = [
  { id: 'dashboard', label: 'Dashboard', group: 'Ringkasan' },
  { id: 'pegawai', label: 'Tenaga Ahli', group: 'Data Master' },
  { id: 'proyek', label: 'Data Proyek', group: 'Data Master' },
  { id: 'cv', label: 'Templatizer & CV', group: 'Buat Dokumen' },
  { id: 'referensi', label: 'Referensi & Bundle', group: 'Buat Dokumen' },
  { id: 'arsip', label: 'Arsip Digital', group: 'Penyimpanan' },
]

function getCurrentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

export default function DemoTourShell({ onExitDemo }: DemoTourShellProps) {
  const [section, setSection] = useState<DemoSectionId>('dashboard')
  const [tourOpen, setTourOpen] = useState(true)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getCurrentTheme())

  // Interactive sandbox states (100% client-side, zero API calls)
  const [employees, setEmployees] = useState<DemoEmployee[]>(INITIAL_DEMO_EMPLOYEES)
  const [empQuery, setEmpQuery] = useState('')
  const [autoFillBusy, setAutoFillBusy] = useState(false)
  const [autoFillDone, setAutoFillDone] = useState(false)

  const [projQuery, setProjQuery] = useState('')
  const [projStatus, setProjStatus] = useState<'Semua' | 'Aktif' | 'Selesai'>('Semua')

  const [selectedEmpId, setSelectedEmpId] = useState<string>(INITIAL_DEMO_EMPLOYEES[0].id)
  const [showPlaceholders, setShowPlaceholders] = useState(false)
  const [batchGenerated, setBatchGenerated] = useState(false)

  const [skkRows, setSkkRows] = useState<DemoSkkRow[]>(DEMO_SKK_ROWS)
  const [bundleReady, setBundleReady] = useState(false)

  const [archives, setArchives] = useState<DemoArchiveDoc[]>(INITIAL_DEMO_ARCHIVES)
  const [archiveFilter, setArchiveFilter] = useState<'Semua' | DemoArchiveDoc['kategori']>('Semua')
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>(INITIAL_DEMO_ARCHIVES[0].id)

  const activeStepIndex = useMemo(
    () => Math.max(0, DEMO_TOUR_STEPS.findIndex((s) => s.id === section)),
    [section]
  )
  const activeStep = DEMO_TOUR_STEPS[activeStepIndex] || DEMO_TOUR_STEPS[0]

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && tourOpen) {
        setTourOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tourOpen])

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.setAttribute('data-theme', next)
    try {
      localStorage.setItem('sidandi_theme', next)
    } catch {
      // Abaikan
    }
  }

  const handleSimulateAutoFill = () => {
    if (autoFillBusy || autoFillDone) return
    setAutoFillBusy(true)
    window.setTimeout(() => {
      setEmployees((prev) =>
        prev.some((e) => e.id === AUTOFILL_SAMPLE_EMPLOYEE.id)
          ? prev
          : [AUTOFILL_SAMPLE_EMPLOYEE, ...prev]
      )
      setAutoFillBusy(false)
      setAutoFillDone(true)
    }, 550)
  }

  const filteredEmployees = useMemo(() => {
    const q = empQuery.trim().toLowerCase()
    if (!q) return employees
    return employees.filter(
      (e) =>
        e.nama.toLowerCase().includes(q) ||
        e.jabatan.toLowerCase().includes(q) ||
        e.keahlian.toLowerCase().includes(q)
    )
  }, [employees, empQuery])

  const filteredProjects = useMemo(() => {
    const q = projQuery.trim().toLowerCase()
    return DEMO_PROJECTS.filter((p) => {
      if (projStatus !== 'Semua' && p.status !== projStatus) return false
      if (!q) return true
      return (
        p.nama.toLowerCase().includes(q) ||
        p.kode.toLowerCase().includes(q) ||
        p.penggunaJasa.toLowerCase().includes(q) ||
        p.lokasi.toLowerCase().includes(q)
      )
    })
  }, [projQuery, projStatus])

  const selectedEmp = useMemo(
    () => employees.find((e) => e.id === selectedEmpId) || employees[0],
    [employees, selectedEmpId]
  )

  const totalEffectiveDays = useMemo(
    () => skkRows.reduce((acc, row) => acc + row.hariEfektif, 0),
    [skkRows]
  )
  const totalEffectiveYears = (totalEffectiveDays / 365).toFixed(2)

  const filteredArchives = useMemo(() => {
    if (archiveFilter === 'Semua') return archives
    return archives.filter((a) => a.kategori === archiveFilter)
  }, [archives, archiveFilter])

  const selectedArchive = useMemo(
    () => archives.find((a) => a.id === selectedArchiveId) || filteredArchives[0] || archives[0],
    [archives, filteredArchives, selectedArchiveId]
  )

  const handleApproveArchive = (id: string) => {
    setArchives((prev) =>
      prev.map((doc) => (doc.id === id ? { ...doc, status: 'Disetujui' } : doc))
    )
  }

  const goStep = (idx: number) => {
    const target = DEMO_TOUR_STEPS[idx]
    if (target) setSection(target.id)
  }

  return (
    <div className="demo-root">
      <header className="demo-banner">
        <div className="demo-banner-left">
          <span className="demo-pill">Mode Demo</span>
          <span className="demo-banner-text">
            <b>{DEMO_COMPANY_NAME}</b> · Data simulasi interaktif (tidak tersimpan ke server)
          </span>
        </div>
        <div className="demo-banner-actions">
          <button
            type="button"
            className="btn o demo-btn-sm"
            onClick={() => setTourOpen((prev) => !prev)}
          >
            {tourOpen ? 'Sembunyikan Panduan' : 'Buka Panduan Tur'}
          </button>
          <button
            type="button"
            className="btn o demo-btn-sm"
            onClick={toggleTheme}
            title="Ganti tema terang/gelap"
          >
            {theme === 'dark' ? 'Tema Terang' : 'Tema Gelap'}
          </button>
          <button type="button" className="btn demo-btn-sm" onClick={onExitDemo}>
            Masuk ke Akun
          </button>
        </div>
      </header>

      <div className="demo-workspace">
        <aside className="demo-sidebar" aria-label="Menu Mode Demo">
          <div className="demo-sb-brand">
            <img src="/logo-mark.svg" alt="SiDANDI" className="demo-sb-logo" />
            <div>
              <div className="demo-sb-name">SiDANDI</div>
              <div className="demo-sb-sub">Tur Calon Klien</div>
            </div>
          </div>

          <nav className="demo-nav">
            {NAV_ITEMS.map((item, idx) => {
              const isActive = section === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`demo-nav-item${isActive ? ' active' : ''}`}
                  onClick={() => setSection(item.id)}
                >
                  <span className="demo-nav-num">{idx + 1}</span>
                  <span className="demo-nav-label">{item.label}</span>
                </button>
              )
            })}
          </nav>

          <div className="demo-sb-footer">
            <div className="demo-sb-company">{DEMO_COMPANY_NAME}</div>
            <div className="demo-sb-role">Sesi Tamu · Read/Simulasi</div>
          </div>
        </aside>

        <main className="demo-main">
          {section === 'dashboard' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Dashboard Ringkasan</h1>
                  <p>Ikhtisar operasional administrasi tenaga ahli, proyek, dan dokumen tender.</p>
                </div>
                <button
                  type="button"
                  className="btn demo-btn-sm"
                  onClick={() => setSection('referensi')}
                >
                  Coba Hitung SKK &amp; Bundle
                </button>
              </div>

              <div className="demo-kpi-grid">
                <div className="demo-kpi-card" onClick={() => setSection('pegawai')} role="button" tabIndex={0}>
                  <span className="demo-kpi-label">Tenaga Ahli Aktif</span>
                  <strong className="demo-kpi-value">{employees.length}</strong>
                  <span className="demo-kpi-meta">1 sertifikat SKK perlu diperpanjang</span>
                </div>
                <div className="demo-kpi-card" onClick={() => setSection('proyek')} role="button" tabIndex={0}>
                  <span className="demo-kpi-label">Proyek Tercatat</span>
                  <strong className="demo-kpi-value">{DEMO_PROJECTS.length}</strong>
                  <span className="demo-kpi-meta">2 berjalan · 3 selesai</span>
                </div>
                <div className="demo-kpi-card" onClick={() => setSection('arsip')} role="button" tabIndex={0}>
                  <span className="demo-kpi-label">Dokumen Terarsip</span>
                  <strong className="demo-kpi-value">{archives.length + 141}</strong>
                  <span className="demo-kpi-meta">
                    {archives.filter((a) => a.status === 'Menunggu').length} menunggu persetujuan
                  </span>
                </div>
                <div className="demo-kpi-card" onClick={() => setSection('cv')} role="button" tabIndex={0}>
                  <span className="demo-kpi-label">Master Template CV</span>
                  <strong className="demo-kpi-value">36 file</strong>
                  <span className="demo-kpi-meta">100% siap placeholder otomatis</span>
                </div>
              </div>

              <div className="demo-two-col">
                <div className="demo-card">
                  <div className="demo-card-head">
                    <h2>Produksi Dokumen (6 Bulan Terakhir)</h2>
                    <span className="demo-muted">CV, Referensi, PQ &amp; Invoice</span>
                  </div>
                  <div className="demo-bars">
                    {DEMO_MONTHLY_CHART.map((row) => (
                      <div key={row.bulan} className="demo-bar-col">
                        <span className="demo-bar-val">{row.jumlah}</span>
                        <div className="demo-bar-track">
                          <div
                            className="demo-bar-fill"
                            style={{ height: `${Math.round((row.jumlah / 42) * 100)}%` }}
                          />
                        </div>
                        <span className="demo-bar-label">{row.bulan}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="demo-card">
                  <div className="demo-card-head">
                    <h2>Perhatian Cepat</h2>
                    <span className="demo-muted">Notifikasi otomatis sistem</span>
                  </div>
                  <ul className="demo-alert-list">
                    <li>
                      <div>
                        <strong>SKK Mendekati Masa Habis</strong>
                        <span>Bambang Prasetyo, S.T., M.Eng. · Berakhir 18 Feb 2027</span>
                      </div>
                      <button
                        type="button"
                        className="btn o demo-btn-xs"
                        onClick={() => setSection('pegawai')}
                      >
                        Lihat
                      </button>
                    </li>
                    <li>
                      <div>
                        <strong>Persetujuan Referensi Menunggu</strong>
                        <span>01/REF-KTN/XII/2026 · Ir. Hendra Wijaya (18 hal)</span>
                      </div>
                      <button
                        type="button"
                        className="btn o demo-btn-xs"
                        onClick={() => setSection('arsip')}
                      >
                        Tinjau
                      </button>
                    </li>
                    <li>
                      <div>
                        <strong>Paket Tender Siap Dibundle</strong>
                        <span>Preservasi Jalan Koridor Selatan · 6 proyek SKK terverifikasi</span>
                      </div>
                      <button
                        type="button"
                        className="btn o demo-btn-xs"
                        onClick={() => setSection('referensi')}
                      >
                        Buka
                      </button>
                    </li>
                  </ul>
                </div>
              </div>
            </section>
          )}

          {section === 'pegawai' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Data Tenaga Ahli</h1>
                  <p>Simpan profil, pendidikan, SKK, serta file PDF biodata untuk pengisian otomatis.</p>
                </div>
                <button
                  type="button"
                  className="btn demo-btn-sm"
                  disabled={autoFillBusy || autoFillDone}
                  onClick={handleSimulateAutoFill}
                >
                  {autoFillBusy
                    ? 'Membaca PDF biodata…'
                    : autoFillDone
                      ? 'Auto-Fill PDF Berhasil (+1 Personil)'
                      : 'Simulasi Auto-Fill PDF'}
                </button>
              </div>

              {autoFillDone && (
                <div className="demo-notice-ok" role="status">
                  Berhasil mengekstrak <b>{AUTOFILL_SAMPLE_EMPLOYEE.nama}</b> ({AUTOFILL_SAMPLE_EMPLOYEE.keahlian}) dari berkas simulasi <code>Data_Arif_Rahman_Hakim.pdf</code>.
                </div>
              )}

              <div className="demo-card">
                <div className="demo-toolbar">
                  <input
                    type="search"
                    className="demo-search"
                    placeholder="Cari nama, jabatan, atau keahlian…"
                    value={empQuery}
                    onChange={(e) => setEmpQuery(e.target.value)}
                  />
                  <span className="demo-muted">{filteredEmployees.length} personil ditampilkan</span>
                </div>
                <div className="demo-table-wrap">
                  <table className="demo-table">
                    <thead>
                      <tr>
                        <th>Nama &amp; Pendidikan</th>
                        <th>Jabatan Proyek</th>
                        <th>Keahlian SKK</th>
                        <th>Pengalaman</th>
                        <th>Status SKK</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredEmployees.map((emp) => (
                        <tr key={emp.id}>
                          <td>
                            <div className="demo-cell-title">{emp.nama}</div>
                            <div className="demo-cell-sub">{emp.pendidikan}</div>
                          </td>
                          <td>{emp.jabatan}</td>
                          <td>{emp.keahlian}</td>
                          <td>{emp.pengalamanTahun} tahun</td>
                          <td>
                            <span
                              className={`demo-badge ${
                                emp.skkStatus === 'Aktif' ? 'ok' : 'warn'
                              }`}
                            >
                              {emp.skkStatus} · {emp.skkExp}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {section === 'proyek' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Data Proyek &amp; Kontrak</h1>
                  <p>Daftar pengalaman perusahaan yang terhubung langsung ke dokumen CV, Referensi, dan Invoice.</p>
                </div>
              </div>

              <div className="demo-card">
                <div className="demo-toolbar">
                  <input
                    type="search"
                    className="demo-search"
                    placeholder="Cari nama proyek, kode, pengguna jasa, atau lokasi…"
                    value={projQuery}
                    onChange={(e) => setProjQuery(e.target.value)}
                  />
                  <div className="demo-seg">
                    {(['Semua', 'Aktif', 'Selesai'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={`demo-seg-btn${projStatus === st ? ' active' : ''}`}
                        onClick={() => setProjStatus(st)}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="demo-table-wrap">
                  <table className="demo-table">
                    <thead>
                      <tr>
                        <th>Kode &amp; Nama Proyek</th>
                        <th>Pengguna Jasa</th>
                        <th>Lokasi</th>
                        <th>Periode</th>
                        <th>Nilai Kontrak</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredProjects.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <div className="demo-cell-title">{p.nama}</div>
                            <div className="demo-cell-sub">{p.kode}</div>
                          </td>
                          <td>{p.penggunaJasa}</td>
                          <td>{p.lokasi}</td>
                          <td>{p.periode}</td>
                          <td className="demo-mono">{p.nilai}</td>
                          <td>
                            <span className={`demo-badge ${p.status === 'Aktif' ? 'info' : 'ok'}`}>
                              {p.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {section === 'cv' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Templatizer &amp; Generator CV</h1>
                  <p>Ubah master CV Word menjadi template dinamis, lalu isi massal untuk tenaga ahli terpilih.</p>
                </div>
                <button
                  type="button"
                  className="btn demo-btn-sm"
                  onClick={() => setBatchGenerated(true)}
                >
                  {batchGenerated ? '5 CV Massal Berhasil Dibuat' : 'Simulasi Generate 5 CV'}
                </button>
              </div>

              {batchGenerated && (
                <div className="demo-notice-ok" role="status">
                  Simulasi selesai: <b>5 dokumen CV (.docx)</b> untuk <b>{selectedEmp.nama}</b> siap diunduh sebagai ZIP atau dipakai di halaman Referensi.
                </div>
              )}

              <div className="demo-two-col">
                <div className="demo-card">
                  <div className="demo-card-head">
                    <h2>Pengaturan Template</h2>
                    <label className="demo-toggle-inline">
                      <input
                        type="checkbox"
                        checked={showPlaceholders}
                        onChange={(e) => setShowPlaceholders(e.target.checked)}
                      />
                      <span>Tampilkan {'{placeholder}'}</span>
                    </label>
                  </div>

                  <div className="demo-form-stack">
                    <div className="demo-field">
                      <label htmlFor="demoCvEmp">Pilih Tenaga Ahli</label>
                      <select
                        id="demoCvEmp"
                        value={selectedEmp.id}
                        onChange={(e) => {
                          setSelectedEmpId(e.target.value)
                          setBatchGenerated(false)
                        }}
                      >
                        {employees.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.nama} — {e.jabatan}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="demo-meta-box">
                      <div>
                        <span>Template Terdeteksi</span>
                        <strong>Master_CV_Pengawasan_Jalan_2025.docx</strong>
                      </div>
                      <div>
                        <span>Kolom Otomatis</span>
                        <strong>{'{nama}, {nik}, {jabatan}, {pendidikan}, {keahlian}'}</strong>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="demo-card demo-paper-wrap">
                  <div className="demo-paper">
                    <div className="demo-paper-title">DAFTAR RIWAYAT HIDUP</div>
                    <table className="demo-paper-table">
                      <tbody>
                        <tr>
                          <td>1. Posisi yang Diusulkan</td>
                          <td>:</td>
                          <td>
                            <b>{showPlaceholders ? '{jabatan}' : selectedEmp.jabatan}</b>
                          </td>
                        </tr>
                        <tr>
                          <td>2. Nama Perusahaan</td>
                          <td>:</td>
                          <td>{DEMO_COMPANY_NAME}</td>
                        </tr>
                        <tr>
                          <td>3. Nama Personil</td>
                          <td>:</td>
                          <td>
                            <b>{showPlaceholders ? '{nama}' : selectedEmp.nama}</b>
                          </td>
                        </tr>
                        <tr>
                          <td>4. Nomor Identitas (NIK)</td>
                          <td>:</td>
                          <td>{showPlaceholders ? '{nik}' : selectedEmp.nik}</td>
                        </tr>
                        <tr>
                          <td>5. Pendidikan Terakhir</td>
                          <td>:</td>
                          <td>{showPlaceholders ? '{pendidikan}' : selectedEmp.pendidikan}</td>
                        </tr>
                        <tr>
                          <td>6. Sertifikat Keahlian</td>
                          <td>:</td>
                          <td>{showPlaceholders ? '{keahlian}' : selectedEmp.keahlian}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </section>
          )}

          {section === 'referensi' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Referensi Pengalaman &amp; Bundle Final</h1>
                  <p>Ekstrak pengalaman SKK dari folder CV, hitung masa kerja efektif, dan susun berkas tender.</p>
                </div>
                <button
                  type="button"
                  className="btn demo-btn-sm"
                  onClick={() => setBundleReady((prev) => !prev)}
                >
                  {bundleReady ? 'Tutup Struktur Bundle' : 'Simulasi Susun Bundle Final'}
                </button>
              </div>

              <div className="demo-skk-summary">
                <div>
                  <span>Total Kumulatif Efektif (Anti Tumpang Tindih)</span>
                  <strong>
                    {totalEffectiveDays.toLocaleString('id-ID')} hari ({totalEffectiveYears} tahun)
                  </strong>
                </div>
                <span className="demo-badge ok">Memenuhi Minimal 1.460 Hari (4 Tahun)</span>
              </div>

              {bundleReady && (
                <div className="demo-card demo-bundle-preview">
                  <div className="demo-card-head">
                    <h2>Struktur Output Bundle Tender (Siap Unduh ZIP / Merged PDF)</h2>
                    <span className="demo-badge ok">Pre-Flight Lolos · 6,4 MB</span>
                  </div>
                  <pre className="demo-tree">
{`01. Ketua Tim (Ahli Geoteknik) - Ir. Hendra Wijaya/
├── 01. Ketua Tim (Ahli Geoteknik) - Ir. Hendra Wijaya.pdf   (Referensi + CV + Biodata)
├── Ref TL Ir. Hendra Wijaya.pdf                             (Kumpulan CV siap cetak)
├── Data Ir. Hendra Wijaya.pdf                               (SKK, Ijazah, KTP, NPWP)
└── Ref/
    ├── 2025_Pengawasan_Preservasi_Jalan_Garut.docx / .pdf
    ├── 2024_Kajian_Geoteknik_Longsor_Cianjur.docx / .pdf
    └── ... (6 berkas pengalaman terurut tahun muda ke tua)`}
                  </pre>
                </div>
              )}

              <div className="demo-card">
                <div className="demo-card-head">
                  <h2>Daftar Pengalaman Terbaca ({skkRows.length} Proyek)</h2>
                  <span className="demo-muted">Ubah jabatan per proyek langsung di kolom kanan</span>
                </div>
                <div className="demo-table-wrap">
                  <table className="demo-table">
                    <thead>
                      <tr>
                        <th>Proyek &amp; Pengguna Jasa</th>
                        <th>Lokasi</th>
                        <th>Periode</th>
                        <th>Efektif</th>
                        <th>Jabatan di Referensi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {skkRows.map((row) => (
                        <tr key={row.id}>
                          <td>
                            <div className="demo-cell-title">{row.proyek}</div>
                            <div className="demo-cell-sub">{row.penggunaJasa}</div>
                          </td>
                          <td>{row.lokasi}</td>
                          <td>{row.periode}</td>
                          <td className="demo-mono">{row.hariEfektif} hr</td>
                          <td>
                            <select
                              aria-label={`Jabatan untuk ${row.proyek}`}
                              className="demo-inline-select"
                              value={row.jabatan}
                              onChange={(e) => {
                                const val = e.target.value
                                setSkkRows((prev) =>
                                  prev.map((item) =>
                                    item.id === row.id ? { ...item, jabatan: val } : item
                                  )
                                )
                              }}
                            >
                              <option value="Ketua Tim">Ketua Tim</option>
                              <option value="Ahli Geoteknik">Ahli Geoteknik</option>
                              <option value="Ahli Jalan Raya">Ahli Jalan Raya</option>
                              <option value="Ahli Jembatan">Ahli Jembatan</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {section === 'arsip' && (
            <section className="demo-section">
              <div className="demo-page-head">
                <div>
                  <h1>Arsip Digital &amp; Persetujuan</h1>
                  <p>Semua dokumen terisolasi per perusahaan, dilengkapi status persetujuan dan pratinjau cepat.</p>
                </div>
              </div>

              <div className="demo-two-col demo-arsip-grid">
                <div className="demo-card">
                  <div className="demo-toolbar">
                    <div className="demo-seg">
                      {(['Semua', 'CV', 'Referensi', 'PQ', 'Invoice'] as const).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          className={`demo-seg-btn${archiveFilter === cat ? ' active' : ''}`}
                          onClick={() => setArchiveFilter(cat)}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="demo-table-wrap">
                    <table className="demo-table">
                      <thead>
                        <tr>
                          <th>Dokumen</th>
                          <th>Kategori</th>
                          <th>Status</th>
                          <th>Aksi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredArchives.map((doc) => (
                          <tr
                            key={doc.id}
                            className={selectedArchive?.id === doc.id ? 'selected' : ''}
                            onClick={() => setSelectedArchiveId(doc.id)}
                            style={{ cursor: 'pointer' }}
                          >
                            <td>
                              <div className="demo-cell-title">{doc.judul}</div>
                              <div className="demo-cell-sub">
                                {doc.nomor} · {doc.tanggal} · {doc.halaman} hal
                              </div>
                            </td>
                            <td>{doc.kategori}</td>
                            <td>
                              <span
                                className={`demo-badge ${
                                  doc.status === 'Disetujui'
                                    ? 'ok'
                                    : doc.status === 'Menunggu'
                                      ? 'warn'
                                      : 'info'
                                }`}
                              >
                                {doc.status}
                              </span>
                            </td>
                            <td>
                              {doc.status === 'Menunggu' ? (
                                <button
                                  type="button"
                                  className="btn demo-btn-xs"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    handleApproveArchive(doc.id)
                                  }}
                                >
                                  Setujui
                                </button>
                              ) : (
                                <span className="demo-muted">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {selectedArchive && (
                  <div className="demo-card">
                    <div className="demo-card-head">
                      <h2>Detail Pratinjau</h2>
                      <span className="demo-muted">{selectedArchive.halaman} halaman PDF</span>
                    </div>
                    <div className="demo-paper demo-paper-compact">
                      <div className="demo-paper-meta">{selectedArchive.nomor}</div>
                      <div className="demo-paper-title">{selectedArchive.judul}</div>
                      <p className="demo-paper-copy">
                        Dokumen ini tersimpan di arsip digital <b>{DEMO_COMPANY_NAME}</b>, dibuat oleh{' '}
                        <b>{selectedArchive.pembuat}</b> pada {selectedArchive.tanggal}.
                      </p>
                      <div className="demo-paper-stamp">
                        Status: <b>{selectedArchive.status}</b>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>

      {tourOpen && (
        <aside className="demo-tour-card" aria-label="Panduan Tur Interaktif">
          <div className="demo-tour-top">
            <span className="demo-tour-step">{activeStep.stepLabel}</span>
            <button
              type="button"
              className="demo-tour-close"
              aria-label="Tutup panduan tur"
              onClick={() => setTourOpen(false)}
            >
              ×
            </button>
          </div>
          <h3>{activeStep.title}</h3>
          <p>{activeStep.description}</p>
          <div className="demo-tour-hint">{activeStep.tryHint}</div>

          <div className="demo-tour-foot">
            <div className="demo-tour-dots" role="tablist" aria-label="Langkah tur">
              {DEMO_TOUR_STEPS.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === activeStepIndex}
                  aria-label={`Langkah ${idx + 1}: ${s.title}`}
                  className={`demo-tour-dot${idx === activeStepIndex ? ' active' : ''}`}
                  onClick={() => goStep(idx)}
                />
              ))}
            </div>
            <div className="demo-tour-nav">
              <button
                type="button"
                className="btn o demo-btn-xs"
                disabled={activeStepIndex === 0}
                onClick={() => goStep(activeStepIndex - 1)}
              >
                Sebelumnya
              </button>
              {activeStepIndex < DEMO_TOUR_STEPS.length - 1 ? (
                <button
                  type="button"
                  className="btn demo-btn-xs"
                  onClick={() => goStep(activeStepIndex + 1)}
                >
                  Lanjut
                </button>
              ) : (
                <button type="button" className="btn demo-btn-xs" onClick={onExitDemo}>
                  Masuk Akun
                </button>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
