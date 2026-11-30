// Halaman Timesheet: input jam, total otomatis, kirim.
// Draf disimpan di browser per pengguna per minggu, jadi tidak hilang saat refresh.
import { useEffect, useState } from 'react'
import { timesheetRows } from '../data'

const DAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
const STORAGE_PREFIX = 'sidandi_timesheet_v1'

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

function loadSheet(key: string): SavedSheet {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null')
    const ok =
      parsed &&
      Array.isArray(parsed.jam) &&
      parsed.jam.length === timesheetRows.length &&
      parsed.jam.every((r: unknown) => Array.isArray(r) && r.length === DAYS.length)
    if (ok) return { jam: parsed.jam.map((r: unknown[]) => r.map(String)), sent: !!parsed.sent }
  } catch {
    // abaikan: pakai nilai awal
  }
  return defaultSheet()
}

export default function TimesheetPage({ active, owner = 'guest' }: { active: boolean; owner?: string }) {
  const [monday] = useState(mondayOfThisWeek)
  const storageKey = `${STORAGE_PREFIX}:${owner}:${isoDate(monday)}`
  const [sheet, setSheet] = useState<SavedSheet>(() => loadSheet(storageKey))
  const { jam, sent } = sheet

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(sheet))
    } catch {
      // abaikan jika penyimpanan penuh/diblokir
    }
  }, [storageKey, sheet])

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
