import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createExternalMcpHost } from '../src/external-mcp-host.mjs'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'
import { LocalAutomationBridge } from '../src/automation-bridge.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'

test('external-mcp-host fails closed on corrupt mcp.json without overwriting user config (#2320)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-corrupt-'))
  const file = path.join(dir, 'mcp.json')
  try {
    const corrupt = '{ "mcpServers": { "broken": '
    await writeFile(file, corrupt, 'utf8')
    const host = createExternalMcpHost({ storePath: file })

    const listed = await host.list()
    assert.equal(listed.status, 'error')
    assert.equal(listed.code, 'MCP_CONFIG_CORRUPT')

    const upserted = await host.upsert({ name: 'new-server', transport: 'http', url: 'https://example.com/mcp' })
    assert.equal(upserted.status, 'error')
    assert.equal(upserted.code, 'MCP_CONFIG_CORRUPT')

    // Original corrupt file must NOT be overwritten, and a private backup is
    // preserved alongside it for manual recovery.
    assert.equal(await readFile(file, 'utf8'), corrupt)
    const backups = (await readdir(dir)).filter(name => name.startsWith('mcp.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(path.join(dir, backups[0]), 'utf8'), corrupt)
    host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('external-mcp-host supersedes racing concurrent connect() calls cleanly (#2320)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-race-'))
  const file = path.join(dir, 'mcp.json')
  try {
    let callCount = 0
    let releaseFirst
    const firstBlocked = new Promise(resolve => { releaseFirst = resolve })
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      const seq = ++callCount
      if (seq === 1 && body.method === 'initialize') await firstBlocked
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        async json() {
          if (body.method === 'initialize') return { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }
          return { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: `tool_seq_${seq}` }] } }
        },
      }
    }
    const host = createExternalMcpHost({ storePath: file, fetchImpl })
    const added = await host.upsert({ name: 'svc', transport: 'http', url: 'https://mcp.example.test/mcp' })
    assert.equal(added.status, 'ok')

    const firstConnect = host.connect({ name: 'svc' })
    const secondConnect = host.connect({ name: 'svc' })
    const secondResult = await secondConnect
    assert.equal(secondResult.status, 'ok')

    releaseFirst()
    const firstResult = await firstConnect
    assert.equal(firstResult.status, 'error')
    assert.equal(firstResult.code, 'MCP_SUPERSEDED')

    host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('corrupt design-agent config fails closed with a backup before mutating remote state (#2320)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-corrupt-'))
  const file = path.join(dir, 'design-agent-config.json')
  try {
    const corrupt = '{"privacy": {"customSecrets": ["top-secret"'
    await writeFile(file, corrupt, 'utf8')
    let fetchCalls = 0
    const host = createDesignAgentHost({
      bin: path.join(dir, 'unused-bin'),
      configPath: file,
      fetchImpl: async () => {
        fetchCalls++
        return { ok: true, json: async () => ({}) }
      },
    })
    const result = await host.setConfig({ privacy: { enabled: true } })
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'AGENT_CONFIG_CORRUPT')
    assert.equal(fetchCalls, 0)
    assert.equal(await readFile(file, 'utf8'), corrupt)
    const backups = (await readdir(dir)).filter(name => name.startsWith('design-agent-config.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(path.join(dir, backups[0]), 'utf8'), corrupt)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('LocalAutomationBridge close chain recovers after a directory cleanup failure (#2320)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'automation-close-recovery-'))
  let removeCalls = 0
  try {
    const bridge = new LocalAutomationBridge({
      dispatch: async () => ({ capabilities: { methods: [] } }),
      temporaryRoot: root,
      removeDirectory: async (dir) => {
        removeCalls++
        if (removeCalls === 1) {
          await rm(dir, { recursive: true, force: true })
          throw Object.assign(new Error('EBUSY simulated cleanup failure'), { code: 'EBUSY' })
        }
        await rm(dir, { recursive: true, force: true })
      },
    })
    const editor = {
      documentId: 'doc-1',
      session: 1,
      name: 'Resilience Test',
      methods: [{ name: 'document.get', mutates: false }],
    }
    bridge.setEditor(editor)
    await bridge.enable('read')
    if (process.platform === 'win32') {
      await bridge.close()
    } else {
      await assert.rejects(() => bridge.close(), /EBUSY simulated cleanup failure/)
    }
    // A later enable + close must succeed instead of inheriting the rejection.
    const second = await bridge.enable('read')
    assert.equal(second.scope, 'read')
    await bridge.close()
    assert.equal(bridge.status().enabled, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace-sqlite-worker-host handles encode/decode and rejects cleanly after explicit close (#2320)', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    const encoded = await codec.encodeRequest('req-1', 'workspace.open', { id: 'doc-1' })
    assert.ok(Buffer.isBuffer(encoded.frame))
    assert.ok(encoded.frame.byteLength > 0)
  } finally {
    await codec.close()
  }
  await assert.rejects(
    () => codec.encodeRequest('req-2', 'workspace.open', { id: 'doc-2' }),
    /SQLite worker closed/,
  )
})
