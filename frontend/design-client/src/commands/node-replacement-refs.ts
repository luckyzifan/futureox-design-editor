import { sampleTrackPose, type Keyframe, type Pose } from '../animation'
import { cloneValue } from '../draft'
import { editableNetwork } from '../editable-network'
import { allParents, apply, inverse, multiply, toNetwork, worldMatrix } from '../geometry'
import type { DesignDocument, DesignNode, Matrix, Paint, Sizing, Stroke } from '../model'
import { copyPreservedSketchReplacementMetadata } from '../node-edit-guards'
import { normalizedOverrideInteractions, type Interaction, type PrototypeAction } from '../prototype'
import { migratePrototypeExtendedKeys } from '../prototype-key-bindings'
import { remapSliceIncludedLayerIds } from '../slice-ref-maintenance'
import { TEXT_PATH_SOURCE_BINDING } from '../text-path-link'
import { tryInverse } from './affine'

const REMAP_ALWAYS_ACTION_KINDS = new Set<PrototypeAction['kind']>(['scroll-to', 'set-visibility', 'media'])
const REMAP_FRAME_ACTION_KINDS = new Set<PrototypeAction['kind']>(['navigate', 'swap-with', 'overlay', 'swap-overlay'])

/** Copy sizing onto a non-text, non-auto-layout target (vector or group),
 * downgrading `hug` to `fixed` so Rust layout validation accepts the layer. */
export function sanitizeSizingForNonAutoLayout(sizing: Sizing): Sizing {
  const next = cloneValue(sizing)
  if (next.width === 'hug') next.width = 'fixed'
  if (next.height === 'hug') next.height = 'fixed'
  return next
}

function remapActionTargets(
  actions: PrototypeAction[] | undefined,
  oldId: string,
  newId: string,
  allowFrameTargets: boolean,
  allowComponentTargets: boolean,
): void {
  if (!actions) return
  for (const action of actions) {
    if (action.target === oldId) {
      if (
        REMAP_ALWAYS_ACTION_KINDS.has(action.kind) ||
        (allowFrameTargets && REMAP_FRAME_ACTION_KINDS.has(action.kind)) ||
        (allowComponentTargets && action.kind === 'change-to')
      ) {
        action.target = newId
      }
    }
    if (action.kind === 'set-variable' && action.targetNodeId === oldId) {
      action.targetNodeId = newId
    }
    if (action.thenActions) remapActionTargets(action.thenActions, oldId, newId, allowFrameTargets, allowComponentTargets)
    if (action.elseIf) {
      for (const branch of action.elseIf) {
        remapActionTargets(branch.actions, oldId, newId, allowFrameTargets, allowComponentTargets)
      }
    }
    if (action.elseActions) remapActionTargets(action.elseActions, oldId, newId, allowFrameTargets, allowComponentTargets)
  }
}

function remapInteractionList(
  events: Interaction[] | undefined,
  oldId: string,
  newId: string,
  allowFrameTargets: boolean,
  allowComponentTargets: boolean,
): void {
  if (!events) return
  for (const event of events) {
    remapActionTargets(event.actions, oldId, newId, allowFrameTargets, allowComponentTargets)
    remapActionTargets(event.endActions, oldId, newId, allowFrameTargets, allowComponentTargets)
  }
}

function scaledFallbackNetwork(
  source: NonNullable<DesignNode['network']>,
  fromWidth: number,
  fromHeight: number,
  toWidth: number,
  toHeight: number,
): NonNullable<DesignNode['network']> {
  const cloned = cloneValue(source)
  const sx = fromWidth > 1e-6 ? toWidth / fromWidth : 1
  const sy = fromHeight > 1e-6 ? toHeight / fromHeight : 1
  if (Math.abs(sx - 1) <= 1e-9 && Math.abs(sy - 1) <= 1e-9) return cloned
  const scalePoint = (p: { x: number; y: number }) => ({ x: p.x * sx, y: p.y * sy })
  return {
    ...cloned,
    vertices: cloned.vertices.map(v => ({ ...v, ...scalePoint(v) })),
    edges: cloned.edges.map(e => ({
      ...e,
      ...(e.c1 ? { c1: scalePoint(e.c1) } : {}),
      ...(e.c2 ? { c2: scalePoint(e.c2) } : {}),
    })),
  }
}

function migratePoseToVector(pose: Pose, sourceNode: DesignNode | undefined, newNode: DesignNode): boolean {
  if (pose.kind === 'vector') {
    delete pose.arc
    delete pose.cornerRadius
    delete pose.layoutGap
    if (pose.network) delete pose.vectorGeometry
    return true
  }
  const primitive =
    pose.kind === 'rectangle' ||
    pose.kind === 'ellipse' ||
    pose.kind === 'polygon' ||
    pose.kind === 'star' ||
    pose.kind === 'line'
  let network: DesignNode['network']
  if (primitive && sourceNode) {
    const temp: DesignNode = {
      ...cloneValue(sourceNode),
      kind: pose.kind,
      transform: cloneValue(pose.transform),
      width: pose.width,
      height: pose.height,
      radii: cloneValue(pose.radii),
      smoothing: pose.smoothing,
      ...(pose.arc !== undefined ? { arc: cloneValue(pose.arc) } : {}),
      ...(pose.cornerRadius !== undefined ? { cornerRadius: pose.cornerRadius } : {}),
    }
    delete temp.network
    delete temp.vectorGeometry
    try {
      network = editableNetwork(temp)
    } catch {
      network = toNetwork(temp)
    }
  } else if (newNode.network) {
    network = scaledFallbackNetwork(newNode.network, newNode.width, newNode.height, pose.width, pose.height)
  }
  if (!network || !network.vertices.length || !network.edges.length) return false
  pose.kind = 'vector'
  pose.network = network
  delete pose.vectorGeometry
  delete pose.arc
  delete pose.cornerRadius
  delete pose.layoutGap
  return true
}

function migrateKeyframeList(keyframes: Keyframe[] | undefined, sourceNode: DesignNode | undefined, newNode: DesignNode): boolean {
  if (!keyframes?.length) return true
  if (keyframes.every(k => k.value.kind === newNode.kind)) {
    if (newNode.kind === 'vector') {
      for (const keyframe of keyframes) {
        delete keyframe.value.arc
        delete keyframe.value.cornerRadius
        delete keyframe.value.layoutGap
      }
    }
    return true
  }
  if (newNode.kind !== 'vector') return false
  for (const keyframe of keyframes) {
    if (!migratePoseToVector(keyframe.value, sourceNode, newNode)) return false
  }
  return true
}

function remapPatternPaint(paint: unknown, oldId: string, newId: string): void {
  if (!paint || typeof paint !== 'object') return
  const candidate = paint as Paint
  if (candidate.kind === 'pattern' && candidate.sourceNodeId === oldId) {
    candidate.sourceNodeId = newId
  }
}

function remapPatternPaints(list: unknown, oldId: string, newId: string): void {
  if (!Array.isArray(list)) return
  for (const item of list) remapPatternPaint(item, oldId, newId)
}

function remapPatternStrokes(list: unknown, oldId: string, newId: string): void {
  if (!Array.isArray(list)) return
  for (const item of list) {
    if (item && typeof item === 'object') remapPatternPaint((item as Stroke).paint, oldId, newId)
  }
}

function adaptOutlineKeyframe(
  keyframe: Keyframe,
  sourceNode: DesignNode,
  newNode: DesignNode,
  localOffset: Matrix,
): boolean {
  const pose = keyframe.value
  if (newNode.kind === 'vector') {
    const nextWidth = sourceNode.width > 1e-6 && newNode.width !== sourceNode.width
      ? Math.max(0.01, Math.min(1e7, pose.width * (newNode.width / sourceNode.width)))
      : pose.width
    const nextHeight = sourceNode.height > 1e-6 && newNode.height !== sourceNode.height
      ? Math.max(0.01, Math.min(1e7, pose.height * (newNode.height / sourceNode.height)))
      : pose.height
    const nextTransform = multiply(pose.transform, localOffset)
    if (
      nextTransform.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
      Math.abs(nextTransform[0] * nextTransform[3] - nextTransform[1] * nextTransform[2]) >= 1e-12
    ) {
      pose.transform = nextTransform
    }
    pose.kind = 'vector'
    pose.width = nextWidth
    pose.height = nextHeight
    pose.fills = cloneValue(newNode.fills)
    pose.strokes = []
    pose.radii = [0, 0, 0, 0]
    pose.smoothing = 0
    delete pose.arc
    delete pose.cornerRadius
    delete pose.vectorGeometry
    delete pose.layoutGap
    if (newNode.network) {
      pose.network = scaledFallbackNetwork(newNode.network, newNode.width, newNode.height, nextWidth, nextHeight)
    } else {
      delete pose.network
    }
    return true
  }
  if (newNode.kind === 'group' || newNode.kind === 'frame') {
    pose.kind = newNode.kind
    pose.fills = []
    pose.strokes = []
    delete pose.arc
    delete pose.cornerRadius
    delete pose.network
    delete pose.vectorGeometry
    delete pose.layoutGap
    if (newNode.kind === 'group') {
      pose.radii = [0, 0, 0, 0]
      pose.smoothing = 0
    }
    return true
  }
  return false
}

function remapTextPathSourceBinding(
  bindings: Record<string, unknown> | undefined,
  oldId: string,
  newId: string,
  canHostTextPathSource: boolean,
): boolean {
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return false
  if (!Object.hasOwn(bindings, TEXT_PATH_SOURCE_BINDING) || bindings[TEXT_PATH_SOURCE_BINDING] !== oldId) return false
  if (canHostTextPathSource) {
    bindings[TEXT_PATH_SOURCE_BINDING] = newId
  } else {
    delete bindings[TEXT_PATH_SOURCE_BINDING]
  }
  return true
}

/** Migrate document-level references (prototype interactions/targets/flows,
 * connector endpoints, reviews, pattern sources, path-text source links,
 * Sketch slice inclusions, Sketch node metadata, and optionally animation
 * tracks) when a single node `oldId` is replaced by a newly created node
 * `newId`. Call after inserting `newId` into `draft.nodes` and before deleting
 * `oldId`. */
export function remapReplacedNodeReferences(
  draft: DesignDocument,
  oldId: string,
  newId: string,
  options: { remapAnimations?: boolean; sourceNode?: DesignNode; outlineReplacement?: boolean } = {},
): void {
  if (oldId === newId) return
  const newNode = draft.nodes[newId]
  if (!newNode) return
  const sourceNode = options.sourceNode ?? draft.nodes[oldId]
  const canHostFlowStart = newNode.kind === 'frame' && !newNode.componentSet && !newNode.instanceOrigin
  const allowFrameTargets = sourceNode?.kind !== 'frame' || newNode.kind === 'frame'
  const allowComponentTargets = !!newNode.component
  const canHostTextPathSource = !['text', 'frame', 'section', 'group', 'slice'].includes(newNode.kind)

  if (sourceNode) {
    copyPreservedSketchReplacementMetadata(draft, sourceNode, draft, newNode)
  }

  if (draft.prototype) {
    const interactions = draft.prototype.interactions
    if (Object.hasOwn(interactions, oldId)) {
      const moved = interactions[oldId]
      delete interactions[oldId]
      if (moved?.length) {
        const existing = interactions[newId]
        const existingCount = existing?.length ?? 0
        interactions[newId] = existing ? [...existing, ...moved] : moved
        migratePrototypeExtendedKeys(draft, oldId, newId, { existingCount })
      }
    }
    if (draft.prototype.startNode === oldId) {
      if (canHostFlowStart || sourceNode?.kind !== 'frame') {
        draft.prototype.startNode = newId
      } else {
        delete draft.prototype.startNode
      }
    }
    if (draft.prototype.flows) {
      if (canHostFlowStart) {
        const hasNewStart = draft.prototype.flows.some(flow => flow.startNode === newId)
        if (hasNewStart) {
          draft.prototype.flows = draft.prototype.flows.filter(flow => flow.startNode !== oldId)
        } else {
          for (const flow of draft.prototype.flows) {
            if (flow.startNode === oldId) flow.startNode = newId
          }
        }
      } else {
        draft.prototype.flows = draft.prototype.flows.filter(flow => flow.startNode !== oldId)
      }
      if (!draft.prototype.flows.length) delete draft.prototype.flows
    }
    for (const events of Object.values(interactions)) {
      remapInteractionList(events, oldId, newId, allowFrameTargets, allowComponentTargets)
    }
  }

  for (const node of Object.values(draft.nodes)) {
    if (node.connector) {
      if (node.connector.from.nodeId === oldId) node.connector.from.nodeId = newId
      if (node.connector.to.nodeId === oldId) node.connector.to.nodeId = newId
    }
    if (
      remapTextPathSourceBinding(node.bindings, oldId, newId, canHostTextPathSource) &&
      node.bindings &&
      !Object.keys(node.bindings).length
    ) {
      delete node.bindings
    }
    remapPatternPaints(node.fills, oldId, newId)
    remapPatternStrokes(node.strokes, oldId, newId)
    if (node.instance?.overrides) {
      for (const fields of Object.values(node.instance.overrides)) {
        remapInteractionList(
          normalizedOverrideInteractions(fields),
          oldId,
          newId,
          allowFrameTargets,
          allowComponentTargets,
        )
        const record = fields as { fills?: unknown; strokes?: unknown; bindings?: Record<string, unknown> }
        remapPatternPaints(record.fills, oldId, newId)
        remapPatternStrokes(record.strokes, oldId, newId)
        if (
          remapTextPathSourceBinding(record.bindings, oldId, newId, canHostTextPathSource) &&
          record.bindings &&
          !Object.keys(record.bindings).length
        ) {
          delete record.bindings
        }
      }
    }
  }

  const nodeMetadata = draft.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  if (nodeMetadata && typeof nodeMetadata === 'object') {
    for (const [metaId, entry] of Object.entries(nodeMetadata)) {
      if (!entry || typeof entry !== 'object') continue
      if (
        remapTextPathSourceBinding(entry.bindings, oldId, newId, canHostTextPathSource) &&
        entry.bindings &&
        !Object.keys(entry.bindings).length
      ) {
        delete entry.bindings
        if (!Object.keys(entry).length) delete nodeMetadata[metaId]
      }
    }
  }

  for (const style of Object.values(draft.designSystem?.styles ?? {})) {
    if (style.kind !== 'paint') continue
    remapPatternPaints(style.value, oldId, newId)
    remapPatternStrokes(style.strokes, oldId, newId)
  }

  if (draft.reviews?.length) {
    const parents = allParents(draft)
    const oldWorld = draft.nodes[oldId] ? worldMatrix(draft, oldId, parents) : undefined
    const invNewWorld = tryInverse(worldMatrix(draft, newId, parents))
    for (const review of draft.reviews) {
      if (review.nodeId !== oldId) continue
      review.nodeId = newId
      if (oldWorld && invNewWorld) {
        const mapped = apply(invNewWorld, apply(oldWorld, review.position))
        if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
          review.position = mapped
        }
      }
    }
  }

  remapSliceIncludedLayerIds(draft, oldId, newId)

  if (draft.animations?.length) {
    for (const clip of draft.animations) {
      for (const track of clip.tracks) {
        for (const kf of track.keyframes) {
          remapPatternPaints(kf.value.fills, oldId, newId)
          remapPatternStrokes(kf.value.strokes, oldId, newId)
        }
        for (const kf of track.authoredKeyframes ?? []) {
          remapPatternPaints(kf.value.fills, oldId, newId)
          remapPatternStrokes(kf.value.strokes, oldId, newId)
        }
        if (track.properties) {
          for (const entry of track.properties.fills ?? []) remapPatternPaints(entry.value, oldId, newId)
          for (const entry of track.properties.strokes ?? []) remapPatternStrokes(entry.value, oldId, newId)
        }
      }
    }
  }

  if (options.remapAnimations && draft.animations?.length) {
    const invSource = sourceNode ? tryInverse(sourceNode.transform) : null
    const localOffset: Matrix = sourceNode && invSource
      ? multiply(invSource, newNode.transform)
      : sourceNode
        ? [1, 0, 0, 1, newNode.transform[4] - sourceNode.transform[4], newNode.transform[5] - sourceNode.transform[5]]
        : [1, 0, 0, 1, 0, 0]
    const parentDx = sourceNode ? newNode.transform[4] - sourceNode.transform[4] : 0
    const parentDy = sourceNode ? newNode.transform[5] - sourceNode.transform[5] : 0
    const hasShift = Math.abs(parentDx) > 1e-12 || Math.abs(parentDy) > 1e-12
    const shiftCoord = (value: number, delta: number) => {
      const next = value + delta
      return Number.isFinite(next) && Math.abs(next) <= 1e7 ? next : value
    }
    for (const clip of draft.animations) {
      for (const track of clip.tracks) {
        if (track.nodeId !== oldId) continue
        if (options.outlineReplacement && sourceNode) {
          const nextPositions =
            newNode.kind === 'vector' && hasShift && track.properties?.position?.length
              ? track.properties.position.map(pkf => {
                  const poseAt = sampleTrackPose(track, pkf.timeMs)
                  const shifted = multiply(poseAt.transform, localOffset)
                  return Number.isFinite(shifted[4]) && Number.isFinite(shifted[5]) &&
                    Math.abs(shifted[4]) <= 1e7 && Math.abs(shifted[5]) <= 1e7
                    ? { x: shifted[4], y: shifted[5] }
                    : pkf.value
                })
              : undefined
          const clonedKeyframes = cloneValue(track.keyframes)
          const clonedAuthored = track.authoredKeyframes ? cloneValue(track.authoredKeyframes) : undefined
          const ok =
            clonedKeyframes.every(kf => adaptOutlineKeyframe(kf, sourceNode, newNode, localOffset)) &&
            (!clonedAuthored || clonedAuthored.every(kf => adaptOutlineKeyframe(kf, sourceNode, newNode, localOffset)))
          if (ok) {
            track.nodeId = newId
            track.keyframes = clonedKeyframes
            if (clonedAuthored) track.authoredKeyframes = clonedAuthored
            if (track.properties) {
              delete track.properties.fills
              delete track.properties.strokes
              if (newNode.kind === 'vector' || newNode.kind === 'group') delete track.properties.radii
              if (nextPositions && track.properties.position) {
                track.properties.position.forEach((pkf, index) => {
                  pkf.value = nextPositions[index]
                })
              }
              if (
                newNode.kind === 'vector' &&
                track.properties.size?.length &&
                sourceNode.width > 1e-6 &&
                sourceNode.height > 1e-6 &&
                (newNode.width !== sourceNode.width || newNode.height !== sourceNode.height)
              ) {
                const rx = newNode.width / sourceNode.width
                const ry = newNode.height / sourceNode.height
                for (const skf of track.properties.size) {
                  skf.value = {
                    width: Math.max(0.01, Math.min(1e7, skf.value.width * rx)),
                    height: Math.max(0.01, Math.min(1e7, skf.value.height * ry)),
                  }
                }
              }
              if (!Object.keys(track.properties).length) delete track.properties
            }
            if (newNode.kind === 'vector' && hasShift && track.motionPath) {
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
          continue
        }
        const clonedKeyframes = cloneValue(track.keyframes)
        const clonedAuthored = track.authoredKeyframes ? cloneValue(track.authoredKeyframes) : undefined
        if (
          migrateKeyframeList(clonedKeyframes, sourceNode, newNode) &&
          migrateKeyframeList(clonedAuthored, sourceNode, newNode)
        ) {
          track.nodeId = newId
          track.keyframes = clonedKeyframes
          if (clonedAuthored) track.authoredKeyframes = clonedAuthored
        }
      }
      if (clip.motion?.pathTrims) {
        for (const trim of clip.motion.pathTrims) {
          if (trim.nodeId === oldId) trim.nodeId = newId
        }
      }
    }
  }
}
