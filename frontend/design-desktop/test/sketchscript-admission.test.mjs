import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  createPluginDirectoryHost, installLocalPluginFolder, parseDeclaredPluginManifest,
  pluginRelativeParts, scanDeclaredPlugins,
} from '../src/plugin-package.mjs'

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

test('desktop manifest parser and folder/ZIP admission match .sketchscript to .cocoascript gates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'futureox-sketchscript-gates-'))
  try {
    const manifest = {
      name: 'SketchScript gates',
      identifier: 'local.sketchscript.gates',
      commands: [{ identifier: 'run', name: 'Run', script: 'nested/command.sketchscript', handler: 'onRun' }],
    }
    const parsed = parseDeclaredPluginManifest(JSON.stringify(manifest))
    assert.equal(parsed.sketch, true)
    assert.deepEqual(parsed.scripts, ['nested/command.sketchscript'])
    assert.deepEqual(pluginRelativeParts('./nested/run.SKETCHSCRIPT', false, true), ['nested', 'run.SKETCHSCRIPT'])
    assert.throws(() => parseDeclaredPluginManifest(JSON.stringify({
      ...manifest, commands: [{ script: '../escape.sketchscript' }],
    })), /Invalid plugin file/)
    assert.throws(() => parseDeclaredPluginManifest(JSON.stringify({
      ...manifest, commands: [{ script: 'command.exe' }],
    })), /Invalid plugin file/)

    const folder = join(root, 'folder.sketchplugin')
    const folderScripts = join(folder, 'Contents', 'Sketch')
    await mkdir(join(folderScripts, 'nested'), { recursive: true })
    await writeFile(join(folderScripts, 'manifest.json'), JSON.stringify(manifest))
    await writeFile(join(folderScripts, 'nested', 'command.sketchscript'), 'function onRun() {}')
    await writeFile(join(folderScripts, 'helper.cocoascript'), 'const helper = 1')
    const folders = createPluginDirectoryHost()
    const taken = await folders.take(folder)
    assert.deepEqual(taken.sketchFiles, ['helper.cocoascript', 'nested/command.sketchscript'])
    const read = await folders.read(taken.grant, ['nested/command.sketchscript'])
    assert.equal(read.files['nested/command.sketchscript'], 'function onRun() {}')

    const archivePath = join(root, 'legacy.sketchplugin.zip')
    await writeFile(archivePath, buildStoredZip({
      'Legacy.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(manifest),
      'Legacy.sketchplugin/Contents/Sketch/nested/command.sketchscript': 'function onRun() {}',
      'Legacy.sketchplugin/Contents/Sketch/helper.cocoascript': 'const helper = 1',
    }))
    const archives = createPluginDirectoryHost()
    const archived = await archives.takeArchive(archivePath)
    assert.deepEqual([...archived.sketchFiles].sort(), ['helper.cocoascript', 'nested/command.sketchscript'])
    const archivedRead = await archives.read(archived.grant, ['nested/command.sketchscript'])
    assert.equal(archivedRead.files['nested/command.sketchscript'], 'function onRun() {}')

    const oversized = join(root, 'oversized.sketchplugin')
    const oversizedScripts = join(oversized, 'Contents', 'Sketch')
    await mkdir(oversizedScripts, { recursive: true })
    await writeFile(join(oversizedScripts, 'manifest.json'), JSON.stringify({
      ...manifest, commands: [{ identifier: 'run', name: 'Run', script: 'command.sketchscript', handler: 'onRun' }],
    }))
    await writeFile(join(oversizedScripts, 'command.sketchscript'), 'x'.repeat(1024 * 1024 + 1))
    const oversizedHost = createPluginDirectoryHost()
    const oversizedTaken = await oversizedHost.take(oversized)
    await assert.rejects(() => oversizedHost.read(oversizedTaken.grant, ['command.sketchscript']), /too large/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('desktop installs and scans a declared .sketchscript source and its CocoaScript helper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'futureox-sketchscript-test-'))
  try {
    const source = join(root, 'source.sketchplugin')
    const scripts = join(source, 'Contents', 'Sketch')
    const profileRoot = join(root, 'profile')
    await mkdir(scripts, { recursive: true })
    await writeFile(join(scripts, 'manifest.json'), JSON.stringify({
      name: 'SketchScript admission',
      identifier: 'local.sketchscript.admission',
      commands: [{ identifier: 'run', name: 'Run', script: 'command.sketchscript' }],
    }))
    await writeFile(join(scripts, 'command.sketchscript'), "@import 'helper.cocoascript'\nfunction onRun() {}")
    await writeFile(join(scripts, 'helper.cocoascript'), 'const value = 1')
    await installLocalPluginFolder(source, { profileRoot })
    const result = await scanDeclaredPlugins(join(profileRoot, 'plugins'))
    assert.equal(result.plugins.length, 1)
    assert.equal(result.skipped, 0)
    assert.equal(result.plugins[0].id, 'local.sketchscript.admission')
    assert.deepEqual(result.plugins[0].sketchFiles, ['command.sketchscript', 'helper.cocoascript'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
