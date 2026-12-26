import { encodeRgbaPng } from '../src/figma-png-codec.mjs'
import { crc32 } from './png-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { DesignMcpServer, PROTOCOL_VERSION } from '../src/server.mjs'
import { FIGMA_MCP_GAPS, FIGMA_MCP_TOOLS, FigmaFacade, spokenNodeId } from '../src/figma-facade.mjs'
import { FIGMA_COMPATIBILITY_TOOLS } from '../src/figma-weave-tools.mjs'
import {
  FIGMA_REMOTE_DOC, REMOTE_FIGMA_GAPS, REMOTE_FIGMA_TOOL_NAMES, REMOTE_FIGMA_TOOLS,
  UNSUPPORTED_REMOTE_CAPABILITY, UPLOAD_ASSET_BYTES, UPLOAD_ASSET_DATA_URL_MAX_LENGTH,
  UPLOAD_BATCH_ENCODED_BYTES, remoteToolArgumentsProblem,
} from '../src/figma-remote-tools.mjs'
import { HTTP_MAX_BODY_BYTES } from '../src/figma-http.mjs'

const METHODS = [
  'document.get', 'page.list', 'node.find', 'node.get', 'selection.get', 'context.get', 'code.export',
  'preview.capture', 'variable.list', 'style.list', 'vector.export', 'batch.apply', 'workspace.open',
  'workspace.importCopy', 'collection.list', 'review.list', 'svg.import', 'node.create', 'component.list', 'component.get',
]

/** Deterministic Design API substitute. Methods named in `mutate` require the
 * current expectedRevision and increment it after a successful commit, which
 * is the real editor contract. A constant revision cannot hide a second write
 * that still carries the first fence. `splitAfterFirstLeaf` reports the
 * incremented revision and then advances once more, so a later per-item write
 * conflicts while the first item stays committed. `divergeAfterRead` advances
 * after document.get without telling the caller, so the following write
 * conflicts before any asset commit. */
function facade(handlers = {}, { scope = 'write', methods = METHODS, revision = 4, mutate = [], localSessionId, splitAfterFirstLeaf = false, divergeAfterRead = false } = {}) {
  const calls = []
  const commits = []
  let current = revision
  const increment = new Set(mutate)
  const execute = async request => {
    calls.push(request)
    const handler = handlers[request.method]
    if (!handler) return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: current, error: { code: 'missing', message: request.method } }
    if (increment.has(request.method) && request.expectedRevision !== current)
      return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: current, error: { code: 'revision_conflict', message: `${request.method} expected ${request.expectedRevision}, actual ${current}` } }
    const result = await handler(request)
    if (result?.__fail) return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: current, error: result.__fail }
    if (increment.has(request.method)) {
      current += 1
      commits.push({ method: request.method, revision: current })
      if (splitAfterFirstLeaf && request.method !== 'batch.apply' && commits.length === 1) {
        const reported = current
        current += 1
        return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: reported, result }
      }
    }
    if (divergeAfterRead && request.method === 'document.get') {
      const reported = current
      current += 1
      return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: reported, result }
    }
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: current, result }
  }
  return {
    calls, commits,
    get revision() { return current },
    api: new FigmaFacade({
      execute, scope, localSessionId,
      methods: methods.map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
      target: { documentId: 'doc-1', session: 3 },
    }),
  }
}

const batchUploadResult = request => ({
  operations: request.params.operations.map(operation => ({
    method: operation.method,
    result: operation.method === 'svg.import'
      ? { rootIds: [`svg-root-${operation.params.name}`], warnings: operation.params.name === 'icon' ? ['foreign SVG approximation'] : [] }
      : { id: `image-${operation.params.width}x${operation.params.height}`, patch: operation.params.patch },
  })),
})

const ok = response => { assert.equal(response.ok, true, JSON.stringify(response.error)); return response }
const pngDataUrl = (width, height) => {
  // Use a complete image for ordinary uploads. Exercise the dimension guard
  // with a valid IHDR checksum without allocating the oversized raster.
  const small = width > 0 && height > 0 && width <= 64 && height <= 64
  const bytes = small ? encodeRgbaPng(width, height, Buffer.alloc(width * height * 4))
    : encodeRgbaPng(1, 1, Buffer.alloc(4)).subarray(0, 33)
  if (!small) {
    bytes.writeUInt32BE(width, 16)
    bytes.writeUInt32BE(height, 20)
    bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29)
  }
  return `data:image/png;base64,${bytes.toString('base64')}`
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'

test('the remote catalog is listed with Figma names, schemas, and dedicated gap rows', () => {
  const { api } = facade()
  const tools = new Map(api.listTools().map(entry => [entry.name, entry]))
  for (const name of REMOTE_FIGMA_TOOL_NAMES) assert.ok(tools.has(name), name)
  assert.equal(REMOTE_FIGMA_TOOLS.length, 21)
  assert.equal(REMOTE_FIGMA_TOOL_NAMES.size, 21)
  assert.equal(FIGMA_MCP_TOOLS.length, 8)
  assert.equal(new Set([...FIGMA_MCP_TOOLS, ...FIGMA_COMPATIBILITY_TOOLS, ...REMOTE_FIGMA_TOOLS].map(entry => entry.name)).size,
    FIGMA_MCP_TOOLS.length + FIGMA_COMPATIBILITY_TOOLS.length + REMOTE_FIGMA_TOOLS.length)
  for (const entry of REMOTE_FIGMA_TOOLS) for (const key of entry.inputSchema.required ?? [])
    assert.ok(entry.inputSchema.properties[key], `${entry.name} requires undeclared ${key}`)
  assert.ok(REMOTE_FIGMA_GAPS.every(gap => ['local', 'unsupported'].includes(gap.status)))
  for (const id of ['whoami', 'create_new_file', 'upload_assets', 'get_comments', 'get_libraries', 'search_design_system', 'get_context_for_code_connect', 'export_video', 'generative_plugins', 'shaders'])
    assert.ok(FIGMA_MCP_GAPS.some(gap => gap.id === id), id)
  assert.equal(FIGMA_MCP_GAPS.find(gap => gap.id === 'whoami').status, 'local')
  assert.equal(FIGMA_MCP_GAPS.find(gap => gap.id === 'upload_assets').status, 'local')
  assert.equal(FIGMA_MCP_GAPS.find(gap => gap.id === 'export_video').status, 'unsupported')
  const create = tools.get('create_new_file')
  assert.deepEqual(create.inputSchema.required, ['editorType', 'fileName', 'planKey'])
  assert.deepEqual(create.inputSchema.properties.editorType.enum, ['design', 'figjam', 'slides', 'figmake'])
  assert.equal(create.inputSchema.properties.fileName.maxLength, 200)
  assert.equal(create.annotations.readOnlyHint, false)
  const comments = tools.get('get_comments')
  assert.deepEqual(comments.inputSchema.required, ['fileKey'])
  assert.equal(comments.inputSchema.properties.limit.maximum, 100)
  const search = tools.get('search_design_system')
  assert.deepEqual(search.inputSchema.required, ['fileKey', 'queries'])
  assert.deepEqual(search.inputSchema.properties.queries.items.properties.entity.enum, ['component', 'variable', 'style'])
  const context = tools.get('get_context_for_code_connect')
  assert.deepEqual(context.inputSchema.required, ['fileKey', 'nodeId'])
  const video = tools.get('export_video')
  assert.equal(video.inputSchema.properties.fps.minimum, 5)
  assert.equal(video.inputSchema.properties.fps.maximum, 60)
  assert.deepEqual(video.inputSchema.properties.quality.enum, ['low', 'medium', 'high'])
  assert.deepEqual(video.inputSchema.properties.constraint.properties.type.enum, ['SCALE', 'WIDTH', 'HEIGHT'])
  assert.equal(video.inputSchema.properties.ttlSeconds.minimum, 30)
  assert.equal(video.inputSchema.properties.ttlSeconds.maximum, 604800)
  const upload = tools.get('upload_assets')
  assert.equal(upload.inputSchema.properties.assets.maxItems, 60)
  assert.equal(upload.inputSchema.properties.assets.items.properties.dataUrl.maxLength, UPLOAD_ASSET_DATA_URL_MAX_LENGTH)
  assert.equal(upload.inputSchema.properties.assets.items.properties.content.maxLength, UPLOAD_ASSET_BYTES)
  assert.ok(UPLOAD_ASSET_DATA_URL_MAX_LENGTH < HTTP_MAX_BODY_BYTES)
  assert.ok(UPLOAD_BATCH_ENCODED_BYTES < HTTP_MAX_BODY_BYTES)
  const illustration = tools.get('generate_vector_illustration')
  assert.equal(illustration.inputSchema.properties.width.minimum, 16)
  assert.equal(illustration.inputSchema.properties.width.maximum, 2048)
  assert.deepEqual(illustration.inputSchema.properties.kind.enum, ['icon', 'illustration'])
  const plugin = tools.get('update_generative_plugin')
  assert.deepEqual(plugin.inputSchema.properties.files.items.properties.path.enum, ['code.ts', 'ui.html'])
  assert.deepEqual(plugin.inputSchema.required, ['id', 'commitMessage'])
  const shader = tools.get('update_shader')
  assert.deepEqual(shader.inputSchema.properties.files.items.properties.path.enum, ['main.ts'])
  assert.deepEqual(shader.inputSchema.required, ['id', 'kind', 'commitMessage'])
  assert.deepEqual(tools.get('create_shader').inputSchema.required, ['name', 'description', 'planKey', 'kind'])
  assert.equal(tools.get('get_generative_plugin').inputSchema.properties.version.pattern, '^[0-9a-f]{40}$')
})

test('a read-only session lists only read remote tools and refuses write calls first', async () => {
  const { api, calls } = facade({}, { scope: 'read' })
  const names = api.listTools().map(entry => entry.name)
  for (const name of ['whoami', 'get_comments', 'get_libraries', 'search_design_system', 'get_context_for_code_connect', 'export_video', 'list_generative_plugins', 'get_generative_plugin', 'list_file_shaders'])
    assert.ok(names.includes(name), name)
  for (const name of ['create_new_file', 'upload_assets', 'generate_figma_design', 'generate_diagram', 'generate_image', 'generate_vector_illustration', 'html_to_figma', 'send_code_to_figma', 'create_generative_plugin', 'update_generative_plugin', 'create_shader', 'update_shader'])
    assert.equal(names.includes(name), false, name)
  assert.equal((await api.callTool('create_new_file', { editorType: 'design', fileName: 'Page', planKey: 'local::0', rootHandle: 'root' })).error.code, 'read_only')
  assert.equal((await api.callTool('upload_assets', { fileKey: 'f' })).error.code, 'read_only')
  assert.equal((await api.callTool('generate_image', { prompt: 'cat' })).error.code, 'read_only')
  assert.equal((await api.callTool('update_shader', { id: 's', kind: 'effect', commitMessage: 'm' })).error.code, 'read_only')
  assert.equal(calls.length, 0)
})

test('every remote tool rejects unknown and malformed arguments before any backend call', async () => {
  const { api, calls } = facade()
  assert.equal(remoteToolArgumentsProblem('export_video', { fileKey: 'f', fps: 61 }), 'fps must be at most 60')
  assert.equal(remoteToolArgumentsProblem('export_video', { fileKey: 'f', quality: 'ultra' }), 'quality must be one of low, medium, high')
  assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: 'abc' }), 'version must be at least 40 characters')
  assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: 'z'.repeat(40) }), 'version has an invalid format')
  assert.equal(remoteToolArgumentsProblem('update_shader', { id: 's', kind: 'solid', commitMessage: 'm' }), 'kind must be one of effect, fill')
  assert.equal(remoteToolArgumentsProblem('search_design_system', { fileKey: 'f', queries: [{ entity: 'component', query: '' }] }), 'queries[0].query must be at least 1 characters')
  assert.equal(remoteToolArgumentsProblem('create_new_file', { editorType: 'design', fileName: 'F' }), 'planKey is required')
  assert.equal(remoteToolArgumentsProblem('whoami', { extra: 1 }), 'Unknown arguments: extra')
  assert.equal(remoteToolArgumentsProblem('upload_assets', { fileKey: 'f', assets: [{ content: SVG, dataUrl: pngDataUrl(1, 1) }] }), null)
  assert.equal((await api.callTool('whoami', { extra: 1 })).error.code, 'invalid_params')
  assert.equal((await api.callTool('create_new_file', { editorType: 'design', fileName: 'F' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('upload_assets', { fileKey: 'f', assets: [] })).error.code, 'invalid_params')
  for (const name of REMOTE_FIGMA_TOOL_NAMES) {
    const response = await api.callTool(name, { extra: 1 })
    assert.equal(response.ok, false, name)
    assert.equal(response.error.code, 'invalid_params', name)
    assert.match(response.error.message, /Unknown arguments: extra/, name)
  }
  assert.equal(calls.length, 0)
})

test('pattern validation stays exact across repeated calls with cached patterns', () => {
  const version = '0123456789abcdef0123456789abcdef01234567'
  for (let round = 0; round < 5; round++) {
    assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version }), null)
    assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: 'G'.repeat(40) }), 'version has an invalid format')
    assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: 'abc' }), 'version must be at least 40 characters')
    assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: 40 }), 'version must be a string')
    assert.equal(remoteToolArgumentsProblem('get_generative_plugin', { id: 'p', version: `${'A'.repeat(39)}!` }), 'version has an invalid format')
    assert.equal(remoteToolArgumentsProblem('create_new_file', { editorType: 'design', fileName: 'F', planKey: 'local::0', mutationId: 'ok_id-1' }), null)
    assert.equal(remoteToolArgumentsProblem('create_new_file', { editorType: 'design', fileName: 'F', planKey: 'local::0', mutationId: '../bad' }), 'mutationId has an invalid format')
    assert.equal(remoteToolArgumentsProblem('upload_assets', { fileKey: 'f', assets: [{ dataUrl: 'data:image/png;base64,not base64!' }] }), 'assets[0].dataUrl has an invalid format')
  }
})

test('the sessionId assertion is checked before any remote handler runs', async () => {
  const { api, calls } = facade({ 'document.get': () => ({ name: 'Doc' }) }, { methods: ['document.get'] })
  const denied = await api.callTool('whoami', { sessionId: 'another-session' })
  assert.equal(denied.error.code, 'invalid_local_session')
  assert.equal(calls.length, 0)
  const { api: bound, calls: boundCalls } = facade({ 'document.get': () => ({}) }, { methods: ['document.get'], localSessionId: 'desktop-grant-1' })
  for (const name of REMOTE_FIGMA_TOOL_NAMES)
    assert.equal((await bound.callTool(name, { sessionId: 'wrong-grant' })).error.code, 'invalid_local_session', name)
  assert.equal(boundCalls.length, 0)
  const accepted = await bound.callTool('whoami', { sessionId: 'desktop-grant-1' })
  assert.equal(accepted.ok, true)
  assert.deepEqual(boundCalls.map(call => call.method), ['document.get'])
})

test('whoami returns a local application identity, not a Figma account', async () => {
  const { api, calls } = facade({ 'document.get': () => ({ name: 'Local board' }) })
  const response = ok(await api.callTool('whoami', {}))
  assert.equal(response.result.format, 'futureox.local-identity.v1')
  assert.equal(response.result.handle, 'futureox-local')
  assert.equal(response.result.email, null)
  assert.equal(response.result.seat, 'owner')
  assert.deepEqual(response.result.plans.map(plan => plan.key), ['local::0'])
  assert.equal(response.result.document.name, 'Local board')
  assert.match(response.result.note, /not a Figma account/)
  assert.deepEqual(calls.map(call => call.method), ['document.get'])
  const { api: bare } = facade({}, { methods: [] })
  const fallback = ok(await bare.callTool('whoami', {}))
  assert.equal(fallback.result.email, null)
  assert.equal(fallback.result.document, null)
})

test('create_new_file saves a blank local design through workspace.importCopy', async () => {
  const { api, calls } = facade({
    'document.get': () => ({}),
    'workspace.importCopy': request => ({ documentHandle: 'handle-new', name: 'Homepage', storageRevision: 1, mutationId: request.params.mutationId }),
  })
  const response = ok(await api.callTool('create_new_file', {
    editorType: 'design', fileName: 'Homepage', planKey: 'local::0', rootHandle: 'root-1', mutationId: 'new-file-1',
  }))
  assert.equal(response.result.documentHandle, 'handle-new')
  assert.equal(response.result.opened, false)
  assert.equal(response.result.editorType, 'design')
  assert.match(response.result.note, /No Figma cloud file/)
  const importCall = calls.find(call => call.method === 'workspace.importCopy')
  assert.equal(importCall.params.rootHandle, 'root-1')
  assert.equal(importCall.params.format, 'native-json')
  assert.equal(importCall.params.mutationId, 'new-file-1')
  assert.equal(importCall.expectedRevision, 4)
  const document = JSON.parse(importCall.params.content)
  assert.equal(document.name, 'Homepage')
  assert.equal(document.nodes && Object.keys(document.nodes).length, 0)
  assert.equal(document.pages.length, 1)
  assert.deepEqual(document.pages[0].children, [])
})

test('create_new_file refuses non-design editor types and missing workspace grants', async () => {
  const { api, calls } = facade({
    'document.get': () => ({}),
    'workspace.importCopy': () => ({ documentHandle: 'never' }),
  })
  assert.equal((await api.callTool('create_new_file', { editorType: 'figjam', fileName: 'Board', planKey: 'local::0', rootHandle: 'root-1' })).error.code, 'unsupported_editor_type')
  assert.equal((await api.callTool('create_new_file', { editorType: 'slides', fileName: 'Deck', planKey: 'local::0', rootHandle: 'root-1' })).error.code, 'unsupported_editor_type')
  assert.equal((await api.callTool('create_new_file', { editorType: 'design', fileName: 'Page', planKey: 'local::0' })).error.code, 'workspace_grant_required')
  assert.equal(calls.length, 0)
  const missing = facade({ 'document.get': () => ({}) }, { methods: METHODS.filter(name => name !== 'workspace.importCopy') }).api
  assert.equal((await missing.callTool('create_new_file', { editorType: 'design', fileName: 'Page', planKey: 'local::0', rootHandle: 'root-1' })).error.code, 'create_file_unavailable')
})

test('get_comments maps local reviews to bounded comment threads', async () => {
  const review = {
    id: 'review-1', pageId: 'page-1', nodeId: 'card', nextOffset: null,
    position: { x: 10, y: 20 }, kind: 'comment', resolved: false,
    messages: [
      { id: 'm1', author: 'Automation', text: 'Check spacing', createdAt: 100 },
      { id: 'm2', author: 'Automation', text: 'Fixed', createdAt: 200 },
    ],
  }
  const { api } = facade({
    'review.list': request => ({ items: [review], total: 1, nextOffset: null, offset: request.params.offset, limit: request.params.limit }),
  })
  const response = ok(await api.callTool('get_comments', { fileKey: 'figma', pageId: 'page-1' }))
  assert.equal(response.result.format, 'futureox.local-comments.v1')
  assert.equal(response.result.total, 1)
  assert.equal(response.result.nextOffset, null)
  const comment = response.result.comments[0]
  assert.equal(comment.id, 'review-1')
  assert.equal(comment.message, 'Check spacing')
  assert.equal(comment.nodeId, 'card')
  assert.deepEqual(comment.position, { x: 10, y: 20 })
  assert.deepEqual(comment.replies.map(reply => reply.message), ['Fixed'])
  assert.match(response.result.note, /No Figma feedback/)
})

test('get_comments applies resolved, node, and thread filters across bounded local reviews', async () => {
  const reviews = [
    { id: 'a', pageId: 'page-1', position: { x: 0, y: 0 }, kind: 'comment', resolved: false, messages: [{ id: '1', author: 'A', text: 'a', createdAt: 1 }] },
    { id: 'b', pageId: 'page-1', nodeId: 'card', position: { x: 0, y: 0 }, kind: 'comment', resolved: true, messages: [{ id: '2', author: 'A', text: 'b', createdAt: 2 }] },
    { id: 'c', pageId: 'page-1', position: { x: 0, y: 0 }, kind: 'annotation', resolved: false, messages: [{ id: '3', author: 'A', text: 'c', createdAt: 3 }] },
  ]
  const { api } = facade({
    'review.list': request => {
      const start = request.params.offset
      return { items: reviews.slice(start, start + request.params.limit), total: reviews.length, nextOffset: start + request.params.limit < reviews.length ? start + request.params.limit : null }
    },
  })
  const resolved = ok(await api.callTool('get_comments', { fileKey: 'f', resolved: true }))
  assert.deepEqual(resolved.result.comments.map(comment => comment.id), ['b'])
  assert.equal(resolved.result.total, 1)
  assert.equal(resolved.result.resolvedFilterApplied, true)
  const node = ok(await api.callTool('get_comments', { fileKey: 'f', nodeId: 'card' }))
  assert.deepEqual(node.result.comments.map(comment => comment.id), ['b'])
  const thread = ok(await api.callTool('get_comments', { fileKey: 'f', threadId: 'c' }))
  assert.deepEqual(thread.result.comments.map(comment => comment.kind), ['annotation'])
  assert.equal((await api.callTool('get_comments', { fileKey: 'f', author: 'Someone' })).error.code, 'unsupported_filter')
  assert.equal((await api.callTool('get_comments', { fileKey: 'f', limit: 101 })).error.code, 'invalid_params')
  const unavailable = facade({}, { methods: METHODS.filter(name => name !== 'review.list') }).api
  assert.equal((await unavailable.callTool('get_comments', { fileKey: 'f' })).error.code, 'comments_unavailable')
})

test('get_libraries maps local collections, variables, components, and styles to one library', async () => {
  const { api, calls } = facade({
    'document.get': () => ({ name: 'Design system' }),
    'collection.list': () => [{ id: 'theme', name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light', activeMode: 'Light' }],
    'variable.list': () => [{ id: 'brand', name: 'Brand', collection: 'theme', kind: 'color', values: { Light: '#ff0000', Dark: '#880000' } }, { id: 'gap', name: 'Gap', collection: 'theme', kind: 'number', values: { Light: 4, Dark: 8 } }],
    'component.list': () => [{ id: 'button', name: 'Button', componentSet: false }, { id: 'card', name: 'Card', componentSet: true }],
    'style.list': () => [{ id: 'body', name: 'Body', kind: 'text' }],
  })
  const response = ok(await api.callTool('get_libraries', { fileKey: 'figma' }))
  assert.equal(response.result.format, 'futureox.local-libraries.v1')
  assert.equal(response.result.total, 1)
  assert.equal(response.result.nextOffset, null)
  const library = response.result.libraries[0]
  assert.equal(library.key, 'local-document')
  assert.equal(library.name, 'Design system')
  assert.equal(library.variableCount, 2)
  assert.equal(library.componentCount, 2)
  assert.equal(library.styleCount, 1)
  assert.deepEqual(library.collections[0].modes, ['Light', 'Dark'])
  assert.ok(calls.every(call => call.method === 'document.get' || call.expectedRevision === 4))
  const beyond = ok(await api.callTool('get_libraries', { fileKey: 'figma', offset: 1 }))
  assert.deepEqual(beyond.result.libraries, [])
  assert.equal(beyond.result.total, 1)
})

test('search_design_system answers component, variable, and style queries in order', async () => {
  const { api } = facade({
    'document.get': () => ({ name: 'Doc' }),
    'variable.list': () => [{ id: 'brand', name: 'Brand color', collection: 'theme', kind: 'color', values: { Light: '#ff0000' } }, { id: 'gap', name: 'Gap', collection: 'theme', kind: 'number', values: { Light: 4 } }],
    'style.list': () => [{ id: 'body', name: 'Body text', kind: 'text' }, { id: 'head', name: 'Heading', kind: 'text' }],
    'component.list': () => [{ id: 'button', name: 'Primary button', componentSet: false, variants: { Size: 'Large' }, properties: { label: { name: 'Label' } }, slots: { icon: {} } }],
  })
  const response = ok(await api.callTool('search_design_system', {
    fileKey: 'figma', includeLibraryKeys: true,
    queries: [
      { entity: 'component', query: 'button' },
      { entity: 'variable', query: 'brand' },
      { entity: 'style', query: 'body' },
      { entity: 'component', query: 'missing' },
    ],
  }))
  assert.deepEqual(response.result.results.map(entry => entry.entity), ['component', 'variable', 'style', 'component'])
  assert.equal(response.result.results[0].status, 'ok')
  assert.deepEqual(response.result.results[0].matches.map(match => match.id), ['button'])
  assert.equal(response.result.results[0].matches[0].kind, 'component')
  assert.deepEqual(response.result.results[0].matches[0].propertyKeys, ['label'])
  assert.equal(response.result.results[0].matches[0].libraryKey, 'local-document')
  assert.deepEqual(response.result.results[1].matches.map(match => match.id), ['brand'])
  assert.deepEqual(response.result.results[2].matches.map(match => match.id), ['body'])
  assert.deepEqual(response.result.results[3].matches, [])
  assert.match(response.result.note, /get_code_connect_map/)
  const noIndex = facade({ 'document.get': () => ({}) }, { methods: METHODS.filter(name => name !== 'component.list') }).api
  const unsupported = ok(await noIndex.callTool('search_design_system', { fileKey: 'f', queries: [{ entity: 'component', query: 'button' }] }))
  assert.equal(unsupported.result.results[0].status, 'unsupported')
  assert.deepEqual(unsupported.result.results[0].matches, [])
  const noVariables = facade({ 'document.get': () => ({}) }, { methods: METHODS.filter(name => name !== 'variable.list') }).api
  assert.equal((await noVariables.callTool('search_design_system', { fileKey: 'f', queries: [{ entity: 'variable', query: 'x' }] })).error.code, 'method_unavailable')
})

test('search_design_system matches ASCII I/i deterministically in query order with cached names', async () => {
  const { api } = facade({
    'document.get': () => ({ name: 'Doc' }),
    'component.list': () => [
      { id: 'icon', name: 'ICON arrow' },
      { id: 'badge', name: 'Badge' },
      { id: 'icon-2', name: 'icon circle' },
      { id: 'info', name: 'Info' },
    ],
    'variable.list': () => [
      { id: 'primary', name: 'PrimaryI', collection: 'theme', kind: 'color', values: {} },
      { id: 'secondary', name: 'SECONDARY i', collection: 'theme', kind: 'color', values: {} },
      { id: 'gap', name: 'Gap', collection: 'theme', kind: 'number', values: {} },
    ],
    'style.list': () => [
      { id: 'italic', name: 'Italic', kind: 'text' },
      { id: 'body', name: 'Body', kind: 'text' },
    ],
  })
  const run = async () => {
    const response = ok(await api.callTool('search_design_system', {
      fileKey: 'f',
      queries: [
        { entity: 'component', query: 'I' },
        { entity: 'component', query: 'i' },
        { entity: 'variable', query: 'I' },
        { entity: 'variable', query: 'i' },
        { entity: 'style', query: 'I' },
        { entity: 'style', query: 'i' },
      ],
    }))
    return response.result.results.map(entry => ({ entity: entry.entity, query: entry.query, ids: entry.matches.map(match => match.id) }))
  }
  const first = await run()
  assert.deepEqual(first, [
    { entity: 'component', query: 'I', ids: ['icon', 'icon-2', 'info'] },
    { entity: 'component', query: 'i', ids: ['icon', 'icon-2', 'info'] },
    { entity: 'variable', query: 'I', ids: ['primary', 'secondary'] },
    { entity: 'variable', query: 'i', ids: ['primary', 'secondary'] },
    { entity: 'style', query: 'I', ids: ['italic'] },
    { entity: 'style', query: 'i', ids: ['italic'] },
  ])
  assert.deepEqual(await run(), first)
  const many = facade({
    'document.get': () => ({ name: 'Doc' }),
    'component.list': () => Array.from({ length: 25 }, (_, index) => ({ id: `icon-${index}`, name: `Icon ${index}` })),
  }).api
  const limited = ok(await many.callTool('search_design_system', {
    fileKey: 'f', queries: [{ entity: 'component', query: 'i' }, { entity: 'component', query: 'ICON 2' }],
  }))
  assert.deepEqual(limited.result.results[0].matches.map(match => match.id),
    Array.from({ length: 20 }, (_, index) => `icon-${index}`))
  assert.deepEqual(limited.result.results[1].matches.map(match => match.id), ['icon-2', 'icon-20', 'icon-21', 'icon-22', 'icon-23', 'icon-24'])
})

test('get_context_for_code_connect returns local component metadata without Code Connect templates', async () => {
  const node = {
    id: 'button', name: 'Button', kind: 'frame', width: 120, height: 40, childCount: 2, componentSet: false, componentKey: 'key-1',
    component: {
      variants: { Size: 'Large' },
      properties: { label: { name: 'Label', kind: 'text', targetKey: 'label', defaultValue: 'Go' } },
      slots: { icon: { name: 'Icon', targetKey: 'icon' } },
    },
  }
  const { api, calls } = facade({
    'node.get': () => ({ node, ...node }),
    'component.get': () => ({ ...node, template: { 'label': 'label-node' }, instanceIds: ['instance-1'] }),
    'node.find': () => ({ nodes: [node, { id: 'text-1', name: 'Label', kind: 'text', parentId: 'button' }], nextCursor: null }),
  })
  const response = ok(await api.callTool('get_context_for_code_connect', { fileKey: 'figma', nodeId: 'button' }))
  assert.equal(response.result.format, 'futureox.component-context.v1')
  assert.equal(response.result.isComponent, true)
  assert.deepEqual(response.result.variants, { Size: 'Large' })
  assert.equal(response.result.properties.label.kind, 'text')
  assert.equal(response.result.properties.label.defaultValue, 'Go')
  assert.deepEqual(response.result.slots.icon, { name: 'Icon', targetKey: 'icon' })
  assert.deepEqual(response.result.template, { label: 'label-node' })
  assert.deepEqual(response.result.instanceIds, ['instance-1'])
  assert.deepEqual(response.result.descendants.map(entry => entry.id), ['text-1'])
  assert.equal(response.result.codeConnect.available, false)
  assert.deepEqual(response.result.codeConnect.mappings, [])
  assert.match(response.result.codeConnect.note, /get_code_connect_map/)
  assert.deepEqual(calls.map(call => call.method), ['node.get', 'component.get', 'node.find'])
  const plain = facade({ 'node.get': () => ({ node: { id: 'rect', name: 'Rect', kind: 'rectangle' }, id: 'rect', name: 'Rect', kind: 'rectangle' }), 'node.find': () => ({ nodes: [], nextCursor: null }) }).api
  const plainResponse = ok(await plain.callTool('get_context_for_code_connect', { fileKey: 'f', nodeId: 'rect' }))
  assert.equal(plainResponse.result.isComponent, false)
})

test('export_video validates the documented settings and refuses remote rendering', async () => {
  const { api, calls } = facade({})
  assert.equal((await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', fps: 61 })).error.code, 'invalid_params')
  assert.equal((await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', jobId: 'j' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('export_video', { fileKey: 'f' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', constraint: { type: 'SCALE', value: 11 } })).error.code, 'invalid_params')
  assert.equal((await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', constraint: { type: 'WIDTH', value: 4097 } })).error.code, 'invalid_params')
  assert.equal((await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', ttlSeconds: 10 })).error.code, 'invalid_params')
  const start = await api.callTool('export_video', { fileKey: 'f', nodeId: 'n', fps: 30, quality: 'high', constraint: { type: 'SCALE', value: 2 }, ttlSeconds: 3600 })
  assert.equal(start.ok, false)
  assert.equal(start.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(start.error.details.capability, 'figma.export.video')
  assert.equal(start.error.details.docs, FIGMA_REMOTE_DOC)
  assert.match(start.error.message, /no video job was created|Nothing was rendered/)
  const poll = await api.callTool('export_video', { fileKey: 'f', jobId: 'job-1' })
  assert.equal(poll.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.match(poll.error.message, /polling cannot succeed/)
  assert.equal(calls.length, 0)
})

test('upload_assets commits every asset in one batch against an incrementing revision', async () => {
  const pngSmall = pngDataUrl(2, 3)
  const pngLarge = pngDataUrl(4, 5)
  const backend = facade({
    'document.get': () => ({}),
    'svg.import': request => ({ rootIds: ['svg-root'], warnings: ['foreign SVG approximation'], content: request.params.content }),
    'node.create': request => ({ id: `image-${request.params.width}x${request.params.height}`, patch: request.params.patch }),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply', 'svg.import', 'node.create'] })
  const { api, calls, commits } = backend
  const response = ok(await api.callTool('upload_assets', {
    fileKey: 'f', count: 3, currentPageId: 'page-1', scaleMode: 'FILL', batchCommit: false,
    assets: [
      { name: 'icon', mimeType: 'image/svg+xml', content: SVG },
      { name: 'photo', mimeType: 'image/png', dataUrl: pngSmall },
      { name: 'large', mimeType: 'image/png', dataUrl: pngLarge },
    ],
  }))
  assert.equal(response.result.imported, 3)
  assert.equal(response.result.atomic, true)
  assert.equal(response.result.assets[0].kind, 'svg')
  assert.equal(response.result.assets[0].nodeId, 'svg-root-icon')
  assert.deepEqual(response.result.assets[0].warnings, ['foreign SVG approximation'])
  assert.equal(response.result.assets[1].kind, 'raster')
  assert.equal(response.result.assets[1].width, 2)
  assert.equal(response.result.assets[1].height, 3)
  assert.equal(response.result.assets[1].nodeId, 'image-2x3')
  assert.equal(response.result.assets[2].width, 4)
  assert.equal(response.result.scaleMode, 'FILL')
  assert.equal(response.result.fit, 'cover')
  assert.equal(response.result.scaleModeIgnored, false)
  assert.equal(response.result.batchCommitIgnored, true)
  assert.equal(response.revision, 5)
  assert.equal(backend.revision, 5)
  assert.deepEqual(commits, [{ method: 'batch.apply', revision: 5 }])
  const writes = calls.filter(call => ['batch.apply', 'svg.import', 'node.create'].includes(call.method))
  assert.deepEqual(writes.map(call => [call.method, call.expectedRevision]), [['batch.apply', 4]])
  const operations = writes[0].params.operations
  assert.deepEqual(operations.map(operation => operation.method), ['svg.import', 'node.create', 'node.create'])
  assert.equal(operations[0].params.content, SVG)
  assert.equal(operations[0].params.pageId, 'page-1')
  const firstCreate = operations[1].params
  assert.equal(firstCreate.kind, 'rectangle')
  assert.equal(firstCreate.parentId, 'page-1')
  assert.equal(firstCreate.width, 2)
  assert.equal(firstCreate.height, 3)
  assert.equal(firstCreate.patch.fills[0].kind, 'image')
  assert.equal(firstCreate.patch.fills[0].image, pngSmall)
  assert.equal(firstCreate.patch.fills[0].fit, 'cover')
  assert.equal(operations[2].params.patch.fills[0].image, pngLarge)
  assert.equal(operations[2].params.patch.fills[0].fit, 'cover')
  assert.match(response.result.note, /one batch.apply/)
  assert.match(response.result.note, /revision conflict commits none/)
})

test('upload_assets enforces strict image signatures, dimension bounds, and scaleMode mapping (#2760)', async () => {
  const backend = facade({
    'document.get': () => ({}),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply'] })
  const { api, calls } = backend

  // 1. Corrupt non-PNG bytes with fake dimensions at offset 16..24 MUST be rejected before batch.apply
  const forgedPng = Buffer.concat([
    Buffer.from('NOT_A_PNG_123456', 'ascii'),
    Buffer.from([0x00, 0x01, 0x86, 0xa0, 0x00, 0x02, 0x49, 0xf0]),
    Buffer.from('XXXX', 'ascii'),
  ])
  const badMagic = await api.callTool('upload_assets', {
    fileKey: 'f', scaleMode: 'FIT',
    assets: [{ name: 'forged', mimeType: 'image/png', dataUrl: `data:image/png;base64,${forgedPng.toString('base64')}` }],
  })
  assert.equal(badMagic.ok, false)
  assert.equal(badMagic.error.code, 'invalid_params')

  // 2. Short garbage bytes ("hello") MUST be rejected instead of fabricating 512x512
  const tinyGarbage = await api.callTool('upload_assets', {
    fileKey: 'f', scaleMode: 'STRETCH',
    assets: [{ name: 'junk', mimeType: 'image/png', dataUrl: `data:image/png;base64,${Buffer.from('hello').toString('base64')}` }],
  })
  assert.equal(tinyGarbage.ok, false)
  assert.equal(tinyGarbage.error.code, 'invalid_params')

  // 3. Valid PNG signature with out-of-bounds dimensions (100000x150000, 5000x5000, 0x10) MUST be rejected
  for (const [w, h] of [[100000, 150000], [9000, 10], [5000, 5000], [0, 10]]) {
    const oversized = await api.callTool('upload_assets', {
      fileKey: 'f',
      assets: [{ name: `bad-${w}x${h}`, mimeType: 'image/png', dataUrl: pngDataUrl(w, h) }],
    })
    assert.equal(oversized.ok, false, `${w}x${h} must be rejected`)
    assert.equal(oversized.error.code, 'invalid_params', `${w}x${h}`)
  }

  // 4. Unsupported scaleMode CROP MUST fail closed before any backend call
  const cropRejected = await api.callTool('upload_assets', {
    fileKey: 'f', scaleMode: 'CROP',
    assets: [{ name: 'ok', mimeType: 'image/png', dataUrl: pngDataUrl(16, 16) }],
  })
  assert.equal(cropRejected.ok, false)
  assert.equal(cropRejected.error.code, 'unsupported_scale_mode')
  assert.equal(calls.length, 0)

  // 5. Valid FIT -> contain and STRETCH -> stretch mappings, plus valid GIF/JPEG/WebP headers
  const gifBytes = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 12, 0, 14, 0])
  const jpegBytes = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x14, 0x00, 0x1e, 0x01, 0x01, 0x11, 0x00, // SOF0 30x20
    0xff, 0xd9, // EOI
  ])
  const webpVp8x = Buffer.alloc(30)
  webpVp8x.write('RIFF', 0, 'ascii')
  webpVp8x.writeUInt32LE(22, 4)
  webpVp8x.write('WEBP', 8, 'ascii')
  webpVp8x.write('VP8X', 12, 'ascii')
  webpVp8x.writeUInt32LE(10, 16)
  webpVp8x.writeUIntLE(39, 24, 3) // width = 40
  webpVp8x.writeUIntLE(24, 27, 3) // height = 25

  const fitRes = ok(await api.callTool('upload_assets', {
    fileKey: 'f', scaleMode: 'FIT',
    assets: [
      { name: 'gif', mimeType: 'image/gif', dataUrl: `data:image/gif;base64,${gifBytes.toString('base64')}` },
      { name: 'jpg', mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${jpegBytes.toString('base64')}` },
      { name: 'webp', mimeType: 'image/webp', dataUrl: `data:image/webp;base64,${webpVp8x.toString('base64')}` },
    ],
  }))
  assert.equal(fitRes.result.scaleMode, 'FIT')
  assert.equal(fitRes.result.fit, 'contain')
  assert.equal(fitRes.result.scaleModeIgnored, false)
  assert.deepEqual(fitRes.result.assets.map(a => [a.width, a.height]), [[12, 14], [30, 20], [40, 25]])
  const fitBatch = calls.filter(c => c.method === 'batch.apply').at(-1)
  assert.ok(fitBatch.params.operations.every(op => op.params.patch.fills[0].fit === 'contain'))

  const stretchRes = ok(await api.callTool('upload_assets', {
    fileKey: 'f', scaleMode: 'STRETCH',
    assets: [{ name: 'png', mimeType: 'image/png', dataUrl: pngDataUrl(32, 18) }],
  }))
  assert.equal(stretchRes.result.scaleMode, 'STRETCH')
  assert.equal(stretchRes.result.fit, 'stretch')
  assert.equal(stretchRes.result.scaleModeIgnored, false)
  const stretchBatch = calls.filter(c => c.method === 'batch.apply').at(-1)
  assert.equal(stretchBatch.params.operations[0].params.patch.fills[0].fit, 'stretch')
})

test('upload_assets commits consecutive inline SVGs once when the backend increments revision', async () => {
  const backend = facade({
    'document.get': () => ({}),
    'svg.import': request => ({ rootIds: [`svg-root-${request.params.name}`], warnings: [] }),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply', 'svg.import'], splitAfterFirstLeaf: true })
  const { api, calls, commits } = backend
  const response = ok(await api.callTool('upload_assets', {
    fileKey: 'f',
    assets: [
      { name: 'first', mimeType: 'image/svg+xml', content: SVG },
      { name: 'second', mimeType: 'image/svg+xml', content: SVG },
    ],
  }))
  assert.equal(response.result.imported, 2)
  assert.deepEqual(response.result.assets.map(asset => asset.nodeId), ['svg-root-first', 'svg-root-second'])
  assert.equal(response.revision, 5)
  assert.equal(backend.revision, 5)
  assert.deepEqual(commits, [{ method: 'batch.apply', revision: 5 }])
  const writes = calls.filter(call => call.method === 'svg.import' || call.method === 'batch.apply')
  assert.deepEqual(writes.map(call => [call.method, call.expectedRevision]), [['batch.apply', 4]])
  assert.equal(response.error, undefined)
})

test('upload_assets returns revision_conflict without committing any asset', async () => {
  const backend = facade({
    'document.get': () => ({}),
    'svg.import': () => ({ rootIds: ['svg-root'], warnings: [] }),
    'node.create': () => ({ id: 'image-node' }),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply', 'svg.import', 'node.create'], divergeAfterRead: true })
  const { api, calls, commits } = backend
  const rejected = await api.callTool('upload_assets', {
    fileKey: 'f', currentPageId: 'page-1',
    assets: [
      { name: 'first', mimeType: 'image/svg+xml', content: SVG },
      { name: 'second', mimeType: 'image/svg+xml', content: SVG },
    ],
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.method, 'upload_assets')
  assert.equal(rejected.error.code, 'revision_conflict')
  assert.equal(rejected.error.details.committed, false)
  assert.deepEqual(rejected.error.details.imported, [])
  assert.deepEqual(commits, [])
  assert.equal(backend.revision, 5)
  const writes = calls.filter(call => ['batch.apply', 'svg.import', 'node.create'].includes(call.method))
  assert.deepEqual(writes.map(call => [call.method, call.expectedRevision]), [['batch.apply', 4]])
})

test('upload_assets does not start a write when the atomic batch method is absent', async () => {
  const { api, calls, commits } = facade({
    'document.get': () => ({}),
    'svg.import': () => ({ rootIds: ['svg-root'], warnings: [] }),
  }, { methods: METHODS.filter(name => name !== 'batch.apply'), mutate: ['svg.import'] })
  const missing = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ content: SVG }] })
  assert.equal(missing.error.code, 'method_unavailable')
  assert.match(missing.error.message, /batch\.apply/)
  assert.match(missing.error.message, /Nothing was imported/)
  assert.equal(calls.length, 0)
  assert.deepEqual(commits, [])
})

test('upload_assets pre-validates every asset before the first Design API call', async () => {
  const { api, calls } = facade({
    'document.get': () => ({}),
    'svg.import': () => ({ rootIds: ['svg-root'], warnings: [] }),
    'node.create': () => ({ id: 'image-node' }),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply', 'svg.import', 'node.create'] })
  const noPayload = await api.callTool('upload_assets', { fileKey: 'f' })
  assert.equal(noPayload.error.code, 'inline_assets_required')
  assert.equal(calls.length, 0)
  const countMismatch = await api.callTool('upload_assets', { fileKey: 'f', count: 2, assets: [{ mimeType: 'image/svg+xml', content: SVG }] })
  assert.equal(countMismatch.error.code, 'invalid_params')
  assert.equal(calls.length, 0)
  const mixed = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ mimeType: 'image/svg+xml', content: SVG }, { mimeType: 'image/svg+xml', content: SVG, dataUrl: pngDataUrl(1, 1) }] })
  assert.equal(mixed.error.code, 'invalid_params')
  assert.match(mixed.error.message, /assets\[1\]/)
  assert.equal(calls.length, 0)
  const wrongKind = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ mimeType: 'image/png', content: SVG }] })
  assert.equal(wrongKind.error.code, 'invalid_params')
  const inferredSvg = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ content: SVG }] })
  assert.equal(inferredSvg.ok, true)
  assert.equal(inferredSvg.result.assets[0].kind, 'svg')
  assert.equal(inferredSvg.revision, 5)
  assert.equal(calls.filter(call => call.method === 'batch.apply').length, 1)
  assert.equal(calls.filter(call => call.method === 'svg.import').length, 0)
  calls.length = 0
  const mimeMismatch = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ mimeType: 'image/jpeg', dataUrl: pngDataUrl(1, 1) }] })
  assert.equal(mimeMismatch.error.code, 'invalid_params')
  const tooMany = await api.callTool('upload_assets', { fileKey: 'f', assets: Array.from({ length: 61 }, () => ({ content: SVG, mimeType: 'image/svg+xml' })) })
  assert.equal(tooMany.error.code, 'invalid_params')
  const tooBig = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ content: '你'.repeat(200_000), mimeType: 'image/svg+xml' }] })
  assert.equal(tooBig.error.code, 'asset_too_large')
  // Combined inline payload must stay within the HTTP body headroom even when each item is <= 512 KiB.
  const halfSvg = `<svg>${'a'.repeat(500 * 1024)}</svg>`
  const batchTooBig = await api.callTool('upload_assets', { fileKey: 'f', assets: [{ content: halfSvg, mimeType: 'image/svg+xml' }, { content: halfSvg, mimeType: 'image/svg+xml' }] })
  assert.equal(batchTooBig.error.code, 'asset_too_large')
  assert.equal(calls.length, 0)
})

test('get_comments, get_context_for_code_connect, and upload_assets resolve get_metadata nodeIds (#2634)', async () => {
  const pages = [{ id: 'page-uuid-1', name: 'Page 1' }]
  const cardNode = { id: 'card-uuid-1', name: 'Card', kind: 'frame', width: 120, height: 80, childCount: 0, component: { variants: {}, properties: {}, slots: {} } }
  const spokenCard = spokenNodeId(cardNode.id, pages)
  const review = {
    id: 'rev-1', pageId: 'page-uuid-1', nodeId: cardNode.id,
    position: { x: 1, y: 2 }, kind: 'comment', resolved: false,
    messages: [{ id: 'm1', author: 'A', text: 'Note on card', createdAt: 10 }],
  }
  const { api, calls } = facade({
    'document.get': () => ({}),
    'page.list': () => ({ pages }),
    'node.find': () => ({ nodes: [cardNode], nextCursor: null }),
    'node.get': request => ({ node: request.params.id === cardNode.id ? cardNode : undefined, ...(request.params.id === cardNode.id ? cardNode : {}) }),
    'component.get': () => ({ ...cardNode, template: {}, instanceIds: [] }),
    'review.list': request => ({
      items: request.params.pageId === 'page-uuid-1' || request.params.pageId === undefined ? [review] : [],
      total: 1, nextOffset: null,
    }),
    'batch.apply': batchUploadResult,
  }, { mutate: ['batch.apply'] })

  const comments = ok(await api.callTool('get_comments', { fileKey: 'f', pageId: '0:1', nodeId: spokenCard }))
  assert.deepEqual(comments.result.comments.map(c => c.id), ['rev-1'])
  assert.equal((await api.callTool('get_comments', { fileKey: 'f', nodeId: '999:999' })).error.code, 'not_found')

  const ctx = ok(await api.callTool('get_context_for_code_connect', { fileKey: 'f', nodeId: spokenCard.replace(':', '-') }))
  assert.equal(ctx.result.node.id, cardNode.id)
  assert.equal(ctx.result.isComponent, true)
  assert.equal((await api.callTool('get_context_for_code_connect', { fileKey: 'f', nodeId: '999:999' })).error.code, 'not_found')

  const uploaded = ok(await api.callTool('upload_assets', {
    fileKey: 'f', currentPageId: '0:1', nodeId: spokenCard,
    assets: [{ name: 'pic', mimeType: 'image/png', dataUrl: pngDataUrl(4, 4) }],
  }))
  assert.equal(uploaded.result.imported, 1)
  const batchCall = calls.find(c => c.method === 'batch.apply')
  assert.equal(batchCall.params.operations[0].params.parentId, cardNode.id)
  assert.equal((await api.callTool('upload_assets', {
    fileKey: 'f', nodeId: '999:999',
    assets: [{ name: 'pic', mimeType: 'image/png', dataUrl: pngDataUrl(4, 4) }],
  })).error.code, 'not_found')
})

test('remote-only generation, capture, Make, plugin, and shader tools return typed boundaries', async () => {
  const { api, calls } = facade({})
  const callsToMake = [
    ['generate_figma_design', { fileKey: 'f', captureId: 'c' }, 'figma.capture.live_site'],
    ['generate_diagram', { mermaidSyntax: 'flowchart TD; A-->B', name: 'Flow' }, 'figma.figjam.diagram'],
    ['generate_image', { prompt: 'a cat', width: 512, height: 512, planKey: 'local::0' }, 'figma.ai.image'],
    ['generate_vector_illustration', { fileKey: 'f', prompt: 'a fox', kind: 'icon', width: 64, height: 64 }, 'figma.ai.vector'],
    ['html_to_figma', { fileKey: 'f', html: '<html><body>Hi</body></html>' }, 'figma.import.html'],
    ['send_code_to_figma', { fileKey: 'f', pageId: 'page-1' }, 'figma.make.code_layer'],
    ['list_generative_plugins', {}, 'figma.generative_plugins.catalog'],
    ['get_generative_plugin', { id: 'plugin-1', version: 'a'.repeat(40), includeSource: true }, 'figma.generative_plugins.source'],
    ['create_generative_plugin', { name: 'Renamer', description: 'Renames layers', planKey: 'local::0' }, 'figma.generative_plugins.create'],
    ['update_generative_plugin', { id: 'plugin-1', commitMessage: 'rename', files: [{ path: 'code.ts', content: 'figma.closePlugin()' }] }, 'figma.generative_plugins.update'],
    ['list_file_shaders', { fileKey: 'f' }, 'figma.shaders.file'],
    ['create_shader', { name: 'Contour', description: 'Fill', planKey: 'local::0', kind: 'fill' }, 'figma.shaders.create'],
    ['update_shader', { id: 'shader-1', kind: 'effect', commitMessage: 'tune', files: [{ path: 'main.ts', content: 'export default 1' }], metadata: { isAnimated: true, usesMouse: false } }, 'figma.shaders.update'],
  ]
  for (const [name, args, capability] of callsToMake) {
    const response = await api.callTool(name, args)
    assert.equal(response.ok, false, name)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY, `${name}: ${response.error.code}`)
    assert.equal(response.error.details.capability, capability, name)
    assert.equal(typeof response.error.details.hint, 'string', name)
    assert.equal(response.error.details.docs, FIGMA_REMOTE_DOC, name)
    assert.equal('result' in response, false, name)
  }
  assert.equal(calls.length, 0)
  assert.equal((await api.callTool('get_generative_plugin', { id: 'p', version: 'not-a-sha' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('update_shader', { id: 's', kind: 'solid', commitMessage: 'm' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('create_shader', { name: 'S', description: 'D', planKey: 'local::0', kind: 'shadow' })).error.code, 'invalid_params')
})

test('the MCP server advertises and calls the remote catalog over the Figma stdio session', async t => {
  const { api } = facade({ 'document.get': () => ({ name: 'Session doc' }) })
  const input = new PassThrough(), output = new PassThrough()
  let bytes = ''
  const messages = []
  output.on('data', chunk => { bytes += chunk; let index; while ((index = bytes.indexOf('\n')) !== -1) { messages.push(JSON.parse(bytes.slice(0, index))); bytes = bytes.slice(index + 1) } })
  const server = new DesignMcpServer({ input, output, diagnostics: new PassThrough(), backend: api }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy() })
  const send = message => input.write(`${JSON.stringify(message)}\n`)
  const wait = async count => { const end = Date.now() + 1000; while (messages.length < count) { if (Date.now() > end) throw new Error(`expected ${count}`); await delay(2) }; return messages.at(-1) }
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'figma-client', version: '1' } } })
  await wait(1)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const listed = await wait(2)
  assert.equal(listed.result.tools.length, api.listTools().length)
  const names = listed.result.tools.map(entry => entry.name)
  for (const name of REMOTE_FIGMA_TOOL_NAMES) assert.ok(names.includes(name), name)
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } })
  const called = await wait(3)
  assert.equal(called.result.isError, false)
  assert.equal(called.result.structuredContent.result.email, null)
  assert.match(called.result.content[0].text, /local-identity/)
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'export_video', arguments: { fileKey: 'f', nodeId: 'n' } } })
  const refused = await wait(4)
  assert.equal(refused.result.isError, true)
  assert.equal(refused.result.structuredContent.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
  assert.equal(refused.result.structuredContent.error.details.capability, 'figma.export.video')
})
