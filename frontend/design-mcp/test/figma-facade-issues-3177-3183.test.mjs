import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { TemporaryAssetStore, startTemporaryAssetServer } from '../src/figma-assets.mjs'
import {
  FIGMA_MCP_INSTRUCTIONS,
  FigmaFacade,
  fileKeyForDocument,
  spokenNodeId,
} from '../src/figma-facade.mjs'
import { DesignMcpServer } from '../src/server.mjs'

const FILE_KEY = fileKeyForDocument('doc-1')
const ALL_METHODS = [
  'document.get', 'page.list', 'node.find', 'node.get', 'selection.get',
  'context.get', 'variable.list', 'variable.resolve', 'style.list',
  'preview.capture', 'vector.export', 'raster.sourceAssets', 'batch.apply',
].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, mutates: name === 'batch.apply' }))

function makeEnvelope(request, result) {
  if (result && typeof result === 'object' && result.ok === false) return result
  return {
    ok: true,
    method: request.method,
    documentId: 'doc-1',
    session: 1,
    revision: 4,
    result,
  }
}

function startStdioMcpServer(api) {
  const input = new PassThrough()
  const output = new PassThrough()
  const server = new DesignMcpServer({
    input,
    output,
    diagnostics: new PassThrough(),
    backend: api,
    instructions: FIGMA_MCP_INSTRUCTIONS,
  }).start()
  const pending = new Map()
  let buffer = ''
  output.setEncoding('utf8')
  output.on('data', chunk => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && pending.has(msg.id)) {
        const resolve = pending.get(msg.id)
        pending.delete(msg.id)
        resolve(msg)
      }
    }
  })
  const send = msg => {
    input.write(`${JSON.stringify(msg)}\n`)
  }
  const rpc = (id, method, params) => new Promise(resolve => {
    pending.set(id, resolve)
    send({ jsonrpc: '2.0', id, method, params })
  })
  return {
    server,
    async init() {
      const initRes = await rpc(1, 'initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'regression-test', version: '1' },
      })
      assert.equal(initRes.error, undefined)
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    },
    call(id, name, args) {
      return rpc(id, 'tools/call', { name, arguments: args })
    },
    async close() {
      await server.close()
    },
  }
}

test('#3183: download_assets shares byte and entry budgets across renders, raw images, and SVGs with 0 dead 404 URLs', async t => {
  const token = 'ab'.repeat(16)
  const store = new TemporaryAssetStore({ maxEntries: 64, maxBytes: 32 * 1024 * 1024 })
  const assetServer = await startTemporaryAssetServer({ token, store })
  t.after(() => assetServer.close())

  // 8 x 4 MiB renders (= exact 32 MiB store capacity) + 8 x 512 KiB raw images
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const fourMiBBuf = Buffer.alloc(4 * 1024 * 1024, 0x42)
  pngSig.copy(fourMiBBuf)
  const fourMiB = fourMiBBuf.toString('base64')
  const raw512KiBBuf = Buffer.alloc(512 * 1024, 0x24)
  pngSig.copy(raw512KiBBuf)
  const raw512KiB = raw512KiBBuf.toString('base64')
  const ids = Array.from({ length: 8 }, (_, idx) => `1:${idx + 1}`)

  const api = new FigmaFacade({
    methods: ALL_METHODS,
    scope: 'read',
    assets: store,
    assetBaseUrl: assetServer.url,
    assetRequiresBearer: true,
    execute: async request => {
      if (request.method === 'document.get') return makeEnvelope(request, { id: 'doc-1' })
      if (request.method === 'page.list') return makeEnvelope(request, { pages: [{ id: 'page-1', name: 'Page 1' }] })
      if (request.method === 'node.find') {
        return makeEnvelope(request, {
          nodes: ids.map(id => ({ id, kind: 'frame', name: `Artboard ${id}`, parentId: 'page-1' })),
          total: ids.length,
          nextCursor: null,
        })
      }
      if (request.method === 'node.get') {
        return makeEnvelope(request, { node: { id: request.params.id, kind: 'frame', exportSettings: [] } })
      }
      if (request.method === 'preview.capture') {
        return makeEnvelope(request, {
          mimeType: 'image/png',
          width: 1024,
          height: 1024,
          naturalWidth: 1024,
          naturalHeight: 1024,
          dataUrl: `data:image/png;base64,${fourMiB}`,
        })
      }
      if (request.method === 'raster.sourceAssets') {
        return makeEnvelope(request, {
          rawImagesTruncated: false,
          assets: ids.map(nodeId => ({ nodeId, mimeType: 'image/png', base64: raw512KiB })),
        })
      }
      return makeEnvelope(request, {})
    },
  })
  t.after(() => api.close())

  const fullBatch = await api.callTool('download_assets', {
    fileKey: FILE_KEY,
    nodeId: ids.join(','),
    defaultFormat: 'png',
    defaultScale: 1,
  })
  assert.equal(fullBatch.ok, true)
  assert.equal(fullBatch.result.exports.length, 8)
  assert.equal(fullBatch.result.rawImages.length, 0)
  assert.equal(fullBatch.result.rawImagesTruncated, true)
  assert.equal(fullBatch.result.truncated, true)

  const urls = [
    ...fullBatch.result.exports.map(item => item.url),
    ...fullBatch.result.rawImages.map(item => item.url),
    ...fullBatch.result.svgAssets.map(item => item.url),
  ]
  assert.equal(urls.length, 8)
  for (const url of urls) {
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(res.status, 200, `expected HTTP 200 for ${url}, got ${res.status}`)
    const body = Buffer.from(await res.arrayBuffer())
    assert.equal(body.length, 4 * 1024 * 1024)
  }

  // Entry-count cap test: store maxEntries = 10 with 8 small renders + 8 raw images + 3 vector SVGs
  const entryStore = new TemporaryAssetStore({ maxEntries: 10, maxBytes: 32 * 1024 * 1024 })
  const entryServer = await startTemporaryAssetServer({ token, store: entryStore })
  t.after(() => entryServer.close())
  const smallPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]).toString('base64')
  const entryNodes = [
    ...ids.map(id => ({ id, kind: 'frame', name: `Card ${id}`, parentId: 'page-1' })),
    { id: '2:1', kind: 'vector', name: 'Icon 1', parentId: '1:1' },
    { id: '2:2', kind: 'vector', name: 'Icon 2', parentId: '1:2' },
    { id: '2:3', kind: 'vector', name: 'Icon 3', parentId: '1:3' },
  ]
  const entryApi = new FigmaFacade({
    methods: ALL_METHODS,
    scope: 'read',
    assets: entryStore,
    assetBaseUrl: entryServer.url,
    assetRequiresBearer: true,
    execute: async request => {
      if (request.method === 'document.get') return makeEnvelope(request, { id: 'doc-1' })
      if (request.method === 'page.list') return makeEnvelope(request, { pages: [{ id: 'page-1', name: 'Page 1' }] })
      if (request.method === 'node.find') return makeEnvelope(request, { nodes: entryNodes, total: entryNodes.length, nextCursor: null })
      if (request.method === 'node.get') return makeEnvelope(request, { node: { id: request.params.id, kind: 'frame', exportSettings: [] } })
      if (request.method === 'preview.capture') {
        return makeEnvelope(request, { mimeType: 'image/png', width: 4, height: 4, dataUrl: `data:image/png;base64,${smallPng}` })
      }
      if (request.method === 'vector.export') return makeEnvelope(request, { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
      if (request.method === 'raster.sourceAssets') {
        return makeEnvelope(request, {
          rawImagesTruncated: false,
          assets: ids.map(nodeId => ({ nodeId, mimeType: 'image/png', base64: smallPng })),
        })
      }
      return makeEnvelope(request, {})
    },
  })
  t.after(() => entryApi.close())

  const capped = await entryApi.callTool('download_assets', {
    fileKey: FILE_KEY,
    nodeId: ids.join(','),
    defaultFormat: 'png',
    defaultScale: 1,
  })
  assert.equal(capped.ok, true)
  assert.equal(capped.result.exports.length, 8)
  assert.equal(capped.result.rawImages.length, 2)
  assert.equal(capped.result.svgAssets.length, 0)
  assert.equal(capped.result.rawImagesTruncated, true)
  assert.equal(capped.result.svgAssetsTruncated, true)
  assert.equal(capped.result.truncated, true)
  const cappedUrls = [
    ...capped.result.exports.map(item => item.url),
    ...capped.result.rawImages.map(item => item.url),
    ...capped.result.svgAssets.map(item => item.url),
  ]
  assert.equal(cappedUrls.length, 10)
  for (const url of cappedUrls) {
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(res.status, 200, `expected HTTP 200 for capped URL ${url}`)
  }
})

test('#3180: get_metadata succeeds through DesignMcpServer for 550, 600, 800, 2000 nodes and byte-caps oversized XML cleanly', async t => {
  const buildNodes = (count, namePrefix = 'Layer') => Array.from({ length: count }, (_, idx) => ({
    id: `1:${idx + 1}`,
    name: `${namePrefix} ${idx + 1}`,
    kind: 'rectangle',
    parentId: 'page-1',
    x: (idx % 20) * 40,
    y: Math.floor(idx / 20) * 40,
    width: 32,
    height: 24,
    transform: [1, 0, 0, 1, (idx % 20) * 40, Math.floor(idx / 20) * 40],
    worldBounds: { x: (idx % 20) * 40, y: Math.floor(idx / 20) * 40, width: 32, height: 24 },
  }))

  let currentNodes = []
  const api = new FigmaFacade({
    methods: ALL_METHODS,
    scope: 'read',
    execute: async request => {
      if (request.method === 'document.get') return makeEnvelope(request, { id: 'doc-1' })
      if (request.method === 'page.list') return makeEnvelope(request, { pages: [{ id: 'page-1', name: 'Main Page' }] })
      if (request.method === 'node.find') {
        const start = request.params.cursor ? Number(request.params.cursor) : 0
        const limit = request.params.limit || 1000
        const slice = currentNodes.slice(start, start + limit)
        const nextCursor = start + limit < currentNodes.length ? String(start + limit) : null
        return makeEnvelope(request, { nodes: slice, total: currentNodes.length, nextCursor })
      }
      return makeEnvelope(request, {})
    },
  })
  t.after(() => api.close())
  const client = startStdioMcpServer(api)
  t.after(() => client.close())
  await client.init()

  let nextId = 10
  // Small outlines (<= 200 nodes) preserve nodes[] for existing callers
  currentNodes = buildNodes(50)
  const small = await client.call(nextId++, 'get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })
  assert.equal(small.result.isError, false)
  assert.equal(small.result.structuredContent.result.nodes.length, 51)
  assert.equal(small.result.structuredContent.result.nodesOmitted, undefined)

  for (const count of [550, 600, 800, 2000]) {
    currentNodes = buildNodes(count)
    const msg = await client.call(nextId++, 'get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })
    assert.equal(msg.error, undefined, `unexpected JSON-RPC error at ${count} nodes`)
    assert.equal(msg.result.isError, false, `expected ok response at ${count} nodes, got ${JSON.stringify(msg.result.structuredContent?.error)}`)
    const payload = msg.result.structuredContent.result
    assert.equal(payload.scope, 'page')
    assert.equal(payload.truncated, false)
    assert.equal(payload.nodesOmitted, true)
    assert.equal(payload.nodes, undefined)
    assert.equal(payload.nodeCount, count + 1)
    assert.match(payload.xml, /^<canvas id="0:1" name="Main Page">.*<\/canvas>$/)
    assert.ok(payload.xml.includes(`id="1:${count}"`), `XML at ${count} nodes must include last node`)
  }

  // 2500 nodes -> stops cleanly at 2000 nodes with truncated: true and nextCursor
  currentNodes = buildNodes(2500)
  const over2k = await client.call(nextId++, 'get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })
  assert.equal(over2k.result.isError, false)
  assert.equal(over2k.result.structuredContent.result.truncated, true)
  assert.equal(over2k.result.structuredContent.result.nodeCount, 2001)
  assert.equal(over2k.result.structuredContent.result.nextCursor, '2000')

  // 2000 nodes with 260-char names (~650 KiB XML) -> byte budget caps XML cleanly without result_too_large
  currentNodes = buildNodes(2000, 'VeryLongDescriptiveComponentLayerName'.repeat(7))
  const huge = await client.call(nextId++, 'get_metadata', { fileKey: FILE_KEY, nodeId: '0:1' })
  assert.equal(huge.result.isError, false, `expected budget-truncated ok response, got ${JSON.stringify(huge.result.structuredContent?.error)}`)
  const hugePayload = huge.result.structuredContent.result
  assert.equal(hugePayload.truncated, true)
  assert.equal(hugePayload.nodesOmitted, true)
  assert.ok(hugePayload.nodeCount > 1 && hugePayload.nodeCount < 2001)
  assert.match(hugePayload.xml, /^<canvas id="0:1" name="Main Page">.*<\/canvas>$/)
})

test('#3177: concurrent tools/call pagination shares nodeIndex safely without false exhausted/not_found', async t => {
  const pages = [{ id: 'page-1', name: 'Big Page' }]
  const makePage = (pageNum, startIdx) => Array.from({ length: 1000 }, (_, i) => ({
    id: `n-${startIdx + i}`,
    name: `Page${pageNum}-Node${startIdx + i}`,
    kind: 'rectangle',
    parentId: 'page-1',
    width: 20,
    height: 20,
  }))
  const page1Nodes = makePage(1, 1)
  const page2Nodes = makePage(2, 1001)
  const page3Nodes = makePage(3, 2001)
  const allNodes = new Map([...page1Nodes, ...page2Nodes, ...page3Nodes].map(n => [n.id, n]))

  const page2Target = page2Nodes[500] // n-1501
  const page3Target = page3Nodes[800] // n-2801
  const spokenPage2 = spokenNodeId(page2Target.id, pages)
  const spokenPage3 = spokenNodeId(page3Target.id, pages)

  const findCursors = []
  let releasePage0
  let page0Entered
  const page0Gate = new Promise(resolve => { releasePage0 = resolve })
  const page0Started = new Promise(resolve => { page0Entered = resolve })

  const api = new FigmaFacade({
    methods: ALL_METHODS,
    scope: 'read',
    assetBaseUrl: 'http://127.0.0.1:9',
    execute: async request => {
      if (request.method === 'document.get') return makeEnvelope(request, { id: 'doc-1' })
      if (request.method === 'page.list') return makeEnvelope(request, { pages })
      if (request.method === 'node.find') {
        if (request.params.rootId) {
          const n = allNodes.get(request.params.rootId)
          return makeEnvelope(request, { nodes: n ? [n] : [], total: n ? 1 : 0, nextCursor: null })
        }
        const cur = request.params.cursor ?? null
        findCursors.push(cur)
        if (!cur) {
          page0Entered()
          await page0Gate
          return makeEnvelope(request, { nodes: page1Nodes, total: 3000, nextCursor: 'cursor-p2' })
        }
        if (cur === 'cursor-p2') {
          await new Promise(r => setTimeout(r, 15))
          return makeEnvelope(request, { nodes: page2Nodes, total: 3000, nextCursor: 'cursor-p3' })
        }
        if (cur === 'cursor-p3') {
          await new Promise(r => setTimeout(r, 15))
          return makeEnvelope(request, { nodes: page3Nodes, total: 3000, nextCursor: null })
        }
        return makeEnvelope(request, { nodes: [], total: 3000, nextCursor: null })
      }
      if (request.method === 'node.get') {
        const n = allNodes.get(request.params.id)
        return makeEnvelope(request, {
          node: n ? { ...n, bindings: { 'fills.0.color': 'v-brand' } } : undefined,
        })
      }
      if (request.method === 'variable.list') {
        return makeEnvelope(request, [{ id: 'v-brand', name: 'Brand', collection: 'c1', values: { Light: '#112233' } }])
      }
      if (request.method === 'variable.resolve') {
        return makeEnvelope(request, { value: '#112233', modes: { c1: 'Light' } })
      }
      if (request.method === 'style.list') return makeEnvelope(request, [])
      if (request.method === 'preview.capture') {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2c4AAAAASUVORK5CYII=', 'base64')
        return makeEnvelope(request, { mimeType: 'image/png', width: 1, height: 1, naturalWidth: 20, naturalHeight: 20, dataUrl: `data:image/png;base64,${png.toString('base64')}` })
      }
      return makeEnvelope(request, {})
    },
  })
  t.after(() => api.close())
  const client = startStdioMcpServer(api)
  t.after(() => client.close())
  await client.init()

  // Fire TWO concurrent tools/call requests: one targeting page 2, one targeting page 3
  const reqPage2 = client.call(2, 'get_variable_defs', { fileKey: FILE_KEY, nodeId: spokenPage2 })
  await page0Started
  const reqPage3 = client.call(3, 'get_variable_defs', { fileKey: FILE_KEY, nodeId: spokenPage3 })
  // Allow reqPage3 to reach advanceNodeIndex and attach to the in-flight page 0 fetch
  await new Promise(r => setTimeout(r, 20))
  releasePage0()

  const [resPage2, resPage3] = await Promise.all([reqPage2, reqPage3])
  assert.equal(resPage2.result.isError, false, `page 2 call failed: ${JSON.stringify(resPage2.result.structuredContent)}`)
  assert.equal(resPage3.result.isError, false, `page 3 call failed: ${JSON.stringify(resPage3.result.structuredContent)}`)
  assert.equal(resPage2.result.structuredContent.result.nodeId, spokenPage2)
  assert.equal(resPage3.result.structuredContent.result.nodeId, spokenPage3)

  // Each page cursor was fetched at most once (single-flight serialization)
  assert.deepEqual(findCursors, [null, 'cursor-p2', 'cursor-p3'])

  // Subsequent get_metadata and get_screenshot for page 3 target continue to resolve cleanly
  const retryMeta = await client.call(4, 'get_metadata', { fileKey: FILE_KEY, nodeId: spokenPage3 })
  assert.equal(retryMeta.result.isError, false)
  assert.equal(retryMeta.result.structuredContent.result.scope, 'subtree')
  assert.equal(retryMeta.result.structuredContent.result.nodeId, spokenPage3)

  const retryShot = await client.call(5, 'get_screenshot', { fileKey: FILE_KEY, nodeId: spokenPage3 })
  assert.equal(retryShot.result.isError, false)
  assert.equal(retryShot.result.structuredContent.result.nodeId, spokenPage3)
})
