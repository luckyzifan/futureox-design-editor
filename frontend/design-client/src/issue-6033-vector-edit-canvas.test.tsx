import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, stroke, type DesignDocument, type Network } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { apply, worldMatrix } from './geometry'
import { constrainToDirection } from './pen-geometry'
import { endQuadTransform, requestQuadTransform } from './quad-transform-session'
import { vectorVertexKey } from './vector-multi-edit'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>')
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage', 'SVGElement',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  frames = new Map(); frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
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
  shortcutPreference.set('sketch-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const host = () => {
  const element = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!element) throw new Error('canvas missing')
  return element
}

async function render(doc: DesignDocument) {
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function runFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
  })
}

function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new dom.window.KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event)
  return event
}

function lineDocument() {
  const doc = blank('line')
  doc.schemaVersion = 19
  const shape = node('vector', 100, 100, 100, 100)
  shape.fills = []
  shape.strokes = [stroke('#111827', 3)]
  shape.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

function curvedDocument() {
  const doc = blank('curved')
  doc.schemaVersion = 19
  const shape = node('vector', 100, 100, 180, 120)
  shape.fills = []
  shape.strokes = [stroke('#111827', 3)]
  shape.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 180, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', c1: { x: 60, y: 30 }, c2: { x: 120, y: 30 } }],
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

function squareNetwork(id: string): Network {
  return {
    fillRule: 'nonzero',
    vertices: [
      { id: `${id}0`, x: 0, y: 0 }, { id: `${id}1`, x: 100, y: 0 },
      { id: `${id}2`, x: 100, y: 100 }, { id: `${id}3`, x: 0, y: 100 },
    ],
    edges: [
      { id: `${id}e0`, from: `${id}0`, to: `${id}1` }, { id: `${id}e1`, from: `${id}1`, to: `${id}2` },
      { id: `${id}e2`, from: `${id}2`, to: `${id}3` }, { id: `${id}e3`, from: `${id}3`, to: `${id}0` },
    ],
  }
}

test('Sketch Cmd-drag bends a path segment and plain click/drag inserts a point', async () => {
  const { doc, shape } = lineDocument()
  await render(doc)
  await act(async () => { editor.select([shape.id]); editor.set({ tool: 'vector' }) })
  const edge = mount.querySelector('[data-testid="vector-edge-hit"]')
  expect(edge).not.toBeNull()
  if (!edge) return
  await act(async () => pointer('pointerdown', 150, 150, { metaKey: true }, edge))
  await act(async () => pointer('pointermove', 170, 130, { metaKey: true }))
  await runFrames()
  await act(async () => pointer('pointerup', 170, 130, { metaKey: true }))
  const bent = editor.state.doc.nodes[shape.id].network
  expect(bent?.edges[0].c1).toBeDefined()
  expect(bent?.edges[0].c2).toBeDefined()
  expect(bent?.vertices.map(vertex => apply(worldMatrix(editor.state.doc, shape.id), vertex)))
    .toEqual([{ x: 100, y: 100 }, { x: 200, y: 200 }])
  await act(async () => editor.undo())

  const straight = lineDocument()
  await render(straight.doc)
  await act(async () => { editor.select([straight.shape.id]); editor.set({ tool: 'vector' }) })
  const edge2 = mount.querySelector('[data-testid="vector-edge-hit"]')
  expect(edge2).not.toBeNull()
  if (!edge2) return
  await act(async () => pointer('pointerdown', 180, 150, {}, edge2))
  await act(async () => pointer('pointerup', 180, 150))
  let inserted = editor.state.doc.nodes[straight.shape.id].network
  expect(inserted?.vertices).toHaveLength(3)
  const insertedVertex = inserted?.vertices.find(vertex => vertex.x > 30 && vertex.x < 70)
  expect(insertedVertex).toBeDefined()
  await act(async () => editor.undo())

  const edge3 = mount.querySelector('[data-testid="vector-edge-hit"]')
  expect(edge3).not.toBeNull()
  if (!edge3) return
  await act(async () => pointer('pointerdown', 150, 150, {}, edge3))
  await act(async () => pointer('pointermove', 170, 130))
  await runFrames()
  await act(async () => pointer('pointerup', 170, 130))
  inserted = editor.state.doc.nodes[straight.shape.id].network
  expect(inserted?.vertices).toHaveLength(3)
  expect(inserted?.edges.some(item => item.c1 || item.c2)).toBe(true)
})

test('Shift-drag keeps the authored handle angle and only changes its length', async () => {
  const { doc, shape } = curvedDocument()
  await render(doc)
  await act(async () => { editor.select([shape.id]); editor.set({ tool: 'vector' }) })
  const handle = [...mount.querySelectorAll<SVGElement>('[data-testid="vector-control"]')]
    .find(element => element.getAttribute('data-control') === 'c1' && element.getAttribute('data-node-id') === shape.id)
  expect(handle).not.toBeNull()
  if (!handle) return
  await act(async () => pointer('pointerdown', 160, 130, {}, handle))
  await act(async () => pointer('pointermove', 200, 140, { shiftKey: true }))
  await runFrames()
  await act(async () => pointer('pointerup', 200, 140, { shiftKey: true }))
  const expectedWorld = constrainToDirection({ x: 100, y: 100 }, { x: 200, y: 140 }, { x: 60, y: 30 })
  const actual = editor.state.doc.nodes[shape.id].network?.edges[0].c1
  expect(actual?.x).toBeCloseTo(expectedWorld.x - 100, 6)
  expect(actual?.y).toBeCloseTo(expectedWorld.y - 100, 6)
})

test('clicking a Bézier control and pressing Backspace retracts only that handle', async () => {
  const { doc, shape } = curvedDocument()
  await render(doc)
  await act(async () => { editor.select([shape.id]); editor.set({ tool: 'vector' }) })
  const handle = mount.querySelector<SVGElement>('[data-testid="vector-control"][data-control="c1"]')
  expect(handle).not.toBeNull()
  if (!handle) return
  await act(async () => pointer('pointerdown', 160, 130, {}, handle))
  await act(async () => pointer('pointerup', 160, 130))
  expect(editor.state.editingHandle).toEqual({ nodeId: shape.id, edgeId: 'ab', control: 'c1' })
  await act(async () => key('Backspace'))
  const network = editor.state.doc.nodes[shape.id].network
  expect(network?.vertices).toHaveLength(2)
  expect(network?.edges[0].c1).toBeUndefined()
  expect(network?.edges[0].c2).toEqual({ x: 120, y: 30 })
})

test('Transform overlay renders edge midpoints and Cmd single-corner drag reaches perspective', async () => {
  const doc = blank('quad ui')
  doc.schemaVersion = 19
  const a = node('rectangle', 100, 100, 100, 100)
  a.fills = [paint('#0d99ff')]
  const b = node('rectangle', 300, 100, 100, 100)
  b.fills = [paint('#ef4444')]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  await render(doc)
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => { requestQuadTransform(editor) })
  expect(mount.querySelectorAll('[data-testid^="quad-transform-handle-"]').length).toBe(8)
  expect(mount.querySelectorAll('[data-testid^="quad-transform-edge-handle-"]').length).toBe(4)
  const corner = mount.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')
  expect(corner).not.toBeNull()
  if (!corner) return
  await act(async () => pointer('pointerdown', 100, 100, {}, corner))
  await act(async () => pointer('pointermove', 120, 110, { metaKey: true }, corner))
  await act(async () => pointer('pointerup', 120, 110, { metaKey: true }, corner))
  await act(async () => endQuadTransform(editor))
  const after = editor.state.doc
  expect(after.nodes[a.id].kind).toBe('vector')
  expect(after.nodes[b.id].kind).toBe('vector')
  expect(after.nodes[a.id].network).toBeDefined()
  expect(editor.canUndo).toBe(true)
})

test('group vector editing shows every shape, vertex marquee selects anchors, and X marquee works on open paths', async () => {
  const doc = blank('group vectors')
  doc.schemaVersion = 19
  const group = node('group', 0, 0, 500, 300)
  const a = node('vector', 100, 100, 100, 100)
  a.fills = [paint('#0d99ff')]
  a.network = squareNetwork('a')
  const b = node('vector', 300, 100, 100, 100)
  b.fills = [paint('#ef4444')]
  b.network = squareNetwork('b')
  group.children = [a.id, b.id]
  doc.nodes = { [group.id]: group, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [group.id]
  await render(doc)
  await act(async () => editor.select([group.id]))
  await act(async () => { key('Enter', { metaKey: true }) })
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.selection).toEqual([a.id, b.id])
  expect(mount.querySelectorAll('[data-testid="vector-anchor"]').length).toBe(8)
  await act(async () => pointer('pointerdown', 50, 50))
  await act(async () => pointer('pointermove', 450, 250))
  await runFrames()
  await act(async () => pointer('pointerup', 450, 250))
  expect(new Set(editor.state.editingVertices ?? [])).toEqual(new Set([
    vectorVertexKey(a.id, 'a0'), vectorVertexKey(a.id, 'a1'), vectorVertexKey(a.id, 'a2'), vectorVertexKey(a.id, 'a3'),
    vectorVertexKey(b.id, 'b0'), vectorVertexKey(b.id, 'b1'), vectorVertexKey(b.id, 'b2'), vectorVertexKey(b.id, 'b3'),
  ]))

  const open = lineDocument()
  await render(open.doc)
  await act(async () => { editor.select([open.shape.id]); editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] }) })
  await act(async () => key('x'))
  expect(editor.state.tool).toBe('vector')
  await act(async () => pointer('pointerdown', 80, 80))
  await act(async () => pointer('pointermove', 220, 220))
  await runFrames()
  await act(async () => pointer('pointerup', 220, 220))
  await act(async () => key('x', {}, 'keyup'))
  expect(editor.state.editingVertices).toEqual(['a', 'b'])

  const closed = node('rectangle', 100, 100, 100, 80)
  const closedDoc = blank('closed')
  closedDoc.nodes = { [closed.id]: closed }
  closedDoc.pages[0].children = [closed.id]
  await render(closedDoc)
  await act(async () => { editor.select([closed.id]); editor.set({ tool: 'vector' }) })
  await act(async () => key('x'))
  expect(editor.state.tool).toBe('cut')
})
