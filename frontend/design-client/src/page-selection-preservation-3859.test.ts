import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
const previousPreferences = interfacePreference.getSnapshot()
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(previousPreferences)
})

function fixture() {
  const doc: DesignDocument = blank('Tailwind CSS')
  const pageA = doc.pages[0]
  pageA.name = 'Tailwind CSS'
  const typography = node('frame', 0, 0, 320, 240)
  typography.name = 'Typography'
  const textA = node('text', 10, 20, 180, 40)
  textA.name = '.text-4xl font-size'
  const otherA = node('text', 10, 70, 180, 40)
  otherA.name = '.font-bold'
  typography.children = [textA.id, otherA.id]
  pageA.children = [typography.id]
  doc.nodes[typography.id] = typography
  doc.nodes[textA.id] = textA
  doc.nodes[otherA.id] = otherA

  const pageB = blank('Symbols').pages[0]
  pageB.name = 'Symbols'
  const textB = node('text', 0, 0, 120, 32)
  textB.name = 'Symbol/Label'
  const otherB = node('text', 0, 40, 120, 32)
  otherB.name = 'Symbol/Hint'
  pageB.children = [textB.id, otherB.id]
  doc.nodes[textB.id] = textB
  doc.nodes[otherB.id] = otherB
  doc.pages.push(pageB)

  const editor = new Editor(doc)
  editors.push(editor)
  return {
    editor,
    pageA: pageA.id,
    pageB: pageB.id,
    typography: typography.id,
    textA: textA.id,
    otherA: otherA.id,
    textB: textB.id,
    otherB: otherB.id,
  }
}

// Selection is engine state shared by both interface preferences, so the same
// page-preservation contract must hold in Figma and Sketch layouts.
test.each(['figma', 'sketch'] as const)('switchPage preserves each page selection and same-page switch keeps it (%s layout)', mode => {
  interfacePreference.set({ uiMode: mode })
  const f = fixture()

  f.editor.select([f.textA])
  f.editor.set({ editingVertex: f.textA, editingVertices: [f.textA] })
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.page).toBe(f.pageB)
  expect(f.editor.state.selection).toEqual([])
  expect(f.editor.state.editingVertex).toBeNull()
  expect(f.editor.state.editingVertices).toEqual([])

  f.editor.select([f.textB, f.otherB])
  expect(f.editor.switchPage(f.pageA)).toBe(true)
  expect(f.editor.state.selection).toEqual([f.textA])

  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.selection).toEqual([f.textB, f.otherB])

  // Re-selecting the already active page must not drop its selection.
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.selection).toEqual([f.textB, f.otherB])
})

test('switchPage filters deleted saved node IDs while keeping valid ones', () => {
  const f = fixture()
  f.editor.select([f.textA, f.otherA])
  expect(f.editor.switchPage(f.pageB)).toBe(true)

  f.editor.change('删除已保存选区的图层', draft => {
    const typography = draft.nodes[f.typography]
    typography.children = typography.children.filter(id => id !== f.textA)
    delete draft.nodes[f.textA]
  })
  expect(f.editor.state.page).toBe(f.pageB)

  expect(f.editor.switchPage(f.pageA)).toBe(true)
  expect(f.editor.state.selection).toEqual([f.otherA])
})

test('switchPage does not restore node IDs that belong to another page', () => {
  const f = fixture()
  // Put a page-B node in page A's saved selection slot.
  f.editor.select([f.textB])
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.selection).toEqual([])

  f.editor.select([f.otherB])
  expect(f.editor.switchPage(f.pageA)).toBe(true)
  expect(f.editor.state.selection).toEqual([])

  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.selection).toEqual([f.otherB])
})

test('undo/redo navigation and document load keep page selection behavior intact', () => {
  const f = fixture()
  f.editor.select([f.textA])
  f.editor.update([f.textA], { name: 'Renamed A' }, '重命名 A')
  expect(f.editor.state.doc.nodes[f.textA].name).toBe('Renamed A')
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  f.editor.select([f.textB])
  f.editor.update([f.textB], { name: 'Renamed B' }, '重命名 B')
  expect(f.editor.state.doc.nodes[f.textB].name).toBe('Renamed B')

  f.editor.undo()
  expect(f.editor.state.page).toBe(f.pageB)
  expect(f.editor.state.selection).toEqual([f.textB])
  f.editor.undo()
  expect(f.editor.state.page).toBe(f.pageA)
  expect(f.editor.state.selection).toEqual([f.textA])
  f.editor.redo()
  expect(f.editor.state.page).toBe(f.pageA)
  expect(f.editor.state.selection).toEqual([f.textA])
  f.editor.redo()
  expect(f.editor.state.page).toBe(f.pageB)
  expect(f.editor.state.selection).toEqual([f.textB])

  // Save both pages' selections, then reload the same document without preserveView.
  expect(f.editor.switchPage(f.pageA)).toBe(true)
  f.editor.select([f.otherA])
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.load(f.editor.state.doc, false)).toBe(true)
  expect(f.editor.state.page).toBe(f.pageA)
  expect(f.editor.state.selection).toEqual([])
  expect(f.editor.switchPage(f.pageB)).toBe(true)
  expect(f.editor.state.selection).toEqual([])
  expect(f.editor.switchPage(f.pageA)).toBe(true)
  expect(f.editor.state.selection).toEqual([])
})
