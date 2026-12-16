import { blendModes, exportSuffixHasForbiddenCharacters, MAX_LAYOUT_GRIDS, type Blend, type DesignNode, type ExportSetting, type LayoutGrid } from './model'
import type { PrototypeOverflow } from './prototype'
import { supportsLayerRasterRegion } from './export-metadata'

export function figBlendMode(raw: unknown): Blend | 'pass-through' | undefined {
  if (raw === undefined || raw === 'NORMAL' || raw === 'UNSET') return 'normal'
  if (raw === 'PASS_THROUGH') return 'pass-through'
  if (raw === 'PLUS_DARKER') return 'plus-darker'
  if (raw === 'PLUS_LIGHTER') return 'plus-lighter'
  if (typeof raw !== 'string') return undefined
  const mapped = raw.toLowerCase().replaceAll('_', '-') as Blend
  return blendModes.includes(mapped) ? mapped : undefined
}

const f32Scratch = new DataView(new ArrayBuffer(4))
/** Half the distance to the next binary32 magnitude, matching Rust f32 rounding error. */
function f32HalfUlp(value: number): number {
  const magnitude = Math.abs(Math.fround(value))
  if (!Number.isFinite(magnitude)) return Number.NaN
  f32Scratch.setFloat32(0, magnitude)
  const bits = f32Scratch.getUint32(0)
  if (bits >= 0x7f7fffff) return Number.NaN
  f32Scratch.setUint32(0, bits + 1)
  return (f32Scratch.getFloat32(0) - magnitude) / 2
}

export function figArcData(arcData: any): DesignNode['arc'] | undefined {
  if (!arcData || typeof arcData !== 'object') return undefined
  const start = arcData.startingAngle ?? 0
  const end = arcData.endingAngle ?? 0
  const inner = arcData.innerRadius ?? 0
  if (![start, end, inner].every(v => typeof v === 'number' && Number.isFinite(v))) return undefined
  if (inner < 0 || inner > 1) return undefined
  let sweep = end - start
  // Kiwi stores both endpoint angles as f32. Subtracting rounded endpoints for
  // a nonzero start can land just outside ±2π (or inside it without the exact
  // full-circle marker). Restore ±2π only within the endpoints' f32 rounding
  // error; partial arcs and invalid multi-turn sweeps stay as decoded.
  const tolerance = f32HalfUlp(start) + f32HalfUlp(end)
  if (Number.isFinite(tolerance) && tolerance > 0 &&
      Math.abs(Math.abs(sweep) - Math.PI * 2) <= tolerance)
    sweep = Math.sign(sweep) * Math.PI * 2
  return { startAngle: start, sweepAngle: sweep, innerRadius: inner }
}

const exportFormats = new Map<string, ExportSetting['format']>([
  ['PNG', 'png'], ['JPG', 'jpeg'], ['JPEG', 'jpeg'], ['SVG', 'svg'], ['SVG_STRING', 'svg'],
  ['PDF', 'pdf'],
])

export type FigRetainedExportField = {
  index: number
  fields: {
    absoluteSize?: number
    visibleScaleType?: 1 | 2
    useAbsoluteBounds?: boolean
    contentsOnly?: boolean
    colorProfile?: 'SRGB' | 'DISPLAY_P3'
    svgIncludeId?: boolean
    svgOutlineText?: boolean
    svgSimplifyStroke?: boolean
  }
}

export function figExportSettings(value: unknown, allowAbsolute = false): {
  settings: ExportSetting[]
  retainedFields?: FigRetainedExportField[]
  incomplete: boolean
} {
  const settings: ExportSetting[] = []
  const retainedFields: FigRetainedExportField[] = []
  if (!Array.isArray(value)) return { settings, incomplete: true }
  let incomplete = value.length > 16
  value.slice(0, 16).forEach((item, rawIndex) => {
    const format = exportFormats.get(item?.imageType)
    const constraint = item?.constraint
    let scale: number | undefined
    let absEntry: { absoluteSize: number; visibleScaleType: 1 | 2 } | undefined
    if (!constraint) {
      scale = 1
    } else if (['SCALE', 'CONTENT_SCALE'].includes(constraint.type)) {
      if (typeof constraint.value === 'number' && Number.isFinite(constraint.value) && constraint.value >= 0.001 && constraint.value <= 128) {
        scale = constraint.value
      }
    } else if (allowAbsolute && ['CONTENT_WIDTH', 'WIDTH', 'CONTENT_HEIGHT', 'HEIGHT'].includes(constraint.type)) {
      const px = constraint.value
      if (typeof px === 'number' && Number.isInteger(px) && px >= 1 && px <= 16384) {
        scale = 0
        absEntry = {
          absoluteSize: px,
          visibleScaleType: ['CONTENT_WIDTH', 'WIDTH'].includes(constraint.type) ? 1 : 2,
        }
      }
    }
    const suffix = item?.suffix ?? ''
    if (!format || scale === undefined || typeof suffix !== 'string' ||
        suffix.length > 80 || exportSuffixHasForbiddenCharacters(suffix)) {
      incomplete = true
      return
    }
    const outIndex = settings.length
    const includeBoundingBox = item.useAbsoluteBounds === true
    settings.push({ id: `fig-export-${rawIndex}`, format, scale, suffix, ...(includeBoundingBox ? { includeBoundingBox } : {}) })
    const rowFields: FigRetainedExportField['fields'] = { ...(absEntry ?? {}) }
    if (item.useAbsoluteBounds === true) rowFields.useAbsoluteBounds = true
    if (item.contentsOnly === false) rowFields.contentsOnly = false
    if (item.colorProfile === 'SRGB') rowFields.colorProfile = 'SRGB'
    if (item.colorProfile === 'DISPLAY_P3' || item.colorProfile === 'DISPLAY_P3_V4') rowFields.colorProfile = 'DISPLAY_P3'
    if (item.svgIdAttribute === true || item.svgIncludeId === true) rowFields.svgIncludeId = true
    if (item.svgOutlineText === false) rowFields.svgOutlineText = false
    if (item.svgSimplifyStroke === false) rowFields.svgSimplifyStroke = false
    if (Object.keys(rowFields).length) retainedFields.push({ index: outIndex, fields: rowFields })
    // Retain executable options above; keep incomplete honest for Figma options
    // that still alter output outside our supported export controls.
    incomplete ||= (item.useAbsoluteBounds !== undefined && typeof item.useAbsoluteBounds !== 'boolean') ||
      (!supportsLayerRasterRegion(format) && (item.useAbsoluteBounds === true || item.contentsOnly === false)) ||
      item.svgSimplifyStroke === false || item.svgAnimated === true ||
      item.svgForceStrokeMasks === true || item.svgDataName === true ||
      item.useBicubicSampler === true ||
      (item.colorProfile !== undefined && !['DOCUMENT', 'SRGB', 'DISPLAY_P3', 'DISPLAY_P3_V4'].includes(item.colorProfile))
  })
  return {
    settings,
    ...(retainedFields.length ? { retainedFields } : {}),
    incomplete,
  }
}

const alignments = new Map<string, NonNullable<LayoutGrid['alignment']>>([
  ['MIN', 'start'], ['MAX', 'end'], ['CENTER', 'center'], ['STRETCH', 'stretch'],
])

export function figLayoutGrids(value: unknown): { grids: LayoutGrid[]; incomplete: boolean } {
  const grids: LayoutGrid[] = []
  if (!Array.isArray(value)) return { grids, incomplete: true }
  let incomplete = value.length > MAX_LAYOUT_GRIDS
  for (const grid of value.slice(0, MAX_LAYOUT_GRIDS)) {
    const alignment = grid?.pattern === 'GRID' ? 'start' : alignments.get(grid?.type)
    const axis = grid?.pattern === 'GRID' ? 'uniform' :
      grid?.pattern === 'STRIPES' ? grid.axis === 'X' ? 'column' : grid.axis === 'Y' ? 'row' : undefined : undefined
    const sectionSize = alignment === 'stretch' ? undefined : grid?.sectionSize
    const count = axis === 'uniform' || grid?.numSections === 0x7fffffff ? 0 : grid?.numSections
    const gutter = axis === 'uniform' ? 0 : grid?.gutterSize ?? 0
    const margin = alignment === 'center' || axis === 'uniform' ? 0 : grid?.offset ?? 0
    const { r = 1, g = 0, b = 0, a = 0.1 } = grid?.color ?? {}
    if (!axis || !alignment || !Number.isInteger(count) || count < 0 || count > 64 ||
        (alignment === 'stretch' ? !count : !Number.isFinite(sectionSize) || sectionSize < 0.01 || sectionSize > 1e7) ||
        ![gutter, margin].every(n => Number.isFinite(n) && n >= 0 && n <= 1e7) ||
        ![r, g, b, a].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      incomplete = true
      continue
    }
    const color = '#' + [r, g, b].map(n => Math.round(n * 255).toString(16).padStart(2, '0')).join('')
    grids.push({ axis, alignment, ...(sectionSize === undefined ? {} : { sectionSize }), count, gutter, margin,
      color, opacity: a, visible: grid.visible !== false })
  }
  return { grids, incomplete }
}

export function figPrototypeOverflow(value: unknown): PrototypeOverflow | undefined {
  switch (value) {
    case 'NONE': case 'NO_SCROLLING': return 'none'
    case 'HORIZONTAL': case 'HORIZONTAL_SCROLLING': return 'horizontal'
    case 'VERTICAL': case 'VERTICAL_SCROLLING': return 'vertical'
    case 'BOTH': case 'BOTH_DIRECTIONS': case 'HORIZONTAL_AND_VERTICAL': case 'HORIZONTAL_AND_VERTICAL_SCROLLING': return 'both'
  }
}
