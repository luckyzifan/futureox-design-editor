import { useEffect, useState } from 'react'
import type { Editor } from './engine'
import { editableNetwork } from './editable-network'
import { apply, around, boxPoints, edgeD, inverse, multiply, rotate, worldMatrix } from './geometry'
import { uid, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from './model'
import { penSegmentHit } from './pen-geometry'
import { validRotateCopies, type SketchRotateCopiesTarget } from './sketch-rotate-copies'

export const VECTOR_EDITABLE_KINDS = new Set<DesignNode['kind']>([
  'vector',
  'rectangle',
  'line',
  'ellipse',
  'star',
  'polygon',
])

export function isVectorEditableNode(node?: DesignNode | null): node is DesignNode {
  return !!node && !node.locked && VECTOR_EDITABLE_KINDS.has(node.kind)
}

export function vertexDegree(network: Network, vertexId: string): number {
  let degree = 0
  for (const edge of network.edges) {
    if (edge.from === vertexId) degree++
    if (edge.to === vertexId) degree++
  }
  return degree
}

export type VectorNetworkStats = {
  vertexCount: number
  edgeCount: number
  hubVertexIds: string[]
  filledFaceCount: number
}

export function vectorNetworkStats(network: Network): VectorNetworkStats {
  const degrees = new Map<string, number>()
  for (const edge of network.edges) {
    degrees.set(edge.from, (degrees.get(edge.from) ?? 0) + 1)
    degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1)
  }
  const hubVertexIds: string[] = []
  for (const vertex of network.vertices) {
    if ((degrees.get(vertex.id) ?? 0) >= 3) hubVertexIds.push(vertex.id)
  }
  return {
    vertexCount: network.vertices.length,
    edgeCount: network.edges.length,
    hubVertexIds,
    filledFaceCount: network.filledFaces?.length ?? 0,
  }
}

/** Branches a new edge from an existing vertex in a Vector Network (allowing 3+
 * edges incident on a single hub vertex without disturbing existing filledFaces). */
export function branchEdgeFromVertex(
  network: Network,
  fromId: string,
  target: Point,
  options?: { vertexId?: string; edgeId?: string },
): { network: Network; vertexId: string; edgeId: string } | null {
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return null
  const from = network.vertices.find(v => v.id === fromId)
  if (!from) return null
  if (Math.hypot(target.x - from.x, target.y - from.y) <= 1e-4) return null
  const next = structuredClone(network)
  const vertexId = options?.vertexId ?? uid()
  const edgeId = options?.edgeId ?? uid()
  next.vertices.push({ id: vertexId, x: target.x, y: target.y })
  next.edges.push({ id: edgeId, from: fromId, to: vertexId })
  return { network: next, vertexId, edgeId }
}

function cubicAt(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const s = 1 - t
  return {
    x: s * s * s * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t * t * t * d.x,
    y: s * s * s * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t * t * t * d.y,
  }
}

export type ScissorsHoverHit = {
  nodeId: string
  edgeId: string
  matrix: Matrix
  d: string
  cutPointLocal: Point
  cutPointWorld: Point
  parameter: number
}

export type ScissorsSceneEntry = {
  id: string
  matrix: Matrix
}

/** Pure JS hover segment resolver for the Scissors (`cut`) tool. Uses top-down
 * visual order (checking the preferred selected node first) and stays within
 * the exact same 8 screen-pixel tolerance as Rust `vectorTool(..., 'cut')`. */
export function findScissorsHoverSegment(
  doc: DesignDocument,
  entries: readonly ScissorsSceneEntry[],
  worldPoint: Point,
  zoom: number,
  preferredId?: string | null,
): ScissorsHoverHit | null {
  if (!Number.isFinite(worldPoint.x) || !Number.isFinite(worldPoint.y) || !Number.isFinite(zoom) || zoom <= 0) {
    return null
  }
  const threshold = 8 / zoom
  const ordered: ScissorsSceneEntry[] = []
  const seen = new Set<string>()
  if (preferredId) {
    const preferred = entries.find(e => e.id === preferredId)
    if (preferred) {
      ordered.push(preferred)
      seen.add(preferred.id)
    }
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (!seen.has(entry.id)) {
      ordered.push(entry)
      seen.add(entry.id)
    }
  }
  for (const entry of ordered) {
    const node = doc.nodes[entry.id]
    if (!isVectorEditableNode(node) || !node.visible) continue
    if (!entry.matrix.every(Number.isFinite)) continue
    let network: Network
    try {
      network = editableNetwork(node)
    } catch {
      continue
    }
    const inv = inverse(entry.matrix)
    if (!inv.every(Number.isFinite)) continue
    const local = apply(inv, worldPoint)
    const scaleX = Math.hypot(entry.matrix[0], entry.matrix[1])
    const scaleY = Math.hypot(entry.matrix[2], entry.matrix[3])
    const scale = Math.max(Math.min(scaleX, scaleY), 1e-4)
    const hit = penSegmentHit(network, local, threshold / scale)
    if (!hit) continue
    const edge = network.edges.find(e => e.id === hit.edgeId)
    if (!edge) continue
    const a = network.vertices.find(v => v.id === edge.from)
    const d = network.vertices.find(v => v.id === edge.to)
    if (!a || !d) continue
    const cutPointLocal = cubicAt(a, edge.c1 || a, edge.c2 || d, d, hit.t)
    const cutPointWorld = apply(entry.matrix, cutPointLocal)
    if (Math.hypot(cutPointWorld.x - worldPoint.x, cutPointWorld.y - worldPoint.y) > threshold * 1.15) continue
    return {
      nodeId: node.id,
      edgeId: edge.id,
      matrix: entry.matrix,
      d: edgeD(network, edge, false, true),
      cutPointLocal,
      cutPointWorld,
      parameter: hit.t,
    }
  }
  return null
}

export type RotateCopyPreviewItem = {
  copyIndex: number
  angle: number
  polygons: Point[][]
  centroid: Point
}

export function computeRotateCopyPreviewOutlines(
  target: SketchRotateCopiesTarget,
  copies: number,
  center: Point,
): RotateCopyPreviewItem[] {
  if (!validRotateCopies(copies) || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return []
  const step = 360 / (copies + 1)
  const basePolygons = target.roots.flatMap(id => {
    const node = target.document.nodes[id]
    if (!node || ![node.width, node.height].every(Number.isFinite)) return []
    const mat = worldMatrix(target.document, id)
    if (!mat.every(Number.isFinite)) return []
    const corners = boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(p => apply(mat, p))
    return [corners]
  })
  if (!basePolygons.length) return []
  const items: RotateCopyPreviewItem[] = []
  for (let index = 1; index <= copies; index++) {
    const angle = step * index
    const rot = around(center, rotate(angle))
    const polygons = basePolygons.map(poly => poly.map(p => apply(rot, p)))
    let sx = 0, sy = 0, count = 0
    for (const poly of polygons) {
      for (const p of poly) {
        sx += p.x
        sy += p.y
        count++
      }
    }
    items.push({
      copyIndex: index,
      angle,
      polygons,
      centroid: count > 0 ? { x: sx / count, y: sy / count } : { ...center },
    })
  }
  return items
}

export type RotateCopiesPreviewState = {
  target: SketchRotateCopiesTarget
  copies: number
  center: Point
}

type PreviewChannel = {
  state: RotateCopiesPreviewState | null
  listeners: Set<() => void>
}

const previewChannels = new WeakMap<Editor, PreviewChannel>()

function previewChannel(editor: Editor): PreviewChannel {
  let channel = previewChannels.get(editor)
  if (!channel) {
    channel = { state: null, listeners: new Set() }
    previewChannels.set(editor, channel)
  }
  return channel
}

export function getRotateCopiesPreview(editor: Editor): RotateCopiesPreviewState | null {
  return previewChannels.get(editor)?.state ?? null
}

export function setRotateCopiesPreview(editor: Editor, next: RotateCopiesPreviewState | null) {
  const channel = previewChannel(editor)
  channel.state = next
  for (const listener of channel.listeners) listener()
}

export function updateRotateCopiesCenter(editor: Editor, center: Point) {
  const channel = previewChannels.get(editor)
  if (!channel?.state || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return
  channel.state = { ...channel.state, center: { x: center.x, y: center.y } }
  for (const listener of channel.listeners) listener()
}

export function clearRotateCopiesPreview(editor: Editor) {
  setRotateCopiesPreview(editor, null)
}

export function subscribeRotateCopiesPreview(editor: Editor, listener: () => void): () => void {
  const channel = previewChannel(editor)
  channel.listeners.add(listener)
  return () => {
    channel.listeners.delete(listener)
  }
}

export function useRotateCopiesPreview(editor: Editor): RotateCopiesPreviewState | null {
  const [preview, setPreview] = useState<RotateCopiesPreviewState | null>(() => getRotateCopiesPreview(editor))
  useEffect(() => {
    setPreview(getRotateCopiesPreview(editor))
    return subscribeRotateCopiesPreview(editor, () => setPreview(getRotateCopiesPreview(editor)))
  }, [editor])
  return preview
}
