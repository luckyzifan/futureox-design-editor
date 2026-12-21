import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { editorMenuCommands } from '../src/application-menu.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { forwardNativeEditorShortcut, nativeShortcutRoute } from '../src/keyboard-shortcuts.mjs'
import { localizeNativeMenu } from '../src/native-locale.mjs'

async function startDesktopHost(platform = 'darwin') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-sketch-menu-1264-')))
  const key = `__formaSketchMenu1264_${randomUUID()}`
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

test('Sketch macOS menu bar includes Ghent sections, keeps Figma Object intact, and routes every leaf through preload', async () => {
  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    await state.invoke('set-interface-locale', 'en')
    // Default Figma layout exposes Figma Desktop View (after Edit), Object, Text, Arrange, Vector, and Help menus.
    const figmaTop = state.menu.map(item => item.label).filter(Boolean)
    assert.deepEqual(figmaTop, ['File', 'Edit', 'View', 'Object', 'Text', 'Arrange', 'Vector', 'Plugins', 'Automation', 'Window', 'Help'])
    const figmaObjectLabels = state.menu.find(item => item.label === 'Object').submenu.filter(item => item.label).map(item => item.label)
    assert.ok(figmaObjectLabels.includes('Group') && figmaObjectLabels.includes('Ungroup'))

    // Switch to Sketch layout: full 2025.1.3 groups and submenus.
    assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })
    const top = label => state.menu.find(item => item.label === label)
    assert.deepEqual(
      state.menu.map(item => item.label).filter(Boolean),
      ['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Window', 'Help'],
    )
    assert.equal(top('Object'), undefined)

    // Installed Sketch 2026.4.1 exposes Move to Parent / Move to Canvas, selection alignment, and frame alignment.
    const arrange = top('Arrange').submenu
    assert.equal(arrange.find(item => item.label === 'Move to Parent').accelerator, 'CmdOrCtrl+Alt+Shift+Up')
    state.sent = []
    arrange.find(item => item.label === 'Move to Parent').click()
    arrange.find(item => item.label === 'Move to Frame').click()
    assert.equal(allowPreload('sketch-move-to-frame'), 'sketch-move-to-frame')
    arrange.find(item => item.label === 'Move to Canvas').click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['sketch-move-up', 'sketch-move-to-frame', 'sketch-move-to-top'])
    const send = arrange.find(item => item.label === 'Send To')
    const componentActions = top('Layer').submenu.find(item => item.label === 'Component')
    for (const command of ['sketch-send-to', 'sketch-send-new-page', 'sketch-send-components']) {
      state.sent = []
      const menu = command === 'sketch-send-components' ? componentActions : send
      menu.submenu.find(item => item.id === command).click()
      assert.deepEqual(state.sent, [['design-desktop:command', command]])
      assert.equal(allowPreload(command), command)
    }
    const align = arrange.find(item => item.label === 'Align')
    assert.ok(align?.submenu, 'Arrange > Align')
    const inFrame = align.submenu.find(item => item.label === 'Align in Frame')
    assert.ok(inFrame?.submenu, 'Arrange > Align > Align in Frame')
    for (const [index, axis] of ['left', 'horizontal-center', 'right', 'top', 'vertical-center', 'bottom'].entries()) {
      state.sent = []
      inFrame.submenu[index].click()
      assert.deepEqual(state.sent, [['design-desktop:command', `align-${axis}-in-frame`]])
    }
    assert.deepEqual(arrange.find(item => item.label === 'Distribute').submenu.map(item => item.label),
      ['Horizontally', 'Vertically'])
    for (const [label, command, accelerator] of [
      ['Tidy', 'tidy-up'], ['Group as Graphic', 'graphic-selection'],
      ['Hide/Show Layers', 'toggle-visibility', 'CmdOrCtrl+Shift+H'],
      ['Lock/Unlock Layers', 'toggle-lock', 'CmdOrCtrl+Shift+L'],
    ]) {
      const item = arrange.find(entry => entry.label === label)
      assert.ok(item, label)
      assert.equal(item.accelerator, accelerator)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', command]])
    }

    const stack = arrange.find(item => item.label === 'Stack').submenu
    for (const [section, choices] of [
      ['Direction', [['Horizontal', 'horizontal'], ['Vertical', 'vertical']]],
      ['Align Main-Axis', [['Start', 'main-start'], ['Center', 'main-center'], ['End', 'main-end'],
        ['Space Between', 'main-between'], ['Space Evenly', 'main-evenly'], ['Space Around', 'main-around']]],
      ['Align Cross-Axis', [['Start', 'cross-start'], ['Center', 'cross-center'], ['End', 'cross-end'], ['Stretch', 'cross-stretch']]],
      ['Wrap Alignment', [['Start', 'wrap-start'], ['Center', 'wrap-center'], ['End', 'wrap-end'],
        ['Space Between', 'wrap-between'], ['Space Evenly', 'wrap-evenly'], ['Space Around', 'wrap-around']]],
      ['Layering', [['First on top', 'layering-first'], ['Last on top', 'layering-last']]],
    ]) {
      const items = stack.find(item => item.label === section).submenu
      assert.deepEqual(items.map(item => item.label), choices.map(([label]) => label))
      state.sent = []
      items.forEach(item => item.click(item))
      assert.deepEqual(state.sent.map(([, command]) => command), choices.map(([, suffix]) => `sketch-stack-${suffix}`))
    }
    state.sent = []
    stack.find(item => item.label === 'Wrap').click()
    stack.find(item => item.label === 'Include Borders').click()
    assert.deepEqual(state.sent.map(([, command]) => command), ['sketch-stack-wrap', 'sketch-stack-include-borders'])
    assert.equal(arrange.find(item => item.label === 'Ignore Stack').accelerator, 'CmdOrCtrl+Shift+I')
    const pixelFitItem = arrange.find(item => item.label === 'Fit Layers to Pixel Bounds')
    assert.equal(pixelFitItem.type, 'checkbox')
    assert.equal(pixelFitItem.accelerator, 'Control+Command+X')
    assert.equal(pixelFitItem.registerAccelerator, false)
    state.sent = []
    pixelFitItem.click(pixelFitItem)
    assert.deepEqual(state.sent, [['design-desktop:command', 'toggle-pixel-snapping']])

    const smartItems = () => top('Arrange').submenu.find(item => item.label === 'Smart Layout (Legacy)').submenu.filter(item => item.click)
    const pause = () => smartItems().find(item => item.label === 'Pause Smart Layout')
    assert.equal(pause().enabled, false)
    assert.equal((await state.invoke('set-sketch-smart-layout-pause', true)).status, 'ok')
    assert.equal(pause().checked, true)
    assert.equal((await state.invoke('set-sketch-smart-layout-pause', false)).status, 'ok')
    assert.equal(pause().checked, false)
    assert.equal(pause().enabled, true)
    assert.equal((await state.invoke('set-sketch-smart-layout-pause', 'true')).status, 'error')
    state.sent = []
    smartItems().forEach(item => item.click(item))
    const containerMenu = arrange.find(item => item.label === 'Container').submenu
    assert.deepEqual(containerMenu.filter(item => item.click).map(item => item.label), ['Frame', 'Graphic', 'Group', 'Section', 'Set as Template', 'Set as Thumbnail'])
    containerMenu.filter(item => item.click).forEach(item => item.click(item))
    assert.deepEqual(state.sent.map(([, id]) => id), ['sketch-smart-none', 'sketch-smart-ttb', 'sketch-smart-v-center', 'sketch-smart-btt',
      'sketch-smart-ltr', 'sketch-smart-h-center', 'sketch-smart-rtl', 'sketch-choose-smart-layout', 'sketch-toggle-smart-layout-pause',
      'sketch-container-frame', 'sketch-container-graphic', 'sketch-container-group', 'sketch-container-section', 'sketch-toggle-template', 'sketch-set-thumbnail'])

    const component = top('Layer').submenu.find(item => item.label === 'Component').submenu
    state.window.isFocused = () => true
    assert.equal((await state.invoke('set-editor-menu-state', {
      mode: 'sketch',
      enabled: Object.fromEntries(editorMenuCommands.map(cmd => [cmd, cmd === 'detach-instance' || cmd === 'sketch-detach-all-contents'])),
    })).status, 'ok')
    state.sent = []
    for (const [label, chord] of [['Detach','CmdOrCtrl+Shift+Y'], ['Detach All Contents','CmdOrCtrl+Alt+Shift+Y']]) {
      const action = component.find(item => item.label === label)
      assert.equal(action.accelerator, chord)
      assert.equal(action.registerAccelerator, false)
      action.click()
    }
    assert.deepEqual(state.sent.map(([,id]) => id), ['detach-instance','sketch-detach-all-contents'])

    const layer = top('Layer').submenu
    const style = layer.find(item => item.label === 'Style')
    assert.ok(style?.submenu, 'Layer > Style')
    state.sent = []
    for (const item of style.submenu.filter(item => item.click)) item.click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['style-add-tint', 'style-add-fill', 'style-add-border',
      'style-add-shadow', 'style-add-inner-shadow', 'style-move-fills-to-tints', 'style-copy-fills-to-tints',
      'style-set-default-style', 'sketch-add-glass', 'sketch-add-fade',
      'sketch-add-layer-blur', 'sketch-add-background-blur', 'sketch-add-motion-zoom-blur',
      'toggle-sketch-fills', 'toggle-sketch-borders',
      'swap-fills-and-strokes', 'set-tool-eyedropper', 'sketch-remove-unused-styles'])
    assert.equal(style.submenu.find(item => item.label === 'Toggle Fills').accelerator, 'Shift+F')
    assert.equal(style.submenu.find(item => item.label === 'Toggle Borders').accelerator, 'Shift+B')
    assert.equal(style.submenu.find(item => item.label === 'Swap Fills and Borders').accelerator, 'Shift+X')

    assert.equal(layer.find(item => item.label === 'Edit Parent Component').accelerator, 'Shift+Command+Return')
    assert.equal(layer.find(item => item.label === 'Round to Pixel').accelerator, 'Shift+Command+P')
    const pin = layer.find(item => item.label === 'Pin')?.submenu
    assert.deepEqual(pin.filter(item => item.click).map(item => item.label), ['Auto Pin', 'Auto Pin Contents',
      'Pin to Left', 'Pin to Right', 'Pin to Top', 'Pin to Bottom', 'Pin to All', 'Pin to None', 'Reset Pins to Default'])
    state.sent = []
    pin.filter(item => item.click).forEach(item => item.click())
    layer.find(item => item.label === 'Round to Pixel').click()
    layer.find(item => item.label === 'Edit Parent Component').click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['auto-pin-selection', 'auto-pin-contents', 'pin-left', 'pin-right',
      'pin-top', 'pin-bottom', 'pin-all', 'pin-none', 'reset-pins', 'round-to-pixel', 'edit-parent-component'])
    state.sent = []
    layer.find(item => item.label === 'Path').submenu.find(item => item.label === 'Offset…').click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['set-tool-offset-path'])
    assert.equal(allowPreload('set-tool-offset-path'), 'set-tool-offset-path')

    const file = top('File').submenu
    state.sent = []
    file.find(item => item.label === 'Convert Groups to Frames…').click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['convert-groups-to-frames'])
    assert.equal(allowPreload('convert-groups-to-frames'), 'convert-groups-to-frames')

    const mask = top('Layer').submenu.find(item => item.label === 'Mask')
    assert.ok(mask?.submenu, 'Layer > Mask')
    const maskMode = mask.submenu.find(item => item.label === 'Mask Mode').submenu
    const useMask = mask.submenu.find(item => item.label === 'Use as Mask')
    assert.equal(useMask.accelerator, 'Control+Command+M')
    state.sent = []
    useMask.click()
    mask.submenu.find(item => item.label === 'Ignore Underlying Mask').click()
    maskMode.find(item => item.label === 'Outline Mask').click()
    maskMode.find(item => item.label === 'Alpha Mask').click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['mask-selection', 'ignore-underlying-mask', 'sketch-mask-outline', 'sketch-mask-alpha'])

    const select = top('Edit').submenu.find(item => item.label === 'Select')?.submenu
    assert.deepEqual(select.map(item => item.label), [
      'Select All', 'Select All Including Locked and Hidden', 'Select All Frames and Graphics',
      'Select Matching Layers', 'Select Next', 'Select Previous', 'Select Children', 'Select Parent',
      'Select Containing Component', 'Deselect', 'Marquee', 'Find Layer',
    ])
    assert.equal(select[3].accelerator, 'CmdOrCtrl+Shift+M')
    assert.equal(select[10].accelerator, 'X')
    state.sent = []
    for (const item of select) item.click()
    const expected = ['select-all','select-all-force','select-all-top-level','select-matching',
      'sketch-select-next','sketch-select-previous','select-children','select-parent',
      'select-containing-symbol','sketch-deselect','set-tool-marquee','sketch-find-layer']
    assert.deepEqual(state.sent.map(([, id]) => id), expected)
    for (const id of expected) assert.equal(allowPreload(id), id)
    assert.equal(allowPreload('select-children'), 'select-children')
    assert.equal(allowPreload('select-parent'), 'select-parent')

    // Sketch 2026.4 assigns S to Section and Control+S to Group as Section.
    const section = top('Insert').submenu.find(item => item.label === 'Section')
    const wrap = arrange.find(item => item.label === 'Group as Section')
    assert.equal(section.accelerator, 'S')
    assert.equal(wrap.accelerator, 'Control+S')
    assert.equal(section.registerAccelerator, false)
    assert.equal(wrap.registerAccelerator, false)
    state.sent = []
    section.click()
    wrap.click()
    assert.deepEqual(state.sent.map(([, id]) => id), ['set-tool-section', 'section-selection'])
    for (const id of ['fit-frame-content', 'set-tool-section', 'section-selection', 'sketch-container-section']) assert.equal(allowPreload(id), id)
    const insertLabels = top('Insert').submenu.filter(item => item.label).map(item => item.label)
    for (const expected of ['Frame', 'Graphic', 'Section', 'Rectangle', 'Rounded Rectangle', 'Ellipse', 'Triangle', 'Polygon', 'Star', 'Line', 'Arrow', 'Pen', 'Pencil', 'Text', 'Hotspot', 'Slice']) {
      assert.ok(insertLabels.includes(expected), `Insert > ${expected}`)
    }

    // Layer > Combine > Flatten (vector) and Layer > Flatten Selection to Bitmap (raster) are distinct commands.
    const combine = top('Layer').submenu.find(item => item.label === 'Combine').submenu
    state.sent = []
    combine.find(item => item.label === 'Flatten').click()
    top('Layer').submenu.find(item => item.label === 'Flatten Selection to Bitmap').click()
    top('Text').submenu.find(item => item.label === 'Convert to Outlines').click()
    top('Layer').submenu.find(item => item.label === 'Path').submenu.find(item => item.label === 'Reverse Order').click()
    arrange.find(item => item.label === 'Stack').submenu.find(item => item.label === 'Add Stack Layout').click()
    arrange.find(item => item.label === 'Stack').submenu.find(item => item.label === 'Remove Stack Layout').click()
    top('Arrange').submenu.find(item => item.label === 'Make Grid…').click()
    top('View').submenu.find(item => item.label === 'Fit Canvas').click()
    top('View').submenu.find(item => item.label === 'Zoom to Selection').click()
    const pixelPreviewItem = top('View').submenu.find(item => item.label === 'Show Pixels on Zoom')
    assert.equal(pixelPreviewItem.accelerator, 'Control+P')
    assert.equal(pixelPreviewItem.registerAccelerator, false)
    const pixelGridItem = top('View').submenu.find(item => item.label === 'Toggle Pixel Grid')
    assert.equal(pixelGridItem.accelerator, 'Control+X')
    assert.equal(pixelGridItem.registerAccelerator, false)
    pixelPreviewItem.click()
    pixelGridItem.click()

    assert.deepEqual(state.sent.map(([, cmd]) => cmd), [
      'flatten',
      'flatten-to-bitmap',
      'outline-stroke',
      'reverse-order',
      'auto-layout',
      'remove-auto-layout',
      'make-grid',
      'zoom-fit',
      'zoom-selection',
      'toggle-pixel-preview',
      'toggle-pixel-grid',
    ])
    const collapseGroups = top('View').submenu.find(item => item.label === 'Sidebar').submenu.find(item => item.label === 'Collapse All Groups')
    assert.equal(collapseGroups.accelerator, 'Control+Command+C')
    assert.equal(collapseGroups.registerAccelerator, false)

    // Sketch 2026.4.1 File > Reduce File Size…, Edit > Copy/Paste/Duplicate, Layer > Image/Shared Style/Corners/Size to Fill.
    assert.ok(top('File').submenu.some(item => item.label === 'Reduce File Size…'))
    const editCopy = top('Edit').submenu.find(item => item.label === 'Copy').submenu
    assert.deepEqual(editCopy.filter(item => item.label).map(item => item.label), [
      'Copy', 'Copy Properties', 'Copy CSS Code', 'Copy as HTML', 'Copy Tailwind CSS', 'Copy SwiftUI Code', 'Copy Compose Code', 'Copy SVG Code', 'Copy as PNG',
    ])
    const editPaste = top('Edit').submenu.find(item => item.label === 'Paste').submenu
    assert.equal(editPaste.find(item => item.label === 'Paste and Replace').accelerator, 'CmdOrCtrl+Shift+R')
    assert.equal(editPaste.find(item => item.label === 'Paste as Rich Text').accelerator, 'Alt+Shift+Command+V')
    assert.equal(editPaste.find(item => item.label === 'Paste Style').accelerator, 'CmdOrCtrl+Alt+V')
    assert.equal(editPaste.find(item => item.label === 'Paste Style without Corners').accelerator, 'Control+Alt+Command+V')
    const editDuplicate = top('Edit').submenu.find(item => item.label === 'Duplicate').submenu
    assert.deepEqual(editDuplicate.map(item => item.label), ['Duplicate', 'Duplicate Behind', 'Duplicate Without Interactions'])

    const layerMenu = top('Layer').submenu
    assert.ok(layerMenu.some(item => item.label === 'Size to Fill'))
    assert.deepEqual(layerMenu.find(item => item.label === 'Image').submenu.filter(item => item.label).map(item => item.label), [
      'Replace…', 'Remove Background from People', 'Remove Background from Object',
      'Trim Transparency', 'Reduce Image Size…', 'Replace Image with Fill',
    ])
    assert.deepEqual(layerMenu.find(item => item.label === 'Shared Style').submenu.filter(item => item.label).map(item => item.label), [
      'Create Style', 'Detach from Style', 'Update Style', 'Reset Overrides', 'Unlink from Library', 'Unlink and Update Style',
      'Include Corners', 'Include Color', 'Include Alignment', 'Select Layers Using Style', 'Open in Assets View',
    ])
    assert.deepEqual(layerMenu.find(item => item.label === 'Corners').submenu.filter(item => item.label).map(item => item.label), [
      'Auto', 'Max', 'Rounded', 'Smooth', 'Angled', 'Inside Square', 'Inside Arc', 'Reset to Default',
    ])

    // Dynamic Sketch 2026 checkbox sync via set-sketch-view-options.
    assert.deepEqual(await state.invoke('set-sketch-view-options', {
      commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
      pixelFitting: true, thumbnail: true,
      stack: { active: true, direction: 'horizontal', justify: 'center', align: 'stretch', wrap: true, wrapAlignment: 'space-around', includeBorders: true, layering: 'first-on-top' },
      sharedStyle: { kind: 'text', linked: true, library: false, overridden: true, includeCorners: false, includeColor: false, includeAlignment: true },
    }), { status: 'ok' })
    const syncedArrange = top('Arrange').submenu
    assert.equal(syncedArrange.find(item => item.label === 'Fit Layers to Pixel Bounds').checked, true)
    assert.equal(syncedArrange.find(item => item.label === 'Container').submenu.find(item => item.label === 'Set as Thumbnail').checked, true)
    const syncedStack = syncedArrange.find(item => item.label === 'Stack').submenu
    assert.equal(syncedStack.find(item => item.label === 'Wrap').checked, true)
    assert.equal(syncedStack.find(item => item.label === 'Include Borders').checked, true)
    assert.equal(syncedStack.find(item => item.label === 'Align Cross-Axis').submenu.find(item => item.label === 'Stretch').checked, true)
    assert.equal(syncedStack.find(item => item.label === 'Wrap Alignment').submenu.find(item => item.label === 'Space Around').checked, true)
    assert.equal(syncedStack.find(item => item.label === 'Layering').submenu.find(item => item.label === 'First on top').checked, true)
    const syncedShared = top('Layer').submenu.find(item => item.label === 'Shared Style').submenu
    assert.equal(syncedShared.find(item => item.label === 'Include Color').checked, false)
    assert.equal(syncedShared.find(item => item.label === 'Include Alignment').checked, true)

    // #4779 pixel preview is a native checkbox synchronized with the editor state.
    const showPixels = () => top('View').submenu.find(item => item.label === 'Show Pixels on Zoom')
    assert.equal(showPixels().type, 'checkbox')
    assert.equal(showPixels().checked, false)
    assert.deepEqual(await state.invoke('set-sketch-view-options', {
      commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
      pixelPreview: true,
    }), { status: 'ok' })
    assert.equal(showPixels().checked, true)
    assert.deepEqual(await state.invoke('set-pixel-preview', false), { status: 'ok' })
    assert.equal(showPixels().checked, false)
    assert.equal((await state.invoke('set-pixel-preview', 'yes')).status, 'error')
    // #4778 Sketch outline menu advertises the renderer-owned Shift+O chord.
    const outlinesItem = top('View').submenu.find(item => item.label === 'Outlines')
    assert.equal(outlinesItem.accelerator, 'Shift+O')
    assert.equal(outlinesItem.registerAccelerator, false)

    // Every command dispatched from every Sketch menu leaf passes the preload allowlist.
    const leaves = menu => (menu.submenu ?? [])
      .filter(item => item.type !== 'separator')
      .flatMap(item => item.submenu ? leaves(item) : item.role ? [] : [item])
    for (const group of ['Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'View', 'Help']) {
      for (const item of leaves(top(group))) {
        if (!item.click || item.enabled === false) continue
        state.sent = []
        item.click(item)
        assert.equal(state.sent.length, 1, `${group} > ${item.label}`)
        const [, command] = state.sent[0]
        assert.equal(allowPreload(command), command, `preload admits ${group} > ${item.label} (${command})`)
      }
    }
    state.sent = []
    top('File').submenu.find(item => item.label === 'Reduce File Size…').click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'sketch-reduce-file-size']])
    assert.equal(allowPreload('sketch-reduce-file-size'), 'sketch-reduce-file-size')

    // Chinese localization translates every new Sketch menu item cleanly.
    await state.invoke('set-interface-locale', 'zh-CN')
    assert.deepEqual(
      top('编辑').submenu.find(item => item.label === '选择').submenu.map(item => item.label),
      ['全选','选择包括锁定和隐藏的全部项目','选择所有画框和图形','选择匹配的图层',
        '选择下一项','选择上一项','选择子级','选择父级','选择包含的组件','取消选择','选框工具','查找图层'],
    )
    assert.ok(top('文件').submenu.some(item => item.label === '减小文件大小…'))
    assert.ok(top('编辑').submenu.find(item => item.label === '粘贴').submenu.some(item => item.label === '粘贴并替换'))
    assert.ok(top('编辑').submenu.find(item => item.label === '粘贴').submenu.some(item => item.label === '粘贴样式而不保留角'))
    assert.ok(top('编辑').submenu.find(item => item.label === '复制').submenu.some(item => item.label === '复制但不含交互'))
    assert.ok(top('图层').submenu.some(item => item.label === '调整为填充'))
    assert.ok(top('图层').submenu.find(item => item.label === '图像').submenu.some(item => item.label === '裁剪透明区域'))
    assert.ok(top('图层').submenu.find(item => item.label === '共享样式').submenu.some(item => item.label === '包括颜色'))
    assert.ok(top('图层').submenu.find(item => item.label === '圆角').submenu.some(item => item.label === '内弧角'))
    assert.ok(top('排列').submenu.some(item => item.label === '移至父级'))
    assert.ok(top('排列').submenu.some(item => item.label === '移至画布'))
    assert.ok(top('排列').submenu.some(item => item.label === '将图层对齐到像素边缘'))
    assert.ok(top('排列').submenu.find(item => item.label === '容器').submenu.some(item => item.label === '设为文档缩略图'))
    assert.ok(top('图层').submenu.find(item => item.label === '结合').submenu.some(item => item.label === '合并'))
    assert.ok(top('图层').submenu.some(item => item.label === '拼合选中图像'))
    assert.ok(top('文本').submenu.some(item => item.label === '轮廓化'))
    assert.ok(top('排列').submenu.find(item => item.label === '层叠').submenu.some(item => item.label === '添加层叠布局'))
    assert.ok(top('排列').submenu.find(item => item.label === '层叠').submenu.some(item => item.label === '换行'))
    assert.ok(top('排列').submenu.find(item => item.label === '层叠').submenu.some(item => item.label === '层级顺序'))
    assert.ok(top('排列').submenu.some(item => item.label === '制作网格…'))
    assert.ok(top('视图').submenu.some(item => item.label === '切换像素网格'))
    assert.ok(top('视图').submenu.some(item => item.label === '缩放时显示像素'))
    assert.ok(top('视图').submenu.find(item => item.label === '侧栏').submenu.some(item => item.label === '折叠所有编组'))
  } finally {
    await state.dispose()
  }
})

test('macOS Electron nativeShortcutRoute leaves Sketch ⇧⌘A, ⇧⌘M, ⌥⌘O, ⌘⏎ and ⌃X to the renderer', () => {
  const key = (k, extra = {}) => ({
    type: 'keyDown',
    key: k,
    code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
    control: false,
    meta: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    isComposing: false,
    ...extra,
  })
  // Sketch macOS: ⇧⌘A must NOT be hijacked as select-inverse so renderer runs select-all-top-level.
  const sketchShiftCmdA = nativeShortcutRoute(key('A', { meta: true, shift: true }), 'darwin', 'sketch')
  assert.equal(sketchShiftCmdA.consume, false)
  assert.equal(sketchShiftCmdA.command, undefined)
  // Figma resolves the same key in its renderer to avoid using a stale host mode.
  assert.deepEqual(nativeShortcutRoute(key('A', { meta: true, shift: true }), 'darwin', 'figma'), { suppressMenu: true, consume: false })

  // Sketch macOS leaves ⇧⌘M, ⌥⌘O (including US Option 'ø'), ⌘Enter, and ⌃X unconsumed for renderer dispatch.
  for (const event of [
    key('M', { meta: true, shift: true }),
    key('ø', { code: 'KeyO', meta: true, alt: true }),
    key('Enter', { code: 'Enter', meta: true }),
    key('x', { code: 'KeyX', control: true }),
  ]) {
    let prevented = false
    const commands = []
    const consumed = forwardNativeEditorShortcut(
      { preventDefault() { prevented = true } },
      event,
      { platform: 'darwin', interfaceMode: 'sketch', sendCommand: cmd => commands.push(cmd), setIgnoreMenuShortcuts() {} },
    )
    assert.equal(consumed, false)
    assert.equal(prevented, false)
    assert.deepEqual(commands, [])
  }

  // Localization helper leaves no untranslated English keys for Sketch menus in zh-CN.
  const localized = localizeNativeMenu([
    { label: 'Graphic' }, { label: 'Polygon' }, { label: 'Flatten' },
    { label: 'Flatten Selection to Bitmap' }, { label: 'Toggle Pixel Grid' },
  ], 'zh-CN')
  assert.deepEqual(localized.map(item => item.label), ['图形', '多边形', '合并', '拼合选中图像', '切换像素网格'])
})

test('#4742 Sketch 2026.4.2 native menu shortcuts, missing subitems and official Chinese terms', async () => {
  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    const top = label => state.menu.find(item => item.label === label)
    const clickCommand = item => {
      state.sent = []
      item.click()
      assert.equal(state.sent.length, 1)
      const [, command] = state.sent[0]
      assert.equal(allowPreload(command), command, `preload admits ${command}`)
      return command
    }

    const layer = top('Layer').submenu
    const combine = layer.find(item => item.label === 'Combine').submenu
    for (const [label, accelerator, command] of [
      ['Add', 'Alt+Command+A', 'boolean-add'],
      ['Union', 'Alt+Command+U', 'boolean-union'],
      ['Subtract', 'Alt+Command+S', 'boolean-subtract'],
      ['Intersect', 'Alt+Command+I', 'boolean-intersect'],
      ['Exclude', 'Alt+Command+X', 'boolean-exclude'],
    ]) {
      const item = combine.find(entry => entry.label === label)
      assert.ok(item, `Layer > Combine > ${label}`)
      assert.equal(item.accelerator, accelerator)
      assert.equal(item.registerAccelerator, false)
      assert.equal(clickCommand(item), command)
    }
    const transform = layer.find(item => item.label === 'Transform').submenu
    assert.equal(clickCommand(transform.find(item => item.label === 'Rotate 90° Left')), 'rotate-90-left')
    assert.equal(clickCommand(transform.find(item => item.label === 'Rotate 90° Right')), 'rotate-90-right')
    for (const [label, accelerator] of [['Scale…', 'K'], ['Flip Horizontal', 'Shift+H'], ['Flip Vertical', 'Shift+V']]) {
      const item = transform.find(entry => entry.label === label)
      assert.ok(item, `Layer > Transform > ${label}`)
      assert.equal(item.accelerator, accelerator)
      assert.equal(item.registerAccelerator, false)
    }
    const replace = layer.find(item => item.label === 'Replace Component…')
    assert.ok(replace)
    assert.equal(replace.accelerator, 'Alt+Command+R')
    assert.equal(clickCommand(replace), 'sketch-replace-with-component')

    const select = top('Edit').submenu.find(item => item.label === 'Select').submenu
    const marquee = select.find(item => item.label === 'Marquee')
    assert.ok(marquee)
    assert.equal(marquee.accelerator, 'X')
    assert.equal(clickCommand(marquee), 'set-tool-marquee')

    const baseline = top('Text').submenu.find(item => item.label === 'Baseline').submenu
    assert.deepEqual(baseline.map(item => item.label), ['Use Default', 'Superscript', 'Subscript', 'Raise', 'Lower'])
    assert.deepEqual(baseline.map(clickCommand), [
      'text-baseline-default', 'text-baseline-superscript', 'text-baseline-subscript',
      'text-baseline-raise', 'text-baseline-lower',
    ])

    const view = top('View').submenu
    for (const [label, accelerator] of [
      ['Frame Templates', 'Command+5'], ['Graphic Templates', 'Command+6'],
      ['Center Selection', 'Command+3'], ['Previous Frame', 'Home'], ['Next Frame', 'End'],
      ['Previous Page', 'PageUp'], ['Next Page', 'PageDown'],
    ]) {
      const item = view.find(entry => entry.label === label)
      assert.ok(item, `View > ${label}`)
      assert.equal(item.accelerator, accelerator, label)
      assert.equal(item.registerAccelerator, false, label)
    }
    const insert = top('Insert').submenu
    for (const [label, accelerator] of [
      ['Graphic', 'G'], ['Rectangle', 'R'], ['Ellipse', 'O'], ['Line', 'L'],
      ['Pen', 'V'], ['Pencil', 'P'], ['Text', 'T'], ['Slice', 'E'],
    ]) {
      const item = insert.find(entry => entry.label === label)
      assert.ok(item, `Insert > ${label}`)
      assert.equal(item.accelerator, accelerator, label)
      assert.equal(item.registerAccelerator, false, label)
    }

    await state.invoke('set-interface-locale', 'zh-CN')
    const zh = label => state.menu.find(item => item.label === label)
    const edit = zh('编辑').submenu
    const copy = edit.find(item => item.label === '拷贝').submenu
    assert.deepEqual(copy.filter(item => item.label).map(item => item.label), ['拷贝', '拷贝属性', '拷贝 CSS 代码', '拷贝为 HTML', '拷贝 Tailwind CSS', '拷贝 SwiftUI 代码', '拷贝 Compose 代码', '拷贝 SVG 代码', '拷贝为 PNG'])
    const duplicate = edit.find(item => item.label === '复制').submenu
    assert.deepEqual(duplicate.map(item => item.label), ['复制', '在后面复制', '复制但不含交互'])
    const paste = edit.find(item => item.label === '粘贴').submenu.map(item => item.label)
    assert.ok(paste.includes('粘贴样式'))
    assert.ok(paste.includes('粘贴样式而不保留角'))
    assert.equal(paste.includes('粘贴样式及圆角'), false)
    const zhSelect = edit.find(item => item.label === '选择').submenu
    const zhMarquee = zhSelect.find(item => item.label === '选框工具')
    assert.equal(zhMarquee.accelerator, 'X')
    const zhLayer = zh('图层').submenu
    const zhCombine = zhLayer.find(item => item.label === '结合').submenu
    assert.deepEqual(zhCombine.filter(item => item.label).map(item => item.label), ['添加', '联集', '减去顶层', '交集', '差集', '合并'])
    const zhTransform = zhLayer.find(item => item.label === '变换').submenu
    assert.ok(zhTransform.some(item => item.label === '向左旋转 90°'))
    assert.ok(zhTransform.some(item => item.label === '向右旋转 90°'))
    assert.equal(zhTransform.find(item => item.label === '缩放…').accelerator, 'K')
    assert.equal(zhTransform.find(item => item.label === '水平翻转').accelerator, 'Shift+H')
    assert.equal(zhTransform.find(item => item.label === '垂直翻转').accelerator, 'Shift+V')
    const zhReplace = zhLayer.find(item => item.label === '替换组件…')
    assert.ok(zhReplace)
    assert.equal(zhReplace.accelerator, 'Alt+Command+R')
    const zhPin = zhLayer.find(item => item.label === '固定').submenu
    assert.deepEqual(zhPin.filter(item => item.label).map(item => item.label), [
      '自动固定', '自动固定内容', '固定到左侧', '固定到右侧', '固定到顶部', '固定到底部', '固定到全部', '不固定', '将固定恢复为默认值',
    ])
    assert.equal(zhLayer.some(item => typeof item.label === 'string' && item.label.includes('钉扎')), false)
    const zhStyle = zhLayer.find(item => item.label === '样式').submenu
    assert.ok(zhStyle.some(item => item.label === '添加渐隐'))
    assert.ok(zhStyle.some(item => item.label === '添加边框'))
    assert.ok(zhStyle.some(item => item.label === '切换边框'))
    const zhBaseline = zh('文本').submenu.find(item => item.label === '基线').submenu
    assert.deepEqual(zhBaseline.map(item => item.label), ['使用默认', '上标', '下标', '提高', '降低'])
    assert.equal(zh('插入').submenu.find(item => item.label === '热区') !== undefined, true)
    assert.equal(zh('插入').submenu.some(item => item.label === '热点'), false)
    const zhView = zh('视图').submenu
    for (const [label, accelerator] of [
      ['画框模板', 'Command+5'], ['图形模板', 'Command+6'], ['居中显示所选图层', 'Command+3'],
      ['上一画框', 'Home'], ['下一画框', 'End'], ['上一页', 'PageUp'], ['下一页', 'PageDown'],
    ]) {
      const item = zhView.find(entry => entry.label === label)
      assert.ok(item, `视图 > ${label}`)
      assert.equal(item.accelerator, accelerator, label)
    }
  } finally {
    await state.dispose()
  }
})

test('#3322 Linux Sketch document settings keeps its shortcut in the accelerator column', async () => {
  const state = await startDesktopHost('linux')
  try {
    await state.invoke('set-interface-mode', 'sketch')
    await state.invoke('set-interface-locale', 'zh-CN')
    const file = state.menu.find(item => item.label === '文件')
    const settings = file.submenu.find(item => item.label === '文档设置…')
    assert.ok(settings)
    assert.equal(settings.accelerator, 'CmdOrCtrl+Shift+,')
    assert.equal(settings.registerAccelerator, false)
    assert.equal(file.submenu.some(item => typeof item.label === 'string' && item.label.includes('\t')), false)
    state.sent = []
    settings.click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'sketch-document-settings']])

    await state.invoke('set-interface-locale', 'en')
    const englishFile = state.menu.find(item => item.label === 'File')
    const englishSettings = englishFile.submenu.find(item => item.label === 'Document Settings…')
    assert.ok(englishSettings)
    assert.equal(englishSettings.accelerator, 'CmdOrCtrl+Shift+,')
    assert.equal(englishSettings.registerAccelerator, false)
  } finally {
    await state.dispose()
  }
})

test('Sketch 2026 text, canvas display grid and rename entries (#2203, #2204, #2207)', async () => {
  const state = await startDesktopHost('darwin')
  const allowPreload = loadPreloadCommandFilter()
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    const top = label => state.menu.find(item => item.label === label)
    const leaf = (menu, label) => menu.submenu.find(item => item.label === label)
    const click = (menu, label) => {
      state.sent = []
      leaf(menu, label).click()
      assert.equal(state.sent.length, 1, label)
      const [, command] = state.sent[0]
      assert.equal(allowPreload(command), command, `preload admits ${label} (${command})`)
      return command
    }

    // Text menu restores the Sketch 2026 typography structure on existing commands.
    const text = top('Text')
    for (const label of ['Change Typeface…', 'Bold', 'Italic', 'Underline', 'Bigger', 'Smaller', 'Text on Path',
      'Kern', 'Transformation', 'List Type', 'Align', 'Reverse Writing Direction', 'Convert to Outlines']) {
      assert.ok(leaf(text, label), `Text > ${label}`)
    }
    assert.equal(leaf(text, 'Bigger').accelerator, 'Alt+Command+=')
    assert.equal(leaf(text, 'Bigger').registerAccelerator, false)
    assert.equal(leaf(text, 'Smaller').accelerator, 'Alt+Command+-')
    assert.equal(click(text, 'Bigger'), 'increase-font-size')
    assert.equal(click(text, 'Smaller'), 'decrease-font-size')
    const kern = leaf(text, 'Kern')
    assert.equal(leaf(kern, 'Tighten').accelerator, 'Control+Alt+T')
    assert.equal(leaf(kern, 'Tighten').registerAccelerator, false)
    assert.equal(leaf(kern, 'Loosen').accelerator, 'Control+Alt+L')
    assert.equal(click(kern, 'Tighten'), 'decrease-letter-spacing')
    assert.equal(click(kern, 'Loosen'), 'increase-letter-spacing')
    assert.equal(click(leaf(text, 'Transformation'), 'Uppercase'), 'text-case-upper')
    assert.equal(click(leaf(text, 'List Type'), 'Numbered'), 'text-numbered-list')
    assert.equal(click(leaf(text, 'List Type'), 'None'), 'text-list-none')
    const align = leaf(text, 'Align')
    assert.equal(leaf(align, 'Align Left').accelerator, 'Shift+Command+[')
    assert.equal(leaf(align, 'Align Center').accelerator, 'Shift+Command+\\')
    assert.equal(leaf(align, 'Align Right').accelerator, 'Shift+Command+]')
    for (const label of ['Align Left', 'Align Center', 'Align Right']) {
      assert.equal(leaf(align, label).registerAccelerator, false)
    }
    assert.equal(click(align, 'Align Left'), 'text-align-left')
    assert.equal(click(align, 'Align Middle'), 'text-align-middle')
    assert.equal(click(text, 'Text on Path'), 'sketch-text-on-path')

    // View > Canvas Display carries the Sketch grid, layout, ruler and minimap rows.
    const canvasDisplay = leaf(top('View'), 'Canvas Display')
    assert.ok(canvasDisplay, 'View > Canvas Display')
    assert.equal(leaf(canvasDisplay, 'Rulers').accelerator, 'Control+R')
    assert.equal(leaf(canvasDisplay, 'Show Grid').accelerator, 'Control+G')
    assert.equal(leaf(canvasDisplay, 'Grid Settings…').accelerator, 'Control+Command+G')
    assert.equal(leaf(canvasDisplay, 'Show Layout').accelerator, 'Control+L')
    assert.equal(leaf(canvasDisplay, 'Layout Settings…').accelerator, 'Control+Command+L')
    assert.equal(leaf(canvasDisplay, 'Show Minimap').accelerator, 'Control+M')
    assert.equal(click(canvasDisplay, 'Show Grid'), 'toggle-grid')
    assert.equal(click(canvasDisplay, 'Grid Settings…'), 'sketch-grid-settings')

    // Edit exposes Rename All… for any selection and gates Rename with Last Format on history.
    const edit = top('Edit')
    assert.equal(click(edit, 'Rename All…'), 'rename-all')
    const lastFormat = () => top('Edit').submenu.find(item => item.label === 'Rename with Last Format')
    assert.equal(lastFormat().enabled, false)
    await state.invoke('set-sketch-view-options', { commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false, renameFormat: true })
    assert.equal(lastFormat().enabled, true)
    assert.equal(click(top('Edit'), 'Rename with Last Format'), 'rename-with-last-format')

    // #4621: Layer > Width and Layer > Height expose Size to Fit and Size to Fill alongside sizing modes.
    for (const [axisLabel, fitCmd, fillCmd] of [
      ['Width', 'fit-frame-width', 'size-to-fill-width'],
      ['Height', 'fit-frame-height', 'size-to-fill-height'],
    ]) {
      const submenu = leaf(top('Layer'), axisLabel)
      assert.ok(submenu?.submenu, `Layer > ${axisLabel}`)
      assert.deepEqual(
        submenu.submenu.filter(item => item.label).map(item => item.label),
        ['Fixed', 'Fit', 'Fill', 'Relative', 'Size to Fit', 'Size to Fill'],
      )
      assert.equal(click(submenu, 'Size to Fit'), fitCmd)
      assert.equal(click(submenu, 'Size to Fill'), fillCmd)
    }

    await state.invoke('set-interface-locale', 'zh-CN')
    const zhLayer = state.menu.find(item => item.label === '图层')
    for (const axisLabel of ['宽度', '高度']) {
      const submenu = zhLayer.submenu.find(item => item.label === axisLabel)
      assert.ok(submenu?.submenu, `图层 > ${axisLabel}`)
      const labels = submenu.submenu.filter(item => item.label).map(item => item.label)
      assert.ok(labels.includes('调整尺寸以适应'), `图层 > ${axisLabel} includes 调整尺寸以适应`)
      assert.ok(labels.includes('调整为填充'), `图层 > ${axisLabel} includes 调整为填充`)
    }
  } finally {
    await state.dispose()
  }
})
