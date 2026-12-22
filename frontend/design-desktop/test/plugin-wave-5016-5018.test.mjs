import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, symlink, writeFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createPluginUiNetwork, createPluginRuntimeNetwork, hasWildcardAllowedDomain } from '../src/plugin-ui-network.mjs'
import { createPluginUiHost } from '../src/plugin-ui.mjs'
import { removeLocalPluginFolder } from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { resultError } from '../src/security.mjs'
import { buildTrailingMenus } from '../src/application-menu.mjs'

async function writeValidFigmaPlugin(dir, id, name) {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({
    name,
    id,
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
  }))
  await writeFile(path.join(dir, 'code.js'), 'figma.closePlugin()\n')
}

test('#5016 wildcard allowedDomains ["*"] fails closed with explicit wildcard denial and UI notice', async () => {
  assert.equal(hasWildcardAllowedDomain(['*']), true)
  assert.equal(hasWildcardAllowedDomain(['https://api.example.com']), false)

  const uiNet = createPluginUiNetwork(['*'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: () => { throw new Error('must not perform network request') },
  })
  let caught
  try {
    await uiNet.fetch({ url: 'https://cors-anywhere.herokuapp.com/example.com', method: 'GET', accept: '*/*' })
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error)
  assert.equal(caught.code, 'PLUGIN_NETWORK_DENIED')
  assert.equal(caught.wildcardDomain, true)
  assert.match(caught.message, /network permissions/)
  assert.match(caught.message, /wildcard/)
  assert.match(resultError(caught, 'en').message, /wildcard/i)
  assert.match(resultError(caught, 'zh-CN').message, /通配/)

  // IP literal targets still fail closed with generic network denial (not blamed on wildcard).
  let ipCaught
  try {
    await uiNet.fetch({ url: 'https://1.1.1.1/', method: 'GET', accept: '*/*' })
  } catch (error) {
    ipCaught = error
  }
  assert.equal(ipCaught.code, 'PLUGIN_NETWORK_DENIED')
  assert.equal(ipCaught.wildcardDomain, undefined)

  // Runtime fetch also surfaces wildcard denial clearly.
  const runtimeNet = createPluginRuntimeNetwork({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: () => { throw new Error('must not perform network request') },
  })
  await assert.rejects(
    () => runtimeNet.fetch({ url: 'https://example.com/data', method: 'GET' }, ['*']),
    error => error.code === 'PLUGIN_NETWORK_DENIED' && error.wildcardDomain === true,
  )

  // Plugin UI host emits network-wildcard-unsupported notice to both parent and child UI window.
  let fetchHandler
  let uiWindow
  const parentNotices = []
  const childNotices = []
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          setWindowOpenHandler() {},
          send(channel, payload) { childNotices.push([channel, payload]) },
        })
        uiWindow = this
      }
      isDestroyed() { return false }
      loadURL() { return Promise.resolve() }
      close() { this.emit('closed') }
    },
    session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } } } },
    ipcMain: { on() {}, handle(_channel, cb) { fetchHandler = cb } },
    preloadPath: '/plugin-ui-preload.cjs',
    getLocale: () => 'zh-CN',
    send(channel, payload) { parentNotices.push([channel, payload]) },
  })
  await host.open({ html: '<p>Metacards</p>', allowedDomains: ['*'] })
  const reply = await fetchHandler(
    { sender: uiWindow.webContents, senderFrame: uiWindow.webContents.mainFrame },
    { url: 'https://cors-anywhere.herokuapp.com/example.com', method: 'GET', accept: '*/*' },
  )
  assert.equal(reply.ok, false)
  assert.match(reply.error, /wildcard/)
  assert.deepEqual(parentNotices, [['design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported' }]])
  assert.deepEqual(childNotices, [['design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported', locale: 'zh-CN' }]])
  host.close()
})

test('#5018 removeLocalPluginFolder deletes only direct real folders inside <profileRoot>/plugins', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'futureox-remove-plugin-'))
  try {
    const profileRoot = path.join(tempRoot, 'profile')
    const pluginsDir = path.join(profileRoot, 'plugins')
    const installedDir = path.join(pluginsDir, 'my-plugin')
    const outsideDir = path.join(tempRoot, 'outside-plugin')
    const nestedDir = path.join(installedDir, 'nested')
    await writeValidFigmaPlugin(installedDir, 'com.example.installed', 'Installed Plugin')
    await mkdir(nestedDir, { recursive: true })
    await writeValidFigmaPlugin(outsideDir, 'com.example.outside', 'Outside Plugin')
    const linkedDir = path.join(pluginsDir, 'linked-plugin')
    await symlink(outsideDir, linkedDir)

    // Refuses outside folder, plugins root itself, nested subfolder, and symlinks.
    await assert.rejects(() => removeLocalPluginFolder(outsideDir, { profileRoot }), { code: 'PLUGIN_REMOVE_FAILED' })
    await assert.rejects(() => removeLocalPluginFolder(pluginsDir, { profileRoot }), { code: 'PLUGIN_REMOVE_FAILED' })
    await assert.rejects(() => removeLocalPluginFolder(nestedDir, { profileRoot }), { code: 'PLUGIN_REMOVE_FAILED' })
    await assert.rejects(() => removeLocalPluginFolder(linkedDir, { profileRoot }), { code: 'PLUGIN_REMOVE_FAILED' })

    // Removes genuine installed plugin folder cleanly.
    const removed = await removeLocalPluginFolder(installedDir, { profileRoot })
    assert.deepEqual(removed, { removed: true, folderName: 'my-plugin' })
    await assert.rejects(() => stat(installedDir), { code: 'ENOENT' })
    // Outside folder untouched.
    assert.equal((await stat(outsideDir)).isDirectory(), true)
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})

test('#5018 plugins-remove IPC removes declared plugin by grant, rescans, and Figma menu exposes Show Plugins Folder', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'futureox-ipc-remove-plugin-'))
  try {
    const profileRoot = path.join(tempRoot, 'profile')
    const pluginsDir = path.join(profileRoot, 'plugins')
    await writeValidFigmaPlugin(path.join(pluginsDir, 'alpha-plugin'), 'com.example.alpha', 'Alpha')
    await writeValidFigmaPlugin(path.join(pluginsDir, 'beta-plugin'), 'com.example.beta', 'Beta')

    const handlers = new Map()
    let menuRebuilds = 0
    const sentEvents = []
    const host = createDesktopPluginHost({
      app: { getPath: () => profileRoot },
      BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: {},
      here: tempRoot,
      register: (name, fn) => { handlers.set(name, fn) },
      sqliteCodec: {},
      getBackend: () => ({}),
      getWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, p) => sentEvents.push([ch, p]) } }),
      getProfileRoot: () => profileRoot,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => { menuRebuilds += 1 },
      sendCommand: () => {},
    })

    try {
      const listedBefore = await handlers.get('plugins-list')(undefined)
      assert.equal(listedBefore.status, 'ok')
      assert.deepEqual(listedBefore.plugins.map(p => p.id), ['com.example.alpha', 'com.example.beta'])

      const alphaGrant = listedBefore.plugins[0].grant
      // Forged grant fails closed.
      await assert.rejects(
        () => handlers.get('plugins-remove')({ grant: '00000000-0000-4000-8000-000000000000' }),
        { code: 'PLUGIN_GRANT' },
      )
      // Raw path argument is rejected by record() allowlist.
      await assert.rejects(
        () => handlers.get('plugins-remove')({ grant: alphaGrant, path: '/tmp' }),
      )

      const removed = await handlers.get('plugins-remove')({ grant: alphaGrant })
      assert.deepEqual(removed, { status: 'ok', removed: true })
      assert.ok(menuRebuilds >= 2)
      assert.ok(sentEvents.some(([ch]) => ch === 'design-desktop:plugins-changed'))

      const listedAfter = await handlers.get('plugins-list')(undefined)
      assert.deepEqual(listedAfter.plugins.map(p => p.id), ['com.example.beta'])
    } finally {
      host.closeWatcher()
    }

    // Figma native Plugins menu exposes Show Plugins Folder (#5018).
    const commands = []
    const trailing = buildTrailingMenus({
      platform: 'linux',
      figmaMenu: true,
      sketchMenu: false,
      viewMenu: { label: 'View', submenu: [] },
      localPlugins: [],
      launchDeclaredPlugin: () => {},
      automationMenu: { label: 'Automation', submenu: [] },
      sendCommand: cmd => commands.push(cmd),
    })
    const pluginsMenu = trailing.find(menu => menu.label === 'Plugins')
    const showFolderItem = pluginsMenu.submenu.find(item => item.label === 'Show Plugins Folder')
    assert.ok(showFolderItem, 'Expected Show Plugins Folder in Figma Plugins menu')
    showFolderItem.click()
    assert.deepEqual(commands, ['sketch-show-plugins-folder'])
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})
