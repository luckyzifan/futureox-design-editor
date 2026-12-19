import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serializeDocumentJson, serializeEditorDocument } from '../src/document-compact-json.mjs'

test('host and renderer agree on editable Boolean paints, empty stops, and opaque extension data', () => {
  const stops = [{ offset: 0, color: '#123456' }, { offset: 1, color: '#f5b8dc' }]
  const paint = { kind: 'solid', color: '#123456', visible: true, opacity: 1, stops }
  const shape = { kind: 'vector', id: 'b', width: 100, height: 100, booleanOperation: 'union',
    fills: [paint, { ...paint, stops: [] }], strokes: [{ paint, width: 2 }], extension: { '': paint } }
  for (const fields of [{ schemaVersion: 42, pages: [] }, { fields: {} }]) {
    const doc = { ...fields, nodes: { b: shape, leaf: { ...shape, id: 'leaf', booleanOperation: undefined } } }
    // JSON inputs cannot contain undefined in either the raw or typed traversal.
    delete doc.nodes.leaf.booleanOperation
    const wire = serializeDocumentJson(doc)
    assert.equal(wire, serializeEditorDocument(doc))
    const { b, leaf } = JSON.parse(wire).nodes
    assert.deepEqual(b.fills[0].stops, stops)
    assert.deepEqual(b.fills[1].stops, [])
    assert.deepEqual(b.strokes[0].paint.stops, stops)
    assert.deepEqual(b.extension, shape.extension)
    assert.equal(Object.hasOwn(leaf.fills[0], 'stops'), false)
    assert.equal(Object.hasOwn(b.fills[0], 'visible'), false)
  }
})

test('plain-data checks cannot be disabled through the desktop worker entry point', () => {
  for (const raw of [new Date(0), Object.create({ inherited: true }), { toJSON() { return {} } }]) {
    assert.throws(() => serializeDocumentJson({ raw }, false), /Invalid plain document JSON/)
  }
})
