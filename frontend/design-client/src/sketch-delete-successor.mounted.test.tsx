// Mounted layer list plus canvas shortcut. The surface is the only stand-in.
// This does not claim an OS window, GPU pixels, or official Sketch desktop.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, node, uid, type DesignNode } from './model'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM, root: Root, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank())
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function shape(name: string, x: number) {
  const layer = node('rectangle', x, 16, 72, 48)
  layer.name = name
  return layer
}

async function renderGroup(children: DesignNode[]) {
  const document = blank('合成形状')
  const frame = node('frame', 40, 40, 360, 240)
  const group = node('group', 24, 24, 280, 160)
  frame.name = '画框'
  group.name = '编组'
  group.children = children.map(layer => layer.id)
  frame.children = [group.id]
  const other = shape('Other page', 20)
  for (const item of [frame, group, ...children, other]) document.nodes[item.id] = item
  document.pages[0].children = [frame.id]
  document.pages.push({ ...document.pages[0], id: uid(), name: '第二页', children: [other.id] })
  await act(async () => { editor.load(document) })
  await act(async () => {
    root.render(<><Layers editor={editor} showPages={false} /><Canvas editor={editor} /></>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  return { group, other }
}

function row(name: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(element => element.getAttribute('aria-label') === name)
  expect(item, name).toBeTruthy()
  return item!
}

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

async function backspace(target: EventTarget) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true }))
  })
}

test('clicking Card B and pressing Backspace selects Card A, then undo restores Card B', async () => {
  const cardC = shape('Card C', 16), cardB = shape('Card B', 104), cardA = shape('Card A', 192)
  const { other } = await renderGroup([cardA, cardB, cardC])
  await click(row('编组').querySelector('button.disclosure')!)
  expect([...document.querySelectorAll('[role="treeitem"]')].map(item => item.getAttribute('aria-label')))
    .toEqual(['画框', '编组', 'Card C', 'Card B', 'Card A'])
  await click(row('Card B'))
  expect(editor.state.selection).toEqual([cardB.id])
  expect(row('Card B').getAttribute('aria-selected')).toBe('true')
  await backspace(row('Card B'))
  expect(editor.state.doc.nodes[cardB.id]).toBeUndefined()
  expect(editor.state.selection).toEqual([cardA.id])
  expect(row('Card A').getAttribute('aria-selected')).toBe('true')
  expect(document.querySelector('[aria-label="Card B"]')).toBeNull()
  expect(editor.state.doc.nodes[other.id].name).toBe('Other page')
  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[cardB.id].name).toBe('Card B')
  expect(editor.state.selection).toEqual([cardB.id])
  expect(row('Card B').getAttribute('aria-selected')).toBe('true')
  await backspace(row('Card B'))
  expect(editor.state.selection).toEqual([cardA.id])
  expect(row('Card A').getAttribute('aria-selected')).toBe('true')
})
