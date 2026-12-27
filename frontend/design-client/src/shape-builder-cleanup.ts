/** Reference migration and fail-closed cleanup when Shape Builder replaces
 * source shapes with synthesized vector regions (#7402). Keeps animations,
 * prototype links, reviews, connectors, pattern sources, linked text paths,
 * component slot registrations, and Sketch node metadata valid both on raw
 * drafts and after Editor commit normalization. */
import { pruneAnimations, type Keyframe } from './animation'
import { cloneValue } from './draft'
import { apply, inverse, multiply } from './geometry'
import type { DesignDocument, DesignNode, Matrix, Network, Point } from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { normalizedOverrideInteractions, prunePrototypeReferences, type Interaction, type PrototypeAction } from './prototype'
import { allActions } from './prototype-logic'
import { copySketchNodeMetadata } from './sketch-node-bindings'
import { resolveSlotHost } from './slot-content-ancestry'
import { remapLinkedTextPathSource } from './text-path-link'

const NODE_TARGET_ACTIONS = new Set([
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'change-to',
  'scroll-to',
  'set-visibility',
  'media',
])
const ANY_KIND_TARGET_ACTIONS = new Set<PrototypeAction['kind']>([
  'scroll-to',
  'set-visibility',
  'media',
])

function invertSafe(m: Matrix): Matrix | undefined {
  const det = m[0] * m[3] - m[1] * m[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return undefined
  const inv = inverse(m)
  return inv.every(Number.isFinite) ? inv : undefined
}

function clampCoord(value: number): number {
  return Math.max(-1e7, Math.min(1e7, value))
}

function clampPoint(point: Point): Point | undefined {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined
  return { x: clampCoord(point.x), y: clampCoord(point.y) }
}

function hasSketchNodeMetadata(doc: DesignDocument, nodeId: string): boolean {
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return false
  for (const key of ['nodeMetadata', 'textSourceLayouts'] as const) {
    const table = containers[key]
    if (table && typeof table === 'object' && !Array.isArray(table) && Object.hasOwn(table, nodeId)) {
      return true
    }
  }
  return false
}

function scaledVectorNetwork(network: Network, sx: number, sy: number): Network {
  const scalePoint = (point: Point): Point | undefined => {
    const x = point.x * sx
    const y = point.y * sy
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) return undefined
    return { x, y }
  }
  const vertices: Network['vertices'] = []
  for (const vertex of network.vertices) {
    const scaled = scalePoint(vertex)
    if (!scaled) return cloneValue(network)
    vertices.push({ ...vertex, x: scaled.x, y: scaled.y })
  }
  const edges: Network['edges'] = []
  for (const edge of network.edges) {
    const c1 = edge.c1 ? scalePoint(edge.c1) : undefined
    const c2 = edge.c2 ? scalePoint(edge.c2) : undefined
    if ((edge.c1 && !c1) || (edge.c2 && !c2)) return cloneValue(network)
    edges.push({ ...edge, ...(c1 ? { c1 } : {}), ...(c2 ? { c2 } : {}) })
  }
  return { ...cloneValue(network), vertices, edges }
}

function adaptVectorKeyframe(
  kf: Keyframe,
  beforeWidth: number,
  beforeHeight: number,
  localOffset: Matrix,
  target: DesignNode,
): void {
  kf.value.kind = 'vector'
  delete kf.value.arc
  delete kf.value.cornerRadius
  delete kf.value.vectorGeometry
  delete kf.value.layoutGap
  delete (kf.value as Record<string, unknown>).innerRadius
  kf.value.radii = [0, 0, 0, 0]
  kf.value.smoothing = 0
  const safeTargetWidth = Number.isFinite(target.width) && target.width > 0
    ? Math.max(0.01, Math.min(1e7, target.width)) : 0.01
  const safeTargetHeight = Number.isFinite(target.height) && target.height > 0
    ? Math.max(0.01, Math.min(1e7, target.height)) : 0.01
  const validKfWidth = Number.isFinite(kf.value.width) && kf.value.width > 0
  const validKfHeight = Number.isFinite(kf.value.height) && kf.value.height > 0
  const sx = Number.isFinite(beforeWidth) && beforeWidth > 0 && validKfWidth ? kf.value.width / beforeWidth : 1
  const sy = Number.isFinite(beforeHeight) && beforeHeight > 0 && validKfHeight ? kf.value.height / beforeHeight : 1
  if (target.network) {
    kf.value.network = scaledVectorNetwork(target.network, sx > 0 ? sx : 1, sy > 0 ? sy : 1)
  } else {
    delete kf.value.network
  }
  const nextTransform = multiply(kf.value.transform, localOffset)
  if (
    nextTransform.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
    Math.abs(nextTransform[0] * nextTransform[3] - nextTransform[1] * nextTransform[2]) >= 1e-12
  ) {
    kf.value.transform = nextTransform
  }
  if (!validKfWidth) {
    kf.value.width = safeTargetWidth
  } else if (Number.isFinite(beforeWidth) && beforeWidth > 0 && target.width !== beforeWidth) {
    const scaledWidth = kf.value.width * (safeTargetWidth / beforeWidth)
    kf.value.width = Number.isFinite(scaledWidth) ? Math.max(0.01, Math.min(1e7, scaledWidth)) : safeTargetWidth
  }
  if (!validKfHeight) {
    kf.value.height = safeTargetHeight
  } else if (Number.isFinite(beforeHeight) && beforeHeight > 0 && target.height !== beforeHeight) {
    const scaledHeight = kf.value.height * (safeTargetHeight / beforeHeight)
    kf.value.height = Number.isFinite(scaledHeight) ? Math.max(0.01, Math.min(1e7, scaledHeight)) : safeTargetHeight
  }
}

function adaptTrackForReplacement(
  track: NonNullable<DesignDocument['animations']>[number]['tracks'][number],
  oldLocal: DesignNode,
  target: DesignNode,
): void {
  const beforeTransform = oldLocal.transform
  const beforeWidth = oldLocal.width
  const beforeHeight = oldLocal.height
  const invBefore = invertSafe(beforeTransform)
  const localOffset: Matrix = invBefore
    ? multiply(invBefore, target.transform)
    : [1, 0, 0, 1, target.transform[4] - beforeTransform[4], target.transform[5] - beforeTransform[5]]
  const parentDx = target.transform[4] - beforeTransform[4]
  const parentDy = target.transform[5] - beforeTransform[5]
  const hasShift = Math.abs(parentDx) > 1e-12 || Math.abs(parentDy) > 1e-12
  const shiftCoord = (value: number, delta: number) => {
    const next = value + delta
    return Number.isFinite(next) && Math.abs(next) <= 1e7 ? next : value
  }
  for (const kf of track.keyframes) adaptVectorKeyframe(kf, beforeWidth, beforeHeight, localOffset, target)
  for (const kf of track.authoredKeyframes ?? []) adaptVectorKeyframe(kf, beforeWidth, beforeHeight, localOffset, target)
  if (track.properties) {
    delete track.properties.radii
    if (hasShift && track.properties.position?.length) {
      for (const kf of track.properties.position) {
        kf.value = { x: shiftCoord(kf.value.x, parentDx), y: shiftCoord(kf.value.y, parentDy) }
      }
    }
    if (
      track.properties.size?.length &&
      Number.isFinite(beforeWidth) &&
      beforeWidth > 0 &&
      Number.isFinite(beforeHeight) &&
      beforeHeight > 0 &&
      (target.width !== beforeWidth || target.height !== beforeHeight)
    ) {
      const safeW = Number.isFinite(target.width) && target.width > 0 ? Math.max(0.01, Math.min(1e7, target.width)) : 0.01
      const safeH = Number.isFinite(target.height) && target.height > 0 ? Math.max(0.01, Math.min(1e7, target.height)) : 0.01
      const rx = safeW / beforeWidth
      const ry = safeH / beforeHeight
      for (const kf of track.properties.size) {
        const nextW = Number.isFinite(kf.value.width) && kf.value.width > 0 ? kf.value.width * rx : safeW
        const nextH = Number.isFinite(kf.value.height) && kf.value.height > 0 ? kf.value.height * ry : safeH
        kf.value = {
          width: Number.isFinite(nextW) ? Math.max(0.01, Math.min(1e7, nextW)) : safeW,
          height: Number.isFinite(nextH) ? Math.max(0.01, Math.min(1e7, nextH)) : safeH,
        }
      }
    }
    if (!Object.keys(track.properties).length) delete track.properties
  }
  if (hasShift && track.motionPath) {
    track.motionPath = {
      ...track.motionPath,
      points: track.motionPath.points.map(pt => ({
        ...pt,
        x: shiftCoord(pt.x, parentDx),
        y: shiftCoord(pt.y, parentDy),
        ...(pt.inX !== undefined ? { inX: shiftCoord(pt.inX, parentDx) } : {}),
        ...(pt.inY !== undefined ? { inY: shiftCoord(pt.inY, parentDy) } : {}),
        ...(pt.outX !== undefined ? { outX: shiftCoord(pt.outX, parentDx) } : {}),
        ...(pt.outY !== undefined ? { outY: shiftCoord(pt.outY, parentDy) } : {}),
      })),
    }
  }
}

function buildSuccessorMap(
  sourceIds: readonly string[],
  replacements: readonly DesignNode[],
  styleNodes: readonly number[],
  regionSources: readonly (readonly number[])[],
  mergedIndex: number | undefined,
): Map<string, string> {
  const map = new Map<string, string>()
  if (!replacements.length) return map
  for (let srcIdx = 0; srcIdx < sourceIds.length; srcIdx++) {
    const sourceId = sourceIds[srcIdx]
    let chosen: string | undefined
    if (mergedIndex !== undefined && styleNodes[mergedIndex] === srcIdx && replacements[mergedIndex]) {
      chosen = replacements[mergedIndex].id
    }
    if (!chosen) {
      for (let i = replacements.length - 1; i >= 0; i--) {
        if (styleNodes[i] === srcIdx) {
          chosen = replacements[i].id
          break
        }
      }
    }
    if (!chosen && mergedIndex !== undefined && regionSources[mergedIndex]?.includes(srcIdx) && replacements[mergedIndex]) {
      chosen = replacements[mergedIndex].id
    }
    if (!chosen) {
      for (let i = 0; i < replacements.length; i++) {
        if (regionSources[i]?.includes(srcIdx)) {
          chosen = replacements[i].id
          break
        }
      }
    }
    if (chosen) map.set(sourceId, chosen)
  }
  return map
}

function actionLists(event: { actions: PrototypeAction[]; endActions?: PrototypeAction[] }) {
  return event.endActions?.length ? [event.actions, event.endActions] : [event.actions]
}

function remapActionTargets(
  events: Interaction[],
  removedSet: ReadonlySet<string>,
  successorMap: ReadonlyMap<string, string>,
  beforeLocal: ReadonlyMap<string, DesignNode>,
): void {
  for (const event of events) {
    for (const list of actionLists(event)) {
      for (const action of allActions(list)) {
        if (!NODE_TARGET_ACTIONS.has(action.kind) || !action.target || !removedSet.has(action.target)) continue
        const nextId = successorMap.get(action.target)
        const oldLocal = beforeLocal.get(action.target)
        if (nextId && oldLocal && (oldLocal.kind === 'vector' || ANY_KIND_TARGET_ACTIONS.has(action.kind))) {
          action.target = nextId
        }
      }
    }
  }
}

function remapPatternArray(
  value: unknown,
  candidateId: string | undefined,
  removedSet: ReadonlySet<string>,
  successorMap: ReadonlyMap<string, string>,
): void {
  if (!Array.isArray(value)) return
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const paint = item as { kind?: unknown; sourceNodeId?: unknown }
    if (paint.kind !== 'pattern' || typeof paint.sourceNodeId !== 'string' || !removedSet.has(paint.sourceNodeId)) continue
    const nextId = successorMap.get(paint.sourceNodeId)
    if (nextId && nextId !== candidateId) paint.sourceNodeId = nextId
  }
}

function remapStrokePatterns(
  value: unknown,
  candidateId: string | undefined,
  removedSet: ReadonlySet<string>,
  successorMap: ReadonlyMap<string, string>,
): void {
  if (!Array.isArray(value)) return
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const stroke = item as { paint?: unknown }
    if (stroke.paint && typeof stroke.paint === 'object') {
      remapPatternArray([stroke.paint], candidateId, removedSet, successorMap)
    }
  }
}

export interface ShapeBuilderReplacementContext {
  parentId: string
  parentTransform: Matrix
  siblings: string[]
  sourceIds: readonly string[]
  sourceWorldNodes: readonly DesignNode[]
  replacements: readonly DesignNode[]
  styleNodes: readonly number[]
  regionSources: readonly (readonly number[])[]
  mergedIndex?: number
}

/** Commit Shape Builder node replacements atomically while migrating or pruning
 * every document-level reference (animations, prototypes, reviews, connectors,
 * pattern sources, linked text paths, slotContents, and Sketch node metadata). */
export function commitShapeBuilderReplacements(
  doc: DesignDocument,
  ctx: ShapeBuilderReplacementContext,
): void {
  const removedSet = new Set(ctx.sourceIds)
  const beforeLocal = new Map<string, DesignNode>()
  const beforeWorld = new Map<string, Matrix>()
  for (let i = 0; i < ctx.sourceIds.length; i++) {
    const id = ctx.sourceIds[i]
    const localNode = doc.nodes[id]
    if (localNode) beforeLocal.set(id, localNode)
    const worldNode = ctx.sourceWorldNodes[i]
    if (worldNode) beforeWorld.set(id, worldNode.transform)
  }
  const beforeSnapshot: DesignDocument = {
    ...doc,
    nodes: { ...doc.nodes },
    ...(doc.animations ? { animations: doc.animations } : {}),
  }
  const successorMap = buildSuccessorMap(
    ctx.sourceIds,
    ctx.replacements,
    ctx.styleNodes,
    ctx.regionSources,
    ctx.mergedIndex,
  )

  // Insert replacements first so migration helpers can inspect target nodes.
  for (const replacement of ctx.replacements) {
    doc.nodes[replacement.id] = replacement
  }

  // 1. Copy Sketch node metadata (export colorProfile/svgIncludeId, sketchLayerFlags, etc.)
  //    from each replacement's winning style source (or topmost contributing source with metadata).
  for (let i = 0; i < ctx.replacements.length; i++) {
    const replacement = ctx.replacements[i]
    const primarySource = beforeLocal.get(ctx.sourceIds[ctx.styleNodes[i]])
    const contributing = (ctx.regionSources[i] ?? [ctx.styleNodes[i]])
      .map(idx => beforeLocal.get(ctx.sourceIds[idx]))
      .filter((item): item is DesignNode => !!item)
    const metaSource =
      primarySource && hasSketchNodeMetadata(doc, primarySource.id)
        ? primarySource
        : [...contributing].reverse().find(item => hasSketchNodeMetadata(doc, item.id))
    if (metaSource) {
      copySketchNodeMetadata(doc, metaSource, doc, replacement)
    }
  }

  // 2. Synchronize owning component instance `slotContents` when shapes live
  //    directly inside a materialized component slot host.
  const slotHost = resolveSlotHost(doc, ctx.parentId)
  if (slotHost) {
    const owner = doc.nodes[slotHost.ownerId]
    const spec = owner?.instance
    const existingRoots = spec?.slotContents?.[slotHost.slotId]
    if (spec?.slotContents && existingRoots) {
      const nextSet = new Set(existingRoots.filter(id => !removedSet.has(id)))
      for (const replacement of ctx.replacements) nextSet.add(replacement.id)
      const orderedRoots = ctx.siblings.filter(id => nextSet.has(id))
      if (orderedRoots.length) {
        spec.slotContents[slotHost.slotId] = orderedRoots
      } else {
        delete spec.slotContents[slotHost.slotId]
        if (!Object.keys(spec.slotContents).length) delete spec.slotContents
      }
    }
  }

  // 3. Migrate or detach attached connector endpoints. When merging two shapes
  //    would collapse both ends onto the same replacement node, detach removed
  //    endpoints to their world anchor coordinates instead of creating a self-loop.
  const detachConnectorEndpoint = (endpoint: NonNullable<DesignNode['connector']>['from']) => {
    if (!endpoint.nodeId) return
    const oldLocal = beforeLocal.get(endpoint.nodeId)
    const oldWorld = beforeWorld.get(endpoint.nodeId)
    if (oldLocal && oldWorld && endpoint.anchor) {
      const point = clampPoint(
        apply(oldWorld, { x: oldLocal.width * endpoint.anchor.x, y: oldLocal.height * endpoint.anchor.y }),
      )
      if (point) endpoint.point = point
    }
    delete endpoint.nodeId
    delete endpoint.anchor
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (removedSet.has(candidate.id) || !candidate.connector) continue
    const fromId = candidate.connector.from.nodeId
    const toId = candidate.connector.to.nodeId
    const fromRemoved = !!fromId && removedSet.has(fromId)
    const toRemoved = !!toId && removedSet.has(toId)
    if (!fromRemoved && !toRemoved) continue
    const nextFrom = fromRemoved ? successorMap.get(fromId) : fromId
    const nextTo = toRemoved ? successorMap.get(toId) : toId
    if (nextFrom && nextTo && nextFrom === nextTo) {
      if (fromRemoved) detachConnectorEndpoint(candidate.connector.from)
      if (toRemoved) detachConnectorEndpoint(candidate.connector.to)
      continue
    }
    for (const side of ['from', 'to'] as const) {
      const endpoint = candidate.connector[side]
      if (!endpoint.nodeId || !removedSet.has(endpoint.nodeId)) continue
      const nextId = successorMap.get(endpoint.nodeId)
      if (nextId) {
        endpoint.nodeId = nextId
      } else {
        detachConnectorEndpoint(endpoint)
      }
    }
  }

  // 4. Migrate or detach reviews / annotations pinned to source shapes.
  if (doc.reviews?.length) {
    const keptReviews: typeof doc.reviews = []
    for (const review of doc.reviews) {
      if (!review.nodeId || !removedSet.has(review.nodeId)) {
        keptReviews.push(review)
        continue
      }
      const oldWorld = beforeWorld.get(review.nodeId)
      const nextId = successorMap.get(review.nodeId)
      const targetNode = nextId ? doc.nodes[nextId] : undefined
      if (nextId && targetNode) {
        if (oldWorld) {
          const invNewWorld = invertSafe(multiply(ctx.parentTransform, targetNode.transform))
          if (invNewWorld) {
            const localPt = clampPoint(apply(invNewWorld, apply(oldWorld, review.position)))
            if (localPt) review.position = localPt
          }
        }
        review.nodeId = nextId
        keptReviews.push(review)
      } else if (review.kind !== 'annotation') {
        if (oldWorld) {
          const worldPt = clampPoint(apply(oldWorld, review.position))
          if (worldPt) review.position = worldPt
        }
        delete review.nodeId
        keptReviews.push(review)
      }
    }
    doc.reviews = keptReviews
  }

  // 5. Migrate outbound & inbound prototype interactions before deleting source nodes.
  if (doc.prototype) {
    for (const oldId of ctx.sourceIds) {
      const nextId = successorMap.get(oldId)
      const oldEvents = doc.prototype.interactions[oldId]
      if (oldEvents?.length && nextId) {
        const clonedOld = cloneValue(oldEvents)
        const existing = doc.prototype.interactions[nextId]
        if (!existing?.length) {
          doc.prototype.interactions[nextId] = clonedOld
        } else {
          const triggers = new Set(existing.map(event => event.trigger))
          const inherited = clonedOld.filter(event => !triggers.has(event.trigger))
          if (inherited.length) {
            doc.prototype.interactions[nextId] = [...cloneValue(existing), ...inherited]
          }
        }
        delete doc.prototype.interactions[oldId]
      }
    }
    for (const events of Object.values(doc.prototype.interactions)) {
      remapActionTargets(events, removedSet, successorMap, beforeLocal)
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (!candidate.instance || removedSet.has(candidate.id)) continue
    for (const fields of Object.values(candidate.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (events?.length) remapActionTargets(events, removedSet, successorMap, beforeLocal)
    }
  }

  // 6. Migrate animation tracks & path trims to vector keyframes for surviving successors.
  for (const clip of doc.animations ?? []) {
    const usedTrackTargets = new Set(
      clip.tracks.filter(track => !removedSet.has(track.nodeId)).map(track => track.nodeId),
    )
    for (const track of clip.tracks) {
      if (!removedSet.has(track.nodeId)) continue
      const oldId = track.nodeId
      const nextId = successorMap.get(oldId)
      const oldLocal = beforeLocal.get(oldId)
      const target = nextId ? doc.nodes[nextId] : undefined
      if (nextId && oldLocal && target && !usedTrackTargets.has(nextId)) {
        usedTrackTargets.add(nextId)
        track.nodeId = nextId
        adaptTrackForReplacement(track, oldLocal, target)
      }
    }
    if (clip.motion?.pathTrims) {
      const usedTrimTargets = new Set(
        clip.motion.pathTrims.filter(track => !removedSet.has(track.nodeId)).map(track => track.nodeId),
      )
      for (const trim of clip.motion.pathTrims) {
        if (!removedSet.has(trim.nodeId)) continue
        const nextId = successorMap.get(trim.nodeId)
        if (nextId && !usedTrimTargets.has(nextId)) {
          usedTrimTargets.add(nextId)
          trim.nodeId = nextId
        }
      }
    }
  }

  // 7. Remap pattern fill/stroke sources and linked text-on-path sources.
  for (const candidate of Object.values(doc.nodes)) {
    if (removedSet.has(candidate.id)) continue
    remapPatternArray(candidate.fills, candidate.id, removedSet, successorMap)
    remapStrokePatterns(candidate.strokes, candidate.id, removedSet, successorMap)
    for (const fields of Object.values(candidate.instance?.overrides ?? {})) {
      remapPatternArray(fields.fills, candidate.id, removedSet, successorMap)
      remapStrokePatterns(fields.strokes, candidate.id, removedSet, successorMap)
    }
  }
  for (const style of Object.values(doc.designSystem?.styles ?? {})) {
    if (style.kind === 'paint') remapPatternArray(style.value, undefined, removedSet, successorMap)
    remapStrokePatterns(style.strokes, undefined, removedSet, successorMap)
  }
  for (const [oldId, nextId] of successorMap) {
    remapLinkedTextPathSource(doc, oldId, nextId)
  }

  // 8. Delete consumed source nodes and prune any remaining references/metadata
  //    (e.g. completely erased sources or non-migratable entries) so even raw
  //    drafts never carry dangling IDs.
  for (const id of ctx.sourceIds) delete doc.nodes[id]
  pruneAnimations(doc)
  prunePrototypeReferences(beforeSnapshot, doc)
  cleanupDeletedPatternSources(doc, removedSet)
  cleanupDeletedNodeMetadata(doc, removedSet)
}
