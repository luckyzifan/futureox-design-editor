import { expect, test } from 'vitest'
import { scene } from './geometry'
import { blank, node, validateDocument } from './model'
import { kernelHitWorld, kernelSpatialDocument, kernelSpatialRasterDocument } from './kernel/picking'
import { svgSource } from './export'

function perspectiveText() {
  const doc = blank('perspective text 2703')
  doc.schemaVersion = 25
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Stage'
  frame.spatial = { perspective: { distance: 500, visible: true } }
  const text = node('text', 40, 30, 220, 80)
  text.name = 'Tilted copy'
  text.text = 'Perspective'
  text.fontSize = 32
  text.fills = [{ id: 'fill', kind: 'solid', color: '#112233', opacity: 1, visible: true, angle: 90, stops: [], fit: 'cover', blend: 'normal' }]
  text.spatial = {
    pose: { rotateX: 22, rotateY: 18, rotateZ: 0, depth: 60, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
  }
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  return { doc, frame, text }
}

test('#2703 perspective text projects to the font outline for SVG, PDF and hit testing', () => {
  const { doc, text } = perspectiveText()
  expect(validateDocument(doc)).toBe(doc)
  const shown = kernelSpatialDocument(doc)
  const projected = shown.nodes[text.id]
  expect(projected.kind).toBe('vector')
  expect(projected.vectorGeometry).toBeDefined()
  const entry = scene(shown, doc.pages[0].id).find(item => item.id === text.id)!
  const center = { x: entry.bounds.x + entry.bounds.width / 2, y: entry.bounds.y + entry.bounds.height / 2 }
  expect(kernelHitWorld(projected, center, entry.matrix, 1)).toBe(true)
  const { source } = svgSource(doc, doc.pages[0].id)
  expect(source).not.toContain('<text')
  expect(source).toContain('<path')
})

test('#2703 raster and selection export snapshots accept a perspective text layer', () => {
  const { doc, text } = perspectiveText()
  const raster = kernelSpatialRasterDocument(doc, [], false)
  expect(raster.document.nodes[text.id].kind).toBe('vector')
  expect(raster.geometry.nodes[text.id].vectorGeometry).toBeDefined()
  const selection = kernelSpatialRasterDocument(doc, [text.id], false)
  expect(selection.geometry.nodes[text.id].vectorGeometry).toBeDefined()
})
