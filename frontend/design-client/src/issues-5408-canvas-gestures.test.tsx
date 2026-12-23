// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { allParents, worldMatrix } from './geometry'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
    },
  }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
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
  vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)' }))
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  applyInterfaceLayout('sketch')
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const textEditor = () => mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')

async function renderCanvas() {
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
}

async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    for (const fn of batch) fn(performance.now())
  })
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

test('#5408.2 Option-drag copy across boards publishes target-local live geometry and commits on the destination board', async () => {
  const doc = blank('Option drag boards')
  const artA = node('frame', 500, 200, 300, 200)
  artA.name = 'ArtA'
  const r1 = node('rectangle', 20, 20, 40, 40)
  r1.name = 'R1'
  artA.children = [r1.id]
  const artB = node('frame', 1000, 200, 300, 200)
  artB.name = 'ArtB'
  doc.nodes = { [artA.id]: artA, [r1.id]: r1, [artB.id]: artB }
  doc.pages[0].children = [artA.id, artB.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([r1.id])
  await renderCanvas()
  const before = editor.state.doc

  // R1 center world (540, 240); drag to ArtB local (30, 30) top-left via its
  // center world (1050, 250).
  await act(async () => pointer('pointerdown', 540, 240, { altKey: true }))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointermove', 1050, 250, { altKey: true }))
  await flushFrames()
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(r1.id)
  const live = editor.liveGeometry?.patches[copy]?.transform
  expect(live).toBeDefined()
  expect(live![4]).toBeCloseTo(30, 6)
  expect(live![5]).toBeCloseTo(30, 6)

  await act(async () => pointer('pointerup', 1050, 250, { altKey: true }))
  await flushFrames()
  const after = editor.state.doc
  expect(editor.state.selection).toEqual([copy])
  expect(allParents(after).get(copy)).toBe(artB.id)
  expect(after.nodes[copy].transform.slice(4)).toEqual([30, 30])
  expect(allParents(after).get(r1.id)).toBe(artA.id)
  expect(after.nodes[r1.id].transform).toEqual(before.nodes[r1.id].transform)
  const copyWorld = worldMatrix(after, copy)
  expect(copyWorld.slice(4)).toEqual([1030, 230])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#5408.5 leaving a text node selection via undo closes the inline text editor', async () => {
  const doc = blank('Text editor selection')
  const text = node('text', 50, 50, 200, 60)
  text.text = 'Hello'
  text.fontSize = 20
  text.textStyle = defaultTextStyle()
  const rect = node('rectangle', 350, 50, 80, 80)
  doc.nodes = { [text.id]: text, [rect.id]: rect }
  doc.pages[0].children = [text.id, rect.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([rect.id])
  await renderCanvas()

  // Step 1 records rect as its pre-change selection.
  await act(async () => { editor.update([rect.id], { width: 120 }) })
  // Step 2 records the current text selection while editing the rect.
  await act(async () => editor.select([text.id]))
  await act(async () => { editor.update([rect.id], { width: 130 }) })

  await act(async () => host().dispatchEvent(new MouseEvent('dblclick', {
    bubbles: true, cancelable: true, clientX: 55, clientY: 60,
  })))
  expect(editor.state.selection).toEqual([text.id])
  expect(textEditor()).not.toBeNull()

  // First undo restores step 2's selection, which still owns the text node.
  await act(async () => { editor.undo() })
  expect(editor.state.selection).toEqual([text.id])
  expect(textEditor()).not.toBeNull()

  // Second undo restores the rect selection; the text editor must close.
  await act(async () => { editor.undo() })
  expect(editor.state.selection).toEqual([rect.id])
  expect(textEditor()).toBeNull()
})
