import { strokeWalks } from './geometry'
import { edit_vector_corners_json, edit_vector_corners_per_point_json, vector_geometry_network_json } from './generated/design-kernel/design_kernel'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { unbindNodeBindings } from './node-binding-unbind'
import { localizedRuntimeError } from './runtime-error-i18n'
import { clearPrimitiveVectorProperties, primitiveVectorCleanupPatch } from './vector-geometry-bindings'
import type { DesignNode, Edge, Network, VectorCornerSource, VectorGeometry, Vertex } from './model'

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
  if (node.kind === 'rectangle' && !node.network && !node.vectorGeometry) {
    const corners = [[0, 0], [node.width, 0], [node.width, node.height], [0, node.height]]
    const index = corners.findIndex(([x, y]) => x === vertex.x && y === vertex.y)
    if (index >= 0) return { kind: 'rectangle', index, radius: node.radii[index], scale: 1 }
    return
  }

  const existing = node.vectorGeometry?.cornerSource
  const uniformCornerRadius =
    (node.kind === 'polygon' || node.kind === 'star') &&
    !node.network &&
    !node.vectorGeometry &&
    typeof node.cornerRadius === 'number' &&
    Number.isFinite(node.cornerRadius) &&
    node.cornerRadius > 0
      ? node.cornerRadius
      : 0
  if (!existing && (node.vectorBrush || node.dynamicStroke || node.vectorGeometry?.stroke ||
      (!uniformCornerRadius && node.cornerRadius) || node.arc || node.autoCorners || node.radii.some(radius => radius > 0) ||
      !isClosedStraightContour(network))) return
  const initialSmoothing = uniformCornerRadius > 0 && Number.isFinite(node.smoothing) && node.smoothing >= 0 && node.smoothing <= 1
    ? node.smoothing
    : 0
  const source: VectorCornerSource = existing ?? {
    network,
    radii: network.vertices.map(() => uniformCornerRadius),
    smoothing: initialSmoothing,
    scale: [1, 1],
  }
  const index = source.network.vertices.findIndex(point => point.id === vertexId)
  if (index >= 0) return { kind: 'contour', index, radius: source.radii[index], scale: Math.min(...source.scale), source }
}

/** Resolve the selected corners of one edited node in selection order.
 * Mixed corner kinds or unrelated contours have no shared point edit. */
export function editablePointCorners(node: DesignNode, network: Network, vertexIds: readonly string[]): PointCorner[] | undefined {
  const ids = [...new Set(vertexIds)]
  if (!ids.length) return
  const corners = ids.map(id => editablePointCorner(node, network, id))
  if (corners.some(corner => !corner)) return
  const selected = corners as PointCorner[]
  const first = selected[0]
  if (selected.some(corner => corner.kind !== first.kind)) return
  if (first.kind === 'contour') {
    const source = first.source
    if (selected.some(corner => corner.kind !== 'contour' || corner.source.network !== source.network)) return
  }
  return selected
}

export function pointCornerSmoothing(node: DesignNode, corner: PointCorner): number {
  return corner.kind === 'rectangle' ? node.smoothing : (corner.source.smoothings?.[corner.index] ?? corner.source.smoothing)
}

function effectiveSmoothings(source: VectorCornerSource): number[] {
  return source.smoothings ? [...source.smoothings] : source.network.vertices.map(() => source.smoothing)
}

function roundedGeometry(source: VectorCornerSource, radii: readonly number[], smoothings?: readonly number[]): VectorGeometry {
  const input: VectorGeometry = { fillRule: source.network.fillRule, fill: [], cornerSource: source }
  if (smoothings === undefined) {
    return JSON.parse(edit_vector_corners_json(JSON.stringify(input), Float64Array.from(radii), source.smoothing)) as VectorGeometry
  }
  return JSON.parse(edit_vector_corners_per_point_json(
    JSON.stringify(input), Float64Array.from(radii), Float64Array.from(smoothings),
  )) as VectorGeometry
}

/** Radius-only layer edit that keeps the authored per-vertex smoothing array. */
export function editVectorCornerRadii(geometry: VectorGeometry, radii: readonly number[]): VectorGeometry {
  const source = geometry.cornerSource
  if (!source) return geometry
  if (source.smoothings === undefined) {
    return JSON.parse(edit_vector_corners_json(JSON.stringify(geometry), Float64Array.from(radii), source.smoothing)) as VectorGeometry
  }
  return JSON.parse(edit_vector_corners_per_point_json(
    JSON.stringify(geometry), Float64Array.from(radii), Float64Array.from(source.smoothings),
  )) as VectorGeometry
}

/** Use the uniform kernel when all overrides agree, keeping the compact source representation. */
export function editVectorCornerSmoothings(geometry: VectorGeometry, values: readonly number[]): VectorGeometry {
  const source = geometry.cornerSource
  if (!source) return geometry
  if (!values.length || values.length !== source.radii.length || values.some(v => !Number.isFinite(v) || v < 0 || v > 1))
    throw localizedRuntimeError('矢量圆角平滑度无效')
  const input = JSON.stringify(geometry), radii = Float64Array.from(source.radii)
  return JSON.parse(values.every(v => v === values[0])
    ? edit_vector_corners_json(input, radii, values[0])
    : edit_vector_corners_per_point_json(input, radii, Float64Array.from(values))) as VectorGeometry
}

export function setEditablePointCorner(node: DesignNode, corner: PointCorner, radius: number): void {
  setEditablePointCorners(node, [corner], radius)
}

export function setEditablePointCorners(node: DesignNode, corners: readonly PointCorner[], radius: number): void {
  if (!Number.isFinite(radius) || radius < 0 || radius > 1e7) throw localizedRuntimeError('矢量圆角数值无效')
  const first = corners[0]
  if (!first) return
  if (corners.some(corner => corner.kind !== first.kind)) throw localizedRuntimeError('所选顶点不属于同一圆角对象')
  if (first.kind === 'rectangle') {
    delete node.autoCorners
    const unbind: string[] = ['cornerRadius']
    for (const corner of corners) {
      if (corner.kind === 'rectangle') {
        node.radii[corner.index] = radius
        unbind.push(`radii.${corner.index}`)
      }
    }
    unbindNodeBindings(node, unbind)
    return
  }
  const source = first.source
  const radii = [...source.radii]
  let changed = false
  for (const corner of corners) {
    if (corner.kind !== 'contour' || corner.source.network !== source.network) throw localizedRuntimeError('所选顶点不属于同一圆角对象')
    if (radii[corner.index] === radius) continue
    radii[corner.index] = radius
    changed = true
  }
  if (!changed) return
  const geometry = source.smoothings === undefined
    ? roundedGeometry(source, radii)
    : roundedGeometry(source, radii, effectiveSmoothings(source))
  clearPrimitiveVectorProperties(node)
  delete node.network
  node.vectorGeometry = geometry
}

export function setEditablePointSmoothings(node: DesignNode, corners: readonly PointCorner[], smoothing: number): void {
  if (!Number.isFinite(smoothing) || smoothing < 0 || smoothing > 1) throw localizedRuntimeError('矢量圆角平滑度无效')
  const first = corners[0]
  if (!first) return
  if (corners.some(corner => corner.kind !== first.kind)) throw localizedRuntimeError('所选顶点不属于同一圆角对象')
  if (first.kind === 'rectangle') {
    if (smoothing > 0) {
      delete node.cornerStyle
      delete node.cornerStyles
    }
    if (node.smoothing !== smoothing) node.smoothing = smoothing
    return
  }
  const source = first.source
  const smoothings = effectiveSmoothings(source)
  let changed = false
  for (const corner of corners) {
    if (corner.kind !== 'contour' || corner.source.network !== source.network) throw localizedRuntimeError('所选顶点不属于同一圆角对象')
    if (smoothings[corner.index] === smoothing) continue
    smoothings[corner.index] = smoothing
    changed = true
  }
  const uniform = smoothings.every(v => v === smoothings[0])
  if (!changed && !(uniform && source.smoothings !== undefined)) return
  const geometry = uniform
    ? roundedGeometry({ ...source, smoothing: smoothings[0] }, source.radii)
    : roundedGeometry(source, source.radii, smoothings)
  clearPrimitiveVectorProperties(node)
  delete node.network
  node.vectorGeometry = geometry
}

export function toggleEditablePointMaxCorners(node: DesignNode, corners: readonly PointCorner[]): void {
  const first = corners[0]
  if (!first) return
  const allMax = corners.every(corner => corner.radius === MAX_SKETCH_RADIUS)
  if (first.kind === 'rectangle') {
    if (corners.some(corner => corner.kind !== 'rectangle')) throw localizedRuntimeError('所选顶点不属于同一圆角对象')
    delete node.autoCorners
    const unbind: string[] = ['cornerRadius']
    for (const corner of corners) {
      if (corner.kind === 'rectangle') {
        node.radii[corner.index] = allMax ? 0 : MAX_SKETCH_RADIUS
        unbind.push(`radii.${corner.index}`)
      }
    }
    unbindNodeBindings(node, unbind)
    return
  }
  setEditablePointCorners(node, corners, allMax ? 0 : MAX_SKETCH_RADIUS)
}

/** Point editing exposes the retained sharp anchors, in rendered local units. */
export function cornerAnchorNetwork(source: VectorCornerSource): Network {
  const [sx, sy] = source.scale
  const { vertices, edges, fillRule, curveModes, filledFaces } = source.network
  // This also runs inside an editor draft. Copy the authored fields without
  // passing the draft proxy to structuredClone, scaling cubic handles with the
  // same `[sx, sy]` factor Rust's `rebuild_corners` applies (#6498).
  return {
    vertices: vertices.map(vertex => ({ ...vertex, x: vertex.x * sx, y: vertex.y * sy })),
    edges: edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { x: edge.c1.x * sx, y: edge.c1.y * sy } } : {}),
      ...(edge.c2 ? { c2: { x: edge.c2.x * sx, y: edge.c2.y * sy } } : {}),
    })),
    fillRule,
    ...(curveModes ? { curveModes: { ...curveModes } } : {}),
    ...(filledFaces ? { filledFaces: filledFaces.map(face => [...face]) } : {}),
  }
}

/** A closed authored contour with cubic handles can still retain straight
 * point corner radii as long as its topology remains one closed loop. */
function isClosedMixedContour(network: Network): boolean {
  const count = network.vertices.length
  if (count < 3 || count > 10000 || network.edges.length !== count) return false
  const ids = new Set(network.vertices.map(vertex => vertex.id))
  if (ids.size !== count || new Set(network.vertices.map(({ x, y }) => `${x},${y}`)).size !== count ||
      network.vertices.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) ||
      network.edges.some(edge =>
        edge.from === edge.to || !ids.has(edge.from) || !ids.has(edge.to) ||
        (edge.c1 != null && (!Number.isFinite(edge.c1.x) || !Number.isFinite(edge.c1.y) || Math.abs(edge.c1.x) > 1e7 || Math.abs(edge.c1.y) > 1e7)) ||
        (edge.c2 != null && (!Number.isFinite(edge.c2.x) || !Number.isFinite(edge.c2.y) || Math.abs(edge.c2.x) > 1e7 || Math.abs(edge.c2.y) > 1e7)))) return false
  const walks = strokeWalks(network)
  if (walks.length !== 1 || !walks[0].closed || walks[0].edges.length !== count) return false
  if (!network.filledFaces) return true
  const [face] = network.filledFaces
  const edgeIds = new Set(network.edges.map(edge => edge.id))
  return network.filledFaces.length === 1 && face.length === count &&
    new Set(face).size === count && face.every(id => edgeIds.has(id))
}

/** Orient a single closed contour into sequential walk order so Rust's
 * `mixed_corner_geometry` can rebuild filleted straight corners beside curves. */
function orderedClosedContour(network: Network): Network {
  const count = network.vertices.length
  if (network.edges.every((edge, index) =>
      edge.from === network.vertices[index].id &&
      edge.to === network.vertices[(index + 1) % count].id)) {
    return network
  }
  const walks = strokeWalks(network)
  if (walks.length !== 1 || !walks[0].closed || walks[0].edges.length !== count) return network
  const byId = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const first = walks[0].edges[0]
  const startId = first.reverse ? first.edge.to : first.edge.from
  const start = byId.get(startId)
  if (!start) return network
  const vertices: Vertex[] = [{ ...start }]
  const edges: Edge[] = []
  for (const { edge, reverse } of walks[0].edges) {
    const oriented: Edge = reverse
      ? {
          id: edge.id,
          from: edge.to,
          to: edge.from,
          ...(edge.c2 != null ? { c1: { ...edge.c2 } } : {}),
          ...(edge.c1 != null ? { c2: { ...edge.c1 } } : {}),
        }
      : {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          ...(edge.c1 != null ? { c1: { ...edge.c1 } } : {}),
          ...(edge.c2 != null ? { c2: { ...edge.c2 } } : {}),
        }
    edges.push(oriented)
    const next = byId.get(oriented.to)
    if (!next) return network
    if (edges.length < count) vertices.push({ ...next })
  }
  if (vertices.length !== count || edges.length !== count) return network
  return {
    ...network,
    vertices,
    edges,
    ...(network.filledFaces ? { filledFaces: [edges.map(edge => edge.id)] } : {}),
  }
}

/** Keep the corner parameters when an anchor edit keeps the authored contour. */
export function pointNetworkPatch(node: DesignNode, network: Network): Partial<DesignNode> {
  const common = primitiveVectorCleanupPatch(node)
  const prior = node.vectorGeometry?.cornerSource
  const hasCurves = network.edges.some(edge => edge.c1 != null || edge.c2 != null)
  const preservesContour = !!prior && (
    hasCurves
      ? isClosedMixedContour(network)
      : isClosedStraightContour(network) || isClosedMixedContour(network)
  )
  if (!prior || !preservesContour) return { ...common, network, vectorGeometry: undefined }

  const [sx, sy] = prior.scale
  const authored = new Map(prior.network.vertices.map((vertex, index) => [vertex.id, {
    vertex, radius: prior.radii[index], smoothing: prior.smoothings?.[index] ?? prior.smoothing,
  }]))
  const authoredEdges = new Map(prior.network.edges.map(edge => [edge.id, edge]))
  const unscalePoint = (point: { x: number; y: number }, old?: { x: number; y: number }) => ({
    x: old && old.x * sx === point.x ? old.x : point.x / sx,
    y: old && old.y * sy === point.y ? old.y : point.y / sy,
  })
  const unscaledNetwork: Network = {
    ...network,
    vertices: network.vertices.map(point => {
      const old = authored.get(point.id)?.vertex
      const unscaled = unscalePoint(point, old)
      return { ...point, x: unscaled.x, y: unscaled.y }
    }),
    edges: network.edges.map(edge => {
      const old = authoredEdges.get(edge.id)
      return {
        ...edge,
        ...(edge.c1 != null ? { c1: unscalePoint(edge.c1, old?.c1) } : {}),
        ...(edge.c2 != null ? { c2: unscalePoint(edge.c2, old?.c2) } : {}),
      }
    }),
  }
  const canonical = hasCurves ? orderedClosedContour(unscaledNetwork) : unscaledNetwork
  const source: VectorCornerSource = {
    ...prior,
    network: canonical,
    radii: canonical.vertices.map(point => authored.get(point.id)?.radius ?? 0),
  }
  const vectorGeometry = prior.smoothings === undefined
    ? roundedGeometry(source, source.radii)
    : roundedGeometry(source, source.radii, canonical.vertices.map(point => authored.get(point.id)?.smoothing ?? prior.smoothing))
  return { ...common, network: undefined, vectorGeometry }
}

/** Derive the walk-ordered authored contour of one closed vectorGeometry so a
 * baked node keeps an editable point network. Returns undefined when the
 * geometry is not a single closed straight or cubic contour (#5833). */
function bakedContourNetwork(geometry: VectorGeometry): Network | undefined {
  let derived: Network
  try { derived = JSON.parse(vector_geometry_network_json(JSON.stringify(geometry))) as Network }
  catch { return undefined }
  if (isClosedStraightContour(derived)) return derived
  const walks = strokeWalks(derived)
  if (walks.length !== 1 || !walks[0].closed || walks[0].edges.length !== derived.vertices.length) return undefined
  const byId = new Map(derived.vertices.map(vertex => [vertex.id, vertex]))
  const first = walks[0].edges[0]
  const at = first.reverse ? first.edge.to : first.edge.from
  if (!byId.has(at)) return undefined
  const vertices: Vertex[] = [{ ...byId.get(at)! }]
  const edges: Edge[] = []
  for (const { edge, reverse } of walks[0].edges) {
    const oriented: Edge = reverse
      ? { ...edge, from: edge.to, to: edge.from, ...(edge.c2 ? { c1: { ...edge.c2 } } : {}), ...(edge.c1 ? { c2: { ...edge.c1 } } : {}) }
      : { ...edge, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) }
    edges.push(oriented)
    if (!byId.has(oriented.to)) return undefined
    if (edges.length < walks[0].edges.length) vertices.push({ ...byId.get(oriented.to)! })
  }
  const ordered: Network = {
    vertices, edges, fillRule: derived.fillRule,
    ...(derived.curveModes ? { curveModes: { ...derived.curveModes } } : {}),
  }
  return isClosedStraightContour(ordered) || isClosedMixedContour(ordered) ? ordered : undefined
}

/** Attach that contour as the editable corner source of a freshly baked
 * offset geometry. Rendering is untouched; when no clean contour exists the
 * geometry passes through unchanged, matching the previous bake exactly. */
export function withEditableCornerSource(geometry: VectorGeometry): VectorGeometry {
  if (geometry.cornerSource) return geometry
  const network = bakedContourNetwork(geometry)
  if (!network) return geometry
  return { ...geometry, cornerSource: { network, radii: network.vertices.map(() => 0), smoothing: 0, scale: [1, 1] } }
}
