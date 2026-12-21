import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createPluginUiHost } from '../src/plugin-ui.mjs'

// #4717: a plugin UI message the host cannot sanitize must be dropped fail-closed
// and reported through a bounded, content-free host diagnostic instead of silence.
test('malformed plugin UI messages are reported and never forwarded', async () => {
  const sent = []
  const reported = []
  const windows = []
  let resolveLoad
  const ipcListeners = new Map()
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        this.destroyed = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) {
        this.url = url
        this.webContents.mainFrame.url = url
        return new Promise(resolve => { resolveLoad = resolve })
      }
      close() { this.destroyed = true; this.emit('closed') }
    },
    session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
    ipcMain: {
      on(channel, handler) { ipcListeners.set(channel, handler) },
      handle() {},
    },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
    reportError: operation => reported.push(operation),
  })

  const opening = host.open({ html: '<p>ui</p>' })
  resolveLoad()
  await opening
  await new Promise(resolve => setImmediate(resolve))
  const handler = ipcListeners.get('design-desktop:plugin-ui-message')
  assert.equal(typeof handler, 'function')

  const trustedEvent = { sender: windows[0].webContents, senderFrame: windows[0].webContents.mainFrame }
  // A plain message still forwards.
  handler(trustedEvent, { pluginMessage: { type: 'add-styles', count: 3 } })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-message', { pluginMessage: { type: 'add-styles', count: 3 } }])
  assert.deepEqual(reported, [])

  // A class instance (non-plain prototype) is dropped and reported, never forwarded.
  handler(trustedEvent, { pluginMessage: { type: 'add-styles', config: new (class Config {})() } })
  assert.equal(sent.some(entry => entry[1]?.pluginMessage?.config !== undefined), false)
  assert.deepEqual(reported, ['plugin-ui-message'])
  // The renderer receives one bounded notice so the panel can show a clear failure.
  assert.deepEqual(sent.filter(entry => entry[0] === 'design-desktop:plugin-ui-notice'), [
    ['design-desktop:plugin-ui-notice', { kind: 'message-rejected' }],
  ])

  // An oversized payload is also dropped and reported without repeating the notice.
  handler(trustedEvent, { pluginMessage: { blob: 'x'.repeat(5 * 1024 * 1024) } })
  assert.deepEqual(reported, ['plugin-ui-message', 'plugin-ui-message'])
  assert.equal(sent.filter(entry => entry[0] === 'design-desktop:plugin-ui-notice').length, 1)

  // A spoofed sender is rejected by the trust check without touching the reporter.
  const spoofed = { sender: windows[0].webContents, senderFrame: { url: 'data:text/html,<p>evil</p>' } }
  handler(spoofed, { pluginMessage: { hijack: true } })
  assert.deepEqual(reported, ['plugin-ui-message', 'plugin-ui-message'])
  assert.equal(sent.some(entry => entry[1]?.pluginMessage?.hijack), false)

  host.close()
})
