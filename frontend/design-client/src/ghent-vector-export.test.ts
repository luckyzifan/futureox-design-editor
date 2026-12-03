import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { setSketchExportTrim, setSketchFrameFillIncludedInExport } from './export-metadata'
import { exportImage, svgSource } from './export'

function fixture() {
  const doc = blank('Vector trim')
  const page = doc.pages[0]
  const frame = node('frame', 12, 16, 64, 64), ink = node('rectangle', 7, 11, 48, 36)
  frame.fills = []
  frame.strokes = ink.strokes = []
  frame.clip = true
  frame.children = [ink.id]
  ink.fills = [paint('#ff0000')]
  doc.nodes[ink.id] = ink
  doc.nodes[frame.id] = frame
  page.children = [frame.id]
  const target = { kind: 'selection' as const, nodeIds: [frame.id] }
  setSketchExportTrim(doc, frame, true)
  return { doc, page, frame, ink, target }
}

test('Sketch SVG trim uses painted geometry, integer document edges and the logical 1x viewport', async () => {
  const { doc, frame, page, target, ink } = fixture()
  expect(svgSource(doc, page.id, target, 2).box).toEqual({ x: 19, y: 27, width: 48, height: 36 })
  for (const scale of [1, 2, 50/64]) {
    const { blob } = await exportImage(doc, page.id, 'svg', scale, undefined, undefined, target)
    const svg = await blob.text()
    expect(svg).toMatch(/width="48" height="36" viewBox="0 0 48 36"/)
    expect(svg).toContain('translate(-19 -27)')
    expect(svg).toContain('<path')
    expect(svg).not.toContain('<image')
  }
  frame.transform[4] += 0.7
  ink.transform[4] = 7.9
  ink.width = 48.09
  expect(svgSource(doc, page.id, target).box).toEqual({ x: 20, y: 27, width: 49, height: 36 })
})

test('disabled, invisible, clipped and omitted frame fills match Sketch vector extents', () => {
  const { doc, page, target, frame, ink } = fixture()
  const svg = () => svgSource(structuredClone(doc), page.id, target)
  ink.opacity = 0
  expect(svg().box.width).toBe(48)
  ink.opacity = 1
  ink.fills[0].visible = false
  expect(svg().box.width).toBe(0)
  ink.fills[0].visible = true
  ink.visible = false
  expect(svg().box.height).toBe(0)
  ink.visible = true
  ink.transform[4] = 52
  expect(svg().box.width).toBe(12)
  frame.clip = false
  expect(svg().box.width).toBe(48)
  frame.clip = true
  frame.fills = [paint('#ababab')]
  setSketchFrameFillIncludedInExport(doc, frame, false)
  expect(svg().box.width).toBe(64)
  expect(svg().source).not.toContain('#ababab')
  setSketchExportTrim(doc, frame, false)
  expect(svg().box).toEqual({ x: 12, y: 16, width: 64, height: 64 })
})
