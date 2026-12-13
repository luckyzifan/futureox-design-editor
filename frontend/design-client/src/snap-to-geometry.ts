import { apply, worldMatrix } from './geometry'
import type { CurveCommand, DesignDocument, Point } from './model'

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
  const push = (matrix: ReturnType<typeof worldMatrix>, point: Point, kind: GeometrySnapKind) => {
    if (out.length >= limit || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const mapped = apply(matrix, point)
    if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) return
    const key = `${mapped.x.toFixed(6)},${mapped.y.toFixed(6)}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ point: mapped, kind })
  }
  const stack = [...page.children]
  while (stack.length) {
    const id = stack.pop()!
    if (id === excludeId) continue
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    let matrix: ReturnType<typeof worldMatrix>
    try {
      matrix = worldMatrix(doc, id, parents)
    } catch {
      continue
    }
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
    stack.push(...node.children)
  }
  return out
}

/** Nearest snap target inside the screen-space radius. Ties prefer authored
 * vertices over corners and centres. */
export function nearestGeometrySnap(options: GeometrySnapOptions): GeometrySnap | null {
  const { doc, pageId, parents, excludeId, point, radius } = options
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  const candidates = geometrySnapCandidates(doc, pageId, excludeId, parents, options.limit)
  let best: GeometrySnap | null = null
  let bestDistance = radius
  for (const candidate of candidates) {
    const distance = Math.hypot(candidate.point.x - point.x, candidate.point.y - point.y)
    if (distance > bestDistance + 1e-9) continue
    if (distance < bestDistance - 1e-9 || !best ||
        (Math.abs(distance - bestDistance) <= 1e-9 && KIND_RANK[candidate.kind] < KIND_RANK[best.kind])) {
      best = { point: candidate.point, kind: candidate.kind }
      bestDistance = distance
    }
  }
  return best
}
