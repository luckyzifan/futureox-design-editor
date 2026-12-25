import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  createPluginDirectoryHost,
  parseSketchResourceReference,
  scanDeclaredPlugins,
} from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { APP_URL } from '../src/security.mjs'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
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
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

const manifest = JSON.stringify({
  name: 'Resource Demo',
  identifier: 'com.example.resource-demo',
  version: '1.2.3',
  commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
})
const runScript = '#!/usr/bin/env node\nprocess.stdout.write(process.argv.slice(2).join("|"))\n'

function runSketchResource({ name, bytes, args }) {
  assert.equal(name, 'work/run.js')
  assert.equal(bytes.toString('utf8'), runScript)
  const stdout = execFileSync(process.execPath, ['--permission', '-e', runScript, '--', 'test-fixture', ...args],
    { timeout: 5000, encoding: 'utf8', env: {} })
  return { status: 0, stdout, stderr: '' }
}

const pluginScript = 'function onRun() { figma.closePlugin() }'

async function writeSketchPlugin(directory) {
  const sketch = path.join(directory, 'Contents', 'Sketch')
  const resources = path.join(directory, 'Contents', 'Resources')
  await mkdir(sketch, { recursive: true })
  await mkdir(path.join(resources, 'art'), { recursive: true })
  await mkdir(path.join(resources, 'work'), { recursive: true })
  await writeFile(path.join(sketch, 'manifest.json'), manifest)
  await writeFile(path.join(sketch, 'run.js'), pluginScript)
  await writeFile(path.join(resources, 'hello.txt'), 'hello resource')
  await writeFile(path.join(resources, 'art', 'bytes.bin'), Buffer.from([0, 1, 2, 255]))
  await writeFile(path.join(resources, 'work', 'run.js'), runScript)
}

test('Sketch resource names normalize portable paths and reject traversal', () => {
  assert.equal(parseSketchResourceReference('Contents/Resources/art/bytes.bin'), 'art/bytes.bin')
  assert.equal(parseSketchResourceReference('/Contents/Resources/art/bytes.bin'), 'art/bytes.bin')
  assert.equal(parseSketchResourceReference('Contents\\Resources\\art\\bytes.bin'), 'art/bytes.bin')
  assert.equal(parseSketchResourceReference('sketch-bundle-resource:art/bytes.bin'), 'art/bytes.bin')
  assert.equal(parseSketchResourceReference('../secret.txt'), null)
  assert.equal(parseSketchResourceReference('Contents/Resources/../secret.txt'), null)
  assert.equal(parseSketchResourceReference('/etc/passwd'), null)
  assert.equal(parseSketchResourceReference('C:/secret.txt'), null)
})

test('desktop folder grants enumerate, read, and execute only admitted Sketch resources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-resources-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-outside-'))
  try {
    const pluginDir = path.join(root, 'Res.sketchplugin')
    await writeSketchPlugin(pluginDir)
    await writeFile(path.join(outside, 'secret.txt'), 'outside')
    await symlink(path.join(outside, 'secret.txt'), path.join(pluginDir, 'Contents', 'Resources', 'escape.txt'))

    const scanned = await scanDeclaredPlugins(root)
    assert.equal(scanned.plugins.length, 1)
    assert.deepEqual(scanned.plugins[0].sketchResources, ['art/bytes.bin', 'hello.txt', 'work/run.js'])

    const host = createPluginDirectoryHost({ runSketchResource })
    const readOnly = createPluginDirectoryHost()
    const [readGrant] = readOnly.enableDeclared(scanned.plugins)
    assert.throws(() => readOnly.exec(readGrant.grant, { file: 'work/run.js', args: [] }),
      error => error.code === 'PLUGIN_PROCESS_DENIED')
    const [enabled] = host.enableDeclared(scanned.plugins)
    assert.deepEqual(enabled.sketchResources, ['art/bytes.bin', 'hello.txt', 'work/run.js'])

    const read = await host.readResources(enabled.grant, ['hello.txt', 'art/bytes.bin'])
    assert.equal(Buffer.from(read.files['hello.txt'], 'base64').toString('utf8'), 'hello resource')
    assert.deepEqual([...Buffer.from(read.files['art/bytes.bin'], 'base64')], [0, 1, 2, 255])

    await assert.rejects(() => host.readResources(enabled.grant, ['escape.txt']), /not part of this package/)
    await assert.rejects(() => host.readResources(enabled.grant, ['../Contents/Sketch/run.js']), /not part of this package/)
    await assert.rejects(() => host.readResources(enabled.grant, ['/etc/passwd']), /not part of this package/)
    await assert.rejects(() => host.readResources(enabled.grant, ['manifest.json']), /not part of this package/)
    await assert.rejects(() => host.readResources(enabled.grant, []), /Invalid plugin resource read/)
    await assert.rejects(() => host.readResources('00000000-0000-4000-8000-000000000000', ['hello.txt']), error => error.code === 'PLUGIN_GRANT')

    const result = host.exec(enabled.grant, { file: 'Contents/Resources/work/run.js', args: ['one', 'two'] })
    assert.deepEqual(result, { status: 0, stdout: 'one|two', stderr: '' })
    const normalized = host.exec(enabled.grant, { file: 'work\\run.js', args: [] })
    assert.equal(normalized.status, 0)
    assert.throws(() => host.exec(enabled.grant, { file: '/bin/echo', args: ['unsafe'] }), error => error.code === 'PLUGIN_PROCESS_DENIED')
    assert.throws(() => host.exec(enabled.grant, { file: 'Contents/Resources/../Sketch/run.js', args: [] }), error => error.code === 'PLUGIN_PROCESS_DENIED')
    assert.throws(() => host.exec(enabled.grant, { file: 'run.js', args: [] }), error => error.code === 'PLUGIN_PROCESS_DENIED')
    assert.throws(() => host.exec(enabled.grant, { file: 'work/run.js', args: Array(129).fill('x') }), /arguments exceed/)

    await unlink(path.join(pluginDir, 'Contents', 'Resources', 'hello.txt'))
    await assert.rejects(() => host.readResources(enabled.grant, ['hello.txt']), error => error.code === 'PLUGIN_FILE_MISSING')

    const picked = await host.take(pluginDir)
    assert.deepEqual(picked.sketchResources, ['art/bytes.bin', 'work/run.js'])
    const pickedRead = await host.readResources(picked.grant, ['work/run.js'])
    assert.match(Buffer.from(pickedRead.files['work/run.js'], 'base64').toString('utf8'), /process\.stdout/)
    host.clear()
    await assert.rejects(() => host.readResources(picked.grant, ['work/run.js']), error => error.code === 'PLUGIN_GRANT')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('desktop archive grants keep resources private and execute materialized bundle resources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-archive-'))
  try {
    const entries = [
      { name: 'Res.sketchplugin/Contents/Sketch/manifest.json', data: manifest },
      { name: 'Res.sketchplugin/Contents/Sketch/run.js', data: pluginScript },
      { name: 'Res.sketchplugin/Contents/Resources/hello.txt', data: 'zip resource' },
      { name: 'Res.sketchplugin/Contents/Resources/work/run.js', data: runScript },
    ]
    for (let index = 0; index < 1236; index++) {
      entries.push({ name: `Res.sketchplugin/Contents/Resources/assets/asset-${index}.txt`, data: `#${index}` })
    }
    const archive = path.join(root, 'Res.sketchplugin.zip')
    await writeFile(archive, buildZip(entries))
    const host = createPluginDirectoryHost({ runSketchResource })
    const opened = await host.takeArchive(archive)
    assert.equal(opened.sketchResources.length, 1238)
    assert.equal(opened.sketchResources[0], 'assets/asset-0.txt')
    const read = await host.readResources(opened.grant, ['hello.txt', 'assets/asset-1235.txt'])
    assert.equal(Buffer.from(read.files['hello.txt'], 'base64').toString('utf8'), 'zip resource')
    assert.equal(Buffer.from(read.files['assets/asset-1235.txt'], 'base64').toString('utf8'), '#1235')
    await assert.rejects(() => host.readResources(opened.grant, ['../Sketch/run.js']), /not part of this package/)
    assert.throws(() => host.exec(opened.grant, { file: '/bin/echo', args: ['unsafe'] }), error => error.code === 'PLUGIN_PROCESS_DENIED')
    assert.throws(() => host.exec(opened.grant, { file: '../Sketch/run.js', args: [] }), error => error.code === 'PLUGIN_PROCESS_DENIED')
    const result = host.exec(opened.grant, { file: 'Contents/Resources/work/run.js', args: ['zip', 'ok'] })
    assert.deepEqual(result, { status: 0, stdout: 'zip|ok', stderr: '' })
    host.clear()
    await assert.rejects(() => host.readResources(opened.grant, ['hello.txt']), error => error.code === 'PLUGIN_GRANT')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('desktop IPC handlers expose Sketch resources and gate synchronous process execution', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-ipc-'))
  try {
    await writeSketchPlugin(path.join(root, 'plugins', 'Res.sketchplugin'))
    const handlers = new Map()
    let execListener = null
    const win = { isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { send() {}, mainFrame: { url: APP_URL } }) }
    const desktopHost = createDesktopPluginHost({
      runSketchResource,
      app: { getPath: () => root },
      BrowserWindow: class extends EventEmitter {
        constructor() {
          super()
          this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: APP_URL }, setWindowOpenHandler() {}, send() {} })
        }
        isDestroyed() { return false }
        loadURL() { return Promise.resolve() }
        close() { this.emit('closed') }
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: {
        on: (name, listener) => { if (name === 'design-desktop:plugins-exec') execListener = listener },
        handle: () => {},
      },
      session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } } } },
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => win,
      getInterfaceLocale: () => 'en',
      getInterfaceMode: () => 'sketch',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      assert.equal(listed.status, 'ok')
      assert.equal(listed.plugins.length, 1)
      const grant = listed.plugins[0].grant
      assert.deepEqual(listed.plugins[0].sketchResources, ['art/bytes.bin', 'hello.txt', 'work/run.js'])

      const resources = await handlers.get('plugins-read-resources')({ grant, paths: ['hello.txt'] })
      assert.equal(resources.status, 'ok')
      assert.equal(Buffer.from(resources.files['hello.txt'], 'base64').toString('utf8'), 'hello resource')
      await assert.rejects(() => handlers.get('plugins-read-resources')({ grant, paths: ['hello.txt'], extra: true }), /Invalid desktop request/)
      await assert.rejects(() => handlers.get('plugins-read-resources')({ grant, paths: ['../manifest.json'] }), /not part of this package/)

      assert.equal(typeof execListener, 'function')
      const senderFrame = win.webContents.mainFrame
      const trusted = { sender: win.webContents, senderFrame, returnValue: undefined }
      execListener(trusted, { grant, file: 'Contents/Resources/work/run.js', args: ['ipc'] })
      assert.deepEqual(trusted.returnValue, { status: 'ok', result: { status: 0, stdout: 'ipc', stderr: '' } })

      const spoofed = { sender: {}, senderFrame, returnValue: undefined }
      execListener(spoofed, { grant, file: 'Contents/Resources/work/run.js', args: ['ipc'] })
      assert.equal(spoofed.returnValue.status, 'error')
      assert.equal(spoofed.returnValue.code, 'PLUGIN_PROCESS_DENIED')

      const denied = { sender: win.webContents, senderFrame, returnValue: undefined }
      execListener(denied, { grant, file: '/bin/echo', args: ['unsafe'] })
      assert.equal(denied.returnValue.status, 'error')
      assert.equal(denied.returnValue.code, 'PLUGIN_PROCESS_DENIED')

      const extra = { sender: win.webContents, senderFrame, returnValue: undefined }
      execListener(extra, { grant, file: 'Contents/Resources/work/run.js', args: [], shell: true })
      assert.equal(extra.returnValue.status, 'error')
    } finally {
      desktopHost.onWindowClosed()
      await desktopHost.closeWatcher()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
