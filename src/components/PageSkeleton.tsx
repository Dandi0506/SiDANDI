import type { CSSProperties } from 'react'
import type { Page } from '../router'

interface PageSkeletonProps {
  page: Page
}

function SkelBar({
  width = '100%',
  height = 12,
  radius = 6,
  style,
}: {
  width?: string | number
  height?: number
  radius?: number
  style?: CSSProperties
}) {
  return (
    <span
      className="skel-shimmer"
      aria-hidden="true"
      style={{
        display: 'block',
        width,
        height,
        borderRadius: radius,
        ...style,
      }}
    />
  )
}

export default function PageSkeleton({ page }: PageSkeletonProps) {
  const isThreeColDoc = page === 'dokumen'
  const isTwoColDoc =
    page === 'dokumen-cv' ||
    page === 'dokumen-referensi' ||
    page === 'dokumen-pq' ||
    page === 'dokumen-invoice'
  const isDashboardPage = page === 'dashboard'
  const isDevConsolePage = page === 'dev-console'
  const isAiPage = page === 'ai-assistant'
  const isFormPage = page === 'profil' || page === 'buat-akun'

  return (
    <div
      className="page-skeleton-wrap"
      role="status"
      aria-live="polite"
      aria-label="Memuat halaman"
    >
      {/* Header halaman */}
      <div className="skel-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0 }}>
          <SkelBar width="220px" height={24} radius={6} />
          <SkelBar width="360px" height={13} radius={4} style={{ maxWidth: '85%' }} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <SkelBar width={88} height={34} radius={6} />
          <SkelBar width={36} height={34} radius={6} />
        </div>
      </div>

      {isThreeColDoc ? (
        <div className="skel-grid-3">
          {/* Kolom 1: Jenis & File */}
          <div className="skel-pane">
            <SkelBar width="48%" height={14} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
              <SkelBar height={34} />
              <SkelBar height={34} />
              <SkelBar height={34} />
              <SkelBar height={34} />
            </div>
            <SkelBar width="42%" height={12} style={{ marginTop: 18 }} />
            <SkelBar height={36} style={{ marginTop: 8 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 18 }}>
              <SkelBar height={30} />
              <SkelBar height={30} />
              <SkelBar height={30} />
              <SkelBar height={30} />
            </div>
          </div>

          {/* Kolom 2: Input Placeholder */}
          <div className="skel-pane skel-pane-div">
            <SkelBar width="54%" height={14} />
            <SkelBar height={5} radius={99} style={{ marginTop: 10 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 18 }}>
              {[0, 1, 2, 3, 4].map((idx) => (
                <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <SkelBar width={`${42 + (idx % 3) * 14}%`} height={11} />
                  <SkelBar height={28} radius={3} />
                </div>
              ))}
            </div>
          </div>

          {/* Kolom 3: Pratinjau Kertas */}
          <div className="skel-pane skel-pane-div">
            <SkelBar width="60%" height={14} />
            <SkelBar height={360} radius={6} style={{ marginTop: 14 }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              <SkelBar width={132} height={34} />
              <SkelBar width={74} height={34} />
              <SkelBar width={36} height={34} />
            </div>
          </div>
        </div>
      ) : isTwoColDoc ? (
        <div className="skel-grid-2">
          <div className="skel-pane">
            <SkelBar width="45%" height={14} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 18 }}>
              {[0, 1, 2, 3, 4, 5].map((idx) => (
                <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <SkelBar width={`${38 + (idx % 3) * 15}%`} height={11} />
                  <SkelBar height={30} radius={3} />
                </div>
              ))}
            </div>
          </div>
          <div className="skel-pane skel-pane-div">
            <SkelBar width="40%" height={14} />
            <SkelBar height={420} radius={6} style={{ marginTop: 14 }} />
          </div>
        </div>
      ) : isAiPage ? (
        <div className="skel-grid-ai">
          <div className="skel-pane">
            <SkelBar height={36} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
              <SkelBar height={30} />
              <SkelBar height={30} />
              <SkelBar height={30} />
              <SkelBar height={30} />
            </div>
          </div>
          <div className="skel-pane skel-pane-div">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <SkelBar width="62%" height={56} radius={8} />
              <SkelBar width="78%" height={84} radius={8} style={{ alignSelf: 'flex-end' }} />
              <SkelBar width="68%" height={68} radius={8} />
            </div>
            <SkelBar height={64} radius={8} style={{ marginTop: 28 }} />
          </div>
        </div>
      ) : isDashboardPage ? (
        <div className="skel-form-stack">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: 12,
            }}
          >
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="skel-pane" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <SkelBar width="54%" height={11} />
                <SkelBar width="38%" height={26} />
                <SkelBar width="76%" height={10} />
              </div>
            ))}
          </div>
          <div className="skel-grid-2">
            <div className="skel-pane" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <SkelBar width="42%" height={15} />
              <SkelBar height={52} />
              <SkelBar height={52} />
              <SkelBar height={52} />
            </div>
            <div className="skel-pane skel-pane-div" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <SkelBar width="46%" height={15} />
              <SkelBar height={44} />
              <SkelBar height={44} />
              <SkelBar height={44} />
            </div>
          </div>
        </div>
      ) : isDevConsolePage ? (
        <div className="skel-form-stack">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {[0, 1, 2, 3, 4].map((idx) => (
              <SkelBar key={idx} width={118} height={32} radius={6} />
            ))}
          </div>
          <div className="skel-pane" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <SkelBar width="35%" height={16} />
            <SkelBar height={140} />
          </div>
        </div>
      ) : isFormPage ? (
        <div className="skel-form-stack">
          {[0, 1].map((sec) => (
            <div key={sec} className="skel-section">
              <SkelBar width="200px" height={15} />
              <div className="skel-form-grid">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <SkelBar width="44%" height={11} />
                    <SkelBar height={30} radius={3} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Default: Tabel + Toolbar (Pegawai, Proyek, Arsip, Log, Online, Timesheet, Keamanan) */
        <div className="skel-table-wrap">
          <div className="skel-toolbar">
            <SkelBar width="260px" height={36} radius={8} style={{ maxWidth: '100%' }} />
            <SkelBar width="140px" height={36} radius={8} />
            <SkelBar width="120px" height={36} radius={8} />
          </div>
          <div className="skel-table-rows">
            <div className="skel-row skel-row-head">
              <SkelBar width="18%" height={11} />
              <SkelBar width="28%" height={11} />
              <SkelBar width="20%" height={11} />
              <SkelBar width="16%" height={11} />
              <SkelBar width="10%" height={11} />
            </div>
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <div key={idx} className="skel-row">
                <SkelBar width={`${14 + (idx % 3) * 4}%`} height={13} />
                <SkelBar width={`${26 + (idx % 2) * 8}%`} height={13} />
                <SkelBar width={`${16 + (idx % 3) * 5}%`} height={13} />
                <SkelBar width="14%" height={13} />
                <SkelBar width="8%" height={24} radius={5} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
