// Mounted Canvas checks for #4447: canvas vanishing-point drag, and projected
// child selection inside a tilted Preserve 3D frame. The render device boundary
// is replaced; no browser, GPU or pixel-quality claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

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
beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(doc: DesignDocument, selected: string[]) {
  await act(async () => {
    editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    editor.select(selected)
  })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus()
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}

test('perspective frame exposes a canvas vanishing-point handle and drags perspective origin', async () => {
  const doc = blank('Spatial VP')
  doc.schemaVersion = 42
  const frame = node('frame', 100, 50, 400, 200)
  frame.spatial = { perspective: { distance: 720, visible: true, origin: [0.25, 0.75] } }
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]
  await render(doc, [frame.id])

  const handle = mount.querySelector<SVGGElement>('[data-testid="spatial-vanishing-point"]')
  expect(handle).not.toBeNull()
  expect(mount.querySelector('[data-testid="spatial-vanishing-point-readout"]')?.textContent).toBe('25%, 75%')
  expect(mount.querySelector('[data-testid="spatial-transform-handles"]')).toBeNull()

  await act(async () => { pointer('pointerdown', 200, 200, {}, handle!) })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { pointer('pointermove', 300, 250, { buttons: 1 }) })
  await act(async () => { pointer('pointerup', 300, 250) })
  expect(editor.interactionActive).toBe(false)
  const perspective = editor.state.doc.nodes[frame.id].spatial?.perspective
  expect(perspective?.origin?.[0]).toBeCloseTo(0.5, 6)
  expect(perspective?.origin?.[1]).toBeCloseTo(1, 6)
})

test('ordinary child selected inside a tilted Preserve 3D frame uses projected corners without 2D handles', async () => {
  const doc = blank('Spatial Child')
  doc.schemaVersion = 42
  const stage = node('frame', 100, 50, 300, 220)
  stage.spatial = {
    preserve3d: true,
    pose: {
      rotateX: 30, rotateY: 25, rotateZ: 10, depth: 0,
      origin: [0.5, 0.5], backfaceVisible: true, visible: true,
    },
  }
  const child = node('rectangle', 40, 30, 120, 80)
  child.fills = [paint('#3b82f6')]
  stage.children = [child.id]
  doc.nodes = { [stage.id]: stage, [child.id]: child }
  doc.pages[0].children = [stage.id]
  await render(doc, [child.id])

  const outline = mount.querySelector<SVGPolygonElement>('polygon[data-testid="canvas-selection-outline"]')
  expect(outline).not.toBeNull()
  const points = (outline!.getAttribute('points') || '').trim().split(/\s+/).map(pair => pair.split(',').map(Number))
  expect(points).toHaveLength(4)
  expect(Math.abs(points[1][1] - points[0][1])).toBeGreaterThan(1)
  expect(mount.querySelector('[data-testid="spatial-transform-handles"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotate-corner-0"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-origin"]')).toBeNull()

  // Selecting a plain flat document keeps its ordinary 2D resize/rotate handles.
  const flatDoc = blank('Flat sibling')
  flatDoc.schemaVersion = 42
  const flat = node('rectangle', 500, 50, 80, 60)
  flat.fills = [paint('#22c55e')]
  flatDoc.nodes = { [flat.id]: flat }
  flatDoc.pages[0].children = [flat.id]
  await render(flatDoc, [flat.id])
  expect(mount.querySelector('[data-testid="rotate-corner-0"]')).not.toBeNull()
})
