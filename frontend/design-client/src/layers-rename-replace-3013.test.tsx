// Mounted React replay for issue #3013: the inline layer rename starts with the
// whole existing name selected, so typing replaces it. This does not run
// Electron or a native Linux GUI.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { blank, node } from './model'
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

async function mount(target: Editor) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Layers editor={target} showPages={false} />) })
  return host
}
const press = (element: Element, init: KeyboardEventInit) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
const renameInput = () => document.querySelector<HTMLInputElement>('.layer-rename input')
/** jsdom leaves the caret collapsed at the start on focus; Chromium leaves it
 * at the end when the field did not select the existing name. Model both: a
 * selected range is replaced, otherwise the typed text appends. */
function typeInto(input: HTMLInputElement, text: string) {
  const start = input.selectionStart ?? input.value.length
  const end = input.selectionEnd ?? start
  const from = start === end ? input.value.length : start
  const to = start === end ? input.value.length : end
  const next = input.value.slice(0, from) + text + input.value.slice(to)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, next)
  input.setSelectionRange(from + text.length, from + text.length)
  input.dispatchEvent(new Event('input', { bubbles: true }))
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
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('issue #3013: Sketch F2 rename replaces the old name, and Escape keeps it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank(), layer = node('rectangle')
  layer.name = '矩形'
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  editor = new Editor(doc)
  editor.select([layer.id])
  await mount(editor)
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${layer.id}"]`)!

  await act(async () => { press(row, { key: 'F2' }) })
  expect(editor.state.renamingLayer).toBe(layer.id)
  const input = renameInput()!
  expect(input.value).toBe('矩形')
  // The whole existing name is selected so the first typed character replaces it.
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2])

  const nextName = 'ABCDEFG新图层名称'
  typeInto(input, nextName)
  expect(input.value).toBe(nextName)
  await act(async () => { press(input, { key: 'Enter' }) })
  expect(editor.state.doc.nodes[layer.id].name).toBe(nextName)
  expect(editor.state.renamingLayer).toBeNull()

  // Escape still cancels the draft and leaves the committed name untouched.
  await act(async () => { press(row, { key: 'F2' }) })
  expect(editor.state.renamingLayer).toBe(layer.id)
  const cancelled = renameInput()!
  typeInto(cancelled, '不会保存的名字')
  expect(cancelled.value).toBe('不会保存的名字')
  await act(async () => { press(cancelled, { key: 'Escape' }) })
  expect(editor.state.doc.nodes[layer.id].name).toBe(nextName)
  expect(editor.state.renamingLayer).toBeNull()
})
