import { describe, expect, test } from 'vitest'
import {
  clipSegmentToViewport,
  clippedScreenEdgesPath,
  crispScreenOutlinePath,
  crispStrokeQuad,
  overlayVertices,
  transformOverlay,
  translateOverlay,
  type CanvasOverlay,
} from './canvas-overlay'
import { residentFrameMessage } from './resident-frame'
import { feedbackTransformForElement, moveCanvasFeedback } from '../../canvas-move-feedback'
import { selectionLocalBounds } from '../../canvas-view'
import { scene } from '../../geometry'
import { blank, node, type Point } from '../../model'

describe('high-zoom selection overlay (#2318)', () => {
  test('clips huge high-zoom selection box edges in float64 to exact viewport coordinates at 25600% zoom', () => {
    const corners: Point[] = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 800 },
      { x: 0, y: 800 },
    ]
    // Zoom = 256 (25600%): top edge y=0 maps to screen y=200.25, left edge x=0 maps to screen x=300.5,
    // while right/bottom edges are at x=256300.5 and y=205000.25 (way off screen).
    const view = { x: 300.5, y: 200.25, zoom: 256 }
    const data = overlayVertices(
      { selection: { corners, handles: true }, pixelGrid: false },
      view,
      1280,
      720,
    )
    // Only top edge + left edge + 1 visible top-left corner handle should emit geometry
    expect(data.length).toBeGreaterThan(0)
    expect(data.length).toBeLessThan(400)
    for (let i = 0; i < data.length; i += 8) {
      const x = data[i], y = data[i + 1]
      expect(Number.isFinite(x)).toBe(true)
      expect(Number.isFinite(y)).toBe(true)
      expect(x).toBeGreaterThanOrEqual(-32)
      expect(x).toBeLessThanOrEqual(1280 + 32)
      expect(y).toBeGreaterThanOrEqual(-32)
      expect(y).toBeLessThanOrEqual(720 + 32)
    }
    // First quad is the top horizontal edge at y = floor(200.25) = 200..201 spanning x = 300..1297
    const topEdgeYs = Array.from({ length: 6 }, (_, i) => data[i * 8 + 1])
    expect(Math.min(...topEdgeYs)).toBe(200)
    expect(Math.max(...topEdgeYs)).toBe(201)
  })

  test('dashed component-set and mask chrome at 25600% zoom clips dashes to viewport instead of overflowing vertex budget', () => {
    const corners: Point[] = [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 2000 },
      { x: 0, y: 2000 },
    ]
    // Edge length in screen px = 512,000 px! Unclipped dashed loop would emit >300,000 vertices.
    const view = { x: -200000, y: 120.25, zoom: 256 }
    for (const chrome of ['component-set', 'mask'] as const) {
      const data = overlayVertices(
        { selection: { corners, handles: false, chrome }, pixelGrid: false },
        view,
        1280,
        720,
      )
      // 1280px viewport / 10px dash period ~= 132 dashes * 6 verts * 8 floats ~= 6336 floats
      expect(data.length).toBeGreaterThan(0)
      expect(data.length).toBeLessThan(12000)
      for (let i = 0; i < data.length; i += 8) {
        expect(data[i]).toBeGreaterThanOrEqual(-64)
        expect(data[i]).toBeLessThanOrEqual(1280 + 64)
      }
    }
  })

  test('viewport entirely inside a zoomed selection box emits zero fake border edges', () => {
    const corners: Point[] = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ]
    // Looking at center of 1000x1000 box at 256x zoom: all 4 edges are >100,000px away from viewport
    const view = { x: -128000, y: -128000, zoom: 256 }
    const gpuData = overlayVertices(
      { selection: { corners, handles: true }, pixelGrid: false },
      view,
      1280,
      720,
    )
    expect(gpuData.length).toBe(0)
    expect(crispScreenOutlinePath(corners, view, 1280, 720, 1)).toBe('')
    expect(clippedScreenEdgesPath(corners, view, 1280, 720)).toBe('')
  })

  test('slightly rotated edge at high zoom is not snapped flat off its corners', () => {
    // 25px vertical drift across 256,000px length (~0.0056 deg). Previously 1e-4 * 256000 = 25.6 triggered horizontal snap!
    const a: Point = { x: 0, y: 100 }
    const b: Point = { x: 256000, y: 125 }
    const quad = crispStrokeQuad(a, b, 1)!
    expect(quad).not.toBeNull()
    // Endpoints stay close to their true rotated positions rather than snapping b.y down to 100
    expect((quad[1].y + quad[2].y) / 2).toBeCloseTo(125, 4)
    expect((quad[0].y + quad[3].y) / 2).toBeCloseTo(100, 4)
  })

  test('crispScreenOutlinePath clips long visible edge accurately at 128x zoom', () => {
    const corners: Point[] = [
      { x: 10, y: 20 },
      { x: 510, y: 20 },
      { x: 510, y: 420 },
      { x: 10, y: 420 },
    ]
    // Screen top edge at y = 20*128 - 2460 = 100, x from -12800..51200 -> clipped to [-8, 808]
    const view = { x: -14080, y: -2460, zoom: 128 }
    const path = crispScreenOutlinePath(corners, view, 800, 600, 1)
    expect(path.length).toBeGreaterThan(0)
    // Extract all numeric coordinates and assert they remain viewport-bounded
    const coords = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
    expect(coords.length).toBe(8) // exactly 1 visible edge quad (4 points * 2)
    for (let i = 0; i < coords.length; i += 2) {
      expect(coords[i]).toBeGreaterThanOrEqual(-16)
      expect(coords[i]).toBeLessThanOrEqual(816)
      expect(coords[i + 1]).toBeGreaterThanOrEqual(100)
      expect(coords[i + 1]).toBeLessThanOrEqual(101)
    }
  })

  test('residentFrameMessage preserves selection.chrome and selection.members across worker boundary', () => {
    const overlay: CanvasOverlay = {
      pixelGrid: false,
      selection: {
        corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
        handles: true,
        owners: ['a', 'b'],
        chrome: 'component-set',
        members: [
          { corners: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 50 }, { x: 0, y: 50 }], reference: true },
          { corners: [{ x: 60, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 60, y: 50 }] },
        ],
      },
    }
    const wire = residentFrameMessage({
      width: 400,
      height: 300,
      dpr: 2,
      view: { x: 0, y: 0, zoom: 1 },
      overlay,
      items: [],
    } as any)
    expect(wire.overlay?.selection?.chrome).toBe('component-set')
    expect(wire.overlay?.selection?.members).toHaveLength(2)
    expect(wire.overlay?.selection?.members?.[0].reference).toBe(true)

    const moved = translateOverlay(wire.overlay!, new Map([['a', { x: 10, y: -5 }]]))
    expect(moved.selection?.members?.[0].corners[0]).toEqual({ x: 10, y: -5 })
    const transformed = transformOverlay(wire.overlay!, new Map([['a', [1, 0, 0, 1, 20, 30]]]))
    expect(transformed.selection?.members?.[1].corners[0]).toEqual({ x: 80, y: 30 })

    // GPU vertices include member outlines in addition to union box
    const withMembers = overlayVertices(wire.overlay!, { x: 0, y: 0, zoom: 1 }, 400, 300)
    const withoutMembers = overlayVertices(
      { ...wire.overlay!, selection: { ...wire.overlay!.selection!, members: undefined } },
      { x: 0, y: 0, zoom: 1 },
      400,
      300,
    )
    expect(withMembers.length).toBeGreaterThan(withoutMembers.length)
  })

  test('moveCanvasFeedback scales translations and conjugates matrices inside zoom > 16 .selection-screen-chrome', () => {
    const attrs = new Map<string, string>([
      ['data-screen-zoom', '64'],
      ['data-screen-vx', '100'],
      ['data-screen-vy', '-200'],
    ])
    const screenGroup = {
      getAttribute: (name: string) => attrs.get(name) ?? null,
    }
    const outline = {
      style: { transform: '' },
      getAttribute: (name: string) => (name === 'data-testid' ? 'canvas-selection-outline' : null),
      closest: (selector: string) => (selector === '.selection-screen-chrome' ? screenGroup : null),
    } as unknown as SVGElement

    // Pure translation: world delta (2, -3) at zoom=64 => screen delta (128px, -192px)
    expect(feedbackTransformForElement(outline, { x: 2, y: -3 })).toBe('translate(128px,-192px)')

    // Rotation by 90 deg around world origin: a=0, b=1, c=-1, d=0, tx=0, ty=0
    // World point (10, 5) maps to screen S(10,5) = (740, 120).
    // Rotated world point is (-5, 10) -> S(-5,10) = (-220, 440).
    const tf = feedbackTransformForElement(outline, { x: 0, y: 0 }, [0, 1, -1, 0, 0, 0])
    const m = tf.match(/matrix\(([^)]+)\)/)![1].split(',').map(Number)
    const sx = m[0] * 740 + m[2] * 120 + m[4]
    const sy = m[1] * 740 + m[3] * 120 + m[5]
    expect(sx).toBeCloseTo(-220, 6)
    expect(sy).toBeCloseTo(440, 6)

    // Verify moveCanvasFeedback invokes screen-space scaling on elements inside .selection-screen-chrome
    const originals = new Map<SVGElement, string>()
    const fakeHost = {
      querySelector: () => null,
      querySelectorAll: () => [outline],
    } as unknown as ParentNode
    moveCanvasFeedback(fakeHost, ['n1'], { x: 1.5, y: 2 }, originals)
    expect(outline.style.transform).toBe('translate(96px,128px)')
  })

  test('boolean group bounds do not expand to unclipped operand union', () => {
    const doc = blank('bool-bounds')
    const pageId = doc.pages[0].id
    const opA = node('rectangle', 0, 0, 100, 100)
    const opB = node('rectangle', 80, 80, 200, 200)
    const boolGroup = node('group', 0, 0, 100, 100)
    boolGroup.booleanOperation = 'subtract'
    boolGroup.children = [opA.id, opB.id]
    doc.nodes[opA.id] = opA
    doc.nodes[opB.id] = opB
    doc.nodes[boolGroup.id] = boolGroup
    doc.pages[0].children.push(boolGroup.id)

    expect(selectionLocalBounds(doc, boolGroup.id)).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    const entry = scene(doc, pageId).find(e => e.id === boolGroup.id)!
    expect(entry.bounds).toEqual({ x: 0, y: 0, width: 100, height: 100 })
  })

  test('clipSegmentToViewport handles non-finite inputs safely', () => {
    expect(clipSegmentToViewport({ x: Number.NaN, y: 0 }, { x: 10, y: 10 }, 800, 600)).toBeNull()
    expect(clipSegmentToViewport({ x: 0, y: Number.POSITIVE_INFINITY }, { x: 10, y: 10 }, 800, 600)).toBeNull()
  })
})
