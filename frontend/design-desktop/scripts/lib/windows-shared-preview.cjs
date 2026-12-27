'use strict'
// Test only. The fixture never contains workspace data.
const { app, BrowserWindow, ipcMain, sharedTexture } = require('electron')
const { once } = require('node:events')
const path = require('node:path')
const assert = require('node:assert/strict')
const preference = process.env.CORE_GPU_PREFERENCE
const discrete = preference === 'discrete'
app.commandLine.appendSwitch(discrete ? 'force_high_performance_gpu' : 'force_low_power_gpu')
const fail = () => app.exit(1)
app.on('render-process-gone', fail)
app.on('child-process-gone', fail)
ipcMain.on('preview-failed', fail)
app.whenReady().then(async () => {
  const { NativeAddonRenderBridge } = await import('../../src/native-addon.mjs')
  const addon = require('../../dist/bin/design-desktop-napi.node')
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, 'windows-shared-preview-preload.cjs'), sandbox: true, contextIsolation: true,
  } })
  await win.loadURL('data:text/html,<title>Preview test</title>')
  const doc = JSON.stringify({
    schemaVersion: 1, id: 'sample', name: 'sample',
    pages: [{ id: 'p', name: 'page', children: ['a', 'b'], background: '#ffffff' }],
    nodes: {
      a: { id: 'a', kind: 'rectangle', width: 64, height: 48, fills: [{ kind: 'solid', color: '#3777e8' }] },
      b: { id: 'b', kind: 'rectangle', width: 32, height: 32, transform: [1, 0, 0, 1, 16, 8],
        fills: [{ kind: 'solid', color: '#ff3300', opacity: 0.5 }] },
    },
  })
  const options = { pageId: 'p', rasterProfile: 'figma', width: 64, height: 48, view: { x: 0, y: 0, zoom: 1 } }
  const encoded = JSON.stringify(options)
  const bridge = new NativeAddonRenderBridge(addon, { backend: 'dx12', sharedTextureApi: sharedTexture })
  await bridge.load(doc)
  const id = bridge.sessionId
  const reference = await addon.renderCpuRgba(doc, encoded)
  assert.equal(reference.rgba.length, 64 * 48 * 4)
  const first = await addon.renderSharedTexture(id, encoded, 0)
  assert.equal(first.vendorId, discrete ? 0x10de : 0x8086)
  const second = await addon.renderSharedTexture(id, encoded, 0)
  await assert.rejects(addon.renderSharedTexture(id, encoded, 0), { code: 'SHARED_TEXTURE_POOL_BUSY' })
  assert.equal(addon.releaseSharedTexture(id, first.handleId), true)
  assert.equal(addon.releaseSharedTexture(id, first.handleId), false)
  assert.equal(addon.releaseSharedTexture(id, second.handleId), true)
  await assert.rejects(addon.renderSharedTexture(id, JSON.stringify({ ...options, rasterProfile: 'analytic' }), 0),
    { code: 'SHARED_TEXTURE_UNSUPPORTED' })
  for (let i = 0; i < 4; i++) {
    const received = once(ipcMain, 'preview-pixels')
    const result = await bridge.frameSharedTexture(options, 0, 'preview', win.webContents.mainFrame)
    const [, bytes] = await received
    assert.equal(result.stats.readback_ms, 0)
    assert.equal(bytes.length, reference.rgba.length)
    assert.ok(reference.rgba.equals(bytes))
  }
  await bridge.drainActiveSharedTextures()
  assert.equal(bridge.activeSharedTextureCount, 0)
  const tail = await addon.renderSharedTexture(id, encoded, 0)
  await bridge.stop()
  assert.equal(addon.releaseSharedTexture(id, tail.handleId), true)
  assert.equal(addon.releaseSharedTexture(id, tail.handleId), false)
  win.destroy()
  console.log('verified ' + preference)
  app.exit(0)
}).catch(fail)
