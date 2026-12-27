import { apply, cloneNetwork, cubicAt, distance } from './geometry'
import { interfacePreference } from './interface-preference'
import { uid, type CurveMode, type Edge, type Matrix, type Network, type Point } from './model'
import { sketchLayerPreference } from './sketch-layer-preference'
import { splitEdge } from './vector'

/** On-canvas vector chrome uses the same selection blue as the rest of the
 * canvas outlines. Toolbar pills keep the workspace accent. */
export const PEN_BLUE = '#0d99ff'
export const PEN_HIT_PX = 8

export type PenSnapshot = {
  network: Network
  last: string | null
  first: string | null
  outgoing: Point | undefined
  closed: boolean
}

export type PenDraft = {
  network: Network
  last: string | null
  first: string | null
  outgoing?: Point
  /** True after the path is closed onto its first point with at least a triangle. */
  closed?: boolean
  /** Per-point draft snapshots for drawing-time ⌘Z. They never include the
   * authored node before the first pen gesture, so undo cannot eat existing
   * geometry. */
  undo?: PenSnapshot[]
  redo?: PenSnapshot[]
}

export function penSnapshot(draft: PenDraft): PenSnapshot {
  return {
    network: cloneNetwork(draft.network),
    last: draft.last,
    first: draft.first,
    outgoing: draft.outgoing ? { ...draft.outgoing } : undefined,
    closed: !!draft.closed,
  }
}

/** Record the state before a point/handle/delete gesture without adding an
 * entry for every pointer move inside it. */
export function recordPenStep<T extends PenDraft>(before: PenDraft, after: T): T {
  return { ...after, undo: [...(before.undo ?? []), penSnapshot(before)], redo: [] }
}

export function undoPenDraft<T extends PenDraft>(pen: T): T | null {
  const undo = pen.undo ?? []
  const previous = undo.at(-1)
  if (!previous) return null
  return {
    ...pen,
    network: cloneNetwork(previous.network),
    last: previous.last,
    first: previous.first,
    outgoing: previous.outgoing ? { ...previous.outgoing } : undefined,
    closed: previous.closed,
    undo: undo.slice(0, -1),
    redo: [...(pen.redo ?? []), penSnapshot(pen)],
  }
}

export function redoPenDraft<T extends PenDraft>(pen: T): T | null {
  const redo = pen.redo ?? []
  const next = redo.at(-1)
  if (!next) return null
  return {
    ...pen,
    network: cloneNetwork(next.network),
    last: next.last,
    first: next.first,
    outgoing: next.outgoing ? { ...next.outgoing } : undefined,
    closed: next.closed,
    undo: [...(pen.undo ?? []), penSnapshot(pen)],
    redo: redo.slice(0, -1),
  }
}

/** Move one anchor together with both incident handles. Holding Space during
 * a handle drag repositions the point instead of changing its curve. */
export function translatePenAnchor<T extends PenDraft>(draft: T, vertexId: string, delta: Point): T {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y) ||
      (delta.x === 0 && delta.y === 0)) return draft
  const next = structuredClone(draft)
  const vertex = next.network.vertices.find(item => item.id === vertexId)
  if (!vertex) return draft
  vertex.x += delta.x
  vertex.y += delta.y
  for (const edge of next.network.edges) {
    if (edge.from === vertexId && edge.c1) { edge.c1.x += delta.x; edge.c1.y += delta.y }
    if (edge.to === vertexId && edge.c2) { edge.c2.x += delta.x; edge.c2.y += delta.y }
  }
  if (next.outgoing) { next.outgoing.x += delta.x; next.outgoing.y += delta.y }
  return next
}

export function constrainToAngles(origin: Point, point: Point, step = Math.PI / 4): Point {
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y) ||
      !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return Number.isFinite(origin.x) && Number.isFinite(origin.y) ? { x: origin.x, y: origin.y } : { x: 0, y: 0 }
  }
  if (!Number.isFinite(step) || !(step > 0)) return { x: point.x, y: point.y }
  const dx = point.x - origin.x, dy = point.y - origin.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-9 || !Number.isFinite(len)) return { x: point.x, y: point.y }
  const angle = Math.round(Math.atan2(dy, dx) / step) * step
  return { x: origin.x + Math.cos(angle) * len, y: origin.y + Math.sin(angle) * len }
}

/** Shift-dragging a handle keeps its authored tangent angle and changes only its length. */
export function constrainToDirection(origin: Point, point: Point, direction: Point): Point {
  const len = Math.hypot(point.x - origin.x, point.y - origin.y)
  const span = Math.hypot(direction.x, direction.y)
  if (len < 1e-9 || span < 1e-9) return { x: point.x, y: point.y }
  const angle = Math.atan2(direction.y, direction.x)
  return { x: origin.x + Math.cos(angle) * len, y: origin.y + Math.sin(angle) * len }
}

export function mirrorAcross(anchor: Point, handle: Point): Point {
  return { x: 2 * anchor.x - handle.x, y: 2 * anchor.y - handle.y }
}

export function penCurvePath(from: Point, outgoing: Point | undefined, to: Point): string {
  if (!outgoing) return `M${from.x} ${from.y} L${to.x} ${to.y}`
  return `M${from.x} ${from.y} C${outgoing.x} ${outgoing.y} ${to.x} ${to.y} ${to.x} ${to.y}`
}

type MirrorMode = 'none' | 'angle' | 'full'

function classifyMirror(anchor: Point, active: Point, opposite: Point): MirrorMode {
  const a = { x: active.x - anchor.x, y: active.y - anchor.y }
  const b = { x: opposite.x - anchor.x, y: opposite.y - anchor.y }
  const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y)
  if (la < 1e-6 || lb < 1e-6) return 'none'
  const cross = a.x * b.y - a.y * b.x
  const dot = a.x * b.x + a.y * b.y
  if (Math.abs(cross) > 1e-3 * la * lb || dot >= 0) return 'none'
  const ratio = la / lb
  return ratio > 0.98 && ratio < 1.02 ? 'full' : 'angle'
}

type IncidentHandle = { edge: Edge; control: 'c1' | 'c2'; neighbor: string }

export function explicitCurveMode(network: Network, vertex: string): CurveMode | undefined {
  return network.curveModes && Object.hasOwn(network.curveModes, vertex) ? network.curveModes[vertex] : undefined
}

/** Mutates a detached editing graph. Coordinates remain the render authority
 * while the explicit mode controls what the next handle drag does. */
export function changeCurveModes(network: Network, ids: readonly string[], requested?: CurveMode): boolean {
  const vertices = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const incidents = new Map(ids.filter(id => vertices.has(id)).map(id => [id, [] as IncidentHandle[]]))
  for (const edge of network.edges) {
    incidents.get(edge.from)?.push({ edge, control: 'c1', neighbor: edge.to })
    incidents.get(edge.to)?.push({ edge, control: 'c2', neighbor: edge.from })
  }
  const modes = new Map(Object.entries(network.curveModes ?? {}))
  let changed = false
  for (const [id, handles] of incidents) {
    const anchor = vertices.get(id)!
    const existing = modes.get(id)
    const straight = existing === 'straight' || (!existing && handles.every(({ edge, control }) => !edge[control]))
    const mode = requested ?? (straight ? 'mirrored' : 'straight')
    if (existing === mode || (handles.length > 2 && (mode === 'mirrored' || mode === 'asymmetric'))) continue
    if (mode === 'straight') {
      for (const { edge, control } of handles) delete edge[control]
    } else if (mode === 'independent' || handles.length < 2) {
      for (const { edge, control, neighbor } of handles) {
        const point = vertices.get(neighbor)
        if (!edge[control] && point) edge[control] = {
          x: anchor.x + (point.x - anchor.x) / 3,
          y: anchor.y + (point.y - anchor.y) / 3,
        }
      }
    } else {
      const [a, b] = handles
      const aNeighbor = vertices.get(a.neighbor)
      const bNeighbor = vertices.get(b.neighbor)
      if (!aNeighbor || !bNeighbor) continue
      const aControl = a.edge[a.control], bControl = b.edge[b.control]
      const aLength = aControl ? distance(anchor, aControl) : 0
      const bLength = bControl ? distance(anchor, bControl) : 0
      let direction = aLength > 1e-10 && aControl ? { x: aControl.x - anchor.x, y: aControl.y - anchor.y }
        : bLength > 1e-10 && bControl ? { x: anchor.x - bControl.x, y: anchor.y - bControl.y }
          : { x: aNeighbor.x - bNeighbor.x, y: aNeighbor.y - bNeighbor.y }
      let length = Math.hypot(direction.x, direction.y)
      if (length <= 1e-10) {
        // Two-vertex straight loop (coincident neighbors): synthesize handles
        // along the chord normal so symmetric edges bow outward cleanly instead
        // of recording a phantom mirrored/asymmetric mode with zero handles.
        const chordX = aNeighbor.x - anchor.x
        const chordY = aNeighbor.y - anchor.y
        const chordLen = Math.hypot(chordX, chordY)
        if (chordLen > 1e-10) {
          const sign = a.control === 'c1' ? 1 : -1
          direction = { x: -sign * chordY, y: sign * chordX }
          length = chordLen
        }
      }
      if (length <= 1e-10) continue
      const shared = aLength || bLength || Math.min(distance(anchor, aNeighbor), distance(anchor, bNeighbor)) / 3
      const move = (amount: number) => ({ x: anchor.x + direction.x * amount / length, y: anchor.y + direction.y * amount / length })
      a.edge[a.control] = move(mode === 'mirrored' ? shared : aLength || distance(anchor, aNeighbor) / 3)
      b.edge[b.control] = move(-(mode === 'mirrored' ? shared : bLength || distance(anchor, bNeighbor) / 3))
    }
    modes.set(id, mode)
    changed = true
  }
  if (changed) network.curveModes = Object.fromEntries(modes)
  return changed
}

export function pruneCurveModes(network: Network) {
  if (!network.curveModes) return
  const vertices = new Set(network.vertices.map(vertex => vertex.id))
  const modes = Object.entries(network.curveModes).filter(([id]) => vertices.has(id))
  if (modes.length) network.curveModes = Object.fromEntries(modes)
  else delete network.curveModes
}

function pruneFilledFaces(network: Network) {
  if (!network.filledFaces) return
  const edgeIds = new Set(network.edges.map(edge => edge.id))
  const valid = network.filledFaces.filter(face => face.length > 0 && face.every(id => edgeIds.has(id)))
  if (valid.length) network.filledFaces = valid
  else delete network.filledFaces
}

function explicitOppositeControl(network: Network, anchorId: string, edgeId: string, control: 'c1' | 'c2') {
  let opposite: { edgeId: string; control: 'c1' | 'c2'; point: Point } | undefined
  let incident = 0
  for (const edge of network.edges) {
    for (const side of ['c1', 'c2'] as const) {
      if ((side === 'c1' ? edge.from : edge.to) !== anchorId) continue
      // A branch hub has no unique sister handle; never pick one branch.
      if (++incident > 2) return
      const point = edge[side]
      if (point && (edge.id !== edgeId || side !== control)) opposite = { edgeId: edge.id, control: side, point }
    }
  }
  return opposite
}

/** Drag one cubic handle. Alt leaves the sister handle in place. Otherwise a
 * mirrored pair keeps mirror-angle-and-length, and a colinear pair keeps
 * mirror-angle. Shift is applied by the caller in world space. */
export function dragBezierHandle(original: Network, edgeId: string, control: 'c1' | 'c2', point: Point, alt: boolean): Network {
  const next = cloneNetwork(original)
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return next
  const edge = next.edges.find(item => item.id === edgeId)
  const source = original.edges.find(item => item.id === edgeId)
  if (!edge || !source) return next
  const anchorId = control === 'c1' ? edge.from : edge.to
  const anchor = next.vertices.find(vertex => vertex.id === anchorId)
  const sourceAnchor = original.vertices.find(vertex => vertex.id === anchorId)
  const sourceHandle = source[control]
  if (!anchor || !sourceAnchor) return next
  edge[control] = { x: point.x, y: point.y }
  const intent = explicitCurveMode(original, anchorId)
  const opposite = explicitOppositeControl(original, anchorId, edgeId, control)
  if (alt && (intent === 'mirrored' || intent === 'asymmetric' || (intent === undefined && !!opposite)))
    next.curveModes = { ...next.curveModes, [anchorId]: 'independent' }
  if (alt || !sourceHandle || intent === 'straight' || intent === 'independent') return next
  if (!opposite) return next
  const mode = intent === 'mirrored' ? 'full' : intent === 'asymmetric' ? 'angle' : classifyMirror(sourceAnchor, sourceHandle, opposite.point)
  if (mode === 'none') return next
  const mirrored = mirrorAcross(anchor, point)
  const target = next.edges.find(item => item.id === opposite.edgeId)
  if (!target) return next
  if (mode === 'full') {
    target[opposite.control] = mirrored
    return next
  }
  const length = Math.hypot(opposite.point.x - sourceAnchor.x, opposite.point.y - sourceAnchor.y)
  const dir = { x: mirrored.x - anchor.x, y: mirrored.y - anchor.y }
  const span = Math.hypot(dir.x, dir.y)
  // Dragging onto the anchor carries no angle. Keep the sister handle's
  // authored length and direction instead of collapsing it to the anchor.
  if (span <= 1e-9) return next
  const scale = length / span
  target[opposite.control] = { x: anchor.x + dir.x * scale, y: anchor.y + dir.y * scale }
  return next
}

function nearestVertex(network: Network, point: Point, limit: number, matrix?: Matrix) {
  const target = matrix ? apply(matrix, point) : point
  let best: Network['vertices'][number] | undefined
  let bestDistance = limit
  for (const vertex of network.vertices) {
    const delta = distance(matrix ? apply(matrix, vertex) : vertex, target)
    if (delta <= bestDistance) { best = vertex; bestDistance = delta }
  }
  return best
}

export function penSegmentHit(network: Network, point: Point, limit: number, matrix?: Matrix): { edgeId: string; t: number } | null {
  const target = matrix ? apply(matrix, point) : point
  const distToTarget = (candidate: Point) => distance(matrix ? apply(matrix, candidate) : candidate, target)
  let best: { edgeId: string; t: number; distance: number } | null = null
  for (const edge of network.edges) {
    const a = network.vertices.find(vertex => vertex.id === edge.from)
    const d = network.vertices.find(vertex => vertex.id === edge.to)
    if (!a || !d) continue
    const b = edge.c1 || a, c = edge.c2 || d
    const steps = 24
    let t = 0, found = Infinity
    for (let i = 0; i <= steps; i++) {
      const at = i / steps
      const delta = distToTarget(cubicAt(a, b, c, d, at))
      if (delta < found) { found = delta; t = at }
    }
    let lo = Math.max(0, t - 1 / steps), hi = Math.min(1, t + 1 / steps)
    for (let i = 0; i < 16; i++) {
      const left = lo + (hi - lo) / 3, right = hi - (hi - lo) / 3
      if (distToTarget(cubicAt(a, b, c, d, left)) < distToTarget(cubicAt(a, b, c, d, right))) hi = right
      else lo = left
    }
    t = (lo + hi) / 2
    const delta = distToTarget(cubicAt(a, b, c, d, t))
    if (delta <= limit && (!best || delta < best.distance)) best = { edgeId: edge.id, t, distance: delta }
  }
  return best ? { edgeId: best.edgeId, t: best.t } : null
}

export function penHitsNetwork(network: Network, point: Point, limit: number, matrix?: Matrix) {
  return !!nearestVertex(network, point, limit, matrix) || !!penSegmentHit(network, point, limit * 0.75, matrix)
}

function handleAt(edge: Edge, id: string) {
  if (edge.from === id) return edge.c1
  if (edge.to === id) return edge.c2
  return undefined
}

/** Option-click removes a point. Two neighbors are joined; other degrees drop
 * the incident edges. The point itself is removed either way. */
export function deleteAndHealVertex(network: Network, vertexId: string): Network {
  // Copy the graph field by field so a plain object draft from an editor
  // transaction (an Immer Proxy) works just like an authored network.
  const next: Network = {
    vertices: network.vertices.map(vertex => ({ ...vertex })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: { ...edge.c1 } } : {}),
      ...(edge.c2 ? { c2: { ...edge.c2 } } : {}),
    })),
    fillRule: network.fillRule,
    ...(network.curveModes ? { curveModes: { ...network.curveModes } } : {}),
    ...(network.filledFaces ? { filledFaces: network.filledFaces.map(face => [...face]) } : {}),
  }
  const incident = next.edges.filter(edge => edge.from === vertexId || edge.to === vertexId)
  const replaced = new Map<string, string | null>()
  if (incident.length === 2) {
    const [first, second] = incident
    const a = first.from === vertexId ? first.to : first.from
    const c = second.from === vertexId ? second.to : second.from
    next.edges = next.edges.filter(edge => edge !== first && edge !== second)
    if (a !== c && a !== vertexId && c !== vertexId) {
      const c1 = handleAt(first, a) || handleAt(second, a)
      const c2 = handleAt(first, c) || handleAt(second, c)
      const samePoint = (p?: Point, q?: Point) =>
        (!p && !q) || (!!p && !!q && Math.abs(p.x - q.x) <= 1e-6 && Math.abs(p.y - q.y) <= 1e-6)
      const coincidentExisting = next.edges.some(edge => {
        if (edge.from === a && edge.to === c) {
          return samePoint(edge.c1, c1) && samePoint(edge.c2, c2)
        }
        if (edge.from === c && edge.to === a) {
          return samePoint(edge.c1, c2) && samePoint(edge.c2, c1)
        }
        return false
      })
      if (coincidentExisting) {
        replaced.set(first.id, null)
        replaced.set(second.id, null)
      } else {
        const id = uid()
        next.edges.push({ id, from: a, to: c, ...(c1 ? { c1: { ...c1 } } : {}), ...(c2 ? { c2: { ...c2 } } : {}) })
        replaced.set(first.id, id)
        replaced.set(second.id, id)
      }
    } else {
      replaced.set(first.id, null)
      replaced.set(second.id, null)
    }
  } else {
    next.edges = next.edges.filter(edge => edge.from !== vertexId && edge.to !== vertexId)
    for (const edge of incident) replaced.set(edge.id, null)
  }
  next.vertices = next.vertices.filter(vertex => vertex.id !== vertexId)
  pruneCurveModes(next)
  if (next.filledFaces) {
    const faces: string[][] = []
    for (const face of next.filledFaces) {
      const mapped: string[] = []
      let valid = true
      for (const id of face) {
        const replacement = replaced.has(id) ? replaced.get(id) : id
        if (replacement === null) { valid = false; break }
        if (replacement && !mapped.includes(replacement)) mapped.push(replacement)
      }
      if (valid && mapped.length) faces.push(mapped)
    }
    next.filledFaces = faces
  }
  return next
}

function connect(draft: PenDraft, network: Network, vertexId: string) {
  if (draft.closed) return true
  let closed = false
  if (draft.last && draft.last !== vertexId &&
      !network.edges.some(edge => (edge.from === draft.last && edge.to === vertexId) ||
        // Never stack a reverse duplicate on top of an existing edge: clicking a
        // mid-path anchor branches from it instead of creating v→u + u→v. The
        // closing edge back to the first anchor is the one legal reverse edge.
        (edge.from === vertexId && edge.to === draft.last && vertexId !== draft.first))) {
    network.edges.push({
      id: uid(), from: draft.last, to: vertexId,
      ...(draft.outgoing ? { c1: { x: draft.outgoing.x, y: draft.outgoing.y } } : {}),
    })
    if (vertexId === draft.first && draft.last !== draft.first && network.vertices.length >= 2) closed = true
  }
  return closed
}

function isClosedLoop(network: Network): boolean {
  if (network.vertices.length < 2 || network.edges.length < 2) return false
  const degrees = new Map<string, number>()
  for (const vertex of network.vertices) degrees.set(vertex.id, 0)
  for (const edge of network.edges) {
    if (edge.from === edge.to) return false
    degrees.set(edge.from, (degrees.get(edge.from) ?? 0) + 1)
    degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1)
  }
  return [...degrees.values()].every(degree => degree >= 2)
}

/** Place, continue, insert, or Option-delete. Shift is already applied to `point`. */
export function penPointerDown(draft: PenDraft, point: Point, alt: boolean, hit: number, matrix?: Matrix): { draft: PenDraft; dragVertex: string | null; healed: boolean } {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(hit) || hit < 0) {
    return { healed: false, dragVertex: null, draft }
  }
  const network = cloneNetwork(draft.network)
  const near = nearestVertex(network, point, hit, matrix)
  if (alt && near) {
    const healed = deleteAndHealVertex(network, near.id)
    const still = (id: string | null) => !!id && healed.vertices.some(vertex => vertex.id === id)
    const stillClosed = !!draft.closed && isClosedLoop(healed)
    return {
      healed: true,
      dragVertex: null,
      draft: {
        network: healed,
        last: stillClosed ? null : (still(draft.last) && draft.last !== near.id ? draft.last : null),
        first: still(draft.first) && draft.first !== near.id ? draft.first : healed.vertices[0]?.id || null,
        closed: stillClosed,
        outgoing: undefined,
      },
    }
  }
  if (draft.closed) {
    if (near || alt) return { healed: false, dragVertex: null, draft }
    const segment = penSegmentHit(network, point, hit * 0.75, matrix)
    if (segment && segment.t > 0.05 && segment.t < 0.95) {
      const vertexId = splitEdge(network, segment.edgeId, segment.t)
      return {
        healed: false,
        dragVertex: vertexId,
        draft: { network, last: draft.last, first: draft.first || vertexId, closed: true, outgoing: undefined },
      }
    }
    return { healed: false, dragVertex: null, draft }
  }
  if (near) {
    if (near.id === draft.last && draft.outgoing) {
      // Figma/Sketch retract the outgoing handle when the last anchor is
      // clicked again: the path becomes a straight corner instead of keeping a
      // stale bezier handle for the next segment. Only the outgoing side is
      // cleared; the already drawn incoming segment keeps its c2 curve.
      const outgoingEdges = network.edges.filter(edge => edge.from === near.id)
      if (outgoingEdges.length === 1) delete outgoingEdges[0].c1
      return {
        healed: false,
        dragVertex: near.id,
        draft: { network, last: near.id, first: draft.first || near.id, closed: draft.closed, outgoing: undefined },
      }
    }
    const sketchMode = interfacePreference.getSnapshot().uiMode === 'sketch'
    const closeOnEndpoints = sketchLayerPreference.getSnapshot().closePathOnEndpoints
    if (sketchMode && closeOnEndpoints && near.id === draft.last && !draft.closed && draft.first &&
        draft.first !== draft.last && network.vertices.length >= 2) {
      const closed = connect(draft, network, draft.first)
      if (closed) {
        return {
          healed: false,
          dragVertex: null,
          draft: { network, last: draft.first, first: draft.first, closed: true, outgoing: undefined },
        }
      }
    }
    if (sketchMode && !closeOnEndpoints && (near.id === draft.first || near.id === draft.last)) {
      return { healed: false, dragVertex: near.id === draft.last ? draft.last : null, draft: { ...draft, network } }
    }
    const closed = connect(draft, network, near.id)
    return {
      healed: false,
      dragVertex: near.id,
      draft: { network, last: near.id, first: draft.first || near.id, closed, outgoing: undefined },
    }
  }
  const segment = penSegmentHit(network, point, hit * 0.75, matrix)
  if (segment && segment.t > 0.05 && segment.t < 0.95) {
    const vertexId = splitEdge(network, segment.edgeId, segment.t)
    // Inserting an anchor on an existing segment must neither shoot a cross
    // edge nor hijack an active open-path endpoint (`draft.last`). Only when
    // no endpoint is active does the inserted anchor become `last`.
    const keepLast = !!draft.last && network.vertices.some(vertex => vertex.id === draft.last)
    return {
      healed: false,
      dragVertex: vertexId,
      draft: {
        network,
        last: keepLast ? draft.last : vertexId,
        first: draft.first || vertexId,
        closed: draft.closed,
        outgoing: keepLast ? draft.outgoing : undefined,
      },
    }
  }
  const vertex = { id: uid(), x: point.x, y: point.y }
  network.vertices.push(vertex)
  const closed = connect(draft, network, vertex.id)
  return {
    healed: false,
    dragVertex: vertex.id,
    draft: { network, last: vertex.id, first: draft.first || vertex.id, closed, outgoing: undefined },
  }
}

/** A drag past the threshold sets the forward handle. Alt only breaks the
 * outgoing/incoming mirror; the authored incoming curve is retained. */
export function penHandleMove<T extends PenDraft>(draft: T, vertexId: string, start: Point, point: Point, alt: boolean, shift: boolean, threshold: number): T {
  if (!Number.isFinite(start.x) || !Number.isFinite(start.y) ||
      !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      !Number.isFinite(threshold)) return draft
  const dist = distance(point, start)
  if (!Number.isFinite(dist) || dist <= threshold) return draft
  const next = structuredClone(draft)
  const vertex = next.network.vertices.find(item => item.id === vertexId)
  if (!vertex) return draft
  const handle = { x: vertex.x + point.x - start.x, y: vertex.y + point.y - start.y }
  const placed = shift ? constrainToAngles(vertex, handle) : handle
  if (!next.closed && vertexId === next.last) next.outgoing = placed
  const incident = next.network.edges.filter(edge => edge.from === vertexId || edge.to === vertexId)
  // On a 3+ branch hub no single sister edge owns the mirrored handle.
  if (incident.length <= 2) {
    const outgoingEdges = incident.filter(edge => edge.from === vertexId)
    const incomingEdges = incident.filter(edge => edge.to === vertexId)
    const closingWithAlt = alt && !!next.closed && vertexId === next.first && incomingEdges.length === 1
    if (closingWithAlt) {
      // Alt-dragging while closing onto the start anchor bends only the new
      // closing incoming segment without overwriting the initial segment's c1 (#4968).
      incomingEdges[0].c2 = mirrorAcross(vertex, placed)
      next.network.curveModes = { ...next.network.curveModes, [vertexId]: 'independent' }
    } else {
      if (outgoingEdges.length === 1) outgoingEdges[0].c1 = { ...placed }
      if (incomingEdges.length === 1 && !alt) incomingEdges[0].c2 = mirrorAcross(vertex, placed)
      // Record the authored handle relationship so both inspectors report the
      // smooth point as mirrored rather than inferring `independent`.
      if (incomingEdges.length === 1)
        next.network.curveModes = { ...next.network.curveModes, [vertexId]: alt ? 'independent' : 'mirrored' }
    }
  }
  return next
}

/** Figma toggles an anchor between a sharp corner and mirrored smooth handles.
 * A corner gets one mirrored pair; a handled anchor drops both handles. */
export function toggleAnchorSmoothing(network: Network, vertexId: string): boolean {
  const incident = network.edges.filter(edge => edge.from === vertexId || edge.to === vertexId)
  const authored = incident.some(edge => (edge.from === vertexId && edge.c1) || (edge.to === vertexId && edge.c2))
  return changeCurveModes(network, [vertexId], authored ? 'straight' : 'mirrored')
}

export function popPenPoint<T extends PenDraft>(pen: T): T {
  const network = cloneNetwork(pen.network)
  let index = -1
  if (pen.last) for (let i = network.edges.length - 1; i >= 0; i--) if (network.edges[i].to === pen.last) { index = i; break }
  if (index >= 0) {
    const edge = network.edges[index]
    network.edges.splice(index, 1)
    const used = (id: string) => network.edges.some(item => item.from === id || item.to === id)
    if (pen.last && !used(pen.last)) network.vertices = network.vertices.filter(vertex => vertex.id !== pen.last)
    pruneCurveModes(network)
    pruneFilledFaces(network)
    const first = pen.first && network.vertices.some(vertex => vertex.id === pen.first) ? pen.first : network.vertices[0]?.id || null
    return { ...pen, network, last: network.vertices.some(vertex => vertex.id === edge.from) ? edge.from : null, first, outgoing: undefined, closed: false }
  }
  if (network.vertices.length) {
    const id = pen.last || network.vertices.at(-1)!.id
    network.vertices = network.vertices.filter(vertex => vertex.id !== id)
    network.edges = network.edges.filter(edge => edge.from !== id && edge.to !== id)
    pruneCurveModes(network)
    pruneFilledFaces(network)
    return { ...pen, network, last: null, first: null, outgoing: undefined, closed: false }
  }
  return { ...pen, network, last: null, first: null, outgoing: undefined, closed: false }
}

export function penAffordance(draft: PenDraft, point: Point, hit: number, alt: boolean, matrix?: Matrix): 'close' | 'insert' | 'delete' | null {
  const near = nearestVertex(draft.network, point, hit, matrix)
  if (near) {
    if (alt) return 'delete'
    if (draft.closed) return null
    const sketchMode = interfacePreference.getSnapshot().uiMode === 'sketch'
    const closeOnEndpoints = sketchLayerPreference.getSnapshot().closePathOnEndpoints
    if (draft.last && (near.id !== draft.last ||
        (sketchMode && closeOnEndpoints && draft.first && draft.first !== draft.last && draft.network.vertices.length >= 2))) return 'close'
    return null
  }
  if (!alt) {
    const segment = penSegmentHit(draft.network, point, hit * 0.75, matrix)
    if (segment && segment.t > 0.05 && segment.t < 0.95) return 'insert'
  }
  return null
}

// Ghent 238420 maps 3 to Mirror angle and 4 to Independent.
export const SKETCH_CURVE_MODES = ['straight','mirrored','asymmetric','independent'] as const
export const anchorModeLabels: Record<CurveMode, readonly [string, string]> = {
  straight: ['直线', 'Straight'],
  mirrored: ['镜像角度和长度', 'Mirror angle and length'],
  independent: ['独立', 'Independent'],
  asymmetric: ['镜像角度', 'Mirror angle'],
}
