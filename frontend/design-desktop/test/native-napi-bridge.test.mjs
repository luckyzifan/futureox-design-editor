import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  createInProcessKernelHost,
  isNativeNapiEnabled,
  loadNativeNapiAddon,
  resolveNativeNapiAddonPath,
} from '../src/native-napi-bridge.mjs'

test('in-process N-API bridge stays disabled by default (negative control)', () => {
  assert.equal(isNativeNapiEnabled({}), false)
  assert.equal(isNativeNapiEnabled({ FUTUREOX_NATIVE_NAPI: '0' }), false)
  assert.equal(isNativeNapiEnabled({ FUTUREOX_NATIVE_NAPI: 'true' }), false)
  assert.equal(isNativeNapiEnabled({ FUTUREOX_NATIVE_NAPI: '1' }), true)

  const state = loadNativeNapiAddon({ env: {} })
  assert.equal(state.enabled, false)
  assert.equal(state.loaded, false)
  assert.equal(state.mode, 'stdio-fallback')
  assert.equal(state.reason, 'disabled-by-default')
})

test('addon path resolution fails closed on relative paths and invalid extensions', () => {
  const rel = resolveNativeNapiAddonPath({
    env: { FUTUREOX_NATIVE_NAPI: '1', FUTUREOX_NATIVE_NAPI_ADDON: './relative/addon.node' },
  })
  assert.equal(rel.ok, false)
  assert.equal(rel.reason, 'untrusted-relative-addon-path')

  const badExt = resolveNativeNapiAddonPath({
    env: { FUTUREOX_NATIVE_NAPI: '1', FUTUREOX_NATIVE_NAPI_ADDON: '/tmp/not-an-addon.txt' },
  })
  assert.equal(badExt.ok, false)
  assert.equal(badExt.reason, 'invalid-addon-extension')

  const missing = createInProcessKernelHost({
    env: { FUTUREOX_NATIVE_NAPI: '1', FUTUREOX_NATIVE_NAPI_ADDON: '/nonexistent/futureox.node' },
  })
  assert.equal(missing.loaded, false)
  assert.equal(missing.mode, 'stdio-fallback')
  assert.equal(missing.reason, 'addon-not-found')
})

test('live compiled Node-API addon executes in-process document load, pose drag, GPU packet compile and RGBA render', (t) => {
  const addonPath = process.env.FUTUREOX_NATIVE_NAPI_ADDON
  if (!addonPath || !existsSync(addonPath)) {
    t.skip('Set FUTUREOX_NATIVE_NAPI_ADDON to the compiled cdylib path to run live dlopen verification')
    return
  }

  const host = createInProcessKernelHost({
    env: {
      FUTUREOX_NATIVE_NAPI: '1',
      FUTUREOX_NATIVE_NAPI_ADDON: addonPath,
    },
  })
  assert.equal(host.loaded, true)
  assert.equal(host.mode, 'in-process-napi')
  assert.equal(host.info.abiVersion, 8)
  assert.equal(host.info.zeroStdioIpc, true)

  const session = host.createSession()
  try {
    const summary = host.loadDocument(session, {
      schemaVersion: 38,
      id: 'napi-live-node-test',
      name: 'N-API Live Test',
      pages: [{ id: 'p1', name: 'Page 1', background: '#ffffff', children: ['box'] }],
      nodes: {
        box: {
          id: 'box',
          kind: 'rectangle',
          name: 'Box',
          width: 24,
          height: 24,
          transform: [1, 0, 0, 1, 4, 4],
          fills: [{ kind: 'solid', color: '#1188ff' }],
        },
      },
    })
    assert.equal(summary.nodeCount, 1)
    assert.equal(summary.firstPageId, 'p1')

    const opts = { pageId: 'p1', width: 40, height: 40, view: { x: 0, y: 0, zoom: 1 } }
    const packet = host.compileGpuPacket(session, opts)
    assert.ok(Buffer.isBuffer(packet) && packet.byteLength > 0)

    const rgba = host.renderRgba(session, opts)
    assert.ok(Buffer.isBuffer(rgba) && rgba.byteLength === 40 * 40 * 4)
    const beforePx = (12 * 40 + 12) * 4
    assert.deepEqual([...rgba.subarray(beforePx, beforePx + 4)], [0x11, 0x88, 0xff, 0xff])

    assert.equal(host.applyInteractionTransforms(session, { box: [1, 0, 0, 1, 16, 4] }), true)
    const rgbaMoved = host.renderRgba(session, opts)
    const oldPx = (12 * 40 + 8) * 4
    const newPx = (12 * 40 + 24) * 4
    assert.deepEqual([...rgbaMoved.subarray(oldPx, oldPx + 4)], [0xff, 0xff, 0xff, 0xff])
    assert.deepEqual([...rgbaMoved.subarray(newPx, newPx + 4)], [0x11, 0x88, 0xff, 0xff])
  } finally {
    host.close()
  }
})
