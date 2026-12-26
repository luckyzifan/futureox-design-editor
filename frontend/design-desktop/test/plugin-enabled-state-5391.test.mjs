import { windowsPlugin } from './fixtures/windows-plugin.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { NATIVE_PLUGIN_SCHEMA, nativePlatformKey } from '../src/native-plugin-host.mjs'
import { APP_URL } from '../src/security.mjs'

function makeHost(root, requests, source) {
  const handlers = new Map(), listeners = new Map(), messages = []
  const win = { isDestroyed: () => false, webContents: { send: (...args) => messages.push(args), mainFrame: { url: APP_URL } } }
  const host = createDesktopPluginHost({
    app: { getPath: () => root }, BrowserWindow: class {},
    dialog: { showOpenDialog: async () => ({ canceled: !source, filePaths: source ? [source] : [] }) },
    ipcMain: { on: (name, handler) => listeners.set(name, handler), handle() {} }, session: {}, here: root,
    register: (name, handler) => handlers.set(name, handler), sqliteCodec: null,
    getBackend: () => ({ request: async (...args) => { requests.push(args); return null } }),
    getWindow: () => win, getProfileRoot: () => root, getInterfaceLocale: () => 'en',
    isRendererReady: () => true, isClosingOrQuitting: () => false, isQuitRequested: () => false,
    rebuildApplicationMenu() {}, sendCommand: command => messages.push(['command', command]),
    runSketchResource: () => ({ status: 0, stdout: 'ok', stderr: '' }),
  })
  const call = (name, value) => {
    const fn = handlers.get(name)
    assert.equal(typeof fn, 'function', name)
    return fn(value)
  }
  return { host, call, messages, listeners, win, close: () => { host.closeWatcher(); host.onWindowClosed() } }
}

async function install(root, name, manifest, files) {
  const packageRoot = path.join(root, 'plugins', name)
  for (const [relative, data] of Object.entries({ ...files, ...(name.endsWith('.sketchplugin') ? { 'Contents/Sketch/manifest.json': JSON.stringify(manifest) } : { 'manifest.json': JSON.stringify(manifest) }) })) {
    const file = path.join(packageRoot, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, data)
    if (relative === 'bin/native') await chmod(file, 0o755)
  }
  return packageRoot
}
const figma = { id: 'qa.5391.figma', name: 'Figma', api: '1.0.0', main: 'code.js', editorType: ['figma'] }
const sketch = { identifier: 'qa.5391.sketch', name: 'Sketch', commands: [{ name: 'Action', identifier: 'action', script: 'code.js', handler: 'onRun' }], menu: { items: ['action'], title: 'Sketch' } }
const nativePath = process.platform === 'win32' ? 'bin/native.exe' : 'bin/native'
const native = { id: 'qa.5391.native', name: 'Native', schema: NATIVE_PLUGIN_SCHEMA, version: '1.0.0', executables: { [nativePlatformKey() || 'linux-x64']: nativePath }, permissions: ['notify'] }
const marker = (root, id) => path.join(root, `plugin-disabled-${createHash('sha256').update(id).digest('hex')}`)
async function waitFor(predicate) {
  const deadline = Date.now() + 3000
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(predicate(), 'catalog did not refresh across hosts')
}
const pause = () => new Promise(resolve => setTimeout(resolve, 60))

test('installed plugins can be disabled persistently without purging storage; guards reject old grants', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-enabled-5391-'))
  const requests = []
  await install(root, 'Figma', figma, { 'code.js': 'figma.closePlugin()' })
  await install(root, 'Sketch.sketchplugin', sketch, { 'Contents/Sketch/code.js': 'function onRun() {}', 'Contents/Resources/tool': 'bytes' })
  await install(root, 'Native.nativeplugin', native, { [nativePath]: '#!/bin/sh\nexit 0\n' })
  let entry = makeHost(root, requests)
  try {
    const list = async () => (await entry.call('plugins-list')).plugins
    const target = async id => (await list()).find(p => p.id === id)
    const ids = [figma.id, sketch.identifier, native.id]
    const before = await list()
    assert.equal(before.length, 3)
    const f = await target(figma.id)
    const { token } = await entry.call('plugins-storage-begin', { source: { folderGrant: f.grant } })
    await assert.rejects(entry.call('plugins-set-enabled', { grant: f.grant, enabled: false }), { code: 'PLUGIN_ENABLE_BUSY' })
    await entry.call('plugins-storage-call', { token, operation: { kind: 'keys' } })
    const scope = requests.at(-1)[1].scope
    await entry.call('plugins-storage-end', { token })
    await assert.rejects(entry.call('plugins-set-enabled', { grant: f.grant, enabled: 'false' }), { code: 'PLUGIN_ENABLE_INVALID' })
    for (const id of ids) {
      const plugin = await target(id)
      await entry.call('plugins-set-enabled', { grant: plugin.grant, enabled: false })
      assert.equal((await target(id)).disabled, true)
      assert.equal(entry.host.getLocalPlugins().some(p => p.id === id), false)
      const oldMessageCount = entry.messages.length
      entry.host.launchDeclaredPlugin(plugin.grant)
      assert.equal(entry.messages.length, oldMessageCount)
      await assert.rejects(entry.call('plugins-read', { grant: plugin.grant, paths: ['code.js'] }), { code: 'PLUGIN_DISABLED' })
      await assert.rejects(entry.call('plugins-read-resources', { grant: plugin.grant, paths: ['tool'] }), { code: 'PLUGIN_DISABLED' })
      await assert.rejects(entry.call('plugins-storage-begin', { source: { folderGrant: plugin.grant } }), { code: 'PLUGIN_DISABLED' })
      await assert.rejects(entry.call('plugins-ui-open', { grant: plugin.grant, html: '<p>hello</p>' }), { code: 'PLUGIN_DISABLED' })
      await assert.rejects(entry.call('plugins-fetch', { grant: plugin.grant, url: 'https://example.com', method: 'GET' }), { code: 'PLUGIN_DISABLED' })
      await assert.rejects(entry.call('plugins-native-run', { grant: plugin.grant }), { code: 'PLUGIN_DISABLED' })
      const evt = { sender: entry.win.webContents, senderFrame: entry.win.webContents.mainFrame }
      entry.listeners.get('design-desktop:plugins-exec')(evt, { grant: plugin.grant, file: 'tool' })
      assert.equal(evt.returnValue.code, 'PLUGIN_DISABLED')
    }
    assert.equal(requests.some(([method]) => method.includes('purge')), false)
    entry.close()
    await pause()
    entry = makeHost(root, requests)
    assert.deepEqual((await list()).map(p => p.disabled), [true, true, true])
    assert.equal(entry.host.getLocalPlugins().length, 0)
    const restored = await target(figma.id)
    await entry.call('plugins-set-enabled', { grant: restored.grant, enabled: true })
    assert.notEqual((await target(figma.id)).disabled, true)
    assert.equal((await entry.call('plugins-read', { grant: restored.grant, paths: ['code.js'] })).files['code.js'], 'figma.closePlugin()')
    const restoredToken = (await entry.call('plugins-storage-begin', { source: { folderGrant: restored.grant } })).token
    await entry.call('plugins-storage-call', { token: restoredToken, operation: { kind: 'keys' } })
    assert.equal(requests.at(-1)[1].scope, scope)
    await entry.call('plugins-storage-end', { token: restoredToken })
    const remaining = await target(sketch.identifier)
    await entry.call('plugins-remove', { grant: remaining.grant })
    assert.equal(await target(sketch.identifier), undefined)
    await assert.rejects(readFile(marker(root, sketch.identifier)), { code: 'ENOENT' })
    assert.equal(await readFile(path.join(root, 'plugins', 'Figma', 'code.js'), 'utf8'), 'figma.closePlugin()')
    await entry.call('plugins-set-enabled', { grant: (await target(native.id)).grant, enabled: true })
    assert.equal(entry.host.getLocalPlugins().length, 2)
  } finally { entry.close(); await pause(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }) }
})

test('detached hosts sharing a profile observe atomic changes and retain independent disabled IDs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-plugin-peer-5391-'))
  await install(root, 'Figma', figma, { 'code.js': 'figma.closePlugin()' })
  await install(root, 'Sketch.sketchplugin', sketch, { 'Contents/Sketch/code.js': 'function onRun() {}' })
  const a = makeHost(root, []), b = makeHost(root, [])
  try {
    const listA = (await a.call('plugins-list')).plugins
    const listB = (await b.call('plugins-list')).plugins
    const fA = listA.find(p => p.id === figma.id), fB = listB.find(p => p.id === figma.id)
    const sA = listA.find(p => p.id === sketch.identifier), sB = listB.find(p => p.id === sketch.identifier)
    await Promise.all([
      a.call('plugins-set-enabled', { grant: fA.grant, enabled: false }),
      b.call('plugins-set-enabled', { grant: sB.grant, enabled: false }),
    ])
    await assert.rejects(b.call('plugins-read', { grant: fB.grant, paths: ['code.js'] }), { code: 'PLUGIN_DISABLED' })
    await assert.rejects(a.call('plugins-read', { grant: sA.grant, paths: ['code.js'] }), { code: 'PLUGIN_DISABLED' })
    assert.equal((await a.call('plugins-list')).plugins.filter(p => p.disabled).length, 2)
    assert.equal((await b.call('plugins-list')).plugins.filter(p => p.disabled).length, 2)
    const old = b.messages.length
    await a.call('plugins-set-enabled', { grant: fA.grant, enabled: true })
    await waitFor(() => b.messages.slice(old).some(([channel]) => channel === 'design-desktop:plugins-changed'))
    assert.equal((await b.call('plugins-list')).plugins.find(p => p.id === figma.id).disabled, undefined)
    assert.equal((await b.call('plugins-list')).plugins.find(p => p.id === sketch.identifier).disabled, true)
    assert.equal((await b.call('plugins-read', { grant: fB.grant, paths: ['code.js'] })).files['code.js'], 'figma.closePlugin()')
    // A malformed marker is never interpreted as consent to execute.
    await mkdir(marker(root, figma.id))
    await assert.rejects(b.call('plugins-read', { grant: fB.grant, paths: ['code.js'] }), { code: 'PLUGIN_DISABLED' })
    await assert.rejects(a.call('plugins-set-enabled', { grant: fA.grant, enabled: true }), { code: 'PLUGIN_ENABLE_STATE' })
  } finally { a.close(); b.close(); await pause(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }) }
})

test('remote disable invalidates storage and stops an already running native child in the other local host', { skip: !nativePlatformKey() }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-plugin-peer-run-5391-'))
  await install(root, 'Figma', figma, { 'code.js': 'figma.closePlugin()' })
  const binary = process.platform === 'win32' ? windowsPlugin() : "#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on('end',()=>setTimeout(()=>process.stdout.write(JSON.stringify({protocol:1,ok:true})),5000));\n"
  await install(root, 'Native.nativeplugin', native, { [nativePath]: binary })
  await writeFile(path.join(root, 'native-plugin-policy.json'), JSON.stringify({
    version: 1, plugins: { [native.id]: { enabled: true, platforms: { [nativePlatformKey()]: {
      sha256: createHash('sha256').update(binary).digest('hex'), permissions: ['notify'], timeoutMs: 10000,
    } } } },
  }))
  const a = makeHost(root, []), b = makeHost(root, [])
  try {
    const listA = (await a.call('plugins-list')).plugins
    const listB = (await b.call('plugins-list')).plugins
    const fA = listA.find(p => p.id === figma.id), fB = listB.find(p => p.id === figma.id)
    const nA = listA.find(p => p.id === native.id), nB = listB.find(p => p.id === native.id)
    const { token } = await a.call('plugins-storage-begin', { source: { folderGrant: fA.grant } })
    await b.call('plugins-set-enabled', { grant: fB.grant, enabled: false })
    await assert.rejects(a.call('plugins-storage-call', { token, operation: { kind: 'keys' } }), error => ['PLUGIN_DISABLED','PLUGIN_STORAGE_SESSION'].includes(error.code))
    const start = Date.now()
    const run = a.call('plugins-native-run', { grant: nA.grant, input: { mode: 'slow' } })
    const denied = assert.rejects(run, { code: 'NATIVE_PLUGIN_FAILED', message: 'Native plugin stopped' })
    // Local disable is rejected while the process owns the native run.
    await assert.rejects(a.call('plugins-set-enabled', { grant: nA.grant, enabled: false }), { code: 'PLUGIN_ENABLE_BUSY' })
    await b.call('plugins-set-enabled', { grant: nB.grant, enabled: false })
    await denied
    assert.ok(Date.now() - start < 4500, 'native child completed rather than being cancelled')
    await assert.rejects(a.call('plugins-native-run', { grant: nA.grant, input: {} }), { code: 'PLUGIN_DISABLED' })
  } finally { a.close(); b.close(); await pause(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }) }
})
