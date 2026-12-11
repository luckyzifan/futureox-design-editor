import { afterEach, expect, test, vi } from 'vitest'
import { applyOpacityDigit } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { blank, node } from './model'

const editors: Editor[] = []
function fixture(uiMode: UiMode, opacity = 1) {
  interfacePreference.set({ uiMode })
  const doc = blank('Opacity digit history'), shape = node('rectangle'), other = node('rectangle')
  shape.opacity = opacity
  doc.nodes = { [shape.id]: shape, [other.id]: other }
  doc.pages[0].children = [shape.id, other.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([shape.id])
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  return { editor, shape, other, advance: (ms: number) => { now += ms } }
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  vi.restoreAllMocks()
  interfacePreference.reset()
})

test.each([
  { digits: [2, 5], expected: .25 },
  { digits: [6, 8], expected: .68 },
  { digits: [0, 5], expected: .05 },
])('Sketch coalesces $digits into one undo and redo', ({ digits, expected }) => {
  const { editor, shape, advance } = fixture('sketch')
  expect(applyOpacityDigit(editor, digits[0])).toBe(true)
  advance(65)
  expect(applyOpacityDigit(editor, digits[1])).toBe(true)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(expected)
  editor.undo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(1)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(expected)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(1)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(expected)
})

test('Figma retains separate undo entries for a quick opacity pair', () => {
  const { editor, shape, advance } = fixture('figma')
  applyOpacityDigit(editor, 2); advance(65); applyOpacityDigit(editor, 5)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.25)
  editor.undo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
  editor.undo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(1)
  editor.redo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
  editor.redo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.25)
})

test('a slow second digit remains an independent Sketch edit', () => {
  const { editor, shape, advance } = fixture('sketch')
  applyOpacityDigit(editor, 2); advance(720); applyOpacityDigit(editor, 5)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.5)
  editor.undo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
  editor.undo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(1)
  editor.redo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
})

test('changing selection or inserting another edit splits the Sketch digit pair', () => {
  const { editor, shape, other, advance } = fixture('sketch')
  applyOpacityDigit(editor, 2)
  editor.select([other.id]); advance(65); applyOpacityDigit(editor, 5)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
  expect(editor.state.doc.nodes[other.id].opacity).toBe(.5)
  editor.undo(); expect(editor.state.doc.nodes[other.id].opacity).toBe(1)
  editor.redo(); expect(editor.state.doc.nodes[other.id].opacity).toBe(.5)

  editor.undo(); editor.select([shape.id])
  applyOpacityDigit(editor, 2)
  editor.update([shape.id], { name: 'Other edit' }, '其他编辑')
  advance(65); applyOpacityDigit(editor, 5)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.5)
  editor.undo(); expect(editor.state.doc.nodes[shape.id].opacity).toBe(.2)
  expect(editor.state.doc.nodes[shape.id].name).toBe('Other edit')
})

test('a pair returning to the original value keeps graph and TypeScript undo depths consistent', () => {
  const { editor, shape, advance } = fixture('sketch', .05)
  applyOpacityDigit(editor, 0); advance(65); applyOpacityDigit(editor, 5)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.05)
  editor.undo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.05)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(.05)
  expect(editor.canUndo).toBe(true)
})
