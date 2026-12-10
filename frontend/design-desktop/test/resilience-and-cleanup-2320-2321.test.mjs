import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { LocalAutomationBridge } from '../src/automation-bridge.mjs'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'
import { createExternalMcpHost } from '../src/external-mcp-host.mjs'
import { closeSourceBitmapSampler } from '../src/source-bitmap.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'

test('issue #2320: SQLite worker recovers cleanly after unexpected exit and timeout instead of permanent poisoning', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlite-worker-recovery-'))
  try {
    const workerScript = path.join(dir, 'flaky-sqlite-worker.mjs')
    const markerFile = path.join(dir, 'runs.txt')
    await writeFile(
      workerScript,
      `import { parentPort } from 'node:worker_threads'
import { appendFileSync, readFileSync } from 'node:fs'
const marker = ${JSON.stringify(markerFile)}
appendFileSync(marker, 'start\\n')
const runCount = readFileSync(marker, 'utf8').trim().split('\\n').length
parentPort.on('message', (msg) => {
  if (runCount === 1) {
    process.exit(42)
  }
  if (runCount === 2) {
    // Hang forever to exercise timeout termination & recovery.
    return
  }
  const bytes = Buffer.from(JSON.stringify({ id: msg.requestId, method: msg.method, ok: true }))
  const frame = new Uint8Array(bytes.byteLength)
  frame.set(bytes)
  parentPort.postMessage({ id: msg.id, frame }, [frame.buffer])
})
`,
    )
    const codec = createWorkspaceSqliteCodec({ workerUrl: new URL(`file://${workerScript}`), timeoutMs: 120 })
    try {
      await assert.rejects(
        () => codec.encodeRequest('req-1', 'workspace.commit', { id: 'a' }),
        /exited with code 42/,
      )
      await assert.rejects(
        () => codec.encodeRequest('req-2', 'workspace.commit', { id: 'b' }),
        /timed out/,
      )
      const recovered = await codec.encodeRequest('req-3', 'workspace.commit', { id: 'c' })
      assert.equal(Buffer.isBuffer(recovered.frame), true)
      assert.deepEqual(JSON.parse(recovered.frame.toString('utf8')), {
        id: 'req-3',
        method: 'workspace.commit',
        ok: true,
      })
    } finally {
      await codec.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #2320: LocalAutomationBridge closing chain does not permanently poison after a directory cleanup failure', async () => {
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
    // Subsequent enable + close must succeed cleanly instead of inheriting the prior rejection.
    const second = await bridge.enable('read')
    assert.equal(second.scope, 'read')
    await bridge.close()
    assert.equal(bridge.status().enabled, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('issue #2320: corrupt external MCP config fails closed with backup instead of silently wiping servers', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-corrupt-config-'))
  try {
    const storePath = path.join(dir, 'mcp.json')
    const corruptContent = '{"mcpServers": { broken-json'
    await writeFile(storePath, corruptContent, 'utf8')

    const host = createExternalMcpHost({ storePath })
    const listed = await host.list()
    assert.equal(listed.status, 'error')
    assert.equal(listed.code, 'MCP_CONFIG_CORRUPT')

    const upserted = await host.upsert({ name: 'fresh', url: 'https://example.invalid/mcp' })
    assert.equal(upserted.status, 'error')
    assert.equal(upserted.code, 'MCP_CONFIG_CORRUPT')

    // Original file stays untouched and a backup copy exists alongside it.
    assert.equal(await readFile(storePath, 'utf8'), corruptContent)
    const files = await readdir(dir)
    const backups = files.filter(name => name.startsWith('mcp.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(path.join(dir, backups[0]), 'utf8'), corruptContent)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #2320: corrupt design-agent-config.json fails closed with backup before mutating remote or overwriting disk', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-corrupt-config-'))
  try {
    const configPath = path.join(dir, 'design-agent-config.json')
    const corruptContent = '{"privacy": {"customSecrets": ["top-secret"'
    await writeFile(configPath, corruptContent, 'utf8')
    let fetchCalls = 0
    const host = createDesignAgentHost({
      bin: path.join(dir, 'unused-bin'),
      configPath,
      fetchImpl: async () => {
        fetchCalls++
        return { ok: true, json: async () => ({}) }
      },
    })
    const result = await host.setConfig({ privacy: { enabled: true } })
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'AGENT_CONFIG_CORRUPT')
    assert.equal(fetchCalls, 0)
    assert.equal(await readFile(configPath, 'utf8'), corruptContent)
    const files = await readdir(dir)
    const backups = files.filter(name => name.startsWith('design-agent-config.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(path.join(dir, backups[0]), 'utf8'), corruptContent)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #2321: preload memory-trim IPC invokes webFrame.clearCache and source-bitmap close is idempotent', async () => {
  const preloadSource = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  const events = new EventEmitter()
  let cleared = 0
  const ipcRenderer = Object.assign(events, {
    postMessage: () => {},
    invoke: async () => ({ status: 'ok' }),
  })
  const context = vm.createContext({
    process: { argv: [] },
    require: () => ({
      ipcRenderer,
      contextBridge: { exposeInMainWorld: () => {} },
      webFrame: { clearCache: () => { cleared++ } },
      webUtils: undefined,
    }),
  })
  vm.runInContext(preloadSource, context)
  events.emit('design-desktop:memory-trim')
  assert.equal(cleared, 1)
  assert.equal(await closeSourceBitmapSampler(), 0)
})
