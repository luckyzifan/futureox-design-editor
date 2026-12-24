import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  createPluginDirectoryHost, installLocalPluginArchive, installLocalPluginFolder,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, value] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value)
    const crc = crc32(data)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBuf.copy(central, 46)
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

const contentManifest = {
  name: 'Content Generator',
  identifier: 'com.sketchapp.tcarpeev.contentgenerator',
  version: '1.2',
  commands: [
    { identifier: 'custom-images', name: 'Apply from folder', script: 'Images/Custom.js', handler: 'onRun' },
    { identifier: 'flickr', name: 'Flickr', script: 'Images/Flickr Keywords.js', handler: 'onRun' },
    { identifier: 'insta', name: 'Instagram', script: 'Images/Ig Keywords.js', handler: 'onRun' },
    { identifier: 'numbers-numbers', name: 'Pure numbers', script: 'Numbers/Pure numbers.js', handler: 'onRun' },
  ],
}
const contentScripts = {
  'Images/Custom.js': 'function onRun() {}',
  'Images/Flickr Keywords.js': 'function onRun() {}',
  'Images/IG Keywords.js': 'function onRun() {}',
  'Numbers/Pure numbers.js': 'function onRun() {}',
}

async function writeFolder(root, manifest, scripts, prefix = 'Contents/Sketch/') {
  const sketch = path.join(root, ...prefix.split('/').filter(Boolean))
  await mkdir(sketch, { recursive: true })
  await writeFile(path.join(sketch, 'manifest.json'), JSON.stringify(manifest))
  for (const [relative, source] of Object.entries(scripts)) {
    const target = path.join(sketch, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, source)
  }
}

function removeRoot(root) {
  return rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
}

test('#5535 folder import requires explicit confirmation, repairs only the installed copy, and preserves original metadata', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-case-folder-5535-'))
  try {
    const source = path.join(root, 'source', 'CG.sketchplugin')
    const profileRoot = path.join(root, 'profile')
    await writeFolder(source, contentManifest, contentScripts)
    const sourceManifestPath = path.join(source, 'Contents', 'Sketch', 'manifest.json')
    const sourceBefore = await readFile(sourceManifestPath, 'utf8')

    await assert.rejects(
      () => installLocalPluginFolder(source, { profileRoot }),
      error => {
        assert.equal(error.code, 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR')
        assert.deepEqual(error.repairs, [{ declared: 'Images/Ig Keywords.js', resolved: 'Images/IG Keywords.js' }])
        return true
      },
    )
    assert.equal(await readFile(sourceManifestPath, 'utf8'), sourceBefore)
    const pluginsDir = path.join(profileRoot, 'plugins')
    const afterFailure = await readdir(profileRoot).catch(() => [])
    assert.deepEqual(afterFailure.filter(name => name.startsWith('.plugin-install-')), [])

    const installed = await installLocalPluginFolder(source, { profileRoot, repairSketchCase: true })
    assert.equal(installed.pluginId, contentManifest.identifier)
    assert.equal(await readFile(sourceManifestPath, 'utf8'), sourceBefore)

    const installedManifestPath = path.join(pluginsDir, installed.folderName, 'Contents', 'Sketch', 'manifest.json')
    const installedManifest = JSON.parse(await readFile(installedManifestPath, 'utf8'))
    assert.equal(installedManifest.commands[2].script, 'Images/IG Keywords.js')
    const expected = JSON.parse(sourceBefore)
    expected.commands[2].script = 'Images/IG Keywords.js'
    assert.deepEqual(installedManifest, expected)

    const scanned = await scanDeclaredPlugins(pluginsDir)
    assert.equal(scanned.plugins.length, 1)
    assert.equal(scanned.plugins[0].id, contentManifest.identifier)
    assert.deepEqual(scanned.plugins[0].sketchFiles, [
      'Images/Custom.js', 'Images/Flickr Keywords.js', 'Images/IG Keywords.js', 'Numbers/Pure numbers.js',
    ])
    assert.deepEqual((await readdir(profileRoot)).filter(name => name.startsWith('.plugin-install-')), [])
    assert.equal((await lstat(source)).isDirectory(), true)
  } finally {
    await removeRoot(root)
  }
})

test('#5535 archive import repairs all eight Style Inventory-like selection paths only when confirmed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-case-zip-5535-'))
  try {
    const styleCommands = [
      ['Inventory/Generate.js', 'Generate'],
      ['Inventory/Import.js', 'Import Colors'],
      ['Inventory/Name Color Swatch.js', 'Name Color Swatch'],
      ['selection/by Color/Select Layers by Color on Artboard.js', 'Select Layers by Color on Artboard'],
      ['selection/by Color/Select Layers by Color on Page.js', 'Select Layers by Color on Page'],
      ['selection/by Name/Select Layers by Name on Artboard.js', 'Select Layers by Name on Artboard'],
      ['selection/by Name/Select Layers by Name on Page.js', 'Select Layers by Name on Page'],
      ['selection/by Text Style/Select Layers by Text Style on Artboard.js', 'Select Layers by Text Style on Artboard'],
      ['selection/by Text Style/Select Layers by Text Style on Page.js', 'Select Layers by Text Style on Page'],
      ['selection/by String/Replace Strings on Artboard.js', 'Replace Strings on Artboard'],
      ['selection/by String/Replace Strings on Page.js', 'Replace Strings on Page'],
    ]
    const manifest = {
      name: 'Style Inventory',
      identifier: 'com.getflourish.sketch.styleinventory',
      version: '1.5.1',
      commands: styleCommands.map(([script, name], index) => ({
        identifier: `command-${index}`, name, script, handler: 'onRun',
      })),
    }
    const prefix = 'Style-Style-Inventory-6e439741/Style Inventory.sketchplugin/Contents/Sketch/'
    const entries = { [`${prefix}manifest.json`]: JSON.stringify(manifest) }
    for (const [script] of styleCommands) {
      const actual = script.replace(/^selection\//, 'Selection/')
      entries[`${prefix}${actual}`] = 'function onRun() {}'
    }
    const archive = path.join(root, 'Style-Inventory.zip')
    const archiveBytes = buildZip(entries)
    await writeFile(archive, archiveBytes)
    const profileRoot = path.join(root, 'profile')

    await assert.rejects(
      () => installLocalPluginArchive(archive, { profileRoot }),
      error => {
        assert.equal(error.code, 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR')
        assert.equal(error.repairs.length, 8)
        assert.ok(error.repairs.every(item => item.declared.startsWith('selection/') && item.resolved.startsWith('Selection/')))
        return true
      },
    )
    assert.deepEqual(await readFile(archive), archiveBytes)
    const installed = await installLocalPluginArchive(archive, { profileRoot, repairSketchCase: true })
    assert.equal(installed.name, 'Style Inventory')
    assert.deepEqual(await readFile(archive), archiveBytes)
    const installedManifest = JSON.parse(await readFile(
      path.join(profileRoot, 'plugins', installed.folderName, 'Contents', 'Sketch', 'manifest.json'), 'utf8',
    ))
    assert.deepEqual(installedManifest.commands.map(command => command.identifier), manifest.commands.map(command => command.identifier))
    assert.ok(installedManifest.commands.slice(3).every(command => command.script.startsWith('Selection/')))
    assert.deepEqual(installedManifest.commands.slice(0, 3), manifest.commands.slice(0, 3))
    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
  } finally {
    await removeRoot(root)
  }
})

test('#5535 desktop host rejects ambiguous case collisions and traversal while take() can opt in without rewriting originals', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-case-errors-5535-'))
  try {
    const ambiguousManifest = {
      name: 'Ambiguous Case', identifier: 'local.sketch.ambiguous.5535',
      commands: [{ identifier: 'run', name: 'Run', script: 'Images/Foo.js', handler: 'onRun' }],
    }
    const profileRoot = path.join(root, 'profile')
    const ambiguousArchive = path.join(root, 'ambiguous.zip')
    await writeFile(ambiguousArchive, buildZip({
      'Ambiguous.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(ambiguousManifest),
      'Ambiguous.sketchplugin/Contents/Sketch/Images/foo.js': 'function onRun() {}',
      'Ambiguous.sketchplugin/Contents/Sketch/Images/FOO.js': 'function onRun() {}',
    }))
    for (const repairSketchCase of [false, true]) {
      await assert.rejects(
        () => installLocalPluginArchive(ambiguousArchive, { profileRoot, repairSketchCase }),
        error => error.code === 'PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS',
      )
    }
    const ambiguousFolder = path.join(root, 'ambiguous', 'Ambiguous.sketchplugin')
    await writeFolder(ambiguousFolder, ambiguousManifest, {
      'Images/foo.js': 'function onRun() {}',
      'Images/FOO.js': 'function onRun() {}',
    })
    const folderNames = await readdir(path.join(ambiguousFolder, 'Contents', 'Sketch', 'Images'))
    if (folderNames.length === 2) {
      for (const repairSketchCase of [false, true]) {
        await assert.rejects(
          () => installLocalPluginFolder(ambiguousFolder, { profileRoot, repairSketchCase }),
          error => error.code === 'PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS',
        )
      }
    }
    await assert.rejects(
      () => installLocalPluginArchive(path.join(root, 'missing.zip'), { profileRoot, repairSketchCase: true }),
      error => error.code === 'PLUGIN_INSTALL_INVALID',
    )

    const traversal = path.join(root, 'traversal', 'Traversal.sketchplugin')
    await writeFolder(traversal, {
      name: 'Traversal Case', identifier: 'local.sketch.traversal.5535',
      commands: [{ identifier: 'run', name: 'Run', script: '../escape.js', handler: 'onRun' }],
    }, { 'escape.js': 'function onRun() {}' })
    await assert.rejects(
      () => installLocalPluginFolder(traversal, { profileRoot, repairSketchCase: true }),
      error => error.code === 'PLUGIN_INSTALL_INVALID',
    )

    const source = path.join(root, 'source', 'CG.sketchplugin')
    await writeFolder(source, contentManifest, contentScripts)
    const sourceManifestPath = path.join(source, 'Contents', 'Sketch', 'manifest.json')
    const sourceBefore = await readFile(sourceManifestPath, 'utf8')
    const host = createPluginDirectoryHost()
    const unrepaired = await host.take(source)
    assert.deepEqual(JSON.parse(unrepaired.manifestText), contentManifest)
    const repaired = await host.take(source, { repairSketchCase: true })
    const repairedManifest = JSON.parse(repaired.manifestText)
    assert.equal(repairedManifest.commands[2].script, 'Images/IG Keywords.js')
    assert.equal(await readFile(sourceManifestPath, 'utf8'), sourceBefore)
    const read = await host.read(repaired.grant, ['Images/IG Keywords.js'])
    assert.equal(read.files['Images/IG Keywords.js'], 'function onRun() {}')

    const archive = path.join(root, 'cg.zip')
    await writeFile(archive, buildZip(Object.fromEntries([
      ['CG.sketchplugin/Contents/Sketch/manifest.json', JSON.stringify(contentManifest)],
      ...Object.entries(contentScripts).map(([relative, sourceText]) => [
        `CG.sketchplugin/Contents/Sketch/${relative}`, sourceText,
      ]),
    ])))
    const archiveHost = createPluginDirectoryHost()
    const archiveRepaired = await archiveHost.takeArchive(archive, { repairSketchCase: true })
    assert.equal(JSON.parse(archiveRepaired.manifestText).commands[2].script, 'Images/IG Keywords.js')
    assert.deepEqual((await archiveHost.read(archiveRepaired.grant, ['Numbers/Pure numbers.js'])).files, {
      'Numbers/Pure numbers.js': 'function onRun() {}',
    })
    await assert.rejects(
      () => host.take(source, { repairSketchCase: 'yes' }),
      /Invalid plugin repair option/,
    )
    await assert.rejects(
      () => scanDeclaredPlugins(root, { repairSketchCase: 'yes' }),
      /Invalid plugin repair option/,
    )

    const pluginsDir = path.join(profileRoot, 'plugins')
    const copied = path.join(pluginsDir, 'unrepaired-copy')
    await writeFolder(copied, contentManifest, contentScripts)
    const scannedDefault = await scanDeclaredPlugins(pluginsDir)
    let caseInsensitiveFs = true
    try { await lstat(path.join(copied, 'Contents', 'Sketch', 'Images', 'Ig Keywords.js')) }
    catch { caseInsensitiveFs = false }
    if (caseInsensitiveFs) {
      // A case-insensitive host filesystem can open the declared path directly;
      // scan must still leave original metadata intact unless repair is requested.
      assert.deepEqual(JSON.parse(scannedDefault.plugins[0].manifestText), contentManifest)
    } else {
      assert.equal(scannedDefault.plugins.length, 0)
    }
    const scannedRepaired = await scanDeclaredPlugins(pluginsDir, { repairSketchCase: true })
    assert.equal(scannedRepaired.plugins.length, 1)
    assert.equal(JSON.parse(scannedRepaired.plugins[0].manifestText).commands[2].script, 'Images/IG Keywords.js')
    assert.equal(JSON.parse(await readFile(path.join(copied, 'Contents', 'Sketch', 'manifest.json'), 'utf8')).commands[2].script, 'Images/Ig Keywords.js')
  } finally {
    await removeRoot(root)
  }
})

test('#5535 desktop plugins-pick requires explicit repair opt-in and installs the corrected copy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-case-ipc-5535-'))
  const handlers = new Map()
  const sent = []
  const current = { selection: null }
  const win = { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: class {},
    dialog: {
      async showOpenDialog() {
        return current.selection ? { canceled: false, filePaths: [current.selection] } : { canceled: true, filePaths: [] }
      },
    },
    ipcMain: { on() {}, handle() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } }) },
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    getInterfaceMode: () => 'sketch',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
  })
  try {
    const source = path.join(root, 'source', 'CG.sketchplugin')
    await writeFolder(source, contentManifest, contentScripts)
    const sourceManifestPath = path.join(source, 'Contents', 'Sketch', 'manifest.json')
    const sourceBefore = await readFile(sourceManifestPath, 'utf8')
    current.selection = source

    await assert.rejects(() => handlers.get('plugins-pick')(), error => error.code === 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR')
    assert.equal(await readFile(sourceManifestPath, 'utf8'), sourceBefore)

    const picked = await handlers.get('plugins-pick')({ repairSketchCase: true })
    assert.equal(picked.status, 'ok')
    assert.equal(JSON.parse(picked.manifestText).commands[2].script, 'Images/IG Keywords.js')
    assert.equal(await readFile(sourceManifestPath, 'utf8'), sourceBefore)
    const listed = await handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, contentManifest.identifier)
    const read = await handlers.get('plugins-read')({ grant: listed.plugins[0].grant, paths: ['Images/IG Keywords.js'] })
    assert.equal(read.files['Images/IG Keywords.js'], 'function onRun() {}')

    await assert.rejects(
      () => handlers.get('plugins-pick')({ repairSketchCase: 'yes' }),
      /Invalid plugin pick request/,
    )
  } finally {
    host.onWindowClosed()
    await host.closeWatcher()
    await removeRoot(root)
  }
})
