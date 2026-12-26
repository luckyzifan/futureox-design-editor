// Mounted canvas chrome: selection box, hover hairline, marquee, and Alt spacing.
// Also rechecks the #42 group click, empty arrows, and Space-pan. Not a GPU pixel claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { figmaFixture } from './figma-fixtures'
import { commonValue, selectionMetric } from './selection-properties'
import { blank, defaultTextStyle, node, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { crispOutlinePath } from './kernel/gpu/canvas-overlay'
import { apply, boxPoints, multiply, rotate, scene, translate, unionBounds } from './geometry'
import { selectionMemberCorners, sharedRotationFrame } from './selection-outline'
import { HOVER_BLUE, HOVER_STROKE_PX, KEYBOARD_SELECTION_PINK, MARQUEE_FILL, SELECTION_BLUE, SELECTION_UNION_STROKE_PX, SKETCH_SELECTION } from './selection-blue'
import { SPACING_RED } from './canvas-measurements'
import { resetFigmaDevMode } from './figma-dev-mode'
import { kernelTextLayout, kernelTextVerticalMeasurement } from './kernel/picking'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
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
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.set({ locale: 'zh-CN' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  resetFigmaDevMode()
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const view = { x: 0, y: 0, zoom: 1 }
function bandSpan(d: string) {
  const quads = [...d.matchAll(/M([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) Z/g)]
  expect(quads.length).toBeGreaterThan(0)
  return quads.map(match => {
    const values = match.slice(1).map(Number)
    const xs = [0, 2, 4, 6].map(index => values[index])
    const ys = [1, 3, 5, 7].map(index => values[index])
    return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  })
}
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), schemaVersion: DesignDocument['schemaVersion'] = 2) {
  const doc = blank('Mac chrome'); doc.schemaVersion = schemaVersion; doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown') {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  host().dispatchEvent(event)
}
async function flush() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}
async function marquee(from: number[], to: number[], options: MouseEventInit = {}) {
  await act(async () => pointer('pointerdown', from[0], from[1], options))
  await act(async () => pointer('pointermove', to[0], to[1], options))
  await flush()
  await act(async () => pointer('pointerup', to[0], to[1], options))
}

test('Sketch uses the clicked member of a multi-selection as the alignment reference', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const first = node('rectangle', 50, 100, 50, 40)
  const reference = node('rectangle', 140, 108, 60, 45)
  const frame = node('frame', 300, 105, 95, 70)
  await render([first, reference, frame])
  await act(async () => editor.select([first.id, reference.id, frame.id]))
  const before = editor.authoredDocument, revision = editor.state.version
  const click = async (x: number, y: number) => {
    await act(async () => pointer('pointerdown', x, y))
    await act(async () => pointer('pointerup', x, y))
  }
  const marker = () => host().querySelector('[data-alignment-reference]')?.getAttribute('data-node-id')
  const xOf = (id: string) => editor.state.doc.nodes[id].transform[4]
  await click(158, 125)
  expect(editor.state.selection).toEqual([first.id, reference.id, frame.id])
  expect(marker()).toBe(reference.id)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.version).toBe(revision)
  await act(async () => editor.align('x', 'start'))
  expect([xOf(first.id), xOf(reference.id), xOf(frame.id)]).toEqual([140, 140, 140])
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)

  await click(339, 132)
  expect(marker()).toBe(frame.id)
  await act(async () => editor.align('x', 'end'))
  expect([xOf(first.id), xOf(reference.id), xOf(frame.id)]).toEqual([345, 335, 300])
  await act(async () => editor.undo())
  await click(777, 577)
  expect(marker()).toBeUndefined()
  expect(editor.state.alignmentReference).toBeUndefined()
  await act(async () => editor.select([first.id, reference.id]))
  await act(async () => editor.align('x', 'start'))
  expect([xOf(first.id), xOf(reference.id)]).toEqual([50, 50])
})

test('Figma plain click narrows a Shift multi-selection on release without setting an alignment reference', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const first = node('rectangle', 80, 100, 80, 80)
  const second = node('rectangle', 220, 100, 80, 80)
  const doc = await render([first, second])
  const click = async (x: number, y: number, options: MouseEventInit = {}) => {
    await act(async () => pointer('pointerdown', x, y, options))
    await act(async () => pointer('pointerup', x, y, options))
  }
  await click(100, 120)
  await click(240, 120, { shiftKey: true })
  expect(editor.state.selection).toEqual([first.id, second.id])
  const before = editor.authoredDocument, revision = editor.state.version
  await act(async () => pointer('pointerdown', 100, 120))
  expect(editor.state.selection).toEqual([first.id, second.id])
  expect(editor.state.alignmentReference).toBeUndefined()
  await act(async () => pointer('pointerup', 100, 120))
  expect(editor.state.selection).toEqual([first.id])
  expect(editor.state.alignmentReference).toBeUndefined()
  expect(host().querySelector('[data-alignment-reference]')).toBeNull()
  expect(editor.state.doc).toBe(doc)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)
})

test('Figma dragging from a selected member moves the whole multi-selection', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const first = node('rectangle', 80, 100, 80, 80)
  const second = node('rectangle', 220, 100, 80, 80)
  await render([first, second])
  await act(async () => editor.select([first.id, second.id]))
  await act(async () => pointer('pointerdown', 100, 120))
  expect(editor.state.selection).toEqual([first.id, second.id])
  await act(async () => pointer('pointermove', 130, 140))
  await act(async () => pointer('pointerup', 150, 150))
  expect(editor.state.selection).toEqual([first.id, second.id])
  expect(editor.state.alignmentReference).toBeUndefined()
  expect(editor.state.doc.nodes[first.id].transform).toEqual([1, 0, 0, 1, 130, 130])
  expect(editor.state.doc.nodes[second.id].transform).toEqual([1, 0, 0, 1, 270, 130])
  expect(editor.interactionActive).toBe(false)
  expect(editor.canUndo).toBe(true)
})

test('Figma Shift click adds and removes members without collapsing the multi-selection', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const first = node('rectangle', 80, 100, 80, 80)
  const second = node('rectangle', 220, 100, 80, 80)
  const third = node('rectangle', 360, 100, 80, 80)
  const doc = await render([first, second, third])
  const click = async (x: number, y: number, options: MouseEventInit = {}) => {
    await act(async () => pointer('pointerdown', x, y, options))
    await act(async () => pointer('pointerup', x, y, options))
  }
  await click(100, 120)
  await click(240, 120, { shiftKey: true })
  expect(editor.state.selection).toEqual([first.id, second.id])
  await click(380, 120, { shiftKey: true })
  expect(editor.state.selection).toEqual([first.id, second.id, third.id])
  await act(async () => pointer('pointerdown', 240, 120, { shiftKey: true }))
  expect(editor.state.selection).toEqual([first.id, second.id, third.id])
  await act(async () => pointer('pointerup', 240, 120, { shiftKey: true }))
  expect(editor.state.selection).toEqual([first.id, third.id])
  expect(editor.state.alignmentReference).toBeUndefined()
  expect(editor.state.doc).toBe(doc)
  expect(editor.canUndo).toBe(false)
})

test('Sketch click still keeps a multi-selection and sets the visible alignment reference', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const first = node('rectangle', 80, 100, 80, 80)
  const second = node('rectangle', 220, 100, 80, 80)
  await render([first, second])
  await act(async () => editor.select([first.id, second.id]))
  await act(async () => pointer('pointerdown', 100, 120))
  expect(editor.state.selection).toEqual([first.id, second.id])
  await act(async () => pointer('pointerup', 100, 120))
  expect(editor.state.selection).toEqual([first.id, second.id])
  expect(editor.state.alignmentReference).toBe(first.id)
  expect(host().querySelector('[data-alignment-reference]')?.getAttribute('data-node-id')).toBe(first.id)
  await act(async () => editor.align('x', 'start'))
  expect(editor.state.doc.nodes[first.id].transform[4]).toBe(80)
  expect(editor.state.doc.nodes[second.id].transform[4]).toBe(80)
})

test('Sketch Option+Command drags the existing selection from elsewhere with one undo', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const parent = node('frame', 50, 50, 260, 230)
  const child = node('rectangle', 50, 55, 55, 60)
  const other = node('frame', 390, 50, 200, 210)
  parent.children = [child.id]
  await render([parent, child, other], [parent.id, other.id])
  await act(async () => editor.select([child.id]))
  const before = editor.authoredDocument, revision = editor.state.version
  const chord = { altKey: true, metaKey: true }
  const drag = async (from: [number, number], to: [number, number], mods: MouseEventInit, up = mods) => {
    await act(async () => pointer('pointerdown', ...from, mods))
    await act(async () => pointer('pointermove', ...to, mods))
    await flush()
    await act(async () => pointer('pointerup', ...to, up))
  }
  await drag([450, 125], [480, 145], chord, { altKey: true })
  expect(editor.state.selection).toEqual([child.id])
  expect(editor.state.doc.nodes[parent.id].children).toEqual([child.id])
  expect(editor.state.doc.nodes[other.id]).toBe(before.nodes[other.id])
  expect(editor.state.doc.nodes[child.id].transform.slice(4)).toEqual([80, 75])
  expect(Object.keys(editor.authoredDocument.nodes)).toHaveLength(3)
  expect(editor.state.version).toBe(revision + 1)
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)

  await drag([670, 365], [700, 385], { ...chord, shiftKey: true })
  // 30 × 20 falls inside the 45° Shift octant (#6759). The constrained
  // translation is the projection onto that diagonal, 25 × 25.
  expect(editor.state.doc.nodes[child.id].transform.slice(4)).toEqual([75, 80])
  await act(async () => editor.undo())
  for (const modifiers of [{ altKey: true }, { metaKey: true }]) {
    await act(async () => editor.select([child.id]))
    await drag([670, 365], [700, 385], modifiers)
    expect(editor.authoredDocument).toEqual(before)
  }
})

test('Sketch Shift+secondary click previews overlapping layers and selects only when a row is chosen', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const back = node('rectangle', 100, 100, 100, 100)
  const front = node('ellipse', 120, 120, 100, 100)
  const elsewhere = node('rectangle', 260, 100, 60, 60)
  back.name = 'Back paint'
  front.name = 'Front paint'
  await render([back, front, elsewhere])
  await act(async () => editor.select([elsewhere.id]))
  const before = editor.authoredDocument, revision = editor.state.version
  const context = (shiftKey: boolean) => act(async () => pointer('contextmenu', 160, 160, { button: 2, shiftKey }))
  const menu = () => document.querySelector<HTMLElement>('.canvas-context-menu[role="menu"]')!
  const rows = () => [...menu().querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  const hover = () => host().querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('data-node-id')

  await context(true)
  expect(rows().map(row => row.textContent)).toEqual(['Front paint', 'Back paint'])
  expect(editor.state.selection).toEqual([elsewhere.id])
  await act(async () => rows()[1].dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  expect(hover()).toBe(back.id)
  expect(editor.state.selection).toEqual([elsewhere.id])
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(menu()).toBeNull()
  expect(hover()).toBeUndefined()
  expect(editor.state.selection).toEqual([elsewhere.id])

  await context(true)
  await act(async () => rows()[1].click())
  expect(editor.state.selection).toEqual([back.id])
  expect(menu()).toBeNull()
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)

  await context(false)
  expect(editor.state.selection).toEqual([front.id])
  expect(menu().querySelector('[data-layer-picker]')).not.toBeNull()
  expect(rows().length).toBeGreaterThan(2)
})

test('a selected layer shows the blue box, white corner handles, and a blue size pill', async () => {
  const rect = node('rectangle', 40, 50, 80, 40)
  await render([rect])
  await act(async () => editor.select([rect.id]))
  const outline = mount.querySelector('[data-testid="canvas-selection-outline"]')
  expect(outline?.getAttribute('stroke')).toBe(SELECTION_BLUE)
  expect(outline?.getAttribute('stroke-width')).toBe('1')
  expect(outline?.getAttribute('data-selection-role')).toBe('object')
  const handles = [...mount.querySelectorAll('[data-testid^="resize-"]')].filter(node => /^resize-\d+$/.test(node.getAttribute('data-testid') || ''))
  expect(handles).toHaveLength(4)
  expect(handles.every(handle => handle.getAttribute('fill') === SELECTION_BLUE &&
    !handle.getAttribute('stroke-width') && handle.getAttribute('shape-rendering') === 'crispEdges')).toBe(true)
  expect(handles.every(handle => handle.nextElementSibling?.getAttribute('fill') === 'white' &&
    handle.nextElementSibling?.getAttribute('pointer-events') === 'none')).toBe(true)
  const square = (selector: string) => {
    const points = polygonPoints(selector)
    return Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x))
  }
  expect(square('[data-testid="resize-0"]')).toBe(8)
  expect(square('[data-testid="resize-0"] + polygon')).toBe(6)
  const pill = mount.querySelector('[data-testid="canvas-selection-size"]')
  expect(pill?.getAttribute('data-pill')).toBe('accent')
  expect(pill?.textContent).toBe('80 × 40')
  expect(pill?.querySelector('text')?.getAttribute('fill')).toBe('#ffffff')
  expect(mount.querySelector('[data-testid="rotate-handle-0"]')).toBeNull()
  // Equal corners stay hidden until the pointer is over the shape, then all four appear.
  expect(mount.querySelector('[data-testid="corner-radius-0"]')).toBeNull()
  await act(async () => pointer('pointermove', 80, 70))
  await flush()
  const corners = [...mount.querySelectorAll('[data-testid^="corner-radius-"]')]
  expect(corners.map(corner => corner.getAttribute('data-testid'))).toEqual([
    'corner-radius-0', 'corner-radius-1', 'corner-radius-2', 'corner-radius-3',
  ])
  expect(corners.every(corner => corner.tagName === 'circle' && corner.getAttribute('stroke') === SELECTION_BLUE)).toBe(true)
  expect(editor.state.doc.nodes[rect.id].radii).toEqual([0, 0, 0, 0])
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('shape-rendering')).toBe('crispEdges')
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')).toBeNull()
})

test('hover is a lighter hairline and is not drawn on the selected layer', async () => {
  const selected = node('rectangle', 40, 40, 50, 40)
  const other = node('rectangle', 160, 40, 40, 30)
  await render([selected, other])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 180, 55))
  await flush()
  const hover = mount.querySelector('[data-testid="canvas-hover-outline"]')
  expect(hover?.getAttribute('data-node-id')).toBe(other.id)
  expect(hover?.getAttribute('data-chrome')).toBe('hover')
  expect(hover?.getAttribute('fill')).toBe(HOVER_BLUE)
  expect(hover?.getAttribute('stroke')).toBe('none')
  expect(hover?.getAttribute('d')).toBe(crispOutlinePath(
    [{ x: 160, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 70 }, { x: 160, y: 70 }], view, HOVER_STROKE_PX))
  expect(bandSpan(hover?.getAttribute('d') || '').every(span => span === 1)).toBe(true)
  expect(HOVER_BLUE).toBe(SELECTION_BLUE)
  expect(hover?.querySelector('[data-testid^="resize-"]')).toBeNull()
  expect(hover?.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  await act(async () => pointer('pointermove', 60, 55))
  await flush()
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')).toBeNull()
})

test('a drag marquee selects the intersected layer and Shift adds the other', async () => {
  const left = node('rectangle', 40, 40, 50, 40)
  const right = node('rectangle', 200, 40, 60, 40)
  const before = await render([left, right])
  await marquee([180, 20], [280, 100])
  expect(mount.querySelector('[data-testid="canvas-marquee"]')).toBeNull()
  expect(editor.state.selection).toEqual([right.id])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.select([left.id]))
  await act(async () => pointer('pointerdown', 190, 30, { shiftKey: true }))
  await act(async () => pointer('pointermove', 270, 90, { shiftKey: true }))
  await flush()
  const band = mount.querySelector('[data-testid="canvas-marquee"]')
  expect(band?.getAttribute('fill')).toBe(MARQUEE_FILL)
  expect(band?.getAttribute('stroke')).toBe('none')
  const border = mount.querySelector('[data-testid="canvas-marquee-border"]')
  expect(border?.getAttribute('fill')).toBe(SELECTION_BLUE)
  expect(border?.getAttribute('stroke')).toBe('none')
  expect(border?.getAttribute('d')).toBe(crispOutlinePath(
    [{ x: 190, y: 30 }, { x: 270, y: 30 }, { x: 270, y: 90 }, { x: 190, y: 90 }], view, SELECTION_UNION_STROKE_PX))
  expect(bandSpan(border?.getAttribute('d') || '').every(span => span === 1)).toBe(true)
  await act(async () => pointer('pointerup', 270, 90, { shiftKey: true }))
  expect(editor.state.selection.slice().sort()).toEqual([left.id, right.id].sort())
  // Two pixels touches the right layer's edge. Under the drag threshold this stays a click.
  await marquee([198, 50], [200, 51])
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc).toBe(before)
})

test('Alt draws red gap lines to the hovered layer, not through the selection', async () => {
  const back = node('rectangle', 0, 0, 400, 300)
  const selected = node('rectangle', 40, 40, 50, 40)
  const sibling = node('rectangle', 140, 40, 40, 40)
  await render([back, selected, sibling])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 60, 55, { altKey: true }))
  await flush()
  expect(mount.querySelector('[data-testid="canvas-measurement"]')).toBeNull()
  await act(async () => pointer('pointermove', 160, 55, { altKey: true }))
  await flush()
  const lines = [...mount.querySelectorAll('[data-testid="canvas-measurement"]')]
  expect(lines.length).toBeGreaterThan(0)
  expect(lines.every(line => line.querySelector('line')?.getAttribute('stroke') === SPACING_RED)).toBe(true)
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')).toBeNull()
  const pills = lines.flatMap(line => [...line.querySelectorAll('[data-pill="measure"]')].map(node => node.textContent))
  expect(pills).toEqual(['50'])
  await act(async () => key('Alt', { altKey: false }, 'keyup'))
  expect(mount.querySelector('[data-testid="canvas-measurement"]')).toBeNull()
})

test('Sketch Control+Option measures the first cap above text and the last baseline below it', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const above = node('rectangle', 100, 80, 40, 20)
  const below = node('rectangle', 100, 340, 40, 20)
  const text = node('text', 100, 150, 120, 110)
  const shape = node('rectangle', 150, 40, 40, 24)
  text.text = 'H\nH'
  text.fontSize = 20
  text.textStyle = { ...defaultTextStyle(), verticalAlign: 'center' }
  await render([above, below, text, shape], undefined, 20)
  const before = editor.authoredDocument, revision = editor.state.version
  const actual = editor.state.doc.nodes[text.id]
  const { glyphs } = kernelTextLayout(actual)
  const cap = 150 + glyphs[0].y - 14.66 // Noto Sans SC cap height at 20 px.
  const baseline = 150 + glyphs[1].y
  const hover = async (x: number, y: number, ctrlKey = false) => {
    await act(async () => pointer('pointermove', x, y, { altKey: true, ctrlKey }))
    await flush()
  }
  const gap = () => {
    const line = mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')!
    return ['y1','y2'].map(a => Number(line.getAttribute(a)))
  }
  const ctrl = async (pressed: boolean) => {
    await act(async () => key('Control', { altKey: true, ctrlKey: pressed }, pressed ? 'keydown' : 'keyup'))
  }

  await act(async () => editor.select([above.id]))
  await hover(110, 170)
  expect(gap()).toEqual([100, 150])
  await ctrl(true)
  expect(gap()[1]).toBeCloseTo(cap, 9)
  await ctrl(false)
  expect(gap()).toEqual([100, 150])

  await act(async () => editor.select([below.id]))
  await hover(110, 170)
  expect(gap()).toEqual([150 + actual.height, 340])
  await hover(110, 170, true)
  expect(gap()[0]).toBeCloseTo(baseline, 9)

  await hover(160, 50)
  const plainShape = gap()
  await ctrl(true)
  expect(gap()).toEqual(plainShape)
  await act(async () => interfacePreference.set({ uiMode: 'figma' }))
  await hover(110, 170, true)
  expect(gap()).toEqual([150 + actual.height, 340])
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)
})

test('Sketch Control+Option text cap and baseline metrics survive a rotated frame', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 0, 0, 400, 400)
  const turn = Math.SQRT1_2
  frame.transform = [turn, turn, -turn, turn, 120, 80]
  const above = node('rectangle', 80, 40, 60, 20)
  const below = node('rectangle', 80, 300, 60, 20)
  const text = node('text', 80, 110, 150, 110)
  text.text = 'H\nH'
  text.fontSize = 20
  text.textStyle = { ...defaultTextStyle(), verticalAlign: 'center' }
  frame.children = [above.id, text.id, below.id]
  await render([frame, above, text, below], [frame.id], 20)
  const actual = editor.state.doc.nodes[text.id]
  const metrics = kernelTextVerticalMeasurement(actual, editor.state.doc.fonts)
  expect(metrics?.capY).not.toBeNull()
  if (!metrics || metrics.capY === null) throw new Error('text metrics unavailable')
  const capY = 110 + metrics.capY
  const baselineY = 110 + metrics.baselineY
  const hoverLocal = async (x: number, y: number, ctrlKey = false) => {
    const p = apply(frame.transform, { x, y })
    await act(async () => pointer('pointermove', p.x, p.y, { altKey: true, ctrlKey }))
    await flush()
  }
  const distance = () => Number(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')?.getAttribute('data-distance'))
  const ctrl = async (pressed: boolean) => {
    await act(async () => key('Control', { altKey: true, ctrlKey: pressed }, pressed ? 'keydown' : 'keyup'))
  }
  await act(async () => editor.select([above.id]))
  await hoverLocal(110, 150)
  expect(distance()).toBeCloseTo(50, 6)
  await ctrl(true)
  expect(distance()).toBeCloseTo(capY - 60, 6)
  await ctrl(false)
  expect(distance()).toBeCloseTo(50, 6)

  await act(async () => editor.select([below.id]))
  await hoverLocal(110, 150)
  expect(distance()).toBeCloseTo(80, 6)
  await hoverLocal(110, 150, true)
  expect(distance()).toBeCloseTo(300 - baselineY, 6)

  await act(async () => editor.select([text.id]))
  await hoverLocal(110, 50, true)
  expect(distance()).toBeCloseTo(capY - 60, 6)
})

test('Alt inside an empty frame reports the four paddings around the selection', async () => {
  const frame = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 40, 50, 50, 40)
  frame.children = [child.id]
  await render([frame, child], [frame.id])
  await act(async () => editor.select([child.id]))
  await act(async () => pointer('pointermove', 200, 100, { altKey: true }))
  await flush()
  const distances = [...mount.querySelectorAll('[data-testid="canvas-measurement"] text')].map(node => node.textContent).sort()
  expect(distances).toEqual(['110', '210', '40', '50'])
})

test('an empty canvas has no selection blue, and a hover is an outline only', async () => {
  const target = node('rectangle', 80, 60, 60, 47)
  await render([target])
  await act(async () => pointer('pointermove', 20, 20))
  await flush()
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount.querySelector(`[stroke="${SELECTION_BLUE}"]`)).toBeNull()
  await act(async () => pointer('pointermove', 100, 80))
  await flush()
  const hover = mount.querySelector('[data-testid="canvas-hover-outline"]')
  expect(hover?.getAttribute('data-node-id')).toBe(target.id)
  expect(hover?.getAttribute('fill')).toBe(SELECTION_BLUE)
  expect(hover?.getAttribute('stroke')).toBe('none')
  expect(bandSpan(hover?.getAttribute('d') || '').every(span => span === 1)).toBe(true)
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
})

test('a 60 by 47 selection shows that size pill, and a three-layer marquee shows Mixed X and Y', async () => {
  interfacePreference.set({ locale: 'en' })
  const a = node('rectangle', 40, 40, 60, 47)
  const b = node('rectangle', 140, 110, 40, 28)
  const c = node('rectangle', 230, 70, 36, 22)
  const doc = blank('Mac chrome')
  doc.nodes = Object.fromEntries([a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [a.id, b.id, c.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  await act(async () => {
    root.render(<><Canvas editor={editor} /><Inspector editor={editor} /></>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => editor.select([a.id]))
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent).toBe('60 × 47')
  expect(mount.querySelectorAll('[data-testid^="resize-"]').length).toBeGreaterThanOrEqual(4)
  await act(async () => pointer('pointerdown', 20, 20))
  await act(async () => pointer('pointermove', 280, 160))
  await flush()
  const band = mount.querySelector('[data-testid="canvas-marquee"]')
  expect(band?.getAttribute('fill')).toBe(MARQUEE_FILL)
  expect(band?.getAttribute('stroke')).toBe('none')
  const border = mount.querySelector('[data-testid="canvas-marquee-border"]')
  expect(border?.getAttribute('fill')).toBe(SELECTION_BLUE)
  expect(bandSpan(border?.getAttribute('d') || '').every(span => span === 1)).toBe(true)
  const preview = mount.querySelector('[data-testid="canvas-marquee-selection"]')
  expect(preview?.querySelectorAll('[data-testid="canvas-selection-member"]')).toHaveLength(3)
  expect(preview?.querySelectorAll('[data-testid^="resize-"]')).toHaveLength(4)
  expect(preview?.querySelector('[data-testid="canvas-selection-size"]')?.textContent).toBeTruthy()
  expect(editor.state.selection).toEqual([])
  await act(async () => pointer('pointerup', 280, 160))
  expect(editor.state.selection).toHaveLength(3)
  const nodes = editor.state.selection.map(id => editor.state.doc.nodes[id])
  expect(commonValue(nodes.map(item => selectionMetric(item, 'x', editor.state.doc)))).toBeUndefined()
  expect(commonValue(nodes.map(item => selectionMetric(item, 'y', editor.state.doc)))).toBeUndefined()
  expect(mount.querySelector<HTMLInputElement>('input[aria-label="X"]')?.placeholder).toBe('Mixed')
  expect(mount.querySelector<HTMLInputElement>('input[aria-label="Y"]')?.placeholder).toBe('Mixed')
  expect(editor.canUndo).toBe(false)
})

test('a one-pixel gap shows a 1 at each end of the seam without interior shape dimensions', async () => {
  const selected = node('rectangle', 40, 40, 20, 20)
  const neighbor = node('rectangle', 61, 40, 20, 20)
  await render([selected, neighbor])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 70, 50, { altKey: true }))
  await flush()
  const guide = mount.querySelector('[data-testid="canvas-measurement"]')
  const pills = [...(guide?.querySelectorAll('[data-pill="measure"]') ?? [])].map(node => node.textContent).sort()
  expect(pills).toEqual(['1', '1'])
  // Disjoint siblings show only the outer seam gap; no interior shape box dimension.
  expect(guide?.querySelector('[data-measure="box"]')).toBeNull()
  expect(guide?.querySelector('[data-measure="gap"]')?.getAttribute('stroke')).toBe(SPACING_RED)
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent).toBe('20 × 20')
})

function polygonPoints(selector: string) {
  const node = mount.querySelector(selector)
  expect(node).not.toBeNull()
  return node!.getAttribute('points')!.trim().split(/\s+/).map(pair => {
    const [x, y] = pair.split(',').map(Number)
    return { x, y }
  })
}

test('an ordinary shape has no name label, and a stale group hover uses child bounds', async () => {
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = '画板'
  const rect = node('rectangle', 40, 50, 120, 80)
  rect.name = '按钮'
  frame.children = [rect.id]
  await render([frame, rect], [frame.id])
  await act(async () => editor.select([rect.id]))
  expect(mount.querySelector('[data-testid="canvas-selection-name"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent).toBe('120 × 80')
  const title = mount.querySelector('[data-frame-title]')
  expect(title?.textContent).toBe('画板')
  expect(title?.getAttribute('fill')).not.toBe(SELECTION_BLUE)
  await act(async () => editor.select([frame.id]))
  expect(mount.querySelector('[data-testid="canvas-selection-name"]')).toBeNull()
  expect(mount.querySelector('[data-frame-title]')?.getAttribute('fill')).toBe(SELECTION_BLUE)

  const child = node('rectangle', 30, 40, 80, 50)
  const group = node('group', 10, 20, 4, 4)
  group.children = [child.id]
  await render([group, child], [group.id])
  await act(async () => editor.hoverLayer(group.id, 'layers'))
  const hover = mount.querySelector('[data-testid="canvas-hover-outline"]')
  expect(hover?.getAttribute('data-node-id')).toBe(group.id)
  expect(hover?.getAttribute('data-hover-container')).toBe('group')
  expect(hover?.getAttribute('fill')).toBe('none')
  expect(hover?.getAttribute('stroke')).toBe(SELECTION_BLUE)
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  expect(hover?.getAttribute('points')).toBe('40,60 120,60 120,110 40,110')
})

test('same-rotation multi-select draws that oriented box, and mixed rotations stay page aligned', async () => {
  const first = node('rectangle', 0, 0, 100, 40)
  const second = node('rectangle', 160, 0, 100, 40)
  first.transform = multiply(translate(0, 0), rotate(30))
  second.transform = multiply(translate(160, 0), rotate(30))
  await render([first, second])
  await act(async () => editor.select([first.id, second.id]))
  const outline = polygonPoints('[data-testid="canvas-selection-outline"]')
  const entries = scene(editor.state.doc, editor.state.page).filter(entry => entry.id === first.id || entry.id === second.id)
  const shared = sharedRotationFrame(entries.map(entry => ({
    matrix: entry.matrix,
    corners: selectionMemberCorners(editor.state.doc, entry.id, entry.matrix)!,
  })))
  expect(shared).not.toBeNull()
  shared!.corners.forEach((corner, index) => {
    expect(outline[index].x).toBeCloseTo(corner.x, 5)
    expect(outline[index].y).toBeCloseTo(corner.y, 5)
  })
  expect(outline[0].y).not.toBeCloseTo(0, 1)
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('data-selection-role')).toBe('union')
  expect(mount.querySelectorAll('[data-testid="canvas-selection-member"]')).toHaveLength(2)
  expect(mount.querySelector('[data-testid="canvas-selection-member"]')?.getAttribute('shape-rendering')).toBe('crispEdges')
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()
  const turned = Math.atan2(outline[1].y - outline[0].y, outline[1].x - outline[0].x) * 180 / Math.PI
  expect(turned).toBeCloseTo(30, 4)
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent).toBe('238.56 × 120')
  const member = polygonPoints('[data-testid="canvas-selection-member"]')
  const memberCorners = selectionMemberCorners(editor.state.doc, first.id, entries.find(entry => entry.id === first.id)!.matrix)!
  memberCorners.forEach((corner, index) => {
    expect(member[index].x).toBeCloseTo(corner.x, 5)
    expect(member[index].y).toBeCloseTo(corner.y, 5)
  })

  const axisA = node('rectangle', 10, 20, 30, 40)
  const axisB = node('rectangle', 80, 50, 20, 10)
  await render([axisA, axisB])
  await act(async () => editor.select([axisA.id, axisB.id]))
  const straight = polygonPoints('[data-testid="canvas-selection-outline"]')
  const union = unionBounds(scene(editor.state.doc, editor.state.page).map(entry => entry.bounds))
  boxPoints(union).forEach((corner, index) => {
    expect(straight[index].x).toBeCloseTo(corner.x, 5)
    expect(straight[index].y).toBeCloseTo(corner.y, 5)
  })

  second.transform = multiply(translate(160, 0), rotate(12))
  await render([first, second])
  await act(async () => editor.select([first.id, second.id]))
  const mixed = polygonPoints('[data-testid="canvas-selection-outline"]')
  const mixedBox = unionBounds(scene(editor.state.doc, editor.state.page)
    .filter(entry => entry.id === first.id || entry.id === second.id).map(entry => entry.bounds))
  boxPoints(mixedBox).forEach((corner, index) => {
    expect(mixed[index].x).toBeCloseTo(corner.x, 5)
    expect(mixed[index].y).toBeCloseTo(corner.y, 5)
  })
})

test('group click, empty arrow panning, and Space panning preserve the document', async () => {
  const group = node('group', 40, 40, 160, 80)
  const child = node('rectangle', 10, 10, 30, 30)
  group.children = [child.id]
  const before = await render([group, child], [group.id])
  await act(async () => pointer('pointerdown', 60, 60))
  await act(async () => pointer('pointerup', 60, 60))
  expect(editor.state.selection).toEqual([group.id])
  expect(editor.state.doc).toBe(before)
  await act(async () => editor.select([]))
  const view = editor.state.view
  await act(async () => { key('ArrowRight'); key('ArrowDown', { shiftKey: true }) })
  const arrowPan = { ...view, x: view.x - 10, y: view.y - 100 }
  expect(editor.state.view).toEqual(arrowPan)
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc).toBe(before)
  await act(async () => editor.select([child.id]))
  await act(async () => key(' ', { code: 'Space' }))
  await act(async () => pointer('pointerdown', 60, 60))
  await act(async () => pointer('pointermove', 100, 90))
  await act(async () => pointer('pointerup', 100, 90))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  expect(editor.state.doc.nodes[child.id].transform).toEqual(before.nodes[child.id].transform)
  expect(editor.state.view).toEqual({ ...arrowPan, x: arrowPan.x + 40, y: arrowPan.y + 30 })
  expect(editor.canUndo).toBe(false)
})

const measurePills = () => [...mount.querySelectorAll('[data-testid="canvas-measurement"] [data-pill="measure"]')].map(node => node.textContent).sort()

test('#5186 Option hover measures touching siblings with zero feedback and outlines', async () => {
  const selected = node('rectangle', 40, 40, 50, 40)
  const sibling = node('rectangle', 90, 40, 40, 40)
  await render([selected, sibling])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 110, 55, { altKey: true }))
  await flush()
  const guides = mount.querySelector('[data-testid="canvas-measurement"]')!
  expect(guides).not.toBeNull()
  expect(guides.querySelectorAll('[data-measure="box"]').length).toBeGreaterThan(0)
  expect(guides.querySelector('[data-measure="gap"]')?.getAttribute('data-distance')).toBe('0')
  expect(measurePills()).toEqual(['0', '0'])
})

test('#5186 Option hover measures a rotated multi-selection in the parent local axes', async () => {
  const frame = node('frame', 0, 0, 400, 300)
  const turn = Math.SQRT1_2
  frame.transform = [turn, turn, -turn, turn, 100, 100]
  const first = node('rectangle', 40, 40, 40, 40)
  const second = node('rectangle', 80, 80, 40, 40)
  frame.children = [first.id, second.id]
  await render([frame, first, second], [frame.id])
  await act(async () => editor.select([first.id, second.id]))
  const point = apply(frame.transform, { x: 300, y: 200 })
  await act(async () => pointer('pointermove', point.x, point.y, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual(['180', '280', '40', '40'])
})

test('Option hover on a partial overlap shows the matching-edge numbers', async () => {
  const selected = node('rectangle', 40, 40, 80, 40)
  const other = node('rectangle', 80, 50, 80, 40)
  await render([selected, other])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 100, 60, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual(['10', '10', '40', '40'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')?.getAttribute('stroke')).toBe(SPACING_RED)
})

test('Dev Mode hover shows spacing without Option, and Shift D turns it off', async () => {
  const selected = node('rectangle', 40, 40, 50, 40)
  const sibling = node('rectangle', 140, 40, 40, 40)
  await render([selected, sibling])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 160, 55))
  await flush()
  expect(mount.querySelector('[data-testid="canvas-measurement"]')).toBeNull()
  await act(async () => {
    key('D', { shiftKey: true, code: 'KeyD' })
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  expect(host().getAttribute('data-dev-mode')).toBe('on')
  await flush()
  expect(measurePills()).toEqual(['50'])
  await act(async () => {
    key('D', { shiftKey: true, code: 'KeyD' })
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  expect(host().getAttribute('data-dev-mode')).toBe('off')
  await flush()
  expect(mount.querySelector('[data-testid="canvas-measurement"]')).toBeNull()
})

test('Dev Mode measures a nested layer while the pointer stays over a selected group', async () => {
  const group = node('group', 40, 40, 120, 100)
  const child = node('rectangle', 10, 15, 50, 30)
  const other = node('rectangle', 90, 60, 30, 30)
  group.children = [child.id, other.id]
  await render([group, child, other], [group.id])
  await act(async () => editor.select([group.id]))
  const before = editor.authoredDocument
  await act(async () => pointer('pointermove', 65, 65))
  await flush()
  expect(editor.state.hover).toBe(group.id)
  expect(measurePills()).toEqual([])
  await act(async () => {
    key('D', { shiftKey: true, code: 'KeyD' })
    await new Promise(resolve => setTimeout(resolve, 40))
    pointer('pointermove', 65, 65)
  })
  await flush()
  expect(editor.state.hover).toBe(child.id)
  expect(measurePills()).toEqual(expect.arrayContaining(['45', '60']))
  expect(editor.state.selection).toEqual([group.id])
  expect(editor.authoredDocument).toBe(before)
  await act(async () => {
    key('D', { shiftKey: true, code: 'KeyD' })
    await new Promise(resolve => setTimeout(resolve, 40))
    pointer('pointermove', 65, 65)
  })
  await flush()
  expect(editor.state.hover).toBe(group.id)
  expect(measurePills()).toEqual([])
})

test('keyboard pick keeps the original selection and Option measures to the highlight', async () => {
  const first = node('rectangle', 40, 40, 50, 40)
  const second = node('rectangle', 140, 40, 40, 40)
  await render([first, second])
  await act(async () => editor.select([first.id]))
  await act(async () => key(' ', { code: 'Space', altKey: true }))
  await act(async () => key('Tab'))
  await act(async () => key('Tab'))
  expect(editor.state.selection).toEqual([first.id])
  expect(mount.querySelector('[data-testid="keyboard-pick-outline"]')?.getAttribute('stroke')).toBe(KEYBOARD_SELECTION_PINK)
  await act(async () => key('Alt', { altKey: true }))
  expect(measurePills()).toEqual(['50'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')?.getAttribute('shape-rendering')).toBe('crispEdges')
  expect(editor.state.selection).toEqual([first.id])
})

test('keyboard pick outlines the same curve extrema as hover and multi-selection', async () => {
  const fixture = figmaFixture('curve')
  const curve = Object.values(fixture.nodes).find(node => node.kind === 'vector')!
  await render([curve], [curve.id], fixture.schemaVersion)
  await act(async () => key(' ', { code: 'Space', altKey: true }))
  await act(async () => key('Tab'))
  const outline = mount.querySelector('[data-testid="keyboard-pick-outline"]')
  expect(outline?.getAttribute('shape-rendering')).toBe('crispEdges')
  expect(polygonPoints('[data-testid="keyboard-pick-outline"]')).toEqual([
    { x: 8, y: 8 }, { x: 108, y: 8 }, { x: 108, y: 83 }, { x: 8, y: 83 },
  ])
  expect(editor.state.selection).toEqual([])
})

test('Space repeats the distance under the pointer', async () => {
  const selected = node('rectangle', 40, 40, 50, 40)
  const sibling = node('rectangle', 140, 40, 40, 40)
  await render([selected, sibling])
  await act(async () => editor.select([selected.id]))
  await act(async () => pointer('pointermove', 160, 55, { altKey: true }))
  await flush()
  await act(async () => pointer('pointermove', 115, 60, { altKey: true }))
  await flush()
  await act(async () => key(' ', { code: 'Space' }))
  expect(mount.querySelector('[data-testid="measurement-announcement"]')?.textContent).toBe('50')
  expect(host().classList.contains('canvas-space-held')).toBe(false)
})

test('Option Space repeats the keyboard pick measurement in the same live region', async () => {
  const first = node('rectangle', 40, 40, 50, 40)
  const second = node('rectangle', 140, 40, 40, 40)
  await render([first, second])
  await act(async () => editor.select([first.id]))
  await act(async () => key(' ', { code: 'Space', altKey: true }))
  await act(async () => key('Tab'))
  await act(async () => key('Tab'))
  await act(async () => pointer('pointermove', 115, 60, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual(expect.arrayContaining(['50']))
  const status = () => mount.querySelector('[data-testid="measurement-announcement"]')
  const liveRegion = status()!
  const repeat = () => act(async () => key('\u00a0', { code: 'Space', altKey: true }))
  await repeat()
  expect(liveRegion.textContent).toBe('50')
  expect(status()).toBe(liveRegion)
  expect(liveRegion.getAttribute('aria-atomic')).toBe('true')
  const previous = liveRegion.firstChild
  await repeat()
  expect(status()).toBe(liveRegion)
  expect(liveRegion.firstChild).not.toBe(previous)
  expect(liveRegion.textContent).toBe('50')
  expect(mount.querySelector('[data-testid="keyboard-pick-outline"]')).not.toBeNull()
  expect(editor.state.selection).toEqual([first.id])
})

test('moving outside the measured gap clears the hover measurement', async () => {
  const first = node('rectangle', 40, 40, 50, 40)
  const second = node('rectangle', 140, 40, 40, 40)
  await render([first, second])
  await act(async () => editor.select([first.id]))
  await act(async () => pointer('pointermove', 160, 55, { altKey: true }))
  await flush()
  expect(measurePills()).toContain('50')
  await act(async () => pointer('pointermove', 115, 150, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual([])
})

test('Option Space still opens keyboard selection when the pointer is on a hover measurement', async () => {
  const first = node('rectangle', 40, 40, 50, 40)
  const second = node('rectangle', 140, 40, 40, 40)
  await render([first, second])
  await act(async () => editor.select([first.id]))
  await act(async () => pointer('pointermove', 160, 55, { altKey: true }))
  await flush()
  await act(async () => pointer('pointermove', 115, 60, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual(expect.arrayContaining(['50']))
  await act(async () => key('\u00a0', { code: 'Space', altKey: true }))
  expect(mount.querySelector('[data-testid="keyboard-selection-cursor"]')).not.toBeNull()
  expect(editor.state.selection).toEqual([first.id])
  await act(async () => key('\u00a0', { code: 'Space', altKey: true }))
  expect(mount.querySelector('[data-testid="keyboard-pick-outline"]')).not.toBeNull()
  expect(editor.state.selection).toEqual([first.id])
})

test('Windows Control Space switches into pick select and Option measures the highlight', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  const first = node('rectangle', 40, 40, 50, 40)
  const second = node('rectangle', 140, 40, 40, 40)
  await render([first, second])
  await act(async () => editor.select([first.id]))
  await act(async () => key(' ', { code: 'Space', ctrlKey: true }))
  expect(mount.querySelector('[data-testid="keyboard-selection-cursor"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="keyboard-pick-outline"]')).toBeNull()
  await act(async () => key(' ', { code: 'Space', ctrlKey: true }))
  expect(mount.querySelector('[data-testid="keyboard-pick-outline"]')).not.toBeNull()
  await act(async () => key('Tab'))
  await act(async () => key('Alt', { altKey: true }))
  expect(measurePills()).toEqual(['50'])
  expect(editor.state.selection).toEqual([first.id])
})

test('Option hover on a ruler guide measures from the selection, and a second guide shows positions', async () => {
  const layer = node('rectangle', 40, 40, 50, 40)
  await render([layer])
  await act(async () => {
    editor.change('参考线', document => { document.pages[0].guides = [
      { id: 'g1', axis: 'x', position: 200 },
      { id: 'g2', axis: 'x', position: 260 },
    ] })
    editor.set({ rulers: true })
    editor.select([layer.id])
  })
  const hit = (id: string) => mount.querySelector(`[data-guide-id="${id}"] line[stroke="transparent"]`)!
  await act(async () => key('Alt', { altKey: true }))
  await act(async () => pointer('pointerover', 200, 60, {}, hit('g1')))
  expect(measurePills()).toEqual(['110'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')).not.toBeNull()
  await act(async () => pointer('pointerdown', 200, 60, {}, hit('g1')))
  await act(async () => pointer('pointerup', 200, 60, {}, hit('g1')))
  await act(async () => pointer('pointerover', 260, 70, {}, hit('g2')))
  expect(measurePills()).toEqual(['200', '260'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] line')).toBeNull()
})

function guideHit(id: string) {
  const line = mount.querySelector<SVGLineElement>(`[data-guide-id="${id}"] line[stroke="transparent"]`)
  if (!line) throw new Error(`missing guide ${id}`)
  const x1 = Number(line.getAttribute('x1')), y1 = Number(line.getAttribute('y1'))
  const x2 = Number(line.getAttribute('x2')), y2 = Number(line.getAttribute('y2'))
  return { line, x: (x1 + x2) / 2, y: (y1 + y2) / 2, x1, y1, x2, y2 }
}
async function hoverGuide(id: string) {
  const hit = guideHit(id)
  await act(async () => pointer('pointerover', hit.x, hit.y, {}, hit.line))
  return hit
}

test('Option hover measures a translated frame guide in page coordinates', async () => {
  const frame = node('frame', 100, 50, 200, 100)
  const layer = node('rectangle', 40, 40, 50, 40)
  await render([frame, layer])
  await act(async () => {
    editor.change('参考线', document => {
      document.nodes[frame.id].guides = [{ id: 'moved', axis: 'x', position: 30 }]
    })
    editor.set({ rulers: true })
    editor.select([layer.id])
  })
  const guide = guideHit('moved')
  expect(guide.x1).toBeCloseTo(130, 6)
  expect(guide.x2).toBeCloseTo(130, 6)
  await act(async () => key('Alt', { altKey: true }))
  await hoverGuide('moved')
  expect(measurePills()).toEqual(['40'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')).not.toBeNull()
})

test('Option hover measures the perpendicular gap to a rotated frame guide', async () => {
  const frame = node('frame', 0, 0, 100, 100)
  const turn = Math.SQRT1_2
  // The guide segment has to stay inside the canvas: a pointer release left of
  // x=20 removes the guide. Translation keeps the same x + y = 280 line.
  frame.transform = [turn, turn, -turn, turn, 200, 80]
  const layer = node('rectangle', 280, 80, 40, 20)
  await render([frame, layer])
  await act(async () => {
    editor.change('参考线', document => {
      document.nodes[frame.id].guides = [
        { id: 'tilt', axis: 'x', position: 0 },
        { id: 'beside', axis: 'x', position: 40 },
      ]
    })
    editor.set({ rulers: true })
    editor.select([layer.id])
  })
  const guide = guideHit('tilt')
  expect(Math.abs(guide.x2 - guide.x1)).toBeGreaterThan(1)
  expect(Math.abs(guide.y2 - guide.y1)).toBeGreaterThan(1)
  await act(async () => key('Alt', { altKey: true }))
  await hoverGuide('tilt')
  expect(measurePills()).toEqual(['56.57'])
  const gap = mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')!
  expect(gap).not.toBeNull()
  expect(Number(gap.getAttribute('data-distance'))).toBeCloseTo(40 * Math.SQRT2, 6)
  const dx = Number(gap.getAttribute('x2')) - Number(gap.getAttribute('x1'))
  const dy = Number(gap.getAttribute('y2')) - Number(gap.getAttribute('y1'))
  const gx = guide.x2 - guide.x1, gy = guide.y2 - guide.y1
  expect(Math.abs(dx * gx + dy * gy)).toBeLessThan(1e-6 * Math.hypot(dx, dy) * Math.hypot(gx, gy))
  await act(async () => pointer('pointerdown', guide.x, guide.y, {}, guide.line))
  await act(async () => pointer('pointerup', guide.x, guide.y, {}, guide.line))
  await hoverGuide('beside')
  expect(measurePills()).toEqual(['0', '40'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] line')).toBeNull()
})

test('a removed ruler guide stops contributing measurements beneath a stationary pointer', async () => {
  const layer = node('rectangle', 40, 40, 50, 40)
  await render([layer])
  await act(async () => {
    editor.change('添加参考线', design => { design.pages[0].guides = [{ id: 'removed', axis: 'x', position: 200 }] })
    editor.set({ rulers: true })
    editor.select([layer.id])
  })
  const guide = mount.querySelector('[data-guide-id="removed"] line[stroke="transparent"]')!
  await act(async () => key('Alt', { altKey: true }))
  await act(async () => pointer('pointerover', 200, 60, { altKey: true }, guide))
  expect(measurePills()).toEqual(['110'])
  await act(async () => editor.change('删除参考线', design => { design.pages[0].guides = [] }))
  expect(mount.querySelector('[data-guide-id="removed"]')).toBeNull()
  expect(measurePills()).toEqual([])
})

test('vector edit Option-hover measures between anchors', async () => {
  const shape = node('vector', 100, 100, 80, 40)
  shape.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 80, y: 40 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  await render([shape])
  await act(async () => { editor.select([shape.id]); editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a'] }) })
  await act(async () => key('Alt', { altKey: true }))
  const anchor = mount.querySelector('[data-vertex-id="b"]')!
  await act(async () => pointer('pointerover', 180, 140, {}, anchor))
  expect(measurePills()).toEqual(['40', '80'])
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-measure="gap"]')?.getAttribute('stroke')).toBe(SPACING_RED)
})

test.each([
  { snapPixels: true, x: 29, y: 16, numbers: ['16', '29'] },
  { snapPixels: false, x: 29.25, y: 15.625, numbers: ['15.63', '29.25'] },
])('Option previews and places the same vector anchor with pixel snap $snapPixels', async ({ snapPixels, x, y, numbers }) => {
  const shape = node('vector', 100, 100, 80, 40)
  shape.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 80, y: 40 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  await render([shape])
  await act(async () => {
    editor.select([shape.id])
    editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a'], snapPixels })
  })
  const before = editor.authoredDocument
  const position = [129.25, 115.625] as const
  await act(async () => pointer('pointermove', ...position, { altKey: true }))
  await flush()
  expect(measurePills()).toEqual(numbers)
  expect(mount.querySelector('[data-testid="canvas-measurement"] [data-dashed]')).not.toBeNull()
  await act(async () => pointer('pointerdown', ...position, { altKey: true }))
  await act(async () => pointer('pointerup', ...position, { altKey: true }))
  const network = editor.state.doc.nodes[shape.id].network!
  const id = editor.state.editingVertex
  expect(network.vertices.find(vertex => vertex.id === id)).toEqual({ id, x, y })
  expect(network.edges).toHaveLength(2)
  expect(network.edges[1]).toMatchObject({ from: 'a', to: id })
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
})

test('a closed ellipse shows one arc point on hover and three separated points after it opens', async () => {
  const ellipse = node('ellipse', 40, 50, 160, 100)
  await render([ellipse])
  await act(async () => editor.select([ellipse.id]))
  expect(mount.querySelector('[data-testid^="shape-arc"]')).toBeNull()
  await act(async () => pointer('pointermove', 120, 100))
  await flush()
  const closed = [...mount.querySelectorAll('[data-testid^="shape-arc"]')]
  expect(closed.map(handle => handle.getAttribute('data-testid'))).toEqual(['shape-arcSweep-handle'])
  expect(closed[0].getAttribute('stroke')).toBe(SELECTION_BLUE)
  expect(Number(closed[0].getAttribute('cx'))).toBeCloseTo(180, 4)
  expect(Number(closed[0].getAttribute('cy'))).toBeCloseTo(100, 4)
  await act(async () => pointer('pointerdown', 180, 100, {}, closed[0]))
  await act(async () => pointer('pointermove', 120, 40, {}, closed[0]))
  await flush()
  const opened = [...mount.querySelectorAll('[data-testid^="shape-arc"]')].map(handle => handle.getAttribute('data-testid'))
  expect(opened).toEqual(['shape-arcStart-handle', 'shape-arcSweep-handle', 'shape-arcInner-handle'])
  const points = ['shape-arcStart-handle', 'shape-arcSweep-handle', 'shape-arcInner-handle'].map(id => {
    const handle = mount.querySelector(`[data-testid="${id}"]`)!
    return { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) }
  })
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++)
    expect(Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y)).toBeGreaterThanOrEqual(14)
  expect(mount.querySelector('[data-testid="shape-parameter-readout"]')?.textContent).toMatch(/扫过|Sweep/)
  await act(async () => pointer('pointerup', 120, 40, {}, closed[0]))
})

test('polygon and star handles appear on hover and publish a live caption while dragging', async () => {
  const polygon = node('polygon', 40, 40, 100, 80)
  const star = node('star', 220, 40, 100, 100)
  await render([polygon, star])
  await act(async () => editor.select([polygon.id]))
  expect(mount.querySelector('[data-testid="shape-points-handle"]')).toBeNull()
  await act(async () => pointer('pointermove', 90, 80))
  await flush()
  const count = mount.querySelector('[data-testid="shape-points-handle"]')!
  expect(count).not.toBeNull()
  const x = Number(count.getAttribute('cx')), y = Number(count.getAttribute('cy'))
  await act(async () => pointer('pointerdown', x, y, {}, count))
  await act(async () => pointer('pointermove', x, y - 24, {}, count))
  await flush()
  expect(editor.state.doc.nodes[polygon.id].points).toBe(5)
  expect(mount.querySelector('[data-testid="shape-parameter-readout"]')?.textContent).toBe('数量 5')
  await act(async () => pointer('pointerup', x, y - 24, {}, count))
  await act(async () => editor.select([star.id]))
  expect(mount.querySelector('[data-testid="shape-innerRadius-handle"]')).toBeNull()
  await act(async () => pointer('pointermove', 270, 90))
  await flush()
  expect(mount.querySelector('[data-testid="shape-innerRadius-handle"]')?.getAttribute('stroke')).toBe(SELECTION_BLUE)
})

for (const [kind, innerRadius] of [['polygon', false], ['star', true]] as const) {
  test(`issue #1184: a ${kind} just drawn keeps its parameter handles while the tool stays armed`, async () => {
    interfacePreference.set({ figmaKeepToolSelected: true })
    await render([])
    await act(async () => editor.set({ tool: kind, selection: [] }))
    await act(async () => pointer('pointerdown', 100, 100))
    await act(async () => pointer('pointermove', 220, 180))
    await act(async () => pointer('pointerup', 220, 180))
    await flush()
    const id = editor.state.selection[0]
    expect(editor.state.doc.nodes[id]?.kind).toBe(kind)
    expect(editor.state.tool).toBe(kind)
    // No pointer move follows the creation: hover is not published under a
    // creation tool, and the handles must not wait for one.
    const count = mount.querySelector<SVGCircleElement>('[data-testid="shape-points-handle"]')
    expect(count).not.toBeNull()
    if (innerRadius) expect(mount.querySelector('[data-testid="shape-innerRadius-handle"]')).not.toBeNull()
    else expect(mount.querySelector('[data-testid="shape-innerRadius-handle"]')).toBeNull()
    expect(mount.querySelectorAll('[data-testid="shape-cornerRadius-handle"]').length).toBe(1)

    // The handle is the live one: dragging it edits the shape that was just drawn.
    const before = editor.state.doc.nodes[id].points
    const x = Number(count!.getAttribute('cx')), y = Number(count!.getAttribute('cy'))
    await act(async () => pointer('pointerdown', x, y, {}, count!))
    await act(async () => pointer('pointermove', x, y - 24, {}, count!))
    await flush()
    expect(editor.state.doc.nodes[id].points).not.toBe(before)
    await act(async () => pointer('pointerup', x, y - 24, {}, count!))

    // Back in the select tool the handles wait for the pointer again.
    await act(async () => editor.set({ tool: 'select' }))
    expect(mount.querySelector('[data-testid="shape-points-handle"]')).toBeNull()
    await act(async () => pointer('pointermove', 160, 140))
    await flush()
    expect(mount.querySelector('[data-testid="shape-points-handle"]')).not.toBeNull()
  })
}

test('#6134 Figma Keep Tool Selected keeps slice and text armed after creation; off restores Move', async () => {
  interfacePreference.set({ uiMode: 'figma', figmaKeepToolSelected: false })
  await render([])
  const dragCreate = async (tool: 'slice' | 'text', x: number, y: number) => {
    await act(async () => editor.set({ tool, selection: [] }))
    await act(async () => pointer('pointerdown', x, y))
    await act(async () => pointer('pointermove', x + 100, y + 60))
    await act(async () => pointer('pointerup', x + 100, y + 60))
    await flush()
  }
  await dragCreate('slice', 40, 40)
  expect(editor.state.doc.nodes[editor.state.selection[0]]?.kind).toBe('slice')
  expect(editor.state.tool).toBe('select')
  interfacePreference.set({ figmaKeepToolSelected: true })
  await dragCreate('slice', 180, 40)
  expect(editor.state.doc.nodes[editor.state.selection[0]]?.kind).toBe('slice')
  expect(editor.state.tool).toBe('slice')
  await dragCreate('text', 40, 160)
  expect(editor.state.doc.nodes[editor.state.selection[0]]?.kind).toBe('text')
  expect(editor.state.tool).toBe('text')
  interfacePreference.set({ figmaKeepToolSelected: false })
})

test('#6134 Figma Keep Tool Selected keeps pen armed after finishing a path', async () => {
  interfacePreference.set({ uiMode: 'figma', figmaKeepToolSelected: true })
  await render([])
  const click = async (x: number, y: number) => {
    await act(async () => pointer('pointerdown', x, y))
    await act(async () => pointer('pointerup', x, y))
  }
  await act(async () => editor.set({ tool: 'pen', selection: [] }))
  await click(100, 100); await click(220, 170)
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
  await act(async () => key('Enter'))
  await flush()
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  expect(editor.state.tool).toBe('pen')
  interfacePreference.set({ figmaKeepToolSelected: false })
})

test('sketch selection draws eight circular handles and a sketch-colored size chip', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const ellipse = node('ellipse', 40, 50, 120, 80)
  await render([ellipse])
  await act(async () => editor.select([ellipse.id]))
  const handles = [...mount.querySelectorAll('[data-testid^="resize-"]')].filter(item => /^resize-\d+$/.test(item.getAttribute('data-testid') || ''))
  expect(handles.map(handle => handle.getAttribute('data-testid'))).toEqual(['resize-0', 'resize-4', 'resize-1', 'resize-5', 'resize-2', 'resize-6', 'resize-3', 'resize-7'])
  expect(handles.every(handle => handle.tagName === 'circle' && handle.getAttribute('fill') === '#ffffff')).toBe(true)
  expect(mount.querySelector('[data-selection-resize-inset="4"]')?.getAttribute('fill')).toBe(SKETCH_SELECTION)
  expect(mount.querySelector('[data-testid="canvas-selection-size"] rect')?.getAttribute('style')).toContain(SKETCH_SELECTION)
  expect(mount.querySelector('[data-testid="shape-arcSweep-handle"]')).toBeNull()
  await act(async () => pointer('pointermove', 100, 90))
  await flush()
  expect(mount.querySelector('[data-testid="shape-arcSweep-handle"]')?.getAttribute('stroke')).toBe(SKETCH_SELECTION)
  expect(mount.querySelector('[data-testid="shape-arcStart-handle"]')).toBeNull()
  const edge = mount.querySelector('[data-testid="resize-5"]')!
  const ex = Number(edge.getAttribute('cx')), ey = Number(edge.getAttribute('cy'))
  await act(async () => pointer('pointerdown', ex, ey, {}, edge))
  await act(async () => pointer('pointermove', ex + 30, ey, {}, edge))
  await flush()
  expect(editor.state.doc.nodes[ellipse.id].width).toBeGreaterThan(120)
  expect(editor.state.doc.nodes[ellipse.id].height).toBeCloseTo(80, 4)
  await act(async () => pointer('pointerup', ex + 30, ey, {}, edge))
})
