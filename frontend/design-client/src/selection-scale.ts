import { defaultSizing, type Bounds, type CurveCommand, type DesignDocument, type DesignNode, type GradientBlur, type Matrix, type Paint, type Point, type VectorGeometry } from './model'
import type { Pose } from './animation'
import { allParents, apply, around, inverse, multiply, scene, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { equalValue } from './document-patch'
import { isProtectedPage } from './fig-document'
import { interfacePreference } from './interface-preference'
import { numericExpression } from './numeric-expression'
import { clamp } from './shared/format-helpers'
import { TEXT_BASELINE_OFFSET_LIMIT } from './schema-features'
import { isInheritedInstanceSublayer, owningPageIdForNode } from './slot-content-ancestry'

export function scaleInputFactor(value: string, dimension?: number): number {
  const trimmed = value.trim()
  const factor = dimension === undefined
    ? (trimmed.endsWith('%')
        ? numericExpression(trimmed.slice(0, -1), 100, 'number', true) / 100
        : numericExpression(trimmed.replace(/x$/i, ''), 1, 'number', true))
    : numericExpression(trimmed, dimension, 'length', true) / dimension
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  return factor
}

export type ScaleFrame = { box: Bounds; basis: Matrix; width: number; height: number }
export function selectionScaleFrame(doc: DesignDocument, page: string, ids: string[], parents?: ParentMap): ScaleFrame {
  if (ids.length === 1 && doc.nodes[ids[0]]) {
    const n = doc.nodes[ids[0]], box = selectionLocalBounds(doc,n.id), basis = worldMatrix(doc, n.id, parents)
    return { box, basis, width: box.width * Math.hypot(basis[0], basis[1]), height: box.height * Math.hypot(basis[2], basis[3]) }
  }
  const selected = new Set(ids), parentMap = parents ?? allParents(doc), roots = new Set<string>()
  let complete = true
  for (const id of ids) {
    if (!doc.nodes[id]) continue
    let at = id, parent = parentMap.get(at)
    const seen = new Set<string>()
    while (parent && doc.nodes[parent] && !seen.has(parent)) { seen.add(parent); at = parent; parent = parentMap.get(at) }
    if (parent !== page) { complete = false; break }
    roots.add(at)
  }
  const entries = complete ? scene(doc, page, roots) : scene(doc, page)
  const box = unionBounds(entries.filter(e => selected.has(e.id)).map(e => e.bounds))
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
    if (ancestor && isProtectedPage(doc, ancestor)) {
      throw Error('Read-only library, internal, or auxiliary page layers cannot be scaled')
    }
    if (nested) continue
    const parent = worldMatrix(doc, parents.get(id)!, parents)
    result[id] = factor === 1 ? [...doc.nodes[id].transform] : multiply(inverse(parent), multiply(transform, worldMatrix(doc, id, parents)))
  }
  return result
}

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
    const scaled = (values: number[]) => values.map(value => clamp(value * factor, -1e7, 1e7))
    if ('move' in command) return { move: scaled(command.move) as [number, number] }
    if ('line' in command) return { line: scaled(command.line) as [number, number] }
    if ('quad' in command) return { quad: scaled(command.quad) as [number, number, number, number] }
    return { cubic: scaled(command.cubic) as [number, number, number, number, number, number] }
  })
}
function scaleVectorGeometry(geometry: VectorGeometry, factor: number): VectorGeometry {
  return {
    ...geometry,
    fill: scaleCurveCommands(geometry.fill, factor),
    ...(geometry.stroke ? { stroke: scaleCurveCommands(geometry.stroke, factor) } : {}),
    ...(geometry.cornerSource ? {
      cornerSource: {
        ...geometry.cornerSource,
        network: scaleNetwork(geometry.cornerSource.network, factor),
        radii: geometry.cornerSource.radii.map(radius => scaleRadius(radius, factor)),
      },
    } : {}),
  }
}
function scaleStrokes(strokes: DesignNode['strokes'], factor: number): DesignNode['strokes'] {
  return strokes.map(stroke => ({
    ...stroke, width: clamp(stroke.width * factor, 0, 10000),
    ...(stroke.paint.tile ? { paint: { ...stroke.paint, tile: scaleTile(stroke.paint.tile, factor) } } : {}),
    ...(stroke.sideWeights ? { sideWeights: stroke.sideWeights.map(value => clamp(value * factor, 0, 10000)) as NonNullable<typeof stroke.sideWeights> } : {}),
    ...(stroke.dash ? { dash: scaleDash(stroke.dash, factor) } : {}),
    ...(stroke.dashOffset !== undefined ? { dashOffset: clamp(stroke.dashOffset * factor, -1e7, 1e7) } : {}),
  }))
}
function scaleEffects(effects: DesignNode['effects'], factor: number): DesignNode['effects'] {
  return effects.map(effect => ({
    ...effect,
    radius: clamp(effect.radius * factor, 0, 1000),
    x: clamp(effect.x * factor, -1e7, 1e7),
    y: clamp(effect.y * factor, -1e7, 1e7),
    spread: clamp(effect.spread * factor, -1e7, 1e7),
    ...((effect.kind === 'glass' || effect.kind === 'texture') && !effect.glass && !effect.texture
      ? { amount: clamp(effect.amount * factor, -1e7, 1e7) } : {}),
    ...(effect.zoomBlur ? { zoomBlur: { ...effect.zoomBlur, amount: clamp(effect.zoomBlur.amount * factor, 0, 1000) } } : {}),
    ...(effect.gradientBlur ? { gradientBlur: scaledGradientBlur(effect.gradientBlur, factor) } : {}),
    ...(effect.inactiveGradientBlur ? { inactiveGradientBlur: {
      baseRadius: clamp(effect.inactiveGradientBlur.baseRadius * factor, 0, 1000),
      parameters: scaledGradientBlur(effect.inactiveGradientBlur.parameters, factor),
    } } : {}),
    ...(effect.glass ? {
      glass: {
        ...effect.glass,
        depth: clamp(effect.glass.depth * factor, 0, 1000),
        ...(effect.glass.bevelSize !== undefined ? { bevelSize: clamp(effect.glass.bevelSize * factor, 0.001, 1000) } : {}),
      },
    } : {}),
    ...(effect.noise ? {
      noise: { ...effect.noise, noiseSize: effect.noise.noiseSize.map(value => clamp(value * factor, 0.001, 10000)) as [number, number] },
    } : {}),
    ...(effect.texture ? {
      texture: { ...effect.texture, noiseSize: effect.texture.noiseSize.map(value => clamp(value * factor, 0.001, 10000)) as [number, number] },
    } : {}),
  }))
}
/** Sketch-style baked scale: sizes and style metrics change, transforms stay
 * rigid. A `.sketch` container rejects a non-unit scale matrix, so the K tool
 * must never write one; it bakes the factor into width/height, corner radii,
 * stroke widths, effect distances and text metrics instead.
 * Dimensionless ratios stay untouched: `innerRadius` is a 0–1 star/ellipse
 * ratio and a width profile is a multiple of the base stroke width. */
function scaleTile(tile: NonNullable<Paint['tile']>, factor: number): NonNullable<Paint['tile']> {
  const pair = (value: [number, number] | undefined) =>
    value ? value.map(entry => clamp(entry * factor, 0, 1e7)) as [number, number] : value
  const defaultSized = tile.size[0] === 0 && tile.size[1] === 0
  return {
    ...tile,
    size: tile.size.map(entry => clamp(entry * factor, 0, 1e7)) as [number, number],
    offset: tile.offset.map(entry => clamp(entry * factor, -1e7, 1e7)) as [number, number],
    ...(defaultSized ? { scale: clamp((tile.scale ?? 1) * factor, 1e-6, 1e6) } : {}),
    ...(tile.spacing ? { spacing: pair(tile.spacing) } : {}),
  }
}
function scaledPaints<T extends Paint>(paints: readonly T[], factor: number): T[] | undefined {
  if (!paints.some(paint => paint.tile)) return undefined
  return paints.map(paint => paint.tile ? { ...paint, tile: scaleTile(paint.tile, factor) } : paint)
}
function scaledSpatial(spatial: NonNullable<DesignNode['spatial']>, factor: number): NonNullable<DesignNode['spatial']> {
  return {
    ...spatial,
    ...(spatial.pose ? {
      pose: {
        ...spatial.pose,
        depth: clamp(spatial.pose.depth * factor, -1e6, 1e6),
        ...(spatial.pose.extrusion ? {
          extrusion: {
            ...spatial.pose.extrusion,
            depth: clamp(spatial.pose.extrusion.depth * factor, 0, 2000),
          },
        } : {}),
      },
    } : {}),
    ...(spatial.perspective ? {
      perspective: { ...spatial.perspective, distance: clamp(spatial.perspective.distance * factor, 1, 1e7) },
    } : {}),
  }
}
const MAX_SKETCH_RADIUS = 1e7
/** Sketch's Max radius sentinel stays Max at every scale factor. Ordinary
 * radii scale with the geometry and clamp to the kernel's admitted range. */
function scaleRadius(value: number, factor: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= MAX_SKETCH_RADIUS) return MAX_SKETCH_RADIUS
  return clamp(value * factor, 0, MAX_SKETCH_RADIUS)
}
// Gradient handles are local design pixels, while counts and stop strengths
// are dimensionless multipliers of the separately scaled base radius.
function scaleNetwork(network: NonNullable<DesignNode['network']>, factor: number): NonNullable<DesignNode['network']> {
  const coord = (value: number) => clamp(value * factor, -1e7, 1e7)
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, x: coord(vertex.x), y: coord(vertex.y) })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: coord(edge.c1.x), y: coord(edge.c1.y) } } : {}),
      ...(edge.c2 ? { c2: { x: coord(edge.c2.x), y: coord(edge.c2.y) } } : {}),
    })),
  }
}
function scaledGradientBlur(gradient: GradientBlur, factor: number): GradientBlur {
  const point = ([x, y]: [number, number]): [number, number] =>
    [clamp(x * factor, -1e7, 1e7), clamp(y * factor, -1e7, 1e7)]
  return { ...gradient, start: point(gradient.start), end: point(gradient.end) }
}
function scaledBindingPath(n: DesignNode, path: string): boolean {
  if (path === 'width' || path === 'height' || path === 'cornerRadius' || /^radii\.[0-3]$/.test(path)) return true
  if (n.layout && (path === 'layout.gap' || path === 'layout.lineGap' || /^layout\.padding\.[0-3]$/.test(path))) return true
  if (n.sizing && (path === 'sizing.minWidth' || path === 'sizing.maxWidth' || path === 'sizing.minHeight' || path === 'sizing.maxHeight')) return true
  if (n.strokeWeights && /^strokeWeights\.[0-3]$/.test(path)) return true
  const strokeMatch = /^strokes\.(\d+)\.width$/.exec(path)
  if (strokeMatch) return Number(strokeMatch[1]) < n.strokes.length
  const effectMatch = /^effects\.(\d+)\.(.+)$/.exec(path)
  if (effectMatch) {
    const effect = n.effects[Number(effectMatch[1])]
    if (!effect) return false
    const tail = effectMatch[2]
    if (tail === 'radius' || tail === 'x' || tail === 'y' || tail === 'spread') return true
    if (tail === 'amount') return (effect.kind === 'glass' || effect.kind === 'texture') && !effect.glass && !effect.texture
    if (tail === 'glass.depth') return !!effect.glass
    if (tail === 'noise.noiseSize') return !!effect.noise
    if (tail === 'texture.noiseSize') return !!effect.texture
    return false
  }
  const gridMatch = /^layoutGrids\.(\d+)\.(sectionSize|gutterSize|offset)$/.exec(path)
  if (gridMatch) {
    const index = Number(gridMatch[1])
    const grid = n.layoutGrids?.length ? n.layoutGrids[index] : index === 0 ? n.layoutGrid : undefined
    if (!grid) return false
    return gridMatch[2] === 'sectionSize' ? grid.sectionSize !== undefined : true
  }
  if (n.kind === 'text') {
    if (path === 'fontSize') return true
    if (path === 'textStyle.letterSpacing') return !!n.textStyle
    if (path === 'textStyle.lineHeight') return n.textStyle?.lineHeightPixels !== undefined
    if (path === 'textStyle.paragraphSpacing') return n.textStyle?.paragraphSpacing !== undefined
    if (path === 'textStyle.paragraphIndent') return n.textStyle?.paragraphIndent !== undefined
  }
  return false
}
function pruneScaledBindings(
  n: DesignNode,
  bindings: Record<string, string> | undefined,
  factor: number,
): { changed: boolean; next: Record<string, string> | undefined } {
  if (factor === 1 || !bindings) return { changed: false, next: bindings }
  const next: Record<string, string> = {}
  let removed = false
  for (const [path, target] of Object.entries(bindings)) {
    if (scaledBindingPath(n, path)) removed = true
    else next[path] = target
  }
  if (!removed) return { changed: false, next: bindings }
  return { changed: true, next: Object.keys(next).length ? next : undefined }
}
type PrunedStyleRefs = {
  changed: boolean
  next: Record<string, string> | undefined
  sketchLayerStyleOverridden?: boolean
  sketchTextStyleOverridden?: boolean
  clearSketchLayerStyleOverridden?: boolean
  clearSketchTextStyleOverridden?: boolean
}
function pruneScaledStyleRefs(
  doc: DesignDocument | undefined,
  n: DesignNode,
  patch: Partial<DesignNode>,
  factor: number,
  isInstanceSubtree: boolean,
): PrunedStyleRefs {
  const refs = n.styleRefs
  if (factor === 1 || !refs) return { changed: false, next: refs }
  const styles = doc?.designSystem?.styles
  const uiMode = interfacePreference.getSnapshot().uiMode
  const canKeepSketchOverride = !isInstanceSubtree && !n.instance && !n.instanceOrigin
  const next: Record<string, string> = { ...refs }
  let changed = false
  let sketchLayerStyleOverridden: boolean | undefined
  let sketchTextStyleOverridden: boolean | undefined
  let clearSketchLayerStyleOverridden = false
  let clearSketchTextStyleOverridden = false

  const strokesChanged = patch.strokes !== undefined && !equalValue(n.strokes, patch.strokes)
  const effectsChanged = patch.effects !== undefined && !equalValue(n.effects, patch.effects)
  const fillsChanged = patch.fills !== undefined && !equalValue(n.fills, patch.fills)
  const radiiChanged = (patch.radii !== undefined && !equalValue(n.radii, patch.radii)) ||
    (patch.cornerRadius !== undefined && patch.cornerRadius !== n.cornerRadius)

  if (refs.fills && (!n.sketchLayerStyleOverridden || isInstanceSubtree)) {
    const fillStyle = styles && Object.hasOwn(styles, refs.fills) ? styles[refs.fills] : undefined
    const hasSketchPayload = fillStyle?.kind === 'paint' && (
      (fillStyle.strokes?.length ?? 0) > 0 ||
      (fillStyle.effects?.length ?? 0) > 0 ||
      !!fillStyle.sketchCorners
    )
    const fillsAffected = fillsChanged ||
      (fillStyle?.kind === 'paint' && !refs.strokes && (fillStyle.strokes?.length ?? 0) > 0 && strokesChanged) ||
      (fillStyle?.kind === 'paint' && !refs.effects && (fillStyle.effects?.length ?? 0) > 0 && effectsChanged) ||
      (fillStyle?.kind === 'paint' && !!fillStyle.sketchCorners?.enabled && radiiChanged)
    if (fillsAffected) {
      if (canKeepSketchOverride && (uiMode === 'sketch' || hasSketchPayload)) {
        sketchLayerStyleOverridden = true
      } else {
        delete next.fills
        changed = true
        if (n.sketchLayerStyleOverridden) clearSketchLayerStyleOverridden = true
      }
    }
  }

  if (refs.strokes && strokesChanged) {
    const strokeStyle = styles && Object.hasOwn(styles, refs.strokes) ? styles[refs.strokes] : undefined
    const strokesAffected = !strokeStyle || (strokeStyle.strokes?.length ?? 0) > 0 || n.strokes.some(stroke => !!stroke.paint.tile)
    if (strokesAffected) {
      delete next.strokes
      changed = true
    }
  }

  if (refs.effects && effectsChanged) {
    delete next.effects
    changed = true
  }

  if (refs.layoutGrids && (
    (patch.layoutGrids !== undefined && !equalValue(n.layoutGrids, patch.layoutGrids)) ||
    (patch.layoutGrid !== undefined && !equalValue(n.layoutGrid, patch.layoutGrid))
  )) {
    delete next.layoutGrids
    changed = true
  }

  if (refs.textStyle && n.kind === 'text' && (!n.sketchTextStyleOverridden || isInstanceSubtree)) {
    const textChanged = (patch.fontSize !== undefined && patch.fontSize !== n.fontSize) ||
      (patch.textStyle !== undefined && !equalValue(n.textStyle, patch.textStyle)) ||
      (patch.textRuns !== undefined && !equalValue(n.textRuns, patch.textRuns))
    if (textChanged) {
      if (canKeepSketchOverride && uiMode === 'sketch') {
        sketchTextStyleOverridden = true
      } else {
        delete next.textStyle
        changed = true
        if (n.sketchTextStyleOverridden) clearSketchTextStyleOverridden = true
      }
    }
  }

  return {
    changed,
    next: changed ? (Object.keys(next).length ? next : undefined) : refs,
    sketchLayerStyleOverridden,
    sketchTextStyleOverridden,
    clearSketchLayerStyleOverridden,
    clearSketchTextStyleOverridden,
  }
}
export function applyScaleNodePatch(node: DesignNode, patch: Partial<DesignNode>, doc?: DesignDocument): void {
  Object.assign(node, patch)
  if (Object.hasOwn(patch, 'bindings') && patch.bindings === undefined) delete node.bindings
  if (Object.hasOwn(patch, 'styleRefs') && patch.styleRefs === undefined) delete node.styleRefs
  if (Object.hasOwn(patch, 'sketchLayerStyleOverridden') && patch.sketchLayerStyleOverridden === undefined) delete node.sketchLayerStyleOverridden
  if (Object.hasOwn(patch, 'sketchTextStyleOverridden') && patch.sketchTextStyleOverridden === undefined) delete node.sketchTextStyleOverridden
  if (doc && (patch.sketchLayerStyleOverridden || patch.sketchTextStyleOverridden) && doc.schemaVersion < 26)
    doc.schemaVersion = 26
}
function bakedStyle(
  n: DesignNode,
  factor: number,
  parentScaled = false,
  frameAncestorScaled = false,
  parentLayout?: DesignNode['layout'],
  repeatAnchor?: Point,
  doc?: DesignDocument,
  isInstanceSubtree = false,
): Partial<DesignNode> {
  const patch: Partial<DesignNode> = {
    width: clamp(n.width * factor, Number.MIN_VALUE, 1e7),
    height: clamp(n.height * factor, Number.MIN_VALUE, 1e7),
  }
  if (n.pathOffset !== undefined) patch.pathOffset = clamp(n.pathOffset * factor, -10000, 10000)
  if (n.textPath) patch.textPath = {
    ...n.textPath,
    network: scaleNetwork(n.textPath.network, factor),
    offset: clamp(n.textPath.offset * factor, -1e7, 1e7),
    normal: clamp(n.textPath.normal * factor, -1e7, 1e7),
  }
  if (n.vectorBrush) patch.vectorBrush = {
    ...n.vectorBrush,
    width: clamp(n.vectorBrush.width * factor, 0, 10000),
    spacing: clamp(n.vectorBrush.spacing * factor, 0, 1e5),
    scatter: clamp(n.vectorBrush.scatter * factor, 0, 1e5),
    source: scaleNetwork(n.vectorBrush.source, factor),
    ...(n.vectorBrush.sourceBounds ? {
      sourceBounds: n.vectorBrush.sourceBounds.map(value => clamp(value * factor, -1e7, 1e7)) as [number, number, number, number],
    } : {}),
    ...(n.vectorBrush.layers ? {
      layers: n.vectorBrush.layers.map(layer => ({ ...layer, source: scaleNetwork(layer.source, factor) })),
    } : {}),
  }
  if (n.spatial) patch.spatial = scaledSpatial(n.spatial, factor)
  const fills = scaledPaints(n.fills, factor)
  if (fills) patch.fills = fills
  if (n.radii.some(value => value !== 0)) patch.radii = n.radii.map(value => scaleRadius(value, factor)) as DesignNode['radii']
  if (n.cornerRadius) patch.cornerRadius = scaleRadius(n.cornerRadius, factor)
  if (n.strokeWeights) patch.strokeWeights = n.strokeWeights.map(value => clamp(value * factor, 0, 10000)) as NonNullable<DesignNode['strokeWeights']>
  if (n.network) patch.network = scaleNetwork(n.network, factor)
  if (n.vectorGeometry) patch.vectorGeometry = scaleVectorGeometry(n.vectorGeometry, factor)
  if (n.layout) {
    const layout = n.layout
    const track = (value: number) => clamp(value * factor, 0, 1e5)
    const scaleTracks = (tracks: NonNullable<typeof layout.gridColumns> | undefined) => tracks?.map(item => ({
      ...item,
      ...(item.mode === 'fixed' ? { value: track(item.value) } : {}),
      ...(item.min !== undefined ? { min: track(item.min) } : {}),
      ...(item.max !== undefined ? { max: track(item.max) } : {}),
    }))
    patch.layout = {
      ...layout,
      gap: clamp(layout.gap * factor, -1e5, 1e5),
      lineGap: clamp(layout.lineGap * factor, -1e5, 1e5),
      padding: layout.padding.map(value => clamp(value * factor, 0, 1e5)) as [number, number, number, number],
      ...(layout.gridColumns ? { gridColumns: scaleTracks(layout.gridColumns) } : {}),
      ...(layout.gridRows ? { gridRows: scaleTracks(layout.gridRows) } : {}),
    }
  }
  const inFlowLayout = !parentScaled && !!parentLayout && parentLayout.mode !== 'none' && !n.sizing?.absolute
  if (n.sizing) {
    const sizing = n.sizing
    // 0.01 is the default "no minimum" sentinel; do not scale it into an authored floor (#4943).
    const minWidth = sizing.minWidth <= 0.01 ? 0.01 : clamp(sizing.minWidth * factor, 0.01, 1e7)
    const minHeight = sizing.minHeight <= 0.01 ? 0.01 : clamp(sizing.minHeight * factor, 0.01, 1e7)
    // 1e7 is the "no maximum" sentinel, not an authored dimension.
    const max = (value: number, floor: number) =>
      value >= 1e7 ? 1e7 : clamp(value * factor, floor, 1e7)
    const nextSizing: NonNullable<DesignNode['sizing']> = {
      ...sizing,
      minWidth, minHeight,
      maxWidth: max(sizing.maxWidth, minWidth),
      maxHeight: max(sizing.maxHeight, minHeight),
    }
    if (!parentScaled) {
      // Scaling an auto-layout Fill child (or a Sketch Stack / Auto Layout flow
      // Relative child) without scaling its parent must detach those parent-owned
      // axes to fixed so layout does not snap the outer box back to 1x while
      // radii, strokes, text and children double to 2x (#6752).
      if (nextSizing.width === 'fill') nextSizing.width = 'fixed'
      if (nextSizing.height === 'fill') nextSizing.height = 'fixed'
      if (inFlowLayout) {
        if (nextSizing.width === 'relative') { nextSizing.width = 'fixed'; delete nextSizing.widthRatio }
        if (nextSizing.height === 'relative') { nextSizing.height = 'fixed'; delete nextSizing.heightRatio }
        if (nextSizing.alignSelf === 'stretch' || (!nextSizing.alignSelf && parentLayout.align === 'stretch')) {
          nextSizing.alignSelf = 'start'
        }
      } else {
        // Free-frame Sketch relative children keep relative sizing scaled by
        // `factor` up to the schema cap (100 = 10000%) (#4685, #4943).
        if (sizing.width === 'relative' && sizing.widthRatio !== undefined) {
          const nextRatio = sizing.widthRatio * factor
          if (Number.isFinite(nextRatio) && nextRatio >= 0 && nextRatio <= 100) nextSizing.widthRatio = nextRatio
          else { nextSizing.width = 'fixed'; delete nextSizing.widthRatio }
        }
        if (sizing.height === 'relative' && sizing.heightRatio !== undefined) {
          const nextRatio = sizing.heightRatio * factor
          if (Number.isFinite(nextRatio) && nextRatio >= 0 && nextRatio <= 100) nextSizing.heightRatio = nextRatio
          else { nextSizing.height = 'fixed'; delete nextSizing.heightRatio }
        }
      }
    }
    patch.sizing = nextSizing
  } else if (inFlowLayout && parentLayout.align === 'stretch') {
    patch.sizing = { ...defaultSizing(), alignSelf: 'start' }
  }
  if (n.constraints) {
    const scaleReference = n.constraints.frameScoped ? frameAncestorScaled : parentScaled
    if (scaleReference) {
      patch.constraints = {
        ...n.constraints,
        ...(n.constraints.referenceWidth != null ? { referenceWidth: clamp(n.constraints.referenceWidth * factor, 0.01, 1e7) } : {}),
        ...(n.constraints.referenceHeight != null ? { referenceHeight: clamp(n.constraints.referenceHeight * factor, 0.01, 1e7) } : {}),
      }
    }
  }
  if (n.strokes.length) patch.strokes = scaleStrokes(n.strokes, factor)
  if (n.effects.length) patch.effects = scaleEffects(n.effects, factor)
  const scaleLayoutGrid = (grid: NonNullable<DesignNode['layoutGrid']>) => ({
    ...grid,
    gutter: clamp(grid.gutter * factor, 0, 1e7),
    margin: clamp(grid.margin * factor, 0, 1e7),
    ...(grid.sectionSize !== undefined ? { sectionSize: clamp(grid.sectionSize * factor, 0.01, 1e7) } : {}),
  })
  if (n.layoutGrid) patch.layoutGrid = scaleLayoutGrid(n.layoutGrid)
  if (n.layoutGrids?.length) patch.layoutGrids = n.layoutGrids.map(scaleLayoutGrid)
  if (n.repeat) {
    const ax = repeatAnchor?.x ?? 0
    const ay = repeatAnchor?.y ?? 0
    patch.repeat = {
      ...n.repeat,
      translation: {
        x: clamp(n.repeat.translation.x * factor, -1e7, 1e7),
        y: clamp(n.repeat.translation.y * factor, -1e7, 1e7),
      },
      ...(n.repeat.pivot ? {
        pivot: {
          x: clamp(ax + (n.repeat.pivot.x - ax) * factor, -1e7, 1e7),
          y: clamp(ay + (n.repeat.pivot.y - ay) * factor, -1e7, 1e7),
        },
      } : {}),
    }
  }
  if (n.guides?.length) {
    patch.guides = n.guides.map(guide => ({
      ...guide,
      position: clamp(guide.position * factor, -1e7, 1e7),
    }))
  }
  if (n.kind === 'text') {
    patch.fontSize = clamp(n.fontSize * factor, 1, 4096)
    if (n.textStyle) patch.textStyle = {
      ...n.textStyle,
      letterSpacing: clamp(n.textStyle.letterSpacing * factor, -1000, 1000),
      ...(n.textStyle.lineHeightPixels !== undefined ? { lineHeightPixels: clamp(n.textStyle.lineHeightPixels * factor, 0.1, 40960) } : {}),
      ...(n.textStyle.paragraphSpacing !== undefined ? { paragraphSpacing: clamp(n.textStyle.paragraphSpacing * factor, 0, 10000) } : {}),
      ...(n.textStyle.paragraphIndent !== undefined ? { paragraphIndent: clamp(n.textStyle.paragraphIndent * factor, -10000, 10000) } : {}),
      ...(n.textStyle.listSpacing !== undefined ? { listSpacing: clamp(n.textStyle.listSpacing * factor, 0, 10000) } : {}),
    }
    if (n.textRuns?.length) patch.textRuns = n.textRuns.map(run => {
      const p = run.paragraph
      const scaledParagraph = p ? (() => {
        const minimumLineHeight = clamp(p.minimumLineHeight * factor, 0, 10000)
        const maximumLineHeight = p.maximumLineHeight === 0 ? 0 : clamp(p.maximumLineHeight * factor, minimumLineHeight, 10000)
        return {
          ...p,
          minimumLineHeight,
          maximumLineHeight,
          spacing: clamp(p.spacing * factor, 0, 10000),
          indent: clamp(p.indent * factor, -10000, 10000),
        }
      })() : undefined
      return {
        ...run,
        ...(run.fontSize !== undefined ? { fontSize: clamp(run.fontSize * factor, 1, 4096) } : {}),
        ...(run.letterSpacing !== undefined ? { letterSpacing: clamp(run.letterSpacing * factor, -1000, 1000) } : {}),
        ...(run.baselineOffset !== undefined ? { baselineOffset: clamp(run.baselineOffset * factor, -TEXT_BASELINE_OFFSET_LIMIT, TEXT_BASELINE_OFFSET_LIMIT) } : {}),
        ...(scaledParagraph ? { paragraph: scaledParagraph } : {}),
      }
    })
  }
  const prunedBindings = pruneScaledBindings(n, n.bindings, factor)
  if (prunedBindings.changed) patch.bindings = prunedBindings.next
  const prunedStyleRefs = pruneScaledStyleRefs(doc, n, patch, factor, isInstanceSubtree)
  if (prunedStyleRefs.changed) patch.styleRefs = prunedStyleRefs.next
  if (prunedStyleRefs.sketchLayerStyleOverridden) patch.sketchLayerStyleOverridden = true
  else if (prunedStyleRefs.clearSketchLayerStyleOverridden) patch.sketchLayerStyleOverridden = undefined
  if (prunedStyleRefs.sketchTextStyleOverridden) patch.sketchTextStyleOverridden = true
  else if (prunedStyleRefs.clearSketchTextStyleOverridden) patch.sketchTextStyleOverridden = undefined
  return patch
}
/** Component instance children are generated from the master, so K must scale
 * them through overrides. The kernel only applies authored override fields,
 * which also keeps unsupported derived fields out of the document. */
const INSTANCE_SCALE_FIELDS = new Set([
  'bindings', 'styleRefs',
  'width', 'height', 'transform', 'fontSize', 'textStyle', 'textRuns',
  'fills', 'strokes', 'strokeWeights', 'effects', 'radii', 'cornerRadius',
  'layout', 'layoutGrid', 'layoutGrids', 'sizing', 'network', 'vectorGeometry',
  'vectorBrush', 'textPath', 'pathOffset', 'arc', 'points',
  'innerRadius', 'clip', 'opacity', 'visible', 'blend', 'mask', 'repeat', 'constraints', 'spatial',
])
const DERIVED_RESOLVED_METRIC_FIELDS = [
  'width', 'height', 'fontSize', 'textStyle', 'textRuns', 'fills', 'strokes',
  'strokeWeights', 'effects', 'radii', 'cornerRadius', 'layout', 'sizing',
  'layoutGrid', 'layoutGrids',
] as const
type OverrideFields = Record<string, Record<string, unknown>>
function mergeOverrideFields(...sources: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const source of sources) if (source) for (const [field, value] of Object.entries(source))
    if (value !== undefined) merged[field] = value
  return merged
}
function overriddenNode(base: DesignNode, ...sources: Array<Record<string, unknown> | undefined>): DesignNode {
  const node: Record<string, unknown> = { ...base }
  for (const [field, value] of Object.entries(mergeOverrideFields(...sources))) {
    if (!INSTANCE_SCALE_FIELDS.has(field)) continue
    const current = node[field]
    if ((field === 'sizing' || field === 'layout' || field === 'textStyle' || field === 'spatial') &&
        value && typeof value === 'object' && !Array.isArray(value) &&
        current && typeof current === 'object' && !Array.isArray(current)) {
      const merged = { ...(current as Record<string, unknown>), ...(value as Record<string, unknown>) }
      if (field === 'sizing') {
        if (merged.width !== 'relative') delete merged.widthRatio
        if (merged.height !== 'relative') delete merged.heightRatio
      }
      node[field] = merged
    } else node[field] = value
  }
  return node as unknown as DesignNode
}
function syncInstancePrunedMap(
  target: Record<string, unknown>,
  field: 'bindings' | 'styleRefs',
  baked: Partial<DesignNode>,
  inherited: Record<string, string> | undefined,
): void {
  if (!Object.hasOwn(baked, field)) return
  const next = baked[field]
  if (next && Object.keys(next).length > 0) target[field] = next
  else if (inherited && Object.keys(inherited).length > 0) target[field] = {}
  else delete target[field]
}
function scaledOverrideFields(node: DesignNode, factor: number, doc: DesignDocument): {
  fields: Record<string, unknown>
  baked: Partial<DesignNode>
} {
  const baked = bakedStyle(node, factor, true, true, undefined, undefined, doc, true)
  const fields: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(baked))
    if (field !== 'bindings' && field !== 'styleRefs' && INSTANCE_SCALE_FIELDS.has(field) && value !== undefined)
      fields[field] = value
  const t = node.transform
  fields.transform = [t[0], t[1], t[2], t[3], clamp(t[4] * factor, -1e7, 1e7), clamp(t[5] * factor, -1e7, 1e7)]
  return { fields, baked }
}
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
function mergedPropertyValues(...sources: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const source of sources) {
    if (!source) continue
    for (const [k, v] of Object.entries(source)) {
      if (v !== undefined) merged[k] = v
    }
  }
  return merged
}
function resolveBoundInstanceSwap(
  doc: DesignDocument,
  parentNode: DesignNode,
  propertyValues: Record<string, unknown>,
  key: string,
  child: DesignNode,
  fullKey?: string,
): string | undefined {
  const properties: Record<string, NonNullable<DesignNode['component']>['properties'][string]> = {}
  const ownerSet = Object.values(doc.nodes).find(
    candidate => candidate.componentSet && candidate.children.includes(parentNode.id),
  )
  if (ownerSet?.componentSetProperties) Object.assign(properties, ownerSet.componentSetProperties)
  if (parentNode.component?.properties) Object.assign(properties, parentNode.component.properties)
  const localKey = child.componentKey || child.id
  for (const [propId, prop] of Object.entries(properties)) {
    if (prop.kind !== 'instance-swap' || prop.unbound) continue
    const targets = new Set<string>([
      prop.targetKey,
      ...(prop.alsoTargets ?? []),
      ...(prop.variantTargets?.[parentNode.id] ?? []),
    ])
    if (!targets.has(key) && !targets.has(localKey) && !targets.has(child.id) && !(fullKey && targets.has(fullKey))) continue
    const value = Object.hasOwn(propertyValues, propId)
      ? propertyValues[propId]
      : prop.variantValues && Object.hasOwn(prop.variantValues, parentNode.id)
        ? prop.variantValues[parentNode.id]
        : prop.defaultValue
    if (typeof value === 'string' && doc.nodes[value]?.component) return value
  }
  return undefined
}
function scaleWorldPoint(point: Point, anchor: Point, factor: number): Point {
  return {
    x: clamp(anchor.x + (point.x - anchor.x) * factor, -1e7, 1e7),
    y: clamp(anchor.y + (point.y - anchor.y) * factor, -1e7, 1e7),
  }
}
function scaledInstanceSubtree(
  doc: DesignDocument,
  n: DesignNode,
  factor: number,
  parentScaled = false,
  frameAncestorScaled = false,
  parentLayout?: DesignNode['layout'],
  repeatAnchor?: Point,
): DesignNode['instance'] | undefined {
  const source = n.instance
  if (!source) return undefined
  const template = doc.nodes[source.componentId]
  if (!template?.component) return undefined
  const derivedByKey = new Map<string, DesignNode>()
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin?.owner === n.id) derivedByKey.set(candidate.instanceOrigin.key, candidate)
  }
  const hasRootModeOverride = !!n.variableModes || !!source.overrides.$root?.variableModes
  const overrides: OverrideFields = {}
  const qualify = (fields: Record<string, Record<string, unknown>>, prefix: string): OverrideFields => {
    const qualified: OverrideFields = {}
    for (const [path, value] of Object.entries(fields)) {
      const key = path === '$root' ? `${prefix}/$root` : `${prefix}/${path}`
      qualified[key] = value
    }
    return qualified
  }
  const visit = (
    parent: string,
    prefix: string,
    local: OverrideFields,
    depth: number,
    currentTemplate: DesignNode,
    currentPropertyValues: Record<string, unknown>,
  ): void => {
    if (depth > 32) return
    const container = doc.nodes[parent]
    if (!container) return
    for (const childId of container.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const key = prefix + (child.componentKey || child.id)
      const relativeKey = prefix ? key.slice(prefix.length) : key
      const owned: Record<string, unknown> | undefined = source.overrides[key]
      const rootScoped: Record<string, unknown> | undefined = child.instance
        ? mergeOverrideFields(local[`${key}/$root`], source.overrides[`${key}/$root`])
        : undefined
      const derived = derivedByKey.get(key)
      const derivedSwapId = derived?.instance?.componentId
      const resolvedDerivedSwap =
        child.instance && derivedSwapId && derivedSwapId !== child.instance.componentId && doc.nodes[derivedSwapId]?.component
          ? derivedSwapId
          : undefined
      const swap: string | undefined = child.instance
        ? (typeof owned?.swapComponent === 'string' ? owned.swapComponent
          : typeof rootScoped?.swapComponent === 'string' ? rootScoped.swapComponent
          : typeof local[key]?.swapComponent === 'string' ? local[key].swapComponent
          : resolveBoundInstanceSwap(doc, currentTemplate, currentPropertyValues, relativeKey, child, key)
            ?? (currentTemplate !== template ? resolveBoundInstanceSwap(doc, template, source.propertyValues, key, child) : undefined)
            ?? resolvedDerivedSwap)
        : undefined
      const swappedTarget = child.instance && swap && swap !== child.instance.componentId && doc.nodes[swap]?.component
        ? doc.nodes[swap]
        : undefined
      const baseSource: DesignNode = swappedTarget
        ? {
            ...swappedTarget,
            transform: child.transform,
            visible: child.visible,
            constraints: child.constraints,
            ...(child.repeat ? { repeat: child.repeat } : {}),
          }
        : child
      const inherited = overriddenNode(
        baseSource,
        swappedTarget ? child.instance?.overrides.$root : undefined,
        local[key],
        rootScoped,
      )
      const base = overriddenNode(
        baseSource,
        swappedTarget ? child.instance?.overrides.$root : undefined,
        local[key],
        rootScoped,
        owned,
      )
      const explicit = mergeOverrideFields(
        swappedTarget ? child.instance?.overrides.$root : undefined,
        local[key],
        rootScoped,
        owned,
      )
      if (derived && (hasRootModeOverride || Object.hasOwn(explicit, 'styleRefs') || Object.hasOwn(explicit, 'bindings') || Object.hasOwn(explicit, 'variableModes'))) {
        const baseRecord = base as unknown as Record<string, unknown>
        const derivedRecord = derived as unknown as Record<string, unknown>
        for (const field of DERIVED_RESOLVED_METRIC_FIELDS) {
          if (!Object.hasOwn(explicit, field) && derivedRecord[field] !== undefined)
            baseRecord[field] = derivedRecord[field]
        }
      }
      const { fields, baked } = scaledOverrideFields(base, factor, doc)
      const nextOwned: Record<string, unknown> = { ...(owned ?? {}), ...fields }
      syncInstancePrunedMap(nextOwned, 'bindings', baked, inherited.bindings)
      syncInstancePrunedMap(nextOwned, 'styleRefs', baked, inherited.styleRefs)
      overrides[key] = nextOwned
      if (child.instance) {
        const nestedLocal = { ...qualify(child.instance.overrides, key), ...local }
        const target = swap ?? child.instance.componentId
        const nextTemplate = doc.nodes[target]
        const nestedPropertyValues = mergedPropertyValues(
          child.instance.propertyValues,
          recordOf(local[key]?.propertyValues),
          recordOf(rootScoped?.propertyValues),
          recordOf(owned?.propertyValues),
        )
        if (nextTemplate?.component) visit(target, `${key}/`, nestedLocal, depth + 1, nextTemplate, nestedPropertyValues)
      } else if (child.children.length > 0) {
        visit(child.id, prefix, local, depth + 1, currentTemplate, currentPropertyValues)
      }
    }
  }
  visit(template.id, '', {}, 0, template, source.propertyValues)
  const rootBase = overriddenNode(template, source.overrides.$root)
  if (n.bindings && Object.keys(n.bindings).length) {
    rootBase.bindings = { ...(rootBase.bindings ?? {}), ...n.bindings }
  }
  if (!source.overrides.$root || !Object.hasOwn(source.overrides.$root, 'width')) rootBase.width = n.width
  if (!source.overrides.$root || !Object.hasOwn(source.overrides.$root, 'height')) rootBase.height = n.height
  const root: Record<string, unknown> = { ...(source.overrides.$root ?? {}) }
  const rootBaked = bakedStyle(rootBase, factor, parentScaled, frameAncestorScaled, parentLayout, repeatAnchor, doc, true)
  for (const [field, value] of Object.entries(rootBaked))
    if (field !== 'bindings' && field !== 'styleRefs' && INSTANCE_SCALE_FIELDS.has(field) && value !== undefined)
      root[field] = value
  syncInstancePrunedMap(root, 'bindings', rootBaked, template.bindings)
  syncInstancePrunedMap(root, 'styleRefs', rootBaked, template.styleRefs)
  return {
    ...source,
    overrides: { ...source.overrides, ...overrides, $root: root },
  }
}
/** Bake a uniform factor into geometry for the selected roots and their
 * subtrees. Selected roots anchor about `anchorWorld`; child translations scale
 * by the factor because they live in the scaled local space. */
export function scaleSubtreePatches(doc: DesignDocument, ids: readonly string[], factor: number, anchorWorld: Point): Record<string, Partial<DesignNode>> {
  if (!Number.isFinite(factor) || factor <= 0 || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  if (![anchorWorld.x, anchorWorld.y].every(Number.isFinite)) throw Error('缩放锚点无效')
  const parents = allParents(doc), patches: Record<string, Partial<DesignNode>> = {}
  const visit = (id: string, translate: number, root: boolean, shift?: Point, frameAncestorScaled = false, parentLayout?: DesignNode['layout'], repeatAnchor?: Point) => {
    const n = doc.nodes[id]
    if (!n || patches[id] || n.instanceOrigin) return
    // Locked descendants still follow their scaled parent: the matrix planner
    // scales the whole subtree, so baking must keep them aligned (#5833).
    const parentScaled = !root
    const t = n.transform
    const patch: Partial<DesignNode> = {
      ...bakedStyle(n, factor, parentScaled, frameAncestorScaled, parentLayout, repeatAnchor, doc, !!n.instance),
      transform: [
        t[0], t[1], t[2], t[3],
        clamp(t[4] * translate + (shift?.x ?? 0), -1e7, 1e7),
        clamp(t[5] * translate + (shift?.y ?? 0), -1e7, 1e7),
      ],
    }
    if (n.connector && (!n.connector.from.nodeId || !n.connector.to.nodeId)) {
      patch.connector = {
        ...n.connector,
        from: n.connector.from.nodeId
          ? { ...n.connector.from }
          : { ...n.connector.from, point: scaleWorldPoint(n.connector.from.point, anchorWorld, factor) },
        to: n.connector.to.nodeId
          ? { ...n.connector.to }
          : { ...n.connector.to, point: scaleWorldPoint(n.connector.to.point, anchorWorld, factor) },
      }
    }
    patches[id] = patch
    // Instances render derived children; scale their authored overrides so
    // labels and icons follow the instance box as well.
    if (n.instance) {
      const instance = scaledInstanceSubtree(doc, n, factor, parentScaled, frameAncestorScaled, parentLayout, repeatAnchor)
      if (instance) patches[id] = { ...patches[id], instance }
      const rootOverrides = n.instance.overrides.$root ?? {}
      const rootSpatial = instance?.overrides.$root?.spatial
      if (Object.hasOwn(rootOverrides, 'spatial') && rootOverrides.spatial === null) {
        const rest = { ...patches[id] }
        delete rest.spatial
        patches[id] = rest
      } else if (rootSpatial && typeof rootSpatial === 'object')
        patches[id] = { ...patches[id], spatial: rootSpatial as DesignNode['spatial'] }
      if (n.instance.slotContents) {
        for (const slotRoots of Object.values(n.instance.slotContents)) {
          for (const slotRootId of slotRoots) visit(slotRootId, factor, false, undefined, true)
        }
      }
      return
    }
    const childFrameScaled = frameAncestorScaled || n.kind !== 'group'
    for (const child of n.children) visit(child, factor, false, undefined, childFrameScaled)
  }
  for (const id of ids) {
    if (!doc.nodes[id] || patches[id]) continue
    const ownerPage = owningPageIdForNode(doc, id, parents)
    if (ownerPage && isProtectedPage(doc, ownerPage)) {
      throw Error('Read-only library, internal, or auxiliary page layers cannot be scaled')
    }
    if (isInheritedInstanceSublayer(doc, id, parents)) {
      throw Error('Layers nested inside component instances cannot be scaled')
    }
    const parentId = parents.get(id)
    const parentLayout = parentId ? doc.nodes[parentId]?.layout : undefined
    const local = apply(inverse(worldMatrix(doc, id, parents)), anchorWorld)
    const t = doc.nodes[id].transform, k = 1 - factor
    const anchorInParent = apply(t, local)
    visit(id, 1, true, { x: k * (t[0] * local.x + t[2] * local.y), y: k * (t[1] * local.x + t[3] * local.y) }, false, parentLayout, anchorInParent)
  }
  return patches
}
export type SelectionScaleBakePlan = {
  ids: string[]
  patches: Record<string, Partial<DesignNode>>
  factor: number
  rootPivots: Record<string, Point>
}
function scaleAnimationPose(pose: Pose, factor: number, pivot: Point): void {
  const t = pose.transform
  pose.transform = [
    t[0], t[1], t[2], t[3],
    clamp(pivot.x + (t[4] - pivot.x) * factor, -1e7, 1e7),
    clamp(pivot.y + (t[5] - pivot.y) * factor, -1e7, 1e7),
  ]
  pose.width = clamp(pose.width * factor, Number.MIN_VALUE, 1e7)
  pose.height = clamp(pose.height * factor, Number.MIN_VALUE, 1e7)
  if (pose.radii.some(value => value !== 0)) {
    pose.radii = pose.radii.map(value => scaleRadius(value, factor)) as DesignNode['radii']
  }
  if (pose.cornerRadius) pose.cornerRadius = scaleRadius(pose.cornerRadius, factor)
  if (pose.layoutGap !== undefined) pose.layoutGap = clamp(pose.layoutGap * factor, -1e5, 1e5)
  if (pose.spatial) {
    pose.spatial = {
      ...pose.spatial,
      depth: clamp(pose.spatial.depth * factor, -1e6, 1e6),
      ...(pose.spatial.extrusion ? {
        extrusion: {
          ...pose.spatial.extrusion,
          depth: clamp(pose.spatial.extrusion.depth * factor, 0, 2000),
        },
      } : {}),
    }
  }
  const fills = scaledPaints(pose.fills, factor)
  if (fills) pose.fills = fills
  if (pose.strokes.length) pose.strokes = scaleStrokes(pose.strokes, factor)
  if (pose.effects.length) pose.effects = scaleEffects(pose.effects, factor)
  if (pose.network) pose.network = scaleNetwork(pose.network, factor)
  if (pose.vectorGeometry) pose.vectorGeometry = scaleVectorGeometry(pose.vectorGeometry, factor)
}
/** Apply a baked scale plan to node patches, attached review positions, and
 * animation keyframes/properties/motion paths in one document draft. */
export function applySelectionScaleBake(
  doc: DesignDocument,
  plan: { ids: readonly string[]; patches: Record<string, Partial<DesignNode>>; factor?: number; rootPivots?: Readonly<Record<string, Point>> },
): void {
  for (const [id, patch] of Object.entries(plan.patches)) {
    const node = doc.nodes[id]
    if (node) applyScaleNodePatch(node, patch, doc)
  }
  const factor = plan.factor ?? 1
  if (!Number.isFinite(factor) || factor === 1) return
  const scaledIds = new Set(Object.keys(plan.patches))
  const isScaledNode = (nodeId: string | undefined): boolean => {
    if (!nodeId) return false
    if (scaledIds.has(nodeId)) return true
    const originOwner = doc.nodes[nodeId]?.instanceOrigin?.owner
    return !!originOwner && scaledIds.has(originOwner)
  }
  if (doc.reviews?.length) {
    for (const review of doc.reviews) {
      if (!isScaledNode(review.nodeId)) continue
      review.position = {
        x: clamp(review.position.x * factor, -1e7, 1e7),
        y: clamp(review.position.y * factor, -1e7, 1e7),
      }
    }
  }
  if (doc.animations?.length) {
    for (const clip of doc.animations) {
      for (const track of clip.tracks) {
        if (!isScaledNode(track.nodeId)) continue
        const pivot = plan.rootPivots?.[track.nodeId] ?? { x: 0, y: 0 }
        const scalePt = (x: number, y: number): Point => ({
          x: clamp(pivot.x + (x - pivot.x) * factor, -1e7, 1e7),
          y: clamp(pivot.y + (y - pivot.y) * factor, -1e7, 1e7),
        })
        for (const kf of track.keyframes) scaleAnimationPose(kf.value, factor, pivot)
        for (const kf of track.authoredKeyframes ?? []) scaleAnimationPose(kf.value, factor, pivot)
        if (track.properties) {
          for (const kf of track.properties.position ?? []) kf.value = scalePt(kf.value.x, kf.value.y)
          for (const kf of track.properties.size ?? []) {
            kf.value = {
              width: clamp(kf.value.width * factor, 0, 1e7),
              height: clamp(kf.value.height * factor, 0, 1e7),
            }
          }
          for (const kf of track.properties.radii ?? []) {
            kf.value = kf.value.map(value => scaleRadius(value, factor)) as [number, number, number, number]
          }
          for (const kf of track.properties.fills ?? []) {
            const fills = scaledPaints(kf.value, factor)
            if (fills) kf.value = fills
          }
          for (const kf of track.properties.strokes ?? []) {
            if (kf.value.length) kf.value = scaleStrokes(kf.value, factor)
          }
          for (const kf of track.properties.effects ?? []) {
            if (kf.value.length) kf.value = scaleEffects(kf.value, factor)
          }
        }
        if (track.motionPath) {
          track.motionPath = {
            ...track.motionPath,
            points: track.motionPath.points.map(pt => {
              const p = scalePt(pt.x, pt.y)
              const inPt = pt.inX !== undefined && pt.inY !== undefined ? scalePt(pt.inX, pt.inY) : undefined
              const outPt = pt.outX !== undefined && pt.outY !== undefined ? scalePt(pt.outX, pt.outY) : undefined
              return {
                x: p.x,
                y: p.y,
                ...(inPt ? { inX: inPt.x, inY: inPt.y } : {}),
                ...(outPt ? { outX: outPt.x, outY: outPt.y } : {}),
              }
            }),
          }
        }
      }
      for (const textAnim of clip.motion?.textAnimations ?? []) {
        if (!isScaledNode(textAnim.nodeId)) continue
        for (const effect of textAnim.effects) {
          if (effect.property === 'x' || effect.property === 'y') {
            effect.amount = clamp(effect.amount * factor, -4096, 4096)
          }
        }
      }
    }
  }
}
/** UI scale plan: the same guards as the matrix planner, but every patch is
 * baked geometry so Sketch export never sees a scaled transform. Auto-layout
 * flow children are allowed; their parent reflows after the size change. */
export function prepareSelectionScaleBake(doc: DesignDocument, pageId: string, selected: readonly string[], factor: number, anchor = 4,
  state: { fresh: boolean } = { fresh: true }): SelectionScaleBakePlan {
  if (!selected.length || selected.length !== new Set(selected).size) rejectScale('invalid_params', 'Select distinct node identifiers')
  if (!Number.isFinite(factor) || factor < .01 || factor > 1e4 || !Number.isInteger(anchor) || anchor < 0 || anchor > 8)
    rejectScale('invalid_params', 'Scale factor must be 0.01–10000 and anchor must be an integer 0–8')
  if (isProtectedPage(doc, pageId))
    rejectScale('read_only_page', 'Read-only library, internal, or auxiliary page layers cannot be scaled')
  const parents = allParents(doc), chosen = new Set(selected), ids: string[] = []
  for (const id of selected) {
    if (!Object.hasOwn(doc.nodes, id)) rejectScale('not_found', 'A selected node no longer exists')
    let at: string | undefined = id, nested = false
    while (at && doc.nodes[at]) {
      const n = doc.nodes[at]
      if (!n.visible) rejectScale('invalid_selection', 'Hidden scale targets or hidden ancestors are not supported; show the full selection first')
      if (n.locked) rejectScale('locked_node', 'Selection or an ancestor is locked')
      if (!state.fresh && at !== id && (n.booleanOperation || n.instance || n.component || n.kind === 'text' || n.textPath || n.layout))
        rejectScale('unsupported_derived_batch_geometry', 'Commit preceding edits before scaling derived geometry')
      if (at !== id && chosen.has(at)) nested = true
      at = parents.get(at)
    }
    if (isInheritedInstanceSublayer(doc, id, parents))
      rejectScale('instance_structure', 'Layers nested inside component instances cannot be scaled')
    if (at !== pageId) rejectScale('different_pages', 'Scale targets must belong to the active page')
    if (!nested) ids.push(id)
  }
  try {
    const frame = selectionScaleFrame(doc, pageId, ids, parents)
    if (![frame.box.x, frame.box.y, frame.width, frame.height].every(Number.isFinite))
      rejectScale('geometry_unavailable', 'Scale bounds must be finite')
    const anchorWorld = scaleAnchor(frame, anchor)
    const rootPivots: Record<string, Point> = {}
    for (const id of ids) {
      const rootNode = doc.nodes[id]
      if (!rootNode) continue
      const local = apply(inverse(worldMatrix(doc, id, parents)), anchorWorld)
      rootPivots[id] = apply(rootNode.transform, local)
    }
    const patches = scaleSubtreePatches(doc, ids, factor, anchorWorld)
    return { ids, patches: factor === 1 ? {} : patches, factor, rootPivots }
  } catch (error) {
    if (error instanceof SelectionScaleError) throw error
    return rejectScale('unsupported_transform', error instanceof Error ? error.message : String(error))
  }
}
export class SelectionScaleError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'SelectionScaleError' }
}
const rejectScale = (code: string, message: string): never => { throw new SelectionScaleError(code, message) }
