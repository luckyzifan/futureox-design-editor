import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { mkdtemp, mkdir, rm, stat, symlink, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { configureHostErrorLog, HOST_ERROR_LOG_FILENAME } from '../src/host-error-log.mjs'
import { removeLocalPluginFolder } from '../src/plugin-package.mjs'
import { createPluginRuntimeNetwork, createPluginUiNetwork, hasWildcardAllowedDomain } from '../src/plugin-ui-network.mjs'
import { createPluginUiHost } from '../src/plugin-ui.mjs'
import { resultError } from '../src/security.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')

async function writeLocalPlugin(folder, manifest, files = { 'code.js': 'figma.closePlugin()' }) {
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(folder, ...rel.split('/'))
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content)
  }
}

function makeMockDesktopEnv(root, { storageStore = new Map(), storageFailure = () => false } = {}) {
  const handlers = new Map()
  const sentToMain = []
  let menuRebuilds = 0
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel, value) => sentToMain.push([channel, value]) },
  }
  const desktopHost = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: () => {},
        })
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
      close() { this.destroyed = true; this.emit('closed') }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: { on() {}, handle() {} },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setDevicePermissionHandler() {},
          webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        }
      },
    },
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({
      request: async (method, params) => {
        if (storageFailure(method, params)) throw new Error('synthetic storage outage, private plugin contents')
        const scope = params.scope
        if (!storageStore.has(scope)) storageStore.set(scope, new Map())
        const bucket = storageStore.get(scope)
        const op = params.operation
        if (method === 'plugin.storage.read' && op.kind === 'keys') return [...bucket.keys()]
        if (method === 'plugin.storage.read' && op.kind === 'get') return bucket.get(op.key) ?? null
        if (method === 'plugin.storage.write' && op.kind === 'set') { bucket.set(op.key, op.value); return true }
        if (method === 'plugin.storage.write' && op.kind === 'delete') { bucket.delete(op.key); return true }
        return null
      },
    }),
    getWindow: () => win,
    getInterfaceLocale: () => 'en',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => { menuRebuilds += 1 },
    sendCommand: () => {},
  })
  return { handlers, desktopHost, sentToMain, getMenuRebuilds: () => menuRebuilds }
}

test('#5016 wildcard allowedDomains ["*"] fails closed with structured reason and content-free bilingual diagnostic', async () => {
  assert.equal(hasWildcardAllowedDomain(['*']), true)
  assert.equal(hasWildcardAllowedDomain([' * ']), true)
  assert.equal(hasWildcardAllowedDomain(['https://example.com']), false)

  let socketsOpened = 0
  const uiNet = createPluginUiNetwork(['*'], {
    lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    request: () => { socketsOpened += 1; throw new Error('must never open socket') },
  })
  const targetUrl = 'https://cors-anywhere.herokuapp.com/example.com?secret=token'
  await assert.rejects(
    () => uiNet.fetch({ url: targetUrl, method: 'GET', accept: '*/*' }),
    error => {
      assert.equal(error.code, 'PLUGIN_NETWORK_DENIED')
      assert.equal(error.reason, 'wildcard-unsupported')
      assert.match(error.message, /outside its network permissions/)
      assert.match(error.message, /wildcard allowedDomains \["\*"\]/)
      assert.equal(error.message.includes('cors-anywhere'), false, 'must stay content-free')
      assert.equal(error.message.includes('secret'), false, 'must stay content-free')
      return true
    },
  )
  // IP literal still fails closed with standard denial (never widens policy)
  await assert.rejects(
    () => uiNet.fetch({ url: 'https://1.1.1.1/', method: 'GET', accept: '*/*' }),
    error => error.code === 'PLUGIN_NETWORK_DENIED' && error.reason === undefined && /network permissions/.test(error.message),
  )
  assert.equal(socketsOpened, 0)
  uiNet.close()

  // Runtime fetch broker also reports structured wildcard-unsupported error and localizes cleanly in ZH/EN.
  const runtimeNet = createPluginRuntimeNetwork({
    lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    request: () => { throw new Error('must never open socket') },
  })
  let caught
  try {
    await runtimeNet.fetch({ url: targetUrl, method: 'GET' }, ['*'])
  } catch (error) {
    caught = error
  }
  assert.equal(caught?.code, 'PLUGIN_NETWORK_DENIED')
  assert.equal(caught?.reason, 'wildcard-unsupported')
  const enMsg = resultError(caught, 'en')
  const zhMsg = resultError(caught, 'zh-CN')
  assert.equal(enMsg.code, 'PLUGIN_NETWORK_DENIED')
  assert.match(enMsg.message, /wildcard.*allowedDomains.*"\*"/i)
  assert.match(zhMsg.message, /通配.*allowedDomains.*"\*"/)
  assert.equal(enMsg.message.includes('cors-anywhere'), false)
  assert.equal(zhMsg.message.includes('cors-anywhere'), false)
})

test('#5016 plugin-ui host emits content-free network-wildcard-unsupported notice at runtime and plugins-ui-open reports warning', async () => {
  const sentToMain = []
  const sentToPluginUi = []
  let fetchHandler
  let beforeRequest
  let uiWin
  const uiHost = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: (channel, value) => sentToPluginUi.push([channel, value]),
        })
        uiWin = this
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
      close() { this.destroyed = true; this.emit('closed') }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: { onBeforeRequest: fn => { beforeRequest = fn } },
        }
      },
    },
    ipcMain: {
      on() {},
      handle(channel, fn) { if (channel === 'design-desktop:plugin-ui-fetch') fetchHandler = fn },
    },
    preloadPath: '/plugin-ui-preload.cjs',
    getLocale: () => 'zh-CN',
    send: (channel, value) => sentToMain.push([channel, value]),
  })

  await uiHost.open({ html: '<p>Metacards</p>', title: 'Metacards', allowedDomains: ['*'] })
  const res = await fetchHandler(
    { sender: uiWin.webContents, senderFrame: uiWin.webContents.mainFrame },
    { url: 'https://cors-anywhere.herokuapp.com/example.com', method: 'GET', accept: '*/*' },
  )
  assert.equal(res.ok, false)
  assert.match(res.error, /wildcard allowedDomains \["\*"\]/)
  assert.deepEqual(sentToMain, [['design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported' }]])
  assert.deepEqual(sentToPluginUi, [['design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported', locale: 'zh-CN' }]])

  // Raw blocked subresource under wildcard manifest also triggers wildcard notice (deduplicated per window)
  let decision
  beforeRequest({ url: 'https://cors-anywhere.herokuapp.com/asset.js', resourceType: 'script' }, v => { decision = v })
  assert.deepEqual(decision, { cancel: true })
  assert.equal(sentToMain.length, 1)
  uiHost.close()

  // IPC plugins-ui-open surfaces content-free warning token when manifest declares ["*"].
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-wildcard-ipc-'))
  try {
    await writeLocalPlugin(path.join(root, 'plugins', 'metacards'), {
      name: 'Metacards', id: 'local.metacards', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      networkAccess: { allowedDomains: ['*'] },
    }, { 'code.js': 'figma.closePlugin()', 'ui.html': '<p>UI</p>' })
    const { handlers, desktopHost } = makeMockDesktopEnv(root)
    const listed = await handlers.get('plugins-list')(undefined)
    const grant = listed.plugins[0].grant
    const opened = await handlers.get('plugins-ui-open')({ html: '<p>UI</p>', visible: false, grant })
    assert.deepEqual(opened, { status: 'ok', warning: 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED' })
    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#5018 plugins-remove deletes installed folder, purges storage, and fails closed when running or invalid', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-remove-plugin-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'futureox-remove-outside-'))
  const storageStore = new Map()
  try {
    const pluginsDir = path.join(root, 'plugins')
    const pluginFolder = path.join(pluginsDir, 'component-page')
    await writeLocalPlugin(pluginFolder, {
      name: 'Component Page', id: 'local.component-page', api: '1.0.0', main: 'code.js', ui: 'ui.html',
    }, { 'code.js': 'figma.closePlugin()', 'ui.html': '<p>UI</p>' })
    const { handlers, desktopHost, sentToMain } = makeMockDesktopEnv(root, { storageStore })

    const listed = await handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 1)
    const grant = listed.plugins[0].grant

    // Write one storage entry for this plugin and keep lease active -> remove MUST fail closed as BUSY.
    const begun = await handlers.get('plugins-storage-begin')({ source: { folderGrant: grant } })
    assert.equal(begun.status, 'ok')
    await handlers.get('plugins-storage-call')({
      token: begun.token,
      operation: { kind: 'set', key: '006b', value: { kind: 'json', json: '"saved"' } },
    })
    await assert.rejects(
      () => handlers.get('plugins-remove')({ grant }),
      error => error.code === 'PLUGIN_REMOVE_BUSY',
    )
    await handlers.get('plugins-storage-end')({ token: begun.token })

    // Open UI window for this plugin -> remove MUST also fail closed as BUSY while UI is open.
    await handlers.get('plugins-ui-open')({ html: '<p>UI</p>', visible: false, grant })
    await assert.rejects(
      () => handlers.get('plugins-remove')({ grant }),
      error => error.code === 'PLUGIN_REMOVE_BUSY',
    )
    await handlers.get('plugins-ui-close')(undefined)

    // Malformed / unknown grant fails closed without touching files.
    await assert.rejects(
      () => handlers.get('plugins-remove')({ grant: '../component-page' }),
      error => error.code === 'PLUGIN_REMOVE_INVALID',
    )
    await assert.rejects(
      () => handlers.get('plugins-remove')({ grant: '00000000-0000-4000-8000-000000000099' }),
      error => error.code === 'PLUGIN_REMOVE_NOT_FOUND',
    )

    // Outside directory and symlink targets MUST fail closed in removeLocalPluginFolder.
    await writeLocalPlugin(path.join(outside, 'innocent'), {
      name: 'Innocent', id: 'outside.innocent', api: '1.0.0', main: 'code.js',
    })
    await assert.rejects(
      () => removeLocalPluginFolder(path.join(outside, 'innocent'), { profileRoot: root }),
      error => error.code === 'PLUGIN_REMOVE_INVALID',
    )
    await symlink(path.join(outside, 'innocent'), path.join(pluginsDir, 'symlink-plugin'), 'dir')
    await assert.rejects(
      () => removeLocalPluginFolder(path.join(pluginsDir, 'symlink-plugin'), { profileRoot: root }),
      error => error.code === 'PLUGIN_REMOVE_INVALID',
    )

    // Stopped declared plugin removes cleanly, deletes directory, purges storage, and updates list.
    const removed = await handlers.get('plugins-remove')({ grant })
    assert.deepEqual(removed, { status: 'ok', id: 'local.component-page', name: 'Component Page' })
    await assert.rejects(() => stat(pluginFolder), { code: 'ENOENT' })
    for (const bucket of storageStore.values()) {
      assert.equal(bucket.size, 0, 'purged storage scope must contain no remaining keys')
    }
    const afterList = await handlers.get('plugins-list')(undefined)
    assert.equal(afterList.plugins.length, 0)
    assert.equal(sentToMain.some(([ch]) => ch === 'design-desktop:plugins-changed'), true)
    // Outside folder was never touched.
    assert.equal((await stat(path.join(outside, 'innocent'))).isDirectory(), true)

    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#5018 Figma native & Linux plugin menus expose Show Plugins Folder and preload allowlists remove/show/notice', () => {
  const sketchView = {
    prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
    grid: false, layout: false, minimap: false, comments: false, resolved: false,
    commandBar: 'Mod+K', renameFormat: false,
  }
  const sent = []
  const sendCommand = command => sent.push(command)
  const viewMenu = buildViewMenu({
    platform: 'linux', guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: true, sketchMenu: false,
    sketchView, figmaPropertyLabels: false, sendCommand,
  })
  const enTemplates = buildApplicationMenuTemplate({
    platform: 'linux', interfaceMode: 'figma', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: false, figmaMenu: true, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, onCloseTab: () => {}, onCloseWindow: () => {},
  })
  const pluginsMenu = enTemplates.find(item => item.label === 'Plugins')
  const showItem = pluginsMenu.submenu.find(item => item.label === 'Show Plugins Folder')
  assert.ok(showItem, 'Figma Plugins menu must include Show Plugins Folder')
  showItem.click()
  assert.deepEqual(sent, ['figma-show-plugins-folder'])

  const zhRows = linuxCommandMenu({
    interfaceMode: 'figma', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty',
    sketchView, figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
  }).flat()
  const zhShow = zhRows.find(row => row.command === 'figma-show-plugins-folder')
  assert.ok(zhShow, 'Linux Figma command menu must include figma-show-plugins-folder')
  assert.equal(zhShow.label, '显示插件文件夹')

  assert.ok(preloadSource.includes("remove: value => invoke('plugins-remove', value)"), 'preload must expose plugins.remove')
  assert.ok(preloadSource.includes("'figma-show-plugins-folder'"), 'preload must allowlist figma-show-plugins-folder')
  assert.ok(preloadSource.includes("'network-wildcard-unsupported'"), 'preload must allowlist network-wildcard-unsupported')
})


test('#5144 actual plugin removal handler reports a storage purge outage without recording private data', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-purge-report-'))
  const logs = path.join(root, 'diagnostics')
  let fail = false, desktopHost
  const calls = []
  const sink = { warn: value => calls.push(value), error: value => calls.push(value) }
  configureHostErrorLog({ enabled: true, directory: logs, sink, now: () => 100 })
  try {
    const folder = path.join(root, 'plugins', 'local-test')
    await writeLocalPlugin(folder, { name: 'Local Test', id: 'local.purge-report', api: '1.0.0', main: 'code.js' })
    const host = makeMockDesktopEnv(root, { storageFailure: (method, params) => fail && method === 'plugin.storage.read' && params.operation.kind === 'keys' })
    desktopHost = host.desktopHost
    const listed = await host.handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    fail = true
    const removed = await host.handlers.get('plugins-remove')({ grant: listed.plugins[0].grant })
    assert.equal(removed.status, 'ok')
    assert.equal(removed.id, 'local.purge-report')
    await assert.rejects(() => stat(folder), { code: 'ENOENT' })
    assert.ok(calls.includes('[design-desktop] Local plugin storage purge failed'))
    const bytes = await readFile(path.join(logs, HOST_ERROR_LOG_FILENAME), 'utf8')
    assert.ok(JSON.parse(bytes).entries.some(entry => entry.operation === 'plugin-storage-purge' && entry.severity === 'warn'))
    assert.equal(bytes.includes('private plugin contents'), false)
  } finally {
    desktopHost?.onWindowClosed()
    await desktopHost?.closeWatcher()
    configureHostErrorLog({ enabled: false, sink: { warn() {}, error() {} } })
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
