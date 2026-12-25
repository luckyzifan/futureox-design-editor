// @vitest-environment jsdom
// Regression suite for #6218: consecutive multi-edit text input coalesces into
// one undo step, and Figma multi-selected instances expose batch swap, detach
// and reset-overrides actions in the multi-selection inspector.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { instanceHasChanges } from './components'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

const roots: Root[] = []
const editors: Editor[] = []

vi.mock('./export', () => ({
  exportImage: vi.fn(async () => ({
    name: 'export',
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    width: 10,
    height: 10,
    backend: 'cpu' as const,
    scale: 1,
  })),
}))

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: ReactElement) {
  const root = createRoot(document.getElementById('root')!)
  roots.push(root)
  await act(async () => { root.render(element) })
}

function addNode(doc: DesignDocument, item: DesignNode, parent?: DesignNode) {
  doc.nodes[item.id] = item
  ;(parent ? parent.children : doc.pages[0].children).push(item.id)
  return item
}

function textNode(name: string, text: string, x = 0, y = 0) {
  const item = node('text', x, y, 120, 32)
  item.name = name
  item.text = text
  return item
}

function setTextareaValue(input: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function masterWithLabel(name: string, labelText: string, x: number) {
  const master = node('frame', x, 0, 120, 40)
  master.name = name
  const label = textNode(`${name}Label`, labelText, 12, 10)
  return { master, label }
}

function setupInstances() {
  const doc = blank('MultiInstances')
  const a = masterWithLabel('ActionBtn', 'Action', 0)
  const b = masterWithLabel('PrimaryBtn', 'Primary', 160)
  addNode(doc, a.master)
  addNode(doc, a.label, a.master)
  addNode(doc, b.master)
  addNode(doc, b.label, b.master)
  const editor = makeEditor(doc)
  editor.select([a.master.id])
  const compA = editor.createComponent()
  editor.select([b.master.id])
  const compB = editor.createComponent()
  const instA = editor.insertComponent(compA, { x: 0, y: 120 })
  const instB = editor.insertComponent(compA, { x: 160, y: 120 })
  const instC = editor.insertComponent(compA, { x: 320, y: 120 })
  return { editor, compA, compB, instances: [instA, instB, instC] }
}

function instanceTextChildren(editor: Editor, instanceId: string) {
  return Object.values(editor.state.doc.nodes).filter(
    child => child.instanceOrigin?.owner === instanceId && child.kind === 'text',
  )
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6218 synced multi-edit text undo', () => {
  test('typing a full string then blurring undoes atomically with one undo', async () => {
    const doc = blank('SyncTextUndo')
    const texts = [0, 1, 2].map(index => addNode(doc, textNode(`Item ${index + 1}`, 'Original', index * 140, 0)))
    const editor = makeEditor(doc)
    editor.select(texts.map(item => item.id))

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={texts.map(item => editor.state.doc.nodes[item.id])} />
      </PendingEditContext.Provider>,
    )
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="multi-edit-text-input"]')!
    expect(textarea.value).toBe('Original')

    for (let length = 1; length <= 'Order Now'.length; length++) {
      await act(async () => { setTextareaValue(textarea, 'Order Now'.slice(0, length)) })
    }
    for (const item of texts) expect(editor.state.doc.nodes[item.id].text).toBe('Order Now')
    await act(async () => {
      textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    // One undo restores all three layers to their original text, not one char.
    editor.undo()
    for (const item of texts) expect(editor.state.doc.nodes[item.id].text).toBe('Original')
  })

  test('a fresh blur-separated input session creates a separate undo entry', async () => {
    const doc = blank('SyncTextSessions')
    const texts = [0, 1].map(index => addNode(doc, textNode(`Item ${index + 1}`, 'Original', index * 140, 0)))
    const editor = makeEditor(doc)
    editor.select(texts.map(item => item.id))
    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={texts.map(item => editor.state.doc.nodes[item.id])} />
      </PendingEditContext.Provider>,
    )
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="multi-edit-text-input"]')!
    await act(async () => { setTextareaValue(textarea, 'First') })
    await act(async () => {
      textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    await act(async () => { setTextareaValue(textarea, 'First Edited') })
    editor.undo()
    for (const item of texts) expect(editor.state.doc.nodes[item.id].text).toBe('First')
    editor.undo()
    for (const item of texts) expect(editor.state.doc.nodes[item.id].text).toBe('Original')
  })
})

describe('#6218 Figma multi-selected instances', () => {
  test('swaps all selected instances in one atomic undo step', async () => {
    const { editor, compA, compB, instances } = setupInstances()
    editor.select(instances)
    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={instances.map(id => editor.state.doc.nodes[id])} />
      </PendingEditContext.Provider>,
    )
    expect(document.querySelector('[data-testid="multi-instance-section"]')).not.toBeNull()
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="替换组件"]')!
    expect(trigger).not.toBeNull()
    await act(async () => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="替换组件"]')!
    expect(menu).not.toBeNull()
    const option = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(button => button.textContent?.includes('PrimaryBtn'))!
    expect(option).toBeTruthy()
    await act(async () => { option.click() })
    for (const id of instances) expect(editor.state.doc.nodes[id].instance?.componentId).toBe(compB)
    editor.undo()
    for (const id of instances) expect(editor.state.doc.nodes[id].instance?.componentId).toBe(compA)
  })

  test('resets all selected instance overrides in one atomic undo step', async () => {
    const { editor, instances } = setupInstances()
    const overriddenText = new Map<string, string>()
    for (const [index, id] of instances.entries()) {
      const child = instanceTextChildren(editor, id)[0]
      expect(child).toBeTruthy()
      editor.update([child.id], { text: `Override ${index + 1}` })
      overriddenText.set(id, `Override ${index + 1}`)
      expect(instanceHasChanges(editor.state.doc, id)).toBe(true)
    }
    editor.select(instances)
    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={instances.map(id => editor.state.doc.nodes[id])} />
      </PendingEditContext.Provider>,
    )
    const reset = document.querySelector<HTMLButtonElement>('[data-testid="multi-instance-reset-overrides"]')!
    expect(reset.disabled).toBe(false)
    await act(async () => { reset.click() })
    for (const id of instances) {
      expect(instanceHasChanges(editor.state.doc, id)).toBe(false)
      expect(instanceTextChildren(editor, id)[0].text).toBe('Action')
    }
    editor.undo()
    for (const id of instances) {
      expect(instanceHasChanges(editor.state.doc, id)).toBe(true)
      expect(instanceTextChildren(editor, id)[0].text).toBe(overriddenText.get(id))
    }
  })

  test('detaches all selected instances in one atomic undo step', async () => {
    const { editor, instances } = setupInstances()
    editor.select(instances)
    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={instances.map(id => editor.state.doc.nodes[id])} />
      </PendingEditContext.Provider>,
    )
    const detach = document.querySelector<HTMLButtonElement>('[data-testid="multi-instance-detach"]')!
    expect(detach.disabled).toBe(false)
    await act(async () => { detach.click() })
    for (const id of instances) expect(editor.state.doc.nodes[id].instance).toBeUndefined()
    editor.undo()
    for (const id of instances) expect(editor.state.doc.nodes[id].instance).toBeTruthy()
  })

  test('hides the batch instance section for mixed selections', async () => {
    const { editor, instances } = setupInstances()
    const plain = addNode(editor.state.doc, node('rectangle', 0, 200, 60, 30))
    editor.change('add plain layer', draft => {
      draft.nodes[plain.id] = plain
      draft.pages[0].children.push(plain.id)
    })
    editor.select([instances[0], plain.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={editor.state.selection.map(id => editor.state.doc.nodes[id])} />
      </PendingEditContext.Provider>,
    )
    expect(document.querySelector('[data-testid="multi-instance-section"]')).toBeNull()
  })
})
