import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument } from './immutable-document'
import { blank, node, validateDocument } from './model'

function drawing() {
  const doc = blank(), vector = node('vector', 0, 0, 30, 20)
  doc.schemaVersion = 28
  doc.fonts = { display: { family: 'Embedded', data: 'AQID' } }
  vector.network = { fillRule: 'nonzero', vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 2, y: 3 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }], curveModes: { v0: 'straight' } }
  doc.pages[0].children.push(vector.id)
  doc.nodes[vector.id] = vector
  return { doc, vector }
}

test('resizing an owned drawing reuses checked resources and still validates the node and schema', () => {
  const { doc, vector } = drawing()
  expect(freezeOwnedDocument(doc)).toBe(true)
  const regexpTest = RegExp.prototype.test, every = Array.prototype.every
  let fontPasses = 0, networkPasses = 0
  const fonts = vi.spyOn(RegExp.prototype, 'test').mockImplementation(function (this: RegExp, value: string) {
    if (value === 'AQID' && this.source.includes('A-Za-z0-9+/')) fontPasses++
    return regexpTest.call(this, value)
  })
  const edges = vi.spyOn(Array.prototype, 'every').mockImplementation(function (this: unknown[], predicate, receiver) {
    if (this === vector.network!.edges) networkPasses++
    return every.call(this, predicate, receiver)
  })
  try {
    validateDocument(doc)
    expect(fontPasses).toBe(1)
    expect(networkPasses).toBeGreaterThan(0)
    const coldNetworkPasses = networkPasses
    const resized = { ...doc, nodes: { ...doc.nodes, [vector.id]: { ...vector, width: 42 } } }
    validateDocument(resized)
    expect(fontPasses).toBe(1)
    expect(networkPasses).toBe(coldNetworkPasses)
    expect(() => validateDocument({ ...resized, schemaVersion: 21 })).toThrow()
    expect(() => validateDocument({ ...resized, nodes: { [vector.id]: { ...vector, width: NaN } } })).toThrow()
    expect(() => validateDocument({ ...resized, fonts: { display: { ...doc.fonts!.display, data: 'abc!' } } })).toThrow()
    const broken = { ...vector.network!, edges: [{ id: 'bad', from: 'v0', to: 'missing' }] }
    expect(() => validateDocument({ ...resized, nodes: { [vector.id]: { ...vector, network: broken } } })).toThrow()
  } finally { edges.mockRestore(); fonts.mockRestore() }
})

test('shallow-frozen catalogues and networks cannot certify later in-place edits', () => {
  const { doc, vector } = drawing()
  Object.freeze(doc.fonts)
  Object.freeze(vector.network)
  validateDocument(doc)
  doc.fonts!.display.data = '%%%!'
  expect(() => validateDocument(doc)).toThrow()
  doc.fonts!.display.data = 'AQID'
  vector.network!.edges[0].from = 'missing'
  expect(() => validateDocument(doc)).toThrow()
})
