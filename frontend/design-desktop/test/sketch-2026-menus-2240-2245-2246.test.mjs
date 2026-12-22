import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { forwardNativeEditorShortcut, nativeShortcutRoute } from '../src/keyboard-shortcuts.mjs'

async function startDesktopHost(platform = 'darwin') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-sketch-2026-menus-')))
  const key = `__formaSketch2026Menus_${randomUUID()}`
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    sent: [],
    windows: [],
    quitCalls: 0,
    displays: [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    messages: [{ response: 1 }],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    setName() {},
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    addRecentDocument() {},
    quit() { state.quitCalls++ },
    relaunch() {},
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = new EventEmitter()
      Object.assign(this.webContents, {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setZoomFactor() {},
        setIgnoreMenuShortcuts(value) { state.ignoreMenuShortcuts = value },
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    setDocumentEdited() {}
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return [this.options.minWidth, this.options.minHeight] }
    setMinimumSize() {}
    setBounds(value) { this.bounds = value }
    isMaximized() { return false }
    maximize() {}
    isFullScreen() { return false }
    setFullScreen() {}
    isMinimized() { return false }
    restore() {}
    focus() {}
    async loadURL(url) {
      this.webContents.mainFrame.url = url
      this.emit('ready-to-show')
      ready()
    }
    show() {}
    close() { this.emit('close', { preventDefault() {} }) }
  }
  const isolated = new EventEmitter()
  Object.assign(isolated, {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  })
  const screen = new EventEmitter()
  Object.assign(screen, { getAllDisplays: () => state.displays, getPrimaryDisplay: () => state.displays[0] })
  state.electron = {
    app,
    screen,
    BrowserWindow: Window,
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox() { return state.messages.shift() || { response: 1 } },
    },
    ipcMain: {
      handle: (name, fn) => state.handlers.set(name, fn),
      on: (name, fn) => state.listeners.set(name, fn),
    },
    Menu: { buildFromTemplate: value => value, setApplicationMenu(value) { state.menu = value } },
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false }),
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) },
    ClipboardItem: class {},
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' },
    clipboard: { read: async () => [], write: async () => {} },
    shell: { showItemInFolder() {} },
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method) {
      if (method === 'health') {
        return {
          protocolVersion: 1,
          maxDocumentBytes: DOCUMENT_BYTE_LIMIT,
          documentTransferVersion: 1,
          documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES },
        }
      }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'recovery.list') return { entries: [], issues: [] }
      return {}
    }
  }
  state.spawn = () => {
    const child = new EventEmitter()
    child.unref = () => {}
    setImmediate(() => child.emit('spawn'))
    return child
  }
  globalThis[key] = state
  const src = new URL('../src/main.mjs', import.meta.url)
  let source = await readFile(src, 'utf8')
  source = source.replace(
    /import \{ app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess \} from 'electron'/,
    `const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess } = globalThis[${JSON.stringify(key)}].electron`,
  )
  source = source.replace("import { spawn } from 'node:child_process'", `const { spawn } = globalThis[${JSON.stringify(key)}]`)
  source = source.replace("import { Sidecar } from './sidecar.mjs'", `const { Sidecar } = globalThis[${JSON.stringify(key)}]`)
  source = source.replaceAll('process.platform', `globalThis[${JSON.stringify(key)}].platform`)
  source = source.replace(
    'const here = path.dirname(fileURLToPath(import.meta.url))',
    `const here = ${JSON.stringify(path.dirname(fileURLToPath(src)))}`,
  )
  source = source.replace(/from (['"])(\.\/[^'"]+)\1/g, (_m, _q, rel) =>
    `from ${JSON.stringify(new URL(`../src/${rel.slice(2)}`, import.meta.url).href)}`)
  source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(fileURLToPath(src)))
  source = `const setTimeout = () => 0; const clearTimeout = () => {};\n${source}`
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  await loaded
  state.invoke = (name, value) => state.handlers.get(`design-desktop:${name}`)(
    { sender: state.window.webContents, senderFrame: state.window.webContents.mainFrame },
    value,
  )
  await state.invoke('renderer-ready')
  state.dispose = async () => {
    if (!state.window.destroyed) { state.window.destroyed = true; state.window.emit('closed') }
    app.emit('before-quit', { preventDefault() {} })
    const deadline = Date.now() + 2000
    while (!state.quitCalls && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve))
    delete globalThis[key]
    await rm(root, { recursive: true, force: true })
  }
  return state
}

function loadPreloadCommandFilter() {
  const events = new EventEmitter()
  let exposed
  const require = createRequire(import.meta.url)
  const preloadPath = fileURLToPath(new URL('../src/preload.cjs', import.meta.url))
  const electronStub = {
    contextBridge: { exposeInMainWorld(_name, api) { exposed = api } },
    ipcRenderer: {
      invoke: async () => ({ status: 'ok' }),
      on: (channel, listener) => events.on(channel, listener),
      removeListener: (channel, listener) => events.removeListener(channel, listener),
      postMessage() {},
    },
    webUtils: { getPathForFile: () => '' },
  }
  const Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    delete require.cache[preloadPath]
    require(preloadPath)
  } finally {
    Module._load = originalLoad
  }
  const received = []
  exposed.onCommand(value => received.push(value))
  return command => {
    received.length = 0
    events.emit('design-desktop:command', {}, command)
    return received[0]
  }
}

test('Issues #2240, #2245, #2246: Sketch 2026.4.1 File/View/Insert/Layer menus, accelerator non-hijack, preload allowlist, and zh-CN localization', async () => {
  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    await state.invoke('set-interface-locale', 'en')
    const top = label => state.menu.find(item => item.label === label)

    // Figma File menu does not include Sketch-only Agents commands.
    assert.equal(top('File').submenu.find(item => item.label === 'Show or Hide Agents'), undefined)
    assert.equal(top('File').submenu.find(item => item.label === 'Start or Resume Session'), undefined)

    // Switch to Sketch 2026.4.1 layout.
    assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })

    // #2240: File > Show or Hide Agents [⌃J] & Start or Resume Session [⌘J]
    const fileSub = top('File').submenu
    const toggleAgents = fileSub.find(item => item.label === 'Show or Hide Agents')
    const startSession = fileSub.find(item => item.label === 'Start or Resume Session')
    assert.ok(toggleAgents && startSession)
    assert.equal(toggleAgents.accelerator, 'Control+J')
    assert.equal(toggleAgents.registerAccelerator, false)
    assert.equal(startSession.accelerator, 'Command+J')
    assert.equal(startSession.registerAccelerator, false)
    state.sent = []
    toggleAgents.click()
    startSession.click()
    assert.deepEqual(state.sent.map(([, cmd]) => cmd), ['sketch-toggle-agents', 'sketch-start-agent-session'])
    assert.equal(allowPreload('sketch-toggle-agents'), 'sketch-toggle-agents')
    assert.equal(allowPreload('sketch-start-agent-session'), 'sketch-start-agent-session')

    // #2245: Fit Canvas (⌘1) and Zoom to Selection (⌘2) MUST set registerAccelerator: false
    // so AppKit does not hijack ⌘1/⌘2 away from Assets View tabs.
    const viewSub = top('View').submenu
    const fitCanvas = viewSub.find(item => item.label === 'Fit Canvas')
    const zoomSel = viewSub.find(item => item.label === 'Zoom to Selection')
    assert.equal(fitCanvas.accelerator, 'CmdOrCtrl+1')
    assert.equal(fitCanvas.registerAccelerator, false)
    assert.equal(zoomSel.accelerator, 'CmdOrCtrl+2')
    assert.equal(zoomSel.registerAccelerator, false)

    // #2245 / #2815: View menu exposes all 6 Assets categories + Show as Grid / List + Show Prototyping [⌥⌘P]
    // without duplicating Fit Canvas (⌘1) / Zoom to Selection (⌘2) accelerators in the same View menu.
    const expectedAssets = [
      ['Components', 'sketch-assets-symbols'],
      ['Text Styles', 'sketch-assets-text'],
      ['Layer Styles', 'sketch-assets-layer'],
      ['Colors', 'sketch-assets-color'],
      ['Frame Templates', 'sketch-assets-frames'],
      ['Graphic Templates', 'sketch-assets-graphics'],
    ]
    for (const [index, [label, cmd]] of expectedAssets.entries()) {
      const item = viewSub.find(entry => entry.label === label)
      assert.ok(item, `View > ${label}`)
      assert.equal(item.accelerator, index === 4 ? 'Command+5' : index === 5 ? 'Command+6' : undefined)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }
    for (const [label, cmd] of [['Show as Grid', 'sketch-assets-view-grid'], ['Show as List', 'sketch-assets-view-list']]) {
      const item = viewSub.find(entry => entry.label === label)
      assert.ok(item, `View > ${label}`)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }

    const showProto = () => top('View').submenu.find(entry => entry.label === 'Show Prototyping')
    assert.ok(showProto())
    assert.equal(showProto().type, 'checkbox')
    assert.equal(showProto().checked, false)
    assert.equal(showProto().accelerator, 'Alt+Command+P')
    assert.equal(showProto().registerAccelerator, false)
    state.sent = []
    showProto().click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'sketch-show-prototyping']])
    assert.equal(allowPreload('sketch-show-prototyping'), 'sketch-show-prototyping')

    // set-sketch-view-options updates prototyping checkbox & stays backward compatible when omitted
    const baseViewOptions = { commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false }
    assert.deepEqual(await state.invoke('set-sketch-view-options', { ...baseViewOptions, prototyping: true }), { status: 'ok' })
    assert.equal(showProto().checked, true)
    assert.deepEqual(await state.invoke('set-sketch-view-options', baseViewOptions), { status: 'ok' })
    assert.equal(showProto().checked, true)
    assert.deepEqual(await state.invoke('set-sketch-view-options', { ...baseViewOptions, prototyping: false }), { status: 'ok' })
    assert.equal(showProto().checked, false)
    assert.equal((await state.invoke('set-sketch-view-options', { ...baseViewOptions, prototyping: 'yes' })).status, 'error')

    // #2245: Insert > Frame Template… / Graphic Template…
    const insertSub = top('Insert').submenu
    for (const [label, cmd] of [
      ['Frame Template…', 'sketch-insert-frame-template'],
      ['Graphic Template…', 'sketch-insert-graphic-template'],
    ]) {
      const item = insertSub.find(entry => entry.label === label)
      assert.ok(item, `Insert > ${label}`)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }

    // #2245: Layer > Component items
    const compSub = top('Layer').submenu.find(entry => entry.label === 'Component').submenu
    for (const [label, cmd] of [
      ['Show in Assets View', 'sketch-show-in-assets'],
      ['Reset Overrides', 'reset-instance'],
      ['Unlink from Library', 'sketch-unlink-from-library'],
      ['View External Components…', 'sketch-view-external-components'],
    ]) {
      const item = compSub.find(entry => entry.label === label)
      assert.ok(item, `Layer > Component > ${label}`)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }

    // #2246: Layer > Style > effects + Fill Rule
    const styleSub = top('Layer').submenu.find(entry => entry.label === 'Style')?.submenu
    assert.ok(styleSub, 'Layer > Style')
    for (const [label, cmd] of [
      ['Add Glass', 'sketch-add-glass'],
      ['Add Fade', 'sketch-add-fade'],
      ['Add Layer Blur', 'sketch-add-layer-blur'],
      ['Add Background Blur', 'sketch-add-background-blur'],
      ['Add Motion & Zoom Blur', 'sketch-add-motion-zoom-blur'],
    ]) {
      const item = styleSub.find(entry => entry.label === label)
      assert.ok(item, `Layer > Style > ${label}`)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }
    const fillRuleSub = styleSub.find(entry => entry.label === 'Fill Rule')?.submenu
    assert.ok(fillRuleSub, 'Layer > Style > Fill Rule')
    for (const [label, cmd] of [['Even-Odd', 'fill-rule-evenodd'], ['Non-Zero', 'fill-rule-nonzero']]) {
      const item = fillRuleSub.find(entry => entry.label === label)
      assert.ok(item, `Layer > Style > Fill Rule > ${label}`)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', cmd]])
      assert.equal(allowPreload(cmd), cmd)
    }

    // Chinese localization covers every new Sketch 2026.4.1 menu label
    await state.invoke('set-interface-locale', 'zh-CN')
    assert.ok(top('文件').submenu.some(item => item.label === '显示或隐藏代理'))
    assert.ok(top('文件').submenu.some(item => item.label === '开始或恢复会话'))
    assert.ok(top('插入').submenu.some(item => item.label === '画框模板…'))
    assert.ok(top('插入').submenu.some(item => item.label === '图形模板…'))
    assert.ok(top('视图').submenu.some(item => item.label === '画框模板'))
    assert.ok(top('视图').submenu.some(item => item.label === '图形模板'))
    assert.ok(top('视图').submenu.some(item => item.label === '显示为网格'))
    assert.ok(top('视图').submenu.some(item => item.label === '显示为列表'))
    assert.ok(top('视图').submenu.some(item => item.label === '显示原型'))
    const zhComp = top('图层').submenu.find(item => item.label === '组件').submenu
    assert.ok(zhComp.some(item => item.label === '在资源视图中显示'))
    assert.ok(zhComp.some(item => item.label === '重设覆盖'))
    assert.ok(zhComp.some(item => item.label === '与组件库取消关联'))
    assert.ok(zhComp.some(item => item.label === '查看外部组件…'))
    const zhStyle = top('图层').submenu.find(item => item.label === '样式').submenu
    assert.ok(zhStyle.some(item => item.label === '添加渐隐'))
    assert.ok(zhStyle.some(item => item.label === '添加运动与变焦模糊'))
    assert.ok(zhStyle.some(item => item.label === '添加玻璃效果'))
    const zhFillRule = zhStyle.find(item => item.label === '填充规则').submenu
    assert.deepEqual(zhFillRule.map(item => item.label), ['奇偶', '非零'])
  } finally {
    await state.dispose()
  }
})

test('#5155.2 set-sketch-view-options accepts canonical command bar digits/punctuation/Space and rejects Mod+.', async () => {
  const state = await startDesktopHost('darwin')
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    const base = { commandBar: 'Mod+/', selection: true, highlight: true, guides: true, comments: true, resolved: false }
    assert.deepEqual(await state.invoke('set-sketch-view-options', base), { status: 'ok' })
    const file = () => state.menu.find(item => item.label === 'File').submenu
    assert.equal(file().find(item => item.label === 'Command Bar').accelerator, 'CmdOrCtrl+/')
    for (const commandBar of ['Mod+1', 'Mod+Space', 'Mod+Ctrl+W', 'Mod+Alt+Shift+/']) {
      assert.deepEqual(await state.invoke('set-sketch-view-options', { ...base, commandBar }), { status: 'ok' })
    }
    for (const commandBar of ['Mod+.', 'Mod+;', 'Mod+ArrowUp', 'Mod+', 'Ctrl+K', 'Mod+KK']) {
      assert.equal((await state.invoke('set-sketch-view-options', { ...base, commandBar })).status, 'error', commandBar)
    }
  } finally {
    await state.dispose()
  }
})

test('macOS Electron nativeShortcutRoute leaves Sketch ⌘1, ⌘2, ⌃J, ⌘J, and ⌥⌘P unconsumed for renderer routing', () => {
  const mk = (key, code, extra = {}) => ({
    type: 'keyDown',
    key,
    code,
    control: false,
    meta: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    isComposing: false,
    ...extra,
  })
  for (const input of [
    mk('1', 'Digit1', { meta: true }),
    mk('2', 'Digit2', { meta: true }),
    mk('j', 'KeyJ', { control: true }),
    mk('j', 'KeyJ', { meta: true }),
    mk('π', 'KeyP', { meta: true, alt: true }),
  ]) {
    const route = nativeShortcutRoute(input, 'darwin', 'sketch')
    assert.equal(route.consume, false, `unconsumed ${input.code}`)
    assert.equal(route.command, undefined, `no native command ${input.code}`)
    let prevented = false
    const sent = []
    const consumed = forwardNativeEditorShortcut(
      { preventDefault() { prevented = true } },
      input,
      { platform: 'darwin', interfaceMode: 'sketch', sendCommand: cmd => sent.push(cmd), setIgnoreMenuShortcuts() {} },
    )
    assert.equal(consumed, false)
    assert.equal(prevented, false)
    assert.deepEqual(sent, [])
  }
})
