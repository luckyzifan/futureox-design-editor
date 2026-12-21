// Regression tests for Issue #2815:
// 1. Win/Linux editor selection menu disabled-state updates for all indexed commands + Figma Copy as CSS on all platforms.
// 2. macOS Sketch View menu zero duplicate ⌘1/⌘2 and ⌘K, registerAccelerator:false completeness, and no illegal Ctrl+Ctrl+R.
// 3. Localized workspace-roots.mjs & main.mjs dialogs/names + Windows Jump List refresh on set-interface-locale.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { applyEditHistoryMenuLabels, buildSketchMenus, buildViewMenu, editHistoryMenuLabels, editorMenuCommands, indexEditorMenuItems } from '../src/application-menu.mjs'
import { WorkspaceRoots } from '../src/workspace-roots.mjs'

function normalizeAccelerator(acc, platform) {
  if (!acc) return null
  const order = ['Control', 'Alt', 'Shift', 'Command']
  return acc.split('+').map(part => {
    if (part === 'CmdOrCtrl' || part === 'CommandOrControl') return platform === 'darwin' ? 'Command' : 'Control'
    if (part === 'Cmd' || part === 'Command') return 'Command'
    if (part === 'Ctrl' || part === 'Control') return 'Control'
    if (part === 'Option') return 'Alt'
    return part
  }).sort((a, b) => {
    const ia = order.indexOf(a)
    const ib = order.indexOf(b)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  }).join('+')
}

function collectMenuItems(items, trail = []) {
  const found = []
  for (const item of items) {
    const label = item.label || item.role || ''
    const nextTrail = [...trail, label]
    found.push({ item, path: nextTrail.join(' > ') })
    if (Array.isArray(item.submenu)) found.push(...collectMenuItems(item.submenu, nextTrail))
  }
  return found
}

test('Linux and Windows Sketch menus distinguish workspace, zoom and agent shortcuts', async () => {
  for (const platform of ['linux', 'win32']) {
    const state = await startDesktopHost(platform)
    try {
      await state.invoke('set-interface-locale', 'en')
      await state.invoke('set-interface-mode', 'sketch')
      const view = state.menu.find(item => item.label === 'View').submenu
      const file = state.menu.find(item => item.label === 'File').submenu
      const shortcuts = new Set()
      for (const { item, path: menuPath } of collectMenuItems(view)) {
        const shortcut = normalizeAccelerator(item.accelerator, platform)
        if (!shortcut) continue
        assert.ok(!shortcuts.has(shortcut), `${platform}: ${menuPath} duplicates ${shortcut}`)
        shortcuts.add(shortcut)
      }
      for (const [menu, label, shortcut, command] of [
        [view, 'Canvas', 'Control+1', 'sketch-show-canvas'],
        [view, 'Assets', 'Control+2', 'sketch-show-assets'],
        [view, 'Fit Canvas', 'Shift+1', 'zoom-fit'],
        [view, 'Zoom to Selection', 'Shift+2', 'zoom-selection'],
        [file, 'Show or Hide Agents', 'Control+Alt+J', 'sketch-toggle-agents'],
        [file, 'Start or Resume Session', 'Control+J', 'sketch-start-agent-session'],
      ]) {
        const item = menu.find(entry => entry.label === label)
        assert.equal(normalizeAccelerator(item?.accelerator, platform), shortcut, label)
        assert.equal(item.registerAccelerator, false, label)
        item.click()
        assert.deepEqual(state.sent.at(-1), ['design-desktop:command', command])
      }
      if (platform === 'linux') {
        const browseAssets = view.find(item => item.label === 'Browse Assets')
        assert.deepEqual(browseAssets?.submenu.map(item => item.label), [
          'Components', 'Text Styles', 'Layer Styles', 'Colors',
          'Frame Templates', 'Graphic Templates', 'Show as Grid', 'Show as List',
        ])
        browseAssets.submenu[0].click()
        assert.deepEqual(state.sent.at(-1), ['design-desktop:command', 'sketch-assets-symbols'])
        // #3025: the tall Layer menu groups its last five rows on Linux.
        const layer = state.menu.find(item => item.label === 'Layer').submenu
        const rasterize = layer.find(item => item.label === 'Rasterize & Convert')
        assert.deepEqual(rasterize?.submenu.filter(item => item.type !== 'separator').map(item => item.label), [
          'Flatten Selection to Bitmap', 'Resize to Original Size', 'Edit Bitmap',
          'Convert to Outlines', 'Convert to Vector',
        ])
        for (const label of ['Flatten Selection to Bitmap', 'Resize to Original Size', 'Edit Bitmap', 'Convert to Outlines', 'Convert to Vector'])
          assert.equal(layer.some(item => item.label === label), false, `${label} stays inside the Linux submenu`)
      }
    } finally {
      await state.dispose()
    }
  }
})

async function startDesktopHost(platform) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), `futureox-2815-${platform}-`)))
  const key = `__test2815_${platform}_${randomUUID()}`
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    menu: [],
    sent: [],
    prompts: [],
    userTasksHistory: [],
    requests: [],
    recoveries: new Map(),
    windows: [],
    quitCalls: 0,
    displays: [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    messages: [{ response: 0 }],
    window: undefined,
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    commandLine: {
      switches: [],
      appendSwitch(name, value) { this.switches.push([name, value]) },
      getSwitchValue() { return '' },
    },
    getAppPath: () => root,
    getName: () => 'Futureox Design',
    setName() {},
    setAppUserModelId() {},
    setActivationPolicy() {},
    setUserTasks(tasks) { state.userTasksHistory.push(tasks) },
    enableSandbox() {},
    getPath: () => root,
    setPath() {},
    addRecentDocument() {},
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() { state.quitCalls++ },
    relaunch() {},
  })
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.focused = true
      this.destroyed = false
      this.bounds = { x: 0, y: 25, width: options?.width ?? 1280, height: options?.height ?? 800 }
      this.webContents = Object.assign(new EventEmitter(), {
        id: state.windows.length + 1,
        mainFrame: { url: 'design-app://app/index.html', routingId: 1 },
        setWindowOpenHandler() {},
        send(channel, ...args) { state.sent.push([channel, ...args]) },
        setZoomFactor() {},
        capturePage: async () => ({ toPNG: () => Buffer.alloc(0) }),
        session: {
          protocol: { handle() {} },
          webRequest: { onHeadersReceived() {} },
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          on() {},
        },
      })
      state.window = this
      state.windows.push(this)
    }
    setTitle(title) { this.title = title }
    setDocumentEdited() {}
    setMinimumSize(w, h) { this.minSize = [w, h] }
    getMinimumSize() { return this.minSize ?? [960, 640] }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    getBounds() { return this.bounds }
    getNormalBounds() { return this.bounds }
    isMaximized() { return false }
    isMinimized() { return false }
    isFullScreen() { return false }
    isFocused() { return this.focused }
    isDestroyed() { return this.destroyed }
    maximize() {}
    setFullScreen() {}
    show() {}
    close() { this.destroyed = true; this.emit('closed') }
    async loadURL() { ready() }
  }
  state.electron = {
    app,
    BrowserWindow,
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true }),
      showMessageBox: async (_win, options) => {
        const opts = options ?? _win
        state.prompts.push(opts)
        return state.messages.length > 1 ? state.messages.shift() : state.messages[0]
      },
      showMessageBoxSync: () => 1,
    },
    ipcMain: {
      handle(channel, fn) { state.handlers.set(channel, fn) },
      on(channel, fn) { state.listeners.set(channel, fn) },
    },
    Menu: {
      buildFromTemplate: template => template,
      setApplicationMenu: menu => { state.menu = menu },
    },
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false }),
    protocol: { registerSchemesAsPrivileged() {} },
    session: {
      fromPartition: () => ({
        protocol: { handle() {} },
        webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        setDevicePermissionHandler() {},
        on() {},
        flushStorageData: async () => {},
      }),
    },
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => state.displays,
      getPrimaryDisplay: () => state.displays[0],
      getDisplayMatching: () => state.displays[0],
    }),
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    ClipboardItem: class {},
    powerMonitor: new EventEmitter(),
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' },
    clipboard: { read: async () => [], write: async () => {} },
    shell: { openExternal: async () => {}, showItemInFolder() {} },
    utilityProcess: {},
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method, params) {
      state.requests.push({ method, params })
      if (method === 'health') {
        return {
          protocolVersion: 1,
          maxDocumentBytes: DOCUMENT_BYTE_LIMIT,
          documentTransferVersion: 1,
          documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES },
        }
      }
      if (method === 'workspace.observe') return { view_hash: 'h1', peers: [] }
      if (method === 'workspace.open') return { document: {} }
      if (method === 'workspace.list') return { documents: [] }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'recovery.list') return { entries: [...state.recoveries.values()], issues: [] }
      if (method === 'recovery.read') return state.recoveries.get(params.recoveryId)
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
  const prevArgv = process.argv
  process.argv = ['electron', 'main.mjs', '--desktop-isolated-profile']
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
    process.argv = prevArgv
    delete globalThis[key]
    await rm(root, { recursive: true, force: true })
  }
  return state
}

test('#macos-native: edit history labels format once and update indexed items in place', () => {
  const cases = [
    ['en', { canUndo: false, canRedo: false }, 'Undo', 'Redo'],
    ['en', { canUndo: true, canRedo: true, undoLabel: 'Move layer', redoLabel: 'Resize' }, 'Undo Move layer', 'Redo Resize'],
    ['en', { canUndo: true, undoLabel: '移动图层', redoLabel: '调整大小' }, 'Undo', 'Redo'],
    ['zh-CN', { canUndo: false, canRedo: false }, '撤销', '重做'],
    ['zh-CN', { canUndo: true, canRedo: true, undoLabel: '移动图层', redoLabel: 'Resize' }, '撤销 移动图层', '重做 Resize'],
    ['zh-CN', { canUndo: true, undoLabel: 'Move layer' }, '撤销 Move layer', '重做'],
  ]
  for (const [locale, history, undo, redo] of cases) {
    const labels = editHistoryMenuLabels(locale, history)
    assert.deepEqual(labels, { undo, redo })
    assert.equal(Object.isFrozen(labels), true)
    const items = [
      { command: 'undo', item: { label: 'stale', enabled: false } },
      { command: 'redo', item: { label: 'stale', enabled: false } },
      { command: 'copy', item: { label: 'Copy' } },
    ]
    assert.equal(applyEditHistoryMenuLabels(items, locale, history), true)
    assert.equal(items[0].item.label, undo)
    assert.equal(items[1].item.label, redo)
    assert.equal(items[2].item.label, 'Copy')
    assert.equal(items[0].item.enabled, false, 'label updates must not change enabled state')
  }
  // Missing indexed undo/redo items make the caller fall back to a full rebuild.
  assert.equal(applyEditHistoryMenuLabels([], 'en', { canUndo: true }), false)
  assert.equal(applyEditHistoryMenuLabels([{ command: 'undo', item: { label: 'Undo' } }], 'en', { canUndo: true }), false)
})

test('#macos-native: set-edit-history mutates undo/redo labels without replacing the native menu', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const state = await startDesktopHost(platform)
    try {
      let replacements = 0
      const originalSet = state.electron.Menu.setApplicationMenu
      state.electron.Menu.setApplicationMenu = menu => { replacements++; return originalSet(menu) }
      await state.invoke('set-interface-locale', 'en')
      const allEnabled = Object.fromEntries(editorMenuCommands.map(cmd => [cmd, true]))
      await state.invoke('set-editor-menu-state', { mode: 'figma', enabled: allEnabled })
      const initialMenu = state.menu

      replacements = 0
      assert.deepEqual(await state.invoke('set-edit-history', {
        canUndo: true, canRedo: true, undoLabel: 'Move layer', redoLabel: 'Resize',
      }), { status: 'ok' })
      assert.equal(replacements, 0, `${platform}: edit history must not rebuild the native menu`)
      assert.equal(state.menu, initialMenu)
      assert.equal(indexEditorMenuItems(state.menu).find(entry => entry.command === 'undo').item.label, 'Undo Move layer')
      assert.equal(indexEditorMenuItems(state.menu).find(entry => entry.command === 'redo').item.label, 'Redo Resize')

      // A locale change still rebuilds with the current edit-history labels, and
      // subsequent updates stay in place with the localized prefixes.
      await state.invoke('set-interface-locale', 'zh-CN')
      const localizedMenu = state.menu
      replacements = 0
      assert.deepEqual(await state.invoke('set-edit-history', {
        canUndo: true, canRedo: false, undoLabel: '移动图层',
      }), { status: 'ok' })
      assert.equal(replacements, 0)
      assert.equal(state.menu, localizedMenu)
      assert.equal(indexEditorMenuItems(state.menu).find(entry => entry.command === 'undo').item.label, '撤销 移动图层')
      assert.equal(indexEditorMenuItems(state.menu).find(entry => entry.command === 'redo').item.label, '重做')
    } finally {
      await state.dispose()
    }
  }
})

test('#2815.1: Windows & Linux update disabled state for all indexed selection menu items and Figma Copy as CSS is indexed on all platforms', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const state = await startDesktopHost(platform)
    try {
      await state.invoke('set-interface-locale', 'en')
      const indexed = () => indexEditorMenuItems(state.menu)
      const findItem = cmd => indexed().find(entry => entry.command === cmd)?.item

      // Every Figma editor command (including Copy as CSS!) must be indexed & initially disabled
      const expectedFigmaCommands = [
        'undo', 'redo', 'cut', 'copy', 'copy-as-png', 'copy-as-svg', 'copy-as-css',
        'copy-properties', 'delete', 'group', 'ungroup', 'detach-instance', 'split-vector',
      ]
      for (const cmd of expectedFigmaCommands) {
        const item = findItem(cmd)
        assert.ok(item, `${platform} figma missing indexed item for ${cmd}`)
        assert.equal(item.enabled, false, `${platform} figma ${cmd} must start disabled on empty selection`)
      }

      // Enabling selection commands updates every indexed item on win32/linux/darwin
      const allEnabled = Object.fromEntries(editorMenuCommands.map(cmd => [cmd, true]))
      assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'figma', enabled: allEnabled }), { status: 'ok' })
      for (const cmd of expectedFigmaCommands) {
        assert.equal(findItem(cmd).enabled, true, `${platform} figma ${cmd} should enable when selected`)
      }

      // Disabling Copy as CSS and Group independently updates them
      assert.deepEqual(
        await state.invoke('set-editor-menu-state', {
          mode: 'figma',
          enabled: { ...allEnabled, 'copy-as-css': false, group: false },
        }),
        { status: 'ok' },
      )
      assert.equal(findItem('copy-as-css').enabled, false)
      assert.equal(findItem('group').enabled, false)
      assert.equal(findItem('copy').enabled, true)

      // #3280: Linux native menu navigation must not disable items or rebuild
      // the open menu. Other platforms keep their existing blur policy.
      const focusedMenu = state.menu
      const availabilityBeforeBlur = new Map(expectedFigmaCommands.map(cmd => [cmd, findItem(cmd).enabled]))
      state.window.focused = false
      state.window.emit('blur')
      for (const cmd of expectedFigmaCommands) {
        assert.equal(findItem(cmd).enabled, platform === 'linux' ? availabilityBeforeBlur.get(cmd) : false, `${platform} ${cmd} blur availability`)
      }
      if (platform === 'linux') assert.equal(state.menu, focusedMenu)
      state.window.focused = true
      state.window.emit('focus')
      assert.equal(findItem('copy').enabled, true)
      assert.equal(findItem('copy-as-css').enabled, false)

      // Switching to Sketch on win32/linux also indexes Group/Ungroup and starts them disabled
      assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })
      assert.equal(findItem('group').enabled, false, `${platform} sketch group starts disabled`)
      assert.equal(findItem('ungroup').enabled, false, `${platform} sketch ungroup starts disabled`)
      assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled: allEnabled }), { status: 'ok' })
      assert.equal(findItem('group').enabled, true, `${platform} sketch group enables`)
      assert.equal(findItem('ungroup').enabled, true, `${platform} sketch ungroup enables`)
      if (platform === 'linux') {
        await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled: allEnabled, sketchPathAction: 'close' })
        const focusedSketchMenu = state.menu
        state.window.focused = false
        state.window.emit('blur')
        assert.equal(state.menu, focusedSketchMenu)
        assert.equal(findItem('group').enabled, true)
        state.window.focused = true
        state.window.emit('focus')
      }
    } finally {
      await state.dispose()
    }
  }
})

test('#2815.2: macOS Sketch has zero duplicate Cmd+1/Cmd+2/Cmd+K bindings, required registerAccelerator:false flags, and no illegal Ctrl+Ctrl+R', () => {
  const sketchView = {
    commandBar: 'Mod+K', selection: true, highlight: true, guides: true,
    comments: true, resolved: false, prototyping: false, renameFormat: false,
    grid: false, rulers: false, layout: false, minimap: false,
  }
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const interfaceMode of ['figma', 'sketch']) {
      const sketchMenu = interfaceMode === 'sketch' && platform === 'darwin'
      const figmaMenu = interfaceMode === 'figma'
      const viewMenu = buildViewMenu({
        platform, guiTest: false, captureGuiScreenshot: () => {},
        figmaMenu, sketchMenu, sketchView, figmaPropertyLabels: false, sendCommand: () => {},
      })
      const template = buildApplicationMenuTemplate({
        platform, interfaceMode, interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
        sketchMenu, figmaMenu, sketchView, pendingFiles: [],
        editHistory: { canUndo: false, canRedo: false },
        sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
        sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
        viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
        automationMenu: { label: 'Automation', submenu: [] },
        sendCommand: () => {}, openFromFileMenu: async () => {},
        reportWindowError: () => {}, onCloseWindow: () => {},
      })
      const flat = collectMenuItems(template)

      // No illegal duplicate modifiers anywhere (e.g. Ctrl+Ctrl+R)
      for (const { item, path: menuPath } of flat) {
        if (!item.accelerator) continue
        const expanded = item.accelerator.split('+').map(part =>
          part === 'CmdOrCtrl' ? (platform === 'darwin' ? 'Command' : 'Control') : part === 'Ctrl' ? 'Control' : part,
        )
        assert.equal(new Set(expanded).size, expanded.length, `${platform}/${interfaceMode} illegal modifier in ${menuPath}: ${item.accelerator}`)
      }

      if (platform !== 'darwin') {
        const settings = flat.find(({ path: p }) => p === 'Edit > Settings…')?.item
        assert.ok(settings, `${platform}/${interfaceMode} Edit > Settings… missing`)
        assert.equal(settings.registerAccelerator, false, `${platform}/${interfaceMode} Edit > Settings… must set registerAccelerator:false`)
      }

      if (figmaMenu) {
        for (const label of ['Object > Group', 'Object > Ungroup']) {
          const entry = flat.find(({ path: p }) => p === label)?.item
          assert.ok(entry, `${platform} figma ${label} missing`)
          assert.equal(entry.registerAccelerator, false, `${platform} figma ${label} must set registerAccelerator:false`)
        }
      }

      if (sketchMenu) {
        // View menu: no duplicate ⌘1 or ⌘2
        const viewItems = collectMenuItems(template.find(m => m.label === 'View').submenu, ['View'])
        const byNorm = new Map()
        for (const { item, path: p } of viewItems) {
          if (!item.accelerator) continue
          const norm = normalizeAccelerator(item.accelerator, 'darwin')
          assert.equal(byNorm.has(norm), false, `macOS Sketch View duplicate accelerator ${norm}: ${byNorm.get(norm)} vs ${p}`)
          byNorm.set(norm, p)
        }
        // Global menu: no duplicate ⌘K (File > Command Bar vs Help > Run Command…)
        const cmdK = flat.filter(({ item }) => normalizeAccelerator(item.accelerator, 'darwin') === 'Command+K')
        assert.equal(cmdK.length, 1, `Expected single Command+K binding in macOS Sketch, got ${cmdK.map(x => x.path).join(', ')}`)
        assert.equal(cmdK[0].path, 'File > Command Bar')

        // All 6 Arrange > Align items must set registerAccelerator:false
        const alignItems = flat.filter(({ item, path: p }) =>
          item.type !== 'separator' && p.startsWith('Arrange > Align > ') && !p.includes('Align in Frame'))
        assert.equal(alignItems.length, 6)
        for (const { item, path: p } of alignItems) {
          assert.equal(item.registerAccelerator, false, `${p} must set registerAccelerator:false`)
        }

        // Layer > Transform > Rotate must not use Ctrl+CmdOrCtrl+R
        const rotate = flat.find(({ path: p }) => p === 'Layer > Transform > Rotate')?.item
        assert.ok(rotate)
        assert.equal(rotate.accelerator, 'Control+Command+R')
        assert.equal(rotate.registerAccelerator, false)
      }
    }
  }

  // Also verify buildSketchMenus directly never emits Ctrl+CmdOrCtrl+R
  const sketchDirect = collectMenuItems(buildSketchMenus({
    interfaceLocale: 'en', sketchPrototypeMenu: {}, sendCommand: () => {},
  }))
  for (const { item, path: p } of sketchDirect) {
    assert.notEqual(item.accelerator, 'Ctrl+CmdOrCtrl+R', `${p} must not use Ctrl+CmdOrCtrl+R`)
  }
})

test('#2815.3: workspace-roots.mjs slow-open, timeout-retry, and startup-error dialogs strictly follow English locale', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'futureox-ws-locale-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const profileRoot = path.join(base, 'profile')
  const folder = path.join(base, 'ws')
  await mkdir(folder, { recursive: true })
  const prompts = []
  const responses = []
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }),
    showMessageBox: async options => {
      prompts.push(options)
      return { response: responses.shift() ?? 0 }
    },
  }
  const hasCjk = value => /[\u4e00-\u9fff]/.test(String(value ?? ''))

  // 1. Slow probe dialog (cancel check) in English
  const origSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 15_000 ? 1 : ms, ...args)
  try {
    let releaseProbe
    const roots = new WorkspaceRoots({
      profileRoot,
      dialog,
      locale: () => 'en',
      probe: (_cfg, signal) => new Promise((resolve, reject) => {
        releaseProbe = resolve
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'WORKSPACE_PROBE_CANCELLED' })))
      }),
    })
    await roots.initialize()
    const prepared = await roots.prepare(folder)
    responses.push(1) // Click Cancel check
    await assert.rejects(roots.probeStartup(prepared), { code: 'WORKSPACE_PROBE_CANCELLED' })
    releaseProbe?.()
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].title, 'Opening local workspace')
    assert.deepEqual(prompts[0].buttons, ['Continue', 'Cancel check'])
    assert.equal(hasCjk(JSON.stringify(prompts[0])), false, `English slow dialog leaked CJK: ${JSON.stringify(prompts[0])}`)
  } finally {
    globalThis.setTimeout = origSetTimeout
  }

  // 2. Timeout retry dialog in English
  prompts.length = 0
  const timeoutRoots = new WorkspaceRoots({
    profileRoot,
    dialog,
    locale: () => 'en',
    probe: async () => { throw Object.assign(new Error('timeout'), { code: 'BACKEND_TIMEOUT' }) },
  })
  await timeoutRoots.initialize()
  const preparedTimeout = await timeoutRoots.prepare(folder)
  responses.push(1) // Click Back to chooser
  await assert.rejects(timeoutRoots.probeStartup(preparedTimeout), { code: 'BACKEND_TIMEOUT' })
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].title, 'Workspace check timed out')
  assert.deepEqual(prompts[0].buttons, ['Retry', 'Back to chooser'])
  assert.match(prompts[0].message, /timed out/i)
  assert.equal(hasCjk(JSON.stringify(prompts[0])), false, `English timeout dialog leaked CJK: ${JSON.stringify(prompts[0])}`)

  // 3. Startup error dialog in English
  prompts.length = 0
  const failRoots = new WorkspaceRoots({
    profileRoot: path.join(base, 'profile-fail'),
    dialog,
    locale: () => 'en',
    probe: async () => { throw Object.assign(new Error('corrupt'), { code: 'WORKSPACE_CORRUPT' }) },
  })
  // Choose folder (0) -> fail dialog ok (0) -> quit (2)
  responses.push(0, 0, 2)
  const opened = await failRoots.startup()
  assert.equal(opened, undefined)
  const errorPrompt = prompts.find(p => p.type === 'error')
  assert.ok(errorPrompt, 'expected startup error dialog')
  assert.equal(errorPrompt.title, 'Workspace was not opened')
  assert.deepEqual(errorPrompt.buttons, ['Choose again'])
  assert.match(errorPrompt.message, /database failed/i)
  assert.equal(hasCjk(JSON.stringify(errorPrompt)), false, `English startup error dialog leaked CJK: ${JSON.stringify(errorPrompt)}`)
})

test('#2815.3: main.mjs localizes recovery displayName, local window presence name, local window cap error, and refreshes Windows Jump List on locale switch', async () => {
  const state = await startDesktopHost('win32')
  try {
    state.recoveries.set('snap-1', {
      recoveryId: 'snap-1',
      name: 'LandingPage',
      updatedAt: 100,
      hash: 'h1',
      document: { name: 'LandingPage' },
    })

    // Default locale is zh-CN -> recovery name uses Chinese suffix & presence uses Chinese name
    const zhRecovery = await state.invoke('recovery-read')
    assert.equal(zhRecovery.status, 'ok')
    assert.equal(zhRecovery.displayName, 'LandingPage（已恢复）')

    state.requests.length = 0
    await state.invoke('live-observe', { documentId: 'd1', pageId: 'p1', view: { x: 0, y: 0, zoom: 1 }, cursor: null, selection: [] })
    const zhObserve = state.requests.find(r => r.method === 'workspace.observe')
    assert.match(zhObserve.params.presence.name, /^本机窗口 /)

    // Switch locale to en -> Windows Jump List refreshes immediately in English!
    const jumpBefore = state.userTasksHistory.length
    assert.deepEqual(await state.invoke('set-interface-locale', 'en'), { status: 'ok' })
    assert.equal(state.userTasksHistory.length, jumpBefore + 1, 'set-interface-locale must call refreshWindowsJumpList on win32')
    const enTasks = state.userTasksHistory.at(-1)
    assert.ok(Array.isArray(enTasks) && enTasks.length > 0)
    assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(enTasks)), false, `English Jump List leaked CJK: ${JSON.stringify(enTasks)}`)

    // Recovery displayName & presence name now use English
    const enRecovery = await state.invoke('recovery-read')
    assert.equal(enRecovery.status, 'ok')
    assert.equal(enRecovery.displayName, 'LandingPage (Recovered)')

    state.requests.length = 0
    await state.invoke('live-observe', { documentId: 'd1', pageId: 'p1', view: { x: 0, y: 0, zoom: 1 }, cursor: null, selection: [] })
    const enObserve = state.requests.find(r => r.method === 'workspace.observe')
    assert.match(enObserve.params.presence.name, /^Local window /)

    // Exceeding 8 peer windows returns localized English error in en mode
    const validDocId = '01234567-89ab-4cde-8f01-23456789abcd'
    for (let i = 0; i < 8; i++) {
      const opened = await state.invoke('live-new-window', { id: validDocId })
      assert.equal(opened.status, 'ok')
    }
    const enCap = await state.invoke('live-new-window', { id: validDocId })
    assert.equal(enCap.status, 'error')
    assert.match(enCap.message, /Close unused local windows/i)

    // Switching back to zh-CN refreshes Windows Jump List in Chinese & localizes peer cap error
    const jumpBeforeZh = state.userTasksHistory.length
    assert.deepEqual(await state.invoke('set-interface-locale', 'zh-CN'), { status: 'ok' })
    assert.equal(state.userTasksHistory.length, jumpBeforeZh + 1)
    const zhTasks = state.userTasksHistory.at(-1)
    assert.ok(/[\u4e00-\u9fff]/.test(JSON.stringify(zhTasks)), 'Chinese Jump List should contain localized Chinese labels')

    const zhCap = await state.invoke('live-new-window', { id: validDocId })
    assert.equal(zhCap.status, 'error')
    assert.match(zhCap.message, /请先关闭不再使用的本机窗口/)
  } finally {
    await state.dispose()
  }
})
