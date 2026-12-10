// Mounted Canvas + Editor/WASM lockstep tests for Figma selection chrome vs
// presented GPU frames during resize, corner-radius, multi-select, and pose release.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { moveCanvasFeedback } from './canvas-move-feedback'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { GpuMoveControl } from './kernel/interaction-layers'
import { ResidentPresentation } from './kernel/resident-presentation'
import type { PresentedFrame } from './kernel/Surface'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

const boundary = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  initialPresented: false,
  gpuCovers: true,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      if (props.interaction) {
        const control: GpuMoveControl = {
          apply: () => ({ x: 0, y: 0 }),
          end: () => {},
          isActive: () => !!props.interaction?.active && boundary.gpuCovers,
          blocksCanvasRefinement: () => false,
          covers: () => boundary.gpuCovers,
          feedbackPending: () => true,
          inputSequence: () => 1,
        }
        props.interaction.control.current = control
      }
      useLayoutEffect(() => {
        if (boundary.initialPresented) return
        boundary.initialPresented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 2,
          managed: false,
        })
      }, [props])
      return <div data-testid="surface-boundary" />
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

beforeEach(() => {
  boundary.props = null
  boundary.initialPresented = false
  boundary.gpuCovers = true
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'PointerEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 2)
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
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    width: 1200,
    height: 800,
    x: 0,
    y: 0,
    toJSON() {},
  })
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ locale: 'zh-CN' })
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

async function mountScene(nodes: DesignNode[], roots = nodes.map(n => n.id)) {
  const doc = blank('Lockstep verification')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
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

function pointer(type: string, x: number, y: number, target: Element = host(), options: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: 9 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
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

async function presentFrame(opts: {
  document: DesignDocument
  interactionDocument?: DesignDocument
  gpuOverlay?: boolean
  gpuSelection?: boolean
}) {
  const p = boundary.props!
  const overlay = p.overlay
  await act(async () => {
    p.onPresentation?.({
      ...p,
      document: opts.document,
      ...(opts.interactionDocument ? { interactionDocument: opts.interactionDocument } : {}),
      epoch: p.presentationEpoch!,
      pixelRatio: 2,
      managed: false,
      gpuOverlay: opts.gpuOverlay ?? false,
      gpuOverlayIdentity: opts.gpuOverlay ? overlay?.uiIdentity : undefined,
      gpuSelectionIdentity: opts.gpuSelection ? overlay?.selectionIdentity : undefined,
    })
  })
}

function outlineMaxX(): number {
  const outline = mount.querySelector('[data-testid="canvas-selection-outline"]')!
  const raw = outline.getAttribute('points') ?? outline.getAttribute('d') ?? ''
  const nums = [...raw.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => Number(m[0]))
  const xs = nums.filter((_, idx) => idx % 2 === 0)
  return Math.max(...xs)
}

function sizePillText(): string {
  return mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent?.trim() ?? ''
}

test('selection outline, resize handles, inner handle square, and W×H pill never jump ahead of presented GPU frames during resize', async () => {
  const card = node('rectangle', 100, 100, 200, 120)
  const docS = await mountScene([card])
  await act(async () => editor.select([card.id]))
  await presentFrame({ document: editor.state.doc, gpuOverlay: false })
  const initialS = editor.state.doc

  expect(Math.round(outlineMaxX())).toBe(300)
  expect(sizePillText()).toBe('200 × 120')
  expect(mount.querySelectorAll('[data-selection-resize-inset]')).toHaveLength(4)

  // Begin bottom-right resize drag: pointer moves to +80px width, +40px height -> C1 (280x160)
  const handleSE = mount.querySelector('[data-testid="resize-2"]')!
  await act(async () => pointer('pointerdown', 300, 220, handleSE))
  await act(async () => pointer('pointermove', 380, 260, host()))
  await flushFrames()

  const docC1 = editor.state.doc
  expect(docC1.nodes[card.id].width).toBe(280)
  expect(docC1.nodes[card.id].height).toBe(160)
  // KernelSurface overlay always receives latest authored doc so GPU snapshot capture stays fresh
  expect(boundary.props?.overlay?.document).toBe(docC1)

  // BEFORE GPU presents C1: DOM blue box & W×H pill MUST stay locked to S (300, 200 × 120) — 0px jump-ahead!
  expect(Math.round(outlineMaxX())).toBe(300)
  expect(sizePillText()).toBe('200 × 120')

  // Advance pointer again -> C2 (340x190) while GPU presents C1 via interactionDocument (keeping presented.document = S)
  await act(async () => pointer('pointermove', 440, 290, host()))
  await flushFrames()
  const docC2 = editor.state.doc
  expect(docC2.nodes[card.id].width).toBe(340)
  expect(docC2.nodes[card.id].height).toBe(190)

  await presentFrame({ document: initialS, interactionDocument: docC1, gpuOverlay: false })
  // Chrome advances atomically to C1 (380, 280 × 160), NOT jumping to C2!
  expect(Math.round(outlineMaxX())).toBe(380)
  expect(sizePillText()).toBe('280 × 160')

  // GPU presents C2
  await presentFrame({ document: initialS, interactionDocument: docC2, gpuOverlay: false })
  expect(Math.round(outlineMaxX())).toBe(440)
  expect(sizePillText()).toBe('340 × 190')

  // Pointer release commits B (360x200); while GPU still shows C2, chrome stays on C2, then locks to exact B on takeover
  await act(async () => pointer('pointermove', 460, 300, host()))
  await flushFrames()
  await act(async () => pointer('pointerup', 460, 300, host()))
  const docB = editor.state.doc
  expect(docB.nodes[card.id].width).toBe(360)
  expect(docB.nodes[card.id].height).toBe(200)
  expect(Math.round(outlineMaxX())).toBe(440)

  await presentFrame({ document: docB, gpuOverlay: false })
  expect(Math.round(outlineMaxX())).toBe(460)
  expect(sizePillText()).toBe('360 × 200')

  // Undo / Redo exactness
  await act(async () => editor.undo())
  await presentFrame({ document: editor.state.doc, gpuOverlay: false })
  expect(editor.state.doc.nodes[card.id].width).toBe(docS.nodes[card.id].width)
  expect(Math.round(outlineMaxX())).toBe(300)

  await act(async () => editor.redo())
  await presentFrame({ document: editor.state.doc, gpuOverlay: false })
  expect(editor.state.doc.nodes[card.id].width).toBe(360)
  expect(Math.round(outlineMaxX())).toBe(460)
})

test('multi-selection member outlines stay visible under GPU outer-box ownership and locked to presented document', async () => {
  const a = node('rectangle', 50, 60, 100, 80)
  const b = node('rectangle', 220, 60, 100, 80)
  await mountScene([a, b])
  await act(async () => editor.select([a.id, b.id]))
  const docS = editor.state.doc

  // WebGPU CanvasOverlayRenderer draws only the outer union box and handles,
  // never per-member child boxes. Keep DOM outer outline concealed (opacity 0)
  // while keeping per-member child outlines visible (opacity 1, #2318).
  await presentFrame({ document: docS, gpuOverlay: true, gpuSelection: true })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('0')
  const membersVisible = [...mount.querySelectorAll('[data-testid="canvas-selection-member"]')]
  expect(membersVisible).toHaveLength(2)
  expect(membersVisible.every(el => el.getAttribute('opacity') === '1')).toBe(true)

  // When DOM owns selection overlay, member outlines have opacity 1 and lock to presented document during resize
  await presentFrame({ document: docS, gpuOverlay: false })
  const membersShown = [...mount.querySelectorAll('[data-testid="canvas-selection-member"]')]
  expect(membersShown.every(el => el.getAttribute('opacity') === '1')).toBe(true)
  const beforePoints = membersShown.map(el => el.getAttribute('points'))

  const handleSE = mount.querySelector('[data-testid="resize-2"]')!
  await act(async () => pointer('pointerdown', 320, 140, handleSE))
  await act(async () => pointer('pointermove', 420, 180, host()))
  await flushFrames()
  expect(editor.state.doc).not.toBe(docS)

  // Still presenting docS -> member outlines have not jumped ahead
  expect([...mount.querySelectorAll('[data-testid="canvas-selection-member"]')].map(el => el.getAttribute('points'))).toEqual(beforePoints)

  // Present live interactionDocument -> member outlines advance together
  await presentFrame({ document: docS, interactionDocument: editor.state.doc, gpuOverlay: false })
  expect([...mount.querySelectorAll('[data-testid="canvas-selection-member"]')].map(el => el.getAttribute('points'))).not.toEqual(beforePoints)
})

test('heldGpuRelease preserves onPosePresented transform across pointerup until committed document presents', async () => {
  const box = node('rectangle', 80, 90, 120, 90)
  await mountScene([box])
  await act(async () => editor.select([box.id]))
  const docS = editor.state.doc
  await presentFrame({ document: docS, gpuOverlay: false })

  // Start move drag on box
  await act(async () => pointer('pointerdown', 120, 130, host()))
  await act(async () => pointer('pointermove', 200, 180, host()))
  await flushFrames()

  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  const sizePill = mount.querySelector<SVGElement>('[data-testid="canvas-selection-size"]')!
  const inset = mount.querySelector<SVGElement>('[data-selection-resize-inset="0"]')!

  // Simulate GPU presenter ACK delivering pose feedback (+80, +50) while presented.document is still S
  await act(async () => {
    boundary.props?.interaction?.onPosePresented?.({
      sequence: 1,
      offset: { x: 80, y: 50 },
      document: editor.state.doc,
      epoch: boundary.props.interaction.epoch,
      control: boundary.props.interaction.control.current!,
      latencyMs: 2,
    })
  })
  expect(outline.style.transform).toBe('translate(80px,50px)')
  expect(sizePill.style.transform).toBe('translate(80px,50px)')
  expect(inset.style.transform).toBe('translate(80px,50px)')

  // Pointerup commits B while presented.document is still S: transforms MUST NOT snap back to '' before B presents!
  await act(async () => pointer('pointerup', 200, 180, host()))
  const docB = editor.state.doc
  expect(docB.nodes[box.id].transform[4]).toBe(160)
  expect(outline.style.transform).toBe('translate(80px,50px)')
  expect(sizePill.style.transform).toBe('translate(80px,50px)')
  expect(inset.style.transform).toBe('translate(80px,50px)')

  // Once committed B presents, held pose transform clears cleanly as SVG geometry updates to B
  await presentFrame({ document: docB, gpuOverlay: false })
  expect(outline.style.transform).toBe('')
  expect(sizePill.style.transform).toBe('')
  expect(inset.style.transform).toBe('')
  expect(Math.round(outlineMaxX())).toBe(280)
})

test('moveCanvasFeedback projects Figma inner handle squares and member outlines on rotation while keeping size pill on live matrix', () => {
  const makeEl = (attrs: Record<string, string>) =>
    ({
      style: { transform: '' },
      getAttribute: (name: string) => attrs[name] ?? null,
    }) as unknown as SVGElement

  const outline = makeEl({ 'data-testid': 'canvas-selection-outline' })
  const member = makeEl({ 'data-testid': 'canvas-selection-member' })
  const handleOuter = makeEl({ 'data-testid': 'resize-0' })
  const handleInset = makeEl({ 'data-selection-resize-inset': '0' })
  const sizePill = makeEl({ 'data-testid': 'canvas-selection-size' })
  const corner = makeEl({ 'data-testid': 'corner-radius-0' })
  const mockHost = {
    querySelector: () => outline,
    querySelectorAll: () => [outline, member, handleOuter, handleInset, sizePill, corner],
  } as unknown as ParentNode

  moveCanvasFeedback(
    mockHost,
    ['n1'],
    { x: 0, y: 0, matrix: [1, 0, 0, 1, 12, 8], rotationFromStart: [0, 1, -1, 0, 50, 40] },
    new Map(),
  )

  expect(outline.style.transform).toBe('matrix(0,1,-1,0,50,40)')
  expect(member.style.transform).toBe('matrix(0,1,-1,0,50,40)')
  expect(handleOuter.style.transform).toBe('matrix(0,1,-1,0,50,40)')
  expect(handleInset.style.transform).toBe('matrix(0,1,-1,0,50,40)')
  expect(sizePill.style.transform).toBe('matrix(1,0,0,1,12,8)')
  expect(corner.style.transform).toBe('matrix(1,0,0,1,12,8)')
})

test('ResidentPresentation assigns distinct presentationIds as interactionDocument advances on a frozen base document', () => {
  const docS = blank('Base')
  const docC1 = { ...docS, name: 'Resize step 1' }
  const docC2 = { ...docS, name: 'Resize step 2' }
  const tracker = new ResidentPresentation()
  const baseFrame: PresentedFrame = {
    document: docS,
    pageId: docS.pages[0].id,
    epoch: 1,
    view: { x: 0, y: 0, zoom: 1 },
    width: 1200,
    height: 800,
    pixelRatio: 2,
    managed: false,
    preview: true,
    gpuOverlay: false,
  }

  const idS = tracker.stage(baseFrame)!
  const idC1 = tracker.stage({ ...baseFrame, interactionDocument: docC1 })!
  const idC2 = tracker.stage({ ...baseFrame, interactionDocument: docC2 })!
  expect(idC1).not.toBe(idS)
  expect(idC2).not.toBe(idC1)

  const resolvedC1 = tracker.resolve({
    presentationId: idC1,
    view: baseFrame.view,
    width: 1200,
    height: 800,
    dpr: 2,
    interaction: true,
    ids: [10],
  })
  expect(resolvedC1?.document).toBe(docS)
  expect(resolvedC1?.interactionDocument).toBe(docC1)

  const resolvedC2 = tracker.resolve({
    presentationId: idC2,
    view: baseFrame.view,
    width: 1200,
    height: 800,
    dpr: 2,
    interaction: true,
    ids: [11],
  })
  expect(resolvedC2?.document).toBe(docS)
  expect(resolvedC2?.interactionDocument).toBe(docC2)
})

test('frame title wrapper and rotation-origin compose moveCanvasFeedback without wiping authored SVG transforms', async () => {
  const board = node('frame', 120, 80, 200, 140)
  board.name = 'Main Board'
  const other = node('frame', 400, 80, 180, 140)
  other.name = 'Other Board'
  await mountScene([board, other])
  await act(async () => editor.select([board.id]))
  await presentFrame({ document: editor.state.doc, gpuOverlay: false })

  const owner = mount.querySelector<SVGElement>(`[data-frame-title-owner="${board.id}"]`)!
  const inner = owner.firstElementChild as SVGElement
  expect(owner.getAttribute('transform')).toBeNull()
  expect(inner.getAttribute('transform')).toContain('120 80')

  const otherOwner = mount.querySelector<SVGElement>(`[data-frame-title-owner="${other.id}"]`)!
  expect(otherOwner.getAttribute('transform')).toBeNull()

  // Toggle rotation origin visible with Alt+R and verify it also uses an outer wrapper without transform attribute.
  await act(async () => {
    host().dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true, cancelable: true }))
  })
  const pivotOuter = mount.querySelector<SVGElement>('[data-testid="rotation-origin"]')!
  expect(pivotOuter).not.toBeNull()
  expect(pivotOuter.getAttribute('transform')).toBeNull()
  const pivotInner = pivotOuter.firstElementChild as SVGElement
  expect(pivotInner.getAttribute('transform')).toContain('translate(220 150)')

  // Move drag + pose presentation sets CSS transform on outer wrappers while inner world matrices stay intact.
  await act(async () => pointer('pointerdown', 150, 120, host()))
  await act(async () => pointer('pointermove', 190, 145, host()))
  await flushFrames()
  await act(async () => {
    boundary.props?.interaction?.onPosePresented?.({
      sequence: 1,
      offset: { x: 40, y: 25 },
      document: editor.state.doc,
      epoch: boundary.props.interaction.epoch,
      control: boundary.props.interaction.control.current!,
      latencyMs: 1,
    })
  })
  expect(owner.style.transform).toBe('translate(40px,25px)')
  expect(inner.getAttribute('transform')).toContain('120 80')
  expect(pivotOuter.style.transform).toBe('translate(40px,25px)')
  expect(pivotInner.getAttribute('transform')).toContain('translate(220 150)')
  expect(otherOwner.style.transform).toBe('')
  await act(async () => pointer('pointercancel', 190, 145, host()))
  expect(owner.style.transform).toBe('')
  expect(pivotOuter.style.transform).toBe('')
})

test('resize releases stale gpuSelectionOwnsOutline and stationary unrelated frame titles stay visible when exactOverlayMatches drops', async () => {
  const moving = node('frame', 80, 80, 160, 120)
  moving.name = 'Moving'
  const stationary = node('frame', 340, 80, 160, 120)
  stationary.name = 'Stationary'
  await mountScene([moving, stationary])
  await act(async () => editor.select([moving.id]))
  const docS = editor.state.doc
  await presentFrame({ document: docS, gpuOverlay: true, gpuSelection: true })

  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('0')

  // Active resize with stale GPU selection ACK must immediately expose DOM selection outline.
  boundary.gpuCovers = false
  const handleSE = mount.querySelector('[data-testid="resize-2"]')!
  await act(async () => pointer('pointerdown', 240, 200, handleSE))
  await act(async () => pointer('pointermove', 300, 240, host()))
  await flushFrames()

  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('1')
  const stationaryTitle = mount.querySelector<SVGElement>(`[data-frame-title="${stationary.id}"]`)!
  const titleGroup = stationaryTitle.closest('svg > g')!
  expect(titleGroup.getAttribute('visibility')).toBe('visible')
  expect(stationaryTitle.getAttribute('opacity')).toBe('1')
  await act(async () => pointer('pointercancel', 300, 240, host()))
})

test('heldGpuRelease clears gpuMovedOverlays immediately if chromeDocument advances to state.doc', async () => {
  const box = node('rectangle', 80, 90, 120, 90)
  await mountScene([box])
  await act(async () => editor.select([box.id]))
  const docS = editor.state.doc
  await presentFrame({ document: docS, gpuOverlay: false })

  await act(async () => pointer('pointerdown', 120, 130, host()))
  await act(async () => pointer('pointermove', 200, 180, host()))
  await flushFrames()
  await act(async () => {
    boundary.props?.interaction?.onPosePresented?.({
      sequence: 1,
      offset: { x: 80, y: 50 },
      document: editor.state.doc,
      epoch: boundary.props.interaction.epoch,
      control: boundary.props.interaction.control.current!,
      latencyMs: 1,
    })
  })
  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  expect(outline.style.transform).toBe('translate(80px,50px)')

  // Commit move (heldGpuRelease active), then lose GPU coverage so chromeDocument switches to state.doc (B):
  // outline transform must clear immediately so SVG is never double-shifted.
  await act(async () => pointer('pointerup', 200, 180, host()))
  expect(outline.style.transform).toBe('translate(80px,50px)')
  await act(async () => {
    boundary.props?.onPresentation?.(null)
  })
  expect(outline.style.transform).toBe('')
})

test('synchronous onPresentation updates shownPixelDocumentRef before same-tick onPosePresented runs', async () => {
  const box = node('rectangle', 80, 90, 120, 90)
  await mountScene([box])
  await act(async () => editor.select([box.id]))
  const docS = editor.state.doc
  await presentFrame({ document: docS, gpuOverlay: false })

  await act(async () => pointer('pointerdown', 120, 130, host()))
  await act(async () => pointer('pointermove', 200, 180, host()))
  await flushFrames()

  const outline = mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
  const movedDoc = {
    ...docS,
    nodes: {
      ...docS.nodes,
      [box.id]: { ...docS.nodes[box.id], transform: [1, 0, 0, 1, 160, 140] as [number, number, number, number, number, number] },
    },
  }

  // Simulate ResidentCompositeSurface's single flushSync calling onPresentation
  // immediately before onPosePresented in the same synchronous turn (before React commits).
  await act(async () => {
    boundary.props?.onPresentation?.({
      document: docS,
      interactionDocument: movedDoc,
      pageId: docS.pages[0].id,
      epoch: boundary.props.presentationEpoch!,
      view: boundary.props.view,
      width: boundary.props.width,
      height: boundary.props.height,
      pixelRatio: 1,
      managed: false,
      gpuOverlay: false,
      preview: true,
    })
    boundary.props?.interaction?.onPosePresented?.({
      sequence: 1,
      offset: { x: 80, y: 50 },
      document: docS,
      epoch: boundary.props.interaction.epoch,
      control: boundary.props.interaction.control.current!,
      latencyMs: 1,
    })
  })
  // Because shownPixelDocumentRef updated synchronously in onPresentation to movedDoc (!== editor.state.doc),
  // onPosePresented must NOT apply moveCanvasFeedback on top of movedDoc's chrome.
  expect(outline.style.transform).toBe('')
  await act(async () => pointer('pointercancel', 200, 180, host()))
})
