import test from 'node:test'
import assert from 'node:assert/strict'
import * as zlib from 'node:zlib'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

test('the optional layer preview is gated by native runtime, without hiding authorized document help', async () => {
  const snapshot = { ok: true, documentId: 'fixture', session: 2, revision: 7,
    result: { id: 'fixture', name: 'Bound draft', nodeCount: 0, pages: [{ id: 'p', name: 'P', children: [] }], nodes: {} } }
  const recorded = []
  const backend = new OperationBackend({
    capabilities: { version: 1, methods: ['node.get', 'preview.capture', 'document.get'].map(name =>
      ({ name, description: name, inputSchema: { type: 'object' }, mutates: false })) },
    target: { documentId: 'fixture', session: 2 },
    scope: 'read',
    execute: async ({ method }) => { recorded.push(method); return snapshot },
  })
  const compat = new SketchCompatibilityBackend({ connect: () => backend })
  const catalog = (await compat.listTools()).map(tool => tool.name)
  const crcAvailable = typeof zlib.crc32 === 'function'
  assert.deepEqual(catalog, ['get_guide', 'get_document_info', 'get_layer_tree_summary', 'get_libraries', ...(crcAvailable ? ['get_screenshot'] : [])])
  for (const topic of ['mcp', 'use']) assert.equal((await compat.callTool('get_guide', { topic })).ok, true)
  const doc = await compat.callTool('get_document_info', { targetDocumentID: 'fixture' })
  assert.equal(doc.ok, true)
  assert.equal(doc.result.documentID, 'fixture')
  assert.equal(doc.result.pages[0].layerCount, 0)
  if (!crcAvailable) {
    const reply = await compat.callTool('get_screenshot', { targetDocumentID: 'fixture', layerID: 'node' })
    assert.equal(reply.error.code, 'unsupported_runtime')
    assert.equal(reply.result, undefined)
  }
  assert.deepEqual(recorded, ['document.get'])
  console.log(JSON.stringify({ node: process.version, crcAvailable, catalog, boundDocument: doc.result.documentID }))
})
