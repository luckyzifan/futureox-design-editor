// @vitest-environment jsdom
// Regression for #7121: dragging a top-level rectangle (Label) overlapped by a
// sibling text layer in an SDR sRGB color-managed Linux Figma CPU document must
// track the pointer immediately (rectangle, selection outline, and liveGeometry
// X readout together on the first drag move) via pre-warmed direct-DOM SVG
// translation, and fallback full-document SVG previews must remain viewport-culled.
// Only the KernelSurface render boundary is doubled; no Electron/GPU claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { defaultColorSettings } from './color'
import { retainedSvgMove } from './edit-preview'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  present: null as ((document?: DesignDocument) => void) | null,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  const emit = (document?: DesignDocument) => {
    const props = surface.props
    if (!props?.onPresentation) return
    props.onPresentation({
      ...props,
      ...(document ? { document } : {}),
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      computeBackend: 'cpu',
      preview: false,
      gpuOverlay: false,
    })
  }
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        emit(props.document)
        surface.present = (document?: DesignDocument) => emit(document)
      }, [])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          <canvas width={1000} height={800} />
        </div>
      )
    },
  }
})

import { Canvas } from './Canvas'

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.present = null
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const preview = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!

function pointer(type: string, x: number, y: number, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, fn] of pending) fn(performance.now())
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

function labelFixture() {
  const doc = blank('117-resume')
  doc.schemaVersion = 28
  doc.rasterProfile = 'figma'
  doc.colorManagement = defaultColorSettings()
  doc.pages[0].background = '#f5f5f5'
  const label = node('rectangle', 32, 32, 160, 96)
  label.name = 'Label'
  label.fills = [paint('#d9d9d9')]
  const text = node('text', 56, 66, 80, 24)
  text.name = 'Label'
  text.text = 'Label'
  const offscreen = node('rectangle', 5000, 4000, 120, 80)
  offscreen.name = 'FarOffscreen'
  offscreen.fills = [paint('#3b82f6')]
  doc.nodes = { [label.id]: label, [text.id]: text, [offscreen.id]: offscreen }
  // Text sits above Label in paint order so Label is neither isolated nor topmost.
  doc.pages[0].children = [label.id, text.id, offscreen.id]
  return { doc, label, text, offscreen }
}

test.each(['light', 'dark'] as const)('#7121 SDR sRGB Figma CPU drag (%s appearance) uses pre-warmed direct-DOM SVG move for Label and updates chrome and liveGeometry together', async appearance => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: appearance, sketchCanvas: appearance })
  const { doc, label, offscreen } = labelFixture()
  expect(retainedSvgMove(doc, doc.pages[0].id, [label.id])?.id).toBe(label.id)

  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
  editor.select([label.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
  // Wait for PREVIEW_WARM_QUIET_MS (150ms) so the retained SVG scene warms while idle.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
  await flushFrames()

  // Start dragging Label rightward by +59 px.
  await act(async () => pointer('pointerdown', 80, 72))
  await act(async () => pointer('pointermove', 139, 72))
  await flushFrames()

  // Direct-DOM retained SVG move must engage immediately: rectangle, selection
  // outline, and Inspector liveGeometry X all reflect X = 91 on the first move,
  // while the far off-screen layer stays culled.
  expect(preview().dataset.directMove).toBe('true')
  expect(preview().dataset.directMoveKind).toBe('svg')
  expect(preview().style.visibility).toBe('visible')
  expect(preview().querySelector(`[data-edit-node="${label.id}"]`)?.getAttribute('transform')).toBe('matrix(1 0 0 1 91 32)')
  expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()
  expect(outline().style.transform).toBe('translate(59px,0px)')
  expect(editor.liveGeometry?.patches[label.id]?.transform?.[4]).toBe(91)

  await act(async () => pointer('pointerup', 139, 72))
  await flushFrames()
  expect(editor.state.doc.nodes[label.id].transform[4]).toBe(91)
  expect(editor.canUndo).toBe(true)

  // Unwarmed fallback preview after commit also keeps far off-screen nodes culled.
  expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()

  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[label.id].transform[4]).toBe(32)
})

test('#7121 immediate unwarmed CPU fallback drag culls off-screen layers to the viewport', async () => {
  const { doc, label, offscreen } = labelFixture()
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
  editor.select([label.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()

  // Drag immediately before the 150 ms warm timer fires (hits layer(document) with !offset).
  await act(async () => pointer('pointerdown', 80, 72))
  await act(async () => pointer('pointermove', 139, 72))
  await flushFrames()

  expect(preview().dataset.active).toBe('true')
  expect(preview().querySelector(`[data-edit-node="${label.id}"]`)?.getAttribute('transform')).toBe('matrix(1 0 0 1 91 32)')
  expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()
  expect(editor.liveGeometry?.patches[label.id]?.transform?.[4]).toBe(91)

  await act(async () => pointer('pointerup', 139, 72))
  await flushFrames()
  expect(editor.state.doc.nodes[label.id].transform[4]).toBe(91)
})
