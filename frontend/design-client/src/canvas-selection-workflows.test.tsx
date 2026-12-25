// Actual mounted Canvas/event propagation + Editor/WASM. Only the render-device
// boundary is replaced; no native browser, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint, uid, type DesignNode } from './model'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { scene } from './geometry'
import { registerPendingEdit } from './pending-edits'
import { KEYBOARD_MARQUEE_FILL, KEYBOARD_SELECTION_PINK, MARQUEE_FILL, SKETCH_SELECTION } from './selection-blue'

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
beforeEach(async () => {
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
  localStorage.clear(); applyInterfaceLayout('sketch')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), otherRoots: string[] = []) {
  const doc = blank('Selection workflows'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  if (nodes.some(n => n.graphic)) doc.schemaVersion = 23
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
async function marquee(from: number[], to: number[], options: MouseEventInit = {}, downOptions = options) {
  await act(async () => pointer('pointerdown', from[0], from[1], downOptions))
  await act(async () => pointer('pointermove', to[0] - 20, to[1] - 20, downOptions))
  await act(async () => pointer('pointerup', to[0], to[1], options))
}
function unchanged(doc: typeof editor.state.doc) {
  expect(editor.state.doc).toBe(doc); expect(editor.canUndo).toBe(false); expect(editor.canRedo).toBe(false)
}
const ordered = (values: string[]) => [...values].sort()

test.each([['r', 'rectangle'], ['o', 'ellipse']])('Sketch %s returns to selection after drawing a shape', async (shortcut, kind) => {
  await render([])
  await act(async () => { key(shortcut) })
  await marquee([100, 100], [170, 150])
  const [id] = editor.state.selection
  expect(editor.state.doc.nodes[id].kind).toBe(kind)
  expect(editor.state.tool).toBe('select')
  await act(async () => {
    pointer('pointerdown', 300, 200)
    pointer('pointerup', 300, 200)
  })
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc.pages[0].children).toEqual([id])
  await act(async () => editor.undo())
  expect(editor.state.doc.pages[0].children).toEqual([])
})

test('Sketch canvas Tab starts at the page edges, cycles siblings, and stays off other pages', async () => {
  const back = node('group'), middle = node('ellipse'), front = node('rectangle'), elsewhere = node('frame')
  const first = node('rectangle'), second = node('ellipse')
  back.children = [first.id, second.id]
  const doc = await render([back, middle, front, first, second, elsewhere], [back.id, middle.id, front.id], [elsewhere.id])
  const press = async (value: string, expected: string[], shiftKey = false) => {
    await act(async () => { expect(key(value, { shiftKey }).defaultPrevented).toBe(true) })
    expect(editor.state.selection).toEqual(expected)
  }
  await press('Tab', [back.id])
  await press('Tab', [front.id])
  await press('Tab', [middle.id])
  await press('Tab', [front.id], true)
  await act(async () => editor.clearSelection())
  await press('Tab', [front.id], true)
  await act(async () => editor.select([back.id]))
  await press('Enter', [second.id, first.id])
  await press('Tab', [second.id])
  await press('Tab', [first.id])
  await press('Escape', []) // #5047: top-level ordinary group child clears on Escape.
  await press('Tab', [back.id])
  await press('Enter', [second.id, first.id])
  await press('Tab', [first.id], true)
  await press('Enter', [back.id], true) // Shift+Enter still returns to the parent.
  await act(async () => editor.select([front.id, middle.id]))
  await press('Tab', [middle.id, back.id])
  unchanged(doc)
})

test('Figma canvas Tab starts on the top page row and follows the layer list', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const back = node('rectangle'), front = node('rectangle')
  const doc = await render([back, front], [back.id, front.id])
  await act(async () => { expect(key('Tab').defaultPrevented).toBe(true) })
  expect(editor.state.selection).toEqual([front.id])
  await act(async () => { expect(key('Tab').defaultPrevented).toBe(true) })
  expect(editor.state.selection).toEqual([back.id])
  await act(async () => { expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true) })
  expect(editor.state.selection).toEqual([front.id])
  unchanged(doc)
})

test('Figma frame Enter then Tab and Shift+Tab collapse multi-selection and cycle single children', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const frame = node('frame', 100, 100, 260, 120)
  const back = node('rectangle', 20, 20, 40, 40)
  const middle = node('ellipse', 80, 20, 40, 40)
  const front = node('rectangle', 140, 20, 40, 40)
  frame.children = [back.id, middle.id, front.id]
  const doc = await render([frame, back, middle, front], [frame.id])
  const order = [front.id, middle.id, back.id]
  const press = async (value: string, options: KeyboardEventInit = {}) => {
    await act(async () => { expect(key(value, options).defaultPrevented).toBe(true) })
  }
  const outline = () => mount.querySelector('[data-testid="canvas-selection-outline"]')

  await press('Tab')
  expect(editor.state.selection).toEqual([frame.id])
  await press('Enter')
  expect(editor.state.selection).toEqual(order)
  expect(outline()?.getAttribute('data-selection-role')).toBe('union')
  expect(mount.querySelectorAll('[data-testid="canvas-selection-member"]')).toHaveLength(3)

  await press('Tab')
  expect(editor.state.selection).toEqual([order[0]])
  expect(outline()?.getAttribute('data-selection-role')).toBe('object')
  expect(mount.querySelectorAll('[data-testid="canvas-selection-member"]')).toHaveLength(0)
  for (const id of [order[1], order[2], order[0]]) {
    await press('Tab')
    expect(editor.state.selection).toEqual([id])
  }
  for (const id of [order[2], order[1], order[0]]) {
    await press('Tab', { shiftKey: true })
    expect(editor.state.selection).toEqual([id])
  }

  await act(async () => editor.select([frame.id]))
  await press('Enter')
  expect(editor.state.selection).toEqual(order)
  for (const id of [order[2], order[1], order[0], order[2]]) {
    await press('Tab', { shiftKey: true })
    expect(editor.state.selection).toEqual([id])
  }
  await press('Enter', { shiftKey: true })
  expect(editor.state.selection).toEqual([frame.id])
  unchanged(doc)
})

test('Sketch can start Tab on a locked edge and then skips locked and hidden siblings', async () => {
  const back = node('rectangle'), visible = node('ellipse'), hidden = node('group'), locked = node('rectangle')
  hidden.visible = false
  locked.locked = true
  const doc = await render([back, visible, hidden, locked])
  await act(async () => { key('Tab', { shiftKey: true }) })
  expect(editor.state.selection).toEqual([visible.id])
  await act(async () => { key('Tab') })
  expect(editor.state.selection).toEqual([back.id])
  await act(async () => { key('Tab', { shiftKey: true }) })
  expect(editor.state.selection).toEqual([visible.id])
  const input = document.createElement('input')
  mount.append(input)
  await act(async () => {
    input.focus()
    expect(key('Tab', {}, 'keydown', input).defaultPrevented).toBe(false)
  })
  expect(editor.state.selection).toEqual([visible.id])
  unchanged(doc)
})

test('Sketch Option marquee uses final release bounds, full world AABB containment, and no history', async () => {
  const inside = node('rectangle', 100, 100, 30, 30), crossing = node('rectangle', 145, 100, 30, 30)
  const rotated = node('rectangle', 110, 160, 20, 20); rotated.transform = [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 120, 160]
  const doc = await render([inside, crossing, rotated])
  await marquee([80, 80], [160, 200], { altKey: true }, {})
  expect(ordered(editor.state.selection)).toEqual(ordered([inside.id, rotated.id])); unchanged(doc)
  await act(async () => editor.clearSelection())
  await marquee([80, 80], [160, 200], {}, { altKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([inside.id, crossing.id, rotated.id])); unchanged(doc)
  expect(scene(doc, doc.pages[0].id).find(e => e.id === rotated.id)!.bounds.width).toBeCloseTo(20 * Math.SQRT2, 12)
})

test.each(['MacIntel', 'Win32', 'Linux x86_64'])('Sketch Shift primary-modifier marquee toggles against its original selection on %s', async platform => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
  const a = node('rectangle', 100, 100, 30, 30), b = node('rectangle', 150, 100, 30, 30), outside = node('rectangle', 500, 100, 30, 30)
  const doc = await render([a, b, outside]); await act(async () => editor.select([a.id, outside.id]))
  const mod = platform === 'MacIntel' ? { metaKey: true } : { ctrlKey: true }
  await marquee([80, 80], [200, 150], { ...mod, shiftKey: true }, mod)
  expect(ordered(editor.state.selection)).toEqual(ordered([b.id, outside.id])); unchanged(doc)
  await marquee([80, 80], [200, 150], { ...mod, shiftKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id, outside.id])); unchanged(doc)
})

test('deep contained marquee excludes hidden, locked and fully masked-out paths while retaining visible mask area', async () => {
  const frame = node('frame', 100, 100, 250, 250), group = node('group', 10, 10, 150, 100), a = node('rectangle', 10, 10, 30, 30)
  const hidden = node('group', 50, 10, 80, 80), h = node('rectangle', 0, 0, 20, 20), locked = node('group', 90, 10, 80, 80), l = node('rectangle', 0, 0, 20, 20)
  const mask = node('rectangle', 10, 70, 20, 20), partial = node('rectangle', 20, 70, 20, 20), clipped = node('rectangle', 40, 70, 20, 20)
  hidden.visible = false; locked.locked = true; mask.mask = true
  frame.children = [group.id]; group.children = [a.id, hidden.id, locked.id, mask.id, partial.id, clipped.id]; hidden.children = [h.id]; locked.children = [l.id]
  const doc = await render([frame, group, a, hidden, h, locked, l, mask, partial, clipped], [frame.id])
  await marquee([80, 80], [270, 230], { metaKey: true, altKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id, mask.id, partial.id]))
  expect(editor.state.selection).not.toContain(clipped.id)
  expect(editor.state.selection).not.toContain(h.id)
  expect(editor.state.selection).not.toContain(l.id)
  unchanged(doc)
})

test('held X overrides an occupied frame, reaches nested children, and preserves the current drawing tool', async () => {
  const frame = node('frame', 100, 100, 300, 250), group = node('group', 20, 20, 200, 150), a = node('rectangle', 30, 30, 30, 30), b = node('rectangle', 90, 30, 30, 30)
  frame.children = [group.id]; group.children = [a.id, b.id]
  const doc = await render([frame, group, a, b], [frame.id]); await act(async () => editor.set({ tool: 'rectangle' }))
  await act(async () => { key('x'); key('x', { repeat: true }) })
  expect(host().style.cursor).toBe('crosshair')
  await marquee([110, 110], [270, 210])
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id, b.id])); expect(editor.state.tool).toBe('rectangle'); unchanged(doc)
  await act(async () => key('x', {}, 'keyup')); expect(host().style.cursor).not.toBe('crosshair')
})

test('tapping X selects page roots, includes directly overlapping frames and leaves history alone', async () => {
  const a = node('frame', 40, 40, 90, 80), b = node('frame', 100, 40, 90, 80)
  const touching = node('frame', 130, 120, 30, 30), distant = node('frame', 170, 60, 100, 80)
  const locked = node('frame', 50, 45, 20, 20), child = node('rectangle', 8, 8, 20, 20)
  const separate = node('rectangle', 350, 50, 40, 40)
  locked.locked = true
  a.children = [child.id]
  const doc = await render([a, b, touching, distant, locked, child, separate], [a.id, b.id, touching.id, distant.id, locked.id, separate.id])
  await act(async () => { key('x'); key('x', {}, 'keyup') })
  expect(editor.state.tool).toBe('marquee')
  await act(async () => pointer('pointerdown', 54, 54))
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id,b.id]))
  await act(async () => pointer('pointerup', 54, 54))
  await marquee([330, 35], [398, 100])
  expect(editor.state.selection).toEqual([separate.id])
  const title = mount.querySelector(`[data-frame-title="${a.id}"]`)!
  await act(async () => pointer('pointerdown', 44, 32, {}, title))
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id,b.id]))
  await act(async () => pointer('pointercancel', 44, 32))
  expect(editor.state.selection).toEqual([separate.id])
  await marquee([10, 10], [125, 110], {shiftKey:true})
  expect(ordered(editor.state.selection)).toEqual(ordered([separate.id,a.id,b.id]))
  await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('select')
  unchanged(doc)
})

test('held X intercepts actual resize handles and excludes the starting leaf without modifying geometry', async () => {
  const a = node('rectangle', 100, 100, 40, 40), b = node('rectangle', 170, 100, 30, 30)
  const doc = await render([a, b]); await act(async () => editor.select([a.id])); await act(async () => key('x'))
  const handle = mount.querySelector('[data-testid="resize-0"]')!; expect(handle).not.toBeNull()
  await act(async () => pointer('pointerdown', 100, 100, {}, handle))
  await act(async () => pointer('pointerup', 220, 160))
  expect(editor.state.selection).toEqual([b.id]); unchanged(doc)
})

test.each(['keyup', 'blur', 'visibility', 'editable-focus'])('held X clears on %s and the next ordinary drag still moves a layer', async release => {
  const a = node('rectangle', 100, 100, 50, 50), doc = await render([a])
  await act(async () => { key('x'); key('x', { repeat: true }) })
  await act(async () => {
    if (release === 'keyup') key('x', {}, 'keyup')
    if (release === 'blur') window.dispatchEvent(new Event('blur'))
    if (release === 'visibility') { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')) }
    if (release === 'editable-focus') { const field = document.createElement('input'); document.body.append(field); field.focus(); field.remove(); host().focus() }
  })
  expect(host().style.cursor).not.toBe('crosshair')
  await marquee([120, 120], [160, 150])
  expect(editor.state.doc.nodes[a.id].transform.slice(4)).toEqual([140, 130]); expect(editor.canUndo).toBe(true)
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(doc)
})

test('IME, text fields, contenteditable, modal dialogs, and command modifiers never arm X', async () => {
  const a = node('rectangle', 100, 100, 40, 40), doc = await render([a]); await act(async () => editor.set({ tool: 'rectangle' }))
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }]) {
    await act(async () => key('x', options)); expect(host().style.cursor).not.toBe('crosshair')
  }
  for (const tag of ['input', 'textarea', 'select', 'div']) {
    const field = document.createElement(tag); if (tag === 'div') field.contentEditable = 'true'
    if (tag === 'div') field.setAttribute('contenteditable', 'true')
    document.body.append(field); await act(async () => key('x', {}, 'keydown', field)); field.remove()
    expect(host().style.cursor).not.toBe('crosshair')
  }
  const modal = document.createElement('div'); modal.setAttribute('aria-modal', 'true'); document.body.append(modal)
  await act(async () => key('x')); modal.remove(); expect(host().style.cursor).not.toBe('crosshair')
  expect(editor.state.tool).toBe('rectangle'); unchanged(doc)
})

test('Sketch Escape walks parents, then deselects roots; Figma Escape and Shift+Enter retain their existing meanings', async () => {
  const frame = node('frame', 100, 100, 200, 200), group = node('group', 10, 10, 100, 100), a = node('rectangle', 10, 10, 30, 30)
  frame.children = [group.id]; group.children = [a.id]; const doc = await render([frame, group, a], [frame.id])
  await act(async () => editor.select([a.id]))
  for (const selected of [[group.id], [frame.id], []]) { await act(async () => key('Escape')); expect(editor.state.selection).toEqual(selected) }
  await act(async () => { editor.select([a.id]); applyInterfaceLayout('figma') })
  await act(async () => key('Escape')); expect(editor.state.selection).toEqual([])
  await act(async () => editor.select([a.id])); await act(async () => key('Enter', { shiftKey: true })); expect(editor.state.selection).toEqual([group.id])
  unchanged(doc)
})

test('Sketch Escape cancels an active move and drawing tool before parent navigation', async () => {
  const frame = node('frame', 100, 100, 250, 250), a = node('rectangle', 20, 20, 50, 50); frame.children = [a.id]
  const doc = await render([frame, a], [frame.id]); await act(async () => editor.select([a.id]))
  await act(async () => pointer('pointerdown', 140, 140)); await act(async () => pointer('pointermove', 180, 170))
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
  expect(editor.interactionActive).toBe(true) // Retained SVG move may deliberately keep the document unchanged until release.
  await act(async () => key('Escape')); expect(editor.state.doc).toBe(doc); expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
  await act(async () => pointer('pointerup', 180, 170)); unchanged(doc)
  await act(async () => editor.set({ tool: 'rectangle' })); await act(async () => key('Escape'))
  expect(editor.state.tool).toBe('select'); expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
  await act(async () => key('Escape')); expect(editor.state.selection).toEqual([frame.id])
})

test('Figma Option marquee intersects and Shift toggles the covered selection; switching layouts cancels the pending Sketch marquee', async () => {
  const a = node('rectangle', 100, 100, 30, 30), b = node('rectangle', 145, 100, 30, 30), doc = await render([a, b])
  await act(async () => { applyInterfaceLayout('figma'); editor.select([a.id]) })
  await marquee([80, 80], [160, 150], { altKey: true, shiftKey: true })
  expect(ordered(editor.state.selection)).toEqual([b.id]); unchanged(doc)
  await act(async () => { applyInterfaceLayout('sketch'); editor.clearSelection() })
  await act(async () => pointer('pointerdown', 80, 80))
  await act(async () => applyInterfaceLayout('figma'))
  await act(async () => pointer('pointerup', 160, 150, { altKey: true }))
  expect(editor.state.selection).toEqual([]); unchanged(doc)
})

test('Figma click stays on the frame, Shift during the marquee adds, and a short drag does not select', async () => {
  const frame = node('frame', 80, 80, 220, 160), child = node('rectangle', 20, 20, 40, 30)
  const other = node('rectangle', 400, 80, 30, 30)
  frame.children = [child.id]
  const doc = await render([frame, child, other], [frame.id, other.id])
  await act(async () => applyInterfaceLayout('figma'))
  await act(async () => pointer('pointerdown', 90, 90))
  await act(async () => pointer('pointerup', 90, 90))
  expect(editor.state.selection).toEqual([frame.id]); unchanged(doc)
  await act(async () => pointer('pointerdown', 110, 110))
  await act(async () => pointer('pointerup', 110, 110))
  expect(editor.state.selection).toEqual([child.id]); unchanged(doc)
  await act(async () => editor.select([frame.id]))
  await act(async () => host().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 110, clientY: 110 })))
  expect(editor.state.selection).toEqual([child.id]); unchanged(doc)
  await act(async () => key('Enter', { shiftKey: true }))
  expect(editor.state.selection).toEqual([frame.id]); unchanged(doc)
  await marquee([20, 20], [22, 22])
  expect(editor.state.selection).toEqual([]); unchanged(doc)
  await act(async () => editor.select([other.id]))
  await marquee([70, 70], [320, 260], { shiftKey: true }, {})
  expect(ordered(editor.state.selection)).toEqual(ordered([frame.id, other.id])); unchanged(doc)
  await act(async () => pointer('pointerdown', 110, 110, { metaKey: true }))
  await act(async () => pointer('pointerup', 110, 110, { metaKey: true }))
  expect(editor.state.selection).toEqual([child.id]); unchanged(doc)
})

test('held X clears on layout and document changes without becoming a persistent selection tool', async () => {
  const a = node('rectangle', 100, 100, 40, 40); await render([a]); await act(async () => editor.set({ tool: 'rectangle' }))
  await act(async () => key('x')); expect(host().style.cursor).toBe('crosshair')
  await act(async () => applyInterfaceLayout('figma')); expect(host().style.cursor).not.toBe('crosshair')
  await act(async () => { applyInterfaceLayout('sketch'); key('x') }); expect(host().style.cursor).toBe('crosshair')
  await act(async () => editor.load(blank('New document'))); expect(host().style.cursor).not.toBe('crosshair')
  expect(editor.state.doc.name).toBe('New document'); expect(editor.state.selection).toEqual([])
})

test('X cannot seize Mac Control-click native context selection or a second pointer', async () => {
  const a = node('rectangle', 100, 100, 40, 40), b = node('rectangle', 170, 100, 30, 30), doc = await render([a, b])
  await act(async () => { editor.select([a.id]); key('x') })
  let controlClick!: MouseEvent
  await act(async () => { controlClick = pointer('pointerdown', 110, 110, { ctrlKey: true }) })
  expect(controlClick.defaultPrevented).toBe(false); expect(editor.interactionActive).toBe(false)
  await act(async () => pointer('pointerup', 220, 160, { ctrlKey: true })); expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
  await act(async () => pointer('pointerdown', 110, 110))
  await act(async () => pointer('pointerup', 220, 160, {}, host(), 8)); expect(editor.state.selection).toEqual([a.id])
  await act(async () => pointer('pointerup', 220, 160)); expect(editor.state.selection).toEqual([b.id]); unchanged(doc)
})

test('held X from a drawing tool intercepts a previously mounted handle and release-only coordinates', async () => {
  const a = node('rectangle', 100, 100, 40, 40), b = node('rectangle', 170, 100, 30, 30), doc = await render([a, b])
  await act(async () => editor.select([a.id]))
  const handle = mount.querySelector('[data-testid="resize-0"]')!; expect(handle).not.toBeNull()
  // Same browser turn: X must read current editor state even when React has not
  // yet removed selection-tool handles after this tool change.
  await act(async () => {
    editor.set({ tool: 'rectangle' }); key('x'); pointer('pointerdown', 100, 100, {}, handle)
  })
  await act(async () => pointer('pointerup', 220, 160))
  expect(editor.state.selection).toEqual([b.id]); expect(editor.state.tool).toBe('rectangle'); unchanged(doc)
})

test('Sketch Option containment stays world-accurate under pan, zoom, and reverse-direction marquee', async () => {
  const a = node('rectangle', 100.125, 100.25, 30.5, 30.25), b = node('rectangle', 145, 100, 30, 30), doc = await render([a, b])
  await act(async () => editor.set({ view: { x: -35.5, y: 15.25, zoom: 2.5 } }))
  const screen = (x: number, y: number) => [x * 2.5 - 35.5, y * 2.5 + 15.25]
  await marquee(screen(160, 150), screen(80, 80), { altKey: true })
  expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
})

test('Sketch Shift toggles shallow candidates too, while removing Shift before release replaces selection', async () => {
  const a = node('rectangle', 100, 100, 30, 30), b = node('rectangle', 150, 100, 30, 30), outside = node('rectangle', 500, 100, 30, 30), doc = await render([a, b, outside])
  await act(async () => editor.select([a.id, outside.id]))
  await marquee([80, 80], [200, 150], { shiftKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([b.id, outside.id])); unchanged(doc)
  await marquee([80, 80], [200, 150], {}, { shiftKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id, b.id])); unchanged(doc)
})

test('selection-only Escape and marquees preserve an existing undo/redo chain', async () => {
  const frame = node('frame', 100, 100, 250, 250), a = node('rectangle', 20, 20, 30, 30); frame.children = [a.id]
  await render([frame, a], [frame.id]); await act(async () => editor.update([a.id], { width: 55 }, 'Existing change'))
  await act(async () => editor.undo()); const before = editor.state.doc
  await act(async () => editor.select([a.id])); await act(async () => key('Escape'))
  expect(editor.state.selection).toEqual([frame.id]); expect(editor.state.doc).toBe(before)
  await act(async () => editor.clearSelection()); await marquee([80, 80], [200, 200], { metaKey: true, altKey: true })
  expect(editor.state.selection).toEqual([a.id]); expect(editor.canUndo).toBe(false); expect(editor.canRedo).toBe(true)
  await act(async () => editor.redo()); expect(editor.state.doc.nodes[a.id].width).toBe(55)
})

test('cancelled forced marquees and document replacement cannot commit a stale selection', async () => {
  const a = node('rectangle', 100, 100, 40, 40), b = node('rectangle', 170, 100, 30, 30), doc = await render([a, b])
  await act(async () => { editor.select([a.id]); key('x') })
  await act(async () => pointer('pointerdown', 110, 110))
  await act(async () => pointer('pointercancel', 220, 160))
  await act(async () => pointer('pointerup', 220, 160)); expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
  await act(async () => pointer('pointerdown', 110, 110))
  await act(async () => editor.load(blank('Replacement')))
  const replacement = editor.state.doc
  await act(async () => pointer('pointerup', 220, 160)); expect(editor.state.selection).toEqual([]); unchanged(replacement)
})

test.each(['group', 'frame'] as const)('forced X cannot promote the ignored starting leaf into its %s; independent siblings stay eligible', async kind => {
  const container = node(kind, 100, 100, 200, 160), a = node('rectangle', 10, 10, 40, 40), b = node('rectangle', 220, 120, 25, 25)
  container.children = [a.id]; const doc = await render([container, a, b], [container.id, b.id])
  await act(async () => key('x'))
  await marquee([120, 120], [135, 135]); expect(editor.state.selection).toEqual([]); unchanged(doc)
  await marquee([120, 120], [260, 165]); expect(editor.state.selection).toEqual([b.id]); unchanged(doc)
})

test.each(['MacIntel', 'Win32', 'Linux x86_64'])('actual Sketch desktop primary+3 centers selection without zoom or history on %s', async platform => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, onCommand: () => () => {} } })
  const a = node('rectangle', 100.25, 200.5, 80.5, 40.25), doc = await render([a])
  await act(async () => { editor.select([a.id]); editor.setViewCoalesced({ x: 31.5, y: -27.25, zoom: 2.75 }) })
  const bounds = editor.selectionBounds()!, mod = platform === 'MacIntel' ? { metaKey: true } : { ctrlKey: true }
  let event!: KeyboardEvent
  await act(async () => { event = key('3', { code: 'Digit3', ...mod }) })
  expect(event.defaultPrevented).toBe(true)
  expect(editor.state.view).toEqual({ zoom: 2.75,
    x: 500 - (bounds.x + bounds.width / 2) * 2.75, y: 400 - (bounds.y + bounds.height / 2) * 2.75 })
  expect(editor.state.selection).toEqual([a.id]); unchanged(doc)
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
  expect(editor.state.view.zoom).toBe(2.75); unchanged(doc)
})

test('browser primary+3 and Figma desktop primary+3 remain unclaimed browser/system chords', async () => {
  const a = node('rectangle', 100, 200, 80, 40), doc = await render([a])
  await act(async () => { editor.select([a.id]); editor.set({ view: { x: 13, y: 29, zoom: 1.75 } }) })
  const view = editor.state.view; let event!: KeyboardEvent
  await act(async () => { event = key('3', { code: 'Digit3', metaKey: true }) })
  expect(event.defaultPrevented).toBe(false); expect(editor.state.view).toEqual(view)
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, onCommand: () => () => {} } })
  await act(async () => applyInterfaceLayout('figma'))
  await act(async () => { event = key('3', { code: 'Digit3', metaKey: true }) })
  expect(event.defaultPrevented).toBe(false); expect(editor.state.view).toEqual(view); unchanged(doc)
})

test('desktop center shortcut respects empty selection, repeated/IME/modifier/input guards and existing history', async () => {
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, onCommand: () => () => {} } })
  const a = node('rectangle', 100, 200, 80, 40), hidden = node('rectangle', 500, 200, 80, 40), locked = node('rectangle', 600, 200, 80, 40), foreign = node('rectangle', 800, 200, 80, 40)
  hidden.visible = false; locked.locked = true
  await render([a, hidden, locked, foreign], [a.id, hidden.id, locked.id], [foreign.id])
  const view = editor.state.view
  await act(async () => key('3', { code: 'Digit3', metaKey: true })); expect(editor.state.view).toEqual(view)
  for (const selected of [hidden.id, foreign.id, 'stale-selection-id']) {
    await act(async () => editor.select([selected]))
    await act(async () => key('3', { code: 'Digit3', metaKey: true })); expect(editor.state.view).toEqual(view)
  }
  await act(async () => editor.select([locked.id]))
  await act(async () => key('3', { code: 'Digit3', metaKey: true }))
  expect(editor.state.view).toEqual({ x: 500 - 640, y: 400 - 220, zoom: 1 })
  await act(async () => { editor.set({ view }); editor.select([a.id]) })
  for (const options of [{ repeat: true }, { isComposing: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: true }]) {
    await act(async () => key('3', { code: 'Digit3', metaKey: true, ...options })); expect(editor.state.view).toEqual(view)
  }
  await act(async () => { editor.set({ busy: true }); key('3', { code: 'Digit3', metaKey: true }) }); expect(editor.state.view).toEqual(view)
  await act(async () => { editor.set({ busy: false }); editor.begin('Center guard'); key('3', { code: 'Digit3', metaKey: true }) }); expect(editor.state.view).toEqual(view)
  await act(async () => editor.cancel())
  const input = document.createElement('input'); document.body.append(input); await act(async () => input.focus())
  await act(async () => key('3', { code: 'Digit3', metaKey: true }, 'keydown', input)); expect(editor.state.view).toEqual(view)
  await act(async () => { input.remove(); host().focus() })
  await act(async () => editor.update([a.id], { width: 120 }, 'Existing width change'))
  await act(async () => editor.undo()); const doc = editor.state.doc
  await act(async () => key('3', { code: 'Digit3', metaKey: true })); expect(editor.state.view.zoom).toBe(view.zoom)
  expect(editor.state.doc).toBe(doc); expect(editor.canRedo).toBe(true)
  await act(async () => editor.redo()); expect(editor.state.doc.nodes[a.id].width).toBe(120)
})

test('entered-frame click hits the front sibling and a drag moves only that sibling', async () => {
  applyInterfaceLayout('figma')
  const frame = node('frame', 0, 0, 400, 300), child = node('rectangle', 40, 40, 40, 30), backing = node('rectangle', 20, 20, 300, 200)
  frame.children = [child.id, backing.id]
  const before = await render([frame, child, backing], [frame.id])
  await act(async () => editor.select([child.id]))
  await act(async () => pointer('pointerdown', 50, 50))
  expect(editor.state.selection).toEqual([backing.id])
  await act(async () => pointer('pointerup', 50, 50))
  unchanged(before)
  await act(async () => pointer('pointerdown', 50, 50))
  await act(async () => pointer('pointermove', 55, 55))
  await act(async () => pointer('pointerup', 70, 80))
  expect(editor.state.selection).toEqual([backing.id])
  expect(editor.state.doc.nodes[child.id]).toEqual(before.nodes[child.id])
  expect(editor.state.doc.nodes[backing.id].transform).toEqual([1, 0, 0, 1, 40, 50])
  expect(editor.state.doc.nodes[frame.id]).toEqual(before.nodes[frame.id])
  expect(editor.interactionActive).toBe(false)
  const after = editor.state.doc
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo()); expect(editor.state.doc).toEqual(after)
  await act(async () => editor.select([child.id, backing.id]))
  await act(async () => pointer('pointerdown', 70, 80, { shiftKey: true }))
  await act(async () => pointer('pointerup', 70, 80, { shiftKey: true }))
  expect(editor.state.selection).toEqual([child.id])
})

test('Option-drag duplicates inside the frame, leaves the original, and undoes once', async () => {
  applyInterfaceLayout('figma')
  const frame = node('frame', 0, 0, 400, 300), child = node('rectangle', 40, 50, 80, 60)
  frame.children = [child.id]
  const before = await render([frame, child], [frame.id])
  await act(async () => { applyInterfaceLayout('figma'); editor.select([child.id]) })
  await act(async () => pointer('pointerdown', 80, 80, { altKey: true }))
  await act(async () => pointer('pointermove', 150, 110, { altKey: true }))
  await act(async () => pointer('pointerup', 160, 120, { altKey: true }))
  expect(editor.state.doc.nodes[child.id].transform).toEqual(before.nodes[child.id].transform)
  expect(editor.state.doc.nodes[frame.id].children[0]).toBe(child.id)
  expect(editor.state.doc.nodes[frame.id].children).toHaveLength(2)
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(child.id)
  expect(editor.state.doc.nodes[frame.id].children).toContain(copy)
  expect(editor.state.doc.nodes[copy].transform[4] - before.nodes[child.id].transform[4]).toBeCloseTo(80, 0)
  expect(editor.state.doc.nodes[copy].transform[5] - before.nodes[child.id].transform[5]).toBeCloseTo(40, 0)
  expect(Math.hypot(editor.state.doc.nodes[copy].transform[4] - before.nodes[child.id].transform[4] - 10, editor.state.doc.nodes[copy].transform[5] - before.nodes[child.id].transform[5] - 10)).toBeGreaterThan(20)
  const after = editor.state.doc
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo()); expect(editor.state.doc).toEqual(after)
})

test('#4454 Option-drag of a Fill flow child to free canvas normalizes the copy sizing', async () => {
  applyInterfaceLayout('figma')
  const frame = node('frame', 0, 0, 200, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  const child = node('rectangle', 0, 0, 80, 40)
  child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
  frame.children = [child.id]
  const before = await render([frame, child], [frame.id])
  await act(async () => { applyInterfaceLayout('figma'); editor.select([child.id]) })
  const entry = scene(editor.state.doc, editor.state.page).find(item => item.id === child.id)!
  const x = entry.bounds.x + entry.bounds.width / 2, y = entry.bounds.y + entry.bounds.height / 2
  await act(async () => pointer('pointerdown', x, y, { altKey: true }))
  await act(async () => pointer('pointermove', 620, 420, { altKey: true }))
  await act(async () => pointer('pointerup', 640, 440, { altKey: true }))
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(child.id)
  expect(editor.parentMap().get(copy)).toBe(editor.state.page)
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([child.id])
  expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#4454 Option-drag of an oversize flow child stays in the clipped frame', async () => {
  applyInterfaceLayout('figma')
  const frame = node('frame', 0, 0, 200, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  const target = node('frame', 320, 40, 50, 50)
  target.clip = true
  const child = node('rectangle', 0, 0, 80, 40)
  child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
  frame.children = [child.id]
  await render([frame, target, child], [frame.id, target.id])
  await act(async () => { applyInterfaceLayout('figma'); editor.select([child.id]) })
  const entry = scene(editor.state.doc, editor.state.page).find(item => item.id === child.id)!
  const x = entry.bounds.x + entry.bounds.width / 2, y = entry.bounds.y + entry.bounds.height / 2
  await act(async () => pointer('pointerdown', x, y, { altKey: true }))
  await act(async () => pointer('pointermove', 345, 65, { altKey: true }))
  await act(async () => pointer('pointerup', 345, 65, { altKey: true }))
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(child.id)
  expect(editor.parentMap().get(copy)).toBe(target.id)
  expect(editor.state.doc.pages[0].children).not.toContain(copy)
})

test('releasing Option before mouseup moves the original and drops the copy', async () => {
  applyInterfaceLayout('figma')
  const n = node('rectangle', 40, 50, 80, 60), before = await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => pointer('pointerdown', 80, 80, { altKey: true }))
  await act(async () => pointer('pointermove', 140, 80, { altKey: true }))
  await act(async () => pointer('pointermove', 160, 90))
  await act(async () => pointer('pointerup', 160, 90))
  expect(Object.keys(editor.state.doc.nodes)).toEqual([n.id])
  expect(editor.state.doc.nodes[n.id].transform[4]).toBeGreaterThan(before.nodes[n.id].transform[4])
  await act(async () => editor.undo()); expect(editor.state.doc).toEqual(before)
})

test('hover and click select a group until it is entered; Cmd stays on the child', async () => {
  applyInterfaceLayout('figma')
  const outer = node('frame', 80, 80, 240, 180), group = node('group', 20, 20, 140, 100), rect = node('rectangle', 10, 10, 30, 30)
  const other = node('rectangle', 400, 80, 30, 30)
  group.children = [rect.id]; outer.children = [group.id]
  await render([outer, group, rect, other], [outer.id, other.id])
  await act(async () => applyInterfaceLayout('figma'))
  const outline = () => mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')
  const flush = async () => { await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } }) }
  await act(async () => pointer('pointermove', 90, 90)); await flush()
  expect(outline()).toBe(outer.id)
  await act(async () => pointer('pointermove', 120, 120)); await flush()
  expect(outline()).toBe(group.id)
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => pointer('pointerup', 120, 120))
  expect(editor.state.selection).toEqual([group.id])
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => pointer('pointerup', 120, 120))
  expect(editor.state.selection).toEqual([group.id])
  await act(async () => editor.select([other.id]))
  await act(async () => pointer('pointerdown', 120, 120, { shiftKey: true }))
  await act(async () => pointer('pointerup', 120, 120, { shiftKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([other.id, group.id]))
  await act(async () => pointer('pointermove', 120, 120, { metaKey: true })); await flush()
  expect(outline()).toBe(rect.id)
  await act(async () => pointer('pointerdown', 120, 120, { metaKey: true }))
  await act(async () => pointer('pointerup', 120, 120, { metaKey: true }))
  expect(editor.state.selection).toEqual([rect.id])
  await act(async () => pointer('pointermove', 120, 120)); await flush()
  expect(editor.state.hover).toBe(rect.id)
  await act(async () => pointer('pointerdown', 120, 120, { metaKey: true }))
  await act(async () => pointer('pointerup', 120, 120, { metaKey: true }))
  expect(editor.state.selection).toEqual([rect.id])
  await act(async () => pointer('pointerdown', 90, 90, { metaKey: true }))
  await act(async () => pointer('pointerup', 90, 90, { metaKey: true }))
  expect(editor.state.selection).toEqual([outer.id])
})

test('Figma Shift-click replaces a selected parent with its child', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const board = node('frame', 0, 0, 400, 300), child = node('rectangle', 40, 40, 80, 60)
  board.children = [child.id]
  const doc = await render([board, child], [board.id])
  await act(async () => editor.select([board.id]))
  await act(async () => pointer('pointerdown', 80, 70, { shiftKey: true }))
  await act(async () => pointer('pointerup', 80, 70, { shiftKey: true }))
  expect(editor.state.selection).toEqual([child.id])
  unchanged(doc)
})

test('Space during a shape drag moves the draft and skips parenting into the frame', async () => {
  applyInterfaceLayout('figma')
  const frame = node('frame', 40, 40, 400, 300)
  const before = await render([frame], [frame.id])
  await act(async () => editor.set({ tool: 'rectangle', snapPixels: false }))
  await act(async () => pointer('pointerdown', 80, 80))
  await act(async () => pointer('pointermove', 160, 140))
  await act(async () => key(' ', { code: 'Space' }))
  await act(async () => pointer('pointermove', 200, 180))
  await act(async () => pointer('pointerup', 200, 180))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  const created = editor.state.selection[0]
  const shape = editor.state.doc.nodes[created]
  expect(shape.kind).toBe('rectangle')
  expect(editor.state.doc.pages[0].children).toContain(created)
  expect(editor.state.doc.nodes[frame.id].children).toEqual([])
  expect(shape.transform[4]).toBeCloseTo(120, 4)
  expect(shape.transform[5]).toBeCloseTo(120, 4)
  expect(shape.width).toBeCloseTo(80, 4)
  expect(shape.height).toBeCloseTo(60, 4)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => { editor.set({ tool: 'rectangle', snapPixels: false }); pointer('pointerdown', 80, 80) })
  await act(async () => pointer('pointermove', 200, 180))
  await act(async () => pointer('pointerup', 200, 180))
  const nested = editor.state.selection[0]
  expect(editor.state.doc.nodes[frame.id].children).toEqual([nested])
  expect(editor.state.doc.nodes[nested].width).toBeCloseTo(120, 4)
  expect(editor.state.doc.nodes[nested].height).toBeCloseTo(100, 4)
})

test('dragging the blank fill of an unselected board marquees its children without moving the board', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const board = node('frame', 0, 0, 440, 320), first = node('rectangle', 30, 30, 80, 60), second = node('rectangle', 150, 30, 80, 60)
  board.fills = [paint('#ffffff')]
  board.children = [first.id, second.id]
  const before = await render([board, first, second], [board.id])
  await marquee([10, 10], [240, 100])
  expect(ordered(editor.state.selection)).toEqual(ordered([first.id, second.id]))
  expect(editor.state.doc.nodes[board.id].transform).toEqual(before.nodes[board.id].transform)
  // A child selection keeps the same background marquee and still does not
  // promote or move the board.
  await act(async () => editor.select([first.id]))
  await marquee([120, 10], [240, 100])
  expect(editor.state.selection).toEqual([second.id])
  expect(editor.state.doc.nodes[board.id].transform).toEqual(before.nodes[board.id].transform)
  unchanged(before)
})

test('a transparent unselected board also marquees its children', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const board = node('frame', 520, 280, 260, 160), child = node('rectangle', 40, 40, 80, 60)
  board.fills = []
  board.children = [child.id]
  const before = await render([board, child], [board.id])
  await marquee([530, 290], [680, 410])
  expect(editor.state.selection).toEqual([child.id])
  expect(editor.state.doc.nodes[board.id].transform).toEqual(before.nodes[board.id].transform)
  unchanged(before)
})

test('Space during a marquee translates the rubber band origin', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const doc = await render([])
  const flush = () => act(async () => { for (const [id, run] of [...frames]) { frames.delete(id); run(performance.now()) } })
  await act(async () => pointer('pointerdown', 100, 480))
  await act(async () => pointer('pointermove', 150, 530)); await flush()
  const box = () => document.querySelector('[data-testid="canvas-marquee"]')
  expect(Number(box()?.getAttribute('x'))).toBe(100)
  await act(async () => key(' ', { code: 'Space' }))
  await act(async () => pointer('pointermove', 350, 530)); await flush()
  expect(Number(box()?.getAttribute('x'))).toBe(300)
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  await act(async () => pointer('pointerup', 350, 530))
  unchanged(doc)
})

test('Sketch Command-drag inside a filled frame deeply marquees children instead of moving it', async () => {
  await act(async () => applyInterfaceLayout('sketch'))
  const board = node('frame', 0, 0, 420, 260), first = node('rectangle', 25, 25, 80, 60), second = node('rectangle', 135, 25, 80, 60)
  board.fills = [paint('#ffffff')]
  board.children = [first.id, second.id]
  const before = await render([board, first, second], [board.id])
  await act(async () => pointer('pointerdown', 10, 10, { metaKey: true }))
  await act(async () => pointer('pointermove', 230, 100, { metaKey: true }))
  await act(async () => pointer('pointerup', 230, 100, { metaKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([first.id, second.id]))
  expect(editor.state.doc.nodes[board.id].transform).toEqual(before.nodes[board.id].transform)
  unchanged(before)
})

test('physical X arms the Sketch marquee even after Option or Shift', async () => {
  await act(async () => applyInterfaceLayout('sketch'))
  const board = node('frame', 0, 0, 420, 260), first = node('rectangle', 25, 25, 80, 60)
  board.fills = [paint('#ffffff')]
  board.children = [first.id]
  const before = await render([board, first], [board.id])
  for (const modifiers of [{ altKey: true }, { shiftKey: true }]) {
    await act(async () => key('≈', { code: 'KeyX', ...modifiers }))
    await marquee([10, 10], [120, 100], modifiers, modifiers)
    await act(async () => key('x', { code: 'KeyX', ...modifiers }, 'keyup'))
    expect(ordered(editor.state.selection)).toEqual([first.id])
    expect(editor.state.doc.nodes[board.id].transform).toEqual(before.nodes[board.id].transform)
    await act(async () => editor.clearSelection())
  }
  unchanged(before)
})

test('Space pans the camera and does not move the selected layer', async () => {
  applyInterfaceLayout('figma')
  const n = node('rectangle', 100, 100, 40, 40), before = await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => key(' ', { code: 'Space' }))
  expect(host().className).toContain('canvas-space-held')
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => pointer('pointermove', 180, 150))
  await act(async () => pointer('pointerup', 180, 150))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  expect(editor.state.doc.nodes[n.id]).toEqual(before.nodes[n.id])
  expect(editor.state.view.x).toBe(60)
  expect(editor.state.view.y).toBe(30)
  expect(editor.canUndo).toBe(false)
})

test('holding Alt shows the duplicate cursor without changing the document', async () => {
  applyInterfaceLayout('figma')
  const n = node('rectangle', 40, 40, 40, 40), before = await render([n])
  await act(async () => key('Alt', { altKey: true, code: 'AltLeft' }))
  expect(host().className).toContain('canvas-alt-duplicate')
  expect(editor.state.doc).toBe(before)
})

test('Figma frame clicks remember top-level creation size for the file session, including after changing pages', async () => {
  applyInterfaceLayout('figma')
  const existing = node('frame', 510, 80, 125, 100), onOtherPage = node('rectangle', 600, 600, 20, 20)
  const doc = await render([existing, onOtherPage], [existing.id], [onOtherPage.id])
  const click = async (x: number, y: number) => {
    await act(async () => pointer('pointerdown', x, y))
    await act(async () => pointer('pointerup', x, y))
    return editor.authoredDocument.nodes[editor.state.selection[0]]
  }
  const size = (layer: DesignNode) => [layer.width, layer.height]
  await act(async () => editor.set({ tool: 'frame' }))
  expect(size(await click(20, 20))).toEqual([100, 100])
  await act(async () => editor.set({ tool: 'frame' }))
  await act(async () => pointer('pointerdown', 180, 290))
  await act(async () => pointer('pointermove', 365, 416))
  await act(async () => pointer('pointerup', 365, 416))
  expect(size(editor.authoredDocument.nodes[editor.state.selection[0]])).toEqual([185, 126])

  await act(async () => editor.set({ tool: 'frame' }))
  const nested = await click(630, 175)
  expect(size(nested)).toEqual([100, 100])
  expect(editor.authoredDocument.nodes[existing.id].children).toContain(nested.id)
  const previous = editor.authoredDocument
  await act(async () => editor.set({ tool: 'frame' }))
  const remembered = await click(400, 220)
  expect(size(remembered)).toEqual([185, 126])
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(previous)

  await act(async () => {
    editor.switchPage(doc.pages[1].id)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'frame' })
  })
  expect(size(await click(40, 40))).toEqual([185, 126])
  await act(async () => editor.set({ tool: 'rectangle' }))
  expect(size(await click(280, 250))).toEqual([100, 100])

  await act(async () => { editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'frame' }) })
  expect(size(await click(60, 40))).toEqual([100, 100])
})

test('Figma Frame tool hover exposes both adjacent controls outside the drawing gesture', async () => {
  applyInterfaceLayout('figma')
  const source = node('frame', 100, 100, 180, 120), child = node('rectangle', 25, 25, 50, 45)
  source.children = [child.id]
  const before = await render([source, child], [source.id])
  await act(async () => editor.set({ tool: 'frame' }))
  await act(async () => pointer('pointermove', 140, 150))
  await act(async () => {
    const pending = [...frames]
    for (const [id, run] of pending) { frames.delete(id); run(performance.now()) }
  })
  const left = host().querySelector<HTMLButtonElement>('[data-frame-adjacent="left"]')!
  const right = host().querySelector<HTMLButtonElement>('[data-frame-adjacent="right"]')!
  const placedX = (button: HTMLButtonElement) => Number(/translate3d\(([-0-9.e]+)px/.exec(button.style.transform)?.[1])
  expect(left.style.left).toBe('0px')
  expect(left.style.top).toBe('0px')
  expect(placedX(left)).toBe(100)
  expect(placedX(right)).toBe(280)
  await act(async () => right.click())
  const after = editor.authoredDocument, copy = after.nodes[editor.state.selection[0]]
  expect(copy.transform[4]).toBe(320)
  expect(copy.children).toHaveLength(1)
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('sketch'))
  expect(host().querySelector('[data-frame-adjacent]')).toBeNull()
})

test('Sketch Graphic tool wraps enclosed existing layers on drag', async () => {
  const existing = node('rectangle', 120, 120, 50, 40), outside = node('rectangle', 300, 300, 20, 20)
  await render([existing, outside])
  await act(async () => editor.set({ tool: 'graphic' }))
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointermove', 190, 180))
  await act(async () => pointer('pointerup', 200, 190))
  const id = editor.state.selection[0]
  const graphic = editor.state.doc.nodes[id]
  expect(graphic).toMatchObject({ kind: 'frame', graphic: true, clip: true, children: [existing.id] })
  expect(editor.state.doc.pages[0].children).toEqual([outside.id, id])
  expect(editor.state.doc.nodes[outside.id].children).toEqual([])
  const child = editor.state.doc.nodes[existing.id]
  expect(child.transform).toEqual([1, 0, 0, 1, 20, 20])
})

test('Sketch Graphic selection draws hollow circular handles while Frames keep solid handles', async () => {
  const frame = node('frame', 100, 100, 120, 80), graphic = node('frame', 300, 100, 120, 80)
  graphic.graphic = true
  await render([frame, graphic])
  await act(async () => editor.select([graphic.id]))
  expect(mount.querySelector('[data-testid="resize-0"]')?.getAttribute('fill')).toBe(SKETCH_SELECTION)
  expect(mount.querySelector('[data-selection-resize-inset="0"]')?.getAttribute('fill')).toBe('#ffffff')
  expect(mount.querySelector('[data-selection-handle="graphic"]')).not.toBeNull()
  expect(mount.querySelector('[data-selection-graphic="true"]')).not.toBeNull()
  await act(async () => editor.select([frame.id]))
  expect(mount.querySelector('[data-testid="resize-0"]')?.getAttribute('fill')).toBe('#ffffff')
  expect(mount.querySelector('[data-selection-resize-inset="0"]')?.getAttribute('fill')).toBe(SKETCH_SELECTION)
  expect(mount.querySelector('[data-selection-handle="graphic"]')).toBeNull()
  expect(mount.querySelector('[data-selection-graphic]')).toBeNull()
})

test('Figma keyboard box selection picks layers, enters children, follows the viewport and restores the original selection', async () => {
  applyInterfaceLayout('figma')
  const original = node('ellipse', 100, 90, 50, 30)
  const parent = node('frame', 540, 420, 140, 120), first = node('rectangle', 20, 35, 20, 20), second = node('rectangle', 65, 35, 20, 20)
  const a = node('rectangle', 515, 365, 20, 20), b = node('rectangle', 555, 350, 20, 20)
  parent.children = [first.id, second.id]
  const doc = await render([original, parent, first, second, a, b], [original.id, parent.id, a.id, b.id])
  await act(async () => { editor.select([original.id]); editor.set({ tool: 'ellipse' }) })
  const press = (value: string, options: KeyboardEventInit = {}) => act(async () => { key(value, options) })
  const open = () => press(' ', { code: 'Space', altKey: true })
  const cursor = () => document.querySelector('[data-testid="keyboard-selection-cursor"]')
  const box = () => document.querySelector('[data-testid="keyboard-selection-box"]')
  await open()
  const cursorCenter = () => Number(cursor()?.getAttribute('x')) + Number(cursor()?.getAttribute('width')) / 2
  expect(cursorCenter()).toBe(500)
  expect(host().classList.contains('canvas-space-held')).toBe(false)
  await press('ArrowRight', { shiftKey: true })
  for (let i = 0; i < 3; i++) await press('ArrowDown')
  await press('Enter')
  expect(editor.state.selection).toEqual([parent.id])
  await press('Tab'); expect(editor.state.selection).toEqual([first.id])
  await press('Tab'); expect(editor.state.selection).toEqual([second.id])
  await press('Tab', { shiftKey: true }); expect(editor.state.selection).toEqual([first.id])
  await press('Escape')
  expect(cursor()).toBeNull()
  expect(editor.state.selection).toEqual([original.id])
  expect(editor.state.tool).toBe('ellipse')

  await open()
  const initial = editor.state.view
  await press('ArrowRight', { metaKey: true, shiftKey: true })
  await press('ArrowRight', { metaKey: true, shiftKey: true })
  await press('ArrowUp', { metaKey: true, shiftKey: true })
  expect(box()?.getAttribute('width')).toBe('100')
  expect(box()?.getAttribute('height')).toBe('50')
  // Keyboard box selection is pink, dashed and hollow-square, distinct from
  // the pointer marquee's blue wash and filled cursor (#2412).
  expect(box()?.getAttribute('fill')).toBe(KEYBOARD_MARQUEE_FILL)
  expect(box()?.getAttribute('fill')).not.toBe(MARQUEE_FILL)
  expect(box()?.getAttribute('stroke')).toBe(KEYBOARD_SELECTION_PINK)
  expect(box()?.getAttribute('stroke-dasharray')).toBeTruthy()
  const cursorElement = document.querySelector('[data-testid="keyboard-selection-cursor"]')
  expect(cursorElement?.tagName.toLowerCase()).toBe('rect')
  expect(cursorElement?.getAttribute('fill')).toBe('none')
  expect(cursorElement?.getAttribute('stroke')).toBe(KEYBOARD_SELECTION_PINK)
  expect(ordered(editor.state.selection)).toEqual(ordered([a.id, b.id]))
  for (let i = 0; i < 9; i++) await press('ArrowRight', { metaKey: true, shiftKey: true })
  expect(editor.state.view.x).toBeLessThan(initial.x)
  await press('Escape')
  expect(box()).toBeNull()
  expect(editor.state.selection).toEqual([original.id])
  expect(editor.state.tool).toBe('ellipse')
  unchanged(doc)
  await press(' ', { code: 'Space' })
  expect(host().classList.contains('canvas-space-held')).toBe(true)
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  await act(async () => applyInterfaceLayout('sketch'))
  await open()
  expect(cursor()).toBeNull()
  unchanged(doc)
})

function matchingFrames() {
  const left = node('frame', 80, 40, 220, 160), right = node('frame', 420, 40, 220, 160)
  const leftRow = node('group', 12, 14, 180, 90), rightRow = node('group', 12, 14, 180, 90)
  const leftIcon = node('rectangle', 10, 8, 80, 16), rightIcon = node('rectangle', 10, 8, 80, 16)
  const other = node('rectangle', 10, 36, 50, 20)
  left.name = 'Screen A'; right.name = 'Screen B'
  leftRow.name = 'Row'; rightRow.name = 'Row'
  leftIcon.name = 'Icon'; rightIcon.name = 'Icon'; other.name = 'Other'
  leftRow.children = [leftIcon.id]; rightRow.children = [rightIcon.id, other.id]
  left.children = [leftRow.id]; right.children = [rightRow.id]
  return { nodes: [left, right, leftRow, rightRow, leftIcon, rightIcon, other], left, right, leftRow, rightRow, leftIcon, rightIcon, other }
}

test('a direct frame child joins a Figma Shift-click and a second Shift-click removes it', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const left = node('frame', 80, 300, 200, 120), right = node('frame', 420, 300, 200, 120)
  const leftIcon = node('rectangle', 20, 30, 80, 16), rightIcon = node('rectangle', 20, 30, 80, 16)
  left.name = 'Screen A'; right.name = 'Screen B'; leftIcon.name = 'Icon'; rightIcon.name = 'Icon'
  left.children = [leftIcon.id]; right.children = [rightIcon.id]
  const doc = await render([left, right, leftIcon, rightIcon], [left.id, right.id])
  await act(async () => pointer('pointerdown', 90, 310))
  await act(async () => pointer('pointerup', 90, 310))
  expect(editor.state.selection).toEqual([left.id])
  await act(async () => pointer('pointerdown', 140, 338))
  await act(async () => pointer('pointerup', 140, 338))
  expect(editor.state.selection).toEqual([leftIcon.id])
  await act(async () => editor.select([leftIcon.id]))
  await act(async () => pointer('pointerdown', 480, 338, { shiftKey: true }))
  await act(async () => pointer('pointerup', 480, 338, { shiftKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([leftIcon.id, rightIcon.id]))
  await act(async () => pointer('pointerdown', 480, 338, { shiftKey: true }))
  await act(async () => pointer('pointerup', 480, 338, { shiftKey: true }))
  expect(editor.state.selection).toEqual([leftIcon.id])
  unchanged(doc)
})

test('Shift-click adds a matching layer inside another frame group, and Shift-click removes it', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const { nodes, left, right, leftRow, leftIcon, rightIcon } = matchingFrames()
  const doc = await render(nodes, [left.id, right.id])
  await act(async () => pointer('pointerdown', 142, 70))
  await act(async () => pointer('pointerup', 142, 70))
  expect(editor.state.selection).toEqual([leftRow.id])
  await act(async () => editor.select([leftIcon.id]))
  await act(async () => pointer('pointerdown', 482, 70, { shiftKey: true }))
  await act(async () => pointer('pointerup', 482, 70, { shiftKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([leftIcon.id, rightIcon.id]))
  await act(async () => pointer('pointerdown', 482, 70, { shiftKey: true }))
  await act(async () => pointer('pointerup', 482, 70, { shiftKey: true }))
  expect(editor.state.selection).toEqual([leftIcon.id])
  await act(async () => pointer('pointerdown', 482, 70, { metaKey: true }))
  await act(async () => pointer('pointerup', 482, 70, { metaKey: true }))
  expect(editor.state.selection).toEqual([rightIcon.id])
  unchanged(doc)
})

test('Shift-click keeps the shallow group when the parent group name differs', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const named = matchingFrames()
  named.rightRow.name = 'Nav'
  const doc = await render(named.nodes, [named.left.id, named.right.id])
  await act(async () => editor.select([named.leftIcon.id]))
  await act(async () => pointer('pointerdown', 482, 70, { shiftKey: true }))
  await act(async () => pointer('pointerup', 482, 70, { shiftKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([named.leftIcon.id, named.rightRow.id]))
  unchanged(doc)
})

test('Shift-click keeps the shallow group when the nested layer name differs', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const different = matchingFrames()
  const doc = await render(different.nodes, [different.left.id, different.right.id])
  await act(async () => editor.select([different.leftIcon.id]))
  await act(async () => pointer('pointerdown', 467, 100, { shiftKey: true }))
  await act(async () => pointer('pointerup', 467, 100, { shiftKey: true }))
  expect(ordered(editor.state.selection)).toEqual(ordered([different.leftIcon.id, different.rightRow.id]))
  expect(editor.state.selection).not.toContain(different.other.id)
  unchanged(doc)
})

test('Figma Shift-drag adds and removes only matching layers across top-level frames', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const { nodes, left, right, leftIcon, rightIcon, other } = matchingFrames()
  const doc = await render(nodes, [left.id, right.id])
  await act(async () => editor.select([leftIcon.id]))
  await marquee([400, 20], [680, 220], { shiftKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([leftIcon.id, rightIcon.id]))
  expect(editor.state.selection).not.toContain(other.id)
  expect(editor.state.selection).not.toContain(left.id)
  expect(editor.state.selection).not.toContain(right.id)
  await marquee([400, 50], [540, 85], { shiftKey: true })
  expect(editor.state.selection).toEqual([leftIcon.id])
  await act(async () => editor.select([]))
  await marquee([20, 20], [700, 240])
  expect(ordered(editor.state.selection)).toEqual(ordered([left.id, right.id]))
  await marquee([400, 20], [680, 220], { metaKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([rightIcon.id, other.id]))
  await act(async () => editor.select([leftIcon.id]))
  await marquee([400, 20], [680, 220], { shiftKey: true, metaKey: true })
  expect(ordered(editor.state.selection)).toEqual(ordered([leftIcon.id, rightIcon.id, other.id]))
  unchanged(doc)
})

test('Sketch Shift marquee does not adopt a nested match from another frame', async () => {
  const { nodes, left, right, leftIcon, rightIcon } = matchingFrames()
  const doc = await render(nodes, [left.id, right.id])
  await act(async () => editor.select([leftIcon.id]))
  await marquee([400, 20], [680, 220], { shiftKey: true })
  expect(editor.state.selection).not.toContain(rightIcon.id)
  unchanged(doc)
})

test('Sketch Ghent draws sections around complete siblings, remembers size, and shows an outline only for unstyled sections', async () => {
  const frame = node('frame', 190, 180, 220, 130)
  const outside = node('rectangle', 490, 300, 40, 40)
  const original = await render([frame, outside])
  await act(async () => { key('s') })
  expect(editor.state.tool).toBe('section')
  await marquee([100, 100], [500, 400])
  const id = editor.state.selection[0]
  expect(editor.state.doc.nodes[id]).toMatchObject({ kind: 'section', fills: [], children: [frame.id], width: 400, height: 300 })
  expect(editor.state.doc.nodes[frame.id].transform.slice(4)).toEqual([90, 80])
  expect(host().querySelector(`[data-section-outline="${id}"]`)?.getAttribute('vector-effect')).toBe('non-scaling-stroke')
  expect(host().querySelector(`[data-frame-title="${id}"]`)?.getAttribute('font-weight')).toBe('bold')
  await act(async () => editor.select([]))
  expect(host().querySelector(`[data-frame-title="${frame.id}"]`)).not.toBeNull()
  await act(async () => { key('s') })
  await act(async () => pointer('pointerdown', 560, 120))
  await act(async () => pointer('pointerup', 560, 120))
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({ width: 400, height: 300 })
  await act(async () => editor.undo())
  await act(async () => editor.update([id], { fills: frame.fills }))
  expect(host().querySelector(`[data-section-outline="${id}"]`)).toBeNull()
  await act(async () => editor.undo())
  await act(async () => applyInterfaceLayout('figma'))
  expect(host().querySelector(`[data-section-outline="${id}"]`)).toBeNull()
  expect(host().querySelector(`[data-section-chip="${id}"]`)).not.toBeNull()
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(original)
})

test('Figma section capsule selects, drags, and double-click renames the section', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const section = node('section', 120, 120, 240, 180)
  section.name = 'Capsule Section'
  const doc = await render([section], [section.id])
  const chip = () => host().querySelector<SVGElement>(`[data-section-chip="${section.id}"]`)
  expect(chip()).not.toBeNull()
  await act(async () => pointer('pointerdown', 130, 110, {}, chip()!))
  expect(editor.state.selection).toEqual([section.id])
  await act(async () => pointer('pointermove', 160, 140))
  await act(async () => pointer('pointerup', 160, 140))
  expect(editor.state.doc.nodes[section.id].transform.slice(4)).toEqual([150, 150])
  const movedChip = host().querySelector<SVGElement>(`[data-section-chip="${section.id}"]`)!
  await act(async () => movedChip.dispatchEvent(new MouseEvent('dblclick', {
    bubbles: true, cancelable: true, button: 0, clientX: 160, clientY: 140,
  })))
  const rename = mount.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
  expect(rename).not.toBeNull()
  expect(rename?.value).toBe('Capsule Section')
  expect(doc.nodes[section.id].transform.slice(4)).toEqual([120, 120])
})

test('Sketch section empty area, Command-click and marquee follow viewport coverage', async () => {
  const section = node('section', 80, 70, 500, 400), child = node('rectangle', 120, 100, 90, 80)
  section.fills = []
  section.children = [child.id]
  const before = await render([section, child], [section.id])
  const click = async (x: number, y: number, metaKey = false) => {
    await act(async () => pointer('pointerdown', x, y, { metaKey }))
    await act(async () => pointer('pointerup', x, y, { metaKey }))
  }
  await click(130, 120, true)
  expect(editor.state.selection).toEqual([section.id])
  await click(130, 120)
  expect(editor.state.selection).toEqual([])
  await marquee([130, 120], [360, 280])
  expect(editor.state.selection).toEqual([child.id])
  await click(130, 120)
  expect(editor.state.selection).toEqual([])
  await act(async () => { editor.select([section.id]); editor.set({ view: { x: -300, y: -300, zoom: 3 } }) })
  await click(120, 120, true)
  expect(editor.state.selection).toEqual([])
  await act(async () => editor.select([section.id]))
  await marquee([100, 120], [640, 520])
  expect(editor.state.selection).toEqual([child.id])
  unchanged(before)
})

test('Sketch frame and graphic click sizes follow independent top-level selections', async () => {
  const frame = node('frame', 0, 0, 200, 230), graphic = node('frame', 280, 0, 180, 90)
  graphic.graphic = true
  await render([frame, graphic])
  await act(async () => editor.select([frame.id]))
  await act(async () => editor.select([graphic.id]))
  await act(async () => editor.select([]))
  for (const [tool, expected] of [['f', frame], ['g', graphic]] as const) {
    await act(async () => key(tool))
    await act(async () => pointer('pointerdown', 510, 180))
    await act(async () => pointer('pointerup', 510, 180))
    expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({ width: expected.width, height: expected.height })
    await act(async () => editor.undo())
  }
})

test('Sketch Add Variant on the canvas and editing a property pill are reversible and hidden in Figma', async () => {
  const frame = node('frame', 200, 200, 90, 60)
  frame.name = 'Button'
  frame.component = { properties: {}, variants: {} }
  const before = await render([frame])
  await act(async () => editor.select([frame.id]))
  const add = () => host().querySelector<HTMLButtonElement>('[data-sketch-add-variant]')!
  expect(add()).not.toBeNull()
  await act(async () => add().click())
  const set = editor.state.doc.nodes[editor.state.selection[0]]
  expect(set.componentSet).toBe(true)
  expect(host().querySelectorAll('[data-variant-owner]')).toHaveLength(2)
  expect(add()?.dataset.sketchAddVariant).toBe(set.id)
  await act(async () => editor.select([frame.id]))
  const pill = () => host().querySelector<HTMLButtonElement>('[data-variant-owner] button')!
  await act(async () => pill().click())
  const input = host().querySelector<HTMLInputElement>('[data-variant-owner] input')!
  input.value = 'Pressed'
  await act(async () => key('Enter', {}, 'keydown', input))
  expect(pill().textContent).toBe('Pressed')
  expect(editor.state.doc.nodes[frame.id].name).toBe('Pressed')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[frame.id].name).toBe('值 1')
  await act(async () => applyInterfaceLayout('figma'))
  expect(add()).toBeNull()
  expect(host().querySelector('[data-variant-owner]')).toBeNull()
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('Sketch I arms a wire from the selected layer, links the clicked frame and does not create a hotspot', async () => {
  const home = node('frame', 80, 70, 160, 140), button = node('rectangle', 40, 60, 40, 20)
  const detail = node('frame', 340, 70, 160, 140)
  home.children = [button.id]
  const original = await render([home, button, detail], [home.id, detail.id])
  await act(async () => editor.select([button.id]))
  await act(async () => key('i'))
  expect(editor.state.tool).toBe('select')
  expect(editor.state.doc).toBe(original)
  const overlay = host().querySelector<HTMLElement>('[data-testid="sketch-wire-target"]')!
  expect(overlay).not.toBeNull()
  await act(async () => pointer('pointermove', 380, 150, {}, overlay))
  expect(host().querySelector('.prototype-wire-preview rect')).not.toBeNull()
  await act(async () => pointer('pointerdown', 380, 150, {}, overlay))
  await act(async () => pointer('pointerup', 380, 150, {}, overlay))
  expect(editor.state.selection).toEqual([button.id])
  expect(editor.state.doc.prototype?.startNode).toBe(home.id)
  expect(editor.state.doc.prototype?.interactions[button.id]).toEqual([
    { trigger: 'click', actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'none' }] },
  ])
  expect(editor.state.sketchWire).toBeFalsy()
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(original)
  await act(async () => { key('i'); editor.select([detail.id]) })
  expect(editor.state.sketchWire).toBeFalsy()
  await act(async () => applyInterfaceLayout('figma'))
  await act(async () => key('i'))
  expect(editor.state.tool).toBe('eyedropper')
  expect(editor.state.doc).toEqual(original)
})

test('Ghent wire corner targets, dragging an existing endpoint and pointer cancellation preserve a single navigation', async () => {
  const a = node('frame', 100, 130, 150, 120), b = node('frame', 360, 130, 150, 120), c = node('frame', 615, 130, 150, 120)
  const before = await render([a, b, c])
  await act(async () => {
    root.render(<Canvas editor={editor} sketchPrototype />)
    editor.select([a.id])
  })
  const control = (id: string) => host().querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
  const link = () => editor.authoredDocument.prototype?.interactions[a.id]
  await act(async () => key('i'))
  await act(async () => control('sketch-wire-back').click())
  expect(link()?.[0].actions[0].kind).toBe('back')
  await act(async () => editor.undo())
  const start = control('prototype-wire-handle')
  await act(async () => pointer('pointerdown', 250, 190, {}, start))
  await act(async () => pointer('pointermove', 260, 119, {}, start))
  expect(control('sketch-wire-automatic').getAttribute('data-active')).toBe('true')
  await act(async () => pointer('pointerup', 260, 119, {}, start))
  expect(link()?.[0].actions[0].value).toBe('sketch-auto-link-right')
  const auto = editor.authoredDocument
  const endpoint = control('sketch-wire-head')
  await act(async () => pointer('pointerdown', 360, 190, {}, endpoint))
  await act(async () => pointer('pointermove', 650, 190, {}, endpoint))
  await act(async () => pointer('pointercancel', 650, 190, {}, endpoint))
  expect(editor.authoredDocument).toBe(auto)
  await act(async () => pointer('pointerdown', 360, 190, {}, endpoint))
  await act(async () => pointer('pointermove', 650, 190, {}, endpoint))
  await act(async () => pointer('pointerup', 650, 190, {}, endpoint))
  expect(link()).toHaveLength(1)
  expect(link()?.[0].actions).toEqual([{ kind: 'navigate', target: c.id, transitionStyle: 'none' }])
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(auto)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('Tab cycles sibling layers from body and layer rows without hijacking inputs or dialogs', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const a = node('rectangle', 40, 40, 60, 60), b = node('ellipse', 140, 40, 60, 60)
  await render([a, b])
  await act(async () => editor.select([a.id]))

  // Focus falls back to document.body (e.g. after layer rename input unmounts): Tab still cycles siblings.
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur() })
  await act(async () => { expect(key('Tab', {}, 'keydown', document.body).defaultPrevented).toBe(true) })
  expect(editor.state.selection).toEqual([b.id])

  // Focus on a .layer-row (e.g. from layer panel): Shift+Tab cycles siblings cleanly.
  const row = document.createElement('div')
  row.className = 'layer-row'
  row.tabIndex = 0
  mount.append(row)
  await act(async () => {
    row.focus()
    expect(key('Tab', { shiftKey: true }, 'keydown', row).defaultPrevented).toBe(true)
  })
  expect(editor.state.selection).toEqual([a.id])

  // Focus inside an <input> or while a dialog is open must keep native Tab untouched.
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  mount.append(dialog)
  await act(async () => {
    expect(key('Tab', {}, 'keydown', document.body).defaultPrevented).toBe(false)
  })
  expect(editor.state.selection).toEqual([a.id])
  dialog.remove()
  row.remove()
})

test('canvas right-click commits and blurs valid inspector inputs, and blocks menu when an invalid pending edit vetoes', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const rect = node('rectangle', 100, 100, 120, 80)
  await render([rect])
  await act(async () => editor.select([rect.id]))

  const field = document.createElement('input')
  mount.append(field)
  await act(async () => { field.focus() })
  expect(document.activeElement).toBe(field)

  // Invalid pending edit vetoes canvas context menu so validation bubble and context menu do not overlap.
  let unregisterInvalid!: () => void
  await act(async () => {
    unregisterInvalid = registerPendingEdit(editor, { dirty: () => true, commit: () => false })
  })
  await act(async () => {
    host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 140 }))
  })
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(field)
  await act(async () => { unregisterInvalid() })

  // Valid pending edit commits cleanly, blurs the inspector field, and opens the canvas context menu.
  let committed = false
  let unregisterValid!: () => void
  await act(async () => {
    unregisterValid = registerPendingEdit(editor, { dirty: () => !committed, commit: () => { committed = true; return true } })
  })
  await act(async () => {
    host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 140 }))
  })
  expect(committed).toBe(true)
  expect(document.activeElement).not.toBe(field)
  expect(document.querySelector('[role="menu"]')).not.toBeNull()
  await act(async () => { unregisterValid() })
  field.remove()
})

test('Command-right-click layer picker includes nested ancestor groups, outermost first', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const board = node('frame', 0, 0, 500, 400), group = node('group', 40, 40, 300, 220)
  const subgroup = node('group', 40, 40, 220, 140), leaf = node('rectangle', 40, 40, 60, 40)
  board.name = 'Board A'; group.name = 'Group1'; subgroup.name = 'G_SubGroup'; leaf.name = 'G_DeepLeaf'
  subgroup.children = [leaf.id]; group.children = [subgroup.id]; board.children = [group.id]
  await render([board, group, subgroup, leaf], [board.id])
  await act(async () => {
    host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 140, metaKey: true }))
  })
  const rows = [...document.querySelectorAll<HTMLElement>('.canvas-context-menu [data-layer-candidate]')]
  expect(rows.map(row => row.textContent?.trim())).toEqual(['Board A', 'Group1', 'G_SubGroup', 'G_DeepLeaf'])
  expect(rows.map(row => row.getAttribute('data-layer-candidate'))).toEqual([board.id, group.id, subgroup.id, leaf.id])
})

test('right-click layer picker keeps its rows across selection states and marks the active selection', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  const board = node('frame', 0, 0, 500, 400), group = node('group', 40, 40, 300, 220)
  const subgroup = node('group', 40, 40, 220, 140), leaf = node('rectangle', 40, 40, 60, 40)
  const other = node('rectangle', 300, 250, 50, 50)
  board.name = 'Board A'; group.name = 'Group1'; subgroup.name = 'G_SubGroup'
  leaf.name = 'G_DeepLeaf'; other.name = 'Other'
  subgroup.children = [leaf.id]; group.children = [subgroup.id]; board.children = [group.id]
  await render([board, group, subgroup, leaf, other], [board.id, other.id])
  const expectedIds = [board.id, group.id, subgroup.id, leaf.id]
  for (const selection of [[], [other.id], [group.id], [leaf.id], [leaf.id, other.id]]) {
    await act(async () => editor.select(selection))
    await act(async () => {
      host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 140, metaKey: true }))
    })
    const rows = [...document.querySelectorAll<HTMLElement>('.canvas-context-menu [data-layer-candidate]')]
    expect(rows.map(row => row.getAttribute('data-layer-candidate'))).toEqual(expectedIds)
    expect(rows.filter(row => row.querySelector('svg')?.style.visibility === 'visible')
      .map(row => row.getAttribute('data-layer-candidate')))
      .toEqual(expectedIds.filter(id => selection.includes(id)))
    const menu = document.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).not.toBeNull()
    await act(async () => {
      menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
  }
})

test('escape after the canvas context menu returns focus to the canvas', async () => {
  await act(async () => applyInterfaceLayout('figma'))
  await render([])
  const button = document.createElement('button')
  button.textContent = '工具'
  document.body.append(button)
  button.focus()
  expect(document.activeElement).toBe(button)
  await act(async () => {
    host().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 180, button: 2 }))
  })
  const menu = document.querySelector<HTMLElement>('[role="menu"]')
  expect(menu).not.toBeNull()
  expect(document.activeElement?.tagName).toBe('BUTTON')
  await act(async () => {
    menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(host())
  button.remove()
})
