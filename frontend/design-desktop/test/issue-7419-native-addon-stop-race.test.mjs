import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NativeAddonRenderBridge } from '../src/native-addon.mjs'
import { registerNativeRender } from '../src/native-render.mjs'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSharedTextureResult(handleId) {
  const ioSurface = Buffer.alloc(8)
  ioSurface.writeBigUInt64LE(BigInt(0x2000 + handleId))
  return {
    width: 64,
    height: 48,
    pixelFormat: 'rgba',
    ioSurface,
    handleId,
    stats: { frames: 1, backend: 'metal', transport: 'shared-texture', readback_ms: 0 },
  }
}

function createRaceAddon({
  createSessionGate,
  renderGate,
  onEvent,
} = {}) {
  let nextSession = 1
  let nextHandle = 100
  const events = []
  const record = entry => {
    events.push(entry)
    onEvent?.(entry)
  }
  const releasedHandles = []
  const destroyedSessions = []
  let activeRenderStarted = deferred()

  return {
    events,
    releasedHandles,
    destroyedSessions,
    get renderStarted() {
      return activeRenderStarted.promise
    },
    resetRenderStarted() {
      activeRenderStarted = deferred()
    },
    addonInfo: () => ({
      abi: 'napi-v8',
      platform: 'macos',
      arch: 'aarch64',
      sharedTextureSupported: true,
    }),
    createSession: async () => {
      record('createSession:start')
      if (createSessionGate) await createSessionGate.promise
      const sessionId = nextSession++
      record(`createSession:end:${sessionId}`)
      return { sessionId, backend: 'metal', adapter: { name: 'Fake Metal', backend: 'metal' } }
    },
    loadDocument: async sessionId => {
      record(`loadDocument:${sessionId}`)
      return { ok: true }
    },
    renderFrame: async () => ({
      width: 4,
      height: 4,
      rgba: Buffer.alloc(64),
      encoding: 'rgba8',
      stats: {},
    }),
    renderSharedTexture: async sessionId => {
      const handleId = nextHandle++
      record(`renderSharedTexture:start:${sessionId}:${handleId}`)
      activeRenderStarted.resolve({ sessionId, handleId })
      if (renderGate) await renderGate.promise
      record(`renderSharedTexture:end:${sessionId}:${handleId}`)
      return makeSharedTextureResult(handleId)
    },
    releaseSharedTexture: (sessionId, handleId) => {
      record(`releaseSharedTexture:${sessionId}:${handleId}`)
      releasedHandles.push([sessionId, handleId])
      return true
    },
    stats: async () => ({ frames: 1 }),
    destroySession: async sessionId => {
      record(`destroySession:${sessionId}`)
      destroyedSessions.push(sessionId)
      return { ok: true }
    },
  }
}

test('issue #7419: stop() during pending renderSharedTexture never calls importSharedTexture and waits before destroySession', async () => {
  const renderGate = deferred()
  const addon = createRaceAddon({ renderGate })
  let importCalls = 0
  let sendCalls = 0
  const sharedTextureApi = {
    importSharedTexture() {
      importCalls += 1
      throw new Error('BUG: importSharedTexture must never be called after bridge.stop()')
    },
    async sendSharedTexture() {
      sendCalls += 1
    },
  }
  const bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    admission: 'coalesce',
    sharedTextureApi,
    sharedTextureDrainTimeoutMs: 50,
  })
  await bridge.load('{"schemaVersion":1}')

  const framePromise = bridge.frameSharedTexture(
    { pageId: 'p', width: 64, height: 48 },
    0,
    'exact',
    { id: 'mainFrame' },
  )
  const { sessionId, handleId } = await addon.renderStarted
  assert.equal(sessionId, 1)
  assert.equal(handleId, 100)

  // Concurrently stop the bridge while `renderSharedTexture` is still in flight.
  const stopPromise = bridge.stop()
  // Also assert repeated stop() returns the exact same shutdown promise.
  assert.strictEqual(bridge.stop(), stopPromise)

  // Allow microtasks to run: destroySession MUST NOT run while renderSharedTexture is still pending.
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(addon.destroyedSessions, [])

  // Now let `renderSharedTexture` resolve with a raw IOSurface handle.
  renderGate.resolve()

  await assert.rejects(framePromise, /Bridge stopped/)
  await stopPromise

  assert.equal(importCalls, 0, 'importSharedTexture must never be called for a stopped bridge')
  assert.equal(sendCalls, 0, 'sendSharedTexture must never be called for a stopped bridge')
  assert.deepEqual(addon.releasedHandles, [[1, 100]])
  assert.deepEqual(addon.destroyedSessions, [1])
  assert.equal(bridge.activeSharedTextureCount, 0)

  // Ordering invariant: releaseSharedTexture MUST happen BEFORE destroySession!
  const releaseIdx = addon.events.indexOf('releaseSharedTexture:1:100')
  const destroyIdx = addon.events.indexOf('destroySession:1')
  assert.ok(releaseIdx >= 0 && destroyIdx > releaseIdx, `Expected release before destroy, got: ${addon.events.join(' -> ')}`)
})

test('issue #7419: superseded sessionId during pending renderSharedTexture releases handle and skips importSharedTexture', async () => {
  const renderGate = deferred()
  const addon = createRaceAddon({ renderGate })
  let importCalls = 0
  const sharedTextureApi = {
    importSharedTexture() {
      importCalls += 1
      return { release() {} }
    },
    async sendSharedTexture() {},
  }
  const bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    sharedTextureApi,
  })
  await bridge.load('{"schemaVersion":1}')

  const framePromise = bridge.frameSharedTexture(
    { pageId: 'p', width: 64, height: 48 },
    0,
    'exact',
    { id: 'mainFrame' },
  )
  await addon.renderStarted
  // Simulate session replacement while renderSharedTexture was in flight.
  bridge.sessionId = 999
  renderGate.resolve()

  await assert.rejects(framePromise, /Bridge stopped/)
  assert.equal(importCalls, 0)
  assert.deepEqual(addon.releasedHandles, [[1, 100]])
  assert.equal(bridge.activeSharedTextureCount, 0)

  await bridge.stop()
})

test('issue #7419: stop() waits for in-flight sendSharedTexture and drains allReferencesReleased before destroySession', async () => {
  const sendGate = deferred()
  const addon = createRaceAddon()
  let allReleasedCb
  let importedReleased = 0
  const sharedTextureApi = {
    importSharedTexture({ allReferencesReleased }) {
      addon.events.push('importSharedTexture')
      allReleasedCb = allReferencesReleased
      return {
        release() {
          importedReleased += 1
          addon.events.push('imported.release')
        },
      }
    },
    async sendSharedTexture() {
      addon.events.push('sendSharedTexture:start')
      await sendGate.promise
      addon.events.push('sendSharedTexture:end')
    },
  }
  const bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    sharedTextureApi,
    sharedTextureDrainTimeoutMs: 200,
  })
  await bridge.load('{"schemaVersion":1}')

  const framePromise = bridge.frameSharedTexture(
    { pageId: 'p', width: 64, height: 48 },
    0,
    'exact',
    { id: 'mainFrame' },
  )
  await addon.renderStarted
  // Wait until sendSharedTexture has started.
  while (!addon.events.includes('sendSharedTexture:start')) {
    await Promise.resolve()
  }

  const stopPromise = bridge.stop()
  await Promise.resolve()
  assert.deepEqual(addon.destroyedSessions, [], 'destroySession must wait for sendSharedTexture')

  sendGate.resolve()
  await assert.rejects(framePromise, /Bridge stopped/)
  assert.equal(importedReleased, 1)

  // Still awaiting allReferencesReleased: destroySession has not fired yet.
  await Promise.resolve()
  assert.equal(bridge.activeSharedTextureCount, 1)
  assert.deepEqual(addon.destroyedSessions, [])

  // Electron notifies allReferencesReleased -> stop() immediately proceeds to destroySession.
  allReleasedCb()
  await stopPromise

  assert.equal(bridge.activeSharedTextureCount, 0)
  assert.deepEqual(addon.releasedHandles, [[1, 100]])
  assert.deepEqual(addon.destroyedSessions, [1])
  const releaseIdx = addon.events.indexOf('releaseSharedTexture:1:100')
  const destroyIdx = addon.events.indexOf('destroySession:1')
  assert.ok(releaseIdx >= 0 && destroyIdx > releaseIdx)
})

test('issue #7419: stop() bounds active handle drain without deadlock if allReferencesReleased arrives late or never', async () => {
  const addon = createRaceAddon()
  let allReleasedCb
  const sharedTextureApi = {
    importSharedTexture({ allReferencesReleased }) {
      allReleasedCb = allReferencesReleased
      return { release() {} }
    },
    async sendSharedTexture() {},
  }
  const bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    sharedTextureApi,
    sharedTextureDrainTimeoutMs: 25,
  })
  await bridge.load('{"schemaVersion":1}')

  const reply = await bridge.frameSharedTexture(
    { pageId: 'p', width: 64, height: 48 },
    0,
    'exact',
    { id: 'mainFrame' },
  )
  assert.equal(reply.transport, 'shared-texture')
  assert.equal(bridge.activeSharedTextureCount, 1)

  const started = Date.now()
  await bridge.stop()
  const elapsed = Date.now() - started
  assert.ok(elapsed < 1000, `stop() must finish boundedly without deadlock (took ${elapsed}ms)`)
  assert.deepEqual(addon.destroyedSessions, [1])

  // Repeated stop() after shutdown stays idempotent with zero double-destroy.
  await bridge.stop()
  assert.deepEqual(addon.destroyedSessions, [1])

  // Late allReferencesReleased after destroySession still invokes releaseSharedTexture idempotently
  // (which Rust's detached retired store frees safely).
  allReleasedCb()
  allReleasedCb()
  assert.deepEqual(addon.releasedHandles, [[1, 100]])
  assert.equal(bridge.activeSharedTextureCount, 0)
})

test('issue #7419: re-entrant stop() during importSharedTexture skips sendSharedTexture and releases imported handle', async () => {
  const addon = createRaceAddon()
  let sendCalls = 0
  let importedReleaseCalls = 0
  let stopPromise
  let bridge
  const sharedTextureApi = {
    importSharedTexture({ allReferencesReleased }) {
      stopPromise = bridge.stop()
      return {
        release() {
          importedReleaseCalls += 1
          allReferencesReleased()
        },
      }
    },
    async sendSharedTexture() {
      sendCalls += 1
    },
  }
  bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    sharedTextureApi,
    sharedTextureDrainTimeoutMs: 50,
  })
  await bridge.load('{"schemaVersion":1}')

  await assert.rejects(
    bridge.frameSharedTexture({ pageId: 'p', width: 64, height: 48 }, 0, 'exact', { id: 'mainFrame' }),
    /Bridge stopped/,
  )
  await stopPromise
  assert.equal(sendCalls, 0, 'sendSharedTexture must not be called when stopped during importSharedTexture')
  assert.equal(importedReleaseCalls, 1)
  assert.deepEqual(addon.releasedHandles, [[1, 100]])
  assert.deepEqual(addon.destroyedSessions, [1])
})

test('issue #7419: stop() while createSession is opening destroys the newly created session once and never renders', async () => {
  const createSessionGate = deferred()
  const addon = createRaceAddon({ createSessionGate })
  let importCalls = 0
  const sharedTextureApi = {
    importSharedTexture() {
      importCalls += 1
      return { release() {} }
    },
    async sendSharedTexture() {},
  }
  const bridge = new NativeAddonRenderBridge(addon, {
    platform: 'darwin',
    sharedTextureApi,
  })

  const framePromise = bridge.frameSharedTexture(
    { pageId: 'p', width: 64, height: 48 },
    0,
    'exact',
    { id: 'mainFrame' },
  )
  while (!addon.events.includes('createSession:start')) {
    await Promise.resolve()
  }

  const stopPromise = bridge.stop()
  createSessionGate.resolve()

  await assert.rejects(framePromise, /Bridge stopped/)
  await stopPromise
  assert.equal(importCalls, 0)
  assert.deepEqual(addon.destroyedSessions, [1])
  assert.ok(!addon.events.some(e => e.startsWith('renderSharedTexture:')))
})

test('issue #7419: registerNativeRender sender destruction during pending shared-texture frame never imports dangling surface', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-issue-7419-'))
  try {
    const renderGate = deferred()
    const addon = createRaceAddon({ renderGate })
    let importCalls = 0
    const sharedTextureApi = {
      importSharedTexture() {
        importCalls += 1
        throw new Error('importSharedTexture must not be called after owner destroyed')
      },
      async sendSharedTexture() {},
    }
    const handlers = new Map()
    const stopAll = registerNativeRender(
      { handle: (k, fn) => handlers.set(k, fn) },
      {
        resourcesRoot: root,
        nativeAddon: addon,
        sharedTexture: sharedTextureApi,
        frameTransport: 'shared-texture',
        env: { CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture' },
        platform: 'darwin',
      },
    )
    const sender = Object.assign(new EventEmitter(), { id: 77 })
    assert.equal((await handlers.get('native-render:load')({ sender }, '{"id":"doc"}')).ok, true)
    assert.equal((await handlers.get('native-render:shared-texture-receiver')({ sender }, true)).ok, true)

    const frameReq = handlers.get('native-render:frame')(
      { sender, senderFrame: { id: 'mainFrame' } },
      { pageId: 'p', width: 64, height: 48 },
      0,
      'exact',
      'shared-texture',
    )
    await addon.renderStarted

    // Window closes while native renderSharedTexture is still running.
    sender.emit('destroyed')
    await Promise.resolve()
    assert.deepEqual(addon.destroyedSessions, [], 'destroySession must wait for in-flight frame settlement')

    renderGate.resolve()
    const reply = await frameReq
    assert.equal(reply.ok, false)
    assert.match(reply.error, /Bridge stopped/)

    await stopAll()
    assert.equal(importCalls, 0)
    assert.deepEqual(addon.releasedHandles, [[1, 100]])
    assert.deepEqual(addon.destroyedSessions, [1])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
