import {
  ANIMATION_PROPERTY_CHANNELS, duplicateKeyframeAt, movePropertyKeyframeTime, moveTrackKeyframeTime,
  removePropertyKeyframeAt, removeTrackKeyframeAt, semanticTrackKeyframes, setKeyframeEasing,
  type AnimationClip, type AnimationPropertyChannel, type AnimationTrack, type Easing,
} from './animation'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { changeMotion, motionReadOnly } from './motion-editing'

export type SelectedKeyframe = {
  nodeId: string
  timeMs: number
  channel?: AnimationPropertyChannel
}

export function keyId(key: SelectedKeyframe) {
  return JSON.stringify([key.nodeId, key.channel, key.timeMs])
}

// Composite samples used by the renderer are not editable keyframes.
function lane(track: AnimationTrack, channel?: AnimationPropertyChannel): readonly { timeMs: number }[] {
  return channel ? track.properties?.[channel] ?? [] : semanticTrackKeyframes(track)
}

export function trackKeys(track: AnimationTrack, channel?: AnimationPropertyChannel) {
  const keys: SelectedKeyframe[] = []
  const append = (ch?: AnimationPropertyChannel) => {
    for (const { timeMs } of lane(track, ch)) keys.push({ nodeId: track.nodeId, channel: ch, timeMs })
  }
  append(channel)
  if (!channel) ANIMATION_PROPERTY_CHANNELS.forEach(append)
  return keys
}

// Intersect the travel limits of every selected run. Ignore neighbours moving
// together, but never cross or overwrite the next stationary key in that lane.
export function keyframeDragLimits(clip: AnimationClip, selection: readonly SelectedKeyframe[]) {
  const ids = new Set(selection.map(keyId))
  let min = -clip.durationMs, max = clip.durationMs
  const stationary = new Set<number>()
  for (const track of clip.tracks) {
    for (const channel of [undefined, ...ANIMATION_PROPERTY_CHANNELS]) {
      const keys = lane(track, channel)
      let previousFixed: number | undefined
      let previousMoving: number | undefined
      for (const { timeMs } of keys) {
        const moving = ids.has(keyId({ nodeId: track.nodeId, channel, timeMs }))
        if (moving) {
          min = Math.max(min, -timeMs)
          max = Math.min(max, clip.durationMs - timeMs)
          if (previousFixed !== undefined) min = Math.max(min, Math.min(0, previousFixed + 1 - timeMs))
          previousMoving = timeMs
        } else {
          if (previousMoving !== undefined) max = Math.min(max, Math.max(0, timeMs - 1 - previousMoving))
          previousFixed = timeMs
          previousMoving = undefined
          stationary.add(timeMs)
        }
      }
    }
  }
  return { min, max, stationary }
}

// Removing the last whole-pose key removes the track and all its channels.
// Never silently discard subtracks outside the selection.
export function wouldDropChannels(clip: AnimationClip, keys: readonly SelectedKeyframe[]) {
  const selected = new Set(keys.map(keyId))
  return clip.tracks.some(track => track.properties &&
    lane(track).every(k => selected.has(keyId({ nodeId: track.nodeId, timeMs: k.timeMs }))) &&
    trackKeys(track).some(k => k.channel && !selected.has(keyId(k))))
}

// Use one free offset for the entire selection so duplication preserves spacing.
export function duplicateOffset(clip: AnimationClip, keys: readonly SelectedKeyframe[]) {
  const tracks = new Map(clip.tracks.map(track => [track.nodeId, track]))
  const occupied = new Set(clip.tracks.flatMap(track => trackKeys(track).map(keyId)))
  const step = Math.max(1, Math.min(100, Math.round(clip.durationMs / 10)))
  for (let n = step; n > 0; n--) {
    for (const delta of [n, -n]) {
      if (keys.every(key => {
        const timeMs = key.timeMs + delta
        return tracks.has(key.nodeId) && timeMs >= 0 && timeMs <= clip.durationMs &&
          !occupied.has(keyId({ ...key, timeMs }))
      })) return delta
    }
  }
  return null
}

type KeyEdit = { move: number } | { easing: Easing } | { duplicate: number } | 'delete'

export function editTimelineKeys(editor: Editor, clip: AnimationClip, keys: readonly SelectedKeyframe[], edit: KeyEdit) {
  const doc = editor.state.doc
  if (!keys.length || motionReadOnly(editor, clip.pageId) || !doc.animations?.includes(clip)) return false
  if (edit === 'delete' && wouldDropChannels(clip, keys)) return false
  if (edit !== 'delete' && 'duplicate' in edit && !Number.isFinite(edit.duplicate)) return false
  const parents = editor.parentMap(doc)
  const tracks = new Map(clip.tracks.map(t => [t.nodeId, t]))
  const seen = new Set<string>()
  for (const key of keys) {
    const track = tracks.get(key.nodeId)
    if (!track || isEffectivelyLocked(doc, key.nodeId, parents) || seen.has(keyId(key)) ||
        !lane(track, key.channel).some(k => k.timeMs === key.timeMs)) return false
    seen.add(keyId(key))
  }
  const delta = edit !== 'delete' && 'move' in edit ? edit.move : undefined
  if (delta !== undefined) {
    const { min, max } = keyframeDragLimits(clip, keys)
    if (!delta || !Number.isFinite(delta) || delta < min || delta > max) return false
  }
  // Delete property keys before deleting a whole row. For translation start
  // with the leading key so an adjacent selection can occupy its old times.
  const ordered = [...keys].sort((a, b) => Number(!!b.channel) - Number(!!a.channel) ||
    (delta && delta < 0 ? a.timeMs - b.timeMs : b.timeMs - a.timeMs))
  const label = edit === 'delete' ? '删除关键帧' : 'duplicate' in edit ? '复制关键帧' : delta !== undefined ? '移动关键帧' : '修改关键帧缓动'
  return changeMotion(editor, clip.pageId, label, draft => {
    const current = draft.animations?.find(c => c.id === clip.id && c.pageId === clip.pageId)
    if (!current) throw new Error('动画已变化')
    const targets = new Map(current.tracks.map(t => [t.nodeId, t]))
    for (const key of ordered) {
      const { nodeId, channel, timeMs } = key
      const track = targets.get(nodeId)
      if (!track) throw new Error('动画轨道已变化')
      const index = lane(track, channel).findIndex(k => k.timeMs === timeMs)
      const duration = current.durationMs
      if (index < 0) throw new Error('关键帧已变化')
      if (edit !== 'delete' && 'easing' in edit) {
        if (!setKeyframeEasing(current, nodeId, timeMs, edit.easing, channel, draft)) throw new Error('关键帧已变化')
        continue
      }
      if (edit !== 'delete' && 'duplicate' in edit) {
        if (duplicateKeyframeAt(track, index, duration, channel, draft, timeMs + edit.duplicate) === null) {
          throw new Error('关键帧时间冲突')
        }
        continue
      }
      const ok = edit === 'delete'
        ? channel ? removePropertyKeyframeAt(track, channel, index, duration, draft)
          : removeTrackKeyframeAt(track, index, duration, draft)
        : channel ? movePropertyKeyframeTime(track, channel, index, timeMs + edit.move, duration, draft)
          : moveTrackKeyframeTime(track, index, timeMs + edit.move, duration, draft)
      if (!ok) throw new Error('关键帧已变化')
    }
  }).status === 'committed'
}
