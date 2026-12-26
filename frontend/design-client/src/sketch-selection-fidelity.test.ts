import { expect, test } from 'vitest'
import { blank, effect, node, stroke } from './model'
import { emptySystem } from './design-system'
import { rasterExportBounds, targetBounds } from './export'
import { isolateSelectionWithAncestorClips } from './sketch-export-bounds'

function fixture() {
  const doc = blank()
  const page = doc.pages[0]
  doc.designSystem = { ...emptySystem(), sketchContainers: { sketchCurrentPageId: page.id } }
  const frame = node('frame', 0, 0, 100, 100)
  const t = Math.SQRT1_2
  frame.transform = [t, t, -t, t, 180, 90]
  frame.clip = true
  const leaf = node('rectangle', -30, 10, 160, 80)
  const peer = node('rectangle', 500.3, 100.7, 60, 40)
  frame.children = [leaf.id]
  page.children = [frame.id, peer.id]
  doc.nodes = { [frame.id]: frame, [leaf.id]: leaf, [peer.id]: peer }
  return { doc, page, frame, leaf, peer }
}

test('Sketch rotated clip keeps the ink of an unrelated shadowed peer', () => {
  const { doc, page, leaf, peer } = fixture()
  peer.effects = [{ ...effect('shadow'), x: 30, y: 0, radius: 0, spread: 0 }]
  const target = { kind: 'selection' as const, nodeIds: [leaf.id, peer.id] }
  const raw = targetBounds(doc, page.id, target)
  expect(raw.x + raw.width).toBeGreaterThan(589)
  for (const format of ['svg', 'png']) {
    const output = rasterExportBounds(doc, page.id, target, format)
    expect(output.x + output.width).toBe(Math.ceil(raw.x + raw.width))
  }
})

test.each(['ellipse', 'rectangle'] as const)('rotated clip rejects blank AABB corners of a %s', kind => {
  const { doc, page, leaf } = fixture()
  leaf.kind = kind
  if (kind === 'rectangle') leaf.strokes = [{ ...stroke('#000000', 2), align: 'center' }]
  const target = { kind: 'selection' as const, nodeIds: [leaf.id] }
  const output = rasterExportBounds(doc, page.id, target, 'svg')
  expect(output.width).toBeLessThanOrEqual(130)
  expect(output.width).toBeGreaterThan(110)
  expect(output.height).toBeLessThanOrEqual(131)
})

test('multi-selection rounds at output scale and explicit bounds stay exact', () => {
  const { doc, page, frame, peer } = fixture()
  frame.clip = false
  const another = node('rectangle', 570.4, 100.7, 60, 40)
  doc.nodes[another.id] = another
  page.children.push(another.id)
  const target = { kind: 'selection' as const, nodeIds: [peer.id, another.id] }
  expect(rasterExportBounds(doc, page.id, target, 'svg')).toEqual({ x: 500, y: 100, width: 131, height: 41 })
  expect(rasterExportBounds(doc, page.id, target, 'png', undefined, 2)).toEqual({ x: 500, y: 100.5, width: 130.5, height: 40.5 })
  const bounds = { x: 1.2, y: 3.4, width: 8.1, height: 4.3 }
  expect(rasterExportBounds(doc, page.id, { ...target, bounds })).toEqual(bounds)
})

test('SVG retains a sibling mask shell inside an unclipped parent', () => {
  const { doc, page, frame, leaf } = fixture()
  frame.clip = false
  const mask = node('rectangle', 0, 0, 20, 20)
  mask.mask = true
  mask.maskChain = 'start'
  frame.children.unshift(mask.id)
  doc.nodes[mask.id] = mask
  const isolated = isolateSelectionWithAncestorClips(doc, page.id, new Set([leaf.id]))
  expect(isolated.doc.nodes[frame.id].children).toEqual([mask.id, leaf.id])
  expect(isolated.hasClipShells).toBe(true)
})
