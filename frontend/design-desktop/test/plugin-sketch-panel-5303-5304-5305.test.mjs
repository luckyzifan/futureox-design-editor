import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  PLUGIN_SKETCH_UI_BYTES,
  PLUGIN_UI_BYTES,
  declaredPluginUiLimitBytes,
  parseDeclaredPluginManifest,
} from '../src/plugin-package.mjs'
import { createPluginUiHost, wrapPluginUiDocument } from '../src/plugin-ui.mjs'

function makeSession() {
  const sessionEvents = new EventEmitter()
  return {
    fromPartition() {
      return Object.assign(sessionEvents, {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        setDevicePermissionHandler() {},
        webRequest: {
          onBeforeRequest() {},
          onHeadersReceived() {},
        },
      })
    },
  }
}

function makeBrowserWindowClass(windows) {
  return class MockBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) {
      this.url = url
      this.webContents.mainFrame.url = url
      return Promise.resolve()
    }
    close() {
      this.destroyed = true
      this.emit('closed')
    }
    destroy() {
      this.destroyed = true
      this.emit('closed')
    }
  }
}

test('#5303 desktop admits a host-owned bounded Sketch panel budget while Figma/networked UI caps stay at 512 KiB', () => {
  assert.equal(PLUGIN_UI_BYTES, 512 * 1024)
  assert.equal(PLUGIN_SKETCH_UI_BYTES, 2 * 1024 * 1024)
  const sketchManifest = parseDeclaredPluginManifest(JSON.stringify({
    name: 'Sketch Panel',
    identifier: 'com.example.sketch-panel',
    commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onRun' }],
  }), { manifestPath: 'Contents/Sketch/manifest.json' })
  assert.equal(sketchManifest.sketch, true)
  assert.equal(declaredPluginUiLimitBytes(sketchManifest), PLUGIN_SKETCH_UI_BYTES)
  const figmaManifest = parseDeclaredPluginManifest(JSON.stringify({
    name: 'Figma Panel', id: 'com.example.figma-panel', api: '1.0.0', main: 'code.js', ui: 'ui.html',
  }))
  assert.equal(declaredPluginUiLimitBytes(figmaManifest), PLUGIN_UI_BYTES)

  const sketchHtml = '<p>' + 'x'.repeat(1100 * 1024) + '</p>'
  const wrapped = wrapPluginUiDocument(sketchHtml, { maxUiBytes: PLUGIN_SKETCH_UI_BYTES })
  assert.ok(wrapped.includes('Content-Security-Policy'))
  assert.throws(() => wrapPluginUiDocument(sketchHtml), error => error.code === 'PLUGIN_UI_TOO_LARGE')
})

test('#5303 Sketch panel UI host enforces the 2 MiB budget only when no network domains are granted', async () => {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    BrowserWindow: makeBrowserWindowClass(windows),
    session: makeSession(),
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  const html = '<p>' + 'x'.repeat(1100 * 1024) + '</p>'
  await host.open({ html, width: 300, height: 200, allowedDomains: [], maxUiBytes: PLUGIN_SKETCH_UI_BYTES })
  assert.equal(windows.length, 1)
  assert.equal(windows[0].options.webPreferences.sandbox, true)
  host.close()
  assert.equal(windows[0].destroyed, true)
  assert.throws(
    () => host.open({ html, width: 300, height: 200, allowedDomains: ['https://api.weather.gov'], maxUiBytes: PLUGIN_SKETCH_UI_BYTES }),
    error => error.code === 'PLUGIN_UI_TOO_LARGE',
  )
})

test('#5303 Sketch panel UI intercepts sketch://plugin URLs without allowing navigation', async () => {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    BrowserWindow: makeBrowserWindowClass(windows),
    session: makeSession(),
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  await host.open({ html: '<p>panel</p>', width: 300, height: 200, allowedDomains: [] })
  const win = windows[0]
  const url = 'sketch://plugin/com.example.sketch-panel/open?payload=%7B%22type%22%3A%22ui-ready%22%7D'
  const event = { url, isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-navigate', event)
  assert.equal(event.prevented, true)
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-sketch-url', { url }])
  assert.equal(win.destroyed, false)
  const duplicateFrameEvent = { url, isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-frame-navigate', duplicateFrameEvent)
  assert.equal(duplicateFrameEvent.prevented, true)
  assert.equal(sent.length, 1)

  // Non-plugin custom schemes stay blocked without forwarding a sketch URL.
  const sentBefore = sent.length
  const other = { url: 'sketch://other/plugin/command', isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-navigate', other)
  assert.equal(other.prevented, true)
  assert.equal(sent.length, sentBefore)

  // Ungranted external navigation stays blocked without forwarding a sketch URL.
  const external = { url: 'https://evil.example/', isMainFrame: true, preventDefault() { this.prevented = true } }
  win.webContents.emit('will-navigate', external)
  assert.equal(external.prevented, true)
  assert.equal(sent.length, sentBefore)
  host.close()
})
