import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'
import { createElectronMemoryCleaner } from '../src/memory-cleanup.mjs'
import { createExternalMcpHost } from '../src/external-mcp-host.mjs'

test('WorkspaceSqliteWorker handles 24 concurrent mixed encode/decode requests with full and subarray transfers', async () => {
  const codec = createWorkspaceSqliteCodec()
  try {
    const tasks = Array.from({ length: 24 }, (_, i) => {
      if (i % 3 === 0) {
        return codec.encodeRequest(`req-json-${i}`, 'workspace.commit', {
          documentJson: JSON.stringify({ id: `doc-${i}`, name: `Doc ${i}`, seq: i }),
        })
      }
      if (i % 3 === 1) {
        const raw = deflateSync(Buffer.from(JSON.stringify({ id: `doc-${i}`, seq: i })))
        // Wrap inside a larger ArrayBuffer to exercise subarray copy path
        const wrapper = new Uint8Array(raw.byteLength + 16)
        wrapper.set(raw, 8)
        const slice = wrapper.subarray(8, 8 + raw.byteLength)
        return codec.encodeRequest(`req-slice-${i}`, 'workspace.commit', { documentDeflate: slice })
      }
      const payload = Buffer.from(JSON.stringify({ id: `resp-${i}`, result: { ok: true, seq: i } }))
      return codec.decodeResponse(payload)
    })

    const results = await Promise.all(tasks)
    assert.equal(results.length, 24)
    for (let i = 0; i < 24; i++) {
      if (i % 3 === 2) {
        assert.equal(results[i].response.id, `resp-${i}`)
        assert.equal(results[i].response.result.seq, i)
      } else {
        assert.ok(Buffer.isBuffer(results[i].frame))
        assert.ok(results[i].frame.byteLength > 0)
      }
    }
  } finally {
    await codec.close()
  }
})

test('WorkspaceSqliteWorker rejects in-flight concurrent requests cleanly when closed mid-flight', async () => {
  const codec = createWorkspaceSqliteCodec()
  const inflight = Array.from({ length: 8 }, (_, i) =>
    codec.encodeRequest(`race-${i}`, 'workspace.open', { id: `doc-${i}` }),
  )
  const closing = codec.close()
  const settled = await Promise.allSettled(inflight)
  await closing
  // Every request must either resolve cleanly or reject with a deterministic Error — never hang
  assert.equal(settled.length, 8)
  for (const item of settled) {
    if (item.status === 'rejected') {
      assert.match(String(item.reason?.message || item.reason), /SQLite worker closed/)
    }
  }
  await assert.rejects(() => codec.encodeRequest('after-close', 'workspace.open', { id: 'x' }), /SQLite worker closed/)
})

test('Electron memory cleaner coalesces concurrent reclaims, isolates destructive close, and survives minimize/restore bursts', async () => {
  let cacheRuns = 0
  let notifyCount = 0
  let disposeRuns = 0
  let releaseCache
  const cacheGate = new Promise(resolve => { releaseCache = resolve })
  let destroyed = false
  const win = new EventEmitter()
  win.isDestroyed = () => destroyed

  const cleaner = createElectronMemoryCleaner({
    getWindow: () => win,
    getSession: () => ({
      async clearCache() {
        cacheRuns++
        if (cacheRuns === 1) await cacheGate
      },
      async clearCodeCaches() {},
    }),
    disposeLargeDocuments: async () => { disposeRuns++ },
    notifyRenderer: () => { notifyCount++ },
    idleDelayMs: 10,
  })
  const detach = cleaner.attachWindow(win)

  // Three concurrent non-destructive reclaims coalesce into ONE execution
  const r1 = cleaner.reclaim('manual')
  const r2 = cleaner.reclaim('manual')
  const r3 = cleaner.reclaim('power-suspend')
  assert.equal(r1, r2)
  assert.equal(r2, r3)

  // Window becomes destroyed mid-flight; destructive close must still run without notifying dead renderer
  destroyed = true
  const closedPromise = cleaner.onWindowClosed()
  releaseCache()

  const [res1, closedRes] = await Promise.all([r1, closedPromise])
  assert.equal(res1.status, 'ok')
  assert.equal(closedRes.status, 'ok')
  assert.equal(notifyCount, 0)
  assert.equal(disposeRuns, 1)

  // Rapid minimize/hide/restore/focus storm must not leak timers or double-trigger
  destroyed = false
  for (let i = 0; i < 20; i++) {
    win.emit('minimize')
    win.emit('hide')
    win.emit('restore')
    win.emit('focus')
  }
  await new Promise(r => setTimeout(r, 30))
  assert.equal(notifyCount, 0)

  // Double concurrent dispose is idempotent
  detach()
  await Promise.all([cleaner.dispose(), cleaner.dispose()])
})

test('ExternalMcpHost handles concurrent call() racing with disconnect() and dispose() without unhandled rejections', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-concurrency-'))
  const file = path.join(dir, 'mcp.json')
  try {
    let releaseCall
    const callBlocked = new Promise(resolve => { releaseCall = resolve })
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      if (body.method === 'tools/call') await callBlocked
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        async json() {
          if (body.method === 'initialize') return { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }
          if (body.method === 'tools/list') return { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'ping' }] } }
          return { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'pong' }] } }
        },
      }
    }
    const host = createExternalMcpHost({ storePath: file, fetchImpl })
    assert.equal((await host.upsert({ name: 'svc', transport: 'http', url: 'https://mcp.example.test/mcp' })).status, 'ok')
    assert.equal((await host.connect({ name: 'svc' })).status, 'ok')

    const callPromise = host.call({ server: 'svc', tool: 'ping', arguments: {} })
    const disconnectPromise = host.disconnect({ name: 'svc' })
    releaseCall()
    const [callRes, discRes] = await Promise.all([callPromise, disconnectPromise])
    assert.equal(discRes.status, 'ok')
    assert.ok(callRes.status === 'ok' || callRes.status === 'error')

    // Subsequent call after disconnect fails closed with MCP_DISCONNECTED
    const afterDisc = await host.call({ server: 'svc', tool: 'ping', arguments: {} })
    assert.equal(afterDisc.status, 'error')
    assert.equal(afterDisc.code, 'MCP_DISCONNECTED')
    host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
