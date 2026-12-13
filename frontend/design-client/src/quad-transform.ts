import { editableNetwork } from './editable-network'
import { apply, bounds, inverse } from './geometry'
import type { DesignNode, Matrix, Network, Point } from './model'

export type Quad = readonly [Point, Point, Point, Point]

const EPS = 1e-7

function close(a: Point, b: Point) {
  return Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS
}

/** Affine mapping of the local box to a parallelogram, or null when the
 * fourth corner breaks the parallelogram (a perspective distortion). */
export function quadAffine(width: number, height: number, quad: Quad): Matrix | null {
  if (!(width > 0) || !(height > 0)) return null
  const [o, u, v, q3] = quad
  if (![o, u, v, q3].every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return null
  // Corners are clockwise: origin, width, height, then the fourth point.
  const predicted = { x: u.x + q3.x - o.x, y: u.y + q3.y - o.y }
  if (!close(predicted, v)) return null
  return [(u.x - o.x) / width, (u.y - o.y) / width, (q3.x - o.x) / height, (q3.y - o.y) / height, o.x, o.y]
}

/** Unit-square homography. Returns null for a degenerate quadrilateral. */
export function unitQuadHomography(quad: Quad): number[] | null {
  const [p0, p1, p2, p3] = quad
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y
  let a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number
  if (Math.abs(dx3) <= EPS && Math.abs(dy3) <= EPS) {
    ;[a, b, c, d, e, f, g, h] = [
      p1.x - p0.x, p3.x - p0.x, p0.x,
      p1.y - p0.y, p3.y - p0.y, p0.y,
      0, 0,
    ]
  } else {
    const denominator = dx1 * dy2 - dx2 * dy1
    if (Math.abs(denominator) <= EPS) return null
    g = (dx3 * dy2 - dx2 * dy3) / denominator
    h = (dx1 * dy3 - dx3 * dy1) / denominator
    ;[a, b, c, d, e, f] = [
      p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
      p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    ]
  }
  if (![a, b, c, d, e, f, g, h].every(Number.isFinite)) return null
  return [a, b, c, d, e, f, g, h]
}

export function projectUnit(h: readonly number[], u: number, v: number): Point {
  const denominator = h[6] * u + h[7] * v + 1
  return {
    x: (h[0] * u + h[1] * v + h[2]) / denominator,
    y: (h[3] * u + h[4] * v + h[5]) / denominator,
  }
}

function straightNetwork(node: DesignNode): Network | null {
  if (node.children.length || node.arc || node.vectorBrush || node.dynamicStroke) return null
  if (!['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'].includes(node.kind)) return null
  if (node.radii.some(radius => radius !== 0) || node.cornerRadius) return null
  if (node.vectorGeometry) {
    const commands = [...node.vectorGeometry.fill, ...(node.vectorGeometry.stroke ?? [])]
    if (commands.some(command => command !== 'close' && !('move' in command) && !('line' in command))) return null
  }
  let network: Network
  try {
    network = editableNetwork(node)
  } catch {
    return null
  }
  if (network.edges.some(edge => edge.c1 || edge.c2)) return null
  return network
}

function flatPaints(node: DesignNode) {
  return [...node.fills, ...node.strokes.map(stroke => stroke.paint)]
    .every(paint => !paint.visible || paint.kind === 'solid')
}

/** Apply a Sketch-style four-corner Transform. A parallelogram is an affine
 * placement and stays editable for every layer kind. A true perspective quad
 * is exact only for a flat-coloured straight polygon; frames, text, bitmaps,
 * gradients and curved outlines fail closed instead of silently changing. */
export function quadTransformPatch(node: DesignNode, quad: Quad): Partial<DesignNode> {
  const points = [...quad]
  if (!points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) {
    throw new Error('变换角点无效')
  }
  const affine = quadAffine(node.width, node.height, quad)
  if (affine) return { transform: affine }
  const network = straightNetwork(node)
  const homography = unitQuadHomography(quad)
  if (!network || !homography) {
    throw new Error('此图层无法保留四角透视变换；请展开为纯色直边矢量，或使用仿射变换')
  }
  if (!flatPaints(node)) {
    throw new Error('此填充或描边包含渐变、图片或材质，无法在不改变画面的情况下做四角透视')
  }
  const mapped: Network = {
    ...network,
    vertices: network.vertices.map(vertex => {
      const point = projectUnit(homography, vertex.x / Math.max(node.width, EPS), vertex.y / Math.max(node.height, EPS))
      return { ...vertex, x: point.x, y: point.y }
    }),
  }
  const box = bounds(mapped.vertices)
  const width = Math.max(1e-6, box.width)
  const height = Math.max(1e-6, box.height)
  mapped.vertices = mapped.vertices.map(vertex => ({ ...vertex, x: vertex.x - box.x, y: vertex.y - box.y }))
  return {
    kind: 'vector',
    width,
    height,
    transform: [1, 0, 0, 1, box.x, box.y],
    network: mapped,
    vectorGeometry: undefined,
    arc: undefined,
    cornerRadius: undefined,
    radii: [0, 0, 0, 0],
    autoCorners: undefined,
    vectorBrush: undefined,
    dynamicStroke: undefined,
  }
}

/** Current four corners in parent space. */
export function nodeQuad(node: DesignNode): Quad {
  const [a, b, c, d, e, f] = node.transform
  const point = (x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f })
  return [point(0, 0), point(node.width, 0), point(node.width, node.height), point(0, node.height)]
}

/** World corners and the world→parent inverse used by the drag surface. */
export function quadTransformFrame(doc: { nodes: Record<string, DesignNode> }, id: string,
  parents: ReadonlyMap<string, string>, worldMatrix: (id: string) => Matrix) {
  const node = doc.nodes[id]
  if (!node) return null
  const parent = parents.get(id)
  const parentMatrix = parent && doc.nodes[parent] ? worldMatrix(parent) : [1, 0, 0, 1, 0, 0] as Matrix
  const inverseParent = inverse(parentMatrix)
  const toParent = (point: Point) => apply(inverseParent, point)
  const toWorld = (point: Point) => apply(parentMatrix, point)
  return { node, parentMatrix, toParent, toWorld, corners: nodeQuad(node).map(toParent) as unknown as Quad }
}

export function quadContains(quad: Quad, point: Point) {
  const inside = bounds([...quad])
  return point.x >= inside.x && point.y >= inside.y && point.x <= inside.x + inside.width && point.y <= inside.y + inside.height
}

export function movedQuad(quad: Quad, index: number, point: Point): Quad {
  return quad.map((corner, at) => at === index ? point : corner) as unknown as Quad
}

export function quadCentroid(quad: Quad): Point {
  return {
    x: quad.reduce((sum, point) => sum + point.x, 0) / 4,
    y: quad.reduce((sum, point) => sum + point.y, 0) / 4,
  }
}

