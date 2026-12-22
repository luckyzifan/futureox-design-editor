// @vitest-environment jsdom
// Mounted regression suite for #5175: an inspector rotation committed on a text
// layer inside a horizontal auto-layout frame must immediately tilt the canvas
// preview and selection chrome in Sketch mode even when the page background is
// projected to Sketch paper and the exact CPU frame is still pending.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { selectionChromeLocalBounds } from './canvas-view'
import { apply, boxPoints } from './geometry'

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
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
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
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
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
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  surface.props = null
  surface.presentedInitial = false
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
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
  const doc = blank('Sketch rotation 5175')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', 0, 0, 168, 102)
  frame.name = 'Frame 46'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 12], gap: 8, align: 'unsafe-center' }
  frame.sizing = { ...defaultSizing(), width: 'hug', height: 'fixed' }
  const flag = node('rectangle', 0, 0, 24, 24)
  flag.name = 'flag'
  const text = node('text', 44, 26.5, 124, 49)
  text.name = 'v3.8.0'
  text.text = 'v3.8.0 🎉'
  text.fontSize = 16
  text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  frame.children = [flag.id, text.id]
  doc.nodes = { [frame.id]: frame, [flag.id]: flag, [text.id]: text }
  doc.pages[0].children = [frame.id]
  return { doc, frame, text }
}

async function presentExact(doc: DesignDocument) {
  const props = surface.props!
  await act(async () => {
    props.onPresentation?.({
      ...props,
      document: doc,
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      preview: false,
    })
  })
}

const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const field = (label: string) => mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!

test('#5175 Sketch paper projection previews committed inspector rotation and selection before CPU frame arrives', async () => {
  const { doc, frame, text } = fixture()
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
  editor.select([text.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(surface.props).not.toBeNull()
  await presentExact(editor.state.doc)
  const beforePoints = outline().getAttribute('points')
  expect(beforePoints).toBeTruthy()
  expect(field('Y').getAttribute('aria-valuenow')).toBe('26.5')

  const angle = mount.querySelector<HTMLInputElement>('aside.inspector input[aria-label*="°"]')!
  await act(async () => {
    angle.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(angle, '30')
    angle.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    angle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  const committed = editor.state.doc.nodes[text.id]
  expect(committed.transform[0]).toBeCloseTo(Math.cos(Math.PI / 6), 6)
  expect(committed.transform[1]).toBeCloseTo(0.5, 6)
  expect(committed.transform[4]).toBeCloseTo(68.5, 4)
  expect(committed.transform[5]).toBeCloseTo(-1.217622392718745, 4)
  expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(175.8871500692704, 4)
  // Inspector position follows the committed parent-space bounds.
  expect(field('X').getAttribute('aria-valuenow')).toBe('44')
  expect(Number(field('Y').getAttribute('aria-valuenow'))).toBeCloseTo(-1.217622392718745, 4)

  // The exact CPU surface has not presented the committed document yet, so the
  // DOM edit preview must own both pixels and selection chrome now.
  const preview = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
  expect(preview.dataset.active).toBe('true')
  expect(preview.style.visibility).toBe('visible')
  expect(preview.style.background).not.toBe('rgb(255, 255, 255)')
  expect(preview.style.background).toContain('245')
  const afterPoints = outline().getAttribute('points')
  expect(afterPoints).not.toBe(beforePoints)
  const corners = afterPoints!.trim().split(/\s+/).map(pair => pair.split(',').map(Number))
  const expectedCorners = boxPoints(selectionChromeLocalBounds(editor.state.doc, text.id))
    .map(point => apply(committed.transform, point))
  expect(corners).toHaveLength(4)
  for (let i = 0; i < 4; i++) {
    expect(corners[i][0]).toBeCloseTo(expectedCorners[i].x, 4)
    expect(corners[i][1]).toBeCloseTo(expectedCorners[i].y, 4)
  }
  const previewText = preview.querySelector<SVGGElement>(`[data-edit-node="${text.id}"]`)
  expect(previewText).not.toBeNull()
  expect(previewText!.getAttribute('transform')).toBe(`matrix(${committed.transform.join(' ')})`)

  await presentExact(editor.state.doc)
  expect(mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!.dataset.active).toBe('false')
  expect(outline().getAttribute('points')).toBe(afterPoints)

  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].transform).toEqual([1, 0, 0, 1, 44, 26.5])
  expect(outline().getAttribute('points')).toBe(beforePoints)
  expect(mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!.dataset.active).toBe('true')
  await presentExact(editor.state.doc)
  expect(mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!.dataset.active).toBe('false')
})
