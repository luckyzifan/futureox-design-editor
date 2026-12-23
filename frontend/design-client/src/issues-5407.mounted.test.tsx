// Mounted Canvas + real Editor/WASM coverage for #5407. Only the render-device
// boundary is doubled; no real-GPU, Electron-window or pixel claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { allParents, boxPoints, worldMatrix } from './geometry'
import { dispatchEditorCommand, fitEditorCamera } from './editor-commands'
import { selectionHandles } from './selection-handles'
import { worldToScreen } from './canvas-camera'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { blank, node, stroke, type DesignDocument, type DesignNode } from './model'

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
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  dom.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList?.contains('canvas-scrollbar')) return { left: 1000, top: 750, right: 1000, bottom: 750, width: 0, height: 0, x: 1000, y: 750, toJSON() {} }
    return { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} }
  }
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('sketch-like')
  interfacePreference.reset()
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => { interfacePreference.reset(); root.unmount() }); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(item => item.id), schemaVersion: DesignDocument['schemaVersion'] = 2) {
  const doc = blank('5407 mounted')
  doc.schemaVersion = schemaVersion
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let index = 0; index < 6; index++) await Promise.resolve() })
  host().focus()
  return editor.state.doc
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
async function flushFrames(timestamp = performance.now()) {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.entries()]
      frames.clear()
      for (const [, callback] of batch) callback(timestamp)
      for (let index = 0; index < 4; index++) await Promise.resolve()
    }
  })
}
function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t)
  return { x: center.x + (point.x - center.x) * c - (point.y - center.y) * s, y: center.y + (point.x - center.x) * s + (point.y - center.y) * c }
}

test('#5407-3 deep-selected hollow child keeps drag ownership over backing sibling', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const frame = node('frame', 0, 0, 400, 400)
  const card = node('rectangle', 40, 40, 250, 250); card.name = 'CardBG'
  const group = node('group', 100, 100, 100, 100)
  const hollow = node('rectangle', 0, 0, 100, 100); hollow.name = 'HollowIcon'
  hollow.fills = []
  hollow.strokes = [{ ...stroke('#111111', 2), width: 2 }]
  group.children = [hollow.id]
  frame.children = [card.id, group.id]
  const before = await render([frame, card, group, hollow], [frame.id])
  await act(async () => editor.select([hollow.id]))
  await act(async () => pointer('pointerdown', 150, 150))
  await act(async () => pointer('pointermove', 180, 170))
  await flushFrames()
  await act(async () => pointer('pointerup', 180, 170))
  await flushFrames()
  expect(editor.state.selection).toEqual([hollow.id])
  expect(worldMatrix(editor.state.doc, hollow.id).slice(4)).toEqual([130, 120])
  expect(editor.state.doc.nodes[card.id]).toEqual(before.nodes[card.id])
})

test('#5407-5b hidden active mask shows a selection outline and responds to zoom-selection', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const artboard = node('frame', 0, 0, 400, 300); artboard.name = '117'
  const group = node('group', 50, 60, 100, 80); group.name = '主视觉'
  const mask = node('ellipse', 0, 0, 100, 80); mask.name = '椭圆 63'
  mask.mask = true; mask.maskType = 'shape'; mask.visible = false
  const image = node('rectangle', 0, 0, 100, 80); image.name = 'image.png'
  group.children = [mask.id, image.id]; artboard.children = [group.id]
  await render([artboard, group, mask, image], [artboard.id], 4)
  await act(async () => editor.select([mask.id]))
  await flushFrames()
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')
  expect(outline).not.toBeNull()
  expect(outline!.getAttribute('points')).toBeTruthy()
  await act(async () => { await dispatchEditorCommand(editor, 'zoom-selection') })
  expect(editor.state.view.zoom).toBeGreaterThan(2)
})

test('#5407-5c Sketch fit reserves the 20px rulers around selection handles', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', reducedMotion: false })
  const large = node('rectangle', 0, 0, 1400, 900)
  await render([large])
  await act(async () => editor.select([large.id]))
  await act(async () => editor.set({ rulers: true, view: { x: 0, y: 0, zoom: 1 } }))
  await act(async () => { fitEditorCamera(editor, { width: 1000, height: 800 }, true, 'sketch') })
  const view = editor.state.view
  expect(view.zoom).toBeGreaterThan(0)
  const corners = boxPoints({ x: 0, y: 0, width: 1400, height: 900 })
  const handles = selectionHandles(corners, view.zoom).flatMap(handle => [...handle.rotatePoints, ...handle.resizePoints])
    .map(point => worldToScreen(view, point))
  expect(Math.min(...handles.map(point => point.x))).toBeGreaterThanOrEqual(19.999)
  expect(Math.min(...handles.map(point => point.y))).toBeGreaterThanOrEqual(19.999)
})

test('#5407-5c drag start cancels an active camera animation', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchAnimateZoom: true, reducedMotion: false })
  const shape = node('rectangle', 100, 100, 120, 80)
  await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => { await dispatchEditorCommand(editor, 'zoom-selection') })
  expect(frames.size).toBeGreaterThan(0)
  expect(editor.state.view.zoom).toBe(1)
  await act(async () => pointer('pointerdown', 160, 140))
  await flushFrames(performance.now() + 1000)
  expect(editor.state.view.zoom).toBe(1)
  await act(async () => pointer('pointerup', 160, 140))
  await flushFrames()
})

test('#5407-7a Space held before release keeps the original parent despite a reparent preview', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const f1 = node('frame', 0, 0, 200, 200); f1.name = 'F1'
  const f2 = node('frame', 300, 0, 200, 200); f2.name = 'F2'
  const child = node('rectangle', 20, 20, 40, 40); child.name = 'C'
  f1.children = [child.id]
  await render([f1, f2, child], [f1.id, f2.id])
  await act(async () => editor.select([child.id]))
  const before = editor.state.doc
  await act(async () => pointer('pointerdown', 40, 40))
  await act(async () => pointer('pointermove', 340, 100))
  await flushFrames()
  expect(allParents(editor.state.doc).get(child.id)).toBe(f2.id)
  await act(async () => key(' ', { code: 'Space' }))
  await act(async () => pointer('pointerup', 340, 100))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  await flushFrames()
  expect(allParents(editor.state.doc).get(child.id)).toBe(f1.id)
  const world = worldMatrix(editor.state.doc, child.id)
  expect(world[4]).toBeCloseTo(320, 8)
  expect(world[5]).toBeCloseTo(80, 8)
  expect(editor.state.selection).toEqual([child.id])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#5407-7b rotation drag past threshold and back keeps selection instead of click-through', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const behind = node('rectangle', 0, 0, 400, 300)
  const shape = node('rectangle', 100, 100, 100, 80)
  const before = await render([behind, shape])
  await act(async () => editor.select([shape.id]))
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const center = { x: 150, y: 140 }
  const away = turn(start, center, 60)
  await act(async () => pointer('pointerdown', start.x, start.y, {}, handle))
  await act(async () => pointer('pointermove', away.x, away.y))
  await flushFrames()
  await act(async () => pointer('pointermove', start.x, start.y))
  await flushFrames()
  await act(async () => pointer('pointerup', start.x, start.y))
  await flushFrames()
  expect(editor.state.selection).toEqual([shape.id])
  expect(editor.state.doc).toEqual(before)
})
