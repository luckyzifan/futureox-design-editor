import test from 'node:test'
import assert from 'node:assert/strict'
import { ArtifactResources } from '../src/artifacts.mjs'
import { DesignMcpServer } from '../src/server.mjs'

const response = (size = 1, field = 'designSystem') => ({
  ok: true, method: 'document.get', documentId: 'doc', session: 2, revision: 3,
  result: { id: 'doc', name: '文档', schemaVersion: 6, nodeCount: 752,
    pages: [{ id: 'page', name: 'Page', children: [] }], fonts: {},
    [field]: { payload: '文'.repeat(size) } },
})
test('small document.get keeps the complete existing inline contract', () => {
  const source = response(16), cache = new ArtifactResources()
  assert.deepEqual(cache.project(source), { value: source, links: [] })
  assert.deepEqual(cache.list(), [])
})
for (const field of ['designSystem', 'nodes', 'fonts', 'pages']) {
  test('large document.get ' + field + ' keeps identity and an exact immutable snapshot', async () => {
    const source = response(140000, field)
    const descriptor = { name: 'design_document_get', description: 'Read metadata', inputSchema: { type: 'object' } }
    const server = new DesignMcpServer({ backend: { listTools: () => [descriptor], callTool: () => source } })
    const context = { signal: new AbortController().signal, requestId: 1 }
    try {
      const wire = await server.callTool({ name: descriptor.name }, context)
      assert.equal(wire.isError, false)
      assert.ok(Buffer.byteLength(JSON.stringify(wire)) < 256 * 1024)
      const value = wire.structuredContent
      assert.equal(value.documentId, 'doc'); assert.equal(value.session, 2); assert.equal(value.revision, 3)
      assert.equal(value.result.id, 'doc'); assert.equal(value.result.name, '文档'); assert.equal(value.result.nodeCount, 752)
      assert.equal(value.result.resourceOnly, true)
      assert.equal(value.result[field], undefined)
      const ref = value.result.resources[0]
      assert.equal(ref.field, '$metadata'); assert.equal(ref.encoding, 'json')
      const raw = server.artifacts.read(ref.uri).contents[0].text
      assert.deepEqual(JSON.parse(raw), source.result)
      assert.equal(ref.bytes, Buffer.byteLength(raw))
      source.result[field].payload = 'changed'
      assert.equal(server.artifacts.read(ref.uri).contents[0].text, raw)
      assert.equal(wire.content.filter(x => x.type === 'resource_link').length, 1)
      server.artifacts.clear()
      assert.equal(server.artifacts.read(ref.uri), undefined)
    } finally { await server.close() }
  })
}
test('large metadata remains subject to existing cache and frame limits', () => {
  const source = response(140000)
  for (const limits of [{ maxArtifactBytes: 200000 }, { maxBytes: 200000 }, { maxResponseBytes: 200000 }]) {
    const cache = new ArtifactResources(limits)
    assert.throws(() => cache.project(source), { code: 'artifact_unavailable' })
    assert.deepEqual(cache.list(), [])
  }
})
test('non-document reads do not acquire new unbounded resource behavior', () => {
  const source = { ...response(140000), method: 'node.find' }
  assert.deepEqual(new ArtifactResources().project(source), { value: source, links: [] })
})

test('a lower projection threshold never creates duplicate $metadata resources', () => {
  const cache = new ArtifactResources(), source = response(16)
  const projected = cache.project(source, { metadataBytes: 1 })
  assert.equal(projected.links.length, 1)
  assert.deepEqual(JSON.parse(cache.read(projected.links[0].uri).contents[0].text), source.result)
  assert.equal(projected.value.result.id, 'doc')
})
