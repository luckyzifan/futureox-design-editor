// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, node } from './model'
import { commitCanvasFrameTitleRename } from './page-frame-chrome'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

function fixture(locked = false, nested = false) {
  const doc = blank()
  const set = node(nested ? 'section' : 'frame', 0, 0, 300, 80)
  set.componentSet = true
  const first = node('frame', 10, 10, 100, 40)
  const second = node('frame', 130, 10, 100, 40)
  second.locked = locked
  for (const member of [first, second]) {
    const state = member === first ? 'Idle' : 'Busy'
    member.name = `State=${state}, Size=L`
    member.component = { variants: { State: state, Size: 'L' }, properties: {} }
    set.children.push(member.id)
    doc.nodes[member.id] = member
  }
  const section = node('section', 120, 0, 180, 80)
  if (nested) {
    section.locked = locked
    second.locked = false
    section.children = [second.id]
    set.children = [first.id, section.id]
    doc.nodes[section.id] = section
  }
  doc.nodes[set.id] = set
  doc.pages[0].children = [set.id]
  editor = new Editor(doc)
  return { first: first.id, second: second.id, section: section.id }
}

let editor: Editor
beforeEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

afterEach(() => {
  editor.dispose()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

test.each([
  ['adding a single-member axis', 'State=Idle, Size=L, Tone=Warm', false],
  ['removing the distinguishing axis', 'Size=L', false],
  ['renaming an axis with a locked sibling', 'Status=Idle, Size=L', true],
  ['repeating an axis', 'State=Idle, State=Busy', false],
  ['colliding with an existing variant', 'State=Busy, Size=L', false],
] as const)('#6715 frame title rejects %s without changing the document or history', (_, name, locked) => {
  const { first } = fixture(locked)
  const { doc, version } = editor.state
  commitCanvasFrameTitleRename(editor, first, name, false)
  expect(editor.lastChangeOutcome).toBe('rejected')
  expect(editor.state.doc).toBe(doc)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.message).toBeTruthy()
})

test('#6715 inline rename rejects a partial axis edit and preserves redo', async () => {
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} },
  })
  const { first } = fixture()
  commitCanvasFrameTitleRename(editor, first, 'State=Ready, Size=L', false)
  editor.undo()
  const { doc, version } = editor.state
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Layers editor={editor} />
    </PendingEditContext.Provider>))
    await act(async () => {
      editor.select([first])
      editor.set({ renamingLayer: first })
    })
    const input = host.querySelector<HTMLInputElement>('.layer-rename input')!
    expect(input.value).toBe('State=Idle, Size=L')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Size=L')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.lastChangeOutcome).toBe('rejected')
    expect(editor.state.doc).toBe(doc)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.message).toMatch(/duplicate variant/i)
    expect(editor.canRedo).toBe(true)
    await act(async () => { editor.redo() })
    expect(editor.state.doc.nodes[first].name).toBe('State=Ready, Size=L')
    expect(editor.state.doc.nodes[first].component?.variants.State).toBe('Ready')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('#6715 valid axis rename updates both siblings in one undoable edit', () => {
  const { first, second } = fixture()
  const before = editor.state.doc
  commitCanvasFrameTitleRename(editor, first, 'Status=Idle, Size=L', false)
  expect(editor.lastChangeOutcome).toBe('committed')
  for (const id of [first, second]) {
    const member = editor.state.doc.nodes[id]
    const status = id === first ? 'Idle' : 'Busy'
    expect(member.name).toBe(`Status=${status}, Size=L`)
    expect(member.component?.variants).toEqual({ Status: status, Size: 'L' })
  }
  editor.undo()
  expect(editor.state.doc.nodes).toEqual(before.nodes)
  expect(editor.canUndo).toBe(false)
})

test('#6715 a standalone component still accepts an ordinary layer name', () => {
  const doc = blank()
  const frame = node('frame', 0, 0, 100, 80)
  frame.component = { variants: {}, properties: {} }
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  editor = new Editor(doc)
  commitCanvasFrameTitleRename(editor, frame.id, 'Search', false)
  expect(editor.state.doc.nodes[frame.id].name).toBe('Search')
  expect(editor.state.doc.nodes[frame.id].component?.variants).toEqual({})
})

test('#6715 a propagated axis rename cannot change a sibling in a locked section', () => {
  const { first, second } = fixture(true, true)
  commitCanvasFrameTitleRename(editor, first, 'State=Ready, Size=L', false)
  expect(editor.lastChangeOutcome).toBe('committed')
  editor.undo()
  const { doc, version } = editor.state
  commitCanvasFrameTitleRename(editor, first, 'Status=Idle, Size=L', false)
  expect(editor.lastChangeOutcome).toBe('rejected')
  expect(editor.state.message).toMatch(/locked/i)
  expect(editor.state.doc).toBe(doc)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(true)
  editor.redo()
  expect(editor.state.doc.nodes[first].component?.variants.State).toBe('Ready')
  expect(editor.state.doc.nodes[second].name).toBe('State=Busy, Size=L')
})

test.each([false, true])('#6715 locked variant property edits fail in batch preview (nested %s)', nested => {
  const { first, second } = fixture(true, nested)
  const { doc, page } = editor.state
  expect(() => planBatchRename(doc, page, [first, second], { find: 'State=', replace: 'Status=' })).toThrow(/locked/i)
  expect(() => planBatchRename(doc, page, [second], { find: 'Busy', replace: 'Away' })).toThrow(/locked/i)
})

test('#6715 a section locked after preview blocks the entire batch before writing any title', () => {
  const { first, second, section } = fixture(false, true)
  const { doc, page } = editor.state
  const plan = planBatchRename(doc, page, [first, second], { find: 'State=', replace: 'Status=' })
  const draft = structuredClone(doc)
  draft.nodes[section].locked = true
  const before = structuredClone(draft)
  expect(() => applyBatchRename(draft, plan)).toThrow(/locked/i)
  expect(draft).toEqual(before)
})

test('#6715 a title edit cannot change a variant inside a locked section', () => {
  const { second } = fixture(true, true)
  const { doc } = editor.state
  commitCanvasFrameTitleRename(editor, second, 'State=Away, Size=L', false)
  expect(editor.state.doc).toBe(doc)
  expect(editor.canUndo).toBe(false)
})

test('#6715 locked variants permit title formatting without changing property order', () => {
  const { second } = fixture(true, true)
  const { doc, page } = editor.state
  const plan = planBatchRename(doc, page, [second], { renameTo: 'Size=L, State=Busy' })
  const draft = structuredClone(doc)
  const variants = draft.nodes[second].component?.variants
  applyBatchRename(draft, plan)
  expect(draft.nodes[second].name).toBe('Size=L, State=Busy')
  expect(draft.nodes[second].component?.variants).toBe(variants)
  expect(Object.keys(variants ?? {})).toEqual(['State', 'Size'])
})

test('#6715 a batch can still change an unlocked sibling when the locked variant is unchanged', () => {
  const { first, second } = fixture(true, true)
  const { doc, page } = editor.state
  const plan = planBatchRename(doc, page, [first, second], { find: 'Idle', replace: 'Ready' })
  editor.change('Rename', draft => applyBatchRename(draft, plan))
  expect(editor.state.doc.nodes[first].component?.variants.State).toBe('Ready')
  expect(editor.state.doc.nodes[second].component?.variants.State).toBe('Busy')
  editor.undo()
  expect(editor.state.doc.nodes).toEqual(doc.nodes)
  expect(editor.canUndo).toBe(false)
})
