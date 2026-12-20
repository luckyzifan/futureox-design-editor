import type { ExportSetting } from '../../model'

export type FigmaExportSetting =
  | {
    format: 'PNG' | 'JPG'
    suffix: string
    contentsOnly: boolean
    constraint: { type: 'SCALE'; value: number }
  }
  | {
    format: 'SVG' | 'PDF'
    suffix: string
    contentsOnly: boolean
  }

/** Convert representable local layer export presets into read-only Figma ExportSettings.
 * Local-only formats (webp, avif, tiff, heic, eps) are omitted rather than coerced. */
export function toFigmaExportSettings(settings: readonly ExportSetting[] | undefined): FigmaExportSetting[] {
  if (!Array.isArray(settings) || !settings.length) return []
  const out: FigmaExportSetting[] = []
  for (const item of settings) {
    if (!item || typeof item !== 'object') continue
    const suffix = typeof item.suffix === 'string' ? item.suffix : ''
    const contentsOnly = item.includeBoundingBox === undefined ? true : item.includeBoundingBox
    if (item.format === 'png' || item.format === 'jpeg' || item.format === 'jpg') {
      const scale = typeof item.scale === 'number' && Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1
      out.push({
        format: item.format === 'png' ? 'PNG' : 'JPG',
        suffix,
        contentsOnly,
        constraint: { type: 'SCALE', value: scale },
      })
    } else if (item.format === 'svg') {
      out.push({ format: 'SVG', suffix, contentsOnly })
    } else if (item.format === 'pdf' || item.format === 'pdf-vector') {
      out.push({ format: 'PDF', suffix, contentsOnly })
    }
  }
  return out
}
