import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOptions } from '../src/cli.mjs'
import { OperationBackend } from '../src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../src/sketch-compat.mjs'

const doc = { id: 'granted', name: 'Local sample', nodeCount: 1,
  pages: [{ id: 'page', name: 'Page', children: ['frame'] }],
  nodes: { frame: { id: 'frame', name: 'Card', kind: 'frame', transform: [1,0,0,1,20,30], width: 48, height: 20, children: [] } } }
const success = { ok: true, documentId: doc.id, session: 5, revision: 9, result: doc }
const method = { name: 'document.get', inputSchema: { type: 'object' }, description: 'Document', mutates: false }
const mutation = { name: 'document.rename', inputSchema: { type: 'object' }, description: 'Rename', mutates: true }
function native(reply = success, methods = [method, mutation], target = { documentId: doc.id, session: 5 }, scope = 'read') {
  const requests = []
  const backend = new OperationBackend({ capabilities: { version: 1, methods }, execute: request => {
    requests.push(request)
    return reply
  }, target, scope })
  return { backend, requests }
}

test('CLI native options stay unchanged; Sketch catalog is explicit for the Design CLI only', () => {
  const env = { FUTUREOX_DESIGN_SOCKET: '/tmp/fixture.sock', FUTUREOX_DESIGN_SESSION: 'test', FUTUREOX_DESIGN_BRIDGE_TOKEN: 'not-a-user-token' }
  const expected = { endpoint: '/tmp/fixture.sock', sessionId: 'test', token: 'not-a-user-token' }
  assert.deepEqual(parseOptions([], env, { allowSketchCatalog: true }), expected)
  assert.deepEqual(parseOptions(['--catalog', 'sketch'], env, { allowSketchCatalog: true }), { ...expected, catalog: 'sketch' })
  assert.throws(() => parseOptions(['--catalog', 'sketch'], env))
  assert.throws(() => parseOptions(['--catalog', 'sketch'], {}, { allowSketchCatalog: true }), /Enable the desktop/)
  assert.throws(() => parseOptions(['--catalog', 'native'], env, { allowSketchCatalog: true }))
  assert.throws(() => parseOptions(['--catalog', 'sketch', '--catalog', 'sketch'], env, { allowSketchCatalog: true }))
})

test('authorized opt-in catalog exposes local sketch reads and never broadens read/write grants', async () => {
  for (const scope of ['read', 'write']) {
    const { backend, requests } = native(success, [method, mutation], { documentId: doc.id, session: 5 }, scope)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    assert.deepEqual((await facade.listTools()).map(tool => tool.name),
      ['get_guide', 'get_document_info', 'get_layer_tree_summary', 'get_libraries', ...(scope === 'write' ? ['run_code'] : [])])
    for (const topic of ['mcp', 'use', 'styling']) {
      const result = await facade.callTool('get_guide', { topic })
      assert.equal(result.ok, true)
      assert.equal(result.result.topic, topic)
      assert.match(result.result.modelText, /Futureox|frame|style/)
    }
    assert.equal((await facade.callTool('get_guide', { topic: 'assets' })).error.code, 'unsupported_topic')
    assert.equal((await facade.callTool('get_guide', { topic: 'constructor' })).error.code, 'unsupported_topic')
    assert.equal((await facade.callTool('get_guide', {})).error.code, 'invalid_params')
    if (scope === 'read') {
      assert.equal((await facade.callTool('run_code', {})).error.code, 'unsupported_method')
    } else {
      assert.equal((await facade.callTool('run_code', {})).error.code, 'invalid_params')
      assert.equal((await facade.callTool('run_code', { code: 'x', extra: true })).error.code, 'invalid_params')
    }
    assert.equal((await facade.callTool('get_document_info', { targetDocumentID: 'other' })).error.code, 'document_mismatch')
    assert.equal((await facade.callTool('get_document_info', { session: 5 })).error.code, 'invalid_params')
    assert.deepEqual(requests, [])
    const result = await facade.callTool('get_document_info', { targetDocumentID: doc.id })
    assert.deepEqual(requests, [{ method: 'document.get', params: { includeNodes: true }, documentId: doc.id, session: 5 }])
    assert.equal(result.revision, 9)
    assert.equal(result.session, 5)
    assert.equal(result.result.pages[0].frames[0].id, 'frame')
    assert.deepEqual(result.result.pages[0].sections, [])
    assert.equal(result.result.pages[0].layerCount, 1)
    assert.equal(result.result.nodes, undefined)
  }
})

test('get_document_info reports Sections, Variant Sets and Frames inside Sections with page-space geometry', async () => {
  const section = { id: 'section', name: 'HeroSection', kind: 'section', transform: [1, 0, 0, 1, 100, 200], width: 500, height: 400, children: ['child-frame', 'variant'] }
  const child = { id: 'child-frame', name: 'FrameInsideSection', kind: 'frame', transform: [1, 0, 0, 1, 20, 30], width: 120, height: 80, children: [] }
  const variant = { id: 'variant', name: 'ButtonVariants', kind: 'section', componentSet: true, transform: [1, 0, 0, 1, 40, 50], width: 200, height: 100, children: ['variant-frame'] }
  const variantFrame = { id: 'variant-frame', name: 'ButtonInner', kind: 'frame', transform: [1, 0, 0, 1, 5, 6], width: 60, height: 40, children: [] }
  const top = { id: 'top', name: 'TopFrame', kind: 'frame', transform: [1, 0, 0, 1, 10, 20], width: 48, height: 20, children: [] }
  const full = { id: doc.id, name: 'Sections', nodeCount: 5, pages: [{ id: 'page', name: 'Page', children: ['section', 'top'] }],
    nodes: { section, 'child-frame': child, variant, 'variant-frame': variantFrame, top } }
  const facade = new SketchCompatibilityBackend({ connect: async () => native({ ...success, result: full }).backend })
  const result = await facade.callTool('get_document_info', {})
  assert.equal(result.ok, true)
  const page = result.result.pages[0]
  assert.deepEqual(page.sections, [
    { id: 'section', name: 'HeroSection', type: 'Section', x: 100, y: 200, width: 500, height: 400 },
    { id: 'variant', name: 'ButtonVariants', type: 'VariantSet', x: 140, y: 250, width: 200, height: 100, parentSectionID: 'section' },
  ])
  const frames = Object.fromEntries(page.frames.map(frame => [frame.id, frame]))
  assert.deepEqual(frames['top'], { id: 'top', name: 'TopFrame', type: 'Frame', x: 10, y: 20, width: 48, height: 20 })
  assert.deepEqual(frames['child-frame'], { id: 'child-frame', name: 'FrameInsideSection', type: 'Frame', x: 120, y: 230, width: 120, height: 80, sectionID: 'section' })
  assert.deepEqual(frames['variant-frame'], { id: 'variant-frame', name: 'ButtonInner', type: 'Frame', x: 145, y: 256, width: 60, height: 40, sectionID: 'variant' })
  assert.equal(page.layerCount, 5)
})

test('layer tree summary reports bounded hierarchy, scope and depth without leaking hidden nodes', async () => {
  const child = { id: 'child', name: 'Title', kind: 'text', transform: [1, 0, 0, 1, 6, 8], width: 9, height: 10, text: 'Hello\nworld\u0000!', children: [] }
  const nested = { id: 'nested', name: 'Nested', kind: 'rectangle', transform: [1, 0, 0, 1, 2, 3], width: 4, height: 5, children: [] }
  const frame = { ...doc.nodes.frame, name: 'Card "A"', layout: { mode: 'horizontal', gap: 12, padding: [1, 2, 3, 4] }, children: ['child', 'nested'] }
  const graphic = { id: 'graphic', name: 'Graphic', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 20, height: 20, children: [] }
  const full = { id: 'granted', name: 'Tree sample', nodeCount: 4, pages: [{ id: 'page', name: 'Page', children: ['frame', 'graphic'] }],
    nodes: { frame, child, nested, graphic } }
  const reply = { ...success, result: full }
  const { backend, requests } = native(reply)
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const all = await facade.callTool('get_layer_tree_summary', { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 })
  assert.equal(all.ok, true)
  assert.equal(all.result.format, 'futureox.sketch-local.layer-tree.v1')
  assert.match(all.result.text, /Page "Page" id=page/)
  assert.match(all.result.text, /\[frame\] "Card \\"A\\"" id=frame @\(20,30\) 48×20/)
  assert.match(all.result.text, /\[text\] "Title" id=child @\(6,8\) 9×10 text="Hello world !"/)
  assert.match(all.result.text, /stack=horizontal gap=12 padding=1,2,3,4/)
  assert.deepEqual(requests, [{ method: 'document.get', params: { includeNodes: true }, documentId: doc.id, session: 5, expectedRevision: 9 }])
  const scoped = await facade.callTool('get_layer_tree_summary', { layerID: 'frame', maxDepth: 0 })
  assert.equal(scoped.ok, true)
  assert.equal(scoped.result.rootID, 'frame')
  assert.equal(scoped.result.truncated, true)
  assert.match(scoped.result.text, /2 children omitted at maxDepth/)
  assert.doesNotMatch(scoped.result.text, /id=child/)
  assert.equal((await facade.callTool('get_layer_tree_summary', { layerID: 'missing' })).error.code, 'not_found')
  assert.equal((await facade.callTool('get_layer_tree_summary', { layerID: 'frame', rootID: 'frame' })).error.code, 'invalid_params')
  assert.equal((await facade.callTool('get_layer_tree_summary', { maxDepth: 65 })).error.code, 'invalid_params')
  for (const bad of [{ ...reply, session: 4 }, { ...reply, result: { ...full, nodeCount: 3 } },
    { ...reply, result: { ...full, nodes: { ...full.nodes, nested: { ...nested, id: 'wrong' } } } }]) {
    const facadeBad = new SketchCompatibilityBackend({ connect: async () => native(bad).backend })
    assert.equal((await facadeBad.callTool('get_layer_tree_summary', {})).error.code, 'invalid_document_snapshot')
  }
  const limited = new SketchCompatibilityBackend({ connect: async () => native({ ...reply, result: { ...full, nodeCount: 10001 } }).backend })
  assert.equal((await limited.callTool('get_layer_tree_summary', {})).error.code, 'document_limit')
})

test('embedded local libraries are exposed with bounded pagination and fail closed on bad metadata', async () => {
  const fixture = { ...success, result: { id: doc.id, name: doc.name,
    designSystem: { libraries: {
      b: { name: 'Beta', version: 2, digest: 'd', componentIds: ['x', 'y'], nodeMap: {} },
      a: { name: 'Alpha', digest: 'd', componentIds: ['z'], nodeMap: {} },
    } } } }
  const facade = new SketchCompatibilityBackend({ connect: async () => native(fixture).backend })
  const result = await facade.callTool('get_libraries', { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9, limit: 1 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.result.libraries, [{ id: 'a', name: 'Alpha', componentCount: 1 }])
  assert.equal(result.result.total, 2); assert.equal(result.result.nextOffset, 1)
  const page = await facade.callTool('get_libraries', { offset: 1, limit: 1 })
  assert.deepEqual(page.result.libraries, [{ id: 'b', name: 'Beta', version: 2, componentCount: 2 }])
  assert.equal(page.result.nextOffset, null)
  assert.equal((await facade.callTool('get_libraries', { limit: 257 })).error.code, 'invalid_params')
  for (const bad of [{ ...fixture, result: { ...fixture.result, designSystem: [] } },
    { ...fixture, result: { ...fixture.result, designSystem: { libraries: { a: { name: 'A', componentIds: 'not-list' } } } } }]) {
    const facadeBad = new SketchCompatibilityBackend({ connect: async () => native(bad).backend })
    assert.equal((await facadeBad.callTool('get_libraries', {})).error.code, 'invalid_document_snapshot')
  }
})

test('write grants expose bounded local scale, component and stack bridges without exposing them to read scopes', async () => {
  const methodDescriptor = (name, mutates = true) => ({ name, description: name, inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, factor: { type: 'number' } } }, mutates })
  const methods = [method, methodDescriptor('selection.scale'), methodDescriptor('component.create'), methodDescriptor('layout.add')]
  for (const scope of ['read', 'write']) {
    const requests = []
    const backend = new OperationBackend({ capabilities: { version: 1, methods }, scope, target: { documentId: doc.id, session: 5 }, execute: async request => {
      requests.push(request)
      return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 10, result: { ids: ['frame'] } }
    } })
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const names = (await facade.listTools()).map(tool => tool.name)
    if (scope === 'read') {
      assert.equal(names.includes('design_selection_scale'), false)
      assert.equal(names.includes('design_component_create'), false)
      assert.equal(names.includes('design_layout_add'), false)
      assert.equal((await facade.callTool('design_selection_scale', { params: { ids: ['frame'], factor: 2 }, documentId: doc.id, session: 5, expectedRevision: 9 })).error.code, 'unsupported_method')
      assert.deepEqual(requests, [])
    } else {
      assert.equal(names.includes('design_selection_scale'), true)
      assert.equal(names.includes('design_component_create'), true)
      assert.equal(names.includes('design_layout_add'), true)
      assert.equal((await facade.callTool('design_selection_scale', { params: { ids: ['frame'], factor: 2 } })).error.code, 'invalid_params')
      assert.deepEqual(requests, [])
      const reply = await facade.callTool('design_selection_scale', { params: { ids: ['frame'], factor: 2 }, documentId: doc.id, session: 5, expectedRevision: 9 })
      assert.equal(reply.ok, true)
      assert.equal(reply.method, 'design_selection_scale')
      assert.equal(reply.revision, 10)
      assert.deepEqual(requests, [{ method: 'selection.scale', params: { ids: ['frame'], factor: 2 }, documentId: doc.id, session: 5, expectedRevision: 9 }])
    }
  }
})

test('local comments read, reply, create, edit and delete only through present review capabilities and fresh fences', async () => {
  const descriptors = [
    ['review.list', false], ['review.reply', true], ['review.create', true], ['review.edit', true], ['review.deleteMessage', true], ['review.delete', true],
  ].map(([name, mutates]) => ({ name, description: name, mutates,
    inputSchema: { type: 'object', properties: { id: {}, text: {}, pageId: {}, nodeId: {}, kind: {}, x: {}, y: {}, messageId: {}, offset: {}, limit: {} }, additionalProperties: true } }))
  const review = { id: 'thread-1', pageId: 'page', kind: 'comment', resolved: false, position: { x: 4, y: 5 },
    messages: [{ id: 'm1', author: 'Automation', text: 'First', createdAt: 1 }, { id: 'm2', author: 'Automation', text: 'Second', createdAt: 2 }] }
  for (const scope of ['read', 'write']) {
    const requests = []
    const backend = new OperationBackend({ capabilities: { version: 1, methods: [method, ...descriptors] }, scope, target: { documentId: doc.id, session: 5 },
      execute: async request => {
        requests.push(request)
        if (request.expectedRevision !== undefined && request.expectedRevision !== 9) {
          return { ok: false, method: request.method, error: { code: 'stale_revision', message: 'stale' } }
        }
        if (request.method === 'document.get') return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 9, result: doc }
        if (request.method === 'review.list') return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 9, result: { items: [review], total: 1, nextOffset: null } }
        const result = request.method === 'review.reply' ? { id: 'm3', author: 'Automation', text: request.params.text, createdAt: 3 }
          : request.method === 'review.create' ? review
            : request.method === 'review.edit' ? { ...review.messages[1], text: request.params.text }
              : request.method === 'review.deleteMessage' ? { id: 'thread-1', messageId: 'm2' }
                : { id: 'thread-1' }
        return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 10, result }
      } })
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const tools = (await facade.listTools()).map(tool => tool.name)
    assert.equal(tools.includes('get_comments'), true)
    for (const name of ['save_comment', 'edit_comment', 'delete_comment']) assert.equal(tools.includes(name), scope === 'write')
    const listed = await facade.callTool('get_comments', { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 })
    assert.equal(listed.ok, true)
    assert.equal(listed.result.threads[0].messageCount, 2)
    assert.equal(listed.result.threads[0].messages.length, 1)
    assert.equal(listed.result.threads[0].messages[0].text, 'First')
    assert.equal(listed.result.threads[0].truncated, true)
    const thread = await facade.callTool('get_comments', { annotationID: 'thread-1' })
    assert.equal(thread.ok, true)
    assert.equal(thread.result.thread.messages.length, 2)
    assert.equal((await facade.callTool('get_comments', { annotationID: 'missing' })).error.code, 'not_found')
    assert.equal((await facade.callTool('get_comments', { annotationID: 'thread-1', reviewID: 'thread-1' })).error.code, 'invalid_params')
    if (scope === 'read') {
      const fence = { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9, annotationID: 'thread-1' }
      const beforeDenied = requests.length
      assert.equal((await facade.callTool('save_comment', { ...fence, text: 'x' })).error.code, 'unsupported_method')
      assert.equal((await facade.callTool('edit_comment', { ...fence, text: 'x', messageID: 'm1' })).error.code, 'unsupported_method')
      assert.equal((await facade.callTool('delete_comment', fence)).error.code, 'unsupported_method')
      assert.equal(requests.length, beforeDenied)
    } else {
      const fence = { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
      assert.equal((await facade.callTool('save_comment', { ...fence, text: 'Reply', annotationID: 'thread-1' })).result.message.text, 'Reply')
      assert.equal((await facade.callTool('save_comment', { ...fence, text: 'New', pageID: 'page', x: 1, y: 2 })).result.thread.id, 'thread-1')
      assert.equal((await facade.callTool('edit_comment', { ...fence, text: 'Edited', annotationID: 'thread-1', messageID: 'm2' })).result.message.text, 'Edited')
      assert.equal((await facade.callTool('delete_comment', { ...fence, annotationID: 'thread-1', messageID: 'm2' })).result.messageId, 'm2')
      assert.equal((await facade.callTool('delete_comment', { ...fence, annotationID: 'thread-1' })).result.id, 'thread-1')
      assert.deepEqual(requests.slice(-14).map(request => request.method), [
        'document.get', 'review.list', 'review.reply', 'document.get', 'review.create',
        'document.get', 'review.list', 'review.edit', 'document.get', 'review.list', 'review.deleteMessage',
        'document.get', 'review.list', 'review.delete',
      ])
      assert.ok(requests.slice(-14).every(request => request.expectedRevision === fence.expectedRevision))
      assert.equal((await facade.callTool('save_comment', { ...fence, expectedRevision: 8, text: 'Stale', annotationID: 'thread-1' })).error.code, 'revision_mismatch')
      assert.equal((await facade.callTool('save_comment', { text: 'Missing guard', annotationID: 'thread-1' })).error.code, 'invalid_params')
      assert.equal((await facade.callTool('save_comment', { ...fence, targetDocumentID: 'other', text: 'Wrong doc', annotationID: 'thread-1' })).error.code, 'document_mismatch')
      assert.equal((await facade.callTool('save_comment', { ...fence, text: 'Both', annotationID: 'thread-1', pageID: 'page', x: 1, y: 2 })).error.code, 'invalid_params')
    }
  }
  const noComments = new OperationBackend({ capabilities: { version: 1, methods: [method] }, scope: 'write', target: { documentId: doc.id, session: 5 }, execute: async () => success })
  const facade = new SketchCompatibilityBackend({ connect: async () => noComments })
  assert.equal((await facade.listTools()).some(tool => tool.name === 'get_comments'), false)
  assert.equal((await facade.callTool('get_comments', {})).error.code, 'unsupported_method')
})

test('a missing overview capability, invalid identity, revoked grant, or oversized result fails closed', async () => {
  const limited = native(success, [])
  const permission = new SketchCompatibilityBackend({ connect: async () => limited.backend })
  assert.deepEqual((await permission.listTools()).map(x => x.name), ['get_guide'])
  assert.equal((await permission.callTool('get_document_info', {})).error.code, 'unsupported_method')
  assert.deepEqual(limited.requests, [])
  const noGrant = new SketchCompatibilityBackend({ connect: async () => ({ target: null }) })
  await assert.rejects(noGrant.listTools(), /document-bound/)
  const revoked = new AbortController()
  const retired = new SketchCompatibilityBackend({ connect: async () => limited.backend, terminalSignal: revoked.signal })
  revoked.abort(new Error('retired'))
  await assert.rejects(retired.callTool('get_guide', { topic: 'mcp' }), /retired/)
  for (const reply of [{ ...success, session: 4 }, { ...success, documentId: 'other' }, { ...success, revision: -1 }, { ...success, revision: 0.5 },
    { ...success, result: { ...doc, id: 'other' } }, { ...success, result: { ...doc, nodeCount: 2 } }]) {
    const { backend } = native(reply)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    assert.equal((await facade.callTool('get_document_info', {})).error.code, 'invalid_document_snapshot')
  }
  const manyPages = Array.from({ length: 65 }, (_, i) => ({ id: 'p' + i, name: 'Page', children: [] }))
  const { backend } = native({ ...success, result: { ...doc, nodes: {}, nodeCount: 0, pages: manyPages } })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const denied = await facade.callTool('get_document_info', {})
  assert.equal(denied.error.code, 'document_limit')
  assert.equal(denied.result, undefined)
})

test('64 pages are returned in full; adding one more or exceeding frame count returns no prefix', async () => {
  const sample = count => Array.from({ length: count }, (_, i) => ({ id: 'p' + i, name: 'Page ' + i, children: [] }))
  const query = async result => new SketchCompatibilityBackend({ connect: async () => native({ ...success, result }).backend }).callTool('get_document_info', {})
  const full = await query({ ...doc, pages: sample(64), nodes: {}, nodeCount: 0 })
  assert.equal(full.ok, true)
  assert.deepEqual(full.result.pages.map(page => page.id), sample(64).map(page => page.id))
  const beyond = await query({ ...doc, pages: sample(65), nodes: {}, nodeCount: 0 })
  assert.equal(beyond.error.code, 'document_limit')
  assert.equal(beyond.result, undefined)
  const nodes = Object.fromEntries(Array.from({ length: 513 }, (_, i) => ['frame-' + i, { ...doc.nodes.frame, id: 'frame-' + i }]))
  const frames = await query({ ...doc, pages: [{ id: 'p', name: 'Page', children: Object.keys(nodes) }], nodes, nodeCount: 513 })
  assert.equal(frames.error.code, 'document_limit')
  assert.equal(frames.result, undefined)
})

test('Frame template inventory augments only an existing read-only asset catalog', async () => {
  const args = { kind: 'frame-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const rows = Object.fromEntries(['frame', 'graphic', 'instance-child', 'plain', 'text'].map(id => [id, {
    id, name: id, kind: id === 'text' ? 'text' : 'frame',
    sketchTemplate: id !== 'plain', graphic: id === 'graphic',
    ...(id === 'instance-child' ? { instanceOrigin: { owner: 'o', key: 'k', source: 's' } } : {}),
  }]))
  const full = { ...success, result: { ...doc, pages: [{ id: 'page', name: 'Page', children: Object.keys(rows) }], nodeCount: Object.keys(rows).length, nodes: rows } }
  for (const [methods, expected] of [
    [[method], []], [[styleRead], []], [[componentRead], []],
    [[method, componentRead], ['symbol', 'frame-template', 'graphic-template', 'color-swatch']],
    [[method, styleRead], ['text-style', 'frame-template', 'graphic-template', 'color-swatch', 'layer-style']],
  ]) {
    const { backend, requests } = native(full, methods)
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const tool = (await facade.listTools()).find(t => t.name === 'get_design_assets')
    assert.deepEqual(tool?.inputSchema.properties.kind.enum ?? [], expected)
    const result = await facade.callTool('get_design_assets', args)
    if (!expected.length) {
      assert.equal(result.error.code, 'asset_kind_unavailable')
      const graphic = await facade.callTool('get_design_assets', { ...args, kind: 'graphic-template' })
      assert.equal(graphic.error.code, 'asset_kind_unavailable')
      assert.deepEqual(requests, [])
    } else {
      assert.equal(result.ok, true)
      assert.deepEqual(result.result.items, [{ id: 'frame', name: 'frame' }])
      assert.deepEqual(requests, [{ method: 'document.get', params: { includeNodes: true }, documentId: doc.id, session: 5, expectedRevision: 9 }])
      const graphic = await facade.callTool('get_design_assets', { ...args, kind: 'graphic-template' })
      assert.equal(graphic.ok, true)
      assert.deepEqual(graphic.result.items, [{ id: 'graphic', name: 'graphic' }])
      assert.deepEqual(requests[1], requests[0])

    }
  }
})

test('Frame template inventory keeps fenced and complete result limits', async () => {
  const args = { kind: 'frame-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const call = async (reply, override = {}) => {
    const { backend } = native(reply, [method, componentRead])
    return new SketchCompatibilityBackend({ connect: async () => backend }).callTool('get_design_assets', { ...args, ...override })
  }
  const frame = id => ({ id, name: id, kind: 'frame', sketchTemplate: true })
  const withCount = n => {
    const nodes = Object.fromEntries(Array.from({ length: n }, (_, i) => ['f'+i, frame('f'+i)]))
    return { ...success, result: { ...doc, pages: [{ id: 'page', name: 'Page', children: Object.keys(nodes) }], nodeCount: n, nodes } }
  }
  const atLimit = await call(withCount(1024))
  assert.equal(atLimit.ok, true)
  assert.equal(atLimit.result.items.length, 1024)
  for (const [reply, code, override] of [
    [withCount(1025), 'asset_limit'],
    [{ ...success, result: { ...doc, nodeCount: 10001 } }, 'asset_limit'],
    [{ ...success, result: { ...doc, nodeCount: 2 } }, 'invalid_assets_snapshot'],
    [{ ...success, result: { ...doc, nodes: { frame: { ...frame('other') } } } }, 'invalid_assets_snapshot'],
    [{ ...success, revision: 10 }, 'invalid_assets_snapshot'],
    [{ ...success, session: 6 }, 'invalid_assets_snapshot'],
    [{ ...success, documentId: 'other' }, 'invalid_assets_snapshot'],
    [success, 'document_mismatch', { targetDocumentID: 'other' }],
    [success, 'session_mismatch', { expectedSession: 6 }],
    [{ ...success, result: { ...doc, nodeCount: 1, nodes: { frame: { ...frame('frame'), name: 'é'.repeat(25000) } } } }, 'asset_limit'],
  ]) {
    const v = await call(reply, override)
    assert.equal(v.error.code, code)
    assert.equal(v.result, undefined)
  }
})

test('Graphic templates share the same no-prefix result budget as Frame templates', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  for (const count of [1024, 1025]) {
    const nodes = Object.fromEntries(Array.from({ length: count }, (_, i) => {
      const id = 'g' + i
      return [id, { id, name: id, kind: 'frame', sketchTemplate: true, graphic: true }]
    }))
    const { backend } = native({ ...success, result: { ...doc, pages: [{ id: 'page', name: 'Page', children: Object.keys(nodes) }], nodes, nodeCount: count } }, [method, componentRead])
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    const result = await facade.callTool('get_design_assets', {
      kind: 'graphic-template', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9,
    })
    if (count === 1024) {
      assert.equal(result.ok, true)
      assert.equal(result.result.items.length, 1024)
    } else {
      assert.equal(result.error.code, 'asset_limit')
      assert.equal(result.result, undefined)
    }
  }
})

test('Sketch swatches use an exact local admission receipt and no node request', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const uuid = i => '10000000-0000-4000-8000-' + String(i).padStart(12, '0')
  const args = { kind: 'color-swatch', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const a = uuid(1), b = uuid(2), deleted = uuid(3), foreign = a + '/' + b, notColor = uuid(4)
  const fixture = { ...success, result: { id: doc.id, designSystem: {
    variables: { [a]: { kind: 'color', name: 'Renamed' }, [b]: { kind: 'color', name: 'Not admitted' }, [foreign]: { kind: 'color', name: 'Foreign' }, [notColor]: { kind: 'number', name: 'Not color' } },
    sketchContainers: { sketchSwatchVariables: { [a]: a, [deleted]: deleted, [foreign]: b, [notColor]: notColor } },
  } } }
  const { backend, requests } = native(fixture, [method, componentRead])
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const answer = await facade.callTool('get_design_assets', args)
  assert.equal(answer.ok, true)
  assert.deepEqual(answer.result.items, [{ id: a, name: 'Renamed' }])
  assert.deepEqual(requests, [{ method: 'document.get', params: {}, documentId: doc.id, session: 5, expectedRevision: 9 }])
  const noAsset = native(fixture, [method])
  const denied = await new SketchCompatibilityBackend({ connect: async () => noAsset.backend }).callTool('get_design_assets', args)
  assert.equal(denied.error.code, 'asset_kind_unavailable')
  assert.deepEqual(noAsset.requests, [])
  const read = async (reply) => new SketchCompatibilityBackend({ connect: async () => native(reply, [method, componentRead]).backend }).callTool('get_design_assets', args)
  assert.deepEqual((await read({ ...success, result: { id: doc.id } })).result.items, [])
  for (const length of [512, 1025]) {
    const vars = Array.from({ length }, (_, i) => uuid(i))
    const result = await read({ ...success, result: { id: doc.id, designSystem: {
      variables: Object.fromEntries(vars.map(k => [k, { kind: 'color', name: 'Swatch' }])),
      sketchContainers: { sketchSwatchVariables: Object.fromEntries(vars.map(k => [k, k])) },
    } } })
    if (length === 512) assert.equal(result.result.items.length, 512)
    else {
      assert.equal(result.error.code, 'asset_limit')
      assert.equal(result.result, undefined)
    }
  }
  const invalid = await read({ ...success, result: { id: doc.id, designSystem: {
    variables: {}, sketchContainers: { sketchSwatchVariables: [] },
  } } })
  assert.equal(invalid.error.code, 'invalid_assets_snapshot')
  assert.equal((await read({ ...fixture, revision: 8 })).error.code, 'invalid_assets_snapshot')
})

test('layer assets report only native Sketch-exportable owned shared styles', async () => {
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const params = { kind: 'layer-style', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const paint = name => ({kind:'paint',name,value:[]})
  const packet={...success,result:{id:doc.id,designSystem:{styles:{local:paint('Line'),second:paint('Line'),wire:paint('Foreign wire'),
    mapped:paint('Foreign mapped'),fx:{kind:'effect',name:'Standalone Effect'},txt:{kind:'text',name:'Text'}},
    sketchContainers:{foreignLayerStyles:[{localSharedStyle:{do_objectID:'wire'}}],sharedStyleIds:{wire:'mapped'}}}}}
  for (const methods of [[method],[styleRead],[method,componentRead],[method,styleRead]]) {
    const {backend,requests}=native(packet,methods)
    const f=new SketchCompatibilityBackend({connect:async()=>backend})
    const found=(await f.listTools()).find(t=>t.name==='get_design_assets')?.inputSchema.properties.kind.enum.includes('layer-style')??false
    assert.equal(found,methods.includes(method)&&methods.includes(styleRead))
    const got=await f.callTool('get_design_assets',params)
    if(!found){assert.equal(got.error.code,'asset_kind_unavailable');assert.deepEqual(requests,[]);continue}
    assert.deepEqual(got.result.items,[{id:'local',name:'Line'},{id:'second',name:'Line'},{id:'fx',name:'Standalone Effect'}])
    assert.deepEqual(requests,[{method:'document.get',params:{},documentId:doc.id,session:5,expectedRevision:9}])
  }
})

test('layer style metadata is all-or-nothing at output and scan limits', async () => {
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const params = { kind: 'layer-style', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }
  const ask=reply=>new SketchCompatibilityBackend({connect:async()=>native(reply,[method,styleRead]).backend}).callTool('get_design_assets',params)
  const styles=(n,name='Style')=>Object.fromEntries(Array.from({length:n},(_,i)=>['p'+i,{kind:'paint',name}]))
  const packet=(data,fields={})=>({...success,...fields,result:{id:doc.id,...data}})
  assert.deepEqual((await ask(packet({}))).result.items,[])
  assert.equal((await ask(packet({designSystem:{styles:styles(1024)}}))).result.items.length,1024)
  for(const [reply,code] of [
    [packet({designSystem:{styles:styles(1025)}}),'asset_limit'],
    [packet({designSystem:{styles:styles(10001)}}),'asset_limit'],
    [packet({designSystem:{styles:styles(1024,'长'.repeat(300))}}),'asset_limit'],
    [packet({designSystem:{styles:{},sketchContainers:{foreignLayerStyles:{}}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{foreignLayerStyles:[{}]}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{sharedStyleIds:[]}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{sketchInstalledStyles:[]}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),sketchContainers:{sketchInstalledStyles:{bad:123}}}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:styles(1),libraries:[]}}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:{}}},{session:6}),'invalid_assets_snapshot'],
    [packet({designSystem:{styles:{}}},{revision:8}),'invalid_assets_snapshot'],
  ]) {
    const r=await ask(reply);assert.equal(r.error.code,code);assert.equal(r.result,undefined)
  }
})

test('#7327 get_design_assets includes lowercase UUID & custom local color swatches and excludes installed external library layer styles', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const upperUuid = '11111111-2222-4333-8444-555555555555'
  const lowerUuid = 'a1b2c3d4-2222-4333-8444-555555555555'
  const customWire = '99999999-2222-4333-8444-555555555555'
  const foreignWire = '88888888-2222-4333-8444-555555555555'
  const foreignColWire = '77777777-2222-4333-8444-555555555555'
  const embeddedForeignWire = '66666666-2222-4333-8444-555555555555'
  const packet = {
    ...success,
    result: {
      id: doc.id,
      designSystem: {
        libraries: { 'lib-ext': { name: 'External Kit', pageId: 'ext-page' } },
        variables: {
          [upperUuid]: { kind: 'color', name: 'LocalUpperUuidSwatch', collection: 'SketchColors' },
          [lowerUuid]: { kind: 'color', name: 'LocalLowerUuidSwatch', collection: 'SketchColors' },
          'var-custom-id': { kind: 'color', name: 'LocalCustomIdSwatch', collection: 'LocalTokens' },
          'lib-ext/remote-swatch': { kind: 'color', name: 'ExternalKeySwatch', collection: 'lib-ext/Colors' },
          'var-foreign-col': { kind: 'color', name: 'ForeignCollectionSwatch', collection: 'lib-ext/Colors' },
          [embeddedForeignWire]: { kind: 'color', name: 'EmbeddedForeignSwatch', collection: 'SketchColors' },
        },
        styles: {
          'local-ls-1': { kind: 'paint', name: 'LocalCardStyle', value: [] },
          'lib-ext/remote-ls-1': { kind: 'paint', name: 'ExternalLibCardStyle', value: [] },
          'installed-flat-ls': { kind: 'effect', name: 'InstalledFlatStyle', value: [] },
        },
        sketchContainers: {
          sketchSwatchVariables: {
            [upperUuid]: upperUuid,
            [lowerUuid]: lowerUuid.toUpperCase(),
            'var-custom-id': customWire,
            'lib-ext/remote-swatch': foreignWire,
            'var-foreign-col': foreignColWire,
            [embeddedForeignWire]: embeddedForeignWire,
          },
          foreignSwatches: [
            { localSwatch: { do_objectID: embeddedForeignWire } },
          ],
          sketchInstalledStyles: {
            'lib-ext/remote-ls-1': 'lib-ext',
            'installed-flat-ls': 'lib-ext',
          },
        },
      },
    },
  }
  const { backend } = native(packet, [method, componentRead, styleRead])
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const swatches = await facade.callTool('get_design_assets', {
    kind: 'color-swatch', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9,
  })
  assert.equal(swatches.ok, true)
  assert.deepEqual(swatches.result.items, [
    { id: upperUuid, name: 'LocalUpperUuidSwatch' },
    { id: lowerUuid, name: 'LocalLowerUuidSwatch' },
    { id: 'var-custom-id', name: 'LocalCustomIdSwatch' },
  ])
  const layerStyles = await facade.callTool('get_design_assets', {
    kind: 'layer-style', targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9,
  })
  assert.equal(layerStyles.ok, true)
  assert.deepEqual(layerStyles.result.items, [
    { id: 'local-ls-1', name: 'LocalCardStyle' },
  ])
})

test('#7405 get_design_assets excludes protected-page templates, template-flagged components, foreign/installed text styles, and external library symbols', async () => {
  const componentRead = { name: 'component.list', inputSchema: { type: 'object' }, description: 'Components', mutates: false }
  const styleRead = { name: 'style.list', inputSchema: { type: 'object' }, description: 'Styles', mutates: false }
  const nodes = {
    tmpl_local: { id: 'tmpl_local', name: 'LocalTemplate', kind: 'frame', sketchTemplate: true, graphic: false, children: [] },
    tmpl_graphic_local: { id: 'tmpl_graphic_local', name: 'LocalGraphicTemplate', kind: 'frame', sketchTemplate: true, graphic: true, children: [] },
    tmpl_ext_lib: { id: 'tmpl_ext_lib', name: 'ExtLibTemplate', kind: 'frame', sketchTemplate: true, graphic: false, children: [] },
    tmpl_graphic_ext_lib: { id: 'tmpl_graphic_ext_lib', name: 'ExtLibGraphicTemplate', kind: 'frame', sketchTemplate: true, graphic: true, children: [] },
    tmpl_fig_hidden: { id: 'tmpl_fig_hidden', name: 'HiddenInternalTemplate', kind: 'frame', sketchTemplate: true, graphic: false, children: [] },
    tmpl_sketch_aux: { id: 'tmpl_sketch_aux', name: 'SketchAuxTemplate', kind: 'frame', sketchTemplate: true, graphic: false, children: [] },
    tmpl_component: { id: 'tmpl_component', name: 'ComponentWithTemplateFlag', kind: 'frame', sketchTemplate: true, graphic: false, component: { variants: {}, properties: {} }, children: [] },
    tmpl_component_set: { id: 'tmpl_component_set', name: 'ComponentSetWithTemplateFlag', kind: 'frame', sketchTemplate: true, graphic: false, componentSet: true, children: ['comp_variant_local'] },
    comp_local: { id: 'comp_local', name: 'LocalSymbol', kind: 'frame', component: { variants: {}, properties: {} }, children: [] },
    comp_variant_local: { id: 'comp_variant_local', name: 'State=Primary', kind: 'frame', component: { variants: { State: 'Primary' }, properties: {} }, children: [] },
    comp_ext_lib: { id: 'comp_ext_lib', name: 'ExtLibSymbol', kind: 'frame', component: { variants: {}, properties: {} }, children: [] },
    comp_ext_nodemap: { id: 'comp_ext_nodemap', name: 'ExtLibNodeMapSymbol', kind: 'frame', component: { variants: {}, properties: {} }, children: [] },
    comp_fig_hidden: { id: 'comp_fig_hidden', name: 'HiddenInternalSymbol', kind: 'frame', component: { variants: {}, properties: {} }, children: [] },
    comp_sketch_aux: { id: 'comp_sketch_aux', name: 'SketchAuxSymbol', kind: 'frame', component: { variants: {}, properties: {} }, children: [] },
  }
  const packet = {
    ...success,
    result: {
      id: doc.id,
      name: 'Local ownership fixture',
      nodeCount: Object.keys(nodes).length,
      pages: [
        { id: 'page-local', name: 'Page 1', children: ['tmpl_local', 'tmpl_graphic_local', 'tmpl_component', 'tmpl_component_set', 'comp_local', 'comp_ext_nodemap'] },
        { id: 'page-ext-lib', name: 'External Library', children: ['tmpl_ext_lib', 'tmpl_graphic_ext_lib', 'comp_ext_lib'] },
        { id: 'page-fig-hidden', name: 'Internal Only Canvas', children: ['tmpl_fig_hidden', 'comp_fig_hidden'] },
        { id: 'page-sketch-aux', name: 'Symbols Aux', children: ['tmpl_sketch_aux', 'comp_sketch_aux'] },
      ],
      nodes,
      designSystem: {
        libraries: {
          lib_ext: {
            name: 'External Kit',
            pageId: 'page-ext-lib',
            componentIds: ['comp_ext_lib'],
            nodeMap: { remote_1: 'comp_ext_nodemap' },
          },
        },
        styles: {
          st_text_local: { kind: 'text', name: 'Heading', value: {} },
          'lib_ext/st_text_remote': { kind: 'text', name: 'ExternalLibHeading', value: {} },
          st_text_foreign: { kind: 'text', name: 'ForeignSketchHeading', value: {} },
          st_text_foreign_mapped: { kind: 'text', name: 'ForeignMappedHeading', value: {} },
          st_text_installed: { kind: 'text', name: 'InstalledLibHeading', value: {} },
          st_layer_local: { kind: 'paint', name: 'CardFill', value: [] },
        },
        sketchContainers: {
          figDocument: { source: 'figma', internalPages: ['page-fig-hidden'] },
          sketchAuxiliaryPages: { 'page-sketch-aux': 'Symbols Aux' },
          foreignTextStyles: [
            { localSharedStyle: { do_objectID: 'st_text_foreign' } },
            { localSharedStyle: { do_objectID: 'wire-text-2' } },
          ],
          sharedStyleIds: { 'wire-text-2': 'st_text_foreign_mapped' },
          sketchInstalledStyles: {
            'lib_ext/st_text_remote': 'lib_ext',
            st_text_installed: 'lib_ext',
          },
        },
      },
    },
  }
  const { backend } = native(packet, [method, componentRead, styleRead])
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const fence = { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 }

  const frameTemplates = await facade.callTool('get_design_assets', { ...fence, kind: 'frame-template' })
  assert.equal(frameTemplates.ok, true)
  assert.deepEqual(frameTemplates.result.items, [{ id: 'tmpl_local', name: 'LocalTemplate' }])

  const graphicTemplates = await facade.callTool('get_design_assets', { ...fence, kind: 'graphic-template' })
  assert.equal(graphicTemplates.ok, true)
  assert.deepEqual(graphicTemplates.result.items, [{ id: 'tmpl_graphic_local', name: 'LocalGraphicTemplate' }])

  const textStyles = await facade.callTool('get_design_assets', { ...fence, kind: 'text-style' })
  assert.equal(textStyles.ok, true)
  assert.deepEqual(textStyles.result.items, [{ id: 'st_text_local', name: 'Heading' }])

  const symbols = await facade.callTool('get_design_assets', { ...fence, kind: 'symbol' })
  assert.equal(symbols.ok, true)
  assert.deepEqual(symbols.result.items, [
    { id: 'tmpl_component', name: 'ComponentWithTemplateFlag' },
    { id: 'comp_variant_local', name: 'State=Primary' },
    { id: 'comp_local', name: 'LocalSymbol' },
  ])
})


test('run_code is exposed only for write grants and delegates to the isolated sketch.run host method', async () => {
  const calls = []
  const backend = new OperationBackend({
    capabilities: { version: 1, methods: [method] }, scope: 'write', target: { documentId: doc.id, session: 5 },
    execute: async request => {
      calls.push(request)
      if (request.method === 'sketch.run') {
        return { ok: true, method: 'sketch.run', documentId: doc.id, session: 5, revision: 9,
          result: { closeMessage: 'done', logs: ['ran'] } }
      }
      return success
    },
  })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const denied = await facade.callTool('run_code', {})
  assert.equal(denied.error.code, 'invalid_params')
  const result = await facade.callTool('run_code', { code: "const sketch = require('sketch')" })
  assert.equal(result.ok, true)
  assert.equal(result.method, 'run_code')
  assert.equal(result.revision, 9)
  assert.deepEqual(result.result, { closeMessage: 'done', logs: ['ran'] })
  assert.deepEqual(calls.map(call => call.method), ['document.get', 'sketch.run'])
  assert.deepEqual(calls[1], { method: 'sketch.run', params: { code: "const sketch = require('sketch')" }, documentId: doc.id, session: 5, expectedRevision: 9 })
  const read = new OperationBackend({ capabilities: { version: 1, methods: [method] }, scope: 'read', target: { documentId: doc.id, session: 5 }, execute: async () => success })
  const readFacade = new SketchCompatibilityBackend({ connect: async () => read })
  assert.equal((await readFacade.callTool('run_code', { code: 'x' })).error.code, 'unsupported_method')
})

test('get_symbol_overrides reads more than 12 text children plus image, style, variable and nested component overrides', async () => {
  const calls = []
  const children = Array.from({ length: 14 }, (_, i) => `text-${i}`)
  const nodes = new Map()
  for (let i = 0; i < children.length; i++) {
    nodes.set(children[i], {
      id: children[i], kind: 'text', name: `Text ${i}`, text: `Source ${i}`, componentKey: `text-${i}`,
      parentId: 'component', children: [],
    })
  }
  nodes.set('image', { id: 'image', kind: 'rectangle', name: 'Photo', componentKey: 'photo', parentId: 'component', children: [],
    fills: [{ kind: 'image', image: 'image-hash' }] })
  nodes.set('styled', { id: 'styled', kind: 'frame', name: 'Styled', componentKey: 'styled', parentId: 'component', children: [],
    styleRefs: { fills: 'style-1' }, bindings: { 'fills.0.color': 'color-var' } })
  nodes.set('nested', { id: 'nested', kind: 'frame', name: 'Nested', componentKey: 'nested', parentId: 'component', children: [],
    instance: { componentId: 'inner-component', overrides: {}, propertyValues: {} } })
  nodes.set('inner-text', { id: 'inner-text', kind: 'text', name: 'Inner', text: 'Inner source', componentKey: 'inner', parentId: 'inner-component', children: [] })
  nodes.set('swapped-text', { id: 'swapped-text', kind: 'text', name: 'Swapped Inner', text: 'Swapped source', componentKey: 'inner', parentId: 'swapped-component', children: [] })
  nodes.set('twin', { ...nodes.get('nested'), id:'twin', componentKey:'twin',
    instance:{componentId:'swapped-component',overrides:{},propertyValues:{}} })
  const sourceChildren = [...children, 'image', 'styled', 'nested', 'twin']
  const template = Object.fromEntries(sourceChildren.flatMap(id => { const key = nodes.get(id).componentKey; return key && key !== id ? [[id, id], [key, id]] : [[id, id]] }))
  const componentTemplate = { 'inner': 'inner-text' }
  const swappedTemplate = { 'inner': 'swapped-text' }
  const operation = {
    target: { documentId: doc.id, session: 5 },
    listTools: () => ['design_document_get', 'design_node_get', 'design_component_get'].map(name => ({ name })),
    callTool: async (name, args) => {
      calls.push({ name, args })
      if (args.documentId !== doc.id || args.session !== 5 || args.expectedRevision !== 9) return { ok: false, error: { code: 'stale_revision' } }
      const base = { ok: true, documentId: doc.id, session: 5, revision: 9 }
      if (name === 'design_node_get') {
        const id = args.params.id
        if (id === 'instance') return { ...base, result: { node: { id: 'instance', kind: 'frame', name: 'Instance', instanceOrigin: null,
          instance: { componentId: 'component', overrides: {
            'text-12': { text: 'Changed 12' }, 'photo': { fills: [{ kind: 'image', image: 'stored-image' }] },
            'styled': { styleRefs: { fills: 'style-2' }, bindings: { 'fills.0.color': 'color-override' } },
            'nested': { swapComponent: 'swapped-component' }, 'nested/inner': { text: 'Nested changed' },
          }, propertyValues: {} } }, parentId: 'page' } }
        const node = nodes.get(id)
        const parentId = node?.parentId === 'inner-component' ? 'inner-component' : node?.parentId
        return { ...base, result: { node, parentId } }
      }
      if (name === 'design_document_get') {
        return { ...base, result: { id: doc.id, designSystem: {} } }
      }
      if (name === 'design_component_get') {
        if (args.params.componentId === 'component') return { ...base, result: { id: 'component', component: { disabledOverrides: [] }, children: sourceChildren, template } }
        if (args.params.componentId === 'inner-component') return { ...base, result: { id: 'inner-component', component: { disabledOverrides: [] }, children: ['inner-text'], template: componentTemplate } }
        if (args.params.componentId === 'swapped-component') return { ...base, result: { id: 'swapped-component', component: { disabledOverrides: [] }, children: ['swapped-text'], template: swappedTemplate } }
        return { ok: false, error: { code: 'not_found' } }
      }
      return { ok: false, error: { code: 'unsupported_method' } }
    },
  }
  const facade = new SketchCompatibilityBackend({ connect: async () => operation })
  const result = await facade.callTool('get_symbol_overrides', { targetDocumentID: doc.id, instanceID: 'instance', expectedSession: 5, expectedRevision: 9 })
  assert.equal(result.ok, true)
  assert.match(result.result.scope, /overrides/)
  assert.equal(result.result.rows.filter(row => row.property === 'stringValue').length, 16)
  assert.equal(result.result.rows.find(row => row.templateKey === 'twin/inner').sourceLayerID, 'swapped-text')
  assert.equal(result.result.rows.some(row => row.templateKey === 'text-12' && row.property === 'textStyle'), false)
  assert.equal(calls.filter(c => c.name === 'design_component_get' && c.args.params.componentId === 'swapped-component').length, 1)
  assert.equal(result.result.rows.find(row => row.templateKey === 'text-13').storedText, null)
  assert.equal(result.result.rows.find(row => row.templateKey === 'text-12').storedText, 'Changed 12')
  assert.equal(result.result.rows.find(row => row.templateKey === 'photo').property, 'image')
  assert.equal(result.result.rows.find(row => row.templateKey === 'styled' && row.property === 'layerStyle').storedValue, 'style-2')
  assert.equal(result.result.rows.find(row => row.templateKey === 'styled' && row.property === 'colorVariable').storedValue, 'color-override')
  assert.equal(result.result.rows.find(row => row.templateKey === 'nested' && row.property === 'symbolID').storedValue, 'swapped-component')
  assert.equal(result.result.rows.find(row => row.templateKey === 'nested/inner').storedText, 'Nested changed')
  assert.equal(result.result.rows.find(row => row.templateKey === 'nested/inner').sourceLayerID, 'swapped-text')
})

test('#7248 get_symbol_overrides traverses swapped nested component trees, protects cycles/missing targets, and prefers visible image fills', async () => {
  const makeFixture = ({ overrides, components, nodes }) => {
    const operation = {
      target: { documentId: doc.id, session: 7 },
      listTools: () => ['design_document_get', 'design_node_get', 'design_component_get'].map(name => ({ name })),
      callTool: async (name, args) => {
        const base = { ok: true, documentId: doc.id, session: 7, revision: 11 }
        if (name === 'design_node_get') {
          const id = args.params.id
          if (id === 'card-inst') {
            return {
              ...base,
              result: {
                node: {
                  id: 'card-inst', kind: 'frame', name: 'Card Instance', instanceOrigin: null,
                  instance: { componentId: 'card-comp', overrides, propertyValues: {} },
                },
                parentId: 'page',
              },
            }
          }
          const found = nodes.get(id)
          return found ? { ...base, result: { node: found.node, parentId: found.parentId } } : { ok: false, error: { code: 'not_found' } }
        }
        if (name === 'design_document_get') {
        return { ...base, result: { id: doc.id, designSystem: {} } }
      }
      if (name === 'design_component_get') {
          const comp = components.get(args.params.componentId)
          return comp ? { ...base, result: comp } : { ok: false, error: { code: 'not_found' } }
        }
        return { ok: false, error: { code: 'unsupported_method' } }
      },
    }
    return new SketchCompatibilityBackend({ connect: async () => operation })
  }

  // 1. Nested component swap (icon-a -> icon-b) exposes icon-b children & saved overrides, omitting stale icon-a rows,
  //    and skips hidden image fills when visible image fills exist.
  const nodes = new Map([
    ['k-icon', {
      parentId: 'card-comp',
      node: {
        id: 'k-icon', kind: 'frame', name: 'Icon Slot', componentKey: 'k-icon', children: [],
        instance: { componentId: 'icon-a', overrides: {}, propertyValues: {} },
      },
    }],
    ['k-photo', {
      parentId: 'card-comp',
      node: {
        id: 'k-photo', kind: 'rectangle', name: 'Avatar', componentKey: 'k-photo', children: [],
        fills: [
          { kind: 'image', visible: false, image: 'hidden-source-img' },
          { kind: 'image', visible: true, image: 'visible-source-img' },
        ],
      },
    }],
    ['k-hidden-only', {
      parentId: 'card-comp',
      node: {
        id: 'k-hidden-only', kind: 'rectangle', name: 'Hidden Fallback', componentKey: 'k-hidden-only', children: [],
        fills: [{ kind: 'image', visible: false, image: 'only-hidden-img' }],
      },
    }],
    ['k-label-a', {
      parentId: 'icon-a',
      node: { id: 'k-label-a', kind: 'text', name: 'Label A', text: 'DefaultA', componentKey: 'k-label-a', children: [] },
    }],
    ['k-label-b', {
      parentId: 'icon-b',
      node: { id: 'k-label-b', kind: 'text', name: 'Label B', text: 'DefaultB', componentKey: 'k-label-b', children: [] },
    }],
    ['k-deep-slot', {
      parentId: 'icon-b',
      node: {
        id: 'k-deep-slot', kind: 'frame', name: 'Deep Slot', componentKey: 'k-deep-slot', children: [],
        instance: { componentId: 'leaf-a', overrides: {}, propertyValues: {} },
      },
    }],
    ['k-leaf-a', {
      parentId: 'leaf-a',
      node: { id: 'k-leaf-a', kind: 'text', name: 'Leaf A', text: 'LeafDefaultA', componentKey: 'k-leaf-a', children: [] },
    }],
    ['k-leaf-b', {
      parentId: 'leaf-b',
      node: { id: 'k-leaf-b', kind: 'text', name: 'Leaf B', text: 'LeafDefaultB', componentKey: 'k-leaf-b', children: [] },
    }],
  ])
  const components = new Map([
    ['card-comp', {
      id: 'card-comp', component: { disabledOverrides: [] },
      children: ['k-icon', 'k-photo', 'k-hidden-only'],
      template: { 'k-icon': 'k-icon', 'k-photo': 'k-photo', 'k-hidden-only': 'k-hidden-only' },
    }],
    ['icon-a', { id: 'icon-a', component: { disabledOverrides: [] }, children: ['k-label-a'], template: { 'k-label-a': 'k-label-a' } }],
    ['icon-b', {
      id: 'icon-b', component: { disabledOverrides: [] },
      children: ['k-label-b', 'k-deep-slot'],
      template: { 'k-label-b': 'k-label-b', 'k-deep-slot': 'k-deep-slot' },
    }],
    ['leaf-a', { id: 'leaf-a', component: { disabledOverrides: [] }, children: ['k-leaf-a'], template: { 'k-leaf-a': 'k-leaf-a' } }],
    ['leaf-b', { id: 'leaf-b', component: { disabledOverrides: [] }, children: ['k-leaf-b'], template: { 'k-leaf-b': 'k-leaf-b' } }],
  ])

  const facade = makeFixture({
    nodes,
    components,
    overrides: {
      'k-icon': { swapComponent: 'icon-b' },
      'k-icon/k-label-b': { text: 'OverriddenOnIconB' },
      'k-icon/k-deep-slot': { swapComponent: 'leaf-b' },
      'k-icon/k-deep-slot/k-leaf-b': { text: 'DeepLeafOverride' },
      'k-photo': {
        fills: [
          { kind: 'image', visible: false, image: 'hidden-override-img' },
          { kind: 'image', visible: true, image: 'visible-override-img' },
        ],
      },
    },
  })
  const res = await facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'card-inst', expectedSession: 7, expectedRevision: 11,
  })
  assert.equal(res.ok, true)
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-icon' && r.property === 'symbolID')?.sourceValue, 'icon-a')
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-icon' && r.property === 'symbolID')?.storedValue, 'icon-b')
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-icon/k-label-a'), undefined)
  assert.deepEqual(
    res.result.rows.find(r => r.templateKey === 'k-icon/k-label-b'),
    {
      sourceLayerID: 'k-label-b',
      templateKey: 'k-icon/k-label-b',
      name: 'Label B',
      property: 'stringValue',
      sourceText: 'DefaultB',
      sourceValue: 'DefaultB',
      editableInSource: true,
      storedText: 'OverriddenOnIconB',
      storedValue: 'OverriddenOnIconB',
    },
  )
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-icon/k-deep-slot/k-leaf-a'), undefined)
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-icon/k-deep-slot/k-leaf-b')?.storedText, 'DeepLeafOverride')
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-photo' && r.property === 'image')?.sourceValue, 'visible-source-img')
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-photo' && r.property === 'image')?.storedValue, 'visible-override-img')
  assert.equal(res.result.rows.find(r => r.templateKey === 'k-hidden-only' && r.property === 'image')?.sourceValue, 'only-hidden-img')

  // 2. Cycle protection when swapped component references an ancestor component.
  const cyclicFacade = makeFixture({
    nodes,
    components,
    overrides: { 'k-icon': { swapComponent: 'card-comp' } },
  })
  const cyclicRes = await cyclicFacade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'card-inst', expectedSession: 7, expectedRevision: 11,
  })
  assert.equal(cyclicRes.ok, true)
  assert.equal(cyclicRes.result.rows.find(r => r.templateKey === 'k-icon')?.storedValue, 'card-comp')
  assert.equal(cyclicRes.result.rows.find(r => r.templateKey === 'k-icon/k-label-a'), undefined)

  // 3. Missing swapped component fails closed; invalid non-string or empty swapComponent fails closed.
  const missingFacade = makeFixture({
    nodes,
    components,
    overrides: { 'k-icon': { swapComponent: 'missing-comp' } },
  })
  const missingRes = await missingFacade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'card-inst', expectedSession: 7, expectedRevision: 11,
  })
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.error.code, 'overrides_unavailable')

  const invalidSwapFacade = makeFixture({
    nodes,
    components,
    overrides: { 'k-icon': { swapComponent: '' } },
  })
  const invalidSwapRes = await invalidSwapFacade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'card-inst', expectedSession: 7, expectedRevision: 11,
  })
  assert.equal(invalidSwapRes.ok, false)
  assert.equal(invalidSwapRes.error.code, 'invalid_override_snapshot')
})


test('get_comments filters local review threads by frameID and sectionID and rejects unsupported unread state', async () => {
  const tree = {
    id: doc.id, name: 'Comments tree', nodeCount: 4,
    pages: [{ id: 'page', name: 'Page', children: ['section', 'outside'] }],
    nodes: {
      section: { id: 'section', name: 'HeroSection', kind: 'section', children: ['frame'] },
      frame: { id: 'frame', name: 'Card', kind: 'frame', children: ['text'] },
      text: { id: 'text', name: 'Label', kind: 'text', children: [] },
      outside: { id: 'outside', name: 'Outside', kind: 'frame', children: [] },
    },
  }
  const review = (id, nodeId) => ({ id, pageId: 'page', ...(nodeId === undefined ? {} : { nodeId }), kind: 'comment',
    resolved: false, position: { x: 1, y: 2 }, messages: [{ id: `${id}-m1`, author: 'Automation', text: id, createdAt: 1 }] })
  const reviews = [review('on-section', 'section'), review('on-frame', 'frame'), review('on-text', 'text'),
    review('on-outside', 'outside'), review('on-page')]
  const descriptors = [{ name: 'review.list', description: 'list', mutates: false, inputSchema: { type: 'object' } },
    { name: 'document.get', description: 'doc', mutates: false, inputSchema: { type: 'object' } }]
  const backend = new OperationBackend({ capabilities: { version: 1, methods: descriptors }, scope: 'read',
    target: { documentId: doc.id, session: 5 }, execute: async request => {
      if (request.method === 'review.list') {
        return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 9,
          result: { items: reviews, total: reviews.length, nextOffset: null } }
      }
      if (request.method === 'document.get') {
        return { ok: true, method: request.method, documentId: doc.id, session: 5, revision: 9, result: tree }
      }
      return { ok: false, error: { code: 'unsupported_method' } }
    } })
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  const frame = await facade.callTool('get_comments', { frameID: 'frame' })
  assert.equal(frame.ok, true)
  assert.deepEqual(frame.result.threads.map(thread => thread.id), ['on-frame', 'on-text'])
  const section = await facade.callTool('get_comments', { sectionID: 'section' })
  assert.equal(section.ok, true)
  assert.deepEqual(section.result.threads.map(thread => thread.id), ['on-section', 'on-frame', 'on-text'])
  const combined = await facade.callTool('get_comments', { sectionID: 'section', resolved: true })
  assert.equal(combined.ok, true)
  assert.deepEqual(combined.result.threads, [])
  assert.equal((await facade.callTool('get_comments', { frameID: 'missing' })).error.code, 'not_found')
  assert.equal((await facade.callTool('get_comments', { frameID: '' })).error.code, 'invalid_params')
  assert.equal((await facade.callTool('get_comments', { unread: true })).error.code, 'unsupported_filter')
  assert.equal((await facade.callTool('get_comments', { unread: 'yes' })).error.code, 'invalid_params')
})

test('#7358 get_layer_tree_summary excludes external library, Figma internal, and Sketch auxiliary pages on both full and direct lookups', async () => {
  const fullDoc = {
    id: doc.id,
    name: 'Hidden pages fixture',
    nodeCount: 4,
    pages: [
      { id: 'page-1', name: 'Main Page', children: ['frame-1'] },
      { id: 'page-lib', name: 'Library • Design Kit', children: ['lib-comp-1'] },
      { id: 'page-internal', name: 'Internal', children: ['int-comp-1'] },
      { id: 'page-aux', name: 'Templates Auxiliary', children: ['aux-frame-1'] },
    ],
    nodes: {
      'frame-1': { id: 'frame-1', name: 'Home', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 375, height: 812, children: [] },
      'lib-comp-1': { id: 'lib-comp-1', name: 'LibButton', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 40, component: {}, children: [] },
      'int-comp-1': { id: 'int-comp-1', name: 'InternalMaster', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 40, component: {}, children: [] },
      'aux-frame-1': { id: 'aux-frame-1', name: 'AuxTemplate', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 200, height: 200, children: [] },
    },
    designSystem: {
      libraries: {
        'lib-kit': { name: 'Design Kit', pageId: 'page-lib', componentIds: ['lib-comp-1'] },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: ['page-internal'] },
        sketchAuxiliaryPages: { 'page-aux': 'Templates Auxiliary' },
      },
    },
  }
  const facade = new SketchCompatibilityBackend({ connect: async () => native({ ...success, result: fullDoc }).backend })

  // Full traversal only exposes user page-1 and its nodes.
  const all = await facade.callTool('get_layer_tree_summary', { targetDocumentID: doc.id, expectedSession: 5, expectedRevision: 9 })
  assert.equal(all.ok, true)
  assert.equal(all.result.visited, 1)
  assert.match(all.result.text, /Page "Main Page" id=page-1/)
  assert.match(all.result.text, /id=frame-1/)
  assert.doesNotMatch(all.result.text, /page-lib|LibButton|lib-comp-1/)
  assert.doesNotMatch(all.result.text, /page-internal|InternalMaster|int-comp-1/)
  assert.doesNotMatch(all.result.text, /page-aux|AuxTemplate|aux-frame-1/)

  // Direct user page & node lookups succeed.
  const directUserPage = await facade.callTool('get_layer_tree_summary', { pageID: 'page-1' })
  assert.equal(directUserPage.ok, true)
  assert.equal(directUserPage.result.visited, 1)
  const directUserNode = await facade.callTool('get_layer_tree_summary', { layerID: 'frame-1' })
  assert.equal(directUserNode.ok, true)
  assert.equal(directUserNode.result.visited, 1)

  // Direct pageID lookups for hidden/read-only pages return not_found.
  for (const pageID of ['page-lib', 'page-internal', 'page-aux']) {
    const res = await facade.callTool('get_layer_tree_summary', { pageID })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'not_found')
  }

  // Direct layerID and rootID lookups for nodes inside hidden/read-only pages return not_found.
  for (const hiddenNodeId of ['lib-comp-1', 'int-comp-1', 'aux-frame-1']) {
    const byLayer = await facade.callTool('get_layer_tree_summary', { layerID: hiddenNodeId })
    assert.equal(byLayer.ok, false)
    assert.equal(byLayer.error.code, 'not_found')
    const byRoot = await facade.callTool('get_layer_tree_summary', { rootID: hiddenNodeId })
    assert.equal(byRoot.ok, false)
    assert.equal(byRoot.error.code, 'not_found')
  }

  // Full snapshot completeness check still validates hidden pages and malformed metadata fails closed.
  const badSnapshots = [
    { ...fullDoc, nodeCount: 1 },
    { ...fullDoc, nodes: { ...fullDoc.nodes, 'lib-comp-1': { ...fullDoc.nodes['lib-comp-1'], id: 'wrong' } } },
    { ...fullDoc, designSystem: [] },
    { ...fullDoc, designSystem: { libraries: [] } },
    { ...fullDoc, designSystem: { libraries: { bad: { name: 'Bad', pageId: '' } } } },
    { ...fullDoc, designSystem: { sketchContainers: [] } },
    { ...fullDoc, designSystem: { sketchContainers: { figDocument: [] } } },
    { ...fullDoc, designSystem: { sketchContainers: { figDocument: { internalPages: [''] } } } },
    { ...fullDoc, designSystem: { sketchContainers: { sketchAuxiliaryPages: [] } } },
  ]
  for (const badDoc of badSnapshots) {
    const badFacade = new SketchCompatibilityBackend({ connect: async () => native({ ...success, result: badDoc }).backend })
    const res = await badFacade.callTool('get_layer_tree_summary', {})
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'invalid_document_snapshot')
  }
})

test('#7371 get_symbol_overrides honors propertyValues, instance-only styleRefs/bindings, top-down visible image fills, and Sketch allowsOverrides:false', async () => {
  const buildFacade = ({ overrides = {}, propertyValues = {}, nodeMetadata = {}, extraComponents = new Map(), extraNodes = new Map() } = {}) => {
    const calledMethods = []
    const nodes = new Map([
      ['btn_title', {
        parentId: 'comp_btn',
        node: { id: 'btn_title', kind: 'text', name: 'Title', text: 'Submit', componentKey: 'title_key', children: [] },
      }],
      ['btn_subtitle', {
        parentId: 'comp_btn',
        node: { id: 'btn_subtitle', kind: 'text', name: 'Subtitle', text: 'Sub', componentKey: 'sub_key', children: [] },
      }],
      ['btn_bg', {
        parentId: 'comp_btn',
        node: { id: 'btn_bg', kind: 'rectangle', name: 'Background', componentKey: 'bg_key', children: [] },
      }],
      ['btn_photo', {
        parentId: 'comp_btn',
        node: {
          id: 'btn_photo', kind: 'rectangle', name: 'Photo', componentKey: 'photo_key', children: [],
          fills: [
            { kind: 'image', visible: true, image: 'asset://bottom-cover.png' },
            { kind: 'image', visible: true, image: 'asset://top-active.png' },
            { kind: 'image', visible: false, image: 'asset://top-hidden.png' },
          ],
        },
      }],
      ['btn_icon_slot', {
        parentId: 'comp_btn',
        node: {
          id: 'btn_icon_slot', kind: 'frame', name: 'IconSlot', componentKey: 'icon_slot_key', children: [],
          instance: { componentId: 'comp_icon_a', overrides: {}, propertyValues: {} },
        },
      }],
      ['icon_a_label', {
        parentId: 'comp_icon_a',
        node: { id: 'icon_a_label', kind: 'text', name: 'IconALabel', text: 'Icon A', componentKey: 'icon_a_label', children: [] },
      }],
      ['icon_b_label', {
        parentId: 'comp_icon_b',
        node: { id: 'icon_b_label', kind: 'text', name: 'IconBLabel', text: 'Icon B', componentKey: 'icon_b_label', children: [] },
      }],
      ...extraNodes,
    ])
    const components = new Map([
      ['comp_btn', {
        id: 'comp_btn',
        component: {
          disabledOverrides: [],
          properties: {
            prop_title: { name: 'Title', kind: 'text', targetKey: 'title_key', alsoTargets: ['sub_key'], defaultValue: 'Submit' },
            prop_icon: { name: 'Icon', kind: 'instance-swap', targetKey: 'icon_slot_key', defaultValue: 'comp_icon_a' },
          },
        },
        children: ['btn_title', 'btn_subtitle', 'btn_bg', 'btn_photo', 'btn_icon_slot'],
        template: {
          title_key: 'btn_title',
          sub_key: 'btn_subtitle',
          bg_key: 'btn_bg',
          photo_key: 'btn_photo',
          icon_slot_key: 'btn_icon_slot',
        },
      }],
      ['comp_icon_a', {
        id: 'comp_icon_a',
        component: { disabledOverrides: [] },
        children: ['icon_a_label'],
        template: { icon_a_label: 'icon_a_label' },
      }],
      ['comp_icon_b', {
        id: 'comp_icon_b',
        component: { disabledOverrides: [] },
        children: ['icon_b_label'],
        template: { icon_b_label: 'icon_b_label' },
      }],
      ...extraComponents,
    ])
    const operation = {
      target: { documentId: doc.id, session: 8 },
      listTools: () => ['design_document_get', 'design_node_get', 'design_component_get'].map(name => ({ name })),
      callTool: async (name, args) => {
        calledMethods.push(name)
        const base = { ok: true, documentId: doc.id, session: 8, revision: 12 }
        if (name === 'design_document_get') {
          return {
            ...base,
            result: {
              id: doc.id,
              designSystem: { sketchContainers: { nodeMetadata } },
            },
          }
        }
        if (name === 'design_node_get') {
          const id = args.params.id
          if (id === 'inst_btn') {
            return {
              ...base,
              result: {
                node: {
                  id: 'inst_btn', kind: 'frame', name: 'BtnInstance', instanceOrigin: null,
                  instance: { componentId: 'comp_btn', overrides, propertyValues },
                },
                parentId: 'page',
              },
            }
          }
          const found = nodes.get(id)
          return found ? { ...base, result: { node: found.node, parentId: found.parentId } } : { ok: false, error: { code: 'not_found' } }
        }
        if (name === 'design_component_get') {
          const comp = components.get(args.params.componentId)
          return comp ? { ...base, result: comp } : { ok: false, error: { code: 'not_found' } }
        }
        return { ok: false, error: { code: 'unsupported_method' } }
      },
    }
    return { facade: new SketchCompatibilityBackend({ connect: async () => operation }), calledMethods }
  }

  // 1. Combined repro: propertyValues (text + alsoTargets + instance-swap), instance-only styleRefs/bindings, top-down visible image fills, allowsOverrides:false
  const { facade, calledMethods } = buildFacade({
    propertyValues: { prop_title: 'Confirm Order', prop_icon: 'comp_icon_b' },
    overrides: {
      sub_key: { text: 'Explicit Subtitle Wins' },
      bg_key: {
        styleRefs: { fills: 'style_brand_fill' },
        bindings: { 'fills.0.color': 'var_brand_primary' },
      },
      photo_key: {
        fills: [
          { kind: 'image', visible: true, image: 'asset://override-bottom.png' },
          { kind: 'image', visible: true, image: 'asset://override-top.png' },
          { kind: 'image', visible: false, image: 'asset://override-top-hidden.png' },
        ],
      },
      'icon_slot_key/icon_b_label': { text: 'Swapped B Text' },
    },
    nodeMetadata: {
      comp_btn: { bindings: { sketchLayerFlags: JSON.stringify({ allowsOverrides: false }) } },
    },
  })

  const res = await facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'inst_btn', expectedSession: 8, expectedRevision: 12,
  })
  assert.equal(res.ok, true)
  assert.ok(calledMethods.includes('design_document_get'))
  const rows = res.result.rows

  // Text propertyValues populated on primary target
  const titleRow = rows.find(r => r.templateKey === 'title_key' && r.property === 'stringValue')
  assert.equal(titleRow.storedText, 'Confirm Order')
  assert.equal(titleRow.storedValue, 'Confirm Order')
  // Explicit override takes precedence over propertyValues (matching Rust expansion)
  const subRow = rows.find(r => r.templateKey === 'sub_key' && r.property === 'stringValue')
  assert.equal(subRow.storedText, 'Explicit Subtitle Wins')
  // Instance-swap via propertyValues resolves comp_icon_b and recurses into IconBLabel (dropping IconALabel)
  const slotRow = rows.find(r => r.templateKey === 'icon_slot_key' && r.property === 'symbolID')
  assert.equal(slotRow.sourceValue, 'comp_icon_a')
  assert.equal(slotRow.storedValue, 'comp_icon_b')
  assert.equal(rows.find(r => r.sourceLayerID === 'icon_a_label'), undefined)
  const iconBLabel = rows.find(r => r.templateKey === 'icon_slot_key/icon_b_label')
  assert.ok(iconBLabel)
  assert.equal(iconBLabel.sourceLayerID, 'icon_b_label')
  assert.equal(iconBLabel.storedText, 'Swapped B Text')
  // Instance-only styleRefs and bindings on unstyled master layer are reported
  const bgStyleRow = rows.find(r => r.templateKey === 'bg_key' && r.property === 'layerStyle')
  assert.deepEqual(bgStyleRow, {
    sourceLayerID: 'btn_bg',
    templateKey: 'bg_key',
    name: 'Background',
    property: 'layerStyle',
    styleField: 'fills',
    sourceValue: null,
    storedValue: 'style_brand_fill',
    editableInSource: false,
  })
  const bgBindingRow = rows.find(r => r.templateKey === 'bg_key' && r.property === 'colorVariable')
  assert.deepEqual(bgBindingRow, {
    sourceLayerID: 'btn_bg',
    templateKey: 'bg_key',
    name: 'Background',
    property: 'colorVariable',
    bindingPath: 'fills.0.color',
    sourceValue: null,
    storedValue: 'var_brand_primary',
    editableInSource: false,
  })
  // Top-down visible image fills selected on both source and instance override
  const photoRow = rows.find(r => r.templateKey === 'photo_key' && r.property === 'image')
  assert.equal(photoRow.sourceValue, 'asset://top-active.png')
  assert.equal(photoRow.storedValue, 'asset://override-top.png')
  // Root master allowsOverrides:false disables every row including nested swapped children
  assert.ok(rows.every(r => r.editableInSource === false))

  for (const sketchLayerFlags of ['malformed','null','{"allowsOverrides":"yes"}',false]) {
    const corrupted = buildFacade({ nodeMetadata: { comp_btn:{ bindings:{ sketchLayerFlags } } } })
    const check = await corrupted.facade.callTool('get_symbol_overrides', {
      targetDocumentID: doc.id, instanceID:'inst_btn', expectedSession:8, expectedRevision:12,
    })
    assert.equal(check.ok,true)
    assert.ok(check.result.rows.length && check.result.rows.every(row => !row.editableInSource))
  }

  // 2. Nested-only allowsOverrides:false only disables nested component rows while keeping outer rows editable
  const nestedLocked = buildFacade({
    propertyValues: { prop_icon: 'comp_icon_b' },
    nodeMetadata: {
      comp_icon_b: { bindings: { sketchLayerFlags: JSON.stringify({ allowsOverrides: false }) } },
    },
  })
  const nestedRes = await nestedLocked.facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'inst_btn', expectedSession: 8, expectedRevision: 12,
  })
  assert.equal(nestedRes.ok, true)
  assert.equal(nestedRes.result.rows.find(r => r.templateKey === 'title_key')?.editableInSource, true)
  assert.equal(nestedRes.result.rows.find(r => r.templateKey === 'icon_slot_key/icon_b_label')?.editableInSource, false)
})

test('#7432 get_document_info excludes protected/divider pages, forwards write scope for run_code, and reports visual bounds for rotated/flipped frames', async () => {
  const fullDoc = {
    id: doc.id,
    name: 'Overview 7432',
    nodeCount: 7,
    pages: [
      { id: 'page-1', name: 'Main Page', children: ['rot-frame', 'flip-frame', 'rot-sec'] },
      { id: 'page-div', name: '---', children: [] },
      { id: 'page-ext-lib', name: 'ExtLib', children: ['ext-master'] },
      { id: 'page-internal', name: 'Internal', children: ['int-frame'] },
      { id: 'page-aux', name: 'Symbols', children: ['aux-frame'] },
    ],
    nodes: {
      // 80x40 rotated 90° CW around (100, 100) -> visual box (60, 100), 40x80
      'rot-frame': { id: 'rot-frame', name: 'RotatedCard', kind: 'frame', transform: [0, 1, -1, 0, 100, 100], width: 80, height: 40, children: [] },
      // 80x40 horizontally flipped around x=100 -> visual box (20, 50), 80x40
      'flip-frame': { id: 'flip-frame', name: 'FlippedCard', kind: 'frame', transform: [-1, 0, 0, 1, 100, 50], width: 80, height: 40, children: [] },
      // Rotated section with nested child frame
      'rot-sec': { id: 'rot-sec', name: 'RotatedSection', kind: 'section', transform: [0, 1, -1, 0, 300, 10], width: 100, height: 60, children: ['nested-frame'] },
      'nested-frame': { id: 'nested-frame', name: 'NestedFrame', kind: 'frame', transform: [1, 0, 0, 1, 10, 20], width: 30, height: 15, children: [] },
      'ext-master': { id: 'ext-master', name: 'ExtLibMaster', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 50, height: 50, children: [] },
      'int-frame': { id: 'int-frame', name: 'InternalCanvasFrame', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 50, height: 50, children: [] },
      'aux-frame': { id: 'aux-frame', name: 'SymbolsAuxFrame', kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 50, height: 50, children: [] },
    },
    designSystem: {
      libraries: {
        lib1: { name: 'ExtLib', pageId: 'page-ext-lib', componentIds: ['ext-master'] },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: ['page-internal'] },
        sketchAuxiliaryPages: { 'page-aux': 'Symbols' },
      },
    },
  }

  // Write grant must NOT report run_code in unsupported.
  const writeFacade = new SketchCompatibilityBackend({
    connect: async () => native({ ...success, result: fullDoc }, [method, mutation], { documentId: doc.id, session: 5 }, 'write').backend,
  })
  assert.equal((await writeFacade.listTools()).some(t => t.name === 'run_code'), true)
  const writeInfo = await writeFacade.callTool('get_document_info', {})
  assert.equal(writeInfo.ok, true)
  assert.equal(writeInfo.result.unsupported.includes('run_code'), false)
  assert.deepEqual(writeInfo.result.pages.map(p => p.id), ['page-1'])

  const page = writeInfo.result.pages[0]
  assert.deepEqual(page.frames, [
    { id: 'rot-frame', name: 'RotatedCard', type: 'Frame', x: 60, y: 100, width: 40, height: 80 },
    { id: 'flip-frame', name: 'FlippedCard', type: 'Frame', x: 20, y: 50, width: 80, height: 40 },
    { id: 'nested-frame', name: 'NestedFrame', type: 'Frame', x: 265, y: 20, width: 15, height: 30, sectionID: 'rot-sec' },
  ])
  assert.deepEqual(page.sections, [
    { id: 'rot-sec', name: 'RotatedSection', type: 'Section', x: 240, y: 10, width: 60, height: 100 },
  ])

  // Read grant still lists run_code in unsupported.
  const readFacade = new SketchCompatibilityBackend({
    connect: async () => native({ ...success, result: fullDoc }, [method], { documentId: doc.id, session: 5 }, 'read').backend,
  })
  const readInfo = await readFacade.callTool('get_document_info', {})
  assert.equal(readInfo.ok, true)
  assert.equal(readInfo.result.unsupported.includes('run_code'), true)

  // Malformed designSystem metadata fails closed.
  const badMetaFacade = new SketchCompatibilityBackend({
    connect: async () => native({ ...success, result: { ...fullDoc, designSystem: { libraries: [] } } }).backend,
  })
  assert.equal((await badMetaFacade.callTool('get_document_info', {})).error.code, 'invalid_document_snapshot')
})

test('#7474 get_symbol_overrides blocks protected pages, honors nested group & color disable rules, filters non-color bindings, and fails closed on corrupt sketchOverrideProperties', async () => {
  const makeFixture = ({ nodeMetadata = {}, extraNodes = new Map(), instanceMeta = {} } = {}) => {
    const nodes = new Map([
      ['inst_main', {
        parentId: 'page_main',
        pageId: 'page_main',
        node: {
          id: 'inst_main', kind: 'frame', name: 'Main Instance', instanceOrigin: null,
          instance: { componentId: 'comp_card', overrides: {}, propertyValues: {} },
        },
      }],
      ['inst_corrupt', {
        parentId: 'page_main',
        pageId: 'page_main',
        node: {
          id: 'inst_corrupt', kind: 'frame', name: 'Corrupt Instance', instanceOrigin: null,
          instance: { componentId: 'comp_corrupt', overrides: {}, propertyValues: {} },
        },
      }],
      ['inst_lib', {
        parentId: 'page_lib',
        pageId: 'page_lib',
        node: {
          id: 'inst_lib', kind: 'frame', name: 'Lib Instance', instanceOrigin: null,
          instance: { componentId: 'comp_card', overrides: { txt_title: { text: 'Secret Lib Override' } }, propertyValues: {} },
        },
      }],
      ['inst_lib_nested_frame', {
        parentId: 'page_lib',
        node: { id: 'inst_lib_nested_frame', kind: 'frame', name: 'Lib Frame', children: ['inst_lib_deep'] },
      }],
      ['inst_lib_deep', {
        parentId: 'inst_lib_nested_frame',
        node: {
          id: 'inst_lib_deep', kind: 'frame', name: 'Deep Lib Instance', instanceOrigin: null,
          instance: { componentId: 'comp_card', overrides: { txt_title: { text: 'Secret Deep Override' } }, propertyValues: {} },
        },
      }],
      ['inst_hidden', {
        parentId: 'page_internal',
        pageId: 'page_internal',
        node: {
          id: 'inst_hidden', kind: 'frame', name: 'Hidden Instance', instanceOrigin: null,
          instance: { componentId: 'comp_card', overrides: { txt_title: { text: 'Secret Internal' } }, propertyValues: {} },
        },
      }],
      ['inst_aux', {
        parentId: 'page_aux',
        pageId: 'page_aux',
        node: {
          id: 'inst_aux', kind: 'frame', name: 'Aux Instance', instanceOrigin: null,
          instance: { componentId: 'comp_card', overrides: { txt_title: { text: 'Secret Aux' } }, propertyValues: {} },
        },
      }],
      ['inst_using_lib_comp', {
        parentId: 'page_main',
        pageId: 'page_main',
        node: {
          id: 'inst_using_lib_comp', kind: 'frame', name: 'Visible Instance Of Lib Master', instanceOrigin: null,
          instance: { componentId: 'comp_lib_master', overrides: { lib_txt: { text: 'Allowed Visible Override' } }, propertyValues: {} },
        },
      }],
      ['grp1', {
        parentId: 'comp_card',
        node: { id: 'grp1', kind: 'group', name: 'Group 1', componentKey: 'grp1', children: ['txt_title', 'txt_open', 'rect_tint'] },
      }],
      ['txt_title', {
        parentId: 'grp1',
        node: { id: 'txt_title', kind: 'text', name: 'Title', text: 'Default Title', componentKey: 'txt_title', children: [] },
      }],
      ['txt_open', {
        parentId: 'grp1',
        node: { id: 'txt_open', kind: 'text', name: 'Open', text: 'Default Open', componentKey: 'txt_open', children: [] },
      }],
      ['rect_tint', {
        parentId: 'grp1',
        node: {
          id: 'rect_tint', kind: 'rectangle', name: 'Tint', componentKey: 'rect_tint', children: [],
          bindings: { 'fills.0.color': 'var_tint' },
        },
      }],
      ['rect_bg', {
        parentId: 'comp_card',
        node: {
          id: 'rect_bg', kind: 'rectangle', name: 'Bg', componentKey: 'rect_bg', children: [],
          bindings: {
            'fills.0.color': 'var_fill_color',
            'fills.0.opacity': 'var_float_opacity',
            'strokes.0.width': 'var_float_stroke_w',
            'strokes.0.paint.opacity': 'var_float_stroke_op',
            'strokes.0.paint.color': 'var_stroke_color',
            'effects.0.color': 'var_shadow_color',
            'effects.0.radius': 'var_float_blur',
            'effects.0.glass.tintColor': 'var_glass_tint',
            'visible': 'var_bool_vis',
          },
        },
      }],
      ['txt_corrupt', {
        parentId: 'comp_corrupt',
        node: { id: 'txt_corrupt', kind: 'text', name: 'Corrupt', text: 'Corrupt Default', componentKey: 'txt_corrupt', children: [] },
      }],
      ['lib_txt', {
        parentId: 'comp_lib_master',
        node: { id: 'lib_txt', kind: 'text', name: 'Lib Text', text: 'Lib Default', componentKey: 'lib_txt', children: [] },
      }],
      ...extraNodes,
    ])
    for (const [id, meta] of Object.entries(instanceMeta)) {
      if (nodes.has(id)) nodes.set(id, { ...nodes.get(id), ...meta })
    }
    const components = new Map([
      ['comp_card', {
        id: 'comp_card',
        component: { disabledOverrides: [] },
        children: ['grp1', 'rect_bg'],
        template: {
          grp1: 'grp1',
          txt_title: 'txt_title',
          txt_open: 'txt_open',
          rect_tint: 'rect_tint',
          rect_bg: 'rect_bg',
        },
      }],
      ['comp_corrupt', {
        id: 'comp_corrupt',
        component: { disabledOverrides: [] },
        children: ['txt_corrupt'],
        template: { txt_corrupt: 'txt_corrupt' },
      }],
      ['comp_lib_master', {
        id: 'comp_lib_master',
        component: { disabledOverrides: [] },
        children: ['lib_txt'],
        template: { lib_txt: 'lib_txt' },
      }],
    ])
    const operation = {
      target: { documentId: doc.id, session: 9 },
      listTools: () => ['design_document_get', 'design_node_get', 'design_component_get'].map(name => ({ name })),
      callTool: async (name, args) => {
        const base = { ok: true, documentId: doc.id, session: 9, revision: 15 }
        if (name === 'design_document_get') {
          return {
            ...base,
            result: {
              id: doc.id,
              pages: [
                { id: 'page_main', name: 'Main', children: ['inst_main', 'inst_corrupt', 'inst_using_lib_comp'] },
                { id: 'page_lib', name: 'External Library', children: ['inst_lib', 'inst_lib_nested_frame', 'comp_lib_master'] },
                { id: 'page_internal', name: 'Internal', children: ['inst_hidden'] },
                { id: 'page_aux', name: 'Auxiliary', children: ['inst_aux'] },
              ],
              designSystem: {
                libraries: {
                  kit: { name: 'External Kit', pageId: 'page_lib', componentIds: ['comp_lib_master'] },
                },
                sketchContainers: {
                  figDocument: { source: 'figma', internalPages: ['page_internal'] },
                  sketchAuxiliaryPages: { page_aux: 'Auxiliary' },
                  nodeMetadata,
                },
              },
            },
          }
        }
        if (name === 'design_node_get') {
          const found = nodes.get(args.params.id)
          return found ? { ...base, result: found } : { ok: false, error: { code: 'not_found' } }
        }
        if (name === 'design_component_get') {
          const comp = components.get(args.params.componentId)
          return comp ? { ...base, result: comp } : { ok: false, error: { code: 'not_found' } }
        }
        return { ok: false, error: { code: 'unsupported_method' } }
      },
    }
    return new SketchCompatibilityBackend({ connect: async () => operation })
  }

  const facade = makeFixture({
    nodeMetadata: {
      comp_card: {
        bindings: {
          sketchOverrideProperties: JSON.stringify([
            { overrideName: 'grp1/txt_title_stringValue', canOverride: false },
            { overrideName: 'grp1/rect_tint_tintColor', canOverride: false },
            { overrideName: 'rect_bg_fillColor', canOverride: false },
          ]),
        },
      },
      comp_corrupt: {
        bindings: {
          sketchOverrideProperties: '{corrupt-json',
        },
      },
    },
  })

  // 1. Protected pages (external library, nested inside library frame without pageId, Figma internal, Sketch aux) are rejected.
  for (const protectedInstance of ['inst_lib', 'inst_lib_deep', 'inst_hidden', 'inst_aux']) {
    const blocked = await facade.callTool('get_symbol_overrides', {
      targetDocumentID: doc.id, instanceID: protectedInstance, expectedSession: 9, expectedRevision: 15,
    })
    assert.equal(blocked.ok, false, `${protectedInstance} must be rejected`)
    assert.equal(blocked.error.code, 'not_found')
  }

  // Visible-page instance instantiating a master stored on a library page still works.
  for (const depth of [1, 65]) {
    const extraNodes = new Map()
    for (let i = 1; i <= depth; i++) {
      extraNodes.set('n' + i, { parentId: i === 1 ? 'missing' : 'n' + (i - 1), node: { id: 'n' + i, kind: 'group', children: [] } })
    }
    const deep = makeFixture({ extraNodes, instanceMeta: { inst_main: { pageId: undefined, parentId: 'n' + depth } } })
    const blocked = await deep.callTool('get_symbol_overrides', {
      targetDocumentID: doc.id, instanceID: 'inst_main', expectedSession: 9, expectedRevision: 15,
    })
    assert.equal(blocked.error?.code, 'not_found')
  }
  const visibleOfLib = await facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'inst_using_lib_comp', expectedSession: 9, expectedRevision: 15,
  })
  assert.equal(visibleOfLib.ok, true)
  assert.equal(visibleOfLib.result.rows.find(r => r.sourceLayerID === 'lib_txt')?.storedText, 'Allowed Visible Override')

  // 2. Nested group container path disable rules, fillColor/tintColor disable rules, and strict color binding classification.
  const mainRes = await facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'inst_main', expectedSession: 9, expectedRevision: 15,
  })
  assert.equal(mainRes.ok, true)
  const mainRows = mainRes.result.rows
  assert.equal(mainRows.find(r => r.sourceLayerID === 'txt_title' && r.property === 'stringValue')?.editableInSource, false)
  assert.equal(mainRows.find(r => r.sourceLayerID === 'txt_open' && r.property === 'stringValue')?.editableInSource, true)
  assert.equal(mainRows.find(r => r.sourceLayerID === 'rect_tint' && r.property === 'colorVariable')?.editableInSource, false)

  const bgColorRows = mainRows.filter(r => r.sourceLayerID === 'rect_bg' && r.property === 'colorVariable')
  assert.deepEqual(
    bgColorRows.map(r => r.bindingPath).sort(),
    ['effects.0.color', 'effects.0.glass.tintColor', 'fills.0.color', 'strokes.0.paint.color'],
  )
  assert.equal(bgColorRows.find(r => r.bindingPath === 'fills.0.color')?.editableInSource, false)

  // 3. Corrupt sketchOverrideProperties JSON fails closed (editableInSource: false).
  const corruptRes = await facade.callTool('get_symbol_overrides', {
    targetDocumentID: doc.id, instanceID: 'inst_corrupt', expectedSession: 9, expectedRevision: 15,
  })
  assert.equal(corruptRes.ok, true)
  assert.equal(corruptRes.result.rows.length, 1)
  assert.equal(corruptRes.result.rows[0].sourceLayerID, 'txt_corrupt')
  assert.equal(corruptRes.result.rows[0].editableInSource, false)

  // Also test malformed non-array / malformed entry shape in sketchOverrideProperties.
  for (const badPayload of ['{}', JSON.stringify([{ overrideName: 123, canOverride: false }])]) {
    const badFacade = makeFixture({
      nodeMetadata: { comp_corrupt: { bindings: { sketchOverrideProperties: badPayload } } },
    })
    const badRes = await badFacade.callTool('get_symbol_overrides', {
      targetDocumentID: doc.id, instanceID: 'inst_corrupt', expectedSession: 9, expectedRevision: 15,
    })
    assert.equal(badRes.ok, true)
    assert.equal(badRes.result.rows[0].editableInSource, false)
  }
})

test('#7645 internal pages, bounded string versions and grid maximums',async()=>{
  const fixture=structuredClone(doc)
  const load=()=>new SketchCompatibilityBackend({connect:async()=>native({...success,result:fixture}).backend})
  fixture.designSystem={libraries:{kit:{version:'2.3.1',name:'Kit'}}}
  fixture.pages.push({id:'internal',name:'Internal',internalOnly:true,children:['private']})
  fixture.nodes.private={id:'private',name:'Hidden',kind:'rectangle',children:[]}
  fixture.nodeCount++
  fixture.nodes.frame.layout={mode:'grid',columns:1,gap:0,padding:[0,0,0,0],gridColumns:[{mode:'flex',min:5,max:64,value:2}]}
  const result=await load().callTool('get_layer_tree_summary',{})
  assert.equal(result.ok,true)
  assert.doesNotMatch(result.result.text,/Hidden|Internal/)
  assert.match(result.result.text,/2fr.*64px/)
  assert.equal((await load().callTool('get_libraries',{})).result.libraries[0].version,'2.3.1')
  for (const kind of [undefined,'frame\nInjected']) {
    fixture.nodes.frame.kind=kind
    assert.equal((await load().callTool('get_layer_tree_summary',{})).ok,false)
  }
})

test('library inventory covers both native catalogues and rejects incomplete or conflicting snapshots', async () => {
  const read = patch => new SketchCompatibilityBackend({
    connect: async () => native({ ...success, result: { ...doc, ...patch } }).backend,
  }).callTool('get_libraries', {})
  const libraries = { first: { name: 'First', pageId: 'lib' } }
  const result = await read({ libraries, designSystem: { libraries: { ...libraries, second: { name: 'Second' } } } })
  assert.deepEqual(result.result.libraries.map(row => row.id), ['first', 'second'])
  for (const patch of [{ libraries, name: undefined }, { libraries: [] },
    { libraries, designSystem: { libraries: { first: { name: 'Conflicting' } } } }]) {
    assert.equal((await read(patch)).error?.code, 'invalid_document_snapshot')
  }
})

async function readLocalAssets(kind, snapshot) {
  const reads = ['component.list', 'style.list'].map(name => ({ ...method, name }))
  const { backend } = native({ ...success, result: { id: doc.id, ...snapshot } }, [method, ...reads])
  return new SketchCompatibilityBackend({ connect: async () => backend }).callTool('get_design_assets', { kind })
}

test('local assets exclude internal pages, external component descendants and inherited node keys', async () => {
  const symbol = id => ({ id, name: id, kind: 'frame', component: {} })
  const template = id => ({ id, name: id, kind: 'frame', sketchTemplate: true })
  const nodes = { local: symbol('local'), hidden: symbol('hidden'), template: template('template'),
    set: { id: 'set', componentSet: true, children: ['variant'] }, variant: symbol('variant') }
  const snapshot = {
    nodes, nodeCount: Object.keys(nodes).length,
    designSystem: { libraries: { kit: { componentIds: ['set'] } } },
    pages: [{ id: 'page', children: ['set', 'local', 'variant'] },
      { id: 'internal', internalOnly: true, children: ['hidden', 'template'] }],
  }
  assert.deepEqual((await readLocalAssets('symbol', snapshot)).result.items, [{ id: 'local', name: 'local' }])
  assert.deepEqual((await readLocalAssets('frame-template', snapshot)).result.items, [])
  assert.deepEqual((await readLocalAssets('frame-template', { ...snapshot, designSystem: undefined })).result.items, [])
  const bad = await readLocalAssets('symbol', { ...snapshot, pages: [{ id: 'p', children: ['toString'] }] })
  assert.equal(bad.error?.code, 'invalid_assets_snapshot')
})

test('missing style collections are empty, foreign UUIDs ignore case and corrupt swatch receipts fail closed', async () => {
  const absent = await readLocalAssets('layer-style', { designSystem: { collections: {}, variables: {} } })
  assert.deepEqual(absent.result?.items, [])
  const a = 'aabbccdd-1111-2222-3333-444455556666'
  const b = '11223344-aaaa-bbbb-cccc-ddddeeeeffff'
  const styles = Object.fromEntries([a, b, 'alias', 'local'].map(name => [name, { name, kind: 'paint' }]))
  const sketchContainers = {
    foreignLayerStyles: [{ localSharedStyle: { do_objectID: a.toUpperCase() } }],
    sharedStyleIds: { [a]: 'alias' }, sketchInstalledStyles: { [b.toUpperCase()]: 'library' },
  }
  const result = await readLocalAssets('layer-style', { designSystem: { styles, sketchContainers } })
  assert.deepEqual(result.result.items, [{ id: 'local', name: 'local' }])
  for (const entry of [null, 'broken', { localSwatch: { do_objectID: 123 } }]) {
    const reply = await readLocalAssets('color-swatch', { designSystem: { variables: {},
      sketchContainers: { sketchSwatchVariables: {}, foreignSwatches: [entry] } } })
    assert.equal(reply.error?.code, 'invalid_assets_snapshot')
  }
})

test('overview reconciles unmounted trees without disclosing archived layers or accepting incomplete snapshots', async () => {
  const read = async nodes => {
    const result = { ...doc, nodeCount: 1 + Object.keys(nodes).length, nodes: { ...doc.nodes, ...nodes } }
    const { backend } = native({ ...success, result })
    return new SketchCompatibilityBackend({ connect: async () => backend }).callTool('get_document_info', {})
  }
  const hidden = { ...doc.nodes.frame, id: 'hidden', name: 'Archived', component: {}, children: ['c'] }
  const child = { ...doc.nodes.frame, id: 'c' }
  const answer = await read({ hidden, c: child })
  assert.equal(answer.ok, true)
  assert.equal(answer.result.pages[0].layerCount, 1)
  assert.doesNotMatch(JSON.stringify(answer), /Archived/)
  for (const nodes of [{ hidden }, { hidden, c: { ...child, children: ['hidden'] } }, { wrong: child }]) {
    assert.equal((await read(nodes)).error?.code, 'invalid_document_snapshot')
  }
})

test('run_code checks an optional revision before dispatch and pins the verified revision on execution', async () => {
  const { backend, requests } = native(success, [method], { documentId: doc.id, session: 5 }, 'write')
  const facade = new SketchCompatibilityBackend({ connect: async () => backend })
  assert.ok((await facade.listTools()).find(t => t.name === 'run_code').inputSchema.properties.expectedRevision)
  const run = expectedRevision => facade.callTool('run_code', { code: 'return 1', expectedRevision })
  for (const invalid of [-1, null, 0.5]) assert.equal((await run(invalid)).error.code, 'invalid_params')
  assert.equal(requests.length, 0)
  assert.equal((await run(8)).error.code, 'revision_mismatch')
  assert.equal(requests.some(r => r.method === 'sketch.run'), false)
  assert.equal((await run(9)).ok, true)
  assert.equal(requests.at(-1).method, 'sketch.run')
  assert.equal(requests.at(-1).expectedRevision, 9)
})
