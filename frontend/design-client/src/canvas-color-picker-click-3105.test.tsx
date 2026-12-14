// Mounted Canvas regression for #3105. jsdom only: the published-pixel
// transport is a bounded canvas double, not a real GPU/browser frame.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node } from './model'
import { hasCanvasColorPicker } from './canvas-color-picker'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  // Bounded 1x1 published-pixel transport; the loupe's 9x9 read is filler.
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (this.dataset.frameVisible !== 'true') return null
    return {
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4).fill(0).map((_value, index) => [18, 52, 86, 255][index % 4]),
      }),
      drawImage: () => {}, clearRect: () => {},
    }
  })
  vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)' }))
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.reset()
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); shortcutPreference.set('figma-like')
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event); return event
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown') {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  host().dispatchEvent(event); return event
}
async function render(profile: 'figma-like' | 'sketch-like', uiMode: 'figma' | 'sketch') {
  shortcutPreference.set(profile); interfacePreference.set({ uiMode })
  const rectangle = node('rectangle', 100, 100, 200, 160)
  rectangle.fills[0].color = '#94a3b8'
  const doc = blank('Eyedropper click'); doc.nodes[rectangle.id] = rectangle; doc.pages[0].children = [rectangle.id]
  editor.load(doc); editor.select([rectangle.id])
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus()
  return rectangle
}
async function activate(value: string, options: KeyboardEventInit) {
  await act(async () => { key(value, options); for (let i = 0; i < 10; i++) await Promise.resolve() })
}
function normalClick() {
  // Promise.resolve is intentionally not awaited between down and up: a real
  // click releases before the asynchronous published-pixel readback resolves.
  return act(async () => {
    pointer('pointerdown', 150, 150)
    pointer('pointerup', 150, 150)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
}
const fill = (id: string) => editor.state.doc.nodes[id].fills[0].color

for (const activation of [
  { name: 'Figma I', profile: 'figma-like' as const, uiMode: 'figma' as const, value: 'i', options: { code: 'KeyI' } },
  { name: 'Sketch Control+C', profile: 'sketch-like' as const, uiMode: 'sketch' as const, value: 'c', options: { code: 'KeyC', ctrlKey: true } },
]) test(`${activation.name}: a normal click samples once and exits the shortcut-activated eyedropper`, async () => {
  const rectangle = await render(activation.profile, activation.uiMode)
  await activate(activation.value, activation.options)
  expect(editor.state.tool).toBe('eyedropper')
  expect(hasCanvasColorPicker(editor)).toBe(true)
  const transitions: string[] = []
  const unsubscribe = editor.subscribe(() => {
    if (transitions.at(-1) !== editor.state.tool) transitions.push(editor.state.tool)
  })

  await normalClick()

  expect(fill(rectangle.id)).toBe('#123456')
  expect(editor.state.tool).toBe('select')
  expect(hasCanvasColorPicker(editor)).toBe(false)
  expect(transitions.filter(tool => tool === 'select')).toHaveLength(1)
  unsubscribe()
  const after = editor.state.doc
  await act(async () => editor.undo())
  expect(fill(rectangle.id)).toBe('#94a3b8')
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(after)
})

test('negative control: a modified Space click neither samples nor exits, and a later normal click still samples', async () => {
  const rectangle = await render('sketch-like', 'sketch')
  await activate('c', { code: 'KeyC', ctrlKey: true })
  expect(editor.state.tool).toBe('eyedropper')
  await act(async () => key(' ', { code: 'Space' }))
  await normalClick()
  expect(fill(rectangle.id)).toBe('#94a3b8')
  expect(editor.state.tool).toBe('eyedropper')
  expect(hasCanvasColorPicker(editor)).toBe(true)
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))

  await normalClick()
  expect(fill(rectangle.id)).toBe('#123456')
  expect(editor.state.tool).toBe('select')
  expect(hasCanvasColorPicker(editor)).toBe(false)
})

test('negative control: pointercancel while the click readback is in flight exits without authoring', async () => {
  const rectangle = await render('figma-like', 'figma')
  await activate('i', { code: 'KeyI' })
  expect(editor.state.tool).toBe('eyedropper')
  await act(async () => {
    pointer('pointerdown', 150, 150)
    pointer('pointercancel', 150, 150)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(fill(rectangle.id)).toBe('#94a3b8')
  expect(editor.state.tool).toBe('select')
  expect(hasCanvasColorPicker(editor)).toBe(false)
  expect(editor.canUndo).toBe(false)
})
