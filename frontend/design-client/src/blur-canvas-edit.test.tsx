// Mounted Canvas and Inspector. The device boundary is replaced; pixels are
// checked by the native kernel test, not by this jsdom surface.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { apply, inverse, worldMatrix } from './geometry'
import { blank, effect, node, paint, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { readFile } from 'node:fs/promises'
import { forma_decode_json, forma_encode_json, VectorEngine } from './generated/design-kernel/design_kernel'

const bootstrap = await vi.hoisted(async () => {
  // React's input listener is chosen once, when this module first loads.
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const early = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator'] as const)
    vi.stubGlobal(key, key === 'window' ? early.window : early.window[key])
  return early
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

type BlurEdit = {
  session: number; document: string; page: string; node: string; index: number; effect: string; count: number
}

/** Same session fence App uses before it shows blur handles. */
function activeBlurIndex(edit: BlurEdit | null, editor: Editor, snap: ReturnType<Editor['panelSnapshot']>) {
  const node = edit && snap.doc.nodes[edit.node]
  const fx = edit && node && node.effects[edit.index]
  return edit && node && fx?.visible && (fx.gradientBlur || fx.zoomBlur)
    && edit.session === editor.sessionGeneration && edit.document === snap.doc.id && edit.page === snap.page
    && snap.tool === 'select' && snap.selection.length === 1 && snap.selection[0] === edit.node
    && node.effects.length === edit.count && fx.id === edit.effect
    ? edit.index : undefined
}

function Studio({ editor, exits }: { editor: Editor; exits: { count: number } }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const [edit, setEdit] = useState<BlurEdit | null>(null)
  const index = activeBlurIndex(edit, editor, snap)
  useEffect(() => { if (edit && index === undefined) setEdit(null) }, [edit, index])
  const editBlur = (next: number | null) => {
    if (next === null) { setEdit(null); return }
    const state = editor.state
    const node = state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : undefined
    const fx = node?.effects[next]
    if (state.tool !== 'select' || editor.interactionActive || !node || !fx?.visible || !(fx.gradientBlur || fx.zoomBlur)) return
    setEdit({ session: editor.sessionGeneration, document: state.doc.id, page: state.page,
      node: node.id, index: next, effect: fx.id, count: node.effects.length })
  }
  return <>
    <Canvas editor={editor} blurEffectIndex={index} onExitBlurEdit={() => { exits.count += 1; setEdit(null) }} />
    <PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} blurEffectIndex={index} onEditBlur={editBlur} />
    </PendingEditContext.Provider>
  </>
}

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][], exits: { count: number }
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage', 'SVGElement'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => true
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  localStorage.clear(); interfacePreference.reset(); shortcutPreference.set('figma-like')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  exits = { count: 0 }
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' }, buttons: { value: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 } })
  target.dispatchEvent(event)
}
async function flush() {
  await act(async () => {
    const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(performance.now()))
  })
}
function screen(point: { x: number; y: number }) {
  const view = editor.state.view
  return { x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }
}
async function show(nodes: DesignNode[], roots: string[]) {
  const doc = blank('模糊编辑'); doc.schemaVersion = 19
  doc.nodes = Object.fromEntries(nodes.map(node => [node.id, node]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 17, y: -11, zoom: 2 }, snap: false, snapPixels: false, tool: 'select' })
  await act(async () => { root.render(<Studio editor={editor} exits={exits} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus()
  return editor.state.doc
}
function button(label: string) {
  return [...mount.querySelectorAll('button')].find(item => item.textContent?.includes(label)) as HTMLButtonElement | undefined
}
function field(label: string) {
  return mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
}
async function enterEdit() {
  const control = mount.querySelector<HTMLButtonElement>('.blur-settings-trigger') ?? button('在画布上编辑模糊')
  expect(control).toBeTruthy()
  if (control!.getAttribute('aria-expanded') !== 'true') await act(async () => control!.click())
}
function endpoint(id: string, which: 'start' | 'end') {
  return editor.state.doc.nodes[id].effects[0].gradientBlur![which]
}

function posedRectangle() {
  const flip = node('group', 0, 0, 320, 240)
  flip.transform = [-1, 0, 0, 1, 480, 24]
  const turn = node('group', 0, 0, 180, 140)
  turn.transform = [0, 1, -1, 0, 36, 18]
  const shape = node('rectangle', 12, 8, 120, 80)
  shape.radii = [6, 6, 6, 6]
  const blur = effect('blur')
  blur.radius = 4
  blur.opacity = 1
  blur.gradientBlur = { start: [10, 40], end: [100, 28], startCount: 1, endCount: 5, smooth: true }
  shape.effects = [blur, effect('glass')]
  const other = node('rectangle', 40, 40, 30, 30)
  flip.children = [turn.id]
  turn.children = [shape.id]
  return { flip, turn, shape, other }
}

test('gradient endpoints drag in a flipped rotated nest, stay in sync, and undo once', async () => {
  const { flip, turn, shape, other } = posedRectangle()
  const before = await show([flip, turn, shape, other], [flip.id, other.id])
  await act(async () => editor.select([shape.id]))
  expect(mount.querySelector('[data-testid="blur-edit-handles"]')).toBeNull()
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeNull()
  const hovered = apply(worldMatrix(editor.state.doc, shape.id), { x: shape.width / 2, y: shape.height / 2 })
  const hoveredScreen = screen(hovered)
  await act(async () => pointer('pointermove', hoveredScreen.x, hoveredScreen.y))
  await flush()
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeTruthy()
  await enterEdit()
  expect(mount.querySelector('.blur-settings-trigger')?.getAttribute('aria-expanded')).toBe('true')
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotate-corner-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeNull()
  const handle = mount.querySelector('[data-testid="blur-end-handle"]')!
  expect(handle).toBeTruthy()
  const world = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  const matrix = worldMatrix(editor.state.doc, shape.id)
  expect(apply(matrix, { x: 100, y: 28 }).x).toBeCloseTo(world.x, 6)
  expect(apply(matrix, { x: 100, y: 28 }).y).toBeCloseTo(world.y, 6)
  const end = { x: world.x + 18, y: world.y - 7 }
  const down = screen(world), up = screen(end)
  await act(async () => pointer('pointerdown', down.x, down.y, handle))
  await act(async () => pointer('pointermove', up.x, up.y))
  await flush()
  const local = apply(inverse(matrix), end)
  const origin = apply(inverse(matrix), world)
  const expected: [number, number] = [100 + local.x - origin.x, 28 + local.y - origin.y]
  expect(endpoint(shape.id, 'end')[0]).toBeCloseTo(expected[0], 6)
  expect(endpoint(shape.id, 'end')[1]).toBeCloseTo(expected[1], 6)
  expect(endpoint(shape.id, 'start')).toEqual([10, 40])
  expect(field('终点 X')!.value).toBe(String(Number(endpoint(shape.id, 'end')[0].toFixed(2))))
  expect(field('终点 Y')!.value).toBe(String(Number(endpoint(shape.id, 'end')[1].toFixed(2))))
  expect(editor.state.doc.nodes[shape.id].radii).toEqual([6, 6, 6, 6])
  expect(editor.state.doc.nodes[shape.id].effects[1].glass!.lightAngle).toBe(45)
  await act(async () => pointer('pointerup', up.x, up.y))
  const dragged = editor.state.doc
  expect(editor.canUndo).toBe(true)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur).toEqual(before.nodes[shape.id].effects[0].gradientBlur)
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(dragged)
  const input = field('终点 X')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '42.5')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(endpoint(shape.id, 'end')[0]).toBeCloseTo(42.5, 6)
  await act(async () => editor.undo())
  expect(endpoint(shape.id, 'end')[0]).toBeCloseTo(expected[0], 6)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur).toEqual(before.nodes[shape.id].effects[0].gradientBlur)
})

test('Sketch glass hides the canvas light angle handle for its isotropic optical model', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const shape = node('rectangle', 12, 8, 120, 80)
  shape.radii = [6, 6, 6, 6]
  const glass = effect('glass')
  glass.sketchBackdrop = true
  glass.glass!.material = 'clear'
  shape.effects = [glass]
  await show([shape], [shape.id])
  await act(async () => editor.select([shape.id]))
  const hovered = apply(worldMatrix(editor.state.doc, shape.id), { x: shape.width / 2, y: shape.height / 2 })
  const hoveredScreen = screen(hovered)
  await act(async () => pointer('pointermove', hoveredScreen.x, hoveredScreen.y))
  await flush()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeNull()
  expect(mount.querySelector('[data-testid="glass-light-ray"]')).toBeNull()
})

test('zoom focus follows the same pose at another zoom, and Esc or pointer cancel ends cleanly', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { flip, turn, shape, other } = posedRectangle()
  shape.effects = [effect('zoom-blur'), effect('glass')]
  shape.effects[0].zoomBlur = { amount: 18, center: [0.25, 0.75] }
  const before = await show([flip, turn, shape, other], [flip.id, other.id])
  await act(async () => { editor.select([shape.id]); editor.set({ view: { x: -40, y: 22, zoom: 0.5 } }) })
  await enterEdit()
  const handle = mount.querySelector('[data-testid="zoom-blur-origin-handle"]')!
  expect(handle).toBeTruthy()
  expect(mount.querySelector('[data-testid="blur-end-handle"]')).toBeNull()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeNull()
  const world = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  const matrix = worldMatrix(before, shape.id)
  expect(apply(matrix, { x: 0.25 * 120, y: 0.75 * 80 }).x).toBeCloseTo(world.x, 5)
  const end = { x: world.x - 11, y: world.y + 6 }
  const down = screen(world), up = screen(end)
  await act(async () => pointer('pointerdown', down.x, down.y, handle))
  await act(async () => pointer('pointermove', up.x, up.y))
  await flush()
  const local = apply(inverse(matrix), end), origin = apply(inverse(matrix), world)
  const center = editor.state.doc.nodes[shape.id].effects[0].zoomBlur!.center
  expect(center[0]).toBeCloseTo(0.25 + (local.x - origin.x) / 120, 6)
  expect(center[1]).toBeCloseTo(0.75 + (local.y - origin.y) / 80, 6)
  expect(field('焦点 X %')!.value).toBe(String(Number((center[0] * 100).toFixed(2))))
  const escape = () => act(async () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    window.dispatchEvent(event)
  })
  await escape()
  expect(editor.state.doc.nodes[shape.id].effects[0].zoomBlur).toEqual(before.nodes[shape.id].effects[0].zoomBlur)
  expect(editor.canUndo).toBe(false)
  // First Escape only cancels the active blur-handle drag; blur editing stays armed.
  expect(exits.count).toBe(0)
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeNull()
  await escape()
  expect(editor.state.doc.nodes[shape.id].effects[0].zoomBlur).toEqual(before.nodes[shape.id].effects[0].zoomBlur)
  expect(editor.canUndo).toBe(false)
  expect(exits.count).toBe(1)
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeNull()
  expect(mount.querySelector('[data-testid="glass-light-handle"]')).toBeTruthy()

  await enterEdit()
  const again = mount.querySelector('[data-testid="zoom-blur-origin-handle"]')!
  const start = { x: Number(again.getAttribute('cx')), y: Number(again.getAttribute('cy')) }
  const moved = { x: start.x + 8, y: start.y + 4 }
  const from = screen(start), to = screen(moved)
  await act(async () => pointer('pointerdown', from.x, from.y, again))
  await act(async () => pointer('pointermove', to.x, to.y))
  await flush()
  expect(editor.state.doc.nodes[shape.id].effects[0].zoomBlur).not.toEqual(before.nodes[shape.id].effects[0].zoomBlur)
  const exitsBefore = exits.count
  await act(async () => pointer('pointercancel', to.x, to.y))
  expect(editor.state.doc.nodes[shape.id].effects[0].zoomBlur).toEqual(before.nodes[shape.id].effects[0].zoomBlur)
  expect(editor.canUndo).toBe(false)
  expect(exits.count).toBe(exitsBefore)
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeTruthy()

  await act(async () => editor.select([other.id]))
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeNull()
  expect(button('在画布上编辑模糊')).toBeUndefined()
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeNull()
  await act(async () => editor.hoverLayer(other.id, 'canvas'))
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(151) })
  expect(editor.state.hover).toBe(other.id)
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeTruthy()
})

test('coincident blur endpoints keep separate hit areas and the start drags without jumping', async () => {
  const { flip, turn, shape, other } = posedRectangle()
  shape.effects[0].gradientBlur!.end = [10, 40]
  const before = await show([flip, turn, shape, other], [flip.id, other.id])
  await act(async () => { editor.select([shape.id]); editor.set({ view: { x: 0, y: 0, zoom: 0.5 } }) })
  await enterEdit()
  const start = mount.querySelector('[data-testid="blur-start-handle"]')!
  const end = mount.querySelector('[data-testid="blur-end-handle"]')!
  expect(start.getAttribute('cx')).toBe(end.getAttribute('cx'))
  expect(start.getAttribute('cy')).toBe(end.getAttribute('cy'))
  expect(Number(start.getAttribute('r'))).toBeGreaterThan(Number(end.getAttribute('r')))
  const world = { x: Number(start.getAttribute('cx')), y: Number(start.getAttribute('cy')) }
  const from = screen(world)
  const dx = 9
  await act(async () => pointer('pointerdown', from.x + dx, from.y, start))
  await act(async () => pointer('pointermove', from.x + dx + 12, from.y + 4))
  await flush()
  await act(async () => pointer('pointerup', from.x + dx + 12, from.y + 4))
  const matrix = inverse(worldMatrix(before, shape.id))
  const oldLocal = apply(matrix, world)
  const newLocal = apply(matrix, { x: world.x + 24, y: world.y + 8 })
  expect(endpoint(shape.id, 'start')[0]).toBeCloseTo(10 + newLocal.x - oldLocal.x, 6)
  expect(endpoint(shape.id, 'start')[1]).toBeCloseTo(40 + newLocal.y - oldLocal.y, 6)
  expect(endpoint(shape.id, 'end')).toEqual([10, 40])
  await act(async () => editor.undo())
  expect(endpoint(shape.id, 'start')).toEqual([10, 40])
  expect(editor.canUndo).toBe(false)
})


async function changeField(label: string, value: number) {
  const input = field(label)!
  expect(input).toBeTruthy()
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
}

test('Figma progressive settings opens the guide and restores the edited start and end through uniform FD', async () => {
  const shape = node('rectangle', 10, 20, 120, 80)
  const effectId = effect('background-blur')
  effectId.radius = 4
  shape.effects = [effectId]
  await show([shape], [shape.id])
  await act(async () => editor.select([shape.id]))
  await enterEdit()
  const fx = () => editor.state.doc.nodes[shape.id].effects[0]
  expect(field('模糊')!.value).toBe('4')
  expect(mount.querySelector('[data-testid="blur-edit-handles"]')).toBeNull()
  await act(async () => button('渐进')!.click())
  expect(fx().gradientBlur).toMatchObject({ start: [60, 0], end: [60, 80], startCount: 0, endCount: 4 })
  expect(mount.querySelector('[data-testid="blur-end-handle"]')).toBeTruthy()
  await changeField('起点强度', 7)
  await changeField('终点强度', 3)
  await changeField('终点 X', 53)
  await act(async () => button('均匀')!.click())
  // The uniform mode uses the strongest endpoint.
  expect(fx().radius).toBe(7)
  expect(fx().gradientBlur).toBeUndefined()
  expect(mount.querySelector('[data-testid="blur-end-handle"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeTruthy()
  await changeField('模糊', 9)
  const bytes = forma_encode_json(JSON.stringify(editor.authoredDocument))
  const reopened = parseDocumentJson(forma_decode_json(bytes))
  expect(reopened.nodes[shape.id].effects[0]).toEqual(fx())
  await act(async () => { editor.load(reopened); editor.select([shape.id]) })
  await enterEdit()
  await act(async () => button('渐进')!.click())
  expect(fx().gradientBlur).toMatchObject({ start: [60, 0], end: [53, 80], startCount: 7, endCount: 9 })
  await act(async () => editor.undo())
  expect(fx().radius).toBe(9)
  expect(fx().gradientBlur).toBeUndefined()
  await act(async () => editor.redo())
  expect(fx().gradientBlur?.end).toEqual([53, 80])
  expect(mount.querySelector('[data-testid="blur-end-handle"]')).toBeTruthy()
})

test('Sketch adds one motion and zoom effect and preserves angle and canvas origin across a reversible switch', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const shape = node('rectangle', 12, 24, 100, 60)
  await show([shape], [shape.id])
  await act(async () => editor.select([shape.id]))
  const addTrigger = () => mount.querySelector<HTMLButtonElement>('button[aria-label="添加效果"]')!
  const add = addTrigger()
  expect(add).not.toBeNull()
  expect(add.classList.contains('app-select-trigger')).toBe(true)
  expect(mount.querySelector('select[aria-label="添加效果"]')).toBeNull()
  const openAdd = async () => {
    await act(async () => addTrigger().click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="添加效果"]')!
    expect(menu).not.toBeNull()
    return menu
  }
  let addMenu = await openAdd()
  expect(addMenu.querySelectorAll('[role="option"][data-value="zoom-blur"]')).toHaveLength(0)
  await act(async () => addMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="motion-blur"]')!.click())
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  const fx = () => editor.state.doc.nodes[shape.id].effects[0]
  expect(fx()).toMatchObject({kind: 'motion-blur', radius: 10})
  addMenu = await openAdd()
  expect(addMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="background-blur"]')!.disabled).toBe(false)
  expect(addMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="motion-blur"]')!.disabled).toBe(false)
  await act(async () => addTrigger().click())
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  await changeField('角度', 45)
  const zoom = () => mount.querySelector<HTMLButtonElement>('.blur-settings-modes button:last-child')!
  const motion = () => mount.querySelector<HTMLButtonElement>('.blur-settings-modes button:first-child')!
  await act(async () => zoom().click())
  expect(fx()).toMatchObject({ kind: 'zoom-blur', radius: 0, motionAngle: 45, zoomBlur: { amount: 10, center: [0.5, 0.5] } })
  expect(field('角度')).toBeNull()
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeTruthy()
  await changeField('焦点 X %', 70)
  await act(async () => motion().click())
  expect(fx()).toMatchObject({ kind: 'motion-blur', radius: 10, motionAngle: 45, motionZoomOrigin: [0.7, 0.5] })
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeNull()
  await act(async () => editor.undo())
  expect(fx().zoomBlur?.center).toEqual([0.7, 0.5])
  await act(async () => editor.redo())
  await act(async () => zoom().click())
  expect(fx().zoomBlur?.center).toEqual([0.7, 0.5])
  expect(mount.querySelector('[data-testid="zoom-blur-origin-handle"]')).toBeTruthy()
})

test('Figma backdrop blur exposes saturation in uniform and progressive modes, promotes legacy schemas cleanly, and renders WASM pixels accurately', async () => {
  const font = await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))

  const legacy = blank('Legacy uniform backdrop')
  legacy.schemaVersion = 4
  legacy.rasterProfile = 'figma'
  const stripes: DesignNode[] = []
  for (let index = 0; index < 8; index++) {
    const bar = node('rectangle', index * 12, 0, 12, 64)
    bar.fills = [paint(index % 2 === 0 ? '#ef4444' : '#3b82f6')]
    stripes.push(bar)
    legacy.nodes[bar.id] = bar
  }
  const lens = node('rectangle', 12, 12, 72, 40)
  lens.radii = [10, 10, 10, 10]
  lens.fills = [{ ...paint('#ffffff'), opacity: 0.12 }]
  const backdrop = effect('background-blur')
  backdrop.radius = 6
  lens.effects = [backdrop]
  legacy.nodes[lens.id] = lens
  legacy.pages[0].children = [...stripes.map(s => s.id), lens.id]

  const legacyBytes = forma_encode_json(JSON.stringify(legacy))
  const legacyDecoded = parseDocumentJson(forma_decode_json(legacyBytes))
  expect(legacyDecoded).toEqual(legacy)

  await show([], [])
  await act(async () => {
    editor.load(legacy)
    editor.select([lens.id])
  })
  await enterEdit()

  // Untouched legacy uniform backdrop shows saturation=1 without mutating colorControls.
  expect(field('模糊')!.value).toBe('6')
  expect(field('饱和度')!.value).toBe('1')
  expect(editor.authoredDocument.nodes[lens.id].effects[0].colorControls).toBeUndefined()
  expect(forma_encode_json(JSON.stringify(editor.authoredDocument))).toEqual(legacyBytes)

  // Switch to progressive mode on legacy schema 4 -> promotes to schema 9, keeps saturation visible.
  await act(async () => button('渐进')!.click())
  expect(editor.state.doc.schemaVersion).toBe(9)
  expect(field('饱和度')!.value).toBe('1')
  await changeField('起点强度', 0)
  await changeField('终点强度', 10)
  await changeField('起点 X', 0)
  await changeField('起点 Y', 20)
  await changeField('终点 X', 72)
  await changeField('终点 Y', 20)

  // Adjust saturation -> promotes to schema 17 and persists through FD round-trip.
  await changeField('饱和度', 0.2)
  expect(editor.state.doc.schemaVersion).toBe(17)
  expect(editor.state.doc.nodes[lens.id].effects[0].colorControls?.saturation).toBeCloseTo(0.2, 6)
  expect(editor.state.doc.nodes[lens.id].effects[0].gradientBlur).toMatchObject({
    start: [0, 20], end: [72, 20], startCount: 0, endCount: 10,
  })

  const progressiveFd = forma_encode_json(JSON.stringify(editor.authoredDocument))
  const reopenedProgressive = parseDocumentJson(forma_decode_json(progressiveFd))
  expect(reopenedProgressive.nodes[lens.id].effects[0]).toEqual(editor.authoredDocument.nodes[lens.id].effects[0])

  // Undo all steps restores the exact legacy schema-4 uniform document.
  while (editor.canUndo) await act(async () => editor.undo())
  expect(editor.authoredDocument.schemaVersion).toBe(4)
  expect(editor.authoredDocument.nodes[lens.id].effects[0].gradientBlur).toBeUndefined()
  expect(editor.authoredDocument.nodes[lens.id].effects[0].colorControls).toBeUndefined()
  expect(forma_encode_json(JSON.stringify(editor.authoredDocument))).toEqual(legacyBytes)

  while (editor.canRedo) await act(async () => editor.redo())
  expect(editor.authoredDocument.nodes[lens.id].effects[0].colorControls?.saturation).toBeCloseTo(0.2, 6)

  // Verify production WASM pixel rendering across rounded stripes, rotation, clipping, text, saturation, and glass ordering.
  const renderDoc = (doc: typeof legacy) => {
    const engine = new VectorEngine()
    try {
      engine.load_font(font)
      engine.load_document(JSON.stringify(doc))
      return engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 96, height: 64,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'figma',
      }))
    } finally {
      engine.free()
    }
  }
  const px = (buf: Uint8Array, x: number, y: number) => [...buf.subarray((y * 96 + x) * 4, (y * 96 + x + 1) * 4)]

  const progressivePixels = renderDoc(reopenedProgressive)
  const fullSatDoc = structuredClone(reopenedProgressive)
  fullSatDoc.nodes[lens.id].effects[0].colorControls.saturation = 1
  const fullSatPixels = renderDoc(fullSatDoc)
  expect(progressivePixels).not.toEqual(fullSatPixels)
  // Sharp start end (x=14) differs from strong blurred end (x=80) across the stripe boundary.
  expect(px(fullSatPixels, 23, 32)).not.toEqual(px(fullSatPixels, 71, 32))

  // Glass ahead of progressive backdrop-blur takes precedence; reversing order restores progressive backdrop-blur.
  const glassFx = effect('glass')
  glassFx.radius = 3
  const glassFirst = structuredClone(fullSatDoc)
  glassFirst.nodes[lens.id].effects = [glassFx, glassFirst.nodes[lens.id].effects[0]]
  const glassOnly = structuredClone(fullSatDoc)
  glassOnly.nodes[lens.id].effects = [glassFx]
  expect(renderDoc(glassFirst)).toEqual(renderDoc(glassOnly))
  const progressiveFirst = structuredClone(fullSatDoc)
  progressiveFirst.nodes[lens.id].effects = [progressiveFirst.nodes[lens.id].effects[0], glassFx]
  expect(renderDoc(progressiveFirst)).toEqual(fullSatPixels)

  // Rotated rounded lens inside clipped frame + foreground text above it.
  const clippedDoc = structuredClone(fullSatDoc)
  const angle = (16 * Math.PI) / 180
  const clipFrame = node('frame', 24, 14, 48, 36)
  clipFrame.clip = true
  clipFrame.fills = []
  clipFrame.children = [lens.id]
  clippedDoc.nodes[lens.id].transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), -8, -2]
  const caption = node('text', 30, 22, 36, 20)
  caption.text = 'Hi'
  caption.fontSize = 14
  caption.fills = [paint('#ffffff')]
  clippedDoc.nodes[clipFrame.id] = clipFrame
  clippedDoc.nodes[caption.id] = caption
  clippedDoc.pages[0].children = [...stripes.map(s => s.id), clipFrame.id, caption.id]
  const clippedWithText = renderDoc(clippedDoc)
  const stripesOnlyDoc = structuredClone(clippedDoc)
  stripesOnlyDoc.nodes[clipFrame.id].visible = false
  stripesOnlyDoc.nodes[caption.id].visible = false
  const stripesOnly = renderDoc(stripesOnlyDoc)
  expect(px(clippedWithText, 20, 32)).toEqual(px(stripesOnly, 20, 32))
  expect(px(clippedWithText, 75, 32)).toEqual(px(stripesOnly, 75, 32))
})