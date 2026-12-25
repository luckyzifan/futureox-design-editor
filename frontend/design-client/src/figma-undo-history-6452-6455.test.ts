import { expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, validateDocument, type DesignDocument, type Matrix } from './model'

const VECTOR_ID = '68728672-e490-443d-87f6-2b1077dfcabc'
const T0: Matrix = [0.9997886482932072, -0.020558665911036684, -0.020558665911036684, -0.9997886482932072, 36.861836659110395, 137.01489433223952]
const T1: Matrix = [0.9997886482932072, -0.020558665911036684, -0.020558665911036684, -0.9997886482932072, 37.111836659110395, 137.2088850180882]

function issueDocument() {
  const doc = blank('undo history side effects')
  const frame = node('frame', 0, 0, 238, 118)
  frame.name = '117'
  frame.clip = true
  const group = node('group', 0, 0, 238, 118)
  group.name = '组合 51'
  const vector = node('vector', 0, 0, 10, 10)
  vector.id = VECTOR_ID
  vector.name = '矢量 5'
  vector.transform = [...T0] as Matrix
  vector.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 238, referenceHeight: 118, frameScoped: true }
  vector.strokes = [{ id: 'v5-stroke', paint: paint('#303344'), width: 2, cap: 'round', join: 'round', miterLimit: 10, align: 'center', dash: '', visible: true }]
  doc.nodes[vector.id] = vector
  group.children = [vector.id]
  doc.nodes[group.id] = group
  frame.children = [group.id]
  doc.nodes[frame.id] = frame

  const set = node('section', 1200, 0, 300, 180)
  set.name = '200 组件集'
  set.componentSet = true
  set.fills = []
  const members: Record<string, string> = {}
  ;[['默认', '200', 20], ['变体 2', '200 / 变体 2', 160]].forEach(([value, name, x], index) => {
    const member = node('frame', x as number, 40, 100, 80)
    member.name = name as string
    member.clip = true
    member.component = { variants: { 状态: value as string }, properties: {} }
    const child = node('rectangle', 10, 10, 60, 40)
    child.name = `${name} child`
    child.componentKey = '200-chip'
    child.fills = [paint(index ? '#0000ff' : '#ff0000')]
    doc.nodes[child.id] = child
    member.children = [child.id]
    doc.nodes[member.id] = member
    set.children.push(member.id)
    members[value as string] = member.id
  })
  doc.nodes[set.id] = set

  // The reported document is large enough to use the paged immutable snapshot
  // path. Keep unrelated layers visible in every byte comparison.
  const fillers: string[] = []
  for (let i = 0; i < 540; i++) {
    const rect = node('rectangle', (i % 20) * 16, Math.floor(i / 20) * 16, 10, 10)
    rect.name = `filler ${i}`
    doc.nodes[rect.id] = rect
    fillers.push(rect.id)
  }
  doc.pages[0].children = [frame.id, set.id, ...fillers]
  validateDocument(doc)
  return { doc, frame, group, vector, members }
}

test('#6452 paste undo and earlier drag restore byte-identical snapshots and selection', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, frame, group, vector } = issueDocument()
  const editor = new Editor(blank('empty'))
  expect(editor.load(doc)).toBe(true)
  try {
    const initial = JSON.stringify(editor.state.doc)
    editor.select([vector.id])
    editor.begin('移动图层')
    expect(editor.preview({ [vector.id]: { transform: [...T1] as Matrix } })).toBe(true)
    editor.commit()
    expect(editor.state.doc.nodes[vector.id].transform).toEqual(T1)
    const dragged = JSON.stringify(editor.state.doc)
    expect(dragged).not.toBe(initial)

    editor.select([vector.id])
    editor.copy()
    editor.pasteToSelection(false)
    const copyId = editor.state.selection[0]
    expect(copyId).not.toBe(vector.id)
    expect(editor.state.doc.nodes[group.id].children).toContain(copyId)
    expect(editor.state.selection).toEqual([copyId])
    const pasted = JSON.stringify(editor.state.doc)

    editor.undo()
    expect(JSON.stringify(editor.state.doc)).toBe(dragged)
    expect(editor.state.doc.nodes[copyId]).toBeUndefined()
    expect(editor.state.doc.nodes[vector.id].transform).toEqual(T1)
    expect(editor.state.selection).toEqual([vector.id])
    expect(editor.undoLabel).toBe('移动图层')

    // The next undo is the preceding small drag, so it must restore that exact
    // prior snapshot rather than a stale transform/constraint combination.
    editor.undo()
    expect(JSON.stringify(editor.state.doc)).toBe(initial)
    expect(editor.state.doc.nodes[vector.id].transform).toEqual(T0)
    expect(editor.state.selection).toEqual([vector.id])
    expect(editor.canUndo).toBe(false)

    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(dragged)
    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(pasted)
    expect(editor.state.doc.nodes[copyId]).toBeDefined()
    expect(editor.state.selection).toEqual([copyId])
    expect(editor.state.doc.nodes[frame.id].children).toEqual([group.id])
  } finally { editor.dispose() }
})

test('#6455 constraint edits survive insert/switch undo and redo byte-identically', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, frame, vector, members } = issueDocument()
  const editor = new Editor(blank('empty'))
  expect(editor.load(doc)).toBe(true)
  try {
    editor.select([vector.id])
    const initial = JSON.stringify(editor.state.doc)

    editor.updateProperties([vector.id], node => { node.constraints = { ...node.constraints!, horizontal: 'end' } }, '修改约束')
    const ended = JSON.stringify(editor.state.doc)
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('end')

    editor.updateProperties([vector.id], node => { node.constraints = { ...node.constraints!, horizontal: 'start' } }, '修改约束')
    const beforeInsert = JSON.stringify(editor.state.doc)
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')
    editor.select([vector.id])

    const instance = editor.insertComponent(members['变体 2'], { x: 80, y: 50 }, frame.id)
    expect(editor.state.doc.nodes[instance]?.instance?.componentId).toBe(members['变体 2'])
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')
    const inserted = JSON.stringify(editor.state.doc)

    editor.switchVariant(instance, '状态', '默认')
    expect(editor.state.doc.nodes[instance]?.instance?.componentId).toBe(members['默认'])
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')
    const switched = JSON.stringify(editor.state.doc)

    editor.undo()
    expect(JSON.stringify(editor.state.doc)).toBe(inserted)
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')

    editor.undo()
    expect(editor.state.doc.nodes[instance]).toBeUndefined()
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')
    expect(JSON.stringify(editor.state.doc)).toBe(beforeInsert)
    expect(editor.state.selection).toEqual([vector.id])

    editor.undo()
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('end')
    expect(JSON.stringify(editor.state.doc)).toBe(ended)

    editor.undo()
    expect(editor.state.doc.nodes[vector.id].constraints?.horizontal).toBe('start')
    expect(JSON.stringify(editor.state.doc)).toBe(initial)
    expect(editor.canUndo).toBe(false)

    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(ended)
    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(beforeInsert)
    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(inserted)
    expect(editor.state.selection).toEqual([instance])
    editor.redo()
    expect(JSON.stringify(editor.state.doc)).toBe(switched)
    expect(editor.canRedo).toBe(false)
  } finally { editor.dispose() }
})
