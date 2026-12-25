import { current, isDraft } from 'immer'
import { cloneValue } from './draft'
import { apply, clampConnectorPoint, worldMatrix, type ParentMap } from './geometry'
import { uid, type DesignDocument } from './model'
import { clearTextPathSource, linkedTextPathSourceId } from './text-path-link'
import type { AnimationClip } from './animation'
import { normalizedOverrideInteractions, type Interaction, type PrototypeAction } from './prototype'

function nodePages(doc: DesignDocument): Map<string, string> {
  const map = new Map<string, string>()
  const walk = (nodeId: string, pageId: string) => {
    if (map.has(nodeId)) return
    map.set(nodeId, pageId)
    for (const childId of doc.nodes[nodeId]?.children ?? []) walk(childId, pageId)
  }
  for (const pg of doc.pages) {
    for (const rootId of pg.children) walk(rootId, pg.id)
  }
  return map
}

function remapClipActions(actions: PrototypeAction[], clipRemap: ReadonlyMap<string, string>) {
  for (const action of actions) {
    if (
      (action.kind === 'play-animation' || action.kind === 'pause-animation' || action.kind === 'stop-animation') &&
      action.clipId
    ) {
      const mapped = clipRemap.get(action.clipId)
      if (mapped) action.clipId = mapped
    }
    if (action.kind === 'if') {
      if (action.thenActions) remapClipActions(action.thenActions, clipRemap)
      if (action.elseActions) remapClipActions(action.elseActions, clipRemap)
    }
  }
}

function remapPagePrototypeClips(
  doc: DesignDocument,
  targetPage: string,
  nextPages: ReadonlyMap<string, string>,
  clipRemap: ReadonlyMap<string, string>,
) {
  if (!clipRemap.size) return
  const remapEvents = (events: Interaction[]) => {
    for (const event of events) {
      remapClipActions(event.actions, clipRemap)
      if (Array.isArray(event.endActions)) remapClipActions(event.endActions, clipRemap)
    }
  }
  const interactions = doc.prototype?.interactions
  if (interactions) {
    for (const [nodeId, events] of Object.entries(interactions)) {
      if (nextPages.get(nodeId) !== targetPage) continue
      remapEvents(events as Interaction[])
    }
  }
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    if (nextPages.get(nodeId) !== targetPage || !node.instance?.overrides) continue
    for (const fields of Object.values(node.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields as Record<string, unknown>)
      if (events?.length) remapEvents(events)
    }
  }
}

function clearCrossPagePatternPaint(
  paint: unknown,
  ownerPage: string | undefined,
  nextPages: ReadonlyMap<string, string>,
) {
  if (!paint || typeof paint !== 'object') return
  const p = paint as { kind?: unknown; sourceNodeId?: unknown }
  if (p.kind !== 'pattern' || typeof p.sourceNodeId !== 'string') return
  const sourcePage = nextPages.get(p.sourceNodeId)
  if (!ownerPage || !sourcePage || ownerPage !== sourcePage) {
    delete p.sourceNodeId
  }
}

function clearCrossPagePatternPaints(
  value: unknown,
  ownerPage: string | undefined,
  nextPages: ReadonlyMap<string, string>,
) {
  if (!Array.isArray(value)) return
  for (const paint of value) clearCrossPagePatternPaint(paint, ownerPage, nextPages)
}

function clearCrossPagePatternStrokes(
  value: unknown,
  ownerPage: string | undefined,
  nextPages: ReadonlyMap<string, string>,
) {
  if (!Array.isArray(value)) return
  for (const stroke of value) {
    if (stroke && typeof stroke === 'object') {
      clearCrossPagePatternPaint((stroke as { paint?: unknown }).paint, ownerPage, nextPages)
    }
  }
}

function clearCrossPageAnimationPatternSources(
  doc: DesignDocument,
  nextPages: ReadonlyMap<string, string>,
) {
  for (const clip of doc.animations ?? []) {
    for (const track of clip.tracks) {
      const ownerPage = nextPages.get(track.nodeId) ?? clip.pageId
      for (const list of [track.keyframes, track.authoredKeyframes]) {
        if (!Array.isArray(list)) continue
        for (const kf of list) {
          clearCrossPagePatternPaints(kf.value.fills, ownerPage, nextPages)
          clearCrossPagePatternStrokes(kf.value.strokes, ownerPage, nextPages)
        }
      }
      if (track.properties) {
        for (const entry of track.properties.fills ?? []) {
          clearCrossPagePatternPaints(entry.value, ownerPage, nextPages)
        }
        for (const entry of track.properties.strokes ?? []) {
          clearCrossPagePatternStrokes(entry.value, ownerPage, nextPages)
        }
      }
    }
  }
}

function migrateCrossPageAnimations(
  next: DesignDocument,
  targetPage: string,
  nextPages: ReadonlyMap<string, string>,
) {
  const clips = next.animations
  if (!clips?.length) return
  const appended: AnimationClip[] = []
  const splitClipRemap = new Map<string, string>()

  for (const clip of clips) {
    if (clip.pageId === targetPage) continue
    const referenced = new Set<string>()
    for (const track of clip.tracks) referenced.add(track.nodeId)
    for (const trim of clip.motion?.pathTrims ?? []) referenced.add(trim.nodeId)
    for (const textAnim of clip.motion?.textAnimations ?? []) referenced.add(textAnim.nodeId)
    if (!referenced.size) continue

    let movedCount = 0
    let stayingCount = 0
    for (const nodeId of referenced) {
      const page = nextPages.get(nodeId)
      if (page === targetPage) movedCount++
      else if (page === clip.pageId) stayingCount++
    }
    if (movedCount === 0) continue

    if (stayingCount === 0) {
      // Every node referenced by this clip moved to targetPage: move the clip
      // wholesale so its ID, keyframes, motion tracks, and prototype play-animation
      // triggers all stay intact.
      clip.pageId = targetPage
      continue
    }

    // Partial cross-page move: split moved tracks into a companion clip on
    // targetPage while keeping staying tracks on the original page clip.
    if (clips.length + appended.length >= 64) continue
    const isMoved = (nodeId: string) => nextPages.get(nodeId) === targetPage
    const plainClip = isDraft(clip) ? current(clip) : clip
    const movedTracks = plainClip.tracks.filter(t => isMoved(t.nodeId))
    clip.tracks = clip.tracks.filter(t => !isMoved(t.nodeId))

    const movedTrims = plainClip.motion?.pathTrims?.filter(t => isMoved(t.nodeId)) ?? []
    if (clip.motion?.pathTrims) {
      clip.motion.pathTrims = clip.motion.pathTrims.filter(t => !isMoved(t.nodeId))
      if (!clip.motion.pathTrims.length) delete clip.motion.pathTrims
    }

    const movedTextAnims = plainClip.motion?.textAnimations?.filter(t => isMoved(t.nodeId)) ?? []
    if (clip.motion?.textAnimations) {
      clip.motion.textAnimations = clip.motion.textAnimations.filter(t => !isMoved(t.nodeId))
      if (!clip.motion.textAnimations.length) delete clip.motion.textAnimations
    }
    if (
      clip.motion &&
      !clip.motion.pathTrims?.length &&
      !clip.motion.textAnimations?.length &&
      !clip.motion.audio?.length
    ) {
      delete clip.motion
    }

    const splitMotion = movedTrims.length || movedTextAnims.length
      ? {
          ...(movedTrims.length ? { pathTrims: cloneValue(movedTrims) } : {}),
          ...(movedTextAnims.length ? { textAnimations: cloneValue(movedTextAnims) } : {}),
        }
      : undefined
    const splitClip: AnimationClip = {
      id: uid(),
      name: plainClip.name,
      pageId: targetPage,
      durationMs: plainClip.durationMs,
      delayMs: plainClip.delayMs,
      repeat: plainClip.repeat,
      tracks: cloneValue(movedTracks),
      ...(splitMotion ? { motion: splitMotion } : {}),
      ...(plainClip.motionBlur ? { motionBlur: cloneValue(plainClip.motionBlur) } : {}),
    }
    appended.push(splitClip)
    splitClipRemap.set(clip.id, splitClip.id)
  }

  if (appended.length) {
    clips.push(...appended)
    remapPagePrototypeClips(next, targetPage, nextPages, splitClipRemap)
  }
}

/** Update page-scoped references after `reparentMany`: detach cross-page
 * connectors, unlink cross-page text-on-path source bindings, migrate reviews,
 * and migrate or split `doc.animations` clips instead of letting pruning drop them. */
export function migrateCrossPageReparent(
  before: DesignDocument,
  next: DesignDocument,
  beforeParents: ParentMap,
  roots: readonly string[],
  parent: string,
) {
  const nextPages = nodePages(next)
  for (const cid in next.nodes) {
    const conn = next.nodes[cid]?.connector
    if (!conn) continue
    const connPage = nextPages.get(cid)
    for (const side of ['from', 'to'] as const) {
      const ep = conn[side]
      if (ep.nodeId && nextPages.get(ep.nodeId) !== connPage) {
        const oldTarget = before.nodes[ep.nodeId]
        if (oldTarget && ep.anchor) {
          const point = clampConnectorPoint(
            apply(worldMatrix(before, oldTarget.id, beforeParents), {
              x: oldTarget.width * ep.anchor.x,
              y: oldTarget.height * ep.anchor.y,
            }),
          )
          if (point) ep.point = point
        }
        delete ep.nodeId
        delete ep.anchor
      }
    }
  }

  for (const node of Object.values(next.nodes)) {
    const ownerPage = nextPages.get(node.id)
    if (!node.instanceOrigin) {
      clearCrossPagePatternPaints(node.fills, ownerPage, nextPages)
      clearCrossPagePatternStrokes(node.strokes, ownerPage, nextPages)
    }
    if (node.instance?.overrides) {
      for (const fields of Object.values(node.instance.overrides)) {
        if (!fields || typeof fields !== 'object') continue
        const f = fields as { fills?: unknown; strokes?: unknown }
        clearCrossPagePatternPaints(f.fills, ownerPage, nextPages)
        clearCrossPagePatternStrokes(f.strokes, ownerPage, nextPages)
      }
    }
    const sourceId = linkedTextPathSourceId(node)
    if (!sourceId) continue
    const sourcePage = nextPages.get(sourceId)
    if (!ownerPage || !sourcePage || ownerPage !== sourcePage) {
      clearTextPathSource(node)
    }
  }

  const targetPage = nextPages.get(parent) ?? (next.pages.some(p => p.id === parent) ? parent : undefined)
  if (!targetPage) {
    clearCrossPageAnimationPatternSources(next, nextPages)
    return
  }

  if (next.reviews?.length) {
    const moved = new Set<string>()
    const collect = (id: string) => {
      if (moved.has(id)) return
      moved.add(id)
      for (const child of next.nodes[id]?.children ?? []) collect(child)
    }
    for (const id of roots) collect(id)
    for (const review of next.reviews) {
      if (review.nodeId && moved.has(review.nodeId)) review.pageId = targetPage
    }
  }

  migrateCrossPageAnimations(next, targetPage, nextPages)
  clearCrossPageAnimationPatternSources(next, nextPages)
}
