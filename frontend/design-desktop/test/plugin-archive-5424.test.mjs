import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import { createPluginDirectoryHost, extractPluginArchiveBytes, materializePluginSourceFallback, parseDeclaredPluginManifest } from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, value] of entries) {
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
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

function createHost(profileRoot, selection, mode = 'figma') {
  const handlers = new Map()
  const sent = []
  const current = { selection }
  const win = { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }
  const host = createDesktopPluginHost({
    app: { getPath: () => profileRoot },
    BrowserWindow: class {},
    dialog: {
      async showOpenDialog() {
        return current.selection ? { canceled: false, filePaths: [current.selection] } : { canceled: true, filePaths: [] }
      },
    },
    ipcMain: { on() {}, handle() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } }) },
    here: profileRoot,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => profileRoot,
    getInterfaceLocale: () => 'en',
    getInterfaceMode: () => mode,
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
  })
  return { host, handlers, sent, current }
}

async function disposeHost(state) {
  state.host.onWindowClosed()
  await state.host.closeWatcher()
}

async function removeRoot(root) {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
}

test('#5424 plugin archive import persists into the local plugins directory, survives restart and supports TypeScript source fallback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-archive-5424-'))
  const archive = path.join(root, 'create-rects-shapes.zip')
  const manifest = {
    name: 'Archive Local', id: 'local.archive.5424', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  }
  const assetBytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff])
  await writeFile(archive, buildZip([
    ['create-rects-shapes/manifest.json', JSON.stringify(manifest)],
    ['create-rects-shapes/code.ts', 'const count: number = 5\nfigma.closePlugin(String(count))\n'],
    ['create-rects-shapes/ui.html', '<!doctype html><p>Archive UI</p>'],
    ['create-rects-shapes/assets/data.bin', assetBytes],
  ]))
  const state = createHost(root, archive)
  try {
    const picked = await state.handlers.get('plugins-pick-archive')()
    assert.equal(picked.status, 'ok')
    assert.match(picked.grant, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    assert.equal(picked.displayName, 'Archive Local')
    assert.equal(JSON.stringify(picked).includes(root), false)

    const installed = path.join(root, 'plugins', 'create-rects-shapes')
    assert.equal((await lstat(installed)).isDirectory(), true)
    assert.deepEqual(JSON.parse(await readFile(path.join(installed, 'manifest.json'), 'utf8')), manifest)
    assert.deepEqual(await readFile(path.join(installed, 'assets', 'data.bin')), assetBytes)
    assert.equal(await readFile(path.join(installed, 'code.ts'), 'utf8'), 'const count: number = 5\nfigma.closePlugin(String(count))\n')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['create-rects-shapes'])
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-install-')), [])

    const listed = await state.handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.archive.5424')
    assert.equal(listed.plugins[0].grant, picked.grant)
    const read = await state.handlers.get('plugins-read')({ grant: picked.grant, paths: ['code.js', 'ui.html'] })
    assert.equal(read.status, 'ok')
    assert.match(read.files['code.js'], /figma\.closePlugin/)
    assert.equal(read.files['ui.html'], '<!doctype html><p>Archive UI</p>')

    // A duplicate archive install updates the existing folder instead of duplicating it.
    await writeFile(archive, buildZip([
      ['create-rects-shapes/manifest.json', JSON.stringify(manifest)],
      ['create-rects-shapes/code.ts', 'figma.closePlugin("updated")\n'],
      ['create-rects-shapes/ui.html', '<!doctype html><p>Updated UI</p>'],
    ]))
    const again = await state.handlers.get('plugins-pick-archive')()
    assert.equal(again.status, 'ok')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['create-rects-shapes'])
    assert.equal(await readFile(path.join(installed, 'code.ts'), 'utf8'), 'figma.closePlugin("updated")\n')
    await assert.rejects(() => lstat(path.join(installed, 'assets', 'data.bin')))
  } finally {
    await disposeHost(state)
  }

  const restarted = createHost(root, null)
  try {
    const listed = await restarted.handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.archive.5424')
    assert.equal(listed.plugins[0].name, 'Archive Local')
    const read = await restarted.handlers.get('plugins-read')({ grant: listed.plugins[0].grant, paths: ['code.js'] })
    assert.match(read.files['code.js'], /updated/)
  } finally {
    await disposeHost(restarted)
    await removeRoot(root)
  }
})

test('#5424 Sketch and native plugin archives keep bundle resources and executable bits when installed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-archive-kinds-5424-'))
  try {
    const sketchArchive = path.join(root, 'Bundle.sketchplugin.zip')
    const sketchManifest = {
      name: 'Bundle Sketch',
      identifier: 'com.example.bundle.5424',
      commands: [{ name: 'Run Bundle', identifier: 'run', script: 'script.js', handler: 'onRun' }],
    }
    await writeFile(sketchArchive, buildZip([
      ['Bundle.sketchplugin/Contents/Sketch/manifest.json', JSON.stringify(sketchManifest)],
      ['Bundle.sketchplugin/Contents/Sketch/script.js', 'function onRun() {}'],
      ['Bundle.sketchplugin/Contents/Resources/icon.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ]))
    const sketchState = createHost(root, sketchArchive, 'sketch')
    try {
      const picked = await sketchState.handlers.get('plugins-pick-archive')()
      assert.equal(picked.status, 'ok')
      const installed = path.join(root, 'plugins', 'Bundle.sketchplugin')
      assert.equal(await readFile(path.join(installed, 'Contents', 'Sketch', 'script.js'), 'utf8'), 'function onRun() {}')
      assert.deepEqual(await readFile(path.join(installed, 'Contents', 'Resources', 'icon.png')), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      const listed = await sketchState.handlers.get('plugins-list')(undefined)
      assert.equal(listed.plugins[0].id, 'com.example.bundle.5424')
      assert.deepEqual(listed.plugins[0].sketchResources, ['icon.png'])
      const resources = await sketchState.handlers.get('plugins-read-resources')({ grant: picked.grant, paths: ['icon.png'] })
      assert.equal(resources.files['icon.png'], Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'))
    } finally {
      await disposeHost(sketchState)
    }
    await rm(path.join(root, 'plugins', 'Bundle.sketchplugin'), { recursive: true, force: true })

    const nativeArchive = path.join(root, 'Native Echo.nativeplugin')
    const nativeManifest = {
      schema: 'futureox.native-plugin@1',
      id: 'com.example.native.archive5424',
      name: 'Native Archive',
      executables: { 'linux-x64': 'bin/native', ...(process.platform === 'win32' ? { 'win32-x64': 'bin/native.exe' } : { 'darwin-arm64': 'bin/native', 'darwin-x64': 'bin/native' }) },
      permissions: [],
    }
    const executableKey = `${process.platform}-${process.arch}`
    const manifestWithPlatform = {
      ...nativeManifest,
      executables: { [executableKey]: executableKey.startsWith('win32') ? 'bin/native.exe' : 'bin/native' },
    }
    await writeFile(nativeArchive, buildZip([
      ['Native Echo.nativeplugin/manifest.json', JSON.stringify(manifestWithPlatform)],
      [`Native Echo.nativeplugin/${manifestWithPlatform.executables[executableKey]}`, '#!/usr/bin/env node\nprocess.exit(0)\n'],
    ]))
    const nativeState = createHost(root, nativeArchive)
    try {
      const picked = await nativeState.handlers.get('plugins-pick-archive')()
      assert.equal(picked.status, 'ok')
      const listed = await nativeState.handlers.get('plugins-list')(undefined)
      const installed = listed.plugins.find(plugin => plugin.id === 'com.example.native.archive5424')
      assert.equal(installed?.native, true)
      if (process.platform !== 'win32') {
        const mode = (await lstat(path.join(root, 'plugins', 'Native Echo.nativeplugin', 'bin', 'native'))).mode
        assert.notEqual(mode & 0o111, 0)
      }
    } finally {
      await disposeHost(nativeState)
    }
  } finally {
    await removeRoot(root)
  }
})

test('#5424 invalid plugin archives fail closed without touching existing plugins or leaving staging folders', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-archive-invalid-5424-'))
  const keep = path.join(root, 'plugins', 'keep')
  await mkdir(keep, { recursive: true })
  await writeFile(path.join(keep, 'manifest.json'), JSON.stringify({
    name: 'Keep Me', id: 'local.keep.5424', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }))
  await writeFile(path.join(keep, 'code.js'), 'figma.closePlugin()')

  const invalid = path.join(root, 'invalid.zip')
  await writeFile(invalid, buildZip([
    ['plugin/manifest.json', JSON.stringify({ name: 'Escape', id: 'local.escape.5424', api: '1.0.0', main: 'code.js', editorType: ['figma'] })],
    ['plugin/code.js', 'figma.closePlugin()'],
    ['../evil.js', 'bad()'],
  ]))
  const state = createHost(root, invalid)
  try {
    await assert.rejects(() => state.handlers.get('plugins-pick-archive')(), error => {
      assert.equal(error.code, 'PLUGIN_INSTALL_INVALID')
      assert.equal(error.message.includes(root), false)
      return true
    })
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['keep'])
    assert.equal(await readFile(path.join(keep, 'code.js'), 'utf8'), 'figma.closePlugin()')
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.plugin-install-')), [])

    const multiple = path.join(root, 'multiple.zip')
    await writeFile(multiple, buildZip([
      ['a/manifest.json', JSON.stringify({ name: 'A', id: 'local.a.5424', api: '1.0.0', main: 'code.js' })],
      ['a/code.js', 'figma.closePlugin()'],
      ['b/manifest.json', JSON.stringify({ name: 'B', id: 'local.b.5424', api: '1.0.0', main: 'code.js' })],
      ['b/code.js', 'figma.closePlugin()'],
    ]))
    state.current.selection = multiple
    await assert.rejects(() => state.handlers.get('plugins-pick-archive')(), error => error.code === 'PLUGIN_INSTALL_INVALID')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['keep'])
  } finally {
    await disposeHost(state)
    await removeRoot(root)
  }
})

const sampleManifest = { name: 'Example', id: 'sample.example', api: '1.0.0', main: 'dist/code.js' }

test('manifest rejects malformed domains and prototype names without granting development origins', () => {
  const parse = patch => parseDeclaredPluginManifest(JSON.stringify({ ...sampleManifest, ...patch }))
  for (const key of ['allowedDomains', 'devAllowedDomains']) {
    for (const bad of ['', ' ', 'file:///bad', 'javascript:void(0)', 'https://ok.example\r\nX: 1',
      'http://public.example', 'https://example.org:0', 'https://example.org@elsewhere.net', 'https://-bad.test', 'https://example.org/a/../b']) {
      assert.throws(() => parse({ networkAccess: { [key]: ['api.example.org', bad] } }), /Invalid plugin manifest/, bad)
    }
  }
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => parse({ ui: { main: 'ui.html', [name]: 'ui.html' } }), /Invalid plugin UI name/)
  }
  const parsed = parse({ networkAccess: { allowedDomains: ['https://api.example.org/v1'], devAllowedDomains: ['http://localhost:3000'] } })
  assert.deepEqual(parsed.allowedDomains, ['https://api.example.org/v1'])
  assert.equal(Object.hasOwn(parsed, 'devAllowedDomains'), false)
})

test('classic JavaScript fallback still builds each missing UI from local source', async () => {
  const parsed = parseDeclaredPluginManifest(JSON.stringify({ ...sampleManifest, ui: { main: 'dist/ui.html', other: 'dist/options.html' } }))
  const files = new Map([['src/code.js', 'figma.closePlugin()'], ['src/ui.html', '<script src="./app.js"></script>'],
    ['src/app.js', 'console.log("local UI")'], ['src/options.html', '<p>Options</p>']])
  await materializePluginSourceFallback(parsed, files)
  assert.equal(files.has(parsed.main), false)
  assert.match(files.get('dist/ui.html').toString(), /local UI/)
  assert.doesNotMatch(files.get('dist/ui.html').toString(), /src=/)
  assert.equal(files.get('dist/options.html').toString(), '<p>Options</p>')
})

test('archive rejects reserved identity claims and unsafe nested paths before installation', async t => {
  for (const name of ['dir/__proto__/test.js', 'dir/test\u001f.js', 'nested/\u202efile.js']) {
    assert.throws(() => extractPluginArchiveBytes(buildZip([[name, 'x']])), /unsafe/)
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'plugin-identity-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archive = path.join(dir, 'plugin.zip')
  const host = createPluginDirectoryHost()
  const writePlugin = id => writeFile(archive, buildZip([['manifest.json', JSON.stringify({ ...sampleManifest, id })],
    ['dist/code.js', 'figma.closePlugin()']]))
  for (const prefix of ['local-folder:', 'futureox.local.folder:']) {
    await writePlugin(prefix + 'a'.repeat(64))
    await assert.rejects(host.takeArchive(archive), /Reserved local plugin id/)
  }
  await writePlugin(undefined)
  const installed = await host.takeArchive(archive)
  assert.match(JSON.parse(installed.manifestText).id, /^futureox\.local\.folder:/)
})
