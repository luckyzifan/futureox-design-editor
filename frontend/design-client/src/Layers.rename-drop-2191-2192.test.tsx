// Mounted React replay of the layer panel for issues #2191/#2192. This does not
// run Electron, a GPU canvas, or the native desktop build. Pointer capture and
// resize notifications are simulated because jsdom performs no hit testing or
// layout.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { layerDropPlan, layerDropPosition } from './layer-drop'
import { layerTreeRows } from './layer-tree'
import { blank, defaultLayout, node } from './model'
import { interfacePreference } from './interface-preference'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<html><body></body></html>')
  for (const key of ['window', 'document', 'navigator'] as const) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()

type ObserverRecord = { callback: ResizeObserverCallback; targets: Set<Element>; connected: boolean }
let dom: JSDOM, root: Root | undefined, editor: Editor | undefined
let observers: ObserverRecord[] = []

const treeList = () => document.querySelector<HTMLDivElement>('.layer-list[role="tree"]')
const observerFor = (target: Element) => observers.find(record => record.connected && record.targets.has(target))
function fireResize(record: ObserverRecord, height: number) {
  if (!record.connected || record.targets.size === 0) return
  record.callback([{ contentRect: { height } } as ResizeObserverEntry], record as unknown as ResizeObserver)
}
const rect = (top: number, height: number): DOMRect => ({
  left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}),
})

async function mount(target: Editor) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Layers editor={target} showPages={false} />) })
  return host
}
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const press = (element: Element, init: KeyboardEventInit) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
const renameInput = () => document.querySelector<HTMLInputElement>('.layer-rename input')
/** Simulates the Chromium retargeting after the row sets pointer capture: the
 * dblclick arrives on the row, and the name is recovered from elementFromPoint. */
async function doubleClickName(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!
  const name = row.querySelector('.layer-name:not(.layer-rename)')!
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => name })
  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
}
function pointerEvent(type: string, clientX: number, clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  return event
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'] as const)
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  observers = []
  vi.stubGlobal('ResizeObserver', class {
    targets = new Set<Element>()
    record: ObserverRecord
    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, targets: this.targets, connected: true }
      observers.push(this.record)
    }
    observe(target: Element) { this.targets.add(target) }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear(); this.record.connected = false }
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
  HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }
  interfacePreference.reset()
  closeLayerFind()
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  closeLayerFind()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('issue #2191: double-clicking a layer name opens inline rename in Figma and Sketch', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank(), a = node('rectangle'), b = node('rectangle')
  a.name = 'Alpha'; b.name = 'Beta'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [b.id, a.id]
  editor = new Editor(doc)
  await mount(editor)

  await doubleClickName(a.id)
  expect(editor.state.renamingLayer).toBe(a.id)
  const input = renameInput()!
  expect(input).not.toBeNull()
  expect(input.getAttribute('aria-label')).toBe('重命名图层')
  // Escape cancels without touching the document.
  await act(async () => { press(input, { key: 'Escape' }) })
  expect(editor.state.renamingLayer).toBeNull()
  expect(editor.state.doc.nodes[a.id].name).toBe('Alpha')
  expect(editor.canUndo).toBe(false)

  // Sketch keeps the same name rename; its icon double-click still zooms.
  await act(async () => interfacePreference.set({ uiMode: 'sketch' }))
  await doubleClickName(a.id)
  expect(editor.state.renamingLayer).toBe(a.id)
  await act(async () => { press(renameInput()!, { key: 'Escape' }) })
  const iconRow = document.querySelector<HTMLElement>(`[data-testid="layer-${b.id}"]`)!
  const icon = iconRow.querySelector('[data-layer-type-icon]')!
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => icon })
  await act(async () => { iconRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
  expect(editor.state.renamingLayer).toBeNull()
  expect(editor.state.selection).toEqual([b.id])
})

test('#3013 F2 rename selects the whole old name so typing replaces it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank(), a = node('rectangle')
  a.name = '矩形'
  doc.nodes = { [a.id]: a }
  doc.pages[0].children = [a.id]
  editor = new Editor(doc)
  await mount(editor)
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${a.id}"]`)!
  row.focus()
  await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })) })
  expect(editor.state.renamingLayer).toBe(a.id)
  const input = renameInput()!
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(2)
})

test('issue #2191: Tab and Shift+Tab commit the name and chain rename through visible rows', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank()
  const layers = Array.from({ length: 20 }, (_, index) => {
    const layer = node('rectangle')
    layer.name = `Layer ${index}`
    doc.nodes[layer.id] = layer
    return layer
  })
  // Storage is back-to-front; the list shows Layer 00 at the top.
  doc.pages[0].children = [...layers].reverse().map(layer => layer.id)
  editor = new Editor(doc)
  await mount(editor)
  const observer = observerFor(treeList()!)!
  await act(async () => fireResize(observer, 96))

  await doubleClickName(layers[11].id)
  type(renameInput()!, 'Layer 11 renamed')
  await act(async () => { press(renameInput()!, { key: 'Tab' }) })
  expect(editor.state.doc.nodes[layers[11].id].name).toBe('Layer 11 renamed')
  expect(editor.state.renamingLayer).toBe(layers[12].id)
  expect(editor.state.selection).toEqual([layers[12].id])
  let next = renameInput()!
  expect(next).not.toBeNull()
  expect(document.activeElement).toBe(next)
  expect((document.activeElement as Element).closest('[data-layer-toggle]')).toBeNull()

  // Three more Tabs cross the virtual window and scroll each target into view.
  for (let step = 13; step <= 15; step++) {
    await act(async () => { press(renameInput()!, { key: 'Tab' }) })
    expect(editor.state.renamingLayer).toBe(layers[step].id)
    expect((document.activeElement as Element).closest('[data-layer-toggle]')).toBeNull()
  }
  expect(treeList()!.scrollTop).toBe(16 * 32 - 96)
  expect(document.querySelector(`[data-testid="layer-${layers[15].id}"]`)).not.toBeNull()
  expect((document.activeElement as Element).closest('.layer-rename')).not.toBeNull()

  // Shift+Tab walks back the same visible order.
  await act(async () => { press(renameInput()!, { key: 'Tab', shiftKey: true }) })
  expect(editor.state.renamingLayer).toBe(layers[14].id)
  expect(editor.state.doc.nodes[layers[15].id].name).toBe('Layer 15')
  await act(async () => { press(renameInput()!, { key: 'Tab', shiftKey: true }) })
  expect(editor.state.renamingLayer).toBe(layers[13].id)
  expect((document.activeElement as Element).closest('[data-layer-toggle]')).toBeNull()
})

test('issue #2192: an expanded container bottom edge inserts as its first child', async () => {
  const doc = blank()
  const frame = node('frame', 0, 0, 200, 200), a = node('rectangle'), b = node('rectangle'), top = node('rectangle')
  frame.name = 'Frame A'; a.name = 'Item A'; b.name = 'Item B'; top.name = 'Top Rect'
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b, [top.id]: top }
  doc.pages[0].children = [frame.id, top.id]
  const page = doc.pages[0].id

  expect(layerDropPosition(true, .9, true)).toBe('first-child')
  expect(layerDropPosition(true, .9)).toBe('below')
  expect(layerDropPosition(true, .5, true)).toBe('inside')
  expect(layerDropPosition(false, .9, true)).toBe('below')
  // Freeform: appended painter order renders as the visual top child.
  expect(layerDropPlan(doc, page, [top.id], frame.id, 'first-child')).toEqual({ parent: frame.id })
  // The collapsed container keeps inserting as a page sibling below it.
  expect(layerDropPlan(doc, page, [top.id], frame.id, 'below')).toEqual({ parent: page, before: frame.id })
  // Flow containers lead their storage order instead of appending.
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  expect(layerDropPlan(doc, page, [top.id], frame.id, 'first-child', undefined, true)).toEqual({ parent: frame.id, before: a.id })
})

test('issue #2192: pointer drag under an expanded header targets the first child slot', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank()
  const frame = node('frame', 0, 0, 200, 200), a = node('rectangle'), b = node('rectangle'), top = node('rectangle')
  frame.name = 'Frame A'; a.name = 'Item A'; b.name = 'Item B'; top.name = 'Top Rect'
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b, [top.id]: top }
  doc.pages[0].children = [frame.id, top.id]
  editor = new Editor(doc)
  await mount(editor)

  const frameRow = () => document.querySelector<HTMLElement>(`[data-testid="layer-${frame.id}"]`)!
  await act(async () => { frameRow().querySelector<HTMLButtonElement>('button.disclosure')!.click() })
  expect(frameRow().getAttribute('aria-expanded')).toBe('true')

  const listEl = treeList()!, innerEl = listEl.firstElementChild as HTMLDivElement
  const topRow = document.querySelector<HTMLElement>(`[data-testid="layer-${top.id}"]`)!
  listEl.getBoundingClientRect = () => rect(0, 300)
  innerEl.getBoundingClientRect = () => rect(0, 4 * 32)
  topRow.getBoundingClientRect = () => rect(0, 32)
  frameRow().getBoundingClientRect = () => rect(32, 32)
  document.elementFromPoint = () => frameRow()

  await act(async () => { topRow.dispatchEvent(pointerEvent('pointerdown', 80, 16)) })
  await act(async () => { topRow.dispatchEvent(pointerEvent('pointermove', 3, 32 + 0.88 * 32)) })
  expect(frameRow().getAttribute('data-drop-position')).toBe('first-child')

  await act(async () => { topRow.dispatchEvent(pointerEvent('pointerup', 3, 32 + 0.88 * 32)) })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([a.id, b.id, top.id])
  expect(layerTreeRows(editor.state.doc, editor.state.page, new Set(), '').map(row => row.id))
    .toEqual([frame.id, top.id, b.id, a.id])
})

test('issue #2192: closing Find restores the tree height and reveals the selected layer', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank()
  const layers = Array.from({ length: 40 }, (_, index) => {
    const layer = node('rectangle')
    layer.name = `Layer ${index}`
    doc.nodes[layer.id] = layer
    return layer
  })
  doc.pages[0].children = [...layers].reverse().map(layer => layer.id)
  editor = new Editor(doc)
  await mount(editor)

  const rendered = () => document.querySelectorAll('.layer-list[role="tree"] [role="treeitem"]').length
  const treeObserver = observerFor(treeList()!)!
  await act(async () => fireResize(treeObserver, 640))
  expect(rendered()).toBe(32)

  await act(async () => { requestLayerFind() })
  expect(document.querySelector('[data-layer-find="open"]')).not.toBeNull()
  expect(treeList()).toBeNull()
  // Choosing a deep find result selects it while the tree is unmounted.
  await act(async () => editor!.select([layers[34].id]))
  // The observer that watched the unmounted tree must not leak a zero height.
  fireResize(treeObserver, 0)

  await act(async () => { closeLayerFind() })
  const nextList = treeList()!
  expect(nextList).not.toBeNull()
  const nextObserver = observerFor(nextList)!
  expect(nextObserver).toBeDefined()
  // Zero reads from swapping/hidden containers are ignored.
  await act(async () => fireResize(nextObserver, 0))
  expect(rendered()).toBeGreaterThan(12)
  await act(async () => fireResize(nextObserver, 640))
  expect(rendered()).toBeGreaterThan(12)
  // The selected row (index 34) is scrolled into the viewport.
  expect(nextList.scrollTop).toBe((34 + 1) * 32 - 640)
  expect(document.querySelector(`[data-testid="layer-${layers[34].id}"]`)).not.toBeNull()
})