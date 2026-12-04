// Window lifecycle and IPC policy unit tests. The built-host companion is
// check-ghent-prototype.mjs.
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_URL } from '../src/security.mjs'
import { createPrototypeWindow } from '../src/prototype-window.mjs'

test('Preview receives one current document and tears down without closing a newer owner', async () => {
  const received = [], handlers = new Map()
  let child
  const parent = {
    isDestroyed: () => false, show() {},
    webContents: { mainFrame: { url: APP_URL }, send: (_, value) => received.push(value) },
  }
  const host = createPrototypeWindow({
    session: { fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        child = this
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      destroyed = false
      isDestroyed() { return this.destroyed }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      setAlwaysOnTop(value) { this.floating = value }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    getWindow: () => parent, isSketch: () => true,
  })
  const input = { owner: randomUUID(), revision: 2, page: 'p', start: 'a', selection: 'a',
    follow: true, floating: false, locale: 'en', snapshot: '{}' }
  await host.open(input)
  const sender = { sender: child.webContents, senderFrame: child.webContents.mainFrame }
  const read = handlers.get('design-prototype:read'), action = handlers.get('design-prototype:action')
  assert.equal(read(sender, null).snapshot, '{}')
  assert.equal(read(sender, null).frameOrder, 'ltr')
  assert.throws(() => host.update({...input,frameOrder:'down'}),/frame order/)
  host.update({ ...input, frameOrder:'rtl', selection: 'b', snapshot: undefined })
  const next = read(sender, 2)
  assert.equal(next.frameOrder, 'rtl')
  assert.equal(next.selection, 'b')
  assert.equal(next.snapshot, undefined)
  action(sender, { kind: 'floating', enabled: true })
  assert.equal(child.floating, true)
  assert.deepEqual(received.pop(), { owner: input.owner, kind: 'settings', follow: true, floating: true })
  host.update({ ...input, revision: 3, snapshot: '{"new":true}' })
  assert.equal(read(sender, 2).snapshot, '{"new":true}')
  assert.equal(host.update(input).status, 'cancelled')
  action(sender, { kind: 'reveal', id: 'a', revision: 2 })
  action(sender, { kind: 'flag', id: 'a', revision: 2, page: 'p', enabled: true })
  action(sender, { kind: 'flag', id: 'a', revision: 3, page: 'other', enabled: true })
  assert.equal(received.length, 0)
  action(sender, { kind: 'flag', id: 'a', revision: 3, page: 'p', enabled: true })
  assert.deepEqual(received.pop(), { kind: 'flag', id: 'a', revision: 3, page: 'p', enabled: true, owner: input.owner })
  const previous = child
  await host.open({ ...input, owner: randomUUID() })
  assert.equal(previous.isDestroyed(), true)
  assert.throws(() => read(sender, null), /active prototype/)
  host.close(input.owner)
  assert.equal(child.isDestroyed(), false)
  host.close()
  assert.equal(child.isDestroyed(), true)
})
