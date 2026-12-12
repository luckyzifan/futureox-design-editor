// Mounted Layers/Editor regression for Figma list selection semantics.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Layers } from './Layers'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()
let dom: any, root: Root, editor: Editor, ids: Record<string, string>
beforeEach(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://design.invalid' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('List selection'), names = ['Alpha', 'Beta', 'Gamma', 'Delta']
  const nodes = names.map((name, index) => {
    const item = node('rectangle', index * 60, 0, 40, 40)
    item.name = name
    return item
  })
  ids = Object.fromEntries(nodes.map(item => [item.name, item.id]))
  for (const item of nodes) doc.nodes[item.id] = item
  doc.pages[0].children = nodes.map(item => item.id)
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: .5 } })
  root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(<Layers editor={editor} showPages={false} />))
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
})
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!

test('a canvas selection anchors a following layer-list Shift range', async () => {
  await act(async () => editor.select([ids.Alpha]))
  await act(async () => {
    row(ids.Delta).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
  })
  expect([...editor.state.selection].sort()).toEqual([ids.Alpha, ids.Beta, ids.Gamma, ids.Delta].sort())
})

test('double-clicking the type icon zooms to the layer in Figma layout', async () => {
  await act(async () => editor.select([]))
  expect(editor.state.view.zoom).toBe(.5)
  await act(async () => {
    row(ids.Alpha).querySelector('[data-layer-type-icon]')!.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: 20, clientY: 20,
    }))
    for (let index = 0; index < 4; index++) await Promise.resolve()
  })
  expect(editor.state.selection).toEqual([ids.Alpha])
  expect(editor.state.view.zoom).toBeGreaterThan(1)
})

test('clicking the empty area below the last row clears the selection', async () => {
  await act(async () => editor.select([ids.Alpha]))
  const list = document.querySelector<HTMLElement>('.layer-list')!
  await act(async () => list.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientY: 700 })))
  expect(editor.state.selection).toEqual([])
})