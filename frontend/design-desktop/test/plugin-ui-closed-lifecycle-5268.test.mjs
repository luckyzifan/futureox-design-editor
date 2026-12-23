import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createPluginUiHost } from '../src/plugin-ui.mjs'

function makeHost() {
  const windows = []
  const sent = []
  const host = createPluginUiHost({
    platform: 'linux',
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.menuBarHidden = false
        this.destroyed = false
        this.focused = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      isFocused() { return this.focused }
      focus() { this.focused = true; this.emit('focus') }
      blur() { this.focused = false; this.emit('blur') }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setMenuBarVisibility(visible) { this.menuBarHidden = visible === false }
      show() {}
      hide() {}
      close() { this.emit('close'); this.destroyed = true; this.emit('closed') }
      destroy() { this.emit('close'); this.destroyed = true; this.emit('closed') }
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
    network: () => ({ fetch: async () => ({}), close() { throw new Error('scope close failed') } }),
  })
  return { host, windows, sent }
}

test('#5268/#5271 a user-closed plugin UI window always reports closed even when scope cleanup throws', async () => {
  const { host, windows, sent } = makeHost()
  await host.open({ html: '<p>Labeled frame UI</p>', title: 'Labeled frame UI' })
  const child = windows[0]
  child.focus()
  // The injected Linux titlebar close button calls window.close() in the
  // sandboxed page, which closes the BrowserWindow from outside the host.
  child.close()
  assert.deepEqual(sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-closed'), [
    ['design-desktop:plugin-ui-closed', { closed: true }],
  ])
  // The closed child is fully detached so a late post cannot touch it.
  host.post({ type: 'late' })
  assert.equal(sent.some(([channel]) => channel === 'design-desktop:plugin-ui-deliver'), false)
  // Host-initiated closure stays silent: PluginPanel already stopped the run.
  await host.open({ html: '<p>Next</p>', title: 'Next' })
  host.close()
  assert.equal(sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-closed').length, 1)
})

test('#5316 user-closed Linux window restores owner focus after a blur and reports closed even if owner cleanup throws', async () => {
  const { host, windows, sent } = makeHost()
  let focusCalls = 0
  let gone = false
  const parent = {
    isDestroyed: () => gone,
    focus: () => { focusCalls += 1 },
  }
  await host.open({ html: '<p>Bar Chart Sample</p>', title: 'Bar Chart Sample', parent })
  const child = windows[0]
  child.focus()
  child.blur()
  child.close()
  assert.equal(focusCalls, 1)
  assert.deepEqual(sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-closed'), [
    ['design-desktop:plugin-ui-closed', { closed: true }],
  ])

  await host.open({ html: '<p>Throwing owner</p>', title: 'Throwing owner', parent })
  const second = windows[1]
  second.focus()
  gone = true
  second.close()
  assert.equal(sent.filter(([channel]) => channel === 'design-desktop:plugin-ui-closed').length, 2)
})
