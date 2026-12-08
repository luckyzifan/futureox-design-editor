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
import { createDesignMemoryHost } from '../src/memory-host.mjs'
import { createDesignKnowledgeHost } from '../src/knowledge-host.mjs'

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

    const trusted = await host.setTrust({ name: 'brand', trustLevel: 'auto', autoConnect: true })
    assert.equal(trusted.status, 'ok')
    assert.equal(trusted.server.trustLevel, 'auto')
    assert.equal(trusted.server.autoConnect, true)
    assert.equal(trusted.server.connected, true)
  } finally {
    host.dispose()
    server.closeAllConnections?.()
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

    // 4th-axis Craft frontmatter composition & fail-closed validation
    const builtinLoaded = await host.load({ name: 'landing-page-craft' })
    assert.equal(builtinLoaded.status, 'ok')
    assert.deepEqual(builtinLoaded.skill.craft, ['typography', 'color', 'layout-rhythm', 'anti-ai-slop'])
    assert.match(builtinLoaded.skill.craftPrompt, /Anti-AI-Slop/)

    const craftedSave = await host.save({
      name: 'crafted-card',
      title: '精致卡片规范',
      description: '显式组合 typography 与 accessibility-baseline',
      craft: ['typography', 'accessibility-baseline'],
      body: '# Crafted Card\n\n使用清晰字阶与高对比度。',
    })
    assert.equal(craftedSave.status, 'ok')
    assert.deepEqual(craftedSave.craft, ['typography', 'accessibility-baseline'])
    const craftedLoad = await host.load({ name: 'crafted-card' })
    assert.equal(craftedLoad.status, 'ok')
    assert.deepEqual(craftedLoad.skill.craft, ['typography', 'accessibility-baseline'])
    assert.match(craftedLoad.skill.craftPrompt, /WCAG 2\.1 AA/)
    assert.doesNotMatch(craftedLoad.skill.craftPrompt, /Anti-AI-Slop/)

    // Unknown craft slug must fail closed without writing SKILL.md
    const invalidCraft = await host.save({
      name: 'bad-craft-skill',
      title: '非法规则',
      description: '包含未知 craft 分组',
      craft: ['typography', 'unknown-craft-axis'],
      body: '# Bad Craft',
    })
    assert.equal(invalidCraft.status, 'error')
    assert.equal(invalidCraft.code, 'SKILL_INVALID_CRAFT')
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

    // Usage ledger records the completed stream call
    const usageRes = await host.usage()
    assert.equal(usageRes.status, 'ok')
    assert.equal(usageRes.summary.totalCalls, 1)
    assert.equal(usageRes.summary.totalTokens, 52)
    assert.equal(usageRes.summary.byProvider.length, 1)

    // Gateway config & outbound privacy dry-run tester
    const cfgBefore = await host.getConfig()
    assert.equal(cfgBefore.status, 'ok')
    assert.equal(cfgBefore.config.privacy.enabled, true)

    const cfgAfter = await host.setConfig({
      autoFallback: true,
      cooldownSecs: 45,
      autoCompactTokens: 24000,
      defaultPermissionMode: 'ask',
      privacy: {
        enabled: true,
        strictEntropy: false,
        restoreOnReturn: true,
        skipLocalhost: true,
        customSecrets: ['ACME-INTERNAL-DESIGN-SECRET-99'],
      },
    })
    assert.equal(cfgAfter.status, 'ok')
    assert.equal(cfgAfter.config.cooldownSecs, 45)
    assert.equal(cfgAfter.config.privacy.customSecretCount, 1)

    const privTest = await host.testPrivacy({
      text: 'token=sk-proj-abcdefghijklmnopqrstuvwxyz123456 and ACME-INTERNAL-DESIGN-SECRET-99',
      baseUrl: 'https://api.openai.com/v1',
    })
    assert.equal(privTest.status, 'ok')
    assert.equal(privTest.hits.length, 2)
    assert.equal(privTest.maskedText.includes('sk-proj-'), false)
    assert.equal(privTest.maskedText.includes('ACME-INTERNAL-DESIGN-SECRET-99'), false)

    const resetRes = await host.resetUsage()
    assert.equal(resetRes.status, 'ok')
    const usageAfterReset = await host.usage()
    assert.equal(usageAfterReset.status, 'ok')
    assert.equal(usageAfterReset.summary.totalCalls, 0)
  } finally {
    host.dispose()
    mockLlm.closeAllConnections?.()
    mockLlm.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('memory-host persists design memories, blocks secret leaks, and searches locally', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-mem-'))
  const file = path.join(dir, 'design-memory.json')
  const host = createDesignMemoryHost({ storePath: file })
  try {
    const blocked = await host.add({ content: '我的密钥是 sk-ant-api03-abcdef1234567890abcdef', category: 'brand' })
    assert.equal(blocked.status, 'error')
    assert.equal(blocked.code, 'MEMORY_SECRET')

    const added = await host.add({ content: '品牌主色使用赤陶橙 #C45425，圆角统一 12px', category: 'color', pinned: true })
    assert.equal(added.status, 'ok')
    assert.equal(added.stats.pinnedCount, 1)

    const dup = await host.add({ content: '品牌主色使用赤陶橙 #C45425，圆角统一 12px', category: 'color' })
    assert.equal(dup.status, 'ok')
    assert.equal(dup.deduplicated, true)

    await host.add({ content: '正文采用 14px Inter，行高 1.55', category: 'typography' })
    const hits = await host.search({ query: '主色 圆角' })
    assert.equal(hits.status, 'ok')
    assert.ok(hits.hits.length >= 1)
    assert.match(hits.hits[0].content, /#C45425/)

    // Reload from disk in fresh instance
    const reloaded = createDesignMemoryHost({ storePath: file })
    const listed = await reloaded.list()
    assert.equal(listed.status, 'ok')
    assert.equal(listed.items.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('knowledge-host chunks Markdown specs and retrieves with offline BM25 + CJK bigrams', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-kb-'))
  const file = path.join(dir, 'design-knowledge.json')
  const host = createDesignKnowledgeHost({ storePath: file })
  try {
    const added = await host.add({
      title: '移动端设计系统规范',
      tags: ['design-system', 'tokens'],
      content: '# 色彩体系\n\n品牌强调色为赤陶橙 #C45425，禁用态透明度 0.38。\n\n## 间距与栅格\n\n基准栅格为 8px，卡片内边距采用 16px 或 24px，按钮高度 44px。',
    })
    assert.equal(added.status, 'ok')
    assert.ok(added.doc.chunkCount >= 2)

    const res = await host.search({ query: '卡片内边距 按钮高度', limit: 3 })
    assert.equal(res.status, 'ok')
    assert.ok(res.hits.length >= 1)
    assert.match(res.hits[0].text, /44px/)

    // Disable document -> no hits
    await host.update({ id: added.doc.id, enabled: false })
    const empty = await host.search({ query: '卡片内边距' })
    assert.equal(empty.status, 'ok')
    assert.equal(empty.hits.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
