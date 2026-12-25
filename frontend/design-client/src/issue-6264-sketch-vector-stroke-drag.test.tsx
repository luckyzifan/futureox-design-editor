// Mounted Canvas + real Editor coverage for #6264. A centred Sketch stroke
// paints outside the authored vector box; pressing that edge while the layer
// is selected must keep the vector drag instead of moving an overlapping group.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { blank, node, paint, stroke } from './model'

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
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => { interfacePreference.reset(); root.unmount() }); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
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

test('#6264 Sketch vector stroke drag keeps selection and leaves overlapping group untouched', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('6264')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 600, 500)
  frame.name = '117'
  const mainVisual = node('group', 20, 20, 400, 300)
  mainVisual.name = '主视觉'
  const image = node('rectangle', 0, 0, 400, 300)
  image.name = 'image.png'
  image.fills = [paint('#333333')]
  mainVisual.children = [image.id]
  const group = node('group', 100, 100, 100, 100)
  group.name = '组合 51'
  const vector = node('vector', 10, 10, 10, 10)
  vector.name = '矢量 2'
  vector.fills = []
  vector.strokes = [{ ...stroke('#2b74ff', 2), width: 2, align: 'center' }]
  vector.network = {
    vertices: [{ id: 'v0', x: 10, y: 0 }, { id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 0, y: 10 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
    fillRule: 'evenodd',
  }
  group.children = [vector.id]
  // Adjacent group overlaps the vector and is painted above it for this case.
  frame.children = [group.id, mainVisual.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [vector.id]: vector, [mainVisual.id]: mainVisual, [image.id]: image }
  doc.pages[0].children = [frame.id]
  editor.load(doc)
  editor.set({ view: { x: 500 - 115 * 40, y: 400 - 115 * 40, zoom: 40 }, snap: false, snapPixels: false, rulers: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let index = 0; index < 6; index++) await Promise.resolve() })
  host().focus()
  await act(async () => editor.select([vector.id]))
  await flushFrames()
  const before = editor.state.doc
  // World x=109.5 is on the painted left-half of the 2-unit centred stroke,
  // but outside the authored selection box x=110..120.
  const start = { x: 500 + (109.5 - 115) * 40, y: 400 }
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => pointer('pointermove', start.x + 30, start.y + 20))
  await flushFrames()
  expect(editor.state.selection).toEqual([vector.id])
  await act(async () => pointer('pointerup', start.x + 30, start.y + 20))
  await flushFrames()
  const after = editor.state.doc
  expect(editor.state.selection).toEqual([vector.id])
  expect(after.nodes[mainVisual.id]).toBe(before.nodes[mainVisual.id])
  expect(after.nodes[image.id]).toBe(before.nodes[image.id])
  expect(worldMatrix(after, vector.id)[4]).toBeCloseTo(110 + 30 / 40, 6)
  expect(worldMatrix(after, vector.id)[5]).toBeCloseTo(110 + 20 / 40, 6)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes).toEqual(before.nodes)
  await act(async () => editor.redo())
  expect(editor.state.doc.nodes).toEqual(after.nodes)
})
