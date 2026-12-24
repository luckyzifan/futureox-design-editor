import { test } from 'node:test'
import { assertDocumentSerialization } from '../src/document-capacity.mjs'
import assert from 'node:assert/strict'
import {
  serializeDocumentJson,
  serializeEditorDocument,
  serializeLayoutDocument,
} from '../src/document-compact-json.mjs'

test('projection keeps authored key order, undefined omission and raw containers exact', () => {
  const node = {
    id: 'n', kind: 'rectangle', width: 10, height: 10,
    opacity: 1, visible: true, blend: 'normal', locked: false, clip: false, mask: false,
    transform: [1, 0, 0, 1, 0, 0], radii: [0, 0, 0, 0], fills: [], strokes: [], effects: [],
    children: [], text: '', fontSize: 28, smoothing: 0, innerRadius: 0.45,
    optional: undefined, nil: null,
    extension: { array: [1, undefined, () => 2, null, { keep: true }], deep: { nested: ['x', -0] } },
  }
  const doc = { schemaVersion: 42, pages: [], nodes: { n: node } }
  const expected = JSON.stringify({
    schemaVersion: 42,
    pages: [],
    nodes: {
      n: {
        id: 'n', kind: 'rectangle', width: 10, height: 10, nil: null,
        extension: { array: [1, null, null, null, { keep: true }], deep: { nested: ['x', 0] } },
      },
    },
  })
  assert.equal(serializeDocumentJson(doc), expected)
  assert.equal(serializeEditorDocument(doc), expected)
})

test('projection preserves own __proto__ keys and null-prototype raw maps', () => {
  const raw = Object.create(null)
  raw.safe = 1
  const withProto = {}
  Object.defineProperty(withProto, '__proto__', { value: { nested: 2 }, enumerable: true, configurable: true, writable: true })
  withProto.z = 3
  const doc = {
    schemaVersion: 42, pages: [], nodes: {
      n: { id: 'n', kind: 'rectangle', width: 1, height: 1, raw, withProto },
    },
  }
  const text = serializeDocumentJson(doc)
  assert.equal(text, '{"schemaVersion":42,"pages":[],"nodes":{"n":{"id":"n","kind":"rectangle","width":1,"height":1,"raw":{"safe":1},"withProto":{"__proto__":{"nested":2},"z":3}}}}')
  const parsed = JSON.parse(text)
  assert.equal(Object.getPrototypeOf(parsed.nodes.n.withProto), Object.prototype)
  assert.equal(Object.hasOwn(parsed.nodes.n.withProto, '__proto__'), true)
  assert.deepEqual(parsed.nodes.n.withProto.__proto__, { nested: 2 })
})

test('document validation rejects nested toJSON, prototypes and cycles but accepts editor toJSON/raw parity', () => {
  for (const extension of [
    { nested: new Date(0) },
    { nested: Object.create({ inherited: true }) },
    { nested: { toJSON() { return {} } } },
    { nested: [{ toJSON() { return {} } }] },
  ]) {
    assert.throws(
      () => serializeDocumentJson({ schemaVersion: 42, pages: [], nodes: {}, extension }),
      /Invalid plain document JSON/,
    )
  }
  assert.throws(
    () => serializeDocumentJson({ schemaVersion: 42, pages: [], nodes: {}, extension: { toJSON() { return {} } } }),
    /Invalid plain document JSON/,
  )
  const editorDoc = {
    schemaVersion: 42, pages: [], nodes: {},
    extension: { toJSON(key) { return { key, value: 1 } } },
  }
  assert.equal(
    serializeEditorDocument(editorDoc),
    '{"schemaVersion":42,"pages":[],"nodes":{},"extension":{"key":"extension","value":1}}',
  )
  assert.equal(
    serializeEditorDocument({ toJSON() { return { schemaVersion: 42, pages: [], nodes: {} } } }),
    '{"schemaVersion":42,"pages":[],"nodes":{}}',
  )
  const cyclic = { schemaVersion: 42, pages: [], nodes: {} }
  cyclic.extension = cyclic
  assert.throws(() => serializeEditorDocument(cyclic), TypeError)
})

test('layout stop preservation and fig format omission follow the original replacer rules', () => {
  const paint = {
    kind: 'solid', color: '#123456', opacity: 1, visible: true,
    stops: [{ offset: 0, color: '#123456' }, { offset: 1, color: '#f5b8dc' }],
  }
  const layout = { nodes: { n: { id: 'n', kind: 'rectangle', width: 1, height: 1, fills: [paint] } } }
  const compactLayout = serializeLayoutDocument(layout)
  assert.match(compactLayout, /"stops":\[\{"offset":0,"color":"#123456"\},\{"offset":1,"color":"#f5b8dc"\}\]/)
  const regular = serializeDocumentJson({ schemaVersion: 42, pages: [], nodes: layout.nodes })
  assert.doesNotMatch(regular, /"stops"/)
  const metadata = { format: 'fig', runs: {}, width: 10 }
  const plainDoc = {
    schemaVersion: 42, pages: [], nodes: {},
    designSystem: { sketchContainers: { nodeMetadata: { n: metadata } } },
  }
  assert.match(serializeDocumentJson(plainDoc), /"format":"fig"/)
  const figDoc = {
    schemaVersion: 42, pages: [], nodes: {},
    designSystem: { sketchContainers: { figDocument: { source: 'figma' }, nodeMetadata: { n: metadata, sketchOnly: { bindings: { sketchSourceFonts: 'x' } } } } },
  }
  const figJson = serializeDocumentJson(figDoc)
  assert.match(figJson, /"format":"fig"/)
  assert.match(figJson, /"sketchOnly":\{"bindings":\{"sketchSourceFonts":"x"\}\}/)
})

test('worker admission rejects oversized compact output before allocating JSON, then accepts the next job', () => {
  const measure = value => assertDocumentSerialization(value, 64)
  const large = { nodes: { n: { name: '界'.repeat(30) } } }
  const original = JSON.stringify
  let calls = 0
  try {
    JSON.stringify = (...args) => { calls++; return original(...args) }
    assert.throws(() => serializeDocumentJson(large, measure), /working-memory/)
    assert.equal(calls, 0)
    const small = { ok: true }
    assert.equal(serializeDocumentJson(small, measure), '{"ok":true}')
    assert.equal(calls, 1)
  } finally { JSON.stringify = original }
})


test('cleared grid justifySelf is omitted only in actual sizing, explicit values and raw data survive', () => {
  for (const value of [null, 'start', 'center', 'end', 'stretch']) {
    const node = { id: 'n', kind: 'rectangle', width: 10, height: 10, sizing: { width: 'fixed', height: 'fixed', justifySelf: value }, extension: { justifySelf: null } }
    const doc = { schemaVersion: 38, pages: [], nodes: { n: node } }
    for (const serialize of [serializeEditorDocument, serializeDocumentJson]) {
      const projected = JSON.parse(serialize(doc)).nodes.n
      if (value === null) assert.equal(Object.hasOwn(projected.sizing ?? {}, 'justifySelf'), false)
      else assert.equal(projected.sizing.justifySelf, value)
      assert.equal(projected.extension.justifySelf, null)
    }
  }
})
