// Mounted Canvas + real Editor/WASM coverage for opt-in deferred
// cross-parent drag reparenting (VITE_DESIGN_DEFER_DRAG_REPARENT, exact '0'
// kill switch). Only the render-device boundary is replaced by a GPU move
// control double; no compositor, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import type { GpuMoveControl } from './kernel/interaction-layers'
import { allParents, worldMatrix } from './geometry'
import { blank, node, uid, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'

const boundary = vi.hoisted(() => ({ control: undefined as GpuMoveControl | undefined }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    if (props.interaction) props.interaction.control.current = boundary.control ?? null
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_DEFER_DRAG_REPARENT', '1')
  boundary.control = undefined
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
  localStorage.clear(); shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]; frames.clear()
    for (const fn of batch) fn(performance.now())
  })
}

function fixture(): { doc: DesignDocument; a: DesignNode; b: DesignNode; c: DesignNode; child: DesignNode } {
  const doc = blank('Defer drag reparent')
  const a = node('frame', 0, 0, 200, 200); a.name = 'A'
  const b = node('frame', 300, 0, 200, 200); b.name = 'B'
  const c = node('frame', 600, 0, 300, 300); c.name = 'C'
  const child = node('rectangle', 20, 20, 40, 40); child.name = 'Mover'
  a.children = [child.id]
  doc.nodes = Object.fromEntries([a, b, c, child].map(n => [n.id, n]))
  doc.pages[0].children = [a.id, b.id, c.id]
  return { doc, a, b, c, child }
}

function gpuControl(options: { previewFailure?: () => number } = {}) {
  const apply = vi.fn((document: DesignDocument, patches: Record<string, Partial<DesignNode>>) => {
    const id = Object.keys(patches)[0]
    const before = document.nodes[id]?.transform, after = patches[id]?.transform
    if (!before || !after) return null
    return { x: after[4] - before[4], y: after[5] - before[5] }
  })
  const end = vi.fn()
  const control: GpuMoveControl = {
    apply, end, isActive: () => true, covers: () => true, feedbackPending: () => false,
    ...(options.previewFailure ? { previewFailure: options.previewFailure } : {}),
  }
  return { control, apply, end }
}

async function render(doc: DesignDocument, select: string[] = []) {
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  if (select.length) editor.select(select)
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}

const parentOf = (doc: DesignDocument, id: string) => allParents(doc).get(id)
const world = (doc: DesignDocument, id: string) => worldMatrix(doc, id)

test('opt-in multi-selection drag across parents stays deferred and commits exact world poses with undo/redo', async () => {
  const doc = blank('Multi parent defer')
  const a = node('frame', 0, 0, 200, 200), b = node('frame', 300, 0, 200, 200), c = node('frame', 600, 0, 300, 300)
  const childA = node('rectangle', 20, 20, 40, 40), childB = node('rectangle', 20, 20, 40, 40)
  a.children = [childA.id]; b.children = [childB.id]
  doc.nodes = Object.fromEntries([a, b, c, childA, childB].map(n => [n.id, n]))
  doc.pages[0].children = [a.id, b.id, c.id]
  const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(doc, [childA.id, childB.id])
  const beforeA = world(before, childA.id), beforeB = world(before, childB.id)
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 640, 110); await flushFrames() })
  expect(editor.interactionActive).toBe(true)
  // Both parents remain untouched during the deferred drag.
  expect(parentOf(editor.state.doc, childA.id)).toBe(a.id)
  expect(parentOf(editor.state.doc, childB.id)).toBe(b.id)
  expect(gpu.apply).toHaveBeenCalledTimes(1)
  await act(async () => pointer('pointerup', 640, 110))
  const after = editor.state.doc
  expect(editor.interactionActive).toBe(false)
  expect(parentOf(after, childA.id)).toBe(c.id)
  expect(parentOf(after, childB.id)).toBe(c.id)
  const afterA = world(after, childA.id), afterB = world(after, childB.id)
  expect(afterA[4] - beforeA[4]).toBeCloseTo(600, 6)
  expect(afterA[5] - beforeA[5]).toBeCloseTo(70, 6)
  expect(afterB[4] - beforeB[4]).toBeCloseTo(600, 6)
  expect(afterB[5] - beforeB[5]).toBeCloseTo(70, 6)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(after)
})

test('returning to the starting parent before release commits only the final same-parent pose', async () => {
  const f = fixture(); const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(f.doc, [f.child.id])
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 60, 50); await flushFrames() })
  await act(async () => { pointer('pointermove', 350, 40); await flushFrames() })
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.a.id)
  await act(async () => { pointer('pointermove', 60, 50); await flushFrames() })
  await act(async () => pointer('pointerup', 60, 50))
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.a.id)
  expect(editor.state.doc.nodes[f.a.id].children).toEqual([f.child.id])
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([40, 30])
  expect(gpu.apply).toHaveBeenCalledTimes(3)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test("the exact '0' kill switch restores live cross-parent document previews before release", async () => {
  vi.stubEnv('VITE_DESIGN_DEFER_DRAG_REPARENT', '0')
  const f = fixture(); const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(f.doc, [f.child.id])
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 50, 40); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalledTimes(1)
  await act(async () => { pointer('pointermove', 350, 40); await flushFrames() })
  // With the kill switch the authored preview reparents during the drag and
  // does not consume the cross-parent sample through the GPU control.
  expect(gpu.apply).toHaveBeenCalledTimes(1)
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.b.id)
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([330, 20])
  await act(async () => pointer('pointerup', 350, 40))
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.b.id)
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([330, 20])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test.each(['pointercancel', 'escape', 'blur'] as const)('%s cancels a pending cross-parent move and the next drag commits only its own delta', async action => {
  const f = fixture(); const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(f.doc, [f.child.id])
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 50, 40); await flushFrames() })
  await act(async () => { pointer('pointermove', 350, 40); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalledTimes(2)
  await act(async () => {
    if (action === 'pointercancel') pointer('pointercancel', 350, 40, {}, host())
    else if (action === 'escape') host().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    else window.dispatchEvent(new Event('blur'))
  })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false); expect(editor.canRedo).toBe(false)
  expect(gpu.end).toHaveBeenCalled()
  // A later gesture must not replay the discarded cross-parent pending patches.
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 60, 50); await flushFrames() })
  await act(async () => pointer('pointerup', 60, 50))
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.a.id)
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([40, 30])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('page switch mid-drag cancels the deferred gesture and never commits pending patches to the new page', async () => {
  const f = fixture()
  const page2Id = uid()
  const d = node('frame', 0, 0, 300, 300); d.name = 'Page 2 frame'
  const other = node('rectangle', 50, 50, 30, 30); d.children = [other.id]
  f.doc.pages.push({ ...f.doc.pages[0], id: page2Id, name: 'Page 2', children: [d.id] })
  f.doc.nodes[d.id] = d; f.doc.nodes[other.id] = other
  const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(f.doc, [f.child.id])
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 350, 40); await flushFrames() })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { editor.set({ page: page2Id }) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.page).toBe(page2Id)
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  // Late release coordinates over page 2 must not touch the replacement page.
  await act(async () => pointer('pointerup', 100, 100))
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.doc.pages.find(p => p.id === page2Id)!.children).toEqual([d.id])
  expect(editor.canUndo).toBe(false)
  await act(async () => { editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false }); editor.select([other.id]) })
  await act(async () => pointer('pointerdown', 65, 65))
  await act(async () => { pointer('pointermove', 85, 75); await flushFrames() })
  await act(async () => pointer('pointerup', 85, 75))
  expect(world(editor.state.doc, other.id).slice(4)).toEqual([70, 60])
  expect(parentOf(editor.state.doc, other.id)).toBe(d.id)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('a GPU preview failure mid-drag falls back to live cross-parent preview and exact release', async () => {
  const f = fixture(); let failed = 0
  const gpu = gpuControl({ previewFailure: () => failed }); boundary.control = gpu.control
  const before = await render(f.doc, [f.child.id])
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => { pointer('pointermove', 50, 40); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalledTimes(1)
  failed = 1
  await act(async () => { pointer('pointermove', 350, 40); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalledTimes(1)
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.b.id)
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([330, 20])
  await act(async () => pointer('pointerup', 350, 40))
  expect(parentOf(editor.state.doc, f.child.id)).toBe(f.b.id)
  expect(world(editor.state.doc, f.child.id).slice(4)).toEqual([330, 20])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('nested frame child reparents to the drop frame with exact world pose and single-step undo', async () => {
  const doc = blank('Nested defer')
  const outer = node('frame', 0, 0, 260, 260), inner = node('frame', 20, 30, 120, 120)
  const leaf = node('rectangle', 10, 15, 30, 30), target = node('frame', 400, 0, 200, 200)
  inner.children = [leaf.id]; outer.children = [inner.id]
  doc.nodes = Object.fromEntries([outer, inner, leaf, target].map(n => [n.id, n]))
  doc.pages[0].children = [outer.id, target.id]
  const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(doc, [leaf.id])
  const start = world(before, leaf.id)
  await act(async () => pointer('pointerdown', 40, 50))
  await act(async () => { pointer('pointermove', 460, 90); await flushFrames() })
  expect(parentOf(editor.state.doc, leaf.id)).toBe(inner.id)
  await act(async () => pointer('pointerup', 460, 90))
  expect(parentOf(editor.state.doc, leaf.id)).toBe(target.id)
  const after = world(editor.state.doc, leaf.id)
  expect(after[4] - start[4]).toBeCloseTo(420, 6)
  expect(after[5] - start[5]).toBeCloseTo(40, 6)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => editor.redo())
  expect(parentOf(editor.state.doc, leaf.id)).toBe(target.id)
})

test('cross-page layer move via moveLayersToPage preserves pose and undo/redo independently of the canvas flag', async () => {
  const doc = blank('Cross-page layer move')
  const rect = node('rectangle', 20, 30, 60, 40)
  rect.transform = [0, 1, -1, 0, 20, 30]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const page2Id = uid()
  doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffffff' })
  editor.dispose(); editor = new Editor(doc)
  const before = editor.state.doc
  expect(editor.moveLayersToPage(page2Id, [rect.id])).toBe(true)
  const moved = editor.state.doc
  expect(moved.pages.find(p => p.id === page2Id)!.children).toEqual([rect.id])
  expect(editor.state.page).toBe(page2Id)
  expect(world(moved, rect.id)).toEqual(world(before, rect.id))
  expect(editor.state.selection).toEqual([rect.id])
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.page).toBe(before.pages[0].id)
  editor.redo()
  expect(editor.state.doc.pages.find(p => p.id === page2Id)!.children).toEqual([rect.id])
})
