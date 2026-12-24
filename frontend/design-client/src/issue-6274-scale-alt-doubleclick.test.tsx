import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import type { GpuMoveControl } from './kernel/interaction-layers'
import { blank, defaultLayout, node, paint, type DesignDocument, type DesignNode } from './model'
import { closeImageCrop, imageCropSnapshot } from './image-editing'
import { initializePicking } from './kernel/picking'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='
const boundary = vi.hoisted(() => ({ control: undefined as GpuMoveControl | undefined }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    if (props.interaction) props.interaction.control.current = boundary.control ?? null
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false, computeBackend: 'cpu' })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom'], root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  boundary.control = undefined
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear(); shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  closeImageCrop()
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
async function render(doc: DesignDocument, select: string[] = [], tool?: 'scale') {
  await initializePicking()
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  if (select.length) editor.select(select)
  if (tool) editor.set({ tool })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function gpuControl() {
  const apply = vi.fn((document: DesignDocument, patches: Record<string, Partial<DesignNode>>) => {
    const id = Object.keys(patches)[0]
    const before = document.nodes[id]?.transform, after = patches[id]?.transform
    if (!before || !after) return null
    return { x: after[4] - before[4], y: after[5] - before[5] }
  })
  const end = vi.fn()
  const control: GpuMoveControl = {
    apply, end, isActive: () => true, covers: () => true, feedbackPending: () => false,
  }
  return { control, apply, end }
}

test('#6274 K scale crossing the anchor clamps at 0.01x instead of rebounding enlarged', async () => {
  const shape = node('rectangle', 100, 100, 100, 100)
  const doc = blank('K scale anchor clamp'); doc.nodes = { [shape.id]: shape }; doc.pages[0].children = [shape.id]
  await render(doc, [shape.id], 'scale')
  const handle = mount.querySelector('[data-testid="resize-2"]')
  expect(handle).not.toBeNull()
  await act(async () => pointer('pointerdown', 200, 200, {}, handle!))
  await act(async () => { pointer('pointermove', -100, -100); await flushFrames() })
  expect(editor.liveGeometry?.factor).toBe(0.01)
  await act(async () => pointer('pointerup', -100, -100))
  const result = editor.state.doc.nodes[shape.id]
  // Baked K scale keeps the root transform rigid; the box clamps at 1x1
  // instead of the old absolute-determinant rebound to 200x200.
  expect(result.transform).toEqual([1, 0, 0, 1, 100, 100])
  expect(result.width).toBeCloseTo(1, 8)
  expect(result.height).toBeCloseTo(1, 8)
})

test('#6274 canvas K drag does not scale generated instance children or their ancestors', async () => {
  const main = node('frame', 0, 0, 100, 100)
  main.component = { variants: {}, properties: {} }; main.fills = []
  const inner = node('rectangle', 0, 0, 40, 40); inner.componentKey = 'child'
  main.children = [inner.id]
  const instance = node('frame', 200, 0, 100, 100)
  instance.instance = { componentId: main.id, propertyValues: {}, overrides: {} }
  const doc = blank('K instance guard'); doc.schemaVersion = 4
  doc.nodes = { [main.id]: main, [inner.id]: inner, [instance.id]: instance }
  doc.pages[0].children = [main.id, instance.id]
  await initializePicking()
  editor.load(doc)
  const generated = Object.values(editor.state.doc.nodes).find(item => item.instanceOrigin?.owner === instance.id)
  expect(generated).toBeDefined()
  const generatedId = generated!.id
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'scale' })
  editor.select([generatedId])
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus()
  const handle = mount.querySelector('[data-testid="resize-2"]')
  expect(handle).not.toBeNull()
  const before = structuredClone(editor.state.doc.nodes[generatedId])
  await act(async () => pointer('pointerdown', 240, 40, {}, handle!))
  await act(async () => { pointer('pointermove', 280, 80); await flushFrames() })
  await act(async () => pointer('pointerup', 280, 80))
  const result = editor.state.doc.nodes[generatedId]
  expect(result.width).toBe(before.width)
  expect(result.height).toBe(before.height)
  expect(result.transform).toEqual(before.transform)
})

test('#6274 mid-drag Alt clears pending move and ends the original GPU move session', async () => {
  const shape = node('rectangle', 100, 100, 40, 40)
  const doc = blank('Alt mid-drag free'); doc.nodes = { [shape.id]: shape }; doc.pages[0].children = [shape.id]
  const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(doc, [shape.id])
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => { pointer('pointermove', 140, 120); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalled()
  const endsBeforeAlt = gpu.end.mock.calls.length
  await act(async () => { pointer('pointermove', 160, 120, { altKey: true }); await flushFrames() })
  expect(gpu.end.mock.calls.length).toBeGreaterThan(endsBeforeAlt)
  await act(async () => pointer('pointerup', 160, 120, { altKey: true }))
  const after = editor.state.doc
  expect(after.pages[0].children).toHaveLength(2)
  expect(after.nodes[shape.id].transform).toEqual(before.nodes[shape.id].transform)
  const copyId = after.pages[0].children.find(id => id !== shape.id)!
  expect(after.nodes[copyId].transform[4]).toBeCloseTo(140, 6)
  expect(after.nodes[copyId].transform[5]).toBeCloseTo(100, 6)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#6274 mid-drag Alt on an auto-layout child never flushes a stale pending move on release', async () => {
  vi.stubEnv('VITE_DESIGN_DEFER_DRAG_REPARENT', '1')
  const frame = node('frame', 0, 0, 300, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  const child = node('rectangle', 0, 0, 40, 40)
  frame.children = [child.id]
  const doc = blank('Alt mid-drag flow'); doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  const gpu = gpuControl(); boundary.control = gpu.control
  const before = await render(doc, [child.id])
  const initial = structuredClone(editor.state.doc.nodes[child.id])
  // Hold the flow child's authored document steady so a pending GPU move can
  // coexist with the layout-order early return.
  vi.spyOn(editor, 'previewFreeMove').mockImplementation(() => {})
  await act(async () => pointer('pointerdown', 20, 20))
  await act(async () => { pointer('pointermove', 500, 300); await flushFrames() })
  expect(gpu.apply).toHaveBeenCalled()
  await act(async () => { pointer('pointermove', 40, 40); await flushFrames() })
  await act(async () => { pointer('pointermove', 60, 40, { altKey: true }); await flushFrames() })
  expect(gpu.end).toHaveBeenCalled()
  await act(async () => pointer('pointerup', 60, 40, { altKey: true }))
  const after = editor.state.doc
  expect(after.nodes[child.id].transform).toEqual(initial.transform)
  expect(after.nodes[child.id].width).toBe(initial.width)
  expect(after.nodes[frame.id].children).toHaveLength(2)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#6274 Alt double-click on an image-filled auto-layout child edge fills instead of opening image crop', async () => {
  const frame = node('frame', 100, 100, 300, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  const child = node('rectangle', 110, 110, 40, 40)
  child.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }]
  frame.children = [child.id]
  const doc = blank('Alt double-click flow fill'); doc.schemaVersion = 4
  doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  await render(doc, [child.id])
  await act(async () => editor.select([child.id]))
  await act(async () => { await Promise.resolve() })
  const edge = mount.querySelector('[data-testid="resize-edge-1"]')
  expect(edge).not.toBeNull()
  const x = (Number(edge!.getAttribute('x1')) + Number(edge!.getAttribute('x2'))) / 2
  const y = (Number(edge!.getAttribute('y1')) + Number(edge!.getAttribute('y2'))) / 2
  for (let click = 0; click < 2; click++) {
    await act(async () => pointer('pointerdown', x, y, { altKey: true }, edge!))
    await act(async () => pointer('pointerup', x, y, { altKey: true }))
  }
  await act(async () => {
    host().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, altKey: true }))
  })
  expect(imageCropSnapshot()).toBeNull()
  expect(editor.state.doc.nodes[child.id].sizing?.width).toBe('fill')
})
