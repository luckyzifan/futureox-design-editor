import type { SketchExportSize } from './export-metadata'

export type ExportDimensionScale = { unit: 'w' | 'h'; value: number }

export type ParsedExportScaleInput =
  | { ok: true; size: SketchExportSize }
  | { ok: false; reason: 'invalid_scale' | 'invalid_dimension' }

/** Parse a dialog scale entry supporting both multiplier (`2`, `1.5x`, `3×`)
 * and absolute dimension constraints (`100w`, `200h`, `512width`, `300height`). */
export function parseExportScaleInput(raw: string, maxSide: number): ParsedExportScaleInput {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return { ok: false, reason: 'invalid_scale' }
  const suffix = normalized.match(/(width|height|px|x|×|w|h)$/)?.[0] ?? ''
  const numericText = suffix ? normalized.slice(0, -suffix.length).trim() : normalized
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(numericText)) {
    return { ok: false, reason: suffix && suffix !== 'x' && suffix !== '×' ? 'invalid_dimension' : 'invalid_scale' }
  }
  const value = Number(numericText)
  if (!suffix || suffix === 'x' || suffix === '×') {
    if (!Number.isFinite(value) || value < 0.001 || value > 128) {
      return { ok: false, reason: 'invalid_scale' }
    }
    return { ok: true, size: { unit: 'x', value } }
  }
  const unit: 'w' | 'h' = suffix.startsWith('h') ? 'h' : 'w'
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > maxSide) {
    return { ok: false, reason: 'invalid_dimension' }
  }
  return { ok: true, size: { unit, value } }
}

/** Sketch "Export each checked artboard" supports PNG, JPEG, WebP, SVG, and PDF (vector & bitmap). */
export function supportsArtboardBatchFormat(format: string): boolean {
  return (
    format === 'png' ||
    format === 'jpeg' ||
    format === 'webp' ||
    format === 'svg' ||
    format === 'pdf' ||
    format === 'pdf-vector'
  )
}

export function artboardBatchFormatLabel(format: string, svgCompression: 'none' | 'gzip' = 'none'): string {
  switch (format) {
    case 'png': return 'PNG'
    case 'jpeg': return 'JPEG'
    case 'webp': return 'WebP'
    case 'svg': return svgCompression === 'gzip' ? 'SVGZ' : 'SVG'
    case 'pdf':
    case 'pdf-vector': return 'PDF'
    default: return format.toUpperCase()
  }
}

const COLOR_SPACE_TAG_SUFFIX =
  '(?:-(?:p3|srgb-linear|srgb|display-p3-linear|display-p3|rec2020|rec2100-linear|rec2100-pq|rec2100-hlg|a98-rgb|prophoto-rgb|xyz-d50|xyz-d65))'
const TRAILING_SCALE_WITH_COLOR_SPACE = new RegExp(`@[0-9.eE+-]+x(${COLOR_SPACE_TAG_SUFFIX}?)$`, 'i')

/** Replace the trailing `@<scale>x` suffix emitted by `exportRasterBatch` with
 * the semantic `@100w` / `@200h` dimension token while preserving any color-space tag. */
export function renameDimensionScaleAsset(name: string, dim: ExportDimensionScale): string {
  const slash = name.lastIndexOf('/')
  const dot = name.lastIndexOf('.')
  const hasExt = dot > slash + 1
  const stem = hasExt ? name.slice(0, dot) : name
  const ext = hasExt ? name.slice(dot) : ''
  const replaced = stem.replace(TRAILING_SCALE_WITH_COLOR_SPACE, `@${dim.value}${dim.unit}$1`)
  if (replaced !== stem) return `${replaced}${ext}`
  return `${stem}@${dim.value}${dim.unit}${ext}`
}
