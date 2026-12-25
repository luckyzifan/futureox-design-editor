import { defaultSizing, type Bounds, type CurveCommand, type DesignDocument, type DesignNode, type GradientBlur, type Matrix, type Paint, type Point } from './model'
import { allParents, apply, around, inverse, multiply, scene, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { numericExpression } from './numeric-expression'
import { clamp } from './shared/format-helpers'
import { TEXT_BASELINE_OFFSET_LIMIT } from './schema-features'

export function scaleInputFactor(value: string, dimension?: number): number {
  const factor = dimension === undefined ? numericExpression(value.trim().replace(/x$/i, ''), 1, 'number', true)
    : numericExpression(value, dimension, 'length', true) / dimension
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
export function applyScaleNodePatch(node: DesignNode, patch: Partial<DesignNode>): void {
  Object.assign(node, patch)
  if (Object.hasOwn(patch, 'bindings') && patch.bindings === undefined) delete node.bindings
}
function bakedStyle(
  n: DesignNode,
  factor: number,
  parentScaled = false,
  frameAncestorScaled = false,
  parentLayout?: DesignNode['layout'],
): Partial<DesignNode> {
  const patch: Partial<DesignNode> = { width: n.width * factor, height: n.height * factor }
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
      sourceBounds: n.vectorBrush.sourceBounds.map(value => value * factor) as [number, number, number, number],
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
          radii: geometry.cornerSource.radii.map(radius => scaleRadius(radius, factor)),
        },
      } : {}),
    }
  }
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
  if (n.strokes.length) patch.strokes = n.strokes.map(stroke => ({
    ...stroke, width: clamp(stroke.width * factor, 0, 10000),
    ...(stroke.paint.tile ? { paint: { ...stroke.paint, tile: scaleTile(stroke.paint.tile, factor) } } : {}),
    ...(stroke.sideWeights ? { sideWeights: stroke.sideWeights.map(value => clamp(value * factor, 0, 10000)) as NonNullable<typeof stroke.sideWeights> } : {}),
    ...(stroke.dash ? { dash: scaleDash(stroke.dash, factor) } : {}),
    ...(stroke.dashOffset !== undefined ? { dashOffset: clamp(stroke.dashOffset * factor, -1e7, 1e7) } : {}),
  }))
  if (n.effects.length) patch.effects = n.effects.map(effect => ({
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
  const scaleLayoutGrid = (grid: NonNullable<DesignNode['layoutGrid']>) => ({
    ...grid,
    gutter: clamp(grid.gutter * factor, 0, 1e7),
    margin: clamp(grid.margin * factor, 0, 1e7),
    ...(grid.sectionSize !== undefined ? { sectionSize: clamp(grid.sectionSize * factor, 0.01, 1e7) } : {}),
  })
  if (n.layoutGrid) patch.layoutGrid = scaleLayoutGrid(n.layoutGrid)
  if (n.layoutGrids?.length) patch.layoutGrids = n.layoutGrids.map(scaleLayoutGrid)
  if (n.repeat) {
    patch.repeat = {
      ...n.repeat,
      translation: {
        x: clamp(n.repeat.translation.x * factor, -1e7, 1e7),
        y: clamp(n.repeat.translation.y * factor, -1e7, 1e7),
      },
      ...(n.repeat.pivot ? {
        pivot: {
          x: clamp(n.repeat.pivot.x * factor, -1e7, 1e7),
          y: clamp(n.repeat.pivot.y * factor, -1e7, 1e7),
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
  return patch
}
/** Component instance children are generated from the master, so K must scale
 * them through overrides. The kernel only applies authored override fields,
 * which also keeps unsupported derived fields out of the document. */
const INSTANCE_SCALE_FIELDS = new Set([
  'width', 'height', 'transform', 'fontSize', 'textStyle', 'textRuns',
  'fills', 'strokes', 'strokeWeights', 'effects', 'radii', 'cornerRadius',
  'layout', 'layoutGrid', 'layoutGrids', 'sizing', 'network', 'vectorGeometry',
  'vectorBrush', 'textPath', 'pathOffset', 'arc', 'points',
  'innerRadius', 'clip', 'opacity', 'visible', 'blend', 'mask', 'repeat', 'constraints', 'spatial',
])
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
function scaledOverrideFields(node: DesignNode, factor: number): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(bakedStyle(node, factor, true, true)))
    if (INSTANCE_SCALE_FIELDS.has(field) && value !== undefined) fields[field] = value
  const t = node.transform
  fields.transform = [t[0], t[1], t[2], t[3], t[4] * factor, t[5] * factor]
  return fields
}
function scaledInstanceSubtree(
  doc: DesignDocument,
  n: DesignNode,
  factor: number,
  parentScaled = false,
  frameAncestorScaled = false,
  parentLayout?: DesignNode['layout'],
): DesignNode['instance'] | undefined {
  const source = n.instance
  if (!source) return undefined
  const template = doc.nodes[source.componentId]
  if (!template?.component) return undefined
  const overrides: OverrideFields = {}
  const qualify = (fields: Record<string, Record<string, unknown>>, prefix: string): OverrideFields => {
    const qualified: OverrideFields = {}
    for (const [path, value] of Object.entries(fields)) {
      const key = path === '$root' ? `${prefix}/$root` : `${prefix}/${path}`
      qualified[key] = value
    }
    return qualified
  }
  const visit = (parent: string, prefix: string, local: OverrideFields, depth: number): void => {
    if (depth > 32) return
    const container = doc.nodes[parent]
    if (!container) return
    for (const childId of container.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const key = prefix + (child.componentKey || child.id)
      const owned: Record<string, unknown> | undefined = source.overrides[key]
      const rootScoped: Record<string, unknown> | undefined = child.instance
        ? mergeOverrideFields(local[`${key}/$root`], source.overrides[`${key}/$root`])
        : undefined
      const base = overriddenNode(child, local[key], rootScoped, owned)
      const fields = scaledOverrideFields(base, factor)
      const nextOwned: Record<string, unknown> = { ...(owned ?? {}), ...fields }
      if (owned?.bindings && typeof owned.bindings === 'object' && !Array.isArray(owned.bindings)) {
        const pruned = pruneScaledBindings(base, owned.bindings as Record<string, string>, factor)
        if (pruned.changed) {
          if (pruned.next) nextOwned.bindings = pruned.next
          else delete nextOwned.bindings
        }
      }
      overrides[key] = nextOwned
      if (child.instance) {
        const nestedLocal = { ...qualify(child.instance.overrides, key), ...local }
        const swap: string | undefined = typeof owned?.swapComponent === 'string' ? owned.swapComponent
          : typeof rootScoped?.swapComponent === 'string' ? rootScoped.swapComponent : undefined
        const target = swap ?? child.instance.componentId
        if (doc.nodes[target]?.component) visit(target, `${key}/`, nestedLocal, depth + 1)
      } else if (child.children.length > 0) {
        visit(child.id, prefix, local, depth + 1)
      }
    }
  }
  visit(template.id, '', {}, 0)
  const rootBase = overriddenNode(template, source.overrides.$root)
  if (!source.overrides.$root || !Object.hasOwn(source.overrides.$root, 'width')) rootBase.width = n.width
  if (!source.overrides.$root || !Object.hasOwn(source.overrides.$root, 'height')) rootBase.height = n.height
  const root: Record<string, unknown> = { ...(source.overrides.$root ?? {}) }
  for (const [field, value] of Object.entries(bakedStyle(rootBase, factor, parentScaled, frameAncestorScaled, parentLayout)))
    if (INSTANCE_SCALE_FIELDS.has(field) && value !== undefined) root[field] = value
  if (root.bindings && typeof root.bindings === 'object' && !Array.isArray(root.bindings)) {
    const pruned = pruneScaledBindings(rootBase, root.bindings as Record<string, string>, factor)
    if (pruned.changed) {
      if (pruned.next) root.bindings = pruned.next
      else delete root.bindings
    }
  }
  return {
    ...source,
    overrides: { ...source.overrides, ...overrides, $root: root },
  }
}
function instanceScaleBlocked(node: DesignNode, nested: boolean): boolean {
  return !!node.instanceOrigin || (nested && !!node.instance)
}
/** Bake a uniform factor into geometry for the selected roots and their
 * subtrees. Selected roots anchor about `anchorWorld`; child translations scale
 * by the factor because they live in the scaled local space. */
export function scaleSubtreePatches(doc: DesignDocument, ids: readonly string[], factor: number, anchorWorld: Point): Record<string, Partial<DesignNode>> {
  if (!Number.isFinite(factor) || factor <= 0 || factor < .01 || factor > 1e4) throw Error('缩放倍率应在 0.01 到 10000 之间')
  if (![anchorWorld.x, anchorWorld.y].every(Number.isFinite)) throw Error('缩放锚点无效')
  const parents = allParents(doc), patches: Record<string, Partial<DesignNode>> = {}
  const visit = (id: string, translate: number, root: boolean, shift?: Point, frameAncestorScaled = false, parentLayout?: DesignNode['layout']) => {
    const n = doc.nodes[id]
    if (!n || patches[id] || n.instanceOrigin) return
    // Locked descendants still follow their scaled parent: the matrix planner
    // scales the whole subtree, so baking must keep them aligned (#5833).
    const parentScaled = !root
    const t = n.transform
    patches[id] = {
      ...bakedStyle(n, factor, parentScaled, frameAncestorScaled, parentLayout),
      transform: [t[0], t[1], t[2], t[3], t[4] * translate + (shift?.x ?? 0), t[5] * translate + (shift?.y ?? 0)],
    }
    // Instances render derived children; scale their authored overrides so
    // labels and icons follow the instance box as well.
    if (n.instance) {
      const instance = scaledInstanceSubtree(doc, n, factor, parentScaled, frameAncestorScaled, parentLayout)
      if (instance) patches[id] = { ...patches[id], instance }
      const rootOverrides = n.instance.overrides.$root ?? {}
      const rootSpatial = instance?.overrides.$root?.spatial
      if (Object.hasOwn(rootOverrides, 'spatial') && rootOverrides.spatial === null) {
        const rest = { ...patches[id] }
        delete rest.spatial
        patches[id] = rest
      } else if (rootSpatial && typeof rootSpatial === 'object')
        patches[id] = { ...patches[id], spatial: rootSpatial as DesignNode['spatial'] }
      return
    }
    const childFrameScaled = frameAncestorScaled || n.kind !== 'group'
    for (const child of n.children) visit(child, factor, false, undefined, childFrameScaled)
  }
  for (const id of ids) {
    if (!doc.nodes[id] || patches[id]) continue
    for (let at: string | undefined = id; at; at = parents.get(at)) {
      const ancestor = doc.nodes[at]
      if (!ancestor) break
      if (instanceScaleBlocked(ancestor, at !== id)) throw Error('Layers nested inside component instances cannot be scaled')
    }
    const parentId = parents.get(id)
    const parentLayout = parentId ? doc.nodes[parentId]?.layout : undefined
    const local = apply(inverse(worldMatrix(doc, id, parents)), anchorWorld)
    const t = doc.nodes[id].transform, k = 1 - factor
    visit(id, 1, true, { x: k * (t[0] * local.x + t[2] * local.y), y: k * (t[1] * local.x + t[3] * local.y) }, false, parentLayout)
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
      if (!n.visible) rejectScale('invalid_selection', 'Hidden scale targets or hidden ancestors are not supported; show the full selection first')
      if (n.locked) rejectScale('locked_node', 'Selection or an ancestor is locked')
      if (instanceScaleBlocked(n, at !== id)) rejectScale('instance_structure', 'Layers nested inside component instances cannot be scaled')
      if (!state.fresh && at !== id && (n.booleanOperation || n.instance || n.component || n.kind === 'text' || n.textPath || n.layout))
        rejectScale('unsupported_derived_batch_geometry', 'Commit preceding edits before scaling derived geometry')
      if (at !== id && chosen.has(at)) nested = true
      at = parents.get(at)
    }
    if (at !== pageId) rejectScale('different_pages', 'Scale targets must belong to the active page')
    if (!nested) ids.push(id)
  }
  try {
    const frame = selectionScaleFrame(doc, pageId, ids, parents)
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
      if (instanceScaleBlocked(n, at !== id)) rejectScale('instance_structure', 'Layers nested inside component instances cannot be scaled')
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
    const frame = selectionScaleFrame(doc, pageId, ids, parents)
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
