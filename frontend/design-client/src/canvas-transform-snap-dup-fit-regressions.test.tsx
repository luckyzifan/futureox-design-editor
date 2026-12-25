// Mounted Canvas + Inspector + Editor regression suite covering #2773, #2774,
// #2784, #2785, #2786, #2787, #2789, #2790, #2791, and #2793.
// Only the render-device surface boundary is mocked; no real-GPU Electron claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument, type DesignNode, type Point } from './model'
import { apply, bounds, rotate, around, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { nudgePreference } from './nudge-preference'
import { selectionMetric } from './selection-properties'
import { selectionSizePillLayout } from './selection-size-label'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { transformOverlay } from './kernel/gpu/canvas-overlay'
import { fitSelectedBounds } from './canvas-camera'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { DesktopSession } from './desktop-session'

const surfaceViews = vi.hoisted(() => [] as Array<{ width: number; height: number; zoom: number }>)
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surfaceViews.push({ width: props.width, height: props.height, zoom: props.view.zoom })
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  return d
})
bootstrap.window.close()

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
let frameId: number
let viewportWidth = 1280
let viewportHeight = 660

beforeEach(() => {
  viewportWidth = 1280
  viewportHeight = 660
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => viewportWidth },
    clientHeight: { configurable: true, get: () => viewportHeight },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    left: 0, top: 0, right: viewportWidth, bottom: viewportHeight,
    width: viewportWidth, height: viewportHeight, x: 0, y: 0, toJSON() {},
  }))
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  nudgePreference.reset()
  shortcutPreference.set('figma-like')
  editor = new Editor(blank('Regressions'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: true, snapPixels: true })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const screen = (p: Point) => ({
  x: p.x * editor.state.view.zoom + editor.state.view.x,
  y: p.y * editor.state.view.zoom + editor.state.view.y,
})

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, {
    key: value,
    code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    bubbles: true, cancelable: true, ...options,
  })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, fn] of pending) fn(performance.now())
      for (let i = 0; i < 4; i++) await Promise.resolve()
    }
  })
}

async function at(type: string, p: Point, target?: Element, options: MouseEventInit = {}) {
  const s = screen(p)
  await act(async () => { pointer(type, s.x, s.y, options, target) })
  if (type === 'pointermove') await flushFrames()
}

function turn(p: Point, center: Point, cwDegrees: number): Point {
  const t = (cwDegrees * Math.PI) / 180
  const c = Math.cos(t), s = Math.sin(t)
  return {
    x: center.x + (p.x - center.x) * c - (p.y - center.y) * s,
    y: center.y + (p.x - center.x) * s + (p.y - center.y) * c,
  }
}

async function mountWorkspace(
  nodes: DesignNode[],
  roots = nodes.map(n => n.id),
  options: { uiMode?: 'figma' | 'sketch'; snap?: boolean; snapPixels?: boolean; withInspector?: boolean; view?: { x: number; y: number; zoom: number } } = {},
) {
  const uiMode = options.uiMode ?? 'figma'
  interfacePreference.set({ uiMode })
  shortcutPreference.set(uiMode === 'sketch' ? 'sketch-like' : 'figma-like')
  const doc = blank('QA Synthetic')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({
    view: options.view ?? { x: 0, y: 0, zoom: 1 },
    snap: options.snap ?? true,
    snapPixels: options.snapPixels ?? true,
  })
  const ui = options.withInspector
    ? <PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>
    : <Canvas editor={editor} />
  await act(async () => {
    root.render(ui)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

function buildQaScene() {
  const peach = node('rectangle', 189, 170, 126, 90)
  peach.name = 'Peach Back'
  peach.fills = [paint('#f4b49f')]

  const blue = node('rectangle', 160, 116, 136, 84)
  blue.name = 'QA Rotate'
  blue.fills = [paint('#4f8ef7')]

  const cyan = node('rectangle', 393, 141, 118, 70)
  cyan.name = 'Cyan Target'
  cyan.fills = [paint('#38c6d9')]

  const orangeGroup = node('group', 350, 295, 164, 106)
  orangeGroup.name = 'Orange Group'
  const orangeBg = node('rectangle', 0, 0, 164, 106)
  orangeBg.name = 'Orange Fill'
  orangeBg.fills = [paint('#f59e0b')]
  const purpleChild = node('rectangle', 16, 18, 103, 47)
  purpleChild.name = 'Purple Child'
  purpleChild.fills = [paint('#8b5cf6')]
  orangeGroup.children = [orangeBg.id, purpleChild.id]

  return { peach, blue, cyan, orangeGroup, orangeBg, purpleChild }
}

function inputValue(label: string) {
  const input = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  expect(input).not.toBeNull()
  return input!.value
}

async function typeField(label: string, value: string) {
  const input = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  expect(input).not.toBeNull()
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { key('Enter', {}, 'keydown', input) })
}

// ---------------------------------------------------------------------------
// #2773 — Figma rotation sign (CW = negative, CCW = positive; Sketch CW = positive)
// ---------------------------------------------------------------------------
test('#2773 Figma rotation sign is negative CW and positive CCW while Sketch stays positive CW', async () => {
  const { blue, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace([blue, orangeGroup, orangeBg, purpleChild], [blue.id, orangeGroup.id], {
    uiMode: 'figma', snap: false, snapPixels: false, withInspector: true,
  })
  await act(async () => editor.select([blue.id]))

  // 1. Figma CW drag (47.68° CW) -> negative display in Inspector and canvas tooltip.
  const center = { x: 160 + 136 / 2, y: 116 + 84 / 2 }
  const handle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const mid = turn(start, center, 47.68)
  const end = turn(start, center, 95.4)
  await at('pointerdown', start, handle)
  await at('pointermove', mid)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(-47.68, 1)
  expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent).toBe(`${inputValue('旋转 °')}°`)
  await at('pointermove', end)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(-95.4, 1)
  await at('pointerup', end)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(-95.4, 1)
  // Internal document metric remains clockwise-positive.
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(95.4, 1)
  await act(async () => editor.undo())
  expect(inputValue('旋转 °')).toBe('0')

  // 2. Typing -30 in Figma rotates 30° CW; typing 30 rotates 30° CCW.
  await typeField('旋转 °', '-30')
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(30, 6)
  expect(inputValue('旋转 °')).toBe('-30')
  await typeField('旋转 °', '30')
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(-30, 6)
  expect(inputValue('旋转 °')).toBe('30')
  await act(async () => editor.undo())
  await act(async () => editor.undo())

  // 3. Rotate 90° CW command keeps CW geometry and displays -90 in Figma.
  await act(async () => { await dispatchEditorCommand(editor, 'rotate-90-right') })
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(90, 6)
  expect(inputValue('旋转 °')).toBe('-90')
  await act(async () => editor.undo())

  // 4. Switch to Sketch mode: CW drag displays positive +40°, typing 30 rotates 30° CW.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  const skHandle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const skStart = { x: Number(skHandle.getAttribute('data-anchor-x')), y: Number(skHandle.getAttribute('data-anchor-y')) }
  const skEnd = turn(skStart, center, 40)
  await at('pointerdown', skStart, skHandle)
  await at('pointermove', skEnd)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(40, 1)
  await at('pointerup', skEnd)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(40, 1)
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(40, 1)
  await typeField('旋转 °', '30')
  expect(selectionMetric(editor.state.doc.nodes[blue.id], 'rotation', editor.state.doc)).toBeCloseTo(30, 6)
  expect(inputValue('旋转 °')).toBe('30')

  // 5. Group rotation in Figma mode also reports negative CW.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }); editor.select([orangeGroup.id]) })
  const gCenter = { x: 350 + 164 / 2, y: 295 + 106 / 2 }
  const gHandle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const gStart = { x: Number(gHandle.getAttribute('data-anchor-x')), y: Number(gHandle.getAttribute('data-anchor-y')) }
  const gEnd = turn(gStart, gCenter, 47.84)
  await at('pointerdown', gStart, gHandle)
  await at('pointermove', gEnd)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(-47.84, 1)
  await at('pointerup', gEnd)
  expect(Number(inputValue('旋转 °'))).toBeCloseTo(-47.84, 1)
})

// ---------------------------------------------------------------------------
// #2774 — Direct-drag another layer + ⌘Z restores BOTH position and prior selection
// ---------------------------------------------------------------------------
test('#2774 direct drag of unselected layer B restores both B position and prior selection [A] on undo', async () => {
  const a = node('rectangle', 60, 60, 100, 80)
  a.name = 'Layer A'
  const b = node('rectangle', 240, 60, 100, 80)
  b.name = 'Layer B'
  await mountWorkspace([a, b], [a.id, b.id], { uiMode: 'figma', snap: false, snapPixels: false })
  await act(async () => editor.select([a.id]))

  // Directly press & drag unselected B without first clicking B.
  await at('pointerdown', { x: 290, y: 100 })
  await at('pointermove', { x: 350, y: 140 })
  await at('pointerup', { x: 350, y: 140 })
  expect(editor.state.selection).toEqual([b.id])
  expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(300, 6)
  expect(editor.state.doc.nodes[b.id].transform[5]).toBeCloseTo(100, 6)

  // Single undo restores BOTH B's original position AND pre-drag selection [A].
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(240, 6)
  expect(editor.state.doc.nodes[b.id].transform[5]).toBeCloseTo(60, 6)
  expect(editor.state.selection).toEqual([a.id])

  // Redo restores moved B and [B] selection.
  await act(async () => editor.redo())
  expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(300, 6)
  expect(editor.state.selection).toEqual([b.id])

  // Clicking A without dragging selects [A] with no new history entry.
  const undoVersion = editor.state.version
  await at('pointerdown', { x: 110, y: 100 })
  await at('pointerup', { x: 110, y: 100 })
  expect(editor.state.selection).toEqual([a.id])
  expect(editor.state.version).toBe(undoVersion)

  // Starting from empty selection [], direct-dragging B then undoing restores [] selection.
  await act(async () => editor.select([]))
  await at('pointerdown', { x: 340, y: 130 })
  await at('pointermove', { x: 380, y: 150 })
  await at('pointerup', { x: 380, y: 150 })
  expect(editor.state.selection).toEqual([b.id])
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(300, 6)
  expect(editor.state.selection).toEqual([])
})

// ---------------------------------------------------------------------------
// #2784 — Sketch hides outline/handles/pill on move and hides 8 handles on rotate
// ---------------------------------------------------------------------------
test('#2784 Sketch hides selection outline and size pill during move and hides 8 resize handles during rotation', async () => {
  const { blue, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace([blue, orangeGroup, orangeBg, purpleChild], [blue.id, orangeGroup.id], {
    uiMode: 'sketch', snap: false, snapPixels: false,
  })
  await act(async () => editor.select([blue.id]))
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()

  // 1. Sketch move drag hides outline, handles, and W×H pill; pointerup restores outline & handles.
  await at('pointerdown', { x: 228, y: 158 })
  await at('pointermove', { x: 268, y: 188 })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()
  await at('pointerup', { x: 268, y: 188 })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()

  // 2. Sketch rotation drag hides all 8 resize handles & W×H pill while keeping outline & angle feedback.
  const center = { x: 200 + 136 / 2, y: 146 + 84 / 2 }
  const handle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const rotated = turn(start, center, 40)
  await at('pointerdown', start, handle)
  await at('pointermove', rotated)
  for (let i = 0; i < 8; i++) expect(mount.querySelector(`[data-testid="resize-${i}"]`)).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-source-size"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-feedback"]')).not.toBeNull()
  expect(
    mount.querySelector('[data-testid="canvas-selection-outline"]') ||
    mount.querySelector('[data-testid="rotation-source-preview"]'),
  ).not.toBeNull()
  await act(async () => { key('Escape') })
  expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()

  // 3. Same for a Group in Sketch mode.
  await act(async () => editor.select([orangeGroup.id]))
  const gCenter = { x: 350 + 164 / 2, y: 295 + 106 / 2 }
  await at('pointerdown', gCenter)
  await at('pointermove', { x: gCenter.x + 25, y: gCenter.y + 15 })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas-selection-size"]')).toBeNull()
  await act(async () => { key('Escape') })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()
})

// ---------------------------------------------------------------------------
// #2785 — Sketch drag smart guides ignore sibling group children & show pink distances
// ---------------------------------------------------------------------------
test('#2785 Sketch drag skips sibling group child snap and renders pink 125 / 133 spacing readouts while Figma keeps child snap', async () => {
  // This case observes document previews. Keep the 150ms retained SVG
  // warm-up deterministic even on a heavily loaded test machine.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { peach, blue, cyan, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace(
    [peach, blue, cyan, orangeGroup, orangeBg, purpleChild],
    [peach.id, blue.id, cyan.id, orangeGroup.id],
    { uiMode: 'sketch', snap: true, snapPixels: true },
  )
  await act(async () => editor.select([cyan.id]))
  const origin = { x: 393 + 118 / 2, y: 141 + 70 / 2 }

  // Mid-drag (+27.5, +16): Sketch snaps Y to blue center (158), keeps X at 421 (not 417.5 purple child), shows pink 125.
  await at('pointerdown', origin)
  await at('pointermove', { x: origin.x + 27.5, y: origin.y + 16 })
  expect(editor.state.doc.nodes[cyan.id].transform[4]).toBeCloseTo(421, 5)
  expect(editor.state.doc.nodes[cyan.id].transform[5]).toBeCloseTo(158, 5)
  const midPills = [...mount.querySelectorAll('[data-testid^="canvas-distance-snap-pill-"]')].map(el => el.textContent)
  expect(midPills).toContain('125')
  const midRect = mount.querySelector<SVGElement>('[data-testid="canvas-distance-snap"] rect')
  expect(midRect?.style.fill).toMatch(/ed6996|rgb\(237,\s*105,\s*150\)/i)
  expect(mount.querySelector('[data-testid="canvas-distance-snap"] line')?.getAttribute('stroke')).toBe('#ed6996')

  // End-drag (+55, +32): Sketch snaps Y to peach top (170), X at 448, shows pink 133 readout.
  await at('pointermove', { x: origin.x + 55, y: origin.y + 32 })
  expect(editor.state.doc.nodes[cyan.id].transform[4]).toBeCloseTo(448, 5)
  expect(editor.state.doc.nodes[cyan.id].transform[5]).toBeCloseTo(170, 5)
  const endPills = [...mount.querySelectorAll('[data-testid^="canvas-distance-snap-pill-"]')].map(el => el.textContent)
  expect(endPills).toContain('133')

  await at('pointerup', { x: origin.x + 55, y: origin.y + 32 })
  expect(editor.state.doc.nodes[cyan.id].transform[4]).toBeCloseTo(448, 5)
  expect(editor.state.doc.nodes[cyan.id].transform[5]).toBeCloseTo(170, 5)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[cyan.id].transform[4]).toBeCloseTo(393, 5)
  expect(editor.state.doc.nodes[cyan.id].transform[5]).toBeCloseTo(141, 5)

  // Figma mode preserves child-of-group snapping at mid-drag -> X snaps to purpleChild center 417.5.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await at('pointerdown', origin)
  await at('pointermove', { x: origin.x + 27.5, y: origin.y + 16 })
  expect(editor.state.doc.nodes[cyan.id].transform[4]).toBeCloseTo(417.5, 5)
  expect(editor.state.doc.nodes[cyan.id].transform[5]).toBeCloseTo(158, 5)
  await act(async () => { key('Escape') })
  expect(editor.state.doc.nodes[cyan.id].transform.slice(4)).toEqual([393, 141])
})

test('Sketch default page layout contributes snap targets only when revealed (#6061, #6372, #6374)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { peach, blue, cyan, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace([peach, blue, cyan, orangeGroup, orangeBg, purpleChild], [peach.id, blue.id, cyan.id, orangeGroup.id], { uiMode: 'sketch', snap: true, snapPixels: true })
  const origin = { x: 452, y: 176 }, target = { x: origin.x + 55, y: origin.y + 32 }
  await act(async () => editor.select([cyan.id]))
  await at('pointerdown', origin); await at('pointermove', target); await at('pointerup', target)
  expect(editor.state.doc.nodes[cyan.id].transform.slice(4)).toEqual([448, 170])
  await act(async () => editor.undo())
  await act(async () => editor.set({ showAuthoredLayout: true }))
  await at('pointerdown', origin); await at('pointermove', target); await at('pointerup', target)
  expect(editor.state.doc.nodes[cyan.id].transform.slice(4)).toEqual([452, 170])
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[cyan.id].transform.slice(4)).toEqual([393, 141])
})

test('#2785 warmed Figma drag snaps the visible SVG and commits the same position on release', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { peach, blue, cyan, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace(
    [peach, blue, cyan, orangeGroup, orangeBg, purpleChild],
    [peach.id, blue.id, cyan.id, orangeGroup.id],
    { uiMode: 'figma', snap: true, snapPixels: true },
  )
  await act(async () => editor.select([cyan.id]))
  await act(async () => { vi.advanceTimersByTime(200) })
  const before = editor.state.doc
  const origin = { x: 452, y: 176 }
  const target = { x: origin.x + 27.5, y: origin.y + 16 }
  await at('pointerdown', origin)
  await at('pointermove', target)
  const visible = host().querySelector<HTMLElement>('[data-testid="canvas-edit-preview"][data-direct-move="true"]')
  expect(visible?.style.visibility).toBe('visible')
  const shape = visible?.querySelector(`[data-edit-node="${cyan.id}"]`)
  expect(shape?.getAttribute('transform')).toBe('matrix(1 0 0 1 417.5 158)')
  expect(editor.state.doc).toBe(before)
  await at('pointerup', target)
  expect(editor.state.doc.nodes[cyan.id].transform.slice(4)).toEqual([417.5, 158])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

// ---------------------------------------------------------------------------
// #2786 — Dual-layout Inspector X/Y update live during rotation drag
// ---------------------------------------------------------------------------
for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#2786 ${uiMode} Inspector X/Y update live during held rotation drag for single layer and group`, async () => {
    const { blue, orangeGroup, orangeBg, purpleChild } = buildQaScene()
    await mountWorkspace(
      [blue, orangeGroup, orangeBg, purpleChild],
      [blue.id, orangeGroup.id],
      { uiMode, snap: false, snapPixels: false, withInspector: true },
    )

    // 1. Single rectangle (160, 116) 136×84 rotated 47.68° CW then 95.4° CW while mouse held down.
    await act(async () => editor.select([blue.id]))
    const rectCenter = { x: 160 + 136 / 2, y: 116 + 84 / 2 }
    const handle = mount.querySelector('[data-testid="rotate-corner-0"]')!
    const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
    const mid = turn(start, rectCenter, 47.68)
    const end = turn(start, rectCenter, 95.4)
    await at('pointerdown', start, handle)
    await at('pointermove', mid)
    expect(Number(inputValue('X'))).toBeCloseTo(151.16, 1)
    expect(Number(inputValue('Y'))).toBeCloseTo(79.44, 1)
    await at('pointermove', end)
    expect(Number(inputValue('X'))).toBeCloseTo(179.79, 1)
    expect(Number(inputValue('Y'))).toBeCloseTo(86.35, 1)
    await at('pointerup', end)
    expect(Number(inputValue('X'))).toBeCloseTo(179.79, 1)
    expect(Number(inputValue('Y'))).toBeCloseTo(86.35, 1)
    await act(async () => editor.undo())
    expect(Number(inputValue('X'))).toBeCloseTo(160, 4)
    expect(Number(inputValue('Y'))).toBeCloseTo(116, 4)

    // 2. Group (350, 295) 164×106 rotated 47.84° CW while held, then cancelled with Escape.
    await act(async () => editor.select([orangeGroup.id]))
    const gCenter = { x: 350 + 164 / 2, y: 295 + 106 / 2 }
    const gHandle = mount.querySelector('[data-testid="rotate-corner-0"]')!
    const gStart = { x: Number(gHandle.getAttribute('data-anchor-x')), y: Number(gHandle.getAttribute('data-anchor-y')) }
    const gMid = turn(gStart, gCenter, 47.84)
    await at('pointerdown', gStart, gHandle)
    await at('pointermove', gMid)
    expect(Number(inputValue('X'))).toBeCloseTo(337.68, 1)
    expect(Number(inputValue('Y'))).toBeCloseTo(251.64, 1)
    await act(async () => { key('Escape') })
    expect(Number(inputValue('X'))).toBeCloseTo(350, 4)
    expect(Number(inputValue('Y'))).toBeCloseTo(295, 4)
    expect(editor.canUndo).toBe(false)
  })
}

test('#2786 MultiSelectionInspector X/Y update live during held rotation drag', async () => {
  const a = node('rectangle', 100, 100, 80, 40)
  const b = node('rectangle', 100, 180, 80, 40)
  await mountWorkspace([a, b], [a.id, b.id], { uiMode: 'figma', snap: false, snapPixels: false })
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor}>
        <Canvas editor={editor} />
        <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  const center = { x: 140, y: 160 }
  const handle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const rotated = turn(start, center, 45)
  const xBefore = inputValue('X')
  expect(xBefore).toBe('100')
  await at('pointerdown', start, handle)
  await at('pointermove', rotated)
  expect(inputValue('X')).not.toBe(xBefore)
  await act(async () => { key('Escape') })
  expect(inputValue('X')).toBe(xBefore)
})

// ---------------------------------------------------------------------------
// #2787 — Figma rotation W × H size pill follows rotated edge cleanly outside box
// ---------------------------------------------------------------------------
function pointInsideConvexQuad(point: Point, quad: readonly Point[]) {
  let sign = 0
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i], b = quad[(i + 1) % quad.length]
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
    if (Math.abs(cross) < 1e-6) continue
    const s = Math.sign(cross)
    if (sign === 0) sign = s
    else if (sign !== s) return false
  }
  return sign !== 0
}

test('#2787 Figma W × H pill rotates cleanly outside the most downward-facing edge across all angles and GPU overlay transform', async () => {
  const { blue, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  const baseCorners: Point[] = [
    { x: 160, y: 116 }, { x: 296, y: 116 }, { x: 296, y: 200 }, { x: 160, y: 200 },
  ]
  const center = { x: 228, y: 158 }

  // 1. Pure layout invariant across shallow (15°), 48°, 95.4°, and 180°:
  // pill center lies strictly outside the rotated quad, angle stays upright in [-45°, 45°], det=+1.
  for (const deg of [15, 48, 95.4, 180]) {
    const m = around(center, rotate(deg))
    const rotated = baseCorners.map(pt => apply(m, pt))
    const pill = selectionSizePillLayout(rotated, bounds(rotated), 21)
    const det = pill.basis[0] * pill.basis[3] - pill.basis[1] * pill.basis[2]
    expect(det).toBeCloseTo(1, 6)
    expect(Math.abs(pill.angle)).toBeLessThanOrEqual(45.001)
    const pillCenter = {
      x: pill.anchor.x + pill.basis[2] * pill.offsetY,
      y: pill.anchor.y + pill.basis[3] * pill.offsetY,
    }
    expect(pointInsideConvexQuad(pillCenter, rotated)).toBe(false)
    // Outward normal points downward (ny > 0) so the pill sits cleanly below the rotating edge.
    expect(pill.basis[3]).toBeGreaterThan(0.7)
  }

  // 2. GPU overlay transformOverlay recomputes rotated selection-size pill anchor & basis.
  await mountWorkspace([blue, orangeGroup, orangeBg, purpleChild], [blue.id, orangeGroup.id], {
    uiMode: 'figma', snap: false, snapPixels: false,
  })
  const entries = scene(editor.state.doc, editor.state.page)
  const blueEntry = entries.find(e => e.id === blue.id)!
  const ctx = canvasOverlayCommands({
    document: editor.state.doc, pageId: editor.state.page, epoch: 1, tool: 'select', pixelGrid: false,
    canTransform: true, selected: [blueEntry], owners: [blue.id], frameTitles: [],
    localSelection: { x: 0, y: 0, width: 136, height: 84 },
    selectionCorners: baseCorners, selectionBox: bounds(baseCorners),
    measurementTarget: null, zoom: 1, uiMode: 'figma',
  })
  const rot48 = around(center, rotate(48))
  const gpuRotated = transformOverlay(ctx.commands, new Map([[blue.id, rot48]]))
  const gpuPill = gpuRotated.labels!.find(label => label.kind === 'selection-size')!
  expect(gpuPill).toBeDefined()
  expect(gpuPill.text).toBe('136 × 84')
  expect(gpuPill.basis).toBeDefined()
  const expected48 = selectionSizePillLayout(baseCorners.map(pt => apply(rot48, pt)), bounds(baseCorners.map(pt => apply(rot48, pt))))
  expect(gpuPill.anchor.x).toBeCloseTo(expected48.anchor.x, 4)
  expect(gpuPill.anchor.y).toBeCloseTo(expected48.anchor.y, 4)
  expect(gpuPill.basis![0]).toBeCloseTo(expected48.basis[0], 4)
  expect(gpuPill.basis![1]).toBeCloseTo(expected48.basis[1], 4)

  // 3. Mounted Figma rotation: rect and group both rotate their size pill with layer-axis text & restore on undo.
  await act(async () => editor.select([blue.id]))
  const handle = mount.querySelector('[data-testid="rotate-corner-0"]')!
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const end = turn(start, center, 48)
  await at('pointerdown', start, handle)
  await at('pointermove', end)
  const activePill = mount.querySelector('[data-testid="rotation-source-size"]') ?? mount.querySelector('[data-testid="canvas-selection-size"]')
  expect(activePill).not.toBeNull()
  expect(activePill!.textContent).toBe('136 × 84')
  expect(Math.abs(Number(activePill!.getAttribute('data-pill-angle')))).toBeGreaterThan(20)
  await at('pointerup', end)
  const settledPill = mount.querySelector('[data-testid="canvas-selection-size"]')!
  expect(settledPill).not.toBeNull()
  expect(settledPill.textContent).toBe('136 × 84')
  expect(Math.abs(Number(settledPill.getAttribute('data-pill-angle')))).toBeGreaterThan(20)
  await act(async () => editor.undo())
  const restoredPill = mount.querySelector('[data-testid="canvas-selection-size"]')!
  expect(restoredPill.getAttribute('data-pill-angle')).toBeNull()
})

// ---------------------------------------------------------------------------
// #2789 — Sketch corner-resize snaps to sibling dimensions (90, 164×106) with pink readout
// ---------------------------------------------------------------------------
test('#2789 Sketch corner-resize snaps to sibling 90 height and 164×106 group size with pink readout while Figma keeps pointer geometry', async () => {
  const { peach, blue, orangeGroup, orangeBg, purpleChild } = buildQaScene()
  await mountWorkspace(
    [peach, blue, orangeGroup, orangeBg, purpleChild],
    [peach.id, blue.id, orangeGroup.id],
    { uiMode: 'sketch', snap: true, snapPixels: true },
  )
  await act(async () => editor.select([blue.id]))
  const tlHandle = mount.querySelector('[data-testid="resize-0"]')!
  expect(tlHandle).not.toBeNull()

  // Mid-drag (-12, -10) from TL (160, 116): snaps height to peach's 90 -> (148, 110), 148 × 90, BR fixed at (296, 200).
  await at('pointerdown', { x: 160, y: 116 }, tlHandle)
  await at('pointermove', { x: 148, y: 106 })
  expect(editor.state.doc.nodes[blue.id].transform[4]).toBeCloseTo(148, 5)
  expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(110, 5)
  expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(148, 5)
  expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(90, 5)
  expect(editor.state.doc.nodes[blue.id].transform[4] + editor.state.doc.nodes[blue.id].width).toBeCloseTo(296, 5)
  expect(editor.state.doc.nodes[blue.id].transform[5] + editor.state.doc.nodes[blue.id].height).toBeCloseTo(200, 5)
  const midDimPills = [...mount.querySelectorAll('[data-testid^="canvas-dimension-pill-"]')].map(el => el.textContent)
  expect(midDimPills).toContain('90')
  const dimRect = mount.querySelector<SVGElement>('[data-testid="canvas-dimension-snap"] rect')
  expect(dimRect?.style.fill).toMatch(/ed6996|rgb\(237,\s*105,\s*150\)/i)
  expect(mount.querySelector('[data-testid="canvas-dimension-snap"] line')?.getAttribute('stroke')).toBe('#ed6996')

  // Release at (-24, -20): snaps to orangeGroup's 164 × 106 -> (132, 94), 164 × 106, BR fixed at (296, 200).
  await at('pointermove', { x: 136, y: 96 })
  const endDimPills = [...mount.querySelectorAll('[data-testid^="canvas-dimension-pill-"]')].map(el => el.textContent)
  expect(endDimPills).toContain('164')
  expect(endDimPills).toContain('106')
  await at('pointerup', { x: 136, y: 96 })
  expect(editor.state.doc.nodes[blue.id].transform[4]).toBeCloseTo(132, 5)
  expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(94, 5)
  expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(164, 5)
  expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(106, 5)
  expect(editor.state.doc.nodes[blue.id].transform[4] + editor.state.doc.nodes[blue.id].width).toBeCloseTo(296, 5)
  expect(editor.state.doc.nodes[blue.id].transform[5] + editor.state.doc.nodes[blue.id].height).toBeCloseTo(200, 5)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[blue.id]).toMatchObject({ width: 136, height: 84, transform: [1, 0, 0, 1, 160, 116] })

  // Figma mode keeps pointer geometry (136, 96), 160 × 104 with no same-dimension snap.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  const figmaTl = mount.querySelector('[data-testid="resize-0"]')!
  await at('pointerdown', { x: 160, y: 116 }, figmaTl)
  await at('pointermove', { x: 136, y: 96 })
  await at('pointerup', { x: 136, y: 96 })
  expect(editor.state.doc.nodes[blue.id].transform[4]).toBeCloseTo(136, 5)
  expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(96, 5)
  expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(160, 5)
  expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(104, 5)
})

// ---------------------------------------------------------------------------
// #2790 — Dual-layout right-edge resize ends at exact 178 × 84 (no +6 px jump)
// ---------------------------------------------------------------------------
for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#2790 ${uiMode} right-edge resize +42,+22 ends at exact 178 × 84 with left edge fixed and undo intact`, async () => {
    const { peach, blue, cyan, orangeGroup, orangeBg, purpleChild } = buildQaScene()
    await mountWorkspace(
      [peach, blue, cyan, orangeGroup, orangeBg, purpleChild],
      [peach.id, blue.id, cyan.id, orangeGroup.id],
      { uiMode, snap: true, snapPixels: true },
    )
    await act(async () => editor.select([blue.id]))
    const rightEdge = mount.querySelector('[data-testid="resize-edge-1"]')!
    expect(rightEdge).not.toBeNull()

    // Drag right-edge midpoint (296, 158) by (+42, +22) -> must NOT snap box center (249) to peach center (252).
    await at('pointerdown', { x: 296, y: 158 }, rightEdge)
    await at('pointermove', { x: 296 + 42, y: 158 + 22 })
    expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(178, 5)
    expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(84, 5)
    expect(editor.state.doc.nodes[blue.id].transform[4]).toBeCloseTo(160, 5)
    expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(116, 5)
    await at('pointerup', { x: 296 + 42, y: 158 + 22 })
    expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(178, 5)
    expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(84, 5)
    expect(editor.state.doc.nodes[blue.id].transform[4]).toBeCloseTo(160, 5)
    expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(116, 5)
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(136, 5)
    expect(editor.state.doc.nodes[blue.id].height).toBeCloseTo(84, 5)

    // Control: dragging right edge within 6 px of orangeGroup's left edge (350) still snaps cleanly to 350 (width 190).
    const rightEdge2 = mount.querySelector('[data-testid="resize-edge-1"]')!
    await at('pointerdown', { x: 296, y: 158 }, rightEdge2)
    await at('pointermove', { x: 347, y: 158 })
    await at('pointerup', { x: 347, y: 158 })
    expect(editor.state.doc.nodes[blue.id].width).toBeCloseTo(190, 5)
  })
}

// ---------------------------------------------------------------------------
// #2791 — Dual-layout first ⌘D duplicates top-level plain rectangle in-place
// ---------------------------------------------------------------------------
test('#2791 first ⌘D duplicates top-level plain rectangle in-place in both Sketch and Figma with native names, undo selection, and smart repeat', async () => {
  const rect = node('rectangle', 160, 116, 136, 84)
  rect.name = 'QA Rotate'
  const frame = node('frame', 400, 100, 120, 90)
  frame.name = 'Top Frame'
  const nested = node('rectangle', 16, 20, 40, 30)
  nested.name = 'Nested Rect'
  frame.children = [nested.id]
  const doc = blank('Duplicate QA')
  doc.nodes = { [rect.id]: rect, [frame.id]: frame, [nested.id]: nested }
  doc.pages[0].children = [rect.id, frame.id]

  const pressCmdD = (uiMode: 'figma' | 'sketch') => dispatchEditorShortcut(editor, {
    key: 'd', code: 'KeyD', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
  }, { profile: uiMode === 'sketch' ? 'sketch-like' : 'figma-like', platform: 'mac', uiMode })

  // 1. Sketch mode: first Cmd+D on top-level QA Rotate -> (160, 116) with zh-CN copy suffix; undo restores source selection.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor.load(structuredClone(doc))
  editor.select([rect.id])
  expect(await pressCmdD('sketch')).toBe(true)
  const skCopyId = editor.state.selection[0]
  expect(skCopyId).not.toBe(rect.id)
  expect(editor.state.doc.nodes[skCopyId]).toMatchObject({ name: 'QA Rotate备份', transform: [1, 0, 0, 1, 160, 116] })
  editor.undo()
  expect(editor.state.doc.nodes[skCopyId]).toBeUndefined()
  expect(editor.state.selection).toEqual([rect.id])

  // 2. Figma mode: first ⌘D on top-level QA Rotate -> (160, 116), "QA Rotate", undo restores source selection.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor.load(structuredClone(doc))
  editor.select([rect.id])
  expect(await pressCmdD('figma')).toBe(true)
  const fgCopyId = editor.state.selection[0]
  expect(fgCopyId).not.toBe(rect.id)
  expect(editor.state.doc.nodes[fgCopyId]).toMatchObject({ name: 'QA Rotate', transform: [1, 0, 0, 1, 160, 116] })
  editor.undo()
  expect(editor.state.doc.nodes[fgCopyId]).toBeUndefined()
  expect(editor.state.selection).toEqual([rect.id])

  // 3. Smart-duplicate repeat (⌘D -> move (+40, +20) -> ⌘D) steps by moved delta.
  expect(await pressCmdD('figma')).toBe(true)
  const firstCopy = editor.state.selection[0]
  editor.update([firstCopy], { transform: [1, 0, 0, 1, 200, 136] }, '移动')
  expect(await pressCmdD('figma')).toBe(true)
  const secondCopy = editor.state.selection[0]
  expect(editor.state.doc.nodes[secondCopy].transform).toEqual([1, 0, 0, 1, 240, 156])

  // 4. Existing non-top-level / frame rules stay intact.
  editor.select([frame.id])
  expect(await pressCmdD('figma')).toBe(true)
  expect(editor.state.doc.nodes[editor.state.selection[0]].transform).toEqual([1, 0, 0, 1, 400 + 120 + 40, 100])
  editor.select([nested.id])
  expect(await pressCmdD('figma')).toBe(true)
  expect(editor.state.doc.nodes[editor.state.selection[0]].transform).toEqual([1, 0, 0, 1, 26, 30])
})

// ---------------------------------------------------------------------------
// #2793 — Sketch .sketch import initial viewport fits & centers content (~191%)
// ---------------------------------------------------------------------------
function buildSketchImportDoc(): DesignDocument {
  const doc = blank('Assets')
  doc.schemaVersion = 10
  doc.pages[0].name = 'Assets'
  const alpha = node('frame', 24, 24, 178, 136)
  alpha.name = 'Board Alpha'
  const slice = node('slice', 12, 14, 60, 40)
  slice.name = 'Export Slice'
  alpha.children = [slice.id]
  const neighbor = node('frame', 260, 24, 124, 116)
  neighbor.name = 'Neighbor Board'
  doc.nodes = { [alpha.id]: alpha, [slice.id]: slice, [neighbor.id]: neighbor }
  doc.pages[0].children = [alpha.id, neighbor.id]
  return doc
}

test('#3008 a blank editor consumes the initial-fit request before its first layer', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  editor.load(blank('Untitled'))
  const session = editor.sessionGeneration
  await act(async () => {
    root.render(<Canvas editor={editor} fitInitialSession={session} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
  const rect = node('rectangle', 90, 110, 200, 150)
  await act(async () => {
    editor.change('创建矩形', document => {
      document.nodes[rect.id] = rect
      document.pages[0].children.push(rect.id)
    }, [rect.id])
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
})

test('#2793 Sketch import fits and centers content on first mount (~191%), preserves coords, manual zoom, reopen, and preserved viewport', async () => {
  // 1280×660 Sketch window minus 240pt Layers and 256pt Inspector leaves a 784×660 canvas viewport.
  viewportWidth = 784
  viewportHeight = 660
  interfacePreference.set({ uiMode: 'sketch' })
  const imported = buildSketchImportDoc()
  const [alphaId, neighborId] = imported.pages[0].children
  const expectedBox = { x: 24, y: 24, width: 360, height: 136 }
  // The physical toolbar (52px), ruler (20px) and frame-title band (24px)
  // reserve the top 96px at the default interface scale, not the full canvas.
  const top = 52 + 20 + 24
  const fit = fitSelectedBounds(expectedBox, { width: 784, height: 660 - top }, 'sketch')!
  const expectedFit = { ...fit, y: fit.y + top }
  expect(Math.round(expectedFit.zoom * 100)).toBe(191)

  surfaceViews.length = 0
  // 1. Simulate opening a .sketch file before <Canvas> mounts (e.g. Home -> Canvas).
  editor.load(imported)
  editor.requestInitialFit()
  expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(editor.state.view.zoom).toBeCloseTo(expectedFit.zoom, 4)
  expect(editor.state.view.x).toBeCloseTo(expectedFit.x, 4)
  expect(editor.state.view.y).toBeCloseTo(expectedFit.y, 4)
  expect(surfaceViews[0]).toMatchObject({ width: 784, height: 660 })
  expect(surfaceViews[0].zoom).toBeCloseTo(expectedFit.zoom, 4)
  // Imported layer coordinates remain untouched.
  expect(editor.state.doc.nodes[alphaId]).toMatchObject({ width: 178, height: 136, transform: [1, 0, 0, 1, 24, 24] })
  expect(editor.state.doc.nodes[neighborId]).toMatchObject({ width: 124, height: 116, transform: [1, 0, 0, 1, 260, 24] })

  // 2. Manual user zoom is preserved across re-renders.
  await act(async () => editor.set({ view: { x: 120, y: 80, zoom: 0.75 } }))
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(editor.state.view).toEqual({ x: 120, y: 80, zoom: 0.75 })

  // 3. Re-opening another .sketch document through DesktopSession.replace triggers initial fit cleanly.
  const reopened = buildSketchImportDoc()
  const ok = { status: 'ok' } as const
  const cancelled = { status: 'cancelled' } as const
  const bridge = {
    version: 1,
    renderPolicy: Object.freeze({ cpuOnly: true }),
    listCatalog: async () => ({ ...ok, projects: [], directories: [], files: [] }),
    selectCatalogDirectory: async () => cancelled,
    scanCatalogDirectory: async () => ({ ...ok, directoryId: 'dir', files: [], truncated: false }),
    openCatalogFile: async () => cancelled,
    openDocument: async () => cancelled,
    acceptDocument: async () => ok,
    saveDocument: async () => ({ ...ok, handle: 'opaque:1', displayName: 'qa.fd' }),
    readRecovery: async () => cancelled,
    acceptRecovery: async () => ok,
    writeRecovery: async () => ok,
    clearRecovery: async () => ok,
    setDirty: async () => undefined,
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    respondToClose: async () => ({ accepted: true }),
  } as any
  const session = new DesktopSession(bridge, editor, async () => 'discard')
  try {
    await session.start()
    await act(async () => {
      expect(await session.replace(reopened, () => true)).toBe(true)
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(editor.state.view.zoom).toBeCloseTo(expectedFit.zoom, 4)
    expect(editor.state.view.x).toBeCloseTo(expectedFit.x, 4)
    expect(editor.state.view.y).toBeCloseTo(expectedFit.y, 4)
  } finally {
    session.dispose()
  }

  // 4. Preserved viewport session is NOT overridden by initial fit.
  const saved = { x: -33, y: 55, zoom: 1.4 }
  const docWithSaved = buildSketchImportDoc()
  await act(async () => {
    editor.load(docWithSaved)
    editor.preservedViewSession = editor.sessionGeneration
    editor.set({ view: saved })
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(editor.state.view).toEqual(saved)
})
