import { describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { exportPixelSize } from './export-pixel-size'
import { rasterExportBounds, svgSource } from './export'
import { blank, node, paint, stroke, type Matrix, type Point } from './model'
import {
  sketchExportBlockedLayers,
  sketchExportFailureNotice,
  sketchExportFailureText,
  sketchExportRefusalCode,
} from './sketch-export-failure-text'
import { sketchSvgSelectionBounds, trimSubpixelStrokeBleedEdges } from './sketch-export-bounds'

function rotatedCenterMatrix(cx: number, cy: number, w: number, h: number, degrees: number): Matrix {
  const rad = (degrees * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const hx = w * 0.5
  const hy = h * 0.5
  return [cos, sin, -sin, cos, cx - (cos * hx - sin * hy), cy - (sin * hx + cos * hy)]
}

function issue6732Fixture(options: { clip: boolean; mode: 'sketch' | 'plain' | 'figma'; angle?: number }) {
  const doc = blank('Issue 6732')
  doc.schemaVersion = 40
  const parent = node('frame', 0, 0, 230, 70)
  parent.name = 'Scroll Frame'
  parent.clip = options.clip
  parent.fills = [paint('#ffffff')]
  parent.strokes = [stroke('#ff0000', 4)]
  parent.opacity = 0.5
  const green = node('rectangle', 113, 3, 89, 70)
  green.name = 'QA green'
  green.transform = rotatedCenterMatrix(157.5, 38, 89, 70, options.angle ?? 17)
  green.fills = [paint('#00ff00')]
  parent.children = [green.id]
  doc.nodes = { [parent.id]: parent, [green.id]: green }
  doc.pages[0].children = [parent.id]
  if (options.mode === 'sketch') {
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: { sketchCurrentPageId: doc.pages[0].id },
    }
  } else if (options.mode === 'figma') {
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: { figDocument: { source: 'figma' } },
    }
  }
  return { doc, pageId: doc.pages[0].id, parent, green }
}

describe('#6854 Sketch export layer nesting depth refusal localization', () => {
  test('parses layer-nesting-limit code, resolves layer label, and hides raw UUIDs', () => {
    const doc = blank('Deep Tree')
    const leaf = node('vector', 0, 0, 20, 20)
    leaf.id = '11111111-2222-4333-8444-555555555555'
    leaf.name = 'Deep Leaf Vector'
    doc.nodes = { [leaf.id]: leaf }
    doc.pages[0].children = [leaf.id]
    const error = new Error(
      `Sketch export layer nesting exceeds the maximum depth of 64 on layer \`${leaf.id}\` [sketch-refusal:layer-nesting-limit]`,
    )
    expect(sketchExportRefusalCode(error)).toBe('layer-nesting-limit')
    expect(sketchExportBlockedLayers(error, doc, 'en')).toEqual(['Deep Leaf Vector'])
    const en = sketchExportFailureText(error, 'en', id => doc.nodes[id]?.name)
    const zh = sketchExportFailureText(error, 'zh-CN', id => doc.nodes[id]?.name)
    expect(en).toContain('Deep Leaf Vector')
    expect(en).toContain('64')
    expect(en).not.toContain(leaf.id)
    expect(zh).toContain('Deep Leaf Vector')
    expect(zh).toContain('64')
    expect(zh).not.toContain(leaf.id)
    expect(sketchExportFailureNotice(error, 'en')).not.toContain(leaf.id)
  })
})

describe('#6732 Sketch rotated child standalone PNG/JPEG/SVG export honors ancestor clip', () => {
  test('clipped Sketch child matches native 107x70 (1x), 212x140 (2x) PNG/JPEG and 0 0 107 70 SVG with clipPath', () => {
    const { doc, pageId, parent, green } = issue6732Fixture({ clip: true, mode: 'sketch' })
    const target = { kind: 'selection' as const, nodeIds: [green.id] }

    for (const format of ['png', 'jpeg'] as const) {
      const box1x = rasterExportBounds(doc, pageId, target, format, undefined, 1)
      expect(box1x).toEqual({ x: 104, y: 0, width: 107, height: 70 })
      expect(exportPixelSize(box1x, 1)).toEqual({ width: 107, height: 70 })

      const box2x = rasterExportBounds(doc, pageId, target, format, undefined, 2)
      expect(box2x).toEqual({ x: 104.5, y: 0, width: 106, height: 70 })
      expect(exportPixelSize(box2x, 2)).toEqual({ width: 212, height: 140 })
    }

    const svg = svgSource(doc, pageId, target, 1)
    expect(svg.box).toEqual({ x: 104, y: 0, width: 107, height: 70 })
    expect(svg.source).toContain('width="107" height="70" viewBox="0 0 107 70"')
    expect(svg.source).toContain(`<clipPath id="clip-${parent.id}">`)
    expect(svg.source).toContain(`clip-path="url(#clip-${parent.id})"`)
    expect(svg.source).not.toContain('#ffffff')
    expect(svg.source).not.toContain('#ff0000')
    expect(svg.source).not.toContain('opacity="0.5"')

    expect(rasterExportBounds(doc, pageId, target, 'svg')).toEqual({ x: 104, y: 0, width: 107, height: 70 })
  })

  test('unclipped Sketch control (clip: false) exports 107x94 at 1x and 212x186 at 2x without ancestor clipPath', () => {
    const { doc, pageId, green } = issue6732Fixture({ clip: false, mode: 'sketch' })
    const target = { kind: 'selection' as const, nodeIds: [green.id] }

    const box1x = rasterExportBounds(doc, pageId, target, 'png', undefined, 1)
    expect(exportPixelSize(box1x, 1)).toEqual({ width: 107, height: 94 })
    const box2x = rasterExportBounds(doc, pageId, target, 'jpeg', undefined, 2)
    expect(exportPixelSize(box2x, 2)).toEqual({ width: 212, height: 186 })

    const svg = svgSource(doc, pageId, target, 1)
    expect(svg.source).toContain('width="107" height="94" viewBox="0 0 107 94"')
    expect(svg.source).not.toContain('<clipPath')
  })

  test('plain and Figma documents preserve unclipped selection isolation', () => {
    for (const mode of ['plain', 'figma'] as const) {
      const { doc, pageId, green } = issue6732Fixture({ clip: true, mode })
      const target = { kind: 'selection' as const, nodeIds: [green.id] }
      const box = rasterExportBounds(doc, pageId, target, 'png', undefined, 1)
      expect(box.width).toBeCloseTo(105.57714261, 5)
      expect(box.height).toBeCloseTo(92.96241464, 5)
      const svg = svgSource(doc, pageId, target, 1)
      expect(svg.source).not.toContain('<clipPath')
    }
  })

  test('polygon clipping trims corners clipped outside parent height on 45-degree rotation', () => {
    const { doc, pageId, green } = issue6732Fixture({ clip: true, mode: 'sketch', angle: 45 })
    const target = { kind: 'selection' as const, nodeIds: [green.id] }
    const box = rasterExportBounds(doc, pageId, target, 'png', undefined, 1)
    // Unclipped 89x70 at 45 deg has width ~112.43 and extends far outside [0, 70];
    // clipped height must stay 70 and clipped width stays strictly bounded by parent.
    expect(box.y).toBe(0)
    expect(box.height).toBe(70)
    expect(box.width).toBeLessThanOrEqual(113)
  })
})

describe('#6736 Sketch Ellipse 39 stroke-bleed strip check and SVG viewBox snapping', () => {
  // Exact stroke contours from 117.sketch Ellipse 39:
  // - top/left arc band spanning x in [1031, 1051], y in [880, 902]
  // - bottom butt cap at (1033.363906, 903.618961) tilted ~11.4 deg so outer
  //   corner reaches y = 904.018927 (sliver area in [904, 905] = 0.000914 px^2).
  const ellipseArcBody: Point[] = [
    { x: 1031, y: 880 },
    { x: 1051, y: 880 },
    { x: 1051, y: 884 },
    { x: 1035, y: 884 },
    { x: 1035, y: 902 },
    { x: 1031, y: 902 },
  ]
  const ellipseBottomCapPoly: Point[] = [
    { x: 1031.404, y: 904.01892749 },
    { x: 1035.324, y: 903.218995 },
    { x: 1034.9, y: 901.2 },
    { x: 1031.0, y: 902.0 },
  ]

  test('trims outer 1-px stroke-bleed strip when strip area < 1/255 px^2 (1x: 20x24, 2x: 40x48) and preserves >= 1/255 (3x: 60x73)', () => {
    const scalePolys = (s: number) =>
      [ellipseArcBody, ellipseBottomCapPoly].map(poly => poly.map(p => ({ x: p.x * s, y: p.y * s })))

    // 1x: unstroked frameBox y1=904, stroked pixelBox y1=905 -> bottom strip area ~0.00091 < 1/255 -> 20x24
    const trimmed1x = trimSubpixelStrokeBleedEdges(
      { x0: 1031, y0: 880, x1: 1051, y1: 905 },
      { x0: 1033, y0: 882, x1: 1051, y1: 904 },
      scalePolys(1),
    )
    expect([trimmed1x.x1 - trimmed1x.x0, trimmed1x.y1 - trimmed1x.y0]).toEqual([20, 24])

    // 2x: unstroked frameBox y1=1808, stroked pixelBox y1=1809 -> bottom strip area ~0.00366 < 1/255 -> 40x48
    const trimmed2x = trimSubpixelStrokeBleedEdges(
      { x0: 2062, y0: 1760, x1: 2102, y1: 1809 },
      { x0: 2066, y0: 1764, x1: 2102, y1: 1808 },
      scalePolys(2),
    )
    expect([trimmed2x.x1 - trimmed2x.x0, trimmed2x.y1 - trimmed2x.y0]).toEqual([40, 48])

    // 3x: bottom strip area ~0.00823 >= 1/255 -> stays 60x73 (visible anti-aliased row!)
    const kept3x = trimSubpixelStrokeBleedEdges(
      { x0: 3093, y0: 2640, x1: 3153, y1: 2713 },
      { x0: 3099, y0: 2646, x1: 3153, y1: 2711 },
      scalePolys(3),
    )
    expect([kept3x.x1 - kept3x.x0, kept3x.y1 - kept3x.y0]).toEqual([60, 73])

    // Visible horizontal stroke bar (area = 20 >> 1/255) is never trimmed.
    const solidBar: Point[] = [
      { x: 1031, y: 903 },
      { x: 1051, y: 903 },
      { x: 1051, y: 905 },
      { x: 1031, y: 905 },
    ]
    const keptBar = trimSubpixelStrokeBleedEdges(
      { x0: 1031, y0: 880, x1: 1051, y1: 905 },
      { x0: 1033, y0: 882, x1: 1051, y1: 904 },
      [ellipseArcBody, solidBar],
    )
    expect([keptBar.x1 - keptBar.x0, keptBar.y1 - keptBar.y0]).toEqual([20, 25])
  })

  test('Sketch stroked SVG viewBox snaps outward to integer points (0 0 20 25 for Ellipse 39)', () => {
    const doc = blank('Ellipse 39')
    const arc = node('vector', 1033, 882.0001220703125, 18, 21.61883926391602)
    arc.strokes = [stroke('#000000', 4)]
    doc.nodes = { [arc.id]: arc }
    doc.pages[0].children = [arc.id]
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: { sketchCurrentPageId: doc.pages[0].id },
    }
    const exactStroked = { x: 1031, y: 880.0001220703125, width: 20, height: 24.018805419 }
    const snapped = sketchSvgSelectionBounds(doc, { kind: 'selection', nodeIds: [arc.id] }, exactStroked, false)
    expect(snapped).toEqual({ x: 1031, y: 880, width: 20, height: 25 })
  })
})
