import type { Bounds, CurveCommand, DesignDocument, DesignNode, Matrix, Point } from './model'
import { allParents, apply, around, inverse, multiply, scene, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { numericExpression } from './numeric-expression'

export function scaleInputFactor(value: string, dimension?: number): number {
  const factor = dimension === undefined ? numericExpression(value.trim().replace(/x$/i, ''), 1)
    : numericExpression(value, dimension) / dimension
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  return factor
}

export type ScaleFrame = { box: Bounds; basis: Matrix; width: number; height: number }
export function selectionScaleFrame(doc: DesignDocument, page: string, ids: string[], parents?: ParentMap): ScaleFrame {
  if (ids.length === 1 && doc.nodes[ids[0]]) {
    const n = doc.nodes[ids[0]], box = selectionLocalBounds(doc,n.id), basis = worldMatrix(doc, n.id, parents)
    return { box, basis, width: box.width * Math.hypot(basis[0], basis[1]), height: box.height * Math.hypot(basis[2], basis[3]) }
  }
  const selected = new Set(ids), box = unionBounds(scene(doc, page).filter(e => selected.has(e.id)).map(e => e.bounds))
  return { box, basis: [1, 0, 0, 1, 0, 0], width: box.width, height: box.height }
}
export function scaleAnchor(frame: ScaleFrame, anchor: number): Point {
  if (!Number.isInteger(anchor) || anchor < 0 || anchor > 8) throw Error('缩放锚点无效')
  return apply(frame.basis, { x: frame.box.x + frame.box.width * (anchor % 3) / 2, y: frame.box.y + frame.box.height * Math.floor(anchor / 3) / 2 })
}
/** Keep the similarity in native transforms. This scales children, text, paints,
 * strokes and material distances through the existing Rust/GPU contracts, with
 * no path flattening, raster resampling or independently rounded style edits. */
export function scaleSelectionTransforms(doc: DesignDocument, ids: string[], factor: number, anchor: Point): Record<string, Matrix> {
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  if (![anchor.x, anchor.y].every(Number.isFinite)) throw Error('缩放锚点无效')
  const parents = allParents(doc), selected = new Set(ids), transform = around(anchor, [factor, 0, 0, factor, 0, 0])
  const result: Record<string, Matrix> = {}
  for (const id of ids) {
    if (!doc.nodes[id]) throw Error('缩放图层不存在')
    let ancestor: string | undefined = id, nested = false
    while (ancestor && doc.nodes[ancestor]) {
      if (doc.nodes[ancestor].locked) throw Error('请先解锁图层及父级')
      if (ancestor !== id && selected.has(ancestor)) nested = true
      ancestor = parents.get(ancestor)
    }
    if (nested) continue
    const parent = worldMatrix(doc, parents.get(id)!, parents)
    result[id] = factor === 1 ? [...doc.nodes[id].transform] : multiply(inverse(parent), multiply(transform, worldMatrix(doc, id, parents)))
  }
  return result
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
/** Dash lengths are authored in local pixels. Keep every entry inside the
 * document's admitted range instead of emitting a value validation rejects. */
function scaleDash(dash: string, factor: number): string {
  if (!dash.trim()) return dash
  return dash.split(/([\s,]+)/).map(part => {
    if (!part || /^[\s,]+$/.test(part)) return part
    const value = Number(part)
    if (!Number.isFinite(value)) return part
    const scaled = clamp(value * factor, 0, 1e7)
    return String(scaled > 0 && scaled < 1e-6 ? 0 : scaled)
  }).join('')
}
function scaleCurveCommands(commands: readonly CurveCommand[], factor: number): CurveCommand[] {
  return commands.map(command => {
    if (command === 'close') return command
    const scaled = (values: number[]) => values.map(value => value * factor)
    if ('move' in command) return { move: scaled(command.move) as [number, number] }
    if ('line' in command) return { line: scaled(command.line) as [number, number] }
    if ('quad' in command) return { quad: scaled(command.quad) as [number, number, number, number] }
    return { cubic: scaled(command.cubic) as [number, number, number, number, number, number] }
  })
}
function scaleNetwork(network: NonNullable<DesignNode['network']>, factor: number): NonNullable<DesignNode['network']> {
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, x: vertex.x * factor, y: vertex.y * factor })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x * factor, y: edge.c1.y * factor } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x * factor, y: edge.c2.y * factor } } : {}),
    })),
  }
}
/** Sketch-style baked scale: sizes and style metrics change, transforms stay
 * rigid. A `.sketch` container rejects a non-unit scale matrix, so the K tool
 * must never write one; it bakes the factor into width/height, corner radii,
 * stroke widths, effect distances and text metrics instead.
 * Dimensionless ratios stay untouched: `innerRadius` is a 0–1 star/ellipse
 * ratio and a width profile is a multiple of the base stroke width. */
function bakedStyle(n: DesignNode, factor: number): Partial<DesignNode> {
  const patch: Partial<DesignNode> = { width: n.width * factor, height: n.height * factor }
  if (n.radii.some(value => value !== 0)) patch.radii = n.radii.map(value => value * factor) as DesignNode['radii']
  if (n.cornerRadius) patch.cornerRadius = n.cornerRadius * factor
  if (n.strokeWeights) patch.strokeWeights = n.strokeWeights.map(value => clamp(value * factor, 0, 10000)) as NonNullable<DesignNode['strokeWeights']>
  if (n.network) patch.network = scaleNetwork(n.network, factor)
  if (n.vectorGeometry) {
    const geometry = n.vectorGeometry
    patch.vectorGeometry = {
      ...geometry,
      fill: scaleCurveCommands(geometry.fill, factor),
      ...(geometry.stroke ? { stroke: scaleCurveCommands(geometry.stroke, factor) } : {}),
      ...(geometry.cornerSource ? {
        cornerSource: {
          ...geometry.cornerSource,
          network: scaleNetwork(geometry.cornerSource.network, factor),
          radii: geometry.cornerSource.radii.map(radius => radius * factor),
        },
      } : {}),
    }
  }
  if (n.layout) {
    const layout = n.layout
    const track = (value: number) => clamp(value * factor, 0, 1e5)
    const scaleTracks = (tracks: NonNullable<typeof layout.gridColumns> | undefined) => tracks?.map(item =>
      item.mode === 'fixed' ? { ...item, value: track(item.value) } : item)
    patch.layout = {
      ...layout,
      gap: clamp(layout.gap * factor, -1e5, 1e5),
      lineGap: clamp(layout.lineGap * factor, -1e5, 1e5),
      padding: layout.padding.map(value => clamp(value * factor, 0, 1e5)) as [number, number, number, number],
      ...(layout.gridColumns ? { gridColumns: scaleTracks(layout.gridColumns) } : {}),
      ...(layout.gridRows ? { gridRows: scaleTracks(layout.gridRows) } : {}),
    }
  }
  if (n.sizing) {
    const sizing = n.sizing
    const minWidth = clamp(sizing.minWidth * factor, 0.01, 1e7)
    const minHeight = clamp(sizing.minHeight * factor, 0.01, 1e7)
    patch.sizing = {
      ...sizing,
      minWidth, minHeight,
      maxWidth: clamp(sizing.maxWidth * factor, minWidth, 1e7),
      maxHeight: clamp(sizing.maxHeight * factor, minHeight, 1e7),
    }
  }
  if (n.strokes.length) patch.strokes = n.strokes.map(stroke => ({
    ...stroke, width: clamp(stroke.width * factor, 0, 10000),
    ...(stroke.sideWeights ? { sideWeights: stroke.sideWeights.map(value => clamp(value * factor, 0, 10000)) as NonNullable<typeof stroke.sideWeights> } : {}),
    ...(stroke.dash ? { dash: scaleDash(stroke.dash, factor) } : {}),
    ...(stroke.dashOffset !== undefined ? { dashOffset: clamp(stroke.dashOffset * factor, -1e7, 1e7) } : {}),
  }))
  if (n.effects.length) patch.effects = n.effects.map(effect => ({
    ...effect, radius: effect.radius * factor, x: effect.x * factor, y: effect.y * factor, spread: effect.spread * factor,
  }))
  if (n.kind === 'text') {
    patch.fontSize = n.fontSize * factor
    if (n.textStyle) patch.textStyle = {
      ...n.textStyle, letterSpacing: n.textStyle.letterSpacing * factor,
      ...(n.textStyle.lineHeightPixels !== undefined ? { lineHeightPixels: n.textStyle.lineHeightPixels * factor } : {}),
      ...(n.textStyle.paragraphSpacing !== undefined ? { paragraphSpacing: n.textStyle.paragraphSpacing * factor } : {}),
      ...(n.textStyle.paragraphIndent !== undefined ? { paragraphIndent: n.textStyle.paragraphIndent * factor } : {}),
      ...(n.textStyle.listSpacing !== undefined ? { listSpacing: n.textStyle.listSpacing * factor } : {}),
    }
    if (n.textRuns?.length) patch.textRuns = n.textRuns.map(run => ({
      ...run, ...(run.fontSize !== undefined ? { fontSize: run.fontSize * factor } : {}),
      ...(run.letterSpacing !== undefined ? { letterSpacing: run.letterSpacing * factor } : {}),
    }))
  }
  return patch
}
/** Bake a uniform factor into geometry for the selected roots and their
 * subtrees. Selected roots anchor about `anchorWorld`; child translations scale
 * by the factor because they live in the scaled local space. */
export function scaleSubtreePatches(doc: DesignDocument, ids: readonly string[], factor: number, anchorWorld: Point): Record<string, Partial<DesignNode>> {
  if (!Number.isFinite(factor) || factor <= 0 || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  if (![anchorWorld.x, anchorWorld.y].every(Number.isFinite)) throw Error('缩放锚点无效')
  const parents = allParents(doc), patches: Record<string, Partial<DesignNode>> = {}
  const visit = (id: string, translate: number, root: boolean, shift?: Point) => {
    const n = doc.nodes[id]
    if (!n || patches[id]) return
    if (!root && n.locked) return
    const t = n.transform
    patches[id] = {
      ...bakedStyle(n, factor),
      transform: [t[0], t[1], t[2], t[3], t[4] * translate + (shift?.x ?? 0), t[5] * translate + (shift?.y ?? 0)],
    }
    // Instances render derived children; their own box scales, the source
    // subtree is not authored here.
    if (n.instance || n.instanceOrigin) return
    for (const child of n.children) visit(child, factor, false)
  }
  for (const id of ids) {
    if (!doc.nodes[id] || patches[id]) continue
    const local = apply(inverse(worldMatrix(doc, id, parents)), anchorWorld)
    const t = doc.nodes[id].transform, k = 1 - factor
    visit(id, 1, true, { x: k * (t[0] * local.x + t[2] * local.y), y: k * (t[1] * local.x + t[3] * local.y) })
  }
  return patches
}
/** UI scale plan: the same guards as the matrix planner, but every patch is
 * baked geometry so Sketch export never sees a scaled transform. Auto-layout
 * flow children are allowed; their parent reflows after the size change. */
export function prepareSelectionScaleBake(doc: DesignDocument, pageId: string, selected: readonly string[], factor: number, anchor = 4,
  state: { fresh: boolean } = { fresh: true }): { ids: string[]; patches: Record<string, Partial<DesignNode>> } {
  if (!selected.length || selected.length !== new Set(selected).size) rejectScale('invalid_params', 'Select distinct node identifiers')
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4 || !Number.isInteger(anchor) || anchor < 0 || anchor > 8)
    rejectScale('invalid_params', 'Scale factor must be 0.01–10000 and anchor must be an integer 0–8')
  const parents = allParents(doc), chosen = new Set(selected), ids: string[] = []
  for (const id of selected) {
    if (!Object.hasOwn(doc.nodes, id)) rejectScale('not_found', 'A selected node no longer exists')
    let at: string | undefined = id, nested = false
    while (at && doc.nodes[at]) {
      const n = doc.nodes[at]
      if (n.locked) rejectScale('locked_node', 'Selection or an ancestor is locked')
      if (n.instanceOrigin || (at !== id && n.instance)) rejectScale('instance_structure', 'Layers nested inside component instances cannot be scaled')
      if (!state.fresh && at !== id && (n.booleanOperation || n.instance || n.component || n.kind === 'text' || n.textPath || n.layout))
        rejectScale('unsupported_derived_batch_geometry', 'Commit preceding edits before scaling derived geometry')
      if (at !== id && chosen.has(at)) nested = true
      at = parents.get(at)
    }
    if (at !== pageId) rejectScale('different_pages', 'Scale targets must belong to the active page')
    if (!nested) ids.push(id)
  }
  try {
    const frame = selectionScaleFrame(doc, pageId, ids)
    if (![frame.box.x, frame.box.y, frame.width, frame.height].every(Number.isFinite))
      rejectScale('geometry_unavailable', 'Scale bounds must be finite')
    const patches = scaleSubtreePatches(doc, ids, factor, scaleAnchor(frame, anchor))
    return { ids, patches: factor === 1 ? {} : patches }
  } catch (error) {
    if (error instanceof SelectionScaleError) throw error
    return rejectScale('unsupported_transform', error instanceof Error ? error.message : String(error))
  }
}
export class SelectionScaleError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'SelectionScaleError' }
}
const rejectScale = (code: string, message: string): never => { throw new SelectionScaleError(code, message) }
/** Shared UI/automation command planning. The caller owns the isolated draft,
 * publication, permissions and history; this function performs no mutation. */
export function prepareSelectionScale(doc: DesignDocument, pageId: string, selected: readonly string[], factor: number, anchor = 4,
  state: { fresh: boolean } = { fresh: true }): { ids: string[]; transforms: Record<string, Matrix> } {
  if (!selected.length || selected.length !== new Set(selected).size) rejectScale('invalid_params', 'Select distinct node identifiers')
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4 || !Number.isInteger(anchor) || anchor < 0 || anchor > 8)
    rejectScale('invalid_params', 'Scale factor must be 0.01–10000 and anchor must be an integer 0–8')
  const parents = allParents(doc), chosen = new Set(selected), ids: string[] = []
  const derived = (id: string) => {
    const n = doc.nodes[id]
    return !!(n.booleanOperation || n.instance || n.instanceOrigin || n.component || n.componentSet ||
      n.kind === 'text' || n.textPath || n.connector || n.board || (n.layout && n.layout.mode !== 'none') ||
      n.bindings || n.styleRefs || n.variableModes || n.constraints ||
      (n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed')))
  }
  for (const id of selected) {
    if (!Object.hasOwn(doc.nodes, id)) rejectScale('not_found', 'A selected node no longer exists')
    let at: string | undefined = id, nested = false
    while (at && doc.nodes[at]) {
      const n = doc.nodes[at]
      if (!n.visible) rejectScale('invalid_selection', 'Hidden scale targets or hidden ancestors are not supported; show the full selection first')
      if (n.locked) rejectScale('locked_node', 'Selection or an ancestor is locked')
      if (n.instanceOrigin || (at !== id && n.instance)) rejectScale('instance_structure', 'Layers nested inside component instances cannot be scaled')
      if (!state.fresh && derived(at)) rejectScale('unsupported_derived_batch_geometry', 'Commit preceding edits before scaling derived geometry')
      if (at !== id && chosen.has(at)) nested = true
      at = parents.get(at)
    }
    if (at !== pageId) rejectScale('different_pages', 'Scale targets must belong to the active page')
    if (!nested) ids.push(id)
  }
  const visited = new Set<string>(), stack = [...ids]
  while (!state.fresh && stack.length) {
    const id = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    if (derived(id)) rejectScale('unsupported_derived_batch_geometry', 'Commit preceding edits before scaling derived geometry')
    for (const child of doc.nodes[id].children) stack.push(child)
  }
  for (const id of ids) {
    const n = doc.nodes[id], parent = doc.nodes[parents.get(id)!]
    if (parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute)
      rejectScale('auto_layout_position', 'Scale of auto-layout flow children requires a layout-aware command')
  }
  try {
    const frame = selectionScaleFrame(doc, pageId, ids)
    if (![frame.box.x, frame.box.y, frame.width, frame.height].every(Number.isFinite))
      rejectScale('geometry_unavailable', 'Scale bounds must be finite')
    const transforms = scaleSelectionTransforms(doc, ids, factor, scaleAnchor(frame, anchor))
    if (Object.values(transforms).some(matrix => !matrix.every(Number.isFinite)))
      rejectScale('unsupported_transform', 'Scale transform must be finite')
    return { ids, transforms: factor === 1 ? {} : transforms }
  } catch (error) {
    if (error instanceof SelectionScaleError) throw error
    return rejectScale('unsupported_transform', error instanceof Error ? error.message : String(error))
  }
}
