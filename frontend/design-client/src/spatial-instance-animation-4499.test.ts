import { expect, test } from 'vitest'
import { createClip } from './animation'
import { Editor } from './engine'
import { blank, node } from './model'

test('removing the last spatial layer keeps schema 24 while animated spatial poses remain', () => {
  const doc = blank('Animated spatial schema')
  doc.schemaVersion = 24
  const frame = node('frame', 0, 0, 160, 120)
  frame.spatial = {
    pose: {
      rotateX: 0, rotateY: 20, rotateZ: 0, depth: 0, origin: [0.5, 0.5],
      backfaceVisible: true, visible: true,
    },
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const clip = createClip(doc, doc.pages[0].id, [frame.id], false)
  expect(clip.tracks[0].keyframes[0].value.spatial?.rotateY).toBe(20)
  doc.animations = [clip]
  const editor = new Editor(doc)
  try {
    const removed = editor.change('删除 3D 效果', (draft) => {
      delete draft.nodes[frame.id].spatial
    })
    expect(removed.status, removed.status === 'rejected' ? removed.message : '').toBe('committed')
    expect(editor.authoredDocument.schemaVersion).toBe(24)
    expect(editor.state.doc.schemaVersion).toBe(24)
    expect(editor.state.doc.nodes[frame.id].spatial).toBeUndefined()
    const cleared = editor.change('删除动画', (draft) => {
      draft.animations = []
    })
    expect(cleared.status, cleared.status === 'rejected' ? cleared.message : '').toBe('committed')
    expect(editor.authoredDocument.schemaVersion).toBe(23)
  } finally {
    editor.dispose()
  }
})
