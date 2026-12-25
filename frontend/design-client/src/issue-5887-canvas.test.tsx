// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { ReviewsPanel } from './ReviewsPanel'
import { blank, node, paint, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayout } from './interface-layout'
import { reviewPoint } from './ReviewsPanel'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let frames: Map<number, FrameRequestCallback>
let frameId: number

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.reset()
  applyInterfaceLayout('sketch')
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('issue-5887'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

function pointer(type: string, x: number, y: number, target: Element | Window = host(), pointerId = 9) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function mountCanvas(nodes: DesignNode[], withReviews = true) {
  const doc = blank('issue-5887')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = nodes.map(n => n.id)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<>{<Canvas editor={editor} />}{withReviews && <ReviewsPanel editor={editor} />}</>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
}

test('comments tool hover highlights the attach target', async () => {
  const rect = node('rectangle', 100, 100, 200, 160)
  rect.fills = [paint('#ff0000')]
  await mountCanvas([rect])
  await act(async () => { editor.set({ tool: 'comments' }) })
  await act(async () => { pointer('pointermove', 150, 150) })
  await flushFrames()
  expect(editor.state.hover).toBe(rect.id)
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')).toBe(rect.id)
})

test('placing a comment keeps the attached layer highlighted while composing', async () => {
  const rect = node('rectangle', 100, 100, 200, 160)
  rect.fills = [paint('#ff0000')]
  await mountCanvas([rect])
  await act(async () => { editor.set({ tool: 'comments' }) })
  await act(async () => {
    pointer('pointerdown', 150, 150)
    pointer('pointerup', 150, 150)
  })
  expect(editor.state.commentDraft?.nodeId).toBe(rect.id)
  await act(async () => { editor.hoverLayer(null, 'canvas') })
  await flushFrames()
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')).toBe(rect.id)
})

test('dragging a Sketch comment pin highlights and retargets the layer under the pointer', async () => {
  const a = node('rectangle', 100, 100, 200, 160)
  const b = node('rectangle', 300, 100, 200, 160)
  a.fills = [paint('#ff0000')]
  b.fills = [paint('#0000ff')]
  await mountCanvas([a, b])
  const pageId = editor.state.page
  const review = {
    id: 'review-1', pageId, nodeId: a.id, position: { x: 50, y: 50 }, kind: 'comment' as const,
    resolved: false, messages: [{ id: 'm-1', author: 'Local user', text: 'Pin', createdAt: 1 }],
  }
  await act(async () => {
    editor.change('Add local comment', doc => { doc.reviews = [review] })
  })
  await flushFrames()
  const pin = mount.querySelector<SVGGElement>('[data-testid="review-pins"] [role="button"]')!
  expect(pin).not.toBeNull()
  const from = reviewPoint(editor, review)
  expect(from).toEqual({ x: 150, y: 150 })
  await act(async () => {
    pointer('pointerdown', from.x, from.y, pin)
    pointer('pointermove', 400, 180, dom.window)
  })
  expect(editor.state.hover).toBe(b.id)
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')).toBe(b.id)
  await act(async () => { pointer('pointerup', 400, 180, dom.window) })
  await flushFrames()
  const moved = editor.state.doc.reviews!.find(item => item.id === review.id)!
  expect(moved.nodeId).toBe(b.id)
  expect(moved.position).toEqual({ x: 100, y: 80 })
})

test('clicking a resolved Sketch pin opens its non-empty detail panel', async () => {
  interfacePreference.set({ uiMode: 'sketch', sketchComments: true, sketchResolved: true })
  const rect = node('rectangle', 100, 100, 200, 160)
  rect.fills = [paint('#ff0000')]
  const doc = blank('Resolved pin')
  doc.schemaVersion = 10
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  doc.reviews = [{
    id: 'resolved-1', pageId: doc.pages[0].id, nodeId: rect.id, position: { x: 50, y: 50 },
    kind: 'comment', resolved: true,
    messages: [{ id: 'm-1', author: 'Local user', text: 'Resolved note body', createdAt: 1 }],
  }]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<><Canvas editor={editor} /><ReviewsPanel editor={editor} /></>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
  const pin = mount.querySelector<SVGGElement>('[data-testid="review-pins"] [role="button"]')!
  expect(pin).not.toBeNull()
  await act(async () => {
    pointer('pointerdown', 150, 150, pin)
    pointer('pointerup', 150, 150, dom.window)
  })
  await flushFrames()
  expect(editor.state.commentSelection).toBe('resolved-1')
  const panel = mount.querySelector<HTMLElement>('.local-reviews')!
  expect(panel.textContent).toContain('Resolved note body')
  expect(panel.querySelector('textarea')).not.toBeNull()
})
