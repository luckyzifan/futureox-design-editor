// jsdom replay of issue #5807: Figma layout, Vector 2 selected at ~1766.7% with
// the blue L at the lower-left of the canvas; Ctrl-clicking the distant
// Vector 3 in the layer tree grew the selection to a 238×10 union. The canvas
// reveal follower re-centred that oversized union, moved the camera to the
// empty middle between the two selected layers (where the huge metric-name
// label sits) and evicted every selected stroke while the zoom readout stayed
// at 1766.7%. The Sketch layout never publishes this reveal, which is why its
// L stayed put. This does not run Electron, a GPU canvas or the Linux
// renderer; it mirrors the canvas reveal decision (consume requestReveal, pan
// with revealInView, keep zoom) exactly as Canvas.tsx applies it.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { revealInView } from './canvas-camera'
import { Editor } from './engine'
import { unionBounds } from './geometry'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, node } from './model'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>')
})
bootstrap.window.close()

// The Linux smoke machine's canvas area was approximately 934×640 CSS pixels.
const SIZE = { width: 934, height: 640 }
const ZOOM = 17.667 // the issue's 1766.7% readout

let dom: ReturnType<typeof installDom>, root: Root, editor: ReturnType<typeof buildEditor>, stopReveal: () => void
let vector2: ReturnType<typeof node>, vector3: ReturnType<typeof node>

function issueDocument() {
  const doc = blank('117')
  vector2 = node('vector', 1120, 260, 10, 10)
  vector2.name = '矢量 2'
  vector3 = node('vector', 1348, 260, 10, 10)
  vector3.name = '矢量 3'
  const label = node('text', 1200, 236, 68, 16)
  label.name = '指标名称'
  for (const n of [vector2, vector3, label]) doc.nodes[n.id] = n
  doc.pages[0].children = [vector2.id, vector3.id, label.id]
  return doc
}

function buildEditor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  // The camera of run1822-06-end.webp: Vector 2 visible at the lower-left.
  editor.set({ view: { zoom: ZOOM, x: -(1120 * ZOOM) + 120, y: -(260 * ZOOM) + 460 } })
  return editor
}

/** Mirrors the canvas reveal effect in Canvas.tsx: consume the published
 * request, pan the union of the matched ids with revealInView, never rescale. */
function followLayerReveal(target: ReturnType<typeof buildEditor>) {
  return target.subscribeReveal(() => {
    const reveal = target.revealSnapshot()
    if (!reveal) return
    if (reveal.session !== target.sessionGeneration || reveal.documentId !== target.state.doc.id ||
      reveal.pageId !== target.state.page || !reveal.ids.some(id => target.state.selection.includes(id))) {
      target.consumeReveal(reveal.nonce)
      return
    }
    const ids = new Set(reveal.ids)
    const matched = target.entries().filter(entry => ids.has(entry.id))
    target.consumeReveal(reveal.nonce)
    target.flushPendingView()
    if (!matched.length) return
    const next = revealInView(target.state.view, unionBounds(matched.map(entry => entry.bounds)), SIZE)
    if (next) target.set({ view: next })
  })
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)
async function click(id: string, init: MouseEventInit = {}) {
  const target = row(id)
  expect(target, id).not.toBeNull()
  await act(async () => {
    target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
  })
}
const camera = () => ({ ...editor.state.view })
const onScreen = (view: { x: number; y: number; zoom: number }, x: number, y: number) =>
  x * view.zoom + view.x >= 0 && x * view.zoom + view.x <= SIZE.width &&
  y * view.zoom + view.y >= 0 && y * view.zoom + view.y <= SIZE.height

beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  interfacePreference.reset()
  applyInterfaceLayout('figma')
  editor = buildEditor(issueDocument())
  stopReveal = followLayerReveal(editor)
  const canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  await act(async () => { root.render(<Layers editor={editor} showPages={false} />) })
})
afterEach(async () => {
  stopReveal()
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

test('Figma multi-select keeps the already visible selected layer on screen (#5807)', async () => {
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(editor.state.view.zoom).toBe(ZOOM)
  await click(vector2.id)
  expect(editor.state.selection).toEqual([vector2.id])
  const anchored = camera()
  expect(onScreen(anchored, 1120, 260)).toBe(true)

  // Ctrl-click the distant Vector 3: the selection grows to 238×10, the reveal
  // request is published (Figma layout pans on panel selection) but the
  // oversized union that intersects the viewport must not re-centre.
  await click(vector3.id, { ctrlKey: true })
  expect(new Set(editor.state.selection)).toEqual(new Set([vector2.id, vector3.id]))
  const after = camera()
  expect(after.zoom).toBe(ZOOM)
  expect(after.x).toBeCloseTo(anchored.x, 6)
  expect(onScreen(after, 1120, 260)).toBe(true)
  expect(onScreen(after, 1130, 270)).toBe(true)

  // Undo of the earlier flip must not move the camera either; selecting only
  // Vector 2 again keeps the L where it was.
  await click(vector2.id)
  expect(editor.state.selection).toEqual([vector2.id])
  expect(camera().zoom).toBe(ZOOM)
  expect(onScreen(camera(), 1120, 260)).toBe(true)
})
