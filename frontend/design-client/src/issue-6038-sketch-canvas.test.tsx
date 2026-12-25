// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasGuides } from './CanvasGuides'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'
import { SKETCH_NESTED_FRAME_FILLS } from './sketch-frame-defaults'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let root: Root | undefined, editor: Editor | undefined
let frames: Map<number, FrameRequestCallback>, frameId = 0

beforeEach(() => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  frames = new Map(); frameId = 0
  installTestGlobals({ requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId } })
  installTestGlobals({ cancelAnimationFrame: (id: number) => frames.delete(id) })
  installTestGlobals({ ResizeObserver: class { observe() {} disconnect() {} } })
  installTestGlobals({ devicePixelRatio: 1 })
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  installTestGlobals({ CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) } })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
})
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose(); editor = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  interfacePreference.reset()
})
const host = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
async function flushFrames(at = 0) {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(at) } })
}
async function renderCanvas(doc: DesignDocument) {
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  const mount = document.body.appendChild(document.createElement('div'))
  root = createRoot(mount)
  await act(async () => { root!.render(<Canvas editor={editor!} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  return editor
}

test('#6038 Sketch pinned/fixed edges draw dashed constraint guides', async () => {
  const doc = blank('sketch guides')
  doc.schemaVersion = 40
  const frame = node('frame', 0, 0, 320, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.constraints = { horizontal: 'start', vertical: 'end' }
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const ed = await renderCanvas(doc)
  await act(async () => ed.select([child.id]))
  const group = document.querySelector('[data-testid="figma-constraint-guides"]')
  expect(group).not.toBeNull()
  expect(group?.getAttribute('data-ui-mode')).toBe('sketch')
  expect([...group!.querySelectorAll('[data-testid="figma-constraint-guide"]')].map(line => line.getAttribute('data-constraint-edge')))
    .toEqual(['h-left', 'v-bottom'])
  await act(async () => ed.updateProperties([child.id], node => { node.constraints = { horizontal: 'scale', vertical: 'start' } }, 'constraints'))
  expect([...document.querySelectorAll('[data-testid="figma-constraint-guide"]')].map(line => line.getAttribute('data-constraint-edge')))
    .toEqual(['v-top'])
})

test('#6038 Sketch Frame hover shows last frame size and highlights target parent', async () => {
  const doc = blank('frame hover')
  doc.schemaVersion = 40
  const last = node('frame', 0, 0, 120, 80)
  const target = node('frame', 300, 0, 200, 160)
  doc.nodes = { [last.id]: last, [target.id]: target }
  doc.pages[0].children = [last.id, target.id]
  const ed = await renderCanvas(doc)
  await act(async () => { ed.select([last.id]) })
  await act(async () => { ed.set({ tool: 'frame' }) })
  await act(async () => { pointer('pointermove', 350, 40) })
  await flushFrames()
  const preview = document.querySelector('[data-testid="sketch-frame-size-preview"]')
  expect(preview).not.toBeNull()
  expect(preview?.getAttribute('width')).toBe('120')
  expect(preview?.getAttribute('height')).toBe('80')
  const parent = document.querySelector('[data-testid="sketch-target-parent"]')
  expect(parent?.getAttribute('data-node-id')).toBe(target.id)
})

test('#6038 drawing a nested Sketch Frame applies the alternating blue fill', async () => {
  const doc = blank('nested frame')
  doc.schemaVersion = 40
  const parent = node('frame', 300, 0, 300, 240)
  doc.nodes = { [parent.id]: parent }
  doc.pages[0].children = [parent.id]
  const ed = await renderCanvas(doc)
  await act(async () => { ed.set({ tool: 'frame' }) })
  await act(async () => { pointer('pointerdown', 320, 20) })
  await flushFrames()
  await act(async () => { pointer('pointermove', 420, 100) })
  await flushFrames()
  await act(async () => { pointer('pointerup', 420, 100) })
  const created = ed.state.doc.nodes[ed.state.selection[0]]
  expect(created.kind).toBe('frame')
  expect(created.fills[0]?.color).toBe(SKETCH_NESTED_FRAME_FILLS[0])
  expect(ed.state.doc.nodes[parent.id].children).toContain(created.id)
})

test('#6038 Sketch rulers follow the closest selected Frame origin', async () => {
  const doc = blank('rulers')
  doc.schemaVersion = 40
  const frame = node('frame', 120, 60, 300, 200)
  const child = node('rectangle', 20, 30, 80, 40)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.set({ rulers: true } as never)
  interfacePreference.set({ sketchGuides: true })
  const mount = document.body.appendChild(document.createElement('div'))
  root = createRoot(mount)
  await act(async () => root!.render(<CanvasGuides editor={editor!} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} intercept={() => false} />))
  await act(async () => editor!.select([child.id]))
  const corner = mount.querySelector('[data-testid="ruler-origin"]')
  expect(corner?.getAttribute('data-origin-x')).toBe('120')
  expect(corner?.getAttribute('data-origin-y')).toBe('60')
  expect(corner?.getAttribute('data-origin-source')).toBe('frame')
  await act(async () => editor!.select([]))
  expect(mount.querySelector('[data-testid="ruler-origin"]')?.getAttribute('data-origin-source')).toBe('page')
})
