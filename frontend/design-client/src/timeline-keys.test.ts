import { afterEach, expect, test } from 'vitest'
import { createClip, recordKeyframe, recordPropertyKeyframe, semanticTrackKeyframes } from './animation'
import { snapTimelineTime } from './use-timeline-grid'
import { Editor } from './engine'
import { blank, node } from './model'
import { duplicateOffset, editTimelineKeys, keyframeDragLimits, trackKeys, wouldDropChannels } from './timeline-keys'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function fixture() {
  const doc = blank()
  const shapes = [node('rectangle', 0, 0, 90, 80), node('ellipse', 200, 10, 40, 40)]
  const ids = shapes.map(s => s.id)
  for (const shape of shapes) doc.nodes[shape.id] = shape
  doc.pages[0].children = ids
  const clip = createClip(doc, doc.pages[0].id, ids)
  doc.animations = [clip]
  recordKeyframe(doc, clip, ids, 250, { kind: 'linear' })
  recordKeyframe(doc, clip, [ids[0]], 350, { kind: 'linear' })
  recordPropertyKeyframe(doc, clip, [ids[1]], 'opacity', 450, { kind: 'linear' }, false)
  const editor = new Editor(doc)
  editors.push(editor)
  const current = () => editor.state.doc.animations![0]
  const first = { nodeId: ids[0], timeMs: 250 }
  const sibling = { nodeId: ids[0], timeMs: 350 }
  const opacity = { nodeId: ids[1], timeMs: 450, channel: 'opacity' as const }
  const byId = () => ids.map(id => current().tracks.find(track => track.nodeId === id)!)
  const times = () => byId().map(track => semanticTrackKeyframes(track).map(k => k.timeMs))
  const channel = () => byId()[1].properties?.opacity
  return { editor, current, byId, first, sibling, opacity, times, channel }
}

test('one drag moves adjacent poses and a property channel in one undo step', () => {
  const { editor, current, first, sibling, opacity, times, channel } = fixture()
  const keys = [first, sibling, opacity]
  const start = structuredClone(current())
  const limits = keyframeDragLimits(current(), keys)
  expect(limits.min).toBe(-249)
  expect(limits.max).toBe(550)
  expect(editTimelineKeys(editor, current(), keys, { move: 100 })).toBe(true)
  expect(times()).toEqual([[0, 350, 450, 1000], [0, 250, 1000]])
  expect(channel()?.at(-1)?.timeMs).toBe(550)
  editor.undo()
  expect(current()).toEqual(start)
  editor.redo()
  expect(channel()?.at(-1)?.timeMs).toBe(550)
  expect(editTimelineKeys(editor, current(), keys.map(k => ({ ...k, timeMs: k.timeMs + 100 })), { move: -100 })).toBe(true)
  expect(current()).toEqual(start)
})

test('stale, missing, repeated, locked and read-only keys never partially change a clip', () => {
  const { editor, current, first, sibling, opacity } = fixture()
  const keys = [first, opacity]
  const original = current()
  const start = structuredClone(original)
  expect(editTimelineKeys(editor, original, [first, first], 'delete')).toBe(false)
  expect(editTimelineKeys(editor, original, [first, { ...opacity, timeMs: 300 }], 'delete')).toBe(false)
  for (const move of [NaN, 0, -250, 100, 150]) {
    expect(editTimelineKeys(editor, original, keys, { move })).toBe(false)
  }
  editor.setMutationRestriction('read-only')
  expect(editTimelineKeys(editor, current(), keys, 'delete')).toBe(false)
  editor.setMutationRestriction()
  editor.change('lock', draft => { draft.nodes[opacity.nodeId].locked = true })
  expect(editTimelineKeys(editor, current(), keys, { easing: { kind: 'hold' } })).toBe(false)
  expect(current()).toEqual(start)
  const stale = current()
  expect(editTimelineKeys(editor, current(), [sibling], 'delete')).toBe(true)
  expect(editTimelineKeys(editor, stale, [first], 'delete')).toBe(false)
})

test('track selection excludes baked samples and protects unselected channels on delete', () => {
  const { editor, current, byId, opacity, channel } = fixture()
  const track = byId()[1]
  const all = trackKeys(track)
  const poses = all.filter(k => !k.channel)
  expect(poses.map(k => k.timeMs)).toEqual([0, 250, 1000])
  expect(trackKeys(track, 'opacity')).toContainEqual(opacity)
  expect(wouldDropChannels(current(), poses)).toBe(true)
  expect(editTimelineKeys(editor, current(), poses, 'delete')).toBe(false)
  expect(channel()?.at(-1)?.timeMs).toBe(450)
  expect(editTimelineKeys(editor, current(), all, 'delete')).toBe(true)
  expect(current().tracks).toHaveLength(1)
  editor.undo()
  expect(byId()[1]).toEqual(track)
})

test('duplicate, ease and delete mixed keys preserve relative timing and undo separately', () => {
  const { editor, current, byId, first, opacity, times, channel } = fixture()
  const selected = [first, opacity]
  const offset = duplicateOffset(current(), selected)
  expect(offset).toBe(-100)
  expect(editTimelineKeys(editor, current(), selected, { duplicate: offset! })).toBe(true)
  const copies = selected.map(k => ({ ...k, timeMs: k.timeMs + offset! }))
  expect(times()[0]).toContain(150)
  expect(editTimelineKeys(editor, current(), copies, { easing: { kind: 'hold' } })).toBe(true)
  expect(channel()?.find(k => k.timeMs === 350)?.easing.kind).toBe('hold')
  expect(semanticTrackKeyframes(byId()[0])[1].easing.kind).toBe('hold')
  expect(editTimelineKeys(editor, current(), copies, 'delete')).toBe(true)
  expect(times()[0]).not.toContain(150)
  editor.undo()
  expect(channel()?.find(k => k.timeMs === 350)?.easing.kind).toBe('hold')
})

test('grid snaps at absolute time without drift and keeps a partial last frame reachable', () => {
  expect(snapTimelineTime(236, 1000, 100)).toBe(200)
  expect(snapTimelineTime(236, 1000, 0)).toBe(236)
  expect(snapTimelineTime(2501, 5000, 1000 / 24)).toBe(2500)
  expect(snapTimelineTime(999, 1000, 300)).toBe(1000)
  expect(snapTimelineTime(-6, 1000, 10)).toBe(0)
})
