import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  createPluginDirectoryHost, installLocalPluginArchive, installLocalPluginFolder, parseDeclaredPluginManifest,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

function buildStoredZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum >>> 0, 14)
    local.writeUInt32LE(data.length >>> 0, 18)
    local.writeUInt32LE(data.length >>> 0, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum >>> 0, 16)
    central.writeUInt32LE(data.length >>> 0, 20)
    central.writeUInt32LE(data.length >>> 0, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 8)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(directory.length >>> 0, 12)
  end.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, end])
}

function automateFixture() {
  const commands = [{ handlers: { actions: { OpenDocument: 'onOpenDocument' } }, script: 'Help/Change_Languages.js' }]
  const local = [
    ['change_language', 'Change Menu Language', 'Help/Change_Languages.js'],
    ['unlock_all_layers', 'Unlock All Layers', 'Layer/Unlock_All_Layers.js'],
    ['clear_layer_name', 'Clear Layer Name', 'Layer/Clear_Layer_Name.js'],
    ['select_layers_by_type_text', 'Text Layers', 'Layer/Select_Layers_By_Type.js', 'selectAllTextsInSelection'],
    ['copy_layer_position_and_size', 'Copy Layer Position and Size', 'Layer/Copy_Paste_Position_and_Size.js'],
  ]
  for (const [identifier, name, script, handler] of local) {
    commands.push({ name, identifier, script, ...(handler ? { handler } : {}), icon: 'icon_runner.png' })
  }
  for (let i = 0; i < 286; i++) {
    const n = String(i + 1).padStart(3, '0')
    commands.push({
      name: `Automation Command ${n}`,
      identifier: i === 285 ? 'help_command' : `automation_command_${n}`,
      script: i === 285 ? 'Help/help.js' : i < 2 ? `Group/Command_${n}.js` : 'Shared/run.js',
      icon: 'icon_runner.png',
    })
  }
  commands.push({
    script: 'Data/Supply_Data.js',
    handlers: { actions: { Startup: 'onStartup', Shutdown: 'onShutdown', SupplyTextFromFile: 'onSupplyTextFromFile' } },
  })
  const manifest = {
    name: 'Automate Sketch',
    description: 'Local automation commands for Sketch — realistic 293-entry fixture. '.repeat(18),
    author: 'ashung',
    version: '96.3.20230530',
    identifier: 'com.ashung.hung.automate_sketch',
    suppliesData: true,
    compatibleVersion: '49',
    bundleVersion: 1,
    commands,
    menu: {
      isRoot: false,
      title: 'Automate',
      items: commands.filter(command => command.identifier).map(command => ({ title: command.name, items: [command.identifier] })),
    },
  }
  const manifestText = JSON.stringify(manifest, null, 2)
  assert.equal(commands.length, 293)
  assert.ok(Buffer.byteLength(manifestText, 'utf8') > 64 * 1024)
  const scripts = {
    'Help/Change_Languages.js': "var onRun = function() {}",
    'Help/Help.js': "var onRun = function() {}",
    'Layer/Unlock_All_Layers.js': "var onRun = function(context) {}",
    'Layer/Clear_Layer_Name.js': "var onRun = function(context) {}",
    'Layer/Select_Layers_By_Type.js': "function selectAllTextsInSelection(context) {}",
    'Layer/Copy_Paste_Position_and_Size.js': "var onRun = function(context) {}",
    'Shared/run.js': "var onRun = function(context) {}",
    'Group/Command_001.js': "var onRun = function() {}",
    'Group/Command_002.js': "var onRun = function() {}",
    'Data/Supply_Data.js': 'function onStartup() {} function onShutdown() {} function onSupplyTextFromFile() {}',
  }
  return { manifestText, scripts }
}

async function writePluginFolder(directory, fixture) {
  const sketchRoot = path.join(directory, 'Contents', 'Sketch')
  await mkdir(sketchRoot, { recursive: true })
  await writeFile(path.join(sketchRoot, 'manifest.json'), fixture.manifestText)
  for (const [relative, source] of Object.entries(fixture.scripts)) {
    const file = path.join(sketchRoot, ...relative.split('/'))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, source)
  }
  return sketchRoot
}

test('#5534 desktop admits, installs, scans and lists the unchanged 293-command Sketch package with bounded manifest and index', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-5534-'))
  try {
    const fixture = automateFixture()
    const rawBytes = Buffer.byteLength(fixture.manifestText, 'utf8')
    const parsed = parseDeclaredPluginManifest(fixture.manifestText, { manifestPath: 'Contents/Sketch/manifest.json' })
    assert.equal(parsed.sketch, true)
    assert.equal(parsed.id, 'com.ashung.hung.automate_sketch')
    assert.equal(parsed.sketchCommandIndex.total, 291)
    assert.equal(parsed.sketchCommandSubset.admitted, 40)
    assert.equal(parsed.sketchCommandSubset.omitted, 251)

    const source = path.join(root, 'source.sketchplugin')
    await writePluginFolder(source, fixture)
    const profileRoot = path.join(root, 'profile')
    const installed = await installLocalPluginFolder(source, { profileRoot })
    assert.equal(installed.pluginId, 'com.ashung.hung.automate_sketch')

    const installedFolders = await readdir(path.join(profileRoot, 'plugins'))
    assert.equal(installedFolders.length, 1)
    const storedManifest = path.join(profileRoot, 'plugins', installedFolders[0], 'Contents', 'Sketch', 'manifest.json')
    assert.equal((await readFile(storedManifest, 'utf8')).length, fixture.manifestText.length)
    assert.equal(Buffer.byteLength(await readFile(storedManifest, 'utf8'), 'utf8'), rawBytes)

    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.skipped, 0)
    assert.equal(scanned.plugins.length, 1)
    const plugin = scanned.plugins[0]
    assert.equal(plugin.id, 'com.ashung.hung.automate_sketch')
    assert.ok(Buffer.byteLength(plugin.manifestText, 'utf8') <= 64 * 1024)
    assert.equal(plugin.sketchCommandIndex.total, 291)
    assert.equal(plugin.sketchCommandSubset.admitted, 40)
    assert.equal(plugin.sketchCommandSubset.omitted, 251)
    assert.equal(plugin.sketchCommandIndex.commands.find(command => command.identifier === 'help_command').script, 'Help/Help.js')
    assert.ok(plugin.sketchFiles.includes('Help/Help.js'))
    assert.ok(plugin.sketchFiles.includes('Shared/run.js'))
    assert.equal(plugin.sketchFiles.length, 10)

    const host = createPluginDirectoryHost()
    const [enabled] = host.enableDeclared(scanned.plugins)
    assert.equal(enabled.sketchCommandIndex.total, 291)
    assert.equal(enabled.sketchCommandSubset.omitted, 251)
    const read = await host.read(enabled.grant, ['Help/Help.js', 'Shared/run.js'])
    assert.match(read.files['Help/Help.js'], /onRun/)
    assert.match(read.files['Shared/run.js'], /onRun/)
    const picked = await host.take(source)
    assert.equal(picked.sketchCommandIndex.total, 291)
    assert.ok(Buffer.byteLength(picked.manifestText, 'utf8') <= 64 * 1024)

    const handlers = new Map()
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => profileRoot },
      BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: {},
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => ({ isDestroyed: () => true, webContents: { send() {} } }),
      getProfileRoot: () => profileRoot,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => false,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      const listedPlugin = listed.plugins.find(item => item.id === 'com.ashung.hung.automate_sketch')
      assert.ok(listedPlugin)
      assert.equal(listedPlugin.sketchCommandIndex.total, 291)
      assert.equal(listedPlugin.sketchCommandSubset.admitted, 40)
      assert.ok(Buffer.byteLength(listedPlugin.manifestText, 'utf8') <= 64 * 1024)
      assert.equal(JSON.stringify(listedPlugin).includes(root), false)
    } finally {
      desktopHost.onWindowClosed()
      await desktopHost.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5534 desktop archive install and direct archive admission keep original files while exposing bounded metadata', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-5534-archive-'))
  try {
    const fixture = automateFixture()
    const entries = {
      'Automate Sketch.sketchplugin/Contents/Sketch/manifest.json': fixture.manifestText,
      ...Object.fromEntries(Object.entries(fixture.scripts).map(([relative, source]) => [
        `Automate Sketch.sketchplugin/Contents/Sketch/${relative}`, source,
      ])),
    }
    const archivePath = path.join(root, 'automate.zip')
    await writeFile(archivePath, buildStoredZip(entries))
    const host = createPluginDirectoryHost()
    const taken = await host.takeArchive(archivePath)
    assert.equal(taken.sketchCommandIndex.total, 291)
    assert.equal(taken.sketchCommandSubset.admitted, 40)
    assert.ok(Buffer.byteLength(taken.manifestText, 'utf8') <= 64 * 1024)
    const read = await host.read(taken.grant, ['Help/Help.js', 'Shared/run.js'])
    assert.match(read.files['Help/Help.js'], /onRun/)
    assert.match(read.files['Shared/run.js'], /onRun/)

    const profileRoot = path.join(root, 'profile')
    const installed = await installLocalPluginArchive(archivePath, { profileRoot })
    assert.equal(installed.pluginId, 'com.ashung.hung.automate_sketch')
    const folders = await readdir(path.join(profileRoot, 'plugins'))
    assert.equal(folders.length, 1)
    const stored = await readFile(path.join(profileRoot, 'plugins', folders[0], 'Contents', 'Sketch', 'manifest.json'))
    assert.equal(stored.toString('utf8'), fixture.manifestText)
    const scanned = await scanDeclaredPlugins(path.join(profileRoot, 'plugins'))
    assert.equal(scanned.plugins.length, 1)
    assert.equal(scanned.plugins[0].sketchCommandSubset.omitted, 251)
    assert.ok(Buffer.byteLength(scanned.plugins[0].manifestText, 'utf8') <= 64 * 1024)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5534 desktop rejects non-Sketch oversized manifests, sketch scan overflow and excessive command indexes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-5534-limits-'))
  try {
    const figmaManifest = JSON.stringify({
      name: 'Oversized Figma', id: 'oversized.figma', api: '1.0.0', main: 'code.js',
      description: 'x'.repeat(65 * 1024),
    })
    assert.throws(() => parseDeclaredPluginManifest(figmaManifest), /Invalid plugin manifest/)
    const figmaFolder = path.join(root, 'oversized-figma')
    await mkdir(figmaFolder, { recursive: true })
    await writeFile(path.join(figmaFolder, 'manifest.json'), figmaManifest)
    await writeFile(path.join(figmaFolder, 'code.js'), 'figma.closePlugin()')
    const scannedFigma = await scanDeclaredPlugins(root)
    assert.equal(scannedFigma.plugins.length, 0)

    const oversizedSketch = JSON.stringify({
      name: 'Oversized Sketch', identifier: 'oversized.sketch',
      commands: [{ identifier: 'run', name: 'Run', script: 'run.js' }],
      description: 'x'.repeat(256 * 1024),
    })
    assert.throws(() => parseDeclaredPluginManifest(oversizedSketch, { manifestPath: 'Contents/Sketch/manifest.json' }), /Invalid plugin manifest/)

    const tooManyCommands = {
      name: 'Too Many Commands', identifier: 'too.many.commands',
      commands: Array.from({ length: 1025 }, (_, index) => ({
        identifier: `command_${index}`, name: `Command ${index}`, script: 'run.js',
      })),
    }
    assert.throws(() => parseDeclaredPluginManifest(JSON.stringify(tooManyCommands), { manifestPath: 'Contents/Sketch/manifest.json' }), /Invalid plugin manifest/)

    // The admitted manifest passed to the renderer never exceeds 64 KiB even if a source manifest is much larger.
    const fixture = automateFixture()
    const host = createPluginDirectoryHost()
    const folder = path.join(root, 'automate.sketchplugin')
    await writePluginFolder(folder, fixture)
    const picked = await host.take(folder)
    assert.ok(Buffer.byteLength(picked.manifestText, 'utf8') <= 64 * 1024)
    assert.ok(Buffer.byteLength(JSON.stringify(picked.sketchCommandIndex), 'utf8') <= 64 * 1024)
    assert.equal(await lstat(folder).then(stat => stat.isDirectory()), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
