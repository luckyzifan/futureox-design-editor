import type { DesignNode, Network } from './model'
import { cloneNetwork, toNetwork } from './geometry'
import { kernelSvgPaths, kernelGeometryNetwork } from './kernel/picking'
import { pathNetwork } from './path-network'
import { cornerAnchorNetwork } from './vector-point-corners'

/** Tangent-matched quarter-ellipse cubic control length. This editing draft is
 * an approximation; the unedited authored ellipse must keep its native Arc. */
export const ELLIPSE_EDIT_KAPPA = (4 / 3) * Math.tan(Math.PI / 8)

/** A closed contour repeats its start coordinate. Keep one anchor there so a
 * seam edge cannot leave a stationary twin when the visible anchor moves. */
function weldContourSeams(network: Network): Network {
  const key = (vertex: { x: number; y: number }) => `${vertex.x.toFixed(6)},${vertex.y.toFixed(6)}`
  const canonical = new Map<string, string>()
  for (const vertex of network.vertices) if (!canonical.has(key(vertex))) canonical.set(key(vertex), vertex.id)
  const byId = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const remap = (id: string) => {
    const vertex = byId.get(id)
    return vertex ? canonical.get(key(vertex)) ?? id : id
  }
  return {
    ...network,
    vertices: network.vertices.filter(vertex => canonical.get(key(vertex)) === vertex.id),
    edges: network.edges.map(edge => ({ ...edge, from: remap(edge.from), to: remap(edge.to) }))
      .filter(edge => edge.from !== edge.to),
    ...(network.filledFaces ? { filledFaces: network.filledFaces.map(face => face.map(remap)) } : {}),
  }
}

/** A detached editing overlay. Calling this never converts the document node.
 * Stable primitive vertex IDs keep pointer/handle ownership across rerenders. */
export function editableNetwork(source: DesignNode, sketch = false): Network {
  if (source.network) return cloneNetwork(source.network)
  if (source.vectorGeometry) return kernelGeometryNetwork(source.vectorGeometry)
  const vertexId = (index: number) => `${source.id}:edit:v${index}`
  const edgeId = (index: number) => `${source.id}:edit:e${index}`
  if (source.kind === 'ellipse' && !source.arc) {
    const rx = source.width / 2, ry = source.height / 2
    const kx = rx * ELLIPSE_EDIT_KAPPA, ky = ry * ELLIPSE_EDIT_KAPPA
    return {
      vertices: [
        { id: vertexId(0), x: source.width, y: ry },
        { id: vertexId(1), x: rx, y: source.height },
        { id: vertexId(2), x: 0, y: ry },
        { id: vertexId(3), x: rx, y: 0 },
      ],
      edges: [
        { id: edgeId(0), from: vertexId(0), to: vertexId(1), c1: { x: source.width, y: ry + ky }, c2: { x: rx + kx, y: source.height } },
        { id: edgeId(1), from: vertexId(1), to: vertexId(2), c1: { x: rx - kx, y: source.height }, c2: { x: 0, y: ry + ky } },
        { id: edgeId(2), from: vertexId(2), to: vertexId(3), c1: { x: 0, y: ry - ky }, c2: { x: rx - kx, y: 0 } },
        { id: edgeId(3), from: vertexId(3), to: vertexId(0), c1: { x: rx + kx, y: 0 }, c2: { x: source.width, y: ry - ky } },
      ],
      curveModes: {
        [vertexId(0)]: 'mirrored',
        [vertexId(1)]: 'mirrored',
        [vertexId(2)]: 'mirrored',
        [vertexId(3)]: 'mirrored',
      },
      fillRule: 'evenodd',
    }
  }
  const rounded = source.arc !== undefined || !!source.cornerRadius || source.radii.some(radius => radius > 0)
  const paths = rounded ? kernelSvgPaths(source) : null
  if (rounded && !paths) throw new Error('参数化图形需要已就绪的矢量内核')
  // An explicitly edited vector uses cubic control points. Until the first real
  // vector edit the retained native arc remains authoritative for every render.
  const draft = paths ? weldContourSeams(pathNetwork(paths.stroke)) : toNetwork(source)
  const ids = new Map(draft.vertices.map((vertex, index) => [vertex.id, vertexId(index)]))
  const network: Network = {
    vertices: draft.vertices.map((vertex, index) => ({ ...vertex, id: vertexId(index) })),
    edges: draft.edges.map((edge, index) => ({ ...edge, id: edgeId(index), from: ids.get(edge.from)!, to: ids.get(edge.to)! })),
    fillRule: draft.fillRule,
  }
  // The kernel's rectangle contour begins at the top-right corner while the
  // primitive contour now begins at the top-left. Normalize to top-right first
  // for Figma and let Sketch Tab walk clockwise from top-left, keeping stable
  // IDs and edge connectivity if the user switches layouts while editing.
  if (source.kind === 'rectangle' && network.vertices.length === 4) {
    const [first, second] = network.vertices
    if (first.x === 0 && first.y === 0 && second?.x === source.width && second?.y === 0) {
      network.vertices = [...network.vertices.slice(1), first]
      if (network.edges.length === 4 && network.edges[0].from === first.id)
        network.edges = [...network.edges.slice(1), network.edges[0]]
    }
    const [head, , , tail] = network.vertices
    if (sketch && head.x === source.width && head.y === 0 && tail.x === 0 && tail.y === 0) {
      network.vertices.unshift(network.vertices.pop()!)
      if (network.edges.at(-1)?.from === tail.id) network.edges.unshift(network.edges.pop()!)
    }
  }
  return network
}

export function editablePointNetwork(source: DesignNode, sketch = false): Network {
  const corners = source.vectorGeometry?.cornerSource
  return corners ? cornerAnchorNetwork(corners) : editableNetwork(source, sketch)
}

/** Call only after a real geometry edit, within the editor's single gesture
 * transaction. Enter/Esc, selection and a motionless pointer must not call it. */
export function materializeEditableNetwork(source: DesignNode, edited: Network): DesignNode {
  const result = structuredClone(source)
  applyEditableNetwork(result, cloneNetwork(edited))
  return result
}

export function applyEditableNetwork(node: DesignNode, edited: Network) {
  node.kind = 'vector'
  node.network = edited
  delete node.arc
  delete node.vectorGeometry
  delete node.cornerRadius
  delete node.strokeWeights
  delete node.autoCorners
  delete node.cornerStyle
  delete node.cornerStyles
  for (const stroke of node.strokes) {
    if (stroke.sideWeights === undefined) delete stroke.strokeSide
  }
  if (node.bindings) {
    for (const key of Object.keys(node.bindings)) {
      if (key === 'cornerRadius' || key.startsWith('strokeWeights.') || key.startsWith('radii.')) {
        delete node.bindings[key]
      }
    }
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
}
