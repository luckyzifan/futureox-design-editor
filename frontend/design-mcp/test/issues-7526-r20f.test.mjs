import test from 'node:test'
import assert from 'node:assert/strict'
import { ArtifactResources, previewImage } from '../src/artifacts.mjs'
import { DesignMcpServer } from '../src/server.mjs'
import { FigmaFacade } from '../src/figma-facade.mjs'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { modernKeys as K, MODERN_PROTOCOL_VERSION as V } from '../src/modern-protocol.mjs'
import { MAX_DIMENSION, decodeRgbaPng, encodeRgbaPng, resizeRgba } from '../src/figma-png-codec.mjs'

const TOKEN = 'cd'.repeat(16)
const AUTH = `Bearer ${TOKEN}`
const META = (overrides = {}) => ({
  [K.version]: V,
  [K.capabilities]: {},
  [K.clientInfo]: { name: 'r20f-7526-test', version: '1' },
  ...overrides,
})

function validPngDataUrl(width = 4, height = 4) {
  const png = encodeRgbaPng(width, height, Buffer.alloc(width * height * 4, 180))
  return `data:image/png;base64,${png.toString('base64')}`
}

function makeUploadFacade() {
  const calls = []
  let revision = 10
  const api = new FigmaFacade({
    scope: 'write',
    target: { documentId: 'doc-7526', session: 1 },
    methods: ['document.get', 'page.list', 'node.find', 'node.get', 'batch.apply', 'node.create', 'svg.import']
      .map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
    execute: async request => {
      calls.push(request)
      if (request.method === 'batch.apply') {
        revision += 1
        return {
          ok: true, method: request.method, documentId: 'doc-7526', session: 1, revision,
          result: {
            operations: request.params.operations.map((op, index) => ({
              method: op.method,
              result: { id: `created-${index + 1}` },
            })),
          },
        }
      }
      return { ok: true, method: request.method, documentId: 'doc-7526', session: 1, revision, result: {} }
    },
  })
  return { api, calls }
}

test('#7526 upload_assets fails closed on nodeIds length mismatch or conflicting nodeId+nodeIds', async () => {
  const { api, calls } = makeUploadFacade()
  const assetA = { name: 'a', mimeType: 'image/png', dataUrl: validPngDataUrl(2, 2) }
  const assetB = { name: 'b', mimeType: 'image/png', dataUrl: validPngDataUrl(3, 3) }

  // 1. nodeIds shorter than assets
  const shortIds = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeIds: ['frame-a'],
    assets: [assetA, assetB],
  })
  assert.equal(shortIds.ok, false)
  assert.equal(shortIds.error.code, 'invalid_params')
  assert.equal(calls.length, 0)

  // 2. nodeIds longer than assets
  const longIds = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeIds: ['frame-a', 'frame-b'],
    assets: [assetA],
  })
  assert.equal(longIds.ok, false)
  assert.equal(longIds.error.code, 'invalid_params')
  assert.equal(calls.length, 0)

  // 3. Both nodeId and nodeIds supplied together (even when lengths match)
  const both = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeId: 'frame-single',
    nodeIds: ['frame-a'],
    assets: [assetA],
  })
  assert.equal(both.ok, false)
  assert.equal(both.error.code, 'invalid_params')
  assert.equal(calls.length, 0)

  const bothMismatched = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeId: 'frame-single',
    nodeIds: ['frame-a', 'frame-b'],
    assets: [assetA],
  })
  assert.equal(bothMismatched.ok, false)
  assert.equal(bothMismatched.error.code, 'invalid_params')
  assert.equal(calls.length, 0)

  // 4. Positive control: matching nodeIds.length === assets.length succeeds atomically
  const matching = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeIds: ['frame-a', 'frame-b'],
    assets: [assetA, assetB],
  })
  assert.equal(matching.ok, true, JSON.stringify(matching.error))
  assert.equal(matching.result.imported, 2)
  const batchCall = calls.find(c => c.method === 'batch.apply')
  assert.deepEqual(batchCall.params.operations.map(op => op.params.parentId), ['frame-a', 'frame-b'])

  // 5. Positive control: single nodeId applies to all assets
  calls.length = 0
  const singleParent = await api.callTool('upload_assets', {
    fileKey: 'f',
    nodeId: 'frame-shared',
    assets: [assetA, assetB],
  })
  assert.equal(singleParent.ok, true, JSON.stringify(singleParent.error))
  const batchSingle = calls.find(c => c.method === 'batch.apply')
  assert.deepEqual(batchSingle.params.operations.map(op => op.params.parentId), ['frame-shared', 'frame-shared'])
})

test('#7526 ArtifactResources.project projects oversized nested result.screenshot as resource_link without leaking raw base64 or losing screenshot', async () => {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const bigBase64 = Buffer.concat([pngSig, Buffer.alloc(230 * 1024 - 8, 0x42)]).toString('base64') // > 300 KiB base64 (> 256 KiB inline image limit)
  const bigDataUrl = `data:image/png;base64,${bigBase64}`
  const nestedShot = {
    format: 'futureox.design-preview.v1',
    mimeType: 'image/png',
    width: 1024,
    height: 768,
    dataUrl: bigDataUrl,
  }

  // 1. futureox.design-context.v1 with oversized nested screenshot (no other artifact candidates)
  const ctxResponse = {
    ok: true,
    method: 'get_design_context',
    documentId: 'doc-1',
    session: 1,
    revision: 5,
    result: {
      format: 'futureox.design-context.v1',
      nodes: [{ id: '1:2', name: 'Hero' }],
      screenshot: { ...nestedShot },
    },
  }
  assert.equal(previewImage(ctxResponse), undefined)
  const store = new ArtifactResources()
  const projectedCtx = store.project(ctxResponse)
  assert.equal(projectedCtx.links.length, 1)
  assert.equal(projectedCtx.links[0].name, 'screenshot.png')
  assert.equal(projectedCtx.links[0].mimeType, 'image/png')
  assert.equal(projectedCtx.value.result.screenshot.dataUrl, undefined)
  assert.equal(JSON.stringify(projectedCtx.value).includes(bigBase64.slice(0, 64)), false)
  assert.equal(store.read(projectedCtx.links[0].uri).contents[0].blob, bigBase64)

  // 2. futureox.design-code.v1 with sibling candidates (design.html, design.css) AND oversized screenshot
  const codeResponse = {
    ok: true,
    method: 'code.export',
    documentId: 'doc-1',
    session: 1,
    revision: 6,
    result: {
      format: 'futureox.design-code.v1',
      html: '<main>Hero</main>',
      css: 'main { color: black; }',
      screenshot: { ...nestedShot },
    },
  }
  const projectedCode = store.project(codeResponse)
  assert.deepEqual(projectedCode.links.map(link => link.name), ['design.html', 'design.css', 'screenshot.png'])
  assert.equal(projectedCode.value.result.screenshot.dataUrl, undefined)
  const shotLink = projectedCode.links.find(link => link.name === 'screenshot.png')
  assert.equal(store.read(shotLink.uri).contents[0].blob, bigBase64)
  assert.equal(store.read(projectedCode.links[0].uri).contents[0].text, '<main>Hero</main>')

  // 3. End-to-end through DesignMcpServer: oversized nested screenshot succeeds under 256 KiB with resource_link, no base64 leak
  const descriptor = { name: 'get_design_context', description: 'Context', inputSchema: { type: 'object' } }
  const server = new DesignMcpServer({
    backend: {
      listTools: () => [descriptor],
      callTool: () => structuredClone(ctxResponse),
    },
  })
  const mcpResult = await server.callTool({ name: 'get_design_context' }, { signal: new AbortController().signal, requestId: 1 })
  assert.equal(mcpResult.isError, false)
  assert.equal(mcpResult.content.some(item => item.type === 'image'), false)
  const mcpShotLink = mcpResult.content.find(item => item.type === 'resource_link' && item.name === 'screenshot.png')
  assert.ok(mcpShotLink)
  assert.equal(mcpResult.structuredContent.result.screenshot.dataUrl, undefined)
  assert.ok(Buffer.byteLength(JSON.stringify(mcpResult)) < 256 * 1024)
  assert.equal(server.artifacts.read(mcpShotLink.uri).contents[0].blob, bigBase64)

  // 4. Positive control: small nested screenshot attaches both inline image once AND resource_link without duplicating base64 in JSON
  const smallBase64 = Buffer.concat([pngSig, Buffer.alloc(56, 0x33)]).toString('base64')
  const smallServer = new DesignMcpServer({
    backend: {
      listTools: () => [descriptor],
      callTool: () => ({
        ok: true,
        method: 'get_design_context',
        documentId: 'doc-1',
        session: 1,
        revision: 7,
        result: {
          format: 'react-tailwind',
          modelText: 'export default function Hero() { return null }',
          screenshot: {
            format: 'futureox.design-preview.v1',
            mimeType: 'image/png',
            width: 8,
            height: 8,
            dataUrl: `data:image/png;base64,${smallBase64}`,
          },
        },
      }),
    },
  })
  const smallRes = await smallServer.callTool({ name: 'get_design_context' }, { signal: new AbortController().signal, requestId: 2 })
  assert.equal(smallRes.isError, false)
  assert.equal(smallRes.content.filter(item => item.type === 'image').length, 1)
  assert.equal(smallRes.content.filter(item => item.type === 'resource_link' && item.name === 'screenshot.png').length, 1)
  assert.equal(smallRes.structuredContent.result.screenshot.dataUrl, undefined)
  assert.equal(JSON.stringify(smallRes).split(smallBase64).length - 1, 1)

  // 5. Invalid nested screenshot fails closed with artifact_unavailable
  assert.throws(() => store.project({
    ok: true,
    method: 'get_design_context',
    result: {
      format: 'futureox.design-context.v1',
      screenshot: { format: 'futureox.design-preview.v1', mimeType: 'image/png', dataUrl: 'data:image/png;base64,!!!' },
    },
  }), { code: 'artifact_unavailable' })
})

test('#7526 modern 2026-07-28 HTTP validates notification headers before 202 and rejects unknown/revoked Mcp-Session-Id', async t => {
  const grant = new AbortController()
  let backendCalls = 0
  const backend = {
    terminalSignal: grant.signal,
    listTools: async () => {
      backendCalls += 1
      return [{ name: 'design_read', description: 'Read', inputSchema: { type: 'object' } }]
    },
    callTool: async () => ({ ok: true, result: {} }),
  }
  const server = await startLoopbackFigmaMcp({ backend, token: TOKEN, port: 0 })
  t.after(() => server.close())

  const post = (body, headers = {}) => fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: AUTH,
      ...headers,
    },
    body: JSON.stringify(body),
  })

  const modernNotification = {
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { _meta: META(), requestId: 'req-1' },
  }
  const modernDiscover = {
    jsonrpc: '2.0',
    id: 'disc-1',
    method: 'server/discover',
    params: { _meta: META() },
  }
  const modernList = {
    jsonrpc: '2.0',
    id: 'list-1',
    method: 'tools/list',
    params: { _meta: META() },
  }

  // 1. Modern notifications MUST run modernHeaderProblem BEFORE returning 202
  for (const [label, headers] of [
    ['wrong protocol version + wrong method', { 'mcp-protocol-version': '1999-01-01', 'mcp-method': 'wrong/method' }],
    ['wrong protocol version', { 'mcp-protocol-version': '1999-01-01', 'mcp-method': 'notifications/cancelled' }],
    ['wrong method', { 'mcp-protocol-version': V, 'mcp-method': 'wrong/method' }],
    ['missing protocol version', { 'mcp-method': 'notifications/cancelled' }],
    ['missing method', { 'mcp-protocol-version': V }],
  ]) {
    const res = await post(modernNotification, headers)
    assert.equal(res.status, 400, label)
    const payload = await res.json()
    assert.equal(payload.error.code, -32020, label)
    assert.match(payload.error.message, /Header mismatch/, label)
  }

  // Positive control: valid modern notification headers return 202
  const okNote = await post(modernNotification, {
    'mcp-protocol-version': V,
    'mcp-method': 'notifications/cancelled',
  })
  assert.equal(okNote.status, 202)
  await okNote.body?.cancel()

  // 2. Modern requests carrying an unknown or revoked Mcp-Session-Id MUST fail closed with 404 (not 200)
  const unknownSessionReq = await post(modernList, {
    'mcp-protocol-version': V,
    'mcp-method': 'tools/list',
    'mcp-session-id': 'revoked-or-unknown-session-id',
  })
  assert.equal(unknownSessionReq.status, 404)
  assert.equal((await unknownSessionReq.json()).error.code, -32000)
  assert.equal(backendCalls, 0)

  const unknownSessionNote = await post(modernNotification, {
    'mcp-protocol-version': V,
    'mcp-method': 'notifications/cancelled',
    'mcp-session-id': 'revoked-or-unknown-session-id',
  })
  assert.equal(unknownSessionNote.status, 404)

  // Create a real legacy session, revoke it with DELETE, then send a modern request carrying that revoked session id
  const initRes = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy', version: '1' } },
  })
  assert.equal(initRes.status, 200)
  const legacySessionId = initRes.headers.get('mcp-session-id')
  assert.ok(legacySessionId)
  await initRes.body?.cancel()
  const delRes = await fetch(server.url, {
    method: 'DELETE',
    headers: { authorization: AUTH, 'mcp-session-id': legacySessionId },
  })
  assert.equal(delRes.status, 204)

  const revokedSessionModern = await post(modernDiscover, {
    'mcp-protocol-version': V,
    'mcp-method': 'server/discover',
    'mcp-session-id': legacySessionId,
  })
  assert.equal(revokedSessionModern.status, 404)
  assert.equal((await revokedSessionModern.json()).error.code, -32000)

  // Positive control: stateless modern request without Mcp-Session-Id succeeds with 200
  const okDiscover = await post(modernDiscover, {
    'mcp-protocol-version': V,
    'mcp-method': 'server/discover',
  })
  assert.equal(okDiscover.status, 200)
  assert.equal(okDiscover.headers.get('mcp-session-id'), null)

  // Negative control preserved: desktop authorization revocation via terminalSignal returns 404 for both
  grant.abort()
  const postRevokeNote = await post(modernNotification, {
    'mcp-protocol-version': V,
    'mcp-method': 'notifications/cancelled',
  })
  assert.equal(postRevokeNote.status, 404)
  const postRevokeReq = await post(modernDiscover, {
    'mcp-protocol-version': V,
    'mcp-method': 'server/discover',
  })
  assert.equal(postRevokeReq.status, 404)
})

test('#7526 PNG codec validates chunk CRC32 in decodeRgbaPng and target/source bounds in resizeRgba', () => {
  const pixels = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ])
  const validPng = encodeRgbaPng(2, 2, pixels)

  // Positive control: valid PNG decodes cleanly
  const decoded = decodeRgbaPng(validPng)
  assert.equal(decoded.width, 2)
  assert.equal(decoded.height, 2)
  assert.deepEqual(decoded.rgba, pixels)

  // 1. Corrupted IHDR CRC32 last byte -> rejected
  const badIhdrCrc = Buffer.from(validPng)
  const ihdrLen = badIhdrCrc.readUInt32BE(8)
  const ihdrCrcEnd = 8 + 8 + ihdrLen + 3
  badIhdrCrc[ihdrCrcEnd] ^= 0xff
  assert.throws(() => decodeRgbaPng(badIhdrCrc), /Invalid PNG chunk CRC32 for IHDR/)

  // 2. Corrupted IDAT CRC32 last byte -> rejected
  const badIdatCrc = Buffer.from(validPng)
  const idatOffset = 8 + 12 + ihdrLen
  const idatLen = badIdatCrc.readUInt32BE(idatOffset)
  badIdatCrc[idatOffset + 8 + idatLen + 3] ^= 0xff
  assert.throws(() => decodeRgbaPng(badIdatCrc), /Invalid PNG chunk CRC32 for IDAT/)

  // 3. Corrupted IEND CRC32 last byte -> rejected
  const badIendCrc = Buffer.from(validPng)
  badIendCrc[badIendCrc.length - 1] ^= 0xff
  assert.throws(() => decodeRgbaPng(badIendCrc), /Invalid PNG chunk CRC32 for IEND/)

  // 4. resizeRgba rejects zero, negative, non-integer, NaN, Infinity, and > MAX_DIMENSION targets
  for (const [w, h] of [
    [0, 10],
    [10, 0],
    [-1, 10],
    [10, -2],
    [1.5, 10],
    [Number.NaN, 10],
    [Number.POSITIVE_INFINITY, 10],
    [MAX_DIMENSION + 1, 10],
    [10, MAX_DIMENSION + 1],
  ]) {
    assert.throws(
      () => resizeRgba(decoded, w, h),
      err => err instanceof RangeError && /Resize target dimensions must be integers from 1 to 4096/.test(err.message),
      `resizeRgba(${w}, ${h}) must throw explicit RangeError`,
    )
  }

  // 5. resizeRgba rejects malformed source buffers
  assert.throws(
    () => resizeRgba({ width: 2, height: 2, rgba: Buffer.alloc(4) }, 2, 2),
    err => err instanceof RangeError && /Invalid source RGBA image buffer/.test(err.message),
  )

  // 6. Positive control: valid resize produces exact RGBA bytes
  const resized = resizeRgba(decoded, 1, 1)
  assert.equal(resized.length, 4)
  assert.deepEqual([...resized], [255, 255, 0, 255])
})
