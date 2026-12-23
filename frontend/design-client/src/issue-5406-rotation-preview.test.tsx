// @vitest-environment jsdom
// Regression for #5406: a rotation that cannot lift a static sprite (backdrop
// blur / overlapping stationary layer) must keep one live selection box and
// live content through Editor.preview even on desktop WebGPU.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { GpuMoveControl } from './kernel/interaction-layers'
import { blank, effect, node, paint, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

const boundary = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  initial: false,
  control: null as GpuMoveControl | null,
}))

vi.mock('./kernel/client', async original => {
  const module = await original<any>()
  return {
    ...module,
    renderExecutionPolicy: {
      ...module.renderExecutionPolicy,
      desktopDisplay: true, desktopFullMath: true, cpuOnly: false, hdrCompositing: false,
    },
  }
})

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      if (props.interaction && boundary.control) props.interaction.control.current = boundary.control
      useLayoutEffect(() => {
        if (boundary.initial) return
        boundary.initial = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'webgpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary" />
    },
  }
})

let root: Root, mount: HTMLDivElement, editor: Editor
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 0
const nativeFrame = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame }

beforeEach(() => {
  boundary.props = null; boundary.initial = false; boundary.control = null
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  for (const proto of [Element.prototype, HTMLElement.prototype]) {
    proto.setPointerCapture = () => {}
    proto.hasPointerCapture = () => false
    proto.releasePointerCapture = () => {}
  }
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: (fn: FrameRequestCallback) => { frames.set(++nextFrame, fn); return nextFrame } })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: (id: number) => { frames.delete(id) } })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch', sketchCanvas: 'light' })
  shortcutPreference.reset()
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  mount.remove()
  interfacePreference.reset()
  shortcutPreference.reset()
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: nativeFrame.requestAnimationFrame })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: nativeFrame.cancelAnimationFrame })
  vi.restoreAllMocks()
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const rad = degrees * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad)
  return {
    x: center.x + (point.x - center.x) * c - (point.y - center.y) * s,
    y: center.y + (point.x - center.x) * s + (point.y - center.y) * c,
  }
}

function pointer(type: string, x: number, y: number, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 9 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}

async function mountDoc(nodes: DesignNode[], roots = nodes.map(node => node.id)) {
  const doc: DesignDocument = blank('Issue 5406')
  doc.pages[0].background = '#ffffff'
  doc.nodes = Object.fromEntries(nodes.map(node => [node.id, node]))
  doc.pages[0].children = roots
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

async function present(document: DesignDocument, gpuSelection: boolean) {
  const p = boundary.props!
  await act(async () => p.onPresentation?.({
    ...p, document, epoch: p.presentationEpoch!, pixelRatio: 1, managed: false, preview: false,
    computeBackend: 'webgpu',
    gpuOverlay: gpuSelection, gpuOverlayIdentity: gpuSelection ? p.overlay?.uiIdentity : undefined,
    gpuSelectionIdentity: gpuSelection ? p.overlay?.selectionIdentity : undefined,
  }))
}

test('backdrop-blur rotation keeps live content and a single rotated outline on desktop WebGPU', async () => {
  const shape = node('rectangle', 100, 100, 200, 80)
  shape.effects = [effect('background-blur')]
  const before = await mountDoc([shape])
  await act(async () => editor.select([shape.id]))
  await present(boundary.props!.overlay!.document, true)
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 200, y: 140 }
  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt = turn(start, center, 25)
  await act(async () => pointer('pointermove', pt.x, pt.y))
  await act(async () => {
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) }
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  const points = outline.getAttribute('points')!.trim().split(/\s+/).map(pair => pair.split(',').map(Number))
  expect(points[0][0]).not.toBe(100)
  expect(outline.style.transform).toBe('')
  const preview = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
  expect(preview.dataset.active).toBe('true')
  expect(preview.querySelector(`[data-edit-node="${shape.id}"]`)?.getAttribute('transform')).toContain('matrix(')
  expect(editor.state.doc).not.toBe(before)
  await act(async () => { pointer('pointerup', pt.x, pt.y); for (let i = 0; i < 4; i++) await Promise.resolve() })
})

test('overlap fallback rotation does not leave a second transformed outline', async () => {
  const text = node('text', 100, 100, 300, 80); text.text = 'HELLO SKETCH'
  text.fills = [paint('#111111')]
  const shape = node('rectangle', 120, 110, 160, 90)
  shape.fills = [paint('#888888')]
  boundary.control = {
    apply: () => null,
    end: () => {},
    isActive: () => false,
    covers: () => false,
    feedbackPending: () => false,
  }
  await mountDoc([text, shape])
  await act(async () => editor.select([shape.id]))
  await present(boundary.props!.overlay!.document, true)
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 200, y: 155 }
  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt = turn(start, center, 20)
  await act(async () => pointer('pointermove', pt.x, pt.y))
  await act(async () => {
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) }
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  expect(outline.style.transform).toBe('')
  const points = outline.getAttribute('points')!.trim().split(/\s+/).map(pair => pair.split(',').map(Number))
  expect(points[0][0]).not.toBe(120)
  const preview = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
  expect(preview.dataset.active).toBe('true')
  expect(preview.querySelector(`[data-edit-node="${shape.id}"]`)?.getAttribute('transform')).toContain('matrix(')
  await act(async () => pointer('pointerup', pt.x, pt.y))
})

test('GPU feedback rotation drops the stale GPU overlay so only one outline is shown', async () => {
  const text = node('text', 100, 100, 260, 70); text.text = 'HELLO SKETCH'
  const shape = node('rectangle', 120, 110, 150, 80)
  let sequence = 0
  boundary.control = {
    apply: (_doc, patches) => {
      sequence += 1
      const transform = patches[shape.id]?.transform
      return transform ? { x: 0, y: 0, matrix: transform, rotationFromStart: transform } : { x: 0, y: 0 }
    },
    end: () => {},
    isActive: () => true,
    covers: () => true,
    feedbackPending: () => true,
    inputSequence: () => sequence,
  }
  await mountDoc([text, shape])
  await act(async () => editor.select([shape.id]))
  await present(boundary.props!.overlay!.document, true)
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 195, y: 150 }
  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt = turn(start, center, 22)
  await act(async () => pointer('pointermove', pt.x, pt.y))
  await act(async () => {
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) }
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  expect(outline.style.transform).toContain('matrix(')
  expect(outline.getAttribute('opacity')).toBe('1')
  expect(boundary.props!.overlay).toBeUndefined()
  await act(async () => pointer('pointerup', pt.x, pt.y))
})
