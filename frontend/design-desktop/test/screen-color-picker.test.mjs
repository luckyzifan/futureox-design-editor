import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  createScreenColorPicker,
  sampleCapturedColor,
  SCREEN_PICK_CANCEL,
  SCREEN_PICK_COMMIT,
} from '../src/screen-color-picker.mjs'

function fakeImage(width, height, pixel) {
  return {
    getSize: () => ({ width, height }),
    crop: ({ x, y }) => ({
      toBitmap: () => {
        const [r, g, b] = pixel(x, y)
        return Buffer.from([b, g, r, 0xff])
      },
    }),
  }
}

function fixture({ pixel = () => [0x12, 0x34, 0x56] } = {}) {
  const windows = []
  let ready
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        id: windows.length + 1, mainFrame: {},
        setWindowOpenHandler: handler => { this.openHandler = handler },
      })
      this.shown = false
      this.destroyed = false
      windows.push(this)
      queueMicrotask(() => this.emit('ready-to-show'))
    }
    loadURL(url) { this.url = url; return Promise.resolve() }
    show() { this.shown = true; ready?.() }
    focus() { this.focused = true }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 100, height: 50 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 100, y: 0, width: 200, height: 100 }, scaleFactor: 2 },
  ]
  let point = { x: 150, y: 25 }
  const screen = {
    getAllDisplays: () => displays,
    getDisplayNearestPoint: value => displays.find(d => value.x >= d.bounds.x && value.x < d.bounds.x + d.bounds.width) ?? displays[0],
    getCursorScreenPoint: () => point,
  }
  const desktopCapturer = {
    getSources: async ({ thumbnailSize }) => displays.map(display => ({
      display_id: String(display.id),
      thumbnail: fakeImage(thumbnailSize.width, thumbnailSize.height, pixel),
    })),
  }
  const ipcMain = new EventEmitter()
  const pick = createScreenColorPicker({ BrowserWindow: Window, desktopCapturer, screen, ipcMain, timeoutMs: 1000 })
  const waitOverlay = () => new Promise(resolve => {
    if (windows.at(-1)?.shown) resolve(windows.at(-1))
    else { const previous = ready; ready = () => { ready = previous; previous?.(); resolve(windows.at(-1)) } }
  })
  return { pick, windows, ipcMain, waitOverlay, desktopCapturer, setPoint: value => { point = value } }
}

test('screen picker samples the cursor across displays and validates overlay IPC senders', async () => {
  const { pick, ipcMain, waitOverlay, setPoint } = fixture({ pixel: (x, y) => [x & 255, y & 255, 0x7f] })
  const pending = pick()
  const overlay = await waitOverlay()
  assert.equal(overlay.options.width, 300)
  assert.equal(overlay.options.height, 100)
  assert.equal(overlay.shown, true)
  assert.match(overlay.url, /^data:text\/html/)
  assert.match(overlay.options.webPreferences.preload, /screen-color-preload\.cjs$/)
  assert.equal(overlay.options.webPreferences.sandbox, true)
  // Wrong sender is ignored.
  ipcMain.emit(SCREEN_PICK_COMMIT, { sender: { id: 999 } })
  await Promise.resolve()
  assert.equal(overlay.destroyed, false)
  // Point on display 2 (scale 2): normalized (0.25, 0.25) -> thumbnail (100, 50).
  setPoint({ x: 150, y: 25 })
  ipcMain.emit(SCREEN_PICK_COMMIT, { sender: overlay.webContents, senderFrame: overlay.webContents.mainFrame })
  const result = await pending
  assert.equal(result.status, 'ok')
  assert.equal(result.sRGBHex, '#64327f')
  assert.equal(overlay.destroyed, true)
})

test('screen picker cancels on overlay cancel/close and rejects concurrent picks', async () => {
  const { pick, ipcMain, waitOverlay } = fixture()
  const first = pick()
  const overlay = await waitOverlay()
  const busy = await pick()
  assert.equal(busy.status, 'error')
  assert.equal(busy.code, 'SCREEN_PICK_BUSY')
  ipcMain.emit(SCREEN_PICK_CANCEL, { sender: overlay.webContents, senderFrame: overlay.webContents.mainFrame })
  assert.deepEqual(await first, { status: 'cancelled' })
  assert.equal(overlay.destroyed, true)
  const second = pick()
  const next = await waitOverlay()
  next.emit('closed')
  assert.deepEqual(await second, { status: 'cancelled' })
})

test('screen picker reports structured error when capture is unavailable', async () => {
  const base = fixture()
  const first = base.pick()
  const firstOverlay = await base.waitOverlay()
  const WindowClass = base.windows[0].constructor
  base.ipcMain.emit(SCREEN_PICK_CANCEL, { sender: firstOverlay.webContents, senderFrame: firstOverlay.webContents.mainFrame })
  await first
  const resultPromise = createScreenColorPicker({
    BrowserWindow: WindowClass,
    desktopCapturer: { getSources: async () => [] },
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, scaleFactor: 1 }],
      getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, scaleFactor: 1 }),
      getCursorScreenPoint: () => ({ x: 1, y: 1 }),
    },
    ipcMain: base.ipcMain,
    timeoutMs: 1000,
  })()
  await new Promise(resolve => setImmediate(resolve))
  const created = base.windows.at(-1)
  base.ipcMain.emit(SCREEN_PICK_COMMIT, { sender: created.webContents, senderFrame: created.webContents.mainFrame })
  const res = await resultPromise
  assert.equal(res.status, 'error')
  assert.equal(res.code, 'SCREEN_PICK_FAILED')
})

test('sampleCapturedColor converts BGRA bitmap rows to hex', () => {
  const image = {
    getSize: () => ({ width: 2, height: 1 }),
    crop: ({ x }) => ({ toBitmap: () => x === 0 ? Buffer.from([0x30, 0x20, 0x10, 0xff]) : Buffer.from([0xff, 0x00, 0x00, 0xff]) }),
  }
  assert.equal(sampleCapturedColor(image, 0, 0), '#102030')
  assert.equal(sampleCapturedColor(image, 1, 0), '#0000ff')
})

test('only a main frame can start a single capture and a renderer crash releases the picker', async () => {
  const { pick, ipcMain, waitOverlay, desktopCapturer } = fixture()
  let calls = 0
  const sources = Promise.withResolvers()
  desktopCapturer.getSources = () => { calls++; return sources.promise }
  const first = pick()
  const overlay = await waitOverlay()
  const sender = overlay.webContents
  for (const event of [{}, { sender }, { sender, senderFrame: {} }]) {
    ipcMain.emit(SCREEN_PICK_COMMIT, event)
    ipcMain.emit(SCREEN_PICK_CANCEL, event)
  }
  assert.equal(calls, 0)
  const event = { sender, senderFrame: sender.mainFrame }
  ipcMain.emit(SCREEN_PICK_COMMIT, event)
  ipcMain.emit(SCREEN_PICK_COMMIT, event)
  assert.equal(calls, 1)
  assert.equal(overlay.options.webPreferences.devTools, false)
  assert.deepEqual(overlay.openHandler(), { action: 'deny' })
  let blocked = false
  sender.emit('will-navigate', { preventDefault() { blocked = true } })
  assert.equal(blocked, true)
  sender.emit('render-process-gone')
  assert.equal((await first).status, 'error')
  assert.equal(ipcMain.listenerCount(SCREEN_PICK_COMMIT), 0)
  const second = pick()
  sources.resolve([])
  ;(await waitOverlay()).emit('closed')
  assert.deepEqual(await second, { status: 'cancelled' })
  assert.throws(() => sampleCapturedColor(fakeImage(1, 1, () => [0,0,0]), NaN, 0))
})
