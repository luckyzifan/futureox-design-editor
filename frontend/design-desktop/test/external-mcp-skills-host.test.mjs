import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'
import { createExternalMcpHost, inferToolDanger, parseMcpJsonImport } from '../src/external-mcp-host.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'
import { createDesignMemoryHost } from '../src/memory-host.mjs'
import { createDesignKnowledgeHost } from '../src/knowledge-host.mjs'

function builtAgent() {
  const rel = p => p && fileURLToPath(new URL(p, import.meta.url))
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
  // Cached classification follows annotation changes on the same tool object.
  const mutable = { name: 'mystery_action', annotations: { readOnlyHint: true } }
  assert.equal(inferToolDanger(mutable), 'safe')
  assert.equal(inferToolDanger(mutable), 'safe')
  mutable.annotations.destructiveHint = true
  assert.equal(inferToolDanger(mutable), 'dangerous')
  mutable.annotations.destructiveHint = false
  mutable.annotations.readOnlyHint = false
  assert.equal(inferToolDanger(mutable), 'dangerous')
  assert.equal(inferToolDanger({ name: 'x'.repeat(300) }), 'dangerous')
})

test('external-mcp-host imports mcp.json, connects to HTTP MCP, hides secrets, and calls tools', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ext-mcp-'))
  const seenMethods = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const msg = JSON.parse(raw)
      seenMethods.push(msg.method)
      res.setHeader('content-type', 'application/json')
      res.setHeader('mcp-session-id', 'sess-ext-1')
      if (msg.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } } }))
      } else if (msg.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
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
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json'), allowLoopback: true })
  try {
    const parsed = parseMcpJsonImport(JSON.stringify({
      mcpServers: {
        brand: {
          url: `http://127.0.0.1:${port}/mcp`,
          headers: { Authorization: 'Bearer super-secret-mcp-token' },
        },
      },
    }), { allowLoopback: true })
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
    assert.deepEqual(seenMethods.slice(0, 3), ['initialize', 'notifications/initialized', 'tools/list'])
    assert.equal(connected.server.tools.length, 2)
    assert.equal(connected.server.tools[0].danger, 'safe')
    assert.equal(connected.server.tools[1].danger, 'dangerous')
    assert.equal(JSON.stringify(connected).includes('super-secret-mcp-token'), false)

    assert.equal((await host.setTrust({ name: 'brand', trustLevel: 'read-auto' })).status, 'ok')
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

    // Disabling via setTrust must disconnect immediately, and connect() must refuse disabled servers (#2634)
    const disabled = await host.setTrust({ name: 'brand', enabled: false })
    assert.equal(disabled.status, 'ok')
    assert.equal(disabled.server.enabled, false)
    assert.equal(disabled.server.connected, false)
    assert.equal(disabled.server.status, 'idle')
    const refusedConnect = await host.connect({ name: 'brand' })
    assert.equal(refusedConnect.status, 'error')
    assert.equal(refusedConnect.code, 'MCP_DISABLED')
    const refusedCall = await host.call({ server: 'brand', tool: 'get_brand_tokens', arguments: {} })
    assert.equal(refusedCall.status, 'error')
    assert.equal(refusedCall.code, 'MCP_DISCONNECTED')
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

test('memory-host search caches item analysis case-insensitively and invalidates on content/category updates', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-mem-cache-'))
  const host = createDesignMemoryHost({ storePath: path.join(dir, 'design-memory.json') })
  try {
    const first = await host.add({ content: 'Brand Primary Color #C45425 圆角统一', category: 'color' })
    const second = await host.add({ content: 'Typography Inter 14px line height', category: 'typography' })
    assert.equal(first.status, 'ok')
    assert.equal(second.status, 'ok')

    const lower = await host.search({ query: 'brand primary', limit: 5 })
    const upper = await host.search({ query: 'BRAND PRIMARY', limit: 5 })
    assert.equal(lower.status, 'ok')
    assert.equal(lower.hits[0].id, first.item.id)
    assert.deepEqual(upper, lower, 'cached analysis must preserve case-insensitive substring and token scoring')

    // Updating content replaces cached tokens and lowercase content.
    assert.equal((await host.update({ id: first.item.id, content: 'Layout Grid Spacing 8px', category: 'layout' })).status, 'ok')
    const stale = await host.search({ query: 'brand primary', limit: 5 })
    assert.equal(stale.hits.some(hit => hit.id === first.item.id), false)
    const fresh = await host.search({ query: 'GRID spacing', limit: 5 })
    assert.equal(fresh.hits[0].id, first.item.id)

    // Category-only update invalidates the cached category tokens.
    const categoryItem = await host.add({ content: 'Acme wordmark', category: 'brand' })
    assert.equal((await host.search({ query: 'brand acme' })).hits.some(hit => hit.id === categoryItem.item.id), true)
    assert.equal((await host.update({ id: categoryItem.item.id, category: 'layout', content: 'Zephyr wordmark' })).status, 'ok')
    assert.equal((await host.search({ query: 'brand acme' })).hits.some(hit => hit.id === categoryItem.item.id), false)
    const updated = await host.search({ query: 'layout zephyr' })
    assert.equal(updated.hits[0].id, categoryItem.item.id)
    assert.deepEqual(await host.search({ query: 'layout zephyr' }), updated)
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

test('knowledge-host caches repeated searches and invalidates on title/content/enabled/remove updates', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-kb-cache-'))
  const host = createDesignKnowledgeHost({ storePath: path.join(dir, 'design-knowledge.json') })
  try {
    const first = await host.add({ title: 'ZebraTitle 规范', tags: ['alpha-tag'], content: '# 按钮\n\nPrimary spacing 44px 圆角' })
    const second = await host.add({ title: 'Other 规范', content: '# 颜色\n\nSecondary palette #C45425' })
    assert.equal(first.status, 'ok')
    assert.equal(second.status, 'ok')
    const id = first.doc.id

    const repeated = await host.search({ query: 'zebratitle', limit: 5 })
    assert.equal(repeated.hits[0].docId, id)
    assert.deepEqual(await host.search({ query: 'zebratitle', limit: 5 }), repeated)

    // Title-only update replaces the doc object and invalidates cached title tokens/substring.
    assert.equal((await host.update({ id, title: 'QuokkaTitle 规范' })).status, 'ok')
    assert.equal((await host.search({ query: 'zebratitle' })).hits.length, 0)
    assert.equal((await host.search({ query: 'quokkatitle' })).hits[0].docId, id)

    // Content update replaces chunks and invalidates cached token maps/text.
    assert.equal((await host.update({ id, content: '# 阴影\n\nNebula shadow blur 8px' })).status, 'ok')
    assert.equal((await host.search({ query: 'primary spacing' })).hits.length, 0)
    const nebula = await host.search({ query: 'nebula shadow', limit: 5 })
    assert.equal(nebula.hits[0].docId, id)
    assert.deepEqual(await host.search({ query: 'nebula shadow', limit: 5 }), nebula)

    // Enabled-only update creates a new doc object; re-enabling must search fresh state.
    assert.equal((await host.update({ id, enabled: false })).status, 'ok')
    assert.equal((await host.search({ query: 'nebula shadow' })).hits.length, 0)
    assert.equal((await host.update({ id, enabled: true })).status, 'ok')
    assert.equal((await host.search({ query: 'nebula shadow' })).hits[0].docId, id)

    // Removal drops cached analysis.
    assert.equal((await host.remove({ id })).status, 'ok')
    assert.equal((await host.search({ query: 'nebula shadow' })).hits.length, 0)
    assert.equal((await host.search({ query: 'secondary palette' })).hits[0].docId, second.doc.id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('knowledge-host searches an oversized document transiently without caching it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-kb-huge-'))
  const file = path.join(dir, 'design-knowledge.json')
  try {
    const content = 'x'.repeat(2_000_001)
    await writeFile(file, JSON.stringify({
      docs: [{
        id: 'huge-doc',
        title: 'HugeTitle 规范',
        tags: ['huge-tag'],
        content,
        chunks: [{ heading: '大文档', text: 'needle 超大文档内容 oversized-token' }],
        charCount: content.length,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      }],
    }))
    const host = createDesignKnowledgeHost({ storePath: file })
    const first = await host.search({ query: 'oversized-token', limit: 3 })
    assert.equal(first.status, 'ok')
    assert.equal(first.hits[0].docId, 'huge-doc')
    const second = await host.search({ query: 'oversized-token', limit: 3 })
    assert.deepEqual(second, first)
    assert.equal((await host.search({ query: 'hugetitle', limit: 3 })).hits[0].docId, 'huge-doc')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
