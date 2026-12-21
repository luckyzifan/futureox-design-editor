import type { LayoutGrid } from '../../model'
import { figmaColorToOpaqueColor, hexToFigmaColor, type FigmaColorSpace } from './colors'
import type { StoredFigmaLayoutGrid } from './plugin-data'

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
