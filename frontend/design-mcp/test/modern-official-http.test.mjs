// Optional real official SDK 2.4.0 StreamableHTTPClientTransport against the
// production loopback HTTP adapter and a deterministic read-only fixture backend.
// Set MCP_OFFICIAL_SDK_ROOT to an already installed @modelcontextprotocol/client
// v2 project. No installation, network access or dependency mutation is done here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { startLoopbackFigmaMcp } from '../src/figma-http.mjs'
import { modernKeys as K, MODERN_PROTOCOL_VERSION as V } from '../src/modern-protocol.mjs'

const sdkRoot = process.env.MCP_OFFICIAL_SDK_ROOT
const sdk = sdkRoot ? createRequire(path.join(sdkRoot, 'package.json')) : undefined
const Client = sdk?.('@modelcontextprotocol/client').Client
const StreamableHTTPClientTransport = sdk?.('@modelcontextprotocol/client').StreamableHTTPClientTransport
const token = '12'.repeat(16)
const authorization = `Bearer ${token}`
const descriptor = { name: 'design_export', description: 'Fixture operation', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }

function fixture() {
  const counts = { catalogCalls: 0, toolCalls: 0 }
  return {
    counts,
    backend: {
      listTools: async () => { counts.catalogCalls++; return [descriptor] },
      callTool: async () => {
        counts.toolCalls++
        return {
          ok: true, method: 'document.export', documentId: 'doc', session: 1, revision: 1,
          result: { format: 'futureox.design-document.v1', mimeType: 'application/json', content: '{"fixture":true}' },
        }
      },
    },
  }
}

for (const mode of ['auto', 'pinned-modern', 'legacy']) {
  test(`official SDK ${mode}: loopback HTTP discovery, session lifecycle and tools`, { skip: !sdkRoot, timeout: 20000 }, async t => {
    const f = fixture()
    const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
    t.after(() => server.close())
    const options = mode === 'auto' ? { versionNegotiation: { mode: 'auto', probe: { timeoutMs: 3000, maxRetries: 0 } } }
      : mode === 'pinned-modern' ? { versionNegotiation: { mode: { pin: V } } } : {}
    const client = new Client({ name: 'futureox-official-http-validation', version: '1' }, options)
    const frames = []
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { authorization } },
      fetch: async (url, init) => {
        const headers = Object.fromEntries(new Headers(init?.headers).entries())
        let message
        if (typeof init?.body === 'string') {
          try { message = JSON.parse(init.body) } catch {}
        }
        frames.push({ method: init?.method ?? 'GET', headers, message })
        return fetch(url, init)
      },
    })
    try {
      await client.connect(transport)
      const modern = mode !== 'legacy'
      assert.equal(client.getProtocolEra(), modern ? 'modern' : 'legacy')
      assert.equal(client.getNegotiatedProtocolVersion(), modern ? V : '2025-11-25')
      assert.equal(client.getServerVersion()?.name, 'futureox-design')
      assert.deepEqual(client.getServerCapabilities(), { tools: {}, resources: {}, prompts: {} })
      assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

      if (modern) {
        assert.equal(transport.sessionId, undefined)
        assert.equal(frames.some(frame => frame.message?.method === 'initialize'), false)
        assert.ok(frames.some(frame => frame.message?.method === 'server/discover'))
        assert.ok(frames.every(frame => frame.method === 'POST'))
        assert.ok(frames.every(frame => frame.headers['mcp-session-id'] === undefined))
        const discovered = await client.discover()
        assert.deepEqual(discovered.supportedVersions, [V])
        assert.equal(discovered._meta[K.serverInfo].name, 'futureox-design')
        assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })
      } else {
        assert.match(transport.sessionId ?? '', /^[0-9a-f-]{36}$/)
        assert.ok(frames.some(frame => frame.message?.method === 'initialize'))
      }

      assert.ok((await client.listPrompts()).prompts.some(prompt => prompt.name === 'create_design_system_rules'))
      assert.match((await client.getPrompt({ name: 'create_design_system_rules' })).messages[0].content.text, /design_collection_list/)
      assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })

      const tools = await client.listTools()
      assert.deepEqual(tools.tools.map(tool => tool.name), ['design_export'])
      assert.deepEqual(f.counts, { catalogCalls: 1, toolCalls: 0 })
      const call = await client.callTool({ name: 'design_export', arguments: {} })
      assert.equal(call.isError, false)
      assert.equal(call.structuredContent.result.resourceOnly, true)
      assert.equal(call.structuredContent.result.resources[0].field, 'content')
      const link = call.content.find(content => content.type === 'resource_link')
      assert.ok(link)
      assert.equal((await client.readResource({ uri: link.uri })).contents[0].text, '{"fixture":true}')
      const resources = (await client.listResources()).resources
      assert.ok(resources.some(resource => resource.uri === 'futureox-design://automation/capabilities'))
      assert.equal(resources.some(resource => resource.uri === link.uri), !modern)
      const capabilities = await client.readResource({ uri: 'futureox-design://automation/capabilities' })
      assert.equal(JSON.parse(capabilities.contents[0].text).protocolVersion, modern ? V : '2025-11-25')
      assert.deepEqual((await client.listResourceTemplates()).resourceTemplates, [])
      await assert.rejects(client.readResource({ uri: 'futureox-design://missing' }), error => error.code === (modern ? -32602 : -32002))
      assert.equal(f.counts.toolCalls, 1)

      if (modern) {
        const posts = frames.filter(frame => frame.method === 'POST')
        assert.ok(posts.every(frame => frame.headers['mcp-protocol-version'] === V))
        assert.ok(posts.every(frame => frame.headers['mcp-method'] === frame.message.method))
        assert.ok(posts.every(frame => frame.headers['mcp-session-id'] === undefined))
        assert.equal(posts.find(frame => frame.message.method === 'tools/call').headers['mcp-name'], 'design_export')
        assert.equal(posts.find(frame => frame.message.method === 'resources/read' && frame.message.params?.uri === link.uri).headers['mcp-name'], link.uri)
      } else {
        const posts = frames.filter(frame => frame.method === 'POST' && frame.message?.method !== 'initialize')
        assert.ok(posts.length > 0)
        assert.ok(posts.every(frame => frame.headers['mcp-session-id'] === transport.sessionId))
        assert.ok(frames.every(frame => frame.headers['mcp-method'] === undefined && frame.headers['mcp-name'] === undefined))
      }
    } finally {
      await client.close()
    }
  })
}

test('official SDK pinned-modern HTTP rejects unauthorized and disallowed-Origin probes before backend work', { skip: !sdkRoot, timeout: 20000 }, async t => {
  const f = fixture()
  const server = await startLoopbackFigmaMcp({ backend: f.backend, token, port: 0 })
  t.after(() => server.close())
  for (const headers of [
    { authorization: 'Bearer wrong-token' },
    { authorization, origin: 'https://attacker.invalid' },
  ]) {
    const client = new Client({ name: 'futureox-official-http-negative', version: '1' }, { versionNegotiation: { mode: { pin: V } } })
    const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } })
    await assert.rejects(client.connect(transport))
    await client.close().catch(() => {})
  }
  assert.deepEqual(f.counts, { catalogCalls: 0, toolCalls: 0 })
})
