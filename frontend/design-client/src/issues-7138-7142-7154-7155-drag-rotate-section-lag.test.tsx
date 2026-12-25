// @vitest-environment jsdom
// Mounted Canvas + real Editor/WASM regressions for Linux CPU interactive drag/rotate/section lag:
// - #7138: Sketch Section drag moves both outer and inner Section dashed outlines in lockstep with content
// - #7142: Figma CPU rotation of 矩形 22 rotates content, selection chrome, HUD, and Inspector on frame 1
// - #7155: Sketch CPU rotation of 矩形 22 rotates content, selection chrome, HUD, and Inspector on frame 1
// - #7154: Sketch CPU downward drag of 矩形 22 tracks frame 1 (including deferred transparent Section reparent) and commits exact reparent + undo
// Only the KernelSurface render boundary is doubled; no real Electron/GPU timing claims.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { defaultColorSettings } from './color'
import { Editor } from './engine'
import { allParents, matrixString } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, stroke, type DesignDocument } from './model'
import { shortcutPreference } from './shortcut-preference'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  present: null as ((doc: DesignDocument) => void) | null,
  withReadyCanvas: true,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  const emit = (doc?: DesignDocument) => {
    const props = surface.props
    if (!props?.onPresentation) return
    props.onPresentation({
      ...props,
      ...(doc ? { document: doc } : {}),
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
        surface.present = (doc: DesignDocument) => emit(doc)
      }, [])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          {surface.withReadyCanvas && (
            <canvas width={1200} height={800} style={{ width: '1200px', height: '800px' }} />
          )}
        </div>
      )
    },
  }
})

let root: Root
let mount: HTMLDivElement
let editor: Editor | null = null
let errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
let frameId: number
let origRaf: typeof globalThis.requestAnimationFrame
let origCaf: typeof globalThis.cancelAnimationFrame
let origResizeObserver: typeof globalThis.ResizeObserver | undefined
let origCss: typeof globalThis.CSS | undefined
let origDpr: PropertyDescriptor | undefined

function makeFake2dContext(): CanvasRenderingContext2D {
  return {
    scale() {},
    drawImage() {},
    clearRect() {},
    setTransform() {},
    fillRect() {},
    putImageData() {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(255),
      width,
      height,
      colorSpace: 'srgb' as const,
    }),
  } as unknown as CanvasRenderingContext2D
}

function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const rad = (degrees * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return {
    x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
    y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
  }
}

function parseTranslate(transform: string | null | undefined): [number, number] {
  const match = /translate\(\s*([^,p\s]+)px\s*,\s*([^)p\s]+)px\s*\)/.exec(transform ?? '')
  return match ? [Number(match[1]), Number(match[2])] : [Number.NaN, Number.NaN]
}

function matrixAngleDeg(transformAttr: string | null | undefined): number {
  const match = /matrix\(\s*([^,\s]+)[,\s]+([^,\s]+)/.exec(transformAttr ?? '')
  if (!match) return Number.NaN
  return (Math.atan2(Number(match[2]), Number(match[1])) * 180) / Math.PI
}

beforeEach(() => {
  surface.props = null
  surface.present = null
  surface.withReadyCanvas = true
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  origDpr = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio')
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  origCss = globalThis.CSS
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
  })
  origResizeObserver = globalThis.ResizeObserver
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON() {},
  })
  for (const proto of [Element.prototype, HTMLElement.prototype]) {
    proto.setPointerCapture = () => {}
    proto.hasPointerCapture = () => false
    proto.releasePointerCapture = () => {}
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    ((kind: string) => (kind === '2d' ? makeFake2dContext() : null)) as unknown as HTMLCanvasElement['getContext'],
  )
  frames = new Map()
  frameId = 0
  origRaf = globalThis.requestAnimationFrame
  origCaf = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = ((fn: FrameRequestCallback) => {
    frames.set(++frameId, fn)
    return frameId
  }) as typeof globalThis.requestAnimationFrame
  globalThis.cancelAnimationFrame = ((id: number) => {
    frames.delete(id)
  }) as typeof globalThis.cancelAnimationFrame
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = null
  mount.remove()
  interfacePreference.reset()
  shortcutPreference.reset()
  globalThis.requestAnimationFrame = origRaf
  globalThis.cancelAnimationFrame = origCaf
  if (origResizeObserver !== undefined) Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: origResizeObserver })
  if (origCss !== undefined) Object.defineProperty(globalThis, 'CSS', { configurable: true, value: origCss })
  if (origDpr) Object.defineProperty(globalThis, 'devicePixelRatio', origDpr)
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const preview = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')

function pointer(type: string, x: number, y: number, target: Element = host(), options: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: 31 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.values()]
      frames.clear()
      for (const fn of batch) fn(performance.now())
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }
  })
}

async function waitWarmup() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 200))
  })
  await flushFrames()
}

/** Mirrors `117-resume`: artboard `117`, unfilled outer Section `分区` with nested
 * inner Section `内层分区` + Stack + 3 Labels, overlapping page-root `矩形 22`
 * (238 × 118, X 173, Y 21, solid fill + 1px border), and a far off-screen node. */
function resume117Fixture(opts: { colorManaged?: boolean; includeArtboard?: boolean } = {}) {
  const doc = blank('117-resume')
  doc.schemaVersion = 38
  doc.pages[0].background = '#ffffff'
  if (opts.colorManaged) {
    doc.rasterProfile = 'figma'
    doc.colorManagement = defaultColorSettings()
  }

  const artboard = node('frame', -410, 358, 1922, 1080)
  artboard.name = '117'
  artboard.clip = true
  artboard.fills = [paint('#0a1530')]

  const outerSection = node('section', 248.992, -80, 392, 611)
  outerSection.name = '分区'
  outerSection.fills = []
  outerSection.strokes = []
  outerSection.effects = []

  const innerSection = node('section', 40, 260, 300, 260)
  innerSection.name = '内层分区'
  innerSection.fills = []
  innerSection.strokes = []
  innerSection.effects = []

  const stack = node('frame', 20, 24, 240, 180)
  stack.name = '层叠'
  stack.fills = [paint('#eef2ff')]
  stack.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [12, 12, 12, 12] }

  const label1 = node('rectangle', 12, 12, 120, 32)
  label1.name = 'Label 1'
  label1.fills = [paint('#3b82f6')]
  const label2 = node('rectangle', 12, 52, 120, 32)
  label2.name = 'Label 2'
  label2.fills = [paint('#10b981')]
  const label3 = node('rectangle', 12, 92, 120, 32)
  label3.name = 'Label 3'
  label3.fills = [paint('#f59e0b')]
  stack.children = [label1.id, label2.id, label3.id]
  innerSection.children = [stack.id]
  outerSection.children = [innerSection.id]

  const rect22 = node('rectangle', 173, 21, 238, 118)
  rect22.name = '矩形 22'
  rect22.fills = [paint('#d8d8d8')]
  rect22.strokes = [{ ...stroke('#979797', 1), centerDashes: true }]

  const offscreen = node('rectangle', 5000, 4000, 120, 80)
  offscreen.name = 'FarOffscreen'
  offscreen.fills = [paint('#ef4444')]

  doc.nodes = {
    ...(opts.includeArtboard !== false ? { [artboard.id]: artboard } : {}),
    [outerSection.id]: outerSection,
    [innerSection.id]: innerSection,
    [stack.id]: stack,
    [label1.id]: label1,
    [label2.id]: label2,
    [label3.id]: label3,
    [rect22.id]: rect22,
    [offscreen.id]: offscreen,
  }
  doc.pages[0].children = [
    ...(opts.includeArtboard !== false ? [artboard.id] : []),
    outerSection.id,
    rect22.id,
    offscreen.id,
  ]
  return { doc, artboard, outerSection, innerSection, stack, label1, rect22, offscreen }
}

test.each(['light', 'dark'] as const)(
  '#7138 Sketch Section drag (%s appearance) moves outer and inner Section dashed outlines in lockstep with content',
  async (appearance) => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: appearance, sketchCanvas: appearance })
    const { doc, artboard, outerSection, innerSection } = resume117Fixture({ includeArtboard: true })
    editor = new Editor(doc)
    // Zoom 48% matching the issue report (view places outerSection comfortably in viewport).
    const view = { x: 400, y: 200, zoom: 0.48 }
    editor.set({ view, snap: false, snapPixels: false, pixelGrid: false, grid: false })
    editor.select([outerSection.id])
    await act(async () => {
      root.render(<Canvas editor={editor!} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await waitWarmup()

    const outerOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${outerSection.id}"]`)!
    const innerOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${innerSection.id}"]`)!
    const artboardOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${artboard.id}"]`)!
    expect(mount.querySelector(`[data-section-outline="${outerSection.id}"]`)).not.toBeNull()
    expect(mount.querySelector(`[data-section-outline="${innerSection.id}"]`)).not.toBeNull()
    expect(innerOwner().getAttribute('data-frame-title-ancestors')).toContain(outerSection.id)

    // Press in blank interior of outer Section (top-right empty area inside 392x611) and drag right.
    const startWorld = { x: 248.992 + 340, y: -80 + 180 }
    const startScreen = { x: view.x + startWorld.x * view.zoom, y: view.y + startWorld.y * view.zoom }
    const dxScreen = 96 // 200 world units at zoom 0.48
    const dyScreen = 12 // 25 world units at zoom 0.48
    await act(async () => pointer('pointerdown', startScreen.x, startScreen.y))
    await act(async () => pointer('pointermove', startScreen.x + dxScreen, startScreen.y + dyScreen))
    await flushFrames()

    // Direct-DOM SVG move must stay visible after React flushes sketchMoveHideChrome!
    expect(preview().dataset.directMove).toBe('true')
    expect(preview().dataset.directMoveKind).toBe('svg')
    expect(preview().style.visibility).toBe('visible')
    expect(outline()).toBeNull() // Sketch hides blue selection chrome while moving

    // Content node moved AND both outer & inner Section dashed borders moved in exact world lockstep!
    const movedNode = preview().querySelector<SVGElement>(`[data-edit-node="${outerSection.id}"]`)
    expect(movedNode?.getAttribute('transform')).toBeTruthy()
    const [m1OuterX, m1OuterY] = parseTranslate(outerOwner().style.transform)
    const [m1InnerX, m1InnerY] = parseTranslate(innerOwner().style.transform)
    expect(outerOwner().style.visibility).not.toBe('hidden')
    expect(innerOwner().style.visibility).not.toBe('hidden')
    expect(m1OuterX).toBeCloseTo(200, 4)
    expect(m1OuterY).toBeCloseTo(25, 4)
    expect(m1InnerX).toBeCloseTo(200, 4)
    expect(m1InnerY).toBeCloseTo(25, 4)
    expect(artboardOwner().style.transform).toBe('')

    // Second pointer sample continues tracking seamlessly.
    await act(async () => pointer('pointermove', startScreen.x + dxScreen + 48, startScreen.y + dyScreen))
    await flushFrames()
    const [m2OuterX, m2OuterY] = parseTranslate(outerOwner().style.transform)
    const [m2InnerX, m2InnerY] = parseTranslate(innerOwner().style.transform)
    expect(m2OuterX).toBeCloseTo(300, 4)
    expect(m2OuterY).toBeCloseTo(25, 4)
    expect(m2InnerX).toBeCloseTo(300, 4)
    expect(m2InnerY).toBeCloseTo(25, 4)
    expect(preview().style.visibility).toBe('visible')

    // Release commits at new coordinates, restores CSS transforms, and restores selection outline.
    await act(async () => pointer('pointerup', startScreen.x + dxScreen + 48, startScreen.y + dyScreen))
    await flushFrames()
    expect(editor.state.doc.nodes[outerSection.id].transform[4]).toBeCloseTo(248.992 + 300, 4)
    expect(editor.state.doc.nodes[outerSection.id].transform[5]).toBeCloseTo(-80 + 25, 4)
    expect(outerOwner().style.transform).toBe('')
    expect(innerOwner().style.transform).toBe('')
    expect(outerOwner().firstElementChild?.getAttribute('transform')).toContain(String(248.992 + 300))
    expect(outline()).not.toBeNull()

    await act(async () => editor!.undo())
    expect(editor.state.doc.nodes[outerSection.id].transform[4]).toBeCloseTo(248.992, 4)
  },
)

test('#7138 Sketch multi-Section bitmap follow (group-drag-preview) moves outer and inner dashed outlines instead of concealing or freezing them', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  // Multi-selection of two isolated Sections deterministically engages mountGroupDragPreview
  // (retainedSvgMove and d.followPlan only apply to single-node selections).
  const doc = blank('Isolated Sketch Sections')
  doc.pages[0].background = '#ffffff'
  const outerSection = node('section', 100, 80, 260, 220)
  outerSection.name = '分区'
  outerSection.fills = []
  outerSection.strokes = []
  const innerSection = node('section', 20, 20, 140, 100)
  innerSection.name = '内层分区'
  innerSection.fills = []
  innerSection.strokes = []
  const box = node('rectangle', 16, 16, 80, 40)
  box.fills = [paint('#3b82f6')]
  innerSection.children = [box.id]
  outerSection.children = [innerSection.id]
  const secondSection = node('section', 420, 80, 120, 120)
  secondSection.name = '分区 2'
  secondSection.fills = []
  secondSection.strokes = []
  const box2 = node('rectangle', 16, 16, 60, 40)
  box2.fills = [paint('#10b981')]
  secondSection.children = [box2.id]
  const stationary = node('section', 760, 80, 140, 120)
  stationary.name = '静止分区'
  stationary.fills = []
  stationary.strokes = []
  doc.nodes = {
    [outerSection.id]: outerSection,
    [innerSection.id]: innerSection,
    [box.id]: box,
    [secondSection.id]: secondSection,
    [box2.id]: box2,
    [stationary.id]: stationary,
  }
  doc.pages[0].children = [outerSection.id, secondSection.id, stationary.id]

  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
  editor.select([outerSection.id, secondSection.id])
  await act(async () => {
    root.render(<Canvas editor={editor!} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()

  const outerOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${outerSection.id}"]`)!
  const innerOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${innerSection.id}"]`)!
  const secondOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${secondSection.id}"]`)!
  const stationaryOwner = () => mount.querySelector<SVGElement>(`[data-frame-title-owner="${stationary.id}"]`)!

  // Drag from the gap between the two selected sections inside their union box.
  await act(async () => pointer('pointerdown', 390, 130))
  await act(async () => pointer('pointermove', 480, 150))
  await flushFrames()

  expect(mount.querySelector('[data-testid="group-drag-preview"]')).not.toBeNull()
  expect(outerOwner().style.visibility).not.toBe('hidden')
  expect(innerOwner().style.visibility).not.toBe('hidden')
  expect(secondOwner().style.visibility).not.toBe('hidden')
  expect(outerOwner().style.transform).toBe('translate(90px,20px)')
  expect(innerOwner().style.transform).toBe('translate(90px,20px)')
  expect(secondOwner().style.transform).toBe('translate(90px,20px)')
  expect(stationaryOwner().style.transform).toBe('')

  await act(async () => pointer('pointerup', 480, 150))
  await flushFrames()
  expect(editor.state.doc.nodes[outerSection.id].transform.slice(4)).toEqual([190, 100])
  expect(editor.state.doc.nodes[secondSection.id].transform.slice(4)).toEqual([510, 100])
  expect(outerOwner().style.transform).toBe('')
  expect(innerOwner().style.transform).toBe('')
  expect(secondOwner().style.transform).toBe('')
})

test.each(['light', 'dark'] as const)(
  '#7142 Figma CPU rotation of 矩形 22 (%s appearance) rotates node, outline, HUD, and Inspector immediately on frame 1',
  async (appearance) => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: appearance, sketchCanvas: appearance })
    const { doc, rect22, offscreen } = resume117Fixture({ colorManaged: true })
    editor = new Editor(doc)
    editor.set({ view: { x: 200, y: 200, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
    editor.select([rect22.id])
    await act(async () => {
      root.render(<Canvas editor={editor!} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await waitWarmup()

    const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
    expect(handle).not.toBeNull()
    const startWorld = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
    const view = editor.state.view
    const startScreen = { x: view.x + startWorld.x * view.zoom, y: view.y + startWorld.y * view.zoom }
    const centerScreen = { x: view.x + (173 + 238 / 2) * view.zoom, y: view.y + (21 + 118 / 2) * view.zoom }

    await act(async () => pointer('pointerdown', startScreen.x, startScreen.y, handle))
    const m1 = turn(startScreen, centerScreen, 25)
    await act(async () => pointer('pointermove', m1.x, m1.y))
    await flushFrames()

    // Frame 1 must immediately engage pre-warmed direct-DOM SVG rotation — never stall at 0°!
    expect(preview().dataset.directMove).toBe('true')
    expect(preview().dataset.directMoveKind).toBe('svg')
    expect(preview().style.visibility).toBe('visible')
    expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()

    const paintedNode = preview().querySelector<SVGElement>(`[data-edit-node="${rect22.id}"]`)
    expect(matrixAngleDeg(paintedNode?.getAttribute('transform'))).toBeCloseTo(25, 1)
    expect(matrixAngleDeg(outline()?.style.transform)).toBeCloseTo(25, 1)
    expect(Number(editor.liveRotation?.textById[rect22.id])).toBeCloseTo(-25, 1)
    expect(editor.liveGeometry?.patches[rect22.id]?.transform?.[1]).toBeCloseTo(Math.sin((25 * Math.PI) / 180), 3)
    expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent).toContain('-25°')

    // Subsequent move continues smoothly to 47° (Figma CCW = -47°).
    const m2 = turn(startScreen, centerScreen, 47)
    await act(async () => pointer('pointermove', m2.x, m2.y))
    await flushFrames()
    expect(matrixAngleDeg(paintedNode?.getAttribute('transform'))).toBeCloseTo(47, 1)
    expect(matrixAngleDeg(outline()?.style.transform)).toBeCloseTo(47, 1)
    expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent).toContain('-47°')

    await act(async () => pointer('pointerup', m2.x, m2.y))
    await flushFrames()
    const committed = editor.state.doc.nodes[rect22.id].transform
    expect((Math.atan2(committed[1], committed[0]) * 180) / Math.PI).toBeCloseTo(47, 1)
    expect(outline()?.style.transform).toBe('')
    expect(preview().dataset.active).toBe('true')
    expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()
    expect(editor.canUndo).toBe(true)

    await act(async () => editor!.undo())
    expect(editor.state.doc.nodes[rect22.id].transform).toEqual([1, 0, 0, 1, 173, 21])
  },
)

test.each(['light', 'dark'] as const)(
  '#7155 Sketch CPU rotation of 矩形 22 (%s appearance) rotates node, outline, HUD, and Inspector immediately on frame 1',
  async (appearance) => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: appearance, sketchCanvas: appearance })
    const { doc, rect22, offscreen } = resume117Fixture({ colorManaged: false })
    editor = new Editor(doc)
    editor.set({ view: { x: 200, y: 200, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
    editor.select([rect22.id])
    await act(async () => {
      root.render(<Canvas editor={editor!} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await waitWarmup()

    const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
    expect(handle).not.toBeNull()
    const startWorld = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
    const view = editor.state.view
    const startScreen = { x: view.x + startWorld.x * view.zoom, y: view.y + startWorld.y * view.zoom }
    const centerScreen = { x: view.x + (173 + 238 / 2) * view.zoom, y: view.y + (21 + 118 / 2) * view.zoom }

    await act(async () => pointer('pointerdown', startScreen.x, startScreen.y, handle))
    const m1 = turn(startScreen, centerScreen, 10)
    await act(async () => pointer('pointermove', m1.x, m1.y))
    await flushFrames()

    expect(preview().dataset.directMove).toBe('true')
    expect(preview().dataset.directMoveKind).toBe('svg')
    expect(preview().style.visibility).toBe('visible')
    expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()

    const paintedNode = preview().querySelector<SVGElement>(`[data-edit-node="${rect22.id}"]`)
    expect(matrixAngleDeg(paintedNode?.getAttribute('transform'))).toBeCloseTo(10, 1)
    expect(matrixAngleDeg(outline()?.style.transform)).toBeCloseTo(10, 1)
    expect(Math.abs(Number(editor.liveRotation?.textById[rect22.id]))).toBeCloseTo(10, 1)
    expect(editor.liveGeometry?.patches[rect22.id]?.transform?.[1]).toBeCloseTo(Math.sin((10 * Math.PI) / 180), 3)
    expect(mount.querySelector('[data-testid="rotation-feedback"]')).not.toBeNull()

    const m2 = turn(startScreen, centerScreen, 46)
    await act(async () => pointer('pointermove', m2.x, m2.y))
    await flushFrames()
    expect(matrixAngleDeg(paintedNode?.getAttribute('transform'))).toBeCloseTo(46, 1)
    expect(matrixAngleDeg(outline()?.style.transform)).toBeCloseTo(46, 1)

    await act(async () => pointer('pointerup', m2.x, m2.y))
    await flushFrames()
    const committed = editor.state.doc.nodes[rect22.id].transform
    expect((Math.atan2(committed[1], committed[0]) * 180) / Math.PI).toBeCloseTo(46, 1)
    expect(outline()?.style.transform).toBe('')

    await act(async () => editor!.undo())
    expect(editor.state.doc.nodes[rect22.id].transform).toEqual([1, 0, 0, 1, 173, 21])
  },
)

test.each(['light', 'dark'] as const)(
  '#7154 Sketch CPU downward drag of 矩形 22 (%s appearance) tracks frame 1 over 分区 and commits exact reparent + undo',
  async (appearance) => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: appearance, sketchCanvas: appearance })
    const { doc, outerSection, rect22, offscreen } = resume117Fixture({ colorManaged: false })
    editor = new Editor(doc)
    editor.set({ view: { x: 200, y: 200, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
    editor.select([rect22.id])
    await act(async () => {
      root.render(<Canvas editor={editor!} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await waitWarmup()

    // Start inside 矩形 22 at X=268 (inside outerSection [248.992..640.992], outside innerSection [288.992..588.992])
    // and drag down +167px so it drops directly into outer 分区 at local X -82.992, Y 268.
    const view = editor.state.view
    const startScreen = { x: view.x + 268, y: view.y + 80 }
    await act(async () => pointer('pointerdown', startScreen.x, startScreen.y))
    await act(async () => pointer('pointermove', startScreen.x - 7, startScreen.y + 60))
    await flushFrames()

    // Even when canvasMovePreview proposes reparenting into unclipped 分区,
    // retained direct-DOM SVG move engages on frame 1 without unmounting warmedSvg
    // and drops any overlapping bitmap follow layer!
    expect(preview().dataset.directMove).toBe('true')
    expect(preview().dataset.directMoveKind).toBe('svg')
    expect(preview().style.visibility).toBe('visible')
    expect(mount.querySelector('[data-testid="gesture-follow"]')).toBeNull()
    expect(preview().querySelector(`[data-edit-node="${offscreen.id}"]`)).toBeNull()
    expect(preview().querySelector(`[data-edit-node="${rect22.id}"]`)?.getAttribute('transform')).toBe(
      matrixString([1, 0, 0, 1, 166, 81]),
    )
    expect(editor.liveGeometry?.patches[rect22.id]?.transform?.[5]).toBeCloseTo(81 - -80, 4)

    await act(async () => pointer('pointermove', startScreen.x - 7, startScreen.y + 167))
    await flushFrames()
    expect(preview().querySelector(`[data-edit-node="${rect22.id}"]`)?.getAttribute('transform')).toBe(
      matrixString([1, 0, 0, 1, 166, 188]),
    )

    // Releasing commits exact reparenting into 分区 with local coordinates!
    await act(async () => pointer('pointerup', startScreen.x - 7, startScreen.y + 167))
    await flushFrames()
    const parentsAfter = allParents(editor.state.doc)
    expect(parentsAfter.get(rect22.id)).toBe(outerSection.id)
    expect(editor.state.doc.nodes[rect22.id].transform[4]).toBeCloseTo(166 - 248.992, 3)
    expect(editor.state.doc.nodes[rect22.id].transform[5]).toBeCloseTo(188 - -80, 3)

    // Undo cleanly returns 矩形 22 to page top-level at X 173, Y 21.
    await act(async () => editor!.undo())
    expect(allParents(editor.state.doc).get(rect22.id)).toBe(editor.state.page)
    expect(editor.state.doc.nodes[rect22.id].transform).toEqual([1, 0, 0, 1, 173, 21])
  },
)

test('#7154 negative control: dragging into a clipped frame still runs live clipped preview instead of deferring reparent', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  const doc = blank('Clipped drop negative control')
  doc.pages[0].background = '#ffffff'
  const clipped = node('frame', 240, 20, 220, 220)
  clipped.name = 'Clipped Frame'
  clipped.clip = true
  clipped.fills = [paint('#e2e8f0')]
  const rect = node('rectangle', 180, 40, 140, 80)
  rect.name = '矩形 22'
  rect.fills = [paint('#3b82f6')]
  doc.nodes = { [clipped.id]: clipped, [rect.id]: rect }
  doc.pages[0].children = [clipped.id, rect.id]

  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false, grid: false })
  editor.select([rect.id])
  await act(async () => {
    root.render(<Canvas editor={editor!} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await waitWarmup()

  await act(async () => pointer('pointerdown', 260, 80))
  await act(async () => pointer('pointermove', 300, 120))
  await flushFrames()

  // Clipped frame must fail closed to live editor.preview so clipping is visible during drag.
  expect(allParents(editor.state.doc).get(rect.id)).toBe(clipped.id)
  expect(preview().dataset.active).toBe('true')
  expect(preview().dataset.directMove).not.toBe('true')

  await act(async () => pointer('pointerup', 300, 120))
  await flushFrames()
  expect(allParents(editor.state.doc).get(rect.id)).toBe(clipped.id)
})
