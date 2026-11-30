import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { observePackagedFigmaHttp } from './runtime/packaged-http-facade.mjs'

const token = 'ab'.repeat(16)
const tools = [
  'get_metadata', 'get_selection', 'get_design_context', 'get_screenshot',
  'get_variable_defs', 'download_assets', 'use_figma', 'open_document',
]

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(`http://127.0.0.1:${server.address().port}/mcp`)
    })
  })
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')) }
      catch (error) { reject(error) }
    })
    request.on('error', reject)
  })
}

function reply(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

test('a package initialize without Mcp-Session-Id is recorded and the facade probe continues', async () => {
  const seen = []
  const server = http.createServer(async (request, response) => {
    seen.push({ method: request.method, session: request.headers['mcp-session-id'] ?? null, authorization: request.headers.authorization ?? null })
    if (request.headers.authorization !== `Bearer ${token}`) {
      reply(response, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } })
      return
    }
    if (request.method === 'GET') {
      reply(response, 405, { jsonrpc: '2.0', id: null, error: { code: -32601, message: 'Server-sent events are not implemented.' } }, { allow: 'POST' })
      return
    }
    const message = await readJson(request)
    if (message.method === 'notifications/initialized') {
      response.writeHead(202)
      response.end()
      return
    }
    if (message.method === 'initialize') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'futureox-design', version: '0.0.0.1' }, capabilities: {} } })
      return
    }
    if (message.method === 'tools/list') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { tools: tools.map(name => ({ name })) } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_metadata' && message.params.arguments.nodeId === undefined) {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { fileKeyIgnored: true, pages: [{ id: 'page-uuid', name: 'Page 1' }] } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_metadata') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { nodes: [{ id: 'spoken-uuid', name: 'External MCP card' }] } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_design_context') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { format: 'html-css', code: 'External MCP card' } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'use_figma') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: true, structuredContent: { ok: false, error: { code: 'plugin_host_unavailable', message: 'No plugin host is registered. use_figma did not evaluate code.' } } } })
      return
    }
    reply(response, 400, { jsonrpc: '2.0', id: message.id ?? null, error: { code: -32601, message: message.method } })
  })
  const url = await listen(server)
  try {
    const observed = await observePackagedFigmaHttp({ url, token, fileKey: 'a'.repeat(22), designNodeId: 'card-1' })
    assert.equal(observed.mcpSessionId, null)
    assert.equal(observed.report.sessionStatus, 'failed')
    assert.equal(observed.report.sessionFailure, '此包的 initialize 没有 Mcp-Session-Id')
    assert.equal(observed.report.initialize.mcpSessionIdPresent, false)
    assert.equal(observed.report.initialize.serverName, 'futureox-design')
    assert.equal(observed.report.unauthenticated.status, 401)
    assert.equal(observed.report.unauthenticated.wwwAuthenticate, null)
    assert.equal(observed.report.eventStream.status, 405)
    assert.equal(observed.report.eventStream.allow, 'POST')
    assert.equal(observed.report.initialized.status, 202)
    assert.deepEqual(observed.report.tools.names, tools)
    assert.equal(observed.report.tools.includesGetSelection, true)
    assert.equal(observed.report.getMetadata.fileKeyIgnored, true)
    assert.equal(observed.report.getMetadata.pageId, 'page-uuid')
    assert.equal(observed.report.useFigma.isError, true)
    assert.equal(observed.report.useFigma.errorCode, 'plugin_host_unavailable')
    const printed = JSON.stringify(observed.report)
    assert.equal(printed.includes(token), false)
    assert.equal(seen.some(entry => entry.session !== null), false)
    assert.equal(seen.filter(entry => entry.method === 'POST').length >= 6, true)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('a session id from initialize is sent on later calls and stays out of the report', async () => {
  const server = http.createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      reply(response, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } }, { 'www-authenticate': 'Bearer' })
      return
    }
    if (request.method === 'GET') {
      if (request.headers['mcp-session-id'] !== 'session-a') {
        reply(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'MCP-Session-Id is required' } })
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(': ready\n\n')
      return
    }
    const message = await readJson(request)
    if (message.method !== 'initialize' && request.headers['mcp-session-id'] !== 'session-a') {
      reply(response, 400, { jsonrpc: '2.0', id: message.id ?? null, error: { code: -32600, message: 'MCP-Session-Id is required' } })
      return
    }
    if (message.method === 'notifications/initialized') {
      response.writeHead(202)
      response.end()
      return
    }
    if (message.method === 'initialize') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'futureox-design', version: '0' }, capabilities: {} } }, { 'mcp-session-id': 'session-a' })
      return
    }
    if (message.method === 'tools/list') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { tools: tools.map(name => ({ name })) } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_metadata' && message.params.arguments.nodeId === undefined) {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { fileKeyIgnored: true, pages: [{ id: '0:1', name: 'Page 1' }] } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_metadata') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { nodes: [{ id: '1:2', name: 'External MCP card' }] } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'get_design_context') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { format: 'react-tailwind', code: '<div>External MCP card</div>' } } } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'use_figma') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: { closeMessage: 'moved' } } } })
      return
    }
    reply(response, 400, { jsonrpc: '2.0', id: message.id ?? null, error: { code: -32601, message: message.method } })
  })
  const url = await listen(server)
  try {
    const observed = await observePackagedFigmaHttp({ url, token, fileKey: 'b'.repeat(22), designNodeId: 'card-1' })
    assert.equal(observed.mcpSessionId, 'session-a')
    assert.equal(observed.report.sessionStatus, 'passed')
    assert.equal(observed.report.sessionFailure, null)
    assert.equal(observed.report.initialize.protocolVersion, '2025-11-25')
    assert.equal(observed.report.initialized.status, 202)
    assert.equal(observed.report.eventStream.status, 200)
    assert.equal(observed.report.tools.includesGetSelection, true)
    assert.equal(observed.report.getDesignContext.format, 'react-tailwind')
    assert.equal(observed.report.getDesignContext.mentionsCard, true)
    assert.equal(observed.report.useFigma.isError, false)
    const printed = JSON.stringify(observed.report)
    assert.equal(printed.includes(token), false)
    assert.equal(printed.includes('session-a'), false)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('a failed facade step is recorded and later steps still run', async () => {
  const server = http.createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      reply(response, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } })
      return
    }
    if (request.method === 'GET') {
      reply(response, 405, { jsonrpc: '2.0', id: null, error: { code: -32601, message: 'Server-sent events are not implemented.' } })
      return
    }
    const message = await readJson(request)
    if (message.method === 'notifications/initialized') {
      response.writeHead(202)
      response.end()
      return
    }
    if (message.method === 'tools/list') {
      response.destroy()
      return
    }
    if (message.method === 'initialize') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'futureox-design' }, capabilities: {} } })
      return
    }
    if (message.method === 'tools/call' && message.params.name === 'use_figma') {
      reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: true, structuredContent: { ok: false, error: { code: 'plugin_host_unavailable', message: 'No plugin host is registered.' } } } })
      return
    }
    reply(response, 200, { jsonrpc: '2.0', id: message.id, result: { isError: false, structuredContent: { ok: true, result: {} } } })
  })
  const url = await listen(server)
  try {
    const observed = await observePackagedFigmaHttp({ url, token, fileKey: 'c'.repeat(22), designNodeId: 'card-1' })
    assert.equal(observed.report.sessionFailure, '此包的 initialize 没有 Mcp-Session-Id')
    assert.equal(observed.report.tools.errorCode, 'request_failed')
    assert.equal(observed.report.useFigma.errorCode, 'plugin_host_unavailable')
    assert.equal(JSON.stringify(observed.report).includes(token), false)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
