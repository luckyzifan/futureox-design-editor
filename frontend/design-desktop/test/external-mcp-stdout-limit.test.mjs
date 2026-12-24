import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as mcpHost from '../src/external-mcp-host.mjs'

const { createExternalMcpHost } = mcpHost
const NAME = 'fixture'
const MIB = 1024 * 1024
// design-mcp bounds one stdio JSON line at 32 MiB in both directions
// (frontend/design-mcp/src/server.mjs `messageBytes`).
const LINE_LIMIT = 32 * MIB
const FLOOD_BYTES = LINE_LIMIT + 16 * MIB
const LIMIT_MESSAGE = `MCP 服务器 ${NAME} 输出超过单行上限`
const REJECTED = { status: 'error', code: 'MCP_CALL', message: LIMIT_MESSAGE }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// A stdio server that handshakes and then either floods stdout with one unterminated
// line or answers a call with a response line of an exact byte size (recorded next to
// the pid file). `flood-early` floods before reading anything. Every response is
// preceded by a blank line, which the host must skip.
const SERVER = [
  "import { writeFileSync } from 'node:fs'",
  "import { createInterface } from 'node:readline'",
  'const [pidFile, tool, sizeText] = process.argv.slice(2)',
  'const size = Number(sizeText)',
  'writeFileSync(pidFile, String(process.pid))',
  'let sent = 0',
  '// The stdout pipe is non-blocking, so the flood follows its backpressure and',
  '// reports how much of it the host has taken so far.',
  'const flood = () => {',
  "  const block = Buffer.alloc(64 * 1024, 0x78)",
  '  while (sent < size) {',
  '    sent += block.length',
  "    writeFileSync(pidFile + '.sent', String(sent))",
  "    if (!process.stdout.write(block)) { process.stdout.once('drain', flood); return }",
  '  }',
  '}',
  "const reply = (id, result) => process.stdout.write('\\n' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')",
  "if (tool === 'flood-early') flood()",
  "else createInterface({ input: process.stdin }).on('line', line => {",
  '  let msg',
  '  try { msg = JSON.parse(line) } catch { return }',
  "  if (msg.method === 'initialize') reply(msg.id, { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fixture', version: '0' } })",
  "  else if (msg.method === 'tools/list') reply(msg.id, { tools: [{ name: 'answer', inputSchema: { type: 'object', properties: {} } }] })",
  "  else if (msg.method === 'tools/call' && tool === 'flood') {",
  '    if (sent === 0) flood()',
  "  } else if (msg.method === 'tools/call') {",
  "    const result = { content: [{ type: 'text', text: '' }] }",
  "    result.content[0].text = 'y'.repeat(size - JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }).length)",
  "    const line = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })",
  "    writeFileSync(pidFile + '.bytes', String(Buffer.byteLength(line)))",
  '    reply(msg.id, result)',
  '  }',
  '})',
  'setInterval(() => {}, 1000)',
  '',
].join('\n')

function isAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

async function waitForExit(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (isAlive(pid) && Date.now() < deadline) await delay(20)
  return !isAlive(pid)
}

// Resolves to null while `promise` is still pending after `ms`.
async function settleWithin(promise, ms) {
  let timer
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), ms) })])
  } finally { clearTimeout(timer) }
}

const readPid = async pidFile => Number(await readFile(pidFile, 'utf8'))

async function startFixture(t, tool, size, { connect = true } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-stdout-limit-'))
  const pidFile = path.join(dir, 'pid')
  const server = path.join(dir, 'server.mjs')
  await writeFile(server, SERVER)
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json') })
  t.after(async () => {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const imported = await host.importJson({
    json: JSON.stringify({ mcpServers: { [NAME]: { command: process.execPath, args: [server, pidFile, tool, String(size)] } } }),
  })
  assert.equal(imported.status, 'ok', imported.message)
  assert.equal((await host.setTrust({ name: NAME, trustLevel: 'auto' })).status, 'ok')
  if (connect) {
    const connected = await host.connect({ name: NAME })
    assert.equal(connected.status, 'ok', connected.message)
  }
  return { host, pidFile }
}

async function assertFailedClosed(t, host, results, pid) {
  const server = (await host.list()).servers[0]
  const exited = await waitForExit(pid)
  await t.test('every pending call is rejected with one content-free error', () => {
    assert.ok(results, 'the calls were still pending')
    assert.deepEqual(results.map(({ status, code, message }) => ({ status, code, message })), results.map(() => REJECTED))
  })
  await t.test('the server is marked as errored and refuses later calls', async () => {
    assert.deepEqual(
      { status: server.status, connected: server.connected, error: server.error },
      { status: 'error', connected: false, error: LIMIT_MESSAGE })
    assert.deepEqual(await host.call({ server: NAME, tool: 'answer' }),
      { status: 'error', code: 'MCP_DISCONNECTED', message: `MCP 服务器 ${NAME} 尚未连接` })
  })
  await t.test('the server process is terminated', () => {
    assert.equal(exited, true, 'the server process is still running')
  })
}

test('the stdout line limit is a host constant matching the design-mcp message limit', () => {
  assert.equal(mcpHost.MAX_STDOUT_LINE_BYTES, LINE_LIMIT)
})

test('an unterminated stdout line above the limit fails the connection closed', async (t) => {
  const { host, pidFile } = await startFixture(t, 'flood', FLOOD_BYTES)
  const before = process.memoryUsage().heapUsed
  const calls = [1, 2].map(n => host.call({ server: NAME, tool: 'answer', arguments: { n } }))
  const settled = await settleWithin(Promise.all(calls), 10_000)
  const growth = process.memoryUsage().heapUsed - before
  await assertFailedClosed(t, host, settled, await readPid(pidFile))
  const consumed = Number(await readFile(`${pidFile}.sent`, 'utf8'))
  t.diagnostic(`host took ${consumed} of ${FLOOD_BYTES} flood bytes, heap grew by ${growth} bytes`)
  await t.test('the host stops taking the flood at the limit', () => {
    assert.ok(consumed <= LINE_LIMIT + MIB, `the host took ${consumed} bytes`)
  })
})

test('a stdout line at or below the limit still parses', async (t) => {
  for (const size of [LINE_LIMIT - 1, LINE_LIMIT]) {
    const { host, pidFile } = await startFixture(t, 'line', size)
    // Twice on one connection: a full-size line must leave the next one intact.
    for (let round = 0; round < 2; round++) {
      const called = await host.call({ server: NAME, tool: 'answer' })
      assert.equal(called.status, 'ok', called.message)
      const text = called.result.content[0].text
      assert.ok(/^y+$/.test(text) && text.length > size - 100, 'the padded line was not returned whole')
    }
    assert.equal(await readFile(`${pidFile}.bytes`, 'utf8'), String(size))
    const server = (await host.list()).servers[0]
    assert.equal(server.status, 'connected')
    assert.equal(isAlive(await readPid(pidFile)), true)
  }
})

test('a stdout line one byte above the limit fails the connection closed', async (t) => {
  const { host, pidFile } = await startFixture(t, 'line', LINE_LIMIT + 1)
  const settled = await settleWithin(host.call({ server: NAME, tool: 'answer' }), 10_000)
  await assertFailedClosed(t, host, settled && [settled], await readPid(pidFile))
})

test('a server that floods stdout before the handshake fails to connect and is terminated', async (t) => {
  const { host, pidFile } = await startFixture(t, 'flood-early', FLOOD_BYTES, { connect: false })
  const connected = await host.connect({ name: NAME })
  const exited = await waitForExit(await readPid(pidFile))
  assert.deepEqual(connected, { status: 'error', code: 'MCP_CONNECT', message: LIMIT_MESSAGE })
  assert.equal(exited, true, 'the server process is still running')
  const server = (await host.list()).servers[0]
  assert.deepEqual(
    { status: server.status, connected: server.connected, error: server.error },
    { status: 'error', connected: false, error: LIMIT_MESSAGE })
})

test('stdio child crash clears connected state and preserves split multibyte UTF-8 (#2634)', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-utf8-crash-'))
  const script = path.join(dir, 'server.mjs')
  const CHINESE_TEXT = '设计系统🎨组件库中文测试：按钮与圆角'
  await writeFile(script, [
    "import { createInterface } from 'node:readline'",
    `const PAYLOAD = ${JSON.stringify(CHINESE_TEXT)}`,
    'const writeSplit = obj => {',
    "  const buf = Buffer.from(JSON.stringify(obj) + '\\n', 'utf8')",
    '  // Split right inside multi-byte UTF-8 sequences (1 byte per write) to stress StringDecoder',
    '  let i = 0',
    '  const step = () => {',
    '    if (i >= buf.length) return',
    '    process.stdout.write(buf.subarray(i, i + 2))',
    '    i += 2',
    '    setTimeout(step, 1)',
    '  }',
    '  step()',
    '}',
    "createInterface({ input: process.stdin }).on('line', line => {",
    '  let msg',
    '  try { msg = JSON.parse(line) } catch { return }',
    "  if (msg.method === 'initialize') writeSplit({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'utf8', version: '1' } } })",
    "  else if (msg.method === 'tools/list') writeSplit({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_zh', description: PAYLOAD, inputSchema: { type: 'object', properties: {} } }] } })",
    "  else if (msg.method === 'tools/call' && msg.params?.arguments?.crash) process.exit(42)",
    "  else if (msg.method === 'tools/call') writeSplit({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: PAYLOAD }] } })",
    '})',
    '',
  ].join('\n'))
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json') })
  t.after(async () => {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  assert.equal((await host.upsert({ name: 'utf8svc', command: process.execPath, args: [script], trustLevel: 'auto' })).status, 'ok')
  const connected = await host.connect({ name: 'utf8svc' })
  assert.equal(connected.status, 'ok', connected.message)
  assert.equal(connected.server.tools[0].description, CHINESE_TEXT)

  const called = await host.call({ server: 'utf8svc', tool: 'echo_zh', arguments: {} })
  assert.equal(called.status, 'ok', called.message)
  assert.equal(called.result.content[0].text, CHINESE_TEXT)
  assert.equal(called.result.content[0].text.includes('\uFFFD'), false)

  // Now crash the child process; connected state must flip to false and status to 'error'
  const crashed = await host.call({ server: 'utf8svc', tool: 'echo_zh', arguments: { crash: true } })
  assert.equal(crashed.status, 'error')
  const afterCrash = (await host.list()).servers[0]
  assert.equal(afterCrash.connected, false)
  assert.equal(afterCrash.status, 'error')
  assert.match(afterCrash.error, /已退出/)
  const afterCall = await host.call({ server: 'utf8svc', tool: 'echo_zh', arguments: {} })
  assert.equal(afterCall.status, 'error')
  assert.equal(afterCall.code, 'MCP_DISCONNECTED')
})

test('HTTP external MCP enforces response byte cap and sends notifications/initialized before tools/list (#2634)', async (t) => {
  const { createServer } = await import('node:http')
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-http-limit-'))
  let initializedNotified = false
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const msg = JSON.parse(raw)
      res.setHeader('mcp-session-id', 'strict-http-sess')
      if (msg.method === 'initialize') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } }))
        return
      }
      if (msg.method === 'notifications/initialized') {
        initializedNotified = true
        res.writeHead(202)
        res.end()
        return
      }
      if (!initializedNotified) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Complete notifications/initialized first' } }))
        return
      }
      if (msg.method === 'tools/list') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'big', inputSchema: { type: 'object', properties: {} } }] } }))
        return
      }
      if (msg.method === 'tools/call') {
        if (msg.params?.arguments?.sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { text: 'x'.repeat(20_000) } })}\n\n`)
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { text: 'x'.repeat(20_000) } }))
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), maxHttpResponseBytes: 4096, allowLoopback: true })
  t.after(async () => {
    host.dispose()
    server.closeAllConnections?.()
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  assert.equal(mcpHost.MAX_HTTP_RESPONSE_BYTES, LINE_LIMIT)
  assert.equal((await host.upsert({ name: 'strict-http', transport: 'http', url: `http://127.0.0.1:${port}/mcp`, trustLevel: 'auto' })).status, 'ok')
  const connected = await host.connect({ name: 'strict-http' })
  assert.equal(connected.status, 'ok', connected.message)
  assert.equal(initializedNotified, true)

  const jsonOver = await host.call({ server: 'strict-http', tool: 'big', arguments: {} })
  assert.equal(jsonOver.status, 'error')
  assert.match(jsonOver.message, /响应超过上限/)

  const sseOver = await host.call({ server: 'strict-http', tool: 'big', arguments: { sse: true } })
  assert.equal(sseOver.status, 'error')
  assert.match(sseOver.message, /响应超过上限/)
})
