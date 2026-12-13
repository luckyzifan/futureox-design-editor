import { cloneValue } from './draft'
import { current, isDraft } from 'immer'
import { hasAnimatedLayoutSpacing, LAYOUT_SPACING_SCHEMA, uid, type DesignDocument, type DesignNode } from './model'
import { supportsPathTrim, type MotionTracks } from './motion-tracks'
export type Easing =
  | { kind: 'linear' | 'hold' }
  | { kind: 'named'; name: NamedEasing }
  | { kind: 'cubic'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'spring'; mass: number; stiffness: number; damping: number; velocity: number }
export type NamedEasing = `ease-${'in' | 'out' | 'in-out'}-${'sine' | 'quad' | 'cubic' | 'quart' | 'quint' | 'expo' | 'circ'}`
export type Pose = Pick<
  DesignNode,
  | 'kind'
  | 'transform'
  | 'width'
  | 'height'
  | 'opacity'
  | 'radii'
  | 'smoothing'
  | 'fills'
  | 'strokes'
  | 'effects'
  | 'network'
  | 'vectorGeometry'
  | 'arc'
  | 'cornerRadius'
> & { layoutGap?: number }
export type Keyframe = { timeMs: number; value: Pose; easing: Easing }
export type AnimationTrack = { nodeId: string; keyframes: Keyframe[]; rotationTurns: number }
export type AnimationClip = {
  id: string
  name: string
  pageId: string
  durationMs: number
  delayMs: number
  repeat: 'once' | 'loop' | 'alternate'
  tracks: AnimationTrack[]
  motion?: MotionTracks
}
export type AnimationSample = { clipId: string; timeMs: number }
export const easeInOut: Easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
export const spring: Easing = { kind: 'spring', mass: 1, stiffness: 170, damping: 18, velocity: 0 }
export function pose(n: DesignNode): Pose {
  // recordKeyframe runs inside editor.change and receives an immer draft;
  // unwrap it first because structuredClone cannot clone draft proxies.
  const source = isDraft(n) ? (current(n) as DesignNode) : n
  const {
    kind,
    transform,
    width,
    height,
    opacity,
    radii,
    smoothing,
    fills,
    strokes,
    effects,
    network,
  } = source
  const layoutGap = source.layout && source.layout.mode !== 'none' ? source.layout.gap : undefined
  return cloneValue({
    kind,
    transform,
    width,
    height,
    opacity,
    radii,
    smoothing,
    fills,
    strokes,
    effects,
    ...(network ? { network } : {}),
    ...(source.vectorGeometry?{vectorGeometry:source.vectorGeometry}:{}),
    ...(source.arc ? { arc: source.arc } : {}),
    ...(source.cornerRadius ? { cornerRadius: source.cornerRadius } : {}),
    ...(layoutGap !== undefined ? { layoutGap } : {}),
  })
}
export function promoteLayoutSpacingSchema(doc: DesignDocument) {
  if (doc.schemaVersion < LAYOUT_SPACING_SCHEMA && hasAnimatedLayoutSpacing(doc))
    doc.schemaVersion = LAYOUT_SPACING_SCHEMA
}
function subtree(doc: DesignDocument, roots: string[], descendants = true) {
  const seen = new Set<string>(),
    pending = [...roots]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    const n = doc.nodes[id]
    if (!n) throw new Error('动画图层不存在')
    seen.add(id)
    if (descendants) pending.push(...n.children)
  }
  if (!seen.size || seen.size > 1024) throw new Error('动画最多支持 1024 条轨道；整体移动画板时可关闭“包含子图层轨道”')
  return [...seen]
}
export function createClip(
  doc: DesignDocument,
  pageId: string,
  selection: string[],
  descendants = true,
  locale?: 'zh-CN' | 'en',
): AnimationClip {
  return {
    id: uid(),
    name: `${locale === 'en' ? 'Animation' : '动画'} ${(doc.animations?.length || 0) + 1}`,
    pageId,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: subtree(doc, selection, descendants).map((nodeId) => ({
      nodeId,
      rotationTurns: 0,
      keyframes: [0, 1000].map((timeMs) => ({
        timeMs,
        value: pose(doc.nodes[nodeId]),
        easing: cloneValue(easeInOut),
      })),
    })),
  }
}
export function recordKeyframe(
  doc: DesignDocument,
  clip: AnimationClip,
  selection: string[],
  timeMs: number,
  easing: Easing,
  descendants = true,
) {
  if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > clip.durationMs)
    throw new Error('关键帧时间超出动画长度')
  for (const nodeId of subtree(doc, selection, descendants)) {
    let track = clip.tracks.find((t) => t.nodeId === nodeId)
    if (!track) {
      track = {
        nodeId,
        rotationTurns: 0,
        keyframes: [{ timeMs: 0, value: pose(doc.nodes[nodeId]), easing: cloneValue(easing) }],
      }
      clip.tracks.push(track)
    }
    const key = { timeMs, value: pose(doc.nodes[nodeId]), easing: cloneValue(easing) },
      at = track.keyframes.findIndex((k) => k.timeMs === timeMs)
    if (at < 0) track.keyframes.push(key)
    else track.keyframes[at] = key
    track.keyframes.sort((a, b) => a.timeMs - b.timeMs)
  }
  promoteLayoutSpacingSchema(doc)
}
// --- Timeline helpers (pure; shared between the panel UI and tests) ---
/** Snap granularity for keyframe drags and timeline clicks, in milliseconds. */
export const TIMELINE_SNAP_MS = 10
/** Maps a keyframe time to its 0–1 ratio on the timeline lane, clamped. */
export function timelineRatio(timeMs: number, durationMs: number): number {
  if (!Number.isFinite(timeMs) || !(durationMs > 0)) return 0
  return Math.min(Math.max(timeMs, 0), durationMs) / durationMs
}
/** Converts a lane pixel offset into a clamped keyframe time snapped to 10ms. */
export function timelineTimeAt(
  offsetPx: number,
  laneWidthPx: number,
  durationMs: number,
): number {
  if (!(laneWidthPx > 0) || !(durationMs > 0)) return 0
  const raw = (offsetPx / laneWidthPx) * durationMs
  const clamped = Math.min(Math.max(Number.isFinite(raw) ? raw : 0, 0), durationMs)
  return Math.round(clamped / TIMELINE_SNAP_MS) * TIMELINE_SNAP_MS
}
/**
 * Moves one keyframe to a new time and keeps the array sorted. The kernel
 * validator requires strictly increasing keyframe times, so a move landing
 * exactly on a neighbor's time is rejected (input returned unchanged); ties
 * therefore stay out of the document and any pre-existing equal times keep
 * their original order (stable sort with an index tie-break).
 */
export function moveKeyframeTime(
  keyframes: Keyframe[],
  index: number,
  timeMs: number,
): Keyframe[] {
  if (index < 0 || index >= keyframes.length) return keyframes
  if (keyframes.some((k, i) => i !== index && k.timeMs === timeMs)) return keyframes
  return keyframes
    .map((k, i) => (i === index ? { ...k, timeMs } : k))
    .map((k, i) => ({ k, i }))
    .sort((a, b) => a.k.timeMs - b.k.timeMs || a.i - b.i)
    .map(({ k }) => k)
}
/**
 * Clamps a drag target between the neighboring keyframes (preferring one snap
 * slot away when room permits) so the moved time stays non-negative and
 * strictly inside `(previous, next)`, preserving the kernel's unique strictly
 * increasing timestamp contract even when adjacent keyframes are <20ms apart.
 */
export function clampKeyframeTime(
  keyframes: Keyframe[],
  index: number,
  timeMs: number,
  durationMs?: number,
): number {
  const previous = keyframes[index - 1]?.timeMs
  const next = keyframes[index + 1]?.timeMs
  const current = keyframes[index]?.timeMs
  const maxBound = durationMs !== undefined && Number.isFinite(durationMs) ? Math.max(0, durationMs) : Infinity
  const raw = Number.isFinite(timeMs) ? timeMs : (current ?? 0)
  let lo: number
  let hi: number
  if (previous !== undefined && next !== undefined) {
    const span = next - previous
    if (span <= 0) return Math.max(0, Math.min(maxBound, current ?? Math.max(0, previous)))
    if (span >= TIMELINE_SNAP_MS * 2) {
      lo = previous + TIMELINE_SNAP_MS
      hi = next - TIMELINE_SNAP_MS
    } else if (span >= 2) {
      lo = previous + 1
      hi = next - 1
    } else {
      const margin = span * 0.25
      lo = previous + margin
      hi = next - margin
    }
    lo = Math.max(0, lo)
    hi = Math.min(maxBound, hi)
    if (lo > hi) {
      const mid = (previous + next) * 0.5
      return Math.max(0, Math.min(maxBound, current !== undefined && current > previous && current < next ? current : mid))
    }
    return Math.min(Math.max(raw, lo), hi)
  }
  if (previous !== undefined) {
    hi = maxBound
    const span = hi - previous
    if (span <= 0) return Math.max(0, Math.min(maxBound, current ?? previous))
    if (span >= TIMELINE_SNAP_MS) lo = previous + TIMELINE_SNAP_MS
    else if (span >= 1) lo = previous + 1
    else lo = previous + span * 0.5
    lo = Math.max(0, lo)
    return Math.min(Math.max(raw, lo), hi)
  }
  if (next !== undefined) {
    lo = 0
    if (next <= 0) return 0
    if (next >= TIMELINE_SNAP_MS) hi = next - TIMELINE_SNAP_MS
    else if (next >= 1) hi = next - 1
    else hi = next * 0.5
    hi = Math.max(0, Math.min(maxBound, hi))
    return Math.min(Math.max(raw, lo), hi)
  }
  return Math.min(Math.max(raw, 0), maxBound)
}
/** Removes one keyframe by index, returning the remaining sorted array. */
export function removeKeyframeAt(keyframes: Keyframe[], index: number): Keyframe[] {
  if (index < 0 || index >= keyframes.length) return keyframes
  return keyframes.filter((_, i) => i !== index)
}
/**
 * Ruler step for the timeline: one mark per second whenever the clip is long
 * enough, subdivided for short clips and grown for long ones so the ruler
 * always shows between 3 and 12 labels.
 */
export function timelineTickStepMs(durationMs: number): number {
  if (!(durationMs > 0)) return 1000
  for (const s of [1000, 2000, 5000, 10000, 15000, 30000, 60000])
    if (durationMs / s >= 3 && durationMs / s <= 12) return s
  for (const s of [500, 250, 100]) if (durationMs / s >= 3) return s
  return 100
}
/** Formats a ruler tick label, in seconds with trailing zeros trimmed. */
export function timelineTickLabel(ms: number, stepMs: number): string {
  if (stepMs >= 1000) return `${ms / 1000}s`
  const digits = stepMs === 250 ? 2 : stepMs === 100 ? 1 : 1
  return `${(ms / 1000).toFixed(digits).replace(/\.?0+$/, '')}s`
}
export function pruneAnimations(doc: DesignDocument) {
  if (!doc.animations) return
  doc.animations = doc.animations.filter((clip) => {
    const page = doc.pages.find((p) => p.id === clip.pageId)
    if (!page) return false
    const allowed = new Set<string>(),
      pending = [...page.children]
    while (pending.length) {
      const id = pending.pop()!
      if (allowed.has(id)) continue
      allowed.add(id)
      pending.push(...(doc.nodes[id]?.children || []))
    }
    clip.tracks = clip.tracks.filter(
      (t) =>
        allowed.has(t.nodeId) &&
        doc.nodes[t.nodeId] &&
        t.keyframes.every((k) => k.value.kind === doc.nodes[t.nodeId].kind),
    )
    if (clip.motion?.pathTrims) {
      clip.motion.pathTrims = clip.motion.pathTrims.filter(
        (track) =>
          allowed.has(track.nodeId) &&
          supportsPathTrim(doc.nodes[track.nodeId], clip.tracks.find((t) => t.nodeId === track.nodeId)) &&
          ((track.start?.length ?? 0) > 0 || (track.end?.length ?? 0) > 0),
      )
      if (!clip.motion.pathTrims.length) delete clip.motion.pathTrims
    }
    if (clip.motion?.textAnimations) {
      clip.motion.textAnimations = clip.motion.textAnimations.filter(
        (track) =>
          allowed.has(track.nodeId) &&
          doc.nodes[track.nodeId]?.kind === 'text' &&
          track.effects.length > 0,
      )
      if (!clip.motion.textAnimations.length) delete clip.motion.textAnimations
    }
    if (clip.motion) {
      if (!clip.motion.audio?.length) {
        delete clip.motion.audio
        delete clip.motion.audioAssets
      }
      if (!clip.motion.pathTrims?.length && !clip.motion.textAnimations?.length && !clip.motion.audio?.length) {
        delete clip.motion
      }
    }
    const hasMotion = !!(
      clip.motion?.pathTrims?.length ||
      clip.motion?.textAnimations?.length ||
      clip.motion?.audio?.length
    )
    return clip.tracks.length > 0 || hasMotion
  })
}
// Playback uses elapsed time, never accumulated frame deltas. Hidden tabs pause
// at their current position; rendering coalesces frames independently.
export class PlaybackClock {
  private anchor = 0
  private offset = 0
  private running = false
  private rate = 1
  value(now: number) {
    return this.offset + (this.running ? (now - this.anchor) * this.rate : 0)
  }
  play(now: number) {
    if (!this.running) {
      this.anchor = now
      this.running = true
    }
  }
  pause(now: number) {
    this.offset = this.value(now)
    this.running = false
  }
  seek(time: number, now: number) {
    if (!Number.isFinite(time) || time < 0) throw new Error('Invalid playback time')
    this.offset = time
    this.anchor = now
  }
  speed(rate: number, now: number) {
    if (!Number.isFinite(rate) || rate <= 0 || rate > 4) throw new Error('Invalid playback speed')
    this.seek(this.value(now), now)
    this.rate = rate
  }
}
