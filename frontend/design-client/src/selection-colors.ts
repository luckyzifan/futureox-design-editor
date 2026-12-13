import type { DesignDocument, DesignNode } from './model'
import { opaqueHexColor, parseColorInput, parsePickerColor } from './color-field'

export type ColorUse = { id: string; path: string; field: string; linked: boolean }
export type SelectionColor = { color: string; uses: ColorUse[]; variable?: string }

/** Layers that contribute to one existing color entry, first reference first.
 * The entry is the authored color string already shown in the row: the same
 * hex at different paint or effect opacities stays one entry, and a gradient
 * stop uses that entry without becoming a separate gradient swatch. Hidden
 * and locked layers stay included. This does not read or write document state. */
export function selectionColorLayerIds(group: SelectionColor): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const use of group.uses) {
    if (seen.has(use.id)) continue
    seen.add(use.id)
    ids.push(use.id)
  }
  return ids
}

export function selectionColors(document: DesignDocument, selection: readonly string[], separateVariables = false): SelectionColor[] {
  const seen = new Set<string>(), colors = new Map<string, SelectionColor>()
  const visit = (id: string) => {
    const n = document.nodes[id]
    if (!n || seen.has(id)) return
    seen.add(id)
    const add = (color: string | undefined, path: string, field: string) => {
      if (!color) return
      // `#ff0000` and opaque `color(srgb 1 0 0)` are the same authored color,
      // but alpha, gamut space and distinct authored values stay separate.
      const picker = parsePickerColor(color)
      const alpha = picker?.alpha ?? (parseColorInput(color)?.opacity !== undefined ? Number(parseColorInput(color)!.opacity) / 100 : 1)
      const canonical = `${picker?.space ?? 'srgb'}|${opaqueHexColor(color) ?? color.toLowerCase()}|${alpha.toFixed(6)}`
      const binding = n.bindings?.[path]
      const variable = separateVariables && binding && document.designSystem?.variables[binding]?.kind === 'color' ? binding : undefined
      const key = variable ? JSON.stringify([canonical, variable]) : canonical
      const group: SelectionColor = colors.get(key) || { color, uses: [], ...(variable ? { variable } : {}) }
      group.uses.push({ id, path, field, linked: !!n.bindings?.[path] || !!n.styleRefs?.[field] ||
        field === 'textRuns' && !!n.styleRefs?.text })
      colors.set(key, group)
    }
    const paint = (p: DesignNode['fills'][number], path: string, field: string) => {
      if (p.kind === 'solid') add(p.color, `${path}.color`, field)
      if (['linear', 'radial', 'angular', 'diamond'].includes(p.kind)) p.stops.forEach((stop, i) => add(stop.color, `${path}.stops.${i}.color`, field))
      if (p.kind === 'mesh' && p.mesh) p.mesh.points.forEach((pt, i) => add(pt.color, `${path}.mesh.points.${i}.color`, field))
    }
    n.fills.forEach((p, i) => paint(p, `fills.${i}`, 'fills'))
    n.strokes.forEach((s, i) => paint(s.paint, `strokes.${i}.paint`, 'strokes'))
    n.effects.forEach((effect, i) => {
      if (['shadow', 'inner-shadow', 'noise'].includes(effect.kind)) add(effect.color, `effects.${i}.color`, 'effects')
      if (effect.noise?.secondaryColor) add(effect.noise.secondaryColor, `effects.${i}.noise.secondaryColor`, 'effects')
    })
    n.textRuns?.forEach((run, i) => add(run.color, `textRuns.${i}.color`, 'textRuns'))
    n.children.forEach(visit)
  }
  selection.forEach(visit)
  return [...colors.values()]
}

export function replaceSelectionColor(node: DesignNode, uses: ColorUse[], color: string, detach = false) {
  for (const use of uses.filter(use => use.id === node.id)) {
    if (use.linked && !detach) throw new Error('请先将引用颜色转为本地颜色')
    if (detach) {
      if (node.bindings) { delete node.bindings[use.path]; if (!Object.keys(node.bindings).length) delete node.bindings }
      if (node.styleRefs) { delete node.styleRefs[use.field]; if (!Object.keys(node.styleRefs).length) delete node.styleRefs }
      if (use.field === 'fills') delete node.sketchLayerStyleOverridden
    }
    const path = use.path.split('.'), last = path.pop()!
    let at: any = node
    for (const key of path) at = at?.[key]
    if (!at || typeof at[last] !== 'string') throw new Error('选区颜色位置已变化')
    at[last] = color
  }
}

// A stop or text run has no independent opacity field. Never change the
// whole gradient, a variable, or a shared style on behalf of one swatch.
function opacityTarget(node: DesignNode, use: ColorUse) {
  if (use.linked || node.bindings?.[use.path.replace(/color$/, 'opacity')]) return
  const parts = use.path.split('.')
  const [channel, index, tail] = parts
  if (channel === 'effects' && tail === 'color') return node.effects[Number(index)]
  const paint = channel === 'fills' ? node.fills[Number(index)]
    : channel === 'strokes' ? node.strokes[Number(index)]?.paint : undefined
  if (paint?.kind === 'solid') return paint
  if (paint?.kind === 'mesh' && paint.mesh) {
    const pointIndex = channel === 'fills' && parts[2] === 'mesh' && parts[3] === 'points' ? Number(parts[4])
      : channel === 'strokes' && parts[2] === 'paint' && parts[3] === 'mesh' && parts[4] === 'points' ? Number(parts[5]) : NaN
    if (Number.isInteger(pointIndex)) return paint.mesh.points[pointIndex]
  }
}

export function selectionColorOpacity(doc: DesignDocument, group: SelectionColor): number | 'mixed' | undefined {
  let value: number | 'mixed' | undefined
  for (const use of group.uses) {
    const target = opacityTarget(doc.nodes[use.id], use)
    if (!target) return
    value = value === undefined || value === target.opacity ? target.opacity : 'mixed'
  }
  return value
}

export function updateSelectionColorOpacity(node: DesignNode, group: SelectionColor, value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid opacity')
  for (const use of group.uses) {
    if (use.id !== node.id) continue
    const target = opacityTarget(node, use)
    if (!target || target.color.toLowerCase() !== group.color.toLowerCase()) throw new Error('选区颜色位置已变化')
    target.opacity = value
  }
}
