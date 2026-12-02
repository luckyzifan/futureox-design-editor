import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'
import { createExternalMcpHost, inferToolDanger, parseMcpJsonImport } from '../src/external-mcp-host.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'

function builtAgent() {
  const rel = p => new URL(p, import.meta.url).pathname
  return [
    process.env.DESIGN_AGENT_BIN,
    rel('../dist/bin/futureox-design-agent'),
    rel('../../../design-studio/target/desktop-dev/futureox-design-agent'),
    rel('../../../design-studio/target/release/futureox-design-agent'),
    rel('../../../design-studio/target/debug/futureox-design-agent'),
  ].find(c => c && existsSync(c))
}

test('inferToolDanger classifies MCP tools conservatively like nomi-ai', () => {
  assert.equal(inferToolDanger({ name: 'get_selection' }), 'safe')
  assert.equal(inferToolDanger({ name: 'list_components' }), 'safe')
  assert.equal(inferToolDanger({ name: 'delete_node' }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'mystery_action' }), 'dangerous')
  assert.equal(inferToolDanger({ name: 'mystery_action', annotations: { readOnlyHint: true } }), 'safe')
  assert.equal(inferToolDanger({ name: 'get_stuff', annotations: { destructiveHint: true } }), 'dangerous')
})

test('external-mcp-host imports mcp.json, connects to HTTP MCP, hides secrets, and calls tools', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-'))
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const msg = JSON.parse(raw)
      res.setHeader('content-type', 'application/json')
      res.setHeader('mcp-session-id', 'sess-ext-1')
      if (msg.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } } }))
      } else if (msg.method === 'tools/list') {
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              { name: 'get_brand_tokens', description: 'Read brand tokens', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
              { name: 'publish_tokens', description: 'Push tokens', inputSchema: { type: 'object', properties: {} }, annotations: { destructiveHint: true } },
            ],
          },
        }))
      } else if (msg.method === 'tools/call') {
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ primary: '#C45425', tool: msg.params.name }) }] },
        }))
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json') })
  try {
    const parsed = parseMcpJsonImport(JSON.stringify({
      mcpServers: {
        brand: {
          url: `http://127.0.0.1:${port}/mcp`,
          headers: { Authorization: 'Bearer super-secret-mcp-token' },
        },
      },
    }))
    assert.equal(parsed.length, 1)
    const imp = await host.importJson({
      json: JSON.stringify({
        mcpServers: {
          brand: {
            url: `http://127.0.0.1:${port}/mcp`,
            headers: { Authorization: 'Bearer super-secret-mcp-token' },
          },
        },
      }),
    })
    assert.equal(imp.status, 'ok')
    assert.deepEqual(imp.imported, ['brand'])

    const connected = await host.connect({ name: 'brand' })
    assert.equal(connected.status, 'ok')
    assert.equal(connected.server.connected, true)
    assert.equal(connected.server.tools.length, 2)
    assert.equal(connected.server.tools[0].danger, 'safe')
    assert.equal(connected.server.tools[1].danger, 'dangerous')
    assert.equal(JSON.stringify(connected).includes('super-secret-mcp-token'), false)

    const called = await host.call({ server: 'brand', tool: 'get_brand_tokens', arguments: {} })
    assert.equal(called.status, 'ok')
    assert.match(JSON.stringify(called.result), /#C45425/)

    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.equal(JSON.stringify(listed).includes('super-secret-mcp-token'), false)
  } finally {
    host.dispose()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('skills-host exposes built-in design skills and manages custom SKILL.md safely', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-skills-'))
  const host = createDesignSkillsHost({ skillsDir: dir })
  try {
    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.ok(listed.skills.some(s => s.name === 'design-system-audit' && s.builtin))

    const saved = await host.save({
      name: 'brand-hero',
      title: '品牌首屏规范',
      description: '按照品牌视觉规范构建首屏布局',
      body: '# Brand Hero\n\n使用 1440px 画板与 8px 节奏间距。',
    })
    assert.equal(saved.status, 'ok')

    const loaded = await host.load({ name: 'brand-hero' })
    assert.equal(loaded.status, 'ok')
    assert.match(loaded.skill.body, /1440px/)

    const toggled = await host.toggle({ name: 'design-system-audit', enabled: false })
    assert.equal(toggled.status, 'ok')
    assert.equal(toggled.enabled, false)

    const removed = await host.remove({ name: 'brand-hero' })
    assert.equal(removed.status, 'ok')
    const builtinRemove = await host.remove({ name: 'design-system-audit' })
    assert.equal(builtinRemove.status, 'error')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('design-agent-host exposes presets, probe, models, and live SSE stream over the Rust binary', async () => {
  const bin = builtAgent()
  assert.ok(bin, 'futureox-design-agent binary must be built')
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-stream-'))
  const mockLlm = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [{ id: 'mock-vision-1' }, { id: 'mock-code-2' }] }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}')
        if (!parsed.stream) {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"choices":[{"delta":{"reasoning_content":"思考布局"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"你好，设计师"}}]}\n\n')
        res.write('data: {"usage":{"prompt_tokens":40,"completion_tokens":12,"total_tokens":52}}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => mockLlm.listen(0, '127.0.0.1', resolve))
  const llmPort = mockLlm.address().port
  const host = createDesignAgentHost({ bin, port: 39341, storePath: path.join(dir, 'providers.json') })
  try {
    const presetsRes = await host.presets()
    assert.equal(presetsRes.status, 'ok')
    assert.ok(presetsRes.presets.length >= 21)
    assert.ok(presetsRes.presets.some(p => p.id === 'zhipu-coding' && p.codingPlan === true))

    const probeRes = await host.probe({ baseUrl: `http://127.0.0.1:${llmPort}/v1`, secret: 'sk-demo', model: 'mock-vision-1' })
    assert.equal(probeRes.status, 'ok')
    assert.equal(probeRes.probe.ok, true)
    assert.equal(probeRes.probe.models.length, 2)

    await host.upsert({
      id: 'mock-stream',
      name: 'Mock Stream',
      kind: 'api',
      base_url: `http://127.0.0.1:${llmPort}/v1`,
      model: 'mock-vision-1',
      secret: 'sk-demo',
      wire: 'openai_chat',
    })
    await host.activate({ id: 'mock-stream' })

    const events = []
    const streamRes = await host.stream({
      streamId: 'st-1',
      sessionId: 'sess-stream',
      system: 'you are a design assistant',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    }, ev => events.push(ev))
    assert.equal(streamRes.status, 'ok')
    assert.ok(events.some(e => e.type === 'reasoning' && e.text === '思考布局'))
    assert.ok(events.some(e => e.type === 'delta' && e.text === '你好，设计师'))
    assert.ok(events.some(e => e.type === 'done' && e.usage?.totalTokens === 52))
  } finally {
    host.dispose()
    mockLlm.close()
    await rm(dir, { recursive: true, force: true })
  }
})
