import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  PLUGIN_UI_BYTES,
  createPluginCatalogWatcher,
  createPluginDirectoryHost,
  isWatchedFolderSelfRename,
  parseDeclaredPluginManifest,
  readPluginFile,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createPluginUiHost, jsonPluginMessage, pluginUiSize, wrapPluginUiDocument } from '../src/plugin-ui.mjs'

test('plugin folder reads stay inside the selected directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-outside-'))
  try {
    await writeFile(path.join(root, 'manifest.json'), '{"name":"Demo"}')
    await writeFile(path.join(root, 'code.js'), 'figma.closePlugin()')
    await mkdir(path.join(root, 'nested'))
    await writeFile(path.join(root, 'nested', 'ui.html'), '<p>UI</p>')
    await writeFile(path.join(outside, 'secret.js'), 'secret')
    await symlink(path.join(outside, 'secret.js'), path.join(root, 'escape.js'))
    const host = createPluginDirectoryHost()
    const opened = await host.take(root)
    assert.equal(opened.displayName, path.basename(root))
    assert.match(opened.manifestText, /Demo/)
    const read = await host.read(opened.grant, ['code.js', 'nested/ui.html'])
    assert.equal(read.files['code.js'], 'figma.closePlugin()')
    assert.equal(read.files['nested/ui.html'], '<p>UI</p>')
    await assert.rejects(() => host.read(opened.grant, ['dist/code.js']), error =>
      error.code === 'PLUGIN_FILE_MISSING' && /Missing built plugin entry dist\/code\.js/.test(error.message) && !error.message.includes(root))
    await assert.rejects(() => host.read(opened.grant, ['../secret.js']))
    await assert.rejects(() => readPluginFile(root, 'escape.js'))
    await assert.rejects(() => host.read('00000000-0000-4000-8000-000000000000', ['code.js']))
    host.clear()
    await assert.rejects(() => host.read(opened.grant, ['code.js']))
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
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
  host.post({ type: 'created' })
  assert.deepEqual(sent.at(-1), ['design-desktop:plugin-ui-deliver', { pluginMessage: { type: 'created' } }])
  host.resize(1000, 9000)
  assert.deepEqual(window.size, { width: 800, height: 800 })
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
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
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
    await rm(root, { recursive: true, force: true })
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
    await rm(root, { recursive: true, force: true })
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
  } finally { await rm(root, { recursive: true, force: true }) }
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
    await rm(root, { recursive: true, force: true })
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
    await rm(root, { recursive: true, force: true })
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
