import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { jsonCanvasEdit } from './large-document-delta'

test('unchanged image payloads stay in the source projection on movement', () => {
  const before = blank(), layer = node('rectangle', 2, 3, 40, 20)
  layer.fills = [{ ...paint('#ff0000', 'image'), image: 'data:image/png;base64,' + 'A'.repeat(128 * 1024) }]
  before.nodes[layer.id] = layer
  before.pages[0].children = [layer.id]
  const after = structuredClone(before)
  after.nodes[layer.id].transform[4] = 112.375
  const text = jsonCanvasEdit(before, after)
  expect(text.length).toBeLessThan(256)
  expect(JSON.parse(text)).toEqual(['futureox.large-properties.v1', {
    workingDocumentId: before.id, nodeId: layer.id, set: { transform: [1, 0, 0, 1, 112.375, 3] },
  }])
})

test('mixed topology, header and paint edits keep whole working-set admission', () => {
  const before = blank(), a = node('rectangle'), b = node('rectangle')
  before.pages[0].children = [a.id, b.id]
  before.nodes = { [a.id]: a, [b.id]: b }
  const changed = { ...a, width: a.width + 1 }
  for (const after of [
    { ...before, name: 'Updated' },
    { ...before, nodes: { ...before.nodes, [a.id]: { ...changed, fills: [paint('#abcdef')] } } },
    { ...before, nodes: { ...before.nodes, [a.id]: { ...changed, children: [b.id] } } },
    { ...before, nodes: { [a.id]: changed, [b.id]: { ...b, fills: [paint('#abcdef')] } } },
    { ...before, nodes: { [b.id]: b } },
  ]) expect(jsonCanvasEdit(before, after)).toBe(JSON.stringify(after))
})

test('one atomic multi-selection update carries only changed properties', () => {
  const before = blank(), a = node('rectangle'), b = node('rectangle')
  before.pages[0].children = [a.id, b.id]
  before.nodes = { [a.id]: a, [b.id]: b }
  const after = { ...before, nodes: { [a.id]: { ...a, width: 123 }, [b.id]: { ...b, visible: false } } }
  const [tag, batch] = JSON.parse(jsonCanvasEdit(before, after, 'restored'))
  expect(tag).toBe('futureox.large-properties.v2')
  expect(batch.workingDocumentId).toBe('restored')
  expect(batch.edits).toHaveLength(2)
  expect(batch.edits).toContainEqual({ nodeId: a.id, set: { width: 123 } })
  expect(batch.edits).toContainEqual({ nodeId: b.id, set: { visible: false } })
})
