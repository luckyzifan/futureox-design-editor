// Focused #5422 contracts for desktop plugin ecosystem isolation.
// Pure menu templates + mock IPC host; no live Electron/GUI run.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildTrailingMenus } from '../src/application-menu.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { declaredPluginEcosystem } from '../src/plugin-ecosystem.mjs'

async function writePlugin(folder, manifest, files = { 'code.js': 'figma.closePlugin()' }) {
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest))
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(folder, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function makeHost(root, mode) {
  const handlers = new Map()
  const sent = []
  const windows = []
  const win = { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }
  class UiWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send() {},
      })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isFocused() { return false }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
    destroy() { this.close() }
    setSize() {}
    show() {}
    hide() {}
    focus() {}
  }
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: UiWindow,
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
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    getInterfaceMode: () => mode.current,
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: command => sent.push(['design-desktop:command', command]),
  })
  return { host, handlers, sent, windows }
}

test('#5422 native Plugins menu only lists the active layout ecosystem', () => {
  const localPlugins = [
    {
      grant: '11111111-1111-4111-8111-111111111111',
      name: 'Figma Pie',
      manifestText: JSON.stringify({
        name: 'Figma Pie', id: 'figma.pie.5422', api: '1.0.0', main: 'code.js', editorType: ['figma'],
      }),
    },
    {
      grant: '22222222-2222-4222-8222-222222222222',
      name: 'Sketch Hello',
      manifestPath: 'Contents/Sketch/manifest.json',
      sketchFiles: ['script.js'],
      manifestText: JSON.stringify({
        name: 'Sketch Hello',
        identifier: 'com.sketch.example.hello',
        commands: [{ name: 'Hello', identifier: 'hello', script: 'script.js', handler: 'onRun' }],
      }),
    },
  ]
  assert.equal(declaredPluginEcosystem(localPlugins[0]), 'figma')
  assert.equal(declaredPluginEcosystem(localPlugins[1]), 'sketch')

  const launched = []
  const build = sketch => buildTrailingMenus({
    platform: 'darwin',
    figmaMenu: !sketch,
    sketchMenu: sketch,
    viewMenu: { label: 'View', submenu: [] },
    localPlugins,
    launchDeclaredPlugin: grant => launched.push(grant),
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand() {},
  })[0].submenu
  const labels = items => items.filter(item => item.type !== 'separator').map(item => item.label)
  const figma = build(false)
  assert.ok(labels(figma).includes('Figma Pie'))
  assert.equal(labels(figma).includes('Sketch Hello'), false)
  figma.find(item => item.label === 'Figma Pie').click()
  assert.deepEqual(launched, ['11111111-1111-4111-8111-111111111111'])

  const sketch = build(true)
  assert.ok(labels(sketch).includes('Sketch Hello'))
  assert.equal(labels(sketch).includes('Figma Pie'), false)
  sketch.find(item => item.label === 'Sketch Hello').click()
  assert.deepEqual(launched, ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'])
})

test('#5422 launchDeclaredPlugin refuses cross-layout grants and layout switch closes plugin UI', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-layout-5422-'))
  try {
    await writePlugin(path.join(root, 'plugins', 'figma-pie'), {
      name: 'Figma Pie', id: 'figma.pie.5422', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    })
    await writePlugin(path.join(root, 'plugins', 'sketch-hello'), {
      name: 'Sketch Hello',
      identifier: 'com.sketch.example.hello',
      commands: [{ name: 'Hello', identifier: 'hello', script: 'script.js', handler: 'onRun' }],
    }, { 'script.js': 'module.exports = function onRun() {}' })

    const mode = { current: 'figma' }
    const { host, handlers, sent, windows } = makeHost(root, mode)
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      const figma = listed.plugins.find(plugin => plugin.id === 'figma.pie.5422')
      const sketch = listed.plugins.find(plugin => plugin.id === 'com.sketch.example.hello')
      assert.ok(figma && sketch)
      const menuNames = sketchMenu => buildTrailingMenus({
        platform: 'darwin',
        figmaMenu: !sketchMenu,
        sketchMenu,
        viewMenu: { label: 'View', submenu: [] },
        localPlugins: host.getLocalPlugins(),
        launchDeclaredPlugin() {},
        automationMenu: { label: 'Automation', submenu: [] },
        sendCommand() {},
      })[0].submenu.filter(item => item.type !== 'separator').map(item => item.label)
      assert.ok(menuNames(false).includes('Figma Pie'))
      assert.equal(menuNames(false).includes('Sketch Hello'), false)
      assert.ok(menuNames(true).includes('Sketch Hello'))
      assert.equal(menuNames(true).includes('Figma Pie'), false)

      host.launchDeclaredPlugin(figma.grant)
      assert.ok(sent.some(([channel, value]) => channel === 'design-desktop:plugin-launch' && value.grant === figma.grant))
      sent.length = 0
      host.launchDeclaredPlugin(sketch.grant)
      assert.deepEqual(sent, [])

      mode.current = 'sketch'
      host.launchDeclaredPlugin(figma.grant)
      assert.deepEqual(sent, [])
      host.launchDeclaredPlugin(sketch.grant)
      assert.ok(sent.some(([channel, value]) => channel === 'design-desktop:plugin-launch' && value.grant === sketch.grant))
      sent.length = 0
      host.launchDeclaredPlugin(figma.grant)
      assert.deepEqual(sent, [])

      // Cross-layout runtime UI open is rejected fail-closed.
      await assert.rejects(() => handlers.get('plugins-ui-open')({
        html: '<p>Figma UI</p>', width: 300, height: 180, title: 'Figma UI', grant: figma.grant,
      }), { code: 'PLUGIN_LAYOUT_MISMATCH' })

      mode.current = 'figma'
      const opened = await handlers.get('plugins-ui-open')({
        html: '<p>Figma UI</p>', width: 300, height: 180, title: 'Figma UI', grant: figma.grant,
      })
      assert.equal(opened.status, 'ok')
      const uiWindow = windows.at(-1)
      assert.ok(uiWindow)
      assert.equal(uiWindow.destroyed, false)
      // #5847: disabling an idle sibling plugin while another plugin UI runs
      // must not be treated as busy and must not close the running UI.
      const idleDisabled = await handlers.get('plugins-set-enabled')({ grant: sketch.grant, enabled: false })
      assert.equal(idleDisabled.status, 'ok')
      assert.equal(uiWindow.destroyed, false)
      mode.current = 'sketch'
      host.onInterfaceModeChanged()
      assert.equal(uiWindow.destroyed, true, 'layout switch must close the active plugin UI window')
      // #5847: the interface mode change also clears activeUiPluginId, so the
      // previously active plugin is no longer reported as busy.
      const switchedDisabled = await handlers.get('plugins-set-enabled')({ grant: figma.grant, enabled: false })
      assert.equal(switchedDisabled.status, 'ok')
      // A closed UI no longer blocks plugin removal as a running session.
      const removed = await handlers.get('plugins-remove')({ grant: figma.grant })
      assert.equal(removed.status, 'ok')
    } finally {
      host.onWindowClosed()
      await host.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
