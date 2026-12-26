import { inverse, multiply, regularShapePoints } from './geometry'
import type { CurveCommand, DesignDocument, DesignNode, Matrix, Point } from './model'
import { activeSiblingMask } from './mask-chain'
import { REPEAT_MAX_NODES, repeatStep } from './repeat-transforms'
import { isSketchHotspot } from './sketch-hotspot'

export type GeometrySnapKind = 'vertex' | 'corner' | 'center'
export type GeometrySnap = { point: Point; kind: GeometrySnapKind }
export type GeometryCandidate = GeometrySnap
export type GeometrySnapOptions = {
  doc: DesignDocument
  pageId: string
  parents: ReadonlyMap<string, string>
  excludeId: string
  point: Point
  /** World-unit radius, normally 6 / zoom. */
  radius: number
  limit?: number
}

const KIND_RANK: Record<GeometrySnapKind, number> = { vertex: 0, corner: 1, center: 2 }

function isNonSnapHelperNode(doc: DesignDocument, node: DesignNode): boolean {
  return node.kind === 'slice' || isSketchHotspot(doc, node)
}

function primitiveShapeVertices(node: DesignNode): Point[] | null {
  if (node.network || node.vectorGeometry) return null
  if (node.kind === 'ellipse' && !node.arc) {
    const { width, height } = node
    return [{ x: width / 2, y: 0 }, { x: width, y: height / 2 },
      { x: width / 2, y: height }, { x: 0, y: height / 2 }]
  }
  if (node.kind !== 'polygon' && node.kind !== 'star') return null
  const count = Number.isInteger(node.points) ? node.points : Math.round(node.points)
  if (!Number.isFinite(count) || count < 3 || count > 256) return null
  if (node.kind === 'star') {
    const inner = Number.isFinite(node.innerRadius) ? Math.max(0, Math.min(1, node.innerRadius)) : 0.45
    return regularShapePoints(node.width, node.height, count, inner)
  }
  return regularShapePoints(node.width, node.height, count)
}

function commandEndpoint(command: CurveCommand): [number, number] | null {
  if (command === 'close') return null
  if ('move' in command) return command.move.length >= 2 ? [command.move[0], command.move[1]] : null
  if ('line' in command) return command.line.length >= 2 ? [command.line[0], command.line[1]] : null
  // Only extract on-curve anchor endpoints from quad/cubic commands, never off-curve handles (#4944).
  if ('quad' in command) return command.quad.length >= 4 ? [command.quad[2], command.quad[3]] : null
  return command.cubic.length >= 6 ? [command.cubic[4], command.cubic[5]] : null
}

function commandPointCount(commands: readonly CurveCommand[] | undefined): number {
  if (!commands) return 0
  let count = 0
  for (const command of commands) {
    if (commandEndpoint(command)) count += 1
  }
  return count
}

function forEachCommandPoint(commands: readonly CurveCommand[] | undefined, visit: (x: number, y: number) => void): void {
  if (!commands) return
  for (const command of commands) {
    const endpoint = commandEndpoint(command)
    if (endpoint) visit(endpoint[0], endpoint[1])
  }
}

type ActiveClip = { inv: Matrix; width: number; height: number }
const EMPTY_CLIPS: readonly ActiveClip[] = []
const CLIP_EPS = 1e-6

function pointInsideClips(clips: readonly ActiveClip[], x: number, y: number): boolean {
  for (const clip of clips) {
    const lx = clip.inv[0] * x + clip.inv[2] * y + clip.inv[4]
    const ly = clip.inv[1] * x + clip.inv[3] * y + clip.inv[5]
    if (!Number.isFinite(lx) || !Number.isFinite(ly)) return false
    if (lx < -CLIP_EPS || ly < -CLIP_EPS || lx > clip.width + CLIP_EPS || ly > clip.height + CLIP_EPS) return false
  }
  return true
}

function nextDescendantClips(
  node: DesignNode,
  matrix: Matrix,
  inheritedClips: readonly ActiveClip[],
  siblingMask = false,
): { clips: readonly ActiveClip[]; clippedAll: boolean } {
  if (!node.clip && !siblingMask) return { clips: inheritedClips, clippedAll: false }
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12 || node.width <= 0 || node.height <= 0) {
    return { clips: inheritedClips, clippedAll: true }
  }
  return {
    clips: [...inheritedClips, { inv: inverse(matrix), width: node.width, height: node.height }],
    clippedAll: false,
  }
}

type MatrixResolution = { matrix: Matrix; hops: number }
type MatrixStackEntry = {
  local?: Matrix
  copy?: number
  id: string
  parentId: string
  parentMatrix: Matrix | undefined
  parentHops: number | undefined
  clips: readonly ActiveClip[]
}
/** Resolve world matrices along the explicit traversal stack, carrying each
 * parent matrix once. The parent-map walk is only a fallback for callers whose
 * `parents` map disagrees with the document tree. */
function createMatrixLookup(doc: DesignDocument, parents: ReadonlyMap<string, string>) {
  let cache: Map<string, MatrixResolution | null> | undefined
  const fromParents = (id: string): MatrixResolution | null => {
    if (!cache) cache = new Map()
    if (cache.has(id)) return cache.get(id)!
    const chain: string[] = []
    let current: string | undefined = id
    while (current && doc.nodes[current]) {
      chain.push(current)
      if (chain.length > 65) {
        cache.set(id, null)
        return null
      }
      const parent = parents.get(current)
      if (!parent || !doc.nodes[parent]) break
      current = parent
    }
    if (!chain.length) {
      cache.set(id, null)
      return null
    }
    let matrix = doc.nodes[chain[chain.length - 1]].transform
    for (let at = chain.length - 2; at >= 0; at--) matrix = multiply(matrix, doc.nodes[chain[at]].transform)
    const resolved = { matrix, hops: chain.length - 1 }
    cache.set(id, resolved)
    return resolved
  }
  return (id: string, entry: MatrixStackEntry): MatrixResolution | null => {
    const node = doc.nodes[id]
    if (!node) return null
    const declaredParent = parents.get(id)
    const parentNode = declaredParent ? doc.nodes[declaredParent] : undefined
    const local = entry.local ?? node.transform
    if (!declaredParent || !parentNode) return { matrix: local, hops: 0 }
    if (entry.parentMatrix !== undefined && entry.parentHops !== undefined && declaredParent === entry.parentId) {
      if (entry.parentHops >= 64) return null
      return { matrix: multiply(entry.parentMatrix, local), hops: entry.parentHops + 1 }
    }
    return fromParents(id)
  }
}

// Both the candidate list and the culled query walk identical appearances.
// Track mask chains in authored order, then pop in the existing top-first
// order. Looking up each sibling's mask independently would be quadratic.
function visitSnapLayers(
  doc: DesignDocument, page: { id: string; children: readonly string[] }, excludeId: string,
  parents: ReadonlyMap<string, string>,
  visit: (geometry: NodeSnapGeometry, matrix: Matrix, clips: readonly ActiveClip[]) => boolean,
): boolean {
  const lookup = createMatrixLookup(doc, parents)
  const stack: MatrixStackEntry[] = []
  const enqueue = (parent: { id: string; children: readonly string[] }, inherited: readonly ActiveClip[], basis?: MatrixResolution) => {
    let clips = inherited
    let obscured = false
    for (const id of parent.children) {
      const node = doc.nodes[id]
      if (!node) continue
      const mask = activeSiblingMask(node)
      if (node.maskChain === 'break' || mask) {
        clips = inherited
        obscured = false
      }
      if (obscured) continue
      const entry = { id, parentId: parent.id, parentMatrix: basis?.matrix, parentHops: basis?.hops, clips }
      if (node.visible && id !== excludeId) stack.push(entry)
      if (mask) {
        const resolved = lookup(id, entry)
        if (!resolved) { obscured = true; continue }
        const state = nextDescendantClips(node, resolved.matrix, inherited, true)
        clips = state.clips
        obscured = state.clippedAll
      }
    }
  }
  enqueue(page, EMPTY_CLIPS)
  let copies = 0
  while (stack.length) {
    const entry = stack.pop()
    if (!entry) break
    const node = doc.nodes[entry.id]
    if (isNonSnapHelperNode(doc, node)) continue
    const resolved = lookup(entry.id, entry)
    if (!resolved) continue
    const repeat = node.repeat
    const next = (entry.copy ?? 0) + 1
    if (repeat && next < repeat.count && next < 256 && copies < REPEAT_MAX_NODES) {
      // Defer the next copy until after this subtree. The repeat step acts
      // in parent space, not in the page's coordinate system.
      copies++
      stack.push({ ...entry, copy: next, local: multiply(repeatStep(repeat), entry.local ?? node.transform) })
    }
    // Boolean groups have their own result bounds and hide the operands.
    // Ordinary groups contribute only their children's geometry.
    if ((node.kind !== 'group' || node.booleanOperation) && !visit(nodeSnapGeometry(node), resolved.matrix, entry.clips)) return false
    if (node.booleanOperation || !node.children.length) continue
    const child = nextDescendantClips(node, resolved.matrix, entry.clips)
    if (!child.clippedAll) enqueue(node, child.clips, resolved)
  }
  return true
}

/** Figma's Snap to Geometry candidates: authored vertices plus the corners and
 * centre of every visible layer, mapped to world space. Control handles stay
 * out so the target is always a stable shape landmark. */
export function geometrySnapCandidates(
  doc: DesignDocument,
  pageId: string,
  excludeId: string,
  parents: ReadonlyMap<string, string>,
  limit = 20_000,
): GeometryCandidate[] {
  const page = doc.pages.find(page => page.id === pageId)
  if (!page) return []
  const out: GeometryCandidate[] = []
  const seen = new Map<string, number>()
  const push = (matrix: Matrix, clips: readonly ActiveClip[], px: number, py: number, kind: GeometrySnapKind) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    const x = matrix[0] * px + matrix[2] * py + matrix[4]
    const y = matrix[1] * px + matrix[3] * py + matrix[5]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (clips.length && !pointInsideClips(clips, x, y)) return
    const key = `${x.toFixed(6)},${y.toFixed(6)}`
    const existingIndex = seen.get(key)
    if (existingIndex !== undefined) {
      if (KIND_RANK[kind] < KIND_RANK[out[existingIndex].kind]) out[existingIndex] = { point: { x, y }, kind }
      return
    }
    if (out.length >= limit) return
    seen.set(key, out.length)
    out.push({ point: { x, y }, kind })
  }
  visitSnapLayers(doc, page, excludeId, parents, (geometry, matrix, clips) => {
    for (const candidate of geometry.points) push(matrix, clips, candidate.x, candidate.y, candidate.kind)
    return out.length < limit
  })
  return out
}

const SNAP_SKIP_MARGIN = 2e-6
type LocalSnapPoint = { x: number; y: number; kind: GeometrySnapKind }
type NodeSnapGeometry = {
  points: LocalSnapPoint[]
  /** Upper bound on emitted candidates, matching the legacy traversal count. */
  potential: number
  /** Local AABB of finite candidate points, or null when none are finite. */
  bounds: [number, number, number, number] | null
}
type CachedNodeSnapGeometry = NodeSnapGeometry & {
  kind: DesignNode['kind']
  width: number
  height: number
  shapePoints: number
  innerRadius: number
  network: DesignNode['network']
  vectorGeometry: DesignNode['vectorGeometry']
  arc: DesignNode['arc']
  cornerX: number
  cornerY: number
}
const nodeSnapGeometryCache = new WeakMap<DesignNode, CachedNodeSnapGeometry>()

/** Snapshot immutable node geometry once; preview edits replace only the
 * dragged node object, so every other node keeps this candidate cache.
 * Compare shallow geometry identity too, in case a caller mutates a node
 * record in place between snaps. */
function nodeSnapGeometry(node: DesignNode): NodeSnapGeometry {
  const cached = nodeSnapGeometryCache.get(node)
  const corner = node.vectorGeometry?.cornerSource
  const cornerX = corner?.scale?.[0] ?? 1
  const cornerY = corner?.scale?.[1] ?? 1
  if (cached && cached.kind === node.kind && cached.width === node.width && cached.height === node.height &&
      cached.arc === node.arc && cached.cornerX === cornerX && cached.cornerY === cornerY &&
      cached.shapePoints === node.points && cached.innerRadius === node.innerRadius &&
      cached.network === node.network && cached.vectorGeometry === node.vectorGeometry) return cached
  const points: LocalSnapPoint[] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const add = (x: number, y: number, kind: GeometrySnapKind) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    points.push({ x, y, kind })
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  add(0, 0, 'corner')
  add(node.width, 0, 'corner')
  add(node.width, node.height, 'corner')
  add(0, node.height, 'corner')
  add(node.width / 2, node.height / 2, 'center')
  let potential = 5
  const shapeVertices = primitiveShapeVertices(node)
  if (shapeVertices) {
    potential += shapeVertices.length
    for (const vertex of shapeVertices) add(vertex.x, vertex.y, 'vertex')
  }
  if (node.network) {
    potential += node.network.vertices.length
    for (const vertex of node.network.vertices) add(vertex.x, vertex.y, 'vertex')
  }
  if (node.vectorGeometry) {
    potential += commandPointCount(node.vectorGeometry.fill) + commandPointCount(node.vectorGeometry.stroke)
    forEachCommandPoint(node.vectorGeometry.fill, (x, y) => add(x, y, 'vertex'))
    forEachCommandPoint(node.vectorGeometry.stroke, (x, y) => add(x, y, 'vertex'))
    if (corner?.network) {
      potential += corner.network.vertices.length
      for (const vertex of corner.network.vertices) add(vertex.x * cornerX, vertex.y * cornerY, 'vertex')
    }
  }
  const geometry: CachedNodeSnapGeometry = {
    points,
    potential,
    bounds: points.length ? [minX, minY, maxX, maxY] : null,
    kind: node.kind,
    width: node.width,
    height: node.height,
    shapePoints: node.points,
    innerRadius: node.innerRadius,
    network: node.network,
    vectorGeometry: node.vectorGeometry,
    arc: node.arc, cornerX, cornerY,
  }
  nodeSnapGeometryCache.set(node, geometry)
  return geometry
}

/** Nearest snap target inside the screen-space radius. Ties prefer authored
 * vertices over corners and centres. */
export function nearestGeometrySnap(options: GeometrySnapOptions): GeometrySnap | null {
  const { doc, pageId, parents, excludeId, point, radius } = options
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  const limit = options.limit ?? 20_000
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return null
  const cappedNearest = (): GeometrySnap | null => {
    const candidates = geometrySnapCandidates(doc, pageId, excludeId, parents, limit)
    let cappedBest: GeometrySnap | null = null
    let cappedDistance = radius
    for (const candidate of candidates) {
      const distance = Math.hypot(candidate.point.x - point.x, candidate.point.y - point.y)
      if (distance > cappedDistance + 1e-9) continue
      if (distance < cappedDistance - 1e-9 || !cappedBest ||
          (Math.abs(distance - cappedDistance) <= 1e-9 && KIND_RANK[candidate.kind] < KIND_RANK[cappedBest.kind])) {
        cappedBest = { point: candidate.point, kind: candidate.kind }
        cappedDistance = distance
      }
    }
    return cappedBest
  }
  // The potential count runs alongside the search so the uncapped path never
  // traverses the page twice. If the cap could truncate the legacy candidate
  // list, abort and reproduce the legacy-capped result exactly.
  let potential = 0
  let best: GeometrySnap | null = null
  let bestDistance = radius
  const seen = new Map<string, number>()
  const nearLimit = radius + SNAP_SKIP_MARGIN
  const push = (matrix: Matrix, clips: readonly ActiveClip[], px: number, py: number, kind: GeometrySnapKind) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    const x = matrix[0] * px + matrix[2] * py + matrix[4]
    const y = matrix[1] * px + matrix[3] * py + matrix[5]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const dx = x - point.x
    const dy = y - point.y
    if (Math.abs(dx) > nearLimit || Math.abs(dy) > nearLimit) return
    const distance = Math.hypot(dx, dy)
    if (distance > nearLimit) return
    if (clips.length && !pointInsideClips(clips, x, y)) return
    const key = `${x.toFixed(6)},${y.toFixed(6)}`
    const prevRank = seen.get(key)
    if (prevRank !== undefined && KIND_RANK[kind] >= prevRank) return
    seen.set(key, KIND_RANK[kind])
    if (distance > bestDistance + 1e-9) return
    if (distance < bestDistance - 1e-9 || !best ||
        (Math.abs(distance - bestDistance) <= 1e-9 && KIND_RANK[kind] < KIND_RANK[best.kind])) {
      best = { point: { x, y }, kind }
      bestDistance = distance
    }
  }
  const complete = visitSnapLayers(doc, page, excludeId, parents, (geometry, matrix, clips) => {
    potential += geometry.potential
    if (potential > limit) return false
    let culled = false
    if (geometry.bounds) {
      const [minX, minY, maxX, maxY] = geometry.bounds
      let wx0 = Infinity, wy0 = Infinity, wx1 = -Infinity, wy1 = -Infinity
      let finite = true
      for (let corner = 0; corner < 4; corner++) {
        const px = corner === 1 || corner === 2 ? maxX : minX
        const py = corner >= 2 ? maxY : minY
        const wx = matrix[0] * px + matrix[2] * py + matrix[4]
        const wy = matrix[1] * px + matrix[3] * py + matrix[5]
        if (!Number.isFinite(wx) || !Number.isFinite(wy)) { finite = false; break }
        if (wx < wx0) wx0 = wx
        if (wy < wy0) wy0 = wy
        if (wx > wx1) wx1 = wx
        if (wy > wy1) wy1 = wy
      }
      const extX = Math.max(Math.abs(minX), Math.abs(maxX))
      const extY = Math.max(Math.abs(minY), Math.abs(maxY))
      const magnitude = Math.max(1, Math.abs(matrix[0]) * extX, Math.abs(matrix[1]) * extX,
        Math.abs(matrix[2]) * extY, Math.abs(matrix[3]) * extY, Math.abs(matrix[4]), Math.abs(matrix[5]),
        Math.abs(point.x), Math.abs(point.y))
      const margin = nearLimit + magnitude * 1e-12
      culled = finite && (
        point.x < wx0 - margin || point.x > wx1 + margin ||
        point.y < wy0 - margin || point.y > wy1 + margin
      )
    }
    if (!culled) {
      for (const candidate of geometry.points) push(matrix, clips, candidate.x, candidate.y, candidate.kind)
    }
    return true
  })
  return complete ? best : cappedNearest()
}
