import { windowsPlugin } from './fixtures/windows-plugin.mjs'
// Focused host contracts for #6100 (overwrite import, concurrency, multi-UI) and
// #6101 (layout isolation, Linux local plugins, Sketch manifest menus/shortcuts).
// Node mock IPC/templates only; no Electron GUI or real-GPU acceptance claim.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildTrailingMenus } from '../src/application-menu.mjs'
import { linuxCommandMenu } from '../src/app-menu-template.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { NATIVE_PLUGIN_SCHEMA, nativePlatformKey } from '../src/native-plugin-host.mjs'
import { parseSketchManifestValue } from '../src/sketch-manifest-admission.mjs'
import { sketchManifestAccelerator, sketchPluginAccelerator } from '../src/shortcut-platform.mjs'

async function writePlugin(folder, manifest, files = { 'code.js': 'figma.closePlugin()' }) {
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest))
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(folder, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

async function writeSketchPlugin(folder, manifest, scripts = { 'script.js': 'function onRun() {}' }) {
  const sketch = path.join(folder, 'Contents', 'Sketch')
  await mkdir(sketch, { recursive: true })
  await writeFile(path.join(sketch, 'manifest.json'), JSON.stringify(manifest))
  for (const [relative, content] of Object.entries(scripts)) {
    const target = path.join(sketch, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function createHost(root, options = {}) {
  const handlers = new Map()
  const sent = []
  const commands = []
  const windows = []
  const state = {
    selection: options.selection ?? null,
    mode: options.mode ?? 'figma',
    menuRebuilds: 0,
    pendingLoads: [],
    loadGate: options.loadGate ?? null,
  }
  class UiWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send: (...args) => sent.push(args),
      })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isFocused() { return false }
    focus() {}
    show() {}
    hide() {}
    setSize() {}
    loadURL(url) {
      this.webContents.mainFrame.url = url
      const html = Buffer.from(String(url).split(',')[1] ?? '', 'base64').toString('utf8')
      if (state.loadGate) {
        const gate = state.loadGate(html, this)
        if (gate) return gate
      }
      return Promise.resolve()
    }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
    destroy() { this.close() }
  }
  const win = {
    isDestroyed: () => false,
    webContents: { send: (...args) => sent.push(args) },
  }
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: UiWindow,
    dialog: {
      showOpenDialog: async () => state.selection
        ? { canceled: false, filePaths: [state.selection] }
        : { canceled: true, filePaths: [] },
    },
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
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    getInterfaceMode: () => state.mode,
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => { state.menuRebuilds += 1 },
    sendCommand: command => { commands.push(command); sent.push(['design-desktop:command', command]) },
    ...(options.runSketchResource ? { runSketchResource: options.runSketchResource } : {}),
  })
  const call = (name, value) => {
    const fn = handlers.get(name)
    assert.equal(typeof fn, 'function', name)
    return fn(value)
  }
  return { host, call, sent, commands, windows, state }
}

async function disposeHost(entry, root) {
  entry.host.onWindowClosed()
  await entry.host.closeWatcher()
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
}

test('#6100 overwriting a running plugin stops sessions, rotates grants and refreshes menu despite unchanged manifest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6100-reimport-'))
  const source = path.join(root, 'source', 'Reimport')
  const manifest = { name: 'Reimport', id: 'local.reimport.6100', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'] }
  await writePlugin(source, manifest, { 'code.js': 'figma.closePlugin("v1")', 'ui.html': '<p>v1</p>' })
  const entry = createHost(root, { selection: source })
  try {
    const first = await entry.call('plugins-pick')
    assert.equal(first.status, 'ok')
    assert.equal((await entry.call('plugins-ui-open', { grant: first.grant, html: '<p>UI v1</p>', visible: false })).status, 'ok')
    const uiWindow = entry.windows.at(-1)
    assert.equal(uiWindow.destroyed, false)
    const storage = await entry.call('plugins-storage-begin', { source: { folderGrant: first.grant } })
    assert.equal(storage.status, 'ok')

    await writePlugin(source, manifest, { 'code.js': 'figma.closePlugin("v2")', 'ui.html': '<p>v2</p>' })
    entry.state.menuRebuilds = 0
    entry.sent.length = 0
    const second = await entry.call('plugins-pick')
    assert.equal(second.status, 'ok')
    assert.notEqual(second.grant, first.grant)
    assert.equal(uiWindow.destroyed, true, 're-import must close the old plugin UI window')
    await assert.rejects(() => entry.call('plugins-read', { grant: first.grant, paths: ['code.js'] }))
    await assert.rejects(() => entry.call('plugins-storage-call', { token: storage.token, operation: { kind: 'keys' } }))
    assert.ok(entry.state.menuRebuilds >= 1, 'menu rebuild must run when scripts change but manifest text is unchanged')
    assert.ok(entry.sent.some(([channel, value]) => channel === 'design-desktop:plugins-changed' && value?.changed === true))
    const read = await entry.call('plugins-read', { grant: second.grant, paths: ['code.js'] })
    assert.match(read.files['code.js'], /v2/)

    // A disabled plugin stays disabled after re-import and reports its state so
    // the panel does not attempt to auto-run it.
    await entry.call('plugins-set-enabled', { grant: second.grant, enabled: false })
    const disabledReimport = await entry.call('plugins-pick')
    assert.equal(disabledReimport.status, 'ok')
    assert.equal(disabledReimport.disabled, true)
    const listed = await entry.call('plugins-list')
    assert.equal(listed.plugins.find(plugin => plugin.id === manifest.id).disabled, true)
  } finally {
    await disposeHost(entry, root)
  }
})

test('#6100 renamed no-id packages update one plugin and local catalog overwrites leave catalog repair namespace', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6100-identity-'))
  const firstSource = path.join(root, 'sources', 'MyPlugin-v1')
  const secondSource = path.join(root, 'sources', 'MyPlugin-v2')
  const manifest = { name: 'Renamed Local', api: '1.0.0', main: 'code.js', editorType: ['figma'] }
  await writePlugin(firstSource, manifest, { 'code.js': 'figma.closePlugin("one")' })
  await writePlugin(secondSource, manifest, { 'code.js': 'figma.closePlugin("two")' })
  const entry = createHost(root, { selection: firstSource })
  try {
    assert.equal((await entry.call('plugins-pick')).status, 'ok')
    entry.state.selection = secondSource
    assert.equal((await entry.call('plugins-pick')).status, 'ok')
    assert.equal((await readdir(path.join(root, 'plugins'))).length, 1)
    const listed = await entry.call('plugins-list')
    assert.equal(listed.plugins.length, 1)
    const read = await entry.call('plugins-read', { grant: listed.plugins[0].grant, paths: ['code.js'] })
    assert.match(read.files['code.js'], /two/)

    const catalogFolder = path.join(root, 'plugins', 'catalog-figma-0123456789abcdef')
    const catalogManifest = { name: 'Catalog Override', id: 'local.catalog.override', api: '1.0.0', main: 'code.js', editorType: ['figma'] }
    await writePlugin(catalogFolder, catalogManifest, { 'code.js': 'figma.closePlugin("catalog")' })
    const localSource = path.join(root, 'sources', 'Catalog Override Local')
    await writePlugin(localSource, catalogManifest, { 'code.js': 'figma.closePlugin("local")' })
    await entry.call('plugins-list')
    entry.state.selection = localSource
    assert.equal((await entry.call('plugins-pick')).status, 'ok')
    const folders = await readdir(path.join(root, 'plugins'))
    assert.equal(folders.some(name => name.startsWith('catalog-figma-')), false)
    const current = (await entry.call('plugins-list')).plugins.find(plugin => plugin.id === catalogManifest.id)
    assert.ok(current)
    assert.match((await entry.call('plugins-read', { grant: current.grant, paths: ['code.js'] })).files['code.js'], /local/)
  } finally {
    await disposeHost(entry, root)
  }
})

test('#6100 cross-layout imports fail closed before writing or occupying a slot', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6100-layout-'))
  const sketchSource = path.join(root, 'sources', 'Cross.sketchplugin')
  await writeSketchPlugin(sketchSource, {
    name: 'Cross Layout', identifier: 'local.cross.layout', commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handler: 'onRun' }],
  })
  const entry = createHost(root, { selection: sketchSource, mode: 'figma' })
  try {
    await assert.rejects(() => entry.call('plugins-pick'), error => error.code === 'PLUGIN_INSTALL_LAYOUT_MISMATCH')
    await assert.rejects(() => readdir(path.join(root, 'plugins')))
    assert.equal((await entry.call('plugins-list')).plugins.length, 0)
  } finally {
    await disposeHost(entry, root)
  }
})

test('#6100 concurrent plugin UIs keep independent windows and failed opens never clear another plugin grant', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6100-ui-'))
  await writePlugin(path.join(root, 'plugins', 'alpha'), { name: 'Alpha', id: 'local.alpha.6100', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  await writePlugin(path.join(root, 'plugins', 'beta'), { name: 'Beta', id: 'local.beta.6100', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  let slowReject
  const entry = createHost(root, {
    loadGate: html => {
      if (html.includes('SLOW_ALPHA')) return new Promise((_resolve, reject) => { slowReject = reject })
      return null
    },
  })
  try {
    const listed = (await entry.call('plugins-list')).plugins
    const alpha = listed.find(plugin => plugin.id === 'local.alpha.6100')
    const beta = listed.find(plugin => plugin.id === 'local.beta.6100')

    const slowOpen = entry.call('plugins-ui-open', { grant: alpha.grant, html: '<p>SLOW_ALPHA</p>', visible: false })
    await new Promise(resolve => setImmediate(resolve))
    const betaOpen = await entry.call('plugins-ui-open', { grant: beta.grant, html: '<p>FAST_BETA</p>', visible: false })
    assert.equal(betaOpen.status, 'ok')
    const betaWindow = entry.windows.at(-1)
    assert.equal(betaWindow.destroyed, false)
    slowReject(new Error('slow load failed'))
    const failed = await slowOpen
    assert.equal(failed.status, 'error')
    assert.equal(betaWindow.destroyed, false)
    await assert.rejects(() => entry.call('plugins-set-enabled', { grant: beta.grant, enabled: false }), { code: 'PLUGIN_ENABLE_BUSY' })

    // Two distinct plugins can keep two UI windows alive at once.
    const openedAlpha = await entry.call('plugins-ui-open', { grant: alpha.grant, html: '<p>ALPHA_UI</p>', visible: false })
    assert.equal(openedAlpha.status, 'ok')
    const alphaWindow = entry.windows.at(-1)
    const openedBeta = await entry.call('plugins-ui-open', { grant: beta.grant, html: '<p>BETA_UI</p>', visible: false })
    assert.equal(openedBeta.status, 'ok')
    const nextBetaWindow = entry.windows.at(-1)
    assert.notEqual(alphaWindow, nextBetaWindow)
    assert.equal(alphaWindow.destroyed, false)
    assert.equal(nextBetaWindow.destroyed, false)

    await entry.call('plugins-ui-close', { grant: alpha.grant })
    assert.equal(alphaWindow.destroyed, true)
    assert.equal(nextBetaWindow.destroyed, false)
    assert.equal((await entry.call('plugins-ui-post', { pluginMessage: { type: 'ping' }, pluginId: beta.id ?? 'local.beta.6100' })).status, 'ok')
  } finally {
    await disposeHost(entry, root)
  }
})

test('#6101 layout switch clears storage and cancels native sessions; Linux menu and Sketch manifest menus use real plugins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6101-'))
  const figmaManifest = { name: 'Figma Local', id: 'local.figma.6101', api: '1.0.0', main: 'code.js', editorType: ['figma'] }
  await writePlugin(path.join(root, 'plugins', 'figma-local'), figmaManifest)
  const sketchManifest = {
    name: 'Menu Sketch',
    identifier: 'local.sketch.menu.6101',
    commands: [
      { name: 'Alpha', identifier: 'alpha', script: 'alpha.js', handler: 'onRun', shortcut: 'cmd shift r' },
      { name: 'Beta', identifier: 'beta', script: 'beta.js', handler: 'onRun' },
    ],
    menu: { title: 'Menu Sketch', items: ['alpha', { title: 'More', items: ['beta', '-'] }] },
  }
  await writeSketchPlugin(path.join(root, 'plugins', 'MenuSketch.sketchplugin'), sketchManifest, {
    'alpha.js': 'function onRun() {}', 'beta.js': 'function onRun() {}',
  })
  const parsed = parseSketchManifestValue(sketchManifest)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.parsed.commands[0].shortcut, 'cmd shift r')
  assert.equal(parsed.parsed.menu.items[1].type, 'submenu')
  assert.equal(sketchManifestAccelerator('darwin', 'cmd shift r'), 'CmdOrCtrl+Shift+R')
  assert.equal(sketchPluginAccelerator('win32', 'sketch-run-script'), 'Alt+Shift+K')
  assert.equal(sketchPluginAccelerator('win32', 'sketch-run-last-plugin'), 'Alt+Shift+L')

  const entry = createHost(root, { mode: 'sketch' })
  try {
    const listed = (await entry.call('plugins-list')).plugins
    const sketchPlugin = listed.find(plugin => plugin.id === sketchManifest.identifier)
    assert.ok(sketchPlugin)
    const menus = buildTrailingMenus({
      platform: 'darwin', figmaMenu: false, sketchMenu: true, viewMenu: { label: 'View', submenu: [] },
      localPlugins: entry.host.getLocalPlugins(),
      launchDeclaredPlugin: (grant, command) => entry.host.launchDeclaredPlugin(grant, command),
      automationMenu: { label: 'Automation', submenu: [] }, sendCommand() {},
    })
    const pluginsMenu = menus.find(menu => menu.label === 'Plugins').submenu
    const pluginEntry = pluginsMenu.find(item => item.label === 'Menu Sketch')
    assert.ok(pluginEntry?.submenu)
    const alpha = pluginEntry.submenu.find(item => item.label === 'Alpha')
    assert.equal(alpha.accelerator, 'CmdOrCtrl+Shift+R')
    const more = pluginEntry.submenu.find(item => item.label === 'More')
    assert.ok(more.submenu.some(item => item.label === 'Beta'))
    entry.sent.length = 0
    alpha.click()
    assert.ok(entry.sent.some(([channel, value]) => channel === 'design-desktop:plugin-launch' &&
      value.grant === sketchPlugin.grant && value.command === 'alpha'))

    const linuxRows = linuxCommandMenu({
      interfaceMode: 'sketch', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty', shortcutProfile: 'sketch-like',
      sketchView: {
        prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
        grid: false, layout: false, minimap: false, comments: false, resolved: false,
        commandBar: 'Mod+K', renameFormat: false,
      },
      figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
      sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'none',
      enabled: undefined, appearance: 'system', localPlugins: entry.host.getLocalPlugins(),
    }).flat()
    const pluginRow = linuxRows.find(row => row.label === 'Alpha')
    assert.ok(pluginRow)
    assert.equal(pluginRow.command, `plugin-launch:${sketchPlugin.grant}|alpha`)
    assert.equal(pluginRow.group, 'Menu Sketch > More'.replace(' > More', ''))

    // Begin storage in the active layout, then switch layouts: storage must be
    // invalidated and no old native session may continue.
    const storage = await entry.call('plugins-storage-begin', { source: { folderGrant: sketchPlugin.grant } })
    assert.equal(storage.status, 'ok')
    entry.host.onInterfaceModeChanged()
    await assert.rejects(() => entry.call('plugins-storage-call', { token: storage.token, operation: { kind: 'keys' } }))
  } finally {
    await disposeHost(entry, root)
  }
})

test('#6101 layout switch aborts a running native plugin session', { skip: !nativePlatformKey() }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-6101-native-'))
  const binary = process.platform === 'win32' ? windowsPlugin() : "#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>setTimeout(()=>process.stdout.write(JSON.stringify({protocol:1,ok:true})),5000));\n"
  const manifest = {
    id: 'qa.6101.native', name: 'Native 6101', schema: NATIVE_PLUGIN_SCHEMA, version: '1.0.0',
    executables: { [nativePlatformKey()]: process.platform === 'win32' ? 'bin/native.exe' : 'bin/native' }, permissions: ['notify'],
  }
  const folder = path.join(root, 'plugins', 'Native.nativeplugin')
  await mkdir(path.join(folder, 'bin'), { recursive: true })
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest))
  const executable = path.join(folder, manifest.executables[nativePlatformKey()])
  await writeFile(executable, binary)
  await chmod(executable, 0o755)
  await writeFile(path.join(root, 'native-plugin-policy.json'), JSON.stringify({
    version: 1,
    plugins: { [manifest.id]: { enabled: true, platforms: { [nativePlatformKey()]: {
      sha256: createHash('sha256').update(binary).digest('hex'), permissions: ['notify'], timeoutMs: 10000,
    } } } },
  }))
  const entry = createHost(root, { mode: 'sketch' })
  try {
    const plugin = (await entry.call('plugins-list')).plugins.find(item => item.id === manifest.id)
    assert.ok(plugin)
    const start = Date.now()
    const run = entry.call('plugins-native-run', { grant: plugin.grant, input: { mode: 'slow' } })
    await new Promise(resolve => setTimeout(resolve, 150))
    entry.host.onInterfaceModeChanged()
    const result = await run
    assert.equal(result.status, 'cancelled')
    assert.ok(Date.now() - start < 4000, 'layout switch must abort the native session promptly')
  } finally {
    await disposeHost(entry, root)
  }
})
