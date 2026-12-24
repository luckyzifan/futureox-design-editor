// Actual mounted Canvas/event propagation + Editor/WASM. Only the render-device
// boundary is replaced; no native browser, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, uid, stroke, validateDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { worldMatrix, apply } from './geometry'
import { dispatchEditorCommand } from './editor-commands'
import { setOffsetBakeCreatesLayerPreferred } from './offset-path-copy-preference'
import { editableNetwork } from './editable-network'
import { interfacePreference } from './interface-preference'

// React must detect DOM input event support before its module is evaluated.
// Match the existing real-text integration harness without suppressing errors.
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
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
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
  localStorage.clear(); shortcutPreference.set('sketch-like'); interfacePreference.reset()
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = []) {
  const doc = blank('Selection workflows'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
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
async function runFrames() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
function unchanged(doc: typeof editor.state.doc) {
  expect(editor.state.doc).toBe(doc); expect(editor.canUndo).toBe(false); expect(editor.canRedo).toBe(false)
}
const ordered = (values: string[]) => [...values].sort()



async function activate(command: Parameters<typeof dispatchEditorCommand>[1]) {
  host().focus(); await act(async () => { await dispatchEditorCommand(editor, command) })
}
async function clickPoint(x: number, y: number) {
  await act(async () => pointer('pointerdown', x, y))
  await act(async () => pointer('pointerup', x, y))
}
async function history(before: typeof editor.state.doc) {
  const after = editor.state.doc; expect(after).not.toEqual(before)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo()); expect(editor.state.doc).toEqual(after)
}

function diagonal() { const n = node('line', 100, 100, 100, 100); n.fills = []; n.strokes = [stroke()]; return n }
async function cancelDrag(x: number, y: number, endX: number, endY: number) {
  await act(async () => pointer('pointerdown', x, y)); await act(async () => pointer('pointermove', endX, endY)); await act(async () => pointer('pointercancel', endX, endY))
}
test('set-tool-bend: real edge hit changes cubic shape while preserving endpoints, cancel and history', async () => {
  const n = diagonal(); await render([n]); const before = editor.state.doc
  await activate('set-tool-bend'); await cancelDrag(150, 150, 170, 130); unchanged(before)
  await act(async () => pointer('pointerdown', 150, 150)); await act(async () => pointer('pointerup', 170, 130))
  const result = editor.state.doc.nodes[n.id], net = result.network!
  expect(net).toBeDefined(); expect(net.edges).toHaveLength(1); expect(net.edges[0].c1).toBeDefined(); expect(net.edges[0].c2).toBeDefined()
  const points = net.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))
  expect(points).toEqual([{ x: 100, y: 100 }, { x: 200, y: 200 }])
  const controls = [net.edges[0].c1!, net.edges[0].c2!].map(p => apply(worldMatrix(editor.state.doc, n.id), p))
  expect(controls.some(p => Math.abs(p.x - p.y) > 1)).toBe(true)
  await history(before)
})
test('set-tool-cut: actual midpoint click splits a path into independent endpoints without moving it', async () => {
  const n = diagonal(); await render([n]); const before = editor.state.doc
  await activate('set-tool-cut'); await clickPoint(150, 150)
  const result = editor.state.doc.nodes[n.id], net = result.network!
  expect(net.vertices).toHaveLength(4); expect(net.edges).toHaveLength(2)
  const points = net.vertices.map(v => apply(worldMatrix(editor.state.doc, n.id), v))
  // Rust vector_tools::nearest uses 64 samples then 32 ternary refinements.
  // For this 100-unit diagonal the half-interval bound is 3.622e-6 per axis;
  // recorded actual world split is 150.0000017671581. This 5e-6 tolerance
  // covers solver precision, not topology, endpoint movement, or history loss.
  const split = net.vertices.filter((_, i) => Math.abs(points[i].x - 150) < 5e-6 && Math.abs(points[i].y - 150) < 5e-6)
  expect(split).toHaveLength(2)
  expect(split[0].id).not.toBe(split[1].id)
  expect({ x: split[0].x, y: split[0].y }).toEqual({ x: split[1].x, y: split[1].y })
  for (const point of points) { expect(point.x).toBe(point.y); expect(point.x).toBeGreaterThanOrEqual(100); expect(point.x).toBeLessThanOrEqual(200) }
  const start = net.vertices.find((_, i) => points[i].x === 100 && points[i].y === 100)!
  const end = net.vertices.find((_, i) => points[i].x === 200 && points[i].y === 200)!
  expect(start).toBeDefined(); expect(end).toBeDefined()
  const first = net.edges.find(edge => edge.from === start.id)!, last = net.edges.find(edge => edge.to === end.id)!
  expect(first).toBeDefined(); expect(last).toBeDefined(); expect(first.id).not.toBe(last.id)
  expect(split.map(v => v.id)).toContain(first.to); expect(split.map(v => v.id)).toContain(last.from)
  expect(first.to).not.toBe(last.from)
  expect(new Set(net.edges.flatMap(edge => [edge.from, edge.to])).size).toBe(4)
  for (const edge of net.edges) { expect(edge.c1 ?? null).toBeNull(); expect(edge.c2 ?? null).toBeNull() }
  expect(points).toContainEqual({ x: 100, y: 100 }); expect(points).toContainEqual({ x: 200, y: 200 })
  expect(new Set(net.vertices.map(v => v.id)).size).toBe(4); expect(editor.state.selection).toEqual([n.id])
  await history(before)
})
test.each([0, 1])('Figma Cut snaps at a %ipx anchor offset and restores the anchor on Undo', async offset => {
  const group = node('group', 120, 130, 120, 80)
  const n = node('vector', 8, 12, 98, 52)
  n.fills = []; n.strokes = [stroke('#1358be', 3)]
  n.network = {
    vertices: [{ id: 'a', x: 0, y: 52 }, { id: 'b', x: 49, y: 0 }, { id: 'c', x: 98, y: 52 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', c1: { x: 0, y: 20 } }, { id: 'bc', from: 'b', to: 'c' }],
    fillRule: 'nonzero',
  }
  group.children = [n.id]
  const before = await render([group, n], [group.id])
  const matrix = worldMatrix(before, n.id)
  const anchor = apply(matrix, n.network.vertices[1])
  await act(async () => editor.select([n.id]))
  await act(async () => key('Enter'))
  const handle = mount.querySelector('[data-testid="vector-anchor"][data-vertex-id="b"]')!
  await act(async () => pointer('pointerdown', anchor.x, anchor.y, {}, handle))
  await act(async () => pointer('pointerup', anchor.x, anchor.y))
  expect(editor.state.editingVertex).toBe('b')
  await activate('set-tool-cut')
  await clickPoint(anchor.x + offset, anchor.y + offset)

  const after = editor.state.doc
  const pieces = after.nodes[group.id].children
  expect(pieces).toHaveLength(2)
  expect(editor.state.selection).toEqual(pieces)
  // Splitting one path into two layers leaves single-layer point edit mode.
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(after.nodes[n.id].network?.edges.map(edge => edge.id)).toEqual(['ab'])
  expect(after.nodes[pieces[1]].network?.edges.map(edge => edge.id)).toEqual(['bc'])
  for (const child of pieces) {
    const path = after.nodes[child]
    expect(path.strokes).toEqual(n.strokes)
    expect(path.network?.vertices).toHaveLength(2)
    expect(apply(worldMatrix(after, child), path.network!.vertices.find(vertex => vertex.id === 'b')!)).toEqual(anchor)
  }
  expect(apply(worldMatrix(after, n.id), after.nodes[n.id].network!.edges[0].c1!))
    .toEqual(apply(matrix, n.network.edges[0].c1!))
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([n.id])
  // The split left point edit mode, so undo restores the geometry but not the
  // closed point-edit session.
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(after)
  expect(editor.state.selection).toEqual(pieces)
  expect(editor.state.tool).toBe('select')
})
test('Figma vector editing routes X to Cut only in context and preserves Escape, undo and clipboard Cut', async () => {
  const n = node('rectangle', 100, 100, 200, 160); n.radii = [12, 12, 12, 12]
  await render([n]); await act(async () => editor.select([n.id]))
  const before = editor.state.doc, original = editableNetwork(before.nodes[n.id])
  await act(async () => key('Enter'))
  expect(editor.state.tool).toBe('vector'); expect(editor.state.doc).toBe(before)
  await act(async () => { key('x'); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(editor.state.tool).toBe('cut')
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('select'); expect(editor.state.doc).toBe(before)
  let outsideVector!: KeyboardEvent
  await act(async () => { outsideVector = key('x'); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(editor.state.tool).toBe('select'); expect(outsideVector.defaultPrevented).toBe(false)
  await act(async () => key('Enter'))
  await act(async () => { key('x'); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(editor.state.tool).toBe('cut')
  await clickPoint(150, 100)
  const result = editor.state.doc.nodes[n.id], network = result.network!
  expect(result.kind).toBe('vector')
  expect(network.vertices).toHaveLength(original.vertices.length + 2)
  expect(network.edges).toHaveLength(original.edges.length + 1)
  const split = network.vertices.filter(vertex => {
    const point = apply(worldMatrix(editor.state.doc, n.id), vertex)
    return Math.abs(point.x - 150) < 5e-6 && Math.abs(point.y - 100) < 5e-6
  })
  expect(split).toHaveLength(2); expect(split[0].id).not.toBe(split[1].id)
  expect({ x: split[0].x, y: split[0].y }).toEqual({ x: split[1].x, y: split[1].y })
  await act(async () => { key('z', { code: 'KeyZ', metaKey: true }); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  // The OS clipboard write now goes through a dynamic `import('./clipboard-export')`
  // plus the Sketch representation render, so poll instead of a fixed microtask
  // count; the trailing rounds settle the post-write React updates inside act().
  await act(async () => {
    key('x', { code: 'KeyX', metaKey: true })
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(editor.state.doc.nodes[n.id]).toBeUndefined(); expect(editor.state.tool).toBe('select')
  await act(async () => { key('z', { code: 'KeyZ', metaKey: true }); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
})
test.each([
  ['bottom', 149, 152, ['a', 'b', 'c'], ['ab', 'bc']],
  ['right', 174, 126, ['c', 'a', 'b'], ['ca', 'ab']],
] as const)('Sketch Scissors removes the entire %s edge and preserves the remaining contour', async (_side, x, y, vertices, edges) => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const triangle = node('vector', 100, 100, 98, 52)
  triangle.name = 'Triangle'
  triangle.fills = []
  triangle.strokes = [stroke('#1690e0', 3)]
  triangle.network = {
    vertices: [{ id: 'a', x: 0, y: 52 }, { id: 'b', x: 49, y: 0 }, { id: 'c', x: 98, y: 52 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
    fillRule: 'nonzero',
  }
  const before = await render([triangle])
  await act(async () => editor.select([triangle.id]))
  await activate('set-tool-cut')
  await clickPoint(x, y)
  const result = editor.state.doc.nodes[triangle.id]
  expect(result.name).toBe('路径')
  expect(result.network?.vertices.map(vertex => vertex.id)).toEqual(vertices)
  expect(result.network?.edges.map(edge => edge.id)).toEqual(edges)
  expect(result.strokes).toEqual(before.nodes[triangle.id].strokes)
  expect(editor.state.selection).toEqual([triangle.id])
  expect(editor.state.tool).toBe('cut')
  await history(before)
})

test('Sketch Scissors selects and opens a shape it hits with no prior selection (#5833)', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const triangle = node('vector', 100, 100, 98, 52)
  triangle.name = 'Triangle'
  triangle.fills = []
  triangle.strokes = [stroke('#1690e0', 3)]
  triangle.network = {
    vertices: [{ id: 'a', x: 0, y: 52 }, { id: 'b', x: 49, y: 0 }, { id: 'c', x: 98, y: 52 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
    fillRule: 'nonzero',
  }
  const before = await render([triangle])
  // Nothing is selected: the pointer hit must still own the cut.
  await activate('set-tool-cut')
  await clickPoint(149, 152)
  const result = editor.state.doc.nodes[triangle.id]
  expect(result.network?.edges.map(edge => edge.id)).toEqual(['ab', 'bc'])
  expect(editor.state.selection).toEqual([triangle.id])
  await history(before)
})

test('set-tool-measure: actual Canvas final release reports distance, persists the redline and undoes', async () => {
  await render([]); const before = editor.state.doc
  await activate('set-tool-measure'); await cancelDrag(100, 100, 120, 120); unchanged(before)
  await act(async () => pointer('pointerdown', 100, 100)); await act(async () => pointer('pointerup', 160, 180))
  const overlay = mount.querySelector('[data-testid="utility-gesture"]')!
  expect(overlay).not.toBeNull(); expect(overlay.querySelector('text')!.textContent).toBe('100.00 · ΔX 60.00 · ΔY 80.00')
  expect(overlay.querySelector('polyline')!.getAttribute('points')).toBe('100,100 160,180')
  const measures = (editor.state.doc.fdCompatibility?.extensions?.['design.futureox/dev-measures'] as any)?.items
  expect(measures).toHaveLength(1)
  expect(measures[0]).toMatchObject({ pageId: editor.state.page, from: { x: 100, y: 100 }, to: { x: 160, y: 180 } })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})
test('set-tool-offset-path: a drag bakes a new layer with the exact release offset and keeps the original (#5833)', async () => {
  const n = node('rectangle', 100, 100, 100, 80); await render([n]); await act(async () => editor.select([n.id])); const before = editor.state.doc
  await activate('set-tool-offset-path'); await cancelDrag(150, 140, 170, 140); unchanged(before)
  await act(async () => pointer('pointerdown', 150, 140)); await act(async () => pointer('pointerup', 175, 140))
  // The drag bake honours the inspector's default "Create new layer": the
  // original layer keeps its authored geometry while the copy carries the
  // exact kernel offset outline.
  const original = editor.state.doc.nodes[n.id]
  expect(original.kind).toBe('rectangle')
  expect(original.pathOffset).toBeUndefined()
  expect(original.vectorGeometry).toBeUndefined()
  expect(original.width).toBe(100); expect(original.height).toBe(80)
  const copyId = editor.state.doc.pages[0].children.find(id => id !== n.id)!
  const result = editor.state.doc.nodes[copyId]
  expect(result.kind).toBe('vector')
  expect(result.pathOffset).toBeUndefined()
  expect(result.vectorGeometry).toBeDefined()
  expect(result.vectorGeometry!.cornerSource).toBeDefined()
  expect(result.width).toBeCloseTo(150)
  expect(result.height).toBeCloseTo(130)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  await history(before)
})
test('set-tool-offset-path: with the copy preference off the drag bakes in place again (#5833)', async () => {
  const n = node('rectangle', 100, 100, 100, 80); await render([n]); await act(async () => editor.select([n.id])); const before = editor.state.doc
  setOffsetBakeCreatesLayerPreferred(false)
  await activate('set-tool-offset-path')
  await act(async () => pointer('pointerdown', 150, 140)); await act(async () => pointer('pointerup', 175, 140))
  setOffsetBakeCreatesLayerPreferred(true)
  const result = editor.state.doc.nodes[n.id]
  expect(result.kind).toBe('vector')
  expect(result.vectorGeometry?.cornerSource).toBeDefined()
  expect(editor.state.doc.pages[0].children).toEqual([n.id])
  await history(before)
})

test('set-tool-text-path: actual selected path creates linked text geometry and preserves source with history', async () => {
  const n = diagonal(); await render([n]); await act(async () => editor.select([n.id])); const before = editor.state.doc
  const network = editableNetwork(before.nodes[n.id])
  await activate('set-tool-text-path'); await clickPoint(150, 150)
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  const text = editor.state.doc.nodes[editor.state.selection[0]]
  expect(text.kind).toBe('text'); expect(text.text).toBe('沿路径输入文字')
  expect(text.textPath).toEqual({ network, offset: 0, normal: 0, reverse: false })
  expect(text.transform).toEqual(worldMatrix(before, n.id)); expect(editor.state.doc.nodes[n.id]).toEqual(before.nodes[n.id])
  await history(before)
})
test('set-tool-type: FigJam alias actually draws a text node, cancels then commits exact geometry/history', async () => {
  await render([]); const before = editor.state.doc
  await activate('set-tool-type'); expect(editor.state.tool).toBe('text'); await cancelDrag(100, 100, 130, 120); unchanged(before)
  await act(async () => pointer('pointerdown', 100, 100)); await act(async () => pointer('pointerup', 180, 160))
  const ids = editor.state.doc.pages[0].children; expect(ids).toHaveLength(1)
  const n = editor.state.doc.nodes[ids[0]]; expect(n.kind).toBe('text'); expect(n.transform.slice(4)).toEqual([100, 100]); expect(n.width).toBeCloseTo(80, 8); expect(n.height).toBeCloseTo(60, 8)
  await history(before)
})
async function lasso(points: [number, number][] = [[80, 80], [170, 80], [170, 170], [80, 170]]) {
  await act(async () => pointer('pointerdown', points[0][0], points[0][1]))
  for (const [x, y] of points.slice(1)) await act(async () => pointer('pointermove', x, y))
  await act(async () => pointer('pointerup', points[0][0], points[0][1]))
}
test('set-tool-vector-lasso: actual polygon selects eligible layers without document/history', async () => {
  const a = node('rectangle', 100, 100, 40, 40), outside = node('rectangle', 300, 100, 40, 40), locked = node('rectangle', 110, 110, 20, 20); locked.locked = true
  await render([a, outside, locked]); const before = editor.state.doc
  await activate('set-tool-vector-lasso'); await cancelDrag(80, 80, 170, 80); unchanged(before); expect(editor.state.selection).toEqual([])
  await lasso(); expect(editor.state.selection).toEqual([a.id]); unchanged(before)
})
test('set-tool-vector-lasso: a selected shape does not hijack the lasso into vertex editing', async () => {
  const n = diagonal(); await render([n]); await act(async () => editor.select([n.id])); const before = editor.state.doc
  await activate('set-tool-vector-lasso'); await lasso()
  expect(editor.state.tool).toBe('vector-lasso'); expect(editor.state.selection).toEqual([n.id])
  expect(editor.state.editingVertices ?? []).toEqual([]); unchanged(before)
})
test('set-tool-vector-lasso: nested and clipped layers follow visible geometry instead of root centers', async () => {
  const frame = node('frame', 0, 0, 200, 200), nested = node('rectangle', 20, 120, 20, 20), hiddenOverflow = node('rectangle', 260, 20, 40, 40)
  frame.clip = true; frame.children = [nested.id, hiddenOverflow.id]
  await render([frame, nested, hiddenOverflow], [frame.id]); const before = editor.state.doc
  await activate('set-tool-vector-lasso')
  await lasso([[250, 10], [320, 10], [320, 80], [250, 80]])
  expect(editor.state.selection).toEqual([])
  await lasso([[10, 10], [80, 10], [80, 50], [10, 50]])
  expect(editor.state.selection).toEqual([frame.id])
  await lasso([[10, 110], [50, 110], [50, 150], [10, 150]])
  expect(editor.state.selection).toEqual([nested.id])
  unchanged(before)
})
test('#4491 Figma Shift-drag locks a vector anchor to an axis and Enter/Escape clear editingVertices', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }); shortcutPreference.set('figma-like')
  const n = diagonal(); const before = await render([n])
  const first = editableNetwork(before.nodes[n.id]).vertices[0]
  await act(async () => { editor.select([n.id]); editor.set({ tool: 'vector', editingVertex: first.id, editingVertices: [first.id] }) })
  const anchor = mount.querySelector(`[data-testid="vector-anchor"][data-vertex-id="${first.id}"]`)!
  expect(anchor).not.toBeNull()
  await act(async () => pointer('pointerdown', 100, 100, { shiftKey: true }, anchor))
  await act(async () => pointer('pointermove', 150, 120, { shiftKey: true }))
  await runFrames()
  await act(async () => pointer('pointerup', 150, 120, { shiftKey: true }))
  const moved = editor.state.doc.nodes[n.id].network!.vertices.find(vertex => vertex.id === first.id)!
  expect(moved.x).toBeCloseTo(50, 6)
  expect(moved.y).toBeCloseTo(0, 6)
  expect(editor.state.tool).toBe('vector')
  await act(async () => key('Enter'))
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
  await act(async () => { editor.set({ tool: 'vector', editingVertex: moved.id, editingVertices: [moved.id] }); key('Escape') })
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
})
test('#4491 Figma Cmd-drag on a vector edge quick-bends that segment in one undoable edit', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }); shortcutPreference.set('figma-like')
  const n = diagonal(); const before = await render([n])
  await act(async () => { editor.select([n.id]); editor.set({ tool: 'vector' }) })
  const edge = mount.querySelector('[data-testid="vector-edge-hit"]')!
  expect(edge).not.toBeNull()
  await act(async () => pointer('pointerdown', 150, 150, { metaKey: true }, edge))
  await act(async () => pointer('pointermove', 170, 130, { metaKey: true }))
  await runFrames()
  await act(async () => pointer('pointerup', 170, 130, { metaKey: true }))
  const result = editor.state.doc.nodes[n.id]
  expect(result.network?.edges[0].c1).toBeDefined()
  expect(result.network?.edges[0].c2).toBeDefined()
  const points = result.network!.vertices.map(vertex => apply(worldMatrix(editor.state.doc, n.id), vertex))
  expect(points).toEqual([{ x: 100, y: 100 }, { x: 200, y: 200 }])
  expect(editor.state.tool).toBe('vector')
  await history(before)
})
test('#4491 pressing B in Figma vector edit switches to the paint bucket without document history', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }); shortcutPreference.set('figma-like')
  const n = diagonal(); const before = await render([n])
  await act(async () => { editor.select([n.id]); editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] }) })
  await act(async () => { key('b'); for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(editor.state.tool).toBe('paint-bucket')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})
