import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { displayedLayerChildren } from './layer-order'
import { blank, defaultLayout, node, uid, type DesignDocument, type DesignNode } from './model'
import { sketchDeleteSuccessor } from './selection-hierarchy'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function card(name: string, x: number) {
  const layer = node('rectangle', x, 16, 72, 48)
  layer.name = name
  return layer
}

function grouped(children: DesignNode[], layout?: DesignNode['layout']) {
  const document = blank('合成形状')
  const frame = node('frame', 40, 40, 360, 240)
  const group = node('group', 24, 24, 280, 160)
  const other = node('rectangle', 20, 20, 40, 40)
  frame.name = '画框'
  group.name = '编组'
  other.name = 'Other page'
  group.children = children.map(layer => layer.id)
  if (layout) group.layout = layout
  frame.children = [group.id]
  for (const item of [frame, group, ...children, other]) document.nodes[item.id] = item
  document.pages[0].children = [frame.id]
  document.pages.push({ ...document.pages[0], id: uid(), name: '第二页', children: [other.id] })
  return { document, frame, group, other }
}

function open(document: DesignDocument, mode: 'sketch' | 'figma') {
  interfacePreference.set({ uiMode: mode })
  const editor = new Editor(document)
  editors.push(editor)
  return editor
}

test('a freeform group lists Card C, Card B, Card A and names the next or previous row', () => {
  const cardC = card('Card C', 16), cardB = card('Card B', 104), cardA = card('Card A', 192)
  const { document, frame, group } = grouped([cardA, cardB, cardC])
  const page = document.pages[0].id
  expect(displayedLayerChildren(group, group.children, true).map(id => document.nodes[id].name))
    .toEqual(['Card C', 'Card B', 'Card A'])
  expect(sketchDeleteSuccessor(document, page, [cardB.id])).toEqual([cardA.id])
  expect(sketchDeleteSuccessor(document, page, [cardC.id])).toEqual([cardB.id])
  expect(sketchDeleteSuccessor(document, page, [cardA.id])).toEqual([cardB.id])
  expect(sketchDeleteSuccessor(document, page, [cardC.id, cardB.id])).toEqual([cardA.id])
  expect(sketchDeleteSuccessor(document, page, [group.id])).toEqual([frame.id])
  expect(sketchDeleteSuccessor(document, page, [frame.id])).toEqual([])
})

test('locked and hidden neighbors stay selected, and a stack follows its layer-list flow', () => {
  const cardC = card('Card C', 16), cardB = card('Card B', 104), cardA = card('Card A', 192)
  cardA.locked = true
  const locked = grouped([cardA, cardB, cardC])
  expect(sketchDeleteSuccessor(locked.document, locked.document.pages[0].id, [cardB.id])).toEqual([cardA.id])
  cardA.locked = false
  cardA.visible = false
  const hidden = grouped([cardA, cardB, cardC])
  expect(sketchDeleteSuccessor(hidden.document, hidden.document.pages[0].id, [cardB.id])).toEqual([cardA.id])
  const aboveA = card('Card A', 192), aboveB = card('Card B', 104), aboveC = card('Card C', 16)
  aboveB.locked = true
  const previousLocked = grouped([aboveA, aboveB, aboveC])
  expect(sketchDeleteSuccessor(previousLocked.document, previousLocked.document.pages[0].id, [aboveA.id])).toEqual([aboveB.id])

  const flowA = card('Card A', 192), flowB = card('Card B', 104), flowC = card('Card C', 16)
  const forward = grouped([flowA, flowB, flowC], { ...defaultLayout(), mode: 'horizontal' })
  expect(displayedLayerChildren(forward.group, forward.group.children, true).map(id => forward.document.nodes[id].name))
    .toEqual(['Card A', 'Card B', 'Card C'])
  expect(sketchDeleteSuccessor(forward.document, forward.document.pages[0].id, [flowB.id])).toEqual([flowC.id])
  const reverseA = card('Card A', 192), reverseB = card('Card B', 104), reverseC = card('Card C', 16)
  const reversed = grouped([reverseA, reverseB, reverseC], { ...defaultLayout(), mode: 'horizontal', stackingOrder: 'first-on-top' })
  expect(sketchDeleteSuccessor(reversed.document, reversed.document.pages[0].id, [reverseB.id])).toEqual([reverseA.id])
})

test('Sketch delete selects Card A, undo restores Card B, and the second pass matches', () => {
  const cardC = card('Card C', 16), cardB = card('Card B', 104), cardA = card('Card A', 192)
  const { document, group, other } = grouped([cardA, cardB, cardC])
  const editor = open(document, 'sketch')
  const page = editor.state.page
  editor.select([cardB.id])
  editor.remove()
  expect(editor.state.doc.nodes[cardB.id]).toBeUndefined()
  expect(editor.state.doc.nodes[group.id].children).toEqual([cardA.id, cardC.id])
  expect(editor.state.selection).toEqual([cardA.id])
  expect(editor.state.page).toBe(page)
  expect(editor.state.doc.pages).toHaveLength(2)
  expect(editor.state.doc.nodes[other.id].name).toBe('Other page')
  const deleted = editor.state.doc
  editor.undo()
  expect(editor.state.doc.nodes[cardB.id].name).toBe('Card B')
  expect(editor.state.selection).toEqual([cardB.id])
  editor.redo()
  expect(editor.state.doc).toEqual(deleted)
  expect(editor.state.selection).toEqual([cardA.id])
  editor.undo()
  editor.remove()
  expect(editor.state.doc.nodes[cardB.id]).toBeUndefined()
  expect(editor.state.selection).toEqual([cardA.id])
})

test('Sketch covers the last row, a locked neighbor, a hidden neighbor, and an only child', () => {
  const lastC = card('Card C', 16), lastB = card('Card B', 104), lastA = card('Card A', 192)
  const last = open(grouped([lastA, lastB, lastC]).document, 'sketch')
  last.select([lastA.id])
  last.remove()
  expect(last.state.selection).toEqual([lastB.id])

  const lockedA = card('Card A', 192), lockedB = card('Card B', 104), lockedC = card('Card C', 16)
  lockedA.locked = true
  const locked = open(grouped([lockedA, lockedB, lockedC]).document, 'sketch')
  locked.select([lockedB.id])
  locked.remove()
  expect(locked.state.doc.nodes[lockedA.id].locked).toBe(true)
  expect(locked.state.selection).toEqual([lockedA.id])
  const frozen = locked.state.doc
  locked.remove()
  expect(locked.state.doc).toBe(frozen)
  expect(locked.state.selection).toEqual([lockedA.id])

  const hiddenA = card('Card A', 192), hiddenB = card('Card B', 104), hiddenC = card('Card C', 16)
  hiddenA.visible = false
  const hidden = open(grouped([hiddenA, hiddenB, hiddenC]).document, 'sketch')
  hidden.select([hiddenB.id])
  hidden.remove()
  expect(hidden.state.doc.nodes[hiddenA.id].visible).toBe(false)
  expect(hidden.state.selection).toEqual([hiddenA.id])
  hidden.remove()
  expect(hidden.state.doc.nodes[hiddenA.id]).toBeUndefined()
  expect(hidden.state.selection).toEqual([hiddenC.id])

  const only = card('Card B', 104)
  const solo = open(grouped([only]).document, 'sketch')
  solo.select([only.id])
  solo.remove()
  expect(solo.state.doc.nodes[only.id]).toBeUndefined()
  expect(Object.values(solo.state.doc.nodes).some(layer => layer.name === '编组' && layer.children.length === 0)).toBe(false)
  expect(solo.state.selection).toEqual([])
  solo.undo()
  expect(solo.state.doc.nodes[only.id]).toBeDefined()
  expect(Object.values(solo.state.doc.nodes).some(layer => layer.name === '编组' && layer.children.includes(only.id))).toBe(true)
  expect(solo.state.selection).toEqual([only.id])
})

test.each(['sketch', 'figma'] as const)('deleting a root rectangle beside a Cover frame preserves Cover (%s)', async mode => {
  const document = blank('Cover delete')
  const cover = node('frame', 0, 0, 1280, 770)
  cover.name = 'Cover'
  const child = node('rectangle', 24, 24, 120, 80)
  child.name = 'Cover child'
  cover.children = [child.id]
  const rectangle = node('rectangle', 1500, 100, 477, 347)
  rectangle.name = '矩形'
  rectangle.transform = [0.8599413650490251, 0.5103928376041531, -0.5103928376041531, 0.8599413650490251, 1500, 100]
  for (const item of [cover, child, rectangle]) document.nodes[item.id] = item
  document.pages[0].children = [cover.id, rectangle.id]
  const editor = open(document, mode)
  editor.select([rectangle.id])
  await dispatchEditorCommand(editor, 'delete')
  expect(editor.state.doc.nodes[rectangle.id]).toBeUndefined()
  expect(editor.state.doc.nodes[cover.id]).toBeDefined()
  expect(editor.state.doc.nodes[cover.id].children).toEqual([child.id])
  expect(editor.state.doc.nodes[child.id]).toBeDefined()
  expect(editor.state.doc.pages[0].children).toEqual([cover.id])
  expect(editor.state.selection).toEqual(mode === 'sketch' ? [cover.id] : [])
  editor.undo()
  expect(editor.state.doc.nodes[rectangle.id].name).toBe('矩形')
  expect(editor.state.doc.pages[0].children).toEqual([cover.id, rectangle.id])
  expect(editor.state.selection).toEqual([rectangle.id])
  editor.redo()
  expect(editor.state.doc.nodes[rectangle.id]).toBeUndefined()
  expect(editor.state.doc.nodes[cover.id]).toBeDefined()
  expect(editor.state.selection).toEqual(mode === 'sketch' ? [cover.id] : [])
})

test('Figma delete still clears the selection and undo reselects Card B', async () => {
  const cardC = card('Card C', 16), cardB = card('Card B', 104), cardA = card('Card A', 192)
  const { document, other } = grouped([cardA, cardB, cardC])
  const editor = open(document, 'figma')
  editor.select([cardB.id])
  await dispatchEditorCommand(editor, 'delete')
  expect(editor.state.doc.nodes[cardB.id]).toBeUndefined()
  expect(editor.state.doc.nodes[cardA.id]).toBeDefined()
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc.nodes[other.id]).toBeDefined()
  editor.undo()
  expect(editor.state.doc.nodes[cardB.id].name).toBe('Card B')
  expect(editor.state.selection).toEqual([cardB.id])
  editor.redo()
  expect(editor.state.doc.nodes[cardB.id]).toBeUndefined()
  expect(editor.state.selection).toEqual([])
})
