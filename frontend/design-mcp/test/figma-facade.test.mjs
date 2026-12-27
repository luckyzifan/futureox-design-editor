import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync, inflateSync } from 'node:zlib'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { DesignMcpServer, PROTOCOL_VERSION } from '../src/server.mjs'
import { TemporaryAssetStore, startTemporaryAssetServer } from '../src/figma-assets.mjs'
import { FIGMA_MCP_GAPS, FIGMA_MCP_INSTRUCTIONS, FIGMA_MCP_TOOLS, FigmaFacade, fileKeyForDocument, metadataXml, registerFigmaPluginBridge, spokenNodeId, validateFigmaOperation } from '../src/figma-facade.mjs'
import { FIGMA_GUID_PATTERNS, isMetadataNodeId } from '../src/figma-ids.mjs'
import { FIGMA_COMPATIBILITY_TOOLS } from '../src/figma-weave-tools.mjs'
import { FIGMA_DESKTOP_TOOL_NAMES, FIGMA_DESKTOP_WRITE_TOOLS } from '../src/figma-desktop-tools.mjs'
import { REMOTE_FIGMA_TOOLS } from '../src/figma-remote-tools.mjs'
import { buildLocalDesignContext } from '../src/figma-design-context.mjs'

const READ_DESKTOP_TOOL_NAMES = FIGMA_DESKTOP_TOOL_NAMES.filter(name => !FIGMA_DESKTOP_WRITE_TOOLS.has(name))
const READ_REMOTE_TOOL_NAMES = REMOTE_FIGMA_TOOLS.filter(entry => entry.annotations.readOnlyHint).map(entry => entry.name)

const METHODS = ['document.get', 'page.list', 'node.find', 'node.get', 'selection.get', 'context.get', 'code.export', 'preview.capture', 'variable.list', 'style.list', 'vector.export', 'raster.sourceAssets', 'batch.apply', 'workspace.open']

const FILE_KEY = fileKeyForDocument('doc-1')

function facade(handlers, { scope = 'write', pluginBridge, pluginRun = false, methods = METHODS, figmaPresetFirst } = {}) {
  const calls = []
  const defaults = {
    'document.get': () => ({}),
    'page.list': () => ({ pages: [{ id: 'page-1', name: 'Cover' }] }),
    'node.find': () => ({ nodes: [], total: 0, nextCursor: null }),
  }
  const execute = async request => {
    calls.push(request)
    const handler = handlers[request.method] ?? defaults[request.method]
    if (!handler) return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: 4, error: { code: 'missing', message: request.method } }
    const result = await handler(request)
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: result?.revision ?? 4, result }
  }
  return {
    calls,
    api: new FigmaFacade({
      execute, scope, pluginBridge, pluginRun, figmaPresetFirst, assetBaseUrl: 'http://127.0.0.1:9',
      methods: methods.map(name => ({ name, description: name, inputSchema: { type: 'object' }, mutates: name === 'batch.apply' || name === 'workspace.open' || name === 'plugin.run' })),
      target: { documentId: 'doc-1', session: 3 },
    }),
  }
}

const ok = response => { assert.equal(response.ok, true, JSON.stringify(response.error)); return response }

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const name = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])))
  return Buffer.concat([length, name, data, crc])
}

/** Real 8-bit RGBA PNG bytes, small enough for an exact pixel assertion. */
function makePng(width, height, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row++) {
    raw[row * stride] = 0
    rgba.copy(raw, row * stride + 1, row * width * 4, (row + 1) * width * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function decodePng(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  let offset = 8, width, height
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      assert.equal(data[8], 8)
      assert.equal(data[9], 6)
    }
    if (type === 'IDAT') idat.push(data)
    offset += length + 12
    if (type === 'IEND') break
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * 4 + 1
  assert.equal(raw.length, stride * height)
  const pixels = []
  for (let row = 0; row < height; row++) {
    assert.equal(raw[row * stride], 0)
    for (let byte = 0; byte < width * 4; byte++) pixels.push(raw[row * stride + 1 + byte])
  }
  return { width, height, pixels }
}

test('advertised tools match the Figma-shaped subset and do not invent registry aliases', () => {
  assert.deepEqual(FIGMA_MCP_TOOLS.map(tool => tool.name), ['get_metadata', 'get_selection', 'get_design_context', 'get_screenshot', 'get_variable_defs', 'download_assets', 'use_figma', 'open_document'])
  assert.ok(FIGMA_MCP_GAPS.some(gap => gap.id === 'whoami' && gap.status === 'local'))
  assert.ok(FIGMA_MCP_GAPS.some(gap => gap.id === 'use_figma_plugin_javascript'))
  assert.equal(validateFigmaOperation({ op: 'create', kind: 'button' }), 'create kind must be one of slice, frame, section, group, rectangle, ellipse, polygon, star, line, vector, text')
})

test('metadata XML escapes names and nests by parent', () => {
  const xml = metadataXml([
    { id: '1:2', name: 'A&B', kind: 'frame', width: 100, height: 40, worldBounds: { x: 1, y: 2 } },
    { id: '1:3', name: 'Title <1> "x"', kind: 'text', parentId: '1:2', width: 10, height: 8 },
  ])
  assert.equal(xml, '<frame id="1:2" name="A&amp;B" x="1" y="2" width="100" height="40"><text id="1:3" name="Title &lt;1&gt; &quot;x&quot;" width="10" height="8" /></frame>')
})

test('get_metadata lists pages as Figma ids and requires fileKey', async () => {
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: 'node-1', name: 'Card', kind: 'frame', width: 20, height: 10, parentId: 'page-1' }], total: 1, nextCursor: null }),
  })
  const metadata = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_metadata')
  assert.deepEqual(metadata.inputSchema.required, ['fileKey'])
  assert.equal(metadata.inputSchema.properties.cursor, undefined)
  assert.equal((await api.callTool('get_metadata', {})).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_metadata', { fileKey: 'figma-file' })).error.code, 'invalid_params')
  const pages = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY }))
  assert.equal(pages.result.fileKey, FILE_KEY)
  assert.equal(pages.result.fileKeyIgnored, undefined)
  assert.equal(pages.result.format, undefined)
  assert.match(pages.result.xml, /<canvas id="0:1" name="Cover" \/>/)
  assert.deepEqual(pages.result.pages, [{ id: '0:1', name: 'Cover' }])
  const nodeId = spokenNodeId('node-1', [{ id: 'page-1', name: 'Cover' }])
  const subtree = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId }))
  assert.equal(subtree.result.nodeId, nodeId)
  assert.match(subtree.result.xml, new RegExp(`id="${nodeId}"`))
  assert.equal(subtree.result.xml.includes('node-1'), false)
  assert.equal(calls.some(call => call.method === 'node.find' && call.params.rootId === 'node-1'), true)
  const cursor = await api.callTool('get_metadata', { fileKey: FILE_KEY, cursor: 'next' })
  assert.equal(cursor.error.code, 'invalid_params')
  assert.match(cursor.error.message, /cursor/)
  const mismatch = await api.callTool('get_metadata', { fileKey: 'a'.repeat(22) })
  assert.equal(mismatch.error.code, 'file_key_mismatch')
  assert.equal(mismatch.error.details.fileKey, FILE_KEY)
})

test('get_metadata returns the page list for an unknown Figma node id', async () => {
  const { api } = facade({
    'node.find': () => { const error = new Error('missing'); error.code = 'not_found'; throw error },
  })
  // The default node.find returns an empty list, so an unknown id is unresolved.
  const empty = facade({})
  const urlForm = ok(await empty.api.callTool('get_metadata', { nodeId: '1-23', fileKey: FILE_KEY })).result
  assert.equal(urlForm.scope, 'pages')
  assert.equal(urlForm.unresolvedNodeId, '1:23')
  assert.match(urlForm.modelText, /<canvas id="0:1" name="Cover" \/>/)
  assert.equal(urlForm.nextCursor, undefined)
  assert.equal((await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'missing-local-id' })).error.code, 'invalid_params')
  const instance = ok(await empty.api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'I1:2' })).result
  assert.equal(instance.scope, 'pages')
  assert.equal(instance.unresolvedNodeId, 'I1:2')
  const triple = ok(await empty.api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'T1:2;3:4;5:6' })).result
  assert.equal(triple.unresolvedNodeId, 'T1:2;3:4;5:6')
})

test('get_metadata byte budget counts exact UTF-8 bytes for multibyte names', async () => {
  const nodes = Array.from({ length: 900 }, (_, index) => ({
    id: `1:${index + 1}`, name: `图层${'设计'.repeat(70)}-${index}`, kind: 'rectangle', parentId: 'page-1',
  }))
  const { api } = facade({ 'node.find': () => ({ nodes, total: nodes.length, nextCursor: null }) })
  const result = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })).result
  assert.equal(result.scope, 'page')
  assert.equal(result.truncated, true)
  assert.equal(result.nodesOmitted, true)
  assert.ok(result.nodeCount > 1 && result.nodeCount < nodes.length + 1)
  const { modelText, ...structured } = result
  const text = Buffer.byteLength(modelText) <= 65536 ? modelText : JSON.stringify({
    ok: true, method: 'get_metadata', documentId: 'doc-1', session: 3, revision: 4,
    summary: 'Inspect structuredContent metadata and resource references. File bytes are available only through explicit resources/read for saving. Prefer context.get for AI inspection.',
  })
  const envelope = {
    content: [{ type: 'text', text }],
    structuredContent: { ok: true, method: 'get_metadata', documentId: 'doc-1', session: 3, revision: 4, result: structured },
    isError: false,
  }
  assert.ok(Buffer.byteLength(JSON.stringify(envelope)) <= 248 * 1024)
})

test('get_metadata accepts connected instance and three-part T ids and speaks them unchanged', async () => {
  const connected = FIGMA_GUID_PATTERNS.map(pattern => new RegExp(pattern))
  const accepts = id => connected.some(pattern => pattern.test(id))
  const metadata = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_metadata')
  const design = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_design_context')
  assert.deepEqual(metadata.inputSchema.properties.nodeId.anyOf.map(branch => branch.pattern), [...FIGMA_GUID_PATTERNS])
  assert.deepEqual(design.inputSchema.properties.nodeId.anyOf.map(branch => branch.pattern), [...FIGMA_GUID_PATTERNS])
  assert.equal(metadata.inputSchema.properties.nodeId.pattern, undefined)
  assert.equal(metadata.inputSchema.properties.cursor, undefined)
  const samples = [
    '1:2', '1-2', '0:1', 'I1:2', 'I1-2', 'I42:7', 'I1:2;3:4', 'I1:2;3:4;5:6', 'I1-2;3-4',
    'T1:2;3:4;5:6', 'T1-2;3-4;5-6', 'T10:1;20:2;30:3',
    'T1:2:3', 'T1:2', 'T1:2;3:4', 'T1:2;3:4;5:6;7:8', '1:2;3:4', 'missing-local-id', '',
  ]
  for (const id of samples) assert.equal(isMetadataNodeId(id), accepts(id), id)
  const pages = [{ id: 'page-1', name: 'Cover' }]
  assert.equal(spokenNodeId('I42:7', pages), 'I42:7')
  assert.equal(spokenNodeId('I42-7', pages), 'I42:7')
  assert.equal(spokenNodeId('T10:1;20:2;30:3', pages), 'T10:1;20:2;30:3')
  assert.equal(spokenNodeId('T1:2:3', pages), 'T1:2:3')
  const nodes = [
    { id: 'I42:7', name: 'Instance', kind: 'frame', parentId: 'page-1', x: 1, y: 2, width: 30, height: 40 },
    { id: 'child-1', name: 'Label', kind: 'text', parentId: 'I42:7', width: 8, height: 8 },
    { id: 'T10:1;20:2;30:3', name: 'Text path', kind: 'text', parentId: 'page-1', x: 4, y: 5, width: 6, height: 7 },
    { id: 'node-1', name: 'Card', kind: 'frame', parentId: 'page-1', width: 20, height: 10 },
  ]
  const { api, calls } = facade({
    'node.find': () => ({ nodes, total: nodes.length, nextCursor: null }),
  })
  const page = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })).result
  assert.match(page.xml, /<frame id="I42:7" name="Instance" x="1" y="2" width="30" height="40"><text id="[^"]+" name="Label" width="8" height="8" \/><\/frame>/)
  assert.match(page.xml, /<text id="T10:1;20:2;30:3" name="Text path" x="4" y="5" width="6" height="7" \/>/)
  assert.equal(page.xml.includes('node-1'), false)
  const instance = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'I42-7' })).result
  assert.equal(instance.scope, 'subtree')
  assert.equal(instance.nodeId, 'I42:7')
  assert.equal(calls.some(call => call.method === 'node.find' && call.params.rootId === 'I42:7'), true)
  const text = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'T10-1;20-2;30-3' })).result
  assert.equal(text.nodeId, 'T10:1;20:2;30:3')
  assert.match(text.xml, /id="T10:1;20:2;30:3"/)
  for (const nodeId of ['T1:2;3:4', 'T1:2;3:4;5:6;7:8', 'I']) {
    const rejected = await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId })
    assert.equal(rejected.error.code, 'invalid_params', nodeId)
  }
  const unknown = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: 'T9:9;8:8;7:7' })).result
  assert.equal(unknown.scope, 'pages')
  assert.equal(unknown.unresolvedNodeId, 'T9:9;8:8;7:7')
  assert.equal(unknown.nextCursor, undefined)
})

test('get_design_context accepts connected and legacy IDs while rejecting malformed T IDs', async () => {
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: 'I1:2', name: 'Button', kind: 'frame' }], total: 1, nextCursor: null }),
    'context.get': () => ({ nodes: [{ id: 'I1:2', name: 'Button', kind: 'frame' }], rootIds: ['I1:2'] }),
    'variable.list': () => [],
    'style.list': () => [],
  })
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId: 'T1:2;3:4', excludeScreenshot: true })).error.code, 'invalid_params')
  const result = ok(await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId: 'I1-2', excludeScreenshot: true }))
  assert.equal(result.result.format, 'react-tailwind')
  assert.equal(calls.some(call => call.method === 'context.get' && call.params.nodeIds[0] === 'I1:2'), true)
})

test('get_selection reads ids and summarizes at most the requested nodes', async () => {
  const { api, calls } = facade({
    'selection.get': () => ({ pageId: 'page-1', ids: ['a', 'b'] }),
    'node.get': request => ({ id: request.params.id, name: request.params.id, kind: 'rectangle', width: 12, height: 8, node: { id: request.params.id } }),
  })
  const selected = ok(await api.callTool('get_selection', {}, {}))
  assert.deepEqual(selected.result.ids, ['a', 'b'])
  assert.deepEqual(selected.result.nodes.map(node => node.id), ['a', 'b'])
  assert.deepEqual(calls.map(call => call.method), ['selection.get', 'document.get', 'node.get', 'node.get'])
})

test('a packaged stdio session assertion must match the authenticated grant', async () => {
  const calls = []
  const api = new FigmaFacade({ scope: 'read', localSessionId: 'desktop-grant-id', methods: [{ name: 'selection.get' }],
    execute: async request => {
      calls.push(request)
      return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4,
        result: { ids: [], pageId: 'page-1' } }
    },
  })
  assert.equal((await api.callTool('get_selection', { sessionId: 'another-grant' })).error.code, 'invalid_local_session')
  assert.equal((await api.callTool('get_selection', { sessionId: 3 })).error.code, 'invalid_local_session')
  assert.deepEqual(calls, [])
  ok(await api.callTool('get_selection', { sessionId: 'desktop-grant-id' }))
  assert.deepEqual(calls.map(request => request.params), [{}])
})

test('get_design_context requires a Figma node and returns React and Tailwind', async () => {
  const nodeId = spokenNodeId('card', [{ id: 'page-1' }])
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: 'card', name: 'Card', kind: 'frame' }], total: 1, nextCursor: null }),
    'context.get': () => ({ nodes: [{ id: 'card', name: 'Card', kind: 'frame' }], rootIds: ['card'] }),
    'variable.list': () => [],
    'style.list': () => [],
    'preview.capture': () => ({ format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 4, height: 4, naturalWidth: 40, naturalHeight: 20, dataUrl: `data:image/png;base64,${makePng(1, 1, Buffer.from([0, 0, 0, 255])).toString('base64')}` }),
  })
  const schema = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_design_context').inputSchema
  assert.deepEqual(schema.required, ['fileKey', 'nodeId'])
  for (const name of ['clientFrameworks', 'clientLanguages', 'skillNames'])
    assert.equal(schema.properties[name].type, 'string', name)
  for (const name of ['disableCodeConnect', 'excludeScreenshot', 'forceCode'])
    assert.equal(schema.properties[name].type, 'boolean', name)
  const patterns = schema.properties.nodeId.anyOf.map(item => item.pattern)
  for (const sample of ['1:2', '1-2', 'I1:2', 'I1:2;3:4', 'T1:2;3:4;5:6', '1:2;3:4', 'T1:2:3'])
    assert.equal(patterns.some(pattern => new RegExp(pattern).test(sample)), true, sample)
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY })).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId: 'I1:2', excludeScreenshot: true })).error.code, 'not_found')
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId: 'T1:2;3:4;5:6', excludeScreenshot: true })).error.code, 'not_found')
  const result = ok(await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, clientFrameworks: 'react', excludeScreenshot: true }))
  assert.equal(result.result.format, 'react-tailwind')
  assert.equal(result.result.language, 'jsx')
  assert.equal(result.result.styling, 'tailwind')
  assert.match(result.result.modelText, /export default function Design/)
  assert.equal(result.result.modelText.includes('not Figma'), false)
  assert.equal(result.result.notFigmaOutput, undefined)
  assert.equal(calls.some(call => call.method === 'code.export'), false)
  assert.equal(calls.some(call => call.method === 'raster.sourceAssets'), false)
  assert.equal(calls.some(call => call.method === 'context.get' && call.params.nodeIds[0] === 'card'), true)
  const listed = ok(await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, clientFrameworks: ['react'], clientLanguages: ['typescript'], skillNames: ['figma-design-to-code'], excludeScreenshot: true }))
  assert.equal(listed.result.format, 'react-tailwind')
  ok(await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, clientFrameworks: ['react'] }))
  const included = calls.filter(call => call.method === 'preview.capture').at(-1)
  assert.equal(Object.hasOwn(included.params, 'contentsOnly'), false)
  assert.deepEqual(included.params.nodeIds, ['card'])
})

test('get_design_context derives a React/Tailwind tree with tokens and explicit unmapped fields', async () => {
  const nodeId = spokenNodeId('card', [{ id: 'page-1' }])
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: 'card' }, { id: 'title' }], total: 2, nextCursor: null }),
    'selection.get': () => ({ pageId: 'page-1', ids: [] }),
    'context.get': () => ({
      format: 'futureox.design-context.v1',
      page: { id: 'page-1', name: 'Cover', background: '#ffffff' },
      rootIds: ['card'],
      nodes: [
        {
          id: 'card', name: 'Card', kind: 'frame', parentId: null, opacity: 1, blend: 'normal', visible: true,
          geometry: { transform: [1, 0, 0, 1, 10, 20], width: 200, height: 100 },
          layout: { mode: 'vertical', gap: 8, lineGap: 8, padding: [12, 12, 12, 12], wrap: false, justify: 'start', align: 'stretch', columns: 0 },
          fills: [{ kind: 'solid', color: '#112233', opacity: 1, visible: true, angle: 0, stops: [] }],
          strokes: [], effects: [{ kind: 'shadow', visible: true, radius: 4, x: 0, y: 2, spread: 0, color: '#000000', opacity: 0.25 }],
          shape: { radii: [8, 8, 8, 8], clip: false, mask: false }, sizing: { width: 'fixed', height: 'fixed' }, constraints: {},
          tokens: { bindings: { fill: 'brand' }, styleRefs: { text: 'body' } },
        },
        {
          id: 'title', name: 'Title', kind: 'text', parentId: 'card', opacity: 1, blend: 'normal', visible: true,
          geometry: { transform: [1, 0, 0, 1, 0, 0], width: 100, height: 20 },
          layout: { mode: 'none', gap: 0, lineGap: 0, padding: [], wrap: false, justify: 'start', align: 'start', columns: 0 },
          fills: [{ kind: 'solid', color: '#ffffff', opacity: 1, visible: true, angle: 0, stops: [] }],
          strokes: [], effects: [], shape: { radii: [0, 0, 0, 0] }, sizing: { width: 'fixed', height: 'fixed' }, constraints: {},
          tokens: { bindings: {}, styleRefs: {} },
          text: { content: 'Hello & bye', characters: 11, truncated: false, fontSize: 16, runs: 1,
            style: { fontId: 'font-1', weight: 600, lineHeight: 1.5, letterSpacing: 0, align: 'start', wrap: true, direction: 'auto' } },
        },
      ],
      pagination: { offset: 0, returned: 2, total: 3, limit: 2, nextCursor: 'context-v2:next' },
    }),
    'variable.list': () => [{ id: 'brand', name: 'Brand', collection: 'Colors', values: { Light: '#112233' } }],
    'style.list': () => [{ id: 'body', name: 'Body' }],
  })
  const result = ok(await api.callTool('get_design_context', {
    clientFrameworks: ['react'], clientLanguages: ['typescript'], disableCodeConnect: true,
    excludeScreenshot: true, forceCode: true, fileKey: FILE_KEY, nodeId, skillNames: ['figma-use'],
  }, {})).result
  assert.equal(result.format, 'react-tailwind')
  assert.equal(result.language, 'jsx')
  assert.equal(result.notFigmaOutput, undefined)
  assert.equal(result.fileKey, FILE_KEY)
  assert.match(result.code, /export default function Design\(\)/)
  assert.match(result.code, /className="flex flex-col/)
  assert.match(result.code, /bg-\[#112233\]/)
  assert.match(result.code, /text-\[16px\]/)
  assert.match(result.code, /Hello & bye/)
  assert.equal(result.tree.roots[0].children[0].id, spokenNodeId('title', [{ id: 'page-1' }]))
  assert.equal(result.usedVariables[0], 'brand')
  assert.equal(result.usedStyles[0], 'body')
  assert.ok(result.unmapped.some(entry => entry.nodeId === nodeId && entry.field === 'effects'))
  assert.ok(result.unmapped.some(entry => entry.nodeId === spokenNodeId('title', [{ id: 'page-1' }]) && entry.field === 'text.style.fontId'))
  assert.equal(result.nextCursor, undefined)
  assert.equal(result.truncated, true)
  assert.match(result.modelText, /export default function Design/)
  const firstContext = calls.find(call => call.method === 'context.get')
  assert.equal(firstContext.params.nodeIds[0], 'card')
  assert.equal(firstContext.params.cursor, undefined)
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, cursor: 'context-v2:next' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, excludeScreenshot: 'yes' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, clientFrameworks: 1 })).error.code, 'invalid_params')
})

test('get_design_context accepts connected string arguments and publishes image download URLs', async () => {
  const png = makePng(1, 1, Buffer.from([9, 8, 7, 255]))
  const nodeId = spokenNodeId('photo', [{ id: 'page-1' }])
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: 'photo', name: 'Photo', kind: 'rectangle' }, { id: 'cc-card', kind: 'frame' }], total: 2, nextCursor: null }),
    'node.get': () => ({ node: { id: 'cc-card', component: { key: 'cc-card' } } }),
    'context.get': request => request.params.nodeIds?.[0] === 'photo'
      ? {
        nodes: [{
          id: 'photo', name: 'Photo', kind: 'rectangle',
          geometry: { transform: [1, 0, 0, 1, 0, 0], width: 40, height: 20 },
          fills: [
            // Futureox/Figma fills stack bottom-to-top; image-1 is the top visible fill.
            { kind: 'image', assetId: 'image-remote', visible: true, opacity: 1 },
            { kind: 'image', assetId: 'image-1', visible: true, opacity: 1 },
          ],
        }],
        rootIds: ['photo'],
        assets: [
          { id: 'image-1', source: 'embedded', nodeIds: ['photo'] },
          { id: 'image-remote', source: 'remote', uri: 'https://cdn.example/photo.png', nodeIds: ['photo'] },
        ],
      }
      : { nodes: [{ id: 'cc-card', name: 'Card', kind: 'frame' }], rootIds: ['cc-card'] },
    'raster.sourceAssets': request => {
      assert.deepEqual(request.params.nodeIds, ['photo'])
      return { assets: [{ nodeId: 'photo', mimeType: 'image/png', base64: png.toString('base64') }] }
    },
    'variable.list': () => [],
    'style.list': () => [],
  })
  const added = ok(await api.callTool('add_code_connect_map', {
    nodeId: 'cc-card', fileKey: FILE_KEY, source: 'src/Card.tsx', componentName: 'Card', label: 'React',
    snippet: 'export const Card = () => null',
  }))
  assert.equal(added.result.stored, true)
  const cardId = spokenNodeId('cc-card', [{ id: 'page-1' }])
  const react = ok(await api.callTool('get_design_context', {
    fileKey: FILE_KEY, nodeId: cardId, clientFrameworks: 'react', clientLanguages: 'typescript',
    skillNames: 'figma-design-to-code', excludeScreenshot: true,
  })).result
  assert.match(react.code, /Code Connect React: Card/)
  assert.deepEqual(react.skillNames, ['figma-design-to-code'])
  const vue = ok(await api.callTool('get_design_context', {
    fileKey: FILE_KEY, nodeId: cardId, clientFrameworks: 'vue', excludeScreenshot: true,
  })).result
  assert.equal(vue.code.includes('Code Connect'), false)
  assert.equal(vue.warnings.some(warning => warning.code === 'FRAMEWORK_DEFAULT_REACT'), true)
  const unknown = ok(await api.callTool('get_design_context', {
    fileKey: FILE_KEY, nodeId: cardId, clientFrameworks: 'unknown', excludeScreenshot: true,
  })).result
  assert.match(unknown.code, /Code Connect React: Card/)
  const photo = ok(await api.callTool('get_design_context', {
    fileKey: FILE_KEY, nodeId, clientFrameworks: 'react,vue', excludeScreenshot: true, disableCodeConnect: true,
  })).result
  assert.match(photo.code, /const imgImage1 = "http:\/\/127\.0\.0\.1:9\/assets\//)
  assert.match(photo.code, /src=\{imgImage1\}/)
  assert.match(photo.code, /Authorization bearer/)
  assert.equal(photo.code.includes('https://cdn.example/photo.png'), false)
  assert.equal(photo.downloadUrls.imgImage1.startsWith('http://127.0.0.1:9/assets/'), true)
  assert.equal(calls.filter(call => call.method === 'raster.sourceAssets').length, 1)
  const mismatched = facade({
    'node.find': () => ({ nodes: [{ id: 'photo' }], total: 1, nextCursor: null }),
    'context.get': () => ({
      nodes: [{ id: 'photo', name: 'Photo', kind: 'rectangle', fills: [{ kind: 'image', assetId: 'image-1', visible: true }] }],
      rootIds: ['photo'],
      assets: [{ id: 'image-1', source: 'embedded', nodeIds: ['photo'] }],
    }),
    'raster.sourceAssets': () => ({ assets: [{ nodeId: 'other', mimeType: 'image/png', base64: png.toString('base64') }] }),
    'variable.list': () => [],
    'style.list': () => [],
  })
  const withheld = ok(await mismatched.api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId, excludeScreenshot: true })).result
  assert.equal(withheld.downloadUrls, undefined)
  assert.equal(withheld.code.includes('http://'), false)
  assert.ok(withheld.unmapped.some(entry => entry.field === 'fills[0]'))
})

test('get_screenshot requires a node and returns a URL plus separate sizes', async () => {
  const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255])
  const png = makePng(2, 2, pixels)
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: '1:2', kind: 'frame' }], total: 1, nextCursor: null }),
    'preview.capture': request => ({
      format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 2, height: 2,
      naturalWidth: 20, naturalHeight: 20, dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      parameters: request.params,
    }),
  })
  const schema = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_screenshot').inputSchema
  assert.deepEqual(schema.required, ['fileKey', 'nodeId'])
  assert.equal(schema.properties.scale, undefined)
  assert.equal(schema.properties.format, undefined)
  assert.equal(schema.properties.maxDimension.default, 1024)
  assert.equal(schema.properties.maxDimension.maximum, 65536)
  assert.equal(schema.properties.contentsOnly.default, false)
  assert.equal(schema.properties.enableBase64Response.default, false)
  assert.equal((await api.callTool('get_screenshot', { fileKey: FILE_KEY })).error.code, 'invalid_params')
  const omitted = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '1:2' })).result
  assert.deepEqual(calls.at(-1).params, { format: 'png', maxDimension: 1024, contentsOnly: false, nodeIds: ['1:2'] })
  assert.equal(omitted.contentsOnly, false)
  assert.equal(omitted.pixelSource, 'product-cpu-export')
  assert.equal(omitted.width, 2)
  assert.equal(omitted.height, 2)
  assert.equal(omitted.original_width, 20)
  assert.equal(omitted.original_height, 20)
  assert.match(omitted.modelText, new RegExp(`^${omitted.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`))
  assert.match(omitted.modelText, /curl -fsSL/)
  const shot = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '1-2', contentsOnly: true })).result
  assert.deepEqual(calls.at(-1).params, { format: 'png', maxDimension: 1024, contentsOnly: true, nodeIds: ['1:2'] })
  assert.equal(shot.contentsOnly, true)
  assert.match(shot.url, /^http:\/\/127\.0\.0\.1:9\/assets\//)
  assert.match(shot.curl, /Authorization: Bearer \$FUTUREOX_DESIGN_BRIDGE_TOKEN/)
  assert.equal(shot.dataUrl, undefined)
  assert.deepEqual(shot.renderedSize, { width: 2, height: 2 })
  assert.deepEqual(shot.naturalSize, { width: 20, height: 20 })
  assert.equal((await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '9:9' })).error.code, 'not_found')
  assert.equal(calls.some(call => call.method === 'preview.capture' && call.params.nodeIds?.[0] === '9:9'), false)
  const inline = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '1:2', enableBase64Response: true, maxDimension: 512 })).result
  assert.equal(calls.at(-1).params.maxDimension, 512)
  assert.equal(calls.at(-1).params.contentsOnly, false)
  const decoded = decodePng(Buffer.from(inline.dataUrl.slice('data:image/png;base64,'.length), 'base64'))
  assert.deepEqual([decoded.width, decoded.height], [2, 2])
  assert.deepEqual(decoded.pixels, [...pixels])
  for (const args of [{ scale: 2 }, { format: 'webp' }, { maxDimension: 0 }, { contentsOnly: 'true' }])
    assert.equal((await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '1:2', ...args })).error.code, 'invalid_params')
})

test('get_screenshot MCP text is the URL and curl, with an image only when requested', async t => {
  const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255])
  const png = makePng(2, 2, pixels)
  const { api } = facade({
    'node.find': () => ({ nodes: [{ id: '1:2', kind: 'rectangle' }], total: 1, nextCursor: null }),
    'preview.capture': () => ({
      format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 2, height: 2,
      naturalWidth: 20, naturalHeight: 20, contentsOnly: false,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }),
  })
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
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_screenshot', arguments: { fileKey: FILE_KEY, nodeId: '1:2' } } })
  const call = await wait(2)
  assert.equal(call.result.isError, false)
  assert.match(call.result.content[0].text, /^http:\/\/127\.0\.0\.1:9\/assets\//)
  assert.match(call.result.content[0].text, /curl -fsSL/)
  assert.equal(call.result.content.some(item => item.type === 'image'), false)
  const meta = call.result.structuredContent.result
  assert.equal(meta.modelText, undefined)
  assert.equal(meta.dataUrl, undefined)
  assert.equal(meta.width, 2)
  assert.equal(meta.original_width, 20)
  assert.equal(meta.contentsOnly, false)
  assert.equal(meta.pixelSource, 'product-cpu-export')
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_screenshot', arguments: { fileKey: FILE_KEY, nodeId: '1:2', enableBase64Response: true } } })
  const inline = await wait(3)
  const image = inline.result.content.find(item => item.type === 'image')
  assert.equal(image.mimeType, 'image/png')
  assert.deepEqual(decodePng(Buffer.from(image.data, 'base64')).pixels, [...pixels])
  assert.match(inline.result.content[0].text, /^http:\/\/127\.0\.0\.1:9\/assets\//)
})

test('download_assets returns temporary URLs for up to 20 nodes and the original images', async () => {
  const png = makePng(1, 1, Buffer.from([12, 34, 56, 255]))
  const base64 = png.toString('base64')
  const ids = Array.from({ length: 20 }, (_, index) => `1:${index + 1}`)
  const { api, calls } = facade({
    'node.find': () => ({ nodes: ids.map(id => ({ id })), total: ids.length, nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id, exportSettings: request.params.id === '1:1' ? [{ format: 'svg', scale: 2 }] : [] } }),
    'preview.capture': request => ({
      format: 'futureox.design-preview.v1', mimeType: request.params.format === 'pdf' ? 'application/pdf' : request.params.format === 'jpeg' ? 'image/jpeg' : 'image/png',
      width: 8, height: 4, naturalWidth: 40, naturalHeight: 20,
      dataUrl: `data:${request.params.format === 'pdf' ? 'application/pdf' : request.params.format === 'jpeg' ? 'image/jpeg' : 'image/png'};base64,${request.params.format === 'pdf' ? Buffer.from('%PDF-1.4').toString('base64') : request.params.format === 'jpeg' ? Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') : base64}`,
    }),
    'vector.export': () => ({ content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
    'raster.sourceAssets': request => ({ rawImagesTruncated: request.params.nodeIds.length > 1, assets: request.params.nodeIds.slice(0, 20).map(nodeId => ({ nodeId, mimeType: 'image/png', base64 })) }),
  })
  const schema = FIGMA_MCP_TOOLS.find(tool => tool.name === 'download_assets').inputSchema
  assert.deepEqual(schema.required, ['fileKey', 'nodeId'])
  assert.deepEqual(schema.properties.defaultFormat.enum, ['png', 'jpg', 'svg', 'pdf'])
  assert.equal(schema.properties.defaultScale.minimum, 0.01)
  assert.equal(schema.properties.nodeIds, undefined)
  assert.equal(schema.properties.rawImagesOnly, undefined)
  const one = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:1', defaultFormat: 'png', defaultScale: 3 })).result
  assert.equal(one.temporaryUrls, true)
  assert.equal(one.exports[0].format, 'png')
  assert.equal(one.exports[0].scale, 3)
  assert.equal(one.exports[0].pdfEncoding, undefined)
  assert.match(one.exports[0].url, /^http:\/\/127\.0\.0\.1:9\/assets\//)
  assert.equal(one.exports[0].base64, undefined)
  assert.equal(one.rawImages.length, 1)
  assert.equal(one.rawImages[0].format, 'png')
  assert.equal(one.rawImages[0].imageHash, undefined)
  assert.equal(one.rawImagesTruncated, false)
  assert.deepEqual(one.svgAssets, [])
  assert.equal(one.svgAssetsTruncated, false)
  assert.equal(one.svgAssetsStatus, 'local')
  assert.equal(one.svgAssetRule, 'futureox-vector-subtree')
  assert.equal(calls.some(call => call.method === 'preview.capture' && call.params.nodeIds[0] === '1:1' && call.params.format === 'png' && call.params.scale === 3 && call.params.maxDimension === undefined), true)
  const fromSettings = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:1' })).result
  assert.equal(fromSettings.exports[0].format, 'svg')
  assert.equal(fromSettings.exports[0].scale, 2)
  assert.equal(calls.some(call => call.method === 'vector.export' && call.params.nodeIds[0] === '1:1' && call.params.scale === 2), true)
  const formatOnly = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:1', defaultFormat: 'png' })).result
  assert.equal(formatOnly.exports[0].format, 'png')
  assert.equal(formatOnly.exports[0].scale, 2)
  assert.equal(calls.at(-2).params.maxDimension, undefined)
  const scaleOnly = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:1', defaultScale: 3 })).result
  assert.equal(scaleOnly.exports[0].format, 'svg')
  assert.equal(scaleOnly.exports[0].scale, 3)
  const jpg = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'jpg', defaultScale: 1 })).result
  assert.equal(jpg.exports[0].format, 'jpg')
  assert.equal(calls.at(-2).params.format, 'jpeg')
  assert.equal(calls.at(-2).params.maxDimension, 4096)
  const pdf = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:3', defaultFormat: 'pdf' })).result
  assert.equal(pdf.exports[0].format, 'pdf')
  assert.equal(pdf.exports[0].pdfEncoding, 'bitmap')
  const many = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: ids.join(','), defaultFormat: 'png', defaultScale: 2 })).result
  assert.equal(many.exports.length, 20)
  assert.deepEqual(many.exports.map(item => item.nodeId), ids)
  assert.equal(many.rawImages.length, 20)
  assert.equal(many.rawImagesTruncated, true)
  const pngExport = many.exports.find(item => item.nodeId === '1:2')
  const bytes = api.assets.read(new URL(pngExport.url).pathname.split('/').at(-1))
  assert.deepEqual(decodePng(bytes.bytes).pixels, [12, 34, 56, 255])
  assert.equal((await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: [...ids, '1:99'].join(',') })).error.code, 'invalid_params')
  assert.equal((await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'webp' })).error.code, 'invalid_params')
  assert.equal((await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultScale: 0.001 })).error.code, 'invalid_params')
  const stale = facade({
    'node.find': () => ({ nodes: [{ id: '1:2' }, { id: '1:3' }], nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id } }),
    'vector.export': request => ({ content: '<svg/>', revision: request.params.nodeIds[0] === '1:3' ? 5 : 4 }),
  }).api
  assert.equal((await stale.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2,1:3', defaultFormat: 'svg' })).error.code, 'stale_revision')
})

test('download_assets follows explicit overrides and returns local vector SVG urls', async () => {
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
  const icon = [
    { id: '1:2', kind: 'frame', name: 'Icon', parentId: 'page-1' },
    { id: '1:5', kind: 'ellipse', name: 'Dot', parentId: '1:2' },
    { id: '1:8', kind: 'vector', name: 'Mark', parentId: '1:2' },
  ]
  const card = [
    { id: '1:3', kind: 'frame', name: 'Card', parentId: 'page-1' },
    { id: '1:6', kind: 'vector', name: 'Glyph', parentId: '1:3' },
    { id: '1:7', kind: 'rectangle', name: 'Box', parentId: '1:3' },
    { id: '1:9', kind: 'text', name: 'Label', parentId: '1:3' },
  ]
  const vectors = Array.from({ length: 21 }, (_, index) => ({ id: `2:${index + 1}`, kind: 'vector', name: `V${index + 1}`, parentId: '2:0' }))
  const tree = [...icon, ...card, { id: '2:0', kind: 'rectangle', name: 'Sheet', parentId: 'page-1' }, ...vectors, { id: '1:4', kind: 'frame', name: 'Poster', parentId: 'page-1' }]
  const settings = {
    '1:2': [{ format: 'svg', scale: 2 }],
    '1:4': [{ format: 'pdf-vector', scale: 8 }],
  }
  const { api, calls } = facade({
    'node.find': () => ({ nodes: tree, nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id, exportSettings: settings[request.params.id] ?? [] } }),
    'preview.capture': request => ({
      mimeType: request.params.format === 'pdf' ? 'application/pdf' : 'image/png', width: 4, height: 4, naturalWidth: 40, naturalHeight: 40,
      dataUrl: `data:${request.params.format === 'pdf' ? 'application/pdf' : 'image/png'};base64,${request.params.format === 'pdf' ? Buffer.from('%PDF-1.4').toString('base64') : makePng(1, 1, Buffer.from([12, 34, 56, 255])).toString('base64')}`,
    }),
    'vector.export': request => ({ content: `<svg data-node="${request.params.nodeIds[0]}" data-scale="${request.params.scale}"/>` }),
    'raster.sourceAssets': () => ({ rawImagesTruncated: false, assets: [{ nodeId: '1:7', mimeType: 'image/gif', base64: gif }, { nodeId: '1:7', mimeType: 'image/tiff', base64: gif }] }),
  })
  const overridden = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'png', defaultScale: 3 })).result
  assert.equal(overridden.exports[0].format, 'png')
  assert.equal(overridden.exports[0].scale, 3)
  assert.deepEqual(overridden.svgAssets.map(item => item.nodeId), ['1:2'])
  assert.equal(overridden.svgAssets[0].format, 'svg')
  assert.equal(overridden.svgAssets[0].scale, 1)
  assert.equal(overridden.svgAssets[0].name, 'Icon')
  assert.equal(overridden.svgAssetsTruncated, false)
  const svg = api.assets.read(new URL(overridden.svgAssets[0].url).pathname.split('/').at(-1))
  assert.equal(svg.bytes.toString(), '<svg data-node="1:2" data-scale="1"/>')
  assert.equal(calls.filter(call => call.method === 'vector.export').every(call => call.params.scale === 1 && call.params.nodeIds[0] === '1:2'), true)
  const settingsWin = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2' })).result
  assert.equal(settingsWin.exports[0].format, 'svg')
  assert.equal(settingsWin.exports[0].scale, 2)
  assert.deepEqual(settingsWin.svgAssets, [])
  const mixed = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:3' })).result
  assert.deepEqual(mixed.svgAssets.map(item => [item.nodeId, item.name]), [['1:6', 'Glyph']])
  assert.deepEqual(mixed.rawImages.map(item => item.format), ['gif', 'original'])
  const poster = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:4' })).result
  assert.equal(poster.exports[0].format, 'pdf')
  assert.equal(poster.exports[0].pdfEncoding, 'bitmap')
  assert.equal(poster.exports[0].scale, 1)
  assert.equal(poster.exports[0].authoredScaleIgnored, true)
  assert.equal(calls.filter(call => call.method === 'preview.capture' && call.params.nodeIds[0] === '1:4').at(-1).params.maxDimension, 4096)
  const many = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '2:0' })).result
  assert.equal(many.svgAssets.length, 20)
  assert.equal(many.svgAssetsTruncated, true)
  assert.deepEqual(many.svgAssets.map(item => item.nodeId), vectors.slice(0, 20).map(item => item.id))
  const tinyPngDataUrl = `data:image/png;base64,${makePng(1, 1, Buffer.from([1, 2, 3, 255])).toString('base64')}`
  const skipped = facade({
    'node.find': () => ({ nodes: [{ id: '3:1', kind: 'vector', name: 'Bad', parentId: 'page-1' }, { id: '3:2', kind: 'ellipse', name: 'Good', parentId: 'page-1' }], nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id } }),
    'preview.capture': () => ({ mimeType: 'image/png', width: 1, height: 1, dataUrl: tinyPngDataUrl }),
    'vector.export': request => request.params.nodeIds[0] === '3:1'
      ? { ok: false, error: { code: 'unsupported_fidelity', message: 'effects' } }
      : { content: '<svg data-node="3:2"/>' },
    'raster.sourceAssets': () => ({ assets: [], rawImagesTruncated: false }),
  })
  const partial = ok(await skipped.api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '3:1,3:2' })).result
  assert.deepEqual(partial.svgAssets.map(item => item.nodeId), ['3:2'])
  assert.equal(partial.svgAssetsTruncated, false)
  const unavailable = facade({
    'node.find': () => ({ nodes: [{ id: '1:2', kind: 'vector' }], nextCursor: null }),
    'node.get': () => ({ node: { id: '1:2' } }),
    'preview.capture': () => ({ mimeType: 'image/png', width: 1, height: 1, dataUrl: tinyPngDataUrl }),
  }, { methods: ['document.get', 'page.list', 'node.find', 'node.get', 'preview.capture'] })
  const plain = ok(await unavailable.api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2' })).result
  assert.equal(plain.svgAssetsStatus, 'method_unavailable')
  assert.deepEqual(plain.svgAssets, [])
})

test('download_assets preset-first precedence is an explicit host opt-in', async () => {
  const png = makePng(1, 1, Buffer.from([9, 8, 7, 255]))
  const base64 = png.toString('base64')
  const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
  const settings = { '1:2': [{ format: 'svg', scale: 2 }] }
  const handlers = {
    'node.find': () => ({ nodes: [{ id: '1:2' }, { id: '1:3' }], nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id, exportSettings: settings[request.params.id] ?? [] } }),
    'preview.capture': request => {
      const isJpeg = request.params.format === 'jpeg'
      const mime = isJpeg ? 'image/jpeg' : 'image/png'
      return { mimeType: mime, width: 8, height: 4, naturalWidth: 40, naturalHeight: 20, dataUrl: `data:${mime};base64,${isJpeg ? jpegBase64 : base64}` }
    },
    'vector.export': request => ({ content: `<svg data-scale="${request.params.scale}"/>` }),
    'raster.sourceAssets': () => ({ assets: [], rawImagesTruncated: false }),
  }
  const gap = FIGMA_MCP_GAPS.find(entry => entry.id === 'download_assets_urls_pdf_raw')
  assert.match(gap.detail, /defaultFormat and defaultScale each override node export settings/)
  assert.match(gap.detail, /FUTUREOX_FIGMA_PRESET_FIRST=1/)
  assert.match(FIGMA_MCP_TOOLS.find(tool => tool.name === 'download_assets').description, /FUTUREOX_FIGMA_PRESET_FIRST=1/)
  assert.match(FIGMA_MCP_INSTRUCTIONS, /FUTUREOX_FIGMA_PRESET_FIRST=1/)

  const standard = facade(handlers).api
  const standardBoth = ok(await standard.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'png', defaultScale: 3 })).result
  assert.deepEqual([standardBoth.exports[0].format, standardBoth.exports[0].scale], ['png', 3])

  const preset = facade(handlers, { figmaPresetFirst: true }).api
  const presetBoth = ok(await preset.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'png', defaultScale: 3 })).result
  assert.deepEqual([presetBoth.exports[0].format, presetBoth.exports[0].scale], ['svg', 2])
  assert.equal(presetBoth.exports[0].authoredScaleIgnored, undefined)
  const presetScaleOnly = ok(await preset.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultScale: 3 })).result
  assert.deepEqual([presetScaleOnly.exports[0].format, presetScaleOnly.exports[0].scale], ['svg', 2])
  const presetFallback = ok(await preset.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:3', defaultFormat: 'jpg', defaultScale: 3 })).result
  assert.deepEqual([presetFallback.exports[0].format, presetFallback.exports[0].scale], ['jpg', 3])
  const presetNoDefaults = ok(await preset.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:3' })).result
  assert.deepEqual([presetNoDefaults.exports[0].format, presetNoDefaults.exports[0].scale], ['png', 1])

  const previous = process.env.FUTUREOX_FIGMA_PRESET_FIRST
  process.env.FUTUREOX_FIGMA_PRESET_FIRST = '1'
  try {
    const viaEnvironment = ok(await facade(handlers).api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'png', defaultScale: 3 })).result
    assert.deepEqual([viaEnvironment.exports[0].format, viaEnvironment.exports[0].scale], ['svg', 2])
    const overrideOff = ok(await facade(handlers, { figmaPresetFirst: false }).api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: '1:2', defaultFormat: 'png', defaultScale: 3 })).result
    assert.deepEqual([overrideOff.exports[0].format, overrideOff.exports[0].scale], ['png', 3])
  } finally {
    if (previous === undefined) delete process.env.FUTUREOX_FIGMA_PRESET_FIRST
    else process.env.FUTUREOX_FIGMA_PRESET_FIRST = previous
  }
})

test('get_variable_defs requires a node and attributes installed libraries', async () => {
  const libraryId = '11111111-1111-4111-8111-111111111111'
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: '2:2', kind: 'text' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: { id: '2:2', bindings: { fill: `${libraryId}/brand` }, styleRefs: { text: 'body' } } }),
    'document.get': () => ({ designSystem: { libraries: { [libraryId]: { name: 'Brand kit' } } } }),
    'variable.list': () => [
      { id: `${libraryId}/brand`, name: 'Brand', values: { Light: { alias: 'palette' } } },
      { id: 'palette', values: { Light: { alias: 'literal' } } },
      { id: 'literal', values: { Light: '#112233' } },
      { id: 'gap', values: { Light: 12 } },
    ],
    'style.list': () => [{ id: 'body', name: 'Body' }, { id: 'other', name: 'Other' }],
  })
  const schema = FIGMA_MCP_TOOLS.find(tool => tool.name === 'get_variable_defs').inputSchema
  assert.deepEqual(schema.required, ['fileKey', 'nodeId'])
  assert.equal(schema.properties.clientFrameworks.type, 'string')
  assert.equal(schema.properties.clientLanguages.type, 'string')
  assert.equal((await api.callTool('get_variable_defs', { fileKey: FILE_KEY })).error.code, 'invalid_params')
  assert.equal((await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2', clientFrameworks: 42 })).error.code, 'invalid_params')
  const withFrameworks = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2', clientFrameworks: 'react,vue', clientLanguages: ['typescript'] }))
  assert.deepEqual(withFrameworks.result.clientFrameworks, ['react', 'vue'])
  assert.deepEqual(withFrameworks.result.clientLanguages, ['typescript'])
  const defs = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
  assert.equal(defs.result.format, 'futureox.variable-defs.v1')
  assert.equal(defs.result.provenance, 'local-document-design-system')
  assert.equal(defs.result.teamLibraries, false)
  assert.deepEqual(defs.result.variables.map(item => item.id), [`${libraryId}/brand`, 'palette', 'literal'])
  assert.deepEqual(defs.result.styles.map(item => item.id), ['body'])
  assert.equal(defs.result.variables[0].libraryKey, libraryId)
  assert.equal(defs.result.variables[0].libraryName, 'Brand kit')
  assert.equal(defs.result.variables[0].isLibrary, true)
  assert.equal(defs.result.variables[1].libraryKey, undefined)
  assert.equal(defs.result.variables[1].isLibrary, undefined)
  assert.deepEqual(defs.result.libraries, [{ key: libraryId, name: 'Brand kit' }])
  assert.equal(defs.result.librarySupport, undefined)
  assert.equal(defs.result.variables[0].resolvedValue, undefined)
  assert.equal(calls.filter(call => call.method === 'variable.resolve').length, 0)
  assert.ok(calls.filter(call => call.method !== 'document.get' && call.method !== 'page.list' && call.method !== 'node.find').every(call => call.documentId === 'doc-1' && call.session === 3 && call.expectedRevision === 4))
})

test('get_variable_defs flags ambiguous keys without changing the legacy projection', async () => {
  const entries = [
    { id: 'tone-a', name: 'Tone', collection: 'a', kind: 'color', values: { Day: '#aabbcc' } },
    { id: 'tone-b', name: 'Tone', collection: 'b', kind: 'color', values: { Day: '#112233' } },
    { id: 'scale', name: 'Scale', collection: 'b', kind: 'number', values: { Day: 2 } },
    { id: 'not-used', name: 'Scale', collection: 'a', kind: 'number', values: { Day: 3 } },
  ]
  const call = async (variables, bindings) => {
    const { api } = facade({
      'node.find': () => ({ nodes: [{ id: '2:2', kind: 'rectangle' }], total: 1, nextCursor: null }),
      'node.get': () => ({ node: { id: '2:2', bindings } }),
      'variable.list': () => variables,
      'style.list': () => [],
    }, { scope: 'read' })
    return ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' })).result
  }
  const bindings = { 'fills.0.color': 'tone-a', 'fills.1.color': 'tone-b', 'radii.0': 'scale' }
  const forward = await call(entries, bindings)
  const reverse = await call([...entries].reverse(), bindings)
  assert.deepEqual(forward.variableDefs, { Tone: '#112233', Scale: 2 })
  assert.deepEqual(reverse.variableDefs, { Tone: '#aabbcc', Scale: 2 })
  assert.deepEqual(forward.variables, entries.slice(0, 3))
  assert.deepEqual(reverse.variables, entries.slice(0, 3).reverse())
  assert.deepEqual(forward.variableDefsAmbiguities?.collisions, [{ key: 'Tone', variableIds: ['tone-a', 'tone-b'] }])
  assert.match(forward.variableDefsAmbiguities.guidance, /collection and ID/)
  assert.deepEqual(reverse.variableDefsAmbiguities, forward.variableDefsAmbiguities)
  const reserved = await call(entries.map(entry => ({ ...entry, name: '__proto__' })), bindings)
  assert.equal(Object.hasOwn(reserved.variableDefs, '__proto__'), true)
  assert.equal(reserved.variableDefs['__proto__'], 2)
  assert.deepEqual(reserved.variableDefsAmbiguities.collisions, [{ key: '__proto__', variableIds: ['scale', 'tone-a', 'tone-b'] }])
  const one = await call(entries, { 'fills.0.color': 'tone-a', 'radii.0': 'scale' })
  assert.deepEqual(one.variableDefs, { Tone: '#aabbcc', Scale: 2 })
  assert.equal(Object.hasOwn(one, 'variableDefsAmbiguities'), false)
})

test('get_variable_defs reports active literal and alias solid-fill shared style dependencies', async () => {
  const brand = { id: 'brand', name: 'Brand', kind: 'color', values: { Light: '#203040', Dark: '#10a050' } }
  const other = { id: 'other', name: 'Other', kind: 'color', values: { Light: '#b02020', Dark: '#c03070' } }
  const alias = { id: 'alias', name: 'Alias', kind: 'color', values: { Light: { alias: 'other' }, Dark: { alias: 'brand' } } }
  const brokenAlias = { id: 'broken_alias', name: 'BrokenAlias', kind: 'color', values: { Light: { alias: 'missing_var' } } }
  const lookup = (source, color = 'brand') => facade({
    'node.find': () => ({ nodes: [{ id: '2:2' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: { id: '2:2', styleRefs: { fills: 'paint' }, ...source }, parentId: 'parent' }),
    'variable.list': () => [brand, other, alias, brokenAlias],
    'style.list': () => [{ id: 'paint', kind: 'paint',
      value: [{ kind: 'solid' }, { kind: 'solid', visible: false }, { kind: 'solid' }],
      bindings: { 'fills.0.color': color, 'fills.1.color': 'other', 'fills.2.color': color },
    }],
    'variable.resolve': req => ({ value: req.params.variableId === 'other' ? '#c03070' : '#10a050' }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  for (const [source, color, vars, resolveVars, styles] of [
    [{}, 'brand', ['brand'], ['brand'], ['paint']],
    [{ bindings: { 'fills.0.color': 'other', 'fills.2.color': 'other' } }, 'brand', ['other'], ['other'], ['paint']],
    [{ sketchLayerStyleOverridden: true }, 'brand', [], [], []],
    [{}, 'alias', ['brand', 'other', 'alias'], ['alias'], ['paint']],
    [{}, 'broken_alias', [], [], ['paint']],
    [{ instance: { componentId: 'main' } }, 'brand', [], [], ['paint']],
  ]) {
    const { api, calls } = lookup(source, color)
    const { result } = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
    assert.deepEqual(result.variables.map(v => v.id), vars)
    assert.deepEqual(result.styles.map(s => s.id), styles)
    assert.deepEqual(calls.filter(call => call.method === 'variable.resolve').map(call => [call.params.variableId, call.expectedRevision]), resolveVars.map(v => [v, 4]))
  }
})

test('get_variable_defs expands shared style bindings across paint, text, effect, and grid styles', async () => {
  const brand = { id: 'brand', name: 'Brand', kind: 'color', values: { Light: '#203040' } }
  const space = { id: 'space', name: 'Space', kind: 'number', values: { Light: 12 } }
  const styles = [
    { id: 'paint', kind: 'paint', value: [{ kind: 'solid', visible: true }], strokes: [{ visible: true }], effects: [{ visible: true }],
      bindings: { 'fills.0.color': 'brand', 'strokes.0.paint.color': 'brand', 'effects.0.radius': 'space' } },
    { id: 'text', kind: 'text', value: {}, bindings: { fontSize: 'space' } },
    { id: 'fx', kind: 'effect', value: [{ visible: true }], bindings: { 'effects.0.color': 'brand', 'effects.0.radius': 'space' } },
    { id: 'grid', kind: 'grid', value: [{ axis: 'column' }] },
  ]
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: '2:2' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: { id: '2:2', styleRefs: { fills: 'paint', textStyle: 'text', effects: 'fx', layoutGrids: 'grid' } }, parentId: 'frame-1' }),
    'variable.list': () => [brand, space],
    'style.list': () => styles,
    'variable.resolve': request => ({ value: request.params.variableId === 'brand' ? '#203040' : 12 }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  const { result } = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
  assert.deepEqual(result.variables.map(item => item.id), ['brand', 'space'])
  assert.deepEqual(result.styles.map(item => item.id), ['paint', 'text', 'fx', 'grid'])
  assert.equal(result.variables.find(item => item.id === 'brand').resolvedValue, '#203040')
  assert.equal(result.variables.find(item => item.id === 'space').resolvedValue, 12)
  assert.equal(calls.filter(call => call.method === 'variable.resolve').length, 2)
})

test('get_variable_defs reads instance overrides, page layers, and resolved literals', async () => {
  const libraryId = '11111111-1111-4111-8111-111111111111'
  const variables = [
    { id: `${libraryId}/brand`, name: 'Brand', collection: 'theme', kind: 'color', values: { Light: { alias: 'literal' } } },
    { id: 'literal', name: 'Literal', collection: 'theme', kind: 'color', values: { Light: '#112233' } },
    { id: 'gap', name: 'Gap', collection: 'theme', kind: 'number', values: { Light: 12 } },
  ]
  const styles = [{ id: `${libraryId}/fill`, name: 'Kit fill', kind: 'paint' }, { id: 'other', name: 'Other', kind: 'text' }]
  const { api, calls } = facade({
    'node.find': () => ({ nodes: [{ id: '2:2', kind: 'instance' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: { id: '2:2', instance: { componentId: 'main', overrides: { child: { bindings: { width: `${libraryId}/brand` }, styleRefs: { fills: `${libraryId}/fill` } } } } } }),
    'document.get': () => ({ designSystem: { libraries: { [libraryId]: { name: 'Brand kit' } } } }),
    'variable.list': () => variables,
    'style.list': () => styles,
    'variable.resolve': request => ({ value: request.params.variableId.endsWith('/brand') ? '#112233' : 12, modes: { theme: 'Light' } }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  const defs = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
  assert.deepEqual(defs.result.variables.map(item => item.id), [`${libraryId}/brand`, 'literal'])
  assert.deepEqual(defs.result.styles.map(item => item.id), [`${libraryId}/fill`])
  assert.equal(defs.result.variables[0].libraryKey, libraryId)
  assert.equal(defs.result.styles[0].libraryName, 'Brand kit')
  assert.equal(defs.result.variables[0].resolvedValue, '#112233')
  assert.equal(defs.result.variables[0].resolvedMode, 'Light')
  assert.equal(defs.result.libraries.length, 1)
  assert.equal(calls.filter(call => call.method === 'variable.resolve').length, 1)
  const page = facade({
    'node.find': request => request.params.pageId === 'page-1'
      ? { nodes: [{ id: '2:2' }, { id: '2:3' }], total: 2, nextCursor: null }
      : { nodes: [], total: 0, nextCursor: null },
    'node.get': request => {
      if (request.params.id === 'page-1') throw new Error('page id must not be read as a layer')
      return { node: { id: request.params.id, parentId: 'page-1', bindings: request.params.id === '2:2' ? { fill: 'literal' } : {} }, parentId: 'page-1' }
    },
    'variable.list': () => variables,
    'style.list': () => styles,
    'variable.resolve': () => ({ value: '#112233', modes: { theme: 'Light' } }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  const pages = ok(await page.api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '0:1' }))
  assert.deepEqual(pages.result.variables.map(item => item.id), ['literal'])
  assert.equal(pages.result.variables[0].resolvedValue, '#112233')
  assert.equal(page.calls.some(call => call.method === 'node.get' && call.params.id === 'page-1'), false)
  assert.equal(page.calls.filter(call => call.method === 'variable.resolve').length, 1)
  const siblings = facade({
    'node.find': () => ({ nodes: [{ id: '2:2' }, { id: '2:3' }, { id: '2:4' }], total: 3, nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id, bindings: { fill: 'literal' } }, parentId: 'frame' }),
    'variable.list': () => variables,
    'style.list': () => [],
    'variable.resolve': () => ({ value: '#112233', modes: { theme: 'Light' }, revision: 4 }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  const siblingResult = ok(await siblings.api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
  assert.equal(siblingResult.result.variables[0].resolvedValue, '#112233')
  assert.equal(siblings.calls.filter(call => call.method === 'variable.resolve').length, 1)
  const instances = facade({
    'node.find': () => ({ nodes: [{ id: '2:2' }, { id: '2:3' }], total: 2, nextCursor: null }),
    'node.get': request => ({ node: { id: request.params.id, instance: { componentId: 'main', overrides: { child: { bindings: { width: 'literal' } } } } } }),
    'variable.list': () => variables,
    'style.list': () => [],
    'variable.resolve': () => ({ value: '#112233', modes: { theme: 'Light' } }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  const shared = ok(await instances.api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' }))
  assert.equal(shared.result.variables.find(item => item.id === 'literal').resolvedValue, '#112233')
  assert.equal(shared.result.variables.find(item => item.id === 'literal').resolvedValues, undefined)
  assert.equal(instances.calls.filter(call => call.method === 'variable.resolve').length, 2)
  const stale = facade({
    'node.find': () => ({ nodes: [{ id: '2:2' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: { id: '2:2', bindings: { fill: 'literal' } } }),
    'variable.list': () => variables,
    'style.list': () => [],
    'variable.resolve': () => ({ value: '#112233', modes: { theme: 'Light' }, revision: 9 }),
  }, { methods: [...METHODS, 'variable.resolve'] })
  assert.equal((await stale.api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: '2:2' })).error.code, 'stale_revision')
})

test('use_figma requires plugin code and does not eval it in this process', async () => {
  const schema = FIGMA_MCP_TOOLS.find(tool => tool.name === 'use_figma').inputSchema
  assert.deepEqual(schema.required, ['fileKey', 'code', 'description'])
  assert.equal(schema.properties.operations, undefined)
  assert.equal(schema.properties.code.maxLength, 50000)
  assert.equal(schema.properties.description.maxLength, 2000)
  const { api, calls } = facade({}, { pluginBridge: null })
  const blocked = await api.callTool('use_figma', { fileKey: FILE_KEY, description: 'Run plugin', code: 'FIGMA_PLUGIN_SOURCE_SENTINEL' })
  assert.equal(blocked.error.code, 'plugin_host_unavailable')
  assert.equal(calls.some(call => call.method === 'plugin.run'), false)
  assert.equal(JSON.stringify(blocked).includes('FIGMA_PLUGIN_SOURCE_SENTINEL'), false)
  assert.equal((await api.callTool('use_figma', { fileKey: FILE_KEY, description: 'Edit', operations: [{ op: 'delete', nodeId: 'a' }] })).error.code, 'invalid_params')
  const hosted = facade({
    'plugin.run': request => ({ ran: request.params.code, revision: 9 }),
  }, { pluginRun: true })
  const ran = ok(await hosted.api.callTool('use_figma', { fileKey: FILE_KEY, description: 'Rename', code: 'figma.createRectangle()' }))
  assert.equal(ran.result.ran, 'figma.createRectangle()')
  assert.equal(hosted.calls.at(-1).method, 'plugin.run')
  assert.equal(hosted.calls.at(-1).expectedRevision, 4)
})

test('registered plugin bridge receives source and the facade does not eval it', async () => {
  const seen = []
  const bridge = { run: async input => { seen.push(input.code); return { ok: true, method: 'use_figma', documentId: input.documentId, session: input.session, revision: input.revision, result: { forwarded: true } } } }
  registerFigmaPluginBridge(bridge)
  try {
    const { api, calls } = facade({})
    const result = ok(await api.callTool('use_figma', { fileKey: FILE_KEY, description: 'Rename', code: 'figma.currentPage.selection' }))
    assert.equal(result.result.forwarded, true)
    assert.deepEqual(seen, ['figma.currentPage.selection'])
    assert.equal(calls.at(-1).method, 'document.get')
    assert.equal(calls.some(call => call.method === 'plugin.run'), false)
  } finally { registerFigmaPluginBridge(null) }
})

test('read-only scope rejects writes before calling the Design API', async () => {
  const { api, calls } = facade({}, { scope: 'read' })
  assert.deepEqual(api.listTools().map(tool => tool.name), ['get_metadata', 'get_selection', 'get_design_context', 'get_screenshot', 'get_variable_defs', 'download_assets',
    ...READ_DESKTOP_TOOL_NAMES,
    ...FIGMA_COMPATIBILITY_TOOLS.filter(entry => entry.annotations.readOnlyHint).map(entry => entry.name),
    ...READ_REMOTE_TOOL_NAMES])
  const write = await api.callTool('use_figma', { fileKey: FILE_KEY, description: 'Edit', code: 'figma.createRectangle()' }, {})
  const open = await api.callTool('open_document', { rootHandle: 'root', documentHandle: 'doc', mutationId: 'open-1' }, {})
  assert.equal(write.error.code, 'read_only')
  assert.equal(open.error.code, 'read_only')
  assert.equal(calls.length, 0)
})

test('open_document reports a missing workspace grant and otherwise forwards handles', async () => {
  const missing = facade({ 'document.get': () => ({}) }, { methods: METHODS.filter(name => name !== 'workspace.open') })
  assert.equal(missing.api.listTools().some(tool => tool.name === 'use_figma'), true)
  assert.equal(missing.api.listTools().some(tool => tool.name === 'open_document'), false)
  const unavailable = await missing.api.callTool('open_document', { rootHandle: 'root', documentHandle: 'saved', mutationId: 'open-1' }, {})
  assert.equal(unavailable.error.code, 'open_unavailable')
  assert.equal(missing.calls.length, 0)
  const present = facade({
    'document.get': () => ({ revision: 5 }),
    'workspace.open': request => ({ handle: request.params.documentHandle, revision: 5 }),
  })
  assert.equal(present.api.listTools().some(tool => tool.name === 'open_document'), true)
  const opened = ok(await present.api.callTool('open_document', { rootHandle: 'root', documentHandle: 'saved', mutationId: 'open-1' }, {}))
  assert.equal(opened.result.handle, 'saved')
  assert.equal(present.calls.at(-1).params.mutationId, 'open-1')
  assert.equal(present.calls.at(-1).expectedRevision, 5)
})

test('stdio tool text for get_metadata is the XML outline', async t => {
  const { api } = facade({ 'page.list': () => ({ pages: [{ id: 'page-1', name: 'Cover' }] }) })
  const input = new PassThrough(), output = new PassThrough()
  let bytes = ''
  const messages = []
  output.on('data', chunk => { bytes += chunk; let index; while ((index = bytes.indexOf('\n')) !== -1) { messages.push(JSON.parse(bytes.slice(0, index))); bytes = bytes.slice(index + 1) } })
  const server = new DesignMcpServer({ input, output, diagnostics: new PassThrough(), backend: api, instructions: FIGMA_MCP_INSTRUCTIONS }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy() })
  const send = message => input.write(`${JSON.stringify(message)}\n`)
  const wait = async count => { const end = Date.now() + 1000; while (messages.length < count) { if (Date.now() > end) throw new Error(`expected ${count}`); await delay(2) }; return messages.at(-1) }
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'figma-client', version: '1' } } })
  const initialized = await wait(1)
  assert.match(initialized.result.instructions, /does not eval/)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_metadata', arguments: { fileKey: FILE_KEY } } })
  const call = await wait(2)
  assert.equal(call.result.isError, false)
  assert.match(call.result.content[0].text, /^<canvas /)
  assert.equal(call.result.structuredContent.result.modelText, undefined)
})

test('standalone facade resolves local node ids, computes screenshot scale, and refuses unauthenticated auto-spawn in read-only mode', async t => {
  const png = makePng(4, 2, Buffer.alloc(4 * 2 * 4, 128))
  const inlineFill = `data:image/png;base64,${png.toString('base64')}`
  const execute = async request => {
    if (request.method === 'document.get') return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: { designSystem: { libraries: { 'lib-shared': { name: 'Shared UI' } } } } }
    if (request.method === 'page.list') return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: { pages: [{ id: 'page-1', name: 'Main' }] } }
    if (request.method === 'node.find') return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: { nodes: [{ id: 'hero-card', kind: 'frame', parentId: 'page-1' }], nextCursor: null } }
    if (request.method === 'node.get') return {
      ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4,
      result: {
        node: {
          id: 'hero-card',
          fills: [{ kind: 'image', visible: true, dataUrl: inlineFill }, { kind: 'solid', visible: true, variableId: 'v-accent' }],
          styleRefs: { fill: 's-surface' },
        },
      },
    }
    if (request.method === 'preview.capture') return {
      ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4,
      result: {
        format: 'futureox.design-preview.v1',
        mimeType: request.params.format === 'jpeg' ? 'image/jpeg' : 'image/png',
        naturalWidth: 40, naturalHeight: 20,
        dataUrl: `data:${request.params.format === 'jpeg' ? 'image/jpeg' : 'image/png'};base64,${request.params.format === 'jpeg' ? Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') : png.toString('base64')}`,
      },
    }
    if (request.method === 'variable.list') return {
      ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4,
      result: [{ id: 'v-accent', name: 'color/accent', libraryId: 'lib-shared', values: { Default: '#3459d4' } }],
    }
    if (request.method === 'style.list') return {
      ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4,
      result: [{ id: 's-surface', name: 'Surface', libraryKey: 'lib-shared' }],
    }
    return { ok: false, method: request.method, documentId: 'doc-1', session: 3, revision: 4, error: { code: 'missing', message: request.method } }
  }

  // Without a host-configured asset server, a read-only / localWeave:false facade MUST NOT auto-spawn an unauthenticated HTTP server (#2760).
  const bareReadOnly = new FigmaFacade({
    execute,
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'preview.capture'].map(name => ({ name })),
    scope: 'read',
    localWeave: false,
  })
  t.after(() => bareReadOnly.close())
  const blockedShot = await bareReadOnly.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: 'hero-card' })
  assert.equal(blockedShot.ok, false)
  assert.equal(blockedShot.error.code, 'artifact_unavailable')
  assert.equal(bareReadOnly.autoAssetServer, null)

  // With a host-owned bearer-authenticated TemporaryAssetStore/server, read-only screenshots and downloads work securely.
  const token = 'cd'.repeat(16)
  const store = new TemporaryAssetStore()
  const assetServer = await startTemporaryAssetServer({ token, store })
  t.after(() => assetServer.close())
  const standalone = new FigmaFacade({
    execute,
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'preview.capture', 'variable.list', 'style.list'].map(name => ({ name })),
    scope: 'read',
    assets: store,
    assetBaseUrl: assetServer.url,
    assetRequiresBearer: true,
  })
  t.after(() => standalone.close())

  const shot = ok(await standalone.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: 'hero-card' })).result
  assert.deepEqual(shot.renderedSize, { width: 4, height: 2 })
  assert.deepEqual(shot.naturalSize, { width: 40, height: 20 })
  assert.equal(shot.scale, 0.1)
  assert.match(shot.url, /^http:\/\/127\.0\.0\.1:\d+\/assets\//)
  assert.equal((await fetch(shot.url)).status, 401)
  const fetchedShot = await fetch(shot.url, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(fetchedShot.status, 200)
  assert.equal(Buffer.compare(Buffer.from(await fetchedShot.arrayBuffer()), png), 0)

  const vars = ok(await standalone.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: 'hero-card', clientFrameworks: 'react' })).result
  assert.equal(vars.variables.length, 1)
  assert.equal(vars.variables[0].libraryName, 'Shared UI')
  assert.equal(vars.variables[0].isLibrary, true)
  assert.equal(vars.styles[0].isLibrary, true)
  assert.equal(vars.variableDefs['color/accent'], '#3459d4')

  const exported = ok(await standalone.callTool('download_assets', { fileKey: FILE_KEY, nodeIds: ['hero-card'], defaultFormat: 'jpeg', defaultScale: 0.5 })).result
  assert.equal(exported.exports[0].format, 'jpg')
  assert.equal(exported.rawImages.length, 1)
  assert.equal(exported.rawImages[0].format, 'png')
  assert.equal(exported.rawImagesTruncated, false)
})

test('resolveNode paginates past 2,000 nodes and falls back to node.get when truncated (#2760)', async t => {
  const pages = [{ id: 'page-1', name: 'Big Page' }]
  const firstPageNodes = Array.from({ length: 2000 }, (_, i) => ({
    id: `n-${i + 1}`, name: `Layer ${i + 1}`, kind: 'rectangle', parentId: 'page-1', width: 10, height: 10,
  }))
  const secondPageNodes = Array.from({ length: 5 }, (_, i) => ({
    id: `n-${2001 + i}`, name: `Layer ${2001 + i}`, kind: 'rectangle', parentId: 'page-1', width: 20, height: 15,
  }))
  const targetNode = secondPageNodes[4] // n-2005
  const spokenTarget = spokenNodeId(targetNode.id, pages)
  const png = makePng(2, 2, Buffer.alloc(2 * 2 * 4, 200))

  const { api, calls } = facade({
    'page.list': () => ({ pages }),
    'node.find': request => {
      if (request.params.rootId === targetNode.id) return { nodes: [targetNode], total: 1, nextCursor: null }
      if (!request.params.cursor) return { nodes: firstPageNodes, total: 2005, nextCursor: 'cursor-page-2' }
      if (request.params.cursor === 'cursor-page-2') return { nodes: secondPageNodes, total: 2005, nextCursor: null }
      return { nodes: [], total: 2005, nextCursor: null }
    },
    'node.get': request => {
      const found = [...firstPageNodes, ...secondPageNodes].find(n => n.id === request.params.id)
      if (!found) return { node: undefined }
      return {
        node: {
          ...found,
          fills: [{ kind: 'solid', color: '#ff0000', visible: true, variableId: 'v-late' }],
          bindings: { 'fills.0.color': 'v-late' },
        },
      }
    },
    'context.get': request => ({
      format: 'futureox.design-context.v1',
      page: pages[0],
      rootIds: request.params.nodeIds,
      nodes: [{
        id: targetNode.id, name: targetNode.name, kind: 'rectangle', parentId: 'page-1',
        opacity: 1, blend: 'normal', visible: true,
        geometry: { transform: [1, 0, 0, 1, 0, 0], width: 20, height: 15 },
        fills: [{ kind: 'solid', color: '#ff0000', opacity: 1, visible: true, angle: 0, stops: [] }],
        strokes: [], effects: [], shape: { radii: [0, 0, 0, 0] }, sizing: { width: 'fixed', height: 'fixed' },
        constraints: {}, tokens: { bindings: {}, styleRefs: {} },
      }],
    }),
    'preview.capture': () => ({
      format: 'futureox.design-preview.v1', mimeType: 'image/png',
      width: 2, height: 2, naturalWidth: 20, naturalHeight: 15,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }),
    'variable.list': () => [{ id: 'v-late', name: 'Late Color', collection: 'c1', values: { Light: '#ff0000' } }],
    'style.list': () => [],
    'raster.sourceAssets': () => ({ rawImagesTruncated: false, assets: [] }),
  })
  t.after(() => api.close())

  // All 5 tools MUST resolve node #2005 past the 2,000-node outline cutoff
  const meta = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: spokenTarget })).result
  assert.equal(meta.scope, 'subtree')
  assert.equal(meta.nodeId, spokenTarget)
  assert.match(meta.xml, new RegExp(`id="${spokenTarget}"`))

  const ctx = ok(await api.callTool('get_design_context', { fileKey: FILE_KEY, nodeId: spokenTarget, excludeScreenshot: true })).result
  assert.equal(ctx.format, 'react-tailwind')

  const shotBySpoken = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: spokenTarget })).result
  assert.equal(shotBySpoken.nodeId, spokenTarget)
  const shotByLocal = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: targetNode.id })).result
  assert.equal(shotByLocal.nodeId, spokenTarget)

  const vars = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: spokenTarget })).result
  assert.equal(vars.variables.length, 1)
  assert.equal(vars.variables[0].id, 'v-late')

  const dl = ok(await api.callTool('download_assets', { fileKey: FILE_KEY, nodeId: targetNode.id, defaultFormat: 'png' })).result
  assert.equal(dl.exports.length, 1)
  assert.equal(dl.exports[0].nodeId, spokenTarget)

  // Verify cursor-page-2 was actually followed
  assert.equal(calls.some(call => call.method === 'node.find' && call.params.cursor === 'cursor-page-2'), true)

  // Direct node.get fallback when node.find truncates on a stalled/repeating cursor
  const { api: truncatedApi, calls: truncatedCalls } = facade({
    'page.list': () => ({ pages }),
    'node.find': () => ({ nodes: firstPageNodes, total: 5000, nextCursor: 'stuck-cursor' }),
    'node.get': request => (request.params.id === 'n-4999' || request.params.id === '4999:1'
      ? { node: { id: request.params.id, name: 'Deep Node', kind: 'rectangle', width: 10, height: 10 } }
      : { node: undefined }),
    'preview.capture': () => ({
      format: 'futureox.design-preview.v1', mimeType: 'image/png',
      width: 2, height: 2, naturalWidth: 10, naturalHeight: 10,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }),
  })
  t.after(() => truncatedApi.close())
  const deepLocal = ok(await truncatedApi.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: 'n-4999' })).result
  assert.equal(deepLocal.nodeId, spokenNodeId('n-4999', pages))
  const deepFigma = ok(await truncatedApi.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '4999:1' })).result
  assert.equal(deepFigma.nodeId, '4999:1')
  assert.equal(truncatedCalls.some(c => c.method === 'node.get' && c.params.id === 'n-4999'), true)
  assert.equal(truncatedCalls.some(c => c.method === 'node.get' && c.params.id === '4999:1'), true)
})

test('spoken page IDs follow in-place reorders, mutations and reserved ordinals', () => {
  const pages = [{ id: 'A' }, { id: 'B' }]
  assert.equal(spokenNodeId('A', pages), '0:1')
  pages.reverse()
  assert.equal(spokenNodeId('A', pages), '0:2')
  pages[0].id = '0:2'
  assert.equal(spokenNodeId('A', pages), '0:1')
  pages.push({ id: '0:1' })
  assert.equal(spokenNodeId('A', pages), '0:3')
})

test('synthetic spoken node ids are stable across repeated lookups', () => {
  const pages = [{ id: 'page-1', name: 'Cover' }]
  const first = spokenNodeId('local-node-cache-1', pages)
  assert.equal(spokenNodeId('local-node-cache-1', pages), first)
  assert.notEqual(spokenNodeId('local-node-cache-2', pages), first)
  assert.match(first, /^\d+:\d+$/)
})

test('get_screenshot passes the node owner page under the same document revision', async t => {
  const png = makePng(1, 1, Buffer.from([17, 39, 235, 255]))
  const nodes = [{ id: '1:2', kind: 'frame', name: 'Same', pageId: 'page-1' },
    { id: '4:2', kind: 'frame', name: 'Same', pageId: 'page-2' }]
  const { api, calls } = facade({
    'page.list': () => ({ pages: [{ id: 'page-1', name: 'Active' }, { id: 'page-2', name: 'Inactive' }] }),
    'node.find': () => ({ nodes, total: nodes.length, nextCursor: null }),
    'preview.capture': request => ({
      format: 'futureox.design-preview.v1', mimeType: 'image/png', width: 1, height: 1,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }),
  }, { scope: 'read' })
  t.after(() => api.close())
  const shot = ok(await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '4:2', maxDimension: 128, enableBase64Response: true })).result
  const req = calls.find(x => x.method === 'preview.capture')
  assert.deepEqual(req.params, {format: 'png', maxDimension: 128, contentsOnly: false, nodeIds: ['4:2'], pageId: 'page-2'})
  assert.equal(req.documentId, 'doc-1')
  assert.equal(req.session, 3)
  assert.equal(req.expectedRevision, 4)
  assert.equal(shot.dataUrl, `data:image/png;base64,${png.toString('base64')}`)
})

test('download_assets raw reads use contiguous owner pages and aggregate encoded budget', async () => {
  const identity = { documentId: 'doc-1', session: 3, revision: 4 }
  const methods = [{ name: 'raster.sourceAssets', inputSchema: { properties: { pageId: { type: 'string' } } } }]
  const targets = [{ localId: 'one', pageId: 'A' }, { localId: 'two', pageId: 'B' }, { localId: 'three', pageId: 'A' }]
  const asset = (id, base64) => ({ nodeId: id, mimeType: 'image/png', base64 })
  const fence = request => assert.deepEqual([request.documentId, request.session, request.expectedRevision], ['doc-1', 3, 4])
  const make = (reply, requests, legacy = false) => new FigmaFacade({
    methods: legacy ? [{ name: 'raster.sourceAssets' }] : methods,
    scope: 'read',
    execute: async request => {
      requests.push(request.params)
      fence(request)
      return reply(request)
    },
  })
  const received = []
  const local = make(({ params }) => ({
    ...identity, ok: true, result: { assets: params.nodeIds[0] === 'two' ? [asset('two', 'small'), asset('two', 'different')] : [asset(params.nodeIds[0], 'small')] },
  }), received)
  const ordered = await local.downloadSourceAssets(targets, {}, identity)
  assert.deepEqual(received, [{ pageId: 'A', nodeIds: ['one'] }, { pageId: 'B', nodeIds: ['two'] }, { pageId: 'A', nodeIds: ['three'] }])
  assert.deepEqual(ordered.assets.map(x => x.nodeId), ['one', 'two'])
  assert.equal(ordered.truncated, false)

  const limit = 8 * 1024 * 1024 - 64 * 1024
  const spent = 'a'.repeat(limit / 2 + 1)
  const budgetRequests = []
  const bounded = await make(({ params }) => ({
    ...identity, ok: true, result: { assets: [asset(params.nodeIds[0], params.pageId === 'A' ? spent : spent + 'b')] },
  }), budgetRequests).downloadSourceAssets(targets, {}, identity)
  assert.equal(bounded.truncated, true)
  assert.deepEqual(bounded.assets.map(x => x.nodeId), ['one'])
  assert.equal(budgetRequests.length, 2)

  const rejected = await make(({ params }) => params.pageId === 'A'
    ? { ...identity, ok: true, result: { assets: [asset('one', 'first')] } }
    : { ...identity, ok: false, method: 'raster.sourceAssets', error: { code: 'stale_revision' } }, [])
    .downloadSourceAssets(targets, {}, identity)
  assert.equal(rejected.error.code, 'stale_revision')
  assert.equal(rejected.assets, undefined)

  const legacyRequests = []
  const legacy = await make(() => ({ ...identity, ok: false, method: 'raster.sourceAssets', error: { code: 'invalid_params' } }), legacyRequests, true)
    .downloadSourceAssets(targets, {}, identity)
  assert.deepEqual(legacyRequests, [{ nodeIds: ['one', 'two', 'three'] }])
  assert.equal(legacy.error.code, 'invalid_params')
})

test('get_screenshot refuses stale captures before publishing the image', async t => {
  const png = makePng(1, 1, Buffer.from([17, 39, 235, 255]))
  const { api } = facade({
    'node.find': () => ({ nodes: [{ id: '4:2', pageId: 'page-2' }], total: 1 }),
    'preview.capture': () => ({ revision: 5, mimeType: 'image/png', dataUrl: `data:image/png;base64,${png.toString('base64')}` }),
  }, { scope: 'read' })
  t.after(() => api.close())
  let published = false
  api.publishAsset = () => { published = true }
  const shot = await api.callTool('get_screenshot', { fileKey: FILE_KEY, nodeId: '4:2' })
  assert.equal(shot.error.code, 'stale_revision')
  assert.equal(shot.result, undefined)
  assert.equal(published, false)
})

test('get_design_context fixes paint opacity, reverse flow, gap overrides, alignment, fill stacking, ellipses, and radii (#5911)', () => {
  const solid = (color, opacity = 1, visible = true) => ({ kind: 'solid', color, opacity, visible, angle: 0, stops: [] })
  const base = (id, name, kind, extra = {}) => ({
    id, name, kind, parentId: null, opacity: 1, blend: 'normal', visible: true,
    geometry: { transform: [1, 0, 0, 1, 0, 0], width: 100, height: 40 },
    fills: [], strokes: [], effects: [], shape: {}, sizing: { width: 'fixed', height: 'fixed' }, constraints: {}, tokens: {}, ...extra,
  })
  const context = {
    page: { id: 'page-1', name: 'Cover', background: '#ffffff' },
    rootIds: ['text', 'clear', 'reverse', 'gap', 'negative', 'ellipse', 'capsule'],
    nodes: [
      base('text', 'Text', 'text', {
        fills: [solid('#ff0000'), solid('#0000ff')],
        text: { content: 'Hi', characters: 2, fontSize: 16, style: { weight: 400, lineHeight: 1.2, align: 'center', direction: 'rtl' } },
      }),
      base('clear', 'Clear', 'rectangle', { fills: [solid('#112233', 0)] }),
      base('reverse', 'Reverse', 'frame', { layout: { mode: 'horizontal', reverseFlow: true, gap: 0, lineGap: 0 } }),
      base('gap', 'Gap', 'frame', { layout: { mode: 'horizontal', gap: 8, lineGap: 0 } }),
      base('negative', 'NegativeGap', 'frame', { layout: { mode: 'horizontal', gap: -12, lineGap: 2 } }),
      base('ellipse', 'Ellipse', 'ellipse', { shape: { radii: [0, 0, 0, 0] } }),
      base('capsule', 'Capsule', 'rectangle', { shape: { radii: [1e7, 1e7, 1e7, 1e7] } }),
    ],
  }
  const result = buildLocalDesignContext({ context, variables: [], styles: [] })
  const byName = Object.fromEntries(result.tree.roots.map(node => [node.name, node]))
  assert.ok(byName.Text.classes.includes('text-center'))
  assert.equal(byName.Text.classes.includes('text-right'), false)
  assert.ok(byName.Text.classes.includes('text-[#0000ff]'))
  assert.equal(byName.Text.classes.includes('text-[#ff0000]'), false)
  assert.ok(byName.Clear.classes.includes('bg-[#112233]/0'))
  assert.equal(byName.Clear.classes.includes('bg-[#112233]/1'), false)
  assert.ok(byName.Reverse.classes.includes('flex-row-reverse'))
  assert.equal(byName.Reverse.classes.includes('flex-row'), false)
  assert.ok(byName.Gap.classes.includes('gap-x-[8px]'))
  assert.ok(byName.Gap.classes.includes('gap-y-0'))
  assert.ok(byName.NegativeGap.classes.includes('gap-x-0'))
  assert.ok(byName.NegativeGap.classes.includes('gap-y-[2px]'))
  assert.equal(byName.NegativeGap.classes.some(name => name.includes('[-12px]')), false)
  assert.ok(byName.Ellipse.classes.includes('rounded-full'))
  assert.equal(byName.Capsule.classes.some(name => name.includes('10000000')), false)
  assert.ok(byName.Capsule.classes.includes('rounded-full'))
})

test('get_design_context fixes grid justify-items distribution, linear gradient opacity, top-down images/strokes, and per-side strokes (#7269)', () => {
  const solid = (color, opacity = 1, visible = true) => ({ kind: 'solid', color, opacity, visible, angle: 0, stops: [] })
  const base = (id, name, kind, extra = {}) => ({
    id, name, kind, parentId: null, opacity: 1, blend: 'normal', visible: true,
    geometry: { transform: [1, 0, 0, 1, 0, 0], width: 120, height: 60 },
    fills: [], strokes: [], effects: [], shape: {}, sizing: { width: 'fixed', height: 'fixed' }, constraints: {}, tokens: {}, ...extra,
  })
  const context = {
    page: { id: 'page-1', name: 'R15D', background: '#ffffff' },
    rootIds: [
      'grid-between', 'grid-around', 'grid-evenly', 'grid-center',
      'grad-alpha', 'grad-p3', 'grad-named', 'grad-opaque',
      'multi-img-stroke', 'single-side-obj', 'single-side-arr', 'single-side-key',
    ],
    nodes: [
      base('grid-between', 'GridBetween', 'frame', { layout: { mode: 'grid', columns: 2, justify: 'space-between', align: 'center' } }),
      base('grid-around', 'GridAround', 'frame', { layout: { mode: 'grid', columns: 2, justify: 'space-around' } }),
      base('grid-evenly', 'GridEvenly', 'frame', { layout: { mode: 'grid', columns: 2, justify: 'space-evenly' } }),
      base('grid-center', 'GridCenter', 'frame', { layout: { mode: 'grid', columns: 2, justify: 'center' } }),
      base('grad-alpha', 'GradAlpha', 'rectangle', {
        fills: [{
          kind: 'linear', opacity: 0.25, visible: true, angle: 0,
          stops: [
            { offset: 0, color: '#ff0000', opacity: 0.4 },
            { offset: 1, color: '#0000ff', opacity: 0.1 },
          ],
        }],
      }),
      base('grad-p3', 'GradP3', 'rectangle', {
        fills: [{
          kind: 'linear', opacity: 0.5, visible: true, angle: 90,
          stops: [
            { offset: 0, color: 'color(display-p3 1 0 0)', opacity: 1 },
            { offset: 1, color: 'color(display-p3 0 0 1 / 0.5)', opacity: 0.5 },
          ],
        }],
      }),
      base('grad-named', 'GradNamed', 'rectangle', {
        fills: [{
          kind: 'linear', opacity: 0.5, visible: true, angle: 0,
          stops: [{ offset: 0, color: 'red' }, { offset: 1, color: 'blue' }],
        }],
      }),
      base('grad-opaque', 'GradOpaque', 'rectangle', {
        fills: [{
          kind: 'linear', opacity: 1, visible: true, angle: 0,
          stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
        }],
      }),
      base('multi-img-stroke', 'MultiImgStroke', 'rectangle', {
        fills: [
          { kind: 'image', assetId: 'img-bottom', visible: true, opacity: 1 },
          { kind: 'image', assetId: 'img-top', visible: true, opacity: 1 },
        ],
        strokes: [
          { width: 2, align: 'center', visible: true, paint: solid('#111111'), sides: { bottom: true }, sideWeights: { bottom: 4 } },
          { width: 6, align: 'center', visible: true, paint: solid('#ff0000') },
        ],
      }),
      base('single-side-obj', 'SingleSideObj', 'rectangle', {
        strokes: [
          { width: 2, align: 'center', visible: true, paint: solid('#111111'), sides: { bottom: true }, sideWeights: { bottom: 4 } },
        ],
      }),
      base('single-side-arr', 'SingleSideArr', 'rectangle', {
        strokes: [
          { width: 0, align: 'center', visible: true, paint: solid('#222222'), sideWeights: [1, 0, 4, 0] },
        ],
      }),
      base('single-side-key', 'SingleSideKey', 'rectangle', {
        strokes: [
          { width: 3, align: 'center', visible: true, paint: solid('#333333'), strokeSide: 'left' },
        ],
      }),
    ],
  }
  const result = buildLocalDesignContext({
    context,
    variables: [],
    styles: [],
    options: {
      assetUrls: {
        'img-bottom': { url: 'http://127.0.0.1/bottom.png', constName: 'imgBottom', source: 'remote' },
        'img-top': { url: 'http://127.0.0.1/top.png', constName: 'imgTop', source: 'remote' },
      },
    },
  })
  const byName = Object.fromEntries(result.tree.roots.map(node => [node.name, node]))

  // 1. CSS Grid distribution justify keeps justify-between/around/evenly without illegal justify-items-* classes.
  assert.ok(byName.GridBetween.classes.includes('justify-between'))
  assert.equal(byName.GridBetween.classes.includes('justify-items-between'), false)
  assert.ok(byName.GridAround.classes.includes('justify-around'))
  assert.equal(byName.GridAround.classes.includes('justify-items-around'), false)
  assert.ok(byName.GridEvenly.classes.includes('justify-evenly'))
  assert.equal(byName.GridEvenly.classes.includes('justify-items-evenly'), false)
  assert.ok(byName.GridCenter.classes.includes('justify-center'))
  assert.ok(byName.GridCenter.classes.includes('justify-items-center'))

  // 2. Linear gradient composes paint.opacity * stop.opacity (hex, Display-P3) and flags named-color loss in unmapped.
  assert.ok(byName.GradAlpha.classes.includes('bg-[linear-gradient(90deg,rgba(255,0,0,0.1)_0%,rgba(0,0,255,0.025)_100%)]'))
  assert.equal(result.unmapped.some(u => u.nodeId === 'grad-alpha'), false)
  assert.ok(byName.GradP3.classes.includes('bg-[linear-gradient(180deg,color(display-p3_1_0_0_/_0.5)_0%,color(display-p3_0_0_1_/_0.125)_100%)]'))
  assert.equal(result.unmapped.some(u => u.nodeId === 'grad-p3'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'grad-named' && u.field === 'fills[0].opacity'))
  assert.ok(byName.GradOpaque.classes.includes('bg-[linear-gradient(90deg,#ff0000_0%,#0000ff_100%)]'))

  // 3. Multi-image fills and multi-strokes pick top-most visible layers; per-side strokes emit directional widths.
  assert.equal(byName.MultiImgStroke.image?.constName, 'imgTop')
  assert.equal(byName.MultiImgStroke.image?.url, 'http://127.0.0.1/top.png')
  assert.equal(result.unmapped.some(u => u.nodeId === 'multi-img-stroke' && u.field === 'fills[0]'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'multi-img-stroke' && u.field === 'fills'))
  assert.ok(byName.MultiImgStroke.classes.includes('border-[6px]'))
  assert.ok(byName.MultiImgStroke.classes.includes('border-[#ff0000]'))
  assert.equal(byName.MultiImgStroke.classes.includes('border-[2px]'), false)
  assert.equal(byName.MultiImgStroke.classes.includes('border-[#111111]'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'multi-img-stroke' && u.field === 'strokes'))

  assert.ok(byName.SingleSideObj.classes.includes('border-b-[4px]'))
  assert.ok(byName.SingleSideObj.classes.includes('border-[#111111]'))
  assert.equal(byName.SingleSideObj.classes.includes('border-[2px]'), false)

  assert.ok(byName.SingleSideArr.classes.includes('border-t-[1px]'))
  assert.ok(byName.SingleSideArr.classes.includes('border-b-[4px]'))
  assert.ok(byName.SingleSideArr.classes.includes('border-[#222222]'))
  assert.equal(byName.SingleSideArr.classes.some(c => c.startsWith('border-r-') || c.startsWith('border-l-')), false)

  assert.ok(byName.SingleSideKey.classes.includes('border-l-[3px]'))
  assert.ok(byName.SingleSideKey.classes.includes('border-[#333333]'))
})

test('get_design_context emits valid Tailwind v3 opacity classes, avoids double-alpha, and maps/reports grid placement, dashed strokes, and text decorations (#7388)', () => {
  const solid = (color, opacity = 1, visible = true) => ({ kind: 'solid', color, opacity, visible, angle: 0, stops: [] })
  const base = (id, name, kind, extra = {}) => ({
    id, name, kind, parentId: null, opacity: 1, blend: 'normal', visible: true,
    geometry: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 80 },
    fills: [], strokes: [], effects: [], shape: {}, sizing: { width: 'fixed', height: 'fixed' }, constraints: {}, tokens: {}, ...extra,
  })
  const context = {
    page: { id: 'page-1', name: 'R18C', background: '#ffffff' },
    rootIds: ['grid-root', 'named-alpha', 'stray-grid-child'],
    nodes: [
      base('grid-root', 'GridRoot', 'frame', {
        geometry: { transform: [1, 0, 0, 1, 200, 120], width: 400, height: 300 },
        layout: { mode: 'grid', columns: 2, gap: 16, lineGap: 24, padding: [12, 12, 12, 12] },
        fills: [solid('#2563eb', 0.33)],
        strokes: [{ width: 2, align: 'center', visible: true, dash: [6, 4], paint: solid('#111827', 1) }],
        shape: { radii: [8, 8, 8, 8] },
      }),
      base('span-cell', 'SpanCell', 'rectangle', {
        parentId: 'grid-root',
        sizing: {
          width: 'fixed', height: 'fixed',
          columnSpan: 2, rowSpan: 2, columnStart: 1, rowStart: 1,
          justifySelf: 'center', alignSelf: 'end',
          minWidth: 120, maxWidth: 360, minHeight: 40, maxHeight: 200,
        },
        fills: [solid('color(display-p3 1 0 0 / 0.5)', 0.5)],
      }),
      base('hex8-cell', 'Hex8Cell', 'rectangle', {
        parentId: 'grid-root',
        geometry: { transform: [1, 0, 0, 1, 0, 0], width: 100, height: 50 },
        sizing: { width: 'fixed', height: 'fixed', columnSpan: 14, rowSpan: 8, columnStart: 15, rowStart: 9 },
        fills: [solid('#ff000080', 0.5)],
        strokes: [{ width: 1, align: 'center', visible: true, dash: '4, 2', paint: solid('color(display-p3 0 1 0)', 0.25) }],
      }),
      base('styled-text', 'StyledText', 'text', {
        parentId: 'grid-root',
        geometry: { transform: [1, 0, 0, 1, 0, 0], width: 180, height: 24 },
        fills: [solid('#111827', 0.67)],
        text: {
          content: 'Styled', characters: 6, fontSize: 16,
          style: { weight: 600, lineHeight: 1.5, align: 'start', italic: true, decoration: 'underline', paragraphSpacing: 12 },
        },
      }),
      base('both-dec-text', 'BothDecText', 'text', {
        parentId: 'grid-root',
        fills: [solid('#2563eb', 0.5)],
        text: {
          content: 'Both', characters: 4, fontSize: 14,
          style: { weight: 400, decoration: 'underline line-through' },
        },
      }),
      base('named-alpha', 'NamedAlpha', 'rectangle', {
        fills: [solid('red', 0.4)],
        strokes: [{ width: 2, align: 'center', visible: true, paint: solid('blue', 0.3) }],
      }),
      base('stray-grid-child', 'StrayGridChild', 'rectangle', {
        sizing: { width: 'fixed', height: 'fixed', columnSpan: 2 },
      }),
    ],
  }
  const result = buildLocalDesignContext({ context, variables: [], styles: [] })
  const root = result.tree.roots.find(node => node.name === 'GridRoot')
  const byChild = Object.fromEntries(root.children.map(node => [node.name, node]))
  const namedAlpha = result.tree.roots.find(node => node.name === 'NamedAlpha')

  // 1. Non-5% opacity emits valid Tailwind v3 arbitrary modifier; 5% step retains /50.
  assert.ok(root.classes.includes('bg-[#2563eb]/[0.33]'))
  assert.equal(root.classes.includes('bg-[#2563eb]/33'), false)
  assert.ok(byChild.StyledText.classes.includes('text-[#111827]/[0.67]'))
  assert.equal(byChild.StyledText.classes.includes('text-[#111827]/67'), false)
  assert.ok(byChild.BothDecText.classes.includes('text-[#2563eb]/50'))

  // 2. Display-P3 and 8-digit hex compose alpha via applyAlphaToCssColor with zero double-alpha suffix.
  assert.ok(byChild.SpanCell.classes.includes('bg-[color(display-p3_1_0_0_/_0.25)]'))
  assert.equal(byChild.SpanCell.classes.some(cls => cls.includes(']/50')), false)
  assert.ok(byChild.Hex8Cell.classes.includes('bg-[rgba(255,0,0,0.251)]'))
  assert.equal(byChild.Hex8Cell.classes.some(cls => cls.includes('#ff000080')), false)
  assert.ok(byChild.Hex8Cell.classes.includes('border-[color(display-p3_0_1_0_/_0.25)]'))
  assert.ok(namedAlpha.classes.includes('bg-[red]'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'named-alpha' && u.field === 'fills[0].opacity'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'named-alpha' && u.field === 'strokes[0].paint.opacity'))

  // 3. CSS Grid placement, self-alignment, and min/max bounds map to Tailwind v3 utilities; out-of-grid reports unmapped.
  for (const expected of [
    'col-span-2', 'row-span-2', 'col-start-1', 'row-start-1',
    'justify-self-center', 'self-end',
    'min-w-[120px]', 'max-w-[360px]', 'min-h-[40px]', 'max-h-[200px]',
  ]) {
    assert.ok(byChild.SpanCell.classes.includes(expected), `SpanCell missing ${expected}`)
  }
  for (const expected of ['col-[span_14_/_span_14]', 'row-[span_8_/_span_8]', 'col-start-[15]', 'row-start-[9]']) {
    assert.ok(byChild.Hex8Cell.classes.includes(expected), `Hex8Cell missing ${expected}`)
  }
  assert.ok(result.unmapped.some(u => u.nodeId === 'stray-grid-child' && u.field === 'sizing.grid'))

  // 4. Dashed strokes (array & string) emit border-dashed + unmapped pattern notice; italic/decoration/paragraphSpacing handled.
  assert.ok(root.classes.includes('border-dashed'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'grid-root' && u.field === 'strokes[0].dash'))
  assert.ok(byChild.Hex8Cell.classes.includes('border-dashed'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'hex8-cell' && u.field === 'strokes[0].dash'))
  assert.ok(byChild.StyledText.classes.includes('italic'))
  assert.ok(byChild.StyledText.classes.includes('underline'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'styled-text' && u.field === 'text.style.paragraphSpacing'))
  assert.ok(byChild.BothDecText.classes.includes('[text-decoration-line:underline_line-through]'))
})

test('#7418 get_variable_defs resolves multi-mode aliases, glass/secondaryColor & alias style bindings, per-field Sketch overrides, and get_metadata hides protected pages', async () => {
  const vars = [
    { id: 'var_white', name: 'White', collection: 'col_base', kind: 'color', values: { light: '#ffffff', dark: '#ffffff' } },
    { id: 'var_dark', name: 'Dark', collection: 'col_base', kind: 'color', values: { light: '#111827', dark: '#111827' } },
    { id: 'var_surface', name: 'Surface', collection: 'col_theme', kind: 'color', values: { light: { alias: 'var_white' }, dark: { alias: 'var_dark' } } },
    { id: 'var_glass_tint', name: 'GlassTint', collection: 'col_theme', kind: 'color', values: { light: '#38bdf8' } },
    { id: 'var_noise_sec', name: 'NoiseSecondary', collection: 'col_theme', kind: 'color', values: { light: '#f43f5e' } },
    { id: 'var_style_alias', name: 'StyleSurface', collection: 'col_theme', kind: 'color', values: { light: { alias: 'var_white' }, dark: { alias: 'var_dark' } } },
    { id: 'var_text_size', name: 'HeadingSize', collection: 'col_type', kind: 'number', values: { light: 24 } },
    { id: 'var_shadow_col', name: 'ShadowColor', collection: 'col_theme', kind: 'color', values: { light: '#00000040' } },
  ]
  const styles = [
    {
      id: 'st_glass', kind: 'effect', name: 'Glass',
      value: [
        { kind: 'glass', visible: true, glass: { tintColor: '#38bdf8' } },
        { kind: 'noise', visible: true, noise: { secondaryColor: '#f43f5e' } },
      ],
      bindings: {
        'effects.0.glass.tintColor': 'var_glass_tint',
        'effects.1.noise.secondaryColor': 'var_noise_sec',
      },
    },
    {
      id: 'st_alias_fill', kind: 'paint', name: 'AliasFill',
      value: [{ kind: 'solid', visible: true, color: '#ffffff' }],
      bindings: { 'fills.0.color': 'var_style_alias' },
    },
    {
      id: 'st_text', kind: 'text', name: 'Heading',
      value: { fontSize: 24 },
      bindings: { fontSize: 'var_text_size' },
    },
    {
      id: 'st_shadow', kind: 'effect', name: 'Elevation',
      value: [{ kind: 'dropShadow', visible: true, color: '#00000040' }],
      bindings: { 'effects.0.color': 'var_shadow_col' },
    },
  ]
  const doc = {
    id: 'doc-1',
    name: 'Facade 7418',
    pages: [
      { id: 'page_main', name: 'Main Page', children: ['root_frame'] },
      { id: 'page_ext_lib', name: 'ExtLib', children: ['lib_node'] },
      { id: 'page_internal', name: 'Internal', children: ['int_node'] },
      { id: 'page_aux', name: 'Aux', children: ['aux_node'] },
      { id: 'page_flag', name: 'Flagged', internalOnly: true, children: ['flag_node'] },
    ],
    designSystem: {
      libraries: { lib1: { name: 'ExtLib', pageId: 'page_ext_lib', componentIds: ['lib_node'] } },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: ['page_internal'] },
        sketchAuxiliaryPages: { page_aux: 'Aux' },
      },
    },
  }
  const nodeMap = {
    root_frame: { id: 'root_frame', kind: 'frame', name: 'Root', pageId: 'page_main' },
    light_card: {
      id: 'light_card', kind: 'rectangle', name: 'LightCard', pageId: 'page_main',
      variableModes: { col_theme: 'light' },
      bindings: { 'fills.0.color': 'var_surface' },
      styleRefs: { effects: 'st_glass' },
    },
    dark_card: {
      id: 'dark_card', kind: 'rectangle', name: 'DarkCard', pageId: 'page_main',
      variableModes: { col_theme: 'dark' },
      bindings: { 'fills.0.color': 'var_surface' },
    },
    alias_style_card: {
      id: 'alias_style_card', kind: 'rectangle', name: 'AliasStyleCard', pageId: 'page_main',
      variableModes: { col_theme: 'dark' },
      styleRefs: { fills: 'st_alias_fill' },
    },
    overridden_text: {
      id: 'overridden_text', kind: 'text', name: 'OverriddenText', pageId: 'page_main',
      styleRefs: { textStyle: 'st_text' },
      sketchTextStyleOverridden: true,
    },
    overridden_fill_with_shadow: {
      id: 'overridden_fill_with_shadow', kind: 'rectangle', name: 'ShadowCard', pageId: 'page_main',
      styleRefs: { fills: 'st_alias_fill', effects: 'st_shadow' },
      sketchLayerStyleOverridden: true,
    },
    lib_node: { id: 'lib_node', kind: 'frame', name: 'LibMaster', pageId: 'page_ext_lib' },
  }
  const { api } = facade({
    'document.get': () => doc,
    'page.list': () => ({ pages: doc.pages }),
    'node.find': request => {
      if (request.params.rootId === 'root_frame') {
        return {
          nodes: ['root_frame', 'light_card', 'dark_card', 'alias_style_card', 'overridden_text', 'overridden_fill_with_shadow']
            .map(id => ({ id, kind: nodeMap[id].kind, pageId: 'page_main' })),
          total: 6, nextCursor: null,
        }
      }
      return {
        nodes: Object.values(nodeMap).map(n => ({ id: n.id, kind: n.kind, pageId: n.pageId })),
        total: Object.keys(nodeMap).length, nextCursor: null,
      }
    },
    'node.get': request => ({ node: nodeMap[request.params.id], pageId: nodeMap[request.params.id]?.pageId, parentId: 'root_frame' }),
    'variable.list': () => vars,
    'style.list': () => styles,
    'variable.resolve': request => {
      const { variableId, nodeId } = request.params
      const isDark = nodeId === 'dark_card' || nodeId === 'alias_style_card'
      if (variableId === 'var_surface' || variableId === 'var_style_alias') {
        return { value: isDark ? '#111827' : '#ffffff', modes: { col_theme: isDark ? 'dark' : 'light' } }
      }
      const literalMap = {
        var_glass_tint: '#38bdf8',
        var_noise_sec: '#f43f5e',
        var_shadow_col: '#00000040',
        var_text_size: 24,
      }
      return { value: literalMap[variableId] ?? '#000000', modes: { col_theme: 'light' } }
    },
  }, { methods: [...METHODS, 'variable.resolve'] })

  // 1-4. get_variable_defs on root_frame:
  const defs = ok(await api.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: 'root_frame' })).result

  // Multi-mode alias variable Surface resolves to primitive string in variableDefs, never { alias: ... }.
  assert.equal(typeof defs.variableDefs.Surface, 'string')
  assert.equal(defs.variableDefs.Surface, '#ffffff')
  const surfaceEntry = defs.variables.find(v => v.id === 'var_surface')
  assert.equal(surfaceEntry.resolvedValues.length, 2)

  // Glass tintColor and noise secondaryColor style bindings are included.
  assert.equal(defs.variableDefs.GlassTint, '#38bdf8')
  assert.equal(defs.variableDefs.NoiseSecondary, '#f43f5e')
  assert.ok(defs.variables.some(v => v.id === 'var_glass_tint'))
  assert.ok(defs.variables.some(v => v.id === 'var_noise_sec'))

  // Style-level alias variable is included and resolved.
  assert.equal(defs.variableDefs.StyleSurface, '#111827')
  assert.ok(defs.variables.some(v => v.id === 'var_style_alias'))

  // sketchTextStyleOverridden excludes st_text and var_text_size.
  assert.equal(defs.styles.some(s => s.id === 'st_text'), false)
  assert.equal(defs.variables.some(v => v.id === 'var_text_size'), false)
  assert.equal(Object.hasOwn(defs.variableDefs, 'HeadingSize'), false)

  // sketchLayerStyleOverridden on ShadowCard keeps active st_shadow and var_shadow_col.
  assert.ok(defs.styles.some(s => s.id === 'st_shadow'))
  assert.ok(defs.variables.some(v => v.id === 'var_shadow_col'))
  assert.equal(defs.variableDefs.ShadowColor, '#00000040')

  // Verify unresolved alias without variable.resolve still projects primitive instead of { alias }.
  const { api: noResolveApi } = facade({
    'document.get': () => doc,
    'page.list': () => ({ pages: doc.pages }),
    'node.find': () => ({ nodes: [{ id: 'light_card', kind: 'rectangle', pageId: 'page_main' }], total: 1, nextCursor: null }),
    'node.get': () => ({ node: nodeMap.light_card, pageId: 'page_main', parentId: 'root_frame' }),
    'variable.list': () => vars,
    'style.list': () => styles,
  })
  const noResolveDefs = ok(await noResolveApi.callTool('get_variable_defs', { fileKey: FILE_KEY, nodeId: 'light_card' })).result
  assert.equal(noResolveDefs.variableDefs.Surface, '#ffffff')

  // 5. get_metadata excludes external library, Figma internal, Sketch auxiliary, and internalOnly pages.
  const meta = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY })).result
  assert.deepEqual(meta.pages, [{ id: '0:1', name: 'Main Page' }])
  assert.doesNotMatch(meta.xml, /ExtLib|Internal|Aux|Flagged/)

  // Protected page index 0:2 is not resolved to ExtLib.
  const unknownPage = ok(await api.callTool('get_metadata', { fileKey: FILE_KEY, nodeId: '0:2' })).result
  assert.equal(unknownPage.scope, 'pages')
  assert.equal(unknownPage.unresolvedNodeId, '0:2')
  assert.deepEqual(unknownPage.pages, [{ id: '0:1', name: 'Main Page' }])
})

test('get_design_context filters non-variable metadata bindings, avoids text box borders, flags top non-solid/stacked text fills, and handles grid tracks, alignContent, and variableModes (#7492)', () => {
  const solid = (color, opacity = 1, visible = true) => ({ kind: 'solid', color, opacity, visible, angle: 0, stops: [] })
  const linear = (c1, c2, visible = true, opacity = 1) => ({
    kind: 'linear', opacity, visible, angle: 0,
    stops: [{ offset: 0, color: c1, opacity: 1 }, { offset: 1, color: c2, opacity: 1 }],
  })
  const base = (id, name, kind, extra = {}) => ({
    id, name, kind, parentId: null, opacity: 1, blend: 'normal', visible: true,
    geometry: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 60 },
    fills: [], strokes: [], effects: [], shape: {}, sizing: { width: 'fixed', height: 'fixed' }, constraints: {}, tokens: {}, ...extra,
  })
  const context = {
    page: { id: 'page-1', name: 'R19K', background: '#ffffff' },
    rootIds: ['n_frame', 'wrap_sketch', 'wrap_bad', 'grid_minmax', 'grid_bad', 'txt_img', 'txt_multi_solid', 'txt_hidden_grad', 'txt_stroke_variants', 'box_stroke'],
    nodes: [
      base('n_frame', 'Frame', 'frame', {
        geometry: { transform: [1, 0, 0, 1, 0, 0], width: 320, height: 200 },
        layout: {
          mode: 'grid', columns: 2, gap: 12, lineGap: 16, padding: [16, 16, 16, 16],
          gridColumns: [{ mode: 'fixed', value: 100 }, { mode: 'flex', value: 2 }],
          gridRows: [{ mode: 'fixed', value: 48 }, { mode: 'hug' }],
          alignContent: 'space-between',
        },
        fills: [solid('#ffffff')],
        shape: { radii: [8, 8, 8, 8] },
        tokens: {
          bindings: {
            'fills.0.color': 'var_bg',
            opacity: 'var_missing',
            sketchLayerFlags: '{"clippingBehavior":1}',
            sketchSmartLayout: '{"axis":0,"anchor":1}',
            sketchExportIncludedLayerIds: '["n_txt"]',
            sketchExportPresetBindings: '["png"]',
            sketchExportFormatFields: '{}',
            sketchOmitFrameFillInExport: 'true',
            prototypeDevicePreset: 'iphone-15',
            figOverlayFrameSettings: '{"overlayPositionType":"CENTER"}',
            exportGroupContentsOnly: 'true',
            sliceBackgroundColor: '#ffffff',
            sourceWeightAxes: '[]',
          },
          variableModes: { col_brand: 'Dark' },
        },
      }),
      base('n_txt', 'Heading', 'text', {
        parentId: 'n_frame',
        geometry: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 32 },
        fills: [solid('#ff0000'), linear('#2563eb', '#9333ea')],
        strokes: [{ width: 2, align: 'center', visible: true, paint: solid('#111111') }],
        text: { content: 'Gradient', characters: 8, fontSize: 20, style: { weight: 700, lineHeight: 1.4 } },
      }),
      base('wrap_sketch', 'WrapSketch', 'frame', {
        layout: { mode: 'horizontal', wrap: true, sketchWrapAlignment: 'center' },
        variableModes: { col_density: 'Compact' },
      }),
      base('wrap_bad', 'WrapBad', 'frame', {
        layout: { mode: 'horizontal', wrap: true, alignContent: 'baseline' },
      }),
      base('grid_minmax', 'GridMinMax', 'frame', {
        layout: {
          mode: 'grid', columns: 2,
          gridColumns: [{ mode: 'flex', value: 1, min: 120 }, { mode: 'hug', max: 240 }],
          gridRows: [{ mode: 'fixed', value: 32, min: 24, max: 64 }],
        },
      }),
      base('grid_bad', 'GridBad', 'frame', {
        layout: { mode: 'grid', columns: 2, gridColumns: [{ mode: 'subgrid' }], gridRows: [{ mode: 'invalid' }] },
      }),
      base('txt_img', 'ImageText', 'text', {
        fills: [solid('#00ff00'), { kind: 'image', assetId: 'img-1', visible: true, opacity: 1 }],
        text: { content: 'Photo', characters: 5, fontSize: 18, style: { weight: 600, lineHeight: 1.2 } },
      }),
      base('txt_multi_solid', 'MultiSolidText', 'text', {
        fills: [solid('#ff0000'), solid('#0000ff')],
        text: { content: 'Stacked', characters: 7, fontSize: 16, style: { weight: 500, lineHeight: 1.2 } },
      }),
      base('txt_hidden_grad', 'HiddenGradText', 'text', {
        fills: [solid('#222222'), linear('#2563eb', '#9333ea', false)],
        text: { content: 'Clean', characters: 5, fontSize: 16, style: { weight: 400, lineHeight: 1.2 } },
      }),
      base('txt_stroke_variants', 'TextStrokeVariants', 'text', {
        fills: [solid('#111111')],
        strokes: [
          { width: 1, align: 'center', visible: true, paint: solid('#999999') },
          { width: 3, align: 'outside', visible: true, dash: [4, 2], paint: solid('#ff0000', 0.5) },
        ],
        text: { content: 'Outlined', characters: 8, fontSize: 24, style: { weight: 700, lineHeight: 1.2 } },
      }),
      base('box_stroke', 'BoxStroke', 'rectangle', {
        strokes: [{ width: 2, align: 'center', visible: true, paint: solid('#111111') }],
      }),
    ],
  }
  const result = buildLocalDesignContext({
    context,
    variables: [{ id: 'var_bg', name: 'Surface', collection: 'col_brand', values: { Light: '#ffffff', Dark: '#0f172a' } }],
    styles: [],
  })
  const byId = new Map()
  const visit = n => { byId.set(n.id, n); for (const c of n.children) visit(c) }
  for (const r of result.tree.roots) visit(r)

  // 1. Internal non-variable receipt keys never leak into usedVariables or unmapped; real missing vars still report.
  assert.deepEqual(result.usedVariables, ['var_bg', 'var_missing'])
  assert.equal(result.unmapped.some(u => /sketch|prototype|figOverlay|exportGroup|sliceBackground|sourceWeight/.test(u.field)), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'n_frame' && u.field === 'tokens.bindings.opacity' && u.value === 'var_missing'))
  assert.equal(result.unmapped.some(u => u.nodeId === 'n_frame' && u.field === 'tokens.bindings.fills.0.color'), false)

  // 2. Text strokes emit -webkit-text-stroke and NEVER box-model border-* classes; non-text boxes keep border-*.
  const heading = byId.get('n_txt')
  assert.ok(heading.classes.includes('[-webkit-text-stroke:2px_#111111]'))
  assert.equal(heading.classes.some(c => c.startsWith('border')), false)
  const headingTag = result.code.split('\n').find(line => line.includes('data-node-id={"n_txt"}'))
  assert.ok(headingTag && headingTag.includes('<p ') && headingTag.includes('[-webkit-text-stroke:2px_#111111]') && !headingTag.includes('border-'))
  const variants = byId.get('txt_stroke_variants')
  assert.ok(variants.classes.includes('[-webkit-text-stroke:3px_rgba(255,0,0,0.5)]'))
  assert.equal(variants.classes.some(c => c.startsWith('border')), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'txt_stroke_variants' && u.field === 'strokes[0].dash'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'txt_stroke_variants' && u.field === 'strokes[0].align'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'txt_stroke_variants' && u.field === 'strokes'))
  const box = byId.get('box_stroke')
  assert.ok(box.classes.includes('border-[2px]'))
  assert.ok(box.classes.includes('border-[#111111]'))

  // 3. Topmost non-solid / stacked visible text fills emit explicit unmapped and never fall back to underlying solid.
  assert.equal(heading.classes.includes('text-[#ff0000]'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'n_txt' && u.field === 'fills'))
  const imgText = byId.get('txt_img')
  assert.equal(imgText.classes.includes('text-[#00ff00]'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'txt_img' && u.field === 'fills'))
  const multiSolid = byId.get('txt_multi_solid')
  assert.ok(multiSolid.classes.includes('text-[#0000ff]'))
  assert.equal(multiSolid.classes.includes('text-[#ff0000]'), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'txt_multi_solid' && u.field === 'fills'))
  const hiddenGrad = byId.get('txt_hidden_grad')
  assert.ok(hiddenGrad.classes.includes('text-[#222222]'))
  assert.equal(result.unmapped.some(u => u.nodeId === 'txt_hidden_grad' && u.field === 'fills'), false)

  // 4. Non-uniform Grid tracks, alignContent/sketchWrapAlignment, and node variableModes are handled explicitly.
  const frame = byId.get('n_frame')
  assert.ok(frame.classes.includes('grid-cols-[100px_2fr]'))
  assert.ok(frame.classes.includes('grid-rows-[48px_auto]'))
  assert.equal(frame.classes.includes('grid-cols-[repeat(2,minmax(0,1fr))]'), false)
  assert.ok(frame.classes.includes('content-between'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'n_frame' && u.field === 'tokens.variableModes'))

  const wrapSketch = byId.get('wrap_sketch')
  assert.ok(wrapSketch.classes.includes('flex-wrap'))
  assert.ok(wrapSketch.classes.includes('content-center'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'wrap_sketch' && u.field === 'tokens.variableModes'))

  assert.ok(result.unmapped.some(u => u.nodeId === 'wrap_bad' && u.field === 'layout.alignContent'))

  const gridMinMax = byId.get('grid_minmax')
  assert.ok(gridMinMax.classes.includes('grid-cols-[minmax(120px,1fr)_minmax(auto,240px)]'))
  assert.ok(gridMinMax.classes.includes('grid-rows-[minmax(24px,64px)]'))

  const gridBad = byId.get('grid_bad')
  assert.equal(gridBad.classes.some(c => c.startsWith('grid-cols-')), false)
  assert.equal(gridBad.classes.some(c => c.startsWith('grid-rows-')), false)
  assert.ok(result.unmapped.some(u => u.nodeId === 'grid_bad' && u.field === 'layout.gridColumns'))
  assert.ok(result.unmapped.some(u => u.nodeId === 'grid_bad' && u.field === 'layout.gridRows'))
})

test('metadata XML rejects duplicate and cyclic ids and serializes deep trees without recursion', () => {
  for (const nodes of [
    [{ id: 'a' }, { id: 'a', parentId: 'a' }],
    [{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }],
    [{ id: 'root' }, { id: 'a', parentId: 'a' }],
  ]) assert.throws(() => metadataXml(nodes), { code: 'invalid_document_snapshot' })
  const chain = Array.from({ length: 6000 }, (_, i) => ({ id: String(i), parentId: String(i - 1), kind: 'frame' }))
  const xml = metadataXml(chain)
  assert.equal(xml.match(/<frame /g).length, chain.length)
  assert.equal(xml.match(/<\/frame>/g).length, chain.length - 1)
})

test('context rejects parent cycles and selects only the outermost requested roots', () => {
  const nodes = [{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }]
  for (const rootIds of [undefined, ['a'], ['outside']]) {
    assert.throws(() => buildLocalDesignContext({ context: { nodes: [...nodes, { id: 'outside' }], rootIds } }),
      { code: 'invalid_document_snapshot' })
  }
  const chain = Array.from({ length: 500 }, (_, i) => ({ id: String(i), parentId: String(i - 1), kind: 'frame' }))
  const result = buildLocalDesignContext({ context: { nodes: chain, rootIds: ['499', '0', '2', '2'] } })
  assert.deepEqual(result.tree.roots.map(n => n.id), ['0'])
  assert.equal(result.code.match(/data-node-id=/g).length, 501)
  assert.equal(result.tree.roots[0].children[0].children[0].classes.filter(c => c.startsWith('w-[')).length, 1)
})

test('context protects JSX attributes and asset declarations while retaining valid display-p3 and names', () => {
  const nodes = [
    { id: 'a', kind: 'rectangle', fills: [{ kind: 'solid', color: 'color(srgb 1 0 ]" data-invalid="1" x="[ 0)' }] },
    { id: 'b', kind: 'rectangle', fills: [{ kind: 'image', assetId: 'img' }] },
    { id: 'c', kind: 'rectangle', fills: [{ kind: 'solid', color: 'color(display-p3 1 0.5 0 / 0.25)' }] },
  ]
  const render = constName => buildLocalDesignContext({ context: { nodes },
    options: { assetUrls: { img: { constName, url: 'http://127.0.0.1/example.png' } } } })
  for (const name of ['img1 = 1; invalid(); //', '1abc', 'const', 'Design']) {
    const result = render(name)
    assert.doesNotMatch(result.code, /data-invalid|const |<img /)
    assert.ok(result.unmapped.some(entry => entry.nodeId === 'b' && entry.field === 'fills[0]'))
    assert.match(result.code, /color\(display-p3_1_0.5_0_\/_0.25\)/)
  }
  assert.match(render('img1').code, /const img1 = /)
})

test('context records unsupported spacing and clamps dimensions and opacity without collapsing lines', () => {
  const result = buildLocalDesignContext({ context: { nodes: [
    { id: 'frame', kind: 'frame', layout: { mode: 'horizontal', gap: -12, lineGap: -3 }, width: -1, height: -2, opacity: -0.5 },
    { id: 't', parentId: 'frame', kind: 'text', text: { content: 'One\nTwo' } },
    { id: 'u', parentId: 'frame', kind: 'text', text: { content: 'A\r\nB', style: { wrap: false } } },
  ] } })
  assert.doesNotMatch(result.code, /(?:w|h|opacity)-\[-/)
  assert.match(result.code, /whitespace-pre-wrap/)
  assert.ok(result.tree.roots[0].children[1].classes.includes('whitespace-pre'))
  for (const field of ['layout.gap', 'layout.lineGap', 'geometry.width', 'geometry.height', 'opacity']) {
    assert.ok(result.unmapped.some(entry => entry.field === field), field)
  }
})

test('context reports caps and resolves bindings beyond the first 256 catalog entries', () => {
  const nodes = Array.from({ length: 505 }, (_, i) => ({ id: String(i), kind: 'frame' }))
  nodes[0].tokens = { bindings: { opacity: 'v259' }, styleRefs: { fill: 'v258' } }
  const catalog = Array.from({ length: 260 }, (_, i) => ({ id: 'v' + i }))
  const result = buildLocalDesignContext({ context: { nodes }, variables: catalog, styles: { styles: catalog } })
  assert.equal(result.truncated, true)
  assert.equal(result.nodeCount, 500)
  assert.ok(result.warnings.some(w => w.code === 'NODES_TRUNCATED'))
  assert.ok(result.warnings.some(w => w.code === 'CATALOG_TRUNCATED'))
  assert.equal(result.unmapped.some(entry => entry.field.startsWith('tokens.')), false)
  assert.ok(result.variables.length === 256 && result.variables.some(entry => entry.id === 'v259'))
  assert.ok(result.styles.length === 256 && result.styles.some(entry => entry.id === 'v258'))
})

test('facade guards library ownership, node ids, preview bytes and finite operation fields', async () => {
  const { libraryFor, bytesFromPreview, downloadNodeIds } = await import('../src/figma-facade-helpers.mjs')
  assert.equal(libraryFor('__proto__/btn', {}), null)
  assert.equal(libraryFor({ libraryKey: '__proto__' }, {}), null)
  assert.equal(libraryFor('kit/btn', { kit: { name: 'Kit' } }).name, 'Kit')
  for (const id of ['.', '..', '---']) assert.ok(downloadNodeIds(undefined, [id]).error)
  assert.deepEqual(downloadNodeIds('1-2,logo.v2').ids, ['1:2', 'logo.v2'])
  const preview = data => bytesFromPreview({ dataUrl: 'data:image/png;base64,' + data }, 'image/png')
  for (const data of ['', 'AB==', 'a??=', 'AQ==']) assert.equal(preview(data), null)
  const validPngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.deepEqual(preview(validPngHeader.toString('base64')), validPngHeader)
  for (const patch of [{ width: -2 }, { height: NaN }, { opacity: 2 }, { opacity: -1 }, { x: '2' }]) {
    assert.ok(validateFigmaOperation({ op: 'create', kind: 'rectangle', ...patch }))
    assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'a', ...patch }))
  }
  for (const bad of [NaN, null, '1', Infinity]) {
    assert.ok(validateFigmaOperation({ op: 'update', nodeId: 'a', transform: [1, 0, 0, 1, bad, 0] }))
  }
  for (const op of ['delete', 'move', 'select']) {
    const args = op === 'move' ? { op, parentId: 'frame' } : { op }
    for (const nodeIds of [[123, null], [' '], Array(1)]) assert.ok(validateFigmaOperation({ ...args, nodeIds }))
    assert.equal(validateFigmaOperation({ ...args, nodeIds: ['a'] }), null)
    if (op !== 'select') assert.ok(validateFigmaOperation({ ...args, nodeIds: [] }))
  }
  assert.equal(validateFigmaOperation({ op: 'update', nodeId: 'a', transform: [1, 0, 0, 1, -1, 0], opacity: 0 }), null)
})
