import { expect, test } from 'vitest'
import { targetBounds, svgSource } from './export'
import { collectExportablePdfFrames } from './export-frames-pdf'
import { blank, node, paint } from './model'

const DEG = Math.PI / 180

function rotatedFrameDocument() {
  const doc = blank('rotated')
  doc.schemaVersion = 10
  const frame = node('frame', 300, 100, 120, 80)
  frame.name = 'RotFrame30'
  frame.fills = [paint('#ffffff')]
  const angle = 30 * DEG, cos = Math.cos(angle), sin = Math.sin(angle)
  frame.transform = [cos, sin, -sin, cos, 300, 100]
  const chip = node('rectangle', 40, 20, 40, 40)
  chip.fills = [paint('#2b6de8')]
  chip.transform = [1, 0, 0, 1, 40, 20]
  frame.children = [chip.id]
  const rect = node('rectangle', 60, 30, 100, 50)
  rect.fills = [paint('#e11d48')]
  rect.transform = [cos, sin, -sin, cos, 60, 30]
  doc.nodes = { [frame.id]: frame, [chip.id]: chip, [rect.id]: rect }
  doc.pages[0].children = [frame.id, rect.id]
  return { doc, frame, rect, pageId: doc.pages[0].id }
}

test('a rotated frame exports its own orthogonal 120×80 viewport without transparent corners', () => {
  const { doc, frame, pageId } = rotatedFrameDocument()
  const before = JSON.stringify(doc)
  const target = { kind: 'selection' as const, nodeIds: [frame.id] }
  const bounds = targetBounds(doc, pageId, target)
  expect(bounds).toEqual({ x: 0, y: 0, width: 120, height: 80 })
  // The authored document is never mutated by the projection.
  expect(JSON.stringify(doc)).toBe(before)
  const svg = svgSource(doc, pageId, target, 1, undefined, 'outlines', 'references', false, 0, undefined, true)
  expect(svg.box).toEqual({ x: 0, y: 0, width: 120, height: 80 })
  expect(svg.source).toContain('viewBox="0 0 120 80"')
  expect(svg.source).toContain('width="120"')
  expect(svg.source).toContain('height="80"')
  expect(svg.source).not.toContain('viewBox="300 100')
})

test('plain rotated layers keep their world bounding box', () => {
  const { doc, rect, pageId } = rotatedFrameDocument()
  const bounds = targetBounds(doc, pageId, { kind: 'selection', nodeIds: [rect.id] })
  // 100×50 at 30° → the established world AABB, unchanged.
  expect(bounds.width).toBeCloseTo(111.6025403784439, 9)
  expect(bounds.height).toBeCloseTo(93.30127018922192, 9)
})

test('the PDF frame list pages rotated frames at the local viewport and marks them raster', () => {
  const { doc, frame } = rotatedFrameDocument()
  const frames = collectExportablePdfFrames(doc)
  const rotated = frames.find(entry => entry.id === frame.id)!
  expect(rotated).toMatchObject({ name: 'RotFrame30', width: 120, height: 80, rotated: true })
})
