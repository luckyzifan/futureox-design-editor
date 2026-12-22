import type { AutomationExtension } from '../../automation'
import { AutomationError } from '../../automation/types'
import { allParents } from '../../geometry'
import { MAX_LAYOUT_GRIDS, type DesignDocument, type LayoutGrid } from '../../model'
import { figmaColorToOpaqueColor, hexToFigmaColor, type FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import { figmaType } from './node-type'
import type { StoredFigmaLayoutGrid } from './plugin-data'
import { boolean, finite, record } from './value-guards'

export const PLUGIN_MAX_LAYOUT_GRIDS = Math.min(MAX_LAYOUT_GRIDS, 32)

export function supportsLayoutGridsType(type: string): boolean {
  return type === 'FRAME' || type === 'COMPONENT' || type === 'INSTANCE'
}

export function validateLayoutGrids(value: unknown): StoredFigmaLayoutGrid[] {
  if (!Array.isArray(value) || value.length > PLUGIN_MAX_LAYOUT_GRIDS) {
    throw new PluginApiError('invalid_value', `layoutGrids must be an array of at most ${PLUGIN_MAX_LAYOUT_GRIDS} layout grids`)
  }
  const outList: StoredFigmaLayoutGrid[] = []
  for (let index = 0; index < value.length; index++) {
    const grid = record(value[index], 'layoutGrid')
    const pattern = grid.pattern
    if (pattern !== 'GRID' && pattern !== 'COLUMNS' && pattern !== 'ROWS') {
      throw new PluginApiError('invalid_value', `Unsupported layoutGrid pattern ${String(pattern)}`)
    }
    const sectionSize = grid.sectionSize === undefined ? 10 : finite(grid.sectionSize, 'sectionSize', 0.01, 1e5)
    const out: StoredFigmaLayoutGrid = { pattern, sectionSize }
    if (grid.visible !== undefined) out.visible = boolean(grid.visible, 'visible')
    if (grid.alignment !== undefined) {
      const alignment = grid.alignment
      if (alignment !== 'MIN' && alignment !== 'MAX' && alignment !== 'CENTER' && alignment !== 'STRETCH') {
        throw new PluginApiError('invalid_value', `Unsupported layoutGrid alignment ${String(alignment)}`)
      }
      out.alignment = alignment
    }
    if (grid.gutterSize !== undefined) out.gutterSize = finite(grid.gutterSize, 'gutterSize', 0, 1e5)
    if (grid.offset !== undefined) out.offset = finite(grid.offset, 'offset', 0, 1e5)
    if (pattern === 'COLUMNS' || pattern === 'ROWS') {
      if (grid.count === undefined) {
        throw new PluginApiError('invalid_value', 'count is required for COLUMNS and ROWS layout grids')
      }
      const count = finite(grid.count, 'count', 0, 64)
      if (!Number.isInteger(count)) {
        throw new PluginApiError('invalid_value', 'count must be an integer from 0 to 64')
      }
      out.count = count
    } else if (grid.count !== undefined) {
      const count = finite(grid.count, 'count', 0, 64)
      if (!Number.isInteger(count) || count !== 0) {
        throw new PluginApiError('invalid_value', 'count is not supported on GRID layout grids')
      }
    }
    if (grid.color !== undefined) {
      const c = record(grid.color, 'color')
      out.color = {
        r: finite(c.r, 'color.r', 0, 1),
        g: finite(c.g, 'color.g', 0, 1),
        b: finite(c.b, 'color.b', 0, 1),
        a: c.a === undefined ? 0.1 : finite(c.a, 'color.a', 0, 1),
      }
    }
    outList.push(out)
  }
  return outList
}

export const figmaPluginLayoutGridsExtension: AutomationExtension = {
  name: 'plugin.figma.setLayoutGrids',
  description: 'Replace Figma layoutGrids on a frame, component, or instance and detach any bound grid style.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      grids: { type: 'array', maxItems: PLUGIN_MAX_LAYOUT_GRIDS },
    },
    required: ['id', 'grids'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>, context) {
    const id = String(params.id)
    const grids = params.grids as LayoutGrid[]
    const target = doc.nodes[id]
    if (!target) throw new AutomationError('not_found', 'Node does not exist')
    if (target.kind !== 'frame' || !supportsLayoutGridsType(figmaType(target))) {
      throw new AutomationError('invalid_kind', 'layoutGrids is only available on frames, components, and instances')
    }
    const parents = allParents(doc)
    for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
      if (doc.nodes[at].locked && !context.allowLockedIds?.has(at)) {
        throw new AutomationError('locked_node', `Node ${at} is locked`)
      }
    }
    delete target.layoutGrid
    if (grids.length > 0) {
      target.layoutGrids = structuredClone(grids)
      if (doc.schemaVersion < 12) doc.schemaVersion = 12
    } else {
      delete target.layoutGrids
    }
    if (target.styleRefs?.layoutGrids !== undefined) {
      const nextRefs = { ...target.styleRefs }
      delete nextRefs.layoutGrids
      if (Object.keys(nextRefs).length) target.styleRefs = nextRefs
      else delete target.styleRefs
    }
    return { id, count: grids.length }
  },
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
