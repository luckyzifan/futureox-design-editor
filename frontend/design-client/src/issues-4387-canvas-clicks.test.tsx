// Actual mounted Canvas with the render-device boundary replaced; no browser,
// GPU or pixel claim. Pointer clicks, context-menu targeting and rotation are
// verified through the production Canvas and Editor/WASM.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignNode } from './model'
import { selectionMetric } from './selection-properties'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  const doc = blank('Canvas click issues'); doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let index = 0; index < 6; index++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    batch.forEach(fn => fn(performance.now()))
  })
}

test('#5427 rotating a frame child and releasing near the start keeps the child selected', async () => {
  const parent = node('frame', 80, 60, 360, 280)
  const child = node('rectangle', 100, 80, 100, 70)
  parent.children = [child.id]
  await render([parent, child], [parent.id])
  await act(async () => editor.select([child.id]))
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-2"]')!
  expect(handle).toBeTruthy()
  const anchor = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  await act(async () => pointer('pointerdown', anchor.x, anchor.y, {}, handle))
  await act(async () => pointer('pointermove', anchor.x + 80, anchor.y + 100))
  await flushFrames()
  const back = { x: anchor.x + 1, y: anchor.y }
  await act(async () => pointer('pointermove', back.x, back.y))
  await flushFrames()
  await act(async () => pointer('pointerup', back.x, back.y))
  expect(editor.state.selection).toEqual([child.id])
  expect(editor.interactionActive).toBe(false)
})

test('#4387 Figma rotation hotspot swallows neither a blank click nor an intentional rotation drag', async () => {
  const shape = node('rectangle', 100, 100, 80, 60)
  const before = await render([shape])
  await act(async () => editor.select([shape.id]))
  let handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-2"]')!
  expect(handle).toBeTruthy()
  const anchor = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  expect(anchor.x).toBeGreaterThan(180)
  expect(anchor.y).toBeGreaterThan(160)
  await act(async () => pointer('pointerdown', anchor.x, anchor.y, {}, handle))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointerup', anchor.x, anchor.y))
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)

  await act(async () => editor.select([shape.id]))
  handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-2"]')!
  const end = { x: anchor.x - 45, y: anchor.y - 15 }
  await act(async () => pointer('pointerdown', anchor.x, anchor.y, {}, handle))
  await act(async () => pointer('pointermove', end.x, end.y))
  await flushFrames()
  await act(async () => pointer('pointerup', end.x, end.y))
  expect(editor.state.selection).toEqual([shape.id])
  expect(selectionMetric(editor.state.doc.nodes[shape.id], 'rotation', editor.state.doc)).not.toBeCloseTo(0, 3)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#4387 right-click in the empty gap inside a multi-selection bbox keeps the selection and opens its menu', async () => {
  const a = node('rectangle', 100, 100, 40, 40), b = node('rectangle', 200, 100, 40, 40)
  const before = await render([a, b])
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => {
    host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 170, clientY: 120, button: 2 }))
  })
  expect(editor.state.selection).toEqual([a.id, b.id])
  const menu = document.querySelector<HTMLElement>('.canvas-context-menu:not(.canvas-context-submenu)')!
  expect(menu).toBeTruthy()
  expect(menu.dataset.menuOrigin).toBe('canvas')
  expect(menu.querySelector('[data-menu-command="group"]')).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="cut"]')).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="duplicate"]')).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="delete"]')).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="toggle-rulers"]')).toBeNull()
  expect(editor.state.doc).toBe(before)
})
