import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  NativeAddonRenderBridge,
  nativeAddonEnabled,
  resolveNativeAddonPath,
  sharedTextureTransportEnabled,
} from '../src/native-addon.mjs'
import { NATIVE_RENDER_MAX_PENDING, registerNativeRender } from '../src/native-render.mjs'

function createFakeAddon({ delayMs = 0 } = {}) {
  let nextSession = 1
  let nextHandle = 10
  const calls = []
  const releasedHandles = []
  const destroyedSessions = []
  const wait = () => (delayMs > 0 ? new Promise(r => setTimeout(r, delayMs)) : Promise.resolve())
  return {
    calls,
    releasedHandles,
    destroyedSessions,
    addonInfo: () => ({ abi: 'napi-v8', platform: 'macos', arch: 'aarch64', sharedTextureSupported: true }),
    createSession: async (opts) => {
      calls.push(['createSession', opts])
      await wait()
      return { sessionId: nextSession++, backend: 'metal', adapter: { name: 'Fake Metal', backend: 'metal', device_type: 'IntegratedGpu' } }
    },
    loadDocument: async (sessionId, docJson) => {
      calls.push(['loadDocument', sessionId, docJson.length])
      await wait()
      return { ok: true }
    },
    applyDocumentPatch: async (sessionId, patchJson) => {
      calls.push(['applyDocumentPatch', sessionId, patchJson.length])
      await wait()
      return { ok: true, full: false, bounds: [0, 0, 10, 10] }
    },
    applyInteractionTransformsBinary: async (sessionId, idsNewline, matrices) => {
      calls.push(['applyInteractionTransformsBinary', sessionId, idsNewline, matrices instanceof Float64Array, matrices.length])
      await wait()
      return { ok: true, retained: true }
    },
    compileGpuPacket: async (sessionId, optionsJson) => {
      calls.push(['compileGpuPacket', sessionId, JSON.parse(optionsJson)])
      await wait()
      return Buffer.from([1, 2, 3, 4])
    },
    renderFrame: async (sessionId, optionsJson, pan) => {
      calls.push(['renderFrame', sessionId, JSON.parse(optionsJson), pan])
      await wait()
      return {
        width: 2,
        height: 2,
        rgba: Buffer.alloc(16, 0x7f),
        encoding: 'rgba8',
        stats: { frames: 1, backend: 'metal' },
      }
    },
    renderSharedTexture: async (sessionId, optionsJson, pan) => {
      calls.push(['renderSharedTexture', sessionId, JSON.parse(optionsJson), pan])
      await wait()
      const handleId = nextHandle++
      const ioSurface = Buffer.alloc(8)
      ioSurface.writeBigUInt64LE(BigInt(0x1000 + handleId))
      return {
        width: 4,
        height: 4,
        pixelFormat: 'bgra',
        vendorId: 0x8086,
        deviceId: 0x46a6,
        ntHandle: ioSurface,
        ioSurface,
        handleId,
        stats: { frames: 1, backend: 'metal', transport: 'shared-texture', readback_ms: 0 },
      }
    },
    releaseSharedTexture: (sessionId, handleId) => {
      releasedHandles.push([sessionId, handleId])
      return true
    },
    stats: async (sessionId) => {
      calls.push(['stats', sessionId])
      return { frames: 1, gpu_memory: { textures: 16 } }
    },
    destroySession: async (sessionId) => {
      destroyedSessions.push(sessionId)
      return { ok: true }
    },
  }
}

test('native addon and shared-texture switches are strictly host opt-in and default off', () => {
  assert.equal(nativeAddonEnabled({}), false)
  assert.equal(nativeAddonEnabled({ CORE_NATIVE_ADDON: '0' }), false)
  assert.equal(nativeAddonEnabled({ CORE_NATIVE_ADDON: 'true' }), false)
  assert.equal(nativeAddonEnabled({ CORE_NATIVE_ADDON: '1' }), true)
  assert.equal(sharedTextureTransportEnabled({}, 'darwin'), false)
  assert.equal(sharedTextureTransportEnabled({ CORE_FRAME_TRANSPORT: 'shared-texture' }, 'darwin'), false)
  assert.equal(sharedTextureTransportEnabled({ CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture' }, 'linux'), false)
  assert.equal(sharedTextureTransportEnabled({ CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture' }, 'win32'), false)
  assert.equal(sharedTextureTransportEnabled({ CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture', DESIGN_GPU_DIRECT_SURFACE: '1' }, 'linux'), true)
  assert.equal(sharedTextureTransportEnabled({ CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture', DESIGN_GPU_DIRECT_SURFACE: '1' }, 'win32'), true)
  assert.equal(sharedTextureTransportEnabled({ CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture' }, 'darwin'), true)
})

test('resolveNativeAddonPath admits only regular absolute .node files and rejects symlinks', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-addon-path-'))
  try {
    await mkdir(path.join(root, 'bin'))
    assert.equal(resolveNativeAddonPath(root, {}), undefined)
    const bundled = path.join(root, 'bin', 'design-desktop-napi.node')
    await writeFile(bundled, 'fake-addon')
    assert.equal(resolveNativeAddonPath(root, {}), bundled)
    const nonNode = path.join(root, 'bin', 'other.dylib')
    await writeFile(nonNode, 'fake')
    assert.equal(resolveNativeAddonPath(root, { CORE_NATIVE_ADDON_PATH: nonNode }), undefined)
    assert.equal(resolveNativeAddonPath(root, { CORE_NATIVE_ADDON_PATH: 'relative/design-desktop-napi.node' }), undefined)
    if (process.platform !== 'win32') {
      const link = path.join(root, 'bin', 'link.node')
      await symlink(bundled, link)
      assert.equal(resolveNativeAddonPath(root, { CORE_NATIVE_ADDON_PATH: link }), undefined)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NativeAddonRenderBridge enforces coalesce and reject admission identically to NativeRenderProcess', async () => {
  const addon = createFakeAddon({ delayMs: 25 })
  const bridge = new NativeAddonRenderBridge(addon, { admission: 'coalesce', backend: 'metal' })
  await bridge.load('{"schemaVersion":1}')
  const active = bridge.frame({ tag: 1 }, 0, 'preview')
  const stale = bridge.frame({ tag: 2 }, 0, 'preview').then(
    () => { throw new Error('expected SUPERSEDED') },
    error => error,
  )
  const latest = bridge.frame({ tag: 3 }, 0, 'preview')
  const staleError = await stale
  assert.equal(staleError.code, 'SUPERSEDED')
  assert.equal((await active).encoding, 'rgba8')
  assert.equal((await latest).width, 2)
  await bridge.stop()
  assert.deepEqual(addon.destroyedSessions, [1])

  const rejectAddon = createFakeAddon({ delayMs: 40 })
  const rejectBridge = new NativeAddonRenderBridge(rejectAddon, { admission: 'reject', backend: 'metal' })
  await rejectBridge.load('{"schemaVersion":1}')
  const inflight = Array.from({ length: NATIVE_RENDER_MAX_PENDING }, (_, i) =>
    rejectBridge.frame({ tag: i }, 0, 'preview').catch(() => {}),
  )
  await assert.rejects(rejectBridge.frame({ tag: 'overflow' }, 0, 'preview'), err => err.code === 'QUEUE_FULL')
  await rejectBridge.stop()
  await Promise.all(inflight)
})

for (const platform of ['win32', 'darwin']) test(`${platform} sharedTexture transfers handle and releases slot only on allReferencesReleased`, async () => {
  const addon = createFakeAddon()
  let allReleasedCb
  let mainReleased = false
  const sent = []
  const sharedTextureApi = {
    importSharedTexture({ textureInfo, allReferencesReleased }) {
      assert.equal(textureInfo.pixelFormat, 'bgra')
      const key = platform === 'win32' ? 'ntHandle' : 'ioSurface'
      assert.deepEqual(Object.keys(textureInfo.handle), [key])
      assert.equal(textureInfo.handle[key].readBigUInt64LE(), 0x100an)
      allReleasedCb = allReferencesReleased
      return {
        release() {
          mainReleased = true
        },
      }
    },
    async sendSharedTexture({ frame, importedSharedTexture }, meta) {
      sent.push({ frame, importedSharedTexture, meta })
    },
  }
  const bridge = new NativeAddonRenderBridge(addon, { platform, admission: 'coalesce', sharedTextureApi,
    windowsDeviceProvider: () => ({ vendorId: 0x8086, deviceId: 0x46a6 }) })
  await bridge.load('{"schemaVersion":1}')
  const reply = await bridge.frameSharedTexture({ pageId: 'p', width: 4, height: 4 }, 0, 'preview', { id: 'mainFrame' })
  assert.equal(reply.transport, 'shared-texture')
  assert.equal(reply.frameId, 1)
  assert.equal(reply.width, 4)
  assert.equal(reply.height, 4)
  assert.equal(mainReleased, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].meta.frameId, 1)
  // Slot must stay retained until Chromium/renderer finishes using the VideoFrame!
  assert.deepEqual(addon.releasedHandles, [])
  allReleasedCb()
  // Double invocation must stay idempotent.
  allReleasedCb()
  assert.deepEqual(addon.releasedHandles, [[1, 10]])
  await bridge.stop()
})

test('registerNativeRender keeps default-off subprocess fallback and enforces host shared-texture policy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-register-addon-'))
  try {
    // 1. Default off with missing binary -> NATIVE_RENDER_UNAVAILABLE, never loads addon.
    const handlersOff = new Map()
    const stopOff = registerNativeRender({ handle: (k, fn) => handlersOff.set(k, fn) }, {
      resourcesRoot: root,
      env: {},
    })
    const sender = Object.assign(new EventEmitter(), { id: 42 })
    const resOff = await handlersOff.get('native-render:load')({ sender }, '{"id":"x"}')
    assert.equal(resOff.ok, false)
    assert.equal(resOff.code, 'NATIVE_RENDER_UNAVAILABLE')
    await stopOff()

    // 2. Host opts into addon WITHOUT shared-texture -> renderer cannot escalate to shared-texture!
    const addon = createFakeAddon()
    const handlersAddonOnly = new Map()
    const stopAddonOnly = registerNativeRender({ handle: (k, fn) => handlersAddonOnly.set(k, fn) }, {
      resourcesRoot: root,
      nativeAddon: addon,
      env: { CORE_NATIVE_ADDON: '1' },
      platform: 'darwin',
    })
    assert.equal((await handlersAddonOnly.get('native-render:load')({ sender }, '{"id":"x"}')).ok, true)
    const denied = await handlersAddonOnly.get('native-render:frame')(
      { sender, senderFrame: { id: 'f' } },
      { pageId: 'p', width: 2, height: 2 },
      0,
      'exact',
      'shared-texture',
    )
    assert.equal(denied.ok, false)
    assert.equal(denied.code, 'SHARED_TEXTURE_UNSUPPORTED')
    // Normal RGBA8 still succeeds in-process.
    const okRgba = await handlersAddonOnly.get('native-render:frame')(
      { sender, senderFrame: { id: 'f' } },
      { pageId: 'p', width: 2, height: 2 },
    )
    assert.equal(okRgba.ok, true)
    assert.equal(okRgba.encoding, 'rgba8')
    assert.equal(okRgba.rgba.length, 16)

    // Incremental patch & binary Float64Array interaction transforms stay in-process without reloading the document!
    const patched = await handlersAddonOnly.get('native-render:patch')(
      { sender },
      '{"nodes":{"a":{"id":"a","kind":"rectangle","width":10,"height":10}}}',
    )
    assert.equal(patched.ok, true)
    assert.equal(patched.full, false)
    const moved = await handlersAddonOnly.get('native-render:interaction-transforms')(
      { sender },
      { a: [1, 0, 0, 1, 24, 12] },
    )
    assert.equal(moved.ok, true)
    assert.equal(moved.retained, true)
    assert.ok(addon.calls.some(c => c[0] === 'applyInteractionTransformsBinary' && c[2] === 'a' && c[3] === true && c[4] === 6))
    await stopAddonOnly()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Windows rejects a missing or mismatched adapter before import and releases the NT handle once', async () => {
  for (const active of [undefined, { vendorId: 0x8086, deviceId: 1 }, { vendorId: 0x10de, deviceId: 0x46a6 }]) {
    const addon = createFakeAddon()
    const bridge = new NativeAddonRenderBridge(addon, {
      platform: 'win32',
      sharedTextureApi: { importSharedTexture: assert.fail, sendSharedTexture: assert.fail },
      windowsDeviceProvider: () => active,
    })
    try {
      await bridge.load('{"schemaVersion":1}')
      await assert.rejects(bridge.frameSharedTexture({ width: 4, height: 4 }, 0, 'preview', { id: 'frame' }),
        { code: 'SHARED_TEXTURE_UNSUPPORTED' })
    } finally {
      await bridge.stop()
    }
    assert.deepEqual(addon.releasedHandles, [[1, 10]])
  }
})

test('Windows exact frames retain RGBA8 after the receiver registers and reject explicit shared transport', async () => {
  const addon = createFakeAddon()
  const handlers = new Map()
  const event = { sender: Object.assign(new EventEmitter(), { id: 42 }), senderFrame: { id: 'f' } }
  const stop = registerNativeRender({ handle: (key, callback) => handlers.set(key, callback) }, {
    resourcesRoot: tmpdir(),
    platform: 'win32',
    env: { CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture', DESIGN_GPU_DIRECT_SURFACE: '1' },
    nativeAddon: addon,
    sharedTexture: { importSharedTexture: assert.fail, sendSharedTexture: assert.fail },
  })
  try {
    assert.equal((await handlers.get('native-render:load')(event, '{"id":"doc"}')).ok, true)
    assert.equal((await handlers.get('native-render:shared-texture-receiver')(event, true)).sharedTextureEnabled, true)
    const frame = handlers.get('native-render:frame')
    const options = { pageId: 'p', width: 2, height: 2 }
    assert.equal((await frame(event, options)).encoding, 'rgba8')
    assert.equal((await frame(event, options, 0, 'exact', 'shared-texture')).code, 'SHARED_TEXTURE_UNSUPPORTED')
    assert.equal(addon.calls.some(([method]) => method === 'renderSharedTexture'), false)
  } finally {
    await stop()
  }
})
