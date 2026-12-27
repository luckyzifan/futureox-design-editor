// @vitest-environment jsdom
// Mounted regression suite for #5378. With the custom rotation origin off, a
// rotate-handle release must not store a hidden off-centre pivot, so undo and
// the same drag reproduce the first matrix. A flipped layer turned past ±90°
// must read one angle in the live HUD, the single inspector and the
// multi-selection inspector. Only the render-device boundary is replaced; no
// native browser, GPU, or pixel-quality claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { publishLiveRotation, rotationReadout } from './canvas-transform-gestures'
import type { Drag } from './canvas-types'
import { localClockwiseAfter, rotateNode, selectionLocalBounds } from './canvas-view'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { around, apply, multiply, rotate, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignNode, type Matrix, type Point } from './model'
import { PendingEditContext } from './pending-edit-context'
import { selectionPivotWorld, selectionRotationFrame } from './selection-pivot'
import { selectionMetric } from './selection-properties'
import { shortcutPreference } from './shortcut-preference'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom'], root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = installCanvasGestureDom().dom
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('sketch-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve() }
async function render(nodes: DesignNode[]) {
  const doc = blank('Rotation 5378'); doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item])); doc.pages[0].children = nodes.map(item => item.id)
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); await settle() })
  host().focus(); return editor.state.doc
}
async function showPanels(panel: ReactElement) {
  await act(async () => { root.render(<PendingEditContext.Provider value={editor}>{panel}</PendingEditContext.Provider>); await settle() })
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}
function key(value: string, target: EventTarget) {
  const event = new KeyboardEvent('keydown', { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true })
  target.dispatchEvent(event); return event
}
const world = (id: string) => scene(editor.state.doc, editor.state.page).find(entry => entry.id === id)!.matrix
const nodeCentre = (id: string) => { const n = editor.state.doc.nodes[id]; return apply(world(id), { x: n.width / 2, y: n.height / 2 }) }
/** Centre of the selection rotation frame: the point a hidden origin turns around. */
function frameCentre(ids: string[]) {
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  return apply(frame.basis, { x: frame.box.x + frame.box.width / 2, y: frame.box.y + frame.box.height / 2 })
}
function turn(p: Point, center: Point, degrees: number) {
  const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t)
  return { x: center.x + (p.x - center.x) * c - (p.y - center.y) * s, y: center.y + (p.x - center.x) * s + (p.y - center.y) * c }
}
/** Grabs rotate-corner-1 and turns it `degrees` around `center`. */
async function rotateHandle(center: Point, degrees: number, release = true) {
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const end = turn(start, center, degrees)
  await act(async () => pointer('pointerdown', start.x, start.y, {}, handle))
  await act(async () => pointer('pointermove', end.x, end.y))
  if (release) await act(async () => pointer('pointerup', end.x, end.y))
  return { start, end }
}
const angleField = () => mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
async function typeInto(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => key('Enter', input))
}
/** `Wide0` (220×24, 0°) and `Small15` (30×30, 15°) from the report: a selection without a shared orientation. */
function mixedAngles() {
  const wide = node('rectangle', 0, 0, 220, 24), small = node('rectangle', 100, 80, 30, 30)
  small.transform = multiply(small.transform, rotate(15))
  return { wide, small }
}

test('#5378 Sketch mixed-angle rotate handle turns around the selection centre and stores no hidden pivot', async () => {
  const { wide, small } = mixedAngles()
  await render([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  expect(editor.selectionPivot).toBeNull()
  const before = [wide.id, small.id].map(nodeCentre), center = frameCentre([wide.id, small.id])
  await rotateHandle(center, 30)
  ;[wide.id, small.id].forEach((id, index) => {
    const actual = nodeCentre(id)
    expect(actual.x).toBeCloseTo(turn(before[index], center, 30).x, 8)
    expect(actual.y).toBeCloseTo(turn(before[index], center, 30).y, 8)
  })
  expect(editor.selectionPivot).toBeNull()
})

test('#5378 Sketch undo then the same rotate drag reproduces the first matrix', async () => {
  const { wide, small } = mixedAngles()
  const original = await render([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  const center = frameCentre([wide.id, small.id])
  const first = await rotateHandle(center, 30)
  const firstMatrices = [wide.id, small.id].map(id => [...editor.state.doc.nodes[id].transform])
  await act(async () => editor.undo())
  expect(editor.state.doc).toBe(original)
  expect([...editor.state.selection].sort()).toEqual([wide.id, small.id].sort())
  const second = await rotateHandle(center, 30)
  expect(second.start).toEqual(first.start)
  ;[wide.id, small.id].forEach((id, index) => {
    editor.state.doc.nodes[id].transform.forEach((value, component) => expect(value).toBeCloseTo(firstMatrices[index][component], 8))
  })
})

test('#5378 a toggled-off custom origin turns the drag around the selection centre like the 90° commands', async () => {
  const n = node('rectangle', 50, 50, 100, 100)
  await render([n])
  await act(async () => editor.select([n.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0, y: 0 }, visible: true }))
  await act(async () => dispatchEditorCommand(editor, 'toggle-rotation-origin'))
  expect(editor.selectionPivot).toEqual({ point: { x: 0, y: 0 }, visible: false })
  expect(nodeCentre(n.id)).toEqual({ x: 100, y: 100 })
  await rotateHandle({ x: 100, y: 100 }, 30)
  // The hidden corner is not an orbit point: the layer centre stays put.
  expect(nodeCentre(n.id).x).toBeCloseTo(100, 6)
  expect(nodeCentre(n.id).y).toBeCloseTo(100, 6)
  expect(selectionMetric(editor.state.doc.nodes[n.id], 'rotation', editor.state.doc)).toBeCloseTo(30, 6)
  // A hidden origin is editing state, not a result of the gesture; it keeps its point for the next toggle.
  expect(editor.selectionPivot).toEqual({ point: { x: 0, y: 0 }, visible: false })
})

test('#5378 Sketch visible custom origin keeps its world point across a multi-selection rotation', async () => {
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 160, 0, 60, 40)
  await render([a, b])
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.25, y: 0.35 }, visible: true }))
  const pivot = selectionPivotWorld(editor)!
  expect(pivot).not.toBeNull()
  await rotateHandle(pivot, 20)
  expect(editor.selectionPivot?.visible).toBe(true)
  const after = selectionPivotWorld(editor)!
  expect(after.x).toBeCloseTo(pivot.x, 6)
  expect(after.y).toBeCloseTo(pivot.y, 6)
})

for (const uiMode of ['sketch', 'figma'] as const) {
  // Sketch reads clockwise as positive, Figma as negative. The typed 120° is
  // +120° clockwise in Sketch and -120° in Figma; a handle drag is clockwise in both.
  const panel = (clockwise: number) => String(uiMode === 'sketch' ? clockwise : -clockwise)
  const typed120 = uiMode === 'sketch' ? 120 : -120

  async function flippedAt120() {
    const a = node('rectangle', 0, 0, 100, 100), b = node('rectangle', 200, 0, 100, 100)
    await render([a, b])
    await showPanels(<><Canvas editor={editor} /><Inspector editor={editor} /></>)
    // Flip Horizontal, then the typed 120°: the x axis lands at ±60°, where the two flip branches disagree by 180°.
    for (const n of [a, b]) {
      await act(async () => editor.select([n.id]))
      await act(async () => dispatchEditorCommand(editor, 'flip-horizontal'))
      await typeInto(angleField(), '120')
      expect(angleField().value).toBe('120')
    }
    return { a, b }
  }

  test(`#5378 ${uiMode} multi-selection inspector reads a flipped 120° layer like the single inspector`, async () => {
    interfacePreference.set({ uiMode }); shortcutPreference.set(uiMode === 'sketch' ? 'sketch-like' : 'figma-like')
    const { a, b } = await flippedAt120()
    expect(panel(selectionMetric(editor.state.doc.nodes[a.id], 'rotation', editor.state.doc))).toBe('120')
    await act(async () => editor.select([a.id, b.id]))
    await showPanels(<MultiSelectionInspector editor={editor} nodes={[a.id, b.id].map(id => editor.state.doc.nodes[id])} />)
    expect(angleField().value).toBe('120')
  })

  test(`#5378 ${uiMode} live rotate readout of a flipped layer stays on its flip axis`, async () => {
    interfacePreference.set({ uiMode }); shortcutPreference.set(uiMode === 'sketch' ? 'sketch-like' : 'figma-like')
    const { a } = await flippedAt120()
    await act(async () => editor.select([a.id]))
    await rotateHandle({ x: 50, y: 50 }, 10, false)
    // The single field follows the live readout; neither jumps by a half turn.
    expect(angleField().value).toBe(panel(typed120 + 10))
    const hints = mount.querySelectorAll('[data-testid="rotation-feedback"]')
    expect(hints.length).toBeGreaterThan(0)
    hints.forEach(hint => expect(hint.textContent).toBe(`${panel(typed120 + 10)}°`))
  })

  test(`#5378 ${uiMode} multi-selection relative angle starts from the displayed flipped angle`, async () => {
    interfacePreference.set({ uiMode }); shortcutPreference.set(uiMode === 'sketch' ? 'sketch-like' : 'figma-like')
    const { a, b } = await flippedAt120()
    // A mixed pair: the flipped layers at 120° and at 30°.
    await act(async () => editor.select([b.id]))
    await typeInto(angleField(), '30')
    expect(angleField().value).toBe('30')
    await act(async () => editor.select([a.id, b.id]))
    await showPanels(<MultiSelectionInspector editor={editor} nodes={[a.id, b.id].map(id => editor.state.doc.nodes[id])} />)
    await typeInto(angleField(), '+10')
    // `+10` is relative to the displayed angle of each layer.
    expect(panel(selectionMetric(editor.state.doc.nodes[a.id], 'rotation', editor.state.doc))).toBe('130')
    expect(panel(selectionMetric(editor.state.doc.nodes[b.id], 'rotation', editor.state.doc))).toBe('40')
  })
}

test('#5378 live angle helpers keep the flip axis of a reflected layer', async () => {
  const a = node('rectangle', 0, 0, 100, 100)
  const doc = blank('Rotation helpers'); doc.nodes = { [a.id]: a }; doc.pages[0].children = [a.id]
  editor.load(doc); editor.select([a.id])
  // Shift+H, then the typed 120° committed the way the inspector commits it.
  await dispatchEditorCommand(editor, 'flip-horizontal')
  expect(editor.state.doc.nodes[a.id].transform).toEqual([-1, 0, 0, 1, 100, 0])
  editor.updateProperties([a.id], target => rotateNode(target, 120, selectionLocalBounds(editor.state.doc, target.id)))
  const matrix = editor.state.doc.nodes[a.id].transform, parent: Matrix = [1, 0, 0, 1, 0, 0]
  const delta = around({ x: 50, y: 50 }, rotate(10))
  // 120° + 10° reads 130° on the remembered horizontal axis, not -50°.
  expect(localClockwiseAfter(parent, matrix, delta, a.id)).toBeCloseTo(130, 6)
  const d = { ids: [a.id], matrices: { [a.id]: matrix }, parentMatrices: { [a.id]: parent },
    session: editor.sessionGeneration, page: editor.state.page } as unknown as Drag
  publishLiveRotation(editor, d, delta, 'sketch')
  expect(editor.liveRotation?.textById[a.id]).toBe('130')
  expect(d.rotationDegrees).toBe(130)
  const readout = rotationReadout(d, delta, 'sketch')
  expect(readout.panel).toBeCloseTo(130, 6)
  const parents = vi.spyOn(editor, 'parentMap')
  publishLiveRotation(editor, d, delta, 'sketch', readout.textById)
  expect(parents).not.toHaveBeenCalled()
  expect(editor.liveRotation?.textById[a.id]).toBe('130')
})

test('a rotation sample keeps mixed inspector values separate and skips singular parents', () => {
  const identity: Matrix = [1, 0, 0, 1, 0, 0]
  const drag = {
    ids: ['a', 'b', 'flat'], matrices: { a: identity, b: rotate(45), flat: identity },
    parentMatrices: { a: identity, b: identity, flat: [0, 0, 0, 0, 0, 0] },
  } as unknown as Drag
  const sample = rotationReadout(drag, rotate(10), 'sketch')
  expect(sample.panel).toBeUndefined()
  expect(sample.clockwise).toBeUndefined()
  expect(sample.textById).toEqual({ a: '10', b: '55' })
  expect(rotationReadout(drag, rotate(35), 'sketch').textById).toEqual({ a: '35', b: '80' })
})
