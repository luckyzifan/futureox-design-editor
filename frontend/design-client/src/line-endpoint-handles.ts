import type { DesignNode, Matrix, Network, Point, Vertex } from './model'
import { apply, cloneNetwork, inverse, multiply, translate } from './geometry'

/** A 2-vertex line (including an arrow, which is a line with an end marker)
 * has a single authored edge. Imported vector paths keep the vector tool. */
export type LineEndpoint = 'start' | 'end'
export type LineEndpoints = { start: Vertex; end: Vertex }

/** Figma and Sketch both drag a line from its two endpoint handles, not from
 * a 2D box. Only the authored two-point line owns this control. */
export function lineEndpointVertices(node: DesignNode | undefined | null): LineEndpoints | null {
  if (!node || node.kind !== 'line' || node.vectorGeometry || !node.network) return null
  const { vertices, edges } = node.network
  if (vertices.length !== 2 || edges.length !== 1) return null
  const edge = edges[0]
  if (!edge || edge.from === edge.to) return null
  const start = vertices.find(vertex => vertex.id === edge.from)
  const end = vertices.find(vertex => vertex.id === edge.to)
  return start && end ? { start, end } : null
}

/** A line endpoint is a free 2D point. The four-way move cursor describes that
 * gesture; the box's axis resize cursor would falsely promise an axis lock. */
export const LINE_ENDPOINT_CURSOR = 'move'

/** Keep the selected line hovered before the pointer reaches its tiny handle.
 * The same radius as the rendered 22px screen hit target. */
export function lineEndpointHit(node: DesignNode | undefined | null, local: Point, radius: number): boolean {
  if (!(radius > 0) || !finite(local)) return false
  const endpoints = lineEndpointVertices(node)
  if (!endpoints) return false
  return Math.hypot(local.x - endpoints.start.x, local.y - endpoints.start.y) <= radius ||
    Math.hypot(local.x - endpoints.end.x, local.y - endpoints.end.y) <= radius
}

/** Constrain a world point to the line through the opposite authored endpoint
 * and the dragged endpoint's original position. Projecting in world space keeps
 * the visible angle exact inside rotated or mirrored parents. A zero-length
 * authored line has no direction to preserve, so the pointer stays free. */
function constrainEndpointWorld(other: Point, moving: Point, pointer: Point): Point {
  const dirX = moving.x - other.x, dirY = moving.y - other.y
  const length = Math.hypot(dirX, dirY)
  if (!(length > 1e-9)) return pointer
  const ux = dirX / length, uy = dirY / length
  const px = pointer.x - other.x, py = pointer.y - other.y
  const along = px * ux + py * uy
  return { x: other.x + ux * along, y: other.y + uy * along }
}

function finite(point: Point | undefined): boolean {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
}

/** Shift the network into a fresh local box while keeping every authored point
 * at the same parent-space position. A line dragged past its opposite end must
 * grow the box, never write a negative-scale mirror matrix. */
function normalizeLineNetwork(node: DesignNode, network: Network): Partial<DesignNode> | null {
  const points = [
    ...network.vertices,
    ...network.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => !!point)),
  ]
  if (!points.length || points.some(point => !finite(point))) return null
  const minX = Math.min(...points.map(point => point.x))
  const minY = Math.min(...points.map(point => point.y))
  const maxX = Math.max(...points.map(point => point.x))
  const maxY = Math.max(...points.map(point => point.y))
  for (const point of points) {
    point.x -= minX
    point.y -= minY
  }
  const spanX = maxX - minX, spanY = maxY - minY
  return {
    network,
    transform: multiply(node.transform, translate(minX, minY)),
    // The line tool authors a 1-unit box for a perfectly axis-aligned line;
    // keep that convention so a horizontal drag stays a valid layer box.
    width: spanX === 0 ? 1 : spanX,
    height: spanY === 0 ? 1 : spanY,
  }
}

/** Drag one authored endpoint to a world point. The patch keeps the start node
 * as the source of truth across every pointer sample, so coalesced moves do
 * not accumulate rounding or flip the transform. */
export function lineEndpointDragPatch(
  node: DesignNode,
  matrix: Matrix,
  endpoint: LineEndpoint,
  pointer: Point,
  shift = false,
): Partial<DesignNode> | null {
  const endpoints = lineEndpointVertices(node)
  if (!endpoints || !finite(pointer) || !matrix.every(Number.isFinite)) return null
  const inverseMatrix = inverse(matrix)
  let target = apply(inverseMatrix, pointer)
  if (shift) {
    const other = endpoint === 'start' ? endpoints.end : endpoints.start
    const moving = endpoint === 'start' ? endpoints.start : endpoints.end
    target = apply(inverseMatrix, constrainEndpointWorld(apply(matrix, other), apply(matrix, moving), pointer))
  }
  if (!finite(target)) return null
  const network = cloneNetwork(node.network!)
  const vertex = network.vertices.find(point => point.id === (endpoint === 'start' ? endpoints.start.id : endpoints.end.id))
  if (!vertex) return null
  vertex.x = target.x
  vertex.y = target.y
  return normalizeLineNetwork(node, network)
}
