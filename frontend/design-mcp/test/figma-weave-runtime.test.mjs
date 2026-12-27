import test from 'node:test'
import assert from 'node:assert/strict'
import * as zlib from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { FigmaFacade, LocalWeaveRuntime, fileKeyForDocument } from '../src/figma-facade.mjs'
import { decodeRgbaPng, resizeRgba } from '../src/figma-png-codec.mjs'
import { decodeRgbaPng as decodeWeavePng, encodeRgbaPng } from '../src/figma-weave.mjs'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { crc32, pngChunk as chunk } from './png-fixture.mjs'

const { crc32: zlibCrc32, deflateSync } = zlib
const DOC_ID = 'doc-weave-local'
const FILE_KEY = fileKeyForDocument(DOC_ID)

function makeFilteredPng(width, height, rgba, filterType, channels = 4) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = channels === 4 ? 6 : 2
  const rowBytes = width * channels
  const stride = rowBytes + 1
  const raw = Buffer.alloc(stride * height)
  const paeth = (a, b, c) => {
    const p = a + b - c
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    return pb <= pc ? b : c
  }
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = filterType
    for (let i = 0; i < rowBytes; i += 1) {
      const x = rgba[y * rowBytes + i]
      const left = i >= channels ? rgba[y * rowBytes + i - channels] : 0
      const up = y > 0 ? rgba[(y - 1) * rowBytes + i] : 0
      const upLeft = y > 0 && i >= channels ? rgba[(y - 1) * rowBytes + i - channels] : 0
      let enc = x
      if (filterType === 1) enc = (x - left) & 0xff
      else if (filterType === 2) enc = (x - up) & 0xff
      else if (filterType === 3) enc = (x - ((left + up) >> 1)) & 0xff
      else if (filterType === 4) enc = (x - paeth(left, up, upLeft)) & 0xff
      raw[y * stride + 1 + i] = enc
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function createTestFacade({ localWeave = true, scope = 'write', withWorkspaceCopy = false } = {}) {
  const samplePng = encodeRgbaPng(4, 4, Buffer.alloc(4 * 4 * 4, 200))
  const calls = []
  const methods = [
    'document.get', 'page.list', 'node.find', 'node.get', 'selection.get',
    'preview.capture', 'vector.export', 'batch.apply',
    ...(withWorkspaceCopy ? ['document.export', 'workspace.importCopy'] : []),
  ]
  const execute = async request => {
    calls.push(request)
    if (request.method === 'document.get') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { name: 'Local Design', designSystem: {} } }
    }
    if (request.method === 'page.list') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { pages: [{ id: 'page-main', name: 'Main Page' }] } }
    }
    if (request.method === 'node.find') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { nodes: [{ id: '1:2', name: 'Icon', kind: 'vector', parentId: 'page-main' }], nextCursor: null } }
    }
    if (request.method === 'selection.get') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { pageId: 'page-main', ids: [] } }
    }
    if (request.method === 'preview.capture') {
      return {
        ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7,
        result: {
          format: 'futureox.design-preview.v1',
          mimeType: 'image/png',
          width: 4, height: 4, naturalWidth: 16, naturalHeight: 16,
          dataUrl: `data:image/png;base64,${samplePng.toString('base64')}`,
        },
      }
    }
    if (request.method === 'vector.export') {
      return {
        ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7,
        result: { content: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>' },
      }
    }
    if (request.method === 'document.export') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { content: JSON.stringify({ id: DOC_ID, name: 'Local Design' }) } }
    }
    if (request.method === 'workspace.importCopy') {
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { documentId: 'doc-branched-copy', documentHandle: 'handle-branch-1' } }
    }
    return { ok: false, method: request.method, documentId: DOC_ID, session: 2, revision: 7, error: { code: 'missing', message: request.method } }
  }
  const facade = new FigmaFacade({
    execute,
    methods: methods.map(name => ({ name, mutates: name === 'batch.apply' || name === 'workspace.importCopy' })),
    scope,
    localWeave,
    workspaceRootHandle: withWorkspaceCopy ? 'root-handle-1' : undefined,
  })
  return { facade, calls }
}

test('PNG codec roundtrips all five PNG scanline filter types (None, Sub, Up, Average, Paeth)', () => {
  const rgba = Buffer.from([
    255, 10, 20, 255, 40, 200, 30, 128,
    12, 80, 240, 64, 190, 90, 50, 255,
  ])
  for (const filterType of [0, 1, 2, 3, 4]) {
    const encoded = makeFilteredPng(2, 2, rgba, filterType)
    const decoded = decodeRgbaPng(encoded)
    assert.equal(decoded.width, 2)
    assert.equal(decoded.height, 2)
    assert.deepEqual([...decoded.rgba], [...rgba], `filter ${filterType}`)
  }
  const rgb = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120])
  for (const filterType of [0, 1, 2, 3, 4]) {
    const decoded = decodeRgbaPng(makeFilteredPng(2, 2, rgb, filterType, 3))
    assert.deepEqual([...decoded.rgba], [
      10, 20, 30, 255, 40, 50, 60, 255,
      70, 80, 90, 255, 100, 110, 120, 255,
    ], `RGB filter ${filterType}`)
  }
  assert.equal(decodeWeavePng, decodeRgbaPng)
})

test('PNG encoder writes exact chunk CRCs and nearest-neighbor resize preserves selected pixels', () => {
  const rgba = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
    10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120,
  ])
  const png = encodeRgbaPng(3, 2, rgba)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  let offset = 8
  const chunks = []
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.subarray(offset + 4, offset + 8).toString('ascii')
    const data = png.subarray(offset + 8, offset + 8 + length)
    const expected = crc32(png.subarray(offset + 4, offset + 8 + length))
    assert.equal(png.readUInt32BE(offset + 8 + length), expected, `${type} CRC`)
    chunks.push(type)
    offset += 12 + length
  }
  assert.deepEqual(chunks, ['IHDR', 'IDAT', 'IEND'])
  assert.equal(offset, png.length)
  assert.deepEqual([...decodeRgbaPng(png).rgba], [...rgba])

  const resized = resizeRgba({ width: 3, height: 2, rgba }, 2, 1)
  // x=0 picks floor(0.5*3/2)=0; x=1 picks floor(1.5*3/2)=2; y=0 picks row 1.
  assert.deepEqual([...resized], [10, 20, 30, 40, 90, 100, 110, 120])
})

test('encoded PNG chunks match the reference CRC32 and remain byte-identical', () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255])
  const encoded = encodeRgbaPng(2, 2, rgba)
  // DEFLATE bytes depend on the linked zlib build: official Node releases
  // bundle zlib 1.3.x, while Homebrew macOS node@26 links system zlib 1.2.12.
  // Pin the exact PNG bytes for both implementations.
  const fixtures = [
    { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwwZGP7//w9kAABHygj4/BTyWgAAAABJRU5ErkJggg==', idatLength: 22 },
    { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwyBNBAw/AcAR8oI+ItOQ4UAAAAASUVORK5CYII=', idatLength: 20 },
  ]
  const encodedBase64 = encoded.toString('base64')
  const fixture = fixtures.find(item => item.base64 === encodedBase64)
  assert.ok(fixture, `unexpected PNG encoding: ${encodedBase64}`)
  const referenceCrc32 = buf => {
    let c = 0xffffffff
    for (const b of buf) {
      c ^= b
      for (let i = 0; i < 8; i += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return (c ^ 0xffffffff) >>> 0
  }
  assert.equal(referenceCrc32(Buffer.from('123456789')), 0xcbf43926)
  if (zlibCrc32) assert.equal(zlibCrc32(Buffer.from('123456789')), 0xcbf43926)
  const chunks = []
  let offset = 8
  while (offset < encoded.length) {
    const length = encoded.readUInt32BE(offset)
    const tag = encoded.subarray(offset + 4, offset + 8)
    const data = encoded.subarray(offset + 8, offset + 8 + length)
    const stored = encoded.readUInt32BE(offset + 8 + length)
    const expected = referenceCrc32(Buffer.concat([tag, data]))
    assert.equal(stored, expected, tag.toString('ascii'))
    if (zlibCrc32) assert.equal(zlibCrc32(data, zlibCrc32(tag)), expected, `${tag.toString('ascii')} chained crc32`)
    chunks.push({ type: tag.toString('ascii'), length })
    offset += 12 + length
  }
  assert.equal(offset, encoded.length)
  assert.deepEqual(chunks, [
    { type: 'IHDR', length: 13 },
    { type: 'IDAT', length: fixture.idatLength },
    { type: 'IEND', length: 0 },
  ])
  assert.equal(encoded.readUInt32BE(encoded.length - 4), 0xae426082)
  const decoded = decodeRgbaPng(encoded)
  assert.equal(decoded.width, 2)
  assert.equal(decoded.height, 2)
  assert.deepEqual(decoded.rgba, rgba)
})

test('PNG roundtrip respects the width cap and checks real chunks with a seeded reference', () => {
  const width = 4096
  const rgba = Buffer.alloc(width * 4)
  let random = 0xabcd1234
  for (let i = 0; i < rgba.length; i += 1) {
    random ^= random << 13
    random ^= random >>> 17
    random ^= random << 5
    rgba[i] = random & 0xff
  }
  const png = encodeRgbaPng(width, 1, rgba)
  const reference = (bytes, previous = 0) => {
    let crc = previous ^ 0xffffffff
    for (const byte of bytes) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
    return (crc ^ 0xffffffff) >>> 0
  }
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset)
    const tag = png.subarray(offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    const middle = length >>> 1
    const expected = reference(data.subarray(middle), reference(data.subarray(0, middle), reference(tag)))
    assert.equal(png.readUInt32BE(offset + 8 + length), expected)
    offset += length + 12
  }
  assert.deepEqual(decodeRgbaPng(png), { width, height: 1, rgba })
  assert.throws(() => encodeRgbaPng(width + 1, 1, rgba), /dimensions/)
  assert.throws(() => encodeRgbaPng(0, 1, Buffer.alloc(0)), /dimensions/)
  assert.throws(() => encodeRgbaPng(width, 1, rgba.subarray(1)), /RGBA byte length/)
  const idatHeaderEnd = 8 + 12 + 13 + 8 // signature + IHDR + IDAT header, no IDAT payload
  assert.throws(() => decodeRgbaPng(png.subarray(0, idatHeaderEnd)), /Truncated PNG chunk/)
})

test('LocalWeaveRuntime executes all 10 weave_* tools end-to-end with zero cloud credits', async t => {
  const { facade, calls } = createTestFacade({ localWeave: true })
  t.after(() => facade.close())

  // 1. weave_list_tools (#1101)
  const listed = await facade.callTool('weave_list_tools', { search: 'png' })
  assert.equal(listed.ok, true)
  assert.equal(listed.result.isLocalFirst, true)
  assert.equal(listed.result.cloudAccountConnected, false)
  assert.ok(listed.result.tools.some(item => item.id === 'local:png-resize'))
  assert.ok(listed.result.tools.some(item => item.id === 'local:png-crop'))

  // 2. weave_get_tool_inputs (#1102)
  const inputs = await facade.callTool('weave_get_tool_inputs', { toolId: 'local:png-crop' })
  assert.equal(inputs.ok, true)
  assert.equal(inputs.result.resolved, true)
  assert.equal(inputs.result.creditsCost, 0)
  assert.ok(inputs.result.inputs.some(field => field.nodeId === 'width'))

  // 3. weave_upload_asset (#1103)
  const quad = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ])
  const pngBytes = encodeRgbaPng(2, 2, quad)
  const uploaded = await facade.callTool('weave_upload_asset', {
    toolId: 'local:png-crop',
    assetData: pngBytes.toString('base64'),
    mimeType: 'image/png',
    fileName: 'quad.png',
  })
  assert.equal(uploaded.ok, true)
  assert.equal(uploaded.result.isLocalFirst, true)
  assert.equal(uploaded.result.width, 2)
  assert.equal(uploaded.result.height, 2)
  assert.match(uploaded.result.url, /^http:\/\/127\.0\.0\.1:\d+\/assets\//)

  // 4. weave_run_tool (#1104) & 5. weave_get_tool_run_output (#1105)
  const cropRun = await facade.callTool('weave_run_tool', {
    recipeId: 'local:png-crop',
    inputs: [
      { nodeId: 'assetId', value: uploaded.result.assetId },
      { nodeId: 'x', value: 1 },
      { nodeId: 'y', value: 1 },
      { nodeId: 'width', value: 1 },
      { nodeId: 'height', value: 1 },
    ],
  })
  assert.equal(cropRun.ok, true)
  assert.equal(cropRun.result.creditsCharged, 0)
  const cropRunId = cropRun.result.runIds[0]
  const cropOut = await facade.callTool('weave_get_tool_run_output', { recipeId: 'local:png-crop', runIds: [cropRunId] })
  assert.equal(cropOut.ok, true)
  assert.equal(cropOut.result.runs[0].status, 'completed')
  const croppedPixels = decodeRgbaPng(Buffer.from(cropOut.result.runs[0].output.dataUrl.slice('data:image/png;base64,'.length), 'base64'))
  assert.deepEqual([croppedPixels.width, croppedPixels.height], [1, 1])
  assert.deepEqual([...croppedPixels.rgba], [255, 255, 0, 255])

  // Node SVG export processor through Design API
  const svgRun = await facade.callTool('weave_run_tool', {
    toolId: 'local:svg-export',
    inputs: { nodeId: '1:2', scale: 2 },
  })
  assert.equal(svgRun.ok, true)
  assert.equal(svgRun.result.runs[0].status, 'completed')
  assert.match(svgRun.result.runs[0].output.content, /<svg /)

  // 6. weave_cancel_tool_run (#1106) on deferred async run
  const asyncRun = await facade.callTool('weave_run_tool', {
    toolId: 'local:png-resize',
    inputs: { assetId: uploaded.result.assetId, width: 8, height: 8 },
    async: true,
    deferMs: 800,
  })
  assert.equal(asyncRun.ok, true)
  assert.equal(asyncRun.result.runs[0].status, 'running')
  const cancelled = await facade.callTool('weave_cancel_tool_run', {
    recipeId: 'local:png-resize',
    runIds: asyncRun.result.runIds,
  })
  assert.equal(cancelled.ok, true)
  assert.deepEqual(cancelled.result.cancelledRunIds, asyncRun.result.runIds)
  await delay(30)
  const afterCancel = await facade.callTool('weave_get_tool_run_output', { runId: asyncRun.result.runIds[0] })
  assert.equal(afterCancel.result.runs[0].status, 'cancelled')

  // 7. weave_find_model (#1107), 8. weave_run_model (#1108), 9. weave_get_model_run_output (#1109)
  const foundModels = await facade.callTool('weave_find_model', { query: 'png' })
  assert.equal(foundModels.ok, true)
  assert.equal(foundModels.result.isLocalFirst, true)
  assert.equal(foundModels.result.cloudCatalogAvailable, false)
  assert.equal(foundModels.result.remoteStatus, 'unavailable_offline')
  assert.ok(foundModels.result.localProcessors.some(item => item.id === 'local:png-resize'))

  const localModelRun = await facade.callTool('weave_run_model', {
    id: 'local:png-resize',
    input: { assetId: uploaded.result.assetId, width: 4, height: 4 },
  })
  assert.equal(localModelRun.ok, true)
  assert.equal(localModelRun.result.status, 'completed')
  assert.equal(localModelRun.result.output.width, 4)

  const remoteModelRun = await facade.callTool('weave_run_model', {
    modelId: 'flux-cloud-pro',
    input: { prompt: 'futuristic icon' },
  })
  assert.equal(remoteModelRun.ok, true)
  assert.equal(remoteModelRun.result.status, 'unavailable_offline')
  assert.equal(remoteModelRun.result.isLocalFirst, true)
  assert.equal(remoteModelRun.result.requiresRemoteCloudCredits, true)
  assert.equal(remoteModelRun.result.output, null)

  const predOut = await facade.callTool('weave_get_model_run_output', {
    predictionIds: [localModelRun.result.predictionId, remoteModelRun.result.predictionId],
  })
  assert.equal(predOut.ok, true)
  assert.equal(predOut.result.predictions[0].status, 'completed')
  assert.equal(predOut.result.predictions[1].status, 'unavailable_offline')

  // 10. weave_request_report (#1110)
  const report = await facade.callTool('weave_request_report', {
    action: 'request',
    reportType: 'credit_usage',
    reason: 'verify local zero-credit ledger',
  })
  assert.equal(report.ok, true)
  assert.equal(report.result.isLocalFirst, true)
  assert.equal(report.result.cloudCreditsUsed, 0)
  assert.equal(report.result.emailSent, false)
  assert.equal(report.result.summary.uploadedAssets, 1)
  assert.equal(report.result.summary.cancelledRuns, 1)
  const polledReport = await facade.callTool('weave_request_report', {
    action: 'status',
    reportType: 'credit_usage',
    reportId: report.result.reportId,
  })
  assert.equal(polledReport.ok, true)
  assert.equal(polledReport.result.reportId, report.result.reportId)
  assert.ok(calls.some(call => call.method === 'vector.export'))
})

test('create_session mints/binds session UUID and create_branch creates an isolated local branch without mutating source', async t => {
  const { facade, calls } = createTestFacade({ localWeave: true, withWorkspaceCopy: true })
  t.after(() => facade.close())

  const session = await facade.callTool('create_session', {
    fileKey: FILE_KEY,
    description: 'Connected Figma client session',
  })
  assert.equal(session.ok, true)
  assert.match(session.result.sessionId, /^[0-9a-f-]{36}$/i)
  assert.equal(session.result.fileKey, FILE_KEY)

  // File tools accept the minted sessionId
  const meta = await facade.callTool('get_metadata', {
    fileKey: FILE_KEY,
    sessionId: session.result.sessionId,
  })
  assert.equal(meta.ok, true)

  // create_branch creates an isolated branch with its own branchId, fileKey, and sessionId
  const branch = await facade.callTool('create_branch', {
    fileKey: FILE_KEY,
    branchName: 'feature/icon-refresh',
    sessionId: session.result.sessionId,
  })
  assert.equal(branch.ok, true)
  assert.equal(branch.result.isLocalBranch, true)
  assert.equal(branch.result.branchId, 'doc-branched-copy')
  assert.equal(branch.result.documentHandle, 'handle-branch-1')
  assert.equal(branch.result.rootHandle, 'root-handle-1')
  assert.notEqual(branch.result.fileKey, FILE_KEY)
  assert.notEqual(branch.result.sessionId, session.result.sessionId)
  assert.equal(calls.some(call => call.method === 'batch.apply'), false)
  // Must call document.export with 'native-json', never unsupported 'json'
  const exportCall = calls.find(call => call.method === 'document.export')
  assert.deepEqual(exportCall.params, { format: 'native-json' })

  // Branch metadata and sessionId are usable without mutating the source document
  const branchMeta = await facade.callTool('get_metadata', {
    fileKey: branch.result.fileKey,
    sessionId: branch.result.sessionId,
  })
  assert.equal(branchMeta.ok, true)
  assert.equal(branchMeta.result.isLocalBranch, true)
  assert.equal(branchMeta.result.branchName, 'feature/icon-refresh')
  assert.match(branchMeta.result.xml, /Main Page/)
})

test('Loopback Streamable HTTP works end-to-end with unauthenticated local client, create_session, create_branch, and local:* Weave tools', async t => {
  const { facade } = createTestFacade({ localWeave: false, withWorkspaceCopy: true })
  const server = await startLoopbackFigmaMcp({ backend: facade, port: 0, localWeave: true })
  t.after(async () => {
    await server.close()
    await facade.close()
  })
  const post = (body, headers = {}) => fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  })
  const initRes = await post({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'figma-desktop-compat', version: '1.0' } },
  })
  assert.equal(initRes.status, 200)
  const mcpSessionId = initRes.headers.get('mcp-session-id')
  assert.ok(mcpSessionId)
  const headers = { 'mcp-session-id': mcpSessionId, 'mcp-protocol-version': '2025-11-25' }
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).status, 202)

  const sessionCall = await (await post({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'create_session', arguments: { fileKey: FILE_KEY, description: 'HTTP session' } },
  }, headers)).json()
  assert.equal(sessionCall.result.isError, false)
  assert.equal(sessionCall.result.structuredContent.result.sessionId, mcpSessionId)

  const branchCall = await (await post({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'create_branch', arguments: { fileKey: FILE_KEY, branchName: 'http-branch', sessionId: mcpSessionId } },
  }, headers)).json()
  assert.equal(branchCall.result.isError, false)
  assert.equal(branchCall.result.structuredContent.result.isLocalBranch, true)

  const weaveCall = await (await post({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'weave_list_tools', arguments: { sessionId: mcpSessionId } },
  }, headers)).json()
  assert.equal(weaveCall.result.isError, false)
  assert.equal(weaveCall.result.structuredContent.result.tools.length >= 5, true)
  assert.ok(new LocalWeaveRuntime() instanceof LocalWeaveRuntime)
})

test('create_branch fails closed by default (localWeave=false) and when no real workspace copy can be persisted (#2634)', async t => {
  // Default localWeave=false MUST return unsupported_remote_capability even when document.export and workspace.importCopy are exposed
  const { facade: defaultFacade, calls: defaultCalls } = createTestFacade({ localWeave: false, withWorkspaceCopy: true })
  t.after(() => defaultFacade.close())
  const deniedDefault = await defaultFacade.callTool('create_branch', { fileKey: FILE_KEY, branchName: 'should-not-bypass' })
  assert.equal(deniedDefault.ok, false)
  assert.equal(deniedDefault.error.code, 'unsupported_remote_capability')
  assert.deepEqual(defaultCalls, [])

  // Opt-in localWeave=true without workspace copy capability MUST fail closed instead of returning a phantom branch
  const { facade: noWorkspaceFacade } = createTestFacade({ localWeave: true, withWorkspaceCopy: false })
  t.after(() => noWorkspaceFacade.close())
  const deniedNoCopy = await noWorkspaceFacade.callTool('create_branch', { fileKey: FILE_KEY, branchName: 'phantom-check' })
  assert.equal(deniedNoCopy.ok, false)
  assert.equal(deniedNoCopy.error.code, 'unsupported_remote_capability')
  assert.equal(noWorkspaceFacade.weaveRuntime.branches.size, 0)

  // Opt-in localWeave=true when document.export fails MUST fail closed
  const failingExport = new FigmaFacade({
    execute: async request => {
      if (request.method === 'document.get') return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: {} }
      if (request.method === 'document.export') return { ok: false, method: request.method, documentId: DOC_ID, session: 2, revision: 7, error: { code: 'invalid_params', message: 'export failed' } }
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: {} }
    },
    methods: ['document.get', 'document.export', 'workspace.importCopy'].map(name => ({ name })),
    scope: 'write',
    localWeave: true,
    workspaceRootHandle: 'root-handle-1',
  })
  t.after(() => failingExport.close())
  const exportFailed = await failingExport.callTool('create_branch', { fileKey: FILE_KEY, branchName: 'export-err' })
  assert.equal(exportFailed.ok, false)
  assert.equal(exportFailed.error.code, 'invalid_params')
  assert.equal(failingExport.weaveRuntime.branches.size, 0)

  // Opt-in localWeave=true can resolve rootHandle from workspace.root.status when workspaceRootHandle is not pre-wired
  const seenFormats = []
  const viaRootStatus = new FigmaFacade({
    execute: async request => {
      if (request.method === 'document.get') return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: {} }
      if (request.method === 'workspace.root.status') return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { rootHandle: 'granted-root-99' } }
      if (request.method === 'document.export') {
        seenFormats.push(request.params.format)
        return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { content: JSON.stringify({ id: DOC_ID }) } }
      }
      if (request.method === 'workspace.importCopy') {
        assert.equal(request.params.rootHandle, 'granted-root-99')
        return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { documentId: 'doc-copy-99', documentHandle: 'handle-copy-99' } }
      }
      return { ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: { pages: [] } }
    },
    methods: ['document.get', 'page.list', 'workspace.root.status', 'document.export', 'workspace.importCopy'].map(name => ({ name })),
    scope: 'write',
    localWeave: true,
  })
  t.after(() => viaRootStatus.close())
  const okBranch = await viaRootStatus.callTool('create_branch', { fileKey: FILE_KEY, branchName: 'real-copy' })
  assert.equal(okBranch.ok, true)
  assert.equal(okBranch.result.rootHandle, 'granted-root-99')
  assert.equal(okBranch.result.documentHandle, 'handle-copy-99')
  assert.deepEqual(seenFormats, ['native-json'])

  // weave_upload_asset respects the single-asset 512 KiB ceiling aligned with HTTP body limits
  const oversized = await viaRootStatus.callTool('weave_upload_asset', {
    recipeId: 'local:asset-inspect',
    content: `<svg>${'x'.repeat(520 * 1024)}</svg>`,
    mimeType: 'image/svg+xml',
  })
  assert.equal(oversized.ok, false)
  assert.equal(oversized.error.code, 'invalid_params')
})

test('caller-supplied local:* IDs never bypass localWeave:false or scope:read, and terminalSignal closes runtime (#2760)', async t => {
  const pngBytes = encodeRgbaPng(2, 2, Buffer.alloc(2 * 2 * 4, 255))
  const pngBase64 = pngBytes.toString('base64')

  // 1. localWeave: false MUST fail closed even with local:* IDs in both read and write scopes,
  // and MUST NOT auto-spawn an unauthenticated HTTP asset server.
  for (const scope of ['read', 'write']) {
    const { facade } = createTestFacade({ localWeave: false, scope })
    t.after(() => facade.close())
    const checks = [
      ['weave_list_tools', { search: 'local:png' }],
      ['weave_get_tool_inputs', { recipeId: 'local:asset-inspect' }],
      ['weave_upload_asset', { recipeId: 'local:asset-inspect', assetData: pngBase64, mimeType: 'image/png' }],
      ['weave_run_tool', { recipeId: 'local:asset-inspect', inputs: [] }],
      ['weave_get_tool_run_output', { recipeId: 'local:asset-inspect' }],
      ['weave_cancel_tool_run', { recipeId: 'local:asset-inspect' }],
      ['weave_find_model', { query: 'local:png' }],
      ['weave_run_model', { id: 'local:png-resize', input: { dataUrl: `data:image/png;base64,${pngBase64}`, width: 1, height: 1 } }],
      ['weave_request_report', { action: 'request', reportType: 'credit_usage' }],
    ]
    for (const [name, args] of checks) {
      const response = await facade.callTool(name, args)
      assert.equal(response.ok, false, `${scope} ${name} must fail closed`)
      assert.equal(response.error.code, 'unsupported_remote_capability', `${scope} ${name}`)
    }
    const localDiag = await facade.callTool('weave_request_report', { action: 'request', reportType: 'local_diagnostics' })
    assert.equal(localDiag.ok, false)
    assert.equal(localDiag.error.code, 'invalid_params')
    assert.equal(facade.autoAssetServer, null, `${scope} must not auto-spawn HTTP server`)
    assert.equal(facade.weaveRuntime.uploadedAssets.size, 0)
    assert.equal(facade.weaveRuntime.runs.size, 0)
    assert.equal(facade.weaveRuntime.predictions.size, 0)
  }

  // 2. localWeave: true with scope: 'read' MUST reject all mutating/executing weave tools fail-closed with read_only
  const { facade: readWeave } = createTestFacade({ localWeave: true, scope: 'read', withWorkspaceCopy: true })
  t.after(() => readWeave.close())
  assert.equal((await readWeave.callTool('weave_list_tools', {})).ok, true)
  const mutatingCalls = [
    ['weave_upload_asset', { recipeId: 'local:asset-inspect', assetData: pngBase64, mimeType: 'image/png' }],
    ['weave_run_tool', { recipeId: 'local:asset-inspect', inputs: [] }],
    ['weave_cancel_tool_run', { recipeId: 'local:asset-inspect' }],
    ['weave_run_model', { id: 'local:png-resize', input: { dataUrl: `data:image/png;base64,${pngBase64}`, width: 1, height: 1 } }],
    ['weave_request_report', { action: 'request', reportType: 'credit_usage' }],
    ['create_branch', { fileKey: FILE_KEY, branchName: 'read-only-branch' }],
  ]
  for (const [name, args] of mutatingCalls) {
    const response = await readWeave.callTool(name, args)
    assert.equal(response.ok, false, `read-only ${name} must fail closed`)
    assert.equal(response.error.code, 'read_only', `read-only ${name}`)
  }
  assert.equal(readWeave.autoAssetServer, null)
  assert.equal(readWeave.weaveRuntime.uploadedAssets.size, 0)
  assert.equal(readWeave.weaveRuntime.runs.size, 0)

  // 3. terminalSignal abort MUST immediately close weaveRuntime (clearing assets, runs, timers, predictions, reports)
  const ac = new AbortController()
  const runtime = new LocalWeaveRuntime()
  const liveFacade = new FigmaFacade({
    execute: async request => ({ ok: true, method: request.method, documentId: DOC_ID, session: 2, revision: 7, result: {} }),
    methods: ['document.get'].map(name => ({ name })),
    scope: 'write',
    localWeave: true,
    weaveRuntime: runtime,
    terminalSignal: ac.signal,
  })
  t.after(() => liveFacade.close())
  const up = await liveFacade.callTool('weave_upload_asset', {
    recipeId: 'local:png-resize',
    assetData: pngBase64,
    mimeType: 'image/png',
  })
  assert.equal(up.ok, true)
  const deferredRun = await liveFacade.callTool('weave_run_tool', {
    toolId: 'local:png-resize',
    inputs: { assetId: up.result.assetId, width: 4, height: 4 },
    async: true,
    deferMs: 1000,
  })
  assert.equal(deferredRun.ok, true)
  const pred = await liveFacade.callTool('weave_run_model', {
    id: 'local:png-resize',
    input: { assetId: up.result.assetId, width: 2, height: 2 },
  })
  assert.equal(pred.ok, true)
  const rep = await liveFacade.callTool('weave_request_report', { action: 'request', reportType: 'local_diagnostics' })
  assert.equal(rep.ok, true)
  assert.equal(runtime.uploadedAssets.size, 1)
  assert.equal(runtime.runs.size, 1)
  assert.equal(runtime.predictions.size, 1)
  assert.equal(runtime.reports.size, 1)

  ac.abort()
  assert.equal(runtime.uploadedAssets.size, 0)
  assert.equal(runtime.uploadedBytes, 0)
  assert.equal(runtime.runs.size, 0)
  assert.equal(runtime.predictions.size, 0)
  assert.equal(runtime.reports.size, 0)
  assert.equal(runtime.branches.size, 0)
  // Subsequent calls after abort fail closed
  const postAbort = await liveFacade.callTool('weave_list_tools', {})
  assert.equal(postAbort.ok, false)
  assert.equal(postAbort.error.code, 'backend_session_ended')
})

test('concurrent local model runs keep the bounded prediction cache at its cap', async () => {
  const runtime = new LocalWeaveRuntime({ maxPredictions: 2 })
  const results = await Promise.all(Array.from({ length: 5 }, (_, index) => runtime.runModel({
    id: 'local:asset-inspect',
    input: { assetId: `missing-${index}` },
  })))
  assert.equal(results.every(result => result.ok === true), true)
  assert.equal(runtime.predictions.size, 2)
  runtime.close()
})

test('#7705 PNG crop and decoding reject invalid dimensions, layout and incomplete image streams',async()=>{
  const codec=await import('../src/figma-png-codec.mjs')
  const source={width:2,height:1,rgba:Uint8Array.from([10,20,30,255,40,50,60,255])}
  assert.deepEqual([...codec.cropRgba(source,1,0,1,1)],[40,50,60,255])
  for(const n of [NaN,Infinity,.25,-1]) assert.throws(()=>codec.cropRgba(source,n,0,1,1),RangeError)
  assert.throws(()=>codec.cropRgba({...source,rgba:Buffer.alloc(2)},0,0,1,1),RangeError)
  const png=codec.encodeRgbaPng(2,1,Buffer.from(source.rgba))
  assert.throws(()=>codec.decodeRgbaPng(png.subarray(0,png.length-12)),/Incomplete/)
  const duplicate=Buffer.concat([png.subarray(0,33),png.subarray(8)])
  assert.throws(()=>codec.decodeRgbaPng(duplicate),/IHDR/)
  assert.deepEqual([...codec.decodeRgbaPng(png).rgba],[...source.rgba])
})

test('#7705 image size inspection accepts VP8L and SVG physical lengths and scales percentages to viewBox',async()=>{
  const {inspectMediaDimensions}=await import('../src/figma-shared.mjs')
  const webp=Buffer.alloc(25)
  webp.write('RIFF');webp.write('WEBPVP8L',8);webp[20]=47
  webp.writeUInt32LE(9 | (19<<14),21)
  assert.deepEqual(inspectMediaDimensions(webp,'image/webp'),{width:10,height:20})
  webp.write('VP8X',12)
  assert.deepEqual(inspectMediaDimensions(webp,'image/webp'),{width:null,height:null})
  const svg=Buffer.from('<!--'+' '.repeat(8192)+'--><svg width="72pt" height="25%" viewBox="0 0 180 80"/>')
  assert.deepEqual(inspectMediaDimensions(svg,'image/svg+xml',{allowSvg:true}),{width:96,height:20})
})

test('#7705 local aliases enforce admission before invoking the runtime, and a failed session cannot leak state',async()=>{
  const {callCompatibilityTool}=await import('../src/figma-weave-tools.mjs')
  const controller=new AbortController()
  const facade={scope:'write',terminalSignal:controller.signal}
  const ctx={facade,localWeave:true,weaveRuntime:{},call:async()=>({ok:true,documentId:'current',revision:2,session:1})}
  for(const [name,args] of [
    ['weave_get_tool_inputs',{toolId:'local:png-crop',version:.5}],
    ['weave_run_tool',{toolId:'local:png-crop',inputs:{},async:'yes'}],
    ['weave_run_tool',{toolId:'local:png-crop',inputs:{},deferMs:-1}],
    ['weave_get_model_run_output',{runId:'run',unknown:true}],
    ['weave_get_tool_run_output',{runId:'run',sessionId:false}],
    ['weave_run_model',{modelId:'model',input:1}],
    ['weave_cancel_tool_run',{toolId:'local:png-crop',runId:42}],
    ['weave_upload_asset',{toolId:'local:png-crop',fileName:17}],
  ]) assert.equal((await callCompatibilityTool({...ctx,name,args})).error.code,'invalid_params',name)
  const create={name:'create_session',args:{fileKey:fileKeyForDocument('other'),description:'Local check'}}
  assert.equal((await callCompatibilityTool({...ctx,...create})).error.code,'file_key_mismatch')
  assert.equal(facade.issuedSessionId,undefined)
  controller.abort()
  assert.equal((await callCompatibilityTool({...ctx,...create})).error.code,'backend_session_ended')
  assert.equal(facade.issuedSessionId,undefined)
})

test('local report, cancellation, model and session checks run before a backend action', async () => {
  const { callCompatibilityTool } = await import('../src/figma-weave-tools.mjs')
  const calls = []
  const record = args => { calls.push(args); return { ok: true } }
  const ctx = { facade: { scope: 'write' }, localWeave: true, weaveRuntime: { requestReport: record, cancelToolRun: record, runModel: record } }
  const check = (name, args) => callCompatibilityTool({ ...ctx, name, args })
  for (const [name, args] of [
    ['weave_request_report', {}], ['weave_request_report', { action: 'request', reportType: 'invalid' }],
    ['weave_request_report', { action: 'request', reportType: 'local_diagnostics', reportId: 'existing' }],
    ['weave_cancel_tool_run', { runId: 'one' }], ['weave_cancel_tool_run', { recipeId: ' ' }],
    ['weave_run_model', { id: 'm', input: 'wrong' }], ['weave_run_model', { modelId: 'm', input: {}, acknowledgedCost: NaN }],
    ['weave_run_model', { modelId: 'm', input: {}, parameters: 'bad' }],
  ]) assert.equal((await check(name, args)).error?.code, 'invalid_params', name)
  const readOnly = await callCompatibilityTool({ ...ctx, facade: { scope: 'read' }, name: 'weave_run_model', args: { id: 'm', input: {} } })
  assert.equal(readOnly.error.code, 'read_only')
  assert.deepEqual(calls, [])
  assert.ok((await check('weave_request_report', { action: 'request', reportType: 'credit_usage', sendEmail: true })).ok)
  assert.ok((await check('weave_cancel_tool_run', { toolId: 'tool', runId: 'one' })).ok)
  assert.ok((await check('weave_run_model', { modelId: 'm', input: {}, acknowledgedCost: -1, parameters: {} })).ok)
  assert.equal(calls.length, 3)
  for (const documentId of [undefined, '', ' ']) {
    const reply = await callCompatibilityTool({ ...ctx, name: 'create_session', args: { fileKey: fileKeyForDocument(documentId), description: 'Sample' },
      call: async () => ({ ok: true, documentId, session: 1, revision: 0 }) })
    assert.equal(reply.error?.code, 'invalid_backend')
    assert.equal(ctx.facade.issuedSessionId, undefined)
  }
})

test('PNG codec respects typed-array ranges, consecutive IDAT and RGB transparency', async () => {
  const { inspectMediaDimensions } = await import('../src/figma-shared.mjs')
  const pixels = Uint8Array.of(10, 12, 13, 14, 15, 16).subarray(1, 5)
  const png = encodeRgbaPng(1, 1, pixels)
  assert.deepEqual(png, encodeRgbaPng(1, 1, Buffer.from(pixels)))
  assert.deepEqual(inspectMediaDimensions(png, 'image/png'), { width: 1, height: 1 })
  const indexedHeader = Buffer.from(png.subarray(0, 33))
  indexedHeader.set([4, 3, 0, 0, 1], 24)
  indexedHeader.writeUInt32BE(crc32(indexedHeader.subarray(12, 29)), 29)
  const indexedWithoutPlte = Buffer.concat([indexedHeader, png.subarray(33)])
  assert.deepEqual(inspectMediaDimensions(indexedWithoutPlte, 'image/png'), { width: null, height: null })
  const indexed = Buffer.concat([indexedHeader, chunk('PLTE', Buffer.of(0, 0, 0)), png.subarray(33)])
  assert.deepEqual(inspectMediaDimensions(indexed, 'image/png'), { width: 1, height: 1 })
  assert.deepEqual(inspectMediaDimensions(png.subarray(0, 33), 'image/png'), { width: null, height: null })
  indexed[24] = 16
  indexed.writeUInt32BE(crc32(indexed.subarray(12, 29)), 29)
  assert.deepEqual(inspectMediaDimensions(indexed, 'image/png'), { width: null, height: null })
  for (const pos of [24, 25, 26, 27, 28, 32]) {
    const bad = Buffer.from(png)
    bad[pos] = pos === 32 ? bad[pos] ^ 1 : 99
    if (pos < 29) bad.writeUInt32BE(crc32(bad.subarray(12, 29)), 29)
    assert.deepEqual(inspectMediaDimensions(bad, 'image/png'), { width: null, height: null })
  }
  const rgb = makeFilteredPng(1, 1, Buffer.of(0, 0, 0), 0, 3)
  const header = rgb.subarray(0, 33), iend = rgb.subarray(-12), compressed = rgb.subarray(41, -16)
  const first = chunk('IDAT', compressed.subarray(0, 4)), last = chunk('IDAT', compressed.subarray(4))
  assert.deepEqual(decodeRgbaPng(Buffer.concat([header, first, last, iend])), decodeRgbaPng(rgb))
  assert.throws(() => decodeRgbaPng(Buffer.concat([header, first, chunk('tEXt', Buffer.of(97, 0)), last, iend])), /IDAT/)
  assert.throws(() => decodeRgbaPng(Buffer.concat([header, chunk('tRNS', Buffer.alloc(6)), first, last, iend])), /tRNS/)
})

test('local runtime enforces storage quotas and preserves reports on invalid requests', () => {
  for (const key of ['maxAssetBytes', 'maxSingleAssetBytes', 'maxUploadedAssets', 'maxRuns', 'maxReports', 'maxBranches', 'maxPredictions']) {
    for (const value of [NaN, Infinity, -1, 0, 1.5]) assert.throws(() => new LocalWeaveRuntime({ [key]: value }), RangeError)
  }
  const runtime = new LocalWeaveRuntime({ maxReports: 1 })
  const first = runtime.requestReport({ action: 'request', reportType: 'credit_usage' })
  const reportId = first.result.reportId
  for (const args of [{ reportId }, { reportType: {} }, { reportType: null }, { reportType: 'other' }]) {
    assert.equal(runtime.requestReport(args).error?.code, 'invalid_params')
  }
  assert.deepEqual(runtime.requestReport({ action: 'status', reportType: 'credit_usage', reportId }).result, first.result)
})

test('local uploads reject active SVG before caching or publishing and keep passive artwork', () => {
  const runtime = new LocalWeaveRuntime()
  const upload = content => runtime.uploadAsset({ content }, { publishAsset: () => assert.fail('published rejected SVG') })
  for (const svg of ['<svg onload="alert(1)"/>', '<svg><script/></svg>', '<svg><x:foreignObject/></svg>',
    '<svg><a href="javascript:void(0)"/></svg>', '<svg><a href="jav&#x61;script:void(0)"/></svg>',
    '<svg><animate attributeName="href" /></svg>']) {
    assert.equal(upload(svg).error?.code, 'invalid_params')
  }
  assert.equal(runtime.uploadedBytes, 0)
  assert.equal(runtime.uploadedAssets.size, 0)
  const artwork = '<?xml version="1.0"?><!-- icon --><svg width="2" height="3"><defs><path id="p" d="M0,0"/></defs><use href="#p"/></svg>'
  assert.equal(runtime.uploadAsset({ content: artwork }).ok, true)
})

test('PNG processors reject coercion and apply the upload budget to inline data', async () => {
  const bytes = encodeRgbaPng(1, 1, Buffer.of(0, 1, 2, 3))
  const dataUrl = 'data:image/png;base64,' + bytes.toString('base64')
  for (const toolId of ['local:png-resize', 'local:png-crop']) {
    const runtime = new LocalWeaveRuntime({ maxSingleAssetBytes: bytes.length })
    const run = async (store, width) => (await store.runTool({ toolId, inputs: { dataUrl, width, height: 1 } })).result.runs[0]
    for (const width of [true, '1', [1]]) assert.equal((await run(runtime, width)).status, 'failed')
    assert.equal((await run(new LocalWeaveRuntime({ maxSingleAssetBytes: bytes.length - 1 }), 1)).status, 'failed')
    assert.equal((await run(runtime, 1)).status, 'completed')
  }
})
