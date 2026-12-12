// Panel Pengaturan "Save As JPEG Settings" (gaya Adobe Acrobat)
// Digunakan oleh halaman mandiri RasterizerPage maupun modal Pengaturan JPEG di ReferensiBundleModal.
import { useId } from 'react'
import {
  COLOR_PROFILE_POLICY_OPTIONS,
  DEFAULT_RASTERIZER_SETTINGS,
  JPEG_FORMAT_OPTIONS,
  JPEG_QUALITY_OPTIONS,
  RASTER_COLORSPACE_OPTIONS,
  RASTER_RESOLUTION_OPTIONS,
  type ColorProfilePolicy,
  type JpegFormatMode,
  type JpegQualityPreset,
  type RasterColorspace,
  type RasterResolutionDpi,
  type RasterizerSettings,
} from './pdfRasterizerEngine'

interface RasterizerSettingsPanelProps {
  settings: RasterizerSettings
  onChange: (next: RasterizerSettings) => void
  disabled?: boolean
  onResetDefaults?: () => void
  onSaveAsDefault?: () => void
  onOk?: () => void
  onCancel?: () => void
}

export function RasterizerSettingsPanel({
  settings,
  onChange,
  disabled = false,
  onResetDefaults,
  onSaveAsDefault,
  onOk,
  onCancel,
}: RasterizerSettingsPanelProps) {
  const uid = useId()

  function handleDefaults() {
    if (onResetDefaults) {
      onResetDefaults()
    } else {
      onChange({
        ...DEFAULT_RASTERIZER_SETTINGS,
        colorManagement: { ...DEFAULT_RASTERIZER_SETTINGS.colorManagement },
      })
    }
  }

  return (
    <div className="raster-settings-panel">
      <div className="raster-notice-box">
        <div>
          Halaman yang hanya memiliki satu gambar JPEG penuh akan dibiarkan tanpa ubahan{' '}
          <span style={{ opacity: 0.78 }}>
            (Pages that have only a single JPEG image covering the whole page will be left unchanged).
          </span>
        </div>
        <label
          className="row"
          style={{ gap: 6, margin: 0, cursor: 'pointer', fontSize: 11.5, userSelect: 'none' }}
        >
          <input
            type="checkbox"
            checked={settings.leaveSingleJpegUnchanged}
            disabled={disabled}
            onChange={(e) =>
              onChange({
                ...settings,
                leaveSingleJpegUnchanged: e.target.checked,
              })
            }
          />
          <span>Biarkan halaman JPEG tunggal tanpa ubahan</span>
        </label>
      </div>

      <fieldset className="raster-fieldset" disabled={disabled}>
        <legend>File Settings</legend>
        <div className="raster-field-row">
          <label htmlFor={`${uid}-gs-q`}>Grayscale:</label>
          <select
            id={`${uid}-gs-q`}
            value={settings.grayscaleQuality}
            onChange={(e) =>
              onChange({
                ...settings,
                grayscaleQuality: e.target.value as JpegQualityPreset,
              })
            }
          >
            {JPEG_QUALITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-color-q`}>Color:</label>
          <select
            id={`${uid}-color-q`}
            value={settings.colorQuality}
            onChange={(e) =>
              onChange({
                ...settings,
                colorQuality: e.target.value as JpegQualityPreset,
              })
            }
          >
            {JPEG_QUALITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-fmt`}>Format:</label>
          <select
            id={`${uid}-fmt`}
            value={settings.format}
            onChange={(e) =>
              onChange({
                ...settings,
                format: e.target.value as JpegFormatMode,
              })
            }
          >
            {JPEG_FORMAT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <fieldset className="raster-fieldset" disabled={disabled}>
        <legend>Color Management</legend>
        <div className="raster-field-row">
          <label htmlFor={`${uid}-cm-rgb`}>RGB:</label>
          <select
            id={`${uid}-cm-rgb`}
            value={settings.colorManagement.rgb}
            onChange={(e) =>
              onChange({
                ...settings,
                colorManagement: {
                  ...settings.colorManagement,
                  rgb: e.target.value as ColorProfilePolicy,
                },
              })
            }
          >
            {COLOR_PROFILE_POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-cm-cmyk`}>CMYK:</label>
          <select
            id={`${uid}-cm-cmyk`}
            value={settings.colorManagement.cmyk}
            onChange={(e) =>
              onChange({
                ...settings,
                colorManagement: {
                  ...settings.colorManagement,
                  cmyk: e.target.value as ColorProfilePolicy,
                },
              })
            }
          >
            {COLOR_PROFILE_POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-cm-gs`}>Grayscale:</label>
          <select
            id={`${uid}-cm-gs`}
            value={settings.colorManagement.grayscale}
            onChange={(e) =>
              onChange({
                ...settings,
                colorManagement: {
                  ...settings.colorManagement,
                  grayscale: e.target.value as ColorProfilePolicy,
                },
              })
            }
          >
            {COLOR_PROFILE_POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-cm-other`} style={{ opacity: 0.6 }}>
            Other:
          </label>
          <select id={`${uid}-cm-other`} value="not_applicable" disabled>
            <option value="not_applicable">Not applicable</option>
          </select>
        </div>
      </fieldset>

      <fieldset className="raster-fieldset" disabled={disabled}>
        <legend>Conversion</legend>
        <div className="raster-field-row">
          <label htmlFor={`${uid}-cs`}>Colorspace:</label>
          <select
            id={`${uid}-cs`}
            value={settings.colorspace}
            onChange={(e) =>
              onChange({
                ...settings,
                colorspace: e.target.value as RasterColorspace,
              })
            }
          >
            {RASTER_COLORSPACE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="raster-field-row">
          <label htmlFor={`${uid}-dpi`}>Resolution:</label>
          <select
            id={`${uid}-dpi`}
            value={settings.resolutionDpi}
            onChange={(e) =>
              onChange({
                ...settings,
                resolutionDpi: Number(e.target.value) as RasterResolutionDpi,
              })
            }
          >
            {RASTER_RESOLUTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <div
        className="row"
        style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
      >
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn o" disabled={disabled} onClick={handleDefaults}>
            Defaults
          </button>
          {onSaveAsDefault && (
            <button type="button" className="btn o" disabled={disabled} onClick={onSaveAsDefault}>
              Simpan sebagai Default
            </button>
          )}
        </div>
        {(onOk || onCancel) && (
          <div className="row" style={{ gap: 8, marginLeft: 'auto' }}>
            {onOk && (
              <button type="button" className="btn p" disabled={disabled} onClick={onOk}>
                OK
              </button>
            )}
            {onCancel && (
              <button type="button" className="btn o" disabled={disabled} onClick={onCancel}>
                Cancel
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
