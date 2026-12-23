// @vitest-environment jsdom
// Mounted regression suite for #5302: while the transient edit preview owns a
// drag in Figma dark layout, a nested rotated, clipped frame's fill and child
// text must share the same SVG transform chain. Switching layout before the
// exact frame arrives must not move that offset onto a CSS-composited SVG.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultSizing, defaultTextStyle, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { apply, worldMatrix } from './geometry'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  presentedInitial: false,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        if (surface.presentedInitial) return
        surface.presentedInitial = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary" />
    },
  }
})

let root: Root
let mount: HTMLDivElement
let editor: Editor
let restoreRaf: (() => void) | undefined

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const animationFrame = globalThis.requestAnimationFrame
  const cancelFrame = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = (() => 1) as typeof globalThis.requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => {}) as typeof globalThis.cancelAnimationFrame
  restoreRaf = () => {
    globalThis.requestAnimationFrame = animationFrame
    globalThis.cancelAnimationFrame = cancelFrame
  }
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
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as unknown as { CSS: { escape: (value: string) => string } }).CSS = {
    escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`),
  }
  surface.props = null
  surface.presentedInitial = false
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'dark', sketchCanvas: 'light' })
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
  restoreRaf?.()
  vi.restoreAllMocks()
})

function fixture() {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.pages[0].name = 'Cover'
  doc.pages[0].background = '#004080'
  // A standard-color second page makes Figma dark project the display document.
  doc.pages.push({ id: '00000000-0000-4000-8000-000000000002', name: 'Typography', background: '#ffffff', children: [] })
  const cover = node('frame', -1960, -1367, 1280, 770)
  cover.name = 'Cover'
  cover.clip = true
  cover.fills = [paint('#004d99')]
  const group = node('group', -24, -12, 500, 400)
  group.name = 'Group 1'
  group.fills = []
  const frame = node('frame', 0, 0, 320, 140)
  frame.name = 'Plugin sample'
  frame.clip = true
  frame.fills = [paint('#3459d4')]
  const angle = 30 * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle), cx = 160, cy = 70
  // World origin (72, 64) rotated around its own center inside a translated
  // group: Figma X 58.44 / Y -6.62 before the drag.
  frame.transform = [cos, sin, -sin, cos, 96 + cx - (cos * cx - sin * cy), 76 + cy - (sin * cx + cos * cy)]
  const text = node('text', 24, 48, 171, 36)
  text.name = 'Futureox'
  text.text = 'Futureox'
  text.fontSize = 28
  text.fills = [paint('#ffffff')]
  text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  frame.children = [text.id]
  group.children = [frame.id]
  doc.nodes = { [cover.id]: cover, [group.id]: group, [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [cover.id, group.id]
  return { doc, frame, text }
}

const previewHost = () => {
  const preview = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')
  if (!preview) throw new Error('preview host not mounted')
  return preview
}

function previewLayers() {
  return [...previewHost().children].filter((element): element is SVGSVGElement => element.tagName.toLowerCase() === 'svg')
}

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 11 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!canvas) throw new Error('canvas not mounted')
  canvas.dispatchEvent(event)
}

function translation(value: string | null) {
  const match = /^translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)$/.exec(value || '')
  if (!match) throw new Error(`unexpected transform: ${value}`)
  return match.slice(1).map(Number)
}

function expectPreviewChain(layers: SVGSVGElement[], frameId: string, textId: string, expectedMatrix: string, offset: { x: number; y: number }) {
  expect(layers).toHaveLength(2)
  const [background, foreground] = layers
  expect(background.querySelector(`[data-edit-node="${frameId}"]`)).toBeNull()
  expect(background.querySelector('path[fill="#3459d4"]')).toBeNull()
  expect(foreground.querySelector(`[data-edit-node="${frameId}"]`)).not.toBeNull()
  // The drag offset must not promote the foreground <svg> into a CSS layer.
  expect(foreground.style.transform).toBe('')
  expect(foreground.style.willChange).toBe('')
  expect(foreground.getAttribute('style') || '').not.toContain('will-change')
  expect(foreground.getAttribute('style') || '').not.toContain('translate(')
  const [tx, ty, scale] = translation(foreground.firstElementChild?.getAttribute('transform') || null)
  expect(tx).toBeCloseTo(offset.x, 5)
  expect(ty).toBeCloseTo(200 + offset.y, 5)
  expect(scale).toBe(1)
  const visualFrame = foreground.querySelector<SVGElement>(`#visual-${frameId}`)
  const visualText = foreground.querySelector<SVGElement>(`#visual-${textId}`)
  expect(visualFrame).not.toBeNull()
  expect(visualText).not.toBeNull()
  expect(visualFrame!.getAttribute('transform')).toBe(expectedMatrix)
  expect(visualText!.getAttribute('transform')).toBe('matrix(1 0 0 1 24 48)')
  expect(visualFrame!.querySelector(`use[href="#surface-${frameId}"]`)).not.toBeNull()
  expect(visualFrame!.querySelector(`use[href="#visual-${textId}"]`)).not.toBeNull()
  expect(foreground.querySelector(`#surface-${frameId} path[fill="#3459d4"]`)).not.toBeNull()
}

test('#5302 nested rotated frame drag preview keeps fill and text in one SVG transform', async () => {
  const { doc, frame, text } = fixture()
  editor.load(doc)
  editor.set({ view: { x: 0, y: 200, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
  editor.select([frame.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /></PendingEditContext.Provider>)
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })
  expect(previewHost().dataset.active).toBe('false')
  const baseDocument = editor.state.doc
  const baseWorld = worldMatrix(baseDocument, frame.id)
  const baseMatrix = `matrix(${baseWorld.join(' ')})`
  const center = apply(baseWorld, { x: 160, y: 70 })
  const start = { x: center.x, y: center.y + 200 }
  const dx = -48.4359353944898
  const dy = -52.37822173508928
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => pointer('pointermove', start.x - 20, start.y - 22))
  await act(async () => pointer('pointermove', start.x + dx, start.y + dy))
  await act(async () => pointer('pointerup', start.x + dx, start.y + dy))

  const afterWorld = worldMatrix(editor.state.doc, frame.id)
  const offset = { x: afterWorld[4] - baseWorld[4], y: afterWorld[5] - baseWorld[5] }
  expect(offset.x).toBeCloseTo(dx, 4)
  expect(offset.y).toBeCloseTo(dy, 4)
  expect(previewHost().dataset.active).toBe('true')
  expect(previewHost().dataset.layered).toBe('true')
  expect(previewHost().style.visibility).toBe('visible')
  expect(mount.querySelector('.canvas-edit-status')?.textContent).toBe('Edit preview · refining')
  expectPreviewChain(previewLayers(), frame.id, text.id, baseMatrix, offset)

  // The paper projection changes with layout, but the still-pending frame
  // must keep the same shared rotated SVG transform chain in Sketch layout.
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    for (let index = 0; index < 4; index++) await Promise.resolve()
  })
  expect(previewHost().dataset.active).toBe('true')
  expect(previewHost().dataset.layered).toBe('true')
  expectPreviewChain(previewLayers(), frame.id, text.id, baseMatrix, offset)
})
