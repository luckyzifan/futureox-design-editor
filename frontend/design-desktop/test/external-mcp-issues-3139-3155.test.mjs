import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  createExternalMcpHost,
  normalizeServerEntry,
  parseMcpJsonImport,
} from '../src/external-mcp-host.mjs'

async function startMockHttpMcp(handler, host = '127.0.0.1') {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const msg = raw ? JSON.parse(raw) : {}
      handler(req, res, msg)
    })
  })
  await new Promise(resolve => server.listen(0, host, resolve))
  const addr = server.address()
  return {
    port: addr.port,
    close: () => new Promise(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}

test('#3155: external HTTP MCP negotiates protocolVersion, sends MCP-Protocol-Version on subsequent requests, and rejects unsupported versions', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-proto-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const observed = []
  const goodServer = await startMockHttpMcp((req, res, msg) => {
    observed.push({
      method: msg.method,
      versionHeader: req.headers['mcp-protocol-version'] ?? null,
      sessionHeader: req.headers['mcp-session-id'] ?? null,
      initVersion: msg.params?.protocolVersion ?? null,
    })
    res.setHeader('content-type', 'application/json')
    res.setHeader('mcp-session-id', 'sess-2025-06-18')
    if (msg.method === 'initialize') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'modern-http', version: '1' } },
      }))
      return
    }
    if (msg.method === 'notifications/initialized') {
      if (req.headers['mcp-protocol-version'] !== '2025-06-18') {
        res.writeHead(400).end(JSON.stringify({ error: 'missing protocol version' }))
        return
      }
      res.writeHead(202).end()
      return
    }
    if (msg.method === 'tools/list') {
      if (req.headers['mcp-protocol-version'] !== '2025-06-18') {
        res.writeHead(400).end(JSON.stringify({ error: 'missing protocol version' }))
        return
      }
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: [{ name: 'get_tokens', inputSchema: { type: 'object', properties: {} } }] },
      }))
      return
    }
    if (msg.method === 'tools/call') {
      if (req.headers['mcp-protocol-version'] !== '2025-06-18') {
        res.writeHead(400).end(JSON.stringify({ error: 'missing protocol version' }))
        return
      }
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: 'ok' }] },
      }))
    }
  })
  t.after(() => goodServer.close())

  const badVersionMethods = []
  const badServer = await startMockHttpMcp((_req, res, msg) => {
    badVersionMethods.push(msg.method)
    res.setHeader('content-type', 'application/json')
    if (msg.method === 'initialize') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: '2099-01-01', capabilities: { tools: {} } },
      }))
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }))
  })
  t.after(() => badServer.close())

  assert.equal(SUPPORTED_MCP_PROTOCOL_VERSIONS.has('2025-11-25'), true)
  assert.equal(SUPPORTED_MCP_PROTOCOL_VERSIONS.has('2025-06-18'), true)
  assert.equal(SUPPORTED_MCP_PROTOCOL_VERSIONS.has('2025-03-26'), true)

  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), allowExplicitLoopback: true })
  t.after(() => host.dispose())

  assert.equal((await host.upsert({ name: 'modern', transport: 'http', url: `http://127.0.0.1:${goodServer.port}/mcp` })).status, 'ok')
  const conn = await host.connect({ name: 'modern' })
  assert.equal(conn.status, 'ok', conn.message)
  const callRes = await host.call({ server: 'modern', tool: 'get_tokens', arguments: {} })
  assert.equal(callRes.status, 'ok', callRes.message)

  assert.deepEqual(observed.map(o => [o.method, o.versionHeader, o.sessionHeader]), [
    ['initialize', null, null],
    ['notifications/initialized', '2025-06-18', 'sess-2025-06-18'],
    ['tools/list', '2025-06-18', 'sess-2025-06-18'],
    ['tools/call', '2025-06-18', 'sess-2025-06-18'],
  ])

  // Unsupported protocol version must fail closed before notifications/initialized or tools/list
  assert.equal((await host.upsert({ name: 'badver', transport: 'http', url: `http://127.0.0.1:${badServer.port}/mcp` })).status, 'ok')
  const badConn = await host.connect({ name: 'badver' })
  assert.equal(badConn.status, 'error')
  assert.equal(badConn.code, 'MCP_PROTOCOL_VERSION')
  assert.deepEqual(badVersionMethods, ['initialize'])

  // Stdio transport must also reject unsupported protocol versions cleanly
  const badStdioScript = path.join(dir, 'bad-ver-stdio.mjs')
  await writeFile(badStdioScript, [
    "import readline from 'node:readline'",
    'const rl = readline.createInterface({ input: process.stdin })',
    'rl.on("line", line => {',
    '  if (!line.trim()) return',
    '  const msg = JSON.parse(line)',
    '  if (msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "1999-01-01", capabilities: {} } }) + "\\n")',
    '  }',
    '})',
    '',
  ].join('\n'))
  assert.equal((await host.upsert({ name: 'badver-stdio', command: process.execPath, args: [badStdioScript] })).status, 'ok')
  const badStdioConn = await host.connect({ name: 'badver-stdio' })
  assert.equal(badStdioConn.status, 'error')
  assert.equal(badStdioConn.code, 'MCP_PROTOCOL_VERSION')
})

test('#3140: HTTP and stdio external MCP transports follow tools/list nextCursor pagination and deduplicate tools', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-pages-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const seenCursors = []
  const pagedServer = await startMockHttpMcp((_req, res, msg) => {
    res.setHeader('content-type', 'application/json')
    if (msg.method === 'initialize') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }))
      return
    }
    if (msg.method === 'notifications/initialized') {
      res.writeHead(202).end()
      return
    }
    if (msg.method === 'tools/list') {
      const cur = msg.params?.cursor ?? null
      seenCursors.push(cur)
      if (!cur) {
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [{ name: 'tool_a', description: 'First page', inputSchema: { type: 'object', properties: {} } }],
            nextCursor: 'p2',
          },
        }))
        return
      }
      if (cur === 'p2') {
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              { name: 'tool_a', description: 'Duplicate ignored', inputSchema: { type: 'object', properties: {} } },
              { name: 'tool_b', description: 'Second page', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        }))
        return
      }
    }
  })
  t.after(() => pagedServer.close())

  // Repeating cursor loop-guard test
  let loopCalls = 0
  const loopServer = await startMockHttpMcp((_req, res, msg) => {
    res.setHeader('content-type', 'application/json')
    if (msg.method === 'initialize') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }))
      return
    }
    if (msg.method === 'notifications/initialized') {
      res.writeHead(202).end()
      return
    }
    if (msg.method === 'tools/list') {
      loopCalls += 1
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: [{ name: `tool_${loopCalls}`, inputSchema: { type: 'object', properties: {} } }], nextCursor: 'stuck' },
      }))
    }
  })
  t.after(() => loopServer.close())

  // Stdio 2-page mock server
  const stdioScript = path.join(dir, 'paged-stdio-mcp.mjs')
  await writeFile(stdioScript, [
    "import readline from 'node:readline'",
    'const rl = readline.createInterface({ input: process.stdin })',
    'rl.on("line", line => {',
    '  if (!line.trim()) return',
    '  const msg = JSON.parse(line)',
    '  if (msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }) + "\\n")',
    '  } else if (msg.method === "tools/list") {',
    '    if (!msg.params?.cursor) {',
    '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "stdio_a", inputSchema: { type: "object", properties: {} } }], nextCursor: "sp2" } }) + "\\n")',
    '    } else if (msg.params.cursor === "sp2") {',
    '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "stdio_b", inputSchema: { type: "object", properties: {} } }] } }) + "\\n")',
    '    }',
    '  }',
    '})',
    '',
  ].join('\n'))

  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), allowExplicitLoopback: true })
  t.after(() => host.dispose())

  assert.equal((await host.upsert({ name: 'paged-http', transport: 'http', url: `http://127.0.0.1:${pagedServer.port}/mcp` })).status, 'ok')
  const httpConn = await host.connect({ name: 'paged-http' })
  assert.equal(httpConn.status, 'ok', httpConn.message)
  assert.deepEqual(seenCursors, [null, 'p2'])
  assert.deepEqual(httpConn.server.tools.map(tool => tool.name), ['tool_a', 'tool_b'])
  assert.equal(httpConn.server.tools[0].description, 'First page')

  assert.equal((await host.upsert({ name: 'loop-http', transport: 'http', url: `http://127.0.0.1:${loopServer.port}/mcp` })).status, 'ok')
  const loopConn = await host.connect({ name: 'loop-http' })
  assert.equal(loopConn.status, 'ok', loopConn.message)
  assert.equal(loopCalls, 2)

  assert.equal((await host.upsert({ name: 'paged-stdio', command: process.execPath, args: [stdioScript] })).status, 'ok')
  const stdioConn = await host.connect({ name: 'paged-stdio' })
  assert.equal(stdioConn.status, 'ok', stdioConn.message)
  assert.deepEqual(stdioConn.server.tools.map(tool => tool.name), ['stdio_a', 'stdio_b'])
})

test('#3139: production explicit-loopback policy allows 127.0.0.1/localhost/[::1] while blocking private LAN, metadata, DNS rebinding, and redirects', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-loopback-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  // Confirm production main.mjs enables explicit loopback and startup autoConnectSaved
  const mainSource = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(mainSource, /createExternalMcpHost\(\{[\s\S]*allowExplicitLoopback:\s*true/)
  assert.match(mainSource, /externalMcp\.autoConnectSaved\(\)/)

  // Default policy without allowExplicitLoopback still blocks loopback (existing safety baseline)
  assert.throws(
    () => normalizeServerEntry('local', { transport: 'http', url: 'http://127.0.0.1:3845/mcp' }),
    err => err.code === 'MCP_SSRF',
  )

  const server = await startMockHttpMcp((_req, res, msg) => {
    res.setHeader('content-type', 'application/json')
    if (msg.method === 'initialize') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }))
      return
    }
    if (msg.method === 'notifications/initialized') { res.writeHead(202).end(); return }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'get_local_info', inputSchema: { type: 'object', properties: {} } }] } }))
  })
  t.after(() => server.close())

  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), allowExplicitLoopback: true })
  t.after(() => host.dispose())

  // UI placeholder & mcp.json import examples work with explicit loopback policy
  const up127 = await host.upsert({ name: 'local-127', transport: 'http', url: `http://127.0.0.1:${server.port}/mcp` })
  assert.equal(up127.status, 'ok', up127.message)
  const conn127 = await host.connect({ name: 'local-127' })
  assert.equal(conn127.status, 'ok', conn127.message)

  const imp = await host.importJson({
    json: JSON.stringify({
      mcpServers: {
        'design-tokens': { url: `http://localhost:${server.port}/mcp`, trustLevel: 'auto', autoConnect: true },
        'ipv6-local': { url: 'http://[::1]:3845/mcp' },
      },
    }),
  })
  assert.equal(imp.status, 'ok', imp.message)
  assert.deepEqual(imp.imported, ['design-tokens', 'ipv6-local'])
  const importedParsed = parseMcpJsonImport(JSON.stringify({
    mcpServers: { local: { url: 'http://127.0.0.1:3845/mcp', trustLevel: 'auto', autoConnect: true } },
  }), { allowExplicitLoopback: true })
  assert.equal(importedParsed[0].trustLevel, 'ask')
  assert.equal(importedParsed[0].autoConnect, false)

  // Private networks, cloud metadata, IPv4-mapped loopback, subdomain loopback, and 127.0.0.2 MUST remain blocked
  for (const blockedUrl of [
    'http://10.0.0.1/mcp',
    'http://172.16.0.1/mcp',
    'http://192.168.1.1/mcp',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://[fe80::1]/mcp',
    'http://[fc00::1]/mcp',
    'http://[::ffff:127.0.0.1]/mcp',
    'http://sub.localhost/mcp',
    'http://127.0.0.2:3845/mcp',
  ]) {
    const res = await host.upsert({ name: 'blocked', transport: 'http', url: blockedUrl })
    assert.equal(res.status, 'error', `expected SSRF block for ${blockedUrl}`)
    assert.equal(res.code, 'MCP_SSRF', `expected MCP_SSRF for ${blockedUrl}`)
  }

  // Non-loopback domain DNS-rebinding to 127.0.0.1 MUST still be blocked even with allowExplicitLoopback: true
  let fetched = false
  const rebindHost = createExternalMcpHost({
    storePath: path.join(dir, 'rebind.json'),
    allowExplicitLoopback: true,
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    fetchImpl: async () => { fetched = true; throw new Error('must not fetch') },
  })
  t.after(() => rebindHost.dispose())
  assert.equal((await rebindHost.upsert({ name: 'rebind', transport: 'http', url: 'https://evil-rebind.example.test/mcp' })).status, 'ok')
  const rebindRes = await rebindHost.connect({ name: 'rebind' })
  assert.equal(rebindRes.status, 'error')
  assert.equal(rebindRes.code, 'MCP_SSRF')
  assert.equal(fetched, false)
})

test('#3143: autoConnectSaved connects enabled autoConnect servers on restart with bounded concurrency and records failures cleanly', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-autoconnect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storeFile = path.join(dir, 'mcp.json')

  const hitServers = []
  let activeInflight = 0
  let peakInflight = 0

  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const parsedUrl = new URL(url)
    const tag = parsedUrl.pathname.slice(1)
    if (body.method === 'initialize') {
      hitServers.push(tag)
      activeInflight += 1
      peakInflight = Math.max(peakInflight, activeInflight)
      await new Promise(r => setTimeout(r, 25))
      activeInflight -= 1
      if (tag === 'broken-auto') {
        throw new Error('ECONNREFUSED simulated offline server')
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        async text() {
          return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } })
        },
      }
    }
    if (body.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers: new Headers(), body: null }
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      async text() {
        return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: `get_${tag}`, inputSchema: { type: 'object', properties: {} } }] } })
      },
    }
  }

  // Session 1: user configures servers and enables autoConnect via setTrust
  const writer = createExternalMcpHost({ storePath: storeFile, allowExplicitLoopback: true, fetchImpl })
  t.after(() => writer.dispose())
  for (const name of ['auto-1', 'auto-2', 'auto-3', 'auto-4', 'broken-auto', 'manual-only', 'disabled-auto']) {
    assert.equal((await writer.upsert({ name, transport: 'http', url: `http://127.0.0.1:3845/${name}` })).status, 'ok')
  }
  for (const name of ['auto-1', 'auto-2', 'auto-3', 'auto-4', 'broken-auto']) {
    assert.equal((await writer.setTrust({ name, autoConnect: true })).status, 'ok')
  }
  assert.equal((await writer.setTrust({ name: 'disabled-auto', autoConnect: true, enabled: false })).status, 'ok')

  // Session 2 (fresh host instance reading persisted mcp.json after restart)
  const restarted = createExternalMcpHost({ storePath: storeFile, allowExplicitLoopback: true, fetchImpl })
  t.after(() => restarted.dispose())

  const autoRes = await restarted.autoConnectSaved({ concurrency: 2 })
  assert.equal(autoRes.status, 'ok')
  assert.deepEqual(autoRes.connected.sort(), ['auto-1', 'auto-2', 'auto-3', 'auto-4'])
  assert.equal(autoRes.failed.length, 1)
  assert.equal(autoRes.failed[0].name, 'broken-auto')
  assert.ok(peakInflight <= 2, `expected bounded concurrency <= 2, observed ${peakInflight}`)
  assert.equal(hitServers.includes('manual-only'), false)
  assert.equal(hitServers.includes('disabled-auto'), false)

  const listed = await restarted.list()
  assert.equal(listed.status, 'ok')
  const byName = new Map(listed.servers.map(s => [s.name, s]))
  assert.equal(byName.get('auto-1').connected, true)
  assert.equal(byName.get('auto-1').tools[0].name, 'get_auto-1')
  assert.equal(byName.get('broken-auto').connected, false)
  assert.equal(byName.get('broken-auto').status, 'error')
  assert.ok(byName.get('broken-auto').error.length > 0)
  assert.equal(byName.get('manual-only').connected, false)
  assert.equal(byName.get('manual-only').status, 'idle')
  assert.equal(byName.get('disabled-auto').connected, false)
})
