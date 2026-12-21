import type { DesignDocument, DesignNode } from '../../model'
import { readLayerExportRegionFlags } from '../../export-metadata'

export type FigmaExportSetting =
  | {
    format: 'PNG' | 'JPG'
    suffix: string
    contentsOnly: boolean
    useAbsoluteBounds: boolean
    constraint: { type: 'SCALE'; value: number }
  }
  | {
    format: 'SVG' | 'PDF'
    suffix: string
    contentsOnly: boolean
    useAbsoluteBounds: boolean
  }

/** Convert representable local layer export presets into read-only Figma ExportSettings.
 * Local-only formats (webp, avif, tiff, heic, eps) are omitted rather than coerced. */
export function toFigmaExportSettings(doc: DesignDocument, node: DesignNode): FigmaExportSetting[] {
  const settings = node.exportSettings
  if (!Array.isArray(settings) || !settings.length) return []
  const out: FigmaExportSetting[] = []
  const regionFlags = readLayerExportRegionFlags(doc, node)
  for (const [index, item] of settings.entries()) {
    if (!item || typeof item !== 'object') continue
    const suffix = typeof item.suffix === 'string' ? item.suffix : ''
    const flags = regionFlags[index]
    if (item.format === 'png' || item.format === 'jpeg' || item.format === 'jpg') {
      const scale = typeof item.scale === 'number' && Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1
      out.push({
        format: item.format === 'png' ? 'PNG' : 'JPG',
        suffix,
        ...flags,
        constraint: { type: 'SCALE', value: scale },
      })
    } else if (item.format === 'svg') {
      out.push({ format: 'SVG', suffix, ...flags })
    } else if (item.format === 'pdf' || item.format === 'pdf-vector') {
      out.push({ format: 'PDF', suffix, ...flags })
    }
  }
  return out
}
