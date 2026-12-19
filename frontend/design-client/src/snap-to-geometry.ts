import { apply, multiply } from './geometry'
import type { CurveCommand, DesignDocument, DesignNode, Matrix, Point } from './model'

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

function commandPoints(commands: readonly CurveCommand[] | undefined): Point[] {
  if (!commands) return []
  const points: Point[] = []
  for (const command of commands) {
    if (command === 'close') continue
    const values = 'move' in command ? command.move
      : 'line' in command ? command.line
        : 'quad' in command ? command.quad : command.cubic
    for (let at = 0; at + 1 < values.length; at += 2) points.push({ x: values[at], y: values[at + 1] })
  }
  return points
}

function commandPointCount(commands: readonly CurveCommand[] | undefined): number {
  if (!commands) return 0
  let count = 0
  for (const command of commands) {
    if (command === 'close') continue
    const values = 'move' in command ? command.move
      : 'line' in command ? command.line
        : 'quad' in command ? command.quad : command.cubic
    count += Math.floor(values.length / 2)
  }
  return count
}

function forEachCommandPoint(commands: readonly CurveCommand[] | undefined, visit: (x: number, y: number) => void): void {
  if (!commands) return
  for (const command of commands) {
    if (command === 'close') continue
    const values = 'move' in command ? command.move
      : 'line' in command ? command.line
        : 'quad' in command ? command.quad : command.cubic
    for (let at = 0; at + 1 < values.length; at += 2) visit(values[at], values[at + 1])
  }
}

type MatrixResolution = { matrix: Matrix; hops: number }
type MatrixStackEntry = {
  id: string
  parentId: string
  parentMatrix: Matrix | undefined
  parentHops: number | undefined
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
    if (!declaredParent || !parentNode) return { matrix: node.transform, hops: 0 }
    if (entry.parentMatrix !== undefined && entry.parentHops !== undefined && declaredParent === entry.parentId) {
      if (entry.parentHops >= 64) return null
      return { matrix: multiply(entry.parentMatrix, node.transform), hops: entry.parentHops + 1 }
    }
    return fromParents(id)
  }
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
  const seen = new Set<string>()
  const push = (matrix: Matrix, point: Point, kind: GeometrySnapKind) => {
    if (out.length >= limit || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const mapped = apply(matrix, point)
    if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) return
    const key = `${mapped.x.toFixed(6)},${mapped.y.toFixed(6)}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ point: mapped, kind })
  }
  const lookup = createMatrixLookup(doc, parents)
  const stack: MatrixStackEntry[] = page.children.map(id => ({
    id, parentId: page.id, parentMatrix: undefined, parentHops: undefined,
  }))
  while (stack.length) {
    const entry = stack.pop()!
    const id = entry.id
    if (id === excludeId) continue
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    const resolved = lookup(id, entry)
    if (!resolved) continue
    const matrix = resolved.matrix
    for (const corner of [{ x: 0, y: 0 }, { x: node.width, y: 0 }, { x: node.width, y: node.height }, { x: 0, y: node.height }])
      push(matrix, corner, 'corner')
    push(matrix, { x: node.width / 2, y: node.height / 2 }, 'center')
    if (node.network) for (const vertex of node.network.vertices) push(matrix, vertex, 'vertex')
    if (node.vectorGeometry) {
      for (const point of commandPoints(node.vectorGeometry.fill)) push(matrix, point, 'vertex')
      for (const point of commandPoints(node.vectorGeometry.stroke)) push(matrix, point, 'vertex')
      if (node.vectorGeometry.cornerSource?.network)
        for (const vertex of node.vectorGeometry.cornerSource.network.vertices) push(matrix, vertex, 'vertex')
    }
    // Once the public candidate limit is reached, no later node can contribute.
    if (out.length >= limit) break
    for (const child of node.children) stack.push({
      id: child, parentId: id, parentMatrix: matrix, parentHops: resolved.hops,
    })
  }
  return out
}

const SNAP_SKIP_MARGIN = 2e-6
/** Upper bound on candidates one node can emit, matching the legacy candidate
 * traversal count (finite filtering and dedupe only lower the real count). */
function nodeSnapPotential(node: DesignNode): number {
  let count = 5
  if (node.network) count += node.network.vertices.length
  if (node.vectorGeometry) {
    count += commandPointCount(node.vectorGeometry.fill) + commandPointCount(node.vectorGeometry.stroke)
    if (node.vectorGeometry.cornerSource?.network) count += node.vectorGeometry.cornerSource.network.vertices.length
  }
  return count
}

type SnapStackEntry = MatrixStackEntry & {
  /** Structural descendant of a node whose world matrix failed; count its
   * potential for the cap decision without emitting or resolving a matrix. */
  countOnly: boolean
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
  const seen = new Set<string>()
  const nearLimit = radius + SNAP_SKIP_MARGIN
  const push = (matrix: Matrix, px: number, py: number, kind: GeometrySnapKind) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    const x = matrix[0] * px + matrix[2] * py + matrix[4]
    const y = matrix[1] * px + matrix[3] * py + matrix[5]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const distance = Math.hypot(x - point.x, y - point.y)
    if (distance > nearLimit) return
    const key = `${x.toFixed(6)},${y.toFixed(6)}`
    if (seen.has(key)) return
    seen.add(key)
    if (distance > bestDistance + 1e-9) return
    if (distance < bestDistance - 1e-9 || !best ||
        (Math.abs(distance - bestDistance) <= 1e-9 && KIND_RANK[kind] < KIND_RANK[best.kind])) {
      best = { point: { x, y }, kind }
      bestDistance = distance
    }
  }
  const lookup = createMatrixLookup(doc, parents)
  const stack: SnapStackEntry[] = page.children.map(id => ({
    id, parentId: page.id, parentMatrix: undefined, parentHops: undefined, countOnly: false,
  }))
  while (stack.length) {
    const entry = stack.pop()!
    const id = entry.id
    if (id === excludeId) continue
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    potential += nodeSnapPotential(node)
    if (potential > limit) return cappedNearest()
    if (entry.countOnly) {
      for (const child of node.children) stack.push({
        id: child, parentId: id, parentMatrix: undefined, parentHops: undefined, countOnly: true,
      })
      continue
    }
    const resolved = lookup(id, entry)
    if (!resolved) {
      for (const child of node.children) stack.push({
        id: child, parentId: id, parentMatrix: undefined, parentHops: undefined, countOnly: true,
      })
      continue
    }
    const matrix = resolved.matrix
    const hops = resolved.hops
    const w = node.width, h = node.height
    push(matrix, 0, 0, 'corner')
    push(matrix, w, 0, 'corner')
    push(matrix, w, h, 'corner')
    push(matrix, 0, h, 'corner')
    push(matrix, w / 2, h / 2, 'center')
    if (node.network) for (const vertex of node.network.vertices) push(matrix, vertex.x, vertex.y, 'vertex')
    if (node.vectorGeometry) {
      forEachCommandPoint(node.vectorGeometry.fill, (x, y) => push(matrix, x, y, 'vertex'))
      forEachCommandPoint(node.vectorGeometry.stroke, (x, y) => push(matrix, x, y, 'vertex'))
      if (node.vectorGeometry.cornerSource?.network)
        for (const vertex of node.vectorGeometry.cornerSource.network.vertices) push(matrix, vertex.x, vertex.y, 'vertex')
    }
    for (const child of node.children) stack.push({
      id: child, parentId: id, parentMatrix: matrix, parentHops: hops, countOnly: false,
    })
  }
  return best
}
