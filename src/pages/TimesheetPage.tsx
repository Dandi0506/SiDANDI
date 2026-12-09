// Halaman Timesheet: input jam, total otomatis, kirim (100% tersimpan di PostgreSQL).
import { useCallback, useEffect, useRef, useState } from 'react'
import { timesheetRows } from '../data'
import { resolvePreviewServerBase } from '../previewPdfServer'
import { getStoredCompanyId } from '../companyContext'
import { ConfirmDialog, type ConfirmDialogState } from '../components/ConfirmDialog'
import { TableSkeletonRows } from '../components/ui/TableSkeletonRows'
import { useToast } from '../components/toastContext'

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
  activeCompanyId = '',
}: {
  active: boolean
  owner?: string
  authToken?: string
  activeCompanyId?: string
}) {
  const toast = useToast()
  const [monday] = useState(mondayOfThisWeek)
  const weekKey = isoDate(monday)
  const resolvedCompanyId = activeCompanyId || getStoredCompanyId()
  const [sheet, setSheet] = useState<SavedSheet>(defaultSheet)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null)
  const hydratedRef = useRef(false)
  const debounceTimerRef = useRef<number | null>(null)
  const { jam, sent } = sheet

  useEffect(() => {
    try {
      localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}:${owner}:${weekKey}`)
    } catch {
      // abaikan
    }
  }, [owner, weekKey])

  const persistSheetNow = useCallback(
    async (targetSheet: SavedSheet): Promise<boolean> => {
      if (!resolvedCompanyId || !authToken || !hydratedRef.current) return false
      const apiBase = resolvePreviewServerBase()
      if (!apiBase) return false
      setSaving(true)
      try {
        const res = await fetch(`${apiBase.replace(/\/+$/, '')}/api/timesheets`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'X-Company-Id': resolvedCompanyId,
          },
          body: JSON.stringify({ weekKey, rows: [targetSheet] }),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data?.error || `Gagal menyimpan timesheet (kode ${res.status}).`)
        }
        setErrorMsg('')
        return true
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menyimpan timesheet ke server.'
        setErrorMsg(msg)
        toast.error(msg)
        return false
      } finally {
        setSaving(false)
      }
    },
    [authToken, resolvedCompanyId, toast, weekKey]
  )

  useEffect(() => {
    hydratedRef.current = false
    if (!active || !resolvedCompanyId) return
    const apiBase = resolvePreviewServerBase()
    if (!apiBase || !authToken) return
    const ctrl = new AbortController()
    let cancelled = false

    const loadTimesheet = async () => {
      setLoading(true)
      setErrorMsg('')
      try {
        const res = await fetch(
          `${apiBase.replace(/\/+$/, '')}/api/timesheets?week=${encodeURIComponent(weekKey)}`,
          {
            signal: ctrl.signal,
            headers: {
              Authorization: `Bearer ${authToken}`,
              'X-Company-Id': resolvedCompanyId,
            },
          }
        )
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          throw new Error(body?.error || `Gagal memuat timesheet (kode ${res.status}).`)
        }
        const data = await res.json().catch(() => ({}))
        if (cancelled || ctrl.signal.aborted) return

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
        // Hanya tandai terhidrasi jika GET berhasil penuh (jangan pernah menimpa DB jika abort/error)
        hydratedRef.current = true
      } catch (err) {
        if (cancelled || ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat timesheet dari server.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadTimesheet()
    return () => {
      cancelled = true
      ctrl.abort()
    }
  }, [active, authToken, weekKey, resolvedCompanyId])

  useEffect(() => {
    if (!active || !hydratedRef.current || !resolvedCompanyId) return
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      void persistSheetNow(sheet)
    }, 500)
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }
  }, [active, resolvedCompanyId, sheet, persistSheetNow])

  const setCell = (row: number, day: number, rawValue: string) => {
    const clean =
      rawValue === ''
        ? ''
        : String(Math.min(24, Math.max(0, Number.parseFloat(rawValue) || 0)))
    setSheet((prev) => ({
      ...prev,
      jam: prev.jam.map((r, ri) => (ri === row ? r.map((v, di) => (di === day ? clean : v)) : r)),
    }))
  }

  async function handleSubmitTimesheet() {
    if (overDay >= 0 || sent) return
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const next = { ...sheet, sent: true }
    setSheet(next)
    const ok = await persistSheetNow(next)
    if (ok) {
      toast.success('Timesheet berhasil dikirim untuk persetujuan.')
    }
  }

  function requestWithdrawTimesheet() {
    setConfirmState({
      title: 'Tarik Kembali Timesheet?',
      description: 'Status timesheet akan kembali ke Draf sehingga Anda dapat mengubah jam kerja kembali.',
      confirmLabel: 'Ya, Tarik Kembali',
      tone: 'warn',
      onConfirm: async () => {
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current)
          debounceTimerRef.current = null
        }
        const next = { ...sheet, sent: false }
        setSheet(next)
        const ok = await persistSheetNow(next)
        if (ok) {
          toast.info('Timesheet dikembalikan ke Draf.')
        }
      },
    })
  }

  const rowTotals = jam.map((r) => r.reduce((s, v) => s + hitung(v), 0))
  const dayTotals = DAYS.map((_, d) => jam.reduce((s, r) => s + hitung(r[d]), 0))
  const grandTotal = dayTotals.reduce((a, b) => a + b, 0)
  const overDay = dayTotals.findIndex((t) => t > 24)

  return (
    <section id="timesheet" className={active ? 'on' : undefined}>
      {errorMsg && (
        <div className="alert err" role="alert" style={{ marginBottom: 12 }}>
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="card scroll">
          <table className="ts">
            <thead>
              <tr>
                <th>Proyek</th>
                {DAYS.map((d) => (
                  <th key={d}>{d}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              <TableSkeletonRows cols={DAYS.length + 2} rows={4} ariaLabel="Memuat data timesheet" />
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card scroll">
          <table className="ts">
            <thead>
              <tr>
                <th>Proyek</th>
                {DAYS.map((d) => (
                  <th key={d}>{d}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {timesheetRows.map((row, r) => (
                <tr key={row.label}>
                  <td>
                    <b>{row.label}</b>
                  </td>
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
                  <td>
                    <b>{rowTotals[r]}</b>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ background: 'var(--th)' }}>
                <td>
                  <b>Total harian</b>
                </td>
                {dayTotals.map((t, i) => (
                  <td
                    key={DAYS[i]}
                    style={t > 24 ? { color: 'var(--err)', fontWeight: 700 } : undefined}
                  >
                    {t}
                  </td>
                ))}
                <td>
                  <b>{grandTotal} jam</b>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {overDay >= 0 && (
        <div className="sub" role="alert" style={{ color: 'var(--err)' }}>
          Total jam hari {DAYS[overDay]} melebihi 24 jam. Periksa kembali input Anda.
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
          <span className={`bd ${sent ? 'g' : 'a'}`}>
            {sent ? 'Terkirim – menunggu persetujuan' : 'Draf – belum dikirim'}
          </span>
          <b>{weekLabel(monday)}</b>
          {saving && <span style={{ fontSize: 12, color: 'var(--mut)' }}>Menyimpan…</span>}
        </div>
        <div className="row">
          {sent && (
            <button type="button" className="btn o" onClick={requestWithdrawTimesheet} disabled={saving}>
              Tarik Kembali
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={sent || overDay >= 0 || loading || saving}
            onClick={() => void handleSubmitTimesheet()}
          >
            Kirim untuk Persetujuan
          </button>
        </div>
      </div>

      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </section>
  )
}
