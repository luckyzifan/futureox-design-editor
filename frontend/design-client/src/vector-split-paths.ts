import type { DesignDocument, DesignNode, Edge, Network, Vertex } from './model'
import { editablePointNetwork } from './editable-network'
import { isEffectivelyLocked } from './layer-lock'
import { protectedNodeReason } from './protected-node'
import { isSketchHotspot } from './sketch-hotspot'

const VECTOR_OPERATION_CONTAINERS = new Set<DesignNode['kind']>(['frame', 'section', 'group', 'slice', 'text'])

export function isFigmaVectorOperationNode(node: DesignNode | undefined, doc?: DesignDocument): boolean {
  return !!node && !node.instanceOrigin && !node.instance && !node.component && !node.componentSet &&
    !node.locked && !VECTOR_OPERATION_CONTAINERS.has(node.kind) &&
    !node.connector && !node.board && !node.textPath &&
    !(doc && (isSketchHotspot(doc, node) || isEffectivelyLocked(doc, node.id) || protectedNodeReason(doc, node.id) !== null))
}

export function splitVectorPaths(node: DesignNode | undefined, cutAt?: string): Network[] | null {
  if (!node || node.kind !== 'vector' || (!node.network && !node.vectorGeometry?.cornerSource) || node.children.length ||
      node.instance || node.instanceOrigin || node.component || node.componentSet) return null
  const source = node.network ?? editablePointNetwork(node, false)
  const vertices = new Map(source.vertices.map(vertex => [vertex.id, vertex]))
  const incident = new Map(source.vertices.map(vertex => [vertex.id, [] as Edge[]]))
  for (const edge of source.edges) {
    const from = incident.get(edge.from), to = incident.get(edge.to)
    if (!from || !to) return null
    from.push(edge)
    to.push(edge)
  }
  if (cutAt !== undefined && incident.get(cutAt)?.length !== 2) return null

  const paths: Network[] = []
  const visited = new Map<string, number>()
  const addPath = (anchor: Vertex, start?: Edge) => {
    const path: Network = { vertices: [anchor], edges: [], fillRule: source.fillRule }
    const seenVertices = new Set([anchor.id])
    let from = anchor.id, edge = start
    while (edge && !visited.has(edge.id)) {
      visited.set(edge.id, paths.length)
      path.edges.push(edge)
      const to = edge.from === from ? edge.to : edge.from
      if (!seenVertices.has(to)) {
        seenVertices.add(to)
        path.vertices.push(vertices.get(to)!)
      }
      const neighbors = incident.get(to)!
      if (neighbors.length !== 2 || to === cutAt) break
      from = to
      edge = neighbors[0] === edge ? neighbors[1] : neighbors[0]
    }
    const curveModes = path.vertices.flatMap(vertex => {
      const mode = source.curveModes && Object.hasOwn(source.curveModes, vertex.id)
        ? source.curveModes[vertex.id] : undefined
      return mode ? [[vertex.id, mode] as const] : []
    })
    if (curveModes.length) path.curveModes = Object.fromEntries(curveModes)
    if (source.filledFaces) path.filledFaces = []
    paths.push(path)
  }

  // Traverse branches and open ends first. Remaining edges belong to cycles.
  for (const vertex of source.vertices) {
    const neighbors = incident.get(vertex.id)!
    if (neighbors.length === 2 && vertex.id !== cutAt) continue
    for (const edge of neighbors) if (!visited.has(edge.id)) addPath(vertex, edge)
  }
  for (const edge of source.edges) if (!visited.has(edge.id)) addPath(vertices.get(edge.from)!, edge)
  for (const vertex of source.vertices) if (!incident.get(vertex.id)!.length) addPath(vertex)
  if (paths.length < 2) return null
  // Cutting a single open path must leave one copy of its anchor on each side.
  // Leave the other subpaths alone if the edit would split more than this path.
  if (cutAt !== undefined && (paths.length !== 2 ||
      paths.some(path => !path.edges.length || !path.vertices.some(vertex => vertex.id === cutAt)))) return null

  // A face must stay in one path. Splitting its boundary would lose its fill.
  for (const face of source.filledFaces ?? []) {
    const owner = visited.get(face[0])
    if (owner === undefined || face.some(edge => visited.get(edge) !== owner)) return null
    paths[owner].filledFaces!.push([...face])
  }
  return paths
}
