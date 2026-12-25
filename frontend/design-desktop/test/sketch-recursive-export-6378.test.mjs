import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { crc32 } from 'node:zlib'
import { createPluginUiHost } from '../src/plugin-ui.mjs'
import { ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT } from '../src/sketch-catalog-adaptations.mjs'

function patternBytes(length, seed) {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + seed) & 0xff
  return bytes
}

function extractAdaptedExport() {
  const messages = []
  const notices = []
  let uiHtml = ''
  let uiOptions = null
  let uiOnMessage = null
  const largeBytes = patternBytes(2 * 1024 * 1024 + 137, 7)
  const smallBytes = patternBytes(513, 19)
  const layer = (id, name, type, children = []) => ({
    id,
    name,
    type,
    layers: children,
    exportFormats: [{ fileFormat: 'png', size: '1x', prefix: '', suffix: '' }],
  })
  const imageLayer = layer('image-1', 'image.png', 'Bitmap')
  const ellipseLayer = layer('ellipse-1', '椭圆 63', 'ShapePath')
  const groupLayer = layer('group-1', '主视觉', 'Group', [ellipseLayer, imageLayer])
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console,
    Uint8Array,
    Uint32Array,
    DataView,
    TextEncoder,
    Buffer,
    require(name) {
      if (name === 'sketch') {
        return {
          getSelectedDocument: () => ({
            selectedLayers: { layers: [groupLayer] },
            selectedPage: { name: '117', layers: [groupLayer] },
          }),
          export: async target => {
            if (target.id === 'group-1') return largeBytes
            if (target.id === 'ellipse-1') return smallBytes
            throw new Error('bitmap fixture expected to be skipped')
          },
        }
      }
      if (name === 'sketch/ui') return { message: message => notices.push(message) }
      if (name === 'sketch/async') return { createFiber: () => ({ cleanup() {} }) }
      if (name === 'buffer') return { Buffer }
      throw new Error(`Unexpected require: ${name}`)
    },
    figma: {
      on() {},
      ui: {
        postMessage(message) { messages.push(message) },
        set onmessage(handler) { uiOnMessage = handler },
        get onmessage() { return uiOnMessage },
      },
      showUI(html, options) {
        uiHtml = html
        uiOptions = options
      },
    },
  }
  vm.runInNewContext(ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT, sandbox)
  assert.equal(typeof sandbox.module.exports.onRun, 'function')
  sandbox.module.exports.onRun()
  assert.equal(typeof uiHtml, 'string')
  assert.equal(uiOptions.title, 'RecursiveExport')
  assert.equal(typeof uiOnMessage, 'function')
  return { sandbox, messages, notices, uiHtml, uiOnMessage, largeBytes, smallBytes }
}

function createClassList() {
  const names = new Set()
  return {
    add(...values) { for (const value of values) names.add(value) },
    remove(...values) { for (const value of values) names.delete(value) },
    toggle(value, force) {
      if (force === true) { names.add(value); return true }
      if (force === false) { names.delete(value); return false }
      if (names.has(value)) { names.delete(value); return false }
      names.add(value)
      return true
    },
    contains(value) { return names.has(value) },
  }
}

function createElement(id, { attrs = {}, textContent = '', children = [] } = {}) {
  const listeners = new Map()
  return {
    id,
    attrs: { ...attrs },
    children,
    classList: createClassList(),
    textContent,
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    href: '',
    download: '',
    clicked: false,
    onClick: null,
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null },
    setAttribute(name, value) { this.attrs[name] = String(value) },
    addEventListener(type, callback) {
      const list = listeners.get(type) ?? []
      list.push(callback)
      listeners.set(type, list)
    },
    appendChild(child) { this.children.push(child) },
    querySelector(selector) {
      if (selector === '.app-select-value') return this.valueNode ?? null
      if (selector === '.app-select-option.active') return this.children.find(child => child.classList.contains('active')) ?? null
      return null
    },
    click() {
      this.clicked = true
      this.onClick?.()
    },
  }
}

function buildAdaptedUiSandbox(uiHtml, capture) {
  const elements = new Map()
  const add = (id, options) => {
    const element = createElement(id, options)
    elements.set(id, element)
    return element
  }
  const addSelect = (id, menuId, value, options) => {
    const menu = add(menuId, {
      children: options.map(option => createElement(`${menuId}-${option}`, {
        attrs: { 'data-value': option },
        textContent: option,
      })),
    })
    const trigger = add(id, { attrs: { 'data-menu': menuId, 'data-value': value } })
    trigger.valueNode = createElement(`${id}-value`, { textContent: value })
    return { trigger, menu }
  }
  addSelect('scope-select', 'scope-menu', 'selection', ['selection', 'page'])
  addSelect('format-select', 'format-menu', 'png', ['png', 'svg', 'jpg', 'pdf'])
  addSelect('scale-select', 'scale-menu', '1x', ['1x', '2x', '3x'])
  for (const id of ['summary', 'status', 'preview-list', 'export-btn', 'fallback-toggle', 'refresh-btn', 'close-btn']) {
    add(id)
  }
  const link = add('redownload-link')
  link.onClick = () => {
    capture.link = {
      href: link.href,
      download: link.download,
      hidden: link.classList.contains('hidden'),
      clicked: link.clicked,
    }
  }
  const document = {
    getElementById: id => elements.get(id) ?? null,
    querySelectorAll: selector => {
      if (selector === 'input[name=structure]') return []
      if (selector === '.app-select-menu') {
        return ['scope-menu', 'format-menu', 'scale-menu'].map(id => elements.get(id))
      }
      if (selector === '.app-select-trigger') {
        return ['scope-select', 'format-select', 'scale-select'].map(id => elements.get(id))
      }
      return []
    },
    addEventListener() {},
  }
  const windowObject = {}
  const sandbox = {
    console,
    Uint8Array,
    Uint32Array,
    DataView,
    TextEncoder,
    atob: value => Buffer.from(value, 'base64').toString('binary'),
    Blob,
    URL: {
      createObjectURL(blob) {
        capture.blob = blob
        return 'blob:null/6378-recursive-export'
      },
      revokeObjectURL() {},
    },
    document,
    window: windowObject,
    parent: { postMessage() {} },
  }
  const script = /<script>([\s\S]*?)<\/script>/.exec(uiHtml)?.[1]
  assert.ok(script)
  vm.runInNewContext(script, sandbox)
  assert.equal(typeof windowObject.onmessage, 'function')
  capture.elements = elements
  return sandbox
}

function readStoredZip(bytes) {
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50)
  const expectedCount = bytes.readUInt16LE(bytes.length - 22 + 10)
  const entries = new Map()
  let offset = 0
  while (offset + 4 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, 'RecursiveExport ZIP entries are stored')
    const expectedCrc = bytes.readUInt32LE(offset + 14)
    const compressedSize = bytes.readUInt32LE(offset + 18)
    const uncompressedSize = bytes.readUInt32LE(offset + 22)
    const nameLength = bytes.readUInt16LE(offset + 26)
    const extraLength = bytes.readUInt16LE(offset + 28)
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString('utf8')
    const dataStart = offset + 30 + nameLength + extraLength
    const data = bytes.subarray(dataStart, dataStart + compressedSize)
    assert.equal(uncompressedSize, compressedSize)
    assert.equal(crc32(data) >>> 0, expectedCrc)
    entries.set(name, Buffer.from(data))
    offset = dataStart + compressedSize
  }
  assert.equal(entries.size, expectedCount)
  return entries
}

function countNotices(sent, kind) {
  return sent.filter(([channel, value]) => channel === 'design-desktop:plugin-ui-notice' && value?.kind === kind).length
}

async function waitForNoticeAfter(sent, kind, baseline, timeoutMs = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const notices = sent.filter(([channel, value]) => channel === 'design-desktop:plugin-ui-notice' && value?.kind === kind)
    if (notices.length > baseline) return notices.at(-1)[1]
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${kind} after ${baseline}: ${JSON.stringify(sent)}`)
}

async function createHostFixture(t, dialog) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'futureox-recursive-export-6378-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const recoveryRoot = path.join(dir, 'recovery')
  const sent = []
  const windows = []
  const sessionEvents = new EventEmitter()
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler() {},
        send: (...args) => sent.push(args),
      })
      this.destroyed = false
      this.visible = true
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    isFocused() { return false }
    loadURL(url) { this.url = url; return Promise.resolve() }
    show() { this.visible = true }
    hide() { this.visible = false }
    close() {
      if (!this.destroyed) {
        this.destroyed = true
        this.emit('closed')
      }
    }
    destroy() {
      if (!this.destroyed) {
        this.destroyed = true
        this.emit('closed')
      }
    }
  }
  const mainWindow = Object.assign(new EventEmitter(), {
    id: 'main-window',
    isDestroyed: () => false,
    isVisible: () => true,
  })
  const host = createPluginUiHost({
    BrowserWindow: FakeWindow,
    session: {
      fromPartition() {
        return Object.assign(sessionEvents, {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          webRequest: { onBeforeRequest() {} },
        })
      },
    },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
    dialog,
    getParent: () => mainWindow,
    getLocale: () => 'zh-CN',
    recoveryDir: () => recoveryRoot,
    platform: 'linux',
    reportError: () => {},
  })
  await host.open({
    html: '<p>RecursiveExport</p>',
    width: 460,
    height: 520,
    title: 'RecursiveExport',
    pluginId: 'com.example.sketch.6a1d451c-3dd8-470e-8768-c1e784d9e0e1',
    themeColors: true,
  })
  const window = windows.at(-1)
  t.after(() => { try { host.close() } catch {} })
  return { dir, recoveryRoot, sent, windows, window, mainWindow, sessionEvents, host }
}

function createDownloadItem({
  url = 'blob:null/6378-recursive-export',
  filename = '117-recursive-export.zip',
  totalBytes = 1024,
  receivedBytes = totalBytes,
}) {
  const item = new EventEmitter()
  const state = {
    item,
    stagedPath: null,
    prevented: false,
    cancelled: false,
  }
  item.getURL = () => url
  item.getFilename = () => filename
  item.getTotalBytes = () => totalBytes
  item.getReceivedBytes = () => receivedBytes
  item.setSavePath = stagedPath => { state.stagedPath = stagedPath }
  item.cancel = () => { state.cancelled = true }
  return state
}

test('#6378 Linux RecursiveExport streams large PNG parts into a UI-built ZIP and saves it through the validated plugin download path', async t => {
  const exported = extractAdaptedExport()
  await exported.uiOnMessage({ type: 'ready' })
  const plan = exported.messages.filter(message => message.type === 'plan').at(-1)
  assert.deepEqual(Array.from(plan.items, item => item.path), [
    '主视觉.png',
    '主视觉-椭圆 63.png',
    '主视觉-image.png.png',
  ])

  exported.messages.length = 0
  await exported.uiOnMessage({
    type: 'export',
    options: { scope: 'selection', structure: 'flat', includeFallback: false, fallbackFormat: 'png', fallbackScale: '1x' },
  })
  const complete = exported.messages.filter(message => message.type === 'export-complete').at(-1)
  assert.deepEqual(
    { count: complete.count, skipped: complete.skipped, archiveName: complete.archiveName },
    { count: 2, skipped: 1, archiveName: '117-recursive-export.zip' },
  )
  const rootParts = exported.messages.filter(message => message.type === 'export-item-part' && message.path === '主视觉.png')
  assert.ok(rootParts.length > 1, 'large PNG must be split into bounded host parts')
  assert.ok(rootParts.every(message => message.base64.length <= 1048576))
  assert.equal(exported.messages.filter(message => message.type === 'export-item').length, 2)

  const capture = { blob: null, link: null }
  const uiSandbox = buildAdaptedUiSandbox(exported.uiHtml, capture)
  for (const message of exported.messages) {
    if (!['export-start', 'export-item-part', 'export-item', 'export-complete'].includes(message.type)) continue
    uiSandbox.window.onmessage({ data: { pluginMessage: message } })
  }
  assert.equal(capture.link.clicked, true)
  assert.equal(capture.link.hidden, false)
  assert.equal(capture.link.href, 'blob:null/6378-recursive-export')
  assert.equal(capture.link.download, '117-recursive-export.zip')
  assert.equal(capture.elements.get('status').textContent, 'Exported 2 files (1 skipped)')
  assert.match(capture.blob.type, /application\/zip/)
  const zipBytes = Buffer.from(await capture.blob.arrayBuffer())
  const zipEntries = readStoredZip(zipBytes)
  assert.deepEqual([...zipEntries.keys()].sort(), ['主视觉-椭圆 63.png', '主视觉.png'].sort())
  assert.equal(zipEntries.get('主视觉.png').equals(Buffer.from(exported.largeBytes)), true)
  assert.equal(zipEntries.get('主视觉-椭圆 63.png').equals(Buffer.from(exported.smallBytes)), true)

  const saveCalls = []
  const targetDir = await mkdtemp(path.join(os.tmpdir(), 'futureox-6378-target-'))
  t.after(() => rm(targetDir, { recursive: true, force: true }))
  const nextTarget = path.join(targetDir, '117-recursive-export.zip')
  const { recoveryRoot, sent, window, sessionEvents } = await createHostFixture(t, {
    async showSaveDialog(...args) {
      saveCalls.push(args)
      return { canceled: false, filePath: nextTarget }
    },
  })
  const started = createDownloadItem({
    filename: '117-recursive-export.zip',
    totalBytes: zipBytes.length,
    receivedBytes: zipBytes.length,
  })
  const downloadEvent = { preventDefault() { started.prevented = true } }
  sessionEvents.emit('will-download', downloadEvent, started.item, window.webContents)
  assert.equal(started.prevented, false)
  assert.equal(started.cancelled, false)
  assert.ok(started.stagedPath?.startsWith(path.join(recoveryRoot, 'pending-plugin-downloads')))
  await writeFile(started.stagedPath, zipBytes)
  const savedBaseline = countNotices(sent, 'download-saved')
  started.item.emit('done', {}, 'completed')
  const savedNotice = await waitForNoticeAfter(sent, 'download-saved', savedBaseline)
  assert.equal(saveCalls.length, 1)
  assert.equal(saveCalls[0][0], window, 'Linux Save dialog attaches to the initiating plugin window, not the obscured main window')
  assert.equal(saveCalls[0][1].title, '保存插件导出文件')
  assert.equal(saveCalls[0][1].defaultPath, '117-recursive-export.zip')
  assert.deepEqual(saveCalls[0][1].filters, [{ name: 'ZIP (.zip)', extensions: ['zip'] }])
  assert.equal(savedNotice.filename, '117-recursive-export.zip')
  const saved = await readFile(nextTarget)
  assert.equal(saved.equals(zipBytes), true)
  assert.deepEqual([...readStoredZip(saved).keys()].sort(), [...zipEntries.keys()].sort())
  await assert.rejects(lstat(started.stagedPath), error => error?.code === 'ENOENT')
})

test('#6378 plugin download path checks still reject unsafe URLs, filenames, sizes, staged symlinks, and unsafe targets', async t => {
  const saveCalls = []
  const targetDir = await mkdtemp(path.join(os.tmpdir(), 'futureox-6378-unsafe-'))
  t.after(() => rm(targetDir, { recursive: true, force: true }))
  const sentinel = path.join(targetDir, 'sentinel.txt')
  await writeFile(sentinel, 'sentinel')
  const symlinkTarget = path.join(targetDir, 'link.zip')
  await symlink(sentinel, symlinkTarget)
  const directoryTarget = path.join(targetDir, 'directory.zip')
  await mkdir(directoryTarget)
  let chosenTarget = path.join(targetDir, 'safe.zip')
  const { recoveryRoot, sent, window, sessionEvents } = await createHostFixture(t, {
    async showSaveDialog(...args) {
      saveCalls.push(args)
      return { canceled: false, filePath: chosenTarget }
    },
  })

  const rejectInitial = async overrides => {
    const download = createDownloadItem({ totalBytes: 12, receivedBytes: 12, ...overrides })
    const event = { preventDefault() { download.prevented = true } }
    const baseline = countNotices(sent, 'download-rejected')
    sessionEvents.emit('will-download', event, download.item, window.webContents)
    assert.equal(download.prevented, true)
    assert.equal(download.cancelled, true)
    assert.equal(download.stagedPath, null)
    await waitForNoticeAfter(sent, 'download-rejected', baseline)
  }

  await rejectInitial({ url: 'https://evil.example/117-recursive-export.zip' })
  await rejectInitial({ filename: 'evil.command' })
  await rejectInitial({ filename: '../evil.command' })
  await rejectInitial({ totalBytes: 64 * 1024 * 1024 + 1 })
  assert.equal(saveCalls.length, 0)

  const completeStaged = async (bytes = Buffer.from('PK\x03\x04zip')) => {
    const download = createDownloadItem({ totalBytes: bytes.length, receivedBytes: bytes.length })
    sessionEvents.emit('will-download', { preventDefault() { download.prevented = true } }, download.item, window.webContents)
    assert.equal(download.prevented, false)
    assert.ok(download.stagedPath)
    await writeFile(download.stagedPath, bytes)
    const baseline = countNotices(sent, 'download-rejected')
    download.item.emit('done', {}, 'completed')
    return { download, rejectedBaseline: baseline }
  }

  // Unsafe existing targets: symlink and directory must never be overwritten.
  chosenTarget = symlinkTarget
  const symlinkRun = await completeStaged()
  await waitForNoticeAfter(sent, 'download-rejected', symlinkRun.rejectedBaseline)
  assert.equal(await readFile(sentinel, 'utf8'), 'sentinel')
  await assert.rejects(lstat(symlinkRun.download.stagedPath), error => error?.code === 'ENOENT')

  chosenTarget = directoryTarget
  const directoryRun = await completeStaged()
  await waitForNoticeAfter(sent, 'download-rejected', directoryRun.rejectedBaseline)
  assert.equal((await lstat(directoryTarget)).isDirectory(), true)
  await assert.rejects(lstat(directoryRun.download.stagedPath), error => error?.code === 'ENOENT')

  // A symlink planted at the host staging path must be rejected before any dialog.
  const beforeStagedSymlinkDialogs = saveCalls.length
  const stagedSymlink = createDownloadItem({ totalBytes: 12, receivedBytes: 12 })
  sessionEvents.emit('will-download', { preventDefault() { stagedSymlink.prevented = true } }, stagedSymlink.item, window.webContents)
  assert.ok(stagedSymlink.stagedPath)
  await symlink(sentinel, stagedSymlink.stagedPath)
  const stagedBaseline = countNotices(sent, 'download-rejected')
  stagedSymlink.item.emit('done', {}, 'completed')
  await waitForNoticeAfter(sent, 'download-rejected', stagedBaseline)
  assert.equal(saveCalls.length, beforeStagedSymlinkDialogs)
  assert.equal(await readFile(sentinel, 'utf8'), 'sentinel')
  await assert.rejects(lstat(stagedSymlink.stagedPath), error => error?.code === 'ENOENT')

  // The real validated destination still works after the unsafe cases,
  // including replacing a regular file the user explicitly chose.
  chosenTarget = path.join(targetDir, 'safe.zip')
  const savedBaseline = countNotices(sent, 'download-saved')
  const goodDownload = await completeStaged(Buffer.from('PK\x03\x04safe'))
  const saved = await waitForNoticeAfter(sent, 'download-saved', savedBaseline)
  assert.equal(saved.filename, 'safe.zip')
  assert.equal(await readFile(chosenTarget, 'utf8'), 'PK\x03\x04safe')
  await assert.rejects(lstat(goodDownload.download.stagedPath), error => error?.code === 'ENOENT')
  assert.ok(saveCalls.length > beforeStagedSymlinkDialogs)

  const existingTarget = path.join(targetDir, 'existing.zip')
  await writeFile(existingTarget, 'old-zip-bytes')
  chosenTarget = existingTarget
  const overwriteBaseline = countNotices(sent, 'download-saved')
  const overwriteDownload = await completeStaged(Buffer.from('PK\x03\x04replaced'))
  const overwritten = await waitForNoticeAfter(sent, 'download-saved', overwriteBaseline)
  assert.equal(overwritten.filename, 'existing.zip')
  assert.equal(await readFile(existingTarget, 'utf8'), 'PK\x03\x04replaced')
  await assert.rejects(lstat(overwriteDownload.download.stagedPath), error => error?.code === 'ENOENT')
})
