// Actual mounted Canvas/event propagation + Editor/WASM. The render-device
// boundary alone is replaced. Deterministic 60 Hz delivery does not claim
// browser/GPU FPS, compositor latency, or pixel quality.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { PageList } from './PageList'
import { nudgePreference } from './nudge-preference'
import { selectionMetric } from './selection-properties'
import { hasPendingEdits } from './pending-edits'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, uid, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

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
  localStorage.clear(); nudgePreference.reset(); interfacePreference.set({ uiMode: 'sketch' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); nudgePreference.reset(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = [], withPages = false) {
  const doc = blank('Canvas event batching'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  doc.id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; doc.pages[0].id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  doc.pages.push({ ...doc.pages[0], id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Empty page', children: [] })
  if (otherRoots.length) doc.pages.push({ ...doc.pages[0], id: uid(), name: 'Other page', children: otherRoots })
  await act(async () => { editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false }) })
  await act(async () => { root.render(<><Canvas editor={editor} />{withPages && <PageList editor={editor} onRename={() => {}} />}</>); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}

for (const platform of ['MacIntel', 'Win32', 'Linux']) for (const desktop of [false, true]) {
  test(`${platform} desktop=${desktop}: configured position/dimension repeats commit once, quick taps coalesce into one undo`, async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
    if (desktop) Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, onCommand: () => () => {} } })
    const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
    await act(async () => { editor.select([n.id]); nudgePreference.set({ small: .25, big: 2.5 }) })
    for (const repeat of [false, true, true]) await act(async () => { key('ArrowRight', { repeat }) })
    expect(editor.state.doc.nodes[n.id].transform[4]).toBe(20.75)
    expect(editor.state.version).toBe(1); expect(editor.interactionActive).toBe(true); expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => { key('ArrowRight', {}, 'keyup') })
    expect(editor.interactionActive).toBe(false); expect(hasPendingEdits(editor)).toBe(false)
    const moved = editor.state.doc
    await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
    await act(async () => editor.redo()); expect(editor.state.doc).toEqual(moved)
    const modifier = platform === 'MacIntel' ? { metaKey: true } : { ctrlKey: true }
    for (const repeat of [false, true, true]) await act(async () => { key('ArrowDown', { ...modifier, repeat, shiftKey: true }) })
    await act(async () => { key('ArrowDown', {}, 'keyup') })
    expect(selectionMetric(editor.state.doc.nodes[n.id], 'height', editor.state.doc)).toBe(87.5)
    await act(async () => editor.undo()); expect(editor.state.doc).toEqual(moved)
    for (let i = 0; i < 2; i++) await act(async () => { key('ArrowLeft'); key('ArrowLeft', {}, 'keyup') })
    expect(editor.state.doc.nodes[n.id].transform[4]).toBe(20.25)
    // Quick taps amend the preceding nudge entry instead of fragmenting undo:
    // one undo from 20.25 lands straight on `moved` (20.75).
    await act(async () => editor.undo()); expect(editor.state.doc).toEqual(moved)
    await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
  })
}

test('overlapping direction keys keep the second key repeats inside one held nudge (#6227)', async () => {
  const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
  await act(async () => { editor.select([n.id]); nudgePreference.set({ small: 1, big: 10 }) })
  await act(async () => {
    key('ArrowRight')
    key('ArrowDown')
    key('ArrowDown', { repeat: true })
    key('ArrowDown', { repeat: true })
  })
  expect(editor.state.doc.nodes[n.id].transform.slice(4)).toEqual([21, 43])
  expect(editor.interactionActive).toBe(true)
  expect(hasPendingEdits(editor)).toBe(true)
  await act(async () => { key('ArrowDown', {}, 'keyup') })
  expect(editor.interactionActive).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('Escape cancels only the active nudge; focus loss/selection change commit and stale held repeats do not restart', async () => {
  const a = node('rectangle', 20, 40, 100, 80), b = node('rectangle', 200, 40, 100, 80), before = await render([a, b])
  await act(async () => { editor.select([a.id]); key('ArrowRight'); key('ArrowRight', { repeat: true }); key('Escape') })
  expect(editor.state.doc).toEqual(before); expect(editor.state.selection).toEqual([a.id]); expect(editor.canUndo).toBe(false)
  await act(async () => { key('ArrowRight', { repeat: true }); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc).toEqual(before)
  await act(async () => { key('ArrowDown'); window.dispatchEvent(new Event('blur')) })
  expect(editor.interactionActive).toBe(false); expect(editor.state.doc.nodes[a.id].transform[5]).toBe(41)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
  await act(async () => { key('ArrowLeft'); editor.select([b.id]) })
  expect(editor.interactionActive).toBe(false); expect(editor.state.doc.nodes[a.id].transform[4]).toBe(19)
  await act(async () => { key('ArrowLeft', { repeat: true }) }); expect(editor.state.doc.nodes[b.id].transform[4]).toBe(200)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
})

test('input focus, IME, AltGraph, busy state and pointer transactions retain keyboard ownership', async () => {
  const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
  await act(async () => editor.select([n.id]))
  const input = document.createElement('input'); document.body.append(input)
  await act(async () => { input.focus(); key('ArrowRight', {}, 'keydown', input) })
  expect(editor.state.doc).toEqual(before)
  await act(async () => {
    host().focus(); key('ArrowRight', { isComposing: true }); key('ArrowRight', { keyCode: 229 })
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }); Object.defineProperty(event, 'getModifierState', { value: (key: string) => key === 'AltGraph' }); host().dispatchEvent(event)
    editor.set({ busy: true }); key('ArrowRight'); editor.set({ busy: false })
    editor.begin('Pointer edit'); editor.preview({ [n.id]: { width: 125 } }); key('ArrowRight'); editor.cancel()
  })
  expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async () => { key('ArrowRight'); input.focus() })
  expect(editor.interactionActive).toBe(false); expect(editor.state.doc.nodes[n.id].transform[4]).toBe(21)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
})

test('fractional movement under scaled/rotated parents, vector movement and dimension clamping remain reversible', async () => {
  const frame = node('frame', 10, 20, 400, 300), n = node('rectangle', 10, 20, 50, 40)
  frame.transform = [0, 2, -2, 0, 10, 20]; frame.children = [n.id]
  const before = await render([frame, n], [frame.id])
  await act(async () => { editor.select([n.id]); nudgePreference.set({ small: .25, big: 2.5 }); key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc.nodes[n.id].transform[4]).toBeCloseTo(10); expect(editor.state.doc.nodes[n.id].transform[5]).toBeCloseTo(19.875)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
  await act(async () => { editor.update([n.id], { width: .01 }); key('ArrowLeft', { metaKey: true }); key('ArrowLeft', {}, 'keyup') })
  // The dimension field is in the same world-scaled units as the Inspector:
  // a 0.01 minimum under a 2x parent is 0.005 local units.
  expect(editor.state.doc.nodes[n.id].width).toBe(.005)
  await act(async () => editor.undo()); expect(editor.state.doc.nodes[n.id].width).toBe(.01)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
  const v = node('vector', 100, 100, 20, 20); v.network = { fillRule: 'nonzero', vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 20 }], edges: [{ id: 'ab', from: 'a', to: 'b' }] }
  const vectorBefore = await render([v])
  await act(async () => { editor.select([v.id]); editor.set({ tool: 'vector', editingVertex: 'a' }); key('ArrowRight'); key('ArrowRight', { repeat: true }); key('ArrowRight', {}, 'keyup') })
  // A normalized network can move its origin along with the first point.
  const moved = editor.state.doc.nodes[v.id]
  const [first, second] = moved.network!.vertices
  expect(first.x + moved.transform[4]).toBe(100.5)
  expect(second.x + moved.transform[4]).toBe(120)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(vectorBefore)
})

test.each([
  { mode: 'figma' as const, direction: -1, accelerated: 100 },
  { mode: 'sketch' as const, direction: 1, accelerated: 10 },
])('empty-selection repeated arrows pan $mode without moving objects or writing history', async ({ mode, direction, accelerated }) => {
  interfacePreference.set({ uiMode: mode })
  const before = await render([])
  await act(async () => { editor.set({ tool: 'frame', view: { x: 12, y: -4, zoom: 2 } }); nudgePreference.set({ small: 1, big: 10 }) })
  await act(async () => {
    key('ArrowRight'); key('ArrowRight', { repeat: true }); key('ArrowLeft'); key('ArrowUp'); key('ArrowDown', { shiftKey: true })
  })
  expect(editor.state.view).toEqual({ x: 12 + 10 * direction, y: -4 - 10 * direction + accelerated * direction, zoom: 2 })
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('Enter selects both children of a group and Shift+Enter selects the group', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const group = node('group', 40, 40, 200, 80), a = node('rectangle', 10, 10, 40, 40), b = node('ellipse', 80, 10, 36, 36)
  group.children = [a.id, b.id]
  const before = await render([group, a, b], [group.id])
  await act(async () => editor.select([group.id]))
  await act(async () => key('Enter'))
  expect(editor.state.selection).toHaveLength(2)
  expect(new Set(editor.state.selection)).toEqual(new Set([a.id, b.id]))
  await act(async () => key('Enter', { shiftKey: true }))
  expect(editor.state.selection).toEqual([group.id])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('#5184 macOS Meta keyup commits a held resize nudge so Escape clears selection', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  interfacePreference.set({ uiMode: 'figma' })
  const n = node('rectangle', 20, 40, 100, 80)
  await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => {
    key('ArrowRight', { metaKey: true, shiftKey: true })
    key('Meta', { shiftKey: true }, 'keyup')
  })
  expect(editor.state.doc.nodes[n.id].width).toBe(110)
  expect(editor.interactionActive).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async () => key('Escape'))
  expect(editor.state.doc.nodes[n.id].width).toBe(110)
  expect(editor.state.selection).toEqual([])
})

test('#5184 CSS Grid auto-layout children reorder by cell with arrow keys', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const grid = node('frame', 0, 0, 200, 100)
  grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
  const cells = [0, 1, 2, 3].map(() => node('rectangle', 0, 0, 40, 40))
  grid.children = cells.map(cell => cell.id)
  await render([grid, ...cells], [grid.id])
  await act(async () => editor.select([cells[0].id]))
  await act(async () => { key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc.nodes[grid.id].children).toEqual([cells[1].id, cells[0].id, cells[2].id, cells[3].id])
  expect(editor.state.doc.nodes[cells[0].id].transform[4]).toBe(100)
  expect(editor.state.doc.nodes[cells[1].id].transform[4]).toBe(0)
  await act(async () => { key('ArrowDown'); key('ArrowDown', {}, 'keyup') })
  expect(editor.state.doc.nodes[grid.id].children).toEqual([cells[1].id, cells[3].id, cells[2].id, cells[0].id])
})

test('Figma defaults nudge 1px and Shift+arrow 10px as one undo each', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => { key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc.nodes[n.id].transform[4]).toBe(21)
  await act(async () => { key('ArrowDown', { shiftKey: true }); key('ArrowDown', { shiftKey: true }, 'keyup') })
  expect(editor.state.doc.nodes[n.id].transform[5]).toBe(50)
  await act(async () => editor.undo()); await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
})

test('Delete and Backspace remove the selection and undo restores it', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const n = node('rectangle', 20, 40, 40, 40), before = await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[n.id]).toBeUndefined()
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
  await act(async () => { editor.select([n.id]); key('Delete') })
  expect(editor.state.doc.nodes[n.id]).toBeUndefined()
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
})

test('Cmd+A selects entered siblings, and bracket keys reorder inside the parent', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const frame = node('frame', 0, 0, 400, 300), a = node('rectangle', 20, 30, 40, 40), b = node('rectangle', 80, 30, 40, 40), outside = node('rectangle', 500, 30, 40, 40)
  frame.children = [a.id, b.id]
  await render([frame, a, b, outside], [frame.id, outside.id])
  await act(async () => editor.select([a.id]))
  await act(async () => key('a', { metaKey: true }))
  expect(editor.state.selection).toEqual([a.id, b.id])
  await act(async () => editor.select([frame.id]))
  await act(async () => key('a', { metaKey: true }))
  expect(editor.state.selection).toEqual([frame.id, outside.id])
  await act(async () => editor.select([a.id]))
  await act(async () => key(']', { code: 'BracketRight' }))
  expect(editor.state.doc.nodes[frame.id].children).toEqual([b.id, a.id])
  await act(async () => key('[', { code: 'BracketLeft' }))
  expect(editor.state.doc.nodes[frame.id].children).toEqual([a.id, b.id])
})

test('#2639 Figma mode arrow keys reorder Auto Layout flow children while absolute children still nudge', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const frame = node('frame', 0, 0, 300, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 0, 0, 40, 40)
  const abs = node('rectangle', 20, 20, 30, 30)
  abs.sizing = { ...defaultSizing(), absolute: true }
  frame.children = [a.id, b.id, abs.id]
  await render([frame, a, b, abs], [frame.id])

  // Flow child reorders on ArrowRight / ArrowLeft in Figma mode
  await act(async () => editor.select([a.id]))
  await act(async () => { key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([b.id, a.id, abs.id])
  await act(async () => { key('ArrowLeft'); key('ArrowLeft', {}, 'keyup') })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([a.id, b.id, abs.id])

  // Absolute child still nudges instead of reordering
  const beforeAbsX = editor.state.doc.nodes[abs.id].transform[4]
  await act(async () => editor.select([abs.id]))
  await act(async () => { key('ArrowRight'); key('ArrowRight', {}, 'keyup') })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([a.id, b.id, abs.id])
  expect(editor.state.doc.nodes[abs.id].transform[4]).toBe(beforeAbsX + 1)
})
