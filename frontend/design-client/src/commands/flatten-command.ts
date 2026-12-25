import { cloneValue } from '../draft'
import { editableNetwork } from '../editable-network'
import {
  apply,
  bounds,
  boxPoints,
  contoursToNetwork,
  inverse,
  multiply,
  toNetwork,
  worldMatrix,
  type ParentMap,
} from '../geometry'
import { pathNetwork } from '../path-network'
import { activateDocumentFonts, kernelTextLayout } from '../kernel/picking'
import { node, paint, type DesignDocument, type DesignNode, type Point } from '../model'
import { resourceLimits } from '../resource-budget'
import { bakePaintsForTarget, bakeStrokesForTarget } from './paint-bake'
import { sanitizeSizingForNonAutoLayout } from './node-replacement-refs'

export type FlattenEditableResult =
  | { vector: DesignNode }
  | { message: string }

/** Merge editable network geometry into one parent-local vector.
 * Figma Flatten keeps every authored contour, bezier handle and open stroke.
 * Running a fill union here destroyed curves and internal intersections, so
 * the caller merges the editable networks directly. */
function implicitFilledFaces(net: NonNullable<DesignNode['network']>): string[][] {
  if (!net.edges.length || !net.vertices.length) return []
  const vertexById = new Map(net.vertices.map(v => [v.id, v]))
  const incident = new Map<string, Array<{ edgeIndex: number; reverse: boolean; angle: number }>>()
  for (const v of net.vertices) incident.set(v.id, [])
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i]
    const u = vertexById.get(e.from), v = vertexById.get(e.to)
    if (!u || !v) continue
    const fwdTangent = e.c1 && Math.hypot(e.c1.x - u.x, e.c1.y - u.y) > 1e-10
      ? { x: e.c1.x - u.x, y: e.c1.y - u.y } : { x: v.x - u.x, y: v.y - u.y }
    const revTangent = e.c2 && Math.hypot(e.c2.x - v.x, e.c2.y - v.y) > 1e-10
      ? { x: e.c2.x - v.x, y: e.c2.y - v.y } : { x: u.x - v.x, y: u.y - v.y }
    incident.get(e.from)!.push({ edgeIndex: i, reverse: false, angle: Math.atan2(fwdTangent.y, fwdTangent.x) })
    incident.get(e.to)!.push({ edgeIndex: i, reverse: true, angle: Math.atan2(revTangent.y, revTangent.x) })
  }
  const pos = net.edges.map(() => [0, 0])
  for (const list of incident.values()) {
    list.sort((a, b) => a.angle - b.angle)
    list.forEach((item, idx) => { pos[item.edgeIndex][item.reverse ? 1 : 0] = idx })
  }
  const visited = net.edges.map(() => [false, false])
  const faces: string[][] = []
  const seen = new Set<string>()
  for (let startEdge = 0; startEdge < net.edges.length; startEdge++) {
    for (const startRev of [false, true]) {
      if (visited[startEdge][startRev ? 1 : 0]) continue
      let edgeIdx = startEdge, rev = startRev
      const edgeIds: string[] = []
      const ring: Point[] = []
      let guard = 0
      while (!visited[edgeIdx][rev ? 1 : 0] && guard++ <= net.edges.length * 2 + 2) {
        visited[edgeIdx][rev ? 1 : 0] = true
        const edge = net.edges[edgeIdx]
        edgeIds.push(edge.id)
        const fromId = rev ? edge.to : edge.from
        const toId = rev ? edge.from : edge.to
        const pFrom = vertexById.get(fromId)
        if (pFrom) ring.push({ x: pFrom.x, y: pFrom.y })
        if (edge.c1 && edge.c2) {
          ring.push(rev ? edge.c2 : edge.c1, rev ? edge.c1 : edge.c2)
        }
        const list = incident.get(toId)
        if (!list || !list.length) break
        const arrivalPos = pos[edgeIdx][rev ? 0 : 1]
        const next = list[(arrivalPos + list.length - 1) % list.length]
        edgeIdx = next.edgeIndex
        rev = next.reverse
      }
      if (edgeIdx !== startEdge || rev !== startRev || edgeIds.length < 2 || ring.length < 3) continue
      let twiceArea = 0
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length]
        twiceArea += a.x * b.y - b.x * a.y
      }
      if (twiceArea <= 1e-6) continue
      const unique = [...new Set(edgeIds)].sort()
      const key = unique.join('\0')
      if (!seen.has(key)) {
        seen.add(key)
        faces.push(unique)
      }
    }
  }
  return faces
}

function textOutlineNetwork(doc: DesignDocument, source: DesignNode): NonNullable<DesignNode['network']> | null {
  if (!source.text.trim().length) return null
  activateDocumentFonts(doc)
  const layout = kernelTextLayout(source)
  const paths = layout.spans.map(span => span.path.trim()).filter(Boolean)
  if (!paths.length) return null
  const net = pathNetwork(paths.join(' '))
  return net.vertices.length && net.edges.length ? net : null
}

function cubicAxisExtrema(p0: number, p1: number, p2: number, p3: number): [number, number] {
  let min = Math.min(p0, p3)
  let max = Math.max(p0, p3)
  const a = -p0 + 3 * p1 - 3 * p2 + p3
  const b = p0 - 2 * p1 + p2
  const c = p1 - p0
  const sample = (t: number) => {
    if (!(t > 0 && t < 1)) return
    const s = 1 - t
    const value = s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3
    if (value < min) min = value
    if (value > max) max = value
  }
  if (Math.abs(a) <= 1e-12) {
    if (Math.abs(b) > 1e-12) sample(-c / (2 * b))
  } else {
    const disc = b * b - a * c
    if (disc >= 0) {
      const root = Math.sqrt(disc)
      sample((-b + root) / a)
      sample((-b - root) / a)
    }
  }
  return [min, max]
}

function exactNetworkBounds(net: {
  vertices: readonly { id: string; x: number; y: number }[]
  edges: readonly { from: string; to: string; c1?: Point; c2?: Point }[]
}): { x: number; y: number; width: number; height: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const include = (x: number, y: number) => {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const byId = new Map<string, { x: number; y: number }>()
  for (const v of net.vertices) {
    byId.set(v.id, v)
    include(v.x, v.y)
  }
  for (const edge of net.edges) {
    if (!edge.c1 && !edge.c2) continue
    const a = byId.get(edge.from), d = byId.get(edge.to)
    if (!a || !d) continue
    const c1 = edge.c1 ?? a, c2 = edge.c2 ?? d
    const [x0, x1] = cubicAxisExtrema(a.x, c1.x, c2.x, d.x)
    const [y0, y1] = cubicAxisExtrema(a.y, c1.y, c2.y, d.y)
    include(x0, y0)
    include(x1, y1)
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

export function isCompatibleVectorBinding(target: DesignNode, key: string, allowOpacity = true): boolean {
  if (key === 'visible') return true
  if (key === 'opacity') return allowOpacity
  const fillMatch = /^fills\.(\d+)\.(color|opacity|stops\.(\d+)\.color)$/.exec(key)
  if (fillMatch) {
    const idx = Number(fillMatch[1])
    if (idx < target.fills.length) {
      if (fillMatch[3] === undefined) return true
      return Number(fillMatch[3]) < (target.fills[idx].stops?.length ?? 0)
    }
    return !!target.styleRefs?.fills
  }
  const strokeMatch = /^strokes\.(\d+)\.(width|paint\.color|paint\.opacity|paint\.stops\.(\d+)\.color)$/.exec(key)
  if (strokeMatch) {
    const idx = Number(strokeMatch[1])
    if (idx < target.strokes.length) {
      if (strokeMatch[3] === undefined) return true
      return Number(strokeMatch[3]) < (target.strokes[idx].paint.stops?.length ?? 0)
    }
    return !!target.styleRefs?.strokes
  }
  const effectMatch = /^effects\.(\d+)\..+$/.exec(key)
  if (effectMatch) {
    const idx = Number(effectMatch[1])
    return idx < target.effects.length || !!target.styleRefs?.effects
  }
  return false
}

export function copyFlattenStyleMetadata(
  target: DesignNode,
  source: DesignNode,
  fillDonor: DesignNode = source,
  strokeDonor: DesignNode = source,
): void {
  const styleRefs: Record<string, string> = {}
  if (fillDonor.styleRefs?.fills) styleRefs.fills = fillDonor.styleRefs.fills
  if (strokeDonor.styleRefs?.strokes) styleRefs.strokes = strokeDonor.styleRefs.strokes
  if (source.styleRefs?.effects) styleRefs.effects = source.styleRefs.effects
  if (Object.keys(styleRefs).length) target.styleRefs = styleRefs

  const bindings: Record<string, string> = {}
  const allowOpacity = target.opacity === source.opacity
  if (source.bindings) {
    for (const [key, varId] of Object.entries(source.bindings)) {
      if ((key === 'visible' || key === 'opacity' || key.startsWith('effects.')) &&
          isCompatibleVectorBinding(target, key, allowOpacity)) {
        bindings[key] = varId
      }
    }
  }
  if (fillDonor.bindings) {
    for (const [key, varId] of Object.entries(fillDonor.bindings)) {
      if (key.startsWith('fills.') && isCompatibleVectorBinding(target, key, allowOpacity)) {
        bindings[key] = varId
      }
    }
  }
  if (strokeDonor.bindings) {
    for (const [key, varId] of Object.entries(strokeDonor.bindings)) {
      if (key.startsWith('strokes.') && isCompatibleVectorBinding(target, key, allowOpacity)) {
        bindings[key] = varId
      }
    }
  }
  if (Object.keys(bindings).length) target.bindings = cloneValue(bindings)

  const variableModes = {
    ...(fillDonor.variableModes ? cloneValue(fillDonor.variableModes) : {}),
    ...(strokeDonor.variableModes ? cloneValue(strokeDonor.variableModes) : {}),
    ...(source.variableModes ? cloneValue(source.variableModes) : {}),
  }
  if (Object.keys(variableModes).length) target.variableModes = variableModes
  if (source.sketchFade !== undefined) target.sketchFade = cloneValue(source.sketchFade)
  if (fillDonor.sketchLayerStyleOverridden && target.styleRefs?.fills) target.sketchLayerStyleOverridden = true
  if (source.sizing !== undefined) target.sizing = sanitizeSizingForNonAutoLayout(source.sizing)
  if (source.constraints !== undefined) target.constraints = cloneValue(source.constraints)
  if (source.fixedToViewport) target.fixedToViewport = true
  if (source.stickyScroll) target.stickyScroll = true
  // Flatten keeps the flattened layer's own mask scope (#5834, matching
  // desktop Sketch); lower layers' mask flags are ignored, so only `source`
  // — the top-most named layer — may donate mask metadata.
  if (source.mask) {
    target.mask = true
    if (source.maskType !== undefined) target.maskType = source.maskType
    if (source.maskChain !== undefined) target.maskChain = source.maskChain
  }
}

export function pickFlattenStyleDonor(
  doc: DesignDocument,
  sources: readonly string[],
  named: DesignNode,
  front: DesignNode,
  channel: 'fill' | 'stroke',
  preferred?: DesignNode,
): DesignNode {
  const hasVisible = channel === 'fill'
    ? (n: DesignNode | undefined) => !!n?.fills.some(f => f.visible)
    : (n: DesignNode | undefined) => !!n?.strokes.some(s => s.visible && s.paint.visible)
  const hasAny = channel === 'fill'
    ? (n: DesignNode | undefined) => !!n?.fills.length
    : (n: DesignNode | undefined) => !!n?.strokes.length
  const scan = (predicate: (n: DesignNode | undefined) => boolean): DesignNode | undefined => {
    if (preferred && predicate(preferred)) return preferred
    if (predicate(front)) return front
    if (predicate(named)) return named
    for (let i = sources.length - 1; i >= 0; i--) {
      const candidate = doc.nodes[sources[i]]
      if (predicate(candidate)) return candidate
    }
    return undefined
  }
  return scan(hasVisible) ?? scan(hasAny) ?? preferred ?? named
}

export function flattenOperandNode(
  doc: DesignDocument,
  id: string,
  parents: ParentMap,
  parent?: string,
): DesignNode | null {
  const source = doc.nodes[id]
  if (!source) return null
  const matrix = parent
    ? multiply(inverse(worldMatrix(doc, parent, parents)), worldMatrix(doc, id, parents))
    : worldMatrix(doc, id, parents)
  if (source.kind === 'text') {
    const network = textOutlineNetwork(doc, source)
    if (!network) return null
    return { ...source, kind: 'vector', network, children: [], transform: matrix }
  }
  return { ...source, children: [], transform: matrix }
}

export function flattenEditableNetworks(
  doc: DesignDocument,
  sources: readonly string[],
  parent: string,
  parents: ParentMap,
  named: DesignNode,
  front: DesignNode,
): FlattenEditableResult {
  const parentInverse = inverse(worldMatrix(doc, parent, parents))
  const networks = sources.map(id => {
    const source = doc.nodes[id]
    const net = (() => {
      if (source.kind === 'text') {
        return textOutlineNetwork(doc, source) ?? { vertices: [], edges: [], fillRule: 'nonzero' as const }
      }
      try {
        return editableNetwork(source)
      } catch {
        return source.network ? structuredClone(source.network) : toNetwork(source)
      }
    })()
    const matrix = multiply(parentInverse, worldMatrix(doc, id, parents))
    const point = (p: { x: number; y: number }) => apply(matrix, p)
    const prefix = `${id}:`
    return {
      isText: source.kind === 'text',
      vertices: net.vertices.map(vertex => ({ ...point(vertex), id: prefix + vertex.id })),
      edges: net.edges.map(edge => ({
        ...edge,
        id: prefix + edge.id,
        from: prefix + edge.from,
        to: prefix + edge.to,
        ...(edge.c1 ? { c1: point(edge.c1) } : {}),
        ...(edge.c2 ? { c2: point(edge.c2) } : {}),
      })),
      curveModes: Object.fromEntries(Object.entries(net.curveModes ?? {}).map(([id, mode]) => [prefix + id, mode])),
      filledFaces: net.filledFaces?.map(face => face.map(edge => prefix + edge)),
      fillRule: net.fillRule,
    }
  })
  if (!networks.every(net => net.vertices.length && net.edges.length)) {
    return { message: '没有可展平的形状' }
  }
  const boxes = networks.map(exactNetworkBounds)
  const box = bounds(boxes.flatMap(item => boxPoints(item)))
  // A horizontal or vertical open line has a zero height or width, but its
  // endpoint network is still valid geometry. Only reject non-finite or
  // completely collapsed point shapes.
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
      box.width < 0 || box.height < 0 || (box.width <= 0 && box.height <= 0)) {
    return { message: '展平没有产生轮廓' }
  }
  const network: NonNullable<DesignNode['network']> = {
    vertices: networks.flatMap(net => net.vertices.map(vertex => ({ ...vertex, x: vertex.x - box.x, y: vertex.y - box.y }))),
    edges: networks.flatMap(net => net.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x - box.x, y: edge.c1.y - box.y } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x - box.x, y: edge.c2.y - box.y } } : {}),
    }))),
    fillRule: sources.length === 1 ? networks[0].fillRule : 'nonzero',
    ...(networks.some(net => net.curveModes && Object.keys(net.curveModes).length)
      ? { curveModes: Object.assign({}, ...networks.map(net => net.curveModes)) } : {}),
    ...(networks.some(net => net.filledFaces)
      ? { filledFaces: networks.flatMap(net => net.filledFaces ?? implicitFilledFaces(net)) } : {}),
  }
  const vector = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
  vector.name = named.name
  vector.network = network
  const fillDonor = pickFlattenStyleDonor(doc, sources, named, front, 'fill')
  const strokeDonor = pickFlattenStyleDonor(doc, sources, named, front, 'stroke')
  vector.fills = bakePaintsForTarget(doc, parent, parents, fillDonor, fillDonor.fills, vector)
  vector.strokes = bakeStrokesForTarget(doc, parent, parents, strokeDonor, strokeDonor.strokes, vector)
  // Bake ancestor group opacity above the flattened layer, anchored at top-most `front`.
  let effectiveOpacity = 1
  for (let at: string | undefined = front.id; at && at !== parent && doc.nodes[at]; at = parents.get(at))
    effectiveOpacity *= doc.nodes[at].opacity
  vector.opacity = effectiveOpacity
  vector.blend = named.blend
  vector.effects = cloneValue(named.effects)
  copyFlattenStyleMetadata(vector, named, fillDonor, strokeDonor)
  return { vector }
}

/** World-space contour as a geometry operand. The kernel reads the network. */
export function contourVector(rings: Point[][]): DesignNode {
  const box = bounds(rings.flat())
  const vector = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
  vector.strokes = []
  vector.fills = [paint()]
  vector.network = contoursToNetwork(rings.map(ring => ring.map(point => ({ x: point.x - box.x, y: point.y - box.y }))))
  return vector
}

/** Resolve each boolean with its own operation, including nested booleans,
 * then return world-space operands for a final union. */
export async function flattenMixedOperands(
  doc: DesignDocument,
  ordered: readonly string[],
  parents: ParentMap,
  runGeometry: (payload: { operation: NonNullable<DesignNode['booleanOperation']>; nodes: DesignNode[] }) => Promise<Point[][][]>,
  parent?: string,
): Promise<DesignNode[]> {
  const leaf = (id: string): DesignNode | null => flattenOperandNode(doc, id, parents, parent)
  const operands = async (id: string): Promise<DesignNode[]> => {
    const n = doc.nodes[id]
    if (!n || !n.visible || n.kind === 'slice' || n.instance || n.component) return []
    if (n.booleanOperation && n.children.length) {
      const parts: DesignNode[] = []
      for (const child of n.children) parts.push(...await operands(child))
      if (parts.length > resourceLimits().maxShapeBuilderSources) throw new Error(`一次最多展平 ${resourceLimits().maxShapeBuilderSources} 个形状`)
      if (parts.length <= 1) return parts
      const results = await runGeometry({ operation: n.booleanOperation, nodes: parts })
      const rings = results[0] || []
      return rings.length ? [contourVector(rings)] : []
    }
    if ((n.kind === 'group' || n.kind === 'frame' || n.kind === 'section') && n.children.length) {
      const parts: DesignNode[] = []
      if ((n.kind === 'frame' || n.kind === 'section') && n.fills.some(fill => fill.visible && fill.opacity > 0)) {
        const frameLeaf = leaf(id)
        if (frameLeaf) parts.push(frameLeaf)
      }
      for (const child of n.children) parts.push(...await operands(child))
      return parts
    }
    const built = leaf(id)
    return built ? [built] : []
  }
  const inputs: DesignNode[] = []
  for (const id of ordered) inputs.push(...await operands(id))
  return inputs
}
