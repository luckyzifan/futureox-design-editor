import { ANIMATION_PROPERTY_CHANNELS, assertUnlockedAnimationEdits, extractPropertyValue, recordPropertyKeyframe,
  semanticTrackKeyframes, type Easing } from './animation'
import { equalValue, produceDocumentDraft } from './document-patch'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument } from './model'
import { motionReadOnly } from './motion-editing'

// Session-only UI state. Opening a file or playing its animation cannot enable recording.
type Target = { session: number; page: string; clipId: string; time: number; easing: Easing }
const targets = new WeakMap<Editor, Target>()

export function armAutoKeyframe(editor: Editor, clipId: string, time: number, easing: Easing) {
  const target = { session: editor.sessionGeneration, page: editor.state.page, clipId, time, easing }
  targets.set(editor, target)
  return () => { if (targets.get(editor) === target) targets.delete(editor) }
}

// Called once at the history boundary, never for intermediate pointer samples.
// Capture only selected layers already in this clip. A new channel inherits the
// original pose keys, otherwise its first sample would override the entire clip.
export function withAutoKeyframes(editor: Editor, before: { doc: DesignDocument; page: string; selection: string[] },
  after: DesignDocument): DesignDocument {
  const target = targets.get(editor)
  if (!target || target.session !== editor.sessionGeneration || target.page !== before.page ||
      before.doc.id !== after.id || motionReadOnly(editor, target.page, after)) return after
  const { clipId, time, easing } = target
  const clip = after.animations?.find(c => c.id === clipId && c.pageId === target.page)
  if (!clip || !Number.isFinite(time) || time < 0 || time > clip.durationMs) return after
  const selected = new Set(before.selection)
  const changes = clip.tracks.flatMap(track => {
    const id = track.nodeId
    if (!selected.has(id)) return []
    const oldNode = before.doc.nodes[id], node = after.nodes[id]
    if (!oldNode || !node || oldNode === node || oldNode.kind !== node.kind ||
        isEffectivelyLocked(after, id, editor.parentMap(after))) return []
    return ANIMATION_PROPERTY_CHANNELS
      .filter(channel => !equalValue(extractPropertyValue(oldNode, channel), extractPropertyValue(node, channel)))
      .map(channel => ({ id, channel, track }))
  })
  if (!changes.length) return after
  const keyed = produceDocumentDraft(after, draft => {
    const current = draft.animations?.find(c => c.id === clipId && c.pageId === target.page)
    if (!current) throw new Error('动画已变化')
    for (const { id, channel, track } of changes) {
      if (!track.properties?.[channel]?.length) {
        const row = current.tracks.find(t => t.nodeId === id)
        if (!row) throw new Error('动画轨道已变化')
        row.properties = { ...row.properties, [channel]: semanticTrackKeyframes(track).map(key => ({
          timeMs: key.timeMs, easing: structuredClone(key.easing), value: extractPropertyValue(key.value, channel),
        })) }
      }
      recordPropertyKeyframe(draft, current, [id], channel, time, easing)
    }
  })
  assertUnlockedAnimationEdits(before.doc, keyed)
  return keyed
}
