// jsdom replay of issue #5988: Figma layout on real document 117 at 9340%
// zoom. Selecting Vector 2 alone shows the blue L; Ctrl-clicking Vector 1 (108
// world units above in the same Group 51) grows the selection to a 10×118 union
// that is taller than the viewport. The old union re-centre moved the camera
// into the empty gap between both layers so the canvas became blank, and
// creating/undoing an auto-layout frame could not bring the L back because the
// camera stayed in that gap. This mirrors the canvas reveal decision
// (consume requestReveal, pan with revealInView, keep zoom) and checks the
// exact history/geometry of the auto layout + undo sequence. It does not run
// Electron, a GPU canvas or the Linux renderer.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fitSelectedBounds, revealInView } from './canvas-camera'
import { dispatchEditorCommand } from './editor-commands'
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

// Zoom-to-selection on Vector 2 at the issue's 9340% readout. The Linux smoke
// window's canvas area comfortably fits one 10×10 layer (934×934 CSS px) plus
// the standard 40px Figma padding.
const SIZE = { width: 1400, height: 1014 }
const ZOOM = 93.4

let dom: ReturnType<typeof installDom>, root: Root, editor: ReturnType<typeof buildEditor>, stopReveal: () => void
let frame117: ReturnType<typeof node>, group: ReturnType<typeof node>, vector1: ReturnType<typeof node>, vector2: ReturnType<typeof node>, vector3: ReturnType<typeof node>

function issueDocument() {
  const doc = blank('117')
  doc.pages[0].background = '#ffffff'
  frame117 = node('frame', -410, 358, 1922, 1080)
  frame117.name = '117'
  frame117.clip = true
  group = node('group', 1120, 151.9999389648438, 238.0000610351562, 118.0000610351562)
  group.name = '组合 51'
  vector1 = node('vector', 0, 0.00006103515625, 10, 10)
  vector1.name = '矢量 1'
  vector2 = node('vector', 0, 108.0000610351562, 10, 10)
  vector2.name = '矢量 2'
  vector3 = node('vector', 228.0000610351562, 108, 10, 10)
  vector3.name = '矢量 3'
  group.children = [vector1.id, vector2.id, vector3.id]
  frame117.children = [group.id]
  doc.nodes = { [frame117.id]: frame117, [group.id]: group, [vector1.id]: vector1, [vector2.id]: vector2, [vector3.id]: vector3 }
  doc.pages[0].children = [frame117.id]
  return doc
}

function buildEditor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  // Zoom to Vector 2: frame 117 (-410,358) + Group 51 (1120,152) + local
  // y 108 places its world box at (710,618,10,10), fitting the 40px padding.
  const b = { x: 710, y: 618, width: 10, height: 10 }
  // (1014 - 80) / 10 = 93.4: the issue's 9340% readout.
  editor.set({ view: fitSelectedBounds(b, SIZE, 'figma') })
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
    if (next) target.setViewFromCommand(next)
  })
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)
async function expand(id: string) {
  const toggle = row(id)?.querySelector<HTMLButtonElement>('button.disclosure')
  expect(toggle, id).not.toBeNull()
  await act(async () => { toggle!.click() })
}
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
  await expand(frame117.id)
  await expand(group.id)
})
afterEach(async () => {
  stopReveal()
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

test('#5988 Figma multi-select of 矢量 1 + 矢量 2 keeps the blue L visible through auto layout and undo', async () => {
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(editor.state.view.zoom).toBe(ZOOM)
  await click(vector2.id)
  expect(editor.state.selection).toEqual([vector2.id])
  const initial = camera()
  expect(onScreen(initial, 710, 618)).toBe(true)
  expect(onScreen(initial, 720, 628)).toBe(true)

  // Ctrl-click Vector 1 (108 world units above the visible Vector 2). The union is
  // 10×118 — taller than the 1014px viewport at 9340% — so the old re-centre
  // put the camera in the empty gap between them.
  await click(vector1.id, { ctrlKey: true })
  expect(new Set(editor.state.selection)).toEqual(new Set([vector1.id, vector2.id]))
  const afterMultiSelect = camera()
  expect(afterMultiSelect.zoom).toBe(ZOOM)
  expect(afterMultiSelect.x).toBeCloseTo(initial.x, 6)
  expect(afterMultiSelect.y).toBeCloseTo(initial.y, 6)
  expect(onScreen(afterMultiSelect, 710, 618)).toBe(true)
  expect(onScreen(afterMultiSelect, 720, 628)).toBe(true)

  // Object > Add Auto Layout: creates a vertical frame under Group 51 wrapping both
  // selected vectors, with exactly the issue's geometry.
  const transformsBefore = {
    [vector1.id]: [...editor.state.doc.nodes[vector1.id].transform],
    [vector2.id]: [...editor.state.doc.nodes[vector2.id].transform],
    [vector3.id]: [...editor.state.doc.nodes[vector3.id].transform],
  }
  const groupChildrenBefore = [...editor.state.doc.nodes[group.id].children]
  await act(async () => { await dispatchEditorCommand(editor, 'auto-layout') })
  expect(editor.undoLabel).toBe('创建自动布局')
  const frame = Object.values(editor.state.doc.nodes).find(n => n.name === '自动布局')
  expect(frame).toBeDefined()
  expect(editor.state.selection).toEqual([frame!.id])
  expect(editor.state.doc.nodes[group.id].children.some(id => id === frame!.id)).toBe(true)
  expect(frame!.children).toEqual([vector1.id, vector2.id])
  expect(frame!.layout?.mode).toBe('vertical')
  expect(frame!.width).toBeCloseTo(10, 3)
  expect(frame!.height).toBeCloseTo(118, 3)
  const frameBounds = editor.entries().find(entry => entry.id === frame!.id)!.bounds
  expect(frameBounds.x).toBeCloseTo(710, 3)
  expect(frameBounds.y).toBeCloseTo(510, 3)
  expect(frameBounds.width).toBeCloseTo(10, 3)
  expect(frameBounds.height).toBeCloseTo(118, 3)
  const afterAutoLayout = camera()
  expect(afterAutoLayout.zoom).toBe(ZOOM)
  expect(afterAutoLayout.x).toBeCloseTo(initial.x, 6)
  expect(afterAutoLayout.y).toBeCloseTo(initial.y, 6)
  expect(onScreen(afterAutoLayout, 710, 618)).toBe(true)
  expect(onScreen(afterAutoLayout, 720, 628)).toBe(true)

  // Edit > Undo Create Auto Layout: frame gone, both vectors restored under Group 51
  // with their pre-operation transforms, selection back to the two vectors,
  // and the camera still shows the blue L.
  await act(async () => { await dispatchEditorCommand(editor, 'undo') })
  expect(editor.state.doc.nodes[frame!.id]).toBeUndefined()
  expect(editor.state.doc.nodes[group.id].children).toEqual(groupChildrenBefore)
  expect(new Set(editor.state.selection)).toEqual(new Set([vector1.id, vector2.id]))
  for (const id of [vector1.id, vector2.id, vector3.id]) expect(editor.state.doc.nodes[id].transform).toEqual(transformsBefore[id])
  const afterUndo = camera()
  expect(afterUndo.zoom).toBe(ZOOM)
  expect(afterUndo.x).toBeCloseTo(initial.x, 6)
  expect(afterUndo.y).toBeCloseTo(initial.y, 6)
  expect(onScreen(afterUndo, 710, 618)).toBe(true)
  expect(onScreen(afterUndo, 720, 628)).toBe(true)
})
