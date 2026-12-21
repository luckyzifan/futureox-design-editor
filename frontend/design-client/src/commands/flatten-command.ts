import { selectionLocalBounds } from '../canvas-view'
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
import { node, paint, type DesignDocument, type DesignNode, type Point } from '../model'

export type FlattenEditableResult =
  | { vector: DesignNode }
  | { message: string }

/** Merge editable network geometry into one parent-local vector.
 * Figma Flatten keeps every authored contour, bezier handle and open stroke.
 * Running a fill union here destroyed curves and internal intersections, so
 * the caller merges the editable networks directly. */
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
  const boxes = sources.map(id => {
    const local = selectionLocalBounds(doc, id)
    const matrix = multiply(parentInverse, worldMatrix(doc, id, parents))
    return bounds(boxPoints(local).map(point => apply(matrix, point)))
  })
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
      ? { filledFaces: networks.flatMap(net => net.filledFaces ?? []) } : {}),
  }
  const vector = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
  vector.name = named.name
  vector.network = network
  vector.fills = cloneValue(front.fills.length ? front.fills : named.fills)
  vector.strokes = cloneValue(front.strokes.length ? front.strokes : named.strokes)
  // Bake ancestor group opacity above the flattened layer.
  let effectiveOpacity = 1
  for (let at: string | undefined = sources[0]; at && at !== parent && doc.nodes[at]; at = parents.get(at))
    effectiveOpacity *= doc.nodes[at].opacity
  vector.opacity = effectiveOpacity
  vector.blend = named.blend
  vector.effects = cloneValue(named.effects)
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
): Promise<DesignNode[]> {
  const leaf = (id: string): DesignNode => ({ ...doc.nodes[id], children: [], transform: worldMatrix(doc, id, parents) })
  const operands = async (id: string): Promise<DesignNode[]> => {
    const n = doc.nodes[id]
    if (!n || !n.visible || n.kind === 'text' || n.kind === 'slice' || n.instance || n.component) return []
    if (n.booleanOperation && n.children.length) {
      const parts: DesignNode[] = []
      for (const child of n.children) parts.push(...await operands(child))
      if (parts.length > 64) throw new Error('一次最多展平 64 个形状')
      if (parts.length <= 1) return parts
      const results = await runGeometry({ operation: n.booleanOperation, nodes: parts })
      const rings = results[0] || []
      return rings.length ? [contourVector(rings)] : []
    }
    if ((n.kind === 'group' || n.kind === 'frame' || n.kind === 'section') && n.children.length) {
      const parts: DesignNode[] = []
      if ((n.kind === 'frame' || n.kind === 'section') && n.fills.some(fill => fill.visible && fill.opacity > 0)) parts.push(leaf(id))
      for (const child of n.children) parts.push(...await operands(child))
      return parts
    }
    return [leaf(id)]
  }
  const inputs: DesignNode[] = []
  for (const id of ordered) inputs.push(...await operands(id))
  return inputs
}
