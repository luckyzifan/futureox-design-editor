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
import { editorMenuCommands, indexEditorMenuItems } from '../src/application-menu.mjs'

async function startDesktopHost(platform = 'darwin') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-figma-menu-1527-')))
  const key = `__formaFigmaMenu1527_${randomUUID()}`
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
    commandLine: {
      switches: [],
      appendSwitch(name, value) { this.switches.push([name, value]) },
      getSwitchValue() { return '' },
    },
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
    isFocused() { return this.focused !== false }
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

test('native editor items track scoped state through window focus, layout changes, and navigation', async () => {
  const state = await startDesktopHost('darwin')
  const item = command => indexEditorMenuItems(state.menu).find(entry => entry.command === command)?.item
  const enabled = Object.fromEntries(editorMenuCommands.map(command => [command, command === 'copy']))
  try {
    assert.equal(item('copy').enabled, false)
    assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'figma', enabled }), { status: 'ok' })
    assert.equal(item('copy').enabled, true)
    assert.equal(item('group').enabled, false)
    const menu = state.menu
    const invalid = await state.invoke('set-editor-menu-state', { mode: 'figma', enabled: { ...enabled, group: 1 } })
    assert.equal(invalid.status, 'error')
    assert.equal(item('group').enabled, false)
    state.window.focused = false
    state.window.emit('blur')
    assert.equal(item('copy').enabled, false)
    state.window.focused = true
    state.window.emit('focus')
    assert.equal(item('copy').enabled, true)
    assert.equal(state.menu, menu)
    await state.invoke('set-interface-mode', 'sketch')
    assert.equal(item('copy').enabled, false)
    assert.equal(item('sketch-detach-all-contents').enabled, false)
    await state.invoke('set-editor-menu-state', { mode: 'sketch',
      enabled: { ...enabled, 'detach-instance': true, 'sketch-detach-all-contents': true } })
    assert.equal(item('detach-instance').enabled, true)
    assert.equal(item('sketch-detach-all-contents').enabled, true)
    state.window.webContents.emit('did-start-navigation', {}, state.window.webContents.mainFrame.url, false, true)
    assert.equal(item('copy').enabled, false)
    assert.equal(item('detach-instance').enabled, false)
  } finally {
    await state.dispose()
  }
})

test('native Sketch Path menu updates its command, accelerator and label for the focused selection', async () => {
  const state = await startDesktopHost('darwin')
  const enabled = Object.fromEntries(editorMenuCommands.map(command => [command, false]))
  const layer = () => state.menu.find(item => item.label === 'Layer').submenu
  const pathItem = label => layer().find(item => item.label === 'Path').submenu.find(item => item.label === label)
  const outline = () => layer().find(item => item.label === 'Convert to Outlines')
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    assert.equal(pathItem('Close Path').enabled, false)
    assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled, sketchPathAction: 'close' }), { status: 'ok' })
    assert.equal(pathItem('Close Path').enabled, true)
    // Sketch 2026.4: Close Path has no chord and Convert to Outlines owns Alt+Cmd+O.
    assert.equal(pathItem('Close Path').accelerator, undefined)
    assert.equal(pathItem('Close Path').registerAccelerator, false)
    assert.equal(outline().accelerator, 'Alt+Command+O')
    pathItem('Close Path').click()
    assert.equal(state.sent.at(-1)[1], 'close-path')

    assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled, sketchPathAction: 'open' }), { status: 'ok' })
    assert.equal(pathItem('Close Path'), undefined)
    assert.equal(pathItem('Open Path').enabled, true)
    assert.equal(pathItem('Open Path').accelerator, undefined)
    assert.equal(outline().accelerator, 'Alt+Command+O')
    assert.equal(outline().registerAccelerator, false)
    pathItem('Open Path').click()
    assert.equal(state.sent.at(-1)[1], 'open-path')
    assert.equal((await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled, sketchPathAction: 'invalid' })).status, 'error')

    state.window.focused = false
    state.window.emit('blur')
    assert.equal(pathItem('Close Path').enabled, false)
    state.window.focused = true
    state.window.emit('focus')
    assert.equal(pathItem('Open Path').enabled, true)
    state.window.webContents.emit('did-start-navigation', {}, state.window.webContents.mainFrame.url, false, true)
    assert.equal(pathItem('Close Path').enabled, false)
  } finally {
    await state.dispose()
  }
})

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

test('Figma Desktop native menu bar exposes Object, Text, Arrange, Vector, and View menus, routes every leaf through preload, and localizes to zh-CN', async () => {
  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    await state.invoke('set-interface-locale', 'en')
    const top = label => state.menu.find(item => item.label === label)
    assert.deepEqual(
      state.menu.map(item => item.label).filter(Boolean),
      ['File', 'Edit', 'View', 'Object', 'Text', 'Arrange', 'Vector', 'Plugins', 'Automation', 'Window', 'Help'],
    )

    const objectLabels = top('Object').submenu.filter(item => item.label).map(item => item.label)
    for (const expected of [
      'Frame Selection', 'Group', 'Ungroup', 'Create Component', 'Detach Instance',
      'Use as Mask', 'Show/Hide Selection', 'Lock/Unlock Selection',
      'Flip Horizontal', 'Flip Vertical', 'Outline Stroke', 'Boolean Groups',
    ]) {
      assert.ok(objectLabels.includes(expected), `Object > ${expected}`)
    }
    const booleanLabels = top('Object').submenu.find(item => item.label === 'Boolean Groups').submenu.map(item => item.label)
    assert.deepEqual(booleanLabels, ['Union Selection', 'Subtract Selection', 'Intersect Selection', 'Exclude Selection'])

    const textLabels = top('Text').submenu.filter(item => item.label).map(item => item.label)
    assert.deepEqual(textLabels, [
      'Bold', 'Italic', 'Underline', 'Strikethrough',
      'Create Link', 'Bulleted List', 'Numbered List',
      'Text Align Left', 'Text Align Center', 'Text Align Right',
      'Text Align Justified', 'Text Align Top', 'Text Align Middle', 'Text Align Bottom',
      'Case', 'Adjust', 'Text Direction',
    ])

    const arrangeLabels = top('Arrange').submenu.filter(item => item.label).map(item => item.label)
    for (const expected of [
      'Bring to Front', 'Bring Forward', 'Send Backward', 'Send to Back',
      'Align Left', 'Align Horizontal Centers', 'Align Right',
      'Align Top', 'Align Vertical Centers', 'Align Bottom',
      'Distribute Horizontal Spacing', 'Distribute Vertical Spacing', 'Tidy Up',
    ]) {
      assert.ok(arrangeLabels.includes(expected), `Arrange > ${expected}`)
    }

    const vectorLabels = top('Vector').submenu.filter(item => item.label).map(item => item.label)
    assert.deepEqual(vectorLabels, ['Flatten', 'Join Selection', 'Smooth Join Selection', 'Delete and Heal Selection',
      'Split Vector', 'Close Path', 'Simplify Vector', 'Offset Vector', 'Outline Stroke'])
    const join = top('Vector').submenu.find(item => item.label === 'Join Selection')
    assert.equal(join.accelerator, 'CmdOrCtrl+J')
    assert.equal(join.registerAccelerator, false)

    assert.equal(top('View').submenu.find(item => item.label === 'Layout Grids').accelerator, 'Shift+G')
    assert.equal(top('View').submenu.find(item => item.label === 'Show/Hide UI').accelerator, 'CmdOrCtrl+\\')
    assert.equal(top('View').submenu.find(item => item.label === 'Outlines').accelerator, 'Shift+Command+O')
    assert.equal(top('Object').submenu.find(item => item.label === 'Outline Stroke').accelerator, 'Alt+Command+O')
    assert.equal(top('Vector').submenu.find(item => item.label === 'Flatten').accelerator, 'CmdOrCtrl+E')
    assert.equal(top('Vector').submenu.find(item => item.label === 'Smooth Join Selection').accelerator, 'Shift+Command+J')
    assert.equal(top('Vector').submenu.find(item => item.label === 'Delete and Heal Selection').accelerator, 'Shift+Backspace')
    assert.equal(top('Edit').submenu.find(item => item.label === 'Paste to Replace').accelerator, 'CmdOrCtrl+Shift+R')
    const viewLabels = top('View').submenu.filter(item => item.label && !item.role).map(item => item.label)
    for (const expected of [
      'Pixel Grid', 'Layout Grids', 'Rulers', 'Outlines', 'Additional labels', 'Show/Hide UI',
      'Center Selection', 'Zoom to Fit', 'Zoom to Selection',
      'Previous Page', 'Next Page', 'Actual Size', 'Zoom In', 'Zoom Out',
    ]) {
      assert.ok(viewLabels.includes(expected), `View > ${expected}`)
    }

    const additionalLabels = top('View').submenu.find(item => item.label === 'Additional labels')
    assert.equal(additionalLabels.type, 'checkbox')
    assert.equal(additionalLabels.checked, false)
    await state.invoke('set-figma-property-labels', true)
    assert.equal(top('View').submenu.find(item => item.label === 'Additional labels').checked, true)

    // #4779 Show Pixels on Zoom is a native checkbox synced from editor state.
    const showPixels = () => top('View').submenu.find(item => item.label === 'Show Pixels on Zoom')
    assert.equal(showPixels().type, 'checkbox')
    assert.equal(showPixels().checked, false)
    assert.deepEqual(await state.invoke('set-pixel-preview', true), { status: 'ok' })
    assert.equal(showPixels().checked, true)
    assert.deepEqual(await state.invoke('set-pixel-preview', false), { status: 'ok' })
    assert.equal(showPixels().checked, false)

    const helpLabels = top('Help').submenu.filter(item => item.label && !item.role).map(item => item.label)
    assert.deepEqual(helpLabels, ['Keyboard Shortcuts', 'Run Command…'])

    // Every Figma menu leaf dispatches a command admitted by preload.cjs.
    const leaves = menu => (menu.submenu ?? [])
      .filter(item => item.type !== 'separator')
      .flatMap(item => item.submenu ? leaves(item) : item.role ? [] : [item])
    for (const group of ['View', 'Object', 'Text', 'Arrange', 'Vector', 'Help']) {
      for (const item of leaves(top(group))) {
        if (!item.click || item.enabled === false) continue
        state.sent = []
        item.click()
        assert.equal(state.sent.length, 1, `${group} > ${item.label}`)
        const [, command] = state.sent[0]
        assert.equal(allowPreload(command), command, `preload admits ${group} > ${item.label} (${command})`)
      }
    }

    // Chinese localization translates all new Figma menu groups, Help, and macOS app/window items.
    await state.invoke('set-interface-locale', 'zh-CN')
    for (const zhGroup of ['文件', '编辑', '视图', '对象', '文本', '排列', '矢量', '插件', '自动化', '窗口', '帮助']) {
      assert.ok(top(zhGroup), `zh-CN top menu ${zhGroup}`)
    }
    const appSubmenu = state.menu.find(item => item.role === 'appMenu')?.submenu ?? []
    assert.ok(appSubmenu.some(item => item.label === '关于 Futureox Design'))
    assert.ok(appSubmenu.some(item => item.label === '隐藏 Futureox Design'))
    assert.ok(appSubmenu.some(item => item.label === '退出 Futureox Design'))
    assert.ok(top('窗口').submenu.some(item => item.label === '最小化'))
    assert.ok(top('窗口').submenu.some(item => item.label === '缩放'))
    assert.ok(top('帮助').submenu.some(item => item.label === '键盘快捷键'))
    assert.ok(top('对象').submenu.some(item => item.label === '编组为画框'))
    assert.ok(top('对象').submenu.some(item => item.label === '布尔组合'))
    assert.ok(top('文本').submenu.some(item => item.label === '加粗'))
    assert.ok(top('排列').submenu.some(item => item.label === '整理对齐'))
    assert.ok(top('矢量').submenu.some(item => item.label === '连接所选路径'))
    assert.ok(top('视图').submenu.some(item => item.label === '布局网格'))
    assert.ok(top('视图').submenu.some(item => item.label === '显示/隐藏界面'))
    assert.ok(top('视图').submenu.some(item => item.label === '属性标签' && item.checked === true))
  } finally {
    await state.dispose()
  }
})
