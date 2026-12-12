import { useEffect, useMemo, useState } from 'react'
import { Sidebar, type SidebarDocOption } from '../../components/Sidebar'
import type { AuthSession } from '../../components/LoginPage'
import type { CompanyMembership } from '../../companyContext'
import type { Page } from '../../router'
import {
  AUTOFILL_SAMPLE_EMPLOYEE,
  DEMO_COMPANY_NAME,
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

const DEMO_SESSION: AuthSession = {
  username: 'demo',
  namaLengkap: 'Tamu Demo',
  role: 'admin',
  token: 'demo-sandbox-only',
}

const DEMO_MEMBERSHIPS: CompanyMembership[] = [
  {
    companyId: 'demo-ktn',
    code: 'KTN',
    name: DEMO_COMPANY_NAME,
    baseRole: 'admin',
    effectiveRole: 'admin',
    elevatedUntil: null,
  },
]

function pageToTourSection(p: Page): DemoSectionId {
  switch (p) {
    case 'dashboard':
      return 'dashboard'
    case 'pegawai':
      return 'pegawai'
    case 'proyek':
      return 'proyek'
    case 'dokumen-cv':
    case 'dokumen-templatizer-cv':
    case 'dokumen-rasterizer':
    case 'dokumen-pq':
    case 'dokumen-invoice':
    case 'dokumen':
      return 'cv'
    case 'dokumen-referensi':
      return 'referensi'
    case 'arsip':
      return 'arsip'
    default:
      return 'dashboard'
  }
}

function tourSectionToPage(id: DemoSectionId): Page {
  switch (id) {
    case 'dashboard':
      return 'dashboard'
    case 'pegawai':
      return 'pegawai'
    case 'proyek':
      return 'proyek'
    case 'cv':
      return 'dokumen-cv'
    case 'referensi':
      return 'dokumen-referensi'
    case 'arsip':
      return 'arsip'
  }
}

export default function DemoTourShell({ onExitDemo }: DemoTourShellProps) {
  const [page, setPage] = useState<Page>('dashboard')
  const [tourOpen, setTourOpen] = useState(true)

  // State simulasi 100% client-side (tidak menyentuh backend / database)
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

  const activeTourSection = pageToTourSection(page)
  const activeStepIndex = useMemo(
    () => Math.max(0, DEMO_TOUR_STEPS.findIndex((s) => s.id === activeTourSection)),
    [activeTourSection]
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

  const handleSelectDocMenu = (opt: SidebarDocOption) => {
    setPage(opt.targetPage)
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

  const pendingArchiveCount = useMemo(
    () => archives.filter((a) => a.status === 'Menunggu').length,
    [archives]
  )

  const handleApproveArchive = (id: string) => {
    setArchives((prev) =>
      prev.map((doc) => (doc.id === id ? { ...doc, status: 'Disetujui' } : doc))
    )
  }

  const goStep = (idx: number) => {
    const target = DEMO_TOUR_STEPS[idx]
    if (target) setPage(tourSectionToPage(target.id))
  }

  const isDocPage =
    page === 'dokumen' ||
    page === 'dokumen-cv' ||
    page === 'dokumen-templatizer-cv' ||
    page === 'dokumen-rasterizer' ||
    page === 'dokumen-pq' ||
    page === 'dokumen-invoice'

  return (
    <div className="app">
      <Sidebar
        page={page}
        session={DEMO_SESSION}
        effectiveRole="admin"
        canManage={true}
        memberships={DEMO_MEMBERSHIPS}
        activeCompanyId="demo-ktn"
        onSwitchCompany={() => {}}
        onLogout={onExitDemo}
        onSelectDocMenu={handleSelectDocMenu}
        onNavigate={setPage}
      />

      <main>
        <div className="conn-banner noprint" role="status">
          <span>
            <b>Mode Demo</b> · {DEMO_COMPANY_NAME} (data simulasi interaktif, tidak tersimpan ke server)
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn o"
              style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
              onClick={() => setTourOpen((prev) => !prev)}
            >
              {tourOpen ? 'Sembunyikan Panduan' : 'Panduan Tur'}
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 12px', fontSize: 12, minHeight: 'auto' }}
              onClick={onExitDemo}
            >
              Masuk Akun
            </button>
          </div>
        </div>

        {page === 'dashboard' && (
          <section id="dashboard" className="on">
            <div className="dash-topbar">
              <div className="dash-title-wrap">
                <div className="dash-title-row">
                  <h1>Dashboard</h1>
                  <span className="bd b">KTN</span>
                </div>
                <div className="dash-sub">
                  {DEMO_COMPANY_NAME} · Ringkasan operasional &amp; antrean tindakan
                </div>
              </div>
              <div className="dash-quick-bar">
                <button type="button" className="btn o" onClick={() => setPage('dokumen-cv')}>
                  + Buat CV
                </button>
                <button type="button" className="btn" onClick={() => setPage('dokumen-referensi')}>
                  Susun Referensi &amp; Bundle
                </button>
              </div>
            </div>

            <div className="dash-kpi-strip">
              <button type="button" className="dash-kpi-cell" onClick={() => setPage('pegawai')}>
                <span className="dash-kpi-ico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                  </svg>
                </span>
                <span className="dash-kpi-body">
                  <span className="dash-kpi-headline">
                    <span className="dash-kpi-val">{employees.length}</span>
                    <span className="dash-eyebrow">Tenaga Ahli</span>
                  </span>
                  <span className="dash-kpi-sub">1 SKK mendekati masa habis</span>
                </span>
              </button>

              <button type="button" className="dash-kpi-cell" onClick={() => setPage('proyek')}>
                <span className="dash-kpi-ico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                  </svg>
                </span>
                <span className="dash-kpi-body">
                  <span className="dash-kpi-headline">
                    <span className="dash-kpi-val">2</span>
                    <span className="dash-eyebrow">Proyek Berjalan</span>
                  </span>
                  <span className="dash-kpi-sub">dari {DEMO_PROJECTS.length} proyek (3 selesai)</span>
                </span>
              </button>

              <button type="button" className="dash-kpi-cell" onClick={() => setPage('arsip')}>
                <span className="dash-kpi-ico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <polyline points="21 8 21 21 3 21 3 8" />
                    <rect x="1" y="3" width="22" height="5" rx="1" />
                  </svg>
                </span>
                <span className="dash-kpi-body">
                  <span className="dash-kpi-headline">
                    <span className="dash-kpi-val">{archives.length + 141}</span>
                    <span className="dash-eyebrow">Arsip Dokumen</span>
                  </span>
                  <span className="dash-kpi-sub">+12 dlm 7 hari</span>
                </span>
              </button>

              <button type="button" className="dash-kpi-cell" onClick={() => setPage('arsip')}>
                <span className="dash-kpi-ico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v5l3 2" />
                  </svg>
                </span>
                <span className="dash-kpi-body">
                  <span className="dash-kpi-headline">
                    <span className="dash-kpi-val">{pendingArchiveCount}</span>
                    <span className="dash-eyebrow">Menunggu Persetujuan</span>
                  </span>
                  <span className="dash-kpi-sub">Arsip &amp; verifikasi dokumen</span>
                </span>
              </button>
            </div>

            <section className="dash-card dash-action-card has-items" aria-label="Perlu Tindakan">
              <div className="dash-card-head">
                <div className="dash-card-title-row">
                  <h2>Perlu Tindakan</h2>
                  <span className="bd b">{pendingArchiveCount + 1} prioritas</span>
                </div>
                <button type="button" className="dash-link-btn" onClick={() => setPage('arsip')}>
                  Lihat Antrean →
                </button>
              </div>
              <div className="dash-list-clean">
                <div className="dash-item">
                  <div className="dash-row-main">
                    <div className="dash-row-top">
                      <span className="bd b">Persetujuan</span>
                      <span className="dash-row-title">Referensi Pengalaman — Ir. Hendra Wijaya (Ketua Tim)</span>
                    </div>
                    <div className="dash-row-sub">01/REF-KTN/XII/2026 · 18 halaman · Diajukan Rizky Pratama</div>
                  </div>
                  <button type="button" className="btn o dash-row-cta" onClick={() => setPage('arsip')}>
                    Tindak →
                  </button>
                </div>
                <div className="dash-item">
                  <div className="dash-row-main">
                    <div className="dash-row-top">
                      <span className="bd w">SKK Segera Habis</span>
                      <span className="dash-row-title">Bambang Prasetyo, S.T., M.Eng. (Ahli Jembatan)</span>
                    </div>
                    <div className="dash-row-sub">Masa berlaku SKK berakhir 18 Feb 2027 · Siapkan perpanjangan</div>
                  </div>
                  <button type="button" className="btn o dash-row-cta" onClick={() => setPage('pegawai')}>
                    Periksa →
                  </button>
                </div>
              </div>
            </section>

            <div className="dash-layout">
              <section className="dash-card dash-card-primary">
                <div className="dash-card-head">
                  <div className="dash-card-title-row">
                    <h2>Proyek Aktif &amp; Terbaru</h2>
                    <span className="bd b">{DEMO_PROJECTS.length}</span>
                  </div>
                  <button type="button" className="dash-link-btn" onClick={() => setPage('proyek')}>
                    Semua Proyek →
                  </button>
                </div>
                <div className="dash-list-clean">
                  {DEMO_PROJECTS.map((p) => (
                    <div key={p.id} className="dash-item">
                      <div className="dash-row-main">
                        <div className="dash-row-top">
                          <span className={`bd ${p.status === 'Aktif' ? 'b' : 'g'}`}>{p.status}</span>
                          <span className="dash-row-title">{p.nama}</span>
                        </div>
                        <div className="dash-row-sub">
                          {p.kode} · {p.penggunaJasa} · {p.periode}
                        </div>
                      </div>
                      <span className="dash-muted">{p.lokasi}</span>
                    </div>
                  ))}
                </div>
              </section>

              <div className="dash-col-right">
                <section className="dash-card dash-card-top">
                  <div className="dash-card-head">
                    <div className="dash-card-title-row">
                      <h2>Arsip Terbaru</h2>
                      <span className="bd b">{archives.length}</span>
                    </div>
                    <button type="button" className="dash-link-btn" onClick={() => setPage('arsip')}>
                      Buka Arsip →
                    </button>
                  </div>
                  <div className="dash-list-clean">
                    {archives.slice(0, 4).map((doc) => (
                      <div key={doc.id} className="dash-item">
                        <div className="dash-row-main">
                          <div className="dash-row-top">
                            <span className="bd b">{doc.kategori}</span>
                            <span className="dash-row-title">{doc.judul}</span>
                          </div>
                          <div className="dash-row-sub">
                            {doc.nomor} · {doc.tanggal} · {doc.halaman} hal
                          </div>
                        </div>
                        <span className={`bd ${doc.status === 'Disetujui' ? 'g' : 'w'}`}>
                          {doc.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          </section>
        )}

        {page === 'pegawai' && (
          <section id="pegawai" className="on">
            <div className="head">
              <div>
                <h1>Data Pegawai / Tenaga Ahli</h1>
                <div className="sub">
                  Kelola biodata, sertifikat SKK, dan ekstraksi otomatis dari dokumen PDF.
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={autoFillBusy || autoFillDone}
                  onClick={handleSimulateAutoFill}
                >
                  {autoFillBusy
                    ? 'Membaca PDF biodata…'
                    : autoFillDone
                      ? 'Auto-Fill PDF Berhasil (+1)'
                      : 'Simulasi Auto-Fill PDF'}
                </button>
              </div>
            </div>

            {autoFillDone && (
              <div className="alert ok" style={{ marginBottom: 12 }}>
                Berhasil mengekstrak <b>{AUTOFILL_SAMPLE_EMPLOYEE.nama}</b> (
                {AUTOFILL_SAMPLE_EMPLOYEE.keahlian}) dari berkas simulasi{' '}
                <code>Data_Arif_Rahman_Hakim.pdf</code>.
              </div>
            )}

            <div className="card">
              <div className="bar" style={{ marginBottom: 12 }}>
                <input
                  type="search"
                  placeholder="Cari nama, jabatan, atau keahlian…"
                  value={empQuery}
                  onChange={(e) => setEmpQuery(e.target.value)}
                  style={{ maxWidth: 340 }}
                />
                <span className="sub">{filteredEmployees.length} personil</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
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
                          <b>{emp.nama}</b>
                          <div className="sub">{emp.pendidikan}</div>
                        </td>
                        <td>{emp.jabatan}</td>
                        <td>{emp.keahlian}</td>
                        <td>{emp.pengalamanTahun} thn</td>
                        <td>
                          <span className={`bd ${emp.skkStatus === 'Aktif' ? 'g' : 'w'}`}>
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

        {page === 'proyek' && (
          <section id="proyek" className="on">
            <div className="head">
              <div>
                <h1>Data Proyek</h1>
                <div className="sub">
                  Database kontrak &amp; pengalaman perusahaan yang terhubung ke dokumen tender.
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {(['Semua', 'Aktif', 'Selesai'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={projStatus === st ? 'btn' : 'btn o'}
                    onClick={() => setProjStatus(st)}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="bar" style={{ marginBottom: 12 }}>
                <input
                  type="search"
                  placeholder="Cari nama proyek, kode, pengguna jasa, atau lokasi…"
                  value={projQuery}
                  onChange={(e) => setProjQuery(e.target.value)}
                  style={{ maxWidth: 380 }}
                />
                <span className="sub">{filteredProjects.length} proyek</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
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
                          <b>{p.nama}</b>
                          <div className="sub">{p.kode}</div>
                        </td>
                        <td>{p.penggunaJasa}</td>
                        <td>{p.lokasi}</td>
                        <td>{p.periode}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{p.nilai}</td>
                        <td>
                          <span className={`bd ${p.status === 'Aktif' ? 'b' : 'g'}`}>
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

        {isDocPage && (
          <section id="dokumen-cv" className="on">
            <div className="head">
              <div>
                <h1>
                  {page === 'dokumen-templatizer-cv'
                    ? 'Templatizer'
                    : page === 'dokumen-rasterizer'
                      ? 'Rasterizer'
                      : page === 'dokumen-pq'
                      ? 'Dokumen PQ'
                      : page === 'dokumen-invoice'
                        ? 'Invoice & Keuangan'
                        : 'Buat Dokumen CV'}
                </h1>
                <div className="sub">
                  Konversi master Word ke template {'{placeholder}'} otomatis dan generate CV massal.
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn o"
                  onClick={() => setShowPlaceholders((prev) => !prev)}
                >
                  {showPlaceholders ? 'Lihat Hasil Terisi' : 'Lihat Mode {Placeholder}'}
                </button>
                <button type="button" className="btn" onClick={() => setBatchGenerated(true)}>
                  {batchGenerated ? '5 CV Massal Siap' : 'Simulasi Generate 5 CV'}
                </button>
              </div>
            </div>

            {batchGenerated && (
              <div className="alert ok" style={{ marginBottom: 12 }}>
                Simulasi selesai: <b>5 dokumen CV (.docx)</b> untuk <b>{selectedEmp.nama}</b> siap
                diunduh sebagai ZIP atau dipakai langsung di halaman Referensi.
              </div>
            )}

            <div className="cols">
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="field">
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

                <div className="alert info" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                  <b>Template aktif:</b> Master_CV_Pengawasan_Jalan_2025.docx
                  <br />
                  Placeholder terdeteksi: <code>{'{nama}'}</code>, <code>{'{nik}'}</code>,{' '}
                  <code>{'{jabatan}'}</code>, <code>{'{pendidikan}'}</code>,{' '}
                  <code>{'{keahlian}'}</code>.
                </div>
              </div>

              <div className="card">
                <div className="paper" style={{ minHeight: 360 }}>
                  <h3 style={{ margin: '0 0 14px', textAlign: 'center', letterSpacing: '.04em' }}>
                    DAFTAR RIWAYAT HIDUP
                  </h3>
                  <table className="tbl" style={{ fontSize: 13 }}>
                    <tbody>
                      <tr>
                        <td style={{ width: '40%' }}>1. Posisi yang Diusulkan</td>
                        <td>
                          <b>{showPlaceholders ? '{jabatan}' : selectedEmp.jabatan}</b>
                        </td>
                      </tr>
                      <tr>
                        <td>2. Nama Perusahaan</td>
                        <td>{DEMO_COMPANY_NAME}</td>
                      </tr>
                      <tr>
                        <td>3. Nama Personil</td>
                        <td>
                          <b>{showPlaceholders ? '{nama}' : selectedEmp.nama}</b>
                        </td>
                      </tr>
                      <tr>
                        <td>4. Nomor Identitas (NIK)</td>
                        <td>{showPlaceholders ? '{nik}' : selectedEmp.nik}</td>
                      </tr>
                      <tr>
                        <td>5. Pendidikan Terakhir</td>
                        <td>{showPlaceholders ? '{pendidikan}' : selectedEmp.pendidikan}</td>
                      </tr>
                      <tr>
                        <td>6. Sertifikat Keahlian</td>
                        <td>{showPlaceholders ? '{keahlian}' : selectedEmp.keahlian}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>
        )}

        {page === 'dokumen-referensi' && (
          <section id="dokumen-referensi" className="on">
            <div className="head">
              <div>
                <h1>Referensi Pengalaman &amp; Bundle Final</h1>
                <div className="sub">
                  Ekstraksi otomatis pengalaman SKK, hitung hari efektif, dan susun Bundle Final tender.
                </div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setBundleReady((prev) => !prev)}
              >
                {bundleReady ? 'Tutup Struktur Bundle' : 'Simulasi Buat Bundle Final'}
              </button>
            </div>

            <div className="alert ok" style={{ marginBottom: 12 }}>
              <b>Status Kumulatif SKK:</b> {totalEffectiveDays.toLocaleString('id-ID')} hari (
              {totalEffectiveYears} tahun) efektif — <b>Memenuhi Minimal 1.460 Hari (4 Tahun)</b>
            </div>

            {bundleReady && (
              <div className="card" style={{ marginBottom: 14 }}>
                <div className="bar" style={{ marginBottom: 8 }}>
                  <b>Struktur Output Bundle Final (ZIP + Merged PDF)</b>
                  <span className="bd g">Pre-Flight Lolos · 6,4 MB</span>
                </div>
                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 8,
                    background: 'var(--in)',
                    border: '1px solid var(--bd)',
                    fontSize: 12,
                    lineHeight: 1.6,
                    overflowX: 'auto',
                  }}
                >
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

            <div className="card">
              <div className="bar" style={{ marginBottom: 10 }}>
                <b>Daftar Pengalaman Terbaca ({skkRows.length} Proyek)</b>
                <span className="sub">Ubah jabatan per proyek langsung di kolom kanan</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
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
                          <b>{row.proyek}</b>
                          <div className="sub">{row.penggunaJasa}</div>
                        </td>
                        <td>{row.lokasi}</td>
                        <td>{row.periode}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{row.hariEfektif} hr</td>
                        <td>
                          <select
                            aria-label={`Jabatan untuk ${row.proyek}`}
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

        {page === 'arsip' && (
          <section id="arsip" className="on">
            <div className="head">
              <div>
                <h1>Arsip Dokumen</h1>
                <div className="sub">
                  Arsip terisolasi per perusahaan dengan persetujuan admin &amp; pratinjau PDF presisi.
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {(['Semua', 'CV', 'Referensi', 'PQ', 'Invoice'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={archiveFilter === cat ? 'btn' : 'btn o'}
                    onClick={() => setArchiveFilter(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="cols">
              <div className="card">
                <div style={{ overflowX: 'auto' }}>
                  <table className="tbl">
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
                          onClick={() => setSelectedArchiveId(doc.id)}
                          style={{
                            cursor: 'pointer',
                            background:
                              selectedArchive?.id === doc.id ? 'var(--acs)' : undefined,
                          }}
                        >
                          <td>
                            <b>{doc.judul}</b>
                            <div className="sub">
                              {doc.nomor} · {doc.tanggal} · {doc.halaman} hal
                            </div>
                          </td>
                          <td>{doc.kategori}</td>
                          <td>
                            <span
                              className={`bd ${
                                doc.status === 'Disetujui'
                                  ? 'g'
                                  : doc.status === 'Menunggu'
                                    ? 'w'
                                    : 'b'
                              }`}
                            >
                              {doc.status}
                            </span>
                          </td>
                          <td>
                            {doc.status === 'Menunggu' ? (
                              <button
                                type="button"
                                className="btn"
                                style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleApproveArchive(doc.id)
                                }}
                              >
                                Setujui
                              </button>
                            ) : (
                              <span className="sub">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedArchive && (
                <div className="card">
                  <div className="bar" style={{ marginBottom: 10 }}>
                    <b>Pratinjau Dokumen</b>
                    <span className="sub">{selectedArchive.halaman} halaman PDF</span>
                  </div>
                  <div className="paper" style={{ minHeight: 280 }}>
                    <div className="sub" style={{ marginBottom: 6 }}>
                      {selectedArchive.nomor}
                    </div>
                    <h3 style={{ margin: '0 0 12px' }}>{selectedArchive.judul}</h3>
                    <p style={{ fontSize: 13.5, lineHeight: 1.6 }}>
                      Dokumen tersimpan di arsip digital <b>{DEMO_COMPANY_NAME}</b>, dibuat oleh{' '}
                      <b>{selectedArchive.pembuat}</b> pada {selectedArchive.tanggal}.
                    </p>
                    <span
                      className={`bd ${
                        selectedArchive.status === 'Disetujui'
                          ? 'g'
                          : selectedArchive.status === 'Menunggu'
                            ? 'w'
                            : 'b'
                      }`}
                    >
                      Status: {selectedArchive.status}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {page !== 'dashboard' &&
          page !== 'pegawai' &&
          page !== 'proyek' &&
          !isDocPage &&
          page !== 'dokumen-referensi' &&
          page !== 'arsip' && (
            <section className="on">
              <div className="head">
                <div>
                  <h1>Modul {page.replace(/-/g, ' ').toUpperCase()}</h1>
                  <div className="sub">
                    Tersedia penuh pada akun aktif perusahaan di SiDANDI.
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => setPage('dashboard')}>
                  Kembali ke Dashboard Demo
                </button>
              </div>
              <div className="card">
                <p style={{ margin: 0, lineHeight: 1.6 }}>
                  Dalam Mode Demo ini, Anda dapat mencoba langsung alur inti tender pada menu{' '}
                  <b>Dashboard</b>, <b>Data Pegawai</b>, <b>Data Proyek</b>, <b>Buat Dokumen (CV &amp; Referensi)</b>, dan <b>Arsip</b>.
                </p>
              </div>
            </section>
          )}
      </main>

      {tourOpen && (
        <aside className="demo-tour-card noprint" aria-label="Panduan Tur Interaktif">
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
                className="btn o"
                style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                disabled={activeStepIndex === 0}
                onClick={() => goStep(activeStepIndex - 1)}
              >
                Sebelumnya
              </button>
              {activeStepIndex < DEMO_TOUR_STEPS.length - 1 ? (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={() => goStep(activeStepIndex + 1)}
                >
                  Lanjut
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '4px 10px', fontSize: 12, minHeight: 'auto' }}
                  onClick={onExitDemo}
                >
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
