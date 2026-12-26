// Window lifecycle and IPC policy unit tests. The built-host companion is
// check-ghent-prototype.mjs.
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_URL } from '../src/security.mjs'
import { createPrototypeWindow } from '../src/prototype-window.mjs'

test('Preview receives one current document and tears down without closing a newer owner', async () => {
  const received = [], opened = [], handlers = new Map()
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
    shell: { async openExternal(url) { opened.push(url) } },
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
      isMinimized() { return false }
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
  assert.equal(next.playbackRequest, 0)
  await assert.rejects(host.open({ ...input, restart: 'yes' }), /playback request/)
  assert.throws(() => host.update({ ...input, restart: true }))
  const firstWindow = child
  await host.open({ ...input, start: 'b', restart: true })
  assert.equal(child, firstWindow)
  assert.equal(read(sender, 2).start, 'b')
  assert.equal(read(sender, 2).playbackRequest, 1)
  assert.equal(read(sender, 2).snapshot, undefined)
  await host.open({ ...input, start: 'b', restart: true })
  await host.open({ ...input, start: 'b' })
  assert.equal(read(sender, 2).playbackRequest, 2)
  action(sender, { kind: 'floating', enabled: true })
  assert.equal(child.floating, true)
  assert.deepEqual(received.pop(), { owner: input.owner, kind: 'settings', follow: true, floating: true })
  host.update({ ...input, revision: 3, snapshot: '{"new":true}' })
  assert.equal(read(sender, 2).snapshot, '{"new":true}')
  assert.equal(host.update(input).status, 'cancelled')
  assert.equal((await host.open({ ...input, restart: true })).status, 'cancelled')
  assert.equal(read(sender, 3).playbackRequest, 2)
  action(sender, { kind: 'reveal', id: 'a', revision: 2 })
  action(sender, { kind: 'flag', id: 'a', revision: 2, page: 'p', enabled: true })
  assert.equal(received.length, 0)
  action(sender, { kind: 'flag', id: 'a', revision: 3, page: 'other', enabled: true })
  assert.deepEqual(received.pop(), { kind: 'flag', id: 'a', revision: 3, page: 'other', enabled: true, owner: input.owner })
  action(sender, { kind: 'flag', id: 'a', revision: 3, page: '', enabled: true })
  assert.equal(received.length, 0)
  action(sender, { kind: 'flag', id: 'a', revision: 3, page: 'p', enabled: true })
  assert.deepEqual(received.pop(), { kind: 'flag', id: 'a', revision: 3, page: 'p', enabled: true, owner: input.owner })
  await action(sender, { kind: 'open-external-link', url: 'https://example.com/proto' })
  assert.deepEqual(opened, ['https://example.com/proto'])
  await assert.rejects(action(sender, { kind: 'open-external-link', url: 'https://evil.com/\u202emoc.elgoog' }), /Unsupported external URL/)
  await assert.rejects(action(sender, { kind: 'open-external-link', url: 'javascript:alert(1)' }), /Unsupported external URL/)
  assert.deepEqual(opened, ['https://example.com/proto'])
  const previous = child
  await host.open({ ...input, owner: randomUUID() })
  assert.equal(previous.isDestroyed(), true)
  assert.throws(() => read(sender, null), /active prototype/)
  host.close(input.owner)
  assert.equal(child.isDestroyed(), false)
  host.close()
  assert.equal(child.isDestroyed(), true)
})

test('#5886 prototype preview window receives the host render policy launch arguments', async () => {
  const seen = []
  let child
  const parent = {
    isDestroyed: () => false, show() {},
    webContents: { mainFrame: { url: APP_URL }, send() {} },
  }
  const host = createPrototypeWindow({
    session: { fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }) },
    ipcMain: { handle() {} },
    shell: { async openExternal() {} },
    BrowserWindow: class extends EventEmitter {
      constructor(opts) {
        super()
        child = this
        seen.push(opts)
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      destroyed = false
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    getWindow: () => parent, isSketch: () => true,
    renderPolicyArguments: () => ['--desktop-hdr-display', '--desktop-display-color-space=display-p3'],
  })
  const input = { owner: randomUUID(), revision: 1, page: 'p', start: 'a', selection: 'a',
    follow: true, floating: false, locale: 'en', snapshot: '{}' }
  await host.open(input)
  assert.deepEqual(seen[0].webPreferences.additionalArguments, ['--desktop-hdr-display', '--desktop-display-color-space=display-p3'])
  host.update({ ...input, start: 'b' })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].webPreferences.additionalArguments, ['--desktop-hdr-display', '--desktop-display-color-space=display-p3'])
  host.close()
  assert.equal(child.isDestroyed(), true)
})

test('#3208 Linux prototype preview window opens frameless (no OS native titlebar or buttons)', async () => {
  const seenOptions = []
  const parent = {
    isDestroyed: () => false, show() {},
    webContents: { mainFrame: { url: APP_URL }, send() {} },
  }
  const makeHost = (platform) => createPrototypeWindow({
    platform,
    session: { fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }) },
    ipcMain: { handle() {} },
    shell: { async openExternal() {} },
    BrowserWindow: class extends EventEmitter {
      constructor(opts) {
        super()
        seenOptions.push({ platform, opts, window: this })
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      destroyed = false
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL() {}
      show() {}
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    getWindow: () => parent, isSketch: () => true,
  })
  const input = { owner: randomUUID(), revision: 1, page: 'p', start: 'a', selection: 'a',
    follow: true, floating: false, locale: 'zh-CN', snapshot: '{}' }
  const linuxHost = makeHost('linux')
  await linuxHost.open(input)
  const preview = seenOptions[0].window
  assert.equal(seenOptions[0].opts.webPreferences.nodeIntegrationInWorker, false)
  assert.equal(seenOptions[0].opts.webPreferences.nodeIntegrationInSubFrames, false)
  preview.webContents.emit('before-input-event', { preventDefault() {} }, {
    type: 'keyDown', control: true, code: 'KeyW',
  })
  assert.equal(preview.isDestroyed(), true)
  linuxHost.close()
  assert.equal(seenOptions[0].opts.frame, false)
  assert.equal(seenOptions[0].opts.autoHideMenuBar, true)
  assert.equal(seenOptions[0].opts.webPreferences.v8CacheOptions, 'bypassHeatCheck')
})

test('#4687 prototype preview window syncs sketchAppearance and validated backgroundColor across open, update, and system theme', async () => {
  const seenOptions = [], handlers = new Map()
  let child
  const parent = {
    isDestroyed: () => false, show() {},
    webContents: { mainFrame: { url: APP_URL }, send() {} },
  }
  const nativeTheme = { shouldUseDarkColors: false }
  const host = createPrototypeWindow({
    nativeTheme,
    session: { fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    shell: { async openExternal() {} },
    BrowserWindow: class extends EventEmitter {
      constructor(opts) {
        super()
        child = this
        this.options = opts
        this.backgroundColors = [opts.backgroundColor]
        seenOptions.push(opts)
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      destroyed = false
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      setBackgroundColor(color) { this.backgroundColors.push(color) }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    getWindow: () => parent, isSketch: () => true,
  })
  const base = { owner: randomUUID(), revision: 1, page: 'p', start: 'a', selection: 'a',
    follow: true, floating: false, locale: 'zh-CN', snapshot: '{}' }

  await assert.rejects(host.open({ ...base, sketchAppearance: 'neon' }), /Unsupported Sketch appearance/)

  await host.open({ ...base, sketchAppearance: 'dark' })
  const sender = { sender: child.webContents, senderFrame: child.webContents.mainFrame }
  const read = handlers.get('design-prototype:read')
  assert.equal(seenOptions[0].backgroundColor, '#191919')
  assert.equal(read(sender, null).sketchAppearance, 'dark')

  assert.throws(() => host.update({ ...base, sketchAppearance: 'midnight', snapshot: undefined }), /Unsupported Sketch appearance/)

  host.update({ ...base, sketchAppearance: 'light', snapshot: undefined })
  assert.equal(read(sender, 1).sketchAppearance, 'light')
  assert.equal(child.backgroundColors.at(-1), '#eeeeef')

  nativeTheme.shouldUseDarkColors = true
  host.update({ ...base, sketchAppearance: 'system', snapshot: undefined })
  assert.equal(read(sender, 1).sketchAppearance, 'system')
  assert.equal(child.backgroundColors.at(-1), '#191919')

  host.close()
  await host.open({ ...base, owner: randomUUID(), sketchAppearance: 'system' })
  assert.equal(seenOptions[1].backgroundColor, '#191919')
  host.close()

  nativeTheme.shouldUseDarkColors = false
  await host.open({ ...base, owner: randomUUID(), sketchAppearance: 'system' })
  assert.equal(seenOptions[2].backgroundColor, '#eeeeef')
  host.close()

  // #5152: reducedMotion syncs across open/update and rejects non-boolean values
  const rmOwner = randomUUID()
  await assert.rejects(host.open({ ...base, owner: rmOwner, reducedMotion: 'yes' }), /Invalid reduced motion preference/)
  await host.open({ ...base, owner: rmOwner, reducedMotion: true })
  const rmSender = { sender: child.webContents, senderFrame: child.webContents.mainFrame }
  assert.equal(read(rmSender, null).reducedMotion, true)
  assert.throws(() => host.update({ ...base, owner: rmOwner, reducedMotion: 1, snapshot: undefined }), /Invalid reduced motion preference/)
  host.update({ ...base, owner: rmOwner, reducedMotion: false, snapshot: undefined })
  assert.equal(read(rmSender, 1).reducedMotion, false)
  host.close()
})
