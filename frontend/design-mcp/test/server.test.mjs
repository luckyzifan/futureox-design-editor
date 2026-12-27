import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { DesignMcpServer, PROTOCOL_VERSION } from '../src/server.mjs'
import { ArtifactResources, previewImage } from '../src/artifacts.mjs'
import { isRecord } from '../src/framing.mjs'

const descriptor = { name: 'design_inspect', description: 'Read real state', inputSchema: { type: 'object', properties: {} } }
const init = (id = 1, protocolVersion = PROTOCOL_VERSION) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test-client', version: '1' } } })
const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
function fixture(t, backend = {}, limits = {}) {
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  let bytes = '', logs = ''
  const messages = []
  output.on('data', chunk => { bytes += chunk; let index; while ((index = bytes.indexOf('\n')) !== -1) { messages.push(JSON.parse(bytes.slice(0, index))); bytes = bytes.slice(index + 1) } })
  diagnostics.on('data', chunk => { logs += chunk })
  const server = new DesignMcpServer({ input, output, diagnostics, limits, backend: { listTools: async () => [descriptor], callTool: async () => ({ ok: true, revision: 1, result: { name: 'Actual backend result' } }), ...backend } }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
  const send = message => input.write(JSON.stringify(message) + '\n')
  const wait = async (count = messages.length + 1) => { const end = Date.now() + 1000; while (messages.length < count) { if (Date.now() > end) throw new Error(`Expected ${count} messages, got ${messages.length}`); await delay(2) }; return messages.at(-1) }
  const ready = async () => { send(init()); await wait(1); send({ jsonrpc: '2.0', method: 'notifications/initialized' }) }
  return { input, messages, server, send, wait, ready, logs: () => logs }
}
test('initialization negotiates explicit pinned protocol and catalog is unavailable early', async t => {
  const f = fixture(t)
  f.send(request('early', 'tools/list'))
  assert.equal((await f.wait(1)).error.code, -32000)
  f.send(init('init', '2099-01-01'))
  const response = await f.wait(2)
  assert.equal(response.result.protocolVersion, '2025-11-25')
  assert.deepEqual(response.result.capabilities, { tools: {}, resources: {}, prompts: {} })
  f.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  f.send(request('tools', 'tools/list'))
  assert.equal((await f.wait(3)).result.tools[0].name, descriptor.name)
})
test('ping works during lifecycle; duplicate initialization and reused IDs rejected', async t => {
  const f = fixture(t)
  f.send(request(0, 'ping')); assert.deepEqual((await f.wait(1)).result, {})
  f.send(init()); await f.wait(2)
  f.send(init(2)); assert.equal((await f.wait(3)).error.code, -32602)
  f.send(request(0, 'ping')); assert.equal((await f.wait(4)).error.code, -32600)
})
test('calls real injectable backend and preserves structured response and tool errors', async t => {
  const calls = []
  const f = fixture(t, { callTool: async (name, args, context) => { calls.push({ name, args, context }); return { ok: false, error: { code: 'stale_revision', message: 'Revision changed' }, revision: 4 } } })
  await f.ready()
  f.send(request(2, 'tools/call', { name: descriptor.name, arguments: { key: 'value' } }))
  const response = await f.wait(2)
  assert.equal(calls.length, 1); assert.equal(calls[0].context.requestId, 2)
  assert.deepEqual(calls[0].args, { key: 'value' })
  assert.equal(response.result.isError, true)
  assert.equal(response.result.structuredContent.error.code, 'stale_revision')
  assert.deepEqual(JSON.parse(response.result.content[0].text), response.result.structuredContent)
})
test('unknown tools, method and malformed arguments use protocol errors without dispatch', async t => {
  let count = 0
  const f = fixture(t, { callTool: async () => { count++; return {} } })
  await f.ready()
  const cases = [ ['tools/call', { name: 'does_not_exist' }, -32602], ['tools/call', { name: descriptor.name, arguments: [] }, -32602], ['tools/list', { cursor: 'invented' }, -32602], ['unknown', {}, -32601], ['tools/call', { name: descriptor.name, task: {} }, -32602] ]
  for (const [i, [method, params, code]] of cases.entries()) { f.send(request(i + 2, method, params)); assert.equal((await f.wait(i + 2)).error.code, code) }
  assert.equal(count, 0)
})
test('parse errors, invalid IDs, batches and invalid JSONRPC are bounded and recoverable', async t => {
  const f = fixture(t)
  for (const line of ['{', '[]', '{"jsonrpc":"2.0","id":null,"method":"ping"}', '{"jsonrpc":"2.0","id":0.5,"method":"ping"}', '{"jsonrpc":"1.0","id":1,"method":"ping"}']) f.input.write(line + '\n')
  await f.wait(5)
  assert.deepEqual(f.messages.map(m => m.error.code), [-32700, -32600, -32600, -32600, -32600])
  assert.equal('id' in f.messages[0], false)
  f.send(request(100, 'ping')); assert.deepEqual((await f.wait(6)).result, {})
})
test('valid notifications never get replies or run tools', async t => {
  let calls = 0
  const f = fixture(t, { callTool: async () => { calls++; return {} } })
  await f.ready()
  f.send({ jsonrpc: '2.0', method: 'unknown' })
  f.send({ jsonrpc: '2.0', method: 'tools/call', params: { name: descriptor.name } })
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'unknown' } })
  await delay(20)
  assert.equal(f.messages.length, 1); assert.equal(calls, 0)
})
test('cancellation propagates AbortSignal and suppresses reply', async t => {
  let signal, complete
  const f = fixture(t, { callTool: (_name, _args, context) => { signal = context.signal; return new Promise(resolve => { complete = resolve }) } })
  await f.ready()
  f.send(request('slow', 'tools/call', { name: descriptor.name }))
  while (!signal) await delay(1)
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'slow' } })
  assert.equal(signal.aborted, true)
  complete({ ok: true }); await delay(20)
  assert.equal(f.messages.length, 1)
})
test('timeouts abort work and expose uncertain mutation outcome', async t => {
  let signal
  const f = fixture(t, { callTool: (_name, _args, context) => { signal = context.signal; return new Promise(() => {}) } }, { requestTimeoutMs: 20 })
  await f.ready(); f.send(request('slow', 'tools/call', { name: descriptor.name }))
  const response = await f.wait(2)
  assert.equal(response.error.code, -32000)
  assert.match(response.error.message, /may already have committed/)
  assert.equal(signal.aborted, true)
})
test('session and concurrency limits prevent unbounded requests', async t => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { callTool: () => pending.promise }, { concurrentRequests: 1, sessionRequests: 3 })
  await f.ready()
  f.send(request(2, 'tools/call', { name: descriptor.name }))
  f.send(request(3, 'tools/list'))
  assert.match((await f.wait(2)).error.message, /concurrent/)
  pending.resolve({ ok: true, result: {} })
  await f.wait(3)
  f.send(request(3, 'tools/list'))
  assert.equal((await f.wait(4)).result?.tools[0].name, descriptor.name)
  f.send(request(4, 'tools/list'))
  assert.match((await f.wait(5)).error.message, /Session request limit/)
})
test('resources expose actual backend tool schemas without filesystem access', async t => {
  const f = fixture(t); await f.ready()
  f.send(request(2, 'resources/list')); const list = await f.wait(2)
  f.send(request(3, 'resources/read', { uri: list.result.resources[0].uri }))
  const resource = await f.wait(3)
  assert.equal(JSON.parse(resource.result.contents[0].text).tools[0].name, descriptor.name)
  f.send(request(4, 'resources/read', { uri: 'file:///etc/passwd' })); assert.equal((await f.wait(4)).error.code, -32002)
})
test('oversized input and output fail boundedly without leaking partial data', async t => {
  const f = fixture(t, { callTool: async () => ({ ok: true, result: { data: 'x'.repeat(10000) } }) }, { messageBytes: 2048 })
  await f.ready()
  f.input.write('x'.repeat(3000) + '\n'); assert.equal((await f.wait(2)).error.code, -32000)
  f.send(request(2, 'tools/call', { name: descriptor.name })); assert.equal((await f.wait(3)).error.code, -32000)
  f.send(request(3, 'ping')); assert.deepEqual((await f.wait(4)).result, {})
})
test('EOF cancels pending operations, closes backend and stops accepting input', async t => {
  let closed = false, signal
  const f = fixture(t, { close: () => { closed = true }, callTool: (_name, _args, context) => { signal = context.signal; return new Promise(() => {}) } })
  await f.ready(); f.send(request(2, 'tools/call', { name: descriptor.name })); while (!signal) await delay(1)
  f.input.end(); await f.server.done
  assert.equal(closed, true); assert.equal(signal.aborted, true); assert.equal(f.server.phase, 'closed')
})
test('large import admission is method-scoped and only one heavy request can stay in flight', async t => {
  let release
  const heavyTool = { ...descriptor, name: 'design_font_import' }
  const f = fixture(t, { listTools: async () => [descriptor, heavyTool], callTool: async (_name, args) => new Promise(resolve => { release = () => resolve({ ok: true, result: { received: args.params.base64.length } }) }) }, { messageBytes: 8192, standardMessageBytes: 1024, pendingInputBytes: 4096 })
  await f.ready()
  f.send(request('ordinary', 'tools/call', { name: descriptor.name, arguments: { params: { base64: 'a'.repeat(1500) } } }))
  assert.match((await f.wait(2)).error.message, /Ordinary requests/)
  f.send(request('first', 'tools/call', { name: heavyTool.name, arguments: { params: { base64: 'a'.repeat(1500) } } }))
  while (!release) await delay(1)
  f.send(request('second', 'tools/call', { name: heavyTool.name, arguments: { params: { base64: 'b'.repeat(1500) } } }))
  assert.match((await f.wait(3)).error.message, /Pending input budget/)
  assert.equal(f.server.heavyRequests, 1)
  release(); assert.equal((await f.wait(4)).result.structuredContent.result.received, 1500)
  await delay(1)
  assert.equal(f.server.pendingBytes, 0); assert.equal(f.server.heavyRequests, 0)
})
test('prompts are discoverable with bounded, validated arguments', async t => {
  const f = fixture(t, { listTools: () => assert.fail('Prompt discovery must not query the backend'), callTool: () => assert.fail('Prompt retrieval must not execute a tool') })
  await f.ready()
  f.send(request(2, 'prompts/list'))
  assert.deepEqual((await f.wait(2)).result.prompts.map(prompt => prompt.name), ['design_generation', 'design_to_code', 'create_design_system_rules'])
  f.send(request(3, 'prompts/get', { name: 'design_generation', arguments: { brief: 'Create a dashboard' } }))
  assert.match((await f.wait(3)).result.messages[0].content.text, /finite client-side iteration budget/)
  f.send(request(4, 'prompts/get', { name: 'design_generation', arguments: { brief: 'x'.repeat(16001) } }))
  assert.equal((await f.wait(4)).error.code, -32602)
  f.send(request(5, 'prompts/get', { name: 'create_design_system_rules' }))
  const rules = (await f.wait(5)).result.messages[0]
  assert.equal(rules.role, 'user')
  assert.match(rules.content.text, /Markdown.*get_variable_defs.*design_collection_list.*token names.*aliases/)
  f.send(request(6, 'prompts/get', { name: 'create_design_system_rules', arguments: { fileKey: 'external' } }))
  assert.equal((await f.wait(6)).error.code, -32602)
})
test('request IDs have a bounded retained size', async t => {
  const f = fixture(t)
  f.send(request('x'.repeat(257), 'ping'))
  const message = await f.wait(1)
  assert.equal(message.error.code, -32600); assert.equal('id' in message, false)
  assert.equal(f.server.seen.size, 0)
})

test('sequential already-drained large responses do not retain stale output charges', async t => {
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  diagnostics.resume()
  const pending = new Map()
  output.on('data', chunk => { const response = JSON.parse(chunk.toString()); pending.get(response.id)?.(response); pending.delete(response.id) })
  const server = new DesignMcpServer({ input, output, diagnostics, limits: { queuedOutputBytes: 120000 }, backend: { listTools: () => [descriptor], callTool: () => ({ ok: true, result: { content: 'x'.repeat(90000) } }) } }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
  let id = 0
  const rpc = (method, params) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); input.write(JSON.stringify(request(next, method, params)) + '\n') })
  await rpc('initialize', init().params)
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  for (let i = 0; i < 3; i++) {
    const response = await rpc('tools/call', { name: descriptor.name })
    assert.equal(response.result.structuredContent.result.content.length, 90000)
    assert.equal(server.closed, false)
  }
  assert.equal(server.queuedBytes, 0)
})

test('undrained output still enforces the queue budget and closes boundedly', async t => {
  const input = new PassThrough(), diagnostics = new PassThrough()
  diagnostics.resume()
  const output = new Writable({ write(_chunk, _encoding, callback) { setTimeout(callback, 30) } })
  const server = new DesignMcpServer({ input, output, diagnostics, limits: { queuedOutputBytes: 50000 }, backend: { listTools: () => [], callTool: () => ({ ok: true, result: {} }) } }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
  const first = server.write({ jsonrpc: '2.0', id: 1, result: { value: 'x'.repeat(30000) } })
  await Promise.resolve()
  assert.ok(server.queuedBytes > 30000)
  await server.write({ jsonrpc: '2.0', id: 2, result: { value: 'y'.repeat(30000) } })
  assert.equal(server.closed, true)
  await first; await server.done
  assert.equal(server.queuedBytes, 0)
})

test('tools/call bounds model output and makes actual file bytes an explicit resources/read action', async t => {
  const base64 = Buffer.alloc(1024 * 1024, 7).toString('base64')
  const f = fixture(t, { callTool: () => ({ ok: true, method: 'sketch.export', result: { format: 'futureox.design-sketch.v1', mimeType: 'application/zip', encoding: 'base64', base64, lossless: false } }) })
  await f.ready(); f.send(request(2, 'tools/call', { name: descriptor.name }))
  const tool = await f.wait(2)
  assert.ok(Buffer.byteLength(JSON.stringify(tool)) < 256 * 1024)
  assert.equal(tool.result.structuredContent.result.base64, undefined)
  const uri = tool.result.structuredContent.result.resources[0].uri
  f.send(request(3, 'resources/read', { uri }))
  assert.equal((await f.wait(3)).result.contents[0].blob, base64)
  f.server.artifacts.clear()
  f.send(request(4, 'resources/read', { uri })); assert.equal((await f.wait(4)).error.code, -32002)
})

test('oversized unpageable output and uncacheable exports return bounded explicit errors without inline bytes', async t => {
  const payload = 'secret-payload-'.repeat(30000)
  const f = fixture(t, { callTool: (_name, args) => ({ ok: true, result: args.native ? { format: 'futureox.design-document.v1', mimeType: 'application/json', content: payload } : { nodes: [payload] } }) })
  await f.ready(); f.send(request(2, 'tools/call', { name: descriptor.name }))
  const query = await f.wait(2)
  assert.equal(query.result.structuredContent.error.code, 'result_too_large')
  assert.equal(JSON.stringify(query).includes('secret-payload'), false)
  f.server.artifacts.maxBytes = 100
  f.send(request(3, 'tools/call', { name: descriptor.name, arguments: { native: true } }))
  const file = await f.wait(3)
  assert.equal(file.result.structuredContent.error.code, 'artifact_unavailable')
  assert.match(file.result.structuredContent.error.message, /narrow or split/)
  assert.equal(JSON.stringify(file).includes('secret-payload'), false)
})

test('capabilities resource advertises local-first collaboration non-goals and branching/merge calls fail closed', async t => {
  let calls = 0
  const f = fixture(t, { callTool: async () => { calls++; return { ok: true, result: {} } } })
  await f.ready()
  f.send(request(2, 'resources/read', { uri: 'futureox-design://automation/capabilities' }))
  const capRes = await f.wait(2)
  const capDoc = JSON.parse(capRes.result.contents[0].text)
  assert.deepEqual(capDoc.collaboration, {
    branching: false,
    conflictMerge: false,
    authorityFromLocalProfile: false,
    workflowBoundary: 'local-first-external-git-or-copy',
    nonGoals: ['cloud-branching', 'cloud-merge', 'automatic-conflict-resolution'],
  })

  f.send(request(3, 'tools/call', { name: 'design_branch_merge', arguments: {} }))
  const branchErr = await f.wait(3)
  assert.equal(branchErr.error.code, -32602)
  assert.equal(branchErr.error.data.code, 'unsupported_feature')
  assert.equal(branchErr.error.data.feature, 'document_branching_merge')
  assert.equal(branchErr.error.data.scope.branching, false)
  assert.equal(branchErr.error.data.scope.conflictMerge, false)
  assert.equal(calls, 0)
})

test('static backend tool catalogs are validated once; dynamic backends still refresh', async t => {
  let staticLists = 0, staticCalls = 0
  const staticServer = fixture(t, {
    toolCatalogStatic: true,
    listTools: async () => { staticLists++; return [descriptor] },
    callTool: async () => { staticCalls++; return { ok: true, revision: 1, result: {} } },
  })
  await staticServer.ready()
  staticServer.send(request(2, 'tools/list'))
  await staticServer.wait(2)
  staticServer.send(request(3, 'tools/call', { name: descriptor.name, arguments: {} }))
  await staticServer.wait(3)
  staticServer.send(request(4, 'tools/call', { name: descriptor.name, arguments: {} }))
  await staticServer.wait(4)
  assert.equal(staticLists, 1)
  assert.equal(staticCalls, 2)

  let dynamicLists = 0
  const dynamicServer = fixture(t, {
    listTools: async () => { dynamicLists++; return [descriptor] },
    callTool: async () => ({ ok: true, revision: 1, result: {} }),
  })
  await dynamicServer.ready()
  dynamicServer.send(request(2, 'tools/list'))
  await dynamicServer.wait(2)
  dynamicServer.send(request(3, 'tools/call', { name: descriptor.name, arguments: {} }))
  await dynamicServer.wait(3)
  dynamicServer.send(request(4, 'tools/list'))
  await dynamicServer.wait(4)
  assert.equal(dynamicLists, 3)
})

test('static catalog cannot survive revocation or be restored by a late reply after close', async t => {
  const terminal = new AbortController()
  const live = fixture(t, { toolCatalogStatic: true, terminalSignal: terminal.signal })
  const context = { signal: new AbortController().signal }
  await live.server.listTools({}, context)
  assert.ok(live.server.toolCatalogCache)
  terminal.abort()
  assert.equal(live.server.toolCatalogCache, null)
  await assert.rejects(live.server.callTool({ name: descriptor.name }, context), /authorization session ended/)

  let finish
  const late = fixture(t, {
    toolCatalogStatic: true,
    listTools: () => new Promise(resolve => { finish = resolve }),
  })
  const pending = late.server.listTools({}, context)
  await late.server.close()
  finish([descriptor])
  await pending
  assert.equal(late.server.toolCatalogCache, null)
})

test('closing during a write handles its late stream error and releases the listener', async () => {
  let finish
  const output = new Writable({ write(_line, _encoding, callback) { finish = callback } })
  const input = new PassThrough()
  const backend = { listTools: async () => [descriptor], callTool: async () => ({ ok: true, revision: 1, result: {} }) }
  const server = new DesignMcpServer({ input, output, diagnostics: new PassThrough(), backend }).start()
  const writing = server.write({ jsonrpc: '2.0', id: 1, result: {} })
  await new Promise(resolve => setImmediate(resolve))
  const closing = server.close()
  finish(new Error('late write'))
  await Promise.all([writing, closing])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(output.listenerCount('error'), 0)
  input.destroy()
})

test('closing a session detaches its output error listener from a reused stream', async () => {
  const output = new PassThrough()
  output.resume()
  const backend = { listTools: async () => [descriptor], callTool: async () => ({ ok: true, revision: 1, result: {} }) }
  for (let index = 0; index < 4; index++) {
    const input = new PassThrough()
    const server = new DesignMcpServer({ input, output, diagnostics: new PassThrough(), backend }).start()
    assert.equal(output.listenerCount('error'), 1)
    await server.close()
    assert.equal(output.listenerCount('error'), 0)
    input.destroy()
  }
  output.destroy()
})

test('direct message entry delivers serialized envelopes to responseSink without touching JSONL output', async t => {
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
  const delivered = []
  const server = new DesignMcpServer({
    input, output, diagnostics,
    responseSink: (message, line) => delivered.push({ message, line }),
    backend: { listTools: async () => [descriptor], callTool: async () => ({ ok: true, revision: 1, result: {} }) },
  }).start()
  t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
  server.receiveMessage(init(1), 120)
  await delay(5)
  server.receiveMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, 50)
  server.receiveMessage(request(2, 'tools/list'), 80)
  await delay(5)
  assert.equal(delivered.length, 2)
  assert.deepEqual(JSON.parse(delivered[1].line), delivered[1].message)
  assert.equal(delivered[1].message.result.tools[0].name, descriptor.name)
  assert.equal(delivered[1].line.endsWith('\n'), false)
  assert.equal(output.readableLength, 0)
})

test('tool responses serialize the payload exactly once with byte-identical output and size accounting', async t => {
  const SUMMARY = 'Inspect structuredContent metadata and resource references. File bytes are available only through explicit resources/read for saving. Prefer context.get for AI inspection.'
  // Oracle: the pre-optimization response assembly kept verbatim, so content,
  // preview/throw decisions and byte accounting must match byte for byte.
  const referenceResponse = (raw, limits) => {
    const projected = new ArtifactResources({ maxResponseBytes: limits.messageBytes }).project(structuredClone(raw))
    let value = projected.value
    const artifacts = projected.links
    const isError = value.ok === false
    const modelText = value.ok && isRecord(value.result) && typeof value.result.modelText === 'string' ? value.result.modelText : undefined
    if (modelText !== undefined) delete value.result.modelText
    let text
    if (modelText !== undefined && Buffer.byteLength(modelText) <= 65536) text = modelText
    else {
      const serialized = JSON.stringify(value)
      text = Buffer.byteLength(serialized) <= 65536 ? serialized : JSON.stringify({ ok: value.ok, method: value.method, documentId: value.documentId, session: value.session, revision: value.revision, summary: SUMMARY })
    }
    const response = { content: [{ type: 'text', text }, ...artifacts], structuredContent: value, isError }
    let responseBytes = Buffer.byteLength(JSON.stringify(response))
    const imageBudget = limits.toolResponseBytes - 3072 - responseBytes
    const preview = imageBudget > 0 ? previewImage(raw, imageBudget) : undefined
    if (preview) {
      response.content.push(preview)
      responseBytes = Buffer.byteLength(JSON.stringify(response))
    }
    return { response, oversized: responseBytes > limits.toolResponseBytes - 2048 }
  }
  const maskArtifactIds = json => json.replace(/futureox-design:\/\/artifacts\/[0-9a-f-]{36}\//g, 'futureox-design://artifacts/<masked>/')
  const base64 = length => 'A'.repeat(length)
  const pngBase64 = length => 'iVBORw0KGgoA' + 'A'.repeat(Math.max(0, length - 12))
  const jpegBase64 = length => '/9j/' + 'A'.repeat(Math.max(0, length - 4))
  const runCase = async (raw, limits = {}) => {
    const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough()
    const server = new DesignMcpServer({ input, output, diagnostics, limits, backend: { listTools: async () => [descriptor], callTool: async () => structuredClone(raw) } })
    t.after(async () => { await server.close(); input.destroy(); output.destroy(); diagnostics.destroy() })
    const nativeStringify = JSON.stringify
    const direct = new Map()
    JSON.stringify = value => { if (value !== null && typeof value === 'object') direct.set(value, (direct.get(value) ?? 0) + 1); return nativeStringify(value) }
    let result
    try { result = await server.callTool({ name: descriptor.name }, { signal: new AbortController().signal, requestId: 1 }) }
    finally { JSON.stringify = nativeStringify }
    return { result, direct }
  }
  const cases = [
    ['small inline text', { ok: true, method: 'document.inspect', documentId: 'doc-1', session: 7, revision: 3, result: { data: 'x'.repeat(64) } }],
    ['short modelText', { ok: true, result: { modelText: 'Compact model text', keep: 1 } }],
    ['oversized modelText falls back to serialized value', { ok: true, result: { modelText: 'm'.repeat(70000), keep: 1 } }],
    ['large value truncates model text to summary', { ok: true, method: 'document.inspect', documentId: 'doc-1', session: 7, revision: 3, result: { data: 'y'.repeat(90000) } }],
    ['unicode and escapes keep exact bytes', { ok: true, result: { name: '中文🙂"\\\u0001\n', nested: { list: [1, '二', null, true] } } }],
    ['tool error envelope', { ok: false, error: { code: 'stale_revision', message: 'Revision changed' } }],
    ['export artifact link and preview image', { ok: true, method: 'document.preview', result: { format: 'futureox.design-preview.v1', mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64(4096)}`, width: 8, height: 8 } }],
    ['design files projection', { ok: true, method: 'document.exportFiles', documentId: 'doc-1', revision: 3, session: 7, result: { format: 'futureox.design-files.v1', sourceDocumentId: 'doc-1', revision: 3, session: 7, files: [{ format: 'fd', filename: 'design.fd', mimeType: 'application/vnd.futureox-desgin', lossless: true, warnings: [], encoding: 'base64', bytes: 3, base64: base64(4) }] } }],
  ]
  for (const [name, raw] of cases) {
    const reference = referenceResponse(raw, { messageBytes: 32 * 1024 * 1024, toolResponseBytes: 256 * 1024 })
    const { result, direct } = await runCase(raw)
    if (reference.oversized) {
      assert.equal(result.structuredContent.error.code, 'result_too_large', name)
    } else {
      assert.equal(maskArtifactIds(JSON.stringify(result)), maskArtifactIds(JSON.stringify(reference.response)), name)
    }
    assert.equal((direct.get(result.structuredContent) ?? 0) + (direct.get(result) ?? 0), 1, `payload serialized exactly once: ${name}`)
  }
  // Size sweep across the preview-inclusion boundary and the oversized-throw
  // boundary: any drift in byte accounting flips one of these decisions.
  for (let k = 257200; k <= 258900; k += 100) {
    const raw = { ok: true, result: { data: 'y'.repeat(k), screenshot: { format: 'futureox.design-preview.v1', mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${jpegBase64(1024)}` } } }
    const reference = referenceResponse(raw, { messageBytes: 32 * 1024 * 1024, toolResponseBytes: 256 * 1024 })
    const { result, direct } = await runCase(raw)
    if (reference.oversized) assert.equal(result.structuredContent.error.code, 'result_too_large', `sweep preview k=${k}`)
    else assert.equal(maskArtifactIds(JSON.stringify(result)), maskArtifactIds(JSON.stringify(reference.response)), `sweep preview k=${k}`)
    assert.equal((direct.get(result.structuredContent) ?? 0) + (direct.get(result) ?? 0), 1, `sweep preview k=${k}`)
  }
  for (let k = 259300; k <= 259900; k += 50) {
    const raw = { ok: true, method: 'document.inspect', documentId: 'doc-1', session: 7, revision: 3, result: { data: 'y'.repeat(k) } }
    const reference = referenceResponse(raw, { messageBytes: 32 * 1024 * 1024, toolResponseBytes: 256 * 1024 })
    const { result, direct } = await runCase(raw)
    if (reference.oversized) assert.equal(result.structuredContent.error.code, 'result_too_large', `sweep throw k=${k}`)
    else assert.equal(maskArtifactIds(JSON.stringify(result)), maskArtifactIds(JSON.stringify(reference.response)), `sweep throw k=${k}`)
    assert.equal((direct.get(result.structuredContent) ?? 0) + (direct.get(result) ?? 0), 1, `sweep throw k=${k}`)
  }
})

test('a rejected tool response cannot evict the previous export or publish an orphan', async t => {
  const f = fixture(t, { callTool: async (_, { size }) => ({ ok: true, method: 'document.export', result: {
    format: 'futureox.design-document.v1', mimeType: 'application/json', content: 'saved', name: 'x'.repeat(size),
  } }) }, { maxArtifacts: 1, toolResponseBytes: 8192 })
  await f.ready()
  const run = (id, size) => f.send(request(id, 'tools/call', { name: descriptor.name, arguments: { size } }))
  run(2, 1)
  const first = (await f.wait(2)).result.structuredContent.result.resources[0].uri
  run(3, 6000)
  assert.equal((await f.wait(3)).result.structuredContent.error.code, 'result_too_large')
  assert.deepEqual(f.server.artifacts.list().map(r => r.uri), [first])
  assert.equal(f.server.artifacts.read(first).contents[0].text, 'saved')
  run(4, 1)
  const second = (await f.wait(4)).result.structuredContent.result.resources[0].uri
  assert.deepEqual(f.server.artifacts.list().map(r => r.uri), [second])
  assert.equal(f.server.artifacts.bytes, 5)
})
