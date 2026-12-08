// Halaman Timesheet: input jam, total otomatis, kirim (100% tersimpan di PostgreSQL).
import { useEffect, useRef, useState } from 'react'
import { timesheetRows } from '../data'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'

const DAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
const LEGACY_STORAGE_PREFIX = 'sidandi_timesheet_v1'

/** Jam valid: 0-24. Input kosong/tidak valid dihitung 0. */
const hitung = (v: string): number => Math.min(24, Math.max(0, Number(v) || 0))

function mondayOfThisWeek(): Date {
  const mon = new Date()
  mon.setHours(0, 0, 0, 0)
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7))
  return mon
}

/** Label minggu berjalan (Senin - Minggu), mis. "16 Nov – 22 Nov 2026". */
function weekLabel(mon: Date): string {
  const sun = new Date(mon)
  sun.setDate(mon.getDate() + 6)
  const f = (d: Date) => d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })
  return `${f(mon)} – ${f(sun)} ${sun.getFullYear()}`
}

function isoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

interface SavedSheet {
  jam: string[][]
  sent: boolean
}

function defaultSheet(): SavedSheet {
  return { jam: timesheetRows.map((r) => r.jam.map(String)), sent: false }
}

export default function TimesheetPage({
  active,
  owner = 'guest',
  authToken = '',
}: {
  active: boolean
  owner?: string
  authToken?: string
}) {
  const [monday] = useState(mondayOfThisWeek)
  const weekKey = isoDate(monday)
  const [companyId, setCompanyId] = useState<string>(() => getStoredCompanyId())
  const [sheet, setSheet] = useState<SavedSheet>(defaultSheet)
  const hydratedRef = useRef(false)
  const { jam, sent } = sheet

  useEffect(() => {
    const onCompanyChanged = () => {
      hydratedRef.current = false
      setCompanyId(getStoredCompanyId())
    }
    window.addEventListener('sidandi:company-changed', onCompanyChanged)
    return () => window.removeEventListener('sidandi:company-changed', onCompanyChanged)
  }, [])

  useEffect(() => {
    try {
      localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}:${owner}:${weekKey}`)
    } catch {
      // abaikan
    }
  }, [owner, weekKey])

  useEffect(() => {
    if (!active || !companyId) return
    const apiBase = resolvePreviewServerBase()
    if (!apiBase || !authToken) return
    const ctrl = new AbortController()
    fetch(`${apiBase.replace(/\/+$/, '')}/api/timesheets?week=${encodeURIComponent(weekKey)}`, {
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-Company-Id': companyId,
      },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const saved = data?.rows?.[0]
        if (
          saved &&
          Array.isArray(saved.jam) &&
          saved.jam.length === timesheetRows.length &&
          saved.jam.every((row: unknown) => Array.isArray(row) && row.length === DAYS.length)
        ) {
          setSheet({
            jam: saved.jam.map((row: unknown[]) => row.map(String)),
            sent: Boolean(saved.sent),
          })
        } else {
          setSheet(defaultSheet())
        }
        hydratedRef.current = true
      })
      .catch(() => {
        hydratedRef.current = true
      })
    return () => ctrl.abort()
  }, [active, authToken, weekKey, companyId])

  useEffect(() => {
    if (!active || !hydratedRef.current || !companyId) return
    const apiBase = resolvePreviewServerBase()
    if (!apiBase || !authToken) return
    const timer = window.setTimeout(() => {
      void fetch(`${apiBase.replace(/\/+$/, '')}/api/timesheets`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Company-Id': companyId,
        },
        body: JSON.stringify({ weekKey, rows: [sheet] }),
      }).catch(() => {})
    }, 500)
    return () => window.clearTimeout(timer)
  }, [active, authToken, weekKey, companyId, sheet])

  const setCell = (row: number, day: number, value: string) =>
    setSheet((prev) => ({
      ...prev,
      jam: prev.jam.map((r, ri) => (ri === row ? r.map((v, di) => (di === day ? value : v)) : r)),
    }))

  const rowTotals = jam.map((r) => r.reduce((s, v) => s + hitung(v), 0))
  const dayTotals = DAYS.map((_, d) => jam.reduce((s, r) => s + hitung(r[d]), 0))
  const grandTotal = dayTotals.reduce((a, b) => a + b, 0)
  const overDay = dayTotals.findIndex((t) => t > 24)

  return (
    <section id="timesheet" className={active ? 'on' : undefined}>
      <div className="head">
        <div>
          <h1>Timesheet</h1>
          <div className="sub">Catat jam kerja per proyek untuk minggu ini.</div>
        </div>
        <b>{weekLabel(monday)}</b>
      </div>

      <div className="card scroll">
        <table className="ts">
          <thead>
            <tr>
              <th>Proyek</th>
              {DAYS.map((d) => <th key={d}>{d}</th>)}
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {timesheetRows.map((row, r) => (
              <tr key={row.label}>
                <td><b>{row.label}</b></td>
                {DAYS.map((d, di) => (
                  <td key={d} style={{ padding: 8 }}>
                    <input
                      type="number"
                      min={0}
                      max={24}
                      value={jam[r][di]}
                      disabled={sent}
                      aria-label={`${row.label} ${d}`}
                      onChange={(e) => setCell(r, di, e.target.value)}
                    />
                  </td>
                ))}
                <td><b>{rowTotals[r]}</b></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ background: 'var(--th)' }}>
              <td><b>Total harian</b></td>
              {dayTotals.map((t, i) => (
                <td key={DAYS[i]} style={t > 24 ? { color: '#dc2626', fontWeight: 700 } : undefined}>{t}</td>
              ))}
              <td><b>{grandTotal} jam</b></td>
            </tr>
          </tfoot>
        </table>
      </div>

      {overDay >= 0 && (
        <div className="sub" role="alert" style={{ color: '#dc2626' }}>
          Total jam hari {DAYS[overDay]} melebihi 24 jam. Periksa kembali input Anda.
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className={`bd ${sent ? 'g' : 'a'}`}>
          {sent ? 'Terkirim – menunggu persetujuan' : 'Draf – belum dikirim'}
        </span>
        <div className="row">
          {sent && (
            <button className="btn" onClick={() => setSheet((p) => ({ ...p, sent: false }))}>
              Tarik Kembali
            </button>
          )}
          <button
            className="btn"
            disabled={sent || overDay >= 0}
            onClick={() => setSheet((p) => ({ ...p, sent: true }))}
          >
            Kirim untuk Persetujuan
          </button>
        </div>
      </div>
    </section>
  )
}
