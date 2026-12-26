import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import {
  FIGMA_COMPATIBILITY_TOOLS,
  UNSUPPORTED_REMOTE_CAPABILITY,
  callCompatibilityTool,
} from '../src/figma-weave-tools.mjs'
import {
  TemporaryAssetStore,
  sanitizeAssetFilename,
  startTemporaryAssetServer,
  validAssetMimeType,
} from '../src/figma-assets.mjs'
import { DesignMcpServer, PROTOCOL_VERSION } from '../src/server.mjs'
import { isRequestId } from '../src/framing.mjs'

const REPORT_UUID = '11111111-1111-4111-8111-111111111111'
const FILE_KEY = 'A'.repeat(22)

test('#7541 direct callCompatibilityTool accepts declared sessionId on every Weave/compatibility tool advertising it', async () => {
  const advertisedWithSessionId = FIGMA_COMPATIBILITY_TOOLS.filter(
    entry => Object.hasOwn(entry.inputSchema.properties, 'sessionId'),
  )
  assert.equal(advertisedWithSessionId.length, 11)

  const validCalls = {
    weave_list_tools: { search: 'icon', sessionId: 'sess-1' },
    weave_get_tool_inputs: { recipeId: 'recipe-1', sessionId: 'sess-1' },
    weave_upload_asset: { recipeId: 'recipe-1', sessionId: 'sess-1' },
    weave_run_tool: { recipeId: 'recipe-1', sessionId: 'sess-1' },
    weave_get_tool_run_output: { recipeId: 'recipe-1', sessionId: 'sess-1' },
    weave_cancel_tool_run: { recipeId: 'recipe-1', sessionId: 'sess-1' },
    weave_find_model: { query: 'diffusion', sessionId: 'sess-1' },
    weave_run_model: { id: 'model-1', input: { prompt: 'hi' }, sessionId: 'sess-1' },
    weave_get_model_run_output: { predictionIds: ['pred-1'], sessionId: 'sess-1' },
    weave_request_report: { action: 'request', reportType: 'credit_usage', sessionId: 'sess-1' },
    create_branch: { fileKey: FILE_KEY, branchName: 'feat/test', sessionId: REPORT_UUID },
  }

  for (const entry of advertisedWithSessionId) {
    const args = validCalls[entry.name]
    assert.ok(args, `missing fixture for ${entry.name}`)
    const response = await callCompatibilityTool({ name: entry.name, args })
    assert.equal(response.ok, false, entry.name)
    assert.equal(response.error.code, UNSUPPORTED_REMOTE_CAPABILITY, `${entry.name}: ${response.error.message}`)

    // Invalid empty/typed sessionId must be rejected as invalid_params.
    const badSession = await callCompatibilityTool({
      name: entry.name,
      args: { ...args, sessionId: '' },
    })
    assert.equal(badSession.error.code, 'invalid_params', `${entry.name} empty sessionId`)
  }
})

test('#7541 weave_request_report rejects inverted dates and status calls without reportId or with request-only fields', async () => {
  const inverted = await callCompatibilityTool({
    name: 'weave_request_report',
    args: { action: 'request', reportType: 'credit_usage', startDate: '2026-12-31', endDate: '2020-01-01' },
  })
  assert.equal(inverted.error.code, 'invalid_params')
  assert.match(inverted.error.message, /startDate/)

  const sameDay = await callCompatibilityTool({
    name: 'weave_request_report',
    args: { action: 'request', reportType: 'credit_usage', startDate: '2026-06-01', endDate: '2026-06-01' },
  })
  assert.equal(sameDay.error.code, UNSUPPORTED_REMOTE_CAPABILITY)

  const statusNoId = await callCompatibilityTool({
    name: 'weave_request_report',
    args: { action: 'status', reportType: 'credit_usage' },
  })
  assert.equal(statusNoId.error.code, 'invalid_params')
  assert.match(statusNoId.error.message, /reportId is required/)

  const statusWithDates = await callCompatibilityTool({
    name: 'weave_request_report',
    args: {
      action: 'status', reportType: 'credit_usage', reportId: REPORT_UUID,
      startDate: '2026-01-01', sendEmail: true,
    },
  })
  assert.equal(statusWithDates.error.code, 'invalid_params')
  assert.match(statusWithDates.error.message, /status requests cannot include/)

  const statusWithEndDate = await callCompatibilityTool({
    name: 'weave_request_report',
    args: {
      action: 'status', reportType: 'credit_usage', reportId: REPORT_UUID,
      endDate: '2026-01-31',
    },
  })
  assert.equal(statusWithEndDate.error.code, 'invalid_params')

  const validStatus = await callCompatibilityTool({
    name: 'weave_request_report',
    args: { action: 'status', reportType: 'credit_usage', reportId: REPORT_UUID, sessionId: 'sess-1' },
  })
  assert.equal(validStatus.error.code, UNSUPPORTED_REMOTE_CAPABILITY)
})

test('#7541 weave_upload_asset, weave_get_tool_run_output, and weave_run_model validate arguments before unsupported_remote_capability', async () => {
  const invalidCases = [
    ['weave_upload_asset', {}, /recipeId is required/],
    ['weave_upload_asset', { recipeId: 12345 }, /recipeId must be a string/],
    ['weave_upload_asset', { recipeId: '' }, /recipeId must be at least 1/],
    ['weave_run_model', {}, /id is required/],
    ['weave_run_model', { id: 12345, input: {} }, /id must be a string/],
    ['weave_run_model', { id: 'model-1' }, /input is required/],
    ['weave_get_tool_run_output', {}, /recipeId is required/],
    ['weave_get_tool_run_output', { recipeId: 123 }, /recipeId must be a string/],
    ['weave_get_tool_run_output', { recipeId: 'r1', runIds: [42] }, /runIds\[0\] must be a string/],
  ]
  for (const [name, args, pattern] of invalidCases) {
    const response = await callCompatibilityTool({ name, args, localWeave: false })
    assert.equal(response.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(response.error.code, 'invalid_params', `${name} ${JSON.stringify(args)}`)
    assert.match(response.error.message, pattern)
  }
})

test('#7541 TemporaryAssetStore validates mimeType/filename, sanitizes traversal/header injection, and HTTP server never crashes on malformed entries', async t => {
  const bytes = Buffer.from('hello-asset')
  const store = new TemporaryAssetStore()

  // Reject missing / malformed filename and mimeType at publish time
  for (const badFilename of [undefined, null, '', '   ', 123, '../..', '/', '\\', '\r\n']) {
    assert.throws(
      () => store.publish({ bytes, mimeType: 'text/plain', filename: badFilename }),
      error => error.code === 'invalid_params',
      `bad filename: ${String(badFilename)}`,
    )
  }
  for (const badMime of [undefined, null, '', 'not-a-mime', 'text/plain\r\nX-Injected: 1', 'image/png; bad="q"\n']) {
    assert.throws(
      () => store.publish({ bytes, mimeType: badMime, filename: 'ok.txt' }),
      error => error.code === 'invalid_params',
      `bad mime: ${String(badMime)}`,
    )
  }
  assert.equal(store.entries.size, 0)
  assert.equal(validAssetMimeType('image/png'), true)
  assert.equal(validAssetMimeType('text/plain; charset=utf-8'), true)
  assert.equal(sanitizeAssetFilename('../../evil;filename=hack.exe'), 'evil_filename=hack.exe')

  const token = 'ab'.repeat(16)
  const server = await startTemporaryAssetServer({ token, store })
  t.after(() => server.close())

  // Traversal + semicolon injection filename is sanitized to a single safe segment.
  const evil = store.publish({ bytes, mimeType: 'text/plain', filename: '../../evil;filename=hack.exe' })
  const evilRes = await fetch(`${server.url}/assets/${evil.id}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(evilRes.status, 200)
  const disposition = evilRes.headers.get('content-disposition')
  assert.equal(disposition, 'attachment; filename="evil_filename=hack.exe"')
  assert.equal(disposition.includes('..'), false)
  assert.equal(disposition.includes('/'), false)
  assert.equal(disposition.includes('\\'), false)
  assert.equal(disposition.split(';').length, 2)
  assert.equal(await evilRes.text(), 'hello-asset')

  // Even if an entry inside store.entries is corrupted directly, the HTTP server must never crash.
  const corruptId = 'A'.repeat(43)
  store.entries.set(corruptId, {
    bytes,
    mimeType: undefined,
    filename: undefined,
    expiresAt: Date.now() + 60_000,
  })
  const corruptRes = await fetch(`${server.url}/assets/${corruptId}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(corruptRes.status, 200)
  assert.equal(corruptRes.headers.get('content-type'), 'application/octet-stream')
  assert.equal(corruptRes.headers.get('content-disposition'), 'attachment; filename="asset.bin"')
  assert.equal(await corruptRes.text(), 'hello-asset')

  // Server remains healthy for subsequent valid requests.
  const followUp = await fetch(`${server.url}/assets/${evil.id}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(followUp.status, 200)
})

test('#7541 DesignMcpServer blocks dummy font.import smuggling oversized ordinary batch operations while allowing genuine heavy imports', async t => {
  const executed = []
  const batchTool = {
    name: 'design_batch_apply',
    description: 'Atomic batch',
    inputSchema: { type: 'object', properties: {} },
  }
  const input = new PassThrough()
  const output = new PassThrough()
  const diagnostics = new PassThrough()
  diagnostics.resume()
  let buffer = ''
  const messages = []
  output.on('data', chunk => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) !== -1) {
      messages.push(JSON.parse(buffer.slice(0, idx)))
      buffer = buffer.slice(idx + 1)
    }
  })
  const server = new DesignMcpServer({
    input,
    output,
    diagnostics,
    limits: { messageBytes: 16384, standardMessageBytes: 1024, pendingInputBytes: 32768 },
    backend: {
      listTools: async () => [batchTool],
      callTool: async (name, args) => {
        executed.push({ name, opCount: args.params?.operations?.length ?? 0 })
        return { ok: true, revision: 1, result: { applied: true } }
      },
    },
  }).start()
  t.after(async () => {
    await server.close()
    input.destroy()
    output.destroy()
    diagnostics.destroy()
  })

  const sendRaw = line => input.write(`${line}\n`)
  const send = msg => sendRaw(JSON.stringify(msg))
  const wait = async count => {
    const end = Date.now() + 2000
    while (messages.length < count) {
      if (Date.now() > end) throw new Error(`Expected ${count} messages, got ${messages.length}`)
      await delay(2)
    }
    return messages.at(-1)
  }

  send({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'budget-test', version: '1' } },
  })
  await wait(1)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })

  // 1. Oversized pure node.update batch is blocked.
  send({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: {
      name: 'design_batch_apply',
      arguments: { params: { operations: [{ method: 'node.update', params: { id: 'n1', text: 'x'.repeat(2000) } }] } },
    },
  })
  assert.equal((await wait(2)).error.code, -32000)

  // 2. Prepending dummy empty font.import MUST NOT bypass standardMessageBytes!
  send({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: {
      name: 'design_batch_apply',
      arguments: {
        params: {
          operations: [
            { method: 'font.import', params: {} },
            { method: 'node.update', params: { id: 'n1', text: 'x'.repeat(2000) } },
          ],
        },
      },
    },
  })
  assert.equal((await wait(3)).error.code, -32000)

  // 3. Whitespace-padded dummy font.import MUST NOT bypass standardMessageBytes!
  const padded = JSON.stringify({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: {
      name: 'design_batch_apply',
      arguments: { params: { operations: [{ method: 'font.import', params: {} }] } },
    },
  }) + ' '.repeat(2000)
  sendRaw(padded)
  assert.equal((await wait(4)).error.code, -32000)

  // 4. Sibling oversized junk field alongside dummy font.import MUST NOT bypass!
  send({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: {
      name: 'design_batch_apply',
      arguments: {
        params: {
          operations: [{ method: 'font.import', params: {} }],
          extraJunk: 'z'.repeat(2000),
        },
      },
    },
  })
  assert.equal((await wait(5)).error.code, -32000)
  assert.equal(executed.length, 0)

  // 5. Genuine atomic batch carrying a large font.import payload + small node.update IS admitted.
  send({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: {
      name: 'design_batch_apply',
      arguments: {
        params: {
          operations: [
            { method: 'font.import', params: { id: 'custom-font', data: 'A'.repeat(2000) } },
            { method: 'node.update', params: { id: 'n1', fontFamily: 'custom-font' } },
          ],
        },
      },
    },
  })
  const allowed = await wait(6)
  assert.equal(allowed.error, undefined)
  assert.equal(allowed.result.isError, false)
  assert.equal(executed.length, 1)
  assert.equal(executed[0].opCount, 2)
})

test('#7541 isRequestId rejects empty string and negative integers and DesignMcpServer enforces it on the wire', async t => {
  assert.equal(isRequestId(''), false)
  assert.equal(isRequestId(-1), false)
  assert.equal(isRequestId(-42), false)
  assert.equal(isRequestId(Number.MIN_SAFE_INTEGER), false)
  assert.equal(isRequestId(0.5), false)
  assert.equal(isRequestId(null), false)
  assert.equal(isRequestId('x'.repeat(257)), false)

  assert.equal(isRequestId(0), true)
  assert.equal(isRequestId(1), true)
  assert.equal(isRequestId(Number.MAX_SAFE_INTEGER), true)
  assert.equal(isRequestId('req-1'), true)
  assert.equal(isRequestId('x'.repeat(256)), true)

  const input = new PassThrough()
  const output = new PassThrough()
  const diagnostics = new PassThrough()
  diagnostics.resume()
  let buffer = ''
  const messages = []
  output.on('data', chunk => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) !== -1) {
      messages.push(JSON.parse(buffer.slice(0, idx)))
      buffer = buffer.slice(idx + 1)
    }
  })
  const server = new DesignMcpServer({
    input,
    output,
    diagnostics,
    backend: { listTools: async () => [], callTool: async () => ({ ok: true, result: {} }) },
  }).start()
  t.after(async () => {
    await server.close()
    input.destroy()
    output.destroy()
    diagnostics.destroy()
  })
  const wait = async count => {
    const end = Date.now() + 1000
    while (messages.length < count) {
      if (Date.now() > end) throw new Error(`Expected ${count} messages, got ${messages.length}`)
      await delay(2)
    }
    return messages.at(-1)
  }

  input.write('{"jsonrpc":"2.0","id":"","method":"ping"}\n')
  input.write('{"jsonrpc":"2.0","id":-1,"method":"ping"}\n')
  await wait(2)
  assert.equal(messages[0].error.code, -32600)
  assert.equal('id' in messages[0], false)
  assert.equal(messages[1].error.code, -32600)
  assert.equal('id' in messages[1], false)

  input.write('{"jsonrpc":"2.0","id":0,"method":"ping"}\n')
  assert.deepEqual((await wait(3)).result, {})
})
