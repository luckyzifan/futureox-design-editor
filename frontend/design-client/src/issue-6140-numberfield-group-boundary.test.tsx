// Mounted NumberField + real Editor/WASM regression coverage for #6140.
// jsdom input events and authored document state only; not Electron/GPU acceptance.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { NumberField } from './fields'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { hasPendingEdits, commitPendingEdits } from './pending-edits'
import { PendingEditContext } from './pending-edit-context'
import { resizeNodeDimension, selectionMetric } from './selection-properties'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
] as const
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
  ])
})
bootstrap.window.close()

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let rectId: string
let errors: unknown[][]

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc: DesignDocument = blank('6140')
  const rect = node('rectangle', 180, 120, 100, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  rectId = rect.id
  editor = new Editor(doc)
  editor.select([rect.id])
  mount = document.createElement('div')
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  mount.append(canvas)
  document.body.append(mount)
  root = createRoot(mount)
  errors = []
  const original = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); original(...args) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function Dimensions() {
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const layer = state.doc.nodes[rectId]
  return <PendingEditContext.Provider value={editor}>
    {(['width', 'height'] as const).map(axis => {
      const label = axis === 'width' ? 'W' : 'H'
      return <NumberField key={axis} label={label} historyLabel={label} unit="length"
        value={selectionMetric(layer, axis, state.doc)} min={0.01}
        onChange={value => editor.updateProperties([rectId], target => resizeNodeDimension(target, axis, value, editor.state.doc))} />
    })}
  </PendingEditContext.Provider>
}

const widthInput = () => mount.querySelector<HTMLInputElement>('input[aria-label="W"]')!
const width = () => editor.state.doc.nodes[rectId].width

async function renderDimensions() {
  await act(async () => root.render(<Dimensions />))
  return widthInput()
}

async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function key(field: HTMLInputElement, value: string) {
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
}

async function blur(field: HTMLInputElement) {
  await act(async () => field.blur())
}

test('#6140 out-of-range width clamps on Enter/blur and clears PendingEdit so canvas commands work', async () => {
  const field = await renderDimensions()
  const original = editor.state.doc

  await type(field, '-50')
  await key(field, 'Enter')
  expect(width()).toBe(0.01)
  expect(field.value).toBe('0.01')
  expect(field.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)
  expect(document.activeElement).not.toBe(field)
  let duplicateResult: unknown
  await act(async () => { duplicateResult = editor.duplicate() })
  expect(duplicateResult).toMatchObject({ status: 'committed' })
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)
  await act(async () => { editor.undo(); editor.undo() })
  expect(editor.state.doc).toEqual(original)

  await type(field, '0')
  await blur(field)
  expect(width()).toBe(0.01)
  expect(field.value).toBe('0.01')
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(original)
  await act(async () => editor.redo())
  expect(width()).toBe(0.01)
})

test.each(['100/0', 'abc', ''])('#6140 invalid width expression %s rolls back on Enter and blur without blocking edits', async (invalid) => {
  const field = await renderDimensions()
  const original = editor.state.doc
  await type(field, invalid)
  await key(field, 'Enter')
  expect(width()).toBe(100)
  expect(field.value).toBe('100')
  expect(field.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)
  expect(editor.canUndo).toBe(false)
  let duplicateResult: unknown
  await act(async () => { duplicateResult = editor.duplicate() })
  expect(duplicateResult).toMatchObject({ status: 'committed' })
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(original)
  await act(async () => editor.redo())

  const beforeBlur = editor.state.doc
  await type(field, invalid)
  await blur(field)
  expect(editor.state.doc).toBe(beforeBlur)
  expect(width()).toBe(100)
  expect(field.value).toBe('100')
  expect(field.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)
})

test('#6140 valid width commits on Enter, keeps focus/editability after blur, and undoes once', async () => {
  const field = await renderDimensions()
  const original = editor.state.doc
  await type(field, '120+5')
  await key(field, 'Enter')
  expect(width()).toBe(125)
  expect(field.value).toBe('125')
  expect(hasPendingEdits(editor)).toBe(false)
  expect(editor.canUndo).toBe(true)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(original)
  await act(async () => editor.redo())
  expect(width()).toBe(125)
  await type(field, '150')
  await blur(field)
  expect(width()).toBe(150)
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async () => editor.undo())
  expect(width()).toBe(125)
})

test('#6140 deleting every ordinary group child removes empty groups, cascades, preserves frames, and undoes', () => {
  const doc = blank('empty groups')
  const frame = node('frame', 0, 0, 300, 300)
  const outer = node('group', 20, 20, 200, 180)
  const inner = node('group', 10, 10, 100, 80)
  const leaf = node('rectangle', 10, 10, 40, 30)
  const sibling = node('rectangle', 80, 10, 40, 30)
  inner.children = [leaf.id]
  outer.children = [inner.id, sibling.id]
  frame.children = [outer.id]
  doc.nodes = { [frame.id]: frame, [outer.id]: outer, [inner.id]: inner, [leaf.id]: leaf, [sibling.id]: sibling }
  doc.pages[0].children = [frame.id]
  const groupEditor = new Editor(doc)
  try {
    groupEditor.select([leaf.id])
    groupEditor.remove()
    expect(groupEditor.state.doc.nodes[inner.id]).toBeUndefined()
    expect(groupEditor.state.doc.nodes[outer.id]).toBeDefined()
    expect(groupEditor.state.doc.nodes[outer.id].children).toEqual([sibling.id])
    const afterFirst = groupEditor.state.doc
    groupEditor.select([sibling.id])
    groupEditor.remove()
    expect(groupEditor.state.doc.nodes[inner.id]).toBeUndefined()
    expect(groupEditor.state.doc.nodes[outer.id]).toBeUndefined()
    expect(groupEditor.state.doc.nodes[frame.id]).toEqual({ ...frame, children: [] })
    expect(groupEditor.state.doc.pages[0].children).toEqual([frame.id])
    expect(groupEditor.state.selection).toEqual([])
    groupEditor.undo()
    expect(groupEditor.state.doc).toEqual(afterFirst)
    expect(groupEditor.state.doc.nodes[outer.id].children).toEqual([sibling.id])
    groupEditor.redo()
    expect(groupEditor.state.doc.nodes[outer.id]).toBeUndefined()
  } finally { groupEditor.dispose() }
})

test('#6140 Cmd+G group disappears after its last child is deleted or moved out; undo restores it', () => {
  const doc = blank('cmd g')
  const left = node('rectangle', 40, 60, 50, 40)
  const right = node('rectangle', 120, 60, 50, 40)
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  const groupEditor = new Editor(doc)
  try {
    groupEditor.select([left.id, right.id])
    expect(groupEditor.group()).toMatchObject({ status: 'committed' })
    const groupId = groupEditor.state.selection[0]
    expect(groupEditor.state.doc.nodes[groupId].children).toEqual([left.id, right.id])
    groupEditor.select([left.id])
    groupEditor.remove()
    expect(groupEditor.state.doc.nodes[groupId].children).toEqual([right.id])
    groupEditor.select([right.id])
    groupEditor.remove()
    expect(groupEditor.state.doc.nodes[groupId]).toBeUndefined()
    expect(groupEditor.state.doc.pages[0].children).not.toContain(groupId)
    groupEditor.undo()
    expect(groupEditor.state.doc.nodes[groupId].children).toEqual([right.id])
    expect(groupEditor.state.doc.pages[0].children).toContain(groupId)
    groupEditor.redo()
    expect(groupEditor.state.doc.nodes[groupId]).toBeUndefined()

    const page = groupEditor.state.doc.pages[0].id
    const first = node('rectangle', 10, 10, 20, 20)
    const second = node('rectangle', 50, 10, 20, 20)
    groupEditor.change('fixture', draft => {
      draft.nodes[first.id] = first
      draft.nodes[second.id] = second
      draft.pages[0].children.push(first.id, second.id)
    })
    groupEditor.select([first.id, second.id])
    expect(groupEditor.group()).toMatchObject({ status: 'committed' })
    const draggedGroup = groupEditor.state.selection[0]
    groupEditor.reparentMany([first.id, second.id], page)
    expect(groupEditor.state.doc.nodes[draggedGroup]).toBeUndefined()
    expect(groupEditor.state.doc.pages[0].children).toEqual(expect.arrayContaining([first.id, second.id]))
    groupEditor.undo()
    expect(groupEditor.state.doc.nodes[draggedGroup]).toBeDefined()
    expect(groupEditor.state.doc.nodes[draggedGroup].children).toEqual([first.id, second.id])
  } finally { groupEditor.dispose() }
})
