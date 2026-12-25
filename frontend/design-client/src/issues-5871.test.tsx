// @vitest-environment jsdom
// Focused regression contracts for Sketch Sections stacks (#5871).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const editors: Editor[] = []
afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function mountEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

test('Sketch Section stack add/direction/remove succeeds with locked children and keeps the section kind', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Section stack lock')
  doc.schemaVersion = 38
  const section = node('section', 20, 20, 300, 120)
  section.fills = []
  section.clip = true
  const a = node('rectangle', 20, 20, 50, 30)
  const b = node('rectangle', 100, 20, 50, 30)
  a.locked = true
  section.children = [a.id, b.id]
  doc.nodes = { [section.id]: section, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [section.id]
  const editor = mountEditor(doc)
  editor.select([section.id])

  editor.autoLayout('horizontal')
  let current = editor.state.doc.nodes[section.id]
  expect(current.kind).toBe('section')
  expect(current.layout).toMatchObject({ mode: 'horizontal', stackingOrder: 'first-on-top' })
  expect(current.bindings?.sketchStack).toBe('true')
  expect(editor.state.doc.nodes[a.id].locked).toBe(true)

  editor.autoLayout('vertical')
  current = editor.state.doc.nodes[section.id]
  expect(current.kind).toBe('section')
  expect(current.layout?.mode).toBe('vertical')
  expect(editor.state.doc.nodes[a.id].locked).toBe(true)

  editor.autoLayout('none')
  current = editor.state.doc.nodes[section.id]
  expect(current.kind).toBe('section')
  expect(current.layout).toBeUndefined()
  expect(editor.state.doc.nodes[a.id].locked).toBe(true)

  editor.undo()
  expect(editor.state.doc.nodes[section.id].layout?.mode).toBe('vertical')
  editor.redo()
  expect(editor.state.doc.nodes[section.id].layout).toBeUndefined()
})

test('multi-selection inside a Sketch Section Stack offers Relative Size (%) and applies it atomically', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Section multi relative')
  doc.schemaVersion = 38
  const section = node('section', 0, 0, 200, 100)
  section.fills = []
  section.bindings = { sketchStack: 'true' }
  section.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 50, 30)
  const b = node('rectangle', 50, 0, 50, 30)
  section.children = [a.id, b.id]
  doc.nodes = { [section.id]: section, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [section.id]
  const editor = mountEditor(doc)
  editor.select([a.id, b.id])

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionLayoutControls editor={editor}
          nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} sketch />
      </PendingEditContext.Provider>,
    )
  })
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Width mode"]')!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.click() })
  const relative = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Width mode"] [role="option"][data-value="relative"]')!
  expect(relative).not.toBeNull()
  expect(relative.disabled).toBe(false)
  await act(async () => { relative.click() })
  const after = editor.state.doc
  expect(after.nodes[a.id].sizing).toMatchObject({ width: 'relative' })
  expect(after.nodes[b.id].sizing).toMatchObject({ width: 'relative' })
  // Commit mutates targets in order; the earlier relative sibling is no
  // longer counted as a fixed base for the later target.
  expect(after.nodes[a.id].sizing?.widthRatio).toBeCloseTo(50 / 150, 6)
  expect(after.nodes[b.id].sizing?.widthRatio).toBeCloseTo(50 / 200, 6)
})

test('multi-parent Sketch paste under Sections tiles copies and grows each Section', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Section multi-parent paste')
  doc.schemaVersion = 38
  const sectionA = node('section', 0, 0, 220, 150)
  const sectionB = node('section', 400, 0, 220, 150)
  const a = node('rectangle', 40, 30, 80, 50)
  const b = node('rectangle', 50, 40, 60, 40)
  sectionA.children = [a.id]
  sectionB.children = [b.id]
  doc.nodes = { [sectionA.id]: sectionA, [sectionB.id]: sectionB, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [sectionA.id, sectionB.id]
  const editor = mountEditor(doc)
  editor.select([a.id, b.id])
  editor.copy()
  const before = editor.authoredDocument
  editor.pasteToSelection()
  const copies = editor.state.selection
  expect(copies).toHaveLength(2)
  const parents = allParents(editor.state.doc)
  const copyA = copies.find(id => parents.get(id) === sectionA.id)!
  const copyB = copies.find(id => parents.get(id) === sectionB.id)!
  expect(copyA).toBeDefined()
  expect(copyB).toBeDefined()
  // Existing A occupies x=40..120; tiled copy lands at 120 + 50 inset, y=30.
  expect(editor.state.doc.nodes[copyA].transform.slice(4)).toEqual([170, 30])
  expect(editor.state.doc.nodes[sectionA.id].width).toBe(350)
  // Existing B occupies x=50..110; tiled copy lands at 110 + 50 inset, y=40.
  expect(editor.state.doc.nodes[copyB].transform.slice(4)).toEqual([160, 40])
  expect(editor.state.doc.nodes[sectionB.id].width).toBe(330)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('Frame <-> Section conversion preserves an active Sketch Stack and its padding', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Frame section stack')
  doc.schemaVersion = 38
  const frame = node('frame', 10, 20, 240, 120)
  frame.clip = true
  frame.bindings = { sketchStack: 'true' }
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 11, padding: [2, 3, 4, 5], stackingOrder: 'last-on-top' }
  const a = node('rectangle', 15, 25, 50, 30)
  const b = node('rectangle', 80, 25, 50, 30)
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  const editor = mountEditor(doc)
  const before = editor.authoredDocument
  editor.select([frame.id])
  await dispatchEditorCommand(editor, 'sketch-container-section')
  let current = editor.state.doc.nodes[frame.id]
  expect(current.kind).toBe('section')
  expect(current.layout).toMatchObject({ mode: 'horizontal', gap: 11, padding: [2, 3, 4, 5], stackingOrder: 'last-on-top' })
  expect(current.bindings?.sketchStack).toBe('true')
  expect(current.children).toEqual([a.id, b.id])

  await dispatchEditorCommand(editor, 'sketch-container-frame')
  current = editor.state.doc.nodes[frame.id]
  expect(current.kind).toBe('frame')
  expect(current.layout).toMatchObject({ mode: 'horizontal', gap: 11, padding: [2, 3, 4, 5], stackingOrder: 'last-on-top' })
  expect(current.bindings?.sketchStack).toBe('true')
  expect(current.children).toEqual([a.id, b.id])

  editor.undo()
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})
