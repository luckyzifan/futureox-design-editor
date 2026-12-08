// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.releasePointerCapture = () => {}
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  root = editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function mount(ui: 'sketch' | 'figma', locked: 'self' | 'parent') {
  interfacePreference.set({ uiMode: ui })
  const doc = blank('lock inspector')
  const frame = node('frame', 0, 0, 240, 180)
  const child = node('rectangle', 16, 18, 48, 36)
  frame.name = 'Board'
  child.name = 'Card'
  if (locked === 'self') child.locked = true
  else frame.locked = true
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const instance = editor = new Editor(doc)
  instance.select([child.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return { instance, frame, child, host }
}

async function showInspector() {
  await act(async () => root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>))
}

test('Sketch inspector disables every property control when the layer or its parent is locked', async () => {
  for (const locked of ['self', 'parent'] as const) {
    await act(async () => root?.unmount())
    editor?.dispose()
    document.body.replaceChildren()
    mount('sketch', locked)
    await showInspector()
    const scope = document.querySelector('[data-testid="inspector-edit-scope"]')
    expect(scope).toBeInstanceOf(HTMLFieldSetElement)
    expect((scope as HTMLFieldSetElement).disabled).toBe(true)
    const controls = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('.inspector input, .inspector select, .inspector textarea')]
    expect(controls.length).toBeGreaterThan(8)
    expect(controls.every(control => control.matches(':disabled'))).toBe(true)
    const before = editor!.state.doc
    const width = document.querySelector<HTMLInputElement>('input[aria-label="W"]')!
    await act(async () => {
      width.focus()
      width.value = '90'
      width.dispatchEvent(new Event('input', { bubbles: true }))
      width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor!.state.doc).toBe(before)
  }
})

test('Figma keeps style fields available and disables structural controls for an effectively locked layer', async () => {
  mount('figma', 'parent')
  await showInspector()
  expect(document.querySelector<HTMLInputElement>('input[aria-label="X"]')!.matches(':disabled')).toBe(false)
  expect(document.querySelector<HTMLButtonElement>('[data-testid="figma-quick-create-component"]')!.disabled).toBe(true)
  expect(document.querySelector<HTMLButtonElement>('[data-testid="figma-quick-mask"]')!.disabled).toBe(true)
})

test('multi-selection blocks spacing and restructuring when any layer is effectively locked', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('multi lock')
  const a = node('rectangle', 0, 0, 30, 20), b = node('rectangle', 50, 0, 30, 20), frame = node('frame', 0, 40, 120, 80)
  frame.locked = true
  frame.children = [b.id]
  doc.nodes = { [a.id]: a, [b.id]: b, [frame.id]: frame }
  doc.pages[0].children = [a.id, frame.id]
  const instance = editor = new Editor(doc)
  instance.select([a.id, b.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><MultiSelectionInspector editor={instance} nodes={[instance.state.doc.nodes[a.id], instance.state.doc.nodes[b.id]]} /></PendingEditContext.Provider>))
  expect(document.querySelector('input[aria-label="水平间距"], input[aria-label="垂直间距"]')).toBeNull()
  expect(document.querySelector<HTMLInputElement>('input[aria-label="X"]')!.matches(':disabled')).toBe(true)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="透明度 %"]')!.matches(':disabled')).toBe(false)
  const group = [...document.querySelectorAll('button')].find(button => button.textContent === '编组')
  expect(group?.disabled).toBe(true)
  const before = instance.state.doc
  instance.transformSelection([1, 0, 0, 1, 12, 0])
  expect(instance.state.doc).toBe(before)
})

test('layer rows show inherited lock and hidden state and a lock sweep is one undo', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('layer rows')
  const frame = node('frame', 0, 0, 200, 120)
  const child = node('rectangle', 10, 10, 20, 20)
  const other = node('rectangle', 40, 10, 20, 20)
  frame.name = 'Board'
  child.name = 'Child'
  other.name = 'Other'
  frame.locked = true
  frame.visible = false
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child, [other.id]: other }
  doc.pages[0].children = [frame.id, other.id]
  const instance = editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Layers editor={instance} showPages={false} />))
  const childRow = document.querySelector<HTMLElement>(`[data-testid="layer-${child.id}"]`)!
  expect(childRow.dataset.inheritedLock).toBe('true')
  expect(childRow.dataset.inheritedHidden).toBe('true')
  expect(childRow.classList.contains('hidden-layer')).toBe(true)
  expect(childRow.classList.contains('inherited-lock')).toBe(true)
  expect(childRow.querySelector('[data-layer-toggle="lock"]')?.getAttribute('aria-pressed')).toBe('true')
  frame.locked = false
  frame.visible = true
  await act(async () => instance.change('reset flags', draft => {
    draft.nodes[frame.id].locked = false
    draft.nodes[frame.id].visible = true
  }))
  const otherButton = document.querySelector<HTMLButtonElement>(`[data-testid="layer-${other.id}"] [data-layer-toggle="lock"]`)!
  const frameButton = document.querySelector<HTMLButtonElement>(`[data-testid="layer-${frame.id}"] [data-layer-toggle="lock"]`)!
  await act(async () => otherButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })))
  expect(instance.state.doc.nodes[other.id].locked).toBe(true)
  await act(async () => instance.undo())
  expect(instance.state.doc.nodes[other.id].locked).toBe(false)
  document.elementFromPoint = () => frameButton.closest('[data-layer-id]')
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number
    constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
    }
  }
  const pointer = (type: string, y: number) => new PointerEventPolyfill(type, { bubbles: true, button: 0, pointerId: 1, clientX: 4, clientY: y })
  await act(async () => {
    otherButton.dispatchEvent(pointer('pointerdown', 1))
    otherButton.dispatchEvent(pointer('pointermove', 20))
    otherButton.dispatchEvent(pointer('pointerup', 20))
  })
  expect(instance.state.doc.nodes[other.id].locked).toBe(true)
  expect(instance.state.doc.nodes[frame.id].locked).toBe(true)
  instance.undo()
  expect(instance.state.doc.nodes[other.id].locked).toBe(false)
  expect(instance.state.doc.nodes[frame.id].locked).toBe(false)
})
