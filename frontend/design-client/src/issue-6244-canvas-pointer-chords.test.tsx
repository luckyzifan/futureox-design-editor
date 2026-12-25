// Mounted Canvas/component regressions for #6244. Only the render-device
// boundary is doubled; no native browser, GPU, or pixel-quality claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { Editor } from './engine'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { blank, defaultLayout, node, type DesignDocument, type DesignNode } from './model'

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
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id), schemaVersion: DesignDocument['schemaVersion'] = 2) {
  const doc = blank('Issue #6244')
  doc.schemaVersion = schemaVersion
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, rulers: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 12; i++) await Promise.resolve() })
  await flushFrames()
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
async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]; frames.clear()
    for (const fn of batch) fn(performance.now())
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}

test('#6244 chorded left drag stops moving when the owner button is released and suppresses the leaked right-button menu', async () => {
  const shape = node('rectangle', 100, 100, 80, 60)
  const before = await render([shape])
  await act(async () => editor.select([shape.id]))
  await act(async () => pointer('pointerdown', 140, 130, { button: 0, buttons: 1 }))
  expect(host().getAttribute('data-transform-gesture')).toBe('move')
  await act(async () => pointer('pointermove', 160, 140, { button: 0, buttons: 1 }))
  await act(async () => pointer('pointermove', 170, 145, { buttons: 3 }))
  // Releasing the left button while right stays down is a pointermove (buttons=2).
  await act(async () => pointer('pointermove', 180, 150, { button: 0, buttons: 2 }))
  await act(async () => pointer('pointermove', 230, 200, { button: 0, buttons: 2 }))
  await flushFrames()
  expect(editor.state.doc.nodes[shape.id].transform.slice(4)).toEqual([140, 120])
  await act(async () => pointer('pointerup', 230, 200, { button: 2, buttons: 0 }))
  await flushFrames()
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc.nodes[shape.id].transform.slice(4)).toEqual([140, 120])
  expect(worldMatrix(editor.state.doc, shape.id).slice(4)).toEqual([140, 120])
  expect(editor.state.doc.nodes[shape.id]).not.toEqual(before.nodes[shape.id])
  let menuEvent: MouseEvent | undefined
  await act(async () => { menuEvent = pointer('contextmenu', 230, 200, { button: 2 }, host(), 7) })
  expect(menuEvent?.defaultPrevented).toBe(true)
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

test('#6244 chorded middle pan freezes when middle is released and never leaks a context menu', async () => {
  await render([])
  const start = { ...editor.state.view }
  await act(async () => pointer('pointerdown', 400, 300, { button: 1, buttons: 4 }))
  await act(async () => pointer('pointermove', 440, 320, { button: 1, buttons: 4 }))
  await act(async () => pointer('pointermove', 460, 330, { buttons: 6 }))
  await act(async () => pointer('pointermove', 480, 340, { button: 1, buttons: 2 }))
  await act(async () => pointer('pointermove', 580, 440, { button: 0, buttons: 2 }))
  await flushFrames()
  await act(async () => pointer('pointerup', 580, 440, { button: 2, buttons: 0 }))
  await flushFrames()
  expect(editor.interactionActive).toBe(false)
  expect(editor.effectiveView()).toEqual({ ...start, x: start.x + 80, y: start.y + 40 })
  await act(async () => { pointer('contextmenu', 580, 440, { button: 2 }) })
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

test('#6244 Figma right-button drag to pan still pans and suppresses its own release menu', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en', figmaRightClickDragToPan: true })
  await render([])
  const start = { ...editor.state.view }
  await act(async () => pointer('pointerdown', 300, 300, { button: 2, buttons: 2 }))
  await act(async () => pointer('pointermove', 350, 330, { button: 2, buttons: 2 }))
  await flushFrames()
  await act(async () => pointer('pointerup', 350, 330, { button: 2, buttons: 0 }))
  await flushFrames()
  expect(editor.interactionActive).toBe(false)
  expect(editor.effectiveView()).toEqual({ ...start, x: start.x + 50, y: start.y + 30 })
  await act(async () => { pointer('contextmenu', 350, 330, { button: 2 }) })
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

test('#6244 Alt+Space translates an active marquee and Space during non-pan drags does not force the hand cursor', async () => {
  await render([])
  const box = () => document.querySelector('[data-testid="canvas-marquee"]')
  await act(async () => pointer('pointerdown', 100, 480, { button: 0, buttons: 1, altKey: true }))
  await act(async () => pointer('pointermove', 150, 530, { button: 0, buttons: 1, altKey: true }))
  await flushFrames()
  expect(Number(box()?.getAttribute('x'))).toBe(100)
  await act(async () => key(' ', { code: 'Space', altKey: true }))
  expect(host().classList.contains('canvas-space-held')).toBe(false)
  await act(async () => pointer('pointermove', 350, 530, { button: 0, buttons: 1, altKey: true }))
  await flushFrames()
  expect(Number(box()?.getAttribute('x'))).toBe(300)
  await act(async () => key(' ', { code: 'Space', altKey: true }, 'keyup'))
  await act(async () => pointer('pointerup', 350, 530, { button: 0, buttons: 0, altKey: true }))
  expect(editor.state.doc.pages[0].children).toEqual([])
})

test('#6244 Space keydown/keyup during a move replays the preview without forcing the hand cursor', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const f1 = node('frame', 0, 0, 200, 200); f1.name = 'F1'
  const f2 = node('frame', 300, 0, 200, 200); f2.name = 'F2'
  const child = node('rectangle', 20, 20, 40, 40); child.name = 'C'
  f1.children = [child.id]
  const before = await render([f1, f2, child], [f1.id, f2.id])
  await act(async () => editor.select([child.id]))
  await act(async () => pointer('pointerdown', 40, 40, { button: 0, buttons: 1 }))
  await act(async () => pointer('pointermove', 340, 100, { button: 0, buttons: 1 }))
  await flushFrames()
  expect(allParents(editor.state.doc).get(child.id)).toBe(f2.id)

  await act(async () => key(' ', { code: 'Space' }))
  expect(host().classList.contains('canvas-space-held')).toBe(false)
  expect(allParents(editor.state.doc).get(child.id)).toBe(f1.id)

  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  expect(host().classList.contains('canvas-space-held')).toBe(false)
  expect(allParents(editor.state.doc).get(child.id)).toBe(f2.id)

  await act(async () => key(' ', { code: 'Space' }))
  await act(async () => pointer('pointerup', 340, 100, { button: 0, buttons: 0 }))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  await flushFrames()
  expect(editor.interactionActive).toBe(false)
  expect(allParents(editor.state.doc).get(child.id)).toBe(f1.id)
  const world = worldMatrix(editor.state.doc, child.id)
  expect(world[4]).toBeCloseTo(320, 8)
  expect(world[5]).toBeCloseTo(80, 8)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#6244 secondary mouse buttons bubble past smart selection and layout handles instead of being swallowed', async () => {
  const shapes = [20, 100, 180].map(x => node('rectangle', x, 20, 40, 40))
  editor.change('fixture', d => { for (const n of shapes) { d.nodes[n.id] = n; d.pages[0].children.push(n.id) } })
  editor.select(shapes.map(n => n.id))
  let bubbled = 0
  await act(async () => {
    root.render(<div onPointerDown={() => { bubbled++ }}>
      <CanvasSmartSelection editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 800 }} visible />
    </div>)
  })
  await act(async () => {
    window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 80, clientY: 40, bubbles: true }))
  })
  const smartHandle = mount.querySelector('[data-testid="smart-gap-x"]')!
  expect(smartHandle).not.toBeNull()
  const revision = editor.state.version
  await act(async () => pointer('pointerdown', 80, 40, { button: 1, buttons: 4 }, smartHandle))
  await act(async () => pointer('pointerdown', 80, 40, { button: 2, buttons: 2 }, smartHandle))
  expect(bubbled).toBe(2)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(revision)
  await act(async () => pointer('pointerdown', 80, 40, { button: 0, buttons: 1 }, smartHandle))
  expect(bubbled).toBe(2)
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointercancel', 80, 40, { button: 0, buttons: 0 }, mount.querySelector('.canvas-smart-selection')!))

  const frame = node('frame', 0, 0, 300, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  await act(async () => {
    editor.change('layout fixture', d => {
      d.nodes = Object.fromEntries(shapes.map(n => [n.id, n]))
      d.nodes[frame.id] = frame
      d.pages[0].children = [...shapes.map(n => n.id), frame.id]
    })
    editor.select([frame.id])
  })
  bubbled = 0
  await act(async () => {
    root.render(<div onPointerDown={() => { bubbled++ }}>
      <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 800 }} visible />
    </div>)
  })
  const layoutHandle = mount.querySelector('[data-testid="layout-handle-top"]')!
  expect(layoutHandle).not.toBeNull()
  const layoutRevision = editor.state.version
  await act(async () => pointer('pointerdown', 150, 16, { button: 1, buttons: 4 }, layoutHandle))
  await act(async () => pointer('pointerdown', 150, 16, { button: 2, buttons: 2 }, layoutHandle))
  expect(bubbled).toBe(2)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(layoutRevision)
  await act(async () => pointer('pointerdown', 150, 16, { button: 0, buttons: 1 }, layoutHandle))
  expect(bubbled).toBe(2)
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointercancel', 150, 16, { button: 0, buttons: 0 }, mount.querySelector('.canvas-layout-handles')!))
})

test('#6244 secondary buttons bubble past grid empty cells while primary click still snaps the selected child', async () => {
  const grid = node('frame', 40, 40, 320, 240)
  grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gridRows: [{ mode: 'hug' }, { mode: 'hug' }], fillRows: false }
  const child = node('frame', 0, 0, 140, 80)
  child.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 8, 8, 8] }
  grid.children = [child.id]
  const doc = blank('grid');
  doc.schemaVersion = 43
  doc.nodes[grid.id] = grid; doc.nodes[child.id] = child; doc.pages[0].children = [grid.id]
  editor.load(doc); editor.select([child.id])
  let bubbled = 0
  await act(async () => {
    root.render(<div onPointerDown={() => { bubbled++ }}>
      <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 800 }} visible />
    </div>)
  })
  const cell = mount.querySelector<SVGRectElement>('[data-testid="grid-empty-cell"][data-col="2"]')!
  expect(cell).not.toBeNull()
  const revision = editor.state.version
  await act(async () => pointer('pointerdown', 200, 120, { button: 1, buttons: 4 }, cell))
  await act(async () => pointer('pointerdown', 200, 120, { button: 2, buttons: 2 }, cell))
  expect(bubbled).toBe(2)
  expect(editor.state.version).toBe(revision)
  expect(editor.state.doc.nodes[child.id].sizing?.columnStart).toBeUndefined()
  await act(async () => pointer('pointerdown', 200, 120, { button: 0, buttons: 1 }, cell))
  expect(bubbled).toBe(2)
  expect(editor.state.doc.nodes[child.id].sizing?.columnStart).toBe(2)
})

test('#6244 a second pointer rejected by Canvas cannot overwrite the active parameter handle metadata', async () => {
  const ellipse = node('ellipse', 40, 50, 160, 100)
  ellipse.arc = { startAngle: 0, sweepAngle: Math.PI * 1.5, innerRadius: 0.4 }
  await render([ellipse], [ellipse.id], 40)
  await act(async () => editor.select([ellipse.id]))
  await act(async () => pointer('pointermove', 120, 100))
  await flushFrames()
  const startHandle = mount.querySelector<SVGCircleElement>('[data-testid="shape-arcStart-handle"]')!
  const sweepHandle = mount.querySelector<SVGCircleElement>('[data-testid="shape-arcSweep-handle"]')!
  expect(startHandle).not.toBeNull()
  expect(sweepHandle).not.toBeNull()
  const sweep = { x: Number(sweepHandle.getAttribute('cx')), y: Number(sweepHandle.getAttribute('cy')) }
  const start = { x: Number(startHandle.getAttribute('cx')), y: Number(startHandle.getAttribute('cy')) }
  const initial = { ...ellipse.arc }
  await act(async () => pointer('pointerdown', sweep.x, sweep.y, { button: 0, buttons: 1 }, sweepHandle, 7))
  expect(editor.interactionActive).toBe(true)
  await act(async () => pointer('pointerdown', start.x, start.y, { button: 0, buttons: 1 }, startHandle, 8))
  await act(async () => pointer('pointermove', 160, 40, { button: 0, buttons: 1 }, host(), 7))
  await flushFrames()
  await act(async () => pointer('pointerup', 160, 40, { button: 0, buttons: 0 }, host(), 7))
  await flushFrames()
  const arc = editor.state.doc.nodes[ellipse.id].arc!
  expect(arc.startAngle).toBeCloseTo(initial.startAngle, 6)
  expect(Math.abs(arc.sweepAngle - initial.sweepAngle)).toBeGreaterThan(0.05)
})
