import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createInProcessKernelHost, loadNativeNapiAddon } from '../src/native-napi-bridge.mjs'

test('#6900 actual N-API default font registration is bounded and isolated per CPU session', (t) => {
  const addonPath = process.env.FUTUREOX_NATIVE_NAPI_ADDON
  if (!addonPath || !existsSync(addonPath)) {
    t.skip('Set FUTUREOX_NATIVE_NAPI_ADDON to the compiled addon for actual CPU validation')
    return
  }
  const env = { FUTUREOX_NATIVE_NAPI: '1', FUTUREOX_NATIVE_NAPI_ADDON: addonPath }
  const host = createInProcessKernelHost({ env })
  const direct = loadNativeNapiAddon({ env }).addon
  assert.equal(host.loaded, true)
  const font = readFileSync(new URL('../../design-client/public/fonts/NotoSansSC.ttf', import.meta.url))
  const doc = { schemaVersion: 38, id: 'napi-default-font', name: 'Text',
    pages: [{ id: 'p1', name: 'Page', background: '#ffffff', children: ['text'] }],
    nodes: { text: { id: 'text', kind: 'text', name: 'Label', text: 'Hello', fontSize: 20,
      width: 120, height: 32, transform: [1, 0, 0, 1, 5, 5], fills: [{ kind: 'solid', color: '#000000' }] } } }
  const o = { pageId: 'p1', width: 160, height: 64, view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic' }
  const one = host.createSession(), two = host.createSession()
  try {
    host.loadDocument(one, doc); host.loadDocument(two, doc)
    assert.throws(() => host.renderRgba(two, o), /Font must be loaded: default/)
    assert.throws(() => direct.loadDefaultFont(one, new SharedArrayBuffer(16)), { code: 'INVALID_ARGUMENT' })
    assert.throws(() => direct.loadDefaultFont(one, new ArrayBuffer(0)), { code: 'INVALID_ARGUMENT' })
    assert.throws(() => host.loadDefaultFont(one, 'not bytes'), TypeError)
    assert.throws(() => host.loadDefaultFont(one, new Uint8Array(new SharedArrayBuffer(16))), TypeError)
    const padded = new Uint8Array(font.length + 17); padded.set(font, 7)
    assert.equal(host.loadDefaultFont(one, padded.subarray(7, 7 + font.length)), true)
    const first = host.renderRgba(one, o)
    assert.ok(Buffer.isBuffer(first) && first.byteLength === 160 * 64 * 4)
    assert.ok(first.some((v, i) => i % 4 === 3 && v > 0))
    assert.throws(() => host.renderRgba(two, o), /Font must be loaded: default/)
    assert.equal(host.loadDefaultFont(two, font), true)
    assert.deepEqual(host.renderRgba(two, o), first)
    assert.throws(() => host.loadDefaultFont(one, new Uint8Array([1, 2, 3])), { code: 'KERNEL_REJECTED' })
    assert.deepEqual(host.renderRgba(one, o), first)
    assert.equal(host.destroySession(one), true)
    assert.throws(() => host.loadDefaultFont(one, font), { code: 'UNKNOWN_SESSION' })
  } finally { host.close() }
})
