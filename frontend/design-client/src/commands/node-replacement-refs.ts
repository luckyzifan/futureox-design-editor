import type { Keyframe, Pose } from '../animation'
import { cloneValue } from '../draft'
import { editableNetwork } from '../editable-network'
import { toNetwork } from '../geometry'
import type { DesignDocument, DesignNode, Sizing } from '../model'
import { normalizedOverrideInteractions, type Interaction, type PrototypeAction } from '../prototype'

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
    if (action.thenActions) remapActionTargets(action.thenActions, oldId, newId, allowFrameTargets, allowComponentTargets)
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

/** Migrate document-level references (prototype interactions/targets/flows,
 * connector endpoints, and optionally animation tracks) when a single node
 * `oldId` is replaced by a newly created node `newId`. Call after inserting
 * `newId` into `draft.nodes` and before deleting `oldId`. */
export function remapReplacedNodeReferences(
  draft: DesignDocument,
  oldId: string,
  newId: string,
  options: { remapAnimations?: boolean; sourceNode?: DesignNode } = {},
): void {
  if (oldId === newId) return
  const newNode = draft.nodes[newId]
  if (!newNode) return
  const sourceNode = options.sourceNode ?? draft.nodes[oldId]
  const canHostFlowStart = newNode.kind === 'frame' && !newNode.componentSet && !newNode.instanceOrigin
  const allowFrameTargets = sourceNode?.kind !== 'frame' || newNode.kind === 'frame'
  const allowComponentTargets = !!newNode.component

  if (draft.prototype) {
    const interactions = draft.prototype.interactions
    if (Object.hasOwn(interactions, oldId)) {
      const moved = interactions[oldId]
      delete interactions[oldId]
      if (moved?.length) {
        const existing = interactions[newId]
        interactions[newId] = existing ? [...existing, ...moved] : moved
      }
    }
    if (draft.prototype.startNode === oldId && (canHostFlowStart || sourceNode?.kind !== 'frame')) {
      draft.prototype.startNode = newId
    }
    if (draft.prototype.flows && canHostFlowStart) {
      for (const flow of draft.prototype.flows) {
        if (flow.startNode === oldId) flow.startNode = newId
      }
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
    if (node.instance?.overrides) {
      for (const fields of Object.values(node.instance.overrides)) {
        remapInteractionList(
          normalizedOverrideInteractions(fields),
          oldId,
          newId,
          allowFrameTargets,
          allowComponentTargets,
        )
      }
    }
  }

  if (options.remapAnimations && draft.animations?.length) {
    for (const clip of draft.animations) {
      for (const track of clip.tracks) {
        if (track.nodeId !== oldId) continue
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
