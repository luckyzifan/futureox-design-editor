// Mounted Canvas regression suite for #2156:
// Real-time smooth rotation preview (own-paint & composited captured layers
// across Figma/Sketch, single & multi-select, ellipse/text/vector/group/rounded
// rect with stroke+effects/opacity<1), instant live selection chrome + angle
// readout tracking (never frozen on stale textures or feedbackPending), exact
// release settle, and clean Esc/Undo cancellation.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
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
  initialPresented: false,
  withReadyCanvas: false,
  gpuControlMode: 'none' as 'none' | 'pending-gpu',
  gpuApplies: 0,
  gpuInputSequence: 0,
  gpuEnds: 0,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      if (props.interaction && boundary.gpuControlMode === 'pending-gpu') {
        const control: GpuMoveControl = {
          apply: (_doc, _patches, _trace, _guides, rotationFromStart) => {
            boundary.gpuApplies += 1
            boundary.gpuInputSequence += 1
            return { x: 0, y: 0, ...(rotationFromStart ? { matrix: rotationFromStart, rotationFromStart } : {}) }
          },
          end: () => { boundary.gpuEnds += 1 },
          isActive: () => !!props.interaction?.active,
          blocksCanvasRefinement: () => false,
          covers: () => true,
          feedbackPending: () => true,
          inputSequence: () => boundary.gpuInputSequence,
        }
        props.interaction.control.current = control
      } else if (props.interaction) {
        props.interaction.control.current = null
      }
      useLayoutEffect(() => {
        if (boundary.initialPresented) return
        boundary.initialPresented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          {boundary.withReadyCanvas && <canvas width={1200} height={800} style={{ width: '1200px', height: '800px' }} />}
        </div>
      )
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let frames: Map<number, FrameRequestCallback>
let frameId: number
let errors: unknown[][]

function makeFake2dContext(): CanvasRenderingContext2D {
  return {
    drawImage: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255
      }
      return { data }
    }),
    setTransform: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D
}

beforeEach(() => {
  boundary.props = null
  boundary.initialPresented = false
  boundary.withReadyCanvas = false
  boundary.gpuControlMode = 'none'
  boundary.gpuApplies = 0
  boundary.gpuInputSequence = 0
  boundary.gpuEnds = 0
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage', 'getComputedStyle',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++frameId, fn)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON() {},
  })
  for (const proto of [dom.window.Element.prototype, dom.window.HTMLElement.prototype]) {
    proto.setPointerCapture = () => {}
    proto.hasPointerCapture = () => false
    proto.releasePointerCapture = () => {}
  }
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    boundary.withReadyCanvas ? makeFake2dContext() : null,
  )
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const rad = (degrees * Math.PI) / 180
  const c = Math.cos(rad), s = Math.sin(rad)
  return {
    x: center.x + (point.x - center.x) * c - (point.y - center.y) * s,
    y: center.y + (point.x - center.x) * s + (point.y - center.y) * c,
  }
}

function pointer(type: string, x: number, y: number, target: Element = host(), options: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: 11 }, isPrimary: { value: true }, pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function key(value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, code: value, bubbles: true, cancelable: true, ...options })
  host().dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}

async function mountScene(nodes: DesignNode[], opts: {
  roots?: string[]
  rasterProfile?: DesignDocument['rasterProfile']
  uiMode?: 'figma' | 'sketch'
} = {}) {
  if (opts.uiMode) interfacePreference.set({ uiMode: opts.uiMode })
  const doc = blank('Rotation 2156')
  if (nodes.some(n => (n.cornerRadius ?? 0) > 0 || n.radii.some(r => r > 0))) doc.schemaVersion = 7
  doc.pages[0].background = '#ffffff'
  if (opts.rasterProfile) doc.rasterProfile = opts.rasterProfile
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = opts.roots ?? nodes.map(n => n.id)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
  boundary.initialPresented = false
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

async function presentExact(doc: DesignDocument, opts: { gpuSelection?: boolean; preview?: boolean } = {}) {
  const p = boundary.props!
  await act(async () => {
    p.onPresentation?.({
      ...p,
      document: doc,
      epoch: p.presentationEpoch!,
      pixelRatio: 1,
      managed: false,
      preview: opts.preview ?? false,
      gpuOverlay: !!opts.gpuSelection,
      gpuOverlayIdentity: opts.gpuSelection ? p.overlay?.uiIdentity : undefined,
      gpuSelectionIdentity: opts.gpuSelection ? p.overlay?.selectionIdentity : undefined,
    })
  })
}

test.each([
  ['figma', 'figma'] as const,
  ['figmaSoftware', 'figma'] as const,
  ['analytic', 'sketch'] as const,
])('solid rectangle live rotation in %s (%s mode) tracks multi-frame angle pill & transform smoothly and settles exact on release', async (rasterProfile, uiMode) => {
  const rect = node('rectangle', 100, 100, 120, 80)
  const before = await mountScene([rect], { rasterProfile, uiMode })
  await act(async () => editor.select([rect.id]))
  const center = { x: 160, y: 140 }
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const observedAngles: string[] = []
  const observedTransforms: string[] = []
  for (const deg of [12, 24, 36, 48, 60]) {
    const pt = turn(start, center, deg)
    await act(async () => pointer('pointermove', pt.x, pt.y))
    await flushFrames()
    const paint = mount.querySelector<HTMLElement>('[data-testid="rotation-source-paint"]')
    expect(paint).not.toBeNull()
    observedTransforms.push(paint!.style.transform)
    observedAngles.push(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent?.trim() ?? '')
  }
  // Every consecutive frame advances both the layer transform and live angle pill (never frozen on frame 1).
  expect(new Set(observedTransforms).size).toBe(5)
  expect(observedAngles).toEqual(uiMode === 'figma' ? ['-12°', '-24°', '-36°', '-48°', '-60°'] : ['12°', '24°', '36°', '48°', '60°'])
  expect(editor.state.doc).toBe(before)

  const endPt = turn(start, center, 60)
  await act(async () => pointer('pointerup', endPt.x, endPt.y))
  const committed = editor.state.doc
  expect(committed.nodes[rect.id].transform).not.toEqual(before.nodes[rect.id].transform)
  // Preview holds cleanly until exact kernel presentation arrives.
  expect(mount.querySelector('[data-testid="rotation-source-preview"]')).not.toBeNull()
  await presentExact(committed)
  expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()

  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test.each(['ellipse', 'text', 'vector', 'group', 'rounded-effects'] as const)(
  'widened composited rotation admits %s layer with 0 per-sample kernel redraws, smooth multi-frame tracking, exact settle, and clean Esc/Undo',
  async kind => {
    boundary.withReadyCanvas = true
    let target: DesignNode
    let nodes: DesignNode[]
    let roots: string[]
    if (kind === 'group') {
      const child = node('ellipse', 10, 10, 60, 40)
      const group = node('group', 120, 120, 80, 60)
      group.children = [child.id]
      target = group
      nodes = [group, child]
      roots = [group.id]
    } else if (kind === 'rounded-effects') {
      const card = node('rectangle', 120, 120, 100, 70)
      card.radii = [14, 14, 14, 14]
      card.opacity = 0.8
      card.strokes = [{ id: 's1', paint: paint('#222222'), width: 3, visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
      card.effects = [{ ...effect('shadow'), radius: 5, x: 0, y: 3, spread: 0 }]
      target = card
      nodes = [card]
      roots = [card.id]
    } else {
      target = node(kind, 120, 120, 100, 70)
      nodes = [target]
      roots = [target.id]
    }

    const before = await mountScene(nodes, { roots, rasterProfile: 'figma' })
    await act(async () => editor.select([target.id]))
    const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
    const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
    const center = { x: 165, y: 155 }

    // 1. Live drag -> verify composited sprite transforms across 3 angles & Esc cancels with 0 ghosting.
    await act(async () => pointer('pointerdown', start.x, start.y, handle))
    const transforms: string[] = []
    for (const deg of [15, 30, 45]) {
      const pt = turn(start, center, deg)
      await act(async () => pointer('pointermove', pt.x, pt.y))
      await flushFrames()
      const sprite = mount.querySelector<HTMLElement>('[data-testid="rotation-composite-sprite"]')
      expect(sprite).not.toBeNull()
      transforms.push(sprite!.style.transform)
    }
    expect(new Set(transforms).size).toBe(3)
    expect(editor.state.doc).toBe(before)

    await act(async () => key('Escape'))
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)

    // 2. Second drag -> release commits exact transform, exact presentation replaces preview, Undo restores exact original.
    await act(async () => pointer('pointerdown', start.x, start.y, handle))
    const finalPt = turn(start, center, 40)
    await act(async () => pointer('pointermove', finalPt.x, finalPt.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).not.toBeNull()
    await act(async () => pointer('pointerup', finalPt.x, finalPt.y))
    const committed = editor.state.doc
    expect(committed.nodes[target.id].transform).not.toEqual(before.nodes[target.id].transform)
    expect(editor.canUndo).toBe(true)
    await presentExact(committed)
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()

    await act(async () => editor.undo())
    expect(editor.state.doc).toEqual(before)
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  },
)

test('CPU frame rotation paints the published live transform, not only the captured selection tile', async () => {
  boundary.withReadyCanvas = true
  const a = node('rectangle', 10, 10, 50, 40)
  const b = node('rectangle', 60, 90, 60, 40)
  const frame = node('frame', 80, 80, 200, 180)
  frame.children = [a.id, b.id]
  const before = await mountScene([frame, a, b], { roots: [frame.id], rasterProfile: 'analytic' })
  await act(async () => editor.select([frame.id]))
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 180, y: 170 }

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt = turn(start, center, 35)
  await act(async () => pointer('pointermove', pt.x, pt.y))
  await flushFrames()

  // On the CPU presentation the rotated frame must be painted by the live
  // document scene, not a captured leaf tile that can leave the frame itself
  // upright while only its selection polygon follows the pointer.
  expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-source-paint"]')).toBeNull()
  const paint = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
  expect(paint.dataset.active).toBe('true')
  expect(paint.style.visibility).toBe('visible')
  const frameGroup = paint.querySelector<SVGGElement>(`[data-edit-node="${frame.id}"]`)
  expect(frameGroup).not.toBeNull()
  const painted = frameGroup!.getAttribute('transform')!
  const live = editor.state.doc.nodes[frame.id].transform
  expect(live[1]).not.toBe(0)
  expect(live[2]).not.toBe(0)
  expect(painted).toBe(`matrix(${live.join(' ')})`)

  await act(async () => pointer('pointerup', pt.x, pt.y))
  expect(editor.state.doc.nodes[frame.id].transform).toEqual(live)
  await presentExact(editor.state.doc)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('multi-selection composited rotation lifts independent sprites, rotates member outlines, settles exact, and undoes cleanly', async () => {
  boundary.withReadyCanvas = true
  const a = node('ellipse', 80, 100, 80, 60)
  const stationary = node('rectangle', 210, 100, 40, 40)
  const b = node('text', 310, 100, 90, 50)
  const before = await mountScene([a, stationary, b], { rasterProfile: 'figma' })
  await act(async () => editor.select([a.id, b.id]))

  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 240, y: 130 }

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt1 = turn(start, center, 20)
  await act(async () => pointer('pointermove', pt1.x, pt1.y))
  await flushFrames()

  const preview = mount.querySelector<HTMLElement>('[data-testid="rotation-composite-preview"]')
  expect(preview).not.toBeNull()
  expect(preview!.dataset.spriteCount).toBe('2')
  expect(mount.querySelectorAll('[data-testid="rotation-composite-sprite"]')).toHaveLength(2)
  expect(mount.querySelectorAll('[data-testid="rotation-composite-member"]')).toHaveLength(2)
  expect(editor.state.doc).toBe(before)

  const pt2 = turn(start, center, 50)
  await act(async () => pointer('pointermove', pt2.x, pt2.y))
  await flushFrames()
  const memberPointsAt50 = [...mount.querySelectorAll('[data-testid="rotation-composite-member"]')].map(el => el.getAttribute('points'))
  expect(memberPointsAt50.every(Boolean)).toBe(true)

  await act(async () => pointer('pointerup', pt2.x, pt2.y))
  expect(editor.state.doc.nodes[a.id].transform).not.toEqual(before.nodes[a.id].transform)
  expect(editor.state.doc.nodes[b.id].transform).not.toEqual(before.nodes[b.id].transform)
  expect(editor.state.doc.nodes[stationary.id]).toEqual(before.nodes[stationary.id])
  await presentExact(editor.state.doc)
  expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()

  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('gpuMove rotation with feedbackPending=true tracks selection chrome and angle readout immediately without waiting or jittering backwards', async () => {
  boundary.gpuControlMode = 'pending-gpu'
  const a = node('ellipse', 100, 100, 100, 80)
  const overlapping = node('rectangle', 140, 120, 80, 60)
  const before = await mountScene([a, overlapping], { rasterProfile: 'figma' })
  await act(async () => editor.select([a.id]))
  // Start with GPU owning the resting selection outline (like real Electron WebGPU).
  await presentExact(before, { gpuSelection: true })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('0')

  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 150, y: 140 }

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  // Resting pointerdown before motion keeps GPU outline ownership without double-drawing.
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('0')

  const pt1 = turn(start, center, 20)
  await act(async () => pointer('pointermove', pt1.x, pt1.y))
  await flushFrames()
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  // Once rotation moves, DOM outline is visible (opacity=1) and IMMEDIATELY rotated despite feedbackPending()===true!
  expect(outline.getAttribute('opacity')).toBe('1')
  expect(outline.style.transform).toContain('matrix(')
  const transformAt20 = outline.style.transform
  expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent?.trim()).toBe('-20°')

  const pt2 = turn(start, center, 55)
  await act(async () => pointer('pointermove', pt2.x, pt2.y))
  await flushFrames()
  const transformAt55 = outline.style.transform
  expect(transformAt55).toContain('matrix(')
  expect(transformAt55).not.toBe(transformAt20)
  expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent?.trim()).toBe('-55°')

  // A stale older GPU pose ACK (sequence 1 while live input is at sequence 2) MUST NOT snap chrome backwards!
  await act(async () => {
    boundary.props?.interaction?.onPosePresented?.({
      sequence: 1,
      offset: { x: 0, y: 0, matrix: [1, 0, 0, 1, 0, 0] },
      document: editor.state.doc,
      epoch: boundary.props.interaction.epoch,
      control: boundary.props.interaction.control.current!,
      latencyMs: 12,
    })
  })
  expect(outline.style.transform).toBe(transformAt55)

  // Release commits exact transform and keeps transform until exact frame presents, then clears cleanly.
  await act(async () => pointer('pointerup', pt2.x, pt2.y))
  const committed = editor.state.doc
  expect(committed.nodes[a.id].transform).not.toEqual(before.nodes[a.id].transform)
  await presentExact(committed)
  expect(outline.style.transform).toBe('')
})

test('editor.preview fallback rotation never freezes chromeDocument or outline corners onto the stale pre-rotation frame', async () => {
  // No ready canvas (composite capture unavailable) and no gpuMove (CPU fallback path).
  const shape = node('ellipse', 100, 100, 120, 80)
  const before = await mountScene([shape], { rasterProfile: 'analytic' })
  await act(async () => editor.select([shape.id]))
  await presentExact(before)

  const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  const beforePoints = outline().getAttribute('points')
  expect(outline().getAttribute('data-selection-held')).toBeNull()

  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 160, y: 140 }

  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt1 = turn(start, center, 35)
  await act(async () => pointer('pointermove', pt1.x, pt1.y))
  await flushFrames()

  // Even though presented.document is STILL `before` (no new pixel frame returned yet),
  // selection outline MUST immediately reflect the 35° rotated pose (not frozen at beforePoints)!
  expect(outline().getAttribute('data-selection-held')).toBeNull()
  const pointsAt35 = outline().getAttribute('points')
  expect(pointsAt35).not.toBe(beforePoints)

  // Escape cancels cleanly back to exact original pose.
  await act(async () => key('Escape'))
  expect(editor.state.doc).toEqual(before)
  expect(outline().getAttribute('points')).toBe(beforePoints)
})

test('#6707 selecting another layer during held rotation retires old sprite and restores new selection handles',async()=>{
  boundary.withReadyCanvas=true
  const a=node('ellipse',80,100,80,60),b=node('rectangle',310,100,90,50)
  await mountScene([a,b],{rasterProfile:'figma'})
  await act(async()=>editor.select([a.id]))
  const handle=mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start={x:Number(handle.dataset.anchorX),y:Number(handle.dataset.anchorY)}
  const pt=turn(start,{x:120,y:130},35)
  await act(async()=>pointer('pointerdown',start.x,start.y,handle))
  await act(async()=>pointer('pointermove',pt.x,pt.y))
  await flushFrames()
  const preview=mount.querySelector('[data-testid="rotation-composite-preview"],[data-testid="rotation-source-paint"]')
  expect(preview).not.toBeNull()
  await act(async()=>pointer('pointerup',pt.x,pt.y))
  expect(mount.querySelector('[data-testid="rotation-composite-preview"],[data-testid="rotation-source-paint"]')).not.toBeNull()
  await act(async()=>editor.select([a.id]))
  expect(mount.querySelector('[data-testid="rotation-composite-preview"],[data-testid="rotation-source-paint"]')).not.toBeNull()
  await act(async()=>editor.select([b.id]))
  expect(editor.state.selection).toEqual([b.id])
  expect(mount.querySelector('[data-testid="rotation-composite-preview"],[data-testid="rotation-source-paint"]')).toBeNull()
  const outlines=[...mount.querySelectorAll<SVGElement>('[data-testid="canvas-selection-outline"]')]
  expect(outlines.length).toBeGreaterThan(0)
  for(const outline of outlines)expect(outline.style.visibility).not.toBe('hidden')
  expect(mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')?.style.visibility).not.toBe('hidden')
})

test.each([['layout',false],['page',false],['new-document',false],['escape',false],['pan',false],['zoom',false],['pan',true],['zoom',true]] as const)('#6707 held rotation retires on %s camera-free=%s without waiting for stale presentation',async(mode,cameraFree)=>{
  vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE',cameraFree?'1':'0')
  try {
  boundary.withReadyCanvas=true
  const a=node('ellipse',80,100,80,60)
  const first=await mountScene([a],{rasterProfile:'figma'})
  let secondPage:string|undefined
  if(mode==='page'){
    await act(async()=>{expect(editor.addPage()).toBe(true)})
    secondPage=editor.state.page
    expect(secondPage).not.toBe(first.pages[0].id)
    await act(async()=>editor.set({page:first.pages[0].id,view:{x:0,y:0,zoom:1}}))
    await presentExact(editor.state.doc)
  }
  await act(async()=>editor.select([a.id]))
  const handle=mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start={x:Number(handle.dataset.anchorX),y:Number(handle.dataset.anchorY)}
  const pt=turn(start,{x:120,y:130},35)
  const held=()=>mount.querySelector('[data-testid="rotation-composite-preview"],[data-testid="rotation-source-paint"]')
  await act(async()=>pointer('pointerdown',start.x,start.y,handle))
  await act(async()=>pointer('pointermove',pt.x,pt.y));await flushFrames()
  expect(held()).not.toBeNull()
  await act(async()=>pointer('pointerup',pt.x,pt.y))
  expect(held()).not.toBeNull()
  if(mode==='layout')await act(async()=>interfacePreference.set({uiMode:'sketch'}))
  if(mode==='page')await act(async()=>editor.set({page:secondPage!}))
  if(mode==='new-document')await act(async()=>editor.load(blank('new doc')))
  if(mode==='escape')await act(async()=>key('Escape'))
  if(mode==='pan')await act(async()=>editor.set({view:{...editor.state.view,x:editor.state.view.x+20}}))
  if(mode==='zoom')await act(async()=>editor.set({view:{...editor.state.view,zoom:1.2}}))
  expect(held()).toBeNull()
  } finally { vi.unstubAllEnvs() }
})

test.each([5,120])('#6707 rotation screenshot crop avoids sibling overlap at gap %s',async(gap)=>{
  boundary.withReadyCanvas=true
  const a=node('ellipse',80,100,100,100),b=node('rectangle',180+gap,100,80,100)
  const before=await mountScene([a,b],{rasterProfile:'figma'})
  await act(async()=>editor.select([a.id]))
  const handle=mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  const start={x:Number(handle.dataset.anchorX),y:Number(handle.dataset.anchorY)}
  const pt=turn(start,{x:130,y:150},45)
  await act(async()=>pointer('pointerdown',start.x,start.y,handle))
  await act(async()=>pointer('pointermove',pt.x,pt.y));await flushFrames()
  const sprite=mount.querySelector('[data-testid="rotation-composite-preview"]')
  if(gap===5)expect(sprite).toBeNull()
  else expect(sprite).not.toBeNull()
  await act(async()=>pointer('pointerup',pt.x,pt.y))
  expect(editor.state.doc.nodes[a.id].transform).not.toEqual(before.nodes[a.id].transform)
  expect(editor.state.doc.nodes[b.id]).toEqual(before.nodes[b.id])
  await act(async()=>editor.undo())
  expect(editor.state.doc).toEqual(before)
})
