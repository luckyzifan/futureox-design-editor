import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { NumberField } from './fields'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
] as const
// React selects its input-event plugin when first imported; install a DOM
// before the static imports above evaluate, then swap in a fresh one per test.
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
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc: DesignDocument = blank('117')
  const frame = node('frame', 0, 0, 1920, 1080)
  frame.name = '117'
  const rect = node('rectangle', 0, 0, 561, 80)
  rect.name = '矩形 21'
  frame.children = [rect.id]
  doc.nodes = { [frame.id]: frame, [rect.id]: rect }
  doc.pages[0].children = [frame.id]
  rectId = rect.id
  editor = new Editor(doc)
  editor.select([rect.id])
  mount = document.createElement('div')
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

function Harness() {
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const selected = state.doc.nodes[state.selection[0]] ?? state.doc.nodes[rectId]
  return <PendingEditContext.Provider value={editor}>
    <NumberField label="X" value={selected.transform[4]} onChange={() => {}} />
  </PendingEditContext.Provider>
}

function copies() {
  return Object.values(editor.state.doc.nodes).filter(node => node.name === '矩形 21').length
}

async function focusCleanNumberField() {
  await act(async () => root.render(<Harness />))
  const input = mount.querySelector<HTMLInputElement>('input')!
  await act(async () => input.focus())
  expect(document.activeElement).toBe(input)
  expect(input.hasAttribute('data-document-number')).toBe(true)
  return input
}

test('#5499 clean focused Inspector number field routes Ctrl+Z to editor undo after paste', async () => {
  const input = await focusCleanNumberField()
  await act(async () => {
    editor.copy()
    editor.pasteToSelection()
  })
  expect(copies()).toBe(2)
  expect(editor.state.version).toBe(1)
  expect(editor.undoLabel).toBe('粘贴到选中容器')
  await act(async () => {
    await dispatchEditorCommand(editor, 'undo')
  })
  expect(copies()).toBe(1)
  expect(editor.state.version).toBe(2)
  expect(editor.state.message).toBe('撤销：粘贴到选中容器')
  expect(document.activeElement).toBe(input)
})

test('#5499 native Ctrl+Z keydown on a clean number field undoes paste without native field undo swallowing it', async () => {
  const input = await focusCleanNumberField()
  await act(async () => {
    editor.copy()
    editor.pasteToSelection()
  })
  expect(copies()).toBe(2)
  const event = new dom.window.KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
  })
  await act(async () => { input.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  expect(copies()).toBe(1)
  expect(editor.state.version).toBe(2)
  expect(editor.state.message).toBe('撤销：粘贴到选中容器')
})
