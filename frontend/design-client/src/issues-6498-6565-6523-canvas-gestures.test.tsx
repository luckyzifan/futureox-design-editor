// Regression tests for #6498 (gradient angle/eccentric/coincident, scaled
// cornerSource c1/c2, vector Alt latch, blur/fade stop Backspace & blurAspect Esc),
// #6565 (Sketch zoom animation rapid keys / cross-page zoom-back, Z-tool hold
// blur/pointercancel/Esc, Z marquee command/high-zoom/120px pan clip), and
// #6523 (AssetsPanel drop host, Section/Frame wrap repeat.pivot, Space micro-layer
// ghost, multi-select Sketch Pin Box).
import React, { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasHighZoomSelectionChrome } from './CanvasHighZoomSelectionChrome'
import { fitBounds } from './canvas-camera'
import { CAMERA_ANIMATION_DURATION_MS } from './canvas-camera-animation'
import { PAN_RERENDER_MARGIN_PX } from './canvas-camera-free'
import { canvasText } from './canvas-interface-messages'
import {
  applyGradientHandleDrag,
  gradientCenterPoint,
  gradientEndpoints,
  gradientHandleTransform,
  gradientOffsetAtLocal,
  setGradientAngle,
} from './canvas-material-handles'
import { tryDeleteActiveMaterialStop } from './canvas-material-stop-delete'
import type { Drag } from './canvas-types'
import { findComponentDropHost } from './components'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { apply, inverse, rotate, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument, type Network, type Paint, type VectorCornerSource } from './model'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { PendingEditContext } from './pending-edit-context'
import { selectionHandles } from './selection-handles'
import { shortcutPreference } from './shortcut-preference'
import { adoptEnclosedFrameLayers } from './sketch-frame-creation'
import { recordSketchCanvasPosition, takeSketchCanvasPosition } from './sketch-zoom-back'
import { installDom, installTestGlobals, type TestDom } from './test-dom'
import { previewVectorVertexDrag } from './vector-edit-gestures'
import { cornerAnchorNetwork, pointNetworkPatch } from './vector-point-corners'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
  'FocusEvent', 'localStorage', 'SVGElement', 'getComputedStyle',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage', 'SVGElement', 'getComputedStyle',
  ])
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: TestDom
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
let nowClock = 1000

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
    toJSON() {},
  } as DOMRect
}

function pointerEvent(type: string, x: number, y: number, pointerId = 7) {
  const event = new dom.window.MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  return event
}

function keyEvent(type: 'keydown' | 'keyup', key: string, code = key, extra: KeyboardEventInit = {}) {
  return new dom.window.KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, ...extra })
}

async function flushFrames(at = nowClock) {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    for (const fn of batch) fn(at)
  })
}

beforeEach(() => {
  dom = installDom([...DOM_GLOBALS])
  frames = new Map()
  nowClock = 1000
  let frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 1000, 800))
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => true
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editor = new Editor(blank('CanvasGestures'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

describe('#6498 canvas gradient, vector, and blur handle manipulation', () => {
  test('Defect 2: endpoint drag syncs angle, angle drag rotates in place without double-rotation, and coincident endpoints keep transform', () => {
    const fill: Paint = { ...paint('#000000', 'linear'), angle: 0 }
    // Move start from (0, 100) to (0, 100) and end from (200, 100) to (100, 200) -> 45°, center (50, 150)
    applyGradientHandleDrag(fill, 200, 200, 'gradientEnd', { x: 100, y: 200 }, { x: 200, y: 100 }, false)
    expect(fill.transform).toBeDefined()
    expect(fill.angle).toBeCloseTo(45, 5)
    const centerBefore = gradientCenterPoint(200, 200, fill.transform)
    expect(centerBefore.x).toBeCloseTo(50, 5)
    expect(centerBefore.y).toBeCloseTo(150, 5)

    // Drag gradientAngle handle to 46° (+1°): must NOT double-rotate to 91° and must NOT orbit center!
    const rad46 = (46 * Math.PI) / 180
    const local46 = { x: centerBefore.x + Math.cos(rad46) * 80, y: centerBefore.y + Math.sin(rad46) * 80 }
    applyGradientHandleDrag(fill, 200, 200, 'gradientAngle', local46, local46, false)
    expect(fill.angle).toBeCloseTo(46, 4)
    const endsAfter = gradientEndpoints(200, 200, fill.angle, 'linear', fill.transform)
    const actualAngle = (Math.atan2(endsAfter.end.y - endsAfter.start.y, endsAfter.end.x - endsAfter.start.x) * 180) / Math.PI
    expect(actualAngle).toBeCloseTo(46, 4)
    const centerAfter = gradientCenterPoint(200, 200, fill.transform)
    expect(centerAfter.x).toBeCloseTo(50, 4)
    expect(centerAfter.y).toBeCloseTo(150, 4)

    // Direct setGradientAngle on a transformed linear gradient whose stored angle is stale (0) also avoids double-rotation & orbit
    const stale: Paint = { ...paint('#000000', 'linear'), angle: 0, transform: gradientHandleTransform({ kind: 'linear', angle: 0, transform: undefined }, 200, 200, 'end', { x: -100, y: 100 }) }
    const turned = setGradientAngle(stale, 46, { width: 200, height: 200 })
    const staleEnds = gradientEndpoints(200, 200, turned.angle, 'linear', turned.transform)
    const staleAngle = (Math.atan2(staleEnds.end.y - staleEnds.start.y, staleEnds.end.x - staleEnds.start.x) * 180) / Math.PI
    expect(staleAngle).toBeCloseTo(46, 4)
    expect(gradientCenterPoint(200, 200, turned.transform).x).toBeCloseTo(50, 4)
    expect(gradientCenterPoint(200, 200, turned.transform).y).toBeCloseTo(150, 4)

    // Coincident endpoints: dragging end directly onto start keeps a valid invertible transform instead of wiping it!
    const ends = gradientEndpoints(200, 200, fill.angle, 'linear', fill.transform)
    applyGradientHandleDrag(fill, 200, 200, 'gradientEnd', ends.start, ends.end, false)
    expect(fill.transform).toBeDefined()
    expect(inverse(fill.transform!).every(Number.isFinite)).toBe(true)

    // Radial end dragged directly onto center also keeps an invertible transform
    const radial: Paint = { ...paint('#000000', 'radial'), angle: 0, transform: [0.6, 0, 0, 0.6, 0.2, 0.2] }
    const radialEnds = gradientEndpoints(200, 200, 0, 'radial', radial.transform)
    const radialCoincident = gradientHandleTransform(radial, 200, 200, 'end', {
      x: radialEnds.start.x - radialEnds.end.x,
      y: radialEnds.start.y - radialEnds.end.y,
    })
    expect(radialCoincident).toBeDefined()
    expect(inverse(radialCoincident!).every(Number.isFinite)).toBe(true)

    // Sanity check Defect 1 remains solid: 400x100 diagonal stays perpendicular
    const nonSq = { kind: 'linear' as const, angle: 0, transform: undefined }
    const orig400 = gradientEndpoints(400, 100, 0)
    const stepA = gradientHandleTransform(nonSq, 400, 100, 'start', { x: 100 - orig400.start.x, y: -orig400.start.y })
    const stepB = gradientHandleTransform({ ...nonSq, transform: stepA }, 400, 100, 'end', { x: 200 - orig400.end.x, y: 100 - orig400.end.y })
    expect(gradientOffsetAtLocal(400, 100, 0, 'linear', stepB, { x: 0, y: 100 })).toBeCloseTo(0, 6)
  })

  test('Defect 3: scaled vector with cornerSource scales and unscales cubic c1/c2 without sx²/sy² distortion', () => {
    const baseNetwork: Network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 100, y: 0 },
        { id: 'c', x: 100, y: 50 },
        { id: 'd', x: 0, y: 50 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b', c1: { x: 30, y: 20 }, c2: { x: 70, y: -10 } },
        { id: 'e2', from: 'b', to: 'c' },
        { id: 'e3', from: 'c', to: 'd' },
        { id: 'e4', from: 'd', to: 'a' },
      ],
      fillRule: 'nonzero',
    }
    const source: VectorCornerSource = {
      network: baseNetwork,
      radii: [0, 8, 8, 0],
      smoothing: 0,
      scale: [2, 3],
    }
    const exposed = cornerAnchorNetwork(source)
    expect(exposed.vertices[1]).toMatchObject({ x: 200, y: 0 })
    expect(exposed.edges[0].c1).toEqual({ x: 60, y: 60 })
    expect(exposed.edges[0].c2).toEqual({ x: 140, y: -30 })

    // Round-trip through pointNetworkPatch after nudging c1 by (+20, +30) in rendered space -> (+10, +10) in source space
    const vec = node('vector', 0, 0, 200, 150)
    vec.vectorGeometry = { fillRule: 'nonzero', fill: [], cornerSource: source }
    const edited = structuredClone(exposed)
    edited.edges[0].c1 = { x: 80, y: 90 }
    const patch = pointNetworkPatch(vec, edited)
    const nextSource = patch.vectorGeometry?.cornerSource
    expect(nextSource).toBeDefined()
    expect(nextSource!.network.edges[0].c1).toEqual({ x: 40, y: 30 })
    expect(nextSource!.network.edges[0].c2).toEqual({ x: 70, y: -10 })
    expect(nextSource!.scale).toEqual([2, 3])
  })

  test('Defect 4a: vector edit Bézier handle drag latches Alt/Cmd so releasing modifier keeps broken symmetry', () => {
    const doc = blank('BezierLatch')
    doc.schemaVersion = 28
    const vec = node('vector', 0, 0, 200, 200)
    vec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 200, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'v0', to: 'v1', c1: { x: 20, y: 0 }, c2: { x: 80, y: 0 } },
        { id: 'e2', from: 'v1', to: 'v2', c1: { x: 120, y: 0 }, c2: { x: 180, y: 0 } },
      ],
      curveModes: { v1: 'mirrored' },
      fillRule: 'nonzero',
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    editor.load(doc)
    editor.select([vec.id])
    editor.begin('拖动手柄')

    const drag: Drag = {
      pointerId: 1,
      session: editor.sessionGeneration,
      page: editor.state.page,
      kind: 'handle',
      start: { x: 120, y: 0 },
      screen: { x: 120, y: 0 },
      view: { x: 0, y: 0, zoom: 1 },
      ids: [vec.id],
      matrices: { [vec.id]: [1, 0, 0, 1, 0, 0] },
      box: { x: 0, y: 0, width: 200, height: 200 },
      originSelection: [vec.id],
      node: structuredClone(vec),
      edge: 'e2',
      control: 'c1',
    }
    // Step 1: drag e2.c1 to (120, 40) with Alt held -> e1.c2 stays at (80, 0)
    previewVectorVertexDrag(editor, drag, { x: 120, y: 40 }, { x: 120, y: 40 }, { shiftKey: false, altKey: true, ctrlKey: false, metaKey: false }, 'figma')
    expect(editor.state.doc.nodes[vec.id].network?.edges[0].c2).toEqual({ x: 80, y: 0 })
    expect(editor.state.doc.nodes[vec.id].network?.edges[1].c1).toEqual({ x: 120, y: 40 })

    // Step 2: release Alt before pointerup and continue dragging to (125, 45) -> e1.c2 must NOT snap to mirrored!
    previewVectorVertexDrag(editor, drag, { x: 125, y: 45 }, { x: 125, y: 45 }, { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }, 'figma')
    expect(editor.state.doc.nodes[vec.id].network?.edges[0].c2).toEqual({ x: 80, y: 0 })
    expect(editor.state.doc.nodes[vec.id].network?.edges[1].c1).toEqual({ x: 125, y: 45 })
    editor.cancel()
  })

  test('Defect 4b & 4c: 2-stop/endpoint blur & fade Backspace is a safe no-op, and blurAspect Esc stays in blur edit', async () => {
    const doc = blank('BlurFadeStop')
    doc.schemaVersion = 38
    const shape = node('rectangle', 20, 20, 120, 80)
    const blur = effect('gaussian-blur')
    blur.radius = 12
    blur.gradientBlur = {
      start: [60, 40], end: [110, 40], startCount: 0, endCount: 1, smooth: true,
      sketch: { shape: 'radial', ellipse: 1.5, stops: [{ offset: 0, strength: 0 }, { offset: 1, strength: 1 }] },
    }
    shape.effects = [blur]
    shape.sketchFade = { enabled: true, radial: false, from: [0, 0.5], to: [1, 0.5], ellipse: 0, stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }] }
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor.load(doc)
    editor.select([shape.id])

    // 2-stop blur returns true (blocks deleting layer)
    expect(tryDeleteActiveMaterialStop(editor, 0, 0)).toBe(true)
    expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(2)

    // 3-stop blur: endpoints (0 and 2) are protected no-ops; interior stop (1) deletes cleanly
    editor.updateProperties([shape.id], target => {
      target.effects[0].gradientBlur?.sketch?.stops.splice(1, 0, { offset: 0.5, strength: 0.5 })
    })
    expect(tryDeleteActiveMaterialStop(editor, 0, 0)).toBe(true)
    expect(tryDeleteActiveMaterialStop(editor, 0, 2)).toBe(true)
    expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(3)
    expect(tryDeleteActiveMaterialStop(editor, 0, 1)).toBe(true)
    expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(2)

    // 2-stop fade returns true (blocks deleting layer)
    editor.set({ sketchFadeEdit: { id: shape.id, stop: 0 } })
    expect(tryDeleteActiveMaterialStop(editor)).toBe(true)
    expect(editor.state.doc.nodes[shape.id].sketchFade?.stops).toHaveLength(2)
    editor.set({ sketchFadeEdit: undefined })

    // Mounted Canvas: dragging blur-aspect-handle and pressing Esc cancels drag WITHOUT exiting blur edit!
    interfacePreference.set({ uiMode: 'sketch' })
    let exits = 0
    await act(async () => {
      root.render(<Canvas editor={editor} blurEffectIndex={0} blurStopIndex={0} onExitBlurEdit={() => { exits += 1 }} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const aspectHandle = mount.querySelector<SVGCircleElement>('[data-testid="blur-aspect-handle"]')!
    expect(aspectHandle).not.toBeNull()
    const cx = Number(aspectHandle.getAttribute('cx'))
    const cy = Number(aspectHandle.getAttribute('cy'))
    await act(async () => { aspectHandle.dispatchEvent(pointerEvent('pointerdown', cx, cy)) })
    await act(async () => { mount.querySelector('[data-testid="canvas"]')!.dispatchEvent(pointerEvent('pointermove', cx, cy + 25)) })
    await flushFrames()
    expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur?.sketch?.ellipse).not.toBe(1.5)
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'Escape')) })
    expect(editor.state.doc.nodes[shape.id].effects[0].gradientBlur?.sketch?.ellipse).toBe(1.5)
    expect(exits).toBe(0)
  })
})

describe('#6565 Sketch zoom animation, Z-tool hold, Z marquee, and high-zoom pan clip', () => {
  test('Defect 1: rapid Cmd+ before rAF and mid-animation chains clean targets, and cross-page zoom-out preserves Page 1 zoom-back', async () => {
    interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: true, sketchZoomBack: true, reducedMotion: false })
    const doc = blank('ZoomAnim')
    editor.load(doc)
    const page1Id = editor.state.page
    editor.addPage()
    const page2Id = editor.state.page
    editor.set({ page: page1Id, view: { x: 0, y: 0, zoom: 1 } })
    vi.spyOn(performance, 'now').mockImplementation(() => nowClock)

    // 3 rapid zoom-in commands BEFORE first rAF fires -> must reach exact zoom 8 (not 2!)
    await dispatchEditorCommand(editor, 'zoom-in')
    await dispatchEditorCommand(editor, 'zoom-in')
    await dispatchEditorCommand(editor, 'zoom-in')
    nowClock += CAMERA_ANIMATION_DURATION_MS + 10
    await flushFrames(nowClock)
    expect(editor.state.view.zoom).toBe(8)

    // Mid-animation zoom-in at fractional progress: must land on round 16 (not non-round) and record clean zoom-back
    editor.setViewFromCommand({ x: 0, y: 0, zoom: 1 })
    while (takeSketchCanvasPosition(editor)) { /* drain */ }
    await dispatchEditorCommand(editor, 'zoom-in') // 1 -> 2
    nowClock += CAMERA_ANIMATION_DURATION_MS * 0.4
    await flushFrames(nowClock)
    expect(editor.state.view.zoom).toBeGreaterThan(1)
    expect(editor.state.view.zoom).toBeLessThan(2)
    await dispatchEditorCommand(editor, 'zoom-in') // chains cleanly from target 2 -> 4
    nowClock += CAMERA_ANIMATION_DURATION_MS + 10
    await flushFrames(nowClock)
    expect(editor.state.view.zoom).toBe(4)

    // Zoom-back stack has clean [1, 2], never fractional mid-animation values
    expect(takeSketchCanvasPosition(editor)?.zoom).toBe(2)
    expect(takeSketchCanvasPosition(editor)?.zoom).toBe(1)

    // Cross-page isolation: Page 1 zoom-back survives Page 2 zoom-out
    recordSketchCanvasPosition(editor, { x: 10, y: 20, zoom: 1 })
    editor.set({ page: page2Id })
    await dispatchEditorCommand(editor, 'zoom-out')
    editor.set({ page: page1Id })
    expect(takeSketchCanvasPosition(editor)).toEqual({ x: 10, y: 20, zoom: 1 })
  })

  test('Defect 2: Hold-Z temporary zoom recovers on blur/pointercancel/lostpointercapture and Esc never leaks hijack', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    editor.set({ tool: 'rectangle', view: { x: 0, y: 0, zoom: 1 } })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.focus()

    // 10A: Hold-Z + pointerdown + blur -> restores 'rectangle'
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'z', 'KeyZ')) })
    expect(editor.state.tool).toBe('zoom')
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(new dom.window.Event('blur')) })
    expect(editor.state.tool).toBe('rectangle')

    // 10B: Hold-Z + pointerdown + release Z + pointercancel -> restores 'rectangle'
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'z', 'KeyZ')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(keyEvent('keyup', 'z', 'KeyZ')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointercancel', 120, 120)) })
    expect(editor.state.tool).toBe('rectangle')

    // 10B-lostcapture: Hold-Z + pointerdown + release Z + lostpointercapture -> restores 'rectangle'
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'z', 'KeyZ')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(keyEvent('keyup', 'z', 'KeyZ')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('lostpointercapture', 120, 120)) })
    expect(editor.state.tool).toBe('rectangle')

    // 10C: Hold-Z + pointerdown + Esc + manual zoom + keyup Z in input -> stays 'zoom'!
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'z', 'KeyZ')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(keyEvent('keydown', 'Escape', 'Escape')) })
    await act(async () => { editor.set({ tool: 'zoom' }) })
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    await act(async () => { input.dispatchEvent(keyEvent('keyup', 'z', 'KeyZ')) })
    expect(editor.state.tool).toBe('zoom')
    input.remove()
  })

  test('Defect 3: Z marquee uses setViewFromCommand, never zooms out at high zoom, and high-zoom chrome pads 128px pan margin', async () => {
    // fitBounds at sub-1 world span must zoom IN / clamp to 256 (never shrink to 200!)
    expect(fitBounds({ x: 10, y: 10, width: 0.4, height: 0.32 }, { width: 200, height: 200 }, { padding: 0 }).zoom).toBe(256)

    // Mounted Z marquee in Sketch uses setViewFromCommand and records sketchZoomBack
    interfacePreference.set({ uiMode: 'sketch', sketchAnimateZoom: false, sketchZoomBack: true })
    editor.set({ tool: 'zoom', view: { x: 0, y: 0, zoom: 250 } })
    Object.defineProperties(dom.window.HTMLElement.prototype, {
      clientWidth: { configurable: true, get: () => 200 },
      clientHeight: { configurable: true, get: () => 200 },
    })
    vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 200, 200))
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 50, 50)) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointermove', 150, 130)) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerup', 150, 130)) })
    expect(editor.state.view.zoom).toBe(256)
    expect(editor.isCommandView(editor.state.view)).toBe(true)
    expect(takeSketchCanvasPosition(editor)?.zoom).toBe(250)

    // CanvasHighZoomSelectionChrome with cameraFreeFlag=true retains outline across +120px left pan
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
    const view = { x: -200, y: 100, zoom: 32 } // Left edge at screen x = -200; top/bottom edges span [-200..3000]
    await act(async () => {
      root.render(
        <svg>
          <CanvasHighZoomSelectionChrome
            zoom={32}
            selectionChromeOn={true}
            displayView={view}
            spatialOutline={null}
            drawnCorners={corners}
            selectionDash={undefined}
            cropFrame={false}
            cameraFreeFlag={true}
            selectionFeedback={{ ids: ['n1'], readOnly: false, locked: false, kind: 'object' } as unknown as ReturnType<typeof import('./canvas-layer-feedback').canvasLayerFeedback>}
            chromeSelected={[{ id: 'n1' }]}
            showSelectionChrome={true}
            heldRotationMembers={null}
            chromeSelectionMembers={[{ corners }]}
            uiMode="figma"
            state={editor.canvasSnapshot()}
            size={{ width: 800, height: 600 }}
            documentChromeOpacity={1}
            selectionColor="#0d99ff"
            selectionChromeKind={undefined}
            selectionAccent="#0d99ff"
            locale="en"
            editor={editor}
            showTransformHandles={false}
            drawnHandles={selectionHandles(corners, 32)}
            canRotateSelection={true}
            showRotationOrigin={false}
            originVisible={false}
            dragRef={{ current: null }}
            originWorld={() => ({ x: 50, y: 50 })}
            setOrigin={() => {}}
            chromeCopy={canvasText.en}
            onStart={() => {}}
          />
        </svg>,
      )
    })
    const outline = mount.querySelector<SVGPathElement>('[data-testid="canvas-selection-outline"]')!
    const d = outline.getAttribute('d') ?? ''
    // Top horizontal edge starts at floor(-PAN_RERENDER_MARGIN_PX) = -128 so panning +120px has zero gap at x=0..112
    expect(d).toContain(`M-${PAN_RERENDER_MARGIN_PX} `)
  })
})

describe('#6523 drop host, wrap repeat.pivot, Space ghost creation, and multi-select Sketch Pin Box', () => {
  test('Defect 1: findComponentDropHost uses rotated local hit, traverses groups, and blocks locked foreground frames', () => {
    const doc = blank('DropHost')
    const pageId = doc.pages[0].id

    // 1. Rotated 45° frame at (100, 100), 200x100: (40, 110) is inside AABB but outside rotated local rect
    const rotated = node('frame', 0, 0, 200, 100)
    const r45 = rotate(45)
    rotated.transform = [r45[0], r45[1], r45[2], r45[3], 100, 100]
    doc.nodes[rotated.id] = rotated
    doc.pages[0].children = [rotated.id]
    expect(findComponentDropHost(doc, pageId, { x: 40, y: 110 })).toBeUndefined()
    const interior = apply(worldMatrix(doc, rotated.id), { x: 100, y: 50 })
    expect(findComponentDropHost(doc, pageId, interior)).toBe(rotated.id)

    // 2. Frame nested inside a group is reachable
    const group = node('group', 300, 0, 200, 200)
    const groupedFrame = node('frame', 20, 20, 100, 100)
    group.children = [groupedFrame.id]
    doc.nodes[group.id] = group
    doc.nodes[groupedFrame.id] = groupedFrame
    doc.pages[0].children.push(group.id)
    expect(findComponentDropHost(doc, pageId, { x: 350, y: 60 })).toBe(groupedFrame.id)

    // 3. Locked foreground frame blocks drop penetration into unlocked background frame
    const bgFrame = node('frame', 600, 0, 200, 200)
    const fgLocked = node('frame', 620, 20, 100, 100)
    fgLocked.locked = true
    doc.nodes[bgFrame.id] = bgFrame
    doc.nodes[fgLocked.id] = fgLocked
    doc.pages[0].children.push(bgFrame.id, fgLocked.id)
    expect(findComponentDropHost(doc, pageId, { x: 650, y: 50 })).toBeUndefined()
    expect(findComponentDropHost(doc, pageId, { x: 750, y: 150 })).toBe(bgFrame.id)

    // 4. Locked group containing a frame also blocks penetration into bgFrame
    const lockedGroup = node('group', 600, 0, 200, 200)
    lockedGroup.locked = true
    const childInLockedGroup = node('frame', 130, 130, 50, 50)
    lockedGroup.children = [childInLockedGroup.id]
    doc.nodes[lockedGroup.id] = lockedGroup
    doc.nodes[childInLockedGroup.id] = childInLockedGroup
    doc.pages[0].children.push(lockedGroup.id)
    expect(findComponentDropHost(doc, pageId, { x: 750, y: 150 })).toBeUndefined()
  })

  test('Defect 2: wrapping repeat-transformed layers in a Section or Frame recomputes repeat.pivot into new parent space', () => {
    const doc = blank('RepeatWrap')
    const pageId = doc.pages[0].id
    const item = node('rectangle', 500, 500, 40, 40)
    item.repeat = { count: 6, translation: { x: 0, y: 0 }, pivot: { x: 520, y: 520 }, rotation: Math.PI / 3, scale: { x: 1, y: 1 } }
    const section = node('section', 450, 450, 200, 200)
    doc.nodes[item.id] = item
    doc.nodes[section.id] = section
    doc.pages[0].children = [item.id, section.id]

    const source = structuredClone(doc)
    delete source.nodes[section.id]
    source.pages[0].children = [item.id]

    adoptEnclosedFrameLayers(doc, source, undefined, pageId, section.id)
    expect(doc.nodes[section.id].children).toEqual([item.id])
    expect(doc.nodes[item.id].transform[4]).toBeCloseTo(50, 6)
    expect(doc.nodes[item.id].transform[5]).toBeCloseTo(50, 6)
    expect(doc.nodes[item.id].repeat?.pivot?.x).toBeCloseTo(70, 6)
    expect(doc.nodes[item.id].repeat?.pivot?.y).toBeCloseTo(70, 6)
  })

  test('Defect 3: pressing Space immediately after pointerdown in creation tool does not create a 0.01x0.01 ghost layer', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    editor.set({ tool: 'rectangle', view: { x: 0, y: 0, zoom: 1 } })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.focus()

    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(keyEvent('keydown', ' ', 'Space')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointermove', 250, 200)) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerup', 250, 200)) })
    await act(async () => { window.dispatchEvent(keyEvent('keyup', ' ', 'Space')) })

    const createdIds = editor.state.doc.pages[0].children
    expect(createdIds).toHaveLength(1)
    const created = editor.state.doc.nodes[createdIds[0]]
    expect(created.width).toBe(100)
    expect(created.height).toBe(100)

    // Releasing Space after translating origin and then dragging 80x60 produces an exact 80x60 layer
    await act(async () => { editor.set({ tool: 'rectangle' }) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', 100, 100)) })
    await act(async () => { window.dispatchEvent(keyEvent('keydown', ' ', 'Space')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointermove', 250, 200)) })
    await act(async () => { window.dispatchEvent(keyEvent('keyup', ' ', 'Space')) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointermove', 330, 260)) })
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerup', 330, 260)) })

    const second = editor.state.doc.nodes[editor.state.doc.pages[0].children[1]]
    expect(second.width).toBeCloseTo(80, 6)
    expect(second.height).toBeCloseTo(60, 6)
    expect(second.transform[4]).toBeCloseTo(250, 6)
    expect(second.transform[5]).toBeCloseTo(200, 6)
  })

  test('Defect 4: multi-select Sketch Pin Box computes per-edge state and applies uniform target instead of inverting', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('MultiPin')
    const frame = node('frame', 0, 0, 400, 300)
    const a = node('rectangle', 20, 20, 80, 60)
    const b = node('rectangle', 140, 20, 80, 60)
    a.constraints = { horizontal: 'start', vertical: 'start' }
    b.constraints = { horizontal: 'stretch', vertical: 'scale' }
    frame.children = [a.id, b.id]
    doc.nodes[frame.id] = frame
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [frame.id]
    editor.load(doc)
    editor.select([a.id, b.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionLayoutControls editor={editor} nodes={[snap.doc.nodes[a.id], snap.doc.nodes[b.id]]} sketch />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root.render(<Harness />) })
    const edgeBtn = (cls: string) => mount.querySelector<HTMLButtonElement>(`.sketch-constraint-box .${cls}`)!

    // Both A (start) and B (stretch) pin Left -> aria-pressed must be "true", Right is "mixed", Top is "mixed", Bottom is "false"
    expect(edgeBtn('edge-left').getAttribute('aria-pressed')).toBe('true')
    expect(edgeBtn('edge-right').getAttribute('aria-pressed')).toBe('mixed')
    expect(edgeBtn('edge-top').getAttribute('aria-pressed')).toBe('mixed')
    expect(edgeBtn('edge-bottom').getAttribute('aria-pressed')).toBe('false')

    // Click Right (mixed) -> uniformly pins Right on BOTH (A: stretch, B: stretch) instead of inverting!
    await act(async () => { edgeBtn('edge-right').click() })
    expect(editor.state.doc.nodes[a.id].constraints?.horizontal).toBe('stretch')
    expect(editor.state.doc.nodes[b.id].constraints?.horizontal).toBe('stretch')
    expect(edgeBtn('edge-right').getAttribute('aria-pressed')).toBe('true')

    // Click Top (mixed: A=start, B=scale) -> uniformly pins Top on BOTH (A: start, B: start), NEVER inverting A to scale!
    await act(async () => { edgeBtn('edge-top').click() })
    expect(editor.state.doc.nodes[a.id].constraints?.vertical).toBe('start')
    expect(editor.state.doc.nodes[b.id].constraints?.vertical).toBe('start')
    expect(edgeBtn('edge-top').getAttribute('aria-pressed')).toBe('true')

    // Click Left (all pinned: A=stretch, B=stretch) -> uniformly unpins Left on BOTH (A: end, B: end)
    await act(async () => { edgeBtn('edge-left').click() })
    expect(editor.state.doc.nodes[a.id].constraints?.horizontal).toBe('end')
    expect(editor.state.doc.nodes[b.id].constraints?.horizontal).toBe('end')
    expect(edgeBtn('edge-left').getAttribute('aria-pressed')).toBe('false')
  })
})
