import { editableNetwork } from './editable-network'
import { bounds } from './geometry'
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

/** Strict convexity check: rejects self-intersecting (bowtie), collinear, or concave quads (#4944). */
function isStrictlyConvexQuad(quad: Quad): boolean {
  if (!quad.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return false
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4], c = quad[(i + 2) % 4]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(cross) <= EPS) return false
    const current = cross > 0 ? 1 : -1
    if (sign === 0) sign = current
    else if (current !== sign) return false
  }
  return true
}

/** Unit-square homography. Returns null for a degenerate, concave, or self-intersecting quadrilateral. */
export function unitQuadHomography(quad: Quad): number[] | null {
  if (!isStrictlyConvexQuad(quad)) return null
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
  // Projective denominator g*u + h*v + 1 is affine on [0,1]^2; verifying all
  // four corners stay strictly positive guarantees finite projection everywhere.
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
    if (!(g * u + h * v + 1 > 1e-6)) return null
  }
  return [a, b, c, d, e, f, g, h]
}

export function projectUnit(h: readonly number[], u: number, v: number): Point {
  const denominator = h[6] * u + h[7] * v + 1
  if (!Number.isFinite(denominator) || Math.abs(denominator) <= 1e-9) {
    throw new Error('透视变换出现奇异投影')
  }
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
  if (affine) {
    const bx0 = Math.hypot(node.transform[0], node.transform[1])
    const by0 = Math.hypot(node.transform[2], node.transform[3])
    const bx1 = Math.hypot(affine[0], affine[1])
    const by1 = Math.hypot(affine[2], affine[3])
    const scaledAxes: ('width' | 'height')[] = []
    if (Math.abs(bx1 - bx0) > 1e-6 * Math.max(1, bx0)) scaledAxes.push('width')
    if (Math.abs(by1 - by0) > 1e-6 * Math.max(1, by0)) scaledAxes.push('height')
    let cleanedBindings: Record<string, string> | undefined
    let updateBindings = false
    if (scaledAxes.length && node.bindings) {
      const kept = Object.fromEntries(
        Object.entries(node.bindings).filter(([key]) => !scaledAxes.includes(key as 'width' | 'height')),
      )
      if (Object.keys(kept).length !== Object.keys(node.bindings).length) {
        updateBindings = true
        cleanedBindings = Object.keys(kept).length ? kept : undefined
      }
    }
    return {
      transform: affine,
      ...(updateBindings ? { bindings: cleanedBindings } : {}),
    }
  }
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
  const cleanedStrokes = node.strokes.some(s => s.strokeSide !== undefined && s.sideWeights === undefined)
    ? node.strokes.map(s => {
        if (s.strokeSide === undefined || s.sideWeights !== undefined) return s
        const { strokeSide: _droppedSide, ...rest } = s
        return rest
      })
    : undefined
  let cleanedBindings: Record<string, string> | undefined
  let updateBindings = false
  if (node.bindings) {
    const kept = Object.fromEntries(Object.entries(node.bindings).filter(([key]) =>
      key !== 'width' && key !== 'height' && key !== 'cornerRadius' &&
      !key.startsWith('strokeWeights.') && !key.startsWith('radii.')))
    if (Object.keys(kept).length !== Object.keys(node.bindings).length) {
      updateBindings = true
      cleanedBindings = Object.keys(kept).length ? kept : undefined
    }
  }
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
    cornerStyle: undefined,
    cornerStyles: undefined,
    strokeWeights: undefined,
    ...(cleanedStrokes ? { strokes: cleanedStrokes } : {}),
    ...(updateBindings ? { bindings: cleanedBindings } : {}),
    vectorBrush: undefined,
    dynamicStroke: undefined,
  }
}

/** Drag one corner while its opposite corner moves symmetrically about the
 * quad center. That keeps the layer an affine parallelogram, so single-corner
 * Sketch Transform drags can skew/scale frames, groups, text, images and
 * rounded or gradient shapes instead of dead-ending in the perspective path. */
export function movedQuad(quad: Quad, index: number, point: Point): Quad {
  if (index < 0 || index > 3 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return quad.map(corner => ({ ...corner })) as unknown as Quad
  }
  const opposite = (index + 2) % 4
  const dx = point.x - quad[index].x
  const dy = point.y - quad[index].y
  return quad.map((corner, at) => {
    if (at === index) return { x: point.x, y: point.y }
    if (at === opposite) return { x: corner.x - dx, y: corner.y - dy }
    return { x: corner.x, y: corner.y }
  }) as unknown as Quad
}

/** Command-drag one corner alone; other corners stay put for a perspective quad. */
export function movedQuadCorner(quad: Quad, index: number, point: Point): Quad {
  if (index < 0 || index > 3 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return quad.map(corner => ({ ...corner })) as unknown as Quad
  }
  return quad.map((corner, at) =>
    at === index ? { x: point.x, y: point.y } : { x: corner.x, y: corner.y }) as unknown as Quad
}

/** Drag the midpoint of edge i (corner i -> corner i+1) to move both corners together. */
export function movedQuadEdge(quad: Quad, index: number, point: Point): Quad {
  if (index < 0 || index > 3 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return quad.map(corner => ({ ...corner })) as unknown as Quad
  }
  const next = (index + 1) % 4
  const midpoint = {
    x: (quad[index].x + quad[next].x) / 2,
    y: (quad[index].y + quad[next].y) / 2,
  }
  const dx = point.x - midpoint.x
  const dy = point.y - midpoint.y
  return quad.map((corner, at) =>
    at === index || at === next
      ? { x: corner.x + dx, y: corner.y + dy }
      : { x: corner.x, y: corner.y }) as unknown as Quad
}

export function quadEdgeMidpoint(quad: Quad, index: number): Point {
  const next = (index + 1) % 4
  return {
    x: (quad[index].x + quad[next].x) / 2,
    y: (quad[index].y + quad[next].y) / 2,
  }
}

