import { MAX_LAYOUT_GRIDS, type LayoutGrid } from '../../model'
import { figmaColorToOpaqueColor, hexToFigmaColor, type FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import type { StoredFigmaLayoutGrid } from './plugin-data'

function gridRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', `${label} must be an object`)
  return value as Record<string, unknown>
}

function gridFinite(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new PluginApiError('invalid_value', `${label} must be between ${min} and ${max}`)
  return value
}

/** Validate a Figma plugin layoutGrids array (bounded, finite values; Auto
 * counts are marshaled to 0 across the guest bridge by prelude.ts). */
export function validateFigmaLayoutGrids(value: unknown, maxItems = MAX_LAYOUT_GRIDS): StoredFigmaLayoutGrid[] {
  if (!Array.isArray(value) || value.length > maxItems)
    throw new PluginApiError('invalid_value', `layoutGrids must be an array of at most ${maxItems} layout grids`)
  return value.map(item => {
    const grid = gridRecord(item, 'layoutGrid')
    if (grid.pattern !== 'GRID' && grid.pattern !== 'COLUMNS' && grid.pattern !== 'ROWS')
      throw new PluginApiError('invalid_value', `Unsupported layoutGrid pattern ${String(grid.pattern)}`)
    const pattern = grid.pattern
    const sectionSize = grid.sectionSize === undefined ? 10 : gridFinite(grid.sectionSize, 'sectionSize', 0.01, 1e5)
    const out: StoredFigmaLayoutGrid = { pattern, sectionSize }
    if (grid.visible !== undefined) {
      if (typeof grid.visible !== 'boolean') throw new PluginApiError('invalid_value', 'visible must be a boolean')
      out.visible = grid.visible
    }
    if (grid.alignment !== undefined) {
      const alignment = String(grid.alignment)
      if (!['MIN', 'MAX', 'CENTER', 'STRETCH'].includes(alignment))
        throw new PluginApiError('invalid_value', `Unsupported layoutGrid alignment ${alignment}`)
      out.alignment = alignment as StoredFigmaLayoutGrid['alignment']
    }
    if (grid.gutterSize !== undefined) out.gutterSize = gridFinite(grid.gutterSize, 'gutterSize', 0, 1e5)
    if (grid.offset !== undefined) out.offset = gridFinite(grid.offset, 'offset', 0, 1e5)
    if (grid.count !== undefined) {
      const count = gridFinite(grid.count, 'count', 0, 64)
      if (!Number.isInteger(count)) throw new PluginApiError('invalid_value', 'count must be an integer')
      out.count = count
    }
    if (grid.color !== undefined) {
      const c = gridRecord(grid.color, 'color')
      out.color = {
        r: gridFinite(c.r, 'color.r', 0, 1),
        g: gridFinite(c.g, 'color.g', 0, 1),
        b: gridFinite(c.b, 'color.b', 0, 1),
        a: c.a === undefined ? 0.1 : gridFinite(c.a, 'color.a', 0, 1),
      }
    }
    return out
  })
}

const toDocumentAxis = (pattern: StoredFigmaLayoutGrid['pattern']): LayoutGrid['axis'] =>
  pattern === 'COLUMNS' ? 'column' : pattern === 'ROWS' ? 'row' : 'uniform'

const toFigmaPattern = (axis: LayoutGrid['axis']): StoredFigmaLayoutGrid['pattern'] =>
  axis === 'column' ? 'COLUMNS' : axis === 'row' ? 'ROWS' : 'GRID'

const toDocumentAlignment = (alignment: StoredFigmaLayoutGrid['alignment']): NonNullable<LayoutGrid['alignment']> => {
  switch (alignment) {
    case 'MIN': return 'start'
    case 'MAX': return 'end'
    case 'CENTER': return 'center'
    default: return 'stretch'
  }
}

const toFigmaAlignment = (alignment: LayoutGrid['alignment'] | undefined): NonNullable<StoredFigmaLayoutGrid['alignment']> => {
  switch (alignment) {
    case 'start': return 'MIN'
    case 'end': return 'MAX'
    case 'center': return 'CENTER'
    default: return 'STRETCH'
  }
}

/** Figma plugin LayoutGrid -> kernel document LayoutGrid. The caller has already
 * validated the bounded Figma values. Uniform GRID uses count 0 and a section size. */
export function figmaLayoutGridToDocument(grid: StoredFigmaLayoutGrid, colorSpace: FigmaColorSpace = 'srgb'): LayoutGrid {
  const axis = toDocumentAxis(grid.pattern)
  const uniform = axis === 'uniform'
  const parsed = grid.color
    ? figmaColorToOpaqueColor(grid.color, colorSpace)
    : { color: '#ff0000', alpha: 0.1, r: 1, g: 0, b: 0 }
  return {
    axis,
    count: uniform ? 0 : grid.count ?? 0,
    gutter: uniform ? 0 : grid.gutterSize ?? 0,
    margin: uniform ? 0 : grid.offset ?? 0,
    color: parsed.color,
    opacity: parsed.alpha,
    visible: grid.visible ?? true,
    alignment: toDocumentAlignment(grid.alignment),
    sectionSize: grid.sectionSize ?? 10,
  }
}

export function figmaLayoutGridsToDocument(grids: readonly StoredFigmaLayoutGrid[], colorSpace: FigmaColorSpace = 'srgb'): LayoutGrid[] {
  return grids.map(grid => figmaLayoutGridToDocument(grid, colorSpace))
}

/** Kernel document LayoutGrid -> Figma plugin LayoutGrid for style and node reads. */
export function documentLayoutGridToFigma(grid: LayoutGrid, colorSpace: FigmaColorSpace = 'srgb'): StoredFigmaLayoutGrid {
  const uniform = grid.axis === 'uniform'
  const color = hexToFigmaColor(grid.color, colorSpace)
  const alpha = Math.max(0, Math.min(1, (color.a ?? 1) * grid.opacity))
  return {
    pattern: toFigmaPattern(grid.axis),
    sectionSize: grid.sectionSize ?? 10,
    visible: grid.visible,
    alignment: toFigmaAlignment(grid.alignment),
    gutterSize: uniform ? 0 : grid.gutter,
    offset: uniform ? 0 : grid.margin,
    count: uniform ? 0 : grid.count,
    color: { r: color.r, g: color.g, b: color.b, a: alpha },
  }
}

export function documentLayoutGridsToFigma(grids: readonly LayoutGrid[], colorSpace: FigmaColorSpace = 'srgb'): StoredFigmaLayoutGrid[] {
  return grids.map(grid => documentLayoutGridToFigma(grid, colorSpace))
}
