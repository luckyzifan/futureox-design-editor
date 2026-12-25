// Actual mounted Canvas/event propagation + Editor/WASM. Only the render-device
// boundary is replaced; no native browser, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { MeshGradientEditor } from './MeshGradientEditor'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { gradientAngleHandle, readGradientCrossRadius } from './canvas-material-handles'
import { defaultMeshGradient } from './mesh-gradient'
import { Inspector } from './Inspector'
import { formatAngleDegrees, transformCursor } from './selection-handles'
import { Editor } from './engine'
import { blank, node, uid, defaultSizing, defaultLayout, defaultTextStyle, paint, validateDocument, type DesignNode } from './model'
import { operationStatusText } from './operation-status-messages'
import { shortcutPreference } from './shortcut-preference'
import { scene, apply, around, multiply, rotate } from './geometry'
import { selectionMetric } from './selection-properties'
import { selectionPivotWorld } from './selection-pivot'
import { selectionLocalBounds } from './canvas-view'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { nudgePreference } from './nudge-preference'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { kernelSpatialDocument } from './kernel/picking'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  return d
})
bootstrap.window.close()
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear(); interfacePreference.reset(); nudgePreference.reset(); shortcutPreference.set('sketch-like')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); endGradientCanvasEdit(); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = []) {
  const doc = blank('Selection workflows'); if (nodes.some(n => n.constrainProportions)) doc.schemaVersion = 7; doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  if (nodes.some(n => n.graphic)) doc.schemaVersion = 23
  if (nodes.some(n => n.fills.some(fill => fill.kind === 'mesh' || fill.mesh))) doc.schemaVersion = 38
  else if (doc.schemaVersion < 4 && nodes.some(n =>
    [...n.fills, ...n.strokes.map(stroke => stroke.paint)].some(fill => fill.transform != null || fill.kind === 'angular' || fill.kind === 'diamond') ||
    n.component || n.instance)) doc.schemaVersion = 4
  if (nodes.some(n => n.spatial)) doc.schemaVersion = nodes.some(n => n.spatial?.preserve3d) ? 25 : 24
  if (otherRoots.length) doc.pages.push({ ...doc.pages[0], id: uid(), name: 'Other page', children: otherRoots })
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
const ordered = (values: string[]) => [...values].sort()

// These are risk partitions R02–R04/T02–T04, not every possible modifier/UI/device combination.
const world = (id: string) => scene(editor.state.doc, editor.state.page).find(entry => entry.id === id)!.matrix
const screen = (p: {x:number;y:number}) => ({x:p.x*editor.state.view.zoom+editor.state.view.x,y:p.y*editor.state.view.zoom+editor.state.view.y})
async function at(type: string, p: {x:number;y:number}, target?: Element) { const s=screen(p); await act(async()=>pointer(type,s.x,s.y,{},target)) }
async function history(before: typeof editor.state.doc) {
  const after=editor.state.doc; expect(after).not.toEqual(before)
  await act(async()=>editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async()=>editor.redo()); expect(editor.state.doc).toEqual(after)
}
async function camera(zoom: number) { await act(async()=>editor.set({view:{x:37,y:29,zoom}})) }
async function doubleClickEdge(index: number, altKey = false) {
  const edge = mount.querySelector(`[data-testid="resize-edge-${index}"]`)!
  expect(edge).not.toBeNull()
  const axis = (name: string) => (Number(edge.getAttribute(`${name}1`)) + Number(edge.getAttribute(`${name}2`))) / 2
  const { x, y } = screen({ x: axis('x'), y: axis('y') })
  for (let click = 0; click < 2; click++) {
    await act(async () => pointer('pointerdown', x, y, { altKey }, edge))
    await act(async () => pointer('pointerup', x, y, { altKey }))
  }
  await act(async () => host().dispatchEvent(new MouseEvent('dblclick', {
    clientX: Math.trunc(x), clientY: Math.trunc(y), altKey, button: 0, detail: 2, bubbles: true, cancelable: true,
  })))
}

test('Option double-click fills only the local axis of an in-flow Stack child in Sketch and Figma', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const stack = node('frame', 40, 50, 280, 220), child = node('rectangle', 0, 0, 45, 35)
  const absolute = node('rectangle', 160, 150, 52, 43), free = node('rectangle', 410, 70, 80, 60)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16] }
  absolute.sizing = { ...defaultSizing(), absolute: true }
  stack.children = [child.id, absolute.id]
  await render([stack, child, absolute, free], [stack.id, free.id])
  await act(async () => editor.select([child.id]))
  const before = editor.state.doc
  await doubleClickEdge(1, true)
  expect(editor.state.doc.nodes[child.id]).toMatchObject({ width: 252, height: 35, sizing: { width: 'fill', height: 'fixed' } })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await doubleClickEdge(0, true)
  expect(editor.state.doc.nodes[child.id]).toMatchObject({ width: 45, height: 196, sizing: { width: 'fixed', height: 'fill' } })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  const version = editor.state.version
  for (const id of [absolute.id, free.id]) {
    await act(async () => editor.select([id]))
    await doubleClickEdge(1, true)
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.version).toBe(version)
  }
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }); editor.select([child.id]) })
  await doubleClickEdge(1, true)
  expect(editor.state.doc.nodes[child.id]).toMatchObject({ width: 252, height: 35, sizing: { width: 'fill', height: 'fixed' } })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('Figma Option double-click fills a flow text axis, wraps width, pins the Hug parent and undoes atomically', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const stack = node('frame', 40, 50, 280, 220), text = node('text', 0, 0, 120, 20)
  stack.name = 'HugFrame'; text.name = 'HugText'; text.text = 'Hello Figma wrap long line verification'
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16] }
  stack.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  stack.children = [text.id]
  await render([stack, text], [stack.id])
  await act(async () => editor.select([text.id]))
  const before = editor.state.doc
  await doubleClickEdge(1, true)
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fill', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  expect(editor.state.doc.nodes[stack.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.messagePresentation?.status?.key).toBe('sizingSetToFixed')
  expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')).toBe('Width set to Fixed for HugFrame')
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await doubleClickEdge(0, true)
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'hug', height: 'fill' })
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(false)
  expect(editor.state.doc.nodes[stack.id].sizing).toMatchObject({ width: 'hug', height: 'fixed' })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await doubleClickEdge(1, true)
  const filled = editor.state.doc
  const version = editor.state.version
  await doubleClickEdge(1, true)
  expect(editor.state.doc).toBe(filled)
  expect(editor.state.version).toBe(version)
})

test('Figma Option double-click ignores free and absolute children', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const stack = node('frame', 40, 50, 280, 220), absolute = node('rectangle', 0, 0, 52, 43), free = node('rectangle', 410, 70, 80, 60)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16] }
  absolute.sizing = { ...defaultSizing(), absolute: true }
  stack.children = [absolute.id]
  await render([stack, absolute, free], [stack.id, free.id])
  const before = editor.state.doc, version = editor.state.version
  for (const id of [absolute.id, free.id]) {
    await act(async () => editor.select([id]))
    await doubleClickEdge(1, true)
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(version)
  }
})

test('Sketch Option double-click Fill does not rewrite a Hug parent axis', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const stack = node('frame', 40, 50, 280, 220), child = node('rectangle', 0, 0, 45, 35)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 12, 14, 16] }
  stack.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  stack.children = [child.id]
  await render([stack, child], [stack.id])
  await act(async () => editor.select([child.id]))
  await doubleClickEdge(1, true)
  expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  expect(editor.state.doc.nodes[stack.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
})

test('Sketch double-click fits the selected frame axis and preserves the world position of its contents', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 75, 83, 210, 166), child = node('rectangle', 24, 31, 63, 42)
  const empty = node('frame', 340, 83, 200, 160)
  frame.children = [child.id]
  await render([frame, child, empty], [frame.id, empty.id])
  await act(async () => editor.select([frame.id]))
  const before = editor.state.doc, childTransform = world(child.id)
  await doubleClickEdge(1)
  expect(editor.state.doc.nodes[frame.id]).toMatchObject({ width: 63, height: 166, transform: [1, 0, 0, 1, 99, 83] })
  expect(world(child.id)).toEqual(childTransform)
  await history(before)
  await act(async () => editor.select([empty.id]))
  const current = editor.state.doc, version = editor.state.version
  await doubleClickEdge(0)
  expect(editor.state.doc).toBe(current)
  expect(editor.state.version).toBe(version)
})

test('Sketch vector keys set the selected anchor mode, and captured double-click toggles it', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const vector = node('vector', 0, 0, 240, 160)
  vector.network = {
    vertices: [{ id: 'left', x: 60, y: 130 }, { id: 'center', x: 120, y: 60 }, { id: 'right', x: 200, y: 130 }],
    edges: [{ id: 'left-edge', from: 'left', to: 'center', c2: { x: 90, y: 60 } },
      { id: 'right-edge', from: 'center', to: 'right', c1: { x: 140, y: 60 } }],
    fillRule: 'nonzero',
  }
  await render([vector])
  await act(async () => { editor.select([vector.id]); editor.set({ tool: 'vector' }) })
  const getAnchor = () => mount.querySelector('[data-vertex-id="center"]')!
  const tap = async () => {
    expect(getAnchor()).not.toBeNull()
    await at('pointerdown', { x: 120, y: 60 }, getAnchor())
    await at('pointerup', { x: 120, y: 60 })
  }
  const base = editor.state.doc
  const current = () => editor.state.doc.nodes[vector.id].network!
  for (const [digit, mode] of [['1', 'straight'], ['2', 'mirrored'], ['3', 'asymmetric'], ['4', 'independent']] as const) {
    await act(async () => editor.set({ tool: 'vector' }))
    await tap()
    const revision = editor.state.version
    await act(async () => key(digit))
    expect(current().curveModes).toEqual({ center: mode })
    expect(getAnchor().getAttribute('data-curve-mode')).toBe(mode)
    expect(editor.state.version).toBe(revision + 1)
    if (mode === 'straight') {
      expect(current().edges[0].c2).toBeUndefined()
      expect(current().edges[1].c1).toBeUndefined()
    } else if (mode === 'mirrored') expect(current().edges[1].c1).toMatchObject({ x: 150, y: 60 })
    else expect(current().edges).toEqual(base.nodes[vector.id].network!.edges)
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
    expect(reopened.schemaVersion).toBe(28)
    expect(reopened.nodes[vector.id].network?.curveModes?.center).toBe(mode)
    await act(async () => editor.undo())
    expect(editor.state.doc).toEqual(base)
    expect(editor.canUndo).toBe(false)
  }
  const dblclick = async () => {
    await tap(); await tap()
    await act(async () => host().dispatchEvent(new MouseEvent('dblclick', {
      button: 0, detail: 2, bubbles: true, cancelable: true, clientX: 120, clientY: 60,
    })))
  }
  await act(async () => editor.set({ tool: 'vector' }))
  await dblclick()
  expect(current().curveModes?.center).toBe('straight')
  await dblclick()
  expect(current().curveModes?.center).toBe('mirrored')
  await act(async () => key('Backspace'))
  expect(current().vertices.some(vertex => vertex.id === 'center')).toBe(false)
  expect(current().curveModes).toBeUndefined()
  await act(async () => editor.undo())
  expect(current().curveModes?.center).toBe('mirrored')
})

test('Sketch digits edit layer opacity or the active gradient stop with distinct history', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const shape = node('rectangle', 80, 70, 170, 110)
  shape.opacity = 0.62
  shape.fills = [{ ...paint('#ff3300'), kind: 'linear', angle: 0,
    stops: [{ offset: 0.1, color: '#ff3300' }, { offset: 0.37, color: '#224477' }, { offset: 0.9, color: '#551199' }] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  const before = editor.state.doc
  await act(async () => key('3'))
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(0.3)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => key('0'))
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(1)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)

  expect(mount.querySelector('[data-testid="gradient-stop-1"]')).toBeNull()
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const stop = mount.querySelector('[data-testid="gradient-stop-1"]')!
  expect(stop).not.toBeNull()
  const point = { x: Number(stop.getAttribute('cx')), y: Number(stop.getAttribute('cy')) }
  await at('pointerdown', point, stop)
  await at('pointerup', point)
  const version = editor.state.version
  await act(async () => key('7'))
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[1].offset).toBe(0.7)
  expect(editor.state.doc.nodes[shape.id].opacity).toBe(0.62)
  expect(editor.state.version).toBe(version + 1)
  await act(async () => key('='))
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[1].offset).toBe(0.5)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[1].offset).toBe(0.7)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)

  await act(async () => editor.set({ tool: 'vector' }))
  await act(async () => key('8'))
  expect(editor.state.doc).toEqual(before)
})

test('gradient handles stay hidden until that fill is edited, then the cross axis and a clicked stop commit', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const shape = node('rectangle', 40, 30, 200, 100)
  shape.fills = [{ ...paint('#ff0000', 'radial'), angle: 0, stops: [
    { offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' },
  ] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  expect(mount.querySelector('[data-testid="gradient-line"]')).toBeNull()
  expect(mount.querySelector('[data-testid="gradient-cross-handle"]')).toBeNull()
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const cross = mount.querySelector('[data-testid="gradient-cross-handle"]')
  expect(cross).not.toBeNull()
  const untouched = editor.state.doc
  const axis = mount.querySelector('[data-testid="gradient-stop-axis"]')!
  await at('pointerdown', { x: 190, y: 80 }, axis)
  expect(editor.state.doc.nodes[shape.id].fills[0].stops.map(stop => stop.offset)).toEqual([0, 0.5, 1])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(untouched)
  const point = { x: Number(cross!.getAttribute('cx')), y: Number(cross!.getAttribute('cy')) }
  await at('pointerdown', point, cross!)
  await at('pointermove', { x: point.x, y: point.y - 40 })
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', { x: point.x, y: point.y - 40 })
  const edited = editor.state.doc.nodes[shape.id].fills[0]
  expect(edited.transform).toBeDefined()
  expect(edited.angle).toBe(0)
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(4)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[shape.id].fills[0].transform).toBeUndefined()
  expect(editor.state.doc.schemaVersion).toBe(untouched.schemaVersion)
})

test('mesh gradient points drag on the canvas only while that fill is being edited', async () => {
  const shape = node('rectangle', 10, 20, 100, 80)
  shape.fills = [paint('#112233', 'mesh')]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  expect(mount.querySelector('[data-testid="mesh-point-0"]')).toBeNull()
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const handle = mount.querySelector('[data-testid="mesh-point-0"]')!
  expect(handle).not.toBeNull()
  const point = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  await at('pointerdown', point, handle)
  await at('pointermove', { x: point.x + 25, y: point.y + 16 })
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', { x: point.x + 25, y: point.y + 16 })
  const moved = editor.state.doc.nodes[shape.id].fills[0].mesh!.points[0]
  expect(moved.x).toBeCloseTo(0.25, 2)
  expect(moved.y).toBeCloseTo(0.2, 2)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[shape.id].fills[0].mesh!.points[0]).toMatchObject({ x: 0, y: 0 })
})

test('#4864 angular stop axis is a circumferential path and inserts at the clicked angle', async () => {
  const shape = node('rectangle', 10, 20, 400, 100)
  shape.fills = [{ ...paint('#ff0000', 'angular'), angle: 0, stops: [
    { offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' },
  ] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const axis = mount.querySelector('[data-testid="gradient-stop-axis"]')!
  expect(axis.tagName.toLowerCase()).toBe('path')
  expect(axis.getAttribute('d')).toContain('M ')
  await at('pointerdown', { x: 210, y: 120 }, axis)
  expect(editor.state.doc.nodes[shape.id].fills[0].stops.map(stop => stop.offset)).toEqual([0, 0.25, 1])
})

test('#4864 non-square linear angle drag uses the normalized UV handle mapping', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const shape = node('rectangle', 0, 0, 400, 100)
  shape.fills = [{ ...paint('#ff0000', 'linear'), angle: 0, stops: [
    { offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' },
  ] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const handle = mount.querySelector('[data-testid="gradient-angle-handle"]')!
  const start = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  const target = gradientAngleHandle(400, 100, 45, 14)
  await at('pointerdown', start, handle)
  await at('pointermove', target)
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', target)
  expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBeCloseTo(45, 3)
})

test('#4864 cross drag preserves imported gradient centre and primary scale', async () => {
  const shape = node('rectangle', 0, 0, 400, 100)
  shape.fills = [{ ...paint('#ff0000', 'radial'), angle: 0, transform: [1.5, 0, 0, 1, 0, 0], stops: [
    { offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' },
  ] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const cross = mount.querySelector('[data-testid="gradient-cross-handle"]')!
  const start = { x: Number(cross.getAttribute('cx')), y: Number(cross.getAttribute('cy')) }
  expect(start.x).toBeCloseTo(300, 4)
  await at('pointerdown', start, cross)
  await at('pointermove', { x: 300, y: 70 })
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', { x: 300, y: 70 })
  const transform = editor.state.doc.nodes[shape.id].fills[0].transform!
  expect(apply(transform, { x: 0.5, y: 0.5 }).x).toBeCloseTo(0.75, 5)
  expect(apply(transform, { x: 0.5, y: 0.5 }).y).toBeCloseTo(0.5, 5)
  expect(transform[0]).toBeCloseTo(1.5, 5)
  expect(readGradientCrossRadius(400, 100, 0, transform)).toBeCloseTo(0.2, 4)
})

test('#4864 dragging a gradient stop past its neighbour reorders the stops', async () => {
  const shape = node('rectangle', 0, 0, 100, 100)
  shape.fills = [{ ...paint('#ff0000', 'linear'), angle: 0, stops: [
    { offset: 0.2, color: '#ff0000' }, { offset: 0.5, color: '#00ff00' }, { offset: 0.8, color: '#0000ff' },
  ] }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const stop = mount.querySelector('[data-testid="gradient-stop-1"]')!
  const point = { x: Number(stop.getAttribute('cx')), y: Number(stop.getAttribute('cy')) }
  await at('pointerdown', point, stop)
  await at('pointermove', { x: 90, y: 50 })
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', { x: 90, y: 50 })
  const stops = editor.state.doc.nodes[shape.id].fills[0].stops
  expect(stops.map(stop => stop.offset)).toHaveLength(3)
  for (const [index, value] of [0.2, 0.8, 0.9].entries()) expect(stops[index].offset).toBeCloseTo(value, 4)
  expect(stops.map(stop => stop.color)).toEqual(['#ff0000', '#0000ff', '#00ff00'])
  expect(gradientCanvasEdit()?.selectedStop).toBe(2)
})

test('#4864 Sketch stroke gradient stop shortcuts resolve the stroke channel', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const shape = node('rectangle', 0, 0, 100, 100)
  const strokePaint = { ...paint('#ff0000', 'linear'), angle: 0, stops: [
    { offset: 0.1, color: '#ff0000' }, { offset: 0.5, color: '#00ff00' }, { offset: 0.9, color: '#0000ff' },
  ] }
  shape.strokes = [{ id: 's1', paint: strokePaint, width: 8, visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, strokePaint.id))
  const stop = mount.querySelector('[data-testid="gradient-stop-1"]')!
  const point = { x: Number(stop.getAttribute('cx')), y: Number(stop.getAttribute('cy')) }
  await at('pointerdown', point, stop)
  await at('pointerup', point)
  await act(async () => key('7'))
  expect(editor.state.doc.nodes[shape.id].strokes[0].paint.stops[1].offset).toBe(0.7)
})

test('#4864 mesh canvas clamp matches the inspector bounds and updates the shared selection', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const shape = node('rectangle', 0, 0, 100, 100)
  shape.fills = [{ ...paint('#112233', 'mesh'), mesh: defaultMeshGradient() }]
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  const handle = mount.querySelector('[data-testid="mesh-point-0"]')!
  const point = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  await at('pointerdown', point, handle)
  await at('pointermove', { x: -150, y: 250 })
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
  await at('pointerup', { x: -150, y: 250 })
  const moved = editor.state.doc.nodes[shape.id].fills[0].mesh!.points[0]
  expect(moved.x).toBe(-0.25)
  expect(moved.y).toBe(1.25)
  const next = mount.querySelector('[data-testid="mesh-point-1"]')!
  await at('pointerdown', { x: Number(next.getAttribute('cx')), y: Number(next.getAttribute('cy')) }, next)
  await at('pointerup', { x: Number(next.getAttribute('cx')), y: Number(next.getAttribute('cy')) })
  expect(gradientCanvasEdit()?.selectedMeshPoint).toBe(1)
})

test('#4864 canvas mesh vertex clicks sync the inspector mesh editor selection', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const shape = node('rectangle', 0, 0, 100, 100)
  shape.fills = [{ ...paint('#112233', 'mesh'), mesh: defaultMeshGradient() }]
  const doc = blank('MeshSync')
  doc.schemaVersion = 38
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor.load(doc)
  editor.select([shape.id])
  await act(async () => beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id))
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor}>
        <Canvas editor={editor} />
        <MeshGradientEditor
          mesh={shape.fills[0].mesh}
          editor={editor}
          nodeId={shape.id}
          paintId={shape.fills[0].id}
          onChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const canvasPoint = mount.querySelector('[data-testid="mesh-point-2"]')!
  await at('pointerdown', { x: Number(canvasPoint.getAttribute('cx')), y: Number(canvasPoint.getAttribute('cy')) }, canvasPoint)
  await at('pointerup', { x: Number(canvasPoint.getAttribute('cx')), y: Number(canvasPoint.getAttribute('cy')) })
  expect(gradientCanvasEdit()?.selectedMeshPoint).toBe(2)
  expect(mount.querySelector('[data-mesh-point="2"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-mesh-point="4"]')!.click())
  expect(gradientCanvasEdit()?.selectedMeshPoint).toBe(4)
})

function autoFrame(x=100,y=100) {
  const n=node('frame',x,y,100,80), child=node('rectangle',0,0,100,80)
  n.children=[child.id]; n.layout={...defaultLayout(),padding:[0,0,0,0]}; n.sizing={...defaultSizing(),width:'hug',height:'hug'}
  return {n,child}
}
async function field(label: string, value: string, finish='Enter') {
  const container=document.createElement('div'); document.body.append(container); const r=createRoot(container)
  try {
    await act(async()=>r.render(<PendingEditContext.Provider value={editor}><MultiSelectionInspector editor={editor} nodes={editor.state.selection.map(id=>editor.state.doc.nodes[id])}/></PendingEditContext.Provider>))
    const input=container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; expect(input).not.toBeNull()
    await act(async()=>{input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))})
    await act(async()=>key(finish,{},'keydown',input))
  } finally {await act(async()=>r.unmount());container.remove();host().focus()}
}
for(const zoom of [.5,2]) for(const axis of ['left','top'] as const) {
 test(`R02 ${axis} edge at zoom ${zoom}: fixed opposite anchor, untouched Hug, release coordinate and history`,async()=>{
  const {n,child}=autoFrame();await render([n,child],[n.id]);await act(async()=>editor.select([n.id]));await camera(zoom)
  const before=editor.state.doc, left=axis==='left', edge=mount.querySelector(`[data-testid="resize-edge-${left?3:0}"]`)!
  expect(edge).not.toBeNull();const start=left?{x:100,y:140}:{x:150,y:100}, end=left?{x:50,y:140}:{x:150,y:60}
  await at('pointerdown',start,edge);await at('pointermove',left?{x:80,y:140}:{x:150,y:80});await at('pointerup',end)
  const next=editor.state.doc.nodes[n.id];expect(next.width).toBeCloseTo(left?150:100,8);expect(next.height).toBeCloseTo(left?80:120,8)
  expect(next.sizing).toMatchObject(left?{width:'fixed',height:'hug'}:{width:'hug',height:'fixed'})
  expect(apply(world(n.id),{x:next.width,y:next.height})).toEqual({x:200,y:180})
  await history(before)
 })
}
test('R03 mirrored child in 90-degree parent: actual corner resizes local axes and preserves opposite world anchor',async()=>{
 const parent=node('frame',400,200,300,300),{n,child}=autoFrame();parent.transform=[0,1,-1,0,400,200];parent.children=[n.id];n.transform=[-1,0,0,1,200,50]
 await render([parent,n,child],[parent.id]);await act(async()=>editor.select([n.id]));await camera(.5)
 const before=editor.state.doc, anchor=apply(world(n.id),{x:0,y:0}),start=apply(world(n.id),{x:100,y:80})
 const end={x:start.x-40,y:start.y-50},handle=mount.querySelector('[data-testid="resize-2"]')!;expect(handle).not.toBeNull()
 await at('pointerdown',start,handle);await at('pointerup',end)
 const next=editor.state.doc.nodes[n.id];expect(next.width).toBeCloseTo(150,8);expect(next.height).toBeCloseTo(120,8)
 expect(next.sizing).toMatchObject({width:'fixed',height:'fixed'});expect(apply(world(n.id),{x:0,y:0})).toEqual(anchor)
 expect(editor.state.doc.nodes[parent.id]).toEqual(before.nodes[parent.id]);await history(before)
})
for (const graphic of [false, true]) {
  test(`Sketch Command switches a ${graphic ? 'Graphic' : 'Frame'} resize between preserving contents and ordinary resize`, async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const frame = node('frame', 100, 80, 120, 80)
    if (graphic) frame.graphic = true
    const child = node('rectangle', 70, 23, 14, 20)
    child.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 120, referenceHeight: 80 }
    frame.children = [child.id]
    const before = await render([frame, child], [frame.id])
    await act(async () => editor.select([frame.id]))
    const childWorld = [...world(child.id)]
    const left = mount.querySelector('[data-testid="resize-edge-3"]')!
    expect(left).not.toBeNull()
    await act(async () => pointer('pointerdown', 100, 120, {}, left))
    await act(async () => pointer('pointermove', 60, 120))
    await act(async () => key('Meta', { metaKey: true }))
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(160, 8)
    expect(editor.state.doc.nodes[frame.id].transform[4]).toBeCloseTo(60, 8)
    expect(world(child.id)).toEqual(childWorld)
    expect(editor.state.doc.nodes[child.id]).toMatchObject({ width: 14, height: 20 })
    await act(async () => key('Meta', {}, 'keyup'))
    expect(editor.state.doc.nodes[child.id].width).toBeGreaterThan(14)
    expect(world(child.id)[4]).not.toBeCloseTo(childWorld[4], 8)
    await act(async () => key('Meta', { metaKey: true }))
    expect(world(child.id)).toEqual(childWorld)
    await act(async () => pointer('pointerup', 60, 120, { metaKey: true }))
    await act(async () => key('Meta', {}, 'keyup'))
    expect(world(child.id)).toEqual(childWorld)
    expect(editor.state.frameCrop).toBeNull()
    await history(before)
  })
}

test('Sketch Command resize crops instance and commits exactly one final preview', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const source = node('frame', 300, 80, 120, 80), instance = node('frame', 100, 80, 120, 80)
  source.component = { variants: {}, properties: {} }
  instance.instance = { componentId: source.id, overrides: {}, propertyValues: {} }
  const before = await render([source, instance], [source.id, instance.id])
  await act(async () => editor.select([instance.id]))
  const left = mount.querySelector('[data-testid="resize-edge-3"]')!
  expect(left).not.toBeNull()
  await act(async () => pointer('pointerdown', 100, 120, { metaKey: true }, left))
  await act(async () => pointer('pointermove', 60, 120, { metaKey: true }))
  await act(async () => key('Meta', {}, 'keyup'))
  expect(editor.state.doc.nodes[instance.id].width).toBeCloseTo(160, 8)
  await act(async () => key('Meta', { metaKey: true }))
  expect(editor.state.doc.nodes[instance.id].width).toBeCloseTo(160, 8)
  expect(editor.state.doc.nodes[instance.id].transform[4]).toBeCloseTo(60, 8)
  expect(editor.state.doc.nodes[source.id]).toEqual(before.nodes[source.id])
  expect(editor.canUndo).toBe(false)
  await act(async () => pointer('pointerup', 60, 120, { metaKey: true }))
  expect(editor.state.doc.nodes[instance.id].width).toBeCloseTo(160, 8)
  expect(editor.state.doc.nodes[instance.id].instance?.componentId).toBe(source.id)
  expect(editor.state.doc.nodes[source.id]).toEqual(before.nodes[source.id])
  await history(before)
})

test('Sketch Command resize crops populated instance without moving materialized children or master', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const source = node('frame', 300, 80, 120, 80)
  const child = node('rectangle', 20, 15, 40, 24)
  child.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 120, referenceHeight: 80 }
  source.component = { variants: {}, properties: {} }; source.children = [child.id]
  await render([source, child], [source.id])
  let instanceId: string
  await act(async () => { instanceId = editor.insertComponent(source.id, { x: 100, y: 80 }) })
  const before = editor.state.doc
  const instance = before.nodes[instanceId!]
  expect(instance.children).toHaveLength(1)
  const instanceChildId = instance.children[0]
  const childWorld = [...world(instanceChildId)]
  await act(async () => { editor.load(before); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false }); editor.select([instanceId!]) })
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.doc.nodes[instanceId!].width).toBe(120)
  const instanceWorld = world(instanceId!)
  const edgeStart = screen({ x: instanceWorld[4], y: instanceWorld[5] + instance.height / 2 })
  const edgeEnd = { x: edgeStart.x - 40, y: edgeStart.y }
  const left = mount.querySelector('[data-testid="resize-edge-3"]')!
  expect(left).not.toBeNull()
  await act(async () => pointer('pointerdown', edgeStart.x, edgeStart.y, { metaKey: true }, left))
  await act(async () => pointer('pointermove', edgeEnd.x, edgeEnd.y, { metaKey: true }))
  await act(async () => pointer('pointerup', edgeEnd.x, edgeEnd.y, { metaKey: true }))
  expect(editor.state.doc.nodes[instanceId!].width).toBeCloseTo(160, 8)
  expect(world(instanceChildId)).toEqual(childWorld)
  expect(editor.state.doc.nodes[instanceChildId].width).toBe(before.nodes[instanceChildId].width)
  expect(editor.state.doc.nodes[instanceChildId].height).toBe(before.nodes[instanceChildId].height)
  expect(editor.state.doc.nodes[source.id]).toEqual(before.nodes[source.id])
  expect(editor.state.doc.nodes[child.id]).toEqual(before.nodes[child.id])
  await history(before)
})

for(const keyName of ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown']) for(const large of [false,true]) {
 test(`R04 sketch keyboard ${keyName} large=${large}: multi-selection skips locked/hidden and only fixes target axis`,async()=>{
  const {n,child}=autoFrame(),locked=node('rectangle',350,100,70,60),hidden=node('rectangle',450,100,70,60);locked.locked=true;hidden.visible=false
  await render([n,child,locked,hidden],[n.id,locked.id,hidden.id]);await act(async()=>editor.select([locked.id,hidden.id]));const before=editor.state.doc
  await act(async()=>key(keyName,{metaKey:true,shiftKey:large}));await act(async()=>key(keyName,{},'keyup'))
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  await act(async()=>editor.select([n.id,locked.id,hidden.id]))
  await act(async()=>key(keyName,{metaKey:true,shiftKey:large}));await act(async()=>key(keyName,{},'keyup'))
  const width=keyName==='ArrowLeft'||keyName==='ArrowRight',delta=(keyName==='ArrowLeft'||keyName==='ArrowUp'?-1:1)*(large?10:1),next=editor.state.doc.nodes[n.id]
  expect(selectionMetric(next,width?'width':'height',editor.state.doc)).toBeCloseTo((width?100:80)+delta,8)
  expect(next.sizing).toMatchObject(width?{width:'fixed',height:'hug'}:{width:'hug',height:'fixed'})
  expect(editor.state.doc.nodes[locked.id]).toEqual(before.nodes[locked.id]);expect(editor.state.doc.nodes[hidden.id]).toEqual(before.nodes[hidden.id]);await history(before)
 })
}
for(const label of ['W','H']) {
 test(`R04 mounted mixed ${label} property commits one history and preserves other Hug axis`,async()=>{
  const a=autoFrame(),b=autoFrame(350,100);b.n.width=120;b.child.width=120
  await render([a.n,a.child,b.n,b.child],[a.n.id,b.n.id]);await act(async()=>editor.select([a.n.id,b.n.id]));const before=editor.state.doc
  await field(label,'150')
  for(const id of [a.n.id,b.n.id]){const n=editor.state.doc.nodes[id];expect(selectionMetric(n,label==='W'?'width':'height',editor.state.doc)).toBeCloseTo(150,8);expect(n.sizing).toMatchObject(label==='W'?{width:'fixed',height:'hug'}:{width:'hug',height:'fixed'})}
  await history(before)
 })
}
function turn(p:{x:number;y:number},center:{x:number;y:number},degrees:number){const t=degrees*Math.PI/180,c=Math.cos(t),s=Math.sin(t);return{x:center.x+(p.x-center.x)*c-(p.y-center.y)*s,y:center.y+(p.x-center.x)*s+(p.y-center.y)*c}}
async function rotateGesture(center:{x:number;y:number},degrees:number,finish='pointerup') {
 const h=mount.querySelector('[data-testid="rotate-corner-1"]')!;expect(h).not.toBeNull()
 const start={x:Number(h.getAttribute('data-anchor-x')),y:Number(h.getAttribute('data-anchor-y'))},end=turn(start,center,degrees)
 await at('pointerdown',start,h);await at('pointermove',end)
 if(finish==='Escape') await act(async()=>key('Escape'));else await at(finish,end)
 return {start,end,screenStart:screen(start),screenEnd:screen(end)}
}
for(const zoom of [.5,2]) {
 test(`T02 actual group rotation handle 30 degrees at zoom ${zoom}: live center, local bounds and one history`,async()=>{
  const group=node('group',100,100,250,50),a=node('rectangle',0,0,100,50),b=node('rectangle',250,50,100,50);group.children=[a.id,b.id]
  await render([group,a,b],[group.id]);await act(async()=>editor.select([group.id]));await camera(zoom);const before=editor.state.doc
  // Mac Figma: positive angles are clockwise. Screen y-down turn(+30) is clockwise.
  const center={x:275,y:150};await rotateGesture(center,30)
  const n=editor.state.doc.nodes[group.id],bounds=selectionLocalBounds(editor.state.doc,group.id)
  expect(n.transform[0]).toBeCloseTo(Math.cos(Math.PI/6),10);expect(n.transform[1]).toBeCloseTo(.5,10);expect(n.transform[2]).toBeCloseTo(-.5,10);expect(n.transform[3]).toBeCloseTo(Math.cos(Math.PI/6),10)
  expect(selectionMetric(n,'rotation',editor.state.doc)).toBeCloseTo(30,8);expect(bounds.width).toBeCloseTo(350,8);expect(bounds.height).toBeCloseTo(100,8)
  const actual=apply(world(group.id),{x:175,y:50});expect(actual.x).toBeCloseTo(center.x,8);expect(actual.y).toBeCloseTo(center.y,8)
  expect(editor.state.doc.nodes[a.id]).toEqual(before.nodes[a.id]);expect(editor.state.doc.nodes[b.id]).toEqual(before.nodes[b.id]);await history(before)
 })
}
test('T02 right-hand angle matches Figma negative-CW readout and keeps one trimmed text before pointerup', async () => {
  const n = node('rectangle', 80, 60, 105.126, 21.204)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  const center = { x: 80 + 105.126 / 2, y: 60 + 21.204 / 2 }
  const handle = mount.querySelector('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const end = turn(start, center, 30)
  await at('pointerdown', start, handle)
  await at('pointermove', end)
  const field = mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
  // Figma Desktop 126.13.5 displays clockwise rotation as negative degrees (#2773).
  expect(field.value).toBe(formatAngleDegrees(-30))
  expect(field.value).toBe('-30')
  expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeTruthy()
  const hints = mount.querySelectorAll('[data-testid="rotation-feedback"]')
  expect(hints).toHaveLength(1)
  expect(hints[0].textContent).toBe(`${field.value}°`)
  // Own paint shows the angle immediately. The document transform is written
  // on release, so this sample does not reconvert the rectangle.
  expect(selectionMetric(editor.state.doc.nodes[n.id], 'rotation', editor.state.doc)).toBeCloseTo(0, 6)
  const chip = [...mount.querySelectorAll('text')].map(node => node.textContent).find(text => text?.includes('×'))
  expect(chip).toBe('105.13 × 21.2')
  await at('pointerup', end)
  expect(mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!.value).toBe('-30')
  expect(selectionMetric(editor.state.doc.nodes[n.id], 'rotation', editor.state.doc)).toBeCloseTo(30, 6)
})

test('R02 a horizontal flip keeps the angle at zero, marks the button, and typing zero does not flip it again', async () => {
  const n = node('rectangle', 100, 100, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const angleField = () => mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
  const flipButton = (label: string) => mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  expect(angleField().value).toBe('0')
  await act(async () => flipButton('水平翻转').click())
  expect(editor.state.doc.nodes[n.id].transform).toEqual([-1, 0, 0, 1, 200, 100])
  expect(angleField().value).toBe('0')
  expect(flipButton('水平翻转').getAttribute('aria-pressed')).toBe('true')
  expect(flipButton('垂直翻转').getAttribute('aria-pressed')).toBe('false')
  // Typing the displayed zero must keep the same mirrored matrix.
  const input = angleField()
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => key('Enter', {}, 'keydown', input))
  expect(editor.state.doc.nodes[n.id].transform).toEqual([-1, 0, 0, 1, 200, 100])
  expect(flipButton('水平翻转').getAttribute('aria-pressed')).toBe('true')
})

test('R05 a dragged rotation origin snaps to a corner and the typed angle turns around it', async () => {
  const n = node('rectangle', 50, 50, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => key('r', { altKey: true }))
  const pivot = mount.querySelector('[data-testid="rotation-origin"]')!
  expect(pivot).not.toBeNull()
  await act(async () => pointer('pointerdown', 100, 100, {}, pivot))
  await act(async () => pointer('pointermove', 53, 54))
  await act(async () => pointer('pointerup', 53, 54))
  // The drag snapped from (53,54) onto the top-left corner anchor.
  expect(editor.selectionPivot).toEqual({ point: { x: 0, y: 0 }, visible: true })
  const input = mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '90')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => key('Enter', {}, 'keydown', input))
  // The typed Figma angle (+90 CCW, #2773) turns around the custom origin, not the geometry center.
  expect(editor.state.doc.nodes[n.id].transform)
    .toEqual(multiply(around({ x: 50, y: 50 }, rotate(-90)), [1, 0, 0, 1, 50, 50]))
  // The marker stays on the snapped corner it was dragged onto.
  const marker = mount.querySelector('[data-testid="rotation-origin"]')!
  const translate = /translate\(([-\d.e+]+) ([-\d.e+]+)\)/.exec((marker.firstElementChild as SVGElement).getAttribute('transform')!)
  expect(translate).not.toBeNull()
  expect(Number(translate![1])).toBeCloseTo(50, 6)
  expect(Number(translate![2])).toBeCloseTo(50, 6)
})

test('R05 the 90° command rotates around the custom origin too', async () => {
  const n = node('rectangle', 50, 50, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0, y: 0 }, visible: true }))
  await act(async () => dispatchEditorCommand(editor, 'rotate-90-right'))
  // The typed-command commit normalizes float noise; the geometry is the same.
  const expected = multiply(around({ x: 50, y: 50 }, rotate(90)), [1, 0, 0, 1, 50, 50])
  editor.state.doc.nodes[n.id].transform.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 8))
  await act(async () => dispatchEditorCommand(editor, 'toggle-rotation-origin'))
  expect(editor.selectionPivot?.visible).toBe(false)
})

test('#4454 multi-selection rotation keeps the custom pivot world point after commit', async () => {
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 160, 0, 60, 40)
  await render([a, b], [a.id, b.id])
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.25, y: 0.35 }, visible: true }))
  const pivot = selectionPivotWorld(editor)!
  expect(pivot).not.toBeNull()
  const before = editor.state.doc
  const handle = mount.querySelector('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const end = turn(start, pivot, 20)
  await act(async () => pointer('pointerdown', start.x, start.y, {}, handle))
  await act(async () => pointer('pointermove', end.x, end.y))
  await act(async () => pointer('pointerup', end.x, end.y))
  expect(editor.state.doc).not.toBe(before)
  expect(editor.selectionPivot?.visible).toBe(true)
  const after = selectionPivotWorld(editor)!
  expect(after!.x).toBeCloseTo(pivot.x, 6)
  expect(after!.y).toBeCloseTo(pivot.y, 6)
})

test('#4454 Figma keyboard rotation repeats accumulate into one undo step', async () => {
  const rect = node('rectangle', 100, 100, 80, 60)
  const before = await render([rect], [rect.id])
  await act(async () => editor.select([rect.id]))
  const version = editor.state.version
  const chord = { metaKey: true, altKey: true }
  await act(async () => {
    key('ArrowUp', chord)
    key('ArrowUp', { ...chord, repeat: true })
    key('ArrowUp', { ...chord, repeat: true })
    key('ArrowUp', chord, 'keyup')
  })
  expect(selectionMetric(editor.state.doc.nodes[rect.id], 'rotation', editor.state.doc)).toBeCloseTo(-3, 6)
  expect(editor.state.version).toBe(version + 1)
  expect(editor.interactionActive).toBe(false)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#4454 multi-select constrain proportions locks canvas corner resize', async () => {
  const a = node('rectangle', 100, 100, 60, 40), b = node('rectangle', 200, 100, 80, 40)
  a.constrainProportions = true
  b.constrainProportions = true
  await render([a, b], [a.id, b.id])
  await act(async () => editor.select([a.id, b.id]))
  const handle = mount.querySelector('[data-testid="resize-2"]')!
  expect(handle).not.toBeNull()
  await act(async () => pointer('pointerdown', 280, 140, {}, handle))
  await act(async () => pointer('pointermove', 370, 140))
  await act(async () => pointer('pointerup', 370, 140))
  expect(editor.state.doc.nodes[a.id]).toMatchObject({ width: 90, height: 60 })
  expect(editor.state.doc.nodes[b.id]).toMatchObject({ width: 120, height: 60 })
})

test('R05 a shared multi-selection rotation snaps to the absolute 15° grid with Shift', async () => {
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 160, 0, 60, 40)
  a.transform = multiply(a.transform, rotate(7))
  b.transform = multiply(b.transform, rotate(7))
  await render([a, b], [a.id, b.id])
  await act(async () => editor.select([a.id, b.id]))
  const handle = mount.querySelector('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const t = 7 * Math.PI / 180
  const center = { x: 110 * Math.cos(t) - 20 * Math.sin(t), y: 110 * Math.sin(t) + 20 * Math.cos(t) }
  // The grabbed corner sits on the shared outline; +14° around the selection
  // center means a 21° absolute angle, which snaps to 15°.
  const end = turn(start, center, 14)
  await act(async () => pointer('pointerdown', start.x, start.y, { shiftKey: true }, handle))
  await act(async () => pointer('pointermove', end.x, end.y, { shiftKey: true }))
  await act(async () => pointer('pointerup', end.x, end.y, { shiftKey: true }))
  expect(selectionMetric(editor.state.doc.nodes[a.id], 'rotation', editor.state.doc)).toBeCloseTo(15, 6)
  expect(selectionMetric(editor.state.doc.nodes[b.id], 'rotation', editor.state.doc)).toBeCloseTo(15, 6)
})

test('R01 the rotation cursor follows the pointer angle during the gesture', async () => {
  const n = node('rectangle', 100, 100, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  const handle = mount.querySelector('[data-testid="rotate-corner-2"]')!
  expect(handle).not.toBeNull()
  const center = { x: 150, y: 150 }
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  expect(start).toEqual({ x: 220, y: 220 })
  await at('pointerdown', start, handle)
  // The grabbed corner sits on the 45° diagonal; the arc points along it.
  expect(host().style.cursor).toBe(transformCursor('rotate', 45 + 90))
  await at('pointermove', turn(start, center, 45))
  expect(host().style.cursor).toBe(transformCursor('rotate', 90 + 90))
  await at('pointermove', turn(start, center, 90))
  expect(host().style.cursor).toBe(transformCursor('rotate', 135 + 90))
  await at('pointerup', turn(start, center, 90))
  expect(host().style.cursor).toBe('')
  expect(selectionMetric(editor.state.doc.nodes[n.id], 'rotation', editor.state.doc)).toBeCloseTo(90, 4)
})

test('R01 an Option center-resize keeps the resize cursor instead of the copy affordance', async () => {
  const n = node('rectangle', 100, 100, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  const handle = mount.querySelector('[data-testid="resize-2"]')!
  expect(handle).not.toBeNull()
  await act(async () => key('Alt', { altKey: true, code: 'AltLeft' }))
  expect(host().className).toContain('canvas-alt-duplicate')
  await act(async () => pointer('pointerdown', 200, 200, { altKey: true }, handle))
  expect(host().className).not.toContain('canvas-alt-duplicate')
  expect(host().style.cursor).toBe(transformCursor('resize', 45))
  await spatialPreview({ x: 220, y: 220 })
  expect(host().className).not.toContain('canvas-alt-duplicate')
  expect(host().style.cursor).toBe(transformCursor('resize', 45))
  await act(async () => pointer('pointerup', 220, 220, { altKey: true }))
  expect(host().style.cursor).toBe('')
})

test('R01 a resize drag across the opposite edge mirrors the direction cursor', async () => {
  const n = node('rectangle', 100, 100, 100, 100)
  await render([n], [n.id])
  await act(async () => editor.select([n.id]))
  const handle = mount.querySelector('[data-testid="resize-2"]')!
  expect(handle).not.toBeNull()
  await act(async () => pointer('pointerdown', 200, 200, {}, handle))
  await spatialPreview({ x: 60, y: 220 })
  // x mirrors (sx = -0.4), y grows (sy = 1.2): the double arrow turns with it.
  expect(host().style.cursor).toBe(transformCursor('resize', Math.atan2(1.2, -0.4) * 180 / Math.PI))
  await act(async () => pointer('pointerup', 60, 220))
  expect(host().style.cursor).toBe('')
})

async function renderSpatialLayer(shared = false, kind: 'rectangle' | 'frame' = 'rectangle') {
  const frame = node('frame', 30, -12, 300, 200), shape = node(kind, 60, 80, 100, 60)
  frame.clip = false
  frame.children = [shape.id]
  frame.spatial = { perspective: { distance: 540, visible: true }, ...(shared ? { preserve3d: true } : {}) }
  shape.spatial = { pose: { rotateX: 30, rotateY: 25, rotateZ: 0, depth: 108, origin: [.5, .5],
    visible: true, backfaceVisible: true } }
  await render([frame, shape], [frame.id])
  await act(async () => editor.select([shape.id]))
  await camera(2)
  return shape
}
function spatialHandle(name: string) {
  const element = mount.querySelector<SVGGElement>(`[data-testid="spatial-${name}"]`)
  expect(element).toBeTruthy()
  return { element: element!, point: { x: Number(element!.dataset.anchorX), y: Number(element!.dataset.anchorY) } }
}
async function spatialPreview(point: { x: number; y: number }) {
  await at('pointermove', point)
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(performance.now()))
  })
}
function worldPivot(u: number, v: number) {
  return { x: 30 + 150 + (60 + 100 * u - 150) / .8, y: -12 + 100 + (80 + 60 * v - 100) / .8 }
}

test.each([false, true])('3D origin follows the projected camera and persists arbitrary fractions (shared %s)', async shared => {
  const shape = await renderSpatialLayer(shared)
  const before = editor.state.doc, revision = editor.state.version
  expect(mount.querySelector('[data-testid="rotate-corner-1"]')).toBeNull()
  const handle = spatialHandle('origin'), target = worldPivot(.2, .3)
  expect(handle.point.x).toBeCloseTo(worldPivot(.5, .5).x, 8)
  expect(handle.point.y).toBeCloseTo(worldPivot(.5, .5).y, 8)
  await at('pointerdown', handle.point, handle.element)
  await spatialPreview(target)
  const preview = editor.state.doc.nodes[shape.id].spatial!.pose!
  expect(preview.origin[0]).toBeCloseTo(.2, 8)
  expect(preview.origin[1]).toBeCloseTo(.3, 8)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)
  await at('pointerup', target)
  const committed = editor.state.doc
  expect(editor.state.version).toBe(revision + 1)
  expect(committed.nodes[shape.id].transform).toEqual(before.nodes[shape.id].transform)
  expect(committed.nodes[shape.id].spatial!.pose).toEqual(preview)
  expect(validateDocument(decodeDocumentBinary(encodeDocumentBinary(committed))).nodes[shape.id].spatial).toEqual(committed.nodes[shape.id].spatial)
  await history(before)
})

test.each([false, true])('a tilted empty frame renders its projected outline and keeps authored frame clipping (shared %s)', async shared => {
  const shape = await renderSpatialLayer(shared, 'frame')
  const document = editor.state.doc
  expect(document.nodes[shape.id]).toMatchObject({ kind: 'frame', clip: true, children: [] })
  expect(kernelSpatialDocument(document).nodes[shape.id]).toMatchObject({ kind: 'vector', clip: false })
  expect(spatialHandle('origin').point.x).toBeCloseTo(worldPivot(.5, .5).x, 8)
  expect(validateDocument(decodeDocumentBinary(encodeDocumentBinary(document))).nodes[shape.id]).toEqual(document.nodes[shape.id])
  expect(editor.canUndo).toBe(false)
})

test('3D axis handles change one authored rotation each; Escape restores the last committed pose', async () => {
  const shape = await renderSpatialLayer()
  for (const axis of ['X', 'Y', 'Z'] as const) {
    const before = editor.state.doc, version = editor.state.version
    const handle = spatialHandle(`rotate-${axis.toLowerCase()}`), pivot = spatialHandle('origin').point
    const target = axis === 'X' ? { x: handle.point.x, y: handle.point.y + 15 } :
      axis === 'Y' ? { x: handle.point.x + 15, y: handle.point.y } : turn(handle.point, pivot, 30)
    await at('pointerdown', handle.point, handle.element)
    await spatialPreview(target)
    const field = `rotate${axis}` as const, original = before.nodes[shape.id].spatial!.pose!
    expect(editor.state.doc.nodes[shape.id].spatial!.pose![field]).toBeCloseTo(original[field] + 30, 4)
    expect(editor.state.version).toBe(version)
    if (axis === 'Z') {
      await act(async () => key('Escape'))
      expect(editor.state.doc).toEqual(before)
      expect(editor.state.version).toBe(version)
      expect(editor.interactionActive).toBe(false)
    } else {
      await at('pointerup', target)
      const after = editor.state.doc.nodes[shape.id].spatial!.pose!
      expect(after).toEqual({ ...original, [field]: after[field] })
      expect(editor.state.version).toBe(version + 1)
    }
  }
})

for(const finish of ['Escape','pointercancel']) {
 test(`T03 mirrored nested rotation ${finish}: exact document rollback and no history`,async()=>{
  const parent=node('frame',400,200,300,300),n=node('rectangle',100,50,100,80),sibling=node('rectangle',220,10,20,20);parent.transform=[-1,0,0,1,400,200];parent.children=[n.id,sibling.id]
  await render([parent,n,sibling],[parent.id]);await act(async()=>editor.select([n.id]));await camera(2);const before=editor.state.doc,center=apply(world(n.id),{x:50,y:40})
  await rotateGesture(center,30,finish);expect(editor.state.doc).toEqual(before);expect(editor.canUndo).toBe(false);expect(editor.interactionActive).toBe(false)
 })
}
test('T03 invalid mounted rotation and Escape cannot commit or consume existing redo',async()=>{
 const a=node('rectangle',100,100,100,50),b=node('rectangle',300,100,100,50);await render([a,b]);await act(async()=>{editor.select([a.id,b.id]);editor.update([a.id],{width:120});editor.undo()});const before=editor.state.doc
 await field('旋转 °','not-a-number','Escape');expect(editor.state.doc).toEqual(before);expect(editor.canRedo).toBe(true)
 await act(async()=>editor.redo());expect(editor.state.doc.nodes[a.id].width).toBe(120)
})
for(const locale of ['zh-CN','en'] as const) {
 test(`T04 ${locale} rotation property persists through FD binary codec and new Editor admission`,async()=>{
  const group=node('group',100,100,250,50),a=node('rectangle',0,0,100,50),b=node('rectangle',250,50,100,50);group.children=[a.id,b.id]
  await render([group,a,b],[group.id]);await act(async()=>{editor.select([a.id,b.id]);interfacePreference.set({locale})})
  const before=editor.state.doc;await field(locale==='en'?'Rotation °':'旋转 °','30');const committed=editor.state.doc
  const box=selectionLocalBounds(committed,group.id);expect(box.width).toBeCloseTo(361.6025403784439,8);expect(box.height).toBeCloseTo(143.30127018922192,8)
  // Real production FD codec + Editor admission, not JSON clone, OS file dialog or GUI persistence claim.
  const restored=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(committed))))
  try {for(const id of [group.id,a.id,b.id]){expect(restored.state.doc.nodes[id].children).toEqual(committed.nodes[id].children);expect(restored.state.doc.nodes[id]).toEqual(committed.nodes[id])}
   const reopened=selectionLocalBounds(restored.state.doc,group.id);expect(reopened).toEqual(box)
  }finally{restored.dispose()}
  await history(before)
 })
}
test('R03 multiselect world right edge under 90-degree parent fixes only local heights and preserves local Hug widths',async()=>{
 const parent=node('frame',400,200,400,400),a=autoFrame(0,0),b=autoFrame(150,100);parent.transform=[0,1,-1,0,400,200];parent.children=[a.n.id,b.n.id]
 await render([parent,a.n,a.child,b.n,b.child],[parent.id]);await act(async()=>editor.select([a.n.id,b.n.id]));await camera(2);const before=editor.state.doc
 const edge=mount.querySelector('[data-testid="resize-edge-1"]')!;expect(edge).not.toBeNull()
 await at('pointerdown',{x:400,y:325},edge);await at('pointerup',{x:490,y:325})
 for(const id of [a.n.id,b.n.id]){const n=editor.state.doc.nodes[id];expect(n.width).toBeCloseTo(100,8);expect(n.height).toBeCloseTo(120,8);expect(n.sizing).toMatchObject({width:'hug',height:'fixed'})}
 const ea=scene(editor.state.doc,editor.state.page).find(e=>e.id===a.n.id)!,eb=scene(editor.state.doc,editor.state.page).find(e=>e.id===b.n.id)!
 expect(ea.bounds).toMatchObject({x:370,y:200,width:120,height:100});expect(eb.bounds).toMatchObject({x:220,y:350,width:120,height:100})
 expect(editor.state.doc.nodes[parent.id]).toEqual(before.nodes[parent.id]);await history(before)
})
test('T02 multiselect actual rotation handle turns child centers around selection center, not individual property pivots',async()=>{
 const group=node('group',100,100,250,50),a=node('rectangle',0,0,100,50),b=node('rectangle',250,50,100,50);group.children=[a.id,b.id]
 await render([group,a,b],[group.id]);await act(async()=>editor.select([a.id,b.id]));await camera(.5);const before=editor.state.doc,center={x:275,y:150}
 const oldCenters=[a.id,b.id].map(id=>apply(world(id),{x:50,y:25}));await rotateGesture(center,30)
 for(const [index,id] of [a.id,b.id].entries()){
  const n=editor.state.doc.nodes[id],actual=apply(world(id),{x:50,y:25}),expected=turn(oldCenters[index],center,30)
  expect(selectionMetric(n,'rotation',editor.state.doc)).toBeCloseTo(30,8);expect(actual.x).toBeCloseTo(expected.x,8);expect(actual.y).toBeCloseTo(expected.y,8)
  expect(actual).not.toEqual(oldCenters[index]);expect(n.width).toBeCloseTo(100,8);expect(n.height).toBeCloseTo(50,8)
 }
 expect(editor.state.doc.nodes[group.id]).toEqual(before.nodes[group.id]);await history(before)
})
