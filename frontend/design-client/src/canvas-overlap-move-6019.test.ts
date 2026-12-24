import { expect, test } from 'vitest'
import { blank, node } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { allParents, worldMatrix } from './geometry'

for (const mode of ['sketch', 'figma'] as const) for (const scenario of ['overlap', 'enter', 'forced', 'unrelated-layer', 'leave-parent'] as const) {
  test(`#6019 ${mode} ${scenario} gesture membership`, () => {
    interfacePreference.set({ uiMode: mode })
    const doc = blank('Overlapping frame move')
    const parent = node('frame', 0, 0, 500, 500)
    const back = node('frame', 100, 100, 600, 300)
    back.opacity = .08
    parent.clip = false
    const isGroup = scenario !== 'unrelated-layer'
    const group = node(isGroup ? 'group' : 'rectangle', scenario === 'enter' ? 20 : 140, 140, 50, 50)
    const leaf = node('rectangle', 0, 0, 50, 50)
    if (isGroup) group.children = [leaf.id]
    parent.children = [back.id, group.id]
    doc.nodes = Object.fromEntries([parent, back, group, ...(isGroup ? [leaf] : [])].map(n => [n.id, n]))
    doc.pages[0].children = [parent.id]
    const editor = new Editor(doc)
    try {
      const initial = editor.state.doc
      editor.select([group.id])
      const startPoint = { x: group.transform[4] + 25, y: 165 }
      const point = { x: scenario === 'leave-parent' ? 560 : 180, y: 170 }
      const force = scenario === 'forced'
      const wanted = mode === 'sketch' && scenario === 'overlap' ? parent.id : back.id
      editor.begin('move')
      const next = [...group.transform] as typeof group.transform
      next[4] += point.x - startPoint.x; next[5] += point.y - startPoint.y
      const move = {ids:[group.id], point, force, preserveParent:false, startPoint}
      editor.preview({[group.id]:{transform:next}}, move)
      expect(allParents(editor.state.doc).get(group.id)).toBe(wanted)
      editor.finishCanvasMove(point, force, false, false, false, startPoint)
      editor.commit()
      expect(allParents(editor.state.doc).get(group.id)).toBe(wanted)
      const world = worldMatrix(editor.state.doc, group.id)
      expect(world[4]).toBeCloseTo(next[4], 8)
      expect(world[5]).toBeCloseTo(next[5], 8)
      const after = editor.state.doc
      editor.undo(); expect(editor.state.doc).toEqual(initial)
      editor.redo(); expect(editor.state.doc).toEqual(after)
    } finally { editor.dispose(); interfacePreference.reset() }
  })
}

test('#6019 without a final preview receipt, release preserves the overlapping parent', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Overlapping final release')
  const parent = node('frame', 0, 0, 400, 400)
  const sibling = node('frame', 50, 50, 300, 300)
  const group = node('group', 100, 100, 60, 60)
  const leaf = node('rectangle', 0, 0, 60, 60)
  group.children = [leaf.id]
  parent.children = [sibling.id, group.id]
  doc.nodes = Object.fromEntries([parent, sibling, group, leaf].map(n => [n.id, n]))
  doc.pages[0].children = [parent.id]
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    editor.select([group.id])
    editor.begin('move')
    editor.preview({ [group.id]: { transform: [1, 0, 0, 1, 102, 101] } })
    editor.finishCanvasMove({ x: 132, y: 131 }, false, false, false, false, { x: 130, y: 130 })
    editor.commit()
    expect(allParents(editor.state.doc).get(group.id)).toBe(parent.id)
    expect(worldMatrix(editor.state.doc, group.id)).toEqual([1, 0, 0, 1, 102, 101])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose(); interfacePreference.reset() }
})
