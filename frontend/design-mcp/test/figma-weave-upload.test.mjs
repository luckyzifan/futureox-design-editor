import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { FigmaFacade } from '../src/figma-facade.mjs'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { TemporaryAssetStore, startTemporaryAssetServer } from '../src/figma-assets.mjs'
import {
  LocalMediaUploadStore, WEAVE_UPLOAD_MAX_BYTES, classifyWeaveMedia, extractMultipartFile, loopbackHttpBase,
} from '../src/figma-weave-upload.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const token = 'ab'.repeat(16)

function facade(extra = {}) {
  const calls = []
  const execute = async request => {
    calls.push(request)
    return { ok: true, method: request.method, documentId: 'doc-1', session: 3, revision: 4, result: { ids: [] } }
  }
  return {
    calls,
    api: new FigmaFacade({
      execute, scope: 'read', localSessionId: 'desktop-grant-1',
      methods: ['document.get'].map(name => ({ name, description: name, inputSchema: { type: 'object' } })),
      ...extra,
    }),
  }
}

function wav() {
  const bytes = Buffer.alloc(44)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(36, 4)
  bytes.write('WAVE', 8)
  return bytes
}

function branded(brand) {
  const bytes = Buffer.alloc(20)
  bytes.writeUInt32BE(20, 0)
  bytes.write('ftyp', 4)
  bytes.write(brand, 8)
  return bytes
}

async function postFile(url, bridge, uploadToken, bytes, filename) {
  const body = new FormData()
  body.set('file', new Blob([bytes], { type: 'application/octet-stream' }), filename)
  return fetch(url, { method: 'POST', headers: { authorization: `Bearer ${bridge}`, 'x-weave-upload-token': uploadToken }, body })
}

test('a public or non-http base never becomes a submit URL', () => {
  assert.equal(loopbackHttpBase('https://mcp.figma.com/mcp'), null)
  assert.equal(loopbackHttpBase('http://example.com/upload'), null)
  assert.equal(loopbackHttpBase('http://127.0.0.1:9/mcp'), 'http://127.0.0.1:9')
  assert.equal(loopbackHttpBase('http://[::1]:9'), 'http://[::1]:9')
})

test('media classification keeps images and models and rejects design containers', () => {
  assert.equal(classifyWeaveMedia(PNG, 'ref.png').mediaType, 'image/png')
  assert.equal(classifyWeaveMedia(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'a.jpg').mediaType, 'image/jpeg')
  const webp = Buffer.alloc(16)
  webp.write('RIFF', 0); webp.write('WEBP', 8)
  assert.equal(classifyWeaveMedia(webp, 'a.webp').mediaType, 'image/webp')
  assert.equal(classifyWeaveMedia(wav(), 'a.wav').mediaType, 'audio/wav')
  assert.equal(classifyWeaveMedia(Buffer.from('OggSxxxx'), 'a.ogg').mediaType, 'audio/ogg')
  assert.equal(classifyWeaveMedia(Buffer.from('ID3xxxx'), 'a.mp3').mediaType, 'audio/mpeg')
  const webm = Buffer.alloc(16)
  webm[0] = 0x1a; webm[1] = 0x45; webm[2] = 0xdf; webm[3] = 0xa3; webm.write('webm', 8)
  assert.equal(classifyWeaveMedia(webm, 'a.webm').mediaType, 'video/webm')
  assert.equal(classifyWeaveMedia(Buffer.from('glTFxxxx'), 'a.glb').mediaType, 'model/gltf-binary')
  assert.equal(classifyWeaveMedia(Buffer.from('Kaydara FBX Binary  '), 'a.fbx').mediaType, 'model/fbx')
  assert.equal(classifyWeaveMedia(Buffer.from('ply\nformat ascii 1.0\n'), 'a.ply').mediaType, 'model/ply')
  assert.equal(classifyWeaveMedia(Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), 'mesh.obj').mediaType, 'model/obj')
  assert.equal(classifyWeaveMedia(branded('isom'), 'clip.mp4').mediaType, 'video/mp4')
  assert.equal(classifyWeaveMedia(branded('qt  '), 'clip.mov').mediaType, 'video/quicktime')
  assert.equal(classifyWeaveMedia(branded('heic'), 'photo.heic').mediaType, 'image/heic')
  assert.equal(classifyWeaveMedia(branded('avif'), 'photo.avif').error, 'unsupported_media')
  assert.equal(classifyWeaveMedia(Buffer.from('FXDKrest'), 'clip.png').error, 'design_document_rejected')
  for (const [name, bytes] of [
    ['board.fd', Buffer.from('FXDKrest')],
    ['page.fig', PNG],
    ['file.sketch', Buffer.from('PK\u0003\u0004')],
    ['icon.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['scan.pdf', Buffer.from('%PDF-1.7')],
    ['layer.psd', Buffer.from('8BPSxxxx')],
  ]) {
    const rejected = classifyWeaveMedia(Buffer.from(bytes), name)
    assert.equal(rejected.error, 'design_document_rejected', name)
    assert.match(rejected.message, /not stored/)
  }
  const oversized = Buffer.concat([PNG, Buffer.alloc(WEAVE_UPLOAD_MAX_BYTES)])
  assert.equal(classifyWeaveMedia(oversized, 'big.png').error, 'upload_too_large')
})

test('a design rejection does not consume the ticket and a later image does', () => {
  const store = new LocalMediaUploadStore({ ttlMs: 1000, now: () => 5_000 })
  const ticket = store.issue({ recipeId: 'label-only' })
  const rejected = store.accept({ id: ticket.id, token: ticket.token, filename: 'board.fd', bytes: Buffer.from('FXDKdocument') })
  assert.equal(rejected.status, 415)
  assert.equal(rejected.body.error.code, 'design_document_rejected')
  assert.equal(store.stats().openTickets, 1)
  assert.equal(store.stats().assets, 0)
  const wrong = store.accept({ id: ticket.id, token: 'not-the-token', filename: 'ref.png', bytes: PNG })
  assert.equal(wrong.status, 401)
  const accepted = store.accept({ id: ticket.id, token: ticket.token, filename: 'ref.png', bytes: PNG })
  assert.equal(accepted.status, 200)
  assert.equal(accepted.body.result.schema, 'futureox.local-media.v1')
  assert.equal(accepted.body.result.weave, false)
  assert.equal(accepted.body.result.hosted, false)
  assert.equal(accepted.body.result.recipeId, 'label-only')
  assert.equal(accepted.body.result.sha256, createHash('sha256').update(PNG).digest('hex'))
  assert.equal(accepted.body.result.url, undefined)
  const again = store.accept({ id: ticket.id, token: ticket.token, filename: 'ref.png', bytes: PNG })
  assert.equal(again.status, 409)
  const stored = store.readAsset(accepted.body.result.id)
  assert.ok(stored.bytes.equals(PNG))
})

test('expired tickets and a full store do not keep or evict unrelated bytes', () => {
  let now = 1_000
  const store = new LocalMediaUploadStore({ ttlMs: 50, maxAssets: 1, maxBytes: 1024, now: () => now })
  const first = store.issue()
  const kept = store.accept({ id: first.id, token: first.token, filename: 'a.png', bytes: PNG })
  assert.equal(kept.status, 200)
  const assetId = kept.body.result.id
  const second = store.issue()
  const full = store.accept({ id: second.id, token: second.token, filename: 'b.png', bytes: PNG })
  assert.equal(full.status, 507)
  assert.equal(store.stats().openTickets, 1)
  assert.ok(store.readAsset(assetId).bytes.equals(PNG))
  now = 2_000
  assert.equal(store.readAsset(assetId), null)
  assert.equal(store.accept({ id: second.id, token: second.token, filename: 'b.png', bytes: PNG }).status, 404)
})

test('without a loopback listener the call issues nothing and does not touch the Design API', async () => {
  const { api, calls } = facade({ assetBaseUrl: 'https://mcp.figma.com/mcp' })
  const remote = await api.callTool('weave_upload_asset', {})
  assert.equal(remote.error.code, 'upload_listener_unavailable')
  const missing = await facade().api.callTool('weave_upload_asset', { recipeId: 'recipe-1' })
  assert.equal(missing.error.code, 'upload_listener_unavailable')
  assert.equal(missing.result, undefined)
  assert.deepEqual(calls, [])
  assert.equal(api.uploads.stats().tickets, 0)
})

test('the stdio asset listener accepts one local image and serves the same bytes', async t => {
  const assets = new TemporaryAssetStore()
  const uploads = new LocalMediaUploadStore()
  const server = await startTemporaryAssetServer({ token, store: assets, uploads })
  t.after(() => server.close())
  const { api, calls } = facade({ assets, uploads, assetBaseUrl: server.url })
  const issued = await api.callTool('weave_upload_asset', { recipeId: 'recipe-1' })
  assert.equal(issued.ok, true)
  assert.equal(issued.result.schema, 'futureox.weave-upload-ticket.v1')
  assert.equal(issued.result.hosted, false)
  assert.equal(issued.result.recipeIdInterpreted, false)
  assert.match(issued.result.submitUrl, /^http:\/\/127\.0\.0\.1:\d+\/weave-upload\//)
  assert.match(issued.result.curl, /X-Weave-Upload-Token/)
  assert.match(issued.result.curl, /\$FUTUREOX_DESIGN_BRIDGE_TOKEN/)
  assert.equal(issued.result.curl.includes(token), false)
  assert.deepEqual(calls, [])
  const denied = await postFile(issued.result.submitUrl, 'nope', issued.result.token, PNG, 'ref.png')
  assert.equal(denied.status, 401)
  const posted = await postFile(issued.result.submitUrl, token, issued.result.token, PNG, 'ref.png')
  assert.equal(posted.status, 200)
  const receipt = await posted.json()
  assert.equal(receipt.result.weave, false)
  assert.equal(receipt.result.mediaType, 'image/png')
  assert.equal(receipt.result.byteLength, PNG.length)
  assert.match(receipt.result.url, /\/assets\//)
  const read = await fetch(receipt.result.url, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(read.status, 200)
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(PNG))
  const replay = await postFile(issued.result.submitUrl, token, issued.result.token, PNG, 'ref.png')
  assert.equal(replay.status, 409)
  assert.deepEqual(calls, [])
})

test('the desktop HTTP grant lists the tool and completes a ticket without a Design API call', async t => {
  const { api, calls } = facade()
  const server = await startLoopbackFigmaMcp({ backend: api, token, host: '127.0.0.1', port: 0 })
  t.after(() => server.close())
  const authorization = `Bearer ${token}`
  const init = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'weave-upload', version: '1' } } }),
  })
  const mcpSessionId = init.headers.get('mcp-session-id')
  const headers = { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': mcpSessionId, 'mcp-protocol-version': '2025-11-25' }
  await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
  const listed = await (await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) })).json()
  const tool = listed.result.tools.find(entry => entry.name === 'weave_upload_asset')
  assert.ok(tool)
  assert.deepEqual(tool.inputSchema.required, [])
  assert.equal(tool.inputSchema.additionalProperties, false)
  const called = await (await fetch(server.url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'weave_upload_asset', arguments: {} } }),
  })).json()
  assert.equal(called.result.isError, false)
  const ticket = called.result.structuredContent.result
  assert.match(ticket.submitUrl, /^http:\/\/127\.0\.0\.1:\d+\/weave-upload\//)
  const origin = new URL(server.url).origin
  const design = await fetch(`${origin}/weave-upload/${ticket.submitUrl.split('/').pop()}`, {
    method: 'POST', headers: { authorization, 'x-weave-upload-token': ticket.token, 'content-type': 'application/octet-stream' }, body: Buffer.from('FXDKsecret'),
  })
  assert.equal(design.status, 400)
  const posted = await postFile(ticket.submitUrl, token, ticket.token, PNG, 'ref.png')
  const receipt = await posted.json()
  assert.equal(posted.status, 200)
  assert.equal(receipt.result.weave, false)
  const bytes = Buffer.from(await (await fetch(receipt.result.url, { headers: { authorization } })).arrayBuffer())
  assert.ok(bytes.equals(PNG))
  assert.deepEqual(calls, [])
  const other = await api.callTool('weave_run_tool', { recipeId: 'recipe-1' })
  assert.equal(other.error.code, 'unsupported_remote_capability')
  assert.deepEqual(calls, [])
})

test('hand-built multipart keeps the file bytes after the boundary framing', () => {
  const boundary = '----futureox'
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ref.png"\r\nContent-Type: image/png\r\n\r\n`),
    PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  const extracted = extractMultipartFile(body, `multipart/form-data; boundary=${boundary}`)
  assert.equal(extracted.file.filename, 'ref.png')
  assert.ok(extracted.file.bytes.equals(PNG))
})
