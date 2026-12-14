import { strokeWalks } from './geometry'
import { edit_vector_corners_json } from './generated/design-kernel/design_kernel'
import { MAX_SKETCH_RADIUS, toggleSketchMaxRadius } from './canvas-material-handles'
import type { DesignNode, Network, VectorCornerSource, VectorGeometry } from './model'

type PointCorner =
  | { kind: 'rectangle'; index: number; radius: number; scale: 1 }
  | { kind: 'contour'; index: number; radius: number; scale: number; source: VectorCornerSource }

/** The corner kernel edits one closed straight outline with a single fill. */
function isClosedStraightContour(network: Network): boolean {
  const count = network.vertices.length
  if (count < 3 || count > 10000 || network.edges.length !== count) return false
  const ids = new Set(network.vertices.map(vertex => vertex.id))
  if (ids.size !== count || new Set(network.vertices.map(({ x, y }) => `${x},${y}`)).size !== count ||
      network.vertices.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) ||
      network.edges.some(edge => edge.c1 || edge.c2 || edge.from === edge.to || !ids.has(edge.from) || !ids.has(edge.to))) return false
  const walks = strokeWalks(network)
  if (walks.length !== 1 || !walks[0].closed || walks[0].edges.length !== count) return false
  if (!network.filledFaces) return true
  const [face] = network.filledFaces
  const edgeIds = new Set(network.edges.map(edge => edge.id))
  return network.filledFaces.length === 1 && face.length === count &&
    new Set(face).size === count && face.every(id => edgeIds.has(id))
}

export function editablePointCorner(node: DesignNode, network: Network, vertexId: string): PointCorner | undefined {
  const vertex = network.vertices.find(point => point.id === vertexId)
  if (!vertex) return
  if (node.kind === 'rectangle' && !node.network && !node.vectorGeometry && !node.autoCorners) {
    const corners = [[0, 0], [node.width, 0], [node.width, node.height], [0, node.height]]
    const index = corners.findIndex(([x, y]) => x === vertex.x && y === vertex.y)
    if (index >= 0) return { kind: 'rectangle', index, radius: node.radii[index], scale: 1 }
    return
  }

  const existing = node.vectorGeometry?.cornerSource
  if (!existing && (node.vectorBrush || node.dynamicStroke || node.vectorGeometry?.stroke ||
      node.cornerRadius || node.arc || node.autoCorners || node.radii.some(radius => radius > 0) ||
      !isClosedStraightContour(network))) return
  const source: VectorCornerSource = existing ?? {
    network, radii: network.vertices.map(() => 0), smoothing: 0, scale: [1, 1],
  }
  const index = source.network.vertices.findIndex(point => point.id === vertexId)
  if (index >= 0) return { kind: 'contour', index, radius: source.radii[index], scale: Math.min(...source.scale), source }
}

function roundedGeometry(source: VectorCornerSource, radii: readonly number[], smoothing = source.smoothing): VectorGeometry {
  const input: VectorGeometry = { fillRule: source.network.fillRule, fill: [], cornerSource: source }
  return JSON.parse(edit_vector_corners_json(JSON.stringify(input), Float64Array.from(radii), smoothing)) as VectorGeometry
}

export function setEditablePointCorner(node: DesignNode, corner: PointCorner, radius: number): void {
  if (!Number.isFinite(radius) || radius < 0 || radius > 1e7) throw Error('矢量圆角数值无效')
  if (radius === corner.radius) return
  if (corner.kind === 'rectangle') {
    node.radii[corner.index] = radius
    return
  }
  const radii = [...corner.source.radii]
  radii[corner.index] = radius
  const geometry = roundedGeometry(corner.source, radii)
  node.kind = 'vector'
  delete node.network
  node.vectorGeometry = geometry
}

/** The selected point's corner smoothing. Sketch keeps one smoothing value per
 * editable contour, so this reuses `cornerSource.smoothing`; rectangles keep
 * the shared `smoothing` field used by the Corners section. */
export function setEditablePointSmoothing(node: DesignNode, corner: PointCorner, smoothing: number): void {
  if (!Number.isFinite(smoothing) || smoothing < 0 || smoothing > 1) throw Error('矢量圆角平滑度无效')
  if (corner.kind === 'rectangle') {
    if (node.smoothing !== smoothing) node.smoothing = smoothing
    return
  }
  if (corner.source.smoothing === smoothing) return
  const geometry = roundedGeometry(corner.source, corner.source.radii, smoothing)
  node.kind = 'vector'
  delete node.network
  node.vectorGeometry = geometry
}

/** Maximum is the largest admitted radius. The existing corner kernel fits it
 * to each adjacent edge, matching the rectangle Max sentinel. */
export function toggleEditablePointMaxCorner(node: DesignNode, corner: PointCorner): void {
  if (corner.kind === 'rectangle') {
    toggleSketchMaxRadius(node, corner.index)
    return
  }
  setEditablePointCorner(node, corner, corner.radius === MAX_SKETCH_RADIUS ? 0 : MAX_SKETCH_RADIUS)
}

/** Point editing exposes the retained sharp anchors, in rendered local units. */
export function cornerAnchorNetwork(source: VectorCornerSource): Network {
  const [sx, sy] = source.scale
  const { vertices, edges, fillRule, curveModes, filledFaces } = source.network
  // This also runs inside an editor draft. Copy the authored fields without
  // passing the draft proxy to structuredClone.
  return {
    vertices: vertices.map(vertex => ({ ...vertex, x: vertex.x * sx, y: vertex.y * sy })),
    edges: edges.map(edge => ({ ...edge })),
    fillRule,
    ...(curveModes ? { curveModes: { ...curveModes } } : {}),
    ...(filledFaces ? { filledFaces: filledFaces.map(face => [...face]) } : {}),
  }
}

/** Keep the corner parameters when an anchor edit keeps the authored contour. */
export function pointNetworkPatch(node: DesignNode, network: Network): Partial<DesignNode> {
  const common = { kind: 'vector', arc: undefined, cornerRadius: undefined } as const
  const prior = node.vectorGeometry?.cornerSource
  if (!prior || !isClosedStraightContour(network)) return { ...common, network, vectorGeometry: undefined }

  const [sx, sy] = prior.scale
  const authored = new Map(prior.network.vertices.map((vertex, index) => [vertex.id, { vertex, radius: prior.radii[index] }]))
  const source: VectorCornerSource = {
    ...prior,
    network: {
      ...network,
      vertices: network.vertices.map(point => {
        const old = authored.get(point.id)?.vertex
        return { ...point, x: old && old.x * sx === point.x ? old.x : point.x / sx,
          y: old && old.y * sy === point.y ? old.y : point.y / sy }
      }),
    },
    radii: network.vertices.map(point => authored.get(point.id)?.radius ?? 0),
  }
  return { ...common, network: undefined, vectorGeometry: roundedGeometry(source, source.radii) }
}
