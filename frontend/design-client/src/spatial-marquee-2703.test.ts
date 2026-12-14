import { expect, test } from 'vitest'
import { scene } from './geometry'
import { blank, node, validateDocument } from './model'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { kernelSpatialDocument, kernelHitWorld } from './kernel/picking'

function perspectiveShape() {
  const doc = blank('2.5D marquee 2703')
  doc.schemaVersion = 25
  const frame = node('frame', 0, 0, 400, 400)
  frame.name = 'Stage'
  frame.spatial = { perspective: { distance: 400, visible: true } }
  const shape = node('rectangle', 20, 20, 60, 60)
  shape.name = 'Tilted'
  shape.spatial = {
    pose: { rotateX: 25, rotateY: 25, rotateZ: 0, depth: 200, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
  }
  frame.children = [shape.id]
  doc.nodes = { [frame.id]: frame, [shape.id]: shape }
  doc.pages[0].children = [frame.id]
  return { doc, frame, shape }
}

test('marquee tests the projected 2.5D quad, not the authored 2D ghost box', () => {
  const { doc, shape } = perspectiveShape()
  expect(validateDocument(doc)).toBe(doc)
  const shown = kernelSpatialDocument(doc)
  const entries = scene(shown, doc.pages[0].id)
  const entry = entries.find(item => item.id === shape.id)!
  expect(entry).toBeDefined()
  const authored = { x: 20, y: 20, width: 60, height: 60 }
  // The projected quad no longer occupies the authored rectangle.
  expect(entry.bounds.x).not.toBeCloseTo(authored.x, 1)
  const visibleArea = { x: entry.bounds.x + entry.bounds.width / 2 - 2, y: entry.bounds.y + entry.bounds.height / 2 - 2, width: 4, height: 4 }
  const options = { deep: true, contained: false, additive: false, toggle: false }
  expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, visibleArea, options)).toEqual([shape.id])
  // The context-menu hit test uses the same projected node and matrix.
  const center = { x: entry.bounds.x + entry.bounds.width / 2, y: entry.bounds.y + entry.bounds.height / 2 }
  expect(kernelHitWorld(shown.nodes[shape.id], center, entry.matrix, 1)).toBe(true)
  expect(kernelHitWorld(shown.nodes[shape.id], { x: 50, y: 50 }, entry.matrix, 1)).toBe(false)
  const ghost = { x: authored.x + authored.width / 2 - 2, y: authored.y + authored.height / 2 - 2, width: 4, height: 4 }
  expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, ghost, options)).not.toContain(shape.id)
})
