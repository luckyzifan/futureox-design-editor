import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { PLUGIN_UI_CSP, createPluginUiHost } from '../src/plugin-ui.mjs'

function makeHost(platform) {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    platform,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return false }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  return { host, windows, sent }
}

test('#3986 Linux plugin UI window is frameless with app-owned chrome and keeps the sandbox contract', async () => {
  const { host, windows, sent } = makeHost('linux')
  await host.open({ html: '<main>Labeled rectangles</main>', width: 300, height: 220, title: 'Labeled rectangles' })
  const window = windows[0]
  assert.equal(window.options.frame, false)
  assert.equal(window.options.autoHideMenuBar, true)
  assert.equal(window.menuBarHidden, true)
  assert.equal(window.options.title, 'Labeled rectangles')
  // Existing plugin UI sandbox / preload / CSP contract stays intact.
  assert.equal(window.options.webPreferences.sandbox, true)
  assert.equal(window.options.webPreferences.contextIsolation, true)
  assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.equal(window.options.webPreferences.preload, '/plugin-ui-preload.cjs')
  assert.equal(window.options.webPreferences.v8CacheOptions, 'bypassHeatCheck')
  const document = Buffer.from(window.url.split(',')[1], 'base64').toString('utf8')
  assert.ok(document.includes(`content="${PLUGIN_UI_CSP}"`))
  assert.match(document, /<main>Labeled rectangles<\/main>/)
  // Frameless must not change message delivery or close behavior.
  await host.open({ html: '<p>next</p>', title: 'Next' })
  const next = windows[1]
  assert.equal(next.options.frame, false)
  host.post({ ok: true })
  next.webContents.emit('did-finish-load')
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-deliver', { pluginMessage: { ok: true } }])
  host.close()
  assert.equal(next.options.frame, false)
})

test('#3986 macOS and Windows plugin UI windows keep their existing platform framing', async () => {
  for (const platform of ['darwin', 'win32']) {
    const { host, windows } = makeHost(platform)
    await host.open({ html: '<p>platform</p>' })
    const window = windows[0]
    assert.notEqual(window.options.frame, false, `${platform} must keep its existing frame`)
    assert.equal(window.menuBarHidden, false)
    assert.equal(window.options.autoHideMenuBar, true)
    assert.equal(window.options.webPreferences.sandbox, true)
    host.close()
  }
})

test('#4977 Linux frameless plugin UI injects draggable header, offsets away from centered host close button, and forwards bare Escape as dismiss-host', async () => {
  const windows = []
  const sent = []
  const parent = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 50, width: 1280, height: 800 }),
  }
  const host = createPluginUiHost({
    platform: 'linux',
    parent,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.closed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return this.closed }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.closed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  await host.open({ html: '<main>Document Change Sample</main>', width: 600, height: 600, title: 'Document Change Sample', parent })
  const win = windows[0]
  assert.equal(win.options.frame, false)
  assert.equal(win.options.height, 628)
  assert.equal(win.options.x, 124)
  assert.ok(win.options.y >= 74)
  const docHtml = Buffer.from(win.url.split(',')[1], 'base64').toString('utf8')
  assert.match(docHtml, /-webkit-app-region:drag/)
  assert.match(docHtml, /data-plugin-drag-bar/)
  // Bare Escape notifies host to dismiss modal panel without closing the plugin window.
  let prevented = false
  win.webContents.emit('before-input-event', { preventDefault() { prevented = true } }, {
    type: 'keyDown', key: 'Escape', control: false, meta: false, alt: false, shift: false, isComposing: false,
  })
  assert.equal(prevented, false)
  assert.equal(win.closed, false)
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-notice', { kind: 'dismiss-host' }])
  host.close()
})
