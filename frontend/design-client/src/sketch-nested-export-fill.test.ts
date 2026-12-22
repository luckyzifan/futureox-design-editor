import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { svgSource } from './export'
import { setSketchFrameFillIncludedInExport } from './export-metadata'

test('a nested frame remains painted when exporting its parent or page but omits its own fill when exported directly', () => {
  const doc = blank('Nested fill')
  const outer = node('frame', 0, 0, 120, 120)
  const inner = node('frame', 10, 10, 60, 60)
  const content = node('rectangle', 10, 10, 20, 20)
  outer.fills = [paint('#332211')]
  inner.fills = [paint('#ee2255')]
  content.fills = [paint('#00aa22')]
  outer.children = [inner.id]
  inner.children = [content.id]
  const page = doc.pages[0]
  page.children = [outer.id]
  for (const layer of [outer, inner, content]) doc.nodes[layer.id] = layer
  setSketchFrameFillIncludedInExport(doc, inner, false)
  const before = structuredClone(doc)
  const direct = (id: string) => svgSource(doc, page.id, { kind: 'selection', nodeIds: [id] }).source.toLowerCase()
  expect(direct(outer.id)).toContain('#ee2255')
  expect(direct(inner.id)).not.toContain('#ee2255')
  expect(direct(inner.id)).toContain('#00aa22')
  expect(svgSource(doc, page.id, { kind: 'page' }).source.toLowerCase()).toContain('#ee2255')
  expect(direct(outer.id)).toContain('#ee2255')
  expect(doc).toEqual(before)
})
