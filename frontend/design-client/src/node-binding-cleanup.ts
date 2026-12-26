import type { DesignNode, LayoutGrid } from './model'
import type { StyleField } from './style-stack'

export type LayoutGridBindingField = 'count' | 'sectionSize' | 'gutterSize' | 'offset' | 'color'

/** Remove exact variable binding paths from a node, deleting `node.bindings` when empty. */
export function clearNodeBindings(node: DesignNode, paths: readonly string[]): boolean {
  if (!node.bindings || !paths.length) return false
  const remove = new Set(paths)
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (remove.has(path)) changed = true
    else next[path] = id
  }
  if (!changed) return false
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
  return true
}

/** Remove variable bindings matching `drop`, deleting `node.bindings` when empty. */
export function clearNodeBindingsMatching(node: DesignNode, drop: (path: string) => boolean): boolean {
  if (!node.bindings) return false
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (drop(path)) changed = true
    else next[path] = id
  }
  if (!changed) return false
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
  return true
}

/** Remap or drop index-addressed `layoutGrids.<index>.<field>` bindings when layout grids are removed or reordered. */
export function remapLayoutGridBindings(
  node: DesignNode,
  mapIndex: (at: number) => number | undefined,
): boolean {
  if (!node.bindings) return false
  const prefix = 'layoutGrids.'
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (!path.startsWith(prefix)) {
      next[path] = id
      continue
    }
    const rest = path.slice(prefix.length)
    const dot = rest.indexOf('.')
    const raw = dot < 0 ? rest : rest.slice(0, dot)
    const suffix = dot < 0 ? '' : rest.slice(dot)
    if (!/^\d+$/.test(raw)) {
      next[path] = id
      continue
    }
    const at = Number(raw)
    const target = Number.isSafeInteger(at) ? mapIndex(at) : undefined
    if (target === undefined) {
      changed = true
      continue
    }
    const mapped = `${prefix}${target}${suffix}`
    if (mapped !== path) changed = true
    next[mapped] = id
  }
  if (!changed) return false
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
  return true
}

/** Clear conflicting `layoutGrids.<index>.*` bindings for a layout-grid patch or mode transition. */
export function clearLayoutGridEditBindings(
  node: DesignNode,
  index: number,
  prev: LayoutGrid | undefined,
  patch: Partial<LayoutGrid>,
  explicitFields?: readonly LayoutGridBindingField[],
): boolean {
  const fields = new Set<LayoutGridBindingField>(explicitFields ?? [])
  if (patch.axis === 'uniform') {
    fields.add('count')
    fields.add('gutterSize')
    fields.add('offset')
  }
  if (patch.alignment === 'stretch') {
    fields.add('sectionSize')
    if (prev && !prev.count && patch.count !== undefined && patch.count !== prev.count) {
      fields.add('count')
    }
  }
  if (patch.alignment === 'center') {
    fields.add('offset')
  }
  if (prev) {
    if (patch.count !== undefined && patch.count !== prev.count) fields.add('count')
    if ('sectionSize' in patch && patch.sectionSize !== prev.sectionSize) fields.add('sectionSize')
    if (patch.gutter !== undefined && patch.gutter !== prev.gutter) fields.add('gutterSize')
    if (patch.margin !== undefined && patch.margin !== prev.margin) fields.add('offset')
    if (patch.color !== undefined && patch.color !== prev.color) fields.add('color')
  }
  if (!fields.size) return false
  return clearNodeBindings(node, [...fields].map(field => `layoutGrids.${index}.${field}`))
}

/** Map a `MultiStylePanel` slot field edit `(field, index, path)` to the exact node binding paths that would otherwise overwrite it on resolve. */
export function styleSlotBindingPaths(field: StyleField, index: number, path: string): string[] {
  if (field === 'fills') {
    if (path === 'color') return [`fills.${index}.color`]
    if (path === 'opacity') return [`fills.${index}.opacity`]
    if (/^stops\.\d+\.color$/.test(path)) return [`fills.${index}.${path}`]
    return []
  }
  if (field === 'strokes') {
    if (path === 'width') return [`strokes.${index}.width`]
    if (path === 'paint.color') return [`strokes.${index}.paint.color`]
    if (path === 'paint.opacity') return [`strokes.${index}.paint.opacity`]
    if (/^paint\.stops\.\d+\.color$/.test(path)) return [`strokes.${index}.${path}`]
    return []
  }
  if (path === 'amount') return [`effects.${index}.amount`, `effects.${index}.noise.density`]
  if (path === 'color' || path === 'radius' || path === 'x' || path === 'y' || path === 'spread' || path === 'opacity') {
    return [`effects.${index}.${path}`]
  }
  if (path.startsWith('glass.')) return [`effects.${index}.${path}`]
  if (path === 'texture.noiseSize' || path.startsWith('texture.noiseSize.')) return [`effects.${index}.texture.noiseSize`]
  if (path === 'noise.noiseSize' || path.startsWith('noise.noiseSize.')) return [`effects.${index}.noise.noiseSize`]
  if (path === 'noise.density') return [`effects.${index}.noise.density`, `effects.${index}.amount`]
  return []
}

/** Clear `strokeWeights.<side>` bindings for any side whose width changed when editing stroke width. */
export function clearChangedStrokeWeightBindings(
  node: DesignNode,
  before: readonly number[] | undefined,
): boolean {
  const after = node.strokeWeights
  if (!after || !node.bindings) return false
  const changed: string[] = []
  for (let side = 0; side < 4; side++) {
    if (!before || before[side] !== after[side]) changed.push(`strokeWeights.${side}`)
  }
  return clearNodeBindings(node, changed)
}

const radiusPaths = ['cornerRadius','radii.0','radii.1','radii.2','radii.3'] as const

/** A manual radius owns its channel, but must not unbind adjacent corners. */
export function prepareRadiusEdit(node: DesignNode, index?: number) {
  delete node.autoCorners
  clearNodeBindings(node, index === undefined ? radiusPaths : ['cornerRadius', `radii.${index}`])
}
