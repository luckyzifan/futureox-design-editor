import { expect, test, vi } from 'vitest'
import React, { Children, isValidElement, type ReactNode } from 'react'
import type { Point } from './model'
import { blank, node } from './model'
import { Editor } from './engine'
import { ViewControls } from './ViewControls'
import { interfacePreference, interfaceText } from './interface-preference'
import {
  fitBounds,
  fitSelectedBounds,
  fitSelectionWithHandles,
  fitSketchTopLevelFrameBounds,
  revealInView,
  screenToWorld,
  wheelDeltaPixels,
  wheelCamera,
  isNativePinch,
  worldToScreen,
  zoomAt,
  zoomStep,
} from './canvas-camera'

// Preserve the original precision matrix; expanded zooms are tested separately.
const zooms = [0.025, 0.125, 0.75, 1, 4, 13.7, 32]
test('wheel zoom holds an off-centre pointer across a coalesced stream and leaves world geometry alone', () => {
  const size = { width: 1440, height: 900 }, anchor = { x: 197, y: 733 }
  let view = { x: -125.4, y: 30.2, zoom: .27 }
  const original = screenToWorld(view, anchor)
  for (let i = 0; i < 80; i++) {
    view = wheelCamera(view, { deltaX: 0, deltaY: -8, deltaMode: 0 }, size, anchor, true)
    closePoint(worldToScreen(view, original), anchor)
  }
  const panned = wheelCamera(view, { deltaX: 0, deltaY: 20, deltaMode: 0, shiftKey: true }, size, anchor)
  expect(panned).toEqual({ ...view, x: view.x - 20 })
  expect(wheelCamera(view, { deltaX: 12, deltaY: 20, deltaMode: 0 }, size, anchor, false)).toEqual({ ...view, x: view.x - 12, y: view.y - 20 })
  const pinched = wheelCamera(view, { deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, size, anchor, false)
  expect(pinched.zoom).toBeGreaterThan(view.zoom); closePoint(worldToScreen(pinched, original), anchor)
})

test('a new empty design starts at one CSS pixel per design unit', () => {
  const editor = new Editor(blank())
  try { expect(editor.state.view.zoom).toBe(1) } finally { editor.dispose() }
})
test('native wheel prototype accessors are read even when none are enumerable', () => {
  const event = Object.create({ deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false })
  expect(Object.keys(event)).toHaveLength(0)
  const before = { x: 20, y: 30, zoom: .5 }, anchor = { x: 100, y: 150 }
  const after = wheelCamera(before, event, { width: 800, height: 600 }, anchor, true)
  expect(after.zoom).toBeGreaterThan(before.zoom)
  closePoint(worldToScreen(after, screenToWorld(before, anchor)), anchor)
})
function closePoint(actual: Point, expected: Point, tolerance = 1e-7) {
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(tolerance)
}
test('default wheel/trackpad pans both axes; modified zoom is continuous and cursor anchored', () => {
  const view = { x: 80, y: -120, zoom: .5 }, size = { width: 900, height: 600 }, anchor = { x: 140, y: 370 }
  expect(wheelCamera(view, {deltaX:12.5,deltaY:-24.25,deltaMode:0},size,anchor)).toEqual({x:67.5,y:-95.75,zoom:.5})
  const next = wheelCamera(view, {deltaX:0,deltaY:-120,deltaMode:0,metaKey:true},size,anchor)
  expect(next.zoom/view.zoom).toBeGreaterThan(1.4)
  expect(next.zoom/view.zoom).toBeLessThan(1.5)
  closePoint(screenToWorld(next,anchor), screenToWorld(view,anchor))
  const editor = new Editor(blank())
  try { expect(editor.state.scrollWheelZoom).toBe(false) } finally { editor.dispose() }
})

test('native Chromium pinch restores its real scale instead of the mouse-wheel gain', () => {
  const size = { width: 1440, height: 900 }, anchor = { x: 317.25, y: 442.5 }
  const view = { x: -250, y: 13.25, zoom: .5 }
  for (const factor of [.5, .8, 1.1, 2]) {
    const event = { deltaX: 0, deltaY: -100 * Math.log(factor), deltaMode: 0, ctrlKey: true }
    const next = wheelCamera(view, event, size, anchor, false, true)
    expect(next.zoom).toBeCloseTo(view.zoom * factor, 12)
    closePoint(screenToWorld(next, anchor), screenToWorld(view, anchor))
  }
  const wheel = wheelCamera(view, { deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: true }, size, anchor, false, false)
  expect(wheel.zoom / view.zoom).toBeGreaterThan(1.4)
  expect(wheel.zoom / view.zoom).toBeLessThan(1.5)
})

test('switching between Ctrl/Meta wheel and native pinch does not share their zoom gain', () => {
  const size = { width: 1200, height: 800 }, anchor = { x: 377.25, y: 291.5 }
  const event = Object.create({ deltaX: 0, deltaY: -100 * Math.log(2), deltaMode: 0, ctrlKey: true, metaKey: false })
  const heldCtrl = { ctrl: true, meta: false }, released = { ctrl: false, meta: false }
  expect(isNativePinch(event, heldCtrl)).toBe(false)
  expect(isNativePinch(event, released)).toBe(true)
  expect(isNativePinch({ ...event, ctrlKey: false, metaKey: true, deltaMode: 0, deltaX: 0 }, { ctrl: false, meta: true })).toBe(false)
  expect(isNativePinch({ ctrlKey: true, deltaMode: 1, deltaX: 0 }, released)).toBe(false)
  const original = { x: -41, y: 57, zoom: .5 }
  let view = wheelCamera(original, event, size, anchor, false, isNativePinch(event, heldCtrl))
  const wheelFactor = view.zoom / original.zoom
  expect(wheelFactor).toBeCloseTo(2 ** .3, 12)
  view = wheelCamera(view, event, size, anchor, false, isNativePinch(event, released))
  expect(view.zoom / original.zoom).toBeCloseTo(wheelFactor * 2, 12)
  closePoint(screenToWorld(view, anchor), screenToWorld(original, anchor))
})

test('fine wheel samples retain the same total zoom as one coarse sample at the same pointer', () => {
  const original = { x: 20, y: -30, zoom: .75 }, size = { width: 1440, height: 900 }, anchor = { x: 530, y: 240 }
  const coarse = wheelCamera(original, { deltaX: 0, deltaY: -120, deltaMode: 0, metaKey: true }, size, anchor)
  let fine = original
  for (let i = 0; i < 120; i++) fine = wheelCamera(fine, { deltaX: 0, deltaY: -1, deltaMode: 0, metaKey: true }, size, anchor)
  expect(fine.zoom).toBeCloseTo(coarse.zoom, 12)
  closePoint(screenToWorld(fine, anchor), screenToWorld(original, anchor))
})

test('camera clamps to 1%–25600% while preserving the anchor', () => {
  const view={x:10,y:20,zoom:1},anchor={x:400,y:300}
  for(const [zoom,expected] of [[0.0001,.01],[.01,.01],[.02,.02],[64,64],[256,256],[1000,256]]){const next=zoomAt(view,zoom,anchor);expect(next.zoom).toBe(expected);closePoint(screenToWorld(next,anchor),screenToWorld(view,anchor))}
})

test('CSS screen/world coordinates round trip across the range at large signed positions', () => {
  for (const zoom of zooms) {
    for (const x of [-1e7, -123.375, 0, 321.125, 1e7]) {
      const point = { x, y: -x + 0.375 }
      const view = { x: 483.125 - x * zoom, y: 277.625 + x * zoom, zoom }
      closePoint(screenToWorld(view, worldToScreen(view, point)), point)
      for (const screen of [
        { x: 0, y: 0 },
        { x: 483.125, y: 277.625 },
        { x: 1280, y: 960 },
      ])
        closePoint(worldToScreen(view, screenToWorld(view, screen)), screen)
    }
  }
})

test('every zoom pair preserves cursor and viewport-center anchors at +/-1e7 world coordinates', () => {
  for (const oldZoom of zooms) {
    for (const targetZoom of zooms) {
      for (const sign of [-1, 1]) {
        for (const anchor of [
          { x: 321.125, y: 199.625 },
          { x: 640, y: 480 },
        ]) {
          const point = { x: sign * 1e7 + 0.125, y: -sign * 1e7 + 0.625 }
          const view = {
            x: anchor.x - point.x * oldZoom,
            y: anchor.y - point.y * oldZoom,
            zoom: oldZoom,
          }
          const next = zoomAt(view, targetZoom, anchor)
          closePoint(screenToWorld(next, anchor), point)
          closePoint(worldToScreen(next, point), anchor)
          expect(next.zoom).toBe(targetZoom)
        }
      }
    }
  }
})

test('invalid or numerically overflowing cameras preserve the previous view', () => {
  const anchor={x:487.3,y:319.7},initial={x:-1e7+0.1,y:1e7+0.3,zoom:0.7}
  for(const target of [-Infinity,-1,0,Infinity,NaN])expect(zoomAt(initial,target,anchor)).toEqual(initial)
  expect(zoomAt(initial,1e9,anchor).zoom).toBe(256)
  expect(zoomAt(initial,Number.MAX_VALUE,anchor).zoom).toBe(256)
  expect(zoomAt(initial,initial.zoom,anchor)).toEqual(initial)
})

test('10000 repeated zoom cycles retain the anchor and do not accumulate visible camera drift', () => {
  for (const sign of [-1, 1]) {
    const anchor = { x: 347.125, y: 217.625 }
    const initial = { x: sign * 1e7 + 0.125, y: -sign * 1e7 + 0.625, zoom: 0.75 }
    const point = screenToWorld(initial, anchor)
    let view = initial
    for (let cycle = 0; cycle < 10_000; cycle++) {
      for (const zoom of [0.0001, 64, 0.125, 8, initial.zoom])
        view = zoomAt(view, zoom, anchor)
    }
    closePoint(view, initial, 1e-6)
    closePoint(worldToScreen(view, point), anchor, 1e-6)
    expect(view.zoom).toBe(initial.zoom)
  }
})

test('fit centers large signed bounds and keeps all corners within the requested CSS padding', () => {
  const size = { width: 1280, height: 960 }
  for (const sign of [-1, 1]) {
    for (const shape of [
      { width: 720, height: 240 },
      { width: 240, height: 720 },
    ]) {
      const bounds = { x: sign * 1e7, y: -sign * 1e7, ...shape }
      const view = fitBounds(bounds, size)
      closePoint(
        worldToScreen(view, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }),
        { x: size.width / 2, y: size.height / 2 },
      )
      const topLeft = worldToScreen(view, bounds)
      const bottomRight = worldToScreen(view, {
        x: bounds.x + bounds.width,
        y: bounds.y + bounds.height,
      })
      expect(topLeft.x).toBeGreaterThanOrEqual(40 - 1e-7)
      expect(topLeft.y).toBeGreaterThanOrEqual(40 - 1e-7)
      expect(bottomRight.x).toBeLessThanOrEqual(size.width - 40 + 1e-7)
      expect(bottomRight.y).toBeLessThanOrEqual(size.height - 40 + 1e-7)
    }
  }
})

test('fit centers tiny and huge scenes within the explicit zoom range', () => {
  const size = { width: 1280, height: 960 }
  expect(fitBounds({ x: 100, y: 200, width: 1, height: 1 }, size).zoom).toBe(256)
  const huge = { x: -1e7, y: -1e7, width: 2e7, height: 2e7 }
  const view = fitBounds(huge, size)
  expect(view.zoom).toBe(.01)
  // The center stays stable even when fitting would exceed the product range.
  closePoint(worldToScreen(view, { x: 0, y: 0 }), { x: 640, y: 480 })
  for (const bounds of [
    { x: 10, y: -20, width: 0, height: 0 },
    { x: 10, y: -20, width: 0, height: 200 },
  ]) {
    for (const viewport of [size, { width: 0, height: 0 }]) {
      const fitted = fitBounds(bounds, viewport)
      expect(Object.values(fitted).every(Number.isFinite)).toBe(true)
      closePoint(
        worldToScreen(fitted, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }),
        { x: viewport.width / 2, y: viewport.height / 2 },
      )
    }
  }
})

test('Sketch fits tiny, rotated and artboard selections with the native document margin', () => {
  const viewport = { width: 786, height: 608 }
  for (const [width, height, percentage] of [[5, 5, 1105], [238, 118, 272], [8.0769, 10.23077, 1009], [1922, 1080, 39]]) {
    const bounds = { x: -70, y: 210, width, height }
    const view = fitSelectedBounds(bounds, viewport, 'sketch')
    expect(Math.floor(view.zoom * 100)).toBe(percentage)
    closePoint(worldToScreen(view, { x: bounds.x + width / 2, y: bounds.y + height / 2 }), { x: 393, y: 304 })
    expect(fitSelectedBounds(bounds, viewport, 'figma')).toEqual(fitBounds(bounds, viewport))
  }
})

test('the selection fit places screen-space handles below the toolbar and inside the viewport', () => {
  const viewport = { x: 0, y: 52, width: 786, height: 608 }
  const selection = { x: 130, y: 100, width: 1920, height: 12084 }
  const fit = (box: typeof selection) => {
    const result = fitSelectedBounds(box, viewport, 'sketch')
    return { ...result, y: result.y + viewport.y }
  }
  const handles = (box: typeof selection, view: ReturnType<typeof fit>) => {
    const start = worldToScreen(view, box)
    return { x: start.x - 32, y: start.y - 32, width: box.width * view.zoom + 64, height: box.height * view.zoom + 64 }
  }
  const preferred = fit(selection)
  const fitted = fitSelectionWithHandles(selection, preferred, viewport, handles(selection, preferred))
  const screen = handles(selection, fitted)
  expect(fitted.zoom).toBeLessThan(preferred.zoom)
  expect(screen.y).toBeCloseTo(viewport.y + 1, 8)
  expect(screen.y + screen.height).toBeCloseTo(659, 8)
  const aboveScrollbar = fitSelectionWithHandles(selection, preferred, { ...viewport, height: 594 }, handles(selection, preferred))
  const above = handles(selection, aboveScrollbar)
  expect(above.y + above.height).toBeCloseTo(645, 8)
  const ordinary = { ...selection, width: 320, height: 220 }
  const ordinaryView = fit(ordinary)
  expect(fitSelectionWithHandles(ordinary, ordinaryView, viewport, handles(ordinary, ordinaryView))).toBe(ordinaryView)
})

test('Sketch ⌘4 reserves 75pt around top-level frames without changing the ⌘2 selection fit', () => {
  const viewport = { width: 788, height: 608 }
  for (const [width, height, framePercentage, selectionPercentage] of [
    [280, 260, 148, 196], [315, 240, 155, 209],
  ]) {
    const bounds = { x: 120, y: -80, width, height }
    const view = fitSketchTopLevelFrameBounds(bounds, viewport)
    expect(Math.floor(view.zoom * 100)).toBe(framePercentage)
    expect(Math.floor(fitSelectedBounds(bounds, viewport, 'sketch').zoom * 100)).toBe(selectionPercentage)
    closePoint(worldToScreen(view, { x: bounds.x + width / 2, y: bounds.y + height / 2 }), { x: 394, y: 304 })
    expect(worldToScreen(view, bounds).y).toBeCloseTo(75 * view.zoom, 8)
  }

  for (const size of [viewport, { width: 1000, height: 800 }, { width: 500, height: 400 }]) {
    const bounds = { x: 40, y: 90, width: 340, height: 240 }
    const view = fitSketchTopLevelFrameBounds(bounds, size)
    const topLeft = worldToScreen(view, bounds)
    const bottomRight = worldToScreen(view, { x: bounds.x + bounds.width, y: bounds.y + bounds.height })
    expect(topLeft.x).toBeGreaterThanOrEqual(75 * view.zoom - 1e-7)
    expect(topLeft.y).toBeGreaterThanOrEqual(75 * view.zoom - 1e-7)
    expect(size.width - bottomRight.x).toBeGreaterThanOrEqual(75 * view.zoom - 1e-7)
    expect(size.height - bottomRight.y).toBeGreaterThanOrEqual(75 * view.zoom - 1e-7)
  }
})

test('animation fit retains its 24px padding and existing 4x preview ceiling', () => {
  const size = { width: 600, height: 400 }
  const bounds = { x: -100, y: 200, width: 50, height: 40 }
  const view = fitBounds(bounds, size, { padding: 24, maxZoom: 4 })
  expect(view.zoom).toBe(4)
  closePoint(worldToScreen(view, { x: -75, y: 220 }), { x: 300, y: 200 })
  expect(fitBounds({ ...bounds, height: 400 }, size, { padding: 24, maxZoom: 4 }).zoom).toBe(0.88)
})

test('wheel pixel, line and page deltas normalize to viewport-local CSS pixels', () => {
  const size = { width: 1200, height: 800 }
  expect(wheelDeltaPixels({ deltaX: 1.5, deltaY: -2.25, deltaMode: 0 }, size)).toEqual({
    x: 1.5,
    y: -2.25,
  })
  expect(wheelDeltaPixels({ deltaX: 1.5, deltaY: -2.25, deltaMode: 1 }, size)).toEqual({
    x: 24,
    y: -36,
  })
  expect(wheelDeltaPixels({ deltaX: 0.5, deltaY: -0.25, deltaMode: 2 }, size)).toEqual({
    x: 600,
    y: -200,
  })
})

test('equivalent wheel modes produce the same anchored zoom for mouse and trackpad input', () => {
  const size = { width: 1200, height: 800 }
  const anchor = { x: 317.125, y: 433.625 }
  const view = { x: -1e7, y: 1e7, zoom: 1.25 }
  const point = screenToWorld(view, anchor)
  const results = [
    { deltaX: 0, deltaY: 16, deltaMode: 0 },
    { deltaX: 0, deltaY: 1, deltaMode: 1 },
    { deltaX: 0, deltaY: 0.02, deltaMode: 2 },
  ].map((event) =>
    wheelCamera(view, event, size, anchor, true),
  )
  expect(results[1]).toEqual(results[0])
  expect(results[2]).toEqual(results[0])
  closePoint(worldToScreen(results[0], point), anchor)
})

test.each(['zh-CN', 'en'] as const)('repeated control clicks use the latest camera before a React rerender without changing the document, locale=%s', locale => {
  interfacePreference.set({ locale })
  const editor = new Editor(blank())
  const initial = { x: -1e7 + 0.125, y: 1e7 + 0.625, zoom: 1 }
  editor.set({ view: initial })
  const document = editor.state.doc
  const size = { width: 1280, height: 960 }
  const anchor = { x: size.width / 2, y: size.height / 2 }
  const point = screenToWorld(initial, anchor)
  // Capture handlers from one render: repeated clicks must read the latest camera,
  // even before React has rendered a second time. Effects are covered in the GUI suite.
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  const old = internals.H
  let controls: ReturnType<typeof ViewControls>
  internals.H = {
    useRef: (current: unknown) => ({ current }),
    useId: () => 'camera-test-popover',
    useState: (initial: unknown) => [initial, () => {}],
    useEffect() {}, useLayoutEffect() {},
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  }
  try { controls = ViewControls({ editor, size, fit: () => {} }) } finally { internals.H = old }
  const button = (title: string) => {
    const find = (children: ReactNode): (() => void) | undefined => {
      for (const child of Children.toArray(children)) {
        if (!isValidElement<{ title?: string; onClick?: () => void; children?: ReactNode }>(child)) continue
        if (child.type === 'button' && child.props.title === title && child.props.onClick)
          return child.props.onClick
        const nested = find(child.props.children)
        if (nested) return nested
      }
    }
    const handler = find(controls.props.children)
    if (handler) return handler
    throw new Error(`Missing zoom button: ${title}`)
  }
  const zoomIn = button(interfaceText[locale].zoomIn)
  const zoomOut = button(interfaceText[locale].zoomOut)
  for (let i = 0; i < 3; i++) zoomIn()
  expect(editor.state.view.zoom).toBe(2)
  closePoint(worldToScreen(editor.state.view, point), anchor)
  for (let i = 0; i < 3; i++) zoomOut()
  expect(editor.state.view.zoom).toBe(initial.zoom)
  closePoint(editor.state.view, initial)
  expect(editor.state.doc).toBe(document)
  editor.dispose()
})


test('Shift wheel maps an unmodified vertical wheel to X without remapping native horizontal or diagonal input', () => {
  const size = { width: 800, height: 600 }
  expect(wheelDeltaPixels({ deltaX: 0, deltaY: 3, deltaMode: 1, shiftKey: true }, size)).toEqual({ x: 48, y: 0 })
  expect(wheelDeltaPixels({ deltaX: -24, deltaY: 0, deltaMode: 0, shiftKey: true }, size)).toEqual({ x: -24, y: 0 })
  expect(wheelDeltaPixels({ deltaX: 8.125, deltaY: -13.75, deltaMode: 0, shiftKey: true }, size)).toEqual({ x: 8.125, y: -13.75 })
})

test('camera-only updates retain panel snapshots while mutations and hover publish new snapshots', () => {
  const editor = new Editor(blank()), initial = editor.panelSnapshot(), document = editor.state.doc
  for (let i = 0; i < 100; i++) editor.set({ view: { x: i / 3, y: -i / 7, zoom: 1 + i / 100 } })
  expect(editor.panelSnapshot()).toBe(initial)
  expect('view' in initial).toBe(false)
  expect(editor.state.doc).toBe(document)
  expect(editor.canUndo).toBe(false)
  editor.notify('Changed'); expect(editor.panelSnapshot()).not.toBe(initial)
  expect(initial.message).not.toBe('Changed')
  const named = editor.panelSnapshot(); editor.set({ hover: 'target', hoverSource: 'canvas' })
  expect(editor.panelSnapshot()).not.toBe(named)
  expect(named.hover).toBe(null)
  editor.dispose()
})

test('revealInView keeps visible selections perfectly still and pans minimally otherwise', () => {
  const size = { width: 1000, height: 800 }
  const view = { x: 0, y: 0, zoom: 1 }
  // Fully inside the 48px margin: a click on a visible layer must not move a pixel.
  expect(revealInView(view, { x: 200, y: 200, width: 100, height: 80 }, size)).toBe(null)
  // Off the left edge: minimal pan brings it just inside the margin.
  const left = revealInView(view, { x: -300, y: 200, width: 100, height: 80 }, size)!
  expect(left).not.toBe(null)
  expect(left.zoom).toBe(1)
  expect(left.x).toBe(48 - (-300))
  expect(left.y).toBe(view.y)
  // Off the bottom: only the y axis moves.
  const bottom = revealInView(view, { x: 200, y: 900, width: 100, height: 80 }, size)!
  expect(bottom.x).toBe(view.x)
  expect(bottom.y).toBe(800 - 48 - (900 + 80))
  // Zoom is never changed, including fractional cameras.
  const zoomed = { x: 12.5, y: -7.25, zoom: 0.75 }
  const target = { x: -410, y: 358, width: 900, height: 700 }
  const panned = revealInView(zoomed, target, size)!
  expect(panned.zoom).toBe(zoomed.zoom)
  // The revealed bounds are inside the resulting viewport on both axes.
  expect(revealInView(panned, target, size)).toBe(null)
  // A wholly off-screen selection larger than the viewport centres so its
  // mass becomes visible instead of hugging an edge.
  const huge = { x: 2000, y: 3000, width: 20000, height: 20000 }
  const centred = revealInView(view, huge, size)!
  expect(centred.x).toBe(size.width / 2 - (huge.x + huge.width / 2))
  expect(centred.y).toBe(size.height / 2 - (huge.y + huge.height / 2))
})

test('revealInView keeps a partly visible oversized selection anchored instead of re-centring (#5807)', () => {
  // Issue #5807 on real document 117: Vector 2 selected at 1766.7% with the blue
  // L at the lower-left of a 934×640 canvas; Ctrl-clicking the distant Vector 3
  // in the layer list produced a 238×10 selection union. The old union
  // re-centre moved the camera to the empty middle of the union, evicting
  // every selected layer (both endpoints landed off-screen) while the zoom
  // readout stayed at 1766.7%.
  const size = { width: 934, height: 640 }
  const zoom = 17.667
  const view = { zoom, x: -(1120 * zoom) + 120, y: -(260 * zoom) + 460 }
  const bounds = { x: 1120, y: 260, width: 238, height: 10 }
  const next = revealInView(view, bounds, size)!
  // The oversized horizontal axis must stay anchored on the visible part.
  expect(next.x).toBeCloseTo(view.x, 6)
  expect(next.zoom).toBe(view.zoom)
  // The previously visible Vector 2 stays on screen after the reveal.
  const onScreen = (camera: { x: number; y: number; zoom: number }, x: number, y: number) =>
    x * camera.zoom + camera.x >= 0 && x * camera.zoom + camera.x <= size.width &&
    y * camera.zoom + camera.y >= 0 && y * camera.zoom + camera.y <= size.height
  expect(onScreen(next, 1120, 260)).toBe(true)
  expect(onScreen(next, 1130, 270)).toBe(true)
  // The old centre result is what evicted both selected endpoints.
  const oldCentred = {
    zoom,
    x: size.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: size.height / 2 - (bounds.y + bounds.height / 2) * zoom,
  }
  const offScreen = (camera: { x: number; y: number; zoom: number }, x: number) =>
    x * camera.zoom + camera.x < 0 || x * camera.zoom + camera.x > size.width
  expect(offScreen(oldCentred, 1120)).toBe(true)
  expect(offScreen(oldCentred, 1358)).toBe(true)
  // Same rule vertically: a taller-than-viewport selection that is partly
  // visible keeps its vertical camera axis while the fitting axis pans.
  const tall = { x: -100, y: -300, width: 200, height: 1200 }
  const pannedTall = revealInView({ x: 0, y: 0, zoom: 1 }, tall, size)!
  expect(pannedTall.y).toBe(0)
  expect(pannedTall.x).not.toBe(0)
  // An oversized selection that misses the viewport entirely still centres.
  const distant = { x: 1120, y: 260, width: 4700, height: 10 }
  const far = { x: 0, y: 0, zoom: 1 }
  const centred = revealInView(far, distant, size)!
  expect(centred.zoom).toBe(1)
  expect(centred.x).toBe(size.width / 2 - (distant.x + distant.width / 2))
})

test('keyboard zoom stops step through the Figma ladder and stay inside the camera clamp', () => {
  expect(zoomStep(1, 1)).toBe(1.25)
  expect(zoomStep(1.25, 1)).toBe(1.5)
  expect(zoomStep(1.5, 1)).toBe(2)
  expect(zoomStep(1.1, -1)).toBe(1)
  expect(zoomStep(1, -1)).toBe(0.75)
  expect(zoomStep(0.02, -1)).toBe(0.01)
  expect(zoomStep(0.01, -1)).toBe(0.01)
  expect(zoomStep(256, 1)).toBe(256)
  expect(zoomStep(Number.NaN, 1)).toBe(1)
})

test('Sketch steps honor actual size and round high zooms', () => {
  for (const [start, next, previous] of [
    [.38, .76, .19], [.74, 1, .37], [.82, 1, .41], [1, 2, .5],
    [1.42, 3, 1], [2, 4, 1], [2.24, 4, 1], [2.53, 5, 1], [3, 6, 2], [5, 10, 3],
  ]) {
    expect(zoomStep(start, 1, 'sketch')).toBeCloseTo(next, 12)
    expect(zoomStep(start, -1, 'sketch')).toBeCloseTo(previous, 12)
  }
  expect(zoomStep(.01, -1, 'sketch')).toBe(.01)
  expect(zoomStep(256, 1, 'sketch')).toBe(256)
})

test('requestReveal publishes a discrete signal the canvas can consume and filters unknown ids', () => {
  const editor = new Editor()
  const seen: (string[] | null)[] = []
  const unsubscribe = editor.subscribeReveal(() => seen.push(editor.revealSnapshot()?.ids ?? null))
  editor.requestReveal([])
  editor.requestReveal(['missing'])
  expect(seen).toEqual([])
  const node = editor.state.doc.pages[0].children[0]
  editor.requestReveal([node, node])
  expect(seen).toEqual([[node]])
  expect('view' in editor.panelSnapshot()).toBe(false)
  unsubscribe()
  editor.requestReveal([node])
  expect(seen).toHaveLength(1)
  editor.dispose()
})

test('every camera write path notifies camera subscribers with the settled effective view', () => {
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const runFrames = () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(0) } }
  try {
    const editor = new Editor(blank())
    const seen: { effective: Editor['state']['view'] }[] = []
    const stop = editor.subscribeCamera(() => { seen.push({ effective: editor.effectiveView() }) })
    // After each write path the last notification must carry exactly the
    // camera a subscriber reads now: no missed frame, no stale value.
    const settled = (label: string) => {
      expect(seen.length, `${label}: notified`).toBeGreaterThan(0)
      expect(seen.at(-1)!.effective, `${label}: last notification matches effectiveView`).toBe(editor.effectiveView())
    }

    // set({view}) direct commit (navigation recall, programmatic camera writes).
    editor.set({ view: { x: 1, y: 2, zoom: 1 } })
    settled('set({view})')
    // setViewCoalesced leading commit (first pan/zoom input).
    editor.setViewCoalesced({ x: 4, y: 5, zoom: 1 }, true)
    runFrames()
    settled('setViewCoalesced leading')
    // Parked burst then flushPendingView (gesture end / zoom button base).
    editor.setViewCoalesced({ x: 9, y: 8, zoom: 2 }, false)
    expect(editor.effectiveView()).toEqual({ x: 9, y: 8, zoom: 2 })
    settled('setViewCoalesced park')
    editor.flushPendingView()
    expect(editor.effectiveView()).toEqual(editor.state.view)
    settled('flushPendingView')
    // begin/endTemporaryZoom (pinch session entry and exit).
    expect(editor.beginTemporaryZoom({ x: 10, y: 10 })).toBe(true)
    settled('beginTemporaryZoom')
    editor.endTemporaryZoom()
    runFrames()
    settled('endTemporaryZoom')
    // Navigation commands (fit / 100% / zoom buttons publish complete targets).
    editor.setViewFromCommand({ x: 40, y: 40, zoom: 1 })
    settled('setViewFromCommand')
    // A camera-only commit must not leak into the document panel snapshot:
    // panelSnapshot keeps its identity, so view-free subscribers bail out.
    const panelBefore = editor.panelSnapshot()
    editor.setViewFromCommand({ x: 41, y: 40, zoom: 1 })
    expect(editor.panelSnapshot()).toBe(panelBefore)
    expect('view' in panelBefore).toBe(false)
    stop()
    editor.dispose()
  } finally { vi.unstubAllGlobals() }
})

test('canvasSnapshot keeps its identity across camera-only writes and never holds a transaction back', () => {
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const runFrames = () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(0) } }
  const doc = blank('Canvas snapshot')
  doc.nodes.n1 = node('rectangle', 0, 0, 100, 80)
  doc.pages[0].children = ['n1']
  const editor = new Editor(doc)
  try {
    expect('view' in editor.canvasSnapshot()).toBe(false)
    // Camera-only writes through every path: identity stays, view stays out.
    const before = editor.canvasSnapshot()
    let notifications = 0
    const stop = editor.subscribe(() => { notifications += 1 })
    editor.set({ view: { x: 1, y: 2, zoom: 1 } })
    editor.setViewCoalesced({ x: 3, y: 4, zoom: 1 }, false)
    editor.flushPendingView()
    editor.setViewFromCommand({ x: 5, y: 6, zoom: 2 })
    editor.beginTemporaryZoom({ x: 0, y: 0 })
    editor.endTemporaryZoom()
    runFrames()
    expect(editor.canvasSnapshot()).toBe(before)
    expect(notifications).toBeGreaterThan(0) // the channel still notifies; uSES bails out on identity
    stop()
    // Real committed state reaches the shell immediately — no panel-style hold.
    editor.select(['n1'])
    expect(editor.canvasSnapshot()).not.toBe(before)
    expect(editor.canvasSnapshot().selection).toEqual(['n1'])
    editor.set({ tool: 'frame' })
    expect(editor.canvasSnapshot().tool).toBe('frame')
    // During a drag transaction canvasSnapshot exposes the preview doc while
    // panelSnapshot keeps the authored tree it already published (the semantic
    // difference between them; panels subscribe from mount, so the hold is live).
    const authored = editor.state.doc
    editor.panelSnapshot()
    editor.begin('Pointer edit'); editor.preview({ n1: { transform: [1, 0, 0, 1, 5, 0] } })
    expect(editor.canvasSnapshot().doc).not.toBe(authored)
    expect(editor.panelSnapshot().doc).toBe(authored)
    editor.cancel()
    expect(editor.canvasSnapshot().doc).toBe(authored)
    // Camera writes after real changes still keep the new identity.
    const afterEdit = editor.canvasSnapshot()
    editor.setViewFromCommand({ x: 7, y: 8, zoom: 1 })
    expect(editor.canvasSnapshot()).toBe(afterEdit)
  } finally {
    editor.dispose()
    vi.unstubAllGlobals()
  }
})

test.each(['sketch', 'figma'] as const)('selection fit in %s accounts for a tiny backdrop without changing ordinary zoom', async mode => {
  const { fitEditorCamera } = await import('./editor-commands')
  const { effect } = await import('./model')
  const size = { width: 960, height: 900 }
  const doc = blank()
  const dot = node('vector', 325, 599, 14, 14)
  dot.effects = [{ ...effect('background-blur'), radius: 18.39 }]
  doc.nodes[dot.id] = dot
  doc.pages[0].children = [dot.id]
  const editor = new Editor(doc)
  try {
    editor.select([dot.id])
    fitEditorCamera(editor, size, true, mode)
    const fitted = editor.state.view
    expect(fitted.zoom).toBeGreaterThan(8)
    expect(fitted.zoom * 3 * 18.39).toBeLessThanOrEqual(450.00001)
    const center = worldToScreen(fitted, { x: 332, y: 606 })
    fitEditorCamera(editor, size, false, mode)
    expect(editor.state.view.zoom).toBeGreaterThan(fitted.zoom)
    dot.effects[0].visible = false
    fitEditorCamera(editor, size, true, mode)
    const ordinary = editor.state.view
    expect(ordinary.zoom).toBeGreaterThan(fitted.zoom)
    const target = worldToScreen(ordinary, { x: 332, y: 606 })
    expect(center.x).toBeCloseTo(target.x)
    expect(center.y).toBeCloseTo(target.y)
  } finally {
    editor.dispose()
  }
})
