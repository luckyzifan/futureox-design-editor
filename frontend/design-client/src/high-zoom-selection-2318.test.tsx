// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import {
  clippedScreenEdgesPath,
  crispScreenOutlinePath,
  crispScreenSegmentPath,
  crispStrokeQuad,
  overlayVertices,
} from './kernel/gpu/canvas-overlay'
import { residentFrameMessage } from './kernel/gpu/resident-frame'
import { moveCanvasFeedback, worldFeedbackToScreenTransform } from './canvas-move-feedback'
import { CameraReprojection } from './kernel/camera-reprojection'
import { localBounds, selectionLocalBounds } from './canvas-view'
import { apply, boxPoints, bounds, rotate, scene, translate, multiply } from './geometry'
import { blank, node, stroke, type Matrix, type Point } from './model'
import { Editor } from './engine'
import { Canvas } from './Canvas'

const boundary = vi.hoisted(() => ({ props: null as any, initial: false }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      useLayoutEffect(() => {
        if (boundary.initial) return
        boundary.initial = true
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props])
      return <div data-testid="surface-boundary" />
    },
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#2318 P0: dashed component-set/mask outlines and dashed measurements clip to viewport at 1600%-25600% without overflowing 65536 vertices', () => {
  const corners = [
    { x: 0, y: 0 },
    { x: 1000, y: 0 },
    { x: 1000, y: 1000 },
    { x: 0, y: 1000 },
  ]
  for (const zoom of [16, 64, 256]) {
    // Top edge y=0 runs horizontally across y=150 CSS px through the 1440px viewport.
    const view = { x: -50 * zoom + 200, y: 150, zoom }
    for (const chrome of ['component-set', 'mask'] as const) {
      const verts = overlayVertices(
        {
          pixelGrid: false,
          selection: { corners, handles: true, chrome },
          measurements: [{ from: { x: 0, y: 0 }, to: { x: 1000, y: 0 }, axis: 'horizontal', dash: true, tick: false }],
        },
        view,
        1440,
        900,
        2,
      )
      const vertexCount = verts.length / 8
      expect(vertexCount).toBeGreaterThan(0)
      expect(vertexCount).toBeLessThan(65536)
      expect([...verts].every(Number.isFinite)).toBe(true)
      for (let i = 0; i < verts.length; i += 8) {
        expect(verts[i]).toBeGreaterThanOrEqual(-32)
        expect(verts[i]).toBeLessThanOrEqual(1472)
        expect(verts[i + 1]).toBeGreaterThanOrEqual(-32)
        expect(verts[i + 1]).toBeLessThanOrEqual(932)
      }
    }
    // Completely off-screen edges (viewport strictly inside 1000x1000 interior) clip to 0 vertices.
    const interior = overlayVertices(
      { pixelGrid: false, selection: { corners, handles: true, chrome: 'component-set' } },
      { x: -50 * zoom + 200, y: -50 * zoom + 150, zoom },
      1440,
      900,
      2,
    )
    expect(interior).toHaveLength(0)
  }
})

test('#2318 P0: residentFrameMessage preserves selection.chrome for component-set and mask overlays', () => {
  for (const chrome of ['component-set', 'mask'] as const) {
    const msg = residentFrameMessage({
      view: { x: 0, y: 0, zoom: 64 },
      width: 1440,
      height: 900,
      dpr: 2,
      interaction: false,
      items: [],
      overlay: {
        pixelGrid: false,
        selection: {
          corners: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
          handles: true,
          chrome,
        },
      },
    })
    expect(msg.overlay?.selection?.chrome).toBe(chrome)
  }
})

test('#2318 P0: screen-space crisp paths avoid float32 collapse at zoom=256 and world x >= 32768', () => {
  const view = { x: -100000 * 256 + 100, y: -50000 * 256 + 100, zoom: 256 }
  const corners = [
    { x: 100000, y: 50000 },
    { x: 100002, y: 50000 },
    { x: 100002, y: 50002 },
    { x: 100000, y: 50002 },
  ]
  const outline = crispScreenOutlinePath(corners, view, 1, { width: 1440, height: 900 }, 1)
  expect(outline).toContain('M')
  const quads = [...outline.matchAll(/M([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) Z/g)]
  expect(quads).toHaveLength(4)
  for (const q of quads) {
    const xs = [1, 3, 5, 7].map(i => Math.fround(Number(q[i])))
    const ys = [2, 4, 6, 8].map(i => Math.fround(Number(q[i])))
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(1)
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThanOrEqual(1)
  }

  const guide = crispScreenSegmentPath({ x: 100000, y: 49990 }, { x: 100000, y: 50010 }, view, 1, { width: 1440, height: 900 }, 1)
  expect(guide).toContain('M')

  // Huge 200,000px shape at 25600% (51.2M CSS px > Blink LayoutUnit max) clips cleanly to viewport.
  const huge = [
    { x: 0, y: 0 },
    { x: 200000, y: 0 },
    { x: 200000, y: 200000 },
    { x: 0, y: 200000 },
  ]
  const clipped = clippedScreenEdgesPath(huge, { x: 20, y: 20, zoom: 256 }, { width: 1440, height: 900 })
  const segs = [...clipped.matchAll(/M([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+)/g)]
  expect(segs).toHaveLength(2) // Only top and left edges intersect viewport; no artificial border edges.
  for (const s of segs) {
    for (const coord of s.slice(1).map(Number)) {
      expect(Math.abs(coord)).toBeLessThanOrEqual(1500)
    }
  }
})

test('#2318 P1: crispStrokeQuad fixes micro-angle drift (0.005 deg at 25600%) and aligns fractional DPR cleanly', () => {
  const length = 1000 * 256
  const rad = (0.005 * Math.PI) / 180
  const a: Point = { x: 0, y: 100 }
  const b: Point = { x: Math.cos(rad) * length, y: 100 + Math.sin(rad) * length }
  const quad = crispStrokeQuad(a, b, 1, 2)!
  expect(quad).not.toBeNull()
  // Right-end centerline must stay aligned with true endpoint b.y (~122.34), NOT snapped to 100.
  const rightMidY = (quad[1].y + quad[2].y) / 2
  expect(Math.abs(rightMidY - b.y)).toBeLessThan(0.01)

  // True 90° residual (6.12e-17 * length) still snaps cleanly.
  const ortho = crispStrokeQuad({ x: 10.3, y: 20.6 }, { x: 110.3, y: 20.6 + 1e-10 }, 1, 1)!
  expect(ortho[0].y).toBe(20)
  expect(ortho[2].y).toBe(21)

  // Fractional DPR aligns to physical pixel grid with constant physical pixel thickness.
  for (const dpr of [1.25, 1.5, 1.75, 2]) {
    const expectedPhysical = Math.max(1, Math.round(1 * dpr))
    for (const offset of [0.05, 0.25, 0.4, 0.67, 0.91]) {
      const q = crispStrokeQuad({ x: 10, y: 20 + offset }, { x: 80, y: 20 + offset }, 1, dpr)!
      const p0 = q[0].y * dpr
      const p1 = q[2].y * dpr
      expect(Math.abs(p0 - Math.round(p0))).toBeLessThan(1e-6)
      expect(Math.abs(p1 - Math.round(p1))).toBeLessThan(1e-6)
      expect(Math.round(p1 - p0)).toBe(expectedPhysical)
    }
  }
})

test('#2318 P0: moveCanvasFeedback converts world offset and rotation matrices into screen space inside selection-screen-chrome', () => {
  const dom = new JSDOM(`
    <svg>
      <g class="selection selection-screen-chrome" data-view-x="-12800" data-view-y="-6400" data-view-zoom="256">
        <polygon data-testid="canvas-selection-outline"/>
        <g data-testid="rotation-origin"><g transform="translate(100 50)"></g></g>
      </g>
      <g data-frame-title-owner="moving"/>
    </svg>
  `)
  try {
    const host = dom.window.document.querySelector('svg')!
    const outline = host.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
    const origin = host.querySelector<SVGElement>('[data-testid="rotation-origin"]')!
    const title = host.querySelector<SVGElement>('[data-frame-title-owner="moving"]')!

    const originals = new Map<SVGElement, string>()
    moveCanvasFeedback(host, ['moving'], { x: 1, y: -0.5 }, originals, { x: -12800, y: -6400, zoom: 256 })
    expect(outline.style.transform).toBe('translate(256px,-128px)')
    expect(origin.style.transform).toBe('translate(256px,-128px)')
    expect(title.style.transform).toBe('translate(1px,-0.5px)')

    // Rotation around world pivot (50, 25) projects to screen pivot (0, 0) at view=(-12800, -6400, zoom=256).
    const pivot = { x: 50, y: 25 }
    const worldRot = multiply(multiply(translate(pivot.x, pivot.y), rotate(90)), translate(-pivot.x, -pivot.y))
    const view = { x: -12800, y: -6400, zoom: 256 }
    const screenCss = worldFeedbackToScreenTransform({ x: 0, y: 0, matrix: worldRot }, worldRot, view)
    const nums = screenCss.slice(7, -1).split(',').map(Number) as Matrix
    // World point (51, 25) -> screen (256, 0). Rotating +90° CW around (50, 25) maps it to world (50, 26) -> screen (0, 256).
    const rotatedScreen = apply(nums, { x: 256, y: 0 })
    expect(rotatedScreen.x).toBeCloseTo(0, 8)
    expect(rotatedScreen.y).toBeCloseTo(256, 8)
  } finally {
    dom.window.close()
  }
})

test('#2318 P1: mounted Canvas at zoom=256 keeps multi-select child boxes visible under GPU ownership and wraps rotation-origin cleanly', async () => {
  boundary.props = null
  boundary.initial = false
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as any)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (v: string) => v })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

  const doc = blank('High Zoom Multi')
  const a = node('rectangle', 10, 10, 2, 2)
  const b = node('rectangle', 13, 10, 2, 2)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editor.set({ view: { x: -10 * 256 + 100, y: -10 * 256 + 100, zoom: 256 }, pixelGrid: false })
  editor.select([a.id, b.id])

  const mount = document.createElement('div')
  document.body.append(mount)
  const root: Root = createRoot(mount)
  try {
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const p = boundary.props
    await act(async () => {
      p.onPresentation({
        ...p,
        document: editor.state.doc,
        epoch: p.presentationEpoch,
        pixelRatio: 1,
        managed: true,
        gpuOverlay: true,
        gpuSelectionIdentity: p.overlay.selectionIdentity,
        gpuOverlayIdentity: p.overlay.uiIdentity,
        preview: false,
      })
    })
    // GPU owns outer union box (opacity=0), while per-member child boxes MUST stay visible (opacity=1)!
    expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('opacity')).toBe('0')
    const members = [...mount.querySelectorAll('[data-testid="canvas-selection-member"]')]
    expect(members).toHaveLength(2)
    expect(members.every(el => el.getAttribute('opacity') === '1')).toBe(true)

    const screenChrome = mount.querySelector('.selection-screen-chrome')
    expect(screenChrome?.getAttribute('data-view-zoom')).toBe('256')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('#2318 P1: .stage allows overflow: visible and CameraReprojection avoids >2x CSS stretch when gpuOverlay is baked', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.stage\s*\{[^}]*overflow:\s*visible\s*;/)

  const dom = new JSDOM('<div data-testid="canvas"><canvas></canvas><svg class="stage"></svg></div>')
  vi.stubGlobal('document', dom.window.document)
  try {
    const host = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const canvas = host.querySelector('canvas')!
    const stage = host.querySelector<SVGSVGElement>('svg.stage')!
    stage.style.setProperty('--canvas-chrome-x', '0px')
    stage.style.setProperty('--canvas-chrome-y', '0px')
    stage.style.setProperty('--canvas-chrome-zoom', '1')
    const proj = new CameraReprojection(canvas, host)
    const backing = {
      presentationId: 'baked',
      view: { x: 0, y: 0, zoom: 1 },
      width: 200,
      height: 200,
      dpr: 1,
      interaction: false,
      ids: [1],
      gpuOverlay: true,
    }
    proj.update(backing, backing.view, 200, 200, true)
    // Zoom jump past 2x must not apply a 16x CSS scale to svg.stage.
    proj.update(backing, { x: 0, y: 0, zoom: 8 }, 200, 200, true)
    expect(stage.style.transform).toBe('')
    proj.dispose()
  } finally {
    dom.window.close()
  }
})

test('#2318 P2: boolean group, dynamicStroke, and rotated curve child inside group compute tight accurate bounds', () => {
  // 1. Boolean group (subtract) with vectorGeometry must not expand to operand child union.
  const doc = blank('Bounds accuracy')
  const boolGroup = node('group', 0, 0, 50, 50)
  boolGroup.booleanOperation = 'subtract'
  boolGroup.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [{ move: [0, 0] }, { line: [50, 0] }, { line: [50, 50] }, { line: [0, 50] }, 'close'],
  }
  const bigOperand = node('rectangle', -100, -100, 300, 300)
  boolGroup.children = [bigOperand.id]
  doc.nodes[boolGroup.id] = boolGroup
  doc.nodes[bigOperand.id] = bigOperand
  doc.pages[0].children = [boolGroup.id]
  expect(selectionLocalBounds(doc, boolGroup.id)).toEqual({ x: 0, y: 0, width: 50, height: 50 })
  const boolEntry = scene(doc, doc.pages[0].id).find(e => e.id === boolGroup.id)!
  expect(boolEntry.bounds).toEqual({ x: 0, y: 0, width: 50, height: 50 })

  // 2. Dynamic stroke expands localBounds beyond base guide bounds.
  const line = node('vector', 0, 0, 100, 1)
  line.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
  }
  line.strokes = [stroke('#000000', 10)]
  const plainBounds = localBounds(line)
  const wavy = { ...line, dynamicStroke: { frequency: 0.5, wiggle: 1, smoothen: 0.2, seed: 42 } }
  const wavyBounds = localBounds(wavy)
  expect(wavyBounds.height).toBeGreaterThan(plainBounds.height)

  // 3. Group containing a 45°-rotated diagonal curve uses transformed curve extrema, tighter than rotated AABB.
  const curveDoc = blank('Rotated curve group')
  const grp = node('group', 0, 0, 100, 100)
  const curve = node('vector', 0, 0, 100, 100)
  curve.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
  }
  curve.transform = rotate(-45) // Aligns diagonal (0,0)-(100,100) horizontally onto x-axis (height ~ 0)!
  grp.children = [curve.id]
  curveDoc.nodes[grp.id] = grp
  curveDoc.nodes[curve.id] = curve
  curveDoc.pages[0].children = [grp.id]
  const tight = selectionLocalBounds(curveDoc, grp.id)
  const naiveAabb = bounds(boxPoints(localBounds(curve)).map(p => apply(curve.transform, p)))
  expect(tight.height).toBeLessThan(1)
  expect(naiveAabb.height).toBeGreaterThan(100)
})
