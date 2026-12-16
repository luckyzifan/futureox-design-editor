import assert from 'node:assert/strict'
import test from 'node:test'
import { publishedDocumentJson } from '../src/document-json.mjs'

const document = { schemaVersion: 2, name: 'topology', pages: [], nodes: {} }

test('workspace publication accepts a string, an object, or utf-8 bytes', () => {
  const json = JSON.stringify(document)
  assert.equal(publishedDocumentJson({ documentJson: json }), json)
  assert.equal(publishedDocumentJson({ document }), json)
  assert.equal(publishedDocumentJson({ documentJson: document }), json)
  assert.equal(publishedDocumentJson({ document: Buffer.from(json) }), json)
  assert.equal(publishedDocumentJson({ documentJson: Buffer.from('\ufeff' + json) }), json)
  assert.equal(publishedDocumentJson({}), undefined)
  assert.equal(publishedDocumentJson({ documentJson: '' }), undefined)
})

test('workspace publication decodes Buffer and Uint8Array views at their exact byte offset', () => {
  const json = JSON.stringify({ ...document, name: '中文拓扑' })
  const encoded = Buffer.from(json, 'utf8')
  const bufferBacking = Buffer.concat([Buffer.from('PREFIX'), encoded, Buffer.from('SUFFIX')])
  const bufferView = bufferBacking.subarray(6, 6 + encoded.length)
  assert.equal(publishedDocumentJson({ document: bufferView }), json)

  const bomBytes = Buffer.from('\ufeff' + json, 'utf8')
  const bomBacking = Buffer.concat([Buffer.from([1, 2, 3]), bomBytes, Buffer.from([4, 5])])
  assert.equal(publishedDocumentJson({ documentJson: bomBacking.subarray(3, 3 + bomBytes.length) }), json)

  const typedBacking = new Uint8Array(encoded.length + 6)
  typedBacking.set(encoded, 3)
  const typedView = typedBacking.subarray(3, 3 + encoded.length)
  assert.equal(Buffer.isBuffer(typedView), false)
  assert.equal(publishedDocumentJson({ document: typedView }), json)
  assert.equal(publishedDocumentJson({ documentJson: Buffer.from([0xef, 0xbb, 0xbf]) }), undefined)
})
