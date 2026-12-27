import { current, isDraft } from 'immer'
import { cloneValue } from './draft'
import { apply, clampConnectorPoint, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { uid, type DesignDocument } from './model'
import type { MotionAudioAsset, MotionAudioTrack } from './motion-audio'
import { clearTextPathSource, linkedTextPathSourceId } from './text-path-link'
import type { AnimationClip } from './animation'
import { normalizedOverrideInteractions, type Interaction, type PrototypeAction } from './prototype'
import { remapInstanceOverrideExtendedKeys, remapPrototypeExtendedKeys } from './prototype-key-bindings'
import { allActions } from './prototype-logic'
import { resourceLimits } from './resource-budget'

const MAX_ANIMATION_CLIPS = 64
const MAX_MOTION_AUDIO_DOC_CHARS = Math.ceil(resourceLimits().maxMotionAudioBytes / 3) * 4 * 4
const PAGE_SCOPED_NODE_ACTIONS = new Set<PrototypeAction['kind']>([
  'navigate',
  'swap-with',
  'overlay',
  'swap-overlay',
  'scroll-to',
  'set-visibility',
  'media',
])
const ANIMATION_BRIDGE_ACTIONS = new Set<PrototypeAction['kind']>([
  'play-animation',
  'pause-animation',
  'stop-animation',
])

const migrationMessagesByLocale = {
  'zh-CN': {
    animationClipLimit: `动画片段数量已达上限（${MAX_ANIMATION_CLIPS}），无法跨页拆分共享动画片段`,
    audioBudgetExceeded: '文档动效音频超出容量上限，无法跨页拆分含音频的共享动画片段',
  },
  en: {
    animationClipLimit: `Animation clip limit (${MAX_ANIMATION_CLIPS}) reached; cannot split shared animation clip across pages.`,
    audioBudgetExceeded: 'Document motion audio budget exceeded; cannot split shared animation clip with audio across pages.',
  },
} as const

function migrationError(key: keyof (typeof migrationMessagesByLocale)['en'], code: string) {
  const message = migrationMessagesByLocale[interfacePreference.getSnapshot().locale][key]
  return Object.assign(new Error(message), { code })
}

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
  for (const action of allActions(actions)) {
    if (
      (action.kind === 'play-animation' || action.kind === 'pause-animation' || action.kind === 'stop-animation') &&
      action.clipId
    ) {
      const mapped = clipRemap.get(action.clipId)
      if (mapped) action.clipId = mapped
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

function collectSplitAudio(plainClip: AnimationClip): {
  audio: MotionAudioTrack[]
  audioAssets: Record<string, MotionAudioAsset>
  addedChars: number
} | null {
  const sourceAudio = plainClip.motion?.audio
  const sourceAssets = plainClip.motion?.audioAssets
  if (!sourceAudio?.length || !sourceAssets) return null
  const audio: MotionAudioTrack[] = []
  const audioAssets: Record<string, MotionAudioAsset> = {}
  let addedChars = 0
  for (const track of sourceAudio) {
    const asset = Object.hasOwn(sourceAssets, track.assetId) ? sourceAssets[track.assetId] : undefined
    if (!asset) continue
    audio.push(cloneValue(track))
    if (!Object.hasOwn(audioAssets, track.assetId)) {
      audioAssets[track.assetId] = cloneValue(asset)
      addedChars += asset.data.length
    }
  }
  return audio.length && Object.keys(audioAssets).length ? { audio, audioAssets, addedChars } : null
}

function assertCrossPageAnimationBudgets(
  next: DesignDocument,
  targetPage: string,
  nextPages: ReadonlyMap<string, string>,
) {
  const clips = next.animations
  if (!clips?.length) return
  let requiredSplits = 0
  let existingAudioChars = 0
  let addedAudioChars = 0
  for (const clip of clips) {
    for (const asset of Object.values(clip.motion?.audioAssets ?? {})) {
      existingAudioChars += asset.data.length
    }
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
    if (movedCount > 0 && stayingCount > 0) {
      requiredSplits++
      const plainClip = isDraft(clip) ? current(clip) : clip
      const splitAudio = collectSplitAudio(plainClip)
      if (splitAudio) addedAudioChars += splitAudio.addedChars
    }
  }
  if (clips.length + requiredSplits > MAX_ANIMATION_CLIPS) {
    throw migrationError('animationClipLimit', 'animation_clip_limit')
  }
  if (addedAudioChars > 0 && existingAudioChars + addedAudioChars > MAX_MOTION_AUDIO_DOC_CHARS) {
    throw migrationError('audioBudgetExceeded', 'motion_audio_budget_exceeded')
  }
}

function pruneCrossPagePrototypeReferences(
  doc: DesignDocument,
  nextPages: ReadonlyMap<string, string>,
) {
  const clipPages = new Map<string, string>()
  for (const clip of doc.animations ?? []) clipPages.set(clip.id, clip.pageId)

  const pruneActionsForOwner = (ownerPage: string, items: PrototypeAction[]): PrototypeAction[] => {
    let changed = false
    const kept: PrototypeAction[] = []
    for (const action of items) {
      if (PAGE_SCOPED_NODE_ACTIONS.has(action.kind) && action.target) {
        const targetPage = nextPages.get(action.target)
        if (targetPage && targetPage !== ownerPage) {
          changed = true
          continue
        }
      }
      if (action.kind === 'set-variable' && action.targetNodeId) {
        const targetPage = nextPages.get(action.targetNodeId)
        if (targetPage && targetPage !== ownerPage) {
          changed = true
          continue
        }
      }
      if (ANIMATION_BRIDGE_ACTIONS.has(action.kind) && action.clipId) {
        const clipPage = clipPages.get(action.clipId)
        if (clipPage && clipPage !== ownerPage) {
          changed = true
          continue
        }
      }
      if (action.kind !== 'if') {
        kept.push(action)
        continue
      }
      const hadBranches =
        !!action.thenActions?.length ||
        !!action.elseIf?.some(branch => branch.actions.length > 0) ||
        !!action.elseActions?.length
      const thenActions = action.thenActions ? pruneActionsForOwner(ownerPage, action.thenActions) : undefined
      let elseIfChanged = false
      const elseIf = action.elseIf
        ? action.elseIf.flatMap(branch => {
            const nextBranchActions = pruneActionsForOwner(ownerPage, branch.actions)
            if (nextBranchActions !== branch.actions) elseIfChanged = true
            return nextBranchActions.length ? [{ ...branch, actions: nextBranchActions }] : []
          })
        : undefined
      if (action.elseIf && elseIf && elseIf.length !== action.elseIf.length) elseIfChanged = true
      const elseActions = action.elseActions ? pruneActionsForOwner(ownerPage, action.elseActions) : undefined
      const branchChanged = thenActions !== action.thenActions || elseIfChanged || elseActions !== action.elseActions
      if (!branchChanged) {
        kept.push(action)
        continue
      }
      changed = true
      if (hadBranches && !thenActions?.length && !elseIf?.length && !elseActions?.length) continue
      const nextIf: PrototypeAction = {
        ...action,
        ...(thenActions ? { thenActions } : {}),
        ...(elseActions ? { elseActions } : {}),
      }
      if (elseIf?.length) nextIf.elseIf = elseIf
      else delete nextIf.elseIf
      kept.push(nextIf)
    }
    return changed ? kept : items
  }

  const pruneEventsForOwner = (ownerPage: string, events: Interaction[]) => {
    const kept: Interaction[] = []
    const keptIndices: number[] = []
    let changed = false
    events.forEach((event, index) => {
      const actions = pruneActionsForOwner(ownerPage, event.actions)
      const endActions = event.endActions ? pruneActionsForOwner(ownerPage, event.endActions) : undefined
      const prunedAny = actions !== event.actions || endActions !== event.endActions
      if (!prunedAny) {
        keptIndices.push(index)
        kept.push(event)
        return
      }
      changed = true
      if (!actions.length && !endActions?.length) return
      keptIndices.push(index)
      const nextEvent: Interaction = { ...event, actions }
      if (endActions?.length) nextEvent.endActions = endActions
      else delete nextEvent.endActions
      kept.push(nextEvent)
    })
    return { kept: changed ? kept : events, keptIndices, changed }
  }

  const interactions = doc.prototype?.interactions
  if (interactions) {
    for (const [nodeId, events] of Object.entries(interactions)) {
      const ownerPage = nextPages.get(nodeId)
      if (!ownerPage || !events.length) continue
      const { kept, keptIndices, changed } = pruneEventsForOwner(ownerPage, events)
      if (!changed) continue
      if (kept.length) interactions[nodeId] = kept
      else delete interactions[nodeId]
      if (keptIndices.length !== events.length) remapPrototypeExtendedKeys(doc, nodeId, keptIndices)
    }
  }

  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    const ownerPage = nextPages.get(nodeId)
    if (!ownerPage || !node.instance?.overrides) continue
    for (const [overrideKey, fields] of Object.entries(node.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields as Record<string, unknown>)
      if (!events?.length) continue
      const { kept, keptIndices, changed } = pruneEventsForOwner(ownerPage, events)
      if (!changed) continue
      fields.prototypeInteractions = kept
      if (keptIndices.length !== events.length) {
        remapInstanceOverrideExtendedKeys(doc, nodeId, overrideKey, keptIndices)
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
      // wholesale so its ID, keyframes, motion tracks, and target-page
      // play-animation triggers stay intact.
      clip.pageId = targetPage
      continue
    }

    // Partial cross-page move: split moved tracks into a companion clip on
    // targetPage while keeping staying tracks on the original page clip.
    if (clips.length + appended.length >= MAX_ANIMATION_CLIPS) {
      throw migrationError('animationClipLimit', 'animation_clip_limit')
    }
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

    const splitAudio = collectSplitAudio(plainClip)
    const splitMotion = movedTrims.length || movedTextAnims.length || splitAudio
      ? {
          ...(movedTrims.length ? { pathTrims: cloneValue(movedTrims) } : {}),
          ...(movedTextAnims.length ? { textAnimations: cloneValue(movedTextAnims) } : {}),
          ...(splitAudio ? { audio: splitAudio.audio, audioAssets: splitAudio.audioAssets } : {}),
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
 * migrate or split `doc.animations` clips, and prune cross-page prototype links. */
export function migrateCrossPageReparent(
  before: DesignDocument,
  next: DesignDocument,
  beforeParents: ParentMap,
  roots: readonly string[],
  parent: string,
) {
  const nextPages = nodePages(next)
  const targetPage = nextPages.get(parent) ?? (next.pages.some(p => p.id === parent) ? parent : undefined)
  // Preflight clip and audio capacity before mutating any graph or animation state.
  if (targetPage) assertCrossPageAnimationBudgets(next, targetPage, nextPages)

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

  if (!targetPage) {
    pruneCrossPagePrototypeReferences(next, nextPages)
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
  pruneCrossPagePrototypeReferences(next, nextPages)
  clearCrossPageAnimationPatternSources(next, nextPages)
}
