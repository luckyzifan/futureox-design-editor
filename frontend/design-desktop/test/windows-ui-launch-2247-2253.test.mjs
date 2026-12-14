// Parameterized cross-platform unit tests for Windows UI & launch fixes (#2247–#2250, #2252, #2253).
// Note: exercises real host modules on the local Node runtime with parameterized platform/app stubs
// (not native Windows 11 GUI acceptance).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { registerAutomationBridge } from '../src/automation-bridge.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import {
  desktopText,
  detectSystemLocale,
  readInterfaceLocale,
  resolveSystemLocale,
  writeInterfaceLocale,
} from '../src/native-locale.mjs'
import { RecentDocumentsStore, recentMenuItemLabel } from '../src/recent-documents.mjs'
import { SketchSessionHost } from '../src/sketch-session.mjs'
import { WorkspaceRoots, workspaceRootError } from '../src/workspace-roots.mjs'
import { readCanvasDocumentIdentity } from '../scripts/lib/document-identity.mjs'

async function startDesktopHost({
  platform = 'win32',
  appLocale = 'zh-CN',
  preferredLanguages,
  savedLocale,
  savedWindow,
  systemRecent = [],
  displays,
} = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-win-ui-2247-')))
  const key = `__fxWinUi_${randomUUID()}`
  if (savedLocale) await writeInterfaceLocale(path.join(root, 'interface-locale-v1.json'), savedLocale)
  if (savedWindow) await writeFile(path.join(root, 'window-state-v1.json'), JSON.stringify(savedWindow))
  const state = {
    root,
    platform,
    handlers: new Map(),
    listeners: new Map(),
    sent: [],
    windows: [],
    recentAdded: [],
    recentCleared: 0,
    systemRecent: [...systemRecent],
    userTasks: [],
    prompts: [],
    quitCalls: 0,
    displays: displays ?? [{ id: 1, workArea: { x: 0, y: 0, width: 1728, height: 1092 } }],
    messages: [{ response: 1 }],
  }
  let ready
  const loaded = new Promise(resolve => { ready = resolve })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: { appendSwitch() {}, getSwitchValue: () => '' },
    getGPUFeatureStatus: () => ({}),
    setActivationPolicy() {},
    setName() {},
    setAppUserModelId() {},
    setUserTasks(tasks) { state.userTasks = tasks },
    setPath() {},
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => root,
    getAppPath: () => root,
    getLocale: () => appLocale,
    getPreferredSystemLanguages: () => preferredLanguages ?? (appLocale ? [appLocale] : []),
    addRecentDocument(value) { state.recentAdded.push(value) },
    getRecentDocuments: () => [...state.systemRecent],
    clearRecentDocuments() { state.recentCleared += 1; state.systemRecent = [] },
    quit() { state.quitCalls++ },
    relaunch() {},
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.minimum = [options.minWidth, options.minHeight]
      this.webContents = new EventEmitter()
      Object.assign(this.webContents, {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setZoomFactor() {},
        setIgnoreMenuShortcuts() {},
        send(...args) { state.sent.push(args) },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() { return Boolean(this.destroyed) }
    isFocused() { return true }
    isVisible() { return true }
    getBounds() { return this.bounds }
    setTitle(value) { this.title = value }
    setDocumentEdited() {}
    setBackgroundColor() {}
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return this.minimum }
    setMinimumSize(w, h) { this.minimum = [w, h] }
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
  Object.assign(screen, {
    getAllDisplays: () => state.displays,
    getPrimaryDisplay: () => state.displays[0],
    getDisplayMatching: () => state.displays[0],
  })
  state.electron = {
    app,
    screen,
    BrowserWindow: Window,
    dialog: {
      async showOpenDialog() { return { canceled: true, filePaths: [] } },
      async showSaveDialog() { return { canceled: true } },
      async showMessageBox(_win, prompt = _win) {
        state.prompts.push(prompt)
        return state.messages.shift() || { response: prompt?.cancelId ?? 1 }
      },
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
    shell: { showItemInFolder() {}, openExternal: async () => {} },
    utilityProcess: {},
  }
  state.Sidecar = class {
    async stop() { return true }
    async request(method, params = {}) {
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
      if (method === 'open') return { path: params.path, hash: 'h1', document: { id: 'doc-1', name: 'Test', pages: [], nodes: {} } }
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
    /import \{ app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell(?:, utilityProcess)? \} from 'electron'/,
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

function collectMenuItems(items, out = []) {
  for (const item of items ?? []) {
    out.push(item)
    if (Array.isArray(item.submenu)) collectMenuItems(item.submenu, out)
  }
  return out
}

test('#2247: second-instance argv opens .fig and .sketch through pending native queue with path & file validation', async () => {
  const state = await startDesktopHost({ platform: 'win32', appLocale: 'en-US' })
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-win-ui-2247-files-')))
  try {
    const figFile = path.join(outside, 'OpenFigs.fig')
    const sketchFile = path.join(outside, 'Canvas.SKETCH')
    const missingFile = path.join(outside, 'missing.fig')
    await writeFile(figFile, Buffer.from('fig-bytes'))
    await writeFile(sketchFile, Buffer.from('sketch-bytes'))

    state.sent = []
    state.electron.app.emit('second-instance', {}, [
      'futureox-design.exe',
      '--flag',
      'relative.fig',
      '/tmp/notes.txt',
      `${outside}/bad\0.fig`,
      missingFile,
      figFile,
      sketchFile,
    ])

    // .fd open-pending leaves non-.fd import items for open-pending-import.
    assert.deepEqual(await state.invoke('open-pending'), { status: 'cancelled' })

    // Missing file fails cleanly and pops itself without blocking valid files.
    const missingResult = await state.invoke('open-pending-import')
    assert.equal(missingResult.status, 'error')
    assert.equal(missingResult.code, 'NOT_FOUND')

    const first = await state.invoke('open-pending-import')
    assert.equal(first.status, 'ok')
    assert.equal(first.kind, 'import')
    assert.equal(first.displayName, 'OpenFigs.fig')
    assert.equal(Buffer.from(first.bytes).toString('utf8'), 'fig-bytes')
    assert.equal(first.pendingCount, 1)

    const second = await state.invoke('open-pending-import')
    assert.equal(second.status, 'ok')
    assert.equal(second.kind, 'import')
    assert.equal(second.displayName, 'Canvas.SKETCH')
    assert.equal(Buffer.from(second.bytes).toString('utf8'), 'sketch-bytes')
    assert.equal(second.pendingCount, 0)

    assert.deepEqual(await state.invoke('open-pending-import'), { status: 'cancelled' })
    assert.deepEqual(state.recentAdded, [figFile, sketchFile])
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('#2248: Sketch native menu structure is enabled on win32 and darwin with platform-valid accelerators', async () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const state = await startDesktopHost({ platform, appLocale: 'en-US' })
    try {
      assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })
      const topLabels = state.menu.map(item => item.label).filter(Boolean)
      const expectedTop = platform === 'darwin'
        ? ['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Automation', 'Window', 'Help']
        : ['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Automation', 'Help']
      assert.deepEqual(topLabels, expectedTop, `${platform} Sketch top-level menus`)

      const top = label => state.menu.find(item => item.label === label)
      const fileLabels = top('File').submenu.map(item => item.label).filter(Boolean)
      assert.ok(fileLabels.includes('Document Settings…'), `${platform} Document Settings`)
      assert.ok(fileLabels.includes('Open Workspace Document…'), `${platform} Open Workspace Document`)

      const editLabels = top('Edit').submenu.map(item => item.label).filter(Boolean)
      assert.ok(editLabels.includes('Select'), `${platform} Edit > Select`)
      assert.ok(editLabels.includes('Rename'), `${platform} Edit > Rename`)
      const selectSub = top('Edit').submenu.find(item => item.label === 'Select').submenu
      assert.ok(selectSub.some(item => item.label === 'Find Layer'), `${platform} Find Layer`)

      const viewLabels = top('View').submenu.map(item => item.label).filter(Boolean)
      for (const expected of ['Canvas', 'Assets', 'Sidebar', 'Comments', 'Fit Canvas', 'Zoom to Selection', 'Show/Hide Inspector']) {
        assert.ok(viewLabels.includes(expected), `${platform} View > ${expected}`)
      }

      const layerSub = top('Layer').submenu
      const createComp = layerSub.find(item => item.label === 'Create Component')
      assert.equal(createComp.accelerator, platform === 'darwin' ? 'CmdOrCtrl+Y' : 'CmdOrCtrl+Alt+K')

      const allItems = collectMenuItems(state.menu)
      if (platform !== 'darwin') {
        const commandAccelerators = allItems
          .map(item => item.accelerator)
          .filter(acc => typeof acc === 'string' && /\bCommand\b/.test(acc))
        assert.deepEqual(commandAccelerators, [], `${platform} must never emit macOS-only Command accelerators`)
      }
    } finally {
      await state.dispose()
    }
  }
})

test('#2249: win32 and linux use Sketch 800 / Figma 860 minWidth (clamped to workArea) and remember width per layout', async () => {
  for (const platform of ['win32', 'linux']) {
    const state = await startDesktopHost({
      platform,
      appLocale: 'en-US',
      displays: [{ id: 1, workArea: { x: 0, y: 0, width: 910, height: 512 } }],
      savedWindow: {
        version: 1,
        bounds: { x: 0, y: 0, width: 880, height: 512 },
        layout: 'figma',
        layoutWidths: { figma: 880, sketch: 820 },
      },
    })
    try {
      assert.deepEqual(state.window.getMinimumSize(), [860, 512], `${platform} Figma min size clamped to 910x512 DIP`)
      assert.equal(state.window.getNormalBounds().width, 880)

      await state.invoke('set-interface-mode', 'sketch')
      assert.deepEqual(state.window.getMinimumSize(), [800, 512], `${platform} Sketch lowers minWidth to 800`)
      assert.equal(state.window.getNormalBounds().width, 820, `${platform} restores remembered Sketch width`)

      state.window.setBounds({ x: 0, y: 0, width: 845, height: 512 })
      await state.invoke('set-interface-mode', 'figma')
      assert.deepEqual(state.window.getMinimumSize(), [860, 512], `${platform} Figma restores 860 minWidth`)
      assert.equal(state.window.getNormalBounds().width, 880, `${platform} restores remembered Figma width`)
    } finally {
      await state.dispose()
    }
  }
})

test('#2250: system locale fallback (en-US, de-DE, zh-CN), authoritative saved preference, localized dialogs, and zero Finder on win32/linux', async () => {
  assert.equal(resolveSystemLocale('en-US'), 'en')
  assert.equal(resolveSystemLocale('de-DE'), 'en')
  assert.equal(resolveSystemLocale('zh-CN'), 'zh-CN')
  assert.equal(resolveSystemLocale('zh-TW'), 'zh-CN')
  assert.equal(resolveSystemLocale(''), 'zh-CN')
  assert.equal(detectSystemLocale({ getLocale: () => '', getPreferredSystemLanguages: () => ['de-DE'] }), 'en')

  // Unsaved locale derives from app.getLocale().
  for (const [appLocale, expectedFileMenu, expectedWorkspaceTitle] of [
    ['en-US', 'File', 'Choose local workspace'],
    ['de-DE', 'File', 'Choose local workspace'],
    ['zh-CN', '文件', '选择本地工作区'],
  ]) {
    const state = await startDesktopHost({ platform: 'win32', appLocale })
    try {
      assert.ok(state.menu.some(item => item.label === expectedFileMenu), `appLocale=${appLocale}`)
      assert.ok(!state.window.options.webPreferences.additionalArguments.some(arg => arg.startsWith('--core-interface-locale=')))
      assert.equal(state.prompts[0].title, expectedWorkspaceTitle, `workspace startup title for ${appLocale}`)
      const expectedJumpTitle = expectedFileMenu === 'File' ? 'New Design' : '新建设计'
      assert.equal(state.userTasks[0]?.title, expectedJumpTitle, `Jump List title for ${appLocale}`)
    } finally {
      await state.dispose()
    }
  }

  // Explicit saved user preference overrides app.getLocale().
  const prefState = await startDesktopHost({ platform: 'win32', appLocale: 'en-US', savedLocale: 'zh-CN' })
  try {
    assert.ok(prefState.menu.some(item => item.label === '文件'))
    assert.ok(prefState.window.options.webPreferences.additionalArguments.includes('--core-interface-locale=zh-CN'))
    assert.equal(prefState.prompts[0].title, '选择本地工作区')
    assert.deepEqual(await prefState.invoke('set-interface-locale', 'en'), { status: 'ok' })
    assert.ok(prefState.menu.some(item => item.label === 'File'))
    assert.equal(await readInterfaceLocale(path.join(prefState.root, 'interface-locale-v1.json')), 'en')
  } finally {
    await prefState.dispose()
  }

  const freshLinux = await startDesktopHost({ platform: 'linux', appLocale: 'en-US' })
  try {
    assert.equal(freshLinux.menu[0].label, 'File')
    assert.equal((await freshLinux.invoke('renderer-ready', 'zh-CN')).status, 'ok')
    assert.equal(freshLinux.menu[0].label, '文件')
    assert.equal(await readInterfaceLocale(path.join(freshLinux.root, 'interface-locale-v1.json')), null)
    assert.equal((await freshLinux.invoke('renderer-ready', 'de')).status, 'error')
    assert.equal(freshLinux.menu[0].label, '文件')
  } finally {
    await freshLinux.dispose()
  }

  // Zero "Finder" wording anywhere on win32 or linux (even when pending file item is visible).
  for (const platform of ['win32', 'linux', 'darwin']) {
    const state = await startDesktopHost({ platform, appLocale: 'en-US' })
    try {
      const pendingPath = platform === 'win32' ? 'C:\\work\\sample.fd' : '/tmp/sample.fd'
      state.electron.app.emit('open-file', { preventDefault() {} }, pendingPath)
      for (const locale of ['en', 'zh-CN']) {
        await state.invoke('set-interface-locale', locale)
        const labels = collectMenuItems(state.menu).map(item => item.label).filter(Boolean)
        if (platform !== 'darwin') {
          assert.equal(labels.some(label => /Finder/i.test(label)), false, `${platform}/${locale} must never mention Finder`)
        }
        const expectedPending = platform === 'win32'
          ? (locale === 'en' ? 'Open Pending Explorer File' : '打开等待中的文件资源管理器文件')
          : platform === 'linux'
            ? (locale === 'en' ? 'Open Pending File Manager File' : '打开等待中的文件管理器文件')
            : (locale === 'en' ? 'Open Pending Finder File' : '打开等待中的访达文件')
        assert.ok(labels.includes(expectedPending), `${platform}/${locale} includes ${expectedPending}`)
      }
    } finally {
      await state.dispose()
    }
  }

  // Localized native dialogs in sketch-session, workspace-roots, large-document, and automation-bridge.
  let locale = 'en'
  const captured = []
  const fakeDialog = {
    async showOpenDialog(_w, opts = _w) { captured.push(opts); return { canceled: true, filePaths: [] } },
    async showSaveDialog(_w, opts = _w) { captured.push(opts); return { canceled: true } },
    async showMessageBox(_w, opts = _w) { captured.push(opts); return { response: 0 } },
  }
  const fakeWindow = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send() {} } }
  const sketchHost = new SketchSessionHost(async () => ({}), fakeDialog, () => fakeWindow, () => locale)
  await sketchHost.open()
  assert.equal(captured.at(-1).title, desktopText.en.sketchSessionOpenTitle)
  locale = 'zh-CN'
  await sketchHost.open()
  assert.equal(captured.at(-1).title, desktopText['zh-CN'].sketchSessionOpenTitle)

  const largeHost = new LargeDocumentHost(async () => ({}), fakeDialog, () => fakeWindow, () => {}, () => locale)
  await largeHost.open()
  assert.equal(captured.at(-1).title, desktopText['zh-CN'].largeDocOpenTitle)
  locale = 'en'
  await largeHost.open()
  assert.equal(captured.at(-1).title, desktopText.en.largeDocOpenTitle)

  assert.equal(workspaceRootError({ code: 'WORKSPACE_ROOT_PEERS' }, 'en').message, desktopText.en.workspaceErrorPeers)
  assert.equal(workspaceRootError({ code: 'WORKSPACE_ROOT_PEERS' }, 'zh-CN').message, desktopText['zh-CN'].workspaceErrorPeers)

  const tmpRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-ws-locale-')))
  try {
    const roots = new WorkspaceRoots({ profileRoot: tmpRoot, dialog: fakeDialog, getLocale: () => 'en' })
    await roots.chooseDirectory()
    assert.equal(captured.at(-1).title, desktopText.en.workspaceChooseDirTitle)
    assert.equal(captured.at(-1).buttonLabel, desktopText.en.workspaceUseThis)
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }

  const handlers = new Map()
  const automation = registerAutomationBridge({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    getWindow: () => fakeWindow,
    assertSender() {},
    dialog: fakeDialog,
    clipboard: { writeText() {} },
    getLocale: () => locale,
  })
  handlers.get('design-desktop:automation-register')({}, { documentId: 'doc-1', name: 'Demo', session: 1, methods: [] })
  locale = 'zh-CN'
  await handlers.get('design-desktop:automation-enable')({}, { scope: 'read' })
  assert.equal(captured.at(-1).title, desktopText['zh-CN'].automationDesignTitle)
  assert.equal(captured.at(-1).buttons[1], desktopText['zh-CN'].automationEnableButton)
  locale = 'en'
  await handlers.get('design-desktop:automation-enable')({}, { scope: 'read' })
  assert.equal(captured.at(-1).title, desktopText.en.automationDesignTitle)
  assert.equal(captured.at(-1).buttons[1], desktopText.en.automationEnableButton)
  await automation.close()
})

test('#2252: win32 and linux expose in-app Open Recent submenu with safe reopen and Clear Recent Documents', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fx-recent-store-'))
  try {
    const storeFile = path.join(dir, 'recent-documents-v1.json')
    const store = new RecentDocumentsStore({
      filePath: storeFile,
      platform: 'win32',
      getSystemRecent: () => ['D:\\sys\\from-jump.fig', 'relative.fig', 'D:\\sys\\bad.txt'],
    })
    await store.load()
    assert.deepEqual(store.list(), ['D:\\sys\\from-jump.fig'])
    assert.equal(store.add('relative.fd'), false)
    assert.equal(store.add('D:\\work\\bad\0.fd'), false)
    assert.equal(store.add('D:\\work\\a.fig'), true)
    assert.equal(store.add('d:\\work\\a.fig'), true)
    assert.equal(store.add('D:\\other\\a.fig'), true)
    await store.flush()
    assert.deepEqual(store.list(), ['D:\\other\\a.fig', 'd:\\work\\a.fig', 'D:\\sys\\from-jump.fig'])
    assert.equal(recentMenuItemLabel('D:\\other\\a.fig', store.list(), 'win32'), 'a.fig (other)')
    assert.equal(recentMenuItemLabel('D:\\sys\\from-jump.fig', store.list(), 'win32'), 'from-jump.fig')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }

  for (const platform of ['win32', 'linux']) {
    const seeded = platform === 'win32' ? 'D:\\designs\\File.fig' : '/tmp/File.fig'
    const state = await startDesktopHost({ platform, appLocale: 'en-US', systemRecent: [seeded] })
    try {
      const fileSub = () => state.menu.find(item => item.label === 'File' || item.label === '文件').submenu
      const recentSub = () => fileSub().find(item => item.label === 'Open Recent' || item.label === '最近打开').submenu

      // Authored filename "File.fig" is preserved even in zh-CN.
      assert.equal(recentSub()[0].label, 'File.fig')
      await state.invoke('set-interface-locale', 'zh-CN')
      assert.equal(recentSub()[0].label, 'File.fig')
      assert.ok(recentSub().some(item => item.label === '清除最近记录' && item.enabled !== false))

      // Clicking a recent item enqueues it safely and sends openPending.
      state.sent = []
      recentSub()[0].click()
      await new Promise(resolve => setImmediate(resolve))
      assert.ok(state.sent.some(([, cmd]) => cmd === 'openPending'))

      // Clicking Clear Recent Documents clears app & tracked recents.
      recentSub().find(item => item.label === '清除最近记录').click()
      assert.equal(state.recentCleared, 1)
      assert.equal(recentSub()[0].label, '无最近打开的文档')
      assert.equal(recentSub()[0].enabled, false)
      assert.equal(recentSub().find(item => item.label === '清除最近记录').enabled, false)
    } finally {
      await state.dispose()
    }
  }
})

test('Windows recents merge drive and UNC separator variants without changing the path used to reopen', async () => {
  const drivePath = 'D:/designs/Mockup.FD'
  const networkPath = '\\\\Studio\\Work\\reviews\\mockup.fd'
  const fromSystem = ['d:\\DESIGNS\\mockup.fd', '//studio/work/REVIEWS/MOCKUP.FD']
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fx-recent-path-variants-'))
  try {
    const filePath = path.join(dir, 'recents.json')
    const options = { filePath, platform: 'win32', getSystemRecent: () => fromSystem }
    const store = new RecentDocumentsStore(options)
    await store.load()
    store.add(drivePath)
    store.add(networkPath)
    await store.flush()
    const reopened = new RecentDocumentsStore(options)
    assert.deepEqual(await reopened.load(), [networkPath, drivePath])
    assert.equal(recentMenuItemLabel(drivePath, reopened.list(), 'win32'), 'Mockup.FD (designs)')
    assert.equal(recentMenuItemLabel(networkPath, reopened.list(), 'win32'), 'mockup.fd (reviews)')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recent labels distinguish matching parent names and keep Linux names case-sensitive', async () => {
  const windows = ['C:\\first\\Designs\\Mockup.FD', 'D:\\second\\designs\\mockup.fd', 'C:\\Mockup.fd']
  assert.equal(recentMenuItemLabel(windows[0], windows, 'win32'), 'Mockup.FD (C:\\first\\Designs)')
  assert.equal(recentMenuItemLabel(windows[1], windows, 'win32'), 'mockup.fd (D:\\second\\designs)')
  assert.equal(recentMenuItemLabel(windows[2], windows, 'win32'), 'Mockup.fd (C:\\)')
  const linux = ['/first/Mockup.FD', '/second/mockup.fd']
  const store = new RecentDocumentsStore({ platform: 'linux', getSystemRecent: () => linux })
  assert.deepEqual(await store.load(), linux)
  assert.equal(recentMenuItemLabel(linux[0], linux, 'linux'), 'Mockup.FD')
  assert.equal(recentMenuItemLabel(linux[1], linux, 'linux'), 'mockup.fd')
})

test('#2253: check-startup-formats reads stable canvas DOM/workspace identity without touching __reactFiber$', async () => {
  const scriptSource = await readFile(new URL('../scripts/check-startup-formats.mjs', import.meta.url), 'utf8')
  const helperSource = await readFile(new URL('../scripts/lib/document-identity.mjs', import.meta.url), 'utf8')
  assert.equal(scriptSource.includes('__reactFiber'), false, 'check-startup-formats.mjs must not touch __reactFiber$')
  assert.equal(helperSource.includes('__reactFiber'), false, 'document-identity.mjs must not touch __reactFiber$')

  // Absent canvas (Local Home) returns null cleanly.
  assert.equal(await readCanvasDocumentIdentity(null), null)
  assert.equal(await readCanvasDocumentIdentity({ dataset: {} }), null)

  // Stable DOM data attributes work with zero React internals present.
  const canvas = {
    dataset: {
      documentId: 'doc-alpha',
      documentName: 'Marketing Deck',
      documentNodes: '42',
      documentPages: '3',
    },
  }
  const summary = await readCanvasDocumentIdentity(canvas)
  assert.deepEqual(summary, { id: 'doc-alpha', name: 'Marketing Deck', nodes: 42, pages: 3 })

  // Fingerprint computes deterministic SHA-256 ignoring doc.id across independent imports.
  const payloadA = JSON.stringify({ id: 'doc-alpha', name: 'Marketing Deck', pages: [{ id: 'p1' }], nodes: { n1: { kind: 'frame' } } })
  const payloadB = JSON.stringify({ id: 'doc-beta', name: 'Marketing Deck', pages: [{ id: 'p1' }], nodes: { n1: { kind: 'frame' } } })
  const fpA = await readCanvasDocumentIdentity(canvas, {
    fingerprint: true,
    openWorkspaceDocument: async ({ id }) => {
      assert.equal(id, 'doc-alpha')
      return { status: 'ok', documentJson: payloadA }
    },
  })
  const fpB = await readCanvasDocumentIdentity({
    dataset: { ...canvas.dataset, documentId: 'doc-beta' },
  }, {
    fingerprint: true,
    openWorkspaceDocument: async ({ id }) => {
      assert.equal(id, 'doc-beta')
      return { status: 'ok', documentJson: payloadB }
    },
  })
  assert.match(fpA.digest, /^[0-9a-f]{64}$/)
  assert.equal(fpA.digest, fpB.digest)

  // Fails closed if workspace document is unavailable.
  await assert.rejects(
    readCanvasDocumentIdentity(canvas, {
      fingerprint: true,
      openWorkspaceDocument: async () => ({ status: 'error', code: 'NOT_FOUND', message: 'missing' }),
    }),
    /unavailable/,
  )
})
