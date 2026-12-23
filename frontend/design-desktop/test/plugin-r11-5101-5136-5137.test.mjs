import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  PLUGIN_CODEGEN_UI_BYTES,
  PLUGIN_UI_BYTES,
  createPluginDirectoryHost,
  installLocalPluginFolder,
  parseDeclaredPluginManifest,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createPluginUiHost, wrapPluginUiDocument } from '../src/plugin-ui.mjs'
import { isVerifiedSketchDebugSourceMapBytes } from '../src/sketch-debug-sourcemap.mjs'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [nameText, raw] of Object.entries(entries)) {
    const name = Buffer.from(nameText, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    name.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

function validSourceMapJson(file, bytes) {
  const base = { version: 3, file, sources: [`src/${file}`], names: ['a'], mappings: '' }
  const pad = Math.max(8, bytes - Buffer.byteLength(JSON.stringify(base), 'utf8'))
  const mappings = 'AAAA;'.repeat(Math.ceil(pad / 5)).slice(0, pad)
  return JSON.stringify({ ...base, mappings })
}

test('#5101 desktop excludes verified v3 .js.map/.css.map debug source maps from Sketch runtime resources while rejecting reads/exec and keeping spoofed maps subject to limits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-r11-5101-'))
  try {
    const pluginDir = path.join(root, 'RenameIt.sketchplugin')
    const sketchDir = path.join(pluginDir, 'Contents', 'Sketch')
    const resDir = path.join(pluginDir, 'Contents', 'Resources', '_webpack_resources')
    await mkdir(sketchDir, { recursive: true })
    await mkdir(resDir, { recursive: true })

    const manifest = JSON.stringify({
      name: 'Rename It',
      identifier: 'com.rodi01.sketch.renameit',
      version: '4.5.4',
      commands: [{ identifier: 'rename', name: 'Rename', script: 'cmd.js', handler: 'onRun' }],
    })
    const map1 = validSourceMapJson('bundle-1.js', 500_000)
    const cssMap = validSourceMapJson('style.css', 12_000)
    const spoofedSmall = JSON.stringify({ version: 3, sources: ['a.js'], mappings: 'AAAA', extra: 'not-allowed' })

    assert.equal(isVerifiedSketchDebugSourceMapBytes('_webpack_resources/bundle-1.js.map', Buffer.from(map1)), true)
    assert.equal(isVerifiedSketchDebugSourceMapBytes('style.css.map', Buffer.from(cssMap)), true)
    assert.equal(isVerifiedSketchDebugSourceMapBytes('spoofed.js.map', Buffer.from(spoofedSmall)), false)

    await writeFile(path.join(sketchDir, 'manifest.json'), manifest)
    await writeFile(path.join(sketchDir, 'cmd.js'), 'function onRun() {}')
    await writeFile(path.join(resDir, 'bundle-1.js.map'), map1)
    await writeFile(path.join(pluginDir, 'Contents', 'Resources', 'style.css.map'), cssMap)
    await writeFile(path.join(pluginDir, 'Contents', 'Resources', 'webview.html'), '<html>ok</html>')
    await writeFile(path.join(pluginDir, 'Contents', 'Resources', 'spoofed.js.map'), spoofedSmall)

    // 1. Folder scan excludes verified v3 debug maps; keeps real runtime resources & non-sourcemap entries
    const scanned = await scanDeclaredPlugins(root)
    assert.equal(scanned.plugins.length, 1)
    assert.deepEqual(scanned.plugins[0].sketchResources, ['spoofed.js.map', 'webview.html'])

    const host = createPluginDirectoryHost({ runSketchResource: () => ({ status: 0, stdout: 'ok', stderr: '' }) })
    const [enabled] = host.enableDeclared(scanned.plugins)
    assert.deepEqual(enabled.sketchResources, ['spoofed.js.map', 'webview.html'])

    // Verified source maps cannot be read or executed at runtime
    await assert.rejects(() => host.readResources(enabled.grant, ['_webpack_resources/bundle-1.js.map']), /not part of this package/)
    assert.throws(() => host.exec(enabled.grant, { file: 'Contents/Resources/_webpack_resources/bundle-1.js.map', args: [] }), err => err.code === 'PLUGIN_PROCESS_DENIED')

    // Legitimate runtime resource reads cleanly
    const read = await host.readResources(enabled.grant, ['webview.html'])
    assert.equal(Buffer.from(read.files['webview.html'], 'base64').toString('utf8'), '<html>ok</html>')

    // 2. Archive grant applies identical exclusion
    const zipPath = path.join(root, 'RenameIt.sketchplugin.zip')
    await writeFile(zipPath, buildZip({
      'RenameIt.sketchplugin/Contents/Sketch/manifest.json': manifest,
      'RenameIt.sketchplugin/Contents/Sketch/cmd.js': 'function onRun() {}',
      'RenameIt.sketchplugin/Contents/Resources/_webpack_resources/bundle-1.js.map': map1,
      'RenameIt.sketchplugin/Contents/Resources/style.css.map': cssMap,
      'RenameIt.sketchplugin/Contents/Resources/webview.html': '<html>ok</html>',
    }))
    const opened = await host.takeArchive(zipPath)
    assert.deepEqual(opened.sketchResources, ['webview.html'])
    await assert.rejects(() => host.readResources(opened.grant, ['_webpack_resources/bundle-1.js.map']), /not part of this package/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5136 desktop admits ~1.1 MiB offline codegen UI and enforces 512 KiB for non-codegen/networked UIs and host-owned maxUiBytes', async () => {
  assert.equal(PLUGIN_UI_BYTES, 512 * 1024)
  assert.equal(PLUGIN_CODEGEN_UI_BYTES, 2 * 1024 * 1024)

  const root = await mkdtemp(path.join(tmpdir(), 'futureox-r11-5136-'))
  try {
    const offlineManifest = JSON.stringify({
      name: 'Offline Codegen',
      id: 'desktop.offline.codegen',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/index.html',
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [{ label: 'HTML', value: 'html' }],
      networkAccess: { allowedDomains: ['none'] },
    })
    const netCodegenManifest = JSON.stringify({
      name: 'Network Codegen',
      id: 'desktop.net.codegen',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/index.html',
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [{ label: 'HTML', value: 'html' }],
      networkAccess: { allowedDomains: ['https://api.weather.gov'] },
    })
    const devNetManifest = JSON.stringify({
      name: 'DevNet Codegen',
      id: 'desktop.devnet.codegen',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/index.html',
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [{ label: 'HTML', value: 'html' }],
      networkAccess: { allowedDomains: ['none'], devAllowedDomains: ['http://localhost:3000'] },
    })

    assert.equal(parseDeclaredPluginManifest(offlineManifest).offlineCodegenUi, true)
    assert.equal(parseDeclaredPluginManifest(netCodegenManifest).offlineCodegenUi, undefined)
    assert.equal(parseDeclaredPluginManifest(devNetManifest).offlineCodegenUi, undefined)

    const html1100k = '<!doctype html><html><body>' + 'a'.repeat(1_100_000) + '</body></html>'
    const html600k = '<!doctype html><html><body>' + 'b'.repeat(600_000) + '</body></html>'

    // 1. Offline codegen plugin installs, scans, reads, and opens UI cleanly
    const offlineSrc = path.join(root, 'offline-src')
    await mkdir(path.join(offlineSrc, 'dist'), { recursive: true })
    await writeFile(path.join(offlineSrc, 'manifest.json'), offlineManifest)
    await writeFile(path.join(offlineSrc, 'dist', 'code.js'), 'figma.showUI(__html__, { visible: false })')
    await writeFile(path.join(offlineSrc, 'dist', 'index.html'), html1100k)

    const profileRoot = path.join(root, 'profile')
    const installed = await installLocalPluginFolder(offlineSrc, { profileRoot })
    assert.equal(installed.pluginId, 'desktop.offline.codegen')

    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.plugins.length, 1)

    const dirHost = createPluginDirectoryHost()
    const [enabled] = dirHost.enableDeclared(scanned.plugins)
    assert.equal(dirHost.uiLimitBytes(enabled.grant), PLUGIN_CODEGEN_UI_BYTES)
    const read = await dirHost.read(enabled.grant, ['dist/code.js', 'dist/index.html'])
    assert.equal(read.files['dist/index.html'].length, html1100k.length)

    // 2. Networked codegen plugin with 600 KiB UI is rejected by install, scan, and archive read
    const netSrc = path.join(root, 'net-src')
    await mkdir(path.join(netSrc, 'dist'), { recursive: true })
    await writeFile(path.join(netSrc, 'manifest.json'), netCodegenManifest)
    await writeFile(path.join(netSrc, 'dist', 'code.js'), 'figma.showUI(__html__)')
    await writeFile(path.join(netSrc, 'dist', 'index.html'), html600k)
    await assert.rejects(() => installLocalPluginFolder(netSrc, { profileRoot }), err => err.code === 'PLUGIN_INSTALL_INVALID')

    const netZip = path.join(root, 'net.zip')
    await writeFile(netZip, buildZip({
      'manifest.json': netCodegenManifest,
      'dist/code.js': 'figma.showUI(__html__)',
      'dist/index.html': html600k,
    }))
    const netOpened = await dirHost.takeArchive(netZip)
    assert.equal(dirHost.uiLimitBytes(netOpened.grant), PLUGIN_UI_BYTES)
    await assert.rejects(() => dirHost.read(netOpened.grant, ['dist/index.html']), err => err.code === 'PLUGIN_UI_TOO_LARGE')

    // 3. Offline codegen ZIP > 2 MiB fails closed
    const overZip = path.join(root, 'over.zip')
    await writeFile(overZip, buildZip({
      'manifest.json': offlineManifest,
      'dist/code.js': 'figma.showUI(__html__)',
      'dist/index.html': 'x'.repeat(PLUGIN_CODEGEN_UI_BYTES + 128),
    }))
    const overOpened = await dirHost.takeArchive(overZip)
    await assert.rejects(() => dirHost.read(overOpened.grant, ['dist/index.html']), err => err.code === 'PLUGIN_UI_TOO_LARGE')

    // 4. wrapPluginUiDocument + createPluginUiHost enforce defense-in-depth (networked domains always cap at 512 KiB)
    assert.throws(() => wrapPluginUiDocument(html600k), err => err.code === 'PLUGIN_UI_TOO_LARGE')
    const wrapped = wrapPluginUiDocument(html1100k, { maxUiBytes: PLUGIN_CODEGEN_UI_BYTES })
    assert.ok(wrapped.includes('Content-Security-Policy'))

    const uiHost = createPluginUiHost({
      BrowserWindow: class extends EventEmitter {
        constructor() {
          super()
          this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
        }
        isDestroyed() { return false }
        loadURL() { return Promise.resolve() }
        close() { this.emit('closed') }
      },
      session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
      ipcMain: { on() {}, handle() {} },
      preloadPath: path.join(root, 'preload.cjs'),
      send() {},
    })
    assert.throws(
      () => uiHost.open({ html: html600k, width: 300, height: 200, allowedDomains: ['https://api.weather.gov'], maxUiBytes: PLUGIN_CODEGEN_UI_BYTES }),
      err => err.code === 'PLUGIN_UI_TOO_LARGE',
    )

    // 5. IPC plugins-ui-open derives maxUiBytes strictly from grant and rejects caller-supplied maxUiBytes
    const handlers = new Map()
    const win = { isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { send() {} }) }
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => profileRoot },
      BrowserWindow: class extends EventEmitter {
        constructor() {
          super()
          this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
        }
        isDestroyed() { return false }
        loadURL() { return Promise.resolve() }
        close() { this.emit('closed') }
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => win,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      const grant = listed.plugins[0].grant
      const opened = await handlers.get('plugins-ui-open')({ html: html1100k, width: 300, height: 200, visible: false, grant })
      assert.equal(opened.status, 'ok')
      await assert.rejects(
        () => handlers.get('plugins-ui-open')({ html: html600k, width: 300, height: 200, maxUiBytes: PLUGIN_CODEGEN_UI_BYTES }),
        /Invalid desktop request/,
      )
      const withoutGrant = await handlers.get('plugins-ui-open')({ html: html600k, width: 300, height: 200 })
      assert.equal(withoutGrant.status, 'error')
      assert.equal(withoutGrant.code, 'PLUGIN_UI_TOO_LARGE')
    } finally {
      desktopHost.onWindowClosed()
      await desktopHost.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5137 desktop installs and scans SelectionChanged.finish action-only Sketch plugin without execution and rejects bare SelectionChanged/begin', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-r11-5137-'))
  try {
    const finishManifest = JSON.stringify({
      name: 'Selection Changed',
      identifier: 'com.sketchapp.examples.selection-changed',
      version: '2.0.0',
      commands: [
        {
          name: 'Selection Changed',
          identifier: 'selection-changed',
          script: 'selection-changed.js',
          handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
        },
      ],
    })
    const beginOnlyManifest = JSON.stringify({
      name: 'Begin Only',
      identifier: 'qa.selection.begin',
      commands: [
        {
          name: 'Begin Only',
          identifier: 'begin',
          script: 'begin.js',
          handlers: { actions: { 'SelectionChanged.begin': 'onBegin' } },
        },
      ],
    })
    const bareManifest = JSON.stringify({
      name: 'Bare Only',
      identifier: 'qa.selection.bare',
      commands: [
        {
          name: 'Bare Only',
          identifier: 'bare',
          script: 'bare.js',
          handlers: { actions: { SelectionChanged: 'onChanged' } },
        },
      ],
    })

    const parsedFinish = parseDeclaredPluginManifest(finishManifest, { manifestPath: 'Contents/Sketch/manifest.json' })
    assert.equal(parsedFinish.sketch, true)
    assert.equal(parsedFinish.selectionActionOnly, true)
    assert.throws(() => parseDeclaredPluginManifest(beginOnlyManifest, { manifestPath: 'Contents/Sketch/manifest.json' }), /Invalid plugin manifest/)
    assert.throws(() => parseDeclaredPluginManifest(bareManifest, { manifestPath: 'Contents/Sketch/manifest.json' }), /Invalid plugin manifest/)

    const srcDir = path.join(root, 'SelectionChanged.sketchplugin')
    await mkdir(path.join(srcDir, 'Contents', 'Sketch'), { recursive: true })
    await writeFile(path.join(srcDir, 'Contents', 'Sketch', 'manifest.json'), finishManifest)
    await writeFile(path.join(srcDir, 'Contents', 'Sketch', 'selection-changed.js'), 'function onSelectionChanged() {}')

    const profileRoot = path.join(root, 'profile')
    const installed = await installLocalPluginFolder(srcDir, { profileRoot })
    assert.equal(installed.pluginId, 'com.sketchapp.examples.selection-changed')

    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
    assert.deepEqual(scanned.plugins[0].sketchFiles, ['selection-changed.js'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
