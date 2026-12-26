import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  PLUGIN_UI_BYTES,
  createPluginCatalogWatcher,
  createPluginDirectoryHost,
  extractPluginArchiveBytes,
  isWatchedFolderSelfRename,
  parseDeclaredPluginManifest,
  readPluginFile,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { PLUGIN_UI_CSP, createPluginUiHost, jsonPluginMessage, pluginUiSize, wrapPluginUiDocument } from '../src/plugin-ui.mjs'
import { crc32, deflateRawSync } from 'node:zlib'

test('plugin folder reads stay inside the selected directory and manifest-declared files only', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-'))
  const missingRoot = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-missing-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-outside-'))
  try {
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
      name: 'Demo', id: 'local.demo', api: '1.0.0', main: 'code.js', ui: 'nested/ui.html',
      networkAccess: { allowedDomains: ['https://api.example.test'], devAllowedDomains: ['http://localhost:3000'] },
    }))
    await writeFile(path.join(root, 'code.js'), 'figma.closePlugin()')
    await writeFile(path.join(root, 'json'), '{"secret":"no-extension"}')
    await writeFile(path.join(root, 'undeclared.js'), 'secret()')
    await mkdir(path.join(root, 'nested'))
    await writeFile(path.join(root, 'nested', 'ui.html'), '<p>UI</p>')
    await writeFile(path.join(outside, 'secret.js'), 'secret')
    await symlink(path.join(outside, 'secret.js'), path.join(root, 'escape.js'))
    await writeFile(path.join(missingRoot, 'manifest.json'), JSON.stringify({
      name: 'Missing Entry', id: 'local.missing-entry', api: '1.0.0', main: 'dist/code.js',
    }))
    const host = createPluginDirectoryHost()
    const opened = await host.take(root)
    assert.equal(opened.displayName, path.basename(root))
    assert.match(opened.manifestText, /Demo/)
    assert.deepEqual(host.allowedDomains(opened.grant), ['https://api.example.test'])
    const read = await host.read(opened.grant, ['code.js', 'nested/ui.html'])
    assert.equal(read.files['code.js'], 'figma.closePlugin()')
    assert.equal(read.files['nested/ui.html'], '<p>UI</p>')
    // #2678: read() fails closed on manifest.json, extensionless files, and undeclared siblings
    await assert.rejects(() => host.read(opened.grant, ['manifest.json']), /not declared/)
    await assert.rejects(() => host.read(opened.grant, ['json']), /not declared/)
    await assert.rejects(() => host.read(opened.grant, ['undeclared.js']), /not declared/)
    await assert.rejects(() => host.read(opened.grant, ['dist/code.js']), /not declared/)
    await assert.rejects(() => host.read(opened.grant, ['../secret.js']))
    await assert.rejects(() => readPluginFile(root, 'escape.js'))
    await assert.rejects(() => host.read('00000000-0000-4000-8000-000000000000', ['code.js']))
    const missingOpened = await host.take(missingRoot)
    await assert.rejects(() => host.read(missingOpened.grant, ['dist/code.js']), error =>
      error.code === 'PLUGIN_FILE_MISSING' && /Missing built plugin entry dist\/code\.js/.test(error.message) && !error.message.includes(missingRoot))
    host.clear()
    await assert.rejects(() => host.read(opened.grant, ['code.js']))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    await rm(missingRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('plugin ui window is sandboxed and only its messages reach the editor', async () => {
  assert.deepEqual(pluginUiSize(10, 9000), { width: 200, height: 800 })
  const wrapped = wrapPluginUiDocument('<main>Labels</main>')
  assert.match(wrapped, /connect-src 'none'/)
  assert.match(wrapped, /<main>Labels<\/main>/)
  assert.throws(() => jsonPluginMessage(undefined))
  assert.deepEqual(jsonPluginMessage({ type: 'create', count: 1 }), { type: 'create', count: 1 })
  const sent = []
  const windows = []
  const listeners = new Map()
  let requestPolicy
  let permissionPolicy
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = new EventEmitter()
        this.webContents.mainFrame = {}
        this.webContents.setWindowOpenHandler = () => {}
        this.webContents.send = (...args) => sent.push(args)
        this.destroyed = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) { this.url = url; return Promise.resolve() }
      setSize(width, height) { this.size = { width, height } }
      show() { this.visible = true }
      hide() { this.visible = false }
      close() { this.destroyed = true; this.emit('closed') }
    },
    session: { fromPartition() { return {
      setPermissionRequestHandler: handler => { permissionPolicy = handler },
      webRequest: { onBeforeRequest: handler => { requestPolicy = handler } },
    } } },
    ipcMain: { on: (name, fn) => listeners.set(name, fn), handle: (name, fn) => listeners.set(name, fn) },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (channel, value) => sent.push([channel, value]),
  })
  await host.open({ html: '<main>Labels</main>', width: 300, height: 220, title: 'Labeled rectangles', parent: { isDestroyed: () => false } })
  const window = windows[0]
  assert.equal(window.options.webPreferences.sandbox, true)
  assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.equal(window.options.webPreferences.contextIsolation, true)
  assert.match(window.url, /^data:text\/html/)
  requestPolicy({ url: 'https://example.test/plugin' }, result => assert.deepEqual(result, { cancel: true }))
  requestPolicy({ url: 'about:blank' }, result => assert.deepEqual(result, { cancel: false }))
  permissionPolicy(window.webContents, 'media', allowed => assert.equal(allowed, false))
  const listener = listeners.get('design-desktop:plugin-ui-message')
  listener({ sender: { id: 'other' }, senderFrame: window.webContents.mainFrame }, { pluginMessage: { type: 'nope' } })
  listener({ sender: window.webContents, senderFrame: {} }, { pluginMessage: { type: 'subframe-spoof' } })
  listener({ sender: window.webContents }, { pluginMessage: { type: 'missing-frame' } })
  assert.equal(sent.some(entry => entry[0] === 'design-desktop:plugin-ui-message'), false)
  listener({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, { pluginMessage: { type: 'create', count: 2 } })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-message', { pluginMessage: { type: 'create', count: 2 } }])

  const dropListener = listeners.get('design-desktop:plugin-ui-drop')
  const trustedDropEvent = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24z"/></svg>'
  const fileDrop = {
    clientX: 17,
    clientY: 29,
    files: [{ name: 'content.svg', type: 'image/svg+xml', base64: Buffer.from(svg).toString('base64') }],
    dropMetadata: { parentingStrategy: 'page' },
  }
  dropListener({ sender: { id: 'other' }, senderFrame: window.webContents.mainFrame }, { pluginDrop: fileDrop })
  dropListener({ sender: window.webContents, senderFrame: {} }, { pluginDrop: fileDrop })
  assert.equal(sent.some(entry => entry[0] === 'design-desktop:plugin-ui-drop'), false)
  dropListener(trustedDropEvent, { pluginDrop: fileDrop })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-drop', { pluginDrop: fileDrop }])

  const itemsDrop = { items: [{ type: 'image/svg+xml', data: svg }], dropMetadata: { parentingStrategy: 'immediate' } }
  dropListener(trustedDropEvent, { pluginDrop: itemsDrop })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-drop', {
    pluginDrop: { clientX: 0, clientY: 0, ...itemsDrop },
  }])
  dropListener(trustedDropEvent, { pluginDrop: { ...itemsDrop, files: fileDrop.files } })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-drop', {
    pluginDrop: { clientX: 0, clientY: 0, ...itemsDrop },
  }])
  const forwardedDrops = sent.length
  for (const pluginDrop of [
    {},
    { files: [] },
    ...['../icon.svg', 'dir\\image.svg', 'a\u202eexe.svg', '', 'C:icon.svg'].map(name =>
      ({ files: [{ ...fileDrop.files[0], name }] })),
    ...['<svg onload="run()"></svg>', '<svg><script>run()</script></svg>',
      '<svg><use href="https://example.org/x"/></svg>'].flatMap(data => [
        { items: [{ type: 'image/svg+xml', data }] },
        { files: [{ ...fileDrop.files[0], base64: Buffer.from(data).toString('base64') }] },
      ]),
    { ...fileDrop, dropMetadata: { label: 'x'.repeat(1024 * 1024) } },
    { items: [{ type: 'text/plain', data: 'x'.repeat(512 * 1024 - 4) }], dropMetadata: 'more' },
    { files: [{ name: 'bad.svg', type: 'text/html', base64: 'PHN2Zz4=' }] },
    { files: [{ name: 'bad.svg', type: 'image/svg+xml', base64: '***' }] },
    { files: [{ name: 'x'.repeat(256), type: 'image/svg+xml', base64: 'PHN2Zz4=' }] },
    { files: [{ name: 'large.svg', type: 'image/svg+xml', base64: Buffer.alloc(512 * 1024 + 1).toString('base64') }] },
    { files: ['a.txt', 'b.txt'].map(name => ({ name, type: 'text/plain', base64: Buffer.alloc(300 * 1024).toString('base64') })) },
    { files: Array.from({ length: 9 }, () => ({ name: 'a.svg', type: 'image/svg+xml', base64: 'YQ==' })) },
    { items: [{ type: 'text/html', data: '<script/>' }] },
  ]) {
    dropListener(trustedDropEvent, { pluginDrop })
  }
  assert.equal(sent.length, forwardedDrops)
  host.post({ type: 'created' })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-deliver', { pluginMessage: { type: 'created' } }])
  const titlebarHeight = process.platform === 'linux' ? 28 : 0
  if (process.platform === 'linux') assert.equal(window.options.frame, false)
  host.resize(321, 222)
  assert.deepEqual(window.size, { width: 321, height: 222 + titlebarHeight })
  host.resize(1000, 9000)
  assert.deepEqual(window.size, { width: 800, height: 800 + titlebarHeight })
  host.setVisible(false)
  assert.equal(window.visible, false)
  host.setVisible(true)
  assert.equal(window.visible, true)
  host.close()
  assert.equal(sent.some(entry => entry[0] === 'design-desktop:plugin-ui-closed'), false)
  const exact = '测'.repeat(Math.floor(PLUGIN_UI_BYTES / 3)) + 'x'.repeat(PLUGIN_UI_BYTES % 3)
  assert.equal(Buffer.byteLength(exact, 'utf8'), PLUGIN_UI_BYTES)
  await host.open({ html: exact })
  const encoded = windows.at(-1).url.split(',')[1]
  assert.ok(Buffer.from(encoded, 'base64').toString('utf8').includes(exact))
  assert.throws(() => wrapPluginUiDocument(exact + '!'), /UTF-8 bytes/)
  host.close()
})

test('startup scan enables declared plugins and ignores symlinks, duplicates and escapes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-scan-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-scan-out-'))
  const manifest = (name, id, extra = {}) => ({ name, id, api: '1.0.0', main: 'code.js', editorType: ['figma'], ...extra })
  try {
    const sample = await readFile(new URL('../../design-client/plugins/labeled-rectangles/manifest.json', import.meta.url), 'utf8')
    assert.equal(parseDeclaredPluginManifest(sample).id, 'futureox.sample.labeled-rectangles')
    assert.equal(parseDeclaredPluginManifest(sample).ui, 'ui.html')
    assert.equal(parseDeclaredPluginManifest(JSON.stringify(manifest('Inspector', 'local.inspector', { editorType: ['dev'] }))).id, 'local.inspector')
    assert.equal(parseDeclaredPluginManifest(JSON.stringify(manifest('Board', 'local.board', { editorType: ['figjam'] }))).id, 'local.board')
    assert.equal(parseDeclaredPluginManifest(JSON.stringify(manifest('Deck', 'local.deck', { editorType: ['slides'] }))).id, 'local.deck')
    assert.throws(() => parseDeclaredPluginManifest('{"name":"A","id":"a","api":"1","main":"code.js","editorType":["unknown"]}'), /manifest/)
    assert.throws(() => parseDeclaredPluginManifest('{"name":"A","id":"a","api":"1","main":"code.js","editorType":["figjam","dev"]}'), /manifest/)
    assert.deepEqual(await scanDeclaredPlugins(path.join(root, 'missing')), { plugins: [], skipped: 0, truncated: false })

    const plugins = path.join(root, 'plugins')
    await mkdir(plugins)
    await writeFile(path.join(plugins, 'notes.txt'), 'not a plugin')
    await writePlugin(path.join(plugins, 'b-second'), manifest('Second', 'local.second'))
    await writePlugin(path.join(plugins, 'a-first'), manifest('First', 'local.first', { ui: 'nested/ui.html' }), { 'code.js': 'first()', 'nested/ui.html': '<p>ok</p>' })
    await writePlugin(path.join(plugins, 'c-duplicate'), manifest('Duplicate', 'local.first'))
    await writePlugin(path.join(plugins, 'figjam-only'), manifest('FigJam only', 'local.figjam', { editorType: ['figjam'] }))
    await writePlugin(path.join(plugins, 'missing-main'), manifest('Missing', 'local.missing'), {})
    await mkdir(path.join(plugins, '.hidden'))
    await writeFile(path.join(plugins, '.hidden', 'manifest.json'), JSON.stringify(manifest('Hidden', 'local.hidden')))
    await writeFile(path.join(outside, 'secret.js'), 'secret')
    await mkdir(path.join(plugins, 'escape-link'))
    await writeFile(path.join(plugins, 'escape-link', 'manifest.json'), JSON.stringify(manifest('Escape', 'local.escape', { main: 'escape.js' })))
    await symlink(path.join(outside, 'secret.js'), path.join(plugins, 'escape-link', 'escape.js'))
    await symlink(outside, path.join(plugins, 'linked-dir'), 'dir')

    const scanned = await scanDeclaredPlugins(plugins)
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['local.first', 'local.second', 'local.figjam'])
    assert.equal(scanned.plugins[0].name, 'First')
    assert.equal(scanned.truncated, false)
    assert.equal(scanned.skipped, 3)
    assert.equal(JSON.stringify(scanned.plugins).includes('secret'), false)
    const linkedRoot = path.join(root, 'linked-root')
    await symlink(plugins, linkedRoot, 'dir')
    assert.deepEqual((await scanDeclaredPlugins(linkedRoot)).plugins.map(plugin => plugin.id), ['local.first', 'local.second', 'local.figjam'])
    const capped = await scanDeclaredPlugins(plugins, { enableLimit: 1, scanLimit: 1 })
    assert.deepEqual(capped.plugins.map(plugin => plugin.name), ['First'])
    assert.equal(capped.truncated, true)
    await assert.rejects(() => scanDeclaredPlugins(plugins, { scanLimit: 65 }), /Invalid plugin scan limit/)

    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scanned.plugins)
    assert.equal(enabled.length, 3)
    assert.equal(Object.hasOwn(enabled[0], 'root'), false)
    const read = await host.read(enabled[0].grant, ['code.js', 'nested/ui.html'])
    assert.equal(read.files['code.js'], 'first()')
    assert.equal(read.files['nested/ui.html'], '<p>ok</p>')
    await assert.rejects(() => host.read(enabled[0].grant, ['../secret.js']))
    const picked = await host.take(path.join(plugins, 'b-second'))
    assert.equal(picked.displayName, 'b-second')
    const replaced = await host.take(path.join(plugins, 'a-first'))
    await assert.rejects(() => host.read(picked.grant, ['code.js']))
    host.clear()
    await assert.rejects(() => host.read(replaced.grant, ['code.js']))
    assert.equal((await host.read(enabled[1].grant, ['code.js'])).files['code.js'], 'figma.closePlugin()')
    const again = host.enableDeclared([scanned.plugins[0]])
    assert.equal(again[0].grant, enabled[0].grant)
    await assert.rejects(() => host.read(enabled[1].grant, ['code.js']))
    assert.equal((await host.read(again[0].grant, ['code.js'])).files['code.js'], 'first()')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

async function writePlugin(dir, manifest, files = { 'code.js': 'figma.closePlugin()' }) {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(dir, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, body)
  }
}

test('desktop scan admits named UI and requires every declared page within its shared byte budget', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-ui-'))
  const manifest = { name: 'Named pages', id: 'named.pages', api: '1.0.0', main: 'code.js', ui: { import: 'nested/import.html', export: 'export.html' } }
  const files = { 'code.js': 'figma.closePlugin()', 'nested/import.html': '<p>Import</p>', 'export.html': '<p>Export</p>' }
  try {
    assert.deepEqual(parseDeclaredPluginManifest(JSON.stringify(manifest)).uiFiles, manifest.ui)
    assert.throws(() => parseDeclaredPluginManifest(JSON.stringify({ ...manifest, ui: { import: '../out.html' } })))
    await writePlugin(path.join(root, 'valid'), manifest, files)
    await writePlugin(path.join(root, 'missing'), { ...manifest, id: 'named.missing' }, { 'code.js': files['code.js'] })
    const page = '测'.repeat(100_000)
    await writePlugin(path.join(root, 'large'), { ...manifest, id: 'named.large' }, { ...files, 'nested/import.html': page, 'export.html': page })
    const scanned = await scanDeclaredPlugins(root)
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['named.pages'])
    assert.equal(scanned.skipped, 2)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const loaded = await host.read(enabled.grant, ['nested/import.html', 'export.html'])
    assert.deepEqual(loaded.files, { 'nested/import.html': '<p>Import</p>', 'export.html': '<p>Export</p>' })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('desktop scan counts a shared named UI file only once against PLUGIN_UI_BYTES (#4608)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-shared-ui-'))
  const sharedHtml = '<p>' + 'a'.repeat(520_130 - 7) + '</p>'
  assert.equal(Buffer.byteLength(sharedHtml, 'utf8'), 520_130)
  const sharedManifest = {
    name: 'Tolgee Shared UI',
    id: 'tolgee.shared.ui',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma', 'dev'],
    ui: { figma: 'ui.html', dev: './ui.html' },
  }
  try {
    await writePlugin(path.join(root, 'shared-ok'), sharedManifest, {
      'code.js': 'figma.showUI(__uiFiles__[figma.editorType])',
      'ui.html': sharedHtml,
    })
    await writePlugin(path.join(root, 'shared-over-limit'), { ...sharedManifest, id: 'tolgee.over.limit' }, {
      'code.js': 'figma.closePlugin()',
      'ui.html': 'x'.repeat(PLUGIN_UI_BYTES + 1),
    })
    await writePlugin(path.join(root, 'shared-plus-extra-over'), {
      ...sharedManifest,
      id: 'tolgee.plus.extra',
      ui: { figma: 'ui.html', dev: 'ui.html', extra: 'extra.html' },
    }, {
      'code.js': 'figma.closePlugin()',
      'ui.html': sharedHtml,
      'extra.html': 'x'.repeat(5_000),
    })
    const scanned = await scanDeclaredPlugins(root)
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['tolgee.shared.ui'])
    assert.equal(scanned.skipped, 2)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    const loaded = await host.read(enabled.grant, ['ui.html'])
    assert.equal(loaded.files['ui.html'], sharedHtml)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('desktop scan validates declared main, UI and Sketch files from metadata without reading content', async t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.skip('POSIX non-root file permissions required')
    return
  }
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-metadata-'))
  const figma = path.join(root, 'figma-metadata')
  const sketch = path.join(root, 'sketch-metadata', 'Contents', 'Sketch')
  const main = path.join(figma, 'code.js')
  const ui = path.join(figma, 'ui.html')
  const script = path.join(sketch, 'script.cocoascript')
  const unreadable = [main, ui, script]
  try {
    await writePlugin(figma, { name: 'Metadata', id: 'local.metadata', api: '1.0.0', main: 'code.js', ui: 'ui.html' }, {
      'code.js': 'figma.closePlugin()',
      'ui.html': '<p>UI</p>',
    })
    await mkdir(sketch, { recursive: true })
    await writeFile(path.join(sketch, 'manifest.json'), JSON.stringify({
      name: 'Sketch metadata',
      identifier: 'com.example.metadata',
      commands: [{ name: 'Run', identifier: 'run', script: 'script.cocoascript', handler: 'onRun' }],
    }))
    await writeFile(script, 'function onRun() {}')
    for (const file of unreadable) {
      await chmod(file, 0o000)
      await assert.rejects(() => readFile(file), error => error.code === 'EACCES' || error.code === 'EPERM')
    }
    const scanned = await scanDeclaredPlugins(root)
    assert.deepEqual(scanned.plugins.map(plugin => plugin.id), ['local.metadata', 'com.example.metadata'])
    assert.equal(scanned.skipped, 0)
    assert.deepEqual(scanned.plugins[1].sketchFiles, ['script.cocoascript'])
    for (const file of unreadable) await chmod(file, 0o600)
    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scanned.plugins)
    const grant = id => enabled.find(plugin => plugin.id === id).grant
    assert.deepEqual((await host.read(grant('local.metadata'), ['code.js', 'ui.html'])).files, {
      'code.js': 'figma.closePlugin()',
      'ui.html': '<p>UI</p>',
    })
    assert.equal((await host.read(grant('com.example.metadata'), ['script.cocoascript'])).files['script.cocoascript'], 'function onRun() {}')
  } finally {
    for (const file of unreadable) await chmod(file, 0o600).catch(() => {})
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('desktop plugin ids are stable for locally granted folders and safe JSON numbers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-ids-'))
  const base = { name: 'Local', api: '1.0.0', main: 'code.js' }
  try {
    await writePlugin(path.join(root, 'a'), base)
    await writePlugin(path.join(root, 'b'), base)
    await writePlugin(path.join(root, 'numeric'), { ...base, id: 738167123456 })
    await writePlugin(path.join(root, 'unsafe'), { ...base, id: Number.MAX_SAFE_INTEGER + 1 })
    const first = await scanDeclaredPlugins(root)
    const [a, b, numeric] = first.plugins.map(plugin => plugin.id)
    assert.match(a, /^futureox\.local\.folder:[0-9a-f]{64}$/)
    assert.notEqual(a, b)
    assert.equal(numeric, '738167123456')
    assert.equal(first.skipped, 1)
    await writePlugin(path.join(root, 'reserved'), { ...base, id: a })
    const again = await scanDeclaredPlugins(root)
    assert.deepEqual(again.plugins.map(plugin => plugin.id), [a, b, numeric])
    assert.equal(again.skipped, 2)
    const host = createPluginDirectoryHost()
    const picked = await host.take(path.join(root, 'a'))
    assert.equal(JSON.parse(picked.manifestText).id, a)
    assert.equal(picked.manifestText.includes(root), false)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('desktop folders load a bounded sibling TypeScript entry without executing its build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-source-'))
  const folder = path.join(root, 'source')
  const manifest = { name: 'Typed plugin', id: 'typed.plugin', api: '1.0.0', main: 'code.js' }
  try {
    await writePlugin(folder, manifest, {
      'code.ts': "const text: string = 'typed'; throw new Error(text)",
      'package.json': '{"scripts":{"build":"node build.mjs"}}',
      'build.mjs': "throw new Error('build was run')",
    })
    const found = await scanDeclaredPlugins(root)
    assert.equal(found.plugins[0].id, manifest.id)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(found.plugins)
    const read = () => host.read(enabled.grant, ['code.js'])
    const typed = (await read()).files['code.js']
    assert.match(typed, /const text\s*= 'typed'/)
    assert.match(typed, /throw new Error/)
    await assert.rejects(() => host.read(enabled.grant, ['code.ts']))
    await writeFile(path.join(folder, 'code.js'), 'figma.closePlugin("compiled")')
    assert.equal((await read()).files['code.js'], 'figma.closePlugin("compiled")')
    await rm(path.join(folder, 'code.js'))
    await writeFile(path.join(folder, 'code.ts'), "import { run } from './helper.js'; run()")
    await assert.rejects(read, error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED')
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
})

test('desktop folders resolve unbuilt dist entries inside a bounded source set', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-unbuilt-'))
  try {
    await writePlugin(path.join(root, 'bundled'), { name: 'Bundled', id: 'unbuilt.bundled', api: '1.0.0', main: 'dist/code.js', ui: 'dist/ui.html' }, {
      'plugin-src/code.ts': "const label: string = 'From plugin-src'; figma.closePlugin(label)",
      'src/unrelated.ts': 'figma.closePlugin("wrong file")',
      'ui-src/ui.html': '<p>UI from source</p>',
    })
    await writePlugin(path.join(root, 'typed-main'), { name: 'Typed main', id: 'unbuilt.typed-main', api: '1.0.0', main: 'src/code.ts' }, {
      'src/code.ts': "enum Kind { A = 'a' }; const label: Kind = Kind.A; figma.closePlugin(label)",
    })
    await writePlugin(path.join(root, 'js-source'), { name: 'JS source', id: 'unbuilt.js-source', api: '1.0.0', main: 'dist/core.js' }, {
      'plugin-src/core.js': 'figma.closePlugin("plain source")',
    })
    await writePlugin(path.join(root, 'jsx'), { name: 'JSX', id: 'unbuilt.jsx', api: '1.0.0', main: 'code.tsx' }, {
      'code.tsx': 'const label = <div/>',
    })
    await writePlugin(path.join(root, 'elsewhere'), { name: 'Elsewhere', id: 'unbuilt.elsewhere', api: '1.0.0', main: 'dist/code.js' }, {
      'nested/code.ts': 'figma.closePlugin("not a candidate")',
    })

    assert.equal(parseDeclaredPluginManifest(JSON.stringify({ name: 'TS', id: 'ts.main', api: '1.0.0', main: 'src/code.ts' })).main, 'src/code.ts')
    assert.equal(parseDeclaredPluginManifest(JSON.stringify({ name: 'TSX', id: 'tsx.main', api: '1.0.0', main: 'code.tsx' })).main, 'code.tsx')

    const found = await scanDeclaredPlugins(root)
    assert.deepEqual(found.plugins.map(plugin => plugin.id), ['unbuilt.bundled', 'unbuilt.js-source', 'unbuilt.jsx', 'unbuilt.typed-main'])
    assert.equal(found.skipped, 1)
    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(found.plugins)
    const grant = id => enabled.find(plugin => plugin.id === id).grant

    const bundled = await host.read(grant('unbuilt.bundled'), ['dist/code.js', 'dist/ui.html'])
    assert.match(bundled.files['dist/code.js'], /const label\s*= 'From plugin-src'/)
    assert.equal(bundled.files['dist/ui.html'], '<p>UI from source</p>')
    await assert.rejects(() => host.read(grant('unbuilt.bundled'), ['src/unrelated.ts']))

    const typed = (await host.read(grant('unbuilt.typed-main'), ['src/code.ts'])).files['src/code.ts']
    assert.match(typed, /var Kind/)
    assert.match(typed, /figma\.closePlugin\(label\)/)

    assert.equal((await host.read(grant('unbuilt.js-source'), ['dist/core.js'])).files['dist/core.js'], 'figma.closePlugin("plain source")')

    await assert.rejects(() => host.read(grant('unbuilt.jsx'), ['code.tsx']), error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('desktop folders reject unbuilt JavaScript module sources before QuickJS parses them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-js-source-'))
  try {
    await writePlugin(path.join(root, 'module-source'), {
      name: 'Module source', id: 'unbuilt.js-module-source', api: '1.0.0', main: 'dist/code.js',
    }, {
      'src/code.js': "import { PLUGIN_HEIGHT } from '@/constants'; figma.showUI(__html__, { height: PLUGIN_HEIGHT })",
    })
    const found = await scanDeclaredPlugins(root)
    assert.deepEqual(found.plugins.map(plugin => plugin.id), ['unbuilt.js-module-source'])
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(found.plugins)
    await assert.rejects(() => host.read(enabled.grant, ['dist/code.js']), error =>
      error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && /built JavaScript bundle/.test(error.message))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('#5307 desktop folders resolve Dominant Color-like build entries and UI html inside bounded sources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-dominant-'))
  try {
    await writePlugin(path.join(root, 'dominant-like'), {
      name: 'Dominant Color Toolkit 🎨', id: '744725347356614754', api: '1.0.0',
      main: 'build/code.js', ui: 'build/ui.html',
    }, {
      'src/plugin.ts': "const label: string = 'Dominant Color'; figma.closePlugin(label)",
      'src/ui.html': '<p>Dominant Color UI</p>',
      'src/ui.ts': 'export function render() {}',
      'src/other.ts': 'figma.closePlugin("undeclared")',
      'lib/plugin.ts': 'figma.closePlugin("outside bounded source dirs")',
    })
    await writePlugin(path.join(root, 'missing-like'), {
      name: 'Missing Dominant', id: 'dominant.missing', api: '1.0.0',
      main: 'build/code.js', ui: 'build/ui.html',
    }, {
      'src/other.ts': 'figma.closePlugin("not the declared entry")',
      'lib/plugin.ts': 'figma.closePlugin("not bounded")',
      'src/ui.html': '<p>Missing entry UI</p>',
    })
    assert.throws(() => parseDeclaredPluginManifest(JSON.stringify({
      name: 'Unsafe', id: 'dominant.unsafe', api: '1.0.0', main: '../outside.js', ui: 'build/ui.html',
    })), /Invalid plugin file/)

    const found = await scanDeclaredPlugins(root)
    assert.deepEqual(found.plugins.map(plugin => plugin.id), ['744725347356614754'])
    assert.equal(found.skipped, 1)
    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(found.plugins)
    const read = await host.read(enabled.grant, ['build/code.js', 'build/ui.html'])
    assert.match(read.files['build/code.js'], /const label\s*= 'Dominant Color'/)
    assert.doesNotMatch(read.files['build/code.js'], /: string/)
    assert.equal(read.files['build/ui.html'], '<p>Dominant Color UI</p>')
    await assert.rejects(() => host.read(enabled.grant, ['src/other.ts']), /not declared/)
    await assert.rejects(() => host.read(enabled.grant, ['lib/plugin.ts']), /not declared/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5322 #5326 #5289 desktop folders bundle bounded unbuilt module sources for Run', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-module-bundle-'))
  try {
    await writePlugin(path.join(root, 'dominant-like'), {
      name: 'Dominant Color Toolkit 🎨', id: '744725347356614754', api: '1.0.0',
      main: 'build/code.js', ui: 'build/ui.html',
    }, {
      'src/plugin.ts': "import { label } from './colors';\nimport { isArray } from 'util';\nfigma.showUI(__html__, { visible: false });\nfigma.closePlugin(isArray([label]) ? label : 'bad');",
      'src/colors.ts': "export interface RGB { r: number; g: number; b: number }\nexport const label: string = 'Dominant Color';",
      'src/ui.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="./ui.ts"></script></body></html>',
      'src/ui.ts': "import { label } from './colors';\ndocument.body.setAttribute('data-plugin', label);",
    })
    await writePlugin(path.join(root, 'polychrom-like'), {
      name: 'Polychrom', id: 'polychrom.like', api: '1.0.0',
      main: 'dist/api.js', ui: 'dist/index.html',
    }, {
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~utils/*': ['src/utils/*'] } } }),
      'src/api/index.ts': "import { render } from './services/render.ts';\nimport { format } from '~utils/format.ts';\nfigma.showUI(__html__, { width: 328 });\nfigma.closePlugin(format(render()));",
      'src/api/services/render.ts': "export function render(): string { return 'polychrom'; }",
      'src/utils/format.ts': "export function format(value: string): string { return value.toUpperCase(); }",
      'src/ui/index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="./index.tsx"></script></body></html>',
      'src/ui/index.tsx': 'export function App() { return null }',
    })
    await writePlugin(path.join(root, 'include-like'), {
      name: 'Include – Accessibility Annotations', id: 'include.like', api: '1.0.0',
      main: 'dist/code.js', ui: 'dist/ui.html',
    }, {
      'src/code.js': "import { PLUGIN_HEIGHT } from '@/constants';\nfigma.showUI(__html__, { height: PLUGIN_HEIGHT });",
      'src/constants/index.js': 'export const PLUGIN_HEIGHT = 518;',
      'src/ui.html': '<!doctype html><html><body><div id="root">Include annotations</div></body></html>',
    })
    await writePlugin(path.join(root, 'missing-module'), {
      name: 'Missing module', id: 'missing.module', api: '1.0.0', main: 'build/code.js', ui: 'build/ui.html',
    }, {
      'src/plugin.ts': "import { value } from './missing';\nfigma.closePlugin(value);",
      'src/ui.html': '<div id="root"></div>',
    })
    await writePlugin(path.join(root, 'unsafe-ui'), {
      name: 'Unsafe UI', id: 'unsafe.ui', api: '1.0.0', main: 'code.js', ui: 'ui.html',
    }, {
      'code.js': 'figma.showUI(__html__);',
      'src/ui.html': '<script src="../../secret.ts"></script><div id="root"></div>',
    })

    const found = await scanDeclaredPlugins(root)
    assert.deepEqual(found.plugins.map(plugin => plugin.id).sort(), ['744725347356614754', 'include.like', 'missing.module', 'polychrom.like', 'unsafe.ui'])
    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(found.plugins)
    const grant = id => enabled.find(plugin => plugin.id === id).grant

    const dominant = await host.read(grant('744725347356614754'), ['build/code.js', 'build/ui.html'])
    assert.match(dominant.files['build/code.js'], /Dominant Color/)
    assert.doesNotMatch(dominant.files['build/code.js'], /\bimport\s+.*from\s+['"]/)
    assert.doesNotThrow(() => new Script(dominant.files['build/code.js']))
    assert.match(dominant.files['build/ui.html'], /<script>[\s\S]*Dominant Color[\s\S]*<\/script>/)
    assert.doesNotMatch(dominant.files['build/ui.html'], /src="\.\/ui\.ts"/)

    const polychrom = await host.read(grant('polychrom.like'), ['dist/api.js', 'dist/index.html'])
    assert.match(polychrom.files['dist/api.js'], /polychrom/)
    assert.doesNotThrow(() => new Script(polychrom.files['dist/api.js']))
    assert.match(polychrom.files['dist/index.html'], /<script>[\s\S]*App[\s\S]*<\/script>/)
    assert.doesNotMatch(polychrom.files['dist/index.html'], /src="\.\/index\.tsx"/)

    const include = await host.read(grant('include.like'), ['dist/code.js', 'dist/ui.html'])
    assert.match(include.files['dist/code.js'], /518/)
    assert.doesNotThrow(() => new Script(include.files['dist/code.js']))
    assert.equal(include.files['dist/ui.html'], '<!doctype html><html><body><div id="root">Include annotations</div></body></html>')

    await assert.rejects(
      () => host.read(grant('missing.module'), ['build/code.js']),
      error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && /built JavaScript bundle/.test(error.message),
    )
    await assert.rejects(
      () => host.read(grant('unsafe.ui'), ['ui.html']),
      error => error.code === 'PLUGIN_SOURCE_UNSUPPORTED' && error.reason === 'path',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('plugin catalog watcher closes self-renamed Windows extended-length paths and refreshes on removal', async () => {
  const folder = 'C:\\Users\\Demo\\AppData\\plugins\\late\\dist'
  assert.equal(isWatchedFolderSelfRename(folder, '\\\\?\\C:\\Users\\Demo\\AppData\\plugins\\late\\dist', 'win32'), true)
  assert.equal(isWatchedFolderSelfRename(folder, '\\\\?\\c:\\users\\demo\\appdata\\plugins\\late\\dist', 'win32'), true)
  assert.equal(isWatchedFolderSelfRename('\\\\server\\share\\plugins\\late', '\\\\?\\UNC\\SERVER\\share\\plugins\\late', 'win32'), true)
  assert.equal(isWatchedFolderSelfRename(folder, '\\\\?\\C:\\Users\\Demo\\AppData\\plugins\\other\\dist', 'win32'), false)
  assert.equal(isWatchedFolderSelfRename(folder, 'code.js', 'win32'), false)
  assert.equal(isWatchedFolderSelfRename('/tmp/plugins/late', 'late', 'linux'), true)
  assert.equal(isWatchedFolderSelfRename('/tmp/plugins/late', null, 'linux'), true)

  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-watch-'))
  const pluginsDir = path.join(root, 'plugins')
  const late = path.join(pluginsDir, 'late')
  await mkdir(path.join(late, 'dist'), { recursive: true })
  await writeFile(path.join(late, 'manifest.json'), JSON.stringify({ name: 'Late', id: 'local.late', api: '1.0.0', main: 'dist/code.js' }))
  await writeFile(path.join(late, 'dist', 'code.js'), 'figma.closePlugin()')

  let latest = []
  let watcher
  let resolveRemoved
  let removalDeadline
  const removed = new Promise(resolve => { resolveRemoved = resolve })
  watcher = createPluginCatalogWatcher(root, async () => {
    const watchFolders = new Set()
    const scanned = await scanDeclaredPlugins(pluginsDir, { watchFolders })
    latest = scanned.plugins
    watcher.update(watchFolders)
    if (latest.length === 0) resolveRemoved()
  })
  try {
    const initialFolders = new Set()
    const initial = await scanDeclaredPlugins(pluginsDir, { watchFolders: initialFolders })
    latest = initial.plugins
    assert.equal(latest.length, 1)
    watcher.update(initialFolders)
    await rm(late, { recursive: true })
    await Promise.race([
      removed,
      // The debounced rescan runs after fs.watch starts. Parallel desktop
      // suites can delay the FSEvents delivery past the old 3 s ceiling, so
      // keep a bounded but load-tolerant deadline; a real missed event still
      // fails here instead of becoming a silent pass.
      new Promise((_, reject) => {
        removalDeadline = setTimeout(() => reject(new Error('Plugin removal did not trigger catalog refresh')), 10_000)
      }),
    ])
    assert.deepEqual(latest, [])
  } finally {
    clearTimeout(removalDeadline)
    watcher.close()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('plugin catalog watcher rescans once after adding watches so a removal in that gap is not lost', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-watch-'))
  const pluginsDir = path.join(root, 'plugins')
  const late = path.join(pluginsDir, 'late')
  await mkdir(path.join(late, 'dist'), { recursive: true })
  await writeFile(path.join(late, 'manifest.json'), JSON.stringify({ name: 'Late', id: 'local.late', api: '1.0.0', main: 'dist/code.js' }))
  await writeFile(path.join(late, 'dist', 'code.js'), 'figma.closePlugin()')

  // Model the startup gap deterministically. An OS notification would make
  // this test pass without reconciliation, or cause a second real refresh.
  // The preceding test exercises actual directory notifications.
  const active = new Set()
  const silentWatch = folder => {
    assert.ok(!active.has(folder))
    active.add(folder)
    return Object.assign(new EventEmitter(), { close() { active.delete(folder) } })
  }
  let refreshes = 0
  let latest = []
  let watcher
  watcher = createPluginCatalogWatcher(root, async () => {
    refreshes += 1
    const watchFolders = new Set()
    latest = (await scanDeclaredPlugins(pluginsDir, { watchFolders })).plugins
    watcher.update(watchFolders)
  }, silentWatch)
  try {
    const initialFolders = new Set()
    latest = (await scanDeclaredPlugins(pluginsDir, { watchFolders: initialFolders })).plugins
    assert.equal(latest.length, 1)
    watcher.update(initialFolders)
    // Removed while the watches just created may not be delivering events yet.
    await rm(late, { recursive: true })
    const deadline = Date.now() + 3000
    while (latest.length !== 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
    assert.deepEqual(latest, [], 'a removal that no watch reported must still leave the catalog')
    // An unchanged catalog adds no watch, so the reconciliation settles instead of rescanning forever.
    const settled = refreshes
    await new Promise(resolve => setTimeout(resolve, 750))
    assert.equal(refreshes, settled)
    assert.equal(settled, 1)
    assert.ok(!active.has(late))
  } finally {
    watcher.close()
    assert.equal(active.size, 0)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('plugin catalog watcher reconciles registration gaps, errors and replacements without polling', async () => {
  const watches = new Map()
  const waits = []
  let scans = 0
  const folder = path.join('profile', 'plugins', 'late')
  const folders = new Set([folder])
  const watcher = createPluginCatalogWatcher('profile', () => {
    scans++
    watcher.update(folders)
    waits.shift()?.()
  }, (dir, options, listener) => {
    const handle = new EventEmitter()
    handle.close = () => { handle.closed = true }
    handle.on('change', listener)
    watches.set(dir, handle)
    return handle
  })
  const nextScan = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing catalog reconciliation')), 3000)
    waits.push(() => { clearTimeout(timer); resolve() })
  })
  try {
    watcher.update(folders)
    const first = watches.get(folder)
    folders.clear() // disappearing during registration produces no fs event
    await nextScan()
    assert.equal(first.closed, true)
    folders.add(folder)
    watches.get('profile').emit('change', 'rename', 'plugins')
    await nextScan()
    await nextScan() // one reconciliation for the newly created folder
    const replacement = watches.get(folder)
    replacement.emit('error', new Error('watch invalidated'))
    await nextScan()
    assert.equal(replacement.closed, true)
    assert.notEqual(watches.get(folder), replacement)
    replacement.emit('change', 'rename', 'late')
    const recovered = watches.get(folder)
    recovered.emit('change', 'change', 'manifest.json')
    await nextScan()
    assert.equal(recovered.closed, undefined)
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(scans, 5)
  } finally { watcher.close() }
})

test('plugin catalog watcher does not rescan without end for a folder whose watch cannot start', async t => {
  // The date decides when a failed watch is tried again. Keep it still so the
  // rescans below cannot drift past that delay.
  t.mock.timers.enable({ apis: ['Date'] })
  const profile = '/catalog/profile', listed = '/catalog/still-listed'
  // The folder stays in the catalog. Its watch fails the way fs.watch reports
  // one it cannot start: an error event right after creation.
  const attempts = new Map()
  const failingWatch = folder => {
    attempts.set(folder, (attempts.get(folder) ?? 0) + 1)
    const watcher = Object.assign(new EventEmitter(), { close() {} })
    process.nextTick(() => watcher.emit('error', new Error('watch failed')))
    return watcher
  }
  let refreshes = 0
  let watcher
  watcher = createPluginCatalogWatcher(profile, async () => {
    refreshes += 1
    watcher.update(new Set([listed]))
  }, failingWatch)
  try {
    watcher.update(new Set([listed]))
    // One rescan tells whether the folder is gone.
    const deadline = performance.now() + 1000
    while (refreshes < 1 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(refreshes, 1)
    // It is still listed. Its watch failed, so the rescans do not try it again.
    await new Promise(resolve => setTimeout(resolve, 750))
    assert.equal(refreshes, 1)
    assert.equal(attempts.get(listed), 1)
    assert.equal(attempts.get(profile), 1)
    // The first scan after the retry delay tries again.
    t.mock.timers.setTime(Date.now() + 6000)
    watcher.update(new Set([listed]))
    assert.equal(attempts.get(listed), 2)
    assert.equal(attempts.get(profile), 2)
  } finally {
    watcher.close()
  }
})

// ---- #2677 / #2678 / #2679 Desktop Security & Lifecycle Regression Tests ----

test('#2677 plugin UI CSP resists <!--<head>--> comment injection and blocks data:/javascript:/file: navigations + preload IPC after navigation', async () => {
  // Comment injection before real <head>
  const commented = wrapPluginUiDocument('<!--<head>--><head><script>alert(1)</script></head>')
  const cspIdx = commented.indexOf('http-equiv="Content-Security-Policy"')
  const commentEnd = commented.indexOf('-->')
  const realHead = commented.indexOf('<head>', commentEnd)
  assert.ok(cspIdx > realHead, 'CSP meta must be injected into the real <head>, not inside the comment')

  // Unclosed comment before fragment must not trap CSP
  const unclosed = wrapPluginUiDocument('<!-- unclosed <head> comment')
  assert.ok(unclosed.indexOf('http-equiv="Content-Security-Policy"') < unclosed.indexOf('<!--'))

  // <template><head> and quoted attribute must not trap CSP; body tag starts synthetic <head> before it
  const templated = wrapPluginUiDocument('<div data-x="<head>"></div><template><head></head></template><head><p>ok</p></head>')
  assert.ok(templated.indexOf('http-equiv="Content-Security-Policy"') >= 0)
  assert.ok(templated.indexOf('http-equiv="Content-Security-Policy"') < templated.indexOf('<div'))

  // Navigation lock + response-header CSP + IPC revocation
  const sent = []
  const windows = []
  const listeners = new Map()
  let requestPolicy
  let headersPolicy
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        this.destroyed = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) {
        this.url = url
        this.webContents.mainFrame.url = url
        return Promise.resolve()
      }
      close() { this.destroyed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return {
          setPermissionRequestHandler() {},
          webRequest: {
            onBeforeRequest: fn => { requestPolicy = fn },
            onHeadersReceived: fn => { headersPolicy = fn },
          },
        }
      },
    },
    ipcMain: { on: (c, fn) => listeners.set(c, fn), handle: (c, fn) => listeners.set(c, fn) },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (c, v) => sent.push([c, v]),
    network: () => ({ fetch: async () => ({ status: 200, headers: {}, url: 'https://api.example.test', base64: '' }), close() {} }),
  })

  await host.open({ html: '<!--<head>--><head></head><body>ok</body>', allowedDomains: ['https://api.example.test'] })
  const win = windows[0]

  // Response header enforces CSP
  assert.equal(typeof headersPolicy, 'function')
  let enforcedHeaders
  headersPolicy({ responseHeaders: { 'Content-Security-Policy': ['default-src *'] } }, res => { enforcedHeaders = res })
  assert.deepEqual(enforcedHeaders.responseHeaders['Content-Security-Policy'], [PLUGIN_UI_CSP])

  // Initial URL permitted; foreign data:text/html, javascript:, file:, and remote navigations blocked
  requestPolicy({ url: win.url, resourceType: 'mainFrame' }, res => assert.deepEqual(res, { cancel: false }))
  for (const blocked of [
    'data:text/html,<script>evil()</script>',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://evil.test/',
  ]) {
    requestPolicy({ url: blocked, resourceType: 'mainFrame' }, res => assert.deepEqual(res, { cancel: true }))
  }

  // will-navigate / will-redirect / will-attach-webview unconditionally call preventDefault
  for (const evtName of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    let prevented = false
    win.webContents.emit(evtName, { preventDefault: () => { prevented = true } }, 'data:text/html,<p>x</p>')
    assert.equal(prevented, true, `${evtName} must prevent navigation`)
  }

  // Active initial URL allowed on plugin-ui-fetch
  const fetchHandler = listeners.get('design-desktop:plugin-ui-fetch')
  const msgHandler = listeners.get('design-desktop:plugin-ui-message')
  const trustedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  assert.equal((await fetchHandler(trustedEvent, { url: 'https://api.example.test' })).ok, true)

  // Spoofed/navigated senderFrame URL is rejected
  const navigatedEvent = { sender: win.webContents, senderFrame: { url: 'data:text/html,<p>evil</p>' } }
  assert.equal((await fetchHandler(navigatedEvent, { url: 'https://api.example.test' })).ok, false)

  // If did-navigate fires to a foreign URL, preload IPC is permanently revoked
  win.webContents.emit('did-navigate', {}, 'data:text/html,<p>evil</p>')
  assert.equal((await fetchHandler(trustedEvent, { url: 'https://api.example.test' })).ok, false)
  const beforeMsgs = sent.length
  msgHandler(trustedEvent, { pluginMessage: { hijack: true } })
  assert.equal(sent.length, beforeMsgs)
  host.close()
})

test('#2679 plugin UI supports headless visible:false, queues early post() before load finishes, and preserves Uint8Array up to 4 MiB', async () => {
  const sent = []
  const windows = []
  let resolveLoad
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          send: (...args) => sent.push(args),
        })
        this.destroyed = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) {
        this.url = url
        this.webContents.mainFrame.url = url
        return new Promise(resolve => { resolveLoad = resolve })
      }
      close() { this.destroyed = true; this.emit('closed') }
    },
    session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
    ipcMain: { on() {}, handle() {} },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
  })

  const opening = host.open({ html: '<p>headless</p>', visible: false })
  assert.equal(windows[0].options.show, false)
  // Post before loadURL settles — must queue instead of dropping
  const payload = new Uint8Array(128 * 1024)
  payload[0] = 0x89
  payload[payload.length - 1] = 0x42
  host.post({ type: 'export', bytes: payload })
  assert.equal(sent.length, 0)
  resolveLoad()
  await opening
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'design-desktop:plugin-ui-deliver')
  assert.ok(sent[0][1].pluginMessage.bytes instanceof Uint8Array)
  assert.equal(sent[0][1].pluginMessage.bytes.length, 128 * 1024)
  assert.equal(sent[0][1].pluginMessage.bytes[0], 0x89)
  assert.equal(sent[0][1].pluginMessage.bytes[payload.length - 1], 0x42)

  // jsonPluginMessage strips __proto__ and enforces 4 MiB cap
  const sanitized = jsonPluginMessage(JSON.parse('{"ok":1,"__proto__":{"polluted":true}}'))
  assert.equal(sanitized.ok, 1)
  assert.equal(Object.hasOwn(sanitized, '__proto__'), false)
  assert.throws(() => jsonPluginMessage(new Uint8Array(5 * 1024 * 1024)), /exceeds 4 MiB/)
  host.close()
})

test('#2678 plugins-ui-open and plugins-fetch derive allowedDomains strictly from host grant and reject caller-supplied allowedDomains', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-ipc-plugin-'))
  try {
    await writePlugin(path.join(root, 'plugins', 'good'), {
      name: 'Good Plugin', id: 'good.plugin', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      networkAccess: { allowedDomains: ['https://api.example.test'], devAllowedDomains: ['http://localhost:3000'] },
    }, { 'code.js': 'figma.closePlugin()', 'ui.html': '<p>Hi</p>' })
    const handlers = new Map()
    const win = { isDestroyed: () => false, webContents: { send() {} } }
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: class extends EventEmitter {
        constructor(options) {
          super()
          this.options = options
          this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} })
        }
        isDestroyed() { return false }
        loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve() }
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

    const listed = await handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 1)
    const grant = listed.plugins[0].grant

    for (const [method, code] of [['set-enabled', 'PLUGIN_ENABLE_INVALID'], ['remove', 'PLUGIN_REMOVE_INVALID'], ['reveal', 'PLUGIN_REVEAL_INVALID']]) {
      const input = { grant: '-'.repeat(36), ...(method === 'set-enabled' ? { enabled: true } : {}) }
      await assert.rejects(handlers.get('plugins-' + method)(input), { code })
    }
    await assert.rejects(handlers.get('plugins-ui-close')({ grant: '-'.repeat(36) }), /grant is invalid/)
    // Caller-supplied allowedDomains MUST be rejected by strict record() validation
    await assert.rejects(
      () => handlers.get('plugins-ui-open')({ html: '<p>x</p>', allowedDomains: ['https://evil.test'] }),
      /Invalid desktop request/,
    )

    // Opening with a valid host grant succeeds without caller allowedDomains
    const opened = await handlers.get('plugins-ui-open')({ html: '<p>x</p>', visible: false, grant })
    assert.equal(opened.status, 'ok')

    // plugins-fetch refuses disallowed domains and never honors devAllowedDomains in production
    await assert.rejects(
      () => handlers.get('plugins-fetch')({ grant, url: 'https://evil.test/x', method: 'GET' }),
      /network permissions/,
    )
    await assert.rejects(
      () => handlers.get('plugins-fetch')({ grant, url: 'http://localhost:3000/dev', method: 'GET' }),
      /network permissions/,
    )
    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#2679 desktop folder loader admits .sketchplugin bundles and 65-80 char Figma plugin names', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-scan-'))
  try {
    const longName = 'A'.repeat(78)
    await writePlugin(path.join(root, 'long-name'), {
      name: longName, id: 'local.long-name', api: '1.0.0', main: 'code.js',
    })
    const sketchDir = path.join(root, 'Demo.sketchplugin', 'Contents', 'Sketch')
    await mkdir(sketchDir, { recursive: true })
    await writeFile(path.join(sketchDir, 'manifest.json'), JSON.stringify({
      name: 'Demo Sketch',
      identifier: 'com.example.demo.sketch',
      commands: [{ name: 'Run Demo', identifier: 'run-demo', script: 'script.cocoascript', handler: 'onRun' }],
    }))
    await writeFile(path.join(sketchDir, 'script.cocoascript'), 'function onRun(context) { context.document.selectedPage }')
    await writeFile(path.join(sketchDir, 'helper.js'), 'module.exports = { ok: true }')

    const scanned = await scanDeclaredPlugins(root)
    assert.deepEqual(scanned.plugins.map(p => p.id), ['com.example.demo.sketch', 'local.long-name'])
    assert.equal(scanned.plugins[1].name, longName)
    assert.deepEqual(scanned.plugins[0].sketchFiles, ['helper.js', 'script.cocoascript'])
    assert.equal(scanned.plugins[0].manifestPath, 'Contents/Sketch/manifest.json')

    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scanned.plugins)
    const sketchEntry = enabled.find(p => p.id === 'com.example.demo.sketch')
    const read = await host.read(sketchEntry.grant, ['script.cocoascript', 'helper.js'])
    assert.match(read.files['script.cocoascript'], /onRun/)
    assert.match(read.files['helper.js'], /ok: true/)
    await assert.rejects(() => host.read(sketchEntry.grant, ['manifest.json']), /not declared/)

    // Direct picker take() also supports .sketchplugin folders
    const picked = await host.take(path.join(root, 'Demo.sketchplugin'))
    assert.equal(picked.manifestPath, 'Contents/Sketch/manifest.json')
    assert.deepEqual(picked.sketchFiles, ['helper.js', 'script.cocoascript'])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function buildCraftedZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const data = entry.data
    const declaredUncompressed = entry.declaredUncompressed ?? data.length
    const declaredCompressed = entry.declaredCompressed ?? data.length
    const method = entry.method ?? 0
    const crc = entry.crc ?? 0
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(declaredCompressed >>> 0, 18)
    local.writeUInt32LE(declaredUncompressed >>> 0, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)

    const cd = Buffer.alloc(46 + nameBytes.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt32LE(crc >>> 0, 16)
    cd.writeUInt32LE(declaredCompressed >>> 0, 20)
    cd.writeUInt32LE(declaredUncompressed >>> 0, 24)
    cd.writeUInt16LE(nameBytes.length, 28)
    cd.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(cd, 46)
    centrals.push(cd)
    offset += local.length + data.length
  }
  const cdBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, cdBuf, eocd])
}

test('#2677 desktop archive extractor rejects forged originalSize=0 STORED and DEFLATE zip bombs fail-closed', () => {
  // Forged originalSize = 0 on STORED entry
  const storedBomb = buildCraftedZip([
    { name: 'code.js', method: 0, data: Buffer.alloc(2 * 1024 * 1024, 0x41), declaredUncompressed: 0 },
  ])
  assert.throws(() => extractPluginArchiveBytes(storedBomb), /size mismatch|exceeds/)

  // 16 MiB DEFLATE bomb with forged originalSize = 0
  const deflatedBomb = deflateRawSync(Buffer.alloc(16 * 1024 * 1024, 0))
  const bombZip = buildCraftedZip([
    { name: 'code.js', method: 8, data: deflatedBomb, declaredCompressed: deflatedBomb.length, declaredUncompressed: 0 },
  ])
  assert.throws(() => extractPluginArchiveBytes(bombZip), /expands too far|exceeds|size mismatch/)
})

test('stored plugin entry is independent of the public caller’s archive buffer', () => {
  const data = Buffer.from('original bytes')
  const archive = buildCraftedZip([{ name: 'code.js', data, crc: crc32(data) }])
  const entries = extractPluginArchiveBytes(archive)
  archive.fill(0)
  assert.deepEqual(entries.get('code.js'), data)
})

test('desktop catalog, folder picker and archive picker read a single bundled Figma UI script as text', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-ui-bundle-'))
  const dir = path.join(root, 'Lucidi')
  const archived = path.join(root, 'Lucidi.zip')
  const manifestText = JSON.stringify({ name: 'Local bundled panel', id: 'local.bundled-panel', api: '1.0.0',
    main: 'build/main.js', ui: 'build/ui.js', networkAccess: { allowedDomains: ['none'] } })
  const source = 'void "panel text";\n'
  const entries = [['manifest.json', manifestText], ['build/main.js', 'figma.closePlugin()'], ['build/ui.js', source]]
  const host = createPluginDirectoryHost()
  try {
    await mkdir(path.join(dir, 'build'), { recursive: true })
    for (const [name, data] of entries) await writeFile(path.join(dir, name), data)
    await writeFile(archived, buildCraftedZip(entries.map(([name, text]) => {
      const data = Buffer.from(text)
      return { name: 'Lucidi/' + name, data, crc: crc32(data) }
    })))
    const { plugins } = await scanDeclaredPlugins(root)
    assert.deepEqual(plugins.map(plugin => plugin.id), ['local.bundled-panel'])
    const catalog = host.enableDeclared(plugins)[0]
    assert.equal((await host.read(catalog.grant, ['build/ui.js'])).files['build/ui.js'], source)
    for (const open of [() => host.take(dir), () => host.takeArchive(archived)]) {
      const picked = await open()
      assert.equal(picked.manifestText, manifestText)
      assert.deepEqual(host.allowedDomains(picked.grant), [])
      assert.equal((await host.read(picked.grant, ['build/ui.js'])).files['build/ui.js'], source)
    }
    assert.throws(() => parseDeclaredPluginManifest(manifestText.replace('build/ui.js', 'build/ui.css')), /Invalid plugin UI/)
    assert.throws(() => parseDeclaredPluginManifest(manifestText.replace('"build/ui.js"', '{"main":"build/ui.js"}')), /Invalid plugin UI/)
  } finally {
    host.clear()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#4699 #4702 plugin-ui-preload intercepts outgoing pluginMessage/pluginDrop without self-echo onto window.onmessage', async () => {
  const vm = await import('node:vm')
  const preloadPath = fileURLToPath(new URL('../src/plugin-ui-preload.cjs', import.meta.url))
  const preloadCode = await readFile(preloadPath, 'utf8')

  const ipcSent = []
  const ipcHandlers = new Map()
  const deliveredToGuest = []
  let onmessageHandler = null

  function nativePostMessage(data) {
    const event = { data, source: fakeWindow }
    if (typeof onmessageHandler === 'function') onmessageHandler(event)
    for (const fn of messageListeners) fn(event)
  }
  const messageListeners = []
  function FakeWindow() {}
  FakeWindow.prototype.postMessage = nativePostMessage

  const fakeWindow = Object.create(FakeWindow.prototype)
  fakeWindow.Window = FakeWindow
  fakeWindow.top = fakeWindow
  fakeWindow.parent = fakeWindow
  fakeWindow.location = { protocol: 'data:' }
  fakeWindow.fetch = async () => { throw new Error('unexpected fetch') }
  fakeWindow.addEventListener = (type, fn) => {
    if (type === 'message') messageListeners.push(fn)
  }
  Object.defineProperty(fakeWindow, 'onmessage', {
    get: () => onmessageHandler,
    set: fn => { onmessageHandler = fn },
    configurable: true,
  })

  const electronStub = {
    contextBridge: {
      exposeInMainWorld(name, value) {
        fakeWindow[name] = value
      },
      executeInMainWorld({ func }) {
        vm.runInContext(`(${func.toString()})()`, vm.createContext({
          window: fakeWindow,
          Object,
          Reflect,
          Request: globalThis.Request,
          Response: globalThis.Response,
          URL: globalThis.URL,
          Uint8Array,
          TypeError,
          atob: globalThis.atob,
          btoa: globalThis.btoa,
        }))
      },
    },
    ipcRenderer: {
      send(channel, payload) { ipcSent.push([channel, payload]) },
      on(channel, listener) { ipcHandlers.set(channel, listener) },
      invoke() { return Promise.resolve({ ok: false, error: 'blocked' }) },
    },
  }

  // Preload runs in an isolated world whose window.postMessage stays native
  // while main-world window.postMessage is wrapped by executeInMainWorld.
  const preloadWindow = {
    top: null,
    location: fakeWindow.location,
    postMessage: nativePostMessage,
  }
  preloadWindow.top = preloadWindow

  const wrapper = vm.runInNewContext(`(function(require, window) {\n${preloadCode}\n})`, { Object, Set })
  wrapper(id => {
    if (id === 'electron') return electronStub
    throw new Error(`unexpected require: ${id}`)
  }, preloadWindow)

  // Private bridge helpers must be cleaned off main-world window.
  assert.equal('__futureoxPluginPost' in fakeWindow, false)
  assert.equal('__futureoxPluginFetch' in fakeWindow, false)

  fakeWindow.onmessage = ev => deliveredToGuest.push(ev.data)

  // 1. PromisingArtist (#4699 Variables Import): UI -> plugin RPC call must NOT self-echo onto window.onmessage.
  fakeWindow.parent.postMessage({ pluginMessage: { type: 'call', transactionID: 'UI0', func: 'importFiles', args: [] } }, '*')
  // 2. EventEmitter.ask (#4702 Measure): UI -> plugin selection query must NOT self-echo onto window.onmessage.
  fakeWindow.parent.postMessage({ pluginMessage: { name: 'current selection', data: null } }, '*')
  // 3. Plugin drop payload must forward via IPC without self-echo.
  fakeWindow.parent.postMessage({ pluginDrop: { items: [{ type: 'text/plain', data: 'a' }] } }, '*')
  assert.equal(deliveredToGuest.length, 0)
  assert.deepEqual(structuredClone(ipcSent), [
    ['design-desktop:plugin-ui-message', { pluginMessage: { type: 'call', transactionID: 'UI0', func: 'importFiles', args: [] } }],
    ['design-desktop:plugin-ui-message', { pluginMessage: { name: 'current selection', data: null } }],
    ['design-desktop:plugin-ui-drop', { pluginDrop: { items: [{ type: 'text/plain', data: 'a' }] } }],
  ])

  // 4. Host -> UI delivery reaches window.onmessage cleanly and never loops back to ipcRenderer.send.
  const deliver = ipcHandlers.get('design-desktop:plugin-ui-deliver')
  assert.equal(typeof deliver, 'function')
  deliver({}, { pluginMessage: { type: 'return', transactionID: 'UI0', value: { imported: 2 } } })
  assert.deepEqual(structuredClone(deliveredToGuest), [
    { pluginMessage: { type: 'return', transactionID: 'UI0', value: { imported: 2 } } },
  ])
  assert.equal(ipcSent.length, 3)

  // 5. Ordinary non-plugin window.postMessage still dispatches to window listeners without hitting IPC.
  fakeWindow.postMessage({ type: 'internal-scheduler-tick' }, '*')
  assert.deepEqual(structuredClone(deliveredToGuest[1]), { type: 'internal-scheduler-tick' })
  assert.equal(ipcSent.length, 3)

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24z"/></svg>'
  const file = new File([svg], 'content.svg', { type: 'image/svg+xml' })
  fakeWindow.parent.postMessage({
    pluginDrop: { clientX: 31, clientY: 47, files: [file], dropMetadata: { parentingStrategy: 'immediate' } },
  }, '*')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(structuredClone(ipcSent.at(-1)), [
    'design-desktop:plugin-ui-drop',
    {
      pluginDrop: {
        clientX: 31,
        clientY: 47,
        files: [{ name: 'content.svg', type: 'image/svg+xml', base64: Buffer.from(svg).toString('base64') }],
        dropMetadata: { parentingStrategy: 'immediate' },
      },
    },
  ])
  assert.equal(ipcSent.length, 4)
  assert.equal(deliveredToGuest.length, 2)

  let oversizedRead = false
  fakeWindow.parent.postMessage({
    pluginDrop: {
      files: [{
        name: 'large.svg',
        type: 'image/svg+xml',
        size: 512 * 1024 + 1,
        arrayBuffer: async () => { oversizedRead = true; return new ArrayBuffer(0) },
      }],
    },
  }, '*')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(oversizedRead, false)
  assert.equal(ipcSent.length, 4)
})

test('wrapPluginUiDocument preserves a narrower host budget measured in UTF-8 bytes', () => {
  assert.match(wrapPluginUiDocument('测', { maxUiBytes: 3 }), /测/)
  for (const maxUiBytes of [0, 1, 2, -1, Infinity, NaN, 3.1]) {
    assert.throws(() => wrapPluginUiDocument('测', { maxUiBytes }), { code: 'PLUGIN_UI_TOO_LARGE' })
  }
})
