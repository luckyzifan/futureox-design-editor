// Mounted Canvas resize gestures in the Sketch layout (#5377): dragging an edge
// of an upright frame, text layer or section across its opposite edge must only
// move and resize the box. jsdom only; Electron, macOS and Metal are not run.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { worldMatrix } from './geometry'
import { blank, node, type DesignNode, type Matrix, type Point } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { figmaRotationDegrees } from './rotation-field'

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
  ;({ dom } = installCanvasGestureDom())
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  localStorage.clear()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}

async function render(nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  const doc = blank('Sketch cross-axis resize 5377')
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'select', snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
}

/** Select `id` and drag one of its edge handles (0 = top, 2 = bottom, 3 = left) from `from` to `to`. */
async function dragEdge(id: string, edge: 0 | 2 | 3, from: Point, to: Point) {
  await act(async () => editor.select([id]))
  const handle = mount.querySelector(`[data-testid="resize-edge-${edge}"]`)
  expect(handle).not.toBeNull()
  await act(async () => pointer('pointerdown', from.x, from.y, handle!))
  await act(async () => pointer('pointermove', to.x, to.y))
  await act(async () => pointer('pointerup', to.x, to.y))
  return editor.state.doc.nodes[id]
}

function expectMatrix(actual: Matrix | undefined, expected: number[]) {
  expect(actual).toBeDefined()
  expect(actual).toHaveLength(expected.length)
  expected.forEach((value, index) => expect(actual![index]).toBeCloseTo(value, 8))
}

/** The gesture committed, and the 0° layer still owns upright axes at rotation 0:
 * only its origin and size on the crossed axis became the new box. */
function expectUprightBox(after: DesignNode, before: DesignNode, box: { x: number; y: number; width: number; height: number }) {
  expect(after.transform).not.toEqual(before.transform)
  expectMatrix(after.transform, [1, 0, 0, 1, box.x, box.y])
  expect(figmaRotationDegrees(after.transform)).toBeCloseTo(0, 8)
  expect(after.width).toBeCloseTo(box.width, 8)
  expect(after.height).toBeCloseTo(box.height, 8)
  const bounds = editor.selectionBounds()
  expect(bounds.x).toBeCloseTo(box.x, 8)
  expect(bounds.y).toBeCloseTo(box.y, 8)
  expect(bounds.width).toBeCloseTo(box.width, 8)
  expect(bounds.height).toBeCloseTo(box.height, 8)
}

/** A 160×80 text layer spanning y 100..180. */
function soloText(x: number) {
  const text = node('text', x, 100, 160, 80)
  text.text = 'HELLO WORLD'
  return text
}

test('#5377 Sketch bottom-edge drag above the top edge keeps an upright frame, text and section at 0°', async () => {
  const label = node('text', 20, 24, 160, 24)
  label.text = 'UPRIGHT TEXT'
  const artboard = node('frame', 100, 100, 200, 80)
  artboard.name = 'UprightArtboard'
  artboard.children = [label.id]
  const solo = soloText(400)
  const section = node('section', 640, 100, 240, 80)
  section.name = 'MySection'
  await render([artboard, label, solo, section], [artboard.id, solo.id, section.id])
  // Every layer spans y 100..180. Its bottom edge is dragged to y = 60, above the top edge.
  for (const layer of [artboard, solo, section]) {
    const before = editor.state.doc.nodes[layer.id]
    const x = layer.transform[4] + layer.width / 2
    const after = await dragEdge(layer.id, 2, { x, y: 180 }, { x, y: 60 })
    expectUprightBox(after, before, { x: layer.transform[4], y: 60, width: layer.width, height: 40 })
  }
  // The artboard keeps its content upright: the label still follows the frame's top-left corner.
  expect(editor.state.doc.nodes[label.id].transform).toEqual(label.transform)
  expectMatrix(worldMatrix(editor.state.doc, label.id), [1, 0, 0, 1, 120, 84])
})

test('#5377 Sketch top-edge drag below the bottom edge stays upright while a shape keeps its mirror and a horizontal crossing is unchanged', async () => {
  const artboard = node('frame', 100, 100, 200, 80)
  const solo = soloText(400)
  const section = node('section', 640, 100, 240, 80)
  const rect = node('rectangle', 100, 300, 160, 80)
  await render([artboard, solo, section, rect])
  // Top edge dragged from y = 100 down to y = 200, below the bottom edge at 180.
  for (const layer of [artboard, solo, section]) {
    const before = editor.state.doc.nodes[layer.id]
    const x = layer.transform[4] + layer.width / 2
    const after = await dragEdge(layer.id, 0, { x, y: 100 }, { x, y: 200 })
    expectUprightBox(after, before, { x: layer.transform[4], y: 180, width: layer.width, height: 20 })
  }
  // A shape still mirrors on the crossed axis; that flip is the intended resize.
  const flipped = await dragEdge(rect.id, 2, { x: 180, y: 380 }, { x: 180, y: 260 })
  expectMatrix(flipped.transform, [1, 0, 0, -1, 100, 300])
  expect(flipped.transform![0] * flipped.transform![3] - flipped.transform![1] * flipped.transform![2]).toBeLessThan(0)
  expect(flipped.width).toBeCloseTo(160, 8)
  expect(flipped.height).toBeCloseTo(40, 8)
  // Crossing a vertical edge was already upright and stays so (the artboard now spans x 100..300, y 180..200).
  const horizontal = await dragEdge(artboard.id, 3, { x: 100, y: 190 }, { x: 320, y: 190 })
  expectMatrix(horizontal.transform, [1, 0, 0, 1, 300, 180])
  expect(horizontal.width).toBeCloseTo(20, 8)
  expect(horizontal.height).toBeCloseTo(20, 8)
})
